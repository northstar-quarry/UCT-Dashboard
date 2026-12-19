"""⭐⭐ (2026-12-19, dev asks K002, K003, K005, K007, K031, J012) a backtest's reply says how it fills and what its
numbers count (`api/services/reply_backtest.py`). The sources are the saved builds, trimmed to the calls they make with
the trade simulation; the replies are the model's own words on those turns (UCT's lines taken off)."""
import pytest

from api.services import reply_backtest as rb
from api.services import reply_claims as rc
from api.services import reply_voice
from api.services import reply_voice_truth as rvt

EXIT_AT_CLOSE = "an exit by its rule fills at the close of the bar it is made on, not the next bar's open"
EQUITY = "the equity includes a trade still open, while the trade stats, total return included, count closed trades only"
ONE = "one trade is open at a time, so an entry signal during a trade is not taken"
TRAIL_HIGH = "the trailing stop follows the highest high of the bars after entry"

_TABLE = ("const s = {t}.stats(); if (bar.isLast) bar.rows('results', null, [['Trades', s.trades, 'shares'], "
          "['Total return', s.totalPct, 'signedPct']]); return {{ eq: s.equity }} }} }})")
K002_JS = ("indicator({ name: 'RSI 2 pullback strategy test', compute(bar) { const st = bar.state, t = bar.trade\n"
           "let entered = false, exited = false\n"
           "if (st.pend && !t.open) entered = t.enter('long', { price: bar.open })\n"
           "if (t.open && r > bar.input.sellAbove) exited = t.exit()\n" + _TABLE.format(t="t"))
K002 = ("A buy is signalled when RSI 2 closes under 10 with the close above the average, outside a trade. It fills at "
        "the next bar's open. The exit is signalled when RSI 2 closes over 70. No new entry is taken on an exit bar. "
        "There is no stop, and no commissions or slippage. Want a stop loss added to each trade?")
K003_JS = ("indicator({ name: 'Breakout backtest', compute(bar) { const last = bar.trade.last\n"
           "if (bar.past('sig', 1) && pa !== null && !bar.trade.open && !last) {\n"
           "e = bar.trade.enter('long', { price: bar.open, stop: bar.open - r, target: bar.open + i.rr * r }) }\n"
           + _TABLE.format(t="bar.trade"))
K003 = ("A close above the prior 20-day high is the breakout signal. A blue arrow under the next bar marks the entry at "
        "its open, and an x above a bar marks each exit. The purple equity line sits in its own pane. No new trade "
        "starts on a bar where one exits. The simulation has no commissions or slippage.")
K005_JS = ("indicator({ name: 'Short under the 50-day', compute(bar) { const st = bar.state\n"
           "if (st.pend && !bar.trade.open) sold = bar.trade.enter('short', { price: bar.open })\n"
           "if (bar.trade.open && m !== null && bar.close > m) { bar.trade.exit(); covered = true }\n"
           + _TABLE.format(t="bar.trade"))
K005 = ("An orange down arrow marks each short, entered at the next bar's open after a close under the average that "
        "follows at least 20 closes in a row above it. A cyan up arrow marks each cover, on the first bar that closes "
        "back above the average. A blue equity line sits in its own pane. There is no stop, and no commissions.")
K007_JS = ("indicator({ name: 'Breakout ATR trail backtest', compute(bar) { const I = bar.input, st = bar.state, T = bar.trade\n"
           "ent = T.enter('long', { price: bar.open, stop: st.stop })\n"
           "if (T.open) { st.hc = Math.max(st.hc, bar.close); T.move({ stop: st.stop }) }\n" + _TABLE.format(t="T"))
K007 = ("A long enters at the next day's open after a close above the prior 55-day high. Its stop starts 3 ATR below "
        "that open, then trails 3 ATR below the highest close since entry and never loosens (orange step line while a "
        "trade is open). Equity is in its own pane. No commissions or slippage.")
K031_JS = ("indicator({name:'FVG reclaim backtest',compute(bar){const s=bar.state;if(s.pend){const p=s.pend;"
           "if(bar.open>p.stop)bar.trade.enter('long',{price:bar.open,stop:p.stop,target:bar.open+bar.input.rr*(bar.open-p.stop)})}"
           "const st=bar.trade.stats();if(bar.isLast)bar.table('bt',null,[['Trades',String(st.trades)],"
           "['Total return',n(st.totalPct,2,'%')]]);return{eq:st.equity}}})")
K031 = ("Cyan triangles under the candles mark each signal: the first close back above a still-open bullish fair value "
        "gap after the prior close sat at or below the gap's top. The test buys the next bar's open with the stop at "
        "the gap's bottom and a 2R target. A purple equity line runs in its own pane. It includes no costs.")
