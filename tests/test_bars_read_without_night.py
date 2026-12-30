"""THE NIGHT STAYS IN THE STORE (2026-12-30): `bars_fetch.read_newest` reads a chart's rows ONCE.

A name that trades overnight stores rows no chart draws (20:00 to 04:00 ET). The read took the newest N rows, dropped
those, came up short and read twice as many from the start: three rows read for each one drawn, on every intraday answer
of the names members look at most. `bars_sqlite.get_bars_without_night` leaves them out inside sqlite. What this file holds:
  NW1 the rows sqlite leaves out are off-session on every day of 2005 to 2035 (the calendar's own answer, hour by hour)
  NW2 the answer is the one before, row for row and depth for depth: random stores, five timeframes, any ask
  NW3 one read, and about one row read for each one drawn; a holiday week goes deeper and answers the same
  NW4 crypto, D/W/M, the switch at 0 and a swapped-in reader read as before
  NW5 the chunked read of the same statement gives the same rows, bit for bit
  NW6 it passes the store's read door: a reused symbol's former company stays out, as in `get_bars`
"""
from __future__ import annotations

import datetime as dt
import random
import sqlite3
import struct
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch as f
from api.services import bars_sqlite as b
from api.services import extended_session

ET = ZoneInfo("America/New_York")
STEP = {"1": 60, "5": 300, "15": 900, "30": 1800, "60": 3600}


@pytest.fixture()
def store(tmp_path, monkeypatch):
    """A real bars store on disk, with the store's own DDL, behind the module's connection."""
    path = str(tmp_path / "bars.db")
    monkeypatch.setattr(b, "_DB_PATH", path)
    monkeypatch.setattr(b, "_local", b.threading.local())
    monkeypatch.setattr(f, "_READ_WITHOUT_NIGHT", True)
    monkeypatch.setattr(f, "_contiguous_tail", lambda t, tf, rows: rows)           # (gaps are another rule's, with its own tests)
    conn = sqlite3.connect(path)
    conn.execute(b.ohlcv_ddl())
    conn.commit()

    def put(ticker, tf, stamps):
        conn.executemany("INSERT OR REPLACE INTO ohlcv(ticker, tf, ts, o, h, l, c, v) VALUES (?,?,?,?,?,?,?,?)",
                         [(ticker, tf, t, 10 + i / 7, 11 + i / 3, 9 + i * .1, 10 + i / 9, i) for i, t in enumerate(sorted(set(stamps)))])
        conn.commit()
    yield put
    conn.close()
    held = getattr(b._local, "conn", None)
    if held is not None:
        held.close()


def grid(tf, first, days, keep=lambda t: True):
    """Every bucket of `tf` from midnight ET of `first` on, for `days` days, that `keep` lets through."""
    t0 = int(dt.datetime(first.year, first.month, first.day, tzinfo=ET).timestamp())
    return [t for t in range(t0, t0 + days * 86400, STEP[tf]) if keep(t)]


def weekday(t):
    return dt.datetime.fromtimestamp(t, ET).weekday() < 5


def read_before(ticker, tf, n):
    """`read_newest`'s loop as it stood until 2026-12-30, word for word (the gap cut aside)."""
    k, cap = n, f._READ_NEWEST_CAP(n)
    clamp = not f._clamp_exempt(ticker)
    while True:
        raw = b.get_bars(ticker, tf, k)
        if not clamp or not raw:
            kept = raw
            break
        kept = [r for r in raw if f.in_extended_session(r[0])]
        if len(kept) == len(raw):
            kept = raw
            break
        if len(kept) >= n or len(raw) < k or k >= cap:
            break
        k = min(cap, max(k * 2, k + (n - len(kept)) * 2))
    if kept and len(kept) > n:
        kept = kept[-n:]
    return kept, len(kept or ()), k >= cap


def count_reads(monkeypatch):
    seen = []
    for name in ("get_bars", "get_bars_without_night"):
        real = getattr(b, name)

        def noted(t, tf, k, real=real, name=name):
            rows = real(t, tf, k)
            seen.append((name, k, len(rows)))
            return rows
        monkeypatch.setattr(b, name, noted)
        if name == "get_bars":
            monkeypatch.setattr(b, "ROW_READER", noted)
    return seen


def test_nw1_every_row_left_out_is_off_session_whatever_the_day():
    c = sqlite3.connect(":memory:")
    c.execute("CREATE TABLE h(ts INTEGER)")
    hours = range(int(dt.datetime(2005, 1, 1, tzinfo=dt.timezone.utc).timestamp()), int(dt.datetime(2036, 1, 1, tzinfo=dt.timezone.utc).timestamp()), 3600)
    c.executemany("INSERT INTO h VALUES (?)", ((h,) for h in hours))
    out = [r[0] for r in c.execute(f"SELECT ts FROM h WHERE NOT {b._NOT_NIGHT}")]
    assert len(out) == len(hours) * 7 // 24, "seven hours of every day"
    assert not [t for t in out if extended_session._judge(t)]
    # and to the second: the last one before 01:00, the first and the last of the seven hours, 08:00
    c.execute("DELETE FROM h")
    c.executemany("INSERT INTO h VALUES (?)", ((86400 * 20000 + s,) for s in (3599, 3600, 28799, 28800)))
    assert [r[0] % 86400 for r in c.execute(f"SELECT ts FROM h WHERE {b._NOT_NIGHT} ORDER BY ts")] == [3599, 28800]


