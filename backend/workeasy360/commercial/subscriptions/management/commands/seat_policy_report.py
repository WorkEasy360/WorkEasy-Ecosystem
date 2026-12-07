"""manage.py seat_policy_report [--json]

Read-only (ADR-084): the dry run of the one-seat correction. Lists every plan
version with one included seat and what ``catalog.0022`` does with it (follow
the product default, or keep - with why), every open subscription line whose
seats change and every running one-seat trial that is raised.

Runs before the migration (it then assumes each product's default is the
universal 50 the new columns start with) and after it (it then shows what is
left to do, which should be nothing). The rows come from the same functions
the migrations run, inside a transaction that is rolled back - nothing is
written either way.
"""

from __future__ import annotations

import json
from typing import Any

from django.core.management.base import BaseCommand
from django.db import connection, transaction


class Command(BaseCommand):
    help = "Show what the ADR-084 one-seat correction changes. Read-only."

    def add_arguments(self, parser: Any) -> None:
        parser.add_argument(
            "--json", action="store_true", help="Print the report as JSON."
        )

    def handle(self, *args: Any, **options: Any) -> None:
        from workeasy360.commercial.catalog import seat_backfill

        with transaction.atomic():
            with connection.cursor() as cursor:
                cursor.execute("SET TRANSACTION READ ONLY")
                plans = seat_backfill.classify_plan_versions(cursor)
                subs = seat_backfill.subscription_report(cursor, write=False)
            transaction.set_rollback(True)

        report = {"plan_versions": plans, **subs}
        if options["json"]:
            self.stdout.write(json.dumps(report, indent=2, default=str))
            return
        inherit = [p for p in plans if p["decision"] != seat_backfill.KEEP]
        keep = [p for p in plans if p["decision"] == seat_backfill.KEEP]
        self.stdout.write(
            f"Plan versions with one seat: {len(plans)} - {len(inherit)} follow the "
            f"product default, {len(keep)} kept."
        )
        for p in plans:
            self.stdout.write(
                f"  {p['product']:<14} {p['plan']:<32} v{p['version']:<3} "
                f"{'published' if p['published'] else 'draft':<9} "
                f"{p['seats_before']} -> {p['seats_after']:<6} {p['decision']:<12} {p['reason']}"
            )
        raised = [
            line for line in subs["lines"] if line["seats_after"] > line["seats_before"]
        ]
        self.stdout.write(
            f"Open subscription lines snapshotted: {len(subs['lines'])}; seats raised on "
            f"{len(raised)}."
        )
        for line in raised:
            self.stdout.write(
                f"  org {line['organization_id']} {line['product']:<14} {line['plan']:<32} "
                f"{line['seats_before']} -> {line['seats_after']}"
            )
        self.stdout.write(f"Running one-seat trials raised: {len(subs['trials'])}.")
        for trial in subs["trials"]:
            self.stdout.write(
                f"  org {trial['organization_id']} {trial['product']:<14} {trial['plan']:<32} "
                f"{trial['seats_before']} -> {trial['seats_after']}"
            )
        self.stdout.write("Nothing was changed.")
