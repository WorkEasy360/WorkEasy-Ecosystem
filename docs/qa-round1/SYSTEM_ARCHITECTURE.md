# System architecture: where QA round 1 sits

The architecture is documented in `docs/architecture/` (00 system context to 16 ecosystem boundary) and its ADRs (up to ADR-081). This round adds no component, service or dependency. It works inside the existing layers, summarised here only so the changes can be placed.

```
Browser (Next.js 16, React 19)
  portals by host: app. (customer console), admin. (Super Admin), partner., store., accounts./auth.
  lib/api/client.ts apiFetch  <- BUG-007: shares identical in-flight GETs
  features/console            <- BUG-004 (AI tile), BUG-005 (renewals.ts), OBS-01
  features/store              <- BUG-003 (cardLines), BUG-006 (labels)
  features/controlplane       <- BUG-001/002 warnings on the product page
  lib/initials.ts             <- BUG-009 one initials rule
        |
        |  /api/v1 (same origin through the edge)
        v
Django (backend/workeasy360)
  interfaces/api/v1           <- dashboard view: subscriptions[], subscription_counts, window 1..365
  commercial/controlplane     <- store.py per_month_minor + sort; product_manager plan_warnings
  commercial/catalog          <- domain.plan_warnings (pure rules); selectors card_highlights,
                                 standard_plans_in_force; migration 0020 (data)
  commercial/wallets          <- usage.allowance_left, credits_block_ai fix; customer AI fields
  commercial/subscriptions    <- selectors.plan_name_lines + trial_named_plans report (read-only)
        |
        v
PostgreSQL (row-level security per organization) + Redis (caches) + RabbitMQ/Celery (unchanged)
```

## Principles kept

- **Server decides, browser shows.** Prices, per-month amounts, the AI spending rule and plan warnings are computed on the server. The browser formats them and applies one shared rule for calendar-day renewal windows, because dates are shown in the viewer's time zone.
- **Additive contracts.** No field removed or renamed ([API_CONTRACTS.md](API_CONTRACTS.md)).
- **Module boundaries.** Selectors between modules, `.unscoped` only where allowlisted; enforced by `backend/tests/architecture`.
- **Products are data.** No product code, plan ID, price or permission is hard-coded. Warnings, highlights and sorting work for any product added through Super Admin. Migration 0020 reads 0019's data file rather than naming products.
- **Payment gateway excluded** ([PAYMENT_GATEWAY_DEFERRED_TESTS.md](PAYMENT_GATEWAY_DEFERRED_TESTS.md)).

## Future products (brief Phase 12)

Nothing in this round is specific to one product. A product created in Super Admin automatically gets:

- per-month sorting from its prices;
- card lines from its own feature cards;
- plan warnings from its plans;
- the AI allowance rule from the platform's AI-token rate;
- the same dashboard and initials rules.
