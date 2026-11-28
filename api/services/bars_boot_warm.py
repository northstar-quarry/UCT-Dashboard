"""bars-api boot warm-up: the FIRST member request after a restart is as fast as the hundredth.

⭐ WHY (2026-11-28, capacity bench on Railway). The first request after boot paid a cold page cache:
`bars;desc="sqlite";dur=221.3` for a D 600 read that takes ~2 ms warm. The owner's bar is "every request instant, the
first one included". So before this process reports ready (`/api/health` 200, which Railway's deploy healthcheck
waits for before it switches traffic), it:
  1. waits (bounded) for the boot install check: a full R2 install can take many minutes, and the healthcheck window
     must never be spent on it, so a long install means "ready now, warm later" (`skipped`);
  2. pre-reads the HOT SET's recent rows: the tickers members viewed most recently (persisted locally every few
     minutes by the leader, `persist_hotset`), else a fixed liquid list, x the first-paint tfs, through the real
     `bars_sqlite` reads (`get_bars` + `series_meta`): their pages land in the OS page cache, which every process on
     the volume shares;
  3. runs the real serve path once per tf for the top tickers (code paths, the per-process memory cache).
Bounded: at most WARM_BUDGET_S of reading (default 45 s) after at most WARM_WAIT_INSTALL_S of waiting (60 s), so a
rollback restart is ready well inside the 600 s healthcheck window. Off with BARS_API_WARMUP=0 (ready at once).
Never raises; a failure marks the process ready and logs why.
"""
from __future__ import annotations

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
#: The liquid names a member opens first, when no hot set has been recorded yet on this volume.
DEFAULT_HOT = ("SPY", "QQQ", "IWM", "DIA", "AAPL", "MSFT", "NVDA", "AMZN", "META", "GOOGL", "TSLA", "AMD", "AVGO",
               "NFLX", "PLTR", "SMH", "XLK", "XLF", "COIN", "MSTR")

STATE = {"done": not WARM_ENABLED, "skipped": None if WARM_ENABLED else "disabled", "tickers": 0, "pairs": 0,
         "rows": 0, "served": 0, "seconds": None, "source": None}
_lock = threading.Lock()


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


def run(install_thread: Optional[threading.Thread] = None, clock=time.monotonic) -> dict:
    """The warm-up (call once, off the event loop). Marks the process ready when it ends, whatever happens."""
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
        tickers, source = hot_tickers(WARM_TICKERS)
        STATE["source"] = source
        deadline = clock() + WARM_BUDGET_S
        for i, t in enumerate(tickers):
            if clock() >= deadline:
                STATE["skipped"] = "budget %.0f s reached after %d of %d tickers" % (WARM_BUDGET_S, i, len(tickers))
                break
            for tf, n in WARM_TFS:
                try:
                    rows = bars_sqlite.get_bars(t, tf, n)
                    bars_sqlite.series_meta(t, tf)
                    STATE["rows"] += len(rows or ())
                    STATE["pairs"] += 1
                except Exception:  # noqa: BLE001 - a missing series is simply not warm
                    pass
            STATE["tickers"] = i + 1
        try:
            from api.routers.bars import serve_bars
            for t in tickers[:WARM_SERVE_TOP]:
                for tf, n in WARM_TFS[:3]:
                    if clock() >= deadline + 10:
                        break
                    try:
                        serve_bars(t, tf, n, warm=1)
                        STATE["served"] += 1
                    except BaseException:  # noqa: BLE001 - incl. a follower's LeaderOnly: warm-up is best effort
                        pass
        except Exception:  # noqa: BLE001
            pass
        return STATE
    except Exception as e:  # noqa: BLE001
        STATE["skipped"] = "warm-up failed: %s: %s" % (type(e).__name__, e)
        return STATE
    finally:
        STATE["seconds"] = round(clock() - t0, 2)
        STATE["done"] = True
        _log.info("[bars-api] boot warm-up done in %.1f s: %d tickers (%s), %d pairs, %d rows, %d served%s",
                  STATE["seconds"], STATE["tickers"], STATE["source"], STATE["pairs"], STATE["rows"], STATE["served"],
                  (" (%s)" % STATE["skipped"]) if STATE["skipped"] else "")


def start(install_thread: Optional[threading.Thread] = None) -> None:
    with _lock:
        if STATE.get("_started"):
            return
        STATE["_started"] = True
    threading.Thread(target=run, args=(install_thread,), daemon=True, name="bars-api-boot-warm").start()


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

    threading.Thread(target=_loop, daemon=True, name="bars-api-hotset-persist").start()


def _reset_for_tests(enabled: bool = True) -> None:
    STATE.clear()
    STATE.update({"done": not enabled, "skipped": None, "tickers": 0, "pairs": 0, "rows": 0, "served": 0,
                  "seconds": None, "source": None})
