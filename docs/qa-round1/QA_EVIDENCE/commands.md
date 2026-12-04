# QA round 1: commands and their output

Every command below was run on 2026-12-04 on branch `fix/qa-round1`, on the developer's Windows machine. Outputs are copied from the run logs (the summary lines only; the full logs are large and stay on that machine). Everything up to the CI section ran locally; the last section records the production release and the read-only checks made after it.

## Static gates (re-run after the last code change)

```
$ ruff check backend
All checks passed!

$ ruff format --check backend
1028 files already formatted

$ cd backend && DJANGO_SETTINGS_MODULE=config.settings.test python manage.py makemigrations --check --dry-run
No changes detected

$ cd frontend && npx tsc --noEmit -p .
(no output; exit 0)

$ cd frontend && npx eslint src
  43:61  warning  Do not use `window.location.assign()` to navigate to internal Next.js pages. … @next/next/no-location-assign-relative-destination
✖ 1 problem (0 errors, 1 warning)
```

The warning is in `AccountsCenter.tsx` and predates this round.

```
$ python -m openapi_spec_validator docs/qa-round1/OPENAPI_SPECIFICATION.yaml
docs/qa-round1/OPENAPI_SPECIFICATION.yaml: OK
```

## Frontend production build

```
$ cd frontend && npx next build
✓ Compiled successfully in 4.7s
✓ Generating static pages using 23 workers (2/2) in 296ms
```

This is the last of five builds, made after the last frontend change. It was the build the browser check ran against.

## Frontend tests (vitest, full suite, after the last change)

```
$ cd frontend && npx vitest run --maxWorkers=2
 Test Files  118 passed (118)
      Tests  2150 passed (2150)
   Duration  269.43s
```

## Backend tests (pytest, isolated local test database `w360qa1_test`)

Run A: every affected directory (list in [REGRESSION_TEST_REPORT.md](../REGRESSION_TEST_REPORT.md) §3).

```
FAILED backend/tests/architecture/test_architecture.py::test_no_cross_module_orm_access
FAILED backend/tests/architecture/test_architecture.py::test_unscoped_manager_use_is_allowlisted
2 failed, 1816 passed, 50 errors in 6081.54s (1:41:21)
```

Both failures were fixed (new selectors in the owning modules). The errors are listed in the regression report.

Run B: every failed or errored test from A, plus the directories touched by the fixes, after the backend's last change.

```
405 passed, 46 errors in 532.19s (0:08:52)
```

Run C: tests cited for the earlier QA items.

```
100 passed, 18 errors in 258.76s (0:04:18)
```

Every error in runs B and C is the same connection error, raised by tests that open extra database connections:

```
E           django.db.utils.OperationalError: connection failed: connection to server at "127.0.0.1", port 5442 failed: FATAL:  database "w360qa1_test" does not exist
```

Counts by cause, from the logs:

```
run B: 46 × psycopg.OperationalError / django.db.utils.OperationalError (connection)
run C: 18 × psycopg.OperationalError / django.db.utils.OperationalError (connection)
```

## Browser check (production build, scratch database, local edge)

```
$ node scripts/qa_round1_check/browser_check.js
…
PASS the product Overview's fields start right under its heading - 16px
PASS no console errors
PASS no API 5xx

28 passed, 0 failed, 1 skipped
```

The skip:

```
SKIP BUG-009: Accounts shows the same initials - Accounts identity is off on this stack
```

Full output: [browser/run.log](browser/run.log) and [browser/report.json](browser/report.json).

## CI (full suite) on pull request #26

```
commit 0ed15d8   Secret scanning: failure   (gitleaks: leaks found: 1, generic-api-key, scripts/qa_round1_check/qa_seed.py:88)
commit 55b92a0   Tests: 1 failed, 6413 passed in 4231.79s (1:10:31)
                 FAILED backend/tests/phase10/test_10f_architecture.py::test_phase_10_leaves_the_legacy_catalog_alone
commit 5416c3c   Tests: 6414 passed in 4400.29s (1:13:20)
                 13 of 13 checks: success (incl. Secret scanning, Frontend, CodeQL, Quality gate)
```

Before pushing the secret-scan fix, both scanners were run locally in Linux containers the way CI runs them:

```
gitleaks git (232 commits) and dir: no leaks found
detect-secrets 1.5.0 against .secrets.baseline: No new secrets detected.
```

## Production release (2026-12-04)

```
release   20261204T141324Z-5416c3c   (previous 20261204T064818Z-ab62b76)
images    backend@sha256:80971f6bf05036a00aabb2c37305c4e660fd4f44b44931ebc4e9e696fe31d65c
          frontend@sha256:bc6622e0ac93f1dd079d19c6f01a4aa67810d3d4bafff37b7cfdbd4f0dd36d99
[backup] workeasy: backup complete -> s3://we360-prod-backups-993191529937/predeploy/workeasy/20261204T141332Z (4 files)
  Applying catalog.0020_card_highlights_loose_fix... OK
{"status":"SUCCESS","sha":"5416c3c","release":"20261204T141324Z-5416c3c","seconds":37}
```

Read-only checks afterwards:

```
we-workeasy-api-1 80971f6bf050 Up (healthy); web bc6622e0ac93; worker 80971f6bf050
errors since deploy: api 0, web 0, worker 0
[X] 0020_card_highlights_loose_fix; no unapplied migrations
verify-deployment --public: result: 0 failure(s)

GET https://store.workeasy360.com/api/v1/public/store?sort=price_asc   200, 8 products, per-month order: OK
    ('WorkEasy Booking', 99900, 'quarterly', 33300) ... ('WorkEasy Projects', 999900, 'annual', 83325)
    ('WorkEasy CRM', 299900, 'quarterly', 99967) ...
    labels: ['Price per month: low to high', 'Price per month: high to low']
WorkEasy Projects card highlights: ['Project Management', 'Task Management', 'Milestone Tracking']
```
