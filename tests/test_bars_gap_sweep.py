"""THE GAP SWEEP (api/services/bars_gap_sweep.py; BARS_GAP_SWEEP = 0 | dry | 1 | undo): the series a chart read would be
cut for are found ahead of time, and their gaps filled or proved by the hole fill's own job. Off by default; dry counts
and reads no vendor; 1 works under its own share of vendor reads and rows a day, on the leader, outside the busy hours,
resumable; every write is the hole fill's, logged under the sweep's run token and taken back by `undo`.
Synthetic store, fake provider."""
from __future__ import annotations

import datetime as _dt
import json
import threading
import time
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_api_roles, bars_fetch, bars_gap_sweep as gs, bars_hole_fill as hf, bars_regrain
from api.services import bars_series_start, bars_sqlite, data_sync
from api.services import feature_flag_index as ffi
from tests.test_bars_hole_fill import (AFTER_MARCH, _Vendor, _at, _cut, _daily, _gap_rows, _held, _logged,
                                       _no_real_tables, _split_store, _stored)
from tests.test_bars_no_splice import _bar, _days, _et, _h60_day, store  # noqa: F401 -- fixture + helpers

ET = ZoneInfo("America/New_York")
SAT = _dt.datetime(2025, 7, 5, 12, 0, tzinfo=ET)             # a Saturday: no session, the series' rows end 06-30
TUE_10 = _dt.datetime(2025, 7, 8, 10, 0, tzinfo=ET)          # a trading day, inside its busy hours
MAIN = frozenset({"MAINX"})


def _never(*_a, **_k):
    raise AssertionError("the vendor must not be asked")


@pytest.fixture
def armed(store, monkeypatch, tmp_path):  # noqa: F811
    monkeypatch.setenv("BARS_GAP_SWEEP", "1")
    monkeypatch.setenv("BARS_HOLE_FILL", "1")
    monkeypatch.setenv("BARS_API_ENABLED", "1")
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(hf, "_start_worker", lambda: None)
    monkeypatch.setattr(bars_api_roles, "_role", "solo")
    _no_real_tables(monkeypatch)
    hf._reset_for_tests()
    yield
    hf._reset_for_tests()


def _sweep(m="on", now=SAT, **kw):
    kw.setdefault("main", MAIN)
    kw.setdefault("sleep", lambda s: None)
    return gs.sweep(m, now=(now if callable(now) else (lambda: now)), **kw)


def _c60(st):
    return st["tfs"]["60"]


# ---- off; dry -------------------------------------------------------------------------------------------------------

def test_off_by_default_no_thread_starts_and_nothing_is_due(armed, monkeypatch):
    started = []
    monkeypatch.setattr(threading, "Thread", lambda *a, **k: started.append(k.get("name")) or (_ for _ in ()).throw(AssertionError("no thread")))
    for value in (None, "0", "", "on", "true", "2"):
        if value is None:
            monkeypatch.delenv("BARS_GAP_SWEEP")
        else:
            monkeypatch.setenv("BARS_GAP_SWEEP", value)
        assert gs.mode() == "off" and gs.start() is False and gs.due(SAT) is None and gs.step(SAT) is None, value
    assert started == [] and gs.load_state() == {}
    repo = Path(__file__).resolve().parents[1]
    got = ffi.mode_flags(ffi.repo_roots(repo), repo)["BARS_GAP_SWEEP"]
    assert got["default"] == "0" and tuple(got["allowed"]) == ("0", "dry", "1", "undo")


def test_start_runs_one_thread_once_when_armed(armed, monkeypatch):
    made = []

    class _T:
        def __init__(self, target=None, daemon=None, name=None):
            made.append((name, daemon))

        def start(self):
            made.append("started")
    monkeypatch.setattr(threading, "Thread", _T)
    monkeypatch.setattr(gs, "_started", threading.Event())
    assert gs.start() is True and gs.start() is False
    assert made == [("bars-gap-sweep", True), "started"]


def test_dry_counts_what_1_would_read_and_reads_writes_and_queues_nothing(armed, monkeypatch):
    monkeypatch.setenv("BARS_GAP_SWEEP", "dry")
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _never)
    _held("CUTA")                                             # cut, and one read may prove it
    old, new = _held("CUTB", daily=False)                     # cut, no served daily: never read
    bars_sqlite.put_bars("WHOLE", "60", [b for d in _days(_dt.date(2025, 5, 1), _dt.date(2025, 6, 30)) for b in _h60_day(d)])
    bars_sqlite.put_bars("GONE", "60", [b for d in _days(_dt.date(2025, 1, 2), _dt.date(2025, 2, 28)) for b in _h60_day(d)])
    _held("MAINX")                                            # cut, but of the main list: counted, not planned
    before = {t: _stored(t) for t in ("CUTA", "CUTB", "WHOLE", "GONE", "MAINX")}
    st = _sweep("dry")
    c = _c60(st)
    assert (c["series"], c["stale"], c["cut"], c["cut_main"], c["gaps"]) == (4, 1, 3, 1, 3)
    assert (c["provable"], c["reads"], c["refused"], c["refused_short"]) == (1, 1, {"no_floor": 1}, {"no_floor": 1})
    assert c["examples"] == [["CUTB", "no_floor", len(new), round((new[0]["t"] - old[-1]["t"]) / 86400.0, 1)]]
    assert (c["proved"], c["rows"], c["unproved"], c["busy"], c["failed"]) == (0, 0, {}, 0, 0)
    assert st["done"] is True and st["mode"] == "dry" and st["nights"] == 1 and st["hours"] == 0.0
    assert (st["calls_day"], st["rows_day"]) == (0, 0)
    assert {t: _stored(t) for t in before} == before and not hf._queue and not hf._pending
    assert _logged("hole_fill_rows") == [] and _logged("hole_fill_spans") == []
    assert all(bars_fetch.proven_spans(t, "60") == [] for t in before)
    assert json.loads(Path(gs._path()).read_text())["tfs"]["60"]["reads"] == 1
    assert gs.due(SAT) is None, "this token's dry pass is done: not again"
    monkeypatch.setenv("BARS_GAP_SWEEP_RUN", "second")
    assert gs.due(SAT) == "dry"


def test_dry_says_the_nights_and_hours_the_reads_take(armed, monkeypatch):
    monkeypatch.setenv("BARS_GAP_SWEEP", "dry")
    monkeypatch.setenv("BARS_GAP_SWEEP_MAX_CALLS", "2")
    monkeypatch.setattr(hf, "BUDGET_PER_MIN", 1)
    for t in ("AA", "BB", "CC", "DD", "EE"):
        _held(t)
    st = _sweep("dry")
    assert _c60(st)["reads"] == 5 and st["nights"] == 3 and st["hours"] == round(5 / 60.0, 1)


# ---- the judge and the stretch ----------------------------------------------------------------------------------------

