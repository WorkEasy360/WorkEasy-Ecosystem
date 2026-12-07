"""Fixtures for ADR-084: universal product seat policy.

The purchase-access fixtures (a signed-in console organization, the shared
catalog, the development payment provider, registered integrations) plus
**Pad**, a per-seat product whose plans were created the way the Product
Publisher creates them now: ``pad_team`` names no seats (it follows the
product's default), ``pad_free`` is a free plan (it follows the free-plan
default) and ``pad_solo`` names exactly one seat on purpose.
"""

from __future__ import annotations

import json
import uuid
from datetime import timedelta

import pytest
from django.utils import timezone

from tests.factories.manifests import manifest_for
from tests.purchase_access import conftest as _purchase

console_org = _purchase.console_org
fake_payments = _purchase.fake_payments
login = _purchase.login
staff_login = _purchase.staff_login
desk = _purchase.desk
products = _purchase.products
shop = _purchase.shop

ORIGIN = "http://localhost:9104"
CATALOG_STAFF = ("platform.staff_catalog.manage", "platform.staff_pricing.manage")


@pytest.fixture
def pad(catalog, platform_admin, in_tenant, register_product, products):
    from workeasy360.commercial.catalog import services as catalog_services
    from workeasy360.commercial.pricing import services as pricing_services
    from workeasy360.contracts.enums import (
        BillingInterval,
        CatalogStatus,
        FeatureKind,
        LicensingMode,
        ProductStatus,
    )

    ctx = platform_admin["ctx"]
    established = timezone.now() - timedelta(days=30)
    versions = {}
    with in_tenant(ctx):
        product = catalog_services.create_product(
            ctx, code="pad", name="Pad", licensing_mode=LicensingMode.PER_SEAT
        )
        catalog_services.set_product_status(
            ctx, product_id=product.id, status=ProductStatus.AVAILABLE
        )
        catalog_services.create_feature(
            ctx,
            product_id=product.id,
            key="pad.core.enabled",
            name="Core",
            kind=FeatureKind.BOOLEAN,
            default_value=False,
        )
        for code, name, kwargs, amount in (
            ("pad_team", "Pad Team", {}, 99900),
            ("pad_free", "Pad Free", {"seats_source": "product_free"}, 0),
            ("pad_solo", "Pad Solo", {"included_seats": 1}, 19900),
        ):
            plan = catalog_services.create_plan(
                ctx, product_id=product.id, code=code, name=name
            )
            catalog_services.set_plan_status(
                ctx, plan_id=plan.id, status=CatalogStatus.AVAILABLE
            )
            version = catalog_services.draft_plan_version(
                ctx,
                plan_id=plan.id,
                features={"pad.core.enabled": True},
                effective_from=established,
                **kwargs,
            )
            catalog_services.publish_plan_version(ctx, plan_version_id=version.id)
            pricing_services.publish_price(
                ctx,
                price_book_id=catalog["price_book"].id,
                plan_version_id=version.id,
                interval=BillingInterval.MONTHLY,
                amount_minor=amount,
                valid_from=established,
            )
            versions[code] = version
            catalog["versions"][code] = version
    catalog["products"]["pad"] = product
    register_product(
        "pad",
        origin=ORIGIN,
        manifest=manifest_for(
            "pad",
            origin=ORIGIN,
            manifest_version="2026-11-15",
            sign_in_mode="sso_only",
            backchannel_logout_uri=f"{ORIGIN}/auth/backchannel-logout",
        ),
    )
    return {"product": product, "versions": versions}


def set_product(platform_admin, in_tenant, pad, **changes):
    """Change Pad's seat configuration as the Super Admin does."""
    from workeasy360.commercial.catalog import services as catalog_services

    ctx = platform_admin["ctx"]
    with in_tenant(ctx):
        catalog_services.update_product(
            ctx, product_id=pad["product"].id, changes=changes
        )


def reconcile(organization_id) -> None:
    from workeasy360.commercial.provisioning.services import reconcile as run

    run(organization_id)


def post(client, path, body=None):
    return client.post(
        path,
        json.dumps(body or {}),
        content_type="application/json",
        HTTP_IDEMPOTENCY_KEY=uuid.uuid4().hex,
    )


def member_client(shop, login, role: str = "member"):
    added = shop["add"](role)
    return added, login(added["user"])
