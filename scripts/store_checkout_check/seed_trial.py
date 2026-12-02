"""ADR-080 browser check: a 14-day trial on EasyBook Professional (the Store
check's seed sells EasyBook but offers no trial). Scratch databases only."""

import os

import django

django.setup()

from workeasy360.commercial.catalog import selectors as catalog_selectors  # noqa: E402
from workeasy360.commercial.catalog import services as catalog  # noqa: E402
from workeasy360.platform.authz.control_plane import (  # noqa: E402
    acting_scope,
    platform_context,
)
from workeasy360.platform.identity.models import User  # noqa: E402

admin = User.objects.get(email=os.environ["PLATFORM_SUPERADMIN_EMAIL"])
sctx = platform_context(user_id=admin.id)
with acting_scope(sctx):
    product = {p["code"]: p for p in catalog_selectors.visible_products()}["easybook"]
    catalog.configure_product_trial(
        sctx,
        product_id=product["id"],
        enabled=True,
        duration_days=14,
        seat_limit=None,
        payment_method_required=False,
        eligible_plan_codes=["easybook_professional"],
    )
print("TRIAL configured on easybook")
