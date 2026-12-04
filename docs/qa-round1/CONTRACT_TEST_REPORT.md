# QA round 1: contract test report

These tests pin each changed field's presence, type and meaning against the real views and database (Django test client) or against the real API client (vitest). Results are in [REGRESSION_TEST_REPORT.md](REGRESSION_TEST_REPORT.md).

| Contract | Test | Asserts |
|---|---|---|
| `wallets.ai_credits.remaining_allowance`, units | `tests/user_admin_panel/test_wallets.py` (`test_unused_allowance_is_reported_as_remaining` and the existing wallet shape tests) | Present, integer, `max(0, included − used)`; `allowance_unit == "ai_tokens"`, `credit_unit == "credits"` |
| `remaining_allowance` is null without a rate | `tests/admin_panel/test_kyc_and_dashboard.py::TestUsage::test_no_rate_means_no_allowance_figure` | `allowance_left` is `None` with no live rate |
| AI spending rule | `…::test_the_monthly_allowance_is_spendable_without_credits` | `credits_block_ai` is false while the allowance remains, even with 0 credits |
| `dashboard.subscriptions`, `subscription_counts`, `subscription.id` | `tests/store_upgrade_adr080/test_scheduled_terms.py::test_the_dashboard_lists_every_subscription_not_only_the_first` | Every live subscription listed; counts per status; `subscription` kept |
| `dashboard?window` bounds | `…::test_the_dashboard_window_is_kept_within_a_year` (parametrised) | 200, not a server error, for out-of-range and non-numeric values. The clamp to 1–365 is in the view (`DASHBOARD_MAX_WINDOW_DAYS`); the test does not inspect the window used. |
| `price.per_month_minor` | `tests/product_manager/test_store.py`, `tests/qa_round1/test_store_price_sort.py` | The exact price object including `per_month_minor`; integer rounding |
| Per-month sort and labels | `test_store_price_sort.py::test_the_qa_ordering_is_now_per_month`, `::test_the_sort_label_says_what_it_compares` | Order and labels |
| `card_highlights` | `tests/portal_store/test_portal_store.py::test_a_card_lists_what_its_product_page_lists`, `tests/qa_round1/test_card_highlights.py` | Card = page features, at most 3 |
| `product.warnings` | `test_scheduled_terms.py::test_the_super_admin_sees_the_trial_named_plan_warning`, `tests/qa_round1/test_plan_warnings.py` | Key, plan code and message; absent from `readiness` |
| Report is read-only | `test_scheduled_terms.py::test_a_trial_named_free_plan_is_reported_and_left_as_it_is` | Lists the holding; the subscription is unchanged afterwards |
| Server message the frontend matches | `tests/partner_experience/test_credentials_and_atomicity.py`, `tests/partner_management/test_simplified_management.py` | Exact text equals the frontend's `EXISTING_ACCOUNT` |
| Client request sharing | `frontend/src/lib/api/client.test.ts` | One request for identical GETs; separate copies; none across organization, query, POST or signal; a shared failure |
| Frontend reads an older server | `frontend/src/features/console/user-dashboard.test.tsx` (its fixture has no `remaining_allowance`) | The figure is computed from included − used (990) |
| OpenAPI document | `openapi-spec-validator` | `OPENAPI_SPECIFICATION.yaml` is valid OpenAPI 3.1.0 |

## Not in place

No automated check yet compares responses to `OPENAPI_SPECIFICATION.yaml` or blocks undocumented breaking changes (brief §14.1, §16). The document covers only this round's endpoints, so such a gate would cover only those. It is proposed as follow-up work, not claimed.
