"""PLAN REPAIR, TARGET KIND (a3k): an op whose target is a KNOWN ref of the WRONG KIND for its action is a plan fault.

Real-model baseline (12-07, category level): a compound plan was right, but its indicator.add ops targeted refs of the wrong
kind; the browser refused the batch and nothing changed. ⛔ blind review F1 (#4152): an action's manifest `target` is its target
ADAPTER's kind, not always the passed ref's kind (multiChart.cell's gridCell takes a chart's ref). So the browser sends, per ref,
the offered adapters that ACCEPT it (`refTargets`: their list(host) holds it — what the executor resolves), beside the context and
never shown to the model; a3k fires only when the action's kind is outside that set. No list of actions.
Holds the server to:
  • a known ref of another kind than the action's declared target → fault a3k_target_kind, with a sentence the model can act on;
  • the right kind → no fault; a ref whose kind is not known (an older browser, a ref missing from the map, an alias the plan
    creates, an action with no declared target) → no fault (exactly as before);
  • an UNKNOWN ref is still never repaired (#4074's ref-shift door), beside a3k or not;
  • flag OFF: nothing changes; flag ON: one repair round, and a repaired plan that keeps a write is a card (propose) — fixing a
    target kind changes WHAT it writes;
  • the router hands `refTargets` to run_turn; refTargets is bounded and dropped whole when malformed.
No paid call: every model response is a fake.
"""
from __future__ import annotations

import importlib

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.services.uct_agent import turn
from tests.test_uct_agent import CAPS, _resp, caller_of, env

rx = importlib.import_module("api.routers.uct_agent")

ADD = {"name": "indicator.add", "domain": "indicator", "target": "indicatorEdits", "risk": "local", "reversible": True,
       "summary": "Add an indicator to a chart.", "hints": None,
       "args": {"type": "object", "properties": {"defId": {"type": "string"}}, "required": ["defId"], "additionalProperties": False}}
NOKIND = {"name": "app.ping", "domain": "app", "target": "", "risk": "local", "reversible": True, "summary": "x", "hints": None,
          "args": {"type": "object", "properties": {}, "required": [], "additionalProperties": False}}
ALL = CAPS + [ADD, NOKIND]
CTX = {"surface": "charts", "charts": [{"ref": "c1", "label": "Chart (SPY)", "symbol": "SPY"}],
       "indicators": [{"ref": "i1", "chart": "Chart (SPY)", "indicators": [{"name": "RSI", "id": "inst:rsi:1"}]}],
       "indicatorEdits": [{"ref": "i2", "chart": "Chart (SPY)"}]}
KINDS = {"c1": ["chart"], "i1": ["indicators"], "i2": ["indicatorEdits"]}
REFS = {"c1", "i1", "i2"}
WRONG = {"action": "indicator.add", "target": "i1", "args": {"defId": "rsi"}}
RIGHT = {"action": "indicator.add", "target": "i2", "args": {"defId": "rsi"}}
ON_CHART = {"action": "indicator.add", "target": "c1", "args": {"defId": "rsi"}}


@pytest.fixture(autouse=True)
def _no_cost(monkeypatch):
    monkeypatch.setattr(turn, "_record_cost", lambda resp: 0.001)
    monkeypatch.delenv(turn.NL1_ENV, raising=False)


@pytest.fixture
def on(monkeypatch):
    monkeypatch.setenv(turn.PLAN_REPAIR_ENV, "1")


@pytest.fixture
def off(monkeypatch):
    monkeypatch.delenv(turn.PLAN_REPAIR_ENV, raising=False)


def faults(ops, kinds=KINDS, refs=REFS):
    return turn.plan_faults(env("apply", ops=ops), turn.validate_manifest(ALL), set(refs), kinds)


def test_a_known_ref_of_the_wrong_kind_is_a_target_kind_fault():
    for op in (WRONG, ON_CHART):
        codes, errors = faults([op])
        assert codes == ["a3k_target_kind"]
        assert len(errors) == 1 and repr(op["target"]) in errors[0] and "indicatorEdits" in errors[0] and KINDS[op["target"]][0] in errors[0]


def test_the_right_kind_is_no_fault():
    assert faults([RIGHT]) == ([], [])
    assert faults([{"action": "chart.setType", "target": "c1", "args": {"type": "bars"}}]) == ([], [])


def test_an_unknown_ref_is_still_never_repaired_beside_a3k_or_alone():
    assert faults([{**RIGHT, "target": "i9"}]) == ([], [])
    assert faults([WRONG, {**RIGHT, "target": "i9"}]) == ([], [])


@pytest.mark.parametrize("kinds", [None, {}, {"c1": ["chart"]}], ids=["older-browser", "empty-map", "ref-missing-from-map"])
def test_a_ref_whose_kind_is_not_known_is_no_fault(kinds):
    assert faults([WRONG], kinds=kinds) == ([], [])


