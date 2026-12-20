"""After the close, the vendor's historical aggregates win over the AM stream (2026-11-26, candle-accuracy audit class 2).

Every live 1m/5m row is the vendor's AM bar, emitted at the minute's end. A trade corrected, cancelled or reported late
after that reaches the vendor's historical aggregates but never the AM, and every repair kept the stream's minute, so the
store kept the AM's version forever (SPY 2026-11-19 15:45: a high $13.77 above TradingView's). `bars_live_store
.settle_pass` re-reads each covered ticker's day from the vendor once the extended session has closed, replaces the rows
that differ, re-derives that day's 15m/30m/60m from the corrected 5m, and never erases a stored row.

A real bars.db in a temp dir, a stubbed vendor (`bars_live_store._fetch`) that records every call. No real market data.
"""
from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch
from api.services import bars_live_store as bls

_ET = ZoneInfo("America/New_York")
_DAY = (2026, 11, 11)                    # a Wednesday, a full NYSE session (extended close 20:00 ET)
_AFTER = datetime(2026, 11, 11, 20, 31, tzinfo=_ET)


def _ts(h, mi, day=_DAY) -> int:
    return int(datetime(*day, h, mi, tzinfo=_ET).timestamp())


def _rows(step_min, start=(4, 0), end=(20, 0), seed=0):
    out, t, stop, i = [], _ts(*start), _ts(*end), 0
    while t < stop:
        p = 10.0 + ((i * 7 + seed) % 11) * 0.01
        out.append({"t": t, "o": p, "h": p + 0.05 + (i % 3) * 0.01, "l": p - 0.05, "c": p + 0.01, "v": 100 + i + seed})
        t += step_min * 60
        i += 1
    return out


@pytest.fixture
def env(tmp_path, monkeypatch):
    from api.services import bars_sqlite as sq
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / "bars.db"))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))     # the settle's per-day progress file stays in the test's dir
    sq.bump_db_epoch()
    sq.init_db()
    bls._reset_for_tests()
    monkeypatch.setattr(bls, "enabled", lambda: True)
    monkeypatch.setattr(bls, "SETTLE_ENABLED", True)
    monkeypatch.setattr(bls, "SPIKE_REPAIR_ENABLED", False, raising=False)  # its own rails: tests/test_spike_repair.py
    vendor = {"rows": {}, "calls": [], "fail": set()}

    def _fetch(sym, mult, frm, to):
        vendor["calls"].append((sym, mult, frm, to))
        if (sym, str(mult)) in vendor["fail"]:
            raise RuntimeError("provider 503")
        return [dict(b) for b in vendor["rows"].get((sym, str(mult)), [])]
    monkeypatch.setattr(bls, "_fetch", _fetch)
    yield sq, vendor
    bls._reset_for_tests()
    sq.bump_db_epoch()


def _stream_day(sq, sym="SPY"):
    """The day as the AM stream left it: 5m, and the 15m/30m/60m derived from it."""
    five = _rows(5)
    sq.put_bars(sym, "5", five)
    fifteen = bars_fetch._resample_derived("15", five)
    sq.put_bars(sym, "15", fifteen)
    for tf in ("30", "60"):
        sq.put_bars(sym, tf, bars_fetch._resample_derived(tf, fifteen))
    with bls._lock:
        bls._covered5.add(sym)
    return five


def _row(sq, sym, tf, t):
    return next((r for r in sq.get_bars_since(sym, tf, t - 1) if int(r[0]) == t), None)


def test_settle_replaces_the_stream_row_the_vendor_corrected(env):
    sq, vendor = env
    five = _stream_day(sq)
    corrected = [dict(b) for b in five]
    k = next(i for i, b in enumerate(corrected) if b["t"] == _ts(15, 45))
    corrected[k]["h"] = corrected[k]["h"] - 0.04       # the AM's high came from a print the vendor later corrected
    corrected[k]["v"] = corrected[k]["v"] + 37         # and a late-reported trade joined the bar
    vendor["rows"][("SPY", "5")] = corrected
    counts = bls.settle_pass(_AFTER)
    r = _row(sq, "SPY", "5", _ts(15, 45))
    assert (round(r[2], 6), int(r[5])) == (round(corrected[k]["h"], 6), corrected[k]["v"])
    assert counts["rows_replaced"] == 1, "only the differing row is written"
    assert counts["changed_tickers"] == 1 and counts["failed"] == 0
    assert vendor["calls"] == [("SPY", 5, _ts(4, 0) * 1000, _ts(20, 0) * 1000 - 1)], "one call for the day"


