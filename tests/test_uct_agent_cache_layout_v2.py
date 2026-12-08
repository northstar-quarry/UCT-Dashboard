"""CACHE LAYOUT V2 (UCT_AGENT_CACHE_LAYOUT_V2_ENABLED, DARK, default OFF; C:/w/pl-notes/AFFORDABILITY-1208.md recs 3-5).

Off (unset, "0", anything but "1"): every request is master's, byte for byte (planner v1, planner v2, chat naming), even
with UCT_AGENT_NAMING_MODEL set. On:
  v1  [rules + the group directory] (the same on every routed request: one cached prefix) [actions + the not-listed
      group ids] [extras], at most 3 system marks, + a mark on the end of the stored conversation; the same action lines;
  v2  marks on a round's COPY of the messages (end of the stored conversation; from round 2 the newest message), tools
      and system untouched, the parked state never marked;
  naming  UCT_AGENT_NAMING_MODEL when it is an allowed model (a thinking model asked not to think), else model().
No network: every caller here raises or returns a stand-in."""
import copy
import json
from pathlib import Path
from types import SimpleNamespace as NS

import pytest

from api.services.uct_agent import turn, turn_v2

ROOT = Path(__file__).resolve().parents[1]
GOLDEN = json.loads((ROOT / "app/src/agent/contract/manifest.golden.json").read_text(encoding="utf-8"))["capabilities"]
CHART = [c for c in GOLDEN if c["name"].startswith("chart.")][:20]
OTHER = [c for c in GOLDEN if c["name"].split(".", 1)[0] in ("watchlist", "layout")][:10]
GROUPS = [{"id": "charts", "title": "Chart symbol, timeframe, type"}, {"id": "lists", "title": "Watchlists"},
          {"id": "layouts", "title": "Saved layouts"}, {"id": "agent", "title": "Questions about UCT Agent"}]
CTX = {"charts": [{"ref": "c1", "label": "Chart (SPY)", "symbol": "SPY", "timeframe": "D", "selected": True},
                  {"ref": "c2", "label": "Chart (QQQ)", "symbol": "QQQ", "timeframe": "D"}]}
HIST = [{"role": "member", "text": "switch the left chart to hourly"}, {"role": "agent", "text": "Switched SPY to 1h."},
        {"role": "member", "text": "add the 20 ema"}, {"role": "agent", "text": "Added EMA 20 to SPY."}]
FLAG = turn.CACHE_LAYOUT_ENV
MARK = {"type": "ephemeral"}


class Captured(Exception):
    pass


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for k in (FLAG, turn.NAMING_MODEL_ENV, "UCT_AGENT_MODEL", "UCT_AGENT_EFFORT", turn.CONSTANT_SCHEMA_ENV,
              turn.PREFIX_SPLIT_ENV, turn_v2.TOOLS_ENV, turn_v2.PLANNER_ENV):
        monkeypatch.delenv(k, raising=False)


def _v1(selected=("charts", "agent"), history=HIST, caps=None):
    seen = []

    def caller(**kw):
        seen.append(copy.deepcopy(kw))
        raise Captured()
    caps = caps if caps is not None else CHART
    with pytest.raises(Captured):
        turn.run_turn(message="make it weekly", context=CTX, history=history, capabilities=caps,
                      routing={"groups": GROUPS, "selected": list(selected)}, caller=caller)
    return seen[0]


def _marks(kw) -> int:
    n = sum(1 for b in kw["system"] if isinstance(b, dict) and "cache_control" in b) if isinstance(kw["system"], list) else 0
    n += sum(1 for t in kw.get("tools") or [] if "cache_control" in t)
    for m in kw["messages"]:
        if isinstance(m["content"], list):
            n += sum(1 for b in m["content"] if isinstance(b, dict) and "cache_control" in b)
    return n


def _text(content) -> str:
    return content if isinstance(content, str) else "".join(b.get("text", "") for b in content)