def test_an_action_with_no_declared_target_kind_is_no_fault():
    assert faults([{"action": "app.ping", "target": "c1", "args": {}}]) == ([], [])


def test_an_alias_the_plan_creates_has_no_kind_here_and_is_no_fault():
    create = {"name": "widget.add", "domain": "board", "target": "workspace", "risk": "local", "reversible": True, "summary": "Add.",
              "hints": None, "args": {"type": "object", "properties": {"type": {"type": "string"}, "as": {"type": "string"}},
                                      "required": ["type", "as"], "additionalProperties": False}}
    caps = turn.validate_manifest(ALL + [create])
    plan = env("apply", ops=[{"action": "widget.add", "target": "w0", "args": {"type": "chart", "as": "new1"}},
                             {"action": "chart.setType", "target": "new1", "args": {"type": "bars"}}])
    assert turn.plan_faults(plan, caps, {"w0", "c1"}, {"w0": ["workspace"], "c1": ["chart"]}) == ([], [])


def test_a3k_beside_another_fault_reports_both():
    codes, _ = faults([WRONG, {"action": "chart.setType", "target": "c1", "args": {"kind": "bars"}}])
    assert codes == ["a3k_target_kind", "a4_args_schema"]


def run(c, **kw):
    return turn.run_turn(message="add rsi to spy", context=CTX, history=[], capabilities=ALL, caller=c, **kw)


def test_flag_on_one_repair_round_and_the_repaired_plan_is_a_card(on):
    c = caller_of(_resp(env("apply", ops=[WRONG])), _resp(env("apply", ops=[RIGHT])))
    out = run(c, ref_targets=KINDS)
    assert len(c.calls) == 2 and out["usage"]["repair_cause"] == ["a3k_target_kind"] and out["usage"]["plan_fault"] == ["a3k_target_kind"]
    assert "validation_error" in c.calls[1]["messages"][-1]["content"] and "indicatorEdits" in c.calls[1]["messages"][-1]["content"]
    assert out["envelope"]["disposition"] == "propose" and out["envelope"]["ops"] == [RIGHT]


def test_flag_on_without_ref_targets_nothing_changes(on):
    c = caller_of(_resp(env("apply", ops=[WRONG])), _resp(env("apply", ops=[RIGHT])))
    out = run(c)
    assert len(c.calls) == 1 and "plan_fault" not in out["usage"] and out["envelope"]["ops"] == [WRONG]


def test_flag_off_nothing_changes(off):
    c = caller_of(_resp(env("apply", ops=[WRONG])), _resp(env("apply", ops=[RIGHT])))
    out = run(c, ref_targets=KINDS)
    assert len(c.calls) == 1 and "plan_fault" not in out["usage"] and "repaired" not in out["usage"]
    assert out["envelope"]["disposition"] == "apply" and out["envelope"]["ops"] == [WRONG]


def test_the_router_hands_ref_targets_to_run_turn(monkeypatch):
    seen = {}

    def fake_run_turn(**kw):
        seen.update(kw)
        return {"envelope": {"disposition": "answer", "reply": "ok", "question": None, "ops": [], "unsupported_category": None},
                "usage": {"model": "m", "input_tokens": 0, "output_tokens": 0, "cost_usd": 0.0, "stages": {}}, "title": None}
    monkeypatch.setattr(turn, "run_turn", fake_run_turn)
    monkeypatch.setattr(rx, "is_paid_user", lambda u: True)
    from api.middleware.auth_middleware import get_current_user_with_plan
    app = FastAPI()
    app.include_router(rx.router)
    app.dependency_overrides[get_current_user_with_plan] = lambda: {"id": "5d1f0a9e-7b2c-4e11-9a3d-0c7e2f4b1a01", "plan": "pro", "role": "admin"}
    r = TestClient(app, raise_server_exceptions=False).post("/api/agent/turn", json={"message": "hi", "capabilities": [], "refTargets": KINDS})
    assert r.status_code == 200, r.text
    assert seen.get("ref_targets") == KINDS
    seen.clear()
    TestClient(app, raise_server_exceptions=False).post("/api/agent/turn", json={"message": "hi", "capabilities": []})
    assert seen.get("ref_targets") is None


# ── blind review F1 (#4152): the manifest target is the ADAPTER's kind ───────────────────────────────────────────────────
CELL = {"name": "multiChart.cell", "domain": "multiChart", "target": "gridCell", "risk": "local", "reversible": True,
        "summary": "Change one grid cell.", "hints": "target = that cell's ref from charts.",
        "args": {"type": "object", "properties": {"symbol": {"type": "string"}}, "required": ["symbol"], "additionalProperties": False}}
