"""Full-universe 1m for the first-frame seed: a post-close one-shot fetch, and a bounded retention.

WHY. The seed reads the WORKER's bars.db, and the worker keeps 1m current only for the prewarm's
ACTIVE intraday set (watchlists, breadth drill lists, UCT20, candidates, theme holdings; capped by
`PREWARM_1M_CAP`). The rest of cap_universe has no 1m there, so the first builds seeded 1m for 1,270
symbols against ~3,545 on every other timeframe.

THE PASS (`backfill`). Runs as soon as a session has closed (`pass_due`: from `FFSEED_1M_AFTER_MIN`, default
16:20 ET, and on a worker boot after that when the session's pass has not completed), and again inside the
nightly seed build (`ffseed.nightly`) just before it builds, where it costs nothing for the symbols the first
run already brought current: the build never starts before the pass for its session has run (bounded by
the deadline below). For every cap_universe symbol whose stored 1m does not already reach the
as-of session's last regular minute, it fetches from the session of its newest stored minute on (`plan`:
at most REACH_SESSIONS back) with the same provider read and write the serve path's range repairs use (`bars_fetch._fetch_intraday_range`,
split-adjusted, then `bars_sqlite.put_bars` inside `provider_check`). So the seed then reads those rows
through the unchanged `/api/bars` read path, exactly as for every other symbol. Symbols the prewarm
keeps current cost one `MAX(ts)` read and no call. Bounded: `FFSEED_1M_WORKERS` threads (default 2),
`FFSEED_1M_DEADLINE_S` (default 2700 s; past it the pass stops and the build goes ahead with what it has).
Off: `FFSEED_1M_BACKFILL=0`.

THE RETENTION (`retention`). Those long-tail symbols' 1m would otherwise grow by a session a night in
bars.db. After each publish, a symbol keeps its newest `FFSEED_1M_KEEP_SESSIONS` (default 5) sessions of
1m (older rows deleted by `bars_sqlite.prune_before`, a prefix trim) ONLY when this pass filled it (the
long-tail ledger, below), it is not in today's active intraday set and has not been for
`FFSEED_1M_INACTIVE_DAYS` (default 10) days, and it holds no 1m older than the first session this pass
ever fetched for it: rows the pass could not have written are never touched. NOTHING is trimmed while
the active set is unknown (`bars_prewarm.active_intraday_set()` is None until a prewarm pass has run in
this process). `FFSEED_1M_KEEP_SESSIONS=0` turns it off.

HOW A TRIM REACHES OTHER PODS. Not through the R2 deltas: a serving pod (web, bars-api) merges a delta by
INSERT only (`data_sync`: INSERT OR IGNORE / INSERT OR REPLACE into main.ohlcv), never by delete, so rows
the worker trimmed stay on those pods until a pod installs a WHOLE snapshot (cold start, `force_resync`,
`BARS_REINSTALL_TOKEN`), which replaces its store with the worker's and bumps its store floor. On the
worker the trim bumps each trimmed series' revision (history changed) like every other delete.

Memory: one symbol's two sessions of 1m (<= ~2,000 rows) per thread at a time.
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from typing import Callable, Iterable, List, Optional, Tuple

from api.services import ffseed

log = logging.getLogger(__name__)

_UNKNOWN = object()


def _int_env(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, "") or default)
    except (TypeError, ValueError):
        return default


def backfill_enabled() -> bool:
    return os.environ.get("FFSEED_1M_BACKFILL", "1").strip() != "0"


def keep_sessions() -> int:
    return max(0, _int_env("FFSEED_1M_KEEP_SESSIONS", 5))


def workers() -> int:
    return max(1, _int_env("FFSEED_1M_WORKERS", 2))


def deadline_s() -> int:
    return max(1, _int_env("FFSEED_1M_DEADLINE_S", 2700))


# --------------------------------------------------------------------------------------------
# the session calendar (ffseed's: the server's NYSE calendar)
# --------------------------------------------------------------------------------------------

def prev_session(d: date) -> date:
    x = d - timedelta(days=1)
    for _ in range(30):
        if ffseed.is_trading_day(x):
            return x
        x -= timedelta(days=1)
    return x


#: how far back a fetch reaches for the sessions the store lacks (one provider page either way): what the retention keeps
REACH_SESSIONS = 5


def sessions_back(asof: date, k: int) -> date:
    """The k-th newest session counting `asof` as the first (k >= 1)."""
    d = asof
    for _ in range(max(1, int(k)) - 1):
        d = prev_session(d)
    return d


def session_start_ts(d: date) -> int:
    """04:00 ET of `d`: the first minute of its extended session."""
    return int(datetime(d.year, d.month, d.day, 4, 0, tzinfo=ffseed.ET).timestamp())


def last_rth_minute_ts(d: date) -> int:
    """The start of `d`'s last regular-session minute (15:59, or 12:59 on an early close)."""
    m = ffseed.rth_close_min(int(d.strftime("%Y%m%d"))) - 1
    return int(datetime(d.year, d.month, d.day, m // 60, m % 60, tzinfo=ffseed.ET).timestamp())


# --------------------------------------------------------------------------------------------
# the long-tail ledger: which symbols THIS pass filled (and from when), and when each was last active
# --------------------------------------------------------------------------------------------
#
# The retention may trim only rows this pass could have written. The ledger records, per symbol the
# pass stored 1m for, the earliest session it ever fetched from (`first`), and the newest day the
# symbol was seen in the prewarm's active intraday set (`active`). A small JSON file
# (<DATA_DIR>/ffseed_1m_longtail.json, ~60 bytes a symbol), written whole and atomically.

_LEDGER_FILE = "ffseed_1m_longtail.json"


def _ledger_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _LEDGER_FILE)


def load_ledger() -> dict:
    try:
        with open(_ledger_path(), encoding="ascii") as f:
            led = json.load(f)
        if isinstance(led, dict) and led.get("v") == 1 and isinstance(led.get("symbols"), dict):
            return led
    except Exception:  # noqa: BLE001 - a missing or unreadable ledger is an empty one
        pass
    return {"v": 1, "symbols": {}}


def save_ledger(led: dict) -> None:
    try:
        tmp = _ledger_path() + ".tmp"
        with open(tmp, "w", encoding="ascii") as f:
            json.dump(led, f, sort_keys=True, separators=(",", ":"))
        os.replace(tmp, _ledger_path())
    except Exception:  # noqa: BLE001
        log.warning("[ffseed-1m] could not write the long-tail ledger")


def note_filled(led: dict, fills: dict) -> None:
    """`fills` = {symbol: first day fetched}. A symbol's `first` only ever moves EARLIER."""
    for sym, frm in fills.items():
        iso = frm.isoformat() if isinstance(frm, date) else str(frm)
        e = led["symbols"].setdefault(str(sym).upper(), {"first": iso, "active": None})
        if iso < e.get("first", iso):
            e["first"] = iso


def note_active(led: dict, active: Iterable[str], day_iso: str) -> None:
    """Stamp every ledger symbol of the active set with `day_iso`, the newest day it was seen active."""
    syms = led["symbols"]
    for a in active:
        e = syms.get(str(a).upper())
        if e is not None and (e.get("active") or "") < day_iso:
            e["active"] = day_iso


# --------------------------------------------------------------------------------------------
# the pass
# --------------------------------------------------------------------------------------------

def _stored_last_ts(sym: str) -> Optional[int]:
    from api.services import bars_sqlite
    return bars_sqlite.get_last_ts(sym, "1")


def _fetch(sym: str, frm: date, to: date) -> list:
    """The provider's split-adjusted 1m for [frm, to] (whole ET days); raises on failure."""
    from api.services import bars_fetch
    return bars_fetch._fetch_intraday_range(sym, "1", frm.isoformat(), to.isoformat(), raise_errors=True)


def _store(sym: str, rows: list, checked_at: float) -> int:
    """The range-repair write: rows a newer provider check sealed are never overwritten."""
    from api.services import bars_fetch, bars_sqlite
    with bars_fetch._provider_write(checked_at):
        return bars_sqlite.put_bars(sym, "1", rows)


# --------------------------------------------------------------------------------------------
# the proof: which symbols' 1m THIS pass read whole for one as-of session
# --------------------------------------------------------------------------------------------
#
# WHY (2026-12-05). A device hands out a 1m copy as complete only when its last row is the session's closing minute
# (engine `_shortOfClose`): anything else may be a row the store caught while its minute was forming. A thin symbol's
# last trade is seldom in the closing minute: on build 20261205T0442Z 3,996 of the 1m ext pack's 8,224 symbols (and 99
# of the main pack's 3,536) ended before it, every one read `seed-short` on the device, and a visit waited on the
# network. Yet the pass below had asked the provider for exactly those symbols after the close (`plan` selects a
# symbol whose stored 1m does not reach the last regular minute) and stored the answer.
# THE PROOF (`known_complete`): this pass asked the provider for the symbol's as-of session at least `SETTLE_S` after
# its regular close, the answer held bars of that day and reached the store, the series has not been written since
# (the store's revision, as ffseed_intraday's ledger), and the stored 5m of that day shows no trade in a later
# bucket (another provider read: the two check each other). `ffseed.build_tf` packs a 1m symbol that does not end on
# the closing minute only on this proof, so every symbol of the pack is whole and the manifest can say `proven`.

_COMPLETE_FILE = "ffseed_1m_complete.json"
#: Seconds after the regular close before an answer proves the session's regular minutes (the bar contract's seal lag is 45 s).
SETTLE_S = 60


def rth_close_ts(d: date) -> int:
    """The instant `d`'s regular session ends (16:00 ET, 13:00 on an early close)."""
    return last_rth_minute_ts(d) + 60


def _complete_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _COMPLETE_FILE)


