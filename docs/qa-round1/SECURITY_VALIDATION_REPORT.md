# QA round 1: security validation report

**Scope:** what this round changed, plus the security suites run against it. No test of any kind was run against production ("Do not perform disruptive security testing against production"). Everything ran on local scratch or test databases.

## This round's changes, from a security angle

| Change | Risk considered | Result |
|---|---|---|
| Dashboard `window` parameter | Unbounded integers reached the queries (the QA team's blocked test TC-035) | Now kept within 1–365; non-numbers fall back to 7. Browser: 100000, 0, −5, `abc` → 200, no server error. |
| Dashboard `subscriptions[]` | Exposing more subscription data | Same permission as before (`commercial.subscription.view`), same organization scope (RLS); no new fields beyond what `/subscriptions` already returns to the same caller. |
| Wallet `remaining_allowance` | Exposing usage | Derived from fields the same response already returned (`included_per_month`, `used_this_month`); same wallet permission. |
| AI spending rule | Allowing AI without paying | The allowance was already spendable by the engine; the fix only stops a 0 credit balance from blocking it. AI is still refused when both the allowance and credits are exhausted (test). |
| Plan warnings | Admin-only data leaking | Only in the Super Admin product endpoint, behind the existing product-manager grant. |
| `report_trial_named_plans` | Cross-tenant read | A server-side command, not an endpoint. It reads one organization at a time inside that organization's database scope (RLS intact), writes nothing, and uses the allowlisted selectors module. Architecture test passed. |
| Client request sharing | One organization's or caller's data reaching another | The key includes the organization header and the full URL and query. No sharing with custom headers, bodies or signals. Each caller gets a deep copy. Nothing is kept after the response (unit tests). |
| Server message casing | — | Text only. |
| Logging | Secrets in logs | No new log lines. Browser evidence checked: no password or token in `run.log` / `report.json`. |

## Suites run (see REGRESSION_TEST_REPORT.md for counts)

| Suite | Covers | Result on this branch |
|---|---|---|
| `backend/tests/security` | Security baseline, throttling and client IP, nested JSON limits, password-hash bulkhead, no secret in logs, commercial and ecosystem security | Passed (log-capture tests in run B) |
| `backend/tests/architecture` | Module boundaries, `.unscoped` allowlist, migration safety | Passed after the two fixes |
| `backend/tests/accounts_center/test_session_revoke.py` | Session revocation across a sign-in | 6/6 passed |
| `backend/tests/isolation` | Row-level security for every tenant table, app role cannot bypass RLS | `test_every_tenant_model.py` passed. **`test_rls_isolation.py` could not connect locally** (it opens extra connections under separate database roles, which my isolated setup lacks); it runs in CI. |
| `backend/tests/phase7` concurrency and client-controlled references | Races on domains and payouts; client-supplied IDs | Could not connect locally (same reason); CI |

## Not done, and why

| Brief item (§10.3) | Status |
|---|---|
| Active cross-organization probing, role escalation, CSRF, rate limits on production | Not done: production security testing needs the owner's written authorisation. Covered on test databases by the suites above. |
| Two synthetic organizations, browser-level | The browser check used two organizations of one owner (the seed's), not a second owner. |
| File upload security | Unchanged this round; covered by the existing ClamAV / upload tests (admin panel), not re-run. |

The production security headers the QA team confirmed (CSP with `frame-ancestors 'none'`, X-Frame-Options, HSTS, nosniff, Referrer-Policy, Permissions-Policy) are not touched by this branch.
