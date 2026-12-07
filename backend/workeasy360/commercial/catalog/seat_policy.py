"""The one seat policy every product, plan, trial and subscription uses (ADR-084).

Before this module the number of seats an organization got came from wherever
a plan version happened to be created: the model's ``included_seats`` default
was ``1``, the Product Publisher sent ``1`` for a plan card nobody opened
"Advanced plan settings" on, and a trial took ``min(plan seats, trial limit)``.
Every product therefore sold, and trialled, **one** seat unless staff found and
changed a hidden field - which is why only the buyer could ever sign in.

Now there is one resolution, used by every reader through the catalog's own
plan-version DTO (``selectors._to_plan_version_dto``) and by trials:

* **Paid plan** - the subscription line's own entitlement (``SubscriptionItem.
  included_seats``, written when the line is created) -> the plan version's
  seats when staff set them -> the product's default included seats -> the
  universal default.
* **Free plan** - the same, with the product's default *free-plan* seats.
* **Free trial** - the trial's own seats (``ProductTrial.seats``, copied when it
  starts) -> the plan version's trial seats -> the product's default trial
  seats -> the universal default.

The universal default (``UNIVERSAL_DEFAULT_SEATS``, 50) is a *default*, never a
limit: every product carries its own three defaults, editable by the Super
Admin, and a plan may override them. A plan priced per user is the one
exception - its seats are the seats per unit bought, always explicit, so a
quantity of 5 is 5 seats and never 5 x 50.

Seats included in a plan are never charged for: nothing here prices anything.

**Never silently less.** A subscription line keeps the seats it was created
with; a later, lower default reaches new purchases only, a higher one reaches
existing customers at their next reconciliation (``effective_line_seats``).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Final

from django.conf import settings

#: The universal default for a product that has never been given its own
#: (``settings.W360_DEFAULT_PRODUCT_SEATS`` overrides it per deployment).
UNIVERSAL_DEFAULT_SEATS: Final = int(getattr(settings, "W360_DEFAULT_PRODUCT_SEATS", 50))

#: The most seats any one default, plan or trial may name - a sanity bound on
#: input, the same as the Product Publisher's, not a commercial limit.
MAX_SEATS: Final = 100_000

# --- where a plan version's seats come from (``PlanVersion.seats_source``) ----
#: Staff typed the number on the plan: it is the plan's.
SOURCE_PLAN: Final = "plan"
#: The plan follows its product's default included seats.
SOURCE_PRODUCT: Final = "product"
#: A free plan that follows its product's default free-plan seats.
SOURCE_PRODUCT_FREE: Final = "product_free"
SEAT_SOURCES: Final = (SOURCE_PLAN, SOURCE_PRODUCT, SOURCE_PRODUCT_FREE)

# --- how a member comes to hold a seat (``Product.seat_assignment``) ----------
#: A member allowed to use the organization's products (``platform.product.use``)
#: takes a free seat the first time they open the product; administrators may
#: still assign and remove access by hand.
ASSIGNMENT_OPTIONAL: Final = "optional"
#: Only an administrator's assignment gives a member a seat.
ASSIGNMENT_REQUIRED: Final = "required"
ASSIGNMENT_POLICIES: Final = (ASSIGNMENT_OPTIONAL, ASSIGNMENT_REQUIRED)

#: What a resolved number says about itself, for the screens that must show
#: "inherited from the product default" or "set on this plan".
ORIGIN_SUBSCRIPTION: Final = "subscription"
ORIGIN_TRIAL: Final = "trial"
ORIGIN_PLAN: Final = "plan"
ORIGIN_PRODUCT_DEFAULT: Final = "product_default"
ORIGIN_UNIVERSAL_DEFAULT: Final = "universal_default"


@dataclass(frozen=True, slots=True)
class ProductSeatDefaults:
    """One product's seat configuration, as the Super Admin set it."""

    included: int
    trial: int
    free_plan: int
    assignment: str

    def as_dict(self) -> dict[str, Any]:
        return {
            "default_included_seats": self.included,
            "default_trial_seats": self.trial,
            "default_free_plan_seats": self.free_plan,
            "seat_assignment": self.assignment,
        }


UNIVERSAL: Final = ProductSeatDefaults(
    included=UNIVERSAL_DEFAULT_SEATS,
    trial=UNIVERSAL_DEFAULT_SEATS,
    free_plan=UNIVERSAL_DEFAULT_SEATS,
    assignment=ASSIGNMENT_OPTIONAL,
)


def _positive(value: Any) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        return None
    return value


def product_defaults(product: Any | None) -> ProductSeatDefaults:
    """A ``catalog.Product`` row's defaults - each one that is missing or not a
    positive number falls back to the universal default, so a product created
    by a fixture, a script or an older release still answers 50."""
    if product is None:
        return UNIVERSAL
    assignment = str(getattr(product, "seat_assignment", "") or "")
    return ProductSeatDefaults(
        included=_positive(getattr(product, "default_included_seats", None))
        or UNIVERSAL_DEFAULT_SEATS,
        trial=_positive(getattr(product, "default_trial_seats", None))
        or UNIVERSAL_DEFAULT_SEATS,
        free_plan=_positive(getattr(product, "default_free_plan_seats", None))
        or UNIVERSAL_DEFAULT_SEATS,
        assignment=assignment
        if assignment in ASSIGNMENT_POLICIES
        else ASSIGNMENT_OPTIONAL,
    )


