"""Universe live bars on the SERVING tier (bars-api): the 5m and daily series every
member reads are kept current BEFORE anyone asks, so a read never waits on a provider.

Why this exists (measured 2026-10-14, the X-15 gate): every tf=5 read of a long-tail
ticker was a synchronous provider fetch ("miss"/"fetch") and every tf=D read was
"stale-swr". bars-api's only feed was an R2 copy every 20 minutes, so by its own
freshness rule (`bars_fetch._needs_fresh`: tf=5 older than 300 s or a new bucket;
tf=D always, during a session) nothing it held was ever current.

Two feeds keep it current:

* **5m, from the stream.** The web pod's Massive stocks socket subscribes to `AM.*`
  (every minute bar, every ticker) and forwards rolled-up 5m buckets here every few
  seconds (`api/services/bars_live_ingest.py` -> `POST /internal/live-bars`).
  A ticker is COVERED for tf=5 once (a) the stream is alive, and (b) this tier has
  REPAIRED the ticker for the current epoch. Ownership is exact, per bucket:
    - buckets at/after `first_full_bucket` (the first 5m boundary after the socket
      connected): the stream, which saw them from their first minute;
    - the BOUNDARY bucket (the one the socket connected inside): rebuilt minute by
      minute, the provider's 1m bars for the minutes before the socket plus the
      stream's own minutes (which win), and rebuilt again on every push;
    - everything before the boundary: the provider. A ticker covered in the previous
      epoch refetches only from the bucket where that epoch's feed stopped (a few
      buckets, one small call); a ticker never covered fetches BACKFILL_DAYS. A candle the
      provider may not have whole yet is put together from its minutes, the provider's and the
      stream's, and takes nothing from the stored one (`_heal5`); the minutes that ended before
      the socket are asked for once more when the provider's answer is final (`_read_again`).
  A new epoch therefore costs a ticker one or two small provider calls, not a
  14-day refetch after a five-minute wait. Tickers members are asking for are
  repaired first.
* **Daily, from the whole-market snapshot.** One provider call returns every
  ticker's `day` bar (o/h/l/c/v so far). Polled every `BARS_LIVE_DAILY_POLL_S`.
  A ticker is COVERED for tf=D while the poll is alive and its daily history is held.

**Restarts of this tier** (2026-10-15: a deploy at 15:53 ET cost a 229 s full
repair of the whole universe). Coverage is checkpointed into bars.db itself every
`BARS_LIVE_CKPT_S` (see `save_checkpoint`). On boot the checkpoint is read back: if the
web pod's socket is the SAME one (same epoch), every ticker it covered is covered again
at once, because every push it acknowledged was committed to this database before the
acknowledgement; otherwise, and when that socket's boundary bucket was not over yet
(`_boundary_over`), each ticker repairs only from where that feed stopped. The
checkpoint lives in bars.db so a database replaced by an R2 snapshot carries none,
and the tier then does a full repair, as before.

Covered means `_needs_fresh` answers False, so the read is served from SQLite at
once. Uncovered (feed down, not yet backfilled, flag off) falls back to today's path
unchanged. Kill switch: `BARS_LIVE_COVERAGE_ENABLED` (unset = OFF).

**1m, on demand** (`BARS_LIVE_1M_ENABLED`, unset = OFF; needs the coverage flag too,
and the web pod's forwarder must carry the same flag). Measured 2026-11-16: a 1m read
whose stored tail was older than the freshness rule paid a 1.2-2.0 s provider fetch on
the request path. Every AM event IS a complete 1m bar, so the stream can keep a 1m
series current exactly like 5m, without a boundary bucket. Not universe-wide (that
would be millions of rows): a ticker is COVERED for tf=1 only after a member's read
asked for it and this tier REPAIRED it for the current epoch:
  - the push's `m1` carries every minute of each dirty bucket; ALL of them go into a
    bounded recent-minutes ring (`_recent1`, the last `BARS_LIVE_1M_RECENT_S`, at most
    `BARS_LIVE_1M_RECENT_MAX` entries), and only a COVERED ticker's are written;
  - a repair fetches the provider's 1m from the ticker's stored tail (from where the
    last epoch's feed stopped, for a ticker covered before; `BARS_LIVE_1M_DEPTH_DAYS`
    when nothing is stored) through the newest CLOSED minute, then writes the ring's
    minutes over it (the stream wins), then marks it covered. A minute that lands
    between that overlay and the coverage flip is rewritten (`_m1_ver`, as `_b0_ver`);
  - a new epoch uncovers every ticker (the socket may have missed minutes), notes
    where each one stopped and re-queues it, so its repair is one small refetch (the ring
    keeps what the old socket sent: each is a whole minute);
  - a push WITHOUT `m1` (the forwarder is not carrying minutes) uncovers everything.
Repairs run on their own worker threads (`BARS_LIVE_1M_WORKERS`), never on a request
or event-loop thread; only member (interactive) reads queue one.
"""
from __future__ import annotations
from api.services import bars_cpu_pin as _cpu_pin  # spawned threads leave the serving CPU (census)

import json
import logging
import os
import sys
import threading
import time
from datetime import datetime, timedelta
from typing import Callable, Dict, Iterable, Optional
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

#: The stream is "alive" while its last push is newer than this. The web pod pushes a
#: heartbeat every flush even with no rows, so silence this long means the feed died.
STREAM_ALIVE_S = float(os.environ.get("BARS_LIVE_STREAM_ALIVE_S", "30"))
DAILY_POLL_S = float(os.environ.get("BARS_LIVE_DAILY_POLL_S", "10"))
DAILY_ALIVE_S = float(os.environ.get("BARS_LIVE_DAILY_ALIVE_S", "45"))
#: Sessions of 5m history the backfill makes sure a ticker holds.
BACKFILL_DAYS = int(os.environ.get("BARS_LIVE_BACKFILL_DAYS", "14"))
BACKFILL_WORKERS = int(os.environ.get("BARS_LIVE_BACKFILL_WORKERS", "16"))
BUCKET_S = 300
#: A thin ticker's backfilled 5m history counts as complete only for requests up to
#: this size (the chart's first paint asks for at most 1,199). Deeper requests keep
#: today's depth path, so a covered ticker never serves a truncated deep history.
LIVE_HISTORY_MAX_BARS = 1200
#: A covered serve is cached this long in memory (the normal 5m/D TTLs are 5-300 s;
#: a live daily bar cached 300 s would freeze the developing candle for 5 minutes).
COVERED_CACHE_TTL = {"1": 5, "5": 5, "D": 10,
                     # 15m/30m/60m rebuilt from the live 5m (`bars_fetch._live_derive_on_read`)
                     "15": 5, "30": 5, "60": 5,
                     # W/M rebuilt from the live daily (`bars_fetch._wm_derive_on_read`)
                     "W": 10, "M": 10}

_lock = threading.Lock()
_state = {
    "epoch_ms": None,             # when the web pod's current socket connected
    "first_full_bucket_ms": None,  # stream owns buckets starting at/after this
    "began_at": None,             # when this process was sent the first push of this epoch (unix s, `_last_before`)
    "last_push_mono": None,
    "watermark_ms": None,         # newest minute the stream has delivered
    "watermark_epoch": None,      # the epoch `watermark_ms` was pushed in (it only grows within one)
    "pushes": 0,
    "past_b0": 0,                 # this epoch's pushes applied B0_OVER_S or more after its boundary bucket ended
    "rows_written": 0,
    "daily_last_ok_mono": None,
    "daily_last_ok_wall": None,   # time.time() of the same success: compared against a session's CLOSE (review of #3001)
    "daily_rows_written": 0,
    "daily_polls": 0,
    "backfill_epoch": None,       # the epoch the current backfill pass serves
    "backfill_done": 0,
    "backfill_failed": 0,
    "backfill_started_at": None,
    "backfill_finished_at": None,
    "backfill_gap_repairs": 0,
    "backfill_full": 0,
    "resyncs_requested": 0,
}
#: Tickers backfilled for the CURRENT epoch (5m covered once the stream is alive).
_covered5: set[str] = set()
#: Tickers whose deep 5m history the provider has fully returned (holds fewer rows
#: than a request only because the ticker trades thinly or is young).
_history5_complete: set[str] = set()
#: Tickers the daily poll saw this session (covered for D while the poll is alive).
_daily_seen: set[str] = set()
#: Recent stream buckets per ticker, re-applied after a backfill write so a
#: provider snapshot taken mid-bucket can never regress a bucket the stream owns.
_recent: dict[str, dict[int, tuple]] = {}
#: The last daily row written per ticker (skip unchanged rewrites).
_last_daily: dict[str, tuple] = {}
#: sym -> the bucket (unix s) from which its stored 5m series may be incomplete: where
#: the feed of the epoch that last covered it stopped. Absent = never covered here.
_gap_from: dict[str, int] = {}
#: Those of them no live minute stands behind: none was known when their epoch ended (a night, a holiday, a silent vendor), so its
#: boundary bucket took the minute's place. Their repair begins at a candle the store really has before it (`_backfill_one`).
_gap_unseen: set[str] = set()
#: The boundary bucket of the current epoch, minute by minute.
#: Stream minutes: sym -> minute_s -> (o, h, l, c, v). Provider minutes likewise.
_b0_stream: dict[str, dict[int, tuple]] = {}
_b0_provider: dict[str, dict[int, tuple]] = {}
#: Tickers a read found uncovered while a repair pass runs (repaired first).
_urgent: list[str] = []
_urgent_set: set[str] = set()
#: Bumped whenever a ticker's stream minutes for the boundary bucket change.
_b0_ver: dict[str, int] = {}
_b0_write_lock = threading.Lock()
#: Coverage checkpoint (see the module doc). Seconds between saves.
CKPT_EVERY_S = float(os.environ.get("BARS_LIVE_CKPT_S", "15"))
_ckpt = {"last_mono": None, "saves": 0, "save_errors": 0, "loaded": None, "adopted": 0}
#: The checkpoint read at boot, until the first push says whether its socket survived.
_restored: Optional[dict] = None
_backfill_wakeup = threading.Event()
_threads_started = False

# ── 1m coverage state (see the module doc; all of it inert with the 1m flag off) ──
MINUTE_S = 60
#: Seconds of stream minutes the recent ring keeps (a repair's overlay window).
RECENT1_S = int(os.environ.get("BARS_LIVE_1M_RECENT_S", "900"))
#: Hard cap on ring entries (one entry = one ticker's minute; measured ~280 B of private
#: bytes each, so 60k ~ 17 MB). At a busy ~10k minutes a minute it keeps the newest ~6
#: minutes, far more than a repair's race (provider lag, seconds) needs.
RECENT1_MAX = int(os.environ.get("BARS_LIVE_1M_RECENT_MAX", "150000"))
#: Calendar days of 1m a repair fetches when nothing usable is stored (the normal 1m
#: path's own lookback for any non-deep request is 10 days).
DEPTH1_DAYS = int(os.environ.get("BARS_LIVE_1M_DEPTH_DAYS", "10"))
REPAIR1_WORKERS = int(os.environ.get("BARS_LIVE_1M_WORKERS", "4"))
#: A ticker whose repair failed is not re-queued by a read for this long.
RETRY1_S = float(os.environ.get("BARS_LIVE_1M_RETRY_S", "30"))
_s1 = {"m1_last_push_mono": None, "m1_watermark_ms": None, "m1_pushes": 0,
       "m1_rows_written": 0, "repairs_done": 0, "repairs_failed": 0, "repairs_full": 0,
       "repairs_gap": 0, "repairs_tail": 0, "feed_lost": 0, "m1_unchanged": 0}
#: Tickers repaired for tf=1 in the CURRENT epoch (covered while stream + m1 are alive).
_covered1: set[str] = set()
#: Tickers whose 1m history a depth repair returned in full (see LIVE_HISTORY_MAX_BARS).
_history1_complete: set[str] = set()
#: sym -> the minute (unix s) from which its stored 1m may be incomplete (where the
#: feed of the epoch that last covered it stopped).
_gap1_from: dict[str, int] = {}
#: The recent-minutes ring: minute_s -> sym -> (o, h, l, c, v). By minute, so pruning
#: drops whole minutes in O(1) and a ticker's minutes are a walk over <= RECENT1_S/60.
_recent1: dict[int, dict[str, tuple]] = {}
_recent1_meta = {"n": 0, "newest": None, "before": None}    # (`before`: the newest minute an old socket sent)
#: Bumped whenever an UNCOVERED ticker's stream minutes change (the repair race guard).
_m1_ver: dict[str, int] = {}
_urgent1: list[str] = []        # tickers a member read found uncovered
_recover1: list[str] = []       # tickers covered in an earlier epoch
_seed1: list[str] = []          # (2026-12-01) the epoch's PRE-COVER seed, below both (see `build_seed1`)
_queued1: set[str] = set()
_repairing1: set[str] = set()
_retry1_after: dict[str, float] = {}
_m1_write_lock = threading.Lock()
_m1_wakeup = threading.Event()
_eth_minute: dict[int, bool] = {}


def enabled() -> bool:
    return os.environ.get("BARS_LIVE_COVERAGE_ENABLED", "0").strip().lower() in ("1", "true", "yes", "on")


def enabled1() -> bool:
    """1m coverage: its own flag, and only on top of the coverage flag."""
    return enabled() and os.environ.get("BARS_LIVE_1M_ENABLED", "0").strip().lower() in (
        "1", "true", "yes", "on")


#: A FOLLOWER process of a multi-process bars-api (`bars_api_roles`) answers every coverage question from the
#: LEADER's published view (the leader is the only process the web pod's pushes are applied in). None = this
#: process owns the live store itself (the single process, or the leader).
_view = None


def install_view(view) -> None:
    global _view
    _view = view


def m1_alive() -> bool:
    """The forwarder is carrying minutes (`m1`): its last push with them is recent."""
    if _view is not None:
        return _view.m1_alive()
    t = _s1["m1_last_push_mono"]
    return t is not None and (_now_mono() - t) <= STREAM_ALIVE_S


def _now_mono() -> float:
    return time.monotonic()


def stream_alive() -> bool:
    if _view is not None:
        return _view.stream_alive()
    t = _state["last_push_mono"]
    return t is not None and (_now_mono() - t) <= STREAM_ALIVE_S


#: ⛔ (2026-11-25 wide sweep, review) THE MARKET'S WATERMARK IS NOT THIS TICKER'S PROOF. It says the stream delivered a
#: minute for the market; one ticker's aggregate for that minute can come later (a jump's REST answer lacked the
#: minute that had closed 24 s earlier and read `current`). So a covered ticker is proven through the end of its OWN
#: newest row this tier wrote, or through `now - LIVE_LATE_S` (a minute that closed that long ago with nothing
#: delivered for the ticker had no trade), whichever is later, never past the market's watermark. Cost: a covered
#: name with no print in the newest bucket reads `unverified` for LIVE_LATE_S after each roll (the client re-asks on
#: Retry-After, 3-5 s); a name whose own minute lands on time proves itself at once. `late_rows` in `status()`
#: counts rows written later than this after their bucket closed: rows the proof had already vouched for.
LIVE_LATE_S = float(os.environ.get("BARS_LIVE_LATE_S", "30"))
#: tf ("1" / "5") -> sym -> the start (unix s) of the newest row this tier wrote whole for it (`_write_rows`).
_own_last: dict[str, dict[str, int]] = {"1": {}, "5": {}}
_late = {"rows": 0, "refused_tickers": 0, "unnamed_batches": 0}
#: (2026-12-08, the switch-on read for the stream's no-trade watermark) HOW late, past the LIVE_LATE_S margin, each
#: `late_rows` row was (its bucket's end + LIVE_LATE_S -> the write), per tf: "<=15" .. ">300" seconds.
LATE_PAST_EDGES_S = (15, 30, 60, 120, 300)
_late_past = {tf: {k: 0 for k in [f"<={e}" for e in LATE_PAST_EDGES_S] + [f">{LATE_PAST_EDGES_S[-1]}"]} for tf in ("1", "5")}


def _late_past_key(past_s: float) -> str:
    for e in LATE_PAST_EDGES_S:
        if past_s <= e:
            return f"<={e}"
    return f">{LATE_PAST_EDGES_S[-1]}"


def _now_wall() -> float:
    return time.time()


def _note_written(tf: str, rows: list, skip=frozenset()) -> None:
    """Rows the store took: each ticker's newest row start (but a ticker in `skip`, one the store refused a row of), and
    the late ones counted (see LIVE_LATE_S). The batch's per-ticker newest is found OUTSIDE the lock (a push is ~10k
    rows); the lock is held only to merge it."""
    own = _own_last.get(tf)
    if own is None:
        return
    step = MINUTE_S if tf == "1" else BUCKET_S
    newest: dict[str, int] = {}
    for sym, ts, *_rest in rows:
        if sym in skip:
            continue
        try:
            ts = int(ts)
        except (TypeError, ValueError):
            continue
        if ts > newest.get(sym, -1):
            newest[sym] = ts
    now = _now_wall()
    floor = now - LIVE_LATE_S
    with _lock:
        covered = _covered1 if tf == "1" else _covered5
        for sym, ts in newest.items():
            prev = own.get(sym)
            if prev is None or ts > prev:
                own[sym] = ts
                # a NEW newest row of a covered ticker, for a bucket that closed more than LIVE_LATE_S ago (and in the
                # last ten minutes: a repair's history is not lateness): the proof had already vouched for it
                if sym in covered and now - 600 <= ts + step < floor:
                    _late["rows"] += 1
                    _late_past[tf][_late_past_key(floor - (ts + step))] += 1


def proven_through_s(ticker: str, tf: str = "5") -> Optional[int]:
    """Unix seconds through which the universe stream PROVES `ticker`'s 5m series
    complete, for a ticker covered in this epoch: through the end of its own newest
    written row, or `now - LIVE_LATE_S`, whichever is later, and never past the end of
    the newest minute the (alive) stream has delivered for the whole market (see
    LIVE_LATE_S). None = no proof (flag off, not covered, stream silent, or no minute
    delivered yet this epoch).

    tf="1": the same proof for a 1m-covered ticker, from the watermark of the newest
    push whose minutes were WRITTEN (`_s1["m1_watermark_ms"]`, set after the write)."""
    if not enabled():
        return None
    sym = (ticker or "").upper()
    v = _view.view() if _view is not None else None
    if tf == "1":
        cov1 = v.get("covered1", ()) if v is not None else _covered1
        if not enabled1() or sym not in cov1 or not stream_alive() or not m1_alive():
            return None
        wm = v.get("m1_watermark_ms") if v is not None else _s1["m1_watermark_ms"]
    else:
        cov5 = v.get("covered5", ()) if v is not None else _covered5
        if sym not in cov5 or not stream_alive():
            return None
        wm = v.get("watermark_ms") if v is not None else _state["watermark_ms"]
    if not wm:
        return None
    market = int(wm) // 1000 + 60
    key = "1" if tf == "1" else "5"
    own = (v.get("own_last", {}).get(key, {}) if v is not None else _own_last[key]).get(sym)
    quiet = int(_now_wall() - LIVE_LATE_S)
    mine = quiet if own is None else max(own + (MINUTE_S if key == "1" else BUCKET_S), quiet)
    return min(market, mine)


def daily_alive() -> bool:
    if _view is not None:
        return _view.daily_alive()
    t = _state["daily_last_ok_mono"]
    return t is not None and (_now_mono() - t) <= DAILY_ALIVE_S


# ⛔⛔ (2026-12-10, the ticker sweep) THE DAILY POLL'S LAST SUCCESS OUTLIVES THIS PROCESS. `daily_last_ok_wall` lived only
# in the memory of the process that polls, and the poll stops at 20:00 ET. So a bars-api restart after 20:00 (and any
# follower process) knew of no success until 04:00 the next session, `bars_fetch._wm_daily_poll_settled` said "not
# settled", the W/M overlay never ran, and every symbol's FIRST W/M answer all night was the stored table: completed
# weeks frozen as their first partial bar, replaced on the chart a moment later. Measured on production 2026-12-10
# 03:00Z: 30 of 40 random symbols outside the W pack answered 1 to 4 wrong completed weeks first (XLPD's week of
# 12-04 closed 36.79, really 34.30). The success is kept in bars.db, so it travels with the rows it vouches for: a
# fresh or replaced database has none, and unknown still reads as not settled.
_DAILY_OK_DDL = ("CREATE TABLE IF NOT EXISTS live_daily_ok ("
                 "id INTEGER PRIMARY KEY CHECK (id = 1), wall REAL NOT NULL)")
#: seconds between saves (the poll succeeds every DAILY_POLL_S)
DAILY_OK_SAVE_S = 60.0
#: ⛔ seconds the save may wait, for the store's write lock and again for SQLite's. It runs in the thread that takes the
#: poll's reports: a wait of DAILY_ALIVE_S there (the tier's busy timeout alone is 30 s) would read as a dead poll and
#: turn daily coverage off mid-session. A save that cannot have the lock is dropped; the next report tries again.
DAILY_OK_WAIT_S = 1.0
#: seconds a read of the saved value is held (a process that does not poll asks on every W/M read)
DAILY_OK_READ_S = 30.0
_daily_ok = {"saved_mono": None, "read_mono": None, "read": None}


def _save_daily_ok(wall: float) -> bool:
    """Keep the poll's success for the processes after this one, at most every DAILY_OK_SAVE_S. Never raises."""
    now = _now_mono()
    last = _daily_ok["saved_mono"]
    if last is not None and now - last < DAILY_OK_SAVE_S:
        return False
    from api.services import bars_sqlite
    try:
        if not bars_sqlite._WRITE_LOCK.acquire(timeout=DAILY_OK_WAIT_S):
            return False
        c = busy = None
        try:
            c = bars_sqlite._conn()
            busy = int(c.execute("PRAGMA busy_timeout").fetchone()[0])
            c.execute(f"PRAGMA busy_timeout={int(DAILY_OK_WAIT_S * 1000)}")
            c.execute(_DAILY_OK_DDL)
            c.execute("INSERT OR REPLACE INTO live_daily_ok(id, wall) VALUES (1, ?)", (float(wall),))
            c.commit()
        finally:
            try:
                bars_sqlite._rollback_quietly(c)       # a save that failed leaves no transaction open on this thread
                if busy is not None:
                    c.execute(f"PRAGMA busy_timeout={busy}")
            finally:
                bars_sqlite._WRITE_LOCK.release()
        _daily_ok["saved_mono"] = now
        return True
    except Exception as e:  # noqa: BLE001 - this process still knows; only a later one would not
        _log.warning("[bars-live] daily success save failed: %s", e)
        return False


def daily_last_ok_wall() -> Optional[float]:
    """When (unix s) the daily poll last succeeded: this process's own success, the leader's (a follower), or the one
    saved in bars.db by a process before this one. None: unknown."""
    wall = _view.view().get("daily_last_ok_wall") if _view is not None else _state["daily_last_ok_wall"]
    if wall is not None:
        return float(wall)
    now = _now_mono()
    if _daily_ok["read_mono"] is None or now - _daily_ok["read_mono"] >= DAILY_OK_READ_S:
        from api.services import bars_sqlite
        try:
            row = bars_sqlite._conn().execute("SELECT wall FROM live_daily_ok WHERE id = 1").fetchone()
            _daily_ok["read"] = float(row[0]) if row else None
        except Exception:  # noqa: BLE001 - no table: a fresh or replaced database
            _daily_ok["read"] = None
        _daily_ok["read_mono"] = now
    return _daily_ok["read"]


def covered(ticker: str, tf: str) -> bool:
    """True when `ticker`'s `tf` series is current by construction (see module doc)."""
    if not enabled():
        return False
    sym = (ticker or "").upper()
    if _view is not None:
        return _covered_from_view(sym, tf)
    if tf == "5":
        if sym in _covered5:
            return stream_alive()
        if sym not in _urgent_set:
            with _lock:
                if sym not in _urgent_set:
                    _urgent_set.add(sym)
                    _urgent.append(sym)
            _backfill_wakeup.set()
        return False
    if tf == "D":
        return daily_alive() and sym in _daily_seen and _daily_contiguous(sym)
    if tf == "1":
        if not enabled1():
            return False
        if sym in _covered1:
            return stream_alive() and m1_alive()
        _want1(sym)
        return False
    return False


def covers(ticker: str) -> bool:
    """Is `ticker` one whose 5m series this tier keeps: covered now, or in the universe every repair pass covers? Unlike
    `covered` it never queues a repair, so asking about any symbol costs no provider call."""
    if not enabled():
        return False
    sym = (ticker or "").upper()
    cov = _view.view().get("covered5", ()) if _view is not None else _covered5
    if sym in cov or sym in _gap_from:
        return True
    from api.services import cap_universe
    return sym in cap_universe.symbols()


def _covered_from_view(sym: str, tf: str) -> bool:
    """`covered` in a FOLLOWER: the leader's view answers, and an uncovered ticker is handed to the leader's
    repair queue (the same urgent queue a read in the leader feeds), off this thread and deduped."""
    v = _view.view()
    if tf == "5":
        if sym in v.get("covered5", ()):
            return stream_alive()
        _view.want(sym, "5")
        return False
    if tf == "D":
        return daily_alive() and sym in v.get("daily_seen", ()) and _daily_contiguous(sym)
    if tf == "1":
        if not enabled1():
            return False
        if sym in v.get("covered1", ()):
            return stream_alive() and m1_alive()
        if stream_alive() and m1_alive():
            try:
                from api.services import bars_fetch
                if not bars_fetch._request_is_interactive():
                    return False
            except Exception:  # noqa: BLE001
                return False
            _view.want(sym, "1")
        return False
    return False


def _first1_locked(sym: str) -> bool:
    """A member waits for `sym`'s 1m: its repair is the next one, also where it has been waiting for its turn: behind the other tickers covered
    before a new socket (`_recover1`, in the order of their names), or in the seed (`_seed1`, minutes). False: covered, in hand or first already."""
    if sym in _covered1 or sym in _repairing1 or sym in _urgent1:
        return False
    for waiting in (_recover1, _seed1) if sym in _queued1 else ():
        if sym in waiting:
            waiting.remove(sym)
    _queued1.add(sym)
    _urgent1.append(sym)
    return True


def want_from_follower(sym: str, tf: str) -> None:
    """A FOLLOWER's read found `sym` uncovered for `tf` (the leader's side of `_covered_from_view`). The
    follower already applied the interactive-read rule for 1m."""
    sym = (sym or "").upper()
    if not sym or not enabled():
        return
    if tf == "5":
        if sym in _covered5 or sym in _urgent_set:
            return
        with _lock:
            if sym not in _urgent_set:
                _urgent_set.add(sym)
                _urgent.append(sym)
        _backfill_wakeup.set()
    elif tf == "1" and enabled1() and stream_alive() and m1_alive():
        with _lock:
            if _state["epoch_ms"] is None or _retry1_after.get(sym, 0.0) > _now_mono() or not _first1_locked(sym):
                return
        _m1_wakeup.set()


def export_view() -> dict:
    """What a FOLLOWER needs to answer coverage exactly as this process would (`bars_api_roles.publish_view`).
    Monotonic times become wall-clock times (another process's monotonic clock is not this one's to compare)."""
    now_m, now_w = _now_mono(), _now_wall()

    def wall(t):
        return None if t is None else now_w - (now_m - t)
    with _lock:
        return {
            "v": 1, "at": now_w, "pid": os.getpid(),
            "covered5": frozenset(_covered5), "history5_complete": frozenset(_history5_complete),
            "daily_seen": frozenset(_daily_seen), "covered1": frozenset(_covered1),
            "history1_complete": frozenset(_history1_complete),
            "own_last": {"1": dict(_own_last["1"]), "5": dict(_own_last["5"])},
            "watermark_ms": _state["watermark_ms"], "m1_watermark_ms": _s1["m1_watermark_ms"],
            "epoch_ms": _state["epoch_ms"],
            "last_push_wall": wall(_state["last_push_mono"]), "m1_last_push_wall": wall(_s1["m1_last_push_mono"]),
            "daily_last_ok_wall": wall(_state["daily_last_ok_mono"]),
            "stream_alive_s": STREAM_ALIVE_S, "daily_alive_s": DAILY_ALIVE_S,
        }


def _want1(sym: str) -> None:
    """A read found `sym` uncovered for 1m: queue an URGENT repair. Only a member's
    interactive read asks (never a warm/prewarm sweep, which would make 1m universe
    wide), only while the minutes are flowing, and not again within RETRY1_S of a
    failed repair. Never repairs inline: a worker thread does (`_m1_pass`)."""
    if not (stream_alive() and m1_alive()):
        return
    try:
        from api.services import bars_fetch
        if not bars_fetch._request_is_interactive():
            return
    except Exception:  # noqa: BLE001
        return
    with _lock:
        if _state["epoch_ms"] is None or _retry1_after.get(sym, 0.0) > _now_mono() or not _first1_locked(sym):
            return
    _m1_wakeup.set()


#: sym -> (today_ymd, verdict). Re-checked once per ticker per day, and again after
#: any failed check (a later R2 merge or fetch can fill the missing session).
_contig: dict[str, tuple[int, bool]] = {}


def _prev_session_ymd(today: datetime) -> int:
    from api.services.bars_fetch import _is_nyse_holiday
    d = today - timedelta(days=1)
    for _ in range(14):
        ymd = int(d.strftime("%Y%m%d"))
        if d.weekday() < 5 and not _is_nyse_holiday(ymd):
            return ymd
        d -= timedelta(days=1)
    return int(d.strftime("%Y%m%d"))


def _daily_contiguous(sym: str) -> bool:
    """The stored daily series runs unbroken into today: its newest bar before today is
    the previous session. Without this a ticker whose stored history ended last week
    would be served with today's snapshot bar sitting after a silent gap."""
    now = datetime.now(_ET)
    today = int(now.strftime("%Y%m%d"))
    hit = _contig.get(sym)
    if hit and hit[0] == today and hit[1]:
        return True
    from api.services import bars_sqlite
    try:
        c = bars_sqlite._conn()
        row = c.execute("SELECT MAX(ts) FROM ohlcv WHERE ticker=? AND tf='D' AND ts<?",
                        (sym, today)).fetchone()
        ok = bool(row and row[0] == _prev_session_ymd(now))
    except Exception:
        ok = False
    _contig[sym] = (today, ok)
    return ok


def history_complete(ticker: str, tf: str) -> bool:
    if _view is not None:
        v = _view.view()
        if tf == "1":
            return enabled1() and (ticker or "").upper() in v.get("history1_complete", ())
        return tf == "5" and (ticker or "").upper() in v.get("history5_complete", ())
    if tf == "1":
        return enabled1() and (ticker or "").upper() in _history1_complete
    return tf == "5" and (ticker or "").upper() in _history5_complete


def covered_cache_ttl(tf: str, default: int) -> int:
    return COVERED_CACHE_TTL.get(tf, default)


# ── stream ingest (5m) ────────────────────────────────────────────────────────

#: OBSERVATION ONLY (2026-11-30 open stall: the leader completed no push for ~60 s and nothing said why). A push whose
#: apply took longer than this logs `[bars-live] slow push: Nms (write-lock wait Nms) rows=N m1=N minutes=N seq=N`.
INGEST_SLOW_S = float(os.environ.get("BARS_LIVE_INGEST_SLOW_S", "1.0"))

#: ⭐ WHAT A PUSH COSTS, EVERY FEW MINUTES (2026-12-21). `slow push` speaks only above INGEST_SLOW_S, so a session's
#: record was its worst pushes: nothing said what an ordinary push cost, how long the store write lock was HELD inside
#: one (the slow line names the wait for it), or that each had waited 3 s twice for a prefetch that never finished
#: (`bars_sqlite._neighbour_sql`). Every push adds its duration, the store write lock's hold and wait inside it and
#: its wait for the prefetch to a window; the first push after the window is PUSH_STATS_EVERY_S old logs it:
#:     `[bars-live] push cost 300s: n=98 push ms p50=31 p95=842 max=1310 | lock ms p50=9 p95=402 max=611 |
#:      lock wait ms p50=0 p95=0 max=12 | prefetch ms p50=3 p95=71 max=95 | rows max=4753 slow=2`
#: (`lock ms` = held; nearest-rank percentiles; `slow` = pushes over INGEST_SLOW_S). The last window is `push_cost` on
#: `status()`. Observation only; a window keeps at most PUSH_STATS_MAX pushes (its counts still cover every push).
#: BARS_LIVE_PUSH_STATS_S=0 switches it off.
PUSH_STATS_EVERY_S = float(os.environ.get("BARS_LIVE_PUSH_STATS_S", "300") or 0)
PUSH_STATS_MAX = 2048
_PUSH_COST_PARTS = (("push", "push ms"), ("lock", "lock ms"), ("wait", "lock wait ms"), ("prefetch", "prefetch ms"))
_push_cost: dict = {"since": None, "n": 0, "slow": 0, "rows_max": 0, "last": None,
                    "push": [], "lock": [], "wait": [], "prefetch": []}
_push_cost_lock = threading.Lock()


def _pctl(xs: list, p: float) -> float:
    """Nearest-rank percentile `p` (0-1) of a non-empty list."""
    s = sorted(xs)
    k = int(p * len(s))
    return s[min(len(s) - 1, max(0, k if k < p * len(s) else k - 1))]


