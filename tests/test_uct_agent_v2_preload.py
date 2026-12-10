"""V2 PRELOAD (pl-notes V2-LATENCY-1210 (c1); DARK, planner v2 only, v1 untouched).

UCT_AGENT_V2_PRELOAD_ENABLED (exactly "1"; cap UCT_AGENT_V2_PRELOAD_MAX, default 6) lets the server load the browser's routed action names before round 1, so an
acting turn calls its action in round 1 (2 model rounds, not 3). Pinned here:
- OFF (gate unset or not exactly "1", or a cap of 0): every v2 request is byte for byte the no-preload request, the config key is absent and
  the router hands nothing to the loop;
- ON: on a hit the load round is gone; unknown names are dropped; at most the cap is loaded;
- a preload is EXTRA, never "only these": load_actions and the action index stay, and on a miss the model still discovers,
  loads and runs a non-preloaded action in the same turn;
- results, Not-done lines (a failing step, a partial multi-step), targets, approvals (a guarded step is still `propose`)
  and the step events are the same with and without a preload.
No network: every caller is a stand-in."""
import copy
import json
from pathlib import Path
from types import SimpleNamespace as NS

import pytest

from api.services.uct_agent import turn as t1, turn_v2 as v2

ROOT = Path(__file__).resolve().parents[1]
GOLDEN = json.loads((ROOT / "app/src/agent/contract/manifest.golden.json").read_text(encoding="utf-8"))["capabilities"]
CTX = {"charts": [{"ref": "c1", "label": "Chart (SPY)", "symbol": "SPY", "timeframe": "D", "selected": True},
                  {"ref": "c2", "label": "Chart (QQQ)", "symbol": "QQQ", "timeframe": "D"}]}
PRE = ["chart.setType", "chart.setTimeframe", "chart.setSymbol"]
TF = "chart__setTimeframe"


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for k in (v2.TOOLS_ENV, "UCT_AGENT_MODEL", "UCT_AGENT_EFFORT", v2.ROUNDS_ENV, v2.TURN_USD_ENV, v2.PRELOAD_ENV, v2.PRELOAD_MAX_ENV,
              v2.ASK_ENV, v2.TARGET_CHECK_ENV):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(t1, "_record_cost", lambda r: 0.0)


def _on(monkeypatch, cap=None):
    monkeypatch.setenv(v2.PRELOAD_ENV, "1")
    if cap is not None:
        monkeypatch.setenv(v2.PRELOAD_MAX_ENV, cap)


def _usage():
    return NS(input_tokens=0, output_tokens=0, cache_read_input_tokens=0, cache_creation_input_tokens=0)


def _turn(script, preload=None, results=None, message="switch the left chart to weekly"):
    """One v2 turn. `script` items are block lists or callables(kwargs) -> blocks; `results` maps a step's action to the
    browser's outcome (default done). Returns (requests, out, step events)."""
    seen, events = [], []
    steps = {}

    def caller(**kw):
        seen.append(copy.deepcopy(kw))
        item = script[len(seen) - 1]
        blocks = item(kw) if callable(item) else item
        return NS(content=blocks, stop_reason="tool_use" if blocks[0].type == "tool_use" else "end_turn", usage=_usage())

    def on_event(e):
        events.append(copy.deepcopy(e))
        if e.get("t") == "step":
            steps[e["id"]] = e["action"]

    def wait_step(sid):
        return dict((results or {}).get(steps.get(sid), {"status": "done", "receipt": "ok"}))
    out = v2.run_turn_v2(message=message, context=CTX, history=[], capabilities=GOLDEN, caller=caller,
                         on_event=on_event, wait_step=wait_step, preload=preload)
    return seen, out, events


def _use(name, target="c1", args=None, uid="tu1"):
    return NS(type="tool_use", id=uid, name=name, input={"target": target, "args": args if args is not None else {"timeframe": "W"}})


def _load(*names):
    return [NS(type="tool_use", id="tl", name=v2.LOAD_TOOL, input={"names": list(names)})]


def _call_tf(kw):
    assert TF in {t["name"] for t in kw["tools"]}, "a round can call only a loaded tool"
    return [_use(TF)]


DONE = [NS(type="text", text="Done.")]


def _without_ids(events):
    return [{k: v for k, v in e.items() if k != "turnId"} for e in events]