def test_settle_rederives_the_day_s_15m_30m_60m_from_the_corrected_5m(env):
    sq, vendor = env
    five = _stream_day(sq)
    corrected = [dict(b) for b in five]
    k = next(i for i, b in enumerate(corrected) if b["t"] == _ts(15, 45))
    corrected[k]["h"] = corrected[k]["h"] + 2.0
    vendor["rows"][("SPY", "5")] = corrected
    bls.settle_pass(_AFTER)
    for tf, base in (("15", "5"), ("30", "15"), ("60", "15")):
        stored = [dict(t=r[0], o=r[1], h=r[2], l=r[3], c=r[4], v=r[5])
                  for r in sq.get_bars_since("SPY", tf, _ts(4, 0) - 1) if r[0] < _ts(20, 0)]
        src = [dict(t=r[0], o=r[1], h=r[2], l=r[3], c=r[4], v=r[5])
               for r in sq.get_bars_since("SPY", base, _ts(4, 0) - 1) if r[0] < _ts(20, 0)]
        want = [b for b in bars_fetch._resample_derived(tf, src) if b["t"] < _ts(20, 0)]
        assert [(b["t"], round(b["h"], 6)) for b in stored] == [(b["t"], round(b["h"], 6)) for b in want], tf
    assert max(round(r[2], 6) for r in sq.get_bars_since("SPY", "15", _ts(15, 44))
               if r[0] < _ts(16, 0)) == round(corrected[k]["h"], 6)


def test_settle_never_erases_and_survives_a_failed_or_empty_answer(env):
    sq, vendor = env
    five = _stream_day(sq)
    _stream_day(sq, "QQQ")
    vendor["rows"][("SPY", "5")] = []                  # the vendor answered nothing
    vendor["fail"].add(("QQQ", "5"))                   # the vendor failed
    before = {s: sq.get_bars_since(s, "5", _ts(4, 0) - 1) for s in ("SPY", "QQQ")}
    counts = bls.settle_pass(_AFTER)
    assert {s: sq.get_bars_since(s, "5", _ts(4, 0) - 1) for s in ("SPY", "QQQ")} == before
    assert counts["failed"] == 1 and counts["rows_replaced"] == 0
    lacking = [dict(b) for b in five if b["t"] != _ts(12, 0)]     # the vendor lacks one bar the stream has
    vendor["rows"][("SPY", "5")] = lacking
    vendor["fail"].clear()
    bls._settle["done_ymd"] = None
    counts = bls.settle_pass(_AFTER)
    assert _row(sq, "SPY", "5", _ts(12, 0)) is not None, "a row the vendor lacks is left (and counted)"
    assert counts["rows_vendor_lacks"] == 1


def test_settle_covers_1m_for_the_1m_covered_tickers(env):
    sq, vendor = env
    ones = _rows(1, start=(9, 30), end=(9, 40))
    sq.put_bars("SPY", "1", ones)
    with bls._lock:
        bls._covered1.add("SPY")
    corrected = [dict(b) for b in ones]
    corrected[3]["l"] = corrected[3]["l"] + 0.02
    vendor["rows"][("SPY", "1")] = corrected
    counts = bls.settle_pass(_AFTER)
    assert round(_row(sq, "SPY", "1", corrected[3]["t"])[3], 6) == round(corrected[3]["l"], 6)
    assert counts["rows_replaced"] == 1


@pytest.mark.parametrize("when,due", [
    (datetime(2026, 11, 11, 10, 0, tzinfo=_ET), False),     # the regular session
    (datetime(2026, 11, 11, 16, 30, tzinfo=_ET), False),    # after the close, the extended session still running
    (datetime(2026, 11, 11, 20, 29, tzinfo=_ET), False),    # 29 minutes after the extended close
    (datetime(2026, 11, 11, 20, 30, tzinfo=_ET), True),
    (datetime(2026, 11, 14, 21, 0, tzinfo=_ET), False),     # a Saturday
    (datetime(2026, 11, 26, 21, 0, tzinfo=_ET), False),     # Thanksgiving
    (datetime(2026, 11, 27, 17, 30, tzinfo=_ET), True),     # the half day: the extended session closes at 17:00
    (datetime(2026, 11, 27, 17, 29, tzinfo=_ET), False),
])
def test_settle_is_due_only_after_the_extended_close_of_a_trading_day(env, when, due):
    assert bls._settle_due(when) is due


def test_settle_runs_once_per_day_and_honours_the_kill_switch(env, monkeypatch):
    sq, vendor = env
    _stream_day(sq)
    vendor["rows"][("SPY", "5")] = _rows(5)
    assert bls._settle_due(_AFTER) is True
    bls.settle_pass(_AFTER)
    assert bls._settle_due(_AFTER) is False, "done for the day"
    assert bls._settle_due(datetime(2026, 11, 12, 20, 31, tzinfo=_ET)) is True, "the next trading day is due again"
    monkeypatch.setattr(bls, "SETTLE_ENABLED", False)
    assert bls._settle_due(datetime(2026, 11, 12, 20, 31, tzinfo=_ET)) is False
    assert "settle" in bls.status()


# ── #2774 review round (FIX FIRST): M1, M2, the marker, the bucket share, the seal ──────────────────────────────────

