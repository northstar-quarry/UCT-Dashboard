"""THE 1m DEPTH TOP-UP (2026-12-22): a thin name's stored 1m reaches back to the device pack's depth.

WHY. The device packs' 1m copy is the worker's stored 1m (`ffseed.build_tf`, newest `depth_for("1")` = 1000 regular-session
rows). The worker keeps 1m current for the long tail only through the post-close pass (`ffseed_onemin.backfill`), which
reads a symbol from the session of its newest stored minute and, on first contact, no further back than REACH_SESSIONS (5)
sessions. So the store of every ext symbol starts where the pass first reached it (~2026-12-03) and grows one session a
night. A liquid name fills 1000 rows in three sessions; a thin one prints 1-20 regular-session minutes a session, and its
pack copy held 8-269 rows on 2026-12-22 against the 845 a 1m view draws (`prep:short:65..268/845`). Such a copy carries no
`series_from` (no full fetch is recorded on the worker: `bars_fetch.series_from`) and rightly so: the vendor and the
history lake hold the name's older minutes. So every switch that shows a thin name's 1m waited on the network (the lake's
join or the server's answer), and in a linked group that one chart held all eight (boards-diagnosis-1222, fix #1).

WHAT. Once per symbol (the depth ledger, <DATA_DIR>/ffseed_1m_depth.json), after the session's packs are out and its
post-market pass is complete (`due`): a symbol whose stored 1m holds fewer regular-session rows than the pack's depth is
read from the vendor BEFORE its first stored minute (`ffseed_onemin._fetch`, the pass's own split-adjusted range read,
stored by the pass's own write `ffseed_onemin._store`), in at most ROUNDS reads, each sized from the density the store
shows (x1.5) and bounded in rows (ROUND_ROWS) and in reach (MAX_DAYS, and never before the symbol's current run). The next
night's pack then holds up to the full depth for it: a copy that covers the view paints at once on the device's own rule
(rows >= need), with no proof needed. Paced at `ffseed_onemin.eth_per_min()` and bounded per run (DEADLINE_S, and never
into the next session's 04:00), and per session (PER_NIGHT symbols, which spreads the one-time growth of the store's
deltas and of the packs over a few nights). Off: `FFSEED_1M_DEPTH=0`.

EVERY RULE HERE GUARDS A BAR; NONE MAKES A CLAIM.
  * PREPEND ONLY: only rows older than the store's first 1m row are written. Nothing held is rewritten.
  * THE SEAM: the answer must hold the store's first minute, and its close must agree with the stored one within
    `ffseed.SEAM_MISMATCH` (2%, the client's own seam rule): a vendor answer on another price basis is never stored beside
    the held rows (`seam`).
  * NO LISTED SPLIT inside the window (`ffseed_intraday.split_in_window`, the catch-up's rule): nothing is asked (`basis`).
  * NEVER BEFORE THE SYMBOL'S CURRENT RUN (`bars_symbol_since.since_of`, `bars_series_start.start_of`): a reused
    symbol's earlier company never enters the store through this read.
  * THE PROVIDER SPAN [the oldest answered row, the store's first row] is noted (`bars_fetch.note_provider_span`, the
    server's own proof that the provider has nothing else there), so a no-trade stretch of over seven days inside the
    answer does not cut the copy (`bars_fetch.read_newest`).
  * ⛔ NO WHOLE-SERIES CLAIM. Nothing here writes a history-complete marker, a `series_from` or an `rth_whole`. A copy
    still short after the top-up (a young listing, a name too thin for MAX_DAYS) stays unproved exactly as before: the
    device joins the lake. A short copy painted as whole would be a SHORT chart.

COST. One to ROUNDS vendor reads per short symbol, ONCE (the ledger): the store then grows by the pass alone. Rows: at most
`depth - held` regular-session rows a symbol, plus its extended-hours minutes of the same window. Measured 2026-12-21: the
ext 1m pack held 9,102 symbols and 4,571,181 bars (21.3 MB, ~4.7 B a bar), so it grows by at most ~4.5 M bars (~21 MB)
once every short symbol is topped; the main 1m pack (3,548 symbols, 3,498,178 bars) by at most ~50 k. The build's 1m
read (`ffseed.seed_window_all`) then reads a topped thin symbol twice (960, then 1,920 rows) where it read it once: the
ext 1m read (500 s on 12-21) grows by an estimated third at most. Every later night costs one index count a symbol
(`held`'s probe) and nothing for a symbol in the ledger.
"""
from __future__ import annotations

