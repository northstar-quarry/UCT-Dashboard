"""EVERY STORED DAILY ROW OF THE LAST SESSIONS SETTLED TO THE VENDOR'S GROUPED DAILY BAR, ON EVERY TIER (2026-12-20).
ONE SWITCH: BARS_DAILY_SETTLE.

WHY. A chart is painted from the device copy (the D pack, built from the WORKER's store) and then answered by /api/bars
(BARS-API's store); where the two rows of a session differ the client replaces the painted row, a visible repaint
(17-24% of the staged-repaint misses). Nothing made the two stores' DAILY rows agree: pack_reconcile compares 5 / 15 /
30 / 60 only (D is counted), settle_share is intraday, one_writer only measures D. Each tier wrote a session's daily row
from its own snapshot polls (`bars_live_store._daily_poll_once`) and deltas, at its own times, so a block reported late,
or a print the vendor later took back, lands on one tier and not the other. Measured read only 2026-12-20 on both
production stores against the vendor's grouped daily of the 13 sessions 12-02..12-18 (read 12-20):
  * bars-api: 404 to 938 rows a session other than the vendor's (11.4k to 11.9k equal), nearly all VOLUME only, both
    ways (PHG 12-16 1,040,103 against the vendor's 890,103; RZLV 12-09 7,913,722 against 7,515,134), 133-178 a session
    with a price too (more than half of them a 6-decimal price beside the vendor's 4);
  * worker: 23-25 a session (its pre-open re-read, `ffseed_preopen.daily_back`, re-reads main-pack symbols), but 4,282 on
    its newest session (12-18), every one short of the vendor's volume;
  * 185 (bars-api) and 218 (worker) rows over 10 sessions on ANOTHER PRICE BASIS: a reverse split after the session that
    the vendor's adjusted answer carries and the store has not re-based yet (RUBI, DCX, COOT, FULC ...): the split
    repair's, never this pass's.
Neither tier's daily was vendor-proven (bars-api's vendor_check_log holds no D row).

THE RULE. On each tier, for each of the last SESSIONS sessions strictly BEFORE today (a session's grouped answer is read
on a later day than the session: published and complete), the vendor's GROUPED daily bar (Massive, adjusted = split
adjusted, no dividend adjustment: the store's one basis), read once a day for all three servers
(`bars_daily_holes.shared_session`: proven status OK, adjusted, every row, a whole market; the copy in R2), the session
judged only where its answer holds MARKET_SHARE of the median full session read (a half day: HALF_SHARE). Every stored
D row of a ticker the answer holds is compared AS STORED (`bars_sqlite.stored_image` of the vendor's bar, the store's
grain); a row that differs is SETTLED to the vendor's bar, unless (each left as it is, and counted):
  * `basis`: its open is not the vendor's within AGREE (another price basis: a split the store has not taken, or another
    source's row), or a price is unreadable;
  * `subpenny`: a price under SUBPENNY (the grain is a visible share of it: bars_regrain's own rule); `zero`;
  * `newest`: it is the ticker's NEWEST stored daily row (it may still be forming, and the read path's delta re-reads it,
    `bars_fetch._delta_daily`, from the per-ticker answer: settled once the next session is stored, never fought);
  * `listing`: a row of an EARLIER listing (`listing_break`: a break after it in the stored series);
  * `held`: a row an un-reverted split / junction / heal / basis repair or the daily-hole repair wrote (its undo is
    compare-and-set on what it wrote: never moved under it);
  * `corrected`: a corrections-ledger entry on that session; `rebuilt`: the daily is served from bars_rebuild's series;
    `split_pending`: a split the split check has not finished or was told to leave;
  * an index or Yahoo-only symbol is never compared (no grouped bar); a stored row the answer lacks is the phantom
    pass's (`bars_daily_phantom`), a session the store lacks the hole repair's (`bars_daily_holes`).
WEEKS AND MONTHS of a settled session: a stored W / M row equal to the period resampled from the daily as stored
(`bars_fetch._wm_differs`) is rewritten to the period resampled from the settled daily; one that is not (or an undo
restored, or a repair holds) is left alone and counted (`wm_left`).
THE WRITE, per ticker, ALL OR NOTHING: one transaction under the store's write lock; every row changed only while it is
still exactly as read (a race rolls the ticker back, `raced`); each row's pre- and post-image logged in
`daily_settle_undo` IN THE SAME TRANSACTION; the series' revs moved (`bump_series_revs`, history from the oldest row),
stamped (`_stamp_txn`), tracked (`_track`); then history_rev of D / W / M raised (`bars_daily_holes._moved`) and this
process's served caches dropped.

WHERE / WHEN. Each of the three servers settles its OWN store (bars-api, the worker, web), from the daily-hole repair's
loop (`bars_daily_holes.start`: leader only), inside its quiet windows (`bars_daily_holes.quiet`), ONCE A WINDOW: the
morning one (05:00-08:45 ET) and the evening one (17:15-20:00 ET; the worker's from 17:45). The evening pass settles the
session before today (by then no longer a ticker's newest row) BEFORE the worker's nightly packs (20:15 ET,
`ffseed.BUILD_AFTER_MIN`), so that night's D pack carries the settled rows; and the worker's build itself runs the
evening pass first if the loop did not finish it (`before_build`, from `ffseed._nightly`, bounded by BUDGET_S). Bounded:
MAX_ROWS rows a pass; the quiet condition is checked before every session read and every ticker.
COST: no per-ticker read at all: the SESSIONS grouped answers (one vendor read a session a day for all three servers,
the same R2 copies the phantom pass reads).

⭐ (2026-12-26) THE DEEP PASS: ONCE A WEEK THE MORNING PASS JUDGES DEEP_SESSIONS (MAX_SESSIONS) SESSIONS, NOT SESSIONS.
WHY. A session leaves the window SESSIONS sessions after it traded, and nothing compares it after that: a row that differed
then (a late-reported block one tier took and the other did not, or every session older than the window on the day this
pass was armed) differs for good. The cloud rig of 2026-12-26 drew the device's D copy (the worker's) and then the
server's answer (bars-api's) on exactly those rows: WMB D 2026-12-02 volume 8,810,228 -> 9,593,929 (+8.9%), BKNG D
2026-12-02 9,247,348 -> 10,979,549 (+18.7%), NVO 12-01, GLD 11-20, PNC 11-19, ATI / KO / KKR 10-13: every one older than
the window, on 113 staged switches (the week and month in progress built from them moved with them: WMB W 2026-12-04).
So the first morning pass, and then one a week (DEEP_EVERY_DAYS, counted from the last deep pass that FINISHED: one
capped or cut short is taken again the next morning), judges the last DEEP_SESSIONS sessions by the same rules, on both
tiers, so both hold the vendor's bar and the next build's D pack is what /api/bars serves. Its cost is the deeper
sessions' grouped answers (shared through R2 as every session's) and their comparison. BARS_DAILY_SETTLE_DEEP_SESSIONS
(at most MAX_SESSIONS) ⛔ DEFAULTS TO 0, NO DEEP PASS: BARS_DAILY_SETTLE is "1" on both tiers, so a default above the
window would have written 60 sessions on bars-api the first morning after a merge, alone and undried. Arming is setting
the knob (60) on bars-api AND the worker on one evening after the build, so both take their first deep pass the same
morning and the next pack and /api/bars agree together. ⛔ Only a deep pass that WROTE ("on") and FINISHED ("done", not
"cap" and not cut short) starts the 7 days: a dry one reports and runs again each morning until the switch is "1", so
dry never spends the live pass's slot.

ONE SWITCH: BARS_DAILY_SETTLE = "dry" (default, on web only when set by name, `bars_daily_holes.wanted`: the same reads and comparison; ONE line `[daily-settle] dry ...` with the
counts and the largest differences; the list kept in DATA_DIR/bars_daily_settle.json; writes nothing) | "1" | "undo"
(every logged row put back, once a day) | "0" (off: no read).
Knobs: BARS_DAILY_SETTLE_SESSIONS (10; at most MAX_SESSIONS), BARS_DAILY_SETTLE_ROWS (rows a pass).
BY HAND: `python -m api.services.bars_daily_settle report` (the last pass), `... undo <YYYYMMDD | ALL> [TICKER ...]`.
"""
from __future__ import annotations

