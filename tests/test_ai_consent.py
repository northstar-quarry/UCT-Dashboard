"""AI consent before member content reaches Anthropic/OpenAI/Perplexity (App Store 5.1.2(i)).

The rule and the census: api/services/ai_consent.py. Every test here sees the REAL store (`ai_consent_real`);
the rest of the suite runs as a member who said yes (tests/conftest.py `_ai_consent_granted_by_default`).
"""
from __future__ import annotations

import re
import uuid

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.services import ai_consent

pytestmark = pytest.mark.ai_consent_real


@pytest.fixture(autouse=True)
def _fresh_store():
    from api.services.auth_db import init_db
    init_db()
    ai_consent._reset_for_tests()
    yield
    ai_consent._reset_for_tests()


def _member():
    from api.services.auth_service import create_session, create_user
    user = create_user(f"aic_{uuid.uuid4().hex}@example.com", "password123")
    return user, create_session(user["id"])


# ── the census: what must be guarded ─────────────────────────────────────────────────────────────────

# Every route found (2026-12-19) to send member content to a provider. Adding a route here that the
# patterns miss turns this red; so does dropping a pattern.
MEMBER_CONTENT_ROUTES = [
    ("POST", "/api/voice/session_token"), ("POST", "/api/voice/oneshot"), ("POST", "/api/voice/transcribe"),
    ("POST", "/api/voice/exec"), ("POST", "/api/voice/session/end"), ("POST", "/api/voice/vision/describe"),
    ("POST", "/api/voice/vision/upload"), ("POST", "/api/voice/documents/ingest-text"),
    ("POST", "/api/voice/documents/upload"), ("GET", "/api/voice/documents/search"),
    ("GET", "/api/voice/embeddings/search"), ("GET", "/api/voice/kb/search"), ("POST", "/api/voice/memory/facts"),
    ("POST", "/api/voice/embeddings/reindex"), ("POST", "/api/voice/learning/consolidate"),
    ("POST", "/api/voice/tts"), ("GET", "/api/voice/tts/stream"),
    ("POST", "/api/j2/ask/stream"), ("POST", "/api/j2/notes/n1/ask/stream"),
    ("POST", "/api/j2/accounts/a1/coach/weekly-reviews/generate"),
    ("POST", "/api/j2/accounts/a1/coach/weekly-reviews/r1/regenerate"),
    ("POST", "/api/j2/accounts/a1/coach/eod-recaps/generate"),
    ("POST", "/api/j2/accounts/a1/coach/eod-recaps/r1/regenerate"),
    ("POST", "/api/j2/accounts/a1/coach/chat/stream"), ("POST", "/api/j2/accounts/a1/coach/chat/confirm"),
    ("POST", "/api/j2/accounts/a1/coach/chat/cancel"), ("POST", "/api/j2/accounts/a1/coach/chat/start_onboarding"),
    ("POST", "/api/j2/accounts/a1/coach/chat/redo_onboarding"),
    ("POST", "/api/j2/accounts/a1/coach/pre-trade-verdict"),
    ("POST", "/api/j2/accounts/a1/coach/trade-reviews/generate"),
    ("POST", "/api/j2/accounts/a1/coach/trade-reviews/r1/regenerate"),
    ("POST", "/api/j2/ai-actions/plan"), ("POST", "/api/j2/voice-notes/jobs/j1/transcribe"),
    ("POST", "/api/j2/voice-notes/jobs/j1/summarize"), ("POST", "/api/j2/notes/n1/writing-help/stream"),
    ("POST", "/api/j2/notes/n1/writing-help/autofill"), ("POST", "/api/j2/widget-definitions/ask"),
    ("POST", "/api/ai-search"), ("POST", "/api/ai-search/stream"), ("POST", "/api/ai-search/deep"),
    ("POST", "/api/ai-search/briefings"),
    ("POST", "/api/agent/turn"), ("POST", "/api/agent/turn/step"), ("POST", "/api/agent/turn/resume"),
    ("POST", "/api/agent/turn/stream"),
    ("POST", "/api/user-definitions/converse"), ("POST", "/api/user-definitions/propose"),
    ("POST", "/api/pine/translate"), ("POST", "/api/indicator-vision/candidates"), ("POST", "/api/chart-picture/read"),
    ("POST", "/api/chart-picture/custom"), ("POST", "/api/chart-picture/change"),
    ("POST", "/api/screener/compile"),
    ("POST", "/api/breadth-monitor/custom/compile"), ("POST", "/api/breadth-monitor/custom/ask"),
    ("POST", "/api/research/explain/NVDA"), ("POST", "/api/research/compare/NVDA/AMD/explain"),
    ("POST", "/api/community/chat/channels/general/ask"), ("POST", "/api/catalysts/feedback"),
]