def test_the_sweeps_judge_is_the_reads_own(armed):
    old, new = _held("CUT")
    bars_sqlite.put_bars("FINE", "60", [b for d in _days(_dt.date(2025, 5, 1), _dt.date(2025, 6, 30)) for b in _h60_day(d)])
    _held("PRVD")
    bars_fetch.note_provider_span("PRVD", "60", old[0]["t"], new[-1]["t"])
    conn = bars_sqlite._conn()
    for t in ("CUT", "FINE", "PRVD"):
        ts = gs.kept_ts(bars_fetch, conn, t, "60")
        rows, stored = bars_fetch.read_newest(t, "60", gs.WINDOW, with_raw=True)
        gaps = gs.gaps_of(bars_fetch, t, "60", ts)
        assert bool(gaps) == (len(rows) < stored), t
        if gaps:
            assert gaps[0] == hf._next_cut(bars_fetch, t, "60", gs.WINDOW) == (old[-1]["t"], new[0]["t"])


def test_a_gap_hidden_by_an_overnight_row_is_judged_where_the_read_judges_it(armed):
    """The store holds a row outside the extended session (an overnight print) inside a quiet stretch: as stored no gap
    reaches 7 days, but the chart read drops that row first (`read_newest`'s clamp) and is cut. So is the sweep."""
    old = [b for d in _days(_dt.date(2025, 6, 2), _dt.date(2025, 6, 13)) for b in _h60_day(d)]
    new = [b for d in _days(_dt.date(2025, 6, 23), _dt.date(2025, 6, 30)) for b in _h60_day(d)]
    night = _bar(_et(_dt.date(2025, 6, 18), 2, 0))
    bars_sqlite.put_bars("NITE", "60", old + [night] + new)
    raw = [r[0] for r in bars_sqlite.get_bars("NITE", "60", 1000)]
    assert max(b - a for a, b in zip(raw, raw[1:])) <= bars_fetch._SPLICE_GAP_S, "CONTROL: as stored, no long gap"
    rows, stored = bars_fetch.read_newest("NITE", "60", gs.WINDOW, with_raw=True)
    assert len(rows) == len(new) < stored, "CONTROL: the read is cut"
    ts = gs.kept_ts(bars_fetch, bars_sqlite._conn(), "NITE", "60")
    assert night["t"] not in ts and gs.gaps_of(bars_fetch, "NITE", "60", ts) == [(old[-1]["t"], new[0]["t"])]


def _weeks(ticker, *mondays, daily_from=None):
    """A thin 60m series: one week of bars from each Monday, with a daily that trades only on those days."""
    groups = [[b for d in _days(m, m + _dt.timedelta(days=4)) for b in _h60_day(d)] for m in mondays]
    bars_sqlite.put_bars(ticker, "60", [b for g in groups for b in g])
    rows = [{"t": d.isoformat(), "o": 5.0, "h": 5.5, "l": 4.5, "c": 5.1, "v": 5000}
            for m in mondays for d in _days(m, m + _dt.timedelta(days=4)) if daily_from is None or d >= daily_from]
    bars_sqlite.put_bars(ticker, "D", rows, date_tf=True)
    return groups


WEEKS = (_dt.date(2025, 1, 6), _dt.date(2025, 2, 3), _dt.date(2025, 3, 10), _dt.date(2025, 4, 21), _dt.date(2025, 6, 23))


def test_a_thin_series_many_quiet_stretches_are_one_read(armed, monkeypatch):
    a, b, c, d, e = _weeks("THN", *WEEKS)
    ts = gs.kept_ts(bars_fetch, bars_sqlite._conn(), "THN", "60")
    gaps = gs.gaps_of(bars_fetch, "THN", "60", ts)
    assert gaps == [(d[-1]["t"], e[0]["t"]), (c[-1]["t"], d[0]["t"]), (b[-1]["t"], c[0]["t"]), (a[-1]["t"], b[0]["t"])]
    floor = hf.floor_ts("THN")
    assert gs.plan(bars_fetch, "THN", "60", ts, gaps, floor) == ((a[-1]["t"], e[0]["t"]), None)
    assert gs.plan_all(bars_fetch, "THN", "60", ts, gaps, floor) == (1, None)
    vendor = _Vendor(clean=True)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    st = _sweep()
    c60 = _c60(st)
    assert (c60["cut"], c60["gaps"], c60["provable"], c60["reads"], c60["proved"]) == (1, 4, 1, 1, 1)
    assert len(vendor.asks) == 1 and vendor.asks[0][2:] == ("2025-01-10", "2025-06-23")
    assert _cut("THN") == sum(len(g) for g in (a, b, c, d, e)), "one read, and the whole series is served"


def test_a_stretch_holds_a_bounded_number_of_stored_rows(armed, monkeypatch):
    a, b, c, d, e = _weeks("BND", *WEEKS)
    monkeypatch.setattr(gs, "STRETCH_ROWS", 40)                # one week's 35 rows may lie inside a stretch, not two
    ts = gs.kept_ts(bars_fetch, bars_sqlite._conn(), "BND", "60")
    gaps = gs.gaps_of(bars_fetch, "BND", "60", ts)
    floor = hf.floor_ts("BND")
    assert gs.plan(bars_fetch, "BND", "60", ts, gaps, floor) == ((c[-1]["t"], e[0]["t"]), None)
    assert gs.plan_all(bars_fetch, "BND", "60", ts, gaps, floor) == (2, None)
    vendor = _Vendor(clean=True)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    c60 = _c60(_sweep())
    assert (c60["reads"], c60["proved"]) == (2, 1) and len(vendor.asks) == 2
    assert _cut("BND") == sum(len(g) for g in (a, b, c, d, e))


def test_a_stretch_stops_at_the_first_gap_one_read_may_not_span(armed):
    """A stretch never jumps over a gap it may not span (a known hole, say) to take an older one behind it: the read
    could not be proved across, and the hole would be read again."""
    a, b, c, d, e = _weeks("STP", *WEEKS)
    ts = gs.kept_ts(bars_fetch, bars_sqlite._conn(), "STP", "60")
    gaps = gs.gaps_of(bars_fetch, "STP", "60", ts)
    asked = []

    def refusal(bf, ticker, tf, older, newer, floor):
        asked.append(older)
        return "known_hole" if older == c[-1]["t"] else None
    assert gs.plan(bars_fetch, "STP", "60", ts, gaps, 0, refusal) == ((d[-1]["t"], e[0]["t"]), None)
    assert asked == [d[-1]["t"], c[-1]["t"]], "nothing behind the refused one is asked about"
    assert gs.plan(bars_fetch, "STP", "60", ts, gaps, 0, lambda *a_: "wide") == (None, "wide")


def test_a_stretch_never_reaches_back_past_the_company_floor(armed, monkeypatch):
    """The daily begins with the second week: the first week's rows are before the series' floor. The stretch stops at
    the floor, and the gap in front of it stays cut (those rows may be an earlier company's)."""
    a, b, c, d, e = _weeks("FLR", *WEEKS, daily_from=WEEKS[1])
    ts = gs.kept_ts(bars_fetch, bars_sqlite._conn(), "FLR", "60")
    gaps = gs.gaps_of(bars_fetch, "FLR", "60", ts)
    floor = hf.floor_ts("FLR")
    assert a[-1]["t"] < floor <= b[0]["t"]
    assert gs.plan(bars_fetch, "FLR", "60", ts, gaps, floor) == ((b[-1]["t"], e[0]["t"]), None)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(clean=True))
    c60 = _c60(_sweep())
    assert (c60["reads"], c60["proved"], c60["unproved"]) == (1, 0, {})
    assert _cut("FLR") == sum(len(g) for g in (b, c, d, e)), "cut at the floor's gap, and nowhere after it"


