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

THE POST-MARKET (`eth`, 2026-12-11). The pass above runs from 16:20 ET, so it stores a symbol's post-market only up to
the minute it read it, and "reaches the last regular minute" then called the session done: on 12-08 and 12-09 the
long-tail symbols' 1m stopped at 16:29-16:33 for good, and every reader of this store (the packs, web's local
store behind the edge's fallback) showed no post-market after that. The vendor and bars-api had it all. So once
the extended session has closed (`eth_due_ts`: 20:00 ET, 17:00 on an early close, plus FFSEED_1M_ETH_SETTLE_MIN,
default 10), a pass aims for the session's last EXTENDED minute: a symbol whose regular session is held whole is
read again from the regular close only (`plan`: the post-market, one small call), and is proven for it
(`known_complete(after=...)`) even when the answer is empty (no trade after the close). One whole-market snapshot
first (`snapshot_quiet`) skips every such symbol that has traded nothing since its newest stored minute: most of the
long tail. The reads are paced at FFSEED_1M_ETH_PER_MIN (default 150/min: bars-api's settle reads the same key from
20:30). WHO RUNS IT: the build's own pass (from 20:15), which never holds the build past FFSEED_1M_BUILD_BY_MIN
(21:00 ET) and reads the post-market once an evening (`_eth_tried`); what it leaves, `pass_due` runs after the packs
are out, until the next session's 04:00, never inside a session (the marker says which: `<asof>` or `<asof>/eth`).
A pass with a failed read records no `<asof>/eth` (asked again, at most FFSEED_1M_ETH_MAX_TRIES times a symbol, until
04:00), and the next night starts a symbol from the next session only when the post-market ledger
(ffseed_1m_eth_done.json) says its session's post-market is held whole: anything else heals the next night. When the
build's regular-session pass is not done (the worker down from 16:20), that part runs first with its own deadline
and only the post-market is cut at 21:00. Off: `FFSEED_1M_ETH=0` (the pass then stops at the regular close, as
before); the snapshot alone: `FFSEED_1M_ETH_SNAPSHOT=0`.

THE CATCH-UP (`eth_catchup`, once). The sessions already stored before this: for every universe symbol, ONE read
of the newest REACH_SESSIONS sessions, of which only the post-market minutes are written. Resumable (the symbols
done are kept in <DATA_DIR>/ffseed_1m_eth_catchup.json), bounded by the pass's deadline per run and paced as the
pass, run by the seed loop outside the hours it builds in (`catchup_due`); it moves the long-tail ledger's `first`
back for the symbols the ledger holds. Off: `FFSEED_1M_ETH_CATCHUP=0`.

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


def eth_enabled() -> bool:
    return os.environ.get("FFSEED_1M_ETH", "1").strip() != "0"


def eth_settle_min() -> int:
    return max(0, _int_env("FFSEED_1M_ETH_SETTLE_MIN", 10))


def eth_per_min() -> float:
    """Provider reads a minute for the post-market pass and the catch-up (default 150). They run from 20:10 ET, beside
    bars-api's settle (from 20:30, `bars_live_store._settle_take`: half of that process's 300/min). Each process paces
    itself (`massive._take_token`, 300/min, MASSIVE_RATE_LIMIT_PER_MIN); the key's own ceiling is not in the code
    (massive.py: "tier-gated and unconfirmed", OI-03a), so this pass keeps the worker at the settle's share."""
    try:
        return max(0.0, float(os.environ.get("FFSEED_1M_ETH_PER_MIN", "") or 150))
    except ValueError:
        return 150.0


def snapshot_enabled() -> bool:
    return os.environ.get("FFSEED_1M_ETH_SNAPSHOT", "1").strip() != "0"


def build_by_min() -> int:
    """ET minute of the as-of evening by which the build's own pass gives way to the build (default 21:00)."""
    return _int_env("FFSEED_1M_BUILD_BY_MIN", 21 * 60)


class Pacer:
    """At most `per_min` takes a minute across threads (0: no pacing). Sleeps the caller to its slot."""

    def __init__(self, per_min: float, clock: Callable[[], float] = time.monotonic,
                 sleep: Callable[[float], None] = time.sleep):
        self.step = 60.0 / per_min if per_min and per_min > 0 else 0.0
        self.clock, self.sleep = clock, sleep
        self.next = None
        self.lock = threading.Lock()

    def take(self) -> None:
        if not self.step:
            return
        with self.lock:
            now = self.clock()
            slot = now if self.next is None else max(now, self.next)
            self.next = slot + self.step
        if slot > now:
            self.sleep(slot - now)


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


#: The extended session ends four hours after the regular close: 20:00 ET, 17:00 on an early close (bars_fetch's
#: `_session_window(..., "eth")`, the one session clock the charts serve).
ETH_AFTER_CLOSE_S = 4 * 3600


def eth_close_ts(d: date) -> int:
    """The instant `d`'s extended session ends (20:00 ET, 17:00 on an early close)."""
    return last_rth_minute_ts(d) + 60 + ETH_AFTER_CLOSE_S


def last_eth_minute_ts(d: date) -> int:
    """The start of `d`'s last extended-session minute (19:59, or 16:59 on an early close)."""
    return eth_close_ts(d) - 60


def eth_due_ts(d: date) -> int:
    """From when a pass reads `d`'s post-market whole: its extended close plus the settle minutes."""
    return eth_close_ts(d) + eth_settle_min() * 60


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


def _fetch(sym: str, frm, to: date) -> list:
    """The provider's split-adjusted 1m for [frm, to]: whole ET days from a date `frm`, or from the instant `frm`
    (unix s, an int: the post-market read of `plan`'s eth target); raises on failure."""
    from api.services import bars_fetch
    start = frm.isoformat() if isinstance(frm, date) else str(int(frm) * 1000)
    return bars_fetch._fetch_intraday_range(sym, "1", start, to.isoformat(), raise_errors=True)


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
                   bucket_vol: Callable[[str, int], Tuple[float, float]] = None,
                   after: Optional[float] = None) -> Callable[[str], bool]:
    """`symbol -> bool`: this pass proved the symbol's 1m whole for `asof` (see THE PROOF above). Anything it cannot
    read answers False. `after` (the post-market, `eth_due_ts`): the proving read must also have been taken at or
    after that instant."""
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
            if after is not None and float(e[1]) < float(after):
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


