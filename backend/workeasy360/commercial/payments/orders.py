"""Orders: pay first, then grant (Phase 9).

    Explore -> quote -> place (order + its invoice, nothing granted)
            -> pay the invoice (hosted checkout, the existing path)
            -> signed webhook -> invoice PAID, order PAID       [settlement]
            -> fulfil: subscription line at the paid price       [here]
            -> provisioning -> entitlement -> product access

**What the browser sends**: identifiers only - a plan or bundle version, a
billing interval, a quantity, declined bundle components. Price, currency,
proration, trial eligibility and whether payment is needed are all decided
here, from the catalog, pricing, the billing account and subscription history.
A self-serve order accepts exactly what Explore lists: public, available plans
and bundles of listed products.

**What needs payment now**:

- **A new subscription** is charged the full first period.
- **A line added to a running subscription** is charged the prorated rest of
  the current period; it is invoiced in full from the next period.
- **Nothing is charged now** for:
  - a trial, or a free-trial offer;
  - a line joining a trial;
  - a zero price;
  - an account billed by invoice or by a partner (a sales-led account,
    which only staff or a partner can set).

  Those are fulfilled at once and recorded with nothing due, so the order
  history is complete.

**Durable, idempotent, concurrency-safe**:

- **Idempotency.** The ``Idempotency-Key`` is claimed with every argument
  fingerprinted.
- **At most one pending order per organization**, enforced by a partial
  unique index.
- **Fulfilment cannot be lost.** It runs after the payment commits, and the
  payments clock re-drives any order that is paid but not yet fulfilled.
- **Fulfilment runs once.** It takes the locks in the same order as
  settlement, cancellation and expiry (invoice, then order), so none of them
  can deadlock with another. The order's status is re-checked under the lock.
- **Paid but impossible** (the product became held some other way): the
  order fails and its payment is refunded automatically.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta
from typing import Any, Final
from uuid import UUID

from django.conf import settings
from django.db import IntegrityError, connection, transaction
from django.utils import timezone

from workeasy360.commercial.catalog import selectors as catalog
from workeasy360.contracts.enums import (
    BillingInterval,
    CollectionMode,
    PlanBillingType,
    PlanKind,
    SubscriptionStatus,
)
from workeasy360.contracts.errors import (
    CatalogValidationError,
    CommercialError,
    OrderNotAllowed,
    OrderNotFound,
)
from workeasy360.contracts.values.cursor import decode_cursor, encode_cursor
from workeasy360.contracts.values.tenant import TenantContext
from workeasy360.integration.idempotency import services as idempotency
from workeasy360.platform.audit import services as audit
from workeasy360.platform.authz import services as authz
from workeasy360.platform.observability.logging import get_logger
from workeasy360.platform.observability.metrics import metrics

logger = get_logger(__name__)

MANAGE = "commercial.subscription.manage"
#: Either lets a member read the organization's orders.
VIEW_ANY = ("platform.billing.view", "commercial.subscription.view")
STAFF_VIEW = "platform.staff_payment.view"

MAX_QUANTITY = 100_000
#: A cart holds one plan per product (ADR-052); ten is far past the catalog.
MAX_CART_ITEMS = 10
PAGE_SIZE = 25
MAX_PAGE = 50

_CLOSED_FOR_ORDERS = frozenset(
    {SubscriptionStatus.PAST_DUE, SubscriptionStatus.GRACE, SubscriptionStatus.SUSPENDED}
)


# --- who is selling (ADR-053) ------------------------------------------------------


@dataclass(frozen=True)
class Seller:
    """Who sells an order, decided by the layer that verified it (partners sit
    above payments, so they pass this in rather than being imported here).

    ``direct`` is the customer in the Store: it buys what Explore lists, at the
    direct price. ``partner`` is a reseller placing an order for its customer,
    and ``storefront`` the customer in a white-label partner's branded Store:
    both buy only what ``may_sell(product_code, plan_code)`` - the partner's
    grants and switches - allows, priced from that partner's book.
    """

    channel: str = "direct"
    partner_id: UUID | None = None
    may_sell: Callable[[str, str], bool] | None = None

    @property
    def is_partner(self) -> bool:
        return self.partner_id is not None and self.channel in ("partner", "storefront")


DIRECT = Seller()

#: ADR-053: called inside fulfilment's transaction, before anything is added,
#: for an order sold through a partner's storefront - the partners module makes
#: the customer that partner's customer (or refuses, failing the order). One
#: registrant, set from ``partners``' ``AppConfig.ready``.
_storefront_attacher: list[Callable[[UUID, UUID, UUID | None], None]] = []


def on_storefront_fulfil(attacher: Callable[[UUID, UUID, UUID | None], None]) -> None:
    _storefront_attacher[:] = [attacher]


def _attach_storefront(order: Any, organization_id: UUID) -> None:
    if order.channel == "storefront" and order.partner_id and _storefront_attacher:
        _storefront_attacher[0](
            order.partner_id, organization_id, order.placed_by_user_id
        )


def _partner_offer(seller: Seller, plan: Any, *, at: datetime) -> bool:
    """Whether a partner seller may sell this plan version now: a live,
    published version the partner's grants cover, of a product customers can
    open - its WorkEasy360 sign-in verified (owner, 30 Nov 2026; the direct
    Store's ``marketplace_offers`` applies the same rule)."""
    if seller.may_sell is None or not seller.may_sell(plan.product_code, plan.plan_code):
        return False
    if plan.product_code not in catalog.sign_in_ready_codes([plan.product_code]):
        return False
    return str(plan.id) in {
        str(p["plan_version_id"])
        for p in catalog.sellable_plans([plan.product_code], at=at)
    }


# --- what is being bought ---------------------------------------------------------


@dataclass(frozen=True)
class _Target:
    kind: str
    plan: Any = None
    bundle: Any = None
    subscription: Any = None
    wanted: tuple[Any, ...] = ()
    declined: tuple[UUID, ...] = ()
    product_codes: tuple[str, ...] = ()
    name: str = ""
    free_trial: bool = False


@dataclass(frozen=True)
class _CartLine:
    """One product's plan in a cart, priced on its own (ADR-052)."""

    plan: Any
    quantity: int
    recurring_amount_minor: int
    amount_due_minor: int
    snapshot: dict[str, Any]
    #: The plan's one-time set-up fee (ADR-056), charged with this purchase on
    #: top of ``amount_due_minor`` and never on a renewal.
    setup_fee_minor: int = 0
    #: ADR-058: what the order's coupon takes off this line's first payment.
    discount_minor: int = 0

    def as_record(self) -> dict[str, Any]:
        """The line as the order stores it (``Order.lines``)."""
        return {
            "plan_version_id": str(self.plan.id),
            "product_code": self.plan.product_code,
            "plan_code": self.plan.plan_code,
            "plan_name": self.plan.plan_name,
            "is_add_on": self.plan.plan_kind is PlanKind.ADD_ON,
            "quantity": self.quantity,
            "recurring_amount_minor": self.recurring_amount_minor,
            "amount_due_minor": self.amount_due_minor,
            "setup_fee_minor": self.setup_fee_minor,
            "discount_minor": self.discount_minor,
            "snapshot": self.snapshot,
        }


@dataclass(frozen=True)
class Quote:
    """What placing this order would do. Informational until placed; placing
    re-derives every figure."""

    target: _Target
    currency: str
    billing_interval: BillingInterval
    quantity: int
    recurring_amount_minor: int
    amount_due_minor: int
    prorated: bool
    is_trial: bool
    trial_days: int
    collection_mode: str
    snapshot: dict[str, Any] = field(default_factory=dict)
    open_subscription: Any = None
    #: A cart's lines, base plans before add-ons; empty for every other kind.
    lines: tuple[_CartLine, ...] = ()
    seller: Seller = DIRECT
    #: One-time set-up fees included in ``amount_due_minor`` (ADR-056).
    setup_fee_minor: int = 0
    #: ADR-058: the coupon applied (``pricing.coupons.AppliedCoupon``) and what
    #: it took off, and the GST added (``billing.tax.Tax``) - both already in
    #: ``amount_due_minor``.
    coupon: Any = None
    discount_minor: int = 0
    tax: Any = None
    #: ADR-080: the product is still held (a trial, a free plan, a paid term):
    #: the plan bought now starts when that ends (``subscriptions.terms``).
    schedule: Any = None

    @property
    def tax_minor(self) -> int:
        return int(self.tax.amount_minor) if self.tax is not None else 0

    @property
    def charge_minor(self) -> int:
        """What the products themselves cost now, after the coupon - the
        invoice's charge line(s); set-up fees and GST are their own lines."""
        return self.amount_due_minor - self.setup_fee_minor - self.tax_minor

    @property
    def requires_payment(self) -> bool:
        return (
            self.amount_due_minor > 0
            and not self.is_trial
            and self.collection_mode == CollectionMode.AUTOMATIC.value
            and not (
                self.open_subscription is not None
                and self.open_subscription.status is SubscriptionStatus.TRIALING
                and self.target.kind != "activation"
            )
        )

    @property
    def description(self) -> str:
        if self.target.kind == "activation":
            return f"Activate subscription ({self.billing_interval.value})"[:255]
        if self.target.kind == "cart":
            names = ", ".join(line.plan.plan_name for line in self.lines)
            return f"{names} ({self.billing_interval.value})"[:255]
        suffix = f" x{self.quantity}" if self.target.kind == "plan" else ""
        return f"{self.target.name}{suffix} ({self.billing_interval.value})"[:255]

    def as_dict(self) -> dict[str, Any]:
        return {
            "kind": self.target.kind,
            "description": self.description,
            "product_codes": list(self.target.product_codes),
            "currency": self.currency,
            "billing_interval": self.billing_interval.value,
            "quantity": self.quantity,
            "recurring_amount_minor": self.recurring_amount_minor,
            "amount_due_minor": self.amount_due_minor if self.requires_payment else 0,
            "prorated": self.prorated and self.requires_payment,
            "is_trial": self.is_trial,
            "trial_days": self.trial_days,
            "requires_payment": self.requires_payment,
            "schedule": self.schedule.as_dict() if self.schedule is not None else None,
            "setup_fee_minor": self.setup_fee_minor if self.requires_payment else 0,
            # ADR-058: before the coupon and GST; then the coupon, then GST.
            "subtotal_minor": (
                self.charge_minor + self.discount_minor + self.setup_fee_minor
                if self.requires_payment
                else 0
            ),
            "coupon": self.coupon.as_dict()
            if self.coupon is not None and self.requires_payment
            else None,
            "discount_minor": self.discount_minor if self.requires_payment else 0,
            "tax": self.tax.as_dict()
            if self.tax is not None and self.requires_payment
            else None,
            "tax_minor": self.tax_minor if self.requires_payment else 0,
            "channel": self.seller.channel,
            "lines": [
                {
                    "plan_version_id": str(line.plan.id),
                    "product_code": line.plan.product_code,
                    "plan_name": line.plan.plan_name,
                    "quantity": line.quantity,
                    "recurring_amount_minor": line.recurring_amount_minor,
                    "amount_due_minor": line.amount_due_minor
                    if self.requires_payment
                    else 0,
                    "setup_fee_minor": line.setup_fee_minor
                    if self.requires_payment
                    else 0,
                    "discount_minor": line.discount_minor if self.requires_payment else 0,
                }
                for line in self.lines
            ],
        }


def _open_subscriptions() -> list[Any]:
    from workeasy360.commercial.subscriptions.selectors import (
        subscriptions_for_organization,
    )

    return [
        s
        for s in subscriptions_for_organization()
        if s.status is not SubscriptionStatus.EXPIRED
    ]


def _open_subscription(scope: str = "", *, among: Any = None) -> Any:
    """The open subscription of one scope (ADR-080): a product's own, or the
    organization-wide one (``""``) that bundles and carts share."""
    return next(
        (
            s
            for s in (among if among is not None else _open_subscriptions())
            if s.product_code == scope
        ),
        None,
    )


def _uuid(raw: Any, field_name: str) -> UUID | None:
    if raw in (None, ""):
        return None
    try:
        return UUID(str(raw))
    except ValueError as exc:
        raise CatalogValidationError(
            f"{field_name} is not a valid id.", field=field_name
        ) from exc


def _declined(raw: Any) -> tuple[UUID, ...]:
    if raw in (None, ""):
        return ()
    if not isinstance(raw, list) or len(raw) > 50:
        raise CatalogValidationError(
            "declined_plan_version_ids must be a list of ids.",
            field="declined_plan_version_ids",
        )
    return tuple(
        sorted({_uuid(value, "declined_plan_version_ids") for value in raw}, key=str)  # type: ignore[arg-type]
    )


def _target(
    *,
    plan_version_id: Any,
    bundle_version_id: Any,
    activate_subscription_id: Any,
    declined_plan_version_ids: Any,
    open_subscription: Any,
    at: datetime,
    seller: Seller = DIRECT,
) -> _Target:
    plan_id = _uuid(plan_version_id, "plan_version_id")
    bundle_id = _uuid(bundle_version_id, "bundle_version_id")
    activate_id = _uuid(activate_subscription_id, "activate_subscription_id")
    if sum(value is not None for value in (plan_id, bundle_id, activate_id)) != 1:
        raise CatalogValidationError(
            "Name exactly one of plan_version_id, bundle_version_id or "
            "activate_subscription_id.",
            field="plan_version_id",
        )
    if activate_id is not None:
        if (
            open_subscription is None
            or open_subscription.id != activate_id
            or open_subscription.status is not SubscriptionStatus.TRIALING
        ):
            raise OrderNotAllowed(
                "Only this organization's trial can be activated.",
                reason="subscription_not_open",
            )
        return _Target(
            kind="activation",
            subscription=open_subscription,
            product_codes=tuple(
                sorted({i.product_code for i in open_subscription.effective_items(at)})
            ),
            name="Subscription",
        )

    if seller.is_partner:
        # ADR-053: a partner sells what its grants cover - plans only.
        if plan_id is None:
            raise OrderNotAllowed(
                "A partner sells plans; choose a plan.", reason="not_for_sale"
            )
        plan = catalog.require_plan_version(plan_id)
        if not _partner_offer(seller, plan, at=at):
            raise OrderNotAllowed(
                "This plan is not for sale here.", reason="not_for_sale"
            )
        return _Target(
            kind="plan",
            plan=plan,
            product_codes=(plan.product_code,),
            name=plan.plan_name,
            free_trial=plan.billing_type is PlanBillingType.FREE_TRIAL,
        )
    # A self-serve order buys exactly what Explore lists - never a private,
    # draft or withdrawn offer named by a guessed id.
    offers = catalog.marketplace_offers(at=at)
    if plan_id is not None:
        if str(plan_id) not in {p["plan_version_id"] for p in offers["plans"]}:
            raise OrderNotAllowed("This plan is not for sale.", reason="not_for_sale")
        plan = catalog.require_plan_version(plan_id)
        return _Target(
            kind="plan",
            plan=plan,
            product_codes=(plan.product_code,),
            name=plan.plan_name,
            free_trial=plan.billing_type is PlanBillingType.FREE_TRIAL,
        )
    if str(bundle_id) not in {b["bundle_version_id"] for b in offers["bundles"]}:
        raise OrderNotAllowed("This bundle is not for sale.", reason="not_for_sale")
    bundle = catalog.require_bundle_version(bundle_id)  # type: ignore[arg-type]
    declined = _declined(declined_plan_version_ids)
    if any(i.plan_version_id in declined and not i.is_optional for i in bundle.items):
        raise CatalogValidationError(
            "A mandatory component of the bundle cannot be declined.",
            field="declined_plan_version_ids",
        )
    wanted = tuple(i for i in bundle.items if i.plan_version_id not in declined)
    if not wanted:
        raise CatalogValidationError(
            "Declining every component leaves nothing to buy.",
            field="declined_plan_version_ids",
        )
    return _Target(
        kind="bundle",
        bundle=bundle,
        wanted=wanted,
        declined=declined,
        product_codes=tuple(sorted({i.product_code for i in wanted})),
        name=bundle.bundle_name,
        free_trial=bundle.billing_type is PlanBillingType.FREE_TRIAL,
    )


def _trial_days(ctx: TenantContext, target: _Target) -> int:
    """How long a trial this organization may still have of ``target`` - one
    per product, from durable history (``has_used_a_trial``)."""
    from workeasy360.commercial.subscriptions.selectors import has_used_a_trial

    if target.kind == "plan":
        days = target.plan.trial_days
    else:
        plans = catalog.plan_versions([i.plan_version_id for i in target.wanted])
        days = (
            target.bundle.trial_days
            if target.free_trial
            else max(
                (plans[i.plan_version_id].trial_days for i in target.wanted), default=0
            )
        )
    if days <= 0:
        return 0
    if any(
        has_used_a_trial(ctx.organization_id, product_code=code)
        for code in target.product_codes
    ):
        return 0
    return days


def _price(
    ctx: TenantContext,
    target: _Target,
    *,
    currency: str,
    interval: BillingInterval,
    quantity: int,
    region: str,
    at: datetime,
    seller: Seller = DIRECT,
) -> Any:
    from workeasy360.commercial.pricing.resolution import resolve_price
    from workeasy360.contracts.values.money import CurrencyCode

    return resolve_price(
        plan_version_id=target.plan.id if target.kind == "plan" else None,
        bundle_version_id=target.bundle.id if target.kind == "bundle" else None,
        organization_id=ctx.organization_id,
        currency=CurrencyCode(currency),
        interval=interval,
        quantity=quantity,
        region=region,
        at=at,
        # The selling partner's book (ADR-053), else the acting partner's.
        partner_id=seller.partner_id if seller.is_partner else ctx.partner_id,
    )


def _assert_open_for(subscription: Any, product_codes: Any, *, at: datetime) -> None:
    """The running subscription (if any) can take these products: it is not
    owing money or ending, and holds none of them already."""
    if subscription is None:
        held = {
            i.product_code for s in _open_subscriptions() for i in s.effective_items(at)
        }
        if held & set(product_codes):
            raise OrderNotAllowed(
                "This organization already has that product.",
                reason="already_owned",
                product_codes=sorted(held & set(product_codes)),
            )
        return
    if subscription.status in _CLOSED_FOR_ORDERS:
        raise OrderNotAllowed(
            "Pay the open invoice before buying anything else.",
            reason="outstanding_balance",
        )
    if subscription.status not in (
        SubscriptionStatus.ACTIVE,
        SubscriptionStatus.TRIALING,
    ):
        raise OrderNotAllowed(
            "The subscription is ending; nothing can be added to it.",
            reason="subscription_not_open",
        )
    held = {
        i.product_code
        for s in [subscription, *_open_subscriptions()]
        if s.status is not SubscriptionStatus.EXPIRED
        for i in s.effective_items(at)
    }
    if held & set(product_codes):
        raise OrderNotAllowed(
            "This organization already has that product.",
            reason="already_owned",
            product_codes=sorted(held & set(product_codes)),
        )


def _cart_items(raw: Any) -> list[tuple[UUID, int]]:
    """``[{"plan_version_id", "quantity"?}, ...]``: 2 to ``MAX_CART_ITEMS``
    distinct plans. Identifiers and counts only - never a price."""
    if not isinstance(raw, list) or not 2 <= len(raw) <= MAX_CART_ITEMS:
        raise CatalogValidationError(
            f"A cart holds 2 to {MAX_CART_ITEMS} plans; buy a single plan directly.",
            field="cart_items",
        )
    items: list[tuple[UUID, int]] = []
    for entry in raw:
        if not isinstance(entry, dict) or set(entry) - {"plan_version_id", "quantity"}:
            raise CatalogValidationError(
                "Each cart item names a plan_version_id and, optionally, a quantity.",
                field="cart_items",
            )
        plan_id = _uuid(entry.get("plan_version_id"), "cart_items")
        quantity = entry.get("quantity", 1)
        if plan_id is None:
            raise CatalogValidationError(
                "Each cart item names a plan_version_id.", field="cart_items"
            )
        if (
            isinstance(quantity, bool)
            or not isinstance(quantity, int)
            or not (1 <= quantity <= MAX_QUANTITY)
        ):
            raise CatalogValidationError(
                f"Quantity must be between 1 and {MAX_QUANTITY:,}.", field="cart_items"
            )
        items.append((plan_id, quantity))
    if len({plan_id for plan_id, _ in items}) != len(items):
        raise CatalogValidationError(
            "The same plan is in the cart twice.", field="cart_items"
        )
    return items


def _quote_cart(
    ctx: TenantContext,
    *,
    items: list[tuple[UUID, int]],
    interval: BillingInterval,
    account: Any,
    subscription: Any,
    at: datetime,
    seller: Seller = DIRECT,
) -> Quote:
    """Several products in one order (PDF "Multi-Product Cart"): each plan is
    checked as Explore would sell it on its own, priced on its own from the
    server's price books, and prorated on its own when it joins a running
    subscription. A trial starts one product at a time, so a cart starts none."""
    from workeasy360.commercial.subscriptions.domain import prorate

    offers = (
        set()
        if seller.is_partner
        else {p["plan_version_id"] for p in catalog.marketplace_offers(at=at)["plans"]}
    )
    plans = []
    for plan_id, quantity in items:
        plan = (
            catalog.plan_version(plan_id)
            if seller.is_partner or str(plan_id) in offers
            else None
        )
        if plan is None or (
            seller.is_partner and not _partner_offer(seller, plan, at=at)
        ):
            raise OrderNotAllowed(
                "A plan in the cart is not for sale.",
                reason="not_for_sale",
                plan_version_id=str(plan_id),
            )
        if plan.billing_type is PlanBillingType.FREE_TRIAL:
            raise OrderNotAllowed(
                f"{plan.plan_name} is a free trial, which starts on its own - "
                f"remove it from the cart.",
                reason="trial_not_in_cart",
            )
        plans.append((plan, quantity))
    codes = [plan.product_code for plan, _ in plans]
    if len(set(codes)) != len(codes):
        raise OrderNotAllowed(
            "A cart holds one plan per product.", reason="duplicate_product"
        )
    _assert_open_for(subscription, codes, at=at)
    held = (
        {i.product_code for i in subscription.effective_items(at)}
        if subscription is not None
        else set()
    )
    for plan, _ in plans:
        if plan.plan_kind is PlanKind.ADD_ON and plan.addon_for_code not in (
            held | set(codes)
        ):
            raise OrderNotAllowed(
                f"{plan.plan_name} is an add-on for {plan.addon_for_code!r}, which "
                f"is neither held nor in the cart.",
                reason="add_on_requires_base",
                requires=plan.addon_for_code,
            )

    currency = subscription.currency if subscription is not None else account.currency
    chosen = subscription.billing_interval if subscription is not None else interval
    running = (
        subscription is not None and subscription.status is SubscriptionStatus.ACTIVE
    )
    lines = []
    # Base plans first: fulfilment adds them in this order, so an add-on's
    # base is always already on the subscription when the add-on joins.
    for plan, quantity in sorted(plans, key=lambda p: p[0].plan_kind is PlanKind.ADD_ON):
        target = _Target(kind="plan", plan=plan, product_codes=(plan.product_code,))
        priced = _price(
            ctx,
            target,
            currency=currency,
            interval=chosen,
            quantity=quantity,
            region=account.billing_region,
            at=at,
            seller=seller,
        )
        recurring = int(priced.total.minor_units)
        due = (
            prorate(
                recurring,
                period_start=subscription.current_period_start,
                period_end=subscription.current_period_end,
                at=at,
            )
            if running
            else recurring
        )
        lines.append(
            _CartLine(
                plan=plan,
                quantity=quantity,
                recurring_amount_minor=recurring,
                amount_due_minor=due,
                snapshot=priced.as_snapshot(),
                setup_fee_minor=int(priced.setup_fee_minor or 0),
            )
        )
    return Quote(
        target=_Target(kind="cart", product_codes=tuple(sorted(codes)), name="Cart"),
        currency=currency,
        billing_interval=chosen,
        quantity=1,
        recurring_amount_minor=sum(line.recurring_amount_minor for line in lines),
        amount_due_minor=sum(
            line.amount_due_minor + line.setup_fee_minor for line in lines
        ),
        prorated=running,
        is_trial=False,
        trial_days=0,
        collection_mode=account.collection_mode,
        snapshot={"currency": currency, "lines": len(lines)},
        open_subscription=subscription,
        lines=tuple(lines),
        seller=seller,
        setup_fee_minor=sum(line.setup_fee_minor for line in lines),
    )


def _quote(
    ctx: TenantContext,
    *,
    coupon_code: Any = None,
    at: datetime,
    seller: Seller = DIRECT,
    **request: Any,
) -> Quote:
    """The order as the server prices it: the plan, bundle, cart or activation
    (``_base_quote``), then the coupon off its first payment, then GST on what
    is left (ADR-058)."""
    return _finish(
        ctx,
        _base_quote(ctx, at=at, seller=seller, **request),
        coupon_code=coupon_code,
        at=at,
    )


def _finish(ctx: TenantContext, q: Quote, *, coupon_code: Any, at: datetime) -> Quote:
    """Apply a coupon and GST to a priced order. Only to what is paid now:
    a trial, a free plan or a sales-led account owes nothing, so neither
    applies (an invoice-billed renewal still carries GST - ``invoicing``)."""
    from workeasy360.commercial.billing.tax import tax_for
    from workeasy360.commercial.pricing import coupons

    if not q.requires_payment:
        return q
    coupon = None
    discount = 0
    lines = q.lines
    if coupon_code not in (None, ""):
        if q.lines:
            amounts = {line.plan.product_code: line.amount_due_minor for line in q.lines}
        else:
            # A plan or bundle (or a trial's activation) is one charge; a
            # coupon for any of its products applies to it.
            key = "+".join(q.target.product_codes) or "order"
            amounts = {key: q.amount_due_minor - q.setup_fee_minor}
        coupon = coupons.evaluate(
            coupon_code,
            currency=q.currency,
            amounts=amounts,
            products={k: frozenset(k.split("+")) for k in amounts},
            organization_id=ctx.organization_id,
            at=at,
        )
        discount = coupon.discount_minor
        if q.lines:
            lines = tuple(
                replace(
                    line, discount_minor=coupon.per_product.get(line.plan.product_code, 0)
                )
                for line in q.lines
            )
    taxable = q.amount_due_minor - discount
    tax = tax_for(q.currency, taxable)
    return replace(
        q,
        lines=lines,
        coupon=coupon,
        discount_minor=discount,
        tax=tax,
        amount_due_minor=taxable + (tax.amount_minor if tax is not None else 0),
    )


def _base_quote(
    ctx: TenantContext,
    *,
    plan_version_id: Any = None,
    bundle_version_id: Any = None,
    activate_subscription_id: Any = None,
    declined_plan_version_ids: Any = None,
    billing_interval: Any = None,
    quantity: Any = 1,
    with_trial: Any = False,
    cart_items: Any = None,
    accept_schedule: Any = False,
    at: datetime,
    seller: Seller = DIRECT,
) -> Quote:
    from workeasy360.commercial.billing.services import billing_account_or_none
    from workeasy360.commercial.subscriptions import terms
    from workeasy360.commercial.subscriptions.domain import prorate
    from workeasy360.commercial.subscriptions.selectors import sale_facts
    from workeasy360.commercial.subscriptions.services import scope_for

    # ``accept_schedule`` is the customer's consent to the dates a scheduled
    # term shows; ``place`` checks it, the price never depends on it.
    del accept_schedule

    if (
        isinstance(quantity, bool)
        or not isinstance(quantity, int)
        or not (1 <= quantity <= MAX_QUANTITY)
    ):
        raise CatalogValidationError(
            f"Quantity must be between 1 and {MAX_QUANTITY:,}.", field="quantity"
        )
    if not isinstance(with_trial, bool):
        raise CatalogValidationError(
            "with_trial must be true or false.", field="with_trial"
        )
    try:
        interval = BillingInterval(billing_interval or BillingInterval.MONTHLY.value)
    except ValueError as exc:
        raise CatalogValidationError(
            "billing_interval is not a supported interval.", field="billing_interval"
        ) from exc
    if interval is BillingInterval.ONE_TIME:
        raise CatalogValidationError(
            "A subscription renews; choose a recurring interval.",
            field="billing_interval",
        )

    account = billing_account_or_none(ctx.organization_id)
    if account is None:
        raise OrderNotAllowed(
            "Set up billing (currency and billing email) before buying.",
            reason="billing_account_required",
        )
    everything = _open_subscriptions()
    subscription = _open_subscription("", among=everything)
    if activate_subscription_id in (None, "") and any(
        s.status in _CLOSED_FOR_ORDERS for s in everything
    ):
        raise OrderNotAllowed(
            "Pay the open invoice before buying anything else.",
            reason="outstanding_balance",
        )
    if cart_items is not None:
        if any(
            v not in (None, "")
            for v in (plan_version_id, bundle_version_id, activate_subscription_id)
        ):
            raise CatalogValidationError(
                "A cart order names its plans in cart_items only.", field="cart_items"
            )
        if with_trial:
            raise OrderNotAllowed(
                "A trial starts one product at a time; a cart starts none.",
                reason="trial_not_in_cart",
            )
        return _quote_cart(
            ctx,
            items=_cart_items(cart_items),
            interval=interval,
            account=account,
            subscription=subscription,
            at=at,
            seller=seller,
        )
    named = (
        next(
            (s for s in everything if str(s.id) == str(activate_subscription_id)),
            None,
        )
        if activate_subscription_id not in (None, "")
        else None
    )
    target = _target(
        plan_version_id=plan_version_id,
        bundle_version_id=bundle_version_id,
        activate_subscription_id=activate_subscription_id,
        declined_plan_version_ids=declined_plan_version_ids,
        open_subscription=named or subscription,
        at=at,
        seller=seller,
    )

    if target.kind == "activation":
        subscription = target.subscription
        facts = [
            f
            for f in sale_facts(ctx.organization_id)
            if f.subscription_id == subscription.id
            and f.added_at <= at
            and (f.removed_at is None or f.removed_at > at)
        ]
        recurring = sum(f.total_amount_minor for f in facts)
        return Quote(
            target=target,
            currency=subscription.currency,
            billing_interval=subscription.billing_interval,
            quantity=1,
            recurring_amount_minor=recurring,
            amount_due_minor=recurring,
            prorated=False,
            is_trial=False,
            trial_days=0,
            collection_mode=account.collection_mode,
            open_subscription=subscription,
            seller=seller,
        )

    schedule = None
    if target.kind == "plan":
        # ADR-080: a plan is bought into its product's own subscription; one
        # the organization still holds is scheduled after what holds it now.
        subscription = _open_subscription(scope_for(target.plan), among=everything)
        if target.plan.plan_kind is not PlanKind.ADD_ON:
            decision = terms.decide(
                product_code=target.plan.product_code,
                plan_code=target.plan.plan_code,
                interval=interval,
                at=at,
                state=everything,
            )
            if decision.refused:
                raise OrderNotAllowed(
                    decision.refuse_message, reason=decision.refuse_reason
                )
            schedule = decision.schedule
            if schedule is not None and target.free_trial:
                raise OrderNotAllowed(
                    "This organization already has this product; a trial "
                    "cannot follow it.",
                    reason="already_owned",
                )
    if schedule is not None:
        return _scheduled_quote(
            ctx,
            target,
            schedule=schedule,
            interval=interval,
            quantity=quantity,
            account=account,
            currency=subscription.currency if subscription is not None else None,
            at=at,
            seller=seller,
        )
    if (
        subscription is not None
        and subscription.status is SubscriptionStatus.TRIALING
        and subscription.trial_ends_at is not None
        and subscription.trial_ends_at <= at
        and target.kind != "activation"
    ):
        raise OrderNotAllowed(
            "Your trial has just ended. Try again in a few minutes.",
            reason="subscription_not_open",
        )

    if target.free_trial and subscription is not None:
        raise OrderNotAllowed(
            "A free trial starts a new subscription, and this organization "
            "already has one. Choose a paid plan instead.",
            reason="subscription_exists",
        )
    if target.kind == "plan" and target.plan.plan_kind is PlanKind.ADD_ON:
        held_now = (
            {i.product_code for i in subscription.effective_items(at)}
            if subscription is not None
            else set()
        )
        if target.plan.addon_for_code not in held_now:
            raise OrderNotAllowed(
                f"{target.plan.plan_name} is an add-on for "
                f"{target.plan.addon_for_code!r}, which this organization does "
                f"not have.",
                reason="add_on_requires_base",
                requires=target.plan.addon_for_code,
            )
    _assert_open_for(subscription, target.product_codes, at=at)

    trial_days = 0
    if subscription is None and (with_trial or target.free_trial):
        trial_days = _trial_days(ctx, target)
        if target.free_trial and trial_days == 0:
            raise OrderNotAllowed(
                "This organization has already had its free trial of this product.",
                reason="trial_used",
            )

    currency = subscription.currency if subscription is not None else account.currency
    # ADR-080: a subscription that still holds lines keeps its interval (an
    # add-on joins its base's term); a product's own subscription with nothing
    # left on it starts afresh on the interval chosen now.
    holds_lines = subscription is not None and bool(subscription.effective_items(at))
    chosen = subscription.billing_interval if holds_lines else interval
    quote = _price(
        ctx,
        target,
        currency=currency,
        interval=chosen,
        quantity=quantity if target.kind == "plan" else 1,
        region=account.billing_region,
        at=at,
        seller=seller,
    )
    recurring = int(quote.total.minor_units)
    running = holds_lines and subscription.status is SubscriptionStatus.ACTIVE
    due = (
        prorate(
            recurring,
            period_start=subscription.current_period_start,
            period_end=subscription.current_period_end,
            at=at,
        )
        if running
        else recurring
    )
    # A plan's set-up fee comes with its first paid purchase (ADR-056): never
    # with a trial (nothing is paid yet) and never with a renewal.
    setup_fee = int(quote.setup_fee_minor or 0) if trial_days == 0 else 0
    return Quote(
        target=target,
        currency=currency,
        billing_interval=chosen,
        quantity=quantity if target.kind == "plan" else 1,
        recurring_amount_minor=recurring,
        amount_due_minor=due + setup_fee,
        setup_fee_minor=setup_fee,
        prorated=running,
        is_trial=trial_days > 0,
        trial_days=trial_days,
        collection_mode=account.collection_mode,
        snapshot=quote.as_snapshot(),
        open_subscription=subscription,
        seller=seller,
    )


def build_quote(
    ctx: TenantContext,
    *,
    seller: Seller = DIRECT,
    at: datetime | None = None,
    **request: Any,
) -> Quote:
    """The priced quote itself, for a caller that works out what a partner pays
    from it (ADR-063). The same path ``quote`` and ``place`` price with."""
    authz.require(ctx, MANAGE)
    return _quote(ctx, at=at or timezone.now(), seller=seller, **request)


def quote(
    ctx: TenantContext, *, seller: Seller = DIRECT, **request: Any
) -> dict[str, Any]:
    """What placing this order would cost and do - for the checkout page.
    Placing it re-derives every figure; nothing here is a commitment."""
    authz.require(ctx, MANAGE)
    return _quote(ctx, at=timezone.now(), seller=seller, **request).as_dict()


# --- placing ---------------------------------------------------------------------


def _next_number() -> str:
    with connection.cursor() as cursor:
        cursor.execute("SELECT nextval('payments_order_number_seq')")
        (value,) = cursor.fetchone()
    return f"ORD-{int(value):06d}"


def _pending_order_id() -> UUID | None:
    from workeasy360.commercial.payments.models import Order

    return (
        Order.objects.filter(status=Order.Status.PENDING_PAYMENT)
        .values_list("id", flat=True)
        .first()
    )


def _refuse_while_pending() -> None:
    pending = _pending_order_id()
    if pending is not None:
        raise OrderNotAllowed(
            "Another order is awaiting payment. Pay or cancel it first.",
            reason="order_pending",
            order_id=str(pending),
        )


def place(
    ctx: TenantContext,
    *,
    idempotency_key: str,
    seller: Seller = DIRECT,
    **request: Any,
) -> dict[str, Any]:
    """Place an order. Returns the order; ``requires_payment`` says whether the
    browser goes on to pay its invoice. Replays with the same key return the
    same order."""
    from workeasy360.commercial.payments.models import Order

    authz.require(ctx, MANAGE)
    if not idempotency_key or len(idempotency_key) > 128:
        raise CatalogValidationError(
            "An Idempotency-Key of at most 128 characters is required.",
            field="idempotency_key",
        )
    replay = Order.objects.filter(idempotency_key=idempotency_key).first()
    if replay is not None:
        _assert_same_request(ctx, replay, idempotency_key, request)
        return order_view(replay)
    _refuse_while_pending()

    now = timezone.now()
    q = _quote(ctx, at=now, seller=seller, **request)
    _refuse_partner_wallet_account(q)
    if q.schedule is not None and request.get("accept_schedule") is not True:
        raise OrderNotAllowed(
            "Confirm when the new plan starts before you pay.",
            reason="schedule_not_accepted",
            starts_at=q.schedule.starts_at.isoformat(),
        )
    if q.requires_payment:
        order = _place_payable(ctx, q, idempotency_key=idempotency_key, request=request)
    else:
        order = _place_fulfilled(ctx, q, idempotency_key=idempotency_key, request=request)
    metrics.increment(
        "commercial_orders_placed_total",
        kind=q.target.kind,
        requires_payment=str(q.requires_payment).lower(),
    )
    return order_view(order)


def _refuse_partner_wallet_account(q: Quote) -> None:
    """ADR-063: a customer whose plans its partner pays from the partner's Platform
    Wallet is never invoiced, so an ordinary order would grant a plan nobody paid
    for. Only ``place_paid_by_partner_wallet`` sells to such an account."""
    if q.collection_mode == CollectionMode.PARTNER_WALLET.value:
        raise OrderNotAllowed(
            "This customer's plans are paid by their partner from the partner's "
            "Platform Wallet. The partner activates or changes them.",
            reason="partner_wallet_account",
        )


@dataclass(frozen=True)
class WalletCharge:
    """What a partner pays from its Platform Wallet for one order (ADR-063):
    worked out above payments (the partner's purchase price is a commissions
    rule), handed in, and recorded with the order. ``detail`` is shown to the
    partner only, never to the customer."""

    amount_minor: int
    detail: dict[str, Any] = field(default_factory=dict)


class WalletChargeChanged(CommercialError):
    """The amount the partner confirmed is not what the order costs now."""

    code = "price_changed"
    http_status = 409


def place_paid_by_partner_wallet(
    ctx: TenantContext,
    *,
    seller: Seller,
    idempotency_key: str,
    wallet_id: UUID,
    price: Callable[[Quote], WalletCharge],
    expected_charge_minor: Any,
    **request: Any,
) -> dict[str, Any]:
    """A reseller activates a plan for its customer and pays from its Platform
    Wallet at its approved purchase price (ADR-063, the specification's 6.3).

    **One transaction**: the quote, the exact-amount check, the subscription
    line, the order and the wallet debit commit together or not at all - an
    overdraft (``InsufficientBalance``) leaves no line and no order. **Once**:
    the order's key is claimed and the debit's key is the order, so a retry
    returns the same order and moves no money twice. The customer is never
    invoiced (``partner_wallet`` collection) and is shown no partner price."""
    from workeasy360.commercial.payments.models import Order
    from workeasy360.commercial.subscriptions import services as subscriptions
    from workeasy360.commercial.wallets import api as wallets
    from workeasy360.commercial.wallets import ledger

    authz.require(ctx, MANAGE)
    if not idempotency_key or len(idempotency_key) > 128:
        raise CatalogValidationError(
            "An Idempotency-Key of at most 128 characters is required.",
            field="idempotency_key",
        )
    if not seller.is_partner:
        raise OrderNotAllowed(
            "Only a partner pays from its wallet.", reason="not_partner"
        )
    replay = Order.objects.filter(idempotency_key=idempotency_key).first()
    if replay is not None:
        _assert_same_request(ctx, replay, idempotency_key, request)
        return order_view(replay)
    if isinstance(expected_charge_minor, bool) or not isinstance(
        expected_charge_minor, int
    ):
        raise CatalogValidationError(
            "Confirm the amount shown before activating.", field="expected_charge_minor"
        )

    now = timezone.now()
    with transaction.atomic():
        q = _quote(ctx, at=now, seller=seller, **request)
        if q.collection_mode != CollectionMode.PARTNER_WALLET.value:
            raise OrderNotAllowed(
                "This customer pays Workeasy360 directly.", reason="not_partner_wallet"
            )
        if q.target.kind != "plan" or q.is_trial:
            raise OrderNotAllowed(
                "A plan without a trial is activated from the Platform Wallet.",
                reason="not_a_plan",
            )
        charge = price(q)
        if charge.amount_minor != expected_charge_minor:
            raise WalletChargeChanged(
                "The amount has changed since it was shown. Review it and confirm again.",
                charge_minor=charge.amount_minor,
            )
        line = subscriptions.purchase_plan(
            ctx,
            plan_version_id=q.target.plan.id,
            idempotency_key=f"order:{idempotency_key}"[:128],
            quantity=q.quantity,
            with_trial=False,
            billing_interval=q.billing_interval,
            collection_mode=CollectionMode.PARTNER_WALLET,
        )
        claim = idempotency.claim(
            organization_id=ctx.organization_id,
            scope="commercial.order.place",
            key=idempotency_key,
            arguments=_fingerprint(request),
        )
        if claim.is_replay:  # pragma: no cover - the order lookup above returns first
            return order_view(Order.objects.get(idempotency_key=idempotency_key))
        order = _new_order(ctx, q, key=idempotency_key, status=Order.Status.FULFILLED)
        order.subscription_id = line.subscription_id
        order.subscription_item_id = line.id
        order.fulfilled_at = now
        order.price_snapshot = {
            **(order.price_snapshot or {}),
            "partner_wallet": {**charge.detail, "charged_minor": charge.amount_minor},
        }
        order.save()
        entry_id = None
        if charge.amount_minor > 0:
            entry = ledger.post(
                wallet_id,
                amount=-charge.amount_minor,
                entry_type=wallets.SUBSCRIPTION,
                reason=f"Plan activation {order.number}",
                idempotency_key=f"order:{order.id}",
                actor_user_id=ctx.user_id,
                source_type="order",
                source_id=order.id,
            )
            entry_id = str(entry.id)
            order.price_snapshot["partner_wallet"]["wallet_entry_id"] = entry_id
            order.save(update_fields=["price_snapshot", "updated_at"])
        _sync_summary(order)
        audit.record(
            ctx,
            "commercial.order.fulfilled",
            resource_type="payments.order",
            resource_id=order.id,
            changes={
                "number": order.number,
                "kind": order.kind,
                "products": order.product_codes,
                "trial": False,
                "paid": True,
                "paid_by": "partner_wallet",
                "wallet_entry_id": entry_id,
            },
        )
        idempotency.complete(claim, result_ref=f"payments.order:{order.id}")
    metrics.increment(
        "commercial_orders_placed_total", kind="plan", requires_payment="partner_wallet"
    )
    return order_view(order)


def _fingerprint(request: dict[str, Any]) -> dict[str, Any]:
    return {key: request.get(key) for key in sorted(request)}


def _assert_same_request(
    ctx: TenantContext, order: Any, key: str, request: dict[str, Any]
) -> None:
    """A replayed key must carry the same arguments, or it is a conflict - the
    integration idempotency ledger's own rule, checked through it."""
    with transaction.atomic():
        claim = idempotency.claim(
            organization_id=ctx.organization_id,
            scope="commercial.order.place",
            key=key,
            arguments=_fingerprint(request),
        )
        if not claim.is_replay:  # pragma: no cover - the order exists, so the claim does
            idempotency.complete(claim, result_ref=f"payments.order:{order.id}")


def _new_order(ctx: TenantContext, q: Quote, *, key: str, status: str) -> Any:
    from workeasy360.commercial.payments.models import Order

    return Order(
        organization_id=ctx.organization_id,
        number=_next_number(),
        kind=q.target.kind,
        status=status,
        plan_version_id=q.target.plan.id if q.target.kind == "plan" else None,
        bundle_version_id=q.target.bundle.id if q.target.kind == "bundle" else None,
        subscription_id=q.target.subscription.id
        if q.target.kind == "activation"
        else None,
        declined_plan_version_ids=[str(d) for d in q.target.declined],
        quantity=q.quantity,
        billing_interval=q.billing_interval.value,
        currency=q.currency,
        description=q.description,
        product_codes=list(q.target.product_codes),
        recurring_amount_minor=q.recurring_amount_minor,
        amount_due_minor=q.amount_due_minor if q.requires_payment else 0,
        price_snapshot=q.snapshot,
        lines=[line.as_record() for line in q.lines],
        is_trial=q.is_trial,
        placed_by_user_id=ctx.user_id,
        channel=q.seller.channel,
        partner_id=q.seller.partner_id if q.seller.is_partner else None,
        coupon_code=q.coupon.code if q.coupon is not None else "",
        discount_minor=q.discount_minor if q.requires_payment else 0,
        tax_minor=q.tax_minor if q.requires_payment else 0,
        idempotency_key=key,
        starts_at=q.schedule.starts_at if q.schedule is not None else None,
    )


def _setup_fee_line(invoice: Any, plan_name: str, amount_minor: int) -> None:
    """A plan's one-time set-up fee as its own invoice line (ADR-056). It names
    no product or plan on purpose: the fee is the platform's, so the commission
    ledger - which earns only on product lines - never pays a share of it."""
    from workeasy360.commercial.payments.models import InvoiceLine

    if amount_minor <= 0:
        return
    InvoiceLine.objects.create(
        invoice=invoice,
        kind=InvoiceLine.Kind.SETUP_FEE,
        subscription_item_id=None,
        description=f"Set-up fee: {plan_name}"[:255],
        product_code="",
        plan_code="",
        bundle_code="",
        quantity=1,
        amount_minor=amount_minor,
    )


def _tax_line(invoice: Any, tax: Any) -> None:
    """GST as its own invoice line (ADR-058). Like a set-up fee it names no
    product, links to no subscription line and earns no commission."""
    from workeasy360.commercial.payments.models import InvoiceLine

    if tax is None or tax.amount_minor <= 0:
        return
    InvoiceLine.objects.create(
        invoice=invoice,
        kind=InvoiceLine.Kind.TAX,
        subscription_item_id=None,
        description=tax.description[:255],
        product_code="",
        plan_code="",
        bundle_code="",
        quantity=1,
        amount_minor=tax.amount_minor,
    )


def _coupon_note(q: Quote, discount_minor: int) -> str:
    if q.coupon is None or discount_minor <= 0:
        return ""
    return f" - coupon {q.coupon.code}"


def _release_coupon(order: Any) -> None:
    """An order that will never be paid gives its coupon use back."""
    if order.coupon_code:
        from workeasy360.commercial.pricing import coupons

        coupons.release(order.id)


def _place_payable(
    ctx: TenantContext, q: Quote, *, idempotency_key: str, request: dict[str, Any]
) -> Any:
    from workeasy360.commercial.payments.models import Invoice, InvoiceLine, Order

    now = timezone.now()
    expires = now + timedelta(hours=max(1, int(settings.ORDER_TTL_HOURS)))
    with transaction.atomic():
        claim = idempotency.claim(
            organization_id=ctx.organization_id,
            scope="commercial.order.place",
            key=idempotency_key,
            arguments=_fingerprint(request),
        )
        if claim.is_replay:
            return Order.objects.get(idempotency_key=idempotency_key)
        order = _new_order(
            ctx, q, key=idempotency_key, status=Order.Status.PENDING_PAYMENT
        )
        order.expires_at = expires
        try:
            with transaction.atomic():
                order.save()
        except IntegrityError as exc:
            pending = _pending_order_id()
            raise OrderNotAllowed(
                "Another order is awaiting payment. Pay or cancel it first.",
                reason="order_pending",
                order_id=str(pending) if pending else None,
            ) from exc
        if q.coupon is not None:
            from workeasy360.commercial.pricing import coupons

            coupons.reserve(
                q.coupon,
                organization_id=ctx.organization_id,
                order_id=order.id,
                currency=q.currency,
            )
        running = q.open_subscription
        period_end = (
            running.current_period_end
            if running is not None and q.target.kind != "activation"
            else _period_end(now, q.billing_interval)
        )
        invoice = Invoice.objects.create(
            order=order,
            subscription_id=(
                running.id
                if running is not None and running.status is SubscriptionStatus.ACTIVE
                else (q.target.subscription.id if q.target.kind == "activation" else None)
            ),
            number=_invoice_number(),
            currency=q.currency,
            total_minor=q.amount_due_minor,
            billing_interval=q.billing_interval.value,
            collection_mode=CollectionMode.AUTOMATIC.value,
            period_start=now,
            period_end=period_end,
            issued_at=now,
            due_at=expires,
        )
        if q.target.kind == "cart":
            # One invoice line per product: one payment, an itemised invoice.
            for line in q.lines:
                note = _coupon_note(q, line.discount_minor)
                InvoiceLine.objects.create(
                    invoice=invoice,
                    subscription_item_id=None,
                    description=f"{line.plan.plan_name} x{line.quantity} "
                    f"({q.billing_interval.value}){note}"[:255],
                    product_code=line.plan.product_code,
                    plan_code=line.plan.plan_code,
                    bundle_code="",
                    quantity=line.quantity,
                    amount_minor=line.amount_due_minor - line.discount_minor,
                )
                _setup_fee_line(invoice, line.plan.plan_name, line.setup_fee_minor)
        else:
            InvoiceLine.objects.create(
                invoice=invoice,
                subscription_item_id=None,
                description=f"{q.description}{_coupon_note(q, q.discount_minor)}"[:255],
                product_code=q.target.product_codes[0] if q.target.kind == "plan" else "",
                plan_code=q.target.plan.plan_code if q.target.kind == "plan" else "",
                bundle_code=q.target.bundle.bundle_code
                if q.target.kind == "bundle"
                else "",
                quantity=q.quantity,
                amount_minor=q.charge_minor,
            )
            if q.target.kind == "plan":
                _setup_fee_line(invoice, q.target.plan.plan_name, q.setup_fee_minor)
        _tax_line(invoice, q.tax)
        _sync_summary(order)
        audit.record(
            ctx,
            "commercial.order.placed",
            resource_type="payments.order",
            resource_id=order.id,
            changes={
                "number": order.number,
                "kind": order.kind,
                "products": order.product_codes,
                "amount_due_minor": order.amount_due_minor,
                "currency": order.currency,
                "prorated": q.prorated,
                "coupon": order.coupon_code or None,
                "discount_minor": order.discount_minor,
                "tax_minor": order.tax_minor,
            },
        )
        idempotency.complete(claim, result_ref=f"payments.order:{order.id}")
    return order


def _place_fulfilled(
    ctx: TenantContext, q: Quote, *, idempotency_key: str, request: dict[str, Any]
) -> Any:
    """Nothing is owed now: buy through the subscription services (which
    authorize, claim their own idempotency and notify provisioning), then
    record the order. A retry replays both steps."""
    from workeasy360.commercial.payments.models import Order
    from workeasy360.commercial.subscriptions import services as subscriptions

    inner_key = f"order:{idempotency_key}"[:128]
    line_id: UUID | None = None
    records = [line.as_record() for line in q.lines]
    if q.seller.channel == "storefront" and q.seller.partner_id and _storefront_attacher:
        # Nothing is owed (a trial, a free plan): the customer becomes the
        # storefront partner's now, before the line exists (ADR-053).
        _storefront_attacher[0](q.seller.partner_id, ctx.organization_id, ctx.user_id)
    if q.target.kind == "cart":
        # All lines or none: one transaction around each line's own
        # idempotent purchase, base plans first (the quote's order).
        with transaction.atomic():
            for n, (line, record) in enumerate(zip(q.lines, records, strict=True)):
                bought = subscriptions.purchase_plan(
                    ctx,
                    plan_version_id=line.plan.id,
                    idempotency_key=f"order:{idempotency_key}:{n}"[:128],
                    quantity=line.quantity,
                    with_trial=False,
                    billing_interval=q.billing_interval,
                    scope="",
                )
                record["subscription_item_id"] = str(bought.id)
                line_id, subscription_id = line_id or bought.id, bought.subscription_id
    elif q.target.kind == "activation":
        subscription = subscriptions.activate_subscription(
            ctx, subscription_id=q.target.subscription.id, idempotency_key=inner_key
        )
        subscription_id = subscription.id
    elif q.target.kind == "plan" and q.schedule is not None:
        # ADR-080: nothing to pay, but the product is still held - the term is
        # recorded with the order below and starts when the current one ends.
        subscription_id = None
    elif q.target.kind == "plan":
        line = subscriptions.purchase_plan(
            ctx,
            plan_version_id=q.target.plan.id,
            idempotency_key=inner_key,
            quantity=q.quantity,
            with_trial=q.is_trial,
            billing_interval=q.billing_interval,
        )
        line_id, subscription_id = line.id, line.subscription_id
    else:
        line = subscriptions.purchase_bundle(
            ctx,
            bundle_version_id=q.target.bundle.id,
            idempotency_key=inner_key,
            declined_plan_version_ids=list(q.target.declined),
            with_trial=q.is_trial,
            billing_interval=q.billing_interval,
        )
        line_id, subscription_id = line.id, line.subscription_id

    now = timezone.now()
    with transaction.atomic():
        claim = idempotency.claim(
            organization_id=ctx.organization_id,
            scope="commercial.order.place",
            key=idempotency_key,
            arguments=_fingerprint(request),
        )
        if claim.is_replay:
            return Order.objects.get(idempotency_key=idempotency_key)
        order = _new_order(ctx, q, key=idempotency_key, status=Order.Status.FULFILLED)
        order.subscription_id = subscription_id
        order.subscription_item_id = line_id
        order.lines = records
        order.fulfilled_at = now
        order.save()
        if q.target.kind == "plan" and q.schedule is not None:
            from workeasy360.commercial.subscriptions import terms

            terms.schedule_term(
                organization_id=ctx.organization_id,
                order_id=order.id,
                order_number=order.number,
                plan=q.target.plan,
                quantity=q.quantity,
                interval=q.billing_interval,
                currency=q.currency,
                snapshot=q.snapshot,
                schedule=q.schedule,
                bought_by_user_id=ctx.user_id,
                ctx=ctx,
            )
        _sync_summary(order)
        audit.record(
            ctx,
            "commercial.order.fulfilled",
            resource_type="payments.order",
            resource_id=order.id,
            changes={
                "number": order.number,
                "kind": order.kind,
                "products": order.product_codes,
                "trial": order.is_trial,
                "paid": False,
            },
        )
        idempotency.complete(claim, result_ref=f"payments.order:{order.id}")
    # ADR-078: a free plan (or a plan's own trial) opens at once, like a paid
    # order (ADR-073 G2) - the same seating, the same guarantees.
    seat_the_buyer(
        ctx.organization_id,
        user_id=ctx.user_id,
        product_codes=list(order.product_codes or []),
    )
    return order


def _period_end(start: datetime, interval: BillingInterval) -> datetime:
    from workeasy360.commercial.subscriptions.domain import add_months

    return (
        add_months(start, interval.months)
        if interval.months
        else start + timedelta(days=365)
    )


def _invoice_number() -> str:
    from workeasy360.commercial.payments.invoicing import next_invoice_number

    return next_invoice_number()


# --- cancelling, reading ----------------------------------------------------------


def _locked(order_id: UUID) -> tuple[Any, Any]:
    """``(invoice, order)``, locked in that order - the order every writer uses."""
    from workeasy360.commercial.payments.models import Invoice, Order

    invoice = Invoice.objects.select_for_update().filter(order_id=order_id).first()
    order = Order.objects.select_for_update().filter(id=order_id).first()
    return invoice, order


def cancel(ctx: TenantContext, order_id: UUID) -> dict[str, Any]:
    """Withdraw an order still awaiting payment; its invoice is voided. A
    payment that lands afterwards is refunded automatically."""
    from workeasy360.commercial.payments.models import Invoice, Order

    authz.require(ctx, MANAGE)
    with transaction.atomic():
        invoice, order = _locked(order_id)
        if order is None:
            raise OrderNotFound("No such order.", order_id=str(order_id))
        if order.status != Order.Status.PENDING_PAYMENT:
            raise OrderNotAllowed(
                "Only an order awaiting payment can be cancelled.", reason="not_pending"
            )
        now = timezone.now()
        order.status = Order.Status.CANCELLED
        order.cancelled_at = now
        order.version += 1
        order.save(update_fields=["status", "cancelled_at", "version", "updated_at"])
        if invoice is not None and invoice.status == Invoice.Status.OPEN:
            _void(invoice, reason="The order was cancelled before payment.", now=now)
        _release_coupon(order)
        _sync_summary(order)
        audit.record(
            ctx,
            "commercial.order.cancelled",
            resource_type="payments.order",
            resource_id=order.id,
            changes={"number": order.number},
        )
    return order_view(order)


def _void(invoice: Any, *, reason: str, now: datetime) -> None:
    from workeasy360.commercial.payments import wallet_orders

    invoice.status = invoice.Status.VOID
    invoice.voided_at = now
    invoice.void_reason = reason[:255]
    invoice.version += 1
    invoice.save(
        update_fields=["status", "voided_at", "void_reason", "version", "updated_at"]
    )
    # ADR-065: a withdrawn order's wallet reservation is spendable again.
    wallet_orders.release_for_invoice(invoice, why="invoice_void")


def _can_view(ctx: TenantContext) -> None:
    for key in VIEW_ANY:
        if authz.check(ctx, key).allowed:
            return
    authz.require(ctx, VIEW_ANY[0])


def order_view(order: Any) -> dict[str, Any]:
    invoice = getattr(order, "invoice", None) if order.pk else None
    return {
        "order_id": str(order.id),
        "number": order.number,
        "kind": order.kind,
        "status": order.status,
        "description": order.description,
        "product_codes": list(order.product_codes or []),
        "currency": order.currency,
        "billing_interval": order.billing_interval,
        "quantity": order.quantity,
        "recurring_amount_minor": order.recurring_amount_minor,
        "amount_due_minor": order.amount_due_minor,
        "coupon_code": order.coupon_code or None,
        "discount_minor": order.discount_minor,
        "tax_minor": order.tax_minor,
        "is_trial": order.is_trial,
        "starts_at": order.starts_at.isoformat() if order.starts_at else None,
        "channel": order.channel or "direct",
        # ADR-063: who paid, never what a partner paid (the customer reads this).
        "paid_by": "partner_wallet"
        if "partner_wallet" in (order.price_snapshot or {})
        else None,
        "requires_payment": order.status == order.Status.PENDING_PAYMENT,
        "invoice_id": str(invoice.id) if invoice is not None else None,
        "invoice_number": invoice.number if invoice is not None else None,
        "created_at": order.created_at.isoformat(),
        "expires_at": order.expires_at.isoformat() if order.expires_at else None,
        "paid_at": order.paid_at.isoformat() if order.paid_at else None,
        "fulfilled_at": order.fulfilled_at.isoformat() if order.fulfilled_at else None,
        "cancelled_at": order.cancelled_at.isoformat() if order.cancelled_at else None,
        "failure_reason": order.failure_reason,
        "lines": [
            {key: line.get(key) for key in _LINE_VIEW_KEYS}
            for line in (order.lines or [])
        ],
    }


#: What a cart line shows a reader (its price snapshot stays server-side).
_LINE_VIEW_KEYS = (
    "product_code",
    "plan_name",
    "quantity",
    "recurring_amount_minor",
    "amount_due_minor",
    "subscription_item_id",
)


def orders(
    ctx: TenantContext, *, limit: int = PAGE_SIZE, cursor: str | None = None
) -> dict[str, Any]:
    """The organization's orders, newest first, keyset-paginated. Two queries
    (orders with their invoices joined) whatever the page size."""
    from django.db.models import Q

    from workeasy360.commercial.payments.models import Order

    _can_view(ctx)
    limit = max(1, min(int(limit or PAGE_SIZE), MAX_PAGE))
    rows = Order.objects.select_related("invoice").order_by("-created_at", "-id")
    after = decode_cursor(cursor)
    if after is not None:
        rows = rows.filter(
            Q(created_at__lt=after[0]) | Q(created_at=after[0], id__lt=after[1])
        )
    page = list(rows[: limit + 1])
    more = len(page) > limit
    page = page[:limit]
    return {
        "results": [order_view(o) for o in page],
        "next_cursor": encode_cursor(page[-1].created_at, page[-1].id)
        if more and page
        else None,
        "has_more": more,
    }


def order_detail(ctx: TenantContext, order_id: UUID) -> dict[str, Any]:
    from workeasy360.commercial.payments.models import Order

    _can_view(ctx)
    order = Order.objects.select_related("invoice").filter(id=order_id).first()
    if order is None:
        raise OrderNotFound("No such order.", order_id=str(order_id))
    return order_view(order)


# --- settlement and fulfilment (no actor) -----------------------------------------


def mark_paid(invoice: Any, *, at: datetime) -> UUID | None:
    """Called by settlement, inside its transaction, when an order's invoice
    has just become paid (the invoice is already locked). Returns the order to
    fulfil after commit, or ``None`` if it was not awaiting payment."""
    from workeasy360.commercial.payments.models import Order

    order = (
        Order.unscoped.select_for_update()
        .filter(id=invoice.order_id, organization_id=invoice.organization_id)
        .first()
    )
    if order is None or order.status != Order.Status.PENDING_PAYMENT:
        return None
    order.status = Order.Status.PAID
    order.paid_at = at
    order.version += 1
    order.save(update_fields=["status", "paid_at", "version", "updated_at"])
    _sync_summary(order)
    return order.id


def fulfil(organization_id: UUID, order_id: UUID) -> str:
    """Add what a paid order bought. Idempotent: anything but a ``paid``
    order is left alone. ``fulfilled`` or ``failed`` (then refunded)."""
    from workeasy360.commercial.payments.models import Order
    from workeasy360.commercial.subscriptions import system
    from workeasy360.commercial.subscriptions.hooks import notify_commercial_change
    from workeasy360.integration.scheduling.services import routing_context
    from workeasy360.platform.tenancy.context import tenant_context
    from workeasy360.platform.tenancy.db import organization_db_scope

    ctx = routing_context(organization_id)
    if ctx is None:
        return "gone"
    refund_attempt: UUID | None = None
    with (
        tenant_context(ctx),
        organization_db_scope(organization_id),
        transaction.atomic(),
    ):
        invoice, order = _locked(order_id)
        if order is None or order.status != Order.Status.PAID:
            return "noop"
        buyer, bought = order.placed_by_user_id, list(order.product_codes or [])
        now = timezone.now()
        added: dict[str, Any] = {}
        if order.kind == Order.Kind.WALLET:
            return _fulfil_wallet_order(order, organization_id, now)
        try:
            with transaction.atomic():
                _attach_storefront(order, organization_id)
                if order.kind == Order.Kind.CART:
                    # Every line or none: a line that can no longer be added
                    # fails the whole order, which is then refunded in full.
                    line = None
                    for record in order.lines:
                        subscription, item = system.add_paid_line(
                            ctx,
                            plan_version_id=UUID(record["plan_version_id"]),
                            bundle_version_id=None,
                            declined_plan_version_ids=[],
                            quantity=int(record["quantity"]),
                            billing_interval=BillingInterval(order.billing_interval),
                            snapshot=record["snapshot"],
                            order_number=order.number,
                            scope="",
                        )
                        added[record["product_code"]] = item
                        line = line or item
                elif order.kind == Order.Kind.ACTIVATION:
                    subscription = system.activate_paid(
                        ctx,
                        subscription_id=order.subscription_id,
                        order_number=order.number,
                    )
                    line = None
                elif order.kind == Order.Kind.PLAN and order.starts_at is not None:
                    subscription, line = _fulfil_scheduled(ctx, order, now)
                else:
                    subscription, line = system.add_paid_line(
                        ctx,
                        plan_version_id=order.plan_version_id,
                        bundle_version_id=order.bundle_version_id,
                        declined_plan_version_ids=[
                            UUID(d) for d in order.declined_plan_version_ids or []
                        ],
                        quantity=order.quantity,
                        billing_interval=BillingInterval(order.billing_interval),
                        snapshot=order.price_snapshot,
                        order_number=order.number,
                    )
        except CommercialError as exc:
            order.status = Order.Status.FAILED
            order.failure_reason = str(exc.context.get("reason") or "unfulfillable")[:64]
            order.version += 1
            order.save(
                update_fields=["status", "failure_reason", "version", "updated_at"]
            )
            _release_coupon(order)
            _sync_summary(order)
            audit.record_system(
                organization_id,
                "commercial.order.failed",
                resource_type="payments.order",
                resource_id=order.id,
                changes={"number": order.number, "reason": order.failure_reason},
                reason="A paid order could no longer be fulfilled; its payment is refunded.",
            )
            refund_attempt = _succeeded_attempt(invoice)
            outcome = "failed"
        else:
            if subscription is not None:
                _link_invoice(invoice, order, subscription, line, by_product=added)
            order.status = Order.Status.FULFILLED
            order.fulfilled_at = now
            order.subscription_id = subscription.id if subscription is not None else None
            order.subscription_item_id = line.id if line is not None else None
            if added:
                order.lines = [
                    {**r, "subscription_item_id": str(added[r["product_code"]].id)}
                    for r in order.lines
                ]
            order.version += 1
            order.save(
                update_fields=[
                    "status",
                    "fulfilled_at",
                    "subscription",
                    "subscription_item_id",
                    "lines",
                    "version",
                    "updated_at",
                ]
            )
            _sync_summary(order)
            audit.record_system(
                organization_id,
                "commercial.order.fulfilled",
                resource_type="payments.order",
                resource_id=order.id,
                changes={
                    "number": order.number,
                    "products": order.product_codes,
                    "paid": True,
                },
                reason="The order's payment was confirmed.",
            )
            outcome = "fulfilled"
    if outcome == "fulfilled":
        notify_commercial_change(organization_id)
        # ADR-073 (G2): after provisioning has granted the seats (the listener
        # is synchronous), so "Open" works for the person who paid.
        seat_the_buyer(organization_id, user_id=buyer, product_codes=bought)
    elif refund_attempt is not None:
        from workeasy360.commercial.payments.refunds import refund_automatically

        refund_automatically(
            organization_id,
            refund_attempt,
            reason="The order could not be fulfilled after payment.",
        )
    metrics.increment("commercial_orders_fulfilment_total", outcome=outcome)
    logger.info("payments.order.fulfilment", order_id=str(order_id), outcome=outcome)
    return outcome


def _fulfil_scheduled(ctx: TenantContext, order: Any, now: datetime) -> tuple[Any, Any]:
    """A paid plan the customer bought while still holding the product
    (ADR-080). Decided again now: if what held it has ended in the meantime the
    plan starts at once; otherwise the paid term is recorded and starts when
    the current one ends. ``(None, None)`` when scheduled."""
    from workeasy360.commercial.subscriptions import system, terms

    plan = catalog.require_plan_version(order.plan_version_id)
    interval = BillingInterval(order.billing_interval)
    decision = terms.decide(
        product_code=plan.product_code,
        plan_code=plan.plan_code,
        interval=interval,
        at=now,
    )
    if decision.refused:
        raise CommercialError(decision.refuse_message, reason=decision.refuse_reason)
    if decision.schedule is None:
        return system.add_paid_line(
            ctx,
            plan_version_id=order.plan_version_id,
            bundle_version_id=None,
            declined_plan_version_ids=[],
            quantity=order.quantity,
            billing_interval=interval,
            snapshot=order.price_snapshot,
            order_number=order.number,
        )
    terms.schedule_term(
        organization_id=order.organization_id,
        order_id=order.id,
        order_number=order.number,
        plan=plan,
        quantity=order.quantity,
        interval=interval,
        currency=order.currency,
        snapshot=order.price_snapshot,
        schedule=decision.schedule,
        bought_by_user_id=order.placed_by_user_id,
    )
    return None, None


def link_scheduled_term(term: Any, subscription: Any, line: Any) -> None:
    """ADR-080: a scheduled term has started. Its order's invoice *is* the new
    first period's: it takes that period, so the period invoicing finds it
    invoiced and paid and never bills it again. Runs inside the system
    transaction that started the term (``subscriptions.system.apply_term``)."""
    from workeasy360.commercial.payments.models import Invoice, InvoiceLine, Order

    organization_id = term.organization_id
    order = (
        Order.unscoped.select_for_update()
        .filter(id=term.order_id, organization_id=organization_id)
        .first()
    )
    if order is None:
        return
    invoice = (
        Invoice.unscoped.select_for_update()
        .filter(order_id=order.id, organization_id=organization_id)
        .first()
    )
    if invoice is not None and invoice.subscription_id is None:
        invoice.subscription_id = subscription.id
        invoice.period_start = subscription.current_period_start
        invoice.period_end = subscription.current_period_end
        invoice.version += 1
        invoice.save(
            update_fields=[
                "subscription",
                "period_start",
                "period_end",
                "version",
                "updated_at",
            ]
        )
        InvoiceLine.unscoped.filter(
            organization_id=organization_id,
            invoice=invoice,
            subscription_item_id__isnull=True,
            product_code=term.product_code,
            kind=InvoiceLine.Kind.CHARGE,
        ).update(subscription_item_id=line.id)
    order.subscription_id = subscription.id
    order.subscription_item_id = line.id
    order.version += 1
    order.save(
        update_fields=["subscription", "subscription_item_id", "version", "updated_at"]
    )
    _sync_summary(order)


def _scheduled_quote(
    ctx: TenantContext,
    target: Any,
    *,
    schedule: Any,
    interval: BillingInterval,
    quantity: Any,
    account: Any,
    currency: str | None,
    at: datetime,
    seller: Seller,
) -> Quote:
    """A plan that starts when the current holding ends (ADR-080): the full
    term at today's price, no proration (nothing is shared with the current
    period), and the set-up fee only with the product's first paid plan."""
    from workeasy360.commercial.subscriptions.selectors import has_paid_for

    quote = _price(
        ctx,
        target,
        currency=currency or account.currency,
        interval=interval,
        quantity=quantity,
        region=account.billing_region,
        at=at,
        seller=seller,
    )
    recurring = int(quote.total.minor_units)
    first_paid = schedule.current_kind != "plan" and not has_paid_for(
        ctx.organization_id, product_code=target.plan.product_code
    )
    setup_fee = int(quote.setup_fee_minor or 0) if first_paid else 0
    return Quote(
        target=target,
        currency=currency or account.currency,
        billing_interval=interval,
        quantity=quantity,
        recurring_amount_minor=recurring,
        amount_due_minor=recurring + setup_fee,
        setup_fee_minor=setup_fee,
        prorated=False,
        is_trial=False,
        trial_days=0,
        collection_mode=account.collection_mode,
        snapshot=quote.as_snapshot(),
        open_subscription=None,
        seller=seller,
        schedule=schedule,
    )


def _fulfil_wallet_order(order: Any, organization_id: UUID, now: datetime) -> str:
    """Credit the wallet a paid top-up or credit pack was for. Inside fulfilment's
    transaction; re-driving it credits nothing, because the ledger's key is the order."""
    from workeasy360.commercial.payments import wallet_orders
    from workeasy360.commercial.payments.models import Order

    entry = wallet_orders.credit_for_order(order)
    order.status = Order.Status.FULFILLED
    order.fulfilled_at = now
    order.version += 1
    order.save(update_fields=["status", "fulfilled_at", "version", "updated_at"])
    _sync_summary(order)
    audit.record_system(
        organization_id,
        "commercial.order.fulfilled",
        resource_type="payments.order",
        resource_id=order.id,
        changes={"number": order.number, "wallet_entry": str(entry.id), "paid": True},
        reason="The order's payment was confirmed.",
    )
    metrics.increment("commercial_orders_fulfilment_total", outcome="fulfilled")
    return "fulfilled"


#: ADR-073 (G2): what seating the buyer did, by outcome - ``assigned``,
#: ``already_seated``, ``pool_full``, ``not_a_member``, ``failed``.
BUYER_SEATS = "commercial_order_buyer_seats_total"


def seat_the_buyer(
    organization_id: UUID, *, user_id: UUID | None, product_codes: list[str]
) -> list[str]:
    """Give the member who placed a paid order a seat in each **per-seat**
    product it bought, as a trial seats its starter (``trials._seat_the_starter``),
    so the buyer can open what they paid for without first assigning
    themselves a seat (ADR-073, G2). Returns the products a seat was assigned in.

    Runs after the order's transaction has committed and provisioning has
    granted the capacity. Each guarantee is the existing one, not a new one:

    - **never beyond the pool** - ``seats.assign_seat`` locks every grant in the
      pool and counts under the lock; a full pool leaves the order fulfilled and
      the seat for an administrator to assign;
    - **idempotent** - a seat the member already holds is kept, and
      ``assign_seat`` returns an existing assignment rather than taking a second;
    - **only a current member** - the membership is read and held
      ``FOR NO KEY UPDATE`` (``active_membership_exists(lock=True)``), so a
      removal waits for this transaction and then releases what it wrote.

    Best effort, like the trial's: a failure is logged and counted, never
    raised - the payment has been taken and the order is fulfilled either way.
    """
    from workeasy360.contracts.enums import LicensingMode, MembershipStatus
    from workeasy360.contracts.errors import SeatLimitReached
    from workeasy360.contracts.ports.catalog import get_product_directory
    from workeasy360.contracts.values.identifiers import ProductCode
    from workeasy360.integration.scheduling.services import routing_context
    from workeasy360.platform.entitlements.services import seats
    from workeasy360.platform.organizations import selectors as org_selectors
    from workeasy360.platform.tenancy.context import tenant_context
    from workeasy360.platform.tenancy.db import organization_db_scope

    if user_id is None or not product_codes:
        return []
    directory = get_product_directory()
    per_seat: list[str] = []
    for code in dict.fromkeys(product_codes):
        try:
            descriptor = directory.get(ProductCode(code))
        except ValueError:
            continue
        if descriptor is not None and descriptor.licensing_mode == LicensingMode.PER_SEAT:
            per_seat.append(code)
    ctx = routing_context(organization_id)
    if not per_seat or ctx is None:
        return []
    assigned: list[str] = []
    try:
        with tenant_context(ctx), organization_db_scope(organization_id):
            member = org_selectors.membership_for_user(ctx, user_id)
            if (
                member is None
                or member["status"] != MembershipStatus.ACTIVE.value
                or not org_selectors.active_membership_exists(
                    ctx, member["id"], lock=True
                )
            ):
                metrics.increment(BUYER_SEATS, outcome="not_a_member")
                return []
            membership_id = member["id"]
            for code in per_seat:
                if membership_id in seats.held_by(organization_id, pool_key=code):
                    metrics.increment(BUYER_SEATS, outcome="already_seated")
                    continue
                try:
                    assignment = seats.assign_seat(
                        organization_id,
                        pool_key=code,
                        membership_id=membership_id,
                        assigned_by_membership_id=None,
                    )
                except SeatLimitReached:
                    metrics.increment(BUYER_SEATS, outcome="pool_full")
                    continue
                audit.record_system(
                    organization_id,
                    "commercial.order.buyer_seat_assigned",
                    resource_type="SeatAssignment",
                    resource_id=str(assignment.id),
                    changes={"product_code": code, "membership_id": str(membership_id)},
                    reason="The member who paid for the product holds one of its seats.",
                )
                metrics.increment(BUYER_SEATS, outcome="assigned")
                assigned.append(code)
    except Exception as exc:
        metrics.increment(BUYER_SEATS, outcome="failed")
        logger.error(
            "payments.order.buyer_seat_failed",
            organization_id=str(organization_id),
            error_type=type(exc).__name__,
        )
        return []
    return assigned


def _succeeded_attempt(invoice: Any) -> UUID | None:
    from workeasy360.commercial.payments.models import PaymentAttempt

    if invoice is None:
        return None
    return (
        PaymentAttempt.objects.filter(invoice=invoice, status="succeeded")
        .exclude(provider_key="manual")
        .order_by("-completed_at")
        .values_list("id", flat=True)
        .first()
    )


def _link_invoice(
    invoice: Any,
    order: Any,
    subscription: Any,
    line: Any,
    *,
    by_product: dict[str, Any] | None = None,
) -> None:
    """Name the subscription the order's invoice paid for. When the order
    opened the subscription (or converted a trial), its invoice *is* the first
    period's: it takes that period, so the period invoicing finds it invoiced
    and paid and never bills it again. A cart's invoice lines are each linked
    to the subscription line of their own product (``by_product``)."""
    from workeasy360.commercial.payments.models import InvoiceLine

    if invoice is None:
        return
    fields = []
    if invoice.subscription_id is None or order.kind == order.Kind.ACTIVATION:
        invoice.subscription_id = subscription.id
        invoice.period_start = subscription.current_period_start
        invoice.period_end = subscription.current_period_end
        fields += ["subscription", "period_start", "period_end"]
    if fields:
        invoice.version += 1
        invoice.save(update_fields=[*fields, "version", "updated_at"])
    if by_product:
        for code, item in by_product.items():
            InvoiceLine.objects.filter(
                invoice=invoice,
                subscription_item_id__isnull=True,
                product_code=code,
                kind=InvoiceLine.Kind.CHARGE,
            ).update(subscription_item_id=item.id)
        return
    if line is not None:
        # Only charges pay for a subscription line: set-up fees and GST
        # (ADR-056, ADR-058) stay unlinked, so commission never earns on them.
        unlinked = InvoiceLine.objects.filter(
            invoice=invoice,
            subscription_item_id__isnull=True,
            kind=InvoiceLine.Kind.CHARGE,
        )
        if order.kind == order.Kind.PLAN:
            # A plan order's set-up fee line names no product (ADR-056) and
            # pays for no subscription line: it stays unlinked.
            unlinked = unlinked.exclude(product_code="")
        unlinked.update(subscription_item_id=line.id)


def process_due(organization_id: UUID, moment: datetime) -> dict[str, int]:
    """The clock's part: expire orders unpaid past their time (voiding their
    invoices) and re-drive any paid order whose fulfilment was lost."""
    from workeasy360.commercial.payments.invoicing import organization_scope
    from workeasy360.commercial.payments.models import Invoice, Order

    expired = 0
    with organization_scope(
        organization_id, reason="Expire orders unpaid past their time"
    ):
        stale = list(
            Order.unscoped.filter(
                organization_id=organization_id,
                status=Order.Status.PENDING_PAYMENT,
                expires_at__lte=moment,
            ).values_list("id", flat=True)[:200]
        )
        for order_id in stale:
            with transaction.atomic():
                invoice = (
                    Invoice.unscoped.select_for_update()
                    .filter(organization_id=organization_id, order_id=order_id)
                    .first()
                )
                order = (
                    Order.unscoped.select_for_update()
                    .filter(organization_id=organization_id, id=order_id)
                    .first()
                )
                if order is None or order.status != Order.Status.PENDING_PAYMENT:
                    continue
                order.status = Order.Status.EXPIRED
                order.version += 1
                order.save(update_fields=["status", "version", "updated_at"])
                if invoice is not None and invoice.status == Invoice.Status.OPEN:
                    _void(invoice, reason="The order expired before payment.", now=moment)
                _release_coupon(order)
                _sync_summary(order)
                audit.record_system(
                    organization_id,
                    "commercial.order.expired",
                    resource_type="payments.order",
                    resource_id=order.id,
                    changes={"number": order.number},
                    reason="The order was not paid in time.",
                )
                expired += 1
        # Paid a while ago and still not fulfilled: the after-commit call was
        # lost (a crash, a deploy). A minute's slack keeps the clock from
        # racing the webhook's own fulfilment.
        lost = list(
            Order.unscoped.filter(
                organization_id=organization_id,
                status=Order.Status.PAID,
                paid_at__lte=moment - timedelta(minutes=1),
            ).values_list("id", flat=True)[:50]
        )
    redriven = sum(fulfil(organization_id, order_id) == "fulfilled" for order_id in lost)
    return {"expired_orders": expired, "fulfilled_orders": redriven}


# --- projections -------------------------------------------------------------------


def _sync_summary(order: Any) -> None:
    """Keep the staff projection in step, in the order's own transaction."""
    from workeasy360.commercial.payments.models import OrderSummary

    OrderSummary.objects.update_or_create(
        order_id=order.id,
        defaults={
            "organization_id": order.organization_id,
            "number": order.number,
            "kind": order.kind,
            "status": order.status,
            "description": order.description,
            "product_codes": list(order.product_codes or []),
            "currency": order.currency,
            "amount_due_minor": order.amount_due_minor,
            "recurring_amount_minor": order.recurring_amount_minor,
            "channel": order.channel or "direct",
            "partner_id": order.partner_id,
            "plan_names": _plan_names(order),
            "subscription_item_ids": _item_ids(order),
            "created_at": order.created_at or timezone.now(),
            "paid_at": order.paid_at,
        },
    )


def _plan_names(order: Any) -> list[str]:
    """The plans an order sells, by name (a cart's lines; a plan's own name;
    a bundle's or an activation's description)."""
    if order.lines:
        return [str(line.get("plan_name") or "") for line in order.lines]
    if order.plan_version_id:
        plan = catalog.plan_version(order.plan_version_id)
        if plan is not None:
            return [plan.plan_name]
    return [order.description]


def _item_ids(order: Any) -> list[str]:
    ids = [
        str(line["subscription_item_id"])
        for line in (order.lines or [])
        if line.get("subscription_item_id")
    ]
    if not ids and order.subscription_item_id:
        ids = [str(order.subscription_item_id)]
    return ids


def on_invoice_voided(invoice: Any, *, at: datetime) -> None:
    """Staff voided an order's invoice: the order is withdrawn with it.
    Inside the caller's transaction, with the invoice already locked."""
    from workeasy360.commercial.payments.models import Order

    if invoice.order_id is None:
        return
    order = (
        Order.unscoped.select_for_update()
        .filter(id=invoice.order_id, organization_id=invoice.organization_id)
        .first()
    )
    if order is None or order.status != Order.Status.PENDING_PAYMENT:
        return
    order.status = Order.Status.CANCELLED
    order.cancelled_at = at
    order.version += 1
    order.save(update_fields=["status", "cancelled_at", "version", "updated_at"])
    _release_coupon(order)
    _sync_summary(order)


#: The purchase sources an order can have (ADR-053), as the staff list filters them:
#: ``direct`` (the customer in the Store), ``partner`` (a reseller placing it for
#: its customer) and ``storefront`` (a white-label partner's branded Store).
ORDER_CHANNELS: Final = ("direct", "partner", "storefront")


def staff_orders(
    ctx: TenantContext,
    *,
    status: str | None = None,
    channel: str | None = None,
    limit: int = PAGE_SIZE,
    cursor: str | None = None,
    search: str | None = None,
    start: datetime | None = None,
    end: datetime | None = None,
) -> dict[str, Any]:
    """Every order across customers, newest first (``platform.staff_payment.view``).
    One query for the page, one for the customers' names. ``channel`` filters by
    purchase source (2026-11-10: Store orders and partner activations).

    Admin UX Phase 3: ``search`` matches the order number or the customer's name (a
    subquery of the organizations whose name matches, composed into the same
    statement); ``start``/``end`` keep the orders placed in ``[start, end)``. Every
    filter composes, and the cursor pages within them."""
    from django.db.models import Q

    from workeasy360.commercial.payments.models import Order, OrderSummary
    from workeasy360.platform.organizations.selectors import (
        organization_ids_matching,
        organization_names,
    )

    authz.require(ctx, STAFF_VIEW)
    limit = max(1, min(int(limit or PAGE_SIZE), MAX_PAGE))
    rows = OrderSummary.objects.order_by("-created_at", "-order_id")
    if status:
        if status not in Order.Status.values:
            raise CatalogValidationError("Unknown order status.", field="status")
        rows = rows.filter(status=status)
    if channel:
        if channel not in ORDER_CHANNELS:
            raise CatalogValidationError("Unknown purchase source.", field="channel")
        rows = rows.filter(channel=channel)
    term = (search or "").strip()[:40]
    if term:
        rows = rows.filter(
            Q(number__icontains=term)
            | Q(organization_id__in=organization_ids_matching(term))
        )
    if start is not None:
        rows = rows.filter(created_at__gte=start)
    if end is not None:
        rows = rows.filter(created_at__lt=end)
    after = decode_cursor(cursor)
    if after is not None:
        rows = rows.filter(
            Q(created_at__lt=after[0]) | Q(created_at=after[0], order_id__lt=after[1])
        )
    page = list(rows[: limit + 1])
    more = len(page) > limit
    page = page[:limit]
    names = organization_names({row.organization_id for row in page})
    return {
        "results": [
            {
                "order_id": str(row.order_id),
                "organization_id": str(row.organization_id),
                "organization_name": names.get(row.organization_id, ""),
                "number": row.number,
                "kind": row.kind,
                "status": row.status,
                "description": row.description,
                "product_codes": list(row.product_codes or []),
                "currency": row.currency,
                "amount_due_minor": row.amount_due_minor,
                "created_at": row.created_at.isoformat(),
                "paid_at": row.paid_at.isoformat() if row.paid_at else None,
                # Purchase source and its reference (the partner that sold it).
                "channel": row.channel or "direct",
                "partner_id": str(row.partner_id) if row.partner_id else None,
            }
            for row in page
        ],
        "next_cursor": encode_cursor(page[-1].created_at, page[-1].order_id)
        if more and page
        else None,
        "has_more": more,
    }


def paid_orders_by_product(*, start: Any, end: Any) -> dict[str, Any]:
    """Orders paid in ``[start, end)``: how many, and per product code (a bundle
    order counts once for each of its products, so the per-product figures can
    add up to more than ``orders``). For the Super Admin dashboard, whose
    caller has already authorized. Codes and counts only."""
    from collections import Counter

    from workeasy360.commercial.payments.models import OrderSummary

    per_product: Counter[str] = Counter()
    orders = 0
    rows = OrderSummary.objects.filter(paid_at__gte=start, paid_at__lt=end).values_list(
        "product_codes", flat=True
    )
    for codes in rows.iterator():
        orders += 1
        per_product.update(set(codes or []))
    return {"orders": orders, "by_product": dict(per_product)}


def paid_order_count(*, start: Any, end: Any) -> int:
    """How many orders were paid in ``[start, end)``."""
    from workeasy360.commercial.payments.models import OrderSummary

    return OrderSummary.objects.filter(paid_at__gte=start, paid_at__lt=end).count()


def recent_orders_for_organizations(
    organization_ids: list[UUID], *, limit: int = 20
) -> list[dict[str, Any]]:
    """The latest orders of these organizations, from the staff projection -
    for a staff view that has already authorised the organizations (the user
    directory's detail page). One query."""
    from workeasy360.commercial.payments.models import OrderSummary

    if not organization_ids:
        return []
    return [
        {
            "order_id": str(row.order_id),
            "organization_id": str(row.organization_id),
            "number": row.number,
            "status": row.status,
            "description": row.description,
            "currency": row.currency,
            "amount_due_minor": row.amount_due_minor,
            "created_at": row.created_at.isoformat(),
        }
        for row in OrderSummary.objects.filter(
            organization_id__in=organization_ids
        ).order_by("-created_at")[: max(1, min(limit, 50))]
    ]


def paid_orders_by_channel(*, start: Any, end: Any) -> list[dict[str, Any]]:
    """Orders paid in ``[start, end)`` by seller channel (``direct``, ``partner``
    - a reseller ordering for its customer - and ``storefront`` - a white-label
    store), partner and currency: count and amount. For the Super Admin Store
    dashboard, whose caller has authorized. One query."""
    from django.db.models import Count, Sum

    from workeasy360.commercial.payments.models import OrderSummary

    return [
        {
            "channel": row["channel"] or "direct",
            "partner_id": row["partner_id"],
            "currency": row["currency"],
            "orders": row["n"],
            "amount_minor": int(row["amount"] or 0),
        }
        for row in OrderSummary.objects.filter(paid_at__gte=start, paid_at__lt=end)
        .values("channel", "partner_id", "currency")
        .annotate(n=Count("order_id"), amount=Sum("amount_due_minor"))
    ]