def _unmarked(messages) -> list:
    """Messages with every cache mark removed and a lone text block read as its string (the same content to the API)."""
    out = []
    for m in messages:
        c = m["content"]
        if isinstance(c, list):
            c = [{k: v for k, v in b.items() if k != "cache_control"} for b in c]
            if len(c) == 1 and c[0].get("type") == "text":
                c = c[0]["text"]
        out.append({**m, "content": c})
    return out


# ── flag OFF: master, byte for byte ────────────────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("value", [None, "0", "true", "on", " 1x"])
def test_v1_off_is_master_layout(monkeypatch, value):
    if value is not None:
        monkeypatch.setenv(FLAG, value)
    kw = _v1()
    caps = turn.validate_manifest(CHART)
    un = turn.validate_routing({"groups": GROUPS, "selected": ["charts", "agent"]})["unselected"]
    assert kw["system"] == turn.cache_blocks(turn.system_parts(caps, un, turn.compact_ops(caps)))
    assert kw["messages"][:-1] == turn.history_messages(HIST)          # string contents, no mark
    assert all(isinstance(m["content"], str) for m in kw["messages"])
    assert "ACTION GROUPS (every group" not in json.dumps(kw)


def test_naming_off_ignores_the_naming_model(monkeypatch):
    monkeypatch.setenv(turn.NAMING_MODEL_ENV, "claude-haiku-5-5")
    assert turn.naming_model() == turn.model()
    kw = _name()
    assert kw["model"] == turn.model() and "thinking" not in kw


def test_v2_off_messages_unmarked_and_state_is_masters(monkeypatch):
    rounds, state_keys = _v2(), _V2_STATE_KEYS[-1]
    assert "n_history" not in state_keys
    for kw in rounds:
        assert all(isinstance(m["content"], str) or not any("cache_control" in b for b in m["content"] if isinstance(b, dict))
                   for m in kw["messages"])


# ── flag ON, planner v1 ────────────────────────────────────────────────────────────────────────────────────────────────
def test_v1_on_stable_first_block_shared_by_every_routing(monkeypatch):
    monkeypatch.setenv(FLAG, "1")
    a = _v1(("charts", "agent"))
    b = _v1(("lists", "layouts", "agent"), caps=OTHER)
    c = _v1(("charts", "lists", "agent"), caps=CHART + OTHER, history=[])
    assert a["system"][0] == b["system"][0] == c["system"][0]        # ONE prefix whatever routing picked
    first = a["system"][0]
    assert first.get("cache_control") == MARK
    for g in GROUPS:
        assert f"- {g['id']}: {g['title']}" in first["text"]           # every group, selected or not
    rules = turn.layout_v2_system([], None, [], [])[0]["text"]
    assert first["text"] == rules + turn._group_directory(GROUPS)       # the rules, then the directory: nothing per-request
    for kw in (a, b, c):
        assert _marks(kw) <= turn.MAX_CACHE_MARKS
        assert all(blk.get("cache_control") == MARK for blk in kw["system"])   # no unmarked system tail


def test_v1_on_same_actions_and_withheld_groups(monkeypatch):
    off = _v1()
    monkeypatch.setenv(FLAG, "1")
    on = _v1()
    caps = turn.validate_manifest(CHART)
    sys_on = "".join(b["text"] for b in on["system"])
    for line in turn._catalog_lines(caps):
        assert line in sys_on                                          # every action line, unchanged
    actions = on["system"][1]["text"]
    assert actions.startswith(turn._ACTIONS_HEADING)
    assert "NOT listed above: lists, layouts" in actions and "set need_groups to those group ids" in actions
    assert on["output_config"] == off["output_config"] and on["model"] == off["model"]
    assert on["max_tokens"] == off["max_tokens"]


def test_v1_on_history_mark_only_on_the_stored_conversation(monkeypatch):
    monkeypatch.setenv(FLAG, "1")
    kw = _v1()
    msgs = kw["messages"]
    assert [_text(m["content"]) for m in msgs[:-1]] == [m["content"] for m in turn.history_messages(HIST)]
    assert msgs[-2]["content"][-1]["cache_control"] == MARK            # end of the stored conversation
    assert isinstance(msgs[-1]["content"], str)                        # this request's own block: unmarked
    assert sum(1 for m in msgs if isinstance(m["content"], list)) == 1
    kw0 = _v1(history=[])
    assert all(isinstance(m["content"], str) for m in kw0["messages"])   # no history, no message mark


