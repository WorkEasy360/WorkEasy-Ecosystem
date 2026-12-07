"""Subscription read queries, returning DTOs.

``commercial/provisioning`` computes entitlements from what this module
returns and never queries subscription tables itself (F-6). Selectors are the
contract; models are an implementation detail.

Two of these functions run **outside any request tenant context**, because
provisioning and reconciliation are cross-tenant by nature. They therefore
use the audited ``unscoped`` manager inside ``unscoped_access(reason=...)``,
exactly as ``platform/entitlements/selectors.py`` already does for the same
reason. Application scoping is relaxed; PostgreSQL RLS is not, so a caller
that has not entered an organization's database scope still sees nothing.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from django.db.models import Prefetch

from workeasy360.contracts.enums import (
    BillingInterval,
    ProductTrialStatus,
    RenewalPolicy,
    SubscriptionStatus,
)

UNSCOPED_REASON = (
    "Entitlement computation and reconciliation read commercial state "
    "outside a request tenant context"
)


@dataclass(frozen=True, slots=True)
class SubscriptionItemDTO:
    """One commercialised line, as provisioning sees it."""

    id: UUID
    subscription_id: UUID
    plan_version_id: UUID | None
    bundle_version_id: UUID | None
    product_code: str
    plan_code: str
    bundle_code: str
    seat_pool: str
    quantity: int
    added_at: datetime
    removed_at: datetime | None
    is_derived: bool
    #: ADR-080: what the line costs a period (``None``: an unpriced bundle
    #: component), and its interval - a free plan is a priced line at 0.
    total_amount_minor: int | None = None
    interval: str = ""
    #: ADR-084: the seats per unit the line was agreed with (``None`` before).
    included_seats: int | None = None

    def is_effective_at(self, moment: datetime) -> bool:
        if self.added_at > moment:
            return False
        return self.removed_at is None or self.removed_at > moment

    @property
    def source_ref(self) -> str:
        """The soft reference recorded on every entitlement this line causes.

        Per **item**, not per subscription: an organization holding CRM from
        both a bundle and a standalone plan has two sources, and collapsing
        them would make "most generous wins" unable to see that there are two.
        """
        return f"subscriptions.item:{self.id}"


@dataclass(frozen=True, slots=True)
class SubscriptionDTO:
    """One subscription and its lines."""

    id: UUID
    organization_id: UUID
    status: SubscriptionStatus
    currency: str
    billing_interval: BillingInterval
    renewal_policy: RenewalPolicy
    current_period_start: datetime
    current_period_end: datetime
    trial_ends_at: datetime | None
    cancel_at: datetime | None
    ended_at: datetime | None
    version: int
    items: tuple[SubscriptionItemDTO, ...]
    #: ADR-063: who is invoiced (``partner_wallet``: the partner pays from its wallet).
    collection_mode: str = ""
    #: ADR-080: the product this subscription is for; ``""`` organization-wide.
    product_code: str = ""
    activated_at: datetime | None = None

    def access_ends_at(self) -> datetime | None:
        candidates = [value for value in (self.cancel_at, self.ended_at) if value]
        if self.status is SubscriptionStatus.TRIALING and self.trial_ends_at:
            candidates.append(self.trial_ends_at)
        return min(candidates) if candidates else None

    def grants_access_at(self, moment: datetime) -> bool:
        """Whether this subscription grants anything at ``moment``.

        Expiry is a positive, durable decision - a date that has arrived -
        not an absence of information, so computing it here is consistent
        with "absence of information never revokes".
        """
        if self.status is SubscriptionStatus.EXPIRED:
            return False
        ends = self.access_ends_at()
        return ends is None or ends > moment

    def effective_items(self, moment: datetime) -> tuple[SubscriptionItemDTO, ...]:
        """Plan lines in force at ``moment``.

        Bundle lines are excluded: they are the priced commercial line, and
        what the customer may *use* comes from the plan lines the bundle
        expanded into. Including both would grant the same product twice.
        """
        return tuple(
            item
            for item in self.items
            if item.plan_version_id is not None and item.is_effective_at(moment)
        )


@dataclass(frozen=True, slots=True)
class ProductTrialDTO:
    """One product trial, as provisioning and the console see it (Phase 11)."""

    id: UUID
    organization_id: UUID
    product_code: str
    plan_version_id: UUID
    plan_code: str
    seats: int
    duration_days: int
    source: str
    status: ProductTrialStatus
    started_at: datetime
    ends_at: datetime
    ended_at: datetime | None
    #: Who started it: the one person the automatic activation seats by itself.
    started_by_user_id: UUID | None = None

    def is_effective_at(self, moment: datetime) -> bool:
        """Whether it grants a trial at ``moment``: still ``active`` and inside
        its window. Time, not the sweeper, ends access - so a trial whose
        ``ends_at`` has passed grants nothing even before its row is marked."""
        return (
            self.status is ProductTrialStatus.ACTIVE
            and self.started_at <= moment < self.ends_at
        )

    @property
    def source_ref(self) -> str:
        """The soft reference recorded on the entitlement this trial causes."""
        return f"subscriptions.trial:{self.id}"


def _trial_dto(row) -> ProductTrialDTO:
    return ProductTrialDTO(
        id=row.id,
        organization_id=row.organization_id,
        product_code=row.product_code,
        plan_version_id=row.plan_version_id,
        plan_code=row.plan_code,
        seats=row.seats,
        duration_days=row.duration_days,
        source=row.source,
        status=ProductTrialStatus(row.status),
        started_at=row.started_at,
        ends_at=row.ends_at,
        ended_at=row.ended_at,
        started_by_user_id=row.started_by_user_id,
    )


def _item_dto(row) -> SubscriptionItemDTO:
    return SubscriptionItemDTO(
        id=row.id,
        subscription_id=row.subscription_id,
        plan_version_id=row.plan_version_id,
        bundle_version_id=row.bundle_version_id,
        product_code=row.product_code,
        plan_code=row.plan_code,
        bundle_code=row.bundle_code,
        seat_pool=row.seat_pool,
        quantity=row.quantity,
        added_at=row.added_at,
        removed_at=row.removed_at,
        is_derived=row.parent_item_id is not None,
        total_amount_minor=row.total_amount_minor,
        interval=row.interval,
        included_seats=row.included_seats,
    )


def _subscription_dto(row) -> SubscriptionDTO:
    return SubscriptionDTO(
        id=row.id,
        organization_id=row.organization_id,
        status=SubscriptionStatus(row.status),
        currency=row.currency,
        billing_interval=BillingInterval(row.billing_interval),
        renewal_policy=RenewalPolicy(row.renewal_policy),
        current_period_start=row.current_period_start,
        current_period_end=row.current_period_end,
        trial_ends_at=row.trial_ends_at,
        cancel_at=row.cancel_at,
        ended_at=row.ended_at,
        version=row.version,
        items=tuple(_item_dto(item) for item in row.items.all()),
        collection_mode=row.collection_mode,
        product_code=row.product_code,
        activated_at=row.activated_at,
    )


def _with_items(queryset):
    """Two queries for any number of subscriptions and lines.

    Without the prefetch this is one query per subscription inside the
    provisioning loop - the classic N+1, and in the one place where it is
    least visible because nobody watches a reconciliation job's query count.
    Pinned by ``test_entitlement_provisioning_query_count_is_bounded``.
    """
    from workeasy360.commercial.subscriptions.models import SubscriptionItem

    return queryset.prefetch_related(
        Prefetch(
            "items",
            queryset=SubscriptionItem.objects.order_by("added_at", "id"),
        )
    )


def commercial_state(organization_id: UUID) -> tuple[SubscriptionDTO, ...]:
    """Every subscription an organization holds, with its lines.

    The complete input to ``compute_entitlements``. Returns *all*
    subscriptions rather than only live ones, because whether a subscription
    still grants anything is a function of time that the computation applies
    at its own ``at`` - filtering here would bake "now" into the read and
    break recomputation for a historical instant.
    """
    from workeasy360.commercial.subscriptions.models import Subscription, SubscriptionItem
    from workeasy360.platform.tenancy.db import assert_tenant_scope, organization_db_scope
    from workeasy360.platform.tenancy.unscoped import unscoped_access

    # Both isolation layers. ``unscoped_access`` relaxes application scoping;
    # RLS is not relaxed by it, and with no tenant variable set the policy
    # matches zero rows - which would make this return an empty commercial
    # state and provisioning expire everything the customer holds.
    with (
        unscoped_access(
            reason=UNSCOPED_REASON, module="commercial.subscriptions.selectors"
        ),
        organization_db_scope(organization_id),
    ):
        # Expected scope verified, not assumed. This read is the input whose
        # emptiness makes provisioning revoke everything, so the one thing it
        # must never do is return an empty result because its own scope did
        # not take effect. Free: the scope records what it bound, so this is
        # a ContextVar comparison rather than a round trip.
        assert_tenant_scope(organization_id, what="commercial_state")
        rows = (
            Subscription.unscoped.filter(organization_id=organization_id)
            .prefetch_related(
                Prefetch(
                    "items",
                    queryset=SubscriptionItem.unscoped.order_by("added_at", "id"),
                )
            )
            .order_by("created_at")
        )
        return tuple(_subscription_dto(row) for row in rows)


def commercial_trials(organization_id: UUID) -> tuple[ProductTrialDTO, ...]:
    """Every product trial an organization has had, oldest first.

    The second input to ``compute_entitlements``, read exactly the way
    ``commercial_state`` is: outside a request, inside one organization's
    database scope, with the scope asserted rather than assumed - an empty
    answer caused by a scope that did not take effect would expire every trial.
    """
    from workeasy360.commercial.subscriptions.models import ProductTrial
    from workeasy360.platform.tenancy.db import assert_tenant_scope, organization_db_scope
    from workeasy360.platform.tenancy.unscoped import unscoped_access

    with (
        unscoped_access(
            reason=UNSCOPED_REASON, module="commercial.subscriptions.selectors"
        ),
        organization_db_scope(organization_id),
    ):
        assert_tenant_scope(organization_id, what="commercial_trials")
        rows = ProductTrial.unscoped.filter(organization_id=organization_id).order_by(
            "started_at", "id"
        )
        return tuple(_trial_dto(row) for row in rows)


def product_trials() -> tuple[ProductTrialDTO, ...]:
    """Every product trial visible in the current tenant context."""
    from workeasy360.commercial.subscriptions.models import ProductTrial

    return tuple(
        _trial_dto(row) for row in ProductTrial.objects.order_by("started_at", "id")
    )


def trial(trial_id: UUID) -> ProductTrialDTO | None:
    """One product trial of the current tenant, or ``None`` - another
    organization's id resolves to nothing, exactly like an unknown one."""
    from workeasy360.commercial.subscriptions.models import ProductTrial

    row = ProductTrial.objects.filter(id=trial_id).first()
    return _trial_dto(row) if row is not None else None


