"""ADR-084: every open subscription line records the seats it holds, and the
accidental one-seat trials still running get their product's trial default.

A line's snapshot (``SubscriptionItem.included_seats``) is what makes "a later,
lower product default never takes seats from a customer" true for customers who
bought before this release: their lines are written here with what their plan
resolves to now (after ``catalog.0022``). A running trial with one seat that
came from a one-seat plan, with no trial seat limit set by staff, is raised to
the product's default trial seats. Purchased seats (quantity), member
assignments, invoices, orders and payments are not touched.

One organization at a time (FORCE ROW LEVEL SECURITY), like ``0008``. The rows
are ``catalog.seat_backfill.subscription_report`` - the report command's dry
run. Reverse: the snapshots are cleared (raised trials keep their seats).
"""

from __future__ import annotations

from django.db import migrations


def snapshot(apps, schema_editor):  # type: ignore[no-untyped-def]
    from workeasy360.commercial.catalog import seat_backfill

    with schema_editor.connection.cursor() as cursor:
        seat_backfill.subscription_report(cursor, write=True)


def clear(apps, schema_editor):  # type: ignore[no-untyped-def]
    from workeasy360.commercial.catalog import seat_backfill

    with schema_editor.connection.cursor() as cursor:
        seat_backfill.revert_subscriptions(cursor)


class Migration(migrations.Migration):
    dependencies = [
        ("subscriptions", "0009_line_included_seats"),
        ("catalog", "0022_correct_one_seat_plans"),
        ("organizations", "0005_console_access_policy_and_invitations"),
    ]

    operations = [migrations.RunPython(snapshot, clear, elidable=False)]