def test_v1_on_extras_keep_order_and_mark_budget(monkeypatch):
    monkeypatch.setenv(FLAG, "1")
    blocks = turn.layout_v2_system(turn.validate_manifest(CHART), None, GROUPS, ["EXTRA-A", "EXTRA-B"])
    assert [b["text"] for b in blocks[2:]] == ["EXTRA-A", "EXTRA-B"]
    assert [("cache_control" in b) for b in blocks] == [True, True, False, True]
    assert "OTHER ACTION GROUPS" not in blocks[1]["text"]              # nothing withheld, no note


def test_v1_on_nl1_and_routed_schema_keep_masters_layout(monkeypatch):
    off = _v1()
    monkeypatch.setenv(turn.CONSTANT_SCHEMA_ENV, "0")
    off_routed = _v1()
    monkeypatch.setenv(FLAG, "1")
    assert _v1()["system"] == off_routed["system"]                     # routed schema: master's single block
    monkeypatch.delenv(turn.CONSTANT_SCHEMA_ENV)
    assert _v1()["system"] != off["system"]


def test_mark_last_message_never_modifies_its_input():
    msgs = [{"role": "user", "content": "a"}, {"role": "assistant", "content": [{"type": "text", "text": "b"}]}]
    before = copy.deepcopy(msgs)
    out = turn.mark_last_message(msgs)
    assert msgs == before
    assert out[-1]["content"][-1] == {"type": "text", "text": "b", "cache_control": MARK}
    assert turn.mark_last_message([]) == []


# ── flag ON, planner v2 ────────────────────────────────────────────────────────────────────────────────────────────────
_V2_STATE_KEYS: list = []


def _v2(history=HIST):
    seen = []
    script = [[NS(type="tool_use", id="tu1", name="load_actions", input={"names": ["chart__setTimeframe"]})],
              [NS(type="tool_use", id="tu2", name="chart__setTimeframe", input={"target": "c1", "args": {"timeframe": "W"}})],
              [NS(type="text", text="Done.")]]
    orig = turn_v2._rounds

    def spy(state, *a, **k):
        _V2_STATE_KEYS.append(set(state))
        out = orig(state, *a, **k)
        _V2_STATE_KEYS.append(set(state))
        assert not any("cache_control" in json.dumps(m) for m in state["messages"]), "the stored transcript is never marked"
        return out

    def caller(**kw):
        seen.append(copy.deepcopy(kw))
        content = script[len(seen) - 1]
        return NS(content=content, stop_reason="tool_use" if content[0].type == "tool_use" else "end_turn",
                  usage=NS(input_tokens=0, output_tokens=0, cache_read_input_tokens=0, cache_creation_input_tokens=0))
    turn_v2._rounds = spy
    try:
        turn_v2.run_turn_v2(message="make it weekly", context=CTX, history=history, capabilities=GOLDEN, caller=caller,
                            on_event=lambda e: None, wait_step=lambda sid: {"status": "done"})
    finally:
        turn_v2._rounds = orig
    assert len(seen) == 3
    return seen


def test_v2_on_marks_conversation_tools_and_system_untouched(monkeypatch):
    off = _v2()
    monkeypatch.setenv(FLAG, "1")
    on = _v2()
    n = len(turn.history_messages(HIST))
    for r, (a, b) in enumerate(zip(off, on)):
        assert a["tools"] == b["tools"] and a["system"] == b["system"] and a["max_tokens"] == b["max_tokens"]
        assert _unmarked(b["messages"]) == _unmarked(a["messages"])                    # the same conversation
        assert _marks(b) <= turn.MAX_CACHE_MARKS
        assert b["messages"][n - 1]["content"][-1]["cache_control"] == MARK          # end of the stored conversation
        last_marked = isinstance(b["messages"][-1]["content"], list) and "cache_control" in b["messages"][-1]["content"][-1]
        assert last_marked == (r >= 1)                                                 # the newest message, from round 2


