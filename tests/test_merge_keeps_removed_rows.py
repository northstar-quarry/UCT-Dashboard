"""A row this store REMOVED on purpose is not put back by a snapshot that still holds it (2026-12-24).

THE SEQUENCE, measured on production (read only, 2026-12-24). Each server's phantom pass removes its OWN store's rows
(`bars_daily_phantom`, "WHERE / WHEN"). On 2026-12-21 bars-api removed PSNL's flat W 2026-12-11 and M 2026-12-01 at
22:28:02Z; the worker removed the same rows at 23:34:24Z. A snapshot the worker shipped while it still held them was
merged into bars-api, whose W / M revs moved at 2026-12-22 00:46:30Z, and both rows were back, equal to the removed
pre-images: 44 W, 11 M and 1 D removed rows on bars-api that day (`daily_phantom_undo`, undone IS NULL, the same image
in `ohlcv`). The merge's forward add (`_MERGE_ADD_SQL`, every snapshot row above our newest one) and its hole fill
inside the intraday heal window cannot tell "we never had it" from "we removed it". A delta carries W / M for 45 days
and D for 10, and a base carries everything, so the re-add needs no unlucky timing: any removal the producer has not
made yet comes back. The D rows of PSNL (12-01..12-10) stayed out only because the 12-21 deltas' D window started 12-11.

THE FIX (DATA_SYNC_MERGE_TOMBSTONES_ENABLED, dark): the merge reads the store's own removal logs
(`daily_phantom_undo` rows that deleted a row and are not undone, `junk_remove_undo`) inside each chunk's transaction
and does not add a snapshot row EQUAL to a removed pre-image. A different row at that key (new information) still
lands; an undone removal no longer blocks anything.
"""
from __future__ import annotations

import sqlite3

import pytest

from api.services import bars_daily_phantom as ph
from api.services import bars_junk_remove as jr
from api.services import bars_live_store as bls
from api.services import data_sync

FLAG = "DATA_SYNC_MERGE_TOMBSTONES_ENABLED"
FLAT = (15.27, 15.27, 15.27, 15.27, 0)
WEEK = (14.68, 15.29, 14.68, 15.27, 3744241)
NIGHT = 20261221


@pytest.fixture
def store(tmp_path, monkeypatch):
    from api.services import bars_sqlite as sq
    from api.services import intraday_split_heal
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / "bars.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv(FLAG, raising=False)
    monkeypatch.setattr(intraday_split_heal, "declared_splits_cached", lambda t: [])
    monkeypatch.setattr(intraday_split_heal, "_invalidate_served_caches", lambda s, tfs: None)
    monkeypatch.setattr("api.services.bars_daily_holes._moved", lambda *a, **k: None)
    monkeypatch.setattr(jr, "PAUSE_S", 0)
    sq.bump_db_epoch()
    sq.init_db()
    bls._reset_for_tests()
    c = sq._conn()
    c.executemany("INSERT INTO ohlcv (ticker, tf, ts, o, h, l, c, v) VALUES ('PSNL', ?, ?, ?, ?, ?, ?, ?)",
                  [("W", 20261127, 15.04, 15.39, 13.17, 14.72, 12318943), ("W", 20261204, *WEEK),
                   ("W", 20261211, *FLAT), ("M", 20261101, 15.92, 16.07, 13.17, 15.27, 57152933),
                   ("M", 20261201, *FLAT)])
    c.commit()
    yield sq
    sq.bump_db_epoch()


def _snapshot(sq, path) -> str:
    """The producer's store as it ships it: a copy of what it holds NOW."""
    src, dst = sqlite3.connect(sq._DB_PATH), sqlite3.connect(path)
    src.backup(dst)
    src.close()
    dst.close()
    return str(path)


def _rows(sq, tf, sym="PSNL") -> dict:
    c = sqlite3.connect(sq._DB_PATH)
    try:
        return {r[0]: tuple(r[1:]) for r in c.execute(
            "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? ORDER BY ts", (sym, tf))}
    finally:
        c.close()


def _remove_lone_flat(sym="PSNL"):
    """This store's phantom pass removes the lone flat W 12-11 and M 12-01 (its real write, `remove`)."""
    plan = {"W": [(20261211, (20261211, *FLAT), None)], "M": [(20261201, (20261201, *FLAT), None)]}
    assert ph.remove(sym, NIGHT, {}, plan) is True


