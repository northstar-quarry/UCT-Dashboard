"""bars-api boot warm-up: the first member requests after a restart meet a warm cache.

⭐ WHY (2026-11-28, capacity bench on Railway). The first request after boot paid a cold start:
`bars;desc="sqlite";dur=221.3` for a D 600 read that takes ~2 ms warm. The owner's bar is "every request instant, the
first one included". So from PROCESS START, in the background, this:
  1. serves the top few hot tickers x D/5/W once through the real serve path (code paths + the memory cache), then
  2. pre-reads the HOT SET (the tickers members viewed most recently, persisted on the volume every few minutes by the
     leader, `persist_hotset`; else a fixed liquid list) through the real reads (`bars_fetch.read_newest`, the
     serve path's own row read, + `bars_sqlite.series_meta`): every ticker x D/5 FIRST (what members open first), then every ticker x the other first-paint tfs.
     The pages land in the OS page cache, which every process on the volume shares.
⛔⛔ It NEVER gates `/api/health` (review of #3105, H1): bars-api has a volume, so Railway stops the old container
before the new one is healthy, and a not-ready health answer hard-downs every deploy. The state is only REPORTED (the
health and /api/ready bodies). Bounded: install wait <= WARM_WAIT_INSTALL_S (60 s), reads <= WARM_BUDGET_S (45 s);
it yields between tickers (3 ms solo, 20 ms with BARS_API_WORKERS > 1) so members' requests always go first. Off with BARS_API_WARMUP=0.
Never raises; a failure ends the pass and logs why.
"""
from __future__ import annotations
from api.services import bars_cpu_pin as _cpu_pin  # spawned threads leave the serving CPU (census)

import json
import logging
import os
import threading
import time
from typing import Optional

_log = logging.getLogger("uvicorn.error")

WARM_ENABLED = os.environ.get("BARS_API_WARMUP", "1") != "0"
WARM_BUDGET_S = float(os.environ.get("BARS_API_WARMUP_S", "45") or 45)
WARM_WAIT_INSTALL_S = 60.0
WARM_TICKERS = int(os.environ.get("BARS_API_WARMUP_TICKERS", "300") or 300)
#: (tf, rows) a first paint asks: the chart's own window per timeframe.
WARM_TFS = (("D", 600), ("5", 1199), ("W", 600), ("15", 1199), ("60", 1199), ("1", 1199))
#: How many of the top tickers also run the full serve path (memory cache + code paths).
WARM_SERVE_TOP = 3
WARM_SERVE_MAX_S = 5.0
#: The liquid names a member opens first, when no hot set has been recorded yet on this volume.
DEFAULT_HOT = ("SPY", "QQQ", "IWM", "DIA", "AAPL", "MSFT", "NVDA", "AMZN", "META", "GOOGL", "TSLA", "AMD", "AVGO",
               "NFLX", "PLTR", "SMH", "XLK", "XLF", "COIN", "MSTR")

STATE = {"done": not WARM_ENABLED, "skipped": None if WARM_ENABLED else "disabled", "tickers": 0, "pairs": 0,
         "rows": 0, "served": 0, "seconds": None, "source": None, "writer_waits": 0, "writer_wait_s": 0.0}
_lock = threading.Lock()


#: Members' requests always first: the warm pass sleeps between tickers. With several serving processes, 20 ms (a
#: small CPU share of the box); in the single process 3 ms, because the warm thread shares the GIL with the request
#: threads (0.5 ms switch interval) and full speed would make a first paint in the first ~45 s up to ~2x slower.
WARM_YIELD_S = 0.02
WARM_YIELD_SOLO_S = 0.003


