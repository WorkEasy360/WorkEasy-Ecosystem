# Product publishing and automatic WorkEasy360 sign-in: status

Written for: the owner and the engineers who deploy WorkEasy360.

Brief: 2026-12-03, "Fix Product Publishing Issue & Automate WorkEasy360 SSO Integration". Branch
`feat/sso-onboarding`, on top of release `20261203T152759Z-7866b20`. Decision record: ADR-081. Product guide:
[connect-a-product.md](connect-a-product.md).

## Root cause (production, read 2026-12-03 15:3x UTC)

| Product | Code | Application URL | Integration | Automatic setup |
|---|---|---|---|---|
| Website Builder | `website_builder` | https://sites.workeasy360.com/ | draft (client `5dR_mMck…`) | `pending_configuration`, 2 checks |

Both checks stopped at the same point: `https://sites.workeasy360.com/.well-known/workeasy360-sso answered HTTP
404`. The Website Builder app (repository `WorkEasy360/ai-website-builder`, Next.js 16, live release
`20261128T061457Z-f7299295f680`) has its own email/password accounts and no WorkEasy360 sign-in. It cannot pass
verification, so the publish gate refused it, correctly.

The rest of the system worked as designed:

- the draft client was registered once at Add Product;
- the worker serves the `heavy` queue with Beat, and the checks retried on schedule;
- every other live product's integration is `active`: easy_crm, easybook, easy_project, easy_helpdesk, lms, hrms
  and booking. None was wrongly marked disconnected.

What made the failure hard to act on and to fix (ADR-081):

1. The refusal repeated the rule and not this product's reason.
2. The Integration tab had two status vocabularies. One was computed in the browser, and neither said
   "publishable".
3. Only Django products had a way to serve the compatibility document. The kit gave Node, Spring and other stacks
   nothing.
4. The Django kit pinned connector 0.3.1, which cannot pass verification (0.4.0 is required). Its steps still
   said publishing "requires a completed sign-in", a rule dropped on 2 Dec.

## Changes (platform)

Backend:

- `platform/ecosystem/sign_in_setup.py`: `connection()` returns the five statuses, with problems carrying `detail`
  and `fix`. `connection_summary()` gives the one-sentence reason.
- `commercial/catalog/domain.py`, `selectors.py`: `publish_checklist(sign_in_detail=…)`. The checklist item and
  the publish refusal now carry this product's status, its first problem and how to resolve it. The gate
  (`sign_in_ready_codes`) is unchanged.
- `commercial/controlplane/sso_setup.py`: `setup_json` adds `connection`, `product_url`, `auth_server`,
  `callback_urls`, `connector_status` and `last_verified_at`. The "document missing" advice now covers every
  stack.
- `commercial/controlplane/integration_kit.py` and the new `integration_kit_compat.py`: compatibility-document
  files for Node (module, Next.js route and rewrite, Express handler) and Spring, plus `COMPATIBILITY.md` for
  other stacks. Django gets `*well_known()`, with the pin moved to 0.4.0 (e6a0381). Drafts no longer list a key
  as missing, the next steps were corrected, and a key-id placeholder was added.

Frontend:

- `productmanager/SignInSetupCard.tsx`: the "WorkEasy360 Sign-in" card. It shows the status, Product URL,
  Product code, Client ID, Callback URL, Authentication server, Connector status, Integration status, Last
  verified, the compatibility document and the verification results. Its actions are Connect / Run verification
  / Retry connection, Reconfigure integration and View integration errors. The first problem is shown with how
  to resolve it.
- `productmanager/IntegrationTab.tsx`: the card comes first, and the summary shows the server's `sign_in_ready`.
- `lib/api/controlPlane.ts`: the additive types.

No migration. The API change is additive; the frontend falls back for an older server.

## Changes (AI Website Builder, repository `WorkEasy360/ai-website-builder`)

Branch `feat/workeasy360-sso`, commit `e039ebb` (on `f729929`, the live release):

- **Sign in with WorkEasy360:** `/api/auth/workeasy360/{start,callback,backchannel-logout}`, using OIDC code +
  PKCE S256 with `private_key_jwt`. The callback checks the nonce, `product_code`, `organization_id` and
  `email_verified`. There is one builder account per (issuer, subject, organization), with no password.
- **Entitlement re-check:** sessions re-ask the entitlement endpoint at most every 15 minutes, passing the
  person's `sub`. A deny ends the session; an outage does not.
- **Compatibility document:** `GET /.well-known/workeasy360-sso` (rewrite to a route), served by the kit's Node
  module.
- **Password accounts** are unchanged. `WORKEASY360_SSO_ONLY=true` hides them.
- **SQLite migration 2:** `users.contact_email`; SSO columns on `sessions`; the `sso_identities`, `sso_flows`
  and `sso_logout_tokens` tables. Additive only.
- **Docs and test:** README "Sign in with WorkEasy360"; manifest secret names; `scripts/workeasy360-sso-e2e.mjs`.

## Verification (2026-12-03)

Platform, branch `feat/sso-onboarding` at `b5487bd`. This is `ff66067` rebased onto `6044d94`, the compact Store
menu, which went live at 16:03 UTC while this work was in progress:

- **Backend tests:** 906 run on the affected areas: product_manager, product_publisher, phase11, accounts_v3,
  auto_trial, extension, phase9 and the 10f architecture test.
  - 901 passed at first.
  - 1 failure: test_10f's migration list lacked 7866b20's `catalog.0019`. The list is now fixed and the test
    passes.
  - 4 errors: concurrency tests that cannot run on the isolated test database. They pass when run one at a
    time on the normal one.
  - The full suite (~5,150) was not run locally; it runs in CI once the branch is pushed.
- **New tests:** `tests/product_manager/test_sign_in_connection.py`, 11 tests, all pass. They cover:
  - not connected, verification in progress, and the 404 refusal with its reason and fix;
  - failed → retry → connected → publish → both Stores → unpublish;
  - no duplicate clients;
  - active, draft and suspended integrations registered by hand;
  - no secrets in the answer;
  - the kit files and the proof constants.
- **Frontend:** vitest for Store and Product Manager, 183/183 after the rebase. This includes
  `sign-in-setup.test.tsx` (13).
- **Kit:** the Node module the Integration kit generates, run by Node with RSA and EC P-256 keys. It is judged by
  the platform's own `evaluate_document`, and every check passes.

AI Website Builder:

- **Type check:** clean. ESLint has no problems in the changed files; 51 pre-existing problems elsewhere are
  untouched. `next build` passes.
- **End-to-end:** `scripts/workeasy360-sso-e2e.mjs` against a stand-in WorkEasy360, 27/27 on a fresh database.
  - The stand-in checks the client assertion against the key the app's own document publishes, PKCE and the
    redirect URI.
  - Covered: Open → signed in; reuse of the account; a separate account per organization; single-use callback;
    another browser refused; `product_not_entitled` shown on the login page; wrong product refused; expired
    subscription → signed out; back-channel logout, including a replayed and a forged token; password sign-up
    unchanged; a WorkEasy360 account cannot use a password.
- **Production image `e039ebb9d43a`** (`sha256:6a230fc5…`), tested under the platform limits (cap_drop ALL,
  384 MB, uid 1000):
  - healthy; `/login` 200; sign-up allowlist 403/200;
  - the document is served with `no-store`, and the platform's `evaluate_document` passes it for issuer
    `https://auth.workeasy360.com` and `https://sites.workeasy360.com/`;
  - 63 MB memory.
- **Reaching the issuer:** the live sites container reaches `https://auth.workeasy360.com` (discovery 200, same
  issuer).

## Deployment

Platform release `20261203T162241Z-b5487bd`:

- Deployed at 16:23 UTC with `WE360-Deploy-workeasy`. There are no migrations.
- The pre-deploy backup is `s3://we360-prod-backups-993191529937/predeploy/workeasy/20261203T162249Z`.
- Images, built from an LF-only `git archive` (the system git config has `autocrlf=true`), are delta images over
  the live ones, each verified identical to its full image:
  - backend `2026.12.03-b5487bd@sha256:d28fc675…`;
  - frontend `2026.12.03-b5487bd@sha256:9c71f264…`.
- **Rollback:** `WE360-Rollback-workeasy` to `20261203T160351Z-6044d94`. There is no schema change.

Checked in production after the deploy:

- api healthy;
- the setup answer carries `connection`, `product_url`, `auth_server`, `callback_urls`, `connector_status` and
  `last_verified_at`, and no secrets;
- easy_crm, easybook, easy_project, easy_helpdesk, lms, hrms and booking all read **Connected**;
- `website_builder` reads **Configuration Required**, and the publish checklist names the 404 and how to resolve
  it.

Follow-up release `20261203T174151Z-c9c4760` (17:42 UTC):

- **Why:** the owner's screenshot showed the publish refusal repeating its advice three times.
- **What changed:** the refusal now gives the status, the fact and the fix once each, and names the Integration
  tab.
- **Image:** backend delta of three files, `sha256:3aae00af…`; frontend unchanged.
- **Backup:** `.../predeploy/workeasy/20261203T174156Z`.
- **Tests:** product_manager, product_publisher and 10f, 251 passed.
- **Rollback:** `20261203T162241Z-b5487bd`.
- **Production now says:** "Status: Configuration Required.
  https://sites.workeasy360.com/.well-known/workeasy360-sso answered HTTP 404. To resolve: Add the compatibility
  document to the product (…), deploy it, then choose Run verification."

AI Website Builder, ready but **not yet live**:

- Image `workeasy360/sites/web:e039ebb9d43a` is in ECR.
- Storing its signing key and settings in SSM `/we360/prod/sites/{files,app}/` needs the owner's hand.
  `~/w360-release-sites-sso/go-live-sites.sh` does that and then deploys with `WE360-Deploy-sites`.
- Then, in Super Admin > Products > AI Website Builder > Integration:
  1. **Run verification.** The status should read Connected.
  2. **Publish.**

## Limitations

- **Plan inside the builder:** WorkEasy360's entitlement answer says whether an organization holds a product, not
  which plan. Builder accounts created through WorkEasy360 start on `WORKEASY360_PLAN` (default `free`). Mapping
  WorkEasy360 plans to builder plans needs a contract addition and is an owner decision.
- **Placeholder callback before verification:** until a product's first successful verification, the Integration
  tab shows the kit's suggested callback URL, marked as a placeholder. The real one comes from the document.
- **Website Builder password accounts:** they are not linked to WorkEasy360 accounts. A person who has both has
  two builder accounts.
