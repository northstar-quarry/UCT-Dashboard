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
    assert "size: 100 * shares * fill / (account * bar.trade.equity / 100) })" in f.detail
    assert "Math.min" not in f.detail and "cannot buy" not in f.detail         # (2026-12-25) no cap at one full position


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
    assert "size: 100 * shares * fill / (account * bar.trade.equity / 100) })" in line
    assert "Math.min" not in line and "above 100" not in line                  # (2026-12-25) no cap at one full position
    assert "half of this trade is bar.trade.exit({ pct: bar.state.size / 2 })" in line
    assert "a plain bar.trade.exit() closes all of it, whatever its size" in line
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


# ═══ a scale-out on a sized trade (2026-12-25, the rig drive's X036) ═══════════════════════════════════════════════
#: a sized pullback buy that sells part at a target and holds the rest; PCT is where each case puts the part exit's pct
SCALE = """indicator({
  name: 'Pullback buy, sized, scale out',
  pane: 'price',
  inputs: {
    acct: { type: 'float', default: 50000, min: 100, label: 'Account size' },
    riskPct: { type: 'float', default: 0.5, min: 0.1, max: 10, label: 'Risk per trade %' },
    look: { type: 'int', default: 5, min: 2, max: 50, label: 'Stop lookback' },
    part: { type: 'float', default: 50, min: 1, max: 100, label: 'Part sold at the target %' },
  },
  outputs: { buy: { type: 'marker', label: 'Buy', position: 'below', shape: 'arrowUp', color: '#38bdf8' } },
  compute(bar) {
    const i = bar.input, st = bar.state
    const lo = bar.ta.lowest('low', i.look)
    let took = false
    if (!bar.trade.open && lo !== null && lo < bar.close && bar.close > bar.past('close', 1)) {
      const sh = bar.size({ account: i.acct, riskPct: i.riskPct, stop: lo })
      const size = Math.min(100, 100 * sh * bar.close / (i.acct * bar.trade.equity / 100))
      if (sh > 0) { took = ENTRY; if (took) { st.size = size; st.target = 2 * bar.close - lo; st.half = false } }
    }
    const o = bar.trade.open
    if (o && !st.half && bar.high >= st.target) { bar.trade.exit({ pct: PCT }); st.half = true; if (bar.trade.open) bar.trade.move({ stop: o.entry }) }
    if (bar.trade.open && bar.index - bar.trade.open.bar >= 20) bar.trade.exit()
    return { buy: took }
  },
})
"""
SIZED_ENTRY = "bar.trade.enter('long', { stop: lo, size })"


def _scale(pct, entry=SIZED_ENTRY):
    return SCALE.replace("ENTRY", entry).replace("PCT", pct)


def test_THE_SCALE_OUT_a_literal_half_of_a_sized_trade_sells_all_of_it():
    src = _scale("50")
    assert dts.scale_out_unsized(src) is True
    [f] = dts.findings(src)
    assert f.code == dts.SCALE_CODE and "THE SCALE-OUT SELLS THE WHOLE SIZED POSITION" in f.detail
    assert "bar.trade.exit({ pct: bar.state.size / 2 })" in f.detail


@pytest.mark.parametrize("pct", ["50", "33.3", "i.part", "bar.input.part", "0.5 * 100 / 2 + half"])
def test_THE_SCALE_OUT_any_pct_not_worked_out_from_the_size(pct):
    src = _scale(pct).replace("const i = bar.input, st = bar.state", "const i = bar.input, st = bar.state, half = 1")
    assert dts.scale_out_unsized(src) is True, pct


@pytest.mark.parametrize("pct", ["st.size / 2", "size / 2", "st.size * i.part / 100", "o.size * 50", "o.left * 50",
                                 "bar.trade.open.size * 50"])
def test_CONTROL_a_pct_worked_out_from_the_size_says_nothing(pct):
    assert dts.scale_out_unsized(_scale(pct)) is False, pct
    assert dts.findings(_scale(pct)) == []


