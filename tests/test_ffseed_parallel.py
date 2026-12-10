"""The nightly seed build's packs built in parallel by clean child processes (2026-12-09,
api/services/ffseed_parallel.py, api/services/ffseed_pack_child.py).

THE PROOF: from one store (a real bars.db) and one warm corporate-action metadata cache, the build with a pool of
fresh children (never forked; the cache handed over as a read-only snapshot) publishes the SAME manifest and
BYTE-IDENTICAL packs (main and ext, 5m / 15m / D / W / M) as the serial build, every pack from a child and every
audit passed. A CONTROL beside it shows the fixture can tell: the same build with the metadata cache cold packs a
different daily (the split is not applied), so a child that did not load the snapshot would fail the proof.

Also pinned: a child that dies, hangs with SIGTERM ignored (killed), or fails is replaced by the serial build of its
pack, packs children finished are kept, and the result is identical; a child whose pack differs from the parent's
(an empty snapshot) is caught by the audit and its pack is built in the parent; a child resets SIGTERM / SIGINT; the
pool is used on the nightly path only; and its size follows the cgroup's CPU and memory, serial when they cannot be
read. Each child's peak RSS on this store is reported (a warning) and bounded.
All data synthetic.
"""
import hashlib
import json
import os
import signal
import time
import warnings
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

needs_posix = pytest.mark.skipif(os.name != "posix", reason="the children's signals and RSS are POSIX's")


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


def _faulty_read(sym, tf, count):
    """`store_read`, but IN A CHILD ONLY (never the parent, which rebuilds what a child did not finish) it misbehaves
    on the timeframe `FFSEED_TEST_FAULT` names: "die:D" (an OOM kill), "hang:D" (SIGTERM ignored, never returns),
    "raise:15" (an error the pack's build does not catch)."""
    fault = os.environ.get("FFSEED_TEST_FAULT", "")
    if fault and os.getpid() != int(os.environ.get("FFSEED_TEST_PARENT", "0") or 0):
        kind, _, where = fault.partition(":")
        if tf == where:
            if kind == "die":
                os._exit(9)
            if kind == "hang":
                signal.signal(signal.SIGTERM, signal.SIG_IGN)
                time.sleep(3600)
            if kind == "raise":
                raise KeyboardInterrupt("a pack bug")
            if kind == "log":
                import logging
                logging.getLogger("api.services.bars_fetch").warning(
                    "vendor read failed: GET https://api.massive.com/v2/aggs/ticker/%s?adjusted=true&apiKey=SEKRET123abc",
                    sym)
                logging.getLogger("httpx").info("HTTP Request: GET https://api.massive.com/v2/aggs?apiKey=SEKRET123abc")
    return ffseed.store_read(sym, tf, count)


def _build(workers, **over):
    kw = dict(tfs=TFS, symbols=MAIN, ext_symbols=EXT, asof=WED, now=NOW, min_symbols=1, complete=_all,
              splits=lambda a, s: None, absent=lambda a, s: sorted(set(s) | {"ZZGONE"}),
              delisted=lambda s: None, served_delisted=lambda u: [], no_provider_data=lambda s: None,
              reference=lambda: None, workers=workers)
    kw.update(over)
    return ffseed.build(**kw)


def _digest(built):
    return {k: hashlib.sha256(v).hexdigest() for k, v in sorted(built["packs"].items())}


KEYS = {"5", "15", "D", "W", "M", "ext/5", "ext/15", "ext/D"}


def test_the_store_fixture_packs_every_timeframe(store):
    """Not vacuous: every timeframe's main and (intraday, D) ext pack holds every symbol, serially."""
    b = _build(1)
    m = b["manifest"]
    assert set(m["tfs"]) == set(TFS)
    assert all(m["tfs"][tf]["symbols"] == len(MAIN) for tf in TFS), {tf: e["symbols"] for tf, e in m["tfs"].items()}
    assert set(m["ext"]) == {"5", "15", "D"} and all(e["symbols"] == len(EXT) for e in m["ext"].values())
    assert m["absent"]["symbols"] == ["ZZGONE"]          # every packed symbol left the claim
    assert par.LAST["in_parent"] and not par.LAST["in_child"]


def test_the_control_a_cold_metadata_cache_packs_a_different_daily(store):
    """The fixture CAN tell a child that did not load the parent's metadata: without it the split is not applied and
    the daily pack's bytes differ."""
    warm = _digest(_build(1))
    bars_sanitize._META_CACHE.invalidate(bars_sanitize._META_KEY.format("SPLT"))
    cold = _digest(_build(1))
    assert warm["D"] != cold["D"]
    assert warm["5"] == cold["5"]                         # intraday reads no daily metadata


