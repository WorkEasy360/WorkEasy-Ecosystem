"""Catalog read queries, returning DTOs.

Selectors are the catalog's contract; models are an implementation detail.
``commercial/subscriptions`` and ``commercial/provisioning`` read through
these and never touch catalog tables, so a schema change here breaks in this
module's tests rather than silently in theirs (F-6).

DTOs are frozen dataclasses rather than model instances for a second reason:
handing out a live model lets a caller save it, which would put catalog writes
outside the services that enforce immutability.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from django.db.models import Prefetch, Q

from workeasy360.commercial.catalog import seat_policy
from workeasy360.commercial.catalog.domain import (
    ACCENTS as ACCENTS,  # re-exported: the Store card's accent choices
)
from workeasy360.commercial.catalog.domain import (
    BEST_FOR as BEST_FOR,  # re-exported: the Store's "Best for" choices
)
from workeasy360.commercial.catalog.domain import (
    MANAGER_STATUS,
    publish_checklist,
)
from workeasy360.commercial.catalog.domain import (
    PRODUCT_TYPES as PRODUCT_TYPES,  # re-exported: the Store's product types
)
from workeasy360.commercial.catalog.domain import (
    VIDEO_CONTENT_TYPES as VIDEO_EXTENSION,
)
from workeasy360.contracts.enums import (
    CatalogStatus,
    FeatureKind,
    LicensingMode,
    PlanBillingType,
    PlanKind,
    ProductListing,
    ProductMediaKind,
    ProductStatus,
    ProductUpdateStatus,
)
from workeasy360.contracts.errors import CatalogValidationError

#: The customer store's one rule (ADR-051): active, published and allowed there.
_ON_CUSTOMER_STORE = Q(
    status=ProductStatus.AVAILABLE.value,
    listing=ProductListing.LISTED.value,
    customer_store_enabled=True,
)


@dataclass(frozen=True, slots=True)
class FeatureGrantDTO:
    """One feature and the value a plan version grants for it."""

    key: str
    kind: FeatureKind
    value: Any


@dataclass(frozen=True, slots=True)
class PlanVersionDTO:
    """Everything provisioning needs about a purchased plan version.

    Flattened on purpose: this is read once per subscription item during
    entitlement computation, and a DTO that required further lookups would
    turn one reconciliation into N queries.
    """

    id: UUID
    plan_id: UUID
    plan_code: str
    plan_name: str
    plan_status: CatalogStatus
    product_code: str
    product_name: str
    licensing_mode: LicensingMode
    version: int
    published_at: datetime | None
    effective_from: datetime
    effective_to: datetime | None
    included_seats: int
    max_seats: int | None
    trial_days: int
    features: tuple[FeatureGrantDTO, ...]
    #: Phase 8 extension - how the plan is sold (defaults keep older
    #: constructors valid).
    billing_type: PlanBillingType = PlanBillingType.PAID
    plan_kind: PlanKind = PlanKind.STANDARD
    #: For an add-on, the product the subscription must already hold.
    addon_for_code: str | None = None
    #: ADR-084 - ``included_seats`` above is already resolved through
    #: ``seat_policy``; these say where it came from and what a trial on this
    #: plan includes.
    seats_source: str = "plan"
    seat_origin: str = "plan"
    trial_seats: int = 50
    trial_seat_origin: str = "product_default"
    #: The product's seat assignment policy (``optional`` / ``required``).
    seat_assignment: str = "optional"

    @property
    def is_published(self) -> bool:
        return self.published_at is not None

    def feature_map(self) -> dict[str, Any]:
        return {f.key: f.value for f in self.features}


@dataclass(frozen=True, slots=True)
class BundleItemDTO:
    plan_version_id: UUID
    plan_code: str
    product_code: str
    quantity: int
    is_optional: bool
    seat_pool: str


@dataclass(frozen=True, slots=True)
class BundleVersionDTO:
    id: UUID
    bundle_id: UUID
    bundle_code: str
    bundle_name: str
    version: int
    published_at: datetime | None
    items: tuple[BundleItemDTO, ...]
    billing_type: PlanBillingType = PlanBillingType.PAID
    trial_days: int = 0


def _plan_version_queryset():
    """The one query shape used by every plan-version read.

    ``select_related`` for the two forward relations and a single prefetch
    for the features: without them, reading ten plan versions is thirty-plus
    queries, and the cost lands inside entitlement provisioning where it is
    least visible. Pinned by ``test_plan_version_lookup_is_bounded``.
    """
    from workeasy360.commercial.catalog.models import PlanFeature, PlanVersion

    return PlanVersion.objects.select_related(
        "plan", "plan__product", "plan__addon_for"
    ).prefetch_related(
        Prefetch(
            "plan_features",
            queryset=PlanFeature.objects.select_related("feature").order_by(
                "feature__key"
            ),
        )
    )


def _to_plan_version_dto(row: Any) -> PlanVersionDTO:
    # ADR-084: the product row is already joined (``select_related``), so the
    # seat resolution costs no query.
    defaults = seat_policy.product_defaults(row.plan.product)
    seats, origin = seat_policy.plan_seats(
        seats_source=row.seats_source,
        included_seats=row.included_seats,
        max_seats=row.max_seats,
        defaults=defaults,
    )
    trial, trial_origin = seat_policy.trial_seats(
        plan_trial_seats=row.trial_seats, defaults=defaults
    )
    assignment, _assignment_origin = seat_policy.plan_assignment(
        own=row.seat_assignment, defaults=defaults
    )
    return PlanVersionDTO(
        id=row.id,
        plan_id=row.plan_id,
        plan_code=row.plan.code,
        plan_name=row.plan.name,
        plan_status=CatalogStatus(row.plan.status),
        product_code=row.plan.product.code,
        product_name=row.plan.product.name,
        licensing_mode=LicensingMode(row.plan.product.licensing_mode),
        version=row.version,
        published_at=row.published_at,
        effective_from=row.effective_from,
        effective_to=row.effective_to,
        included_seats=seats,
        max_seats=row.max_seats,
        trial_days=row.trial_days,
        seats_source=row.seats_source,
        seat_origin=origin,
        trial_seats=trial,
        trial_seat_origin=trial_origin,
        seat_assignment=assignment,
        features=tuple(
            FeatureGrantDTO(
                key=pf.feature.key,
                kind=FeatureKind(pf.feature.kind),
                value=pf.value,
            )
            for pf in row.plan_features.all()
        ),
        billing_type=PlanBillingType(row.plan.billing_type),
        plan_kind=PlanKind(row.plan.kind),
        addon_for_code=row.plan.addon_for.code if row.plan.addon_for_id else None,
    )


def plan_version(plan_version_id: UUID) -> PlanVersionDTO | None:
    row = _plan_version_queryset().filter(id=plan_version_id).first()
    return _to_plan_version_dto(row) if row is not None else None


def plan_versions(plan_version_ids: list[UUID]) -> dict[UUID, PlanVersionDTO]:
    """Batch read, keyed by id.

    Batch-only because the caller is always provisioning, which holds a
    subscription's worth of ids at once. A per-id API here would read as
    innocent and produce an N+1 inside the reconciliation loop (D7).
    """
    if not plan_version_ids:
        return {}
    rows = _plan_version_queryset().filter(id__in=set(plan_version_ids))
    return {row.id: _to_plan_version_dto(row) for row in rows}


def current_plan_version(plan_code: str, *, at: datetime) -> PlanVersionDTO | None:
    """The published version of a plan in force at ``at``.

    Only published versions are candidates: a draft exists so that it can be
    reviewed before it binds anyone, and selling one would defeat that.
    """
    from django.db.models import Q

    row = (
        _plan_version_queryset()
        .filter(plan__code=plan_code, published_at__isnull=False, effective_from__lte=at)
        .filter(Q(effective_to__isnull=True) | Q(effective_to__gt=at))
        .order_by("-version")
        .first()
    )
    return _to_plan_version_dto(row) if row is not None else None


@dataclass(frozen=True, slots=True)
class TrialOfferDTO:
    """What staff configured for one product's trial (Phase 11), and whether
    the product is on sale. No defaults: a product with no configuration has no
    offer at all (``trial_offer`` returns ``None``)."""

    product_code: str
    product_name: str
    enabled: bool
    on_sale: bool
    duration_days: int
    seat_limit: int | None
    eligible_plan_codes: tuple[str, ...]
    #: ADR-078 - the eligibility and repeat rules (``domain.TRIAL_*``).
    repeat_policy: str = "never"
    repeat_after_days: int | None = None
    eligibility: str = "all_organizations"
    one_trial_per_person: bool = False


def trial_offer(product_code: str) -> TrialOfferDTO | None:
    """The trial configuration of one product, or ``None`` if it has none or
    the product does not exist. Two rows, one query."""
    from workeasy360.commercial.catalog.models import ProductTrialConfig
    from workeasy360.contracts.enums import ProductListing, ProductStatus

    row = (
        ProductTrialConfig.objects.select_related("product")
        .filter(product__code=str(product_code))
        .first()
    )
    if row is None:
        return None
    product = row.product
    return TrialOfferDTO(
        product_code=product.code,
        product_name=product.name,
        enabled=row.enabled,
        on_sale=(
            product.status == ProductStatus.AVAILABLE.value
            and product.listing == ProductListing.LISTED.value
            and product.customer_store_enabled
        ),
        duration_days=row.duration_days,
        seat_limit=row.seat_limit,
        eligible_plan_codes=tuple(row.eligible_plan_codes),
        repeat_policy=row.repeat_policy,
        repeat_after_days=row.repeat_after_days,
        eligibility=row.eligibility,
        one_trial_per_person=row.one_trial_per_person,
    )


def public_plan_version(
    product_code: str, plan_code: str, *, at: datetime
) -> PlanVersionDTO | None:
    """The version in force of a **standard, public, available** plan of this
    product - the plans a visitor can see on the public site - or ``None``.

    The same test ``marketplace_offers`` applies, so a trial can never start on
    a plan the storefront would not show.
    """
    from django.db.models import Q

    row = (
        _plan_version_queryset()
        .filter(
            plan__code=plan_code,
            plan__product__code=str(product_code),
            plan__status=CatalogStatus.AVAILABLE.value,
            plan__is_public=True,
            plan__kind=PlanKind.STANDARD.value,
            published_at__isnull=False,
            effective_from__lte=at,
        )
        .filter(Q(effective_to__isnull=True) | Q(effective_to__gt=at))
        .order_by("-version")
        .first()
    )
    return _to_plan_version_dto(row) if row is not None else None


def plan_exists(plan_id: UUID) -> bool:
    """Whether a plan with this id exists (any status)."""
    from workeasy360.commercial.catalog.models import Plan

    return Plan.objects.filter(id=plan_id).exists()


def require_plan_version(plan_version_id: UUID) -> PlanVersionDTO:
    dto = plan_version(plan_version_id)
    if dto is None:
        raise CatalogValidationError(
            f"Plan version {plan_version_id} does not exist.", field="plan_version_id"
        )
    return dto


def bundle_version(bundle_version_id: UUID) -> BundleVersionDTO | None:
    """One bundle version with its items, in two queries.

    Bundle resolution happens on the purchase path, so its query count is
    pinned by ``test_bundle_resolution_is_bounded``.
    """
    from workeasy360.commercial.catalog.models import BundleItem, BundleVersion

    row = (
        BundleVersion.objects.select_related("bundle")
        .prefetch_related(
            Prefetch(
                "items",
                queryset=BundleItem.objects.select_related(
                    "plan_version__plan__product"
                ).order_by("plan_version__plan__code"),
            )
        )
        .filter(id=bundle_version_id)
        .first()
    )
    if row is None:
        return None

    return BundleVersionDTO(
        id=row.id,
        bundle_id=row.bundle_id,
        bundle_code=row.bundle.code,
        bundle_name=row.bundle.name,
        version=row.version,
        published_at=row.published_at,
        billing_type=PlanBillingType(row.bundle.billing_type),
        trial_days=row.trial_days,
        items=tuple(
            BundleItemDTO(
                plan_version_id=item.plan_version_id,
                plan_code=item.plan_version.plan.code,
                product_code=item.plan_version.plan.product.code,
                quantity=item.quantity,
                is_optional=item.is_optional,
                seat_pool=item.seat_pool,
            )
            for item in row.items.all()
        ),
    )


def require_bundle_version(bundle_version_id: UUID) -> BundleVersionDTO:
    dto = bundle_version(bundle_version_id)
    if dto is None:
        raise CatalogValidationError(
            f"Bundle version {bundle_version_id} does not exist.",
            field="bundle_version_id",
        )
    return dto


def visible_products() -> list[dict[str, Any]]:
    """Every product, for the staff catalog screens - drafts, deprecated and
    retired included. Customers never read this: the public site and Explore
    read ``public_products`` / ``marketplace_offers`` (Phase 9 removed an
    ``include_unavailable`` switch no caller ever turned off)."""
    from workeasy360.commercial.catalog.models import Product

    return [
        product_row(p)
        for p in Product.objects.select_related("trial_config").order_by(
            "sort_order", "code"
        )
    ]


def trial_row(product: Any) -> dict[str, Any] | None:
    """One product's trial configuration as staff see it, or ``None`` when
    nothing was ever configured (no default exists). Read from the row the
    caller already joined (``select_related("trial_config")``)."""
    # A missing reverse one-to-one raises RelatedObjectDoesNotExist, which is
    # an AttributeError, so the default answers "never configured".
    config = getattr(product, "trial_config", None)
    if config is None:
        return None
    return {
        "enabled": config.enabled,
        "duration_days": config.duration_days,
        "seat_limit": config.seat_limit,
        "payment_method_required": config.payment_method_required,
        "eligible_plan_codes": list(config.eligible_plan_codes),
        "repeat_policy": config.repeat_policy,
        "repeat_after_days": config.repeat_after_days,
        "eligibility": config.eligibility,
        "one_trial_per_person": config.one_trial_per_person,
    }


#: How many lines a Store card lists.
CARD_HIGHLIGHTS = 3


def card_highlights(content: dict[str, Any]) -> list[str]:
    """The lines a Store card lists, from the same source, in the same order of
    preference, as the product page's "What you get": the feature cards' titles
    when the product has any, else its key highlights. One answer, so a card can
    never list another product's features while its page lists the right ones (QA
    BUG-003, 2026-12-04: the WorkEasy Projects card showed stale HRMS highlights
    that its page's feature cards hid)."""
    cards = [
        str(c.get("title") or "").strip()
        for c in content.get("feature_cards") or []
        if isinstance(c, dict)
    ]
    lines = [t for t in cards if t] or [
        str(h).strip() for h in content.get("highlights") or [] if str(h).strip()
    ]
    return lines[:CARD_HIGHLIGHTS]


