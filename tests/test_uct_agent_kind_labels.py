"""KIND LABELS (UCT_AGENT_KIND_LABELS, OFF by default; DESIGN-KIND-LABELS-1207.md).

Off: every prompt the server builds and /api/agent/config are byte-identical to before (the existing prompt-hash pins hold that
for the default path; here: unset == "0" == "on"/"true"/"yes" for this flag, which reads ONLY "1").
On: each catalog line's target names the join key (`targets`, which the browser stamps on every context ref with the target
kinds whose adapters accept it), one TARGETS rule line follows the actions, and the config says kind_labels: true.
No paid call.
"""
from __future__ import annotations

import importlib
import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.services.uct_agent import turn
from tests.test_uct_agent import CAPS, _resp, caller_of, env

rx = importlib.import_module("api.routers.uct_agent")
NOKIND = {"name": "app.ping", "domain": "app", "target": "", "risk": "local", "reversible": True, "summary": "x", "hints": None,
          "args": {"type": "object", "properties": {}, "required": [], "additionalProperties": False}}
ALL = turn.validate_manifest(CAPS + [NOKIND])


LABELLED = {"surface": "charts", "charts": [{"ref": "c1", "label": "Chart (ZQA)", "targets": ["chart"]}]}
BARE = {"surface": "charts", "charts": [{"ref": "c1", "label": "Chart (ZQA)"}]}


def prompts(context=LABELLED):
    with turn.kind_labels_request(context):
        return (turn.system_prompt(ALL), "".join(turn.system_parts(ALL)), "".join(turn.nl1_system_texts(ALL, [], None)))


def test_the_flag_reads_only_exactly_1(monkeypatch):
    monkeypatch.delenv(turn.KIND_LABELS_ENV, raising=False)
    assert turn.kind_labels_enabled() is False
    for v in ("0", "true", "on", "yes", ""):
        monkeypatch.setenv(turn.KIND_LABELS_ENV, v)
        assert turn.kind_labels_enabled() is False
    monkeypatch.setenv(turn.KIND_LABELS_ENV, "1")
    assert turn.kind_labels_enabled() is True


def test_off_every_prompt_is_unchanged_and_names_no_targets_key(monkeypatch):
    monkeypatch.delenv(turn.KIND_LABELS_ENV, raising=False)
    off = prompts()
    for v in ("0", "true"):
        monkeypatch.setenv(turn.KIND_LABELS_ENV, v)
        assert prompts() == off
    assert all("TARGETS:" not in p and "a ref whose targets list" not in p for p in off)


def test_on_each_line_names_its_own_target_kind_and_one_rule_line(monkeypatch):
    monkeypatch.setenv(turn.KIND_LABELS_ENV, "1")
    for p in prompts():
        for c in ALL:
            if c["target"]:
                assert f"- {c['name']}(" in p and f"[target: {c['target']}, a ref whose targets list {c['target']}" in p, c["name"]
        assert "[target: , a ref" not in p                          # an action with no target kind gets no label
        assert p.count(turn._KIND_LABELS_RULE) == 1


def test_on_but_the_request_carries_no_targets_no_label_and_no_rule(monkeypatch):
    # F2 (#4205 blind review): the flag alone never labels — the request must carry targets
    monkeypatch.delenv(turn.KIND_LABELS_ENV, raising=False)
    off = prompts(BARE)
    monkeypatch.setenv(turn.KIND_LABELS_ENV, "1")
    assert prompts(BARE) == off
    assert all("TARGETS:" not in p for p in prompts(BARE))


@pytest.mark.parametrize("context,want", [(LABELLED, True), (BARE, False), ({"surface": "charts", "board": {"ref": "b1", "targets": ["board"]}}, True)],
                         ids=["list-entry-with-targets", "no-targets", "section-object-with-targets"])