def test_m1_a_restart_between_the_5m_write_and_the_rederive_still_corrects_the_15m(env):
    """The 5m was settled, then the process died before the 15m/30m/60m were re-derived. The next pass finds the 5m
    already equal to the vendor's (nothing to replace) and must still re-derive the day from it."""
    sq, vendor = env
    five = _stream_day(sq)                                   # 15/30/60 derived from the STREAM's 5m
    corrected = [dict(b) for b in five]
    k = next(i for i, b in enumerate(corrected) if b["t"] == _ts(15, 45))
    corrected[k]["h"] = corrected[k]["h"] + 2.0
    sq.put_bars("SPY", "5", corrected)                       # the first pass's 5m write landed ...
    vendor["rows"][("SPY", "5")] = corrected                 # ... and the vendor agrees with it now
    counts = bls.settle_pass(_AFTER)                         # the pass after the restart
    assert counts["rows_replaced"] == 0
    top = max(round(r[2], 6) for r in sq.get_bars_since("SPY", "15", _ts(15, 44)) if r[0] < _ts(16, 0))
    assert top == round(corrected[k]["h"], 6), "the 15m still carries the stream's 5m"
    assert counts["derived_rows"] >= 3


def test_m2_only_a_material_difference_replaces_a_row(env):
    """A row is replaced only when O/H/L/C differ at the store's 4 dp grain, or volume differs by more than
    max(2% of the vendor's, 100 shares). Anything less is counted, not written (no nightly history_rev churn)."""
    sq, vendor = env
    five = _stream_day(sq)
    at = {b["t"]: i for i, b in enumerate(five)}
    big = [_ts(10, 0), _ts(10, 5), _ts(10, 10)]
    for t in big:
        five[at[t]]["v"] = 10_000
    sq.put_bars("SPY", "5", five)
    vendor_rows = [dict(b) for b in five]
    vendor_rows[at[_ts(10, 0)]]["v"] = 10_150                # +150 < max(203, 100): immaterial
    vendor_rows[at[_ts(10, 5)]]["v"] = 10_300                # +300 > max(206, 100): material
    vendor_rows[at[_ts(10, 10)]]["h"] += 0.00003             # below the 4 dp grain: immaterial
    vendor_rows[at[_ts(11, 0)]]["v"] += 80                   # +80 shares on a ~100-share bar: under 100, immaterial
    vendor_rows[at[_ts(11, 5)]]["c"] += 0.0001               # one grain step: material
    vendor["rows"][("SPY", "5")] = vendor_rows
    counts = bls.settle_pass(_AFTER)
    assert counts["rows_replaced"] == 2, counts
    assert counts["rows_immaterial"] == 3, counts
    assert int(_row(sq, "SPY", "5", _ts(10, 0))[5]) == 10_000, "an immaterial volume difference is not written"
    assert int(_row(sq, "SPY", "5", _ts(10, 5))[5]) == 10_300


def test_the_done_marker_survives_a_restart(env):
    sq, vendor = env
    _stream_day(sq)
    vendor["rows"][("SPY", "5")] = _rows(5)
    bls.settle_pass(_AFTER)
    bls._reset_for_tests()                                   # what a restart forgets (memory); bars.db keeps the marker
    assert bls._settle["done_ymd"] is None
    bls._load_settle_marker()
    assert bls._settle_due(_AFTER) is False, "a restart after the pass would re-run ~3.7k vendor calls"
    assert bls._settle_due(datetime(2026, 11, 12, 20, 31, tzinfo=_ET)) is True


def test_the_settle_takes_at_most_its_share_of_the_vendor_bucket(env, monkeypatch):
    sq, vendor = env
    from api.services import massive
    assert bls._settle_rate_per_min() == pytest.approx(massive._MASSIVE_RATE_LIMIT_PER_MIN * bls.SETTLE_BUCKET_SHARE)
    assert 0 < bls.SETTLE_BUCKET_SHARE <= 0.5
    order = []
    monkeypatch.setattr(bls, "_settle_take", lambda: order.append("take"))
    real = bls._fetch
    monkeypatch.setattr(bls, "_fetch", lambda *a: (order.append("fetch"), real(*a))[1])
    _stream_day(sq)
    _stream_day(sq, "QQQ")
    vendor["rows"][("SPY", "5")] = _rows(5)
    bls.settle_pass(_AFTER)
    assert order == ["take", "fetch", "take", "fetch"], "every vendor call waits on the settle's own share first"


def test_the_pass_advances_the_seal_check_so_an_older_repair_cannot_overwrite_settled_rows(env):
    sq, vendor = env
    five = _stream_day(sq)
    t_pre = _AFTER.timestamp() - 300                         # a repair that CHECKED before the pass ...
    sq.record_sealed("SPY", "5", float(_ts(20, 0)), float(_ts(4, 0)), t_pre - 600)
    corrected = [dict(b) for b in five]
    k = next(i for i, b in enumerate(corrected) if b["t"] == _ts(15, 45))
    corrected[k]["h"] += 1.0
    vendor["rows"][("SPY", "5")] = corrected
    bls.settle_pass(_AFTER)
    assert sq.series_meta("SPY", "5")["sealed_checked_at"] >= t_pre
    stale = dict(five[k])                                    # ... and WRITES after it, carrying the stream's high
    sq.put_bars("SPY", "5", [stale], checked_at=t_pre)
    assert round(_row(sq, "SPY", "5", _ts(15, 45))[2], 6) == round(corrected[k]["h"], 6)


