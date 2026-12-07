"""Phase 10 architecture: the reseller and white-label consoles reuse what exists.

The brief froze the architecture and forbade a second copy of any of it: no
partner *type* (Reseller, White-label and Affiliate are labels computed from
capability grants), no second identity, pricing, entitlement or commission
system, and no new brand or domain model. These tests read the source and the
model registry, so a later change that quietly adds one fails here rather than
in review.
"""

from __future__ import annotations

import ast
import itertools
import re
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[2]
PACKAGE = BACKEND / "workeasy360"
FRONTEND_SRC = BACKEND.parent / "frontend" / "src"
COMMERCIAL = PACKAGE / "commercial"


def _python_sources(root: Path = PACKAGE):
    for path in sorted(root.rglob("*.py")):
        if "migrations" in path.parts or "__pycache__" in path.parts:
            continue
        if "tests" in path.parts or path.name.startswith("test_"):
            continue
        yield path


def _frontend_sources():
    for path in sorted(FRONTEND_SRC.rglob("*")):
        if path.suffix not in {".ts", ".tsx"} or ".test." in path.name:
            continue
        yield path


def _rel(path: Path) -> str:
    return path.relative_to(BACKEND.parent).as_posix()


def _imports(path: Path) -> set[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"))
    found: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            found.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            found.add(node.module)
            found.update(f"{node.module}.{alias.name}" for alias in node.names)
    return found


def _classes(root: Path):
    for path in _python_sources(root):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, ast.ClassDef):
                yield path, node


# --- no partner type ----------------------------------------------------------


FORBIDDEN_NAMES = re.compile(
    r"\b(partner_type|PartnerType|PARTNER_TYPE|ResellerPartner|WhiteLabelPartner|"
    r"AffiliatePartner|reseller_partner|white_label_partner|affiliate_partner|"
    r"is_reseller|is_white_label|is_affiliate)\b"
)


def test_no_partner_type_or_kind_of_partner_in_the_backend():
    hits = [
        f"{_rel(p)}: {m.group(0)}"
        for p in _python_sources()
        for m in FORBIDDEN_NAMES.finditer(p.read_text(encoding="utf-8"))
    ]
    assert not hits, hits


def test_no_partner_type_or_kind_of_partner_in_the_frontend():
    hits = [
        f"{_rel(p)}: {m.group(0)}"
        for p in _frontend_sources()
        for m in FORBIDDEN_NAMES.finditer(p.read_text(encoding="utf-8"))
    ]
    assert not hits, hits


def test_the_partner_account_has_no_column_that_classifies_it():
    from workeasy360.commercial.partners.models import PartnerAccount

    classifying = {"type", "kind", "tier", "category", "program", "channel", "model"}
    names = {f.name for f in PartnerAccount._meta.get_fields()}
    assert not names & classifying, names & classifying


def test_no_model_or_class_is_named_for_a_kind_of_partner():
    pattern = re.compile(r"^(Reseller|WhiteLabel|Affiliate)\w*$")
    hits = [
        f"{_rel(path)}: {node.name}"
        for path, node in _classes(PACKAGE)
        if pattern.match(node.name)
    ]
    assert not hits, hits


@pytest.mark.parametrize(
    "held",
    [
        combo
        for size in range(0, 4)
        for combo in itertools.combinations(
            ("reseller", "white_label", "affiliate"), size
        )
    ],
    ids=lambda combo: "+".join(combo) or "none",
)
def test_any_combination_of_labels_is_possible_on_one_account(held):
    """The labels are a pure function of the capabilities held, so every subset
    of them is reachable - there is no combination a partner 'type' forbids."""
    from workeasy360.commercial.partners import capabilities

    keys: set[str] = set()
    for label in held:
        keys.add(sorted(capabilities.experience_keys(label))[0])
    shown = {e["key"] for e in capabilities.experience_labels(keys)}
    assert shown == set(held)


