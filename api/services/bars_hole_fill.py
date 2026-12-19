"""Filling (or proving) the gap a newest-N chart read is cut at (2026-12-19). Kill switch: BARS_HOLE_FILL (0 / dry / 1).

WHY. An intraday newest-N read is cut at the newest gap of over 7 days that nothing proves (`bars_fetch.read_newest` ->
`_contiguous_tail`, NO SPLICE ACROSS AN UNPROVEN GAP), so a member sees only the rows after it: a SHORT chart. The cut
is right (drawing across a gap the store cannot vouch for would hide missing bars), but nothing ever acted on it. Only a
`to=` scroll-back (`_fill_to_window`) reads the vendor for such a window, so a thin name stayed short until someone
scrolled. Measured on production 2026-12-19 (69 thin series, bench GETs + Massive's own answer for the window before each
REST answer's first row): 59 of the 69 were short on at least one session. Of the 138 answers (two sessions each) 90
(50 series) stopped at a REAL vendor gap (Massive holds no bar there for > 7 days: a proof alone makes them whole) and 22
(14 series) stopped where the vendor HAS a bar within 7 days before (bars-api's store lacks it: a fill makes them whole).
OTGAW 60m went 7 -> 349 rows after one `to=` read. ⛔ The worker's pack may hold MORE rows than the vendor of record
(LLDR 60m: rows on every October session, Massive bars on 7 of them): a fill never brings those; it brings Massive's.

WHAT. When `read_newest` cuts, it calls `note_cut` (cheap, never raises, never waits). On bars-api only (BARS_API_ENABLED=1,
never in a seed build, the worker or the web pod):
  * a FOLLOWER hands the ask to the leader (`bars_api_roles.send_kick("holefill", ...)`), deduped per process;
  * the LEADER queues ONE job per (ticker, tf): deduped while queued, then a per-series COOLDOWN, a bounded queue, and a
    GLOBAL budget of provider reads per minute. One daemon thread runs the jobs, never a request thread: the member's
    answer is the cut one now and the whole one on a later ask.
A job reads Massive for the ET days that span the gap (`bars_fetch._fetch_intraday_range`, the vendor of record only;
never a fallback vendor's rows), writes what it answered through the store's normal path (`_put_bars_bounded`), then
PROVES the days it asked (`note_provider_span`, persisted by `proven_span_store`), so the read is no longer cut there
whether the vendor had bars (now stored) or not (proven empty). The proof needs a COMPLETE answer: rows, or an
affirmatively clean empty one (`facts["clean_empty"]`); a fault or an unclear empty proves nothing. Then the next older
cut of the same read, up to MAX_ROUNDS gaps a job. A gap wider than MAX_WINDOW_DAYS is read for its newest
MAX_WINDOW_DAYS only (its proof cannot reach the older row, so the read stays cut there; never spliced).

`dry` (the default): the job reads the vendor and LOGS what it would write and prove (`[hole-fill] dry ...`, with the
vendor's rows and how many the store lacks), and writes NOTHING (no row, no proof, no cache bust).

Rails: tests/test_bars_hole_fill.py.
"""
from __future__ import annotations

import collections
import logging
import os
import threading
import time
from datetime import datetime

from api.services import bars_cpu_pin as _cpu_pin

_log = logging.getLogger(__name__)

#: Per (ticker, tf): no second job inside this many seconds after one was queued.
COOLDOWN_S = float(os.environ.get("BARS_HOLE_FILL_COOLDOWN_S", str(6 * 3600)) or 6 * 3600)
#: Vendor reads (one per gap) the leader may make in any 60 s.
BUDGET_PER_MIN = max(1, int(os.environ.get("BARS_HOLE_FILL_PER_MIN", "20") or 20))
#: Jobs waiting at most; a cut seen while the queue is full is dropped (asked again on a later read).
MAX_QUEUE = max(1, int(os.environ.get("BARS_HOLE_FILL_MAX_QUEUE", "2000") or 2000))
#: Gaps one job fills (each one vendor read, each under the budget).
MAX_ROUNDS = max(1, int(os.environ.get("BARS_HOLE_FILL_MAX_ROUNDS", "4") or 4))
#: The widest window one read asks for (as a `to=` fill round: `bars_fetch._TO_FILL_ROUND_MAX_DAYS`).
MAX_WINDOW_DAYS = 400
#: A follower asks the leader about one series at most once per this many seconds.
FOLLOWER_DEDUP_S = 60.0

