"""Subscriptions held on a plan named "Trial" that is sold as an ordinary plan
(QA BUG-001, 2026-12-04). Read-only.

Production's "Trial Plan" rows (``*_sample_*`` codes, added on 2026-11-12) are
standard ₹0 plans: no trial days, not free-trial plans. The checkout fulfils them
as any ₹0 plan - an active subscription, no trial end, renewing - so the Store,
the dashboard ("0 in trial") and My Products ("Free") report them correctly for
what they are. They are not trials stored wrongly.

Turning them into trials would end customers' access on a date they were never
given, so nothing here changes a record. This lists them, for the owner to decide
per product: keep them as free plans (rename the plan), or sell a real trial
(a free-trial plan with trial days, or the product's free trial) for new
customers and decide separately what existing holders keep.
"""

from __future__ import annotations

import re
from typing import Any

TRIAL_WORD = re.compile(r"\btrial\b", re.IGNORECASE)


def trial_named_holdings() -> list[dict[str, Any]]:
    """Every live subscription line on a standard plan whose name says "trial"
    but which carries no trial: no trial days on its version, not a free-trial
    plan, and no trial end on the subscription. One organization at a time,
    inside its own scope (the database's row-level policy), as the subscription
    sweeper reads them."""
    from django.db import transaction

    from workeasy360.commercial.subscriptions.selectors import plan_name_lines
    from workeasy360.commercial.subscriptions.system import system_scope
    from workeasy360.platform.organizations.selectors import all_organization_ids

    found: list[dict[str, Any]] = []
    for organization_id in all_organization_ids():
        with (
            transaction.atomic(),
            system_scope(
                organization_id,
                reason="Report subscriptions on trial-named ordinary plans (QA BUG-001)",
            ),
        ):
            found.extend(
                line
                for line in plan_name_lines(organization_id)
                if TRIAL_WORD.search(line["plan_name"] or "")
            )
    return sorted(found, key=lambda r: (r["product_code"], r["created_at"]))
