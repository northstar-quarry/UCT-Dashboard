"""AN AVERAGE OF MORE RELEASES THAN A FORMULA CAN WRITE OUT IS THE SCRIPT LANE'S (2026-12-04, capability matrix pilot
v2, local subscription rig, items A1443 A1555 A1660).

"colour the background when <a monthly series> is above its 30-bar average": the formula lane averaged the release over
daily bars and `check_release_averages` refused it (right: one release counted 30 times). Its repair asked for the
average of the last 30 RELEASES written out term by term, each term carrying the release event in full; the answers ran
8,700 to 23,000 output tokens, the chart could not read them (`envelope:schema`), and the member was told no.

Held here:
  * past RELEASE_TERMS_MAX terms the refusal is `envelope:release-average-long`: terminal (no repair call) and handed
    to the script lane (`SCRIPT_LANE_GATES`), which counts releases in a loop (`script_release_rule`);
  * at or under it the refusal and its formula repair are exactly as before (`envelope:release-average`);
  * CONTROLS: on a chart whose one bar is one release nothing is refused; a series too far for the chart's reach keeps
    its own "put it on a slower chart" refusal.

No paid calls: every model call is a scripted stub.
"""
from __future__ import annotations

from api.services import definition_conversation as dc
from api.services import script_js_conversation as sjs
from tests.test_p2_truth_server import _B, conv, emits, env, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_ai_edit_script_indicators import RANGE_JS, lane  # noqa: F401 -- `lane` is a fixture by name

MONTHLY = "FRED:PCEC96"
DAILY = {"sym": "AAPL", "tf": "D"}
ASK = "colour the background blue when Real Personal Consumption Expenditures is above its 20-bar average"
ACCEPTS_JS = ["note.by", "offer", "script", "js"]


def S(name):
    return {"type": "series", "name": name}


def N(v):
    return {"type": "num", "value": v}


def above_its_average(n, ticker=MONTHLY):
    read = {"type": "sym", "value": ticker, "args": [S("close")]}
    return {"type": "op", "name": ">", "args": [read, {"type": "call", "name": "sma", "args": [read, N(n)]}]}


def patch(n):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change", "reply": "Built it.",
            "assumptions": [], "ops": [{"op": "create", "name": "PCE above", "placement": "pane", "primary": "a",
                                        "outputs": [{"key": "a", "tree": above_its_average(n)}]}]}


def refused(n, chart=DAILY):
    try:
        dc.check_release_averages(patch(n), chart)
    except dc._Refused as exc:
        return exc
    return None


def test_THE_PRECONDITION_the_series_is_a_monthly_release():
    assert dc._release_cadences()[MONTHLY][0] == "M"


def test_THE_CASE_an_average_of_twenty_releases_is_the_long_gate():
    got = refused(20)
    assert got is not None and got.gate == dc.RELEASE_AVERAGE_LONG_GATE


def test_THE_BOUNDARY_six_terms_keep_the_formula_repair_seven_do_not():
    assert dc.RELEASE_TERMS_MAX == 6
    assert refused(6).gate == "envelope:release-average"
    assert refused(7).gate == dc.RELEASE_AVERAGE_LONG_GATE


def test_CONTROL_a_chart_whose_bar_is_one_release_refuses_nothing():
    assert refused(20, {"sym": "AAPL", "tf": "M"}) is None


def test_THE_WIRING_terminal_handed_to_the_script_lane_and_said_to_the_member():
    g = dc.RELEASE_AVERAGE_LONG_GATE
    assert g in dc._TERMINAL_GATES and g in dc.SCRIPT_LANE_GATES
    assert "more releases than a formula can write out" in dc.REFUSALS[g]


def js_writes(reply="Shades the background where the latest release is above the average of its last 20 releases."):
    answer = {"disposition": "script", "name": "PCE above its release average", "source": RANGE_JS, "reply": reply,
              "not_built": []}
    return _B(content=[_B(type="tool_use", id="tu_j", name=sjs.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


def tools_called(client):
    return [c["tools"][0]["name"] for c in client.calls]


def test_THE_ROUTE_a_long_release_average_goes_to_the_javascript_lane_with_no_repair_call(conv, clean_env, model,
                                                                                          lane):
    client = model([emits(env(0, patch(20)["ops"], reply="Built it.")), js_writes()])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), chart=DAILY, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client) == [dc.TOOL_NAME, sjs.TOOL_NAME], (r.get("gate"), r.get("reason"))
    assert r["ok"] is True and r["turn"] == "js"


def test_CONTROL_a_short_release_average_still_gets_the_formula_repair(conv, clean_env, model, lane):
    short = env(0, patch(4)["ops"], reply="Built it.")
    client = model([emits(short), emits(short)])
    conv.converse(ASK.replace("20-bar", "4-bar"), user_id="u1", view=empty_view(0), chart=DAILY, admin=True,
                  accepts=ACCEPTS_JS)
    assert tools_called(client)[:2] == [dc.TOOL_NAME, dc.TOOL_NAME]
