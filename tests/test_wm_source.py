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
import time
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
    fine_daily = [(10.0, 11.0001, 9.0, 10.5)]                                    # a 4-decimal daily
    assert wm_source.classify(img, img, dly, complete=True) == "same"
    assert wm_source.classify(img, img, dly, complete=False, undone=True) == "same"       # equal beats every doubt
    moved = (10.0, 11.0, 9.0, 10.3, 1000)
    assert wm_source.classify(moved, img, dly, complete=True) == "derive"
    assert wm_source.classify(moved, img, dly, complete=False) == "incomplete"
    assert wm_source.classify(moved, img, dly, complete=True, undone=True) == "undone"
    assert wm_source.classify(tuple(x * 0.79 for x in img[:4]) + (1263,), img, dly, complete=True) == "basis"
    # (M3) a dividend-sized uniform ratio is a basis too; NOT: under BASIS_MIN, or two prices moved and two equal
    assert wm_source.classify(tuple(round(x * 0.997, 4) for x in img[:4]) + (1000,), img, fine_daily,
                              complete=True) == "basis"
    # under BASIS_MIN it is no basis (here kept anyway: the lower low is trading the daily lacks)
    assert wm_source.classify(tuple(round(x * 0.9997, 4) for x in img[:4]) + (1000,), img, fine_daily,
                              complete=True) == "ahead-range"
    assert wm_source.classify((10.03, 11.0, 9.0, 10.5315, 1000), img, fine_daily, complete=True) == "derive"
    # NOT basis: one price moved 21%, the others not (no single ratio)
    assert wm_source.classify((10.0, 11.0, 9.0, 10.5 * 0.79, 1000), img, dly, complete=True) == "derive"
    assert wm_source.classify((10.0, 11.0, 9.0, 10.5, 1001), img, dly, complete=True) == "ahead-volume"
    assert wm_source.classify((10.0, 11.0, 9.0, 10.5, 999), img, dly, complete=True) == "derive"     # the daily has more
    # (H1) the row holds trading the daily lacks: a higher high, a lower low, more volume with another price
    assert wm_source.classify((10.0, 11.2, 9.0, 10.5, 1000), img, dly, complete=True) == "ahead-range"
    assert wm_source.classify((10.0, 11.0, 8.8, 10.5, 1000), img, dly, complete=True) == "ahead-range"
    assert wm_source.classify((10.0, 11.0, 9.0, 10.3, 1001), img, dly, complete=True) == "ahead-range"
    # NOT ahead: a narrower range, less volume
    assert wm_source.classify((10.0, 10.8, 9.2, 10.5, 900), img, dly, complete=True) == "derive"
    fine = (10.0, 11.0037, 9.0, 10.5, 1000)
    assert wm_source.classify(fine, img, dly, complete=True) == "d-coarser"
    # NOT d-coarser: the daily is 4-decimal (a finer daily wins), the difference is past the half-cent, or the row is
    # itself 2-decimal
    assert wm_source.classify((10.0, 10.9963, 9.0, 10.5, 1000), img, fine_daily, complete=True) == "derive"
    assert wm_source.classify((10.0, 10.9863, 9.0, 10.5, 1000), img, dly, complete=True) == "derive"
    assert wm_source.classify((10.0, 10.99, 9.0, 10.5, 1000), img, dly, complete=True) == "derive"


def test_mode_reads_the_switch(monkeypatch):
    monkeypatch.delenv("BARS_WM_SOURCE", raising=False)
    monkeypatch.delenv("FFSEED_WM_SOURCE", raising=False)
    assert wm_source.mode() == "stored" and wm_source.pack_mode() == "stored"
    for v, want in (("dry", "dry"), (" D ", "d"), ("stored", "stored"), ("1", "stored"), ("on", "stored")):
        monkeypatch.setenv("BARS_WM_SOURCE", v)
        monkeypatch.setenv("FFSEED_WM_SOURCE", v)
        assert wm_source.mode() == want and wm_source.pack_mode() == want


# ---------------------------------------------------------------------------------------------------- the store

def test_stored_mode_changes_nothing_and_reads_nothing(store, monkeypatch, clock, sync_jobs):
    want = _seed(monkeypatch, clock)
    _raw_set("AAA", "W", OLD, c=want[4] - 0.25)
    monkeypatch.delenv("BARS_WM_SOURCE", raising=False)
    monkeypatch.setattr(wm_source, "plan", lambda *a, **k: (_ for _ in ()).throw(AssertionError("read in stored")))
    rows, d_last = _read()
    assert wm_source.on_read("AAA", "W", rows, d_last) is rows
    assert _writes() == 0


