"""THE DAYS BEFORE A STORED DAILY'S START THAT MEMBERS ARE SERVED (2026-12-30, chart speed). The worker, add only.

One switch: FFSEED_DAILY_START = "0" (DEFAULT: nothing read, nothing changed) | "dry" (reads, judges, one line
`[ffseed-dstart] {...}` a night; no row and no mark changes) | "1" (judged first, written only inside the limits: THE GATE
below) | "undo" (every row this pass added is taken out again, at the next nightly build).

WHY. A daily copy is named WHOLE when THIS store holds fewer rows than it was asked for, and a device never asks a whole
copy's older days. But 368 of the 12,816 whole copies of build 20261229T0754Z start later than the daily bars-api serves:
QQQ in 2006 against 1999, KO in 1976 against 1962, IVV, HON, WM, MS, BB ... A device without a copy sees the same short
chart: the history behind a daily chart (/api/bars-history) is answered by this very store.
HOW THE DAYS WENT MISSING. 272 of the 368 hold exactly the newest 5,000 rows of the day they were filled, 215 of them on
2026-08-31 to 09-02, when the pre-warm (at most 5,000 bars a ticker, `bars_prewarm`) was widened to every stock and fund;
5 the newest 12,500 (`deep_history_warm`'s target: KO, HON, AEM, EIX, GD); XLP, XLU and XLY start on the vendor's first
day; most others are thin names filled over 20 calendar years, or a ticker that changed its name (FISV, SMX). bars-api's
store took the older rows later, on a member's ask; nothing carries them here. So the hole can come back with any fill,
and this pass does not look for a cause: it compares the starts, every night.

WHICH NAMES (`run`). bars-api states the first day of every daily it stores (`wm_served.ENDS_KEY`, each evening).
  * its daily starts before ours: its whole answer is read, once. ⛔ OURS IS THE DAY A CHART STARTS ON (`_start`), NOT THE
    FIRST ROW STORED (2027-01-01). A chart hides every row before the newest long gap (another company's, or the ticker's own
    years under another name), and such rows reach as far back as bars-api's: 24 whole copies that start late were never
    asked about, 18 of them on the main list (QQQ, FISV, MS, WM, MGM ...);
  * our copy is short and nothing here proves its start (`short`: the copies packed PARTIAL, which have no weekly and no
    monthly copy either): read once too. 494 of the 523 of 12-29 start on the very day bars-api's answer starts (SNDK,
    NBIS, the commons of SPACs): there is nothing older to ask for. Where somebody has looked for older days elsewhere too
    (`ffseed_starts_late.mark`), the copy is the whole series.
Asked again only when either start moved, or while it is refused. No statement, or one older than STATED_DAYS: nothing is
read and every mark stays.

THE PROOF, per name (`plan`), or it is refused, keeps today's state and is named:
  seam    bars-api lacks our first session, or on the first SEAM_ROWS sessions both hold our prices are not its: the
          middle of the closes' ratios is off by more than SEAM_MID (another split or dividend basis), or more than
          SEAM_BAD of them by over SEAM_OFF
  days    the series with the added days, read as a chart reads it, does not hold exactly bars-api's days before our start
  row     ...or one of those days is not bars-api's own row (prices to the store's 4 decimals, the volume whole)
  cut     ...or it still starts later (the listing cut, `bars_sanitize._apply_listing_cutoff`)
  rebuilt the ticker has a rebuilt history (`bars_rebuild`): these rows are not what is served
  step    on the day STEPS names (our first, or one before it) bars-api's own rows change their scale or their company, shown
          by another source. Once its rows and ours are mended the move is gone, and the ticker is joined
  raced   the same was asked of the STORE after the write and did not hold: the name's days are taken out again
A name bars-api does not answer (`unread`) gets no new mark and is asked again the next night. A copy once found not to be
the whole series stays PARTIAL until an answer says otherwise, also when it grows past the 600 rows the older rule asks of.
Any other move of bars-api's own close by more than JUMP at the join is joined, since members are served it already, and
NAMED in the log with its factor: a person looks (2026-12-29: BLNK, EVRL and FNGR; Yahoo's closes fall the same way).
⛔ A step inside the added days is not seen here. On 2026-12-30 every close of the 363 tickers to join was held against
Yahoo's: STEPS is what came of it.
⛔ BARS-API CAN START TOO LATE ITSELF, after a change of ticker (SPYM, PTN, SPWR: another vendor has years more):
`ffseed_starts_late` names the ones found, whose copy stays PARTIAL, so their history goes on being asked for; and the ones
looked at in vain. A ticker in neither, listed or renamed since, is whole here only where it starts on its listing day. For
every other, and for a ticker the lake stitches a predecessor into (MS, RBC: `bars_series_start`, the server never states
such a series' first row as its start), the older rules decide; it gets its missing days all the same.

THE WRITE. INSERT OR IGNORE through the store's own door (`bars_sqlite.put_bars`), the newest of the missing days first, so
a pass cut short leaves no hole. `history_rev` stays: a day before the first stored one changes nothing anybody holds, so no
chart is read again (`bars_sqlite._history_keys`); where the added days fill a gap inside the stored series it moves, once.
No stored row is changed or removed. The added days are logged first (`daily_start_log`, in the store itself), and "undo"
removes a row only while it still is the logged one (after a split of the ticker none is: its days stay, on the scale of
the rest). A write that was begun and never proven (a kill) is asked again the next night, and until then the copy is
PARTIAL. The first night adds about 650,000 rows: 40 MB, and 13 MB of log.
W and M need nothing here: their stored rows are deepened from the daily when they are read
(`bars_sanitize._deepen_from_daily`), so the W / M packs of the same build hold the added years
(`ffseed_wm_exceptions.older_rows`).
BESIDE THE REPAIR OF OLD SCALES (`bars_d_basis_served`): it changes days this store holds, this pass adds days it does not,
so no row is ever in both logs and either can be undone alone. A name whose start is on another scale is refused here
(`seam`), and joined the night after that repair has mended it.

THE GATE (2027-01-01, `night`). At "1" every name is judged first and nothing is written (the lines of that round say
"judge"). Only a round that came to its end and found no more than JOIN_MOST, REFUSED_MOST, UNREAD_MOST and no error lets the
second one write, and that one asks the names to join again. Otherwise one line says NOTHING IS WRITTEN and why, and the
packs are built as with the switch at 0, or on what an earlier night at "1" found.

WHEN. In the nightly build (`ffseed._nightly`), after the hours of intraday passes (bars-api's statement of the evening is
there by then) and before the packs are read, never in the rebuild before the open (`ffseed_preopen`). At most BUDGET_S
seconds for both rounds, the main list first, and only in the hours of the other night passes
(`bars_vendor_check._must_stop`): turned away, it says so itself, for the line that names the others
(`ffseed._passes_not_run`) is printed hours before.
WHAT IT CAN HOLD UP, AND HOW LONG. The build waits for this pass: BUDGET_S, and the one name it is at (80 s when bars-api is
silent: three tries of 20 s and two pauses). In that time lies the wait for the split pass, WAIT_S in all (`_busy`): it comes
by every half hour while a split waits, for seconds, and ended the first dry night with 586 names left (2027-01-01 02:30Z,
MTXL). Nothing else waits for this pass: it is over before a pack is read.
State:
DATA_DIR/ffseed_daily_start.json, which the D build reads (`ffseed.daily_starts`). Never raises: the packs are built
whatever happened here.
"""
from __future__ import annotations

