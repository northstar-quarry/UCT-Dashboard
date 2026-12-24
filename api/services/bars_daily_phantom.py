"""STORED DAILY BARS OF SESSIONS THE VENDOR HAS NO BAR OF, REMOVED (2026-12-20). Its own kind beside `bars_junk_remove`
(intraday) and `bars_daily_holes` (the sessions a daily lacks).

WHY. Until `daily_tail_proof` (BARS_YF_TAIL_PROOF), `bars_fetch._fill_daily_tail_with_yf` let Yahoo supply every
session after Massive's newest daily bar, and before 2026-12-10 it also took Yahoo's FLAT no-trade rows. Those rows are
stored in every store. Measured 2026-12-19/20 (read only, the vendor's adjusted per-ticker daily and its grouped
whole-market daily): of the 97 quiet-day D gaps, 89 end on such a session (58 on 2026-12-09); 4 of the 25 with no
intraday proof, 12 of the 178 whose daily ended early, 9 of the 14 "current" ones (on 12-18 itself). A daily ending on a
phantom row cannot be proven quiet (no D pack copy, so no W / M), and a member's chart draws a candle the vendor never did.

THE RULE. A stored D row of session S of ticker T is REMOVED only when ALL hold:
  1. S is a session at least SETTLED_DAYS old, one of the last SESSIONS full sessions before today, or a half day among
     them; of a half day only a FLAT row (rule 5) is judged, a priced one never (2026-12-24: the SPAC units' flat 11-27
     rows, EURKU TAVIU VNMEU ..., were never seen);
  2. the vendor's GROUPED daily of S is PROVEN whole (`bars_daily_holes.shared_session`: status OK, adjusted, every row,
     at least MARKET tickers; one vendor read per session per day for all three servers) and holds at least
     MARKET_SHARE of the median of the sessions read, and it LACKS T;
  3. the vendor's PER-TICKER adjusted daily of T (one read, from LOOKBACK days before the window through today) is
     NON-EMPTY (the vendor carries T under this name: a preferred series the vendor writes with a lowercase marker, an
     index, an error, all read empty and are never touched) and LACKS S too;
  4. T is not an index or a Yahoo-only symbol, its days are NYSE sessions, S is not served from the rebuild (a rebuilt
     ticker's sessions after the rebuild's `end` are served as stored, so they are judged: 2026-12-24, DSGR / TECH);
  5. the row is a FLAT no-trade row (no volume, o = h = l = c: Yahoo's own "it did not trade"), OR T is GONE
     (`daily_tail_proof.decide`, the tail fill's own rule): the vendor's reference says T is inactive, delisted no more
     than DELISTED_SLACK_DAYS before its per-ticker daily ends, and no ticker of the grouped answers equals T's priced
     rows (o, h, l, c within 0.5%, volume within 2x) as an heir of the issuer by CIK or, over 3 rows or more, uniquely,
     and the issuer has no active ticker by CIK at all (an heir equal on ANY row, or heirs equal on none: kept).
     (2026-12-21: `successor` intersected the matches over EVERY row, so one differing first-day row of the new ticker
     marked MGPI (CASK), SCVL (SHOE), TCBI (TXCP), VBNK (VRSA) gone; counted per row now.)
     (2026-12-20, review of the replay's 32 symbols: 21 had a priced Yahoo tail that IS a live security under the
     vendor's new ticker, MSGS->MSGK, ARKB->TBIT, BBBY->NXH, BKH->HZN ...; their rows are kept, `kept_renamed`, and an
     active / unreferenced ticker's priced rows are kept too, `kept_live`.)
WEEKS AND MONTHS of a removed session: a stored W / M row equal to the period resampled from the daily WITH the row
(`bars_fetch._wm_differs`) is rewritten to the period WITHOUT it (removed when nothing is left); one that is not is left
alone and counted (`wm_left`). A FLAT W / M row (no volume, one price) with NO D
row anywhere in it (a ticker that has D rows), starting inside the window, is removed, logged the same way (`wm_orphans`; 2026-12-24: LXP W 11-06 /
M 11-01 and PSNL W 12-11 outlived the phantom D rows they were made of).
THE WRITE, per ticker, ALL OR NOTHING: one transaction under the store's write lock; every D row deleted only while it
is still exactly as read, every W / M row changed only while it is as read (a race rolls the ticker back, `raced`);
each row's pre-image (and the W / M post-image) logged in `daily_phantom_undo` IN THE SAME TRANSACTION; the series'
revs moved (`bump_series_revs`), stamped (`_stamp_txn`), tracked (`_track`); then history_rev of D / W / M raised
(`bars_daily_holes._moved`) and this process's served caches dropped.
UNDO, on the server that removed them: `python -m api.services.bars_daily_phantom undo <night YYYYMMDD | ALL> [TICKER ...]`
puts each D / emptied W / M row back where its key is free and each rewritten W / M row back while it holds the post-image.

WHERE / WHEN. Each of the three servers removes its OWN store's rows (bars-api, the worker, web), from the daily-hole
repair's loop (`bars_daily_holes.start`: leader only), inside its windows and quiet conditions (`bars_daily_holes.quiet`),
once a day. Bounded: MAX_READS per-ticker reads (paced by the settle's bucket) and MAX_ROWS rows a day; the quiet
condition is checked before every read and every ticker.

THE THREE 2026-12-24 CLASSES (half day, after a rebuild, lone W / M) have their own switch on top,
BARS_DAILY_PHANTOM_GAPS = "0" (off: the pass as before them) | "dry" (default: counted and listed, never written) | "1"
(acted on under the mode below): `gaps_mode()`.
ONE SWITCH: BARS_DAILY_PHANTOM = "dry" (default, on web only when set by name, `bars_daily_holes.wanted`: the same reads; the counts and the first tickers logged on
`[daily-phantom] dry`; the list kept in DATA_DIR/bars_daily_phantom.json; writes nothing) | "flat" (removes ONLY rule 5's
FLAT rows: every priced row is kept, counted `kept_priced`, and no reference is read) | "1" | "0" (off: no read).
BY HAND: `python -m api.services.bars_daily_phantom report` (the last day's list), `... undo ...`.
"""
from __future__ import annotations