def test_a_series_gets_a_bounded_number_of_reads_in_a_pass(armed, monkeypatch):
    groups = _weeks("CAP", *WEEKS, _dt.date(2025, 5, 19))    # six weeks of bars: five quiet stretches (6-23 is last)
    monkeypatch.setattr(gs, "STRETCH_ROWS", 0)                # (each stretch one gap here: five reads would be needed)
    monkeypatch.setattr(gs, "SERIES_READS", 2)
    vendor = _Vendor(clean=True)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    c = _c60(_sweep())
    assert (c["gaps"], c["provable"], c["reads"], c["proved"]) == (5, 1, 2, 0) and len(vendor.asks) == 2
    assert _cut("CAP") == sum(len(g) for g in sorted(groups, key=lambda g: g[0]["t"])[-3:]), "its two newest gaps only"


def test_the_main_list_is_the_one_the_worker_packs():
    """Read from the file here (bars-api does not import the worker's builder); the rail holds it to `ffseed.universe`."""
    from api.services import ffseed
    assert gs.main_symbols() == frozenset(ffseed.universe()) and len(gs.main_symbols()) > 1000


def test_the_sweep_and_the_hole_fill_import_none_of_the_workers_builder():
    """bars-api's thread census (tools/bars_spawn_census.py) takes in every module these two import: the worker's
    builder modules start threads that are the worker's own, so they are never imported here."""
    import ast as _ast
    import inspect
    for mod in (gs, hf):
        tree = _ast.parse(inspect.getsource(mod))
        names = {a.name for n in _ast.walk(tree) if isinstance(n, _ast.ImportFrom) for a in n.names}
        names |= {a.name for n in _ast.walk(tree) if isinstance(n, _ast.Import) for a in n.names}
        assert not [n for n in names if n.split(".")[-1].startswith("ffseed")], mod.__name__


def test_bars_apis_start_starts_the_sweep():
    """`bars_live_store.start` is where bars-api's own threads begin; the sweep's is asked for there (and starts only
    when its switch is not off: `start`)."""
    import inspect
    from api.services import bars_live_store
    src = inspect.getsource(bars_live_store.start)
    assert "from api.services import bars_gap_sweep as _gap_sweep" in src and "_gap_sweep.start()" in src


def test_a_series_never_read_is_counted_by_its_reason_and_whether_it_leaves_a_short_chart(armed, monkeypatch):
    monkeypatch.setenv("BARS_GAP_SWEEP", "dry")
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _never)
    _held("STAL", end=_dt.date(2025, 4, 30), quiet=())
    c = _c60(_sweep("dry"))
    assert c["refused"] == {"stale_daily": 1} and c["refused_short"] == {"stale_daily": 1}
    assert (c["reads"], c["provable"]) == (0, 0) and [e[:2] for e in c["examples"]] == [["STAL", "stale_daily"]]


def _island_2023(ticker, recent_from, **daily_kw):
    """Rows of September 2023, then nothing until `recent_from` (2025): a gap of over 400 days."""
    island = [b for d in _days(_dt.date(2023, 9, 5), _dt.date(2023, 9, 29)) for b in _h60_day(d, 3.0)]
    recent = [b for d in _days(recent_from, _dt.date(2025, 6, 30)) for b in _h60_day(d)]
    bars_sqlite.put_bars(ticker, "60", island + recent)
    if daily_kw:
        _daily(ticker, **daily_kw)
    return island, recent


def test_a_gap_of_over_400_days_is_never_read_and_is_told_apart_by_what_the_daily_says(armed, monkeypatch):
    """The NYV class (60m: 4 bars served, rows held since 2009). Counted apart, by kind, for the decision on it."""
    monkeypatch.setenv("BARS_GAP_SWEEP", "dry")
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _never)
    long_quiet = (_dt.date(2023, 10, 1), _dt.date(2025, 1, 1))
    _island_2023("WNOD", _dt.date(2025, 1, 2))                                    # no daily at all
    _island_2023("WNEW", _dt.date(2025, 6, 2), start=_dt.date(2025, 5, 1), quiet=())   # the daily begins in 2025
    _island_2023("WTRD", _dt.date(2025, 1, 2), start=_dt.date(2023, 6, 1), quiet=())   # the daily trades all through
    _island_2023("WQUI", _dt.date(2025, 1, 2), start=_dt.date(2023, 6, 1), quiet=(long_quiet,))
    c = _c60(_sweep("dry"))
    assert c["refused"] == {"wide:no_daily": 1, "wide:company_starts_after": 1, "wide:traded_between": 1,
                            "wide:quiet_between": 1}
    assert c["refused_short"] == {"wide:company_starts_after": 1}, "only WNEW is left under 600 rows"
    assert (c["cut"], c["provable"], c["reads"]) == (4, 0, 0)
    monkeypatch.setenv("BARS_GAP_SWEEP", "1")
    monkeypatch.setenv("BARS_GAP_SWEEP_RUN", "two")
    c = _c60(_sweep())
    assert (c["reads"], c["rows"], c["proved"]) == (0, 0, 0), "mode 1 reads none of them either"


# ---- 1: the hole fill's own job, under the sweep's token; undo ----------------------------------------------------------

def test_1_fills_and_proves_through_the_hole_fills_job_and_undo_takes_the_run_back(armed, monkeypatch):
    monkeypatch.setenv("BARS_GAP_SWEEP_RUN", "weekend-1")
    vendor = _Vendor(_gap_rows())
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    r_old, r_new = _held("READ", quiet=(AFTER_MARCH,))        # a member's own cut read had this one filled (run "read")
    assert hf.run_job("READ", "60", r_old[-1]["t"], r_new[0]["t"])["proved"] == 1
    hf._reset_for_tests()
    vendor.asks.clear()
    old, new = _held("CUTA", quiet=(AFTER_MARCH,))
    before = _stored("CUTA")
    st = _sweep()
    c = _c60(st)
    assert (c["cut"], c["provable"], c["reads"], c["rows"], c["proved"], c["unproved"]) == (1, 1, 1, len(_gap_rows()), 1, {})
    assert (st["calls_day"], st["rows_day"], st["done"], st["run"]) == (1, len(_gap_rows()), True, "weekend-1")
    assert _cut("CUTA") == len(old) + len(_gap_rows()) + len(new)
    assert len(_logged("hole_fill_rows", "weekend-1")) == len(_gap_rows()) and len(_logged("hole_fill_spans", "weekend-1")) == 1
    assert len(_logged("hole_fill_rows", "read")) == len(_gap_rows()) and not hf._queue and not hf._pending
    assert gs.due(SAT) is None, "this token's pass is done"
    monkeypatch.setenv("BARS_GAP_SWEEP", "undo")
    assert gs.due(TUE_10) == "undo", "an undo runs at any hour"
    out = gs.step(TUE_10)
    assert out["undone"] == "weekend-1" and out["undo"]["rows"] == len(_gap_rows()) and out["undo"]["spans"] == 1
    assert _stored("CUTA") == before and _cut("CUTA") == len(new)
    assert _cut("READ") == len(r_old) + len(_gap_rows()) + len(r_new), "the token's run alone: a read's fill stays"
    assert gs.due(TUE_10) is None and gs.step(TUE_10) is None, "once a token"
    monkeypatch.setenv("BARS_GAP_SWEEP", "1")
    assert gs.due(SAT) is None, "and the pass it undid is not started again under the same token"
    monkeypatch.setenv("BARS_GAP_SWEEP_RUN", "weekend-2")
    assert gs.due(SAT) == "on"


