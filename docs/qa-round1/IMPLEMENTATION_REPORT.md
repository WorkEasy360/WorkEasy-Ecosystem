# QA round 1: implementation report

**Branch:** `fix/qa-round1` (from `main`), 2026-12-04. **Deployed** to production on 2026-12-04 at 14:14 UTC as release `20261204T141324Z-5416c3c`, on the owner's instruction, after CI passed in full.
**Inputs:** the QA team's *Bug Report (Round 1)* (BUG-001–009, OBS-01–04, found on production on 2026-12-04) and *QA Bug Report & Recommended Solutions* (43 items).
**Excluded by the brief:** the payment gateway. Its tests are listed in [PAYMENT_GATEWAY_DEFERRED_TESTS.md](PAYMENT_GATEWAY_DEFERRED_TESTS.md).

## 1. Outcome in one table

| Group | Fixed — Verified | Partially Resolved | Configuration Corrected (partly) | Requirement Clarification | Already Resolved | Other |
|---|---|---|---|---|---|---|
| New bugs (9) | BUG-003, 004, 005, 006, 007, 009 (platform) | BUG-008 | BUG-001, BUG-002 | (BUG-004 units) | — | — |
| Observations (4) | OBS-01 | — | — | OBS-02, 03, 04 | — | — |
| Earlier items (43) | BL-006, BE-001, BE-002 | — | — | UI-001, 002, 008 | 32 items | BL-004 Deferred — Payment Gateway; BE-003 Not Reproduced; UI-004, UI-006 not retested; BE-008 partly verified |

The per-item status, root cause and evidence are in [CONSOLIDATED_BUG_TRACKER.md](CONSOLIDATED_BUG_TRACKER.md).

## 2. What changed, layer by layer

| Layer | Change | Detail |
|---|---|---|
| Database | `catalog.0020`, data only: clears card highlights that are a stale subset of the wrong HRMS lines. No schema change, no subscription or financial row touched. | [DATABASE_MIGRATION_REPORT.md](DATABASE_MIGRATION_REPORT.md) |
| Backend | The AI allowance is spendable before credits. `remaining_allowance` and units are added. The dashboard lists every subscription, with counts, and its `window` is kept within 1–365. Prices carry `per_month_minor`, which the sort uses. Cards take the product page's features. Plan warnings are added. A read-only `report_trial_named_plans` command is added. One server message uses the brand's spelling. | [BACKEND_CHANGES.md](BACKEND_CHANGES.md) |
| API contract | New fields are added; none is removed or renamed. `subscription` is kept for existing readers. | [API_CONTRACTS.md](API_CONTRACTS.md), [OPENAPI_SPECIFICATION.yaml](OPENAPI_SPECIFICATION.yaml), [API_ENDPOINT_INVENTORY.md](API_ENDPOINT_INVENTORY.md) |
| Frontend | Identical in-flight GETs are shared. There is one renewal-window rule and one initials rule. The AI tile shows tokens left and credits. Sort labels say what they compare. "WorkEasy360" is spelled consistently. Store, product and 404 tabs have titles. The plan warnings are shown in Super Admin. Two layout fixes found by the browser check. | [FRONTEND_CHANGES.md](FRONTEND_CHANGES.md), [FRONTEND_BACKEND_INTEGRATION_MATRIX.md](FRONTEND_BACKEND_INTEGRATION_MATRIX.md) |
| Architecture | New reads live in their owning modules' selectors (architecture tests enforce this). No new service, cache or infrastructure. | [SYSTEM_ARCHITECTURE.md](SYSTEM_ARCHITECTURE.md), [DATA_OWNERSHIP_MATRIX.md](DATA_OWNERSHIP_MATRIX.md), [CACHE_INVALIDATION_MATRIX.md](CACHE_INVALIDATION_MATRIX.md), ADR-082 |
| Tests | New tests for every fix. None removed or skipped. | [REGRESSION_TEST_REPORT.md](REGRESSION_TEST_REPORT.md), [CONTRACT_TEST_REPORT.md](CONTRACT_TEST_REPORT.md) |

## 3. Verification

| Check | Result |
|---|---|
| ruff, ruff format, makemigrations, tsc, eslint | Clean (eslint: 0 errors, 1 pre-existing warning) |
| OpenAPI document | Valid |
| next build (production) | Succeeded |
| vitest, full suite | 118 files, 2,150 tests, all passed |
| pytest, affected areas (isolated local DB) | Run A: 1,816 passed, 2 failed. Both failures were fixed; run B re-ran them and they passed. Run B: 405 passed, 0 failed. Run C: 100 passed, 0 failed. |
| pytest, tests needing extra DB connections | 46 + 18 could not connect locally (environment); they ran in CI. |
| **CI full suite (PR #26, commit 5416c3c)** | **6,414 passed, 0 failed**; all 13 checks green (tests, lint, types, secret scan, dependency audit, CodeQL, images, quality gate) |
| Production, read-only after the release | Health checks 0 failures; no unapplied migration; 0 errors in api/web/worker logs; Store sorts by price per month; WorkEasy Projects card lists project features |
| Browser (production build, real backend, scratch DB) | 28 passed, 0 failed, 1 skipped (Accounts host) |

Commands and outputs: [QA_EVIDENCE/commands.md](QA_EVIDENCE/commands.md). Screenshots and the browser log: [QA_EVIDENCE/browser/](QA_EVIDENCE/browser/). Security: [SECURITY_VALIDATION_REPORT.md](SECURITY_VALIDATION_REPORT.md). Performance: [PERFORMANCE_COMPARISON.md](PERFORMANCE_COMPARISON.md). Browser detail: [INTEGRATION_TEST_REPORT.md](INTEGRATION_TEST_REPORT.md).

## 4. What was deliberately not done

| Not done | Why |
|---|---|
| Converting existing "Trial Plan" subscriptions into trials | It would end customers' access on a date they were never given, and the brief says not to migrate zero-price subscriptions indiscriminately. A read-only report lists them instead. |
| Editing the Projects Yearly plan | It is production data entered in Super Admin. A warning now points it out. |
| Adding AI tokens and credits together | No approved conversion rule exists. |
| Product apps' tab titles and avatars; backend "Workeasy360" strings in emails and model help text | Other repositories, or changes that need migrations and contract changes for products. Listed under BUG-008. |
| A CI gate comparing responses with the OpenAPI document | Proposed follow-up ([CONTRACT_TEST_REPORT.md](CONTRACT_TEST_REPORT.md)). |
| Production measurements and security probing | They need the owner's authorisation and a release first. |
| Production checks that need a signed-in account (AI tile, dashboard request count, 404 title, Super Admin warnings) | No production credentials were used. The local browser check covers them; the owner can confirm them while signed in. |

## 5. Owner decisions

1. **BUG-001:** keep the "Trial Plan" plans as free plans (and rename them), or sell a real trial. Decide what current holders keep. Run `manage.py report_trial_named_plans` on production first (it is read-only).
2. **BUG-002:** correct the Projects Yearly plan's seats and features in Super Admin.
3. **BUG-004:** whether to define a credit-to-token rule. Until then the two are shown side by side.
4. **BUG-008/009:** titles and initials in the product apps' repositories.
5. **OBS-03 / OBS-04:** opaque order numbers; the SSO consent default.
6. **Release:** done. This branch is live (`20261204T141324Z-5416c3c`), and the sign-in redesign followed it (`20261204T153627Z-010a892`).
