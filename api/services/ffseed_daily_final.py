"""THE AS-OF SESSION'S DAILY ROWS AT THE VENDOR'S OWN DAILY BAR, RIGHT BEFORE THE PACKS ARE BUILT (2026-12-22).
One switch: FFSEED_DAILY_FINAL (default on; `dry` = counted and logged, nothing written; 0 = off).

WHY (measured read only 2026-12-22 05:46Z on build 20261222T0422Z, as-of 2026-12-21, published 04:49Z). A device paints
a daily chart from its D pack copy and the week / month in progress from the same rows; the chart then reads 30 rows
from the server and redraws every row that differs. Of 200 main tickers' newest pack row, 188 (94%) were not the row
`/api/bars` served: 186 in volume (KO 14,646,823 against 16,611,206, 12%; AAPL 37,758,113 against 39,085,316), 2 in
price too (MU's low 700.00 against 781.66: a print the vendor took back; ALUB's close). The cause, on both pods:
  * the pack is this worker's store, and the worker's row of the as-of session was written ONCE, by the after-close
    daily sweep (`bars_prewarm._daily_freshness_tick`): its D revisions of 30 liquid tickers are all 17:13-17:14 ET,
    2 h 46 min before the extended session ended, and nothing wrote them again before the build read them (23:23 ET).
    The settle leaves a ticker's NEWEST row (`bars_daily_settle` `newest`), and the one pass that reads the as-of
    session's daily again (`ffseed_preopen`) runs AFTER this build is out, from 01:30 ET;
  * bars-api's row is the vendor's grouped daily bar of 20:10 ET (`bars_live_store._daily_final_once`) and, after
    that, the vendor's bar at each daily read (`bars_fetch._delta_daily`): at 05:47Z all 30 were the vendor's bar of
    that minute.
So every device held, from the night's publish until the pre-open build replaced it, a newest daily bar (and a week and
month built from it) that the server did not serve, and every such chart painted twice.

WHAT. After every other pass of the night and immediately before the packs are read (`ffseed._nightly`): the vendor's
GROUPED daily of the as-of session, ONE call, under bars-api's own proof (`bars_live_store.final_grouped`: status OK,
one page, every row stamped that session, at least 80% of the rows this store holds of it; adjusted, this store's one
basis). Every row this store holds of that session that is not the vendor's bar is rewritten to it, at the store's
grain, unless (each left as it is and counted; the SETTLE'S OWN rules and their order, `bars_daily_settle.kind` /
`left`, never restated here: `LEFT` is its tuple without the two that cannot apply to a newest row):
  * `basis`: its open is not the vendor's within 0.5% (another price basis: a split one side has not taken);
    `subpenny`; `zero`;
  * `rebuilt` / `split_pending` / `held` / `corrected`: a series served from the rebuild, a split the split check has
    not finished, a row a repair wrote, a corrections-ledger entry;
  * `unaskable`: a symbol the grouped answer cannot mean (an index, a Yahoo-only symbol: `bars_daily_settle.askable`);
    `impossible`: a vendor bar whose high / low do not hold its open and close; `failed`: its screens raised (that
    ticker alone is skipped).
A row the answer lacks is left (the phantom pass's), a ticker the store holds no row of is never created (the daily
catch-up's). An answer that is not proven, or a read that fails (a 429, a timeout, a budget refusal), is asked again
(TRIES, RETRY_S apart) and then NOTHING is written: the packs are built from the store as it is, and the line says so.
THE WRITE is the settle's: transactions of CHUNK rows under the store's write lock, each row changed ONLY WHILE IT IS
STILL EXACTLY AS READ (a row another writer moved meanwhile is left, `raced`), its pre- and post-image logged in
`ffseed_dfinal_undo` IN THE SAME TRANSACTION (`undo` puts a night back, each row only while it still holds what was
written; kept UNDO_KEEP_DAYS), the revisions moved and stamped exactly as the store's own door moves them
(`bars_sqlite._history_keys`: a row a client may hold and not re-read, a sealed one, moves the HISTORY revision too).
Then the rows are read back and counted (`landed`). The hour is judged at the vendor read, not at the tick's start.

WHAT IT DOES NOT DO. The vendor goes on revising a session's volume for hours (shares, fractional lots: KO 16,611,215
at 05:34Z, 16,611,206 at 05:47Z) and bars-api follows it read by read, so a row can still move after the build. Those
are the pre-open pass's (it publishes the build again) and, between builds, nobody's yet: see the PR's note on a daily
exceptions overlay.

MEASURED ON THE WORKER'S OWN ROWS (read only, 2026-12-22 06:55Z, before any pass had touched them): 12,622 rows held of
12-21; of the 12,499 the vendor's answer holds, 4,621 were already its bar, 7,785 differed in volume alone, 79 in a
price (PAAC's close 10.19 against 10.13), 13 are subpenny and 1 on another basis (FRGT, a split the vendor had applied
since); 123 the answer lacks. Asked UNADJUSTED instead, BOLD / IRE / ZBAO / IMTE read as another basis too (the store
holds them adjusted): adjusted is this store's basis.

COST: one vendor read a night (plus TRIES - 1 at most), one by-date read of the store before and after (20 s cold),
and one write per row that moved (7,864 that night, in transactions of CHUNK rows). NEVER RAISES: the packs are built
whatever happened here, and a failure is logged with its traceback.

BY HAND: `python -m api.services.ffseed_daily_final undo <YYYYMMDD>` puts that session's rows back.
"""
from __future__ import annotations

