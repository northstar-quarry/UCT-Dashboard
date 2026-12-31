"""Filling (or proving) the gap a newest-N chart read is cut at (2026-12-19; rebuilt on master 2026-12-28).
Switch: BARS_HOLE_FILL = 0 (the default: nothing runs) | dry | 1.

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
Measured again 2026-12-28 (130 symbols of the ext list, the chart's own first read): 41 answered cut at 1m, 23 at 15m,
21 at 60m.

WHO ASKS. (1) A READ, ONLY WITH ITS OWN SWITCH (BARS_HOLE_FILL_ON_READ=1; unset: no read asks, whatever BARS_HOLE_FILL
says. Review of #6725, R4: armed with the job it queued vendor reads and store writes at any hour, in the session
too). When `read_newest` cuts, it calls `note_cut` (cheap, never raises, never waits). On bars-api only
(BARS_API_ENABLED=1, never in a seed build, the worker or the web pod): a
FOLLOWER hands the ask to the leader (`bars_api_roles.send_kick("holefill", ...)`, deduped per process); the LEADER
queues ONE job per (ticker, tf): deduped while queued, then a per-series COOLDOWN, a bounded queue. One daemon thread
runs the jobs, never a request thread: the member's answer is the cut one now and the whole one on a later ask.
(2) THE GAP SWEEP (`bars_gap_sweep`, its own switch): ahead of any read, one series at a time on its own thread, through
`run_job` itself (`claim` / `release` keep the two from working one series at once).
Both spend ONE budget of vendor reads a minute (`_take_budget`, BARS_HOLE_FILL_PER_MIN).

A JOB (`run_job`) works on a STRETCH (older, newer): two stored rows of the series with at least one unproven gap of
over 7 days between them (a read's cut is the stretch of one gap). It asks nothing of the vendor (`refusal`) when:
  * `undone`: a person took the ticker back BY NAME (UNDO, below): it stays out of every run, in every timeframe;
  * `wide`: the stretch is longer than MAX_WINDOW_DAYS (one read could not span it, and a gap that long between two
    rows of one series is not presumed a quiet stretch); `dense`: shorter than that, but at the density the series
    shows the vendor's answer could pass READ_ROWS rows (`reach_days`: a read is bounded in what it can bring);
  * `no_floor` / `before_floor`: the series' current company is not known to begin on or before `older`. The floor is
    the worker's own rule (`ffseed_intraday.span_floor_ts`, review of #6116; `floor_ts`): the first day of the symbol's SERVED daily
    (the daily serve path's listing cutoff), never before its current run (`bars_symbol_since`) or company
    (`bars_series_start`), nor before the end of a silent stretch of that daily (21 days or more) that nothing has
    judged since (`bars_series_start.unjudged_from`; review of the weekend's order, L1: without a listing day on file
    the cutoff cannot see a change of company inside a stretch of under 150 days). An earlier company's rows under a
    reused symbol stay behind the cut, as they are today;
  * `stale_daily`: the store's daily does not reach the day of the stretch's newest row, so it cannot say which days
    of the stretch traded (the hole rule below reads it);
  * `split_pending` / `split_near` (review of #6725, R1): the symbol's split is not settled (the split check has not
    finished it or was told to leave it: `bars_regrain._split_pending`, as the vendor check, the regrain and the
    half-tick repair skip it; a record that cannot be read refuses every symbol), or a split is DECLARED for a day on or
    after the stretch's older day, less the merge's own pad (`data_sync._merge_split_near`): around a split the store's
    rows and the vendor's answer may sit on two price bases;
  * `known_hole` / `known_unanchored`: this very stretch was read before and holds a hole, or the vendor's complete
    answer did not hold the store's rows at its ends (both below); the vendor is not asked again for REFUSED_TTL_S.
Else ONE vendor read (`bars_fetch._fetch_intraday_range`, the vendor of record only; never a fallback vendor's rows) for
the ET days the stretch spans, and FIRST, BEFORE ANY ROW IS ADDED OR ANYTHING PROVED (`anchors`; review of #6725, R1):
  * THE ANSWER MUST AGREE WITH THE ROWS THE STORE HOLDS. It must hold the store's row at `older` AND at `newer`
    (`unanchored` otherwise: a clean "nothing" for days the store holds rows on is a contradiction, never a proof; a
    renamed symbol, the rows of an earlier fallback vendor), and every row of the stretch that both hold must have the
    store's open and close within `spike_share.BASIS_TOL` (0.5%: bars-api's own basis rule, as `pack_reconcile`,
    `one_writer` and `bars_15m_from_5m` apply it), compared as the store would write the vendor's bar
    (`bars_sqlite.stored_image`). One beyond it is `basis`: the vendor's answer is split-adjusted as of today, the
    store's row as of the day it was fetched, and a split inside or after the gap leaves them a ratio apart (a
    1-for-10 reverse split: tenfold). Filling and proving such a stretch would draw that step on the chart, and
    nothing on the serve path heals an intraday basis step. Either way NOTHING is written and nothing proved.
Then, in mode 1:
  * ADD ONLY, INSIDE THE STRETCH. The vendor's bars strictly between `older` and `newer` that the store lacks are
    written (`_put_bars_bounded`, on_conflict "ignore"). NO HELD ROW IS REWRITTEN OR REMOVED, whatever the vendor says
    of it (owner ruling 2026-12-26: an odd-lot regular-hours bar is a real print and stays).
  * THE PROOF (`bars_fetch.note_provider_span` of [`older`, `newer`], persisted by `proven_span_store`, so the read is
    no longer cut there in any process) only when ALL hold:
      - the answer was COMPLETE: rows and every page OK with no further page (`facts["complete"]`). A fault or a
        page cap proves nothing (an empty answer never reaches here: it holds neither end's row);
      - EVERY bar of the answer inside the stretch is READ BACK from the store (one the store did not take: no proof);
      - NO HOLE (the worker's `ffseed_intraday.traded_gap_end`, review of #6116 R1; `hole_start`): no gap of over 7 days left inside the stretch
        holds a whole day the store's DAILY shows traded at or over the thin-day limit (the vendor's intraday
        aggregates sometimes miss days of a small name; BARS_HOLE_FILL_THIN_HOLES=0 counts every traded day). With a
        hole the proof starts at the first stored row after the newest one, the read stays cut at the hole, and the
        stretch is remembered (`known_hole`).
Then the read's next older cut, up to MAX_ROUNDS reads a job.

UNDO. Every row a job adds and every span it notes is LOGGED FIRST, by RUN (`hole_fill_rows`, `hole_fill_spans` in
bars.db; a read's jobs are run "read", the sweep's its BARS_GAP_SWEEP_RUN token). The rows: each bar is logged as the
store will write it (`bars_sqlite.stored_image`) BEFORE the write, in slices that give the lock away; after the write
the log is settled to what the store holds (`_log_settle`). bars-api restarts about 20 times a day: a fill killed
half way leaves no row the log does not know (review of #6725, R2: logged after the write, its first slices were
rows no undo could find). `undo(run)` takes the spans back out
of the stored proofs (what stood before each is recorded again) and deletes each added row only while it is still
exactly as written; the served caches of those series are dropped. `python -m api.services.bars_hole_fill undo <run |
ALL> [TICKER ...]` on the leader, then restart bars-api (the leader keeps proofs in memory for up to 24 h), or set
BARS_GAP_SWEEP=undo (the leader undoes BARS_GAP_SWEEP_RUN once, in process: `bars_gap_sweep`). `... runs` lists them.
A TICKER UNDONE BY NAME STAYS OUT (review of the sweep's stages, M1; `hole_fill_out`): every new run token begins at A
again, so the next stage wrote the same rows back within minutes. `undo <run> TICKER ...` writes the tickers down FIRST,
and `refusal` answers `undone` for them, whatever the run. `... out` lists them; `... back TICKER ...` takes them off the
list. An undo of a whole run writes nobody down: that run is meant to be made again under a new token.
BY NAME WITHOUT A COMMAND (2026-12-30): BARS_HOLE_FILL_UNDO=<run>:TICKER,TICKER[;<run>:...], done once by the leader at
bars-api's start, before the sweep of the same start works on anything (`undo_named`, `bars_gap_sweep._loop`), so the
stage that begins in the same call leaves those tickers out. A later start with the same names does nothing and says so.
An unknown run, a ticker the run never wrote, no ticker, ALL: nothing is undone for that part, and the line names it.
Unset, empty, 0: nothing.
A ROW THE PACKS' ADOPTION TOUCHED SINCE is taken back too, at any hour (`_adopted`); any other row written since stays.

`dry`: the job READS THE VENDOR and LOGS what it would write and prove (`[hole-fill] dry ...`), and writes NOTHING (no
row, no proof, no log row, no cache bust). (The sweep's own dry reads no vendor at all.)

Rails: tests/test_bars_hole_fill.py.
"""
from __future__ import annotations

