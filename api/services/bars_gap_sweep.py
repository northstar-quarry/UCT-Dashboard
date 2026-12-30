"""THE GAP SWEEP (2026-12-28): the series a chart read would be CUT for are found, and their gaps filled or proved,
ahead of time, before a member presses them. Switch: BARS_GAP_SWEEP = 0 (the default: nothing runs, no thread is
started) | dry | 1 | undo.

WHY. An intraday newest-N read is cut at the newest gap of over 7 days that nothing proves (`bars_fetch.read_newest`
-> `_contiguous_tail`). The hole fill (`bars_hole_fill`, BARS_HOLE_FILL) fills or proves such a gap, but only AFTER a
read was cut at it: the member's first press of a thin name is the cut one, and so is the worker's read when the device
packs take the server's rows (`ffseed_served`): a cut answer is a short device copy. Measured 2026-12-28 (130 symbols of
the ext list, the chart's own first read, market closed): 21 of 130 series answered cut at 60m, 23 at 15m, 41 at 1m, and
12 of the baseline's 19 switches that waited on a short copy were such answers. The worker proves its own store's gaps
ahead of time (ffseed_intraday SPANS); bars-api proved nothing ahead of time.

WHAT. On bars-api's LEADER alone (never a follower, the worker, web or a seed build), outside a trading day's 04:00 to
20:15 ET, on a thread of its own: ONE PASS over the intraday series this store holds (`series_meta`), a timeframe at a
time (TFS), the tickers in name order. Only plain ticker spellings (never an index or a crypto key); only a series
with a row in the last STALE_DAYS (an older one is refetched whole by its next read); by default only the symbols
outside the device packs' main list (BARS_GAP_SWEEP_SCOPE=ext; `all` sweeps the main list too; both are counted).
  * THE READ: the newest WINDOW timestamps of the series, the off-session rows a chart read drops left out as it drops
    them. An index read: no row is loaded, nothing is served, no read's own fill is queued.
  * THE JUDGE is the read's own (`bars_fetch._contiguous_tail`, the same proven spans, the same 7 days): a series is
    cut here exactly when a chart read of WINDOW rows would be.
  * THE STRETCH (`plan`): from the gap the read is cut at, back over the older unproven gaps of the window while ONE
    vendor read may span them all (`bars_hole_fill.refusal`: not `wide`, not `dense`, the series' company floor, a
    daily that reaches it, no split pending or declared near it, not a stretch already refused after a read; at most
    STRETCH_ROWS stored rows between its ends). A thin series' many
    quiet stretches are one read, not one each.
  * `dry`: counted, per timeframe: series, cut, gaps, the vendor reads mode 1 would make (`reads`), the cut series it
    could not help and why (`refused`, and how many of those leave a chart under SHORT_ROWS rows: `refused_short`;
    a gap of over 400 days is told apart by what the daily says of it: `wide_kind`), examples. One line `[gap-sweep] dry {...}` when the pass or its turn ends, with `nights` (the reads over a day's
    share) and `hours` (at the hole fill's reads a minute); the record in <DATA_DIR>/bars_gap_sweep.json.
    NO vendor read, NO write, nothing queued.
  * `1`: each stretch is handed to the hole fill's JOB (`bars_hole_fill.run_job`), run here, one series at a time, up
    to SERIES_READS reads a series. Everything a job does is the hole fill's and stays so: its switch (BARS_HOLE_FILL:
    off stops the sweep; dry reads the vendor and logs; 1 writes and proves), its reads a minute (ONE budget with the
    reads' own jobs), nothing written unless the answer agrees with the rows held at both ends (`unanchored`, `basis`:
    counted in `unproved`), add-only rows inside the stretch, a proof only on a complete answer read back with no hole,
    and its undo log, written under this sweep's run token. The sweep adds nothing to a store itself.
    ⛔ NOT THROUGH THE QUEUE: bars-api restarts about 22 times a day and the hole fill's queue lives in memory; a
    sweep that queued 1,500 jobs and moved its mark past them would lose them at every restart. Run here, a series is
    behind the mark only once its job has ended, and the counts are the jobs' own.
  * ITS OWN SHARE: BARS_GAP_SWEEP_MAX_CALLS vendor reads (6000) and BARS_GAP_SWEEP_MAX_ROWS rows added (300000) an ET
    day; spent, the pass stops and goes on the next day. It rests REST times the processor time ITS OWN THREAD spent on
    each batch of series (this process serves members), and the hole fill's writes give way to a live push. (Not the
    whole process's time: that counted the pack comparison's and the vendor check's work as the sweep's, and the sample of
    2026-12-30 beside them rested 88% of its time: 7 vendor reads a minute, where the budget allows 20.)
  * STAGES (BARS_GAP_SWEEP_TFS, 2026-12-29): the timeframes a pass takes, in the order written, and the vendor reads
    mode 1 may make in each: `1:100,15:50,60:50` (no number: no limit; unset: all of TFS, no limit). A timeframe at its
    limit is left and the next begins, so a first run of a few hundred reads shows EVERY timeframe, not only the first;
    at the last one's the pass is `done`, and does not go on by itself when the ET day turns: the next stage is a new
    token. A series begun is finished (at most SERIES_READS - 1 reads over the limit), and a read that failed counts.
    The line names the timeframes left at their limit (`full`). A list that cannot be read runs nothing (said once).
  * ONCE A TOKEN (BARS_GAP_SWEEP_RUN, any text; a new one sweeps again), mode and list: where a pass stopped (a restart, the
    session's 04:00, the day's share) is recorded, and it goes on from there. A series whose job FAILS (a vendor
    fault) is counted (`failed`; its read against the day's share) and passed. BREAKER JOBS failing in a row stop the
    turn, and the next goes on from before the first of them, the counts put back to there. ⛔ Only a job that RAN AND
    ENDED breaks the row (review of #6725, R3): four series in five are not cut and make no vendor read, so a count
    that any series reset never reached BREAKER in a real vendor fault, and every provable series of those minutes was
    passed as `failed` under a line that ended `done`. TURN_FAILS failed jobs in one turn, apart, stop the turn too
    (the vendor answering some reads and failing others); the line says which. A series that fails with no job (a
    local fault) is counted apart, BREAKER in a row of series, as before.
  * `undo`: the leader takes back everything logged under BARS_GAP_SWEEP_RUN (`bars_hole_fill.undo`: the spans, then
    the rows still as written), once a token, at any hour, in this process (so its memory copies of the proofs go too).
    A ticker taken back BY NAME (BARS_HOLE_FILL_UNDO at the start, before anything is swept, or `python -m
    api.services.bars_hole_fill undo <run> TICKER ...`) stays out of every later token (`refused`: `undone`) until
    `... back TICKER`; the line names them all (`stays_out`).

COST. One index read a series (about 13,000 tickers x 5 timeframes): seconds of processor time in all, spread by the
rests. `1` costs the vendor reads it counts: at most the day's share, at the hole fill's BARS_HOLE_FILL_PER_MIN (20).

Rails: tests/test_bars_gap_sweep.py.
"""
from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
from datetime import datetime
from typing import Callable, Dict, List, Optional, Tuple

