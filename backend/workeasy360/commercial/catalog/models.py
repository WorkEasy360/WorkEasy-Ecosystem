"""The product catalog - control plane, versioned, immutable once published.

Every table here is **global reference data**: no ``organization_id``, no RLS,
no tenant manager. Anything customer-specific is a separate, org-scoped entity
in ``commercial/pricing`` (``ContractPrice``) or ``commercial/subscriptions``.
That plane separation is what makes it impossible for a bug in catalog
querying to leak one customer's negotiated terms to another
(00-system-context.md, 05-commercial-model.md section 2).

Two invariants carry most of the weight:

**Identity is a code, never a name.** ``Product.code`` and ``Plan.code`` are
the stable machine identifiers. Names are display strings and change freely.
Nothing in the system may key off a name.

**Published versions are immutable.** Editing a live plan retroactively
changes what every existing customer bought, with no record of the original
agreement. Changes publish a new version; existing subscriptions keep the
version they pinned. Enforced by database triggers as well as by the
services, because the application guard is bypassed by a data-fix script
(F5, ADR-006).
"""

from __future__ import annotations

import uuid
from typing import Any

from django.db import models
from django.db.models.functions import Lower

from workeasy360.contracts.enums import (
    BundleKind,
    CatalogStatus,
    FeatureKind,
    LicensingMode,
    PlanBillingType,
    PlanKind,
    ProductListing,
    ProductMediaKind,
    ProductStatus,
    ProductUpdateKind,
    ProductUpdateStatus,
    PublicAvailability,
)


def _choices(enum_cls: Any) -> list[tuple[str, str]]:
    return [(member.value, member.name.replace("_", " ").title()) for member in enum_cls]


