"""In market hours, a background write's rows INSIDE the stored span hold the write lock only for what changes (2026-12-17).

bars-api with BARS_DERIVE_FROM_BASE=1, 12:45Z (07:45 ET, pre-market): five holds of 0.9-6.9 s, every one
`_put_bars_bounded_now`'s inside-span transaction, beside a 5,399-row QQQ D re-fetch. The inside rows went in ONE
transaction: D / W / M compared nothing with the store (their reads pass the read door), so a daily re-fetch rewrote
its whole history, unchanged rows too; an add-only write (the 15m the store lacks, a fallback answer) went in one
transaction too, though it replaces nothing. These rails pin, with the guarantees kept:
  * a row the write leaves as it is is not written: a D twin read AS STORED (never through the read door), a held key
    of an add-only write;
  * fills with no rewrite beside them go in short slices, one history bump for the write;
  * a correction (its rewrites and the fills beside them) is still ONE transaction, never seen half applied.
And the `[derive-from-base]` line comes on its cadence after any queue pass, not only after a plan.
Synthetic stores only; every price is an invented number.
"""
from __future__ import annotations

import datetime as _dt
import json
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_corrections as K
from api.services import bars_fetch, bars_sqlite
from api.services import rth_write_budget as rth

ET = ZoneInfo("America/New_York")


@pytest.fixture
def real_store(tmp_path, monkeypatch):
    monkeypatch.setenv("BARS_RTH_DEFERRED_DB", str(tmp_path / "rth_deferred.db"))
    monkeypatch.setattr(rth, "_start_runner_locked", lambda: None)
    monkeypatch.setattr(rth.time, "sleep", lambda s: None)
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite.bump_db_epoch()
    bars_sqlite.init_db()
    yield
    bars_sqlite.bump_db_epoch()


def _sessions(n, start=_dt.date(2005, 9, 1)):
    from api.services import session_calendar
    out, d = [], start
    while len(out) < n:
        if session_calendar.is_trading_day(d):
            out.append(d)
        d += _dt.timedelta(days=1)
    return out


def _daily(days, c=50.0):
    return [{"t": d.isoformat(), "o": 50.0, "h": 51.0, "l": 49.0, "c": c, "v": 1000} for d in days]


