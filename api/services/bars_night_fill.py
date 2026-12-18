"""THE NIGHT FILL (2026-12-10): the bars the live feed lost are found at night, not when a member opens the ticker.

The universe feed writes every ticker's 5m rows, but the nightly settle re-reads only the tickers the tier COVERS
(`bars_live_store._covered5`: inside cap_universe, and their gap already repaired since the last socket change). A
ticker whose gap was never repaired, and every ticker outside cap_universe, was in no nightly pass: on 2026-12-09 the
10:20 ET candle was still missing at 22:47 ET for tickers nobody had opened.

⛔ FILL-ONLY (owner's review of #4512). It deletes nothing and overwrites nothing: it INSERTS bars the store lacks.
  * the last SESSIONS trading sessions, the settled one included, and no more;
  * only from a PROVEN answer: Massive's 5m over those sessions, every page status OK and every page read
    (`vendor_minutes.vendor_minute_bars`, the one rule), and only for a session that answer holds bars of. An
    error, an empty or a partial answer changes nothing, and a session it does not hold is left alone: nothing is ever
    concluded from silence;
  * a 15m / 30m / 60m bar is inserted only where its whole bucket is missing, in a series the store already holds. A
    bar that exists, right or wrong, is left for the paths that own it.
⛔ SKIPPED WHOLE: a ticker with a split executed since the window began (one whole-market read, `fetch_confirmed_splits_
strict`; unreadable: the night does not run), with a published correction or a repaired spike in the window, or whose
stored bars do not agree with the answer (at least one shared bar, and 9 in 10 of the shared closes within 0.5%).
UNDO: every bar is logged in `night_fill_log` before it is written; `undo(night)` removes the ones still as written.
BOUNDED: MAX_ROWS inserts a night; BREAKER consecutive vendor errors stop it; a night with a failed call is never done
(asked again RETRY_S later, at most MAX_ATTEMPTS times); the settle's own vendor pace; the leader only; only between
the settle and the next session's 04:00.

ONE SWITCH: BARS_NIGHT_FILL = "0" (default, off) | "dry" (reads, counts and logs; writes nothing) | "1".
THE PACKS need no second pass: the worker's nightly pass (`ffseed_intraday`) already rewrites the as-of session whole.
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from datetime import date, datetime, timedelta
from typing import Optional
from zoneinfo import ZoneInfo

from api.services import bars_cpu_pin as _cpu_pin

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

SESSIONS = 7
WORKERS = 4
MAX_ROWS = max(1, int(os.environ.get("BARS_NIGHT_FILL_MAX_ROWS", "20000")))
BREAKER = 10
RETRY_S = 1800.0
MAX_ATTEMPTS = 4
#: the stored bars agree with the answer: the share of shared closes, and how near
AGREE_SHARE, AGREE_TOL = 0.9, 0.005
DERIVED_TFS = ("15", "30", "60")
_STATE_FILE = "live_night_fill.json"
_LOG_DDL = ("CREATE TABLE IF NOT EXISTS night_fill_log (night INTEGER NOT NULL, ticker TEXT NOT NULL, tf TEXT NOT NULL, "
            "ts INTEGER NOT NULL, o REAL, h REAL, l REAL, c REAL, v INTEGER, at REAL NOT NULL, undone REAL, "
            "PRIMARY KEY (night, ticker, tf, ts)) WITHOUT ROWID")
_COUNTS = ("tickers", "resumed", "read", "empty", "failed", "skipped_split", "skipped_correction", "skipped_basis",
           "filled_tickers", "rows_5", "rows_derived")
_state: dict = {"running": False, "night": None, "ended": None, **{k: 0 for k in _COUNTS}}
_lock = threading.Lock()


def mode() -> str:
    """"off" | "dry" | "on"."""
    v = os.environ.get("BARS_NIGHT_FILL", "0").strip().lower()
    return "on" if v in ("1", "on", "true", "yes") else "dry" if v == "dry" else "off"


def _bls():
    from api.services import bars_live_store
    return bars_live_store


# ---- the window -------------------------------------------------------------------------------------------------

def _noon(ymd: int) -> datetime:
    return datetime(ymd // 10000, ymd // 100 % 100, ymd % 100, 12, tzinfo=_ET)


def windows(ymd: int) -> list:
    """[(start, end) of the extended session] of the SESSIONS trading days ending with `ymd`, oldest first."""
    from api.services import bars_fetch
    out, d = [], _noon(ymd)
    while len(out) < SESSIONS:
        if bars_fetch._is_trading_day_ymd(d):
            out.append(tuple(int(x) for x in bars_fetch._session_window(d, "eth")))
        d -= timedelta(days=1)
    return out[::-1]


# ---- the vendor, proven -----------------------------------------------------------------------------------------

def read_proven(sym: str, lo: int, hi: int, minutes: int = 5, take=None) -> list:
    """Massive's `minutes`-minute bars of [lo, hi) as store rows (`take()` before each page), PROVEN complete: raises on
    anything else (a page not OK, pages left, an empty answer that does not say so). [] is its own clean "nothing"."""
    from urllib.parse import urlencode

    from api.services import bars_fetch
    from api.services.vendor_minutes import vendor_minute_bars
    bars_fetch._roles.leader_only("provider fetch")
    client = bars_fetch._get_client()

    def get(path, params):
        if take is not None:
            take()
        five = path.replace("/range/1/minute/", f"/range/{int(minutes)}/minute/")
        return client._get(f"{bars_fetch._REST_BASE}{five}?{urlencode(params)}&apiKey={client._api_key}")

    def get_next(url):
        if take is not None:
            take()
        return client._get(f"{url}{'&' if '?' in url else '?'}apiKey={client._api_key}")
    raw = vendor_minute_bars(get, get_next, bars_fetch.to_polygon_symbol(sym), lo * 1000, hi * 1000 - 1)
    rows = [bars_fetch._massive_bar_row(b) for b in raw]
    if any(r is None for r in rows):
        raise ValueError(f"{sym}: a bar that cannot be read")         # a partial answer proves nothing
    return [r for r in rows if lo <= r["t"] < hi]


def split_names(first: date) -> Optional[set]:
    """The vendor spellings of every stock with a split executed since `first` (or due tomorrow), or None: unreadable."""
    from api.services.reference_corp_actions import fetch_confirmed_splits_strict
    try:
        to = datetime.now(_ET).date() + timedelta(days=1)
        return {r["ticker"] for r in fetch_confirmed_splits_strict(first.isoformat(), to.isoformat(), timeout=15.0)}
    except Exception as e:  # noqa: BLE001 - unreadable is not "none"
        _log.warning("[night-fill] the split list could not be read: %s", type(e).__name__)
        return None


# ---- one ticker -------------------------------------------------------------------------------------------------

def _corrected(sym: str, first: date, lo: int, hi: int) -> bool:
    """Does `sym` carry a published correction dated in the window, or a repaired spike in it?"""
    from api.services import bars_corrections, spike_repair
    idx = bars_corrections._index(sym) or {}
    if any(str(d)[:10] >= first.isoformat() for by_day in idx.values() for d in by_day):
        return True
    return bool(spike_repair.repaired_keys(sym, "5", lo, hi))


def agrees(stored: dict, vendor: dict) -> bool:
    """The stored 5m bars are on the answer's price basis: at least one shared bar, AGREE_SHARE of them within AGREE_TOL.
    A stored row with no close (a NaN stored as NULL: `bars_vendor_check._priced`) has no vote."""
    shared = [t for t in stored if t in vendor and stored[t][4] is not None]
    near = sum(1 for t in shared if abs(float(stored[t][4]) - vendor[t]["c"]) <= AGREE_TOL * max(vendor[t]["c"], 0.01))
    return bool(shared) and near >= AGREE_SHARE * len(shared)


def missing(sym: str, wins: list, got: list) -> dict:
    """{tf: [bars to insert]}: the bars of the proven answer `got` the store lacks, session by session. READ-ONLY."""
    from api.services import bars_fetch, extended_session
    bls = _bls()
    lo, hi = wins[0][0], wins[-1][1]
    stored = {tf: bls._stored_rows(sym, tf, lo, hi) for tf in ("5",) + DERIVED_TFS}
    out: dict = {tf: [] for tf in stored}
    for a, b in wins:
        day = [x for x in got if a <= x["t"] < b and extended_session.inside(x["t"])]
        if not day:
            continue                                    # a session the answer does not hold: nothing is said of it
        out["5"] += [x for x in day if x["t"] not in stored["5"]]
        fifteen = bars_fetch._resample_derived("15", day)
        for tf, rows in (("15", fifteen), ("30", bars_fetch._resample_derived("30", fifteen)),
                         ("60", bars_fetch._resample_derived("60", fifteen))):
            if stored[tf]:                              # (a series this store does not hold is not started here)
                out[tf] += [x for x in rows if x["t"] not in stored[tf]]
    return {tf: rows for tf, rows in out.items() if rows}


def _write(sym: str, night: int, rows: dict, checked: float) -> None:
    """Log, then insert (INSERT OR IGNORE: a bar that landed meanwhile wins). Nothing unlogged is ever written. Each bar
    is logged AS STORED (`bars_sqlite.stored_image`, the grain): `undo` removes a row only while it equals the log."""
    from api.services import bars_sqlite
    now = time.time()
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        try:
            c.execute(_LOG_DDL)
            c.executemany("INSERT OR IGNORE INTO night_fill_log VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)",
                          [(night, sym, tf, b["t"], *bars_sqlite.stored_image(b), now)     # as put_bars stores it
                           for tf, bars in rows.items() for b in bars])
            c.commit()
            bars_sqlite._committed(c)
        except BaseException:                            # an open transaction would hold the store's write lock
            c.rollback()
            bars_sqlite._rolled_back(c)
            raise
    for tf, bars in rows.items():
        bars_sqlite.put_bars(sym, tf, bars, on_conflict="ignore", checked_at=checked)


def undo(night: int) -> dict:
    """Remove what the night's fill inserted, each bar only while it is still exactly as written.
    `python -c "from api.services import bars_night_fill as n; print(n.undo(20261210))"` (the leader). {removed, kept}."""
    from api.services import bars_sqlite
    by: dict = {}
    for sym, tf, *r in bars_sqlite._conn().execute(
            "SELECT ticker, tf, ts, o, h, l, c, v FROM night_fill_log WHERE night=? AND undone IS NULL", (int(night),)):
        by.setdefault((sym, tf), {})[int(r[0])] = tuple(r)
    out = {"removed": 0, "kept": 0}
    for (sym, tf), rows in sorted(by.items()):
        gone = bars_sqlite.delete_rows_if_unchanged(sym, tf, rows, before_commit=lambda c, keys, _s=sym, _t=tf: c.executemany(
            "UPDATE night_fill_log SET undone=? WHERE night=? AND ticker=? AND tf=? AND ts=?",
            [(time.time(), int(night), _s, _t, k) for k in keys]))
        out["removed"] += len(gone)
        out["kept"] += len(rows) - len(gone)
    return out


def check_one(sym: str, wins: list, splits: set) -> tuple:
    """(counter, {tf: bars to insert}, check instant) of one ticker. Raises when the vendor's answer is not proven."""
    from api.services import bars_fetch
    lo, hi = wins[0][0], wins[-1][1]
    first = datetime.fromtimestamp(lo, _ET).date()
    if bars_fetch.to_polygon_symbol(sym).upper() in splits or sym in splits:
        return "skipped_split", {}, 0.0
    if _corrected(sym, first, lo, hi):
        return "skipped_correction", {}, 0.0
    _bls()._settle_take()
    checked = time.time()
    got = read_proven(sym, lo, hi)
    if not got:
        return "empty", {}, checked
    if not agrees(_bls()._stored_rows(sym, "5", lo, hi), {x["t"]: x for x in got}):
        return "skipped_basis", {}, checked
    return "read", missing(sym, wins, got), checked