def test_with_the_hole_fill_off_1_stops_before_any_read_and_with_it_dry_nothing_is_written(armed, monkeypatch):
    vendor = _Vendor(_gap_rows())
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    old, new = _held("CUTA", quiet=(AFTER_MARCH,))
    before = _stored("CUTA")
    monkeypatch.setenv("BARS_HOLE_FILL", "0")
    st = _sweep()
    assert st["done"] is False and vendor.asks == [] and st["tfs"].get("1", {}).get("series", 0) == 0
    monkeypatch.setenv("BARS_HOLE_FILL", "dry")
    st = _sweep()
    c = _c60(st)
    assert len(vendor.asks) == 1 and (c["reads"], c["rows"], c["proved"], c["unproved"]) == (1, len(_gap_rows()), 0, {"dry": 1})
    assert _stored("CUTA") == before and bars_fetch.proven_spans("CUTA", "60") == [] and _logged("hole_fill_rows") == []
    assert st["calls_day"] == 1, "a dry job's read is a vendor read: it counts in the day's share"


def test_the_main_lists_symbols_are_counted_and_read_only_in_scope_all(armed, monkeypatch):
    vendor = _Vendor(clean=True)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    _held("MAINX")
    c = _c60(_sweep())
    assert (c["cut"], c["cut_main"], c["provable"], c["reads"]) == (1, 1, 0, 0) and vendor.asks == []
    monkeypatch.setenv("BARS_GAP_SWEEP_SCOPE", "all")
    monkeypatch.setenv("BARS_GAP_SWEEP_RUN", "all-1")
    c = _c60(_sweep())
    assert (c["cut"], c["cut_main"], c["provable"], c["reads"], c["proved"]) == (1, 1, 1, 1, 1)


def test_only_plain_ticker_spellings_are_swept(armed, monkeypatch):
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _never)
    monkeypatch.setenv("BARS_GAP_SWEEP", "dry")
    old = [b for d in _days(_dt.date(2025, 1, 2), _dt.date(2025, 2, 28)) for b in _h60_day(d)]
    new = [b for d in _days(_dt.date(2025, 5, 1), _dt.date(2025, 6, 30)) for b in _h60_day(d)]
    conn = bars_sqlite._conn()
    for key in ("I:IDX", "X:BTCUSD", "$TICK"):
        conn.executemany("INSERT INTO ohlcv (ticker, tf, ts, o, h, l, c, v) VALUES (?,?,?,?,?,?,?,?)",
                         [(key, "60", b["t"], 1, 1, 1, 1, 1) for b in old + new])
        conn.execute("INSERT INTO series_meta(ticker, tf, rev) VALUES (?, '60', 1)", (key,))
    conn.commit()
    assert gs._tickers(conn, "60", "") == ["$TICK", "I:IDX", "X:BTCUSD"]
    c = _c60(_sweep("dry"))
    assert (c["series"], c["cut"]) == (0, 0)


def test_a_series_a_reads_job_holds_is_left_to_it(armed, monkeypatch):
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _never)
    _held("CUTA")
    _cut("CUTA")
    assert not hf._queue, "the sweep's switches alone arm no read-kicked job (BARS_HOLE_FILL_ON_READ is its own)"
    monkeypatch.setenv("BARS_HOLE_FILL_ON_READ", "1")
    _cut("CUTA")                                              # a member's cut read queued its own job
    assert len(hf._queue) == 1
    c = _c60(_sweep())
    assert (c["provable"], c["busy"], c["reads"]) == (1, 1, 0) and len(hf._queue) == 1


# ---- bounded: the day's share, the hours, the leader, a restart ---------------------------------------------------------

def test_the_days_share_of_vendor_reads_stops_the_pass_and_the_next_day_goes_on_from_there(armed, monkeypatch):
    monkeypatch.setenv("BARS_GAP_SWEEP_MAX_CALLS", "1")
    vendor = _Vendor(clean=True)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    for t in ("AAA", "BBB", "CCC"):
        _held(t)
    st = _sweep()
    assert [a[0] for a in vendor.asks] == ["AAA"] and st["done"] is False and st["calls_day"] == 1
    assert st["next"] == [gs.TFS.index("60"), "AAA"]
    st = _sweep()
    assert [a[0] for a in vendor.asks] == ["AAA"] and st["done"] is False, "the same day: no read"
    assert gs.due(SAT) is None, "today's share is spent: no turn (and no line) until the day turns"
    sunday = SAT + _dt.timedelta(days=1)
    assert gs.due(sunday) == "on"
    st = _sweep(now=sunday)
    assert [a[0] for a in vendor.asks] == ["AAA", "BBB"] and st["day"] == "2025-07-06" and st["calls_day"] == 1
    monkeypatch.setenv("BARS_GAP_SWEEP_MAX_CALLS", "50")
    st = _sweep(now=sunday)
    assert [a[0] for a in vendor.asks] == ["AAA", "BBB", "CCC"] and st["done"] is True
    c = _c60(st)
    assert (c["series"], c["cut"], c["reads"], c["proved"]) == (3, 3, 3, 3), "each series judged and counted once"


def test_the_days_share_of_rows_stops_the_pass(armed, monkeypatch):
    monkeypatch.setenv("BARS_GAP_SWEEP_MAX_ROWS", "10")
    vendor = _Vendor(_gap_rows())
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    for t in ("AAA", "BBB"):
        _held(t, quiet=(AFTER_MARCH,))
    st = _sweep()
    assert [a[0] for a in vendor.asks] == ["AAA"] and st["done"] is False and st["rows_day"] == len(_gap_rows())
    assert gs.due(SAT) is None and gs.due(SAT + _dt.timedelta(days=1)) == "on"


def test_never_in_a_trading_days_busy_hours_and_a_pass_stops_when_they_begin(armed, monkeypatch):
    assert gs.quiet(SAT) and not gs.quiet(TUE_10)
    assert gs.quiet(TUE_10.replace(hour=3, minute=59)) and not gs.quiet(TUE_10.replace(hour=4, minute=0))
    assert not gs.quiet(TUE_10.replace(hour=20, minute=14)) and gs.quiet(TUE_10.replace(hour=20, minute=15))
    assert gs.due(TUE_10) is None and gs.step(TUE_10) is None
    vendor = _Vendor(clean=True)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    for t in ("AAA", "BBB"):
        _held(t)
    monday_0355 = _dt.datetime(2025, 7, 7, 3, 55, tzinfo=ET)
    clock = iter([monday_0355] * 3 + [monday_0355.replace(hour=4, minute=1)] * 50)
    monkeypatch.setattr(gs, "TFS", ("60",))
    st = _sweep(now=lambda: next(clock))
    assert [a[0] for a in vendor.asks] == ["AAA"] and st["done"] is False and st["next"] == [0, "AAA"]


