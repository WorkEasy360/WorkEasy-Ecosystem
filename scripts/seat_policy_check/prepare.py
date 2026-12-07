"""Scratch database for the seat policy before/after check (ADR-084), built as
an upgrade - also a migration rehearsal with a real one-seat trial in it.

    CHECK_PASSWORD=... python scripts/seat_policy_check/prepare.py --before <base checkout>
    CHECK_PASSWORD=... python scripts/seat_policy_check/prepare.py --upgrade
    python scripts/seat_policy_check/prepare.py --drop

``--before``: the base release (a checkout of the commit before ADR-084, e.g.
``git worktree add --detach ../seats-before <base>``) migrates
``w360_seats_check``, bootstraps the Super Admin, registers the products and
runs ``seed.py`` - so the organization holds the one-seat trial the old code
made. Screenshot the old screens now.

``--upgrade``: the working tree's ``seat_policy_report`` (dry run), then its
migrations, then the checks below and the report again. Screenshot the new
screens now.

Scratch only (the local Docker PostgreSQL on 5442): never ``workeasy360`` or
the test database.
"""

# Fixed commands and constant SQL only - nothing here comes from input.
# ruff: noqa: S603, S607, S608

from __future__ import annotations

import argparse
import os
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from rehearse_phase8_upgrade import (
    HOST,
    PORT,
    PY,
    ROOT,
    create_database,
    create_vector_extension,
    drop_database,
    q,
)

DB = "w360_seats_check"
STAFF = "staff@browser.test"
HERE = Path(__file__).resolve().parent


def env_for(backend: Path) -> dict[str, str]:
    env = dict(os.environ)
    env.update(
        PYTHONPATH=str(backend),
        DJANGO_SETTINGS_MODULE="config.settings.migration",
        W360_DB_NAME=DB,
        W360_DB_HOST=HOST,
        W360_DB_PORT=str(PORT),
        W360_DB_DIRECT_HOST=HOST,
        W360_DB_DIRECT_PORT=str(PORT),
        W360_DB_POOL_MODE="direct",
        PLATFORM_SUPERADMIN_EMAIL=STAFF,
        PLATFORM_SUPERADMIN_PASSWORD=os.environ.get("CHECK_PASSWORD", ""),
    )
    return env


def run(backend: Path, *args: str, script: Path | None = None) -> str:
    command = [PY, str(script)] if script else [PY, str(backend / "manage.py"), *args]
    proc = subprocess.run(
        command,
        env=env_for(backend),
        cwd=backend.parent,
        capture_output=True,
        text=True,
        timeout=1800,
    )
    label = script.name if script else f"manage.py {' '.join(args)}"
    if proc.returncode:
        print(proc.stdout[-3000:], proc.stderr[-4000:])
        raise SystemExit(f"{label} failed")
    print(f"  {label}: ok")
    return proc.stdout


def seats_now() -> dict[str, list[tuple]]:
    """What the database says about Easy CRM seats, read as the superuser
    (row security does not apply to the table owner's superuser)."""
    return {
        "plan_version": q(
            DB,
            "SELECT p.code, v.version, v.included_seats, "
            "to_jsonb(v) ->> 'seats_source' FROM catalog_plan_version v "
            "JOIN catalog_plan p ON p.id = v.plan_id ORDER BY 1, 2",
        ),
        "trial": q(
            DB,
            "SELECT product_code, status, seats FROM subscriptions_product_trial "
            "ORDER BY 1",
        ),
        "grants": q(
            DB,
            "SELECT pool_key, seats_total, to_jsonb(g) ->> 'seat_kind' "
            "FROM entitlements_seat_grant g ORDER BY 1",
        ),
        "assignments": q(
            DB,
            "SELECT g.pool_key, count(*) FROM entitlements_seat_assignment a "
            "JOIN entitlements_seat_grant g ON g.id = a.seat_grant_id "
            "WHERE a.released_at IS NULL GROUP BY 1 ORDER BY 1",
        ),
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--before", type=Path, help="checkout of the base release")
    group.add_argument("--upgrade", action="store_true")
    group.add_argument("--drop", action="store_true")
    args = parser.parse_args()
    if args.drop:
        drop_database(DB)
        print("dropped", DB)
        return 0

    if args.before:
        old = args.before.resolve() / "backend"
        create_database(DB)
        create_vector_extension(DB)
        print("== the base release builds the catalog and the one-seat trial")
        run(old, "migrate", "--noinput")
        run(old, "bootstrap_superadmin")
        run(old, "register_products", "--actor", STAFF, "--activate-integrations")
        out = run(old, script=HERE / "seed.py")
        print(
            "  "
            + "\n  ".join(
                line for line in out.splitlines() if line[:5] in ("TRIAL", "IDS {")
            )
        )
        for name, rows in seats_now().items():
            print(f"  {name}: {rows}")
        return 0

    failures: list[str] = []

    def check(name: str, ok: bool, detail: str = "") -> None:
        print(
            f"  [{'PASS' if ok else 'FAIL'}] {name}" + (f" - {detail}" if detail else "")
        )
        if not ok:
            failures.append(name)

    new = ROOT / "backend"
    before = seats_now()
    print("== before:", before)
    print("== dry run before migrating (the working tree's report)")
    print(run(new, "seat_policy_report"))
    run(new, "migrate", "--noinput")
    migrated = seats_now()
    print("== migrated, not yet reconciled:", migrated)
    # The deploy's next step (and the hourly beat's job): reconcile every
    # organization, so each pool grant follows the raised terms.
    run(
        new,
        "shell",
        "-c",
        "from workeasy360.commercial.provisioning.tasks import reconcile_all; "
        "print(reconcile_all())",
    )
    after = seats_now()
    print("== after:", after)
    trial = after["trial"]
    check("the trial now has 50 seats", trial and trial[0][2] == 50, str(trial))
    check(
        "the pool grant is 50 included seats",
        [g[1:] for g in after["grants"]] == [(50, "included")],
        str(after["grants"]),
    )
    check(
        "the owner keeps the seat they held",
        after["assignments"] == before["assignments"],
        str(after["assignments"]),
    )
    check(
        "the Team plan now follows the product default",
        [r[3] for r in after["plan_version"]] == ["product"],
        str(after["plan_version"]),
    )
    check(
        "Easy CRM carries 50/50/50/optional",
        q(
            DB,
            "SELECT default_included_seats, default_trial_seats, "
            "default_free_plan_seats, seat_assignment FROM catalog_product "
            "WHERE code = 'easy_crm'",
        )
        == [(50, 50, 50, "optional")],
    )
    check(
        "no invoice, order or payment row was written",
        q(
            DB,
            "SELECT (SELECT count(*) FROM payments_invoice) + (SELECT count(*) FROM payments_order)",
        )[0][0]
        == 0,
    )
    print("== the report after migrating")
    print(run(new, "seat_policy_report"))
    print("UPGRADE " + ("PASS" if not failures else f"FAIL {failures}"))
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