def test_a_label_can_be_lost_without_touching_the_others():
    from workeasy360.commercial.partners import capabilities

    every = set()
    for label in (
        capabilities.RESELLER,
        capabilities.WHITE_LABEL,
        capabilities.AFFILIATE,
    ):
        every |= capabilities.experience_keys(label)
    without_white_label = every - capabilities.experience_keys(capabilities.WHITE_LABEL)
    shown = {e["key"] for e in capabilities.experience_labels(without_white_label)}
    assert shown == {"reseller", "affiliate"}


# --- the frozen models ---------------------------------------------------------------


def _model_names(module: str) -> set[str]:
    path = COMMERCIAL / module / "models.py"
    return {
        node.name
        for node in ast.parse(path.read_text(encoding="utf-8")).body
        if isinstance(node, ast.ClassDef)
    }


def test_the_partner_models_are_the_frozen_set():
    assert _model_names("partners") == {
        "PartnerAccount",
        "PartnerCapabilityGrant",
        "PartnerMember",
        "PartnerOrganizationLink",
        "PartnerProductGrant",
        "PartnerBrand",
        "PartnerDomain",
        "PartnerOwnerInvite",
        "PartnerLogoUpload",
        # The complete reseller + white-label setup (ADR-042): business facts and
        # contact records. tests/partner_setup pins what they may never become.
        "PartnerProfile",
        "PartnerContact",
        # The partner business control panel (ADR-045): the sub-partner
        # relationship and per-product presentation. tests/partner_panel pins
        # what they may never become.
        "PartnerHierarchyLink",
        "PartnerProductSetting",
        # The final partner menu (ADR-046): API keys, translations and read-state.
        "PartnerApiKey",
        "PartnerTranslation",
        "PartnerNotificationRead",
        "PartnerNotificationState",
        # The partner upgrade (ADR-049): the one workflow record an Affiliate ->
        # Reseller / White-label request needed. tests/partner_upgrade pins what
        # it may never become (no kind of partner, no grant, no amount).
        "PartnerUpgradeRequest",
        # ADR-053: the set-up fee setting.
        "PartnerProgramFee",
        # ADR-057 (2026-11-03): the helpdesk, payout details and withdrawals.
        "PartnerTicket",
        "PartnerTicketMessage",
        "PartnerCannedResponse",
        "PartnerPayoutMethod",
        "PartnerWithdrawalRequest",
        # The Admin Panel programme (ADR-060): KYC is a record beside the partner's status,
        # with its own requirements, documents, decisions and access log.
        "KycRequirement",
        "PartnerKyc",
        "PartnerKycDocument",
        "PartnerKycDecision",
        "PartnerKycDocumentAccess",
        # ADR-054: which products a partner may promote (a permission, not a
        # kind of partner; tests/affiliate_products pins it).
        "PartnerPromotionGrant",
        # ADR-055: a partner's request to promote a product - a workflow record
        # that grants nothing (tests/store_console pins what it does).
        "PartnerPromotionRequest",
        # ADR-056: Super Admin's bounds on a selling partner's own price - a
        # boundary, never a price (tests/store_upgrade pins what it allows).
        "SellingPriceRange",
        # ADR-062: a staff member's guest view of one partner - a record of
        # who looked and why, not a kind of partner (tests/guest_login pins it).
        "PartnerGuestSession",
    }


def test_no_new_brand_or_domain_model_exists_anywhere():
    """Branding and domains are PartnerBrand and PartnerDomain. The white-label
    console is a view of them, not a table of its own."""
    found = {
        node.name
        for path in PACKAGE.rglob("models.py")
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
        if isinstance(node, ast.ClassDef)
        and re.search(r"Brand|Domain|WhiteLabel", node.name)
    }
    assert found == {
        "PartnerBrand",
        "PartnerDomain",
        # ADR-070: proof that a *product registration's* hostnames belong to
        # its owner, before codes or logout tokens are sent there. Not
        # branding and not a white-label host: it resolves no tenant and
        # serves nothing; it only gates what the ecosystem may send where.
        "ProductDomain",
        "ProductDomainStatus",
        "ProductDomainMethod",
    }, found


