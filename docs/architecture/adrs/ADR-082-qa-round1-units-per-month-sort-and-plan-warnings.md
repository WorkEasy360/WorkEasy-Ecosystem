# ADR-082: AI allowance and credits as separate units, per-month price sort, non-blocking plan warnings

- Status: Accepted (2026-12-04), pending the owner's decisions listed below
- Builds on: ADR-056 (Store pricing), ADR-058 (checkout, GST), ADR-064 (wallets), ADR-078 (activation), ADR-080 (one subscription per product)
- Record: `docs/qa-round1/` (tracker, contracts, test reports)

## Context

The QA team's round-1 report (production, 2026-12-04) found:

- **BUG-004.** AI Credits showed "0 available" while 10,000 AI tokens were included each month and none were used.
- **BUG-006.** "Price: low to high" ranked ₹2,999 per quarter below ₹9,999 per year.
- **BUG-001.** "Trial Plan" subscriptions were active and renewing.
- **BUG-002.** The Projects Yearly plan offered 1 seat and none of the core features.

Root causes:

- **BUG-004 (code).** The usage engine spent the allowance first, but `credits_block_ai` refused AI whenever the credit balance was 0. Screens showed only that balance.
- **BUG-006 (code).** The sort compared raw amounts.
- **BUG-001 and BUG-002 (configuration).** The "Trial Plan" rows are ordinary ₹0 plans, correctly fulfilled as such, and the Yearly plan was entered with those entitlements.

## Decision

1. **Allowance and credits are separate units.**
   - The allowance is counted in AI tokens; purchases and balance in credits.
   - The wallets API reports `remaining_allowance` with `allowance_unit: "ai_tokens"` and `credit_unit: "credits"`.
   - Screens show both side by side and **never add them**. No conversion rate is approved.
   - AI is blocked only when the allowance is used up and credits are 0.
2. **Prices are compared per month.**
   - Every Store card price carries `per_month_minor`: integer, rounded, months by interval, one-time counts as one.
   - The two price sorts use it, and their labels say "Price per month".
   - Sort keys are unchanged.
3. **Plan configuration problems are warnings, not rules.**
   - The Super Admin product page lists `warnings` beside the publish checklist: a plan named "trial" sold as an ordinary plan; a dearer plan with fewer seats or features than a cheaper one in the same currency.
   - They never block publishing, because a valid pricing choice can trip them.
   - No subscription is converted. A read-only command lists who holds trial-named plans.
4. **One client rule each for renewal windows and initials.**
   - Renewal windows count whole calendar days in the time zone dates are shown in.
   - Initials take the first letters of the first and last words of the display name, else of the email's local part.
5. **Identical in-flight GETs share one request**, with a copy for each caller and no cache afterwards.

## Consequences

- API changes are additive; product apps and older frontends are unaffected.
- Every product added through Super Admin gets the same sorting, card lines, warnings and AI rule; nothing is product-specific.
- The owner still decides:
  - what the production "Trial Plan" plans should be;
  - the corrected Projects Yearly plan;
  - whether credits should ever convert to AI tokens;
  - product-app titles and initials (separate repositories).
