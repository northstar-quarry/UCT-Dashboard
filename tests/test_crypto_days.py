"""(2026-12-25) A coin's UTC day comes from its own candles where the vendor's numbers are another span, or not final.

Measured on production at 01:00 UTC over all 204 coins: yesterday's daily candle had its high too low on 150 of them, and
24 coins' candle for today carried the last 24 hours' range (the header's move with it).
"""
import pytest

from api import crypto_bars as cb
from api.services import crypto_board as board
from api.services import crypto_days as cd
from api.services import crypto_fmp_live as fl
from api.services import crypto_live as cl
from api.services import crypto_preload as cp
from api.services import crypto_recorder as rec
from tests.test_crypto_first_chart_fast import DAY, PAIR, Clock, feed, record, store

#: 2026-11-17 00:00 UTC, and an hour and a half into it
D0 = 1794873600
NOW = float(D0 + 5400)


@pytest.fixture(autouse=True)
def clock(monkeypatch, tmp_path):
    from tests.market_intel_breadth_fixtures import install_loopback_only_guard
    refused = install_loopback_only_guard(monkeypatch)
    c = Clock(NOW)
    mods = (cb, fl, cl, cp, rec, cd)
    for m in mods:
        monkeypatch.setattr(m, "_now", c)
        m._reset_for_tests()
    monkeypatch.setenv("CRYPTO_BARS_ENABLED", "1")
    monkeypatch.setattr(cb, "_DISK_DIR", str(tmp_path / "c"))
    monkeypatch.setattr(cb, "_ensure_list", lambda: None)
    monkeypatch.setattr(cb, "is_pair", lambda s: True)
    monkeypatch.setattr(cb, "_live_watch", lambda pair: "FMP")
    monkeypatch.setattr(rec, "_dir", lambda: str(tmp_path / "ticks"))
    yield c
    for m in mods:
        m._reset_for_tests()
    assert refused == []


@pytest.fixture(autouse=True)
def asked(monkeypatch):
    """The refreshes started: none runs."""
    keys = []
    monkeypatch.setattr(cb, "_kick_job", lambda key, fn: bool(keys.append(key)) or True)
    monkeypatch.setattr(cb, "_kick", lambda pair: bool(keys.append(pair)) or True)
    return keys


def bar(t, o, h, l, c, v=1.0):                    # noqa: E741
    return {"t": t, "o": float(o), "h": float(h), "l": float(l), "c": float(c), "v": float(v)}


def hours(first, last, skip=()):
    """Hourly candles; the day before D0 opens 100, tops 130 at 13:00, bottoms 80 at 14:00 and closes 110."""
    out = []
    for t in range(first, last + 1, 3600):
        if t in skip:
            continue
        o = 100 if t == D0 - DAY else 105
        out.append(bar(t, o, 130 if t == D0 - 11 * 3600 else 111, 80 if t == D0 - 10 * 3600 else 99,
                       110 if t == D0 - 3600 else 106, 10))
    return out


def dailies(high=120, low=90, close=107, v=100, upto=D0 - DAY):
    """FMP's daily rows; the newest is not final (its high, low and close are short of the day's)."""
    return [bar(t, 100, high, low, close, v) for t in range(D0 - 9 * DAY, upto + 1, DAY)]


def daily():
    status, body = cb.serve_bars(PAIR, "D", 10)
    assert status == 200
    return {b["t"]: b for b in body["bars"]}


def ohlc(b):
    return b["o"], b["h"], b["l"], b["c"]


# ── the day that ended ──────────────────────────────────────────────────────────────────────

def test_yesterdays_candle_is_its_own_24_hours_not_the_vendors_unfinished_row():
    store("D", NOW - 60, dailies())
    store("60", NOW - 60, hours(D0 - 2 * DAY, D0 + 3600))
    got = daily()
    assert ohlc(got["2026-11-16"]) == (100, 130, 80, 110) and got["2026-11-16"]["v"] == 240
    assert ohlc(got["2026-11-15"]) == (100, 120, 90, 107)               # an older day is FMP's, final by now


def test_its_volume_is_never_less_than_the_vendors():
    store("D", NOW - 60, dailies(v=900))
    store("60", NOW - 60, hours(D0 - 2 * DAY, D0 + 3600))
    assert daily()["2026-11-16"]["v"] == 900


def test_yesterday_is_there_when_the_vendors_copy_does_not_have_it_yet():
    store("D", D0 - 4000, dailies())                                    # stored before midnight: that row is withheld
    store("60", NOW - 60, hours(D0 - 2 * DAY, D0 + 3600))
    assert ohlc(daily()["2026-11-16"]) == (100, 130, 80, 110)


