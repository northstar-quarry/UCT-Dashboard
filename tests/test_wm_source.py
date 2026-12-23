"""ONE AUTHORITY FOR A COMPLETED W / M PERIOD: THE RESAMPLE OF THE STORE'S OWN DAILY (api/services/wm_source.py).

Pinned, each with the case where it must NOT fire beside the one where it must:
  * the switch: unset / unknown / `stored` changes nothing and starts nothing; `dry` never changes an answer;
  * `derive`: a completed period whose daily is complete and on its basis is served (mode d) as the daily's resample,
    and written once through the overlay's logged write (history moved); never the daily tail's period;
  * the kept classes: `incomplete` (a session missing), `basis` (one ratio), `d-coarser` (2-decimal daily, the row only
    finer), `ahead-volume` (same prices, more volume), `undone` (a key an undo restored);
  * the seed builder's window: replaced in d, as read in stored / dry, its counter told the classes.
A real bars.db in a temp dir; synthetic prices.
"""
from __future__ import annotations

import sqlite3
from datetime import date

import pytest

from api.services import bars_fetch, bars_sqlite, wm_source
from tests.test_bars_wm_from_live_daily import _seed_through, clock, store  # noqa: F401

FRI = date(2026, 11, 27)
OLD = 20260918                     # a completed week far behind the overlay's 8-week window


@pytest.fixture
def sync_jobs(monkeypatch):
    monkeypatch.setattr(bars_fetch, "_bounded_job", lambda key, fn, *a, **k: fn() or True)


def _row(sym, tf, k):
    return bars_sqlite._conn().execute("SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts=?",
                                       (sym, tf, int(k))).fetchone()


def _raw_set(sym, tf, k, **vals):
    c = bars_sqlite._conn()
    c.execute(f"UPDATE ohlcv SET {', '.join(f'{f}=?' for f in vals)} WHERE ticker=? AND tf=? AND ts=?",
              (*vals.values(), sym, tf, int(k)))
    c.commit()


def _writes(sym="AAA", tf="W"):
    try:
        return bars_sqlite._conn().execute("SELECT COUNT(*) FROM wm_rewrite_undo WHERE ticker=? AND tf=?",
                                           (sym, tf)).fetchone()[0]
    except sqlite3.OperationalError:
        return 0


def _seed(monkeypatch, clock):
    clock(2026, 11, 28, 12, 0)                    # Saturday: the stored daily runs through Friday 11-27
    _seed_through("W", FRI, monkeypatch)
    want = _row("AAA", "W", OLD)
    return want


def _read():
    return bars_sqlite.get_bars("AAA", "W", 400), bars_sqlite.get_last_ts("AAA", "D")


# ---------------------------------------------------------------------------------------------------- pure classify

def test_classify_each_class_and_its_negative():
    img = (10.0, 11.0, 9.0, 10.5, 1000)
    dly = [(10.0, 11.0, 9.0, 10.5)]
    assert wm_source.classify(img, img, dly, complete=True) == "same"
    assert wm_source.classify(img, img, dly, complete=False, undone=True) == "same"       # equal beats every doubt
    moved = (10.0, 11.0, 9.0, 10.9, 1000)
    assert wm_source.classify(moved, img, dly, complete=True) == "derive"
    assert wm_source.classify(moved, img, dly, complete=False) == "incomplete"
    assert wm_source.classify(moved, img, dly, complete=True, undone=True) == "undone"
    k = 0.79
    assert wm_source.classify(tuple(x * k for x in img[:4]) + (1263,), img, dly, complete=True) == "basis"
    # NOT basis: one price moved 21%, the others not (no single ratio); nor a ratio inside 1%
    assert wm_source.classify((10.0, 11.0, 9.0, 10.5 * 0.79, 1000), img, dly, complete=True) == "derive"
    assert wm_source.classify(tuple(x * 1.005 for x in img[:4]) + (1000,), img, dly, complete=True) == "derive"
    assert wm_source.classify((10.0, 11.0, 9.0, 10.5, 1001), img, dly, complete=True) == "ahead-volume"
    assert wm_source.classify((10.0, 11.0, 9.0, 10.5, 999), img, dly, complete=True) == "derive"     # the daily has more
    fine = (10.0, 11.0037, 9.0, 10.5, 1000)
    assert wm_source.classify(fine, img, dly, complete=True) == "d-coarser"
    # NOT d-coarser: the daily is 4-decimal (a finer daily wins), or the difference is past the half-cent
    assert wm_source.classify(fine, img, [(10.0, 11.0001, 9.0, 10.5)], complete=True) == "derive"
    assert wm_source.classify((10.0, 11.0137, 9.0, 10.5, 1000), img, dly, complete=True) == "derive"
    # NOT d-coarser: the row is itself 2-decimal (two coarse values differing by a cent)
    assert wm_source.classify((10.0, 11.01, 9.0, 10.5, 1000), img, dly, complete=True) == "derive"


