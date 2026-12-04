# QA round 1: consolidated bug tracker

Branch `fix/qa-round1`, 4 December 2026. This tracker covers:

- the 9 bugs and 4 observations in the QA team's *Bug Report (Round 1)*, found on production on 2026-12-04;
- the 43 items in *QA Bug Report & Recommended Solutions* (UI-001 to BE-010).

Every status below rests on something that was run on this branch: a test file, the browser check (`scripts/qa_round1_check/browser_check.js`), or a command whose output is in [QA_EVIDENCE/](QA_EVIDENCE/). Where nothing was run, the status says so. Test counts are in [REGRESSION_TEST_REPORT.md](REGRESSION_TEST_REPORT.md).

**Deployed to production on 2026-12-04 at 14:14 UTC** as release `20261204T141324Z-5416c3c`, on the owner's instruction, after CI passed in full. The release record and the live checks are in [DEPLOYMENT_AND_ROLLBACK_PLAN.md](DEPLOYMENT_AND_ROLLBACK_PLAN.md). BUG-001 and BUG-002 still need the owner's data decisions (section 5).

## 1. Bugs found on production on 2026-12-04

| ID | Title | Root cause (confirmed in code) | Status |
|---|---|---|---|
| BUG-001 | "Trial Plan" subscriptions are not trials | **Configuration, not code.** Production's "Trial Plan" rows (codes `*_sample_*`, added 2026-11-12) are standard ₹0 plans with no trial days. The checkout fulfils them correctly as what they are: active, no trial end, renewing. A real trial (a free-trial plan with trial days, or the product's free trial) is stored as `trialing` with `trial_ends_at` (tests in `backend/tests/auto_trial`). | **Configuration Corrected — partly.** Added: (1) a warning on the Super Admin product page whenever a plan named "trial" is sold as an ordinary plan; (2) a read-only report, `manage.py report_trial_named_plans [--json]`, that lists who holds such plans. **No subscription was changed**: turning them into trials would end customers' access on a date they were never given. **Owner decision needed** (section 5). |
| BUG-002 | Projects Yearly plan: 1 seat, no core features | **Configuration.** The plan's entitlements are what was entered in Super Admin. | **Configuration Corrected — partly.** Added a warning beside the publish checklist: "costs more per month than X but includes fewer users / features". Never blocking. **The Yearly plan itself must be corrected in Super Admin** (production data; not changed from here). |
| BUG-003 | Projects card shows HRMS features | **Code + data.** Cards read the product's `highlights` field. The product page reads `feature_cards`. Migration 0019's content fix matched only exact text, so it missed variants. | **Fixed — Verified.** Cards now take their lines from the product page's own feature cards (else highlights, at most 3) via `catalog.selectors.card_highlights`. Migration `catalog.0020` clears stale highlights that are a subset of the wrong HRMS lines (case- and spacing-insensitive). Unit tests plus browser check: "a card lists what its product page lists". |
| BUG-004 | AI Credits shows 0 despite a 10,000 allowance | **Code.** The allowance (AI tokens) was spendable by the usage engine, but (1) `credits_block_ai` blocked AI when the *credit* balance was 0, ignoring the allowance; (2) the dashboard and AI Credits page showed only the credit balance. | **Fixed — Verified**, with one **Requirement Clarification**: tokens and credits stay separate units. No conversion was invented. The API adds `remaining_allowance`, `allowance_unit: "ai_tokens"` and `credit_unit: "credits"`. AI is blocked only when the allowance is used up **and** credits are 0. Backend tests, plus the browser check ("10,000 AI tokens left · 4,82,000 credits"). |
| BUG-005 | Renewals Due count vs displayed dates | **Code.** The cut-off was "now + 30 × 24 h", while dates are shown as calendar days. | **Fixed — Verified.** One rule (`features/console/renewals.ts`) for the count, "Next in N days" and the list: whole calendar days in the time zone the dates are shown in. Unit test reproduces the QA case (4 renewals on 2–3 Jan). Browser check: count = lines within 30 calendar days. |
| BUG-006 | Price sort ignores billing interval | **Code.** The sort compared raw `amount_minor`. | **Fixed — Verified.** Sorts by `per_month_minor` (integer, rounded), exposed on every card price. Labels read "Price per month: low to high / high to low". Backend tests (the QA case ₹2,999/quarter vs ₹9,999/year). The browser check confirmed per-month order and labels. |
| BUG-007 | Duplicate `/notifications` request | **Code.** Two components (bell and dashboard panel) each fetched it; there was no shared request. | **Fixed — Verified.** `apiFetch` shares an identical in-flight GET (same URL, organization and query, no body, signal or headers); every caller gets its own copy. Unit tests. Browser check: the dashboard's first load sends 13 GETs, none twice, notifications once. |
| BUG-008 | Inconsistent names and page titles | **Code (platform) + product apps.** | **Partially Resolved.** Done on the platform: "Workeasy360" → "WorkEasy360" in all frontend text (90 files) and in the one server message the frontend compares; Store and product tab titles in the console; the 404 tab title (via Next.js metadata, found by the browser check). **Not done:** about 70 "Workeasy360" strings in backend messages and emails, some in model help text (needs migrations) or contract values products read; and the product apps' own tab titles ("Home · EasyBook", "WorkEasy360 LMS", "WorkEasyCRM"), which live in separate repositories. |
| BUG-009 | Avatar initials differ (PE / PT / AG) | **Code.** Four rules on four screens. | **Fixed on the platform — Verified.** One rule (`lib/initials.ts`: first letters of the first and last words, else the email's local part), used by the console header, Super Admin/Partner top bars, the Store and Accounts. The browser check matched initials on app and Store hosts. **Accounts host not checked in the browser** (its own pages need Accounts identity on, which the scratch stack does not run). The product apps (CRM "AG" etc.) are separate repositories: they should derive initials from the same display name; see [API_CONTRACTS.md §5](API_CONTRACTS.md). |

## 2. Observations

| ID | Observation | Finding | Status |
|---|---|---|---|
| OBS-01 | Dashboard API `subscription` returns one of four | Intended as "the" subscription before ADR-080 (one subscription per product). | **Fixed — Verified.** `subscription` is kept (backward compatible, now with `id`). Added `subscriptions` (every live one) and `subscription_counts` (`total` + per status). Backend test plus browser check. The `window` parameter is now kept within 1–365 days (was unbounded). |
| OBS-02 | Cancelled top-up: `requires_payment=false`, `amount_due_minor=50000` | Intended. For an **order**, `requires_payment` is `status == pending_payment` (`payments/orders.py`); `amount_due_minor` stays the amount the order was for. | **Requirement Clarification** — semantics documented in [API_CONTRACTS.md §4](API_CONTRACTS.md). No change. |
| OBS-03 | Global sequential order/invoice numbers | Invoice numbers must stay one consecutive series per supplier for GST. Order numbers could become opaque. | **Requirement Clarification** — owner decision; no change. |
| OBS-04 | SSO consent on every launch unless "Don't ask me again" | The owner's ADR-066 "ask once" default applies per sign-in. | **Requirement Clarification** — owner decision; no change. |

## 3. The 43 earlier items

"This round" means run on this branch on 2026-12-04. ADRs are in `docs/architecture/adrs/`.

### 01 Dashboard & UI/UX (screenshot observations)

| ID | Status | Evidence / note |
|---|---|---|
| UI-001 white space in cards | Requirement Clarification | Not changed. The My Products card still stretches to the Wallets card's height when an organization holds one product (`QA_EVIDENCE/browser/dashboard-1440.png`). Needs a design decision. |
| UI-002 vertical scrolling | Requirement Clarification | Not changed; design decision. |
| UI-003 sidebar width | Already Resolved — Verified (near target) | Sidebar 248 px, collapsible 68 px icon rail (`SidebarShell.module.css`). The suggestion was 220–240 px. |
| UI-004 Quick Action labels wrap | Not retested this round | — |
| UI-005 card dimensions | Already Resolved (responsive release, `docs/responsive/status.md`) | Shared kit cards; not re-measured this round. |
| UI-006 empty product area | Not retested this round | The test organization holds a product. |
| UI-007 wallet dashes | Already Resolved — Verified | Wallet tiles show real balances (₹0 when zero), a loading state and a separate error state (`Loaded`). Screenshot this round. |
| UI-008 background colours | Requirement Clarification | Brand palette is the owner's (brand alignment, 2026-10-25). |
| UI-009 expanded settings menus | Already Resolved — Verified | Groups collapse; the active group opens (`QA_EVIDENCE/browser/store-console-price-asc.png`). |
| UI-010 oversized Store promotion | Already Resolved — Verified | Compact sidebar card with a "Visit WorkEasy360 Store" action (screenshots). |

### 02 Functional (previously reported)

| ID | Status | Evidence |
|---|---|---|
| FN-001 access after order | Already Resolved — Verified | ADR-078 self-service activation; `tests/auto_trial`, `tests/purchase_access` passed this round. |
| FN-002 sign-in connection pending | Already Resolved — Verified | ADR-081; `tests/auto_trial/test_sign_in_gate.py` passed. |
| FN-003 published shows Coming Soon | Already Resolved — Verified | Publish = Store availability fix; `tests/product_manager/test_publish_store_availability.py` passed. |
| FN-004 plans missing from Store | Already Resolved — Verified | No plan cap in Store code (the only `[:4]` is "related products"); `tests/store_upgrade_adr080`, `tests/portal_store` passed. |
| FN-005 manual seat for purchaser | Already Resolved — Verified | ADR-078 buyer seat; `tests/purchase_access/test_buyer_seat.py`. |
| FN-006 trial needs admin steps | Already Resolved — Verified | ADR-078; `tests/auto_trial/test_automatic_trials.py`. |
| FN-007 "Already own" blocks upgrades | Already Resolved — Verified | ADR-080; `tests/store_upgrade_adr080/test_scheduled_terms.py`. |

### 03 Responsiveness & design

| ID | Status | Evidence |
|---|---|---|
| QA-001 – QA-005 | Already Resolved — Verified (2026-12-04 responsive release ab62b76) | `docs/responsive/status.md`, `scripts/responsive_check`. This round: dashboard at 390 px (`QA_EVIDENCE/browser/dashboard-390.png`). |
| QA-006 propagation | Already Resolved | Shared kit and tokens; this round's fixes are in shared modules (`apiFetch`, `initials`, `renewals`, kit `cardFill`). |
| QA-007 empty/loading/error states | Already Resolved (partly) | `Loaded`/`StatLoading` on the dashboard. Not audited screen by screen this round. |

### 04 Checkout, billing & wallets

| ID | Status | Evidence |
|---|---|---|
| BL-001 server pricing | Already Resolved — Verified | The quote is computed server-side from the plan version (`payments/orders.py`); `tests/store`, `tests/store_checkout` passed. |
| BL-002 GST | Already Resolved — Verified | One tax module, `billing/tax.py` (ADR-058); checkout tests passed. |
| BL-003 duplicate orders | Already Resolved — Verified | `Idempotency-Key` required on order placement; buttons disabled while busy; `tests/store/test_cart.py::test_a_replayed_key_returns_the_same_cart_order` plus the concurrency tests (see REGRESSION). |
| BL-004 payment failure | Deferred — Payment Gateway | See [PAYMENT_GATEWAY_DEFERRED_TESTS.md](PAYMENT_GATEWAY_DEFERRED_TESTS.md). |
| BL-005 wallet consistency | Already Resolved — Verified | Append-only ledger under a row lock (`wallets/`); `tests/user_admin_panel/test_wallets.py`, `tests/admin_panel` passed. |
| BL-006 wallet deductions | Fixed — Verified (AI rule) | BUG-004's fix: AI spending checks the allowance before credits; the three wallets stay apart (dashboard test "never adds them up"). |
| BL-007 status after activation | Already Resolved — Verified | ADR-078; `tests/auto_trial`. |
| BL-008 billing and renewal dates | Already Resolved — Verified | ADR-080 scheduled terms; `test_scheduled_terms.py`. Dashboard renewal window fixed (BUG-005). |
| BL-009 trial to paid | Already Resolved — Verified | ADR-080: a paid plan bought during a trial starts when it ends, with no gap or duplicate; `test_scheduled_terms.py`. |

### 05 Backend, security & performance

| ID | Status | Evidence |
|---|---|---|
| BE-001 data consistency | Fixed — Verified (dashboard) | OBS-01 and BUG-005: one definition for counts and lists. |
| BE-002 repeated requests | Fixed — Verified | BUG-007. |
| BE-003 slow queries | Not Reproduced | No slow query was demonstrated. Local dashboard: 13 GETs and no 5xx. Production timings in [PERFORMANCE_COMPARISON.md](PERFORMANCE_COMPARISON.md). |
| BE-004 authorization | Already Resolved — Verified | `tests/security` passed. Every new field sits behind the existing permission checks (`commercial.subscription.view`, wallet and product-manager grants). |
| BE-005 organization isolation | Already Resolved — Verified | `tests/isolation` (RLS) — see REGRESSION for this round's run. The new report reads one organization at a time inside its database scope. |
| BE-006 sessions | Already Resolved — Verified | `tests/accounts_center/test_session_revoke.py` (see REGRESSION). |
| BE-007 error handling | Already Resolved | Standard `ApiError` / problem bodies; not re-audited this round. |
| BE-008 buttons and links | Partially verified | The browser check covered the pages this round changed. A full crawl is the responsive release's audit. |
| BE-009 activity tracking | Already Resolved | Audit records for subscription, wallet and admin actions (existing tests). The new report writes nothing. |
| BE-010 duplicate records | Already Resolved — Verified | Unique constraints plus idempotency; concurrency tests (see REGRESSION). |

## 4. Bugs found while verifying this round (fixed before commit)

| Found by | Problem | Fix |
|---|---|---|
| Code review of the rename | The Add Partner form recognises "already belongs to an existing … account" by its exact server text. Renaming only the frontend would have broken that path. | Server message, frontend constant and both backend tests now use "WorkEasy360". |
| Browser check | The 404 tab still said "WorkEasy360". A `<title>` rendered by the page lands after the layout's own, and browsers use the first. | `metadata` on `app/not-found.tsx` (supported by Next.js 16). |
| Browser check (screenshot) | The longer AI line pushed all three wallet rows past their card. | The figure on one line, its unit on a wrapping line below; rows may shrink. The check now measures overhang. |
| Browser check (screenshot) | The product Overview card opened a gap under its heading when the column beside it grew. | `.cardBody.cardFill { align-content: start }`. The check measures the gap. |
| Architecture tests | The plan-warning code imported catalog models from controlplane, and the report used `.unscoped` outside the allowlist. | New selectors in `catalog/selectors.py` and `subscriptions/selectors.py` (allowlisted). |

## 5. Decisions the owner needs to make

1. **BUG-001: what the "Trial Plan" plans are.** Keep them as free plans (rename them), or sell a real trial (a free-trial plan with trial days, or the product's free trial) to new customers and decide what existing holders keep. Run `report_trial_named_plans` on production first to see who holds them (read-only).
2. **BUG-002: correct the Projects Yearly plan in Super Admin** (seats and features). Then review the new warnings on every product page.
3. **BUG-004: AI units.** Today 1 credit is not defined in AI tokens. Showing "available = allowance + credits" needs an approved conversion rule.
4. **BUG-008/009 in the product apps.** Their tab titles and initials are in the product repositories.
5. **Release.** Done on 2026-12-04 on the owner's instruction: this branch (`20261204T141324Z-5416c3c`), then the sign-in redesign on top of it (`20261204T153627Z-010a892`).