def paid_product_codes(
    subscriptions: tuple[SubscriptionDTO, ...], moment: datetime
) -> frozenset[str]:
    """Products a *paid* line grants at ``moment``.

    A line on a subscription that is still ``trialing`` is not paid, and an
    expired subscription grants nothing. What is left is what makes a product
    trial redundant: the customer owns the product.
    """
    return frozenset(
        item.product_code
        for subscription in subscriptions
        if subscription.status is not SubscriptionStatus.TRIALING
        and subscription.grants_access_at(moment)
        for item in subscription.effective_items(moment)
        if item.product_code
    )


@dataclass(frozen=True, slots=True)
class SaleFactDTO:
    """One priced line, with the commercial snapshot it was sold under.

    The input to commission accrual (``commercial/commissions``). Everything
    in it is read from **immutable** columns of the item and its subscription
    - the price snapshot is frozen by trigger, ``added_at`` never moves - so a
    commission computed from it today equals one computed next year.

    ``predecessor_total_minor`` is set when this line *continues* another of
    the same product on the same subscription (the outgoing line was closed at
    the instant this one opened): a plan or quantity change, which earns on
    the increase only, never on the whole new price again.

    ``subscription_activated_at`` is when the subscription first became a paid
    relationship (``activate`` converts a trial; a purchase without a trial is
    active at once). It stays ``None`` for a trial that never converts - the
    one sale the platform itself knows was never paid for.
    """

    item_id: UUID
    organization_id: UUID
    subscription_id: UUID
    product_code: str
    plan_code: str
    bundle_code: str
    quantity: int
    added_at: datetime
    removed_at: datetime | None
    total_amount_minor: int
    currency: str
    interval: str
    price_source: str
    predecessor_total_minor: int | None
    predecessor_currency: str
    subscription_status: SubscriptionStatus
    subscription_cancelled_at: datetime | None
    subscription_cancel_at: datetime | None
    subscription_activated_at: datetime | None = None
    #: ADR-053: the catalog versions sold, so a margin can find the list price.
    plan_version_id: UUID | None = None
    bundle_version_id: UUID | None = None
    #: ADR-063: who pays. ``partner_wallet`` lines were bought by the reseller at
    #: its purchase price, so they earn it no margin or commission.
    subscription_collection_mode: str = ""

    @property
    def source_ref(self) -> str:
        return f"subscriptions.item:{self.item_id}"