class Product(models.Model):
    """A sellable SKU. Not a code module.

    ``code`` is a validated string that *resolves to* a product module at
    runtime, never a foreign key into one. An FK would make catalog depend on
    every product package and would turn adding a product into a catalog
    migration (01-domain-boundaries.md section 4). It also lets commercial
    sell a product before its code is deployed, which is how launches work.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)

    #: ``crm``, ``books``. Validated against ``ProductCode`` in the service.
    code = models.CharField(max_length=32, unique=True)
    name = models.CharField(max_length=128)
    description = models.TextField(blank=True, default="")

    status = models.CharField(
        max_length=16,
        choices=_choices(ProductStatus),
        default=ProductStatus.DRAFT.value,
        db_index=True,
    )
    licensing_mode = models.CharField(
        max_length=20,
        choices=_choices(LicensingMode),
        default=LicensingMode.PER_SEAT.value,
    )
    sort_order = models.IntegerField(default=100)

    # --- Phase 9: public presentation. What a visitor sees; never read by an
    # access decision (the launcher and entitlements ignore all of it).
    #: The product's address on the public site (``/products/<slug>``).
    slug = models.SlugField(max_length=64, unique=True)
    tagline = models.CharField(max_length=160, blank=True, default="")
    #: An external marketing page, ``https`` only (validated in the service).
    marketing_url = models.URLField(max_length=500, blank=True, default="")
    #: Where the product's apps are published: ``{"ios": url, "android": url, ...}``.
    app_links = models.JSONField(default=dict, blank=True, db_default={})
    listing = models.CharField(
        max_length=16,
        choices=_choices(ProductListing),
        default=ProductListing.LISTED.value,
    )
    # --- Phase 11: how a card draws. Presentation only, like the fields above.
    #: Free text such as "Finance / Accounting"; only ever rendered as text.
    category = models.CharField(max_length=64, blank=True, default="")
    #: One key of ``domain.PRODUCT_ICON_KEYS`` (empty = a monogram). Never a
    #: URL: the frontend owns the drawing for each key.
    icon = models.CharField(max_length=32, blank=True, default="")

    # --- ADR-051: the Product Manager's store listing. Presentation only, like
    # the fields above; the images are ``ProductMedia`` rows.
    #: The title a store card shows; empty = ``name``.
    store_title = models.CharField(max_length=128, blank=True, default="", db_default="")
    #: The short card description; empty = ``tagline``.
    store_summary = models.CharField(
        max_length=200, blank=True, default="", db_default=""
    )
    #: The product's own address, its documentation and its support page -
    #: ``https`` and publicly routable (validated in the service). Where an
    #: entitled customer is *sent* is the integration's launch URL, not these.
    application_url = models.URLField(
        max_length=500, blank=True, default="", db_default=""
    )
    documentation_url = models.URLField(
        max_length=500, blank=True, default="", db_default=""
    )
    support_url = models.URLField(max_length=500, blank=True, default="", db_default="")

    #: Where the product may be offered. Eligibility configuration, never an
    #: access decision: a partner still needs a ``PartnerProductGrant`` and the
    #: capability, and a customer still needs an entitlement. True by default so
    #: products that predate the flags keep selling exactly where they did.
    #: ADR-056 merchandising - presentation only, never an access decision.
    subcategory = models.CharField(max_length=64, blank=True, default="", db_default="")
    tags = models.JSONField(default=list, blank=True, db_default=[])
    #: The listing's bullet lists: key features, benefits and use cases.
    highlights = models.JSONField(default=list, blank=True, db_default=[])
    #: ADR-080: the product page's "What you get" cards -
    #: ``[{"title", "description", "icon"}]`` - and its "Questions before you
    #: buy" - ``[{"question", "answer"}]``. Presentation only.
    feature_cards = models.JSONField(default=list, blank=True, db_default=[])
    faqs = models.JSONField(default=list, blank=True, db_default=[])
    benefits = models.JSONField(default=list, blank=True, db_default=[])
    use_cases = models.JSONField(default=list, blank=True, db_default=[])
    #: ADR-065: what a customer needs before the product works for them (an
    #: account elsewhere, a domain, a WhatsApp number...), as the Super Admin
    #: wrote it. Shown on the Store's product page; empty shows nothing.
    setup_requirements = models.JSONField(default=list, blank=True, db_default=[])
    #: ADR-078: the default product role for each organization role
    #: (``domain.validate_role_policy``); empty = the platform default
    #: (``domain.DEFAULT_PRODUCT_ROLES``). Sent to the product at sign-in.
    role_policy = models.JSONField(default=dict, blank=True, db_default={})
    #: ADR-084 - the product's seat configuration (``seat_policy``): the seats a
    #: paid plan, a free trial and a free plan include unless the plan says
    #: otherwise, and whether a member needs an administrator's assignment
    #: (``required``) or takes a free seat when they first open the product
    #: (``optional``). Defaults, never limits: 50 each unless the Super Admin
    #: sets the product's own.
    default_included_seats = models.PositiveIntegerField(default=50, db_default=50)
    default_trial_seats = models.PositiveIntegerField(default=50, db_default=50)
    default_free_plan_seats = models.PositiveIntegerField(default=50, db_default=50)
    seat_assignment = models.CharField(
        max_length=16, default="optional", db_default="optional"
    )
    #: The product page's video: a YouTube or Vimeo link in its canonical watch
    #: form (``domain.validate_video_url``); empty = no video.
    video_url = models.CharField(max_length=200, blank=True, default="", db_default="")
    #: ADR-068: the demo's title and short description on the Store page
    #: (plain text); empty shows nothing.
    video_title = models.CharField(max_length=120, blank=True, default="", db_default="")
    video_description = models.CharField(
        max_length=500, blank=True, default="", db_default=""
    )
    #: Hand-set store badges. ``badge_new`` shows "New" whatever the launch date.
    featured = models.BooleanField(default=False, db_default=False)
    popular = models.BooleanField(default=False, db_default=False)
    badge_new = models.BooleanField(default=False, db_default=False)
    #: The marketplace (2026-11-04): "Best Seller" badge, product type, who it
    #: is best for and the apps it connects to - presentation and filtering
    #: only (``domain.PRODUCT_TYPES`` / ``domain.BEST_FOR``).
    best_seller = models.BooleanField(default=False, db_default=False)
    product_type = models.CharField(max_length=16, default="saas", db_default="saas")
    best_for = models.JSONField(default=list, blank=True, db_default=[])
    integrations = models.JSONField(default=list, blank=True, db_default=[])
    #: The Store redesign (2026-11-30): the "Best for Teams" collection and the
    #: card's accent colour (``domain.ACCENTS``; ``""`` = automatic).
    best_for_teams = models.BooleanField(default=False, db_default=False)
    accent = models.CharField(max_length=16, blank=True, default="", db_default="")
    #: ADR-058: the refund promise the product page shows ("30-Day Refund
    #: Policy"), set by the Super Admin. Empty = no refund promise is shown.
    #: Presentation only: refunds themselves are staff's (``payments.refunds``).
    refund_days = models.PositiveSmallIntegerField(null=True, blank=True)
    #: The plan a store's comparison highlights (ADR-056) - at most one per
    #: product by construction. A reference, not a column on the plan tables,
    #: which carry no booleans (features live in ``PlanFeature``).
    recommended_plan = models.ForeignKey(
        "catalog.Plan",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="+",
    )

    customer_store_enabled = models.BooleanField(default=True, db_default=True)
    reseller_enabled = models.BooleanField(default=True, db_default=True)
    affiliate_enabled = models.BooleanField(default=True, db_default=True)
    white_label_enabled = models.BooleanField(default=True, db_default=True)

    #: Lifecycle metadata as timestamps rather than inferred from ``status``,
    #: so "when did this become sellable?" survives a later status change and
    #: is answerable without reading the audit log.
    activated_at = models.DateTimeField(null=True, blank=True)
    deprecated_at = models.DateTimeField(null=True, blank=True)
    retired_at = models.DateTimeField(null=True, blank=True)

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "catalog_product"
        ordering = ["sort_order", "code"]
        indexes = [
            models.Index(fields=["status", "sort_order"], name="ix_product_status")
        ]
        constraints = [
            models.CheckConstraint(
                condition=models.Q(
                    default_included_seats__gte=1,
                    default_trial_seats__gte=1,
                    default_free_plan_seats__gte=1,
                ),
                name="ck_product_seat_defaults_positive",
            ),
            models.CheckConstraint(
                condition=models.Q(seat_assignment__in=["optional", "required"]),
                name="ck_product_seat_assignment",
            ),
        ]

    def __str__(self) -> str:  # pragma: no cover - display only
        return f"{self.code} ({self.status})"

    def save(self, *args: Any, **kwargs: Any) -> None:
        # A product created without a slug (a fixture, a script) gets the one
        # its code implies, so the unique column never collides on "".
        if not self.slug and self.code:
            from workeasy360.commercial.catalog.domain import slug_for_code

            self.slug = slug_for_code(self.code)
        super().save(*args, **kwargs)

    @property
    def status_enum(self) -> ProductStatus:
        return ProductStatus(self.status)

    @property
    def availability(self) -> PublicAvailability:
        from workeasy360.commercial.catalog.domain import public_availability

        return public_availability(self.status_enum, ProductListing(self.listing))


class ProductCategory(models.Model):
    """One category the Super Admin offers products in (2026-11-16): the list
    behind the Product category field, which staff add to, rename, reorder and
    delete (``catalog.categories``).

    Presentation only, like ``Product.category`` itself: nothing branches on a
    category. A product still carries its category as text, so the Store, its
    filters and every existing reader are unchanged; renaming a category here
    renames it on its products in the same transaction.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(max_length=64)
    sort_order = models.IntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "catalog_product_category"
        ordering = ["sort_order", "name"]
        constraints = [
            # "Sales" and "sales" are one category.
            models.UniqueConstraint(Lower("name"), name="uq_product_category_name"),
        ]

    def __str__(self) -> str:  # pragma: no cover - display only
        return self.name