@pytest.mark.parametrize("pct,kept", [("h", "const h = st.size / 2"), ("p", "const h = st.size / 2, p = h"),
                                      ("Math.max(1, h)", "const h = st.size * 0.5"),
                                      ("Math.min(h, 50)", "const h = st.size / 2")])
def test_CONTROL_a_pct_worked_out_from_the_kept_size_hop_after_hop_says_nothing(pct, kept):
    """The part read off a name that was worked out from the kept size, however many steps away, or inside a call."""
    src = _scale(pct).replace("const o = bar.trade.open\n", f"const o = bar.trade.open\n    {kept}\n")
    assert kept in src and dts.scale_out_unsized(src) is False, pct


def test_CONTROL_the_part_worked_out_above_the_entry_that_keeps_the_size_says_nothing():
    """The scale-out's half written near the top of compute, the size kept further down (where the entry is taken)."""
    src = (_scale("h", "bar.trade.enter('long', { stop: lo, size: q })")
           .replace("const size = Math.min", "const q = Math.min").replace("st.size = size", "st.sz = q")
           .replace("const i = bar.input, st = bar.state\n", "const i = bar.input, st = bar.state\n    const h = st.sz / 2\n"))
    assert "const h = st.sz / 2" in src and "st.sz = q" in src and dts.scale_out_unsized(src) is False
    assert dts.scale_out_unsized(src.replace("pct: h", "pct: 50")) is True


def test_THE_SCALE_OUT_a_setting_inside_a_call_is_still_not_the_size():
    assert dts.scale_out_unsized(_scale("Math.max(1, i.part)")) is True


def test_CONTROL_an_inline_size_with_a_pct_it_cannot_read_says_nothing_but_a_number_or_a_setting_does():
    inline = "bar.trade.enter('long', { stop: lo, size: Math.min(100, 100 * sh * bar.close / (i.acct * bar.trade.equity / 100)) })"
    assert dts.scale_out_unsized(_scale("50", inline)) is True
    assert dts.scale_out_unsized(_scale("i.part", inline)) is True
    assert dts.scale_out_unsized(_scale("st.half ? 10 : 20", inline)) is False


def test_CONTROL_no_partial_exit_an_unsized_or_fixed_entry_or_a_full_exit_says_nothing():
    assert dts.scale_out_unsized(_scale("100")) is False                                   # all of it, on purpose
    no_part = _scale("50").replace("bar.trade.exit({ pct: 50 }); ", "")
    assert dts.scale_out_unsized(no_part) is False
    assert dts.scale_out_unsized(_scale("50", "bar.trade.enter('long', { stop: lo })")) is False   # unsized
    assert dts.scale_out_unsized(_scale("25", "bar.trade.enter('long', { stop: lo, size: 50 })")) is False
    plain = _scale("50").replace("const sh = bar.size({ account: i.acct, riskPct: i.riskPct, stop: lo })", "const sh = 1")
    assert dts.scale_out_unsized(plain) is False                                           # no risk sizing
    assert dts.scale_out_unsized(_scale("50").replace("bar.trade.exit({ pct: 50 })", "bar.trade.exit(st.opts)")) is False
    assert dts.scale_out_unsized(None) is False and dts.scale_out_unsized("") is False


def test_THE_SWITCH_off_finds_and_says_nothing_of_the_scale_out(monkeypatch):
    monkeypatch.setenv(dts.ENV, "off")
    assert dts.scale_out_unsized(_scale("50")) is False and dts.findings(_scale("50")) == []
    assert dts.with_said("The rest trails.", _scale("50")) == "The rest trails."


def test_THE_SCALE_OUT_SENTENCE_once_plain_and_a_door_line():
    from api.services import reply_claims
    trace: dict = {}
    out = dts.with_said("It sells half at 2R and trails the rest.", _scale("50"), trace)
    assert out == f"It sells half at 2R and trails the rest. {dts.SCALE_SAID}" and trace == {"sizing_said": True}
    assert dts.with_said(out, _scale("50")) == out
    told = "Its scale-out sells the whole position at the target."
    assert dts.with_said(told, _scale("50")) == told
    assert dts.with_said("It sells half.", _scale("st.size / 2")) == "It sells half."
    assert reply_claims.DOOR_LINE.search(dts.SCALE_SAID)
    assert "—" not in dts.SCALE_SAID and "`" not in dts.SCALE_SAID and "bar." not in dts.SCALE_SAID


