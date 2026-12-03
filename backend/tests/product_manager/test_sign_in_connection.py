"""One sign-in connection status for every product (2026-12-03 brief).

Super Admin published AI Website Builder and was told only "Missing: WorkEasy360
sign-in connected ... finish Sign-in setup". The publish gate was right - the
product did not serve its compatibility document - but nothing said so. Now:

- the server computes one connection status (Not Connected, Configuration
  Required, Verification in Progress, Connected, Verification Failed) from the
  same facts as the publish gate, and Connected is exactly "may be published";
- every problem carries its exact reason and how to resolve it, on the
  Integration tab, in the publish checklist and in the publish refusal;
- a failed verification is retried by the same endpoint and, once the product
  is fixed, connects and publishes with no manual approval;
- the integration kit gives every stack the compatibility document, and the
  Django kit pins the connector release that serves it.

Product-independent: the product here is a made-up one, as any future one is.
These tests run with the real sell gate (``sign_in_gate``).
"""

# ruff: noqa: F811 - the sign-in setup fixtures are imported, then requested by name
from __future__ import annotations

import pytest
from django.core.cache import cache

from tests.product_manager.conftest import API, png, post, upload
from tests.product_manager.test_sign_in_setup import (  # noqa: F401 - fixtures
    SETUP,
    _add,
    _check,
    _integration,
    _wrong_key,
    admin,
    dns,
    product,
)

pytestmark = [pytest.mark.django_db, pytest.mark.sign_in_gate]

CODE = "orchard_planner"
STORE = "/api/v1/public/store"


def _setup(client) -> dict:
    response = client.get(SETUP.format(code=CODE))
    assert response.status_code == 200, response.content
    return response.json()


def _publishable(client, **overrides) -> dict:
    """A product added the automatic way with a logo and an active plan: only
    its sign-in can stand between it and the Store."""
    from workeasy360.commercial.catalog.models import Plan
    from workeasy360.contracts.enums import CatalogStatus

    created = _add(client, **overrides)
    assert upload(client, created["id"], png(256, 256)).status_code == 201
    Plan.objects.get_or_create(
        product_id=created["id"],
        code="orchard_standard",
        defaults={"name": "Standard", "status": CatalogStatus.AVAILABLE.value},
    )
    return created


def _on_store(client) -> bool:
    cache.clear()
    response = client.get(STORE)
    assert response.status_code == 200, response.content
    return any(p["code"] == CODE for p in response.json()["products"])


def test_a_product_with_no_url_is_not_connected_and_says_what_to_add(admin, product):
    staff, _user = admin
    created = _publishable(staff, application_url="")
    shown = _setup(staff)
    assert shown["connection"]["status"] == "not_connected"
    assert shown["connection"]["label"] == "Not Connected"
    assert shown["connection"]["problems"][0]["key"] == "application_url"
    assert "Application URL" in shown["connection"]["problems"][0]["fix"]

    refused = post(staff, f"{API}/{created['id']}/publish")
    assert refused.status_code == 400
    message = str(refused.json())
    assert "Status: Not Connected." in message
    assert "To resolve:" in message


def test_a_product_just_added_is_verification_in_progress_until_checked(admin, product):
    staff, _user = admin
    _add(staff)
    shown = _setup(staff)
    assert shown["connection"]["status"] == "verification_in_progress"
    assert shown["client_id"] == _integration().client_id
    assert shown["product_url"] == "https://orchard.workeasy360.com"
    assert shown["callback_urls"] == [
        {
            "url": "https://orchard.workeasy360.com/auth/workeasy360/callback/",
            "placeholder": True,
        }
    ]
    from workeasy360.commercial.controlplane.integration_kit import recommended_issuer

    assert shown["auth_server"] == recommended_issuer()
    assert shown["connector_status"] == "not_detected"
    assert shown["last_verified_at"] is None