import collections
import json
import logging
import os
import threading
import time
from datetime import date, datetime
from typing import Optional, Sequence

from api.services import bars_cpu_pin as _cpu_pin

_log = logging.getLogger(__name__)

ENV = "BARS_HOLE_FILL"
#: the switch's default and vocabulary, as the flag ledger's index reads them (feature_flag_index.mode_flags)
HOLE_FILL_MODE_FLAGS = {"BARS_HOLE_FILL": ("0", ("0", "dry", "1")),
                        "BARS_HOLE_FILL_ON_READ": ("0", ("0", "1"))}
#: Per (ticker, tf): no second job inside this many seconds after one was queued.
COOLDOWN_S = float(os.environ.get("BARS_HOLE_FILL_COOLDOWN_S", str(6 * 3600)) or 6 * 3600)
#: Vendor reads (one per stretch) the leader may make in any 60 s: the reads' jobs and the sweep's together.
BUDGET_PER_MIN = max(1, int(os.environ.get("BARS_HOLE_FILL_PER_MIN", "20") or 20))
#: Jobs waiting at most; a cut seen while the queue is full is dropped (asked again on a later read).
MAX_QUEUE = max(1, int(os.environ.get("BARS_HOLE_FILL_MAX_QUEUE", "2000") or 2000))
#: Stretches one job reads (each one vendor read, each under the budget).
MAX_ROUNDS = max(1, int(os.environ.get("BARS_HOLE_FILL_MAX_ROUNDS", "4") or 4))
#: The widest stretch one read asks for (as a `to=` fill round: `bars_fetch._TO_FILL_ROUND_MAX_DAYS`). A wider one is
#: never read and never proved (`wide`).
MAX_WINDOW_DAYS = 400
#: The rows one read is sized to bring at most, at the density the stored series shows (`reach_days`).
READ_ROWS = 60000
#: The days of stored rows from a stretch's newest row on that its density is read from (the side the read kept: the
#: days before it are the gap), and the margin the vendor is given over it (bars it holds that the store lacks).
DENSITY_DAYS, DENSITY_MARGIN = 30, 2.0
#: A follower asks the leader about one series at most once per this many seconds.
FOLLOWER_DEDUP_S = 60.0
#: A stretch found to hold a hole is not read again for this long (the vendor's aggregates of a past day do not change).
REFUSED_TTL_S = 30 * 86400.0
#: The run a read's jobs are logged under (the sweep's are its own token).
READ_RUN = "read"
#: The daily rows read for the served daily's first day (the worker's `ffseed_onemin_depth.DAILY_READ`).
DAILY_READ = 320
#: Why a stretch is never read (`refusal`), in the order they are judged.
LOCAL_REFUSALS = ("undone", "wide", "dense", "no_floor", "before_floor", "stale_daily", "split_pending", "split_near",
                  "known_hole", "known_unanchored")
#: How long the split check's list of unsettled symbols is kept in this process (a pass judges thousands of series).
PENDING_TTL_S = 60.0

_DDL = (
    "CREATE TABLE IF NOT EXISTS hole_fill_rows (run TEXT NOT NULL, ticker TEXT NOT NULL, tf TEXT NOT NULL, "
    "ts INTEGER NOT NULL, o REAL, h REAL, l REAL, c REAL, v REAL, at REAL NOT NULL, undone REAL, "
    "PRIMARY KEY (run, ticker, tf, ts)) WITHOUT ROWID",
    "CREATE TABLE IF NOT EXISTS hole_fill_spans (run TEXT NOT NULL, ticker TEXT NOT NULL, tf TEXT NOT NULL, "
    "lo INTEGER NOT NULL, hi INTEGER NOT NULL, before TEXT NOT NULL, at REAL NOT NULL, undone REAL, "
    "PRIMARY KEY (run, ticker, tf, lo, hi)) WITHOUT ROWID",
    "CREATE TABLE IF NOT EXISTS hole_fill_refused (ticker TEXT NOT NULL, tf TEXT NOT NULL, older INTEGER NOT NULL, "
    "newer INTEGER NOT NULL, why TEXT NOT NULL, at REAL NOT NULL, PRIMARY KEY (ticker, tf, older, newer)) WITHOUT ROWID",
    "CREATE TABLE IF NOT EXISTS hole_fill_out (ticker TEXT NOT NULL PRIMARY KEY, run TEXT NOT NULL, at REAL NOT NULL) "
    "WITHOUT ROWID",
)