def plan_seats(
    *,
    seats_source: str,
    included_seats: int,
    max_seats: int | None,
    defaults: ProductSeatDefaults,
) -> tuple[int, str]:
    """``(seats, origin)`` for one plan version: its own number when staff set
    one, else its product's default (free-plan default for a free plan). A
    plan's seat limit still caps an inherited number."""
    if seats_source == SOURCE_PRODUCT:
        seats, origin = defaults.included, ORIGIN_PRODUCT_DEFAULT
    elif seats_source == SOURCE_PRODUCT_FREE:
        seats, origin = defaults.free_plan, ORIGIN_PRODUCT_DEFAULT
    else:
        return int(included_seats), ORIGIN_PLAN
    if max_seats is not None and seats > max_seats:
        seats = int(max_seats)
    return seats, origin


def trial_seats(
    *, plan_trial_seats: int | None, defaults: ProductSeatDefaults
) -> tuple[int, str]:
    """``(seats, origin)`` for a trial about to start on a plan version: the
    plan's own trial seats, else the product's default trial seats. Never
    capped by the plan's included seats (a trial is configured on its own)."""
    own = _positive(plan_trial_seats)
    if own is not None:
        return own, ORIGIN_PLAN
    return defaults.trial, ORIGIN_PRODUCT_DEFAULT


def plan_assignment(*, own: str, defaults: ProductSeatDefaults) -> tuple[str, str]:
    """``(policy, origin)``: the plan's own seat assignment policy, else the
    product's."""
    if own in ASSIGNMENT_POLICIES:
        return own, ORIGIN_PLAN
    return defaults.assignment, ORIGIN_PRODUCT_DEFAULT


def effective_line_seats(*, line_seats: int | None, plan_seats_now: int) -> int:
    """The seats one subscription line grants per unit: what it was created
    with, raised - never lowered - by what its plan resolves to today. A line
    created before ADR-084 has no number of its own and follows the plan."""
    own = _positive(line_seats)
    if own is None:
        return int(plan_seats_now)
    return max(own, int(plan_seats_now))


def validate_seat_count(value: Any, *, field: str) -> int:
    """A whole number of seats from 1 to ``MAX_SEATS``."""
    from workeasy360.contracts.errors import CatalogValidationError

    if (
        isinstance(value, bool)
        or not isinstance(value, int)
        or not 1 <= value <= MAX_SEATS
    ):
        raise CatalogValidationError(
            f"Seats are a whole number from 1 to {MAX_SEATS:,}.", field=field
        )
    return value


def validate_assignment(value: Any, *, field: str = "seat_assignment") -> str:
    from workeasy360.contracts.errors import CatalogValidationError

    if value not in ASSIGNMENT_POLICIES:
        raise CatalogValidationError(
            "Manual seat assignment is optional or required.", field=field
        )
    return str(value)


#: The product fields this policy owns, in the order the screens show them.
PRODUCT_SEAT_FIELDS: Final = (
    "default_included_seats",
    "default_trial_seats",
    "default_free_plan_seats",
    "seat_assignment",
)


def clean_product_seat_fields(changes: dict[str, Any]) -> dict[str, Any]:
    """The seat fields of a product change, validated."""
    clean: dict[str, Any] = {}
    for key in PRODUCT_SEAT_FIELDS:
        if key not in changes:
            continue
        if key == "seat_assignment":
            clean[key] = validate_assignment(changes[key], field=key)
        else:
            clean[key] = validate_seat_count(changes[key], field=key)
    return clean


def seat_terms(version: Any, product: Any) -> dict[str, Any]:
    """A ``PlanVersion`` row's resolved seat terms as the screens and the Store
    read them: ``included_seats`` (resolved), where it came from, the plan's
    trial seats and the product's assignment policy. ``product`` is the row
    the caller already joined - no query."""
    defaults = product_defaults(product)
    seats, origin = plan_seats(
        seats_source=getattr(version, "seats_source", SOURCE_PLAN) or SOURCE_PLAN,
        included_seats=version.included_seats,
        max_seats=version.max_seats,
        defaults=defaults,
    )
    trial, trial_origin = trial_seats(
        plan_trial_seats=getattr(version, "trial_seats", None), defaults=defaults
    )
    assignment, assignment_origin = plan_assignment(
        own=str(getattr(version, "seat_assignment", "") or ""), defaults=defaults
    )
    return {
        "included_seats": seats,
        "seats_source": getattr(version, "seats_source", SOURCE_PLAN) or SOURCE_PLAN,
        "seat_origin": origin,
        "trial_seats": trial,
        "trial_seats_own": getattr(version, "trial_seats", None),
        "trial_seat_origin": trial_origin,
        "seat_assignment": assignment,
        "seat_assignment_own": str(getattr(version, "seat_assignment", "") or ""),
        "seat_assignment_origin": assignment_origin,
    }
