"""The authorization code flow: issue, then redeem exactly once.

This module is where the platform decides whether a person may enter a
product, and it is the only place that decision is made. The order is fixed
and every step denies:

    1. The client is registered and ``active``          -> invalid_client
    2. The redirect URI is *exactly* one it registered  -> invalid_request
    3. PKCE is present and uses S256                    -> invalid_request
    4. A user is authenticated                          -> login_required
    5. An organization was named                        -> organization_required
    6. That user has an *active* membership in it       -> membership_inactive
    7. The organization's status permits login          -> organization_inactive
    8. The organization is entitled to the product      -> product_not_entitled
    9. A per-seat product: this member holds a seat     -> product_no_seat
   10. The person's sign-in preference (ADR-044): mint a code silently, or
       park the request for Workeasy360's access chooser first
   11. Only then: mint a code

ADR-074 changes *when* the answers to steps 8 and 9 are delivered, never what
they are. Both are asked in order (``commercial_refusal``), but an interactive
request whose preference asks which account to use goes to the chooser first
and the refusal is delivered after it, at resume, for whoever answered. So
"Continue as" and "Use another account" appear whether or not the
organization bought the product, and no code is minted for an organization
that did not.

Steps 1 and 2 come first because until both hold, **the platform does not
know where the browser is allowed to go**, and every later error must be
rendered rather than redirected (RFC 6749 section 4.1.2.1). Getting that
backwards is the open redirect.

Step 6 is the answer to "a product must never choose an arbitrary
organization and receive access merely because the user exists". The product
supplies an organization - it has to, since it learns it from the launch URL
and cannot enumerate the user's memberships - and the platform *verifies* it
against a real membership row. The claim is a hint; the membership is the
authority.

**Why the code is bound to so much.** A code is a bearer credential that
travels in a URL, through a browser, into history and possibly into a
referrer header. Everything bound into it at issue - client, redirect URI,
PKCE challenge, organization, expiry, single use - narrows the set of
circumstances in which a stolen one is worth anything. Taken together they
reduce it to "the attacker is the browser that started the flow, within sixty
seconds, and got there first".

**And why binding is not enough on its own.** Steps 6, 7 and 8 answer
questions about *live state*, and a code outlives the moment they were asked.
A membership revoked, an organization locked or a subscription cancelled in
the sixty seconds between the redirect and the exchange would otherwise still
produce a freshly minted five-minute identity token, because the code carries
the old answer and nothing re-asked. Redemption therefore re-runs exactly
those three checks, through exactly those two functions - see
``_revalidate_subject``. Without it the documented revocation window would
silently be the token lifetime *plus the code lifetime*, and an operator who
had just removed someone would be told the removal was effective when it was
not.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import re
import secrets
import time
from dataclasses import dataclass
from datetime import timedelta
from typing import Any
from uuid import UUID

from django.conf import settings
from django.db import transaction
from django.utils import timezone

from workeasy360.contracts.enums import (
    LicensingMode,
    OrganizationStatus,
    ProductSignInMode,
)
from workeasy360.contracts.ports.entitlements import get_gate
from workeasy360.contracts.values import access_policy
from workeasy360.contracts.values.access_policy import SessionFacts
from workeasy360.contracts.values.manifest import REQUIRED_SCOPE
from workeasy360.platform.ecosystem import protocol
from workeasy360.platform.observability.logging import get_logger
from workeasy360.platform.observability.metrics import metrics

logger = get_logger(__name__)

#: Bytes of entropy in an authorization code. 32 bytes = 256 bits, so
#: guessing one inside its 60-second life is not a threat that needs
#: modelling.
CODE_BYTES = 32

#: RFC 7636 section 4.1. A verifier outside these bounds is malformed, and
#: accepting a short one would let a client weaken its own protection.
MIN_VERIFIER_LENGTH = 43
MAX_VERIFIER_LENGTH = 128

#: RFC 7636 section 4.2: the challenge is 43-128 characters drawn from the
#: unreserved set. Enforced at the *authorization* endpoint rather than
#: discovered at redemption, because a challenge the platform stores but can
#: never match is an authorization that is guaranteed to fail sixty seconds
#: later, at the product, with no way for its developer to see why.
_CODE_CHALLENGE_RE = re.compile(
    rf"^[A-Za-z0-9\-._~]{{{MIN_VERIFIER_LENGTH},{MAX_VERIFIER_LENGTH}}}$"
)

#: The widest ``nonce`` that survives a round trip. It is the column width,
#: and it is a *limit* rather than a truncation point: OIDC Core section
#: 3.1.3.7 step 11 has the client compare the echoed value with the one it
#: sent, so a silently shortened nonce is a token the client must reject -
#: an unexplained login failure the platform caused and does not report.
MAX_NONCE_LENGTH = 255


@dataclass(frozen=True, slots=True)
class AuthorizationRequest:
    """A parsed, not-yet-authorized request from the authorization endpoint."""

    integration: Any
    redirect_uri: str
    state: str
    scope: tuple[str, ...]
    code_challenge: str
    code_challenge_method: str
    nonce: str
    organization_id: UUID | None
    #: OIDC ``prompt`` values (ADR-044). Empty for a resumed request: it has
    #: already been through the interaction the prompt asked for.
    prompt: frozenset[str] = frozenset()

    @property
    def prompt_none(self) -> bool:
        return protocol.PROMPT_NONE in self.prompt

    @property
    def prompt_login(self) -> bool:
        return protocol.PROMPT_LOGIN in self.prompt

    @property
    def wants_account_confirmation(self) -> bool:
        """``select_account`` or ``consent``: show the access chooser even to
        a person whose preference is to be signed in automatically."""
        return bool(
            self.prompt & {protocol.PROMPT_SELECT_ACCOUNT, protocol.PROMPT_CONSENT}
        )


@dataclass(frozen=True, slots=True)
class GrantedCode:
    """A minted authorization code and the state needed to return it."""

    code: str
    state: str
    redirect_uri: str
    expires_in: int


@dataclass(frozen=True, slots=True)
class ClientResolution:
    """A verified client and a verified place to send the browser.

    The existence of this type *is* the RFC 6749 section 4.1.2.1 rule. Until
    the client is known and the redirect URI has matched the registered set
    exactly, the server does not know where the user agent is allowed to go,
    so nothing may be delivered by redirection. Once it holds, everything may
    be - which is why the two phases are separate functions returning
    separate types rather than one function with a comment in the middle.
    """

    integration: Any
    redirect_uri: str
    state: str


# --- phase 1: who is asking, and where may the answer go? -----------------


def resolve_client(params: Any) -> ClientResolution:
    """Verify the client and the redirect URI. Errors here are **rendered**.

    Every failure raised by this function is non-redirectable, because in
    each case the destination is exactly what could not be established.
    Getting this backwards is the open redirect.
    """
    from workeasy360.platform.ecosystem.models import ProductIntegration

    client_id = str(params.get("client_id") or "")
    if not client_id:
        raise protocol.OAuthError(protocol.INVALID_REQUEST, "client_id is required.")

    integration = ProductIntegration.objects.filter(client_id=client_id).first()
    if integration is None:
        # Same error and same shape as any other client-authentication
        # failure, so the endpoint cannot be used to discover which client
        # ids exist.
        raise protocol.invalid_client("Unknown or unusable client.")

    redirect_uri = str(params.get("redirect_uri") or "")
    if not redirect_uri:
        raise protocol.OAuthError(protocol.INVALID_REQUEST, "redirect_uri is required.")

    # THE check. Exact string equality against the registered set - see
    # ProductManifest.permits_redirect for why nothing looser is acceptable.
    if not integration.permits_redirect(redirect_uri):
        metrics.increment("ecosystem_invalid_redirect_total")
        logger.warning(
            "ecosystem.authorize.redirect_not_registered",
            client_id=client_id,
            product_code=integration.product_code,
        )
        raise protocol.OAuthError(
            protocol.INVALID_REQUEST,
            "redirect_uri is not registered for this client.",
        )

    return ClientResolution(
        integration=integration,
        redirect_uri=redirect_uri,
        # Captured here so that an error raised in phase 2 can still echo it.
        # A client that cannot correlate an error with the request it made
        # will surface it against the wrong user's session.
        state=str(params.get("state") or ""),
    )


# --- phase 2: is the request itself well formed? --------------------------


def parse_request(resolution: ClientResolution, params: Any) -> AuthorizationRequest:
    """Validate the rest of the request. Errors here are **redirected**.

    The client is known and the destination is verified, so a failure belongs
    at the product, in the protocol's own shape, where its client library can
    render the right call to action.
    """
    integration = resolution.integration

    response_type = str(params.get("response_type") or "")
    if response_type != protocol.RESPONSE_TYPE_CODE:
        raise protocol.OAuthError(
            protocol.INVALID_REQUEST,
            "Only the authorization code response type is supported.",
        )

    if not integration.status_enum.can_authenticate:
        raise protocol.OAuthError(
            protocol.INTEGRATION_SUSPENDED,
            "This integration is not accepting authentication.",
        )

    if integration.manifest_obj.sign_in_mode is ProductSignInMode.LOCAL_ONLY:
        # The registration says this product does not use Workeasy360
        # sign-in (ADR-044). Honoured here rather than only in the launcher,
        # so the declaration is a fact about the identity provider and not a
        # hint a product can ignore.
        raise protocol.OAuthError(
            protocol.UNAUTHORIZED_CLIENT,
            "This product is not registered to use Workeasy360 sign-in.",
        )

    prompt = _parse_prompt(params.get("prompt"))

    code_challenge = str(params.get("code_challenge") or "")
    method = str(params.get("code_challenge_method") or "")
    if not code_challenge:
        raise protocol.OAuthError(
            protocol.INVALID_REQUEST,
            "PKCE is required: code_challenge is missing.",
        )
    if method != protocol.PKCE_METHOD_S256:
        # `plain` is refused outright rather than defaulted to. RFC 7636
        # makes `plain` the default when the parameter is absent, which
        # means a silent default here would let a client downgrade its own
        # protection by omitting a field.
        raise protocol.OAuthError(
            protocol.INVALID_REQUEST,
            "code_challenge_method must be S256.",
        )
    if not _CODE_CHALLENGE_RE.match(code_challenge):
        # Shape-checked here, where the client can still act on the answer.
        # A malformed challenge is not a security hole - it can never match a
        # verifier, so the flow fails closed either way - but failing closed
        # at the *token* endpoint means the product sees `invalid_grant` for
        # a request it got wrong a minute earlier, which is an afternoon of
        # somebody's life.
        raise protocol.OAuthError(
            protocol.INVALID_REQUEST,
            "code_challenge must be 43-128 unreserved characters (RFC 7636).",
        )

    nonce = str(params.get("nonce") or "")
    if len(nonce) > MAX_NONCE_LENGTH:
        # Refused, never truncated. See MAX_NONCE_LENGTH.
        raise protocol.OAuthError(
            protocol.INVALID_REQUEST,
            f"nonce may be at most {MAX_NONCE_LENGTH} characters.",
        )

    scope = _granted_scope(integration, str(params.get("scope") or REQUIRED_SCOPE))

    organization = str(params.get("organization") or "")
    organization_id: UUID | None = None
    if organization:
        try:
            organization_id = UUID(organization)
        except ValueError:
            raise protocol.OAuthError(
                protocol.INVALID_REQUEST, "organization is not a valid identifier."
            ) from None

    return AuthorizationRequest(
        integration=integration,
        redirect_uri=resolution.redirect_uri,
        state=resolution.state,
        scope=scope,
        code_challenge=code_challenge,
        code_challenge_method=method,
        nonce=nonce,
        organization_id=organization_id,
        prompt=prompt,
    )


def _parse_prompt(raw: Any) -> frozenset[str]:
    """OIDC Core section 3.1.2.1. Space-delimited; ``none`` must stand alone.

    An unsupported value is refused rather than ignored: the discovery
    document advertises exactly the values implemented
    (``prompt_values_supported``), and silently ignoring ``login`` would
    hand a product that asked for a fresh sign-in the old one instead.
    """
    values = frozenset(v for v in str(raw or "").split(" ") if v)
    if not values:
        return values
    if not values <= set(protocol.PROMPT_VALUES):
        raise protocol.OAuthError(
            protocol.INVALID_REQUEST, "prompt contains an unsupported value."
        )
    if protocol.PROMPT_NONE in values and len(values) > 1:
        raise protocol.OAuthError(
            protocol.INVALID_REQUEST, "prompt=none cannot be combined with other values."
        )
    return values


def _granted_scope(integration: Any, requested: str) -> tuple[str, ...]:
    """Intersect what was requested with what the integration may have.

    An unregistered scope is an error rather than a silent drop. Silently
    narrowing means a product believes it asked for ``email``, receives a
    token without one, and debugs its own parsing for an afternoon.
    """
    allowed = set(integration.manifest_obj.scopes)
    asked = [s for s in requested.split(" ") if s]

    if REQUIRED_SCOPE not in asked:
        raise protocol.OAuthError(
            protocol.INVALID_SCOPE, f"The {REQUIRED_SCOPE} scope is required."
        )
    unregistered = [s for s in asked if s not in allowed]
    if unregistered:
        raise protocol.OAuthError(
            protocol.INVALID_SCOPE,
            "One or more requested scopes are not registered for this client.",
        )
    # Deduplicate while keeping the manifest's declared order, so the granted
    # scope string is stable for a given request regardless of how the client
    # spelled it.
    return tuple(s for s in integration.manifest_obj.scopes if s in set(asked))


# --- steps 4-9: the person, the tenant, the entitlement and the seat ------


@dataclass(frozen=True, slots=True)
class ResolvedSubject:
    """A verified (user, organization, membership) triple. Never client-supplied."""

    user_id: UUID
    organization_id: UUID
    membership_id: UUID
    organization_status: OrganizationStatus
    #: What the authorizing browser session vouched for when the access policy
    #: allowed it. Recorded on the code (``issue_code``) so the token endpoint
    #: re-judges the *live* policy against the session that actually signed in,
    #: not against an imaginary least-trusted one (Phase 12).
    facts: SessionFacts | None = None

    def to_context(self) -> Any:
        """The verified tenant context this authorization acts in.

        Real, not synthetic: every field came from a membership row this
        module just read and checked. It is what lets the entitlement gate be
        called at all - the gate reads a tenant-scoped snapshot, so it needs
        both isolation layers bound, and binding them requires a context.
        """
        from workeasy360.contracts.values.tenant import TenantContext

        return TenantContext(
            organization_id=self.organization_id,
            membership_id=self.membership_id,
            user_id=self.user_id,
            organization_status=self.organization_status,
        )


def organization_for(*, user_id: UUID, named: UUID | None) -> UUID | None:
    """Which organization a product sign-in is for.

    The one the request names (the launcher always names the organization
    the person picked), else the person's **only** organization - a product
    opened by typing its address has nothing to name, and asking someone
    with one organization to pick it is a question with one answer (the
    one-login brief, ADR-044 item 16). Someone with several organizations
    is asked, never guessed for: joining a second organization turns the
    implicit answer into a visible question, not into a different silent
    one. Whatever this returns is then resolved and checked exactly like a
    named organization (``resolve_subject``, entitlement, seat).
    """
    if named is not None:
        return named
    from workeasy360.platform.organizations.resolver import sole_organization_id

    return sole_organization_id(user_id=user_id)


def resolve_subject(
    *,
    user_id: UUID,
    organization_id: UUID | None,
    facts: SessionFacts | None = None,
) -> ResolvedSubject:
    """Verify membership and organization status. Raises on any failure.

    The membership lookup is delegated to ``platform/organizations``, which
    owns those tables. Not a queryset over ``Membership`` from here: reading
    another module's models is forbidden even where the import is legal by
    layer (F-6), and this is the one query in the system where getting the
    rules subtly different - forgetting soft deletion, say - hands out access.
    It is literally the same function the tenancy middleware resolves through,
    keyed by id instead of by slug.
    """
    from workeasy360.platform.organizations.resolver import resolve_by_organization_id

    if organization_id is None:
        # Never a guess here: the caller decides which organization a request
        # without one means (``organization_for``) - and when it cannot, the
        # person is asked at the organization chooser.
        raise protocol.OAuthError(
            protocol.ORGANIZATION_REQUIRED,
            "An organization must be specified for this authorization.",
        )

    resolution = resolve_by_organization_id(
        user_id=user_id, organization_id=organization_id
    )
    if resolution is None or not resolution.membership_status.grants_access:
        # One error for "no such organization", "not a member" and "membership
        # revoked". The three must be indistinguishable, or this endpoint
        # enumerates organizations for any authenticated user - and it is
        # reachable by every user of every product.
        logger.info("ecosystem.authorize.membership_denied")
        metrics.increment(
            "ecosystem_authorization_denied_total", reason=protocol.MEMBERSHIP_INACTIVE
        )
        raise protocol.OAuthError(
            protocol.MEMBERSHIP_INACTIVE,
            "You do not have access to this organization.",
        )

    status = resolution.organization_status
    if not status.allows_login:
        # Distinct from membership_inactive because the remedy is different
        # and the caller is a member, so it discloses nothing they do not
        # already know.
        metrics.increment(
            "ecosystem_authorization_denied_total",
            reason=protocol.ORGANIZATION_INACTIVE,
        )
        raise protocol.OAuthError(
            protocol.ORGANIZATION_INACTIVE,
            "This organization cannot be signed in to at present.",
        )

    # Phase 8 extension: the organization's access policy, applied exactly as
    # the tenancy middleware applies it to every console request - the same
    # pure function over the same resolution, so a product sign-in can never
    # be the way around an allow-list or a session lifetime. Callers
    # that cannot describe a browser session (none today) pass no facts and
    # are judged as the least trusted session.
    reason = access_policy.evaluate(
        resolution.access_policy,
        facts or SessionFacts(client_ip="", authenticated_at=None),
        now=time.time(),
    )
    if reason is not None:
        metrics.increment(
            "ecosystem_authorization_denied_total", reason=protocol.ACCESS_POLICY_DENIED
        )
        raise protocol.OAuthError(protocol.ACCESS_POLICY_DENIED, reason)

    return ResolvedSubject(
        user_id=user_id,
        organization_id=resolution.organization_id,
        membership_id=resolution.membership_id,
        organization_status=status,
        facts=facts,
    )


def require_entitlement(subject: ResolvedSubject, product_code: str) -> None:
    """Refuse the authorization unless the organization holds the product.

    Reached through ``contracts.ports.entitlements.get_gate()``, so this
    module never names the implementation. That is the property doc 16 s4.1
    says to preserve: because no caller names who answers, replacing the
    in-process gate with a remote client is a registration change rather than
    a caller change.

    ``EntitlementDenied`` is caught and translated rather than propagated. It
    carries ``http_status = 402``, which is the right answer for a platform
    API and the wrong one here: this failure has to become a redirectable
    OAuth error code so the product's client library can render a "purchase
    this product" screen, rather than a 402 JSON body appearing in the middle
    of a browser redirect.

    Read-level entitlement, not write. A suspended organization is read-only
    (R-10), and locking its users out of a product they still pay for would
    stop them exporting their data or looking at what they owe - which is the
    opposite of what suspension is for.
    """
    from workeasy360.contracts.errors import EntitlementDenied
    from workeasy360.contracts.values.identifiers import ProductCode
    from workeasy360.platform.tenancy.context import tenant_context
    from workeasy360.platform.tenancy.db import tenant_db_scope

    ctx = subject.to_context()
    try:
        # Both isolation layers, exactly as the tenancy middleware
        # establishes them for an ordinary request. The authorization
        # endpoint is not under the tenant URL shape, so the middleware
        # resolved nothing - but the entitlement snapshot is tenant-scoped,
        # and a read of it with only one layer bound does not fail, it
        # silently matches zero rows. Zero rows would read as "not entitled"
        # and lock every user out of every product.
        with tenant_context(ctx), tenant_db_scope(ctx):
            get_gate().require(subject.organization_id, ProductCode(product_code))
    except EntitlementDenied as denied:
        metrics.increment(
            "ecosystem_authorization_denied_total", reason=protocol.PRODUCT_NOT_ENTITLED
        )
        logger.info(
            "ecosystem.authorize.not_entitled",
            product_code=product_code,
            reason_code=str(denied.context.get("reason_code", "")),
        )
        raise protocol.OAuthError(
            protocol.PRODUCT_NOT_ENTITLED,
            "This organization is not entitled to use this product.",
        ) from None


def require_seat(subject: ResolvedSubject, product_code: str) -> None:
    """Refuse the authorization if this product is per-seat licensed and this
    member holds no seat in it.

    **Phase 3's known gap, closed here.** The Phase 3 audit found that an
    organization holding a product with every seat assigned still
    authenticated a sixth user into it, and named the reason precisely: the
    remote OIDC contract carries no ``membership_id``, so a product has no
    field in which to ask "does *this* user hold a seat?" on the platform's
    behalf (docs/phase-3/17-audit-findings.md, "Seat trigger"). The check
    therefore has to live here, before a token is ever minted - not in the
    product, and not only in the launcher's pre-flight decision
    (``platform/launcher``), because the launcher's answer can be stale by
    the time the browser completes the redirect. This is the same
    revalidate-don't-trust-the-earlier-answer property ``require_entitlement``
    already has, applied to the newer question.

    **Only for per-seat products.** An organization-wide or usage-licensed
    product has no member-level allocation to check; asking would be
    guessing a licensing mode from seat count, which Task 11 of the brief
    rules out explicitly. The mode is read from the catalog through the same
    port ``require_entitlement`` reaches indirectly - never imported, never
    assumed.

    Entitlement is required to have already passed: an organization with no
    entitlement at all fails there first, with the more informative
    ``product_not_entitled``, rather than the seat-specific ``product_no_seat``
    a caller would otherwise have to explain away.
    """
    if _holds_seat_if_required(subject, product_code):
        return
    # ADR-084: where the product's seat assignment is optional, a member who
    # may use the organization's products takes a free seat now - under the
    # pool's row locks, so the 51st of 50 is refused and a second device
    # reuses the first one's seat.
    from workeasy360.platform.entitlements.services import seats

    outcome = claim_member_seat(subject, product_code)
    if outcome in (seats.CLAIM_CLAIMED, seats.CLAIM_HELD):
        return

    metrics.increment(
        "ecosystem_authorization_denied_total", reason=protocol.PRODUCT_NO_SEAT
    )
    logger.info("ecosystem.authorize.no_seat", product_code=product_code, outcome=outcome)
    raise protocol.OAuthError(
        protocol.PRODUCT_NO_SEAT, NO_SEAT_MESSAGES.get(outcome, _NO_SEAT)
    )


#: What a refused member is told, by why they hold no seat (ADR-084).
_NO_SEAT = (
    "This organization holds this product, but you have not been "
    "assigned a seat. Ask an administrator to assign you one."
)
NO_SEAT_MESSAGES: dict[str, str] = {
    "seats_full": (
        "Every seat your organization has for this product is in use. Ask an "
        "administrator to free a seat or add seats."
    ),
    "access_removed": (
        "An administrator removed your access to this product. Ask them to "
        "assign you a seat."
    ),
}


#: The permission that lets a member take a free seat themselves where the
#: product's seat assignment is optional (ADR-084).
PRODUCT_USE = "platform.product.use"


def claim_member_seat(subject: ResolvedSubject, product_code: str) -> str:
    """Try to seat this member in a per-seat product themselves (ADR-084).

    Returns ``seats.CLAIM_*``. Audited when a seat is taken. The member's
    right to do so is ``platform.product.use`` in their organization, read
    through the same authorization service every other check uses.
    """
    from workeasy360.contracts.ports.catalog import get_product_directory
    from workeasy360.contracts.values.identifiers import ProductCode
    from workeasy360.platform.audit import services as audit
    from workeasy360.platform.authz import services as authz
    from workeasy360.platform.entitlements.services import seats
    from workeasy360.platform.tenancy.context import tenant_context
    from workeasy360.platform.tenancy.db import tenant_db_scope

    descriptor = get_product_directory().get(ProductCode(product_code))
    if descriptor is None or descriptor.licensing_mode != LicensingMode.PER_SEAT:
        return seats.CLAIM_HELD
    ctx = subject.to_context()
    with tenant_context(ctx), tenant_db_scope(ctx):
        outcome = seats.claim_seat(
            subject.organization_id,
            pool_key=str(product_code),
            membership_id=subject.membership_id,
            authorized=authz.check(ctx, PRODUCT_USE).allowed,
        )
        if outcome == seats.CLAIM_CLAIMED:
            audit.record(
                ctx,
                "launcher.seat.claimed",
                resource_type="SeatAssignment",
                resource_id=str(subject.membership_id),
                changes={"product_code": str(product_code), "via": "sign_in"},
            )
    return outcome


#: The refusals ``commercial_refusal`` answers: whether the organization holds
#: the product, and whether this member holds a seat in it.
COMMERCIAL_REFUSALS: frozenset[str] = frozenset(
    {protocol.PRODUCT_NOT_ENTITLED, protocol.PRODUCT_NO_SEAT}
)


def commercial_refusal(
    subject: ResolvedSubject, product_code: str
) -> protocol.OAuthError | None:
    """Steps 8 and 9 as an *answer*, not a raise: the refusal the caller must
    deliver, or ``None`` when the organization holds the product and (for a
    per-seat product) this member holds a seat.

    ADR-074. The authorization endpoint asks the person which account to use
    *before* it delivers this answer, so someone signed in to an account
    without the product is offered "Use another account" instead of being
    sent straight to the product's "no access" page. The answer itself is
    unchanged and still decides: a request that is refused here is refused
    after the chooser too, because the resume re-runs this for whoever
    answered (``ecosystem_views.resume``), and no code is ever issued while it
    is not ``None``.

    Only these two refusals are returned. Anything else either check raises
    (an entitlement read that failed, say) propagates exactly as before.
    """
    try:
        require_entitlement(subject, product_code)
        require_seat(subject, product_code)
    except protocol.OAuthError as exc:
        if exc.error not in COMMERCIAL_REFUSALS:
            raise
        return exc
    return None


def _holds_seat_if_required(subject: ResolvedSubject, product_code: str) -> bool:
    """True unless ``product_code`` is per-seat licensed and this member holds
    no seat in it. Shared by ``require_seat`` and ``person_access_reason`` so
    sign-in and the entitlement API can never disagree about a seat."""
    from workeasy360.contracts.ports.catalog import get_product_directory
    from workeasy360.contracts.values.identifiers import ProductCode
    from workeasy360.platform.tenancy.context import tenant_context
    from workeasy360.platform.tenancy.db import tenant_db_scope

    descriptor = get_product_directory().get(ProductCode(product_code))
    if descriptor is None or descriptor.licensing_mode != LicensingMode.PER_SEAT:
        return True

    ctx = subject.to_context()
    with tenant_context(ctx), tenant_db_scope(ctx):
        return bool(
            get_gate().has_seat(
                subject.organization_id, subject.membership_id, ProductCode(product_code)
            )
        )


#: The entitlement API's per-person reasons (``person_access_reason``).
PERSON_MEMBERSHIP_INACTIVE = "membership_inactive"
PERSON_NO_SEAT = "no_seat"


def person_access_reason(
    *, user_id: UUID, organization_id: UUID, product_code: str
) -> str | None:
    """Whether one person may still use ``product_code`` in this organization,
    for a product session that outlives its sign-in (the entitlement API's
    optional ``subject``, ADR-044 addendum).

    ``None`` when they may; otherwise ``membership_inactive`` (the account is
    disabled or locked by an administrator, or the membership is suspended,
    removed or never existed - one answer for all, as at step 6, so the
    question cannot enumerate members) or ``no_seat`` (step 9).

    The organization's own status and entitlement are the caller's first
    question (``verification.verify``); this answers only what is personal.
    The access policy (step 6's allow-list, session age) is not applied:
    it judges a browser session at sign-in, and a server asking later has none
    to describe. Anything that is not an answer - the database is down -
    propagates, so the endpoint says 503 rather than "removed".
    """
    from workeasy360.platform.identity.selectors import account_can_authenticate
    from workeasy360.platform.organizations.resolver import resolve_by_organization_id

    # Both reads, always, before either is judged: "unknown", "disabled",
    # "not a member" and "removed" then cost the same queries, so the time the
    # answer takes says no more than the answer does. (``allow`` and
    # ``no_seat`` necessarily reveal an active membership; they are answers
    # about a person the product already signed in.)
    usable = account_can_authenticate(user_id)
    resolution = resolve_by_organization_id(
        user_id=user_id, organization_id=organization_id
    )
    if not usable or resolution is None or not resolution.membership_status.grants_access:
        return PERSON_MEMBERSHIP_INACTIVE
    subject = ResolvedSubject(
        user_id=user_id,
        organization_id=resolution.organization_id,
        membership_id=resolution.membership_id,
        organization_status=resolution.organization_status,
    )
    if not _holds_seat_if_required(subject, product_code):
        return PERSON_NO_SEAT
    return None


# --- steps 4-5, interrupted: park the request at the platform's own UI ----
#
# Reached only for `login_required` and `organization_required` - see
# `PendingAuthorization`'s docstring for why a row rather than a stateless
# token, and this module's own docstring for the property this preserves:
# nothing below trusts a browser-supplied field that was not already
# verified once, by `resolve_client` and `parse_request`, before the park.


@dataclass(frozen=True, slots=True)
class PendingGrant:
    """An opaque, single-use resume token and where it is good for."""

    token: str
    expires_in: int


def create_pending(
    request: AuthorizationRequest,
    *,
    awaiting_choice: bool = False,
    user_id: UUID | None = None,
    authenticated_after: Any = None,
    refused_organization_id: UUID | None = None,
) -> PendingGrant:
    """Park a verified request. The browser is sent to the platform's own
    login, organization-chooser or access-chooser page next, carrying only
    this token.

    Everything the eventual resume needs is copied from ``request`` - which
    was itself built by ``parse_request`` from a verified ``ClientResolution``
    - onto the row. The token is the only thing that travels through the
    browser between now and ``resume_pending``.

    ``awaiting_choice`` parks it for the access chooser (ADR-044): it cannot
    be resumed until the person bound by ``user_id`` answers.
    ``authenticated_after`` (``prompt=login``) admits only a session that
    signed in at or after that moment.
    """
    from workeasy360.platform.ecosystem.models import PendingAuthorization

    token = secrets.token_urlsafe(CODE_BYTES)
    ttl = int(settings.OIDC_PENDING_AUTHORIZATION_TTL_S)

    PendingAuthorization.objects.create(
        token_hash=hash_code(token),
        integration=request.integration,
        redirect_uri=request.redirect_uri,
        state=request.state,
        scope=" ".join(request.scope),
        code_challenge=request.code_challenge,
        code_challenge_method=request.code_challenge_method,
        nonce=request.nonce,
        organization_id=request.organization_id,
        awaiting_choice=awaiting_choice,
        user_id=user_id,
        authenticated_after=authenticated_after,
        refused_organization_id=refused_organization_id,
        expires_at=timezone.now() + timedelta(seconds=ttl),
    )
    return PendingGrant(token=token, expires_in=ttl)


@dataclass(frozen=True, slots=True)
class ParkedRequest:
    """A live (unconsumed, unexpired) parked request, read without spending
    it - what the access chooser shows and what ``resume`` decides on."""

    pk: Any
    request: AuthorizationRequest
    awaiting_choice: bool
    user_id: UUID | None
    authenticated_after: Any
    #: When it was parked (its expiry less the parking lifetime).
    parked_at: Any = None
    #: ADR-075: see ``PendingAuthorization.refused_organization_id``.
    refused_organization_id: UUID | None = None

    def bound_to(self, user_id: Any) -> bool:
        """Whether ``user_id`` may act on it: anyone, for a row parked for
        sign-in (it has no person yet); only its person otherwise."""
        return self.user_id is None or str(self.user_id) == str(user_id)

    def admits_session(self, authenticated_at: float | None) -> bool:
        """``prompt=login``: whether a session that authenticated at
        ``authenticated_at`` (epoch seconds) is fresh enough to resume it."""
        if self.authenticated_after is None:
            return True
        if authenticated_at is None:
            return False
        return authenticated_at >= self.authenticated_after.timestamp()

    def signed_in_before_parking(self, authenticated_at: float | None) -> bool:
        """Whether the session resuming it was already signed in when it was
        parked - so nothing was typed for this flow. An unknown sign-in time
        counts as already signed in (the cautious answer: the person's
        preference is then applied)."""
        if self.parked_at is None:
            return False
        if authenticated_at is None:
            return True
        return authenticated_at < self.parked_at.timestamp()


def find_pending(*, token: str) -> ParkedRequest | None:
    """The live parked request for ``token``, or ``None`` - unknown, expired
    and already-spent are one answer. Spends nothing."""
    from workeasy360.platform.ecosystem.models import PendingAuthorization

    if not token:
        return None
    row = (
        PendingAuthorization.objects.select_related("integration")
        .filter(
            token_hash=hash_code(token),
            consumed_at__isnull=True,
            expires_at__gt=timezone.now(),
        )
        .first()
    )
    if row is None:
        return None
    return ParkedRequest(
        pk=row.pk,
        request=AuthorizationRequest(
            integration=row.integration,
            redirect_uri=row.redirect_uri,
            state=row.state,
            scope=tuple(s for s in row.scope.split(" ") if s),
            code_challenge=row.code_challenge,
            code_challenge_method=row.code_challenge_method,
            nonce=row.nonce,
            organization_id=row.organization_id,
        ),
        awaiting_choice=row.awaiting_choice,
        user_id=row.user_id,
        authenticated_after=row.authenticated_after,
        parked_at=row.expires_at
        - timedelta(seconds=int(settings.OIDC_PENDING_AUTHORIZATION_TTL_S)),
        refused_organization_id=row.refused_organization_id,
    )


def launch_with_organization(integration: Any, organization_id: UUID) -> str | None:
    """The product's registered launch URL with ``organization=<id>`` - the
    same address the launcher opens (``launcher.services``), from which the
    product starts its own authorization request for that organization
    (ADR-075). ``None`` when the product registered no launch URL."""
    from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

    launch_url = str(getattr(integration.manifest_obj, "launch_url", "") or "")
    if not launch_url:
        return None
    parts = urlsplit(launch_url)
    query = [
        (key, value)
        for key, value in parse_qsl(parts.query, keep_blank_values=True)
        if key != "organization"
    ]
    query.append(("organization", str(organization_id)))
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(query), ""))


def claim_pending(parked: ParkedRequest) -> bool:
    """Spend a parked request, exactly once - the same conditional UPDATE as
    ``resume_pending`` and ``redeem_code``. ``False``: someone else won."""
    from workeasy360.platform.ecosystem.models import PendingAuthorization

    with transaction.atomic():
        spent = PendingAuthorization.objects.filter(
            pk=parked.pk, consumed_at__isnull=True, expires_at__gt=timezone.now()
        ).update(consumed_at=timezone.now())
    if spent != 1:
        logger.warning("ecosystem.resume.token_replayed")
        metrics.increment("ecosystem_pending_authorization_replay_total")
    return spent == 1


def release_choice(parked: ParkedRequest) -> bool:
    """The person answered "Continue with Workeasy360": let the row be
    resumed. A conditional UPDATE, so two answers in two tabs release it
    once; the row is still spent only by ``resume``, which re-runs every
    check."""
    from workeasy360.platform.ecosystem.models import PendingAuthorization

    with transaction.atomic():
        released = PendingAuthorization.objects.filter(
            pk=parked.pk,
            awaiting_choice=True,
            consumed_at__isnull=True,
            expires_at__gt=timezone.now(),
        ).update(awaiting_choice=False)
    return released == 1


def resume_pending(*, token: str) -> AuthorizationRequest:
    """Reconstruct the parked request, exactly once.

    Single use under concurrency by the identical mechanism
    ``redeem_code`` uses - a conditional UPDATE, not a read then a write -
    so a resume link clicked twice (a doubled tab, a replayed URL) resumes
    at most once. The second attempt raises, uniformly, whether the token
    is unknown, expired or already consumed: which of those it was is not
    disclosed, for the same reason ``redeem_code``'s failures are uniform.

    Raises :class:`protocol.OAuthError` with ``invalid_request`` -
    deliberately **not** a redirectable code, because at this point the
    platform may not yet know a verified place to send the browser: an
    unknown token names no stored redirect URI at all. The caller renders
    this rather than redirecting it, exactly as ``resolve_client``'s
    failures are rendered and for the identical reason.
    """
    from workeasy360.platform.ecosystem.models import PendingAuthorization

    row = (
        PendingAuthorization.objects.select_related("integration")
        .filter(token_hash=hash_code(token))
        .first()
    )
    failure = protocol.OAuthError(
        protocol.INVALID_REQUEST,
        "This sign-in link is invalid, expired or already used. Start again "
        "from the product you were opening.",
    )
    if row is None or row.expires_at <= timezone.now() or row.awaiting_choice:
        raise failure

    with transaction.atomic():
        spent = PendingAuthorization.objects.filter(
            pk=row.pk, consumed_at__isnull=True, awaiting_choice=False
        ).update(consumed_at=timezone.now())
    if spent != 1:
        logger.warning("ecosystem.resume.token_replayed")
        metrics.increment("ecosystem_pending_authorization_replay_total")
        raise failure

    return AuthorizationRequest(
        integration=row.integration,
        redirect_uri=row.redirect_uri,
        state=row.state,
        scope=tuple(s for s in row.scope.split(" ") if s),
        code_challenge=row.code_challenge,
        code_challenge_method=row.code_challenge_method,
        nonce=row.nonce,
        organization_id=row.organization_id,
    )


def prune_expired_pending(*, older_than_seconds: int = 3600) -> int:
    """Delete pending authorizations well past expiry. Mirrors
    ``prune_expired`` below for the identical reason: these are tiny and
    short-lived, but an unbounded table is an unbounded table regardless of
    row size."""
    from workeasy360.platform.ecosystem.models import PendingAuthorization

    cutoff = timezone.now() - timedelta(seconds=older_than_seconds)
    deleted, _ = PendingAuthorization.objects.filter(expires_at__lt=cutoff).delete()
    return deleted


# --- step 10: mint --------------------------------------------------------


def facts_record(facts: SessionFacts | None) -> dict[str, Any] | None:
    """The session facts as stored on an authorization code (JSON)."""
    if facts is None:
        return None
    return {
        "client_ip": facts.client_ip,
        "authenticated_at": facts.authenticated_at,
        "password_noncompliant": facts.password_noncompliant,
    }


def facts_from_record(raw: Any) -> SessionFacts | None:
    """Stored facts back to ``SessionFacts``; anything malformed is ``None``,
    which ``resolve_subject`` judges as the least-trusted session."""
    if not isinstance(raw, dict):
        return None
    authenticated_at = raw.get("authenticated_at")
    client_ip = raw.get("client_ip")
    valid_time = authenticated_at is None or (
        isinstance(authenticated_at, int | float)
        and not isinstance(authenticated_at, bool)
    )
    if not isinstance(client_ip, str) or not valid_time:
        return None
    return SessionFacts(
        client_ip=client_ip,
        authenticated_at=float(authenticated_at)
        if authenticated_at is not None
        else None,
        password_noncompliant=raw.get("password_noncompliant") is True,
    )


def issue_code(
    request: AuthorizationRequest,
    subject: ResolvedSubject,
    *,
    sign_in_id: UUID | None = None,
) -> GrantedCode:
    """Mint a single-use code bound to everything verified above.

    The plaintext code is returned to the caller and never stored; only its
    SHA-256 goes to the database, so a dump of this table yields nothing
    redeemable - the same rule ``organizations.Invitation`` already follows.
    """
    from workeasy360.platform.ecosystem.models import AuthorizationCode

    code = secrets.token_urlsafe(CODE_BYTES)
    ttl = int(settings.OIDC_AUTHORIZATION_CODE_TTL_S)

    AuthorizationCode.objects.create(
        code_hash=hash_code(code),
        integration=request.integration,
        user_id=subject.user_id,
        organization_id=subject.organization_id,
        membership_id=subject.membership_id,
        redirect_uri=request.redirect_uri,
        scope=" ".join(request.scope),
        code_challenge=request.code_challenge,
        code_challenge_method=request.code_challenge_method,
        nonce=request.nonce,
        session_facts=facts_record(subject.facts),
        # The authorizing browser's sign-in (ADR-069). Read by the interface
        # from the session, never from the request: a product cannot choose
        # which sign-in its sessions are bound to.
        sign_in_id=sign_in_id,
        expires_at=timezone.now() + timezone.timedelta(seconds=ttl),
    )

    metrics.increment("ecosystem_authorization_codes_issued_total")
    logger.info(
        "ecosystem.authorize.granted",
        client_id=request.integration.client_id,
        product_code=request.integration.product_code,
        scope=" ".join(request.scope),
    )
    return GrantedCode(
        code=code,
        state=request.state,
        redirect_uri=request.redirect_uri,
        expires_in=ttl,
    )


# --- redemption ----------------------------------------------------------


@dataclass(frozen=True, slots=True)
class RedeemedCode:
    """A code that has just been spent, and what it authorised."""

    integration: Any
    user_id: UUID
    organization_id: UUID
    membership_id: UUID
    scope: tuple[str, ...]
    nonce: str
    #: ``auth_time`` for the ID token: when the authorizing session signed in.
    auth_time: int | None = None
    #: The authorizing sign-in (ADR-069), when the code recorded one.
    sign_in_id: UUID | None = None


def redeem_code(
    *, code: str, client: Any, redirect_uri: str, code_verifier: str
) -> RedeemedCode:
    """Spend a code exactly once, or raise ``invalid_grant``.

    **Single use under concurrency** is the whole point of the shape below.
    The spend is a conditional UPDATE:

        UPDATE ... SET redeemed_at = now WHERE id = %s AND redeemed_at IS NULL

    PostgreSQL applies that atomically, so of two concurrent redemptions of
    the same code exactly one sees ``rowcount == 1``. A read-then-write, even
    inside a transaction, would let both reads see ``redeemed_at IS NULL``
    under READ COMMITTED and issue two tokens for one authorization. A
    ``SELECT FOR UPDATE`` would also work and would additionally serialise
    every redemption on the row; the conditional update needs no lock at all.

    Every check produces the same ``invalid_grant``. Distinguishing "expired"
    from "already used" from "wrong client" would tell an attacker holding a
    stolen code which part of their attempt was wrong. That uniformity extends
    to the subject re-validation below: the product learns that the grant is
    no longer usable and restarts the flow, at which point the *authorization*
    endpoint tells it precisely why, redirectably, where its client library
    can render the right call to action.

    **Re-validation happens before the spend, not after.** If the entitlement
    read is momentarily unavailable the exception propagates, the endpoint
    answers 503, and the code is still live for the product's retry. Spending
    first would burn a legitimate user's authorization on a database blip and
    make them sign in again.
    """
    from workeasy360.platform.ecosystem.models import AuthorizationCode

    failure = _invalid_grant()

    row = (
        AuthorizationCode.objects.select_related("integration")
        .filter(code_hash=hash_code(code))
        .first()
    )
    if row is None:
        raise failure

    # Bound to the client that requested it. This is the check that stops
    # Books exchanging a code minted for CRM, even with a valid Books
    # credential and a stolen code.
    if row.integration_id != client.integration.id:
        logger.warning(
            "ecosystem.token.cross_client_redemption",
            presenting_product=client.product_code,
            issued_product=row.integration.product_code,
        )
        metrics.increment("ecosystem_cross_client_redemption_total")
        raise failure

    # Bound to the exact redirect URI it was issued against (RFC 6749
    # section 4.1.3). Without it, a code obtained via one registered callback
    # could be completed against another.
    if not _constant_time_equals(row.redirect_uri, redirect_uri):
        raise failure

    if not _verifier_matches(row.code_challenge, code_verifier):
        metrics.increment("ecosystem_pkce_failures_total")
        raise failure

    if row.expires_at <= timezone.now():
        raise failure

    # The three live-state checks, re-asked rather than inherited from the
    # code. See this module's docstring; the code is a record of a decision,
    # not a licence to skip making it again.
    _revalidate_subject(row)

    # ADR-075: the sign-in that authorized must still be open. A code minted
    # in the moment before "sign out of this device" or "sign out everywhere"
    # would otherwise open a product session no logout ever covers.
    if row.sign_in_id is not None:
        from workeasy360.platform.identity.selectors import sign_in_is_live

        if not sign_in_is_live(row.user_id, row.sign_in_id):
            logger.warning(
                "ecosystem.token.sign_in_ended",
                product_code=row.integration.product_code,
            )
            metrics.increment("ecosystem_code_sign_in_ended_total")
            raise failure

    with transaction.atomic():
        spent = AuthorizationCode.objects.filter(
            pk=row.pk, redeemed_at__isnull=True
        ).update(redeemed_at=timezone.now())

    if spent != 1:
        # The code was already redeemed - possibly a replay, possibly the
        # loser of a genuine race. Either way it is a security-relevant
        # event: a legitimate client never redeems twice.
        logger.warning(
            "ecosystem.token.code_replayed",
            product_code=row.integration.product_code,
        )
        metrics.increment("ecosystem_code_replay_total")
        raise failure

    facts = facts_from_record(row.session_facts)
    return RedeemedCode(
        integration=row.integration,
        user_id=row.user_id,
        organization_id=row.organization_id,
        membership_id=row.membership_id,
        scope=tuple(s for s in row.scope.split(" ") if s),
        nonce=row.nonce,
        auth_time=(
            int(facts.authenticated_at)
            if facts is not None and facts.authenticated_at is not None
            else None
        ),
        sign_in_id=row.sign_in_id,
    )


def _invalid_grant() -> protocol.OAuthError:
    """The one failure every redemption path produces.

    A function rather than a constant because an ``OAuthError`` carries
    mutable-ish state (``headers``) and a shared instance raised from two
    places is one object appearing in two tracebacks. One description, one
    code, no way for two call sites to phrase it differently - which is the
    property that stops this endpoint becoming an oracle.
    """
    return protocol.OAuthError(
        protocol.INVALID_GRANT,
        "The authorization code is invalid, expired or already used.",
    )


def _revalidate_subject(row: Any) -> None:
    """Re-ask the three live-state questions the code only *recorded*.

    Membership, organization status, entitlement and (for a per-seat product)
    the seat itself were all true when the code was minted. They are re-read
    here because the code outlives the answer: up to sixty seconds separate
    the redirect from the exchange, and an operator who revokes a membership
    - or unassigns a seat - inside that window is entitled to expect that no
    new token is issued afterwards.

    The same three functions the authorization endpoint calls, deliberately -
    a second implementation of "is this person still allowed in?" is a second
    place for a rule to be forgotten, and the rule that gets forgotten is
    always the one about soft deletion.

    Failures become ``invalid_grant``. The specific reason goes to the
    security log, not to the caller: it is disclosed properly at the
    authorization endpoint, redirectably, when the product restarts the flow.

    Anything that is *not* an ``OAuthError`` - the database is unreachable,
    the entitlement snapshot cannot be read - propagates untouched, so the
    endpoint answers 503 rather than telling a paying customer their grant
    was bad. A platform failure is never reported as a denial.
    """
    try:
        subject = resolve_subject(
            user_id=row.user_id,
            organization_id=row.organization_id,
            # The access policy's session facts (sign-in time, the browser's
            # address) are carried from the code, not re-read: the browser
            # session is not present at the token endpoint. Before Phase 12 none
            # were passed here, so the live policy judged a least-trusted
            # session and every organization that required an IP allow-list or
            # a session age failed every product sign-in at this step with
            # invalid_grant. The policy itself is still re-read live:
            # tightened inside the code's lifetime, it still refuses.
            facts=facts_from_record(row.session_facts),
        )
        require_entitlement(subject, row.integration.product_code)
        require_seat(subject, row.integration.product_code)
    except protocol.OAuthError as denial:
        logger.warning(
            "ecosystem.token.subject_no_longer_valid",
            product_code=row.integration.product_code,
            reason=denial.error,
        )
        metrics.increment(
            "ecosystem_code_revalidation_failures_total", reason=denial.error
        )
        raise _invalid_grant() from None


def _constant_time_equals(expected: str, candidate: str) -> bool:
    """Compare two strings in constant time, whatever bytes they contain.

    ``hmac.compare_digest`` raises ``TypeError`` on ``str`` arguments holding
    any non-ASCII character, and both operands here come off the wire: a
    ``redirect_uri`` in a form post and a ``code_challenge`` in a query
    string. Passing them straight in turns "this request is malformed" into
    an unhandled exception - a 503 with a stack trace in the error log and a
    token-issuance failure on the dashboard, for input the endpoint should
    simply refuse. Encoding first keeps the comparison constant time and
    makes every input representable.
    """
    return hmac.compare_digest(expected.encode("utf-8"), candidate.encode("utf-8"))


def _verifier_matches(challenge: str, verifier: str) -> bool:
    """RFC 7636 section 4.6: BASE64URL(SHA256(verifier)) == challenge.

    Length-checked first, because a client that sent a 4-character verifier
    has weakened its own protection to something guessable and should be told
    its request is invalid rather than have it silently accepted.
    """
    if not (MIN_VERIFIER_LENGTH <= len(verifier) <= MAX_VERIFIER_LENGTH):
        return False
    digest = hashlib.sha256(verifier.encode("ascii", errors="ignore")).digest()
    expected = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    # Constant time. The comparison is against a value an attacker chose, and
    # a byte-by-byte early exit is measurable across enough requests.
    return _constant_time_equals(expected, challenge)


def hash_code(code: str) -> str:
    """SHA-256 of an authorization code, hex.

    Not a slow hash: the code is 256 bits of entropy with a 60-second life,
    so there is nothing to brute force and a work factor would only slow the
    token endpoint down. Hashed at all so that a database dump yields no
    redeemable credential.
    """
    return hashlib.sha256(code.encode("utf-8")).hexdigest()


def prune_expired(*, older_than_seconds: int = 3600) -> int:
    """Delete spent and expired codes. Returns how many went.

    Codes are worthless the moment they expire, and a table that only grows
    is a table that eventually makes the redemption lookup slow. Retained
    briefly past expiry so that a replay attempt still finds the row and is
    logged as a replay rather than as an unknown code.
    """
    from workeasy360.platform.ecosystem.models import AuthorizationCode

    cutoff = timezone.now() - timezone.timedelta(seconds=older_than_seconds)
    deleted, _ = AuthorizationCode.objects.filter(expires_at__lt=cutoff).delete()
    return int(deleted)
