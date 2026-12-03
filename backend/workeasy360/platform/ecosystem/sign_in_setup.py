"""The automatic sign-in setup's record (ADR-074): every read and write of
``ProductSignInSetup``, and the credential facts its checks compare with.

The checks themselves live in ``commercial.controlplane.sso_setup`` - they need
the network, which this module never touches (the ecosystem module makes no
outbound call). This module owns the table, as ``domains`` owns
``ProductDomain``: callers get plain values and hand plain values back.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from django.db import transaction
from django.utils import timezone

from workeasy360.platform.ecosystem.models import (
    IntegrationCredential,
    ProductIntegration,
    ProductSignInSetup,
)


@dataclass
class SetupRecord:
    """One setup, as the checks read and update it."""

    pk: Any
    product_code: str
    state: str
    checks: list[dict[str, str]]
    application_url: str
    integration_id: Any
    created_integration: bool
    requested_by_id: Any
    key_absences: dict[str, int]
    attempts: int


def _record(row: ProductSignInSetup) -> SetupRecord:
    return SetupRecord(
        pk=row.pk,
        product_code=row.product_code,
        state=row.state,
        checks=list(row.checks or []),
        application_url=row.application_url,
        integration_id=row.integration_id,
        created_integration=row.created_integration,
        requested_by_id=row.requested_by_id,
        key_absences=dict(row.key_absences or {}),
        attempts=row.attempts,
    )


def ensure(product_code: str, *, requested_by_id: Any = None) -> SetupRecord:
    """The product's one setup row (created when absent), locked for the
    caller's transaction. ``requested_by_id`` - when given - becomes the
    staff identity the checks act for."""
    with transaction.atomic():
        row, _created = ProductSignInSetup.objects.select_for_update().get_or_create(
            product_code=str(product_code)
        )
        if requested_by_id is not None and row.requested_by_id != requested_by_id:
            row.requested_by_id = requested_by_id
            row.save(update_fields=["requested_by_id", "updated_at"])
        return _record(row)


def prepared(
    product_code: str,
    *,
    requested_by_id: Any,
    application_url: str,
    integration: ProductIntegration | None,
    created_integration: bool,
    pending_checks: list[dict[str, str]] | None,
) -> None:
    """Record what ``prepare`` did, and make the product due for a check now."""
    with transaction.atomic():
        row, _created = ProductSignInSetup.objects.select_for_update().get_or_create(
            product_code=str(product_code)
        )
        row.requested_by_id = requested_by_id
        row.application_url = application_url
        if integration is not None:
            row.integration = integration
        if created_integration:
            row.created_integration = True
        row.next_check_at = timezone.now()
        if integration is None and pending_checks is not None:
            row.state = "pending_configuration"
            row.checks = pending_checks
        row.save()


def record_result(
    pk: Any,
    *,
    state: str,
    checks: list[dict[str, str]],
    application_url: str,
    integration: ProductIntegration | None,
    created_integration: bool,
    key_absences: dict[str, int],
    connector: dict[str, str],
    activated: bool,
    next_check_at: datetime,
) -> SetupRecord:
    """Store one check's result under a row lock; return the stored record."""
    now = timezone.now()
    with transaction.atomic():
        row = ProductSignInSetup.objects.select_for_update().get(pk=pk)
        if integration is not None:
            row.integration = integration
        if created_integration:
            row.created_integration = True
        row.application_url = application_url
        row.key_absences = key_absences
        row.state = state
        row.checks = checks
        if connector:
            row.connector_name = connector.get("name", "")[:64]
            row.connector_version = connector.get("version", "")[:32]
        row.attempts = 0 if state == "active" else row.attempts + 1
        row.last_checked_at = now
        row.next_check_at = next_check_at
        if activated:
            row.activated_at = now
        row.save()
        return _record(row)


def due(*, limit: int) -> list[str]:
    """Product codes whose next check is due, oldest first."""
    return list(
        ProductSignInSetup.objects.filter(next_check_at__lte=timezone.now())
        .order_by("next_check_at")
        .values_list("product_code", flat=True)[:limit]
    )


def view(product_code: str) -> dict[str, Any] | None:
    """The stored setup as plain values, or ``None`` when there is none."""
    row = (
        ProductSignInSetup.objects.select_related("integration")
        .filter(product_code=str(product_code))
        .first()
    )
    if row is None:
        return None
    return {
        "state": row.state,
        "checks": list(row.checks or []),
        "application_url": row.application_url,
        "client_id": row.integration.client_id if row.integration else "",
        "integration_status": row.integration.status if row.integration else "",
        "connector_name": row.connector_name,
        "connector_version": row.connector_version,
        "attempts": row.attempts,
        "last_checked_at": row.last_checked_at,
        "next_check_at": row.next_check_at,
        "activated_at": row.activated_at,
    }