def load_complete(asof: date) -> dict:
    """The proof ledger for `asof`: {symbol: [store revision after the pass's write, check instant]}. One for another
    session, a missing or an unreadable one is EMPTY."""
    try:
        with open(_complete_path(), encoding="ascii") as f:
            led = json.load(f)
        if (isinstance(led, dict) and led.get("v") == 1 and led.get("asof") == asof.isoformat()
                and isinstance(led.get("symbols"), dict)):
            return led
    except Exception:  # noqa: BLE001
        pass
    return {"v": 1, "asof": asof.isoformat(), "symbols": {}}


def save_complete(led: dict) -> None:
    try:
        tmp = _complete_path() + ".tmp"
        with open(tmp, "w", encoding="ascii") as f:
            json.dump(led, f, sort_keys=True, separators=(",", ":"))
        os.replace(tmp, _complete_path())
    except Exception:  # noqa: BLE001
        log.warning("[ffseed-1m] could not write the completeness ledger")


def _store_rev(sym: str) -> int:
    from api.services import bars_sqlite
    return int(bars_sqlite.series_meta(sym, "1").get("rev") or 0)


def _day_tail(sym: str, tf: str, d: date) -> Optional[int]:
    """Start of the newest stored bar of (sym, tf) in `d`'s REGULAR session (extended-hours rows are no part of the
    comparison: review of #3951), or None."""
    from api.services import bars_sqlite
    rows = bars_sqlite.get_bars_before(sym, tf, 1, last_rth_minute_ts(d))
    if not rows:
        return None
    t = int(rows[-1][0])
    lo = int(datetime(d.year, d.month, d.day, 9, 30, tzinfo=ffseed.ET).timestamp())
    return t if t >= lo else None


