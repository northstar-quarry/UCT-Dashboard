"""Planner v2: what the MODEL sees (C:/w/pl-notes/MODEL-FACING-1209.md; coordinator-approved build 12-09). Every model reply is
SCRIPTED; no network, no paid call. Pins:
  ONE FLAG, UCT_AGENT_V2_TARGETING_RULE_ENABLED, gates (a), (b) and (c) (AUDIT-2 HOLD 12-09): off (default), every v2 request,
  tool result and browser refusal is master's byte for byte (WIRE pins against merge-base f434547f, each with its flag-on twin).
  (a) off (default) = the system prompt is master's byte for byte (hash pins); exactly "1" =
      the MEMORY (V2_MEMORY_RULE) and TARGETS (V2_TARGETS_RULE) paragraphs, once each, before HOW TO WORK, both layouts.
  (b) colliding action-index stubs are told apart, never wider (the group's bytes never grow), the rest unchanged.
  (c) error-path feedback: a query result cut at MAX_RESULT_CHARS says so inside the same bound; an off-schema call names
      the offending key and what it accepts. Normal (uncut, on-schema) results are byte-identical."""
from __future__ import annotations

import hashlib
import json
import os
import types

import pytest

from api.services.uct_agent import turn, turn_v2 as v2

CTX = {"surface": "charts", "charts": [{"ref": "c1", "label": "Chart (SPY)", "symbol": "SPY"}],
       "watchlists": [{"ref": "wl", "label": "Watchlists"}], "screener": [{"ref": "sc", "label": "Screener"}]}
ARGS = lambda props, req=None: {"type": "object", "properties": props, "required": req if req is not None else list(props), "additionalProperties": False}  # noqa: E731
CAPS = [
    {"name": "chart.setTimeframe", "domain": "chart", "target": "chart", "summary": "Change the timeframe.", "hints": None, "risk": "local",
     "reversible": True, "undo": "exact", "args": ARGS({"timeframe": {"type": "string", "enum": ["D", "W", "M"]}})},
    {"name": "screener.run", "domain": "screener", "target": "screener", "summary": "Run a screen.", "hints": None, "risk": "local",
     "reversible": True, "undo": "none", "query": True, "args": ARGS({"show": {"type": ["integer", "null"]}})},
]
GOLDEN = os.path.join(os.path.dirname(__file__), "..", "app", "src", "agent", "contract", "manifest.golden.json")
#: sha256 of master's (0a9e30525f4) prompt constants: flag OFF must send exactly these
MASTER_V2_SYSTEM_SHA = "82518a03768c26eedc37c76f341488ee9d01775f55cd6283e1e7bf5b58ff8257"
MASTER_V2_INDEX_HOW_SHA = "08cc24c397fd814400a19ee0a8bd73c982162d33c29af94b43e7199d1e0eb1d4"
#: WIRE pins (AUDIT-2 HOLD 12-09): sha256 of master's (merge-base f434547f, turn_v2.py loaded from git) wire bytes for the
#: scenarios below, json.dumps(sort_keys=True, default=str) of what the caller received. Flag OFF must send exactly these.
MASTER_GOLDEN_ACTION_INDEX_SHA = "249139a1bc03bad617cc590f9df8a8c4f86438a68bf732d66c2a7a7c3eca2ca2"   # 10,630 B
MASTER_WIRE = {
    "index_r1": "98e093ee9cbf7122738682da1e77f6ad1d50021e907687e30925e99b394bc1e3",     # round 1, index layout, golden manifest
    "flat_r1": "0c4768774e596f6633a7a883870dd2ddc8904cfdd4f5b5ee8e87682ae30d8930",      # round 1, flat (search) layout, golden (master 6a227178)
    "long_query": "116c9ec453d618a3ec82334bf2592f8ad4dd36b0cbaf9a21fdde5a78b9484577",   # round 2 after a 2,500-char query result
    "off_schema": "b1da632285b41699feb0bb39b977b1aa3855cbb979aa94c3705dac4f65e97c8b",   # round 2 after an off-schema call
}