# --------------------------------------------------------------------------------------------
# A QUIET SESSION'S 1m (2026-12-20)
# --------------------------------------------------------------------------------------------
# WHY. `known_complete` proves a symbol's 1m only when the pass's answer holds a bar of the as-of day, and the builder
# calls every other 1m series `stale` (build 20261219T1041Z: 1,280 ext symbols and 94 main ones, plus 292 / 18 with
# no rows), so a thin symbol that did not trade on the as-of day is in no 1m pack while its 5m / 15m / 30m / 60m are
# (the 5m pack's QUIET and THIN DAY rules: 1,398 symbols of the 5m ext pack were not in the 1m ext pack). Every visit
# to one at 1m waited on the network (30 of the 111 "packed at other timeframes" misses of the 12-17 / 12-18 sweeps).
# Yet the pass asked the provider for exactly those symbols after the close, from the day of their newest stored
# minute through the as-of day (`plan`), and the answer said what the 1m is: that day's minutes and nothing after.
# THE QUIET PROOF (`known_quiet`), every part or nothing:
#   - THIS pass, at least SETTLE_S after the as-of session's regular close, asked from the day of the newest stored
#     minute (a day before `asof`), and the answer holds bars of that day and NONE of the as-of day; after the write the
#     store's newest minute IS the answer's (no row the provider does not hold lies beyond it), and the series has not
#     been written since (the store's revision, as `known_complete`). Recorded under the ledger's `quiet`;
#   - the as-of day had no trade the daily counts beyond the thin-day limit (ffseed_intraday `_daily_shares`: no daily
#     bar of the day, or one under FFSEED_THIN_DAY_SHARES shares, the 5m THIN DAY rule's own limit);
#   - the stored 5m (the fill pass's proven series) ends no later than the day the 1m ends on, and the 1m reaches into
#     the 5m's last regular bucket of that day with its volume (`known_complete`'s own cross-check, on that day).
# The builder then packs the symbol's 1m though its last row is an earlier session's (`ffseed.build_tf`, counted
# `quiet`); the manifest keeps saying `proven`. Off: FFSEED_1M_QUIET=0 (nothing recorded is read).

def quiet_enabled() -> bool:
    return os.environ.get("FFSEED_1M_QUIET", "1").strip() != "0"


def _stored_last_ts_5(sym: str) -> Optional[int]:
    from api.services import bars_sqlite
    return bars_sqlite.get_last_ts(sym, "5")


def known_quiet(asof: date, *, rev: Callable[[str], int] = None, ledger: Optional[dict] = None,
                day_tail: Callable[[str, str, date], Optional[int]] = None,
                bucket_vol: Callable[[str, int], Tuple[float, float]] = None,
                last_ts_5: Callable[[str], Optional[int]] = None,
                day_shares: Callable[[str, date], Optional[float]] = None,
                cap: Optional[int] = None) -> Callable[[str, int], bool]:
    """`(symbol, the start of the last regular minute the pack holds) -> bool`: A QUIET SESSION'S 1m (above). Anything it
    cannot read answers False."""
    from api.services import ffseed_intraday
    led = ledger if ledger is not None else load_complete(asof)
    rev = rev or _store_rev
    day_tail = day_tail or _day_tail
    bucket_vol = bucket_vol or _bucket_vol
    last_ts_5 = last_ts_5 or _stored_last_ts_5
    day_shares = day_shares or ffseed_intraday._daily_shares
    limit = ffseed_intraday.thin_day_shares() if cap is None else int(cap)
    on = quiet_enabled()

    def quiet(sym: str, t1: int) -> bool:
        try:
            if not on:
                return False
            s = str(sym).upper()
            e = (led.get("quiet") or {}).get(s)
            if not (isinstance(e, list) and len(e) == 3 and int(e[0]) == int(rev(s))):
                return False
            t1 = int(t1)
            d1 = datetime.fromtimestamp(t1, ffseed.ET).date()
            if d1 >= asof or int(e[2]) < t1:
                return False
            v = day_shares(s, asof)
            if v is None or not (float(v) == 0.0 or float(v) < limit):
                return False
            l5 = last_ts_5(s)
            if l5 is None or datetime.fromtimestamp(int(l5), ffseed.ET).date() > d1:
                return False                              # a 5m bar of a later day: a trade the 1m does not hold
            t5 = day_tail(s, "5", d1)
            if t5 is None or not (int(t5) <= t1 < int(t5) + 300):
                return False                              # the 1m and the 5m do not end in the same bucket
            v5, v1 = bucket_vol(s, int(t5))
            return v1 >= BUCKET_VOL_SHARE * v5
        except Exception:  # noqa: BLE001 - unknown is not complete
            return False

    return quiet


def snapshot_newest(snap: dict, meta: Optional[dict], asof: date) -> Optional[dict]:
    """{app symbol: (newest trade or minute bar start, the minute bar's start or None, its close, its volume), unix s}
    from one whole-market snapshot (`massive.get_full_market_snapshot`), or None when it cannot be trusted: no answer,
    or its newest observation older than a minute before `asof`'s extended close (a delayed or stale snapshot would
    hide the last minutes' trades). `lastTrade` and the minute bar both count: the provider pins some names'
    `lastTrade` to the 16:00 print while the minute bar carries their after-hours trades (`massive._ext_price_for`,
    screener/premarket.py). Two vendor tickers of one app symbol: the newer entry stands."""
    from api.services.vendor_symbols import app_symbol
    newest = (meta or {}).get("data_at_newest")
    if not snap or newest is None or float(newest) < eth_close_ts(asof) - 60:
        return None
    out = {}
    for vt, q in snap.items():
        sym = app_symbol(vt)
        if not sym or not isinstance(q, dict):
            continue
        ts = []
        if isinstance(q.get("last_trade_ns"), int):
            ts.append(q["last_trade_ns"] / 1e9)
        mt = q["min_t_ms"] / 1000.0 if isinstance(q.get("min_t_ms"), int) else None
        if mt is not None:
            ts.append(mt)
        if not ts:
            continue
        e = (max(ts), mt, q.get("min_close"), q.get("min_v"))
        k = sym.upper()
        if k not in out or e[0] > out[k][0]:
            out[k] = e
    return out