def _bucket_vol(sym: str, t5: int) -> Tuple[float, float]:
    """(the stored 5m bar's volume at `t5`, the summed volume of the stored 1m bars inside that bucket)."""
    from api.services import bars_sqlite
    five = bars_sqlite.get_bars_before(sym, "5", 1, int(t5))
    v5 = float(five[-1][5]) if five and int(five[-1][0]) == int(t5) else 0.0
    ones = bars_sqlite.get_bars_before(sym, "1", 5, int(t5) + 299)
    return v5, float(sum(float(r[5]) for r in ones if int(r[0]) >= int(t5)))


#: The 1m of a 5m bucket must carry this share of the 5m bar's volume: a trade the 1m answer lacks is volume it lacks.
BUCKET_VOL_SHARE = 0.99


def known_complete(asof: date, *, rev: Callable[[str], int] = None, ledger: Optional[dict] = None,
                   day_tail: Callable[[str, str, date], Optional[int]] = None,
                   bucket_vol: Callable[[str, int], Tuple[float, float]] = None) -> Callable[[str], bool]:
    """`symbol -> bool`: this pass proved the symbol's 1m whole for `asof` (see THE PROOF above). Anything it cannot
    read answers False."""
    led = ledger if ledger is not None else load_complete(asof)
    rev = rev or _store_rev
    day_tail = day_tail or _day_tail
    bucket_vol = bucket_vol or _bucket_vol

    def complete(sym: str) -> bool:
        try:
            s = str(sym).upper()
            e = led["symbols"].get(s)
            if not (isinstance(e, list) and len(e) == 2 and int(e[0]) == int(rev(s))):
                return False
            t1 = day_tail(s, "1", asof)
            if t1 is None:
                return False
            t5 = day_tail(s, "5", asof)
            if t5 is None or int(t5) + 300 <= int(t1):   # no 5m of the session, or the 1m runs past it: nothing to compare
                return True
            if int(t5) > int(t1):                        # a 5m bucket that starts after the last minute holds a later trade
                return False
            v5, v1 = bucket_vol(s, int(t5))              # the last minute's own 5m bucket: the same trades, by volume
            return v1 >= BUCKET_VOL_SHARE * v5
        except Exception:  # noqa: BLE001 - unknown is not complete
            return False

    return complete