def _merge(snap, sq, how):
    return data_sync._merge_ohlcv_from(snap, local_db=sq._DB_PATH, skip_unchanged=(how == "delta"))


# ── the race, on today's code (switch off) ─────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("how", ["delta", "base"])
def test_off_a_snapshot_taken_before_our_removal_puts_the_removed_rows_back(store, tmp_path, how):
    snap = _snapshot(store, tmp_path / "delta.db")       # T0: the producer still holds both rows
    _remove_lone_flat()                                   # T1: this store removes them (logged)
    assert 20261211 not in _rows(store, "W") and 20261201 not in _rows(store, "M")
    _merge(snap, store, how)                              # T2: the producer's T0 snapshot lands here
    assert _rows(store, "W")[20261211] == FLAT            # the phantom is back: PSNL on bars-api, 2026-12-22
    assert _rows(store, "M")[20261201] == FLAT


# ── the fix (switch on) ────────────────────────────────────────────────────────────────────────────────────────────


@pytest.fixture
def on(monkeypatch):
    monkeypatch.setenv(FLAG, "1")


@pytest.mark.parametrize("how", ["delta", "base"])
def test_on_a_removed_row_stays_removed_and_nothing_moves(store, tmp_path, on, how):
    snap = _snapshot(store, tmp_path / "delta.db")
    _remove_lone_flat()
    w_meta, m_meta = store.series_meta("PSNL", "W"), store.series_meta("PSNL", "M")
    assert _merge(snap, store, how) == 0
    assert 20261211 not in _rows(store, "W") and 20261201 not in _rows(store, "M")
    assert _rows(store, "W")[20261204] == WEEK
    assert store.series_meta("PSNL", "W") == w_meta and store.series_meta("PSNL", "M") == m_meta   # no rev for nothing


def test_on_a_different_row_at_a_removed_key_is_new_information_and_lands(store, tmp_path, on):
    _remove_lone_flat()
    traded = (15.30, 15.60, 15.10, 15.50, 120000)
    c = sqlite3.connect(tmp_path / "theirs.db")
    c.execute("CREATE TABLE ohlcv (ticker TEXT NOT NULL, tf TEXT NOT NULL, ts INTEGER NOT NULL, o REAL, h REAL, "
              "l REAL, c REAL, v INTEGER, PRIMARY KEY (ticker, tf, ts))")
    c.executemany("INSERT INTO ohlcv VALUES ('PSNL', ?, ?, ?, ?, ?, ?, ?)",
                  [("W", 20261204, *WEEK), ("W", 20261211, *traded), ("M", 20261201, *FLAT[:4], 1)])
    c.commit()
    c.close()
    _merge(str(tmp_path / "theirs.db"), store, "delta")
    assert _rows(store, "W")[20261211] == traded
    assert _rows(store, "M")[20261201] == (*FLAT[:4], 1)             # one share differs: not the removed image


def test_on_an_undone_removal_blocks_nothing(store, tmp_path, on):
    snap = _snapshot(store, tmp_path / "delta.db")
    _remove_lone_flat()
    assert ph.undo(NIGHT, ("PSNL",))["restored"] == 2
    c = store._conn()
    c.execute("DELETE FROM ohlcv WHERE ticker='PSNL' AND tf='W' AND ts=20261211")   # gone again, by no logged pass
    c.commit()
    _merge(snap, store, "delta")
    assert _rows(store, "W")[20261211] == FLAT


def test_on_only_a_removal_counts_not_a_rewrite(store, tmp_path, on):
    """A W / M row the pass REWROTE (po set) is no tombstone: its key holds the post-image, and a snapshot row equal to
    the pre-image of a rewrite lands where the key is free again."""
    snap = _snapshot(store, tmp_path / "delta.db")
    c = store._conn()
    c.execute(ph._UNDO_DDL)
    c.execute("INSERT INTO daily_phantom_undo VALUES (?, 'PSNL', 'W', 20261211, ?, ?, ?, ?, ?, 1, 1, 1, 1, 1, 0, NULL)",
              (NIGHT, *FLAT))
    c.execute("DELETE FROM ohlcv WHERE ticker='PSNL' AND tf='W' AND ts=20261211")
    c.commit()
    _merge(snap, store, "delta")
    assert _rows(store, "W")[20261211] == FLAT