def test_THE_WRITERS_LINE_teaches_the_part_as_a_share_of_the_size():
    assert "bar.trade.exit({ pct: bar.state.size / 2 })" in dts.CONTRACT_LINE and "pct: 50 is half a FULL position" in dts.CONTRACT_LINE


PROBE = """indicator({ name: 'probe', pane: 'own', inputs: {}, outputs: { held: { type: 'line', label: 'Held' },
    n: { type: 'line', label: 'Closed' }, exitBar: { type: 'line', label: 'Exit bar' } },
  compute(bar) {
    const st = bar.state
    if (bar.index === 10 && bar.trade.enter('long', { size: 40 })) st.size = 40
    if (bar.index === 20) bar.trade.exit({ pct: PCT })
    if (bar.index === 40) bar.trade.exit()
    const o = bar.trade.open, t = bar.trade.trades(5)
    return { held: o ? o.left * 100 : 0, n: t.length, exitBar: t.length ? t[0].exitBar : -1 }
  } })"""


@needs_js
@pytest.mark.parametrize("pct,held,exit_bar", [("st.size / 2", 20, 40), ("50", 0, 20)])
def test_THE_ENGINE_a_part_exit_is_a_percent_of_a_full_position(pct, held, exit_bar):
    """Entered at 40: pct 20 (its half) leaves 20 held, closed by the later plain exit; pct 50 closes all of it at once."""
    bars = _bars(60)
    cols = ssl.run(PROBE.replace("PCT", pct), bars)["columns"]
    assert cols["held"][21] == pytest.approx(held) and cols["held"][41] == 0
    assert cols["n"][-1] == 1 and cols["exitBar"][-1] == exit_bar


@needs_js
@pytest.mark.parametrize("pct,held,exit_bar", [("st.size / 2", 125, 40), ("50", 200, 40), ("null", 0, 20)])
def test_THE_ENGINE_a_size_above_one_full_position_exits_whole_with_a_plain_exit(pct, held, exit_bar):
    """(2026-12-25, engine #6411) Entered at 250: its half is pct 125; pct 50 is a fifth; a plain exit() leaves nothing
    held, so the writer's size is never capped at 100."""
    src = PROBE.replace("size: 40 })) st.size = 40", "size: 250 })) st.size = 250")
    src = src.replace("bar.trade.exit({ pct: PCT })", "bar.trade.exit()" if pct == "null" else f"bar.trade.exit({{ pct: {pct} }})")
    cols = ssl.run(src, _bars(60))["columns"]
    assert cols["held"][15] == pytest.approx(250)
    assert cols["held"][21] == pytest.approx(held) and cols["held"][41] == 0
    assert cols["n"][-1] == 1 and cols["exitBar"][-1] == exit_bar


@needs_js
def test_THE_TURN_a_sized_scale_out_that_sells_all_gets_the_repair(conv, clean_env, model, lane):
    client = model([writes_js(_scale("50"), reply="It sells half at the target and moves the stop on the rest."),
                    writes_js(_scale("st.size / 2"), reply="It sells half at the target and moves the stop on the rest.")])
    r = ask(conv, ASK, accepts=ACCEPTS_JS)
    assert len(client.calls) == 2 and r["ok"] is True and dts.SCALE_SAID not in r["reply"]
    assert "THE SCALE-OUT SELLS THE WHOLE SIZED POSITION" in str(client.calls[1])


@needs_js
def test_THE_TURN_a_repair_that_still_sells_all_ships_with_the_sentence(conv, clean_env, model, lane):
    client = model([writes_js(_scale("50"), reply="It sells half at the target and moves the stop on the rest."),
                    writes_js(_scale("50"), reply="It sells half at the target and moves the stop on the rest.")])
    r = ask(conv, ASK, accepts=ACCEPTS_JS)
    assert r["ok"] is True and dts.SCALE_SAID in r["reply"]


