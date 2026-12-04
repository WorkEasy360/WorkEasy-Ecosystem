# QA round 1: regression test report

All runs on 2026-12-04 on branch `fix/qa-round1` (Windows dev machine; backend tests against an isolated local test database, `W360_TEST_DB_NAME=w360qa1_test`). Raw summaries are in [QA_EVIDENCE/commands.md](QA_EVIDENCE/commands.md). The full CI run on the pull request is the authoritative full-suite result (section 4).

## 1. Static gates

| Gate | Command | Result |
|---|---|---|
| Frontend types | `npx tsc --noEmit -p .` | 0 errors |
| Frontend lint | `npx eslint src` | 0 errors, 1 warning (pre-existing: `AccountsCenter.tsx` `window.location.assign`) |
| Backend lint | `ruff check backend` | All checks passed |
| Backend format | `ruff format --check backend` | 1,028 files already formatted |
| Migrations | `manage.py makemigrations --check --dry-run` | No changes detected |
| Frontend build | `next build` (production) | Succeeded |
| OpenAPI file | `openapi-spec-validator` | Valid OpenAPI 3.1.0 |

## 2. Frontend (vitest)

| Run | Files | Tests | Result |
|---|---|---|---|
| Full suite, final code | 118 | 2,150 | **All passed** (269 s) |

New or changed tests: `lib/initials.test.ts`, `features/console/renewals.test.ts`, `app/not-found.test.tsx`, `lib/api/client.test.ts` (+4), dashboard, wallets, Store, partner profile and desk, brand casing. No test was removed or skipped.

## 3. Backend (pytest, isolated local database)

| Run | Scope | Passed | Failed | Errors |
|---|---|---|---|---|
| A | Every affected directory: `qa_round1`, `admin_panel`, `user_admin_panel`, `portal_store`, `product_manager`, `store_upgrade_adr080`, `store_polish`, `store`, `store_console`, `store_checkout`, `purchase_access`, `auto_trial`, `product_publisher`, `architecture`, `isolation`, `security`, `phase7`, catalog and subscriptions module tests | 1,816 | 2 | 50 |
| B | Every failed or errored test from A, plus `architecture`, `qa_round1`, `test_scheduled_terms.py`, `product_manager` and the two partner-message tests, after the fixes | 405 | **0** | 46 |
| C | Tests cited for the earlier QA items: `accounts_center/test_session_revoke.py`, `store/test_cart.py`, `integration/test_commercial_failure_modes.py`, `extension/test_payments.py`, `phase11/test_11b_trials.py`, the two architecture rules | 100 | **0** | 18 |

**The 2 failures in run A were real and fixed.**

- `test_no_cross_module_orm_access`: plan warnings imported catalog models from controlplane.
- `test_unscoped_manager_use_is_allowlisted`: the trial-named report used `.unscoped` outside the allowlist.

Both pass in runs B and C (`PASSED` lines in the log).

**The errors are environmental, not test failures.**

- **3 errors in run A:** log-capture tests failed to load their `caplog` fixture because run A disabled pytest's logging plugin (`-p no:logging`). Run B enabled it, and they passed.
- **All 46 errors in run B and 18 in run C** have one cause: a connection `OperationalError`, `FATAL: database "w360qa1_test" does not exist`. They are the tests that open extra connections under separate database roles or threads. My isolated local setup does not provide those connections. By file:

  | File | Run B | Run C |
  |---|---|---|
  | `isolation/test_rls_isolation.py` (row-level-security probes) | 24 | — |
  | `phase7/test_phase7_concurrency.py` | 13 | — |
  | `phase7/test_client_controlled_references.py` | 4 | — |
  | `purchase_access/test_buyer_seat.py`, `test_access_ended_logout.py`, `test_end_one_product.py`, `test_refund_access.py` ("simultaneous …" cases) | 2 + 1 + 1 + 1 | — |
  | `integration/test_commercial_failure_modes.py` | — | 16 |
  | `extension/test_payments.py` ("simultaneous pay clicks") | — | 2 |

  The other tests in those files passed.
- They are not affected by this round's code. They run in CI's clean database (section 4).

## 4. Full suite in CI

CI on pull request #26 runs the repository's full backend suite on a clean PostgreSQL + PgBouncer + Redis + broker stack, so the isolation and concurrency tests that could not connect locally run there.

| Commit | Result |
|---|---|
| `0ed15d8` | Secret scanning failed: gitleaks' generic-api-key rule matched a usage-meter name in the QA seed script. Not a credential. |
| `55b92a0` | Secret scan fixed (the line rewritten; the original finding triaged by fingerprint in `.gitleaksignore`). Full suite: **6,413 passed, 1 failed**: `phase10/test_10f_architecture.py::test_phase_10_leaves_the_legacy_catalog_alone`, the deliberate list of catalog migrations, did not yet include `0020`. A real gap in this branch. |
| `5416c3c` | `0020` added to that list. **6,414 passed, 0 failed**, every check green. This is the released commit. |

For comparison, `main` (6059dea) had 6,391 passed and 1 failed (`phase8/test_concurrency.py::test_racing_versions_leave_only_the_newest_serving`, a database lock error in a race test); it passed on this branch's final run.

## 5. Browser

28 checks passed, 0 failed, 1 skipped: see [INTEGRATION_TEST_REPORT.md](INTEGRATION_TEST_REPORT.md).