def test_the_check_time_is_taken_per_ticker_just_before_its_fetch(env, monkeypatch):
    """#2774 round 2 (LOW): an after-hours tail heal that seals a series MID-PASS, after the pass started but before
    this ticker's fetch, must not make the settle's later write of that ticker read as the older check."""
    import time as _real
    from types import SimpleNamespace
    sq, vendor = env
    clock = {"n": 1_800_000_000.0}

    def _now():
        clock["n"] += 10.0
        return clock["n"]
    monkeypatch.setattr(bls, "time", SimpleNamespace(time=_now, monotonic=_real.monotonic, sleep=_real.sleep))
    monkeypatch.setattr(bls, "SETTLE_WORKERS", 1)
    five = _stream_day(sq, "SPY")
    _stream_day(sq, "QQQ")
    corrected = [dict(b) for b in five]
    k = next(i for i, b in enumerate(corrected) if b["t"] == _ts(15, 45))
    corrected[k]["h"] += 1.5
    vendor["rows"][("SPY", "5")] = corrected
    vendor["rows"][("QQQ", "5")] = _rows(5)
    real_fetch = bls._fetch

    def _fetch(sym, mult, frm, to):
        if sym == "QQQ":                       # while QQQ is read, a tail heal seals SPY's 5m with a check NOW
            sq.record_sealed("SPY", "5", float(_ts(20, 0)), float(_ts(4, 0)), clock["n"] + 5.0)
        return real_fetch(sym, mult, frm, to)
    monkeypatch.setattr(bls, "_fetch", _fetch)
    bls.settle_pass(_AFTER)                   # sorted: QQQ first, then SPY
    assert round(_row(sq, "SPY", "5", _ts(15, 45))[2], 6) == round(corrected[k]["h"], 6), (
        "the settle's SPY write carried the pass start's check and was dropped as older than the mid-pass seal")


# ── 2026-12-01: a settle never holds running=true for ever (finally, a stop, a stale-run timeout) ─────────────────
def test_the_running_flag_is_cleared_when_the_pass_raises(env, monkeypatch):
    def _boom(now=None, **kw):
        bls._settle.update(running=True, started_at=1.0, finished_at=None)
        raise RuntimeError("the pass died")
    monkeypatch.setattr(bls, "_settle_pass", _boom)
    with pytest.raises(RuntimeError):
        bls.settle_pass(_AFTER)
    assert bls._settle["running"] is False and bls._settle["ended"] == "error" and bls._settle["finished_at"]


def _blocking_settle(monkeypatch, release):
    import threading
    started = threading.Event()
    started.calls = []

    def _one(sym, tf, lo, hi, keep_got=None):
        started.calls.append(sym)
        started.set()
        release.wait(10)
        return 0, 0, 0, False, 0.0
    monkeypatch.setattr(bls, "_settle_one", _one)
    with bls._lock:
        bls._covered5.update({"AAA", "BBB", "CCC", "DDD", "EEE", "FFF", "GGG", "HHH"})
    monkeypatch.setattr(bls, "SETTLE_WORKERS", 2)
    return started


def test_a_stop_ends_the_pass_after_the_series_in_hand(env, monkeypatch):
    import threading
    release = threading.Event()
    started = _blocking_settle(monkeypatch, release)
    out = {}
    t = threading.Thread(target=lambda: out.update(c=bls.settle_pass(_AFTER)))
    t.start()
    assert started.wait(10)
    assert bls.settle_stop()["stopping"] is True
    release.set()
    t.join(10)
    assert bls._settle["running"] is False and bls._settle["ended"] == "stopped"
    assert len(started.calls) <= 2                              # the workers took no series after the stop
    assert bls._settle.get("done_ymd") is None                 # a stopped pass never marks the day done
    assert bls.settle_stop()["stopping"] is False               # nothing left to stop


def test_a_stuck_pass_times_out_instead_of_holding_running(env, monkeypatch):
    import threading
    import time as _t
    release = threading.Event()                                 # never set: the workers stay blocked
    _blocking_settle(monkeypatch, release)
    monkeypatch.setattr(bls, "SETTLE_MAX_S", 0.3)
    t0 = _t.monotonic()
    bls.settle_pass(_AFTER)
    assert _t.monotonic() - t0 < 5
    assert bls._settle["running"] is False and bls._settle["ended"] == "timeout"
    release.set()


def test_bars_api_serves_the_leaders_thread_dump_and_a_settle_stop():
    import inspect
    from api import bars_api_main, debug_dump_router
    src = inspect.getsource(bars_api_main)
    assert '@app.get("/internal/threads-dump")' in src and '@app.post("/internal/live-settle/stop")' in src
    assert "forward_to_leader(\"GET\", f\"/internal/threads-dump?" in src
    text = debug_dump_router.render_threads(0)
    assert text.startswith("process uptime:") and "threads:" in text