import json
import logging
import os
import sys
import time
from datetime import date, datetime, timedelta
from typing import Callable, Dict, List, Optional, Sequence, Tuple
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

ENV = "BARS_DAILY_PHANTOM"
SESSIONS = max(5, int(os.environ.get("BARS_DAILY_PHANTOM_SESSIONS", "120")))
MAX_READS = max(1, int(os.environ.get("BARS_DAILY_PHANTOM_READS", "2000")))
MAX_ROWS = max(1, int(os.environ.get("BARS_DAILY_PHANTOM_ROWS", "50000")))
SETTLED_DAYS = 4
MARKET_SHARE = 0.9
LOOKBACK_DAYS = 400
STATE_FILE = "bars_daily_phantom.json"
SHOWN = 30
EMPTY_DAYS = 30                 # a ticker the vendor answered nothing for is not asked again for this long
_UNDO_DDL = ("CREATE TABLE IF NOT EXISTS daily_phantom_undo (night INTEGER NOT NULL, ticker TEXT NOT NULL, "
             "tf TEXT NOT NULL, ts INTEGER NOT NULL, o REAL, h REAL, l REAL, c REAL, v REAL, "
             "po REAL, ph REAL, pl REAL, pc REAL, pv REAL, at REAL NOT NULL, undone REAL, "
             "PRIMARY KEY (night, ticker, tf, ts)) WITHOUT ROWID")
_status: dict = {"running": False, "ended": None}


def mode() -> str:
    """"off" | "dry" | "flat" | "on"."""
    v = os.environ.get(ENV, "dry").strip().lower()
    if v == "flat":
        return "flat"
    return "on" if v in ("1", "on", "true", "yes") else "off" if v in ("0", "off", "false", "no") else "dry"


def gaps_mode() -> str:
    """BARS_DAILY_PHANTOM_GAPS: the three classes added 2026-12-24 (a half day's flat rows, a rebuilt ticker's sessions
    after the rebuild's end, lone flat W / M rows). "off" (0): the pass exactly as before them; "dry" (default): judged,
    counted and listed, never written whatever the mode; "on" (1): acted on under BARS_DAILY_PHANTOM like every other
    row. (The first dry replay on bars-api listed 543 D rows and 2,877 W / M rows: they wait for one read night.)"""
    v = os.environ.get("BARS_DAILY_PHANTOM_GAPS", "dry").strip().lower()
    return "on" if v in ("1", "on", "true", "yes") else "off" if v in ("0", "off", "false", "no") else "dry"


def _iso(ymd: int) -> str:
    s = str(int(ymd))
    return f"{s[:4]}-{s[4:6]}-{s[6:]}"


def _ymd(d: date) -> int:
    return int(d.strftime("%Y%m%d"))


def askable(sym: str) -> bool:
    from api.services import bars_fetch
    from api.services.date_bar_keys import calendar_applies
    s = str(sym).upper()
    return bool(s) and calendar_applies(s) and s not in bars_fetch._YF_TICKERS and not bars_fetch._is_yf_only_symbol(s)


# ---- what is read ------------------------------------------------------------------------------------------------

def window(today: date, n: Optional[int] = None, half: bool = False) -> List[int]:
    """The full sessions (YYYYMMDD, newest first) at least SETTLED_DAYS before `today`, `n` of them; `half`: the half
    days among them too (not counted in `n`)."""
    from api.services import bars_fetch
    n = SESSIONS if n is None else n
    out, d, full = [], today - timedelta(days=SETTLED_DAYS), 0
    while full < n:
        if bars_fetch._is_trading_day_ymd(d):
            if not is_half(_ymd(d)):
                full += 1
                out.append(_ymd(d))
            elif half:
                out.append(_ymd(d))
        d -= timedelta(days=1)
    return out