def _stored_row(sym: str, ts: int) -> Optional[tuple]:
    """(close, volume) of the stored 1m row AT `ts`, or None."""
    from api.services import bars_sqlite
    rows = bars_sqlite.get_bars_before(sym, "1", 1, int(ts))
    if rows and int(rows[-1][0]) == int(ts):
        return float(rows[-1][4]), float(rows[-1][5])
    return None


def quiet_from(newest: Optional[dict], asof: Optional[date] = None,
               row: Callable[[str, int], Optional[tuple]] = None) -> Optional[Callable[[str, Optional[int]], bool]]:
    """`(symbol, its newest stored minute) -> bool`: the snapshot shows no trade after that minute. Never quiet: a
    symbol it does not name, a minute unknown; a minute at or past `asof`'s last regular minute when the snapshot has
    no minute bar for the symbol (only `lastTrade`, which may be pinned to the close); and a minute bar that IS the
    stored minute but differs from the stored row in close or volume (a minute stored while it was forming)."""
    if newest is None:
        return None
    row = row or _stored_row
    rth_last = last_rth_minute_ts(asof) if asof is not None else None

    def quiet(sym: str, lt: Optional[int]) -> bool:
        e = newest.get(str(sym).upper())
        if e is None or lt is None:
            return False
        t, mt, mc, mv = e
        if t >= int(lt) + 60:
            return False
        if mt is None:
            return rth_last is None or int(lt) < rth_last
        if rth_last is not None and int(lt) >= rth_last and int(mt) < int(lt):
            return False                                  # its minute bar is older than what we hold: it says nothing
        if int(mt) == int(lt):
            r = row(str(sym).upper(), int(lt))
            try:
                if r is None or round(float(mc), 4) != round(float(r[0]), 4) or int(round(float(mv))) != int(round(float(r[1]))):
                    return False
            except (TypeError, ValueError):
                return False
        return True
    return quiet


def snapshot_quiet(asof: date) -> Optional[Callable[[str, Optional[int]], bool]]:
    """The post-market pass's one whole-market snapshot (`snapshot_newest`, `quiet_from`); None when off, failed or
    untrusted (every candidate is then read)."""
    if not snapshot_enabled():
        return None
    try:
        from api.services.massive import _get_client
        c = _get_client()
        snap = c.get_full_market_snapshot() or {}
        q = quiet_from(snapshot_newest(snap, getattr(c, "last_full_snapshot_meta", None), asof), asof)
        log.info("[ffseed-1m] post-market snapshot: %d tickers, %s", len(snap), "used" if q else "NOT used")
        return q
    except Exception as e:  # noqa: BLE001 - no snapshot: read every candidate
        log.info("[ffseed-1m] post-market snapshot failed: %s", type(e).__name__)
        return None


# --------------------------------------------------------------------------------------------
# the post-market ledger: per session, the symbols whose post-market this store holds whole (review of #4752)
# --------------------------------------------------------------------------------------------
# A symbol lands here for a session only when the post-market pass PROVED it (read after the extended close), found
# it already holding the last extended minute, or the snapshot confirmed it quiet. `plan` starts a symbol held to its
# session's regular close from the NEXT session only when it is here; every other one is read again from its own
# session, so a failed or wrongly skipped read heals the next night. Failures are counted per symbol and session: a
# symbol is asked at most FFSEED_1M_ETH_MAX_TRIES times (default 3) by the post-market pass.

_ETH_LEDGER_FILE = "ffseed_1m_eth_done.json"
ETH_LEDGER_KEEP = 8


def eth_max_tries() -> int:
    return max(1, _int_env("FFSEED_1M_ETH_MAX_TRIES", 3))


def _eth_ledger_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _ETH_LEDGER_FILE)


def load_eth_ledger() -> dict:
    """{"v": 1, "sessions": {iso: {"done": [symbols], "failed": {symbol: n}}}}; empty when missing or unreadable."""
    try:
        with open(_eth_ledger_path(), encoding="ascii") as f:
            led = json.load(f)
        if isinstance(led, dict) and led.get("v") == 1 and isinstance(led.get("sessions"), dict):
            return led
    except Exception:  # noqa: BLE001
        pass
    return {"v": 1, "sessions": {}}


def save_eth_ledger(led: dict) -> None:
    try:
        keep = sorted(led["sessions"])[-ETH_LEDGER_KEEP:]
        led["sessions"] = {k: led["sessions"][k] for k in keep}
        tmp = _eth_ledger_path() + ".tmp"
        with open(tmp, "w", encoding="ascii") as f:
            json.dump(led, f, sort_keys=True, separators=(",", ":"))
        os.replace(tmp, _eth_ledger_path())
    except Exception:  # noqa: BLE001
        log.warning("[ffseed-1m] could not write the post-market ledger")


def post_done_from(led: dict) -> Callable[[date, str], bool]:
    """`(session, symbol) -> bool`: the symbol's post-market of that session is held whole (the ledger above)."""
    sets = {k: set(v.get("done") or []) for k, v in led["sessions"].items()}

    def done(d: date, sym: str) -> bool:
        return str(sym).upper() in sets.get(d.isoformat(), ())
    return done


#: LATE REPORTS (ffseed_eth `reread_symbols`): the symbols whose session before `asof` this pass read again, for `asof`
_REREAD_FILE = "ffseed_1m_reread.json"


def _reread_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _REREAD_FILE)


