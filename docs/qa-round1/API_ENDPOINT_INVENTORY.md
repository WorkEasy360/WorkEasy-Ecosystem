# API endpoint inventory for QA round 1

The platform's complete route list is `backend/workeasy360/interfaces/api/v1/urls.py`, which is the source of truth. This inventory covers only the endpoints this round changed or clarified, plus the ones the dashboard calls, so the BUG-007 request count can be read against it. Request and response shapes are in [OPENAPI_SPECIFICATION.yaml](OPENAPI_SPECIFICATION.yaml).

## Changed or clarified

| Method | Path | View | Permission | Change | Backward compatible |
|---|---|---|---|---|---|
| GET | `/api/v1/orgs/{org_slug}/wallets` | `org_account_views.wallets_view` | Wallet view grant | `ai_credits.remaining_allowance`, `allowance_unit`, `credit_unit` | Yes (added) |
| GET | `/api/v1/orgs/{org_slug}/dashboard?window=` | `console_views.dashboard_view` | Member; subscription fields with `commercial.subscription.view` | `subscriptions[]`, `subscription_counts`, `subscription.id`; `window` within 1–365 | Yes (added; window bounded) |
| GET | `/api/v1/orgs/{org_slug}/store` | `trial_views.store_view` | Member | `price.per_month_minor`, `card_highlights`; `price_asc/desc` per month; new labels | Yes (sort keys kept) |
| GET | `/api/v1/orgs/{org_slug}/store/{product_code}` | `trial_views.store_product_view` | Member | Related cards' `price.per_month_minor` | Yes |
| GET | `/api/v1/public/store` | `public_site_views.store_view` | Public | `price.per_month_minor`; per-month sort | Yes |
| GET | `/api/v1/admin/products/{product_id}` | `admin_product_manager_views.detail_view` | Staff, product-manager grant | `product.warnings[]` | Yes (added) |
| GET | `/api/v1/orgs/{org_slug}/orders/{order_id}` | `payment_views.order_detail_view` | Member, billing grant | **None**: `requires_payment` semantics documented (OBS-02) | — |
| — | `manage.py report_trial_named_plans [--json]` | management command | Server operator | New, read-only | — |

## The dashboard's first load

Recorded by the browser check: 13 GETs, none twice.

`orgs/{org}/brand`, `auth/session`, `orgs/{org}/access`, `organizations?limit=20`, `orgs/{org}/notifications`, `orgs/{org}/apps`, `orgs/{org}/setup`, `orgs/{org}/explore`, `orgs/{org}/subscriptions`, `orgs/{org}/dashboard?window=30`, `orgs/{org}/wallets`, `orgs/{org}/orders`, `orgs/{org}/audit`.

The QA team counted 14 calls on production, with `notifications` twice. The one call fewer locally is that duplicate.
