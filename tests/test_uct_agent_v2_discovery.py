"""V2 DISCOVERY (C:/w/pl-notes/V2-FUNDAMENTALS-1208.md gap 4; planner v2 only, v1 untouched).

(a) the browser's routed actions (TurnIn.preload) are loaded before round 1: an acting turn calls its action in round 1
    (2 rounds, not 3), with the actions' full lean descriptions; unknown names, non-lists and the search layout load
    nothing; at most MAX_LOAD; no preload = master's turn.
(b) INDEX_LINES_ENV=full: index lines are the summary's first sentence + the hints' first sentence, the manifest's own
    words (a knob: default is master's 32-character stub, because the index rides every round under the owner's cap).
(c) calendar.* / breadth.* are filed under [data], not the "everything else" fallback.
(d) an unknown action in the index layout points at <action_index>, not at domain tools that layout does not have.
(e) load_actions says which names past MAX_LOAD it did not load.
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


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for k in (v2.TOOLS_ENV, v2.INDEX_LINES_ENV, "UCT_AGENT_MODEL", "UCT_AGENT_EFFORT", v2.ROUNDS_ENV, v2.TURN_USD_ENV, v2.PRELOAD_MAX_ENV):
        monkeypatch.delenv(k, raising=False)


def _usage():
    return NS(input_tokens=0, output_tokens=0, cache_read_input_tokens=0, cache_creation_input_tokens=0)


def _turn(script, preload=None, caps=None):
    """Run one v2 turn; `script` items are lists of blocks or callables(kwargs) -> blocks. Returns (requests, out)."""
    seen = []

    def caller(**kw):
        seen.append(copy.deepcopy(kw))
        item = script[len(seen) - 1]
        blocks = item(kw) if callable(item) else item
        return NS(content=blocks, stop_reason="tool_use" if blocks[0].type == "tool_use" else "end_turn", usage=_usage())
    out = v2.run_turn_v2(message="switch the left chart to weekly", context=CTX, history=[], capabilities=caps or GOLDEN,
                         caller=caller, on_event=lambda e: None, wait_step=lambda sid: {"status": "done"}, preload=preload)
    return seen, out


def _call_tf(kw):
    names = {t["name"] for t in kw["tools"]}
    assert "chart__setTimeframe" in names, "round 1 can call only a loaded tool"
    return [NS(type="tool_use", id="tu1", name="chart__setTimeframe", input={"target": "c1", "args": {"timeframe": "W"}})]


# ── (a) preload ────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_preloaded_actions_are_callable_in_round_one_two_rounds_not_three():
    reqs, out = _turn([_call_tf, [NS(type="text", text="Done.")]], preload=PRE)
    assert len(reqs) == 2 and out["envelope"]["steps"][0]["status"] == "done"
    r1 = reqs[0]
    loaded = [t for t in r1["tools"] if t["name"] in {v2.tool_name(n) for n in PRE}]
    assert [t["name"] for t in loaded] == [v2.tool_name(n) for n in PRE]           # in the browser's order
    caps = {c["name"]: c for c in t1.validate_manifest(GOLDEN, v2.MAX_CAPABILITIES_V2)}
    assert loaded == [v2.cap_tool(caps[n], lean=True) for n in PRE]                 # the full lean descriptions
    assert "cache_control" not in json.dumps(loaded)                                # after the fixed tools' mark
    user = r1["messages"][-1]["content"]
    assert user.endswith(t1._block("preloaded_actions", v2.PRELOAD_NOTE.format(names=", ".join(v2.tool_name(n) for n in PRE))))
    assert out["usage"]["preloaded"] == 3


def test_without_preload_the_turn_is_masters_load_then_act():
    load = [NS(type="tool_use", id="tl", name="load_actions", input={"names": ["chart__setTimeframe"]})]
    reqs, out = _turn([load, _call_tf, [NS(type="text", text="Done.")]])
    assert len(reqs) == 3 and "preloaded" not in out["usage"]
    assert "preloaded_actions" not in json.dumps(reqs[0]["messages"])
    assert [t["name"] for t in reqs[0]["tools"]] == [t["name"] for t in v2.build_index_tools(False)]
    for bad in ([], None, "chart.setTimeframe", ["nope.nothing", 7, None]):          # nothing usable: nothing changes
        r2, o2 = _turn([load, _call_tf, [NS(type="text", text="Done.")]], preload=bad)
        assert r2[0]["tools"] == reqs[0]["tools"] and r2[0]["messages"] == reqs[0]["messages"] and "preloaded" not in o2["usage"]


@pytest.mark.parametrize("env,cap", [(None, 6), ("6", 6), ("12", 11), ("40", 11), ("3", 3), ("0", 0), ("-2", 0), ("x", 6)])
def test_preload_drops_unknown_names_and_loads_the_first_preload_max(monkeypatch, env, cap):
    """Default 6 (12-08 decision); UCT_AGENT_V2_PRELOAD_MAX clamps to 0..MAX_LOAD; the browser's first MAX_LOAD names are
    read, so with one unknown name among them at most MAX_LOAD - 1 load."""
    if env is not None:
        monkeypatch.setenv(v2.PRELOAD_MAX_ENV, env)
    assert v2.DEFAULT_PRELOAD_MAX == 6 and v2.preload_max() == min(max(int(env) if env and env.lstrip("-").isdigit() else 6, 0), v2.MAX_LOAD)
    names = ["nope.nothing"] + [c["name"] for c in GOLDEN[:v2.MAX_LOAD + 5]] + [GOLDEN[0]["name"]]
    state = v2._start("x", CTX, [], GOLDEN, None, None, None, None, None)
    tools0 = len(state["tools"])
    n = v2.preload_actions(state, names)
    first = [c["name"] for c in GOLDEN[:cap]]
    assert n == len(first) == len(state["tools"]) - tools0
    assert [t["name"] for t in state["tools"][tools0:]] == [v2.tool_name(x) for x in first]
    assert ("preloaded_actions" in state["messages"][-1]["content"]) == (cap > 0)


def test_search_layout_never_preloads(monkeypatch):
    monkeypatch.setenv(v2.TOOLS_ENV, "search")
    state = v2._start("x", CTX, [], GOLDEN, None, None, None, None, None)
    before = copy.deepcopy(state["tools"]), copy.deepcopy(state["messages"])
    assert v2.preload_actions(state, PRE) == 0 and (state["tools"], state["messages"]) == before


def test_the_model_can_still_load_more_after_a_preload():
    more = [NS(type="tool_use", id="tl", name="load_actions", input={"names": ["chart__compare"]})]
    reqs, _ = _turn([more, [NS(type="text", text="ok")]], preload=PRE)
    assert "chart__compare" in {t["name"] for t in reqs[1]["tools"]}


# ── (b) index lines ────────────────────────────────────────────────────────────────────────────────────────────────────
def test_index_lines_default_is_masters_32_character_stub():
    caps = t1.validate_manifest(GOLDEN, v2.MAX_CAPABILITIES_V2)
    for a in caps:
        assert v2.index_summary(a) == v2._short(a["summary"], v2.INDEX_SUMMARY_CHARS)


def test_index_lines_full_are_the_manifests_own_first_sentences(monkeypatch):
    monkeypatch.setenv(v2.INDEX_LINES_ENV, "full")
    caps = t1.validate_manifest(GOLDEN, v2.MAX_CAPABILITIES_V2)
    longer = 0
    for a in caps:
        line = v2.index_summary(a)
        summ = " ".join(a["summary"].split())
        assert line.startswith(v2._first_sentence(summ)) and summ.startswith(v2._first_sentence(summ))
        hint = v2._first_sentence(a.get("hints")) if a.get("hints") else ""
        assert line == v2._first_sentence(summ) + (f" {hint}" if hint else "")
        assert not hint or " ".join(str(a["hints"]).split()).startswith(hint)       # no new wording, no cut word
        assert "…" not in line or "…" in summ + str(a.get("hints") or "")
        longer += len(line) > v2.INDEX_SUMMARY_CHARS + 1
    assert longer > len(caps) * 0.9
    assert v2._first_sentence("Show 1.5x the bars. Then more.") == "Show 1.5x the bars."
    assert v2._first_sentence("no end mark") == "no end mark"


# ── (c) domains ────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_calendar_and_breadth_are_market_data():
    assert v2.domain_for("calendar.earnings") == "data" and v2.domain_for("breadth.show") == "data"
    caps = [c for c in t1.validate_manifest(GOLDEN, v2.MAX_CAPABILITIES_V2) if c["name"].split(".")[0] in ("calendar", "breadth")]
    assert caps, "the golden manifest carries calendar / breadth actions"
    idx = v2.action_index(caps)
    assert idx.startswith("[data]\n") and "[history]" not in idx
    assert "earnings calendar" in v2._DOMAIN_TITLE["data"] and "breadth" not in v2._DOMAIN_TITLE["history"]


# ── (d) unknown action guidance ────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("layout,expect,never", [("index", "<action_index>", "domain tool"), ("search", "ask a domain tool", "<action_index>")])
def test_unknown_action_guidance_matches_the_layout(monkeypatch, layout, expect, never):
    if layout == "search":
        monkeypatch.setenv(v2.TOOLS_ENV, "search")
        monkeypatch.setenv(v2.TURN_USD_ENV, "5")          # the search layout's reservation is over $0.25 (a test-only cap)
    bogus = [NS(type="tool_use", id="tx", name="chart__noSuchAction", input={"target": "c1", "args": {}})]
    reqs, _ = _turn([bogus, [NS(type="text", text="ok")]])
    res = json.dumps(reqs[1]["messages"][-1]["content"])
    assert "unknown action" in res and expect in res and never not in res


# ── (e) load_actions past MAX_LOAD ─────────────────────────────────────────────────────────────────────────────────────
def test_load_actions_names_what_it_did_not_load_past_the_limit():
    state = v2._start("x", CTX, [], GOLDEN, None, None, None, None, None)
    names = [v2.tool_name(c["name"]) for c in GOLDEN[:v2.MAX_LOAD + 2]]
    text, err, misses = v2.load_actions(state, names)
    assert not err and misses == 0
    assert len(state["tools"]) == len(v2.build_index_tools(False)) + v2.MAX_LOAD
    assert f"past the {v2.MAX_LOAD}-name limit" in text and names[-1] in text and names[-2] in text
    text12, _, _ = v2.load_actions(v2._start("x", CTX, [], GOLDEN, None, None, None, None, None), names[:v2.MAX_LOAD])
    assert "limit" not in text12


# ── the router passes the browser's preload to planner v2 only ──────────────────────────────────────────────────────────
from tests.test_uct_agent_planner_v2 import app  # noqa: E402,F401  (the router app fixture)


@pytest.mark.parametrize("sent,expect", [(PRE, PRE), (None, None), ([], None)])
def test_the_router_hands_the_preload_to_v2_only(app, monkeypatch, sent, expect):  # noqa: F811
    from fastapi.testclient import TestClient
    seen = []

    def fake_v2(**kw):
        seen.append(kw)
        raise t1.TurnError("stop here")
    monkeypatch.setattr(v2, "run_turn_v2", fake_v2)
    monkeypatch.setenv(v2.PLANNER_ENV, "v2")
    body = {"message": "switch the left chart to weekly", "context": CTX, "capabilities": GOLDEN[:20], **({"preload": sent} if sent is not None else {})}
    TestClient(app).post("/api/agent/turn/stream", json=body)
    assert len(seen) == 1 and seen[0].get("preload") == expect
    bad = TestClient(app).post("/api/agent/turn/stream", json={**body, "preload": "chart.setType"})   # not a list: refused
    assert bad.status_code == 422 and len(seen) == 1


def test_planner_v1_never_sees_the_preload(app, monkeypatch):  # noqa: F811
    from fastapi.testclient import TestClient
    calls = []
    monkeypatch.setenv(v2.PLANNER_ENV, "v1")
    monkeypatch.setattr(v2, "run_turn_v2", lambda **kw: calls.append(("v2", kw)))
    real = t1.run_turn

    def spy(**kw):
        calls.append(("v1", kw))
        raise t1.TurnError("stop here")
    monkeypatch.setattr(t1, "run_turn", spy)
    TestClient(app).post("/api/agent/turn/stream", json={"message": "switch the left chart to weekly", "context": CTX,
                                                         "capabilities": GOLDEN[:20], "preload": PRE})
    assert [c[0] for c in calls] == ["v1"] and calls[0][1].get("v2") is None and "preload" not in calls[0][1]
    del real


def test_a_repeated_preload_name_is_loaded_and_named_once():
    state = v2._start("x", CTX, [], GOLDEN, None, None, None, None, None)
    assert v2.preload_actions(state, ["chart.setType", "chart.setType", "chart.setTimeframe"]) == 2
    assert state["messages"][-1]["content"].count("chart__setType") == 1 and state["usage"]["preloaded"] == 2