import logging
import os
import sys
import time
from datetime import date, datetime
from typing import Callable, Dict, Iterable, List, Optional, Sequence, Tuple

from api.services import bars_daily_settle as ds

log = logging.getLogger(__name__)

ENV = "FFSEED_DAILY_FINAL"
#: an unproven answer, or a read that fails, is asked again this often, this far apart, before the packs are built
#: without it
TRIES = 3
RETRY_S = 60.0
#: rows a transaction, and the pause between two (the writers queued behind one get in)
CHUNK = 1000
REST_S = 0.05
#: the largest differences named on the line
SHOWN = 6
#: why a row that differs is left as it is: the settle's own tuple without the two reasons a ticker's NEWEST row can
#: never have (`newest` IS this pass's row; `listing` is a row before a break), then this pass's own
LEFT = tuple(k for k in ds._LEFT if k not in ("newest", "listing")) + ("unaskable", "impossible", "failed")
_WRITTEN = ("vol", "grain", "price")
UNDO_KEEP_DAYS = 14
_UNDO_DDL = ("CREATE TABLE IF NOT EXISTS ffseed_dfinal_undo (at_ms INTEGER NOT NULL, ts INTEGER NOT NULL, "
             "ticker TEXT NOT NULL, o REAL, h REAL, l REAL, c REAL, v REAL, po REAL, ph REAL, pl REAL, pc REAL, pv REAL, "
             "undone REAL, PRIMARY KEY (at_ms, ticker, ts)) WITHOUT ROWID")
_SWAP = ("UPDATE ohlcv SET o=?, h=?, l=?, c=?, v=? WHERE ticker=? AND tf='D' AND ts=? AND o IS ? AND h IS ? AND l IS ? "
         "AND c IS ? AND v IS ?")


def mode() -> str:
    """"on" | "dry" | "off"."""
    v = os.environ.get(ENV, "1").strip().lower()
    return {"0": "off", "off": "off", "false": "off", "no": "off", "dry": "dry"}.get(v, "on")


def _grouped(iso: str, held: int) -> tuple:
    from api.services import bars_live_store
    return bars_live_store.final_grouped(iso, held, adjusted=True, activity="ffseed_daily_final")


def _too_early(asof: date, now: datetime) -> bool:
    """Is `now` before the vendor's daily bar of `asof` can be final (bars-api's own hour: FINAL_FROM_MIN on that day)?"""
    from api.services import bars_live_store
    return (now.date(), now.hour * 60 + now.minute) < (asof, bars_live_store.FINAL_FROM_MIN)