import json
import logging
import math
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from typing import Callable, Iterable, Optional, Tuple

from api.services import ffseed
from api.services import ffseed_onemin as onemin

log = logging.getLogger(__name__)

_STATE_FILE = "ffseed_1m_depth.json"
#: A symbol is checked by row read only when the store holds fewer than this many 1m rows x the depth (any row: an index
#: count, no row read). A series holding more is deep enough (its regular-session share would have to be under a third).
PROBE_FACTOR = 3
#: The most rows one read is sized for, at the density the store shows (all rows: the read returns extended hours too).
ROUND_ROWS = 30000
#: The fewest sessions a read reaches back (a store showing a dense series still asks a useful window).
MIN_ROUND_SESSIONS = 5
#: The density a store with no regular-session row is sized at (rows a session): small, so the read reaches far.
MIN_DENSITY = 0.25


def _int_env(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, "") or default)
    except (TypeError, ValueError):
        return default


def enabled() -> bool:
    return os.environ.get("FFSEED_1M_DEPTH", "1").strip() != "0" and onemin.backfill_enabled()


def target() -> int:
    """The regular-session rows a symbol's stored 1m should hold: the 1m pack's depth."""
    return max(1, ffseed.depth_for("1"))


def max_days() -> int:
    return max(1, _int_env("FFSEED_1M_DEPTH_MAX_DAYS", 400))


def rounds() -> int:
    return max(1, _int_env("FFSEED_1M_DEPTH_ROUNDS", 3))


def per_night() -> int:
    return max(0, _int_env("FFSEED_1M_DEPTH_PER_NIGHT", 2000))


def deadline_s() -> int:
    return max(1, _int_env("FFSEED_1M_DEPTH_DEADLINE_S", 1800))


# ---- the ledger --------------------------------------------------------------------------------------------------------

def _state_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _STATE_FILE)


def load_state() -> dict:
    """{"v": 1, "asof": the session of the current sweep, "complete": bool, "topped": symbols read for it,
    "asked": {symbol: the first day asked, or why nothing was asked}}; empty when missing or unreadable."""
    try:
        with open(_state_path(), encoding="ascii") as f:
            st = json.load(f)
        if isinstance(st, dict) and st.get("v") == 1 and isinstance(st.get("asked"), dict):
            return st
    except Exception:  # noqa: BLE001
        pass
    return {"v": 1, "asof": None, "complete": False, "topped": 0, "asked": {}}


def save_state(st: dict) -> None:
    try:
        tmp = _state_path() + ".tmp"
        with open(tmp, "w", encoding="ascii") as f:
            json.dump(st, f, sort_keys=True, separators=(",", ":"))
        os.replace(tmp, _state_path())
    except Exception:  # noqa: BLE001
        log.warning("[ffseed-1m-depth] could not write the depth ledger")


# ---- what the store holds, and how far to read -----------------------------------------------------------------------

Held = Tuple[int, float, int, int]     # (first stored ts, its close, regular-session rows through asof, all rows)


def held(sym: str, asof: date) -> Optional[Held]:
    """What the store holds of `sym`'s 1m when it may be short of the depth, else None (no row, or deep enough)."""
    from api.services import bars_sqlite
    probe = PROBE_FACTOR * target()
    if bars_sqlite.count_from(sym, "1", 0, limit=probe) >= probe:
        return None
    rows = bars_sqlite.get_bars(sym, "1", probe)
    if not rows:
        return None
    end = onemin.session_start_ts(ffseed.next_session(asof))
    rth = sum(1 for r in rows if int(r[0]) < end and ffseed.is_rth_bar(int(r[0])))
    return int(rows[0][0]), float(rows[0][4]), rth, len(rows)


def floor_day(sym: str, asof: date) -> date:
    """The earliest day a read may reach: MAX_DAYS back, and never before the symbol's current run."""
    lo = asof - timedelta(days=max_days())
    try:
        from api.services import bars_symbol_since
        d = bars_symbol_since.since_of(sym)
        if d:
            lo = max(lo, date.fromisoformat(str(d)[:10]))
    except Exception:  # noqa: BLE001 - no table: the day bound alone
        pass
    try:
        from api.services import bars_series_start
        hit = bars_series_start.start_of(sym)
        if hit:
            lo = max(lo, date.fromisoformat(str(hit[0])[:10]))
    except Exception:  # noqa: BLE001
        pass
    return lo


