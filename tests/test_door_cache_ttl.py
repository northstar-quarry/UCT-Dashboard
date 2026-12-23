"""THE DOOR'S CACHED PREFIX LIVES AN HOUR, AND NOTHING THE MODEL READS CHANGED (2026-12-22, `api/services/door_cache.py`).

The four door lanes that mark a system block for the prompt cache (JavaScript, formula, Pine, the house spec) now ask
for the 1-hour lifetime. `DOOR_CACHE_TTL=5m` sends the marker exactly as before.

WHAT IS PROVED HERE, with no model call and no network:
  1. the system text and the tools of every lane are byte-identical with the switch either way, and a whole recorded
     turn sends the same requests and gives the same answer either way once the marker is set aside;
  2. `5m` sends the marker that was always sent; the marked block is the first system block and the only breakpoint
     (so the API's "longer lifetime first" rule cannot be broken);
  3. the ledger charges a 1-hour write at 2x input (5-minute writes at 1.25x, as before), from the answer's own
     breakdown; an answer with no breakdown is priced as before;
  4. the worst case a fast call is admitted on bounds a 1-hour write of the marked prefix."""
from __future__ import annotations

import copy
import json

import pytest

from api.services import definition_conversation as dconv
from api.services import door_cache, door_call_shape, door_spec, door_speed
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from api.services.catalyst import cost_guard
from tests.test_ai_edit_script_indicators import lane  # noqa: F401 -- `lane` is a fixture by name
from tests.test_door_capable_lane import ask
from tests.test_door_pine_decline_to_js import js_writes
from tests.test_p2_truth_server import _B, conv, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

BEFORE = {"type": "ephemeral"}                       # the marker every lane sent before this change
HOUR = {"type": "ephemeral", "ttl": "1h"}
OPUS = "claude-opus-5-5"

LANES = {
    "js": (lambda: sjs.system_blocks("a trailing stop that only moves up"), lambda: [sjs.TOOL]),
    "js-every-rule": (lambda: sjs.system_blocks(None), lambda: [sjs.TOOL]),
    "formula": (dconv.system_blocks, lambda: [dconv.anthropic_tool()]),
    "pine": (sc.system_blocks, lambda: [sc.TOOL]),
    "spec": (door_spec.system_blocks, lambda: [door_spec.tool()]),
}


def _bytes(value) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True).encode("utf-8")


def _unmarked(value):
    """``value`` with every ``cache_control`` taken out: what is left is everything the model can read."""
    if isinstance(value, dict):
        return {k: _unmarked(v) for k, v in value.items() if k != "cache_control"}
    if isinstance(value, list):
        return [_unmarked(v) for v in value]
    return value


def _marks(value):
    if isinstance(value, dict):
        return ([value["cache_control"]] if "cache_control" in value else []) + [m for v in value.values() for m in _marks(v)]
    if isinstance(value, list):
        return [m for v in value for m in _marks(v)]
    return []


# ------------------------------------------------------------------------------------------- the switch
@pytest.mark.parametrize("value,want", [(None, HOUR), ("", HOUR), ("1h", HOUR), ("5m", BEFORE), (" 5M ", BEFORE),
                                        ("off", HOUR), ("24h", HOUR)])
def test_the_switch_has_two_positions_and_only_5m_is_the_old_one(monkeypatch, value, want):
    monkeypatch.delenv(door_cache.ENV, raising=False)
    if value is not None:
        monkeypatch.setenv(door_cache.ENV, value)
    assert door_cache.mark() == want


