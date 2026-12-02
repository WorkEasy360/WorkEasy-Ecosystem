"""The screenshot limit is the Super Admin's to choose (2026-12-02).

It was fixed at 24 in code (ADR-080). Now it is a platform setting, "Screenshots
per product", from 1 to 100: the upload check, the Product Manager and the
Product Publisher all read it from the server. Lowering it keeps what a product
already has and refuses only new screenshots.
"""

from __future__ import annotations

import pytest

from tests.product_manager.conftest import API, body, png, post, upload

pytestmark = pytest.mark.django_db

SETTINGS = "/api/v1/admin/settings"


def _settings(client) -> dict:
    response = client.get(SETTINGS)
    assert response.status_code == 200, response.content
    return response.json()


def _save(client, **changes):
    current = _settings(client)
    payload = {
        "signup_enabled": current["signup_enabled"],
        "support_email": current["support_email"],
        "sales_email": current["sales_email"],
        "public_catalog_currency": current["public_catalog_currency"],
        "version": current["version"],
        **changes,
    }
    return client.put(SETTINGS, payload, content_type="application/json")


def _create(client) -> dict:
    response = post(client, API, body())
    assert response.status_code == 201, response.content
    return response.json()["product"]


def test_the_limit_is_a_setting_from_1_to_100_and_24_by_default(staff_login):
    viewer, _ = staff_login("platform.staff_settings.view")
    shown = _settings(viewer)
    assert shown["max_screenshots"] == 24
    assert shown["max_screenshots_range"] == [1, 100]
    assert _save(viewer, max_screenshots=30).status_code == 403

    admin, _ = staff_login("platform.staff_settings.manage")
    for wrong in (0, 101, -1, "30", 2.5, True, None):
        refused = _save(admin, max_screenshots=wrong)
        assert refused.status_code == 400, (wrong, refused.content)
        assert refused.json()["field"] == "max_screenshots"
    saved = _save(admin, max_screenshots=40)
    assert saved.status_code == 200, saved.content
    assert saved.json()["max_screenshots"] == 40

    # An older settings page that does not send it keeps the stored value.
    kept = _save(admin, support_email="help@example.com")
    assert kept.status_code == 200, kept.content
    assert kept.json()["max_screenshots"] == 40


def test_uploads_follow_the_setting_and_the_product_pages_are_told(staff_login, manager):
    admin, _ = staff_login("platform.staff_settings.manage")
    assert _save(admin, max_screenshots=2).status_code == 200

    product = _create(manager)
    for n in range(2):
        added = upload(manager, product["id"], png(640, 400), kind="screenshot")
        assert added.status_code == 201, (n, added.content)
    refused = upload(manager, product["id"], png(640, 400), kind="screenshot")
    assert refused.status_code == 400
    assert "at most 2 screenshots" in refused.json()["detail"]
    assert "Settings" in refused.json()["detail"]

    # The Product Manager's page and the Publisher (empty and editing) say so.
    assert manager.get(f"{API}/{product['id']}").json()["max_screenshots"] == 2
    assert manager.get(f"{API}/publisher").json()["max_screenshots"] == 2
    assert manager.get(f"{API}/{product['id']}/publisher").json()["max_screenshots"] == 2

    # Raising it lets more in; lowering it keeps what is there.
    assert _save(admin, max_screenshots=3).status_code == 200
    assert (
        upload(manager, product["id"], png(640, 400), kind="screenshot").status_code
        == 201
    )
    assert _save(admin, max_screenshots=1).status_code == 200
    shots = [
        m
        for m in manager.get(f"{API}/{product['id']}").json()["product"]["media"]
        if m["kind"] == "screenshot"
    ]
    assert len(shots) == 3
    assert (
        upload(manager, product["id"], png(640, 400), kind="screenshot").status_code
        == 400
    )
