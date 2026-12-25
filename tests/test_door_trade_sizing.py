"""(2026-12-25) A BACKTEST WHOSE RESULTS LEAVE OUT THE SHARE SIZE IT WORKS OUT (`door_trade_sizing`).

A risk-sized strategy (shares from an account, a risk percent and the stop) that enters every trade with no size shows
a share count AND results for the whole account in each trade. The writer is told how to pass the size (a line beside
the trade tools), the lane's one self-check repair is told when it did not, and a build that still ships that way says
so in one plain sentence. Positives for each written form, controls for every case left alone, the engine's own
reading of the size, and the turn."""
from __future__ import annotations

import random

import pytest

from api.services import door_trade_sizing as dts
from api.services import script_server_lane as ssl
from tests.test_ai_edit_script_indicators import ACCEPTS_JS, ask, lane, writes_js  # noqa: F401 -- fixtures by name
from tests.test_p2_truth_server import conv, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

needs_js = pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")

#: a pullback buy sized by risk with the sizing helper; ENTRY is where each case puts its entry
HELPER = """indicator({
  name: 'Pullback buy, sized',
  pane: 'price',
  inputs: {
    acct: { type: 'float', default: 50000, min: 100, label: 'Account size' },
    riskPct: { type: 'float', default: 0.5, min: 0.1, max: 10, label: 'Risk per trade %' },
    look: { type: 'int', default: 5, min: 2, max: 50, label: 'Stop lookback' },
    hold: { type: 'int', default: 5, min: 1, max: 100, label: 'Bars held' },
  },
  outputs: {
    buy: { type: 'marker', label: 'Buy', position: 'below', shape: 'arrowUp', color: '#38bdf8' },
    res: { type: 'value', label: 'Results' },
  },
  compute(bar) {
    const i = bar.input, st = bar.state
    const lo = bar.ta.lowest('low', i.look)
    let took = false
    if (!bar.trade.open && lo !== null && lo < bar.close && bar.close > bar.past('close', 1)) {
      const sh = bar.size({ account: i.acct, riskPct: i.riskPct, stop: lo })
      if (sh > 0) { took = ENTRY; if (took) st.shares = sh }
    }
    if (bar.trade.open && bar.index - bar.trade.open.bar >= i.hold) bar.trade.exit()
    if (bar.isLast) {
      const s = bar.trade.stats()
      bar.rows('res', null, [['Trades', s.trades, 'shares'], ['Win rate', s.winRate, 'pct'], ['Total return', s.totalPct, 'signedPct'],
        ['Max drawdown', s.maxDrawdownPct, 'pct'], ['Shares on the last entry', st.shares ?? null, 'shares']], { header: ['Test', 'Value'] })
    }
    return { buy: took, res: null }
  },
})
"""
FULL = "bar.trade.enter('long', { stop: lo })"
SIZED = "bar.trade.enter('long', { stop: lo, size: Math.min(100, 100 * sh * bar.close / (i.acct * bar.trade.equity / 100)) })"
UNSIZED = HELPER.replace("ENTRY", FULL)
APPLIED = HELPER.replace("ENTRY", SIZED)

#: the same shape with the share count worked out by hand and the trade book under another name
HAND = """indicator({
  name: 'Two closes up',
  pane: 'price',
  inputs: { capital: { type: 'float', default: 25000, label: 'Capital' }, risk: { type: 'float', default: 1, label: 'Risk %' },
            atrLen: { type: 'int', default: 14, label: 'ATR length' } },
  outputs: { res: { type: 'value', label: 'Results' } },
  compute(bar) {
    const I = bar.input, T = bar.trade, a = bar.ta.atr(I.atrLen)
    const dist = a === null ? null : 2 * a
    if (dist !== null && dist > 0) bar.state.qty = Math.floor(I.risk / 100 * I.capital / dist)
    if (!T.open && dist !== null && bar.close > bar.past('close', 1)) T.enter('long', { price: bar.close, stop: bar.close - dist })
    if (bar.isLast) {
      const { trades, totalPct } = T.stats()
      bar.rows('res', null, [['Trades', trades, 'shares'], ['Total return', totalPct, 'signedPct'], ['Shares', bar.state.qty ?? null, 'shares']])
    }
    return { res: null }
  },
})
"""

LINE = ("Not included in the results: the share size worked out from the risk per trade, so the total return and the "
        "drawdown are figured as if the whole account went into every trade.")


# ═══ the read ═════════════════════════════════════════════════════════════════════════════════════════════════════
def test_THE_CASE_a_risk_size_no_trade_is_entered_with_and_results_it_changes():
    assert dts.unapplied(UNSIZED) == ["the total return", "the drawdown"]
    assert dts.said_line(UNSIZED) == LINE


def test_THE_CASE_by_hand_with_the_trade_book_under_another_name_and_destructured_stats():
    assert dts.unapplied(HAND) == ["the total return"]
    assert dts.said_line(HAND) == ("Not included in the results: the share size worked out from the risk per trade, so "
                                   "the total return is figured as if the whole account went into every trade.")