# ── review of #3535: S1 the leader serves both routes, S2 a stop ends a STUCK pass, S3 a freed worker takes nothing ──
def test_the_leaders_handler_serves_the_dump_and_the_stop(monkeypatch):
    import http.server
    import json as _json
    import threading
    import urllib.request
    from api.services import bars_api_roles
    monkeypatch.setattr(bars_api_roles, "leader_token", lambda: "tok")
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), bars_api_roles._LeaderHandler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        base = f"http://127.0.0.1:{srv.server_address[1]}"
        req = urllib.request.Request(base + "/internal/threads-dump?cpu=9", headers={"X-Bars-Leader-Token": "tok"})
        with urllib.request.urlopen(req, timeout=20) as r:
            text = r.read().decode()
            assert r.status == 200 and r.headers["Content-Type"].startswith("text/plain")
        assert "threads:" in text and "cpu window: 5.00s" in text           # the window clamped to 5 s
        req = urllib.request.Request(base + "/internal/live-settle/stop", data=b"", method="POST",
                                     headers={"X-Bars-Leader-Token": "tok"})
        with urllib.request.urlopen(req, timeout=20) as r:
            assert r.status == 200 and _json.loads(r.read())["stopping"] is False
    finally:
        srv.shutdown()


def test_a_stop_ends_a_STUCK_pass_within_the_grace(env, monkeypatch):
    import threading
    import time as _t
    release = threading.Event()                                 # never set before the stop: the workers stay stuck
    started = _blocking_settle(monkeypatch, release)
    monkeypatch.setattr(bls, "SETTLE_STOP_GRACE_S", 0.5)
    out = {}
    t = threading.Thread(target=lambda: out.update(c=bls.settle_pass(_AFTER)))
    t.start()
    assert started.wait(10)
    t0 = _t.monotonic()
    assert bls.settle_stop()["stopping"] is True
    t.join(10)
    assert not t.is_alive() and _t.monotonic() - t0 < 5
    assert bls._settle["running"] is False and bls._settle["ended"] == "stopped"
    # S3: the stuck workers free themselves after their pass ended: they take NOTHING more
    taken = len(started.calls)
    release.set()
    _t.sleep(0.5)
    assert len(started.calls) == taken


# ── 2026-12-01: a settle survives a restart (deploys every ~20-30 min tonight): it resumes per series ──────────────
def _counting_settle(monkeypatch, fail=()):
    seen = []

    def _one(sym, tf, lo, hi, keep_got=None):
        seen.append((sym, tf))
        if sym in fail:
            raise RuntimeError("provider 503")
        return 0, 0, 0, False, 0.0
    monkeypatch.setattr(bls, "_settle_one", _one)
    monkeypatch.setattr(bls, "SETTLE_WORKERS", 1)
    return seen


