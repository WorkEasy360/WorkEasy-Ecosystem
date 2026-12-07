"""ADR-084: one seat policy for every product, plan, trial and subscription.

The bug this closes: every plan was created with **one** included seat (the
model default, the Publisher's hidden default), so the buyer held the only seat
and every other member was refused by the launcher and by single sign-on. Now a
plan follows its product's default (50 unless the Super Admin sets another)
unless staff give it its own number, and a member allowed to use products takes
a free seat on first use unless the product requires an administrator.
"""

from __future__ import annotations

import pytest

from tests.extension.conftest import place_order
from tests.purchase_access.conftest import (
    audit_actions,
    buy,
    in_scope,
    launch,
    seat_holders,
    subscription_items,
    url,
    version_of,
)
from tests.seat_policy.conftest import member_client, post, reconcile, set_product
from workeasy360.commercial.catalog import seat_policy

pytestmark = pytest.mark.django_db


def capacity(organization_id, pool="pad") -> int:
    from workeasy360.platform.entitlements.services import seats

    with in_scope(organization_id):
        return seats.capacity(organization_id, pool_key=pool)


def plan_dto(pad, code):
    """The plan-version DTO every reader (checkout, provisioning, trials) uses."""
    from workeasy360.commercial.catalog import selectors

    return selectors.plan_version(pad["versions"][code].id)


# --- the resolver ------------------------------------------------------------------


def test_the_universal_default_is_fifty_and_only_a_default():
    assert seat_policy.UNIVERSAL_DEFAULT_SEATS == 50
    assert seat_policy.product_defaults(None) == seat_policy.UNIVERSAL

    class Legacy:  # a row from an older release, a fixture or a script
        default_included_seats = None
        default_trial_seats = 0
        default_free_plan_seats = "7"
        seat_assignment = "bogus"

    assert seat_policy.product_defaults(Legacy()) == seat_policy.UNIVERSAL


def test_plan_seats_follow_the_product_unless_the_plan_names_its_own():
    defaults = seat_policy.ProductSeatDefaults(
        included=40, trial=30, free_plan=10, assignment="optional"
    )
    assert seat_policy.plan_seats(
        seats_source="product", included_seats=1, max_seats=None, defaults=defaults
    ) == (40, "product_default")
    assert seat_policy.plan_seats(
        seats_source="product_free", included_seats=1, max_seats=None, defaults=defaults
    ) == (10, "product_default")
    assert seat_policy.plan_seats(
        seats_source="plan", included_seats=7, max_seats=None, defaults=defaults
    ) == (7, "plan")
    # A plan's seat limit still caps an inherited number.
    assert seat_policy.plan_seats(
        seats_source="product", included_seats=1, max_seats=25, defaults=defaults
    ) == (25, "product_default")
    assert seat_policy.trial_seats(plan_trial_seats=None, defaults=defaults) == (
        30,
        "product_default",
    )
    assert seat_policy.trial_seats(plan_trial_seats=5, defaults=defaults) == (5, "plan")


def test_a_subscription_line_is_never_given_fewer_seats_than_it_was_sold_with():
    assert seat_policy.effective_line_seats(line_seats=50, plan_seats_now=10) == 50
    assert seat_policy.effective_line_seats(line_seats=50, plan_seats_now=80) == 80
    # A line from before ADR-084 has no number of its own: it follows the plan.
    assert seat_policy.effective_line_seats(line_seats=None, plan_seats_now=50) == 50


@pytest.mark.parametrize("value", [0, -1, 100_001, "50", 1.5, True, None])
def test_a_seat_default_is_a_whole_number_from_one_to_the_bound(value):
    from workeasy360.contracts.errors import CatalogValidationError

    with pytest.raises(CatalogValidationError):
        seat_policy.clean_product_seat_fields({"default_included_seats": value})
    with pytest.raises(CatalogValidationError):
        seat_policy.clean_product_seat_fields({"seat_assignment": "sometimes"})


# --- the catalog -------------------------------------------------------------------


