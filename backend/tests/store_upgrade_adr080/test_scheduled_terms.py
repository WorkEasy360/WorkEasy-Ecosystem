"""ADR-080: one subscription per product, and paid plans that start when the
current one ends.

The owner's brief ("Complete Store, Checkout & Subscription System Upgrade",
2026-12-02): a paid plan chosen during a free trial must open checkout - not
"You already own this product" - be paid for today, and start the day the trial
ends, with no access gap, no second charge and no duplicate entitlement. A
monthly plan of one product and a yearly plan of another live side by side.
"""

from __future__ import annotations

import json
import uuid
from datetime import timedelta

import pytest
from django.utils import timezone

from tests.extension.conftest import place_order, staff_login, url  # noqa: F401 (fixture)
from tests.purchase_access.conftest import buy, in_scope, pay, version_of

pytestmark = pytest.mark.django_db


# --- helpers ---------------------------------------------------------------------------


def quote(shop, **body):
    return shop["client"].post(
        url(shop["slug"], "orders/quote"), body, content_type="application/json"
    )


def subscriptions(organization_id):
    from workeasy360.commercial.subscriptions.models import Subscription

    with in_scope(organization_id):
        return list(
            Subscription.unscoped.filter(organization_id=organization_id).order_by(
                "created_at"
            )
        )


def lines(organization_id, product_code):
    from workeasy360.commercial.subscriptions.models import SubscriptionItem

    with in_scope(organization_id):
        return list(
            SubscriptionItem.unscoped.filter(
                organization_id=organization_id, product_code=product_code
            ).order_by("added_at", "id")
        )


def terms(organization_id):
    from workeasy360.commercial.subscriptions.models import ScheduledTerm

    with in_scope(organization_id):
        return list(
            ScheduledTerm.unscoped.filter(organization_id=organization_id).order_by(
                "created_at"
            )
        )


def access(shop, code):
    response = shop["client"].get(url(shop["slug"], "product-access"))
    assert response.status_code == 200, response.content
    return response.json()["products"][code]


def start_product_trial(shop, code, plan_code):
    response = shop["client"].post(
        url(shop["slug"], f"product-access/{code}/trial"),
        json.dumps({"plan_code": plan_code}),
        content_type="application/json",
        HTTP_IDEMPOTENCY_KEY=uuid.uuid4().hex,
    )
    assert response.status_code in (200, 201), response.content
    return response.json()


def place_scheduled(shop, plan, interval, *, accept=True):
    body = {"plan_version_id": version_of(shop, plan), "billing_interval": interval}
    if accept:
        body["accept_schedule"] = True
    return place_order(shop["client"], shop["slug"], **body)


# --- the Store's "from" price ----------------------------------------------------------


def test_the_from_price_is_the_cheapest_paid_plan_at_its_own_period():
    from workeasy360.commercial.subscriptions.marketplace import _starting_price

    plans = [
        {
            "kind": "standard",
            "billing_type": "paid",
            "name": "Trial Plan",
            "prices": [{"interval": "monthly", "amount_minor": 0, "currency": "INR"}],
        },
        {
            "kind": "standard",
            "billing_type": "paid",
            "name": "Yearly",
            "prices": [
                {"interval": "annual", "amount_minor": 999_900, "currency": "INR"}
            ],
        },
        {
            "kind": "standard",
            "billing_type": "free_trial",
            "name": "Trial",
            "prices": [{"interval": "monthly", "amount_minor": 0, "currency": "INR"}],
        },
    ]
    assert _starting_price(plans) == {
        "amount_minor": 999_900,
        "currency": "INR",
        "interval": "annual",
    }
    # Cheaper per month wins, at its own period: never a made-up "/month".
    plans.append(
        {
            "kind": "standard",
            "billing_type": "paid",
            "name": "Quarterly",
            "prices": [
                {"interval": "quarterly", "amount_minor": 200_000, "currency": "INR"}
            ],
        }
    )
    assert _starting_price(plans) == {
        "amount_minor": 200_000,
        "currency": "INR",
        "interval": "quarterly",
    }
    # Nothing paid at all: no "from" price (the trial is shown as a trial).
    assert _starting_price(plans[:1] + plans[2:3]) is None


def test_the_organizations_store_shows_the_paid_price_not_the_free_plan(
    shop, store_plans
):
    page = shop["client"].get(url(shop["slug"], "store")).json()
    crm = next(p for p in page["products"] if p["code"] == "crm")
    assert crm["price"]["amount_minor"] == 1499 and crm["price"]["interval"] == "monthly"
    product = shop["client"].get(url(shop["slug"], "store/crm")).json()
    names = [p["name"] for p in product["plans"]]
    # Every plan on sale, whatever period it is sold in.
    assert {"CRM Starter", "CRM Professional", "CRM Trial Plan"} <= set(names)
    assert "tax" in product