def test_mode_reads_the_switch(monkeypatch):
    monkeypatch.delenv("BARS_WM_SOURCE", raising=False)
    assert wm_source.mode() == "stored"
    for v, want in (("dry", "dry"), (" D ", "d"), ("stored", "stored"), ("1", "stored"), ("on", "stored")):
        monkeypatch.setenv("BARS_WM_SOURCE", v)
        assert wm_source.mode() == want


# ---------------------------------------------------------------------------------------------------- the store

def test_stored_mode_changes_nothing_and_reads_nothing(store, monkeypatch, clock, sync_jobs):
    want = _seed(monkeypatch, clock)
    _raw_set("AAA", "W", OLD, c=want[4] + 1.0)
    monkeypatch.delenv("BARS_WM_SOURCE", raising=False)
    monkeypatch.setattr(wm_source, "plan", lambda *a, **k: (_ for _ in ()).throw(AssertionError("read in stored")))
    rows, d_last = _read()
    assert wm_source.on_read("AAA", "W", rows, d_last) is rows
    assert _writes() == 0


def test_dry_counts_and_never_changes_the_answer(store, monkeypatch, clock, sync_jobs):
    want = _seed(monkeypatch, clock)
    _raw_set("AAA", "W", OLD, c=want[4] + 1.0)
    monkeypatch.setenv("BARS_WM_SOURCE", "dry")
    monkeypatch.setattr(wm_source, "_tally", wm_source._fresh_tally())
    monkeypatch.setattr(wm_source, "_seen", {})
    rows, d_last = _read()
    before = [tuple(r) for r in rows]
    assert wm_source.observe("AAA", "W", rows, d_last, run=lambda f: f()) is True
    assert wm_source.observe("AAA", "W", rows, d_last, run=lambda f: f()) is False     # once per DRY_EVERY_S
    assert [tuple(r) for r in rows] == before and _writes() == 0
    assert wm_source._tally["classes"].get("W:derive") == 1
    assert _row("AAA", "W", OLD)[4] == want[4] + 1.0                                  # the store untouched


def test_d_serves_and_writes_the_daily_resample_of_an_old_completed_week(store, monkeypatch, clock, sync_jobs):
    want = _seed(monkeypatch, clock)
    _raw_set("AAA", "W", OLD, c=want[4] + 1.0, v=want[5] + 77)
    monkeypatch.setenv("BARS_WM_SOURCE", "d")
    rows, d_last = _read()
    assert bars_fetch._wm_completed_only("AAA", "W", rows, d_last, write=False) is None   # the 8-week window misses it
    out = wm_source.on_read("AAA", "W", rows, d_last)
    got = {int(r[0]): tuple(r[:6]) for r in out}
    assert got[OLD] == tuple(want)
    assert _row("AAA", "W", OLD) == want and _writes() == 1                         # logged, undoable
    rows2, _ = _read()
    assert wm_source.apply("AAA", "W", rows2, d_last) is None                       # converged: nothing more
    assert _writes() == 1


