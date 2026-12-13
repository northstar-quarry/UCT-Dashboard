"""A REQUEST THAT NAMES PINE, ABOUT THE FORMULA ON THE BENCH, IS WRITTEN IN PINE (2026-12-11, 600-idea dev set A
edit_followup-030, lane L "lane not honoured").

"Also convert this whole thing to Pine so I can use it elsewhere", after a formula build, was answered by the formula
lane ("I can't write Pine from this formula lane ... want me to hand this over?") and nothing was built; the bench's
script hand-off (#4919) would write JavaScript, never the lane the member named. Held: the Pine lane writes the bench
indicator from its lines, with the door's line (`BENCH_PINE_LINE`); its decline stands with the JavaScript build offered
(`NAMED_LANE_OFFER`), never swapped silently; CONTROLS: a request that does not name Pine keeps the formula-first bench
turn and its JavaScript hand-off, no room left means no Pine call, a Pine turn that neither builds nor declines leaves
the formula's answer standing and still never JavaScript. No paid calls.
"""
from __future__ import annotations

from api.services import definition_conversation as dc
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_ai_edit_script_indicators import SHORT, lane  # noqa: F401 -- `lane` is a fixture by name
from tests.test_bench_edit_only_a_script_holds import ACCEPTS_JS, DAILY, js_writes, tools_called
from tests.test_door_pine_decline_to_js import pine_declines
from tests.test_p2_truth_server import RSI14, _B, conv, emits, env, model, out, view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

NAMED = "now turn this whole indicator into Pine so I can take it to another platform"
UNNAMED = "add median"


def bench(formula="rsi(close, 14)"):
    o = out("rsi", RSI14, label="RSI", type_="value")
    if formula:
        o["formula"] = formula
    return view(1, [o], name="RSI")


def pine_writes(reply="The RSI(14), as a Pine indicator."):
    answer = {"disposition": "script", "reply": reply, "name": "RSI", "pine": SHORT, "not_built": []}
    return _B(content=[_B(type="tool_use", id="tu_s", name=sc.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


def declined(reply="A formula cannot write Pine. Want it handed over?"):
    return emits(env(1, [], disposition="unsupported", reply=reply, note="Needs a script: kept_list: the median"))


def test_THE_CASE_the_bench_is_written_in_pine(conv, clean_env, model, lane):
    client = model([pine_writes()])
    r = conv.converse(NAMED, user_id="u1", view=bench(), chart=DAILY, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client) == [sc.TOOL_NAME], (r.get("gate"), r.get("reason"))
    assert r["ok"] is True and r["turn"] == "script" and dc.BENCH_PINE_LINE in r["reply"]
    assert "The indicator this is about draws: RSI = rsi(close, 14)" in str(client.calls[0]["messages"])


def test_THE_CASE_a_pine_decline_stands_with_the_javascript_build_offered(conv, clean_env, model, lane):
    client = model([pine_declines(), pine_declines(), js_writes()])
    r = conv.converse(NAMED, user_id="u1", view=bench(), chart=DAILY, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client) == [sc.TOOL_NAME, sc.TOOL_NAME]     # never the formula lane, never JavaScript
    assert r["ok"] is False and r["gate"] == sc.DECLINED_GATE and dc.NAMED_LANE_OFFER in r["reason"]


def test_CONTROL_an_unnamed_edit_keeps_the_formula_first_turn_and_its_javascript_hand_off(conv, clean_env, model, lane):
    client = model([declined(), js_writes()])
    r = conv.converse(UNNAMED, user_id="u1", view=bench(), chart=DAILY, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client) == [dc.TOOL_NAME, sjs.TOOL_NAME]
    assert r["turn"] == "js"


def test_CONTROL_no_room_left_no_pine_call_and_never_javascript(conv, clean_env, model, lane, monkeypatch):
    monkeypatch.setattr(dc, "another_call_fits", lambda *_, **__: False)
    client = model([declined()])
    r = conv.converse(NAMED, user_id="u1", view=bench(), chart=DAILY, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client) == [dc.TOOL_NAME] and r.get("turn") != "js"


def test_CONTROL_a_pine_turn_that_neither_builds_nor_declines_leaves_the_formula_answer_never_javascript(
        conv, clean_env, model, lane, monkeypatch):
    monkeypatch.setattr(dc, "bench_in_named_pine", lambda *a, **k: None)
    client = model([declined(), js_writes()])
    r = conv.converse(NAMED, user_id="u1", view=bench(), chart=DAILY, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client) == [dc.TOOL_NAME], (r.get("turn"), r.get("reason"))
    assert r.get("turn") != "js"


def test_CONTROL_a_bench_with_no_formula_lines_takes_the_ordinary_turn(conv, clean_env, model, lane):
    client = model([declined()])
    conv.converse(NAMED, user_id="u1", view=bench(formula=None), chart=DAILY, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client)[:1] == [dc.TOOL_NAME]


def test_CONTROL_a_lane_limit_on_a_named_pine_turn_is_never_rerouted_to_javascript(conv, clean_env, model, lane,
                                                                                    monkeypatch):
    monkeypatch.setattr(dc, "bench_in_named_pine", lambda *a, **k: None)
    monkeypatch.setattr(dc, "ok_with_lane_limit", lambda result: (result or {}).get("disposition") == "change")
    built = emits(env(1, [{"op": "set_slot", "slot": "rsi#0.1", "value": 21}], disposition="change",
                      reply="Set the RSI to 21."))
    client = model([built, js_writes()])
    r = conv.converse(NAMED, user_id="u1", view=bench(), chart=DAILY, admin=True, accepts=ACCEPTS_JS)
    assert sjs.TOOL_NAME not in tools_called(client) and r.get("turn") != "js", (r.get("gate"), r.get("reason"))
