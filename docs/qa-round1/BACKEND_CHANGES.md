# QA round 1: backend changes

Django app in `backend/workeasy360/`. Paths are relative to it.

## Changed

| Module | File | Change | QA |
|---|---|---|---|
| wallets | `commercial/wallets/usage.py` | New `allowance_left(org, meter)`. `credits_block_ai` blocks AI only when the allowance is used up **and** credits are 0. | BUG-004 |
| wallets | `commercial/wallets/customer.py` | `ai_credits` adds `remaining_allowance`, `allowance_unit`, `credit_unit` | BUG-004 |
| controlplane | `commercial/controlplane/store.py` | `per_month_minor()`; `price.per_month_minor` on every card; `price_asc`/`price_desc` sort on it; labels "Price per month: …" | BUG-006 |
| catalog | `commercial/catalog/selectors.py` | `card_highlights(content)` (feature-card titles, else highlights, at most 3); `standard_plans_in_force(product_id, at=)` | BUG-003, BUG-001/002 |
| controlplane | `commercial/controlplane/portal_store.py` | Cards carry `card_highlights` | BUG-003 |
| catalog | `commercial/catalog/domain.py` | Pure `plan_warnings(plans)`: `trial_named_free_plan`, `fewer_seats_for_more`, `fewer_features_for_more` | BUG-001/002 |
| controlplane | `commercial/controlplane/product_manager.py` | `plan_warnings(product_id)` builds the facts through selectors, per selling currency; `detail()` returns `product.warnings` | BUG-001/002 |
| subscriptions | `commercial/subscriptions/selectors.py` | `plan_name_lines(org)`: live lines on ordinary (non-trial) plans, read-only | BUG-001 |
| subscriptions | `commercial/subscriptions/trial_named_plans.py` (new) | `trial_named_holdings()`: every organization in turn, inside its own scope | BUG-001 |
| subscriptions | `commercial/subscriptions/management/commands/report_trial_named_plans.py` (new) | `manage.py report_trial_named_plans [--json]`, read-only | BUG-001 |
| API | `interfaces/api/v1/console_views.py` | Dashboard: `window` kept within 1–365; `subscriptions[]`, `subscription_counts`; `subscription` gains `id` | OBS-01 |
| controlplane | `commercial/controlplane/partner_onboarding.py` | Message casing "WorkEasy360" (the frontend matches it) | BUG-008 |
| catalog | `commercial/catalog/migrations/0020_card_highlights_loose_fix.py` (new) | Data-only fix of stale highlights ([DATABASE_MIGRATION_REPORT.md](DATABASE_MIGRATION_REPORT.md)) | BUG-003 |

## Tests

**New:**

- `tests/qa_round1/test_store_price_sort.py` (4 tests):
  - integer per-month rounding;
  - the QA ordering (₹2,999/quarter vs ₹9,999/year);
  - a card without the figure sorts the same way;
  - the label says what it compares.
- `tests/qa_round1/test_card_highlights.py` (2 tests):
  - feature cards first, then highlights, at most 3;
  - the migration takes only lists made of the wrong lines.
- `tests/qa_round1/test_plan_warnings.py` (4 tests):
  - the Projects Yearly case is flagged;
  - fewer seats than a free plan is flagged;
  - a real trial and a sensible ladder say nothing;
  - "trial" is matched as a word only.

**Added to existing files:**

- `tests/admin_panel/test_kyc_and_dashboard.py`: the allowance is spendable without credits; no rate means no allowance figure.
- `tests/user_admin_panel/test_wallets.py`: `remaining_allowance`, units, unused allowance reported.
- `tests/portal_store/test_portal_store.py`: a card lists what its product page lists.
- `tests/store_upgrade_adr080/test_scheduled_terms.py`:
  - the dashboard lists every subscription;
  - the window is kept within a year (parametrised);
  - a trial-named free plan is reported and left as it is;
  - the Super Admin sees the warning.
- `tests/product_manager/test_store.py`: `per_month_minor` in the price.
- `tests/partner_experience/test_credentials_and_atomicity.py`, `tests/partner_management/test_simplified_management.py`: message casing.

## Verified

| Check | Result |
|---|---|
| `ruff check backend` | All checks passed |
| `ruff format --check backend` | All files formatted |
| `makemigrations --check --dry-run` | No changes detected |
| Architecture tests (module boundaries, `.unscoped` allowlist) | Two violations in the first draft, then fixed: see [REGRESSION_TEST_REPORT.md](REGRESSION_TEST_REPORT.md) |
| Test runs | [REGRESSION_TEST_REPORT.md](REGRESSION_TEST_REPORT.md) |
