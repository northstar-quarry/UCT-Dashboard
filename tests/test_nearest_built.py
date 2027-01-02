"""(2027-01-02, a sixth blind set of forty) What its misses had in common: a question answered off the newest 400 minute bars, a saying
about one symbol settled on another, a sector found and never named, the order book refused with no way on, and a higher
timeframe's average with no value for the period before."""
import datetime as dt

import pytest

from api.services import (data_catalogue as dc, definition_conversation as conv, door_build_rules as rules, door_run_reading as rr,
                          door_self_verify as dsv, recorded_reads, script_server_lane as ssl, universe_pit as up)

COUNT = """indicator({ outputs: { n: { type: 'value', label: 'Sessions' } }, compute(bar) {
  const s = bar.session, st = bar.state
  if (s && s.day !== st.day) { st.day = s.day; st.n = (st.n || 0) + 1 }
  if (bar.isLast) bar.table('t', null, [['Sessions counted', String(st.n)]])
  return { n: st.n } } })"""


def _five(days):
    day, out = dt.datetime(2026, 11, 2, 14, 30, tzinfo=dt.timezone.utc), []
    while days:
        if day.weekday() < 5:
            days -= 1
            for k in range(78):
                c = 100 + (len(out) % 40) / 10
                out.append({"t": int(day.timestamp()) + 300 * k, "o": c, "h": c + 0.2, "l": c - 0.2, "c": c, "v": 1000})
        day += dt.timedelta(days=1)
    return out


@pytest.fixture
def store(monkeypatch):
    bars = _five(20)
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, n=None: bars[-(n or len(bars)):])
    return bars


def test_a_count_asked_for_is_read_off_the_longer_history(store):
    said = rr.notes("how many sessions are loaded?", dsv.verify_js(COUNT, "how many sessions are loaded?", {"sym": "SPY", "tf": "5"}))
    assert "Sessions counted | 20" in said and rr.INTRADAY_NOTE in said


def test_CONTROL_a_daily_chart_is_told_nothing_of_minutes(store):
    got = dsv.verify_js(COUNT, "how many sessions?", {"sym": "SPY", "tf": "D"})
    assert rr.INTRADAY_NOTE not in rr.notes("how many sessions?", got)
    assert rr.wants("how many gaps filled?") and not rr.wants("make it red")


def test_the_switch_turns_the_longer_run_off_with_the_answer(monkeypatch):
    monkeypatch.setenv(rr.ENV, "off")
    assert not rr.wants("how many gaps filled?")


@pytest.mark.parametrize("rule, ask, other", [
    (rules.NAMED_SYMBOL_RULE, "are fridays weak for QQQ", "a 20 day average in blue"),
    (rules.STRIP_RULE, "a colour strip under the price", "an rsi with two levels")])
def test_a_rule_comes_with_its_words_only(rule, ask, other):
    assert rule in rules.js_gated_text(ask) and rule not in rules.js_gated_text(other)
    assert rule in rules.text("js") and rule not in rules.text("formula")


def _declined(reason, **more):
    return {"ok": False, "disposition": "unsupported", "gate": "unsupported:js-declined", "reason": reason, **more}


def test_the_order_book_declined_ends_on_what_can_be_built():
    got = dc.with_book_offer(_declined("UCT does not hold the order book, and no stand-in for it. Nothing was built."), "show the level 2 book")
    assert got["reason"] == "UCT does not hold the order book. Nothing was built. " + dc.BOOK_OFFER
    assert not dc.book_asked(dc.BOOK_OFFER)                     # the pressed answer asks for no book


@pytest.mark.parametrize("result, ask", [
    (_declined("UCT holds no tweets."), "plot the tweets"), (_declined("No book. Want the traded volume instead?"), "show the level 2 book"),
    ({"ok": True, "reply": "Built.", "reason": None}, "show the level 2 book")])
def test_CONTROL_another_answer_is_untouched(result, ask):
    assert dc.with_book_offer(result, ask) == result


@pytest.fixture
def sector(monkeypatch):
    monkeypatch.setattr(up, "_connect", lambda: type("C", (), {"close": lambda self: None})())
    monkeypatch.setattr(up, "_membership", lambda c, sym, kind: [{"value": "Energy"}, {"value": "Technology"}] if sym == "AAPL" else [])
    monkeypatch.setattr(recorded_reads, "_group_day", lambda family: None)


def _said(reply, source="data: ['SECTOR:FUND']", sym="AAPL"):
    return conv.with_read_caveats_said({"ok": True, "turn": "js", "reply": reply, "script": {"source": source}}, sym)["reply"]


def test_the_sector_it_found_is_named_once(sector):
    assert _said("Built.") == "Built. AAPL's sector is Technology, and its fund is XLK."
    assert _said("It reads XLK, the technology fund.") == "It reads XLK, the technology fund."
    assert _said("Built.", "data: []") == "Built." and _said("Built.", sym="SPY") == "Built." and _said("Built.", sym=None) == "Built."


def test_a_higher_timeframes_helper_is_read_periods_back_on_the_server_too():
    assert ssl.parse_read_key("|W|ema(close,20)|1") == {"base": "|W|close", "sym": "", "tf": "W", "field": "ema(close,20)", "back": 1, "helper": True}
    now, was = ssl.read_tree("", "W", "ema(close,20)"), ssl.read_tree("", "W", "ema(close,20)", 1)
    assert was == {"type": "tf", "value": "W", "args": [{"type": "offset", "value": 1, "args": now["args"]}]}
    daily = [{**b, "t": b["t"]} for b in _five(20)[::78]]
    five = _five(20)[-156:]
    here = ssl.weeks_on_days("W", "ema(close,2)", 0, daily, five, "5", False)
    before = ssl.weeks_on_days("W", "ema(close,2)", 1, daily, five, "5", False)
    assert here[-1] is not None and before[-1] is not None and here[-1] != before[-1]
