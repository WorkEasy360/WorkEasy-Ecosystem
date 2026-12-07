# Universal product seat management: status (ADR-084)

Brief: "WorkEasy360 - Universal Product Seat Management, Configurable Plans &
Professional Pricing UI" (2026-12-07).

| | |
| --- | --- |
| Branch | `feat/universal-seats`, worktree `~/w360wt/seats`, based on `dcf09f3` |
| State | Implemented and verified locally. **Not committed, not pushed, not deployed.** No production database touched. |
| Decision record | [ADR-084](../architecture/adrs/ADR-084-universal-product-seat-policy.md) |
| Product repositories | No change needed (see "Product compatibility") |

## 1. Root cause

Nobody chose "one seat". It was the default in eight places, and every
per-seat product inherited it:

- `PlanVersion.included_seats` had `default=1`.
- `draft_plan_version(included_seats=1)`.
- The Product Publisher's `_plan_input` and `_plan_rows` used `... or 1`.
- `plan_versions_view` used `_int(..., 1) or 1`.
- Duplicating a plan copied the 1.
- The publisher's plan card defaulted to `seats = "1"` and hid the field
  under "Advanced plan settings".
- The Plans builder defaulted to `includedSeats: "1"`.
- A trial took `min(plan seats, trial limit)`, so it was 1 as well.

From there:

1. Provisioning turned that 1 into a `SeatGrant` with capacity 1.
2. Fulfilment seated the buyer (ADR-073).
3. The pool was full. Every other member was refused by the launcher
   (`NO_SEAT`, "Ask an admin") and by single sign-on (`product_no_seat`).

Reproduced locally with the base release (screenshots below): a plan drafted
without a seat number, an organization's 14-day trial, "Seats in use 1 of 1,
All seats assigned", and the member sees "No seat - Ask an admin".

## 2. Architecture

**Before.**

- Seats were a number stored on each plan version, defaulted at five entry
  points to 1.
- The trial seats were the plan's seats.
- A pool's seats were assigned only by an administrator, one at a time.
- There was no product-level setting.

**After.**

- **One resolver** (`commercial/catalog/seat_policy.py`).
  - Every product carries default included, trial and free-plan seats (50 each,
    `W360_DEFAULT_PRODUCT_SEATS`) and a seat-assignment policy (optional by
    default).
  - A plan version records whether its seats are its own
    (`seats_source = plan`) or follow the product (`product` / `product_free`).
  - A plan version may set its own trial seats and assignment policy.
- **Resolution chains.**
  - Paid: line snapshot → plan → product default → 50.
  - Free: the same, with the free-plan default.
  - Trial: trial → plan trial seats → trial `seat_limit` → product trial
    default → 50.
  - The catalog's plan-version DTO resolves seats, so checkout, provisioning,
    trials, the Store and partner screens all read one number.
- **Never silently less.** A subscription line keeps the seats it was sold
  with: `max(snapshot, plan now)`.
  - Raising a default reaches existing customers at the next reconcile, which
    the publisher triggers on save.
  - Lowering a default reaches new purchases only.
  - Purchased additional seats are a separate `seat_kind = additional`, never
    touched.
- **Optional assignment.**
  - A member with the new `platform.product.use` permission (owner, admin,
    billing manager, member; not read-only or collaborator) takes a free seat
    the first time they open the product.
  - That works through the launcher and through SSO, using the same locked
    `assign_seat`.
  - Several sessions or devices hold one seat.
  - Capacity can never be exceeded.
  - Nobody is auto-granted.
  - An admin's "Remove access" sticks (`SeatAccessBlock`) until they assign
    again.
  - Under `required`, only an admin assigns.
- **Access screen.**
  - Included / Additional / Total / Assigned / Available.
  - Policy badge.
  - Search, filters (all, assigned, not assigned, access removed) and paging.
  - Per-row and bulk assign/remove; bulk assign is all-or-nothing.
  - A clear "all seats in use" message.

## 3. Changes

**Backend, new**

- `commercial/catalog/seat_policy.py`: the resolver and validation.
- `commercial/catalog/seat_backfill.py`: classification for the migration and
  the report.
- `platform/entitlements/seat_terms.py`.
- Management command `seat_policy_report` (dry run, `--json`).

**Backend, changed**

- Catalog models, selectors and services.
- Product Publisher.
- Store admin (duplicate plan).
- Subscriptions: models, selectors, services, trials, marketplace and hooks
  (new `notify_catalog_change`).
