# QA round 1: database migration report

## Summary

| Migration | Kind | Schema change | Reversible |
|---|---|---|---|
| `catalog.0020_card_highlights_loose_fix` | Data only (`RunPython`) | **None** | Reverse is a no-op (the corrected text stays); rolling the code back does not need it reversed |

No model changed in this round. `makemigrations --check --dry-run` reports **"No changes detected"** (run 2026-12-04 with the database unreachable, so only the models were compared; output in `QA_EVIDENCE/commands.md`).

## `catalog.0020`: what it does

- **Input.** 0019's own content file (`0019_store_content_fixes.json`), so no product, ID or text is hard-coded in the migration.
- **Rule.** For each product that file corrects, replace the stored `highlights` with the corrected lines **only when** every line the product holds is one of the known-wrong lines. The comparison ignores case and spacing, and accepts any order and any count. 0019 required an exact match and so missed production's WorkEasy Projects card ("Employee Management, Attendance Tracking, Shift Scheduling").
- **Left alone:** a product holding any other line, because a Super Admin has edited it. A database without these products is not touched.
- **Size.** At most the few products named in 0019's file, with one `UPDATE … SET highlights` each. No locks beyond the row.

## Customer and financial records

**None touched.** In line with the brief ("Do not migrate all zero-price subscriptions indiscriminately", "Do not modify production financial records"):

- BUG-001's "Trial Plan" subscriptions are **not** migrated. `manage.py report_trial_named_plans` lists them read-only, one organization at a time inside its own database scope. Converting them needs the owner's decision (see the tracker, §5).
- No wallet, order, invoice or subscription row is written by anything in this branch.

## Verified

| Check | Result |
|---|---|
| `makemigrations --check --dry-run` | No changes detected |
| Every migration applied to a fresh scratch database (`w360_store_fresh`, via `scripts/store_domain_check/prepare.py`) | Succeeded (2026-12-04) |
| The rule's test (`backend/tests/qa_round1/test_card_highlights.py::test_the_migration_takes_only_lists_made_of_the_wrong_lines`) | Passed |
| Migration test suite (`backend/tests/architecture/test_migration_overlap_safety.py` and the rest of `architecture/`) | See [REGRESSION_TEST_REPORT.md](REGRESSION_TEST_REPORT.md) |

## Production

Not applied. It runs as part of the normal `migrate` step of a release. Take a backup first, as for every release ([DEPLOYMENT_AND_ROLLBACK_PLAN.md](DEPLOYMENT_AND_ROLLBACK_PLAN.md)).