def test_the_commission_and_pricing_models_are_the_frozen_set():
    assert _model_names("commissions") == {
        "ReferralCode",
        "Referral",
        "CommissionRule",
        "CommissionAccrual",
        "Payout",
        "PayoutLine",
        # ADR-053: the partner discount off list (a versioned rule, like
        # CommissionRule) and the partner's own grouping of its links.
        "MarginRule",
        "ReferralCampaign",
        # ADR-054: the referral programme's one-row policy (window, revoked links).
        "ReferralPolicy",
    }
    assert _model_names("pricing") == {
        "PriceBook",
        "PlanPrice",
        "PriceTier",
        "ContractPrice",
        # ADR-058: Super Admin coupons and their uses (a control-plane table).
        "Coupon",
        "CouponRedemption",
    }


def test_phase_10_added_no_table_only_columns_to_the_owner_invitation():
    """One additive migration, in one app, that adds columns, a constraint and an
    index - never a model, never a drop, never a data rewrite."""
    migration = (
        COMMERCIAL / "partners" / "migrations" / "0003_owner_invite_claim.py"
    ).read_text(encoding="utf-8")
    operations = [
        name
        for name in re.findall(r"migrations\.(\w+)\(", migration)
        if name != "swappable_dependency"  # a dependency, not an operation
    ]
    assert operations, "no operations found"
    assert set(operations) <= {"AddField", "AddConstraint", "AddIndex", "AlterField"}, (
        operations
    )
    for app in (
        "commissions",
        "pricing",
        "provisioning",
        "subscriptions",
        "billing",
        "catalog",
    ):
        newest = sorted((COMMERCIAL / app / "migrations").glob("0*.py"))[-1].name
        assert "owner" not in newest and "phase10" not in newest, (app, newest)


# --- no second identity, pricing, entitlement or commission system -----------------------


def test_no_second_identity_system():
    """People are ``identity.User`` and nothing else: no partner, customer or
    owner user model, no password field outside identity, and only identity
    writes a password (an emailed link *completes* an account through
    ``identity.lifecycle``)."""
    forbidden = re.compile(
        r"^(Partner|Customer|Owner|Reseller|Agency)(User|Login|Credential|Identity)$"
    )
    assert not [n.name for _p, n in _classes(COMMERCIAL) if forbidden.match(n.name)]

    for path in PACKAGE.rglob("models.py"):
        if "identity" in path.parts:
            continue
        text = path.read_text(encoding="utf-8")
        assert not re.search(r"^\s+password\s*=\s*models\.", text, re.M), _rel(path)

    writers = {
        _rel(p)
        for p in _python_sources()
        if re.search(r"\.set_password\(|make_password\(", p.read_text(encoding="utf-8"))
    }
    outside = {w for w in writers if "/identity/" not in w and "self_service" not in w}
    assert not outside, outside
    assert not any("commercial" in w for w in writers), writers


def test_the_owner_activation_uses_identity_and_notifications_and_writes_no_hash():
    source = (COMMERCIAL / "partners" / "activation.py").read_text(encoding="utf-8")
    imported = _imports(COMMERCIAL / "partners" / "activation.py")
    assert "workeasy360.platform.identity.lifecycle" in imported or "lifecycle" in source
    assert "check_new_password" in source, "the platform's own password policy"
    assert "complete_with_password" in source, "identity's own writer"
    assert "notify_account" in source, "the existing notification path"
    assert not re.search(r"set_password|make_password|\.password\s*=", source)
    assert "User.objects.create" not in source


def test_there_is_one_price_function():
    definitions = [
        _rel(path)
        for path in _python_sources()
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
        if isinstance(node, ast.FunctionDef) and node.name == "resolve_price"
    ]
    assert definitions == ["backend/workeasy360/commercial/pricing/resolution.py"], (
        definitions
    )


def test_partners_and_the_console_read_and_write_prices_only_through_pricing():
    for area in ("partners", "controlplane", "commissions"):
        for path in _python_sources(COMMERCIAL / area):
            imported = _imports(path)
            direct = [
                m
                for m in imported
                if m.startswith("workeasy360.commercial.pricing.models")
            ]
            assert not direct, f"{_rel(path)} opens pricing tables: {direct}"
    # The one place a partner's own price is written names the pricing service.
    source = (COMMERCIAL / "partners" / "services.py").read_text(encoding="utf-8")
    assert "pricing.publish_price(" in source


