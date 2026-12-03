"""The compatibility document's adapter files for the integration kit
(2026-12-03): what a product on a stack without the Django connector adds so
automatic sign-in setup (ADR-074) can register and activate it.

Every file reads the product's own environment (``.env.example`` of the kit):
nothing product-specific is generated here except names, and no secret is in
any file. The contract is ``docs/product-sso/connect-a-product.md``; the
reference implementations are Help Desk (NestJS) and Easy Project (Spring).
"""

from __future__ import annotations

from typing import Any, Final

WELL_KNOWN: Final = "/.well-known/workeasy360-sso"

_NODE_MODULE: Final = r"""// The WorkEasy360 sign-in compatibility document (workeasy360-sso/1, platform ADR-074).
// WorkEasy360 Super Admin reads GET https://<product host>/.well-known/workeasy360-sso[?challenge=...]
// to register and activate this product's sign-in automatically. Nothing here is secret: the private
// key never leaves this process; the document carries only its PUBLIC half and, for a challenge, a short
// proof signed with it (audience <issuer>/sso-setup, never the token endpoint).
// Needs: jose (npm i jose). Node 18+.
import { createPrivateKey, createPublicKey, randomUUID, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { SignJWT, exportJWK } from "jose";

export const COMPATIBILITY_SCHEMA = "workeasy360-sso/1";
export const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;
const PROOF_TYPE = "w360-sso-setup+jwt";
const PROOF_LIFETIME_SECONDS = 120; // the contract allows at most 300
const PRIVATE_MEMBERS = ["d", "p", "q", "dp", "dq", "qi"] as const;
const CONNECTOR = { name: "@@CONNECTOR@@", version: "1.0.0", framework: "@@FRAMEWORK@@" };

function env(name: string, fallback = ""): string {
  const value = process.env[name] ?? fallback;
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

function originOf(url: string): string {
  const parsed = new URL(url);
  return `${parsed.protocol}//${parsed.host}`;
}

function signingKey(): { key: KeyObject; alg: "RS256" | "ES256" } {
  const key = createPrivateKey(readFileSync(env("WORKEASY360_PRIVATE_KEY_FILE"), "utf8"));
  if (key.asymmetricKeyType === "rsa") return { key, alg: "RS256" };
  if (key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails?.namedCurve === "prime256v1") {
    return { key, alg: "ES256" };
  }
  throw new Error("the client key must be RSA or EC P-256");
}

async function publicJwk(key: KeyObject, alg: string, kid: string): Promise<Record<string, unknown>> {
  const jwk: Record<string, unknown> = { ...(await exportJWK(createPublicKey(key))) };
  for (const member of PRIVATE_MEMBERS) delete jwk[member];
  return { ...jwk, kid, use: "sig", alg };
}

/** The document; a challenge (already checked with CHALLENGE_PATTERN) adds the proof. */
export async function compatibilityDocument(challenge?: string): Promise<Record<string, unknown>> {
  const issuer = env("WORKEASY360_ISSUER").replace(/\/+$/, "");
  const clientId = env("WORKEASY360_CLIENT_ID");
  const productCode = env("WORKEASY360_PRODUCT_CODE");
  const redirectUri = env("WORKEASY360_REDIRECT_URI");
  const keyId = env("WORKEASY360_KEY_ID");
  const postLogout = process.env.WORKEASY360_POST_LOGOUT_REDIRECT_URI ?? "";
  const origin = originOf(redirectUri);
  const { key, alg } = signingKey();
  const body: Record<string, unknown> = {
    schema: COMPATIBILITY_SCHEMA,
    product_code: productCode,
    client_id: clientId,
    issuer,
    connector: CONNECTOR,
    token_endpoint_auth_method: "private_key_jwt",
    launch_url: process.env.WORKEASY360_LAUNCH_URL || `${origin}/`,
    redirect_uris: [redirectUri],
    post_logout_redirect_uris: postLogout ? [postLogout] : [],
    backchannel_logout_uri: process.env.WORKEASY360_BACKCHANNEL_LOGOUT_URI ?? "",
    jwks: { keys: [await publicJwk(key, alg, keyId)] },
  };
  if (challenge) {
    const now = Math.floor(Date.now() / 1000);
    body.proof = await new SignJWT({ nonce: challenge, product_code: productCode })
      .setProtectedHeader({ alg, kid: keyId, typ: PROOF_TYPE })
      .setIssuer(clientId)
      .setSubject(clientId)
      .setAudience(`${issuer}/sso-setup`)
      .setIssuedAt(now)
      .setExpirationTime(now + PROOF_LIFETIME_SECONDS)
      .setJti(randomUUID())
      .sign(key);
  }
  return body;
}

/** The whole answer for a request URL: 200 + the document, or 400 for a malformed challenge. */
export async function compatibilityAnswer(url: URL): Promise<{ status: number; body: Record<string, unknown> }> {
  const challenge = url.searchParams.get("challenge");
  if (challenge !== null && !CHALLENGE_PATTERN.test(challenge)) {
    return { status: 400, body: { error: "invalid_challenge" } };
  }
  return { status: 200, body: await compatibilityDocument(challenge ?? undefined) };
}

export const COMPATIBILITY_HEADERS = { "Content-Type": "application/json", "Cache-Control": "no-store" };
"""