_lock = threading.Lock()
_queue: collections.deque = collections.deque()
_pending: set = set()
_cooldown: dict = {}
_spent: collections.deque = collections.deque()        # monotonic instants of the budget's last minute of reads
_asked: dict = {}                                       # a follower's own burst dedupe
_pending_splits: list = [0.0, None]                     # [read at (monotonic), the set or None]: `split_unsettled`
_worker: "threading.Thread | None" = None
_wake = threading.Event()
STATS: collections.Counter = collections.Counter()


def mode() -> str:
    """'off' (the default) | 'dry' | 'on' (BARS_HOLE_FILL: 0 / dry / 1). Only the exact values arm it."""
    v = os.environ.get(ENV, HOLE_FILL_MODE_FLAGS[ENV][0]).strip().lower()
    return {"1": "on", "dry": "dry"}.get(v, "off")


def on_read() -> bool:
    """Does a cut READ queue a job? Only with BARS_HOLE_FILL_ON_READ=1, its own switch (unset or anything else: no read
    asks and only the sweep does; module doc, WHO ASKS)."""
    return os.environ.get("BARS_HOLE_FILL_ON_READ", HOLE_FILL_MODE_FLAGS["BARS_HOLE_FILL_ON_READ"][0]).strip() == "1"


def thin_day_shares() -> int:
    """The DAILY volume under which a day with no intraday bar is a thin day, not a hole (the worker's
    `ffseed_intraday.thin_day_shares`: FFSEED_THIN_DAY_SHARES, 1000). 0: no day is thin."""
    try:
        return max(0, int(os.environ.get("FFSEED_THIN_DAY_SHARES", "") or 1000))
    except (TypeError, ValueError):
        return 1000


def thin_holes() -> bool:
    """Is a gap whose traded days are all under the thin-day limit no hole (BARS_HOLE_FILL_THIN_HOLES; default yes, as
    the worker has FFSEED_SPAN_THIN_HOLES armed)? "0": every day the daily shows volume on is a traded day."""
    return os.environ.get("BARS_HOLE_FILL_THIN_HOLES", "1").strip() != "0"


def _on_bars_api() -> bool:
    return os.environ.get("BARS_API_ENABLED", "0") == "1"


def note_cut(ticker: str, tf: str, older: int, newer: int, n: int = 0) -> None:
    """`read_newest` cut its read between stored rows `older` and `newer` (unix s). Queue the fill; never raises."""
    try:
        if mode() == "off" or not on_read() or not _on_bars_api():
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


def claim(ticker: str, tf: str) -> bool:
    """THE SWEEP takes (ticker, tf) for a job of its own: False while a read's job of the series is queued or running
    (that job does the work). A claimed series starts its cooldown, so a read cut meanwhile queues no second job."""
    key = (str(ticker).upper(), str(tf))
    with _lock:
        if key in _pending:
            return False
        _pending.add(key)
        _cooldown[key] = time.monotonic() + COOLDOWN_S
        if len(_cooldown) > 200000:
            _cooldown.clear()
    return True


def release(ticker: str, tf: str) -> None:
    with _lock:
        _pending.discard((str(ticker).upper(), str(tf)))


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
    try:                                   # its writes give way to a live push (`_put_bars_bounded`, a background caller)
        from api.services import bars_fetch as bf
        bf.set_background_caller(True)
    except Exception:                      # noqa: BLE001 - the jobs still run
        pass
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


def _et_date(ts: int):
    from zoneinfo import ZoneInfo
    return datetime.fromtimestamp(int(ts), ZoneInfo("America/New_York")).date()


def _et_day(ts: int) -> str:
    return _et_date(ts).strftime("%Y-%m-%d")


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


# ---- what the store says of a stretch, before any vendor read -----------------------------------------------------

# ⛔ THE WORKER'S RULES, COMPUTED HERE (2026-12-28). The floor and the hole rule below are `ffseed_intraday`'s own
# (`span_floor_ts`, `traded_gap_end`, `_daily_traded`; review of #6116). bars-api does not import the worker's builder
# modules (`ffseed`, `ffseed_intraday`: their threads are the worker's, tools/bars_spawn_census.py), so the three small
# functions are written out here from the same reads, and tests/test_bars_hole_fill.py pins each equal to the worker's
# (test_W*): change one and the rail names the other.

def floor_ts(ticker: str) -> Optional[int]:
    """00:00 ET of the first day a proof of `ticker` may begin (the worker's own rule, `ffseed_intraday.span_floor_ts`):
    the first day of its SERVED daily (the daily serve path's read of the newest DAILY_READ rows: its listing cutoff
    drops an earlier company's days), never before its current run (`bars_symbol_since`) or company
    (`bars_series_start`), nor before the end of a silent stretch of it that nothing has judged since
    (`bars_series_start.unjudged_from`). None: no served daily, or anything unreadable (a proof that cannot be bounded
    is not made)."""
    try:
        from zoneinfo import ZoneInfo
        from api.services import bars_fetch as bf, bars_sanitize, bars_series_start, bars_symbol_since
        t = str(ticker).upper()
        rows, _stored = bf.read_newest(t, "D", DAILY_READ, with_raw=True)
        if not rows:
            return None
        with bars_sanitize.suppress_meta_warm():
            bars = bf._fmt_sqlite_bars(rows, "D", t)
        if not bars:
            return None
        days = [date.fromisoformat(str(b["t"])[:10]) for b in bars]
        lo = days[0]
        d = bars_symbol_since.since_of(t)
        if d:
            lo = max(lo, date.fromisoformat(str(d)[:10]))
        hit = bars_series_start.start_of(t)
        if hit:
            lo = max(lo, date.fromisoformat(str(hit[0])[:10]))
        lo = bars_series_start.unjudged_from(t, [d for d in days if d >= lo]) or lo
        return int(datetime(lo.year, lo.month, lo.day, tzinfo=ZoneInfo("America/New_York")).timestamp())
    except Exception:                      # noqa: BLE001 - no bound, no proof
        return None


def daily_traded(bf, ticker: str, a: date, b: date, min_shares: int = 0) -> list:
    """The ET days in [a, b] on which the store's DAILY of `ticker` has a bar with volume; with `min_shares`, only the
    days of at least that many shares (the worker's `ffseed_intraday._daily_traded`)."""
    lo, hi = int(a.strftime("%Y%m%d")), int(b.strftime("%Y%m%d"))
    return [date(int(t) // 10000, int(t) // 100 % 100, int(t) % 100) for (t,) in bf._sqlite._conn().execute(
        "SELECT ts FROM ohlcv WHERE ticker=? AND tf='D' AND ts>=? AND ts<=? AND v>0 AND v>=?",
        (str(ticker).upper(), lo, hi, max(0, int(min_shares))))]


def _day_bounds(d: date) -> tuple:
    """[start, end) of the ET calendar day `d`, unix seconds."""
    from datetime import timedelta
    from zoneinfo import ZoneInfo
    tz, n = ZoneInfo("America/New_York"), d + timedelta(days=1)
    return (int(datetime(d.year, d.month, d.day, tzinfo=tz).timestamp()),
            int(datetime(n.year, n.month, n.day, tzinfo=tz).timestamp()))


