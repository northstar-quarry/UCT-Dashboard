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


# ── THE INTRADAY PAGE WARM (2026-12-14) ─────────────────────────────────────────────────────────────────────────────
# ⚰️ WHY. bars-api production 2026-12-14, pre-market (08:1x-08:2x ET, ~1.5 h after an 06:37 ET deploy): 188 member reads
# answered from the store (`sqlite`) took 0.6-3.1 s in `get_bars` alone, the 15m reads members' charts make (bars=4560,
# 2408, 15480, 30000; an extended 60m chart reads its 15m) the most. The boot warm reads 1199 rows a tf, inside 45 s,
# right after the deploy; by the pre-market those pages were long cold. So the 5m and 15m series of the hot set (the
# tickers members viewed, `hot_tickers`) are read at the depths charts ask (PAGE_WARM_TFS) once after the boot warm and
# again at PAGE_WARM_AT_ET (08:00 ET) on every trading day: the pages are in the OS page cache, which every process on
# the volume shares, before members open charts. Bounded (PAGE_WARM_BUDGET_S) and paced: it yields between tickers and
# waits while the store writer holds its lock, exactly as the boot pre-read. Off with BARS_API_PAGE_WARM=0.
PAGE_WARM_ENABLED = os.environ.get("BARS_API_PAGE_WARM", "1") != "0"
PAGE_WARM_TFS = (("15", 4560), ("5", 1199))
PAGE_WARM_BUDGET_S = float(os.environ.get("BARS_API_PAGE_WARM_S", "120") or 120)
PAGE_WARM_AT_ET = (8, 0)
#: The page warm yields this long between tickers (it is never the first-paint race the boot warm runs).
PAGE_WARM_YIELD_S = 0.02
PAGE_STATE = {"runs": 0, "last": None}


def page_warm(reason: str, clock=time.monotonic, sleep=time.sleep) -> dict:
    """One paced, bounded read of the hot set's 5m/15m pages (see the block above). Never raises."""
    out = {"reason": reason, "tickers": 0, "pairs": 0, "rows": 0, "writer_waits": 0, "stopped": None, "seconds": None}
    t0 = clock()
    try:
        from api.services.bars_fetch import read_newest
        tickers, out["source"] = hot_tickers(WARM_TICKERS)
        deadline = t0 + PAGE_WARM_BUDGET_S
        for i, t in enumerate(tickers):
            if clock() >= deadline:
                out["stopped"] = "budget %.0f s after %d of %d tickers" % (PAGE_WARM_BUDGET_S, i, len(tickers))
                break
            while _writer_busy() and clock() < deadline:
                sleep(WRITER_POLL_S)
                out["writer_waits"] += 1
            for tf, n in PAGE_WARM_TFS:
                try:
                    out["rows"] += len(read_newest(t, tf, n) or ())
                    out["pairs"] += 1
                except Exception:  # noqa: BLE001 - a missing series is simply not warm
                    pass
            out["tickers"] += 1
            sleep(PAGE_WARM_YIELD_S)
    except Exception as e:  # noqa: BLE001
        out["stopped"] = "failed: %s: %s" % (type(e).__name__, e)
    out["seconds"] = round(clock() - t0, 2)
    PAGE_STATE["runs"] += 1
    PAGE_STATE["last"] = out
    _log.info("[bars-api] page warm (%s) done in %.1f s: %d tickers, %d pairs, %d rows, %d writer waits%s",
              reason, out["seconds"], out["tickers"], out["pairs"], out["rows"], out["writer_waits"],
              (" (%s)" % out["stopped"]) if out["stopped"] else "")
    return out


def seconds_until_page_warm(now=None) -> float:
    """Seconds from `now` (aware; default: now) to the next PAGE_WARM_AT_ET on a trading day."""
    from datetime import datetime, timedelta
    from zoneinfo import ZoneInfo
    et_zone = ZoneInfo("America/New_York")
    now = (now or datetime.now(et_zone)).astimezone(et_zone)
    hh, mm = PAGE_WARM_AT_ET
    day = now.date()
    for _ in range(15):
        at = datetime(day.year, day.month, day.day, hh, mm, tzinfo=et_zone)
        if at > now and _is_trading_day(day):
            return (at - now).total_seconds()
        day = day + timedelta(days=1)
    return 86400.0


def _is_trading_day(day) -> bool:
    try:
        from api.services import session_calendar
        return bool(session_calendar.is_trading_day(day))
    except Exception:  # noqa: BLE001 - a calendar failure: weekdays
        return day.weekday() < 5


def start_page_warm_loop(boot_wait_s: float = WARM_WAIT_INSTALL_S + WARM_BUDGET_S + 30.0) -> bool:
    """The page warm's thread: once after the boot warm has ended (or `boot_wait_s` passed), then at 08:00 ET on every
    trading day. Returns False when it is off: BARS_API_PAGE_WARM=0, or the boot warm itself off (BARS_API_WARMUP=0, as the
    suite runs: a real read thread there reads whatever store a later test opens; see tests/conftest.py)."""
    if not (PAGE_WARM_ENABLED and WARM_ENABLED):
        return False

    def _loop():
        t0 = time.monotonic()
        while not ready() and time.monotonic() - t0 < boot_wait_s:
            time.sleep(1.0)
        page_warm("boot")
        while True:
            time.sleep(seconds_until_page_warm())
            page_warm("08:00 ET")

    threading.Thread(target=_cpu_pin.bg(_loop), daemon=True, name="bars-api-page-warm").start()
    return True


def _reset_for_tests(enabled: bool = True) -> None:
    STATE.clear()
    STATE.update({"done": not enabled, "skipped": None, "tickers": 0, "pairs": 0, "rows": 0, "served": 0,
                  "seconds": None, "source": None, "writer_waits": 0, "writer_wait_s": 0.0})