# ------------------------------------------------------------- 1. what the model reads is byte-identical
@pytest.mark.parametrize("name", sorted(LANES))
def test_a_lanes_system_text_and_tools_are_byte_identical_either_way(monkeypatch, name):
    blocks, tools = LANES[name]
    monkeypatch.setenv(door_cache.ENV, "5m")
    five = {"system": copy.deepcopy(blocks()), "tools": copy.deepcopy(tools())}
    monkeypatch.setenv(door_cache.ENV, "1h")
    hour = {"system": copy.deepcopy(blocks()), "tools": copy.deepcopy(tools())}
    monkeypatch.delenv(door_cache.ENV)
    default = {"system": copy.deepcopy(blocks()), "tools": copy.deepcopy(tools())}
    assert [b["text"].encode("utf-8") for b in five["system"]] == [b["text"].encode("utf-8") for b in hour["system"]]
    assert _bytes(five["tools"]) == _bytes(hour["tools"])
    assert _bytes(_unmarked(five)) == _bytes(_unmarked(hour))                 # nothing but the marker differs
    assert _bytes(default) == _bytes(hour)                                    # the default is the hour
    # 2. the old position is the old request, byte for byte; one breakpoint, on the FIRST system block, none on a tool
    assert _marks(five) == [BEFORE] and five["system"][0]["cache_control"] == BEFORE
    assert _marks(hour) == [HOUR] and hour["system"][0]["cache_control"] == HOUR
    assert all("cache_control" not in b for b in hour["system"][1:]) and not _marks(hour["tools"])
    assert len(five["system"][0]["text"]) > 2000                              # a real prompt, not an empty stub


def test_CONTROL_the_comparison_sees_a_changed_word():
    a = {"system": [{"type": "text", "text": "Draw the line.", "cache_control": BEFORE}]}
    b = {"system": [{"type": "text", "text": "Draw the  line.", "cache_control": HOUR}]}
    assert _bytes(_unmarked(a)) != _bytes(_unmarked(b))


def _turn(conv, model, monkeypatch, setting):   # noqa: F811
    monkeypatch.setenv(door_cache.ENV, setting)
    client = model([js_writes(), js_writes()])
    result = ask(conv, "label each bar where the revenue figure changes")
    return copy.deepcopy(client.calls), result


def test_a_whole_turn_sends_the_same_requests_and_gives_the_same_answer_either_way(conv, clean_env, model, lane,   # noqa: F811
                                                                                   monkeypatch):
    sent5, got5 = _turn(conv, model, monkeypatch, "5m")
    sent1, got1 = _turn(conv, model, monkeypatch, "1h")
    assert sent5 and len(sent5) == len(sent1)
    assert _bytes(_unmarked(sent5)) == _bytes(_unmarked(sent1))               # every request, every field but the marker
    assert _marks(sent5) and set(map(json.dumps, _marks(sent5))) == {json.dumps(BEFORE)}
    assert _marks(sent1) and set(map(json.dumps, _marks(sent1))) == {json.dumps(HOUR)}
    assert len(_marks(sent1)) == len(_marks(sent5))
    for key in ("ok", "turn", "disposition", "reply", "script", "envelope", "gate"):
        assert got5.get(key) == got1.get(key), key
    assert got5["ok"] is True and got5["reply"]


# --------------------------------------------------------------------------- 3. the ledger's price
def test_a_one_hour_write_costs_twice_input_and_a_five_minute_write_costs_what_it_did():
    per_token = 4.0 / 1_000_000
    assert cost_guard.estimate_cost(OPUS, 0, 0, cache_creation_tokens=40_000) == pytest.approx(40_000 * per_token * 1.25)
    assert cost_guard.estimate_cost(OPUS, 0, 0, cache_creation_tokens=40_000, cache_creation_1h_tokens=40_000) \
        == pytest.approx(40_000 * per_token * 2.0)                                           # $0.32, not $0.20
    mixed = cost_guard.estimate_cost(OPUS, 0, 0, cache_creation_tokens=40_000, cache_creation_1h_tokens=30_000)
    assert mixed == pytest.approx((30_000 * 2.0 + 10_000 * 1.25) * per_token)
    # the 1-hour count is a part of the writes: never priced past them
    assert cost_guard.estimate_cost(OPUS, 0, 0, cache_creation_tokens=100, cache_creation_1h_tokens=9_999) \
        == pytest.approx(100 * per_token * 2.0)
    # fast mode: the same multiples of the fast input price
    assert cost_guard.estimate_cost(OPUS + "-fast", 0, 0, cache_creation_tokens=1000, cache_creation_1h_tokens=1000) \
        == pytest.approx(1000 * 8.0 / 1_000_000 * 2.0)


