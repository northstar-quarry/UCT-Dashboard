"""A BARE PASTED SCRIPT OPENS WITH AI FEATURES OFF (2026-12-20, owner's ruling; `api/services/paste_open.py`).

The owner pasted Deepvue's ATR% Multiple Cloud, chose "Not now" on the AI consent sheet, and read "could not answer
(428)": the consent gate holds `/converse` by URL, and a bare paste there never reaches a model. `/open-paste` serves only
the door's three no-call paste answers and is not on the consent list. These tests hold:
  * each of the three kinds opens as written, with every model client and every network send made to raise;
  * words with the code, chat, a window that cannot run JavaScript and an over-long paste are NOT opened (the browser then
    says AI features are off);
  * the route is not consent-gated, keeps `/converse`'s access and hourly window, and answers in `/converse`'s shape.
"""
from __future__ import annotations

from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.services import ai_consent, code_paste, paste_open
from api.services import script_js_conversation as sjs
from api.services.definition_conversation import PATCH_CONTRACT

ROOT = Path(__file__).resolve().parents[1]
DEEPVUE = (ROOT / "tests" / "fixtures" / "authoring" / "deepvue_atr_cloud.js").read_text(encoding="utf-8")
UCT = """indicator({
  name: 'Two Averages',
  pane: 'price',
  inputs: { len: { type: 'int', default: 50, min: 1, label: 'Length' } },
  outputs: { a: { type: 'line', color: '#EAB308', label: 'SMA' } },
  compute(bar) {
    const s = bar.ta.sma('close', bar.input.len)
    return { a: s }
  },
})
"""
PINE = """//@version=5
indicator("My SMA", overlay=true)
len = input.int(20, "Length")
s = ta.sma(close, len)
plot(s, color=color.blue)
"""
JS_WINDOW = ["script", "js"]


@pytest.fixture
def no_model(monkeypatch):
    """Every model client and every network send raises and is counted: an answer here proves no call was made."""
    tried = []

    def refuse(*a, **k):
        tried.append(1)
        raise AssertionError("a model or network call was made")
    import anthropic
    import httpx
    monkeypatch.setattr(anthropic.resources.messages.Messages, "create", refuse)
    monkeypatch.setattr(anthropic.resources.messages.Messages, "stream", refuse)
    # the real network transports (the test client's own in-process transport is left alone)
    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", refuse)
    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", refuse)
    return tried


def _opened(answer, turn):
    assert answer is not None
    assert answer["ok"] is True and answer["turn"] == turn and answer["disposition"] == "answer"
    assert answer["model"] is None and answer["attempts"] == 0 and answer["cost_usd"] == 0.0
    assert answer["envelope"]["contract"] == PATCH_CONTRACT and answer["envelope"]["ops"] == []


def test_a_bare_deepvue_paste_opens_ported_with_no_call(no_model):
    if not __import__("api.services.script_server_lane", fromlist=["x"]).available():
        pytest.skip("the server lane's JavaScript engine is not installed here")
    r = paste_open.open_paste(DEEPVUE, view={"revision": 4}, accepts=JS_WINDOW)
    _opened(r, "js")
    assert r["envelope"]["baseRevision"] == 4
    assert "label7" in r["script"]["source"] and r["script"]["name"] == "ATR% Multiple Cloud"
    assert no_model == []


def test_a_bare_uct_program_opens_as_written_with_no_call(no_model, monkeypatch):
    monkeypatch.setattr(sjs, "program_check", lambda source: (None, None))
    r = paste_open.open_paste(UCT, view={"revision": 2}, accepts=JS_WINDOW)
    _opened(r, "js")
    assert r["script"]["source"] == UCT and no_model == []


def test_bare_pine_opens_as_written_with_no_call(no_model):
    r = paste_open.open_paste(PINE, view={"revision": 1}, accepts=JS_WINDOW)
    _opened(r, "script")
    assert r["script"]["pine"].strip() == PINE.strip() and no_model == []


