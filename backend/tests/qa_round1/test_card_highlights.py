"""QA BUG-003 (2026-12-04): one rule for a Store card's lines, and the migration
that finishes 0019's exact-match highlight fix."""

from __future__ import annotations

import importlib

from workeasy360.commercial.catalog.selectors import card_highlights

fix = importlib.import_module(
    "workeasy360.commercial.catalog.migrations.0020_card_highlights_loose_fix"
)

HRMS = [
    "Employee Management",
    "Attendance Tracking",
    "Shift Scheduling",
    "Leave Management",
]


def test_feature_cards_come_first_then_highlights_three_at_most():
    assert card_highlights(
        {"feature_cards": [], "highlights": ["A", " ", "B", "C", "D"]}
    ) == ["A", "B", "C"]
    assert card_highlights(
        {
            "feature_cards": [{"title": "X"}, {"title": ""}, "junk", {"title": "Y"}],
            "highlights": ["A"],
        }
    ) == ["X", "Y"]
    assert card_highlights({}) == []


def test_the_migration_takes_only_lists_made_of_the_wrong_lines():
    # Three of the four, another order, other spacing and case: still the wrong list.
    assert fix.stale(
        ["Shift  Scheduling", "employee management ", "Attendance Tracking"], HRMS
    )
    assert fix.stale(HRMS, HRMS)
    # Any line of the Super Admin's own: left alone.
    assert not fix.stale(["Employee Management", "Project Planning"], HRMS)
    assert not fix.stale([], HRMS)
    assert not fix.stale(["  "], HRMS)
