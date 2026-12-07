"""Isolation and immutability for ADR-084 (product seat policy).

**Layer 3 - RLS** on ``entitlements_seat_access_block`` (FORCE, USING, WITH
CHECK) and **Layer 4** - a composite foreign key, so a block can never name
another organization's member.

**Immutability.** A published plan version's new seat terms (``seats_source``,
``trial_seats``, ``seat_assignment``) join its protected columns, and a
subscription line's seat snapshot (``included_seats``) joins the line's frozen
commercial facts. Both after ``catalog.0022`` / ``subscriptions.0010`` have
written them. Reverse: the previous trigger functions, exactly.
"""

from __future__ import annotations

from django.db import migrations

from workeasy360.platform.tenancy.migrations_helpers import (
    add_tenant_fk,
    enable_rls,
    freeze_columns,
    make_immutable_when_published,
)

PLAN_VERSION_BEFORE = [
    "plan_id",
    "version",
    "effective_from",
    "included_seats",
    "max_seats",
    "trial_days",
]
PLAN_VERSION_AFTER = [*PLAN_VERSION_BEFORE, "seats_source", "trial_seats", "seat_assignment"]

ITEM_BEFORE = [
    "organization_id",
    "subscription_id",
    "parent_item_id",
    "plan_version_id",
    "bundle_version_id",
    "product_code",
    "plan_code",
    "plan_version_number",
    "bundle_code",
    "seat_pool",
    "quantity",
    "price_id",
    "price_source",
    "unit_amount_minor",
    "total_amount_minor",
    "currency",
    "interval",
    "price_model",
    "tax_behaviour",
    "added_at",
]
ITEM_AFTER = [*ITEM_BEFORE, "included_seats"]


def _swap(forward: migrations.RunSQL, backward: migrations.RunSQL) -> migrations.RunSQL:
    """Replace a trigger function going forward and restore the old one going
    back (the helpers' own reverse would drop the trigger altogether)."""
    return migrations.RunSQL(sql=forward.sql, reverse_sql=backward.sql, elidable=False)


class Migration(migrations.Migration):
    atomic = True

    dependencies = [
        ("tenancy", "0019_scheduled_term_isolation"),
        ("entitlements", "0003_seat_pool_policy_and_access_blocks"),
        ("catalog", "0022_correct_one_seat_plans"),
        ("subscriptions", "0010_snapshot_line_seats"),
    ]

    operations = [
        enable_rls("entitlements_seat_access_block"),
        add_tenant_fk(
            table="entitlements_seat_access_block",
            column="membership_id",
            references_table="organizations_membership",
        ),
        _swap(
            make_immutable_when_published("catalog_plan_version", columns=PLAN_VERSION_AFTER),
            make_immutable_when_published("catalog_plan_version", columns=PLAN_VERSION_BEFORE),
        ),
        _swap(
            freeze_columns("subscriptions_item", columns=ITEM_AFTER),
            freeze_columns("subscriptions_item", columns=ITEM_BEFORE),
        ),
    ]