def test_run_turn_labels_the_prompt_it_sends_only_for_a_context_with_targets(monkeypatch, context, want):
    monkeypatch.setattr(turn, "_record_cost", lambda resp: 0.001)
    monkeypatch.setenv(turn.KIND_LABELS_ENV, "1")
    c = caller_of(_resp(env("answer", reply="ok")))
    turn.run_turn(message="hi", context=context, history=[], capabilities=CAPS, caller=c)
    sent = c.calls[0]["system"]
    text = sent if isinstance(sent, str) else "".join(b.get("text", "") if isinstance(b, dict) else str(b) for b in sent)
    assert ("TARGETS:" in text) is want


def _config(monkeypatch):
    monkeypatch.setattr(rx, "is_paid_user", lambda u: True)
    from api.middleware.auth_middleware import get_current_user_with_plan
    app = FastAPI()
    app.include_router(rx.router)
    app.dependency_overrides[get_current_user_with_plan] = lambda: {"id": "5d1f0a9e-7b2c-4e11-9a3d-0c7e2f4b1a01", "plan": "pro", "role": "admin"}
    r = TestClient(app, raise_server_exceptions=False).get("/api/agent/config")
    assert r.status_code == 200, r.text
    return r.json()


def test_config_key_is_absent_while_off_and_true_while_on(monkeypatch):
    monkeypatch.delenv(turn.KIND_LABELS_ENV, raising=False)
    assert "kind_labels" not in _config(monkeypatch)
    monkeypatch.setenv(turn.KIND_LABELS_ENV, "0")
    assert "kind_labels" not in _config(monkeypatch)
    monkeypatch.setenv(turn.KIND_LABELS_ENV, "1")
    assert _config(monkeypatch)["kind_labels"] is True


# ── RULE-ONLY mode (UCT_AGENT_KIND_LABELS=rule; DESIGN-KIND-LABELS-1207.md revision 2) ────────────────────────────────────────
@pytest.mark.parametrize("value,mode", [("1", "full"), ("rule", "rule"), ("", None), ("0", None), ("true", None), ("RULE", None), ("full", None)])
def test_the_mode_reads_exactly_1_or_rule(monkeypatch, value, mode):
    monkeypatch.setenv(turn.KIND_LABELS_ENV, value)
    assert turn.kind_labels_mode() == mode
    assert turn.kind_labels_enabled() is (mode is not None)


def test_rule_mode_catalog_lines_are_masters_byte_for_byte_plus_the_one_rule_line(monkeypatch):
    monkeypatch.delenv(turn.KIND_LABELS_ENV, raising=False)
    with turn.kind_labels_request(LABELLED):
        master = turn._catalog_lines(ALL)
    monkeypatch.setenv(turn.KIND_LABELS_ENV, "rule")
    with turn.kind_labels_request(LABELLED):
        rule = turn._catalog_lines(ALL)
    assert rule[:-1] == master and rule[-1] == turn._KIND_LABELS_RULE
    for p in prompts(LABELLED):
        assert p.count(turn._KIND_LABELS_RULE) == 1 and "a ref whose targets list" not in p


def test_rule_mode_needs_a_labelled_request_F2(monkeypatch):
    monkeypatch.delenv(turn.KIND_LABELS_ENV, raising=False)
    off = prompts(BARE)
    monkeypatch.setenv(turn.KIND_LABELS_ENV, "rule")
    assert prompts(BARE) == off
    assert all("TARGETS:" not in p for p in prompts(BARE))


def test_full_mode_is_unchanged_per_line_label_and_rule(monkeypatch):
    monkeypatch.setenv(turn.KIND_LABELS_ENV, "1")
    for p in prompts(LABELLED):
        assert "a ref whose targets list" in p and p.count(turn._KIND_LABELS_RULE) == 1


@pytest.mark.parametrize("mode", ["1", "rule"])
def test_the_config_says_kind_labels_in_either_mode(monkeypatch, mode):
    monkeypatch.setenv(turn.KIND_LABELS_ENV, mode)
    assert _config(monkeypatch)["kind_labels"] is True


