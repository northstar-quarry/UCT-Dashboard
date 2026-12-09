"""The nightly seed build's packs built in parallel by forked children (2026-12-09, api/services/ffseed_parallel.py).

THE PROOF: from one store (a real bars.db) and one warm corporate-action metadata cache, the build with a pool of
forked children publishes the SAME manifest and BYTE-IDENTICAL packs (main and ext, 5m / 15m / D / W / M) as the
serial build. A CONTROL beside it shows the fixture can tell: the same build with the metadata cache cold packs a
different daily (the split is not applied), so a child that did not hold the parent's cache would fail the proof.

Also pinned: every pack really came from a child; the pool is used only on the nightly path; a child that dies or
does not answer stops the pool and the rest is built serially, identically; an exception raised by a pack's build in
a child is raised where the serial build raised it; and the pool's size follows the cgroup's CPU and memory.
All data synthetic.
"""
import hashlib
import json
import os
import time
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch, bars_live_store as bls, bars_sanitize, bars_sqlite
from api.services import ffseed, ffseed_parallel as par

ET = ZoneInfo("America/New_York")
WED = date(2026, 11, 18)
NOW = datetime(2026, 11, 19, 1, 31, tzinfo=timezone.utc)
MAIN = ["AAA", "SPLT", "BBB"]
EXT = ["XAA", "XBB"]
TFS = ("5", "15", "D", "W", "M")
SPLIT_RATIO = 4.0

needs_fork = pytest.mark.skipif(not par.fork_available(), reason="the pool forks (Linux); this platform cannot")


def _sessions_through(last, n=130):
    out, d = [], last
    while len(out) < n:
        if bars_fetch._is_trading_day_ymd(d):
            out.append(d)
        d -= timedelta(days=1)
    return out[::-1]


def _ts(d, hh, mm):
    return int(datetime(d.year, d.month, d.day, hh, mm, tzinfo=ET).timestamp())


