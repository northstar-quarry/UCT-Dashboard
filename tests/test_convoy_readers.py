"""The readers that shared web's busy GIL a row at a time (2026-12-23): the same answers, in a few hand-offs.

`sqlite3` gives the GIL up once per row, so beside other threads a read costs one wait PER ROW and every row is one more
contender for the event loop. Each reader here is held equal to the plain statement it replaced, bit for bit."""
from __future__ import annotations

import json
import random
import sqlite3
import struct

import pytest


def _bits(rows):
    return [tuple(struct.pack("<d", x) if isinstance(x, float) else x for x in r) for r in rows]


@pytest.fixture
def store(tmp_path, monkeypatch):
    from api.services import bars_sqlite as b
    monkeypatch.setenv("BARS_PACKED_READS", "1")
    conn = sqlite3.connect(str(tmp_path / "bars.db"))
    conn.execute(b.ohlcv_ddl())
    r = random.Random(7)
    rows = []
    for t in ("NVDA", "SPY"):
        for i in range(1500):
            p = r.random() * 300 / 3
            rows.append((t, "5", 1_700_000_000 + 300 * i, p, p * 1.1, p / 3, p * 1.01, r.randrange(10 ** 7)))
    for i in range(1300):                                  # more tickers than one chunk holds
        for d in (20261120, 20261123, 20261124):
            if r.random() < 0.8:
                rows.append((f"T{i}", "D", d, 1.0, 2.0, 0.5, r.random() * 90 / 7, 10))
    rows += [("ZERO", "D", 20261124, 1.0, 1.0, 1.0, 0.0, 1), ("OLD", "D", 20260101, 1.0, 1.0, 1.0, 9.0, 1)]
    conn.executemany("INSERT INTO ohlcv(ticker,tf,ts,o,h,l,c,v) VALUES (?,?,?,?,?,?,?,?)", rows)
    conn.commit()
    monkeypatch.setattr(b, "_conn", lambda: conn)
    monkeypatch.setattr(b, "_door", lambda t, tf, rows: rows)
    assert b.packed_reads_proven()
    return b, conn


SINCE = "SELECT ts,o,h,l,c,v FROM ohlcv WHERE ticker=? AND tf=? AND ts>? ORDER BY ts ASC"
BEFORE = ("SELECT ts,o,h,l,c,v FROM (SELECT ts,o,h,l,c,v FROM ohlcv WHERE ticker=? AND tf=? AND ts<=? "
          "ORDER BY ts DESC LIMIT ?) ORDER BY ts ASC")


@pytest.mark.parametrize("contended", [False, True])
def test_since_and_before_are_the_row_readers_rows(store, monkeypatch, contended):
    b, conn = store
    if contended:
        monkeypatch.setattr(b, "_rows_while_fast", lambda cur, clock=None: None)
    for cut in (0, 1_700_000_000, 1_700_000_000 + 300 * 700, 1_700_000_000 + 300 * 1499, 1_800_000_000):
        assert _bits(b.get_bars_since("nvda", "5", cut)) == _bits(conn.execute(SINCE, ("NVDA", "5", cut)).fetchall())
        for n in (1, 511, 512, 513, 5000):
            assert (_bits(b.get_bars_before("NVDA", "5", n, cut))
                    == _bits(conn.execute(BEFORE, ("NVDA", "5", cut, n)).fetchall()))


def test_a_contended_read_takes_a_few_steps_not_one_per_row(store, monkeypatch):
    b, conn = store
    monkeypatch.setattr(b, "_rows_while_fast", lambda cur, clock=None: None)
    handed = []
    real = b._unpack
    monkeypatch.setattr(b, "_unpack", lambda res: real(handed.append(1) or r for r in res))
    assert len(b.get_bars_since("NVDA", "5", 0)) == 1500
    assert len(handed) == 3                                # 1,500 rows, 512 to a step


def test_a_value_the_steps_cannot_carry_comes_from_the_rows(store, monkeypatch):
    b, conn = store
    conn.execute("INSERT INTO ohlcv(ticker,tf,ts,o,h,l,c,v) VALUES ('ODD','5',5,1.5,2.5,0.5,1.5,10.5)")   # a part share
    monkeypatch.setattr(b, "_rows_while_fast", lambda cur, clock=None: None)
    assert b.get_bars_since("ODD", "5", 0) == [(5, 1.5, 2.5, 0.5, 1.5, 10.5)]