# Neighbours that must NOT be guarded (storage only, or system content): the gate must not over-refuse.
NOT_GUARDED = [
    ("GET", "/api/voice/settings"), ("POST", "/api/voice/tts/prepare"), ("GET", "/api/voice/memory/facts"),
    ("DELETE", "/api/voice/memory/facts/f1"), ("POST", "/api/voice/transcript"),
    ("POST", "/api/j2/accounts/a1/coach/weekly-reviews/r1/feedback"), ("PUT", "/api/j2/accounts/a1/coach/profile"),
    ("POST", "/api/j2/voice-notes/jobs"), ("POST", "/api/j2/voice-notes/desk-sessions/v1/summarize"),
    ("POST", "/api/ai-search/saved"), ("POST", "/api/ai-search/threads"), ("GET", "/api/ai-search/stream"),
    ("POST", "/api/agent/turn/extra"), ("POST", "/api/catalysts/refresh"), ("GET", "/api/catalysts/explain/NVDA"),
    ("POST", "/api/community/chat/channels/general/messages"), ("POST", "/api/user-definitions"),
    ("POST", "/api/user-definitions/open-paste"),   # a bare pasted script, no model call (`paste_open`)
    ("GET", "/api/ai-consent"), ("POST", "/api/ai-consent"), ("GET", "/api/flow-explain"),
]


@pytest.mark.parametrize("method,path", MEMBER_CONTENT_ROUTES)
def test_every_member_content_route_is_guarded(method, path):
    assert ai_consent.is_guarded(method, path), f"{method} {path} sends member content but is not guarded"


@pytest.mark.parametrize("method,path", NOT_GUARDED)
def test_storage_and_system_routes_are_not_guarded(method, path):
    assert not ai_consent.is_guarded(method, path)


def test_every_guarded_pattern_names_a_real_route():
    """A pattern that matches no mounted route guards nothing (a renamed route would slip past)."""
    from api.main import app
    live = []
    for r in app.routes:
        for m in (getattr(r, "methods", None) or ()):
            live.append((m, re.sub(r"\{[^}]+\}", "x1", getattr(r, "path", ""))))
    dead = [(m, p) for m, p in ai_consent.GUARDED
            if not any(m == lm and re.match(rf"^{p}/?$", lp) for lm, lp in live)]
    assert dead == []


def test_the_gate_is_mounted_on_the_app():
    from api.main import app
    from api.middleware.ai_consent_gate import AIConsentGate
    assert any(mw.cls is AIConsentGate for mw in app.user_middleware)


# ── the gate ─────────────────────────────────────────────────────────────────────────────────────────

def _gated_app(calls):
    from api.middleware.ai_consent_gate import AIConsentGate
    app = FastAPI()

    @app.post("/api/ai-search")
    def ask():
        calls.append("ai-search")  # stands in for the provider call
        return {"ok": True}

    @app.post("/api/ai-search/saved")
    def save():
        calls.append("saved")
        return {"ok": True}

    app.add_middleware(AIConsentGate)
    return app


def test_gate_refuses_a_member_without_consent_before_the_route_runs():
    calls = []
    _, token = _member()
    c = TestClient(_gated_app(calls), cookies={"uct_session": token})
    r = c.post("/api/ai-search", json={"q": "my positions"})
    assert r.status_code == 428
    body = r.json()["detail"]
    assert body["code"] == "ai_consent_required"
    assert [p["name"] for p in body["providers"]] == ["Anthropic", "OpenAI", "Perplexity"]
    assert calls == []
    assert c.post("/api/ai-search/saved").status_code == 200  # storage-only route untouched
    assert calls == ["saved"]


def test_gate_lets_a_consented_member_through():
    calls = []
    user, token = _member()
    ai_consent.set_consent(user["id"], True)
    r = TestClient(_gated_app(calls), cookies={"uct_session": token}).post("/api/ai-search")
    assert r.status_code == 200 and calls == ["ai-search"]


def test_a_no_or_an_old_version_does_not_count():
    calls = []
    user, token = _member()
    ai_consent.set_consent(user["id"], False)
    c = TestClient(_gated_app(calls), cookies={"uct_session": token})
    assert c.post("/api/ai-search").status_code == 428
    from contextlib import closing
    from api.services.auth_db import get_connection
    with closing(get_connection()) as conn:
        conn.execute("UPDATE ai_consent SET granted=1, version='2000-01-01' WHERE user_id=?", (user["id"],))
        conn.commit()
    ai_consent._cache.clear()
    assert c.post("/api/ai-search").status_code == 428
    assert calls == []


def test_the_sheet_names_every_ai_feature_that_sends_a_members_words_to_anthropic():
    """2026-12-29: UCT Agent, the Terminal's command box (it hands a request to UCT Agent) and the Screener's Create
    were behind the sheet (`GUARDED`) and not named on it. Each name is the one the product shows."""
    anthropic = next(p["what"] for p in ai_consent.PROVIDERS if p["name"] == "Anthropic")
    for name in ("Compass", "UCT Agent", "the Terminal's command box", "Ask Notebook", "writing help",
                 "trade reviews", "the indicator builder", "Create in the Screener", "AI Search"):
        assert name in anthropic, f"the AI permission sheet does not name {name}"
    for path in ("/api/agent/turn", "/api/agent/turn/stream", "/api/screener/create"):
        assert ai_consent.is_guarded("POST", path), path          # a named feature really is behind the sheet
    assert ai_consent.required_payload()["providers"][0]["what"] == anthropic      # what the sheet is sent


