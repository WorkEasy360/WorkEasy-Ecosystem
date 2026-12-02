"""Isolation for ADR-080's one tenant table: a scheduled paid term.

**Layer 3 - RLS** on ``subscriptions_scheduled_term`` (FORCE, USING, WITH
CHECK), like every other tenant-owned commercial record.
"""

from __future__ import annotations

from django.db import migrations

from workeasy360.platform.tenancy.migrations_helpers import enable_rls


class Migration(migrations.Migration):
    atomic = True

    dependencies = [
        ("tenancy", "0018_wallet_holds"),
        ("subscriptions", "0008_product_scope_and_scheduled_terms"),
    ]

    operations = [enable_rls("subscriptions_scheduled_term")]
