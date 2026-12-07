"""Write operations for the launcher: seat assignment and the launch
decision. Both are application services in the sense every other module in
this codebase uses the term - authorization and audit live here, never in
the view (F-7, C7).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from workeasy360.contracts.values.tenant import TenantContext
from workeasy360.platform.launcher.access import (
    AppAccessDecision,
    SignInTarget,
    can_launch_product,
    sign_in_target,
)


def launch(ctx: TenantContext, product_code: str) -> AppAccessDecision:
    """Re-run the authoritative access decision immediately before a browser
    is redirected at a product (Task 16).

    ADR-084: where the product's seat assignment is optional, a member who may
    use the organization's products takes a free seat first (``claim_seat``),
    so "Open" works without anyone assigning it.

    No caching, no trusting a decision the frontend rendered a moment ago:
    this is *why* Task 9 asked for one decision function rather than one per
    caller - the launcher's directory and this re-check must be structurally
    incapable of disagreeing, and the only way to guarantee that is for both
    to call the same function rather than two that are meant to agree.
    """
    claim_seat(ctx, product_code=product_code, via="launch")
    return can_launch_product(ctx, product_code)


#: The permission that lets a member take a free seat themselves (ADR-084).
PRODUCT_USE = "platform.product.use"


def claim_seat(ctx: TenantContext, *, product_code: str, via: str) -> str:
    """This member takes a free seat in a per-seat product, where the product's
    assignment is optional and they hold ``platform.product.use`` (ADR-084).
    Returns ``seats.CLAIM_*``; audited when a seat is taken. Never seats
    anyone else, never seats a member an administrator removed, and the pool's
    row lock refuses a claim beyond the seats the organization holds."""
    from workeasy360.contracts.enums import LicensingMode
    from workeasy360.contracts.ports.catalog import get_product_directory
    from workeasy360.contracts.values.identifiers import ProductCode
    from workeasy360.platform.audit import services as audit
    from workeasy360.platform.authz import services as authz
    from workeasy360.platform.entitlements.services import seats as seat_services

    try:
        descriptor = get_product_directory().get(ProductCode(product_code))
    except ValueError:
        return seat_services.CLAIM_NO_POOL
    if descriptor is None or descriptor.licensing_mode != LicensingMode.PER_SEAT:
        return seat_services.CLAIM_HELD
    if ctx.membership_id is None:
        return seat_services.CLAIM_NOT_AUTHORIZED
    outcome = seat_services.claim_seat(
        ctx.organization_id,
        pool_key=str(product_code),
        membership_id=ctx.membership_id,
        authorized=authz.check(ctx, PRODUCT_USE).allowed,
    )
    if outcome == seat_services.CLAIM_CLAIMED:
        audit.record(
            ctx,
            "launcher.seat.claimed",
            resource_type="SeatAssignment",
            resource_id=str(ctx.membership_id),
            changes={"product_code": str(product_code), "via": via},
        )
    return outcome


#: The two ways a launch leaves the platform (ADR-044).
SIGN_IN_WORKEASY360 = "workeasy360"
SIGN_IN_PRODUCT = "product"


@dataclass(frozen=True, slots=True)
class LaunchRoute:
    """Where an allowed launch sends the browser, and which way in that is.
    Built from the registry and the person's own preference - never from the
    request."""

    sign_in: str
    url: str


def launch_route(ctx: TenantContext, decision: AppAccessDecision) -> LaunchRoute:
    """For an ``ACTIVE`` decision only: the browser's destination.

    - Effective sign-in ``auto_sso`` or ``ask``: the product's launch URL with
      ``organization=<uuid>``. The product starts its own OIDC request; the
      authorization endpoint then signs the person in silently or shows the
      access chooser, per the same preference (docs/universal-sso/design.md
      section 3).
    - ``product_login`` (the person prefers the product's sign-in, or the
      product cannot be entered through Workeasy360): the product's own
      sign-in page, else its launch URL - with no organization hint, so the
      product's page does not start Workeasy360 sign-in by itself.

    Re-read live at every launch; the preference grants nothing (the access
    decision has already said yes).
    """
    return _route(
        ctx,
        product_code=decision.product_code,
        launch_url=decision.launch_url,
        product_login_url=decision.product_login_url,
    )


def sign_in_to_product(ctx: TenantContext, product_code: str) -> SignInTarget:
    """Explore Products' "Sign in" (ADR-074): re-read whether the product can
    be signed in to through WorkEasy360, immediately before the browser goes.
    Deliberately *not* ``launch``: no entitlement is read here, because the
    authorization endpoint decides access after the account chooser."""
    return sign_in_target(ctx, product_code)


def sign_in_route(ctx: TenantContext, target: SignInTarget) -> LaunchRoute:
    """For an ``AVAILABLE`` target only: the destination ``launch_route``
    builds, by the same rule (the person's own sign-in preference)."""
    return _route(
        ctx,
        product_code=target.product_code,
        launch_url=target.launch_url,
        product_login_url=target.product_login_url,
    )


def _route(
    ctx: TenantContext, *, product_code: str, launch_url: str, product_login_url: str
) -> LaunchRoute:
    from workeasy360.platform.ecosystem import sign_in

    found = sign_in.product_sign_in(ctx.user_id, [product_code]).get(product_code)
    if found is not None and not found.decision.uses_sso:
        return LaunchRoute(sign_in=SIGN_IN_PRODUCT, url=product_login_url or launch_url)
    return LaunchRoute(
        sign_in=SIGN_IN_WORKEASY360,
        url=_with_organization(launch_url, ctx.organization_id),
    )


def _with_organization(launch_url: str, organization_id: Any) -> str:
    """``launch_url`` with ``organization=<id>`` added to whatever query it
    already has (a registered launch URL may carry one), never a second ``?``.
    The organization id is not a secret and never a token: the product starts
    its own authorization request from here."""
    parts = urlsplit(launch_url)
    query = [
        (key, value)
        for key, value in parse_qsl(parts.query, keep_blank_values=True)
        if key != "organization"
    ]
    query.append(("organization", str(organization_id)))
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(query), ""))