import json
import logging
import os
import sqlite3
import sys
import time
from datetime import date, datetime, timedelta
from typing import Callable, Dict, List, Optional, Sequence, Tuple
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

ENV = "BARS_DAILY_SETTLE"
SESSIONS_DEFAULT = 10
MAX_SESSIONS = 60
DEEP_EVERY_DAYS = 7              # the deep pass (see the header), at most once in this many days
ROWS_DEFAULT = 20000
AGREE = 0.005                    # the stored open is the vendor's, to this much: one price basis
SUBPENNY = 0.01
MARKET_SHARE = 0.9
HALF_SHARE = 0.7
ATTEMPTS = 6                     # passes begun in one window
BUDGET_S = 900.0                 # the worker build's own pass, at most
STATE_FILE = "bars_daily_settle.json"
SHOWN = 15
_UNDO_DDL = ("CREATE TABLE IF NOT EXISTS daily_settle_undo (at_ms INTEGER NOT NULL, night INTEGER NOT NULL, "
             "ticker TEXT NOT NULL, tf TEXT NOT NULL, ts INTEGER NOT NULL, o REAL, h REAL, l REAL, c REAL, v REAL, "
             "po REAL, ph REAL, pl REAL, pc REAL, pv REAL, undone REAL, PRIMARY KEY (at_ms, ticker, tf, ts)) WITHOUT ROWID")
