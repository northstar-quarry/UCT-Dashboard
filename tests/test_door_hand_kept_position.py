"""(2026-12-21, capability N535) A position kept by hand in bar.state beside bar.trade.

The build cleared its own "in a trade" flag only when `bar.trade.last` closed on the current bar. A trade closed at the
session's end (`flat: 'session'`) was recorded on the bar before, so the flag never cleared: no new entry, and the stop
line kept a stale level on every bar after. (2026-12-21, rig P5712) bar.trade now closes it ON the session's last bar, so
that shape clears (pinned below); the same stale flag comes from one cleared only by the script's own exit. `check_hand_kept_position` reads the run's bar.trade book
(`script_server_lane.run`'s ``trades``) and says so; a stop drawn from bar.trade.open, an always-on line and a script
with no trade never fire."""
import datetime as dt
import math
import zoneinfo

import pytest

from api.services import door_self_verify as dsv

pytest.importorskip("quickjs")
from api.services import script_server_lane as ssl  # noqa: E402

ET = zoneinfo.ZoneInfo("America/New_York")


def _bars(days: int = 30):
    """Regular-session 5-minute bars (78 a day) of a slow wave, weekdays from 2 Nov 2026."""
    out, d, k, seen = [], dt.date(2026, 11, 2), 0, 0
    while seen < days:
        if d.weekday() < 5:
            seen += 1
            start = dt.datetime(d.year, d.month, d.day, 9, 30, tzinfo=ET)
            for j in range(78):
                p = 100 + 5 * math.sin(k / 40.0)
                k += 1
                out.append({"o": p, "h": p + 0.2, "l": p - 0.2, "c": p + 0.05, "v": 1000,
                            "t": int((start + dt.timedelta(minutes=5 * j)).timestamp())})
        d += dt.timedelta(days=1)
    return out


BARS = _bars()

_HEAD = """indicator({ name: 't', pane: 'price', inputs: {}, outputs: {
  ema: { type: 'line', label: 'EMA', color: '#7e57c2' },
  stop: { type: 'step', label: 'Stop', color: '#fdd835', style: 'dashed' },
  long: { type: 'marker', label: 'Long entry', position: 'below', shape: 'triangleUp', color: '#26a69a' } },
  compute(bar) { const st = bar.state, T = bar.trade, e = bar.ta.ema('close', 20)
"""

#: N535's shape: the flag clears only when the newest close is on THIS bar. A session close is told on that bar now
#: (rig P5712), so it clears and the build keeps trading (`test_the_n535_shape_now_keeps_trading`)
EXITBAR_IDIOM = _HEAD + """
  const lt = T.trades(1)[0]
  if (st.inPos && lt && lt.exitBar === bar.index) { st.inPos = 0; st.stop = null }
  let L = false
  if (!st.inPos && bar.session.regular && bar.index % 20 === 5
      && T.enter('long', { stop: bar.low * 0.9, flat: 'session' })) { L = true; st.inPos = 1; st.stop = bar.low * 0.9 }
  return { ema: e, stop: st.inPos ? st.stop : null, long: L } } })"""

#: the failure's shape that stays: the flag clears only when the script's OWN exit is made, and the engine closes the
#: trade at the session's end first, so it never is
HAND_KEPT = _HEAD + """
  if (st.inPos && bar.close > st.entry * 1.5 && T.exit()) { st.inPos = 0; st.stop = null }
  let L = false
  if (!st.inPos && bar.session.regular && bar.index % 20 === 5
      && T.enter('long', { stop: bar.low * 0.9, flat: 'session' })) { L = true; st.inPos = 1; st.entry = bar.close; st.stop = bar.low * 0.9 }
  return { ema: e, stop: st.inPos ? st.stop : null, long: L } } })"""

#: the repair: the position is the engine's
HEALTHY = _HEAD + """
  let L = false
  if (!T.open && bar.session.regular && bar.index % 20 === 5
      && T.enter('long', { stop: bar.low * 0.9, flat: 'session' })) L = true
  return { ema: e, stop: T.open ? T.open.stop : null, long: L } } })"""

#: a stop level shown on every bar (where a stop would sit), beside trades the engine keeps
ALWAYS_ON = _HEAD + """
  let L = false
  if (!T.open && bar.session.regular && bar.index % 20 === 5 && T.enter('long', { flat: 'session' })) L = true
  return { ema: e, stop: bar.low * 0.9, long: L } } })"""

#: no bar.trade at all: a stop line of its own rule
NO_TRADE = _HEAD + """
  return { ema: e, stop: bar.index % 20 < 10 ? bar.low * 0.9 : null, long: bar.index % 20 === 5 } } })"""


def _found(source):
    run = ssl.run(source, BARS)
    return [(f.code, f.key) for f in dsv.check_hand_kept_position(run["meta"], run["columns"], run["trades"])], run