def test_CONTROL_the_size_passed_to_the_trade_says_nothing():
    assert dts.unapplied(APPLIED) == [] and dts.findings(APPLIED) == [] and dts.said_line(APPLIED) is None
    assert dts.unapplied(HAND.replace("stop: bar.close - dist }", "stop: bar.close - dist, size: pctOfAcct }")) == []
    assert dts.unapplied(HAND.replace("stop: bar.close - dist }", "stop: bar.close - dist, size }")) == []


def test_CONTROL_no_sizing_says_nothing():
    plain = UNSIZED.replace("const sh = bar.size({ account: i.acct, riskPct: i.riskPct, stop: lo })", "const sh = 1")
    assert dts.unapplied(plain) == []
    # a risk word and a division with no account in it (a reward-to-risk target) is no size
    rr = HAND.replace("bar.state.qty = Math.floor(I.risk / 100 * I.capital / dist)", "bar.state.qty = (bar.high - bar.low) / I.risk")
    assert dts.unapplied(rr) == []
    # the words only in a label or a comment are no code
    assert dts.unapplied(plain.replace("header: ['Test', 'Value']", "header: ['risk = account / 2', 'Value']")) == []
    assert dts.unapplied(plain.replace("const i = bar.input", "const i = bar.input // risk = account / 2")) == []


def test_CONTROL_no_results_the_size_changes_says_nothing():
    only_counts = UNSIZED.replace("['Total return', s.totalPct, 'signedPct'],", "").replace(
        "['Max drawdown', s.maxDrawdownPct, 'pct'], ", "")
    assert dts.unapplied(only_counts) == []                           # trades and win rate do not depend on the size
    no_book = UNSIZED.replace(FULL, "true").replace("bar.trade.exit()", "null")
    assert dts.unapplied(no_book) == []


def test_CONTROL_what_cannot_be_read_plainly_says_nothing():
    assert dts.unapplied(UNSIZED.replace(FULL, "bar.trade.enter('long', st.opts)")) == []
    assert dts.unapplied(UNSIZED.replace(FULL, "bar.trade.enter('long', { stop: lo, size: 50 })")) == []
    assert dts.unapplied(UNSIZED.replace(FULL, "bar.trade.enter('long', { stop: lo, size: 100 })")) == [
        "the total return", "the drawdown"]                           # 100 is the whole account, said as such
    assert dts.unapplied(None) == [] and dts.unapplied("") == []


def test_THE_SWITCH_off_says_and_finds_nothing(monkeypatch):
    monkeypatch.setenv(dts.ENV, "off")
    assert dts.unapplied(UNSIZED) == [] and dts.findings(UNSIZED) == [] and dts.with_said("Done.", UNSIZED) == "Done."
    assert dts.contract_lines(("trade.enter",), "backtest it with 1% risk per trade in shares") == []


# ═══ the finding, the sentence, the writer's line ═════════════════════════════════════════════════════════════════
def test_THE_FINDING_names_the_results_and_tells_the_repair_how():
    [f] = dts.findings(UNSIZED)
    assert f.code == dts.CODE and "the total return and the drawdown" in f.sentence
    assert "size: Math.min(100, 100 * shares * fill / (account * bar.trade.equity / 100))" in f.detail


def test_THE_SENTENCE_is_added_once_and_never_beside_a_reply_that_says_it():
    trace: dict = {}
    out = dts.with_said("It buys a pullback.", UNSIZED, trace)
    assert out == f"It buys a pullback. {LINE}" and trace == {"sizing_said": True}
    assert dts.with_said(out, UNSIZED) == out
    told = "The shares come from your 0.5% risk and are only shown, not used in the results."
    assert dts.with_said(told, UNSIZED) == told
    assert dts.with_said("Results are for a full position on every trade.", UNSIZED) == (
        "Results are for a full position on every trade.")
    assert dts.with_said("It buys a pullback.", APPLIED) == "It buys a pullback."


def test_THE_SENTENCE_is_plain_member_words():
    assert "—" not in LINE and "`" not in LINE and "bar." not in LINE and "stats" not in LINE


def test_THE_SENTENCE_is_a_door_line_the_reply_rails_never_judge():
    from api.services import reply_claims
    assert reply_claims.DOOR_LINE.search(LINE)


def test_THE_WRITERS_LINE_only_for_a_backtest_sized_by_risk():
    ask_ = "backtest a pullback buy, 1% risk per trade on a 50k account, show the shares and the total return"
    [line] = dts.contract_lines(("trade.enter", "fmt"), ask_)
    assert "Math.min(100, 100 * shares * fill / (account * bar.trade.equity / 100))" in line
    assert dts.contract_lines(("fmt",), ask_) == []                                       # no trade tools handed over
    assert dts.contract_lines(("trade.enter",), "backtest a pullback buy and show the win rate") == []
    assert dts.contract_lines(("trade.enter",), "a position size calculator for 1% risk") == []
    assert dts.contract_lines(("trade.enter",), "backtest it and show the position size") == []   # no risk named