log = logging.getLogger(__name__)

ENV = "BARS_GAP_SWEEP"
#: the switch's default and vocabulary, as the flag ledger's index reads them (feature_flag_index.mode_flags)
SWEEP_MODE_FLAGS = {"BARS_GAP_SWEEP": ("0", ("0", "dry", "1", "undo"))}
#: where the most series answered cut first (measured 2026-12-28: 1m 32%, 15m 18%, 60m 16%); 30m and 5m with them
TFS = ("1", "15", "60", "30", "5")
#: the newest rows judged: a regular-hours first read of 1,000 drawn rows is at most about this many stored ones
WINDOW = 2600
#: a chart's view needs this many rows: a cut series left with fewer is a member's short chart (`refused_short`)
SHORT_ROWS = 600
#: a series with no row in this many days is not swept: its next read refetches it whole (and proves what it reads)
STALE_DAYS = 35
#: the stored rows a stretch may hold between its two ends (the vendor's answer brings them again)
STRETCH_ROWS = 2000
#: vendor reads one series gets in a pass
SERIES_READS = 4
BATCH = 100                         # series judged before the sweep rests and looks at the clock
REST = 3.0                          # it rests this many times the processor time a batch took
LOOP_S = 300.0                      # how often the thread asks whether a pass is due
BREAKER = 5                         # JOBS failing in a row (a vendor fault) stop the turn; it goes on from before them
TURN_FAILS = 20                     # failed jobs in ONE turn, in a row or not: the turn stops
BUSY_FROM_MIN = 4 * 60              # a trading day's 04:00 ET ...
BUSY_UNTIL_MIN = 20 * 60 + 15       # ... to 20:15 ET: never then
EXAMPLES = 8
_FILE = "bars_gap_sweep.json"
#: a plain ticker spelling (`ffseed._STORED_KEY`): never an index (`I:SPX`), a crypto or a `$` / `/` key
_PLAIN = re.compile(r"[A-Z0-9][A-Z0-9.\-]{0,15}")
_started = threading.Event()
_said_list: dict = {}               # the unreadable BARS_GAP_SWEEP_TFS this process has named in its log