@pytest.mark.parametrize("args", [(1234, 567, 0, 0), (2, 1600, 39_302, 11_500), (0, 0, 0, 77_102), (11_000, 400, 39_000, 0)])
def test_CONTROL_a_call_with_no_one_hour_write_costs_exactly_what_it_did(args):
    ins, outs, read, write = args
    old = (ins * 4.0 / 1_000_000.0 + read * 4.0 * 0.05 / 1_000_000.0 + write * 4.0 * 1.25 / 1_000_000.0
           + outs * 20.0 / 1_000_000.0)                                     # the formula as it stood, same order
    assert cost_guard.estimate_cost(OPUS, ins, outs, cache_read_tokens=read, cache_creation_tokens=write) == old
    assert cost_guard.estimate_cost(OPUS, ins, outs, cache_read_tokens=read, cache_creation_tokens=write,
                                    cache_creation_1h_tokens=0) == old


def _usage(write, hour=None, five=None, as_dict=False):
    parts = None if hour is None and five is None else (
        {"ephemeral_1h_input_tokens": hour, "ephemeral_5m_input_tokens": five} if as_dict
        else _B(ephemeral_1h_input_tokens=hour, ephemeral_5m_input_tokens=five))
    return _B(input_tokens=2, output_tokens=10, cache_read_input_tokens=0, cache_creation_input_tokens=write,
              **({"cache_creation": parts} if parts is not None else {}))


@pytest.mark.parametrize("usage,want", [
    (_usage(39_000, hour=39_000, five=0), 39_000), (_usage(39_000, hour=0, five=39_000), 0),
    (_usage(39_000, hour=30_000, five=9_000), 30_000), (_usage(39_000, hour=30_000, five=9_000, as_dict=True), 30_000),
    (_usage(100, hour=5_000, five=0), 100),                      # never more than the writes the answer reports
    (_usage(39_000), 0), (_usage(0, hour=0, five=0), 0), (None, 0), (_usage(39_000, hour="many", five=0), 0),
    (_usage(39_000, hour=True, five=0), 0), (_usage(39_000, hour=-5, five=0), 0)])
def test_the_one_hour_count_is_the_answers_own_and_nothing_is_guessed(usage, want):
    assert door_cache.written_1h(usage) == want


def test_two_answers_charged_as_one_keep_the_first_ones_one_hour_write():
    first, again = _usage(39_000, hour=39_000, five=0), _usage(0, hour=0, five=0)
    door_call_shape.add_usage(_B(usage=again), _B(usage=first))
    assert again.cache_creation_input_tokens == 39_000 and door_cache.written_1h(again) == 39_000
    bare = _usage(0)                                             # the second answer gave no breakdown at all
    door_call_shape.add_usage(_B(usage=bare), _B(usage=_usage(39_000, hour=39_000, five=0)))
    assert bare.cache_creation_input_tokens == 39_000 and door_cache.written_1h(bare) == 39_000
    plain = _usage(500)
    door_call_shape.add_usage(_B(usage=plain), _B(usage=_usage(700)))                # CONTROL: no 1-hour write on either: as before
    assert plain.cache_creation_input_tokens == 1200 and door_cache.written_1h(plain) == 0


def _priced_turn(conv, model, usage):   # noqa: F811
    draft = js_writes()
    draft.usage = usage
    model([draft, js_writes()])
    return ask(conv, "label each bar where the revenue figure changes")