def traded_gap_end(bf, lo: int, hi: int, held, traded) -> Optional[int]:
    """(the worker's `ffseed_intraday.traded_gap_end`, R1 of the #6116 review) Of the gaps longer than the splice gap
    between `lo`, the stored rows `held` and `hi`, the newest one holding a whole ET day of `traded`: the start of the
    first stored row after it, `hi + 1` when that gap runs to `hi`, or None (no such gap)."""
    days = sorted(set(traded or ()))
    if not days:
        return None
    pts = [int(lo) - 1] + sorted(int(t) for t in held if lo <= int(t) <= hi) + [int(hi) + 1]
    out = None
    for a, b in zip(pts, pts[1:]):
        if b - a <= bf._SPLICE_GAP_S:
            continue
        if any(_day_bounds(d)[0] > a and _day_bounds(d)[1] <= b for d in days):
            out = b
    return out


def reach_days(bf, ticker: str, tf: str, newer: int) -> int:
    """The longest stretch (days) ending at `newer` one read may span: MAX_WINDOW_DAYS for a thin series, fewer for one
    whose stored rows of the DENSITY_DAYS from `newer` on show a density at which that many days could answer more than
    READ_ROWS rows (DENSITY_MARGIN times the density seen, the vendor holding bars the store lacks). At least 8."""
    hi = int(newer) + DENSITY_DAYS * 86400
    row = bf._sqlite._conn().execute("SELECT COUNT(*) FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<=?",
                                     (str(ticker).upper(), str(tf), int(newer), hi)).fetchone()
    per_day = (int(row[0]) if row and row[0] is not None else 0) / float(DENSITY_DAYS)
    if per_day * DENSITY_MARGIN * MAX_WINDOW_DAYS <= READ_ROWS:
        return MAX_WINDOW_DAYS
    return max(8, min(MAX_WINDOW_DAYS, int(READ_ROWS / (per_day * DENSITY_MARGIN))))


def _daily_last_ymd(bf, ticker: str) -> Optional[int]:
    t = bf._sqlite.get_last_ts(str(ticker).upper(), "D")
    return int(t) if t is not None else None


def _held_keys(bf, ticker: str, tf: str, lo: int, hi: int) -> set:
    """The keys the store holds of (ticker, tf) in [lo, hi], AS STORED."""
    return {int(r[0]) for r in bf._sqlite._conn().execute(
        "SELECT ts FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<=?", (str(ticker).upper(), str(tf), int(lo), int(hi)))}


def _write(bf, fn) -> None:
    """`fn(c)` in one transaction of the store's own connection, under its write lock (the log's tables made first)."""
    bs = bf._sqlite
    with bs._WRITE_LOCK:
        c = bs._conn()
        if c.in_transaction:
            c.commit()
            bs._committed(c)
        try:
            for ddl in _DDL:
                c.execute(ddl)
            fn(c)
            c.commit()
            bs._committed(c)
        except BaseException:
            c.rollback()
            bs._rolled_back(c)
            raise


def _known_refused(bf, ticker: str, tf: str, older: int, newer: int) -> Optional[str]:
    """Why this very stretch was refused after a read inside REFUSED_TTL_S ("hole" / "unanchored"), or None."""
    import sqlite3
    try:
        row = bf._sqlite._conn().execute(
            "SELECT why, at FROM hole_fill_refused WHERE ticker=? AND tf=? AND older=? AND newer=?",
            (str(ticker).upper(), str(tf), int(older), int(newer))).fetchone()
    except sqlite3.OperationalError:       # no table yet: nothing was refused
        return None
    return str(row[0]) if row and float(row[1]) > time.time() - REFUSED_TTL_S else None


def _out_rows(bf, where: str = "", args: tuple = ()) -> list:
    """(ticker, run) of the tickers that stay out; empty before the table exists. Any other fault RAISES (the series is
    then counted failed): on a list that cannot be read nothing is filled."""
    import sqlite3
    try:
        return bf._sqlite._conn().execute(f"SELECT ticker, run FROM hole_fill_out {where} ORDER BY ticker", args).fetchall()
    except sqlite3.OperationalError as e:
        if "no such table" not in str(e):
            raise
        return []


def stays_out() -> dict:
    """{ticker: the run it was undone from (`undo`, "ALL" for every run)}: the tickers no job fills again."""
    from api.services import bars_fetch as bf
    return {str(t): str(run) for t, run in _out_rows(bf)}


def put_back(syms: Sequence[str]) -> dict:
    """Take `syms` off that list (the next run may fill them again); the list as it is then. LEADER only."""
    from api.services import bars_api_roles as _roles, bars_fetch as bf
    _roles.leader_only("hole fill list")
    _write(bf, lambda cx: cx.executemany("DELETE FROM hole_fill_out WHERE ticker=?", [(str(s).upper(),) for s in syms]))
    return stays_out()


def split_unsettled(ticker: str, older: int) -> Optional[str]:
    """`split_pending`: the split check has not finished this symbol's split, or was told to leave it
    (`bars_regrain._split_pending`: the list the vendor check, the regrain and the half-tick repair skip; one that
    cannot be read refuses EVERY symbol). `split_near`: a split is declared for a day on or after the day of `older`,
    less the merge's pad (`data_sync._merge_split_near`: the saved lists, never a fetch). Else None. Local reads only."""
    from api.services import bars_regrain, data_sync, split_auto
    now = time.monotonic()
    with _lock:
        at, pending = _pending_splits
    if pending is None or now - at > PENDING_TTL_S:
        pending = bars_regrain._split_pending()
        with _lock:
            _pending_splits[:] = [now, pending]
    if pending is None or split_auto._norm(str(ticker)) in pending:
        return "split_pending"
    if data_sync._merge_split_near(str(ticker).upper(), int(older)):
        return "split_near"
    return None


def refusal(bf, ticker: str, tf: str, older: int, newer: int, floor=False) -> Optional[str]:
    """Why the stretch (older, newer) is never read (LOCAL_REFUSALS, module doc), or None: one vendor read may fill and
    prove it. Local reads only: no vendor call, no write. The sweep's dry count asks exactly this. `floor`: the
    series' floor when the caller has read it (`floor_ts`; None: it has none)."""
    older, newer = int(older), int(newer)
    if _out_rows(bf, "WHERE ticker=?", (str(ticker).upper(),)):
        return "undone"
    if newer - older > MAX_WINDOW_DAYS * 86400:
        return "wide"
    if newer - older > reach_days(bf, ticker, tf, newer) * 86400:
        return "dense"
    floor = floor_ts(ticker) if floor is False else floor
    if floor is None:
        return "no_floor"
    if int(floor) > older:
        return "before_floor"
    last = _daily_last_ymd(bf, ticker)
    if last is None or last < int(_et_date(newer).strftime("%Y%m%d")):
        return "stale_daily"
    why = split_unsettled(ticker, older)
    if why:
        return why
    why = _known_refused(bf, ticker, tf, older, newer)
    if why:
        return "known_unanchored" if why == "unanchored" else "known_hole"
    return None