def organization_of_subscription(subscription_id: object) -> UUID | None:
    """The organization a subscription belongs to - for a control-plane screen
    naming the customer a wallet renewal paid for (ADR-063). Nothing else."""
    from workeasy360.commercial.subscriptions.models import Subscription
    from workeasy360.platform.tenancy.unscoped import unscoped_access

    try:
        wanted = UUID(str(subscription_id))
    except ValueError:
        return None
    with unscoped_access(
        reason="A partner's wallet movement names the customer it renewed",
        module="commercial.subscriptions.selectors",
    ):
        return (
            Subscription.unscoped.filter(id=wanted)
            .values_list("organization_id", flat=True)
            .first()
        )


def sale_facts(organization_id: UUID) -> tuple[SaleFactDTO, ...]:
    """Every priced, directly-sold line of one organization, oldest first.

    Bundle lines are included (they are the priced line); their derived
    components are not (they carry no price). Two queries regardless of size:
    the lines, and the closed lines they may continue.
    """
    from workeasy360.commercial.subscriptions.models import SubscriptionItem
    from workeasy360.platform.tenancy.db import assert_tenant_scope, organization_db_scope
    from workeasy360.platform.tenancy.unscoped import unscoped_access

    with (
        unscoped_access(
            reason="Commission accrual reads priced sale facts outside a request",
            module="commercial.subscriptions.selectors",
        ),
        organization_db_scope(organization_id),
    ):
        assert_tenant_scope(organization_id, what="sale_facts")
        rows = list(
            SubscriptionItem.unscoped.filter(
                organization_id=organization_id,
                parent_item__isnull=True,
                total_amount_minor__isnull=False,
            )
            .select_related("subscription")
            .order_by("added_at", "id")
        )
        # A continuation: another line of the same subscription and product
        # that was closed exactly when this one opened.
        closed_at = {}
        for row in rows:
            if row.removed_at is not None and row.product_code:
                closed_at[(row.subscription_id, row.product_code, row.removed_at)] = row

        facts = []
        for row in rows:
            predecessor = (
                closed_at.get((row.subscription_id, row.product_code, row.added_at))
                if row.product_code
                else None
            )
            if predecessor is row:
                predecessor = None
            sub = row.subscription
            facts.append(
                SaleFactDTO(
                    item_id=row.id,
                    organization_id=row.organization_id,
                    subscription_id=row.subscription_id,
                    product_code=row.product_code,
                    plan_code=row.plan_code,
                    bundle_code=row.bundle_code,
                    quantity=row.quantity,
                    added_at=row.added_at,
                    removed_at=row.removed_at,
                    total_amount_minor=row.total_amount_minor,
                    currency=row.currency,
                    interval=row.interval,
                    price_source=row.price_source,
                    predecessor_total_minor=(
                        predecessor.total_amount_minor if predecessor else None
                    ),
                    predecessor_currency=predecessor.currency if predecessor else "",
                    subscription_status=SubscriptionStatus(sub.status),
                    subscription_cancelled_at=sub.cancelled_at,
                    subscription_cancel_at=sub.cancel_at,
                    subscription_activated_at=sub.activated_at,
                    plan_version_id=row.plan_version_id,
                    bundle_version_id=row.bundle_version_id,
                    subscription_collection_mode=sub.collection_mode,
                )
            )
        return tuple(facts)