def plan(asof: date, symbols: Iterable[str],
         last_ts: Callable[[str], Optional[int]] = _stored_last_ts,
         rth_tail: Optional[Callable[[str], Optional[int]]] = None,
         proven: Optional[Callable[[str], bool]] = None) -> List[Tuple[str, date]]:
    """(symbol, first day to fetch) for every symbol whose stored 1m does not reach `asof`'s last
    regular minute: from the session of its newest stored minute, that one included unless the minute is its last regular
    one or later, and no further back than REACH_SESSIONS (a symbol with none: from there).

    ⚰️ (2026-12-10) It was "from `asof` when the store reaches into the session before it, else from that session". A
    session the store held only the START of (a member's read at 11:00) counted as held, and a symbol the pass missed two
    nights running got the last two sessions and never the ones between: 909 of the 11,677 symbols in the 1m packs built
    on 12-09 lacked minutes, nearly all of 12-01 to 12-03, the last nights the pass was cut short.

    `rth_tail` (the build's pass gives it): a stored AFTER-HOURS bar is not the last regular minute. A symbol whose
    newest row is later than that minute is planned too unless its regular session ends on it (review of #3951: a
    thin symbol with one post-market print was never asked for, so never proven). `proven`: a symbol the pass already
    proved whole for `asof` (`known_complete`) is not asked again."""
    need = last_rth_minute_ts(asof)
    floor = sessions_back(asof, REACH_SESSIONS)
    out = []
    for sym in symbols:
        lt = last_ts(sym)
        if lt is not None and int(lt) >= need:
            if int(lt) == need or rth_tail is None or rth_tail(sym) == need:
                continue
        if proven is not None and proven(sym):
            continue
        day = floor if lt is None else datetime.fromtimestamp(int(lt), ffseed.ET).date()
        if lt is not None and int(lt) >= last_rth_minute_ts(day):
            day += timedelta(days=1)                       # held to its close
        out.append((sym, min(asof, max(floor, day))))
    return out


