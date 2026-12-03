"""Platform settings: the few switches a Super Admin changes without a
deployment (Phase 9).

One row (``id = 1``), the same shape as ``notifications.CommunicationSettings``.
Everything here is **public-facing configuration**, never a secret:

- ``signup_enabled`` - the self-service signup switch, for closing the front
  door during abuse without a deployment;
- ``support_email`` / ``sales_email`` - the addresses the public site, the
  Support page and account emails show;
- ``public_catalog_currency`` - which currency the public catalog prices in by
  default (a visitor can switch among the currencies that have prices);
- the company details the Store footer shows (legal name, CIN, GSTIN, address,
  support phone, social links; 2026-12-03).

Read by the public site endpoint, written only by
``platform.administration.site.update_settings`` (``platform.staff_settings.manage``,
dangerous, audited, optimistic version).
"""

from __future__ import annotations

import uuid

from django.db import models


class PlatformSettings(models.Model):
    id = models.PositiveSmallIntegerField(primary_key=True, default=1)
    signup_enabled = models.BooleanField(default=True)
    support_email = models.EmailField(max_length=254, blank=True, default="")
    sales_email = models.EmailField(max_length=254, blank=True, default="")
    #: ISO 4217, or empty for the deployment default
    #: (``PUBLIC_CATALOG_DEFAULT_CURRENCY``).
    public_catalog_currency = models.CharField(max_length=3, blank=True, default="")
    #: Whether the public partner application form accepts applications.
    partner_applications_enabled = models.BooleanField(default=True, db_default=True)
    #: The company behind the platform, as invoices and emails name it.
    company_name = models.CharField(max_length=200, blank=True, default="", db_default="")
    company_legal_name = models.CharField(
        max_length=200, blank=True, default="", db_default=""
    )
    #: Line breaks are kept (2026-12-03: the Store footer shows it as lines).
    company_address = models.CharField(
        max_length=500, blank=True, default="", db_default=""
    )
    company_tax_id = models.CharField(
        max_length=64, blank=True, default="", db_default=""
    )
    #: The tax rate in basis points, or empty for the deployment's default.
    tax_rate_bp = models.PositiveIntegerField(null=True, blank=True)
    #: Where staff are told about new applications and tickets. Empty: nobody.
    notifications_email = models.CharField(
        max_length=254, blank=True, default="", db_default=""
    )
    #: ADR-063: what a partner made active before KYC existed (no approved
    #: application) may do. ``allow`` keeps it trading, labelled "Active before
    #: KYC"; ``restrict`` confines it to onboarding until its KYC is approved.
    #: Never a forged approval either way.
    partner_legacy_kyc_policy = models.CharField(
        max_length=16, default="allow", db_default="allow"
    )
    #: ADR-063: whether a suspended partner keeps accruing commission on its
    #: referred customers' payments (``accrue``, payouts stay held) or not (``stop``).
    partner_suspended_commission_policy = models.CharField(
        max_length=16, default="accrue", db_default="accrue"
    )
    #: 2026-12-02: how many screenshots one product's Store listing may hold
    #: (the Product Manager and the upload check read it). 24 was fixed in
    #: code before (ADR-080); the Super Admin now chooses, 1 to 100.
    max_screenshots = models.PositiveSmallIntegerField(default=24, db_default=24)
    #: 2026-12-03: the company details the Store footer shows when filled in,
    #: beside ``company_legal_name`` / ``company_address`` above. Plain text,
    #: blank by default (blank hides the line). Shapes are checked by
    #: ``site.update_settings``: the 21-character Indian CIN, the 15-character
    #: GSTIN, a phone of digits, spaces and ``+-()``.
    company_cin = models.CharField(max_length=21, blank=True, default="", db_default="")
    company_gstin = models.CharField(max_length=15, blank=True, default="", db_default="")
    support_phone = models.CharField(max_length=32, blank=True, default="", db_default="")
    #: ``{"linkedin" | "x" | "facebook" | "instagram" | "youtube": "https://..."}``
    #: - only those keys, only https addresses (``site.SOCIAL_LINK_KEYS``).
    social_links = models.JSONField(default=dict, db_default={}, blank=True)
    version = models.PositiveIntegerField(default=1)
    updated_by_id = models.UUIDField(null=True, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "administration_platform_settings"
        constraints = [
            models.CheckConstraint(
                condition=models.Q(id=1), name="ck_platform_settings_singleton"
            ),
            models.CheckConstraint(
                condition=models.Q(partner_legacy_kyc_policy__in=["allow", "restrict"]),
                name="ck_platform_settings_legacy_kyc",
            ),
            models.CheckConstraint(
                condition=models.Q(
                    partner_suspended_commission_policy__in=["accrue", "stop"]
                ),
                name="ck_platform_settings_suspended_commission",
            ),
            models.CheckConstraint(
                condition=models.Q(max_screenshots__gte=1, max_screenshots__lte=100),
                name="ck_platform_settings_max_screenshots",
            ),
        ]

    def __str__(self) -> str:  # pragma: no cover - display only
        return "platform settings"


class HelpArticle(models.Model):
    """One FAQ or setup guide. Plain text, never HTML. Archived rather than deleted."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    slug = models.SlugField(max_length=80, unique=True)
    kind = models.CharField(max_length=16, default="faq")
    audience = models.CharField(max_length=12, default="all")
    status = models.CharField(max_length=12, default="draft")
    title = models.CharField(max_length=200)
    body = models.TextField()
    product_code = models.CharField(max_length=64, blank=True, default="")
    display_order = models.PositiveIntegerField(default=0)
    published_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "administration_help_article"
        indexes = [
            models.Index(
                fields=["status", "audience", "display_order"], name="ix_help_reader"
            ),
        ]

    def __str__(self) -> str:  # pragma: no cover - display only
        return self.slug