def first_trial_started_at(organization_id: UUID) -> datetime | None:
    """When this organization started its first product trial, or ``None`` -
    the Trial step of a referral funnel (ADR-054). Read outside a request, in
    the organization's own scope, as ``sale_facts`` is."""
    from django.db.models import Min

    from workeasy360.commercial.subscriptions.models import ProductTrial
    from workeasy360.platform.tenancy.db import assert_tenant_scope, organization_db_scope
    from workeasy360.platform.tenancy.unscoped import unscoped_access

    with (
        unscoped_access(
            reason="Referral funnel reads when a referred customer started a trial",
            module="commercial.subscriptions.selectors",
        ),
        organization_db_scope(organization_id),
    ):
        assert_tenant_scope(organization_id, what="first_trial_started_at")
        return ProductTrial.unscoped.filter(organization_id=organization_id).aggregate(
            first=Min("started_at")
        )["first"]


def subscriptions_due_for_attention(organization_id: UUID, *, at: datetime) -> list[UUID]:
    """Subscriptions of **one** organization whose timestamps have passed.

    Per organization rather than one cross-tenant scan, because a scan is not
    available: every tenant table matches zero rows without a tenant
    variable. The caller enumerates organizations from the control plane and
    enters each one's scope, which is the shape 03-multi-tenancy.md requires
    of any job that spans tenants.

    One query rather than three, because "trial ended", "cancellation due"
    and "period elapsed" are all the same condition - a durable timestamp
    that is now in the past - and three scans of one table for one reason is
    three times the load for no extra information.
    """
    from django.db.models import Q

    from workeasy360.commercial.subscriptions.models import Subscription
    from workeasy360.platform.tenancy.db import assert_tenant_scope, organization_db_scope
    from workeasy360.platform.tenancy.unscoped import unscoped_access

    with (
        unscoped_access(
            reason=UNSCOPED_REASON, module="commercial.subscriptions.selectors"
        ),
        organization_db_scope(organization_id),
    ):
        assert_tenant_scope(organization_id, what="subscriptions_due_for_attention")
        return list(
            Subscription.unscoped.filter(organization_id=organization_id)
            .filter(
                Q(trial_ends_at__lte=at, status=SubscriptionStatus.TRIALING.value)
                | Q(cancel_at__lte=at, status=SubscriptionStatus.CANCELLED.value)
                | Q(current_period_end__lte=at)
            )
            .exclude(status=SubscriptionStatus.EXPIRED.value)
            .values_list("id", flat=True)
        )


