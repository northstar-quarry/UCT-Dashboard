"""A member's read outside the session re-reads that ticker's newest bars from the vendor, in the background (2026-12-10).

Large trades at the official closing price are reported after their minute ended. The vendor's bars hold them; ours are
the stream's, taken as each minute ended. So after the close the first paint drew ours (META's 16:00 hour on 12-10:
119,202 shares) and the chart's stream, which starts from the vendor's minutes, redrew the newest bar 0.2 s later
(286,780). The timed re-heal (`bars_live_store`, REHEAL_SLOTS) leaves the newest 15 minutes alone. Here a chart's or a
prefetch's read of a ticker, before the open or after the close, asks for its bars since the session part began. No read
waits for it; the next one, from anyone, finds the bars right.

  * ONE ASK PER TICKER EVERY `EVERY_S`, WHICHEVER PROCESS WAS READ: a follower hands the ask to the leader
    (`bars_api_roles.send_kick`), whose one list of asks decides. A ticker queued or being read is not queued again.
  * A RUSH IS CAPPED: `QUEUE_MAX` tickers waiting (past it an ask is dropped, and the ticker's next read asks again),
    and every vendor read takes the settle's token (`_settle_take`), so this and a timed pass together never spend more
    than the settle's share of the vendor budget. Refused for the rate limit (429): nothing is asked for `PAUSE_S`.
  * THE LIVE FEED'S NEWEST BAR IS NEVER OVERWRITTEN BY AN OLDER READ (`_reheal_one(newest=True)`): only buckets that
    ended `NEWEST_SETTLED_S` before the read began; the stored row re-read under the lock a push writes under, and left
    if it moved; never a bar with less volume than ours.
  * Never in the session, nor while the settle or a reseal runs.

Off: BARS_LIVE_HEAL_ON_READ=0. Counters: `bars_live_store.status()["heal_on_read"]`.
"""
from __future__ import annotations

import logging
import os
import queue
import threading
import time
from datetime import datetime
from typing import Optional

from api.services import bars_api_roles as _roles
from api.services import bars_live_store as _bls

_log = logging.getLogger(__name__)

ENABLED = os.environ.get("BARS_LIVE_HEAL_ON_READ", "1") == "1"
EVERY_S = 300.0
#: A follower asks the leader again after this long (the leader may have dropped the ask; its own EVERY_S decides).
FOLLOWER_EVERY_S = 60.0
QUEUE_MAX = 300
WORKERS = 2
PAUSE_S = 300.0
#: After the close, the first read starts this long after it; the last, this long after the extended close.
AFTER_CLOSE_MIN = 10
_TFS = ("1", "5", "15", "30", "60")

_lock = threading.Lock()
_asked: dict = {}                       # sym -> monotonic time of its last ask
_busy: set = set()                      # queued, or being read
_q: "queue.Queue" = queue.Queue(maxsize=QUEUE_MAX)
_threads: list = []
_state = {"paused_until": 0.0}
_part_memo: tuple = (None, None)
_counts = {"asked": 0, "dropped": 0, "read": 0, "rows_replaced": 0, "failed": 0, "refused": 0, "skipped": 0}


def session_part(now_s: float) -> Optional[tuple[int, int]]:
    """(start, end) of the part of the extended session `now_s` is in or has just ended, as far as this is concerned:
    04:00 to 09:25 ET, or the close (+ AFTER_CLOSE_MIN) to the extended close (+ the same). None otherwise."""
    from api.services import bars_fetch, rth_write_budget
    d = datetime.fromtimestamp(now_s, _bls._ET)
    if not bars_fetch._is_trading_day_ymd(d) or rth_write_budget.in_session(d):
        return None
    ext_open, ext_close = bars_fetch._session_window(d, "eth")
    rth_open, rth_close = bars_fetch._session_window(d, "rth")
    if ext_open <= now_s < rth_open:
        return ext_open, rth_open
    if rth_close + AFTER_CLOSE_MIN * 60 <= now_s < ext_close + AFTER_CLOSE_MIN * 60:
        return rth_close, ext_close
    return None


