"""A delta never puts a bad print back (2026-12-10): where the worker's bar has more volume, ours still stays if theirs has
our open and close and only a longer wick, or if the spike repair changed it."""
from __future__ import annotations

import re
import sqlite3
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import data_sync, spike_repair

T = int(datetime(2026, 12, 7, 11, 30, tzinfo=ZoneInfo("America/New_York")).timestamp())
OURS = (130.9, 130.99, 130.08, 130.08, 3884904)                   # NVDA, 5m
THEIRS = (130.9, 131.655, 130.08, 130.08, 3889526)                # ...with the print the vendor still holds
STEP = {"1": 60, "5": 300, "15": 900, "30": 1800, "60": 3600}


@pytest.fixture
def stores(tmp_path):
    local, snap = tmp_path / "bars.db", tmp_path / "delta.db"

    def put(path, rows):
        c = sqlite3.connect(path)
        c.execute("CREATE TABLE IF NOT EXISTS ohlcv (ticker TEXT NOT NULL, tf TEXT NOT NULL, ts INTEGER NOT NULL, o REAL, "
                  "h REAL, l REAL, c REAL, v INTEGER, PRIMARY KEY (ticker, tf, ts))")
        c.executemany("INSERT INTO ohlcv VALUES ('NVDA', ?, ?, ?, ?, ?, ?, ?)", rows)
        c.commit()
        c.close()

    def merge(ours, theirs, tf="5", keys=None):
        """Our bar at T and theirs, both stores the same on each side of it. Our bar afterwards, and what was counted."""
        same = [(tf, T + i * STEP[tf], *OURS) for i in (-3, -2, -1, 1, 2)]
        put(local, [*same, (tf, T, *ours)])
        put(snap, [*same, (tf, T, *theirs)])
        if keys is not None:
            c = sqlite3.connect(local)
            spike_repair._ensure_keys(c)
            c.executemany("INSERT INTO spike_repaired_keys VALUES (?, ?, ?, 20261207, 0)", keys)
            c.commit()
            c.close()
        n = data_sync._merge_ohlcv_from(str(snap), local_db=str(local))
        c = sqlite3.connect(local)
        got = tuple(c.execute("SELECT o, h, l, c, v FROM ohlcv WHERE tf=? AND ts=?", (tf, T)).fetchone())
        rev = c.execute("SELECT COUNT(*) FROM series_meta").fetchone()[0] if c.execute(
            "SELECT 1 FROM sqlite_master WHERE name='series_meta'").fetchone() else 0
        c.close()
        return got, n, rev
    return merge


@pytest.mark.parametrize("theirs, taken", [
    (THEIRS, False),
    ((130.9, 130.99, 129.0, 130.08, 3889526), False),             # the other way
    ((130.9, 131.655, 129.0, 130.08, 9999999), False),            # whatever the volume
    ((130.90001, 131.655, 130.08, 130.08, 3889526), False),       # (the same open, to four decimals)
    ((130.9, 130.99, 130.08, 130.08, 3889526), True),             # the same prices and more volume
    ((130.9, 130.95, 130.08, 130.08, 3889526), True),             # a shorter wick
    ((130.9, 130.99, 130.08, 130.5, 3889526), True),              # it closed elsewhere: ours was cut short
    ((130.5, 130.99, 130.08, 130.08, 3889526), True),
    ((130.9, 131.655, 130.08, 131.0, 3889526), True),
    ((130.9, 131.655, 130.08, 131.0, 3884904), False),            # no more volume: never, as before
])
def test_a_longer_wick_alone_is_not_taken(stores, theirs, taken):
    got, n, rev = stores(OURS, theirs)
    assert got == (theirs if taken else OURS) and n == int(taken) and rev == int(taken)


@pytest.mark.parametrize("ours", [(None, 130.99, 130.08, 130.08, 1), (130.9, None, 130.08, 130.08, 1)])
def test_a_row_of_ours_without_its_prices_is_replaced(stores, ours):
    assert stores(ours, THEIRS)[0] == THEIRS


OTHER = (130.9, 131.655, 130.08, 131.0, 3889526)                  # more volume, another close: taken, but for a repair


