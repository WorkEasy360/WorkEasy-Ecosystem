"""Fixtures for ADR-080 (per-product subscriptions and scheduled paid terms).

The purchase-access suite's shop (CRM and Desk per seat, Books per
organization, the development payment provider, an owner signed in with a GBP
billing account), plus what the Store sells today: a free "Trial Plan" (no
cost, ten seats), yearly and quarterly prices, and a product trial on Desk.
"""

from __future__ import annotations

from datetime import timedelta

import pytest
from django.utils import timezone

from tests.purchase_access import conftest as _purchase

console_org = _purchase.console_org
fake_payments = _purchase.fake_payments
login = _purchase.login
desk = _purchase.desk
products = _purchase.products
shop = _purchase.shop


@pytest.fixture
def store_plans(shop, platform_admin, in_tenant):
    """CRM gains a free plan (``crm_free``: no cost, 10 seats) and yearly and
    quarterly prices on CRM Professional; Books a yearly price; Desk a 14-day
    product trial on ``desk_team``."""
    from tests.phase11.conftest import configure_trial
    from workeasy360.commercial.catalog import services as catalog_services
    from workeasy360.commercial.pricing import services as pricing_services
    from workeasy360.contracts.enums import BillingInterval, CatalogStatus

    catalog = shop["catalog"]
    ctx = platform_admin["ctx"]
    established = timezone.now() - timedelta(days=30)
    book = catalog["price_book"]
    with in_tenant(ctx):
        plan = catalog_services.create_plan(
            ctx,
            product_id=catalog["products"]["crm"].id,
            code="crm_free",
            name="CRM Trial Plan",
        )
        catalog_services.set_plan_status(
            ctx, plan_id=plan.id, status=CatalogStatus.AVAILABLE
        )
        version = catalog_services.draft_plan_version(
            ctx,
            plan_id=plan.id,
            features={"crm.pipelines.max": 1},
            included_seats=10,
            effective_from=established,
        )
        catalog_services.publish_plan_version(ctx, plan_version_id=version.id)
        pricing_services.publish_price(
            ctx,
            price_book_id=book.id,
            plan_version_id=version.id,
            interval=BillingInterval.MONTHLY,
            amount_minor=0,
            valid_from=established,
        )
        catalog["versions"]["crm_free"] = version
        for code, interval, amount in (
            ("crm_professional", BillingInterval.ANNUAL, 49_990),
            ("crm_professional", BillingInterval.QUARTERLY, 13_999),
            ("books_professional", BillingInterval.ANNUAL, 29_990),
        ):
            pricing_services.publish_price(
                ctx,
                price_book_id=book.id,
                plan_version_id=catalog["versions"][code].id,
                interval=interval,
                amount_minor=amount,
                valid_from=established,
            )
    configure_trial(catalog, product="desk", plans=("desk_team",))
    return catalog