#: ⭐ THE PRE-READ YIELDS TO THE STORE'S WRITER (2026-12-01, measured on production). At 15:44Z, on the fresh pod, the
#: first live pushes held the store write lock 29-32 s (`slow push: 40220ms rows=4546 m1=14800`) while this pass read
#: 1.54M rows in 51 s; same-size pushes on the old pod at 15:39-15:43 held it 1.5-4 s, and member reads' tail repairs
#: waited up to 30.8 s behind it (`waited 30832ms for bars_fetch._local_tail_repair`). The pass and the writer share a
#: volume capped at 3,000 IOPS. So before each ticker the pass waits, in WRITER_POLL_S steps, while the write lock is
#: held (inside its budget: a writer that never lets go still ends it). `writer_waits`/`writer_wait_s` say how often.
WRITER_POLL_S = 0.05


def _writer_busy() -> bool:
    try:
        from api.services import bars_sqlite
        return bool(bars_sqlite._WRITE_LOCK.locked())
    except Exception:  # noqa: BLE001 - observation only: an unreadable lock never stops the pass
        return False


def _yield_s() -> float:
    try:
        from api.services import bars_api_roles
        return WARM_YIELD_S if (bars_api_roles.workers() or 1) > 1 else WARM_YIELD_SOLO_S
    except Exception:  # noqa: BLE001
        return WARM_YIELD_SOLO_S


def ready() -> bool:
    return bool(STATE["done"])


def _hotset_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), ".bars-hotset.json")


def persist_hotset(tickers) -> bool:
    """Write the recorded hot set to the volume (atomic), for the next boot's warm-up."""
    tickers = [str(t).upper() for t in (tickers or []) if t][:1000]
    if not tickers:
        return False
    p = _hotset_path()
    tmp = "%s.%d.tmp" % (p, os.getpid())
    try:
        with open(tmp, "w") as f:
            json.dump({"saved_at": int(time.time()), "tickers": tickers}, f)
        os.replace(tmp, p)
        return True
    except OSError:
        return False


def hot_tickers(n: int) -> tuple[list, str]:
    """(tickers, source): the volume's recorded hot set, else the fixed liquid list."""
    try:
        with open(_hotset_path()) as f:
            ts = [str(t).upper() for t in (json.load(f).get("tickers") or []) if t]
        if ts:
            seen, out = set(), []
            for t in ts + list(DEFAULT_HOT):
                if t not in seen:
                    seen.add(t)
                    out.append(t)
            return out[:n], "hotset"
    except (OSError, ValueError, AttributeError):
        pass
    return list(DEFAULT_HOT)[:n], "default"