def test_no_second_entitlement_writer():
    """Only ``commercial/provisioning`` writes entitlements (import-linter
    contract A10). Asserted again for the modules this phase added or grew."""
    phase_10 = [
        *_python_sources(COMMERCIAL / "partners"),
        *_python_sources(COMMERCIAL / "commissions"),
        *_python_sources(COMMERCIAL / "pricing"),
        *(
            COMMERCIAL / "controlplane" / n
            for n in ("partner_console.py", "partner_detail.py", "reseller_setup.py")
        ),
    ]
    for path in phase_10:
        hits = [
            m
            for m in _imports(path)
            if m.startswith("workeasy360.platform.entitlements")
            and (".services" in m or ".models" in m or ".writers" in m)
        ]
        assert not hits, f"{_rel(path)} writes entitlements: {hits}"


def test_the_commission_ledger_is_written_only_by_the_ledger_modules():
    writers = {
        p.name
        for p in _python_sources(COMMERCIAL)
        if re.search(
            r"CommissionAccrual\.objects\.(create|bulk_create)|CommissionAccrual\(",
            p.read_text(encoding="utf-8"),
        )
        and p.name != "models.py"
    }
    assert writers == {"accrual.py", "ledger.py"}, writers
    # Assigning a partner's commission appends a *rule* version; it never touches the ledger.
    rules = (COMMERCIAL / "commissions" / "rules.py").read_text(encoding="utf-8")
    assert "CommissionAccrual" not in rules


def test_the_partner_commission_assignment_delegates_to_the_one_rule_engine():
    rules = (COMMERCIAL / "commissions" / "rules.py").read_text(encoding="utf-8")
    body = rules[rules.index("def assign_partner_commission") :]
    assert "create_rule_version(" in body
    domain = (COMMERCIAL / "commissions" / "domain.py").read_text(encoding="utf-8")
    assert domain.count("def select_rule") == 1


def test_the_consoles_do_not_open_another_modules_tables():
    """The F-6 rule, asserted for exactly the modules this phase added or grew."""
    for name in ("partner_console.py", "partner_detail.py", "reseller_setup.py"):
        imported = _imports(COMMERCIAL / "controlplane" / name)
        models = [m for m in imported if ".models" in m and "workeasy360" in m]
        assert not models, f"{name}: {models}"


# --- no product-domain functionality -------------------------------------------------------


def test_commercial_code_imports_no_product():
    hits = [
        f"{_rel(p)}: {m}"
        for p in _python_sources(COMMERCIAL)
        for m in _imports(p)
        if m.startswith("workeasy360.products")
    ]
    assert not hits, hits


def test_the_frontend_phase_10_screens_import_no_product_code():
    hits = []
    for path in _frontend_sources():
        text = path.read_text(encoding="utf-8")
        if not re.search(
            r"controlplane/(PartnerConsole|AddReseller|ResellerTabs|WhiteLabel|BrandPreview|PartnerCustomers)|AcceptOwnerInvitation",
            _rel(path),
        ):
            continue
        hits += [
            f"{_rel(path)}: {m}"
            for m in re.findall(r"from \"@/features/(?:products|crm|books)\S*\"", text)
        ]
    assert not hits, hits


