"""Platform settings and the public site's configuration (Phase 9).

``public_site`` is what an anonymous visitor's browser may know: whether it can
sign up, where to write, the catalog's default currency and the company details
the Store footer shows (``company``, 2026-12-03). It is cached for a
short time because every public page asks for it and it changes a few times a
year; a change reaches visitors within ``CACHE_SECONDS``.

The Super Admin reads and changes the row through ``settings_view`` /
``update_settings``: ``platform.staff_settings.view`` / ``.manage`` (dangerous,
audited with the values before and after, optimistic version).
"""

from __future__ import annotations

import re
from typing import Any

from django.conf import settings
from django.core.cache import cache
from django.db import IntegrityError, transaction

from workeasy360.contracts.errors import SecurityPolicyValidationError
from workeasy360.contracts.values.money import CurrencyCode
from workeasy360.contracts.values.tenant import TenantContext
from workeasy360.platform.audit import services as audit
from workeasy360.platform.authz import services as authz
from workeasy360.platform.authz.control_plane import in_scope
from workeasy360.platform.observability.logging import get_logger

logger = get_logger(__name__)

VIEW = "platform.staff_settings.view"
MANAGE = "platform.staff_settings.manage"

#: v2 (2026-12-03): the payload gained ``company``; a new key so a cached v1
#: answer is never served without it.
CACHE_KEY = "w360:site:settings:v2"
CACHE_SECONDS = 30


class SettingsConflict(SecurityPolicyValidationError):
    code = "concurrent_edit"
    http_status = 409


def _row() -> Any:
    from workeasy360.platform.administration.models import PlatformSettings

    return PlatformSettings.objects.filter(id=1).first()


def notifications_email() -> str:
    """Where staff are told that something waits. Empty means nobody is emailed."""
    row = _row()
    return str(row.notifications_email or "") if row else ""


def _values(row: Any) -> dict[str, Any]:
    currency = (row.public_catalog_currency if row else "") or str(
        settings.PUBLIC_CATALOG_DEFAULT_CURRENCY
    )
    return {
        "signup_enabled": bool(row.signup_enabled) if row else True,
        "partner_applications_enabled": bool(row.partner_applications_enabled)
        if row
        else True,
        "support_email": row.support_email if row else "",
        "sales_email": row.sales_email if row else "",
        "catalog_currency": currency,
    }


def company_details(row: Any) -> dict[str, Any]:
    """What the Store footer shows (2026-12-03): each value blank, ``social_links``
    ``{}``, until the Super Admin fills it in (no row: all blank). Only the known
    networks with an https address are ever returned, whatever the row holds."""
    links = getattr(row, "social_links", None)
    return {
        "legal_name": str(getattr(row, "company_legal_name", "") or ""),
        "cin": str(getattr(row, "company_cin", "") or ""),
        "gstin": str(getattr(row, "company_gstin", "") or ""),
        "address": str(getattr(row, "company_address", "") or ""),
        "support_phone": str(getattr(row, "support_phone", "") or ""),
        "social_links": {
            key: links[key]
            for key in SOCIAL_LINK_KEYS
            if isinstance(links, dict)
            and isinstance(links.get(key), str)
            and links[key].startswith("https://")
        },
    }


def public_site() -> dict[str, Any]:
    """The public subset. Cached briefly; a cache outage falls back to the
    database rather than failing a public page."""
    try:
        cached = cache.get(CACHE_KEY)
    except Exception:
        cached = None
    if isinstance(cached, dict):
        return cached
    row = _row()
    values = {**_values(row), "company": company_details(row)}
    try:
        cache.set(CACHE_KEY, values, CACHE_SECONDS)
    except Exception as exc:
        logger.warning("site.settings.cache_unavailable", error_type=type(exc).__name__)
    return values


def signup_enabled() -> bool:
    return bool(public_site()["signup_enabled"])


def partner_applications_enabled() -> bool:
    return bool(public_site().get("partner_applications_enabled", True))


POLICY_CACHE_KEY = "w360:site:partner-policies:v1"
LEGACY_KYC_POLICIES = ("allow", "restrict")
SUSPENDED_COMMISSION_POLICIES = ("accrue", "stop")
_DEFAULT_POLICIES = {"legacy_kyc": "allow", "suspended_commission": "accrue"}