def test_a_new_product_starts_with_fifty_seats_everywhere_and_optional_assignment(pad):
    from workeasy360.commercial.catalog import selectors

    row = selectors.product_row(pad["product"])
    assert row["default_included_seats"] == 50
    assert row["default_trial_seats"] == 50
    assert row["default_free_plan_seats"] == 50
    assert row["seat_assignment"] == "optional"


def test_a_plan_without_seats_follows_its_product_and_a_plan_with_seats_keeps_them(
    pad, platform_admin, in_tenant
):
    team, free, solo = (plan_dto(pad, c) for c in ("pad_team", "pad_free", "pad_solo"))
    assert (team.included_seats, team.seats_source, team.seat_origin) == (
        50,
        "product",
        "product_default",
    )
    assert (free.included_seats, free.seats_source) == (50, "product_free")
    assert (solo.included_seats, solo.seat_origin) == (1, "plan")

    set_product(
        platform_admin,
        in_tenant,
        pad,
        default_included_seats=120,
        default_free_plan_seats=5,
    )
    assert plan_dto(pad, "pad_team").included_seats == 120
    assert plan_dto(pad, "pad_free").included_seats == 5
    assert plan_dto(pad, "pad_solo").included_seats == 1


def test_a_seat_configuration_change_is_validated_and_audited(
    pad, platform_admin, in_tenant
):
    from workeasy360.contracts.errors import CatalogValidationError
    from workeasy360.platform.audit.models import AuditEvent

    with pytest.raises(CatalogValidationError):
        set_product(platform_admin, in_tenant, pad, default_trial_seats=0)
    set_product(
        platform_admin, in_tenant, pad, default_trial_seats=25, seat_assignment="required"
    )
    with in_tenant(platform_admin["ctx"]):
        (event,) = AuditEvent.objects.filter(
            action="commercial.product.seat_policy_changed"
        )
    assert event.changes["before"]["default_trial_seats"] == 50
    assert event.changes["after"] == {
        "default_trial_seats": 25,
        "seat_assignment": "required",
    }


def test_a_published_versions_seat_terms_cannot_be_rewritten(
    pad, platform_admin, in_tenant
):
    """The immutability trigger protects the new columns too: a sold version's
    seats change only through a new version or the product's default."""
    from django.db import DatabaseError, connection, transaction

    version = pad["versions"]["pad_team"]
    with in_tenant(platform_admin["ctx"]), pytest.raises(DatabaseError):
        with transaction.atomic(), connection.cursor() as cursor:
            cursor.execute(
                "UPDATE catalog_plan_version SET seats_source = 'plan' WHERE id = %s",
                [str(version.id)],
            )


# --- buying ------------------------------------------------------------------------


def test_buying_a_plan_that_follows_the_default_gives_fifty_seats(shop, pad):
    buy(shop, "pad_team")
    assert capacity(shop["id"]) == 50
    (line,) = [i for i in subscription_items(shop["id"]) if i.product_code == "pad"]
    assert line.included_seats == 50
    assert seat_holders(shop["id"], "pad") == {shop["membership"].id}


def test_a_higher_default_reaches_customers_and_a_lower_one_never_takes_seats_away(
    shop, pad, platform_admin, in_tenant
):
    buy(shop, "pad_team")
    set_product(platform_admin, in_tenant, pad, default_included_seats=80)
    reconcile(shop["id"])
    assert capacity(shop["id"]) == 80
    set_product(platform_admin, in_tenant, pad, default_included_seats=10)
    reconcile(shop["id"])
    # Never below the 50 the line was sold with.
    assert capacity(shop["id"]) == 50


def test_a_new_purchase_after_a_lower_default_gets_the_lower_default(
    shop, pad, platform_admin, in_tenant
):
    set_product(platform_admin, in_tenant, pad, default_included_seats=10)
    buy(shop, "pad_team")
    assert capacity(shop["id"]) == 10


def test_a_free_plan_gets_the_free_plan_default_and_is_never_charged(
    shop, pad, platform_admin, in_tenant
):
    set_product(platform_admin, in_tenant, pad, default_free_plan_seats=15)
    # Nothing to pay: the order is fulfilled when it is placed.
    placed = place_order(
        shop["client"], shop["slug"], plan_version_id=version_of(shop, "pad_free")
    )
    assert placed.status_code == 201, placed.content
    order = placed.json()
    assert order["status"] == "fulfilled", order
    assert order["amount_due_minor"] == 0
    assert capacity(shop["id"]) == 15


