"""⭐⭐ (2026-12-12, fix lane G) A SCRIPT ON AN INTRADAY CHART IS ONE THE CHART DRAWS. The experiment's three arms, on one commit.

REPAIR-B on the shipping model: the chart refused 8 of the first 10 Pine scripts written for a 5-minute chart
(`runtime:history-start`), and a Pine repair never made one drawable. Stubs only, no paid calls."""
import pytest

from api.services import door_self_verify as dsv
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_ai_edit_script_indicators import lane  # noqa: F401
from tests.test_door_named_pine_lane import pine_writes
from tests.test_door_pine_decline_to_js import ACCEPTS_JS, js_writes, tools_called
from tests.test_p2_truth_server import conv, empty_view, model  # noqa: F401
from tests.test_p2x_truth_converse import clean_env  # noqa: F401

ASK = "Draw a box on each opening range of every session"
FIVE = {"sym": "SPY", "tf": "5"}
REFUSED = dsv.Finding("chart-refuses", "runtime:runtime:history-start", "the chart refuses to draw it")


@pytest.fixture
def ask(conv, clean_env, model, lane, monkeypatch):                                   # noqa: F811
    """`ask(arm, words, chart, *answers)` -> the tools called, the result and the client. Pine drafts are refused by the chart."""
    def run(arm, words, chart, *answers):
        monkeypatch.setenv(dsv.INTRADAY_SCRIPTS_ENV, arm)
        monkeypatch.setattr(dsv, "verify_pine", lambda *a, **k: dsv.Verdict(ran=True, findings=[REFUSED]))
        client = model(list(answers))
        r = conv.converse(words, user_id="u1", view=empty_view(0), chart=chart, admin=True, accepts=ACCEPTS_JS)
        return tools_called(client), r, client
    return run


def test_AS_TODAY_the_refused_draft_gets_a_pine_repair(ask):
    tools, r, client = ask("", ASK, FIVE, pine_writes(), pine_writes(), js_writes())
    assert tools[:2] == [sc.TOOL_NAME, sc.TOOL_NAME]
    assert dsv.HISTORY_START_HINT not in str(client.calls[1]["messages"])


def test_HANDOFF_the_refused_draft_goes_straight_to_javascript(ask):
    tools, r, _ = ask("handoff", ASK, FIVE, pine_writes(), js_writes())
    assert tools == [sc.TOOL_NAME, sjs.TOOL_NAME] and r["turn"] == "js"


def test_JS_FIRST_on_an_intraday_chart_and_pine_everywhere_else(ask):
    tools, r, _ = ask("js", ASK, FIVE, js_writes())
    assert tools == [sjs.TOOL_NAME] and r["turn"] == "js"
    tools, _r, _ = ask("js", ASK, {"sym": "SPY", "tf": "D"}, pine_writes(), js_writes())
    assert tools[0] == sc.TOOL_NAME


@pytest.mark.parametrize("arm", ["handoff", "js"])
def test_A_REQUEST_THAT_NAMES_PINE_stays_pine_and_its_repair_is_told_what_draws(ask, arm):
    tools, r, client = ask(arm, "Write a Pine script that draws a box on each opening range", FIVE, pine_writes(), pine_writes())
    assert tools == [sc.TOOL_NAME, sc.TOOL_NAME] and r["turn"] == "script"
    assert dsv.HISTORY_START_HINT in str(client.calls[1]["messages"])


@pytest.mark.parametrize("raw,arm", [("", ""), ("JS ", "js"), ("handoff", "handoff"), ("nonsense", "")])
def test_THE_SWITCH_is_read_per_call_and_off_by_default(monkeypatch, raw, arm):
    monkeypatch.setenv(dsv.INTRADAY_SCRIPTS_ENV, raw)
    assert dsv.intraday_scripts() == arm
    monkeypatch.delenv(dsv.INTRADAY_SCRIPTS_ENV)
    assert dsv.intraday_scripts() == "" and not dsv.pine_cannot_draw([dsv.HISTORY_START])