class ProductTrialConfig(models.Model):
    """How one product may be trialled (Phase 11) - per product, not global.

    Absent row, or ``enabled=False``: the product has no trial, whatever a
    plan's own ``trial_days`` says. The platform ships **no default**: every
    number here was entered by staff, and a trial that has already started
    keeps the terms it started with (they are copied onto the trial row).

    ``payment_method_required`` exists so the screen can state the rule
    honestly; the service refuses ``True`` because the platform stores no
    payment method (D-028).
    """

    product = models.OneToOneField(
        Product, on_delete=models.CASCADE, related_name="trial_config"
    )
    enabled = models.BooleanField(default=False)
    duration_days = models.PositiveSmallIntegerField()
    #: Empty = the plan's own included seats.
    seat_limit = models.PositiveIntegerField(null=True, blank=True)
    payment_method_required = models.BooleanField(default=False)
    #: Plan codes of *this* product a trial may be started on (validated in
    #: the service, re-checked against the live catalog when a trial starts).
    eligible_plan_codes = models.JSONField(default=list, blank=True)
    #: ADR-078 - who may trial it and how often (``domain.TRIAL_*``). The
    #: defaults are the Phase 11 rule: any organization, once per product.
    repeat_policy = models.CharField(max_length=16, default="never", db_default="never")
    #: Days after the previous trial ended before another may start
    #: (``repeat_policy == "after_cooldown"`` only).
    repeat_after_days = models.PositiveSmallIntegerField(null=True, blank=True)
    eligibility = models.CharField(
        max_length=24, default="all_organizations", db_default="all_organizations"
    )
    #: A person who started a trial of this product in any of their
    #: organizations may not start another in a different one.
    one_trial_per_person = models.BooleanField(default=False, db_default=False)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "catalog_product_trial_config"
        constraints = [
            models.CheckConstraint(
                condition=models.Q(duration_days__gte=1, duration_days__lte=365),
                name="ck_trial_config_days",
            ),
            models.CheckConstraint(
                condition=(
                    models.Q(repeat_policy="never", repeat_after_days__isnull=True)
                    | models.Q(
                        repeat_policy="after_cooldown",
                        repeat_after_days__gte=1,
                        repeat_after_days__lte=730,
                    )
                ),
                name="ck_trial_config_repeat",
            ),
            models.CheckConstraint(
                condition=models.Q(
                    eligibility__in=["all_organizations", "new_customers"]
                ),
                name="ck_trial_config_eligibility",
            ),
            models.CheckConstraint(
                condition=models.Q(seat_limit__isnull=True) | models.Q(seat_limit__gte=1),
                name="ck_trial_config_seats",
            ),
        ]

    def __str__(self) -> str:  # pragma: no cover - display only
        return f"trial config of {self.product_id} (enabled={self.enabled})"


