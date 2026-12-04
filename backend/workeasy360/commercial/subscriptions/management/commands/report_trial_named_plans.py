"""manage.py report_trial_named_plans [--json]

Read-only (QA BUG-001): lists subscriptions held on a plan named "Trial" that is
sold as an ordinary plan. Changes nothing - see
``commercial/subscriptions/trial_named_plans.py`` for why.
"""

from __future__ import annotations

import json
from typing import Any

from django.core.management.base import BaseCommand


class Command(BaseCommand):
    help = 'List subscriptions on "Trial"-named plans that are sold as ordinary plans. Read-only.'

    def add_arguments(self, parser: Any) -> None:
        parser.add_argument("--json", action="store_true", help="Print the rows as JSON.")

    def handle(self, *args: Any, **options: Any) -> None:
        from workeasy360.commercial.subscriptions.trial_named_plans import (
            trial_named_holdings,
        )

        rows = trial_named_holdings()
        if options["json"]:
            self.stdout.write(json.dumps(rows, indent=2))
            return
        self.stdout.write(
            f"{len(rows)} subscription line(s) on trial-named ordinary plans."
        )
        for row in rows:
            self.stdout.write(
                f"  {row['product_code']:<14} {row['plan_code']:<32} {row['status']:<9} "
                f"{row['renewal_policy']:<11} ends {row['current_period_end'][:10]} "
                f"org {row['organization_id']}"
            )
        self.stdout.write("Nothing was changed.")