import json
import logging
import os
import sqlite3
import time
import zlib
from datetime import date, datetime
from operator import sub
from typing import Callable, Dict, Iterable, Optional, Tuple
from zoneinfo import ZoneInfo

from api.services import ffseed, ffseed_starts_late as late

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
TAG = "ffseed-dstart"
STATED_DAYS = 10
BUDGET_S = 1800.0                # both rounds of a night together
WAIT_S, WAIT_STEP_S = 120.0, 5.0         # for the split pass, in all (`_busy`)
#: what one night may find and still write (`night`). Forecast for the first one: 360 to 385 to join, 40 to 52 refused
JOIN_MOST, REFUSED_MOST, UNREAD_MOST = 450, 80, 5
GAP_S = 0.25                     # between two reads of bars-api
FAILS_IN_A_ROW = 3               # this many names unread one after the other: it is down, the rest is the next night's
SEAM_ROWS = 20
SEAM_MID = 0.0005
SEAM_OFF = 0.005
SEAM_BAD = 1
JUMP = 2.0
#: ⛔ {ticker: the day bars-api's own close moves by more than JUMP, and the market did not}. GPUS: its days from there to
#: 2020-11-20 are at a fifth of the scale of the days before and after them (that day 179,425,696; Yahoo's close:
#: 897,128,512). DWSN: up to 2003-09-03 TGC Industries' prices (1.198), then the former Dawson's (6.6857); they merged in 2015
STEPS = {"GPUS": 20061009, "DWSN": 20030911}
GRAIN = 0.00005001               # half of the store's 4th decimal: two prices the store holds as one
SLICE = 2000                     # rows a write transaction
FOUND = ("same", "joined")       # what needs no second look while neither start moves
#: one row a write: `days` = zlib of [[ts, o, h, l, c, v], ...] as the store holds them (20 bytes a day; as rows, 65);
#: `done`: every one of them was there and proven
_DDL = ("CREATE TABLE IF NOT EXISTS daily_start_log (ticker TEXT NOT NULL, at_ms INTEGER NOT NULL, days BLOB NOT NULL, "
        "done REAL, undone REAL, PRIMARY KEY (ticker, at_ms))")


