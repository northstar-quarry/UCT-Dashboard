"""M1 PR2b -- the model's step items, server side.

  OFF IDENTITY   with the ledger off (and shadow; ON-2: `on` only for a listed admin), everything run_turn sends the model -- the schema,
                 the system text, every kwarg but the conversation -- is byte for byte the PR2a base's (the pinned hash was
                 computed with the base's turn.py: C:/w/pl-m1-2a @ 1cf4612ea9). TurnIn.ledger is ignored unless the server
                 itself is `on` for this admin; a member is never.
  ON (unit only) items join the schema as required, the ITEMS rule joins the prompt, ledger_check reports and NEVER edits or
                 drops an op; the parity vectors (app/src/agent/contract/ledger.contract.json) give the browser's answers.
No paid call: every model call here is a scripted caller.
"""
from __future__ import annotations

import hashlib
import importlib
import json
import pathlib
import types

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

turn = importlib.import_module("api.services.uct_agent.turn")
li = importlib.import_module("api.services.uct_agent.ledger_items")
ls = importlib.import_module("api.services.uct_agent.ledger_stats")
rx = importlib.import_module("api.routers.uct_agent")

CONTRACT = json.loads((pathlib.Path(__file__).resolve().parents[1] / "app/src/agent/contract/ledger.contract.json").read_text(encoding="utf-8"))
CTX = {"surface": "charts", "charts": [{"ref": "c1", "label": "Chart (SPY)", "symbol": "SPY"}, {"ref": "c2", "label": "Chart (AMD)", "symbol": "AMD"}]}
CAPS = [{"name": "chart.setType", "domain": "chart", "target": "chart", "summary": "Change how price is drawn.",
         "hints": None, "risk": "local", "reversible": True,
         "args": {"type": "object", "properties": {"type": {"type": "string", "enum": ["candles", "bars", "line"]}},
                  "required": ["type"], "additionalProperties": False}}]
#: sha256 of every kwarg run_turn hands the model (all but `messages`), ledger off, computed at the PR2a base
BASE_KWARGS_SHA = "a5fa39dab6e2335260701955c84610a6b8061ea717a00d68cc403de315a6d95a"
OPS = [{"action": "chart.setType", "target": "c1", "args": {"type": "bars"}}, {"action": "chart.setType", "target": "c2", "args": {"type": "line"}}]


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    monkeypatch.setattr(turn, "_record_cost", lambda resp: 0.001)
    for k in (ls.LEDGER_ENV, ls.LEDGER_USERS_ENV, rx.MEMBERS_ENV):
        monkeypatch.delenv(k, raising=False)


def _resp(env):
    return types.SimpleNamespace(content=[types.SimpleNamespace(type="text", text=json.dumps(env))], stop_reason="end_turn",
                                 usage=types.SimpleNamespace(input_tokens=1, output_tokens=1))


def _run(items_flag=None, envelope=None, message="switch SPY to bars and AMD to line"):
    calls = []
    env = envelope or {"disposition": "apply", "reply": "", "question": None, "ops": [OPS[0]], "unsupported_category": None,
                       "research": None, "title": None, "correction": None, "wants_explanation": False}

    def caller(**kw):
        calls.append(kw)
        return _resp(env)
    kw = {} if items_flag is None else {"items": items_flag}
    out = turn.run_turn(message=message, context=CTX, history=[], capabilities=CAPS, caller=caller, **kw)
    sent = {k: v for k, v in calls[0].items() if k != "messages"}
    return out, sent


def _sha(o):
    return hashlib.sha256(json.dumps(o, sort_keys=True, default=str).encode()).hexdigest()


# ── OFF IDENTITY ──────────────────────────────────────────────────────────────────────────────────────────────────
def test_off_everything_sent_to_the_model_is_the_base_byte_for_byte():
    for flag in (None, False):
        out, sent = _run(flag)
        assert _sha(sent) == BASE_KWARGS_SHA
        blob = json.dumps(sent)
        assert li.ITEMS_RULE[:40] not in blob and '"depends_on"' not in blob     # ("items" alone is JSON Schema's array keyword)
        assert "items_report" not in out["usage"]
        assert "items" not in out["envelope"]


def test_off_the_pr1_schema_and_prompt_pins_still_hold():
    h = lambda o: hashlib.sha256(json.dumps(o, sort_keys=True, default=str).encode()).hexdigest()  # noqa: E731
    assert h(turn.envelope_schema([])) == "a06696e16c8fabff4fbf9d914c8e35379b250c15afad29631c8e07bdd20ec575"
    assert h(turn.system_parts([])) == "477d38f3fe48714649b6733512a84e3b43d49483f511d82728d001b53dd7c2cf"
    assert h(turn.nl1_system_texts([])) == "b9f8d3cc4f83898bc400352dbf717680f8aa430b0b81f88a824fca8a06b50965"


OWNER = {"id": "5d1f0a9e-7b2c-4e11-9a3d-0c7e2f4b1a01", "plan": "pro", "role": "admin"}
MEMBER = {"id": "5d1f0a9e-7b2c-4e11-9a3d-0c7e2f4b1a02", "plan": "pro", "role": "user"}