def test_only_bars_apis_leader_sweeps(armed, monkeypatch):
    assert gs.due(SAT) == "on"
    monkeypatch.setattr(bars_api_roles, "_role", "follower")
    assert gs.leader() is False and gs.due(SAT) is None and gs.step(SAT) is None
    monkeypatch.setattr(bars_api_roles, "_role", "leader")
    assert gs.due(SAT) == "on"
    monkeypatch.setenv("BARS_API_ENABLED", "0")
    assert gs.leader() is False and gs.due(SAT) is None, "the worker and web never sweep"


def test_a_restart_goes_on_after_the_last_series_whose_job_ended(armed, monkeypatch):
    for t in ("AAA", "BBB", "CCC"):
        _held(t)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(clean=True))
    ran = []

    class Killed(BaseException):
        pass

    def job(sym, tf, older, newer, n, run):
        if sym == "BBB" and "BBB" not in ran:
            ran.append("BBB")
            raise Killed()                                    # the process dies inside BBB's job
        ran.append(sym)
        return hf.run_job(sym, tf, older, newer, n, run=run)
    with pytest.raises(Killed):
        _sweep(job=job)
    assert json.loads(Path(gs._path()).read_text())["next"] == [gs.TFS.index("60"), "AAA"]
    assert not hf._pending, "the claim is released whatever ends the job"
    st = _sweep(job=job)
    assert ran == ["AAA", "BBB", "BBB", "CCC"] and st["done"] is True
    c = _c60(st)
    assert (c["series"], c["cut"], c["proved"]) == (3, 3, 3)


def test_a_series_that_fails_is_counted_and_the_pass_goes_on(armed, monkeypatch):
    for t in ("AAA", "BBB"):
        _held(t)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(clean=True))

    def job(sym, tf, older, newer, n, run):
        if sym == "AAA":
            raise RuntimeError("vendor 503")
        return hf.run_job(sym, tf, older, newer, n, run=run)
    st = _sweep(job=job)
    c = _c60(st)
    assert (c["failed"], c["proved"]) == (1, 1) and st["done"] is True and not hf._pending


def test_a_run_of_failures_stops_the_turn_and_the_next_goes_on_from_before_them(armed, monkeypatch):
    """A vendor fault fails every job. Passing each series by would leave the whole list unproved under this token, so
    BREAKER failed jobs in a row stop the turn, the mark stays before the first of them, and the counts are put back
    to there (they are judged again). A read that failed is a read of the day's share."""
    monkeypatch.setattr(gs, "BREAKER", 3)
    monkeypatch.setattr(gs, "TFS", ("60",))
    for t in ("AAA", "BBB", "CCC", "DDD", "EEE"):
        _held(t)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(clean=True))
    down, ran = [True], []

    def job(sym, tf, older, newer, n, run):
        ran.append(sym)
        if down[0] and sym != "AAA":
            raise RuntimeError("vendor 503")
        return hf.run_job(sym, tf, older, newer, n, run=run)
    st = _sweep(job=job)
    assert ran == ["AAA", "BBB", "CCC", "DDD"] and st["done"] is False and st["next"] == [0, "AAA"]
    assert "3 jobs failed in a row" in st["stopped"] and st["failed_turn"] == 3
    c = _c60(st)
    assert (c["series"], c["cut"], c["proved"], c["failed"]) == (1, 1, 1, 0), "as before the first failed one"
    assert st["calls_day"] == 1 + 3, "AAA's read and the three that failed"
    assert not hf._pending
    assert json.loads(Path(gs._path()).read_text())["next"] == [0, "AAA"]
    down[0] = False
    st = _sweep(job=job)
    assert ran[4:] == ["BBB", "CCC", "DDD", "EEE"] and st["done"] is True and st["stopped"] == ""
    c = _c60(st)
    assert (c["series"], c["cut"], c["proved"], c["failed"]) == (5, 5, 5, 0)


def _whole(ticker):
    """A series a read is not cut for: the sweep judges it and makes no vendor read."""
    bars_sqlite.put_bars(ticker, "60", [b for d in _days(_dt.date(2025, 5, 1), _dt.date(2025, 6, 30)) for b in _h60_day(d)])


def test_series_that_are_not_cut_between_failed_jobs_do_not_break_the_row(armed, monkeypatch):
    """R3 of the review of #6725. Four series in five are not cut and make no vendor read. While any series that did
    not raise reset the count, "five failures in a row" never came in a real vendor fault: every provable series of
    those minutes was passed as `failed` and the line ended `done`. Only a JOB that ran and ended breaks the row."""
    monkeypatch.setattr(gs, "BREAKER", 3)
    monkeypatch.setattr(gs, "TFS", ("60",))
    for t in ("AAA", "BBB", "DDD", "FFF", "HHH"):
        _held(t)
    for t in ("CCC", "EEE", "GGG"):
        _whole(t)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(clean=True))
    down, ran = [True], []

    def job(sym, tf, older, newer, n, run):
        ran.append(sym)
        if down[0] and sym != "AAA":
            raise RuntimeError("vendor 503")
        return hf.run_job(sym, tf, older, newer, n, run=run)
    st = _sweep(job=job)
    assert ran == ["AAA", "BBB", "DDD", "FFF"], "the third failed job stops the turn, CCC and EEE between them or not"
    assert st["done"] is False and st["next"] == [0, "AAA"] and "3 jobs failed in a row" in st["stopped"]
    c = _c60(st)
    assert (c["series"], c["cut"], c["proved"], c["failed"]) == (1, 1, 1, 0), "CCC and EEE are judged again too"
    down[0] = False
    st = _sweep(job=job)
    assert ran[4:] == ["BBB", "DDD", "FFF", "HHH"] and st["done"] is True
    c = _c60(st)
    assert (c["series"], c["cut"], c["proved"], c["failed"]) == (8, 5, 5, 0)


def test_many_failed_jobs_in_one_turn_stop_it_though_never_two_in_a_row(armed, monkeypatch):
    """The vendor answers some reads and fails others: no row of failures forms. TURN_FAILS failed jobs in one turn
    stop it; they stay counted `failed`, the line says so, and the next turn goes on after them."""
    monkeypatch.setattr(gs, "BREAKER", 3)
    monkeypatch.setattr(gs, "TURN_FAILS", 3)
    monkeypatch.setattr(gs, "TFS", ("60",))
    for t in ("AAA", "BBB", "CCC", "DDD", "EEE", "FFF", "GGG"):
        _held(t)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(clean=True))
    ran = []

    def job(sym, tf, older, newer, n, run):
        ran.append(sym)
        if sym in ("AAA", "CCC", "EEE", "GGG"):
            raise RuntimeError("vendor 503")
        return hf.run_job(sym, tf, older, newer, n, run=run)
    st = _sweep(job=job)
    assert ran == ["AAA", "BBB", "CCC", "DDD", "EEE"] and st["done"] is False and st["next"] == [0, "EEE"]
    assert "3 jobs failed this turn" in st["stopped"] and st["failed_turn"] == 3
    c = _c60(st)
    assert (c["proved"], c["failed"]) == (2, 3) and st["calls_day"] == 2 + 3
    st = _sweep(job=job)
    assert ran[5:] == ["FFF", "GGG"] and st["done"] is True and st["failed_turn"] == 1
    c = _c60(st)
    assert (c["proved"], c["failed"]) == (3, 4)