def _note_push_cost(dur_s: float, held_s: float, wait_s: float, prefetch_ms: float, rows: int,
                    now: Optional[float] = None) -> Optional[str]:
    """Add one push to the window. Returns the window's log line when this push closes it (it is PUSH_STATS_EVERY_S
    old; the next push opens a new one), else None."""
    if PUSH_STATS_EVERY_S <= 0:
        return None
    now = _now_mono() if now is None else now
    with _push_cost_lock:
        w = _push_cost
        if w["since"] is None:
            w["since"] = now
        w["n"] += 1
        w["slow"] += int(dur_s > INGEST_SLOW_S)
        w["rows_max"] = max(w["rows_max"], int(rows))
        if len(w["push"]) < PUSH_STATS_MAX:
            w["push"].append(dur_s * 1000.0)
            w["lock"].append(max(0.0, held_s) * 1000.0)
            w["wait"].append(max(0.0, wait_s) * 1000.0)
            w["prefetch"].append(max(0.0, prefetch_ms))
        span = now - w["since"]
        if span < PUSH_STATS_EVERY_S:
            return None
        last = {"seconds": round(span, 1), "n": w["n"], "slow": w["slow"], "rows_max": w["rows_max"]}
        for key, _label in _PUSH_COST_PARTS:
            last[key + "_ms"] = {"p50": round(_pctl(w[key], 0.5)), "p95": round(_pctl(w[key], 0.95)),
                                 "max": round(max(w[key]))}
        w.update(since=None, n=0, slow=0, rows_max=0, last=last, push=[], lock=[], wait=[], prefetch=[])
    return "[bars-live] push cost %ds: n=%d %s | rows max=%d slow=%d" % (
        last["seconds"], last["n"],
        " | ".join("%s p50=%d p95=%d max=%d" % (label, last[key + "_ms"]["p50"], last[key + "_ms"]["p95"],
                                              last[key + "_ms"]["max"]) for key, label in _PUSH_COST_PARTS),
        last["rows_max"], last["slow"])


def push_cost() -> Optional[dict]:
    """The last closed window of `_note_push_cost` (None before the first one closes)."""
    with _push_cost_lock:
        return dict(_push_cost["last"]) if _push_cost["last"] else None


def ingest(payload: dict) -> dict:
    """`_ingest` timed: a push slower than INGEST_SLOW_S logs its duration and the store write-lock wait inside it,
    and every push is added to the push-cost window (`_note_push_cost`)."""
    from api.services import bars_sqlite
    from api.services import bars_api_roles
    lock = bars_sqlite._WRITE_LOCK
    w0 = lock.thread_wait_s()
    h0, p0 = _push_cost_readings(lock, bars_sqlite)
    u0 = bars_api_roles.thread_usage()
    t0 = time.perf_counter()
    try:
        return _ingest(payload)
    finally:
        dur = time.perf_counter() - t0
        try:
            h1, p1 = _push_cost_readings(lock, bars_sqlite)
            line = _note_push_cost(dur, h1 - h0, lock.thread_wait_s() - w0, p1 - p0, len(payload.get("rows") or ()))
            if line:
                _log.info(line)
        except Exception:  # noqa: BLE001 - observation only: never a reason to fail a push
            pass
        if dur > INGEST_SLOW_S:
            # (2026-12-17) and what the push's thread did with that time (`usage_split`): `1175ms (write-lock wait 0ms)`
            # was its own work, a wait for a CPU (runq), or blocked off the CPU (storage I/O or the GIL)
            split = bars_api_roles.usage_split(u0, dur)
            _log.warning("[bars-live] slow push: %dms (write-lock wait %dms) rows=%d m1=%d minutes=%d seq=%s%s",
                         dur * 1000.0, (lock.thread_wait_s() - w0) * 1000.0, len(payload.get("rows") or ()),
                         len(payload.get("m1") or ()), len(payload.get("minutes") or ()), payload.get("seq"),
                         f" ({split})" if split else "")


def _push_cost_readings(lock, bars_sqlite) -> tuple:
    """(this thread's cumulative hold of the store write lock in s, its cumulative prefetch wait in ms); 0.0 for a part
    that cannot be read (a test double's lock)."""
    held = getattr(lock, "thread_held_s", None)
    pre = getattr(bars_sqlite, "prefetch_thread_ms", None)
    return (float(held()) if callable(held) else 0.0), (float(pre()) if callable(pre) else 0.0)


def _ingest(payload: dict) -> dict:
    """Apply one push from the web pod. Payload:
    `{"epoch_ms", "seq", "first_full_bucket_ms", "watermark_ms", "rows": [[sym, ts, o, h, l, c, v], ...],
      "minutes": [[sym, minute_s, o, h, l, c, v], ...], "m1": [...] (1m flag only)}`
    `rows` are 5m buckets (`ts` = bucket start, unix SECONDS, the stored key for
    tf=5); `minutes` are the boundary bucket's minutes. `seq` counts the epoch's
    acknowledged pushes: a NEW epoch arriving with seq > 1 means pushes went to a
    process before this one, which this one cannot vouch for, so it asks for a resync."""
    epoch = payload.get("epoch_ms")
    ffb = payload.get("first_full_bucket_ms")
    seq = int(payload.get("seq") or 1)
    rows = payload.get("rows") or []
    # ⭐ PR B (2026-11-30 open): (epoch, seq) is applied ONCE. The forwarder re-sends an unacknowledged push byte for
    # byte; one this process already applied (its answer lost to a timeout) is answered as a duplicate, and one it is
    # still applying as `in_progress`, so a slow push is never applied twice.
    key = (epoch, seq)
    with _lock:
        # Only a forwarder that re-sends as is (`resend_as_is`): an older one sends NEW rows under an unacknowledged
        # seq after a failure, and answering those as a duplicate would drop them (a mixed deploy stays safe).
        if epoch is not None and payload.get("resend_as_is"):
            done = _state.get("applied")
            if done is not None and done[0] == epoch and seq <= done[1]:
                _state["duplicate_pushes"] = _state.get("duplicate_pushes", 0) + 1
                return {"accepted": 0, "duplicate": True, "epoch_ms": _state["epoch_ms"]}
            if key in _applying:
                return {"accepted": 0, "in_progress": True, "epoch_ms": _state["epoch_ms"]}
        _applying.add(key)
    try:
        return _ingest_once(payload, epoch, ffb, seq, rows)
    finally:
        with _lock:
            _applying.discard(key)
            _push_done_mono[0] = _now_mono()


#: (epoch, seq) pushes being applied right now (a resend of one of them is answered `in_progress`).
_applying: set = set()


#: When the last push finished being applied (monotonic). Seeded with the module's load: a fresh process counts its
#: push-idle time from its start, never "idle forever" before the forwarder's first push arrives.
_push_done_mono: list = [time.monotonic()]


def push_idle_s() -> float:
    """Seconds since a push was last being applied (0.0 while one is). The WAL checkpointer TRUNCATEs only after a long
    push-idle window (`bars_wal_checkpointer.TRUNCATE_IDLE_S`). Lock-free, like `push_in_flight`; never raises."""
    if _applying:
        return 0.0
    ts = [t for t in (_push_done_mono[0], _state.get("last_push_mono"), _s1.get("m1_last_push_mono")) if t is not None]
    return max(0.0, _now_mono() - max(ts)) if ts else 0.0


def push_in_flight() -> bool:
    """A push is being applied right now (`_applying`): background store writers that can wait give way to it (every
    bulk writer, `rth_write_budget.give_way_to_push`; the checkpoint already does, `_ckpt_due_in`).
    ⛔ LOCK-FREE (2026-12-17): it runs before a bulk writer's store write-lock acquisition, and a writer that holds
    `_lock` there would deadlock on itself; a set's truth is one atomic read (written only under `_lock`)."""
    return bool(_applying)


def _ingest_once(payload: dict, epoch, ffb, seq: int, rows: list) -> dict:
    # 1m: validated before the lock (the bulk of its work), applied inside it.
    parsed1 = _parse_m1(payload.get("m1")) if enabled1() else None
    global _restored
    with _lock:
        if epoch is not None and epoch != _state["epoch_ms"]:
            r, _restored = _restored, None
            same = r is not None and r["epoch_ms"] == epoch and r["first_full_bucket_ms"] is not None
            if same and _boundary_over(r):
                _adopt_restored_locked(r)
            else:
                if r is not None:
                    _gaps_from_restored_locked(r)
                # A missed start: pushes of this epoch were ACKNOWLEDGED by a process before this one (`acked`; an
                # older forwarder has none, and its seq was the acknowledged count + 1). A seq gap alone is harmless:
                # a seq names one payload, and an unacknowledged one never reached a store.
                missed = int(payload.get("acked") or 0) > 0 if "acked" in payload else seq > 1
                if same:
                    missed = missed and _now_wall() < r["first_full_bucket_ms"] / 1000.0 - RESYNC_SPARE_S
                    _log.info("[bars-live] same socket as before the restart, its boundary bucket was not over: %d tickers "
                              "are repaired again (%s)", len(r["covered"]), "resync" if missed else "no resync")
                if missed:
                    _state["resyncs_requested"] += 1
                    return {"accepted": 0, "resync": True, "epoch_ms": _state["epoch_ms"]}
                _begin_epoch_locked(epoch, ffb)
            _state["began_at"] = _now_wall()
        _state["last_push_mono"] = _now_mono()
        # (the 5m watermark, the PROOF, is set after this push's rows are written: below)
        w_epoch = _state["epoch_ms"]
        _state["pushes"] += 1
        min_ts = (_state["first_full_bucket_ms"] or 0) // 1000
        clean = []
        for r in rows:
            try:
                sym, ts, o, h, l, c, v = r
                sym = str(sym).upper()
                ts = int(ts)
            except Exception:
                continue
            if ts < min_ts:
                continue  # a bucket the stream does not fully own
            row = (sym, ts, float(o), float(h), float(l), float(c), int(v or 0))
            clean.append(row)
        # (review of #4433, F3) a row of a bucket OLDER than the ticker's newest written one: a late minute rebuilt it
        # (bars_live_ingest RETIRED_BUCKETS, or the bucket just before the newest, seconds late). Its derived 15m/30m/60m
        # are re-derived after the write where a stored derived bucket NEWER than the one containing it exists
        # (`_derived_stale_for`: the read path re-derives only from each tier's newest stored bucket onward).
        own5 = _own_last["5"]
        rewritten = [(r_[0], r_[1]) for r_ in clean if r_[1] < own5.get(r_[0], r_[1])]
        b0 = min_ts - BUCKET_S
        moved_b0 = set()
        for m in payload.get("minutes") or ():
            try:
                sym, mts, o, h, l, c, v = m
                sym = str(sym).upper()
                mts = int(mts)
            except Exception:
                continue
            if not (b0 <= mts < min_ts):
                continue
            _b0_stream.setdefault(sym, {})[mts] = (float(o), float(h), float(l), float(c), int(v or 0))
            _b0_ver[sym] = _b0_ver.get(sym, 0) + 1
            moved_b0.add(sym)
        # Only a ticker holding the provider's half of the boundary bucket is rebuilt: one
        # covered by a restored checkpoint has its boundary row on disk already (it is taken
        # over only once that bucket was over: `_boundary_over`), and the stream's minutes
        # alone would overwrite it with a partial bucket.
        rebuild = [s_ for s_ in moved_b0 if s_ in _covered5 and s_ in _b0_provider]
        m1_epoch = _state["epoch_ms"]
        m1_rows = _ingest_m1_locked(payload, parsed1) if enabled1() else None
    n = _write_rows("5", clean) if clean else 0
    if rebuild:
        n += _write_b0(rebuild, epoch)
    for sym_, ts_ in rewritten:
        if _derived_stale_for(sym_, ts_):
            _rederive_rewritten(sym_, ts_)
    _queue_late_repairs(payload.get("repair"), min_ts)
    with _lock:
        _state["rows_written"] += n
        # ⛔ Only now (this push's buckets are on disk) may the proof cover them (review of #2708, round 2): set before the
        # write, a read in between got `proven_through_s` (the roll) for rows not stored yet, and the 15m/30m/60m derived
        # from the 5m inherited it. The 1m watermark below follows the same rule.
        # ...and it only grows within the epoch (review of #2708, round 3): two pushes completing out of order (a slow
        # POST and its retry, concurrent request threads) must not move the proof back by a flush.
        if payload.get("watermark_ms") and _state["epoch_ms"] == w_epoch:
            held = _state["watermark_ms"] if _state["watermark_epoch"] == w_epoch else None
            _state["watermark_ms"] = max(held or 0, payload["watermark_ms"])
            _state["watermark_epoch"] = w_epoch
    n1 = None
    if m1_rows is not None:
        n1 = _write_m1(m1_rows, m1_epoch)
        with _lock:
            if _state["epoch_ms"] == m1_epoch:
                _s1["m1_rows_written"] += n1
                # Only now (the push's minutes are on disk) may the proof cover them.
                if payload.get("watermark_ms"):
                    _s1["m1_watermark_ms"] = payload["watermark_ms"]
    with _lock:
        if epoch is not None and _state["epoch_ms"] == w_epoch == epoch:
            done = _state.get("applied")
            _state["applied"] = (epoch, max(seq, done[1] if done and done[0] == epoch else 0))
            if _now_wall() >= min_ts + B0_OVER_S:
                _state["past_b0"] += 1
    _checkpoint_after_push()
    out = {"accepted": n, "epoch_ms": _state["epoch_ms"]}
    if n1 is not None:
        out["m1"] = n1
    return out


# ── 1m: the stream's minutes ──────────────────────────────────────────────────

def _in_eth(mts: int) -> bool:
    """`mts` lies in its ET day's extended session (04:00 to 20:00, 17:00 on an early
    close): the span the stored 1m series (the provider's) covers. A stream minute
    outside it is never written, so the stream adds no bar the provider path would not."""
    hit = _eth_minute.get(mts)
    if hit is None:
        try:
            from api.services.bars_fetch import _session_window
            lo, hi = _session_window(datetime.fromtimestamp(mts, _ET), "eth")
            hit = lo <= mts < hi
        except Exception:  # noqa: BLE001 — a real minute is never dropped for a clock fault
            hit = True
        if len(_eth_minute) > 4096:
            _eth_minute.clear()
        _eth_minute[mts] = hit
    return hit


def _remember1_locked(sym: str, mts: int, row: tuple) -> None:
    newest = _recent1_meta["newest"]
    if newest is not None and mts < newest - RECENT1_S:
        return  # older than the ring: the provider has it
    slot = _recent1.get(mts)
    if slot is None:
        slot = _recent1[mts] = {}
    if sym not in slot:
        _recent1_meta["n"] += 1
    slot[sym] = row  # a repeated minute replaces itself
    if newest is None or mts > newest:
        _recent1_meta["newest"] = mts


def _prune1_locked(floor: float = 0) -> None:
    """Bound the ring: whole minutes older than RECENT1_S (or than `floor`), then the oldest minutes
    until it holds at most RECENT1_MAX entries."""
    newest = _recent1_meta["newest"]
    if newest is None:
        return
    floor = max(floor, newest - RECENT1_S)
    for k in sorted(_recent1):
        if k >= floor and _recent1_meta["n"] <= RECENT1_MAX:
            break
        _recent1_meta["n"] -= len(_recent1.pop(k))


def _recent_rows1_locked(sym: str) -> list[tuple]:
    """`sym`'s stream minutes held in the ring, oldest first, as store rows."""
    return [(sym, mts) + slot[sym] for mts, slot in sorted(_recent1.items()) if sym in slot]


def _rows1_to_write_locked(sym: str, also=()) -> list[tuple]:
    """Those of them that belong into its 1m series: the ones THIS socket sent. ⛔ What an OLD one sent the store has had since, and a
    settle or a chart's answer may have put it right (a price taken back since came back with a ticker's first 1m chart after a new
    socket, and in the night with every one): of those only `also`, the ones a repair has asked the vendor for."""
    before = _recent1_meta["before"]
    return [r for r in _recent_rows1_locked(sym) if before is None or r[1] > before or r[1] in also]


def _parse_m1(m1) -> Optional[list]:
    """Validate a push's `m1` into (sym, minute_s, row) WITHOUT the state lock (it is
    the bulk of the work: ~30k entries in the flush after a busy minute). Minutes off
    the minute grid or outside the extended session are dropped. None = no `m1`."""
    if m1 is None:
        return None
    out = []
    for m in m1:
        try:
            sym, mts, o, h, l, c, v = m
            sym = sys.intern(str(sym).upper())
            mts = int(mts)
            row = (float(o), float(h), float(l), float(c), int(v or 0))
        except Exception:
            continue
        if mts % MINUTE_S or not _in_eth(mts):
            continue
        out.append((sym, mts, row))
    return out


def _ingest_m1_locked(payload: dict, parsed=False) -> Optional[list]:
    """The push's minutes (`m1`): every one into the ring; a COVERED ticker's are
    returned for writing. A push without `m1` means the forwarder is not carrying
    minutes, so nothing can stay covered. `parsed` = `_parse_m1(payload["m1"])` done
    before the lock (False: parse here)."""
    if parsed is False:
        parsed = _parse_m1(payload.get("m1"))
    if parsed is None:
        _s1["m1_last_push_mono"] = None   # not alive: no read queues a repair it cannot keep
        if _covered1:
            _s1["feed_lost"] += 1
            _log.warning("[bars-live] a push carried no 1m minutes; %d tickers uncovered",
                         len(_covered1))
            _uncover1_locked()
        return None
    _s1["m1_last_push_mono"] = _now_mono()
    _s1["m1_pushes"] += 1
    out = []
    for sym, mts, row in parsed:
        _remember1_locked(sym, mts, row)
        if sym in _covered1:
            out.append((sym, mts) + row)
        elif sym in _repairing1:
            _m1_ver[sym] = _m1_ver.get(sym, 0) + 1
    _prune1_locked()
    return out


#: ⭐ (2026-12-11) A PUSH WRITES ONLY THE COVERED MINUTES THE STORE DOES NOT ALREADY HOLD EXACTLY. The forwarder re-sends
#: EVERY minute of a dirty 5m bucket with each push (m1_rows: a minute lost or written over comes back with the next one),
#: so on production 2026-12-11 the push at a bucket's 4th minute wrote 7,766 1m rows (2.2 s), most of them identical to
#: what the previous pushes had written, and the 1m proof (`m1_watermark_ms`, set after the write) waited on all of them.
#: Now the push first READS the stored rows of its minutes (point lookups on the primary key, no write lock) and writes
#: only those that differ at the store's grain (`bars_fetch._px`) or are missing. The store itself is the record (review of
#: #4948: a cache of "what this tier wrote" missed deletes and rewrites by other writers): a refused row, a failed write, a
#: delete, another writer's change all read as different and are written, exactly as before. A read that fails writes
#: everything, as before. A skipped row is ON DISK as pushed, so it counts for the ticker's own proof (`_note_written`).
#: The 5m row (the bucket's whole OHLCV) is written on every push exactly as before.
M1_SAME_CHUNK = 400


def _stored_same1(rows: list) -> set:
    """(sym, minute_s) of `rows` the store already holds exactly (OHLCV at the store's grain). Empty on any failure."""
    from api.services import bars_sqlite
    from api.services.bars_fetch import _px
    want: dict = {}
    for sym, mts, o, h, l, c, v in rows:
        want[(sym, int(mts))] = (_px(o), _px(h), _px(l), _px(c), int(v or 0))
    if not want:
        return set()
    try:
        syms = sorted({k[0] for k in want})
        tss = sorted({k[1] for k in want})
        conn = bars_sqlite._conn()
        same = set()
        tq = ",".join("?" * len(tss))
        for i in range(0, len(syms), M1_SAME_CHUNK):
            part = syms[i:i + M1_SAME_CHUNK]
            q = (f"SELECT ticker, ts, o, h, l, c, v FROM ohlcv WHERE tf='1' AND ticker IN ({','.join('?' * len(part))}) "
                 f"AND ts IN ({tq})")
            for t, ts, o, h, l, c, v in conn.execute(q, (*part, *tss)):
                k = (t, int(ts))
                w = want.get(k)
                if w is not None and w == (o, h, l, c, int(v or 0)):
                    same.add(k)
        return same
    except Exception as e:  # noqa: BLE001 - never a reason to skip a write
        _s1["m1_same_read_failed"] = _s1.get("m1_same_read_failed", 0) + 1
        _log.debug("[bars-live] 1m stored-row read failed, writing every minute: %s", e)
        return set()


def _write_m1(rows: list, epoch) -> int:
    """A push's covered minutes, one transaction (`put_bars_many`: the impossible-bar
    gate applies), serialised with the repairs' overlays. Minutes the store already holds exactly are not written again
    (`_stored_same1`)."""
    if not rows:
        return 0
    with _m1_write_lock:
        with _lock:
            if _state["epoch_ms"] != epoch:
                return 0
        same = _stored_same1(rows)
        todo = [r for r in rows if (r[0], int(r[1])) not in same] if same else rows
        refused: set = set()
        n = _write_rows("1", todo, refused_out=refused) if todo else 0
        if same:
            # ⛔ (re-review of #4948) only AFTER the rest was written, and never for a ticker the store refused a row of
            # now: its stored later minute must not prove it past the refused one (None in `refused`: the store could
            # not name them, so no skipped row vouches for anything)
            if None not in refused:
                _note_written("1", [r for r in rows if (r[0], int(r[1])) in same and r[0] not in refused])
            with _lock:
                _s1["m1_unchanged"] += len(same)
        return n


def _rewrite1(sym: str, epoch, also=()) -> int:
    """Write the minutes the ring holds for `sym` (`_rows1_to_write_locked`; snapshot and write under the 1m
    write lock, so a later snapshot always lands later)."""
    with _m1_write_lock:
        with _lock:
            if _state["epoch_ms"] != epoch:
                return 0
            rows = _rows1_to_write_locked(sym, also)
        return _write_rows("1", rows) if rows else 0


