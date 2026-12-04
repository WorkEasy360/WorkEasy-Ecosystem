# Frontend–backend integration matrix for QA round 1

For each feature this round changed, this table records how each of the brief's ten points (Phase 13) was proven.

- **Browser** = the real-browser check, `scripts/qa_round1_check/browser_check.js`: a production build of the frontend and a real backend on a scratch database, reached through the local edge.
- **API test** = Django test client against the real views and database (`backend/tests`).
- **Unit** = vitest.

"—" means the point does not apply.

| # | Point | Store sort (BUG-006) | Card lines (BUG-003) | AI allowance (BUG-004) | Renewals (BUG-005) | Request sharing (BUG-007) | Titles (BUG-008) | Initials (BUG-009) | Dashboard list (OBS-01) | Plan warnings (BUG-001/002) |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Frontend sends a valid request | Browser (`?sort=price_asc`) | Browser | Browser | Browser | Browser (13 GETs, none twice) | — | — | Browser | Browser |
| 2 | Backend validates input | API test (sort `_choice`) | — | — | — | — | — | — | API test (window 1–365); browser (100000, 0, −5, abc → 200) | — |
| 3 | Authentication and authorization | Existing org-store tests | Existing | API test (wallet permissions, existing) | Existing subscription view permission | — | — | — | Fields only with `commercial.subscription.view` (API test) | API test (staff login; existing product-manager grants) |
| 4 | Business rules applied | API test (QA ordering) | API test (feature cards first) | API test (allowance spendable without credits) | Unit (QA case, boundary, trial, cancel) | Unit | — | Unit (rule cases) | API test | API test + pure-rule tests |
| 5 | Database changes persist | — (read) | Migration 0020 test | — (read) | — | — | — | — | — | — (read; report writes nothing, by test) |
| 6 | API returns the canonical result | Browser (`per_month_minor` order) | Browser (card = page) | Browser (`remaining_allowance`, units) | Uses `/subscriptions` (existing) | — | — | — | Browser (`subscriptions` = live, counts) | Browser (`warnings`) |
| 7 | Frontend renders the result | Browser (label, screenshot) | Browser (screenshot) | Browser ("10,000 AI tokens left · 4,82,000 credits"; AI page) | Browser (count = expected) | — | Browser (tab titles) | Browser (app and Store avatars) | — (API consumers) | Browser (alert on page) |
| 8 | Dependent components refresh | Each screen reads on open ([CACHE_INVALIDATION_MATRIX.md](CACHE_INVALIDATION_MATRIX.md)) | Catalog generation bump | Reads on open | Reads on open | No cache to go stale (unit: no reuse after settle) | — | — | — | Reads on open |
| 9 | Errors handled | Existing `Loaded` states | — | Unit: older server without the field | Unit | Unit: shared failure reaches every caller | — | Unit: empty name and email → "?" | — | Alert only when present |
| 10 | Reload keeps the state | Browser (URL `?sort=`) | — | — | — | — | Browser (404 by direct load) | — | — | — |

**Not covered:** the Accounts host's avatar in the browser. Its pages need Accounts identity, which the scratch stack does not run. It uses the same `initialsOf` → `initialsFor` path, covered by unit tests.