def test_a_series_that_fails_with_no_vendor_read_is_counted_apart(armed, monkeypatch):
    """A local fault (the judge itself raises) is not a vendor fault. It is counted in a row of SERIES, broken by any
    series that did not fail, as before: in dry no job ever runs, and three such series apart must not stop the pass
    for good. Three in a row stop the turn and are judged again."""
    monkeypatch.setenv("BARS_GAP_SWEEP", "dry")
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _never)
    monkeypatch.setattr(gs, "BREAKER", 3)
    monkeypatch.setattr(gs, "TFS", ("60",))
    for t in ("AAA", "BBB", "CCC", "DDD", "EEE", "FFF", "GGG"):
        _held(t)
    real, bad = gs.kept_ts, {"BBB", "DDD", "FFF"}

    def kept_ts(bf, conn, sym, tf):
        if sym in bad:
            raise RuntimeError("disk")
        return real(bf, conn, sym, tf)
    monkeypatch.setattr(gs, "kept_ts", kept_ts)
    st = _sweep("dry")
    c = _c60(st)
    assert st["done"] is True and (c["series"], c["failed"]) == (4, 3), "three local failures, never two in a row"
    assert (st["calls_day"], st["failed_turn"]) == (0, 0), "no vendor read failed: none was made"
    monkeypatch.setenv("BARS_GAP_SWEEP_RUN", "two")
    bad.clear()
    bad.update({"CCC", "DDD", "EEE"})
    st = _sweep("dry")
    c = _c60(st)
    assert st["done"] is False and st["next"] == [0, "BBB"]
    assert "3 series failed in a row with no vendor read" in st["stopped"]
    assert (c["series"], c["failed"], st["calls_day"], st["failed_turn"]) == (2, 0, 0, 0)


def test_local_failures_and_failed_jobs_are_two_rows(armed, monkeypatch):
    """Two failed jobs with two local failures between them are not a row of three of either kind."""
    monkeypatch.setattr(gs, "BREAKER", 3)
    monkeypatch.setattr(gs, "TFS", ("60",))
    for t in ("AAA", "BBB", "CCC", "DDD", "EEE"):
        _held(t)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(clean=True))
    real = gs.kept_ts

    def kept_ts(bf, conn, sym, tf):
        if sym in ("BBB", "CCC"):
            raise RuntimeError("disk")
        return real(bf, conn, sym, tf)
    monkeypatch.setattr(gs, "kept_ts", kept_ts)

    def job(sym, tf, older, newer, n, run):
        if sym in ("AAA", "DDD"):
            raise RuntimeError("vendor 503")
        return hf.run_job(sym, tf, older, newer, n, run=run)
    st = _sweep(job=job)
    c = _c60(st)
    assert st["done"] is True and (c["proved"], c["failed"], st["failed_turn"]) == (1, 4, 2)


# ---- the answer and the store must agree; a split near the stretch (review of #6725, R1) ---------------------------------

def test_a_split_pending_or_declared_near_is_counted_by_dry_and_never_read(armed, monkeypatch):
    monkeypatch.setenv("BARS_GAP_SWEEP", "dry")
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _never)
    for t in ("FINE", "NEAR", "PEND"):
        _held(t)
    monkeypatch.setattr(bars_regrain, "_split_pending", lambda: {"PEND"})
    monkeypatch.setattr(data_sync, "_merge_split_near", lambda ticker, floor: ticker == "NEAR")
    c = _c60(_sweep("dry"))
    assert c["refused"] == {"split_pending": 1, "split_near": 1} == c["refused_short"]
    assert (c["cut"], c["provable"], c["reads"]) == (3, 1, 1)
    monkeypatch.setenv("BARS_GAP_SWEEP", "1")
    monkeypatch.setenv("BARS_GAP_SWEEP_RUN", "two")
    vendor = _Vendor()
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    c = _c60(_sweep())
    assert [a[0] for a in vendor.asks] == ["FINE"] and (c["proved"], c["reads"]) == (1, 1)
    assert c["refused"] == {"split_pending": 1, "split_near": 1}


def test_an_answer_on_another_basis_is_counted_unproved_and_the_series_is_left_as_it_was(armed, monkeypatch):
    """A 1-for-10 reverse split inside the gap, at the sweep: the job reads, finds the answer's bar at the older end
    tenfold the store's, writes nothing and proves nothing; the sweep counts it and goes on to the next series."""
    old, new = _split_store("SPLT", 0.5)
    f_old, f_new = _held("FINE", quiet=(AFTER_MARCH,))
    vendors = {"SPLT": _Vendor(_at(old, 5.0) + _at(_gap_rows(), 5.0) + new), "FINE": _Vendor(_gap_rows())}
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", lambda ticker, *a, **k: vendors[ticker](ticker, *a, **k))
    before = _stored("SPLT")
    st = _sweep()
    c = _c60(st)
    assert (c["cut"], c["provable"], c["reads"], c["proved"], c["unproved"]) == (2, 2, 2, 1, {"basis": 1})
    assert c["rows"] == len(_gap_rows()) and st["done"] is True and st["calls_day"] == 2
    assert _stored("SPLT") == before and _cut("SPLT") == len(new) and bars_fetch.proven_spans("SPLT", "60") == []
    assert _cut("FINE") == len(f_old) + len(_gap_rows()) + len(f_new)
    assert {r[1] for r in _logged("hole_fill_rows") + _logged("hole_fill_spans")} == {"FINE"}


def test_a_clean_nothing_is_counted_unanchored_and_not_read_again_under_a_new_token(armed, monkeypatch):
    vendor = _Vendor(clean=True, own=False)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    old, new = _held("GONE")
    c = _c60(_sweep())
    assert (c["reads"], c["proved"], c["unproved"]) == (1, 0, {"unanchored": 1}) and _cut("GONE") == len(new)
    monkeypatch.setenv("BARS_GAP_SWEEP_RUN", "two")
    c = _c60(_sweep())
    assert (c["reads"], c["refused"]) == (0, {"known_unanchored": 1}) and len(vendor.asks) == 1


def test_failures_apart_never_stop_the_turn(armed, monkeypatch):
    monkeypatch.setattr(gs, "BREAKER", 3)
    monkeypatch.setattr(gs, "TFS", ("60",))
    for t in ("AAA", "BBB", "CCC", "DDD", "EEE", "FFF"):
        _held(t)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(clean=True))

    def job(sym, tf, older, newer, n, run):
        if sym in ("BBB", "DDD", "FFF"):
            raise RuntimeError("one bad series")
        return hf.run_job(sym, tf, older, newer, n, run=run)
    st = _sweep(job=job)
    c = _c60(st)
    assert st["done"] is True and (c["proved"], c["failed"]) == (3, 3), "three failures, never two in a row"