def backfill(asof: date, symbols: Optional[Iterable[str]] = None, *,
             fetch: Callable[[str, date, date], list] = None,
             store: Callable[[str, list, float], int] = None,
             last_ts: Callable[[str], Optional[int]] = None,
             n_workers: Optional[int] = None, deadline: Optional[float] = None,
             clock: Callable[[], float] = time.monotonic,
             rev: Callable[[str], int] = None,
             rth_tail: Optional[Callable[[str], Optional[int]]] = None,
             proven: Optional[Callable[[str], bool]] = None) -> dict:
    """Fetch and store 1m for every universe symbol the store lacks for `asof`. Never raises for a
    symbol (each failure is counted); returns the pass's stats."""
    fetch = fetch or _fetch
    store = store or _store
    if last_ts is None:                               # the real store: the regular-session tail and the proofs held
        rth_tail = rth_tail or (lambda sym: _day_tail(sym, "1", asof))
        proven = proven or known_complete(asof)
    last_ts = last_ts or _stored_last_ts
    # the device universe first, the ext symbols after it (ffseed.main_first): `plan` keeps this order and the
    # workers take it in order, so a pass cut short by its deadline leaves only ext symbols for the next one
    syms = list(symbols) if symbols is not None else ffseed.main_first(ffseed.fill_universe())
    t0 = clock()
    todo = plan(asof, syms, last_ts, rth_tail, proven)
    stop_at = t0 + (deadline if deadline is not None else deadline_s())
    stats = {"asof": asof.isoformat(), "symbols": len(syms), "current": len(syms) - len(todo),
             "todo": len(todo), "fetched": 0, "rows": 0, "empty": 0, "failed": 0,
             "not_reached": 0, "secs": 0.0}
    lock = threading.Lock()
    fills: dict = {}
    rev = rev or _store_rev
    proved: dict = {}
    settled = rth_close_ts(asof) + SETTLE_S
    day_lo = int(datetime(asof.year, asof.month, asof.day, tzinfo=ffseed.ET).timestamp())

    def one(item):
        sym, frm = item
        if clock() > stop_at:
            with lock:
                stats["not_reached"] += 1
            return
        try:
            checked = time.time()
            rows = fetch(sym, frm, asof)
            n = store(sym, rows, checked) if rows else 0
            with lock:
                stats["fetched"] += 1
                stats["rows"] += int(n or 0)
                if not rows:
                    stats["empty"] += 1
                elif n:
                    fills[sym] = frm
            # the proof (see THE PROOF): asked after the regular close had settled, the answer holds the as-of day
            if n and checked >= settled and any(int(b["t"]) >= day_lo for b in rows):
                try:
                    r = int(rev(sym))
                    with lock:
                        proved[str(sym).upper()] = [r, float(checked)]
                except Exception:  # noqa: BLE001 - a revision that cannot be read proves nothing
                    pass
        except Exception as e:  # noqa: BLE001 - one symbol never stops the pass
            log.info("[ffseed-1m] %s failed: %s", sym, type(e).__name__)
            with lock:
                stats["failed"] += 1

    with ThreadPoolExecutor(max_workers=n_workers or workers(), thread_name_prefix="ffseed-1m") as ex:
        list(ex.map(one, todo))
    if proved:
        done = load_complete(asof)
        done["symbols"].update(proved)
        save_complete(done)
    stats["proved"] = len(proved)
    led = load_ledger()
    note_filled(led, fills)
    act = protected_symbols()
    if act is not None:
        note_active(led, act, asof.isoformat())
    save_ledger(led)
    stats["ledger"] = len(led["symbols"])
    stats["secs"] = round(clock() - t0, 1)
    log.info("[ffseed-1m] backfill %s", stats)
    return stats


# --------------------------------------------------------------------------------------------
# when the pass runs: right after the close (and on a boot after it), and again just before the build
# --------------------------------------------------------------------------------------------

_PASS_FILE = ".last_ffseed_1m_pass"


def after_close_min() -> int:
    """ET minute of the day from which a session's pass may run (default 16:20: the regular-session
    minutes have closed and the vendor's late prints have landed)."""
    return _int_env("FFSEED_1M_AFTER_MIN", 16 * 60 + 20)


def _pass_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _PASS_FILE)


def read_pass_marker() -> str:
    try:
        with open(_pass_path(), encoding="ascii") as f:
            return f.read().strip()
    except Exception:  # noqa: BLE001
        return ""


def _write_pass_marker(asof_iso: str) -> None:
    try:
        tmp = _pass_path() + ".tmp"
        with open(tmp, "w", encoding="ascii") as f:
            f.write(asof_iso)
        os.replace(tmp, _pass_path())
    except Exception:  # noqa: BLE001
        pass