# ---- the night -------------------------------------------------------------------------------------------------

def _path(name: str) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), name)


def _load(night: int, how: str) -> dict:
    """This night's record (its attempts, inserts, the tickers finished), or a fresh one."""
    try:
        with open(_path(_STATE_FILE), encoding="utf-8") as f:
            st = json.load(f)
        if isinstance(st, dict) and st.get("night") == night and st.get("mode") == how:
            return st
    except (OSError, ValueError):
        pass
    return {"night": night, "mode": how, "done": False, "attempts": 0, "inserted": 0, "last_at": 0.0, "finished": []}


def _save(st: dict) -> None:
    try:
        tmp = _path(_STATE_FILE) + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(st, f)
        os.replace(tmp, _path(_STATE_FILE))
    except OSError as e:
        _log.warning("[night-fill] the night's record could not be saved: %s", type(e).__name__)


def _quiet_hours(now: datetime) -> bool:
    """Not between 04:00 ET and the settle's own start on a trading day."""
    from api.services import bars_fetch
    d = now.astimezone(_ET)
    if not bars_fetch._is_trading_day_ymd(d):
        return True
    end = bars_fetch._ext_close_minutes(int(d.strftime("%Y%m%d"))) + _bls().SETTLE_AFTER_CLOSE_MIN
    return not (4 * 60 <= d.hour * 60 + d.minute < end)