def _uncover1_locked() -> None:
    """Every 1m-covered ticker stops being covered (new socket, or the minutes stopped):
    each notes where its series may have stopped being complete and is queued again,
    so its repair is one small refetch."""
    wm = _s1["m1_watermark_ms"] or _state["watermark_ms"]
    if wm and _covered1:
        stop = (int(wm) // 1000) // BUCKET_S * BUCKET_S
        for sym in _covered1:
            prev = _gap1_from.get(sym)
            _gap1_from[sym] = stop if prev is None else min(prev, stop)
    again = _covered1 | _repairing1
    _covered1.clear()
    _coverage_removed()
    _s1["m1_watermark_ms"] = None
    for sym in sorted(again):
        if sym not in _queued1:
            _queued1.add(sym)
            _recover1.append(sym)
    if again:
        _m1_wakeup.set()


#: A push applied this long after the boundary bucket's end counts for its being over (`_boundary_over`).
B0_OVER_S = 60.0
#: A resync begins the forwarder's next epoch at the bucket running when the ANSWER gets there. It brings every minute of
#: this epoch's boundary bucket again only while that one still runs, so with less than this left of it none is asked for.
RESYNC_SPARE_S = 20.0


def _boundary_over(r: dict) -> bool:
    """Was the boundary bucket of this checkpoint's epoch over, every minute of it applied, when the checkpoint was saved?

    ⛔ (2026-12-31, 12:20 ET) The feed and this tier were replaced in the same minute. The old process had begun the feed's
    new epoch, repaired its first 11 tickers (the members' list: the names looked at most) and saved them as covered while
    the 12:20 candle was two minutes old. The new process took them over. A boundary row is rebuilt from the stream's
    minutes only where the provider's half of it is held (`_b0_provider`), which no checkpoint carries: the 12:20 candle of
    exactly those names kept two of its five minutes for the rest of the session, a hole in every 5m chart opened after it,
    and the 15m, 30m and 60m candles over it lacked the volume.

    Over is proven by a minute of a later bucket (`watermark_ms` comes only with a push that carried every dirty row). In a
    night or on a holiday none comes, so two pushes applied B0_OVER_S or more after its end prove it too (`b0_over`). ⛔ One
    does not: the forwarder sends one push at a time and sends it again as it was BUILT until it is acknowledged, so the
    first may be older than the bucket's last minutes; the second was built after it, and every push carries all of them."""
    return bool(r.get("b0_over")) or int(r.get("watermark_ms") or 0) >= int(r["first_full_bucket_ms"])


def _adopt_restored_locked(r: dict) -> None:
    """The socket outlived this process: what it covered before the restart is covered."""
    _state["epoch_ms"] = r["epoch_ms"]
    _state["past_b0"] = 2                       # (`_boundary_over`: known, whatever this process is saved with first)
    _state["first_full_bucket_ms"] = r["first_full_bucket_ms"]
    _state["watermark_ms"] = r["watermark_ms"]
    _state["watermark_epoch"] = r["epoch_ms"]   # (the restored proof belongs to this epoch: later pushes only grow it)
    for sym in r["covered"]:
        if sym not in _gap_from:                # (else: covered, but for a minute it still waited for: repaired from there)
            _covered5.add(sym)
        elif not r["watermark_ms"]:
            _gap_unseen.add(sym)                # (no live minute stands behind that start either)
    # 1m likewise: every acknowledged push's minutes were committed before its ack.
    if enabled1():
        for sym in r.get("covered1") or ():
            if sym not in _gap1_from:
                _covered1.add(sym)
            elif sym not in _queued1:
                _queued1.add(sym)
                _recover1.append(sym)
                _m1_wakeup.set()                    # (or it waits for the loop's own turn, up to a minute)
    _ckpt["adopted"] = len(_covered5)
    _log.info("[bars-live] same socket as before the restart: %d tickers covered again "
              "from the checkpoint", len(_covered5))
    _backfill_wakeup.set()


def _gaps_from_restored_locked(r: dict) -> None:
    """The socket changed too: each ticker the checkpoint covered repairs from where that
    feed stopped (or in full, when that is older than BACKFILL_DAYS)."""
    if enabled1():
        _gaps1_from_restored_locked(r)
    # (no minute known: a covered ticker was repaired up to that epoch's boundary bucket. `_gap_unseen`)
    wm = r.get("watermark_ms") or (r.get("first_full_bucket_ms") or 0) - BUCKET_S * 1000
    if wm <= 0:
        return
    stop = (int(wm) // 1000) // BUCKET_S * BUCKET_S
    if stop < int(time.time()) - BACKFILL_DAYS * 86400:
        return
    for sym in r["covered"]:
        prev = _gap_from.get(sym)
        _gap_from[sym] = stop if prev is None else min(prev, stop)
    if not r.get("watermark_ms"):
        _gap_unseen.update(r["covered"])


def _gaps1_from_restored_locked(r: dict) -> None:
    """1m: each ticker the checkpoint covered notes where that feed stopped and is queued
    for its (small) repair: it was covered because a member read it."""
    cov1 = r.get("covered1") or ()
    wm = r.get("wm1") or r.get("watermark_ms")
    if wm:
        stop = (int(wm) // 1000) // BUCKET_S * BUCKET_S
        for sym in cov1:
            prev = _gap1_from.get(sym)
            _gap1_from[sym] = stop if prev is None else min(prev, stop)
    for sym in sorted(cov1):
        if sym not in _queued1:
            _queued1.add(sym)
            _recover1.append(sym)


# -- coverage checkpoint (survives a restart of this tier) --------------------

_CKPT_DDL = ("CREATE TABLE IF NOT EXISTS live_cov_ckpt("
             "id INTEGER PRIMARY KEY CHECK (id = 1), saved_at REAL NOT NULL, body TEXT NOT NULL)")


def _with_noted_locked(gap_from: dict, covered: set) -> dict:
    """The gaps to save: a ticker with a minute still to be asked for again (`_again_at`) has one from that minute's candle
    on, also when it is covered, so a process that takes over now repairs it from there. (One that is neither covered nor has
    a gap is repaired in full.)"""
    out = dict(gap_from)
    for sym, m in _again_at:
        if sym in covered or sym in gap_from:
            out[sym] = min(out.get(sym, m), m // BUCKET_S * BUCKET_S)
    return out


def _checkpoint_body_locked() -> Optional[dict]:
    if _state["epoch_ms"] is None:
        return None
    gaps: dict[str, list[str]] = {}
    for sym, g in _with_noted_locked(_gap_from, _covered5).items():
        gaps.setdefault(str(g), []).append(sym)
    body = {"v": 1, "epoch_ms": _state["epoch_ms"],
            "first_full_bucket_ms": _state["first_full_bucket_ms"],
            "watermark_ms": _state["watermark_ms"], "covered": sorted(_covered5),
            "b0_over": _state["past_b0"] >= 2,
            "gaps": gaps, "unseen": sorted(_gap_unseen), "complete": sorted(_history5_complete)}
    if enabled1():
        # Additive fields, same `v`: a body without them (older, or 1m off) still loads.
        gaps1: dict[str, list[str]] = {}
        for sym, g in _with_noted_locked(_gap1_from, _covered1).items():
            gaps1.setdefault(str(g), []).append(sym)
        body.update({"covered1": sorted(_covered1), "gaps1": gaps1,
                     "complete1": sorted(_history1_complete), "wm1": _s1["m1_watermark_ms"]})
    return body


# ⛔ (2026-12-11) THE CHECKPOINT NEVER RUNS INSIDE A PUSH. It ran at the end of every push request (throttled to
# CKPT_EVERY_S), so the push's answer, and the forwarder's next push, waited on its commit: on production 2026-12-11 one
# commit held the store's write lock 11.3 s (NFG) and a push behind it answered 503 after 15 s (EQNR). Now the push only
# wakes the saver thread (`_ckpt_loop`, started by `start()`), which saves at most every CKPT_EVERY_S, never while a push is
# being applied (`_applying`: so the body is still taken between pushes, after the last one's rows were committed) and
# only from CKPT_MINUTE_FROM_S to CKPT_MINUTE_TO_S past each minute, away from the burst of pushes that follows a minute's
# close. ⛔ A crash before a save loses nothing: every acknowledged push was committed before its answer; an older
# checkpoint only covers fewer tickers (repaired from where it stopped) and a proof that is behind, never ahead.
# Without the saver (a process that never called `start()`, the tests) a push saves inline, as before.
# ⛔⛔ (review of #4948) A SAVED BODY NEVER PREDATES A COVERAGE REMOVAL IT COULD OUTLIVE. The body is taken under `_lock`
# and committed after the store's write lock, which can be held for seconds: a push that uncovers meanwhile (a feed lost,
# a new epoch) would otherwise see its removal overwritten on disk by the older body, and a restart on the same socket
# would re-cover tickers whose minutes were never written. So every removal bumps `_cov["gen"]` (`_coverage_removed`);
# a save re-checks it once it HOLDS the write lock and re-takes the body if it moved; a removal that lands during the
# commit itself leaves `saved_gen` behind, which makes the next save due at once (no CKPT_EVERY_S, no quiet window).
# All saves (the saver, the inline one, the repair passes' forced ones) run one at a time (`_ckpt_save_lock`).
CKPT_MINUTE_FROM_S = float(os.environ.get("BARS_LIVE_CKPT_MINUTE_FROM_S", "10"))
CKPT_MINUTE_TO_S = float(os.environ.get("BARS_LIVE_CKPT_MINUTE_TO_S", "50"))
#: A push being applied defers the save this long before it looks again.
CKPT_BUSY_RETRY_S = 0.2
_ckpt_wake = threading.Event()
_ckpt_worker: dict = {"thread": None, "gen": 0}
#: `gen`: bumped by every coverage removal; `saved_gen`: the gen of the newest body committed.
_cov = {"gen": 0, "saved_gen": None}
_ckpt_save_lock = threading.Lock()
#: Times a save re-takes a body that moved under it before it gives up (the next one is due at once).
CKPT_RETAKE_MAX = 5


def _coverage_removed() -> None:
    """(under `_lock`) Coverage shrank: a body taken before now must not be committed, and a save is due at once."""
    _cov["gen"] += 1
    _ckpt_wake.set()


def _ckpt_behind() -> bool:
    """Coverage shrank since the newest committed body. Before this process's first save, any removal counts (re-review
    of #4948: the PREVIOUS process's checkpoint is what is on disk, and it may over-cover)."""
    saved = _cov["saved_gen"]
    return _cov["gen"] > 0 if saved is None else saved != _cov["gen"]


def _checkpoint_after_push() -> None:
    t = _ckpt_worker["thread"]
    if t is not None and t.is_alive():
        _ckpt_wake.set()
    else:
        save_checkpoint()


def _ckpt_due_in(now_mono: Optional[float] = None, now_wall: Optional[float] = None) -> float:
    """Seconds until the saver may save (0 = now): CKPT_EVERY_S since the last save, no push being applied, and inside
    the minute's quiet part."""
    now_mono = _now_mono() if now_mono is None else now_mono
    now_wall = _now_wall() if now_wall is None else now_wall
    last = _ckpt["last_mono"]
    wait = 0.0 if last is None else CKPT_EVERY_S - (now_mono - last)
    sec = now_wall % 60.0
    if not (CKPT_MINUTE_FROM_S <= sec < CKPT_MINUTE_TO_S):
        wait = max(wait, (CKPT_MINUTE_FROM_S - sec) % 60.0)
    if _ckpt_behind():
        wait = 0.0          # coverage shrank since the last save: what is on disk over-covers, save now
    # (advisory: a push may start right after this look; the save's own re-check under the write lock is the guarantee)
    with _lock:
        busy = bool(_applying)
    if busy:
        wait = max(wait, CKPT_BUSY_RETRY_S)
    return max(0.0, wait)


def _ckpt_loop(gen: int) -> None:
    while _ckpt_worker["gen"] == gen:   # (a new generation, `_reset_for_tests`, ends this one)
        _ckpt_wake.wait()
        if _ckpt_worker["gen"] != gen:
            return
        try:
            due = _ckpt_due_in()
            if due > 0:
                time.sleep(min(due, 60.0))
                continue
            _ckpt_wake.clear()
            save_checkpoint()
        except Exception as e:  # noqa: BLE001 - the saver must outlive any one failure
            _log.warning("[bars-live] checkpoint saver: %s", e)
            time.sleep(1.0)


def _start_ckpt_saver() -> None:
    t = _ckpt_worker["thread"]
    if t is None or not t.is_alive():
        t = threading.Thread(target=_cpu_pin.bg(_ckpt_loop), args=(_ckpt_worker["gen"],), daemon=True,
                             name="bars-live-ckpt")
        _ckpt_worker["thread"] = t
        t.start()


def save_checkpoint(force: bool = False) -> bool:
    """Write the coverage checkpoint, at most every CKPT_EVERY_S unless `force` or coverage shrank since the last save.
    Taken under the state lock, so every ticker it calls covered has its series on disk through the watermark it records
    (both are set only after their rows were committed), and committed only if no coverage was removed since it was
    taken (re-checked holding the write lock; see `_cov`)."""
    if not enabled():
        return False
    with _ckpt_save_lock:
        now = _now_mono()
        last = _ckpt["last_mono"]
        if not force and last is not None and now - last < CKPT_EVERY_S and not _ckpt_behind():
            return False
        _ckpt["last_mono"] = now
        from api.services import bars_sqlite
        for _try in range(CKPT_RETAKE_MAX):
            with _lock:
                body = _checkpoint_body_locked()
                gen = _cov["gen"]
            if body is None:
                return False
            try:
                _ph = bars_sqlite.WritePhases("save_checkpoint")
                with bars_sqlite._WRITE_LOCK:
                    _ph.mark("lock")
                    if _cov["gen"] != gen:
                        continue        # coverage shrank while this waited for the lock: take the body again
                    c = bars_sqlite._conn()
                    c.execute(_CKPT_DDL)
                    _ph.mark("ddl")
                    c.execute("INSERT OR REPLACE INTO live_cov_ckpt(id, saved_at, body) VALUES (1, ?, ?)",
                              (time.time(), json.dumps(body, separators=(",", ":"))))
                    _ph.mark("insert")
                    c.commit()
                    _ph.mark("commit")
                _ph.done()
                _cov["saved_gen"] = gen
                _ckpt["saves"] += 1
                return True
            except Exception as e:  # noqa: BLE001
                _ckpt["save_errors"] += 1
                _log.warning("[bars-live] checkpoint save failed: %s", e)
                return False
        _ckpt["save_retakes_exhausted"] = _ckpt.get("save_retakes_exhausted", 0) + 1
        return False


def load_checkpoint() -> int:
    """Read the checkpoint at boot. Returns how many tickers it named."""
    global _restored
    from api.services import bars_sqlite
    try:
        row = bars_sqlite._conn().execute(
            "SELECT saved_at, body FROM live_cov_ckpt WHERE id = 1").fetchone()
    except Exception:
        return 0  # no table: a fresh or replaced database
    if not row:
        return 0
    try:
        saved_at, body = float(row[0]), json.loads(row[1])
        if body.get("v") != 1:
            return 0
    except Exception:  # noqa: BLE001
        return 0
    floor = int(time.time()) - BACKFILL_DAYS * 86400
    if saved_at < floor:
        return 0
    n = 0
    with _lock:
        for g, syms in (body.get("gaps") or {}).items():
            g = int(g)
            if g < floor:
                continue  # older than the backfill window: a full repair instead
            for sym in syms:
                prev = _gap_from.get(sym)
                _gap_from[sym] = g if prev is None else min(prev, g)
                n += 1
        _gap_unseen.update(s_ for s_ in body.get("unseen") or () if s_ in _gap_from)    # (an older body has none)
        _history5_complete.update(body.get("complete") or ())
        covered = set(body.get("covered") or ())
        n += len(covered)
        _restored = {"epoch_ms": body.get("epoch_ms"),
                     "first_full_bucket_ms": body.get("first_full_bucket_ms"),
                     "b0_over": bool(body.get("b0_over")),
                     "watermark_ms": body.get("watermark_ms"), "covered": covered}
        if enabled1():
            # 1m fields are optional: an older body (or one saved with 1m off) has none.
            floor1 = int(time.time()) - DEPTH1_DAYS * 86400
            for g, syms in (body.get("gaps1") or {}).items():
                g = int(g)
                if g < floor1:
                    continue  # the repair then refetches from the stored tail
                for sym in syms:
                    prev = _gap1_from.get(sym)
                    _gap1_from[sym] = g if prev is None else min(prev, g)
                    n += 1
            _history1_complete.update(body.get("complete1") or ())
            covered1 = set(body.get("covered1") or ())
            n += len(covered1)
            _restored["covered1"] = covered1
            _restored["wm1"] = body.get("wm1")
    _ckpt["loaded"] = {"tickers": n, "age_s": round(time.time() - saved_at, 1)}
    _log.info("[bars-live] coverage checkpoint read: %d covered, %d awaiting repair, %.0fs old",
              len(covered), n - len(covered), time.time() - saved_at)
    return n


def _begin_epoch_locked(epoch: int, ffb: Optional[int]) -> None:
    """A new socket (or a resync). Every ticker covered so far keeps a note of where
    its series may have stopped being complete, so its repair is a small refetch."""
    # (no minute known, in a night, on a weekend or a holiday: a covered ticker was repaired up to the boundary bucket of the
    # epoch that ends here, as in `_gaps_from_restored_locked`. It had no note then and was repaired in full, 14 days of every
    # ticker: 2027-01-02 01:21Z, 3,957 of them in 209 s where a pass over the gap takes 20 to 60)
    wm = _state["watermark_ms"] or (_state["first_full_bucket_ms"] or 0) - BUCKET_S * 1000
    if wm > 0 and _covered5:
        stop = (int(wm) // 1000) // BUCKET_S * BUCKET_S
        for sym in _covered5:
            prev = _gap_from.get(sym)
            _gap_from[sym] = stop if prev is None else min(prev, stop)
        if not _state["watermark_ms"]:
            _gap_unseen.update(_covered5)
    _state["epoch_ms"] = epoch
    _state["first_full_bucket_ms"] = ffb
    _state["past_b0"] = 0
    _covered5.clear()
    _coverage_removed()
    _b0_stream.clear()
    _b0_provider.clear()
    _b0_ver.clear()
    # ⭐ (2027-01-01) THE MINUTES THE OLD SOCKET SENT STAY (`_recent1`): each is a whole minute, whatever came after it. They
    # were dropped here, and the vendor's answer that took their place may not have the newest one yet (`READ_AGAIN_S`):
    # the boundary bucket lacked a minute this process had been sent. ⛔ Not those from long before this one: after the day's last
    # minute no newer one pushes them out, and in the night the vendor has had its last word on each of them long ago.
    if READ_AGAIN_S <= 0:                          # switched off: as it was
        _recent1.clear()
        _recent1_meta.update(n=0, newest=None)
    _prune1_locked(epoch / 1000 - RECENT1_S - MINUTE_S)
    _recent1_meta["before"] = _recent1_meta["newest"]
    b0 = (ffb or 0) // 1000 - BUCKET_S
    for m in range(b0, b0 + BUCKET_S, MINUTE_S):
        for sym, row in (_recent1.get(m) or {}).items():
            _b0_stream.setdefault(sym, {})[m] = row
    _urgent.clear()
    _urgent_set.clear()
    # 1m: the new socket may have missed minutes, so nothing stays covered; each ticker
    # covered so far is re-queued for a small repair from where its feed stopped.
    _uncover1_locked()
    _m1_ver.clear()
    _retry1_after.clear()
    _backfill_wakeup.set()


def _of_minutes(mins: dict) -> tuple:
    """(o, h, l, c, v) of one candle out of its minutes, {minute_s: (o, h, l, c, v)}."""
    ordered = [mins[t] for t in sorted(mins)]
    return (ordered[0][0], max(r[1] for r in ordered), min(r[2] for r in ordered), ordered[-1][3],
            sum(r[4] for r in ordered))


def _b0_mins(sym: str, b0: int) -> dict:
    """The boundary bucket's minutes: the stream's minute wins over the provider's."""
    mins = {**(_b0_provider.get(sym) or {}), **(_b0_stream.get(sym) or {})}
    return {t: r for t, r in mins.items() if b0 <= t < b0 + BUCKET_S}


def b0_row(sym: str, b0: int) -> Optional[tuple]:
    """The boundary bucket from its minutes."""
    mins = _b0_mins(sym, b0)
    return (sym, b0) + _of_minutes(mins) if mins else None


def _b0_stays(sym: str, b0: int, mins: dict, again: Optional[int] = None) -> bool:
    """Does the stored boundary candle stay as it is, where a repair would write it from `mins`? It does while a minute of it
    is still to be asked for again (`_again_at`) and it has more (`_has_more`): a process before this one wrote it with that
    minute. `again`: the minute asked for just now; then also where the stored one is that candle already."""
    with _lock:
        unread = [m for m in range(b0, b0 + BUCKET_S, MINUTE_S) if m != again and (sym, m) in _again_at]
    old = _stored_rows(sym, "5", b0, b0 + BUCKET_S).get(b0) if unread or again is not None else None
    if old is None or None in old[1:5]:
        return False
    return (again is not None and _same_exact(dict(zip("ohlcv", _of_minutes(mins))), old)
            or bool(unread) and _has_more(old, b0, mins, unread))


def _write_b0(syms: Iterable[str], epoch, again: Optional[int] = None) -> int:
    """The boundary candle of `syms`, from its minutes. `again`: a repair's write, for that minute (`_b0_stays`)."""
    with _b0_write_lock:
        with _lock:
            if _state["epoch_ms"] != epoch or _state["first_full_bucket_ms"] is None:
                return 0
            b0 = _state["first_full_bucket_ms"] // 1000 - BUCKET_S
            known = [(s_, m) for s_ in syms if (m := _b0_mins(s_, b0))]
        rows = [(s_, b0) + _of_minutes(m) for s_, m in known if again is None or not _b0_stays(s_, b0, m, again)]
        return _write_rows("5", rows) if rows else 0


# ── LATE MINUTES (review of #4433): a rebuilt bucket's derived tiers, and same-day repair of one the stream cannot rebuild ──
#: (F2) The forwarder asks for a bucket it could not rebuild (a late minute older than its retired window: `repair` in
#: the push). It is re-read from the vendor through the premarket re-heal's own path (`_reheal_one`: the vendor's 5m,
#: material differences only, undo-logged, paced by the settle's token bucket), on one worker thread, so the bar heals
#: within minutes instead of at the night's settle. Bounded and deduped.
LATE_REPAIR_MAX = 5000
_late_q: list = []
_late_q_set: set = set()
_late_q_lock = threading.Lock()
_late_wake = threading.Event()
_late_worker: dict = {"thread": None}
_late_fix = {"queued": 0, "repaired": 0, "unchanged": 0, "failed": 0, "dropped": 0, "refused": 0, "rederived": 0}


def _rederive_rewritten(sym: str, ts: int) -> int:
    """(F3) A 5m bucket OLDER than the derived tiers' newest was rewritten: the read path derives 15m/30m/60m only from
    each tier's newest stored bucket onward, so the stored derived buckets that CONTAIN it are re-derived here from the
    stored 5m (`_settle_rederive`: only series the store holds, material differences only). Never raises."""
    try:
        d, _held, _clean = _settle_rederive(sym, int(ts), int(ts) + BUCKET_S, _now_wall())
    except Exception as e:  # noqa: BLE001 - the 5m write stands; the night's settle re-derives the day
        _log.warning("[bars-live] re-derive after a rebuilt bucket %s %s failed: %s", sym, ts, e)
        return 0
    if d:
        with _lock:
            _late_fix["rederived"] += d
    return d


def _derived_stale_for(sym: str, ts: int) -> bool:
    """(F3) Would the read path leave a derived bucket containing 5m `ts` as it is? True when, for any of 15m/30m/60m,
    the NEWEST STORED bucket of that tier is newer than the one containing `ts` (the read derives only from the newest
    stored bucket onward). Never raises (unreadable: True, the re-derive itself decides)."""
    from api.services import bars_fetch, bars_sqlite
    try:
        for tf in ("15", "30", "60"):
            last = bars_sqlite.get_last_ts(sym, tf)
            if last is not None and bars_fetch._derived_bucket_start(tf, int(ts)) < int(last):
                return True
        return False
    except Exception:  # noqa: BLE001
        return True


def _queue_late_repairs(asks, min_ts: int) -> None:
    """(F2) The push's repair asks: buckets of this epoch the stream owns, on the 5m grid; queued once each."""
    if not asks:
        return
    added = False
    with _late_q_lock:
        for a in asks:
            try:
                sym, ts = str(a[0]).upper(), int(a[1])
            except Exception:  # noqa: BLE001
                _late_fix["refused"] += 1
                continue
            if ts < min_ts or ts % BUCKET_S or not sym:
                _late_fix["refused"] += 1
                continue
            if (sym, ts) in _late_q_set:
                continue
            if len(_late_q) >= LATE_REPAIR_MAX:
                _late_fix["dropped"] += 1
                continue
            _late_q.append((sym, ts))
            _late_q_set.add((sym, ts))
            _late_fix["queued"] += 1
            added = True
        if added and LATE_REPAIR_THREAD and (_late_worker["thread"] is None or not _late_worker["thread"].is_alive()):
            t = threading.Thread(target=_cpu_pin.bg(_late_repair_loop), daemon=True, name="bars-live-late-repair")
            _late_worker["thread"] = t
            t.start()
    if added:
        _late_wake.set()


#: (tests) False: no worker thread is started; `late_repair_drain()` runs the queue on the caller's thread.
LATE_REPAIR_THREAD = True


def late_repair_one(sym: str, ts: int) -> dict:
    """(F2) Re-read one 5m bucket from the vendor and write it if it differs materially (`_reheal_one`), then re-derive
    the derived buckets containing it (`_rederive_rewritten`: the re-heal re-derives only buckets that END by its
    range)."""
    out = _reheal_one(sym, "5", int(ts), int(ts) + BUCKET_S)
    if out.get("replaced"):
        _rederive_rewritten(sym, ts)
    return out


def _late_repair_next():
    with _late_q_lock:
        item = _late_q.pop(0) if _late_q else None
        if item is not None:
            _late_q_set.discard(item)
    return item


def _late_repair_run(item) -> None:
    try:
        out = late_repair_one(*item)
        key = "repaired" if out.get("replaced") else "unchanged"
    except Exception as e:  # noqa: BLE001 - one bucket's failure never stops the queue
        key = "failed"
        from api.services.log_redaction import redact
        _log.warning("[bars-live] late repair %s %s failed: %s", item[0], item[1], redact(str(e)))
    with _lock:
        _late_fix[key] += 1


def late_repair_drain() -> int:
    """Run every queued repair on this thread (tests, and an operator's manual drain). Returns how many ran."""
    n = 0
    while True:
        item = _late_repair_next()
        if item is None:
            return n
        _late_repair_run(item)
        n += 1


def _late_repair_loop() -> None:
    while True:
        item = _late_repair_next()
        if item is None:
            _late_wake.clear()
            if not _late_wake.wait(60):
                with _late_q_lock:
                    if not _late_q:
                        _late_worker["thread"] = None
                        return
            continue
        _late_repair_run(item)


def _write_rows(tf: str, rows: list[tuple], refused_out: Optional[set] = None) -> int:
    """One transaction for the whole batch, through the store's own write path so the
    impossible-bar gate still applies. `refused_out` gets the tickers the store refused a row of (None in it: the store
    could not name them and took fewer rows than given)."""
    from api.services import bars_sqlite
    from api.services.bars_fetch import _px
    by_sym: dict[str, list[dict]] = {}
    for sym, ts, o, h, l, c, v in rows:
        # ⛔ (2026-12-10, the ticker sweep) EVERY LIVE ROW AT THE STORE'S GRAIN (`bars_fetch.PRICE_DP`), as every provider
        # row is. The feed's price went in as received (28.836561), so the served candle differed from the device's own
        # (28.8366: app/src/data/deviceStore/price.js mirrors this grain) and the chart redrew it after the first paint.
        by_sym.setdefault(sym, []).append({"t": ts, "o": _px(o), "h": _px(h), "l": _px(l), "c": _px(c), "v": v})
    # ⛔ A row the store refused (the impossible-bar gate) must never be vouched for by the per-ticker proof, and ONE
    # refused ticker must not cost the others theirs (review of #2738: a 1m push is the covered universe in one batch;
    # skipping the whole batch put every liquid name on the 30 s floor). The store names the refused tickers; a store
    # that cannot (a double without `rejected_out`) proves the batch only when it took it whole.
    put = bars_sqlite.put_bars_many
    if _names_refused(put):
        refused: set = set()
        n = put(tf, by_sym, rejected_out=refused)
        if refused:
            with _lock:
                _late["refused_tickers"] += len(refused)
        _note_written(tf, rows, skip=refused)
        if refused_out is not None:
            refused_out.update(refused)
        return n
    n = put(tf, by_sym)
    try:
        if int(n or 0) >= len(rows):
            _note_written(tf, rows)
        else:
            with _lock:
                _late["unnamed_batches"] += 1
            if refused_out is not None:
                refused_out.add(None)
    except (TypeError, ValueError):
        if refused_out is not None:
            refused_out.add(None)
    return n


_NAMES_REFUSED: dict = {}


def _names_refused(fn) -> bool:
    """Does this `put_bars_many` take `rejected_out` (the real store does; a test double may not)?"""
    hit = _NAMES_REFUSED.get(fn)
    if hit is None:
        try:
            import inspect
            hit = "rejected_out" in inspect.signature(fn).parameters
        except (TypeError, ValueError):
            hit = False
        if len(_NAMES_REFUSED) > 64:
            _NAMES_REFUSED.clear()
        _NAMES_REFUSED[fn] = hit
    return hit


# ── SELF-CHECK: no finished 5m candle stays poorer than its own minutes ───────────────────────────────────────
#: ⭐ (2026-12-31, 12:20 ET) For eleven names, the ones looked at most, the store kept a 5m candle with two of its five
#: minutes for the rest of the session. That way in is closed (`_boundary_over`). This looks at the RESULT, whatever the
#: way in: SELF_CHECK_AFTER_S after a candle ended, every covered ticker's stored row is held against the minutes the
#: stream sent of it (`_recent1`), and once more with the next candle (a repair may have written it only since). A candle
#: holds all its minutes, so however FEW of them this process knows, each says something (`_poorer`), and a minute it does
#: not know is never a false alarm. One that is poorer is put together again from its minutes (`_heal5`). Nothing else
#: mends it on the same day: the late repairs and the re-heal leave the last 15 minutes alone, the settle comes at night.
SELF_CHECK_AFTER_S = 45.0
#: A push writes its candles a moment after its minutes: one that looks poorer is looked at again before anything is done.
SELF_CHECK_AGAIN_S = 4.0
#: A look puts at most this many together again, the members' own list first, and begins none after this many seconds: each
#: costs one vendor call, and more of them is not single candles but something larger. The line says how many there were.
SELF_CHECK_MAX = 200
SELF_CHECK_MAX_S = 200.0
_self_chk = {"looks": 0, "candles": 0, "poorer": 0, "healed": 0, "left": 0, "failed": 0, "last": None}


def self_check_mode() -> str:
    """BARS_LIVE_SELF_CHECK: '1' looks and mends; 'dry' (the default) looks, judges and says it, and writes nothing; '0'
    does not look."""
    v = (os.environ.get("BARS_LIVE_SELF_CHECK") or "").strip().lower()
    return v if v in ("0", "1") else "dry"


def _minutes_of(ts: int, only=None, covered: bool = True) -> dict:
    """{sym: {minute_s: (o, h, l, c, v)}}: what the stream sent of the candle at `ts`, for covered tickers (of `only`);
    `covered` False: whether their repair is done or not."""
    with _lock:                                     # (held for the copies alone: a minute is ~10k tickers)
        slots = [(m, dict(s_) if only is None else {k: s_[k] for k in only if k in s_})
                 for m in range(ts, ts + BUCKET_S, MINUTE_S) for s_ in (_recent1.get(m) or {},)]
    out: dict = {}
    for m, slot in slots:
        for sym, row in slot.items():
            if sym in _covered5 or not covered:
                out.setdefault(sym, {})[m] = row
    return out


def _poorer(r, ts: int, mins: dict, exact: bool = False) -> str:
    """What the stored candle `r` (ts, o, h, l, c, v) at `ts` lacks of these minutes of it: some of "ohlcv", "-" where there
    is no candle, "" for nothing. None of its minutes is higher than its high or lower than its low, and they do not add up
    to more than its volume (the settle's tolerance); its FIRST minute opens where it opens and its LAST one closes where it
    closes, which is asked only of the minutes that are the first and the last: of a thin name, or with a gap in the
    stream, the last one known is not where it ends. `exact` True: no tolerance."""
    from api.services.bars_fetch import same_price
    if r is None or None in r[1:5]:
        return "-"
    o, h, l, c, v = _of_minutes(mins)
    return "".join(k for k, lacks in (
        ("o", ts in mins and not same_price(o, r[1])),
        ("h", h > r[2] and not same_price(h, r[2])),
        ("l", l < r[3] and not same_price(l, r[3])),
        ("c", ts + BUCKET_S - MINUTE_S in mins and not same_price(c, r[4])),
        ("v", v - int(r[5] or 0) > (0 if exact else max(SETTLE_VOL_REL * v, SETTLE_VOL_ABS)))) if lacks)


def _poorer_at(ts: int, only=None) -> tuple[int, dict]:
    """(how many candles at `ts` were looked at, {sym: what its stored one lacks})."""
    from api.services import bars_sqlite
    mins = _minutes_of(ts, only)
    syms, stored = sorted(mins), {}
    conn = bars_sqlite._conn()
    for i in range(0, len(syms), M1_SAME_CHUNK):
        part = syms[i:i + M1_SAME_CHUNK]
        for r in conn.execute("SELECT ticker, ts, o, h, l, c, v FROM ohlcv WHERE tf='5' AND "
                              f"ticker IN ({','.join('?' * len(part))}) AND ts=?", (*part, int(ts))):
            stored[r[0]] = r[1:]
    found = ((s_, _poorer(stored.get(s_), ts, mins[s_])) for s_ in syms)
    return len(syms), {s_: lacks for s_, lacks in found if lacks}


def _own_minutes(sym: str) -> dict:
    """{candle_s: {minute_s: (o, h, l, c, v)}}: the minutes of `sym` the stream sent, as far back as the ring goes."""
    with _lock:
        rows = _recent_rows1_locked(sym)
    out: dict = {}
    for _sym, m, *row in rows:
        out.setdefault(m // BUCKET_S * BUCKET_S, {})[m] = tuple(row)
    return out


def _row_of(b: dict) -> tuple:
    """One of the vendor's bars as the minutes are held here: (o, h, l, c, v)."""
    return float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(b["v"] or 0)


def _has_more(old: tuple, ts: int, mins: dict, unread=(), exact: bool = True) -> bool:
    """Has the stored candle `old` (ts, o, h, l, c, v) anything these minutes of it do not give? Range or volume: it counts as
    one early minute of the new one. Or, where some are `unread`, a close that is none of theirs: then it has one they do not
    give, whatever the volume says (the vendor's minutes may have gained more than that one held). Not where every `unread` one
    is among them, whole or in part, and more was traded: then it is an older look at them, as after a first repair that had
    the running minute in part (two new sockets within one candle)."""
    from api.services.bars_fetch import same_price
    new = _of_minutes(mins)
    if _poorer((ts, *new), ts + MINUTE_S, {ts: old[1:]}, exact):
        return True
    if not unread or all(m in mins for m in unread) and new[4] > (old[5] or 0):
        return False
    return not any(same_price(old[4], r[3]) for r in mins.values())


def _heal5(sym: str, ts: int, write: bool = True, repair: bool = False, got: Optional[dict] = None, unread=()) -> str:
    """`sym`'s candle at `ts` put together again as a boundary candle is (`b0_row`): from its minutes, the vendor's and, in
    their place, the stream's own. "healed"; or "left", where the stored candle stands: the vendor's minutes give that very
    one (the stream sent a price the vendor has taken back since), or the new one would lack something the stored one has
    (the vendor does not answer with all its minutes yet; the next look finds it again). `write` False: judge only.
    `repair` True: a part of the ticker's own repair (`_backfill_one`, `_read_again_one`), so it may not be covered yet, and
    the undo log is left alone, as by everything a repair writes (a full log must not keep a ticker from being covered). The
    minutes are then older than this socket: the vendor's last word on one (`_last_word`) counts before what was sent of it,
    and its last word on all of them, in one answer asked for here, is written whatever is stored. Before that the stored candle
    stands where the new one would lack something it has, which is "short", not "left". Judged exactly: of a minute that closes
    where the one before it did, the volume alone shows. `got`: the minutes of it the caller has from earlier answers, the
    vendor's last word on them but for the `unread` ones."""
    from api.services import reseal_backfill as rb
    asked = got is None
    if asked:
        asked_at, through = _now_wall(), _published()
        got = {int(m["t"]): _row_of(m) for m in _fetch(sym, 1, ts * 1000, (ts + BUCKET_S) * 1000 - 1)
               if ts <= int(m["t"]) < ts + BUCKET_S}
        unread = [m for m in range(ts, ts + BUCKET_S, MINUTE_S) if not _last_word(m + MINUTE_S, asked_at, through)]

    def _sent() -> dict:
        """(⛔ not one the vendor has nothing of so long after its end: every trade of it was taken back)"""
        mins = _minutes_of(ts, (sym,), not repair).get(sym) or {}
        return {m: r for m, r in mins.items() if not (repair and asked) or m in got
                or asked_at < m + MINUTE_S + READ_AGAIN_LATEST_S}
    stored = _stored_rows(sym, "5", ts, ts + BUCKET_S)
    old, own, written = stored.get(ts), _sent(), None
    if not own and not (repair and got):
        return "left"                               # a new socket meanwhile: its own repair has this ticker

    def _known() -> dict:
        return {**got, **own, **{m: r for m, r in got.items() if repair and m not in unread}}
    if old is not None and None not in old[1:5]:
        missing, every = [m for m in unread if m not in own], own.keys() <= got.keys()
        if repair:
            stands = _same_exact(dict(zip("ohlcv", _of_minutes(_known()))), old)
        else:                                       # (it has every minute the stream sent: its version of them counts)
            stands = every and not _material(dict(zip("ohlcv", _of_minutes(got))), old)
        if stands:
            return "left"
        # (`final`: one answer, the vendor's last word on all of it, with every minute that was sent)
        final = repair and asked and every and not missing
        if not final and _has_more(old, ts, _known(), missing, exact=repair):
            return "short" if repair else "left"
    if write:
        if not repair:
            rb._log_changes(sym, "5", stored, [ts], "self-check")
        while written is None or own and own != written:    # (a minute that came while this wrote: its push may have written first)
            if not _write_rows("5", [(sym, ts) + _of_minutes(_known())]):
                return "failed"                     # the store refuses it: an impossible candle
            own, written = _sent(), own
        if _derived_stale_for(sym, ts):
            _rederive_rewritten(sym, ts)
    return "healed"


def _self_check_at(ts: int, mode: str, until: float) -> dict:
    """The candles at `ts`: looked at, the poorer ones a second time, and mended (until `until`, monotonic)."""
    n, bad = _poorer_at(ts)
    if bad:
        time.sleep(SELF_CHECK_AGAIN_S)
        bad = _poorer_at(ts, bad)[1]
    out = {"candles": n, "poorer": len(bad), "healed": 0, "left": 0, "failed": 0}
    if not bad:
        return out
    members = set(_clean_syms((_json_load("live_1m_seed_members.json", {}) or {}).get("symbols")))
    order, why = sorted(bad, key=lambda s_: (s_ not in members, s_)), ""
    for sym in order[:SELF_CHECK_MAX]:
        if _now_mono() > until:
            break
        try:
            _settle_take()
            what = _heal5(sym, ts, write=mode == "1")
        except Exception as e:  # noqa: BLE001 - one candle's failure never stops the others
            from api.services.log_redaction import redact
            what, why = "failed", why or f" ({redact(str(e))})"
        out[what] += 1
    _log.warning("[bars-live] self-check: of %d candles of %s ET %d lacked something of their own minutes: %d %s, %d left, "
                 "%d failed%s: %s%s", n, datetime.fromtimestamp(ts, _ET).strftime("%H:%M"), len(bad), out["healed"],
                 "put together again" if mode == "1" else "to put together again (dry: nothing written)", out["left"],
                 out["failed"], why, ", ".join(f"{s_} {bad[s_]}" for s_ in order[:12]), " ..." if len(order) > 12 else "")
    return out


def self_check_step() -> Optional[dict]:
    """One look at the two candles that ended last. None: switched off, or no minutes flow."""
    mode = self_check_mode()
    if mode == "0" or not (enabled() and enabled1() and stream_alive()):
        return None
    end = int(_now_wall() - SELF_CHECK_AFTER_S) // BUCKET_S * BUCKET_S
    until, total = _now_mono() + SELF_CHECK_MAX_S, {}
    for ts in (end - BUCKET_S, end - 2 * BUCKET_S):
        for k, x in _self_check_at(ts, mode, until).items():
            total[k] = total.get(k, 0) + x
    _self_chk.update({k: _self_chk[k] + x for k, x in total.items()}, looks=_self_chk["looks"] + 1, last=end)
    if end % 3600 == 0:                             # (a check that finds nothing is otherwise silent: this line says it ran)
        _log.info("[bars-live] self-check (%s), since the start: %d candles in %d looks, %d lacked something, %d put together "
                  "again, %d left, %d failed", mode, *(_self_chk[k] for k in ("candles", "looks", "poorer", "healed", "left",
                                                                             "failed")))
    return total


def _self_check_wait(now: float) -> float:
    """Seconds from `now` until a candle has been over for SELF_CHECK_AFTER_S (and one more: a sleep may end early)."""
    return BUCKET_S - (now - SELF_CHECK_AFTER_S) % BUCKET_S + 1.0


def _self_check_loop() -> None:
    while True:
        time.sleep(_self_check_wait(_now_wall()))
        try:
            self_check_step()
        except Exception as e:  # noqa: BLE001 - the next candle is looked at whatever happened to this one
            _log.warning("[bars-live] self-check failed: %s", e)


# ── READ AGAIN: the minute that ended while no socket was there ─────────────────────────────────────────────
#: ⭐ (2027-01-01) A repair asks the vendor from the first seconds of a new socket (or of this process) on. The last minute
#: that ended before is one this process was never sent, and the vendor's REST has a minute 2 to 5 s after its end as a
#: rule, 7 to 42 s at the open: its answer may lack it, which looks like a minute without a trade, or have it in part
#: (`bar_contract`: "routinely"). The candle then lacked it until the night's settle, first of all for the tickers repaired
#: first, which are the ones looked at (760 made-up hours with restarts, lost sockets and slow answers: 1,621 such candles).
#: So a repair notes that minute, whether its answer has it or not, and it is asked for once more this long after its end,
#: when the vendor's answer is final (`bar_contract.SEAL_LAG_S`). It stays noted until its candle is written with it.
#: 0 = all of this off: a repair writes the vendor's answer as it is, nothing is asked for again, and a new socket drops the
#: minutes of the old one
READ_AGAIN_S = float(os.environ.get("BARS_LIVE_READ_AGAIN_S", "45"))
#: 45 s are 3 more than the longest lag that was measured. How far the vendor really is, is known too (`_published`: SPY, QQQ
#: or IWM): a minute it has not published for the market is noted whenever it was asked for, the one before the last as well,
#: and asked for once it has; looked at every 10 s, and never longer than this after the minute's end
READ_AGAIN_LATEST_S = 300
READ_AGAIN_NOT_YET_S = 10.0
#: a socket is sent the minutes that end this long after it came up (it subscribes first). Too long costs a call for the
#: tickers without a trade in such a minute, too short a minute nobody misses
SUBSCRIBE_S = 10
READ_AGAIN_RETRY_S = 30.0
#: most of them have nothing new (at the open: of up to 4,000), so they are asked for a few at a time, and for this long a
#: turn: the repair loop has its own failures to take up again every minute, also while the vendor is slow
READ_AGAIN_WORKERS = 4
READ_AGAIN_MAX_S = 45.0
#: (sym, minute_s) -> when it is asked for again (unix s), in the order of the repairs: the members' own list first
_again_at: dict = {}
#: (sym, candle_s) -> the minutes of a finished candle with a noted one, as the last repair's answer had them, each replaced
#: by the vendor's last word when it comes: the candle is put together from them without being asked for a second time
_again_mins: dict = {}
_again = {"noted": 0, "read": 0, "found": 0, "failed": 0}


def _last_before() -> int:
    """The last minute that ended before this process was sent any of this epoch: a new socket is sent the ones that end
    after it has subscribed, a new process the ones after its first push."""
    since = max(float(_state["began_at"] or 0), (_state["epoch_ms"] or 0) / 1000.0 + SUBSCRIBE_S)
    return int(since) // MINUTE_S * MINUTE_S - MINUTE_S


def _published() -> Optional[float]:
    """The end of the newest minute the vendor has published for the market; None: not known."""
    from api.services import bars_fetch
    try:
        return bars_fetch.market_published_through(_now_wall())
    except Exception:  # noqa: BLE001 - not known: the time alone decides
        return None


def _last_word(end: float, asked_at: float, through: Optional[float]) -> bool:
    """Is the vendor's answer of `asked_at` its last word on a minute that ended at `end`? READ_AGAIN_S later it is, if it has
    published that far for the market (`through`: `_published`, taken BEFORE the vendor is asked; None: not known)."""
    return asked_at >= end + READ_AGAIN_S and (through is None or through >= end)


def _unread(asked_at: float) -> list[int]:
    """The minutes this process was not sent (`_last_before`) on which an answer asked for at `asked_at` is not the vendor's last
    word, the newest first: it may lack them, or have them in part. To be taken BEFORE the vendor is asked."""
    from api.services.bars_fetch import newest_closed_bucket
    last = _last_before()
    newest = newest_closed_bucket("1", "eth", last + MINUTE_S)      # (of a session: in the minutes after its end its last one)
    minutes = range(last if newest is None else newest, last - READ_AGAIN_LATEST_S, -MINUTE_S)
    if READ_AGAIN_S <= 0 or not enabled1() or not minutes:
        return []                                   # (none: a night, a weekend, a holiday)
    through = _published()
    return [m for m in minutes if not _last_word(m + MINUTE_S, asked_at, through)]


def _fuller(sent: tuple, got: tuple, m: int) -> bool:
    """The vendor's bar of a minute lacks nothing of what was sent of it and closes the same: late prints came on top."""
    from api.services.bars_fetch import same_price
    return same_price(sent[3], got[3]) and not _has_more((m, *sent), m, {m: got})


def _vendors_word_locked(sym: str, got: dict, unread) -> None:
    """The vendor's last word on a minute an OLD socket sent takes its place here, as when those minutes were dropped with the
    socket: it may have taken a price back since. (What this socket sends counts before the vendor's.)"""
    before, b0 = _recent1_meta["before"], _b0_stream.get(sym) or {}
    for m, slot in _recent1.items() if before is not None else ():
        if m <= before and m in got and sym in slot and (m not in unread or _fuller(slot[sym], got[m], m)):
            slot[sym] = got[m]
            if m in b0:
                b0[m] = got[m]


def _note_unread(sym: str, m: int, mins: Optional[dict] = None, candle: bool = False) -> None:
    """A repair's answer is not the vendor's last word on the minute `m` (`_unread`), whether it has it or not: it is asked for
    once more, unless the stream has sent it. `mins`: what is known of its candle's minutes, if that one is over. `candle`: it
    is the candle that waits for the vendor's last word, whatever is known of this minute."""
    if not _in_eth(m):
        return
    with _lock:
        if not candle and sym in (_recent1.get(m) or ()):
            return
        if (sym, m) not in _again_at:
            _again_at[(sym, m)] = m + MINUTE_S + READ_AGAIN_S
            _again["noted"] += 1
        if mins is not None:
            _again_mins[(sym, m // BUCKET_S * BUCKET_S)] = mins


def _others_noted_locked(sym: str, m: int) -> list[int]:
    """The other minutes of `m`'s candle that are still to be asked for again."""
    ts = m // BUCKET_S * BUCKET_S
    return [x for x in range(ts, ts + BUCKET_S, MINUTE_S) if x != m and (sym, x) in _again_at]


def _forget_noted_locked(sym: str, m: int) -> None:
    _again_at.pop((sym, m), None)
    if not _others_noted_locked(sym, m):
        _again_mins.pop((sym, m // BUCKET_S * BUCKET_S), None)


def _read_again_one(sym: str, m: int) -> tuple[bool, bool, bool]:
    """One noted minute, asked for again, and its candle and its 1m bar written where they are not what they should be with it.
    Gives (the vendor was asked: not for one the stream has sent since, or that an earlier try has found; something was put
    right; the candle was left to another noted minute of it). Raises where the vendor fails, the store, or the candle cannot be
    put together yet: it stays noted, and the next time all of the candle is asked for."""
    ts = m // BUCKET_S * BUCKET_S
    with _lock:
        row, mins = (_recent1.get(m) or {}).get(sym), _again_mins.get((sym, ts))
    asked = row is None
    if asked:
        row = next((_row_of(b) for b in _fetch(sym, 1, m * 1000, (m + MINUTE_S) * 1000 - 1) if int(b["t"]) == m), None)
        if row is None and (m in (mins or ()) or m in (_b0_provider.get(sym) or ())):
            raise RuntimeError("the vendor had this minute and has not now")
    with _lock:
        sent = (_recent1.get(m) or {}).get(sym)
        epoch, b0 = _state["epoch_ms"], (_state["first_full_bucket_ms"] or 0) // 1000 - BUCKET_S
        if sent is None and row is not None:
            _remember1_locked(sym, m, row)
            _m1_ver[sym] = _m1_ver.get(sym, 0) + 1  # (a 1m repair that is running writes it: `_repair1_inner`'s `stale`)
            if ts == b0:
                _b0_stream.setdefault(sym, {})[m] = row
        row = sent or row                           # (sent while this asked: the stream's own counts)
        if mins is not None and row is not None:
            mins[m] = row
        mins = dict(mins) if mins is not None else None
        unread = _others_noted_locked(sym, m)
        in1, to_come = sym in _covered1, ts == b0 and sym not in _b0_provider
    wrote = to_come and asked and row is not None   # (to come: a newer socket's repair writes this candle, with it)
    left = False
    if ts == b0 and not to_come:
        wrote = _write_b0([sym], epoch, again=m) > 0
        left = bool(unread) and not wrote
        if wrote and _derived_stale_for(sym, ts):
            _rederive_rewritten(sym, ts)
    elif ts != b0:
        what = _heal5(sym, ts, repair=True, got=mins, unread=unread)
        if what == "short" and not unread:          # (another one of it is still to come: that one writes it)
            with _lock:
                _again_mins.pop((sym, ts), None)
            raise RuntimeError(f"the candle at {ts} has more than is known of it")
        asked, wrote, left = asked or mins is None, what == "healed", what == "short"
    if in1 and row is not None and not _same_exact(dict(zip("ohlcv", row)), _stored_rows(sym, "1", m, m + MINUTE_S).get(m)):
        _rewrite1(sym, epoch, (m,))
        wrote = True
    return asked, wrote, left


def _wait_for_the_vendor(now: float) -> None:
    """Noted minutes whose time has come and that the vendor has not published yet wait a little more (READ_AGAIN_LATEST_S)."""
    with _lock:
        due = [k for k, at in _again_at.items() if at <= now]
    through = _published() if due else None
    with _lock:
        for k in due:
            if through is not None and through < k[1] + MINUTE_S and now < k[1] + MINUTE_S + READ_AGAIN_LATEST_S:
                _again_at[k] = now + READ_AGAIN_NOT_YET_S


def _read_again() -> dict:
    """Every noted minute whose time has come. One that failed is asked for again READ_AGAIN_RETRY_S later, as long as the
    ring goes back (RECENT1_S); after that it is the night's settle's. A repair somebody waits for (`_backfill_wakeup`: a new
    socket, a chart opened) goes first: what is left waits for the next turn."""
    now, n, until = _now_wall(), {"read": 0, "found": 0, "failed": 0}, _now_mono() + READ_AGAIN_MAX_S
    _wait_for_the_vendor(now)
    with _lock:
        due = [k for k, at in _again_at.items() if at <= now]
    left = iter(due)

    def _next():
        with _lock:
            k = next(left, None) if not _backfill_wakeup.is_set() and _now_mono() < until else None
            if k is not None:
                _again_at[k] = now + READ_AGAIN_RETRY_S         # (noted until it is written: a state saved meanwhile names it)
            return k

    def _worker() -> None:
        while (k := _next()) is not None:
            asked, what, left_to_it = True, None, False
            try:
                asked, wrote, left_to_it = _read_again_one(*k)
                what = "found" if wrote else None
            except Exception as e:  # noqa: BLE001 - one ticker's failure never stops the others
                what = "failed"
                from api.services.log_redaction import redact
                _log.debug("[bars-live] read again %s %s failed: %s", k[0], k[1], redact(str(e)))
            with _lock:
                n["read"] += asked
                if what:
                    n[what] += 1
                # ⛔ (two workers, two minutes of one candle, at once: each leaves it to the other. The one that ends last stays noted.)
                again = what == "failed" or left_to_it and not _others_noted_locked(*k)
                if not again or now + READ_AGAIN_RETRY_S >= k[1] + RECENT1_S:
                    _forget_noted_locked(*k)

    workers = [threading.Thread(target=_cpu_pin.bg(_worker), daemon=True, name=f"bars-live-again-{i}")
               for i in range(min(READ_AGAIN_WORKERS, len(due)))]
    for w in workers:
        w.start()
    for w in workers:
        w.join()
    if any(n.values()):
        with _lock:
            for k, x in n.items():
                _again[k] += x
        _log.info("[bars-live] read again: %d minutes that a repair had asked for early, %d candles or minutes put right with "
                  "them, %d failed", n["read"], n["found"], n["failed"])
    return n


def _again_in() -> float:
    """Seconds until the next noted minute is asked for; the repair loop's own turn (60) where that is sooner."""
    with _lock:
        first = min(_again_at.values(), default=None)
    return 60.0 if first is None else min(60.0, max(1.0, first - _now_wall()))


# ── backfill (fills the reconnect gap and any missing history) ────────────────

def _session_start_ms(now: datetime) -> int:
    return int(now.replace(hour=4, minute=0, second=0, microsecond=0).timestamp() * 1000)


def _universe() -> list[str]:
    try:
        from api.services import cap_universe
        return [s.upper() for s in cap_universe.symbols()]
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-live] universe unavailable: %s", e)
        return []


def _put_budgeted(bars_sqlite, sym: str, tf: str, rows: list, t0: float) -> None:
    """A repair's provider rows, written under the write budget (rth_write_budget, 2026-11-30): in slices, so a live
    push waits at most one slice. NEVER deferred: a repair runs because a member is looking (1m) or the ticker is
    uncovered until it lands, and coverage flips only after every slice is in.
    (2026-12-22) At EVERY hour, not only in the regular session (`rth_write_budget.slice_writes`; 05:57-06:16Z this write
    held the store write lock up to 2.7 s, 18 times, while members' tail repairs waited), each slice sized by the last
    one's own hold (`paced_slices`), the session's rest and the lock to a writer already waiting between two."""
    from api.services import rth_write_budget as rth
    sliced = rth.slice_writes() and len(rows) > rth.SLICE_FIRST_ROWS
    acc = {} if sliced else None                # slices bump `rev` only; ONE history bump (review of #3461, F2)
    if acc is not None:                         # before the first slice: a hard kill still owes its bump (N1)
        rth.mark_pending_bump(acc, sym, tf, min(int(b["t"]) for b in rows))

    if sliced:                                  # each slice beside what the store holds: never an island or a hole
        try:
            from api.services.bars_fetch import _adjacent_first
            rows = _adjacent_first(rows, bars_sqlite.get_first_ts(sym, tf), bars_sqlite.get_last_ts(sym, tf))
        except Exception:  # noqa: BLE001 - an unreadable store: the rows' own order
            pass

    def _between():
        give = getattr(bars_sqlite, "between_write_slices", None)
        if give is not None:
            give()                              # the market-hours rest (it holds the session) + a waiting writer first
        else:
            rth.rest()

    try:
        for part in rth.paced_slices(rows, _between):
            with getattr(bars_sqlite, "provider_check", lambda _t: __import__("contextlib").nullcontext())(t0):
                if acc is None:
                    bars_sqlite.put_bars(sym, tf, part)
                else:
                    bars_sqlite.put_bars(sym, tf, part, history_acc=acc)
    finally:
        if acc:
            bars_sqlite.bump_history_once(acc)


def _fetch(sym: str, mult: int, frm, to) -> list[dict]:
    """Provider aggregates, raising on failure (an error must never read as "no bars")."""
    from api.services import bars_fetch
    return bars_fetch._fetch_intraday_range(sym, str(mult), str(frm), str(to), raise_errors=True)


def _newest_stored5(sym: str, before_s: int) -> Optional[int]:
    """The start of the newest 5m candle stored for `sym` before `before_s`, or None."""
    from api.services import bars_sqlite
    row = bars_sqlite._conn().execute("SELECT MAX(ts) FROM ohlcv WHERE ticker=? AND tf='5' AND ts<?",
                                      (sym.upper(), int(before_s))).fetchone()
    return int(row[0]) if row and row[0] is not None else None


def _backfill_one(sym: str, epoch: int, ffb_s: int) -> bool:
    """Repair `sym` for the current epoch (ownership rules in the module doc)."""
    from api.services import bars_sqlite
    b0 = ffb_s - BUCKET_S
    _t0 = time.time()                     # this backfill's provider check instant
    unread = _unread(_t0)                 # (the minutes this process was not sent: in the answer already?)
    gap = _gap_from.get(sym)
    if gap is not None and sym in _gap_unseen:
        # Only an earlier repair stands behind this start, and a repair takes an answer without bars for "no bars", also from a vendor
        # that is silent just then. So it begins at the newest candle stored before it, and one from before the minutes that are asked
        # for again (`_read_again`, RECENT1_S at most) where there is one: a minute of that silence may have made a candle of its own
        # since. With nothing stored: where a full repair does. One call, as ever.
        last = _newest_stored5(sym, gap - RECENT1_S - BUCKET_S) or _newest_stored5(sym, gap) or 0
        gap = min(gap, max(last, (int(_t0) - BACKFILL_DAYS * 86400) // BUCKET_S * BUCKET_S))
    if gap is None:
        now = datetime.now(_ET)
        frm = (now - timedelta(days=BACKFILL_DAYS)).strftime("%Y-%m-%d")
        bars = _fetch(sym, 5, frm, now.strftime("%Y-%m-%d"))
        full = True
    elif gap < b0:
        bars = _fetch(sym, 5, gap * 1000, b0 * 1000 - 1)
        full = False
    else:
        bars, full = [], False
    mins = _fetch(sym, 1, min([b0, *unread]) // BUCKET_S * BUCKET_S * 1000, (b0 + BUCKET_S) * 1000 - 1)
    got = {int(m["t"]): _row_of(m) for m in mins}
    provider = {t: r for t, r in got.items() if b0 <= t < b0 + BUCKET_S}
    theirs = {int(b["t"]): b for b in bars if int(b["t"]) < b0}
    since = 0 if full else gap
    with _lock:
        _vendors_word_locked(sym, got, unread)
        unread = [m for m in unread if since <= m < ffb_s]  # (one before that the old socket was there for; of a candle after
                                                            # the boundary one the stream has every minute)
        got.update({m: row for m in unread if (row := (_recent1.get(m) or {}).get(sym)) is not None})
    # ⛔ A REPAIR'S EARLY ANSWER NEVER TAKES ANYTHING FROM A FINISHED CANDLE (2027-01-01). One the vendor may not have whole yet
    # (`unread`) is put together from its minutes, the vendor's and the stream's, and written only where it lacks nothing the
    # stored one has (`_heal5`); so is one whose answer lacks something of the minutes the stream sent. The rest is the answer's.
    # So is a stored one from before the gap that lacks something of them: the old socket had written it whole, and the answer to
    # a chart opened since, as early as this one, has replaced it (`bars_sqlite._without_thinner` sees it by the volume alone).
    late, own5 = {m // BUCKET_S * BUCKET_S for m in unread if m < b0}, _own_minutes(sym)
    held = _stored_rows(sym, "5", min(own5), since) if own5 else {}

    def _lacks(t: int, own: dict) -> str:
        b = theirs.get(t)
        return _poorer(held.get(t) if t < since else b and (t, b["o"], b["h"], b["l"], b["c"], b["v"]), t, own)
    short = {t for t, own in own5.items() if t < b0 and _lacks(t, own)}
    closed = [b for t, b in theirs.items() if t not in late | short]
    if closed:
        _put_budgeted(bars_sqlite, sym, "5", closed, _t0)
    known = {t: {m: r for m, r in got.items() if t <= m < t + BUCKET_S} for t in late}
    for t in sorted(late | short):
        if _heal5(sym, t, repair=True, got=known.get(t), unread=[m for m in unread if t <= m < t + BUCKET_S]) == "short":
            _note_unread(sym, t + BUCKET_S - MINUTE_S, candle=True)
    # (the vendor's own 5m candle, asked for BEFORE its minutes, has more range or volume than they give: those came from one of its machines
    # that is behind. What is known of them is no last word then, so all of the candle is asked for again. A close of its own says nothing:
    # a minute in part has one. Nor does a share less than there are minutes: volumes have fractions, and each bar is cut to whole shares)
    behind = {t for t in late if (b := theirs.get(t)) and (not known[t] or _has_more(
        (t, b["o"], b["h"], b["l"], b["c"], int(b["v"] or 0) - len(known[t]) + 1), t, known[t]))}
    with _lock:
        for t in behind:
            _again_mins.pop((sym, t), None)
    for m in unread:
        t = m // BUCKET_S * BUCKET_S
        _note_unread(sym, m, None if t in behind else known.get(t), candle=t in behind)
    with _b0_write_lock:
        with _lock:
            if _state["epoch_ms"] != epoch:
                return False  # the socket changed under us; the next pass redoes it
            _b0_provider[sym] = provider
            ver = _b0_ver.get(sym, 0)
            row, mins = b0_row(sym, b0), _b0_mins(sym, b0)
        if row is not None and not _b0_stays(sym, b0, mins):
            _write_rows("5", [row])
    with _lock:
        if _state["epoch_ms"] != epoch:
            return False
        _covered5.add(sym)
        # A stream minute that landed between the snapshot above and this line was not
        # rebuilt by its push (the ticker was not covered yet): rebuild it now.
        stale = _b0_ver.get(sym, 0) != ver
        _gap_from.pop(sym, None)
        _gap_unseen.discard(sym)
        _state["backfill_full" if full else "backfill_gap_repairs"] += 1
        if full:
            # The range above starts BACKFILL_DAYS back; a ticker that returned fewer
            # bars than a deep request asks for simply has no more in that window.
            _history5_complete.add(sym)
    if stale:
        _write_b0([sym], epoch)
    return True


def _next_todo(todo: list[str], pos: list[int]) -> Optional[str]:
    """The next ticker to repair: one a member is waiting on first, then the universe."""
    with _lock:
        while _urgent:
            sym = _urgent.pop(0)
            if sym not in _covered5:
                return sym
        while pos[0] < len(todo):
            sym = todo[pos[0]]
            pos[0] += 1
            if sym not in _covered5:
                return sym
    return None


def _backfill_pass() -> None:
    with _lock:
        epoch = _state["epoch_ms"]
        ffb = _state["first_full_bucket_ms"]
    if epoch is None or ffb is None:
        return
    with _lock:
        _state["backfill_epoch"] = epoch
        _state["backfill_done"] = 0
        _state["backfill_failed"] = 0
        _state["backfill_started_at"] = time.time()
        _state["backfill_finished_at"] = None
    universe = _universe()
    # Previously covered tickers are one small call each; do them before cold ones.
    todo = sorted((s_ for s_ in universe if s_ not in _covered5), key=lambda s_: s_ not in _gap_from)
    # (2026-12-01) the members' own list FIRST, inside the universe or outside it: a watchlist name outside
    # cap_universe used to pay the 5m read-through on its first open in every epoch
    members = [s_ for s_ in _clean_syms((_json_load("live_1m_seed_members.json", {}) or {}).get("symbols"))
               if s_ not in _covered5]
    if members:
        first = set(members)
        todo = members + [s_ for s_ in todo if s_ not in first]
        _state["backfill_members"] = len(members)
    ffb_s = ffb // 1000
    pos = [0]

    def _worker() -> None:
        while True:
            with _lock:
                if _state["epoch_ms"] != epoch:
                    return
            sym = _next_todo(todo, pos)
            if sym is None:
                return
            try:
                ok = _backfill_one(sym, epoch, ffb_s)
            except Exception as e:  # noqa: BLE001
                ok = False
                from api.services.log_redaction import redact
                _log.debug("[bars-live] repair %s failed: %s", sym, redact(str(e)))
            with _lock:
                _state["backfill_done" if ok else "backfill_failed"] += 1

    workers = [threading.Thread(target=_cpu_pin.bg(_worker), daemon=True, name=f"bars-live-bf-{i}")
               for i in range(BACKFILL_WORKERS)]
    for w in workers:
        w.start()
    for w in workers:
        w.join()
    with _lock:
        _state["backfill_finished_at"] = time.time()
        took = _state["backfill_finished_at"] - _state["backfill_started_at"]
    if not todo and not _state["backfill_done"] and not _state["backfill_failed"]:
        return
    save_checkpoint(force=True)
    _log.info("[bars-live] repair pass for epoch %s: %d covered, %d failed of %d in %.0fs "
              "(gap repairs so far %d, full %d)",
              epoch, _state["backfill_done"], _state["backfill_failed"], len(todo), took,
              _state["backfill_gap_repairs"], _state["backfill_full"])


def _backfill_loop() -> None:
    next_pass = _now_mono() + 60.0
    while True:
        # A pass that left failures is retried after a minute (a minute to be asked for again has its own, shorter turns: the
        # pass does not run with each of them); a new epoch starts at once.
        woken = _backfill_wakeup.wait(timeout=min(_again_in(), max(1.0, next_pass - _now_mono())))
        _backfill_wakeup.clear()
        try:
            if woken or _now_mono() >= next_pass:
                try:
                    if enabled():
                        _backfill_pass()
                finally:
                    next_pass = _now_mono() + 60.0
            if enabled():
                _read_again()
        except Exception as e:  # noqa: BLE001
            _log.warning("[bars-live] backfill loop error: %s", e)


# ── 1m repair (on demand: tickers a member read, plus those covered before) ──────

def _repair1_one(sym: str, epoch) -> bool:
    """Repair `sym`'s 1m series for the current epoch and mark it covered (module doc).
    Raises on a provider failure (an error must never read as "no bars")."""
    with _lock:
        _repairing1.add(sym)
    try:
        return _repair1_inner(sym, epoch)
    finally:
        with _lock:
            _repairing1.discard(sym)


def _repair1_inner(sym: str, epoch) -> bool:
    from api.services import bars_sqlite
    t0 = time.time()                       # this repair's provider check instant
    now_min = int(t0) // MINUTE_S * MINUTE_S  # the forming minute: the stream's, never fetched
    unread = _unread(t0)
    floor = int(t0) - DEPTH1_DAYS * 86400
    gap = _gap1_from.get(sym)
    frm, full, kind = None, False, "repairs_full"
    if gap is not None and gap >= floor:
        frm, kind = gap, "repairs_gap"
    else:
        try:
            last = bars_sqlite.get_last_ts(sym, "1")
        except Exception:  # noqa: BLE001
            last = None
        if last is not None and int(last) >= floor:
            # from the minute BEFORE the newest stored one: where a chart's answer stored that while it ran, this one may be there in part
            frm, kind = int(last) - MINUTE_S, "repairs_tail"
        else:
            # Nothing usable stored: the bounded depth. It vouches for a short history
            # only when NOTHING was stored (an old tail would leave a hole behind it).
            full = last is None
    end_ms = now_min * 1000 - 1               # through the newest CLOSED minute
    if frm is None:
        start = (datetime.now(_ET) - timedelta(days=DEPTH1_DAYS)).strftime("%Y-%m-%d")
        bars = _fetch(sym, 1, start, end_ms)
    else:
        bars = _fetch(sym, 1, frm * 1000, end_ms)
    closed = [b for b in bars if int(b["t"]) < now_min]
    unread = [m for m in unread if frm is None or m >= frm]
    try:
        held = {t: r for t, r in _stored_rows(sym, "1", min(unread), max(unread) + MINUTE_S).items() if None not in r} if unread else {}
    except Exception:  # noqa: BLE001 - not known: the answer is written as it is, and its last word later
        held = {}
    for m in unread:
        _note_unread(sym, m)
    recent = {int(b["t"]): _row_of(b) for b in closed if int(b["t"]) in _recent1}
    # (of what an old socket sent: the minutes this asked for, as the vendor has them, or as they were sent while it may be late with them)
    also = {*recent, *unread, *range(max(frm or 0, now_min - READ_AGAIN_LATEST_S), now_min, MINUTE_S)}
    # (one of `unread` that is stored already waits for the vendor's last word where it has more than this answer: `_has_more`)
    closed = [b for b in closed if (old := held.get(t := int(b["t"]))) is None or not _has_more(old, t, {t: _row_of(b)})]
    if closed:
        _put_budgeted(bars_sqlite, sym, "1", closed, t0)
    # The stream's minutes over the provider's: the stream wins for the same minute.
    with _m1_write_lock:
        with _lock:
            if _state["epoch_ms"] != epoch:
                return False  # the socket changed under us; the next pass redoes it
            ver = _m1_ver.get(sym, 0)
            _vendors_word_locked(sym, recent, unread)
            rows = _rows1_to_write_locked(sym, also)
        if rows:
            _write_rows("1", rows)
    with _lock:
        if _state["epoch_ms"] != epoch:
            return False
        _covered1.add(sym)
        _cov_hist[sym] = int(datetime.now(_ET).strftime("%Y%m%d"))   # the seed's "covered recently"
        _seed1_meta["hist_dirty"] = True
        # A stream minute that landed between the overlay above and this line was not
        # written by its push (the ticker was not covered yet): write it now.
        stale = _m1_ver.get(sym, 0) != ver
        _gap1_from.pop(sym, None)
        _s1[kind] += 1
        if full:
            _history1_complete.add(sym)
    if stale:
        _rewrite1(sym, epoch, also)
    return True


_SEED_WAIT = "\0seed-wait"


def _seed_paused() -> bool:
    """(review of #3578, S1) the seed yields the vendor budget while the settle or a reseal run is reading it: a socket
    epoch that starts during the evening settle would otherwise push its seed reads past the shared limit."""
    if _settle.get("running") or _settle_gate.locked():
        return True
    try:
        from api.services import reseal_backfill
        return reseal_backfill.running()
    except Exception:  # noqa: BLE001 - unknown: pause (the seed is never urgent)
        return True


def _next1(allow_seed: bool = True):
    """The next 1m repair: a ticker a member is waiting on first, then the re-covers, then the epoch's seed, paced at
    SEED1_RATE_PER_MIN (`_SEED_WAIT` when only seed work is left and its next turn has not come, while the seed is
    paused, or on a worker that never takes seed work, `allow_seed=False`, S2: it stays free for a member's read)."""
    with _lock:
        while _urgent1 or _recover1:
            sym = (_urgent1 or _recover1).pop(0)
            _queued1.discard(sym)
            if sym in _covered1:
                continue
            _repairing1.add(sym)
            return sym
        if _seed1 and (not allow_seed or _seed_paused()):
            return _SEED_WAIT
        while _seed1:
            now = _now_mono()
            if now < _seed1_meta["next_at"]:
                return _SEED_WAIT
            sym = _seed1.pop(0)
            _queued1.discard(sym)
            if sym in _covered1 or sym in _repairing1:
                continue
            _seed1_meta["next_at"] = now + 60.0 / max(1.0, SEED1_RATE_PER_MIN)
            _seed1_meta["taken"] += 1
            _repairing1.add(sym)
            return sym
    return None


def _m1_pass() -> int:
    """Drain the 1m queues on REPAIR1_WORKERS threads. Returns how many were covered."""
    with _lock:
        epoch = _state["epoch_ms"]
    if epoch is None or not (stream_alive() and m1_alive()):
        return 0
    done = [0]

    def _worker(allow_seed: bool = True) -> None:
        while True:
            with _lock:
                if _state["epoch_ms"] != epoch:
                    return
            sym = _next1(allow_seed)
            if sym is None:
                return
            if sym is _SEED_WAIT:
                time.sleep(0.25)              # a member's urgent read is taken on the next turn, never behind a seed
                continue
            ok = False
            try:
                ok = _repair1_one(sym, epoch)
            except Exception as e:  # noqa: BLE001
                from api.services.log_redaction import redact
                _log.debug("[bars-live] 1m repair %s failed: %s", sym, redact(str(e)))
            with _lock:
                _repairing1.discard(sym)
                _s1["repairs_done" if ok else "repairs_failed"] += 1
                if ok:
                    done[0] += 1
                else:
                    _retry1_after[sym] = _now_mono() + RETRY1_S

    n = max(1, REPAIR1_WORKERS)
    # (review of #3578, S2) worker 0 never takes seed work while there is more than one: a member's read never waits
    # behind an in-flight seed fetch
    workers = [threading.Thread(target=_cpu_pin.bg(lambda i=i: _worker(i != 0 or n == 1)), daemon=True,
                                name=f"bars-live-1m-{i}") for i in range(n)]
    for w in workers:
        w.start()
    for w in workers:
        w.join()
    if done[0]:
        save_checkpoint(force=True)
    return done[0]


def _m1_loop() -> None:
    while True:
        _m1_wakeup.wait(timeout=60)
        _m1_wakeup.clear()
        try:
            if enabled1():
                _m1_pass()
        except Exception as e:  # noqa: BLE001
            _log.warning("[bars-live] 1m repair loop error: %s", e)


# ── THE EPOCH PRE-COVER SEED (2026-12-01) ─────────────────────────────────────
# ⛔ "Slow on spots not looked at for a while" (owner): a 1m chart of an UNCOVERED ticker paid the provider read-through
# on the member's own request (1.2-2 s, measured 11-16), because 1m is covered only after a member's read asked for it,
# and every new socket epoch uncovers everything. At each epoch start (and when the member list changes) the leader now
# queues a SEED, in member relevance order, below member-urgent repairs and the re-covers, paced at SEED1_RATE_PER_MIN
# inside the vendor budget (one 1m read per ticker):
#   1. the member list pushed to `POST /internal/live-1m/seed` (watchlists, tags, boards, scan results: the web tier
#      holds them), in the pushed order;
#   2. this tier's hot set (the tickers members' reads asked for, newest first: `bars_boot_warm.hot_tickers`);
#   3. tickers 1m-covered in the last SEED1_RECENT_SESSIONS sessions (`live_1m_cov_hist.json`), newest first;
#   4. the top SEED1_TOP_VOLUME by the newest stored session's daily volume.
# At most SEED1_MAX. `status()["m1"]["seed"]` reports it, with the share of the member list covered 10 min after the
# epoch began. Kill switch: BARS_LIVE_1M_SEED=0.
SEED1_ENABLED = os.environ.get("BARS_LIVE_1M_SEED", "1").strip() != "0"
SEED1_MAX = int(os.environ.get("BARS_LIVE_1M_SEED_MAX", "1500"))
SEED1_TOP_VOLUME = int(os.environ.get("BARS_LIVE_1M_SEED_TOP_VOLUME", "300"))
SEED1_RECENT_SESSIONS = int(os.environ.get("BARS_LIVE_1M_SEED_RECENT_SESSIONS", "5"))
SEED1_RATE_PER_MIN = float(os.environ.get("BARS_LIVE_1M_SEED_RATE_PER_MIN", "90"))
SEED1_MEASURE_S = 600.0
_cov_hist: dict = {}
_seed1_meta: dict = {"epoch": None, "built_at": None, "size": 0, "by_source": {}, "members": [], "next_at": 0.0,
                     "taken": 0, "members_covered_10m": None, "hist_dirty": False, "hist_loaded": False}


def _seed_file(name: str) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), name)


def _json_load(name: str, default):
    try:
        with open(_seed_file(name), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def _json_save(name: str, obj) -> None:
    p = _seed_file(name)
    try:
        with open(p + ".tmp", "w", encoding="utf-8") as f:
            json.dump(obj, f)
        os.replace(p + ".tmp", p)
    except OSError as e:
        _log.warning("[bars-live] 1m seed: %s not saved: %s", name, e)


def _clean_syms(xs) -> list:
    out, seen = [], set()
    for x in xs or ():
        s = str(x or "").strip().upper()
        if s and len(s) <= 12 and s not in seen and all(ch.isalnum() or ch in ".-/" for ch in s):
            seen.add(s)
            out.append(s)
    return out


def set_member_seed(symbols, source: str = "web") -> dict:
    """The member list (watchlists, tags, boards, scan results), most relevant first: kept on disk and queued now."""
    syms = _clean_syms(symbols)[:SEED1_MAX]
    if not syms:
        # ⛔ (review of #3595, 1) an EMPTY push never replaces a held non-empty list: the 1m retention keeps every
        # member name by this file, and a failed read upstream must not read as "members track nothing"
        held = _clean_syms((_json_load("live_1m_seed_members.json", {}) or {}).get("symbols"))
        if held:
            _member_guard["empty_refused"] += 1
            _log.warning("[bars-live] 1m seed: an EMPTY member list from %s was refused; the held %d stand",
                         source, len(held))
            return {"members": 0, "queued": 0, "refused": "empty", "held": len(held)}
    _json_save("live_1m_seed_members.json", {"symbols": syms, "source": str(source)[:40], "at": time.time()})
    with _lock:
        n = _enqueue_seed_locked(syms, front=True)
    if n:
        _m1_wakeup.set()
    return {"members": len(syms), "queued": n}


def _top_volume(n: int) -> list:
    from api.services import bars_sqlite
    try:
        c = bars_sqlite._conn()
        row = c.execute("SELECT max(ts) FROM ohlcv WHERE ticker='SPY' AND tf='D'").fetchone()
        if not row or not row[0]:
            return []
        return [r[0] for r in c.execute("SELECT ticker FROM ohlcv WHERE tf='D' AND ts=? ORDER BY v DESC LIMIT ?",
                                        (int(row[0]), int(n))).fetchall()]
    except Exception as e:  # noqa: BLE001 - a seed source that cannot be read is skipped, never fatal
        _log.debug("[bars-live] 1m seed: top volume unreadable: %s", e)
        return []


def _recent_covered(sessions: int, today: int) -> list:
    if not _seed1_meta["hist_loaded"]:
        _cov_hist.update({str(k): int(v) for k, v in (_json_load("live_1m_cov_hist.json", {}) or {}).items()})
        _seed1_meta["hist_loaded"] = True
    from api.services import bars_fetch
    d, left, floor = datetime.strptime(str(today), "%Y%m%d"), sessions, today
    for _ in range(14):
        if left <= 0:
            break
        d -= timedelta(days=1)
        if bars_fetch._is_trading_day_ymd(d):
            floor = int(d.strftime("%Y%m%d"))
            left -= 1
    return [s for s, y in sorted(_cov_hist.items(), key=lambda kv: -kv[1]) if y >= floor]


def build_seed1(now: Optional[datetime] = None) -> list:
    """The seed in relevance order with each source's count (`_seed1_meta["by_source"]`)."""
    cur = (now or datetime.now(_ET)).astimezone(_ET)
    members = _clean_syms((_json_load("live_1m_seed_members.json", {}) or {}).get("symbols"))
    try:
        from api.services import bars_boot_warm
        hot = _clean_syms(bars_boot_warm.hot_tickers(500)[0])
    except Exception:  # noqa: BLE001
        hot = []
    recent = _clean_syms(_recent_covered(SEED1_RECENT_SESSIONS, int(cur.strftime("%Y%m%d"))))
    top = _clean_syms(_top_volume(SEED1_TOP_VOLUME))
    out, seen, by = [], set(), {}
    for name, xs in (("members", members), ("hot", hot), ("recent", recent), ("top_volume", top)):
        k = 0
        for s in xs:
            if s not in seen and len(out) < SEED1_MAX:
                seen.add(s)
                out.append(s)
                k += 1
        by[name] = k
    _seed1_meta.update(by_source=by, members=members)
    return out


def _enqueue_seed_locked(syms, front: bool = False) -> int:
    new = [s for s in syms if s not in _covered1 and s not in _queued1 and s not in _repairing1]
    for s in new:
        _queued1.add(s)
    if front:
        _seed1[:0] = new
    else:
        _seed1.extend(new)
    return len(new)


def seed1_step(now: Optional[datetime] = None) -> Optional[dict]:
    """One look (the seed loop calls it every 20 s): a new epoch gets a new seed; 10 min after it, the share of the member
    list covered is recorded; the covered history is saved when it changed."""
    if not (SEED1_ENABLED and enabled1()):
        return None
    out = None
    with _lock:
        epoch = _state["epoch_ms"]
    if epoch is not None and stream_alive() and m1_alive() and epoch != _seed1_meta["epoch"]:
        seed = build_seed1(now)
        with _lock:
            for s in _seed1:                  # the old epoch's seed is gone with its coverage
                _queued1.discard(s)
            _seed1.clear()
            n = _enqueue_seed_locked(seed)
            _seed1_meta.update(epoch=epoch, built_at=time.time(), size=len(seed), queued=n,
                               members_covered_10m=None, taken=0)
        if n:
            _m1_wakeup.set()
        _log.info("[bars-live] 1m seed for epoch %s: %d tickers (%s), %d queued", epoch, len(seed),
                  _seed1_meta["by_source"], n)
        out = {"seeded": len(seed), "queued": n}
    b = _seed1_meta["built_at"]
    if b is not None and _seed1_meta["members_covered_10m"] is None and time.time() - b >= SEED1_MEASURE_S:
        m = _seed1_meta["members"] or []
        with _lock:
            cov = sum(1 for s in m if s in _covered1)
        _seed1_meta["members_covered_10m"] = round(cov / len(m), 4) if m else None
    if _seed1_meta["hist_dirty"]:
        _seed1_meta["hist_dirty"] = False
        with _lock:
            snap = dict(_cov_hist)
        _json_save("live_1m_cov_hist.json", snap)
    return out


def _seed1_loop() -> None:
    while True:
        time.sleep(20)
        try:
            seed1_step()
        except Exception as e:  # noqa: BLE001
            _log.warning("[bars-live] 1m seed loop error: %s", e)


# ── daily (whole-market snapshot) ─────────────────────────────────────────────

def _in_daily_window(now: datetime) -> bool:
    if now.weekday() >= 5:
        return False
    try:
        from api.services.bars_fetch import _is_nyse_holiday
        if _is_nyse_holiday(int(now.strftime("%Y%m%d"))):
            return False
    except Exception:
        pass
    hm = now.hour * 100 + now.minute
    return 400 <= hm < 2000


# Today's daily row per ticker from the snapshot `day`: ONE parser, moved to its own pure module (2026-12-21) so
# stream-ingest runs it without watching (and redeploying on) this module. Re-exported here, unchanged.
from api.services.snapshot_daily import daily_rows_from_snapshot  # noqa: E402,F401


# ⭐ THE FIRST POLL AFTER A RESTART WRITES ONLY WHAT MOVED TOO (2026-12-01, measured on production). `last` lives in the
# daily child's memory, so after every bars-api restart the first poll rewrote EVERY ticker's daily row: 19:09:32Z
# `[bars-write-phases] put_bars_many tf=D rows=11417 total=27037ms hist=21609ms insert=3070ms commit=1919ms`, one
# BEGIN IMMEDIATE transaction holding SQLite's write lock 27 s on the fresh pod, so every other writer (the live 5m/1m
# pushes, tail heals, deltas, the coverage checkpoint) queued 10-26 s behind it and member reads waited on their tail
# repairs. Steady polls write ~4.5k moved rows. Now, when `last` is empty, the stored rows for today are read first,
# OUTSIDE any write transaction, and the ones already exact seed `last`: the write is what actually moved.
_SEED_CHUNK = 400


# ⭐ (2026-12-01) THE DAILY WRITE IN SHORT TRANSACTIONS. At the 20:59Z bars-api boot (after the close, when every day
# bar had moved) the first daily write was ONE transaction of 10,619 rows: 13.1 s under SQLite's write lock (hist
# 12.8 s on a cold cache), with the live pushes, tail repairs and the coverage checkpoint queued behind it (save_checkpoint
# lock=10,809 ms). Each slice is its own transaction (one row per ticker, so no ticker is split), with a short rest so
# the waiting writers get in. Every row still lands in the same poll; the per-ticker proof follows each slice.
#
# ⭐ (2026-12-18) IN MARKET HOURS THE SLICE IS SIZED BY ITS OWN HOLD. bars-api 14:30-14:35Z, the open, 13 minutes after a
# deploy (cold page cache): one 1,000-row slice held SQLite's write lock 8.6-28 s (`put_bars_many tf=D rows=1000 ...
# insert=12375ms ... commit=7710ms`). This writer is the CHILD process, so the leader's write lock and its live-push-first
# gate (`rth_write_budget.PUSH_FIRST`) never see it: a leader writer that reached BEGIN IMMEDIATE meanwhile slept in
# SQLite's busy handler HOLDING the leader's write lock, and the live push queued behind it: `slow push: 32106ms
# (write-lock wait 18003ms)` and `(write-lock wait 14300ms)`, each released within 60 ms of a daily slice's commit. So
# in market hours (`rth_write_budget.in_market_hours`) the slices follow the one rule the leader's background writers
# already use: the first is SLICE_FIRST_ROWS, each next one sized from the last one's measured time toward
# SLICE_TARGET_S (`next_slice_rows`), never above DAILY_WRITE_CHUNK, with the rest between them. Outside market hours:
# DAILY_WRITE_CHUNK slices, as before. The same rows land in the same poll either way.
DAILY_WRITE_CHUNK = 1000
DAILY_WRITE_REST_S = 0.05


def _seed_last_from_store(last: dict, cand: list, today: int) -> int:
    """Put every candidate row the store already holds exactly into `last`. Returns how many. Never raises (an
    unreadable store seeds nothing: the poll writes everything, as before)."""
    from api.services import bars_sqlite
    n = 0
    try:
        c = bars_sqlite._conn()
        want = {r[0]: r for r in cand}
        syms = list(want)
        for i in range(0, len(syms), _SEED_CHUNK):
            part = syms[i:i + _SEED_CHUNK]
            q = ("SELECT ticker, o, h, l, c, v FROM ohlcv WHERE tf='D' AND ts=? AND ticker IN (%s)"
                 % ",".join("?" * len(part)))
            for t, o, h, l, cl, v in c.execute(q, [today, *part]).fetchall():
                r = want.get(t)
                if r is not None and (float(o), float(h), float(l), float(cl), int(v or 0)) == tuple(r[2:7]):
                    last[t] = r
                    n += 1
    except Exception:  # noqa: BLE001
        return n
    return n


# ⛔⛔ THE WHOLE-MARKET SNAPSHOT HOLDS NO OTC TICKER (2026-12-21, measured read only on bars-api's pod): the vendor's
# `/v2/snapshot/locale/us/markets/stocks/tickers` leaves OTC out unless asked (`include_otc`), whole-market AND by name:
# 13,262 tickers, NTDOY / PCRHY / RHHBY / CAJPY / TKOMY / MKTAY / NSANY / DWAHY / SFTBY absent; `tickers=NTDOY,...` answered
# AAPL only, the same ask with `include_otc=true` answered all four. So this poll never wrote an OTC ADR's daily row, the
# ticker was never `_daily_seen` (never `covered(t, "D")`), and its row for today was whatever the READ PATH's delta last
# fetched, at the moment a member happened to open the chart, never re-read after: NTDOY 12-16 stored L 12.75 C 12.763
# v 58,275 (the vendor's final, and our own 5m: L 12.65 C 12.72 v ~1.45M), PCRHY 12-16 v 38,918 against 583,574.
# `[daily-settle]` leaves a ticker's NEWEST row alone, so the wrong bar stood as the chart's most visible one for a day
# and a half. Now the tickers this store HOLDS a recent daily of that the whole-market answer lacks (DAILY_EXTRA_DAYS
# back; found once a day, at most DAILY_EXTRA_MAX, the most recently traded first) are asked BY NAME with `include_otc`,
# DAILY_EXTRA_BATCH a call, every DAILY_EXTRA_POLL_S, and their `day` joins the poll's rows and its `seen` exactly as a
# listed ticker's does. Only names the store already holds: the whole OTC market (tens of thousands of names no member
# opened) is never asked, parsed or written.
DAILY_EXTRA_DAYS = 10
DAILY_EXTRA_MAX = int(os.environ.get("BARS_LIVE_DAILY_EXTRA_MAX", "1000"))
DAILY_EXTRA_BATCH = 200
DAILY_EXTRA_POLL_S = float(os.environ.get("BARS_LIVE_DAILY_EXTRA_POLL_S", "30"))
_extra: dict = {"day": None, "names": [], "at": None, "asked": 0, "got": 0}


def _daily_extra_names(seen: set, today: int) -> list:
    """The tickers whose daily this store holds a row of in the last DAILY_EXTRA_DAYS (before today) that the whole-market
    snapshot lacks (`seen`, app symbols): found once per day and kept. [] when the store cannot be read."""
    if _extra["day"] == today:
        return _extra["names"]
    from api.services import bars_sqlite
    since = int((datetime.strptime(str(today), "%Y%m%d") - timedelta(days=DAILY_EXTRA_DAYS)).strftime("%Y%m%d"))
    names: list = []
    try:
        newest: dict = {}
        for t, ts in bars_sqlite._conn().execute(
                "SELECT ticker, ts FROM ohlcv WHERE tf='D' AND ts>=? AND ts<?", (since, today)).fetchall():
            if t not in seen and int(ts) > newest.get(t, 0):
                newest[t] = int(ts)
        names = sorted(newest, key=lambda t: (-newest[t], t))[:max(0, DAILY_EXTRA_MAX)]
    except Exception as e:  # noqa: BLE001 - no extra names, the whole-market poll goes on as before
        _log.info("[bars-live] daily extra names unreadable: %s", type(e).__name__)
    _extra.update(day=today, names=names, at=None)
    _log.info("[bars-live] daily extra names %s: %d held, not in the whole-market snapshot", today, len(names))
    return names


def _daily_extra_tickers(seen: set, today: int) -> list:
    """The by-name snapshot (`include_otc`) of `_daily_extra_names`, every DAILY_EXTRA_POLL_S: [] between asks or when
    there are none. A failed batch costs only its own names this time."""
    names = _daily_extra_names(seen, today)
    if not names:
        return []
    now = time.monotonic()
    if _extra["at"] is not None and now - _extra["at"] < DAILY_EXTRA_POLL_S:
        return []
    _extra["at"] = now
    from api.services import massive_adapter
    out: list = []
    for i in range(0, len(names), DAILY_EXTRA_BATCH):
        part = names[i:i + DAILY_EXTRA_BATCH]
        try:
            data = massive_adapter.get(
                "/v2/snapshot/locale/us/markets/stocks/tickers", data_class="bars",
                activity="bars_live_store.daily_poll_extra",
                params={"tickers": ",".join(s.replace("-", ".") for s in part), "include_otc": "true"}).value or {}
        except Exception as e:  # noqa: BLE001
            _log.info("[bars-live] daily extra snapshot failed: %s", type(e).__name__)
            continue
        out.extend(t for t in (data.get("tickers") or []) if isinstance(t, dict))
    _extra["asked"] += len(names)
    _extra["got"] += len(out)
    return out


def _write_daily(rows: list) -> int:
    """Today's daily `rows` in short transactions (the two blocks above `_seed_last_from_store`). Returns rows written."""
    n = 0
    from api.services import rth_write_budget as _rth
    paced = bool(rows) and _rth.in_market_hours()    # the slice sized by its own hold (block above DAILY_WRITE_CHUNK)
    size = min(DAILY_WRITE_CHUNK, _rth.SLICE_FIRST_ROWS) if paced else DAILY_WRITE_CHUNK
    i = 0
    while i < len(rows):
        if i:
            time.sleep(DAILY_WRITE_REST_S)              # let the writers that queued behind this slice in
        part = rows[i:i + size]
        t0 = time.monotonic()
        n += _write_rows("D", part)
        i += len(part)
        if paced:
            size = min(DAILY_WRITE_CHUNK, _rth.next_slice_rows(len(part), time.monotonic() - t0))
    return n


def _daily_poll_once(last: Optional[dict] = None) -> tuple[int, set]:
    """One whole-market snapshot (and the by-name OTC one, `_daily_extra_tickers`) -> today's daily rows. Returns (rows
    written, every ticker seen). Runs in the CHILD process (`_daily_child`): parsing a ~13k-ticker
    snapshot holds the GIL for 150-230 ms, and in the serving process that stalled
    every chart read queued behind it (measured 2026-10-14 against bars-api /health)."""
    from api.services import massive_adapter
    from api.services.vendor_symbols import app_symbol
    last = _last_daily if last is None else last
    data = massive_adapter.get(
        "/v2/snapshot/locale/us/markets/stocks/tickers", data_class="bars",
        activity="bars_live_store.daily_poll").value or {}
    tickers = data.get("tickers") or []
    if not tickers:
        return 0, set()
    today = int(datetime.now(_ET).strftime("%Y%m%d"))
    seen = {s for s in (app_symbol(t.get("ticker")) for t in tickers) if s}
    tickers = list(tickers) + _daily_extra_tickers(seen, today)
    # ⛔ NO ROW BEFORE TODAY'S REGULAR SESSION HAS OPENED. The poll runs from 04:00, and before
    # the open the snapshot's `day` can still hold the PRIOR session (2026-09-04, 2026-09-11:
    # the same object stamped with today's date drew a second copy of yesterday's candle on
    # every pre-market daily chart). The one rule for "may today's `day` be dated today" is
    # `massive._regular_session_has_opened_today` (todays_daily_bar and the today pack ask it
    # too); asked here rather than restated. Before the open nothing is written, so the stored
    # series ends at the prior session, exactly what the uncovered path serves; every ticker
    # is still reported, so daily coverage does not drop.
    from api.services import massive
    opened = massive._regular_session_has_opened_today()
    # Only bars that moved since the last poll: an unchanged ticker's stored row is
    # already exact, and rewriting ~13k rows every poll would crowd the write lock.
    cand = daily_rows_from_snapshot(tickers, today) if opened else []
    if cand and not last:
        _seed_last_from_store(last, cand, today)
    rows = [r for r in cand if last.get(r[0]) != r]
    n = _write_daily(rows)
    for r in rows:
        last[r[0]] = r
    seen = {s for s in (app_symbol(t.get("ticker")) for t in tickers) if s}
    return n, seen


# ⭐ AFTER THE CLOSE, TODAY'S ROWS TAKE THE VENDOR'S OWN DAILY BAR (2026-12-21). The snapshot's `day` keeps a print the
# vendor later takes back (SXTC 12-17: stored low 0.25, the vendor's 0.50; BRZE 12-14), and the poll stops at 20:00 with
# whatever it last saw; `[daily-settle]` leaves a ticker's NEWEST row alone, so that bar stood until the next session's
# evening settle. Once a session day, from FINAL_FROM_MIN (after the extended session's 20:00 close), the child reads the
# vendor's GROUPED daily of today, unadjusted (the snapshot's basis; a split effective tomorrow is never in it) and with
# OTC, ONE call; every row the store holds for today that differs from it is rewritten to it (same short transactions,
# same impossible-bar gate). A store row the answer lacks is left (the phantom pass's). An answer that is not proven to be
# today's whole market (status, a row of another session, fewer than FINAL_MIN_SHARE of the rows held) writes nothing and
# is asked again FINAL_RETRY_S later, until FINAL_UNTIL_MIN.
FINAL_FROM_MIN = 20 * 60 + 10
FINAL_UNTIL_MIN = 23 * 60 + 30
FINAL_RETRY_S = 600.0
FINAL_MIN_SHARE = 0.8
_final: dict = {"day": None, "tried_at": None, "written": 0, "differed": 0, "result": None}
# ⭐ (2026-12-23) THE FINAL MARK: the worker's evening D (ffseed_dfirst) may publish a session's daily to devices only once
# THIS pass has made the served rows the vendor's grouped daily. A stored fact on R2 (the worker cannot read this process),
# written by the parent when the child reports a pass whose answer was proven ("ok"), never for an unproven one.
FINAL_MARK_KEY = "bars-final/daily.json"
# (2026-12-23, review of #6190 F3) BESIDE THE MARK, THE ROWS THIS PROCESS SERVES: every stored daily row of the session as
# it stands right after the pass (`_session_rows`), so the worker can compare its own rows with the server's, ticker by
# ticker, and leave out of the evening D every ticker whose row is not the server's (ffseed_dfirst.compare). Uploaded
# BEFORE the mark, which names its sha256: a mark without one (rows unreadable, upload failed) gives the worker no rows,
# and it then publishes nothing. ~12.6k rows, ~0.2 MB gzipped, once a night.
FINAL_ROWS_KEY = "bars-final/daily-rows.json.gz"


def final_mark(day: int, at: float, written: int, differed: int, held: int,
               rows_sha256: Optional[str] = None, rows: Optional[int] = None) -> bytes:
    """The mark's bytes: {kind, day (YYYY-MM-DD), at (unix s of the pass), written, differed, held} and, when the rows
    file is up, {rows_sha256, rows}."""
    d = str(int(day))
    out = {"kind": "bars-daily-final", "day": f"{d[:4]}-{d[4:6]}-{d[6:]}", "at": float(at),
           "written": int(written), "differed": int(differed), "held": int(held)}
    if rows_sha256:
        out.update(rows_sha256=str(rows_sha256), rows=int(rows or 0))
    return json.dumps(out, sort_keys=True, separators=(",", ":")).encode("ascii")


def _session_rows(day: int) -> Dict[str, tuple]:
    """Every stored daily row of `day` (YYYYMMDD): {ticker: (o, h, l, c, v)}, the rows this process serves."""
    from api.services import bars_sqlite
    return {t: (float(o), float(h), float(l), float(c), int(v or 0)) for t, o, h, l, c, v in bars_sqlite._conn().execute(
        "SELECT ticker, o, h, l, c, v FROM ohlcv WHERE tf='D' AND ts=?", (int(day),)).fetchall()}


def rows_blob(day: int, rows: Dict[str, tuple]) -> bytes:
    """The rows file's bytes (deterministic gzip of {day, rows: {ticker: [o, h, l, c, v]}})."""
    import gzip
    d = str(int(day))
    body = json.dumps({"day": f"{d[:4]}-{d[4:6]}-{d[6:]}", "rows": {t: list(r) for t, r in rows.items()}},
                      sort_keys=True, separators=(",", ":")).encode("ascii")
    return gzip.compress(body, mtime=0)


def _publish_final_mark(info: dict) -> bool:
    """Parent side: upload the rows file (when the child sent it), then the mark of a proven pass naming it. Never raises
    (no mark: the worker publishes no evening D)."""
    try:
        import hashlib
        from api.services import data_sync
        blob, sha = info.get("rows_gz"), None
        if isinstance(blob, (bytes, bytearray)) and blob:
            if data_sync.put_bytes(FINAL_ROWS_KEY, bytes(blob), "application/gzip"):
                sha = hashlib.sha256(bytes(blob)).hexdigest()
            else:
                _log.warning("[bars-live] daily final %s: the rows file could not be uploaded", info.get("day"))
        body = final_mark(info["day"], info["at"], info["written"], info["differed"], info["held"],
                          rows_sha256=sha, rows=info.get("rows"))
        ok = bool(data_sync.put_bytes(FINAL_MARK_KEY, body, "application/json"))
        if not ok:
            _log.warning("[bars-live] daily final %s: the mark could not be uploaded", info.get("day"))
        return ok
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-live] daily final mark failed: %s", e)
        return False


def _daily_final_due(now: datetime) -> bool:
    if now.weekday() >= 5 or not (FINAL_FROM_MIN <= now.hour * 60 + now.minute < FINAL_UNTIL_MIN):
        return False
    today = int(now.strftime("%Y%m%d"))
    try:
        from api.services.bars_fetch import _is_nyse_holiday
        if _is_nyse_holiday(today):
            return False
    except Exception:
        pass
    if _final["day"] == today:
        return False
    t = _final["tried_at"]
    return t is None or time.monotonic() - t >= FINAL_RETRY_S


def final_grouped(iso: str, held: int, *, adjusted: bool = False,
                  activity: str = "bars_live_store.daily_final") -> tuple:
    """The vendor's GROUPED daily of the session `iso`, with OTC, ONE call: (its rows as `daily_rows_from_snapshot`
    gives them, None) when the answer is PROVEN to be that session's whole market (status OK, one page, every row stamped
    that session, at least FINAL_MIN_SHARE of the `held` rows the caller's store holds of it); else (None, why), and the
    caller writes nothing. ONE proof for both stores: bars-api's post-close pass (`_daily_final_once`, unadjusted: the
    snapshot's basis) and the worker's before its packs are built (ffseed_daily_final, adjusted: its store's basis)."""
    from api.services import massive_adapter
    from api.services.bars_daily_holes import session_of_grouped_row
    data = massive_adapter.get(
        f"/v2/aggs/grouped/locale/us/market/stocks/{iso}", data_class="bars", activity=activity,
        params={"adjusted": "true" if adjusted else "false", "include_otc": "true"}).value or {}
    got = data.get("results") or []
    if (data.get("status") != "OK" or data.get("next_url") or not got
            or len(got) < FINAL_MIN_SHARE * held
            or any(session_of_grouped_row(r) != iso for r in got)):
        return None, f"unproven ({len(got)} rows, {held} held)"
    return daily_rows_from_snapshot(
        ({"ticker": r.get("T"), "day": {k: r.get(k) for k in ("o", "h", "l", "c", "v")}} for r in got),
        int(iso.replace("-", ""))), None


def _daily_final_once(last: Optional[dict] = None, now: Optional[datetime] = None) -> int:
    """The post-close re-read of today's daily rows (block above). Returns rows written; -1 when the answer was not
    proven (nothing written, asked again later)."""
    from api.services import bars_sqlite
    last = _last_daily if last is None else last
    now = now or datetime.now(_ET)
    today = int(now.strftime("%Y%m%d"))
    _final["tried_at"] = time.monotonic()
    iso = now.strftime("%Y-%m-%d")
    stored = {t: (float(o), float(h), float(l), float(c), int(v or 0)) for t, o, h, l, c, v in bars_sqlite._conn().execute(
        "SELECT ticker, o, h, l, c, v FROM ohlcv WHERE tf='D' AND ts=?", (today,)).fetchall()}
    vendor, why = final_grouped(iso, len(stored))
    if vendor is None:
        _final["result"] = why
        _log.info("[bars-live] daily final %s: %s", today, _final["result"])
        return -1
    rows = [r for r in vendor if r[0] in stored and stored[r[0]] != tuple(r[2:7])]
    n = _write_daily(rows)
    for r in rows:
        last[r[0]] = r
    _final.update(day=today, written=n, differed=len(rows), result="ok", held=len(stored), at=time.time())
    _log.info("[bars-live] daily final %s: %d of %d held rows differed from the vendor's, %d written",
              today, len(rows), len(stored), n)
    return n


# ⭐ THE POLL WRITES TODAY'S BAR WITHOUT LOOKING BEHIND IT (2026-12-10): a ticker whose stored daily stopped days ago is
# then up to date by its newest bar, and the read path's own delta, which reaches back to the newest bar
# (`bars_fetch._delta_days`), never reaches past today. So once a day, from REACH_FROM on (well after the open), the
# tickers whose bar BEFORE today's is older than the previous session get that delta from THAT bar: most traded first, at
# most REACH_MAX, one every REACH_PAUSE_S, on the warm share of the delta slots. Today's bar is still written at once:
# skipped, a chart opened meanwhile would wait for the vendor (a daily missing today is read before it is answered). The
# quiet names this also asks (no trade yesterday) are the reason for the cap; what it leaves, the nightly repair finds.
REACH_FROM = 10 * 60
REACH_MAX = 600
REACH_PAUSE_S = 1.0
_reach = {"running": False, "day": None, "found": 0, "asked": 0}


def _behind(rows, now: datetime) -> list:
    """[(ticker, the stored daily before today's)] of today's poll `rows` whose daily skips the previous session, the most
    traded first."""
    from api.services import bars_sqlite
    today, prev = int(now.strftime("%Y%m%d")), _prev_session_ymd(now)
    c, out = bars_sqlite._conn(), []
    for sym, ymd, _o, _h, _l, cl, v in rows:
        if ymd != today:
            continue
        r = c.execute("SELECT MAX(ts) FROM ohlcv WHERE ticker=? AND tf='D' AND ts<?", (sym, today)).fetchone()[0]
        if r is not None and int(r) < prev:
            out.append((float(cl) * float(v), sym, int(r)))
    return [(sym, ts) for _t, sym, ts in sorted(out, key=lambda x: -x[0])]


def _reach_back(names: list, day: int) -> None:
    from api.services import bars_fetch as bf
    bf.set_background_caller(True)
    try:
        for sym, ts in names[:REACH_MAX]:
            if not _in_daily_window(datetime.now(_ET)):
                break
            try:
                bf._bounded_date_delta(sym, "D", ts)
            except Exception as e:  # noqa: BLE001 - one ticker never ends it
                _log.info("[bars-live] daily reach-back %s: %s", sym, type(e).__name__)
            _reach["asked"] += 1
            time.sleep(REACH_PAUSE_S)
    finally:
        _reach["running"] = False
        _log.info("[bars-live] daily reach-back %s: %d found, %d asked", day, _reach["found"], _reach["asked"])


def _start_reach(names: list, day: int) -> None:
    if _reach["running"] or _reach["day"] == day:
        return
    _reach.update(running=True, day=day, found=len(names), asked=0)
    threading.Thread(target=_cpu_pin.bg(_reach_back), args=(names, day), daemon=True, name="bars-live-daily-reach").start()


def _report_behind(q, last: dict, told: dict) -> None:
    """The child's, after a poll: once a day, from REACH_FROM."""
    now = datetime.now(_ET)
    today = int(now.strftime("%Y%m%d"))
    if now.hour * 60 + now.minute < REACH_FROM or told.get("day") == today or not last:
        return
    names = _behind(last.values(), now)
    told["day"] = today
    if names:
        q.put(("behind", today, names))


def _final_step(q, last: dict, now: Optional[datetime] = None, rows: Optional[Callable[[int], Dict[str, tuple]]] = None) -> int:
    """The child's post-close pass (`_daily_final_once`) and, ONLY for a proven answer, its report to the parent, which
    publishes the rows file and the final mark (FINAL_ROWS_KEY, FINAL_MARK_KEY). Returns the pass's count (-1: unproven,
    nothing reported). The one report a night that is not a few bytes: the session's rows, gzipped (~0.2 MB)."""
    n = _daily_final_once(last) if now is None else _daily_final_once(last, now)
    if isinstance(n, int) and n >= 0 and _final.get("result") == "ok":
        info = {k: _final[k] for k in ("day", "at", "written", "differed", "held")}
        try:
            got = (rows or _session_rows)(int(info["day"]))
            info.update(rows_gz=rows_blob(info["day"], got), rows=len(got))
        except Exception as e:  # noqa: BLE001 - no rows file: the mark names none, the worker publishes no evening D
            _log.warning("[bars-live] daily final %s: the session's rows could not be read (%s)", info.get("day"), e)
        q.put(("final", 0, info))
    return n


def _daily_child(q, poll_s: float) -> None:
    """Long-lived child process: poll, write, and report (time, rows, NEW tickers) to
    the parent. Only new tickers cross the pipe, so a report is a few bytes."""
    last: dict = {}
    reported: set = set()
    told: dict = {}
    while True:
        try:
            if enabled() and _in_daily_window(datetime.now(_ET)):
                n, seen = _daily_poll_once(last)
                if seen:
                    fresh = seen - reported
                    reported |= fresh
                    q.put(("ok", n, sorted(fresh)))
                _report_behind(q, last, told)
            elif enabled() and _daily_final_due(datetime.now(_ET)):
                _final_step(q, last)
        except Exception as e:  # noqa: BLE001
            try:
                q.put(("err", 0, str(e)[:200]))
            except Exception:
                pass
        time.sleep(poll_s)


def apply_daily_report(msg) -> None:
    """Parent side of the child's report."""
    kind, n, payload = msg
    if kind == "final":
        _publish_final_mark(payload)
        return
    if kind == "behind":
        _start_reach(payload, n)
        return
    if kind != "ok":
        _log.warning("[bars-live] daily poll failed: %s", payload)
        return
    with _lock:
        _daily_seen.update(payload or ())
        _state["daily_last_ok_mono"] = _now_mono()
        wall = _state["daily_last_ok_wall"] = time.time()
        _state["daily_rows_written"] += int(n or 0)
        _state["daily_polls"] += 1
    _save_daily_ok(wall)


def _daily_listener(q) -> None:
    while True:
        try:
            apply_daily_report(q.get())
        except Exception as e:  # noqa: BLE001
            _log.warning("[bars-live] daily listener error: %s", e)
            time.sleep(1)


def _daily_loop() -> None:
    """In-process fallback, used only if the child process cannot start."""
    while True:
        try:
            if enabled() and _in_daily_window(datetime.now(_ET)):
                n, seen = _daily_poll_once()
                if seen:
                    apply_daily_report(("ok", n, sorted(seen)))
        except Exception as e:  # noqa: BLE001
            _log.warning("[bars-live] daily poll failed: %s", e)
        time.sleep(DAILY_POLL_S)


def _start_daily() -> str:
    try:
        import multiprocessing as mp
        ctx = mp.get_context("spawn")
        q = ctx.Queue()
        p = ctx.Process(target=_daily_child, args=(q, DAILY_POLL_S), daemon=True,
                        name="bars-live-daily")
        p.start()
        threading.Thread(target=_cpu_pin.bg(_daily_listener), args=(q,), daemon=True,
                         name="bars-live-daily-listener").start()
        return f"process pid={p.pid}"
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-live] daily child process failed (%s); polling in-process", e)
        threading.Thread(target=_cpu_pin.bg(_daily_loop), daemon=True, name="bars-live-daily").start()
        return "thread"


# ── SETTLE: AFTER THE CLOSE, THE VENDOR'S HISTORICAL AGGREGATES WIN OVER THE STREAM (2026-11-26) ──────────────────────────
# ⛔ "THE STREAM WINS FOREVER" ENDS HERE (the candle-accuracy audit, class 2). Every live 1m/5m row is the vendor's AM bar,
# emitted at the minute's end; trades corrected or cancelled after that, and trades reported late, reach the vendor's
# historical aggregates but never the AM, and every repair here keeps the stream's minute over the provider's. So a
# print the vendor later corrected stayed in our store forever (SPY 2026-11-19 15:45: a high $13.77 above TradingView's,
# from the AM). Once a trading day's extended session has closed (SETTLE_AFTER_CLOSE_MIN after it: 20:30 ET, or 17:30 on
# an early close; NEVER during the session's load), every ticker this tier covered that day is re-read from the vendor's
# historical aggregates: 5m for each covered ticker, 1m for each 1m-covered one, one page each. A row that differs is
# replaced (the vendor's word, written with this pass's check instant), a row the vendor lacks is LEFT and counted (an
# empty or failed answer never erases what the stream stored), and a ticker whose 5m changed has its 15m/30m/60m of that
# day re-derived from the corrected 5m, where that series is stored. Once per day: the day it ran is kept in bars.db
# (`live_settle_done`), so a restart after the pass does not run it again.
# COST: |covered 5m| + |covered 1m| provider calls per trading day (one page each: a 5m day is 192 rows, a 1m day 960),
# through `_fetch` (bars_fetch._fetch_intraday_range, the same client as the backfill), SETTLE_WORKERS at a time, and
# never more than SETTLE_BUCKET_SHARE of the Massive bucket (`_settle_take`: half of 300/min = 150/min, so ~3,742 calls
# take ~25 minutes and after-hours interactive calls keep the other half). Kill switch: BARS_LIVE_SETTLE_ENABLED=0.
#
# ⭐ MATERIAL DIFFERENCES ONLY (#2774 review, M2). Every replaced row below a series' seal bumps its `history_rev`, and a
# client holding that series then does a FULL read instead of a delta, at the 09:30 open. An exact compare would bump
# most of ~3.7k series every night for a few late-reported shares. So a row is replaced only when its O/H/L/C differ at
# the store's grain (bars_fetch.PRICE_DP, 4 dp) or its volume differs by more than max(SETTLE_VOL_REL x the vendor's,
# SETTLE_VOL_ABS shares); a smaller difference is counted (`rows_immaterial`), never written. SPY's $13.77 false high
# is material; 40 late shares on a 30,000-share bar are not.
SETTLE_ENABLED = os.environ.get("BARS_LIVE_SETTLE_ENABLED", "1") == "1"
SETTLE_AFTER_CLOSE_MIN = int(os.environ.get("BARS_LIVE_SETTLE_AFTER_MIN", "30"))
SETTLE_WORKERS = max(1, int(os.environ.get("BARS_LIVE_SETTLE_WORKERS", "4")))
SETTLE_VOL_REL = float(os.environ.get("BARS_LIVE_SETTLE_VOL_REL", "0.02"))
SETTLE_VOL_ABS = int(os.environ.get("BARS_LIVE_SETTLE_VOL_ABS", "100"))
SETTLE_BUCKET_SHARE = min(0.5, max(0.05, float(os.environ.get("BARS_LIVE_SETTLE_BUCKET_SHARE", "0.5"))))
#: The half-day gap rebuild (`halfday_gap`): inside the settle on a half day, and the one-off backfill of past ones.
HALFDAY_GAP_ENABLED = os.environ.get("BARS_LIVE_HALFDAY_GAP_ENABLED", "1") == "1"
#: The targeted stored-bar spike repair (`spike_repair`): today inside the settle, and a backfill of recent days.
SPIKE_REPAIR_ENABLED = os.environ.get("BARS_LIVE_SPIKE_REPAIR_ENABLED", "1") == "1"
#: ⭐ THE SETTLE RECONCILES TODAY TO THE VENDOR (owner ruling 2026-11-29: the vendor is the authority for sealed history,
#: except over a deliberate trade-level repair). The settle replaced material differences but KEPT every row the vendor
#: lacks and re-derived 15m/30m/60m from that 5m, so each day's stream-only prints (a late or excluded print, ABG
#: 11-16 09:45 h199.23) were sealed in and baked into the derived tiers. With this on, the day's in-session rows the
#: vendor lacks are deleted and the derived tiers reconciled by THE SAME code as the reseal backfill
#: (`reseal_backfill._assess` / `_apply_derived`: the half-day gap and recorded spike repairs exempt, the gap guards),
#: plus two guards of the settle's own: the vendor read must be SETTLED (taken at least SETTLE_RECONCILE_AFTER_MIN after
#: the extended close: same-day aggregates still fill in shortly after it) and HOLD the day (its bar count at least
#: SETTLE_RECONCILE_RATIO of the store's in-session rows); either failing, nothing is deleted that day (the replacements
#: still land) and no seal advances. Default OFF until armed (read at import: flipping it takes a restart).
SETTLE_RECONCILE = os.environ.get("BARS_LIVE_SETTLE_RECONCILE", "0") == "1"
SETTLE_RECONCILE_AFTER_MIN = int(os.environ.get("BARS_LIVE_SETTLE_RECONCILE_AFTER_MIN", "30"))
SETTLE_RECONCILE_RATIO = float(os.environ.get("BARS_LIVE_SETTLE_RECONCILE_RATIO", "0.8"))
_settle: dict = {"done_ymd": None, "running": False, "tickers": 0, "changed_tickers": 0, "rows_replaced": 0,
                 "rows_vendor_lacks": 0, "rows_immaterial": 0, "derived_rows": 0, "failed": 0, "seals_touched": 0,
                 "seals_advanced": 0, "started_at": None, "finished_at": None}
_SETTLE_DDL = ("CREATE TABLE IF NOT EXISTS live_settle_done ("
               "id INTEGER PRIMARY KEY CHECK (id = 1), ymd INTEGER NOT NULL, saved_at REAL NOT NULL)")
_settle_bucket = {"tokens": None, "at": None}
_settle_bucket_lock = threading.Lock()


def _settle_rate_per_min() -> float:
    """The settle's own ceiling: SETTLE_BUCKET_SHARE of the Massive bucket's (per process, like that bucket)."""
    from api.services import massive
    return max(1.0, float(massive._MASSIVE_RATE_LIMIT_PER_MIN) * SETTLE_BUCKET_SHARE)


def _settle_take() -> None:
    """Block until the settle may make one more vendor call. Its own token bucket (one minute's worth of burst),
    taken BEFORE the shared Massive bucket, so the settle never spends more than its share of it."""
    rate = _settle_rate_per_min()
    while True:
        with _settle_bucket_lock:
            now = time.monotonic()
            b = _settle_bucket
            if b["at"] is None:
                b["tokens"], b["at"] = rate, now
            b["tokens"] = min(rate, b["tokens"] + (now - b["at"]) * rate / 60.0)
            b["at"] = now
            if b["tokens"] >= 1.0:
                b["tokens"] -= 1.0
                return
            wait = (1.0 - b["tokens"]) * 60.0 / rate
        time.sleep(min(wait, 1.0))


def _material(b: dict, r) -> bool:
    """The vendor's bar `b` differs from the stored row `r` (ts, o, h, l, c, v) enough to write (see the block above)."""
    if r is None:
        return True                       # a bucket the store lacks: the vendor's row fills it
    try:
        from api.services.bars_fetch import PRICE_DP
        for k, x in (("o", r[1]), ("h", r[2]), ("l", r[3]), ("c", r[4])):
            if round(float(b[k]), PRICE_DP) != round(float(x), PRICE_DP):
                return True
        bv, sv = int(b.get("v") or 0), int(r[5] or 0)
        return abs(bv - sv) > max(SETTLE_VOL_REL * bv, SETTLE_VOL_ABS)
    except Exception:                      # noqa: BLE001 - unreadable: rewrite it
        return True


def _save_settle_marker(ymd: int) -> None:
    from api.services import bars_sqlite
    try:
        with bars_sqlite._WRITE_LOCK:
            c = bars_sqlite._conn()
            c.execute(_SETTLE_DDL)
            c.execute("INSERT OR REPLACE INTO live_settle_done(id, ymd, saved_at) VALUES (1, ?, ?)",
                      (int(ymd), time.time()))
            c.commit()
    except Exception as e:  # noqa: BLE001 - the in-memory marker still holds for this process
        _log.warning("[bars-live] settle marker save failed: %s", e)


# ── RESUMABLE PER SERIES (2026-12-01): bars-api deployed at 02:05Z and 03:31Z tonight, and each restart threw away
#    the pass in progress: a 1-2 h settle under ~20-30 min deploys may never finish. Each settled series of the day is
#    appended to a small file beside the data (never bars.db: no write lock taken per series); a restarted pass for
#    the same day skips what it holds; the day's file is removed once the day is marked done.
_progress_lock = threading.Lock()


def _progress_path(ymd: int) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), f"live_settle_progress_{int(ymd)}.txt")


def _progress_load(ymd: int) -> set:
    """The (sym, tf) pairs already settled for the day (empty when none, or unreadable: the pass then redoes them)."""
    try:
        with open(_progress_path(ymd), encoding="utf-8") as f:
            return {tuple(line.split()) for line in f if len(line.split()) == 2}
    except OSError:
        return set()


def _progress_add(ymd: int, sym: str, tf: str) -> None:
    try:
        with _progress_lock, open(_progress_path(ymd), "a", encoding="utf-8") as f:
            f.write(f"{sym} {tf}\n")
    except OSError as e:  # a lost line only costs a restarted pass one re-settled series
        _log.debug("[bars-live] settle progress write failed: %s", e)


def _progress_clear(upto_ymd: int) -> None:
    """Remove the progress files of every day up to and including `upto_ymd` (settled)."""
    d = os.environ.get("DATA_DIR", "/data")
    try:
        for name in os.listdir(d):
            for pre, suf in (("live_settle_progress_", ".txt"), ("live_settle_resume_", ".json")):
                if name.startswith(pre) and name.endswith(suf):
                    try:
                        if int(name[len(pre):-len(suf)]) <= int(upto_ymd):
                            os.remove(os.path.join(d, name))     # (and the day's auto-resume state: it is settled)
                    except (ValueError, OSError):
                        continue
    except OSError:
        pass


def _load_settle_marker() -> Optional[int]:
    """At boot: the day the last pass settled, from bars.db (none on a fresh or replaced database)."""
    from api.services import bars_sqlite
    try:
        row = bars_sqlite._conn().execute("SELECT ymd FROM live_settle_done WHERE id = 1").fetchone()
    except Exception:  # noqa: BLE001 - no table yet
        return None
    if row and row[0]:
        _settle["done_ymd"] = int(row[0])
        return int(row[0])
    return None


def _settle_touch_seal(sym: str, tf: str, checked_at: float) -> bool:
    """Advance a sealed series' check instant to this pass's, so a repair that CHECKED before the pass but writes
    after it cannot overwrite the settled rows inside the seal (`bars_sqlite._drop_stale_sealed`). The sealed span
    itself is not moved. A series with no seal has nothing to protect this way."""
    from api.services import bars_sqlite
    cur = bars_sqlite.series_meta(sym, tf).get("sealed_through")
    if cur is None:
        return False
    bars_sqlite.record_sealed(sym, tf, float(cur), float(cur), float(checked_at))
    return True


# ⭐ THE SETTLE ADVANCES THE SEAL (2026-11-29). A covered series is never healed from the provider on the read path (the
# stream's proof keeps it current, bars_fetch._needs_fresh), and a seal is written only by a provider rewrite, so from
# the day coverage was armed (bars-api 2026-11-17) every covered series' `sealed_through` stood still: `complete_through`
# was null for every covered intraday answer, nothing a member held ever sealed, and the edge's tail split never had a
# closed half. The settle IS a provider rewrite of the whole day, so it now advances the seal over that day, under two
# conditions, each necessary:
#   (i)  THE DAY CAME FROM THE PROVIDER. The vendor answered (a paginated, raising fetch of the whole extended session:
#        a failure never reads as an answer) and holds every row we store for the day (`lacks == 0`): a row only the
#        stream wrote is not the vendor's word and is never sealed. Rows that differed materially were replaced; the
#        rest agree with the vendor within the settle's own tolerance.
#   (ii) CONTIGUITY. The series' seal already reaches the previous session's end (`_prev_session_end`): no bucket exists
#        between that end and this day's start, so the vendor's rewrite of the day continues the proof. The seal op's
#        window starts at that end and the store's own rule enforces it (`bars_sqlite._apply_seal`: window start <=
#        current seal; one guard, not two). A series with NO seal is not sealed here (nothing below the day was proven).
# A derived series this settle re-derived from the corrected 5m (15m/30m/60m) advances on the same day under the same
# two conditions, its own seal judged, AND only when every row it stores for the day is one the 5m derives
# (`_settle_rederive` "clean"): a stored row with no base behind it is not the provider's word.
# ⚠ TOLERANCE: the settle writes only MATERIAL differences (SETTLE_VOL_REL / SETTLE_VOL_ABS on volume, PRICE_DP on
# prices), so a sealed row may carry the stream's volume within that tolerance of the vendor's. A later exact write of
# such a row (a heal, a merge) is then a change inside the seal: a HISTORY write that moves history_rev, as any change
# to sealed rows does. The seal stops at the session's end (`hi`), never past the check minus SEAL_LAG_S.
# A seal that fell behind before this (the 11-17 gap) is caught up by the one-off reseal backfill, not here.
def _prev_session_end(d: datetime) -> Optional[float]:
    """The end (unix s) of the extended session of the trading day before `d`'s, or None (no calendar answer)."""
    from datetime import timedelta
    from api.services import bars_fetch
    day = d.astimezone(_ET)
    for _ in range(14):
        day = day - timedelta(days=1)
        if bars_fetch._is_trading_day_ymd(day):
            return float(bars_fetch._session_window(day, "eth")[1])
    return None


#: (review of #3354) A DELETE NEEDS TWO READS: a row the vendor lacks at the settle (+30 min) is only recorded PENDING
#: (its stored values as the snapshot); it is deleted when a LATER pass's vendor read still lacks it and the stored row
#: still equals the snapshot (a thin print the vendor publishes late, or a late live fold, is never erased).
_PENDING_DDL = ("CREATE TABLE IF NOT EXISTS settle_pending_deletes (sym TEXT NOT NULL, tf TEXT NOT NULL, ts INTEGER NOT "
                "NULL, o REAL, h REAL, l REAL, c REAL, v INTEGER, at REAL NOT NULL, PRIMARY KEY (sym, tf, ts)) "
                "WITHOUT ROWID")


#: (review of #3354, P1) a pending key is EXPIRED (forgotten, never deleted) after this many sessions, and the table is
#: capped: past the cap no new key is recorded (the row stays; the day advances no seal over it).
PENDING_EXPIRE_SESSIONS = 5
PENDING_MAX = int(os.environ.get("BARS_LIVE_SETTLE_PENDING_MAX", "200000"))
#: (P4) the second read must come at least this long after the first (a crash-restart re-run minutes later is not one)
PENDING_MIN_AGE_S = 6 * 3600


def _pending_put(sym: str, tf: str, rows: dict) -> int:
    """Record `rows` ({ts: (ts, o, h, l, c, v)}) pending; returns how many were recorded (0 past PENDING_MAX)."""
    from api.services import bars_sqlite
    if not rows:
        return 0
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        c.execute(_PENDING_DDL)
        n = c.execute("SELECT COUNT(*) FROM settle_pending_deletes").fetchone()[0]
        if n + len(rows) > PENDING_MAX:
            return 0
        c.executemany("INSERT OR IGNORE INTO settle_pending_deletes VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                      [(sym.upper(), str(tf), int(t), *r[1:6], time.time()) for t, r in sorted(rows.items())])
        c.commit()
    return len(rows)


def _pending_expire(before_ts: float) -> int:
    """Forget pending keys whose ROW lies before `before_ts` (PENDING_EXPIRE_SESSIONS sessions back). Never a delete of
    a bar. Returns how many were forgotten."""
    from api.services import bars_sqlite
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        try:
            n = c.execute("DELETE FROM settle_pending_deletes WHERE ts < ?", (float(before_ts),)).rowcount
        except Exception:  # noqa: BLE001 - no table yet
            return 0
        c.commit()
    return int(n or 0)


def _expire_before(d: datetime) -> Optional[float]:
    """The start of the session PENDING_EXPIRE_SESSIONS trading days before `d`'s."""
    from api.services import bars_fetch
    day = d.astimezone(_ET)
    seen = 0
    for _ in range(30):
        day = day - timedelta(days=1)
        if bars_fetch._is_trading_day_ymd(day):
            seen += 1
            if seen >= PENDING_EXPIRE_SESSIONS:
                return float(bars_fetch._session_window(day, "eth")[0])
    return None


def _pending_get(sym: str, tf: str, before: float) -> dict:
    """{ts: (ts, o, h, l, c, v)} pending for (sym, tf), recorded before `before`. READ-ONLY."""
    from api.services import bars_sqlite
    try:
        return {int(r[0]): tuple(r) for r in bars_sqlite._conn().execute(
            "SELECT ts, o, h, l, c, v FROM settle_pending_deletes WHERE sym=? AND tf=? AND at<?",
            (sym.upper(), str(tf), float(before))).fetchall()}
    except Exception:  # noqa: BLE001 - no table yet
        return {}


def _pending_drop(sym: str, tf: str, keys) -> None:
    from api.services import bars_sqlite
    keys = [int(k) for k in keys]
    if not keys:
        return
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        c.execute(_PENDING_DDL)
        c.executemany("DELETE FROM settle_pending_deletes WHERE sym=? AND tf=? AND ts=?",
                      [(sym.upper(), str(tf), k) for k in keys])
        c.commit()


def _settle_confirm_pending(sym: str, tf: str, pass_started: float, seals_before: dict) -> dict:
    """The SECOND read, ONE SESSION AT A TIME (review of #3354, P2): for each session holding pending keys recorded at
    least PENDING_MIN_AGE_S before this pass (P4), the vendor's bars of that session's own extended window; a session
    the vendor answered nothing for, or whose answer fails the first read's guards (a run of lacking bars, too much
    lacking volume), confirms nothing and keeps its keys pending. A key still lacking whose row still equals its
    snapshot is deleted, its undo row written IN the delete's transaction for exactly the keys deleted (P3); a key the
    vendor now holds, or whose row changed, is dropped from pending. {deleted, derived, derived_deleted, lo}."""
    from api.services import bars_fetch, bars_sqlite
    from api.services import reseal_backfill as rb
    out = {"deleted": 0, "derived_deleted": 0, "derived": 0, "lo": None}
    pend = _pending_get(sym, tf, float(pass_started) - PENDING_MIN_AGE_S)
    if not pend:
        return out
    by_day = {}
    for t, r in pend.items():
        by_day.setdefault(datetime.fromtimestamp(int(t), _ET).date(), {})[t] = r
    for day, keys in sorted(by_day.items()):
        slo, shi = (int(x) for x in bars_fetch._session_window(datetime(day.year, day.month, day.day, 12,
                                                                              tzinfo=_ET), "eth"))
        _settle_take()
        got = [b for b in _fetch(sym, int(tf), slo * 1000, shi * 1000 - 1) if slo <= int(b["t"]) < shi]
        a = rb._assess(sym, tf, slo, shi, got, defer_last=False)
        from api.services.extended_session import inside as _in_session
        in_sess = sum(1 for t in a["stored"] if _in_session(t) and not rb._vendor_blind(t))
        if a["refuse"] or len(got) < SETTLE_RECONCILE_RATIO * in_sess:
            # (and the ratio guard, per session, as on the first read)
            # the first read's guards on THIS session (a session the vendor answered nothing for is one: the
            # whole-session gap): nothing confirmed, the keys stay pending
            continue
        lacking = set(a["delete"])
        stored = a["stored"]
        still = {t: r for t, r in keys.items() if t in lacking and stored.get(t) is not None
                 and tuple(stored[t][1:6]) == tuple(r[1:6])}
        gone = []
        if still:
            gone = bars_sqlite.delete_rows_if_unchanged(
                sym, tf, still, before_commit=lambda c, g: rb._log_in_txn(c, sym, tf, stored, g, "settle-delete"))
            out["deleted"] += len(gone)
            if tf == "5" and gone:
                d, dd, _k, _c = rb._apply_derived(sym, slo, shi, gone, time.time())
                out["derived"] += d
                out["derived_deleted"] += dd
            out["lo"] = slo if out["lo"] is None else min(out["lo"], slo)
        _pending_drop(sym, tf, keys.keys())
    return out


def _settle_reconcile(sym: str, tf: str, lo: int, hi: int, got: list, checked_at: float,
                      prev_end: Optional[float], seals_before: dict, now: Optional[float] = None) -> dict:
    """Reconcile `sym`'s `tf` day [lo, hi) to the vendor's answer `got` (the block above SETTLE_RECONCILE): the day's
    lacking rows are recorded PENDING (deleted only on a later confirming read: `_settle_confirm_pending`); the
    pending keys of earlier days are confirmed now. A refused day reconciles nothing, and its derived tiers are only
    re-derived write-only (never a delete). {deleted, derived, derived_deleted, pending, refused, advanced}."""
    from api.services import bars_fetch, bars_sqlite
    from api.services import reseal_backfill as rb
    from api.services.extended_session import inside as _in_session
    from api.services.bar_contract import SEAL_LAG_S
    out = {"deleted": 0, "derived": 0, "derived_deleted": 0, "pending": 0, "refused": None, "advanced": 0}
    a = rb._assess(sym, tf, lo, hi, got, defer_last=False)
    in_sess = sum(1 for t in a["stored"] if _in_session(t) and not rb._vendor_blind(t))
    ymd = int(datetime.fromtimestamp(int(lo), _ET).strftime("%Y%m%d"))
    day0 = datetime.fromtimestamp(int(lo), _ET).replace(hour=0, minute=0, second=0, microsecond=0)
    settled_at = day0.timestamp() + (bars_fetch._ext_close_minutes(ymd) + SETTLE_RECONCILE_AFTER_MIN) * 60
    if a["refuse"]:
        out["refused"] = a["refuse"]
    elif float(checked_at) < settled_at:
        out["refused"] = "the vendor read was taken before the day settled"
    elif len(got) < SETTLE_RECONCILE_RATIO * in_sess:
        out["refused"] = f"the vendor holds {len(got)} bars against {in_sess} stored: under the ratio"
    if out["refused"] is not None:
        # (F1) a refused day deletes NOTHING: its derived tiers are only re-derived write-only, as before
        if tf == "5":
            out["derived"], _held, _clean = _settle_rederive(sym, lo, hi, checked_at)
        return out
    # the earlier passes' pending keys FIRST: the second read confirms them (or drops them)
    earlier = set(_pending_get(sym, tf, float("inf")))
    conf = _settle_confirm_pending(sym, tf, float(checked_at), seals_before)
    # the day's NEW lacking rows: PENDING (the first read), never deleted tonight
    new = [t for t in a["delete"] if t not in earlier]
    if new:
        _pending_put(sym, tf, {t: a["stored"][t] for t in new})
        out["pending"] = len(new)            # recorded or not (past the cap), the day advances no seal over them
    out["deleted"], out["derived_deleted"] = conf["deleted"], conf["derived_deleted"]
    out["derived"] += conf["derived"]
    clean = []
    if tf == "5":
        d, ddel, _kept, clean = rb._apply_derived(sym, lo, hi, [], checked_at)
        out["derived"] += d
        out["derived_deleted"] += ddel
    # a pending row is still stored and unconfirmed: the day is not the vendor's word yet, so no seal advances over it
    if out["pending"]:
        return out
    ck = time.time() if (out["deleted"] or out["derived_deleted"]) else float(checked_at)
    start = float(prev_end) if prev_end is not None else None
    if conf["lo"] is not None and start is not None:
        start = min(start, float(conf["lo"]))      # the confirming read verified from that session on
    for tf_ in [tf] + list(clean):
        cur = seals_before.get(tf_)
        if start is None or cur is None or float(cur) < float(start):
            continue
        bars_sqlite.record_sealed(sym, tf_, min(float(hi), ck - SEAL_LAG_S), start, ck)
        after = bars_sqlite.series_meta(sym, tf_).get("sealed_through")
        if after is not None and float(after) > float(cur):
            out["advanced"] += 1
    return out


def _settle_advance_seal(sym: str, tf: str, hi: int, prev_end: Optional[float], checked_at: float) -> bool:
    """Advance `sym`'s `tf` seal over the settled day (conditions in the block above; the caller proved (i))."""
    from api.services import bars_sqlite
    from api.services.bar_contract import SEAL_LAG_S
    if prev_end is None:
        return False
    cur = bars_sqlite.series_meta(sym, tf).get("sealed_through")
    if cur is None:
        return False                                  # never STARTS a seal: nothing below the day was proven
    sealed = min(float(hi), float(checked_at) - SEAL_LAG_S)
    # (ii) is the store's own rule, applied once (`_apply_seal`: the window, which starts at the previous session's
    # end, must start at or before the current seal); this reads back whether it took
    bars_sqlite.record_sealed(sym, tf, sealed, float(prev_end), float(checked_at))
    now = bars_sqlite.series_meta(sym, tf).get("sealed_through")
    return now is not None and float(now) > float(cur)


def _settle_due(now: datetime) -> bool:
    """A trading day whose extended session closed SETTLE_AFTER_CLOSE_MIN ago, not yet settled by this process."""
    if not (SETTLE_ENABLED and enabled()):
        return False
    from api.services import bars_fetch
    d = now.astimezone(_ET)
    if not bars_fetch._is_trading_day_ymd(d):
        return False
    ymd = int(d.strftime("%Y%m%d"))
    if d.hour * 60 + d.minute < bars_fetch._ext_close_minutes(ymd) + SETTLE_AFTER_CLOSE_MIN:
        return False
    return _settle["done_ymd"] != ymd


def _settle_one(sym: str, tf: str, lo: int, hi: int, keep_got: Optional[list] = None) -> tuple[int, int, int, bool, float]:
    """Re-read `sym`'s `tf` rows of [lo, hi) from the vendor; replace the ones that differ MATERIALLY.
    (replaced, vendor lacks, immaterial, answered, checked_at).

    ⭐ THE CHECK INSTANT IS THIS TICKER'S, taken just before its fetch (#2774 round 2): an after-hours tail heal that
    seals the series after the pass STARTED but before this read must not make the settle's write read as the older
    check and be dropped (`bars_sqlite._drop_stale_sealed`). A heal that checks after this instant still wins."""
    from api.services import bars_sqlite
    _settle_take()
    checked_at = time.time()
    got = [b for b in _fetch(sym, int(tf), lo * 1000, hi * 1000 - 1) if lo <= int(b["t"]) < hi]
    if keep_got is not None:
        keep_got.extend(got)              # the reconcile judges the same answer (one read)
    if not got:
        return 0, 0, 0, False, checked_at  # nothing answered: the stream's rows stand
    stored = _stored_rows(sym, tf, lo, hi)
    diff, immaterial = [], 0
    for b in got:
        r = stored.get(int(b["t"]))
        if _material(b, r):
            diff.append(b)
        elif not _same_exact(b, r):
            immaterial += 1
    lacks = len(set(stored) - {int(b["t"]) for b in got})
    from api.services import reseal_backfill as _rb
    if diff and _rb.split_basis([(stored.get(int(b["t"])), b) for b in diff if stored.get(int(b["t"])) is not None]):
        # a vendor answer on another BASIS (adjusted before the ex-date, or our rows raw after it): never written
        # row by row; the split repair moves every held tier together
        _log.warning("[bars-live] settle %s tf=%s: %d diffs on a split's basis, not written", sym, tf, len(diff))
        diff = []
    if diff:
        # (2026-12-11) the rows the worker's store lacks, recorded for it (settle_share; SETTLE_SHARE off: nothing)
        from api.services import settle_share
        settle_share.record(sym, tf, diff, stored, checked_at)
        bars_sqlite.put_bars(sym, tf, diff, checked_at=checked_at)
    return len(diff), lacks, immaterial, True, checked_at


def _stored_rows(sym: str, tf: str, lo: int, hi: int) -> dict:
    """{ts: (ts, o, h, l, c, v)} of the rows AS STORED in [lo, hi), read with SQL of our own, never through the store's
    read door (`bars_sqlite.get_bars*`, which applies the published corrections ledger): this module writes what it
    compares, and a correction must never be written into a row (tests/test_bars_store_door.py)."""
    from api.services import bars_sqlite
    rows = bars_sqlite._conn().execute(
        "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<? ORDER BY ts",
        (sym.upper(), str(tf), int(lo), int(hi))).fetchall()
    return {int(r[0]): r for r in rows}


def _same_exact(b: dict, r) -> bool:
    from api.services import bars_fetch
    return bars_fetch._same_row(b, r)


def _settle_rederive(sym: str, lo: int, hi: int, checked_at: float, log_reason: Optional[str] = None,
                     whole_only: bool = False) -> tuple[int, list, list]:
    """15m from the stored 5m, then 30m/60m from that 15m, for the day: only series the store already holds, only
    material differences. Runs for EVERY covered 5m ticker each pass (#2774 review, M1): a restart between a pass's 5m
    write and this would otherwise leave the day's 15m/30m/60m derived from the stream's 5m for good, because the next
    pass finds the 5m already equal to the vendor's. Local reads only, no vendor call.
    (rows written, tfs held, tfs CLEAN): a held tf is clean when every row it stores in the range is one the base
    derives (review of #3249, 4): a stored row with no base behind it (a provider 15m/60m write, an older derivation, an
    off-grid leftover) is not the base's word, and that tf's seal is not advanced over it.
    `log_reason` (the premarket re-heal, review of #3594, 3): each row written is undo-logged first under it;
    `whole_only`: only buckets that END by `hi` are written (a bucket the base has not finished is left).
    ⭐ (BARS_DERIVE_FROM_BASE=1) THE ONE RULE (`bars_fetch.rederive_span`): every bucket of the day that differs from its
    base is rebuilt, with no `_material` gate (a native 15m within the settle's volume floor of its 5m stayed in step
    with nothing), the same guards as every other write of the rule; held / clean are read as before. "dry": the rule
    is computed and logged beside the settle's own write, which runs as before."""
    from api.services import bars_fetch, bars_sqlite
    n, held, clean = 0, [], []
    how = bars_fetch.derive_mode()
    if how != "off":
        got = bars_fetch.rederive_span(sym, lo, hi, checked_at=checked_at, whole_only=whole_only,
                                       log_reason=log_reason, how=how)
        n += int((got or {}).get("n") or 0)
    for tf, base in (("15", "5"), ("30", "15"), ("60", "15")):
        b0 = bars_fetch._derived_bucket_start(tf, lo)
        stored = _stored_rows(sym, tf, b0, hi)
        if not stored:
            continue                      # a series this tier does not hold for the day is not started here
        held.append(tf)
        rows = [b for b in bars_fetch._derive_from_stored_base(sym, tf, b0, base) if int(b["t"]) < hi]
        out = [] if how == "on" else [b for b in rows if _material(b, stored.get(int(b["t"])))]
        if whole_only:
            out = [b for b in out if int(b["t"]) + int(tf) * 60 <= hi]
        if out:
            if log_reason:
                from api.services import reseal_backfill as _rb
                _rb._log_changes(sym, tf, stored, [int(b["t"]) for b in out], log_reason)
            bars_sqlite.put_bars(sym, tf, out, checked_at=checked_at)
            n += len(out)
        lacks_tf = len(set(stored) - {int(b["t"]) for b in rows})
        if lacks_tf == 0:
            clean.append(tf)
    return n, held, clean


#: how long the settle waits for a running reseal backfill before it goes ahead anyway (its writes then interleave)
RESEAL_WAIT_MAX_S = float(os.environ.get("BARS_LIVE_SETTLE_RESEAL_WAIT_S", str(3 * 3600)))


def _wait_for_reseal(poll_s: float = 5.0) -> None:
    """The settle and the one-off reseal backfill re-read the same series and seal them: never at once (review of
    #3256, F2). The backfill refuses to start while the settle runs; the settle waits here while it runs."""
    try:
        from api.services import reseal_backfill, reseal_cleanup
    except Exception:  # noqa: BLE001
        return
    t0 = time.monotonic()
    # ...and the one-off reseal CLEANUP (review of #3279, F3): it rewrites the same series and seals
    while ((reseal_backfill.running() or reseal_cleanup.running())
           and time.monotonic() - t0 < RESEAL_WAIT_MAX_S):
        time.sleep(poll_s)


#: A settle pass gives up after this long (2026-12-01: one sat in a futex wait for 1.5 h with running=true, and the
#: reseal reconcile refuses while it runs). Its workers stop taking series; the pass records itself timed out.
SETTLE_MAX_S = float(os.environ.get("BARS_LIVE_SETTLE_MAX_S", str(4 * 3600)))
#: After a stop, how long the pass waits for its workers to finish the series they hold before it ends anyway, leaving a
#: stuck one behind (review of #3535, S2: a worker blocked in a lock wait never reaches the next stop check).
SETTLE_STOP_GRACE_S = float(os.environ.get("BARS_LIVE_SETTLE_STOP_GRACE_S", "45"))
#: The pass in progress: its id and its OWN stop event (review of #3535, S3). An event is never cleared and a worker
#: returns once its pass is no longer the current one, so a worker left behind that frees itself takes nothing more.
_settle_current: dict = {"id": None, "stop": None}
_settle_ids = [0]


def settle_stop() -> dict:
    """Ask the running pass to stop: its workers finish the series they hold and take no more; it ends as `stopped`
    within SETTLE_STOP_GRACE_S even if a worker is stuck. Idempotent."""
    cur = dict(_settle_current)
    running = bool(_settle.get("running")) and cur.get("stop") is not None
    if running:
        cur["stop"].set()
    return {"stopping": running, "settle": dict(_settle)}


#: ONE PASS AT A TIME, whichever path started it (the minute loop or the run route): taken without waiting, so a
#: second start is REFUSED, never queued behind the first.
_settle_gate = threading.Lock()


def settle_pass(now: Optional[datetime] = None) -> dict:
    """One settle of `now`'s trading day (see the block above). Returns the counts, or {"refused": "running"} while
    another pass holds the gate. The running flag is ALWAYS cleared when it returns or raises (try/finally); a stop
    or SETTLE_MAX_S ends it early, recorded as such."""
    if not _settle_gate.acquire(blocking=False):
        return {"refused": "running"}
    return _settle_pass_gated(now)


def _settle_pass_gated(now: Optional[datetime], repair_stop: Optional[Callable[[], bool]] = None) -> dict:
    """settle_pass with the gate ALREADY HELD by the caller; releases it. `repair_stop`: see `_settle_pass`."""
    try:
        try:
            return _settle_pass(now, **({"repair_stop": repair_stop} if repair_stop is not None else {}))
        finally:
            if _settle.get("running"):
                _settle.update(running=False, finished_at=time.time(), ended="error")
            _settle_current.update(id=None, stop=None)    # any worker left behind sees its pass is over
    finally:
        _settle_gate.release()


def settle_run_day(day: str, now: Optional[datetime] = None) -> tuple[int, dict]:
    """(2026-12-01) Settle ONE named trading day now, in the background: the minute loop only ever settles TODAY's
    (`_settle_due`), so a day whose pass a restart or deploy cut short after midnight ET was never settled. Resumes
    from the day's progress file (#3536). REFUSES (4xx, nothing started): a malformed day, a future day, a day that
    is not a trading day, today before it is due (extended close + SETTLE_AFTER_CLOSE_MIN), any day while the regular
    session's write window is open (`rth_write_budget.in_session`: a 1-2 h vendor pass never competes with the open),
    the settle disabled, and any pass already running. Returns (http status, body).
    ⚠️ THE WORK LIST IS TODAY'S COVERAGE SET (`_covered5` / `_covered1` as they stand at the run), not the named day's:
    a ticker covered since that day is settled for it too (one vendor re-read, replaced only where it differs), one
    dropped since is not."""
    from datetime import date as _date
    from api.services import bars_fetch
    try:
        want = _date.fromisoformat(str(day or ""))
    except ValueError:
        return 400, {"refused": "bad day", "detail": "day=YYYY-MM-DD"}
    cur = (now or datetime.now(_ET)).astimezone(_ET)
    ymd = int(want.strftime("%Y%m%d"))
    if want > cur.date():
        return 400, {"refused": "future day", "day": ymd}
    if not bars_fetch._is_trading_day_ymd(want):
        return 400, {"refused": "not a trading day", "day": ymd}
    if want == cur.date() and cur.hour * 60 + cur.minute < bars_fetch._ext_close_minutes(ymd) + SETTLE_AFTER_CLOSE_MIN:
        return 409, {"refused": "not due yet", "day": ymd}
    from api.services import rth_write_budget
    if rth_write_budget.in_session(cur):
        return 409, {"refused": "in session", "day": ymd}
    if not (SETTLE_ENABLED and enabled()):
        return 409, {"refused": "settle disabled", "day": ymd}
    if not _settle_gate.acquire(blocking=False):
        return 409, {"refused": "running", "day": ymd, "settle": dict(_settle)}
    # The pass's clock: the named day's last minute (a past day), or now (today, due). Its session window, previous
    # session and half-day calendar are all read from this instant's ET date.
    at = cur if want == cur.date() else datetime(want.year, want.month, want.day, 23, 59, tzinfo=_ET)
    resume = len(_progress_load(ymd))
    # (review of #4744) a PAST day's repairs stop from 04:00 to 20:00 ET (`past_day_repair_stop`)
    stop = past_day_repair_stop if want < cur.date() else None
    try:
        threading.Thread(target=_cpu_pin.bg(lambda: _settle_pass_gated(at, repair_stop=stop)), daemon=True,
                         name=f"bars-live-settle-{ymd}").start()
    except Exception:
        _settle_gate.release()
        raise
    _log.info("[bars-live] settle %s started by the run route (%d series already settled)", ymd, resume)
    return 202, {"started": True, "day": ymd, "resumes_after": resume}


def _wall_et() -> datetime:
    return datetime.now(_ET)


#: ET minutes in which a PAST day's repairs never run (review of #4744): from the morning re-heals (04:30, 06:00, 09:00)
#: and the session to the extended close. 09:25-16:05 is the run route's own refusal; this covers the hours around it.
PAST_REPAIR_STOP = (4 * 60, 20 * 60)


def past_day_repair_stop() -> bool:
    """True while a past day's spike repair and half-day rebuild must not run (PAST_REPAIR_STOP, wall clock ET)."""
    n = _wall_et()
    m = n.hour * 60 + n.minute
    return PAST_REPAIR_STOP[0] <= m < PAST_REPAIR_STOP[1]


def _settle_pass(now: Optional[datetime] = None, repair_stop: Optional[Callable[[], bool]] = None) -> dict:
    """`repair_stop` (a past day, `settle_run_day`): checked before each name of the spike repair and the half-day
    rebuild; true ends them, the day left unmarked (`spike_backfill_step` / `halfday_backfill_step` finish it later).
    (2026-12-11: a past day cut by a restart and resumed at 08:30 repaired every name with no time check, holding up
    the morning re-heals and running toward the open.)"""
    from api.services import bars_fetch
    d = (now or datetime.now(_ET)).astimezone(_ET)
    ymd = int(d.strftime("%Y%m%d"))
    lo, hi = bars_fetch._session_window(d, "eth")      # the one session clock: 04:00 to 20:00 (17:00 on a half day)
    _wait_for_reseal()
    expired = 0
    if SETTLE_RECONCILE:
        from api.services import reseal_backfill as _rb
        _rb._BLIND.clear()                            # the half-day calendar read fresh by every pass
        cut = _expire_before(d)
        if cut is not None:
            expired = _pending_expire(cut)            # (P1) forgotten, never deleted
    with _lock:
        work = [(s_, "5") for s_ in sorted(_covered5)] + [(s_, "1") for s_ in sorted(_covered1)]
    names = sorted({s_ for s_, _tf in work})         # ...every one, for the day's repairs below: a resumed pass's too
    already = _progress_load(ymd)                    # series a pass for this day settled before a restart
    resumed = [w for w in work if w in already]
    if resumed:
        work = [w for w in work if w not in already]
        _log.info("[bars-live] settle %s resumes: %d series already settled, %d to go", ymd, len(resumed), len(work))
    counts = {"tickers": len(work), "changed_tickers": 0, "rows_replaced": 0, "rows_vendor_lacks": 0,
              "rows_immaterial": 0, "derived_rows": 0, "failed": 0, "seals_touched": 0, "seals_advanced": 0,
              "resumed_skipped": len(resumed)}
    prev_end = _prev_session_end(d)
    if SETTLE_RECONCILE:
        counts["pending_expired"] = expired
    _settle_ids[0] += 1
    pass_id, stop = _settle_ids[0], threading.Event()
    _settle_current.update(id=pass_id, stop=stop)
    _settle.update(running=True, started_at=time.time(), finished_at=None, ended=None, day=ymd)
    pos = [0]
    guard = threading.Lock()
    deadline = time.monotonic() + SETTLE_MAX_S

    def _worker() -> None:
        while True:
            if stop.is_set() or time.monotonic() > deadline or _settle_current.get("id") != pass_id:
                return
            with guard:
                if pos[0] >= len(work):
                    return
                sym, tf = work[pos[0]]
                pos[0] += 1
            try:
                got: list = []
                if SETTLE_RECONCILE:
                    from api.services import bars_sqlite as _sq
                    seals_before = {t_: _sq.series_meta(sym, t_).get("sealed_through")
                                    for t_ in ([tf] + (["15", "30", "60"] if tf == "5" else []))}
                replaced, lacks, immaterial, answered, checked_at = _settle_one(
                    sym, tf, lo, hi, keep_got=got if SETTLE_RECONCILE else None)
                if SETTLE_RECONCILE and answered:
                    r = _settle_reconcile(sym, tf, lo, hi, got, checked_at, prev_end, seals_before)
                    touched = 0
                    if not r["advanced"]:
                        # (review of #3354) a seal the reconcile did not advance still takes this pass's check instant,
                        # exactly as before: a repair that checked earlier must not overwrite the settled rows
                        for tf_ in [tf] + (["15", "30", "60"] if tf == "5" else []):
                            if _settle_touch_seal(sym, tf_, checked_at):
                                touched += 1
                    with guard:
                        counts["rows_vendor_lacks"] += lacks
                        counts["seals_touched"] += touched
                        counts["rows_pending_delete"] = counts.get("rows_pending_delete", 0) + r["pending"]
                        counts["rows_deleted"] = counts.get("rows_deleted", 0) + r["deleted"]
                        counts["derived_rows"] += r["derived"]
                        counts["derived_deleted"] = counts.get("derived_deleted", 0) + r["derived_deleted"]
                        counts["rows_replaced"] += replaced
                        counts["rows_immaterial"] += immaterial
                        counts["seals_advanced"] += r["advanced"]
                        counts["reconcile_refused"] = counts.get("reconcile_refused", 0) + (1 if r["refused"] else 0)
                        counts["changed_tickers"] += 1 if (replaced or r["deleted"] or r["derived"]
                                                           or r["derived_deleted"]) else 0
                    _progress_add(ymd, sym, tf)
                    continue
                derived, held, clean = _settle_rederive(sym, lo, hi, checked_at) if tf == "5" else (0, [], [])
                touched = advanced = 0
                # (i): the vendor answered the whole day and holds every row we store for it
                from_provider = answered and lacks == 0
                for tf_ in ([tf] if answered else []) + held:
                    # a derived tf also needs its OWN rows to be the base's (`clean`)
                    if from_provider and (tf_ == tf or tf_ in clean) and _settle_advance_seal(
                            sym, tf_, hi, prev_end, checked_at):
                        advanced += 1
                    elif _settle_touch_seal(sym, tf_, checked_at):
                        touched += 1
                with guard:
                    counts["rows_replaced"] += replaced
                    counts["rows_vendor_lacks"] += lacks
                    counts["rows_immaterial"] += immaterial
                    counts["derived_rows"] += derived
                    counts["seals_touched"] += touched
                    counts["seals_advanced"] += advanced
                    counts["changed_tickers"] += 1 if (replaced or derived) else 0
                _progress_add(ymd, sym, tf)
            except Exception as e:  # noqa: BLE001 - one ticker's failure leaves its rows as they are
                with guard:
                    counts["failed"] += 1
                from api.services.log_redaction import redact
                _log.debug("[bars-live] settle %s tf=%s failed: %s", sym, tf, redact(str(e)))

    threads = [threading.Thread(target=_cpu_pin.bg(_worker), daemon=True, name=f"bars-live-settle-{i}")
               for i in range(min(SETTLE_WORKERS, max(1, len(work))))]
    for t_ in threads:
        t_.start()
    # Joined in 1 s slices (review of #3535, S2): a stop ends the pass within SETTLE_STOP_GRACE_S and the deadline
    # within its own bound, even with a worker stuck in a lock wait; that worker is left behind (daemon; its pass is
    # no longer current, so it takes nothing more), and the pass records how it ended instead of running=true.
    stop_seen = None
    while any(t_.is_alive() for t_ in threads):
        now_m = time.monotonic()
        if stop.is_set():
            stop_seen = stop_seen if stop_seen is not None else now_m
            if now_m - stop_seen >= SETTLE_STOP_GRACE_S:
                break
        if now_m > deadline:
            break
        for t_ in threads:
            if t_.is_alive():
                t_.join(1.0)
                break
    ended = ("stopped" if stop.is_set() else
             "timeout" if any(t_.is_alive() for t_ in threads) or time.monotonic() > deadline else "done")
    if ended != "done":
        _log.warning("[bars-live] settle %s %s after %d of %d series", ymd, ended, pos[0], len(work))
        _settle.update(counts, running=False, finished_at=time.time(), ended=ended)
        return counts
    # ⭐ A HALF DAY'S 13:01-15:59 ET, rebuilt from the vendor's trades (`halfday_gap` module doc): the vendor's
    # aggregates have none, and the pass above could only re-read what they hold.
    if HALFDAY_GAP_ENABLED:
        try:
            from api.services import halfday_gap
            if halfday_gap.gap_window(d.date()) is not None and ymd not in halfday_gap.done_days():
                counts["halfday"] = halfday_gap.run_day(d.date(), names, _settle_take,
                                                        rederive=_settle_rederive, stop=repair_stop)
        except Exception as e:  # noqa: BLE001 - never let it stop the settle's own bookkeeping
            _log.warning("[bars-live] half-day gap %s failed: %s", ymd, e)
    # ⭐ THE TARGETED SPIKE REPAIR (`spike_repair` module doc): today's flagged stored bars, re-aggregated from trades
    # with the live fold's rule, replaced only where that differs.
    if SPIKE_REPAIR_ENABLED:
        try:
            from api.services import spike_repair
            counts["spike"] = spike_repair.run_day(d.date(), names, _settle_take,
                                                   rederive=_settle_rederive, stop=repair_stop)
        except Exception as e:  # noqa: BLE001 - never let it stop the settle's own bookkeeping
            _log.warning("[bars-live] spike repair %s failed: %s", ymd, e)
    # The marker only moves FORWARD: a past day run by the route after a later day settled must not pull it back
    # (`_settle_due` would then settle that later day a second time).
    done = max(ymd, int(_settle.get("done_ymd") or 0))
    _settle.update(counts, running=False, done_ymd=done, finished_at=time.time(), ended="done")
    _save_settle_marker(done)
    _progress_clear(ymd)                              # the day is settled: its progress is no longer needed
    # (2026-12-11) the day's replaced rows to R2, for the worker and its packs (settle_share; off: nothing; never raises)
    from api.services import settle_share
    settle_share.publish_day(d.date())
    _log.info("[bars-live] settle %s: %s", ymd, counts)
    return counts


def _halfday_backfill_due(now: datetime) -> bool:
    """The one-off rebuild of past half days runs only after the close: a non-trading day, before 04:00 ET, or
    SETTLE_AFTER_CLOSE_MIN after today's extended close (never during the session's load)."""
    if not (HALFDAY_GAP_ENABLED and SETTLE_ENABLED and enabled()) or _settle.get("running") or _settle_gate.locked():
        return False                                  # (the gate: a pass the run route started, before it is running)
    from api.services import bars_fetch
    d = now.astimezone(_ET)
    if not bars_fetch._is_trading_day_ymd(d):
        return True
    m = d.hour * 60 + d.minute
    return m < 4 * 60 or m >= bars_fetch._ext_close_minutes(int(d.strftime("%Y%m%d"))) + SETTLE_AFTER_CLOSE_MIN


def halfday_backfill_step(now: Optional[datetime] = None, clock=None) -> Optional[dict]:
    """Rebuild the newest half day still pending (one per call), for every 5m-covered ticker. None when none is. With
    `clock` it stops, the day still pending, where it may no longer run (`_halfday_backfill_due`), as the spike
    backfill does."""
    from api.services import halfday_gap
    d = (now or datetime.now(_ET)).astimezone(_ET)
    days = halfday_gap.pending_days(d.date())
    if not days:
        return None
    with _lock:
        tickers = sorted(_covered5 | _covered1)
    if not tickers:
        return None
    counts = halfday_gap.run_day(days[0], tickers, _settle_take, rederive=_settle_rederive,
                                 stop=None if clock is None else lambda: not _halfday_backfill_due(clock()))
    _settle["halfday_backfill"] = dict(counts, day=days[0].isoformat(), at=time.time())
    return counts


def spike_backfill_step(now: Optional[datetime] = None, clock=None) -> Optional[dict]:
    """Repair the newest pending day of the last spike_repair.HISTORY_DAYS trading days (one per call), for every
    covered ticker; None when none is pending. With `clock` it stops, the day still pending, where it may no longer run
    (`_halfday_backfill_due`: 04:00 ET on a trading day, or a settle)."""
    if not SPIKE_REPAIR_ENABLED:
        return None
    from api.services import spike_repair
    d = (now or datetime.now(_ET)).astimezone(_ET)
    with _lock:
        tickers = sorted(_covered5 | _covered1)
    days = spike_repair.pending_days(d.date(), covered=len(tickers))
    if not days or not tickers:
        return None
    counts = spike_repair.run_day(days[0], tickers, _settle_take, rederive=_settle_rederive,   # marks the day done
                                  stop=None if clock is None else lambda: not _halfday_backfill_due(clock()))
    _settle["spike_backfill"] = dict(counts, day=days[0].isoformat(), at=time.time())
    return counts


# ⭐ AUTO-RESUME A CUT PASS (2026-12-01): 11-30's settle was cut by three deploys (07:14, 07:35, 07:57Z) and each time a
#    human re-POSTed the run route to resume it. A progress file for a PAST trading day means a pass for that day began
#    and never finished (the file is removed once the day is settled), so the loop resumes it itself, through
#    `settle_run_day`: every one of its refusals holds (the session window, a pass already running, the settle off).
#    Oldest day first. TODAY's file is the loop's own `_settle_due` business.
#  ⛔ BOUNDED, ACROSS RESTARTS (review of #3568, R1): each day's attempts live in `live_settle_resume_<ymd>.json` beside
#    the progress file (temp + os.replace), with the progress file's size at the last attempt. An attempt COUNTS only when
#    the progress file did not grow since the one before (a deploy that cuts a pass that is making progress costs
#    nothing); after RESUME_MAX_ATTEMPTS such attempts the day is left alone and the log says loudly it needs a human.
#    At most one attempt per RESUME_RETRY_S. (N1) a day the run route refuses for good ("not a trading day", "bad day")
#    is marked dead and never retried. (N2) no resume STARTS inside RESUME_TODAY_GUARD_S before today's settle is due:
#    today keeps priority.
RESUME_RETRY_S = float(os.environ.get("BARS_LIVE_SETTLE_RESUME_RETRY_S", "1800"))
RESUME_MAX_ATTEMPTS = int(os.environ.get("BARS_LIVE_SETTLE_RESUME_MAX", "6"))
RESUME_TODAY_GUARD_S = float(os.environ.get("BARS_LIVE_SETTLE_RESUME_TODAY_GUARD_S", str(3 * 3600)))
_RESUME_DEAD = ("not a trading day", "bad day")
_resume_warned: set = set()


def _pending_progress_days() -> list:
    """The ymds of the progress files in DATA_DIR, oldest first."""
    d = os.environ.get("DATA_DIR", "/data")
    out = []
    try:
        for name in os.listdir(d):
            if name.startswith("live_settle_progress_") and name.endswith(".txt"):
                try:
                    out.append(int(name[len("live_settle_progress_"):-4]))
                except ValueError:
                    continue
    except OSError:
        return []
    return sorted(out)


def _resume_path(ymd: int) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), f"live_settle_resume_{int(ymd)}.json")


def _resume_load(ymd: int) -> dict:
    try:
        with open(_resume_path(ymd), encoding="utf-8") as f:
            d = json.load(f)
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _resume_save(ymd: int, state: dict) -> None:
    p = _resume_path(ymd)
    try:
        with open(p + ".tmp", "w", encoding="utf-8") as f:
            json.dump(state, f)
        os.replace(p + ".tmp", p)
    except OSError as e:  # the bound then holds for this process only (the in-memory copy below)
        _log.warning("[bars-live] settle resume state %s not saved: %s", ymd, e)


def _progress_size(ymd: int) -> int:
    return len(_progress_load(ymd))


def _today_has_priority(cur: datetime) -> bool:
    """(N2) Inside RESUME_TODAY_GUARD_S before today's settle is due, or due and not yet settled."""
    from api.services import bars_fetch
    if not bars_fetch._is_trading_day_ymd(cur):
        return False
    ymd = int(cur.strftime("%Y%m%d"))
    due = bars_fetch._ext_close_minutes(ymd) + SETTLE_AFTER_CLOSE_MIN
    m = cur.hour * 60 + cur.minute
    if m >= due:
        return _settle.get("done_ymd") != ymd
    return (due - m) * 60 <= RESUME_TODAY_GUARD_S


def resume_cut_pass(now: Optional[datetime] = None) -> Optional[dict]:
    """Resume the oldest past day whose pass was cut (its progress file remains). None when there is nothing to do;
    else the run route's answer {"code", ...}."""
    cur = (now or datetime.now(_ET)).astimezone(_ET)
    today = int(cur.strftime("%Y%m%d"))
    done = int(_settle.get("done_ymd") or 0)
    for ymd in _pending_progress_days():
        if ymd >= today or ymd == done:
            continue
        st = _resume_load(ymd)
        if st.get("dead"):
            continue
        if int(st.get("attempts") or 0) >= RESUME_MAX_ATTEMPTS:
            if ymd not in _resume_warned:
                _resume_warned.add(ymd)
                _log.error("[bars-live] settle %s NEEDS A HUMAN: %d resumes made no progress (progress %s series); "
                           "POST /internal/live-settle/run?day=... after a look", ymd, st.get("attempts"),
                           st.get("last_size"))
            continue
        if st.get("last_at") is not None and time.time() - float(st["last_at"]) < RESUME_RETRY_S:
            continue
        if _today_has_priority(cur):
            return None                       # (N2) today first: no resume starts now
        s = str(ymd)
        code, body = settle_run_day(f"{s[:4]}-{s[4:6]}-{s[6:]}", now=cur)
        if code == 202:
            size = _progress_size(ymd)
            stalled = st.get("last_size") is not None and size <= int(st["last_size"])
            st.update(attempts=int(st.get("attempts") or 0) + (1 if stalled else 0), last_size=size, last_at=time.time())
            _resume_save(ymd, st)
            _log.warning("[bars-live] settle %s: a cut pass resumed on its own (%d series already settled; "
                         "%d stalled attempts)", ymd, size, st["attempts"])
        elif body.get("refused") in _RESUME_DEAD:
            st.update(dead=True, why=body.get("refused"), last_at=time.time())
            _resume_save(ymd, st)
            _log.warning("[bars-live] settle %s: progress file for a day the run refuses for good (%s): not retried",
                         ymd, body.get("refused"))
        return {"code": code, **body}
    return None


# ── ⭐ THE 1m RETENTION (2026-12-01). bars-api keeps every 1m row it writes, and the 1m epoch pre-cover seed (#3578,
# #3580) adds up to ~1,500 covered tickers a day (~1.4M rows, ~50-60 MB a day). The worker's `ffseed_onemin.retention`
# never reaches this store: deltas merge INSERT-only. So once a night, after the day's settle is done (`_settle
# ["done_ymd"]`, outside the extended session, once per settled day: the day kept on disk beside the seed files), every
# ticker holding 1m here that is NOT in the keep set has its 1m older than the RETAIN1_SESSIONS-th newest trading
# session's 04:00 ET trimmed (`bars_sqlite.retain_before`: a prefix trim in capped chunks, `history_rev` moves).
#   * ⛔ DEFAULT OFF, AND A DRY RUN WHEN ON (review of #3595, 5): BARS_LIVE_RETAIN1_ENABLED=1 runs the nightly pass;
#     while BARS_LIVE_RETAIN1_DRY_RUN is not "0" it only COUNTS (no write lock): keep / candidates / rows below the
#     cutoff per ticker, into status()["retain1"]["dry"] (and `live_1m_retain_dry.json` in full).
#   * ⛔ FAILS CLOSED (review, 1): the pass refuses (`skipped_unsafe`, with the reason) unless the member list file is
#     present, parseable, non-empty and written within RETAIN1_MEMBERS_MAX_AGE_S (36 h), the covered-history file is
#     readable, and the hot set is the volume's recorded one (never `bars_boot_warm.DEFAULT_HOT`'s fallback). And an
#     EMPTY member push never replaces a non-empty list (`set_member_seed`, logged and counted).
#   * THE KEEP SET is never trimmed: 1m-covered now (and queued / repairing / in the seed), the hot set, the member
#     list, and every ticker in `live_1m_cov_hist.json` within the last RETAIN1_RECENT_SESSIONS sessions.
#   * AT LEAST max(10, DEPTH1_DAYS) SESSIONS are kept (RETAIN1_SESSIONS is floored there).
#   * NEVER INSIDE A MEMBER-VISIBLE WINDOW: a 1m chart's first paint fetches up to FIRST_PAINT_MAX (1,199) bars
#     (`app/src/utils/barsBackfill.js`, under `bars_fetch._DEEP_REQUEST_THRESHOLD`); a thin ticker's cutoff is never
#     above its 1,199th-newest row.
#   * SEALS KEPT (review, 2): a trim entirely below a series' seal and verified mark bumps history only, its proofs
#     kept (`retain_before`); one that reaches its proven rows is bumped as a delete.
#   * The "full history fetched" marker of each trimmed (T, "1") is cleared (review, 3): the persisted row
#     (`histfull_marker`) and this process's memory key. ⚠ Another process' memory key lives out its TTL (6 h); the
#     persisted marker also stops vouching on its own once the series' first row moved (`histfull_marker.held`).
#   * YIELDS to the settle and a reseal backfill / cleanup: never starts while one runs, and stops between tickers when
#     one starts (the night is then retried, never marked done).
#   * Bounded (review, 6 and 7): RETAIN1_MAX_ROWS rows per write transaction (a hold over RETAIN1_LOCK_WARN_MS is
#     logged), RETAIN1_PAUSE_S between tickers, and a deadline of min(start + RETAIN1_MAX_S, the next 04:00 ET).
# Counters: status()["retain1"].
RETAIN1_ENABLED = os.environ.get("BARS_LIVE_RETAIN1_ENABLED", "0") == "1"
RETAIN1_DRY_RUN = os.environ.get("BARS_LIVE_RETAIN1_DRY_RUN", "1") != "0"
RETAIN1_SESSIONS = max(10, DEPTH1_DAYS, int(os.environ.get("BARS_LIVE_RETAIN1_SESSIONS", "10")))
RETAIN1_RECENT_SESSIONS = int(os.environ.get("BARS_LIVE_RETAIN1_RECENT_SESSIONS", "5"))
RETAIN1_FIRST_PAINT_ROWS = 1199                      # barsBackfill.FIRST_PAINT_MAX: a 1m chart's deepest first paint
RETAIN1_HOT_N = 500                                  # the hot set's size as the seed reads it (`build_seed1`)
RETAIN1_MEMBERS_MAX_AGE_S = float(os.environ.get("BARS_LIVE_RETAIN1_MEMBERS_MAX_AGE_S", str(36 * 3600)))
RETAIN1_MAX_ROWS = max(1, int(os.environ.get("BARS_LIVE_RETAIN1_MAX_ROWS", "20000")))
RETAIN1_LOCK_WARN_MS = float(os.environ.get("BARS_LIVE_RETAIN1_LOCK_WARN_MS", "250"))
RETAIN1_PAUSE_S = float(os.environ.get("BARS_LIVE_RETAIN1_PAUSE_S", "0.05"))
RETAIN1_MAX_S = float(os.environ.get("BARS_LIVE_RETAIN1_MAX_S", str(45 * 60)))
RETAIN1_DRY_TOP = 200                                # tickers listed in status (the full list goes to the file)
_RETAIN1_FILE = "live_1m_retain_done.json"
_RETAIN1_DRY_FILE = "live_1m_retain_dry.json"
_retain1: dict = {"running": False, "done_ymd": None, "day": None, "cutoff": None, "dry_run": None, "candidates": 0,
                  "kept": 0, "thin_kept_deeper": 0, "trimmed_tickers": 0, "rows_deleted": 0, "rows_below_cutoff": 0,
                  "seals_kept": 0, "seals_reset": 0, "markers_cleared": 0, "max_hold_ms": 0.0, "passes": 0,
                  "yielded": 0, "skipped_busy": 0, "skipped_unsafe": 0, "unsafe_why": None, "ended": None,
                  "started_at": None, "finished_at": None, "dry": None}
_retain1_gate = threading.Lock()
_member_guard = {"empty_refused": 0}


def _retain1_busy() -> Optional[str]:
    """Why the retention must not run now (the settle, a reseal backfill / cleanup), or None."""
    if _settle.get("running") or _settle_gate.locked():
        return "settle"
    try:
        from api.services import reseal_backfill, reseal_cleanup
        if reseal_backfill.running() or reseal_cleanup.running():
            return "reseal"
    except ImportError:  # no reseal module: nothing to yield to
        pass
    return None


def _retain1_done() -> int:
    """The last settled day a pass of THIS mode finished (a dry night is not done for an armed pass)."""
    if _retain1["done_ymd"] is None:
        st = _json_load(_RETAIN1_FILE, {}) or {}
        try:
            _retain1["done_ymd"] = int(st.get("ymd") or 0)
            _retain1["done_dry"] = bool(st.get("dry_run"))
        except (TypeError, ValueError, AttributeError):
            _retain1["done_ymd"], _retain1["done_dry"] = 0, False
    if _retain1.get("done_dry") and not RETAIN1_DRY_RUN:
        return 0
    return int(_retain1["done_ymd"] or 0)


def _next_0400(d: datetime) -> float:
    """The next 04:00 ET after `d` (unix s): a pass never runs into a session's load."""
    nxt = d.replace(hour=4, minute=0, second=0, microsecond=0)
    if nxt <= d:
        nxt = (d + timedelta(days=1)).replace(hour=4, minute=0, second=0, microsecond=0)
    return nxt.timestamp()


def retain1_due(now: datetime) -> Optional[int]:
    """The settled day a retention pass is due for at `now`, or None: the settle has finished a day this pass has not
    trimmed for, nothing is settling, and the clock is outside that day's extended session (night)."""
    if not (RETAIN1_ENABLED and enabled()):
        return None
    done = int(_settle.get("done_ymd") or 0)
    if not done or done <= _retain1_done() or _settle.get("running"):
        return None
    from api.services import bars_fetch
    d = now.astimezone(_ET)
    m = d.hour * 60 + d.minute
    if bars_fetch._is_trading_day_ymd(d) and 4 * 60 <= m < bars_fetch._ext_close_minutes(int(d.strftime("%Y%m%d"))):
        return None                                   # never during a session's load
    return done


def retain1_cutoff(ymd: int) -> int:
    """04:00 ET of the RETAIN1_SESSIONS-th newest trading session ending with `ymd` (unix s): rows before it may go."""
    from api.services import bars_fetch
    d, left = datetime.strptime(str(ymd), "%Y%m%d"), RETAIN1_SESSIONS
    last = d
    for _ in range(RETAIN1_SESSIONS * 3 + 30):
        if bars_fetch._is_trading_day_ymd(d):
            last = d
            left -= 1
            if left <= 0:
                break
        d -= timedelta(days=1)
    return int(datetime(last.year, last.month, last.day, 4, 0, tzinfo=_ET).timestamp())


def retain1_keep(ymd: int) -> tuple[Optional[set], Optional[str]]:
    """(the tickers whose 1m is never trimmed, None) or (None, why it is UNSAFE to decide): fails closed."""
    import json as _j
    from api.services import bars_boot_warm
    try:
        with open(_seed_file("live_1m_seed_members.json"), encoding="utf-8") as f:
            mf = _j.load(f)
    except FileNotFoundError:
        return None, "member list missing"
    except (OSError, ValueError):
        return None, "member list unreadable"
    if not isinstance(mf, dict):
        return None, "member list unreadable"
    members = _clean_syms(mf.get("symbols"))
    if not members:
        return None, "member list empty"
    try:
        age = time.time() - float(mf.get("at"))
    except (TypeError, ValueError):
        return None, "member list undated"
    if age > RETAIN1_MEMBERS_MAX_AGE_S:
        return None, f"member list {age / 3600:.1f} h old"
    try:
        with open(_seed_file("live_1m_cov_hist.json"), encoding="utf-8") as f:
            hist = _j.load(f)
        if not isinstance(hist, dict):
            raise ValueError
    except (OSError, ValueError):
        return None, "covered history unreadable"
    hot, source = bars_boot_warm.hot_tickers(RETAIN1_HOT_N)
    if source != "hotset":
        return None, f"hot set is the {source} list"
    with _lock:
        keep = set(_covered1) | set(_queued1) | set(_repairing1) | set(_seed1)
    keep |= set(_clean_syms(hot)) | set(members)
    keep |= set(_recent_covered(RETAIN1_RECENT_SESSIONS, int(ymd)))
    return {s.upper() for s in keep}, None


def _retain1_candidates(cutoff: int) -> list:
    """Tickers holding any 1m row before `cutoff` (one PK seek per ticker, no write lock)."""
    from api.services import bars_sqlite
    c = bars_sqlite._conn()
    out = []
    for t in bars_sqlite.iter_tickers(c):
        if c.execute("SELECT 1 FROM ohlcv WHERE ticker=? AND tf='1' AND ts<? LIMIT 1", (t, int(cutoff))).fetchone():
            out.append(str(t).upper())
    return out


def _retain1_floor(sym: str) -> Optional[int]:
    """The ts of `sym`'s RETAIN1_FIRST_PAINT_ROWS-th newest 1m row (None: it holds fewer)."""
    from api.services import bars_sqlite
    r = bars_sqlite._conn().execute("SELECT ts FROM ohlcv WHERE ticker=? AND tf='1' ORDER BY ts DESC LIMIT 1 OFFSET ?",
                                    (sym, RETAIN1_FIRST_PAINT_ROWS - 1)).fetchone()
    return None if r is None else int(r[0])


def _retain1_clear_marker(sym: str) -> bool:
    """Forget the "full history fetched" marker of (sym, "1"): the persisted row and this process' memory key."""
    from api.services import bars_sqlite
    hit = False
    try:
        from api.services.cache import cache as _cache
        key = f"histfull_{sym}_1"
        if _cache.get(key) is not None:
            hit = True
        _cache.invalidate(key)
    except Exception:  # noqa: BLE001
        pass
    try:
        from api.services import histfull_marker as _hfm
        with bars_sqlite._WRITE_LOCK:
            c = bars_sqlite._conn()
            n = c.execute(f"DELETE FROM {_hfm.TABLE} WHERE ticker=? AND tf='1'", (sym,)).rowcount
            c.commit()
            bars_sqlite._committed(c)
        hit = hit or bool(n)
    except Exception:  # noqa: BLE001 - no marker table: nothing persisted
        pass
    return hit


def retain1_pass(ymd: int, now: Optional[datetime] = None) -> dict:
    """One retention pass for the settled day `ymd` (a dry run while RETAIN1_DRY_RUN). Never two at once."""
    if not _retain1_gate.acquire(blocking=False):
        return {"refused": "a retention pass is running"}
    try:
        return _retain1_pass_gated(ymd, (now or datetime.now(_ET)).astimezone(_ET))
    finally:
        _retain1_gate.release()


def _retain1_pass_gated(ymd: int, now: datetime) -> dict:
    from api.services import bars_sqlite
    busy = _retain1_busy()
    if busy:
        _retain1["skipped_busy"] += 1
        return {"refused": busy}
    keep, why = retain1_keep(ymd)
    if keep is None:
        _retain1["skipped_unsafe"] += 1
        _retain1["unsafe_why"] = why
        _log.warning("[bars-live] retain1 %s refused (fails closed): %s", ymd, why)
        return {"refused": "unsafe", "why": why}
    dry = RETAIN1_DRY_RUN
    cutoff = retain1_cutoff(ymd)
    _retain1.update(running=True, day=ymd, cutoff=cutoff, dry_run=dry, unsafe_why=None, started_at=time.time(),
                    finished_at=None, ended=None)
    counts = {"candidates": 0, "kept": 0, "thin_kept_deeper": 0, "trimmed_tickers": 0, "rows_deleted": 0,
              "rows_below_cutoff": 0, "seals_kept": 0, "seals_reset": 0, "markers_cleared": 0, "max_hold_ms": 0.0}
    per: dict = {}
    ended = "done"
    try:
        cands = _retain1_candidates(cutoff)
        counts["candidates"] = len(cands)
        todo = [s_ for s_ in cands if s_ not in keep]
        counts["kept"] = len(cands) - len(todo)
        deadline = min(time.time() + RETAIN1_MAX_S, _next_0400(now))
        for s_ in todo:
            why_b = _retain1_busy()
            if why_b:
                ended = f"yielded to {why_b}"
                break
            if time.time() > deadline:
                ended = "timed out"
                break
            floor = _retain1_floor(s_)
            cut = cutoff
            if floor is not None and floor < cutoff:
                cut = floor                           # a thin ticker: its first-paint rows reach past the cutoff
                counts["thin_kept_deeper"] += 1
            if dry:
                n = bars_sqlite._conn().execute("SELECT COUNT(*) FROM ohlcv WHERE ticker=? AND tf='1' AND ts<?",
                                                (s_, cut)).fetchone()[0]
                per[s_] = int(n)
                counts["rows_below_cutoff"] += int(n)
                continue
            r = bars_sqlite.retain_before(s_, "1", cut, max_rows=RETAIN1_MAX_ROWS, lock_warn_ms=RETAIN1_LOCK_WARN_MS)
            if r["rows"]:
                counts["trimmed_tickers"] += 1
                counts["rows_deleted"] += r["rows"]
                counts["seals_kept" if r["kept_seals"] else "seals_reset"] += 1
                counts["markers_cleared"] += int(_retain1_clear_marker(s_))
            counts["max_hold_ms"] = max(counts["max_hold_ms"], r["max_hold_ms"])
            if RETAIN1_PAUSE_S > 0:
                time.sleep(RETAIN1_PAUSE_S)
    finally:
        _retain1["running"] = False
    if dry:
        top = dict(sorted(per.items(), key=lambda kv: -kv[1])[:RETAIN1_DRY_TOP])
        _retain1["dry"] = {"day": ymd, "cutoff": cutoff, "keep": len(keep), "candidates": counts["candidates"],
                           "to_trim": len(per), "rows_below_cutoff": counts["rows_below_cutoff"], "top": top}
        _json_save(_RETAIN1_DRY_FILE, {"day": ymd, "cutoff": cutoff, "keep": sorted(keep), "per_ticker": per,
                                       "at": time.time()})
    _retain1.update(counts, passes=_retain1["passes"] + 1, ended=ended, finished_at=time.time())
    if ended.startswith("yielded"):
        _retain1["yielded"] += 1
    else:
        _retain1["done_ymd"], _retain1["done_dry"] = int(ymd), dry
        _json_save(_RETAIN1_FILE, {"ymd": int(ymd), "at": time.time(), "ended": ended, "dry_run": dry, **counts})
    _log.info("[bars-live] retain1 %s cutoff %s %s%s: %s", ymd, cutoff, ended, " (dry run)" if dry else "", counts)
    return dict(counts, ended=ended, day=ymd, cutoff=cutoff, dry_run=dry)


def _retain1_loop() -> None:
    while True:
        time.sleep(120)
        try:
            day = retain1_due(datetime.now(_ET))
            if day is not None:
                retain1_pass(day)
        except Exception as e:  # noqa: BLE001
            _log.warning("[bars-live] retain1 loop error: %s", e)


def _settle_loop() -> None:
    while True:
        time.sleep(60)
        try:
            now = datetime.now(_ET)
            if _settle_due(now):
                settle_pass()
            elif not _settle.get("running") and resume_cut_pass(now) is not None:
                pass                                  # a cut past-day pass was (re)started, or is waiting its turn
            elif _halfday_backfill_due(now):
                if halfday_backfill_step(now, clock=lambda: datetime.now(_ET)) is None:
                    spike_backfill_step(now, clock=lambda: datetime.now(_ET))
            # the settled night's fill of the bars every ticker lacks (off unless BARS_NIGHT_FILL is set)
            from api.services import bars_night_fill as _night
            _ymd_due = _night.due(datetime.now(_ET))
            if _ymd_due is not None:
                _night.run_night(_ymd_due)
            # then the 15m / 30m / 60m bars that reach past our own 5m (BARS_OWN_WICKS: dry, the default; 1; undo; or 0)
            from api.services import bars_own_wicks as _own
            _ymd_due = _own.due(datetime.now(_ET))
            if _ymd_due is not None:
                _own.run(_ymd_due)
            # (2026-12-13) then each settled 15m that is not its own 5m, and the 30m / 60m over it (BARS_15M_FROM_5M: off)
            from api.services import bars_15m_from_5m as _f15
            _ymd_due = _f15.due(datetime.now(_ET))
            if _ymd_due is not None:
                _f15.run(_ymd_due)
            # (2026-12-13) then the rows stored past the store's grain, once, re-grained (BARS_REGRAIN: off; dry first)
            from api.services import bars_regrain as _regrain
            _ymd_due = _regrain.due(datetime.now(_ET))
            if _ymd_due is not None:
                _regrain.run(_ymd_due)
            # (2026-12-19) then the reviewed stored dailies on another basis than the vendor's (BARS_D_BASIS_REPAIR: dry)
            from api.services import bars_d_basis_repair as _dbasis
            _ymd_due = _dbasis.due(datetime.now(_ET))
            if _ymd_due is not None:
                _dbasis.run(_ymd_due)
            # (2026-12-19) then the old W / M rows on another basis than their vendor-proven daily, and the repair-held rows
            # past the grain (BARS_WM_BASIS_REPAIR / BARS_REGRAIN_HELD: dry, the default; 1; undo; 0)
            from api.services import wm_basis_repair as _wmb
            for _wmb_job in _wmb.JOBS:
                _ymd_due = _wmb.due(datetime.now(_ET), _wmb_job)
                if _ymd_due is not None:
                    _wmb.run(_ymd_due, job=_wmb_job)
            # (2026-12-14) then every stored 15m / 30m / 60m that is not its stored base's, once (BARS_DERIVE_FROM_BASE: off)
            from api.services import bars_derive_backfill as _derive_backfill
            _ymd_due = _derive_backfill.due(datetime.now(_ET))
            if _ymd_due is not None:
                _derive_backfill.run(_ymd_due)
            # (2026-12-11) a repaired day whose keys changed since it was published goes to R2 again (spike_share)
            from api.services import spike_share as _share
            _share.republish_step()
            # (2026-12-17) the published device packs against this store (PACK_RECONCILE) are NOT stepped here any more:
            # behind the passes above `pack_reconcile.step` was never reached on a night of deploys. Its own loop
            # (`pack_reconcile.start_loop`, from `start`) steps it, after the settle.
            # (2026-12-12) this store against the rows the packs were built from (ONE_WRITER_INSTALL: off; dry measures)
            from api.services import one_writer as _one_writer
            _one_writer.install_step()
            # (2026-12-12) one row per as-of session of the numbers above (CHART_DATA_INVARIANT_ENABLED: off; reads files only)
            from api.services import chart_data_invariant as _invariant
            _invariant.step()
            # then the stored bars that are not the vendor's (BARS_VENDOR_CHECK: dry, the default; 1; or 0)
            from api.services import bars_vendor_check as _vcheck
            _ymd_due = _vcheck.due(datetime.now(_ET))
            if _ymd_due is not None:
                _vcheck.run(_ymd_due)
            # (2026-12-19) then the fallback vendor's odd-lot bars Massive never printed, removed (BARS_JUNK_REMOVE: dry,
            # the default; 1; or 0)
            from api.services import bars_junk_remove as _junk
            _ymd_due = _junk.due(datetime.now(_ET))
            if _ymd_due is not None:
                _junk.run(_ymd_due)
            # (2026-12-13) then the daily rows still at 2 decimals, re-read into ledger rows (BARS_D_PRECISION_HEAL: off)
            from api.services import daily_precision_heal as _dprec
            _ymd_due = _dprec.due(datetime.now(_ET))
            if _ymd_due is not None:
                _dprec.run(_ymd_due)
            # (2026-12-18) LAST, while no pass above is due: the intraday rows still at 2 decimals, re-read and put back at
            # 4 (BARS_PRECISION_HEAL_INTRADAY: off; dry first)
            from api.services import intraday_precision_heal as _iprec
            _ymd_due = _iprec.due(datetime.now(_ET))
            if _ymd_due is not None:
                _iprec.run(_ymd_due)
        except Exception as e:  # noqa: BLE001
            _log.warning("[bars-live] settle loop error: %s", e)


# ── ⭐ THE PREMARKET RE-HEAL (2026-12-01, lead GO: "the cheap guard"). The 12-01 full reseal reconcile replaced 1,876 1m
# rows in 294 symbols at 04:00-04:05 ET on every day from 11-16 to 11-27: in those minutes the stored (AM) bar was far
# thinner than the vendor's historical one (KORU 11-18 04:01: stored v 40,409 l 7.00, vendor v 1,900,088 l 6.73), and
# until the night's settle a member reads the thin bar. So on a trading day, at each of REHEAL_SLOTS (ET; once per slot
# per day, the done set and a pass's progress kept on disk beside the seed files), every 1m-covered ticker's 1m and
# every other 5m-covered ticker's 5m is re-read from the vendor's aggregates from the extended open (04:00), and a row is
# replaced ONLY when it differs MATERIALLY (the settle's `_material`: SETTLE_VOL_REL / SETTLE_VOL_ABS, PRICE_DP).
#   * ⛔ NEVER WRITES IN THE SESSION (review of #3594, 1): slots 04:30 / 06:00 / 09:00 only; a pass's deadline is
#     REHEAL_RTH_MARGIN_S before `rth_write_budget.WINDOW_START` (09:25, so 09:20), and its workers stop the moment
#     `rth_write_budget.in_session()` holds.
#   * ⭐ THE STREAM WINS ITS RECENT MINUTES (review, 2): a bucket is judged only when it ended at or before
#     min(slot, floor_5m(read) - max(REHEAL_LAG_S, RECENT1_S)): never the forming bucket, never one the stream's ring
#     (RECENT1_S) may still rewrite. A 1m write happens under `_m1_write_lock` (the stream's and the repairs' 1m lock)
#     with the comparison RE-READ under it; a 5m write re-reads its rows just before writing and drops any that moved.
#   * ⭐ DERIVED TIERS FOLLOW (review, 3): after a 5m replacement, the day's stored 15m/30m/60m are re-derived from the
#     stored 5m (`_settle_rederive`, local, whole buckets only, undo-logged).
#   * ⭐ BUDGET (review, 4): a 1m-covered ticker's 5m is BUILT from its re-healed 1m locally (no second vendor call);
#     each tier's start is rotated by day and slot; a pass cut by its deadline RESUMES (its progress on disk) while the
#     slot's start window is open, and is never marked done short.
#   * Undo-logged: each replaced row's stored values go to the reseal undo log FIRST (`reseal_backfill._log_changes`,
#     reason "pm-reheal"; a bucket the store lacked logs as "insert"), so `restore_changes` brings it back. A full log
#     stops the pass (nothing unlogged is written). Never deletes a row.
#   * Paced by the settle's token bucket (`_settle_take`); one pass at a time; REHEAL_MAX_S caps a pass.
#   * YIELDS to the settle (`_settle["running"]`, `_settle_gate`) and to a reseal backfill / cleanup run.
#   * A vendor answer on another split basis is never written row by row (`reseal_backfill.split_basis`).
# Kill switch: BARS_LIVE_REHEAL_ENABLED=0. Counters: status()["reheal"].
REHEAL_ENABLED = os.environ.get("BARS_LIVE_REHEAL_ENABLED", "1") == "1"
#: (slot minute of the ET day, the last minute it may still START or RESUME): 04:30, 06:00, 09:00
REHEAL_SLOTS = ((4 * 60 + 30, 5 * 60 + 55), (6 * 60, 8 * 60 + 55), (9 * 60, 9 * 60 + 15))
REHEAL_LAG_S = int(os.environ.get("BARS_LIVE_REHEAL_LAG_S", "120"))
REHEAL_RTH_MARGIN_S = int(os.environ.get("BARS_LIVE_REHEAL_RTH_MARGIN_S", "300"))
REHEAL_WORKERS = max(1, int(os.environ.get("BARS_LIVE_REHEAL_WORKERS", "3")))
REHEAL_MAX_S = float(os.environ.get("BARS_LIVE_REHEAL_MAX_S", str(25 * 60)))
REHEAL_SAVE_EVERY = 25
_REHEAL_FILE = "live_reheal_done.json"
_REHEAL_COUNTS = ("series", "answered", "failed", "rows_replaced", "rows_immaterial", "rows_forming_skipped",
                  "rows_moved_skipped", "split_basis_skipped", "undo_logged", "vendor_calls", "local5_series",
                  "derived_rows", "resumed_skipped")
_reheal: dict = {"running": False, "day": None, "slot": None, "slots_done": [], "passes": 0, "yielded": 0,
                 "skipped_busy": 0, "ended": None, "started_at": None, "finished_at": None, "last": None,
                 **{k: 0 for k in _REHEAL_COUNTS}}
_reheal_gate = threading.Lock()
_reheal_file_lock = threading.Lock()


def _reheal_busy() -> Optional[str]:
    """Why the re-heal must not run now (the settle, a reseal backfill / cleanup), or None."""
    if _settle.get("running") or _settle_gate.locked():
        return "settle"
    try:
        from api.services import reseal_backfill, reseal_cleanup
        if reseal_backfill.running() or reseal_cleanup.running():
            return "reseal"
    except ImportError:  # no reseal module: nothing to yield to
        pass
    return None


def _reheal_in_session() -> bool:
    from api.services import rth_write_budget
    return rth_write_budget.in_session(datetime.fromtimestamp(_now_wall(), _ET))


def _reheal_state(ymd: int) -> dict:
    st = _json_load(_REHEAL_FILE, {}) or {}
    try:
        if int(st.get("ymd") or 0) != ymd:
            return {"ymd": ymd, "slots": [], "progress": {}}
        return {"ymd": ymd, "slots": [int(x) for x in st.get("slots", [])],
                "progress": {str(k): list(v) for k, v in (st.get("progress") or {}).items()}}
    except (TypeError, ValueError, AttributeError):
        return {"ymd": ymd, "slots": [], "progress": {}}


def _reheal_done_load(ymd: int) -> set:
    return set(_reheal_state(ymd)["slots"])


def _reheal_save(ymd: int, slot: int, done_units: Optional[set] = None, slot_done: bool = False) -> None:
    with _reheal_file_lock:
        st = _reheal_state(ymd)
        if slot_done:
            st["slots"] = sorted(set(st["slots"]) | {int(slot)})
            st["progress"].pop(str(slot), None)
        elif done_units is not None:
            st["progress"][str(slot)] = sorted(done_units)
        _json_save(_REHEAL_FILE, dict(st, at=time.time()))
        _reheal["slots_done"] = list(st["slots"])


def reheal_due(now: datetime) -> Optional[int]:
    """The slot (minute of the ET day) a re-heal pass is due for at `now`, or None: a trading day, inside the slot's
    start window, not yet done today, and never inside the session's write window."""
    if not (REHEAL_ENABLED and enabled()):
        return None
    from api.services import bars_fetch, rth_write_budget
    d = now.astimezone(_ET)
    if not bars_fetch._is_trading_day_ymd(d) or rth_write_budget.in_session(d):
        return None
    m = d.hour * 60 + d.minute
    ymd = int(d.strftime("%Y%m%d"))
    for slot, last in REHEAL_SLOTS:
        if slot <= m <= last:
            return None if slot in _reheal_done_load(ymd) else slot
    return None


def _reheal_closed_by(hi: int, read_s: float) -> int:
    """The end (unix s) a judged bucket must have ended by: the slot, and the stream's recent window before the read."""
    return min(int(hi), int(read_s) // 300 * 300 - max(REHEAL_LAG_S, RECENT1_S))


def _reheal_diff(sym: str, tf: str, got: list, lo: int, closed_by: int, out: dict) -> tuple[dict, list]:
    """(stored, the bars of `got` to write): material only, never across a split's basis. `got` is closed buckets."""
    from api.services import reseal_backfill as rb
    stored = _stored_rows(sym, tf, lo, closed_by)
    diff = []
    for b in got:
        r = stored.get(int(b["t"]))
        if _material(b, r):
            diff.append(b)
        elif not _same_exact(b, r):
            out["immaterial"] += 1
    if diff and rb.split_basis([(stored.get(int(b["t"])), b) for b in diff if stored.get(int(b["t"])) is not None]):
        out["split"] += len(diff)
        _log.warning("[bars-live] reheal %s tf=%s: %d diffs on a split's basis, not written", sym, tf, len(diff))
        diff = []
    return stored, diff


def _reheal_write(sym: str, tf: str, got: list, lo: int, closed_by: int, checked_at: float, out: dict) -> int:
    """Judge and write `got` for `sym`/`tf`, undo-logged first. 1m: the whole judgement under `_m1_write_lock`, so a
    stream or repair write of the same minute lands entirely before or after it. 5m: the judged rows re-read just
    before the write; any that moved since are dropped (the newer writer stands)."""
    from api.services import bars_sqlite, rth_write_budget
    from api.services import reseal_backfill as rb
    if tf == "1":
        # (2026-12-17, A LIVE PUSH FIRST) a push takes `_m1_write_lock` too: a bulk re-heal gives way BEFORE taking it
        # and never inside it (`bulk_writes(None)`), or the push would wait on the lock this thread holds while it waits
        rth_write_budget.give_way_to_push()
        with _m1_write_lock, rth_write_budget.bulk_writes(None):
            stored, diff = _reheal_diff(sym, tf, got, lo, closed_by, out)
            if not diff:
                return 0
            out["logged"] += rb._log_changes(sym, tf, stored, [int(b["t"]) for b in diff], "pm-reheal")
            bars_sqlite.put_bars(sym, tf, diff, checked_at=checked_at)
    else:
        stored, diff = _reheal_diff(sym, tf, got, lo, closed_by, out)
        if not diff:
            return 0
        now_rows = _stored_rows(sym, tf, lo, closed_by)
        keep = [b for b in diff if now_rows.get(int(b["t"])) == stored.get(int(b["t"]))]
        out["moved"] += len(diff) - len(keep)
        diff = keep
        if not diff:
            return 0
        out["logged"] += rb._log_changes(sym, tf, stored, [int(b["t"]) for b in diff], "pm-reheal")
        bars_sqlite.put_bars(sym, tf, diff, checked_at=checked_at)
    out["replaced"] += len(diff)
    return len(diff)


def _reheal_one(sym: str, tf: str, lo: int, hi: int, local5: bool = False) -> dict:
    """Re-read `sym`'s `tf` from `lo` and write the material, closed differences. `local5` (a 1m unit whose ticker is
    also 5m-covered): its 5m is then built from the stored (re-healed) 1m, no vendor call. A replaced 5m re-derives
    the day's stored 15m/30m/60m."""
    from api.services import bars_fetch
    _settle_take()
    checked_at = _now_wall()
    closed_by = _reheal_closed_by(hi, checked_at)
    out = {"answered": False, "replaced": 0, "immaterial": 0, "forming": 0, "split": 0, "logged": 0, "moved": 0,
           "local5": 0, "derived": 0}
    if closed_by <= lo:
        return out
    # THE ONE forming-bucket guard: a bucket is judged only when it ENDED by `closed_by` (the read asks no further)
    raw = _fetch(sym, int(tf), lo * 1000, closed_by * 1000 - 1)
    got = [b for b in raw if lo <= int(b["t"]) and int(b["t"]) + 60 * int(tf) <= closed_by]
    out["forming"] = len(raw) - len(got)
    if not got:
        return out                                     # nothing answered: the stored rows stand
    out["answered"] = True
    n5 = 0
    if tf == "5":
        n5 = _reheal_write(sym, "5", got, lo, closed_by, checked_at, out)
    else:
        _reheal_write(sym, "1", got, lo, closed_by, checked_at, out)
        if local5:
            out["local5"] = 1
            end5 = closed_by // 300 * 300
            m1 = [{"t": int(r[0]), "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]}
                  for r in _stored_rows(sym, "1", lo, end5).values() if None not in r[1:5]]
            five = [b for b in bars_fetch._resample_derived("5", m1) if lo <= int(b["t"]) < end5]
            if five:
                n5 = _reheal_write(sym, "5", five, lo, end5, checked_at, out)
    if n5:
        d, _held, _clean = _settle_rederive(sym, lo, closed_by // 300 * 300, checked_at, log_reason="pm-reheal",
                                            whole_only=True)
        out["derived"] += d
    return out


def reheal_pass(slot: int, now: Optional[datetime] = None) -> dict:
    """One re-heal pass for `slot` (minute of the ET day) of `now`'s day. Never two at once; refuses while busy."""
    if not _reheal_gate.acquire(blocking=False):
        return {"refused": "a re-heal pass is running"}
    try:
        return _reheal_pass_gated(slot, now)
    finally:
        _reheal_gate.release()


def _rotated(xs: list, k: int) -> list:
    if not xs:
        return xs
    k %= len(xs)
    return xs[k:] + xs[:k]


def _reheal_pass_gated(slot: int, now: Optional[datetime]) -> dict:
    from api.services import bars_fetch, rth_write_budget
    from api.services import reseal_backfill as rb
    d = (now or datetime.now(_ET)).astimezone(_ET)
    ymd = int(d.strftime("%Y%m%d"))
    busy = _reheal_busy() or ("session" if _reheal_in_session() else None)
    if busy:
        _reheal["skipped_busy"] += 1
        return {"refused": busy}
    lo, _hi = bars_fetch._session_window(d, "eth")
    hi = int(datetime(d.year, d.month, d.day, slot // 60, slot % 60, tzinfo=_ET).timestamp())
    ws = rth_write_budget.WINDOW_START
    stop_at = min(_now_wall() + REHEAL_MAX_S,
                  datetime(d.year, d.month, d.day, ws.hour, ws.minute, tzinfo=_ET).timestamp() - REHEAL_RTH_MARGIN_S)
    with _lock:
        c1, c5 = sorted(_covered1), sorted(_covered5)
    rot = ymd * 31 + slot
    set1 = set(c1)
    work = ([(s_, "1") for s_ in _rotated(c1, rot)]               # 1m first: the minutes a first paint reads
            + [(s_, "5") for s_ in _rotated([s_ for s_ in c5 if s_ not in set1], rot)])
    local5 = set1 & set(c5)
    done_units = set(_reheal_state(ymd)["progress"].get(str(slot), []))
    resumed = [w for w in work if f"{w[0]}/{w[1]}" in done_units]
    if resumed:
        work = [w for w in work if f"{w[0]}/{w[1]}" not in done_units]
    counts = {k: 0 for k in _REHEAL_COUNTS}
    counts.update(series=len(work), resumed_skipped=len(resumed))
    _reheal.update(running=True, day=ymd, slot=slot, started_at=time.time(), finished_at=None, ended=None)
    pos, guard, ended, since_save = [0], threading.Lock(), ["done"], [0]

    @rth_write_budget.bulk_writes("pm-reheal")   # (2026-12-17) its store writes give way to a live push first
    def _worker() -> None:
        while True:
            if ended[0] != "done":
                return
            why = _reheal_busy()
            if why:
                ended[0] = f"yielded to {why}"
                return
            if _now_wall() >= stop_at or _reheal_in_session():
                ended[0] = "timed out"
                return
            with guard:
                if pos[0] >= len(work):
                    return
                sym, tf = work[pos[0]]
                pos[0] += 1
            try:
                r = _reheal_one(sym, tf, lo, hi, local5=(tf == "1" and sym in local5))
            except rb.UndoLogFull:                   # nothing unlogged is ever written: the pass stops
                with guard:
                    counts["failed"] += 1
                ended[0] = "undo log full"
                return
            except Exception as e:  # noqa: BLE001 - one series failing never ends the pass
                _log.warning("[bars-live] reheal %s tf=%s failed: %s", sym, tf, e)
                with guard:
                    counts["vendor_calls"] += 1
                    counts["failed"] += 1
                continue
            with guard:
                counts["vendor_calls"] += 1
                counts["answered"] += int(r["answered"])
                counts["rows_replaced"] += r["replaced"]
                counts["rows_immaterial"] += r["immaterial"]
                counts["rows_forming_skipped"] += r["forming"]
                counts["rows_moved_skipped"] += r["moved"]
                counts["split_basis_skipped"] += r["split"]
                counts["undo_logged"] += r["logged"]
                counts["local5_series"] += r["local5"]
                counts["derived_rows"] += r["derived"]
                done_units.add(f"{sym}/{tf}")
                since_save[0] += 1
                save = since_save[0] >= REHEAL_SAVE_EVERY
                if save:
                    since_save[0] = 0
            if save:
                _reheal_save(ymd, slot, set(done_units))

    try:
        threads = [threading.Thread(target=_cpu_pin.bg(_worker), daemon=True, name=f"bars-live-reheal-{i}")
                   for i in range(min(REHEAL_WORKERS, max(1, len(work))))]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
    finally:
        _reheal["running"] = False
    for k in _REHEAL_COUNTS:                       # running totals since start; `last` is this pass
        _reheal[k] = (counts[k] if k == "series" else _reheal[k] + counts[k])
    _reheal.update(passes=_reheal["passes"] + 1, ended=ended[0], finished_at=time.time(),
                   last=dict(counts, ended=ended[0], slot=slot, day=ymd))
    if ended[0] in ("done", "undo log full"):      # the slot is not run again today
        _reheal_save(ymd, slot, slot_done=True)
    else:                                          # yielded or cut: resumes from its progress while the window is open
        _reheal_save(ymd, slot, set(done_units))
        if ended[0].startswith("yielded"):
            _reheal["yielded"] += 1
    _log.info("[bars-live] reheal %s slot %02d:%02d %s: %s", ymd, slot // 60, slot % 60, ended[0], counts)
    return dict(counts, ended=ended[0], slot=slot, day=ymd)


def _reheal_loop() -> None:
    while True:
        time.sleep(30)
        try:
            now = datetime.now(_ET)
            slot = reheal_due(now)
            if slot is not None:
                reheal_pass(slot, now)
        except Exception as e:  # noqa: BLE001
            _log.warning("[bars-live] reheal loop error: %s", e)


def _start_push_warm() -> None:
    """(2026-12-18) A fresh process reads back the pages its live writes will touch, for the universe the checkpoint
    named (`bars_push_warm`: background, rate-limited, once per process). Never raises."""
    try:
        from api.services import bars_push_warm
        bars_push_warm.start(_restored)
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-live] push warm did not start (non-fatal): %s", e)


def start() -> None:
    global _threads_started
    if _threads_started:
        return
    _threads_started = True
    if enabled():
        try:
            load_checkpoint()
        except Exception as e:  # noqa: BLE001
            _log.warning("[bars-live] checkpoint read failed: %s", e)
        _start_push_warm()
    if RETAIN1_ENABLED:
        threading.Thread(target=_cpu_pin.bg(_retain1_loop), daemon=True, name="bars-live-retain1").start()
    threading.Thread(target=_cpu_pin.bg(_backfill_loop), daemon=True, name="bars-live-backfill").start()
    _start_ckpt_saver()
    if enabled1():
        threading.Thread(target=_cpu_pin.bg(_m1_loop), daemon=True, name="bars-live-1m").start()
        threading.Thread(target=_cpu_pin.bg(_seed1_loop), daemon=True, name="bars-live-1m-seed").start()
        if self_check_mode() != "0":
            threading.Thread(target=_cpu_pin.bg(_self_check_loop), daemon=True, name="bars-live-self-check").start()
    try:
        _load_settle_marker()
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-live] settle marker read failed: %s", e)
    threading.Thread(target=_cpu_pin.bg(_settle_loop), daemon=True, name="bars-live-settle").start()
    try:
        # (2026-12-18) this service's BARS_DERIVE_FROM_BASE stamped for the worker, and the worker's read: the mode in
        # force is the lower of the two (`bars_fetch.derive_mode`). Its own thread: the settle loop blocks for hours.
        from api.services import bars_fetch as _bf
        _bf.derive_peer_start("bars-api")
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-live] derive peer start failed: %s", e)
    try:
        # (2026-12-24, class D) a 15m / 30m / 60m stored while forming is rebuilt from its base once the stream proves
        # the base complete: its own thread, started only when BARS_SETTLED_INTRADAY is not off
        from api.services import bars_settled_intraday as _settled
        _settled.start()
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-live] settled-intraday start failed: %s", e)
    try:
        from api.services import pack_reconcile as _reconcile
        _reconcile.start_loop()                      # (2026-12-17) its own loop, never behind the settle loop's passes
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-live] pack reconcile loop start failed: %s", e)
    try:
        # (2026-12-28) the gaps a chart read would be cut at, filled or proved ahead of time: its own thread, started
        # only when BARS_GAP_SWEEP is not off (or BARS_HOLE_FILL_UNDO names tickers to take back, done first); it works
        # on the leader alone, outside a trading day's busy hours
        from api.services import bars_gap_sweep as _gap_sweep
        _gap_sweep.start()
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-live] gap sweep start failed: %s", e)
    if REHEAL_ENABLED:
        threading.Thread(target=_cpu_pin.bg(_reheal_loop), daemon=True, name="bars-live-reheal").start()
    how = _start_daily()
    _log.info("[bars-live] started (enabled=%s, 1m=%s, daily poll in %s)", enabled(), enabled1(), how)


def status() -> dict:
    with _lock:
        s = dict(_state)
        s["covered5"] = len(_covered5)
        s["gap_pending"] = len(_gap_from)
        s["b0_stream_tickers"] = len(_b0_stream)
        s["daily_seen"] = len(_daily_seen)
        s["retain1"] = dict(_retain1, enabled=RETAIN1_ENABLED, dry_run_mode=RETAIN1_DRY_RUN, sessions=RETAIN1_SESSIONS,
                            member_empty_refused=_member_guard["empty_refused"])
        s["checkpoint"] = {k: v for k, v in _ckpt.items() if k != "last_mono"}
        s["late_rows"] = _late["rows"]
        s["late_minute_fix"] = dict(_late_fix, pending=len(_late_q))
        s["self_check"] = dict(_self_chk, mode=self_check_mode())
        s["read_again"] = dict(_again, pending=len(_again_at))
        s["late_rows_past_s"] = {tf: dict(h) for tf, h in _late_past.items()}
        s["proof_refused_tickers"] = _late["refused_tickers"]
        s["proof_unnamed_batches"] = _late["unnamed_batches"]
        s["live_late_s"] = LIVE_LATE_S
        s["settle"] = dict(_settle, enabled=SETTLE_ENABLED)
        from api.services import bars_sqlite as _sq
        s["kept_wicks"] = dict(_sq._kept_wicks)       # bars whose longer wick a read was not let store, since the start
        try:
            from api.services import bars_night_fill as _night
            s["night_fill"] = _night.status()
            from api.services import bars_vendor_check as _vcheck
            s["vendor_check"] = _vcheck.status()
        except Exception:  # noqa: BLE001 - a status read never fails
            pass
        s["daily_reach"] = dict(_reach)
        s["reheal"] = dict(_reheal, enabled=REHEAL_ENABLED, slots_done=list(_reheal.get("slots_done") or []))
        try:
            from api.services import bars_daily_holes
            s["daily_holes"] = bars_daily_holes.status()
        except Exception:  # noqa: BLE001 - a status read never fails
            pass
        try:
            from api.services import split_auto
            s["split_auto"] = split_auto.status()
        except Exception:  # noqa: BLE001 - a status read never fails
            pass
        if enabled1():
            m1 = {k: v for k, v in _s1.items() if k != "m1_last_push_mono"}
            m1.update(covered1=len(_covered1), gap1_pending=len(_gap1_from),
                      recent1_entries=_recent1_meta["n"], recent1_minutes=len(_recent1),
                      urgent1=len(_urgent1), recover1=len(_recover1), seed1=len(_seed1),
                      seed={k: v for k, v in _seed1_meta.items() if k not in ("members", "next_at", "hist_dirty",
                                                                             "hist_loaded")},
                      repairing1=len(_repairing1), m1_alive=m1_alive())
            s["m1"] = m1
    s["enabled"] = enabled()
    s["stream_alive"] = stream_alive()
    s["daily_alive"] = daily_alive()
    s["push_cost"] = push_cost()
    try:
        from api.services import bars_sqlite as _sq2
        s["write_prefetch"] = _sq2.prefetch_stats()   # timeouts / skipped_lagging: a prefetch that cannot keep up
    except Exception:  # noqa: BLE001 - a status read never fails
        pass
    lp = s.pop("last_push_mono")
    s["last_push_age_s"] = None if lp is None else round(_now_mono() - lp, 1)
    dl = s.pop("daily_last_ok_mono")
    s.pop("daily_last_ok_wall", None)
    s["daily_age_s"] = None if dl is None else round(_now_mono() - dl, 1)
    return s


def _reset_for_tests() -> None:
    global _restored, _view
    _restored = None
    _view = None
    _ckpt.update({"last_mono": None, "saves": 0, "save_errors": 0, "loaded": None, "adopted": 0})
    _ckpt_worker["gen"] += 1          # a saver a test started ends; pushes save inline again
    _cov.update(gen=0, saved_gen=None)
    _ckpt_worker["thread"] = None
    _ckpt_wake.set()
    _daily_ok.update(saved_mono=None, read_mono=None, read=None)
    with _push_cost_lock:
        _push_cost.update(since=None, n=0, slow=0, rows_max=0, last=None, push=[], lock=[], wait=[], prefetch=[])
    with _lock:
        for k in _state:
            _state[k] = 0 if isinstance(_state[k], int) and k not in (
                "epoch_ms", "first_full_bucket_ms", "watermark_ms", "backfill_epoch") else None
        for k in ("pushes", "rows_written", "daily_rows_written", "daily_polls",
                  "backfill_done", "backfill_failed"):
            _state[k] = 0
        _covered5.clear()
        _history5_complete.clear()
        _daily_seen.clear()
        _recent.clear()
        _contig.clear()
        _last_daily.clear()
        _gap_from.clear()
        _gap_unseen.clear()
        _extra.update(day=None, names=[], at=None, asked=0, got=0)
        _final.update(day=None, tried_at=None, written=0, differed=0, result=None)
        _b0_stream.clear()
        _b0_provider.clear()
        _urgent.clear()
        _urgent_set.clear()
        _b0_ver.clear()
        for k in ("backfill_gap_repairs", "backfill_full", "resyncs_requested"):
            _state[k] = 0
        for k in _s1:
            _s1[k] = None if k in ("m1_last_push_mono", "m1_watermark_ms") else 0
        for coll in (_covered1, _history1_complete, _gap1_from, _recent1, _m1_ver, _urgent1,
                     _recover1, _seed1, _cov_hist, _queued1, _repairing1, _retry1_after, _eth_minute):
            coll.clear()
        _recent1_meta.update(n=0, newest=None, before=None)
        _seed1_meta.update(epoch=None, built_at=None, size=0, by_source={}, members=[], next_at=0.0, taken=0,
                           members_covered_10m=None, hist_dirty=False, hist_loaded=False)
        for own in _own_last.values():
            own.clear()
        _retain1.update(running=False, done_ymd=None, done_dry=False, day=None, cutoff=None, dry_run=None,
                        candidates=0, kept=0, thin_kept_deeper=0, trimmed_tickers=0, rows_deleted=0,
                        rows_below_cutoff=0, seals_kept=0, seals_reset=0, markers_cleared=0, max_hold_ms=0.0,
                        passes=0, yielded=0, skipped_busy=0, skipped_unsafe=0, unsafe_why=None, ended=None,
                        started_at=None, finished_at=None, dry=None)
        _member_guard.update(empty_refused=0)
        _late.update(rows=0, refused_tickers=0, unnamed_batches=0)
        for _k in _late_fix:
            _late_fix[_k] = 0
        _self_chk.update(looks=0, candles=0, poorer=0, healed=0, left=0, failed=0, last=None)
        _again_at.clear()
        _again_mins.clear()
        _again.update(noted=0, read=0, found=0, failed=0)
        for _h in _late_past.values():
            for _k in _h:
                _h[_k] = 0
        _settle_bucket.update(tokens=None, at=None)
        _settle.update(done_ymd=None, running=False, tickers=0, changed_tickers=0, rows_replaced=0, rows_immaterial=0,
                       seals_touched=0,
                       rows_vendor_lacks=0, derived_rows=0, failed=0, started_at=None, finished_at=None)
        _reheal.update(running=False, day=None, slot=None, slots_done=[], passes=0, yielded=0, skipped_busy=0,
                       ended=None, started_at=None, finished_at=None, last=None, **{k: 0 for k in _REHEAL_COUNTS})
    _m1_wakeup.clear()
    with _late_q_lock:
        _late_q.clear()
        _late_q_set.clear()