def merchandising(product: Any) -> dict[str, Any]:
    """A product's ADR-056 store content: subcategory, tags, its three bullet
    lists and the hand-set badges. Presentation only."""
    return {
        "subcategory": product.subcategory,
        "tags": list(product.tags or []),
        "highlights": list(product.highlights or []),
        "feature_cards": list(product.feature_cards or []),
        "faqs": list(product.faqs or []),
        "benefits": list(product.benefits or []),
        "use_cases": list(product.use_cases or []),
        "setup_requirements": list(product.setup_requirements or []),
        "video_url": product.video_url,
        "video_title": product.video_title,
        "video_description": product.video_description,
        "featured": product.featured,
        "popular": product.popular,
        "badge_new": product.badge_new,
        "best_seller": product.best_seller,
        "best_for_teams": product.best_for_teams,
        "accent": product.accent,
        "product_type": product.product_type,
        "best_for": list(product.best_for or []),
        "integrations": list(product.integrations or []),
        "refund_days": product.refund_days,
    }


def product_row(product: Any) -> dict[str, Any]:
    """One product as the catalog screens show it, with its derived public
    availability (Phase 9)."""
    return {
        "id": product.id,
        "code": product.code,
        "name": product.name,
        "description": product.description,
        "status": product.status,
        "licensing_mode": product.licensing_mode,
        "sort_order": product.sort_order,
        "slug": product.slug,
        "tagline": product.tagline,
        "marketing_url": product.marketing_url,
        "listing": product.listing,
        "availability": product.availability.value,
        "category": product.category,
        "icon": product.icon,
        "trial": trial_row(product),
        # ADR-051: the Product Manager's listing and availability fields.
        "manager_status": MANAGER_STATUS[product.status_enum],
        "store_title": product.store_title,
        "store_summary": product.store_summary,
        "application_url": product.application_url,
        "documentation_url": product.documentation_url,
        "support_url": product.support_url,
        "customer_store_enabled": product.customer_store_enabled,
        "reseller_enabled": product.reseller_enabled,
        "affiliate_enabled": product.affiliate_enabled,
        "white_label_enabled": product.white_label_enabled,
        "app_links": dict(product.app_links or {}),
        # ADR-084: the product's seat defaults and assignment policy.
        **seat_policy.product_defaults(product).as_dict(),
        **merchandising(product),
        "created_at": product.created_at.isoformat() if product.created_at else None,
        "updated_at": product.updated_at.isoformat() if product.updated_at else None,
        "activated_at": product.activated_at.isoformat()
        if product.activated_at
        else None,
    }


