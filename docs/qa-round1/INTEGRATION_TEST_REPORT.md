# QA round 1: integration test report (real browser)

## Setup

- **Frontend:** production build (`next build`, then `next start`) of this branch.
- **Backend:** real Django backend on a scratch database (`w360_store_fresh`, all migrations including `catalog.0020`), fake payment provider.
- **Edge:** the local edge that keeps each portal's host (`scripts/store_domain_check/edge.js`).
- **Browser:** headless Chrome, with every `*.workeasy360.com` host mapped to the local edge.
- **Seed data:**
  - `scripts/store_domain_check/prepare.py`: customer, organizations, wallets, Easy CRM, WorkEasy Books;
  - `scripts/qa_round1_check/qa_seed.py`, reproducing production's shapes: a ₹0 "Trial Plan" on WorkEasy Books, a 10,000-token monthly AI allowance, and a quarterly CRM price.
- **Script:** `scripts/qa_round1_check/browser_check.js`. It is read-only: it signs in, opens pages and reads API answers.
- **Output:** [QA_EVIDENCE/browser/run.log](QA_EVIDENCE/browser/run.log), `report.json`, screenshots.

## Result: 28 passed, 0 failed, 1 skipped

| Area | Checks |
|---|---|
| BUG-007 | Notifications asked once; no GET sent twice on the dashboard's first load (13 GETs) |
| BUG-004 | API reports `remaining_allowance` with units; the dashboard tile reads "10,000 AI tokens left · 4,82,000 credits"; the AI Credits page shows "Allowance left this month" and "Credit balance" |
| OBS-01 | `subscriptions` equals the live subscriptions, with matching counts; `subscription` kept with `id`; `window` = 100000, 0, −5, abc all answer 200 |
| BUG-005 | Renewals Due equals the lines renewing within 30 calendar days |
| BUG-006 | Store API order is by `per_month_minor`; the label reads "Price per month" |
| BUG-003 | The WorkEasy Books card lists exactly what its product page lists |
| BUG-008 | Tab titles: "Dashboard · WorkEasy360", "Store · WorkEasy360", "WorkEasy Books · WorkEasy360", "Page not found · WorkEasy360" |
| BUG-009 | Avatar "MK" for "Manoj Kumar" on app.workeasy360.com and store.workeasy360.com |
| BUG-001/002 | Super Admin product API returns the `trial_named_free_plan` warning for "Trial Plan"; not in readiness; shown on the page |
| Layout | Wallet rows stay inside their card (−25 px overhang, i.e. 25 px of room); the product Overview's fields start 16 px under the heading |
| Hygiene | No console errors; no API 5xx |
| **Skipped** | BUG-009 on the Accounts host: its own pages need Accounts identity on, which this stack does not run. It shares the unit-tested `initialsOf` → `initialsFor` path. |

## What this data did not exercise

These were covered by tests instead of the browser:

- **BUG-006.** On this seed, CRM's ₹999/month is the cheapest per month and as a sticker, so the old rule would have produced the same order. The QA case (₹2,999/quarter vs ₹9,999/year) is `backend/tests/qa_round1/test_store_price_sort.py::test_the_qa_ordering_is_now_per_month`.
- **BUG-005.** Nothing renews within 30 days on this seed (Renewals Due 0 = expected 0). The QA case (four renewals on 2–3 Jan) is `frontend/src/features/console/renewals.test.ts`.

## Found and fixed by this check before commit

| Issue | Fix |
|---|---|
| The 404 tab still read "WorkEasy360" | Next.js `metadata` on `app/not-found.tsx` |
| The longer AI line pushed the wallet rows past their card | Figure and wrapping unit line; rows may shrink |
| A gap under the product Overview heading when the warnings made the next column taller | Stretched cards keep content at the top |

## Customer journeys (brief §14.4)

This round did not change sign-up, trial start, checkout or team flows. Their journeys are covered by the existing suites and earlier browser checks:

- `tests/auto_trial`, `tests/purchase_access` and `tests/store_upgrade_adr080`, which passed this round (concurrency cases in CI);
- `scripts/store_domain_check/browser_check.js` (checkout).

They were not re-driven in the browser this round.