@pytest.mark.parametrize("tf", list(STEP))
def test_nw2_the_answer_is_the_one_before_row_for_row(store, tf):
    rnd, deeper = random.Random(int(tf) + 7), 0
    for case in range(12):
        first = dt.date(2026, 1, 1) + dt.timedelta(days=rnd.randrange(340))        # both seasons, holidays, half days
        share, night = rnd.choice([1.0, 0.8, 0.3]), rnd.choice([0.0, 0.05, 0.5, 1.0])
        days = {"1": 4, "5": 9, "15": 25, "30": 40, "60": 70}[tf]
        name = f"T{case}"
        store(name, tf, grid(tf, first, days, lambda t: rnd.random() < (share if extended_session.inside(t) else night if weekday(t) else night / 8)))
        for n in (1, 7, 60, rnd.randrange(1, 700), 600, 5000):
            want, depth, capped = read_before(name, tf, n)
            got, stored = f.read_newest(name, tf, n, with_raw=True)
            if capped and stored > depth:
                deeper += 1                                                       # (the bound is in rows read: it reaches further back now)
                got, stored = got[-depth:] if depth else [], depth
            assert got == want and stored == depth, (tf, case, n)
    assert deeper <= 12


def test_nw3_one_read_and_about_a_row_for_every_row_drawn(store, monkeypatch):
    store("NVDA", "15", grid("15", dt.date(2026, 9, 8), 78, weekday))             # an ordinary stretch, trading day and night
    want, _, _ = read_before("NVDA", "15", 2404)
    seen = count_reads(monkeypatch)
    assert f.read_newest("NVDA", "15", 2404) == want
    assert [s[0] for s in seen] == ["get_bars_without_night"] and seen[0][2] <= 2404 * 1.13 + 8
    seen.clear()
    read_before("NVDA", "15", 2404)
    assert sum(s[2] for s in seen) == 2404 + 4808, "what it was: two reads, three rows for one"


def test_nw3b_a_holiday_week_goes_deeper_and_answers_the_same(store, monkeypatch):
    store("NVDA", "15", grid("15", dt.date(2026, 11, 23), 5))                      # Thanksgiving: rows on days that have no session
    want, _, _ = read_before("NVDA", "15", 200)
    seen = count_reads(monkeypatch)
    assert f.read_newest("NVDA", "15", 200) == want and len(want) == 200
    assert len(seen) == 2 and {s[0] for s in seen} == {"get_bars_without_night"}


def test_nw4_everybody_else_reads_as_before(store, monkeypatch):
    all_day = grid("15", dt.date(2026, 9, 8), 20)
    for name in ("X:BTCUSD", "NVDA"):
        store(name, "15", all_day)
    store("NVDA", "D", range(20260101, 20260131))
    seen = count_reads(monkeypatch)
    assert [r[0] for r in f.read_newest("X:BTCUSD", "15", 300)] == all_day[-300:]
    assert seen == [("get_bars", 300, 300)], "crypto trades through the night: its rows, one read"
    seen.clear()
    assert len(f.read_newest("NVDA", "D", 10)) == 10 and seen == [("get_bars", 10, 10)]
    seen.clear()
    monkeypatch.setattr(f, "_READ_WITHOUT_NIGHT", False)
    off = f.read_newest("NVDA", "15", 300)
    assert {s[0] for s in seen} == {"get_bars"} and off == read_before("NVDA", "15", 300)[0]
    monkeypatch.setattr(f, "_READ_WITHOUT_NIGHT", True)
    monkeypatch.setattr(b, "get_bars", lambda t, tf, k: [(all_day[-1], 1.0, 1.0, 1.0, 1.0, 1)][:k])
    monkeypatch.setattr(b, "get_bars_without_night", lambda *a: pytest.fail("a swapped-in reader is never gone around"))
    f.read_newest("NVDA", "15", 1)


def test_nw5_in_chunks_the_same_rows_bit_for_bit(store, monkeypatch):
    store("NVDA", "15", grid("15", dt.date(2026, 9, 8), 70, weekday))

    def bits(rows):
        return [(r[0], *(struct.pack("<d", x) for x in r[1:5]), r[5]) for r in rows]
    want = b.get_bars_without_night("NVDA", "15", 1500)
    left = []
    monkeypatch.setattr(b, "_rows_while_fast", lambda cur: left.append(1))        # every read leaves for the chunks
    assert bits(b.get_bars_without_night("nvda", "15", 1500)) == bits(want) and len(want) == 1500 and left == [1]
    raw = b._get_bars_rows("NVDA", "15", 6000)
    assert want == [r for r in raw if not 3600 <= r[0] % 86400 < 28800][-1500:], "the newest ones, oldest first"


def test_nw6_a_reused_symbol_keeps_its_former_company_out(store, monkeypatch):
    from api.services import bars_series_start
    stamps = grid("15", dt.date(2026, 9, 8), 20, weekday)
    store("NEWCO", "15", stamps)
    start = stamps[len(stamps) // 2]
    monkeypatch.setattr(bars_series_start, "clip", lambda ticker, tf, rows: [r for r in rows if r[0] >= start])
    want, depth, _ = read_before("NEWCO", "15", 1000)
    assert f.read_newest("NEWCO", "15", 1000, with_raw=True) == (want, depth) and want[0][0] >= start and 300 < depth < 1000
