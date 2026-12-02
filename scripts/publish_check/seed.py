"""Publish/Store browser check (2026-12-02): two products on top of the Store
check's seed (``scripts/store_domain_check/prepare.py``). Scratch databases only.

- ``hr_desk`` "HR Desk": published (available, listed) with an active plan but no
  WorkEasy360 sign-in - the state HRMS was in.
- ``field_notes`` "Field Notes": a complete draft with an active plan and no
  sign-in, for Publish to refuse with the exact requirement.

Logos are uploaded by the browser check itself, through the admin API.
"""

import django

django.setup()

from workeasy360.commercial.catalog.models import Plan, Product  # noqa: E402

for code, name, slug, status, listing, category in (
    ("hr_desk", "HR Desk", "hr-desk", "available", "listed", "HR"),
    ("field_notes", "Field Notes", "field-notes", "draft", "hidden", "Operations"),
):
    product, _ = Product.objects.update_or_create(
        code=code,
        defaults={
            "name": name,
            "slug": slug,
            "status": status,
            "listing": listing,
            "category": category,
            "tagline": f"{name} for growing teams.",
            "description": f"**{name}** keeps your team's work in one place.",
            "application_url": f"https://{slug}.workeasy360.com",
            "customer_store_enabled": True,
            "sort_order": 50,
        },
    )
    Plan.objects.get_or_create(
        product=product,
        code=f"{code}_team",
        defaults={"name": "Team", "status": "available", "is_public": True},
    )
    print("SEEDED", code, product.id)