def test_a_flag_kept_by_hand_that_misses_a_session_close_is_found():
    found, run = _found(HAND_KEPT)
    assert found == [("trade-hand-kept", "stop")]                     # the EMA, drawn on every bar, is never named
    closed = run["trades"]["closed"]
    assert len(closed) == 1 and closed[0]["reason"] == "session"     # one trade, then none: the flag stuck
    [f] = dsv.check_hand_kept_position(run["meta"], run["columns"], run["trades"])
    assert "bar.trade.open" in f.detail and "`Stop`" in f.sentence
    assert dsv.member_safe(dsv.member_sentence(f))


def test_the_same_build_reading_bar_trade_open_is_not_found():
    found, run = _found(HEALTHY)
    assert found == []
    assert len(run["trades"]["closed"]) > 20                          # it kept trading: the control is a real backtest


def test_the_n535_shape_now_keeps_trading():
    """(2026-12-21, rig P5712) the engine's half, through the server lane: a session close is told ON the session's last
    bar, so a flag cleared on exitBar === bar.index clears and the build keeps trading."""
    found, run = _found(EXITBAR_IDIOM)
    assert found == []
    closed = run["trades"]["closed"]
    assert len(closed) > 20 and {t["reason"] for t in closed} == {"session"}
    assert all(t["exitBar"] > t["bar"] for t in closed)                 # never closed on its entry bar


def test_a_stop_level_drawn_on_every_bar_is_not_found():
    found, run = _found(ALWAYS_ON)
    assert found == [] and run["trades"]["closed"]


def test_a_script_with_no_trade_is_not_found():
    found, run = _found(NO_TRADE)
    assert found == [] and run["trades"] == {"closed": [], "open": None}


def test_js_checks_reads_the_book():
    run = ssl.run(HAND_KEPT, BARS)
    codes = [f.code for f in dsv.js_checks(HAND_KEPT, run["meta"], run["columns"], BARS, dsv.Intent(), None,
                                           run["drawings"], run["trades"])]
    assert "trade-hand-kept" in codes
    assert "trade-hand-kept" not in [f.code for f in dsv.js_checks(HAND_KEPT, run["meta"], run["columns"], BARS,
                                                                    dsv.Intent(), None, run["drawings"])]


# ------------------------------------------------------------------------------------- the rule on a book in hand

META = {"outputs": {"stop": {"type": "step", "label": "Stop"}, "ema": {"type": "line", "label": "EMA"},
                    "pct": {"type": "value", "label": "Stop distance"}}}


def _cols(n, drawn):
    return {"stop": [100.0 if i in drawn else None for i in range(n)], "ema": [1.0] * n, "pct": [1.0] * n}


def test_a_trade_still_open_holds_the_tail():
    n = 400
    book = {"closed": [{"bar": 10, "exitBar": 20}], "open": {"bar": 30}}
    assert dsv.check_hand_kept_position(META, _cols(n, set(range(10, 22)) | set(range(30, n))), book) == []


def test_a_short_last_stretch_is_not_found():
    n = 400
    book = {"closed": [{"bar": 10, "exitBar": 360}], "open": None}
    assert dsv.check_hand_kept_position(META, _cols(n, set(range(10, n))), book) == []
    book = {"closed": [{"bar": 10, "exitBar": 300}], "open": None}
    assert [f.key for f in dsv.check_hand_kept_position(META, _cols(n, set(range(10, n))), book)] == ["stop"]


def test_only_the_bars_the_book_covers_are_judged():
    n = 4000
    closed = [{"bar": 1000 + 4 * i, "exitBar": 1001 + 4 * i} for i in range(dsv.BOOK_MAX)]   # cut at BOOK_MAX
    held = set().union(*(range(t["bar"], t["exitBar"] + 2) for t in closed))
    tail = set(range(2999, n))
    book = {"closed": closed, "open": None}
    # the bars before the oldest returned entry are not known: drawn there is not "drawn while no trade was held"
    assert [f.key for f in dsv.check_hand_kept_position(META, _cols(n, set(range(1000)) | held | tail), book)] == ["stop"]
    # drawn in the gaps between the trades too: a line shown on every bar
    assert dsv.check_hand_kept_position(META, _cols(n, set(range(n))), book) == []


def test_a_longer_run_decides():
    short = [dsv.Finding("trade-hand-kept", "stop", "x")]
    assert dsv.with_long_hand_kept(short, None) == short
    assert dsv.with_long_hand_kept(short, []) == []
    assert dsv.with_long_hand_kept([], short) == short
    assert "trade-hand-kept" in dsv.MEMBER_FACTS and "trade-hand-kept" not in dsv.SILENCE_CODES