def test_v2_on_without_history_marks_only_from_round_two(monkeypatch):
    monkeypatch.setenv(FLAG, "1")
    on = _v2(history=[])
    assert _marks(on[0]) == _marks(_v2_off_first()) and isinstance(on[0]["messages"][0]["content"], str)
    assert all(_marks(kw) == _marks(on[0]) + 1 for kw in on[1:])


def _v2_off_first():
    import os
    v = os.environ.pop(FLAG, None)
    try:
        return _v2(history=[])[0]
    finally:
        if v is not None:
            os.environ[FLAG] = v


# ── flag ON, chat naming ───────────────────────────────────────────────────────────────────────────────────────────────
def _name():
    seen = []

    def caller(**kw):
        seen.append(copy.deepcopy(kw))
        return NS(content=[NS(type="text", text='{"title": "Weekly charts"}')], stop_reason="end_turn",
                  usage=NS(input_tokens=0, output_tokens=0, cache_read_input_tokens=0, cache_creation_input_tokens=0))
    turn.name_conversation(HIST, caller=caller)
    return seen[0]


def test_naming_on_uses_the_configured_cheap_model(monkeypatch):
    base = _name()
    monkeypatch.setenv(FLAG, "1")
    assert _name() == base                                             # flag on, no naming model: master's call
    monkeypatch.setenv(turn.NAMING_MODEL_ENV, "claude-opus-5-5")       # not an allowed naming model
    assert _name() == base
    monkeypatch.setenv(turn.NAMING_MODEL_ENV, "claude-haiku-5-5")
    kw = _name()
    assert kw["model"] == "claude-haiku-5-5" and kw["thinking"] == {"type": "disabled"}
    assert {k: v for k, v in kw.items() if k not in ("model", "thinking")} == {k: v for k, v in base.items() if k != "model"}
    monkeypatch.setenv("UCT_AGENT_MODEL", "claude-sonnet-5-5")
    monkeypatch.setenv(turn.NAMING_MODEL_ENV, "claude-haiku-4-5")
    kw = _name()
    assert kw["model"] == "claude-haiku-4-5" and "thinking" not in kw  # a no-effort model is not sent `thinking`


def test_naming_on_prices_the_call_as_its_own_model(monkeypatch):
    from api.services import narrative_cost_guard
    priced = []
    monkeypatch.setattr(narrative_cost_guard, "record_from_response", lambda surface, model, resp: priced.append(model) or 0.0)
    monkeypatch.setenv(FLAG, "1")
    monkeypatch.setenv(turn.NAMING_MODEL_ENV, "claude-haiku-5-5")
    _name()
    assert priced == ["claude-haiku-5-5"]


def test_v2_on_each_round_gets_its_own_copy_of_the_transcript(monkeypatch):
    """The request's messages are what the model saw, whatever the loop appends later (master's list() copy)."""
    monkeypatch.setenv(FLAG, "1")
    kept = []
    script = [[NS(type="tool_use", id="tu1", name="load_actions", input={"names": ["chart__setTimeframe"]})],
              [NS(type="text", text="Done.")]]

    def caller(**kw):
        kept.append((kw, len(kw["messages"])))                         # the caller keeps the request (no copy)
        content = script[len(kept) - 1]
        return NS(content=content, stop_reason="tool_use" if content[0].type == "tool_use" else "end_turn",
                  usage=NS(input_tokens=0, output_tokens=0, cache_read_input_tokens=0, cache_creation_input_tokens=0))
    turn_v2.run_turn_v2(message="make it weekly", context=CTX, history=[], capabilities=GOLDEN, caller=caller,
                        on_event=lambda e: None, wait_step=lambda sid: {"status": "done"})
    assert [len(kw["messages"]) for kw, _ in kept] == [n for _, n in kept]