@pytest.mark.parametrize("message", [
    "Add a fill between the bands:\n" + PINE,                 # words with the code: an edit, the agent's
    "make me a 20 day moving average",                         # chat
    "",
])
def test_anything_but_a_bare_paste_is_not_opened(no_model, message):
    assert paste_open.open_paste(message, view={"revision": 0}, accepts=JS_WINDOW) is None
    assert no_model == []


def test_a_window_that_cannot_run_javascript_gets_no_javascript(no_model, monkeypatch):
    monkeypatch.setattr(sjs, "program_check", lambda source: (None, None))
    assert paste_open.open_paste(UCT, view={}, accepts=["script"]) is None
    assert paste_open.open_paste(DEEPVUE, view={}, accepts=None) is None


def test_an_over_long_paste_is_not_opened(no_model):
    big = PINE + "\n".join(f"x{i} = {i}" for i in range(code_paste.import_max_chars() // 6))
    assert len(big) > code_paste.import_max_chars()
    assert paste_open.open_paste(big, view={}, accepts=JS_WINDOW) is None


def test_a_bad_revision_is_read_as_zero(no_model):
    for view in (None, [], {"revision": -3}, {"revision": True}, {"revision": "7"}):
        assert paste_open.open_paste(PINE, view=view, accepts=JS_WINDOW)["envelope"]["baseRevision"] == 0


# ── the route ─────────────────────────────────────────────────────────────────

def test_the_route_is_not_consent_gated_and_converse_still_is():
    assert ai_consent.is_guarded("POST", "/api/user-definitions/open-paste") is False
    assert ai_consent.is_guarded("POST", "/api/user-definitions/converse") is True


@pytest.fixture
def http():
    from api.middleware.auth_middleware import get_current_user_with_plan
    from api.routers import user_definitions as router_mod
    app = FastAPI()
    app.include_router(router_mod.router)
    user = {"id": "u-paste", "role": "user", "plan": "premium"}
    app.dependency_overrides[get_current_user_with_plan] = lambda: dict(user)
    app.dependency_overrides[router_mod.require_admin_dark_rollout] = lambda: dict(user)
    router_mod._propose_calls.clear()
    yield TestClient(app, raise_server_exceptions=False), router_mod
    router_mod._propose_calls.clear()


def test_the_route_opens_a_bare_paste_in_converse_shape(no_model, http):
    client, _ = http
    r = client.post("/api/user-definitions/open-paste", json={"message": PINE, "view": {"revision": 5},
                                                              "accepts": JS_WINDOW})
    assert r.status_code == 200
    _opened(r.json(), "script")
    assert r.json()["envelope"]["baseRevision"] == 5 and no_model == []


def test_the_route_refuses_anything_else_by_its_gate(no_model, http):
    client, _ = http
    r = client.post("/api/user-definitions/open-paste", json={"message": "make me an RSI", "view": {"revision": 0}})
    assert r.status_code == 200
    assert r.json()["ok"] is False and r.json()["gate"] == paste_open.NEEDS_AGENT_GATE and "envelope" not in r.json()


def test_the_route_spends_the_same_hourly_window_as_converse(no_model, http, monkeypatch):
    client, router_mod = http
    spent = []
    monkeypatch.setattr(router_mod, "_charge_propose", lambda uid, **k: spent.append(uid))
    client.post("/api/user-definitions/open-paste", json={"message": PINE, "view": {"revision": 0}})
    assert spent == ["u-paste"]


def test_the_module_reaches_only_the_three_no_call_answers():
    """⛔ the only door functions this module may call; a new one must be proved no-call here first"""
    import re
    src = (ROOT / "api" / "services" / "paste_open.py").read_text(encoding="utf-8")
    called = set(re.findall(r"\b(?:sc|sjs)\.(\w+)\(", src))
    assert called == {"pasted_pine_turn", "pasted_js_turn", "pasted_deepvue_turn", "accepts_js",
                      "deepvue_instructed"}, called


def test_CONTROL_the_fixture_catches_a_model_call(no_model):
    import anthropic
    with pytest.raises(AssertionError, match="a model or network call"):
        anthropic.Anthropic(api_key="test-not-a-key").messages.create(
            model="claude-opus-5-5", max_tokens=1, messages=[{"role": "user", "content": "x"}])
    assert no_model == [1]