#: the D rows another repair holds (its undo is compare-and-set on what it wrote), beside bars_regrain's list
_HELD_D = ("SELECT ts FROM d_basis_undo WHERE ticker=? AND tf=? AND reverted IS NULL",
           "SELECT ts FROM daily_holes_log WHERE ticker=? AND tf=? AND undone IS NULL")
_LEFT = ("basis", "subpenny", "zero", "newest", "listing", "held", "corrected", "rebuilt", "split_pending")
_status: dict = {"running": False, "ended": None}


def mode() -> str:
    """"off" | "dry" | "on" | "undo"."""
    v = os.environ.get(ENV, "dry").strip().lower()
    return {"1": "on", "on": "on", "true": "on", "yes": "on", "undo": "undo", "0": "off", "off": "off",
            "false": "off", "no": "off"}.get(v, "dry")


def _knob(name: str, default: int, top: Optional[int] = None) -> int:
    try:
        n = max(1, int(os.environ.get(name) or default))
    except ValueError:
        n = default
    return min(n, top) if top else n


def sessions_back() -> int:
    return _knob("BARS_DAILY_SETTLE_SESSIONS", SESSIONS_DEFAULT, MAX_SESSIONS)


def deep_sessions() -> int:
    """The deep pass's window (the header): BARS_DAILY_SETTLE_DEEP_SESSIONS, at most MAX_SESSIONS; default and 0 = none."""
    try:
        n = int(os.environ.get("BARS_DAILY_SETTLE_DEEP_SESSIONS") or 0)
    except ValueError:
        n = 0
    return max(0, min(n, MAX_SESSIONS))


def deep_due(today: date, st: dict) -> bool:
    """Is a deep pass due today, by the record `st` (`deep_on`: the day the last finished one ran)?"""
    if deep_sessions() <= sessions_back():
        return False
    try:
        last = date.fromisoformat(str(st.get("deep_on")))
    except ValueError:
        return True
    return (today - last).days >= DEEP_EVERY_DAYS


def max_rows() -> int:
    return _knob("BARS_DAILY_SETTLE_ROWS", ROWS_DEFAULT)


def _iso(ymd: int) -> str:
    s = str(int(ymd))
    return f"{s[:4]}-{s[4:6]}-{s[6:]}"


def _ymd(d: date) -> int:
    return int(d.strftime("%Y%m%d"))


def askable(sym: str) -> bool:
    """A symbol the grouped answer can hold: on the NYSE calendar, not an index, not Yahoo-only."""
    from api.services import bars_daily_phantom
    return bars_daily_phantom.askable(sym)


# ---- what is compared --------------------------------------------------------------------------------------------

def window(today: date, n: Optional[int] = None) -> List[int]:
    """The `n` sessions (YYYYMMDD, newest first) strictly before `today`, half days included."""
    from api.services import bars_fetch
    n = sessions_back() if n is None else n
    out, d = [], today - timedelta(days=1)
    while len(out) < n:
        if bars_fetch._is_trading_day_ymd(d):
            out.append(_ymd(d))
        d -= timedelta(days=1)
    return out


def _half(ymd: int) -> bool:
    from api.services import bars_fetch
    return bars_fetch._session_close_minutes(int(ymd)) < 16 * 60


def stored_day(ymd: int) -> Dict[str, tuple]:
    """{ticker: (o, h, l, c, v)} of every stored D row of session `ymd` (this store)."""
    from api.services import bars_sqlite
    return {str(r[0]): tuple(r[1:6]) for r in bars_sqlite._conn().execute(
        "SELECT ticker, o, h, l, c, v FROM ohlcv WHERE tf='D' AND ts=?", (int(ymd),)).fetchall()}