def hole_start(ticker: str, older: int, newer: int, held) -> Optional[int]:
    """The key the proof of [older, newer] must start at because of a HOLE (module doc), given the keys the store holds
    there: None (no hole: the proof stands as asked), else the first stored row after the newest hole."""
    from api.services import bars_fetch as bf
    a, b = _et_date(older), _et_date(newer)
    cut = traded_gap_end(bf, int(older), int(newer), held, daily_traded(bf, ticker, a, b))
    thin = thin_day_shares()
    if cut is not None and thin > 0 and thin_holes():
        cut = traded_gap_end(bf, int(older), int(newer), held, daily_traded(bf, ticker, a, b, min_shares=thin))
    return None if cut is None else int(cut)


def anchors(bf, ticker: str, tf: str, older: int, newer: int, answer: dict) -> tuple:
    """DOES THE VENDOR'S ANSWER AGREE WITH THE ROWS THE STORE HOLDS OF THE STRETCH (module doc; review of #6725, R1)?
    `answer`: {key: bar} of everything the read brought. ("", None): it holds the store's row at `older` and at
    `newer`, and every stored row of [older, newer] it also holds has the store's open and close within
    `spike_share.BASIS_TOL` of the bar as the store would write it. ("unanchored", None): it lacks the row at one end
    (or the store does: the row went since the cut was seen). ("basis", ratio): a row both hold differs beyond the
    tolerance; `ratio` the vendor's close over the store's at the first such row (a 1-for-10 reverse split: 10.0)."""
    from api.services import spike_share
    older, newer = int(older), int(newer)
    held = {int(r[0]): (r[1], r[2]) for r in bf._sqlite._conn().execute(
        "SELECT ts, o, c FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<=?",
        (str(ticker).upper(), str(tf), older, newer))}
    if older not in held or newer not in held or older not in answer or newer not in answer:
        return "unanchored", None
    for k in sorted(held):
        b = answer.get(k)
        if b is None:
            continue                       # a held row the vendor's aggregates lack (an odd-lot bar): it stays, unjudged
        o, _h, _l, c, _v = bf._sqlite.stored_image(b)
        if not (spike_share._near(held[k][0], o) and spike_share._near(held[k][1], c)):
            try:
                ratio = round(float(c) / float(held[k][1]), 4)
            except (TypeError, ValueError, ZeroDivisionError):
                ratio = None
            return "basis", ratio
    return "", None


# ---- the job ------------------------------------------------------------------------------------------------------

def run_job(ticker: str, tf: str, older: int, newer: int, n: int = 0, sleep=time.sleep, run: str = READ_RUN) -> dict:
    """LEADER: fill (or prove) the stretch (older, newer), then the read's next older cuts, up to MAX_ROUNDS vendor
    reads. {"rounds": vendor reads, "vendor_rows", "new_rows", "proved": stretches proved, "why": how the last stretch
    ended ("" proved; a LOCAL_REFUSALS word: never read; "unanchored" / "basis": read, and the answer did not agree
    with the rows held, nothing written; "dry", "incomplete", "unheld", "hole", "off"), "mode"}."""
    from api.services import bars_api_roles as _roles
    _roles.leader_only("hole fill")       # a follower never reads the vendor nor writes the store
    from api.services import bars_fetch as bf
    ticker, tf = str(ticker).upper(), str(tf)
    out = {"rounds": 0, "vendor_rows": 0, "new_rows": 0, "proved": 0, "why": "", "mode": mode()}
    seen = set()
    gap = (int(older), int(newer))
    while gap is not None and out["rounds"] < MAX_ROUNDS and gap not in seen:
        seen.add(gap)
        if mode() == "off":
            out["why"] = "off"
            break
        if _proven(bf, ticker, tf, *gap):          # never re-read a stretch proven since the cut was seen
            STATS["already_proven"] += 1
            break
        why = refusal(bf, ticker, tf, *gap)
        if why:
            STATS[why] += 1
            out["why"] = why
            break
        wait = _take_budget()
        while wait > 0:
            sleep(min(wait, 5.0))
            wait = _take_budget()
        out["rounds"] += 1
        got = _fill(bf, ticker, tf, gap[0], gap[1], run)
        out["vendor_rows"] += got["vendor"]
        out["new_rows"] += got["new"]
        out["proved"] += int(got["proved"])
        out["why"] = got["why"]
        if out["mode"] != "on" or not got["proved"]:
            break
        gap = _next_cut(bf, ticker, tf, n) if n else None
    return out


