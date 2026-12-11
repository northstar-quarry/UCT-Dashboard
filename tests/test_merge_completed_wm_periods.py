"""The R2 merge corrects a COMPLETED W/M row that first arrived partial (2026-12-11).

Only the intraday tfs were ever corrected in place, so RVTY's week of 2026-11-27 stayed on bars-api as its 11-23 daily
row (o 152.53 h 154.785 l 150.71 c 151.29 v 970,620; the week traded 3,344,077) and DIVA's November month with 57,667 of
344,979 shares. The snapshot's row now replaces ours when the period is complete, recent, and theirs is more of the SAME
trading (more volume, a range containing ours, the same open); a row on another price basis never wins.
"""
from __future__ import annotations

import re
import sqlite3

import pytest

from api.services import data_sync

FROZEN = (152.53, 154.785, 150.71, 151.29, 970620)                 # RVTY 11-23's daily row, stored as the week
WEEK = (152.53, 158.40, 149.02, 156.10, 3344077)                     # the whole week (synthetic prices around it)
WEEKS = [20261002, 20261009, 20261016, 20261023, 20261030, 20261106, 20261113, 20261120, 20261127, 20261204, 20261211]
OTHER = (150.0, 160.0, 140.0, 155.0, 2000000)


def _db(path, tf, rows):
    c = sqlite3.connect(path)
    c.execute("CREATE TABLE IF NOT EXISTS ohlcv (ticker TEXT NOT NULL, tf TEXT NOT NULL, ts INTEGER NOT NULL, o REAL, "
              "h REAL, l REAL, c REAL, v INTEGER, PRIMARY KEY (ticker, tf, ts))")
    c.executemany("INSERT OR REPLACE INTO ohlcv VALUES ('RVTY', ?, ?, ?, ?, ?, ?, ?)", [(tf, k, *r) for k, r in rows])
    c.commit()
    c.close()


@pytest.fixture
def merge(tmp_path, monkeypatch):
    from api.services import intraday_split_heal
    monkeypatch.setattr(intraday_split_heal, "declared_splits_cached", lambda t: [])

    def go(tf, ours: dict, theirs: dict, keys):
        local, snap = str(tmp_path / "bars.db"), str(tmp_path / "delta.db")
        _db(local, tf, [(k, ours.get(k, OTHER)) for k in keys])
        _db(snap, tf, [(k, theirs.get(k, OTHER)) for k in keys])
        n = data_sync._merge_ohlcv_from(snap, local_db=local)
        c = sqlite3.connect(local)
        got = {r[0]: tuple(r[1:]) for r in c.execute("SELECT ts, o, h, l, c, v FROM ohlcv WHERE tf=?", (tf,))}
        c.close()
        return got, n
    return go


def test_a_frozen_completed_week_takes_the_snapshots_whole_week(merge):
    got, n = merge("W", {20261127: FROZEN}, {20261127: WEEK}, WEEKS)
    assert got[20261127] == WEEK and n == 1


def test_a_frozen_completed_month_takes_the_snapshots_whole_month(merge):
    months = [20260901, 20261001, 20261101, 20261201]
    frozen, month = (24.0, 24.5, 23.6, 24.2, 57667), (24.0, 26.1, 22.9, 25.4, 344979)       # DIVA 2026-11
    got, n = merge("M", {20261101: frozen}, {20261101: month}, months)
    assert got[20261101] == month and n == 1


def test_the_period_in_progress_keeps_the_forward_rule(merge):
    tail = (150.0, 152.0, 149.0, 151.0, 100)
    got, n = merge("W", {20261211: tail}, {20261211: OTHER}, WEEKS)
    assert got[20261211] == tail and n == 0


@pytest.mark.parametrize("theirs, why", [
    (tuple(x * 2 for x in WEEK[:4]) + (WEEK[4],), "another basis: a 2:1 split's old prices"),
    (tuple(x * 0.5 for x in WEEK[:4]) + (WEEK[4],), "another basis: a reverse split"),
    (tuple(x * 1.5 for x in WEEK[:4]) + (WEEK[4],), "another basis: a 3:2 split"),
    ((152.53 * 1.03, 158.40, 149.02, 156.10, 3344077), "another open"),
    ((152.53, 154.0, 149.02, 156.10, 3344077), "a range that does not contain ours (high)"),
    ((152.53, 158.40, 150.9, 156.10, 3344077), "a range that does not contain ours (low)"),
    ((152.53, 158.40, 149.02, 156.10, 970620), "no more volume"),
    ((152.53, 158.40, 149.02, 151.29, 3344077), "our open and close, only a longer wick (a bad print)"),
    ((152.53, 158.40, float("nan"), 156.10, 3344077), "an impossible bar"),
])
def test_a_snapshot_row_that_is_not_more_of_the_same_trading_never_wins(merge, theirs, why):
    got, n = merge("W", {20261127: FROZEN}, {20261127: theirs}, WEEKS)
    assert got[20261127] == FROZEN and n == 0, why


def test_only_the_recent_completed_periods(merge):
    """As far back as the serve path re-derives (bars_fetch `_WM_BACK_PERIODS`): eight weeks behind the tail."""
    got, n = merge("W", {20261009: FROZEN, 20261016: FROZEN}, {20261009: WEEK, 20261016: WEEK}, WEEKS)
    assert got[20261009] == FROZEN, "nine weeks behind the tail"
    assert got[20261016] == WEEK and n == 1, "eight"


def test_a_declared_split_near_the_window_corrects_nothing(merge, monkeypatch):
    from api.services import intraday_split_heal
    monkeypatch.setattr(intraday_split_heal, "declared_splits_cached", lambda t: [("2026-11-20", 2.0)])
    got, n = merge("W", {20261127: FROZEN}, {20261127: WEEK}, WEEKS)
    assert got[20261127] == FROZEN and n == 0


def test_the_correction_moves_history_rev(merge, tmp_path):
    got, n = merge("W", {20261127: FROZEN}, {20261127: FROZEN}, WEEKS)
    assert n == 0 and _hrev(tmp_path) == 0, "CONTROL: nothing merged, nothing moved"
    got, n = merge("W", {20261127: FROZEN}, {20261127: WEEK}, WEEKS)
    assert got[20261127] == WEEK and n == 1 and _hrev(tmp_path) > 0, "a held week changed: clients re-read it"


def _hrev(tmp_path):
    c = sqlite3.connect(tmp_path / "bars.db")
    try:
        r = c.execute("SELECT history_rev FROM series_meta WHERE ticker='RVTY' AND tf='W'").fetchone()
    except sqlite3.OperationalError:
        r = None
    c.close()
    return int(r[0]) if r and r[0] is not None else 0


def test_the_period_correction_is_a_primary_key_seek():
    c = sqlite3.connect(":memory:")
    c.execute("ATTACH ':memory:' AS snap")
    for db in ("main", "snap"):
        c.execute(f"CREATE TABLE {db}.ohlcv (ticker TEXT NOT NULL, tf TEXT NOT NULL, ts INTEGER NOT NULL, o REAL, h REAL, "
                  "l REAL, c REAL, v INTEGER, PRIMARY KEY (ticker, tf, ts))")
    plan = [r[3] for r in c.execute("EXPLAIN QUERY PLAN " + data_sync._MERGE_PERIOD_CORRECT_SQL,
                                    ("A", "W", 20261002, 20261211, 0.02))]
    assert not any(re.match(r"SCAN\b", p) for p in plan), plan