def _fifteen(days):
    out = []
    for d in days:
        t0 = int(_dt.datetime(d.year, d.month, d.day, 9, 30, tzinfo=ET).timestamp())
        out += [{"t": t0 + k * 900, "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.0, "v": 7} for k in range(26)]
    return out


def _record_puts(monkeypatch):
    real, calls = bars_sqlite.put_bars, []

    def put(ticker, tf, rows, *a, **k):
        calls.append((sorted(str(b["t"]) if k.get("date_tf") else int(b["t"]) for b in rows),
                      k.get("history_acc") is not None))
        return real(ticker, tf, rows, *a, **k)
    monkeypatch.setattr(bars_fetch._sqlite, "put_bars", put)
    bumps = []
    real_bump = bars_sqlite.bump_history_once
    monkeypatch.setattr(bars_fetch._sqlite, "bump_history_once", lambda acc: bumps.append(1) or real_bump(acc))
    return calls, bumps


# ── D / W / M: a re-fetch of the whole history writes only what changed ─────────────────────────────────────────────

def test_a_daily_refetch_of_the_whole_history_writes_only_the_rows_that_change(real_store, monkeypatch):
    days = _sessions(900)
    bars_sqlite.put_bars("DLY", "D", _daily(days), date_tf=True)
    fetched = _daily(days)
    fetched[-1]["c"] = 50.5                                    # the vendor's newest close moved; 899 rows are twins
    calls, bumps = _record_puts(monkeypatch)
    monkeypatch.setattr(rth, "TEST_MARKET_HOURS", True)
    assert bars_fetch._put_bars_bounded("DLY", "D", fetched, date_tf=True) == len(fetched)
    assert [ts for ts, _ in calls] == [[days[-1].isoformat()]], "only the changed row is written, in one put"
    assert bumps == []                                         # one put: put_bars' own bump, as before
    held = {int(r[0]): r[4] for r in bars_sqlite.get_bars_since("DLY", "D", 0)}
    assert held[int(days[-1].strftime("%Y%m%d"))] == 50.5 and len(held) == 900


def test_a_daily_twin_is_judged_on_the_row_AS_STORED_never_the_read_doors(real_store, monkeypatch):
    """The door serves a corrected low for every row; the vendor's rows equal what is STORED. Read through the door,
    every row would look changed and the whole history would be rewritten in one transaction (a correction baked in)."""
    days = _sessions(700)
    bars_sqlite.put_bars("DOR", "D", _daily(days), date_tf=True)
    real_apply = K.apply_rows

    def door(ticker, tf, rows, src="store"):
        if K._raw.get() or str(tf).upper() not in K.DATE_TFS:
            return real_apply(ticker, tf, rows, src)
        return [(r[0], r[1], r[2], 48.0, r[4], r[5]) for r in rows]   # a corrected low on every row
    monkeypatch.setattr(K, "apply_rows", door)
    assert bars_sqlite.get_bars_since("DOR", "D", 0)[0][3] == 48.0     # the door is live in this test
    calls, _ = _record_puts(monkeypatch)
    monkeypatch.setattr(rth, "TEST_MARKET_HOURS", True)
    assert bars_fetch._put_bars_bounded("DOR", "D", _daily(days), date_tf=True) == 700
    assert calls == [], "every row is a twin of the stored row: nothing is written"


def test_a_daily_row_equal_at_the_grain_is_not_written(real_store, monkeypatch):
    days = _sessions(600)
    bars_sqlite.put_bars("GRN", "D", _daily(days), date_tf=True)
    fetched = _daily(days)
    for b in fetched[:550]:
        b["c"] = 50.0000004                                    # the same price at the store's grain
    calls, _ = _record_puts(monkeypatch)
    monkeypatch.setattr(rth, "TEST_MARKET_HOURS", True)
    assert bars_fetch._put_bars_bounded("GRN", "D", fetched, date_tf=True) == 600
    assert calls == []


# ── add-only writes and fills: they replace nothing, so they go in slices ───────────────────────────────────────────

def _holed(sym, n_days):
    """A 15m series of `n_days` sessions whose every other session is missing: (stored rows, the missing rows)."""
    days = _sessions(n_days, _dt.date(2016, 6, 30))
    have = [b for i, d in enumerate(days) for b in _fifteen([d]) if i % 2 == 0]
    lack = [b for i, d in enumerate(days) for b in _fifteen([d]) if i % 2 == 1]
    bars_sqlite.put_bars(sym, "15", have)
    return have, lack


def test_an_add_only_write_inside_the_span_goes_in_slices_and_skips_what_is_held(real_store, monkeypatch):
    have, lack = _holed("ADD", 81)                             # 40 missing sessions inside the span: 1,040 fills
    h0 = bars_sqlite.series_meta("ADD", "15")["history_rev"]
    # a fallback's answer: the held rows on ANOTHER volume basis (an add-only write never replaces them), the holes too
    rows = sorted([{**b, "v": 9} for b in have] + lack, key=lambda b: b["t"])
    calls, bumps = _record_puts(monkeypatch)
    monkeypatch.setattr(rth, "TEST_MARKET_HOURS", True)
    assert bars_fetch._put_bars_bounded("ADD", "15", rows, on_conflict="ignore") == len(rows)
    written = [t for ts, _ in calls for t in ts]
    assert sorted(written) == sorted(int(b["t"]) for b in lack), "a held key of an add-only write is not written"
    sizes = [len(ts) for ts, _ in calls]                       # the first slice SLICE_FIRST_ROWS, each later one sized
    assert len(sizes) > 1 and sizes[0] <= rth.SLICE_FIRST_ROWS and max(sizes) <= rth.SLICE_MAX_ROWS, sizes  # by its hold
    # (2026-12-22, review of #6038 Q1) newest hole first: the contiguous tail a reader serves grows into the fills
    # (each call's keys are recorded sorted: the slices themselves go newest first)
    slices = [ts for ts, _ in calls]
    assert all(a[0] > b[-1] for a, b in zip(slices, slices[1:])), "fills go newest first"
    assert all(acc for _, acc in calls) and bumps == [1], "slices bump rev only; one history bump"
    assert rth.pending_bumps() == []
    held = {int(r[0]): r[5] for r in bars_sqlite.get_bars_since("ADD", "15", 0)}
    assert len(held) == len(rows) and all(held[int(b["t"])] == 7 for b in have), "no held row was replaced"
    assert bars_sqlite.series_meta("ADD", "15")["history_rev"] > h0


def test_fills_with_no_rewrite_beside_them_go_in_slices(real_store, monkeypatch):
    have, lack = _holed("FIL", 81)
    calls, bumps = _record_puts(monkeypatch)
    monkeypatch.setattr(rth, "TEST_MARKET_HOURS", True)
    rows = sorted(have + lack, key=lambda b: b["t"])           # a replacing write: the held rows are twins
    assert bars_fetch._put_bars_bounded("FIL", "15", rows) == len(rows)
    sizes = [len(ts) for ts, _ in calls]
    assert len(sizes) > 1 and sizes[0] <= rth.SLICE_FIRST_ROWS and max(sizes) <= rth.SLICE_MAX_ROWS, sizes
    assert sorted(t for ts, _ in calls for t in ts) == sorted(int(b["t"]) for b in lack)
    assert bumps == [1]


def test_a_correction_stays_one_transaction_with_the_fills_beside_it(real_store, monkeypatch):
    """A re-basis (every held row rewritten) arriving with fills: the rewrites AND the fills land in ONE transaction,
    so no reader sees new-basis rows beside old-basis ones."""
    have, lack = _holed("COR", 81)
    rows = []
    for b in sorted(have + lack, key=lambda b: b["t"]):
        rows.append({**b, "o": b["o"] / 2, "h": b["h"] / 2, "l": b["l"] / 2, "c": b["c"] / 2, "v": b["v"] * 2})
    calls, _ = _record_puts(monkeypatch)
    monkeypatch.setattr(rth, "TEST_MARKET_HOURS", True)
    assert bars_fetch._put_bars_bounded("COR", "15", rows) == len(rows)
    assert [len(ts) for ts, _ in calls] == [len(rows)], "the correction is one transaction"
    assert {r[4] for r in bars_sqlite.get_bars_since("COR", "15", 0)} == {5.0}


def test_CONTROL_outside_market_hours_the_write_is_one_put_as_before(real_store, monkeypatch):
    have, lack = _holed("OUT", 81)
    calls, bumps = _record_puts(monkeypatch)
    monkeypatch.setattr(rth, "TEST_MARKET_HOURS", False)
    monkeypatch.setattr(rth, "SLICE_ALL_HOURS", False)     # (2026-12-22) the kill switch: by default, every hour slices
    rows = sorted(have + lack, key=lambda b: b["t"])
    bars_fetch._put_bars_bounded("OUT", "15", rows, on_conflict="ignore")
    assert [len(ts) for ts, _ in calls] == [len(rows)] and bumps == []


# ── the derive line on its cadence ──────────────────────────────────────────────────────────────────────────────────

def test_the_derive_line_comes_on_its_cadence_after_a_pass_that_planned_nothing(monkeypatch, caplog):
    """A pass whose buckets are all still forming plans nothing (no `_note_derive`), yet the line is due."""
    monkeypatch.setenv("BARS_DERIVE_FROM_BASE", "dry")
    monkeypatch.setenv("BARS_DERIVE_FROM_BASE_LOG_S", "300")
    clock = [1_800_000_000.0]
    monkeypatch.setattr(bars_fetch._time, "time", lambda: clock[0])
    with bars_fetch._derive_tally_lock:
        bars_fetch._derive_tally.clear()
    forming = {"ABC": {int(clock[0]) // 900 * 900}}
    with caplog.at_level("WARNING", logger=bars_fetch.__name__):
        bars_fetch._derive_queue_reset()
        bars_fetch._dq.update({k: set(v) for k, v in forming.items()})
        bars_fetch._dq_state["running"] = True
        bars_fetch._derive_loop(bars_fetch._dq_state["gen"])            # opens the window
        clock[0] += 301
        bars_fetch._dq.update({k: {int(clock[0]) // 900 * 900} for k in forming})
        bars_fetch._dq_state["running"] = True
        bars_fetch._derive_loop(bars_fetch._dq_state["gen"])
    lines = [r.getMessage() for r in caplog.records if "[derive-from-base]" in r.getMessage()]
    assert len(lines) == 1, lines
    out = json.loads(lines[0].split(" ", 2)[2])
    assert out["calls"] == 0 and out["queue"]["deferred"] == 0
    bars_fetch._derive_queue_reset()