# ── AUDIT-2: the request state never leaks from one run_turn to the next in the same thread ─────────────────────────────────
@pytest.mark.parametrize("mode", ["1", "rule"])
def test_two_run_turns_in_one_thread_labelled_then_unlabelled(monkeypatch, mode):
    monkeypatch.setattr(turn, "_record_cost", lambda resp: 0.001)
    monkeypatch.setenv(turn.KIND_LABELS_ENV, mode)

    def system_of(context):
        c = caller_of(_resp(env("answer", reply="ok")))
        turn.run_turn(message="hi", context=context, history=[], capabilities=CAPS, caller=c)
        sent = c.calls[0]["system"]
        return sent if isinstance(sent, str) else "".join(b.get("text", "") if isinstance(b, dict) else str(b) for b in sent)
    first, second = system_of(LABELLED), system_of(BARE)
    assert "TARGETS:" in first
    assert "TARGETS:" not in second and "a ref whose targets list" not in second


# ── planner v2 is labelled from ITS OWN request context (#4205 joint decision, option a) ──────────────────────────────────────
import types  # noqa: E402


def _v2_first_call(context):
    """Run one planner-v2 turn on `context` with a scripted model that answers at once; → (system text, tools json) it SENT."""
    from api.services.uct_agent import turn_v2
    calls = []

    def caller(**kw):
        calls.append(kw)
        return types.SimpleNamespace(content=[types.SimpleNamespace(type="text", text=json.dumps(env("answer", reply="ok")))],
                                     stop_reason="end_turn", usage=types.SimpleNamespace(input_tokens=1, output_tokens=1,
                                     cache_read_input_tokens=0, cache_creation_input_tokens=0))
    try:
        turn_v2.run_turn_v2(message="hi", context=context, history=[], capabilities=CAPS, caller=caller)
    except Exception:   # noqa: BLE001 -- only the FIRST model call's inputs are read here
        pass
    assert calls, "the v2 turn never called the model"
    sysblk = calls[0]["system"]
    text = sysblk if isinstance(sysblk, str) else "".join(b.get("text", "") for b in sysblk)
    return text, json.dumps(calls[0].get("tools") or [])


@pytest.fixture
def _v2_cost(monkeypatch):
    monkeypatch.setattr(turn, "_record_cost", lambda resp: 0.001)


@pytest.mark.parametrize("mode,per_line", [("1", True), ("rule", False)])
def test_v2_with_targets_carries_the_rule_and_in_full_mode_the_per_line_label(monkeypatch, _v2_cost, mode, per_line):
    from api.services.uct_agent import turn_v2
    monkeypatch.setenv(turn.KIND_LABELS_ENV, mode)
    monkeypatch.setenv(turn_v2.TOOLS_ENV, "search")          # the capability tools (their descriptions) on the first call
    system, tools = _v2_first_call(LABELLED)
    assert turn._KIND_LABELS_RULE in system
    assert ("a ref whose targets list" in tools) is per_line


@pytest.mark.parametrize("mode,context", [("", LABELLED), ("1", BARE), ("rule", BARE)], ids=["flag-off", "full-no-targets", "rule-no-targets"])
def test_v2_off_or_without_targets_is_unlabelled(monkeypatch, _v2_cost, mode, context):
    monkeypatch.setenv(turn.KIND_LABELS_ENV, mode)
    system, tools = _v2_first_call(context)
    assert "TARGETS:" not in system and "a ref whose targets list" not in tools


@pytest.mark.parametrize("mode", ["1", "rule"])
def test_v2_after_a_labelled_v1_call_on_the_same_thread_is_unlabelled(monkeypatch, _v2_cost, mode):
    monkeypatch.setenv(turn.KIND_LABELS_ENV, mode)
    c = caller_of(_resp(env("answer", reply="ok")))
    turn.run_turn(message="hi", context=LABELLED, history=[], capabilities=CAPS, caller=c)
    assert turn._KIND_LABELS_REQUEST.get() is False                       # reset in the finally (N1)
    system, tools = _v2_first_call(BARE)
    assert "TARGETS:" not in system and "a ref whose targets list" not in tools


