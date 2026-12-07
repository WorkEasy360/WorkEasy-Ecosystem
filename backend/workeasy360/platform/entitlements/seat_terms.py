"""The words a seat pool is described in (ADR-084) - shared by the capacity
writer (``services.write``) and the seat-assignment service
(``services.seats``), which must not import each other's module."""

from __future__ import annotations

from typing import Final

#: Where a pool's seats come from: the plan, trial or bundle the organization
#: holds (``included``), or an add-on bought on top (``additional``).
SEAT_KIND_INCLUDED: Final = "included"
SEAT_KIND_ADDITIONAL: Final = "additional"

#: How a member comes to hold a seat (``commercial.catalog.seat_policy``).
ASSIGNMENT_OPTIONAL: Final = "optional"
ASSIGNMENT_REQUIRED: Final = "required"