def _intraday(days, step, base):
    out = []
    for i, d in enumerate(days):
        m = 4 * 60
        while m < 20 * 60:
            px = round(base + i + m / 1000, 4)
            out.append({"t": _ts(d, m // 60, m % 60), "o": px, "h": round(px + 0.5, 4), "l": round(px - 0.5, 4),
                        "c": round(px + 0.25, 4), "v": 1000 + i})
            m += step
    return out


@pytest.fixture
def store(monkeypatch, tmp_path):
    """A real bars.db in a temp dir, no provider, no R2; SPLT has a declared 4:1 split in the metadata cache."""
    bars_fetch.end_request_budget()
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite._drop_local_conn()
    bars_sqlite.init_db()
    bls._reset_for_tests()

    def _no_provider(*a, **k):
        raise AssertionError("the seed build must not reach a provider")
    for name in ("_recent_daily_iso", "_delta_weekly", "_delta_monthly", "_fetch_daily_full"):
        if hasattr(bars_fetch, name):
            monkeypatch.setattr(bars_fetch, name, _no_provider)
    monkeypatch.setattr(bars_fetch, "_bounded_job", lambda name, *a, **k: None)
    monkeypatch.setattr(bls, "covered", lambda t, k: False)
    monkeypatch.setattr(bars_sanitize, "_schedule_store_repair", lambda *a, **k: None, raising=False)
    monkeypatch.setattr(ffseed, "_massive_split_rows", lambda s: (_ for _ in ()).throw(RuntimeError("offline")))
    monkeypatch.setattr(ffseed, "_massive_split_range", lambda a, b: [])
    monkeypatch.setattr(ffseed, "_fmp_cached_splits", lambda sym: [])
    monkeypatch.delenv("FFSEED_WM", raising=False)
    for tf in ("D", "W", "M"):
        monkeypatch.delenv(f"FFSEED_DEPTH_{tf}", raising=False)
    days = _sessions_through(WED, 400)
    split_day = days[300]
    intra = days[-12:]
    for n, sym in enumerate(MAIN + EXT):
        base = 50.0 + 10 * n
        daily = []
        for i, d in enumerate(days):
            px = base + i * 0.25
            if sym == "SPLT" and d < split_day:
                px *= SPLIT_RATIO                       # the stored daily is NOT adjusted: the cache's split heals it
            daily.append({"t": d.isoformat(), "o": round(px, 4), "h": round(px * 1.01, 4), "l": round(px * 0.99, 4),
                          "c": round(px, 4), "v": 1_000_000 + i})
        bars_sqlite.put_bars(sym, "D", daily, date_tf=True)
        bars_sqlite.put_bars(sym, "W", bars_fetch._resample_weekly_iso(daily), date_tf=True)
        bars_sqlite.put_bars(sym, "M", bars_fetch._resample_monthly_iso(daily), date_tf=True)
        bars_sqlite.put_bars(sym, "5", _intraday(intra, 5, base), date_tf=False)
        bars_sqlite.put_bars(sym, "15", _intraday(intra, 15, base), date_tf=False)
    key = bars_sanitize._META_KEY.format("SPLT")
    bars_sanitize._META_CACHE.set(key, {"ipo": None, "splits": [(split_day.isoformat(), SPLIT_RATIO)], "spinoffs": []},
                                  ttl=3600)
    for sym in MAIN + EXT:
        if sym != "SPLT":
            bars_sanitize._META_CACHE.set(bars_sanitize._META_KEY.format(sym), {"ipo": None, "splits": []}, ttl=3600)
    yield {"split_day": split_day}
    for sym in MAIN + EXT:
        bars_sanitize._META_CACHE.invalidate(bars_sanitize._META_KEY.format(sym))
    bars_fetch.end_request_budget()
    bars_sqlite._drop_local_conn()
    bls._reset_for_tests()


def _all(sym, tf):
    return True


def _build(workers, **over):
    kw = dict(tfs=TFS, symbols=MAIN, ext_symbols=EXT, asof=WED, now=NOW, min_symbols=1, complete=_all,
              splits=lambda a, s: None, absent=lambda a, s: sorted(set(s) | {"ZZGONE"}),
              delisted=lambda s: None, served_delisted=lambda u: [], no_provider_data=lambda s: None,
              reference=lambda: None, workers=workers)
    kw.update(over)
    return ffseed.build(**kw)


def _digest(built):
    return {k: hashlib.sha256(v).hexdigest() for k, v in sorted(built["packs"].items())}


def test_the_store_fixture_packs_every_timeframe(store):
    """Not vacuous: every timeframe's main and (intraday, D) ext pack holds every symbol, serially."""
    b = _build(1)
    m = b["manifest"]
    assert set(m["tfs"]) == set(TFS)
    assert all(m["tfs"][tf]["symbols"] == len(MAIN) for tf in TFS), {tf: e["symbols"] for tf, e in m["tfs"].items()}
    assert set(m["ext"]) == {"5", "15", "D"} and all(e["symbols"] == len(EXT) for e in m["ext"].values())
    assert m["absent"]["symbols"] == ["ZZGONE"]          # every packed symbol left the claim


def test_the_control_a_cold_metadata_cache_packs_a_different_daily(store):
    """The fixture CAN tell a child that did not hold the parent's metadata cache: without it the split is not
    applied and the daily pack's bytes differ (and W / M with it)."""
    warm = _digest(_build(1))
    bars_sanitize._META_CACHE.invalidate(bars_sanitize._META_KEY.format("SPLT"))
    cold = _digest(_build(1))
    assert warm["D"] != cold["D"]
    assert warm["5"] == cold["5"]                         # intraday reads no daily metadata


@needs_fork
def test_parallel_packs_are_byte_identical_to_the_serial_build(store):
    serial = _build(1)
    assert par.LAST["in_child"] == [] and par.LAST["workers"] == 1
    parallel = _build(4)
    keys = set(serial["packs"])
    assert keys == {"5", "15", "D", "W", "M", "ext/5", "ext/15", "ext/D"}
    assert _digest(parallel) == _digest(serial)
    assert json.dumps(parallel["manifest"], sort_keys=False) == json.dumps(serial["manifest"], sort_keys=False)
    # every pack came from a child, and more than one child built them
    assert sorted(par.LAST["in_child"]) == sorted(keys) and par.LAST["in_parent"] == []
    assert len(par.LAST["pids"]) >= 2 and os.getpid() not in par.LAST["pids"]
    assert par.LAST["stopped"] is None


@needs_fork
def test_a_pool_that_stops_builds_the_rest_serially_and_identically(store, monkeypatch):
    serial = _digest(_build(1))
    monkeypatch.setenv("FFSEED_PARALLEL_PACK_TIMEOUT", "0.001")    # nothing comes back in time: the pool is stopped
    out = _build(3)
    assert _digest(out) == serial
    assert par.LAST["stopped"] and par.LAST["in_parent"]
    # the pool's children are gone
    time.sleep(0.2)
    import multiprocessing
    assert not [p for p in multiprocessing.active_children() if p.is_alive()]


@needs_fork
def test_a_child_that_dies_stops_the_pool_and_the_build_still_publishes_the_same(store, monkeypatch):
    serial = _digest(_build(1))
    real = ffseed.build_tf

    def dies_on_d(tf, *a, **k):
        if tf == "D" and os.getpid() != PARENT:
            os._exit(9)                                   # an OOM kill, as the pool sees it
        return real(tf, *a, **k)
    PARENT = os.getpid()
    monkeypatch.setattr(ffseed, "build_tf", dies_on_d)
    out = _build(3)
    assert _digest(out) == serial
    assert "BrokenProcessPool" in (par.LAST["stopped"] or "")


@needs_fork
def test_an_error_in_a_child_pack_is_raised_where_the_serial_build_raises_it(store, monkeypatch):
    real = ffseed.build_tf

    def boom(tf, *a, **k):
        if tf == "15":
            raise ValueError("encoder bug")
        return real(tf, *a, **k)
    monkeypatch.setattr(ffseed, "build_tf", boom)
    handed = []
    with pytest.raises(ValueError, match="encoder bug"):
        _build(3, on_pack=lambda tf, data, entry: handed.append(tf), on_ext=lambda tf, data, entry: handed.append(tf))
    assert handed == ["5", "5"]                           # 5m and its ext pack were handed over, then 15m raised
    # and the W / M rule stands: an error in a W pack refuses W alone
    monkeypatch.setattr(ffseed, "build_tf", lambda tf, *a, **k: (_ for _ in ()).throw(RuntimeError("w")) if tf == "W"
                        else real(tf, *a, **k))
    m = _build(3)["manifest"]
    assert "W" not in m["tfs"] and m["refused_wm"]["W"]["reason"].startswith("error: RuntimeError")


def test_the_pool_is_used_on_the_nightly_path_only(monkeypatch):
    monkeypatch.setattr(par, "pool_size", lambda n: (5, {}))
    assert par.workers_for(14) == 1
    with par.nightly_packs():
        assert par.workers_for(14) == 5
    assert par.workers_for(14) == 1


def test_the_nightly_and_the_gated_retry_build_inside_the_nightly_context():
    import inspect
    src = inspect.getsource(ffseed.nightly) + inspect.getsource(ffseed.retry_gated)
    assert src.count("with ffseed_parallel.nightly_packs():\n        m = build_and_publish(asof=asof)") == 2


def test_the_pool_size_follows_cpu_and_memory(monkeypatch):
    for k in ("FFSEED_PARALLEL_MAX", "FFSEED_PARALLEL_CPU_RESERVE", "FFSEED_PARALLEL_MEM_RESERVE_MB",
              "FFSEED_PARALLEL_CHILD_WORK_MB", "FFSEED_PARALLEL_CHILD_COW"):
        monkeypatch.delenv(k, raising=False)
    worker = dict(cpus=32.0, limit_mb=32768.0, anon_mb=3000.0, rss_mb=3000.0, forkable=True)
    assert par.pool_size(14, **worker)[0] == 6                               # the cap
    monkeypatch.setenv("FFSEED_PARALLEL_MAX", "32")
    n, why = par.pool_size(14, **worker)
    assert (n, why["by_cpu"], why["by_mem"]) == (7, 24, 7)                   # memory: (32768-3000-6144) // 3036
    assert par.pool_size(14, **dict(worker, anon_mb=20000.0))[0] == 2        # the worker's own jobs grew
    assert par.pool_size(14, **dict(worker, limit_mb=8192.0))[0] == 1        # no room: serial
    assert par.pool_size(14, **dict(worker, cpus=9.0))[0] == 1               # the CPU reserve leaves one
    assert par.pool_size(3, **worker)[0] == 3                                # never more than the packs
    assert par.pool_size(14, **dict(worker, forkable=False))[0] == 1         # no fork: serial
    monkeypatch.setenv("FFSEED_PARALLEL_MAX", "1")
    assert par.pool_size(14, **worker)[0] == 1                               # the switch


def test_the_cgroup_readers(tmp_path):
    (tmp_path / "cpu.max").write_text("3200000 100000\n")
    (tmp_path / "memory.max").write_text(str(32 * 1024 ** 3) + "\n")
    (tmp_path / "memory.stat").write_text("file 123\nanon 3145728000\nkernel 1\n")
    assert par.cpu_quota(str(tmp_path)) == 32.0
    assert par.mem_limit_mb(str(tmp_path)) == 32768.0
    assert par.mem_anon_mb(str(tmp_path)) == 3000.0
    (tmp_path / "cpu.max").write_text("max 100000\n")
    assert par.cpu_quota(str(tmp_path)) is None
    assert par.cpu_quota(str(tmp_path / "nowhere")) is None
