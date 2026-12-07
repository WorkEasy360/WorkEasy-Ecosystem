"""Correcting the accidental one-seat plans (ADR-084) - shared, on purpose, by
the migrations that apply it (``catalog.0023``, ``subscriptions.0011``) and the
``seat_policy_report`` command that shows what they do (or did), so the dry-run
report is the migration, not a description of it.

Raw SQL over the tables only: a migration must not depend on models that will
keep changing, and the report must run against a database that has not been
migrated yet (it then assumes the universal default of 50 for every product,
which is exactly what the migration's new columns start with).

**What counts as accidental.** A standard plan version with exactly one included
seat, no seat limit, and no per-user price - the shape every plan got from the
old defaults (model default 1, Publisher default 1) without anyone choosing it.
Kept as it is, and listed for the owner to review:

* a plan priced per user (one seat per unit bought is the point of it);
* a plan with a seat limit (staff set seats deliberately);
* a plan whose name, code or description says it is for one person ("solo",
  "single user", "individual", "personal", "1 user");
* an add-on (it adds to a subscription; it never brings the product's seats);
* any version with more than one seat (a deliberate number, or already more).

Nothing here touches an invoice, an order, a payment or a price.
"""

from __future__ import annotations

import re
from typing import Any

#: Words that mark a plan as deliberately for one person.
_ONE_PERSON = re.compile(
    r"\b(solo|single[\s_-]?user|single|individual|personal|1[\s_-]?user|one[\s_-]?user"
    r"|1[\s_-]?seat|one[\s_-]?seat)\b",
    re.IGNORECASE,
)

UNIVERSAL_DEFAULT = 50

INHERIT = "inherit"
INHERIT_FREE = "inherit_free"
KEEP = "keep"


def _has_column(cursor: Any, table: str, column: str) -> bool:
    cursor.execute(
        "SELECT 1 FROM information_schema.columns WHERE table_name = %s AND column_name = %s",
        [table, column],
    )
    return cursor.fetchone() is not None


_CLASSIFY_SELECT = """
SELECT v.id, v.version, v.published_at IS NOT NULL, v.included_seats,
       v.max_seats, {source}, pl.code, pl.name, pl.description, pl.kind,
       p.code, {defaults},
       COUNT(pp.id) FILTER (WHERE pp.valid_to IS NULL),
       COUNT(pp.id) FILTER (WHERE pp.model = 'per_seat'),
       COUNT(pp.id) FILTER (WHERE pp.valid_to IS NULL AND COALESCE(pp.amount_minor, 0) > 0)
  FROM catalog_plan_version v
  JOIN catalog_plan pl ON pl.id = v.plan_id
  JOIN catalog_product p ON p.id = pl.product_id
  LEFT JOIN pricing_plan_price pp ON pp.plan_version_id = v.id
 WHERE v.included_seats = 1
 GROUP BY v.id, pl.id, p.id
 ORDER BY p.code, pl.code, v.version
"""
#: After ``catalog.0021``: the version's own source and the product's defaults.
_CLASSIFY_MIGRATED = _CLASSIFY_SELECT.replace("{source}", "v.seats_source").replace(
    "{defaults}", "p.default_included_seats, p.default_free_plan_seats"
)
#: Before it: every version is its own number; every product's default is 50.
_CLASSIFY_LEGACY = _CLASSIFY_SELECT.replace("{source}", "'plan'").replace(
    "{defaults}", f"{UNIVERSAL_DEFAULT}, {UNIVERSAL_DEFAULT}"
)


