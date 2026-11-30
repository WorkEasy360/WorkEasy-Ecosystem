"""The owner, 30 Nov 2026: the Store sells only products customers can open.

A product whose WorkEasy360 sign-in integration is not verified (``draft``, as
EasyBook, Easy Help Desk, Easy Project and LMS are in production today) is shown
"Coming soon": no plan, no trial, no order, no cart line and no partner sale can
name it. It goes on sale by itself the moment its integration is verified
(ADR-074's automatic setup or an administrator), with no catalog edit and no
cache to wait for. An organization that already holds it keeps it and sees
"Setting up" - never a Buy button for what it owns, never a dead end.

Every test here runs with the real rule (``sign_in_gate``); the rest of the
suite counts every product as connected (``backend/conftest.py``).
"""

from __future__ import annotations

import pytest
from django.utils import timezone

from tests.auto_trial.test_automatic_trials import _access, _activate
from tests.extension.conftest import place_and_pay, place_order, url
from tests.phase11 import conftest as _phase11
from tests.phase11 import test_11i_all_four_products as _four

pytestmark = [pytest.mark.django_db, pytest.mark.sign_in_gate]

console_org = _phase11.console_org
fake_payments = _phase11.fake_payments
login = _phase11.login
four_products = _four.four_products
shop_for = _four.shop_for

READY = "easy_crm"
NOT_READY = "easybook"


def _set_status(code: str, status: str) -> None:
    from workeasy360.platform.ecosystem.models import ProductIntegration

    ProductIntegration.objects.filter(product_code=code).update(status=status)


@pytest.fixture
def one_not_ready(four_products):
    """EasyBook as production has it: registered, never verified."""
    _set_status(NOT_READY, "draft")
    return four_products


def _listed(code: str) -> dict:
    from workeasy360.commercial.subscriptions.marketplace import public_catalog

    return next(p for p in public_catalog()["products"] if p["code"] == code)


def test_a_product_without_verified_sign_in_is_coming_soon_with_nothing_on_sale(
    one_not_ready,
):
    shown = _listed(NOT_READY)
    assert shown["availability"] == "coming_soon"
    assert shown["sign_in_ready"] is False
    assert shown["plans"] == []
    assert shown["trial"]["available"] is False
    ready = _listed(READY)
    assert ready["availability"] == "available" and ready["sign_in_ready"] is True
    assert ready["plans"], "a connected product stays on sale"


def test_no_order_can_name_it_directly_or_in_a_cart(one_not_ready, shop_for):
    shop = shop_for()
    version = str(one_not_ready[NOT_READY]["plan_version_id"])
    refused = place_order(
        shop["client"], shop["slug"], plan_version_id=version, billing_interval="monthly"
    )
    assert refused.status_code in (400, 409), refused.content
    assert refused.json().get("reason") == "not_for_sale", refused.content
    quote = shop["client"].post(
        url(shop["slug"], "orders/quote"),
        {"plan_version_id": version, "billing_interval": "monthly"},
        content_type="application/json",
    )
    assert quote.status_code in (400, 409) and quote.json()["reason"] == "not_for_sale"
    cart = shop["client"].post(
        url(shop["slug"], "orders/quote"),
        {
            "cart_items": [
                {"plan_version_id": str(one_not_ready[READY]["plan_version_id"])},
                {"plan_version_id": version},
            ],
            "billing_interval": "monthly",
        },
        content_type="application/json",
    )
    assert cart.status_code in (400, 409), cart.content
    assert cart.json()["reason"] == "not_for_sale"


def test_no_trial_starts_and_the_card_offers_nothing_to_buy(one_not_ready, shop_for):
    shop = shop_for()
    access = _access(shop["client"], shop["slug"])
    assert access[NOT_READY]["action"] == "unavailable"
    assert access[NOT_READY]["reason"] == "coming_soon"
    assert access[READY]["action"] in ("start_trial", "buy")
    started = _activate(shop["client"], shop["slug"], NOT_READY)
    assert started.status_code in (400, 409), started.content


def test_a_partner_cannot_sell_it_either(one_not_ready):
    from workeasy360.commercial.catalog import selectors as catalog
    from workeasy360.commercial.payments import orders

    seller = orders.Seller(
        channel="partner", partner_id=__import__("uuid").uuid4(), may_sell=lambda *_: True
    )
    at = timezone.now()
    for code, expected in ((NOT_READY, False), (READY, True)):
        plan = catalog.plan_version(one_not_ready[code]["plan_version_id"])
        assert orders._partner_offer(seller, plan, at=at) is expected, code


def test_it_goes_on_sale_by_itself_once_its_sign_in_is_verified(one_not_ready):
    # Read (and cached) while not ready...
    assert _listed(NOT_READY)["availability"] == "coming_soon"
    # ...then the integration is verified: no catalog write, no cache clear.
    _set_status(NOT_READY, "active")
    shown = _listed(NOT_READY)
    assert shown["availability"] == "available"
    assert shown["plans"] and shown["trial"]["available"] is True


def test_an_organization_that_holds_it_keeps_it_and_sees_setting_up(
    four_products, shop_for
):
    """Bought while it could be opened (or before this rule): if its sign-in
    is withdrawn, the holder keeps the product and is told it is being set up -
    never offered Buy for what it owns."""
    shop = shop_for()
    place_and_pay(
        shop["client"],
        shop["slug"],
        shop["id"],
        plan_version_id=str(four_products[NOT_READY]["plan_version_id"]),
        billing_interval="monthly",
    )
    _set_status(NOT_READY, "draft")
    access = _access(shop["client"], shop["slug"])[NOT_READY]
    assert access["action"] == "setting_up"
    assert access["reason"] == "connecting"
    assert access["holding"] in ("paid", "subscription")