def media_rows(product_ids: list[Any]) -> dict[str, list[dict[str, Any]]]:
    """Every listing image of these products, by product id, in display order
    (logo, banner, then screenshots by position). One query. The uploaded
    video is not an image and is not here (``product_videos``)."""
    from workeasy360.commercial.catalog.models import ProductMedia

    out: dict[str, list[dict[str, Any]]] = {str(i): [] for i in product_ids}
    if not product_ids:
        return out
    order = {"logo": 0, "banner": 1, "screenshot": 2, "video_poster": 3}
    rows = sorted(
        ProductMedia.objects.filter(product_id__in=product_ids).exclude(
            kind=ProductMediaKind.VIDEO.value
        ),
        key=lambda m: (order.get(m.kind, 9), m.sort_order, m.created_at),
    )
    for m in rows:
        out[str(m.product_id)].append(
            {
                "id": str(m.id),
                "kind": m.kind,
                "width": m.width,
                "height": m.height,
                "content_type": m.content_type,
                "size_bytes": m.size_bytes,
                "caption": m.caption,
                "alt_text": m.alt_text,
                "sort_order": m.sort_order,
            }
        )
    return out


def _sign_in_publishable(product_code: str) -> bool:
    """Whether the product's sign-in lets it be sold, by the Store's own rule.

    2026-12-02 (HRMS): publishing accepted a product whose integration was an
    ADR-074 draft - "nothing to verify yet" - while the Store, by the owner's
    sell gate (30 Nov), sells only products customers can open
    (``sign_in_ready_codes``). The product was "Published" in Super Admin and
    "Coming soon" in every Store. The checklist now asks the Store's question,
    so a product that publishes is on sale at once.

    Owner, 2026-12-02 (Booking): the Store's question **only**. The completed
    sign-in required since 18 Nov could not happen before the first sale - no
    organization can hold a product that is not on sale - so every new product
    needed a manual entitlement grant to be published. Automatic setup
    (ADR-074) has already proven the key, the addresses and the domain before
    it activates the integration. A product nobody has signed in to yet stays a
    warning on its integration readiness (``product_domains``), not a block."""
    return product_code in sign_in_ready_codes({product_code})


def publish_readiness(
    product: Any, *, overrides: dict[str, Any] | None = None
) -> list[dict[str, Any]]:
    """The publish checklist of one product row (``domain.publish_checklist``):
    its own fields (with ``overrides`` applied, for an edit not yet saved),
    whether it has a logo, and its integration's launch URL - read through the
    registry's ungated, narrow ``launch_target``."""
    from workeasy360.commercial.catalog.models import Plan, ProductMedia
    from workeasy360.platform.ecosystem import selectors as ecosystem_selectors
    from workeasy360.platform.ecosystem import sign_in_setup as ecosystem_sign_in_setup

    fields = (
        "name",
        "slug",
        "category",
        "tagline",
        "application_url",
        "app_links",
        *CHANNEL_FLAGS.values(),
    )
    values = {**{f: getattr(product, f) for f in fields}, **(overrides or {})}
    target = ecosystem_selectors.launch_target(product.code)
    links = values["app_links"] if isinstance(values["app_links"], dict) else {}
    return publish_checklist(
        name=values["name"],
        slug=values["slug"],
        category=values["category"],
        tagline=values["tagline"],
        has_logo=ProductMedia.objects.filter(
            product_id=product.id, kind=ProductMediaKind.LOGO.value
        ).exists(),
        application_url=values["application_url"],
        launch_url=target.launch_url if target is not None else "",
        status=product.status_enum,
        has_app_link=any(str(url).strip() for url in links.values()),
        return_destinations=ecosystem_selectors.has_return_destinations(product.code),
        sign_in_verified=(sign_in_ok := _sign_in_publishable(product.code)),
        sign_in_detail=""
        if sign_in_ok
        else ecosystem_sign_in_setup.connection_summary(product.code),
        has_active_plan=Plan.objects.filter(
            product_id=product.id,
            addon_for__isnull=True,
            status=CatalogStatus.AVAILABLE.value,
        ).exists(),
        channel_open=any(bool(values[flag]) for flag in CHANNEL_FLAGS.values()),
    )