def test_a_restarted_pass_resumes_after_the_last_settled_series(env, monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    syms = ["AAA", "BBB", "CCC", "DDD", "EEE"]
    with bls._lock:
        bls._covered5.update(syms)
    ymd = int(_AFTER.astimezone(bls._ET).strftime("%Y%m%d"))
    for s_ in syms[:3]:                                       # the pass before the restart settled the first k=3
        bls._progress_add(ymd, s_, "5")
    seen = _counting_settle(monkeypatch)
    counts = bls.settle_pass(_AFTER)
    assert [s_ for s_, _tf in seen] == ["DDD", "EEE"]       # resumes at k+1, never redoes 1..k
    assert counts["resumed_skipped"] == 3 and counts["tickers"] == 2
    assert not (tmp_path / f"live_settle_progress_{ymd}.txt").exists()   # the day is settled: its progress is gone


def test_each_settled_series_is_recorded_and_a_failed_one_is_not(env, monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    with bls._lock:
        bls._covered5.update({"AAA", "BBB", "CCC"})
    ymd = int(_AFTER.astimezone(bls._ET).strftime("%Y%m%d"))
    seen = _counting_settle(monkeypatch, fail={"BBB"})
    monkeypatch.setattr(bls, "_save_settle_marker", lambda y: None)
    monkeypatch.setattr(bls, "_progress_clear", lambda y: None)   # keep the file to read it
    bls.settle_pass(_AFTER)
    assert bls._progress_load(ymd) == {("AAA", "5"), ("CCC", "5")}   # BBB failed: a resumed pass retries it
    seen.clear()
    bls.settle_pass(_AFTER)
    assert seen == [("BBB", "5")]


def test_an_unreadable_progress_file_redoes_the_day(env, monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path / "missing"))
    assert bls._progress_load(20261130) == set()


# ── 2026-12-01: POST /internal/live-settle/run?day=YYYY-MM-DD settles ONE named day (the loop only settles TODAY's) ──
_LATER = datetime(2026, 11, 13, 9, 0, tzinfo=_ET)          # two sessions after _DAY, before the open


def _wait_gate(timeout=10.0):
    import time as _t
    t0 = _t.monotonic()
    while bls._settle_gate.locked() and _t.monotonic() - t0 < timeout:
        _t.sleep(0.02)
    assert not bls._settle_gate.locked(), "the route's pass never released the gate"


def _windowed_settle(monkeypatch):
    seen = []

    def _one(sym, tf, lo, hi, keep_got=None):
        seen.append((sym, tf, lo, hi))
        return 0, 0, 0, False, 0.0
    monkeypatch.setattr(bls, "_settle_one", _one)
    monkeypatch.setattr(bls, "SETTLE_WORKERS", 1)
    return seen


@pytest.mark.parametrize("day,now,code,why", [
    ("", _LATER, 400, "bad day"),
    ("2026-13-01", _LATER, 400, "bad day"),
    ("11/11/2026", _LATER, 400, "bad day"),
    ("2026-11-14", _LATER, 400, "future day"),
    ("2026-11-08", _LATER, 400, "not a trading day"),            # a Sunday
    ("2026-11-26", datetime(2026, 11, 30, 9, 0, tzinfo=_ET), 400, "not a trading day"),   # Thanksgiving
    ("2026-11-11", datetime(2026, 11, 11, 20, 29, tzinfo=_ET), 409, "not due yet"),        # 1 min early
    ("2026-11-11", datetime(2026, 11, 11, 12, 0, tzinfo=_ET), 409, "not due yet"),         # in the session
])
def test_the_run_route_refuses_and_starts_nothing(env, monkeypatch, day, now, code, why):
    seen = _windowed_settle(monkeypatch)
    with bls._lock:
        bls._covered5.add("AAA")
    got, body = bls.settle_run_day(day, now=now)
    assert (got, body["refused"]) == (code, why)
    assert not bls._settle_gate.locked() and not bls._settle["running"] and seen == []


def test_the_run_route_refuses_when_the_settle_is_disabled(env, monkeypatch):
    monkeypatch.setattr(bls, "SETTLE_ENABLED", False)
    assert bls.settle_run_day("2026-11-11", now=_LATER) == (409, {"refused": "settle disabled", "day": 20261111})
    assert not bls._settle_gate.locked()


def test_the_run_route_settles_the_NAMED_past_day_in_the_background(env, monkeypatch):
    seen = _windowed_settle(monkeypatch)
    with bls._lock:
        bls._covered5.update({"AAA", "BBB"})
    code, body = bls.settle_run_day("2026-11-11", now=_LATER)
    assert code == 202 and body == {"started": True, "day": 20261111, "resumes_after": 0}
    _wait_gate()
    lo, hi = bars_fetch._session_window(datetime(*_DAY, tzinfo=_ET), "eth")
    assert sorted(seen) == [("AAA", "5", lo, hi), ("BBB", "5", lo, hi)]      # the 11-11 window, not 11-13's
    assert bls._settle["ended"] == "done" and bls._settle["done_ymd"] == 20261111
    assert bls._settle["day"] == 20261111
    assert bls._load_settle_marker() == 20261111


def test_today_once_due_is_run_with_the_current_clock(env, monkeypatch):
    seen = _windowed_settle(monkeypatch)
    with bls._lock:
        bls._covered5.add("AAA")
    assert bls.settle_run_day("2026-11-11", now=_AFTER)[0] == 202
    _wait_gate()
    lo, hi = bars_fetch._session_window(_AFTER, "eth")
    assert seen == [("AAA", "5", lo, hi)] and bls._settle["done_ymd"] == 20261111


def test_the_run_route_resumes_from_the_days_progress_file(env, monkeypatch):
    seen = _windowed_settle(monkeypatch)
    syms = ["AAA", "BBB", "CCC", "DDD"]
    with bls._lock:
        bls._covered5.update(syms)
    for s_ in syms[:3]:
        bls._progress_add(20261111, s_, "5")
    code, body = bls.settle_run_day("2026-11-11", now=_LATER)
    assert code == 202 and body["resumes_after"] == 3
    _wait_gate()
    assert [s_ for s_, *_ in seen] == ["DDD"] and bls._settle["resumed_skipped"] == 3


def test_a_past_day_never_pulls_the_done_marker_back(env, monkeypatch):
    """11-30 run after 12-01 settled: the marker stays 12-01, or the loop would settle 12-01 a second time."""
    _windowed_settle(monkeypatch)
    with bls._lock:
        bls._covered5.add("AAA")
    bls._settle["done_ymd"] = 20261112
    bls._save_settle_marker(20261112)
    later = datetime(2026, 11, 12, 21, 0, tzinfo=_ET)                    # 11-12 is due AND already settled
    assert bls.settle_run_day("2026-11-11", now=later)[0] == 202
    _wait_gate()
    assert bls._settle["done_ymd"] == 20261112 and bls._load_settle_marker() == 20261112
    assert bls._settle_due(later) is False


def test_one_pass_at_a_time_whichever_path_started_it(env, monkeypatch):
    import threading
    release = threading.Event()
    started = _blocking_settle(monkeypatch, release)
    try:
        code, _ = bls.settle_run_day("2026-11-11", now=_LATER)
        assert code == 202 and started.wait(10)
        code, body = bls.settle_run_day("2026-11-11", now=_LATER)
        assert code == 409 and body["refused"] == "running"            # the route refuses a second start
        assert bls.settle_pass(_AFTER) == {"refused": "running"}        # and so does the minute loop's call
        assert bls._halfday_backfill_due(_AFTER) is False
    finally:
        release.set()
    _wait_gate()
    assert bls._settle["ended"] == "done"
    assert bls.settle_run_day("2026-11-11", now=_LATER)[0] == 202       # free again once it ended
    _wait_gate()


def test_the_gate_is_released_when_the_pass_raises(env, monkeypatch):
    def _boom(now=None, **kw):
        raise RuntimeError("the pass died")
    monkeypatch.setattr(bls, "_settle_pass", _boom)
    assert bls.settle_run_day("2026-11-11", now=_LATER)[0] == 202
    _wait_gate()
    with pytest.raises(RuntimeError):
        bls.settle_pass(_AFTER)
    assert not bls._settle_gate.locked()


def test_the_leaders_handler_serves_the_run(monkeypatch):
    import http.server
    import json as _json
    import threading
    import urllib.error
    import urllib.request
    from api import bars_api_main
    from api.services import bars_api_roles
    import inspect
    src = inspect.getsource(bars_api_main)
    assert '@app.post("/internal/live-settle/run")' in src
    assert 'forward_to_leader("POST", f"/internal/live-settle/run?{request.url.query}"' in src
    calls = []
    monkeypatch.setattr(bars_api_roles, "leader_token", lambda: "tok")
    monkeypatch.setattr(bls, "settle_run_day", lambda day: (calls.append(day), (409, {"refused": "running"}))[1])
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), bars_api_roles._LeaderHandler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        base = f"http://127.0.0.1:{srv.server_address[1]}"
        req = urllib.request.Request(base + "/internal/live-settle/run?day=2026-11-30", data=b"", method="POST",
                                     headers={"X-Bars-Leader-Token": "tok"})
        with pytest.raises(urllib.error.HTTPError) as e:
            urllib.request.urlopen(req, timeout=20)
        assert e.value.code == 409 and _json.loads(e.value.read())["refused"] == "running"
        assert calls == ["2026-11-30"]
        req = urllib.request.Request(base + "/internal/live-settle/run?day=2026-11-30", data=b"", method="POST")
        with pytest.raises(urllib.error.HTTPError) as e:
            urllib.request.urlopen(req, timeout=20)                         # no bearer, no token: refused
        assert e.value.code == 401 and calls == ["2026-11-30"]
    finally:
        srv.shutdown()


