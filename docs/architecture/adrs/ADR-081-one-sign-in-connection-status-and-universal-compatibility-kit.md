# ADR-081: One sign-in connection status, exact publish refusals, and a compatibility kit for every stack

- Status: Accepted (2026-12-03)
- Builds on: ADR-074 (automatic sign-in setup), the 30 Nov sell gate, the 2 Dec publish rule (da1a071, 2aafd2e)

## Context

Super Admin added "Website Builder" (`website_builder`, `https://sites.workeasy360.com/`) and could not publish
it. The refusal said only "Missing: WorkEasy360 sign-in connected … finish Sign-in setup on the product's
Integration tab".

Production showed the gate was right. Automatic setup had prepared the draft client and checked twice. Each check
stopped at `https://sites.workeasy360.com/.well-known/workeasy360-sso answered HTTP 404`: the app (repository
`WorkEasy360/ai-website-builder`, Next.js 16) has no WorkEasy360 sign-in and serves no compatibility document.
Every other live product's integration was `active`, so none was wrongly shown disconnected.

Four weaknesses made the failure hard to act on and hard to fix for a new product:

1. The refusal and the publish checklist repeated the rule, not this product's reason.
2. The Integration tab had two status vocabularies. The setup card used Pending Configuration, Configured,
   Verification Required, Active and Failed. The summary badge was computed in the browser and treated a
   degraded health check as "Error". Neither said whether the product could be published.
3. The "document missing" advice was Django-only. The integration kit gave Node, Spring and other stacks no way
   to serve the compatibility document.
4. The Django kit pinned connector **0.3.1**, which cannot serve the document; automatic setup requires 0.4.0.
   The kit's last step still said publishing "requires a completed sign-in", which was dropped on 2 Dec.

## Decision

1. **One connection status, computed on the server** (`ecosystem.sign_in_setup.connection`) from the stored setup
   and the integration's status. The five states are Not Connected, Configuration Required, Verification in
   Progress, Connected and Verification Failed. **Connected is exactly the sell gate**: the integration is active,
   or suspended. Each check that did not pass becomes a *problem* with its exact `detail` and a `fix`.
   `ecosystem.sign_in_setup.FIXES` holds the fixes, one per check key and product-independent. A live product's
   later failing check is listed as a warning and never counted against it.
2. **The gate is unchanged** (`catalog.sign_in_ready_codes`). Only its explanation changes:
   `publish_checklist(sign_in_detail=…)` puts `connection_summary` (status, first problem, how to resolve it) at
   the front of the requirement's detail. The publish refusal reuses that detail.
3. **The setup API** (`GET …/integration/sign-in-setup`) adds `connection`, `product_url`, `auth_server`
   (`integration_kit.recommended_issuer`), `callback_urls` (placeholder flagged), `connector_status`
   (detected / not_detected / outdated) and `last_verified_at`. These fields are additive; the frontend falls back
   for an older server. No secret is ever included.
4. **The Integration tab** opens with the "WorkEasy360 Sign-in" card. It shows the status, the facts above,
   "Verification results" and the first problem with how to resolve it. Its actions are Connect WorkEasy360
   Sign-in, Run verification or Retry connection (all three are the existing server check, which is idempotent),
   Reconfigure integration (opens the launch, sign-in and credential settings) and View integration errors. The
   summary shows the server's `sign_in_ready`.
5. **The integration kit serves every stack** (`integration_kit_compat`):
   - Node: one `compatibility.ts` module, a Next.js route plus rewrite, and an Express handler;
   - Spring: a controller;
   - other stacks: `COMPATIBILITY.md` with the product's values;
   - Django: `*well_known()`, with the pin moved to connector 0.4.0 (e6a0381).

   A draft no longer lists "a public-key credential" as missing, because the key comes from the document. The
   kit's next steps describe automatic verification. The Node module is tested end to end, under Node, against
   `evaluate_document` with RSA and EC keys.
6. **Product guide**: `docs/product-sso/connect-a-product.md`.

## Consequences

- A new product connects with no platform change: add it, configure the product from the kit, deploy, and
  verification activates the sign-in.
- Website Builder still needs WorkEasy360 sign-in *in its own app*. That work is in its repository, not here. The
  platform keeps refusing to sell it until its checks pass. It never marks it connected.
- No migration. The API change is additive. Rollback is the previous release.
