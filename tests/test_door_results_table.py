"""(2026-12-27) A BACKTEST THAT SHOWS NO RESULTS (`door_results_table`).

A strategy traded on the lane's trade tools that never reads the trade book's results draws no table of trades, win
rate, return and drawdown. The lane's one self-check repair asks for that table. Positives for each written form,
controls for every case left alone, the switch, the route name, and the turn."""
from __future__ import annotations

import pytest

from api.services import door_results_table as drt
from api.services import script_server_lane as ssl
from tests.test_ai_edit_script_indicators import ACCEPTS_JS, ask, lane, writes_js  # noqa: F401 -- fixtures by name
from tests.test_p2_truth_server import conv, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

needs_js = pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")

#: an average-reclaim long with a stop and an exit on the trade tools; RESULTS is where each case reads (or not) results
TRADES = """indicator({
  name: 'Average reclaim',
  pane: 'price',
  inputs: { len: { type: 'int', default: 20, min: 2, max: 200, label: 'Average length' } },
  outputs: {
    buy: { type: 'marker', label: 'Buy', position: 'below', shape: 'arrowUp', color: '#38bdf8' },
    out: { type: 'marker', label: 'Exit', position: 'above', shape: 'xcross', color: '#9ca3af' },
  },
  compute(bar) {
    const i = bar.input, m = bar.ta.sma('close', i.len), lo = bar.ta.lowest('low', 10)
    let took = false
    if (!bar.trade.open && m !== null && lo !== null && bar.close > m && bar.past('close', 1) < m) {
      took = bar.trade.enter('long', { stop: lo })
    }
    if (bar.trade.open && m !== null && bar.close < m) bar.trade.exit()
    RESULTS
    return { buy: took, out: !!bar.trade.last }
  },
})
"""
TABLE = ("if (bar.isLast) { const s = bar.trade.stats(); bar.rows('res', null, [['Trades', s.trades, 'shares'], "
         "['Win rate', s.winRate, 'pct'], ['Total return', s.totalPct, 'signedPct'], "
         "['Max drawdown', s.maxDrawdownPct, 'pct']]) }")
ONE_ROW = ("const l = bar.trade.last; if (l) { bar.state.n = (bar.state.n ?? 0) + 1 } "
           "if (bar.isLast) bar.rows('res', null, [['Exits', bar.state.n ?? 0, 'shares']])")
NO_TABLE = TRADES.replace("RESULTS", "")
WITH_TABLE = TRADES.replace("RESULTS", TABLE)

ASK = "buy a close back above the 20 day average with a stop at the 10 day low, sell on a close below it"
FOLLOW = "add a row at the top of the table with the longest losing run"


def test_THE_CASE_trades_with_no_results_read_gets_the_finding():
    found = drt.findings(NO_TABLE, ASK)
    assert [f.code for f in found] == [drt.CODE]
    assert found[0].detail == drt.REPAIR and "bar.trade.stats()" in drt.REPAIR


def test_THE_CASE_a_follow_up_about_the_table_that_draws_one_hand_kept_row():
    src = TRADES.replace("RESULTS", ONE_ROW)
    assert drt.missing(src, FOLLOW, [ASK])
    assert not drt.missing(src, FOLLOW, [])                     # the member's words name no trade test at all


def test_THE_CASE_a_results_read_only_in_a_comment_or_a_string_is_no_read():
    assert drt.missing(TRADES.replace("RESULTS", "// const s = bar.trade.stats()"), ASK)
    assert drt.missing(TRADES.replace("RESULTS", "const k = 'bar.trade.stats()'"), ASK)


@pytest.mark.parametrize("read", [TABLE, "const s = bar.trade.stats()", "const t = bar.trade, s = t.stats()",
                                  "const list = bar.trade.trades(5)"])
def test_CONTROL_a_program_that_reads_its_results_says_nothing(read):
    assert drt.findings(TRADES.replace("RESULTS", read), ASK) == []


def test_CONTROL_no_trade_tools_says_nothing():
    src = NO_TABLE.replace("bar.trade.enter('long', { stop: lo })", "true").replace("bar.trade.exit()", "{}")
    src = src.replace("!bar.trade.open && ", "").replace("bar.trade.open && ", "").replace("!!bar.trade.last", "false")
    assert "bar.trade" not in src
    assert drt.findings(src, ASK) == []


