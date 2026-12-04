# QA round 1: API contract changes

This document covers only the contracts this round changed or clarified. The platform's wider contracts are documented in `docs/architecture/` (05 commercial model, 06 entitlements, 08 data ownership) and in the ADRs. Machine-readable form: [OPENAPI_SPECIFICATION.yaml](OPENAPI_SPECIFICATION.yaml), which also covers only these endpoints.

**Every change is additive.** No field was removed or renamed, and no type or meaning changed, so existing readers (the frontend, the product apps, scripts) keep working. The frontend types in `frontend/src/lib/api/*.ts` mirror each field and mark new ones optional, so an older server is still read correctly.

## 1. Organization wallets: `GET /api/v1/orgs/{org_slug}/wallets` (QA BUG-004)

`ai_credits` gains three fields:

| Field | Type | Meaning |
|---|---|---|
| `remaining_allowance` | integer \| null | What is left of this month's free allowance: `max(0, included_per_month − used_this_month)`. `null` when no allowance is configured (no live AI-token rate). |
| `allowance_unit` | `"ai_tokens"` | The unit of `included_per_month`, `used_this_month` and `remaining_allowance`. |
| `credit_unit` | `"credits"` | The unit of `balance`, `purchased_total` and `credits_spent_this_month`. |

**The two units are never added together.** No conversion between AI tokens and credits is approved, so there is no "available = allowance + credits" figure. The dashboard and the AI Credits page show the two side by side.

**Spending rule** (server, `commercial/wallets/usage.py`):

- AI usage is charged to the monthly allowance first, then to credits.
- `credits_block_ai(org)` is true only when a rate exists, the allowance is used up, **and** the credit balance is 0 or there is no wallet.

Before this round it blocked AI whenever the credit balance was 0, so an unused allowance could not be spent.

## 2. Dashboard: `GET /api/v1/orgs/{org_slug}/dashboard?window=N` (QA OBS-01)

| Field | Change |
|---|---|
| `window` (query) | Now kept within **1–365 days**. Non-numbers fall back to 7, as before. Before, any integer reached the queries (the QA team listed it as a blocked input-validation test). |
| `subscription` | **Unchanged in meaning**: the first subscription still running, or `null`. It now also carries `id`. |
| `subscriptions` | **New.** Every subscription that has not expired, each with `{id, status, billing_interval, current_period_end, trial_ends_at, products[]}`. An organization holds one subscription per product (ADR-080), so this is the list the QA team expected. |
| `subscription_counts` | **New.** `{"total": n, "<status>": n, …}` over the same list. |

The three subscription fields appear only for callers with `commercial.subscription.view`, as `subscription` did before.

**The dashboard's own counters** (Total Subscriptions, Renewals Due) are computed in the browser from `GET /orgs/{org}/subscriptions` with one shared definition (`features/console/renewals.ts`): a subscription renews within N days when its renewal date falls within N whole **calendar days** of today, in the time zone the dates are shown in. Its trial end counts only while it is trialing. Cancelled and set-to-cancel subscriptions do not renew.

## 3. Store prices and cards (QA BUG-003, BUG-006)

Applies to the organization Store (`GET /api/v1/orgs/{org_slug}/store`), the public Store (`GET /api/v1/public/store`), the partner and Super Admin Store views, and product pages: everything built from `controlplane.store.price_from`.

| Field | Change |
|---|---|
| `price.per_month_minor` | **New.** The card's price as a monthly amount in minor units: `round(amount_minor / months)`, with months = 1 monthly, 3 quarterly, 6 semi-annual, 12 annual, 24 biennial, 36 triennial. One-time and unknown intervals count as one. An integer, never a float. |
| `sort=price_asc` / `price_desc` | Now ordered by `per_month_minor`. The labels returned in `sorts` read "Price per month: low to high / high to low". The keys are unchanged. |
| `card_highlights` (org Store cards) | **New.** At most 3 lines: the titles of the product page's own feature cards, else its highlights. A card can no longer list another product's features while its page lists its own. |

The frontend type `StoreCardPrice` (`lib/api/types.ts`) replaces four identical inline price types.

## 4. Orders: what `requires_payment` means (QA OBS-02, clarification only)

The meaning depends on what carries the field:

- **On a quote** (`POST /api/v1/orgs/{org_slug}/orders/quote`): whether this purchase has something to pay **now**: `amount_due_minor > 0`, not a trial, automatic collection, and not a plan scheduled to start after a running trial.
- **On an order** (`GET /api/v1/orgs/{org_slug}/orders`, `…/orders/{order_id}`): whether the order is **still waiting for payment** (`status == "pending_payment"`). A cancelled, paid or fulfilled order reports `false`.

`amount_due_minor` keeps the amount the order was for, whatever its status. So a cancelled ₹500 top-up correctly reads `requires_payment: false, amount_due_minor: 50000`. No change.

## 5. A person's initials and display name (QA BUG-009)

The platform's one rule (`frontend/src/lib/initials.ts`):

1. Take the display name's words that contain a letter or digit. Use the first letter of the first word and of the last word ("Production Email Test" → **PT**, "Rahul Sharma" → **RS**).
2. One word gives its first two letters ("Manoj" → **MA**).
3. With no name, apply the same rule to the email's part before "@", split at `.`, `_`, `-` and `+` ("ada.lovelace@…" → **AL**).
4. Letters are taken whole (accents and non-Latin scripts are never split). Output is upper case.

The display name comes from the existing profile and SSO claims (`name`); no new identity field was added. **Product apps** (CRM, Books, HRMS, Learn) that draw their own avatar should apply this rule to the same `name` claim. That change belongs in each product's repository.

## 6. Super Admin product page: `GET /api/v1/admin/products/{product_id}` (QA BUG-001, BUG-002)

`product.warnings` is **new**: a list of `{key, plan_code, message}`, shown beside the publish checklist. **It never blocks publishing** and is not part of `readiness`.

| `key` | When |
|---|---|
| `trial_named_free_plan` | A standard plan whose name contains the word "trial" is neither a free-trial plan nor has trial days: customers keep it indefinitely and it renews. |
| `fewer_seats_for_more` | Among priced plans, in one currency, one costs more per month than another but includes fewer users (unlimited counts as most). Genuine trials are left out. |
| `fewer_features_for_more` | The same comparison over the features the plan version grants. |

The rules are pure (`commercial/catalog/domain.plan_warnings`) and compare each plan's version in force, at its direct price in each selling currency.

## 7. Client behaviour: identical requests in flight (QA BUG-007)

`apiFetch` (`frontend/src/lib/api/client.ts`) sends **one** request when several screens ask for the same GET at the same time. A request is shared only when all of these match: method GET, no body, no `AbortSignal`, no custom headers, and the same URL, organization and query. Each caller receives its own deep copy of the body, and a failure reaches every caller. Nothing is cached after the response: the next request goes to the server.

## 8. Not changed (deliberately)

- **Order and invoice numbering (OBS-03).** Invoice numbers must stay one consecutive series per supplier. Making order numbers opaque is an owner decision.
- **SSO consent frequency (OBS-04).** This is the owner's ADR-066 "ask once" design.
- **Subscription states and transitions.** See [SUBSCRIPTION_STATE_MACHINE.md](SUBSCRIPTION_STATE_MACHINE.md).