_NEXT_ROUTE: Final = r"""// Next.js (App Router): app/api/workeasy360/compatibility-document/route.ts
// Served at /.well-known/workeasy360-sso by the rewrite in next.config (below). Public: no sign-in,
// cookie or entitlement check - exclude both paths from any auth middleware matcher.
import { COMPATIBILITY_HEADERS, compatibilityAnswer } from "@/workeasy360/compatibility";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const { status, body } = await compatibilityAnswer(new URL(request.url));
  return new Response(JSON.stringify(body), { status, headers: COMPATIBILITY_HEADERS });
}

// next.config.(js|mjs|ts) - add the rewrite (keeps the query string):
//   async rewrites() {
//     return [{ source: "/.well-known/workeasy360-sso", destination: "/api/workeasy360/compatibility-document" }];
//   },
// middleware.ts - leave the document public, e.g.:
//   export const config = { matcher: ["/((?!\\.well-known/workeasy360-sso|api/workeasy360/compatibility-document|_next).*)"] };
"""

_EXPRESS_ROUTE: Final = r"""// Express / NestJS (platform adapter = express): register BEFORE any auth middleware.
import type { Request, Response } from "express";
import { COMPATIBILITY_HEADERS, compatibilityAnswer } from "./workeasy360/compatibility";

export async function workeasy360CompatibilityDocument(req: Request, res: Response): Promise<void> {
  const { status, body } = await compatibilityAnswer(new URL(req.originalUrl, "https://product.invalid"));
  res.status(status).set(COMPATIBILITY_HEADERS).send(JSON.stringify(body));
}

// app.get("/.well-known/workeasy360-sso", workeasy360CompatibilityDocument);
// Behind a gateway that sends only /api/* to this server, route /.well-known/workeasy360-sso here too,
// or relay it from the web app (see the Next.js file).
"""

_SPRING_CONTROLLER: Final = r"""// Spring Boot: the WorkEasy360 sign-in compatibility document (workeasy360-sso/1, platform ADR-074).
// Needs com.nimbusds:nimbus-jose-jwt (already on the classpath with spring-boot-starter-oauth2-client).
// RSA keys (PKCS#8 PEM, "BEGIN PRIVATE KEY"); the path must be permitted without authentication:
//   http.authorizeHttpRequests(a -> a.requestMatchers("/.well-known/workeasy360-sso").permitAll() ...)
package @@PACKAGE@@;

import com.nimbusds.jose.JOSEObjectType;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.RSASSASigner;
import com.nimbusds.jose.jwk.RSAKey;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyFactory;
import java.security.interfaces.RSAPrivateCrtKey;
import java.security.interfaces.RSAPublicKey;
import java.security.spec.PKCS8EncodedKeySpec;
import java.security.spec.RSAPublicKeySpec;
import java.time.Instant;
import java.util.Base64;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class Workeasy360CompatibilityController {
    private static final Pattern CHALLENGE = Pattern.compile("^[A-Za-z0-9_-]{32,128}$");

    @Value("${WORKEASY360_ISSUER}") private String issuer;
    @Value("${WORKEASY360_CLIENT_ID}") private String clientId;
    @Value("${WORKEASY360_PRODUCT_CODE}") private String productCode;
    @Value("${WORKEASY360_REDIRECT_URI}") private String redirectUri;
    @Value("${WORKEASY360_POST_LOGOUT_REDIRECT_URI:}") private String postLogoutRedirectUri;
    @Value("${WORKEASY360_BACKCHANNEL_LOGOUT_URI:}") private String backchannelLogoutUri;
    @Value("${WORKEASY360_KEY_ID}") private String keyId;
    @Value("${WORKEASY360_PRIVATE_KEY_FILE}") private String privateKeyFile;

    @GetMapping("/.well-known/workeasy360-sso")
    public ResponseEntity<Map<String, Object>> document(@RequestParam(required = false) String challenge)
            throws Exception {
        if (challenge != null && !CHALLENGE.matcher(challenge).matches()) {
            return ResponseEntity.badRequest().body(Map.of("error", "invalid_challenge"));
        }
        RSAKey key = readKey();
        String trimmedIssuer = issuer.replaceAll("/+$", "");
        URI redirect = URI.create(redirectUri);
        String origin = redirect.getScheme() + "://" + redirect.getRawAuthority();
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("schema", "workeasy360-sso/1");
        body.put("product_code", productCode);
        body.put("client_id", clientId);
        body.put("issuer", trimmedIssuer);
        body.put("connector", Map.of("name", "@@CONNECTOR@@", "version", "1.0.0", "framework", "spring-security"));
        body.put("token_endpoint_auth_method", "private_key_jwt");
        body.put("launch_url", origin + "/");
        body.put("redirect_uris", List.of(redirectUri));
        body.put("post_logout_redirect_uris",
                postLogoutRedirectUri.isBlank() ? List.of() : List.of(postLogoutRedirectUri));
        body.put("backchannel_logout_uri", backchannelLogoutUri);
        body.put("jwks", Map.of("keys", List.of(key.toPublicJWK().toJSONObject())));
        if (challenge != null) {
            Instant now = Instant.now();
            JWTClaimsSet claims = new JWTClaimsSet.Builder()
                    .issuer(clientId).subject(clientId).audience(trimmedIssuer + "/sso-setup")
                    .issueTime(Date.from(now)).expirationTime(Date.from(now.plusSeconds(120)))
                    .jwtID(UUID.randomUUID().toString())
                    .claim("nonce", challenge).claim("product_code", productCode)
                    .build();
            SignedJWT proof = new SignedJWT(new JWSHeader.Builder(JWSAlgorithm.RS256)
                    .keyID(keyId).type(new JOSEObjectType("w360-sso-setup+jwt")).build(), claims);
            proof.sign(new RSASSASigner(key));
            body.put("proof", proof.serialize());
        }
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .contentType(MediaType.APPLICATION_JSON).body(body);
    }

    private RSAKey readKey() throws Exception {
        String pem = Files.readString(Path.of(privateKeyFile))
                .replaceAll("-----[A-Z ]+-----", "").replaceAll("\\s", "");
        KeyFactory factory = KeyFactory.getInstance("RSA");
        RSAPrivateCrtKey priv = (RSAPrivateCrtKey) factory.generatePrivate(
                new PKCS8EncodedKeySpec(Base64.getDecoder().decode(pem)));
        RSAPublicKey pub = (RSAPublicKey) factory.generatePublic(
                new RSAPublicKeySpec(priv.getModulus(), priv.getPublicExponent()));
        return new RSAKey.Builder(pub).privateKey(priv).keyID(keyId).build();
    }
}
"""