def image(bar: tuple) -> tuple:
    """The vendor's (o, h, l, c, v) as this store would hold it (`bars_sqlite.stored_image`: the grain)."""
    from api.services import bars_sqlite
    return tuple(bars_sqlite.stored_image(dict(zip("ohlcv", bar[:5]), t="x")))


def kind(old: tuple, new: tuple) -> Optional[str]:
    """None: the stored row IS the vendor's. Else "vol" | "grain" | "price" (settled) or "basis" | "subpenny" | "zero"
    (left)."""
    from api.services.bars_fetch import same_price
    try:
        o = tuple(float(x) for x in old[:4]) + (int(old[4] or 0),)
        n = tuple(float(x) for x in new[:4]) + (int(new[4] or 0),)
    except (TypeError, ValueError, IndexError):
        return "basis"
    if o == n:
        return None
    if not all(x > 0 for x in n[:4]):
        return "zero"
    if min(o[:4]) < SUBPENNY or min(n[:4]) < SUBPENNY:
        return "subpenny"
    if o[0] <= 0 or abs(n[0] / o[0] - 1.0) > AGREE:
        return "basis"
    if o[:4] == n[:4]:
        return "vol"
    if o[4] == n[4] and all(same_price(a, b) for a, b in zip(o[:4], n[:4])):
        return "grain"
    return "price"


def size(old: tuple, new: tuple) -> float:
    """How far apart (relative): the volume's, or the largest price's."""
    try:
        px = max(abs(float(a) / float(b) - 1.0) for a, b in zip(old[:4], new[:4]))
        vol = abs(int(old[4] or 0) - int(new[4] or 0)) / max(1, int(new[4] or 0))
        return max(px, vol)
    except (TypeError, ValueError, ZeroDivisionError):
        return 0.0


