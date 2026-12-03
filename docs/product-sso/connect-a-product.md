# Connect a product to WorkEasy360 sign-in

Written for: engineers adding a new product (any language or framework) to the WorkEasy360 Store.

Every product in the Store is opened with the customer's WorkEasy360 account. There are no separate product
passwords. The Store sells a product only once its sign-in is **Connected**. This page lists what the product
must do to get there. Nothing in the WorkEasy360 platform changes per product.

## How a product goes live

1. **Super Admin adds the product** (Products → Add product) with its **Application URL** (`https://…`), details
   and plans. WorkEasy360 at once registers the product's one sign-in client as a *draft*. The draft cannot sign
   anyone in. The Integration tab shows the **Client ID**, the **Product code** and the **Authentication server**.
2. **The product is configured** with those three values and its own key pair (below), and deployed.
3. **WorkEasy360 verifies it.** A background check runs after the product is added. It retries with back-off
   (5 minutes up to 6 hours) and then runs daily. Super Admin can also choose **Connect WorkEasy360 Sign-in /
   Run verification / Retry connection**. The check:
   - reads `https://<application host>/.well-known/workeasy360-sso` with a fresh challenge;
   - confirms the product code, client id and issuer;
   - confirms every address is https on the application's host;
   - confirms the published key is a public signing key;
   - confirms the proof is signed with that key;
   - proves the domain (DNS TXT, or operator attestation for a WorkEasy360-hosted domain);
   - registers the product's callback addresses and public key;
   - **activates** the sign-in.

   Nothing is activated before every check passes.
4. The status becomes **Connected** and Super Admin publishes the product. It appears at once in the public
   Store and in every signed-in user's Store. Trials, purchases, upgrades and renewals need no manual approval.

If a check does not pass, the Integration tab shows the exact reason and how to resolve it. The publish refusal
shows the same. The statuses are:

| Status | Meaning |
|---|---|
| Not Connected | No Application URL yet, so no client is prepared. |
| Configuration Required | The product must change something (e.g. it does not serve the document yet). |
| Verification in Progress | A check is queued, or the checks wait for the domain proof. |
| Connected | Active: customers can open it; it can be published. |
| Verification Failed | The document was read but is wrong (identity, addresses, keys or proof); nothing was activated. |

## What the product must do

### 1. Configuration (environment)

Super Admin → the product → Integration → **Integration kit** generates `.env.example` with these values:

```
WORKEASY360_ISSUER=<Authentication server>
WORKEASY360_CLIENT_ID=<Client ID>
WORKEASY360_PRODUCT_CODE=<Product code>
WORKEASY360_REDIRECT_URI=https://<host>/<your callback path>
WORKEASY360_POST_LOGOUT_REDIRECT_URI=https://<host>/
WORKEASY360_KEY_ID=<your key id, e.g. myproduct-sso-2026-12-03>
WORKEASY360_PRIVATE_KEY_FILE=/run/secrets/workeasy360-private-key.pem
```

Generate an RSA (3072-bit) or EC P-256 key pair. Keep the private key in the product's secret store only; never
commit it. The product publishes only the **public** half (in the document below). WorkEasy360 registers it
automatically.

### 2. Sign-in (OpenID Connect)

Use Authorization Code with PKCE (S256). Authenticate at the token endpoint with `private_key_jwt`. Verify the ID
token's signature, `iss`, `aud`, `exp` and `nonce`. Require `product_code` to equal yours, `organization_id`
present, and `email_verified` true. Link people on `(iss, sub)`, never on email alone. Scope every session to
`organization_id`. The Integration kit holds a ready adapter per stack: Django (the `workeasy360-sso` connector
0.4.0+), Spring Boot, Node (Next.js / NestJS / Express), and a contract for anything else.

### 3. The compatibility document

`GET https://<application host>/.well-known/workeasy360-sso[?challenge=<value>]`

- Answer `200`, `Content-Type: application/json`, `Cache-Control: no-store`. No sign-in, cookie or entitlement
  check applies to this route: exclude it from auth middleware.
- `challenge` is 32-128 characters of `[A-Za-z0-9_-]`; refuse anything else with `400`.

| Field | Value |
|---|---|
| `schema` | `"workeasy360-sso/1"` |
| `product_code`, `client_id`, `issuer` | exactly the configured values |
| `connector` | `{"name", "version", "framework"}` |
| `token_endpoint_auth_method` | `"private_key_jwt"` |
| `launch_url` | where "Open" sends a browser (WorkEasy360 adds `organization=<uuid>`) |
| `redirect_uris` | 1-10 callback addresses, exactly as sent in `redirect_uri` |
| `post_logout_redirect_uris` | 0-10 addresses |
| `backchannel_logout_uri` | the back-channel logout receiver, or `""` |
| `jwks` | `{"keys": [public JWK with kid, use "sig", alg RS256 or ES256]}` |
| `proof` | only with `challenge`: a JWS, header `{alg, kid, typ: "w360-sso-setup+jwt"}`; claims `iss` = `sub` = client id, `aud` = `<issuer>/sso-setup`, `iat`, `exp` (≤ 300 s later), `jti`, `nonce` = the challenge, `product_code` |

Every address must be https on the Application URL's host. **Never** publish a private key member (`d`, `p`,
`q`, `dp`, `dq`, `qi`): WorkEasy360 refuses the document and says so.

Ready implementations, from the Integration kit:

- **Django:** `workeasy360-sso` 0.4.0+ and `*well_known()` in the root URLconf.
- **Node (Next.js, NestJS, Express):** `src/workeasy360/compatibility.ts` (needs `jose`). For Next.js, add the
  route file plus a rewrite from `/.well-known/workeasy360-sso`. For Express, add the handler. This file is
  tested end to end against the platform's own checks with RSA and EC keys.
- **Spring Boot:** `Workeasy360CompatibilityController.java` (Nimbus JOSE, RSA).
- **Anything else:** `COMPATIBILITY.md` with this product's values.

Reference products: Help Desk (NestJS, `backend/packages/workeasy360/src/compatibility.ts`) and Easy Project
(Spring, `security/oidc/CompatibilityDocument.java`).

### 4. Access

After sign-in, the product must check the organization's entitlement as the integration guide says. WorkEasy360
gives the buyer access without a manual seat assignment. Team members get seats from the customer's console. An
expired subscription or a missing seat is refused by WorkEasy360 before the product is opened.

## Rotating a key

Publish the new public key beside the old one (two entries in `jwks`) and sign with the new one. The next check
registers it. The old key is revoked only after it is missing from three checks in a row, and never the last
one. Then remove the old key from the product.

## Recovery

- **Configuration Required / Verification Failed:** fix what the reason says, deploy, then choose **Retry
  connection** or wait for the next automatic check.
- A product that is already **Connected** is never switched off by a later failing check. The failure is listed
  as a warning on the Integration tab.
- **Suspended by staff:** only staff can resume it (Integration → Launch, sign-in and credentials → Resume).