def sign_in_ready_codes(codes: Any = None) -> frozenset[str]:
    """Which products customers can actually open: their WorkEasy360 sign-in
    integration is verified - ``active``, or ``suspended`` for a moment - in one
    query (``ecosystem.launchable_codes``, the launcher's own structural test).

    The owner, 30 Nov 2026: **a product is on sale only once it is**. Until then
    the Store shows it "Coming soon" - no plan, no trial, no order - and it goes
    on sale by itself the moment its integration is verified (ADR-074's
    automatic setup, or an administrator's activation). Organizations that
    already hold it keep it. ``codes`` narrows the answer; ``None`` is every
    product."""
    from workeasy360.platform.ecosystem import selectors as ecosystem_selectors

    if codes is None:
        return ecosystem_selectors.launchable_product_codes()
    return ecosystem_selectors.launchable_codes(codes)


#: Bumped by every catalog write a visitor could see (ADR-052), so the public
#: catalog's cache - keyed by it - never serves a product that was just hidden
#: or misses one that was just published.
PUBLIC_CATALOG_GENERATION_KEY = "w360:catalog:public:generation"


def public_catalog_generation() -> int:
    """The current generation (0 when unknown or the cache is unavailable)."""
    from django.core.cache import cache

    try:
        return int(cache.get(PUBLIC_CATALOG_GENERATION_KEY) or 0)
    except Exception:
        return 0


#: The channels a product may be offered through (ADR-051), by the flag that
#: opens each one.
CHANNEL_FLAGS = {
    "customer_store": "customer_store_enabled",
    "reseller": "reseller_enabled",
    "affiliate": "affiliate_enabled",
    "white_label": "white_label_enabled",
}


def channels_open(product_code: str) -> frozenset[str]:
    """The channels this product is open to (``customer_store``, ``reseller``,
    ``affiliate``, ``white_label``); empty for an unknown product. Eligibility
    only - a partner still needs its grant and capability, a customer an
    entitlement."""
    from workeasy360.commercial.catalog.models import Product

    row = (
        Product.objects.filter(code=str(product_code))
        .values(*CHANNEL_FLAGS.values())
        .first()
    )
    if row is None:
        return frozenset()
    return frozenset(name for name, column in CHANNEL_FLAGS.items() if row[column])


def product_facts_by_id(product_id: Any) -> dict[str, Any] | None:
    """``{code, name, status}`` of one product by id, or ``None``."""
    from workeasy360.commercial.catalog.models import Product

    return Product.objects.filter(id=product_id).values("code", "name", "status").first()


def application_facts(product_code: str) -> dict[str, Any] | None:
    """``{code, name, status, application_url}`` of one product by code, or
    ``None`` - what automatic sign-in setup reads (ADR-074)."""
    from workeasy360.commercial.catalog.models import Product

    return (
        Product.objects.filter(code=str(product_code))
        .values("code", "name", "status", "application_url")
        .first()
    )


def readiness_for(product_id: Any) -> list[dict[str, Any]] | None:
    """``publish_readiness`` by id, or ``None`` for no such product."""
    from workeasy360.commercial.catalog.models import Product

    product = Product.objects.filter(id=product_id).first()
    return None if product is None else publish_readiness(product)


def is_video(product_id: Any, media_id: Any) -> bool:
    """Whether this media of this product is its uploaded video."""
    from workeasy360.commercial.catalog.models import ProductMedia

    return ProductMedia.objects.filter(
        id=media_id, product_id=product_id, kind=ProductMediaKind.VIDEO.value
    ).exists()


def media_file_id(product_id: Any, media_id: Any) -> Any | None:
    """The files-platform id behind one listing image of one product, or
    ``None`` - never another product's file, whatever id is asked for."""
    from workeasy360.commercial.catalog.models import ProductMedia

    return (
        ProductMedia.objects.filter(id=media_id, product_id=product_id)
        .values_list("file_id", flat=True)
        .first()
    )


def store_products() -> list[dict[str, Any]]:
    """What a customer store may list (ADR-051): **active, published and
    allowed in the customer store**. Being listed here grants nothing: using a
    product still needs an entitlement, made only by a trial or a purchase."""
    from workeasy360.commercial.catalog.models import Product

    return [
        product_row(p)
        for p in Product.objects.filter(_ON_CUSTOMER_STORE)
        .select_related("trial_config")
        .order_by("sort_order", "code")
    ]


def video_embed(url: Any) -> dict[str, str] | None:
    """A stored product video as a page plays it (``domain.video_embed``)."""
    from workeasy360.commercial.catalog.domain import video_embed as embed

    return embed(url)


def media_url(slug: str, media_id: Any) -> str:
    """The public address of one listing image of a Store product."""
    return f"/api/v1/public/products/{slug}/media/{media_id}"


def product_videos(product_ids: list[Any]) -> dict[str, dict[str, Any]]:
    """The uploaded video of each of these products that has one, by product
    id (2026-11-04). One query."""
    from workeasy360.commercial.catalog.models import ProductMedia

    if not product_ids:
        return {}
    return {
        str(m.product_id): {
            "id": str(m.id),
            "content_type": m.content_type,
            "size_bytes": m.size_bytes,
            "extension": VIDEO_EXTENSION.get(m.content_type, "mp4"),
        }
        for m in ProductMedia.objects.filter(
            product_id__in=product_ids, kind=ProductMediaKind.VIDEO.value
        )
    }


def video_url(slug: str, video: dict[str, Any]) -> str:
    """The public address of a Store product's uploaded video. It ends in the
    file's extension, so a CDN in front caches it as the video it is."""
    return f"/api/v1/public/products/{slug}/videos/{video['id']}.{video['extension']}"


def _on_the_store() -> Any:
    """The products the customer Store shows - exactly ``public_products``'
    rule: listed and on sale, or announced "Coming soon" (2026-12-02: an
    announced product shows its logo, banner, screenshots and video too)."""
    from django.db.models import Q

    return Q(product__customer_store_enabled=True) & (
        Q(
            product__status=ProductStatus.AVAILABLE.value,
            product__listing=ProductListing.LISTED.value,
        )
        | Q(
            product__listing=ProductListing.COMING_SOON.value,
            product__status__in=[
                ProductStatus.DRAFT.value,
                ProductStatus.AVAILABLE.value,
            ],
        )
    )


def public_video_file_id(slug: str, media_id: Any, extension: str) -> Any | None:
    """The file behind a Store product's uploaded video - only a product on
    the customer Store, only its video, only at its own extension - or
    ``None``."""
    from workeasy360.commercial.catalog.models import ProductMedia

    row = (
        ProductMedia.objects.filter(
            _on_the_store(),
            id=media_id,
            kind=ProductMediaKind.VIDEO.value,
            product__slug=str(slug),
        )
        .values_list("file_id", "content_type")
        .first()
    )
    if row is None or VIDEO_EXTENSION.get(row[1]) != extension:
        return None
    return row[0]


