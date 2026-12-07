"""Read models for the launcher: the app directory and the seat-assignment
page. Both return DTOs, never model instances (F-6) - the same rule every
other selector in this codebase follows.

**Caching, deliberately absent here.** Task 30 draws the line this module
sits exactly on: catalog metadata (name, description, licensing mode) is
slow-changing and could be cached, but the *state* every function here
returns - entitlement, seat, integration health - is the security-sensitive
current answer, and "never serve stale security decisions merely for speed"
(Task 30) means this module computes it live, every call, through
``platform.launcher.access.can_launch_product``. If a future profiling pass
finds this too slow, the fix is caching the *catalog half* inside
``commercial.catalog`` behind its own port - never memoising the decision
this module exists to keep honest.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from uuid import UUID

from workeasy360.contracts.values.tenant import TenantContext
from workeasy360.platform.launcher.access import AppAccessDecision, can_launch_product


def app_directory(ctx: TenantContext) -> list[AppAccessDecision]:
    """Every marketable product, with this member's access state against
    each one. Task 6/7/21: data-driven, no hardcoded product list - the set
    of products is exactly what ``ProductDirectory.list_marketable()``
    returns, and nothing here branches on which product code it is looking
    at (Task 22).
    """
    from workeasy360.contracts.ports.catalog import get_product_directory

    return [
        # The descriptor is handed straight back rather than re-read per
        # product: ``list_marketable()`` already fetched every one of them in
        # a single query, and letting the decision re-fetch each was half the
        # directory's entire query cost. See ``can_launch_product`` for why
        # this changes no answer.
        can_launch_product(ctx, str(descriptor.code), descriptor=descriptor)
        for descriptor in get_product_directory().list_marketable()
    ]


@dataclass(frozen=True, slots=True)
class SeatMemberRow:
    """One member's access to a product, for the access screen (Task 13,
    ADR-084)."""

    membership_id: str
    email: str
    held: bool
    name: str = ""
    is_owner: bool = False
    #: ``assigned`` (holds a seat), ``removed`` (an administrator took the
    #: access away) or ``none``.
    access: str = "none"
    #: Holds a seat beyond the pool's capacity after a downgrade - kept, not
    #: revoked, until the organization frees a seat.
    over_limit: bool = False


#: The access screen's filters (ADR-084).
SEAT_FILTERS = ("all", "assigned", "unassigned", "removed")


@dataclass(frozen=True, slots=True)
class SeatOverviewDTO:
    """Everything the product access screen needs for one product: the seats
    included, bought on top, in total, assigned and free; the assignment
    policy; and one page of members, searched and filtered."""

    product_code: str
    display_name: str
    licensing_mode: str
    seats_total: int
    seats_assigned: int
    members: list[SeatMemberRow]
    next_cursor: str | None
    has_more: bool
    seats_included: int = 0
    seats_additional: int = 0
    seats_available: int = 0
    seats_over_limit: int = 0
    assignment: str = "required"
    members_total: int = 0
    offset: int = 0
    limit: int = 50
    filter: str = "all"
    search: str = ""

    def as_dict(self) -> dict[str, Any]:
        return {
            "product_code": self.product_code,
            "display_name": self.display_name,
            "licensing_mode": self.licensing_mode,
            "seats_total": self.seats_total,
            "seats_assigned": self.seats_assigned,
            "seats_included": self.seats_included,
            "seats_additional": self.seats_additional,
            "seats_available": self.seats_available,
            "seats_over_limit": self.seats_over_limit,
            "assignment": self.assignment,
            "members": [
                {
                    "membership_id": m.membership_id,
                    "email": m.email,
                    "name": m.name,
                    "is_owner": m.is_owner,
                    "held": m.held,
                    "access": m.access,
                    "over_limit": m.over_limit,
                }
                for m in self.members
            ],
            "members_total": self.members_total,
            "offset": self.offset,
            "limit": self.limit,
            "filter": self.filter,
            "search": self.search,
            "next_cursor": self.next_cursor,
            "has_more": self.has_more,
        }


def seat_overview(
    ctx: TenantContext,
    product_code: str,
    *,
    limit: int = 50,
    cursor: str | None = None,
    search: str = "",
    filter: str = "all",
) -> SeatOverviewDTO:
    """Seat capacity and per-member access for one product.

    Authorized here, not in the view (F-7, C7): the same rule
    ``ecosystem.selectors.integrations`` already follows, for the identical
    reason - a view-only check is bypassed by any other internal caller.

    ``cursor`` is the offset of the page (opaque to callers: they pass back
    ``next_cursor``). ``filter`` is one of ``SEAT_FILTERS``.
    """
    from workeasy360.contracts.ports.catalog import get_product_directory
    from workeasy360.contracts.values.identifiers import ProductCode
    from workeasy360.platform.authz import services as authz
    from workeasy360.platform.entitlements.services import seats as seat_services
    from workeasy360.platform.organizations import selectors as org_selectors

    authz.require(ctx, "platform.seat.assign")

    pool = str(product_code)
    descriptor = get_product_directory().get(ProductCode(product_code))
    display_name = descriptor.display_name if descriptor else pool
    licensing_mode = descriptor.licensing_mode.value if descriptor else ""

    # Three queries for the whole screen's seat facts (ADR-084).
    included, additional, assignment = seat_services.pool_grants(
        ctx.organization_id, pool_key=pool
    )
    held_flags = seat_services.held_with_flags(ctx.organization_id, pool_key=pool)
    held_ids = set(held_flags)
    over_ids = {mid for mid, over in held_flags.items() if over}
    blocked_ids = seat_services.blocked_members(ctx.organization_id, pool_key=pool)
    total = included + additional

    chosen = filter if filter in SEAT_FILTERS else "all"
    only: Any = None
    exclude: Any = None
    if chosen == "assigned":
        only = held_ids
    elif chosen == "unassigned":
        exclude = held_ids
    elif chosen == "removed":
        only = blocked_ids - held_ids
    try:
        offset = max(0, int(cursor or 0))
    except ValueError:
        offset = 0
    page = org_selectors.active_members_page(
        ctx, search=search, only_ids=only, exclude_ids=exclude, offset=offset, limit=limit
    )
    members = []
    for row in page["items"]:
        mid = UUID(row["membership_id"])
        held = mid in held_ids
        members.append(
            SeatMemberRow(
                membership_id=row["membership_id"],
                email=row["email"],
                held=held,
                name=row["name"] or "",
                is_owner=bool(row["is_owner"]),
                access="assigned"
                if held
                else "removed"
                if mid in blocked_ids
                else "none",
                over_limit=mid in over_ids,
            )
        )
    has_more = page["offset"] + len(members) < page["total"]
    return SeatOverviewDTO(
        product_code=pool,
        display_name=display_name,
        licensing_mode=licensing_mode,
        seats_total=total,
        seats_assigned=len(held_ids),
        members=members,
        next_cursor=str(page["offset"] + len(members)) if has_more else None,
        has_more=has_more,
        seats_included=included,
        seats_additional=additional,
        seats_available=max(total - len(held_ids), 0),
        seats_over_limit=len(over_ids),
        assignment=assignment,
        members_total=int(page["total"]),
        offset=int(page["offset"]),
        limit=int(page["limit"]),
        filter=chosen,
        search=(search or "").strip()[:100],
    )
