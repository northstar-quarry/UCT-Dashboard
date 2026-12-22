"""`store_review_ok` on /api/auth/me: may the phone app ask this account for a store rating?

The site decides the moment (app/src/lib/reviewPrompt.js) and asks the shell (uct-ios bridge v8, capability
`store-review`) only when this is True. It is False for the App Review demo account (APP_REVIEW_EMAIL) and for every
synthetic `@uctintelligence.internal` account, so a member is never asked inside Apple's or Google's review and
automation never reaches the rating sheet.
"""
from __future__ import annotations

import os
import sys

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from tests.authclients import PAID_MEMBER, signed_in_as  # noqa: E402

REVIEW = "appreview.demo@example.test"


@pytest.fixture(autouse=True)
def _review_account(monkeypatch):
    monkeypatch.setenv("APP_REVIEW_EMAIL", REVIEW)


def test_a_member_may_be_asked():
    from api.routers.auth import _store_review_ok
    assert _store_review_ok({"email": "member@example.test"}) is True


@pytest.mark.parametrize("email", [REVIEW, REVIEW.upper(), "smoke@uctintelligence.internal",
                                   "bench@uctintelligence.internal"])
def test_the_review_account_and_synthetic_accounts_are_never_asked(email):
    from api.routers.auth import _store_review_ok
    assert _store_review_ok({"email": email}) is False


@pytest.mark.parametrize("user", [{}, {"email": ""}, {"email": None}, None])
def test_no_email_means_no_ask(user):
    from api.routers.auth import _store_review_ok
    assert _store_review_ok(user) is False


def test_a_guard_that_cannot_be_read_means_no_ask(monkeypatch):
    import api.services.session_guard as guard
    from api.routers.auth import _store_review_ok

    def boom(_email):
        raise RuntimeError("guard down")
    monkeypatch.setattr(guard, "is_exempt", boom)
    assert _store_review_ok({"email": "member@example.test"}) is False


def _me(user, monkeypatch):
    from api.main import app
    import api.routers.auth as auth_router
    monkeypatch.setattr(auth_router, "get_subscription", lambda _uid: None)
    monkeypatch.setattr(auth_router, "get_user_plan", lambda _uid: user.get("plan", "free"))
    with signed_in_as(user, app):
        r = TestClient(app).get("/api/auth/me")
    assert r.status_code == 200, r.text
    return r.json()


def test_me_carries_it_for_a_member(monkeypatch):
    assert _me(PAID_MEMBER, monkeypatch)["store_review_ok"] is True


def test_me_refuses_it_for_the_review_account(monkeypatch):
    reviewer = {**PAID_MEMBER, "id": "review-test", "email": REVIEW}
    assert _me(reviewer, monkeypatch)["store_review_ok"] is False