def public_media_file_id(slug: str, media_id: Any) -> Any | None:
    """The file behind one listing image of a product **on the customer
    Store** (ADR-053), or ``None`` - a draft, private or withdrawn product's
    images are not public, whatever id is asked for."""
    from workeasy360.commercial.catalog.models import ProductMedia

    return (
        ProductMedia.objects.filter(
            _on_the_store(),
            id=media_id,
            kind__in=[
                ProductMediaKind.LOGO.value,
                ProductMediaKind.BANNER.value,
                ProductMediaKind.SCREENSHOT.value,
                ProductMediaKind.VIDEO_POSTER.value,
            ],
            product__slug=str(slug),
        )
        .values_list("file_id", flat=True)
        .first()
    )


def promotable_products(*, at: Any, channel: str = "affiliate") -> list[dict[str, Any]]:
    """What an affiliate may promote (ADR-053) - or, with another ``channel``,
    what a reseller or white-label partner may ask to sell (ADR-055): Store
    products open to that channel, each with its sellable plans and its
    approved listing content. Read-only: nothing here lets a partner change
    the catalog."""
    column = CHANNEL_FLAGS[channel]
    rows = [p for p in store_products() if p[column]]
    plans = sellable_plans([p["code"] for p in rows], at=at)
    media = media_rows([p["id"] for p in rows])
    return [
        {
            "code": p["code"],
            "name": p["name"],
            "slug": p["slug"],
            "tagline": p["tagline"],
            "summary": p["store_summary"] or p["tagline"],
            "description": p["description"],
            "category": p["category"],
            "icon": p["icon"],
            "plans": [
                {"plan_code": v["plan_code"], "plan_name": v["plan_name"]}
                for v in plans
                if v["product_code"] == p["code"]
            ],
            "media": [
                {**m, "url": media_url(p["slug"], m["id"])} for m in media[str(p["id"])]
            ],
        }
        for p in rows
    ]


def update_row(u: Any, *, slug: str) -> dict[str, Any]:
    """One product update as staff and partners read it (ADR-054)."""
    return {
        "id": str(u.id),
        "kind": u.kind,
        "slug": u.slug,
        "title": u.title,
        "summary": u.summary,
        "body": u.body,
        "banner_id": str(u.banner_id) if u.banner_id else None,
        "banner_url": media_url(slug, u.banner_id) if u.banner_id else None,
        "landing_url": u.landing_url,
        "status": u.status,
        "page_path": f"/products/{slug}/updates/{u.slug}",
        "published_at": u.published_at.isoformat() if u.published_at else None,
        "archived_at": u.archived_at.isoformat() if u.archived_at else None,
        "created_at": u.created_at.isoformat() if u.created_at else None,
        "updated_at": u.updated_at.isoformat() if u.updated_at else None,
    }


def product_updates(product_id: Any) -> list[dict[str, Any]]:
    """Every update of one product, for staff: drafts first, then newest."""
    from workeasy360.commercial.catalog.models import Product, ProductUpdate

    slug = Product.objects.filter(id=product_id).values_list("slug", flat=True).first()
    if slug is None:
        return []
    order = {"draft": 0, "published": 1, "archived": 2}
    rows = sorted(
        ProductUpdate.objects.filter(product_id=product_id),
        key=lambda u: (
            order.get(u.status, 9),
            -(u.published_at or u.created_at).timestamp(),
        ),
    )
    return [update_row(u, slug=slug) for u in rows]


def published_updates(product_codes: list[str]) -> dict[str, list[dict[str, Any]]]:
    """The published updates of these products, newest first, by product code.
    One query."""
    from workeasy360.commercial.catalog.models import ProductUpdate

    out: dict[str, list[dict[str, Any]]] = {c: [] for c in product_codes}
    if not product_codes:
        return out
    for u in (
        ProductUpdate.objects.filter(
            product__code__in=product_codes, status=ProductUpdateStatus.PUBLISHED.value
        )
        .select_related("product")
        .order_by("-published_at", "id")
    ):
        out[u.product.code].append(update_row(u, slug=u.product.slug))
    return out


def linkable_update(update_id: Any, *, product_code: str) -> Any | None:
    """A published update of ``product_code`` that a new link may name, or
    ``None``."""
    from workeasy360.commercial.catalog.models import ProductUpdate

    return ProductUpdate.objects.filter(
        id=update_id,
        product__code=product_code,
        status=ProductUpdateStatus.PUBLISHED.value,
    ).first()


def public_update(slug: str, update_slug: str) -> dict[str, Any] | None:
    """A published update of a product **on the customer Store**, for its
    public page - or ``None``: a draft, archived or private one is not public."""
    from workeasy360.commercial.catalog.models import ProductUpdate

    u = (
        ProductUpdate.objects.filter(
            product__slug=str(slug),
            slug=str(update_slug),
            status=ProductUpdateStatus.PUBLISHED.value,
            product__status=ProductStatus.AVAILABLE.value,
            product__listing=ProductListing.LISTED.value,
            product__customer_store_enabled=True,
        )
        .select_related("product")
        .first()
    )
    if u is None:
        return None
    row = update_row(u, slug=u.product.slug)
    for internal in ("status", "archived_at", "created_at", "updated_at", "banner_id"):
        row.pop(internal)
    return {
        **row,
        "product": {
            "code": u.product.code,
            "name": u.product.name,
            "slug": u.product.slug,
            "tagline": u.product.tagline,
        },
    }


def update_page_path(update_id: Any) -> str | None:
    """The public page of a published update, or ``None`` once it is not."""
    from workeasy360.commercial.catalog.models import ProductUpdate

    row = (
        ProductUpdate.objects.filter(
            id=update_id, status=ProductUpdateStatus.PUBLISHED.value
        )
        .values("slug", "product__slug")
        .first()
    )
    return f"/products/{row['product__slug']}/updates/{row['slug']}" if row else None


def product_presentations(codes: list[str]) -> dict[str, dict[str, str]]:
    """How each of these products draws a card: name, slug, tagline, category,
    icon. One query, for the app directory (which renders a card per product)."""
    from workeasy360.commercial.catalog.models import Product

    if not codes:
        return {}
    return {
        row["code"]: row
        for row in Product.objects.filter(code__in=set(codes)).values(
            "code", "name", "slug", "tagline", "category", "icon"
        )
    }


def resolve_product_and_plan(product_code: str, plan_code: str | None) -> tuple[Any, Any]:
    """Resolve a product code (and optionally one of its plans) to ids.

    For a caller that holds a *code* from an operator and must store a
    reference. Raises ``CatalogValidationError`` - one shape for "no such
    product", "no such plan" and "that plan belongs to another product", so
    the caller learns nothing beyond "not that".
    """
    from workeasy360.commercial.catalog.models import Plan, Product
    from workeasy360.contracts.errors import CatalogValidationError

    product_id = (
        Product.objects.filter(code=product_code).values_list("id", flat=True).first()
    )
    if product_id is None:
        raise CatalogValidationError("No such product.", field="product_code")
    if not plan_code:
        return product_id, None
    plan_id = (
        Plan.objects.filter(code=plan_code, product_id=product_id)
        .values_list("id", flat=True)
        .first()
    )
    if plan_id is None:
        raise CatalogValidationError("No such plan for that product.", field="plan_code")
    return product_id, plan_id