def test_it_rests_in_proportion_to_the_processor_time_a_batch_took(armed, monkeypatch):
    monkeypatch.setenv("BARS_GAP_SWEEP", "dry")
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _never)
    monkeypatch.setattr(gs, "BATCH", 2)
    monkeypatch.setattr(gs, "TFS", ("60",))
    for t in ("AA", "BB", "CC"):
        _held(t)
    slept, t = [], [0.0]

    def cpu():
        t[0] += 0.5
        return t[0]
    _sweep("dry", sleep=slept.append, cpu=cpu)
    assert slept == [gs.REST * 0.5, gs.REST * 0.5], "after each batch, REST times what it took"


def test_the_work_of_the_processes_other_threads_is_not_its_own(armed, monkeypatch):
    """Beside the pack comparison and the vendor check (threads of the same process) it rested 88% of its time on
    2026-12-30. Here another thread is busy all the while and the sweep only waits for three vendor answers."""
    monkeypatch.setattr(gs, "BATCH", 1)
    for t in ("AA", "BB", "CC"):
        _held(t)
    slept, stop = [], threading.Event()

    def busy():
        while not stop.is_set():
            sum(range(2000))

    def job(sym, tf, older, newer, n, run):
        time.sleep(0.4)
        return {"rounds": 1, "new_rows": 0, "proved": 0, "why": "unanchored"}
    other = threading.Thread(target=busy, daemon=True)
    other.start()
    try:
        st = _sweep(job=job, sleep=slept.append)
    finally:
        stop.set()
        other.join()
    assert _c60(st)["reads"] == 3 and len(slept) == 3
    assert sum(slept) < gs.REST * 0.4, "its own work here is a few hundredths of a second, the other thread's over one"


# ---- stages: the timeframes a pass takes and the vendor reads of each (BARS_GAP_SWEEP_TFS) ---------------------------------

ALL = "1,15,60,30,5"
STAGE = "1:100,15:50,60:50,30:50,5:50"


def _held_in(ticker, *tfs):
    """`_held` (60m), and the same rows under other timeframes: cut at the same place in each."""
    old, new = _held(ticker)
    for tf in tfs:
        bars_sqlite.put_bars(ticker, tf, old + new)
    return old, new


@pytest.mark.parametrize("raw, want", [
    (None, ALL), ("", ALL), ("  ", ALL), (STAGE, STAGE), (" 60 : 7 , 1 ", "60:7,1"), ("5", "5"),
    ("2", None), ("15m", None), ("1;15", None), ("1:0", None), ("1:-5", None), ("1:x", None), ("1:1.5", None), ("1:", None),
    ("1,", None), (",", None), ("1,1", None), ("1:5,15,1:6", None), ("1:5:6", None), ("all", None)])
def test_the_list_of_timeframes_is_read_exactly_or_not_at_all(monkeypatch, raw, want):
    if raw is None:
        monkeypatch.delenv("BARS_GAP_SWEEP_TFS", raising=False)
    else:
        monkeypatch.setenv("BARS_GAP_SWEEP_TFS", raw)
    got = gs.tf_plan()
    assert (None if got is None else gs.order_text(got)) == want


def test_a_list_that_cannot_be_read_runs_nothing_and_is_said_once(armed, monkeypatch, caplog):
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _never)
    monkeypatch.setattr(gs, "_said_list", {})
    monkeypatch.setenv("BARS_GAP_SWEEP_TFS", "1:100,15m:50")
    _held("CUTA")
    for value, m in (("dry", "dry"), ("1", "on")):
        monkeypatch.setenv("BARS_GAP_SWEEP", value)
        assert gs.due(SAT) is None and gs.step(SAT) is None and _sweep(m) == {} == gs.load_state(), value
    said = [r.getMessage() for r in caplog.records if "BARS_GAP_SWEEP_TFS" in r.getMessage()]
    assert len(said) == 1 and "'1:100,15m:50' cannot be read" in said[0]
    monkeypatch.setenv("BARS_GAP_SWEEP", "undo")
    assert gs.due(SAT) == "undo", "an undo does not wait for a readable list"


def test_each_timeframe_stops_at_its_own_number_of_reads_and_the_stage_is_done(armed, monkeypatch, caplog):
    vendor = _Vendor(clean=True)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    for t in ("AAA", "BBB", "CCC", "DDD"):
        _held_in(t, "15", "30", "5")
    monkeypatch.setenv("BARS_GAP_SWEEP_TFS", "15:2,60:1,30")
    st = _sweep()
    assert [(a[1], a[0]) for a in vendor.asks] == [("15", "AAA"), ("15", "BBB"), ("60", "AAA"), ("30", "AAA"), ("30", "BBB"),
                                                   ("30", "CCC"), ("30", "DDD")]
    assert st["done"] is True and st["stopped"] == "" and st["full"] == ["15", "60"] and st["order"] == "15:2,60:1,30"
    assert {tf: (c["series"], c["reads"], c["proved"]) for tf, c in st["tfs"].items()} == {
        "15": (2, 2, 2), "60": (1, 1, 1), "30": (4, 4, 4)}, "5m is not in the list; what a limit left is not counted"
    line = [r.getMessage() for r in caplog.records if "[gap-sweep] 1 run=1" in r.getMessage()][-1]
    said = json.loads(line[line.index("{"):])
    assert " done: " in line and (said["order"], said["full"]) == ("15:2,60:1,30", ["15", "60"])
    assert gs.due(SAT) is None and gs.due(SAT + _dt.timedelta(days=1)) is None, "the next day it does not go on by itself"
    monkeypatch.setenv("BARS_GAP_SWEEP_RUN", "stage-2")
    assert gs.due(SAT) == "on"
    vendor.asks.clear()
    st = _sweep()
    assert [(a[1], a[0]) for a in vendor.asks] == [("15", "CCC"), ("15", "DDD"), ("60", "BBB")], "the next stage: what is left"
    assert st["done"] is True and st["full"] == ["15", "60"]


def test_a_series_begun_is_finished_and_the_next_is_not_begun(armed, monkeypatch):
    groups = _weeks("AAA", *WEEKS)
    _weeks("BBB", *WEEKS)
    monkeypatch.setattr(gs, "STRETCH_ROWS", 0)                # (each stretch one gap here: four reads a series)
    monkeypatch.setenv("BARS_GAP_SWEEP_TFS", "60:2")
    vendor = _Vendor(clean=True)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    st = _sweep()
    c = _c60(st)
    assert [a[0] for a in vendor.asks] == ["AAA"] * 4 and (c["series"], c["reads"], c["proved"]) == (1, 4, 1)
    assert _cut("AAA") == sum(len(g) for g in groups), "whole: a limit never leaves a series half proved"
    assert st["done"] is True and st["full"] == ["60"]


def test_a_read_that_failed_counts_in_the_timeframes_limit(armed, monkeypatch):
    for t in ("AAA", "BBB", "CCC"):
        _held(t)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(clean=True))
    monkeypatch.setenv("BARS_GAP_SWEEP_TFS", "60:2")
    ran = []

    def job(sym, tf, older, newer, n, run):
        ran.append(sym)
        if sym == "AAA":
            raise RuntimeError("vendor 503")
        return hf.run_job(sym, tf, older, newer, n, run=run)
    st = _sweep(job=job)
    c = _c60(st)
    assert ran == ["AAA", "BBB"] and (c["failed"], c["proved"]) == (1, 1) and st["done"] is True and st["full"] == ["60"]