_lock = threading.Lock()
_queue: collections.deque = collections.deque()
_pending: set = set()
_cooldown: dict = {}
_spent: collections.deque = collections.deque()        # monotonic instants of the budget's last minute of reads
_asked: dict = {}                                       # a follower's own burst dedupe
_worker: "threading.Thread | None" = None
_wake = threading.Event()
STATS: collections.Counter = collections.Counter()


def mode() -> str:
    """'off' | 'dry' | 'on' (BARS_HOLE_FILL: 0 / dry / 1; default dry)."""
    v = os.environ.get("BARS_HOLE_FILL", "dry").strip().lower()
    if v in ("0", "off", "false", "no"):
        return "off"
    if v in ("1", "on", "true", "yes"):
        return "on"
    return "dry"


def _on_bars_api() -> bool:
    return os.environ.get("BARS_API_ENABLED", "0") == "1"


def note_cut(ticker: str, tf: str, older: int, newer: int, n: int = 0) -> None:
    """`read_newest` cut its read between stored rows `older` and `newer` (unix s). Queue the fill; never raises."""
    try:
        if mode() == "off" or not _on_bars_api():
            return
        from api.services import bars_api_roles as _roles
        t, tf, older, newer, n = str(ticker).upper(), str(tf), int(older), int(newer), int(n or 0)
        if _roles.is_follower():
            now = time.monotonic()
            with _lock:
                if _asked.get((t, tf), -1e18) > now - FOLLOWER_DEDUP_S:
                    STATS["follower_deduped"] += 1
                    return
                _asked[(t, tf)] = now
                if len(_asked) > 20000:
                    _asked.clear()
            STATS["follower_kicked"] += 1
            _roles.send_kick("holefill", t, tf, older, newer, n)
            return
        enqueue(t, tf, older, newer, n)
    except BaseException as e:             # noqa: BLE001 - never in the member's way (a LeaderOnly included)
        STATS["note_failed"] += 1
        _log.debug("[hole-fill] note_cut %s %s failed: %s", ticker, tf, e)


def enqueue(ticker: str, tf: str, older: int, newer: int, n: int = 0) -> bool:
    """LEADER: queue one job for (ticker, tf) unless one is queued, the series is cooling down, or the queue is full."""
    key = (str(ticker).upper(), str(tf))
    now = time.monotonic()
    with _lock:
        if key in _pending:
            STATS["deduped"] += 1
            return False
        if _cooldown.get(key, -1e18) > now:
            STATS["cooling"] += 1
            return False
        if len(_queue) >= MAX_QUEUE:
            STATS["queue_full"] += 1
            return False
        _pending.add(key)
        _cooldown[key] = now + COOLDOWN_S
        if len(_cooldown) > 200000:
            _cooldown.clear()
        _queue.append((key[0], key[1], int(older), int(newer), int(n or 0)))
        STATS["queued"] += 1
    _start_worker()
    return True


def _take_budget(now: float | None = None) -> float:
    """0.0 when a vendor read may start now (and it is counted), else the seconds until one may."""
    now = time.monotonic() if now is None else now
    with _lock:
        while _spent and _spent[0] <= now - 60.0:
            _spent.popleft()
        if len(_spent) < BUDGET_PER_MIN:
            _spent.append(now)
            return 0.0
        return max(0.05, _spent[0] + 60.0 - now)


def _start_worker() -> None:
    global _worker
    with _lock:
        if _worker is not None and _worker.is_alive():
            _wake.set()
            return
        _worker = threading.Thread(target=_cpu_pin.bg(_loop), daemon=True, name="bars-hole-fill")   # off the serving CPU
        _worker.start()
    _wake.set()


def _loop() -> None:
    while True:
        if not drain_once():
            _wake.wait(30.0)
            _wake.clear()


def drain_once(sleep=time.sleep) -> bool:
    """Run the oldest queued job (False when the queue is empty)."""
    with _lock:
        if not _queue:
            return False
        item = _queue.popleft()
    try:
        run_job(*item, sleep=sleep)
    except BaseException as e:             # noqa: BLE001 - the loop outlives any one job
        STATS["job_failed"] += 1
        _log.warning("[hole-fill] %s tf=%s failed: %s: %s", item[0], item[1], type(e).__name__, e)
    finally:
        with _lock:
            _pending.discard((item[0], item[1]))
    return True


def _et_day(ts: int) -> str:
    from zoneinfo import ZoneInfo
    return datetime.fromtimestamp(int(ts), ZoneInfo("America/New_York")).strftime("%Y-%m-%d")