def run(install_thread: Optional[threading.Thread] = None, clock=time.monotonic, pre_read: bool = True) -> dict:
    """The warm-up (call once, off the event loop, in the background). Marks it done when it ends, whatever happens;
    "done" is reported, never a gate.

    `pre_read=False` (a bars-api FOLLOWER, 2026-11-30): step 1 only. Step 2 fills no cache of this process: it reads
    rows into the OS page cache, which every process on the volume SHARES, so the leader's one pass warms them all.
    Run in 13 followers too, it was 13 more copies of a 906k-row read, all started in the same second at boot against
    a volume capped at 3,000 IOPS, racing the leader's own reads and the members' first requests."""
    t0 = clock()
    try:
        if not WARM_ENABLED:
            return STATE
        if install_thread is not None:
            install_thread.join(WARM_WAIT_INSTALL_S)
            if install_thread.is_alive():
                STATE["skipped"] = "store install still running after %.0f s" % WARM_WAIT_INSTALL_S
                return STATE
        from api.services import bars_sqlite
        from api.services.bars_fetch import read_newest      # THE chart read (get_bars + its gap cut): rows only counted
        tickers, source = hot_tickers(WARM_TICKERS)
        STATE["source"] = source
        deadline = clock() + WARM_BUDGET_S
        pause = _yield_s()
        # 1. the top few, through the full serve path (memory cache + code paths): what members open first
        try:
            from api.routers.bars import serve_bars
            for t in tickers[:WARM_SERVE_TOP]:
                for tf, n in WARM_TFS[:3]:
                    if clock() - t0 > WARM_SERVE_MAX_S:      # a serve that went to a vendor: the row reads come first
                        break
                    try:
                        serve_bars(t, tf, n, warm=1)
                        STATE["served"] += 1
                    except BaseException as e:  # noqa: BLE001 - incl. a follower's LeaderOnly: best effort
                        if isinstance(e, (KeyboardInterrupt, SystemExit)):
                            raise
        except ImportError:
            pass
        # 2. every hot ticker's rows: D/5 for all first (hottest first), then the other first-paint tfs
        if not pre_read:
            STATE["skipped"] = "page-cache pre-read is the leader's (shared page cache)"
            return STATE
        seen = set()
        for tfs in (WARM_TFS[:2], WARM_TFS[2:]):
            for i, t in enumerate(tickers):
                if clock() >= deadline:
                    STATE["skipped"] = "budget %.0f s reached in tfs %s after %d of %d tickers" % (
                        WARM_BUDGET_S, "/".join(tf for tf, _ in tfs), i, len(tickers))
                    return STATE
                while _writer_busy() and clock() < deadline:
                    w0 = clock()
                    time.sleep(WRITER_POLL_S)
                    STATE["writer_waits"] += 1
                    STATE["writer_wait_s"] = round(STATE["writer_wait_s"] + (clock() - w0), 2)
                for tf, n in tfs:
                    try:
                        rows = read_newest(t, tf, n)
                        bars_sqlite.series_meta(t, tf)
                        STATE["rows"] += len(rows or ())
                        STATE["pairs"] += 1
                    except Exception:  # noqa: BLE001 - a missing series is simply not warm
                        pass
                seen.add(t)
                STATE["tickers"] = len(seen)
                if pause:
                    time.sleep(pause)
        return STATE
    except Exception as e:  # noqa: BLE001
        STATE["skipped"] = "warm-up failed: %s: %s" % (type(e).__name__, e)
        return STATE
    finally:
        STATE["seconds"] = round(clock() - t0, 2)
        STATE["done"] = True
        _log.info("[bars-api] boot warm-up done in %.1f s: %d tickers (%s), %d pairs, %d rows, %d served, "
                  "%d writer waits %.1f s%s",
                  STATE["seconds"], STATE["tickers"], STATE["source"], STATE["pairs"], STATE["rows"], STATE["served"],
                  STATE["writer_waits"], STATE["writer_wait_s"],
                  (" (%s)" % STATE["skipped"]) if STATE["skipped"] else "")


def start(install_thread: Optional[threading.Thread] = None, pre_read: bool = True) -> None:
    with _lock:
        if STATE.get("_started"):
            return
        STATE["_started"] = True
    threading.Thread(target=_cpu_pin.bg(run), args=(install_thread, time.monotonic, pre_read), daemon=True,
                     name="bars-api-boot-warm").start()


def start_hotset_persist(every_s: float = 300.0) -> None:
    """The leader writes the recorded hot set (`bars_fetch.get_hot_intraday_tickers`) to the volume every few minutes
    (local file, no network), so the NEXT boot warms what members actually viewed."""
    def _loop():
        from api.services.bars_fetch import get_hot_intraday_tickers
        while True:
            time.sleep(every_s)
            try:
                persist_hotset(get_hot_intraday_tickers(WARM_TICKERS))
            except Exception as e:  # noqa: BLE001
                _log.warning("[bars-api] hot-set persist error (non-fatal): %s", e)

    threading.Thread(target=_cpu_pin.bg(_loop), daemon=True, name="bars-api-hotset-persist").start()


def _reset_for_tests(enabled: bool = True) -> None:
    STATE.clear()
    STATE.update({"done": not enabled, "skipped": None, "tickers": 0, "pairs": 0, "rows": 0, "served": 0,
                  "seconds": None, "source": None, "writer_waits": 0, "writer_wait_s": 0.0})