def test_on_a_removal_made_while_the_merge_runs_is_honoured(store, tmp_path, on, monkeypatch):
    """The removal logs are read inside each chunk's transaction, not once when the merge starts: the phantom pass does
    not wait for a merge (`bars_daily_holes.quiet`), so it can land between two chunks."""
    c = store._conn()
    c.execute("INSERT INTO ohlcv (ticker, tf, ts, o, h, l, c, v) VALUES ('AAAA', 'W', 20261211, 9, 9.5, 8.5, 9.2, 5)")
    c.commit()
    snap = _snapshot(store, tmp_path / "delta.db")
    c.execute("DELETE FROM ohlcv WHERE ticker='AAAA'")
    c.execute("DELETE FROM ohlcv WHERE ticker='PSNL' AND ((tf='W' AND ts=20261211) OR (tf='M' AND ts=20261201))")
    c.commit()                                            # both missing here; the snapshot holds both
    monkeypatch.setattr(data_sync, "_MERGE_CHUNK_PAIRS", 1)
    order = []
    real = data_sync._merge_pair
    monkeypatch.setattr(data_sync, "_merge_pair", lambda conn, t, tf: order.append((t, tf)) or real(conn, t, tf))
    done = []

    def nap(s):
        if not done and ("AAAA", "W") in order:          # after AAAA's chunk committed, before PSNL's: the pass runs
            done.append(1)
            store._conn().execute("INSERT INTO ohlcv (ticker, tf, ts, o, h, l, c, v) VALUES "
                                  "('PSNL', 'W', 20261211, 15.27, 15.27, 15.27, 15.27, 0), "
                                  "('PSNL', 'M', 20261201, 15.27, 15.27, 15.27, 15.27, 0)")
            store._conn().commit()
            _remove_lone_flat()
    monkeypatch.setattr(data_sync.time, "sleep", nap)
    data_sync._merge_ohlcv_from(snap, local_db=store._DB_PATH,
                                pairs=[("AAAA", "W"), ("PSNL", "W"), ("PSNL", "M")])
    assert done and order.index(("AAAA", "W")) < order.index(("PSNL", "W"))
    assert _rows(store, "W", "AAAA")[20261211] == (9, 9.5, 8.5, 9.2, 5)
    assert 20261211 not in _rows(store, "W") and 20261201 not in _rows(store, "M")