@dataclass(frozen=True, slots=True)
class ScheduledTermDTO:
    """A paid term bought now that starts later (ADR-080)."""

    id: UUID
    organization_id: UUID
    product_code: str
    plan_version_id: UUID
    plan_code: str
    quantity: int
    billing_interval: str
    currency: str
    total_amount_minor: int | None
    order_id: UUID
    order_number: str
    replaces: str
    replaces_ref: UUID | None
    starts_at: datetime
    ends_at: datetime
    status: str
    applied_at: datetime | None
    subscription_id: UUID | None
    subscription_item_id: UUID | None
    failure_reason: str


def _term_dto(row: Any) -> ScheduledTermDTO:
    snapshot = row.price_snapshot or {}
    return ScheduledTermDTO(
        id=row.id,
        organization_id=row.organization_id,
        product_code=row.product_code,
        plan_version_id=row.plan_version_id,
        plan_code=row.plan_code,
        quantity=row.quantity,
        billing_interval=row.billing_interval,
        currency=row.currency,
        total_amount_minor=snapshot.get("total_amount_minor"),
        order_id=row.order_id,
        order_number=row.order_number,
        replaces=row.replaces,
        replaces_ref=row.replaces_ref,
        starts_at=row.starts_at,
        ends_at=row.ends_at,
        status=row.status,
        applied_at=row.applied_at,
        subscription_id=row.subscription_id,
        subscription_item_id=row.subscription_item_id,
        failure_reason=row.failure_reason,
    )


def terms_due(organization_id: UUID, *, at: datetime) -> list[UUID]:
    """Scheduled terms of **one** organization whose start has arrived - read
    the way ``subscriptions_due_for_attention`` is, inside its own scope."""
    from workeasy360.commercial.subscriptions.models import ScheduledTerm
    from workeasy360.platform.tenancy.db import assert_tenant_scope, organization_db_scope
    from workeasy360.platform.tenancy.unscoped import unscoped_access

    with (
        unscoped_access(
            reason=UNSCOPED_REASON, module="commercial.subscriptions.selectors"
        ),
        organization_db_scope(organization_id),
    ):
        assert_tenant_scope(organization_id, what="terms_due")
        return list(
            ScheduledTerm.unscoped.filter(
                organization_id=organization_id,
                status=ScheduledTerm.Status.SCHEDULED,
                starts_at__lte=at,
            )
            .order_by("starts_at", "id")
            .values_list("id", flat=True)
        )