def default_why(ymd: int) -> Optional[Callable[[str], Optional[str]]]:
    """sym -> why its row of `ymd` is left as it is, or None: the settle's own screens in the settle's own order
    (`bars_daily_settle.left`). None when the split record cannot be read: then nothing is written at all."""
    from api.services import bars_rebuild
    pending = ds._split_pending()
    if pending is None:
        return None
    return lambda sym: ds.left(sym, [ymd], busy=bars_rebuild.active, split=pending, skip=("newest", "listing")).get(ymd)


def judge(held: Dict[str, tuple], vendor: Iterable[tuple], why: Callable[[str], Optional[str]],
          ask: Optional[Callable[[str], bool]] = None) -> Tuple[Dict[str, Tuple[tuple, tuple]], dict, List[tuple]]:
    """({ticker: (its row as read, the vendor's bar as this store holds it)} to write, the counts, the largest
    differences). `held`: this store's rows of the session; `vendor`: (ticker, ymd, o, h, l, c, v) of the proven answer.
    One ticker's screens raising costs that ticker alone (`failed`)."""
    ask = ask or ds.askable
    n = dict(vendor=0, stored=len(held), same=0, differ=0, not_held=0, vol=0, grain=0, price=0, **dict.fromkeys(LEFT, 0))
    want: Dict[str, Tuple[tuple, tuple]] = {}
    top: List[tuple] = []
    for sym, _ymd, o, h, l, c, v in vendor:
        n["vendor"] += 1
        old = held.get(sym)
        if old is None:
            n["not_held"] += 1
            continue
        try:
            new = ds.image((o, h, l, c, v))
            k = ds.kind(old, new)
            if k is None:
                n["same"] += 1
                continue
            n["differ"] += 1
            if k in _WRITTEN:
                k = ("unaskable" if not ask(sym) else
                     "impossible" if not new[2] <= min(new[0], new[3]) <= max(new[0], new[3]) <= new[1] else
                     why(sym) or k)
        except Exception as e:  # noqa: BLE001 - one ticker never ends the pass
            log.info("[ffseed-dfinal] %s left: its screens failed (%s)", sym, type(e).__name__)
            k = "failed"
        n[k] += 1
        if k in _WRITTEN:
            want[sym] = (tuple(old[:5]), new)
            top.append((ds.size(old, new), sym, tuple(old), new))
    return want, n, sorted(top, key=lambda x: (-x[0], x[1]))[:SHOWN]


def _swap(c, ymd: int, items: Sequence[Tuple[str, tuple, tuple]]) -> List[str]:
    """Inside `c`'s open write transaction: each (ticker, the row as read, the row to write) of session `ymd` changed ONLY
    WHILE IT STILL HOLDS EXACTLY what was read; the tickers changed, their D revisions moved as the store's own door
    moves them (`bars_sqlite.put_bars_many`: `_history_keys`, judged BEFORE the write, sets the history revision of a
    row a client may hold and not re-read) and stamped."""
    from api.services import bars_sqlite as bs
    hist = bs._history_keys(c, "D", [(s, "D", int(ymd), *post) for s, _pre, post in items])
    done: List[str] = []
    for s, pre, post in items:
        if c.execute(_SWAP, (*post, s, int(ymd), *pre)).rowcount == 1:
            done.append(s)
    if done:
        keys, ok = [(s, "D") for s in done], set(done)
        h = {k: v for k, v in hist.items() if k[0] in ok}
        bs.bump_series_revs(c, keys, history=h, changed_from=h)
        bs._stamp_txn(c, keys)
    return done


def _txn(fn: Callable) -> List[str]:
    """`fn(c)` in one BEGIN IMMEDIATE transaction under the store's write lock (the settle's frame); then the tickers it
    changed are tracked and their served caches dropped."""
    from api.services import bars_sqlite as bs, intraday_split_heal as ish
    with bs._WRITE_LOCK:
        c = bs._conn()
        if c.in_transaction:
            c.commit()
            bs._committed(c)
        c.execute("BEGIN IMMEDIATE")
        try:
            c.execute(_UNDO_DDL)
            done = fn(c)
            c.commit()
            bs._committed(c)
        except BaseException:
            c.rollback()
            bs._rolled_back(c)
            raise
    if done:
        bs._track(tuple((s, "D") for s in done))
        for s in sorted(set(done)):
            ish._invalidate_served_caches(s, ["D", "W", "M"])
    return done