def test_phase_10_leaves_the_legacy_catalog_alone():
    """D-022 stays deferred. This phase reads the catalog through its selectors
    and adds no catalog migration itself.

    The migration list below is no longer Phase 10's own boundary alone: Phase
    11 legitimately added ``0004`` (per-product presentation and trial
    configuration - category, icon, ``ProductTrialConfig``), through the
    catalog's own services, not through anything in ``controlplane``. The
    import check above is what actually protects D-022; the list here is kept
    as a second, cheap tripwire and updated deliberately each time a phase
    that owns the catalog extends it.
    """
    for name in ("partner_console.py", "partner_detail.py", "reseller_setup.py"):
        touched = {
            m
            for m in _imports(COMMERCIAL / "controlplane" / name)
            if m.startswith("workeasy360.commercial.catalog")
        }
        opened = {
            m
            for m in touched
            if m != "workeasy360.commercial.catalog" and not m.endswith(".selectors")
        }
        assert not opened, (name, opened)
    migrations = sorted(
        p.name for p in (COMMERCIAL / "catalog" / "migrations").glob("0*.py")
    )
    assert migrations == [
        "0001_initial.py",
        "0002_plan_builder.py",
        "0003_product_presentation.py",
        "0004_product_category_icon_trial_config.py",
        # ADR-051: the Product Manager's listing columns and ProductMedia, added
        # through the catalog's own services (tests/product_manager pins them).
        "0005_product_manager.py",
        # ADR-054: one new table (ProductUpdate) - no catalog row is rewritten.
        "0006_product_updates.py",
        # ADR-056: presentation columns (merchandising, recommended plan) with
        # database defaults - no catalog row is rewritten (tests/store_upgrade).
        "0007_store_merchandising.py",
        # 2026-11-04 product video: one column with a database default
        # (Product.video_url) and a choices-only kind - no catalog row is
        # rewritten (tests/portal_store, tests/product_manager).
        "0008_product_video.py",
        "0009_product_media_video.py",
        # 2026-11-04 marketplace: four presentation columns with database
        # defaults (product type, best for, integrations, Best Seller).
        "0010_marketplace_filters.py",
        # ADR-058: one nullable presentation column (Product.refund_days).
        "0011_product_refund_days.py",
        "0012_app_links_and_plan_rules.py",
        # ADR-065: one presentation column with a database default
        # (Product.setup_requirements) - no catalog row is rewritten
        # (tests/store_domain).
        "0013_product_setup_requirements.py",
        # ADR-068: two presentation columns with database defaults
        # (Product.video_title, video_description) and the video thumbnail's
        # media kind (a choices change, no SQL) - no catalog row is rewritten
        # (tests/product_publisher).
        "0014_product_video_details.py",
        # 2026-11-16: one new table (ProductCategory, the Super Admin's category
        # list) seeded from the old fixed list and the categories in use - no
        # catalog row is rewritten (tests/product_categories).
        "0015_product_categories.py",
        # ADR-078: the trial's eligibility and repeat rules (four columns with
        # database defaults - the old rule: anyone, once - and two checks) and
        # the product's default-role policy (one column, default {} = the
        # platform default) - no catalog row is rewritten (tests/auto_trial).
        "0016_trial_and_role_policy.py",
        # ADR-079 (Store redesign): two presentation columns with database
        # defaults (Product.best_for_teams, Product.accent) - no catalog row is
        # rewritten (tests/portal_store/test_store_redesign_cards.py).
        "0017_store_card_accent_and_teams.py",
        "0018_product_page_content.py",
        # 2026-12-03 Store review: presentation values only (names, taglines,
        # one plan name, one category), each guarded by the exact value it
        # replaces and keyed by product code - nothing that grants, prices or
        # bills reads them; a database without those products is not touched.
        "0019_store_content_fixes.py",
        # ADR-082 (QA round 1, BUG-003): presentation values only - replaces a
        # product's card highlights only when every line it holds is one of
        # 0019's known-wrong lines (case- and spacing-insensitive); a list a
        # Super Admin edited is left alone. No schema change; reverse is a
        # no-op (tests/qa_round1/test_card_highlights.py).
        "0020_card_highlights_loose_fix.py",
        # ADR-084: each product's seat defaults (50 / 50 / 50, assignment
        # optional) and a plan version's seat source, trial seats and
        # assignment policy - every column with a db_default, so the old
        # release still inserts. Reverse drops them.
        "0021_seat_policy.py",
        # ADR-084: the accidental one-seat standard plan versions follow their
        # product's default (seats_source only; the stored 1 stays for the
        # reverse). Plans priced per user, capped, add-ons and plans named
        # for one person are kept (catalog/seat_backfill.py).
        "0022_correct_one_seat_plans.py",
    ]
