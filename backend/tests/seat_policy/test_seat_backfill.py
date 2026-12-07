"""ADR-084: correcting the accidental one-seat plans, and the dry-run report.

The correction (``catalog.0022`` through ``seat_backfill``) makes a plan
version that holds the old ``1`` follow its product's default - unless the one
seat looks deliberate: a seat limit, a per-user price, an add-on, or a name
that says it is for one person. It is idempotent and reversible, and the
``seat_policy_report`` command shows the same decisions without writing.
"""

from __future__ import annotations

import io
import json

import pytest
from django.core.management import call_command
from django.db import connection

from workeasy360.commercial.catalog import seat_backfill

pytestmark = pytest.mark.django_db


@pytest.fixture
def legacy(pad, platform_admin, in_tenant):
    """Draft versions shaped like the old defaults: one seat, the plan's own."""
    from workeasy360.commercial.catalog import services as catalog_services

    ctx = platform_admin["ctx"]
    made = {}
    with in_tenant(ctx):
        for code, name, kwargs in (
            ("pad_basic", "Pad Basic", {}),
            ("pad_capped", "Pad Capped", {"max_seats": 1}),
            ("pad_personal", "Pad Personal", {}),
        ):
            plan = catalog_services.create_plan(
                ctx, product_id=pad["product"].id, code=code, name=name
            )
            made[code] = catalog_services.draft_plan_version(
                ctx,
                plan_id=plan.id,
                features={"pad.core.enabled": True},
                included_seats=1,
                **kwargs,
            )
    return made


def decisions():
    with connection.cursor() as cursor:
        return {
            row["plan"]: (row["decision"], row["reason"], row["seats_after"])
            for row in seat_backfill.classify_plan_versions(cursor)
        }


def test_only_the_accidental_one_seat_plans_are_corrected(legacy):
    found = decisions()
    assert found["pad_basic"] == ("inherit", "the old 1-seat default", 50)
    assert found["pad_capped"][0] == "keep" and "seat limit" in found["pad_capped"][1]
    assert found["pad_personal"][0] == "keep" and "one person" in found["pad_personal"][1]
    assert found["pad_solo"][0] == "keep" and "one person" in found["pad_solo"][1]
    # A plan that already follows the product default is not in the list at all.
    assert "pad_team" not in found


def test_the_correction_is_idempotent_and_reversible(legacy):
    from workeasy360.commercial.catalog import selectors

    with connection.cursor() as cursor:
        changed = seat_backfill.apply_plan_versions(cursor)
        assert changed == [str(legacy["pad_basic"].id)]
        assert seat_backfill.apply_plan_versions(cursor) == []
    assert selectors.plan_version(legacy["pad_basic"].id).included_seats == 50
    assert selectors.plan_version(legacy["pad_capped"].id).included_seats == 1

    with connection.cursor() as cursor:
        seat_backfill.revert_plan_versions(cursor)
    assert selectors.plan_version(legacy["pad_basic"].id).included_seats == 1


def test_the_report_is_a_dry_run(legacy):
    from workeasy360.commercial.catalog.models import PlanVersion

    before = dict(PlanVersion.objects.values_list("id", "seats_source"))
    out = io.StringIO()
    call_command("seat_policy_report", "--json", stdout=out)
    report = json.loads(out.getvalue())
    planned = {row["plan"]: row["decision"] for row in report["plan_versions"]}
    assert planned["pad_basic"] == "inherit"
    assert planned["pad_capped"] == "keep"
    assert dict(PlanVersion.objects.values_list("id", "seats_source")) == before

    text = io.StringIO()
    call_command("seat_policy_report", stdout=text)
    assert "pad_basic" in text.getvalue()