def sessions_between(a: date, b: date) -> int:
    """Trading days in [a, b]."""
    n, d = 0, a
    while d <= b:
        if ffseed.is_trading_day(d):
            n += 1
        d += timedelta(days=1)
    return n


def window_from(first_day: date, asof: date, rth: int, n_all: int, lo: date) -> Optional[date]:
    """The first day of the next read, ending at `first_day`, or None (nothing left to read: deep enough, or `lo`)."""
    need = target() - int(rth)
    if need <= 0:
        return None
    s = max(1, sessions_between(first_day, asof))
    dens = max(rth / s, MIN_DENSITY)
    want = int(math.ceil(need / dens * 1.5)) + 2
    cap = max(MIN_ROUND_SESSIONS, int(ROUND_ROWS // max(n_all / s, 1.0)))
    frm = max(onemin.sessions_back(first_day, min(want, cap) + 1), lo)
    return frm if frm < first_day else None


def _seam_refuses(answer: list, first_ts: int, first_c: float) -> bool:
    seam = next((b for b in answer if int(b["t"]) == int(first_ts)), None)
    if seam is None:
        return True                                  # the answer does not reach the held rows: nothing proves its basis
    try:
        a, b = float(seam["c"]), float(first_c)
    except (KeyError, TypeError, ValueError):
        return True
    return b == 0 or abs(a - b) / abs(b) > ffseed.SEAM_MISMATCH


def top_up(sym: str, asof: date, h: Held, *, fetch: Callable = None, store: Callable = None,
           lo: Optional[date] = None, split_listed: Callable[[str, date, date], bool] = None,
           note_span: Callable[[str, str, int, int], None] = None, take: Callable[[], None] = None) -> dict:
    """Read `sym`'s 1m older than its first stored minute until the store holds `target()` regular-session rows (at most
    `rounds()` reads). {"why": how it ended, "from": the first day asked (None: nothing asked), "rows": rows stored,
    "reads": vendor reads}. Raises when a read fails (the symbol is then asked again by a later run)."""
    fetch = fetch or onemin._fetch
    store = store or onemin._store
    if split_listed is None:
        from api.services import ffseed_intraday     # (the one price-basis rule: ffseed_intraday THE PRICE BASIS)
        split_listed = ffseed_intraday.split_in_window
    if note_span is None:
        from api.services import bars_fetch
        note_span = bars_fetch.note_provider_span
    lo = lo if lo is not None else floor_day(sym, asof)
    first_ts, first_c, rth, n_all = h
    out = {"why": "deep", "from": None, "rows": 0, "reads": 0}
    for _ in range(rounds()):
        first_day = datetime.fromtimestamp(int(first_ts), ffseed.ET).date()
        frm = window_from(first_day, asof, rth, n_all, lo)
        if frm is None:
            out["why"] = "deep" if rth >= target() else "floor"
            return out
        if split_listed(sym, frm, asof):
            out["why"] = "basis"
            return out
        if take is not None:
            take()
        checked = time.time()
        answer = fetch(sym, frm, first_day) or []
        out["reads"] += 1
        out["from"] = frm.isoformat()
        if _seam_refuses(answer, first_ts, first_c):
            out["why"] = "seam"
            return out
        older = sorted((b for b in answer if int(b["t"]) < int(first_ts)), key=lambda b: int(b["t"]))
        if not older:
            out["why"] = "none_older"
            return out
        n = store(sym, older, checked)
        note_span(sym, "1", int(older[0]["t"]), int(first_ts))
        out["rows"] += int(n or 0)
        rth += sum(1 for b in older if ffseed.is_rth_bar(int(b["t"])))
        n_all += len(older)
        first_ts, first_c = int(older[0]["t"]), float(older[0]["c"])
        if rth >= target():
            out["why"] = "deep"
            return out
    out["why"] = "rounds"
    return out


# ---- the sweep, and when it runs --------------------------------------------------------------------------------------

def due(now: Optional[datetime] = None) -> Optional[date]:
    """The session whose sweep should run now, else None: on, the session's packs published and its post-market pass
    complete (the pass owns its reads first), outside a trading day's 04:00 to the build (`ffseed.BUILD_AFTER_MIN`), and
    the sweep for that session neither complete nor at its PER_NIGHT budget."""
    if not enabled():
        return None
    now = now or datetime.now(ffseed.ET)
    m = now.hour * 60 + now.minute
    if ffseed.is_trading_day(now.date()) and 4 * 60 <= m < ffseed.BUILD_AFTER_MIN:
        return None
    asof = ffseed.last_closed_session(now, after_min=onemin.after_close_min())
    if not onemin._published(asof):
        return None
    if onemin.read_pass_marker() != (onemin.eth_marker(asof) if onemin.eth_enabled() else asof.isoformat()):
        return None
    st = load_state()
    if st.get("asof") == asof.isoformat() and (st.get("complete") or int(st.get("topped") or 0) >= per_night()):
        return None
    return asof


def sweep(asof: date, symbols: Optional[Iterable[str]] = None, *, read_held: Callable[[str, date], Optional[Held]] = None,
          n_workers: Optional[int] = None, deadline: Optional[float] = None, now: Optional[datetime] = None,
          clock: Callable[[], float] = time.monotonic, per_min: Optional[float] = None, **top_kw) -> dict:
    """Top up every universe symbol not asked yet whose stored 1m is short of the depth (`top_up`), the device universe
    first. Stops at its deadline, before the next session's 04:00 ET, and at PER_NIGHT symbols read for `asof`. Never
    raises for a symbol. `top_kw` goes to `top_up` (tests hand in the vendor and the store)."""
    read_held = read_held or held
    st = load_state()
    if st.get("asof") != asof.isoformat():
        st.update(asof=asof.isoformat(), complete=False, topped=0)
    asked = st["asked"]
    syms = list(symbols) if symbols is not None else ffseed.main_first(ffseed.fill_universe())
    todo = [s for s in syms if str(s).upper() not in asked]
    t0 = clock()
    limit = float(deadline if deadline is not None else deadline_s())
    wall = (now or datetime.now(ffseed.ET)).timestamp()
    left = onemin.session_start_ts(ffseed.next_session(asof)) - 300 - wall    # never into the next session's 04:00
    stop_at = t0 + max(0.0, min(limit, left))
    budget = max(0, per_night() - int(st.get("topped") or 0))
    pacer = onemin.Pacer(onemin.eth_per_min() if per_min is None else per_min)
    stats = {"asof": asof.isoformat(), "symbols": len(syms), "todo": len(todo), "short": 0, "read": 0, "reads": 0,
             "rows": 0, "deep": 0, "floor": 0, "basis": 0, "seam": 0, "none_older": 0, "rounds": 0, "failed": 0,
             "not_reached": 0, "budget": budget, "secs": 0.0}
    lock = threading.Lock()

    def one(sym):
        nonlocal budget
        s = str(sym).upper()
        if clock() >= stop_at:
            with lock:
                stats["not_reached"] += 1
            return
        try:
            h = read_held(sym, asof)
            if h is None or h[2] >= target():
                return                                  # deep enough (or nothing stored): asked again on a later sweep
            with lock:
                stats["short"] += 1
                if budget <= 0:
                    stats["not_reached"] += 1
                    return
                budget -= 1
                st["topped"] = int(st.get("topped") or 0) + 1
            try:
                res = top_up(sym, asof, h, take=pacer.take, **top_kw)
            except Exception:
                with lock:                              # a failed read: its budget back, asked again by a later sweep
                    budget += 1
                    st["topped"] = int(st.get("topped") or 0) - 1
                raise
            with lock:
                if not res["reads"]:                    # nothing asked of the vendor (a young listing, a listed split)
                    budget += 1
                    st["topped"] = int(st.get("topped") or 0) - 1
                stats["read"] += 1 if res["reads"] else 0
                stats["reads"] += res["reads"]
                stats["rows"] += res["rows"]
                stats[res["why"]] = stats.get(res["why"], 0) + 1
                asked[s] = res["from"] or res["why"]
        except Exception as e:  # noqa: BLE001 - one symbol never stops the sweep; a later one asks it again
            log.info("[ffseed-1m-depth] %s failed: %s", s, type(e).__name__)
            with lock:
                stats["failed"] += 1

    with ThreadPoolExecutor(max_workers=n_workers or onemin.workers(), thread_name_prefix="ffseed-1m-depth") as ex:
        list(ex.map(one, todo))
    st["complete"] = not stats["not_reached"]          # every symbol checked once (a failure is logged, not chased)
    save_state(st)
    stats["complete"] = st["complete"]
    stats["secs"] = round(clock() - t0, 1)
    log.info("[ffseed-1m-depth] sweep %s", stats)
    return stats