J012_JS = ("indicator({name:'5% trail backtest',compute(bar){const i=bar.input,t=bar.trade;const last=t.last;"
           "if(bar.state.p&&!t.open&&!last)ent=t.enter('long',{price:bar.open,trailPct:i.trail});"
           "const s=t.stats();let eq=s?s.equity:null;if(bar.isLast)bar.rows('results',null,[['Total return',s.totalPct,'signedPct']]);"
           "return{eq:eq}}})")
J012 = ("This backtests one long trade at a time. When a day closes above the 50-day simple average on volume at least "
        "2 times its 50-day average, it buys at the next day's open. It exits on a 5% trailing stop, marked with an X "
        "above the bar. The test has no commissions or slippage.")
NO_TRADES_JS = ("indicator({ name: 'RSI', outputs: { rsi: { type: 'line' } }, compute(bar) { "
                "return { rsi: bar.ta.rsi('close', 14) } } })")

REAL = [
    ("K002", K002, K002_JS, f"How it fills: {EXIT_AT_CLOSE}. How it counts: {EQUITY}."),
    ("K003", K003, K003_JS, f"How it counts: {EQUITY}, and {ONE}."),
    ("K005", K005, K005_JS, f"How it fills: {EXIT_AT_CLOSE}. How it counts: {EQUITY}, and {ONE}."),
    ("K007", K007, K007_JS, f"How it counts: {EQUITY}."),            # its hand-made trail is the script's, and is said
    ("K031", K031, K031_JS, f"How it counts: {EQUITY}, and {ONE}."),
    ("J012", J012, J012_JS, f"How it fills: {TRAIL_HIGH}. How it counts: {EQUITY}."),
]


@pytest.mark.parametrize("ask,reply,source,line", REAL, ids=[r[0] for r in REAL])
def test_each_real_ask_gets_the_facts_its_reply_left_out(ask, reply, source, line):
    assert rb.backtest_line(reply, source) == line
    # said once: the reply with UCT's line has nothing left to add
    assert rb.backtest_line(f"{reply} {line}", source) == ""
    # every sentence of it is UCT's own to the truth pass, and at most two
    said = reply_voice.sentences(line)
    assert 1 <= len(said) <= 2 and all(rc.DOOR_LINE.search(s.strip()) for s in said)
    assert "—" not in line and "bar." not in line and "`" not in line


def test_what_is_read_off_the_script():
    assert rb.read(K002_JS) == {"entry": "open", "exit": "close", "trail": None, "equity": True, "total": True,
                                "one": True, "short_only": False}
    assert rb.read(K005_JS)["short_only"] is True and rb.read(J012_JS)["trail"] == "long"
    # an alias of the simulation is followed; a hand-made trail (move) is not the engine's
    assert rb.read(K007_JS)["trail"] is None and rb.read(K007_JS)["entry"] == "open"
    assert rb.backtest_facts(K002_JS) == [
        "An entry fills at the open of the bar it is made on.", "An exit by its rule fills at the close of the bar it is made on, not the next bar's open.",
        "The equity includes a trade still open, while the trade stats, total return included, count closed trades only.",
        "One trade is open at a time, so an entry signal during a trade is not taken."]


def test_a_fact_that_cannot_be_read_is_left_out():
    # options held in a name, a price that is not the bar's open, two calls that fill differently: no fill is claimed
    for source in ("compute(bar){ bar.trade.enter('long', opts) }",
                   "compute(bar){ bar.trade.enter('long', { price: level }) }",
                   "compute(bar){ bar.trade.enter('long'); bar.trade.enter('long', { price: bar.open }) }"):
        assert rb.read(source)["entry"] is None, source
        assert not any("entry fills" in f for f in rb.backtest_facts(source)), source
    # a script that adds to its trade is not told it holds one entry at a time
    assert rb.read("compute(bar){ bar.trade.enter('long'); bar.trade.add({ pct: 50 }) }")["one"] is False
    # a trailing stop on a side that is not written out
    assert rb.read("compute(bar){ bar.trade.enter(side, { trailPct: 5 }) }")["trail"] is None
    both = "compute(bar){ bar.trade.enter('long', { trail: 2 }); bar.trade.enter('short', { trail: 2 }) }"
    assert rb.read(both)["trail"] == "both"
    assert rb.read("compute(bar){ bar.trade.enter('short', { trailPct: 5 }) }")["trail"] == "short"


