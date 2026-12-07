# ADR-084: Universal product seat policy - defaults, plan overrides, optional assignment

- Status: Accepted (implemented locally 2026-12-07; not deployed)
- Date: 2026-12-07
- Supersedes: nothing. Amends ADR-068 (Product Publisher plan cards), ADR-073
  (the buyer's seat) and ADR-078 (trial seats).

## Context

At `app.workeasy360.com/o/<org>/settings/products`, every per-seat product showed
"1 of 1" seats and only the buyer could open it. Every other member was refused by
the launcher (`NO_SEAT`) and by single sign-on (`product_no_seat`).

**Root cause.** Nobody chose one seat. It was the default in five places:

| Where | What it did |
| --- | --- |
| `commercial/catalog/models.py` `PlanVersion.included_seats` | `default=1` |
| `commercial/catalog/services.py` `draft_plan_version` | `included_seats: int = 1` |
| `commercial/controlplane/product_publisher.py` `_plan_input` / `_plan_rows` | `raw.get("included_seats", 1)`, `... else 1` |
| `interfaces/api/v1/commercial_views.py` `plan_versions_view` | `_int(body, "included_seats", 1) or 1` |
| `commercial/controlplane/store_admin.py` (duplicate plan) | `... if terms else 1` |
| Frontend `productmanager/publisher/model.ts` | `blankPlan.seats = "1"`, `planRequest` `Number(seats) \|\| 1`; the field was hidden under "Advanced plan settings" |
| Frontend `controlplane/PlanBuilder.tsx` | `includedSeats: "1"` |
| `commercial/subscriptions/trials.py` | `seats = min(plan.included_seats, offer.seat_limit)`, so trials inherited the 1 as well |

Provisioning turned that 1 into a `SeatGrant` with capacity 1. Fulfilment seated
the buyer in it (ADR-073), and the pool was full.

## Decision

### 1. One resolver: `commercial/catalog/seat_policy.py`

- **Product defaults.** Every product carries `default_included_seats`,
  `default_trial_seats` and `default_free_plan_seats` (each 50, from
  `W360_DEFAULT_PRODUCT_SEATS`) and `seat_assignment` (`optional` or `required`,
  default `optional`). These are defaults, never limits; the input bound is
  `MAX_SEATS` = 100,000.
- **Plan versions.** A version records where its seats come from in
  `PlanVersion.seats_source`:
  - `plan`: staff typed the number;
  - `product`: the version follows the product's included default;
  - `product_free`: a free plan following the free-plan default.

  A version may also carry its own `trial_seats` and `seat_assignment`
  (blank or null means the product's).
- **Resolution chains.**
  - **Paid:** the subscription line's own snapshot (`SubscriptionItem.included_seats`),
    then the plan version, then the product default, then 50.
  - **Free plan:** the same chain, using the free-plan default.
  - **Trial:** the trial's own seats (`ProductTrial.seats`, copied at start), then the
    version's `trial_seats`, then the trial configuration's `seat_limit` (only when
    the plan names none), then the product's trial default, then 50. A plan's own
    `trial_days` (> 0) overrides the product's trial length.
- **One place resolves.** The catalog's plan-version DTO
  (`selectors._to_plan_version_dto`) resolves seats, so every reader gets the
  resolved number: checkout, provisioning, trials, the Store and partner screens.
  Raw-row readers spread `seat_policy.seat_terms(version, product)`.
- **Exceptions that stay explicit.** A plan priced per user (seats are per unit
  bought; an empty value means 1 per unit) and an add-on (adds only what it names;
  an empty value means 0).
- **Included seats are never priced.** Nothing in the policy touches a price,
  invoice or payment.

### 2. Never silently less

`seat_policy.effective_line_seats` gives a subscription line
`max(its snapshot, what its plan resolves to now)`:

- A higher default reaches existing customers at the next reconcile. The Product
  Publisher triggers that on commit through `subscriptions.hooks.notify_catalog_change`,
  and the hourly `reconcile_all` is the backstop.
- A lower default reaches only new purchases.
- Purchased additional seats (add-on lines, `SeatGrant.seat_kind = "additional"`)
  are untouched.

### 3. Optional assignment: claim on first use

When a pool's policy is `optional`, a member who holds `platform.product.use` takes a
free seat the first time they open the product, either through the launcher
(`launch` calls `claim_seat`) or through SSO (`require_seat` calls `claim_member_seat`).

- The seat comes from `assign_seat`, under the same row locks and the same partial
  unique constraint. Concurrent claims can never exceed capacity, and several
  sessions or devices hold one seat.
- `platform.product.use` is a new permission, granted to owner, admin,
  billing_manager and member, and not to readonly or collaborator
  (`authz.0012`).
- Under `required`, only an administrator assigns. A pool is `required` if any
  live grant says so, so the stricter policy wins.
- An administrator's **Remove access** sticks. `SeatAccessBlock` stops the member
  re-claiming until someone assigns them again; assigning clears the block.
- Nobody is auto-granted. Members are seated one at a time, at their own first
  use, and only while seats are free.

### 4. The organization's access screen

`GET orgs/<slug>/apps/<code>/seats` now returns:

- the seat breakdown: `seats_included`, `seats_additional`, `seats_total`,
  `seats_assigned`, `seats_available` and `seats_over_limit`;
- `assignment`;
- `members_total`, plus `q`, `filter` (all, assigned, unassigned, removed) and
  offset paging.

`POST .../seats/bulk` takes `{action: assign|release, membership_ids: [...]}`.
Assigning is all or none (`entitlements.services.seats.assign_seats`), at most
500 members per call. A bad selection gets 400 `seat_selection_invalid`, and too
few free seats get 402 `seat_limit_reached` (the status single assignment has always used).

### 5. Super Admin screens

- **Product Publisher.** A new section, "3 Seats & access", is always visible and
  never under Advanced. It holds the three default seat counts, Manual seat
  assignment (Optional or Required) and the default trial length.
- **Plan cards.** Each card reads, in order: name, price and billing, Included
  seats (a "Product default" or "Set on this plan" badge, with a one-click switch
  between them), Seat assignment, Free trial (on/off, duration, seats), features,
  and a one-line summary.
- **Trial eligibility.** It is set per card; the product's trial is on while any
  card offers one.
- **Plans builder.** An empty Included seats field means the product default.
  Seat assignment and free trial seats fields were added.

### 6. Product integrations

Nothing changes in the product repositories. Seats are enforced centrally, before
a token is minted (`require_seat`). Products still receive the same claims, and the
connector contract and SSO flows are unchanged. A product never needs to know the
seat policy. Back-channel logout is still owed when access is removed.

## Data migration

| Migration | What it does |
| --- | --- |
| `catalog.0021_seat_policy` | Product seat defaults and the version columns (`db_default`, so an old release still inserts) |
| `catalog.0022_correct_one_seat_plans` | Through `catalog/seat_backfill.py`: points standard one-seat versions at the product default (sets `seats_source` only; the stored number is kept for the reverse) |
| `subscriptions.0009_line_included_seats` | The line snapshot column |
| `subscriptions.0010_snapshot_line_seats` | Per organization (FORCE RLS): snapshots `max(stored, resolved)` on open lines, and raises active one-seat trials (plan 1, no seat limit) to the product's trial default |
| `entitlements.0003` | `SeatGrant.seat_kind` and `assignment`, and `SeatAccessBlock` |
| `authz.0012_product_use_permission` | Grants the new permission to the four roles |
| `tenancy.0020_seat_policy_isolation` | RLS and a tenant foreign key on `SeatAccessBlock`; extends the published-version immutability to the new version columns and the line freeze to `included_seats` (the reverse restores the previous trigger functions exactly) |

`catalog.0022` keeps a version's one seat in these cases:

- a seat limit;
- a per-seat price;
- an add-on;
- a name, code or description that says it is for one person (solo, single user,
  individual, personal, 1 user, one seat);
- a version that already follows the product.

These are listed for the owner to review.

Invoices, orders, payments and prices are never touched. Custom configurations,
assignments, purchased seats and higher entitlements are preserved, because the
correction only ever raises.

**Dry run.** `manage.py seat_policy_report [--json]` runs the same classification
inside a READ ONLY transaction that is rolled back. Before the migration it shows
what will change; after it, what did.

## Changing a default later

A higher default reaches every holder at the next reconcile. A lower one applies
to new purchases only, and existing lines keep their snapshot. Lowering an existing
customer's seats is a commercial decision: do it per customer (support grant or plan
change), never by changing a product default. To change the universal default for a
deployment, set `W360_DEFAULT_PRODUCT_SEATS`. It is used only where a product has
no value of its own.

## Consequences

- One more permission and one more table (`SeatAccessBlock`). The seat screens show
  the breakdown.
- Behaviour change: a plan's own `trial_days` now overrides the product's trial
  length (before, the product's always won).
- Behaviour change: trial seats no longer cap at the plan's included seats.
- Known edge: a line written by the old release during a rolling deploy (between
  `subscriptions.0010` and the switch) has no snapshot. It follows its plan, which
  is correct, until a product default is later lowered below it.