def test_a_yes_given_before_the_new_names_still_counts():
    """Naming three more features changed no company and no kind of content, so the version did not move: a member
    who said yes under 2026-12-19 is not asked again."""
    calls = []
    user, token = _member()
    from contextlib import closing
    from api.services.auth_db import get_connection
    with closing(get_connection()) as conn:
        ai_consent._ensure(conn)
        conn.execute("INSERT INTO ai_consent (user_id, granted, version, decided_at) VALUES (?, 1, '2026-12-19', ?)",
                     (user["id"], 1766102400))
        conn.commit()
    ai_consent._cache.clear()
    assert ai_consent.get_state(user["id"])["granted"] is True
    r = TestClient(_gated_app(calls), cookies={"uct_session": token}).post("/api/ai-search")
    assert r.status_code == 200 and calls == ["ai-search"]


def test_gate_fails_closed_when_the_store_errors(monkeypatch):
    calls = []
    user, token = _member()
    ai_consent.set_consent(user["id"], True)
    ai_consent._cache.clear()

    def boom(_uid):
        raise RuntimeError("db down")
    monkeypatch.setattr(ai_consent, "get_state", boom)
    r = TestClient(_gated_app(calls), cookies={"uct_session": token}).post("/api/ai-search")
    assert r.status_code == 428 and calls == []


def test_signed_out_requests_reach_the_routes_own_auth():
    calls = []
    r = TestClient(_gated_app(calls)).post("/api/ai-search")
    assert r.status_code == 200  # the stand-in route has no auth; real routes answer their own 401
    assert calls == ["ai-search"]


# ── the API ──────────────────────────────────────────────────────────────────────────────────────────

def _api_app():
    from api.routers import ai_consent as router
    app = FastAPI()
    app.include_router(router.router)
    return app


def test_api_reads_and_records_the_decision_per_user():
    user, token = _member()
    other, other_token = _member()
    c = TestClient(_api_app(), cookies={"uct_session": token})
    first = c.get("/api/ai-consent").json()
    assert first["granted"] is False and first["decided_at"] is None
    assert first["current_version"] == ai_consent.CONSENT_VERSION
    r = c.post("/api/ai-consent", json={"granted": True}, headers={"User-Agent": "UCTApp/ios/1.0.0"})
    assert r.status_code == 200 and r.json()["granted"] is True
    assert ai_consent.has_consent(user["id"]) is True
    assert ai_consent.has_consent(other["id"]) is False
    assert c.post("/api/ai-consent", json={"granted": False}).json()["granted"] is False
    assert ai_consent.has_consent(user["id"]) is False


def test_api_needs_a_session():
    c = TestClient(_api_app())
    assert c.get("/api/ai-consent").status_code == 401
    assert c.post("/api/ai-consent", json={"granted": True}).status_code == 401


# ── background jobs ──────────────────────────────────────────────────────────────────────────────────

def test_background_helpers_keep_only_consented_members():
    yes, _ = _member()
    no, _ = _member()
    ai_consent.set_consent(yes["id"], True)
    assert ai_consent.filter_consented([no["id"], yes["id"], None]) == [yes["id"]]


def test_catalyst_notes_from_members_without_consent_never_reach_the_prompt(tmp_path, monkeypatch):
    from api.services.catalyst import store
    yes, _ = _member()
    no, _ = _member()
    ai_consent.set_consent(yes["id"], True)
    rows = [{"user_id": yes["id"], "ticker": "AAA", "note": "keep"},
            {"user_id": no["id"], "ticker": "BBB", "note": "secret"}]
    out = store._consented_notes(rows)
    assert out == [{"ticker": "AAA", "note": "keep"}]


def test_every_background_job_that_sends_member_content_checks_consent():
    """The scheduler bodies are closures in api/main.py; read the source of each one."""
    import inspect
    from pathlib import Path
    main = Path("api/main.py").read_text(encoding="utf-8")
    for job in ("def _compass_eod_job", "def _voice_nightly_consolidate"):
        body = main[main.index(job):main.index(job) + 4000]
        assert "_ai_consent.has_consent" in body, job
    from api.services import ai_search_briefings
    from api.services.journal_two import coach_email_digest, note_semantic
    for fn in (ai_search_briefings.run_due, ai_search_briefings.run_weekly_deep,
               coach_email_digest.run_for_all_enabled_accounts, coach_email_digest.run_unified_for_all_users, note_semantic.run_sweep):
        assert "_ai_consent." in inspect.getsource(fn), fn.__qualname__
