"""The customer portal signs in on its own host and hands that sign-in to
WorkEasy360 Accounts (2026-11-30).

https://app.workeasy360.com/ shows the sign-in itself: no redirect to Accounts.
Products still sign in on Accounts, so right after the password the customer
portal's page posts a single-use pass to Accounts, which opens its own session
for the *same* sign-in and sends the browser straight back. Only the customer
portal's own origin can spend such a pass (login CSRF), only on Accounts' host,
only once, and only while the sign-in it came from is live; signing out of
either ends both.
"""

from __future__ import annotations

import json
from urllib.parse import parse_qs, urlencode, urlsplit

import pytest
from django.test import Client

from tests.portals.conftest import ORIGINS, PASSWORD

pytestmark = pytest.mark.django_db

HOST = {name: origin.removeprefix("https://") for name, origin in ORIGINS.items()}
ISSUE = "/api/v1/auth/accounts-pass"
ENTER = "/api/v1/auth/accounts-pass/enter"


@pytest.fixture
def identity_on(portals_on):
    portals_on.W360_ACCOUNTS_IDENTITY = True
    return portals_on


class On:
    """One browser's view of one host (its own cookie jar)."""

    def __init__(self, portal: str):
        self.host = HOST[portal]
        self.client = Client()

    def get(self, path, **extra):
        return self.client.get(path, HTTP_HOST=self.host, secure=True, **extra)

    def post(self, path, body=None, **extra):
        return self.client.post(
            path,
            json.dumps(body or {}),
            content_type="application/json",
            HTTP_HOST=self.host,
            secure=True,
            **extra,
        )

    def form(self, path, data, **extra):
        return self.client.post(path, data, HTTP_HOST=self.host, secure=True, **extra)

    def sign_in(self, user):
        self.get("/api/v1/auth/session")
        done = self.post(
            "/api/v1/auth/login", {"email": user.email, "password": PASSWORD}
        )
        assert done.status_code == 200, done.content
        return self

    def authenticated(self) -> bool:
        return self.get("/api/v1/auth/session").json()["authenticated"] is True


@pytest.fixture
def customer(organization_factory):
    org, _membership, user = organization_factory()
    user.set_password(PASSWORD)
    user.save(update_fields=["password"])
    return {"org": org, "slug": org.slug, "user": user}


def _pass(app, next_path="/dashboard"):
    issued = app.post(ISSUE, {"next": next_path})
    assert issued.status_code == 200, issued.content
    assert issued["Cache-Control"] == "no-store"
    return issued.json()


def _enter(code, *, origin=ORIGINS["app"], on="auth"):
    browser = On(on)
    extra = {"HTTP_ORIGIN": origin} if origin else {}
    return browser, browser.form(ENTER, {"code": code}, **extra)


def _sign_in_ids(user) -> set:
    from workeasy360.platform.identity.models import UserSession

    return set(UserSession.objects.filter(user=user).values_list("sign_in_id", flat=True))


def test_a_sign_in_on_the_customer_portal_signs_in_to_accounts_too(identity_on, customer):
    app = On("app").sign_in(customer["user"])
    issued = _pass(app, f"/o/{customer['slug']}/apps")
    assert issued["action"] == f"{ORIGINS['auth']}{ENTER}"

    accounts, entered = _enter(issued["code"])
    assert entered.status_code == 303, entered.content
    assert entered["Location"] == f"{ORIGINS['app']}/o/{customer['slug']}/apps"
    assert entered["Cache-Control"] == "no-store"
    mine = accounts.get("/api/v1/auth/session").json()
    assert mine["authenticated"] is True and mine["email"] == customer["user"].email
    # The customer portal stays signed in, and one sign-in is behind both.
    assert app.authenticated()
    assert len(_sign_in_ids(customer["user"])) == 1


def test_signing_out_of_the_customer_portal_signs_out_of_accounts_too(
    identity_on, customer
):
    app = On("app").sign_in(customer["user"])
    accounts, entered = _enter(_pass(app)["code"])
    assert entered.status_code == 303 and accounts.authenticated()
    app.post("/api/v1/auth/logout")
    assert accounts.authenticated() is False


def test_signing_out_of_accounts_signs_out_of_the_customer_portal_too(
    identity_on, customer
):
    app = On("app").sign_in(customer["user"])
    accounts, _entered = _enter(_pass(app)["code"])
    accounts.post("/api/v1/auth/logout")
    assert app.authenticated() is False


