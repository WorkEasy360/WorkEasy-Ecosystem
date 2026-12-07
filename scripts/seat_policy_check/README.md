# Seat policy before/after check (ADR-084)

This check does two jobs:

- It is a **migration rehearsal with a real one-seat trial**.
- It produces the before/after screenshots in `docs/seats/screens/`.

It is not part of CI. It uses scratch data only (`w360_seats_check` on the
local Docker PostgreSQL, 5442) and adds no dependency to the repository:
puppeteer-core lives in a scratch folder and drives the installed Chrome.

```
# 0. the base release in its own worktree (with a .venv and a real node_modules)
git worktree add --detach ../seats-before <base commit>

# 1. the base release builds the catalog, an org and its one-seat Easy CRM trial
CHECK_PASSWORD=<random> python scripts/seat_policy_check/prepare.py --before ../seats-before
#    -> prints IDS {"slug": ..., "product_id": ...}; the trial has 1 seat

# 2. before screens: the base release's backend on 127.0.0.1:8011 (see
#    ../partner_upgrade_browser_check/README.md, W360_DB_NAME=w360_seats_check), its
#    production build (BACKEND_ORIGIN=http://127.0.0.1:8011) on 127.0.0.1:3999, then
CHECK_PASSWORD=<same> SLUG=<slug> PRODUCT_ID=<id> LABEL=before OUT=<folder> \
  NODE_PATH=<scratch>/pptr/node_modules node scripts/seat_policy_check/shots.js

# 3. stop both; this branch's dry run, migrations, reconcile and checks
CHECK_PASSWORD=<same> python scripts/seat_policy_check/prepare.py --upgrade
#    -> UPGRADE PASS: trial 1 -> 50, pool grant 1 -> 50, the owner keeps the seat,
#       the plan follows the product default, no billing rows written

# 4. after screens: this branch's backend and build on the same ports, LABEL=after
#    (the owner also bulk-assigns two members)

python scripts/seat_policy_check/prepare.py --drop
```