def _fill(bf, ticker: str, tf: str, older: int, newer: int, run: str) -> dict:
    """One vendor read for the ET days the stretch (older, newer) spans; then, only when the answer agrees with the
    rows held (`anchors`), in mode 1 the add-only write and the proof (module doc). {"vendor": the answer's rows inside
    the stretch, "new": rows added (dry: it would add), "proved", "why"}. Raises when the read or a write fails (nothing
    is proved; the job is counted failed)."""
    older, newer = int(older), int(newer)
    frm, to = _et_day(older), _et_day(newer)
    facts: dict = {}
    t0 = time.time()
    answer = bf._fetch_intraday_range(ticker, tf, frm, to, raise_errors=True, facts=facts)
    complete = bool(answer) and facts.get("complete") is True
    at = {int(b["t"]): b for b in answer if isinstance(b.get("t"), (int, float))}
    inside = {k: b for k, b in at.items() if older < k < newer}
    held = _held_keys(bf, ticker, tf, older, newer)
    bad, ratio = anchors(bf, ticker, tf, older, newer, at)
    fresh = [] if bad else [inside[k] for k in sorted(inside) if k not in held]
    out = {"vendor": len(inside), "new": len(fresh), "proved": False, "why": bad}
    days = (newer - older) / 86400
    said = f"{bad} x{ratio}" if bad == "basis" and ratio is not None else bad
    if mode() != "on":
        STATS["dry"] += 1
        would = not bad and complete and hole_start(ticker, older, newer, held | set(inside)) is None
        out["why"] = "dry"
        _log.warning("[hole-fill] dry %s tf=%s stretch %s..%s (%.1f d): vendor rows=%d new=%d would_prove=%s%s",
                     ticker, tf, frm, to, days, len(inside), len(fresh), would, f" ({said})" if bad else "")
        return out
    if bad:                                # NOTHING is written, nothing proved: the answer and the store disagree
        STATS[bad] += 1
        if bad == "unanchored" and (complete or facts.get("clean_empty") is True):
            _note_refused(bf, ticker, tf, older, newer, bad)    # the vendor's whole answer: not asked again for a while
        STATS["unproved"] += 1
        _log.warning("[hole-fill] %s tf=%s stretch %s..%s (%.1f d) run=%s: vendor rows=%d new=0 proved=False (%s)",
                     ticker, tf, frm, to, days, run, len(inside), said)
        return out
    if _out_rows(bf, "WHERE ticker=?", (ticker,)):      # undone by name while the vendor answered: nothing of it is
        STATS["undone"] += 1                            # written back behind the undo
        out.update(new=0, why="undone")
        return out
    if fresh:
        keys = [int(b["t"]) for b in fresh]
        _log_rows(bf, run, ticker, tf, fresh)                   # LOGGED BEFORE THE WRITE: a kill mid-write leaves no
        with bf._provider_write(t0):                            # row the undo does not know (R2)
            bf._put_bars_bounded(ticker, tf, fresh, date_tf=False, on_conflict="ignore")
        out["new"] = _log_settle(bf, run, ticker, tf, keys)
        STATS["filled_rows"] += out["new"]
        bf.cache.delete_prefix(f"bars_{ticker}_{tf}_")      # a payload cached while it was cut
    held = _held_keys(bf, ticker, tf, older, newer)
    if not complete:
        out["why"] = "incomplete"
    elif not set(inside) <= held:
        out["why"] = "unheld"              # a bar of the answer the store did not take: it does not hold all there is
    else:
        lo = hole_start(ticker, older, newer, held)
        if lo is not None:
            out["why"] = "hole"
            _note_refused(bf, ticker, tf, older, newer, "hole")
        lo = older if lo is None else lo
        if lo < newer:
            _log_span(bf, run, ticker, tf, lo, newer)       # logged BEFORE it is noted: an undo never misses one
            bf.note_provider_span(ticker, tf, lo, newer)
            bf.cache.delete_prefix(f"bars_{ticker}_{tf}_")
            out["proved"] = out["why"] == ""
    STATS["proved" if out["proved"] else "unproved"] += 1
    _log.warning("[hole-fill] %s tf=%s stretch %s..%s (%.1f d) run=%s: vendor rows=%d new=%d proved=%s%s",
                 ticker, tf, frm, to, days, run, len(inside), out["new"], out["proved"],
                 f" ({out['why']})" if out["why"] else "")
    return out


# ---- the log every write goes into, and taking a run back -----------------------------------------------------------

#: Log rows a transaction (the store's write lock is given away between two: `bars_sqlite.between_write_slices`).
LOG_SLICE = 500


def _log_rows(bf, run: str, ticker: str, tf: str, bars: Sequence[dict]) -> int:
    """BEFORE THE WRITE: log each bar about to be added under `run`, as the store will write it
    (`bars_sqlite.stored_image`: an undo deletes a row only while it is exactly as logged). In slices, the lock given
    away between two. How many."""
    bs, now = bf._sqlite, time.time()
    rows = [(str(run), ticker, tf, int(b["t"]), *bs.stored_image(b), now) for b in bars]
    for i in range(0, len(rows), LOG_SLICE):
        if i:
            bs.between_write_slices()
        _write(bf, lambda cx, part=rows[i:i + LOG_SLICE]: cx.executemany(
            "INSERT OR REPLACE INTO hole_fill_rows VALUES (?,?,?,?,?,?,?,?,?,?,NULL)", part))
    return len(rows)


def _log_settle(bf, run: str, ticker: str, tf: str, keys: Sequence[int]) -> int:
    """AFTER THE WRITE: the log of `keys` made what the store holds. A key the store did not take loses its log row; a
    row stored with other values than logged gets the stored ones (the undo's compare is exact). How many are stored."""
    bs, n = bf._sqlite, 0
    keys = [int(k) for k in keys]
    for i in range(0, len(keys), LOG_SLICE):
        if i:
            bs.between_write_slices()
        part = keys[i:i + LOG_SLICE]
        got = {int(r[0]): tuple(r[1:6]) for r in bs._conn().execute(
            f"SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts IN ({','.join('?' * len(part))})",
            [ticker, tf, *part])}

        def settle(cx, part=part, got=got):
            cx.executemany("UPDATE hole_fill_rows SET o=?, h=?, l=?, c=?, v=? WHERE run=? AND ticker=? AND tf=? AND ts=? "
                           "AND undone IS NULL", [(*got[k], str(run), ticker, tf, k) for k in part if k in got])
            cx.executemany("DELETE FROM hole_fill_rows WHERE run=? AND ticker=? AND tf=? AND ts=?",
                           [(str(run), ticker, tf, k) for k in part if k not in got])
        _write(bf, settle)
        n += len(got)
    return n


def _log_span(bf, run: str, ticker: str, tf: str, lo: int, hi: int) -> None:
    """Log the span about to be noted, with the stored spans of the series as they stand before it."""
    from api.services import proven_span_store as pss
    before = [[int(a), int(b)] for a, b in pss.spans(ticker, tf)]
    _write(bf, lambda cx: cx.execute(
        "INSERT OR REPLACE INTO hole_fill_spans VALUES (?,?,?,?,?,?,?,NULL)",
        (str(run), ticker, tf, int(lo), int(hi), json.dumps(before, separators=(",", ":")), time.time())))


def _note_refused(bf, ticker: str, tf: str, older: int, newer: int, why: str) -> None:
    try:
        _write(bf, lambda cx: cx.execute("INSERT OR REPLACE INTO hole_fill_refused VALUES (?,?,?,?,?,?)",
                                         (ticker, tf, int(older), int(newer), str(why), time.time())))
    except Exception:                      # noqa: BLE001 - a hole not remembered is read once more, never proved
        pass


def runs() -> list:
    """[{run, rows, rows_undone, spans, spans_undone, tickers, first, last}] of every run logged, oldest first."""
    import sqlite3
    from api.services import bars_fetch as bf
    c, out = bf._sqlite._conn(), {}
    try:
        for run, n, un, a, b in c.execute(
                "SELECT run, COUNT(*), COUNT(undone), MIN(at), MAX(at) FROM hole_fill_rows GROUP BY run").fetchall():
            out[run] = {"run": run, "rows": n, "rows_undone": un, "spans": 0, "spans_undone": 0, "first": a, "last": b}
        for run, n, un, a, b in c.execute(
                "SELECT run, COUNT(*), COUNT(undone), MIN(at), MAX(at) FROM hole_fill_spans GROUP BY run").fetchall():
            e = out.setdefault(run, {"run": run, "rows": 0, "rows_undone": 0, "first": a, "last": b})
            e.update(spans=n, spans_undone=un, first=min(e["first"], a), last=max(e["last"], b))
        for run, n in c.execute("SELECT run, COUNT(*) FROM (SELECT run, ticker FROM hole_fill_rows UNION "
                                "SELECT run, ticker FROM hole_fill_spans) GROUP BY run").fetchall():
            out[run]["tickers"] = n
    except sqlite3.OperationalError:       # no table yet: nothing was ever written
        return []
    return sorted(out.values(), key=lambda e: e["first"])


