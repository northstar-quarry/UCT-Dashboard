"""crypto_preload.py — the top 150 coins' charts kept warm on disk, so they open at once.

WHY (owner, 2026-12-05: "preload the TOP 150 coins"). A pair nobody has opened answers "warming"
for a few seconds while FMP is read. For the 150 biggest coins by market value
(`crypto_markets.top_pairs()`; with no CoinGecko list, the hand-kept `crypto_bars.TOP_BASES`)
this thread keeps every chart timeframe on disk, so a chart answers from the held copy at once and
the member path's own refresh tops it up within seconds.

HOW
  * ONE daemon thread (wrapped by `bars_cpu_pin.bg`, like every crypto_bars spawn), started by
    the web LEADER only, `BOOT_DELAY_S` after boot (`api/main.py` `_BOOT_QUIET_S["crypto_preload"]`:
    after the reconnect burst). Off (`CRYPTO_BARS_ENABLED` unset/0): it only sleeps.
  * The cycle walks the pairs biggest first, and for each the timeframes `D 1 5 15 30 60`. A job
    that is not due costs nothing (a file time read): daily is due when its disk copy is older than
    `DAILY_EVERY_S` (once a day), intraday when older than `INTRADAY_EVERY_S`; a series a member
    is viewing (fresh in memory) or one whose member refresh is running is skipped.
  * AT MOST ONE JOB EVERY `TICK_S` (1.2 s). 150 pairs x 5 intraday timeframes = 750 jobs, so a full
    intraday cycle takes about 15 minutes; each intraday job is ONE FMP read covering only the New
    York days since the copy held.
  * A job only writes DISK (and memory only when memory already holds that series): the in-memory
    cap (`crypto_bars.INTRADAY_MEM_MAX`) is untouched.
  * Headroom: no job starts while fewer than `HEADROOM` (half) of this process's FMP tokens are
    free (`fmp_client.tokens_available()`), so members' reads always come first.

⛔ WORST-CASE FMP USE: one job per 1.2 s = 50 jobs a minute = 3,000 an hour = 72,000 a day. An
intraday job is one call. A daily job is one call (a tail read), except a pair's first build and
its weekly whole-history re-read, which page newest first (`crypto_bars._read_back`, ~3 years a
page: at most 6 calls, usually 1-3). Sustained: <= 50 calls a minute, about 10% of web's 500/min
bucket (`FMP_RATE_LIMIT_PER_MIN`; FMP Premium publishes 750/min); the worst single minute (every
job a cold 6-page daily build, only on the very first cycle) is bounded by the headroom check.
Pairs outside the top 150 behave exactly as before: nothing here touches them.
"""
from __future__ import annotations

import logging
import threading
import time
from typing import Dict, List, Optional, Tuple

logger = logging.getLogger(__name__)

#: One job at most this often.
TICK_S = 1.2
#: When there is nothing due, or the switch is off, look again after this long.
IDLE_S = 30.0
#: A daily copy older than this is rebuilt (once a day).
DAILY_EVERY_S = 20 * 3600
#: An intraday copy older than this is topped up (the cycle itself takes ~15 minutes).
INTRADAY_EVERY_S = 10 * 60
#: A series held in memory saved within this long is being viewed: the member path owns it.
VIEWED_FRESH_S = 120
#: No job while fewer than this share of the FMP bucket is free.
HEADROOM = 0.5
#: The order of a pair's timeframes in the cycle.
TFS = ("D", "1", "5", "15", "30", "60")
#: The web leader starts the thread this long after boot (`api/main.py` reads it).
BOOT_DELAY_S = 300

_now = time.time
_sleep = time.sleep
_lock = threading.Lock()
_stop = threading.Event()
_state: Dict[str, object] = {"started": False, "cycle": 0, "position": 0, "jobs_in_cycle": 0,
                             "done": 0, "failed": 0, "busy": 0, "deferred_headroom": 0,
                             "cycle_started_at": None, "last_cycle_s": None, "last_job_at": None,
                             "last_job": None, "source": None}


def pairs() -> Tuple[List[str], str]:
    """(the pairs to keep warm, biggest first; where the list came from)."""
    from api import crypto_bars
    from api.services import crypto_markets
    try:
        crypto_markets.ensure()
        top = crypto_markets.top_pairs()
    except Exception as e:                        # noqa: BLE001 - the hand list stands in
        logger.warning("[crypto_preload] top list failed: %s", type(e).__name__)
        top = []
    if top:
        return top, "coingecko"
    out = []
    for base in crypto_bars.TOP_BASES:
        p = base + "USD"
        if crypto_bars.is_pair(p):
            out.append(p)
    return out, "hand_list"