@pytest.mark.parametrize("why,saved,skip", [
    ("an hour is missing", NOW - 60, (D0 - 5 * 3600,)),
    ("stored before the vendor had the last hour", D0 + 60.0, ()),
])
def test_a_day_that_is_not_whole_stays_the_vendors(why, saved, skip):
    store("D", NOW - 60, dailies())
    store("60", saved, hours(D0 - 2 * DAY, D0 - 3600, skip))
    assert ohlc(daily()["2026-11-16"]) == (100, 120, 90, 107), why


def test_a_finer_copy_answers_while_the_hourly_one_is_from_before_midnight():
    store("D", NOW - 60, dailies())
    store("60", D0 - 1800.0, hours(D0 - 2 * DAY, D0 - 3600))
    store("5", NOW - 60, [bar(t, 100, 131, 79, 112) for t in range(D0 - DAY, D0 + 3600, 300)])
    assert ohlc(daily()["2026-11-16"]) == (100, 131, 79, 112)


def test_the_week_and_the_month_hold_the_same_day():
    store("D", NOW - 60, dailies())
    store("60", NOW - 60, hours(D0 - 2 * DAY, D0 + 3600))
    assert cb.serve_bars(PAIR, "W", 3)[1]["bars"][-1]["h"] == 130


# ── today ───────────────────────────────────────────────────────────────────────────────────

def quoted(clock, **day):
    """The recorder has run since before midnight; the newest full quote says `day`."""
    cb.accept_quote(PAIR, {"price": 107.0, "timestamp": clock.now, "volume": 50.0, **day}, clock.now)


def today_hours():
    return hours(D0 - 2 * DAY, D0 - 3600) + [bar(D0, 109, 112, 104, 108, 7), bar(D0 + 3600, 108, 109, 106, 107, 3)]


ROLLING = {"open": 101.0, "dayHigh": 130.0, "dayLow": 80.0, "previousClose": 101.0, "change": 6.0, "changePercentage": 5.94}
TODAY = {"open": 109.1, "dayHigh": 112.2, "dayLow": 103.8, "previousClose": 109.1, "change": -2.1, "changePercentage": -1.92}


def test_a_quote_of_the_last_24_hours_does_not_draw_todays_candle(monkeypatch, clock):
    feed(monkeypatch, clock, price=107.0, per_read=0.0)
    record(clock, 3000)
    quoted(clock, **ROLLING)
    store("D", NOW - 60, dailies(upto=D0, high=130, low=80))            # FMP's own row for today has the same range
    store("60", NOW - 600, today_hours())
    got = daily()["2026-11-17"]
    # the first hour's 7, then what the feed counted since 01:00 (one more at every read, every 4 s)
    assert ohlc(got) == (109, 112, 104, 107) and 7 + 400 < got["v"] <= 7 + 460


def test_the_prices_since_the_copy_are_in_todays_candle(monkeypatch, clock):
    feed(monkeypatch, clock, price=107.0, per_read=0.01)                # up to 114.5 by now
    record(clock, 3000)
    quoted(clock, **ROLLING)
    store("D", NOW - 60, dailies())
    store("60", NOW - 600, today_hours())
    top = fl.latest(PAIR)["price"]
    assert ohlc(cd.today(PAIR, NOW)) == (109, top, 104, top)            # the header reads this one
    assert top > 113 and ohlc(daily()["2026-11-17"]) == (109, top, 104, top)


def test_a_quote_of_the_utc_day_is_used_as_it_was(monkeypatch, clock):
    feed(monkeypatch, clock, price=107.0, per_read=0.0)
    record(clock, 3000)
    quoted(clock, **TODAY)
    store("D", NOW - 60, dailies())
    store("60", NOW - 600, today_hours())
    assert ohlc(daily()["2026-11-17"]) == (109.1, 112.2, 103.8, 107)


def test_with_prices_nobody_saw_the_vendors_day_stands_and_the_hours_are_asked_for(monkeypatch, clock, asked):
    feed(monkeypatch, clock, price=107.0, per_read=0.0)
    record(clock, 60)                                                   # the copy is an hour old, the record a minute
    quoted(clock, **ROLLING)
    store("D", NOW - 60, dailies())
    key = store("60", NOW - 3600, today_hours()[:-1])
    monkeypatch.setattr(cb, "disk_saved_at", lambda p, tf: NOW - 3600)
    assert ohlc(daily()["2026-11-17"])[:3] == (101, 130, 80) and asked == [key]
    monkeypatch.setattr(cb, "disk_saved_at", lambda p, tf: NOW - cb.OWN_HOURS_S + 1)
    daily()
    assert asked == [key]                                               # at most once in five minutes