@dataclass(frozen=True)
class KeyFact:
    credential_id: str
    public_key_pem: str
    usable: bool
    label: str


def public_keys(integration: ProductIntegration) -> dict[str, KeyFact]:
    """This integration's public-key credentials by key id."""
    return {
        c.credential_id: KeyFact(
            credential_id=c.credential_id,
            public_key_pem=c.public_key_pem,
            usable=c.is_usable,
            label=c.label,
        )
        for c in IntegrationCredential.objects.filter(
            integration=integration, kind="public_key"
        )
    }


def awaiting_activation(product_code: str) -> bool:
    """True while the product's integration is a draft that automatic setup
    prepared and has not activated yet (the publish checklist's sign-in gate
    does not apply to it until then: ``selectors.sign_in_proven``)."""
    return ProductSignInSetup.objects.filter(
        product_code=str(product_code),
        created_integration=True,
        integration__status="draft",
    ).exists()


# --- one connection status for every screen and the publish gate ----------------

#: The five states Super Admin sees (2026-12-03 brief), derived on the server
#: from the stored setup and the integration's own status - never computed by a
#: browser. ``connected`` is exactly the Store's sell gate
#: (``catalog.sign_in_ready_codes``: the integration is ``active`` or
#: ``suspended``), so a product shown Connected always publishes and one that
#: is not never does.
CONNECTION_LABELS: dict[str, str] = {
    "not_connected": "Not Connected",
    "configuration_required": "Configuration Required",
    "verification_in_progress": "Verification in Progress",
    "connected": "Connected",
    "verification_failed": "Verification Failed",
}

#: How to resolve each check that did not pass, by the check's key
#: (``commercial.controlplane.sso_setup``). Product-independent: every product
#: connects through the same compatibility document.
FIXES: dict[str, str] = {
    "application_url": (
        "Add the product's https:// address as its Application URL on the "
        "Integration tab. WorkEasy360 prepares the product's sign-in client from it."
    ),
    "actor": (
        "Choose Run verification as a staff member who may manage integrations; "
        "the checks then act for you."
    ),
    "document": (
        "Add the compatibility document to the product (Integration kit on this "
        "tab: Django uses workeasy360-sso 0.4.0+ with *well_known(); Node/Next.js, "
        "Spring and other stacks get a ready file), deploy it, then choose Run "
        "verification."
    ),
    "identity": (
        "Configure the product with the Product code, Client ID and Authentication "
        "server shown on this tab (WORKEASY360_PRODUCT_CODE, WORKEASY360_CLIENT_ID, "
        "WORKEASY360_ISSUER) and private_key_jwt client authentication, restart it, "
        "then choose Run verification."
    ),
    "addresses": (
        "Every launch, callback and sign-out address the product lists must be an "
        "https:// address on the Application URL's host. Correct "
        "WORKEASY360_REDIRECT_URI / WORKEASY360_POST_LOGOUT_REDIRECT_URI in the "
        "product (or the Application URL here), then choose Run verification."
    ),
    "keys": (
        "Publish the public half of the product's RS256 or ES256 signing key with "
        "its kid (WORKEASY360_KEY_ID). Never publish a private key: if one was "
        "published, generate a new key pair now and publish only its public half."
    ),
    "proof": (
        "The product must sign the challenge with the private key whose public "
        "half it publishes (same kid; audience <authentication server>/sso-setup; "
        "valid for at most 300 seconds). Check WORKEASY360_KEY_ID, the private key "
        "file and the server clock, then choose Run verification."
    ),
    "domain": (
        "Publish the DNS TXT record shown, wait for it to be visible, then choose "
        "Run verification. A platform operator can attest a domain WorkEasy360 "
        "itself hosts instead."
    ),
    "registration": (
        "The registry refused the product's addresses for the reason shown - "
        "usually a hostname whose ownership is not proven yet. Prove the domain, "
        "then choose Run verification."
    ),
    "credentials": (
        "The product's public key could not be registered for the reason shown. "
        "Correct the published key, then choose Run verification."
    ),
    "activation": (
        "Staff suspended or retired this sign-in: resume it under Launch, sign-in "
        "and credentials. Automatic checks never resume it."
    ),
}

