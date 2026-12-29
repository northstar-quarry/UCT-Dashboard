"""V2 LAYOUT REFS (C:/w/pl-notes/V2-CHART-REFS-1210.md; DARK): UCT_AGENT_V2_LAYOUT_REFS_ENABLED exactly "1" serves `v2_layout_refs: true`
to ADMINS; the v2 request changes ONLY when the context carries the layout (one prompt line + an `anchor` field on chart-kind
tools). Flag off, or a context without layout: every v2 request is byte for byte origin/master's (9b2c540b) on the GOLDEN
manifest, tool schemas included (AUDIT-1/AUDIT-2 12-10)."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pytest

from api.routers import uct_agent as rx
from api.services.uct_agent import turn
from api.services.uct_agent import turn_v2 as v2
from tests.test_uct_agent_planner_v2 import resp, scripted, text, tool_use, waiter

GOLDEN = json.loads(Path(__file__).resolve().parents[1].joinpath("app/src/agent/contract/manifest.golden.json").read_text(encoding="utf-8"))["capabilities"]
MSG = "make the one under QQQ weekly"
CTX_PLAIN = {"surface": "charts", "charts": [
    {"ref": "c1", "label": "Top-left chart (SPY)", "position": "top-left", "symbol": "SPY", "timeframe": "D"},
    {"ref": "c2", "label": "Top-right chart (QQQ)", "position": "top-right", "symbol": "QQQ", "timeframe": "D"}]}
CTX_GRID = {"surface": "charts", "charts": [
    {**CTX_PLAIN["charts"][0], "grid": {"row": 0, "col": 0, "rows": 1, "cols": 2, "rowSpan": 1, "colSpan": 1},
     "neighbors": {"above": None, "below": None, "left": None, "right": ["c2"]}},
    {**CTX_PLAIN["charts"][1], "grid": {"row": 0, "col": 1, "rows": 1, "cols": 2, "rowSpan": 1, "colSpan": 1},
     "neighbors": {"above": None, "below": None, "left": ["c1"], "right": None}}]}
H = lambda o: hashlib.sha256(json.dumps(o, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:16]  # noqa: E731

#: origin/master 9b2c540b (#4572), flag off: system / tools / messages per roles × ask × tools mode × context, built by that master's
#: own turn_v2 on its own GOLDEN. Refreshed 12-10 from 8bf69b02: #4580 changed chart.setSession in the GOLDEN manifest (+overnight),
#: which moves the four search-layout tools hashes only; the index layout, system and messages are unchanged.
#: Refreshed 12-28 (#6678): calendar.day's summary and hints name a whole week. Built by master 87e2290a6's own turn_v2 (it reproduced every
#: older pin on the older GOLDEN first); again only the four search-layout tools hashes move. Again 12-28 for calendar.day's hints ("next week" is passed as said), the same way.
#: The pin is only meaningful against the GOLDEN it was built on: GOLDEN_SHA256 below fails first, by name, when master moves it.
GOLDEN_SHA256 = "d31ead29b837659b5828648ca66a90aae531d08255cfedfcc92f20411eb3e172"
MERGE_BASE = {
    "roles0/ask0/index/grid": {"messages": "f7f3fa0ac68766e1", "system": "9dd3379015b15a37", "tools": "f4a8670deef92cf9"},
    "roles0/ask0/index/plain": {"messages": "1a60df35bf9a1d07", "system": "9dd3379015b15a37", "tools": "f4a8670deef92cf9"},
    "roles0/ask0/search/grid": {"messages": "f7f3fa0ac68766e1", "system": "897a4910365a766e", "tools": "1bda9956da884d51"},
    "roles0/ask0/search/plain": {"messages": "1a60df35bf9a1d07", "system": "897a4910365a766e", "tools": "1bda9956da884d51"},
    "roles0/ask1/index/grid": {"messages": "f7f3fa0ac68766e1", "system": "c2aabf8a04935412", "tools": "eb814d619b8e6a32"},
    "roles0/ask1/index/plain": {"messages": "1a60df35bf9a1d07", "system": "c2aabf8a04935412", "tools": "eb814d619b8e6a32"},
    "roles0/ask1/search/grid": {"messages": "f7f3fa0ac68766e1", "system": "4fb5cc0efac69f25", "tools": "6fcdd1e3c931c982"},
    "roles0/ask1/search/plain": {"messages": "1a60df35bf9a1d07", "system": "4fb5cc0efac69f25", "tools": "6fcdd1e3c931c982"},
    "roles1/ask0/index/grid": {"messages": "f7f3fa0ac68766e1", "system": "9dd3379015b15a37", "tools": "f4a8670deef92cf9"},
    "roles1/ask0/index/plain": {"messages": "1a60df35bf9a1d07", "system": "9dd3379015b15a37", "tools": "f4a8670deef92cf9"},
    "roles1/ask0/search/grid": {"messages": "f7f3fa0ac68766e1", "system": "897a4910365a766e", "tools": "60a36100960370d6"},
    "roles1/ask0/search/plain": {"messages": "1a60df35bf9a1d07", "system": "897a4910365a766e", "tools": "60a36100960370d6"},
    "roles1/ask1/index/grid": {"messages": "f7f3fa0ac68766e1", "system": "c2aabf8a04935412", "tools": "eb814d619b8e6a32"},
    "roles1/ask1/index/plain": {"messages": "1a60df35bf9a1d07", "system": "c2aabf8a04935412", "tools": "eb814d619b8e6a32"},
    "roles1/ask1/search/grid": {"messages": "f7f3fa0ac68766e1", "system": "4fb5cc0efac69f25", "tools": "f288fbffe0b26f44"},
    "roles1/ask1/search/plain": {"messages": "1a60df35bf9a1d07", "system": "4fb5cc0efac69f25", "tools": "f288fbffe0b26f44"},
}


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    for k in (v2.PLANNER_ENV, v2.TOOLS_ENV, v2.ASK_ENV, turn.TARGET_ROLES_ENV, v2.LAYOUT_REFS_ENV, v2.TARGET_CHECK_ENV, v2.TARGET_CHECK_INSIST_ENV):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv(v2.PLANNER_ENV, "v2")
    # (#4549 AUDIT B1) layout refs arm ONLY with the v2 target check on: every test below runs with the check on unless it says not
    monkeypatch.setenv(v2.TARGET_CHECK_ENV, "1")
    monkeypatch.setattr(turn, "_record_cost", lambda r: 0.0)


def _wire(monkeypatch, admin=True):
    out = {}
    for roles in ("0", "1"):
        monkeypatch.setenv(turn.TARGET_ROLES_ENV, roles)
        for ask in ("0", "1"):
            monkeypatch.setenv(v2.ASK_ENV, ask)
            for mode in ("index", "search"):
                monkeypatch.setenv(v2.TOOLS_ENV, mode)
                for cn, ctx in (("plain", CTX_PLAIN), ("grid", CTX_GRID)):
                    s = v2._start(MSG, ctx, [], GOLDEN, None, None, None, None, "tok", layout_admin=admin)
                    out[f"roles{roles}/ask{ask}/{mode}/{cn}"] = {"system": H(s["system"]), "tools": H(s["tools"]), "messages": H(s["messages"]),
                                                                 "_s": s}
    return out


def test_the_merge_base_pin_was_built_on_this_golden_manifest():
    """MERGE_BASE is master's flag-off bytes ON THIS GOLDEN; a GOLDEN change on master (e.g. #4580) moves the tool bytes for
    every PR. Refresh MERGE_BASE by building the same shapes with origin/master's own code, never by copying this branch's output."""
    got = hashlib.sha256(Path(__file__).resolve().parents[1].joinpath("app/src/agent/contract/manifest.golden.json").read_bytes()).hexdigest()
    assert got == GOLDEN_SHA256, "manifest.golden.json moved: rebuild MERGE_BASE from origin/master's turn_v2 + GOLDEN"


# ── the reader and the config key ──────────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("val", [None, "", "0", "true", "on", " 1", "1 ", "yes", "TRUE"])
def test_off_unless_exactly_1_and_the_config_key_is_absent(monkeypatch, val):
    if val is not None:
        monkeypatch.setenv(v2.LAYOUT_REFS_ENV, val)
    assert v2.layout_refs_enabled() is False
    assert "v2_layout_refs" not in rx.agent_config(user={"id": 1, "role": "admin"})


def test_on_for_admins_only(monkeypatch):
    monkeypatch.setenv(v2.LAYOUT_REFS_ENV, "1")
    assert v2.layout_refs_enabled() is True
    assert rx.agent_config(user={"id": 1, "role": "admin"})["v2_layout_refs"] is True
    for u in ({"id": 2}, {"id": 2, "role": "member"}, {"id": 2, "role": "Admin"}):
        assert "v2_layout_refs" not in rx.agent_config(user=u)


# ── #4549 AUDIT B1: layout refs NEVER arm without the target check (its verifier is what checks an anchored step) ─────────────────
@pytest.mark.parametrize("check", [None, "", "0", "true"])
def test_layout_on_with_the_target_check_off_is_off_the_key_is_absent_and_the_wire_is_master(monkeypatch, check):
    monkeypatch.setenv(v2.LAYOUT_REFS_ENV, "1")
    if check is None:
        monkeypatch.delenv(v2.TARGET_CHECK_ENV, raising=False)
    else:
        monkeypatch.setenv(v2.TARGET_CHECK_ENV, check)
    assert v2.target_check_mode() is None
    assert v2.layout_refs_enabled() is False
    cfg = rx.agent_config(user={"id": 1, "role": "admin"})
    assert "v2_layout_refs" not in cfg and "v2_target_check" not in cfg
    # a browser that still sends grid / neighbors gets master's bytes: no layout rule, no anchor field
    got = _wire(monkeypatch)
    for k, v in got.items():
        assert {kk: vv for kk, vv in v.items() if kk != "_s"} == MERGE_BASE[k], k
        assert v["_s"].get("layout") is not True, k


def test_layout_on_needs_the_check_in_either_mode(monkeypatch):
    monkeypatch.setenv(v2.LAYOUT_REFS_ENV, "1")
    for insist in ("", "apply"):
        monkeypatch.setenv(v2.TARGET_CHECK_INSIST_ENV, insist)
        assert v2.layout_refs_enabled() is True
        assert rx.agent_config(user={"id": 1, "role": "admin"})["v2_layout_refs"] is True


# ── #4549 x #4562: the layout key and the yield key are gated INDEPENDENTLY (each present only with its own flags) ───────────────
@pytest.mark.parametrize("layout_on, yield_on", [(False, False), (True, False), (False, True), (True, True)])
def test_the_layout_key_and_the_yield_key_are_independent(monkeypatch, layout_on, yield_on):
    monkeypatch.setenv(v2.ASK_ENV, "1")                           # the yield key also needs v2_ask (#4562); the planner is v2 (fixture)
    monkeypatch.delenv(v2.LAYOUT_REFS_ENV, raising=False)
    monkeypatch.delenv(v2.FASTPATH_ENV, raising=False)
    if layout_on:
        monkeypatch.setenv(v2.LAYOUT_REFS_ENV, "1")                # (the target check is on: fixture)
    if yield_on:
        monkeypatch.setenv(v2.FASTPATH_ENV, "1")
    cfg = rx.agent_config(user={"id": 1, "role": "admin"})
    assert ("v2_layout_refs" in cfg) is layout_on
    assert ("v2_fastpath" in cfg) is yield_on
    if layout_on:
        assert cfg["v2_layout_refs"] is True
    if yield_on:
        assert cfg["v2_fastpath"] == "yield"


def test_the_flag_name():
    assert v2.LAYOUT_REFS_ENV == "UCT_AGENT_V2_LAYOUT_REFS_ENABLED"


# ── WIRE: flag off = the merge-base bytes (GOLDEN, tools included); flag on + plain context = the same ─────────────────────────
def test_wire_flag_off_is_the_merge_base_bytes(monkeypatch):
    got = {k: {kk: vv for kk, vv in v.items() if kk != "_s"} for k, v in _wire(monkeypatch).items()}
    assert got == MERGE_BASE


def test_wire_flag_on_without_layout_in_the_context_is_the_merge_base_bytes(monkeypatch):
    monkeypatch.setenv(v2.LAYOUT_REFS_ENV, "1")
    got = _wire(monkeypatch)
    for k, v in got.items():
        if k.endswith("/plain"):
            assert {kk: vv for kk, vv in v.items() if kk != "_s"} == MERGE_BASE[k], k


def test_wire_flag_on_twin_with_layout_changes_only_the_rule_and_the_anchor_field(monkeypatch):
    off = _wire(monkeypatch)
    monkeypatch.setenv(v2.LAYOUT_REFS_ENV, "1")
    on = _wire(monkeypatch)
    for k in on:
        if not k.endswith("/grid"):
            continue
        a, b = off[k]["_s"], on[k]["_s"]
        assert b["messages"] == a["messages"], k                                           # the context bytes are the browser's
        sa, sb = a["system"][0]["text"], b["system"][0]["text"]
        assert sb == sa + "\n\n" + v2.V2_LAYOUT_RULE, k                                     # exactly one line, last
        assert a.get("layout") is None and b.get("layout") is True
        ta, tb = a["tools"], b["tools"]
        assert len(ta) == len(tb)
        for x, y in zip(ta, tb):
            if x == y:
                continue
            props = dict(y["input_schema"]["properties"])
            assert props.pop("anchor") == v2.ANCHOR_SCHEMA, (k, y["name"])
            assert {**y, "input_schema": {**y["input_schema"], "properties": props,
                                          "required": [r for r in y["input_schema"]["required"] if r != "anchor"]}} == x, (k, y["name"])
        if k.split("/")[2] == "search":
            assert any("anchor" in t.get("input_schema", {}).get("properties", {}) for t in tb), k


def test_flag_on_cost_worst_case_is_pinned(monkeypatch):
    """the flagship cost: the most the flag adds to one v2 request on GOLDEN (search layout: every chart-kind tool carries anchor)"""
    off = _wire(monkeypatch)
    monkeypatch.setenv(v2.LAYOUT_REFS_ENV, "1")
    on = _wire(monkeypatch)
    n = lambda s: len(json.dumps(s["system"], ensure_ascii=False)) + len(json.dumps(s["tools"], ensure_ascii=False))  # noqa: E731
    added = {k: n(on[k]["_s"]) - n(off[k]["_s"]) for k in on if k.endswith("/grid")}
    # index layout (the default): the rule line only, until a chart tool is loaded (+ its anchor field, lean); search layout:
    # every DEFERRED chart-kind tool carries the anchor field (billed only once tool search loads it)
    assert {k: v for k, v in added.items() if "/index/" in k} == {k: 555 for k in added if "/index/" in k}
    assert {k: v for k, v in added.items() if "/search/" in k} == {k: 32535 for k in added if "/search/" in k}


def test_anchor_only_on_chart_kinds_never_a_query():
    for a in (turn.validate_manifest([g])[0] for g in GOLDEN):
        t = v2.cap_tool(a, layout=True)
        has = "anchor" in t["input_schema"]["properties"]
        assert has == (a.get("target") in v2.CHART_TARGET_KINDS and not a.get("query")), a["name"]
        assert "anchor" not in v2.cap_tool(a)["input_schema"]["properties"]                # never without layout


# ── the anchor on a step: a valid one rides on the event; an invalid one is a tool error (never a silent null) ──────────────
def _turn(monkeypatch, ctx, anchor, events, layout_admin=True):
    c = scripted(resp(tool_use("load_actions", {"names": ["chart__setTimeframe"]}, "t0")),
                 resp(tool_use("chart__setTimeframe", {"target": "c2", "args": {"timeframe": "W"}, "anchor": anchor}, "t1")),
                 resp(text("Done.")))
    v2.run_turn_v2(message=MSG, context=ctx, history=[], capabilities=GOLDEN, caller=c, meter=None,
                   on_event=events.append, wait_step=waiter({"status": "done", "receipt": "ok"}), layout_admin=layout_admin)
    return c


# ── #4549 AUDIT B1 + (4): the server arms layout ONLY for an admin caller with the target check on ─────────────────────────────
def test_a_non_admin_crafted_layout_context_gets_master_bytes(monkeypatch):
    monkeypatch.setenv(v2.LAYOUT_REFS_ENV, "1")
    assert v2.layout_refs_enabled() is True
    got = _wire(monkeypatch, admin=False)
    for k, v in got.items():
        assert {kk: vv for kk, vv in v.items() if kk != "_s"} == MERGE_BASE[k], k
        assert v["_s"].get("layout") is not True, k


@pytest.mark.parametrize("admin, check", [(False, "1"), (True, None), (False, None)])
def test_an_anchor_is_never_offered_unless_admin_and_check(monkeypatch, admin, check):
    monkeypatch.setenv(v2.LAYOUT_REFS_ENV, "1")
    if check is None:
        monkeypatch.delenv(v2.TARGET_CHECK_ENV, raising=False)
    events = []
    c = _turn(monkeypatch, CTX_GRID, {"ref": "c1", "side": "below"}, events, layout_admin=admin)
    first = c.calls[0]
    assert v2.V2_LAYOUT_RULE not in json.dumps(first.get("system"))
    assert '"anchor"' not in json.dumps(first.get("tools"))
    for call in c.calls:
        assert '"anchor"' not in json.dumps(call.get("tools"))
    assert all("anchor" not in e for e in events if e.get("t") == "step")


def test_the_router_passes_the_admin_role(monkeypatch):
    import inspect
    src = inspect.getsource(rx)
    assert 'layout_admin=user.get("role") == "admin"' in src
    assert "layout_admin" in inspect.signature(turn.run_turn).parameters


@pytest.mark.parametrize("anchor, want", [
    ({"ref": "c1", "side": "below"}, {"ref": "c1", "side": "below"}),
    (None, None),
])
def test_a_valid_anchor_rides_on_the_step_event(monkeypatch, anchor, want):
    monkeypatch.setenv(v2.LAYOUT_REFS_ENV, "1")
    events = []
    _turn(monkeypatch, CTX_GRID, anchor, events)
    step = next(e for e in events if e.get("t") == "step")
    assert step.get("anchor") == want


@pytest.mark.parametrize("anchor", [{"ref": "zz9", "side": "below"}, {"ref": "c1", "side": "under"}, {"ref": 1, "side": "below"}, "c1"])
def test_an_invalid_anchor_is_an_objection_to_the_model_never_a_silent_null(monkeypatch, anchor):
    monkeypatch.setenv(v2.LAYOUT_REFS_ENV, "1")
    events = []
    c = _turn(monkeypatch, CTX_GRID, anchor, events)
    assert not [e for e in events if e.get("t") == "step"]
    res = [b for m in c.calls[2]["messages"] if isinstance(m.get("content"), list) for b in m["content"]
           if isinstance(b, dict) and b.get("type") == "tool_result" and b.get("tool_use_id") == "t1"]
    assert res and res[0].get("is_error") is True and "unknown anchor" in json.dumps(res[0])


def test_flag_off_an_anchor_never_rides(monkeypatch):
    events = []
    _turn(monkeypatch, CTX_GRID, {"ref": "c1", "side": "below"}, events)
    assert all("anchor" not in e for e in events)


# ── COMBINED ON (#4458 AUDIT-2): the targeting rule (#4458) and layout refs (#4549) both on, an admin, layout in the context ───
@pytest.mark.parametrize("mode", ["index", "search"])
@pytest.mark.parametrize("ask", ["0", "1"])
def test_combined_on_targeting_rule_once_layout_rule_once_tools_carry_layout(monkeypatch, mode, ask):
    monkeypatch.setenv(v2.TOOLS_ENV, mode)
    monkeypatch.setenv(v2.ASK_ENV, ask)
    monkeypatch.setenv(v2.LAYOUT_REFS_ENV, "1")
    monkeypatch.delenv(v2.TARGETING_RULE_ENV, raising=False)
    lay = v2._start(MSG, CTX_GRID, [], GOLDEN, None, None, None, None, "tok", layout_admin=True)     # layout refs only
    monkeypatch.setenv(v2.TARGETING_RULE_ENV, "1")
    both = v2._start(MSG, CTX_GRID, [], GOLDEN, None, None, None, None, "tok", layout_admin=True)
    assert both.get("layout") is True
    s = both["system"][0]["text"]
    # the targeting rule (both paragraphs) EXACTLY ONCE, before HOW TO WORK; the layout text exactly once, last
    assert s.count(v2.V2_TARGETS_RULE) == 1 and s.count(v2.V2_MEMORY_RULE) == 1
    assert s.index(v2.V2_TARGETS_RULE) < s.index("HOW TO WORK")
    assert s.count(v2.V2_LAYOUT_RULE) == 1 and s.endswith("\n\n" + v2.V2_LAYOUT_RULE)
    # nothing else moves: the combined text is the layout-only text with the two paragraphs inserted before HOW TO WORK. In the
    # index layout the <action_index> block is #4458's own deduplicated stubs (index_stubs, same flag), so it is compared apart
    def cut(t):
        if "<action_index>" not in t:
            return t, "", ""
        i, j = t.index("<action_index>"), t.index("</action_index>") + len("</action_index>")
        return t[:i], t[i:j], t[j:]
    pb, ib, qb = cut(s)
    pl, il, ql = cut(lay["system"][0]["text"])
    assert pb == v2.with_targeting_rule(pl) and qb == ql
    assert (ib == "") == (mode == "search") and (il == "") == (mode == "search")
    # the tools carry the layout refs, exactly as with layout refs alone (the targeting rule never touches the tools)
    assert both["tools"] == lay["tools"]
    if mode == "search":
        chart = [t for t in both["tools"] if "anchor" in t.get("input_schema", {}).get("properties", {})]
        assert chart and all(t["input_schema"]["properties"]["anchor"] == v2.ANCHOR_SCHEMA for t in chart)
    assert both["messages"] == lay["messages"]