def test_d_never_touches_the_daily_tails_period(store, monkeypatch, clock, sync_jobs):
    _seed(monkeypatch, clock)
    rows, d_last = _read()
    tail = bars_fetch._wm_key_of("W", int(d_last))
    got = wm_source.plan("AAA", "W", rows, int(d_last))
    assert tail not in got and got and max(got) < tail


@pytest.mark.parametrize("case", ["incomplete", "basis", "ahead-volume", "undone", "d-coarser"])
def test_d_keeps_every_doubted_class(store, monkeypatch, clock, sync_jobs, case):
    want = _seed(monkeypatch, clock)
    o, h, l, c, v = want[1:6]
    if case == "incomplete":
        _raw_set("AAA", "W", OLD, c=c + 1.0)
        bars_sqlite._conn().execute("DELETE FROM ohlcv WHERE ticker='AAA' AND tf='D' AND ts=20260916")
        bars_sqlite._conn().commit()
    elif case == "basis":
        _raw_set("AAA", "W", OLD, o=o * 0.79, h=h * 0.79, l=l * 0.79, c=c * 0.79)
    elif case == "ahead-volume":
        _raw_set("AAA", "W", OLD, v=v + 3)
    elif case == "undone":
        _raw_set("AAA", "W", OLD, c=c + 1.0)
        con = bars_sqlite._conn()
        con.execute(bars_fetch._WM_UNDO_DDL)
        con.execute("INSERT INTO wm_rewrite_undo VALUES ('AAA','W',1,?,?,?,?,?,?,?,?,?,?,?,1)",
                    (OLD, o, h, l, c + 1.0, v, o, h, l, c, v))
        con.commit()
    else:
        _raw_set("AAA", "W", OLD, h=h + 0.0037)
    monkeypatch.setenv("BARS_WM_SOURCE", "d")
    rows, d_last = _read()
    held = _row("AAA", "W", OLD)
    assert wm_source.plan("AAA", "W", rows, int(d_last))[OLD][0] == case
    out = wm_source.on_read("AAA", "W", rows, d_last)
    assert {int(r[0]): tuple(r[:6]) for r in out}[OLD] == held
    assert _row("AAA", "W", OLD) == held
    assert _writes() == (1 if case == "undone" else 0)                              # (the seeded undo row only)


def test_pack_window_replaces_in_d_and_counts_in_dry(store, monkeypatch, clock, sync_jobs):
    want = _seed(monkeypatch, clock)
    _raw_set("AAA", "W", OLD, c=want[4] + 1.0)
    rows, d_last = _read()
    bars = bars_fetch._fmt_sqlite_bars(rows, "W", "AAA")
    k = "2026-09-18"
    for m, close in (("stored", want[4] + 1.0), ("dry", want[4] + 1.0), ("d", want[4])):
        monkeypatch.setenv("BARS_WM_SOURCE", m)
        why: dict = {}
        out = wm_source.pack_window("AAA", "W", bars, int(d_last), why=why)
        assert next(b for b in out if b["t"] == k)["c"] == close, m
        assert why == ({} if m == "stored" else {"wm-source-derive": 1}), m
    assert _writes() == 0                                                            # the builder never writes


def test_read_path_calls_the_one_hook(store, monkeypatch, clock, sync_jobs):
    """The W read (`_get_bars_body`) serves what `on_read` returns, and survives it raising."""
    want = _seed(monkeypatch, clock)
    _raw_set("AAA", "W", OLD, c=want[4] + 1.0)
    monkeypatch.setenv("BARS_WM_SOURCE", "d")
    bars_fetch.cache.delete_prefix("bars_AAA_")
    import json as _json
    body = _json.loads(bars_fetch._get_bars_body("AAA", "W", 400).body)
    assert next(b for b in body["bars"] if b["t"] == "2026-09-18")["c"] == want[4]
    bars_fetch.cache.delete_prefix("bars_AAA_")
    monkeypatch.setattr(wm_source, "on_read", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("x")))
    body = _json.loads(bars_fetch._get_bars_body("AAA", "W", 400).body)
    assert body["bars"]
