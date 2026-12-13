"""⭐⭐ (2026-12-12, fix lane G) A MEMBER GIVEN A JAVASCRIPT INDICATOR THEY DID NOT ASK FOR BY NAME IS TOLD HOW TO GET PINE, AND GETS IT.

The door hands a Pine draft the chart can't draw to the JavaScript lane; "write it in Pine" on that indicator was then answered by
the JavaScript lane, which writes no Pine. Stubs only, no paid calls."""
import pytest
from api.services import definition_conversation as dc
from api.services import door_self_verify as dsv
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_ai_edit_script_indicators import CARRIED_JS, SHORT, lane  # noqa: F401
from tests.test_door_named_pine_lane import pine_writes
from tests.test_door_pine_decline_to_js import ACCEPTS_JS, js_writes, tools_called
from tests.test_p2_truth_server import conv, empty_view, model  # noqa: F401
from tests.test_p2x_truth_converse import clean_env  # noqa: F401


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


FIVE = {"sym": "SPY", "tf": "5"}


def _ask(conv, words, **kw):                                                          # noqa: F811
    return conv.converse(words, user_id="u1", view=empty_view(0), chart=FIVE, admin=True, accepts=ACCEPTS_JS, **kw)


def test_THE_HANDOVER_SAYS_HOW_TO_GET_PINE_once(conv, clean_env, model, lane, monkeypatch):   # noqa: F811
    refused = dsv.Finding("chart-refuses", dsv.HISTORY_START, "the chart can't draw this script yet")
    monkeypatch.setattr(dsv, "verify_pine", lambda *a, **k: dsv.Verdict(ran=True, findings=[refused]))
    monkeypatch.setattr(dsv, "verify_js", lambda *a, **k: dsv.Verdict(ran=True))
    model([pine_writes(), js_writes()])
    r = _ask(conv, "Draw a box on each opening range")
    assert r["turn"] == "js" and r["reply"].count(dc.JS_PINE_LINE) == 1 == r["envelope"]["reply"].count(dc.JS_PINE_LINE)


def test_WRITE_IT_IN_PINE_goes_to_the_pine_lane_with_the_indicator(conv, clean_env, model, lane, monkeypatch):   # noqa: F811
    monkeypatch.setattr(dsv, "verify_pine", lambda *a, **k: dsv.Verdict(ran=True))
    client = model([pine_writes()])
    r = _ask(conv, "write it in Pine", script=CARRIED_JS)
    assert tools_called(client) == [sc.TOOL_NAME] and r["script"]["pine"] == SHORT
    sent = client.calls[0]["messages"][0]["content"]
    assert "(bar.high - bar.low) / bar.close * 100" in sent and "label: 'Length'" in sent        # the whole program, to its end
    assert dc.JS_PINE_LINE not in r["reply"] and "Deepvue" not in r["reply"] and "bar.high" not in sent.split("<uct_javascript_indicator>")[0]   # (data, never the member's own words)


def test_CONTROL_any_other_change_stays_an_edit_of_the_javascript(conv, clean_env, model, lane, monkeypatch):   # noqa: F811
    monkeypatch.setattr(dsv, "verify_js", lambda *a, **k: dsv.Verdict(ran=True))
    client = model([js_writes()])
    _ask(conv, "use 20 bars", script=CARRIED_JS)
    assert tools_called(client)[0] == sjs.TOOL_NAME