def _fill(template: str, f: dict[str, Any], **extra: str) -> str:
    connector = f"{f['product_code'].replace('_', '-')}-workeasy360"
    out = template.replace("@@CONNECTOR@@", connector)
    for name, value in extra.items():
        out = out.replace(f"@@{name}@@", value)
    return out


def node_files(f: dict[str, Any]) -> list[dict[str, str]]:
    """The compatibility document for Node: one module, a Next.js route and an
    Express handler (use whichever the product runs)."""
    return [
        {
            "path": "src/workeasy360/compatibility.ts",
            "purpose": "Compatibility document for automatic sign-in setup (serves "
            f"{WELL_KNOWN}; needs jose)",
            "content": _fill(_NODE_MODULE, f, FRAMEWORK="node"),
        },
        {
            "path": "app/api/workeasy360/compatibility-document/route.ts (Next.js)",
            "purpose": f"Next.js route + the {WELL_KNOWN} rewrite",
            "content": _NEXT_ROUTE,
        },
        {
            "path": "src/workeasy360/compatibility.route.ts (Express / NestJS)",
            "purpose": f"Express handler for {WELL_KNOWN}",
            "content": _EXPRESS_ROUTE,
        },
    ]


def spring_files(f: dict[str, Any]) -> list[dict[str, str]]:
    """The compatibility document for Spring Boot: one controller."""
    return [
        {
            "path": "src/main/java/.../Workeasy360CompatibilityController.java",
            "purpose": f"Compatibility document for automatic sign-in setup ({WELL_KNOWN})",
            "content": _fill(_SPRING_CONTROLLER, f, PACKAGE="com.example.workeasy360"),
        }
    ]


def contract_text(f: dict[str, Any]) -> str:
    """The document's contract for any other stack, with this product's facts."""
    return (
        f"GET https://<application host>{WELL_KNOWN}[?challenge=<32-128 of A-Za-z0-9_->]\n"
        "Answer 200, Content-Type: application/json, Cache-Control: no-store; no sign-in on this\n"
        "route; a malformed challenge gets 400. The JSON:\n"
        '  schema: "workeasy360-sso/1"\n'
        f"  product_code: {f['product_code']}\n"
        f"  client_id: {f['client_id']}\n"
        f"  issuer: {f['issuer']}\n"
        '  connector: {"name", "version", "framework"}\n'
        '  token_endpoint_auth_method: "private_key_jwt"\n'
        "  launch_url, redirect_uris (1-10), post_logout_redirect_uris (0-10), backchannel_logout_uri\n"
        "    - all https on the application URL's host\n"
        '  jwks: {"keys": [the PUBLIC JWK of the client key, with kid, use "sig", alg RS256|ES256]}\n'
        '  proof (only with a challenge): a JWS, header {alg, kid, typ: "w360-sso-setup+jwt"},\n'
        f"    claims iss = sub = client_id, aud = {f['issuer'].rstrip('/')}/sso-setup, iat, exp\n"
        "    (at most 300 s after iat), jti, nonce = the challenge, product_code.\n"
        "Never publish a private key member (d, p, q, dp, dq, qi).\n"
    )