def write(ymd: int, want: Dict[str, Tuple[tuple, tuple]], at_ms: int,
          rest: Callable[[float], None] = time.sleep) -> Tuple[int, int]:
    """(rows written, rows left because they changed since they were read): `want` in transactions of CHUNK rows under
    the store's write lock, each row changed only while it is exactly as read and logged in the same transaction
    (the settle's write, `bars_daily_settle.settle`)."""
    syms, done, raced = sorted(want), 0, 0
    for i in range(0, len(syms), CHUNK):
        if i:
            rest(REST_S)
        part = [(s, tuple(want[s][0]), tuple(want[s][1])) for s in syms[i:i + CHUNK]]

        def one(c, part=part, first=not i):
            if first:
                c.execute("DELETE FROM ffseed_dfinal_undo WHERE at_ms < ?", (int(at_ms) - UNDO_KEEP_DAYS * 86_400_000,))
            got = _swap(c, ymd, part)
            ok = set(got)
            c.executemany("INSERT OR REPLACE INTO ffseed_dfinal_undo VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)",
                          [(int(at_ms), int(ymd), s, *pre, *post) for s, pre, post in part if s in ok])
            return got
        n = len(_txn(one))
        done += n
        raced += len(part) - n
    return done, raced


def undo(ymd: int, syms: Sequence[str] = ()) -> dict:
    """Put back what this pass wrote of session `ymd` (of `syms`; none: every ticker), the latest write first: a row
    only while it still holds exactly what was written. {restored, kept}."""
    want = {x.upper() for x in syms}
    out = {"restored": 0, "kept": 0}

    def one(c):
        rows = [r for r in c.execute("SELECT at_ms, ticker, o, h, l, c, v, po, ph, pl, pc, pv FROM ffseed_dfinal_undo "
                                     "WHERE undone IS NULL AND ts=? ORDER BY at_ms DESC", (int(ymd),)).fetchall()
                if not want or r[1] in want]
        back: List[str] = []
        for at, s, *img in rows:                         # one at a time: a ticker written twice goes back step by step
            if _swap(c, ymd, [(s, tuple(img[5:10]), tuple(img[:5]))]):
                c.execute("UPDATE ffseed_dfinal_undo SET undone=? WHERE at_ms=? AND ticker=? AND ts=?",
                          (time.time(), at, s, int(ymd)))
                back.append(s)
        out["restored"], out["kept"] = len(back), len(rows) - len(back)
        return back
    _txn(one)
    log.warning("[ffseed-dfinal] undo %s %s: %s", ymd, sorted(want) or "every ticker", out)
    return out


