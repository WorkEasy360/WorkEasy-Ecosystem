# Publishing and Store availability (2026-12-02)

The owner's brief "Fix Product Publishing and Store Availability". HRMS was added and published from Super Admin. The User Admin Store showed it "Coming Soon" / "Not on sale yet", with no trial, no plans and no logo.

Branch `feat/publish-store-availability`, from the deployed `a2a10f7`.

## Root cause

Read from production, read-only, on 2026-12-02:

| Product | Status / listing | Plans | Logo | Sign-in integration | Store |
|---|---|---|---|---|---|
| hrms | available / listed | 3 active, priced | yes | **draft** (prepared at Add Product, never activated) | coming_soon |
| lms | available / listed | 2 active, priced | yes | **draft** | coming_soon |
| easy_crm, easybook, easy_project, easy_helpdesk | available / listed | priced | yes | active | available |

1. **Publishing and the Store used two different rules.**
   - On 30 Nov the owner decided the Store sells only a product customers can open: its WorkEasy360 sign-in integration must be active (`catalog.selectors.sign_in_ready_codes`). Until then the Store shows it "Coming soon".
   - The publish checklist read a draft prepared by automatic setup (ADR-074) as "nothing to verify yet" (`ecosystem.selectors.sign_in_proven` returns `None`). So the checklist passed.
   - HRMS and LMS were therefore published in Super Admin and "Coming soon" in every Store, silently.
2. **The HRMS and LMS apps cannot do WorkEasy360 sign-in yet.**
   - `https://hrms.workeasy360.com/.well-known/workeasy360-sso` and `https://learn.workeasy360.com/.well-known/workeasy360-sso` answer 404, so automatic setup can never activate them.
   - Their sign-in code exists on branch `feat/workeasy360-accounts-sso` in each app's repository, but it is not deployed. The HRMS branch also has no compatibility document.
3. **Logos.**
   - Store cards replaced any logo wider than 1.6:1 with a category icon. Every live logo is a wordmark, so no Store card showed one.
   - A product not on sale had its listing images withheld altogether, so HRMS showed no logo even on its own page.

Making HRMS sellable without working sign-in would bypass the SSO requirement, which the brief rules out. So the fix makes publishing truthful, shows the waiting state in Super Admin, and fixes the logos. HRMS and LMS go on sale by themselves once their sign-in is live; nothing in the platform needs changing for that.

## Follow-up the same day: publish needs an active sign-in only

Booking (added 2026-12-02) could not be published even after its sign-in was activated: the checklist still required one completed sign-in (the 18 Nov rule), and no organization can hold a product before it is on sale. The owner chose to drop that requirement. Publish now asks exactly the Store's question, whether the integration is active. Automatic setup has already proven the key, the addresses and the domain by then. "No sign-in completed yet" stays a warning on the product's integration readiness.

## Changes

| Area | Change |
|---|---|
| Publish checklist | "WorkEasy360 sign-in connected" now asks the Store's own question: the integration is active, and one sign-in has completed (the rule since 18 Nov). A product that publishes is on sale at once. A refusal names the requirement and what to do. Publish stays one transaction, and nothing changes on refusal. |
| Product Manager | Each product carries `sign_in_ready`. A published product that the Store cannot sell reads **Waiting for sign-in** in the list, the header and the Overview, never "Published". Its page explains why and what to finish. |
| Store cards and product page | The uploaded logo always shows. A wide wordmark gets a wider box (up to 1.8:1 on cards, 2.4:1 on the product page) instead of an icon. An image that fails to load falls back to the icon. |
| Announced products | A product the Store shows as Coming Soon (explicitly, or waiting for sign-in) shows its logo, banner, screenshots and video. The public media routes serve exactly the products `public_products` lists. A hidden or draft product's files stay private. |

No migration and no new route. Existing products, plans, subscriptions, orders and billing are untouched.

**API:**
- `GET /api/v1/admin/products/console`: each product gains `sign_in_ready`.
- The publish refusal (400, `missing`) is unchanged in shape. The label is now "WorkEasy360 sign-in connected", and the message adds the instruction.

## Files

- Backend:
  - `commercial/catalog/selectors.py`: `_sign_in_publishable` and `_on_the_store`.
  - `commercial/catalog/domain.py`: label and detail.
  - `commercial/catalog/services.py`: the refusal message.
  - `commercial/controlplane/products.py`: `sign_in_ready`.
  - `commercial/controlplane/portal_store.py`: images for announced products.
- Frontend:
  - `features/store/ProductCard.tsx`: `useLogo`.
  - `features/controlplane/productmanager/ProductManager.tsx`: `waitingForSignIn` and `VisibilityBadge`.
  - `features/controlplane/productmanager/ProductDetail.tsx`.
  - `lib/api/controlPlane.ts`.
- Tests:
  - `backend/tests/product_manager/test_publish_store_availability.py` (new, runs with the real sell gate).
  - `test_product_manager.py`.
  - `features/store/store.test.tsx`.
  - `productmanager/product-manager.test.tsx`.
- Browser check: `scripts/publish_check/{seed.py,check.js}`.

## Verification (local)

- Backend tests:
  - product_manager: 200 passed, including the 4 new end-to-end tests: refused with the reason, on sale once connected, losing sign-in shows up in Super Admin, and a Coming Soon logo is served while a hidden one is not.
  - Store, console, portal store, checkout, domain, upgrade, ADR-080, auto-trial, catalog and architecture suites: 470 passed.
  - integration kit: passed.
- vitest: product manager and Store, 163 passed; partner/storefront/console store suites also passed (449 in the wider run). tsc and eslint are clean.
- Real browser (production build, scratch backend and database, local edge): `scripts/publish_check/check.js` **18/18**. Screenshots:
  - `admin-products-1440`
  - `admin-hr-desk-1440`
  - `admin-publish-refused-1440`
  - `store-cards-1440`
  - `store-cards-390`
  - `store-hr-desk-1440`
- **Before:** the owner's own screenshots of production (HRMS "Coming Soon", category icons on every card).

## Brief items not done in this change

- **HRMS and LMS on sale.** Each app has to go live with WorkEasy360 sign-in, following the pattern used on 30 Nov for EasyBook, Help Desk and Easy Project:
  1. Merge its SSO branch and add a compatibility document.
  2. Set up production keys and `WORKEASY360_*` secrets.
  3. Attest its domain.
  4. Link existing companies.
  5. Deploy the app.
  6. Run Sign-in setup, then sign in once.

  These are deployments of other products, and some steps are the owner's. Once setup passes, the product goes on sale by itself, with its plans, trial and logo.
- **Trial, purchase, entitlement, SSO launch and upgrade journeys.** These are existing flows, unchanged here, and covered by the Store and ADR-080 suites above. They were not re-run end to end with a new customer in this change.

## Deploy and rollback

- **Deploy:** the usual delta images and `WE360-Deploy-workeasy`. There is no migration.
- **Expected effect after deploy:**
  - Every Store card shows its product's logo.
  - HRMS and LMS read "Waiting for sign-in" in Super Admin and still "Coming Soon" in the Store, now with their own logos.
  - Publishing a product whose sign-in is not live is refused, with the reason.
- **Rollback:** `WE360-Rollback-workeasy` to `20261202T075245Z-a2a10f7`. There is no schema change.