def sellable_plans(product_codes: list[str], *, at: Any) -> list[dict[str, Any]]:
    """Live, published plan versions of the given products - for a price list.

    Each row carries the plan version id a purchase command takes. Draft,
    retired and unpublished versions are excluded, so a price list cannot
    offer what ``purchase_plan`` would refuse.
    """
    from django.db.models import Q

    from workeasy360.commercial.catalog.models import PlanVersion
    from workeasy360.contracts.enums import CatalogStatus

    if not product_codes:
        return []
    rows = (
        PlanVersion.objects.filter(
            plan__product__code__in=product_codes,
            plan__status=CatalogStatus.AVAILABLE.value,
            published_at__isnull=False,
            effective_from__lte=at,
        )
        .filter(Q(effective_to__isnull=True) | Q(effective_to__gt=at))
        .select_related("plan", "plan__product")
        .order_by("plan__product__code", "plan__code", "-version")
    )
    seen: set[Any] = set()
    result: list[dict[str, Any]] = []
    for row in rows:
        if row.plan_id in seen:
            continue
        seen.add(row.plan_id)
        result.append(
            {
                "plan_version_id": row.id,
                "plan_id": row.plan_id,
                "plan_code": row.plan.code,
                "plan_name": row.plan.name,
                "product_code": row.plan.product.code,
                "product_name": row.plan.product.name,
                "version": row.version,
                "trial_days": row.trial_days,
                **seat_policy.seat_terms(row, row.plan.product),
            }
        )
    return result


# --- Phase 8 extension: the plan builder and the marketplace -----------------


def _version_row(v: Any, product: Any = None) -> dict[str, Any]:
    return {
        "id": str(v.id),
        "version": v.version,
        "published_at": v.published_at.isoformat() if v.published_at else None,
        "effective_from": v.effective_from.isoformat(),
        "effective_to": v.effective_to.isoformat() if v.effective_to else None,
        "max_seats": v.max_seats,
        "trial_days": v.trial_days,
        # ADR-084: resolved seats and where they come from.
        **seat_policy.seat_terms(v, product),
        "features": {pf.feature.key: pf.value for pf in v.plan_features.all()},
    }


def plan_listing(*, product_code: str | None = None) -> list[dict[str, Any]]:
    """Every plan with its versions - the plan builder's "product packages".
    Three queries whatever the number of plans."""
    from workeasy360.commercial.catalog.models import Plan, PlanFeature, PlanVersion

    plans = Plan.objects.select_related("product", "addon_for").prefetch_related(
        Prefetch(
            "versions",
            queryset=PlanVersion.objects.order_by("-version").prefetch_related(
                Prefetch(
                    "plan_features",
                    queryset=PlanFeature.objects.select_related("feature"),
                )
            ),
        )
    )
    if product_code:
        plans = plans.filter(product__code=product_code)
    return [
        {
            "id": str(p.id),
            "code": p.code,
            "name": p.name,
            "caption": p.caption,
            "description": p.description,
            "status": p.status,
            "is_public": p.is_public,
            "sort_order": p.sort_order,
            "billing_type": p.billing_type,
            "kind": p.kind,
            "renewal_rule": p.renewal_rule,
            "change_rule": p.change_rule,
            "included_usage": dict(p.included_usage or {}),
            "recommended": p.product.recommended_plan_id == p.id,
            "product": {
                "id": str(p.product_id),
                "code": p.product.code,
                "name": p.product.name,
            },
            "addon_for": {"id": str(p.addon_for_id), "code": p.addon_for.code}
            if p.addon_for_id
            else None,
            "versions": [_version_row(v, p.product) for v in p.versions.all()],
        }
        for p in plans.order_by(
            "product__sort_order", "product__code", "sort_order", "code"
        )[:500]
    ]


def bundle_listing() -> list[dict[str, Any]]:
    """Every bundle with its versions and items - the plan builder's "plans"."""
    from workeasy360.commercial.catalog.models import Bundle, BundleItem, BundleVersion

    bundles = Bundle.objects.prefetch_related(
        Prefetch(
            "versions",
            queryset=BundleVersion.objects.order_by("-version").prefetch_related(
                Prefetch(
                    "items",
                    queryset=BundleItem.objects.select_related(
                        "plan_version__plan__product"
                    ).order_by("plan_version__plan__product__code"),
                )
            ),
        )
    )
    return [
        {
            "id": str(b.id),
            "code": b.code,
            "name": b.name,
            "caption": b.caption,
            "description": b.description,
            "status": b.status,
            "is_public": b.is_public,
            "kind": b.kind,
            "billing_type": b.billing_type,
            "versions": [
                {
                    "id": str(v.id),
                    "version": v.version,
                    "published_at": v.published_at.isoformat()
                    if v.published_at
                    else None,
                    "effective_to": v.effective_to.isoformat()
                    if v.effective_to
                    else None,
                    "trial_days": v.trial_days,
                    "items": [
                        {
                            "plan_version_id": str(i.plan_version_id),
                            "plan_code": i.plan_version.plan.code,
                            "plan_name": i.plan_version.plan.name,
                            "plan_version": i.plan_version.version,
                            "product_code": i.plan_version.plan.product.code,
                            "product_name": i.plan_version.plan.product.name,
                            "quantity": i.quantity,
                            "is_optional": i.is_optional,
                        }
                        for i in v.items.all()
                    ],
                }
                for v in b.versions.all()
            ],
        }
        for b in bundles.order_by("code")[:500]
    ]


def public_features(product_codes: list[str]) -> dict[str, list[dict[str, str]]]:
    """The public features of these products - names and descriptions a partner
    may mention (ADR-054) - by product code. One query."""
    from workeasy360.commercial.catalog.models import Feature

    out: dict[str, list[dict[str, str]]] = {c: [] for c in product_codes}
    for f in (
        Feature.objects.filter(product__code__in=product_codes, is_public=True)
        .select_related("product")
        .order_by("name")
    ):
        out[f.product.code].append(
            {"key": f.key, "name": f.name, "description": f.description}
        )
    return out


def standard_plans_in_force(product_id: UUID, *, at: datetime) -> list[dict[str, Any]]:
    """A product's standard, unretired plans with the version a customer buys at
    ``at`` (else the newest, for a plan with none in force yet): what the Super
    Admin's plan warnings compare (QA round 1, 2026-12-04)."""
    from workeasy360.commercial.catalog.models import Plan, PlanVersion
    from workeasy360.contracts.enums import CatalogStatus, PlanKind

    plans = list(
        Plan.objects.filter(
            product_id=product_id,
            addon_for__isnull=True,
            kind=PlanKind.STANDARD.value,
        )
        .exclude(status=CatalogStatus.RETIRED.value)
        .select_related("product")
    )
    if not plans:
        return []
    chosen: dict[Any, tuple[Any, bool]] = {}
    for row in PlanVersion.objects.filter(plan__in=plans).order_by("plan_id", "-version"):
        in_force = (
            row.published_at is not None
            and row.effective_from <= at
            and (row.effective_to is None or row.effective_to > at)
        )
        held = chosen.get(row.plan_id)
        if held is None or (in_force and not held[1]):
            chosen[row.plan_id] = (row, in_force)
    out = []
    for plan in plans:
        if plan.id not in chosen:
            continue
        version = chosen[plan.id][0]
        out.append(
            {
                "code": plan.code,
                "name": plan.name,
                "billing_type": plan.billing_type,
                "plan_version_id": version.id,
                "trial_days": version.trial_days,
                **seat_policy.seat_terms(version, plan.product),
            }
        )
    return out