def _must_stop(now: datetime) -> bool:
    bls = _bls()
    return not _quiet_hours(now) or bls._settle_due(now) or bls._reheal_busy() is not None


def due(now: datetime) -> Optional[int]:
    """The settled day to fill now, or None."""
    bls = _bls()
    how = mode()
    if how == "off" or not (bls.SETTLE_ENABLED and bls.enabled()):
        return None
    night = int(bls._settle.get("done_ymd") or 0)
    if not night or _must_stop(now):
        return None
    st = _load(night, how)
    if st["done"] or st["attempts"] >= MAX_ATTEMPTS or time.time() - float(st["last_at"]) < RETRY_S:
        return None
    return night


def tickers(since: int) -> list:
    """Every ticker holding a 5m row since `since` (two index seeks a ticker)."""
    from api.services import bars_sqlite, extended_session
    return [s for s in bars_sqlite.iter_tickers(bars_sqlite._conn())
            if extended_session.applies(s) and int(bars_sqlite.get_last_ts(s, "5") or 0) >= since]


def run_night(night: int, clock=None, splits=split_names) -> dict:
    """One attempt at the settled day `night`. Done only when every ticker was asked and no call failed."""
    clock = clock or (lambda: datetime.now(_ET))
    how = mode()
    st = _load(night, how)
    st["attempts"] += 1
    st["last_at"] = time.time()
    _save(st)
    wins = windows(night)
    counts = dict.fromkeys(_COUNTS, 0)
    named = splits(datetime.fromtimestamp(wins[0][0], _ET).date())
    if named is None:
        with _lock:
            _state.update(counts, running=False, night=night, ended="no split list")
        return dict(counts, ended="no split list")
    work = tickers(wins[-1][0])
    finished = set(st["finished"])
    counts["tickers"], counts["resumed"] = len(work), sum(1 for s in work if s in finished)
    work = [s for s in work if s not in finished]
    with _lock:
        _state.update(counts, running=True, night=night, ended=None)
    pos, errors, why = [0], [0], [None]

    def worker() -> None:
        while True:
            with _lock:
                if why[0] or pos[0] >= len(work):
                    return
                if _must_stop(clock()):
                    why[0] = "out of time"
                    return
                sym = work[pos[0]]
                pos[0] += 1
            try:
                key, rows, checked = check_one(sym, wins, named)
            except Exception as e:  # noqa: BLE001 - not proven: nothing is changed, and the ticker is asked again
                from api.services.log_redaction import redact
                _log.info("[night-fill] %s: %s", sym, redact(str(e)))
                with _lock:
                    counts["failed"] += 1
                    errors[0] += 1
                    if errors[0] >= BREAKER:
                        why[0] = why[0] or "breaker"
                continue
            n = sum(len(b) for b in rows.values())
            with _lock:
                errors[0] = 0
                if n and how == "on" and st["inserted"] + n > MAX_ROWS:
                    why[0] = why[0] or "row cap"
                    return
                st["inserted"] += n                      # (a dry night counts what it would have inserted)
            try:
                if n and how == "on":
                    _write(sym, night, rows, checked)
            except Exception as e:  # noqa: BLE001 - the store refused: asked again
                _log.warning("[night-fill] %s not written: %s", sym, type(e).__name__)
                with _lock:
                    counts["failed"] += 1
                    st["inserted"] -= n
                continue
            if n:
                _log.info("[night-fill] %s %s%s", sym, {tf: len(b) for tf, b in rows.items()}, " (dry)" if how == "dry" else "")
            with _lock:
                counts[key] += 1
                counts["filled_tickers"] += 1 if n else 0
                counts["rows_5"] += len(rows.get("5", ()))
                counts["rows_derived"] += n - len(rows.get("5", ()))
                st["finished"].append(sym)
                _state.update(counts)
                if len(st["finished"]) % 100 == 0:
                    _save(st)
    threads = [threading.Thread(target=_cpu_pin.bg(worker), daemon=True, name=f"bars-night-fill-{i}")
               for i in range(min(WORKERS, max(1, len(work))))]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    ended = why[0] or ("calls failed" if counts["failed"] else "done")
    if ended == "done":
        st["done"], st["finished"] = True, []
    elif ended == "row cap":
        st["attempts"] = MAX_ATTEMPTS                    # tonight's cap: no further attempt, and not done
    elif ended == "out of time":
        st["attempts"] -= 1                              # cut by the clock or the settle: not a failed attempt
    _save(st)
    with _lock:
        _state.update(counts, running=False, ended=ended)
    (_log.info if ended in ("done", "out of time") else _log.warning)(
        "[night-fill] %s %s%s: %s, %d bars inserted tonight", night, ended, " (dry)" if how == "dry" else "", counts,
        st["inserted"])
    return dict(counts, ended=ended, inserted=st["inserted"])


def status() -> dict:
    with _lock:
        return dict(_state, mode=mode())
