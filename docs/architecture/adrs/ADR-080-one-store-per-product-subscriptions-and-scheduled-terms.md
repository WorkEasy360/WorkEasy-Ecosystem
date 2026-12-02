# ADR-080: One Store everywhere, one subscription per product, and paid terms that start when the current one ends

Date: 2026-12-02. Status: proposed; branch `feat/store-checkout-upgrade`, cut from `feat/store-redesign` (`7986966`, the release in production). **Not deployed.**

Builds on:
- ADR-056 (store merchandising)
- ADR-065 (the Store's own host)
- ADR-068 (the Product Publisher)
- ADR-073 (from a verified purchase to using the product)
- ADR-078 (self-service activation)
- ADR-079 (the compact Store)

Record: `docs/store-checkout/status.md`.

## Context

The owner's brief "WorkEasy360 - Complete Store, Checkout & Subscription System Upgrade" (2026-12-02) came with a reference, "Easy CRM - Product Page & Checkout Redesign" (three pages). The audit found these root causes.

1. **"You already own this product" when upgrading from a trial.** A Store "Trial Plan" is a ₹0 standard plan, which is a subscription line. Any paid plan of that product was refused with `already_owned`. A product trial (ADR-038) was instead converted at once, and the customer lost the trial days left.

2. **A yearly plan could not be bought next to a monthly one.** An organization had exactly one open subscription with one billing interval. `_base_quote` silently replaced the interval the customer chose with the subscription's. `add_paid_line` refused with `interval_mismatch`. A customer on the monthly ₹0 Trial Plan of one product could therefore not buy any product's yearly plan.

3. **₹0/month in the User Admin Store.** Both server "from" prices (`store.price_from`, `marketplace._starting_price`) took the lowest *monthly* amount, including ₹0. The public card hid this by recomputing the price in the browser.

4. **"Only two of three plans".** The product page's plan list kept only the plans priced in the selected Monthly/Yearly period. The publisher also hid a plan saved without a price, without saying why.

5. **Two different Stores.** The public Store and the User Admin Store were separate implementations: cards, product page and checkout. The User Admin one showed no prices before billing details existed.

6. **Missing content.** There were no FAQs, no feature descriptions and no image alt text. There were at most ten screenshots, and a separate Screenshots section. There was no multi-year interval.

## Decision

### 1. One subscription per product (`Subscription.product_code`)

- A single-plan purchase opens or joins **its product's own subscription**. An add-on joins its base's subscription.
- Bundles and carts keep the **organization-wide** subscription (`product_code=""`).
- The database key `uq_one_open_subscription_per_org` becomes `uq_one_open_subscription_per_scope`: one open subscription per `(organization, product_code)`.
- A product is still held once across all scopes. This is checked in `services._held_elsewhere`, in the order's `_assert_open_for` and in `decide`.
- Migration `subscriptions.0008`, data step: an open subscription whose lines (past and present) are all one product, with no bundle line, takes that product's code. Its reverse empties the codes. It is refused if a second scope was opened since.
- A product's own subscription whose last line ended **starts afresh** on the interval bought next (`_restart_if_empty`).
- The quote uses the interval the customer chose. Proration applies only when joining a subscription that still holds lines, which in practice means an add-on.
- Ending a product's only line in its own subscription is allowed. It ends at the period end, and the empty subscription bills nothing. The organization-wide scope keeps the `last_product` rule (cancel instead), so refunds still cancel there.
- An overdue invoice in **any** of the organization's subscriptions still stops every new purchase (`outstanding_balance`), as it did with one subscription.

### 2. Scheduled paid terms (`subscriptions.ScheduledTerm`)

`terms.decide` gives one of three answers.
- **Now**: the product is not held, or what held it has ended.
- **Schedule**: a product trial, a subscription trial, a free plan or a paid plan still holds it. The new plan starts when that ends: the trial's end, or the line's or period's end.
- **Refuse**, with a reason:
  - `change_scheduled`: a term already waits.
  - `already_owned`: the same plan in the same period, still renewing; the product came with a bundle; or the subscription is billed on agreed terms or by a partner.
  - `outstanding_balance`.
  - `subscription_not_open`: the subscription is cancelled.

The quote carries `schedule` (starts, ends, what it replaces).
- The amount is the **full term at today's price**, with no proration.
- The set-up fee is charged only with the product's first paid plan.
- `place` refuses `schedule_not_accepted` unless the request carries `accept_schedule: true`. The checkout shows the dates and asks for a tick.
- `Order.starts_at` records the accepted date (migration `payments.0010`).

**Fulfilment** (`orders._fulfil_scheduled`) decides again.
- If the holding ended meanwhile, the plan starts at once.
- Otherwise it records a `ScheduledTerm`: order, plan version, price snapshot, interval, starts and ends.
  - It is unique per order, so a redelivered webhook schedules nothing twice.
  - One term per product may wait (`uq_scheduled_term_open`).
  - A due-work timer is set for `starts_at`.
- A ₹0 plan that must wait is scheduled the same way, with no payment.

**Starting a term** (`system.apply_term`) is a system write in one transaction:
1. The outgoing line ends at `starts_at`.
2. The product's subscription is changed **in place** (active, the term's interval, its first period from `starts_at` to `ends_at`). If there is none, a subscription is opened. The same workspace, data and records are kept.
3. The paid line is added at `starts_at` at the agreed price.
4. A listener in `payments` (`orders.link_scheduled_term`) links the order's invoice to that first period. Period invoicing finds it paid, so the term is never billed twice.

