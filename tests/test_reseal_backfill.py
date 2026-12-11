"""The one-off reseal backfill (api/services/reseal_backfill.py, 2026-11-29).

Covered series' seals stood still from 2026-11-17 (no provider heal on the read path). The backfill reads each covered
series once from its seal to the last closed session, replaces material differences, and advances the seal only when
the vendor holds every stored row (a stream-only row never seals) and the read starts at the seal. Resumable,
idempotent, leader-only, never during the settle; `plan` is read-only. A stubbed vendor; a real bars.db in a temp dir.
"""
from __future__ import annotations

import sqlite3
import time
from datetime import datetime

import pytest

from api.services import bars_live_store as bls
from api.services import reseal_backfill as rb
from tests.test_bars_live_settle import _ET, _rows, _ts, env  # noqa: F401

D1, D2 = (2026, 11, 10), (2026, 11, 11)
NOW = datetime(2026, 11, 11, 21, 0, tzinfo=_ET)
END = float(_ts(20, 0, day=D2))


@pytest.fixture
def rbenv(env, monkeypatch):
    sq, vendor = env
    rb._reset_for_tests()
    monkeypatch.setattr(rb, "PAUSE_S", 0.0)
    monkeypatch.setattr(rb, "_take", lambda: None)
    monkeypatch.setattr(bls, "_settle_take", lambda: None)
    monkeypatch.setattr(rb, "_ticker_splits", lambda *a: ([], False))   # the vendor split list: no split, by default
    yield sq, vendor
    rb._reset_for_tests()


def _two_days(sq, vendor, sym="SPY", vendor_drop=None):
    rows = []
    for day in (D1, D2):
        base = _ts(4, 0, day=day) - _ts(4, 0)
        rows += [dict(b, t=b["t"] + base) for b in _rows(5)]
    sq.put_bars(sym, "5", rows)
    vrows = [dict(b) for b in rows if b["t"] != vendor_drop]
    vendor["rows"][(sym, "5")] = vrows
    with bls._lock:
        bls._covered5.add(sym)
    return rows


def _seal(sq, sym, tf, at):
    sq.record_sealed(sym, tf, float(at), float(at) - 3600, float(at) + 60)
    sq.flush_meta()


def _sealed(sq, sym="SPY", tf="5"):
    return sq.series_meta(sym, tf)["sealed_through"]


def _state(sq):
    try:
        return {(r[0], r[1]): r[2] for r in sq._conn().execute("SELECT sym, tf, status FROM reseal_backfill_state")}
    except sqlite3.OperationalError:
        return {}


STALE = float(_ts(10, 0, day=D1))                        # a seal behind the last closed session


def test_last_closed_session_end():
    assert rb.last_closed_session_end(NOW) == END
    before_close = datetime(2026, 11, 11, 15, 0, tzinfo=_ET)
    assert rb.last_closed_session_end(before_close) == float(_ts(20, 0, day=D1))


def test_plan_is_read_only_and_counts_what_a_run_would_do(rbenv):
    sq, vendor = rbenv
    _two_days(sq, vendor)
    _seal(sq, "SPY", "5", STALE)
    p = rb.plan(NOW)
    assert p["series"] == 1 and p["by_tf"] == {"5": 1} and p["provider_requests"] == 1 and p["to"] == END
    assert p["oldest_seal"] == STALE and p["est_minutes"] >= 0 and p["est_peak_mb"] > 0
    assert vendor["calls"] == [] and _state(sq) == {} and _sealed(sq) == STALE


def test_a_run_seals_a_stale_series_to_the_last_closed_session(rbenv):
    sq, vendor = rbenv
    _two_days(sq, vendor)
    _seal(sq, "SPY", "5", STALE)
    out = rb.run(NOW)
    assert out["sealed"] == 1 and out["requests"] == 1
    assert _sealed(sq) == END
    assert _state(sq) == {("SPY", "5"): "sealed"}


def test_it_is_idempotent_and_resumable(rbenv):
    sq, vendor = rbenv
    for sym in ("AAA", "BBB"):
        _two_days(sq, vendor, sym)
        _seal(sq, sym, "5", STALE)
    assert rb.run(NOW, limit=1)["done"] == 1                 # stopped after one
    calls = len(vendor["calls"])
    assert rb.run(NOW)["done"] == 1                          # resumes: only the other one
    assert len(vendor["calls"]) == calls + 1
    assert rb.run(NOW)["done"] == 0 and len(vendor["calls"]) == calls + 1   # nothing left
    assert _sealed(sq, "AAA") == END and _sealed(sq, "BBB") == END


def test_a_stream_only_row_in_the_first_session_seals_nothing_and_is_not_retried(rbenv, monkeypatch):
    monkeypatch.setattr(rb, "RECONCILE", False)        # the pre-reconcile rule (RESEAL_RECONCILE=0)
    sq, vendor = rbenv
    rows = _two_days(sq, vendor)
    k = _ts(15, 0, day=D1)                                 # D1, after the stale seal: the first session read
    vendor["rows"][("SPY", "5")] = [dict(b) for b in rows if b["t"] != k]   # the vendor lacks one stored row
    _seal(sq, "SPY", "5", STALE)
    out = rb.run(NOW)
    assert out["stream_only"] == 1 and out["sealed"] == 0 and out["partial"] == 0
    assert _sealed(sq) == STALE and _state(sq) == {("SPY", "5"): "stream-only"}
    assert out["lacking"] == [{"series": "SPY:5", "status": "stream-only", "first_lacking_session": 20261110,
                               "sealed_to": None}]
    assert rb.run(NOW)["done"] == 0


def test_R1_a_stream_only_row_later_seals_up_to_its_session_start(rbenv, monkeypatch):
    """Contiguity holds up to the first session with a row only the stream wrote: seal through the session before."""
    monkeypatch.setattr(rb, "RECONCILE", False)        # the pre-reconcile rule (RESEAL_RECONCILE=0)
    sq, vendor = rbenv
    rows = _two_days(sq, vendor)
    k = _ts(15, 0, day=D2)
    vendor["rows"][("SPY", "5")] = [dict(b) for b in rows if b["t"] != k]
    _seal(sq, "SPY", "5", STALE)
    out = rb.run(NOW)
    d2_start = float(_ts(4, 0, day=D2))
    assert out["partial"] == 1 and _sealed(sq) == d2_start
    assert out["lacking"][0]["first_lacking_session"] == 20261111 and out["lacking"][0]["sealed_to"] == d2_start
    assert _state(sq) == {("SPY", "5"): "partial"}
    # (review of #3256, 2) NOT final: the next run re-reads from where the seal stopped, and seals once the vendor
    # fills the gap
    vendor["rows"][("SPY", "5")] = [dict(b) for b in rows]
    again = rb.run(NOW)
    assert again["done"] == 1 and again["sealed"] == 1 and _sealed(sq) == END


def test_a_failed_read_is_recorded_and_retried(rbenv):
    sq, vendor = rbenv
    _two_days(sq, vendor)
    _seal(sq, "SPY", "5", STALE)
    vendor["fail"].add(("SPY", "5"))
    assert rb.run(NOW)["failed"] == 1 and _sealed(sq) == STALE
    vendor["fail"].clear()
    assert rb.run(NOW)["sealed"] == 1 and _sealed(sq) == END


def test_no_seal_is_not_a_candidate_and_a_current_seal_is_not_either(rbenv):
    sq, vendor = rbenv
    _two_days(sq, vendor, "NOSEAL")
    _two_days(sq, vendor, "FRESH")
    _seal(sq, "FRESH", "5", END)
    assert rb.candidates(NOW) == []
    assert rb.run(NOW)["done"] == 0 and vendor["calls"] == []


def test_material_differences_are_replaced_and_derived_series_advance(rbenv):
    from api.services import bars_fetch
    sq, vendor = rbenv
    rows = _two_days(sq, vendor)
    fifteen = bars_fetch._resample_derived("15", rows)
    sq.put_bars("SPY", "15", fifteen)
    k = rows[150]["t"]                                    # inside the read: after the stale seal
    vendor["rows"][("SPY", "5")] = [dict(b, h=b["h"] + 1.0) if b["t"] == k else dict(b) for b in rows]
    _seal(sq, "SPY", "5", STALE)
    _seal(sq, "SPY", "15", STALE)
    out = rb.run(NOW)
    assert out["rows_replaced"] == 1 and out["derived_sealed"] == 1
    assert _sealed(sq, "SPY", "15") == END
    got = next(r for r in sq.get_bars("SPY", "5", 10 ** 6) if int(r[0]) == k)
    assert got[2] == pytest.approx(rows[150]["h"] + 1.0)


def test_it_never_runs_while_the_settle_runs_nor_in_a_follower(rbenv, monkeypatch):
    sq, vendor = rbenv
    _two_days(sq, vendor)
    _seal(sq, "SPY", "5", STALE)
    monkeypatch.setitem(bls._settle, "running", True)
    assert rb.run(NOW).get("refused") == "the settle is running" and vendor["calls"] == []
    monkeypatch.setitem(bls._settle, "running", False)
    from api.services import bars_api_roles
    monkeypatch.setattr(bars_api_roles, "_role", "follower")
    with pytest.raises(bars_api_roles.LeaderOnly):
        rb.run(NOW)
    assert vendor["calls"] == []