def test_a_past_day_is_refused_while_the_session_window_is_open(env, monkeypatch):
    """(review of #3548, N1) a 1-2 h vendor pass never runs beside the open: refused 09:25-16:05 ET on a trading day."""
    from api.services import rth_write_budget
    monkeypatch.setattr(rth_write_budget, "ENABLED", True)
    seen = _windowed_settle(monkeypatch)
    with bls._lock:
        bls._covered5.add("AAA")
    in_rth = datetime(2026, 11, 13, 10, 0, tzinfo=_ET)
    assert bls.settle_run_day("2026-11-11", now=in_rth) == (409, {"refused": "in session", "day": 20261111})
    assert not bls._settle_gate.locked() and seen == []
    pre = datetime(2026, 11, 13, 9, 0, tzinfo=_ET)                     # before the window: allowed
    assert bls.settle_run_day("2026-11-11", now=pre)[0] == 202
    _wait_gate()



# ── 2026-12-01: a past day's CUT pass (its progress file remains) resumes on its own; no human re-POST ───────────────
def _stub_run(monkeypatch, code=202, body=None):
    calls = []
    monkeypatch.setattr(bls, "settle_run_day",
                        lambda day, now=None: (calls.append(day), (code, dict(body or {"started": True})))[1])
    return calls


def test_a_cut_past_day_pass_resumes_on_its_own_from_its_progress_file(env, monkeypatch, tmp_path):
    seen = _windowed_settle(monkeypatch)
    with bls._lock:
        bls._covered5.update({"AAA", "BBB", "CCC"})
    bls._progress_add(20261111, "AAA", "5")                    # a pass for 11-11 began, then a deploy cut it
    out = bls.resume_cut_pass(_LATER)
    assert out["code"] == 202 and out["day"] == 20261111 and out["resumes_after"] == 1
    _wait_gate()
    assert sorted(s_ for s_, *_ in seen) == ["BBB", "CCC"]       # resumed after the settled series
    assert bls._settle["ended"] == "done" and bls._settle["done_ymd"] == 20261111
    assert bls._pending_progress_days() == [] and bls.resume_cut_pass(_LATER) is None   # settled: nothing left
    assert not (tmp_path / "live_settle_resume_20261111.json").exists()                 # its resume state too