def run(asof: date, how: str = "on", *, clock: Optional[Callable[[], datetime]] = None,
        grouped: Optional[Callable[[str, int], tuple]] = None,
        stored: Optional[Callable[[int], Dict[str, tuple]]] = None,
        why: Optional[Callable[[str], Optional[str]]] = None,
        sleep: Callable[[float], None] = time.sleep) -> dict:
    """One pass for `asof` (module doc). {"skipped": why} when nothing could be judged, else the counts. `clock`: the
    hour, read when the vendor is about to be asked (never the tick's start: the night's passes take hours)."""
    from api.services import ffseed
    t0 = time.monotonic()
    ymd, iso = int(asof.strftime("%Y%m%d")), asof.isoformat()
    stored = stored or ds.stored_day
    held = stored(ymd)
    if not held:
        return {"asof": iso, "skipped": "no row of the session is stored"}
    if _too_early(asof, (clock or (lambda: datetime.now(ffseed.ET)))()):
        return {"asof": iso, "skipped": "before the session's daily bar is final"}
    vendor, err = None, "not asked"
    for i in range(TRIES):
        try:
            vendor, err = (grouped or _grouped)(iso, len(held))
        except Exception as e:  # noqa: BLE001 - a 429, a timeout, a budget refusal: a try like an unproven answer
            vendor, err = None, f"an error ({type(e).__name__})"
        if vendor is not None:
            break
        if i + 1 < TRIES:
            sleep(RETRY_S)
    if vendor is None:
        return {"asof": iso, "skipped": f"the vendor's answer was {err}, {TRIES} times", "stored": len(held)}
    why = why or default_why(ymd)
    if why is None:
        return {"asof": iso, "skipped": "the split record is unreadable", "stored": len(held)}
    vendor = list(vendor)
    want, n, top = judge(held, vendor, why)
    out = {"asof": iso, "mode": how, **n, "written": 0, "raced": 0, "landed": 0, "top": top}
    after = held
    if how == "on" and want:
        out["written"], out["raced"] = write(ymd, want, int(time.time() * 1000), sleep)
        after = stored(ymd)
        out["landed"] = sum(1 for s, (_old, new) in want.items() if s in after and ds.kind(after[s], new) is None)
    out["kept"] = kept(held, after, vendor)
    out["secs"] = round(time.monotonic() - t0, 1)
    return out


def kept(held: Dict[str, tuple], after: Dict[str, tuple], vendor: Sequence[tuple]) -> List[str]:
    """(2026-12-23, ffseed_dfirst) The stored tickers whose row of the session this pass did NOT make the vendor's: the
    answer lacks them, or their row differs and was left (`left`, `unaskable`, `impossible`, `failed`), or its write did
    not land. The evening D leaves them out (their row may not be the server's, whose own pass rewrote it)."""
    vend = {sym: (o, h, l, c, v) for sym, _ymd, o, h, l, c, v in vendor}
    out = []
    for sym in held:
        bar = vend.get(sym)
        if bar is None:
            out.append(sym)
            continue
        try:
            new = ds.image(bar)
            row = after.get(sym)
            if row is None or ds.kind(row, new) is not None:
                out.append(sym)
        except Exception:  # noqa: BLE001 - cannot tell: kept
            out.append(sym)
    return sorted(out)


def line(st: dict) -> str:
    if st.get("skipped"):
        return (f"[ffseed-dfinal] as-of {st['asof']}: NOT DONE ({st['skipped']}): the D pack is built from the store "
                f"as it is")
    shown = "; ".join(f"{s} {old} -> {new}" for _sz, s, old, new in st["top"]) or "none"
    return (f"[ffseed-dfinal] {st['mode']} as-of {st['asof']}: {st['vendor']} vendor rows, {st['stored']} stored, "
            f"{st['same']} already the vendor's, {st['differ']} not ({st['vol']} volume only, {st['grain']} grain, "
            f"{st['price']} price); {st['written']} written, {st['landed']} now the vendor's, {st['raced']} changed "
            f"since read; left {({k: st[k] for k in LEFT if st[k]})}, {st['not_held']} not held; in {st['secs']} s; "
            f"largest: {shown}")


def before_build(asof: date, clock: Optional[Callable[[], datetime]] = None) -> Optional[dict]:
    """The worker's last step before the night's packs are read (`ffseed._nightly`). Off: None. Never raises."""
    how = mode()
    if how == "off":
        return None
    try:
        st = run(asof, how, clock=clock)
        log.warning(line(st))
        return st
    except Exception as e:  # noqa: BLE001 - the packs are built whatever happened here
        log.exception("[ffseed-dfinal] as-of %s: NOT DONE, the pass failed (%s): the D pack is built from the store as "
                      "it is", asof, type(e).__name__)
        return None


if __name__ == "__main__":
    if len(sys.argv) >= 3 and sys.argv[1] == "undo":
        print(undo(int(sys.argv[2]), sys.argv[3:]))
    else:
        print("usage: python -m api.services.ffseed_daily_final undo <YYYYMMDD> [TICKER ...]")
        raise SystemExit(2)
