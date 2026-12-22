"""
Stripe checkout trial (api/services/stripe_service.py + POST /api/auth/checkout).

Owner decision 2026-12-19: NO free trial anywhere. `trial_period_days()` (knob
STRIPE_TRIAL_DAYS) defaults to 0, so a new checkout carries no trial; the knob can
bring the old card-required trial back without a deploy. Members already trialing
in Stripe are untouched (this only shapes NEW checkout sessions).

Covers:
  * is_trial_eligible — never-subscribed → True; prior stripe_subscription_id
    → False; store error → False (defensive, never accidentally grant).
  * create_checkout_session — trial_days=7 sets subscription_data.
    trial_period_days AND payment_method_collection="always" (card required on
    the $0-today invoice); trial_days=None leaves both out (plain checkout for
    returning subscribers).

Stripe is never called for real: `stripe.checkout.Session.create` is
monkeypatched to capture params.
"""

import pytest

from api.services import stripe_service


class _FakeSession:
    url = "https://checkout.stripe.test/session"


@pytest.fixture()
def captured(monkeypatch):
    """Capture Session.create params; no subscription row by default."""
    box = {}

    def _create(**params):
        box.update(params)
        return _FakeSession()

    monkeypatch.setattr(stripe_service.stripe.checkout.Session, "create", _create)
    monkeypatch.setattr(stripe_service, "get_subscription", lambda uid: None)
    return box


# ── is_trial_eligible ────────────────────────────────────────────────────────

def test_eligible_when_never_subscribed(monkeypatch):
    monkeypatch.setattr(stripe_service, "get_subscription", lambda uid: None)
    assert stripe_service.is_trial_eligible("u1") is True


def test_eligible_when_row_has_no_subscription_id(monkeypatch):
    monkeypatch.setattr(
        stripe_service, "get_subscription",
        lambda uid: {"stripe_customer_id": "cus_1", "stripe_subscription_id": ""},
    )
    assert stripe_service.is_trial_eligible("u1") is True


def test_not_eligible_after_any_prior_subscription(monkeypatch):
    monkeypatch.setattr(
        stripe_service, "get_subscription",
        lambda uid: {"stripe_customer_id": "cus_1", "stripe_subscription_id": "sub_1"},
    )
    assert stripe_service.is_trial_eligible("u1") is False


def test_not_eligible_on_store_error(monkeypatch):
    def _boom(uid):
        raise RuntimeError("db down")
    monkeypatch.setattr(stripe_service, "get_subscription", _boom)
    assert stripe_service.is_trial_eligible("u1") is False


# ── create_checkout_session trial params ─────────────────────────────────────

def test_trial_checkout_sets_trial_and_requires_card(captured):
    url = stripe_service.create_checkout_session(
        "u1", "t@example.com", "https://x/s", "https://x/c",
        billing="monthly", trial_days=7,
    )
    assert url == _FakeSession.url
    assert captured["subscription_data"] == {"trial_period_days": 7}
    assert captured["payment_method_collection"] == "always"
    assert captured["mode"] == "subscription"
    assert captured["metadata"] == {"user_id": "u1"}


def test_plain_checkout_has_no_trial(captured):
    stripe_service.create_checkout_session(
        "u1", "t@example.com", "https://x/s", "https://x/c",
        billing="monthly", trial_days=None,
    )
    assert "subscription_data" not in captured
    assert "payment_method_collection" not in captured


def test_trial_checkout_annual_price_when_configured(captured, monkeypatch):
    monkeypatch.setattr(stripe_service, "STRIPE_PRICE_ID_ANNUAL", "price_annual")
    stripe_service.create_checkout_session(
        "u1", "t@example.com", "https://x/s", "https://x/c",
        billing="annual", trial_days=7,
    )
    assert captured["line_items"] == [{"price": "price_annual", "quantity": 1}]
    assert captured["subscription_data"] == {"trial_period_days": 7}


# ── the knob (owner decision 2026-12-19: default 0, no trial) ───────────────

@pytest.mark.parametrize("raw,expected", [
    (None, 0), ("", 0), ("0", 0), ("7", 7), (" 14 ", 14), ("-3", 0), ("999", 30), ("seven", 0),
])
def test_trial_period_days_knob(monkeypatch, raw, expected):
    if raw is None:
        monkeypatch.delenv("STRIPE_TRIAL_DAYS", raising=False)
    else:
        monkeypatch.setenv("STRIPE_TRIAL_DAYS", raw)
    assert stripe_service.trial_period_days() == expected


# ── POST /api/auth/checkout: what a NEW checkout asks Stripe for ─────────────

@pytest.fixture()
def checkout_route(monkeypatch):
    from api.routers import auth

    calls = []

    def _create(**kw):
        calls.append(kw)
        return "https://checkout.stripe.test/session"

    monkeypatch.setattr(auth, "coming_soon_mode", lambda: False)
    monkeypatch.setattr(auth, "create_checkout_session", _create)
    monkeypatch.setattr(stripe_service, "get_subscription", lambda uid: None)  # never subscribed
    user = {"id": "u1", "email": "t@example.com"}
    # A BROWSER asking (no UCTApp/<platform> UA): the route takes the request since the one billing gate
    # (dc73d4e6f5) refuses a phone app's checkout before anything else; a browser passes it.
    from starlette.requests import Request
    browser = Request({"type": "http", "method": "POST", "path": "/api/auth/checkout", "query_string": b"",
                       "headers": [(b"user-agent", b"Mozilla/5.0 (Macintosh) Safari/605.1.15")]})
    return lambda: (auth.checkout(request=browser, user=user, body=None), calls[-1])


def test_a_new_checkout_has_no_trial_by_default(checkout_route, monkeypatch):
    monkeypatch.delenv("STRIPE_TRIAL_DAYS", raising=False)
    out, call = checkout_route()
    assert call["trial_days"] is None
    assert out["trial_days"] == 0


def test_the_knob_brings_the_first_subscriber_trial_back(checkout_route, monkeypatch):
    monkeypatch.setenv("STRIPE_TRIAL_DAYS", "7")
    out, call = checkout_route()
    assert call["trial_days"] == 7 and out["trial_days"] == 7


def test_the_knob_never_gives_an_ex_subscriber_a_trial(checkout_route, monkeypatch):
    monkeypatch.setenv("STRIPE_TRIAL_DAYS", "7")
    monkeypatch.setattr(stripe_service, "get_subscription",
                        lambda uid: {"stripe_customer_id": "cus_1", "stripe_subscription_id": "sub_1"})
    out, call = checkout_route()
    assert call["trial_days"] is None and out["trial_days"] == 0


def test_a_member_already_trialing_in_stripe_keeps_full_access(monkeypatch):
    """Only NEW checkouts lose the trial: a subscription Stripe reports as
    `trialing` still maps to the paid plan (the webhook path is unchanged)."""
    saved = {}
    monkeypatch.setattr(stripe_service, "get_subscription_by_stripe_customer",
                        lambda cid: {"user_id": "u1"})
    monkeypatch.setattr(stripe_service, "upsert_subscription", lambda **kw: saved.update(kw))
    stripe_service._handle_subscription_change(
        {"customer": "cus_1", "id": "sub_1", "status": "trialing", "current_period_end": 1_800_000_000})
    assert saved["plan"] == "pro" and saved["status"] == "trialing"