def test_a_script_with_no_trade_simulation_gets_no_line():
    assert rb.backtest_facts(NO_TRADES_JS) == [] and rb.backtest_line(K002, NO_TRADES_JS) == ""
    # the simulation read, never entered: nothing to say
    assert rb.backtest_line(K002, "compute(bar){ return { o: bar.trade.open ? 1 : 0 } }") == ""
    for bad in (None, 7, "", {}):
        assert rb.backtest_facts(bad) == [] and rb.backtest_line("A reply.", bad) == "" and rb.read(bad) is None
    assert rb.backtest_line(None, K002_JS) == "" and rb.backtest_line("  ", K002_JS) == ""


def test_a_fact_the_reply_states_is_not_said_again():
    close_js = "compute(bar){ if (x) bar.trade.enter('long'); if (y) bar.trade.exit() }"
    assert rb.backtest_line("It buys on a cross up and sells on a cross down.", close_js) == (
        f"How it fills: entries and exits fill at the close of the bar they are made on. How it counts: {ONE}.")
    stated = "Entries and exits fill at the signal bar's close. It holds one position at a time."
    assert rb.backtest_line(stated, close_js) == ""
    # the entry said, the exit not: only the exit is added
    half = "It buys at the signal bar's close, one trade at a time, and gets out on a cross down."
    assert rb.backtest_line(half, close_js) == f"How it fills: {EXIT_AT_CLOSE}."
    # a price that is NOT this script's does not count as said
    wrong = "It buys at the next bar's open and exits at the next bar's open. One trade at a time."
    assert rb.backtest_line(wrong, close_js).startswith("How it fills: entries and exits fill at the close")
    # "closes above the average" is a rule, not a fill
    rule = "It enters when price closes above the average with the close above the 200-day. One trade at a time."
    assert rb.said_already(rule, close_js)["entry"] is False
    # the equity and the open trade already explained (K-set wording a careful reply uses)
    knows = K003 + " The equity line marks the open trade to the latest close, so it can differ from total return."
    assert rb.backtest_line(knows, K003_JS) == f"How it counts: {ONE}."
    assert rb.backtest_line(J012 + " The stop trails the highest high since entry.", J012_JS) == f"How it counts: {EQUITY}."


def test_the_switch_turns_it_off(monkeypatch):
    for off in ("0", "false", "OFF", "no"):
        monkeypatch.setenv("DOOR_BACKTEST_LINE", off)
        assert rb.backtest_line(K002, K002_JS) == "" and rb.backtest_facts(K002_JS)
    monkeypatch.setenv("DOOR_BACKTEST_LINE", "1")
    assert rb.backtest_line(K002, K002_JS)
    monkeypatch.delenv("DOOR_BACKTEST_LINE")
    assert rb.backtest_line(K002, K002_JS)


def test_the_truth_pass_knows_both_leads_as_ucts_own():
    assert rc.DOOR_LINE.search(f"{rb.FILLS_LEAD} {EXIT_AT_CLOSE}.") and rc.DOOR_LINE.search(f"{rb.COUNTS_LEAD} {ONE}.")
    assert not rc.DOOR_LINE.search("It fills at the next bar's open.")
    # never judged as the model's claim about what is drawn
    line = rb.backtest_line(K005, K005_JS)
    assert rc.drawn_claims(line, frozenset()) == [] and rc.span_claims(line, "js", K005_JS) == []


def _truthful(reply, source, turn="js", trace=None):
    key = "pine" if turn == "script" else "source"
    return rvt.truthful({"ok": True, "turn": turn, "reply": reply, "script": {key: source}}, "x", trace=trace)["reply"]


def test_truthful_appends_it_once_and_is_idempotent(monkeypatch):
    trace = {}
    out = _truthful(K002, K002_JS, trace=trace)
    line = f"How it fills: {EXIT_AT_CLOSE}. How it counts: {EQUITY}."
    assert out.count(line) == 1 and out.count("How it fills:") == 1 and out.count("How it counts:") == 1
    assert trace["reply_truth"]["backtest_line"] is True
    # the model's own sentences are all still there
    for sentence in reply_voice.sentences(K002):
        assert sentence.strip() in out, sentence
    again = {}
    assert _truthful(out, K002_JS, trace=again) == out
    assert "backtest_line" not in (again.get("reply_truth") or {})
    # JavaScript only, and only a script that trades
    assert "How it" not in _truthful(K002, K002_JS, turn="script")
    assert "How it" not in _truthful(K002, NO_TRADES_JS)
    monkeypatch.setenv("DOOR_BACKTEST_LINE", "0")
    assert "How it" not in _truthful(K002, K002_JS)
