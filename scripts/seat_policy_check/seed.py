"""Seed for the seat policy before/after check (ADR-084), written by the code
that is running it - on purpose the **base** release (``seats-before``), so the
data carries exactly the one-seat records the old code produced:

- Easy CRM gets a "Team" plan drafted the way the old Product Publisher drafted
  every plan card nobody opened "Advanced plan settings" on - no seat number,
  so the model default of **1** - priced at INR 999.00 a month, with a 14-day
  free trial on it;
- "Acme Seats Ltd", created through onboarding by its owner, with an
  Administrator and three Members;
- the owner starts the Easy CRM trial: the old code gives the organization a
  pool of one seat, and seats the owner in it - "1 of 1", nobody else can open.

Scratch databases only. Every password is ``CHECK_PASSWORD``.
"""

# ruff: noqa: S105, S106, E402

import json
import os
import uuid

import django

django.setup()

from workeasy360.commercial.catalog import selectors as catalog_selectors
from workeasy360.commercial.catalog import services as catalog
from workeasy360.commercial.pricing import services as pricing
from workeasy360.commercial.subscriptions import trials
from workeasy360.contracts.enums import (
    BillingInterval,
    CatalogStatus,
    OrganizationStatus,
    PriceBookChannel,
)
from workeasy360.contracts.values.money import CurrencyCode
from workeasy360.contracts.values.tenant import TenantContext
from workeasy360.platform.authz import services as authz
from workeasy360.platform.authz.control_plane import acting_scope, platform_context
from workeasy360.platform.identity import lifecycle
from workeasy360.platform.identity.models import User
from workeasy360.platform.onboarding import services as onboarding
from workeasy360.platform.organizations import projection
from workeasy360.platform.organizations.models import Membership, Organization
from workeasy360.platform.tenancy.context import tenant_context
from workeasy360.platform.tenancy.db import organization_db_scope, tenant_db_scope
from workeasy360.platform.tenancy.unscoped import unscoped_access

PASSWORD = os.environ["CHECK_PASSWORD"]
STAFF = os.environ["PLATFORM_SUPERADMIN_EMAIL"]
PRODUCT = "easy_crm"
PLAN = "easy_crm_team"
REASON = "seat policy check seed"

admin = User.objects.get(email=STAFF)
sctx = platform_context(user_id=admin.id)


def person(email: str, name: str) -> User:
    with unscoped_access(reason=REASON, module="seed"):
        user = User.objects.filter(email=email).first()
        if user is None:
            user = User.objects.create_user(email=email, password=None)
            lifecycle.complete_with_password(
                user, PASSWORD, full_name=name, activate=True
            )
        return user


def owner_ctx(org_id, user_id) -> TenantContext:
    with unscoped_access(reason=REASON, module="seed"), organization_db_scope(org_id):
        membership = Membership.unscoped.get(organization_id=org_id, user_id=user_id)
    return TenantContext(
        organization_id=org_id,
        membership_id=membership.id,
        user_id=user_id,
        organization_status=OrganizationStatus.ACTIVE,
    )


def add_member(org_id, email: str, name: str, role: str) -> User:
    user = person(email, name)
    with unscoped_access(reason=REASON, module="seed"), organization_db_scope(org_id):
        organization = Organization.objects.get(id=org_id)
        membership = Membership(
            organization_id=org_id,
            user_id=user.id,
            status="active",
            member_type="internal",
        )
        membership.save()
        with acting_scope(
            TenantContext(
                organization_id=org_id, membership_id=membership.id, user_id=user.id
            )
        ):
            authz.replace_system_role(
                organization_id=org_id, membership_id=membership.id, role_key=role
            )
        projection.sync_access_for_membership(
            user_id=user.id, membership=membership, organization=organization
        )
    authz.bump_permission_version(org_id)
    return user


# --- the plan, as the old Product Publisher drafted it: no seat number ---------
with acting_scope(sctx):
    book = pricing.create_price_book(
        sctx,
        code="direct_inr",
        name="Direct INR",
        currency=CurrencyCode.INR,
        channel=PriceBookChannel.DIRECT,
    )
    product = {p["code"]: p for p in catalog_selectors.visible_products()}[PRODUCT]
    plan = catalog.create_plan(
        sctx, product_id=product["id"], code=PLAN, name="Team", caption="For teams"
    )
    catalog.set_plan_status(sctx, plan_id=plan.id, status=CatalogStatus.AVAILABLE)
    # No included_seats: whatever the release's own default is.
    version = catalog.draft_plan_version(sctx, plan_id=plan.id, features={}, trial_days=0)
    catalog.publish_plan_version(sctx, plan_version_id=version.id)
    pricing.publish_price(
        sctx,
        price_book_id=book.id,
        plan_version_id=version.id,
        interval=BillingInterval.MONTHLY,
        amount_minor=99900,
    )
    catalog.configure_product_trial(
        sctx,
        product_id=product["id"],
        enabled=True,
        duration_days=14,
        eligible_plan_codes=[PLAN],
    )

# --- the organization ---------------------------------------------------------
owner = person("owner@acme-seats.dev", "Asha Owner")
org_id = onboarding.create_organization(
    user_id=owner.id, name="Acme Seats Ltd"
).organization_id
add_member(org_id, "admin@acme-seats.dev", "Arun Admin", "admin")
for email, name in (
    ("neha@acme-seats.dev", "Neha Sharma"),
    ("ravi@acme-seats.dev", "Ravi Verma"),
    ("meera@acme-seats.dev", "Meera Iyer"),
):
    add_member(org_id, email, name, "member")

ctx = owner_ctx(org_id, owner.id)
with tenant_context(ctx), tenant_db_scope(ctx):
    trial = trials.start_product_trial(
        ctx, product_code=PRODUCT, plan_code=PLAN, idempotency_key=uuid.uuid4().hex
    )
    print("TRIAL", trial.id, "seats", getattr(trial, "seats", "?"))

with unscoped_access(reason=REASON, module="seed"), organization_db_scope(org_id):
    slug = Organization.objects.get(id=org_id).slug
print(
    "IDS",
    json.dumps(
        {
            "slug": slug,
            "org_id": str(org_id),
            "product_id": str(product["id"]),
            "plan_version_id": str(version.id),
        }
    ),
)
