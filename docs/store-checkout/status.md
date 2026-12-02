# Store, checkout and subscription upgrade - status (2026-12-02)

Owner brief: "WorkEasy360 - Complete Store, Checkout & Subscription System Upgrade", with the reference "Easy CRM - Product Page & Checkout Redesign" (pages 1-2: product page; page 3: checkout). Decision record: ADR-080.

| | |
|---|---|
| Branch | `feat/store-checkout-upgrade` |
| Worktree | `~/w360wt/store-checkout` |
| Based on | `7986966` (`feat/store-redesign`; production runs `88aae56`) |
| Committed | No - awaiting the owner's review |
| Deployed | No |

## Phase results

Legend: **LOCAL COMPLETE** = built and passing its local tests; **TESTED** = also passed a real-browser run; **BLOCKED** = cannot be finished here; **DEPLOYED** = in production.

| Phase | Result |
|---|---|
| 01 Existing system audit | LOCAL COMPLETE (root causes below) |
| 02 Shared Store UI | TESTED (real browser, both Stores) |
| 03 Dynamic catalog and plans | LOCAL COMPLETE |
| 04 Super Admin product form | TESTED (feature cards and FAQs reach the Store; alt text, 24 screenshots, multi-year periods, plan Store state) |
| 05 Product details redesign | TESTED (seven widths, axe) |
| 06 Checkout redesign | TESTED (trial and scheduled upgrade paid through the test provider) |
| 07 Self-service purchase and trials | LOCAL COMPLETE (no approval step existed; buyer seating already automatic, ADR-073/078) |
| 08 Subscription upgrades | TESTED (trial to paid in the browser; free plan to paid and plan change in backend tests) |
| 09 Product activation and SSO | LOCAL COMPLETE (unchanged launch path; scheduled terms start by timer and by sweep) |
| 10 Testing and release preparation | LOCAL COMPLETE; full suite on CI, a live gateway and deployment are the owner's next steps (BLOCKED here: not committed, not deployed) |

## 01 - Root causes found

1. **"You already own this product" on upgrade from a trial.** The Store's "Trial Plan" is a ₹0 plan: a subscription line. Every paid plan of the same product was refused with `already_owned`. A product trial was instead converted at once, and the remaining trial days were lost.
2. **A yearly plan could not be bought beside a monthly one.** One subscription per organization meant one billing interval. The quote silently replaced the chosen interval with the subscription's, and fulfilment refused with `interval_mismatch`.
3. **₹0/month in the User Admin Store.** Both server "from" prices took the lowest monthly amount, ₹0 included. The public card hid this by pricing in the browser.
4. **Only two of three plans.** The product page's plan list kept only plans priced in the selected Monthly/Yearly period. The publisher also kept a plan without a price out of the Store without saying why.
5. **Two Stores.** The public and User Admin Stores were separate implementations: cards, product page and checkout. The User Admin Store showed no prices before billing details existed.
6. **Missing content.** There were no FAQs, no feature descriptions and no alt text. The page had a separate Screenshots section, a ten-screenshot cap, and no multi-year periods.
7. **No Super Admin approval** exists anywhere in the purchase path. The buyer was already seated automatically (ADR-073, ADR-078). Nothing to remove there.

## What changed

See ADR-080 for the decisions.
- **Backend:** per-product subscriptions; scheduled terms (`ScheduledTerm`, `terms.decide`, `system.apply_term`, invoice linking); one canonical "from" price; catalog content fields; the billing phone; cache-refresh gaps closed.
- **Frontend:**
  - `features/store/surface.tsx` (one Store in two places).
  - `format.ts`: periods and dates worded once.
  - The product page rewritten to the reference (`ProductDetails.tsx`, `ProductPage.module.css`, `MediaGallery`).
  - The checkout rewritten to the reference (`Checkout.tsx`, `CheckoutPage.module.css`), including the scheduled-plan consent.
  - The confirmation page (scheduled start, dates, seats, Open Product / My Products / Manage Subscription / Invite Team Members).
  - Card price and trial line.
  - Access actions (Upgrade, Change Plan, scheduled plan, trial end date).
  - My Products "Next plan".
  - The User Admin Store routes `/o/<org>/store`, `/o/<org>/store/<code>`, `/o/<org>/checkout`, `/o/<org>/checkout/complete`.
  - Product Publisher: feature cards, FAQs, alt text, Store state.

## Verification (2026-12-02, local)

| Check | Result |
|---|---|
| New backend tests `tests/store_upgrade_adr080` (from price; per-product subscriptions; scheduled term from a product trial, from a free plan, plan change; consent required; second scheduled purchase refused; redelivered payment schedules once; another organization cannot see a term) | 10/10 pass |
| Affected backend suites: phase9 orders, purchase_access, store cart, auto_trial, phase11 trials, the four products, product_publisher, subscriptions module | 147 pass (concurrency tests run separately: 8/8 pass) |
| Wider commerce run (phase8/9/11, store*, portal_store, publisher, module tests) before the test updates | 943 pass. The failures were the expected behaviour changes, now updated. The phase8 errors were the local isolated database being dropped by transactional tests. |
| Architecture (import contracts 18/18, migration overlap safety, unscoped writers) | 401 pass |
| RLS isolation suite | Not runnable locally: the same 24 setup errors on the base code. CI is the signal. `subscriptions_scheduled_term` checked by hand: RLS enabled and forced, `tenant_isolation` policy with USING and WITH CHECK. |
| Frontend: full vitest | 2,085 pass (113 files). `tsc` clean; eslint clean on changed code |
| Real browser, production build, scratch DB (`scripts/store_checkout_check/check.js`) | 37/37. Covers: the card's real price; the product page at 1920/1440/1366/1024/768/390/360 with no sideways scroll, one h1 and axe clean; a trial from the page; an upgrade during the trial (the checkout's dates, consent, wallet and test provider, "Scheduled - starts", product access, no second line); the User Admin Store with the same card and page and links kept in User Admin; no CSP or console errors, no 5xx. |
| Real browser, Super Admin (`admin_check.js`) | 6/6: plan Store state, 2- and 3-year periods, a feature card and a question added in the Publisher appear on the public product page |

Screenshots: `~/w360-release-store-checkout/screens/after/` (every page at seven widths, the consented checkout, both confirmations, the Publisher). Live production "before" screenshots: `~/w360-release-store-checkout/screens/before/`.

Not run locally: the full backend suite (about 5,200 tests; GitHub CI's Tests job is the reliable full-suite signal on this machine), and a live payment gateway (only the development test provider).

## Remaining limits

- **No immediate prorated upgrade of a paid plan:** changes start at the end of the current term, as the brief allows.
- **No custom duration in days, no separate extra-seat price, no per-plan effective dates.**
- **Seat reduction is warned, not enforced.** When a new term includes fewer seats than are assigned, the checkout warns. Nothing is revoked or deleted automatically.
- **Possible few-second gap between a trial and its paid plan.** A product trial's access ends at its exact end time. The paid term starts when the due-work timer fires, normally within seconds, and the 5-minute clock sweep retries.
- **Media files are not cleaned up on removal** (the files module's retention applies).
- **Renewals are invoices the customer pays.** There is no stored payment mandate, so nothing is ever debited automatically.
