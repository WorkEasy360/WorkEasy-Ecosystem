"""Finish 0019's highlight fix (QA BUG-003, 2026-12-04).

0019 replaced a product's highlights only when they matched its wrong list
exactly. Production's WorkEasy Projects card still listed "Employee Management,
Attendance Tracking, Shift Scheduling" (HRMS features) after 0019 ran, so the
stored list differed from 0019's in count, order or spacing.

This step takes 0019's own ``highlights`` entries (its JSON, so no product is
named in code) and applies each one where every line the product holds is one of
the wrong lines, compared without case or surrounding spaces, in any order and
any number. A list holding any other line has been edited by the Super Admin and
is left alone. A database without these products is not touched.

The Store card no longer depends on this alone: it lists the product page's own
feature titles first (catalog.selectors.card_highlights). This step corrects the
stored value the card falls back to, and checkout's summary.
"""

import json
from pathlib import Path

from django.db import migrations

_DATA = json.loads(
    (Path(__file__).with_name("0019_store_content_fixes.json")).read_text(encoding="utf-8")
)


def _norm(line):
    return " ".join(str(line).split()).casefold()


def stale(held, wrong):
    """Whether ``held`` holds only lines from ``wrong`` (and at least one)."""
    lines = [_norm(h) for h in held or [] if str(h).strip()]
    return bool(lines) and set(lines) <= {_norm(w) for w in wrong}


def forwards(apps, schema_editor):
    Product = apps.get_model("catalog", "Product")
    for code, fields in _DATA["products"].items():
        change = fields.get("highlights")
        if not change:
            continue
        product = Product.objects.filter(code=code).first()
        if product is None or not stale(product.highlights, change["old"]):
            continue
        product.highlights = list(change["new"])
        product.save(update_fields=["highlights"])


class Migration(migrations.Migration):
    dependencies = [("catalog", "0019_store_content_fixes")]

    operations = [migrations.RunPython(forwards, migrations.RunPython.noop)]
