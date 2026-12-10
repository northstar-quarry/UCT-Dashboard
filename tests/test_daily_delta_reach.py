"""A series whose newest stored bar is old is never given only its last few days (2026-12-10): the bars between would be
missing for good, behind a newest bar that says it is up to date. XLP's daily chart went from 05-04 to 08-21."""
from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta

import pytest

from api.services import bars_fetch, data_sync, massive
from api.services.date_bar_keys import key_ok


def _day(back: int) -> datetime:
    return datetime.utcnow() - timedelta(days=back)


def _ymd(back: int) -> int:
    return int(_day(back).strftime("%Y%m%d"))


def _session(back: int) -> int:
    """A session `back` days ago or a little before."""
    while not key_ok("D", _day(back).strftime("%Y-%m-%d")):
        back += 1
    return back


@pytest.fixture
def vendor(monkeypatch):
    """Massive answers every weekday it is asked for."""
    asked = []

    def _aggs(ticker, frm, to):
        asked.append((frm, to))
        out, d = [], datetime.fromisoformat(frm)
        while d <= datetime.fromisoformat(to):
            out.append({"t": int((d - datetime(1970, 1, 1)).total_seconds() * 1000), "o": 1.0, "h": 2.0, "l": 0.5,
                        "c": 1.5, "v": 100})
            d += timedelta(days=1)
        return out
    monkeypatch.setattr(massive, "get_agg_bars", _aggs)
    monkeypatch.setattr(bars_fetch, "_fill_daily_tail_with_yf", lambda t, rows: rows)
    return asked


@pytest.mark.parametrize("back", [1, 9, 12, 40, 200])
def test_the_daily_reaches_back_to_the_newest_bar_held(vendor, back):
    back = _session(back)
    got = [int(b["t"].replace("-", "")) for b in bars_fetch._delta_daily("XLP", _ymd(back))]
    want = [_ymd(n) for n in range(back, -1, -1) if key_ok("D", _day(n).strftime("%Y-%m-%d"))]
    assert got == want and got[0] == _ymd(back)
    assert len(vendor) == 1                                      # still one read


def test_a_fresh_daily_asks_for_ten_days_as_before(vendor):
    bars_fetch._delta_daily("XLP", _ymd(1))
    assert vendor == [(_day(10).strftime("%Y-%m-%d"), _day(0).strftime("%Y-%m-%d"))]


@pytest.mark.parametrize("weeks", [0, 1, 3, 30])
def test_every_week_since_is_there_and_whole(vendor, weeks):
    friday = _day(0) + timedelta(days=(4 - _day(0).weekday()) % 7 - 7 * weeks)
    key = int(friday.strftime("%Y%m%d"))
    got = bars_fetch._delta_weekly("XLP", key)
    assert len(got) >= weeks                                     # (a weekend: this week's Friday has no bar yet)
    if weeks:
        assert int(got[0]["t"].replace("-", "")) == key
        monday = friday - timedelta(days=4)
        days = sum(key_ok("D", (monday + timedelta(days=n)).strftime("%Y-%m-%d")) for n in range(5))
        assert got[0]["v"] == 100 * days


@pytest.mark.parametrize("months", [0, 1, 4])
def test_every_month_since_is_there_and_whole(vendor, months):
    d = _day(0)
    n = d.year * 12 + d.month - 1 - months
    key = n // 12 * 10000 + (n % 12 + 1) * 100 + 1
    got = bars_fetch._delta_monthly("XLP", key)
    if months:
        assert int(got[0]["t"].replace("-", "")) == key and len(got) >= months
        first = datetime(key // 10000, key // 100 % 100, 1)
        days = sum(key_ok("D", (first + timedelta(days=x)).strftime("%Y-%m-%d")) for x in range(31)
                   if (first + timedelta(days=x)).month == first.month)
        assert got[0]["v"] == 100 * days


@pytest.mark.parametrize("last", [None, "", "nonsense", 0])
def test_a_key_that_cannot_be_read_asks_the_usual_days(last):
    assert bars_fetch._delta_days(last, 10) == 10


# ── the worker's deltas ─────────────────────────────────────────────────────────────────────────────────────────

@pytest.fixture
def merge(monkeypatch):
    monkeypatch.setattr(data_sync, "_bump_merged_rev", lambda *a, **k: None)
    conn = sqlite3.connect(":memory:")
    conn.execute("ATTACH ':memory:' AS snap")
    for db in ("main", "snap"):
        conn.execute(f"CREATE TABLE {db}.ohlcv (ticker TEXT, tf TEXT, ts INTEGER, o REAL, h REAL, l REAL, c REAL, v INTEGER, "
                     "PRIMARY KEY (ticker, tf, ts))")

    def _go(tf, held, sent):
        for db, keys in (("main", held), ("snap", sent)):
            conn.executemany(f"INSERT INTO {db}.ohlcv VALUES ('XLP', ?, ?, 1, 2, 0.5, 1.5, 100)", [(tf, k) for k in keys])
        data_sync._merge_pair(conn, "XLP", tf)
        return [r[0] for r in conn.execute("SELECT ts FROM main.ohlcv ORDER BY ts")]
    yield _go
    conn.close()


@pytest.mark.parametrize("tf, held, sent, want", [
    ("D", [20260504], [20260821, 20260824], [20260504]),                                        # a hole between: neither
    ("W", [20260501], [20260821, 20260828], [20260501]),
    ("M", [20260501], [20260801, 20260901], [20260501]),
    ("D", [20260820], [20260820, 20260821, 20260824], [20260820, 20260821, 20260824]),          # it reaches what is held
    ("D", [20260820], [20260504, 20260821], [20260820, 20260821]),                              # (nothing inside is added)
    ("D", [], [20260821, 20260824], [20260821, 20260824]),                                      # nothing held yet
])
def test_a_delta_that_does_not_reach_what_is_held_is_not_added(merge, tf, held, sent, want):
    assert merge(tf, held, sent) == want