def undo(run: Optional[str], syms: Sequence[str] = ()) -> dict:
    """Take back what `run` (None: every run) wrote for `syms` (none: every ticker), a series at a time (a stage's log
    holds millions of rows: only one series' are ever in memory). Tickers NAMED here are written down first, and no
    later run fills them (`stays_out`, module doc). Then the run's SPANS, the newest first (each taken out of the stored
    proofs: `proven_span_store.forget`; this process's memory copy dropped), then each added ROW, only while it is still
    as written, or as the packs' sub-floor adoption left it since (`_adopted`; `bars_sqlite.delete_rows_if_unchanged`),
    then the spans that stood before ours and still stand are recorded again (their row count the store's without our
    rows); the series' served caches are dropped. {spans, rows, kept (rows written since: left), not_forgotten (spans
    the store would not rewrite: still standing), tickers, stays_out (every ticker on that list)}. LEADER only."""
    import sqlite3
    from api.services import bars_api_roles as _roles
    _roles.leader_only("hole fill undo")
    from api.services import bars_fetch as bf, proven_span_store as pss
    bs = bf._sqlite
    want = sorted({s.upper() for s in syms})
    if want:                               # FIRST: a sweep running meanwhile does not fill it again behind the undo
        _write(bf, lambda cx: cx.executemany("INSERT OR REPLACE INTO hole_fill_out VALUES (?,?,?)",
                                             [(s, "ALL" if run is None else str(run), time.time()) for s in want]))
    out = {"spans": 0, "rows": 0, "kept": 0, "not_forgotten": 0, "tickers": [], "stays_out": sorted(stays_out())}
    c = bs._conn()
    series: dict = {}                      # (ticker, tf) -> the runs with something of it still to take back
    try:
        for table in ("hole_fill_spans", "hole_fill_rows"):
            for r in [str(run)] if run is not None else [x[0] for x in c.execute(f"SELECT DISTINCT run FROM {table}")]:
                for part in [want[i:i + 500] for i in range(0, len(want), 500)] or [[]]:
                    who = f" AND ticker IN ({','.join('?' * len(part))})" if part else ""
                    for key in c.execute(f"SELECT DISTINCT ticker, tf FROM {table} WHERE run=? AND undone IS NULL{who}",
                                         (r, *part)).fetchall():
                        series.setdefault(tuple(key), set()).add(r)
    except sqlite3.OperationalError as e:
        if "no such table" not in str(e):
            raise
        return out                         # no table: nothing to take back
    for sym, tf in sorted(series):
        spans, rows = [], {}
        for r in sorted(series[sym, tf]):
            spans += c.execute("SELECT at, run, lo, hi, before FROM hole_fill_spans WHERE run=? AND ticker=? AND tf=? "
                               "AND undone IS NULL", (r, sym, tf)).fetchall()
            rows[r] = {int(x[0]): tuple(x) for x in c.execute(
                "SELECT ts, o, h, l, c, v FROM hole_fill_rows WHERE run=? AND ticker=? AND tf=? AND undone IS NULL",
                (r, sym, tf))}
        back = set()
        for _at, r, lo, hi, before in sorted(spans, key=lambda x: -x[0]):    # newest first: each `before` is the state
            lo, hi = int(lo), int(hi)                                        # it was laid over
            try:
                keep = [(int(a), int(b)) for a, b in json.loads(before or "[]")]
            except (TypeError, ValueError):
                keep = []
            got = pss.forget(sym, tf, lo, hi, keep)
            bf._proven_cache.invalidate(bf._proven_key(sym, tf))
            if got is None and pss.enabled():
                out["not_forgotten"] += 1          # the store would not rewrite: the span stands, its log row stays
                continue
            # what was put back so far and lies in here is gone again unless this one was laid over it too: a proof a later
            # run was laid over must not be written down once more below, its rows are taken back with it
            back = {s for s in back if s[1] < lo or s[0] > hi} | set(got or ())
            _write(bf, lambda cx, k=(r, sym, tf, lo, hi): cx.execute(
                "UPDATE hole_fill_spans SET undone=? WHERE run=? AND ticker=? AND tf=? AND lo=? AND hi=?",
                (time.time(), *k)))
            out["spans"] += 1
        for r, snap in sorted(rows.items()):
            def log(cx, gone, key=(r, sym, tf)):
                now = time.time()
                cx.executemany("UPDATE hole_fill_rows SET undone=? WHERE run=? AND ticker=? AND tf=? AND ts=?",
                               [(now, *key, int(k)) for k in gone])
                bs._stamp_txn(cx, [(key[1], key[2])])
            gone = bs.delete_rows_if_unchanged(sym, tf, {**snap, **_adopted(c, sym, tf, snap)}, before_commit=log)
            if gone:
                bs._track(((sym, tf),))
            out["rows"] += len(gone)
            out["kept"] += len(snap) - len(gone)
        for a, b in sorted(back):                  # what stood before, counted again now that our rows are gone
            pss.record(sym, tf, a, b)
        bf._proven_cache.invalidate(bf._proven_key(sym, tf))
        bf.cache.delete_prefix(f"bars_{sym}_{tf}_")
        try:
            from api.services import intraday_split_heal as ish
            ish._invalidate_served_caches(sym, [tf])
        except Exception:                  # noqa: BLE001 - other processes' copies live seconds
            pass
    out["tickers"] = sorted({s for s, _tf in series})
    _log.warning("[hole-fill] undo %s %s: %d spans taken back (%d not), %d rows removed, %d kept (written since), "
                 "%d tickers; %d tickers stay out", "ALL" if run is None else run, want or "every ticker",
                 out["spans"], out["not_forgotten"], out["rows"], out["kept"], len(out["tickers"]), len(out["stays_out"]))
    return out