def tool_use(name, inp, id_="tu1"):
    return types.SimpleNamespace(type="tool_use", id=id_, name=name, input=inp)


def text(s):
    return types.SimpleNamespace(type="text", text=s)


def resp(*blocks):
    stop = "end_turn" if all(getattr(b, "type", None) == "text" for b in blocks) else "tool_use"
    return types.SimpleNamespace(content=list(blocks), stop_reason=stop,
                                 usage=types.SimpleNamespace(input_tokens=1000, output_tokens=50, cache_read_input_tokens=0, cache_creation_input_tokens=0))


def scripted(*resps):
    calls = []

    def caller(**kw):
        calls.append(kw)
        return resps[min(len(calls), len(resps)) - 1]
    caller.calls = calls
    return caller


def run(caller, wait_step=None, caps=CAPS, context=CTX, message="switch to weekly"):
    return v2.run_turn_v2(message=message, context=context, history=[], capabilities=caps, caller=caller, meter=None, wait_step=wait_step)


@pytest.fixture(autouse=True)
def _flags(monkeypatch):
    monkeypatch.setenv(v2.PLANNER_ENV, "v2")
    for k in (v2.ROUNDS_ENV, v2.TURN_USD_ENV, "UCT_AGENT_EFFORT", v2.TOOLS_ENV, v2.ASK_ENV, v2.TARGETING_RULE_ENV):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(turn, "_record_cost", lambda r: 0.0)


def _system(monkeypatch, layout="index", flag=None, context=CTX):
    monkeypatch.setenv(v2.TOOLS_ENV, layout)
    if flag is None:
        monkeypatch.delenv(v2.TARGETING_RULE_ENV, raising=False)
    else:
        monkeypatch.setenv(v2.TARGETING_RULE_ENV, flag)
    c = scripted(resp(text("ok")))
    run(c, context=context)
    return c.calls[0]["system"][0]["text"]


# ── (a) the targeting + memory paragraphs ────────────────────────────────────────────────────
def test_flag_OFF_the_prompt_constants_are_masters_byte_for_byte():
    assert hashlib.sha256(v2.V2_SYSTEM.encode()).hexdigest() == MASTER_V2_SYSTEM_SHA
    assert hashlib.sha256(v2.V2_SYSTEM_INDEX_HOW.encode()).hexdigest() == MASTER_V2_INDEX_HOW_SHA
    assert v2.V2_MEMORY_RULE not in v2.V2_SYSTEM and v2.V2_TARGETS_RULE not in v2.V2_SYSTEM


@pytest.mark.parametrize("layout", ["index", "search"])
def test_flag_OFF_sends_neither_paragraph_and_the_system_text_is_the_masters_construction(monkeypatch, layout):
    sys_text = _system(monkeypatch, layout)
    assert "MEMORY. " not in sys_text and "TARGETS. " not in sys_text
    head = v2.V2_SYSTEM.split("HOW TO WORK", 1)[0].rstrip() + "\n\n" + v2.V2_SYSTEM_INDEX_HOW if layout == "index" else v2.V2_SYSTEM
    assert sys_text.startswith(head)


@pytest.mark.parametrize("value", ["true", "on", "yes", "0", "", " 1"])
def test_only_exactly_1_turns_the_paragraphs_on(monkeypatch, value):
    assert "TARGETS. " not in _system(monkeypatch, "index", value)