# ── OFF: byte identity ─────────────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("gate,cap", [(None, None), (None, "6"), ("0", "6"), ("true", "6"), (" 1", "6"), ("yes", None),
                                      ("1", "0"), ("1", "-3")])
def test_off_every_request_is_the_no_preload_request(monkeypatch, gate, cap):
    if gate is not None:
        monkeypatch.setenv(v2.PRELOAD_ENV, gate)
    if cap is not None:
        monkeypatch.setenv(v2.PRELOAD_MAX_ENV, cap)
    assert v2.DEFAULT_PRELOAD_MAX == 6 and v2.preload_max() == 0
    base, out0, ev0 = _turn([_load(TF), _call_tf, DONE])
    sent, out1, ev1 = _turn([_load(TF), _call_tf, DONE], preload=PRE)
    assert json.dumps(sent, sort_keys=True, default=str) == json.dumps(base, sort_keys=True, default=str)
    assert "preloaded" not in out1["usage"] and "preloaded_actions" not in json.dumps(sent)
    assert out1["envelope"] == out0["envelope"] and _without_ids(ev1) == _without_ids(ev0)
    state = v2._start("x", CTX, [], GOLDEN, None, None, None, None, None)
    before = copy.deepcopy((state["tools"], state["messages"]))
    assert v2.preload_actions(state, PRE) == 0 and (state["tools"], state["messages"]) == before


# ── ON: the load round is removed on a hit ─────────────────────────────────────────────────────────────────────────────
def test_on_a_hit_the_load_round_is_removed(monkeypatch):
    base, out0, _ = _turn([_load(TF), _call_tf, DONE])
    _on(monkeypatch)
    reqs, out, _ = _turn([_call_tf, DONE], preload=PRE)
    assert len(base) == 3 and len(reqs) == 2                                         # oracle round count: 3 -> 2
    assert out["usage"]["rounds"] == 2 and out0["usage"]["rounds"] == 3
    assert out["envelope"]["steps"] == out0["envelope"]["steps"]                     # the same step, the same outcome
    r1 = reqs[0]
    loaded = [t for t in r1["tools"] if t["name"] in {v2.tool_name(n) for n in PRE}]
    caps = {c["name"]: c for c in t1.validate_manifest(GOLDEN, v2.MAX_CAPABILITIES_V2)}
    assert loaded == [v2.cap_tool(caps[n], lean=True) for n in PRE]                   # browser order, full lean definitions
    assert "cache_control" not in json.dumps(loaded)                                 # after the fixed prefix's mark
    note = t1._block("preloaded_actions", v2.PRELOAD_NOTE.format(names=", ".join(v2.tool_name(n) for n in PRE)))
    assert r1["messages"][-1]["content"].endswith(note) and out["usage"]["preloaded"] == 3
    assert r1["system"] == base[0]["system"]                                         # the prompt is unchanged


# ── ON: extra, never "only these" ──────────────────────────────────────────────────────────────────────────────────────
def test_preload_never_restricts_discovery(monkeypatch):
    _on(monkeypatch)
    state = v2._start("x", CTX, [], GOLDEN, None, None, None, None, None)
    fixed = [t["name"] for t in state["tools"]]
    v2.preload_actions(state, PRE)
    assert [t["name"] for t in state["tools"]][:len(fixed)] == fixed and v2.LOAD_TOOL in fixed
    assert "<action_index>" in state["system"][0]["text"]                            # the whole index stays
    for c in t1.validate_manifest(GOLDEN, v2.MAX_CAPABILITIES_V2):
        assert v2.tool_name(c["name"]) in state["system"][0]["text"]


def test_on_a_miss_the_model_discovers_and_runs_a_non_preloaded_action_in_the_same_turn(monkeypatch):
    _on(monkeypatch)
    other = "chart__setScale"
    assert other not in {v2.tool_name(n) for n in PRE}

    def call_other(kw):
        assert other in {t["name"] for t in kw["tools"]}
        return [_use(other, args={"scale": "log"})]
    reqs, out, ev = _turn([_load(other), call_other, DONE], preload=PRE, message="put the left chart on log scale")
    assert v2.LOAD_TOOL in {t["name"] for t in reqs[0]["tools"]}
    assert other not in {t["name"] for t in reqs[0]["tools"]}
    assert len(reqs) == 3 and [s["action"] for s in out["envelope"]["steps"]] == ["chart.setScale"]
    assert out["envelope"]["steps"][0]["status"] == "done" and [e["action"] for e in ev if e["t"] == "step"] == ["chart.setScale"]


