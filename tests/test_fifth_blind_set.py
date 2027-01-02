"""(2027-01-02, a fifth blind set of forty) Five replies and builds the door itself had made worse."""
import pytest

from api.services import (data_catalogue, door_build_rules as rules, door_run_reading as rr, door_self_verify as dsv,
                          reply_claims, reply_voice, script_server_lane as ssl)
from tests.test_answer_with_the_run import CHART, _bars

needs_engine = pytest.mark.skipif(not ssl.available(), reason="the JavaScript sandbox is not installed")


# ── a table the member calls a box ──
@pytest.mark.parametrize("said", ["The box shows the entry, the stop and 40 shares.", "A small box in the top corner lists the plan."])
def test_a_table_called_a_box_is_not_a_rectangle_nobody_drew(said):
    assert reply_claims.drawn_claims(said, frozenset({"table", "value"})) == []


def test_CONTROL_a_rectangle_nobody_drew_is_still_a_claim():
    assert [c["kind"] for c in reply_claims.drawn_claims("A blue box covers the range.", frozenset({"table", "value"}))] == ["box"]
    assert [c["kind"] for c in reply_claims.drawn_claims("The box shows the range.", frozenset({"line"}))] == ["box"]


# ── a part left out is not a series UCT lacks ──
def test_a_series_missing_only_its_own_scale_is_no_claim_about_data():
    assert data_catalogue.false_claims("Not included: the correlation on a separate left scale.") == []


def test_CONTROL_a_series_called_missing_is_still_corrected():
    assert [c["ticker"] for c in data_catalogue.false_claims("Not included: the stock's beta.")] == ["SCR:BETA"]


# ── "everything else" as a rule ──
def test_everything_else_is_a_rule_and_stays():
    said = "The rules: Calm: the range is under its average; Wild: everything else. Each length is a setting."
    assert reply_voice.cut_repair_talk(said, "sort the days into calm and wild", True) == said


@pytest.mark.parametrize("said", ["Everything else is unchanged.", "The line is thicker, and everything else stays as it was.", "I kept everything else."])
def test_CONTROL_what_a_first_build_carries_over_from_nowhere_is_still_cut(said):
    assert "verything else" not in reply_voice.cut_repair_talk("A line follows the closing price. " + said, "draw a line", True)


# ── the chart's candles hidden behind the build's own ──
OWN = """indicator({ name: 'Plain bars', pane: 'price', outputs: { bars: { type: 'candles', label: 'Bars' },
  hide: { type: 'barcolor', color: '%s', label: 'Hide chart candles' } },
  compute(bar) { const o = bar.open, c = bar.close
    return { bars: { open: o, high: Math.max(o, c), low: Math.min(o, c), close: c, color: '#00796b' }, hide: true } } })"""


@needs_engine
@pytest.mark.parametrize("colour,tints", [("#00000000", False), ("#2962ff", True)])
def test_a_see_through_bar_colour_hides_and_does_not_tint(colour, tints):
    got = dsv.verify_js(OWN % colour, "draw plain thick bars without wicks", CHART, bars=_bars())
    assert got.ran and (("shading-most-bars", "hide") in [(f.code, f.key) for f in got.findings]) is tints


# ── an ask to settle something ──
@pytest.mark.parametrize("ask,wants", [("my friend says so. prove it right or wrong", True), ("show me what the next day did on average", True),
                                       ("settle a bet for us", True), ("show the average line", False), ("improve the colours", False)])
def test_an_ask_to_settle_something_wants_the_figures(ask, wants):
    assert rr.asks(ask) is wants


# ── a cost in cents ──
@pytest.mark.parametrize("ask,sent", [("charge me 1 cent a share", True), ("with $0.01 per share commission", True), ("two ticks of slippage", True),
                                      ("charge 0.1% a side", False), ("plot earnings per share", False)])
def test_a_cost_in_cents_a_share_is_held_to_a_ceiling(ask, sent):
    assert (rules.CENTS_A_SHARE_RULE in rules.js_gated_text(ask)) is sent
    assert rules.CENTS_A_SHARE_RULE not in rules.js_core_text()
