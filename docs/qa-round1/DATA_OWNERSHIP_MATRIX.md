# Data ownership for the data QA round 1 touched

The platform-wide ownership rules are in `docs/architecture/08-data-ownership.md` and `01-domain-boundaries.md`. They are enforced by `backend/tests/architecture/`, which caught two violations in this round's first draft; both were fixed before commit. This table covers only what this round reads or changes.

| Data | Owner module | Who may write | How this round reads it | Organization scope |
|---|---|---|---|---|
| Products, highlights, feature cards | `commercial.catalog` | Super Admin (Product Publisher), catalog migrations | `catalog.selectors.card_highlights` for Store cards; `catalog.0020` corrects stale highlights | Platform data (not tenant) |
| Plans, plan versions, seats, features | `commercial.catalog` | Super Admin | New `catalog.selectors.standard_plans_in_force` for plan warnings (replaces a direct model import from controlplane) | Platform data |
| Prices, price books | `commercial.pricing` | Super Admin | `pricing.selectors.direct_list_prices`, `direct_currencies` | Platform data |
| Subscriptions, items | `commercial.subscriptions` | Checkout, activation, `subscriptions/system.py` (clock-driven) | Dashboard via `subscriptions.selectors.subscriptions_for_organization`; the BUG-001 report via the new `subscriptions.selectors.plan_name_lines` (read-only) | Tenant: RLS. The report enters each organization's scope in turn (`system_scope`). |
| AI usage, usage rates, wallet ledger | `commercial.wallets` | Usage intake, top-ups and purchases (append-only ledger) | `usage.allowance_left` and `credits_block_ai`; `customer._ai_credits` | Tenant |
| Orders, invoices | `commercial.payments`, `commercial.billing` | Checkout, staff | Not changed (OBS-02 documented only) | Tenant |
| Display name, email | `platform.identity` | The person (profile), Accounts | The frontend derives initials from them (`lib/initials.ts`); nothing stored | Per person |

## Rules this round followed

- No module imports another module's models. The plan-warning code first imported `catalog.models` from `controlplane`; it now uses catalog selectors.
- `.unscoped` appears only in allowlisted modules. The report's query moved into `subscriptions/selectors.py`, which is on the list and already reads across organizations for provisioning.
- Nothing in this round writes tenant data.
