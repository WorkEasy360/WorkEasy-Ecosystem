"""QA round 1 check's own data (2026-12-04), after scripts/store_domain_check's seed,
written by the working tree's own services wherever one exists. Scratch databases only.

What production showed the QA team, reproduced on the scratch database:
- BUG-001: a "Trial Plan" sold as an ordinary no-cost plan (status active, no trial
  end) - here WorkEasy Books gains one, so the Super Admin's product page warns;
- BUG-004: 10,000 AI tokens included each month, nothing used, no credits bought -
  the live AI-token rate's monthly allowance is set to 10,000;
- BUG-006: a quarterly price that is cheaper as a sticker but dearer per month than a
  yearly one - Easy CRM gains a quarterly price of 7,500.00 (2,500.00 a month)
  against WorkEasy Books' 24,000.00 a year (2,000.00 a month).
"""

# ruff: noqa: S105, S106

import json
import os

import django

django.setup()

from django.utils import timezone  # noqa: E402

from workeasy360.commercial.catalog import selectors as catalog_selectors  # noqa: E402
from workeasy360.commercial.catalog import services as catalog  # noqa: E402
from workeasy360.commercial.catalog.models import Plan  # noqa: E402
from workeasy360.commercial.pricing import services as pricing  # noqa: E402
from workeasy360.commercial.pricing.models import PriceBook  # noqa: E402
from workeasy360.commercial.wallets.models import UsageRate  # noqa: E402
from workeasy360.contracts.enums import BillingInterval, CatalogStatus  # noqa: E402
from workeasy360.platform.authz.control_plane import (  # noqa: E402
    acting_scope,
    platform_context,
)
from workeasy360.platform.identity.models import User  # noqa: E402

admin = User.objects.get(email=os.environ["PLATFORM_SUPERADMIN_EMAIL"])
sctx = platform_context(user_id=admin.id)
out = {}

with acting_scope(sctx):
    book = PriceBook.objects.get(code="direct_inr")
    by_code = {p["code"]: p for p in catalog_selectors.visible_products()}

    # BUG-001: the "Trial Plan" as production sells it - no cost, no trial days.
    plan = catalog.create_plan(
        sctx,
        product_id=by_code["easybook"]["id"],
        code="easybook_trial_plan",
        name="Trial Plan",
        caption="QA round 1 check plan",
    )
    catalog.set_plan_status(sctx, plan_id=plan.id, status=CatalogStatus.AVAILABLE)
    version = catalog.draft_plan_version(
        sctx, plan_id=plan.id, features={}, included_seats=25, trial_days=0
    )
    catalog.publish_plan_version(sctx, plan_version_id=version.id)
    pricing.publish_price(
        sctx,
        price_book_id=book.id,
        plan_version_id=version.id,
        interval=BillingInterval.MONTHLY,
        amount_minor=0,
    )
    out["easybook_id"] = str(by_code["easybook"]["id"])

    # BUG-006: a quarterly sticker below a yearly one, dearer per month. Every Easy
    # CRM plan that is on sale gets the quarterly price, so "from" is 7,500.00.
    crm_plans = Plan.objects.filter(
        product_id=by_code["easy_crm"]["id"], status=CatalogStatus.AVAILABLE.value
    )
    for crm_plan in crm_plans:
        live = catalog_selectors.current_plan_version(crm_plan.code, at=timezone.now())
        if live is None:
            continue
        pricing.publish_price(
            sctx,
            price_book_id=book.id,
            plan_version_id=live.id,
            interval=BillingInterval.QUARTERLY,
            amount_minor=7_500_00,
        )
    out["crm_plans_priced"] = crm_plans.count()

    # BUG-004: 10,000 AI tokens included every month (production's figure).
    changed = UsageRate.objects.filter(
        effective_to__isnull=True, meter=UsageRate.Meter.AI_TOKENS
    ).update(included_units=10_000)
    out["ai_rates"] = changed

catalog.refresh_public_catalog()
print("QA " + json.dumps(out))