def _part_now() -> Optional[tuple[int, int]]:
    """`session_part` of now, worked out once a minute (every chart read asks)."""
    global _part_memo
    now = _bls._now_wall()
    minute = int(now) // 60
    if _part_memo[0] != minute:
        _part_memo = (minute, session_part(now))
    return _part_memo[1]


def note_read(sym: str, tf: str) -> None:
    """A chart or a prefetch read `sym`. Never raises, never waits."""
    try:
        if not ENABLED or tf not in _TFS or not _bls.enabled() or _part_now() is None:
            return
        sym = sym.upper()
        if _roles.is_follower():
            if any(_bls.live_tfs(sym)) and _due(sym, FOLLOWER_EVERY_S):
                _roles.send_kick("fresh", sym)
            return
        ask(sym)
    except Exception as e:  # noqa: BLE001 - never a read's error
        _log.debug("[bars-fresh] %s: %s", sym, e)


def _due(sym: str, every_s: float) -> bool:
    """Is `sym` due an ask (and, when it is, it has been asked now)?"""
    now = time.monotonic()
    with _lock:
        if sym in _busy or _asked.get(sym, -1e9) > now - every_s:
            return False
        if len(_asked) > 20000:
            _asked.clear()
        _asked[sym] = now
        return True


def ask(sym: str) -> bool:
    """The LEADER's side: queue `sym` unless it was asked within EVERY_S, is queued or is being read. True = queued."""
    sym = str(sym or "").upper()
    if not ENABLED or time.monotonic() < _state["paused_until"] or not any(_bls.live_tfs(sym)):
        return False
    if not _due(sym, EVERY_S):
        return False
    with _lock:
        _busy.add(sym)
    try:
        _q.put_nowait(sym)
    except queue.Full:
        with _lock:
            _busy.discard(sym)
            _asked.pop(sym, None)                # its next read asks again
            _counts["dropped"] += 1
        return False
    with _lock:
        _counts["asked"] += 1
    _start()
    return True


def _start() -> None:
    with _lock:
        if _threads or not THREADS:
            return
        _threads.extend(threading.Thread(target=_bls._cpu_pin.bg(_loop), daemon=True, name=f"bars-fresh-{i}")
                        for i in range(WORKERS))
        for t in _threads:
            t.start()


#: (tests) False: no worker thread; `drain()` runs the queue on the caller's thread.
THREADS = True


def _loop() -> None:
    while True:
        _run(_q.get())


def drain() -> None:
    while True:
        try:
            sym = _q.get_nowait()
        except queue.Empty:
            return
        _run(sym)


def _run(sym: str) -> None:
    try:
        key, rows = _read(sym)
    except Exception as e:  # noqa: BLE001 - one ticker's failure never stops the queue
        from api.services.log_redaction import redact
        key, rows = "failed", 0
        if getattr(getattr(e, "response", None), "status_code", None) == 429:
            key, _state["paused_until"] = "refused", time.monotonic() + PAUSE_S
        _log.warning("[bars-fresh] %s: %s", sym, redact(str(e)))
    with _lock:
        _busy.discard(sym)
        _counts[key] += 1
        _counts["rows_replaced"] += rows


def _read(sym: str) -> tuple:
    part = session_part(_bls._now_wall())
    one, five = _bls.live_tfs(sym)
    if part is None or time.monotonic() < _state["paused_until"] or _bls._reheal_busy() or not (one or five):
        return "skipped", 0
    out = _bls._reheal_one(sym, "1" if one else "5", *part, local5=one and five, newest=True)
    return "read", out["replaced"]


def status() -> dict:
    with _lock:
        return dict(_counts, enabled=ENABLED, waiting=_q.qsize(),
                    paused_s=max(0, round(_state["paused_until"] - time.monotonic())))


def _reset_for_tests() -> None:
    global _part_memo
    while not _q.empty():
        _q.get_nowait()
    with _lock:
        _asked.clear()
        _busy.clear()
        _part_memo = (None, None)
        _state["paused_until"] = 0.0
        for k in _counts:
            _counts[k] = 0
