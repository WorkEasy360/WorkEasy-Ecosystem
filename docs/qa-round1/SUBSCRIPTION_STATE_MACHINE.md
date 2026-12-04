# Subscription state machine (as implemented; unchanged in QA round 1)

This round did not change any state or transition. The document records what the code enforces, so the QA findings can be read against it.

- **Source of truth:** `backend/workeasy360/commercial/subscriptions/domain.py` (`TRANSITIONS`, `assert_transition`, `MUTABLE_STATUSES`) and `contracts/enums.py` (`SubscriptionStatus`, `RenewalPolicy`).
- **Design:** `docs/architecture/06-entitlements.md`, ADR-078 (activation) and ADR-080 (one subscription per product, scheduled paid terms).

## States

| Status | Meaning | Product access |
|---|---|---|
| `trialing` | A genuine free trial: `trial_ends_at` is set | Yes, until the trial ends |
| `active` | Paid, or a permanent free plan; a valid period | Yes |
| `past_due` | A renewal invoice is unpaid | Yes (dunning) |
| `grace` | Past due, within the grace period | Yes |
| `suspended` | Dunning exhausted | Read-only, per entitlement policy |
| `cancelled` | Will not renew; access kept until `current_period_end` (it was paid for) | Yes, until the period ends |
| `expired` | Ended | No |

## Transitions (the backend refuses any other)

```
trialing  -> active | cancelled | expired
active    -> past_due | suspended | cancelled
past_due  -> active | grace | cancelled
grace     -> active | suspended | cancelled
suspended -> active | cancelled
cancelled -> expired
expired   -> (none)
```

Items, plans and seats can change only in `trialing`, `active`, `past_due` and `grace`. Clock-driven moves (a trial ending, a cancellation taking effect, a period rolling) happen only in `commercial/subscriptions/system.py`, and each is audited with the system as actor.

## How the QA findings map

| Case | State |
|---|---|
| Permanent free plan (₹0 standard plan) | `active`, no `trial_ends_at`, `renewal_policy` as configured. **This is what production's "Trial Plan" is** (BUG-001): a configuration choice, not a misclassification. |
| Genuine free trial (a free-trial plan or `trial_days > 0`, or the product's free trial) | `trialing` with `trial_ends_at`; the end-of-trial outcome comes from the plan's trial policy (ADR-078). |
| Paid plan chosen during a trial | Paid today, starts when the trial ends: a scheduled term, with no gap and no second entitlement (ADR-080). |
| Pending setup | Provisioning state, separate from subscription status (`CustomerSetup`, Retry Setup), so the two are never one ambiguous field. |

## What QA round 1 added around it (read-only)

- The dashboard lists every live subscription and counts by status (`subscription_counts`), using these status values.
- The renewal window counts `trial_ends_at` only while `trialing`; a `cancelled` or set-to-cancel subscription does not renew.
- `report_trial_named_plans` lists `active` lines on plans named "trial" that carry no trial. It changes nothing.
