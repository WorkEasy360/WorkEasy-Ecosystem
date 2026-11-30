"""HTTP adapters for platform authentication and the organization chooser
(Tasks 4, 5). Not under the tenant path shape - reached before any
organization is selected, which is the whole point of existing.

**CSRF.** Login is the one write in this module that is genuinely
unauthenticated when it starts, and it still goes through the ordinary CSRF
middleware rather than being exempted - exempting it would be the actual
hole, since a forged cross-site login POST that authenticates the
*attacker's* account into the victim's browser is a session-fixation-
adjacent attack CSRF protection exists to prevent regardless of which side
starts unauthenticated.

The double-submit cookie, though, does **not** appear on its own here the
way it would on a template-rendered site: Django's ``CsrfViewMiddleware``
only issues it when something in the request cycle calls
``get_token()`` - normally ``{% csrf_token %}`` in a template, which a JSON
API never renders. ``session_view`` is therefore decorated with
``@ensure_csrf_cookie``: it is the endpoint the frontend shell calls on
every load to answer "is a session live", so it doubles as the point that
guarantees the cookie exists before the browser could ever need to submit
one back on ``login_view``.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any

from django.conf import settings
from django.contrib.auth import login as django_login
from django.contrib.auth import logout as django_logout
from django.http import HttpRequest, HttpResponse, JsonResponse
from django.views.decorators.csrf import csrf_exempt, ensure_csrf_cookie
from django.views.decorators.http import require_http_methods

from workeasy360.contracts.errors import OrganizationValidationError
from workeasy360.contracts.values import json_input
from workeasy360.platform.identity.middleware import SESSION_EPOCH_KEY
from workeasy360.platform.identity.services import LoginOutcome, authenticate
from workeasy360.platform.observability import throttle
from workeasy360.platform.observability.client_ip import client_ip, rate_limit_identity
from workeasy360.platform.observability.logging import get_logger
from workeasy360.platform.observability.metrics import metrics

logger = get_logger(__name__)

#: Cache-key namespace, distinct from the ecosystem limiter's so the two
#: cannot collide on a bucket name.
_KEY_PREFIX = "w360:auth:rl:"


@require_http_methods(["POST"])
def login_view(request: HttpRequest) -> JsonResponse:
    """Authenticate and establish a session (Task 4).

    **Throttled on two keys, and both are needed.** The per-account lockout
    in ``platform.identity.services`` stops a password list being worked
    through against one person, but it cannot see one password sprayed
    across a thousand accounts, and it is itself a denial-of-service lever -
    ten wrong guesses lock a real user out for fifteen minutes, so anything
    that reaches the lockout at will can keep a chosen account locked
    indefinitely. The per-address bucket is also the CPU guard: Argon2id is
    deliberately memory-hard, and Django hashes a dummy password even for an
    unknown email (its own timing-attack defence), so an unthrottled login
    endpoint is a workload anyone on the internet can schedule.
    """
    body = _body(request)
    email = str(body.get("email") or "")
    password = str(body.get("password") or "")

    limited = _throttle_login(request, email)
    if limited is not None:
        return limited

    outcome: LoginOutcome = authenticate(email, password)
    if not outcome.success:
        metrics.increment("identity_login_failures_total", reason=outcome.reason)
        if outcome.subject_id is not None:
            # The account holder's own trail: someone tried their account.
            from workeasy360.platform.identity.account import record_account_event
            from workeasy360.platform.identity.models import AccountEvent

            where = connection_facts(request)
            record_account_event(
                outcome.subject_id,
                AccountEvent.Kind.SIGN_IN_FAILED,
                reason=outcome.reason,
                ip_prefix=where["ip_prefix"],
                device_label=where["device_label"],
            )
        return JsonResponse({"code": outcome.reason}, status=401)

    user = outcome.user
    from workeasy360.platform.identity import two_step

    if two_step.is_enabled(user.id):
        # ADR-075: the password was right; the session waits for the code.
        # What this step learnt travels with the challenge - never the password.
        remember = body.get("remember")
        challenge = two_step.open_challenge(
            user,
            auth_state={
                "remember": remember if isinstance(remember, bool) else None,
                "noncompliant": noncompliant_organizations(user, password),
            },
        )
        metrics.increment("identity_login_two_step_required_total")
        return JsonResponse(
            {
                "code": "two_step_required",
                "challenge": challenge,
                "detail": "Enter the 6-digit code from your authenticator app.",
            },
            status=401,
        )
    establish_session(request, user, password=password)
    _after_sign_in(request, user)
    _apply_remember_me(request, body.get("remember"))

    metrics.increment("identity_login_success_total")
    return JsonResponse(
        {"user_id": str(user.id), "email": user.email, "name": user.full_name}
    )


@require_http_methods(["POST"])
def login_two_step_view(request: HttpRequest) -> JsonResponse:
    """The second half of a sign-in with two-step verification on (ADR-075):
    the challenge from ``login_view`` and a code from the authenticator app
    (or a recovery code). Answers exactly what a successful ``login_view``
    does. CSRF-protected like the password step."""
    from workeasy360.interfaces.api.v1.control_plane_http import (
        failures_exhausted,
        limited,
        spend_failure,
    )
    from workeasy360.platform.identity import two_step

    body = _body(request)
    token = body.get("challenge")
    owner = two_step.challenge_user(token)
    blocked = limited(request, "two_step_login", user=owner)
    if blocked is not None:
        return blocked
    # The day's budget counts wrong codes only: a person who signs in many
    # times a day with the right code is never locked out (ADR-075 review L-2).
    blocked = failures_exhausted("two_step_login_daily", user=owner)
    if blocked is not None:
        return blocked
    from workeasy360.contracts.errors import TwoStepCodeInvalid

    try:
        passed = two_step.pass_challenge(token, body.get("code"))
    except TwoStepCodeInvalid:
        if owner is not None:
            from workeasy360.platform.administration import account_security

            spend_failure("two_step_login_daily", user=owner)
            where = connection_facts(request)
            account_security.two_step_code_refused(
                owner, ip_prefix=where["ip_prefix"], device_label=where["device_label"]
            )
        raise
    user = passed.user
    establish_session(
        request,
        user,
        password="",
        noncompliant=list(passed.auth_state.get("noncompliant") or []),
        second_factor_checked=True,
    )
    where = connection_facts(request)
    if passed.used == "recovery_code":
        from workeasy360.platform.administration import account_security

        account_security.recovery_code_spent_at_sign_in(
            user, ip_prefix=where["ip_prefix"], device_label=where["device_label"]
        )
    _after_sign_in(request, user)
    _apply_remember_me(request, passed.auth_state.get("remember"))
    metrics.increment("identity_login_success_total")
    return JsonResponse(
        {"user_id": str(user.id), "email": user.email, "name": user.full_name}
    )


def _after_sign_in(request: HttpRequest, user: Any) -> None:
    """What follows every interactive sign-in: the staff audit entry and the
    new-device alert (ADR-075). Neither can fail the sign-in."""
    where = connection_facts(request)
    if user.is_staff:
        from workeasy360.platform.administration.staff_users import record_staff_session

        record_staff_session(user, signed_in=True, where=where)
    from workeasy360.platform.administration import account_security

    account_security.alert_if_new_device(
        user, ip_prefix=where["ip_prefix"], device_label=where["device_label"]
    )


def noncompliant_organizations(user: Any, password: str) -> list[str]:
    """The organizations whose password minimum ``password`` falls short of -
    judged now, while the password is in hand (it is never available again)."""
    from workeasy360.contracts.values.access_policy import password_meets
    from workeasy360.platform.organizations.selectors import (
        password_min_lengths_for_user,
    )

    return [
        organization_id
        for organization_id, minimum in password_min_lengths_for_user(user.id).items()
        if not password_meets(password, min_length=minimum)
    ]


def _apply_remember_me(request: HttpRequest, remember: Any) -> None:
    """The Admin and Partner sign-ins' "Remember me": how long this browser keeps
    the session (the Partner sign-in's since 2026-11-11, for anyone who signs in).

    Ticked: a persistent cookie and a longer idle window. Unticked: the cookie
    ends with the browser, and the normal idle window still applies on the
    server. Not sent at all (the customer and product sign-in forms, any older
    client): nothing changes. ``SESSION_ABSOLUTE_TIMEOUT`` caps every one of
    these, because it is enforced from the row's ``created_at`` whatever the
    cookie says.
    """
    if remember is True:
        request.session.set_expiry(settings.SESSION_REMEMBER_ME_AGE)
    elif remember is False:
        request.session.set_expiry(0)


def connection_facts(request: HttpRequest) -> dict[str, str]:
    """The coarse network and device a request came from - what the security
    trail and the session list record (``platform.identity.devices``)."""
    from workeasy360.platform.identity.devices import device_label, network_prefix

    return {
        "ip_prefix": network_prefix(client_ip(request)),
        "device_label": device_label(request.META.get("HTTP_USER_AGENT")),
    }


def establish_session(
    request: HttpRequest,
    user: Any,
    *,
    password: str,
    noncompliant: list[str] | None = None,
    second_factor_checked: bool = False,
) -> None:
    """Sign ``user`` in on this request's session - the one place a session
    is established (the login form and an accepted invitation both use it).

    ``password`` is the one just verified or set; it is used here, once, to
    judge which organizations' password policies it falls short of, and is
    never stored - only the list of those organizations is.
    """
    import time
    import uuid

    from django.contrib.auth import SESSION_KEY

    from workeasy360.contracts.values.access_policy import password_meets

    # Who was signed in on this browser session before, and under which
    # sign-in (ADR-044: re-authentication for ``prompt=login``, and a
    # different person signing in) - read before django_login flushes it.
    # ADR-075, the safety net: whatever path got here, an account with
    # two-step verification on is signed in only after its code.
    from workeasy360.platform.identity import handoff, two_step
    from workeasy360.platform.identity.account import record_sign_in
    from workeasy360.platform.identity.sessions import (
        SESSION_DEVICE_KEY,
        SESSION_IP_PREFIX_KEY,
        SESSION_SIGN_IN_ID_KEY,
    )
    from workeasy360.platform.organizations.selectors import (
        password_min_lengths_for_user,
    )
    from workeasy360.platform.tenancy.resolution import (
        SESSION_AUTHENTICATED_AT_KEY,
        SESSION_PASSWORD_NONCOMPLIANT_KEY,
    )

    if not second_factor_checked and two_step.is_enabled(user.pk):
        from workeasy360.contracts.errors import TwoStepChallengeExpired

        raise TwoStepChallengeExpired("Sign in with your password and your code.")

    previous_user = request.session.get(SESSION_KEY)
    previous_sign_in = request.session.get(SESSION_SIGN_IN_ID_KEY)

    # django_login rotates the session key (CVE-class session fixation) -
    # Django does this internally on every call, which is why the session
    # must be established *here*, once, rather than the frontend merely
    # trusting that authenticate() succeeded.
    django_login(request, user, backend="django.contrib.auth.backends.ModelBackend")
    request.session[SESSION_EPOCH_KEY] = user.session_epoch
    where = connection_facts(request)
    request.session[SESSION_IP_PREFIX_KEY] = where["ip_prefix"]
    request.session[SESSION_DEVICE_KEY] = where["device_label"]
    request.session[SESSION_AUTHENTICATED_AT_KEY] = time.time()
    # One id per password sign-in, inherited by every portal session handed
    # off from it, so signing out of any of them ends all of them (ADR-043).
    #
    # ADR-044: the same person re-entering their password (a product asked
    # for ``prompt=login``) continues the same sign-in - otherwise signing out
    # on one portal would leave this re-authenticated session behind. A
    # *different* person signing in over someone's session ends every session
    # of that previous sign-in (each portal's), so two people's sessions never
    # coexist in one browser.
    same_person = previous_user is not None and str(previous_user) == str(user.pk)
    if same_person and previous_sign_in:
        request.session[SESSION_SIGN_IN_ID_KEY] = previous_sign_in
    else:
        if previous_user is not None and previous_sign_in:
            from workeasy360.contracts.ports.sign_ins import REASON_ACCOUNT_SWITCHED

            handoff.end_sign_in(
                previous_user, previous_sign_in, reason=REASON_ACCOUNT_SWITCHED
            )
        request.session[SESSION_SIGN_IN_ID_KEY] = uuid.uuid4().hex
    # ADR-075: after a two-step code the password is long gone; the password
    # step judged it and passed the answer on.
    request.session[SESSION_PASSWORD_NONCOMPLIANT_KEY] = (
        list(noncompliant)
        if noncompliant is not None
        else [
            organization_id
            for organization_id, minimum in password_min_lengths_for_user(user.id).items()
            if not password_meets(password, min_length=minimum)
        ]
    )
    record_sign_in(user, ip_prefix=where["ip_prefix"], device_label=where["device_label"])


def _throttle_login(request: HttpRequest, email: str) -> JsonResponse | None:
    """Count this attempt against both buckets; return a 429 if either is
    exhausted, otherwise ``None``.

    Counted **before** credentials are examined, so that the expensive part
    never runs for a caller who is already over the limit - the whole point
    of the address bucket.

    The account key is a hash of the normalised email, never the email
    itself: cache keys reach Redis, Redis reaches backups and dashboards,
    and an address is PII (12-security.md section 5). A hash buckets
    identically without storing who was throttled.
    """
    from workeasy360.platform.identity.email import normalize_email

    limits = getattr(settings, "AUTH_RATE_LIMITS", {})
    address = rate_limit_identity(client_ip(request))
    account = hashlib.sha256(normalize_email(email or "").encode("utf-8")).hexdigest()

    for bucket, identity in (("login_ip", address), ("login_account", account)):
        limit, window = limits.get(bucket, (0, 60))
        limit, window = int(limit), max(1, int(window))
        if limit <= 0:
            continue
        key = f"{_KEY_PREFIX}{bucket}:{identity}:{throttle.window_slot(window)}"
        if throttle.hit(key, window) <= limit:
            continue

        retry_after = throttle.retry_after(window)
        metrics.increment("identity_login_throttled_total", bucket=bucket)
        # Bucket only - never the address or the account hash. Metric labels
        # are cardinality-bounded (FORBIDDEN_LABELS); who was throttled
        # belongs in the log line below.
        logger.warning("identity.login.throttled", bucket=bucket, limit=limit)
        response = JsonResponse(
            {
                "code": "rate_limited",
                "detail": "Too many sign-in attempts. Try again shortly.",
            },
            status=429,
        )
        response["Retry-After"] = str(retry_after)
        return response
    return None


@require_http_methods(["POST"])
def logout_view(request: HttpRequest) -> JsonResponse:
    """End the session - and every other session of the same sign-in: the
    central sign-in host's and each portal's (ADR-043), so signing out of the
    customer portal leaves no elevated Super Admin session behind on another
    host. Idempotent - logging out twice is not an error."""
    sign_out(request)
    return JsonResponse({"ok": True})


# --- Switch Account (ADR-066) -------------------------------------------------

#: How long the hand-over to the central sign-in host lives: one redirect.
SWITCH_HANDLE_MAX_AGE_S = 120
_SWITCH_SALT = "workeasy360.identity.switch_account"


def _switched_login(portal: str) -> str:
    from workeasy360.contracts.values import portals
    from workeasy360.platform.identity import portals as portal_links

    if portal not in portals.ACCOUNT_PORTALS:
        portal = portals.APP
    # ADR-071: the next sign-in is on WorkEasy360 Accounts when it hosts it.
    return f"{portal_links.identity_url(portal)}/login?switched=1"


@require_http_methods(["POST"])
def switch_account_view(request: HttpRequest) -> JsonResponse:
    """Switch Account: sign out of this portal and of the central product
    sign-in, then sign in as someone else (the unified-login brief 5.3, 16C).

    Each portal signs in on its own host (ADR-059), so signing out here leaves
    the ``auth.`` session - the one products are signed in with - untouched:
    the next product would still open as the previous person. So in
    multi-portal mode the answer is the central sign-in host's
    ``/switch-account`` page, carrying a signed hand-over in the URL fragment
    (never sent to a server by the browser) that names only who is switching.
    That page ends the ``auth.`` session only if it belongs to the same person
    (:func:`switch_account_finish_view`) - so no other site can sign anyone out
    with it - then opens this portal's sign-in page. Session + CSRF, like
    every session write; idempotent."""
    from workeasy360.interfaces.api.v1.control_plane_http import limited
    from workeasy360.platform.identity import portals as portal_links

    portal = portal_links.request_portal(request)
    target = _switched_login(portal)
    user = getattr(request, "user", None)
    if user is None or not user.is_authenticated:
        return JsonResponse({"redirect_url": target})
    blocked = limited(request, "switch_account", user=user)
    if blocked is not None:
        return blocked
    if portal_links.enabled():
        from urllib.parse import urlencode

        from django.core import signing

        handle = signing.dumps({"u": str(user.pk), "p": portal}, salt=_SWITCH_SALT)
        target = (
            f"{portal_links.auth_url()}/switch-account#{urlencode({'handle': handle})}"
        )
    sign_out(request)
    logger.info("identity.switch_account.started", portal=portal)
    metrics.increment("identity_switch_account_total", step="started")
    return JsonResponse({"redirect_url": target})


@require_http_methods(["POST"])
def switch_account_finish_view(request: HttpRequest) -> JsonResponse:
    """The central sign-in host's half of Switch Account: end this host's
    session when - and only when - it belongs to the person the hand-over
    names, then send the browser to the sign-in page of the portal the switch
    started on. Every other case (no session, someone else's session, an
    expired or forged hand-over) changes nothing and answers the same, so the
    endpoint is neither an oracle nor a way to sign a stranger out."""
    from django.core import signing

    from workeasy360.interfaces.api.v1.control_plane_http import limited

    blocked = limited(request, "switch_account")
    if blocked is not None:
        return blocked
    try:
        body = json_input.loads(request.body or b"{}")
    except (ValueError, UnicodeDecodeError):
        body = {}
    raw = body.get("handle") if isinstance(body, dict) else None
    named: dict[str, Any] = {}
    if isinstance(raw, str) and 0 < len(raw) <= 512:
        try:
            loaded = signing.loads(
                raw, salt=_SWITCH_SALT, max_age=SWITCH_HANDLE_MAX_AGE_S
            )
        except signing.BadSignature:
            loaded = None
        if isinstance(loaded, dict):
            named = loaded
    user = getattr(request, "user", None)
    ended = bool(
        named
        and user is not None
        and user.is_authenticated
        and str(user.pk) == str(named.get("u") or "")
    )
    if ended:
        sign_out(request)
    metrics.increment(
        "identity_switch_account_total", step="central_ended" if ended else "central_kept"
    )
    return JsonResponse({"redirect_url": _switched_login(str(named.get("p") or ""))})


def sign_out(request: HttpRequest) -> None:
    """The one sign-out: this session and every other session of the same
    sign-in (ADR-043). Also what the access chooser's "use another account"
    and a product's "sign out of Workeasy360 too" do (ADR-044)."""
    from workeasy360.interfaces.api.guest_session import guest_session_id
    from workeasy360.platform.identity import handoff
    from workeasy360.platform.identity.sessions import SESSION_SIGN_IN_ID_KEY

    user = getattr(request, "user", None)
    marker = guest_session_id(request)
    if user is not None and user.is_authenticated and marker is not None:
        # A session opened by Login as Guest (ADR-062) shares the Admin's sign-in
        # id, so that signing out of the Admin ends it. Signing out of *it* ends
        # that guest view and this session only - never the Admin's own session
        # (ADR-059: a portal's sign-out is that portal's).
        _end_guest_session(user, marker)
        django_logout(request)
        return
    if user is not None and user.is_authenticated:
        if user.is_staff:
            from workeasy360.platform.administration.staff_users import (
                record_staff_session,
            )

            record_staff_session(user, signed_in=False, where=connection_facts(request))
            _end_guest_view(request, user)
        handoff.end_sign_in(user.id, request.session.get(SESSION_SIGN_IN_ID_KEY))
    django_logout(request)


def _end_guest_session(user: Any, marker: str) -> None:
    """Signing out of a guest-only session: its guest view ends, recorded as
    ``signed_out``. Never blocks the sign-out."""
    from workeasy360.commercial.partners import guest
    from workeasy360.platform.authz.control_plane import platform_context

    try:
        guest.end_session(
            platform_context(user_id=user.id), marker, end_reason="signed_out"
        )
    except Exception:  # the sign-out itself must still happen
        logger.warning("identity.sign_out.guest_session_end_failed", exc_info=True)


def _end_guest_view(request: HttpRequest, user: Any) -> None:
    """Signing out ends a guest view of the sign-in, recorded like "Exit guest
    session" (the partner's Activity shows it ended). Never blocks sign-out."""
    from workeasy360.commercial.partners import guest
    from workeasy360.platform.authz.control_plane import platform_context
    from workeasy360.platform.identity.sessions import SESSION_SIGN_IN_ID_KEY

    try:
        guest.end(
            platform_context(user_id=user.id),
            request.session.get(SESSION_SIGN_IN_ID_KEY),
            end_reason="signed_out",
        )
    except Exception:  # the sign-out itself must still happen
        logger.warning("identity.sign_out.guest_view_end_failed", exc_info=True)


def _handed_off_keys() -> tuple[str, ...]:
    """What a portal session inherits from the sign-in it was handed off
    from: never more elevated, never elevated for longer (ADR-043)."""
    from workeasy360.platform.identity.sessions import SESSION_SIGN_IN_ID_KEY
    from workeasy360.platform.tenancy.resolution import (
        SESSION_AUTHENTICATED_AT_KEY,
        SESSION_PASSWORD_NONCOMPLIANT_KEY,
    )

    return (
        SESSION_AUTHENTICATED_AT_KEY,
        SESSION_PASSWORD_NONCOMPLIANT_KEY,
        SESSION_SIGN_IN_ID_KEY,
    )


def _refused(code: str, status: int) -> JsonResponse:
    return JsonResponse({"code": code}, status=status)


def _store_signs_in_through_accounts() -> bool:
    """ADR-073: the Store has its own host and WorkEasy360 Accounts hosts
    identity (ADR-071) - then, and only then, the Store's sign-in is Accounts'
    hand-off. Otherwise (production today) the Store signs in itself (ADR-065)."""
    from workeasy360.platform.identity import portals as identity_portals

    return identity_portals.accounts_identity() and identity_portals.store_enabled()


def _guest_hand_off(request: HttpRequest) -> Any | None:
    """This sign-in's live guest view, if the staff member may still hold it
    (the guest permission in force). ``None`` otherwise. The hand-off is kept,
    not used (ADR-059); Login as Guest enters through ``guest_enter_view``."""
    from workeasy360.commercial.partners import guest
    from workeasy360.contracts.errors import AccessPolicyDenied, PermissionDenied
    from workeasy360.interfaces.api.v1.control_plane_http import staff_context
    from workeasy360.platform.authz import services as authz
    from workeasy360.platform.identity.sessions import SESSION_SIGN_IN_ID_KEY

    user = request.user
    if not user.is_staff:
        return None
    view = guest.current(user.id, request.session.get(SESSION_SIGN_IN_ID_KEY))
    if view is None:
        return None
    try:
        authz.require(staff_context(request), guest.STAFF_GUEST)
    except (PermissionDenied, AccessPolicyDenied):
        return None
    return view


@require_http_methods(["POST"])
def handoff_view(request: HttpRequest) -> JsonResponse:
    """Hand this sign-in to one portal (ADR-043): ``{mode, next, state}`` ->
    ``{redirect_url}``, a one-time code in the URL *fragment* of that portal's
    ``/auth/continue``.

    ``mode`` is the sign-in page's navigation intent and grants nothing: the
    account must be allowed into that portal - **live** StaffGrants for the
    Super Admin portal, an active partner membership for the Partner portal, or, for a staff member
    without one, a live guest view of this sign-in (Guest login) with the
    staff partner view grant - and the portal checks
    again on every request. A guest-only partner session is weaker than the
    sign-in it came from: it ends when the guest
    view does (``SESSION_GUEST_UNTIL_KEY``). ``next`` is only a path, validated against that
    portal's allowlist; the origin always comes from configuration.
    """
    from workeasy360.contracts.values import portals
    from workeasy360.platform.identity import handoff
    from workeasy360.platform.identity.sessions import session_public_id

    if not settings.PORTALS_ENABLED:
        return _refused("not_found", 404)
    user = getattr(request, "user", None)
    if user is None or not user.is_authenticated:
        return _refused("login_required", 401)
    limited = _throttle(request, "handoff_issue", str(user.id))
    if limited is not None:
        return limited

    body = _body(request)
    mode = str(body.get("mode") or "")
    portal = portals.MODE_TO_PORTAL.get(mode)
    if mode == portals.STORE_HANDOFF_MODE and _store_signs_in_through_accounts():
        # ADR-073: the Store's sign-in, done on Accounts - any account the Store
        # serves (the same customers as User Admin); the Store re-checks every
        # request, as every portal does.
        portal = portals.STORE
    state = body.get("state")
    if portal is None or not handoff.valid_state(state):
        return _refused("handoff_invalid", 400)

    consoles = _consoles(user)
    if portal == portals.ADMIN and not consoles["staff"]:
        # A password sign-in opens the admin portal (owner decision
        # 2026-10-24).
        return _refused("portal_access_denied", 403)
    guest_view: Any | None = None
    if portal == portals.PARTNER and not consoles["partner"]:
        # A staff member's Guest login (commercial.partners.guest) is the
        # other way in: a live guest view of *this* sign-in, which only a
        # staff member with the manage grant and a
        # reason could start - and the staff view grant is checked again now. It opens a session and nothing else:
        # every partner request is authorized again, read-only (guest_context).
        guest_view = _guest_hand_off(request)
        if guest_view is None:
            return _refused("portal_access_denied", 403)

    source = session_public_id(request.session)
    if source is None:
        return _refused("login_required", 401)
    # A sign-in from before sign-in ids existed gets one now, so the portal
    # session joins it and signing out ends both (final audit).
    from workeasy360.platform.identity.sessions import SESSION_SIGN_IN_ID_KEY

    if not request.session.get(SESSION_SIGN_IN_ID_KEY):
        import uuid

        request.session[SESSION_SIGN_IN_ID_KEY] = uuid.uuid4().hex
    origin = settings.W360_PORTAL_ORIGINS[portal]
    keys = _handed_off_keys()
    auth_state = {k: request.session[k] for k in keys if k in request.session}
    if guest_view is not None:
        from workeasy360.platform.identity.sessions import (
            SESSION_GUEST_SESSION_KEY,
            SESSION_GUEST_UNTIL_KEY,
        )

        auth_state[SESSION_GUEST_UNTIL_KEY] = int(guest_view.expires_at.timestamp())
        auth_state[SESSION_GUEST_SESSION_KEY] = str(guest_view.id)
    code = handoff.issue(
        user=user,
        portal=portal,
        target_origin=origin,
        next_path=portals.safe_next(portal, body.get("next")),
        state=str(state),
        source_session=source,
        auth_state=auth_state,
    )
    metrics.increment("identity_portal_handoffs_total", portal=portal, result="issued")
    response = JsonResponse({"redirect_url": f"{origin}/auth/continue#code={code}"})
    response["Cache-Control"] = "no-store"
    return response


@require_http_methods(["POST"])
def handoff_redeem_view(request: HttpRequest) -> JsonResponse:
    """Redeem a hand-off code on the portal it was issued for, establishing
    that portal's own host-only session (ADR-043).

    Refused - one answer for every reason - unless the code is unspent and
    unexpired, this request's host is the code's portal, the portal's binding
    cookie matches the ``state`` the code was issued with, the account is
    still active and not signed out everywhere since, and the sign-in the code
    came from is still live.
    """
    from workeasy360.contracts.values import portals
    from workeasy360.platform.identity import handoff
    from workeasy360.platform.identity.sessions import (
        SESSION_DEVICE_KEY,
        SESSION_IP_PREFIX_KEY,
    )

    if not settings.PORTALS_ENABLED:
        return _refused("not_found", 404)
    limited = _throttle(
        request, "handoff_redeem_ip", rate_limit_identity(client_ip(request))
    )
    if limited is not None:
        return limited

    host = request.get_host().lower()
    destination = portals.portal_for_host(host, settings.W360_PORTAL_ORIGINS)
    if destination not in portals.DESTINATIONS and not (
        destination == portals.STORE and _store_signs_in_through_accounts()
    ):
        return _refused("not_found", 404)
    body = _body(request)
    redemption = handoff.redeem(
        code=body.get("code"),
        state=request.COOKIES.get(settings.PORTAL_STATE_COOKIE_NAME, ""),
        host=host,
    )
    if redemption is None:
        metrics.increment(
            "identity_portal_handoffs_total", portal="unknown", result="refused"
        )
        response = _refused("handoff_invalid", 400)
        _clear_state_cookie(response)
        return response

    user = redemption.user
    # Rotates the key (session fixation) - and flushes a session that
    # belonged to anyone else on this host.
    django_login(request, user, backend="django.contrib.auth.backends.ModelBackend")
    request.session[SESSION_EPOCH_KEY] = user.session_epoch
    from workeasy360.platform.identity.sessions import (
        SESSION_GUEST_SESSION_KEY,
        SESSION_GUEST_UNTIL_KEY,
    )

    allowed = {*_handed_off_keys(), SESSION_GUEST_UNTIL_KEY, SESSION_GUEST_SESSION_KEY}
    for key, value in redemption.auth_state.items():
        if key in allowed:
            request.session[key] = value
    where = connection_facts(request)
    request.session[SESSION_IP_PREFIX_KEY] = where["ip_prefix"]
    request.session[SESSION_DEVICE_KEY] = where["device_label"]
    # The staff session trail records each console session it opens - and a
    # partner-portal session a guest view opened.
    if redemption.portal in (portals.ADMIN, portals.PARTNER) and user.is_staff:
        # The staff session trail records each console session it opens.
        from workeasy360.platform.administration.staff_users import record_staff_session

        record_staff_session(user, signed_in=True, where=where)

    # The portal session ends when its sign-in does, not 30 days from now.
    from workeasy360.platform.identity.sessions import date_from_sign_in

    date_from_sign_in(request.session)

    metrics.increment(
        "identity_portal_handoffs_total", portal=redemption.portal, result="redeemed"
    )
    response = JsonResponse({"next": redemption.next_path})
    response["Cache-Control"] = "no-store"
    _clear_state_cookie(response)
    return response


#: Login as Guest's second step (ADR-062): the partner host's own path.
GUEST_ENTER_PATH = "/api/v1/partner/guest-view/enter"


@csrf_exempt
@require_http_methods(["POST"])
def guest_enter_view(request: HttpRequest) -> HttpResponse:
    """Login as Guest, on the partner portal's host: spend the one-time ticket
    the Admin was given and open this host's guest-only session (ADR-062).

    The Admin page posts the ticket here in a form body - a top-level
    navigation from the Admin's origin, so never a URL, a log line or a
    Referer. CSRF is replaced by what makes this request unforgeable: the
    ``Origin`` must be the configured Admin origin, and the ticket is random,
    single use, sixty seconds, bound to one guest view, and stored only as a
    digest. Refused - one answer for every reason - unless the ticket is good
    and its staff member is still active staff holding the guest permission.

    The session it opens is the staff member's own identity, never the
    partner's: no partner password, code or secret is read. It carries the
    guest view's id and the Admin's sign-in id (so signing out of the Admin
    ends it), no authentication time (anything that asks for a recent password
    refuses it), and ends with the view (``GuestSessionMiddleware``).
    """
    import uuid

    from django.http import HttpResponseRedirect

    from workeasy360.commercial.partners import guest
    from workeasy360.contracts.values import portals
    from workeasy360.platform.authz import services as authz
    from workeasy360.platform.authz.control_plane import platform_context
    from workeasy360.platform.identity.models import User
    from workeasy360.platform.identity.sessions import (
        SESSION_DEVICE_KEY,
        SESSION_GUEST_SESSION_KEY,
        SESSION_GUEST_UNTIL_KEY,
        SESSION_IP_PREFIX_KEY,
        SESSION_SIGN_IN_ID_KEY,
        date_from_sign_in,
    )

    if not settings.PORTALS_ENABLED:
        return _refused("not_found", 404)
    origins = settings.W360_PORTAL_ORIGINS
    admin_origin = origins[portals.ADMIN]

    def back(outcome: str) -> HttpResponse:
        # A fixed Admin page from configuration, never the request's.
        response = HttpResponseRedirect(
            f"{admin_origin}{guest.DEFAULT_RETURN}?guest={outcome}"
        )
        response.status_code = 303
        response["Cache-Control"] = "no-store"
        return response

    origin = request.META.get("HTTP_ORIGIN")
    if origin is None or portals.parse_origin(origin) != portals.parse_origin(
        admin_origin
    ):
        return _refused("csrf_failed", 403)
    limited = _throttle(
        request, "guest_enter_ip", rate_limit_identity(client_ip(request))
    )
    if limited is not None:
        return limited

    view = guest.enter(request.POST.get("ticket"))
    if view is None:
        metrics.increment("partner_guest_entries_total", result="refused")
        return back("expired")
    user = User.objects.filter(id=view.user_id, is_staff=True).first()
    staff_ctx = platform_context(user_id=view.user_id)
    if (
        user is None
        or not user.is_active
        or not authz.check(staff_ctx, guest.STAFF_GUEST).allowed
    ):
        if user is not None:
            guest.end_session(staff_ctx, view.id)
        metrics.increment("partner_guest_entries_total", result="refused")
        return back("denied")

    # A clean session for the guest view alone: nothing of whatever this
    # browser had on this host survives, and the key is new (fixation).
    request.session.flush()
    django_login(request, user, backend="django.contrib.auth.backends.ModelBackend")
    request.session[SESSION_EPOCH_KEY] = user.session_epoch
    request.session[SESSION_SIGN_IN_ID_KEY] = uuid.UUID(str(view.sign_in_id)).hex
    request.session[SESSION_GUEST_SESSION_KEY] = str(view.id)
    request.session[SESSION_GUEST_UNTIL_KEY] = int(view.expires_at.timestamp())
    where = connection_facts(request)
    request.session[SESSION_IP_PREFIX_KEY] = where["ip_prefix"]
    request.session[SESSION_DEVICE_KEY] = where["device_label"]
    from workeasy360.platform.administration.staff_users import record_staff_session

    record_staff_session(user, signed_in=True, where=where)
    date_from_sign_in(request.session)
    metrics.increment("partner_guest_entries_total", result="entered")
    response = HttpResponseRedirect(guest.portal_path(view.partner_id))
    response.status_code = 303
    response["Cache-Control"] = "no-store"
    return response


# --- the Store's "My Account" (ADR-065) ------------------------------------------

#: The customer portal's own path that spends an account pass.
STORE_ACCOUNT_ENTER_PATH = "/api/v1/auth/account-pass/enter"


@require_http_methods(["POST"])
def account_pass_view(request: HttpRequest) -> JsonResponse:
    """On the Store's host: hand this sign-in to the customer portal (User Admin)
    for one "My Account" link - ``{next}`` -> ``{action, code}``.

    The Store page posts ``code`` to ``action`` in a form body (a top-level
    navigation, never a URL). The code is a hand-off (``identity.handoff``): 256
    random bits stored as a digest, single use, ``PORTAL_HANDOFF_TTL_S`` long,
    void once the Store sign-in ends or the account signs out everywhere. ``next``
    is only a path the customer portal serves. It grants nothing: User Admin
    authorizes every request from live memberships."""
    from workeasy360.contracts.values import portals
    from workeasy360.platform.identity import handoff
    from workeasy360.platform.identity.sessions import (
        SESSION_SIGN_IN_ID_KEY,
        session_public_id,
    )

    if not settings.PORTALS_ENABLED or not settings.W360_PORTAL_ORIGINS.get(
        portals.STORE
    ):
        return _refused("not_found", 404)
    user = getattr(request, "user", None)
    if user is None or not user.is_authenticated:
        return _refused("login_required", 401)
    limited = _throttle(request, "handoff_issue", str(user.id))
    if limited is not None:
        return limited
    source = session_public_id(request.session)
    if source is None:
        return _refused("login_required", 401)
    if not request.session.get(SESSION_SIGN_IN_ID_KEY):
        import uuid

        request.session[SESSION_SIGN_IN_ID_KEY] = uuid.uuid4().hex
    body = _body(request)
    origin = settings.W360_PORTAL_ORIGINS[portals.APP]
    auth_state = {
        k: request.session[k] for k in _handed_off_keys() if k in request.session
    }
    auth_state["via"] = handoff.STORE_HANDOFF_VIA
    code = handoff.issue(
        user=user,
        portal=portals.APP,
        target_origin=origin,
        next_path=portals.safe_next(portals.APP, body.get("next")),
        state=handoff.new_state(),
        source_session=source,
        auth_state=auth_state,
    )
    metrics.increment(
        "identity_portal_handoffs_total", portal="app", result="pass_issued"
    )
    response = JsonResponse(
        {"action": f"{origin}{STORE_ACCOUNT_ENTER_PATH}", "code": code}
    )
    response["Cache-Control"] = "no-store"
    return response


@csrf_exempt
@require_http_methods(["POST"])
def account_pass_enter_view(request: HttpRequest) -> HttpResponse:
    """On the customer portal's host: spend an account pass from the Store and open
    this host's own session for the same sign-in (ADR-065).

    CSRF is replaced by what makes this request unforgeable: the ``Origin`` must be
    the configured Store origin (so another site cannot sign a visitor into
    someone else's account here - login CSRF), and the pass is random, single use,
    short-lived and stored only as a digest. Refused - one answer for every reason
    - with a 303 to this portal's own sign-in page."""
    from django.http import HttpResponseRedirect

    from workeasy360.contracts.values import portals
    from workeasy360.platform.identity import handoff
    from workeasy360.platform.identity.sessions import (
        SESSION_DEVICE_KEY,
        SESSION_IP_PREFIX_KEY,
        date_from_sign_in,
    )

    origins = settings.W360_PORTAL_ORIGINS
    if not settings.PORTALS_ENABLED or not origins.get(portals.STORE):
        return _refused("not_found", 404)

    def go(path: str) -> HttpResponse:
        # A path on this host from the allowlist, never the request's.
        response = HttpResponseRedirect(f"{origins[portals.APP]}{path}")
        response.status_code = 303
        response["Cache-Control"] = "no-store"
        return response

    origin = request.META.get("HTTP_ORIGIN")
    if origin is None or portals.parse_origin(origin) != portals.parse_origin(
        origins[portals.STORE]
    ):
        return _refused("csrf_failed", 403)
    limited = _throttle(
        request, "handoff_redeem_ip", rate_limit_identity(client_ip(request))
    )
    if limited is not None:
        return limited
    redemption = handoff.redeem_pass(
        code=request.POST.get("code"), host=request.get_host().lower()
    )
    if redemption is None:
        metrics.increment(
            "identity_portal_handoffs_total", portal="app", result="pass_refused"
        )
        return go("/login")
    user = redemption.user
    # A clean session for this person alone (fixation): whoever was signed in
    # on this host before is signed out here.
    request.session.flush()
    django_login(request, user, backend="django.contrib.auth.backends.ModelBackend")
    request.session[SESSION_EPOCH_KEY] = user.session_epoch
    allowed = set(_handed_off_keys())
    for key, value in redemption.auth_state.items():
        if key in allowed:
            request.session[key] = value
    where = connection_facts(request)
    request.session[SESSION_IP_PREFIX_KEY] = where["ip_prefix"]
    request.session[SESSION_DEVICE_KEY] = where["device_label"]
    # This session ends when the Store sign-in it came from does.
    date_from_sign_in(request.session)
    metrics.increment(
        "identity_portal_handoffs_total", portal="app", result="pass_entered"
    )
    return go(portals.safe_next(portals.APP, redemption.next_path))


ACCOUNTS_ENTER_PATH = "/api/v1/auth/accounts-pass/enter"


@require_http_methods(["POST"])
def accounts_pass_view(request: HttpRequest) -> JsonResponse:
    """On the customer portal's host: hand this sign-in to WorkEasy360 Accounts
    too - ``{next}`` -> ``{action, code}`` (2026-11-30).

    The customer portal signs in on its own host (its address never changes to
    Accounts'), but the products a person opens sign in on Accounts. Right after
    signing in here the page posts ``code`` to ``action`` in a form body (a
    top-level navigation, never a URL); Accounts opens its own session for the
    same sign-in and sends the browser back to ``next`` here - so the first
    product opened needs no second password. The code is a pass
    (``identity.handoff``): 256 random bits stored as a digest, single use,
    ``PORTAL_HANDOFF_TTL_S`` long, void once this sign-in ends. ``next`` is only
    a path the customer portal serves. Only while Accounts hosts identity
    (``W360_ACCOUNTS_IDENTITY``); 404 otherwise. It grants nothing."""
    from workeasy360.contracts.values import portals
    from workeasy360.platform.identity import handoff
    from workeasy360.platform.identity import portals as portal_links
    from workeasy360.platform.identity.sessions import (
        SESSION_SIGN_IN_ID_KEY,
        session_public_id,
    )

    if not settings.PORTALS_ENABLED or not portal_links.accounts_identity():
        return _refused("not_found", 404)
    user = getattr(request, "user", None)
    if user is None or not user.is_authenticated:
        return _refused("login_required", 401)
    limited = _throttle(request, "handoff_issue", str(user.id))
    if limited is not None:
        return limited
    source = session_public_id(request.session)
    if source is None:
        return _refused("login_required", 401)
    if not request.session.get(SESSION_SIGN_IN_ID_KEY):
        import uuid

        request.session[SESSION_SIGN_IN_ID_KEY] = uuid.uuid4().hex
    body = _body(request)
    origin = settings.W360_PORTAL_ORIGINS[portals.AUTH]
    auth_state = {
        k: request.session[k] for k in _handed_off_keys() if k in request.session
    }
    auth_state["via"] = handoff.ACCOUNTS_HANDOFF_VIA
    code = handoff.issue(
        user=user,
        portal=portals.AUTH,
        target_origin=origin,
        next_path=portals.safe_next(portals.APP, body.get("next")),
        state=handoff.new_state(),
        source_session=source,
        auth_state=auth_state,
    )
    metrics.increment(
        "identity_portal_handoffs_total", portal="auth", result="pass_issued"
    )
    response = JsonResponse({"action": f"{origin}{ACCOUNTS_ENTER_PATH}", "code": code})
    response["Cache-Control"] = "no-store"
    return response


@csrf_exempt
@require_http_methods(["POST"])
def accounts_pass_enter_view(request: HttpRequest) -> HttpResponse:
    """On WorkEasy360 Accounts' host: spend the customer portal's pass and open
    this host's own session for the same sign-in, then go back to the customer
    portal (2026-11-30).

    CSRF is replaced by what makes this request unforgeable: the ``Origin`` must
    be the configured customer portal origin (so another site cannot sign a
    visitor into someone else's account here - login CSRF), and the pass is
    random, single use, short-lived and stored only as a digest. Refused - one
    answer for every reason - with a 303 to the customer portal's dashboard,
    whose own session decides what it shows. Never anywhere but the customer
    portal: both destinations are built from configuration."""
    from django.http import HttpResponseRedirect

    from workeasy360.contracts.values import portals
    from workeasy360.platform.identity import handoff
    from workeasy360.platform.identity import portals as portal_links
    from workeasy360.platform.identity.sessions import (
        SESSION_DEVICE_KEY,
        SESSION_IP_PREFIX_KEY,
        date_from_sign_in,
    )

    origins = settings.W360_PORTAL_ORIGINS
    if not settings.PORTALS_ENABLED or not portal_links.accounts_identity():
        return _refused("not_found", 404)

    def back(path: str) -> HttpResponse:
        # A customer portal path from the allowlist, never the request's.
        response = HttpResponseRedirect(f"{origins[portals.APP]}{path}")
        response.status_code = 303
        response["Cache-Control"] = "no-store"
        return response

    origin = request.META.get("HTTP_ORIGIN")
    if origin is None or portals.parse_origin(origin) != portals.parse_origin(
        origins[portals.APP]
    ):
        return _refused("csrf_failed", 403)
    limited = _throttle(
        request, "handoff_redeem_ip", rate_limit_identity(client_ip(request))
    )
    if limited is not None:
        return limited
    redemption = handoff.redeem_pass(
        code=request.POST.get("code"),
        host=request.get_host().lower(),
        via=handoff.ACCOUNTS_HANDOFF_VIA,
    )
    if redemption is None:
        metrics.increment(
            "identity_portal_handoffs_total", portal="auth", result="pass_refused"
        )
        return back(portals.PORTAL_ROOT[portals.APP])
    user = redemption.user
    # A clean session for this person alone (fixation): whoever was signed in
    # on this host before is signed out here.
    request.session.flush()
    django_login(request, user, backend="django.contrib.auth.backends.ModelBackend")
    request.session[SESSION_EPOCH_KEY] = user.session_epoch
    allowed = set(_handed_off_keys())
    for key, value in redemption.auth_state.items():
        if key in allowed:
            request.session[key] = value
    where = connection_facts(request)
    request.session[SESSION_IP_PREFIX_KEY] = where["ip_prefix"]
    request.session[SESSION_DEVICE_KEY] = where["device_label"]
    # This session ends when the customer portal sign-in it came from does.
    date_from_sign_in(request.session)
    metrics.increment(
        "identity_portal_handoffs_total", portal="auth", result="pass_entered"
    )
    return back(portals.safe_next(portals.APP, redemption.next_path))


#: CSRF-exempt because a credential authenticates them, not the session cookie
#: (tests/architecture: every exempt view must say so).
TICKET_VIEWS = (guest_enter_view, account_pass_enter_view, accounts_pass_enter_view)


def _clear_state_cookie(response: JsonResponse) -> None:
    response.delete_cookie(settings.PORTAL_STATE_COOKIE_NAME, path="/", samesite="Lax")


def _throttle(request: HttpRequest, bucket: str, identity: str) -> JsonResponse | None:
    """One bucket of ``AUTH_RATE_LIMITS``; a 429 when exhausted."""
    limits = getattr(settings, "AUTH_RATE_LIMITS", {})
    limit, window = limits.get(bucket, (0, 60))
    limit, window = int(limit), max(1, int(window))
    if limit <= 0:
        return None
    key = f"{_KEY_PREFIX}{bucket}:{identity}:{throttle.window_slot(window)}"
    if throttle.hit(key, window) <= limit:
        return None
    metrics.increment("identity_login_throttled_total", bucket=bucket)
    response = JsonResponse(
        {"code": "rate_limited", "detail": "Too many attempts. Try again shortly."},
        status=429,
    )
    response["Retry-After"] = str(throttle.retry_after(window))
    return response


@require_http_methods(["GET"])
@ensure_csrf_cookie
def session_view(request: HttpRequest) -> JsonResponse:
    """Whether a session is live, for the frontend shell to decide whether
    to render signed-out UI without a failed API call first.

    ``@ensure_csrf_cookie`` - see the module docstring: this is the call the
    frontend makes early enough (on shell mount, before any form can be
    submitted) that the CSRF cookie is guaranteed to exist by the time
    ``login_view`` or any other write is reachable.
    """
    user = getattr(request, "user", None)
    if user is None or not user.is_authenticated:
        return JsonResponse({"authenticated": False})
    return JsonResponse(
        {
            "authenticated": True,
            "user_id": str(user.id),
            "email": user.email,
            "name": user.full_name,
            # Phase 8 extension: where the shell may send this person. The
            # consoles re-check everything server-side on every request.
            # True while the password is a temporary one someone else chose:
            # the shell sends the person to the change-password screen.
            "password_change_required": bool(
                getattr(user, "password_change_required", False)
            ),
            "consoles": _consoles(user),
        }
    )


def _consoles(user: Any) -> dict[str, bool]:
    from workeasy360.commercial.partners.access import has_partner_membership
    from workeasy360.platform.authz.staff import staff_permissions

    return {
        "staff": bool(user.is_staff and staff_permissions(user.id)),
        "partner": has_partner_membership(user.id),
    }


@require_http_methods(["GET", "POST"])
def organizations_view(request: HttpRequest) -> JsonResponse:
    """The organization chooser (GET, Task 5/25-27) and organization
    creation (POST, Tasks 2-13).

    Session-authenticated, not tenant-scoped: there is no organization
    context yet for either verb, which is exactly why this endpoint exists
    outside the ``/orgs/<slug>/...`` shape.
    """
    if request.method == "POST":
        return _create_organization(request)
    return _list_organizations(request)


def _list_organizations(request: HttpRequest) -> JsonResponse:
    from workeasy360.platform.organizations.selectors import organizations_for_user

    user = getattr(request, "user", None)
    if user is None or not user.is_authenticated:
        return JsonResponse({"code": "login_required"}, status=401)

    # Clamped to [1, MAX_PAGE_SIZE] by the selector; a non-numeric value is
    # the default page, not a 500.
    try:
        limit = int(request.GET.get("limit") or 25)
    except ValueError:
        limit = 25
    cursor = request.GET.get("cursor") or None
    search = request.GET.get("q") or None

    page = organizations_for_user(user.id, limit=limit, cursor=cursor, search=search)
    return JsonResponse(
        {
            "organizations": page.items,
            "next_cursor": page.next_cursor,
            "has_more": page.has_more,
        }
    )


def _create_organization(request: HttpRequest) -> JsonResponse:
    """Task 3-13: create an organization, its creator becomes owner.

    Rate-limited on the caller's own account (Task 10/11) - the same shape
    as login's per-account bucket, because the abuse this guards against is
    identical: an authenticated caller scripting a loop, not distributed
    traffic (that is what the per-IP bucket below is for).
    """
    # Domain errors (validation, idempotency conflict, permission denial)
    # are deliberately not caught here: workeasy360.interfaces.api.errors.
    # DomainErrorMiddleware converts every Workeasy360Error subclass to its
    # declared status code uniformly, with a correlation id attached - the
    # same path every other view in this API relies on (Task 36).
    from workeasy360.platform.onboarding.services import create_organization

    user = getattr(request, "user", None)
    if user is None or not user.is_authenticated:
        return JsonResponse({"code": "login_required"}, status=401)

    limited = _throttle_organization_creation(request, user.id)
    if limited is not None:
        return limited

    body = _body(request)
    # Mass-assignment allowlist (Task 55): "name" is the only field this
    # endpoint reads from the request body. organization_id, owner_id,
    # membership role and lifecycle status are never accepted from the
    # client - create_organization() derives every one of them itself.
    name = body.get("name")
    idempotency_key = body.get("idempotency_key") or None
    # Refused rather than coerced or truncated: truncating would let two
    # distinct keys collide on one claim (OrganizationCreationRequest.key is
    # 128 characters).
    if idempotency_key is not None and (
        not isinstance(idempotency_key, str) or len(idempotency_key) > 128
    ):
        raise OrganizationValidationError(
            "idempotency_key must be a string of at most 128 characters.",
            field="idempotency_key",
        )

    result = create_organization(
        user_id=user.id, name=name, idempotency_key=idempotency_key
    )

    metrics.increment(
        "organization_creation_http_total",
        outcome="created" if result.created else "replay",
    )
    return JsonResponse(
        {
            "organization_id": str(result.organization_id),
            "slug": result.slug,
            "display_name": result.display_name,
            "membership_id": str(result.membership_id),
        },
        status=201 if result.created else 200,
    )


@require_http_methods(["POST"])
def workspace_view(request: HttpRequest) -> JsonResponse:
    """The organization this person buys and trials for, created for them when
    they have none (2026-11-28, automatic free trials). ``name`` is optional;
    ``idempotency_key`` too. At most one organization is ever created this way
    (``onboarding.ensure_workspace``). Same rate limits as creating one."""
    from workeasy360.platform.onboarding.services import ensure_workspace

    user = getattr(request, "user", None)
    if user is None or not user.is_authenticated:
        return JsonResponse({"code": "login_required"}, status=401)
    limited = _throttle_organization_creation(request, user.id)
    if limited is not None:
        return limited
    body = _body(request)
    name = body.get("name")
    key = body.get("idempotency_key") or None
    if key is not None and (not isinstance(key, str) or len(key) > 100):
        raise OrganizationValidationError(
            "idempotency_key must be a string of at most 100 characters.",
            field="idempotency_key",
        )
    found = ensure_workspace(
        user_id=user.id, name=name if isinstance(name, str) else None, idempotency_key=key
    )
    return JsonResponse(found, status=201 if found["created"] else 200)


def _throttle_organization_creation(
    request: HttpRequest, user_id: Any
) -> JsonResponse | None:
    """Two buckets, same shape as login's (Task 11/46): per-account (this
    identity is creating organizations too fast) and per-address (this
    connection is scripting the endpoint, whoever it is authenticated as).
    Uses the same trusted-proxy client-IP resolution as every other
    rate-limited endpoint (Task 47/D-009) - never ``REMOTE_ADDR`` alone.
    """
    limits = getattr(settings, "ORGANIZATION_CREATION_RATE_LIMITS", {})
    address = rate_limit_identity(client_ip(request))

    for bucket, identity in (
        ("org_create_account", str(user_id)),
        ("org_create_ip", address),
    ):
        limit, window = limits.get(bucket, (0, 60))
        limit, window = int(limit), max(1, int(window))
        if limit <= 0:
            continue
        key = f"{_KEY_PREFIX}{bucket}:{identity}:{throttle.window_slot(window)}"
        if throttle.hit(key, window) <= limit:
            continue

        retry_after = throttle.retry_after(window)
        metrics.increment("organization_creation_throttled_total", bucket=bucket)
        logger.warning("organizations.creation.throttled", bucket=bucket, limit=limit)
        response = JsonResponse(
            {
                "code": "organization_creation_rate_limited",
                "detail": "Too many organization-creation attempts. Try again shortly.",
            },
            status=429,
        )
        response["Retry-After"] = str(retry_after)
        return response
    return None


def _body(request: HttpRequest) -> dict[str, Any]:
    if not request.body:
        return {}
    try:
        payload = json_input.loads(request.body)
    except (json.JSONDecodeError, UnicodeDecodeError):
        return {}
    return payload if isinstance(payload, dict) else {}