# --- request-context reads ------------------------------------------------


def scheduled_terms(*, product_code: str | None = None) -> tuple[ScheduledTermDTO, ...]:
    """The current tenant's terms still waiting to start (ADR-080)."""
    from workeasy360.commercial.subscriptions.models import ScheduledTerm

    rows = ScheduledTerm.objects.filter(status=ScheduledTerm.Status.SCHEDULED)
    if product_code is not None:
        rows = rows.filter(product_code=product_code)
    return tuple(_term_dto(row) for row in rows.order_by("starts_at", "id"))


def scheduled_term_for_order(order_id: UUID) -> ScheduledTermDTO | None:
    """The term an order paid for, whatever its state (current tenant)."""
    from workeasy360.commercial.subscriptions.models import ScheduledTerm

    row = ScheduledTerm.objects.filter(order_id=order_id).first()
    return _term_dto(row) if row is not None else None


def subscription_detail(subscription_id: UUID) -> SubscriptionDTO | None:
    """One subscription, read inside the caller's tenant context.

    Uses the scoped manager, so a subscription id belonging to another tenant
    simply does not resolve - the IDOR case is closed by the manager rather
    than by an ownership check this function could forget.
    """
    from workeasy360.commercial.subscriptions.models import Subscription

    row = _with_items(Subscription.objects.filter(id=subscription_id)).first()
    return _subscription_dto(row) if row is not None else None


def item_codes(subscription_item_id: UUID) -> tuple[str, str] | None:
    """``(product_code, plan_code)`` of one line of the current tenant, or None.

    For a partner's product-scope check before it changes a line: scoped by
    the manager, so another tenant's line id resolves to nothing.
    """
    from workeasy360.commercial.subscriptions.models import SubscriptionItem

    row = (
        SubscriptionItem.objects.filter(id=subscription_item_id)
        .values_list("product_code", "plan_code")
        .first()
    )
    return (row[0], row[1]) if row is not None else None


@dataclass(frozen=True, slots=True)
class LineStandingDTO:
    """Where one line stands: its subscription, that subscription's status, and
    when the line ends (``None`` while it runs on)."""

    subscription_id: UUID
    subscription_status: SubscriptionStatus
    removed_at: datetime | None


def line_standing(subscription_item_id: UUID) -> LineStandingDTO | None:
    """One line of the current tenant (ADR-073: a refund deciding what ending
    its access means), or None - another tenant's line id resolves to nothing."""
    from workeasy360.commercial.subscriptions.models import SubscriptionItem

    row = (
        SubscriptionItem.objects.filter(id=subscription_item_id)
        .values_list("subscription_id", "subscription__status", "removed_at")
        .first()
    )
    if row is None:
        return None
    return LineStandingDTO(
        subscription_id=row[0],
        subscription_status=SubscriptionStatus(row[1]),
        removed_at=row[2],
    )


def subscriptions_for_organization() -> tuple[SubscriptionDTO, ...]:
    """Every subscription visible in the current tenant context."""
    from workeasy360.commercial.subscriptions.models import Subscription

    rows = _with_items(Subscription.objects.all()).order_by("created_at")
    return tuple(_subscription_dto(row) for row in rows)


def trialled_product_codes(organization_id: UUID) -> frozenset[str]:
    """Every product this organization has ever trialled - product trials and
    the older plan-level (subscription) trials - in two queries. The batch form
    of ``has_used_a_trial``, for a page that draws a card per product."""
    from workeasy360.commercial.subscriptions.models import (
        ProductTrial,
        SubscriptionItem,
    )

    product_trials = set(
        ProductTrial.objects.filter(organization_id=organization_id).values_list(
            "product_code", flat=True
        )
    )
    plan_trials = set(
        SubscriptionItem.objects.filter(
            organization_id=organization_id, subscription__trial_ends_at__isnull=False
        )
        .exclude(product_code="")
        .values_list("product_code", flat=True)
    )
    return frozenset(product_trials | plan_trials)