def features_for_product(product_id: UUID) -> list[dict[str, Any]]:
    from workeasy360.commercial.catalog.models import Feature

    return [
        {
            "id": str(f.id),
            "key": f.key,
            "name": f.name,
            "kind": f.kind,
            "unit": f.unit,
            "default_value": f.default_value,
            "enum_ordering": f.enum_ordering,
            "is_public": f.is_public,
            "description": f.description,
        }
        for f in Feature.objects.filter(product_id=product_id).order_by("key")
    ]


def marketplace_offers(*, at: Any) -> dict[str, list[dict[str, Any]]]:
    """What a customer can buy right now: *public, available* plans and
    bundles of sellable, **listed** products, each at its version in force.
    Draft, private, grandfathered and retired offers are never listed, and
    neither is a bundle any of whose products is no longer on sale or no
    longer listed (Phase 9) - the same set a self-serve order accepts."""
    from django.db.models import Q

    from workeasy360.commercial.catalog.models import BundleVersion, PlanVersion
    from workeasy360.contracts.enums import ProductListing, ProductStatus

    in_force = Q(published_at__isnull=False, effective_from__lte=at) & (
        Q(effective_to__isnull=True) | Q(effective_to__gt=at)
    )
    plan_rows = (
        PlanVersion.objects.filter(in_force)
        .filter(
            plan__status=CatalogStatus.AVAILABLE.value,
            plan__is_public=True,
            plan__product__status=ProductStatus.AVAILABLE.value,
            plan__product__listing=ProductListing.LISTED.value,
            plan__product__customer_store_enabled=True,
        )
        .select_related("plan", "plan__product", "plan__addon_for")
        .order_by(
            "plan__product__sort_order", "plan__sort_order", "plan__code", "-version"
        )
    )
    plan_rows = list(plan_rows)
    bundle_rows = list(
        BundleVersion.objects.filter(in_force)
        .filter(bundle__status=CatalogStatus.AVAILABLE.value, bundle__is_public=True)
        .select_related("bundle")
        .prefetch_related("items__plan_version__plan__product")
        .order_by("bundle__code", "-version")
    )
    # Owner, 30 Nov 2026: nothing is sold that customers could not open - a
    # product whose WorkEasy360 sign-in is not verified has no offer here, so
    # no self-serve order, cart or trial can name it (``orders._target``).
    ready = sign_in_ready_codes(
        {v.plan.product.code for v in plan_rows}
        | {i.plan_version.plan.product.code for bv in bundle_rows for i in bv.items.all()}
    )
    plans: list[dict[str, Any]] = []
    seen: set[Any] = set()
    for v in plan_rows:
        if v.plan_id in seen or v.plan.product.code not in ready:
            continue
        seen.add(v.plan_id)
        plans.append(
            {
                "plan_version_id": str(v.id),
                "plan_code": v.plan.code,
                "name": v.plan.name,
                "caption": v.plan.caption,
                "description": v.plan.description,
                "billing_type": v.plan.billing_type,
                "kind": v.plan.kind,
                "addon_for": v.plan.addon_for.code if v.plan.addon_for_id else None,
                "product_code": v.plan.product.code,
                "product_name": v.plan.product.name,
                "product_slug": v.plan.product.slug,
                "max_seats": v.max_seats,
                "trial_days": v.trial_days,
                # ADR-084: resolved through the one seat policy.
                **seat_policy.seat_terms(v, v.plan.product),
                "recommended": v.plan.product.recommended_plan_id == v.plan_id,
                "sort_order": v.plan.sort_order,
                # ADR-065: what the Store's plan cards state - how the plan
                # renews and the usage it includes each month.
                "renewal_rule": v.plan.renewal_rule,
                "included_usage": dict(v.plan.included_usage or {}),
            }
        )
    bundles: list[dict[str, Any]] = []
    seen = set()
    for bv in bundle_rows:
        if bv.bundle_id in seen:
            continue
        seen.add(bv.bundle_id)
        products = [i.plan_version.plan.product for i in bv.items.all()]
        if not products or any(
            p.status != ProductStatus.AVAILABLE.value
            or p.listing != ProductListing.LISTED.value
            or not p.customer_store_enabled
            or p.code not in ready
            for p in products
        ):
            # A bundle that would sell a withdrawn or private product is not
            # an offer, whatever its own status says.
            continue
        bundles.append(
            {
                "bundle_version_id": str(bv.id),
                "bundle_code": bv.bundle.code,
                "name": bv.bundle.name,
                "caption": bv.bundle.caption,
                "description": bv.bundle.description,
                "billing_type": bv.bundle.billing_type,
                "trial_days": bv.trial_days,
                "includes": [
                    {
                        "product_code": i.plan_version.plan.product.code,
                        "product_name": i.plan_version.plan.product.name,
                        "plan_name": i.plan_version.plan.name,
                        "quantity": i.quantity,
                    }
                    for i in bv.items.all()
                ],
            }
        )
    return {"plans": plans, "bundles": bundles}


def store_page_slug(product_code: str) -> str | None:
    """The slug of ``product_code``'s Store page (``/store/product/<slug>``),
    or ``None`` when the Store does not sell it: listed, available and allowed
    on the customer Store - the same rule as :func:`public_products`, so a link
    built from it never lands on a missing page. One query."""
    from workeasy360.commercial.catalog.models import Product
    from workeasy360.contracts.enums import ProductListing, ProductStatus

    slug = (
        Product.objects.filter(
            code=product_code,
            listing=ProductListing.LISTED.value,
            status=ProductStatus.AVAILABLE.value,
            customer_store_enabled=True,
        )
        .values_list("slug", flat=True)
        .first()
    )
    return str(slug) if slug else None


def public_products() -> list[dict[str, Any]]:
    """The products a visitor may see (Phase 9): listed ones on sale and
    announced ones marked coming soon, in display order, each with its public
    features. Two queries whatever the catalog's size. Private, draft,
    deprecated and retired products are never returned."""
    from django.db.models import Prefetch, Q

    from workeasy360.commercial.catalog.models import Feature, Product
    from workeasy360.contracts.enums import ProductListing, ProductStatus

    rows = (
        Product.objects.filter(
            Q(
                listing=ProductListing.LISTED.value,
                status=ProductStatus.AVAILABLE.value,
            )
            | Q(
                listing=ProductListing.COMING_SOON.value,
                status__in=[ProductStatus.DRAFT.value, ProductStatus.AVAILABLE.value],
            ),
            # ADR-051: "Customer Store: Not allowed" keeps it off every
            # customer-facing listing.
            customer_store_enabled=True,
        )
        .select_related("trial_config")
        .prefetch_related(
            Prefetch(
                "features",
                queryset=Feature.objects.filter(is_public=True).order_by("name"),
                to_attr="public_features",
            )
        )
        .order_by("sort_order", "code")
    )
    rows = list(rows)
    ready = sign_in_ready_codes({p.code for p in rows})

    def shown(p: Any) -> str:
        # Owner, 30 Nov 2026: on sale only once customers can open it; until
        # its sign-in is verified it is announced "Coming soon".
        value = p.availability.value
        return "coming_soon" if value == "available" and p.code not in ready else value

    return [
        {
            "code": p.code,
            "slug": p.slug,
            "name": p.name,
            "tagline": p.tagline,
            "description": p.description,
            "marketing_url": p.marketing_url,
            "availability": shown(p),
            "sign_in_ready": p.code in ready,
            "category": p.category,
            "icon": p.icon,
            **merchandising(p),
            "activated_at": p.activated_at.isoformat() if p.activated_at else None,
            "trial_config": trial_row(p),
            "features": [
                {"name": f.name, "description": f.description} for f in p.public_features
            ],
        }
        for p in rows
    ]