def test_a_pass_is_spent_once(identity_on, customer):
    app = On("app").sign_in(customer["user"])
    code = _pass(app)["code"]
    _first, first = _enter(code)
    again_browser, again = _enter(code)
    assert first.status_code == again.status_code == 303
    assert again["Location"] == f"{ORIGINS['app']}/dashboard"
    assert again_browser.authenticated() is False


@pytest.mark.parametrize(
    "origin",
    [None, "https://evil.example", ORIGINS["admin"], ORIGINS["partner"], ORIGINS["auth"]],
)
def test_only_the_customer_portals_own_origin_may_spend_a_pass(
    identity_on, customer, origin
):
    """Login CSRF: another site cannot post a pass of its own account into a
    visitor's browser."""
    app = On("app").sign_in(customer["user"])
    accounts, refused = _enter(_pass(app)["code"], origin=origin)
    assert refused.status_code == 403
    assert accounts.authenticated() is False


def test_a_pass_returns_only_to_a_customer_portal_page(identity_on, customer):
    app = On("app").sign_in(customer["user"])
    for asked in (
        "https://evil.example/",
        "//evil.example",
        "/admin",
        "/partner",
        "/account",
    ):
        _accounts, entered = _enter(_pass(app, asked)["code"])
        assert entered["Location"] == f"{ORIGINS['app']}/dashboard", asked


def test_a_pass_is_issued_only_on_the_customer_portal_and_spent_only_on_accounts(
    identity_on, customer
):
    accounts = On("auth").sign_in(customer["user"])
    assert accounts.post(ISSUE, {"next": "/dashboard"}).status_code == 404
    app = On("app").sign_in(customer["user"])
    code = _pass(app)["code"]
    wrong_host, refused = _enter(code, on="app")
    assert refused.status_code == 404
    # Signed out, nothing to hand over.
    assert On("app").post(ISSUE, {}).status_code == 401


def test_a_pass_is_never_a_hand_off_code_nor_a_store_pass(identity_on, customer):
    from workeasy360.platform.identity import handoff

    app = On("app").sign_in(customer["user"])
    code = _pass(app)["code"]
    assert handoff.redeem(code=code, state="x" * 43, host=HOST["auth"]) is None
    code = _pass(app)["code"]
    assert handoff.redeem_pass(code=code, host=HOST["auth"]) is None


def test_signing_out_before_the_pass_is_spent_voids_it(identity_on, customer):
    app = On("app").sign_in(customer["user"])
    code = _pass(app)["code"]
    app.post("/api/v1/auth/logout")
    accounts, entered = _enter(code)
    assert entered["Location"] == f"{ORIGINS['app']}/dashboard"
    assert accounts.authenticated() is False


def test_without_accounts_identity_there_is_no_pass(portals_on, customer):
    app = On("app").sign_in(customer["user"])
    assert app.post(ISSUE, {"next": "/dashboard"}).status_code == 404
    _accounts, entered = _enter("x" * 43)
    assert entered.status_code == 404


def test_the_first_product_opened_after_a_customer_portal_sign_in_needs_no_password(
    identity_on, customer, register_product, entitled
):
    """The point of the pass: signed in on app.workeasy360.com only, then a
    product is opened - its authorization request on Accounts finds the sign-in
    and returns a code."""
    from tests.universal_sso.conftest import AUTHORIZE, authorize_query
    from workeasy360.platform.ecosystem.models import UserSignInPreference

    registration = register_product("books")  # organization-wide: no seat to assign
    entitled(customer["org"].id, "books")
    UserSignInPreference.objects.update_or_create(
        user=customer["user"], product_code="", defaults={"mode": "auto_sso"}
    )

    app = On("app").sign_in(customer["user"])
    accounts, entered = _enter(_pass(app)["code"])
    assert entered.status_code == 303
    _verifier, query = authorize_query(registration, str(customer["org"].id))
    answer = accounts.get(f"{AUTHORIZE}?{urlencode(query)}")
    assert answer.status_code == 302, answer.content
    location = urlsplit(answer["Location"])
    assert (
        f"{location.scheme}://{location.netloc}{location.path}"
        == registration["redirect_uri"]
    )
    assert parse_qs(location.query)["code"]