def has_used_a_trial(organization_id: UUID, *, product_code: str) -> bool:
    """Whether this organization has ever trialled this product.

    Derived from durable history rather than a "has_trialled" flag: a flag is
    one data-fix away from being reset, and items are never deleted, so the
    history is the stronger source. This is the enforcement point for trial
    abuse that the architecture places at the platform level - per-domain
    limits and signup fingerprinting are separate and live in identity.
    """
    from workeasy360.commercial.subscriptions.models import (
        ProductTrial,
        SubscriptionItem,
    )

    if ProductTrial.objects.filter(
        organization_id=organization_id, product_code=product_code
    ).exists():
        return True
    return SubscriptionItem.objects.filter(
        organization_id=organization_id,
        product_code=product_code,
        subscription__trial_ends_at__isnull=False,
    ).exists()


def trial_history(organization_id: UUID, *, product_code: str) -> list[tuple[str, Any]]:
    """``(status, ended)`` for every trial this organization had of this product
    (ADR-078's repeat rule): product trials with the moment each stopped
    granting (``ended_at``, else ``ends_at``), and older plan-level trials with
    their subscription's trial end. Two queries."""
    from workeasy360.commercial.subscriptions.models import (
        ProductTrial,
        SubscriptionItem,
    )

    rows: list[tuple[str, Any]] = [
        (status, ended_at or ends_at)
        for status, ended_at, ends_at in ProductTrial.objects.filter(
            organization_id=organization_id, product_code=product_code
        ).values_list("status", "ended_at", "ends_at")
    ]
    rows += [
        ("ended", ends)
        for ends in SubscriptionItem.objects.filter(
            organization_id=organization_id,
            product_code=product_code,
            subscription__trial_ends_at__isnull=False,
        ).values_list("subscription__trial_ends_at", flat=True)
    ]
    return rows


def has_paid_for(organization_id: UUID, *, product_code: str) -> bool:
    """Whether this organization ever held a paid line of this product (a
    subscription that was activated) - ADR-078's "new customers only"."""
    from workeasy360.commercial.subscriptions.models import SubscriptionItem

    return SubscriptionItem.objects.filter(
        organization_id=organization_id,
        product_code=product_code,
        subscription__activated_at__isnull=False,
    ).exists()


def person_trialled_elsewhere(
    user_id: UUID, organization_ids: Any, *, product_code: str
) -> bool:
    """Whether ``user_id`` started a trial of this product in any of
    ``organization_ids`` (their *other* organizations, from the access
    directory). Each is read in its own database scope - row-level security
    is never bypassed - with application scoping relaxed audibly."""
    from workeasy360.commercial.subscriptions.models import ProductTrial
    from workeasy360.platform.tenancy.db import organization_db_scope
    from workeasy360.platform.tenancy.unscoped import unscoped_access

    with unscoped_access(
        reason="One trial per person: the person's own other organizations",
        module="commercial.subscriptions.selectors",
    ):
        for organization_id in organization_ids:
            with organization_db_scope(organization_id):
                if ProductTrial.unscoped.filter(
                    organization_id=organization_id,
                    product_code=product_code,
                    started_by_user_id=user_id,
                ).exists():
                    return True
    return False


def plan_name_lines(organization_id: Any) -> list[dict[str, Any]]:
    """An organization's live subscription lines on ordinary plans - no trial
    days on the version, not a free-trial plan, no trial end on the subscription
    - with each plan's name, for the read-only report of plans named "Trial"
    that are sold as ordinary plans (QA BUG-001, 2026-12-04). The caller has
    entered the organization's database scope (row-level policy); nothing here
    writes."""
    from workeasy360.commercial.subscriptions.models import SubscriptionItem

    rows = (
        SubscriptionItem.unscoped.filter(
            subscription__organization_id=organization_id,
            removed_at__isnull=True,
            plan_version__trial_days=0,
            subscription__trial_ends_at__isnull=True,
        )
        .exclude(plan_version__plan__billing_type="free_trial")
        .exclude(subscription__status__in=["expired", "cancelled"])
        .select_related("subscription", "plan_version__plan")
    )
    lines = []
    for item in rows:
        plan = item.plan_version.plan
        sub = item.subscription
        lines.append(
            {
                "organization_id": str(sub.organization_id),
                "subscription_id": str(sub.id),
                "product_code": item.product_code,
                "plan_code": plan.code,
                "plan_name": plan.name,
                "status": str(sub.status),
                "renewal_policy": str(sub.renewal_policy),
                "current_period_end": sub.current_period_end.isoformat(),
                "created_at": sub.created_at.isoformat(),
            }
        )
    return lines