def test_a_turns_ledger_row_prices_the_one_hour_write(conv, clean_env, model, lane):   # noqa: F811
    hour = _priced_turn(conv, model, _usage(40_000, hour=40_000, five=0))
    five = _priced_turn(conv, model, _usage(40_000, hour=0, five=40_000))
    bare = _priced_turn(conv, model, _usage(40_000))
    assert hour["ok"] and five["ok"] and bare["ok"]
    row = lambda r: next(c for c in r["usage"]["per_call"] if c.get("js"))              # noqa: E731
    assert row(five)["usd"] == row(bare)["usd"]                                         # as it was priced before
    served = hour["usage"]["model"]                                                     # the model this harness answers as
    premium = (cost_guard.estimate_cost(served, 0, 0, cache_creation_tokens=40_000, cache_creation_1h_tokens=40_000)
               - cost_guard.estimate_cost(served, 0, 0, cache_creation_tokens=40_000))
    assert premium > 0.1 and row(hour)["usd"] - row(five)["usd"] == pytest.approx(premium, abs=2e-6)   # 2x, not 1.25x
    assert row(hour)["cache_creation_tokens"] == 40_000                                 # the row's counts are unchanged


# ------------------------------------------------------- 4. the worst case a fast call is admitted on
def _request(mark_):
    return {"model": OPUS, "max_tokens": 1000,
            "tools": [{"name": "emit", "description": "t" * 4000, "input_schema": {"type": "object"}}],
            "system": [{"type": "text", "text": "s" * 60_000, **({"cache_control": mark_} if mark_ else {})},
                       {"type": "text", "text": "g" * 8_000}],
            "messages": [{"role": "user", "content": "m" * 20_000}]}


def test_the_worst_case_bounds_a_one_hour_write_of_the_marked_prefix_and_only_of_it():
    five, hour, none = door_speed.worst_usd(_request(BEFORE)), door_speed.worst_usd(_request(HOUR)), door_speed.worst_usd(_request(None))
    assert five == pytest.approx(none, rel=0.01)                 # CONTROL: a 5-minute marker is priced as before
    from api.services.uct_agent import budget
    prefix_tokens = (60_000 + 4_000) / door_speed.BYTES_PER_TOKEN_WORST + budget.FRAMING_TOKENS
    extra = hour - five
    assert extra == pytest.approx(prefix_tokens * 8.0 / 1_000_000 * 0.75, rel=0.03)      # the prefix at 2x, fast price
    # the bound: more than a real 1-hour write of that prefix at ~2.7 bytes a token, in fast mode
    real_tokens = (60_000 + 4_000 + 8_000 + 20_000) / 2.7
    assert hour >= cost_guard.estimate_cost(OPUS + "-fast", 0, 1000, cache_creation_tokens=int(real_tokens),
                                            cache_creation_1h_tokens=int((60_000 + 4_000) / 2.7))
    # a marked MESSAGE block: everything before it can be written for the hour, so all of it is priced so
    marked_message = _request(None)
    marked_message["messages"] = [{"role": "user", "content": [{"type": "text", "text": "m" * 20_000, "cache_control": HOUR}]}]
    assert door_speed.worst_usd(marked_message) > hour


def test_the_call_times_row_names_a_one_hour_write_only_when_there_was_one():
    from api.services import door_call_times
    rows = []
    token = door_call_times._ROWS.set(rows)
    try:
        door_call_times.timed(lambda **r: _B(usage=_usage(39_000, hour=39_000, five=0), stop_reason="tool_use"))(tools=[])
        door_call_times.timed(lambda **r: _B(usage=_usage(39_000, hour=0, five=39_000), stop_reason="tool_use"))(tools=[])
    finally:
        door_call_times._ROWS.reset(token)
    assert rows[0]["cache_new"] == 39_000 and rows[0]["cache_1h"] == 39_000
    assert "cache_1h" not in rows[1] and rows[1]["cache_new"] == 39_000    # a row with none is the row it always was