- Provisioning: services, activation and apps.
- `entitlements/models.py` and `services/seats.py`.
- Launcher: access, selectors and services.
- `ecosystem/authorization.py` (the SSO claim).
- authz permissions and services.
- Organization selectors.
- `contracts/errors.py`.
- `commercial_views.py`, `launcher_views.py` and `urls.py`.

**Frontend**

- Product Publisher:
  - new section "3 Seats & access";
  - plan card order: name, price, Included seats with inherited/overridden
    badge, Seat assignment, Free trial (on/off, days, seats), features,
    summary;
  - nothing seat-related under Advanced.
- Plans builder.
- `SeatTable` (rewritten) and `MyAppsScreen`.
- Checkout trial terms.
- API types and clients.

**Migrations** (all reversible; see ADR-084 for each)

| Migration | What it does |
| --- | --- |
| `catalog.0021_seat_policy` | Product defaults and version columns (`db_default`, so the old release can still insert) |
| `catalog.0022_correct_one_seat_plans` | Standard one-seat versions follow the product default. It keeps 1 for seat limits, per-seat prices, add-ons and plans named for one person, and stores nothing new, so the reverse is exact. |
| `subscriptions.0009_line_included_seats` | Line snapshot column |
| `subscriptions.0010_snapshot_line_seats` | Per organization (FORCE RLS): snapshots `max(stored, resolved)` on open lines and raises active one-seat trials |
| `entitlements.0003_seat_pool_policy_and_access_blocks` | `seat_kind`, `assignment`, `SeatAccessBlock` |
| `authz.0012_product_use_permission` | `platform.product.use` for the four roles |
| `tenancy.0020_seat_policy_isolation` | RLS + tenant FK on the new table. Extends the published-version immutability and the line freeze to the new columns. |

**API**

- `GET /orgs/<slug>/apps/<code>/seats` returns:
  - new fields `seats_included`, `seats_additional`, `seats_available`,
    `seats_over_limit`, `assignment` and `members_total`;
  - new query `q`, `filter`, `offset` and `limit`;
  - per member: `name`, `is_owner`, `access` and `over_limit`.
- **New:** `POST /orgs/<slug>/apps/<code>/seats/bulk`
  `{action: assign|release, membership_ids: [...]}`, at most 500.
  - It returns 400 `seat_selection_invalid`.
  - It returns 402 `seat_limit_reached`, the same as a single assignment.
- Product create/update (admin catalog and publisher) accepts
  `default_included_seats`, `default_trial_seats`, `default_free_plan_seats`
  and `seat_assignment`.
- The publisher bootstrap returns `seat_defaults`.
- `POST plan-versions` and the publisher plans accept:
  - `included_seats: null` (follow the product);
  - `trial_seats`;
  - `seat_assignment`;
  - and, on the publisher, `trial_enabled` and `trial_days`.
- Plan rows return `seats_source`, `seat_origin`, `trial_seats` and
  `seat_assignment`.
- The public plan returns `trial_seats` and `trial_seat_origin`.
- No field was removed or renamed.

## 4. Screenshots

The same scratch database is used for both sets: built by the base release,
then upgraded by this branch. Full set in `docs/seats/screens/`.

| Before | After |
| --- | --- |
| ![](screens/before-org-products-1440.png) | ![](screens/after-org-products-bulk-done.png) |
| ![](screens/before-admin-publisher-plan-advanced.png) | ![](screens/after-admin-publisher-seats.png) |
| ![](screens/before-member-apps.png) | ![](screens/after-admin-publisher-plan-seats.png) |

**Before:**

- The owner sees "Seats in use 1 of 1, All seats assigned".
- The member sees "you haven't been assigned a seat. Ask an administrator."
- The plan's "Included seats 1" is hidden under Advanced plan settings.

**After:**

- **Owner's access screen.** Included 50, Additional 0, Total 50, Assigned 1,
  Available 49. Bulk-assigning Ravi and Meera gives Assigned 3, Available 47.
- **Member.** "Sign in to Easy CRM".
- **Plan summary.** "₹999/month · 50 included seats (product default) · Free
  trial 14 days, 50 trial seats · Manual seat assignment optional".

## 5. Migration rehearsals

**1. A copy of the local dev database** (`pg_dump` to `w360seats_rehearsal`;
the dev database itself was not touched):

- The report showed `learn_starter` 1 → 50 (inherit).
- Every pending migration applied.
- All 6 products are now 50/50/50/optional.
- The copy had no paid lines, and nothing else needed raising.

**2. Upgrade with a real one-seat trial**
(`scripts/seat_policy_check/prepare.py`, `UPGRADE PASS`):