def _due(pair: str, tf: str, now: float) -> bool:
    from api import crypto_bars
    every = DAILY_EVERY_S if tf == "D" else INTRADAY_EVERY_S
    if crypto_bars.held_fresh(pair, tf, VIEWED_FRESH_S if tf != "D" else crypto_bars.TTL_S):
        return False
    at = crypto_bars.disk_saved_at(pair, tf)
    return at is None or now - at >= every


def next_job(jobs: List[Tuple[str, str]], start: int, now: float) -> Optional[int]:
    """The index of the first due job at or after `start` (no wrap), or None."""
    for i in range(start, len(jobs)):
        if _due(jobs[i][0], jobs[i][1], now):
            return i
    return None


def _headroom_ok() -> bool:
    try:
        from api.services import fmp_client
        return fmp_client.tokens_available() >= HEADROOM * fmp_client.budget()["ceiling"]
    except Exception:                             # noqa: BLE001 - unreadable: go ahead (bounded by TICK_S)
        return True


def run_job(pair: str, tf: str) -> str:
    from api import crypto_bars
    return crypto_bars.preload_daily(pair) if tf == "D" else crypto_bars.preload_intraday(pair, tf)


def step(jobs: Optional[List[Tuple[str, str]]] = None) -> str:
    """One turn of the loop: run the next due job of the cycle (or start a new cycle). Returns what
    happened: "off", "idle" (nothing due), "headroom", or the job's own result."""
    from api import crypto_bars
    if not crypto_bars.enabled():
        return "off"
    now = _now()
    if jobs is None:
        ps, source = pairs()
        jobs = [(p, tf) for p in ps for tf in TFS]
        with _lock:
            _state["source"] = source
    with _lock:
        _state["jobs_in_cycle"] = len(jobs)
        pos = int(_state["position"])
        if _state["cycle_started_at"] is None:
            _state["cycle_started_at"] = now
    i = next_job(jobs, pos, now)
    if i is None:                                 # the end of the cycle: start the next one
        with _lock:
            started = _state["cycle_started_at"]
            _state["last_cycle_s"] = None if started is None else round(now - float(started), 1)
            _state["cycle"] = int(_state["cycle"]) + 1
            _state["position"] = 0
            _state["cycle_started_at"] = now
        i = next_job(jobs, 0, now)
        if i is None:
            return "idle"
    if not _headroom_ok():
        with _lock:
            _state["deferred_headroom"] = int(_state["deferred_headroom"]) + 1
        return "headroom"
    pair, tf = jobs[i]
    got = run_job(pair, tf)
    with _lock:
        _state["position"] = i + 1
        _state["last_job_at"] = _now()
        _state["last_job"] = f"{pair}@{tf}"
        k = got if got in ("done", "failed", "busy") else "failed"
        _state[k] = int(_state[k]) + 1
    return got


def _loop() -> None:
    while not _stop.is_set():
        try:
            got = step()
        except Exception as e:                    # noqa: BLE001 - the thread never dies of one job
            logger.warning("[crypto_preload] step raised %s", type(e).__name__)
            got = "idle"
        _stop.wait(IDLE_S if got in ("off", "idle") else TICK_S)


def start() -> bool:
    """Start the one preload thread (idempotent). True when this call started it."""
    with _lock:
        if _state["started"]:
            return False
        _state["started"] = True
    from api.services import bars_cpu_pin as _cpu_pin
    threading.Thread(target=_cpu_pin.bg(_loop), name="crypto-preload", daemon=True).start()
    logger.info("[crypto_preload] started (one job per %.1fs)", TICK_S)
    return True


def status() -> dict:
    with _lock:
        out = dict(_state)
    n = int(out["jobs_in_cycle"] or 0)
    out["progress_pct"] = round(100.0 * int(out["position"]) / n, 1) if n else None
    out["pairs"] = n // len(TFS) if n else 0
    return out


def _reset_for_tests() -> None:
    _stop.clear()
    with _lock:
        _state.update({"started": False, "cycle": 0, "position": 0, "jobs_in_cycle": 0, "done": 0,
                       "failed": 0, "busy": 0, "deferred_headroom": 0, "cycle_started_at": None,
                       "last_cycle_s": None, "last_job_at": None, "last_job": None, "source": None})