def assign_seat(
    ctx: TenantContext, *, product_code: str, membership_id: Any
) -> dict[str, Any]:
    """Give a member a seat, or refuse. Task 13.

    Authorization and audit both live here rather than in the view - the
    same shape ``platform.ecosystem.services`` already uses for every
    control-plane write, for the identical reason (F-7: a view-only check is
    bypassed by any other internal caller).
    """
    from workeasy360.contracts.enums import AuditOutcome
    from workeasy360.contracts.errors import MembershipRequired, SeatLimitReached
    from workeasy360.platform.audit import services as audit
    from workeasy360.platform.authz import services as authz
    from workeasy360.platform.entitlements.services import seats as seat_services
    from workeasy360.platform.organizations import selectors as org_selectors

    authz.require(ctx, "platform.seat.assign")

    if not org_selectors.active_membership_exists(ctx, membership_id, lock=True):
        # ``membership_id`` comes straight off the URL, so it can name any
        # UUID at all - another organization's member, or nothing. The
        # composite, deferred foreign key would refuse the row either way,
        # but only at COMMIT: the view would have already answered 201 and
        # the request would then die as a 500 on its way out (see
        # ``active_membership_exists`` for why no test would ever see that).
        # Refused here instead, uniformly - "not a member of this
        # organization" and "no such membership" are deliberately the same
        # answer, so this endpoint cannot be used to probe for membership
        # ids.
        raise MembershipRequired(
            "That member does not belong to this organization.",
            product_code=str(product_code),
        )

    try:
        assignment = seat_services.assign_seat(
            ctx.organization_id,
            pool_key=str(product_code),
            membership_id=membership_id,
            assigned_by_membership_id=ctx.membership_id,
        )
        # ADR-084: an administrator's assignment undoes an earlier removal.
        seat_services.unblock_access(
            ctx.organization_id,
            pool_key=str(product_code),
            membership_ids=[membership_id],
        )
    except SeatLimitReached as exc:
        audit.record(
            ctx,
            "launcher.seat.assign_denied",
            resource_type="SeatAssignment",
            resource_id=str(membership_id),
            changes={"product_code": str(product_code), "reason": "seat_limit_reached"},
            outcome=AuditOutcome.DENIED,
        )
        raise exc

    audit.record(
        ctx,
        "launcher.seat.assigned",
        resource_type="SeatAssignment",
        resource_id=str(assignment.id),
        changes={"product_code": str(product_code), "membership_id": str(membership_id)},
    )
    return {"membership_id": str(membership_id), "product_code": str(product_code)}