@pytest.mark.parametrize("o,h,l,want", [
    (109, 112, 104, False), (109.3, 112.4, 103.7, False),
    (111, 112, 104, True), (109, 114, 104, True), (109, 112, 102, True),
    (109, 110, 106, False),                                             # inside the day: the quote is only older
    (None, None, None, False),
])
def test_what_is_another_span(o, h, l, want):     # noqa: E741
    assert bool(cd.rolling({"o": 109, "h": 112, "l": 104}, o, h, l)) is want


# ── the header and the board ────────────────────────────────────────────────────────────────

def test_the_header_measures_the_day_from_its_own_open(monkeypatch, clock):
    feed(monkeypatch, clock, price=107.0, per_read=0.0)
    record(clock, 3000)
    store("60", NOW - 600, today_hours())
    quoted(clock, **ROLLING)
    for q in (cb.quote(PAIR), cb.list_quote(PAIR)):
        assert (q["open"], q["prev_close"], q["day_high"], q["day_low"]) == (109, 110, 112, 104)
        assert q["change"] == -3 and q["change_pct"] == pytest.approx(-300 / 110)
    quoted(clock, **TODAY)
    assert cb.quote(PAIR)["open"] == 109.1 and cb.quote(PAIR)["change"] == -3


def test_the_headers_move_is_the_daily_candles_against_the_one_before_it(monkeypatch, clock):
    """(2026-12-27) ETH's header and its daily candle were 35 cents apart: FMP's previous close is its own day's open."""
    feed(monkeypatch, clock, price=107.0, per_read=0.0)
    record(clock, 3000)
    store("D", NOW - 60, dailies())
    store("60", NOW - 600, today_hours())
    quoted(clock, **TODAY)
    rows, q = daily(), cb.quote(PAIR)
    was, now = rows["2026-11-16"]["c"], rows["2026-11-17"]["c"]
    assert (q["prev_close"], q["change"]) == (was, now - was) == (110, -3)
    assert board._live_price(PAIR, {"price": 107.0, "change_pct": 1.0})[1] == pytest.approx(100 * (now - was) / was, abs=1e-4)


def test_CONTROL_without_yesterdays_every_candle_the_vendors_move_stands(monkeypatch, clock):
    feed(monkeypatch, clock, price=107.0, per_read=0.0)
    record(clock, 3000)
    store("60", NOW - 600, [b for b in today_hours() if b["t"] != D0 - 5 * 3600])
    quoted(clock, **TODAY)
    assert cb.quote(PAIR)["prev_close"] == TODAY.get("previousClose", cb.quote(PAIR)["prev_close"])
    assert cd._held_close(PAIR) is None


def test_a_close_far_from_todays_open_is_another_spans(monkeypatch, clock):
    monkeypatch.setattr(cd, "_held_close", lambda pair: 80.0)
    monkeypatch.setattr(cd, "_held_day", lambda pair: None)
    q = {"price": 107.0, "open": 109.0, "prev_close": 109.0, "change": -2.0, "change_pct": -1.8}
    assert cd.quote_day(PAIR, q) == q and cd.open_of(PAIR, 109.0) == 109.0


def test_yesterdays_close_is_read_once_and_again_after_midnight(monkeypatch, clock):
    asked = []
    monkeypatch.setattr(cd, "ended", lambda pair, start: asked.append(start) or {"c": 5.0})
    assert [cd._held_close(PAIR) for _ in range(3)] == [5.0] * 3 and asked == [D0 - DAY]
    clock.now += DAY
    assert cd._held_close(PAIR) == 5.0 and asked == [D0 - DAY, D0]


def test_the_board_row_moves_from_the_same_open(monkeypatch, clock):
    feed(monkeypatch, clock, price=107.0, per_read=0.0)
    record(clock, 3000)
    store("60", NOW - 600, today_hours())
    assert board._live_price(PAIR, {"price": 107.0, "change_pct": 7.0})[1] == pytest.approx(-2.7273)
    assert board._live_price(PAIR, {"price": 107.0, "change_pct": -1.92})[1] == pytest.approx(-2.7273)
    assert board._live_price(PAIR, {"price": 107.0, "change_pct": None})[1] is None