def test_THE_WRITERS_LINE_rides_in_the_trade_tools_block():
    from api.services import script_js_conversation as sjc
    sized = sjc.gated_tools_text("backtest this strategy with 1% risk per trade in shares from my account")[0]
    plain = sjc.gated_tools_text("backtest this strategy and show the win rate")[0]
    assert dts.CONTRACT_LINE in sized and dts.CONTRACT_LINE not in plain


# ═══ the engine's own reading of the size ═════════════════════════════════════════════════════════════════════════
def _bars(n: int = 400, seed: int = 7):
    rnd, out, p = random.Random(seed), [], 100.0
    for k in range(n):
        o = p
        c = o * (1 + rnd.gauss(0.0008, 0.02))
        out.append({"t": 1600000000 + 86400 * k, "o": o, "h": max(o, c) * (1 + abs(rnd.gauss(0, 0.006))),
                    "l": min(o, c) * (1 - abs(rnd.gauss(0, 0.006))), "c": c, "v": 1e6})
        p = c
    return out


DOLLARS = HELPER.replace("res: { type: 'value', label: 'Results' },", "tot: { type: 'value', label: 'Total' }, dol: { type: 'value', label: 'Dollars' },") \
    .replace("if (sh > 0) { took = ENTRY; if (took) st.shares = sh }",
             "if (sh > 0) { took = ENTRY; if (took) { st.by = st.by || {}; st.by[bar.index] = sh } }") \
    .replace("return { buy: took, res: null }",
             "let d = 0\n    for (const t of bar.trade.trades(500)) d += st.by[t.bar] * (t.exit - t.entry)\n"
             "    return { buy: took, tot: bar.trade.stats().totalPct, dol: 100 * d / i.acct }")


@needs_js
def test_THE_ENGINE_the_pattern_makes_the_total_return_the_share_sized_dollar_result():
    bars = _bars()
    last = lambda col: [v for v in col if v is not None][-1]           # noqa: E731
    sized = ssl.run(DOLLARS.replace("ENTRY", SIZED), bars)["columns"]
    full = ssl.run(DOLLARS.replace("ENTRY", FULL), bars)["columns"]
    assert last(sized["tot"]) == pytest.approx(last(sized["dol"]), abs=1e-6)          # the results ARE the shares'
    assert last(full["tot"]) != pytest.approx(last(full["dol"]), abs=1.0)              # what the sentence says


# ═══ the turn ═════════════════════════════════════════════════════════════════════════════════════════════════════
ASK = "backtest a pullback buy with a stop at the 5 day low, 0.5% risk per trade on a 50k account in shares, show total return and drawdown"


@needs_js
def test_THE_TURN_an_unsized_build_gets_one_repair_and_the_sized_one_ships(conv, clean_env, model, lane):
    client = model([writes_js(UNSIZED, reply="It buys a pullback with a stop at the 5-bar low."),
                    writes_js(APPLIED, reply="It buys a pullback; the results follow the share size.")])
    r = ask(conv, ASK, accepts=ACCEPTS_JS)
    assert len(client.calls) == 2 and r["ok"] is True
    assert r["script"]["source"] == APPLIED and dts.SAID_LEAD not in r["reply"]
    assert "THE RESULTS LEAVE OUT THE SHARE SIZE" in str(client.calls[1])


@needs_js
def test_THE_TURN_a_repair_that_still_leaves_it_out_ships_with_the_sentence(conv, clean_env, model, lane):
    client = model([writes_js(UNSIZED, reply="It buys a pullback with a stop at the 5-bar low."),
                    writes_js(UNSIZED, reply="It buys a pullback with a stop at the 5-bar low.")])
    r = ask(conv, ASK, accepts=ACCEPTS_JS)
    assert r["ok"] is True and LINE in r["reply"]


@needs_js
def test_CONTROL_THE_TURN_a_sized_build_has_no_second_call_and_no_sentence(conv, clean_env, model, lane):
    client = model([writes_js(APPLIED, reply="It buys a pullback; the results follow the share size.")])
    r = ask(conv, ASK, accepts=ACCEPTS_JS)
    assert len(client.calls) == 1 and dts.SAID_LEAD not in r["reply"]


@needs_js
def test_CONTROL_THE_TURN_with_the_switch_off_the_build_ships_as_written(conv, clean_env, model, lane, monkeypatch):
    monkeypatch.setenv(dts.ENV, "off")
    client = model([writes_js(UNSIZED, reply="It buys a pullback with a stop at the 5-bar low.")])
    r = ask(conv, ASK, accepts=ACCEPTS_JS)
    assert len(client.calls) == 1 and r["script"]["source"] == UNSIZED and dts.SAID_LEAD not in r["reply"]


def test_the_routes_are_closed_js_step_names():
    from api.services import definition_conversation as dconv
    assert {"sizing_repaired", "sizing_said"} <= set(dconv.JS_STEP_FLAGS)
    assert dconv.JS_STEP_FLAGS[-1] == "title_kept"
    assert dconv.routes_of({"js": {"sizing_said": True}}) == "js:sizing_said"