def test_the_request_state_is_reset_after_each_call_and_on_error(monkeypatch, _v2_cost):
    monkeypatch.setenv(turn.KIND_LABELS_ENV, "1")
    with turn.kind_labels_request(LABELLED):
        assert turn.kind_labels_active() is True
    assert turn._KIND_LABELS_REQUEST.get() is False
    with pytest.raises(turn.TurnError):
        turn.run_turn(message="", context=LABELLED, history=[], capabilities=CAPS, caller=caller_of(_resp(env("answer"))))
    assert turn._KIND_LABELS_REQUEST.get() is False


def test_v2_a_resumed_turn_keeps_the_decision_its_start_recorded():
    from api.services.uct_agent import turn_v2
    assert turn_v2._labelled(LABELLED, None) is True and turn_v2._labelled(BARE, None) is False
    assert turn_v2._labelled({}, {"kind_labels": True}) is True          # a resume has no context: its start decided
    assert turn_v2._labelled({}, {"kind_labels": False}) is False and turn_v2._labelled(LABELLED, {}) is False


# what is recorded is THIS request's fact (its context carries targets); the flag is still read when anything is built
@pytest.mark.parametrize("mode,context,recorded", [("1", LABELLED, True), ("rule", LABELLED, True), ("1", BARE, False), ("rule", BARE, False), ("", LABELLED, True)])
def test_v2_start_records_this_turns_own_decision_for_its_resumes(monkeypatch, mode, context, recorded):
    from api.services.uct_agent import turn_v2
    monkeypatch.setenv(turn.KIND_LABELS_ENV, mode)
    monkeypatch.setattr(turn_v2, "_rounds", lambda state, *a, **k: {"state": state})
    out = turn_v2.run_turn_v2(message="hi", context=context, history=[], capabilities=CAPS, caller=lambda **kw: None)
    assert out["state"]["kind_labels"] is recorded


# ── the per-call wrappers forward EVERY argument unchanged (a dropped `meter` once disabled E-1's budget and the caps) ────────
def _forwarded(monkeypatch, mod, wrapper, inner, extra=None):
    import inspect
    seen = {}
    monkeypatch.setattr(mod, inner, lambda **kw: seen.update(kw) or {"ok": True})
    params = [n for n, p in inspect.signature(wrapper).parameters.items() if p.kind is p.KEYWORD_ONLY]
    sent = {n: object() for n in params}
    sent["context"] = {}
    wrapper(**sent, **(extra or {}))
    return params, sent, seen


def test_run_turn_forwards_every_argument(monkeypatch):
    params, sent, seen = _forwarded(monkeypatch, turn, turn.run_turn, "_run_turn")
    assert "meter" in params and len(params) >= 20
    assert seen.keys() == sent.keys() and all(seen[n] is sent[n] for n in params)


def test_run_turn_v2_forwards_every_argument_and_extra_keywords(monkeypatch):
    from api.services.uct_agent import turn_v2
    params, sent, seen = _forwarded(monkeypatch, turn_v2, turn_v2.run_turn_v2, "_turn_v2_body", extra={"later_kw": 7})
    assert "meter" in params
    assert seen.keys() == set(sent) | {"later_kw"} and seen["later_kw"] == 7 and all(seen[n] is sent[n] for n in params)


@pytest.mark.parametrize("mode", ["1", "rule"])
def test_v2_resets_the_request_state_after_it_returns_and_after_it_raises(monkeypatch, mode):
    from api.services.uct_agent import turn_v2
    monkeypatch.setenv(turn.KIND_LABELS_ENV, mode)
    monkeypatch.setattr(turn_v2, "_rounds", lambda state, *a, **k: {"state": state})
    out = turn_v2.run_turn_v2(message="hi", context=LABELLED, history=[], capabilities=CAPS, caller=lambda **kw: None)
    assert out["state"]["kind_labels"] is True                       # it WAS labelled inside the call
    assert turn._KIND_LABELS_REQUEST.get() is False and turn.kind_labels_active() is False
    with pytest.raises(turn.TurnError):
        turn_v2.run_turn_v2(message="", context=LABELLED, history=[], capabilities=CAPS, caller=lambda **kw: None)
    assert turn._KIND_LABELS_REQUEST.get() is False and turn.kind_labels_active() is False