def is_half(ymd: int) -> bool:
    """A half day (the session closes before 16:00 ET)."""
    from api.services import bars_fetch
    return bars_fetch._session_close_minutes(int(ymd)) < 16 * 60


def identity(sym: str) -> dict:
    """The vendor's reference identity of `sym` (daily_tail_proof.read_identity), paced by the settle's bucket."""
    from api.services import daily_tail_proof as dtp
    from api.services.bars_live_store import _settle_take
    _settle_take()
    return dtp.read_identity(sym)


def stored_day(ymd: int) -> Dict[str, tuple]:
    """{ticker: (ts, o, h, l, c, v)} of every stored D row of session `ymd` (this store)."""
    from api.services import bars_sqlite
    return {str(r[0]): (int(ymd), *r[1:6]) for r in bars_sqlite._conn().execute(
        "SELECT ticker, o, h, l, c, v FROM ohlcv WHERE tf='D' AND ts=?", (int(ymd),)).fetchall()}


def vendor_days(sym: str, lo: date, hi: date) -> List[int]:
    """The sessions of the vendor's adjusted per-ticker daily of `sym` (EMPTY on any error: then nothing is removed)."""
    from api.services.bars_live_store import _settle_take
    from api.services.massive import get_agg_bars
    _settle_take()
    return sorted({int(datetime.fromtimestamp(int(r["t"]) / 1000 + 43200, _ET).strftime("%Y%m%d"))
                   for r in get_agg_bars(sym, lo.isoformat(), hi.isoformat()) or [] if r.get("t") is not None})


def flat(row: tuple) -> bool:
    """A stored (ts, o, h, l, c, v) row is a no-trade row: no volume and one price."""
    try:
        return not float(row[5] or 0) and float(row[1]) == float(row[2]) == float(row[3]) == float(row[4])
    except (TypeError, ValueError, IndexError):
        return False


def _equals(a: Dict[str, tuple], row: tuple) -> frozenset:
    """The tickers of grouped answer `a` whose bar equals the stored row (daily_tail_proof.same_bars)."""
    from api.services import daily_tail_proof as dtp
    return frozenset(dtp.same_bars(a, dict(zip("ohlcv", row[1:6]))))