def test_a_product_without_its_document_is_refused_with_the_exact_reason_and_fix(
    admin, product, client
):
    """The AI Website Builder case: the app answers 404 at
    /.well-known/workeasy360-sso. Publishing says exactly that and how to fix
    it, for any stack - not only "finish Sign-in setup"."""
    staff, _user = admin
    created = _publishable(staff)
    product.outcome = "missing"
    checked = _check(staff)
    connection = checked["connection"]
    assert connection["status"] == "configuration_required"
    first = connection["problems"][0]
    assert first["key"] == "document"
    assert "answered HTTP 404" in first["detail"]
    assert "Integration kit" in first["fix"] and "*well_known()" in first["fix"]

    refused = post(staff, f"{API}/{created['id']}/publish")
    assert refused.status_code == 400, refused.content
    body = refused.json()
    assert body["missing"] == ["WorkEasy360 sign-in connected"]
    text = str(body)
    assert "Status: Configuration Required." in text
    assert "answered HTTP 404." in text
    assert "To resolve:" in text
    # Each thing is said once (2026-12-03 screenshot: the advice appeared three
    # times): no advice in the reason, no general rule after the product's own.
    assert text.count("*well_known()") == 1
    assert "Customers open every product" not in text
    assert "Pending integration" not in text
    # The checklist the Product Manager shows says the same.
    item = next(
        c
        for c in staff.get(f"{API}/{created['id']}").json()["product"]["readiness"]
        if c["key"] == "sign_in_verified"
    )
    assert item["ok"] is False and "answered HTTP 404" in item["detail"]
    assert not _on_store(client)


def test_failed_verification_then_a_retry_connects_and_publishes_with_no_approval(
    admin, product, dns, client
):
    staff, _user = admin
    created = _publishable(staff)
    product.client_id = _integration().client_id
    _wrong_key(product)
    failed = _check(staff)
    assert failed["connection"]["status"] == "verification_failed"
    assert failed["connection"]["label"] == "Verification Failed"
    problem = next(p for p in failed["connection"]["problems"] if p["status"] == "failed")
    assert problem["detail"] and problem["fix"]
    assert _integration().status == "draft"  # nothing activated
    assert post(staff, f"{API}/{created['id']}/publish").status_code == 400

    # The product is fixed and the domain proven: Retry is the same check.
    product.keys.clear()
    product.overrides.clear()
    product.add_key("orchard-key-1")
    product.signing_kid = "orchard-key-1"
    dns.publish_for(CODE)
    retried = _check(staff)
    assert retried["connection"] == {
        "status": "connected",
        "label": "Connected",
        "connected": True,
        "suspended": False,
        "local_only": False,
        "problems": [],
    }, retried["checks"]
    assert retried["connector_status"] == "detected"
    assert retried["last_verified_at"]
    assert retried["callback_urls"][0]["placeholder"] is False

    published = post(staff, f"{API}/{created['id']}/publish")
    assert published.status_code == 200, published.content
    assert _on_store(client)
    # Unpublishing takes it off the Store again.
    assert post(staff, f"{API}/{created['id']}/unpublish").status_code == 200
    assert not _on_store(client)


def test_repeated_connects_never_register_a_second_client(admin, product, dns):
    from workeasy360.platform.ecosystem.models import ProductIntegration

    staff, _user = admin
    _add(staff)
    product.client_id = _integration().client_id
    dns.publish_for(CODE)
    for _ in range(3):
        assert _check(staff)["connection"]["status"] == "connected"
    assert ProductIntegration.objects.filter(product_code=CODE).count() == 1


def test_a_product_registered_by_hand_and_active_is_connected_not_disconnected(
    admin, product
):
    """An existing product whose sign-in was set up before automatic setup (no
    setup row) is Connected - and publishable - without anyone running a check."""
    from workeasy360.commercial.catalog import selectors as catalog_selectors
    from workeasy360.platform.ecosystem import sign_in_setup
    from workeasy360.platform.ecosystem.models import (
        ProductIntegration,
        ProductSignInSetup,
    )

    staff, _user = admin
    _add(staff)
    ProductSignInSetup.objects.filter(product_code=CODE).delete()
    ProductIntegration.objects.filter(product_code=CODE).update(status="active")
    found = sign_in_setup.connection(CODE)
    assert found["status"] == "connected" and found["problems"] == []
    assert catalog_selectors.sign_in_ready_codes({CODE}) == {CODE}
    assert sign_in_setup.connection_summary(CODE) == ""


