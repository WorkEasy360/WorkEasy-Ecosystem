"""Store content fixes (2026-12-03, the owner's Store review).

The live catalog carried copy-paste mistakes that the Store, the product
pages and the User Admin dashboard all show:

* EasyBook (accounting) said "WorkEasy Booking is an appointment management
  platform..."; Easy Project (project management) said "WorkEasy Operations is
  a workforce management platform..." and listed workforce highlights.
* The product names mixed four conventions ("Easy CRM", "EasyBook", "Booking",
  "HRMS", "LMS"...). They are now one: WorkEasy CRM, WorkEasy Books, WorkEasy
  Projects, WorkEasy Help Desk, WorkEasy Booking, WorkEasy HRMS, WorkEasy
  Learn - the names the products' own descriptions already used.
* Easy CRM's quarterly-priced plan was named "Yearly Plan".
* LMS sat in "Project Management", next to "Projects / Operations": two
  project categories with one product each, neither of them right for LMS.

Every change is guarded by the exact value it replaces, keyed by product code
(the table is ``0019_store_content_fixes.json`` beside this file):
a value the Super Admin has since edited is left alone, and a database without
these products (a fresh install, the test database) is not touched at all.
Presentation only - nothing that grants, prices or bills reads these fields
(``Product.name`` is a display name; codes identify products everywhere).
"""

import json
from pathlib import Path

from django.db import migrations

#: The replacements, as data: which product's field held which wrong value and
#: what replaces it. Kept out of the code so no code here names a product (the
#: catalog's architecture rule); the step below is the same for any product.
_DATA = json.loads((Path(__file__).with_suffix(".json")).read_text(encoding="utf-8"))

_TEXT_FIELDS = ("tagline", "store_summary", "description")


def _respell(value, pairs):
    if isinstance(value, str):
        for old, new in pairs:
            value = value.replace(old, new)
        return value
    if isinstance(value, list):
        return [_respell(v, pairs) for v in value]
    if isinstance(value, dict):
        return {k: _respell(v, pairs) for k, v in value.items()}
    return value


def _ensure_category(ProductCategory, name):
    if not ProductCategory.objects.filter(name__iexact=name).exists():
        last = ProductCategory.objects.order_by("-sort_order").first()
        ProductCategory.objects.create(
            name=name, sort_order=(last.sort_order + 1) if last else 0
        )


def forwards(apps, schema_editor):
    Product = apps.get_model("catalog", "Product")
    ProductCategory = apps.get_model("catalog", "ProductCategory")
    Plan = apps.get_model("catalog", "Plan")

    retired = _DATA["retire_category_when_empty"]
    moved_out_of_retired = False
    for code, fields in _DATA["products"].items():
        product = Product.objects.filter(code=code).first()
        if product is None:
            continue
        changed = []
        for field, change in fields.items():
            old, new = change["old"], change["new"]
            if getattr(product, field) == old:
                setattr(product, field, new)
                changed.append(field)
                if field == "category":
                    _ensure_category(ProductCategory, new)
                    moved_out_of_retired = moved_out_of_retired or old == retired
                if field == "name" and product.store_title == old:
                    # The Store title repeated the old name: one name everywhere.
                    product.store_title = new
                    changed.append("store_title")
        pairs = [(p["old"], p["new"]) for p in _DATA["spellings"].get(code, [])]
        if pairs:
            for field in (*_TEXT_FIELDS, "faqs"):
                value = getattr(product, field)
                respelled = _respell(value, pairs)
                if respelled != value:
                    setattr(product, field, respelled)
                    changed.append(field)
        if changed:
            product.save(update_fields=sorted(set(changed)))

    for change in _DATA["categories"]:
        old, new = change["old"], change["new"]
        using = Product.objects.filter(category=old)
        if not using.exists():
            continue
        target = ProductCategory.objects.filter(name__iexact=new).first()
        source = ProductCategory.objects.filter(name=old).first()
        if target is None and source is not None:
            source.name = new
            source.save(update_fields=["name"])
        else:
            _ensure_category(ProductCategory, new)
            if source is not None:
                source.delete()
        using.update(category=new)

    # The duplicate project category: gone once its one product moved to its
    # own category and nothing else uses it.
    if moved_out_of_retired and not Product.objects.filter(category=retired).exists():
        ProductCategory.objects.filter(name=retired).delete()

    for code, change in _DATA["plans"].items():
        Plan.objects.filter(code=code, name=change["old"]).update(name=change["new"])


class Migration(migrations.Migration):
    dependencies = [
        ("catalog", "0018_product_page_content"),
    ]

    operations = [
        migrations.RunPython(forwards, migrations.RunPython.noop),
    ]
