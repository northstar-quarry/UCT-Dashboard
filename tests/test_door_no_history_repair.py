"""⭐⭐ (2026-12-12, fix lane G, coordinator ruling on REPAIR-B) A SCRIPT THE CHART REFUSES FOR ITS HISTORY IS NOT REWRITTEN, AND EVERY
REFUSAL REACHES THE MEMBER.

On 5- and 15-minute charts the shipping model's Pine was refused 20 times of 28; 17 repairs drew none of them and turned plain
daily resets into loops. Three more came back as "I couldn't test this one" when the chart was withholding them, and a weekly
MACD on a weekly chart was refused without a word. Stubs only, no paid calls."""
import pytest

from api.services import door_self_verify as dsv
from api.services import door_verify_engine as dve
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_ai_edit_script_indicators import SHORT, lane  # noqa: F401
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


def _engine(monkeypatch, answer):
    monkeypatch.setattr(dve, "available", lambda: True)
    monkeypatch.setattr(dve, "run", lambda req, **k: answer)
    monkeypatch.setattr(dsv, "read_exchange", lambda sym: None)
    bars = [{"t": 1796000000 + i * 300, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1} for i in range(400)]
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: bars[-cap:])
    dsv._FORMULA_RUNS.clear()


HISTORY = {"ok": False, "skip": dsv.HISTORY_START, "why": "this script is drawn bar by bar from its first bar, and this chart's"}
DAILY = {"ok": False, "skip": dsv.PINE_OTHER_TIMEFRAME}


@pytest.mark.parametrize("answer,said", [(HISTORY, "carries values from bar to bar since the symbol's first day"),
                                         (DAILY, "reads daily values on a daily chart only")])
def test_THE_MEMBER_IS_TOLD_in_plain_words(monkeypatch, answer, said):
    _engine(monkeypatch, answer)
    v = dsv.verify_pine(SHORT, "two averages", FIVE)
    assert v.ran and said in dsv.line_for(v) and "couldn't test" not in dsv.line_for(v)


def test_A_FORMULA_READING_THE_CHARTS_OWN_TIMEFRAME_is_said_to_be_refused(monkeypatch):
    _engine(monkeypatch, {"ok": False, "skip": dsv.FORMULA_TIMEFRAME})
    v = dsv.verify_formula({"ops": [{"op": "create"}]}, "weekly macd", {"sym": "AAPL", "tf": "W"})
    assert [f.code for f in v.findings] == ["chart-refuses"] and "not above this chart's own" in dsv.line_for(v)


def test_CONTROL_each_is_one_lane_s_and_any_other_skip_stays_a_skip(monkeypatch):
    for lane_answer, check in ((DAILY, "formula"), ({"ok": False, "skip": dsv.FORMULA_TIMEFRAME}, "pine"),
                               ({"ok": False, "skip": "other-symbol:bare"}, "pine")):
        _engine(monkeypatch, lane_answer)
        v = (dsv.verify_pine(SHORT, "x", FIVE) if check == "pine" else dsv.verify_formula({"ops": [{"op": "create"}]}, "x", FIVE))
        assert not v.ran and v.findings == [], (check, v.findings)


@pytest.mark.parametrize("answer", [HISTORY, DAILY])
def test_THE_FIRST_SCRIPT_GOES_TO_JAVASCRIPT_with_no_pine_repair(conv, clean_env, model, lane, monkeypatch, answer):   # noqa: F811
    _engine(monkeypatch, answer)
    monkeypatch.setattr(dsv, "verify_js", lambda *a, **k: dsv.Verdict(ran=True))         # (the stand-in build is not judged)
    client = model([pine_writes(), js_writes()])
    r = conv.converse("Draw a box on each opening range", user_id="u1", view=empty_view(0), chart=FIVE, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client) == [sc.TOOL_NAME, sjs.TOOL_NAME] and r["turn"] == "js"


def test_A_MEMBER_WHO_NAMES_PINE_keeps_the_first_script_and_the_honest_line(conv, clean_env, model, lane, monkeypatch):   # noqa: F811
    _engine(monkeypatch, HISTORY)
    client = model([pine_writes()])
    r = conv.converse("Write a Pine script that boxes each opening range", user_id="u1", view=empty_view(0), chart=FIVE, admin=True,
                      accepts=ACCEPTS_JS)
    assert tools_called(client) == [sc.TOOL_NAME] and r["script"]["pine"] == SHORT
    assert "can't draw this script yet" in r["reply"] and "write it in JavaScript" in r["reply"]


def test_CONTROL_a_budget_refusal_is_still_a_rewrite_s_to_fix():
    assert not dsv.pine_cannot_draw(["chart-refuses:budget:lookback"])
    assert dsv.pine_cannot_draw([f"chart-refuses:{dsv.HISTORY_START}"])


@pytest.mark.parametrize("guard", ["runtime:interpret:bind-time-text", "runtime:strategy-unsettled"])
def test_a_listing_this_server_does_not_hold_is_not_the_scripts_fault(monkeypatch, guard):
    """(2027-01-01) no exchange, no tick size: every strategy on such a symbol was called a script the chart cannot draw.
    With the exchange known the same refusal is the script's own, and another refusal is said either way."""
    daily = {"sym": "AAPL", "tf": "D"}
    _engine(monkeypatch, {"ok": False, "skip": guard, "why": "the symbol's tick size is not known"})
    v = dsv.verify_pine(SHORT, "two averages", daily)
    assert (v.ran, v.skipped, v.findings) == (False, "no-exchange", [])
    monkeypatch.setattr(dsv, "read_exchange", lambda sym: "NASDAQ")
    assert [f.code for f in dsv.verify_pine(SHORT, "two averages", daily).findings] == ["chart-refuses"]
    _engine(monkeypatch, {"ok": False, "skip": "runtime:interpret:other", "why": "x"})
    assert [f.code for f in dsv.verify_pine(SHORT, "two averages", daily).findings] == ["chart-refuses"]
