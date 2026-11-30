"""The Store redesign (2026-11-30): the card's primary action, decided on the
server for every product alike -

    eligible trial -> start_trial ("Try Free")
    free plan      -> start_free  ("Start Free", a no-cost checkout)
    paid only      -> buy         ("Buy Now")
    held + ready   -> open        ("Sign In")
    paid, ended    -> renew       ("Renew Plan", ahead of any trial offer)

``start_free`` and ``renew`` carry the plan's identifiers for the checkout
link, never a price: the checkout quotes and authorises the order again.

Same fixtures as ``test_automatic_trials``: the four real product codes, each
with a priced per-seat plan, a 14-day trial and an active integration.
"""

from __future__ import annotations

import uuid
from datetime import timedelta

import pytest
from django.utils import timezone

from tests.auto_trial.test_automatic_trials import _access
from tests.extension.conftest import place_and_pay, staff_scope, url
from tests.phase11 import conftest as _phase11
from tests.phase11 import test_11i_all_four_products as _four
from tests.phase11.conftest import CATALOG_STAFF

pytestmark = pytest.mark.django_db

console_org = _phase11.console_org
fake_payments = _phase11.fake_payments
login = _phase11.login
four_products = _four.four_products
shop_for = _four.shop_for


def _no_trial(made):
    from workeasy360.commercial.catalog import services as catalog_services

    with staff_scope(*CATALOG_STAFF) as ctx:
        catalog_services.configure_product_trial(
            ctx, product_id=made["product"].id, enabled=False, duration_days=14
        )


def _free_plan(made, code):
    """Publish a no-cost monthly plan for ``made``'s product."""
    from workeasy360.commercial.catalog import services as catalog_services
    from workeasy360.commercial.pricing import services as pricing_services
    from workeasy360.commercial.pricing.models import PriceBook
    from workeasy360.contracts.enums import BillingInterval, CatalogStatus

    with staff_scope(*CATALOG_STAFF) as ctx:
        plan = catalog_services.create_plan(
            ctx, product_id=made["product"].id, code=f"{code}_free", name="Free"
        )
        catalog_services.set_plan_status(
            ctx, plan_id=plan.id, status=CatalogStatus.AVAILABLE
        )
        version = catalog_services.draft_plan_version(
            ctx,
            plan_id=plan.id,
            features={f"{code}.core.enabled": True},
            included_seats=2,
            effective_from=timezone.now() - timedelta(days=1),
        )
        catalog_services.publish_plan_version(ctx, plan_version_id=version.id)
        pricing_services.publish_price(
            ctx,
            price_book_id=PriceBook.objects.get(code="direct_gbp_11i").id,
            plan_version_id=version.id,
            interval=BillingInterval.MONTHLY,
            amount_minor=0,
            valid_from=timezone.now() - timedelta(days=1),
        )
    return version


def test_an_eligible_trial_comes_first_even_beside_a_free_plan(shop_for, four_products):
    _free_plan(four_products["easybook"], "easybook")
    shop = shop_for()
    access = _access(shop["client"], shop["slug"])["easybook"]
    assert access["action"] == "start_trial"


def test_a_free_plan_without_a_trial_is_start_free_and_opens_after_checkout(
    shop_for, four_products
):
    made = four_products["easybook"]
    _no_trial(made)
    version = _free_plan(made, "easybook")
    shop = shop_for()

    access = _access(shop["client"], shop["slug"])["easybook"]
    assert access["action"] == "start_free"
    assert access["plan_version_id"] == str(version.id)
    assert access["plan_code"] == "easybook_free"
    assert access["interval"] == "monthly"
    assert "amount_minor" not in access  # identifiers only, never a price

    # The ordinary checkout: a zero-cost order needs no payment and opens.
    order = place_and_pay(
        shop["client"],
        shop["slug"],
        shop["id"],
        plan_version_id=access["plan_version_id"],
    )
    assert order["status"] == "fulfilled" and not order["requires_payment"], order
    assert _access(shop["client"], shop["slug"])["easybook"]["action"] == "open"


def test_paid_plans_only_is_buy(shop_for, four_products):
    _no_trial(four_products["easy_project"])
    shop = shop_for()
    access = _access(shop["client"], shop["slug"])["easy_project"]
    assert access["action"] == "buy"
    assert "plan_version_id" not in access


def test_a_paid_subscription_that_ended_is_renew_with_its_plan(shop_for, four_products):
    made = four_products["easy_project"]
    shop = shop_for()
    place_and_pay(
        shop["client"],
        shop["slug"],
        shop["id"],
        plan_version_id=str(made["plan_version_id"]),
    )
    assert _access(shop["client"], shop["slug"])["easy_project"]["action"] == "open"

    subscription = (
        shop["client"].get(url(shop["slug"], "subscriptions")).json()["results"][0]
    )
    cancelled = shop["client"].post(
        url(shop["slug"], f"subscriptions/{subscription['id']}/cancel"),
        {"immediate": True, "reason_code": "customer_request"},
        content_type="application/json",
        HTTP_IDEMPOTENCY_KEY=uuid.uuid4().hex,
    )
    assert cancelled.status_code == 200, cancelled.content

    access = _access(shop["client"], shop["slug"])["easy_project"]
    # The product still offers a trial to new organizations - this one is
    # asked to renew what it paid for instead.
    assert access["action"] == "renew"
    assert access["reason"] == "expired"
    assert access["plan_version_id"] == str(made["plan_version_id"])
    assert access["plan_code"] == made["plan_code"]
    assert access["interval"] == "monthly"
    assert access["lapsed_plan_name"] == "Team"
    assert access["ended_at"]

    # Renewing is an ordinary checkout of that plan, once the commercial clock
    # (every 5 minutes in production) has closed the cancelled subscription:
    # one open subscription per organization is a database rule.
    from workeasy360.commercial.subscriptions.system import process_due_subscriptions

    process_due_subscriptions(at=timezone.now())
    place_and_pay(
        shop["client"],
        shop["slug"],
        shop["id"],
        plan_version_id=access["plan_version_id"],
    )
    assert _access(shop["client"], shop["slug"])["easy_project"]["action"] == "open"


def test_other_products_are_untouched_by_one_ending(shop_for, four_products):
    shop = shop_for()
    access = _access(shop["client"], shop["slug"])
    assert {code: a["action"] for code, a in access.items()} == {
        code: "start_trial" for code in _four.FOUR_PRODUCTS
    }