def load_reread(asof: date) -> frozenset:
    """The symbols whose session before `asof` was read again already; empty for another session or when unreadable."""
    try:
        with open(_reread_path(), encoding="ascii") as f:
            st = json.load(f)
        if isinstance(st, dict) and st.get("v") == 1 and st.get("asof") == asof.isoformat():
            return frozenset(str(s) for s in st.get("done") or ())
    except Exception:  # noqa: BLE001
        pass
    return frozenset()


def save_reread(asof: date, done: Iterable[str]) -> None:
    try:
        tmp = _reread_path() + ".tmp"
        with open(tmp, "w", encoding="ascii") as f:
            json.dump({"v": 1, "asof": asof.isoformat(), "done": sorted(done)}, f, separators=(",", ":"))
        os.replace(tmp, _reread_path())
    except Exception:  # noqa: BLE001
        log.warning("[ffseed-1m] could not write the re-read ledger")


def plan(asof: date, symbols: Iterable[str],
         last_ts: Callable[[str], Optional[int]] = _stored_last_ts,
         rth_tail: Optional[Callable[[str], Optional[int]]] = None,
         proven: Optional[Callable[[str], bool]] = None, *, eth: bool = False,
         eth_proven: Optional[Callable[[str], bool]] = None,
         quiet: Optional[Callable[[str, Optional[int]], bool]] = None,
         post_done: Optional[Callable[[date, str], bool]] = None, settled: Optional[set] = None,
         exhausted: Optional[Callable[[str], bool]] = None, reread: Optional[Iterable[str]] = None,
         forced: Optional[set] = None) -> List[Tuple[str, object]]:
    """(symbol, first day to fetch) for every symbol whose stored 1m does not reach `asof`'s last
    regular minute: from the session of its newest stored minute, that one included, and no further back than
    REACH_SESSIONS (a symbol with none: from there).

    `eth` (the extended session has closed, see THE POST-MARKET): the target is `asof`'s last EXTENDED minute. A symbol
    whose regular session is held whole (as above: it reaches the last regular minute, or is `proven`) and whose 1m
    neither reaches that minute nor is `eth_proven` is planned from the regular close: (symbol, that instant in unix s,
    an int), the post-market only, unless `quiet` says it has traded nothing since its newest stored minute (one
    whole-market snapshot, `snapshot_quiet`). Every other symbol is planned exactly as without `eth`.

    A symbol whose newest stored minute reaches its own session's last regular minute is fetched from the NEXT session
    (review of #4724) only when `post_done` says that session's post-market is held whole too (the post-market ledger);
    otherwise from that session again, so a post-market read that failed or was wrongly skipped heals the next night.
    `settled` (eth): collects the symbols found whole through the post-market; `exhausted` (eth): a symbol asked
    FFSEED_1M_ETH_MAX_TRIES times for `asof` already is not asked again by this pass.

    ⚰️ (2026-12-10) It was "from `asof` when the store reaches into the session before it, else from that session". A
    session the store held only the START of (a member's read at 11:00) counted as held, and a symbol the pass missed two
    nights running got the last two sessions and never the ones between: 909 of the 11,677 symbols in the 1m packs built
    on 12-09 lacked minutes, nearly all of 12-01 to 12-03, the last nights the pass was cut short.

    `rth_tail` (the build's pass gives it): a stored AFTER-HOURS bar is not the last regular minute. A symbol whose
    newest row is later than that minute is planned too unless its regular session ends on it (review of #3951: a
    thin symbol with one post-market print was never asked for, so never proven). `proven`: a symbol the pass already
    proved whole for `asof` (`known_complete`) is not asked again.

    `reread` (not with `eth`; LATE REPORTS, ffseed_eth `reread_symbols`): these symbols' session before `asof` is read
    again. One planned anyway starts no later than that session (the same call); one held whole is planned from it, AFTER
    every other symbol (a pass its deadline cuts leaves only these), and collected in `forced`."""
    again = frozenset(str(s).upper() for s in (reread or ())) if not eth else frozenset()
    prev = prev_session(asof)
    extra = []
    need = last_rth_minute_ts(asof)
    need_eth = last_eth_minute_ts(asof)
    close = rth_close_ts(asof)
    floor = sessions_back(asof, REACH_SESSIONS)
    out = []
    for sym in symbols:
        lt = last_ts(sym)
        rth_whole = (lt is not None and int(lt) >= need
                     and (int(lt) == need or rth_tail is None or rth_tail(sym) == need))
        if not rth_whole and proven is not None and proven(sym):
            rth_whole = True
        if rth_whole:
            if not eth:
                if str(sym).upper() in again:
                    extra.append((sym, prev))             # the late reports of the session before: one read
                    if forced is not None:
                        forced.add(str(sym).upper())
                continue
            if ((lt is not None and int(lt) >= need_eth)  # it holds the last extended minute: nothing after it
                    or (eth_proven is not None and eth_proven(sym))
                    or (quiet is not None and quiet(sym, lt))):   # no trade after its newest stored minute
                if settled is not None:
                    settled.add(str(sym).upper())
                continue
            if exhausted is not None and exhausted(sym):
                continue
            out.append((sym, close))                      # the post-market only
            continue
        if eth and exhausted is not None and exhausted(sym):
            continue
        if lt is None:
            day = floor
        else:
            day = datetime.fromtimestamp(int(lt), ffseed.ET).date()
            if int(lt) >= last_rth_minute_ts(day) and post_done is not None and post_done(day, sym):
                day = ffseed.next_session(day)            # that session is held whole, post-market too: the next one
        day = min(asof, max(floor, day))
        if str(sym).upper() in again and prev < day:
            day = prev                                    # the late reports of the session before, in the same call
        out.append((sym, day))
    return out + extra


