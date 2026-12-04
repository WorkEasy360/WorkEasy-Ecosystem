# QA round 1: deployment and rollback plan

**Status: not deployed.** The brief says "Do not deploy to production without explicit authorization". This branch (`fix/qa-round1`) is committed and pushed for review only.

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

## Not part of this release

- The sign-in redesign (`feat/sign-in-design`, b2bde2e) is a separate branch with its own decision.
- Product apps (CRM, Books, HRMS, Learn) are untouched; their titles and initials (BUG-008/009) are in their own repositories.