CELL_OP = {"action": "multiChart.cell", "target": "c1", "args": {"symbol": "ZQA"}}


@pytest.mark.parametrize("sent", [{"c1": "chart"}, {"c1": ["chart", "gridCell"]}], ids=["d6e0da0-kind-string", "accepting-adapters"])
def test_a_grid_cell_plan_on_a_charts_ref_is_never_a3k(sent):
    # at d6e0da0 the browser sent the MINTING kind ("chart") and every correct multiChart.cell plan was a3k; now the browser
    # sends the accepting adapters (gridCell lists the chart's ref), and a value of the old shape is malformed (dropped)
    assert turn.plan_faults(env("apply", ops=[CELL_OP]), turn.validate_manifest(ALL + [CELL]), {"c1"}, sent) == ([], [])


def test_a_ref_no_offered_adapter_accepts_is_a3k_for_any_action():
    codes, _ = turn.plan_faults(env("apply", ops=[CELL_OP]), turn.validate_manifest(ALL + [CELL]), {"c1"}, {"c1": []})
    assert codes == ["a3k_target_kind"]


# ── F1 (4): refTargets is bounded and dropped WHOLE when malformed ──────────────────────────────────────────────────────
@pytest.mark.parametrize("raw", [
    "x", ["c1"], {"c1": "chart"}, {"c1": [1]}, {"c1": ["chart"] * 65}, {"c1": ["x" * 41]}, {"zz9": ["chart"]},
    {("c" * 25): ["chart"]}, {**{f"c{i}": ["chart"] for i in range(1, 3)}},
], ids=["not-a-map", "a-list", "string-value", "non-string-kind", "too-many-kinds", "kind-too-long", "ref-not-in-context",
        "ref-too-long", "more-entries-than-context-refs"])
def test_ref_targets_malformed_or_over_bounds_is_dropped(raw):
    assert turn.bounded_ref_targets(raw, {"c1"}) is None


def test_ref_targets_key_length_bound_holds_even_for_a_published_ref():
    long_ref = "c" * 25
    assert turn.bounded_ref_targets({long_ref: ["chart"]}, {long_ref}) is None
    assert turn.bounded_ref_targets({long_ref[:24]: ["chart"]}, {long_ref[:24]}) == {long_ref[:24]: ["chart"]}


def test_ref_targets_within_bounds_is_kept_and_copied():
    raw = {"c1": ["chart", "gridCell"], "i2": []}
    got = turn.bounded_ref_targets(raw, {"c1", "i2", "w1"})
    assert got == raw and got is not raw


def test_ref_targets_entry_cap(monkeypatch):
    refs = {f"c{i}" for i in range(1, 6)}
    monkeypatch.setattr(turn, "MAX_REF_TARGETS", 4)
    assert turn.bounded_ref_targets({r: ["chart"] for r in refs}, refs) is None
    monkeypatch.setattr(turn, "MAX_REF_TARGETS", 5)
    assert turn.bounded_ref_targets({r: ["chart"] for r in refs}, refs) is not None


def test_run_turn_drops_a_malformed_map_before_the_validator(on):
    c = caller_of(_resp(env("apply", ops=[WRONG])), _resp(env("apply", ops=[RIGHT])))
    # its own i1 entry would be a3k if it were read — but a key the context does not publish drops the WHOLE map
    out = run(c, ref_targets={"i1": ["indicators"], "zz9": ["chart"]})
    assert len(c.calls) == 1 and "plan_fault" not in out["usage"]


# ── blind review B1 (#4152): the browser sends refTargets ONLY while the server repairs plans ───────────────────────────────
def _config(monkeypatch):
    monkeypatch.setattr(rx, "is_paid_user", lambda u: True)
    from api.middleware.auth_middleware import get_current_user_with_plan
    app = FastAPI()
    app.include_router(rx.router)
    app.dependency_overrides[get_current_user_with_plan] = lambda: {"id": "5d1f0a9e-7b2c-4e11-9a3d-0c7e2f4b1a01", "plan": "pro", "role": "admin"}
    r = TestClient(app, raise_server_exceptions=False).get("/api/agent/config")
    assert r.status_code == 200, r.text
    return r.json()


def test_the_config_says_plan_repair_only_while_the_flag_is_exactly_1(monkeypatch):
    monkeypatch.delenv(turn.PLAN_REPAIR_ENV, raising=False)
    assert "plan_repair" not in _config(monkeypatch)
    for v in ("0", "true", "on"):
        monkeypatch.setenv(turn.PLAN_REPAIR_ENV, v)
        assert "plan_repair" not in _config(monkeypatch)
    monkeypatch.setenv(turn.PLAN_REPAIR_ENV, "1")
    assert _config(monkeypatch)["plan_repair"] is True
