"""`onboarding` on /api/auth/me: should the phone app show this account its first-run cards (lane R2)?

True only for a NEW member's account (created on or after `ONBOARDING_SINCE`) that has not finished or skipped them
(the `app_onboarding` preference), and never for the App Review demo account or a synthetic `@uctintelligence.internal`
account. False on any doubt, so a failed read never stops a member at the door.

Rows are written to the repo-root conftest's per-session sandbox auth.db (AUTH_DB_PATH), never a real one.
"""
from __future__ import annotations

import os
import sys
import uuid

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from tests.authclients import PAID_MEMBER, signed_in_as  # noqa: E402

REVIEW = "appreview.demo@example.test"


@pytest.fixture(autouse=True)
def _db(monkeypatch):
    monkeypatch.setenv("APP_REVIEW_EMAIL", REVIEW)
    from api.services import auth_db
    auth_db.init_db()


def _account(email: str, created_at: str, done: str | None = None) -> dict:
    from api.services.auth_db import get_connection
    uid = f"onb-{uuid.uuid4().hex[:10]}"
    conn = get_connection()
    try:
        conn.execute("INSERT INTO users (id, email, password_hash, role, created_at) VALUES (?, ?, 'x', 'member', ?)",
                     (uid, f"{uid}-{email}", created_at))
        if done is not None:
            conn.execute("INSERT INTO user_preferences (id, user_id, pref_key, pref_value) VALUES (?, ?, ?, ?)",
                         (str(uuid.uuid4()), uid, "app_onboarding", done))
        conn.commit()
    finally:
        conn.close()
    return {"id": uid, "email": email}


def _due(user):
    from api.routers.auth import _onboarding_due
    return _onboarding_due(user)


def test_a_new_member_is_offered_the_cards():
    assert _due(_account("new@example.test", "2026-12-22 15:04:05")) is True
    assert _due(_account("later@example.test", "2027-03-01T09:00:00Z")) is True


def test_a_returning_member_never_is():
    # the day before the cards shipped, and years before
    assert _due(_account("old@example.test", "2026-12-21 23:59:59")) is False
    assert _due(_account("older@example.test", "2025-01-02 10:00:00")) is False


def test_finished_or_skipped_ends_the_offer():
    assert _due(_account("done@example.test", "2026-12-23 10:00:00", done="done")) is False


@pytest.mark.parametrize("email", [REVIEW, REVIEW.upper(), "smoke@uctintelligence.internal",
                                   "bench@uctintelligence.internal"])
def test_the_review_account_and_synthetic_accounts_never_are(email):
    u = _account("x@example.test", "2026-12-23 10:00:00")
    assert _due({**u, "email": email}) is False


@pytest.mark.parametrize("user", [None, {}, {"email": "a@example.test"},
                                  {"id": "no-such-user", "email": "a@example.test"}])
def test_no_account_or_no_row_means_no_cards(user):
    assert _due(user) is False


def test_a_read_that_fails_means_no_cards(monkeypatch):
    import api.services.auth_db as auth_db
    u = _account("new2@example.test", "2026-12-23 10:00:00")

    def boom():
        raise RuntimeError("db down")
    monkeypatch.setattr(auth_db, "get_connection", boom)
    assert _due(u) is False


def test_me_carries_it(monkeypatch):
    from api.main import app
    import api.routers.auth as auth_router
    monkeypatch.setattr(auth_router, "get_subscription", lambda _uid: None)
    monkeypatch.setattr(auth_router, "get_user_plan", lambda _uid: "pro")
    fresh = _account("me@example.test", "2026-12-24 08:00:00")
    with signed_in_as({**PAID_MEMBER, **fresh}, app):
        body = TestClient(app).get("/api/auth/me").json()
    assert body["onboarding"] is True
    with signed_in_as(PAID_MEMBER, app):   # no users row for the shared test member: no cards
        assert TestClient(app).get("/api/auth/me").json()["onboarding"] is False


def test_the_done_write_is_an_accepted_preference_key():
    from api.routers.auth import ONBOARDING_PREF, _PREFERENCE_KEYS
    assert ONBOARDING_PREF in _PREFERENCE_KEYS
