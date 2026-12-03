"""catalog.0019 (2026-12-03, the owner's Store review): the live catalog's
copy-paste mistakes fixed in place - and nothing else.

The migration's step is run against products seeded with the live values, then
against ones the Super Admin has already edited, which it must leave alone.
"""

from __future__ import annotations

import importlib

import pytest
from django.apps import apps

pytestmark = pytest.mark.django_db

_MIGRATION = importlib.import_module(
    "workeasy360.commercial.catalog.migrations.0019_store_content_fixes"
)

WRONG_BOOKS = (
    "WorkEasy Booking is an appointment management platform for handling "
    "bookings, schedules, and customer reservations."
)
WRONG_PROJECTS = (
    "WorkEasy Operations is a workforce management platform for managing "
    "employees, attendance, schedules, and daily operations."
)


def product(code, **fields):
    from workeasy360.commercial.catalog.models import Product

    fields.setdefault("slug", code.replace("_", "-") + "-polish")
    return Product.objects.create(code=code, **fields)


def run():
    _MIGRATION.forwards(apps, None)


def test_fixes_the_live_mistakes():
    from workeasy360.commercial.catalog.models import Plan, Product, ProductCategory

    ProductCategory.objects.get_or_create(name="Project Management")
    ProductCategory.objects.get_or_create(name="Projects / Operations")
    crm = product(
        "easy_crm", name="Easy CRM", store_title="Easy CRM", category="Sales / CRM"
    )
    product("easybook", name="EasyBook", tagline=WRONG_BOOKS, store_summary=WRONG_BOOKS)
    product(
        "easy_project",
        name="Easy Project",
        tagline=WRONG_PROJECTS,
        category="Projects / Operations",
        highlights=[
            "Employee Management",
            "Attendance Tracking",
            "Shift Scheduling",
            "Leave Management",
        ],
    )
    product(
        "easy_helpdesk",
        name="Easy Help Desk",
        tagline="Workeasy Helpdesk is a centralized customer support platform.",
        faqs=[{"question": "Q1. What is WorkEasy HelpDesk?", "answer": "A help desk."}],
    )
    product(
        "hrms", name="HRMS", description="## Smart HR\n\nWorkEasy360 HRMS simplifies HR."
    )
    product("lms", name="LMS", category="Project Management", highlights=[])
    Plan.objects.create(product=crm, code="easy_crm_sample_starter", name="Yearly Plan")

    run()

    got = {p.code: p for p in Product.objects.all()}
    assert got["easy_crm"].name == "WorkEasy CRM"
    assert got["easy_crm"].store_title == "WorkEasy CRM"
    assert got["easy_crm"].category == "Sales & CRM"
    assert got["easybook"].name == "WorkEasy Books"
    assert (
        "accounting" in got["easybook"].tagline
        and "appointment" not in got["easybook"].tagline
    )
    assert got["easybook"].store_summary == got["easybook"].tagline
    assert got["easy_project"].name == "WorkEasy Projects"
    assert "project management" in got["easy_project"].tagline
    assert got["easy_project"].highlights[0] == "Project Planning"
    assert got["easy_project"].category == "Projects & Operations"
    assert got["easy_helpdesk"].tagline.startswith("WorkEasy Help Desk is")
    assert got["easy_helpdesk"].faqs[0]["question"] == "Q1. What is WorkEasy Help Desk?"
    assert got["hrms"].name == "WorkEasy HRMS"
    assert "WorkEasy HRMS simplifies" in got["hrms"].description
    assert got["lms"].name == "WorkEasy Learn"
    assert got["lms"].category == "Learning & Training"
    assert len(got["lms"].highlights) == 4
    assert Plan.objects.get(code="easy_crm_sample_starter").name == "Quarterly Plan"

    names = set(ProductCategory.objects.values_list("name", flat=True))
    assert "Project Management" not in names
    assert "Projects / Operations" not in names
    assert {"Projects & Operations", "Learning & Training", "Sales & CRM"} <= names


def test_leaves_the_super_admins_own_edits_alone():
    from workeasy360.commercial.catalog.models import Product

    product("easybook", name="Books Pro", tagline="Our own words.")
    product("lms", name="LMS", category="Education", highlights=["Ours"])

    run()

    got = {p.code: p for p in Product.objects.all()}
    assert got["easybook"].name == "Books Pro"
    assert got["easybook"].tagline == "Our own words."
    assert got["lms"].name == "WorkEasy Learn"
    assert got["lms"].category == "Education"
    assert got["lms"].highlights == ["Ours"]


def test_a_catalog_without_these_products_is_untouched():
    from workeasy360.commercial.catalog.models import ProductCategory

    before = sorted(ProductCategory.objects.values_list("name", flat=True))
    run()
    assert sorted(ProductCategory.objects.values_list("name", flat=True)) == before