# ═══ a position larger than the account (2026-12-26, the rig drive of the uncapped size) ═══════════════════════════
def test_THE_WRITERS_LINE_says_a_size_past_the_account_and_caps_only_for_no_leverage():
    for text in (dts.CONTRACT_LINE, dts.REPAIR):
        assert "larger than the account (borrowed money)" in text and "naming the risk setting" in text
        assert "no leverage" in text and "hold it to 100" in text and "the risk is then smaller than asked" in text
        assert "Math.min" not in text                                   # never capped by default
    assert "the reply says so in one plain sentence" in dts.CONTRACT_LINE
    assert "Say in `reply` that the results follow that size, and that a tight stop" in dts.REPAIR


@pytest.mark.parametrize("book,fact", [
    ({"closed": [{"size": 0.4}, {"size": 2.5}], "open": None}, {dts.OVER_FACT: 250}),
    ({"closed": [{"size": 0.4}], "open": {"size": 1.8}}, {dts.OVER_FACT: 180}),
    ({"closed": [{"size": 1.0}, {"size": 0.3}], "open": None}, {}),         # the whole account at most: no fact
    ({"closed": [{"size": 1.004}], "open": None}, {}),                      # 100 once rounded
    ({"closed": [{"size": True}, {"pct": 3}], "open": None}, {}),           # no size it can read
    ({"closed": [], "open": None}, {}), (None, {}), ("x", {}),
])
def test_THE_FACT_is_the_largest_size_above_the_account(book, fact):
    assert dts.book_fact(book) == fact


OVER_FACTS = {dts.OVER_FACT: 250}
OVER_LINE = ("UCT's check: some trades on this chart take a position larger than the account (up to 250% of it, so the "
             "results assume borrowed money); a lower 'Risk per trade %' or a wider stop makes them smaller.")


def test_THE_OVER_SENTENCE_is_added_once_naming_the_members_risk_setting():
    trace: dict = {}
    out = dts.with_over_said("It buys a pullback.", OVER_FACTS, APPLIED, trace)
    assert out == f"It buys a pullback. {OVER_LINE}" and trace == {"size_over_said": True}
    assert dts.with_over_said(out, OVER_FACTS, APPLIED) == out
    no_label = APPLIED.replace("label: 'Risk per trade %'", "label: 'Reward to risk'")
    assert "a lower risk per trade or a wider stop" in dts.with_over_said("Done.", OVER_FACTS, no_label)


@pytest.mark.parametrize("reply", ["A tight stop can make a trade larger than your account.",
                                   "Positions above 100% use margin.", "Sizes past 100 borrow money.",
                                   "It is leveraged on tight stops.", "A position can exceed the account."])
def test_CONTROL_a_reply_that_says_it_gets_no_sentence(reply):
    assert dts.with_over_said(reply, OVER_FACTS, APPLIED) == reply


@pytest.mark.parametrize("facts", [{}, None, {dts.OVER_FACT: 100}, {dts.OVER_FACT: "250"}, {"drawn": 3}])
def test_CONTROL_no_trade_past_the_account_gets_no_sentence(facts):
    assert dts.with_over_said("It buys a pullback.", facts, APPLIED) == "It buys a pullback."


@pytest.mark.parametrize("env", [dts.OVER_ENV, dts.ENV])
def test_THE_SWITCH_off_no_fact_and_no_over_sentence(monkeypatch, env):
    monkeypatch.setenv(env, "off")
    assert dts.book_fact({"closed": [{"size": 2.5}], "open": None}) == {}
    assert dts.with_over_said("It buys a pullback.", OVER_FACTS, APPLIED) == "It buys a pullback."


def test_THE_OVER_SENTENCE_is_plain_and_a_door_line():
    from api.services import reply_claims
    assert reply_claims.DOOR_LINE.search(OVER_LINE)
    assert "—" not in OVER_LINE and "`" not in OVER_LINE and "bar." not in OVER_LINE