def _int_env(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, "") or default)
    except (TypeError, ValueError):
        return default


def mode() -> str:
    """"off" (the default) | "dry" | "on" | "undo". Only the exact values arm it: anything else is off."""
    v = os.environ.get(ENV, SWEEP_MODE_FLAGS[ENV][0]).strip().lower()
    return {"1": "on", "dry": "dry", "undo": "undo"}.get(v, "off")


def run_token() -> str:
    return os.environ.get("BARS_GAP_SWEEP_RUN", "").strip() or "1"


def scope() -> str:
    """"ext" (the default: the symbols outside the device packs' main list) | "all"."""
    return "all" if os.environ.get("BARS_GAP_SWEEP_SCOPE", "ext").strip().lower() == "all" else "ext"


def tf_plan() -> Optional[List[Tuple[str, Optional[int]]]]:
    """BARS_GAP_SWEEP_TFS (module doc, STAGES): [(timeframe, the vendor reads mode 1 may make in it, or None: no limit)]
    in the order written; unset: all of TFS. None: it cannot be read (a timeframe the sweep does not take, one named
    twice, a number under 1), and nothing runs."""
    raw = os.environ.get("BARS_GAP_SWEEP_TFS", "").strip()
    if not raw:
        return [(tf, None) for tf in TFS]
    out: List[Tuple[str, Optional[int]]] = []
    for part in raw.split(","):
        tf, colon, n = (x.strip() for x in part.partition(":"))
        if tf not in TFS or tf in [t for t, _n in out] or (colon and not (n.isdecimal() and int(n) >= 1)):
            return None
        out.append((tf, int(n) if colon else None))
    return out


def order_text(order: List[Tuple[str, Optional[int]]]) -> str:
    return ",".join(tf if n is None else f"{tf}:{n}" for tf, n in order)


def _is_pass(st: dict, m: str, order: List[Tuple[str, Optional[int]]]) -> bool:
    """Is `st` the record of this token's pass in mode `m` over this list? (A record without a list: all of TFS.)"""
    return (st.get("run") == run_token() and st.get("mode") == m
            and st.get("order", ",".join(TFS)) == order_text(order))


def max_calls() -> int:
    return max(0, _int_env("BARS_GAP_SWEEP_MAX_CALLS", 6000))


def max_rows() -> int:
    return max(0, _int_env("BARS_GAP_SWEEP_MAX_ROWS", 300000))


def _path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _FILE)


def load_state() -> dict:
    try:
        with open(_path(), encoding="ascii") as f:
            st = json.load(f)
        return st if isinstance(st, dict) else {}
    except Exception:  # noqa: BLE001 - no record: a new pass
        return {}


def save_state(st: dict) -> bool:
    try:
        tmp = _path() + ".tmp"
        with open(tmp, "w", encoding="ascii") as f:
            json.dump(st, f, sort_keys=True)
        os.replace(tmp, _path())
        return True
    except Exception:  # noqa: BLE001
        log.warning("[gap-sweep] the record could not be written in %s", _path())
        return False