# --- one subscription per product ------------------------------------------------------


def test_a_yearly_plan_of_one_product_beside_a_monthly_plan_of_another(shop, store_plans):
    buy(shop, "crm_professional")  # monthly
    placed = place_order(
        shop["client"],
        shop["slug"],
        plan_version_id=version_of(shop, "books_professional"),
        billing_interval="annual",
    )
    assert placed.status_code == 201, placed.content
    order = pay(shop["client"], shop["slug"], shop["id"], placed.json())
    assert order["status"] == "fulfilled"
    by_product = {s.product_code: s for s in subscriptions(shop["id"])}
    assert by_product["crm"].billing_interval == "monthly"
    assert by_product["books"].billing_interval == "annual"
    assert by_product["books"].current_period_end - by_product[
        "books"
    ].current_period_start > timedelta(days=360)
    # A full year at the agreed price, not prorated against CRM's month.
    assert order["amount_due_minor"] == 29_990


# --- a paid plan bought during a product trial -----------------------------------------


def test_buying_during_a_trial_is_scheduled_for_when_the_trial_ends(
    shop, store_plans, monkeypatch
):
    from workeasy360.commercial.payments import invoicing
    from workeasy360.commercial.subscriptions import system
    from workeasy360.platform.entitlements.selectors import decision_for_organization

    start_product_trial(shop, "desk", "desk_team")
    trial_end = access(shop, "desk")["trial_ends_at"]
    assert trial_end

    # The checkout says what will happen - not "you already own this product".
    priced = quote(
        shop, plan_version_id=version_of(shop, "desk_team"), billing_interval="monthly"
    )
    assert priced.status_code == 200, priced.content
    schedule = priced.json()["schedule"]
    assert schedule["replaces"] == "product_trial"
    assert schedule["starts_at"][:19] == trial_end[:19]
    assert (
        priced.json()["amount_due_minor"] == 1999 and priced.json()["prorated"] is False
    )

    # The customer must accept the dates before paying.
    refused = place_scheduled(shop, "desk_team", "monthly", accept=False)
    assert (
        refused.status_code == 409 and refused.json()["reason"] == "schedule_not_accepted"
    )

    placed = place_scheduled(shop, "desk_team", "monthly")
    assert placed.status_code == 201, placed.content
    assert placed.json()["starts_at"][:19] == trial_end[:19]
    order = pay(shop["client"], shop["slug"], shop["id"], placed.json())
    assert order["status"] == "fulfilled"

    # Paid, scheduled, and the trial keeps running: nothing else changed yet.
    (term,) = terms(shop["id"])
    assert term.status == "scheduled" and term.product_code == "desk"
    assert decision_for_organization(shop["id"], "desk").status.value == "trial"
    facts = access(shop, "desk")
    assert facts["action"] == "open" and facts["upgrade_available"] is False
    assert facts["scheduled"]["plan_code"] == "desk_team"
    assert not [s for s in subscriptions(shop["id"]) if s.product_code == "desk"]

    # The trial's last moment: the paid term starts, in Desk's own subscription.
    starts = term.starts_at
    assert system.apply_due_terms(shop["id"], at=starts - timedelta(seconds=1)) == 0
    assert system.apply_due_terms(shop["id"], at=starts) == 1
    (sub,) = [s for s in subscriptions(shop["id"]) if s.product_code == "desk"]
    assert sub.status == "active" and sub.billing_interval == "monthly"
    assert sub.current_period_start == starts
    (line,) = lines(shop["id"], "desk")
    assert line.added_at == starts and line.total_amount_minor == 1999

    # The order's invoice is the first period's: no second invoice, no second charge.
    from workeasy360.commercial.payments.models import Invoice

    with in_scope(shop["id"]):
        invoice = Invoice.unscoped.get(order_id=order["order_id"])
    assert invoice.subscription_id == sub.id and invoice.period_start == starts
    assert invoicing.ensure_invoices(shop["id"], at=starts + timedelta(minutes=5)) == []

    # Access continues as the paid subscription, and the trial is closed as converted.
    after = starts + timedelta(minutes=5)
    with monkeypatch.context() as clock:
        clock.setattr(timezone, "now", lambda: after)
        system.process_due_subscriptions()
        # (An API read here would find the test's sign-in session expired.)
        assert decision_for_organization(shop["id"], "desk").status.value == "active"
    from workeasy360.commercial.subscriptions.models import ProductTrial

    with in_scope(shop["id"]):
        assert (
            ProductTrial.unscoped.get(
                organization_id=shop["id"], product_code="desk"
            ).status
            == "converted"
        )

    # Re-running the start is harmless.
    assert (
        system.apply_term(shop["id"], term.id, at=starts + timedelta(minutes=10)) is False
    )
    assert len(lines(shop["id"], "desk")) == 1