@pytest.mark.parametrize("tf, key, kept", [
    ("5", ("NVDA", "5", T), True), ("1", ("NVDA", "1", T), True),
    ("5", ("NVDA", "1", T + 240), True), ("15", ("NVDA", "5", T + 600), True), ("30", ("NVDA", "15", T + 900), True),
    ("60", ("NVDA", "1", T + 3540), True), ("60", ("NVDA", "15", T), True),
    ("5", ("NVDA", "5", T + 300), False), ("5", ("NVDA", "1", T - 60), False), ("60", ("NVDA", "1", T + 3600), False),
    ("5", ("NVDA", "15", T), False),                              # (the repair of a longer bar says nothing of this one)
    ("5", ("AMD", "5", T), False),
])
def test_a_bar_the_spike_repair_changed_is_kept(stores, tf, key, kept):
    assert stores(OURS, OTHER, tf, [key])[0] == (OURS if kept else OTHER)


def test_a_store_without_the_repairs_record_merges_as_before(stores):
    assert stores(OURS, OTHER)[0] == OTHER


def test_what_is_kept_is_no_change_of_history(stores, monkeypatch):
    """The rows a merge is judged by are the rows it writes (`_MERGE_HISTORY_SQL`)."""
    from api.services import bars_sqlite
    judged = []
    monkeypatch.setattr(bars_sqlite, "_history_keys", lambda conn, tf, rows: judged.extend(rows) or {})
    stores(OURS, THEIRS)
    assert judged == []


def test_and_what_is_taken_is(stores, monkeypatch):
    from api.services import bars_sqlite
    judged = []
    monkeypatch.setattr(bars_sqlite, "_history_keys", lambda conn, tf, rows: judged.extend(rows) or {})
    stores(OURS, OTHER)
    assert [r[2] for r in judged] == [T]


@pytest.mark.parametrize("recorded", [True, False])
def test_every_statement_stays_a_seek(recorded):
    c = sqlite3.connect(":memory:")
    c.execute("ATTACH ':memory:' AS snap")
    for db in ("main", "snap"):
        c.execute(f"CREATE TABLE {db}.ohlcv (ticker TEXT NOT NULL, tf TEXT NOT NULL, ts INTEGER NOT NULL, o REAL, h REAL, "
                  "l REAL, c REAL, v INTEGER, PRIMARY KEY (ticker, tf, ts))")
    if recorded:
        spike_repair._ensure_keys(c)
    data_sync._ensure_spike_keys(c)
    for sql in (data_sync._MERGE_CORRECT_SQL, data_sync._MERGE_HISTORY_SQL):
        plan = [r[3] for r in c.execute("EXPLAIN QUERY PLAN " + sql, (0,) * sql.count("?"))]
        assert not any(re.match(r"SCAN\b", p) for p in plan), plan
        if recorded:
            assert any("spike_repaired_keys" in p or re.match(r"SEARCH (k|spike)", p) for p in plan), plan



@pytest.mark.parametrize("tf, keys", [("D", (20261201, 20261202, 20261203, 20261204, 20261207)),
                                      ("W", (20261109, 20261116, 20261123, 20261130, 20261207)),
                                      ("M", (20260801, 20260901, 20261001, 20261101, 20261201))])
def test_the_wick_rule_never_reaches_a_daily_bar_or_a_weekly_or_monthly_period_in_progress(tmp_path, tf, keys):
    """(review of #4734) the rule is intraday: a D row and the W / M period IN PROGRESS (here the newest key) are never
    corrected by a merge (only an `interior`, intraday, merge runs this correction; a COMPLETED W / M row has its own,
    #4763, never the tail's), so a longer wick there is neither kept nor taken by it. Pinned: were a correction ever
    widened to a D row or a period in progress, this fails and the rule must be limited in the SQL."""
    local, snap = tmp_path / "bars.db", tmp_path / "delta.db"
    for path, last in ((local, OURS), (snap, THEIRS)):
        c = sqlite3.connect(path)
        c.execute("CREATE TABLE ohlcv (ticker TEXT NOT NULL, tf TEXT NOT NULL, ts INTEGER NOT NULL, o REAL, h REAL, "
                  "l REAL, c REAL, v INTEGER, PRIMARY KEY (ticker, tf, ts))")
        c.executemany("INSERT INTO ohlcv VALUES ('NVDA', ?, ?, ?, ?, ?, ?, ?)",
                      [(tf, k, *OURS) for k in keys[:-1]] + [(tf, keys[-1], *last)])
        c.commit()
        c.close()
    data_sync._merge_ohlcv_from(str(snap), local_db=str(local))
    c = sqlite3.connect(local)
    got = tuple(c.execute("SELECT o, h, l, c, v FROM ohlcv WHERE tf=? AND ts=?", (tf, keys[-1])).fetchone())
    c.close()
    assert got == OURS
    assert tf not in data_sync._MERGE_INTRADAY_TFS