def classify_plan_versions(cursor: Any) -> list[dict[str, Any]]:
    """Every plan version with one included seat, and what the correction does
    with it: ``inherit`` (follow the product's default included seats),
    ``inherit_free`` (a free plan: follow the product's free-plan default) or
    ``keep`` (with the reason). Read-only."""
    migrated = _has_column(cursor, "catalog_plan_version", "seats_source")
    cursor.execute(_CLASSIFY_MIGRATED if migrated else _CLASSIFY_LEGACY)
    out: list[dict[str, Any]] = []
    for (
        version_id,
        version,
        published,
        seats,
        max_seats,
        seats_source,
        plan_code,
        plan_name,
        description,
        kind,
        product_code,
        included_default,
        free_default,
        open_prices,
        per_seat_prices,
        paid_open_prices,
    ) in cursor.fetchall():
        free = open_prices > 0 and paid_open_prices == 0
        row = {
            "plan_version_id": str(version_id),
            "product": product_code,
            "plan": plan_code,
            "plan_name": plan_name,
            "version": version,
            "published": bool(published),
            "seats_before": seats,
            "free": free,
        }
        if seats_source != "plan":
            # Corrected already (or drafted after ADR-084): show what it
            # resolves to now, the product's default capped by any limit.
            now = free_default if seats_source == "product_free" else included_default
            if max_seats is not None:
                now = min(now, max_seats)
            decision, reason, after = KEEP, "already follows the product default", now
        elif kind != "standard":
            decision, reason, after = KEEP, "add-on", seats
        elif per_seat_prices:
            decision, reason, after = KEEP, "priced per user (seats per unit)", seats
        elif max_seats is not None:
            decision, reason, after = KEEP, "has a seat limit (set deliberately)", seats
        elif _ONE_PERSON.search(f"{plan_name} {plan_code} {description or ''}"):
            decision, reason, after = (
                KEEP,
                "named for one person - owner to review",
                seats,
            )
        elif free:
            decision, reason, after = (
                INHERIT_FREE,
                "free plan with the old 1-seat default",
                free_default,
            )
        else:
            decision, reason, after = INHERIT, "the old 1-seat default", included_default
        row.update({"decision": decision, "reason": reason, "seats_after": after})
        out.append(row)
    return out


def apply_plan_versions(cursor: Any) -> list[str]:
    """Make every ``inherit`` / ``inherit_free`` version follow its product's
    default. Idempotent: a corrected version is no longer ``plan``-sourced, so
    a second run finds nothing. Returns the version ids changed."""
    changed: list[str] = []
    for row in classify_plan_versions(cursor):
        if row["decision"] == KEEP:
            continue
        source = "product_free" if row["decision"] == INHERIT_FREE else "product"
        cursor.execute(
            "UPDATE catalog_plan_version SET seats_source = %s "
            "WHERE id = %s AND seats_source = 'plan' AND included_seats = 1",
            [source, row["plan_version_id"]],
        )
        if cursor.rowcount:
            changed.append(row["plan_version_id"])
    return changed


def revert_plan_versions(cursor: Any) -> None:
    """The reverse: versions still holding the old stored ``1`` go back to
    their own number. (A version drafted after ADR-084 stores its product's
    default, never 1 unless staff set the product to 1, so it is untouched.)"""
    cursor.execute(
        "UPDATE catalog_plan_version SET seats_source = 'plan' "
        "WHERE seats_source IN ('product', 'product_free') AND included_seats = 1"
    )


# --- subscriptions: per organization, because of FORCE ROW LEVEL SECURITY ------

_ENTER = "SELECT set_config('app.organization_id', %s, true)"

#: What a line's plan resolves to per unit, in SQL - ``seat_policy.plan_seats``.
_RESOLVED = """
CASE v.seats_source
     WHEN 'product' THEN LEAST(p.default_included_seats, COALESCE(v.max_seats, p.default_included_seats))
     WHEN 'product_free' THEN LEAST(p.default_free_plan_seats, COALESCE(v.max_seats, p.default_free_plan_seats))
     ELSE v.included_seats
END
"""


_LINES = """
SELECT i.id, i.product_code, i.plan_code, i.quantity,
       v.included_seats, ({resolved}), v.id
  FROM subscriptions_item i
  JOIN subscriptions_subscription s ON s.id = i.subscription_id
  JOIN catalog_plan_version v ON v.id = i.plan_version_id
  JOIN catalog_plan pl ON pl.id = v.plan_id
  JOIN catalog_product p ON p.id = pl.product_id
 WHERE (i.removed_at IS NULL OR i.removed_at > now())
   AND s.status <> 'expired'
   {snapshot_filter}
"""
_LINES_MIGRATED = _LINES.replace("{resolved}", _RESOLVED).replace(
    "{snapshot_filter}", "AND i.included_seats IS NULL"
)
_LINES_LEGACY = _LINES.replace("{resolved}", "v.included_seats").replace(
    "{snapshot_filter}", ""
)