def test_a_draft_registered_by_hand_asks_to_connect(admin, product):
    from workeasy360.platform.ecosystem import sign_in_setup
    from workeasy360.platform.ecosystem.models import ProductSignInSetup

    staff, _user = admin
    _add(staff)
    ProductSignInSetup.objects.filter(product_code=CODE).delete()
    found = sign_in_setup.connection(CODE)
    assert found["status"] == "configuration_required"
    assert "Connect WorkEasy360 Sign-in" in found["problems"][0]["fix"]


def test_a_suspended_sign_in_is_connected_and_says_it_is_suspended(admin, product, dns):
    from workeasy360.platform.ecosystem import sign_in_setup
    from workeasy360.platform.ecosystem.models import ProductIntegration

    staff, _user = admin
    _add(staff)
    product.client_id = _integration().client_id
    dns.publish_for(CODE)
    _check(staff)
    ProductIntegration.objects.filter(product_code=CODE).update(status="suspended")
    found = sign_in_setup.connection(CODE)
    assert found["status"] == "connected" and found["suspended"] is True
    assert found["problems"][-1]["key"] == "activation"


def test_the_setup_answer_never_holds_a_secret(admin, product, dns):
    staff, _user = admin
    _add(staff)
    product.client_id = _integration().client_id
    dns.publish_for(CODE)
    text = str(_check(staff)).lower()
    assert "private key-----" not in text
    assert "client_secret" not in text and '"d":' not in text


# --- the integration kit ----------------------------------------------------------------


KIT = "/api/v1/admin/products/{code}/integration/kit"


def _kit(client, framework: str) -> dict:
    response = client.get(KIT.format(code=CODE), {"framework": framework})
    assert response.status_code == 200, response.content
    return response.json()


def _file(kit: dict, starts: str) -> str:
    return next(f["content"] for f in kit["files"] if f["path"].startswith(starts))


def test_every_stack_gets_the_compatibility_document(admin, product):
    from workeasy360.commercial.controlplane import integration_kit

    staff, _user = admin
    _add(staff)
    client_id = _integration().client_id

    django = _kit(staff, "django")
    assert integration_kit.CONNECTOR_VERSION == "0.4.0"
    assert "*well_known()" in _file(django, "urls.py")

    node = _kit(staff, "node")
    module = _file(node, "src/workeasy360/compatibility.ts")
    assert "schema: COMPATIBILITY_SCHEMA" in module and "w360-sso-setup+jwt" in module
    assert "/sso-setup" in module and "orchard-planner-workeasy360" in module
    assert "/.well-known/workeasy360-sso" in _file(node, "app/api/workeasy360")
    assert "/.well-known/workeasy360-sso" in _file(
        node, "src/workeasy360/compatibility.route"
    )

    spring = _kit(staff, "spring")
    controller = _file(spring, "src/main/java/")
    assert '@GetMapping("/.well-known/workeasy360-sso")' in controller

    other = _kit(staff, "other")
    contract = _file(other, "COMPATIBILITY.md")
    assert f"client_id: {client_id}" in contract and f"product_code: {CODE}" in contract

    for kit in (django, node, spring, other):
        # A draft gets its key from the product's document: not "missing".
        assert "a public-key credential" not in kit["missing"]
        assert not any("completed sign-in" in step for step in kit["next"])
        assert any("Run verification" in step for step in kit["next"])
        everything = "\n".join(f["content"] for f in kit["files"])
        assert "PRIVATE KEY-----" not in everything


def test_the_kits_proof_contract_matches_what_the_platform_verifies():
    """The constants every kit file signs with are the ones the checks require."""
    from workeasy360.commercial.controlplane import integration_kit_compat, sso_setup

    facts = {
        "product_code": CODE,
        "client_id": "cid",
        "issuer": "https://auth.example.com",
    }
    for files in (
        integration_kit_compat.node_files(facts),
        integration_kit_compat.spring_files(facts),
    ):
        text = "\n".join(f["content"] for f in files)
        assert sso_setup.PROOF_TYPE in text
        assert sso_setup.SCHEMA in text
        assert sso_setup.WELL_KNOWN_PATH in text
    contract = integration_kit_compat.contract_text(facts)
    assert "https://auth.example.com/sso-setup" in contract
