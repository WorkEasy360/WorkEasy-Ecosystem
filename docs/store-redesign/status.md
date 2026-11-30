# Store redesign - status (2026-11-30)

Owner brief: "WorkEasy360 Store - Complete Frontend & Backend Redesign". Decision record: ADR-079.

**Where the work is**

| | |
|---|---|
| Branch | `feat/store-redesign` |
| Worktree | `~/w360wt/store-redesign` |
| Based on | `c0d634b`, the release in production today (PR #23) |
| Committed | Yes: `88aae56` (PR #24), plus a test-script fix `ae62b56` |
| Deployed | Yes: release `20261130T174528Z-88aae56`, 2026-11-30 17:46 UTC |

**Reference image.** The brief says "attached", but no image came with the message. The design follows the brief's written specification and the Store's existing layout.

## Phase results

| Phase | Result |
|---|---|
| 01 Audit and plan | Done (below) |
| 02 Design system, header, hero | Done |
| 03 Cards, categories, filtering, sidebar | Done |
| 04 Backend integration and product state | Done |
| 05 Super Admin integration | Done |
| 06 Checkout, subscriptions, provisioning, SSO | Verified in a real browser (see the limits under Known issues) |
| 07 Responsive, accessibility, performance | Done |
| 08 Regression and readiness | Done. Deployed 2026-11-30 after CI's full backend Tests job passed on `88aae56`. |

## 01 - Audit findings

Most of the brief already existed: ADR-065 (Digital Store), ADR-056 (merchandising) and ADR-078 (server-decided product access).

The following were reused as they are, with no duplicate built:

- **Public catalog.** `GET public/store` is built from the authoritative catalog and price books. It carries categories, collections (Featured, Popular, Best Seller, New), search, facets, and cache refresh on every product, plan or price edit.
- **Header and footer.** The header (Products, Recharge, Partners, Help, search, Sign In / Get Started, account menu) and the footer (Products, Support, Partners, Legal).
- **Product access.** `GET orgs/<slug>/product-access`: open, start_trial, buy, upgrade, setting_up, retry_setup, ask_owner, unavailable, contact_sales.
- **Checkout.** Zero-cost orders, Platform Wallet plus gateway, and 18% GST on INR.
- **Launch.** Through WorkEasy360 SSO.
- **Super Admin.** The Product Manager's Store merchandising form and its flags.

The gaps were:

- the long product section;
- no Start Free or Renew Plan action;
- no "Best for Teams" flag;
- no per-product accent colour;
- search did not cover features;
- no error/retry state on the home page;
- after a paid or ₹0 plan order, the confirmation sent customers to My Products instead of showing Sign In.

## What changed

### Backend (catalog.0017, additive)

**Catalog fields**

- `Product.best_for_teams` is a new merchandising flag. It forms the collection `teams` ("Best for Teams").
- `Product.accent` takes one of `green`, `blue`, `purple`, `orange`, `sky`, `pink` or `teal`, or `""` for automatic.
- Both are validated, audited and cache-refreshed like every other product edit.
- Both appear on the public card (`accent`, and `badges` containing `teams`) and in the admin product record.

**Product access** (`commercial/provisioning/activation.py`) gains two actions:

- `start_free`: a no-cost plan with no trial offered.
- `renew`: a paid product that lapsed. It is decided before any trial offer.

Both carry `plan_code`, `plan_version_id` and `interval`. These are identifiers only: the checkout prices and authorises the order again. `renew` also carries `ended_at` and `lapsed_plan_name`.

**Store search** (`controlplane/store.py`) now also matches a product's key features (`highlights`).

### Frontend

**Home** (`StoreHome.tsx` and `StoreHome.module.css`)

- **Hero.** About 240-290px tall, with the brief's headline, text and buttons, four benefits, and a picture of connected products drawn from the catalog.
- **Category row.** One row that scrolls sideways on mobile, built from the catalog.
- **Product section.** About 75% width, with three cards per row and six products before "View All Products".
  - Featured / Popular / Best for Teams views, shown only when a product carries that flag.
  - Search by name, description, category or feature, with a result count and Clear filters.
  - Loading skeletons, an empty state, and an error state with "Try again".
  - Choosing a category or typing a search looks across all products. Choosing a view clears the category and search.
- **Sidebar.** Recharge & Buy Credits, and Become a Partner (about 25% width).
- **Below.** A five-item benefits strip, and How It Works in four steps with "View Detailed Guide".

**Product card** (`ProductCard.tsx` and `ProductCard.module.css`)

- About 234-240px tall, with equal heights in a row.
- Contents: icon or logo (a wide wordmark falls back to the icon), name, one badge taken from Super Admin flags, a two-line description, at most two tags, "From ₹X/period + GST", and two buttons side by side.
- Accent: the admin's choice, or a default from the category's words.

**Card actions** (the compact mode of `AccessActions`)

| Situation | Primary button |
|---|---|
| Eligible free trial | Try Free |
| Free plan | Start Free |
| Paid plans only | Buy Now |
| Active subscription or trial | Sign In |
| Expired paid plan | Renew Plan |
| Provisioning in progress | Setting Up |
| Recoverable failure | Retry Setup |

- Each button's accessible name includes the product, for example "Sign in to Easy CRM".
- A card always has exactly two buttons.

**Confirmation page.** After a single-product plan order, paid or ₹0, the page reads product access again. It shows Setting Up while provisioning runs (polling), then Sign In.

**Brand tokens** (Store scope only)

| Token | Colour |
|---|---|
| Brand | `#008C45` |
| Dark band and footer | `#003B32` |
| Accent | `#00C853` |
| Canvas | `#F7F9F8` |
| Text | `#101828` |
| Borders | `#E5E7EB` |

Buttons use `#007A3D`: white text on `#008C45` is 4.3:1, which fails WCAG AA.

**Super Admin** (Product Manager > Store merchandising): a "Card accent colour" select and a "Best for Teams" badge checkbox.

**Catalog loading.** `StoreShell` exposes `useShellCatalogState()`, which carries the failed state and a retry. `useShellCatalog()` is unchanged.

### Files

**Modified**

- `backend/workeasy360/commercial/catalog/{domain,models,selectors,services}.py`
- `backend/workeasy360/commercial/controlplane/{products,store}.py`
- `backend/workeasy360/commercial/provisioning/activation.py`
- `backend/tests/phase10/test_10f_architecture.py` (the migration tripwire, updated deliberately)
- `frontend/src/features/store/{StoreHome,ProductCard,productAccess,StoreShell,CheckoutComplete}.tsx`
- `frontend/src/features/store/Store.module.css`
- `frontend/src/features/store/{store,product-access,product-page}.test.tsx`
- `frontend/src/features/controlplane/productmanager/{MerchandisingForm.tsx,product-manager.test.tsx}`
- `frontend/src/lib/api/{public,productAccess,controlPlane}.ts`
- `scripts/store_domain_check/browser_check.js` (two selectors for the new home)

**New**

- `backend/workeasy360/commercial/catalog/migrations/0017_store_card_accent_and_teams.py`
- `backend/tests/portal_store/test_store_redesign_cards.py`
- `backend/tests/auto_trial/test_store_redesign_actions.py`
- `frontend/src/features/store/{ProductCard,StoreHome}.module.css`
- `scripts/store_redesign_check/{redesign_check.js,README.md}`
- `docs/architecture/adrs/ADR-079-store-redesign-compact-marketplace.md`
- this file

### API and database changes

- **Migration** `catalog.0017`: two columns with database defaults. No row is rewritten, and older code ignores them.
- **No new endpoint.**
- **Responses gain fields:**
  - the public Store card: `accent`, and `teams` in `badges` and in the collections facet;
  - `product-access`: the `start_free` and `renew` actions, with their plan identifiers;
  - the admin product: `accent` and `best_for_teams`.
- **Admin PATCH** `catalog/products/<id>` accepts `accent` and `best_for_teams`.

## Test results (actual counts)

| Suite | Result |
|---|---|
| New backend tests (cards: accent, teams, featured/popular, feature search, validation, permission; actions: trial-first, start_free then checkout then open, buy, renew then checkout then open) | 15/15 passed |
| Related backend suites (auto_trial, portal_store, product_manager, store_domain, store_upgrade, store_console, product_publisher, product_categories, purchase_access, architecture, security, phase10 tripwire) | **931 passed, 0 failed** (details below) |
| vitest: `features/store` + `controlplane/productmanager` | 154/154 passed, then 21/21 (store.test.tsx) and the merchandising tests after the last edits |
| ESLint on changed files | clean |
| ruff, ruff format, mypy (CI config) | clean; mypy "no issues found in 35 source files" |
| `makemigrations --check` | No changes detected |
| Real browser: existing Store regression (`store_domain_check`, 72 checks) | **72/72 passed** on the final build |
| Real browser: redesign (`store_redesign_check`, 63 checks) | **63/63 passed** on the final build |

What the 72 regression checks cover:

- the paid checkout: ₹24,000 + GST, ₹10,000 from the Platform Wallet and ₹18,320 through the test gateway;
- the wallet is held, not taken, until payment is confirmed;
- one fulfilled order, and the confirmation page;
- Recharge to the Consumption Wallet only;
- the My Account pass into User Admin;
- robots and sitemap, policies, partners, and the Store's own sign-in;
- axe, and no sideways scroll at 390 and 320 px;
- no CSP violation and no console error.

What the 63 redesign checks cover:

- the layout at all six widths;
- axe at 1440 and 390 px;
- filtering in place, search, the empty state and Clear filters;
- all 30 header, home and footer links answer;
- a visitor's Start Free goes to the no-cost plan's checkout, and Coming Soon offers nothing to buy;
- the owner's journey:
  1. Start Free, then sign in at the checkout.
  2. Activate Free Plan: one fulfilled order, nothing charged.
  3. The confirmation shows **Sign in to WorkEasy Books**, and the home card shows **Sign In**.
  4. Clicking it goes through the launch endpoint to `https://book.workeasy360.com/`.
- Super Admin:
  - the accent, Best for Teams and Featured show on the Store;
  - a new product announced in a new category appears with no frontend change;
  - unlisting it removes the product and its now-empty category.

### Backend regression

- **Main run:** 923 passed and 8 errored. It used an isolated test database (`w360store_test`) so that it would not disturb other sessions.
- **The 8 errors.** None was an assertion. Five are concurrency tests that need the shared test database, and three use the `caplog` fixture, which the run's `-p no:logging` flag had removed.
- **Re-run.** All 8 passed on the shared test database: the five concurrency tests one at a time, and the three log tests with logging enabled. No other pytest was running at the time.
- **Not run locally:** the full backend suite (about 5,600 tests). The CI Tests job runs it.

## Before and after (desktop 1440px, same Store frame)

| | Before (live, 5 products) | After (scratch catalog, 6 shown of 12) |
|---|---|---|
| Product section height | 1,514 px | **624 px (59% shorter)** |
| Card height | 602-646 px | **234-240 px** |
| Hero height | 336 px | 290 px |
| Whole page | 3,202 px | 1,915 px |
| At 390px: product section | 3,040 px (5 cards) | 2,126 px (6 cards) |

Layout at each tested width:

| Width | Product columns | Promotional cards |
|---|---|---|
| 1920 | 3 | beside the products |
| 1440 | 3 | beside the products |
| 1024 | 3 | below |
| 768 | 2 | below |
| 390 | 1 | below |
| 360 | 1 | below |

No sideways scroll at any of these widths.

**Screenshots** are kept outside the repository, in `C:\Users\aqw03\w360-release-store-redesign\screens\`:

- `before\home-<width>.png`: the live Store, captured 2026-11-30;
- `after\home-<width>.png`, plus `after\start-free-checkout-1440.png`, `after\start-free-complete-1440.png`, `after\home-signed-in-1440.png`, `after\home-new-product-1440.png` and `after\home-search-empty.png`;
- `regression\`: the existing harness's pages.

## Known issues and blockers

1. **No reference image.** It was not attached, so the build follows the brief's text. Send the image if the layout should match it more closely.
2. **Live data.** Every live product has a ₹0 "Trial Plan" (a standard plan) and no trial configured. So the Store will show **Start Free** on every product, and a customer gets that ₹0 plan. If those plans are meant to be time-limited trials, configure product trials in Super Admin, and the cards will show **Try Free** instead.
3. **No flags set yet.** No live product is flagged Featured, Popular or Best for Teams. Until an admin sets them, the home shows "All Products" only. This is by design: nothing is invented.
4. **Renew after an immediate cancel.** A subscription cancelled with immediate effect stays "cancelled" until the commercial clock expires it. The clock runs every 5 minutes, and only one open subscription per organization is allowed. In that window, a Renew Plan checkout is refused with "The subscription is ending". Normal period-end expiry is not affected.
5. **New products start as Coming Soon.** A new product from Super Admin shows as Coming Soon until its WorkEasy360 sign-in is verified. This is the existing sell gate (PR #23); after verification it is on sale.
6. **SSO tested locally only up to the product's address.** The real-browser SSO check went as far as the launch endpoint's redirect to the product's sign-in address. The products' own sign-in pages were not run locally. Easy CRM, EasyBook, Help Desk and Easy Project sign-in is live and was verified on 2026-11-30 under PR #23.
7. **No browser run for the renewal and failure paths.** Renewal, payment failure, and the Setting Up / Retry Setup states are covered by backend and frontend tests and by the existing harness, not by a separate browser journey.
8. **Old home styles left in place.** Unused home-page classes from the previous design remain in `StorePages.module.css`. They are harmless and can be removed in a later cleanup.

## Deployment record (2026-11-30)

| | |
|---|---|
| Owner approval | 2026-11-30 |
| CI on `88aae56` | Tests (full backend suite), Frontend, Images, lint, typing, secret scanning, architecture and static security all passed. CodeQL flagged one alert in the browser-test script (a URL prefix check); it is fixed in `ae62b56`. |
| Release | `20261130T174528Z-88aae56` (previous `20261130T084338Z-c0d634b`), 36 s |
| Images | Delta layers on the live images, each verified file-for-file identical to a full build: backend `sha256:85db15c5…` (19,402 paths), frontend `sha256:b1de5911…` (19,930 paths) |
| Pre-deploy backup | `s3://we360-prod-backups-993191529937/predeploy/workeasy/20261130T174536Z` |
| Migration | `catalog.0017_store_card_accent_and_teams` OK |
| `verify-deployment.sh --public` | 0 failures |
| Containers | 0 restarts, no errors in the first minutes of logs |

Checked from outside after the deploy (same five products as the "before" capture):

| | Before | After |
|---|---|---|
| Product section at 1440 px | 1,514 px | 624 px |
| Cards | 602-646 px | 240 px |
| Page | 3,202 px | 1,915 px |

- No sideways scroll at 360, 390, 768, 1024, 1440 or 1920 px.
- The public API carries `accent` and the `teams` collection.
- The live screenshots are in `C:\Users\aqw03\w360-release-store-redesign\screens\live-after\`.

**Rollback:** run the SSM document `WE360-Rollback-workeasy` to `20261130T084338Z-c0d634b`. No reverse migration is needed: `catalog.0017`'s columns have defaults.

## Deployment steps (as run)

1. Commit on `feat/store-redesign`, push, and open a PR to `main` (#24, which carries PR #23's commits).
2. CI must be green, including the full backend suite.
3. Build the backend and frontend images, push them to ECR, then run `WE360-Deploy-workeasy` with the new digests. It takes the pre-deploy database backup and applies `catalog.0017`.
4. After the deploy:
   - check `store.workeasy360.com/` at 1440 and 390 px;
   - run one Start Free with a test organization;
   - in Super Admin, set an accent and the Featured flag on one product, and check the Store.

**Rollback:** `WE360-Rollback-workeasy` to `20261130T084338Z-c0d634b`. `catalog.0017`'s columns have defaults and the previous code ignores them, so no reverse migration is needed.