def _proven(bf, ticker: str, tf: str, older: int, newer: int) -> bool:
    return any(lo <= older and newer <= hi for lo, hi in bf.proven_spans(ticker, tf))


def _next_cut(bf, ticker: str, tf: str, n: int):
    """(older, newer) of the newest unproven gap the newest-`n` read cuts at now, or None."""
    rows = bf._sqlite.get_bars(ticker, tf, max(int(n or 0), 2))
    if not rows:
        return None
    kept = bf._contiguous_tail(ticker, tf, rows)
    if len(kept) >= len(rows):
        return None
    return int(rows[len(rows) - len(kept) - 1][0]), int(kept[0][0])


def run_job(ticker: str, tf: str, older: int, newer: int, n: int = 0, sleep=time.sleep) -> dict:
    """LEADER: fill (or prove) the gap (older, newer), then the read's next older cuts, up to MAX_ROUNDS gaps."""
    from api.services import bars_api_roles as _roles
    _roles.leader_only("hole fill")       # a follower never reads the vendor nor writes the store
    from api.services import bars_fetch as bf
    out = {"rounds": 0, "vendor_rows": 0, "new_rows": 0, "proved": 0, "mode": mode()}
    seen = set()
    gap = (int(older), int(newer))
    while gap is not None and out["rounds"] < MAX_ROUNDS and gap not in seen:
        seen.add(gap)
        if mode() == "off":
            break
        if _proven(bf, ticker, tf, *gap):          # never re-read a gap proven since the cut was seen
            STATS["already_proven"] += 1
            break
        wait = _take_budget()
        while wait > 0:
            sleep(min(wait, 5.0))
            wait = _take_budget()
        out["rounds"] += 1
        got, new, proved = _fill_gap(bf, ticker, tf, *gap)
        out["vendor_rows"] += got
        out["new_rows"] += new
        out["proved"] += int(proved)
        if out["mode"] != "on" or not proved:
            break
        gap = _next_cut(bf, ticker, tf, n) if n else None
    return out


def _fill_gap(bf, ticker: str, tf: str, older: int, newer: int) -> tuple:
    """One vendor read for the ET days spanning (older, newer); write + prove when on. (vendor rows, new rows, proved)."""
    frm_ts = max(int(older), int(newer) - MAX_WINDOW_DAYS * 86400)
    frm, to = _et_day(frm_ts), _et_day(newer)
    lo, hi = bf._et_day_bounds(frm)[0], bf._et_day_bounds(to)[1]
    facts: dict = {}
    t0 = time.time()
    rows = [b for b in bf._fetch_intraday_range(ticker, tf, frm, to, raise_errors=True, facts=facts)
            if isinstance(b.get("t"), (int, float)) and lo <= int(b["t"]) <= hi]
    complete = bool(rows) or bool(facts.get("clean_empty"))
    try:
        held = {int(r[0]) for r in bf._sqlite.get_bars_since(ticker, tf, lo - 1) if int(r[0]) <= hi}
    except Exception:                      # noqa: BLE001 - a count only
        held = set()
    new = sum(1 for b in rows if int(b["t"]) not in held)
    reach = "whole gap" if frm_ts <= int(older) else f"newest {MAX_WINDOW_DAYS} d of it"
    if mode() != "on":
        STATS["dry"] += 1
        _log.warning("[hole-fill] dry %s tf=%s gap %s..%s (%.1f d, %s): vendor rows=%d new=%d would_prove=%s",
                     ticker, tf, frm, to, (newer - older) / 86400, reach, len(rows), new, complete)
        return len(rows), new, False
    if rows:
        with bf._provider_write(t0):
            bf._put_bars_bounded(ticker, tf, rows, date_tf=False)
    if complete:
        bf.note_provider_span(ticker, tf, lo, min(hi, int(t0)))
        STATS["proved"] += 1
    bf.cache.delete_prefix(f"bars_{ticker}_{tf}_")      # a payload cached while it was cut
    STATS["filled_rows"] += new
    _log.warning("[hole-fill] %s tf=%s gap %s..%s (%.1f d, %s): vendor rows=%d new=%d proved=%s",
                 ticker, tf, frm, to, (newer - older) / 86400, reach, len(rows), new, complete)
    return len(rows), new, complete


def _reset_for_tests() -> None:
    with _lock:
        _queue.clear()
        _pending.clear()
        _cooldown.clear()
        _spent.clear()
        _asked.clear()
    STATS.clear()
