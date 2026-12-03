"""Publishing and the Store agree (2026-12-02, HRMS).

HRMS was added with an application URL, so automatic sign-in setup (ADR-074)
prepared a *draft* integration. The publish checklist read that draft as
"nothing to verify yet" and published it; the Store, by the owner's sell gate
(30 Nov), sells only products customers can open, so it showed HRMS "Coming
soon" with no plan, no trial and no logo. Super Admin said "Published".

Now:

- publishing asks the Store's question, so a product that publishes is on sale
  at once, and one that is not ready is refused with the exact requirement;
- the Product Manager says when a published product is waiting for sign-in;
- a product the Store shows - on sale or announced "Coming soon" - shows its
  uploaded logo and images.

These tests run with the real sell gate (``sign_in_gate``).
"""

# ruff: noqa: F811 - the sign-in setup fixtures are imported, then requested by name
from __future__ import annotations

import pytest
from django.core.cache import cache

from tests.product_manager.conftest import API, png, post, upload
from tests.product_manager.test_sign_in_setup import (  # noqa: F401 - fixtures
    _add,
    _check,
    _integration,
    admin,
    dns,
    product,
)

pytestmark = [pytest.mark.django_db, pytest.mark.sign_in_gate]

CODE = "orchard_planner"
STORE = "/api/v1/public/store"
CONSOLE = "/api/v1/admin/products/console"


def _active_plan(product_id):
    from workeasy360.commercial.catalog.models import Plan
    from workeasy360.contracts.enums import CatalogStatus

    Plan.objects.get_or_create(
        product_id=product_id,
        code="orchard_standard",
        defaults={"name": "Standard", "status": CatalogStatus.AVAILABLE.value},
    )


def _prepared(client) -> dict:
    """A product added the automatic way, with everything else publishing
    needs: a logo and an active plan. Its sign-in is a prepared draft."""
    created = _add(client)
    assert upload(client, created["id"], png(256, 256)).status_code == 201
    _active_plan(created["id"])
    return created


def _card(client, code=CODE) -> dict | None:
    cache.clear()
    response = client.get(STORE)
    assert response.status_code == 200, response.content
    return next((p for p in response.json()["products"] if p["code"] == code), None)


def _console_row(client, code=CODE) -> dict:
    response = client.get(CONSOLE)
    assert response.status_code == 200, response.content
    return next(p for p in response.json()["products"] if p["code"] == code)


def test_a_product_whose_sign_in_is_not_connected_is_refused_with_the_reason(
    admin,
    product,
    client,
):
    """The HRMS case: before, this published and every Store showed it
    "Coming soon". Now nothing changes and Super Admin is told why."""
    from workeasy360.commercial.catalog.models import Product

    staff, _user = admin
    created = _prepared(staff)
    assert _integration().status == "draft"

    refused = post(staff, f"{API}/{created['id']}/publish")
    assert refused.status_code == 400, refused.content
    assert refused.json()["missing"] == ["WorkEasy360 sign-in connected"]
    row = Product.objects.get(id=created["id"])
    assert (row.status, row.listing) == ("draft", "hidden")

    checklist = {
        c["label"]: c
        for c in staff.get(f"{API}/{created['id']}").json()["product"]["readiness"]
    }
    item = checklist["WorkEasy360 sign-in connected"]
    assert item["ok"] is False and "Integration tab" in item["detail"]
    assert _card(client) is None


def test_once_sign_in_is_connected_publishing_puts_it_on_sale_at_once(
    admin,
    product,
    dns,
    client,
):
    """Owner, 2026-12-02 (Booking): no completed sign-in is needed first - none
    can happen before the first sale. Automatic setup's checks are the proof."""
    from workeasy360.platform.ecosystem import selectors as ecosystem_selectors

    staff, _user = admin
    created = _prepared(staff)
    product.client_id = _integration().client_id
    dns.publish_for(CODE)
    assert _check(staff)["state"] == "active"
    assert ecosystem_selectors.sign_in_proven(CODE) is False  # nobody signed in yet

    published = post(staff, f"{API}/{created['id']}/publish")
    assert published.status_code == 200, published.content

    card = _card(client)
    assert card is not None and card["status"] == "available"
    assert card["logo_url"], card
    assert client.get(card["logo_url"]).status_code == 200
    assert _console_row(staff)["sign_in_ready"] is True


def test_a_published_product_that_loses_its_sign_in_says_so_in_super_admin(
    admin,
    product,
    dns,
    client,
):
    """An integration suspended for good or sent back to draft after
    publishing: the Store stops selling it at once (the sell gate), and the
    Product Manager no longer calls it simply "Published"."""
    from workeasy360.platform.ecosystem.models import ProductIntegration

    staff, _user = admin
    created = _prepared(staff)
    product.client_id = _integration().client_id
    dns.publish_for(CODE)
    assert _check(staff)["state"] == "active"
    assert post(staff, f"{API}/{created['id']}/publish").status_code == 200

    ProductIntegration.objects.filter(product_code=CODE).update(status="draft")
    row = _console_row(staff)
    assert (row["status"], row["listing"], row["sign_in_ready"]) == (
        "available",
        "listed",
        False,
    )
    card = _card(client)
    assert card["status"] == "coming_soon"
    # Still announced, so its own logo shows - not a category icon.
    assert card["logo_url"] and client.get(card["logo_url"]).status_code == 200


def test_an_announced_coming_soon_product_shows_its_logo_and_a_hidden_one_does_not(
    admin,
    product,
    client,
):
    from workeasy360.commercial.catalog.models import Product

    staff, _user = admin
    created = _prepared(staff)
    logo = next(
        m
        for m in staff.get(f"{API}/{created['id']}").json()["product"]["media"]
        if m["kind"] == "logo"
    )
    public_logo = f"/api/v1/public/products/orchard-planner/media/{logo['id']}"

    # A hidden draft: nothing public, whatever id is asked for.
    assert _card(client) is None
    assert client.get(public_logo).status_code == 404

    Product.objects.filter(id=created["id"]).update(listing="coming_soon")
    card = _card(client)
    assert card["status"] == "coming_soon"
    assert card["logo_url"] == public_logo
    assert client.get(public_logo).status_code == 200
    page = client.get("/api/v1/public/store/products/orchard-planner")
    assert page.status_code == 200, page.content
    shown = page.json()["product"]
    assert shown["status"] == "coming_soon"
    assert shown["logo"]["url"] == public_logo
    assert page.json()["plans"] == []  # announced, not sold
