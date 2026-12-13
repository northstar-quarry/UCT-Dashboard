"""AN AVERAGE OF MORE RELEASES THAN A FORMULA CAN WRITE OUT IS THE SCRIPT LANE'S (2026-12-04, capability matrix pilot
v2, local subscription rig, items A1443 A1555 A1660).

"colour the background when <a monthly series> is above its 30-bar average": the formula lane averaged the release over
daily bars and `check_release_averages` refused it (right: one release counted 30 times). Its repair asked for the
average of the last 30 RELEASES written out term by term, each term carrying the release event in full; the answers ran
8,700 to 23,000 output tokens, the chart could not read them (`envelope:schema`), and the member was told no.

Held here (the gate keeps its one owner and its one repair: `test_door_each_guard_says_what_happened`):
  * past RELEASE_TERMS_MAX terms the repair asks for a one-line `unsupported` instead of the terms, and the door hands
    that answer to the script lane, which counts releases in a loop (`script_release_rule`);
  * at or under it the repair asks for the terms exactly as before;
  * CONTROLS: on a chart whose one bar is one release nothing is refused; a series too far for the chart's reach keeps
    its own "put it on a slower chart" refusal.

No paid calls: every model call is a scripted stub.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from api.services import script_js_conversation as sjs
from tests.test_p2_truth_server import _B, conv, emits, env, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_ai_edit_script_indicators import RANGE_JS, lane  # noqa: F401 -- `lane` is a fixture by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


MONTHLY = "FRED:PCEC96"
DAILY = {"sym": "AAPL", "tf": "D"}
ASK = "colour the background blue when Real Personal Consumption Expenditures is above the average of its last 20 releases"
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


LONG = "Answer with disposition `unsupported`"


def test_THE_PRECONDITION_the_series_is_a_monthly_release():
    assert dc._release_cadences()[MONTHLY][0] == "M"


def test_THE_CASE_an_average_of_twenty_releases_asks_for_unsupported_not_twenty_terms():
    got = refused(20)
    assert got is not None and got.gate == "envelope:release-average"
    assert LONG in got.detail and "more than a formula can write out" in got.detail


def test_THE_BOUNDARY_six_terms_keep_the_formula_repair_seven_do_not():
    assert dc.RELEASE_TERMS_MAX == 6
    assert LONG not in refused(6).detail and "Average RELEASES" in refused(6).detail
    assert LONG in refused(7).detail


def test_CONTROL_a_chart_whose_bar_is_one_release_refuses_nothing():
    assert refused(20, {"sym": "AAPL", "tf": "M"}) is None


def js_writes(reply="Shades the background where the latest release is above the average of its last 20 releases."):
    answer = {"disposition": "script", "name": "PCE above its release average", "source": RANGE_JS, "reply": reply,
              "not_built": []}
    return _B(content=[_B(type="tool_use", id="tu_j", name=sjs.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


def tools_called(client):
    return [c["tools"][0]["name"] for c in client.calls]


def test_THE_ROUTE_the_repairs_unsupported_answer_goes_to_the_javascript_lane(conv, clean_env, model, lane):
    declined = env(0, [], disposition="unsupported", reply="It averages the last 20 releases; written as a script.")
    client = model([emits(env(0, patch(20)["ops"], reply="Built it.")), emits(declined), js_writes()])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), chart=DAILY, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client) == [dc.TOOL_NAME, dc.TOOL_NAME, sjs.TOOL_NAME], (r.get("gate"), r.get("reason"))
    assert LONG in str(client.calls[1]["messages"])                 # the repair asked for `unsupported`
    assert r["ok"] is True and r["turn"] == "js"


def test_THE_FALLBACK_a_release_average_still_refused_after_the_repair_goes_to_the_javascript_lane(conv, clean_env,
                                                                                                    model, lane):
    # (pilot rerun 2, A1555) the repair was spent on another gate, or the model wrote the average over bars again:
    # the last refusal is the release average, and the script lane counts releases
    again = env(0, patch(20)["ops"], reply="Built it.")
    client = model([emits(again), emits(again), js_writes()])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), chart=DAILY, admin=True, accepts=ACCEPTS_JS)
    assert dc.RELEASE_AVERAGE_GATE in dc.SCRIPT_LANE_GATES
    assert tools_called(client) == [dc.TOOL_NAME, dc.TOOL_NAME, sjs.TOOL_NAME], (r.get("gate"), r.get("reason"))
    assert r["ok"] is True and r["turn"] == "js"