def release_seat(
    ctx: TenantContext, *, product_code: str, membership_id: Any
) -> dict[str, Any]:
    """Release a member's seat. Idempotent - releasing an unheld seat is a
    no-op, not an error (the admin UI's unassign button should never fail
    because someone clicked it twice)."""
    from workeasy360.platform.audit import services as audit
    from workeasy360.platform.authz import services as authz
    from workeasy360.platform.entitlements.services import seats as seat_services
    from workeasy360.platform.organizations import selectors as org_selectors

    authz.require(ctx, "platform.seat.assign")

    released = seat_services.release_seat(
        ctx.organization_id, pool_key=str(product_code), membership_id=membership_id
    )
    # ADR-084: "Remove access" sticks - under optional assignment the member
    # does not take a seat again on their next sign-in. Only for a member of
    # this organization (the id comes off the URL).
    if org_selectors.active_membership_ids(ctx, [membership_id]):
        seat_services.block_access(
            ctx.organization_id,
            pool_key=str(product_code),
            membership_ids=[membership_id],
            blocked_by_membership_id=ctx.membership_id,
        )
    if released:
        _owe_seat_logout(ctx, product_code=str(product_code), membership_id=membership_id)
    audit.record(
        ctx,
        "launcher.seat.released",
        resource_type="SeatAssignment",
        resource_id=str(membership_id),
        changes={"product_code": str(product_code), "released": bool(released)},
    )
    return {
        "membership_id": str(membership_id),
        "product_code": str(product_code),
        "released": bool(released),
    }


def _owe_seat_logout(
    ctx: TenantContext, *, product_code: str, membership_id: Any
) -> None:
    """ADR-073: a seat taken back from a per-seat product is owed to that product
    as a back-channel logout for the person, in the release's own transaction.
    For a product licensed organization-wide a seat grants nothing, so its
    release ends nothing and nobody is told."""
    from workeasy360.contracts.enums import LicensingMode
    from workeasy360.contracts.ports.catalog import get_product_directory
    from workeasy360.contracts.ports.sign_ins import (
        REASON_SEAT_RELEASED,
        notify_access_ended,
    )
    from workeasy360.contracts.values.identifiers import ProductCode
    from workeasy360.platform.organizations import selectors as org_selectors

    try:
        descriptor = get_product_directory().get(ProductCode(product_code))
    except ValueError:
        return
    if descriptor is None or descriptor.licensing_mode != LicensingMode.PER_SEAT:
        return
    row = org_selectors.member(ctx, membership_id)
    if row is None:
        return
    notify_access_ended(
        user_ids=(row["user_id"],),
        product_codes=(product_code,),
        reason=REASON_SEAT_RELEASED,
    )


#: The most members one bulk action may name.
MAX_BULK = 500