# --------------------------------------------------------------------------------------------
# THE EXTENDED PACKS' SYMBOLS FIRST (2026-12-12)
# --------------------------------------------------------------------------------------------
# The extended 1m pack holds a symbol only when its newest minutes hold every trade of the proven 5m (`ffseed_eth`, THE 1m),
# the post-market included, and it is refused under 1,000 symbols. It was refused both nights it was built: 378 symbols
# (as-of 12-10, before this pass read the post-market at all) and 822 of 1,482 (as-of 12-11, build 20261212T0400Z).
# On 12-11 the build's own post-market pass ran 20:43-21:00 ET (FFSEED_1M_BUILD_BY_MIN) and read 2,252 of 12,443 symbols
# (not_reached 10,191) in the fill order, the device universe ALPHABETICALLY: the extended packs' 1,500 most traded are
# spread through it, so only those early in the alphabet had their post-market before the packs (822 / 1,482 = 55%,
# near the share of the ~3,600 device symbols that pass reached), the rest only in the passes after the packs
# (04:31-06:19Z, then `post_whole` 13,508). The extended packs were not built again that session.
# So a post-market pass reads the extended packs' symbols first (most traded first), then the rest in the fill order:
# the build's bounded pass spends its minutes on the rows the extended 1m pack is built from (~1,500 reads at 150/min,
# about 10 minutes), and what it cannot reach, the pass after the packs reaches first (`ffseed_eth.rebuild_due` then
# builds the extended packs again, once that session's post-market is whole for them: `post_market_whole`).

def eth_first(symbols: Iterable[str], first: Iterable[str]) -> List[str]:
    """`symbols` with those named in `first` moved to the front, in `first`'s order; the rest keep theirs."""
    syms = list(symbols)
    have = {str(s).upper(): s for s in syms}
    lead, seen = [], set()
    for s in first:
        k = str(s).upper()
        if k in have and k not in seen:
            lead.append(have[k])
            seen.add(k)
    return lead + [s for s in syms if str(s).upper() not in seen]


def post_market_whole(asof: date, symbols: Iterable[str], ledger: Optional[dict] = None) -> bool:
    """Has the post-market pass finished with every one of `symbols` for `asof`? True when the session's complete
    post-market pass is recorded (`eth_marker`), or when each symbol is held whole through the post-market (the
    post-market ledger's `done`) or was asked FFSEED_1M_ETH_MAX_TRIES times already (asking again cannot change it).
    False for an empty `symbols` (nothing to say)."""
    if read_pass_marker() == eth_marker(asof):
        return True
    syms = [str(s).upper() for s in symbols]
    if not syms:
        return False
    sess = (ledger if ledger is not None else load_eth_ledger())["sessions"].get(asof.isoformat()) or {}
    done = set(sess.get("done") or ())
    failed = sess.get("failed") or {}
    return all(s in done or int(failed.get(s, 0)) >= eth_max_tries() for s in syms)