def _path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), ffseed.DAILY_START_FILE)


def _load() -> dict:
    try:
        with open(_path(), encoding="utf-8") as f:
            rec = json.load(f)
        return rec if isinstance(rec, dict) else {}
    except (OSError, ValueError):
        return {}


def _save(rec: dict) -> None:
    tmp = f"{_path()}.tmp.{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(rec, f, separators=(",", ":"), sort_keys=True)
    os.replace(tmp, _path())


def _iso(ymd: int) -> str:
    s = str(int(ymd))
    return f"{s[:4]}-{s[4:6]}-{s[6:8]}"


def stated(get: Callable[[str], Optional[bytes]], asof: date) -> Optional[Dict[str, int]]:
    """{ticker: the first day (YYYYMMDD) of the daily bars-api stores}, or None: no statement, or one too old."""
    from api.services import wm_served
    try:
        j = json.loads(get(wm_served.ENDS_KEY) or b"null")
        if 0 <= (asof - date.fromisoformat(j["asof"])).days <= STATED_DAYS and j["first"]:
            return {str(k): int(v) for k, v in j["first"].items()}
    except (ValueError, KeyError, TypeError, AttributeError):
        pass
    return None


def short(sym: str) -> bool:
    """Is the copy the D pack would hold of `sym` short, with nothing here that proves its start (`ffseed.build_tf`)?"""
    if ffseed.series_start_proven(sym):
        return False
    n = ffseed.FIRST_PAINT_READ["D"]
    return 0 < len(ffseed.store_read(sym, "D", n + 1)[0]) <= n


def _stored(sym: str) -> Dict[int, tuple]:
    from api.services import bars_fetch as bf
    return {int(r[0]): tuple(r[:6]) for r in bf.read_newest(sym, "D", 60000) or []}