def quiet(now: datetime) -> bool:
    """Outside a trading day's 04:00 to 20:15 ET (`now` in ET)."""
    from api.services import rth_calendar as cal
    m = now.hour * 60 + now.minute
    return not (cal.is_trading_day(now.date()) and BUSY_FROM_MIN <= m < BUSY_UNTIL_MIN)


def leader() -> bool:
    """Is this process bars-api's leader (the only one that may read the vendor and write the store)?"""
    if os.environ.get("BARS_API_ENABLED", "0") != "1":
        return False
    try:
        from api.services import bars_api_roles as roles
        return not roles.is_follower()
    except Exception:  # noqa: BLE001 - unknown: not the leader
        return False


def due(now: datetime) -> Optional[str]:
    """The mode of the work to do now ("dry" / "on" / "undo"), or None: off, not the leader, a trading day's busy hours
    (dry and 1; an undo runs at any hour), a list of timeframes that cannot be read, this token's work in this mode is
    done, or (1) today's share is spent or the token was undone (what it wrote again, no undo would take back)."""
    m = mode()
    if m == "off" or not leader():
        return None
    st = load_state()
    if m == "undo":
        return None if st.get("undone") == run_token() else m
    if not quiet(now) or (m == "on" and st.get("undone") == run_token()):
        return None
    order = tf_plan()
    if order is None:
        raw = os.environ.get("BARS_GAP_SWEEP_TFS", "")
        if _said_list.get("raw") != raw:
            _said_list["raw"] = raw
            log.warning("[gap-sweep] BARS_GAP_SWEEP_TFS=%r cannot be read (as in 1:100,15:50,60): nothing runs", raw)
        return None
    if _is_pass(st, m, order):
        if st.get("done"):
            return None
        if m == "on" and st.get("day") == now.strftime("%Y-%m-%d") and (
                int(st.get("calls_day") or 0) >= max_calls() or int(st.get("rows_day") or 0) >= max_rows()):
            return None                                      # today's share is spent: it goes on when the ET day turns
    return m


def main_symbols() -> frozenset:
    """The device packs' main list (api/data/cap_universe.json, the file `ffseed.universe` reads; read here because
    bars-api does not import the worker's builder module); unreadable: empty (every symbol is then counted and swept
    as ext)."""
    try:
        path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "cap_universe.json")
        with open(path, encoding="utf-8") as f:
            return frozenset(str(t).upper() for t in json.load(f) if t)
    except Exception:  # noqa: BLE001
        return frozenset()


def kept_ts(bf, conn, ticker: str, tf: str) -> List[int]:
    """The newest WINDOW timestamps of the series a chart read keeps, oldest first: the rows the serve path drops (an
    equity's rows outside its extended session: `read_newest`'s clamp) left out, so a gap is judged where the read
    judges it."""
    rows = conn.execute("SELECT ts FROM ohlcv WHERE ticker=? AND tf=? ORDER BY ts DESC LIMIT ?",
                        (str(ticker), str(tf), WINDOW)).fetchall()
    ts = [int(r[0]) for r in reversed(rows)]
    try:
        if not bf._clamp_exempt(str(ticker).upper()):
            ts = [t for t in ts if bf.in_extended_session(t)]
    except Exception:  # noqa: BLE001 - a clamp that cannot be read: the rows as stored (as `read_newest` falls back)
        pass
    return ts


def gaps_of(bf, ticker: str, tf: str, ts: List[int]) -> List[Tuple[int, int]]:
    """The unproven gaps of over the splice gap in `ts` (oldest first), NEWEST FIRST, as (older, newer); [] when a
    newest-`len(ts)` read of the series is not cut. The judge is `bars_fetch._contiguous_tail` itself: the first one is
    the gap it cuts at, so the sweep and the read cannot disagree."""
    if len(ts) < 2:
        return []
    t = str(ticker).upper()
    rows = [(int(x),) for x in ts]
    kept = bf._contiguous_tail(t, str(tf), rows)
    if len(kept) >= len(rows):
        return []
    cut = (rows[len(rows) - len(kept) - 1][0], kept[0][0])
    spans = bf.proven_spans(t, str(tf))
    out = [(a, b) for a, b in zip(ts, ts[1:])
           if b - a > bf._SPLICE_GAP_S and not any(lo <= a and b <= hi for lo, hi in spans)]
    out.reverse()
    return out if out and out[0] == cut else [cut]