def backfill(asof: date, symbols: Optional[Iterable[str]] = None, *,
             fetch: Callable[[str, date, date], list] = None,
             store: Callable[[str, list, float], int] = None,
             last_ts: Callable[[str], Optional[int]] = None,
             n_workers: Optional[int] = None, deadline: Optional[float] = None,
             clock: Callable[[], float] = time.monotonic,
             rev: Callable[[str], int] = None,
             rth_tail: Optional[Callable[[str], Optional[int]]] = None,
             proven: Optional[Callable[[str], bool]] = None, eth: bool = False,
             eth_proven: Optional[Callable[[str], bool]] = None,
             quiet: Optional[Callable[[str, Optional[int]], bool]] = None,
             per_min: Optional[float] = None, reread: Optional[Iterable[str]] = None,
             first: Optional[Iterable[str]] = None) -> dict:
    """Fetch and store 1m for every universe symbol the store lacks for `asof` (with `eth`: through its last
    extended minute, see THE POST-MARKET). Never raises for a symbol (each failure is counted); returns the pass's
    stats. `per_min`: the most provider reads a minute (default: `eth_per_min()` for a post-market pass, else none).
    `reread` (not with `eth`): symbols whose session before `asof` is read again, once a session (`plan`; the ledger
    `_REREAD_FILE`). A read only for that is paced at `eth_per_min()`, never fills the long-tail ledger (its 1m is the
    prewarm's), and one its deadline cuts is counted `reread_not_reached`, never `not_reached` (it holds no marker).
    `first` (with `eth`; default: the extended packs' symbols, `ffseed_eth.pack_symbols`): read before every other
    symbol (THE EXTENDED PACKS' SYMBOLS FIRST, above)."""
    t0 = clock()                                      # the deadline counts from the CALL: the snapshot and the universe's
    fetch = fetch or _fetch                           # read (27 to 130 s on the worker) included
    store = store or _store
    if last_ts is None:                               # the real store: the regular-session tail and the proofs held
        rth_tail = rth_tail or (lambda sym: _day_tail(sym, "1", asof))
        proven = proven or known_complete(asof)
        if eth:
            eth_proven = eth_proven or known_complete(asof, after=eth_due_ts(asof))
            quiet = quiet or snapshot_quiet(asof)
    last_ts = last_ts or _stored_last_ts
    # the device universe first, the ext symbols after it (ffseed.main_first): `plan` keeps this order and the
    # workers take it in order, so a pass cut short by its deadline leaves only ext symbols for the next one
    syms = list(symbols) if symbols is not None else ffseed.main_first(ffseed.fill_universe())
    if eth:
        if first is None and symbols is None:
            from api.services import ffseed_eth
            first = ffseed_eth.pack_symbols(asof)
        syms = eth_first(syms, first or ())
    n_quiet = [0]

    def counted_quiet(sym, lt):
        q = quiet(sym, lt)
        if q:
            n_quiet[0] += 1
        return q
    eled = load_eth_ledger()                          # the post-market ledger (review of #4752)
    sess = eled["sessions"].get(asof.isoformat()) or {}
    tries = {str(k).upper(): int(v) for k, v in (sess.get("failed") or {}).items()}
    whole: set = set()                                # eth: symbols whose post-market of `asof` is held whole
    failed_now: dict = {}
    rdone = load_reread(asof)
    again = frozenset() if eth else frozenset(str(s).upper() for s in (reread or ())) - rdone
    forced: set = set()
    todo = plan(asof, syms, last_ts, rth_tail, proven, eth=eth, eth_proven=eth_proven,
                quiet=counted_quiet if quiet is not None else None, post_done=post_done_from(eled),
                settled=whole if eth else None,
                exhausted=(lambda s_: tries.get(str(s_).upper(), 0) >= eth_max_tries()) if eth else None,
                reread=again, forced=forced)
    pace = Pacer(eth_per_min() if (per_min is None and eth) else (per_min or 0))
    rpace = Pacer(eth_per_min())                      # the reads made only for the late reports
    prev = prev_session(asof)
    reread_now: set = set()
    stop_at = t0 + (deadline if deadline is not None else deadline_s())
    stats = {"asof": asof.isoformat(), "symbols": len(syms), "current": len(syms) - len(todo),
             "todo": len(todo), "fetched": 0, "rows": 0, "empty": 0, "failed": 0,
             "not_reached": 0, "secs": 0.0, "eth": bool(eth),
             "post_only": sum(1 for _s, f in todo if not isinstance(f, date)), "quiet": n_quiet[0],
             "snapshot": quiet is not None, "reread": 0, "reread_forced": len(forced), "reread_not_reached": 0}
    lock = threading.Lock()
    fills: dict = {}
    rev = rev or _store_rev
    proved: dict = {}
    quiet_proved: dict = {}                           # A QUIET SESSION'S 1m (above): [revision, check instant, tail]
    settled = rth_close_ts(asof) + SETTLE_S
    day_lo = int(datetime(asof.year, asof.month, asof.day, tzinfo=ffseed.ET).timestamp())

    def one(item):
        sym, frm = item
        post = not isinstance(frm, date)              # `plan`'s post-market read: the regular session is held whole
        only_reread = str(sym).upper() in forced      # read for the late reports alone (`plan`'s `forced`)
        if clock() > stop_at:
            with lock:
                stats["reread_not_reached" if only_reread else "not_reached"] += 1
            return
        try:
            pace.take()
            if only_reread:
                rpace.take()
            checked = time.time()
            # a read for the late reports alone ends at that session: `asof` is held whole already (its rows would be
            # ~1,000 a symbol rewritten unchanged)
            rows = fetch(sym, frm, prev if only_reread else asof)
            n = store(sym, rows, checked) if rows else 0
            with lock:
                stats["fetched"] += 1
                stats["rows"] += int(n or 0)
                if not rows:
                    stats["empty"] += 1
                elif n and not post and not only_reread:
                    fills[sym] = frm        # a post-market read fills nothing older than the ledger's `first`
                if not post and str(sym).upper() in again and frm <= prev:
                    reread_now.add(str(sym).upper())
            # the proof (see THE PROOF): asked after the regular close had settled, the answer holds the as-of day.
            # A post-market read asked after the extended close proves the session whole with no rows at all: an
            # empty answer there is "no trade after the close", and the regular session was held whole before it.
            if eth and checked >= eth_due_ts(asof) and (n or not rows):
                with lock:
                    whole.add(str(sym).upper())       # read whole after the extended close, the post-market included
            if post and checked >= eth_due_ts(asof) and (n or not rows):
                try:
                    r = int(rev(sym))
                    with lock:
                        proved[str(sym).upper()] = [r, float(checked)]
                except Exception:  # noqa: BLE001 - a revision that cannot be read proves nothing
                    pass
            elif n and checked >= settled and any(int(b["t"]) >= day_lo for b in rows):
                try:
                    r = int(rev(sym))
                    with lock:
                        proved[str(sym).upper()] = [r, float(checked)]
                except Exception:  # noqa: BLE001 - a revision that cannot be read proves nothing
                    pass
            elif (rows and not post and not only_reread and checked >= settled and isinstance(frm, date) and frm < asof
                  and not any(int(b["t"]) >= day_lo for b in rows)
                  and any(datetime.fromtimestamp(int(b["t"]), ffseed.ET).date() == frm for b in rows)):
                # A QUIET SESSION'S 1m (above): the answer holds the asked day and nothing of the as-of day
                try:
                    tail = max(int(b["t"]) for b in rows)
                    lt = last_ts(sym)
                    if lt is not None and int(lt) == tail:
                        r = int(rev(sym))
                        with lock:
                            quiet_proved[str(sym).upper()] = [r, float(checked), tail]
                except Exception:  # noqa: BLE001 - a revision that cannot be read proves nothing
                    pass
        except Exception as e:  # noqa: BLE001 - one symbol never stops the pass
            log.info("[ffseed-1m] %s failed: %s", sym, type(e).__name__)
            with lock:
                stats["failed"] += 1
                if eth:
                    failed_now[str(sym).upper()] = failed_now.get(str(sym).upper(), 0) + 1

    with ThreadPoolExecutor(max_workers=n_workers or workers(), thread_name_prefix="ffseed-1m") as ex:
        list(ex.map(one, todo))
    if proved or quiet_proved:
        done = load_complete(asof)
        done["symbols"].update(proved)
        if quiet_proved:
            q = done.get("quiet")
            done["quiet"] = {**(q if isinstance(q, dict) else {}), **quiet_proved}
        save_complete(done)
    stats["proved"] = len(proved)
    stats["proved_quiet"] = len(quiet_proved)
    if eth and (whole or failed_now):
        eled = load_eth_ledger()
        e = eled["sessions"].setdefault(asof.isoformat(), {"done": [], "failed": {}})
        e["done"] = sorted(set(e.get("done") or []) | whole)
        f = e.setdefault("failed", {})
        for k, v in failed_now.items():
            f[k] = int(f.get(k, 0)) + v
        save_eth_ledger(eled)
    stats["post_whole"] = len(whole)
    if reread_now:
        save_reread(asof, rdone | reread_now)
    stats["reread"] = len(reread_now)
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


def eth_marker(asof: date) -> str:
    """The pass marker of a session whose post-market pass is complete (THE POST-MARKET)."""
    return asof.isoformat() + "/eth"