def product_facts(codes: list[str]) -> dict[str, dict[str, Any]]:
    """``{code: {name, description, status, trial}}`` for these products, where
    ``trial`` is ``{"enabled", "days"}`` or ``None``. Two queries at most."""
    from workeasy360.commercial.catalog.models import Product

    if not codes:
        return {}
    out: dict[str, dict[str, Any]] = {}
    for p in Product.objects.filter(code__in=set(codes)).select_related("trial_config"):
        config = getattr(p, "trial_config", None)
        out[p.code] = {
            "name": p.name,
            "description": p.description,
            "status": p.status,
            "trial": (
                {"enabled": config.enabled, "days": config.duration_days}
                if config is not None
                else None
            ),
        }
    return out


def product_counts(*, start: Any, end: Any) -> dict[str, int]:
    """For the Super Admin dashboard: the products that are not retired and
    existed by ``end`` (``total``), those on sale now (``available``), and how
    many were added in ``[start, end)``."""
    from django.db.models import Count, Q

    from workeasy360.commercial.catalog.models import Product
    from workeasy360.contracts.enums import ProductStatus

    counts = Product.objects.exclude(status=ProductStatus.RETIRED.value).aggregate(
        total=Count("id", filter=Q(created_at__lt=end)),
        available=Count("id", filter=Q(status=ProductStatus.AVAILABLE.value)),
        added=Count("id", filter=Q(created_at__gte=start, created_at__lt=end)),
    )
    return {key: int(value or 0) for key, value in counts.items()}


def products_by_codes(codes: Any) -> dict[str, dict[str, Any]]:
    """These products as the catalog screens show them, by code - one query
    (ADR-063: a partner's customer page links each product it holds)."""
    from workeasy360.commercial.catalog.models import Product

    wanted = sorted({str(c) for c in codes if c})
    if not wanted:
        return {}
    return {
        p.code: product_row(p)
        for p in Product.objects.filter(code__in=wanted).select_related("trial_config")
    }


def product_names(codes: list[str]) -> dict[str, str]:
    """Display names by product code (one query)."""
    from workeasy360.commercial.catalog.models import Product

    if not codes:
        return {}
    return dict(Product.objects.filter(code__in=set(codes)).values_list("code", "name"))


def store_counts() -> dict[str, int]:
    """For the Super Admin Store dashboard (ADR-056): products by Product
    Manager status and listing, and plans on sale. Two queries."""
    from django.db.models import Count, Q

    from workeasy360.commercial.catalog.models import Plan, Product
    from workeasy360.contracts.enums import ProductListing, ProductStatus

    products = Product.objects.aggregate(
        published=Count(
            "id",
            filter=Q(
                status=ProductStatus.AVAILABLE.value, listing=ProductListing.LISTED.value
            ),
        ),
        draft=Count("id", filter=Q(status=ProductStatus.DRAFT.value)),
        coming_soon=Count("id", filter=Q(listing=ProductListing.COMING_SOON.value)),
        archived=Count(
            "id",
            filter=Q(
                status__in=[ProductStatus.DEPRECATED.value, ProductStatus.RETIRED.value]
            ),
        ),
        total=Count("id"),
    )
    plans = Plan.objects.aggregate(
        active=Count("id", filter=Q(status=CatalogStatus.AVAILABLE.value)),
        draft=Count("id", filter=Q(status=CatalogStatus.DRAFT.value)),
    )
    return {
        **{f"products_{k}": int(v or 0) for k, v in products.items()},
        **{f"plans_{k}": int(v or 0) for k, v in plans.items()},
    }


def search_products(term: str, *, limit: int = 5) -> list[dict[str, str]]:
    """Products by name or code, for the Admin console's search."""
    from workeasy360.commercial.catalog.models import Product

    rows = Product.objects.filter(
        Q(name__icontains=term) | Q(code__icontains=term)
    ).order_by("sort_order", "code")[: max(1, min(limit, 25))]
    return [{"id": str(row.id), "name": row.name, "code": row.code} for row in rows]


def plan_rules(plan_code: str) -> dict[str, Any] | None:
    """A plan's renewal and change rules and included usage. Unknown plan: ``None``."""
    from workeasy360.commercial.catalog.models import Plan

    return (
        Plan.objects.filter(code=plan_code)
        .values("renewal_rule", "change_rule", "included_usage")
        .first()
    )


def renewal_rules_of(plan_codes: Any) -> dict[str, str]:
    """The renewal rule of each of these plans. A plan not found is simply absent."""
    from workeasy360.commercial.catalog.models import Plan

    return dict(
        Plan.objects.filter(code__in=set(plan_codes)).values_list("code", "renewal_rule")
    )


def included_usage_of(plan_codes: Any) -> dict[str, int]:
    """What these plans include each month, added up per meter."""
    from workeasy360.commercial.catalog.models import Plan

    totals: dict[str, int] = {}
    for usage in Plan.objects.filter(code__in=list(plan_codes)).values_list(
        "included_usage", flat=True
    ):
        for meter, units in (usage or {}).items():
            if isinstance(units, int) and not isinstance(units, bool) and units > 0:
                totals[str(meter)] = totals.get(str(meter), 0) + units
    return totals


def product_role_for(product_code: str, organization_roles: Any) -> str:
    """The product role a member with ``organization_roles`` gets in this
    product (ADR-078): the product's policy over the platform default. One
    query; an unknown product answers from the platform default."""
    from workeasy360.commercial.catalog.domain import resolve_product_role
    from workeasy360.commercial.catalog.models import Product

    stored = (
        Product.objects.filter(code=str(product_code))
        .values_list("role_policy", flat=True)
        .first()
    )
    return resolve_product_role(stored, organization_roles)


def role_policy_row(product: Any) -> dict[str, Any]:
    """What staff see: the stored overrides and the policy in force."""
    from workeasy360.commercial.catalog.domain import (
        ORGANIZATION_ROLE_ORDER,
        effective_role_policy,
    )

    return {
        "custom": dict(product.role_policy or {}),
        "effective": effective_role_policy(product.role_policy),
        "organization_roles": list(ORGANIZATION_ROLE_ORDER),
    }


def role_policy_of_product(product_id: Any) -> dict[str, Any] | None:
    """``role_policy_row`` of one product by id, or ``None``."""
    from workeasy360.commercial.catalog.models import Product

    product = Product.objects.filter(id=product_id).first()
    return role_policy_row(product) if product is not None else None