def pass_due(now: Optional[datetime] = None) -> Optional[date]:
    """The session whose pass should run now: the newest session closed at least `after_close_min()`
    into its day, when no COMPLETE pass for it is recorded. None otherwise (or when the pass is off)."""
    if not backfill_enabled():
        return None
    target = ffseed.last_closed_session(now or datetime.now(ffseed.ET), after_min=after_close_min())
    return None if read_pass_marker() == target.isoformat() else target


def run_pass(asof: date, **kw) -> dict:
    """`backfill(asof)`, recorded as done for `asof` only when it reached every symbol it planned
    (a pass cut short by its deadline is finished by the next one)."""
    st = backfill(asof, **kw)
    if not st.get("not_reached"):
        _write_pass_marker(asof.isoformat())
    return st


# --------------------------------------------------------------------------------------------
# the retention
# --------------------------------------------------------------------------------------------

def protected_symbols() -> Optional[frozenset]:
    """The prewarm's active intraday set, or None when no prewarm pass has computed it here."""
    try:
        from api.services import bars_prewarm
        return bars_prewarm.active_intraday_set()
    except Exception:  # noqa: BLE001
        return None


def _prune(symbols: List[str], before_ts: int) -> int:
    from api.services import bars_sqlite
    return bars_sqlite.prune_before(symbols, "1", before_ts)


def inactive_days() -> int:
    return max(0, _int_env("FFSEED_1M_INACTIVE_DAYS", 10))


def _first_ts(sym: str) -> Optional[int]:
    from api.services import bars_sqlite
    return bars_sqlite.get_first_ts(sym, "1")


def retention(asof: date, symbols: Optional[Iterable[str]] = None, *, protected=_UNKNOWN,
              keep: Optional[int] = None, prune: Callable[[List[str], int], int] = None,
              first_ts: Callable[[str], Optional[int]] = None, ledger: Optional[dict] = None,
              idle_days: Optional[int] = None) -> dict:
    """Trim to its newest `keep` sessions the 1m of every universe symbol that is ALL of:
      * in the ledger: this pass filled it;
      * not in today's active intraday set, and not seen in it for `idle_days` (default 10) days;
      * holding no 1m older than the first session this pass ever fetched for it (rows from before
        that came from somewhere else, e.g. the prewarm while the symbol was active: never touched).
    Nothing at all while the active set is unknown. Returns the counts, skips by reason included."""
    keep = keep_sessions() if keep is None else int(keep)
    if keep <= 0:
        return {"skipped": "disabled"}
    active = protected_symbols() if protected is _UNKNOWN else protected
    if active is None:
        log.info("[ffseed-1m] retention skipped: the active intraday set is not known yet")
        return {"skipped": "active set unknown"}
    led = load_ledger() if ledger is None else ledger
    note_active(led, active, asof.isoformat())
    if ledger is None:
        save_ledger(led)
    first_ts = first_ts or _first_ts
    idle = inactive_days() if idle_days is None else int(idle_days)
    horizon = (asof - timedelta(days=idle)).isoformat()
    act = {str(a).upper() for a in active}
    syms = sorted({str(x).upper() for x in (symbols if symbols is not None else ffseed.fill_universe())})
    skipped = {"not_filled": 0, "active": 0, "recently_active": 0, "older_rows": 0}
    eligible = []
    for sym in syms:
        e = led["symbols"].get(sym)
        if e is None:
            skipped["not_filled"] += 1
            continue
        if sym in act:
            skipped["active"] += 1
            continue
        if e.get("active") and e["active"] > horizon:
            skipped["recently_active"] += 1
            continue
        ft = first_ts(sym)
        if ft is not None and int(ft) < session_start_ts(date.fromisoformat(e["first"])):
            skipped["older_rows"] += 1
            continue
        eligible.append(sym)
    cutoff = session_start_ts(sessions_back(asof, keep))
    deleted = (prune or _prune)(eligible, cutoff) if eligible else 0
    out = {"keep": keep, "cutoff": cutoff, "eligible": len(eligible), "skipped": skipped,
           "protected": len(act), "deleted": deleted}
    log.info("[ffseed-1m] retention %s", out)
    return out