@pytest.mark.parametrize("layout", ["index", "search"])
def test_flag_ON_both_paragraphs_once_each_before_HOW_TO_WORK_and_after_the_contract(monkeypatch, layout):
    sys_text = _system(monkeypatch, layout, "1")
    off = _system(monkeypatch, layout)
    assert sys_text.count(v2.V2_MEMORY_RULE) == 1 and sys_text.count(v2.V2_TARGETS_RULE) == 1
    i_contract, i_mem, i_tgt, i_how = (sys_text.index("YOU NEVER CHANGE ANYTHING YOURSELF"), sys_text.index(v2.V2_MEMORY_RULE),
                                       sys_text.index(v2.V2_TARGETS_RULE), sys_text.index("HOW TO WORK"))
    assert i_contract < i_mem < i_tgt < i_how
    # the ONLY difference from flag off is the two paragraphs and their separators
    assert sys_text.replace(v2.V2_MEMORY_RULE + "\n\n" + v2.V2_TARGETS_RULE + "\n\n", "", 1) == off
    assert len(sys_text.encode()) - len(off.encode()) == len(v2.V2_MEMORY_RULE.encode()) + len(v2.V2_TARGETS_RULE.encode()) + 4


def test_the_TARGETS_paragraph_says_what_it_must_and_stays_small():
    r = v2.V2_TARGETS_RULE
    assert len(r.encode()) == 365
    for needle in ('"This chart" is the selected', "subject_chart", "if both exist and differ, ask", "is read, never changed",
                   "never guess"):
        assert needle in r


def test_flag_ON_the_system_prompt_is_a_fixed_prefix_with_or_without_conversation_memory(monkeypatch):
    mem = {**CTX, "conversation_memory": {"subject_chart": "c1"}}
    assert _system(monkeypatch, "index", "1", context=mem) == _system(monkeypatch, "index", "1")


# ── (b) colliding index stubs ─────────────────────────────────────────────────────────────────
def _golden():
    return turn.validate_manifest(json.load(open(GOLDEN, encoding="utf-8"))["capabilities"], v2.MAX_CAPABILITIES_V2)


def test_the_golden_index_has_no_identical_stubs_and_is_never_wider():
    caps = _golden()
    old = {a["name"]: v2._short(a["summary"], v2.INDEX_SUMMARY_CHARS) for a in caps}
    new = v2.index_stubs(caps)
    assert len(set(old.values())) < len(old)                         # the 3 collisions this fixes exist on the cut alone
    assert len(set(new.values())) == len(new)                         # and none is left
    assert sum(len(v.encode()) for v in new.values()) <= sum(len(v.encode()) for v in old.values())
    changed = {n for n in new if new[n] != old[n]}
    dup_names = {n for n in old if list(old.values()).count(old[n]) > 1}
    assert changed == dup_names                                       # only the colliding ones move
    for n in changed:
        assert len(new[n]) <= v2.INDEX_SUMMARY_CHARS + 1               # each line still obeys the per-line cap
    assert new["watchlist.delete"].startswith("Delete saved watchlists") and new["alert.delete"].startswith("Delete price alerts")
    assert new["watchlist.list"].startswith("List watchlists") and new["layout.delete"].startswith("Delete layouts")


def test_a_group_is_rewritten_only_inside_its_byte_budget_and_a_group_it_cannot_tell_apart_keeps_its_stubs():
    def cap(name, summary):
        return {"name": name, "summary": summary}
    same = [cap("a.x", "Delete one of the member's saved things in the list, forever and ever."),
            cap("b.x", "Delete one of the member's saved things in the list, forever and ever.")]
    assert v2.index_stubs(same) == {n["name"]: v2._short(n["summary"], 32) for n in same}
    grp = [cap("a.y", "Delete one of the member's saved red widgets permanently."),
           cap("b.y", "Delete one of the member's saved blue widgets permanently.")]
    stub = v2._short(grp[0]["summary"], 32)
    assert stub == v2._short(grp[1]["summary"], 32) == "Delete one of the member's…"      # a real collision
    out = v2.index_stubs(grp)
    assert len(set(out.values())) == 2 and all(v.startswith(("Delete red", "Delete blue")) for v in out.values())
    assert sum(len(v.encode()) for v in out.values()) <= 2 * len(stub.encode())         # the group never grows
    assert out["a.y"] == "Delete red widgets permanently." and out["b.y"].startswith("Delete blue")