def test_nothing_to_resume_without_a_progress_file_and_today_is_the_loops(env, monkeypatch):
    calls = _stub_run(monkeypatch)
    assert bls.resume_cut_pass(_LATER) is None
    bls._progress_add(20261113, "AAA", "5")                    # TODAY's own pass: `_settle_due`'s, never resumed here
    assert bls.resume_cut_pass(_LATER) is None and calls == []


def test_the_run_routes_refusals_hold_and_a_waiting_refusal_never_counts(env, monkeypatch, tmp_path):
    from api.services import rth_write_budget
    monkeypatch.setattr(rth_write_budget, "ENABLED", True)
    _windowed_settle(monkeypatch)
    bls._progress_add(20261111, "AAA", "5")
    assert bls.resume_cut_pass(datetime(2026, 11, 13, 10, 0, tzinfo=_ET))["refused"] == "in session"
    assert bls._settle_gate.acquire(blocking=False)
    try:
        assert bls.resume_cut_pass(_LATER)["refused"] == "running"
    finally:
        bls._settle_gate.release()
    assert not (tmp_path / "live_settle_resume_20261111.json").exists()   # nothing recorded for a waiting refusal


def test_R1_only_a_stalled_attempt_counts_the_count_survives_a_restart_and_the_cap_needs_a_human(
        env, monkeypatch, caplog):
    import json as _json
    calls = _stub_run(monkeypatch)
    monkeypatch.setattr(bls, "RESUME_RETRY_S", 0.0)
    monkeypatch.setattr(bls, "RESUME_MAX_ATTEMPTS", 2)
    monkeypatch.setattr(bls, "_resume_warned", set())
    bls._progress_add(20261111, "AAA", "5")
    assert bls.resume_cut_pass(_LATER)["code"] == 202           # first resume: nothing to compare with
    st = _json.load(open(bls._resume_path(20261111)))
    assert (st["attempts"], st["last_size"]) == (0, 1)          # on disk: a restart keeps it
    bls._progress_add(20261111, "BBB", "5")                    # the pass made progress before the next cut
    bls.resume_cut_pass(_LATER)
    assert _json.load(open(bls._resume_path(20261111)))["attempts"] == 0     # progress: not counted
    bls.resume_cut_pass(_LATER)                                # no progress since: counted
    bls.resume_cut_pass(_LATER)                                # no progress again: counted -> the cap
    assert _json.load(open(bls._resume_path(20261111)))["attempts"] == 2
    with caplog.at_level("ERROR"):
        assert bls.resume_cut_pass(_LATER) is None             # left for a human ...
    assert any("NEEDS A HUMAN" in r.getMessage() for r in caplog.records)   # ... and said so
    assert len(calls) == 4


def test_R1_at_most_one_attempt_per_retry_window(env, monkeypatch):
    calls = _stub_run(monkeypatch)
    bls._progress_add(20261111, "AAA", "5")
    assert bls.resume_cut_pass(_LATER)["code"] == 202
    assert bls.resume_cut_pass(_LATER) is None and len(calls) == 1      # inside RESUME_RETRY_S


def test_N1_a_day_the_route_refuses_for_good_is_marked_dead_and_never_retried(env, monkeypatch):
    import json as _json
    monkeypatch.setattr(bls, "RESUME_RETRY_S", 0.0)
    bls._progress_add(20261108, "AAA", "5")                    # a Sunday: "not a trading day"
    out = bls.resume_cut_pass(_LATER)
    assert out["refused"] == "not a trading day"
    assert _json.load(open(bls._resume_path(20261108)))["dead"] is True
    calls = _stub_run(monkeypatch)
    assert bls.resume_cut_pass(_LATER) is None and calls == []


def test_N2_no_resume_starts_in_the_hours_before_todays_settle_is_due(env, monkeypatch):
    calls = _stub_run(monkeypatch)
    bls._progress_add(20261111, "AAA", "5")
    near = datetime(2026, 11, 13, 18, 0, tzinfo=_ET)            # 2.5 h before 11-13's 20:30 due
    assert bls.resume_cut_pass(near) is None and calls == []
    due = datetime(2026, 11, 13, 21, 0, tzinfo=_ET)             # due, today not settled yet
    assert bls.resume_cut_pass(due) is None and calls == []
    early = datetime(2026, 11, 13, 16, 0, tzinfo=_ET)           # 4.5 h before: allowed
    assert bls.resume_cut_pass(early)["code"] == 202 and calls == ["2026-11-11"]


def test_the_oldest_cut_day_goes_first(env, monkeypatch):
    calls = _stub_run(monkeypatch)
    bls._progress_add(20261112, "AAA", "5")
    bls._progress_add(20261111, "AAA", "5")
    bls.resume_cut_pass(_LATER)
    assert calls == ["2026-11-11"]


def test_the_loop_calls_the_resume():
    import inspect
    src = inspect.getsource(bls._settle_loop)
    assert "resume_cut_pass(now)" in src