class ProductMedia(models.Model):
    """One image of a product's store listing (ADR-051): its logo, its banner or
    one of its screenshots.

    The bytes live in the shared files platform (``platform/files``: magic bytes
    checked against the declared type, scanned before it is servable, stored
    under the platform organization's key prefix); this row records which file
    is which product's which image. A file id is never accepted from a request:
    the row is written by the upload itself, so one product can never attach a
    file uploaded for another.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    product = models.ForeignKey(Product, on_delete=models.CASCADE, related_name="media")
    kind = models.CharField(max_length=16, choices=_choices(ProductMediaKind))
    #: ``platform/files`` ``File`` id - an id, not a foreign key, the way every
    #: module references a file it does not own.
    file_id = models.UUIDField()
    width = models.PositiveIntegerField()
    height = models.PositiveIntegerField()
    content_type = models.CharField(max_length=32)
    size_bytes = models.PositiveIntegerField()
    #: Shown under a screenshot; plain text only.
    caption = models.CharField(max_length=140, blank=True, default="")
    #: ADR-080: what a screen reader says for the image ("" = the caption).
    alt_text = models.CharField(max_length=200, blank=True, default="", db_default="")
    sort_order = models.PositiveIntegerField(default=0)
    uploaded_by_id = models.UUIDField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "catalog_product_media"
        ordering = ["product", "kind", "sort_order", "created_at"]
        constraints = [
            # One logo and one banner per product: replacing one is delete +
            # insert in one transaction, never a second row.
            models.UniqueConstraint(
                fields=["product", "kind"],
                condition=~models.Q(kind=ProductMediaKind.SCREENSHOT.value),
                name="uq_product_media_single_kind",
            ),
        ]
        indexes = [models.Index(fields=["product", "kind"], name="ix_productmedia_kind")]

    def __str__(self) -> str:  # pragma: no cover - display only
        return f"{self.kind} of {self.product_id}"


class ProductUpdate(models.Model):
    """A feature announcement or a release of one product (ADR-054): the
    approved marketing content affiliates link to.

    Staff write it and publish it; once published it has a public page on the
    platform's own origin (``/products/<slug>/updates/<slug>``), which is where
    an affiliate's update link lands. ``landing_url`` is an optional longer
    announcement on an approved host, **shown** on that page and never
    redirected to, so no link can be turned into an open redirect.

    An update is archived, never deleted: a referral link names it, and the
    link's history must keep its target. Editing the copy or the landing page
    changes what visitors read, never which partner a click belongs to.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    product = models.ForeignKey(Product, on_delete=models.PROTECT, related_name="updates")
    kind = models.CharField(max_length=16, choices=_choices(ProductUpdateKind))
    slug = models.SlugField(max_length=64)
    title = models.CharField(max_length=120)
    summary = models.CharField(max_length=300, blank=True, default="")
    #: The approved promotional copy an affiliate may paste. Plain text.
    body = models.TextField(max_length=4000, blank=True, default="")
    #: One of the product's own approved listing images, if any.
    banner = models.ForeignKey(
        ProductMedia, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    landing_url = models.URLField(max_length=500, blank=True, default="")
    status = models.CharField(
        max_length=16,
        choices=_choices(ProductUpdateStatus),
        default=ProductUpdateStatus.DRAFT.value,
    )
    published_at = models.DateTimeField(null=True, blank=True)
    archived_at = models.DateTimeField(null=True, blank=True)
    created_by_id = models.UUIDField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "catalog_product_update"
        constraints = [
            models.UniqueConstraint(
                fields=["product", "slug"], name="uq_product_update_slug"
            ),
            models.CheckConstraint(
                condition=~models.Q(status="published")
                | models.Q(published_at__isnull=False),
                name="ck_product_update_published_stamped",
            ),
        ]
        indexes = [
            models.Index(
                fields=["product", "status", "-published_at"],
                name="ix_productupdate_product",
            ),
        ]

    def __str__(self) -> str:  # pragma: no cover - display only
        return f"{self.kind} {self.slug} of {self.product_id}"


class Feature(models.Model):
    """A sellable capability - the unit the runtime actually checks.

    ``key`` is ``<product>.<area>.<name>``, and its leading segment must equal
    the owning product's code. A mistyped feature key silently grants or
    denies paid access, so the format is validated in one place and asserted
    at the service boundary.

    ``key`` and ``kind`` are immutable after creation. A published plan
    references a feature and states a value for it; changing the feature's
    kind underneath would change what every such plan means without touching
    a single plan row.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)

    product = models.ForeignKey(
        Product, on_delete=models.PROTECT, related_name="features"
    )
    key = models.CharField(max_length=128, unique=True)
    name = models.CharField(max_length=128)
    description = models.TextField(blank=True, default="")

    kind = models.CharField(max_length=16, choices=_choices(FeatureKind))
    #: ``pipelines``, ``GB``, ``emails/month``. Display only.
    unit = models.CharField(max_length=32, blank=True, default="")
    #: The value when **not** entitled. Makes "off" explicit rather than
    #: leaving every caller to invent a default.
    default_value = models.JSONField(default=bool)
    #: Enum features declare their ordering, least to most generous, so
    #: most-generous-wins resolution has something to rank by.
    enum_ordering = models.JSONField(default=list, blank=True)
    is_public = models.BooleanField(default=True)

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "catalog_feature"
        ordering = ["key"]
        indexes = [models.Index(fields=["product", "key"], name="ix_feature_product")]

    def __str__(self) -> str:  # pragma: no cover - display only
        return self.key

    @property
    def kind_enum(self) -> FeatureKind:
        return FeatureKind(self.kind)


class Plan(models.Model):
    """Stable plan identity. All commercial terms live on its versions."""

    class RenewalRule(models.TextChoices):
        AUTO_RENEW = "auto_renew", "Renews automatically"
        MANUAL = "manual", "Customer renews by hand"
        NONE = "none", "Does not renew"

    class ChangeRule(models.TextChoices):
        ANY = "any", "Upgrade or downgrade"
        UPGRADE_ONLY = "upgrade_only", "Upgrade only"
        NONE = "none", "No plan changes"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)

    product = models.ForeignKey(Product, on_delete=models.PROTECT, related_name="plans")
    code = models.CharField(max_length=64, unique=True)
    name = models.CharField(max_length=128)
    #: How a new subscription on this plan renews (read at purchase).
    renewal_rule = models.CharField(
        max_length=12,
        choices=RenewalRule.choices,
        default=RenewalRule.AUTO_RENEW,
        db_default="auto_renew",
    )
    #: Which changes of plan a customer on this plan may make (enforced by
    #: ``subscriptions.services.change_plan``).
    change_rule = models.CharField(
        max_length=14,
        choices=ChangeRule.choices,
        default=ChangeRule.ANY,
        db_default="any",
    )
    #: Usage included each month on this plan: ``{"sms": 100, "ai_tokens": 50000}``,
    #: added to a meter's own free allowance (``wallets.usage``). Only meters that exist.
    included_usage = models.JSONField(default=dict, blank=True, db_default={})
    #: Plain text with light markdown (``**bold**``, ``*italic*``, lists,
    #: links), rendered by the frontend as text - never as HTML.
    description = models.TextField(blank=True, default="")
    #: Phase 8 extension (the plan builder). A one-line pitch.
    caption = models.CharField(max_length=160, blank=True, default="")
    billing_type = models.CharField(
        max_length=16,
        choices=_choices(PlanBillingType),
        default=PlanBillingType.PAID.value,
    )
    kind = models.CharField(
        max_length=16, choices=_choices(PlanKind), default=PlanKind.STANDARD.value
    )
    #: For an add-on: the product the subscription must already hold.
    addon_for = models.ForeignKey(
        Product,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="add_on_plans",
    )

    status = models.CharField(
        max_length=16,
        choices=_choices(CatalogStatus),
        default=CatalogStatus.DRAFT.value,
        db_index=True,
    )
    #: False = partner or enterprise only. Not a security control: it governs
    #: listing, and purchase is authorised separately.
    is_public = models.BooleanField(default=True)
    sort_order = models.IntegerField(default=100)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "catalog_plan"
        ordering = ["product", "sort_order", "code"]
        indexes = [models.Index(fields=["product", "status"], name="ix_plan_prod_status")]
        constraints = [
            # An add-on names what it extends, and only an add-on does.
            models.CheckConstraint(
                condition=(
                    models.Q(kind=PlanKind.ADD_ON.value, addon_for__isnull=False)
                    | (
                        ~models.Q(kind=PlanKind.ADD_ON.value)
                        & models.Q(addon_for__isnull=True)
                    )
                ),
                name="ck_plan_addon_names_its_product",
            ),
        ]

    def __str__(self) -> str:  # pragma: no cover - display only
        return f"{self.code} ({self.status})"

    @property
    def status_enum(self) -> CatalogStatus:
        return CatalogStatus(self.status)


class PlanVersion(models.Model):
    """Immutable once published. This is where versioning earns its keep.

    Without it, "raise the Professional pipeline limit from 10 to 25"
    silently changes every existing customer's entitlements - including
    customers on a grandfathered arrangement - with no record of what they
    originally bought. With it: publish v2, new subscriptions get v2,
    existing subscriptions keep v1 until an explicit, auditable migration.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)

    plan = models.ForeignKey(Plan, on_delete=models.PROTECT, related_name="versions")
    version = models.PositiveIntegerField()

    #: NULL while draft. Setting it is a one-way door enforced by a trigger.
    published_at = models.DateTimeField(null=True, blank=True)
    effective_from = models.DateTimeField()
    #: Set when a later version supersedes this one. The one field a published
    #: version may still change, because that is how supersession is recorded.
    effective_to = models.DateTimeField(null=True, blank=True)

    #: Seat entitlement. NULL ``max_seats`` means unbounded. With
    #: ``seats_source`` other than ``plan`` the number is what the product's
    #: default was when the version was drafted - informational: readers get
    #: the resolved number through ``selectors`` (ADR-084, ``seat_policy``).
    included_seats = models.IntegerField(default=50)
    max_seats = models.IntegerField(null=True, blank=True)
    trial_days = models.IntegerField(default=0)
    #: ADR-084: ``plan`` (staff set the seats), ``product`` (the product's
    #: default included seats) or ``product_free`` (its free-plan default).
    #: Immutable once published, like the seats themselves.
    seats_source = models.CharField(max_length=16, default="plan", db_default="plan")
    #: ADR-084: the seats a free trial on this plan includes; NULL = the
    #: product's default trial seats.
    trial_seats = models.PositiveIntegerField(null=True, blank=True)
    #: ADR-084: ``optional`` / ``required`` for this plan; ``""`` = the
    #: product's own seat assignment policy.
    seat_assignment = models.CharField(
        max_length=16, blank=True, default="", db_default=""
    )

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "catalog_plan_version"
        ordering = ["plan", "-version"]
        constraints = [
            models.UniqueConstraint(fields=["plan", "version"], name="uq_plan_version"),
            models.CheckConstraint(
                condition=models.Q(included_seats__gte=0),
                name="ck_plan_version_seats_non_negative",
            ),
            models.CheckConstraint(
                condition=models.Q(max_seats__isnull=True)
                | models.Q(max_seats__gte=models.F("included_seats")),
                name="ck_plan_version_max_seats_ge_included",
            ),
            models.CheckConstraint(
                condition=models.Q(trial_days__gte=0), name="ck_plan_version_trial_days"
            ),
            models.CheckConstraint(
                condition=models.Q(seats_source__in=["plan", "product", "product_free"]),
                name="ck_plan_version_seats_source",
            ),
            models.CheckConstraint(
                condition=models.Q(trial_seats__isnull=True)
                | models.Q(trial_seats__gte=1),
                name="ck_plan_version_trial_seats",
            ),
            models.CheckConstraint(
                condition=models.Q(seat_assignment__in=["", "optional", "required"]),
                name="ck_plan_version_seat_assignment",
            ),
        ]
        indexes = [
            models.Index(fields=["plan", "published_at"], name="ix_planver_published")
        ]

    def __str__(self) -> str:  # pragma: no cover - display only
        return f"{self.plan_id} v{self.version}"

    @property
    def is_published(self) -> bool:
        return self.published_at is not None