@pytest.mark.parametrize("words", ["mark where price closes back above the 20 day average",
                                   "backtest it, no table please, just the arrows",
                                   "a strategy without the stats table", "remove the results table"])
def test_CONTROL_no_trade_test_asked_or_a_table_turned_away_says_nothing(words):
    assert drt.findings(NO_TABLE, words) == []


def test_CONTROL_a_table_turned_away_on_an_earlier_turn_still_holds():
    assert drt.findings(NO_TABLE, "make the stop the 5 day low", [ASK, "drop the table"]) == []


def test_THE_SWITCH_off_finds_nothing(monkeypatch):
    monkeypatch.setenv(drt.ENV, "off")
    assert drt.findings(NO_TABLE, ASK) == [] and not drt.missing(NO_TABLE, ASK)


def test_unread_inputs_never_raise():
    for bad in (None, 3, "", "enter"):
        assert drt.findings(bad, ASK) == []
    assert drt.findings(NO_TABLE, None, None) == []
    assert drt.whenever_fits(None) is False


def test_its_repair_is_started_whenever_a_call_fits():
    assert drt.whenever_fits(drt.findings(NO_TABLE, ASK))
    assert not drt.whenever_fits(drt.findings(WITH_TABLE, ASK))


def test_the_route_is_a_closed_js_step_name():
    from api.services import definition_conversation as dconv
    flags = list(dconv.JS_STEP_FLAGS)
    assert flags.index("results_table_repaired") < flags.index("reply_colour_words")
    assert flags[flags.index("alpha_mended") - 1] == "reply_colour_fixed_cut"
    assert dconv.routes_of({"js": {"results_table_repaired": True}}) == "js:results_table_repaired"


# ═══ the turn ═════════════════════════════════════════════════════════════════════════════════════════════════════
@needs_js
def test_THE_TURN_a_build_with_no_results_table_gets_one_repair_and_the_table_ships(conv, clean_env, model, lane):
    client = model([writes_js(NO_TABLE, reply="It buys the reclaim and sells below the average."),
                    writes_js(WITH_TABLE, reply="It buys the reclaim; a table shows trades, win rate, return and drawdown.")])
    r = ask(conv, ASK, accepts=ACCEPTS_JS)
    assert len(client.calls) == 2 and r["ok"] is True
    assert r["script"]["source"] == WITH_TABLE
    assert "A BACKTEST SHOWS ITS RESULTS" in str(client.calls[1])


@needs_js
def test_THE_TURN_the_repair_runs_past_the_hint_budget_while_a_call_fits(conv, clean_env, model, lane, monkeypatch):
    from api.services import definition_conversation as dconv
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *a, **k: False)
    client = model([writes_js(NO_TABLE, reply="It buys the reclaim and sells below the average."),
                    writes_js(WITH_TABLE, reply="It buys the reclaim; a table shows trades, win rate, return and drawdown.")])
    r = ask(conv, ASK, accepts=ACCEPTS_JS)
    assert len(client.calls) == 2 and r["script"]["source"] == WITH_TABLE


@needs_js
def test_CONTROL_THE_TURN_a_build_with_its_table_has_no_second_call(conv, clean_env, model, lane):
    client = model([writes_js(WITH_TABLE, reply="It buys the reclaim; a table shows trades, win rate, return and drawdown.")])
    r = ask(conv, ASK, accepts=ACCEPTS_JS)
    assert len(client.calls) == 1 and r["script"]["source"] == WITH_TABLE


@needs_js
def test_CONTROL_THE_TURN_with_the_switch_off_the_build_ships_as_written(conv, clean_env, model, lane, monkeypatch):
    monkeypatch.setenv(drt.ENV, "off")
    client = model([writes_js(NO_TABLE, reply="It buys the reclaim and sells below the average.")])
    r = ask(conv, ASK, accepts=ACCEPTS_JS)
    assert len(client.calls) == 1 and r["script"]["source"] == NO_TABLE
