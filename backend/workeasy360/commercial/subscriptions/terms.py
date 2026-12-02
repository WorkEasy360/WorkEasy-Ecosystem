"""Buying a plan of a product the organization already holds (ADR-080).

Before ADR-080 a paid plan bought during a trial either was refused ("This
organization already has that product") or cut the trial short. The customer
loses nothing now: what they already have keeps running to its natural end,
and the paid term bought today starts there.

Three answers, decided here from durable state and never by the page:

- **now** - the product is not held (or what held it has ended): an ordinary
  purchase into the product's own subscription.
- **schedule** - a trial, a free plan or a paid plan still holds it: the new
  plan is paid for now and starts when that ends (``Schedule``). The customer
  must accept the dates before paying (``accept_schedule``).
- **refuse** - with a reason the checkout can explain: the same plan is
  already held and renews by itself, a term is already waiting, the plan is
  billed on agreed terms, the account owes money, or the product comes with a
  bundle.

What a waiting term is, and how it starts, is ``models.ScheduledTerm`` and
``system.apply_term``. This module reads in the request's own tenant context
and writes only the term row, never a subscription.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from django.db import IntegrityError, transaction

from workeasy360.contracts.enums import (
    BillingInterval,
    CollectionMode,
    SubscriptionStatus,
)
from workeasy360.contracts.errors import CommercialError
from workeasy360.contracts.values.tenant import TenantContext
from workeasy360.platform.audit import services as audit
from workeasy360.platform.observability.logging import get_logger
from workeasy360.platform.observability.metrics import metrics

logger = get_logger(__name__)

#: The due-work timer that starts a term on time (``system.apply_term``).
TERM_TIMER = "commercial.subscriptions.term"

TERMS_SCHEDULED = "commercial_terms_scheduled_total"

_OWING = (
    SubscriptionStatus.PAST_DUE,
    SubscriptionStatus.GRACE,
    SubscriptionStatus.SUSPENDED,
)


@dataclass(frozen=True)
class Holding:
    """What gives the organization a product right now."""

    #: ``product_trial``, ``trial`` (a subscription's own trial), ``free_plan``,
    #: ``plan`` (paid) or ``bundle`` (a bundle's component).
    kind: str
    ref: UUID
    plan_code: str
    interval: str
    #: When it ends by itself: the trial's end, the period's end, or an
    #: earlier date the line or the subscription is set to stop.
    ends_at: datetime
    subscription: Any = None
    item: Any = None
    trial: Any = None


@dataclass(frozen=True)
class Schedule:
    """When a term bought now would start, and what it follows."""

    starts_at: datetime
    ends_at: datetime
    replaces: str
    replaces_ref: UUID
    current_plan_code: str
    current_kind: str

    def as_dict(self) -> dict[str, Any]:
        return {
            "starts_at": self.starts_at.isoformat(),
            "ends_at": self.ends_at.isoformat(),
            "replaces": self.replaces,
            "current_plan_code": self.current_plan_code,
            "current_kind": self.current_kind,
        }


@dataclass(frozen=True)
class Decision:
    schedule: Schedule | None = None
    refuse_reason: str = ""
    refuse_message: str = ""

    @property
    def refused(self) -> bool:
        return bool(self.refuse_reason)


def term_end(starts_at: datetime, interval: BillingInterval) -> datetime:
    from datetime import timedelta

    from workeasy360.commercial.subscriptions.domain import add_months

    months = interval.months
    return add_months(starts_at, months) if months else starts_at + timedelta(days=365)


def _ends(subscription: Any, item: Any) -> datetime:
    end = (
        subscription.trial_ends_at
        if subscription.status is SubscriptionStatus.TRIALING
        and subscription.trial_ends_at is not None
        else subscription.current_period_end
    )
    for stop in (item.removed_at, subscription.cancel_at):
        if stop is not None and stop < end:
            end = stop
    return end


def holding(
    product_code: str,
    at: datetime,
    *,
    state: Any = None,
    trials: Any = None,
) -> Holding | None:
    """What holds ``product_code`` at ``at`` in the current tenant, if anything.

    A subscription line wins over a product trial (provisioning makes the same
    choice: a trial adds nothing once a line holds the product).
    """
    from workeasy360.commercial.subscriptions import selectors

    if state is None:
        state = selectors.subscriptions_for_organization()
    for subscription in state:
        if subscription.status is SubscriptionStatus.EXPIRED:
            continue
        if not subscription.grants_access_at(at):
            continue
        for item in subscription.effective_items(at):
            if item.product_code != product_code:
                continue
            if item.is_derived:
                kind = "bundle"
            elif subscription.status is SubscriptionStatus.TRIALING:
                kind = "trial"
            elif not item.total_amount_minor:
                kind = "free_plan"
            else:
                kind = "plan"
            return Holding(
                kind=kind,
                ref=item.id,
                plan_code=item.plan_code,
                interval=item.interval or subscription.billing_interval.value,
                ends_at=_ends(subscription, item),
                subscription=subscription,
                item=item,
            )
    if trials is None:
        trials = selectors.product_trials()
    for trial in trials:
        if trial.product_code == product_code and trial.is_effective_at(at):
            return Holding(
                kind="product_trial",
                ref=trial.id,
                plan_code=trial.plan_code,
                interval="",
                ends_at=trial.ends_at,
                trial=trial,
            )
    return None


_REPLACES = {
    "product_trial": "product_trial",
    "trial": "trial",
    "free_plan": "free_plan",
    "plan": "plan",
}


def _day(moment: datetime) -> str:
    return f"{moment:%d %b %Y}"


def decide(
    *,
    product_code: str,
    plan_code: str,
    interval: BillingInterval,
    at: datetime,
    state: Any = None,
    trials: Any = None,
) -> Decision:
    """Now, schedule or refuse - see the module docstring."""
    from workeasy360.commercial.subscriptions.selectors import scheduled_terms

    waiting = scheduled_terms(product_code=product_code)
    if waiting:
        return Decision(
            refuse_reason="change_scheduled",
            refuse_message=(
                "A new plan for this product is already paid for and starts on "
                f"{_day(waiting[0].starts_at)}. You can change it after it starts."
            ),
        )
    held = holding(product_code, at, state=state, trials=trials)
    if held is None:
        return Decision()
    if held.kind == "bundle":
        return Decision(
            refuse_reason="already_owned",
            refuse_message=(
                "This product comes with a bundle your organization holds. "
                "Change the bundle instead."
            ),
        )
    subscription = held.subscription
    if subscription is not None:
        if subscription.collection_mode and (
            subscription.collection_mode != CollectionMode.AUTOMATIC.value
        ):
            return Decision(
                refuse_reason="already_owned",
                refuse_message=(
                    "Your plan for this product is billed on agreed terms. "
                    "Contact support or your partner to change it."
                ),
            )
        if subscription.status in _OWING:
            return Decision(
                refuse_reason="outstanding_balance",
                refuse_message="Pay the open invoice before buying anything else.",
            )
        if subscription.status is SubscriptionStatus.CANCELLED:
            return Decision(
                refuse_reason="subscription_not_open",
                refuse_message=(
                    "This subscription is ending. Buy again once it has ended."
                ),
            )
    if (
        held.kind == "plan"
        and held.plan_code == plan_code
        and held.interval == interval.value
        and held.item is not None
        and held.item.removed_at is None
    ):
        return Decision(
            refuse_reason="already_owned",
            refuse_message=(
                "You already have this plan. It renews on "
                f"{_day(held.ends_at)}; choose another plan to change it."
            ),
        )
    if held.ends_at <= at:
        return Decision()
    return Decision(
        schedule=Schedule(
            starts_at=held.ends_at,
            ends_at=term_end(held.ends_at, interval),
            replaces=_REPLACES[held.kind],
            replaces_ref=held.ref,
            current_plan_code=held.plan_code,
            current_kind=held.kind,
        )
    )


def schedule_term(
    *,
    organization_id: UUID,
    order_id: UUID,
    order_number: str,
    plan: Any,
    quantity: int,
    interval: BillingInterval,
    currency: str,
    snapshot: dict[str, Any],
    schedule: Schedule,
    bought_by_user_id: UUID | None,
    ctx: TenantContext | None = None,
) -> Any:
    """Record the paid term, in the caller's transaction and tenant context,
    and set the timer that starts it. Idempotent per order. Raises
    ``CommercialError`` (``change_scheduled``) when another term already
    waits - the caller refunds."""
    from workeasy360.commercial.subscriptions.models import ScheduledTerm
    from workeasy360.integration.scheduling import services as scheduling

    existing = ScheduledTerm.objects.filter(order_id=order_id).first()
    if existing is not None:
        return existing
    term = ScheduledTerm(
        organization_id=organization_id,
        product_code=plan.product_code,
        plan_version_id=plan.id,
        plan_code=plan.plan_code,
        quantity=quantity,
        billing_interval=interval.value,
        currency=currency,
        price_snapshot=snapshot,
        order_id=order_id,
        order_number=order_number,
        replaces=schedule.replaces,
        replaces_ref=schedule.replaces_ref,
        starts_at=schedule.starts_at,
        ends_at=schedule.ends_at,
        bought_by_user_id=bought_by_user_id,
    )
    try:
        with transaction.atomic():
            term.save()
    except IntegrityError as exc:
        raise CommercialError(
            "A new plan for this product is already waiting to start.",
            reason="change_scheduled",
        ) from exc
    scheduling.schedule(
        TERM_TIMER,
        organization_id=organization_id,
        target_id=term.id,
        due_at=term.starts_at,
    )
    changes = {
        "plan": plan.plan_code,
        "plan_version": plan.version,
        "order": order_number,
        "starts_at": term.starts_at.isoformat(),
        "ends_at": term.ends_at.isoformat(),
        "replaces": term.replaces,
    }
    if ctx is not None:
        audit.record(
            ctx,
            "commercial.subscription.term_scheduled",
            resource_type="subscriptions.scheduled_term",
            resource_id=term.id,
            changes=changes,
        )
    else:
        audit.record_system(
            organization_id,
            "commercial.subscription.term_scheduled",
            resource_type="subscriptions.scheduled_term",
            resource_id=term.id,
            changes=changes,
            reason="A paid order bought a plan that starts when the current one ends.",
        )
    metrics.increment(TERMS_SCHEDULED, replaces=term.replaces)
    logger.info(
        "commercial.term.scheduled",
        term_id=str(term.id),
        product_code=plan.product_code,
        starts_at=term.starts_at.isoformat(),
    )
    return term
