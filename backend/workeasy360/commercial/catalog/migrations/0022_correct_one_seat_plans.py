"""ADR-084: plans that got one seat by accident follow their product's default.

Every plan the old defaults created (model default 1, Product Publisher default
1) sold and trialled a single seat, so only the buyer could ever sign in. Such
a version now follows its product's default included seats (50 unless the
Super Admin set another number) - or, for a free plan, the free-plan default.

What is accidental, and what is kept and listed for the owner, is
``catalog.seat_backfill.classify_plan_versions`` - the same function the
``seat_policy_report`` command prints, so its dry run is this migration.

Only ``seats_source`` changes (not yet an immutable column: ``tenancy.0020``
protects it afterwards). The stored ``included_seats`` stays 1, the record of
what the version said. Reverse: those versions go back to their own number.
"""

from __future__ import annotations

from django.db import migrations


def correct(apps, schema_editor):  # type: ignore[no-untyped-def]
    from workeasy360.commercial.catalog import seat_backfill

    with schema_editor.connection.cursor() as cursor:
        seat_backfill.apply_plan_versions(cursor)


def revert(apps, schema_editor):  # type: ignore[no-untyped-def]
    from workeasy360.commercial.catalog import seat_backfill

    with schema_editor.connection.cursor() as cursor:
        seat_backfill.revert_plan_versions(cursor)


class Migration(migrations.Migration):
    dependencies = [
        ("catalog", "0021_seat_policy"),
        ("pricing", "0006_multi_year_intervals"),
    ]

    operations = [migrations.RunPython(correct, revert, elidable=False)]