_TRIALS = """
SELECT t.id, t.product_code, t.plan_code, t.seats, {trial_default}
  FROM subscriptions_product_trial t
  JOIN catalog_plan_version v ON v.id = t.plan_version_id
  JOIN catalog_plan pl ON pl.id = v.plan_id
  JOIN catalog_product p ON p.id = pl.product_id
  LEFT JOIN catalog_product_trial_config c ON c.product_id = p.id
 WHERE t.status = 'active'
   AND t.seats = 1
   AND v.included_seats = 1
   AND c.seat_limit IS NULL
"""
_TRIALS_MIGRATED = _TRIALS.replace("{trial_default}", "p.default_trial_seats")
_TRIALS_LEGACY = _TRIALS.replace("{trial_default}", str(UNIVERSAL_DEFAULT))


def _organizations(cursor: Any) -> list[str]:
    cursor.execute("SELECT id FROM organizations_organization ORDER BY id")
    return [str(row[0]) for row in cursor.fetchall()]


def subscription_report(cursor: Any, *, write: bool) -> dict[str, Any]:
    """Per organization: the open plan lines and running trials whose seats
    change, before and after. With ``write`` the lines get their seat snapshot
    (``SubscriptionItem.included_seats``) and the accidental one-seat trials
    their product's trial default. Idempotent: a line with a snapshot and a
    trial with more than one seat are not touched again."""
    migrated = _has_column(cursor, "subscriptions_item", "included_seats")
    lines: list[dict[str, Any]] = []
    trials: list[dict[str, Any]] = []
    # Before the migration has run, a line's plan resolves to what the plan
    # correction will make it (the same classification); afterwards, to what
    # the plan says now.
    planned = (
        {}
        if migrated
        else {
            row["plan_version_id"]: row["seats_after"]
            for row in classify_plan_versions(cursor)
            if row["decision"] != KEEP
        }
    )
    lines_sql = _LINES_MIGRATED if migrated else _LINES_LEGACY
    trials_sql = _TRIALS_MIGRATED if migrated else _TRIALS_LEGACY
    try:
        for org in _organizations(cursor):
            cursor.execute(_ENTER, [org])
            cursor.execute(lines_sql)
            for (
                item_id,
                product,
                plan,
                quantity,
                stored,
                per_unit,
                vid,
            ) in cursor.fetchall():
                per_unit = planned.get(str(vid), per_unit)
                lines.append(
                    {
                        "organization_id": org,
                        "item_id": str(item_id),
                        "product": product,
                        "plan": plan,
                        "seats_before": stored * quantity,
                        "seats_after": max(stored, per_unit) * quantity,
                    }
                )
                if write and migrated:
                    cursor.execute(
                        "UPDATE subscriptions_item SET included_seats = %s "
                        "WHERE id = %s AND included_seats IS NULL",
                        [max(stored, per_unit), item_id],
                    )
            cursor.execute(trials_sql)
            for trial_id, product, plan, seats, default in cursor.fetchall():
                trials.append(
                    {
                        "organization_id": org,
                        "trial_id": str(trial_id),
                        "product": product,
                        "plan": plan,
                        "seats_before": seats,
                        "seats_after": default,
                    }
                )
                if write and migrated:
                    cursor.execute(
                        "UPDATE subscriptions_product_trial SET seats = %s "
                        "WHERE id = %s AND seats = 1",
                        [default, trial_id],
                    )
    finally:
        cursor.execute(_ENTER, [""])
    return {
        "lines": lines,
        "trials": trials,
        "lines_raised": sum(
            1 for line in lines if line["seats_after"] > line["seats_before"]
        ),
    }


def revert_subscriptions(cursor: Any) -> None:
    """The reverse of the line snapshot (the column goes with the schema
    reverse anyway). Raised trials keep their seats: more seats for a trial
    already running breaks nothing, and the old code reads the column as is."""
    try:
        for org in _organizations(cursor):
            cursor.execute(_ENTER, [org])
            cursor.execute("UPDATE subscriptions_item SET included_seats = NULL")
    finally:
        cursor.execute(_ENTER, [""])
