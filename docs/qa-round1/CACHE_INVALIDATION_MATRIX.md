# Cache and refresh matrix (as implemented)

This records how the platform keeps screens current today, and what QA round 1 changed: only the frontend request sharing for BUG-007. It describes the code; it is not a target design.

## Frontend: there is no client-side data cache

- **No shared cache.** Screens load through `useLoad` (`features/controlplane/ui.tsx`) on top of `apiFetch` (`lib/api/client.ts`). There is no SWR, React Query or local store holding server data between screens.
- **Fresh data on open.** Opening or re-opening a screen reads fresh data from the server. A page reload never shows stale data from the browser.
- **Request sharing (new, BUG-007).** Several components asking for the same GET at the same moment share **one request** and each gets its own copy. Nothing is kept once the response arrives, so there is nothing to invalidate.
- **After an action.** A screen re-reads its own data through its `reload()` after a mutation, or navigates to the result (for example checkout → confirmation). Other open components re-read on their next mount.
- **Switching organization.** Every organization's data is under `/o/{slug}/…`, so switching changes every URL. Nothing from the previous organization can be shown under the new one, and the shared-request key includes the organization.
- **Sign-out.** The session cookie is cleared server-side and the app leaves the signed-in pages. With no client cache, no organization data survives in memory past navigation.

| Successful backend action (brief §8.2) | What the screen does now | Verified this round |
|---|---|---|
| Trial activation | Store/My Products re-read their listing; activation polls until ready (ADR-078) | Existing tests (`tests/auto_trial`) |
| Order creation / fulfilment | Checkout moves to its confirmation, which reads the order; My Products reads on open | Existing tests |
| Plan change | Subscription screens re-read on completion | Existing tests |
| Wallet transaction | The wallet page re-reads balance and history; the dashboard reads on open | Existing tests (`tests/user_admin_panel/test_wallets.py`) |
| Product publishing | Server-side catalog generation bump (below): both Stores show it on the next read | Existing tests |
| Plan configuration update | Same generation bump (prices included) | Existing tests |
| Profile / membership update | The screen re-reads; the header reads the session on the next page | Not re-verified this round |
| Organization switch | New URL space; the request key includes the organization | `client.test.ts` (no sharing across organizations) |
| Logout | Server session ended; no client cache | Not re-verified this round |

## Server-side caches (Redis)

| Cache | Key | Invalidated by |
|---|---|---|
| Public catalog (both Stores) | `w360:catalog:public:v2:{generation}:…` | `catalog.services.refresh_public_catalog()` moves to a new generation on commit of any product, feature, plan, version, bundle or price write (ADR-052). |
| Entitlements per organization | `w360:{org}:ent:v{n}` | A version bump on every entitlement write (`platform/entitlements/services/write.py`). |
| Permissions per membership | authz key, 300 s | Recomputed after 5 minutes. Role changes also go through the authz services. |
| Site settings, partner policies | `w360:site:settings:v2`, `w360:site:partner-policies:v1` | Cleared on save (`platform/administration/site.py`). |
| Partner custom domains | per hostname | Cleared on domain change (`commercial/partners/domains.py`). |

QA round 1 added no server cache. The new fields (`remaining_allowance`, `subscriptions`, `subscription_counts`, `per_month_minor`, `card_highlights`, `warnings`) are computed on each request. `per_month_minor` and `card_highlights` are built per request from catalog and price data that may come from the cached public catalog. Every price and product write moves that cache to a new generation, so they are never older than the catalog itself.