def test_each_tickers_nearest_close(store, monkeypatch):
    b, conn = store
    args = (20261124, 20261116)
    want: dict = {}
    for t, ts, c in conn.execute(b._NEAR_ROWS_SQL + " ORDER BY ts", args):
        want[t] = c
    assert len(want) > 1024 and "ZERO" not in want and "OLD" not in want
    got = b.closes_near_date(*args)
    assert {k: struct.pack("<d", v) for k, v in got.items()} == {k: struct.pack("<d", v) for k, v in want.items()}
    steps = list(conn.execute(b._NEAR_SQL, (b._PACK_CHUNK_ROWS, *args)))
    assert len(steps) <= 3 and all(s[1] == 1 for s in steps)
    monkeypatch.setenv("BARS_PACKED_READS", "0")
    assert b.closes_near_date(*args) == got
    assert b.closes_near_date(20200101, 20191220) == {}


def test_one_metric_of_a_session_is_what_decoding_every_minute_gives(tmp_path, monkeypatch):
    from api.services import breadth_minute_bars as m
    monkeypatch.setattr(m, "_db_path", lambda: str(tmp_path / "minutes.db"))
    day = "2026-12-23"
    bars = [{"adv": [1, 5.25, -2, 3], "pct": [30.1, 30.2, 29.9, 30.0]}, {"pct": [30.0, 35.4, 27.2, 33.3]}, {"adv": None},
            {"adv": [2, 2.5]}, {"adv": [3, 9.125, 2, 1e3], "pct": [33.3, 33.4, 33.2, 33.25]}]
    with m._conn() as c:
        c.executemany("INSERT INTO breadth_minute_bar(universe, minute, session_date, bars, updated_at) VALUES (?,?,?,?,?)",
                      [("us", 60 * i, day, json.dumps(x), 1.0) for i, x in reversed(list(enumerate(bars)))])
    whole = m.session_ohlc("us", day)
    assert whole == {"adv": (1, 9.125, -2, 1e3, 2), "pct": (30.1, 35.4, 27.2, 33.25, 3)}
    monkeypatch.setattr(m, "_rows", lambda *a, **k: pytest.fail("one metric never decodes the whole rows"))
    for k in ("adv", "pct"):
        assert m.session_ohlc("us", day, [k]) == {k: whole[k]}
    assert m.session_ohlc("us", day, ["none"]) == {} and m.session_ohlc("us", "2026-12-22", ["adv"]) == {}


def test_a_session_with_an_unreadable_minute_still_answers(tmp_path, monkeypatch):
    from api.services import breadth_minute_bars as m
    monkeypatch.setattr(m, "_db_path", lambda: str(tmp_path / "minutes.db"))
    with m._conn() as c:
        c.executemany("INSERT INTO breadth_minute_bar(universe, minute, session_date, bars, updated_at) VALUES (?,?,?,?,?)",
                      [("us", 0, "2026-12-23", '{"adv": [1, 2, 0, 1]}', 1.0), ("us", 60, "2026-12-23", "{torn", 1.0)])
    assert m.session_ohlc("us", "2026-12-23", ["adv"]) == {"adv": (1, 2, 0, 1, 1)}


def test_the_ledger_pages_in_order_and_once_each(monkeypatch):
    from api.services.trade_exchange_news import integrity
    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE deliveries (event_id TEXT PRIMARY KEY, journaled INTEGER, record_json TEXT)")
    ids = [f"{i:06d}-x" for i in range(11_000)]
    conn.executemany("INSERT INTO deliveries VALUES (?,?,?)",
                     [(e, i % 2, None if i % 3 else "{}") for i, e in reversed(list(enumerate(ids)))])
    store = type("S", (), {"_conn": lambda self: conn})()
    assert list(integrity._ledger_ids(store)) == [(e, i % 2, i % 3 == 0) for i, e in enumerate(ids)]
