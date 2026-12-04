# QA round 1: deployment and rollback plan

**Status: deployed** on 2026-12-04 at 14:14 UTC as release `20261204T141324Z-5416c3c`, on the owner's explicit instruction ("test pass hote hi … deploy"), after CI passed in full (6,414 passed, 0 failed). See [the release record](#release-record-2026-12-04) below.

## What a release contains

- Backend:
  - code;
  - one data-only migration (`catalog.0020`);
  - one new read-only management command (`report_trial_named_plans`).
- Frontend:
  - code;
  - no new environment variable.
- No new service, queue, bucket or paid AWS resource.
- API changes are additive: older frontends and the product apps keep working (see [API_CONTRACTS.md](API_CONTRACTS.md)).

## Release steps (the same path as every release since 2026-11-30)

Production is the shared Mumbai host, reached through SSM, with images in ECR and the `WE360-Deploy-workeasy` document. The owner signs in to AWS in the browser.

1. **Gates.** CI on the pull request must pass: Tests, lint, type check, secret scan, `npm audit`, CodeQL.
2. **Backup.** Take a database backup and note its timestamp. This is the rollback point for data.
3. **Build** the backend and frontend images from the merged commit and push them to ECR.
4. **Migrate:** `manage.py migrate` (applies `catalog.0020` only).
5. **Switch** to the new images and run the health checks.
6. **Smoke test** on production, read-only:
   - the Store sorts by "Price per month";
   - the AI tile shows "AI tokens left · … credits";
   - the dashboard has no duplicate `/notifications`;
   - a 404 tab reads "Page not found · WorkEasy360";
   - the Super Admin product page shows plan warnings where they apply.
7. **Owner follow-ups** (data, not code):
   - run `manage.py report_trial_named_plans` (read-only) and decide BUG-001;
   - correct the Projects Yearly plan (BUG-002) in Super Admin.

## Rollback

| Situation | Action |
|---|---|
| Frontend problem | Switch the frontend back to the previous image. The API is backward compatible, so the old frontend works with the new backend. |
| Backend problem | Switch the backend back to the previous image. `catalog.0020` does not need reversing: it only corrected highlight text, which the old code reads the same way. |
| Data problem from `catalog.0020` | Restore the product's `highlights` from the backup (it touches at most the few products named in 0019's file). |

## Release record (2026-12-04)

| Item | Value |
|---|---|
| Release | `20261204T141324Z-5416c3c` (previous `20261204T064818Z-ab62b76`) |
| What it adds to the live release | `6059dea` (integration kit CI fix), `0ed15d8` (QA round 1), `55b92a0` (seed script, not in the images), `5416c3c` (a test, not in the images). Every commit of the previous live release is included. |
| Images | Built from `55b92a0` with LF line endings, then reduced to a delta layer on the live images. The backend delta is 17 files, the same 17 as `git diff c9c4760 55b92a0`. The frontend delta is 741 files changed and 138 removed. Each delta image's `/app` was checked file by file against the full image. `5416c3c` changes only a test, and tests are not in the images. |
| Backup | `s3://we360-prod-backups-993191529937/predeploy/workeasy/20261204T141332Z` |
| Migration | `catalog.0020` applied |
| Checks | API healthy; 0 errors in api/web/worker logs; no unapplied migration; `verify-deployment --public` 0 failures; Store per-month order and labels; WorkEasy Projects card shows project features |
| Not checked on production | Pages that need a signed-in account: the AI tile, the dashboard's request count, the 404 title (signed-out visitors are sent to sign-in first) and Super Admin warnings. No production credentials were used; the local browser check covers them. |
| Rollback | `WE360-Rollback-workeasy` to `20261204T064818Z-ab62b76`; `catalog.0020` needs no reversal |

Seen while checking, not changed by this release: a Store product URL that does not exist (`store.workeasy360.com/store/product/<anything>`) answers 200 with a title made from the URL, instead of a not-found page.

## Not part of this release

- The sign-in redesign (`feat/sign-in-design`, b2bde2e) is a separate branch with its own decision.
- Product apps (CRM, Books, HRMS, Learn) are untouched; their titles and initials (BUG-008/009) are in their own repositories.