def plan(bf, ticker: str, tf: str, ts: List[int], gaps: List[Tuple[int, int]], floor,
         refusal: Optional[Callable] = None) -> Tuple[Optional[Tuple[int, int]], Optional[str]]:
    """THE STRETCH the next read of the series takes (module doc): (older, newer) from the newest gap of `gaps` back
    over the older ones while one read may span them, or (None, why the newest gap alone is never read)."""
    if refusal is None:
        from api.services import bars_hole_fill as hf
        refusal = hf.refusal
    newer = gaps[0][1]
    best, why = None, None
    for k, (older, _n) in enumerate(gaps):
        if k and sum(1 for x in ts if older < x < newer) > STRETCH_ROWS:
            break
        w = refusal(bf, ticker, tf, older, newer, floor)
        if w is not None:
            why = w if k == 0 else why
            break
        best = (older, newer)
    return best, why


def plan_all(bf, ticker: str, tf: str, ts: List[int], gaps: List[Tuple[int, int]], floor,
             refusal: Optional[Callable] = None) -> Tuple[int, Optional[str]]:
    """(the vendor reads a pass would give the series: its stretches, SERIES_READS at most; why its newest gap is never
    read when that is 0)."""
    rest, reads, first_why = list(gaps), 0, None
    while rest and reads < SERIES_READS:
        stretch, why = plan(bf, ticker, tf, ts, rest, floor, refusal)
        if stretch is None:
            first_why = why if reads == 0 else first_why
            break
        reads += 1
        rest = [g for g in rest if g[0] < stretch[0]]
    return reads, first_why


def wide_kind(bf, ticker: str, older: int, newer: int) -> str:
    """WHAT A GAP OF OVER `MAX_WINDOW_DAYS` IS, by the store's own daily (counted apart in `refused`; never read, never
    proved): `wide:no_daily` (no stored daily: unknown); `wide:company_starts_after` (the stored daily, the symbol's
    current run or its current company begins after the gap's older row: the rows behind the gap are not this
    series', which as served begins after the gap); `wide:traded_between` (the daily shows days at or over the thin-day
    limit inside it: bars the store was never given); `wide:quiet_between` (the daily shows none). Local reads only.
    (The daily AS STORED: where the serve path's listing cutoff starts it later still, this undercounts the second.)"""
    try:
        from api.services import bars_hole_fill as hf, bars_series_start, bars_symbol_since
        t = str(ticker).upper()
        first = bf._sqlite.get_first_ts(t, "D")
        if first is None:
            return "wide:no_daily"
        a, b = hf._et_date(older), hf._et_date(newer)
        starts = [f"{int(first) // 10000:04d}-{int(first) // 100 % 100:02d}-{int(first) % 100:02d}"]
        starts += [str(d)[:10] for d in (bars_symbol_since.since_of(t), (bars_series_start.start_of(t) or (None,))[0]) if d]
        if max(starts) > a.isoformat():
            return "wide:company_starts_after"
        traded = hf.daily_traded(bf, t, a, b, min_shares=max(1, hf.thin_day_shares()))
        return "wide:traded_between" if any(a < d < b for d in traded) else "wide:quiet_between"
    except Exception:  # noqa: BLE001 - a daily that cannot be read says nothing
        return "wide:no_daily"


def _tickers(conn, tf: str, after: str) -> List[str]:
    return [str(r[0]) for r in conn.execute(
        "SELECT ticker FROM series_meta WHERE tf=? AND ticker>? ORDER BY ticker", (str(tf), str(after))).fetchall()]


def _new_tf() -> dict:
    return {"series": 0, "stale": 0, "cut": 0, "cut_main": 0, "gaps": 0, "provable": 0, "reads": 0, "refused": {},
            "refused_short": {}, "proved": 0, "rows": 0, "unproved": {}, "busy": 0, "failed": 0, "examples": []}


def _bump(box: dict, key: str, n: int = 1) -> None:
    box[key] = int(box.get(key, 0)) + n