def test_the_over_route_is_a_closed_js_step_name_above_the_reply_colours():
    from api.services import definition_conversation as dconv
    flags = list(dconv.JS_STEP_FLAGS)
    assert flags.index("size_over_said") == flags.index("reply_colour_words") - 1
    assert dconv.routes_of({"js": {"size_over_said": True}}) == "js:size_over_said"


#: the uncapped size with a 2% risk and the helper's buying-power cap off (`bar.size` holds the count to what the account
#: buys unless ``cap: false``: measured, its largest size here is 99.8): a stop a few percent away buys more than the account
UNCAPPED = "bar.trade.enter('long', { stop: lo, size: 100 * sh * bar.close / (i.acct * bar.trade.equity / 100) })"
OVER = (HELPER.replace("ENTRY", UNCAPPED).replace("default: 0.5, min: 0.1", "default: 2, min: 0.1")
        .replace("riskPct: i.riskPct, stop: lo })", "riskPct: i.riskPct, stop: lo, cap: false })"))


def _days(n: int):
    import datetime as dt
    out, day = [], dt.date(2026, 12, 11)
    while len(out) < n:
        if day.weekday() < 5:
            out.append(int(day.strftime("%Y%m%d")))
        day -= dt.timedelta(days=1)
    return out[::-1]


@pytest.fixture
def store(monkeypatch):
    """The check's history: 400 daily bars of `_bars`, dated as the store dates them."""
    from api.services import door_self_verify as dsv
    rows = [{**b, "t": t} for b, t in zip(_bars(400), _days(400))]
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: list(rows[-cap:]))
    monkeypatch.setattr(dsv, "LONGER_RUN_MAX_S", 60.0)
    return rows


@needs_js
def test_THE_RUN_records_a_trade_larger_than_the_account_and_the_capped_one_none(store):
    from api.services import door_self_verify as dsv
    over = dts.book_fact(ssl.run(OVER, store)["trades"])[dts.OVER_FACT]
    assert over > 100
    v = dsv.verify_js(OVER, ASK, {"sym": "OLD", "tf": "D"})
    assert v.ran and v.facts.get(dts.OVER_FACT) == over
    # the check's first run alone (bars given: no longer run is made) records it too
    assert dsv.verify_js(OVER, ASK, {"sym": "OLD", "tf": "D"}, bars=list(store)).facts.get(dts.OVER_FACT) == over
    capped = OVER.replace(UNCAPPED, SIZED)
    assert dts.book_fact(ssl.run(capped, store)["trades"]) == {}
    assert dts.OVER_FACT not in dsv.verify_js(capped, ASK, {"sym": "OLD", "tf": "D"}).facts


@needs_js
def test_THE_TURN_a_silent_reply_on_a_size_past_the_account_gets_the_sentence(conv, clean_env, model, lane, monkeypatch):
    from api.services import door_self_verify as dsv
    monkeypatch.setattr(dsv, "verify_js", lambda *a, **k: dsv.Verdict(ran=True, facts={dts.OVER_FACT: 250}))
    model([writes_js(OVER, reply="It buys a pullback; the results follow the share size.")])
    r = ask(conv, ASK, accepts=ACCEPTS_JS)
    assert r["ok"] is True and OVER_LINE in r["reply"]


@needs_js
@pytest.mark.parametrize("reply,off", [("It buys a pullback; a tight stop can make a trade larger than your account.", False),
                                       ("It buys a pullback; the results follow the share size.", True)])
def test_CONTROL_THE_TURN_a_reply_that_says_it_or_the_switch_off(conv, clean_env, model, lane, monkeypatch, reply, off):
    from api.services import door_self_verify as dsv
    monkeypatch.setattr(dsv, "verify_js", lambda *a, **k: dsv.Verdict(ran=True, facts={dts.OVER_FACT: 250}))
    if off:
        monkeypatch.setenv(dts.OVER_ENV, "off")
    model([writes_js(OVER, reply=reply)])
    r = ask(conv, ASK, accepts=ACCEPTS_JS)
    assert r["ok"] is True and "UCT's check: some trades" not in r["reply"]