It runs from the timer task `commercial.subscriptions.apply_term`, and from the clock sweep before any other transition as a retry. A term that fails stays scheduled. Meanwhile the sweep will not expire or renew the subscription it replaces (`_term_waiting`), so there is no lost access and no bill for the old plan. Product trials end by time; the paid line takes over at the same instant, and the sweep marks the trial converted.

No payment method is debited automatically. Renewals stay invoices the customer pays (there is no stored mandate).

### 3. One canonical "from" price

`marketplace.starting_paid` is used by both stores, the cards and the product page.
- It ignores free trials, free plans and one-time prices.
- It picks the cheapest plan by monthly cost and shows **that plan's own amount and period** ("From ₹9,999/year").
- The User Admin Store prices in the Store's default currency before billing details exist.
- Both carry the GST terms.

### 4. One Store, two places (`features/store/surface.tsx`)

The public Store and the User Admin Store render the **same** catalog grid, card, product page, checkout and confirmation.
- `StoreSurface` supplies only where links go, which endpoint lists products, and which organization a purchase is for.
- The User Admin Store keeps User Admin's frame, and a fixed organization (`StoreAccountProvider fixedOrganization`).
- A cart, a bundle or a trial activation keeps User Admin's own order page.

### 5. The product page and checkout (the owner's reference)

**Product page:** two columns sized by their own container (about 65/35).
- The media area: the video first, the screenshots as thumbnails under it, zoom, previous and next. The separate Screenshots section and the section tabs are gone.
- A sticky panel lists **every plan in every period it is sold for**, plus the trial (scrollable past four), with the summary and the one fitting action.
- What you get, Compare plans (one column per plan; "—" for anything not set), questions, platform availability.

**Checkout:**
- Plan ✓ - Details & payment - Done.
- Account (prefilled; mobile number saved as `BillingAccount.billing_phone`, migration `billing.0004`).
- Billing (state as place of supply, PIN, address, city, optional GSTIN).
- Payment method: only the connected provider's own methods, plus the Platform Wallet.
- A sticky order summary with coupon, subtotal, discount, GST, wallet, total today, start and renewal dates, and the terms.
- A free trial is a short page with no payment fields.

### 6. Catalog content (migration `catalog.0018`)

- `Product.feature_cards`: up to 24 cards, each with a title, a description and an allow-listed icon.
- `Product.faqs`: up to 30.
- `ProductMedia.alt_text`.
- Up to 24 screenshots (it was 10).
- Two- and three-year intervals (`biennial`, `triennial`; migration `pricing.0006` for the choices).
- The Publisher edits all of these.
- Each plan shows why it is or is not in the Store (`store_state`).
- `MAX_PLANS` is 50, a sanity bound on one save.
- Catalog cache refresh was added where it was missing: plan creation, plan rules, and a reorder on its own.

## Not changed, deliberately

- **Immediate prorated upgrades of paid plans.** `change_plan` stays as it was. The Store offers changes from the end of the term, as the brief allows ("do not silently invent proration rules").
- **A custom duration in days**, **an extra-seat price** separate from the plan, and **per-plan effective dates** in the Publisher.
- **Automatic seat revocation** when a new term includes fewer seats. The checkout warns before payment; nothing is deleted.
- **Orphaned media files** are still left to the files module's retention.

## Consequences

- Several older tests assumed one subscription per organization. They were updated to say what is true now (a second product has its own subscription and full term). The behaviour they protected otherwise stands: the overdue block, bundle components and idempotency.
- Migrations: `subscriptions.0008` (with a data step), `tenancy.0019` (RLS on the new table), `payments.0010`, `catalog.0018`, `billing.0004`, `pricing.0006`. All are additive and reversible.
- The dashboard's single "current subscription" summary (`console_views`) shows the first open subscription. That is good enough for its headline, but not a full list.
