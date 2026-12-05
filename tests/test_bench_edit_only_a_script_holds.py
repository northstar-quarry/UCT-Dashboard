"""AN EDIT ONLY A SCRIPT CAN HOLD, ON A FORMULA ON THE BENCH, IS WRITTEN BY THE JAVASCRIPT LANE (2026-12-04, Set H HD022).

"chart St. Louis Fed Financial Stress Index", then "add a 30-bar simple moving average of it in the same pane": an
average of a weekly release over 30 bars is an average of 30 releases (`check_release_averages`), past what a formula
can write out, so the formula lane declined, and on an EMPTY bench that answer goes to the JavaScript lane
(`test_door_release_average_long`). On a bench the member was told no, and the rest of the conversation (make it 40,
recolour, undo) had nothing to act on. Here the JavaScript lane writes the indicator again WITH the edit, from the
bench's own lines, offered as an indicator of its own. No paid calls.
"""
from __future__ import annotations

from api.services import definition_conversation as dc
from api.services import script_js_conversation as sjs
from tests.test_ai_edit_script_indicators import RANGE_JS, lane  # noqa: F401 -- `lane` is a fixture by name
from tests.test_p2_truth_server import _B, conv, emits, env, model, out, view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

WEEKLY = "FRED:STLFSI4"
DAILY = {"sym": "SPY", "tf": "D"}
ACCEPTS_JS = ["note.by", "offer", "script", "js"]
ASK = "add a 30-bar simple moving average of it in the same pane"
READ = {"type": "sym", "value": WEEKLY, "args": [{"type": "series", "name": "close"}]}


def bench():
    o = out("stlfsi", READ, label="FRED:STLFSI4", type_="series")
    o["formula"] = "sym('FRED:STLFSI4', close)"
    return view(1, [o], name="FRED:STLFSI4 Close")


def add_average():
    return {"op": "add_output", "key": "avg", "label": "30-bar average",
            "tree": {"type": "call", "name": "sma", "args": [READ, {"type": "num", "value": 30}]}}


def js_writes():
    answer = {"disposition": "script", "name": "Stress index and its release average", "source": RANGE_JS,
              "reply": "Draws the stress index and the average of its last 30 weekly releases.", "not_built": []}
    return _B(content=[_B(type="tool_use", id="tu_j", name=sjs.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


def tools_called(client):
    return [c["tools"][0]["name"] for c in client.calls]


def test_THE_CASE_the_javascript_lane_writes_the_indicator_with_the_edit(conv, clean_env, model, lane):
    declined = env(1, [], disposition="unsupported", reply="It averages the last 30 releases; written as a script.")
    client = model([emits(env(1, [add_average()], reply="Added it.")), emits(declined), js_writes()])
    r = conv.converse(ASK, user_id="u1", view=bench(), chart=DAILY, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client) == [dc.TOOL_NAME, dc.TOOL_NAME, sjs.TOOL_NAME], (r.get("gate"), r.get("reason"))
    assert r["ok"] is True and r["turn"] == "js" and dc.BENCH_REWRITTEN_LINE in r["reply"]
    sent = str(client.calls[2]["messages"])
    assert "The indicator this is about draws" in sent and "FRED:STLFSI4" in sent   # the bench's own line was handed on


def test_CONTROL_another_decline_on_the_bench_is_not_rewritten(conv, clean_env, model, lane):
    client = model([emits(env(1, [], disposition="unsupported", reply="UCT has no order-book data."))])
    r = conv.converse("add the order book depth", user_id="u1", view=bench(), chart=DAILY, admin=True,
                      accepts=ACCEPTS_JS)
    assert tools_called(client) == [dc.TOOL_NAME] and r.get("turn") != "js"
    assert dc.bench_needs_a_script({"disposition": "unsupported"}, {"refusals": [{"gate": "envelope:reference"}]}) is False
    assert dc.bench_needs_a_script({"disposition": "unsupported"}, {"refusals": [{"gate": dc.RELEASE_AVERAGE_GATE}]})