def partner_policies() -> dict[str, str]:
    """The partner rules an Admin decides (ADR-063): ``legacy_kyc`` (``allow`` or
    ``restrict``) and ``suspended_commission`` (``accrue`` or ``stop``). Read on
    permission checks, so cached for ``CACHE_SECONDS`` and dropped on every save;
    a cache outage falls back to the database. No row means the defaults, which
    are today's behaviour."""
    try:
        cached = cache.get(POLICY_CACHE_KEY)
    except Exception:
        cached = None
    if isinstance(cached, dict):
        return cached
    row = _row()
    values = (
        {
            "legacy_kyc": row.partner_legacy_kyc_policy or "allow",
            "suspended_commission": row.partner_suspended_commission_policy or "accrue",
        }
        if row is not None
        else dict(_DEFAULT_POLICIES)
    )
    try:
        cache.set(POLICY_CACHE_KEY, values, CACHE_SECONDS)
    except Exception as exc:
        logger.warning("site.settings.cache_unavailable", error_type=type(exc).__name__)
    return values


def tax_rate_override() -> int | None:
    """The tax rate an Admin entered, or ``None`` for the deployment's default."""
    row = _row()
    return row.tax_rate_bp if row is not None else None


#: 2026-12-02: the screenshots one product may have - the Super Admin's choice
#: within these bounds; the default is what ADR-080 fixed in code.
DEFAULT_MAX_SCREENSHOTS = 24
MAX_SCREENSHOTS_RANGE = (1, 100)


def screenshot_limit() -> int:
    """How many screenshots one product's listing may hold (Settings)."""
    row = _row()
    return int(row.max_screenshots) if row is not None else DEFAULT_MAX_SCREENSHOTS


#: 2026-12-03: the company details the Store footer shows. All optional; each
#: is checked for its shape only when filled in.
SOCIAL_LINK_KEYS = ("linkedin", "x", "facebook", "instagram", "youtube")
SOCIAL_LINK_MAX = 300
COMPANY_CIN_MAX = 21
COMPANY_GSTIN_MAX = 15
SUPPORT_PHONE_MAX = 32
#: The Indian Corporate Identity Number: listing status (L/U), industry code,
#: state, year of incorporation, ownership, registration number.
_CIN_SHAPE = re.compile(r"[LU][0-9]{5}[A-Z]{2}[0-9]{4}[A-Z]{3}[0-9]{6}")
#: GSTIN: state code, PAN, entity number, "Z", check character.
_GSTIN_SHAPE = re.compile(r"[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]")
_PHONE_SHAPE = re.compile(r"[0-9+()\- ]+")


def _plain(raw: Any, field: str) -> str:
    """A text value from a settings body: a string (or empty), never anything else."""
    if raw is None:
        return ""
    if not isinstance(raw, str):
        raise SecurityPolicyValidationError("Enter text or leave it empty.", field=field)
    return raw


def _identifier(raw: Any, field: str, shape: re.Pattern[str], message: str) -> str:
    """A CIN or GSTIN: spaces dropped, upper case, the official shape or empty."""
    value = "".join(_plain(raw, field).split()).upper()
    if value and not shape.fullmatch(value):
        raise SecurityPolicyValidationError(message, field=field)
    return value


def _support_phone(raw: Any) -> str:
    value = " ".join(_plain(raw, "support_phone").split())
    if value and (
        len(value) > SUPPORT_PHONE_MAX
        or not _PHONE_SHAPE.fullmatch(value)
        or not any(ch.isdigit() for ch in value)
    ):
        raise SecurityPolicyValidationError(
            f"Enter a phone number of up to {SUPPORT_PHONE_MAX} digits, spaces "
            "and + - ( ), or leave it empty.",
            field="support_phone",
        )
    return value


def _social_links(raw: Any) -> dict[str, str]:
    """Only the known networks, each an https address; an empty value drops it."""
    from django.core.exceptions import ValidationError
    from django.core.validators import URLValidator

    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise SecurityPolicyValidationError(
            "Social links must be a set of network: address pairs.",
            field="social_links",
        )
    unknown = sorted(str(key) for key in raw if key not in SOCIAL_LINK_KEYS)
    if unknown:
        raise SecurityPolicyValidationError(
            f"Unknown social network: {', '.join(unknown)[:80]}. "
            f"Use {', '.join(SOCIAL_LINK_KEYS)}.",
            field="social_links",
        )
    https_only = URLValidator(schemes=["https"])
    links: dict[str, str] = {}
    for key in SOCIAL_LINK_KEYS:
        value = _plain(raw.get(key), "social_links").strip()
        if not value:
            continue
        try:
            if len(value) > SOCIAL_LINK_MAX or not value.startswith("https://"):
                raise ValidationError("not https")
            https_only(value)
        except ValidationError as exc:
            raise SecurityPolicyValidationError(
                f"The {key} link must be an https:// address of up to "
                f"{SOCIAL_LINK_MAX} characters.",
                field="social_links",
            ) from exc
        links[key] = value
    return links