def find(sessions: Sequence[int], *, grouped: Callable[[int], Dict[str, tuple]],
         stored: Callable[[int], Dict[str, tuple]], ask: Callable[[str], bool] = askable,
         go: Callable[[], bool] = lambda: True) -> Tuple[Dict[str, Dict[int, tuple]], dict]:
    """({ticker: {session: (stored row, the vendor's image, kind)}} of the rows that differ, the counts). A session whose
    answer failed, or holds under MARKET_SHARE (a half day: HALF_SHARE) of the median full session read, is not judged."""
    n = {"sessions": 0, "unread": 0, "short": 0, "compared": 0, "equal": 0}
    sizes: Dict[int, int] = {}
    per: Dict[int, Dict[str, tuple]] = {}
    for d in sessions:                                   # one answer held at a time: only what differs is kept
        if not go():
            n["cut"] = 1
            break
        try:
            a = grouped(d)
        except Exception as e:  # noqa: BLE001 - not proven: that session is not judged
            n["unread"] += 1
            _log.info("[daily-settle] grouped %s not read: %s", d, type(e).__name__)
            continue
        sizes[d] = len(a)
        diff, eq = {}, 0
        for sym, row in stored(d).items():
            b = a.get(sym)
            if b is None or not ask(sym):
                continue
            new = image(b)
            k = kind(row, new)
            if k is None:
                eq += 1
            else:
                diff[sym] = (tuple(row), new, k)
        per[d] = diff
        n["compared"] += eq + len(diff)
        n["equal"] += eq
        del a
    full = sorted(v for d, v in sizes.items() if not _half(d))
    mid = full[len(full) // 2] if full else (max(sizes.values()) if sizes else 0)
    out: Dict[str, Dict[int, tuple]] = {}
    for d, diff in per.items():
        if sizes[d] < (HALF_SHARE if _half(d) else MARKET_SHARE) * mid:
            n["short"] += 1
            continue
        n["sessions"] += 1
        for sym, x in diff.items():
            out.setdefault(sym, {})[d] = x
    return out, n


# ---- one ticker ----------------------------------------------------------------------------------------------------

def _held(c, sym: str, tf: str) -> set:
    """The keys of `sym` / `tf` a repair holds (bars_regrain's list, the daily basis repair's, the hole repair's)."""
    from api.services import bars_regrain
    out = set(bars_regrain._held_keys(c, sym, tf))
    if tf == "D":
        for sql in _HELD_D:
            try:
                out.update(int(r[0]) for r in c.execute(sql, (sym, tf)).fetchall())
            except sqlite3.OperationalError:
                pass
    return out


def screen(sym: str, days: Sequence[int]) -> Dict[str, set]:
    """{reason: the sessions of `days` left for it}: the ticker's newest stored row, a row of an earlier listing, a row
    a repair holds, a corrected session. READ ONLY."""
    from api.services import bars_corrections, bars_sqlite, listing_break
    c = bars_sqlite._conn()
    days = sorted(int(d) for d in days)
    rows = c.execute("SELECT ts, c FROM ohlcv WHERE ticker=? AND tf='D' AND ts>=? ORDER BY ts",
                     (sym, days[0])).fetchall()
    ts = [int(r[0]) for r in rows]
    out: Dict[str, set] = {"newest": {d for d in days if not ts or d >= ts[-1]}}
    first = ts[listing_break.start_index(ts, [r[1] for r in rows])] if ts else days[0]
    out["listing"] = {d for d in days if d < first}
    out["held"] = set(days) & _held(c, sym, "D")
    fixed = bars_corrections.entries_for(sym, "D", "store") or {}
    out["corrected"] = {d for d in days if _iso(d) in fixed}
    return out


def left(sym: str, days: Sequence[int], *, busy: Callable[[str], bool], split: set,
         skip: Sequence[str] = ()) -> Dict[int, str]:
    """{session: why its row is left as it is} for the sessions of `days` a screen leaves: THE ONE ORDER of the screens
    (a rebuilt series, a pending split, then `screen`'s own: newest, listing, held, corrected; the first that applies
    names the row). This pass's loop (`run`) and the worker's final pass before its packs (ffseed_daily_final, which
    `skip`s the reasons a ticker's newest row cannot have) both ask here, so the two can never drift."""
    days = [int(d) for d in days]
    if busy(sym):
        return dict.fromkeys(days, "rebuilt")
    if _norm(sym) in split:
        return dict.fromkeys(days, "split_pending")
    out: Dict[int, str] = {}
    for why, ds in screen(sym, days).items():
        if why in skip:
            continue
        for d in ds:
            if d in days:
                out.setdefault(d, why)
    return out


def _raw(sym: str, tf: str) -> Dict[int, tuple]:
    from api.services import bars_corrections, bars_fetch as bf
    with bars_corrections.raw_reads():
        return {int(r[0]): tuple(r[:6]) for r in bf.read_newest(sym, tf, 60000) or []}


def periods(sym: str, new: Dict[int, tuple], *, daily: Optional[Dict[int, tuple]] = None,
            held: Optional[Callable[[str], Dict[int, tuple]]] = None) -> Tuple[Dict[str, list], int]:
    """({tf: [(key, stored row, the period's image from the settled daily)]}, how many affected W / M rows are left
    alone): the weeks and months of the settled sessions whose stored row is the resample of the daily AS STORED."""
    from api.services import bars_fetch as bf, bars_sqlite
    daily = _raw(sym, "D") if daily is None else daily
    held = held or (lambda tf: _raw(sym, tf))
    after = dict(daily)
    for d, v in new.items():
        if d in after:
            after[d] = (d, *v[:5])
    c = bars_sqlite._conn()
    out, left = {}, 0
    for tf, resample in (("W", bf._resample_weekly_iso), ("M", bf._resample_monthly_iso)):
        keys = {bf._wm_key_of(tf, d) for d in new}
        rows = held(tf)
        if not rows or not any(k in rows for k in keys):
            continue
        hold = bf._wm_reverted_keys(sym, tf) | _held(c, sym, tf)

        def by_key(rs):
            served = bf._fmt_sqlite_bars([rs[k] for k in sorted(rs)], "D", sym)
            return {int(p["t"].replace("-", "")): p for p in resample(served, sym)} if served else {}
        before, now = by_key(daily), by_key(after)
        for k in sorted(keys):
            r = rows.get(k)
            if r is None:
                continue
            p, q = before.get(k), now.get(k)
            if k in hold or p is None or q is None or bf._wm_differs(r, p):
                left += 1
                continue
            img = tuple(bars_sqlite.stored_image(q))
            if tuple(r[1:6]) != img:
                out.setdefault(tf, []).append((k, r, img))
    return out, left


def settle(sym: str, at_ms: int, night: int, rows: Dict[int, tuple], plan: Dict[str, list]) -> bool:
    """One transaction: the W / M of `plan`, then the D `rows` ({session: (stored, new)}), each only while as read,
    every one logged. False (and nothing written) when any of them changed since it was read."""
    from api.services import bars_sqlite as bs
    sym = sym.upper()
    items = [(tf, int(k), tuple(r[1:6]), tuple(p)) for tf, xs in plan.items() for k, r, p in xs]
    items += [("D", int(d), tuple(old[:5]), tuple(new[:5])) for d, (old, new) in sorted(rows.items())]
    with bs._WRITE_LOCK:
        c = bs._conn()
        if c.in_transaction:
            c.commit()
            bs._committed(c)
        c.execute("BEGIN IMMEDIATE")
        try:
            c.execute(_UNDO_DDL)
            for tf, k, pre, post in items:
                cur = c.execute("UPDATE ohlcv SET o=?, h=?, l=?, c=?, v=? WHERE ticker=? AND tf=? AND ts=? AND o IS ? "
                                "AND h IS ? AND l IS ? AND c IS ? AND v IS ?", (*post, sym, tf, k, *pre))
                if cur.rowcount != 1:
                    c.rollback()
                    bs._rolled_back(c)
                    return False
                c.execute("INSERT OR REPLACE INTO daily_settle_undo VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)",
                          (int(at_ms), int(night), sym, tf, k, *pre, *post))
            tfs = sorted({tf for tf, *_x in items})
            for tf in tfs:
                bs.bump_series_revs(c, [(sym, tf)], history=True,
                                    changed_from=min(k for t, k, *_x in items if t == tf))
            keys = [(sym, tf) for tf in tfs]
            bs._stamp_txn(c, keys)
            c.commit()
            bs._committed(c)
        except BaseException:
            c.rollback()
            bs._rolled_back(c)
            raise
    bs._track(tuple(keys))
    _after_write(sym, min(rows))
    return True


def _after_write(sym: str, oldest: int) -> None:
    from api.services import bars_daily_holes as dh, intraday_split_heal as ish
    dh._moved(sym, dh._oldest([oldest]))
    ish._invalidate_served_caches(sym, ["D", "W", "M"])


def undo(night: Optional[int] = None, syms: Sequence[str] = ()) -> dict:
    """Put back what a night (None: every night) settled of `syms` (none: every ticker), the latest write first: each
    row only while it still holds what was written. {restored, kept}."""
    from api.services import bars_sqlite as bs
    want = {s.upper() for s in syms}
    q = ("SELECT at_ms, ticker, tf, ts, o, h, l, c, v, po, ph, pl, pc, pv FROM daily_settle_undo WHERE undone IS NULL"
         + (" AND night=?" if night is not None else "") + " ORDER BY ticker, at_ms DESC, tf, ts")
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
                    if c.execute("UPDATE ohlcv SET o=?, h=?, l=?, c=?, v=? WHERE ticker=? AND tf=? AND ts=? AND "
                                 "o IS ? AND h IS ? AND l IS ? AND c IS ? AND v IS ?",
                                 (*pre, sym, tf, k, *post)).rowcount:
                        back.append(r)
                        c.execute("UPDATE daily_settle_undo SET undone=? WHERE at_ms=? AND ticker=? AND tf=? AND ts=?",
                                  (time.time(), int(r[0]), sym, tf, k))
                tfs = sorted({r[2] for r in back})
                for tf in tfs:
                    bs.bump_series_revs(c, [(sym, tf)], history=True,
                                        changed_from=min(int(r[3]) for r in back if r[2] == tf))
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
    _log.warning("[daily-settle] undo %s %s: %s", "ALL" if night is None else night, sorted(want) or "every ticker", out)
    return out


# ---- the pass ------------------------------------------------------------------------------------------------------

def _split_pending() -> Optional[set]:
    from api.services import bars_regrain
    return bars_regrain._split_pending()


def _norm(sym: str) -> str:
    from api.services import split_auto
    return split_auto._norm(sym)


def run(today: date, how: str, *, grouped: Callable[[int], Dict[str, tuple]],
        stored: Optional[Callable[[int], Dict[str, tuple]]] = None, go: Callable[[], bool] = lambda: True,
        write: Optional[Callable[[str, int, int, Dict[int, tuple], Dict[str, list]], bool]] = None,
        plan: Optional[Callable[[str, Dict[int, tuple]], Tuple[Dict[str, list], int]]] = None,
        busy: Callable[[str], bool] = lambda s: False, ask: Optional[Callable[[str], bool]] = None,
        pending: Optional[Callable[[], Optional[set]]] = None, at_ms: Optional[int] = None,
        sessions: Optional[int] = None) -> dict:
    """One pass over this store, over the last `sessions` sessions (None: SESSIONS). Returns the record (counts, the largest
    differences, the tickers settled or to settle)."""
    stored, write, plan, ask = stored or stored_day, write or settle, plan or periods, ask or askable
    night, at_ms = _ymd(today), int(at_ms if at_ms is not None else time.time() * 1000)
    cands, n = find(window(today, sessions), grouped=grouped, stored=stored, ask=ask, go=go)
    n.update(tickers=len(cands), rows=sum(len(v) for v in cands.values()), settled=0, to_settle=0, vol=0, grain=0,
             price=0, raced=0, failed=0, wm_settled=0, wm_left=0, **dict.fromkeys(_LEFT, 0), ended="done")
    top: List[tuple] = []
    listed: Dict[str, List[str]] = {}
    split = (pending or _split_pending)()
    if split is None:
        n["ended"] = "split record unreadable"
        return {"day": today.isoformat(), "mode": how, "count": n, "top": [], "tickers": {}}
    if n.pop("cut", 0):
        n["ended"] = "out of time"
    for sym in sorted(cands):
        if n["ended"] != "done":
            break
        if not go():
            n["ended"] = "out of time"
            break
        if n["settled"] + n["to_settle"] >= max_rows():
            n["ended"] = "cap"
            break
        rows = cands[sym]
        for d, (_o, _n, k) in list(rows.items()):
            if k in _LEFT:
                n[k] += 1
                del rows[d]
        if not rows:
            continue
        try:
            for d, why in left(sym, sorted(rows), busy=busy, split=split).items():
                n[why] += 1
                del rows[d]
            if not rows:
                continue
            p, wm_left = plan(sym, {d: new for d, (_o, new, _k) in rows.items()})
            n["wm_left"] += wm_left
            for d, (old, new, k) in rows.items():
                n[k] += 1
                top.append((size(old, new), sym, d, old, new))
            top = sorted(top, key=lambda x: (-x[0], x[1], x[2]))[:SHOWN]
            listed[sym] = [_iso(d) for d in sorted(rows)]
            if how == "on":
                if write(sym, at_ms, night, {d: (old, new) for d, (old, new, _k) in rows.items()}, p):
                    n["settled"] += len(rows)
                    n["wm_settled"] += sum(len(v) for v in p.values())
                else:
                    n["raced"] += 1
            else:
                n["to_settle"] += len(rows)
                n["wm_settled"] += sum(len(v) for v in p.values())
        except Exception as e:  # noqa: BLE001 - one ticker never ends the pass
            n["failed"] += 1
            _log.warning("[daily-settle] %s: %s", sym, type(e).__name__)
    return {"day": today.isoformat(), "mode": how, "count": n, "tickers": listed,
            "top": [[s, _iso(d), list(o), list(w)] for _z, s, d, o, w in top]}


def line(rec: dict, server: str, slot: str) -> str:
    n = rec["count"]
    on = rec["mode"] == "on"

    def one(t):
        s, d, o, w = t
        if o[:4] == w[:4]:
            return f"{s} {d} v {int(o[4] or 0):,}->{int(w[4] or 0):,}"
        return f"{s} {d} ohlc {'/'.join(f'{x:g}' for x in o[:4])}->{'/'.join(f'{x:g}' for x in w[:4])} v {int(o[4] or 0):,}->{int(w[4] or 0):,}"
    return (f"[daily-settle] {rec['mode']} {server} {rec['day']} {slot}: {n['sessions']} sessions judged ({n['unread']} "
            f"unread, {n['short']} short); {n['compared']} rows compared, {n['equal']} equal; "
            f"{n['settled'] if on else n['to_settle']} {'settled' if on else 'to settle'} of {len(rec['tickers'])} "
            f"tickers ({n['vol']} volume only, {n['grain']} grain, {n['price']} price); left: {n['basis']} basis, "
            f"{n['newest']} newest, {n['held']} held, {n['listing']} listing, {n['corrected']} corrected, "
            f"{n['rebuilt']} rebuilt, {n['split_pending']} split pending, {n['subpenny']} subpenny, {n['zero']} zero; "
            f"W/M {n['wm_settled']} {'rewritten' if on else 'to rewrite'}, {n['wm_left']} left; {n['raced']} raced, "
            f"{n['failed']} failed; {n['ended']}; largest: " + ("; ".join(one(t) for t in rec.get("top") or []) or "none"))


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
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(st, f)
        os.replace(tmp, p)
    except OSError as e:
        _log.warning("[daily-settle] the record could not be saved: %s", type(e).__name__)


def slot(now: datetime) -> str:
    """"am" | "pm": the quiet window a pass belongs to (each settles once)."""
    d = now.astimezone(_ET)
    return "am" if d.hour < 12 else "pm"


def _pass(now: datetime, how: str, go: Callable[[], bool]) -> Optional[dict]:
    """One window's pass on this server (or, `how` "undo", the day's undo). Recorded; never raises."""
    from api.services import bars_daily_holes as dh, bars_rebuild
    today = now.astimezone(_ET).date()
    key = f"{today.isoformat()} {slot(now)}" if how != "undo" else today.isoformat()
    st = _load()
    if st.get("key") == key and st.get("mode") == how and (st.get("done") or int(st.get("attempts") or 0) >= ATTEMPTS):
        return None
    attempts = int(st.get("attempts") or 0) + 1 if st.get("key") == key and st.get("mode") == how else 1
    _save({**st, "key": key, "mode": how, "done": False, "attempts": attempts})
    _status.update(running=True)
    server = dh._server["name"]
    try:
        if how == "undo":
            rec = {"day": today.isoformat(), "mode": how, "undo": undo(None), "count": {"ended": "done"}}
        else:
            deep = slot(now) == "am" and deep_due(today, st)
            rec = run(today, how, grouped=lambda d: dh.shared_session(d, today.isoformat()), go=go,
                      busy=bars_rebuild.active, sessions=deep_sessions() if deep else None)
            if deep:
                rec["deep"] = deep_sessions()
            _log.warning(line(rec, server, slot(now) + (f" deep {deep_sessions()}" if deep else "")))
        rec.update(key=key, attempts=attempts, server=server, done=rec["count"]["ended"] in ("done", "cap"))
        # the last deep pass that WROTE and FINISHED (a dry one, or one capped or cut short, is taken again: `deep_due`)
        finished = rec.get("deep") and how == "on" and rec["count"]["ended"] == "done"
        if finished or st.get("deep_on"):
            rec["deep_on"] = today.isoformat() if finished else st.get("deep_on")
        _save(rec)
        _status.update(running=False, ended=rec["count"]["ended"])
        return rec
    except Exception as e:  # noqa: BLE001 - the loop goes on
        _status.update(running=False, ended="failed")
        _log.warning("[daily-settle] the pass failed: %s", type(e).__name__)
        return None


def tick(now: datetime) -> Optional[dict]:
    """From the daily-hole repair's loop (leader only): once a quiet window. Never raises."""
    from api.services import bars_daily_holes as dh
    how = mode()
    if how == "off" or not dh.quiet(now):
        return None
    return _pass(now, how, go=lambda: dh.quiet(datetime.now(_ET)))


def before_build(asof: date, now: Optional[datetime] = None) -> Optional[dict]:
    """The worker: the evening pass, before the night's packs are built (`ffseed._nightly`), when the loop did not finish
    it (a restart, a busy window). Bounded by BUDGET_S. Never raises."""
    try:
        how = mode()
        if how not in ("dry", "on"):
            return None
        now = now or datetime.now(_ET)
        if slot(now) != "pm":
            return None
        end = time.monotonic() + BUDGET_S
        return _pass(now, how, go=lambda: time.monotonic() < end)
    except Exception as e:  # noqa: BLE001 - the packs are built as the store is
        _log.warning("[daily-settle] the build's pass failed: %s", type(e).__name__)
        return None


def status() -> dict:
    return dict(_status, mode=mode(), sessions=sessions_back())


def _cli(argv: Sequence[str]) -> int:
    cmd, rest = (argv[0], list(argv[1:])) if argv else ("", [])
    if cmd == "report":
        st = _load()
        print(st.get("key"), st.get("mode"), st.get("server"), json.dumps(st.get("count")))
        for t in st.get("top") or []:
            print(*t)
        for s, v in sorted((st.get("tickers") or {}).items()):
            print(s, " ".join(v))
        return 0
    if cmd == "undo" and rest:
        print(json.dumps(undo(None if rest[0] == "ALL" else int(rest[0]), rest[1:])))
        return 0
    print((__doc__ or "").split("BY HAND", 1)[-1])
    return 2


if __name__ == "__main__":
    raise SystemExit(_cli(sys.argv[1:]))