def test_a_second_scheduled_purchase_of_the_same_product_is_refused(shop, store_plans):
    start_product_trial(shop, "desk", "desk_team")
    placed = place_scheduled(shop, "desk_team", "monthly")
    pay(shop["client"], shop["slug"], shop["id"], placed.json())
    again = quote(
        shop, plan_version_id=version_of(shop, "desk_team"), billing_interval="monthly"
    )
    assert again.status_code == 409 and again.json()["reason"] == "change_scheduled"


def test_a_redelivered_payment_schedules_the_term_once(shop, store_plans):
    from workeasy360.commercial.payments.orders import fulfil

    start_product_trial(shop, "desk", "desk_team")
    placed = place_scheduled(shop, "desk_team", "monthly")
    order = pay(shop["client"], shop["slug"], shop["id"], placed.json())
    assert fulfil(shop["id"], uuid.UUID(order["order_id"])) == "noop"
    assert len(terms(shop["id"])) == 1


# --- a paid plan bought while on a free plan, and a plan change --------------------------


def test_a_yearly_plan_bought_on_the_free_plan_changes_the_same_subscription(
    shop, store_plans
):
    from workeasy360.commercial.subscriptions import system

    free = place_order(
        shop["client"],
        shop["slug"],
        plan_version_id=version_of(shop, "crm_free"),
        billing_interval="monthly",
    )
    assert free.status_code == 201 and free.json()["status"] == "fulfilled", free.content
    (crm,) = [s for s in subscriptions(shop["id"]) if s.product_code == "crm"]
    period_end = crm.current_period_end

    priced = quote(
        shop,
        plan_version_id=version_of(shop, "crm_professional"),
        billing_interval="annual",
    )
    assert priced.status_code == 200, priced.content
    assert priced.json()["schedule"]["replaces"] == "free_plan"
    assert priced.json()["schedule"]["starts_at"][:19] == period_end.isoformat()[:19]
    assert priced.json()["amount_due_minor"] == 49_990

    order = pay(
        shop["client"],
        shop["slug"],
        shop["id"],
        place_scheduled(shop, "crm_professional", "annual").json(),
    )
    assert order["status"] == "fulfilled"
    assert system.apply_due_terms(shop["id"], at=period_end) == 1

    (after,) = [s for s in subscriptions(shop["id"]) if s.product_code == "crm"]
    assert after.id == crm.id  # changed in place: same workspace, same records
    assert after.billing_interval == "annual" and after.current_period_start == period_end
    assert after.current_period_end - period_end > timedelta(days=360)
    old, new = lines(shop["id"], "crm")
    assert old.removed_at == period_end and new.added_at == period_end
    assert new.plan_code == "crm_professional"


def test_a_paid_plan_changes_from_the_end_of_its_term(shop, store_plans):
    buy(shop, "crm_professional")  # monthly
    same = quote(
        shop,
        plan_version_id=version_of(shop, "crm_professional"),
        billing_interval="monthly",
    )
    assert same.status_code == 409 and same.json()["reason"] == "already_owned"
    yearly = quote(
        shop,
        plan_version_id=version_of(shop, "crm_professional"),
        billing_interval="annual",
    )
    assert yearly.status_code == 200, yearly.content
    schedule = yearly.json()["schedule"]
    assert schedule["replaces"] == "plan" and schedule["current_kind"] == "plan"
    # The product's set-up fee is never charged again for a change.
    assert yearly.json()["setup_fee_minor"] == 0


def test_the_quote_for_a_plan_never_held_is_immediate(shop, store_plans):
    priced = quote(
        shop,
        plan_version_id=version_of(shop, "crm_professional"),
        billing_interval="quarterly",
    )
    assert priced.status_code == 200, priced.content
    assert priced.json()["schedule"] is None
    assert priced.json()["billing_interval"] == "quarterly"
    assert priced.json()["amount_due_minor"] == 13_999


def test_another_organization_cannot_see_a_scheduled_term(shop, store_plans, console_org):
    from workeasy360.commercial.subscriptions.models import ScheduledTerm

    start_product_trial(shop, "desk", "desk_team")
    pay(
        shop["client"],
        shop["slug"],
        shop["id"],
        place_scheduled(shop, "desk_team", "monthly").json(),
    )
    other = console_org()
    with in_scope(other["org"].id):
        assert ScheduledTerm.objects.count() == 0


