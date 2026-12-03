"""The Store footer's company details are the Super Admin's to fill in (2026-12-03).

Registered name, CIN, GSTIN, address, support phone and social links live on
the platform settings row, are edited under Settings like every other setting
(permissioned, versioned, audited) and reach the public site endpoint as
``company``. Blank hides a line; nothing is invented.
"""

from __future__ import annotations

import pytest
from django.test import Client

pytestmark = pytest.mark.django_db

SETTINGS = "/api/v1/admin/settings"
PUBLIC = "/api/v1/public/site"
VIEW = "platform.staff_settings.view"
MANAGE = "platform.staff_settings.manage"

CIN = "U72900KA2020PTC123456"
GSTIN = "29ABCDE1234F1Z5"
BLANK = {
    "legal_name": "",
    "cin": "",
    "gstin": "",
    "address": "",
    "support_phone": "",
    "social_links": {},
}


def _settings(client) -> dict:
    response = client.get(SETTINGS)
    assert response.status_code == 200, response.content
    return response.json()


def _save(client, **changes):
    """What an older settings page sends (no footer fields), plus ``changes``."""
    current = _settings(client)
    payload = {
        key: current[key]
        for key in (
            "signup_enabled",
            "support_email",
            "sales_email",
            "public_catalog_currency",
            "company_name",
            "company_legal_name",
            "company_address",
            "company_tax_id",
            "version",
        )
    }
    return client.put(SETTINGS, {**payload, **changes}, content_type="application/json")


def _public() -> dict:
    response = Client().get(PUBLIC)
    assert response.status_code == 200, response.content
    return response.json()


def _audits() -> list:
    from workeasy360.contracts.values.control_plane import PLATFORM_ORGANIZATION_ID
    from workeasy360.platform.audit.models import AuditEvent
    from workeasy360.platform.tenancy.db import organization_db_scope
    from workeasy360.platform.tenancy.unscoped import unscoped_access

    with (
        unscoped_access(reason="Test reads settings audit entries", module="tests"),
        organization_db_scope(PLATFORM_ORGANIZATION_ID),
    ):
        return list(
            AuditEvent.unscoped.filter(
                organization_id=PLATFORM_ORGANIZATION_ID,
                action="platform.settings_updated",
            ).order_by("occurred_at")
        )


def test_blank_by_default_and_the_public_payload_says_so(staff_login):
    public = _public()
    assert public["company"] == BLANK
    # The rest of the public payload is what it was.
    assert {"signup_enabled", "support_email", "sales_email", "catalog_currency"} <= set(
        public
    )

    viewer, _ = staff_login(VIEW)
    shown = _settings(viewer)
    assert shown["company_cin"] == ""
    assert shown["company_gstin"] == ""
    assert shown["support_phone"] == ""
    assert shown["social_links"] == {}
    assert shown["social_link_keys"] == [
        "linkedin",
        "x",
        "facebook",
        "instagram",
        "youtube",
    ]
    # Viewing is not changing.
    assert _save(viewer, company_cin=CIN).status_code == 403