def test_nothing_starts_it_but_the_route():
    """Never at boot: only `POST /internal/reseal-backfill/start` (service bearer) calls start()."""
    import pathlib
    import re
    root = pathlib.Path(rb.__file__).resolve().parents[1]
    callers = []
    for f in root.rglob("*.py"):
        t = f.read_text(encoding="utf-8")
        if f.name != "reseal_backfill.py" and re.search(r"reseal_backfill\.(start|run)\(", t):
            callers.append(f.name)
    assert sorted(callers) == ["bars_api_main.py", "bars_api_roles.py"], callers   # the route, and its leader hand-off
    src = (root / "bars_api_main.py").read_text(encoding="utf-8")
    i = src.index('@app.post("/internal/reseal-backfill/start")')
    assert "Depends(require_bars_service)" in src[i:i + 300]


def test_a_derived_tf_with_a_row_no_base_produces_keeps_its_seal(rbenv):
    from api.services import bars_fetch
    sq, vendor = rbenv
    rows = _two_days(sq, vendor)
    gap = (_ts(11, 0, day=D2), _ts(11, 15, day=D2))
    sq.put_bars("SPY", "15", bars_fetch._resample_derived("15", rows))   # the 15m holds the 11:00 bucket
    c = sq._conn()
    c.execute("DELETE FROM ohlcv WHERE ticker='SPY' AND tf='5' AND ts>=? AND ts<?", gap)
    c.commit()
    vendor["rows"][("SPY", "5")] = [dict(b) for b in rows if not gap[0] <= b["t"] < gap[1]]
    _seal(sq, "SPY", "5", STALE)
    _seal(sq, "SPY", "15", STALE)
    out = rb.run(NOW)
    assert out["sealed"] == 1 and out["derived_sealed"] == 0
    assert _sealed(sq, "SPY", "5") == END and _sealed(sq, "SPY", "15") == STALE


def test_a_series_sealed_once_is_not_read_again_on_a_later_run(rbenv):
    """Once: after a series is sealed, a run on a later day (its seal now behind the newer session again) leaves it to
    the settle (which chains it day by day), never a second backfill read."""
    sq, vendor = rbenv
    _two_days(sq, vendor)
    _seal(sq, "SPY", "5", STALE)
    assert rb.run(NOW)["sealed"] == 1
    calls = len(vendor["calls"])
    later = datetime(2026, 11, 12, 21, 0, tzinfo=_ET)       # the next session has closed: SPY's seal is behind it
    assert rb.candidates(later) == [] and rb.run(later)["done"] == 0
    assert len(vendor["calls"]) == calls



def test_F1_a_seal_lost_after_the_record_makes_it_a_candidate_again(rbenv):
    """The seal is flushed BEFORE the outcome is recorded; and a recorded 'sealed' whose seal is no longer there (a
    deploy before a flush, a floor) is a candidate again."""
    sq, vendor = rbenv
    _two_days(sq, vendor)
    _seal(sq, "SPY", "5", STALE)
    flushed = []
    real = sq.flush_meta

    def flush():
        flushed.append(_state(sq).get(("SPY", "5")))        # the outcome is NOT recorded yet when the seal flushes
        return real()
    import api.services.bars_sqlite as bs_mod
    orig = bs_mod.flush_meta
    bs_mod.flush_meta = flush
    try:
        assert rb.run(NOW)["sealed"] == 1
    finally:
        bs_mod.flush_meta = orig
    assert flushed and flushed[0] is None
    row = sq._conn().execute("SELECT sealed_through FROM series_meta WHERE ticker='SPY' AND tf='5'").fetchone()
    assert row[0] == END                                     # on disk, not only queued
    # the seal is lost (as a crash before the flush would leave it): the series is a candidate again
    c = sq._conn()
    c.execute("UPDATE series_meta SET sealed_through=? WHERE ticker='SPY' AND tf='5'", (STALE,))
    c.commit()
    sq.reset_meta_state_for_tests()
    assert [x[:2] for x in rb.candidates(NOW)] == [("SPY", "5")]


def test_F2_a_refused_seal_op_is_retried_not_final(rbenv, monkeypatch):
    sq, vendor = rbenv
    _two_days(sq, vendor)
    _seal(sq, "SPY", "5", STALE)
    with monkeypatch.context() as m:
        m.setattr(sq, "record_sealed", lambda *a, **k: None)   # the op does not take (a newer check, a floor)
        out = rb.run(NOW)
    assert out["refused"] == 1 and _state(sq) == {("SPY", "5"): "refused"}
    assert rb.run(NOW)["sealed"] == 1 and _sealed(sq) == END


def test_F2_the_settle_waits_while_a_reseal_runs(monkeypatch):
    waits = []
    state = {"n": 3}

    def running():
        state["n"] -= 1
        return state["n"] > 0
    monkeypatch.setattr(rb, "running", running)
    monkeypatch.setattr(bls.time, "sleep", lambda s: waits.append(s))
    bls._wait_for_reseal(poll_s=1.0)
    assert waits == [1.0, 1.0]