def test_dry_counts_and_never_changes_the_answer(store, monkeypatch, clock, sync_jobs):
    want = _seed(monkeypatch, clock)
    _raw_set("AAA", "W", OLD, c=want[4] - 0.25)
    monkeypatch.setenv("BARS_WM_SOURCE", "dry")
    monkeypatch.setattr(wm_source, "_tally", wm_source._fresh_tally())
    monkeypatch.setattr(wm_source, "_last_log", [time.monotonic()])      # (counted from the import: late in a long run the line is due)
    monkeypatch.setattr(wm_source, "_seen", {})
    rows, d_last = _read()
    before = [tuple(r) for r in rows]
    assert wm_source.observe("AAA", "W", rows, d_last, run=lambda f: f()) is True
    assert wm_source.observe("AAA", "W", rows, d_last, run=lambda f: f()) is False     # once per DRY_EVERY_S
    assert [tuple(r) for r in rows] == before and _writes() == 0
    assert wm_source._tally["classes"].get("W:derive") == 1
    assert _row("AAA", "W", OLD)[4] == want[4] - 0.25                                  # the store untouched


def test_d_serves_and_writes_the_daily_resample_of_an_old_completed_week(store, monkeypatch, clock, sync_jobs):
    want = _seed(monkeypatch, clock)
    _raw_set("AAA", "W", OLD, c=want[4] - 0.25, v=want[5] - 77)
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


@pytest.mark.parametrize("case", ["incomplete", "basis", "basis-small", "ahead-volume", "ahead-range", "undone",
                                  "d-coarser", "basis-split-band"])
def test_d_keeps_every_doubted_class(store, monkeypatch, clock, sync_jobs, case):
    want = _seed(monkeypatch, clock)
    o, h, l, c, v = want[1:6]
    if case == "incomplete":
        _raw_set("AAA", "W", OLD, c=c - 0.25)
        bars_sqlite._conn().execute("DELETE FROM ohlcv WHERE ticker='AAA' AND tf='D' AND ts=20260916")
        bars_sqlite._conn().commit()
    elif case == "basis":
        _raw_set("AAA", "W", OLD, o=o * 0.79, h=h * 0.79, l=l * 0.79, c=c * 0.79)
    elif case == "basis-small":
        _raw_set("AAA", "W", OLD, o=round(o * 0.997, 4), h=round(h * 0.997, 4), l=round(l * 0.997, 4),
                 c=round(c * 0.997, 4))
    elif case == "basis-split-band":
        _raw_set("AAA", "W", OLD, o=round(o * 1.7, 2))      # one price a split-sized step: plan's _wm_same_basis
    elif case == "ahead-volume":
        _raw_set("AAA", "W", OLD, v=v + 3)
    elif case == "ahead-range":
        _raw_set("AAA", "W", OLD, h=h + 0.5, c=c - 0.25, v=v + 900)
    elif case == "undone":
        _raw_set("AAA", "W", OLD, c=c - 0.25)
        con = bars_sqlite._conn()
        con.execute(bars_fetch._WM_UNDO_DDL)
        con.execute("INSERT INTO wm_rewrite_undo VALUES ('AAA','W',1,?,?,?,?,?,?,?,?,?,?,?,1)",
                    (OLD, o, h, l, c - 0.25, v, o, h, l, c, v))
        con.commit()
    else:
        _raw_set("AAA", "W", OLD, h=h + 0.0037)
    monkeypatch.setenv("BARS_WM_SOURCE", "d")
    rows, d_last = _read()
    held = _row("AAA", "W", OLD)
    want_cls = {"basis-small": "basis", "basis-split-band": "basis"}.get(case, case)
    assert wm_source.plan("AAA", "W", rows, int(d_last))[OLD][0] == want_cls
    if case == "basis-split-band":                   # classify alone derives it: only plan's clause keeps it
        held_img = bars_fetch._wm_held_image(_row("AAA", "W", OLD))
        assert wm_source.classify(held_img, bars_fetch._wm_image(dict(zip("ohlcv", want[1:6]))), [(1.0, 1.0, 1.0, 1.0)],
                                  complete=True) == "derive"
    out = wm_source.on_read("AAA", "W", rows, d_last)
    assert {int(r[0]): tuple(r[:6]) for r in out}[OLD] == held
    assert _row("AAA", "W", OLD) == held
    assert _writes() == (1 if case == "undone" else 0)                              # (the seeded undo row only)


def test_pack_window_replaces_in_d_and_counts_in_dry(store, monkeypatch, clock, sync_jobs):
    want = _seed(monkeypatch, clock)
    _raw_set("AAA", "W", OLD, c=want[4] - 0.25)
    rows, d_last = _read()
    bars = bars_fetch._fmt_sqlite_bars(rows, "W", "AAA")
    k = "2026-09-18"
    monkeypatch.setenv("BARS_WM_SOURCE", "d")                # (M4) the read path's switch never reaches the packs
    assert next(b for b in wm_source.pack_window("AAA", "W", bars, int(d_last)) if b["t"] == k)["c"] == want[4] - 0.25
    for m, close in (("stored", want[4] - 0.25), ("dry", want[4] - 0.25), ("d", want[4])):
        monkeypatch.setenv("FFSEED_WM_SOURCE", m)
        why: dict = {}
        out = wm_source.pack_window("AAA", "W", bars, int(d_last), why=why)
        assert next(b for b in out if b["t"] == k)["c"] == close, m
        assert why == ({} if m == "stored" else {"wm-source-derive": 1}), m
    assert _writes() == 0                                                            # the builder never writes


