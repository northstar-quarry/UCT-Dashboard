"""2026-12-06 exam follow-up classes Q, R, S, reproduced with our OWN asks (the sealed set is never read).

Q. a timeframe follow-up to a JavaScript program ("now make it weekly") whose answer held no usable tool call (prose, or
   a program cut at the output limit) raised in `js_turn` and ended in an internal error, never its repair.
R. "add X in the same pane" was answered in words (X handed on as a second indicator): it is a CHANGE here.
S. "move <line> to its own pane" came back as remove_output of that line: the move keeps the line.
"""
from __future__ import annotations

from api.services import script_js_conversation as sjs
from tests.test_ai_edit_script_indicators import (  # noqa: F401 -- fixtures by name
    ACCEPTS_JS, CARRIED_JS, RANGE_JS_20, ask, lane, writes_js,
)
from tests.test_p2_truth_server import _B, conv, emits, env, model, out, view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

CHART = {"sym": "NVDA", "tf": "D"}
CLOSE = {"type": "series", "name": "close"}


def _ema(n):
    return {"type": "call", "name": "ema", "args": [CLOSE, {"type": "num", "value": n}]}


def _price_view():
    v = view(1, [out("ema20", _ema(20), label="EMA 20", type_="series"),
                 out("ema50", _ema(50), label="EMA 50", type_="series")], name="EMAs")
    v["definition"]["placement"] = "price"
    return v


def prose_only():
    return _B(content=[_B(type="text", text="Here is the weekly version: indicator({ ...")], stop_reason="max_tokens",
              usage=_B(input_tokens=900, output_tokens=400))


# ── Q ────────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_Q_a_weekly_follow_up_with_no_usable_tool_call_is_repaired_never_an_internal_error(conv, clean_env, model,
                                                                                            lane):
    client = model([prose_only(), writes_js(RANGE_JS_20, reply="Now reads the weekly range.")])
    r = ask(conv, "now make it weekly", accepts=ACCEPTS_JS, script=CARRIED_JS)
    assert not str(r.get("gate") or "").startswith("internal"), (r.get("gate"), r.get("reason"))
    assert r["ok"] is True and r["turn"] == "js" and len(client.calls) == 2
    assert client.calls[0]["tools"][0]["name"] == sjs.TOOL_NAME


# ── R ────────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_R_the_same_pane_words_are_an_addition_cue_the_door_reads(conv):
    v = _price_view()
    assert conv.asks_same_pane_addition("add RSI 14 in the same pane", v)
    assert conv.asks_same_pane_addition("put the ATR in this pane too", v)
    assert not conv.asks_same_pane_addition("add RSI 14 below it", v)
    assert not conv.asks_same_pane_addition("move the RSI to its own pane", v)


def test_R_an_addition_in_the_same_pane_answered_in_words_is_repaired_into_a_change(conv, clean_env, model):
    handed_on = env(1, [], disposition="unsupported", reply="RSI is a second indicator of its own.",
                    note="Second indicator: RSI of the close, length 14, in its own pane")
    built = env(1, [{"op": "add_output", "key": "rsi",
                     "tree": {"type": "call", "name": "rsi", "args": [CLOSE, {"type": "num", "value": 14}]}}],
                reply="Added RSI 14 to this pane; it shares the price scale, so it reads flat.")
    client = model([emits(handed_on), emits(built)])
    r = conv.converse("add RSI 14 in the same pane", user_id="u1", view=_price_view(), chart=CHART)
    assert len(client.calls) == 2, (r.get("gate"), r.get("reason"))
    assert "envelope:same-pane-unbuilt" in str(client.calls[1]["messages"])
    assert r["ok"] is True and any(o["op"] == "add_output" for o in r["envelope"]["ops"])


# ── S ────────────────────────────────────────────────────────────────────────────────────────────────────────────
def test_S_move_words_name_the_target():
    from api.services import definition_conversation as dconv
    assert dconv.move_target("move the 50 ema to its own pane") == "pane"
    assert dconv.move_target("move the ATR to the price pane") == "price"
    assert dconv.move_target("put the RSI onto the candles") == "price"
    assert dconv.move_target("remove the 50 ema") is None
    assert dconv.move_target("move the 50 ema to its own pane and delete the 20") is None


def test_S_a_move_that_removed_the_line_keeps_it_and_moves_the_indicator(conv, clean_env, model):
    removed = env(1, [{"op": "remove_output", "output": "ema50"}], reply="Moved the 50 EMA to its own indicator.",
                  note="Second indicator: EMA of the close, length 50, in its own pane")
    model([emits(removed), emits(removed)])
    r = conv.converse("move the 50 ema to its own pane", user_id="u1", view=_price_view(), chart=CHART)
    assert r["ok"] is True, (r.get("gate"), r.get("reason"))
    ops = r["envelope"]["ops"]
    assert not any(o.get("op") == "remove_output" for o in ops)
    assert {"op": "set_placement", "target": "pane"} in ops
    assert "Nothing was removed" in r["envelope"]["reply"]