def test_on_an_intraday_row_the_junk_pass_removed_is_not_filled_back_as_a_hole(store, tmp_path, on):
    """Inside the heal window the merge fills holes (`interior`): a removed bad print is a hole to it."""
    import time as _t
    base = (int(_t.time()) // 86400 - 2) * 86400 + 14 * 3600 + 30 * 60      # two days ago, 14:30Z (in session)
    keys = [base + 300 * i for i in range(12)]
    bad = keys[6]
    c = store._conn()
    c.executemany("INSERT INTO ohlcv (ticker, tf, ts, o, h, l, c, v) VALUES ('ZZZ', '5', ?, 10, 10.2, 9.9, 10.1, 100)",
                  [(k,) for k in keys])
    c.execute("UPDATE ohlcv SET h=55 WHERE ticker='ZZZ' AND tf='5' AND ts=?", (bad,))
    c.commit()
    snap = _snapshot(store, tmp_path / "delta.db")
    assert jr.remove_series("ZZZ", "5", NIGHT, [(bad, (10, 55, 9.9, 10.1, 100), "spike")]) == (1, 0)
    assert bad not in _rows(store, "5", "ZZZ")
    _merge(snap, store, "base")
    assert bad not in _rows(store, "5", "ZZZ") and len(_rows(store, "5", "ZZZ")) == 11


def test_off_the_same_intraday_hole_is_filled_back(store, tmp_path):
    import time as _t
    base = (int(_t.time()) // 86400 - 2) * 86400 + 14 * 3600 + 30 * 60
    keys = [base + 300 * i for i in range(12)]
    c = store._conn()
    c.executemany("INSERT INTO ohlcv (ticker, tf, ts, o, h, l, c, v) VALUES ('ZZZ', '5', ?, 10, 10.2, 9.9, 10.1, 100)",
                  [(k,) for k in keys])
    c.commit()
    snap = _snapshot(store, tmp_path / "delta.db")
    assert jr.remove_series("ZZZ", "5", NIGHT, [(keys[6], (10, 10.2, 9.9, 10.1, 100), "spike")]) == (1, 0)
    _merge(snap, store, "base")
    assert keys[6] in _rows(store, "5", "ZZZ")


def test_the_switch_reads_one_and_only_one(monkeypatch):
    for v, want in (("1", True), ("0", False), ("", False), ("true", False), (None, False)):
        if v is None:
            monkeypatch.delenv(FLAG, raising=False)
        else:
            monkeypatch.setenv(FLAG, v)
        assert data_sync.merge_tombstones_on() is want


def test_the_check_is_an_index_seek_not_a_scan(store, tmp_path, on):
    _remove_lone_flat()
    store._conn().execute(jr._UNDO_DDL)
    store._conn().commit()
    snap = _snapshot(store, tmp_path / "delta.db")
    c = sqlite3.connect(store._DB_PATH)
    c.execute("ATTACH DATABASE ? AS snap", (snap,))
    data_sync._ensure_old_grid_fn(c)
    data_sync._ensure_spike_keys(c)
    plan = " | ".join(r[3] for r in c.execute("EXPLAIN QUERY PLAN " + data_sync._MERGE_ADD_SQL, ("PSNL", "W", 0)))
    c.close()
    for t in ("daily_phantom_undo", "junk_remove_undo"):
        assert f"SEARCH main.{t} USING INDEX {t}_key (ticker=? AND tf=? AND ts=?)" in plan, plan
    assert "SCAN daily_phantom_undo" not in plan and "SCAN junk_remove_undo" not in plan, plan


def test_on_a_removed_row_is_not_among_the_rows_the_merge_is_judged_by(store, tmp_path, on):
    """`_MERGE_HISTORY_SQL` names the rows the merge writes below our tail (what history_rev is raised for): a removed
    row it will not write is not one of them, and a plain hole beside it still is."""
    import time as _t
    base = (int(_t.time()) // 86400 - 2) * 86400 + 14 * 3600 + 30 * 60
    keys = [base + 300 * i for i in range(12)]
    c = store._conn()
    c.executemany("INSERT INTO ohlcv (ticker, tf, ts, o, h, l, c, v) VALUES ('ZZZ', '5', ?, 10, 10.2, 9.9, 10.1, 100)",
                  [(k,) for k in keys])
    c.commit()
    snap = _snapshot(store, tmp_path / "delta.db")
    assert jr.remove_series("ZZZ", "5", NIGHT, [(keys[6], (10, 10.2, 9.9, 10.1, 100), "spike")]) == (1, 0)
    c.execute("DELETE FROM ohlcv WHERE ticker='ZZZ' AND tf='5' AND ts=?", (keys[4],))     # a plain hole
    c.commit()
    m = sqlite3.connect(store._DB_PATH)
    m.execute("ATTACH DATABASE ? AS snap", (snap,))
    data_sync._ensure_spike_keys(m)
    got = [r[2] for r in m.execute(data_sync._MERGE_HISTORY_SQL, ("ZZZ", "5", 0, keys[-1], "ZZZ", "5", 0, keys[-1]))]
    m.close()
    assert got == [keys[4]]


@pytest.mark.parametrize("field", [None, 0, 1, 2, 3, 4])
def test_on_one_field_different_from_the_removed_image_is_a_different_row(store, tmp_path, on, field):
    """Each of o, h, l, c, v alone decides (prices to 4 places): a row equal on the other four is not the removed one."""
    assert ph.remove("PSNL", NIGHT, {}, {"W": [(20261204, (20261204, *WEEK), None),
                                               (20261211, (20261211, *FLAT), None)]}) is True
    theirs = list(WEEK)
    if field is not None:                                                  # None: the removed image itself
        theirs[field] += (0.0001, 0.0001, -0.0001, 0.0001, 1)[field]      # still a possible bar
    c = sqlite3.connect(tmp_path / "theirs.db")
    c.execute("CREATE TABLE ohlcv (ticker TEXT NOT NULL, tf TEXT NOT NULL, ts INTEGER NOT NULL, o REAL, h REAL, "
              "l REAL, c REAL, v INTEGER, PRIMARY KEY (ticker, tf, ts))")
    c.execute("INSERT INTO ohlcv VALUES ('PSNL', 'W', 20261204, ?, ?, ?, ?, ?)", theirs)
    c.commit()
    c.close()
    _merge(str(tmp_path / "theirs.db"), store, "delta")
    if field is None:
        assert 20261204 not in _rows(store, "W")
    else:
        assert _rows(store, "W")[20261204] == pytest.approx(tuple(theirs))