class PlanFeature(models.Model):
    """What one plan version includes, per feature.

    A row per feature rather than boolean columns on the plan: columns cannot
    express a quota, cannot be compared across plans on a pricing page, and
    every new capability would be a migration.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)

    plan_version = models.ForeignKey(
        PlanVersion, on_delete=models.CASCADE, related_name="plan_features"
    )
    feature = models.ForeignKey(
        Feature, on_delete=models.PROTECT, related_name="plan_features"
    )
    #: ``true`` | ``50`` | ``-1`` (unlimited) | ``"priority"``. Validated
    #: against the feature's ``kind`` when the version is published.
    value = models.JSONField()

    class Meta:
        db_table = "catalog_plan_feature"
        constraints = [
            models.UniqueConstraint(
                fields=["plan_version", "feature"], name="uq_plan_feature"
            )
        ]
        indexes = [models.Index(fields=["plan_version"], name="ix_planfeature_version")]

    def __str__(self) -> str:  # pragma: no cover - display only
        return f"{self.plan_version_id}:{self.feature_id}={self.value}"


class Bundle(models.Model):
    """Composition, priced as one thing.

    Deliberately **tenant-free**, unlike the Phase 0 sketch's
    ``owner_organization`` field. A control-plane table holding a tenant
    reference reintroduces exactly the plane mixing the architecture exists
    to prevent. A custom enterprise bundle is a non-public bundle plus a
    ``ContractPrice`` for that organization - the org-scoped, RLS-protected
    side of the relationship - which is where customer-specific data belongs.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)

    code = models.CharField(max_length=64, unique=True)
    name = models.CharField(max_length=128)
    description = models.TextField(blank=True, default="")
    #: Phase 8 extension (the plan builder, where a bundle is a "plan").
    caption = models.CharField(max_length=160, blank=True, default="")
    billing_type = models.CharField(
        max_length=16,
        choices=_choices(PlanBillingType),
        default=PlanBillingType.PAID.value,
    )

    kind = models.CharField(
        max_length=16, choices=_choices(BundleKind), default=BundleKind.PREDEFINED.value
    )
    status = models.CharField(
        max_length=16,
        choices=_choices(CatalogStatus),
        default=CatalogStatus.DRAFT.value,
        db_index=True,
    )
    #: Custom bundles are invisible in public listings. Visibility, not
    #: authorisation: purchase is authorised separately.
    is_public = models.BooleanField(default=True)

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "catalog_bundle"
        ordering = ["code"]
        constraints = [
            # A custom bundle by definition is not publicly listed. Without
            # this, an enterprise package appears on the pricing page.
            models.CheckConstraint(
                condition=~models.Q(kind=BundleKind.CUSTOM.value)
                | models.Q(is_public=False),
                name="ck_custom_bundle_not_public",
            )
        ]
        indexes = [models.Index(fields=["status", "kind"], name="ix_bundle_status_kind")]

    def __str__(self) -> str:  # pragma: no cover - display only
        return f"{self.code} ({self.status})"

    @property
    def status_enum(self) -> CatalogStatus:
        return CatalogStatus(self.status)