def find(sessions: Sequence[int], *, grouped: Callable[[int], Dict[str, tuple]], stored: Callable[[int], Dict[str, tuple]],
         ask: Callable[[str], bool] = askable, go: Callable[[], bool] = lambda: True, halves: Sequence[int] = ()
         ) -> Tuple[Dict[str, Dict[int, tuple]], dict, Dict[str, Dict[int, frozenset]]]:
    """({ticker: {session: its stored row}} of the rows whose session's PROVEN grouped answer lacks the ticker, the counts,
    {ticker: {session: the tickers whose grouped bar equals that PRICED row}}). A session whose answer failed, or is
    short of MARKET_SHARE of the median of those read, is not judged. Of a half day (`halves`) only FLAT rows are
    candidates: a priced half-day row is never judged (2026-12-24, D1: the SPAC units' flat 11-27 rows were never seen)."""
    sizes, miss, eq, n = {}, {}, {}, {"sessions": 0, "unread": 0, "short": 0, "half_sessions": 0, "half_short": 0}
    for d in sessions:                                   # one answer held at a time: only what it lacks is kept
        if not go():
            break
        try:
            a = grouped(d)
        except Exception as e:  # noqa: BLE001 - not proven: that session is not judged
            n["unread"] += 1
            _log.info("[daily-phantom] grouped %s not read: %s", d, type(e).__name__)
            continue
        sizes[d] = len(a)
        miss[d] = {sym: row for sym, row in stored(d).items()
                   if sym not in a and (d not in halves or flat(row)) and ask(sym)}
        eq[d] = {sym: _equals(a, row) for sym, row in miss[d].items() if not flat(row)}
        del a
    # the median is the FULL sessions' (a half day's answer never moves which sessions are short: 2026-12-24 review)
    ordered = sorted(v for d, v in sizes.items() if d not in halves)
    least = MARKET_SHARE * ordered[len(ordered) // 2] if ordered else 0
    out: Dict[str, Dict[int, tuple]] = {}
    same: Dict[str, Dict[int, frozenset]] = {}
    for d, rows in miss.items():
        if sizes[d] < least:
            n["half_short" if d in halves else "short"] += 1
            continue
        n["half_sessions" if d in halves else "sessions"] += 1
        for sym, row in rows.items():
            out.setdefault(sym, {})[d] = row
            if sym in eq[d]:
                same.setdefault(sym, {})[d] = eq[d][sym]
    return out, n, same


# ---- one ticker ----------------------------------------------------------------------------------------------------

def _raw(sym: str, tf: str) -> Dict[int, tuple]:
    from api.services import bars_corrections, bars_fetch as bf
    with bars_corrections.raw_reads():
        return {int(r[0]): tuple(r[:6]) for r in bf.read_newest(sym, tf, 60000) or []}


def periods(sym: str, gone: Sequence[int], *, daily: Optional[Dict[int, tuple]] = None,
            held: Optional[Callable[[str], Dict[int, tuple]]] = None) -> Tuple[Dict[str, list], int]:
    """({tf: [(key, stored row, the new period or None to remove)]}, how many affected W / M rows are left alone):
    the weeks and months of the removed sessions, where the stored row is the resample of the daily WITH them."""
    from api.services import bars_fetch as bf
    daily = _raw(sym, "D") if daily is None else daily
    held = held or (lambda tf: _raw(sym, tf))
    after = {k: r for k, r in daily.items() if k not in set(gone)}
    out, left = {}, 0
    for tf, resample in (("W", bf._resample_weekly_iso), ("M", bf._resample_monthly_iso)):
        keys = {bf._wm_key_of(tf, d) for d in gone}
        rows = held(tf)

        def by_key(rs):
            served = bf._fmt_sqlite_bars([rs[k] for k in sorted(rs)], "D", sym)
            return {int(p["t"].replace("-", "")): p for p in resample(served, sym)} if served else {}
        before, now = by_key(daily), by_key(after)
        for k in sorted(keys):
            r = rows.get(k)
            if r is None:
                continue
            p = before.get(k)
            if p is None or bf._wm_differs(r, p):
                left += 1
                continue
            out.setdefault(tf, []).append((k, r, now.get(k)))
    return out, left


def _day(ymd: int) -> date:
    s = str(int(ymd))
    return date(int(s[:4]), int(s[4:6]), int(s[6:]))


def _period_end(tf: str, key: int) -> int:
    """The last day of the W (its Friday key) or M (its first-day key) period."""
    if tf == "W":
        return int(key)
    s = str(int(key))
    y, m = int(s[:4]), int(s[4:6])
    return _ymd(date(y + m // 12, m % 12 + 1, 1) - timedelta(days=1))


def orphans(lo: int, hi: int, *, gone: Optional[Dict[str, Sequence[int]]] = None,
            ask: Callable[[str], bool] = askable, rebuilt: Callable[[str], object] = lambda s: False,
            go: Callable[[], bool] = lambda: True) -> Dict[str, Dict[str, list]]:
    """{ticker: {tf: [(key, stored row, None)]}}: the FLAT W / M rows (no volume, one price) of periods starting inside
    [lo, hi] (the window's sessions: a period starting after its newest settled session is never judged) with NO D row
    anywhere in the period (the rows of `gone`, the ones this pass removes, counted as gone), of a ticker that has D
    rows. (PSNL M 12-01 is judged before December ends: its daily ends 11-30.) (2026-12-24, F: LXP W 11-06 / M 11-01 61.18
    and PSNL W 12-11 15.27, v=0, outlived the phantom D rows they were made of: the resample check left them, `wm_left`.)"""
    from api.services import bars_fetch as bf, bars_sqlite as bs
    c = bs._conn()
    gone = {s.upper(): set(v) for s, v in (gone or {}).items()}
    out: Dict[str, Dict[str, list]] = {}
    top = _ymd(_day(hi) + timedelta(days=6))
    found = []
    # ⛔ per ticker, by primary-key seeks (`iter_tickers`): one `tf IN ('W', 'M')` scan read the whole ~20 GB store on
    # bars-api (2026-12-24, the dry replay did not finish in 5 minutes)
    for n, sym in enumerate(bs.iter_tickers(c)):
        if n % 500 == 0 and not go():
            break
        for tf in ("W", "M"):
            found += [(sym, tf, *r) for r in c.execute(
                "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<=? "
                "AND (v IS NULL OR v=0) AND o=h AND h=l AND l=c", (sym, tf, int(lo), top)).fetchall()]
    for sym, tf, k, o, h, l, cl, v in found:
        start, end = bf._wm_period_start(tf, int(k)), _period_end(tf, int(k))
        if start < int(lo) or start > int(hi) or not ask(str(sym)):
            continue
        r = rebuilt(str(sym))
        if r is True or (r and not isinstance(r, bool) and start <= int(r)):
            continue                                     # served from the rebuild, not from this row
        days = {int(x[0]) for x in c.execute("SELECT ts FROM ohlcv WHERE ticker=? AND tf='D' AND ts>=? AND ts<=?",
                                             (sym, start, end)).fetchall()} - gone.get(str(sym), set())
        if days or c.execute("SELECT 1 FROM ohlcv WHERE ticker=? AND tf='D' LIMIT 1", (sym,)).fetchone() is None:
            continue
        out.setdefault(str(sym), {}).setdefault(tf, []).append((int(k), (int(k), o, h, l, cl, v), None))
    return out


def remove(sym: str, night: int, rows: Dict[int, tuple], plan: Dict[str, list]) -> bool:
    """One transaction: the W / M of `plan`, then the D `rows`, each only while as read, every one logged. False (and
    nothing written) when any of them changed since it was read."""
    from api.services import bars_sqlite as bs
    sym = sym.upper()
    now = time.time()
    with bs._WRITE_LOCK:
        c = bs._conn()
        if c.in_transaction:
            c.commit()
            bs._committed(c)
        c.execute("BEGIN IMMEDIATE")
        try:
            c.execute(_UNDO_DDL)
            ok, moved = True, []
            for tf, items in plan.items():
                for k, r, p in items:
                    if p is None:
                        cur = c.execute("DELETE FROM ohlcv WHERE ticker=? AND tf=? AND ts=? AND o IS ? AND h IS ? AND "
                                        "l IS ? AND c IS ? AND v IS ?", (sym, tf, int(k), *r[1:6]))
                        post = (None,) * 5
                    else:
                        post = tuple(bs.stored_image(p))     # (2026-12-22) at the store's grain, as the doors store it
                        cur = c.execute("UPDATE ohlcv SET o=?, h=?, l=?, c=?, v=? WHERE ticker=? AND tf=? AND ts=? AND "
                                        "o IS ? AND h IS ? AND l IS ? AND c IS ? AND v IS ?",
                                        (*post, sym, tf, int(k), *r[1:6]))
                    if cur.rowcount != 1:
                        ok = False
                        break
                    c.execute("INSERT OR REPLACE INTO daily_phantom_undo VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)",
                              (int(night), sym, tf, int(k), *r[1:6], *post, now))
                    moved.append((tf, int(k)))
                if not ok:
                    break
            if ok:
                for d, r in sorted(rows.items()):
                    cur = c.execute("DELETE FROM ohlcv WHERE ticker=? AND tf='D' AND ts=? AND o IS ? AND h IS ? AND "
                                    "l IS ? AND c IS ? AND v IS ?", (sym, int(d), *r[1:6]))
                    if cur.rowcount != 1:
                        ok = False
                        break
                    c.execute("INSERT OR REPLACE INTO daily_phantom_undo VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)",
                              (int(night), sym, "D", int(d), *r[1:6], *(None,) * 5, now))
            if not ok:
                c.rollback()
                bs._rolled_back(c)
                return False
            if rows:
                bs.bump_series_revs(c, [(sym, "D")], deleted=True, deleted_from=min(rows))
            for tf in sorted({tf for tf, _k in moved}):
                bs.bump_series_revs(c, [(sym, tf)], history=True,
                                    changed_from=min(k for t, k in moved if t == tf))
            keys = [*([(sym, "D")] if rows else []), *sorted({(sym, tf) for tf, _k in moved})]
            bs._stamp_txn(c, keys)
            c.commit()
            bs._committed(c)
        except BaseException:
            c.rollback()
            bs._rolled_back(c)
            raise
    bs._track(tuple(keys))
    from api.services import bars_fetch as bf
    # a D write moves history from its oldest D row, as before; only a W / M-only write (the lone sweep) from its period
    _after_write(sym, min(rows) if rows else min(bf._wm_period_start(tf, k) for tf, k in moved))
    return True


def _after_write(sym: str, oldest: int) -> None:
    from api.services import bars_daily_holes as dh, intraday_split_heal as ish
    dh._moved(sym, dh._oldest([oldest]))
    ish._invalidate_served_caches(sym, ["D", "W", "M"])


def undo(night: Optional[int] = None, syms: Sequence[str] = ()) -> dict:
    """Put back what a night (None: every night) removed of `syms` (none: every ticker): a removed row where its key is
    free, a rewritten W / M row while it still holds what was written. {restored, kept}."""
    import sqlite3

    from api.services import bars_sqlite as bs
    want = {s.upper() for s in syms}
    q = ("SELECT night, ticker, tf, ts, o, h, l, c, v, po, ph, pl, pc, pv FROM daily_phantom_undo WHERE undone IS NULL"
         + (" AND night=?" if night is not None else "") + " ORDER BY ticker, tf, ts")
    out = {"restored": 0, "kept": 0}
    try:
        logged = bs._conn().execute(q, (int(night),) if night is not None else ()).fetchall()
    except sqlite3.OperationalError:
        return out
    by: Dict[str, list] = {}
    for r in logged:
        if not want or r[1] in want:
            by.setdefault(r[1], []).append(r)
    for sym, rs in sorted(by.items()):
        with bs._WRITE_LOCK:
            c = bs._conn()
            if c.in_transaction:
                c.commit()
                bs._committed(c)
            c.execute("BEGIN IMMEDIATE")
            try:
                back = []
                for r in rs:
                    tf, k, pre, post = r[2], int(r[3]), r[4:9], r[9:14]
                    if post[0] is None:
                        n = c.execute("INSERT OR IGNORE INTO ohlcv (ticker, tf, ts, o, h, l, c, v) VALUES (?,?,?,?,?,?,?,?)",
                                      (sym, tf, k, *pre)).rowcount
                    else:
                        n = c.execute("UPDATE ohlcv SET o=?, h=?, l=?, c=?, v=? WHERE ticker=? AND tf=? AND ts=? AND "
                                      "o IS ? AND h IS ? AND l IS ? AND c IS ? AND v IS ?",
                                      (*pre, sym, tf, k, *post)).rowcount
                    if n:
                        back.append(r)
                        c.execute("UPDATE daily_phantom_undo SET undone=? WHERE night=? AND ticker=? AND tf=? AND ts=?",
                                  (time.time(), int(r[0]), sym, tf, k))
                tfs = sorted({r[2] for r in back})
                for tf in tfs:
                    bs.bump_series_revs(c, [(sym, tf)], history=True, changed_from=min(int(r[3]) for r in back if r[2] == tf))
                if tfs:
                    bs._stamp_txn(c, [(sym, tf) for tf in tfs])
                c.commit()
                bs._committed(c)
            except BaseException:
                c.rollback()
                bs._rolled_back(c)
                raise
        if back:
            bs._track(tuple((sym, tf) for tf in tfs))
            _after_write(sym, min(int(r[3]) for r in back))
        out["restored"] += len(back)
        out["kept"] += len(rs) - len(back)
    _log.warning("[daily-phantom] undo %s %s: %s", "ALL" if night is None else night, sorted(want) or "every ticker", out)
    return out


# ---- the day -------------------------------------------------------------------------------------------------------

def _path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), STATE_FILE)


def _load() -> dict:
    try:
        with open(_path(), encoding="utf-8") as f:
            st = json.load(f)
        return st if isinstance(st, dict) else {}
    except (OSError, ValueError):
        return {}


def _save(st: dict) -> None:
    p = _path()
    tmp = f"{p}.tmp.{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(st, f)
    os.replace(tmp, p)


def run(today: date, how: str, *, grouped: Callable[[int], Dict[str, tuple]],
        stored: Optional[Callable[[int], Dict[str, tuple]]] = None,
        vendor: Optional[Callable[[str, date, date], List[int]]] = None, go: Callable[[], bool] = lambda: True,
        write: Optional[Callable[[str, int, Dict[int, tuple], Dict[str, list]], bool]] = None,
        plan: Optional[Callable[[str, Sequence[int]], Tuple[Dict[str, list], int]]] = None,
        busy: Callable[[str], object] = lambda s: False, ask: Optional[Callable[[str], bool]] = None,
        skip: Sequence[str] = (), ident: Optional[Callable[[str], dict]] = None,
        lone: Optional[Callable[..., Dict[str, Dict[str, list]]]] = None, gaps: Optional[str] = None) -> dict:
    """One day's pass. Returns the record (counts, the tickers and the sessions removed or to remove).
    `busy(sym)`: falsy (not rebuilt), the rebuild's end (YYYYMMDD: its sessions up to it are served rebuilt, the later
    ones as stored, so only the later ones are judged), or True (rebuilt, end unknown: the ticker is not judged).
    `gaps` (default `gaps_mode()`): "off" judges neither half days, nor a rebuilt ticker, nor lone W / M; "dry" judges
    and lists them (`gap_rows`, `wm_orphans`) and writes none of them; "on" acts on them under `how`."""
    from api.services import daily_tail_proof as dtp
    stored, vendor, write = stored or stored_day, vendor or vendor_days, write or remove
    plan, ask, ident, lone = plan or periods, ask or askable, ident or identity, lone or orphans
    night = _ymd(today)
    g = gaps_mode() if gaps is None else gaps
    sessions = window(today, half=g != "off")
    halves = {d for d in sessions if is_half(d)}         # (none when off: the window holds no half day then)
    cands, n, same = find(sessions, grouped=grouped, stored=stored, ask=ask, go=go, halves=sorted(halves))
    gap_rows: Dict[str, List[str]] = {}
    held: Dict[str, List[int]] = {}                      # the gap rows not written tonight (still in the store)
    full = {s_: [d for d in v if d not in halves] for s_, v in cands.items()}    # the counts of the pass before them
    n.update(tickers=sum(1 for v in full.values() if v), rows=sum(len(v) for v in full.values()),
             half_rows=sum(len(v) for v in cands.values()) - sum(len(v) for v in full.values()), read=0, unconfirmed=0, vendor_has=0,
             removed=0, to_remove=0, raced=0, failed=0, wm_rewritten=0, wm_left=0, rebuilt=0, kept_live=0,
             kept_renamed=0, kept_pending=0, kept_priced=0, kept_rebuilt=0, wm_orphans=0, gaps_half=0,
             gaps_rebuilt=0, ended="done")
    renamed: Dict[str, str] = {}
    lo = date(min(sessions) // 10000, min(sessions) // 100 % 100, min(sessions) % 100) - timedelta(days=LOOKBACK_DAYS)
    listed: Dict[str, List[str]] = {}
    empty: List[str] = []
    ends = {sym: busy(sym) for sym in set(cands) - set(skip)}

    def gap_only(sym: str) -> bool:
        """Read only for the 12-24 classes (every candidate on a half day, or a ticker the pass before them skipped as
        rebuilt): such tickers come AFTER every other one, are counted apart (`gaps_read`, `gaps_ended`; an empty
        answer is not remembered), so the reads, caps, order and `ended` of the pass before them are untouched."""
        e = ends[sym]
        return g != "off" and ((bool(e) and e is not True) or all(d in halves for d in cands[sym]))
    n.update(gaps_read=0, gaps_unconfirmed=0, gaps_vendor_has=0, gaps_ended="done")
    for sym in sorted(ends, key=lambda s_: (gap_only(s_), s_)):
        gp = gap_only(sym)
        if not go():
            n["gaps_ended" if gp else "ended"] = "out of time"
            break
        if gp and (n["read"] + n["gaps_read"] >= MAX_READS or n["removed"] + n["to_remove"] >= MAX_ROWS):
            n["gaps_ended"] = "cap"
            break
        if not gp and (n["read"] >= MAX_READS or n["removed"] + n["to_remove"] >= MAX_ROWS):
            n["ended"] = "cap"
            break
        end = ends[sym]
        if end:
            n["rebuilt"] += 1
            if end is True or g == "off":
                continue
            # (2026-12-24, D2: DSGR 12-01..04 and TECH 12-02 flat, after the rebuild's 11-17 end, served as stored)
            later = {d: r for d, r in cands[sym].items() if d > int(end)}
            n["kept_rebuilt"] += len(cands[sym]) - len(later)
            if not later:
                continue
            cands[sym] = later
        n["gaps_read" if gp else "read"] += 1
        try:
            have = set(vendor(sym, lo, today))
            if not have:
                if gp:
                    n["gaps_unconfirmed"] += 1
                    continue
                n["unconfirmed"] += 1               # the vendor answers nothing under this name: never touched
                empty.append(sym)
                continue
            rows = {d: r for d, r in cands[sym].items() if d not in have}
            had = [d for d in cands[sym] if d not in rows]
            n["gaps_vendor_has"] += sum(1 for d in had if gp or d in halves)
            n["vendor_has"] += sum(1 for d in had if not (gp or d in halves))
            priced = sorted(d for d, r in rows.items() if not flat(r))
            if priced and how == "flat":           # the safe scope: flat rows only, a priced row is never removed
                n["kept_priced"] += len(priced)
                rows = {d: r for d, r in rows.items() if d not in set(priced)}
            elif priced:
                try:
                    who = ident(sym)
                except Exception as e:  # noqa: BLE001 - not known: its priced rows are kept
                    who = None
                    _log.info("[daily-phantom] reference of %s not read: %s", sym, type(e).__name__)
                how_ = dtp.decide(sym, max(have), who, [set(same.get(sym, {}).get(d, ())) for d in priced])
                if how_ != "gone":
                    kind = how_.split(":")[0]
                    n[f"kept_{kind}"] += len(priced)
                    if kind == "renamed":
                        renamed[sym] = how_[8:]
                    rows = {d: r for d, r in rows.items() if d not in set(priced)}
            new = sorted(d for d in rows if d in halves or end)
            if new:
                n["gaps_half"] += sum(1 for d in new if d in halves)
                n["gaps_rebuilt"] += sum(1 for d in new if d not in halves)
                gap_rows[sym] = [_iso(d) for d in new]
                if g != "on":                       # dry: listed, never written
                    held[sym] = new
                    rows = {d: r for d, r in rows.items() if d not in set(new)}
            if not rows:
                continue
            p, left = plan(sym, sorted(rows))
            n["wm_left"] += left
            listed[sym] = [_iso(d) for d in sorted(rows)]
            if how in ("on", "flat"):
                if write(sym, night, rows, p):
                    n["removed"] += len(rows)
                    n["wm_rewritten"] += sum(len(v) for v in p.values())
                else:
                    n["raced"] += 1
            else:
                n["to_remove"] += len(rows)
        except Exception as e:  # noqa: BLE001 - one ticker never ends the day
            n["failed"] += 1
            _log.warning("[daily-phantom] %s: %s", sym, type(e).__name__)
    n["skipped"] = len(set(cands) & set(skip))
    n["tickers_gap_only"] = sum(1 for s_ in ends if gap_only(s_))
    # W / M rows left with no D row in their period (F): flat ones only, in every mode that writes; dry lists them
    lonely: Dict[str, List[str]] = {}
    if g != "off" and n["ended"] == "done" and go():
        try:
            pending = {} if how in ("on", "flat") else {s: [int(x.replace("-", "")) for x in v] for s, v in listed.items()}
            for s_, ds in held.items():
                pending[s_] = [*pending.get(s_, []), *ds]
            found = lone(min(sessions), max(sessions), gone=pending, ask=ask, rebuilt=busy, go=go)
            for sym, p in sorted(found.items()):
                if not go():
                    n["gaps_ended"] = "out of time"
                    break
                names = [f"{tf} {_iso(k)}" for tf in sorted(p) for k, _r, _p in p[tf]]
                if g == "on" and how in ("on", "flat") and not write(sym, night, {}, p):
                    n["raced"] += 1
                    continue
                lonely[sym] = names
                n["wm_orphans"] += len(names)
        except Exception as e:  # noqa: BLE001 - the day's record still stands
            n["failed"] += 1
            _log.warning("[daily-phantom] lone W/M: %s", type(e).__name__)
    return {"day": today.isoformat(), "mode": how, "count": n, "tickers": listed, "empty": empty, "renamed": renamed,
            "wm_orphans": lonely, "gaps": g, "gap_rows": gap_rows}


def rebuilt_through(sym: str) -> object:
    """False (not served rebuilt), the rebuild's end (YYYYMMDD), or True (served rebuilt, its end unknown)."""
    from api.services import bars_rebuild
    if not bars_rebuild.active(sym):
        return False
    try:
        return int(str(bars_rebuild._state["end"])[:10].replace("-", ""))
    except (TypeError, ValueError):
        return True


def tick(now: datetime) -> Optional[dict]:
    """From the daily-hole repair's loop (leader only): once a day, inside its quiet windows. Never raises."""
    from api.services import bars_daily_holes as dh
    how = mode()
    if how == "off" or not dh.quiet(now):
        return None
    today = now.astimezone(_ET).date()
    st = _load()
    if st.get("day") == today.isoformat() and st.get("mode") == how and st.get("done"):
        return None
    _status.update(running=True)
    try:
        since = (today - timedelta(days=EMPTY_DAYS)).isoformat()
        known = {s: d for s, d in (st.get("empty_since") or {}).items() if d > since}
        rec = run(today, how, grouped=lambda d: dh.shared_session(d, today.isoformat()),
                  go=lambda: dh.quiet(datetime.now(_ET)), busy=rebuilt_through, skip=sorted(known))
        rec["empty_since"] = {**known, **{s: today.isoformat() for s in rec.pop("empty")}}
        rec["done"] = rec["count"]["ended"] in ("done", "cap")
        rec["server"] = dh._server["name"]
        _save(rec)
        n = rec["count"]
        _log.warning("[daily-phantom] %s %s on %s: %d sessions judged (%d unread, %d short); %d stored D rows of %d tickers "
                     "the vendor's grouped daily lacks; %d per-ticker reads: %d %s, %d the per-ticker daily has, %d "
                     "tickers the vendor answers nothing for (left; %d more not asked again), priced rows kept: %d live, %d renamed, "
                     "%d not known, %d by the flat-only mode, %d rebuilt; %d raced, %d failed, %d W/M rewritten, %d W/M left; gaps %s: %d half-day, %d after a rebuild, %d lone flat W/M %s; %s; e.g. %s; renamed %s", today, how, rec["server"], n["sessions"], n["unread"], n["short"], n["rows"],
                     n["tickers"], n["read"], n["removed"] if how in ("on", "flat") else n["to_remove"],
                     "removed" if how in ("on", "flat") else "to remove", n["vendor_has"], n["unconfirmed"], n["skipped"], n["kept_live"],
                     n["kept_renamed"], n["kept_pending"], n["kept_priced"], n["kept_rebuilt"], n["raced"],
                     n["failed"], n["wm_rewritten"], n["wm_left"], rec["gaps"], n["gaps_half"], n["gaps_rebuilt"],
                     n["wm_orphans"], "removed" if rec["gaps"] == "on" and how in ("on", "flat") else "listed", n["ended"],
                     "; ".join(f"{s} {','.join(v[-3:])}" for s, v in list(rec["tickers"].items())[:SHOWN]),
                     ", ".join(f"{s}->{t}" for s, t in list(rec["renamed"].items())[:SHOWN]) or "none")
        _status.update(running=False, ended=n["ended"])
        return rec
    except Exception as e:  # noqa: BLE001 - the loop goes on
        _status.update(running=False, ended="failed")
        _log.warning("[daily-phantom] the pass failed: %s", type(e).__name__)
        return None


def _cli(argv: Sequence[str]) -> int:
    cmd, rest = (argv[0], list(argv[1:])) if argv else ("", [])
    if cmd == "report":
        st = _load()
        print(st.get("day"), st.get("mode"), st.get("server"), json.dumps(st.get("count")))
        for s, v in sorted((st.get("tickers") or {}).items()):
            print(s, " ".join(v))
        for s, v in sorted((st.get("gap_rows") or {}).items()):
            print(s, "gap", " ".join(v))
        for s, v in sorted((st.get("wm_orphans") or {}).items()):
            print(s, "lone", ", ".join(v))
        return 0
    if cmd == "undo" and rest:
        night = None if rest[0] == "ALL" else int(rest[0])
        print(json.dumps(undo(night, rest[1:])))
        return 0
    print((__doc__ or "").split("BY HAND", 1)[-1])
    return 2


if __name__ == "__main__":
    raise SystemExit(_cli(sys.argv[1:]))