def _totals(st: dict) -> dict:
    out: dict = {}
    for c in (st.get("tfs") or {}).values():
        for k, v in c.items():
            if isinstance(v, int):
                out[k] = out.get(k, 0) + v
            elif isinstance(v, dict):
                box = out.setdefault(k, {})
                for kk, vv in v.items():
                    box[kk] = box.get(kk, 0) + int(vv)
    return out


def sweep(m: str, *, now: Callable[[], datetime], conn=None, sleep: Callable[[float], None] = time.sleep,
          cpu: Callable[[], float] = time.thread_time, job: Optional[Callable] = None,
          floor_of: Optional[Callable[[str], Optional[int]]] = None, main: Optional[frozenset] = None) -> dict:
    """One turn of the pass in mode `m` ("dry" / "on"): from where the record says it stopped, until the pass is done,
    the quiet hours end, or (on) the day's share is spent or the hole fill is off. Returns the record (untouched when the
    list of timeframes cannot be read). Never raises for a series. `job` (tests): `bars_hole_fill.run_job`."""
    from api.services import bars_fetch as bf, bars_hole_fill as hf, bars_sqlite
    conn = conn or bars_sqlite._conn()
    job = job or hf.run_job
    floor_of = floor_of or hf.floor_ts
    main = main_symbols() if main is None else main
    token, all_scope, order = run_token(), scope() == "all", tf_plan()
    st = load_state()
    if order is None:
        return st
    if not _is_pass(st, m, order):
        keep = {k: st[k] for k in ("undone", "day", "calls_day", "rows_day") if k in st}
        st = dict(keep, run=token, mode=m, order=order_text(order), done=False, next=[0, ""], tfs={}, began=time.time())
    day = now().strftime("%Y-%m-%d")
    if st.get("day") != day:                                 # the day's share is an ET day's
        st.update(day=day, calls_day=0, rows_day=0)
    floors: Dict[str, Optional[int]] = {}

    def floor(sym: str):
        if sym not in floors:
            floors[sym] = floor_of(sym)
        return floors[sym]

    def spent() -> Optional[str]:
        if m != "on":
            return None
        if hf.mode() == "off":
            return "BARS_HOLE_FILL is off: no job may run"
        if int(st["calls_day"]) >= max_calls():
            return "today's share of vendor reads is spent"
        if int(st["rows_day"]) >= max_rows():
            return "today's share of rows is spent"
        return None

    def full(limit: Optional[int], c: dict) -> bool:
        """The timeframe's own limit (BARS_GAP_SWEEP_TFS) is reached: asked before a series, never inside one."""
        return m == "on" and limit is not None and int(c["reads"]) + int(c["failed"]) >= limit

    def one(sym: str, tf: str, c: dict) -> bool:
        """Judge (and, on, work) one series; True when a job ran for it (the record is then written at once)."""
        ts = kept_ts(bf, conn, sym, tf)
        if len(ts) < 2:
            return False
        if ts[-1] < now().timestamp() - STALE_DAYS * 86400:
            c["stale"] += 1
            return False
        c["series"] += 1
        gaps = gaps_of(bf, sym, tf, ts)
        if not gaps:
            return False
        c["cut"] += 1
        c["gaps"] += len(gaps)
        in_main = sym in main
        if in_main:
            c["cut_main"] += 1
            if not all_scope:
                return False
        kept = sum(1 for x in ts if x >= gaps[0][1])
        reads, why = plan_all(bf, sym, tf, ts, gaps, floor(sym))
        if not reads:
            if why == "wide":
                why = wide_kind(bf, sym, gaps[0][0], gaps[0][1])
            _bump(c["refused"], why or "unknown")
            if kept < SHORT_ROWS:
                _bump(c["refused_short"], why or "unknown")
            if len(c["examples"]) < EXAMPLES:
                c["examples"].append([sym, why, kept, round((gaps[0][1] - gaps[0][0]) / 86400.0, 1)])
            return False
        c["provable"] += 1
        if m != "on":
            c["reads"] += reads
            return False
        if not hf.claim(sym, tf):
            c["busy"] += 1                                   # a read's own job has the series: it does the work
            return False
        try:
            done = 0
            while done < SERIES_READS and spent() is None:
                stretch, _why = plan(bf, sym, tf, ts, gaps, floor(sym))
                if stretch is None:
                    break
                asked["job"] = True                          # from here a failure is a failed JOB (a vendor read)
                got = job(sym, tf, stretch[0], stretch[1], 0, run=token)
                asked["ended"] = True
                done += max(1, int(got.get("rounds") or 0))
                st["calls_day"] = int(st["calls_day"]) + int(got.get("rounds") or 0)
                st["rows_day"] = int(st["rows_day"]) + int(got.get("new_rows") or 0)
                c["reads"] += int(got.get("rounds") or 0)
                c["rows"] += int(got.get("new_rows") or 0)
                if not got.get("proved"):
                    _bump(c["unproved"], str(got.get("why") or "unproved"))
                    break
                ts = kept_ts(bf, conn, sym, tf)
                gaps = gaps_of(bf, sym, tf, ts)
                if not gaps:
                    c["proved"] += 1                         # the read is no longer cut
                    break
        finally:
            hf.release(sym, tf)
        return True

    i0, after = st.get("next") or [0, ""]
    stopped = None
    asked = {"job": False, "ended": False}
    # Two rows of failures (module doc, ONCE A TOKEN): JOBS that failed, broken only by a job that ran and ended; and
    # series that failed with no job (a local fault), broken by any series that did not. Each: [how many, the mark
    # before the first, (its timeframe's index, that timeframe's counts before the first)].
    jobs, local = [0, None, None], [0, None, None]
    fails_turn = 0
    for i in range(int(i0), len(order)):
        tf, limit = order[i]
        c = st["tfs"].setdefault(tf, _new_tf())
        names = [s for s in _tickers(conn, tf, after if i == int(i0) else "") if _PLAIN.fullmatch(s)]
        for j in range(0, len(names), BATCH):
            t0 = cpu()
            for sym in names[j:j + BATCH]:
                if full(limit, c):
                    break
                stopped = "the session's busy hours began" if not quiet(now()) else spent()
                if stopped:
                    break
                worked, mark, counted = True, list(st["next"]), json.dumps(c)
                asked.update(job=False, ended=False)
                try:
                    worked = one(sym, tf, c)
                    local[0] = 0
                    if asked["ended"]:
                        jobs[0] = 0                          # a job ran and ended: the vendor answers
                except Exception as e:  # noqa: BLE001 - one series never stops the pass
                    c.clear()
                    c.update(json.loads(counted))            # what the failed series counted is taken back
                    c["failed"] += 1
                    log.info("[gap-sweep] %s tf=%s failed: %s", sym, tf, type(e).__name__)
                    row = jobs if asked["job"] else local
                    if asked["job"]:
                        fails_turn += 1
                        st["calls_day"] = int(st["calls_day"]) + 1       # a read that failed is a read of the day's share
                    if row[0] == 0:
                        row[1], row[2] = mark, (i, counted)
                    row[0] += 1
                    if row[0] >= BREAKER:                    # a fault: not one series after another, all failing
                        st["next"] = row[1]
                        k, was = row[2]                      # the counts as before the first: all after it is judged again
                        st["tfs"][order[k][0]] = json.loads(was)
                        for later, _n in order[k + 1:]:
                            st["tfs"].pop(later, None)
                        save_state(st)
                        stopped = (f"{row[0]} jobs failed in a row (a vendor fault): the next turn goes on from before them"
                                   if row is jobs else
                                   f"{row[0]} series failed in a row with no vendor read: the next turn goes on from before them")
                        break
                    if fails_turn >= TURN_FAILS:
                        st["next"] = [i, sym]
                        save_state(st)
                        stopped = (f"{fails_turn} jobs failed this turn: they are counted failed and not asked again "
                                   f"under this token")
                        break
                st["next"] = [i, sym]
                if worked:
                    save_state(st)                           # a restart goes on after the last series whose job ended
            if stopped or full(limit, c):
                break
            save_state(st)
            sleep(REST * max(0.0, cpu() - t0))
        if stopped:
            break
        st["next"] = [i + 1, ""]
    st["done"] = stopped is None
    st["stopped"] = stopped or ""
    st["failed_turn"] = fails_turn
    st["full"] = [tf for tf, limit in order if tf in st["tfs"] and full(limit, st["tfs"][tf])]
    st["stays_out"] = sorted(hf.stays_out())
    st["at"] = time.time()
    total = _totals(st)
    if m != "on":
        from api.services import bars_hole_fill as _hf
        reads = int(total.get("reads") or 0)
        st["nights"] = -(-reads // max(1, max_calls()))
        st["hours"] = round(reads / float(_hf.BUDGET_PER_MIN) / 60.0, 1)
    save_state(st)
    log.warning("[gap-sweep] %s run=%s scope=%s %s: %s", "dry" if m == "dry" else "1", token, scope(),
                "done" if st["done"] else f"stopped ({stopped}), goes on next turn",
                json.dumps({"total": total, "nights": st.get("nights"), "hours": st.get("hours"),
                            "order": order_text(order), "full": st["full"], "stays_out": st["stays_out"],
                            "calls_day": st["calls_day"], "rows_day": st["rows_day"], "failed_turn": fails_turn,
                            "tfs": st["tfs"]}, sort_keys=True))
    return st


def undo_run() -> dict:
    """`undo`: everything logged under BARS_GAP_SWEEP_RUN taken back (`bars_hole_fill.undo`), once a token."""
    from api.services import bars_hole_fill as hf
    token = run_token()
    out = hf.undo(token)
    st = load_state()
    st.update(undone=token, undo=out, undo_at=time.time())
    if st.get("run") == token:
        st["done"] = True                                    # the pass it undid is not resumed under the same token
    save_state(st)
    log.warning("[gap-sweep] undo run=%s: %s", token, json.dumps(out, sort_keys=True))
    return st


def step(now: Optional[datetime] = None, **kw) -> Optional[dict]:
    """One look: the work due now (`due`), else None. Never raises."""
    try:
        from zoneinfo import ZoneInfo
        et = ZoneInfo("America/New_York")
        clock = (lambda: now) if now is not None else (lambda: datetime.now(et))
        m = due(clock())
        if m == "undo":
            return undo_run()
        return sweep(m, now=clock, **kw) if m else None
    except Exception:  # noqa: BLE001 - the next look tries again
        log.exception("[gap-sweep] the pass failed (the next look goes on from its record)")
        return None


def _loop() -> None:
    try:                                   # a job's writes give way to a live push (`_put_bars_bounded`)
        from api.services import bars_fetch as bf
        bf.set_background_caller(True)
    except Exception:  # noqa: BLE001
        pass
    named = False
    while True:
        named = named or _named_undo()     # first: the stage of the same start leaves those tickers out
        if named and mode() == "off":
            return
        time.sleep(LOOP_S)
        if named:
            step()


def _named_undo() -> bool:
    """BARS_HOLE_FILL_UNDO (`bars_hole_fill.undo_named`): True when nothing of it is left to do here. False: it failed,
    and nothing is swept before it went through (the next look tries again)."""
    try:
        from api.services import bars_hole_fill as hf
        if hf.undo_asked() and leader():
            hf.undo_named()
        return True
    except Exception:  # noqa: BLE001
        log.exception("[gap-sweep] BARS_HOLE_FILL_UNDO failed: nothing is swept before it goes through")
        return False


def start() -> bool:
    """bars-api's start (`bars_live_store.start`): the sweep's own thread, ONLY when BARS_GAP_SWEEP is not off or an
    undo by name is asked for (BARS_HOLE_FILL_UNDO: done first; with the sweep off the thread ends there). Once a
    process; True when this call started it."""
    from api.services import bars_hole_fill as hf
    if (mode() == "off" and not hf.undo_asked()) or _started.is_set():
        return False
    _started.set()
    from api.services import bars_cpu_pin as cpu_pin
    threading.Thread(target=cpu_pin.bg(_loop), daemon=True, name="bars-gap-sweep").start()
    log.warning("[gap-sweep] started (%s, run=%s, scope=%s, tfs=%s)", mode(), run_token(), scope(),
                os.environ.get("BARS_GAP_SWEEP_TFS", "").strip() or "all")
    return True