def test_saved_values_reach_the_footer_and_an_omitted_field_keeps_its_value(
    staff_login,
):
    admin, _ = staff_login(VIEW, MANAGE)
    saved = _save(
        admin,
        company_legal_name="  WorkEasy360   Technologies Pvt Ltd ",
        company_cin=" u72900ka2020ptc123456 ",
        company_gstin="29abcde1234f1z5",
        company_address="  12, MG Road \n\n  Bengaluru   560001 \r\n Karnataka ",
        support_phone=" +91 (80) 4000-1234 ",
        social_links={
            "linkedin": " https://www.linkedin.com/company/workeasy360 ",
            "youtube": "https://www.youtube.com/@workeasy360",
            "x": "",
        },
    )
    assert saved.status_code == 200, saved.content
    body = saved.json()
    assert body["company_cin"] == CIN
    assert body["company_gstin"] == GSTIN
    assert body["support_phone"] == "+91 (80) 4000-1234"
    assert body["company_address"] == "12, MG Road\nBengaluru 560001\nKarnataka"

    assert _public()["company"] == {
        "legal_name": "WorkEasy360 Technologies Pvt Ltd",
        "cin": CIN,
        "gstin": GSTIN,
        "address": "12, MG Road\nBengaluru 560001\nKarnataka",
        "support_phone": "+91 (80) 4000-1234",
        "social_links": {
            "linkedin": "https://www.linkedin.com/company/workeasy360",
            "youtube": "https://www.youtube.com/@workeasy360",
        },
    }

    # An older settings page that does not send the new fields keeps them.
    kept = _save(admin, support_email="help@example.com")
    assert kept.status_code == 200, kept.content
    after = kept.json()
    assert after["company_cin"] == CIN
    assert after["company_gstin"] == GSTIN
    assert after["support_phone"] == "+91 (80) 4000-1234"
    assert set(after["social_links"]) == {"linkedin", "youtube"}
    assert _public()["company"]["cin"] == CIN

    # Clearing them hides them again.
    cleared = _save(
        admin, company_cin="", company_gstin="", support_phone="", social_links={}
    )
    assert cleared.status_code == 200, cleared.content
    company = _public()["company"]
    assert company["cin"] == company["gstin"] == company["support_phone"] == ""
    assert company["social_links"] == {}


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("company_cin", "U72900KA2020PTC12345"),  # 20 characters
        ("company_cin", "X72900KA2020PTC123456"),  # neither listed nor unlisted
        ("company_cin", "U72900KA2020PTC1234567"),  # 22 characters
        ("company_cin", 123),
        ("company_gstin", "29ABCDE1234F1Y5"),  # no "Z" in the 14th place
        ("company_gstin", "29ABCDE1234F1Z"),  # 14 characters
        ("company_gstin", "GSTIN123"),
        ("support_phone", "call us"),
        ("support_phone", "+91 80 4000 1234; DROP"),
        ("support_phone", "1" * 33),
        ("support_phone", "+-()"),
        ("social_links", {"linkedin": "http://www.linkedin.com/company/x"}),
        ("social_links", {"x": "javascript:alert(1)"}),
        ("social_links", {"facebook": "JavaScript://%0aalert(1)"}),
        ("social_links", {"instagram": "data:text/html,hi"}),
        ("social_links", {"youtube": "https://"}),
        ("social_links", {"youtube": "https://www.youtube.com/" + "a" * 300}),
        ("social_links", {"youtube": "https://www.you tube.com/x"}),
        ("social_links", {"tiktok": "https://www.tiktok.com/@x"}),
        ("social_links", {"linkedin": 5}),
        ("social_links", ["https://www.linkedin.com/company/x"]),
        ("social_links", "https://www.linkedin.com/company/x"),
    ],
)
def test_wrong_shapes_are_refused_and_nothing_is_saved(staff_login, field, value):
    admin, _ = staff_login(VIEW, MANAGE)
    refused = _save(admin, **{field: value})
    assert refused.status_code == 400, (field, value, refused.content)
    assert refused.json()["field"] == field
    assert _settings(admin)["version"] == 0
    assert _public()["company"] == BLANK


def test_a_change_is_audited_with_the_values_before_and_after(staff_login):
    admin, _ = staff_login(VIEW, MANAGE)
    assert _save(admin, company_gstin=GSTIN).status_code == 200
    links = {"linkedin": "https://www.linkedin.com/company/workeasy360"}
    assert (
        _save(admin, support_phone="+91 80 4000 1234", social_links=links).status_code
        == 200
    )
    events = _audits()
    assert len(events) == 2
    first, second = (event.changes for event in events)
    assert first["before"] == {"company_gstin": ""}
    assert first["after"] == {"company_gstin": GSTIN}
    assert second["before"] == {"support_phone": "", "social_links": {}}
    assert second["after"] == {"support_phone": "+91 80 4000 1234", "social_links": links}
    assert _settings(admin)["version"] == 2


def test_a_stale_version_is_refused(staff_login):
    admin, _ = staff_login(VIEW, MANAGE)
    assert _save(admin, company_cin=CIN).status_code == 200
    stale = admin.put(
        SETTINGS,
        {"signup_enabled": True, "company_cin": "", "version": 0},
        content_type="application/json",
    )
    assert stale.status_code == 409
    assert _public()["company"]["cin"] == CIN