def test_read_path_calls_the_one_hook(store, monkeypatch, clock, sync_jobs):
    """The W read (`_get_bars_body`) serves what `on_read` returns, and survives it raising."""
    want = _seed(monkeypatch, clock)
    _raw_set("AAA", "W", OLD, c=want[4] - 0.25)
    monkeypatch.setenv("BARS_WM_SOURCE", "d")
    bars_fetch.cache.delete_prefix("bars_AAA_")
    import json as _json
    body = _json.loads(bars_fetch._get_bars_body("AAA", "W", 400).body)
    assert next(b for b in body["bars"] if b["t"] == "2026-09-18")["c"] == want[4]
    bars_fetch.cache.delete_prefix("bars_AAA_")
    monkeypatch.setattr(wm_source, "on_read", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("x")))
    body = _json.loads(bars_fetch._get_bars_body("AAA", "W", 400).body)
    assert body["bars"]


RECENT = 20261106                  # a completed week inside the overlay's own 8-week span


def test_one_owner_per_period_and_a_second_read_writes_nothing(store, monkeypatch, clock, sync_jobs):
    """(review of #6304, M2) The overlay's span stays `_wm_completed_only`'s; this module takes only what is before it,
    and two W reads in a row: the first writes, the second writes nothing (no history_rev churn)."""
    want = _seed(monkeypatch, clock)
    recent = _row("AAA", "W", RECENT)
    _raw_set("AAA", "W", OLD, c=want[4] - 0.25)
    _raw_set("AAA", "W", RECENT, c=recent[4] - 0.25)
    monkeypatch.setenv("BARS_WM_SOURCE", "d")
    rows, d_last = _read()
    got = wm_source.plan("AAA", "W", rows, int(d_last))
    assert OLD in got and RECENT not in got and wm_source.owned_from("W", int(d_last)) <= RECENT
    for _ in range(2):
        bars_fetch.cache.delete_prefix("bars_AAA_")
        bars_fetch._get_bars_body("AAA", "W", 400)
    n = _writes()
    assert _row("AAA", "W", OLD) == want and _row("AAA", "W", RECENT) == recent and n >= 2
    for _ in range(2):
        bars_fetch.cache.delete_prefix("bars_AAA_")
        bars_fetch._get_bars_body("AAA", "W", 400)
    assert _writes() == n                                                           # converged: nothing written again
    rows2, _ = _read()
    left = {k: c for k, (c, _h, _p) in wm_source.plan("AAA", "W", rows2, int(d_last)).items() if c != "same"}
    assert "derive" not in left.values(), left                                     # nothing left to derive
    assert left.get(OLD) is None, left


def test_completeness_is_read_on_the_rows_the_bars_are_built_from(store, monkeypatch, clock, sync_jobs):
    """(M1) A session the formatted daily drops (a non-positive price) leaves the period incomplete, though every raw
    row is there."""
    want = _seed(monkeypatch, clock)
    _raw_set("AAA", "W", OLD, c=want[4] - 0.25)
    _raw_set("AAA", "D", 20260916, o=0, h=0, l=0, c=0)
    monkeypatch.setenv("BARS_WM_SOURCE", "d")
    rows, d_last = _read()
    assert bars_fetch._wm_period_rows_complete("W", OLD, [r for r in bars_sqlite.get_bars_since("AAA", "D", 20260913)
                                                         if int(r[0]) <= OLD], int(d_last))
    assert wm_source.plan("AAA", "W", rows, int(d_last))[OLD][0] == "incomplete"


def test_dry_starts_no_job_while_one_runs(monkeypatch):
    """(review of #6304, L1) A count already running: the read starts nothing and the key is asked again later."""
    monkeypatch.setattr(wm_source, "_seen", {})
    ran = []
    assert wm_source._busy.acquire(blocking=False)
    try:
        assert wm_source.observe("AAA", "W", [(20260918, 1, 1, 1, 1, 1)], 20261127, run=ran.append) is False
        assert ran == [] and ("AAA", "W") not in wm_source._seen
    finally:
        wm_source._busy.release()
    # NEGATIVE: free, the job starts (and releases the slot when it ends)
    monkeypatch.setattr(wm_source, "plan", lambda *a, **k: {})
    assert wm_source.observe("AAA", "W", [(20260918, 1, 1, 1, 1, 1)], 20261127, run=lambda f: f()) is True
    assert wm_source._busy.acquire(blocking=False)
    wm_source._busy.release()