def test_dry_counts_every_series_of_the_listed_timeframes_whatever_their_limits(armed, monkeypatch):
    monkeypatch.setenv("BARS_GAP_SWEEP", "dry")
    monkeypatch.setenv("BARS_GAP_SWEEP_TFS", "60:1")
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _never)
    for t in ("AAA", "BBB", "CCC"):
        _held_in(t, "15")
    st = _sweep("dry")
    assert set(st["tfs"]) == {"60"} and (_c60(st)["series"], _c60(st)["reads"]) == (3, 3)
    assert st["done"] is True and st["full"] == []


def test_the_list_is_part_of_the_pass_and_a_record_without_one_is_a_pass_over_all(armed, monkeypatch):
    vendor = _Vendor(clean=True)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    for t in ("AAA", "BBB", "CCC"):
        _held(t)
    monkeypatch.setenv("BARS_GAP_SWEEP_TFS", "60:1")
    assert _sweep()["done"] is True and gs.due(SAT) is None
    monkeypatch.setenv("BARS_GAP_SWEEP_TFS", "60:2")
    assert gs.due(SAT) == "on", "another list under the same token: another pass, from the start"
    st = _sweep()
    assert [a[0] for a in vendor.asks] == ["AAA", "BBB", "CCC"] and (_c60(st)["series"], _c60(st)["reads"]) == (3, 2)
    monkeypatch.delenv("BARS_GAP_SWEEP_TFS")
    assert gs.due(SAT) == "on"
    st = _sweep()
    assert st["done"] is True and st["order"] == ALL and gs.due(SAT) is None
    before = {k: v for k, v in gs.load_state().items() if k not in ("order", "full")}      # written before 2026-12-29
    gs.save_state(before)
    assert gs.due(SAT) is None
    monkeypatch.setenv("BARS_GAP_SWEEP_TFS", "60")
    assert gs.due(SAT) == "on"


def test_a_row_of_failures_over_two_timeframes_is_taken_back_in_the_lists_own_order(armed, monkeypatch):
    """60m before 15m here, as TFS never has them: the counts put back are those of the timeframe the row began in, and
    the later ones are dropped."""
    monkeypatch.setattr(gs, "BREAKER", 3)
    monkeypatch.setenv("BARS_GAP_SWEEP_TFS", "60,15")
    for t in ("AAA", "BBB"):
        _held_in(t, "15")
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(clean=True))
    down = [True]

    def job(sym, tf, older, newer, n, run):
        if down[0] and (tf, sym) != ("60", "AAA"):
            raise RuntimeError("vendor 503")
        return hf.run_job(sym, tf, older, newer, n, run=run)
    st = _sweep(job=job)
    assert st["done"] is False and st["next"] == [0, "AAA"] and "3 jobs failed in a row" in st["stopped"]
    assert set(st["tfs"]) == {"60"} and (_c60(st)["series"], _c60(st)["proved"], _c60(st)["failed"]) == (1, 1, 0)
    down[0] = False
    st = _sweep(job=job)
    assert st["done"] is True and {tf: (c["series"], c["proved"], c["failed"]) for tf, c in st["tfs"].items()} == {
        "60": (2, 2, 0), "15": (2, 2, 0)}


def test_an_undone_token_never_writes_again(armed, monkeypatch):
    """An undo runs once a token: what the token wrote after it, no undo would take back. Another list or a dry pass in
    between starts a new pass under a token, so the token itself is refused."""
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _Vendor(clean=True))
    monkeypatch.setenv("BARS_GAP_SWEEP_RUN", "one")
    _held("CUTA")
    assert _sweep()["done"] is True
    monkeypatch.setenv("BARS_GAP_SWEEP", "undo")
    assert gs.step(SAT)["undone"] == "one"
    monkeypatch.setenv("BARS_GAP_SWEEP_TFS", "60:5")
    monkeypatch.setenv("BARS_GAP_SWEEP", "dry")
    assert gs.due(SAT) == "dry" and _sweep("dry")["undone"] == "one"
    monkeypatch.setenv("BARS_GAP_SWEEP", "1")
    assert gs.due(SAT) is None
    monkeypatch.setenv("BARS_GAP_SWEEP_RUN", "two")
    assert gs.due(SAT) == "on"


def test_a_ticker_undone_by_name_stays_out_of_every_later_token_and_the_line_names_it(armed, monkeypatch, caplog):
    vendor = _Vendor(clean=True)
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", vendor)
    monkeypatch.setenv("BARS_GAP_SWEEP_RUN", "one")
    _held("BAD")
    _held("GOOD")
    assert _c60(_sweep())["proved"] == 2
    assert hf.undo("one", ["BAD"])["tickers"] == ["BAD"] and hf.undo("one")["tickers"] == ["GOOD"]
    vendor.asks.clear()
    for m, token in (("dry", "two"), ("on", "two"), ("on", "three")):
        monkeypatch.setenv("BARS_GAP_SWEEP", {"on": "1"}.get(m, m))
        monkeypatch.setenv("BARS_GAP_SWEEP_RUN", token)
        caplog.clear()
        with caplog.at_level("WARNING", logger=gs.log.name):
            st = _sweep(m)
        c = _c60(st)
        assert c["refused"] == {"undone": 1} and st["stays_out"] == ["BAD"], (m, token)
        assert '"stays_out": ["BAD"]' in [r.getMessage() for r in caplog.records if "[gap-sweep]" in r.getMessage()][-1]
    assert [a[0] for a in vendor.asks] == ["GOOD"], "filled again once, under the token after its run was undone"
    hf.put_back(["BAD"])
    monkeypatch.setenv("BARS_GAP_SWEEP_RUN", "four")
    st = _sweep()
    assert _c60(st)["proved"] == 1 and st["stays_out"] == [] and [a[0] for a in vendor.asks] == ["GOOD", "BAD"]


def test_a_stretch_the_company_is_not_known_across_is_counted_and_never_read(armed, monkeypatch):
    """L1 of the review of the weekend's order: the daily is silent from 2025-02-28 to 2025-05-01, and the reused-symbol
    table (the only judge: no listing answer is on file) was made before trading came back."""
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", _never)
    _held("CUTA")
    made = ["2025-04-30"]
    monkeypatch.setattr(bars_series_start, "_doc", lambda: {"generated": made[0]})
    for m in ("dry", "on"):
        monkeypatch.setenv("BARS_GAP_SWEEP", {"on": "1"}.get(m, m))
        c = _c60(_sweep(m))
        assert (c["cut"], c["provable"], c["reads"], c["refused"]) == (1, 0, 0, {"before_floor": 1}), m
    made[0] = "2025-05-01"
    monkeypatch.setenv("BARS_GAP_SWEEP", "dry")
    monkeypatch.setenv("BARS_GAP_SWEEP_RUN", "two")
    assert _c60(_sweep("dry"))["provable"] == 1