# --- optional assignment: members take a seat on first use -------------------------


def test_a_member_opens_the_product_and_takes_one_seat_however_often_they_sign_in(
    shop, pad, login
):
    buy(shop, "pad_team")
    member, client = member_client(shop, login)
    for _ in range(3):
        opened = launch(shop, "pad", client=client)
        assert opened.status_code == 200, opened.content
    assert seat_holders(shop["id"], "pad") == {
        shop["membership"].id,
        member["membership"].id,
    }
    (claimed,) = audit_actions(shop["id"], "launcher.seat.claimed")
    assert claimed.changes["product_code"] == "pad"


def test_the_fifty_first_member_is_refused_and_told_why(shop, pad, login):
    from workeasy360.platform.entitlements.services import seats

    buy(shop, "pad_team")  # 50 seats; the buyer holds one
    with in_scope(shop["id"]):
        for _ in range(49):
            added = shop["add"]("member")
            assert (
                seats.claim_seat(
                    shop["id"],
                    pool_key="pad",
                    membership_id=added["membership"].id,
                    authorized=True,
                )
                == seats.CLAIM_CLAIMED
            )
    assert len(seat_holders(shop["id"], "pad")) == 50
    _fifty_first, client = member_client(shop, login)
    refused = launch(shop, "pad", client=client)
    assert refused.status_code == 409 and refused.json()["state"] == "no_seat"
    assert len(seat_holders(shop["id"], "pad")) == 50


def test_a_member_whose_access_was_removed_stays_removed_until_assigned_again(
    shop, pad, login
):
    buy(shop, "pad_team")
    member, client = member_client(shop, login)
    assert launch(shop, "pad", client=client).status_code == 200
    seat = url(shop["slug"], f"apps/pad/seats/{member['membership'].id}")
    assert shop["client"].delete(seat).status_code == 200
    assert launch(shop, "pad", client=client).status_code == 409
    assert shop["client"].post(seat).status_code == 201
    assert launch(shop, "pad", client=client).status_code == 200


def test_required_assignment_means_only_an_administrator_gives_a_seat(
    shop, pad, login, platform_admin, in_tenant
):
    set_product(platform_admin, in_tenant, pad, seat_assignment="required")
    buy(shop, "pad_team")
    member, client = member_client(shop, login)
    assert launch(shop, "pad", client=client).status_code == 409
    assert (
        shop["client"]
        .post(url(shop["slug"], f"apps/pad/seats/{member['membership'].id}"))
        .status_code
        == 201
    )
    assert launch(shop, "pad", client=client).status_code == 200


def test_a_member_without_product_use_cannot_take_a_seat_themselves(shop, pad, login):
    buy(shop, "pad_team")
    _reader, client = member_client(shop, login, role="readonly")
    assert launch(shop, "pad", client=client).status_code in (403, 409)
    assert seat_holders(shop["id"], "pad") == {shop["membership"].id}


def test_sso_seats_a_member_through_the_same_claim(shop, pad):
    """``require_seat`` (single sign-on) claims for an authorized member before
    it refuses - the launcher and SSO answer alike."""
    from workeasy360.contracts.enums import OrganizationStatus
    from workeasy360.platform.ecosystem.authorization import (
        ResolvedSubject,
        claim_member_seat,
    )
    from workeasy360.platform.entitlements.services import seats

    buy(shop, "pad_team")
    added = shop["add"]("member")
    subject = ResolvedSubject(
        user_id=added["user"].id,
        organization_id=shop["id"],
        membership_id=added["membership"].id,
        organization_status=OrganizationStatus.ACTIVE,
    )

    assert claim_member_seat(subject, "pad") == seats.CLAIM_CLAIMED
    assert claim_member_seat(subject, "pad") == seats.CLAIM_HELD
    assert added["membership"].id in seat_holders(shop["id"], "pad")