def test_a_group_whose_rewrite_cannot_fit_the_budget_keeps_its_stubs():
    """The stubs collide on a 1-character first word ("A…", 4 bytes each); told apart they need 7 bytes each, which no cut
    can bring under the group's 8 bytes: the group keeps its (identical) stubs rather than growing the index."""
    long_word = "b" * 40
    grp = [{"name": "a.z", "summary": f"A {long_word} x1 yy"}, {"name": "b.z", "summary": f"A {long_word} x2 yy"}]
    assert v2._short(grp[0]["summary"], 32) == v2._short(grp[1]["summary"], 32) == "A…"
    assert v2.index_stubs(grp) == {"a.z": "A…", "b.z": "A…"}


def test_the_index_uses_the_disambiguated_stubs_only_under_the_flag(monkeypatch):
    caps = _golden()
    off = v2.action_index(caps)
    assert hashlib.sha256(off.encode()).hexdigest() == MASTER_GOLDEN_ACTION_INDEX_SHA and len(off.encode()) == 10_630
    assert "watchlist__delete: Delete one of the member's…" in off
    monkeypatch.setenv(v2.TARGETING_RULE_ENV, "1")
    on = v2.action_index(caps)
    assert "watchlist__delete: Delete saved watchlists" in on and "Delete one of the member's…" not in on
    assert len(on.encode()) <= len(off.encode())


# ── (c) error-path feedback ───────────────────────────────────────────────────────────────────
def test_an_uncut_query_result_is_byte_identical_and_a_cut_one_says_so_inside_the_same_bound(monkeypatch):
    monkeypatch.setenv(v2.TARGETING_RULE_ENV, "1")
    small = {"status": "query", "result": "AAA BBB"}
    assert v2.step_result_text(CAPS[1], small) == ("result: AAA BBB", False)
    exact = "x" * v2.MAX_RESULT_CHARS
    assert v2._bounded(exact) == v2._clean(exact)
    long_ = "y" * (v2.MAX_RESULT_CHARS + 500)
    out = v2._bounded(long_)
    assert len(out) <= v2.MAX_RESULT_CHARS and out.endswith(f"…[cut: {500 + 60} more characters not shown]")
    t, err = v2.step_result_text(CAPS[1], {"status": "query", "result": long_})
    assert not err and "[cut: " in t and len(t) <= len("result: ") + v2.MAX_RESULT_CHARS


def test_flag_OFF_a_cut_query_result_is_masters_silent_cut():
    long_ = "y" * (v2.MAX_RESULT_CHARS + 500)
    assert v2.step_result_text(CAPS[1], {"status": "query", "result": long_}) == ("result: " + "y" * v2.MAX_RESULT_CHARS, False)


@pytest.mark.parametrize("args, says", [
    ({"timeframe": "weekly"}, "`timeframe` must be one of: D, W, M"),
    ({}, "Missing `timeframe` (one of: D, W, M)"),
    ({"timeframe": "W", "colour": "red"}, "`colour` is not an argument of this action"),
])
def test_an_off_schema_call_names_the_offending_key_and_what_it_accepts(monkeypatch, args, says):
    monkeypatch.setenv(v2.TARGETING_RULE_ENV, "1")
    monkeypatch.setenv(v2.TOOLS_ENV, "search")                       # every capability callable without a load round
    c = scripted(resp(tool_use("chart__setTimeframe", {"target": "c1", "args": args})), resp(text("ok")))
    run(c, wait_step=lambda sid: {"id": sid, "status": "done", "receipt": "ok"})
    told = c.calls[1]["messages"][-1]["content"][0]
    assert told["is_error"] is True and told["content"].startswith("args off schema for chart.setTimeframe: give exactly {timeframe}")
    assert says in told["content"]


def test_args_detail_reads_unions_and_bounds_long_enums():
    sch = {"type": "object", "properties": {"k": {"anyOf": [{"type": "string", "enum": [f"v{i}" for i in range(30)]}, {"type": "null"}]}},
           "required": ["k"], "additionalProperties": False}
    d = v2.args_miss_detail(sch, {"k": 5})
    assert d.startswith(". `k` must be one of: v0, v1") and "(6 more)" in d and "v29" not in d
    assert v2.args_miss_detail({"type": "object", "properties": {"n": {"type": ["integer", "null"]}}, "required": ["n"],
                                "additionalProperties": False}, {"n": "x"}) == ". `n` must be integer or null"
    assert v2.args_miss_detail({"type": "object", "properties": {}, "additionalProperties": False}, "not a dict") == ""


