# ADR-079: Store redesign - compact marketplace, Start Free and Renew Plan

- Status: Accepted (2026-11-30), not yet deployed
- Context: owner brief "WorkEasy360 Store - Complete Frontend & Backend Redesign" (30 Nov 2026)
- Builds on: ADR-065 (Digital Store on its own host), ADR-056 (merchandising), ADR-073 (lapsed paid products), ADR-078 (automatic activation and product access)

## Context

The Store home (`store.workeasy360.com/`) worked, but its product section was long: at 1440 px the section was 1,514 px tall and each card 602-646 px (logo, long description, category and availability chips, free-offer chips, three feature ticks, price, two stacked buttons). The brief asks for a compact, conversion-focused marketplace: a short hero, a category row, three compact cards per row beside a promotional column, smart product actions, and Super Admin control over how a product is presented - without new product tables, new auth or product-specific checkout.

Almost everything the brief lists already exists: the public catalog (`GET public/store`) with categories, collections (Featured, Popular, Best Seller, New), search and facets; the Product Manager's merchandising form; server-decided product access (ADR-078); zero-cost checkout; launch through WorkEasy360 SSO.

## Decision

1. **Reuse, don't duplicate.** The home is rebuilt over the same public catalog read, the same access endpoint, the same checkout and the same launch. No new endpoint, table or service.

2. **Two catalog fields (catalog.0017, additive, database defaults).**
   - `Product.best_for_teams` - a merchandising flag like `featured`/`popular`; it is the "Best for Teams" collection (`teams`) in the Store's discovery views and filter.
   - `Product.accent` - one of `green, blue, purple, orange, sky, pink, teal`, or `""` (automatic). Presentation only. When automatic, the Store picks a default from the product's own category and name words (CRM green, books blue, projects purple, helpdesk orange, LMS sky, booking pink, HRMS teal), else a hash of the code - never a product-code dependency.
   Both are edited in Super Admin -> Product Manager -> Store merchandising, validated by `catalog.services.update_product`, audited, and they refresh the public catalog cache on commit like every other product edit.

3. **Two more server-decided actions (`provisioning.activation`).**
   - `start_free`: the product is not held, no trial is offered, and a standard plan is on sale at no cost. Carries `plan_code`, `plan_version_id`, `interval` - identifiers only.
   - `renew`: a paid product the organization held ended within ADR-073's lapsed window. Decided **before** any trial offer (an organization that paid is asked to renew, not offered a trial). Carries the plan it held, as it is on sale now (yearly price first), or no plan when that plan is no longer sold (the page then shows the product's plans).
   Both go through the ordinary checkout, which quotes, authorises and de-duplicates the order again. Order of decisions for a product not held: coming soon -> renew -> trial -> trial used (upgrade) -> free plan -> buy -> contact sales.

4. **The card's labels (compact mode of `AccessActions`).** Try Free, Start Free, Buy Now, Sign In, Renew Plan, Setting Up, Retry Setup - each with an accessible name that names the product ("Sign in to Easy CRM"). A card has exactly two buttons (primary + View Details); Upgrade, Manage Subscription and long notes stay on the product page. A visitor's action comes from the public catalog (trial -> Try Free, free plan -> Start Free, else Buy Now); the server's answer replaces it once signed in.

5. **After checkout.** The confirmation page now shows the same server-decided action for a single-product plan order (paid or zero-cost) as it already did for trials: it re-reads access once, shows Setting Up while provisioning runs (polling), then Sign In. Only for the organization the Store is reading access for; otherwise My Products as before.

6. **Discovery is honest.** Featured / Popular / Best for Teams appear only when at least one product carries the flag; nothing is invented. The home filters the already-loaded public catalog in the browser (the endpoint returns the whole filtered catalog; it does not paginate), shows six, and "View All Products" opens `/store/products` with the same category and search on the server.

7. **Brand colours with accessible contrast.** Store-scoped tokens: `#008C45` brand, `#003B32` dark band/footer, `#00C853` accent on dark, `#F7F9F8` canvas, `#101828` text, `#E5E7EB` borders. White text on `#008C45` is 4.3:1 (below WCAG AA for normal text), so buttons and links use `#007A3D` (5.4:1); `#008C45` is used for fills, rules and icons.

## Consequences

- A new product published from Super Admin appears on the home, in its category and in search with no frontend change; its card colour follows its category unless the admin picks one.
- Live data today: every product has a no-cost "Trial Plan" (a standard plan at ₹0) and no trial configured, so signed-in customers and visitors will see **Start Free**, which checks out that plan at no cost.
- An immediately cancelled subscription stays `cancelled` until the commercial clock (every 5 minutes) expires it, and one open subscription per organization is a database rule: in that window a Renew Plan checkout is refused with "The subscription is ending". A normal period-end expiry does not have this window.
- Rollback: deploy the previous release; catalog.0017's two columns have database defaults and are ignored by older code (no reverse migration needed).