class BundleVersion(models.Model):
    """Immutable once published, for the same reason plan versions are."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)

    bundle = models.ForeignKey(Bundle, on_delete=models.PROTECT, related_name="versions")
    version = models.PositiveIntegerField()
    published_at = models.DateTimeField(null=True, blank=True)
    effective_from = models.DateTimeField()
    effective_to = models.DateTimeField(null=True, blank=True)
    #: Phase 8 extension: trial length for a ``free_trial`` bundle (the
    #: bundle-level equivalent of ``PlanVersion.trial_days``). Part of the
    #: version's terms, so frozen at publication.
    trial_days = models.IntegerField(default=0)

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "catalog_bundle_version"
        ordering = ["bundle", "-version"]
        constraints = [
            models.UniqueConstraint(
                fields=["bundle", "version"], name="uq_bundle_version"
            )
        ]
        indexes = [
            models.Index(fields=["bundle", "published_at"], name="ix_bundlever_published")
        ]

    def __str__(self) -> str:  # pragma: no cover - display only
        return f"{self.bundle_id} v{self.version}"

    @property
    def is_published(self) -> bool:
        return self.published_at is not None


class BundleItem(models.Model):
    """One plan version granted by a bundle.

    **Plan versions, not products.** "The Full Suite includes CRM" is
    ambiguous and unpriceable; "includes CRM Professional v3" is not.

    There is no bundle-to-bundle reference here and none on ``Bundle``:
    nested bundles are not supported. Phase 0 does not require them, and
    recursion turns expansion, pricing and commission into algorithms nobody
    can explain to a customer.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)

    bundle_version = models.ForeignKey(
        BundleVersion, on_delete=models.CASCADE, related_name="items"
    )
    plan_version = models.ForeignKey(
        PlanVersion, on_delete=models.PROTECT, related_name="bundle_items"
    )
    quantity = models.IntegerField(default=1)
    #: The customer may decline this line within the bundle.
    is_optional = models.BooleanField(default=False)
    #: Names a shared seat pool, so a bundle can grant 10 seats usable across
    #: CRM and Projects rather than 10 each. Empty means per-product seats,
    #: which is the common case. Modelled now because retrofitting shared
    #: pools into a per-product seat model is a painful migration.
    seat_pool = models.CharField(max_length=64, blank=True, default="")

    class Meta:
        db_table = "catalog_bundle_item"
        constraints = [
            # A bundle granting the same plan version twice would expand into
            # two identical subscription items and bill twice.
            models.UniqueConstraint(
                fields=["bundle_version", "plan_version"], name="uq_bundle_item"
            ),
            models.CheckConstraint(
                condition=models.Q(quantity__gte=1), name="ck_bundle_item_quantity"
            ),
        ]
        indexes = [models.Index(fields=["bundle_version"], name="ix_bundleitem_version")]

    def __str__(self) -> str:  # pragma: no cover - display only
        return f"{self.bundle_version_id} -> {self.plan_version_id}"