def _drawn(sym: str, rows: Dict[int, tuple]) -> Dict[int, tuple]:
    """{YYYYMMDD: (o, h, l, c, v)}: what a chart draws of the stored `rows` ({ts: (ts, o, h, l, c, v)})."""
    from api.services import bars_fetch as bf, bars_sanitize
    with bars_sanitize.suppress_meta_warm():
        bars = bf._fmt_sqlite_bars([rows[t] for t in sorted(rows)], "D", sym)
    return {int(b["t"].replace("-", "")): (b["o"], b["h"], b["l"], b["c"], int(b.get("v") or 0)) for b in bars}


def _start(sym: str) -> Optional[int]:
    """The day a chart of this store's daily starts on, or None. It is the first row's but where a long gap hides older ones
    (`bars_sanitize._apply_listing_cutoff`), and only a series with such a gap is read as a chart reads it: of the others
    the days alone."""
    from api.services import bars_sanitize, bars_sqlite as bs
    days = [int(r[0]) for r in bs._conn().execute("SELECT ts FROM ohlcv WHERE ticker=? AND tf='D' ORDER BY ts", (sym,))]
    # every month counted as 31 days: never less than the days between two dates
    at = [d // 10000 * 372 + d // 100 % 100 * 31 + d % 100 for d in days]
    if max(map(sub, at[1:], at), default=0) < bars_sanitize._GAP_MIN_DAYS:
        return days[0] if days else None
    return min(_drawn(sym, _stored(sym)), default=None)


def _apart(sym: str, rows: Dict[int, tuple], server: Dict[int, tuple], first: int) -> Optional[str]:
    """Does a chart of `rows` show bars-api's own days before `first`, all of them and no other? None, or what is off."""
    then = {d: r for d, r in _drawn(sym, rows).items() if d < first}
    want = {d: r for d, r in server.items() if d < first}
    if not then or min(then) != min(want):
        return "cut"
    if then.keys() != want.keys():
        return "days"
    same = all(then[d][4] == r[4] and all(abs(a - b) <= GRAIN for a, b in zip(then[d][:4], r[:4])) for d, r in want.items())
    return None if same else "row"


def _leap(server: Dict[int, tuple], day: int) -> str:
    """The factor bars-api's own close moves by, from its last day before `day` to its next one: "x0.37", or "" up to JUMP."""
    before, then = [d for d in server if d < day], [d for d in server if d >= day]
    if not before or not then:
        return ""
    was, now = server[max(before)][3], server[min(then)][3]
    return "" if now <= JUMP * was and was <= JUMP * now else f"x{now / was:.2g}" if was else "x?"


def plan(sym: str, server: Dict[int, tuple]) -> Tuple[str, int, Dict[int, tuple]]:
    """(what holds of `sym`, the first day of the chart drawn here, the days to add): "same" (it starts where bars-api's
    answer does, or before), "join" (the proof holds), or why it is refused (see the header). `server`: bars-api's whole
    answer. READ ONLY."""
    from api.services import bars_rebuild
    own = _stored(sym)
    ours = _drawn(sym, own)
    if not ours:
        return "gone", 0, {}
    first = min(ours)
    if min(server) >= first:
        return "same", first, {}
    if bars_rebuild.active(sym):
        return "rebuilt", first, {}
    ratios = sorted(ours[d][3] / server[d][3] for d in [d for d in sorted(ours) if d in server][:SEAM_ROWS])
    if (first not in server or len(ratios) < min(SEAM_ROWS, len(ours) - SEAM_BAD)
            or abs(ratios[len(ratios) // 2] - 1) > SEAM_MID or sum(abs(r - 1) > SEAM_OFF for r in ratios) > SEAM_BAD):
        return "seam", first, {}
    if sym in STEPS and _leap(server, STEPS[sym]):
        return "step", first, {}
    add = {d: (d, *server[d]) for d in server if d < first and d not in own}
    why = _apart(sym, {**own, **add}, server, first)
    return (why, first, {}) if why else ("join", first, add)


def _forget(sym: str) -> None:
    """Every answer built from the daily as it was: the served payloads, and the periods W / M are deepened with."""
    from api.services import bars_sanitize, intraday_split_heal as ish
    ish._invalidate_served_caches(sym, ["D", "W", "M"])
    for tf in ffseed.WM_TFS:
        bars_sanitize._BUILT_CACHE.invalidate(f"{sym}:{tf}")


def _log_row(sql: str, args: tuple) -> None:
    from api.services import bars_sqlite as bs
    with bs._WRITE_LOCK:
        c = bs._conn()
        try:
            c.execute(_DDL)
            c.execute(sql, args)
            c.commit()
            bs._committed(c)
        except BaseException:                            # an open transaction would hold the store's write lock
            c.rollback()
            bs._rolled_back(c)
            raise


def _unfinished() -> set:
    """The tickers a write was begun for and never proven (a kill, an error): their copy is not the whole series."""
    from api.services import bars_sqlite as bs
    try:
        return {r[0] for r in bs._conn().execute("SELECT ticker FROM daily_start_log WHERE done IS NULL AND undone IS NULL")}
    except sqlite3.OperationalError:                     # no table: it never wrote
        return set()


def _write(sym: str, add: Dict[int, tuple]) -> int:
    """Log the days, then add them. The log row's `at_ms`."""
    from api.services import bars_sqlite as bs
    at_ms = int(time.time() * 1000)
    rows = [dict(zip("ohlcv", add[d][1:]), t=_iso(d)) for d in sorted(add)]
    days = zlib.compress(json.dumps([[d, *bs.stored_image(b)] for d, b in zip(sorted(add), rows)]).encode())
    _log_row("INSERT INTO daily_start_log VALUES (?, ?, ?, NULL, NULL)", (sym, at_ms, days))
    acc: dict = {}
    try:
        for end in range(len(rows), 0, -SLICE):
            bs.put_bars(sym, "D", rows[max(0, end - SLICE):end], date_tf=True, on_conflict="ignore", history_acc=acc)
    finally:                                             # (what a cut write added is announced too)
        bs.bump_history_once(acc)
        _forget(sym)
    return at_ms


def undo(only: Optional[str] = None, since: int = 0) -> dict:
    """Take out every row this pass added (to `only`, from the write at `since` on), each only while it is as it was logged.
    {removed, kept, tickers}."""
    from api.services import bars_sqlite as bs
    by: Dict[str, dict] = {}
    try:
        for s, days in bs._conn().execute("SELECT ticker, days FROM daily_start_log WHERE undone IS NULL AND at_ms >= ? "
                                          "AND ticker = COALESCE(?, ticker) ORDER BY ticker, at_ms", (since, only)):
            by.setdefault(s, {}).update((r[0], tuple(r)) for r in json.loads(zlib.decompress(days)))
    except sqlite3.OperationalError:                     # no table: it never wrote
        pass
    out = {"removed": 0, "kept": 0, "tickers": len(by)}
    for s, rows in by.items():
        gone = bs.delete_rows_if_unchanged(s, "D", rows, before_commit=lambda c, _keys, _s=s: c.execute(
            "UPDATE daily_start_log SET undone=? WHERE ticker=? AND undone IS NULL AND at_ms >= ?",
            (time.time(), _s, since)))
        out["removed"] += len(gone)
        out["kept"] += len(rows) - len(gone)
        _forget(s)
    return out


def _join(sym: str, server: Dict[int, tuple], first: int, add: Dict[int, tuple]) -> str:
    """Add the days, then ask the store itself for the proof: "joined", or "raced" and they are out again."""
    at_ms = _write(sym, add)
    if _apart(sym, _stored(sym), server, first) is None:
        _log_row("UPDATE daily_start_log SET done=? WHERE ticker=? AND done IS NULL", (time.time(), sym))
        return "joined"
    undo(sym, at_ms)
    return "raced"


def night(asof: date, **k) -> dict:
    """"1": THE GATE (see the header). Every name is judged and nothing is written; only inside the limits a second round asks
    the names to join again and adds their days."""
    old, spent = _load(), {"since": time.monotonic(), "waited": 0.0}
    res = run(asof, "judge", spent=spent, **k)
    if "found" not in res:                               # the clock or no statement: what an earlier night found stands
        return res
    n = res["found"]
    refused = sum(v for w, v in n.items() if w not in ("same", "join", "unread", "failed"))
    over = [f"{what} {got}, at most {most}" for what, got, most in (
        ("to join", n.get("join", 0), JOIN_MOST), ("refused", refused, REFUSED_MOST),
        ("unread", n.get("unread", 0), UNREAD_MOST), ("failed", n.get("failed", 0), 0)) if got > most]
    if res["ended"] != "done" or over:
        _save(old if old.get("mode") == "on" else {})    # (the marks of this round are not taken either)
        _log.warning("[%s] as-of %s: NOTHING IS WRITTEN: %s", TAG, asof, "; ".join(over) or f"the round ended {res['ended']!r}")
        return {**res, "written": False}
    return run(asof, "on", spent=spent, more=True, **{**k, "symbols": res["names"].get("join", [])})


def before_build(asof: date, now: Optional[datetime] = None) -> Optional[dict]:
    """The worker: before the night's packs are read (`ffseed._nightly`). Never raises."""
    how = ffseed.daily_start_mode()
    if how == "off":
        return None
    try:
        k = {"clock": lambda: now} if now else {}
        return night(asof, **k) if how == "on" else run(asof, how, **k)
    except Exception as e:  # noqa: BLE001
        _log.warning("[%s] the pass failed (the packs are built as the store is): %s: %s", TAG, type(e).__name__, e)
        return None


def _busy(clock: Callable[[], datetime], sleep: Callable[[float], None], spent: dict) -> bool:
    """Must the pass end here? It waits for the split pass, which comes by for seconds (see WHAT IT CAN HOLD UP), WAIT_S in all;
    for nothing else `_must_stop` names."""
    from api.services import bars_vendor_check as vc, split_auto
    while vc._must_stop(clock()):
        split = split_auto._status.get("running") or (split_auto._status.get("loop") and split_auto.pending(clock()))
        if not split or spent["waited"] >= WAIT_S:
            return True
        sleep(WAIT_STEP_S)
        spent["waited"] += WAIT_STEP_S
    return False


def run(asof: date, how: str, *, symbols: Optional[Iterable[str]] = None,
        get: Optional[Callable[[str], Optional[bytes]]] = None,
        served: Optional[Callable[[str], Optional[Dict[int, tuple]]]] = None,
        clock: Callable[[], datetime] = lambda: datetime.now(_ET), sleep: Callable[[float], None] = time.sleep,
        spent: Optional[dict] = None, more: bool = False) -> dict:
    """One round. `spent`: what both rounds of a night have used (`night`). `more`: what is held of every other ticker than
    `symbols` stays held (the second round asks the names to join alone)."""
    from api.services import bars_d_basis_served as door, bars_sqlite as bs, data_sync
    t0 = time.monotonic()
    spent = {"since": t0, "waited": 0.0} if spent is None else spent
    if _busy(clock, sleep, spent):
        _log.warning("[%s] as-of %s: NOT RUN (mode %s) at %s ET, outside the night's hours: what an earlier night found "
                     "stands", TAG, asof, how, clock().astimezone(_ET).strftime("%H:%M"))
        return {"mode": how, "asof": asof.isoformat(), "ended": "outside the night's hours"}
    if how == "undo":
        res = {"mode": how, "asof": asof.isoformat(), **undo()}
        _save({})
        _log.warning("[%s] %s", TAG, json.dumps(res, sort_keys=True))
        return res
    first = stated(get or data_sync.get_bytes, asof)
    if first is None:
        _log.warning("[%s] bars-api has not stated its dailies' first days: nothing compared, every mark stays", TAG)
        return {"mode": how, "asof": asof.isoformat(), "ended": "no statement"}
    served = served or door.served_days
    held, ask, hidden, begun = _load().get("names") or {}, [], [], _unfinished()
    names = dict(held) if more else {}
    symbols = ffseed.main_first(ffseed.fill_universe()) if symbols is None else list(symbols)
    for n, s in enumerate(symbols):
        own, theirs, r = _start(s), first.get(s), held.get(s) or {}
        known = r.get("why") in FOUND and r.get("at") == [theirs, own]
        if known:
            names[s] = {**r, "whole": late.mark(s, r["first"])}
        elif r.get("whole") is False:
            names[s] = r                                 # (until an answer says otherwise)
        if not known and None not in (own, theirs) and (theirs < own or s in begun or short(s)):
            # a name refused before: last. One a round without writing would join was not refused
            ask.append((r.get("why") not in (None, "join", *FOUND), theirs >= own, n, s))
            if bs.get_first_ts(s, "D") < own:
                hidden.append(s)
    by, leaps, rows, fails, ended = {}, [], 0, 0, "done"
    for _again, _short, _n, s in sorted(ask):
        if time.monotonic() - spent["since"] >= BUDGET_S or _busy(clock, sleep, spent):
            ended = "tonight's time is spent"
            break
        server = None
        try:
            server = served(s)
            why, day, add = plan(s, server) if server else ("unread", 0, {})
            if why == "join" and how == "on":
                why = _join(s, server, day, add)
            if why in ("join", "joined"):
                rows += len(add)
                leap = _leap(server, day)
                leaps += [f"{s} {leap}"] if leap else []
        except Exception as e:  # noqa: BLE001 - one name never ends the pass
            why = "failed"
            _log.warning("[%s] %s: %s: %s", TAG, s, type(e).__name__, e)
            if s in _unfinished():
                names[s] = {"at": None, "first": _iso(first[s]), "why": why, "whole": False}
        by.setdefault(why, []).append(s)
        if server and why != "failed":
            # whole: our copy starts where bars-api's answer does, or before, and nobody has more. Not whole: the copy is
            # short, and that answer (or another vendor) has more. Neither: today's mark stands
            no = short(s) or (names.get(s) or {}).get("whole") is False
            start = _iso(day if why == "same" else min(server))
            names[s] = {"at": [first[s], _start(s)], "first": start, "why": why,
                        "whole": late.mark(s, start) if why in FOUND else (False if no else None)}
        fails = 0 if server else fails + 1
        if fails >= FAILS_IN_A_ROW:
            ended = f"{fails} names unread in a row"
            break
        sleep(GAP_S)
    _save({"asof": asof.isoformat(), "mode": how, "names": names})
    res = {"mode": how, "asof": asof.isoformat(), "ended": ended, "stated": len(first), "asked": len(ask),
           "left": len(ask) - sum(map(len, by.values())), "rows": rows, "secs": round(time.monotonic() - t0, 1),
           "waited": spent["waited"],
           "found": {k: len(v) for k, v in sorted(by.items())}}
    _log.warning("[%s] %s", TAG, json.dumps(res, sort_keys=True))
    by["asked, and a long gap hides older rows here"] = hidden
    by[f"bars-api's own close moves by more than x{JUMP:g} at the join"] = leaps
    by["not whole, the series starts before bars-api's"] = [s for s in late.LATE if s in names]
    by["nobody has looked for older days, the older rules decide"] = [s for s, r in names.items()
                                                                      if r["why"] in FOUND and r["whole"] is None]
    for why, who in sorted(by.items()):
        if who and why != "same":
            _log.warning("[%s] (%s) %s %d: %s", TAG, how, why, len(who), ",".join(sorted(who)))
    return {**res, "names": {k: sorted(v) for k, v in by.items()}}