@needs_posix
def test_parallel_packs_are_byte_identical_to_the_serial_build(store):
    serial = _build(1)
    parallel = _build(4)
    assert set(serial["packs"]) == KEYS
    assert _digest(parallel) == _digest(serial)
    assert json.dumps(parallel["manifest"]) == json.dumps(serial["manifest"])
    # every pack came from a child, passed its audit, and more than one child built them
    assert sorted(par.LAST["in_child"]) == sorted(KEYS) and par.LAST["in_parent"] == []
    assert par.LAST["audit"] == {} and par.LAST["failed"] == {} and par.LAST["stopped"] is None
    assert len(par.LAST["pids"]) >= 2 and os.getpid() not in par.LAST["pids"]
    # each child's real peak RSS on this store (`ffseed_parallel.CHILD_BASE_MB` is this, rounded up)
    rss = par.LAST["rss_mb"]
    warnings.warn(f"ffseed pack children peak RSS MB on the test store: max {max(rss.values()):.0f} {rss}")
    assert 0 < max(rss.values()) <= par.CHILD_BASE_MB


def _faulted(monkeypatch, fault, **env):
    monkeypatch.setenv("FFSEED_TEST_FAULT", fault)
    monkeypatch.setenv("FFSEED_TEST_PARENT", str(os.getpid()))
    for k, v in env.items():
        monkeypatch.setenv(k, v)
    return _build(3, read=_faulty_read)


@needs_posix
def test_a_child_that_dies_is_replaced_by_the_serial_build_and_finished_packs_are_kept(store, monkeypatch):
    serial = _digest(_build(1, read=_faulty_read))
    out = _faulted(monkeypatch, "die:D")
    assert _digest(out) == serial
    assert par.LAST["failed"]["D"] == "exit 9" and "D" in par.LAST["in_parent"]
    assert par.LAST["in_child"]                           # what children finished was used


@needs_posix
def test_a_hung_child_that_ignores_sigterm_is_killed_and_its_pack_built_here(store, monkeypatch):
    serial = _digest(_build(1, read=_faulty_read))
    t0 = time.monotonic()
    out = _faulted(monkeypatch, "hang:D", FFSEED_PARALLEL_TIMEOUT_FLOOR="15", FFSEED_PARALLEL_TIMEOUT_FACTOR="0",
                   FFSEED_PARALLEL_KILL_AFTER="2")
    assert _digest(out) == serial
    assert par.LAST["failed"]["D"].startswith("timeout") and "D" in par.LAST["in_parent"]
    assert time.monotonic() - t0 < 120
    assert _live_children() == []                         # the hung child was killed (it ignored SIGTERM)


def _live_children():
    """This process's children that are not zombies (/proc)."""
    me, out = os.getpid(), []
    for d in os.listdir("/proc"):
        if d.isdigit():
            try:
                with open(f"/proc/{d}/stat") as fh:
                    st = fh.read().rsplit(")", 1)[1].split()
            except OSError:
                continue
            if int(st[1]) == me and st[0] != "Z":
                out.append(int(d))
    return out


@needs_posix
def test_a_child_that_fails_is_replaced_by_the_serial_build(store, monkeypatch):
    serial = _digest(_build(1, read=_faulty_read))
    out = _faulted(monkeypatch, "raise:15")
    assert _digest(out) == serial
    # the first 15m child to fail (ext/15 starts first: the longest pack) halts the pool; 15m is built here
    assert "exit 1" in par.LAST["failed"].values() and "15" in par.LAST["in_parent"]


@needs_posix
def test_the_audit_catches_a_child_whose_pack_is_not_the_parents(store, monkeypatch):
    """A snapshot that misses state (here: empty) makes a child pack the daily without the split; the parent's audit
    sees it, discards the child's pack and builds it itself: the build is still the serial one."""
    serial = _digest(_build(1))

    def empty(path, items):
        import pickle
        with open(path, "wb") as fh:
            pickle.dump([], fh)
        return 0
    monkeypatch.setattr(par, "_write_meta_snapshot", empty)
    out = _build(4)
    assert _digest(out) == serial
    assert "D" in par.LAST["audit"] and "SPLT" in par.LAST["audit"]["D"] and "D" in par.LAST["in_parent"]