@pytest.mark.parametrize("server", [None, "shadow", "on", "1"])
@pytest.mark.parametrize("who", ["owner", "member"])
@pytest.mark.parametrize("requested", [None, "off", "shadow", "on", "ON", "items"])
def test_turnin_ledger_asks_for_items_only_for_the_listed_admin_with_the_server_on(monkeypatch, server, who, requested):
    # ON-2: the ONE combination that asks is the listed admin, server `on`, browser exactly 'on'. Every other cell -- a
    # member (even listed, door open), the server shadow / unset / unknown, any other request value -- asks for nothing.
    if server:
        monkeypatch.setenv(ls.LEDGER_ENV, server)
        monkeypatch.setenv(ls.LEDGER_USERS_ENV, f"{OWNER['id']},{MEMBER['id']}")
    monkeypatch.setenv(rx.MEMBERS_ENV, "1")
    user = OWNER if who == "owner" else MEMBER
    want = server == "on" and who == "owner" and requested == "on"
    assert rx._ledger_items(user, requested) is want


@pytest.mark.parametrize("server,who,want", [("on", "owner", True), ("shadow", "owner", False), (None, "owner", False),
                                             ("on", "member", False)])
def test_a_turn_request_with_ledger_on_reaches_run_turn_with_items_only_for_the_armed_admin(monkeypatch, server, who, want):
    seen = {}

    def fake_run_turn(**kw):
        seen.update(kw)
        return {"envelope": {"disposition": "answer", "reply": "ok", "question": None, "ops": [], "unsupported_category": None},
                "usage": {"model": "m", "input_tokens": 0, "output_tokens": 0, "cost_usd": 0.0, "stages": {}}, "title": None}
    monkeypatch.setattr(turn, "run_turn", fake_run_turn)
    monkeypatch.setattr(rx, "is_paid_user", lambda u: True)
    if server:
        monkeypatch.setenv(ls.LEDGER_ENV, server)
    monkeypatch.setenv(ls.LEDGER_USERS_ENV, f"{OWNER['id']},{MEMBER['id']}")
    monkeypatch.setenv(rx.MEMBERS_ENV, "1")                   # the door open, the member listed: the role still decides
    from api.middleware.auth_middleware import get_current_user_with_plan
    app = FastAPI()
    app.include_router(rx.router)
    app.dependency_overrides[get_current_user_with_plan] = lambda: dict(OWNER if who == "owner" else MEMBER)
    r = TestClient(app, raise_server_exceptions=False).post("/api/agent/turn", json={"message": "hi", "capabilities": [], "ledger": "on"})
    assert r.status_code == 200, r.text
    assert seen and (seen.get("items") is True) is want and ("items" in seen) is want


# ── ON (unit): the schema, the rule, the report ───────────────────────────────────────────────────────────────────
def test_on_items_join_the_schema_as_required_and_the_rule_joins_the_prompt():
    out, sent = _run(True)
    blob = json.dumps(sent)
    assert li.ITEMS_RULE[:40] in blob
    base = turn.envelope_schema(turn.validate_manifest(CAPS))
    s = li.with_items(base)
    assert "items" in s["required"] and s["properties"]["items"]["items"]["additionalProperties"] is False
    assert "items" not in base["properties"]                     # with_items never mutates its input


def test_on_ledger_check_reports_and_never_edits_or_drops_an_op():
    msg = "switch SPY to bars and AMD to line"
    good = [{"id": "s1", "quote": "switch SPY to bars", "kind": "new", "ops": [0], "targets": [{"quote": "SPY", "ref": "c1"}], "depends_on": []},
            {"id": "s2", "quote": "AMD to line", "kind": "new", "ops": [1], "targets": [{"quote": "AMD", "ref": "c2"}], "depends_on": ["s1"]}]
    env = {"disposition": "apply", "reply": "", "question": None, "ops": OPS, "unsupported_category": None, "research": None,
           "title": None, "items": good}
    out, _ = _run(True, env, msg)
    assert out["usage"]["items_report"] == {"ok": True, "codes": []}
    assert out["envelope"]["ops"] == OPS and out["envelope"]["items"] == good
    lying = [{**good[0], "quote": "switch TSLA to bars"}, good[1]]
    out2, _ = _run(True, {**env, "items": lying}, msg)
    assert out2["usage"]["items_report"]["ok"] is False and "quote-not-found" in out2["usage"]["items_report"]["codes"]
    assert out2["envelope"]["ops"] == OPS and "items" not in out2["envelope"]     # the ops are the model's, untouched


def test_on_a_sanitize_that_rewrites_the_op_list_withholds_the_items():
    rep = {}
    e = li.finish_items({"ops": [OPS[0]]}, {"ops": OPS, "items": [
        {"id": "s1", "quote": "a", "kind": "new", "ops": [0], "targets": [], "depends_on": []},
        {"id": "s2", "quote": "b", "kind": "new", "ops": [1], "targets": [], "depends_on": []}]}, "a b", set(), rep)
    assert rep["items_report"] == {"ok": False, "codes": ["ops-rewritten"]} and "items" not in e


# ── PARITY: the same vectors as the browser ───────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("raw,want", CONTRACT["normalize"])
def test_parity_normalize(raw, want):
    assert li.normalize(raw) == want


@pytest.mark.parametrize("case", CONTRACT["check"], ids=[c["about"] for c in CONTRACT["check"]])
def test_parity_check(case):
    got = li.ledger_check(case["items"], case["n_ops"], case["message"], set(case["valid_refs"]))
    assert got == {"ok": case["ok"], "codes": case["codes"]}