- The dry run predicted `easy_crm_team 1 -> 50 inherit` and the trial 1 → 50.
- The migration did exactly that; the reconcile raised the pool grant 1 → 50.
- The owner kept their seat.
- No invoice, order or payment row was written.
- The report afterwards showed nothing left to change, so it is idempotent.

## 6. Tests

**Backend** (isolated test database). These tests cover every critical path
in the brief:

- `tests/seat_policy/`, 42 tests:
  - resolver and validation;
  - product defaults; inherit vs override; audit;
  - immutability trigger;
  - never-less on raise and lower;
  - free plan;
  - claim on first use; one seat across 3 sign-ins;
  - **the 51st member refused**;
  - remove access sticks; required assignment; read-only refused;
  - SSO claim;
  - access screen breakdown, filters and search;
  - bulk all-or-nothing; bad bodies; plain member 403;
  - trial seats from product, limit and plan;
  - **trial → paid conversion keeps every seat**;
  - **concurrency**: 6 members racing for 2 seats; 4 devices = 1 seat; two
    bulk assigns racing, exactly one wins;
  - backfill classification, idempotency, revert, and the dry-run report.
- Plus the affected existing suites: auto-trial, phase 11 trials, launcher
  query budget, product publisher, seat licensing, launcher, migration overlap
  safety and the architecture pins.
- Result: **205 passed** (201, plus the 4 corrected and re-run).
- The earlier wider run (935 tests) surfaced 10 failures, all of them tests
  that pinned the old one-seat behaviour, and those were updated. The 4 later
  failures were in my own new tests: wrong helper, 402 vs 409, free orders
  fulfilled at placement, and the ADR-080 schedule acceptance.
- **Full backend suite** (bare `pytest` from the repository root, isolated
  database, 2026-12-07): **6,453 passed, 11 failed** of 6,464, in 1 h 59 min.
  - 7 failures were caused by this change. All are fixed, and the
    fixed tests pass:
    - `partner_center` architecture pin: the newest authz migration is now
      `0012_product_use_permission`;
    - Task 35 FK inventory: `entitlements_seat_access_block.membership_id`
      is classified *application-validated*. Single removal blocks only a
      confirmed active member; bulk validates the whole batch first;
    - nested-JSON rule: the new bulk view now parses with
      `contracts.values.json_input.loads`, as every other view does;
    - phase 11 card: a trial now shows 50 seats, not the plan's 2;
    - phase 11 four products (×4): a plain member now opens the product
      (optional assignment) and holds a seat. After the owner removes their
      access, they get `409 no_seat` and do not take the seat back.
  - 2 concurrency tests (phase 6 delivery replay, phase 8 version race)
    failed under load, with a deadlock and a 6-of-7 count. Both pass when
    rerun alone. They don't touch seats.
  - 1 environmental failure: `test_s3_store` factory test. The local
    `~/.aws/config` uses a `login_session` profile that botocore can only
    read with `botocore[crt]` installed. Not related to this branch, which
    changes nothing in file storage.
  - Rerun of all 11 plus their modules: 87 passed, with only the S3 one
    failing. `tests/seat_policy` rerun: 42 passed.

**Frontend.** vitest on the affected areas: console, Product Manager and
publisher, store console, launcher and store. **394 passed** in 20 files.
The **full vitest suite: 2,155 passed in 118 files**. tsc reports only the
known `LayoutProps`/PNG errors, and eslint is clean.

**Browser** (production build plus real backend). These are the before/after
journeys above: Super Admin publisher, owner access screen at 1440 and 390,
bulk assign, and the member's apps.

**Static.** ruff check and format clean; import-linter 18 kept, 0 broken;
`manage.py check` clean.

## 7. Security

- Seat writes are row-locked (`select_for_update` on the grant). The partial
  unique constraint means one live assignment per member per grant. The
  concurrency tests prove capacity holds.
- Claiming requires `platform.product.use`, read through authz.
  Assigning/removing requires `platform.seat.assign` (unchanged). A plain
  member gets 403 on the bulk endpoint.
- `SeatAccessBlock` is tenant-scoped with FORCE RLS and a tenant foreign key.
- Every claim, assign, remove and policy change is audited
  (`launcher.seat.claimed`, `commercial.product.seat_policy_changed`, ...).
- Published plan versions stay immutable, including the new columns. Line
  seats are frozen after write (trigger).
- SSO: seats are still enforced before a token is minted, and the claim is the
  same locked path. No token, claim or connector change.