@needs_posix
def test_a_child_resets_sigterm_and_sigint(monkeypatch):
    from api.services import ffseed_pack_child
    monkeypatch.setenv("FFSEED_PARALLEL_NICE", "0")
    monkeypatch.setenv("FFSEED_PARALLEL_OOM_SCORE_ADJ", str(open("/proc/self/oom_score_adj").read().strip()))
    saved = {s: signal.getsignal(s) for s in (signal.SIGTERM, signal.SIGINT)}
    try:
        signal.signal(signal.SIGTERM, signal.SIG_IGN)       # as uvicorn's handler would be, were it inherited
        signal.signal(signal.SIGINT, signal.SIG_IGN)
        ffseed_pack_child._calm()
        assert signal.getsignal(signal.SIGTERM) == signal.SIG_DFL
        assert signal.getsignal(signal.SIGINT) == signal.SIG_DFL
    finally:
        for s, h in saved.items():
            signal.signal(s, h)


def test_a_build_with_a_closure_it_cannot_send_is_serial(store):
    serial = _digest(_build(1))
    out = _build(3, complete=lambda s, tf: True)
    assert _digest(out) == serial
    assert par.LAST["stopped"].startswith("unpicklable") and not par.LAST["in_child"]


def test_the_pool_is_used_on_the_nightly_path_only(monkeypatch):
    monkeypatch.setattr(par, "pool_size", lambda n: (5, {}))
    assert par.workers_for(14) == 1
    with par.nightly_packs():
        assert par.workers_for(14) == 5
    assert par.workers_for(14) == 1


def test_the_nightly_and_the_gated_retry_build_inside_the_nightly_context():
    import inspect
    src = inspect.getsource(ffseed._nightly) + inspect.getsource(ffseed.retry_gated)   # `nightly` wraps `_nightly`
    assert src.count("with ffseed_parallel.nightly_packs():\n        m = build_and_publish(asof=asof)") == 2


