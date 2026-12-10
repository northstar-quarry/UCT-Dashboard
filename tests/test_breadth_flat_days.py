"""Flat daily days (owner 2026-12-09: "any of those daily days without any data ... fixed"): a resetting count's
sealed day with no observed open/high/low drew as a speck (its close alone). It now takes its candle from the
intraday record: the live minute store when it holds the WHOLE session, else the published intraday history.

All values are synthetic."""
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import breadth_minute_bars as bmb
from api.services import breadth_minute_history as bmh
from api.services import breadth_symbols as bs

ET = ZoneInfo("America/New_York")
DAY = "2026-12-03"                     # a full session (Thursday)
HALF = "2026-11-27"                    # the day after Thanksgiving: a 13:00 close


def at(day, h, m, s=0):
    y, mo, d = (int(x) for x in day.split("-"))
    return datetime(y, mo, d, h, m, s, tzinfo=ET).timestamp()


@pytest.fixture(autouse=True)
def _store(tmp_path, monkeypatch):
    monkeypatch.setenv("BREADTH_MINUTE_DB", str(tmp_path / "minute.db"))
    bmb.reset()
    yield
    bmb.reset()


def _record(day, universe="nyse", first=(9, 30), last=(15, 59), skip=()):
    """One reading per minute: the value rises 0..N, with a spike and a dip, so o/h/l/c are all distinct."""
    t, end, k = at(day, *first), at(day, *last), 0
    while t <= end:
        if k not in skip:
            v = {40: 900, 80: -700}.get(k, k)
            bmb.observe({universe: {"adv_decline": v}}, day, now=t + 1)
        t += 60
        k += 1
    return k


def test_a_whole_recorded_session_is_its_days_candle():
    n = _record(DAY)
    assert n == 390
    assert bmb.whole_session_ohlc("nyse", DAY, "adv_decline") == (0, 900, -700, n - 1)


def test_a_half_day_is_whole_at_its_own_close():
    n = _record(HALF, last=(12, 59))
    assert n == 210
    assert bmb.whole_session_ohlc("nyse", HALF, "adv_decline") == (0, 900, -700, n - 1)


@pytest.mark.parametrize("kw", [dict(first=(9, 50)), dict(last=(15, 30)), dict(skip=set(range(100, 120)))])
def test_a_partial_record_is_never_offered_as_the_days_candle(kw):
    _record(DAY, **kw)
    assert bmb.whole_session_ohlc("nyse", DAY, "adv_decline") is None


def test_no_record_and_a_closed_day_answer_none():
    assert bmb.whole_session_ohlc("nyse", DAY, "adv_decline") is None
    assert bmb.whole_session_ohlc("nyse", "2026-12-25", "adv_decline") is None


def _build(monkeypatch, rows):
    from api.services import breadth_daily_ohlc as bdo
    monkeypatch.setattr(bdo, "history", lambda metric, limit=6000, universe="uct", with_source=False: dict(rows))
    return {b["t"]: b for b in bs._build_breadth_series("NYSE:NA", "adv_decline", "nyse")}


def test_the_sealed_day_takes_the_record_and_keeps_its_sealed_close(monkeypatch):
    _record(DAY)
    monkeypatch.setattr(bmh, "session_ohlc", lambda *a: pytest.fail("the live record answers first"))
    got = _build(monkeypatch, {
        "2026-12-02": {"o": 5, "h": 300, "l": -50, "c": 120, "src": "intraday_recon"},
        DAY: {"c": 1200, "src": "close_recon"},                                   # no stored open/high/low
    })
    day = got[DAY]
    assert (day["o"], day["h"], day["l"], day["c"], day.get("ohlc")) == (0, 1200, -700, 1200, 1)   # widened to the close
    assert got["2026-12-02"]["o"] == 5                                            # an observed day is untouched


def test_a_rejected_wick_day_is_filled_too(monkeypatch):
    _record(DAY)
    got = _build(monkeypatch, {DAY: {"o": 120, "h": 120, "l": 10, "c": 10, "src": "close_recon"}})
    assert (got[DAY]["o"], got[DAY]["h"], got[DAY]["l"], got[DAY].get("ohlc")) == (0, 900, -700, 1)


def test_the_published_history_answers_when_the_live_record_does_not(monkeypatch):
    asked = []
    monkeypatch.setattr(bmh, "session_ohlc", lambda u, d, m: asked.append((u, d, m)) or (-30, 400, -80, 77))
    got = _build(monkeypatch, {"2011-03-04": {"c": 77, "src": "close_recon"}})
    assert asked == [("nyse", "2011-03-04", "adv_decline")]
    b = got["2011-03-04"]
    assert (b["o"], b["h"], b["l"], b["c"], b.get("ohlc")) == (-30, 400, -80, 77, 1)


def test_with_no_record_anywhere_the_day_stays_as_it_was(monkeypatch):
    monkeypatch.setattr(bmh, "session_ohlc", lambda *a: None)
    got = _build(monkeypatch, {"2011-03-04": {"c": 77, "src": "close_recon"}})
    assert "ohlc" not in got["2011-03-04"]
    assert bs._close_only_bodies([got["2011-03-04"]])[0]["h"] == 77            # still its close alone, as before


def test_only_a_resetting_count_is_filled(monkeypatch):
    monkeypatch.setattr(bs, "_intraday_day", lambda *a: pytest.fail("not for a non-resetting metric"))
    from api.services import breadth_daily_ohlc as bdo
    monkeypatch.setattr(bdo, "history", lambda *a, **k: {DAY: {"c": 55.0, "src": "close_recon"}})
    bs._build_breadth_series("NYSE:A50", "pct_above_50sma", "nyse")


def test_history_session_ohlc_rolls_up_only_an_ok_path(monkeypatch):
    rec = {"date": DAY, "t": [100, 160, 220], "series": {"adv_decline": [3, 50, -9]},
           "close": {"adv_decline": 12}, "quality": {"adv_decline": "ok"}}
    monkeypatch.setattr(bmh, "_read_sessions", lambda u, a, b: [rec])
    assert bmh.session_ohlc("nyse", DAY, "adv_decline") == (3, 50, -9, 12)
    rec["quality"]["adv_decline"] = "wick inverts body"
    assert bmh.session_ohlc("nyse", DAY, "adv_decline") is None