# --- the organization's access screen ---------------------------------------------


def test_the_access_screen_shows_the_breakdown_and_filters(shop, pad, login):
    buy(shop, "pad_team")
    member, client = member_client(shop, login)
    launch(shop, "pad", client=client)
    shop["add"]("member", name="Zed Unused")
    seats_url = url(shop["slug"], "apps/pad/seats")
    body = shop["client"].get(seats_url).json()
    assert {
        k: body[k]
        for k in (
            "seats_included",
            "seats_additional",
            "seats_total",
            "seats_assigned",
            "seats_available",
            "assignment",
            "members_total",
        )
    } == {
        "seats_included": 50,
        "seats_additional": 0,
        "seats_total": 50,
        "seats_assigned": 2,
        "seats_available": 48,
        "assignment": "optional",
        "members_total": 3,
    }
    assigned = shop["client"].get(seats_url, {"filter": "assigned"}).json()
    assert {m["access"] for m in assigned["members"]} == {"assigned"}
    found = shop["client"].get(seats_url, {"q": "zed"}).json()
    assert [m["name"] for m in found["members"]] == ["Zed Unused"]
    assert (
        shop["client"].get(seats_url, {"filter": "unassigned"}).json()["members_total"]
        == 1
    )


def test_bulk_assignment_is_all_or_nothing(shop, pad, login, platform_admin, in_tenant):
    set_product(
        platform_admin,
        in_tenant,
        pad,
        default_included_seats=3,
        seat_assignment="required",
    )
    buy(shop, "pad_team")  # 3 seats; the buyer holds one, two are free
    ids = [str(shop["add"]("member")["membership"].id) for _ in range(3)]
    bulk = url(shop["slug"], "apps/pad/seats/bulk")

    refused = post(shop["client"], bulk, {"action": "assign", "membership_ids": ids})
    assert refused.status_code == 402 and refused.json()["code"] == "seat_limit_reached"
    assert seat_holders(shop["id"], "pad") == {shop["membership"].id}

    done = post(shop["client"], bulk, {"action": "assign", "membership_ids": ids[:2]})
    assert done.status_code == 200 and sorted(done.json()["assigned"]) == sorted(ids[:2])
    assert len(seat_holders(shop["id"], "pad")) == 3

    released = post(
        shop["client"], bulk, {"action": "release", "membership_ids": ids[:2]}
    )
    assert released.status_code == 200
    assert seat_holders(shop["id"], "pad") == {shop["membership"].id}
    assert audit_actions(shop["id"], "launcher.seat.bulk_assigned")
    assert audit_actions(shop["id"], "launcher.seat.bulk_released")


@pytest.mark.parametrize(
    "body",
    [
        {"action": "assign", "membership_ids": []},
        {"action": "assign", "membership_ids": "everyone"},
        {"action": "explode", "membership_ids": []},
        {"action": "assign", "membership_ids": [str(i) for i in range(501)]},
    ],
)
def test_a_bulk_request_must_name_members_properly(shop, pad, body):
    buy(shop, "pad_team")
    response = post(shop["client"], url(shop["slug"], "apps/pad/seats/bulk"), body)
    assert response.status_code == 400, response.content


def test_a_plain_member_cannot_manage_seats(shop, pad, login):
    buy(shop, "pad_team")
    _member, client = member_client(shop, login)
    assert client.get(url(shop["slug"], "apps/pad/seats")).status_code == 403
    response = post(
        client,
        url(shop["slug"], "apps/pad/seats/bulk"),
        {"action": "assign", "membership_ids": [str(shop["membership"].id)]},
    )
    assert response.status_code == 403


# --- trials ------------------------------------------------------------------------


def _configure_trial(pad, platform_admin, in_tenant, **overrides):
    from workeasy360.commercial.catalog import services as catalog_services

    terms = {
        "enabled": True,
        "duration_days": 14,
        "seat_limit": None,
        "eligible_plan_codes": ["pad_team"],
    }
    terms.update(overrides)
    with in_tenant(platform_admin["ctx"]):
        catalog_services.configure_product_trial(
            platform_admin["ctx"], product_id=pad["product"].id, **terms
        )


