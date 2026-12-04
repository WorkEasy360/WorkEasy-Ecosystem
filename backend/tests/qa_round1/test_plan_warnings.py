"""Commercial warnings beside the publish checklist (QA round 1, 2026-12-04):
BUG-001's "Trial Plan" sold as an ordinary plan and BUG-002's yearly plan that
gives less than the quarterly one. Warnings only: nothing here blocks publishing."""

from __future__ import annotations

from workeasy360.commercial.catalog.domain import plan_warnings

CORE = [
    "Projects, tasks and subtasks",
    "Risks and issues",
    "Rule-based automation",
    "Task dependencies",
]


def plan(code, name, per_month, seats, features=(), billing_type="paid", trial_days=0):
    return {
        "code": code,
        "name": name,
        "billing_type": billing_type,
        "trial_days": trial_days,
        "per_month_minor": per_month,
        "included_seats": seats,
        "features": list(features),
    }


def keys(warnings):
    return sorted((w["key"], w["plan_code"]) for w in warnings)


def test_the_projects_yearly_plan_is_flagged():
    found = plan_warnings(
        [
            plan("trial", "Trial Plan", 0, 25, CORE),
            plan("quarterly", "Quarterly", 99_967, 10, CORE),
            plan("yearly", "Yearly", 83_325, 1, []),
        ]
    )
    # The production catalog: the "Trial Plan" is an ordinary free plan; it
    # offers 25 users, so both paid plans give fewer for more (the report's
    # "trial seats exceeding paid seats"), and the yearly one lacks the core
    # features the free plan has.
    assert keys(found) == [
        ("fewer_features_for_more", "yearly"),
        ("fewer_seats_for_more", "quarterly"),
        ("fewer_seats_for_more", "yearly"),
        ("trial_named_free_plan", "trial"),
    ]
    # Per month the yearly plan (₹833) is cheaper than the quarterly (₹1,000), so
    # against the quarterly alone it is not flagged; priced above it, it is.
    flagged = plan_warnings(
        [
            plan("quarterly", "Quarterly", 99_967, 10, CORE),
            plan("yearly", "Yearly", 120_000, 1, []),
        ]
    )
    assert keys(flagged) == [
        ("fewer_features_for_more", "yearly"),
        ("fewer_seats_for_more", "yearly"),
    ]
    message = next(w["message"] for w in flagged if w["key"] == "fewer_features_for_more")
    assert "Task dependencies" in message and "“Yearly”" in message


def test_a_paid_plan_costing_more_than_a_free_one_with_fewer_seats_is_flagged():
    found = plan_warnings(
        [plan("free", "Free", 0, 25, CORE), plan("pro", "Pro", 50_000, 5, CORE)]
    )
    assert keys(found) == [("fewer_seats_for_more", "pro")]


def test_a_real_trial_and_a_sensible_ladder_say_nothing():
    found = plan_warnings(
        [
            plan("t", "Free Trial", 0, 5, CORE, billing_type="free_trial", trial_days=14),
            plan("trial30", "Trial (30 days)", 0, 5, CORE, trial_days=30),
            plan("starter", "Starter", 50_000, 5, CORE[:2]),
            plan("pro", "Pro", 90_000, 10, CORE),
            plan("ent", "Enterprise", 200_000, None, CORE),
            plan("unpriced", "Custom", None, 1, []),
        ]
    )
    assert found == []


def test_trial_is_matched_as_a_word_only():
    assert plan_warnings([plan("x", "Industrial Plan", 0, 5)]) == []
    assert keys(plan_warnings([plan("x", "CRM TRIAL plan", 0, 5)])) == [
        ("trial_named_free_plan", "x")
    ]
