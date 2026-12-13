"""THE FORMULA LANE'S OWN DECLINE OF AN EDIT ON THE BENCH IS A SCRIPT LANE'S TO BUILD (2026-12-11, 600-idea dev set A,
lane L, "a buildable change is declined and only offered").

stats_table-002 ("add median" to a breakout-returns table), edit_followup-012 ("change the alert message to include the
ticker and close price") and session_seasonal-009 ("track median time of high over 20 days") were each answered "a
formula can't hold that ... want it rewritten as a script?" and nothing was built. On an EMPTY bench the same decline is
handed to the script lanes; on a bench only two named gates were. Held: the formula lane's `unsupported` answer on the
bench hands the turn to the JavaScript lane, which writes the bench again with the change; CONTROLS: data nobody serves
(the order book) is not handed on, a JavaScript decline leaves the formula's decline standing, no JavaScript lane, and
no room left in the turn. Read off the turn's disposition, never its words. No paid calls.
"""
from __future__ import annotations

from api.services import definition_conversation as dc
from api.services import script_js_conversation as sjs
from tests.test_ai_edit_script_indicators import RANGE_JS, lane  # noqa: F401 -- `lane` is a fixture by name
from tests.test_bench_edit_only_a_script_holds import ACCEPTS_JS, DAILY, js_writes, tools_called
from tests.test_p2_truth_server import RSI14, _B, conv, emits, env, model, out, view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

ASK = "add median"
DECLINE = "A median of the breakout returns can't be written as a formula here. Want it rewritten as a script?"
ACCEPTS_PINE = ["note.by", "offer", "script"]


def bench():
    o = out("rsi", RSI14, label="RSI", type_="value")
    o["formula"] = "rsi(close, 14)"
    return view(1, [o], name="RSI")


def declined(reply=DECLINE):
    return emits(env(1, [], disposition="unsupported", reply=reply, note="Needs a script: kept_list: the median of the returns"))


def js_declines():
    answer = {"disposition": "unsupported", "reply": "That cannot be built as a JavaScript indicator."}
    return _B(content=[_B(type="tool_use", id="tu_j", name=sjs.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=100))


def test_THE_RULE_reads_the_disposition():
    need = {"envelope": {"note": "Needs a script: kept_list: the median"}}
    assert dc.bench_needs_a_script({"ok": True, "disposition": "unsupported", **need}, {}, ASK)
    assert not dc.bench_needs_a_script({"ok": True, "disposition": "unsupported", **need}, {}, "add the order book depth")
    # (2026-12-11, the capable-lane rule) a decline that declares no need stays with the bench
    assert not dc.bench_needs_a_script({"ok": True, "disposition": "unsupported"}, {}, ASK)
    assert not dc.bench_needs_a_script({"ok": True, "disposition": "answer"}, {}, ASK)
    assert not dc.bench_needs_a_script({"ok": False, "disposition": "unsupported", "gate": "x"}, {}, ASK)


def test_THE_RULE_every_empty_bench_script_gate_counts_on_the_bench_too():
    assert dc.SCRIPT_LANE_GATES <= dc.BENCH_SCRIPT_GATES
    assert dc.bench_needs_a_script({"disposition": "unsupported"}, {"refusals": [{"gate": dc.RUNNING_VALUE_GATE}]})


def test_THE_CASE_the_decline_is_built_by_the_javascript_lane(conv, clean_env, model, lane):
    client = model([declined(), js_writes()])
    r = conv.converse(ASK, user_id="u1", view=bench(), chart=DAILY, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client) == [dc.TOOL_NAME, sjs.TOOL_NAME], (r.get("gate"), r.get("reason"))
    assert r["ok"] is True and r["turn"] == "js" and r["script"].get("replaces_bench") is True
    assert "The indicator this is about draws" in str(client.calls[1]["messages"])


def test_CONTROL_data_nobody_serves_is_not_handed_on(conv, clean_env, model, lane):
    client = model([declined("UCT has no order-book data.")])
    r = conv.converse("add the order book depth", user_id="u1", view=bench(), chart=DAILY, admin=True,
                      accepts=ACCEPTS_JS)
    assert tools_called(client) == [dc.TOOL_NAME] and r.get("turn") != "js"


def test_CONTROL_a_javascript_decline_leaves_the_formula_decline_standing(conv, clean_env, model, lane):
    client = model([declined(), js_declines()])
    r = conv.converse(ASK, user_id="u1", view=bench(), chart=DAILY, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client) == [dc.TOOL_NAME, sjs.TOOL_NAME]
    assert r.get("disposition") == "unsupported" and r.get("turn") != "js" and DECLINE in (r.get("reply") or "")


def test_CONTROL_no_javascript_lane_one_call(conv, clean_env, model, lane):
    client = model([declined()])
    r = conv.converse(ASK, user_id="u1", view=bench(), chart=DAILY, admin=True, accepts=ACCEPTS_PINE)
    assert tools_called(client) == [dc.TOOL_NAME] and r.get("disposition") == "unsupported"


def test_CONTROL_no_room_left_one_call(conv, clean_env, model, lane, monkeypatch):
    monkeypatch.setattr(dc, "another_call_fits", lambda *_, **__: False)
    client = model([declined()])
    r = conv.converse(ASK, user_id="u1", view=bench(), chart=DAILY, admin=True, accepts=ACCEPTS_JS)
    assert sjs.TOOL_NAME not in tools_called(client) and r.get("disposition") == "unsupported"