def eth_phase(asof: date, now: Optional[datetime] = None) -> bool:
    """A pass for `asof` run at `now` may aim for its last extended minute: the extended session has closed, and the
    next session has not begun (04:00 ET): a night it missed is the catch-up's, never a pass inside the next session."""
    ts = (now or datetime.now(ffseed.ET)).timestamp()
    return eth_enabled() and eth_due_ts(asof) <= ts < session_start_ts(ffseed.next_session(asof))


def _published(asof: date) -> bool:
    try:
        return int(ffseed._read_marker() or 0) >= int(asof.strftime("%Y%m%d"))
    except Exception:  # noqa: BLE001
        return False


_ETH_TRIED_FILE = ".last_ffseed_1m_eth_tried"


def _eth_tried() -> str:
    try:
        with open(os.path.join(os.environ.get("DATA_DIR", "/data"), _ETH_TRIED_FILE), encoding="ascii") as f:
            return f.read().strip()
    except Exception:  # noqa: BLE001
        return ""


def _note_eth_tried(asof: date) -> None:
    try:
        p = os.path.join(os.environ.get("DATA_DIR", "/data"), _ETH_TRIED_FILE)
        with open(p + ".tmp", "w", encoding="ascii") as f:
            f.write(asof.isoformat())
        os.replace(p + ".tmp", p)
    except Exception:  # noqa: BLE001
        pass


def pass_due(now: Optional[datetime] = None) -> Optional[date]:
    """The session whose pass should run now: the newest session closed at least `after_close_min()`
    into its day, when no COMPLETE pass for it is recorded (from its extended close to the next session's 04:00: no
    complete post-market pass, `eth_marker`). None otherwise (or when the pass is off)."""
    if not backfill_enabled():
        return None
    now = now or datetime.now(ffseed.ET)
    target = ffseed.last_closed_session(now, after_min=after_close_min())
    marker = read_pass_marker()
    if marker == eth_marker(target):
        return None
    if marker == target.isoformat():
        # the post-market pass outside the build: once the session's packs are out (the build's own pass is the
        # evening's), until the next session's 04:00 (`eth_phase`)
        if not (eth_phase(target, now) and _published(target)):
            return None
    return target


def _record(asof: date, eth: bool, st: dict) -> None:
    """The pass marker after one `backfill`: nothing while any symbol was not reached; a post-market pass only when
    no read failed either (each failure is asked again until 04:00, at most FFSEED_1M_ETH_MAX_TRIES times a symbol:
    `plan`'s `exhausted`); never undoing a complete post-market pass."""
    if st.get("not_reached"):
        return
    if eth:
        if not st.get("failed"):
            _write_pass_marker(eth_marker(asof))
    elif read_pass_marker() != eth_marker(asof):
        _write_pass_marker(asof.isoformat())


def run_pass(asof: date, now: Optional[datetime] = None, build: bool = False, **kw) -> dict:
    """`backfill(asof)`, recorded by `_record`.

    Through the post-market (`eth`) when `eth_phase` and either this is the build's own pass or the session's packs
    are out. The BUILD's pass (`build`) never holds the build past FFSEED_1M_BUILD_BY_MIN (21:00 ET) on the as-of
    evening, but only the post-market is cut for it: when the regular-session pass for `asof` is not done (the worker
    was down from 16:20, a deploy, a crash), that part runs first with its own deadline, and the post-market gets what
    is left before 21:00. A post-market pass already tried for `asof` (`_eth_tried`: cut short) is not repeated by the
    build; what is left follows the build (`pass_due`, until 04:00)."""
    now = now or datetime.now(ffseed.ET)
    eth = eth_phase(asof, now) and (build or _published(asof))
    if build and eth and _eth_tried() == asof.isoformat():
        eth = False
    capped = build and now.date() == asof and "deadline" not in kw
    if capped:
        by = datetime(asof.year, asof.month, asof.day, tzinfo=ffseed.ET).timestamp() + build_by_min() * 60
        left = by - now.timestamp()
        if read_pass_marker() not in (asof.isoformat(), eth_marker(asof)):
            t0 = time.monotonic()
            st = backfill(asof, eth=False, **kw)          # the regular session first, uncapped
            _record(asof, False, st)
            left -= time.monotonic() - t0
            if not eth or st.get("not_reached") or left <= 0:
                return st                                 # the post-market follows the build
        kw["deadline"] = max(0.0, min(float(deadline_s()), left))
    if eth:
        _note_eth_tried(asof)
    elif not build and "reread" not in kw:
        # LATE REPORTS: in the post-close pass only (16:20 ET on), never in the build's own (the 21:00 ET bound)
        from api.services import ffseed_eth
        kw["reread"] = ffseed_eth.reread_symbols(asof)
    st = backfill(asof, eth=eth, **kw)
    _record(asof, eth, st)
    return st


# --------------------------------------------------------------------------------------------
# the catch-up: the post-market of the sessions stored before the post-market pass existed (once)
# --------------------------------------------------------------------------------------------

_CATCHUP_FILE = "ffseed_1m_eth_catchup.json"


def catchup_enabled() -> bool:
    return os.environ.get("FFSEED_1M_ETH_CATCHUP", "1").strip() != "0"


def _catchup_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _CATCHUP_FILE)


def load_catchup() -> dict:
    """{"v": 1, "asof": the newest session of the window, "done": [symbols], "complete": bool}; empty when missing or
    unreadable (the catch-up then starts over: it only ever rewrites the vendor's own post-market rows)."""
    try:
        with open(_catchup_path(), encoding="ascii") as f:
            st = json.load(f)
        if isinstance(st, dict) and st.get("v") == 1 and isinstance(st.get("done"), list):
            return st
    except Exception:  # noqa: BLE001
        pass
    return {"v": 1, "asof": None, "done": [], "complete": False}


def save_catchup(st: dict) -> None:
    try:
        tmp = _catchup_path() + ".tmp"
        with open(tmp, "w", encoding="ascii") as f:
            json.dump(st, f, sort_keys=True, separators=(",", ":"))
        os.replace(tmp, _catchup_path())
    except Exception:  # noqa: BLE001
        log.warning("[ffseed-1m] could not write the post-market catch-up state")