def test_the_migration_scopes_an_existing_single_product_subscription(shop, store_plans):
    """subscriptions.0008's data step, run with organizations present (it first
    shipped with a reserved word as an SQL alias - harmless on an empty test
    database, a syntax error on production's)."""
    import importlib
    from types import SimpleNamespace

    from django.db import connection

    from workeasy360.commercial.subscriptions.models import Subscription

    buy(shop, "crm_professional")
    with in_scope(shop["id"]):
        Subscription.unscoped.filter(organization_id=shop["id"]).update(product_code="")
    step = importlib.import_module(
        "workeasy360.commercial.subscriptions.migrations.0008_product_scope_and_scheduled_terms"
    )
    step.scope_single_product_subscriptions(None, SimpleNamespace(connection=connection))
    with in_scope(shop["id"]):
        scopes = list(
            Subscription.unscoped.filter(organization_id=shop["id"]).values_list(
                "product_code", flat=True
            )
        )
    assert scopes == ["crm"]


def test_the_dashboard_lists_every_subscription_not_only_the_first(shop, store_plans):
    """QA OBS-01 (2026-12-04): an organization with four subscriptions got one in
    the dashboard's ``subscription``. ``subscriptions`` now lists each one and
    ``subscription_counts`` counts them; ``subscription`` stays for older readers."""
    buy(shop, "crm_professional")
    placed = place_order(
        shop["client"],
        shop["slug"],
        plan_version_id=version_of(shop, "books_professional"),
        billing_interval="annual",
    )
    pay(shop["client"], shop["slug"], shop["id"], placed.json())
    body = shop["client"].get(url(shop["slug"], "dashboard") + "?window=30").json()
    assert sorted(p for s in body["subscriptions"] for p in s["products"]) == [
        "books",
        "crm",
    ]
    assert body["subscription_counts"]["total"] == 2
    assert body["subscription_counts"]["active"] == 2
    first = body["subscription"]
    assert first is not None and first["id"] == body["subscriptions"][0]["id"]
    assert set(first) >= {
        "status",
        "billing_interval",
        "current_period_end",
        "trial_ends_at",
        "products",
    }


@pytest.mark.parametrize("window", ["-5", "0", "100000", "abc", ""])
def test_the_dashboard_window_is_kept_within_a_year(shop, window):
    response = shop["client"].get(url(shop["slug"], "dashboard") + f"?window={window}")
    assert response.status_code == 200, response.content


def test_a_trial_named_free_plan_is_reported_and_left_as_it_is(shop, store_plans):
    """QA BUG-001 (2026-12-04): production's "Trial Plan" is an ordinary ₹0 plan.
    Bought, it is an active subscription with no trial end, renewing - correct for
    what was sold. The report lists it for the owner's decision; nothing changes."""
    from django.core.management import call_command

    from workeasy360.commercial.subscriptions.trial_named_plans import (
        trial_named_holdings,
    )

    free = place_order(
        shop["client"],
        shop["slug"],
        plan_version_id=version_of(shop, "crm_free"),
        billing_interval="monthly",
    )
    assert free.json()["status"] == "fulfilled" and free.json()["is_trial"] is False
    (crm,) = [s for s in subscriptions(shop["id"]) if s.product_code == "crm"]
    assert (crm.status, crm.trial_ends_at, crm.renewal_policy) == (
        "active",
        None,
        "auto_renew",
    )

    rows = [r for r in trial_named_holdings() if r["organization_id"] == str(shop["id"])]
    assert [(r["product_code"], r["plan_code"], r["plan_name"]) for r in rows] == [
        ("crm", "crm_free", "CRM Trial Plan")
    ]
    call_command("report_trial_named_plans")
    (after,) = [s for s in subscriptions(shop["id"]) if s.product_code == "crm"]
    assert (after.status, after.trial_ends_at, after.current_period_end) == (
        "active",
        None,
        crm.current_period_end,
    )

    # A paid plan is not a trial-named plan: not listed.
    buy(shop, "books_professional")
    assert {
        r["product_code"]
        for r in trial_named_holdings()
        if r["organization_id"] == str(shop["id"])
    } == {"crm"}


def test_the_super_admin_sees_the_trial_named_plan_warning(
    shop,
    store_plans,
    staff_login,  # noqa: F811 (fixture)
):
    """QA BUG-001/002: the product page beside its publish checklist says the
    "CRM Trial Plan" is sold as an ordinary plan - a warning, not a blocker."""
    client, _user = staff_login("platform.staff_catalog.view")
    crm_id = shop["catalog"]["products"]["crm"].id
    response = client.get(f"/api/v1/admin/products/{crm_id}")
    assert response.status_code == 200, response.content
    product = response.json()["product"]
    warnings = {(w["key"], w["plan_code"]) for w in product["warnings"]}
    assert ("trial_named_free_plan", "crm_free") in warnings
    message = next(
        w["message"] for w in product["warnings"] if w["plan_code"] == "crm_free"
    )
    assert "“CRM Trial Plan” is sold as an ordinary plan" in message
    # A warning never turns into a missing checklist item.
    assert all(item["key"] != "trial_named_free_plan" for item in product["readiness"])