# ── WIRE identity, flag OFF = master (merge-base f434547f) byte for byte; each with its flag-ON twin ──────────────────
def _h(o):
    return hashlib.sha256(json.dumps(o, sort_keys=True, default=str).encode()).hexdigest()


def _wire(monkeypatch, name):
    if name in ("index_r1", "flat_r1"):
        monkeypatch.setenv(v2.TOOLS_ENV, "index" if name == "index_r1" else "search")
        if name == "flat_r1":
            monkeypatch.setenv(v2.TURN_USD_ENV, "5")      # the whole golden manifest flat; every reply is scripted (no spend)
        c = scripted(resp(text("ok")))
        run(c, caps=_golden())
        k = c.calls[0]
        return _h({"system": k["system"], "tools": k["tools"], "messages": k["messages"]}), k
    monkeypatch.setenv(v2.TOOLS_ENV, "search")
    if name == "long_query":
        c = scripted(resp(tool_use("screener__run", {"target": "sc", "args": {"show": None}})), resp(text("ok")))
        run(c, wait_step=lambda sid: {"id": sid, "status": "query", "result": "y" * 2500}, message="run it")
    else:
        c = scripted(resp(tool_use("chart__setTimeframe", {"target": "c1", "args": {"timeframe": "weekly"}})), resp(text("ok")))
        run(c, wait_step=lambda sid: {"id": sid, "status": "done", "receipt": "ok"}, message="switch")
    return _h(c.calls[1]["messages"]), c.calls[1]


@pytest.mark.parametrize("name", sorted(MASTER_WIRE))
def test_flag_OFF_the_wire_is_masters_byte_for_byte(monkeypatch, name):
    assert _wire(monkeypatch, name)[0] == MASTER_WIRE[name]


@pytest.mark.parametrize("name", sorted(MASTER_WIRE))
def test_flag_ON_twin_the_wire_differs_from_master_by_this_change_set(monkeypatch, name):
    monkeypatch.setenv(v2.TARGETING_RULE_ENV, "1")
    h, k = _wire(monkeypatch, name)
    assert h != MASTER_WIRE[name]
    if name in ("index_r1", "flat_r1"):
        sys_text = "".join(b.get("text", "") for b in k["system"])
        assert v2.V2_TARGETS_RULE in sys_text and v2.V2_MEMORY_RULE in sys_text
        if name == "index_r1":
            assert "watchlist__delete: Delete saved watchlists" in sys_text
    elif name == "long_query":
        assert "[cut: " in k["messages"][-1]["content"][0]["content"]
    else:
        assert "`timeframe` must be one of: D, W, M" in k["messages"][-1]["content"][0]["content"]


def test_flag_OFF_an_off_schema_refusal_carries_no_detail(monkeypatch):
    _, k = _wire(monkeypatch, "off_schema")
    told = k["messages"][-1]["content"][0]["content"]
    assert told.startswith("args off schema for chart.setTimeframe: give exactly {timeframe}") and "must be one of" not in told


@pytest.mark.parametrize("val", [None, "", "0", "true", "on", " 1"])
def test_flag_OFF_the_config_key_is_absent(monkeypatch, val):
    from api.routers import uct_agent as rx
    if val is not None:
        monkeypatch.setenv(v2.TARGETING_RULE_ENV, val)
    assert "v2_targeting_rule" not in rx.agent_config(user={"id": 1})


def test_flag_ON_twin_the_config_says_boolean_true(monkeypatch):
    from api.routers import uct_agent as rx
    monkeypatch.setenv(v2.TARGETING_RULE_ENV, "1")
    assert rx.agent_config(user={"id": 1})["v2_targeting_rule"] is True