# ── ON: unknown names dropped, the cap respected ───────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("env,cap", [(None, 6), ("x", 6), ("1", 1), ("3", 3), ("6", 6), ("12", 11), ("40", 11)])
def test_unknown_names_are_dropped_and_the_cap_is_respected(monkeypatch, env, cap):
    """The first MAX_LOAD names the browser sent are read; with one unknown name among them at most MAX_LOAD - 1 load."""
    _on(monkeypatch, env)
    assert v2.preload_max() == (6 if env in (None, "x") else min(int(env), v2.MAX_LOAD))
    names = ["nope.nothing"] + [c["name"] for c in GOLDEN[:v2.MAX_LOAD + 5]] + [GOLDEN[0]["name"]]
    state = v2._start("x", CTX, [], GOLDEN, None, None, None, None, None)
    tools0 = len(state["tools"])
    n = v2.preload_actions(state, names)
    first = [c["name"] for c in GOLDEN[:cap]]
    assert n == len(first) == len(state["tools"]) - tools0
    assert [t["name"] for t in state["tools"][tools0:]] == [v2.tool_name(x) for x in first]
    assert "nope" not in json.dumps(state["tools"]) and "nope" not in state["messages"][-1]["content"]


@pytest.mark.parametrize("bad", [[], None, "chart.setTimeframe", ["nope.nothing", 7, None], [{"name": "chart.setType"}]])
def test_nothing_usable_changes_nothing(monkeypatch, bad):
    _on(monkeypatch)
    base, _, _ = _turn([_load(TF), _call_tf, DONE])
    reqs, out, _ = _turn([_load(TF), _call_tf, DONE], preload=bad)
    assert reqs[0] == base[0] and "preloaded" not in out["usage"]


def test_a_repeated_name_is_loaded_and_named_once(monkeypatch):
    _on(monkeypatch)
    state = v2._start("x", CTX, [], GOLDEN, None, None, None, None, None)
    assert v2.preload_actions(state, ["chart.setType", "chart.setType", "chart.setTimeframe"]) == 2
    assert state["messages"][-1]["content"].count("chart__setType") == 1 and state["usage"]["preloaded"] == 2


def test_the_search_layout_never_preloads(monkeypatch):
    _on(monkeypatch)
    monkeypatch.setenv(v2.TOOLS_ENV, "search")
    state = v2._start("x", CTX, [], GOLDEN, None, None, None, None, None)
    before = copy.deepcopy((state["tools"], state["messages"]))
    assert v2.preload_actions(state, PRE) == 0 and (state["tools"], state["messages"]) == before


# ── ON: reporting, targets and approvals are untouched ─────────────────────────────────────────────────────────────────
def test_a_failing_step_is_reported_the_same_with_a_preload(monkeypatch):
    fail = {"chart.setTimeframe": {"status": "failed", "refusal": "the chart did not answer"}}
    _, out0, ev0 = _turn([_load(TF), _call_tf, [NS(type="text", text="It did not work.")]], results=fail)
    _on(monkeypatch)
    _, out1, ev1 = _turn([_call_tf, [NS(type="text", text="It did not work.")]], preload=PRE, results=fail)
    assert out0["envelope"].get("not_done") and out1["envelope"]["not_done"] == out0["envelope"]["not_done"]
    assert out1["envelope"]["steps"] == out0["envelope"]["steps"] and out1["envelope"]["steps"][0]["status"] == "failed"
    assert [e for e in _without_ids(ev1) if e["t"] == "step"] == [dict(e, round=1) for e in _without_ids(ev0) if e["t"] == "step"]


def test_a_partial_multi_step_is_reported_the_same_with_a_preload(monkeypatch):
    two = [_use(TF, uid="a"), _use("chart__setType", target="c2", args={"type": "line"}, uid="b")]
    res = {"chart.setType": {"status": "refused", "refusal": "not on this chart"}}
    _, out0, _ = _turn([_load(TF, "chart__setType"), two, DONE], results=res)
    _on(monkeypatch)
    _, out1, _ = _turn([two, DONE], preload=PRE, results=res)
    st = [(s["action"], s["status"]) for s in out1["envelope"]["steps"]]
    assert st == [(s["action"], s["status"]) for s in out0["envelope"]["steps"]] == [("chart.setTimeframe", "done"), ("chart.setType", "refused")]
    assert out0["envelope"].get("not_done") and out1["envelope"]["not_done"] == out0["envelope"]["not_done"]