def _adopted(c, sym: str, tf: str, snap: dict) -> dict:
    """{ts: the row as the store holds it} for those of `snap` ({ts: (ts, o, h, l, c, v)}, as this module wrote them)
    that only the packs' SUB-FLOOR ADOPTION touched since (`pack_reconcile._adopt_write`; its own log `pack_adopt_undo`
    holds each row before and after). It runs from ~04:36Z every night and gives a bar the device pack's volume, the
    prices the same: an undo asked for any later left those bars standing in a gap whose proof was gone. Followed from
    the row as we wrote it, a step whose write was killed included; a row anybody else wrote since is not in here."""
    import sqlite3
    was: dict = {}
    try:
        for ts, *px in c.execute("SELECT ts, o, h, l, c, v, po, ph, pl, pc, pv FROM pack_adopt_undo "
                                 "WHERE sym=? AND tf=? ORDER BY id", (sym, tf)):
            if ts in snap and tuple(px[:5]) in was.setdefault(ts, [tuple(snap[ts][1:6])]):
                was[ts].append(tuple(px[5:]))
    except sqlite3.OperationalError as e:
        if "no such table" not in str(e):
            raise
    out, keys = {}, sorted(was)
    for i in range(0, len(keys), 500):
        part = keys[i:i + 500]
        for x in c.execute(f"SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts IN "
                           f"({','.join('?' * len(part))})", (sym, tf, *part)):
            if tuple(x[1:6]) in was[x[0]]:
                out[x[0]] = tuple(x)
    return out


# ---- an undo by name, asked for by a setting (module doc, BY NAME WITHOUT A COMMAND) ---------------------------------

UNDO_ENV, _UNDO_FILE = "BARS_HOLE_FILL_UNDO", "bars_hole_fill_undo.json"


def undo_asked() -> str:
    """BARS_HOLE_FILL_UNDO as it is set, "" for nothing (unset, empty, 0, off, none)."""
    v = os.environ.get(UNDO_ENV, "").strip()
    return "" if v.lower() in ("0", "off", "none") else v


def undo_plan(text: str) -> tuple:
    """`<run>:TICKER,TICKER[;<run>:...]` as ({run: [TICKER, ...]}, {part: why nothing is undone for it}). ALL is never
    everything here: neither as a run nor as a ticker."""
    plan: dict = {}
    no: dict = {}
    for part in (x.strip() for x in text.split(";")):
        run, colon, names = (x.strip() for x in part.partition(":"))
        syms = [s for s in dict.fromkeys(x.strip().upper() for x in names.split(",")) if s]
        if not part:
            continue
        if not colon or not run:
            no[part] = "no run is named"
        elif run.upper() == "ALL":
            no[part] = "ALL is not a run"
        elif not syms:
            no[part] = "no ticker is named"
        else:
            if "ALL" in syms:
                no[f"{run}:ALL"] = "ALL is not a ticker here"
            syms = [s for s in syms if s != "ALL"]
            if syms:
                plan[run] = list(dict.fromkeys(plan.get(run, []) + syms))
    return plan, no


def _written(run: str, syms: Sequence[str]) -> Optional[set]:
    """Those of `syms` that `run` ever wrote a row or a proof for; None: the log knows no such run. A log that cannot be
    read RAISES (nothing is undone on a guess)."""
    import sqlite3
    from api.services import bars_fetch as bf
    c, known, out = bf._sqlite._conn(), False, set()
    for table in ("hole_fill_rows", "hole_fill_spans"):
        try:
            known = known or c.execute(f"SELECT 1 FROM {table} WHERE run=? LIMIT 1", (run,)).fetchone() is not None
            out.update(s for s in syms if c.execute(f"SELECT 1 FROM {table} WHERE run=? AND ticker=? LIMIT 1",
                                                    (run, s)).fetchone() is not None)
        except sqlite3.OperationalError as e:
            if "no such table" not in str(e):
                raise
    return out if known else None


def undo_named() -> Optional[dict]:
    """What BARS_HOLE_FILL_UNDO asks for (module doc); None: nothing. {undone: {run: {tickers, spans, rows, kept,
    not_forgotten}}, before: {run: the tickers an earlier start took back: nothing is done for them again}, not_undone:
    {part: why}, stays_out}, and the same in ONE log line. Tickers of a run with a proof the store would not take back
    (`not_forgotten`) are not noted as done: the next start tries them again. Raises when the log or the store fails."""
    text = undo_asked()
    if not text:
        return None
    from api.services import bars_api_roles as _roles
    _roles.leader_only("hole fill undo")
    path = os.path.join(os.environ.get("DATA_DIR", "/data"), _UNDO_FILE)
    try:
        with open(path, encoding="ascii") as f:
            done = {r: dict(t) for r, t in json.load(f).items()}
    except Exception:                      # noqa: BLE001 - no record: a second undo of a ticker finds nothing left
        done = {}
    plan, no = undo_plan(text)
    out: dict = {"undone": {}, "before": {}, "not_undone": no}
    for run, syms in plan.items():
        wrote = _written(run, syms)
        if wrote is None:
            no[f"{run}:{','.join(syms)}"] = "no such run"
            continue
        no.update({f"{run}:{s}": "the run never wrote it" for s in syms if s not in wrote})
        before = [s for s in syms if s in wrote and s in done.get(run, {})]
        now = [s for s in syms if s in wrote and s not in before]
        if before:
            out["before"][run] = before
        if not now:                        # (an empty list would be the WHOLE run)
            continue
        got = undo(run, now)
        out["undone"][run] = {"tickers": now, **{k: got[k] for k in ("spans", "rows", "kept", "not_forgotten")}}
        if got["not_forgotten"]:
            continue
        done.setdefault(run, {}).update(dict.fromkeys(now, int(time.time())))
        try:
            with open(path + ".tmp", "w", encoding="ascii") as f:
                json.dump(done, f, sort_keys=True)
            os.replace(path + ".tmp", path)
        except Exception as e:             # noqa: BLE001 - the next start does it again, and finds nothing left
            _log.warning("[hole-fill] the undo by name was not written down (%s): the next start looks again",
                         type(e).__name__)
    out["stays_out"] = sorted(stays_out())
    _log.warning("[hole-fill] undo by name%s: %s", "" if out["undone"] else ", nothing done",
                 json.dumps(out, sort_keys=True))
    return out


def _cli(argv: Sequence[str]) -> int:
    cmd, rest = (argv[0], list(argv[1:])) if argv else ("", [])
    if cmd == "runs":
        print(json.dumps(runs(), indent=1))
    elif cmd == "undo" and rest:
        print(json.dumps(undo(None if rest[0] == "ALL" else rest[0], rest[1:]), indent=1))
    elif cmd == "out":
        print(json.dumps(stays_out(), indent=1))
    elif cmd == "back" and rest:
        print(json.dumps(put_back(rest), indent=1))
    else:
        print("runs | undo <run | ALL> [TICKER ...] | out | back TICKER ...")
        return 2
    return 0


def _reset_for_tests() -> None:
    with _lock:
        _queue.clear()
        _pending.clear()
        _cooldown.clear()
        _spent.clear()
        _asked.clear()
        _pending_splits[:] = [0.0, None]
    STATS.clear()


if __name__ == "__main__":
    import sys
    raise SystemExit(_cli(sys.argv[1:]))