def _start_trial(shop):
    import uuid

    return shop["client"].post(
        url(shop["slug"], "trials"),
        {"product_code": "pad", "plan_code": "pad_team"},
        content_type="application/json",
        HTTP_IDEMPOTENCY_KEY=uuid.uuid4().hex,
    )


def test_a_trial_gets_the_products_trial_default(shop, pad, platform_admin, in_tenant):
    set_product(platform_admin, in_tenant, pad, default_trial_seats=30)
    _configure_trial(pad, platform_admin, in_tenant)
    started = _start_trial(shop)
    assert started.status_code == 201, started.content
    assert started.json()["seats"] == 30
    assert capacity(shop["id"]) == 30


def test_a_trials_seat_limit_still_applies_when_the_plan_names_no_trial_seats(
    shop, pad, platform_admin, in_tenant
):
    _configure_trial(pad, platform_admin, in_tenant, seat_limit=4)
    assert _start_trial(shop).json()["seats"] == 4


def test_a_plans_own_trial_seats_and_length_win(shop, pad, platform_admin, in_tenant):
    from workeasy360.commercial.catalog import services as catalog_services

    ctx = platform_admin["ctx"]
    with in_tenant(ctx):
        version = catalog_services.draft_plan_version(
            ctx,
            plan_id=pad["versions"]["pad_team"].plan_id,
            features={"pad.core.enabled": True},
            trial_seats=25,
            trial_days=30,
        )
        catalog_services.publish_plan_version(ctx, plan_version_id=version.id)
    _configure_trial(pad, platform_admin, in_tenant, seat_limit=4)
    started = _start_trial(shop).json()
    assert started["seats"] == 25
    assert started["duration_days"] == 30


def test_converting_a_trial_to_paid_keeps_everyones_access(
    shop, pad, platform_admin, in_tenant, login, monkeypatch
):
    from datetime import timedelta

    from django.utils import timezone

    from tests.extension.conftest import place_and_pay
    from workeasy360.commercial.subscriptions.models import ProductTrial
    from workeasy360.commercial.subscriptions.system import apply_due_terms

    _configure_trial(pad, platform_admin, in_tenant)
    assert _start_trial(shop).status_code == 201
    member, client = member_client(shop, login)
    assert launch(shop, "pad", client=client).status_code == 200
    assert capacity(shop["id"]) == 50

    # ADR-080: paid now, the paid plan starts when the trial ends.
    order = place_and_pay(
        shop["client"],
        shop["slug"],
        shop["id"],
        plan_version_id=version_of(shop, "pad_team"),
        accept_schedule=True,
    )
    assert order["status"] == "fulfilled"
    assert member["membership"].id in seat_holders(shop["id"], "pad")

    with in_scope(shop["id"]):
        ends = ProductTrial.unscoped.get(
            organization_id=shop["id"], product_code="pad"
        ).ends_at
    after = ends + timedelta(minutes=1)
    with monkeypatch.context() as clock:
        clock.setattr(timezone, "now", lambda: after)
        assert apply_due_terms(shop["id"]) == 1
        reconcile(shop["id"])
        # The trial's pool became the paid plan's: same 50, nobody dropped.
        assert capacity(shop["id"]) == 50
        assert seat_holders(shop["id"], "pad") == {
            shop["membership"].id,
            member["membership"].id,
        }
        # (The test client's session has expired 14 days on, so ask the gate
        # the launcher and SSO ask, rather than send a request.)
        from workeasy360.platform.entitlements.selectors import (
            decision_for_organization,
        )

        assert decision_for_organization(shop["id"], "pad").status.value == "active"


# --- authorization -----------------------------------------------------------------


def test_product_use_is_granted_to_the_roles_that_use_products():
    from workeasy360.platform.authz.services import SYSTEM_ROLES

    using = {
        key
        for key, role in SYSTEM_ROLES.items()
        if "*" in role["permissions"] or "platform.product.use" in role["permissions"]
    }
    assert using == {"owner", "admin", "billing_manager", "member"}