def test_targets_and_approval_modes_are_untouched(monkeypatch):
    caps = t1.validate_manifest(GOLDEN, v2.MAX_CAPABILITIES_V2)
    guarded = next(c for c in caps if c["name"] == "chart.resetDefaults")                # a guarded chart action, no args
    assert c_guarded(guarded)
    gname = v2.tool_name(guarded["name"])
    act = [_use(gname, target="c1", args={})]
    _, out0, ev0 = _turn([_load(gname), act, DONE])
    _on(monkeypatch)
    _, out1, ev1 = _turn([act, DONE], preload=[guarded["name"]])
    s0 = [e for e in ev0 if e["t"] == "step"]
    s1 = [e for e in ev1 if e["t"] == "step"]
    assert s0 and s0[0]["mode"] == "propose" and s1[0]["mode"] == "propose"          # still an approval card
    assert (s1[0]["action"], s1[0]["target"], s1[0]["args"]) == (s0[0]["action"], s0[0]["target"], s0[0]["args"])
    bad = [_use(TF, target="c9")]                                                    # an unknown target is refused as before
    _, o_bad, e_bad = _turn([bad, DONE], preload=PRE)
    assert not [e for e in e_bad if e["t"] == "step"]


def c_guarded(c):
    return c["name"] not in t1.EXPLICIT_OK_ACTIONS and (c["risk"] == "confirm" or c.get("reversible") is False)


# ── the config and the router ──────────────────────────────────────────────────────────────────────────────────────────
from tests.test_uct_agent_planner_v2 import app  # noqa: E402,F401  (the router app fixture)


def _config(app):  # noqa: F811
    from fastapi.testclient import TestClient
    return TestClient(app).get("/api/agent/config").json()


@pytest.mark.parametrize("gate,cap,expect", [(None, None, None), (None, "6", None), ("true", "6", None), ("1", None, 6),
                                             ("1", "0", None), ("1", "3", 3), ("1", "40", 12)])
def test_the_config_serves_the_cap_only_when_on(app, monkeypatch, gate, cap, expect):  # noqa: F811
    monkeypatch.setenv(v2.PLANNER_ENV, "v2")
    if gate is not None:
        monkeypatch.setenv(v2.PRELOAD_ENV, gate)
    if cap is not None:
        monkeypatch.setenv(v2.PRELOAD_MAX_ENV, cap)
    c = _config(app)
    assert c.get("v2_preload") == expect and (("v2_preload" in c) == (expect is not None))


@pytest.mark.parametrize("env,sent,expect", [("1", PRE, PRE), ("1", None, None), ("1", [], None), (None, PRE, None), ("0", PRE, None)])
def test_the_router_hands_the_preload_to_v2_only_when_on(app, monkeypatch, env, sent, expect):  # noqa: F811
    from fastapi.testclient import TestClient
    seen = []

    def fake_v2(**kw):
        seen.append(kw)
        raise t1.TurnError("stop here")
    monkeypatch.setattr(v2, "run_turn_v2", fake_v2)
    monkeypatch.setenv(v2.PLANNER_ENV, "v2")
    if env is not None:
        monkeypatch.setenv(v2.PRELOAD_ENV, env)
    body = {"message": "switch the left chart to weekly", "context": CTX, "capabilities": GOLDEN[:20], **({"preload": sent} if sent is not None else {})}
    TestClient(app).post("/api/agent/turn/stream", json=body)
    assert len(seen) == 1 and seen[0].get("preload") == expect and (("preload" in seen[0]) == (expect is not None))


def test_planner_v1_never_sees_the_preload(app, monkeypatch):  # noqa: F811
    from fastapi.testclient import TestClient
    calls = []
    monkeypatch.setenv(v2.PLANNER_ENV, "v1")
    monkeypatch.setenv(v2.PRELOAD_ENV, "1")
    monkeypatch.setattr(v2, "run_turn_v2", lambda **kw: calls.append(("v2", kw)))

    def spy(**kw):
        calls.append(("v1", kw))
        raise t1.TurnError("stop here")
    monkeypatch.setattr(t1, "run_turn", spy)
    TestClient(app).post("/api/agent/turn/stream", json={"message": "switch the left chart to weekly", "context": CTX,
                                                         "capabilities": GOLDEN[:20], "preload": PRE})
    assert [c[0] for c in calls] == ["v1"] and calls[0][1].get("v2") is None
