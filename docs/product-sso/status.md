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

## Verification

(see the final section)