def post_market_rows(rows: Iterable[dict]) -> list:
    """The rows whose minute lies in its own ET session's post-market: from the regular close to the extended close."""
    out, bounds = [], {}
    for b in rows:
        t = int(b["t"])
        d = datetime.fromtimestamp(t, ffseed.ET).date()
        if d not in bounds:
            bounds[d] = (rth_close_ts(d), eth_close_ts(d)) if ffseed.is_trading_day(d) else None
        lim = bounds[d]
        if lim is not None and lim[0] <= t < lim[1]:
            out.append(b)
    return out


def catchup_due(now: Optional[datetime] = None) -> Optional[date]:
    """The newest session of the catch-up's window when a run is due now, else None: on, not complete, the newest
    closed session's post-market pass already complete (it owns that session's own post-market), and outside the
    hours the seed loop has other work (a trading day's 04:00 to the build, `ffseed.BUILD_AFTER_MIN`)."""
    if not (backfill_enabled() and eth_enabled() and catchup_enabled()):
        return None
    now = now or datetime.now(ffseed.ET)
    st = load_catchup()
    if st.get("complete"):
        return None
    m = now.hour * 60 + now.minute
    if ffseed.is_trading_day(now.date()) and 4 * 60 <= m < ffseed.BUILD_AFTER_MIN:
        return None
    asof = ffseed.last_closed_session(now, after_min=after_close_min())
    if read_pass_marker() != eth_marker(asof):
        return None
    return date.fromisoformat(st["asof"]) if st.get("asof") else asof


def eth_catchup(asof: date, symbols: Optional[Iterable[str]] = None, *,
                fetch: Callable[[str, date, date], list] = None,
                store: Callable[[str, list, float], int] = None,
                n_workers: Optional[int] = None, deadline: Optional[float] = None,
                clock: Callable[[], float] = time.monotonic, per_min: Optional[float] = None,
                stored_open: Callable[[str, str, int], Optional[float]] = None,
                split_listed: Callable[[str, date, date], bool] = None) -> dict:
    """ONE read per universe symbol of the REACH_SESSIONS sessions ending at `asof`; only its post-market rows are
    written (`post_market_rows`). Symbols done are kept across runs (a run past its deadline leaves the rest for the
    next one, a failed symbol is asked again by it); `complete` once a run asked every symbol left. Never raises for a
    symbol. Paced at `eth_per_min()`.

    THE LEDGER: a symbol the long-tail ledger already holds gets its `first` moved back to the oldest session written
    here, so the retention still trims it (it skips a symbol holding 1m older than `first` as rows it did not write).
    A symbol the ledger does not hold is not added: its 1m is someone else's (the prewarm's), never trimmed."""
    fetch = fetch or _fetch
    store = store or _store
    st = load_catchup()
    if st.get("asof") != asof.isoformat():
        st = {"v": 1, "asof": asof.isoformat(), "done": [], "complete": False}
    done = set(st["done"])
    syms = list(symbols) if symbols is not None else ffseed.main_first(ffseed.fill_universe())
    todo = [s for s in syms if str(s).upper() not in done]
    frm = sessions_back(asof, REACH_SESSIONS)
    t0 = clock()
    stop_at = t0 + (deadline if deadline is not None else deadline_s())
    stats = {"asof": asof.isoformat(), "from": frm.isoformat(), "symbols": len(syms), "todo": len(todo),
             "fetched": 0, "rows": 0, "failed": 0, "basis": 0, "sessions_refused": 0, "not_reached": 0, "secs": 0.0}
    lock = threading.Lock()
    pace = Pacer(eth_per_min() if per_min is None else per_min)
    oldest: dict = {}
    from api.services import ffseed_intraday     # (the one price-basis rule: ffseed_intraday THE PRICE BASIS)
    split_listed = split_listed or ffseed_intraday.split_in_window

    def one(sym):
        if clock() > stop_at:
            with lock:
                stats["not_reached"] += 1
            return
        try:
            # (2026-12-11) a listed split inside the window, or a session whose regular rows the store holds on another
            # price basis: never post-market rows on the vendor's basis beside them (ffseed_intraday THE PRICE BASIS)
            if split_listed(sym, frm, asof):
                with lock:
                    stats["basis"] += 1
                    done.add(str(sym).upper())
                return
            pace.take()
            checked = time.time()
            answer = fetch(sym, frm, asof)
            rows, refused = ffseed_intraday.agreeing_post_market(sym, "1", answer, stored_open)
            n = store(sym, rows, checked) if rows else 0
            with lock:
                stats["sessions_refused"] += refused
                stats["fetched"] += 1
                stats["rows"] += int(n or 0)
                done.add(str(sym).upper())
                if n:
                    oldest[str(sym).upper()] = datetime.fromtimestamp(min(int(b["t"]) for b in rows), ffseed.ET).date()
        except Exception as e:  # noqa: BLE001 - one symbol never stops the run; it is asked again next run
            log.info("[ffseed-1m] catch-up %s failed: %s", sym, type(e).__name__)
            with lock:
                stats["failed"] += 1

    with ThreadPoolExecutor(max_workers=n_workers or workers(), thread_name_prefix="ffseed-1m-eth") as ex:
        list(ex.map(one, todo))
    st["done"] = sorted(done)
    st["complete"] = not stats["not_reached"]        # every symbol asked once (a failure is logged, not chased)
    save_catchup(st)
    if oldest:
        led = load_ledger()
        moved = 0
        for sym, d in oldest.items():
            e = led["symbols"].get(sym)
            if e is not None and d.isoformat() < e.get("first", d.isoformat()):
                e["first"] = d.isoformat()
                moved += 1
        if moved:
            save_ledger(led)
        stats["ledger_moved"] = moved
    stats["complete"] = st["complete"]
    stats["secs"] = round(clock() - t0, 1)
    log.info("[ffseed-1m] post-market catch-up %s", stats)
    return stats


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