def _address(raw: Any) -> str:
    """The address as lines: spaces collapsed within each line, blank lines
    dropped (2026-12-03; it was folded into one line before)."""
    lines = (" ".join(line.split()) for line in str(raw or "").splitlines())
    return "\n".join(line for line in lines if line)[:500]


def support_email() -> str:
    return str(public_site()["support_email"] or settings.DEFAULT_FROM_EMAIL)


@in_scope
def settings_view(ctx: TenantContext) -> dict[str, Any]:
    authz.require(ctx, VIEW)
    row = _row()
    return {
        **_values(row),
        "public_catalog_currency": row.public_catalog_currency if row else "",
        "company_name": row.company_name if row else "",
        "company_legal_name": row.company_legal_name if row else "",
        "company_address": row.company_address if row else "",
        "company_tax_id": row.company_tax_id if row else "",
        "tax_rate_bp": row.tax_rate_bp if row else None,
        "default_tax_rate_bp": int(getattr(settings, "GST_RATE_BP", 0) or 0),
        "notifications_email": row.notifications_email if row else "",
        "partner_legacy_kyc_policy": row.partner_legacy_kyc_policy if row else "allow",
        "partner_suspended_commission_policy": row.partner_suspended_commission_policy
        if row
        else "accrue",
        "default_currency": str(settings.PUBLIC_CATALOG_DEFAULT_CURRENCY),
        "currencies": [code.value for code in CurrencyCode],
        "max_screenshots": row.max_screenshots if row else DEFAULT_MAX_SCREENSHOTS,
        "max_screenshots_range": list(MAX_SCREENSHOTS_RANGE),
        # 2026-12-03: the Store footer's company details (legal name and
        # address are the company fields above).
        "company_cin": row.company_cin if row else "",
        "company_gstin": row.company_gstin if row else "",
        "support_phone": row.support_phone if row else "",
        "social_links": company_details(row)["social_links"],
        "social_link_keys": list(SOCIAL_LINK_KEYS),
        "version": row.version if row else 0,
    }


def _email(raw: Any, field: str) -> str:
    from django.core.exceptions import ValidationError
    from django.core.validators import validate_email

    value = str(raw or "").strip()
    if not value:
        return ""
    try:
        validate_email(value)
    except ValidationError as exc:
        raise SecurityPolicyValidationError(
            "Enter a valid email address or leave it empty.", field=field
        ) from exc
    return value[:254]


