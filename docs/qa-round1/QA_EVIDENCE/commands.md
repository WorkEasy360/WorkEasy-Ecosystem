# QA round 1: commands and their output

Every command below was run on 2026-12-04 on branch `fix/qa-round1`, on the developer's Windows machine. Outputs are copied from the run logs (the summary lines only; the full logs are large and stay on that machine). Nothing here was run against production.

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

## CI (full suite) on the pull request

Pending. It is recorded here once the run completes.