## 8. Product compatibility

There is no hardcoded product list. Every product in the catalog, including
one created tomorrow in the publisher, gets the defaults through the resolver.

- **Easy CRM, EasyBook, Help Desk, Easy Project, HRMS, LMS, Website Builder
  and the rest** need no change in their repositories. They receive the same
  OIDC claims, and seat enforcement happens in WorkEasy360 before sign-in.
- **Owed, not new:** back-channel logout when access is removed. A product
  session that already exists lives until it expires. This was already true
  before this change, and is recorded in ADR-084.

## 9. Blockers and open items

- None blocking a PR.
- **Owner decisions:**
  - Review the plans the migration *keeps* at one seat (named for one person,
    per-seat priced, add-ons, seat-limited). `seat_policy_report` lists them.
  - Behaviour changes to accept:
    - a plan's own trial days override the product's;
    - trial seats are no longer capped by the plan's included seats.
    - a plain member opens a product with optional assignment and takes a
      seat without waiting for an administrator, which the brief asks for.
      An administrator's "Remove access" stays in force.

## 10. Deploy and rollback

**DEPLOYED 2026-12-07 16:41 UTC** as release `20261207T164058Z-9072b30`. The
owner approved it ("commit and push and deploy"); the previous release was
`20261204T153627Z-010a892`.

1. **Live state checked first:** 010a892, backend `80971f6b`, frontend
   `334ed3be`.
2. **Images:** both are deltas built on the live images and verified file for
   file against full builds.
   - Backend `be1fa333`: 39 files.
   - Frontend `887f555e`: 488 files changed and 24 removed.
3. **Dry run on production** (read-only, before migrating):
   - 17 one-seat plan versions: 16 now follow the product default (1 -> 50);
     1 is kept (`demo / c-r-m`, a draft with a deliberate seat limit);
   - 12 open subscription lines got their seats recorded, 3 of them raised
     from 1 to 50 (two organizations' free HRMS plans and one LMS trial
     plan);
   - 0 trials affected.
4. **`WE360-Deploy-workeasy`:** took the backup
   `s3://we360-prod-backups-993191529937/predeploy/workeasy/20261207T164106Z`,
   applied all 7 migrations, passed its health checks, and finished SUCCESS
   in 40 s.
5. **`reconcile_all`:** visited 10, drifted 2, failed 0.
6. **Report again:** nothing left to change.
7. **Checks:** 0 errors in api, web and worker. `verify-deployment
   --public` gave 0 failures. The sign-in pages and the Store return 200.

Release files are in `~/w360-release-seats/` on the deploying machine.

**Rollback:** first migrate back (tenancy 0019, authz 0011, entitlements 0002,
subscriptions 0008, catalog 0020), then run `WE360-Rollback-workeasy` to
`20261204T153627Z-010a892`. If data was damaged, restore the backup above.

### Procedure as designed


1. Merge the PR once CI is green. Build the release as usual.
2. **Before migrating production:**
   `manage.py seat_policy_report` (read-only, rolled back). Save its output
   and review the "keep" rows.
3. Deploy. Migrations run in dependency order: catalog 0021 → 0022,
   subscriptions 0009 → 0010, entitlements 0003, authz 0012, tenancy 0020.
4. Run one reconcile so pool grants follow the raised terms:
   `manage.py shell -c "from workeasy360.commercial.provisioning.tasks import reconcile_all; print(reconcile_all())"`.
   The hourly beat would do it too.
5. Run `seat_policy_report` again: it should show nothing left to change.

**Rollback.** Redeploy the previous image, then reverse the migrations, newest
first:

```
migrate tenancy 0019
migrate authz 0011
migrate entitlements 0002
migrate subscriptions 0008
migrate catalog 0020
```

- `tenancy.0020`'s reverse restores the previous trigger functions exactly.
- `catalog.0022`'s reverse restores `seats_source = plan`, and the stored
  numbers were never changed.
- Raised trial seats and pool grants stay raised. That is deliberate: the
  reverse never takes seats away from a customer. Lower them per customer if
  needed.
- The old image can run against the new schema (`db_default` on every new
  column), so the code can roll back first and the schema later.

## 11. Local leftovers

- **Test database.** `w360seats_test` on the local Postgres is the isolated
  test database. It is the only scratch database left.
- **Removed.** The scratch databases `w360_seats_check` and
  `w360seats_rehearsal`, and the `seats-before` worktree. `seats-before` was
  detached at `dcf09f3`; its `.venv` junction was unlinked first.
