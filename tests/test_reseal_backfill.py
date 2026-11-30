"""The one-off reseal backfill (api/services/reseal_backfill.py, 2026-11-29).

Covered series' seals stood still from 2026-11-17 (no provider heal on the read path). The backfill reads each covered
series once from its seal to the last closed session, replaces material differences, and advances the seal only when
the vendor holds every stored row (a stream-only row never seals) and the read starts at the seal. Resumable,
idempotent, leader-only, never during the settle; `plan` is read-only. A stubbed vendor; a real bars.db in a temp dir.
"""
from __future__ import annotations

import sqlite3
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


def test_a_stream_only_row_in_the_first_session_seals_nothing_and_is_not_retried(rbenv):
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


def test_R1_a_stream_only_row_later_seals_up_to_its_session_start(rbenv):
    """Contiguity holds up to the first session with a row only the stream wrote: seal through the session before."""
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
