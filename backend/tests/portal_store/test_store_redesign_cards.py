"""The Store redesign (2026-11-30): what a compact Store card needs from the
catalog - the Super Admin's "Best for Teams" flag (a collection beside Featured
and Popular) and the card's accent colour - set on the product, shown on its
public card, counted and filtered on the server; and the Store's search finding
a product by one of its key features. Presentation only: none of it decides who
may buy what, and the public card carries nothing about any visitor."""

from __future__ import annotations

import pytest
from django.test import Client

from tests.extension.conftest import staff_scope
from workeasy360.commercial.catalog import services as catalog_services
from workeasy360.commercial.catalog.models import Product
from workeasy360.contracts.errors import CatalogValidationError

pytestmark = pytest.mark.django_db

PUBLIC_STORE = "/api/v1/public/store"


@pytest.fixture
def public(shop):
    from django.core.cache import cache

    cache.clear()
    yield shop
    cache.clear()


def _public(query: str = "") -> dict:
    response = Client().get(f"{PUBLIC_STORE}?{query}")
    assert response.status_code == 200, response.content
    return response.json()


def _card(page, code):
    return next(p for p in page["products"] if p["code"] == code)


def _codes(page) -> list[str]:
    return sorted(p["code"] for p in page["products"])


def _collections(page) -> dict[str, int]:
    return {f["value"]: f["count"] for f in page["facets"]["collections"]}


def _set(django_capture_on_commit_callbacks, code: str, **changes):
    product = Product.objects.get(code=code)
    with (
        django_capture_on_commit_callbacks(execute=True),
        staff_scope("platform.staff_catalog.manage") as ctx,
    ):
        catalog_services.update_product(ctx, product_id=product.id, changes=changes)


def test_a_new_product_has_an_automatic_accent_and_is_not_for_teams(public):
    books = _card(_public(), "books")
    assert books["accent"] == ""
    assert "teams" not in books["badges"]
    assert _collections(_public())["teams"] == 0


def test_the_admins_accent_and_teams_flag_show_on_the_card_at_once(
    public, django_capture_on_commit_callbacks
):
    # Read once first, so the public catalog cache is warm: the change must
    # replace it, not wait for it to expire.
    assert _card(_public(), "crm")["accent"] == ""
    _set(django_capture_on_commit_callbacks, "crm", accent="purple", best_for_teams=True)

    page = _public()
    crm = _card(page, "crm")
    assert crm["accent"] == "purple"
    assert "teams" in crm["badges"]
    assert _collections(page)["teams"] == 1
    assert _codes(_public("collection=teams")) == ["crm"]

    # Back to automatic, and off the collection.
    _set(django_capture_on_commit_callbacks, "crm", accent="", best_for_teams=False)
    crm = _card(_public(), "crm")
    assert crm["accent"] == "" and "teams" not in crm["badges"]


def test_featured_and_popular_collections_are_the_admins_flags(
    public, django_capture_on_commit_callbacks
):
    _set(django_capture_on_commit_callbacks, "crm", featured=True)
    _set(django_capture_on_commit_callbacks, "books", popular=True)
    page = _public()
    assert _collections(page)["featured"] == 1
    assert _collections(page)["popular"] == 1
    assert _codes(_public("collection=featured")) == ["crm"]
    assert _codes(_public("collection=popular")) == ["books"]


def test_search_finds_a_product_by_a_key_feature(
    public, django_capture_on_commit_callbacks
):
    _set(
        django_capture_on_commit_callbacks,
        "books",
        highlights=["Automatic bank reconciliation", "GST invoices"],
    )
    assert _codes(_public("q=reconciliation")) == ["books"]
    assert _codes(_public("q=nothing-like-this")) == []


@pytest.mark.parametrize(
    ("changes", "field"),
    [
        ({"accent": "magenta"}, "accent"),
        ({"accent": "#ff00ff"}, "accent"),
        ({"accent": 3}, "accent"),
        ({"best_for_teams": "yes"}, "best_for_teams"),
    ],
)
def test_the_admin_cannot_store_an_accent_or_flag_outside_the_rules(
    public, changes, field
):
    product = Product.objects.get(code="crm")
    with (
        staff_scope("platform.staff_catalog.manage") as ctx,
        pytest.raises(CatalogValidationError) as exc,
    ):
        catalog_services.update_product(ctx, product_id=product.id, changes=changes)
    assert exc.value.context["field"] == field
    product.refresh_from_db()
    assert (product.accent, product.best_for_teams) == ("", False)


def test_staff_without_catalog_rights_cannot_set_the_accent(public):
    """Only catalog staff edit a product: anyone else is refused."""
    product = Product.objects.get(code="crm")
    from workeasy360.contracts.errors import PermissionDenied

    with (
        staff_scope("platform.staff_integration.manage") as ctx,
        pytest.raises(PermissionDenied),
    ):
        catalog_services.update_product(
            ctx, product_id=product.id, changes={"accent": "blue"}
        )
    product.refresh_from_db()
    assert product.accent == ""


def test_the_admin_product_record_carries_both_fields(
    public, django_capture_on_commit_callbacks
):
    from workeasy360.commercial.controlplane import products as console_products

    _set(django_capture_on_commit_callbacks, "crm", accent="teal", best_for_teams=True)
    assert {"accent", "best_for_teams"} <= set(console_products.PRODUCT_FIELDS)