def test_LOW_one_token_per_page(rbenv, monkeypatch):
    sq, vendor = rbenv
    taken = []
    monkeypatch.setattr(rb, "_take", lambda: taken.append(1))
    monkeypatch.setattr(rb, "_ROWS_PER_PAGE", 100)            # a small page: the range spans several
    _two_days(sq, vendor)
    _seal(sq, "SPY", "5", STALE)
    out = rb.run(NOW)
    n = int((END - STALE) // 60 + 1)                          # the page limit counts base MINUTES, for 5m too
    assert len(taken) == -(-n // 100) == out["requests"] > 1



def test_c_a_stored_row_outside_the_session_does_not_block_the_seal(rbenv):
    """(review of #3256, c; supersedes the 03:55 cap) The stream stores a 03:55 ET bucket on every mega cap (overnight
    prints the vendor's aggregates never hold, the serve clamp never serves). Only keys INSIDE [04:00, close) count as
    lacking: the seal covers the sessions; an in-session lacking row still stops it (test_R1_...)."""
    sq, vendor = rbenv
    rows = _two_days(sq, vendor)
    early = _ts(3, 55, day=D2)
    c = sq._conn()                                         # as the stream wrote it (the write door would clamp it)
    c.execute("INSERT OR REPLACE INTO ohlcv(ticker,tf,ts,o,h,l,c,v) VALUES('SPY','5',?,10,10.1,9.9,10,5)", (early,))
    c.commit()
    vendor["rows"][("SPY", "5")] = [dict(b) for b in rows]  # the vendor holds every session row, not the 03:55 one
    _seal(sq, "SPY", "5", STALE)
    out = rb.run(NOW)
    assert out["sealed"] == 1 and _sealed(sq) == END and out["lacking"] == []


def test_start_refuses_when_the_settle_is_due_soon(rbenv, monkeypatch):
    monkeypatch.setattr(rb, "run", lambda **k: pytest.fail("a run started"))
    soon = datetime(2026, 11, 11, 20, 10, tzinfo=_ET)       # the settle is due at 20:30 ET (close + 30 min)
    assert rb.settle_due_soon(soon) and "refused" in rb.start(now=soon)
    assert not rb.settle_due_soon(datetime(2026, 11, 11, 19, 0, tzinfo=_ET))
    assert not rb.settle_due_soon(datetime(2026, 11, 14, 20, 10, tzinfo=_ET))   # a Saturday


def _anchored_vendor(vendor, rows, step=300):
    """The vendor as Massive answers an N-minute range: buckets ANCHORED AT `from` (a read from 15:39:39 comes back
    as 15:39, 15:44, ...): each bar's minutes re-bucketed from the request's start."""
    def fetch(sym, mult, frm, to):
        vendor["calls"].append((sym, mult, frm, to))
        f = int(frm) // 1000 // 60 * 60
        out = {}
        for b in rows:
            if b["t"] < f or b["t"] * 1000 > int(to):
                continue
            k = f + (b["t"] - f) // step * step
            out.setdefault(k, dict(b, t=k))
        return [out[k] for k in sorted(out)]
    return fetch


def test_the_read_starts_on_the_grid_even_from_an_off_grid_seal(rbenv, monkeypatch):
    """(2026-11-29, the canary) A seal at 10:01:39 read from there: the vendor's 5m buckets anchored at 10:01 matched
    no stored key, every stored row read as 'lacking' and every vendor bar was written as a new off-grid row."""
    sq, vendor = rbenv
    rows = _two_days(sq, vendor)
    monkeypatch.setattr(bls, "_fetch", _anchored_vendor(vendor, rows))
    off = STALE + 99                                          # 10:01:39 ET: never on the 5m grid
    _seal(sq, "SPY", "5", off)
    out = rb.run(NOW)
    assert out["sealed"] == 1 and out["stream_only"] == 0 and out["partial"] == 0 and out["rows_replaced"] == 0
    assert _sealed(sq) == END
    offgrid = sq._conn().execute("SELECT COUNT(*) FROM ohlcv WHERE ticker='SPY' AND tf='5' AND ts % 300 != 0").fetchone()
    assert offgrid[0] == 0
    assert vendor["calls"][0][2] == (int(off) - int(off) % 300) * 1000   # asked from the bucket holding the seal


def test_off_grid_vendor_bars_are_never_written(rbenv, monkeypatch):
    sq, vendor = rbenv
    rows = _two_days(sq, vendor)
    vendor["rows"][("SPY", "5")] = [dict(b, t=b["t"] + 60) for b in rows]   # a vendor answer off the grid
    _seal(sq, "SPY", "5", STALE)
    out = rb.run(NOW)
    assert out["failed"] == 1 and out["rows_replaced"] == 0 and _sealed(sq) == STALE
    offgrid = sq._conn().execute("SELECT COUNT(*) FROM ohlcv WHERE ticker='SPY' AND tf='5' AND ts % 300 != 0").fetchone()
    assert offgrid[0] == 0


def test_a_stream_only_row_recorded_BEFORE_the_cutoff_is_a_candidate_again(rbenv, monkeypatch):
    """The bad (pre-#3277) run's outcomes do not count: its `stream-only` rows (sealed_to NULL) would otherwise keep
    the series out of candidates() forever. A row recorded before RESEAL_STATE_VALID_FROM is a candidate; one recorded
    at or after it is skipped."""
    monkeypatch.setattr(rb, "RECONCILE", False)        # the pre-reconcile rule (RESEAL_RECONCILE=0)
    sq, vendor = rbenv
    rows = _two_days(sq, vendor)
    k = _ts(15, 0, day=D1)
    vendor["rows"][("SPY", "5")] = [dict(b) for b in rows if b["t"] != k]
    _seal(sq, "SPY", "5", STALE)
    assert rb.run(NOW)["stream_only"] == 1
    at = float(sq._conn().execute("SELECT at FROM reseal_backfill_state WHERE sym='SPY' AND tf='5'").fetchone()[0])
    monkeypatch.setattr(rb, "RESEAL_STATE_VALID_FROM", at + 1)           # the row predates the aligned read
    assert [x[:2] for x in rb.candidates(NOW)] == [("SPY", "5")]
    monkeypatch.setattr(rb, "RESEAL_STATE_VALID_FROM", at)               # recorded at the cutoff: an outcome
    assert rb.candidates(NOW) == []


def test_the_cutoff_default_is_the_aligned_read_deploy_and_env_overridable(monkeypatch):
    import importlib
    assert rb.RESEAL_STATE_VALID_FROM == 1795975564.0 or "RESEAL_STATE_VALID_FROM" in __import__("os").environ
    monkeypatch.setenv("RESEAL_STATE_VALID_FROM", "123.5")
    try:
        assert importlib.reload(rb).RESEAL_STATE_VALID_FROM == 123.5
    finally:
        monkeypatch.delenv("RESEAL_STATE_VALID_FROM")
        importlib.reload(rb)


# ── the VENDOR-AUTHORITY reconcile (owner ruling 2026-11-29): sealed = verified against the vendor ──────────────────

def _derive(sq, sym, tf, base):
    from api.services import bars_fetch
    rows = [{"t": int(r[0]), "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]} for r in sq.get_bars(sym, base, 10 ** 6)]
    return bars_fetch._resample_derived(tf, rows)


def _tier(sq, sym, tf):
    return {int(r[0]): (float(r[1]), float(r[2]), float(r[3]), float(r[4]), int(r[5])) for r in sq.get_bars(sym, tf, 10 ** 6)}


def _key(b):
    return (float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(b["v"]))


@pytest.fixture
def recon(rbenv):
    """SPY over two days, the vendor's 5m the truth. On top of it the store holds: a stream-only print in session
    (D1 11:00, the vendor has no bar there, the bucket's other two 5m rows absent from store and vendor alike: a thin
    name, so its 15m bucket's ONLY base is that print), a row that differs (D2 12:00), an overnight stream row outside the session
    (D2 03:55: kept, never served); 15m/30m/60m derived from that polluted 5m; a zero-volume flat carry 15m row on a
    bucket nothing derives (D1 19:45, its 5m gone from store and vendor alike); and a vendor-native 60m bar with real
    volume on an hour the 15m base does not produce (D1 21:00: kept)."""
    sq, vendor = rbenv
    rows = _two_days(sq, vendor)
    truth = {b["t"]: dict(b) for b in rows}
    k_stream = _ts(11, 0, day=D1)
    del truth[k_stream]                                             # the vendor has no bar there
    thin = [k_stream + 300, k_stream + 600]
    for t_ in thin:
        del truth[t_]
    with sq._WRITE_LOCK:
        c_ = sq._conn()
        c_.executemany("DELETE FROM ohlcv WHERE ticker='SPY' AND tf='5' AND ts=?", [(t_,) for t_ in thin])
        c_.commit()
    k_diff = _ts(12, 0, day=D2)
    stored_diff = dict(truth[k_diff], h=truth[k_diff]["h"] + 3.0)  # a print the vendor's aggregate excludes
    sq.put_bars("SPY", "5", [stored_diff])
    k_night = _ts(3, 55, day=D2)
    sq.put_bars("SPY", "5", [{"t": k_night, "o": 9.0, "h": 9.0, "l": 9.0, "c": 9.0, "v": 7}])
    vendor["rows"][("SPY", "5")] = sorted(truth.values(), key=lambda b: b["t"])
    for tf, base in (("15", "5"), ("30", "15"), ("60", "15")):
        sq.put_bars("SPY", tf, _derive(sq, "SPY", tf, base))
    # a 15m carry row (v=0, flat) on a bucket the base does not produce (its 5m removed from store and vendor alike)
    k_carry = _ts(19, 45, day=D1)
    gone = [k_carry, k_carry + 300, k_carry + 600]
    with sq._WRITE_LOCK:
        c = sq._conn()
        c.executemany("DELETE FROM ohlcv WHERE ticker='SPY' AND tf='5' AND ts=?", [(k,) for k in gone])
        c.execute("DELETE FROM ohlcv WHERE ticker='SPY' AND tf IN ('15') AND ts=?", (k_carry,))
        c.commit()
    vendor["rows"][("SPY", "5")] = [b for b in vendor["rows"][("SPY", "5")] if b["t"] not in gone]
    sq.put_bars("SPY", "15", [{"t": k_carry, "o": 10.5, "h": 10.5, "l": 10.5, "c": 10.5, "v": 0}])
    # a vendor-native 60m bar with real volume where the 15m base produces nothing (D1 21:00): KEPT
    from api.services import bars_fetch
    k_native = bars_fetch._derived_bucket_start("60", _ts(21, 10, day=D1))  # on the 60m grid, overnight: no 15m
    sq.put_bars("SPY", "60", [{"t": k_native, "o": 8.0, "h": 8.2, "l": 7.9, "c": 8.1, "v": 55}])
    _seal(sq, "SPY", "5", STALE)
    return sq, vendor, {"stream": k_stream, "diff": k_diff, "night": k_night, "carry": k_carry, "native": k_native,
                        "truth": truth}


def test_recon_deletes_what_the_vendor_lacks_replaces_what_differs_and_seals_whole(recon):
    sq, vendor, k = recon
    out = rb.run(NOW)
    five = _tier(sq, "SPY", "5")
    assert k["stream"] not in five                                   # the stream-only print: deleted
    assert five[k["diff"]] == _key(k["truth"][k["diff"]])            # the differing row: the vendor's
    assert k["night"] in five                                        # outside the session: kept, never served
    assert {t: v for t, v in five.items() if t != k["night"]} == {t: _key(b) for t, b in k["truth"].items()
                                                                   if t in {int(x["t"]) for x in vendor["rows"][("SPY", "5")]}}
    assert (out["sealed"], out["rows_deleted"], out["rows_replaced"]) == (1, 1, 1), out
    assert _sealed(sq) == END and _state(sq) == {("SPY", "5"): "sealed"}


def test_recon_rederives_each_tier_from_the_reconciled_one_below_it(recon):
    sq, vendor, k = recon
    rb.run(NOW)
    fresh15 = {int(b["t"]): _key(b) for b in _derive(sq, "SPY", "15", "5")}
    assert _tier(sq, "SPY", "15") == fresh15                         # the carry row deleted, every bucket derived
    assert k["carry"] not in _tier(sq, "SPY", "15")
    for tf in ("30", "60"):
        fresh = {int(b["t"]): _key(b) for b in _derive(sq, "SPY", tf, "15")}
        got = _tier(sq, "SPY", tf)
        extra = {t: v for t, v in got.items() if t not in fresh}
        assert {t: v for t, v in got.items() if t in fresh} == fresh, tf
        assert extra == ({k["native"]: (8.0, 8.2, 7.9, 8.1, 55)} if tf == "60" else {}), tf   # (3) a native bar kept


def test_recon_a_vendor_gap_session_deletes_nothing_and_seals_nothing(recon):
    sq, vendor, k = recon
    lo2, hi2 = _ts(4, 0, day=D2), _ts(20, 0, day=D2)
    vendor["rows"][("SPY", "5")] = [b for b in vendor["rows"][("SPY", "5")] if not (lo2 <= b["t"] < hi2)]
    before = {tf: _tier(sq, "SPY", tf) for tf in ("5", "15", "30", "60")}
    out = rb.run(NOW)
    assert out.get("vendor_gap") == 1 and out["sealed"] == 0
    assert {tf: _tier(sq, "SPY", tf) for tf in ("5", "15", "30", "60")} == before   # nothing written
    assert _sealed(sq) == STALE and _state(sq) == {("SPY", "5"): "vendor-gap"}


def test_recon_plan_is_read_only_and_counts_exactly_what_the_run_does(recon):
    sq, vendor, k = recon
    before = {tf: _tier(sq, "SPY", tf) for tf in ("5", "15", "30", "60")}
    p = rb.reconcile_plan(NOW)
    assert {tf: _tier(sq, "SPY", tf) for tf in ("5", "15", "30", "60")} == before and _state(sq) == {}
    assert _sealed(sq) == STALE
    t = p["totals"]
    assert t["series"] == 1 and t["read_failed"] == 0 and t["vendor_gap_series"] == 0
    assert t["replace"] == {"5": 1} and t["delete"] == {"5": 1} and t["outside_kept"] == 1
    assert p["sample"]["delete"][0]["t"].endswith("11:00") and p["sample"]["replace"][0]["vendor"]
    out = rb.run(NOW)
    assert out["rows_replaced"] == sum(t["replace"].values()) and out["rows_deleted"] == sum(t["delete"].values())
    assert out["derived_deleted"] == sum(d["delete"] for d in t["derived"].values()) == 2   # the carry + C4's bucket
    assert out["derived_extra_kept"] == sum(d["extra_kept"] for d in t["derived"].values()) == 1
    assert out["derived_rows"] == sum(d["material"] + d["missing"] for d in t["derived"].values())


def test_recon_off_keeps_the_old_rule(recon, monkeypatch):
    sq, vendor, k = recon
    monkeypatch.setattr(rb, "RECONCILE", False)
    out = rb.run(NOW)
    assert k["stream"] in _tier(sq, "SPY", "5") and out["rows_deleted"] == 0
    assert out["partial"] + out["stream_only"] == 1             # the old rule: the seal stops at the print's session


def test_the_reconcile_default_is_on_and_env_overridable(monkeypatch):
    import importlib
    import os
    assert rb.RECONCILE is True or os.environ.get("RESEAL_RECONCILE") == "0"
    monkeypatch.setenv("RESEAL_RECONCILE", "0")
    try:
        assert importlib.reload(rb).RECONCILE is False
    finally:
        monkeypatch.delenv("RESEAL_RECONCILE")
        importlib.reload(rb)


def test_recon_a_flat_bar_WITH_volume_is_not_a_carry_and_is_kept(recon):
    """Only a zero-volume flat bar is a carry: a flat bar with volume the base does not produce is a real print (one
    trade at one price), kept like any other extra."""
    from api.services import bars_fetch
    sq, vendor, k = recon
    t30 = bars_fetch._derived_bucket_start("30", _ts(22, 10, day=D1))     # overnight: no 15m base
    sq.put_bars("SPY", "30", [{"t": t30, "o": 9.5, "h": 9.5, "l": 9.5, "c": 9.5, "v": 12}])
    p = rb.reconcile_plan(NOW)
    assert p["totals"]["derived"]["30"]["extra_kept"] == 1 and p["totals"]["derived"]["30"]["delete"] == 0
    rb.run(NOW)
    assert _tier(sq, "SPY", "30")[t30] == (9.5, 9.5, 9.5, 9.5, 12)


# ── (2026-11-29) the vendor is the authority EXCEPT over a deliberate trade-level repair of a known aggregate defect ───

def test_recon_never_deletes_a_half_day_gap_row_the_vendor_is_blind_to(recon, monkeypatch):
    """halfday_gap rebuilt [13:01, 16:00) ET of a half day from trades: the vendor's aggregates have no bar there by
    construction. Those rows are never deleted and never count toward a vendor gap; the plan does not count them."""
    from api.services import halfday_gap
    sq, vendor, k = recon
    lo, hi = _ts(13, 1, day=D1), _ts(16, 0, day=D1)
    monkeypatch.setattr(halfday_gap, "gap_window", lambda d: (lo, hi) if d == datetime(*D1).date() else None)
    rebuilt = [t for t in _tier(sq, "SPY", "5") if lo <= t < hi]
    assert rebuilt
    vendor["rows"][("SPY", "5")] = [b for b in vendor["rows"][("SPY", "5")] if not (lo <= b["t"] < hi)]
    p = rb.reconcile_plan(NOW)
    assert p["totals"]["delete"] == {"5": 1} and p["totals"]["vendor_gap_series"] == 0   # only the stream print
    out = rb.run(NOW)
    assert all(t in _tier(sq, "SPY", "5") for t in rebuilt) and out["rows_deleted"] == 1 and out["sealed"] == 1


def _narrow(sq, t):
    """Store the spike repair's shape at `t`: the vendor's open/close/volume, the high pulled inside the vendor's."""
    o, h, l, c, v = _tier(sq, "SPY", "5")[t]
    sq.put_bars("SPY", "5", [{"t": t, "o": o, "h": round(max(o, c) + 0.001, 4), "l": l, "c": c, "v": v}])
    return _tier(sq, "SPY", "5")[t]


def test_recon_keeps_a_RECORDED_spike_repair(recon):
    from api.services import spike_repair as sr
    sq, vendor, k = recon
    t = _ts(14, 0, day=D2)
    kept = _narrow(sq, t)
    sr.record_keys("SPY", "5", [t], 1.0)
    rb.run(NOW)
    assert _tier(sq, "SPY", "5")[t] == kept                    # the vendor's wick is not written back


def test_recon_replaces_an_UNRECORDED_narrowing_on_a_day_with_no_repair(recon):
    """No record and no repaired day: a narrower row is just a wrong row, and the vendor's bar replaces it."""
    sq, vendor, k = recon
    t = _ts(14, 0, day=D2)
    _narrow(sq, t)
    rb.run(NOW)
    assert _tier(sq, "SPY", "5")[t] == _key(k["truth"][t])


def test_recon_falls_back_to_the_inside_the_range_rule_on_a_day_repaired_before_keys_were_recorded(recon):
    from api.services import spike_repair as sr
    sq, vendor, k = recon
    t = _ts(14, 0, day=D2)
    kept = _narrow(sq, t)
    sr.mark_done(datetime(*D2).date(), {"tickers": 1, "flagged": 1, "replaced": 1})   # a legacy repaired day
    assert int("%04d%02d%02d" % D2) in sr.unrecorded_repair_days()
    rb.run(NOW)
    assert _tier(sq, "SPY", "5")[t] == kept



# ── review of #3338: C1 (a partial vendor gap never deletes), C3 (stream-only not final), C4 (orphaned buckets) ──────

def test_C1_a_vendor_answer_missing_a_CHUNK_deletes_and_seals_nothing(recon):
    """The vendor's answer lacks D1 10:00-10:30 (an outage chunk, a dropped page): six consecutive lacking buckets are
    a vendor gap, not prints the vendor excludes. Nothing is written, nothing sealed."""
    sq, vendor, k = recon
    lo, hi = _ts(10, 0, day=D1), _ts(10, 30, day=D1)
    vendor["rows"][("SPY", "5")] = [b for b in vendor["rows"][("SPY", "5")] if not (lo <= b["t"] < hi)]
    before = {tf: _tier(sq, "SPY", tf) for tf in ("5", "15", "30", "60")}
    p = rb.reconcile_plan(NOW)
    assert p["totals"]["vendor_gap_series"] == 1 and "consecutive" in p["sample"]["vendor_gap"][0]["why"]
    out = rb.run(NOW)
    assert out["vendor_gap"] == 1 and out["rows_deleted"] == 0
    assert {tf: _tier(sq, "SPY", tf) for tf in ("5", "15", "30", "60")} == before and _sealed(sq) == STALE


def test_C1_an_isolated_thin_print_is_deleted(recon):
    sq, vendor, k = recon
    out = rb.run(NOW)
    assert k["stream"] not in _tier(sq, "SPY", "5") and out["rows_deleted"] == 1 and out["sealed"] == 1


def test_C1_lacking_volume_above_the_share_refuses(recon, monkeypatch):
    sq, vendor, k = recon
    o, h, l, c, _v = _tier(sq, "SPY", "5")[k["stream"]]
    sq.put_bars("SPY", "5", [{"t": k["stream"], "o": o, "h": h, "l": l, "c": c, "v": 10 ** 6}])   # a big print
    out = rb.run(NOW)
    assert out["vendor_gap"] == 1 and k["stream"] in _tier(sq, "SPY", "5") and _sealed(sq) == STALE


def test_C1_a_lacking_row_in_the_LAST_closed_session_is_kept_and_holds_the_seal_before_it(recon):
    sq, vendor, k = recon
    t = _ts(15, 0, day=D2)                                    # D2 is the last closed session (NOW is D2 21:00)
    vendor["rows"][("SPY", "5")] = [b for b in vendor["rows"][("SPY", "5")] if b["t"] != t]
    out = rb.run(NOW)
    assert t in _tier(sq, "SPY", "5") and k["stream"] not in _tier(sq, "SPY", "5")
    assert out["partial"] == 1 and _sealed(sq) == float(_ts(4, 0, day=D2))


def test_C3_a_stream_only_outcome_is_not_final_under_the_reconcile(rbenv, monkeypatch):
    sq, vendor = rbenv
    _two_days(sq, vendor)
    _seal(sq, "SPY", "5", STALE)
    monkeypatch.setattr(rb, "RESEAL_STATE_VALID_FROM", 0.0)   # the row below is a post-cutoff outcome
    rb._record("SPY", "5", "stream-only", STALE, None, "an earlier run")
    assert [x[:2] for x in rb.candidates(NOW)] == [("SPY", "5")]
    monkeypatch.setattr(rb, "RECONCILE", False)
    assert rb.candidates(NOW) == []                            # the old rule: final


def test_C4_a_derived_bucket_whose_ONLY_base_was_deleted_is_deleted(recon):
    """D1 11:00's 15m bucket held only the stream print (its 11:05 / 11:10 absent): the print is deleted, so the bucket
    has no base and goes too (the cleanup's F1 rule); the 30m/60m buckets over it are re-derived from what remains."""
    from api.services import bars_fetch
    sq, vendor, k = recon
    b15 = bars_fetch._derived_bucket_start("15", k["stream"])
    assert b15 in _tier(sq, "SPY", "15")
    rb.run(NOW)
    assert b15 not in _tier(sq, "SPY", "15")
    for tf in ("30", "60"):
        fresh = {int(b["t"]): _key(b) for b in _derive(sq, "SPY", tf, "15")}
        b = bars_fetch._derived_bucket_start(tf, k["stream"])
        assert _tier(sq, "SPY", tf).get(b) == fresh.get(b), tf


def test_a_thin_session_the_vendor_answered_NOTHING_for_is_refused(recon):
    """Two isolated zero-volume rows are a whole D1 the vendor did not answer (no run, no volume to weigh): the
    whole-session rule alone refuses it."""
    sq, vendor, k = recon
    lo1, hi1 = _ts(4, 0, day=D1), _ts(20, 0, day=D1)
    keep = [_ts(9, 30, day=D1), _ts(12, 0, day=D1)]
    with sq._WRITE_LOCK:
        c = sq._conn()
        c.execute("DELETE FROM ohlcv WHERE ticker='SPY' AND tf='5' AND ts>=? AND ts<?", (lo1, hi1))
        c.commit()
    sq.put_bars("SPY", "5", [{"t": t, "o": 10.0, "h": 10.2, "l": 9.9, "c": 10.1, "v": 0} for t in keep])
    vendor["rows"][("SPY", "5")] = [b for b in vendor["rows"][("SPY", "5")] if not (lo1 <= b["t"] < hi1)]
    out = rb.run(NOW)
    assert out["vendor_gap"] == 1 and all(t in _tier(sq, "SPY", "5") for t in keep) and _sealed(sq) == STALE


def test_C4_a_native_tier_bar_over_a_deleted_key_is_kept_when_its_base_tier_is_not_held(recon):
    """No 15m held: the 60m is vendor-native. The stream print's deletion does not orphan the 60m bucket over it."""
    from api.services import bars_fetch
    sq, vendor, k = recon
    with sq._WRITE_LOCK:
        c = sq._conn()
        c.execute("DELETE FROM ohlcv WHERE ticker='SPY' AND tf='15'")
        c.commit()
    b60 = bars_fetch._derived_bucket_start("60", k["stream"])
    before = _tier(sq, "SPY", "60")[b60]
    out = rb.run(NOW)
    assert out["rows_deleted"] == 1 and _tier(sq, "SPY", "60").get(b60) == before


def test_C5_the_plan_derives_from_what_the_run_writes_not_from_every_vendor_bar(recon):
    """Three 5m rows off the vendor by an IMMATERIAL volume (90 shares each, under the 100 floor) stay as stored, so
    their 15m bucket stays as derived from them: the plan's derived counts equal the run's."""
    sq, vendor, k = recon
    ts = [_ts(14, 0, day=D1) + 300 * i for i in range(3)]
    rows = {int(r[0]): r for r in sq.get_bars("SPY", "5", 10 ** 6)}
    sq.put_bars("SPY", "5", [{"t": t, "o": rows[t][1], "h": rows[t][2], "l": rows[t][3], "c": rows[t][4],
                               "v": int(rows[t][5]) + 90} for t in ts])
    for tf, base in (("15", "5"), ("30", "15"), ("60", "15")):
        sq.put_bars("SPY", tf, _derive(sq, "SPY", tf, base))
    t = rb.reconcile_plan(NOW)["totals"]
    out = rb.run(NOW)
    assert out["derived_rows"] == sum(d["material"] + d["missing"] for d in t["derived"].values())
    assert out["derived_deleted"] == sum(d["delete"] for d in t["derived"].values())


# ── re-review of #3338: F1 (keys recorded first), F2 (an unreadable calendar blinds the day), F3 (ET days, legacy
#    snapshot), and the undo log ─────────────────────────────────────────────────────────────────────────────────────

def test_F2_an_unreadable_half_day_calendar_blinds_the_WHOLE_et_day(recon, monkeypatch):
    from api.services import halfday_gap
    sq, vendor, k = recon

    def boom(d):
        raise RuntimeError("calendar unreadable")
    monkeypatch.setattr(halfday_gap, "gap_window", boom)
    rb._BLIND.clear()
    assert rb._vendor_blind(k["stream"]) and rb._vendor_blind(_ts(19, 55, day=D1)) and rb._vendor_blind(_ts(4, 0, day=D1))
    rb._BLIND.clear()
    out = rb.run(NOW)
    assert k["stream"] in _tier(sq, "SPY", "5") and out["rows_deleted"] == 0      # nothing deleted on a blind day


def test_the_undo_log_holds_every_change_and_restores_5m_and_derived_together(recon):
    sq, vendor, k = recon
    before5 = _tier(sq, "SPY", "5")
    before15 = _tier(sq, "SPY", "15")
    rb.run(NOW)
    logged = {(r[0], r[1]): r[2] for r in sq._conn().execute("SELECT tf, ts, reason FROM reseal_changes")}
    assert logged[("5", k["stream"])] == "delete" and logged[("5", k["diff"])] == "replace"
    assert logged[("15", k["carry"])] == "derived-delete"
    assert _sealed(sq) == END
    out = rb.restore_changes("SPY")
    assert out["refused"] is None and out["restored"]["5"] >= 2 and out["restored"]["15"] >= 1
    after = _tier(sq, "SPY", "5")
    assert after[k["stream"]] == before5[k["stream"]] and after[k["diff"]] == before5[k["diff"]]
    assert _tier(sq, "SPY", "15")[k["carry"]] == before15[k["carry"]]
    # (U3) the restored rows are not the vendor-verified ones: the seal is lowered below the earliest restored key
    s5 = sq.series_meta("SPY", "5")["sealed_through"]
    assert s5 is None or s5 <= min(k["stream"], k["diff"])     # sealed_through is an exclusive end


def test_U3_restore_refuses_while_a_run_is_in_progress(recon, monkeypatch):
    sq, vendor, k = recon
    rb.run(NOW)
    monkeypatch.setattr(rb, "running", lambda: True)
    assert rb.restore_changes("SPY")["refused"]
    assert k["stream"] not in _tier(sq, "SPY", "5")


def test_U2_a_key_whose_history_starts_before_since_is_reported_not_restored(recon):
    sq, vendor, k = recon
    rb._log_changes("SPY", "5", {k["diff"]: (k["diff"], 1.0, 1.0, 1.0, 1.0, 1)}, [k["diff"]], "replace")
    cut = time.time() + 0.01
    while time.time() < cut:
        pass
    rb._log_changes("SPY", "5", {k["diff"]: (k["diff"], 2.0, 2.0, 2.0, 2.0, 2)}, [k["diff"]], "replace")
    now_row = _tier(sq, "SPY", "5")[k["diff"]]
    out = rb.restore_changes("SPY", since=cut)
    assert out["skipped"] == [["5", k["diff"]]] and out["restored"] == {}
    assert _tier(sq, "SPY", "5")[k["diff"]] == now_row


def test_U2_a_full_log_refuses_the_change_and_stops_the_run(recon, monkeypatch):
    sq, vendor, k = recon
    monkeypatch.setattr(rb, "CHANGES_MAX", 1)
    before = _tier(sq, "SPY", "5")
    out = rb.run(NOW)
    assert out["log_full"] and _tier(sq, "SPY", "5") == before          # nothing changed without its undo
    assert _state(sq) == {}                                             # the series is not recorded: retried later


def test_U2_trim_is_explicit_and_counts(recon):
    sq, vendor, k = recon
    rb._log_changes("SPY", "5", {k["diff"]: (k["diff"], 1.0, 1.0, 1.0, 1.0, 1)}, [k["diff"]], "replace")
    assert rb.trim_changes(time.time() + 1) == 1
    assert sq._conn().execute("SELECT COUNT(*) FROM reseal_changes").fetchone()[0] == 0


def test_the_undo_restores_the_FIRST_logged_value_of_a_key_changed_twice(recon):
    """Two changes of one key: restore puts back the row as it was BEFORE the first one, never an in-between value."""
    sq, vendor, k = recon
    original = _tier(sq, "SPY", "5")[k["diff"]]
    rb._log_changes("SPY", "5", {k["diff"]: (k["diff"], *original)}, [k["diff"]], "replace")
    mid = (original[0], original[1] + 1.0, original[2], original[3], original[4])
    rb._log_changes("SPY", "5", {k["diff"]: (k["diff"], *mid)}, [k["diff"]], "replace")
    sq.put_bars("SPY", "5", [{"t": k["diff"], "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1}])
    assert rb.restore_changes("SPY")["restored"] == {"5": 1}
    assert _tier(sq, "SPY", "5")[k["diff"]] == original


def test_U2_a_full_log_STOPS_the_run_no_later_series_is_read(recon, monkeypatch):
    sq, vendor, k = recon
    rows = _two_days(sq, vendor, "AAA")
    vendor["rows"][("AAA", "5")] = [b for b in rows if b["t"] != _ts(11, 0, day=D1)]   # its own stream print
    _seal(sq, "AAA", "5", STALE)
    monkeypatch.setattr(rb, "WORKERS", 1)
    monkeypatch.setattr(rb, "CHANGES_MAX", 0)                         # full before the first change
    calls = len(vendor["calls"])
    out = rb.run(NOW)
    assert out["log_full"] and len(vendor["calls"]) == calls + 1          # the first series stopped the run


def test_U2_trim_drops_only_the_rows_before_its_instant(recon):
    sq, vendor, k = recon
    rb._log_changes("SPY", "5", {k["diff"]: (k["diff"], 1.0, 1.0, 1.0, 1.0, 1)}, [k["diff"]], "replace")
    cut = time.time() + 0.01
    while time.time() < cut:
        pass
    rb._log_changes("SPY", "5", {k["stream"]: (k["stream"], 2.0, 2.0, 2.0, 2.0, 2)}, [k["stream"]], "replace")
    assert rb.trim_changes(cut) == 1
    assert [r[0] for r in sq._conn().execute("SELECT ts FROM reseal_changes")] == [k["stream"]]


# ── (2026-11-30) a split is a basis, not a difference: the reconcile refuses it, the split repair moves every tier ──

def _on_basis(sq, sym, tf, k, lo, hi):
    """Restore `sym`'s `tf` rows in [lo, hi) to `k` x their price and 1/k their volume (the RAW basis of a split)."""
    rows = [(int(r[0]), r[1], r[2], r[3], r[4], r[5]) for r in sq.get_bars(sym, tf, 10 ** 6) if lo <= int(r[0]) < hi]
    sq.put_bars(sym, tf, [{"t": t, "o": o * k, "h": h * k, "l": l * k, "c": c * k, "v": max(1, int(round(v / k)))}
                          for t, o, h, l, c, v in rows])


@pytest.mark.parametrize("k", [8.0, 0.5])            # SNDK's 1:8 forward, SSG's 2:1 reverse
def test_a_series_stored_on_a_split_basis_is_refused_and_untouched(rbenv, k):
    sq, vendor = rbenv
    _two_days(sq, vendor)
    _on_basis(sq, "SPY", "5", k, _ts(4, 0, day=D1), _ts(20, 0, day=D1))      # D1 raw, the vendor adjusted
    _seal(sq, "SPY", "5", STALE)
    before = _tier(sq, "SPY", "5")
    p = rb.reconcile_plan(NOW)
    assert p["totals"]["split_basis_series"] == 1 and p["series"][0]["split_basis"] == pytest.approx(k, rel=1e-3)
    out = rb.run(NOW)
    assert out.get("split_basis") == 1 and _tier(sq, "SPY", "5") == before and _sealed(sq) == STALE


def test_holes_and_genuine_diffs_are_not_a_split(recon):
    sq, vendor, k = recon
    a = rb._assess("SPY", "5", int(STALE) - int(STALE) % 300, int(END), vendor["rows"][("SPY", "5")])
    assert not a["split"] and not a["refuse"]


def test_the_split_backstop_is_a_cluster():
    split8 = [((t, 10.0, 10.0, 10.0, 10.0, 100), {"c": 10.0 / 8, "v": 800}) for t in range(30)]
    assert rb.split_basis(split8) == pytest.approx(8.0)
    assert rb.split_basis(split8[:2]) == 0.0                           # under SPLIT_CLUSTER rows: no call
    close_only = [((t, 10.0, 10.0, 10.0, 10.0, 100), {"c": 10.01, "v": 100}) for t in range(30)]
    assert rb.split_basis(close_only) == 0.0                           # genuine small diffs (k ~ 1) are no split
    odd = [((t, 10.0, 10.0, 10.0, 10.0, 100), {"c": 10.0 / 1.16, "v": 100}) for t in range(30)]   # 1.16: no p/q
    assert rb.split_basis(odd) == 0.0                                  # not rational, no volume move: no split


def _pairs(n, k, vk=None, price=10.0, start=0):
    vk = k if vk is None else vk
    return [((t, price, price, price, price, 100), {"c": price / k, "v": int(round(100 * vk))})
            for t in range(start, start + n)]


def test_review3386_five_pre_split_60m_rows_at_k8_are_caught():
    assert rb.split_basis(_pairs(5, 8.0)) == pytest.approx(8.0)


def test_review3386_genuine_diffs_never_dilute_a_real_split():
    genuine = [((t, 10.0, 10.0, 10.0, 10.0, 100), {"c": 10.02, "v": 100}) for t in range(10 ** 4, 10 ** 4 + 300)]
    assert rb.split_basis(_pairs(1990, 8.0) + genuine) == pytest.approx(8.0)
    assert rb.split_basis(genuine + _pairs(5, 8.0)) == pytest.approx(8.0)   # a minority of split rows still counts


def test_review3386_a_3_for_2_split_and_a_sub_dime_1_for_10():
    assert rb.split_basis(_pairs(10, 1.5)) == pytest.approx(1.5)
    assert rb.split_basis(_pairs(10, 0.1, price=0.005)) == pytest.approx(0.1)    # $0.05 -> $0.005 after a 1:10


def test_review3386_a_stock_dividend_is_caught_by_the_split_list(rbenv, monkeypatch):
    """A factor that is no small rational, the volume unmoved (a stock dividend): only the vendor's split list can
    say it, and does (the cluster backstop alone would not)."""
    sq, vendor = rbenv
    rows = _two_days(sq, vendor)
    ex = datetime(*D2).date().isoformat()
    monkeypatch.setattr(rb, "_ticker_splits", lambda *a: ([(ex, 1.16)], True))     # 1.16: no p/q <= 20, volume unmoved
    d1 = [b for b in rows if b["t"] < _ts(4, 0, day=D2)]
    sq.put_bars("SPY", "5", [dict(b, o=b["o"] * 1.16, h=b["h"] * 1.16, l=b["l"] * 1.16, c=b["c"] * 1.16) for b in d1])
    _seal(sq, "SPY", "5", STALE)
    before = _tier(sq, "SPY", "5")
    out = rb.run(NOW)
    assert out["split_basis"] == 1 and _tier(sq, "SPY", "5") == before


def test_review3386_post_ex_date_genuine_diffs_still_reconcile(rbenv, monkeypatch):
    """The list names a split on D2, the D1 rows already sit on the vendor's basis: D2's genuine diff is replaced."""
    sq, vendor = rbenv
    rows = _two_days(sq, vendor)
    monkeypatch.setattr(rb, "_ticker_splits", lambda *a: ([(datetime(*D2).date().isoformat(), 8.0)], True))
    k = _ts(12, 0, day=D2)
    b = next(x for x in rows if x["t"] == k)
    sq.put_bars("SPY", "5", [dict(b, h=b["h"] + 3.0)])
    _seal(sq, "SPY", "5", STALE)
    out = rb.run(NOW)
    assert out.get("split_basis", 0) == 0 and out["rows_replaced"] == 1 and _tier(sq, "SPY", "5")[k] == _key(b)


def test_review3386_an_unreadable_split_list_fails_closed_on_a_cluster(rbenv, monkeypatch):
    sq, vendor = rbenv
    _two_days(sq, vendor)
    monkeypatch.setattr(rb, "_ticker_splits", lambda *a: (None, True))
    _on_basis(sq, "SPY", "5", 8.0, _ts(11, 0, day=D1), _ts(11, 30, day=D1))  # a few rows only, inside the window
    _seal(sq, "SPY", "5", STALE)
    out = rb.run(NOW)
    assert out["split_basis"] == 1


def test_review3386_a_rational_k_with_the_volume_unmoved_and_an_irrational_k_with_it_moved():
    assert rb.split_basis(_pairs(10, 1.5, vk=1.0)) == pytest.approx(1.5)     # a feed that left the volume alone
    assert rb.split_basis(_pairs(10, 1.16)) == pytest.approx(1.16)             # no p/q, but the volume moved by 1/k
    assert rb.split_basis(_pairs(10, 1.16, vk=1.0)) == 0.0                     # neither: no split


def test_review3386_a_sub_dime_name_rounded_to_the_store_grain_is_still_a_cluster():
    """1:10 reverse on a $0.005 name: the stored raw closes are the vendor's / 10 ROUNDED to 4 dp, off by more than
    0.5% relative, within the 0.0001 absolute floor."""
    pairs = [((t, c / 10, c / 10, c / 10, round(c / 10, 4), 1000), {"c": c, "v": 100})
             for t, c in enumerate([0.0537, 0.0543, 0.0551, 0.0538, 0.0549])]
    assert rb.split_basis(pairs) == pytest.approx(0.1, rel=0.02)


def test_P1_a_split_executed_AFTER_the_window_still_sets_its_basis(rbenv, monkeypatch):
    """SNDK's shape: the stored rows raw through day N, the split executed on N+1 (after the window's newest row), and
    only TWO diff rows in the window (under any cluster): the PRIMARY (the split list up to today) refuses it."""
    sq, vendor = rbenv
    rows = _two_days(sq, vendor)
    ex = "2026-11-12"                                                 # the day after D2, past the window
    monkeypatch.setattr(rb, "_ticker_splits", lambda *a: ([(ex, 8.0)], True))
    two = [b for b in rows if b["t"] in (_ts(11, 0, day=D2), _ts(11, 5, day=D2))]
    sq.put_bars("SPY", "5", [dict(b, o=b["o"] * 8, h=b["h"] * 8, l=b["l"] * 8, c=b["c"] * 8, v=max(1, b["v"] // 8))
                             for b in two])
    _seal(sq, "SPY", "5", STALE)
    before = _tier(sq, "SPY", "5")
    out = rb.run(NOW)
    assert out["split_basis"] == 1 and _tier(sq, "SPY", "5") == before


def test_P1_the_split_list_is_read_once_per_ticker_per_day_and_counted(monkeypatch):
    """The real reader (no fixture stub): from the floor to today, a finite timeout, one read per ticker per day."""
    calls = []
    import types
    from api.services import massive_adapter

    def pages(path, **kw):
        calls.append((path, kw.get("params"), kw.get("timeout")))
        return types.SimpleNamespace(value=[{"execution_date": "2026-11-20", "split_from": 1, "split_to": 8}])
    rb._SPLITS_CACHE.clear()
    monkeypatch.setattr(massive_adapter, "get_pages", pages)
    monkeypatch.setattr(rb, "_take", lambda: None)
    monkeypatch.setattr(bls, "_settle_take", lambda: None)
    a, f1 = rb._ticker_splits("SNDK")
    b, f2 = rb._ticker_splits("SNDK")
    assert a == b == [("2026-11-20", 8.0)] and (f1, f2) == (True, False) and len(calls) == 1
    params, timeout = calls[0][1], calls[0][2]
    assert params["execution_date.gte"] == rb.SPLIT_LIST_FLOOR and timeout and timeout < 60
    rb._SPLITS_CACHE.clear()


def test_P1_an_unreadable_split_list_is_counted(rbenv, monkeypatch):
    sq, vendor = rbenv
    _two_days(sq, vendor)
    monkeypatch.setattr(rb, "_ticker_splits", lambda *a: (None, True))
    _seal(sq, "SPY", "5", STALE)
    p = rb.reconcile_plan(NOW)
    assert p["totals"]["split_list_unreadable"] == 1
    out = rb.run(NOW)
    assert out["split_list_unreadable"] == 1


def test_an_unreadable_split_list_is_retried_after_five_minutes_not_cached_for_the_day(monkeypatch):
    from api.services import massive_adapter
    calls = []

    def boom(*a, **k):
        calls.append(1)
        raise RuntimeError("503")
    rb._SPLITS_CACHE.clear()
    monkeypatch.setattr(massive_adapter, "get_pages", boom)
    monkeypatch.setattr(rb, "_take", lambda: None)
    monkeypatch.setattr(bls, "_settle_take", lambda: None)
    assert rb._ticker_splits("SNDK") == (None, True)
    assert rb._ticker_splits("SNDK") == (None, False) and len(calls) == 1      # within 5 min: no new call
    real = rb.time.time
    monkeypatch.setattr(rb.time, "time", lambda: real() + rb.SPLIT_LIST_RETRY_S + 1)
    assert rb._ticker_splits("SNDK") == (None, True) and len(calls) == 2       # after 5 min: read again
    rb._SPLITS_CACHE.clear()


# ── fix-forwards of #3338: the series' whole undo budget is reserved first; inserts are logged and undone ───────────

def test_FF1_a_log_that_cannot_hold_the_whole_series_changes_NOTHING(recon, monkeypatch):
    """The 5m changes alone would fit (2 rows) but the derived tiers' would not: refused before the first write, so the
    5m is never reconciled with its derived tiers half done."""
    sq, vendor, k = recon
    monkeypatch.setattr(rb, "CHANGES_MAX", 2)
    before = {tf: _tier(sq, "SPY", tf) for tf in ("5", "15", "30", "60")}
    out = rb.run(NOW)
    assert out["log_full"] and {tf: _tier(sq, "SPY", tf) for tf in ("5", "15", "30", "60")} == before
    assert sq._conn().execute("SELECT COUNT(*) FROM reseal_changes").fetchone()[0] == 0


def test_FF2_restore_returns_the_EXACT_prior_state_inserts_included(recon):
    """A bucket the vendor fills (the store lacked it) is logged as an insert; restore deletes it again, so every tier
    is exactly as before the run."""
    sq, vendor, k = recon
    hole = _ts(15, 0, day=D1)
    with sq._WRITE_LOCK:
        c = sq._conn()
        c.execute("DELETE FROM ohlcv WHERE ticker='SPY' AND tf='5' AND ts=?", (hole,))
        c.commit()
    before = {tf: _tier(sq, "SPY", tf) for tf in ("5", "15", "30", "60")}
    rb.run(NOW)
    assert hole in _tier(sq, "SPY", "5")                                   # the vendor filled it
    reasons = {r[0] for r in sq._conn().execute("SELECT reason FROM reseal_changes WHERE tf='5' AND ts=?", (hole,))}
    assert reasons == {"insert"}
    rb.restore_changes("SPY")
    assert {tf: _tier(sq, "SPY", tf) for tf in ("5", "15", "30", "60")} == before


def test_review3360_a_reservation_is_real_two_threads_near_the_cap(recon, monkeypatch):
    """Two workers each reserving MAX/2 + 1: the second refuses BEFORE any write (the first's reservation counts)."""
    import threading
    monkeypatch.setattr(rb, "CHANGES_MAX", 10)
    got = {}
    first_in = threading.Event()
    go_on = threading.Event()

    def a():
        rb._reserve_changes(6)
        first_in.set()
        go_on.wait(5)
        rb._release_reserve()

    def b():
        first_in.wait(5)
        try:
            rb._reserve_changes(6)
            got["b"] = "reserved"
        except rb.UndoLogFull:
            got["b"] = "refused"
        finally:
            go_on.set()
    ta, tb = threading.Thread(target=a), threading.Thread(target=b)
    ta.start(); tb.start(); ta.join(5); tb.join(5)
    assert got["b"] == "refused" and rb._reserved == 0      # and everything reserved was given back


def test_review3360_a_series_gives_back_what_it_did_not_log(recon, monkeypatch):
    """A series that reserved and then failed before logging all of it (a write raised) gives the rest back."""
    sq, vendor, k = recon
    rb.run(NOW)
    assert rb._reserved == 0
    rb._reset_for_tests()
    sq2 = sq

    def boom(*a, **kw):
        raise RuntimeError("the log write failed")
    monkeypatch.setattr(rb, "_log_changes", boom)              # after the reservation, before anything is logged
    rows = _two_days(sq, vendor, "BBB")
    vendor["rows"][("BBB", "5")] = [b for b in rows if b["t"] != _ts(11, 0, day=D1)]
    _seal(sq, "BBB", "5", STALE)
    out = rb.run(NOW)
    assert out["failed"] == 1 and rb._reserved == 0



def test_review3360_logged_rows_leave_the_reservation(recon, monkeypatch):
    """What a series logs is no longer reserved: held + reserved never counts a row twice."""
    sq, vendor, k = recon
    monkeypatch.setattr(rb, "CHANGES_MAX", 10)
    rb._reserve_changes(6)
    rb._log_changes("SPY", "5", {}, [k["diff"] + 300 * i for i in range(6)], "replace")   # six inserts logged
    rb._reserve_changes(4)                                       # 6 held + 0 reserved + 4 = 10: fits
    rb._release_reserve()
    assert rb._reserved == 0


def test_R1_a_log_and_consume_between_the_read_and_the_check_cannot_slip_a_reservation_through(recon, monkeypatch):
    """B holds a reservation of 6 (MAX 10) and logs it while A reserves 5. A must count B either as reserved or as
    held, never as neither: A refuses."""
    import threading
    import time as _t
    sq, vendor, k = recon
    monkeypatch.setattr(rb, "CHANGES_MAX", 10)
    b_ready, b_done = threading.Event(), threading.Event()

    def b():
        rb._reserve_changes(6)
        b_ready.set()
        go.wait(5)
        rb._log_changes("SPY", "5", {}, [k["diff"] + 300 * i for i in range(6)], "replace")
        b_done.set()
    go = threading.Event()
    tb = threading.Thread(target=b)
    tb.start()
    b_ready.wait(5)
    a_thread = threading.get_ident()
    real_held = rb._changes_held

    def held_then_let_b_log(c):
        v = real_held(c)
        if threading.get_ident() == a_thread:
            go.set()                                  # B logs and consumes now, between A's read and its check
        return v
    monkeypatch.setattr(rb, "_changes_held", held_then_let_b_log)
    real_lock = rb._reserved_lock

    class SlowForA:
        def __enter__(self):
            if threading.get_ident() == a_thread:
                _t.sleep(0.3)
            return real_lock.__enter__()

        def __exit__(self, *e):
            return real_lock.__exit__(*e)
    monkeypatch.setattr(rb, "_reserved_lock", SlowForA())
    with pytest.raises(rb.UndoLogFull):
        rb._reserve_changes(5)
    go.set()
    tb.join(5)


def test_R2_the_backstop_leaves_room_only_up_to_what_others_reserved(recon, monkeypatch):
    sq, vendor, k = recon
    monkeypatch.setattr(rb, "CHANGES_MAX", 10)
    monkeypatch.setattr(rb, "_reserved", 8)                    # 8 reserved by another series
    with pytest.raises(rb.UndoLogFull):
        rb._log_changes("SPY", "5", {}, [k["diff"] + 300 * i for i in range(3)], "replace")   # 0 + 3 > 10 - 8
    rb._log_changes("SPY", "5", {}, [k["diff"] + 300 * i for i in range(2)], "replace")       # 2 fits


def test_a_vendor_split_row_with_ratio_0_is_not_listed(monkeypatch):
    from api.services import massive_adapter
    rb._SPLITS_CACHE.clear()
    monkeypatch.setattr(rb, "_take", lambda: None)
    monkeypatch.setattr(bls, "_settle_take", lambda: None)
    monkeypatch.setattr(massive_adapter, "get_pages", lambda *a, **k: [
        {"execution_date": "2026-01-02", "split_from": 1, "split_to": 0},
        {"execution_date": "2026-03-02", "split_from": 1, "split_to": 4}])
    out, fetched = rb._ticker_splits("ZRO")
    assert out == [("2026-03-02", 4.0)] and fetched
    rb._SPLITS_CACHE.clear()



# ── 2026-12-01: an EMPTY vendor answer over a window the store holds nothing in is NO-TRADES, not a failed read ───────
def _dead(sq, vendor, sym, rows_after_seal=False):
    """A covered 5m series whose last stored rows end BEFORE its seal (a halted / delisted name), the vendor silent."""
    end = (11, 0) if rows_after_seal else (9, 55)
    base = _ts(4, 0, day=D1) - _ts(4, 0)                                  # on D1, the seal's day
    sq.put_bars(sym, "5", [dict(r, t=r["t"] + base) for r in _rows(5, start=(4, 0), end=end)])
    vendor["rows"][(sym, "5")] = []
    with bls._lock:
        bls._covered5.add(sym)
    _seal(sq, sym, "5", STALE)


def test_NT_an_empty_answer_with_nothing_stored_is_no_trades_not_failed(rbenv):
    sq, vendor = rbenv
    _dead(sq, vendor, "DEAD")
    out = rb.run(NOW)
    assert out.get("no_trades") == 1 and out["failed"] == 0, out
    assert _state(sq) == {("DEAD", "5"): "no-trades"}
    assert _sealed(sq, "DEAD") == STALE                                  # nothing sealed, nothing written


def test_NT_an_empty_answer_over_STORED_rows_is_still_a_failed_read(rbenv):
    sq, vendor = rbenv
    _dead(sq, vendor, "GAP", rows_after_seal=True)
    out = rb.run(NOW)
    assert out["failed"] == 1 and not out.get("no_trades"), out
    assert _state(sq) == {("GAP", "5"): "failed"}


def test_NT_the_reconcile_plan_counts_no_trades_apart_from_read_failures(rbenv):
    sq, vendor = rbenv
    _dead(sq, vendor, "DEAD")
    _dead(sq, vendor, "GAP", rows_after_seal=True)
    p = rb.reconcile_plan(NOW)
    t = p["totals"]
    assert (t["no_trades"], t["read_failed"]) == (1, 1), t
    by = {r["series"]: r for r in p["series"]}
    assert by["DEAD:5"] == {"series": "DEAD:5", "no_trades": True} and by["GAP:5"]["error"] == "empty"



def test_NT_a_window_holding_only_v0_carries_is_no_trades_too(rbenv):
    """CCII:5 / DV / FERA:5 on 11-30: after the seal the store holds only zero-volume carries, the vendor nothing."""
    sq, vendor = rbenv
    _dead(sq, vendor, "CRY")
    k = int(STALE) + 3600
    sq.put_bars("CRY", "5", [{"t": k, "o": 9.0, "h": 9.0, "l": 9.0, "c": 9.0, "v": 0}])   # a carry inside the window
    out = rb.run(NOW)
    assert out.get("no_trades") == 1 and out["failed"] == 0, out


# ---- the re-heal's own rows are trimmed by themselves (2026-12-10) -----------------------------------------------------

def _log_rows(sq, rows):
    """rows = [(reason, held before?, age in days)]: one undo row each, in order."""
    for i, (reason, held, days) in enumerate(rows):
        rb._log_changes("S", "5", {i: (i, 1.0, 1.0, 1.0, 1.0, 5)} if held else {}, [i], reason)
        sq._conn().execute("UPDATE reseal_changes SET at=? WHERE ts=?", (time.time() - days * 86400, i))
    sq._conn().commit()


def _left(sq):
    return [r[0] for r in sq._conn().execute("SELECT ts FROM reseal_changes ORDER BY id")]


@pytest.mark.parametrize("batch", [1, 2, 3, 2000])
def test_the_reheals_old_rows_go_and_nothing_else(rbenv, batch):
    sq, _v = rbenv
    _log_rows(sq, [("reseal", True, 30), ("pm-reheal", True, 20), ("pm-reheal", False, 20), ("reseal", False, 20),
                   ("settle", True, 12), ("pm-reheal", True, 9), ("pm-reheal", True, 3), ("pm-reheal", False, 1)])
    before = time.time() - 7 * 86400
    assert rb.trim_reason("pm-reheal", before, batch=batch) == 3
    assert _left(sq) == [0, 3, 4, 6, 7] and rb.changes_held() == 5
    assert rb.trim_reason("pm-reheal", before, batch=batch) == 0 and rb.changes_held() == 5
    assert rb.trim_reason("pm-reheal", time.time() - 2 * 86400, batch=batch) == 1
    assert _left(sq) == [0, 3, 4, 7] and rb.changes_held() == 4


def test_what_was_trimmed_makes_room(rbenv, monkeypatch):
    sq, _v = rbenv
    monkeypatch.setattr(rb, "CHANGES_MAX", 4)
    _log_rows(sq, [("reseal", True, 30), ("pm-reheal", True, 20), ("pm-reheal", True, 20), ("reseal", True, 1)])
    with pytest.raises(rb.UndoLogFull):
        rb._log_changes("S", "5", {}, [9], "reseal")
    rb.trim_reason("pm-reheal", time.time() - 7 * 86400)
    rb._log_changes("S", "5", {}, [9, 10], "reseal")
    with pytest.raises(rb.UndoLogFull):
        rb._log_changes("S", "5", {}, [11], "reseal")


def test_a_trim_before_the_oldest_row_is_not_subtracted_twice(rbenv):
    sq, _v = rbenv
    _log_rows(sq, [("pm-reheal", True, 20), ("pm-reheal", True, 20), ("reseal", True, 10), ("reseal", True, 9),
                   ("pm-reheal", True, 8), ("reseal", True, 1)])
    rb.trim_reason("pm-reheal", time.time() - 8.5 * 86400)
    assert _left(sq) == [2, 3, 4, 5] and rb.changes_held() == 4
    rb.trim_reason("pm-reheal", time.time() - 7 * 86400)
    assert _left(sq) == [2, 3, 5] and rb.changes_held() == 3
    rb.trim_changes(time.time() - 9.5 * 86400)                        # the operator's own, of the oldest rows
    assert _left(sq) == [3, 5] and rb.changes_held() == 2
    rb.trim_changes(time.time() - 2 * 86400)
    assert _left(sq) == [5] and rb.changes_held() == 1


@pytest.mark.parametrize("batch", [1, 2, 3, 4, 2000])
def test_the_log_is_never_said_to_hold_less_than_it_does(rbenv, batch):
    """The oldest rows are the trimmed ones: they are outside the span already."""
    sq, _v = rbenv
    _log_rows(sq, [("pm-reheal", True, 20), ("pm-reheal", True, 20), ("reseal", True, 20), ("pm-reheal", True, 20),
                   ("reseal", True, 1)])
    assert rb.trim_reason("pm-reheal", time.time() - 7 * 86400, batch=batch) == 3
    assert _left(sq) == [2, 4] and rb.changes_held() >= 2


def test_the_newest_row_stays_so_no_id_comes_back(rbenv):
    sq, _v = rbenv
    _log_rows(sq, [("reseal", True, 30), ("pm-reheal", True, 20), ("pm-reheal", True, 20)])
    rb.trim_reason("pm-reheal", time.time() - 7 * 86400)
    assert _left(sq) == [0, 2] and rb.changes_held() == 2
    rb._log_changes("S", "5", {}, [9], "reseal")
    assert rb.changes_held() == 3 and [r[0] for r in sq._conn().execute("SELECT id FROM reseal_changes ORDER BY id")] == [1, 3, 4]


def test_a_trim_that_cannot_run_stops_nothing(rbenv, monkeypatch):
    from api.services import bars_sqlite
    sq, _v = rbenv
    assert rb.trim_reason("pm-reheal", time.time()) == 0 and rb.changes_held() == 0, "no log yet"

    def no():
        raise RuntimeError("locked")
    monkeypatch.setattr(bars_sqlite, "_conn", no)
    assert rb.trim_reason("pm-reheal", time.time()) == 0 and rb.changes_held() is None


def test_the_reheals_inserts_are_named_and_still_restored(rbenv):
    sq, _v = rbenv
    c = sq._conn()
    rb._log_changes("S", "5", {}, [1], "pm-reheal")
    rb._log_changes("S", "5", {}, [2], "reseal")
    with sq._WRITE_LOCK:
        rb._log_in_txn(c, "S", "15", {}, [3], "pm-reheal")
        c.commit()
    assert [r[0] for r in c.execute("SELECT reason FROM reseal_changes ORDER BY ts")] == [
        "pm-reheal insert", "insert", "pm-reheal insert"]