def _bulk_ids(ctx: TenantContext, membership_ids: Any) -> list[Any]:
    """The bulk action's members, checked: a list of up to ``MAX_BULK`` ids,
    every one an active member of *this* organization - one id from anywhere
    else refuses the whole batch, with the answer a single unknown id gets."""
    from uuid import UUID

    from workeasy360.contracts.errors import MembershipRequired, SeatSelectionInvalid
    from workeasy360.platform.organizations import selectors as org_selectors

    if not isinstance(membership_ids, list) or not membership_ids:
        raise SeatSelectionInvalid("Choose at least one member.", field="membership_ids")
    if len(membership_ids) > MAX_BULK:
        raise SeatSelectionInvalid(
            f"Choose at most {MAX_BULK} members at once.", field="membership_ids"
        )
    try:
        wanted = list(dict.fromkeys(UUID(str(m)) for m in membership_ids))
    except ValueError:
        raise MembershipRequired(
            "That member does not belong to this organization."
        ) from None
    known = org_selectors.active_membership_ids(ctx, wanted)
    if len(known) != len(wanted):
        raise MembershipRequired("That member does not belong to this organization.")
    return wanted


def assign_seats(
    ctx: TenantContext, *, product_code: str, membership_ids: Any
) -> dict[str, Any]:
    """Give several members access at once (ADR-084). All or none: a batch
    needing more seats than are free is refused whole and says how many are
    free. Members who already hold a seat are left as they are."""
    from workeasy360.contracts.enums import AuditOutcome
    from workeasy360.contracts.errors import SeatLimitReached
    from workeasy360.platform.audit import services as audit
    from workeasy360.platform.authz import services as authz
    from workeasy360.platform.entitlements.services import seats as seat_services

    authz.require(ctx, "platform.seat.assign")
    wanted = _bulk_ids(ctx, membership_ids)
    try:
        seated = seat_services.assign_seats(
            ctx.organization_id,
            pool_key=str(product_code),
            membership_ids=wanted,
            assigned_by_membership_id=ctx.membership_id,
        )
    except SeatLimitReached as exc:
        audit.record(
            ctx,
            "launcher.seat.bulk_assign_denied",
            resource_type="SeatAssignment",
            resource_id=str(product_code),
            changes={
                "product_code": str(product_code),
                "requested": len(wanted),
                "reason": "seat_limit_reached",
            },
            outcome=AuditOutcome.DENIED,
        )
        raise exc
    seat_services.unblock_access(
        ctx.organization_id, pool_key=str(product_code), membership_ids=wanted
    )
    audit.record(
        ctx,
        "launcher.seat.bulk_assigned",
        resource_type="SeatAssignment",
        resource_id=str(product_code),
        changes={
            "product_code": str(product_code),
            "membership_ids": sorted(str(m) for m in seated),
        },
    )
    return {
        "product_code": str(product_code),
        "assigned": [str(m) for m in seated],
        "already_assigned": len(wanted) - len(seated),
    }


def release_seats(
    ctx: TenantContext, *, product_code: str, membership_ids: Any
) -> dict[str, Any]:
    """Remove several members' access at once (ADR-084). Idempotent. Each
    removal sticks (``block_access``) and is owed to the product as a
    back-channel logout, exactly as a single removal is."""
    from workeasy360.platform.audit import services as audit
    from workeasy360.platform.authz import services as authz
    from workeasy360.platform.entitlements.services import seats as seat_services

    authz.require(ctx, "platform.seat.assign")
    wanted = _bulk_ids(ctx, membership_ids)
    released = seat_services.release_seats(
        ctx.organization_id, pool_key=str(product_code), membership_ids=wanted
    )
    seat_services.block_access(
        ctx.organization_id,
        pool_key=str(product_code),
        membership_ids=wanted,
        blocked_by_membership_id=ctx.membership_id,
    )
    for membership_id in released:
        _owe_seat_logout(ctx, product_code=str(product_code), membership_id=membership_id)
    audit.record(
        ctx,
        "launcher.seat.bulk_released",
        resource_type="SeatAssignment",
        resource_id=str(product_code),
        changes={
            "product_code": str(product_code),
            "membership_ids": sorted(str(m) for m in released),
        },
    )
    return {"product_code": str(product_code), "released": [str(m) for m in released]}