#: A check that has not run yet is not a problem to resolve.
_NOT_A_PROBLEM = {"client"}


def connection(product_code: str) -> dict[str, Any]:
    """The product's WorkEasy360 sign-in connection, as every screen shows it:
    ``{status, label, connected, suspended, problems}``. ``problems`` lists each
    check that did not pass with its exact reason (``detail``) and how to
    resolve it (``fix``), first problem first."""
    integration = (
        ProductIntegration.objects.filter(product_code=str(product_code))
        .values("status", "manifest")
        .first()
    )
    setup = (
        ProductSignInSetup.objects.filter(product_code=str(product_code))
        .values("state", "checks", "application_url", "last_checked_at")
        .first()
    )
    status_of_integration = integration["status"] if integration else ""
    local_only = bool(
        integration
        and (integration["manifest"] or {}).get("sign_in_mode") == "local_only"
    )
    checks = list(setup["checks"] or []) if setup else []
    problems = [
        {
            "key": str(c.get("key", "")),
            "label": str(c.get("label", "")),
            "status": str(c.get("status", "")),
            "detail": str(c.get("detail", "")),
            "fix": FIXES.get(str(c.get("key", "")), ""),
        }
        for c in checks
        if c.get("status") != "passed" and c.get("key") not in _NOT_A_PROBLEM
    ]

    if status_of_integration in ("active", "suspended"):
        status = "connected"
        if status_of_integration == "suspended":
            problems = [
                *[p for p in problems if p["key"] != "activation"],
                {
                    "key": "activation",
                    "label": "Sign-in active",
                    "status": "pending",
                    "detail": "Suspended by staff: customers cannot open the product.",
                    "fix": FIXES["activation"],
                },
            ]
        # Otherwise a later check that did not pass never switches a live product
        # off (ADR-074): it is listed as a warning, not counted against it.
    elif integration is None and (setup is None or not setup["application_url"]):
        status = "not_connected"
        if not problems:
            problems = [
                {
                    "key": "application_url",
                    "label": "Application URL",
                    "status": "pending",
                    "detail": "No sign-in client is prepared for this product yet.",
                    "fix": FIXES["application_url"],
                }
            ]
    elif setup is None:
        # Registered by hand (before ADR-074, or through the registry form) and
        # not activated: automatic checks start at the first Run verification.
        status = "configuration_required"
        problems = [
            {
                "key": "activation",
                "label": "Sign-in active",
                "status": "pending",
                "detail": (
                    "The sign-in client is registered ("
                    + (status_of_integration or "draft")
                    + ") but has not been verified."
                ),
                "fix": "Choose Connect WorkEasy360 Sign-in to run every check now.",
            }
        ]
    elif setup["last_checked_at"] is None:
        status = "verification_in_progress"
    elif setup["state"] == "failed":
        status = "verification_failed"
    elif setup["state"] == "verification_required":
        status = "verification_in_progress"
    else:
        status = "configuration_required"
    return {
        "status": status,
        "label": CONNECTION_LABELS[status],
        "connected": status == "connected",
        "suspended": status_of_integration == "suspended",
        "local_only": local_only,
        "problems": problems,
    }


def connection_summary(product_code: str) -> str:
    """Short text for a refusal: the status, the first problem's reason (its
    first sentence only - the Integration tab shows the rest) and how to resolve
    it, each said once. Empty when the product is connected."""
    found = connection(product_code)
    if found["connected"]:
        return ""
    text = f"Status: {found['label']}."
    first = found["problems"][0] if found["problems"] else None
    if first:
        reason = _first_sentence(first["detail"])
        if reason:
            text += f" {reason}"
    if first and first["fix"]:
        # Read outside the tab (the publish refusal): name the tab.
        fix = first["fix"].replace("on this tab", "on the Integration tab")
        text += f" To resolve: {fix}"
    else:
        text += " Details: the product's Integration tab."
    return text


def _first_sentence(detail: str) -> str:
    """``Pending integration: <url> answered HTTP 404. Install ...`` -> ``<url>
    answered HTTP 404.``: the fact without advice (checks stored before
    2026-12-03 carried their own advice, which the fix now gives)."""
    text = detail.strip().removeprefix("Pending integration:").strip()
    head = re.split(r"(?<=[.!?])\s", text, maxsplit=1)[0] if text else ""
    return head if not head or head.endswith((".", "!", "?")) else head + "."