@in_scope
def update_settings(
    ctx: TenantContext, body: dict[str, Any], *, expected_version: int
) -> dict[str, Any]:
    """Replace the settings. Every field is validated before the row is
    touched; the audit entry records what changed, before and after."""
    from workeasy360.platform.administration.models import PlatformSettings

    authz.require(ctx, MANAGE)
    signup = body.get("signup_enabled")
    if not isinstance(signup, bool):
        raise SecurityPolicyValidationError(
            "signup_enabled must be true or false.", field="signup_enabled"
        )
    currency = str(body.get("public_catalog_currency") or "").strip().upper()
    if currency and currency not in {code.value for code in CurrencyCode}:
        raise SecurityPolicyValidationError(
            "Choose a supported currency or leave it empty.",
            field="public_catalog_currency",
        )
    applications = body.get("partner_applications_enabled", True)
    if not isinstance(applications, bool):
        raise SecurityPolicyValidationError(
            "partner_applications_enabled must be true or false.",
            field="partner_applications_enabled",
        )
    tax = body.get("tax_rate_bp")
    if tax in ("", None):
        tax = None
    elif isinstance(tax, bool) or not isinstance(tax, int) or not 0 <= tax <= 10_000:
        raise SecurityPolicyValidationError(
            "The tax rate must be 0% to 100%.", field="tax_rate_bp"
        )
    current_row = _row()

    def _policy(field: str, allowed: tuple[str, ...], default: str) -> str:
        # Absent keeps the stored value, so an older settings page cannot reset it.
        if field not in body:
            return str(getattr(current_row, field, "") or default)
        value = body.get(field)
        if value not in allowed:
            raise SecurityPolicyValidationError(
                f"Choose one of: {', '.join(allowed)}.", field=field
            )
        return str(value)

    # Absent keeps the stored value, like the policies below.
    if "max_screenshots" in body:
        screenshots = body.get("max_screenshots")
        low, high = MAX_SCREENSHOTS_RANGE
        if (
            isinstance(screenshots, bool)
            or not isinstance(screenshots, int)
            or not low <= screenshots <= high
        ):
            raise SecurityPolicyValidationError(
                f"Screenshots per product must be a whole number from {low} to {high}.",
                field="max_screenshots",
            )
    else:
        screenshots = (
            current_row.max_screenshots
            if current_row is not None
            else DEFAULT_MAX_SCREENSHOTS
        )

    # 2026-12-03: the Store footer's company details. Absent keeps the stored
    # value (an older settings page does not send them); present is checked.
    def _kept(field: str, default: Any) -> Any:
        return getattr(current_row, field) if current_row is not None else default

    footer = {
        "company_cin": _identifier(
            body.get("company_cin"),
            "company_cin",
            _CIN_SHAPE,
            "Enter the 21-character Corporate Identity Number "
            "(for example U72900KA2020PTC123456), or leave it empty.",
        )
        if "company_cin" in body
        else _kept("company_cin", ""),
        "company_gstin": _identifier(
            body.get("company_gstin"),
            "company_gstin",
            _GSTIN_SHAPE,
            "Enter the 15-character GSTIN (for example 29ABCDE1234F1Z5), "
            "or leave it empty.",
        )
        if "company_gstin" in body
        else _kept("company_gstin", ""),
        "support_phone": _support_phone(body.get("support_phone"))
        if "support_phone" in body
        else _kept("support_phone", ""),
        "social_links": _social_links(body.get("social_links"))
        if "social_links" in body
        else dict(_kept("social_links", None) or {}),
    }
    legacy = _policy("partner_legacy_kyc_policy", LEGACY_KYC_POLICIES, "allow")
    suspended = _policy(
        "partner_suspended_commission_policy", SUSPENDED_COMMISSION_POLICIES, "accrue"
    )
    after = {
        "partner_legacy_kyc_policy": legacy,
        "partner_suspended_commission_policy": suspended,
        "signup_enabled": signup,
        "partner_applications_enabled": applications,
        "support_email": _email(body.get("support_email"), "support_email"),
        "sales_email": _email(body.get("sales_email"), "sales_email"),
        "public_catalog_currency": currency,
        "company_name": " ".join(str(body.get("company_name") or "").split())[:200],
        "company_legal_name": " ".join(str(body.get("company_legal_name") or "").split())[
            :200
        ],
        "company_address": _address(body.get("company_address")),
        "company_tax_id": " ".join(str(body.get("company_tax_id") or "").split())[:64],
        "tax_rate_bp": tax,
        "notifications_email": _email(
            body.get("notifications_email"), "notifications_email"
        ),
        "max_screenshots": screenshots,
        **footer,
    }
    with transaction.atomic():
        row = PlatformSettings.objects.select_for_update().filter(id=1).first()
        current = row.version if row is not None else 0
        if current != expected_version:
            raise SettingsConflict(
                "Someone else changed the platform settings. Reload and try again.",
                field="version",
            )
        if row is None:
            row = PlatformSettings(id=1)
        before = {key: getattr(row, key) for key in after}
        for key, value in after.items():
            setattr(row, key, value)
        row.version = current + 1
        row.updated_by_id = ctx.user_id
        try:
            with transaction.atomic():
                row.save()
        except IntegrityError as exc:
            raise SettingsConflict(
                "Someone else changed the platform settings. Reload and try again.",
                field="version",
            ) from exc
        audit.record(
            ctx,
            "platform.settings_updated",
            resource_type="administration.platform_settings",
            resource_id="1",
            changes={
                "before": {k: v for k, v in before.items() if v != after[k]},
                "after": {k: v for k, v in after.items() if v != before[k]},
            },
        )
    try:
        cache.delete_many([CACHE_KEY, POLICY_CACHE_KEY])
    except Exception as exc:
        logger.warning("site.settings.cache_unavailable", error_type=type(exc).__name__)
    return settings_view(ctx)
