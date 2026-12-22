"""THE INTRADAY `to=` WINDOW'S EXHAUSTION SIGNAL: `window_complete` + `series_first_t` (2026-11-30).

The chart store (app/src/data/barStore, the history-replace rule of #3438) keeps or drops the held rows older than a
re-read window by whether that window is EXHAUSTED, i.e. the server holds nothing older before the cutoff. It read that
from a short length, which also describes a window still filling, one proven only by its row count, and one that
`_contiguous_tail` cut at an unproven gap. The answer now says so: `window_complete` is true ONLY when the fill ended
FINAL (the provider's floor, a listing's start, the vendor's settled "none"), nothing older was cut, the window is
this era's, and the answer holds fewer rows than asked; `series_first_t` is the series' first stored key.
D/W/M answers carry neither (unchanged). Synthetic store and fake providers only; every price is an invented number.
"""
from __future__ import annotations

import datetime as _dt
from zoneinfo import ZoneInfo

import orjson
import pytest

from api.services import bars_fetch, bars_sqlite, massive
from tests.bars_window_waits import _bars_window_waits_as_the_rails_were_written  # noqa: F401 - autouse (2026-12-14)
from tests.bars_window_waits import answer_after_fill
from api.services.cache import cache

ET = ZoneInfo("America/New_York")
ASK = 1000
END = _dt.date(2016, 6, 30)
TO = END.isoformat()


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite.bump_db_epoch()
    bars_sqlite.init_db()
    monkeypatch.setattr(bars_fetch, "_get_bars_inner",
                        lambda *a, **k: pytest.fail("a past-date window fell to the RECENT bars"))
    monkeypatch.setattr(massive, "get_agg_bars", lambda *a, **k: [{"t": 1, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}])
    bars_fetch.start_request_budget()
    yield
    bars_fetch.end_request_budget()
    for p in ("towin_", "towinfail_", "replayto"):
        cache.delete_prefix(p)
    bars_sqlite.bump_db_epoch()


def _et(d, hh, mm):
    return int(_dt.datetime(d.year, d.month, d.day, hh, mm, tzinfo=ET).timestamp())


def _rth(d):
    return [{"t": _et(d, 9, 30) + k * 900, "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.0, "v": 1} for k in range(26)]


def _sessions(end, n):
    out, d = [], end
    while len(out) < n:
        if bars_fetch._is_trading_day_ymd(d):
            out.append(d)
        d -= _dt.timedelta(days=1)
    return out[::-1]


def _put(sym, days):
    rows = [b for d in days for b in _rth(d)]
    bars_sqlite.put_bars(sym, "15", rows)
    return rows


def _body(r):
    return orjson.loads(r.body)


def _win_key(sym):
    return f"towin_{sym}_15_{TO}_{bars_fetch._depth_tier(ASK)}"


def _saturate(sem):
    n = 0
    while sem.acquire(blocking=False):
        n += 1
    return n


def test_a_short_window_whose_fill_reached_the_listing_is_complete(store, monkeypatch):
    rows = _put("LIST", _sessions(END, 37))                     # 962 of 1,000
    monkeypatch.setattr(bars_fetch, "_TO_LISTING_EMPTY_DAYS", 1)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", lambda *a, **k: [])
    body = _body(answer_after_fill("LIST", "15", ASK, TO))
    assert len(body["bars"]) == 962 and not body.get("filling")
    assert body["window_complete"] is True
    assert body["series_first_t"] == rows[0]["t"]


def test_the_providers_floor_makes_a_short_window_complete(store, monkeypatch):
    days = _sessions(END, 20)
    _put("FLOOR", days)
    monkeypatch.setattr(bars_fetch, "_INTRADAY_FLOOR_YMD", (days[0] - _dt.timedelta(days=3)).isoformat())
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", lambda *a, **k: [])
    body = _body(answer_after_fill("FLOOR", "15", ASK, TO))
    assert len(body["bars"]) == 520 and body["window_complete"] is True


def test_a_short_window_proven_only_by_a_row_count_is_not_complete(store, monkeypatch):
    """A marker set by `n` (the fill held an ask) proves the store covers THAT ask, never that nothing older exists."""
    _put("COUNT", _sessions(END, 20))
    cache.set(_win_key("COUNT"), {"n": ASK, "final": False}, ttl=600)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", lambda *a, **k: pytest.fail("a proven window fetched"))
    body = _body(bars_fetch._get_bars_to_response("COUNT", "15", ASK, TO))
    assert len(body["bars"]) == 520 and not body.get("filling")   # the plain, unflagged short answer
    assert body["window_complete"] is False


def test_a_window_cut_at_an_unproven_gap_is_not_complete(store, monkeypatch):
    """`_contiguous_tail` drops an older island across a long unproven gap: rows exist older than the answer."""
    near = _sessions(END, 10)
    island = _sessions(near[0] - _dt.timedelta(days=60), 5)
    _put("ISLAND", island + near)
    cache.set(_win_key("ISLAND"), {"n": 260, "final": True}, ttl=600)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", lambda *a, **k: pytest.fail("a proven window fetched"))
    body = _body(bars_fetch._get_bars_to_response("ISLAND", "15", ASK, TO))
    assert len(body["bars"]) == 260, "the island was not cut (the rail would prove nothing)"
    assert body["window_complete"] is False
    assert body["series_first_t"] == _rth(island[0])[0]["t"]


def test_a_filling_window_is_never_complete(store, monkeypatch):
    _put("NOSLOT", _sessions(END, 20))
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", lambda *a, **k: pytest.fail("fetched without a slot"))
    n = _saturate(bars_fetch._replay_cold_sem)
    try:
        body = _body(bars_fetch._get_bars_to_response("NOSLOT", "15", ASK, TO))
    finally:
        for _ in range(n):
            bars_fetch._replay_cold_sem.release()
    assert body.get("filling") is True and body["window_complete"] is False


def test_a_full_window_is_not_complete(store, monkeypatch):
    """A window holding the whole ask says nothing about what is older: never exhausted."""
    _put("FULLW", _sessions(END, 40))
    cache.set(_win_key("FULLW"), {"n": ASK, "final": True}, ttl=600)     # even under a FINAL fill
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", lambda *a, **k: pytest.fail("a full window fetched"))
    body = _body(bars_fetch._get_bars_to_response("FULLW", "15", ASK, TO))
    assert len(body["bars"]) == ASK and body["window_complete"] is False


def test_the_settled_empty_answer_is_complete(store, monkeypatch):
    monkeypatch.setattr(bars_fetch, "_TO_LISTING_EMPTY_DAYS", 30)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", lambda *a, **k: [])
    body = _body(answer_after_fill("NOTHING", "15", ASK, TO))
    assert body.get("no_data") is True and body["bars"] == []
    assert body["window_complete"] is True and body["series_first_t"] is None


@pytest.mark.parametrize("tf", ["D", "W", "M"])
def test_daily_windows_carry_no_signal(store, monkeypatch, tf):
    rows = {"D": [{"t": f"2016-06-{d:02d}", "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.0, "v": 1} for d in (27, 28, 29)],
            "W": [{"t": "2016-06-24", "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.0, "v": 1}],
            "M": [{"t": "2016-06-01", "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.0, "v": 1}]}[tf]
    bars_sqlite.put_bars("DAILY", tf, rows, date_tf=True)
    body = _body(bars_fetch._get_bars_to_response("DAILY", tf, 300, TO))
    assert "window_complete" not in body and "series_first_t" not in body