def test_the_pool_size_follows_cpu_and_memory(monkeypatch):
    for k in ("FFSEED_PARALLEL_MAX", "FFSEED_PARALLEL_CPU_RESERVE", "FFSEED_PARALLEL_MEM_RESERVE_MB",
              "FFSEED_PARALLEL_CHILD_WORK_MB"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("FFSEED_PARALLEL_CHILD_BASE_MB", "464")              # + 1536 = 2000 MB a child
    worker = dict(cpus=32.0, limit_mb=32768.0, anon_mb=3000.0)
    assert par.pool_size(14, **worker)[0] == 6                               # the cap
    monkeypatch.setenv("FFSEED_PARALLEL_MAX", "32")
    n, why = par.pool_size(14, **worker)
    assert (n, why["by_cpu"], why["by_mem"]) == (11, 24, 11)                 # (32768 - 3000 - 6144) // 2000
    assert par.pool_size(14, **dict(worker, anon_mb=20000.0))[0] == 3        # the worker's own jobs grew
    assert par.pool_size(14, **dict(worker, limit_mb=8192.0))[0] == 1        # no room: serial
    assert par.pool_size(14, **dict(worker, cpus=9.0))[0] == 1               # the CPU reserve leaves one
    assert par.pool_size(3, **worker)[0] == 3                                # never more than the packs
    monkeypatch.setenv("FFSEED_PARALLEL_MAX", "1")
    assert par.pool_size(14, **worker)[0] == 1                               # the switch


def test_without_readable_cgroup_numbers_it_is_serial(tmp_path, monkeypatch):
    monkeypatch.delenv("FFSEED_PARALLEL_MAX", raising=False)
    n, why = par.pool_size(14, root=str(tmp_path))                           # no cgroup files at all
    assert n == 1 and "serial" in why
    (tmp_path / "cpu.max").write_text("max 100000\n")
    (tmp_path / "memory.max").write_text("max\n")                           # unlimited: never the host's total
    (tmp_path / "memory.stat").write_text("anon 3145728000\n")
    assert par.pool_size(14, root=str(tmp_path))[0] == 1
    (tmp_path / "memory.max").write_text(str(32 * 1024 ** 3) + "\n")
    n, why = par.pool_size(14, root=str(tmp_path))
    assert n == 1 and why["cpus"] is None                                    # cpu.max "max": serial, not the cores
    (tmp_path / "cpu.max").write_text("3200000 100000\n")
    assert par.pool_size(14, root=str(tmp_path))[0] == 6


def test_the_cgroup_readers(tmp_path):
    (tmp_path / "cpu.max").write_text("3200000 100000\n")
    (tmp_path / "memory.max").write_text(str(32 * 1024 ** 3) + "\n")
    (tmp_path / "memory.stat").write_text("file 123\nanon 3145728000\nkernel 1\n")
    assert par.cpu_quota(str(tmp_path)) == (True, 32.0)
    assert par.mem_limit_mb(str(tmp_path)) == 32768.0
    assert par.mem_anon_mb(str(tmp_path)) == 3000.0
    (tmp_path / "cpu.max").write_text("max 100000\n")
    assert par.cpu_quota(str(tmp_path)) == (True, None)
    assert par.cpu_quota(str(tmp_path / "nowhere")) == (False, None)
    assert par.mem_limit_mb(str(tmp_path / "nowhere")) is None


def test_the_pack_time_limits_come_from_the_logged_seconds(monkeypatch):
    for k in ("FFSEED_PARALLEL_TIMEOUT_FLOOR", "FFSEED_PARALLEL_TIMEOUT_FACTOR"):
        monkeypatch.delenv(k, raising=False)
    assert par.timeout_for("ext/15") == 3 * 1780 and par.timeout_for("M") == 1020
    assert par.timeout_for("30") == 3 * 616
    monkeypatch.setenv("FFSEED_PARALLEL_TIMEOUT_FACTOR", "0.1")
    assert par.timeout_for("D") == 900.0                                     # the floor


@needs_posix
def test_a_child_redacts_vendor_keys_and_quiets_httpx(store, monkeypatch, capfd):
    """(review of #4379, SECURITY) A REAL child inherits the worker's environment and its logs are the worker's: a
    vendor URL it logs carries no key, and httpx's per-request INFO line is not printed at all."""
    serial = _digest(_build(1, read=_faulty_read))
    out = _faulted(monkeypatch, "log:5")
    assert _digest(out) == serial and "5" in par.LAST["in_child"]
    got = capfd.readouterr()
    text = got.out + got.err
    assert "vendor read failed: GET https://api.massive.com/v2/aggs/ticker/" in text      # the child DID log it
    assert "SEKRET123abc" not in text
    assert "apiKey=REDACTED" in text
    assert "HTTP Request: GET" not in text


def test_the_audit_sample_always_holds_every_split_named_symbol_and_moves_with_the_build():
    syms = [f"S{i:03d}" for i in range(400)] + ["SPLT", "ZZW"]
    must = frozenset({"SPLT", "ZZW", "NOTINPACK"})
    a = par.audit_sample(syms, 12, "20261209T0211Z/D", must)
    assert a[:2] == ["SPLT", "ZZW"] and len(a) == 14 and len(set(a)) == 14
    assert par.audit_sample(syms, 12, "20261209T0211Z/D", must) == a                     # one build: one sample
    b = par.audit_sample(syms, 12, "20261210T0211Z/D", must)                             # the next build: another
    assert b[:2] == ["SPLT", "ZZW"] and set(a[2:]) != set(b[2:])
    assert par.audit_sample(syms, 0, "x", must) == ["SPLT", "ZZW"]                       # n=0: still every named one
    assert sorted(par.audit_sample(["A", "B"], 12, "x")) == ["A", "B"]


@needs_posix
def test_the_audit_always_rebuilds_the_split_named_symbols(store, monkeypatch):
    """With no random draw at all (FFSEED_PARALLEL_AUDIT=0) the audit still rebuilds SPLT, which the build's split list
    names, and so catches children that packed it without the metadata (an empty snapshot)."""
    def named(a, s):
        return {"session": "2026-11-19", "symbols": {"SPLT": 4.0}}
    serial = _digest(_build(1, splits=named))

    def empty(path, items):
        import pickle
        with open(path, "wb") as fh:
            pickle.dump([], fh)
        return 0
    monkeypatch.setattr(par, "_write_meta_snapshot", empty)
    monkeypatch.setenv("FFSEED_PARALLEL_AUDIT", "0")
    out = _build(4, splits=named)
    assert _digest(out) == serial
    assert "D" in par.LAST["audit"] and "SPLT" in par.LAST["audit"]["D"]


@needs_posix
def test_the_parallel_path_logs_each_childs_read_encode_and_finish(store, caplog):
    """(#4377 x #4379) A child's `build_tf` step seconds come back with its pack: the parent's line for every pack
    (main and ext) carries them, and the child's own line too."""
    import logging
    import re
    with caplog.at_level(logging.INFO, logger="api.services.ffseed"):
        _build(4)
    assert sorted(par.LAST["in_child"]) == sorted(KEYS)
    msgs = [r.getMessage() for r in caplog.records]
    step = r"\{'read': [0-9.]+, 'encode': [0-9.]+, 'finish': [0-9.]+\}"
    for tf in ("5", "15", "D"):
        assert any(re.search(rf"\[ffseed\] tf={tf} \d+ symbols .* in [0-9.]+s {step}", m) for m in msgs), tf
        assert any(re.search(rf"\[ffseed\] tf={tf} ext \d+ symbols .* in [0-9.]+s {step}", m) for m in msgs), tf
    for key in KEYS:
        assert any(re.search(rf"pack {re.escape(key)} built by child \d+ in [0-9.]+s {step}", m) for m in msgs), key


def _bounded(fn, secs=120):
    import threading
    box = {}
    t = threading.Thread(target=lambda: box.setdefault("out", fn()), daemon=True)
    t.start()
    t.join(secs)
    assert "out" in box, f"the build did not return within {secs}s"
    return box["out"]


@needs_posix
def test_a_scheduler_that_raises_hands_every_unfinished_pack_to_the_parent(store, monkeypatch):
    serial = _digest(_build(1))

    def broken(key):
        raise RuntimeError("scheduler bug")
    monkeypatch.setattr(par, "timeout_for", broken)
    out = _bounded(lambda: _build(4))
    assert _digest(out) == serial
    assert "the scheduler failed" in (par.LAST["stopped"] or "") and par.LAST["in_parent"]
    time.sleep(0.5)
    assert _live_children() == []                         # its children were stopped


@needs_posix
def test_a_scheduler_that_is_gone_never_hangs_the_build(store, monkeypatch):
    serial = _digest(_build(1))
    monkeypatch.setattr(par.PackPool, "_schedule", lambda self: None)   # the thread ends, answering nothing
    out = _bounded(lambda: _build(4))
    assert _digest(out) == serial
    assert set(par.LAST["failed"].values()) == {"the scheduler is gone"} and par.LAST["in_child"] == []


# --------------------------------------------------------------------------------------------
# a child reads what the parent reads, and one changed symbol never costs a pack (2026-12-09)
# --------------------------------------------------------------------------------------------

@pytest.fixture
def ledger(store, monkeypatch, tmp_path):
    """The corrections ledger on a volume and loaded in THIS process, as the worker's: BBB (no split list names it) has
    one corrected daily low, the oldest row's."""
    from api.services import bars_corrections as cor
    monkeypatch.setenv("DATA_DIR", str(tmp_path / "vol"))
    monkeypatch.delenv(cor.ENV_SERVE, raising=False)
    saved = dict(cor._state)
    ts, _o, _h, low, _c, _v = bars_sqlite.get_bars("BBB", "D", 5000)[0]
    entry = {"tf": "D", "src": "store", "d": f"{str(ts)[:4]}-{str(ts)[4:6]}-{str(ts)[6:]}", "op": "set",
             "f": {"l": [low, round(low - 0.11, 4)]}}
    cor._write_atomic(cor.local_dir() / "v3" / "BBB.json.gz", cor.encode_payload("BBB", 3, [entry]))
    cor._write_atomic(cor.local_dir() / "manifest.json", json.dumps({"version": 3, "symbols": ["BBB"]}).encode())
    plain = _digest(_build(1))
    assert cor.load_local()
    yield plain
    cor._state.update(saved)
    cor._cache.clear()


@needs_posix
def test_a_child_reads_the_corrections_ledger_the_parent_holds(ledger, monkeypatch):
    """⚰️ Production, as-of 2026-12-09: the children never loaded the ledger, so D, ext/D and W held uncorrected rows
    (AXG, SKYE) and were all discarded. FFSEED_PARALLEL_AUDIT=0: nothing is audited here, the children alone must be
    right."""
    serial = _digest(_build(1))
    assert serial["D"] != ledger["D"]                     # the ledger does change the pack: the fixture can tell
    monkeypatch.setenv("FFSEED_PARALLEL_AUDIT", "0")
    out = _build(4)
    assert _digest(out) == serial
    assert sorted(par.LAST["in_child"]) == sorted(KEYS) and par.LAST["spliced"] == {}


@needs_posix
def test_a_child_reads_the_provider_proofs_the_parent_holds(store, monkeypatch):
    """A long gap the provider proved empty is drawn across in the parent; a child without the proof cut the series
    there (bars_fetch `_contiguous_tail`)."""
    older = _sessions_through(WED, 60)[:3]
    bars_sqlite.put_bars("BBB", "15", _intraday(older, 15, 40.0), date_tf=False)
    cut = _digest(_build(1))
    bars_fetch.note_provider_span("BBB", "15", _ts(older[0], 4, 0), _ts(WED, 20, 0))
    try:
        serial = _digest(_build(1))
        assert serial["15"] != cut["15"]                  # the proof does change the pack
        monkeypatch.setenv("FFSEED_PARALLEL_AUDIT", "0")
        assert _digest(_build(4)) == serial
        assert "15" in par.LAST["in_child"]
    finally:
        bars_fetch._proven_cache.clear()


def test_the_listing_proofs_reach_a_child(store, tmp_path):
    from api.services import ffseed_pack_child
    from api.services.cache import cache
    first = bars_sqlite.get_first_ts("BBB", "D")
    cache.set(f"wmlisting_BBB_{first}", True, ttl=3600)
    cache.set("something_else", 1, ttl=3600)
    was = bars_sanitize.frozen.get()
    try:
        state = par._hand_over(str(tmp_path))
        assert list(state["proofs"]) == [f"wmlisting_BBB_{first}"]
        cache.clear()
        with bars_sanitize.suppress_meta_warm():
            assert bars_fetch._wm_listing_start("BBB") is None            # the control: nothing in this process now
            ffseed_pack_child.load_state(str(tmp_path))
            assert bars_fetch._wm_listing_start("BBB") == first
        assert bars_sanitize.frozen.get() == state
    finally:
        bars_sanitize.frozen.set(was)
        from api.services import bars_rebuild
        bars_rebuild._MTIME_CHECK_S = 2.0
        cache.clear()


def _row(sym, i):
    return bars_sqlite.get_bars(sym, "D", 5000)[i]


def _write(sym, row, **over):
    ts, o, h, l, c, v = row
    s = str(ts)
    bars_sqlite.put_bars(sym, "D", [{"t": f"{s[:4]}-{s[4:6]}-{s[6:]}", "o": o, "h": h, "l": l, "c": c, "v": v, **over}],
                         date_tf=True)


def _drop_newest(sym):
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        c.execute("DELETE FROM ohlcv WHERE ticker=? AND tf='D' AND ts=?", (sym, _row(sym, -1)[0]))
        c.commit()


def _rows_change(monkeypatch, change):
    """`change()` runs once, after EVERY child has built its pack and before the parent looks at the first one."""
    real, ran = par.PackPool._take, []

    def take(self, key):
        if not ran:
            t0 = time.monotonic()
            while set(self._done) != set(self._file) and time.monotonic() - t0 < 120:
                time.sleep(0.1)
            assert set(self._done.values()) == {"ok"}
            change()
            ran.append(1)
        return real(self, key)
    monkeypatch.setattr(par.PackPool, "_take", take)


def _same_as_serial(out):
    serial = _build(1)
    assert _digest(out) == _digest(serial)
    # the counts, the shares and the `absent` claim too, not the bytes alone
    assert json.dumps(out["manifest"]) == json.dumps(serial["manifest"])


@needs_posix
def test_one_symbol_whose_rows_changed_is_rebuilt_here_and_its_packs_are_kept(store, monkeypatch):
    """A backfill rewrites one of BBB's old daily rows after the children read it: the parent's BBB goes into the
    child's pack, which is then the pack a build started now would make."""
    _rows_change(monkeypatch, lambda: _write("BBB", _row("BBB", 5), l=1.2345))
    out = _build(4)
    last = dict(par.LAST)
    _same_as_serial(out)
    assert last["spliced"]["D"] == ["BBB"] and last["audit"] == {}
    assert sorted(last["in_child"]) == sorted(KEYS) and last["in_parent"] == []


@needs_posix
@pytest.mark.parametrize("arrives", [True, False], ids=["a-stale-symbol-arrives", "a-packed-symbol-leaves"])
def test_a_symbol_that_enters_or_leaves_a_pack_mid_build_costs_no_pack(store, monkeypatch, arrives):
    """BBB's newest daily row lands (or goes) after the children read it: D gains or loses the symbol, and so do W / M
    (they need a current daily)."""
    newest = _row("BBB", -1)
    if arrives:
        _drop_newest("BBB")
        _rows_change(monkeypatch, lambda: _write("BBB", newest))
    else:
        _rows_change(monkeypatch, lambda: _drop_newest("BBB"))
    out = _build(4)
    last = dict(par.LAST)
    _same_as_serial(out)
    assert out["manifest"]["tfs"]["D"]["symbols"] == (3 if arrives else 2)
    assert {k: v for k, v in last["spliced"].items() if k in ("D", "W", "M")} == {k: ["BBB"] for k in ("D", "W", "M")}
    assert last["audit"] == {} and last["in_parent"] == []


@needs_posix
def test_many_changed_symbols_still_discard_the_childs_pack(store, monkeypatch):
    def change():
        for s in MAIN:
            _write(s, _row(s, 5), l=1.2345)
    _rows_change(monkeypatch, change)
    out = _build(4)
    last = dict(par.LAST)
    _same_as_serial(out)
    assert "3 of the 3 audited symbols differ" in last["audit"]["D"] and "D" in last["in_parent"]
    assert "D" not in last["spliced"]


@needs_posix
@pytest.mark.parametrize("limit", ["8", "0"], ids=["spliced", "discarded"])
def test_a_ledger_published_during_the_build_is_seen_on_every_symbol(ledger, monkeypatch, limit):
    """BBB's corrections are withdrawn after the children read it. Nothing samples BBB (FFSEED_PARALLEL_AUDIT=0): what
    every symbol was read with says so."""
    from api.services import bars_corrections as cor
    monkeypatch.setenv("FFSEED_PARALLEL_AUDIT", "0")
    monkeypatch.setenv("FFSEED_PARALLEL_SPLICE_MAX", limit)
    _rows_change(monkeypatch, lambda: cor._set_manifest({"version": 4, "symbols": [], "retired": ["BBB"]}))
    out = _build(4)
    last = dict(par.LAST)
    _same_as_serial(out)
    if limit == "8":
        assert last["spliced"]["D"] == ["BBB"] and last["audit"] == {} and last["in_parent"] == []
    else:
        assert "BBB" in last["audit"]["D"] and "D" in last["in_parent"] and last["spliced"] == {}


@needs_posix
def test_a_handover_that_misses_a_ledger_is_seen_on_every_symbol(ledger, monkeypatch):
    """As on 2026-12-09 (a child without the corrections ledger), with nothing sampled: the corrected symbol is found."""
    serial = _digest(_build(1))
    monkeypatch.setattr(par, "ledgers", dict)             # the children are handed no ledger
    monkeypatch.setenv("FFSEED_PARALLEL_AUDIT", "0")
    out = _build(4)
    assert _digest(out) == serial
    assert all(par.LAST["spliced"][k] == ["BBB"] for k in ("D", "W", "M"))


@needs_posix
@pytest.mark.parametrize("sampled", [True, False])
def test_metadata_that_arrives_during_the_build_changes_no_pack(store, monkeypatch, sampled):
    """A split for BBB lands in this process's metadata while the children build. Every pack of the build is read with
    the state it began with, the ones this process builds too: neither the symbols the audit samples nor the ones it
    does not are packed two ways."""
    from api.services import bars_sanitize as san
    serial = _build(1)
    _rewrite_halves("BBB", store["split_day"])
    began = _build(1)
    if not sampled:
        monkeypatch.setenv("FFSEED_PARALLEL_AUDIT", "0")

    def arrive():
        san._META_CACHE.set(san._META_KEY.format("BBB"),
                            {"ipo": None, "splits": [(store["split_day"].isoformat(), SPLIT_RATIO)], "spinoffs": []},
                            ttl=3600)
    _rows_change(monkeypatch, arrive)
    out = _build(4)
    last = dict(par.LAST)
    assert _digest(out) == _digest(began) and json.dumps(out["manifest"]) == json.dumps(began["manifest"])
    assert last["audit"] == {} and last["spliced"] == {} and last["in_parent"] == []
    assert _digest(_build(1))["D"] != _digest(began)["D"]             # the control: it would have changed the pack
    assert _digest(serial)["D"] != _digest(began)["D"]


def _rewrite_halves(sym, day):
    """`sym`'s stored daily before `day` multiplied by SPLIT_RATIO: a split nobody declared yet."""
    rows = [r for r in bars_sqlite.get_bars(sym, "D", 5000) if r[0] < int(day.strftime("%Y%m%d"))]
    iso = [f"{str(r[0])[:4]}-{str(r[0])[4:6]}-{str(r[0])[6:]}" for r in rows]
    bars_sqlite.put_bars(sym, "D", [{"t": t, **{k: round(r[i + 1] * SPLIT_RATIO, 4) for i, k in enumerate("ohlc")},
                                     "v": r[5]} for t, r in zip(iso, rows)], date_tf=True)


@needs_posix
def test_a_discarded_pack_is_rebuilt_with_the_state_the_build_began_with(store, monkeypatch):
    """The parent's own rebuild too: D is discarded (a child that died), and metadata that arrived since is not in it."""
    from api.services import bars_sanitize as san
    _rewrite_halves("BBB", store["split_day"])
    began = _digest(_build(1))
    real = par._run_spec

    def late(spec, counts=None):
        san._META_CACHE.set(san._META_KEY.format("BBB"),
                            {"ipo": None, "splits": [(store["split_day"].isoformat(), SPLIT_RATIO)], "spinoffs": []},
                            ttl=3600)
        return real(spec, counts)
    monkeypatch.setattr(par, "_run_spec", late)
    out = _faulted(monkeypatch, "die:D")
    assert "D" in par.LAST["in_parent"]
    assert _digest(out) == began


def test_a_frozen_marker_does_not_expire_during_the_build(store, monkeypatch):
    """`series_from` reads a marker that lasts six hours: one that lapses mid-build would make every copy packed before
    and after it differ."""
    from api.services import histfull_marker as hfm
    monkeypatch.delenv("BARS_HISTFULL_PERSIST", raising=False)
    t0 = time.time()
    hfm.record("BBB", "15", 5000, now=t0)
    lapsed = t0 + hfm.TTL_S + 60
    monkeypatch.setattr(hfm.time, "time", lambda: lapsed)
    assert bars_fetch.series_from("BBB", "15", 1000) is None
    token = bars_sanitize.frozen.set({"meta": {}, "proofs": {}, "at": t0 + 5})
    try:
        assert bars_fetch.series_from("BBB", "15", 1000) == bars_sqlite.get_first_ts("BBB", "15")
        assert bars_fetch.series_from("BBB", "15", 6000) is None      # never deeper than the fetch was
    finally:
        bars_sanitize.frozen.reset(token)


def test_too_many_differences():
    named = [f"N{i}" for i in range(120)]
    drawn = [f"S{i}" for i in range(12)]
    must = frozenset(named)

    def verdict(*bad):
        return par.too_many({s: "x" for s in bad}, named + drawn, must)
    assert not verdict("N1") and not verdict("S1", "S2") and not verdict(*named[:8])
    assert verdict("S1", "S2", "S3")                      # a quarter of the drawn ones: the pack is full of it
    assert verdict(*named[:9])                            # more than FFSEED_PARALLEL_SPLICE_MAX
    assert not par.too_many({"A": "x"}, ["A", "B"], frozenset()) and par.too_many({"A": "x", "B": "x"}, ["A", "B"],
                                                                                  frozenset())


def test_the_splice_switch_off_discards_on_any_difference(monkeypatch):
    monkeypatch.setenv("FFSEED_PARALLEL_SPLICE_MAX", "0")
    assert par.too_many({"A": "x"}, [f"S{i}" for i in range(50)] + ["A"], frozenset())


# ---- the splice itself

def _packed(tf, series, partial=(), rth_whole=(), series_from=()):
    from api.services import ffseed_format as fmt
    pb = fmt.PackBuilder(tf, asof=WED.isoformat(), build="B", depth=100, whole=tf == "D")
    for sym, px in series.items():
        t = WED.isoformat() if tf == "D" else _ts(WED, 10, 0)
        pb.add_served(sym, [{"t": t, "o": px, "h": px, "l": px, "c": px, "v": 5}])
    for s in partial:
        pb.mark_partial(s)
    for s in rth_whole:
        pb.mark_rth_whole(s)
    for s in series_from:
        pb.mark_series_from(s, 1000 + ord(s))
    return pb.finish()


@pytest.mark.parametrize("tf,mark", [("D", "partial"), ("15", "rth_whole"), ("15", "series_from")])
def test_a_splice_is_the_pack_one_builder_writes(tf, mark):
    from api.services import ffseed_format as fmt
    theirs = _packed(tf, {"A": 1.5, "B": 2.5, "C": 3.5, "E": 5.0}, **{mark: ["A", "B", "E"]})
    mine = _packed(tf, {"B": 2.123456, "C": 3.25, "D": 9.0}, **{mark: ["C", "D"]})
    assert par.differing(theirs, mine, ["B", "C", "D", "E", "Z"]).keys() == {"B", "C", "D", "E"}
    want = _packed(tf, {"A": 1.5, "B": 2.123456, "C": 3.25, "D": 9.0}, **{mark: ["A", "C", "D"]})
    assert fmt.splice(theirs, mine, ["B", "C", "D", "E"]) == want
    assert fmt.splice(theirs, mine, []) == theirs
    # nothing left to name: an intraday pack then carries no rth_whole key, a whole daily keeps its empty partial list
    assert fmt.splice(_packed(tf, {"A": 1.0}, **{mark: ["A"]}), _packed(tf, {"A": 1.0}), ["A"]) == _packed(tf, {"A": 1.0})


def test_differing_sees_the_marks_and_a_splice_refuses_another_timeframe():
    from api.services import ffseed_format as fmt
    a, b = _packed("15", {"A": 1.0}, rth_whole=["A"]), _packed("15", {"A": 1.0})
    assert par.differing(a, b, ["A"]) == {"A": "rth_whole differs"} and par.differing(a, a, ["A"]) == {}
    c = _packed("15", {"A": 1.0}, series_from=["A"])
    assert par.differing(b, c, ["A"]) == {"A": "series_from differs"} and par.differing(c, c, ["A"]) == {}
    d = fmt.PackBuilder("15", asof=WED.isoformat(), build="B", depth=100)
    d.add_served("A", fmt.read_served(c, "A"))
    d.mark_series_from("A", 5)
    assert par.differing(c, d.finish(), ["A"]) == {"A": "series_from differs"}      # another time, not only its absence
    with pytest.raises(fmt.SeedError):
        fmt.splice(a, _packed("5", {"A": 1.0}), ["A"])
