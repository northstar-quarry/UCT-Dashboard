"""THE FALLBACK VENDOR'S ODD-LOT BARS, REMOVED (2026-12-19): stored intraday bars Massive never printed.

WHY. Until #4511 (merged 2026-12-10 05:19Z) a fallback vendor (Yahoo / FMP) answered when Massive did not, and for thin
names it made bars of ODD-LOT prints (Massive trade condition 37, which sets no price, so Massive holds no bar there) or
at prices that never traded, volume 0 or 1. Both stores still hold them, from ~June through 2026-12-09, and the device
packs are built from the worker's: LLDR 60m 146 of its 187 pack rows are bars Massive does not hold (124 of zero volume),
EMDV 60m 139 of 181, BRAZ 5m 74 of 291 (BRAZ 09-16 09:45 c 32.3851: never traded that day; 12-09 09:45 c 25.8738 while the
day traded 26.10-26.49). `bars_vendor_check` only COUNTS them (`odd_lots`: it adds and removes nothing), and
`bars_night_fill` only inserts.

THE RULE. An intraday row (1m / 5m / 15m / 30m / 60m; never D / W / M) is REMOVED only when ALL of these hold:
  1. it is keyed before CUTOFF (BARS_JUNK_REMOVE_BEFORE, default 2026-12-10T05:19Z: #4511) and inside the extended
     session (04:00-20:00 ET), within the last DAYS (BARS_JUNK_REMOVE_DAYS, 240) before CUTOFF;
  2. Massive was ASKED for that span and ANSWERED, proven complete (`bars_night_fill.read_proven`: every page status OK,
     every page read; a non-empty answer for the ticker), and holds NO BAR in that bucket: its own 1m for the 1m, its own
     5m for the 5m, and the 15m / 30m / 60m made from that 5m as the store makes them (`bars_vendor_check._made`). A bar
     Massive holds is never touched here (the vendor check and the precision passes own it);
  3. and one of:
       * `vol`        its volume is 0 or 1 (no exchange bar is: an odd lot sets no price);
       * `unprinted`  the day's trade tape (Massive `/v3/trades`, 04:00-20:00 ET of its day, every page status OK and
                      read) shows the ticker traded that day, and NOT ONE print inside the bucket sets a price
                      (`trade_conditions.classify3`: odd lots, condition 37, set neither the last nor the high / low);
       * `off_range`  the tape shows the ticker traded that day and one of its o / h / l / c lies outside every print of
                      that day (any condition, odd lots included): a price that never traded.
  The tape is read only for a row the volume test did not settle. A day with an EMPTY tape settles nothing (unclear:
  kept). LEFT ALONE, counted: a row with no price; a key the spike repair wrote, or on a day it repaired before it
  recorded keys; a key an un-reverted split / basis repair wrote (`bars_regrain._held_keys`); a half day's 13:01-16:00
  (rebuilt from trades Massive's bars do not hold); every row of a ticker with a split since the span began, with a
  pending split check, with a published correction in the span, or whose stored bars do not agree with Massive's
  (another price basis, `bars_night_fill.agrees`); every row of a ticker none of whose 60m rows (or, with no 60m, 5m
  rows) in the span is under THIN (100) shares: the class lives on thin names only.
  A failed or unclear vendor read (an error, a page not OK, a page cap, tonight's calls spent) changes NOTHING of that
  ticker: every read it needs is made before any of it is removed.

THE WRITE. Compare-and-delete (`bars_sqlite.delete_rows_if_unchanged`: only a row still exactly as it was read),
BATCH (200) rows a transaction under the store's write lock, a PAUSE between, each row logged in `junk_remove_undo`
(bars.db) IN THE SAME TRANSACTION; the series' rev and history_rev move as a delete moves them (`deleted_from` = the
oldest key removed), and the ticker's served /api/bars caches are dropped (`intraday_split_heal._invalidate_served_caches`:
memory `bars_<T>_` / `histfull_<T>_` and the disk cache). The next pack build reads the store, so it carries the clean
series (a device's delta then REPLACES the symbol: a merge cannot drop a row, `ffseed_delta`).
UNDO, on the tier that removed them: `python -m api.services.bars_junk_remove undo <night YYYYMMDD | ALL> [TICKER ...]`
puts every logged row back where its key is still free (a bar written there since is kept).

WHEN. bars-api: the leader's settle loop, after the vendor check (only while the night fill and the vendor check are
not due), 20:00-04:00 ET (`bars_vendor_check._must_stop`), never while a settle runs. Worker: its nightly seed build,
BEFORE the packs are built (`ffseed._nightly`, after the precision heal). One code path, each tier its own store.
RESUMABLE (DATA_DIR/bars_junk_remove.json: the cursor in ticker order, per mode and cutoff); a pass that reached the end
is done (a new mode or cutoff, or deleting the state file, starts another). A failed ticker is asked again after the
order is through, at most MAX_ATTEMPTS times. BOUNDED a night: BARS_JUNK_REMOVE_MAX_CALLS vendor pages (6,000; paced by
the settle's token bucket, `bars_live_store._settle_take`), BARS_JUNK_REMOVE_MAX_ROWS rows removed (50,000), BUDGET
seconds (bars-api BARS_JUNK_REMOVE_BUDGET_S 2,400; worker BARS_JUNK_REMOVE_WORKER_BUDGET_S 600); BREAKER failed tickers
in a row stop it; after each ticker it rests `bars_vendor_check.REST` times the processor time it took.

SIZE (the read-only estimate of 2026-12-19 on the published packs, the worker's store, build 20261219T1041Z): of 50
random symbols 19 are thin, 18 of them hold such rows, none of the 31 others; ~46 rows a symbol over its 60m and 5m
(2,297), ~25 vendor pages a thin ticker. Over the ~9,150 packed symbols: ~3,500 thin tickers, ~420,000 rows (60m + 5m),
~90,000 vendor pages: at these bounds a full pass takes about two weeks of nights on bars-api, longer on the worker
(raise BARS_JUNK_REMOVE_WORKER_BUDGET_S to go faster). Of the 3,271 removable rows of both samples (the 69 thin series
of 2026-12-19 and the 50 random symbols) 2,456 were `vol`, 814 `unprinted`, 1 `off_range`.

ONE SWITCH, per tier, read per night: BARS_JUNK_REMOVE = "dry" (the default: the same reads; per series counts and
samples on `[junk-remove] (dry)`; writes nothing) | "1" | "0" (off: no vendor call).
"""
from __future__ import annotations

import json
import logging
import os
import time
from datetime import date, datetime, timedelta, timezone
from typing import Callable, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
ENV = "BARS_JUNK_REMOVE"
TFS = ("1", "5", "15", "30", "60")
FROM_FIVE = ("5", "15", "30", "60")
CUTOFF_DEFAULT = "2026-12-10T05:19:00Z"       # #4511: Massive the only vendor from here on
DAYS_DEFAULT = 240
THIN = 100                                    # shares: a ticker with no 60m (5m) row under it is not read
MAX_CALLS_DEFAULT = 6000
MAX_ROWS_DEFAULT = 50000
BUDGET_S_DEFAULT = 2400.0
WORKER_BUDGET_S_DEFAULT = 600.0
BATCH = 200                                   # rows per delete transaction (the write lock is held for one)
PAUSE_S = 0.05
BREAKER = 10
MAX_ATTEMPTS = 3
TAPE_PAGE_CAP = 20
LOG_ROWS = 5                                  # rows named per series in the log
LOG_SERIES = 200                              # series named per night
_EPS = 1e-4                                   # the store's grain (4 decimals)
WHY = ("vol", "unprinted", "off_range")
_COUNTS = ("tickers", "not_thin", "series", "rows", "removed", "raced", *WHY, "vendor_holds", "printed", "tape_empty",
           "unpriced", "held", "split", "split_pending", "correction", "basis", "no_answer", "failed", "calls")
STATE_FILE = "bars_junk_remove.json"
_UNDO_DDL = ("CREATE TABLE IF NOT EXISTS junk_remove_undo (night INTEGER NOT NULL, ticker TEXT NOT NULL, "
             "tf TEXT NOT NULL, ts INTEGER NOT NULL, o REAL, h REAL, l REAL, c REAL, v REAL, why TEXT, at REAL NOT NULL, "
             "undone REAL, PRIMARY KEY (night, ticker, tf, ts)) WITHOUT ROWID")
_state: dict = {"running": False, "ended": None}


class _Spent(Exception):
    """Tonight's vendor calls are spent: the ticker being read is left whole (read again next night)."""


class Unclear(Exception):
    """A vendor answer that proves nothing (not OK, a page cap): the ticker is left whole."""


# ---- the switches ------------------------------------------------------------------------------------------------

def mode() -> str:
    """"dry" (the default) | "on" | "off"."""
    v = os.environ.get(ENV, "dry").strip().lower()
    if v in ("1", "on", "true", "yes"):
        return "on"
    return "off" if v in ("0", "off", "false", "no") else "dry"


def _num(name: str, default: float, lo: float) -> float:
    try:
        return max(lo, float(os.environ.get(name) or default))
    except ValueError:
        return default


def cutoff() -> str:
    v = os.environ.get(f"{ENV}_BEFORE", CUTOFF_DEFAULT).strip()
    try:
        _instant(v)
        return v
    except (ValueError, TypeError):
        return CUTOFF_DEFAULT


def _instant(s: str) -> int:
    d = datetime.fromisoformat(s.strip().replace("Z", "+00:00"))
    return int((d if d.tzinfo else d.replace(tzinfo=timezone.utc)).timestamp())


def cutoff_ts() -> int:
    """The first key NOT judged (unix seconds): rows from here on were written with Massive the only vendor."""
    return _instant(cutoff())


def days() -> int:
    return int(_num(f"{ENV}_DAYS", DAYS_DEFAULT, 1))


def max_calls() -> int:
    return int(_num(f"{ENV}_MAX_CALLS", MAX_CALLS_DEFAULT, 1))


def max_rows() -> int:
    return int(_num(f"{ENV}_MAX_ROWS", MAX_ROWS_DEFAULT, 1))


def budget_s(tier: str = "bars-api") -> float:
    if tier == "worker":
        return _num(f"{ENV}_WORKER_BUDGET_S", WORKER_BUDGET_S_DEFAULT, 1.0)
    return _num(f"{ENV}_BUDGET_S", BUDGET_S_DEFAULT, 1.0)


def _path(name: str) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), name)


def _span() -> Tuple[int, int]:
    hi = cutoff_ts()
    return hi - days() * 86400, hi


# ---- the store (read as stored) ----------------------------------------------------------------------------------

def stored_rows(sym: str, tf: str, lo: int, hi: int) -> Dict[int, tuple]:
    """{ts: (o, h, l, c, v)} of the series' rows in [lo, hi), AS STORED (SQL of its own, never the read door)."""
    from api.services import bars_sqlite
    return {int(r[0]): tuple(r[1:6]) for r in bars_sqlite._conn().execute(
        "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<? ORDER BY ts",
        (sym.upper(), str(tf), int(lo), int(hi))).fetchall()}


def thin(sym: str, lo: int, hi: int) -> bool:
    """Has the ticker a 60m row in [lo, hi) under THIN shares (with no 60m row there: a 5m one)? One bounded read."""
    from api.services import bars_sqlite
    c = bars_sqlite._conn()
    for tf in ("60", "5"):
        if c.execute("SELECT 1 FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<? AND v<? LIMIT 1",
                     (sym.upper(), tf, int(lo), int(hi), THIN)).fetchone():
            return True
        if c.execute("SELECT 1 FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<? LIMIT 1",
                     (sym.upper(), tf, int(lo), int(hi))).fetchone():
            return False
    return False


# ---- the vendor --------------------------------------------------------------------------------------------------

def vendor_keys(sym: str, lows: Dict[str, int], hi: int, read: Callable, take: Callable) -> Dict[str, Dict[int, dict]]:
    """{tf: {start: bar}} Massive holds for each tf in `lows` ({tf: the first key judged}) over [low, hi): its own 1m,
    its own 5m and the 15m / 30m / 60m made from that 5m. Every read PROVEN (raises otherwise)."""
    from api.services import bars_vendor_check as vc
    out: Dict[str, Dict[int, dict]] = {}
    five_lo = min((lows[tf] for tf in FROM_FIVE if tf in lows), default=None)
    if five_lo is not None:
        five = {int(b["t"]): b for b in read(sym, five_lo, hi, minutes=5, take=take)}
        out["5"] = five
        if any(tf in lows for tf in ("15", "30", "60")):
            out.update(vc._made(five) if five else {"15": {}, "30": {}, "60": {}})
    if "1" in lows:
        out["1"] = {int(b["t"]): b for b in read(sym, lows["1"], hi, minutes=1, take=take)}
    return out


def read_tape(sym: str, lo: int, hi: int, take: Callable) -> List[tuple]:
    """Massive's trades of `sym` in [lo, hi) unix seconds as [(ts seconds, price, sets_price)], PROVEN complete: every
    page status OK and every page read (raises `Unclear` otherwise; the transport's error propagates)."""
    import urllib.parse

    from api.services.massive import _REST_BASE, _get_client, to_polygon_symbol
    from api.services.trade_conditions import classify3
    client = _get_client()
    q = urllib.parse.urlencode({"timestamp.gte": int(lo) * 1_000_000_000, "timestamp.lt": int(hi) * 1_000_000_000,
                                "order": "asc", "sort": "timestamp", "limit": 50000, "apiKey": client._api_key})
    url = f"{_REST_BASE}/v3/trades/{urllib.parse.quote(to_polygon_symbol(sym))}?{q}"
    out: List[tuple] = []
    for _ in range(TAPE_PAGE_CAP):
        take()
        data = client._get(url)
        if not isinstance(data, dict) or data.get("status") != "OK":
            raise Unclear(f"{sym}: trades status {data.get('status') if isinstance(data, dict) else None!r}")
        out += tape_rows(data.get("results") or [], classify3)
        nxt = data.get("next_url")
        if not nxt:
            return out
        url = f"{nxt}{'&' if '?' in nxt else '?'}apiKey={client._api_key}"
    raise Unclear(f"{sym}: more than {TAPE_PAGE_CAP} trade pages")


def tape_rows(trades, classify3) -> List[tuple]:
    out = []
    for t in trades:
        try:
            ns = int(t.get("sip_timestamp") or t.get("participant_timestamp"))
            px = float(t["price"])
        except (TypeError, ValueError, KeyError):
            continue
        hl_ok, last_ok, _v = classify3(t.get("conditions"), ts_ms=ns // 1_000_000)
        out.append((ns // 1_000_000_000, px, bool(hl_ok or last_ok)))
    return out


def _day_window(t: int) -> Tuple[int, int]:
    """04:00-20:00 ET of the ET day of `t`, unix seconds."""
    d = datetime.fromtimestamp(int(t), _ET).date()
    return (int(datetime(d.year, d.month, d.day, 4, 0, tzinfo=_ET).timestamp()),
            int(datetime(d.year, d.month, d.day, 20, 0, tzinfo=_ET).timestamp()))


# ---- the rule (pure) ---------------------------------------------------------------------------------------------

def judge(tf: str, t: int, row: tuple, tape: Optional[List[tuple]], priced: bool = True) -> Optional[str]:
    """Why a row Massive holds no bar of is removed ("vol" / "unprinted" / "off_range"), or None: kept. PURE.
    `tape`: the day's prints [(ts, price, sets_price)] (None: not read; [] read and empty: unclear, kept). `priced`:
    the ticker's stored prices are PROVEN on Massive's basis (else no price is compared: `off_range` never fires)."""
    o, h, l, c, v = row
    if v is not None and float(v) <= 1:
        return "vol"
    if not tape:
        return None
    end = int(t) + int(tf) * 60
    if not any(p for s, _px, p in tape if int(t) <= s < end):
        return "unprinted"
    lo, hi = min(px for _s, px, _p in tape), max(px for _s, px, _p in tape)
    if priced and any(float(x) < lo - _EPS or float(x) > hi + _EPS for x in (o, h, l, c)):
        return "off_range"
    return None


def _shares(rows: Dict[int, tuple], vendor: Dict[int, dict]) -> bool:
    return any(t in vendor and r[3] is not None for t, r in rows.items())


def agree(rows: Dict[int, tuple], vendor: Dict[int, dict], agrees: Callable) -> bool:
    """Are the series' stored rows on Massive's price basis (`bars_night_fill.agrees`: 9 in 10 shared closes within
    0.5%)? A series sharing no priced bar with the answer has no vote (True)."""
    if not _shares(rows, vendor):
        return True
    return agrees({t: (t, *r) for t, r in rows.items()}, vendor)


def candidates(stored: Dict[str, Dict[int, tuple]], vendor: Dict[str, Dict[int, dict]], skip: Dict[str, set],
               counts: dict) -> Dict[str, Dict[int, tuple]]:
    """{tf: {ts: row}} of the rows Massive holds no bar of that are not left alone (`skip`: {tf: keys}). PURE."""
    out: Dict[str, Dict[int, tuple]] = {}
    for tf, rows in stored.items():
        held, keep = vendor.get(tf) or {}, skip.get(tf) or set()
        for t, r in rows.items():
            if t in held:
                counts["vendor_holds"] += 1
            elif t in keep:
                counts["held"] += 1
            elif any(x is None for x in r[:4]):
                counts["unpriced"] += 1
            else:
                out.setdefault(tf, {})[t] = r
    return out


# ---- one ticker --------------------------------------------------------------------------------------------------

def _skip_keys(sym: str, stored: Dict[str, Dict[int, tuple]], lo: int, hi: int) -> Dict[str, set]:
    """{tf: keys left alone}: the spike repair's (and its unrecorded days'), a split / basis repair's, a half day's
    13:01-16:00, and any key outside the extended session."""
    from api.services import bars_regrain, bars_sqlite, bars_vendor_check as vc, extended_session, spike_repair
    c = bars_sqlite._conn()
    gaps, unrec = vc._gaps(lo, hi), spike_repair.unrecorded_repair_days()
    out: Dict[str, set] = {}
    for tf, rows in stored.items():
        keep = set(bars_regrain._held_keys(c, sym, tf)) | set(spike_repair.repaired_keys(sym, tf, lo, hi))
        for t in rows:
            if (not extended_session.inside(t) or spike_repair._et_ymd(t) in unrec
                    or any(t < b and t + int(tf) * 60 > a for a, b in gaps)):
                keep.add(t)
        out[tf] = keep
    return out


def plan_ticker(sym: str, read: Callable, take: Callable, tape: Callable, pending: set, splits: set
                ) -> Tuple[dict, Dict[str, List[tuple]]]:
    """(counts, {tf: [(ts, row (o, h, l, c, v), why)]}) of one ticker. READ-ONLY. Every vendor read is made before
    this returns; raises when one is not proven (or `_Spent`), so nothing of the ticker is concluded from half of it."""
    from api.services import bars_corrections, bars_fetch, bars_night_fill as fill, split_auto
    got = {k: 0 for k in _COUNTS}
    got["tickers"] = 1
    lo, hi = _span()
    if not thin(sym, lo, hi):
        got["not_thin"] = 1
        return got, {}
    if split_auto._norm(sym) in pending:
        got["split_pending"] = 1
        return got, {}
    if sym in splits or bars_fetch.to_polygon_symbol(sym).upper() in splits:
        got["split"] = 1
        return got, {}
    stored = {tf: r for tf in TFS if (r := stored_rows(sym, tf, lo, hi))}
    if not stored:
        return got, {}
    first = datetime.fromtimestamp(min(min(r) for r in stored.values()), _ET).date().isoformat()
    idx = bars_corrections._index(sym) or {}
    if any(str(d)[:10] >= first for by_day in idx.values() for d in by_day):
        got["correction"] = 1
        return got, {}
    lows = {tf: bars_fetch._derived_bucket_start("60", min(r)) if tf in ("15", "30", "60") else min(r)
            for tf, r in stored.items()}
    vendor = vendor_keys(sym, lows, hi, read, take)
    if not any(vendor.get(tf) for tf in stored):
        got["no_answer"] = 1                   # an empty answer proves no bucket empty: nothing is concluded
        return got, {}
    for tf, rows in stored.items():
        if not agree(rows, vendor.get(tf) or {}, fill.agrees):
            got["basis"] = 1
            return got, {}
    priced = any(_shares(rows, vendor.get(tf) or {}) for tf, rows in stored.items())
    cand = candidates(stored, vendor, _skip_keys(sym, stored, lo, hi), got)
    need = sorted({_day_window(t) for tf, rows in cand.items() for t, r in rows.items()
                   if judge(tf, t, r, None) is None})
    tapes: Dict[int, List[tuple]] = {}
    for a, b in need:                          # every read first: a failure leaves the ticker whole
        tapes[a] = tape(sym, a, b, take)
    plan: Dict[str, List[tuple]] = {}
    for tf, rows in cand.items():
        for t, r in sorted(rows.items()):
            day = tapes.get(_day_window(t)[0])
            why = judge(tf, t, r, day, priced)
            if why is None:
                got["tape_empty" if day == [] else "printed"] += 1
                continue
            got[why] += 1
            plan.setdefault(tf, []).append((t, r, why))
    got["series"] = len(plan)
    got["rows"] = sum(len(v) for v in plan.values())
    return got, plan


# ---- the write, and taking it back -------------------------------------------------------------------------------

def remove_series(sym: str, tf: str, night: int, rows: List[tuple]) -> Tuple[int, int]:
    """Delete `rows` ([(ts, row, why)]) where each is still exactly as read: BATCH a transaction, each row logged in
    `junk_remove_undo` inside it. (removed, raced)."""
    from api.services import bars_sqlite as bs
    sym, tf = sym.upper(), str(tf)
    removed = raced = 0
    for i in range(0, len(rows), BATCH):
        part = rows[i:i + BATCH]
        snap = {int(t): (int(t), *r) for t, r, _w in part}
        why = {int(t): w for t, _r, w in part}

        def log(c, keys, snap=snap, why=why):
            c.execute(_UNDO_DDL)
            now = time.time()
            c.executemany("INSERT OR REPLACE INTO junk_remove_undo VALUES (?,?,?,?,?,?,?,?,?,?,?,NULL)",
                          [(int(night), sym, tf, k, *snap[k][1:6], why[k], now) for k in keys])
        gone = bs.delete_rows_if_unchanged(sym, tf, snap, before_commit=log)
        removed += len(gone)
        raced += len(part) - len(gone)
        time.sleep(PAUSE_S)
    return removed, raced


def undo(night: Optional[int] = None, syms: Tuple[str, ...] = ()) -> dict:
    """Put back every row a night removed (`night` None: every night), for `syms` (none: every ticker), each where its
    key is still free (a bar written there since is kept). {restored, kept}."""
    import sqlite3

    from api.services import bars_sqlite as bs
    from api.services import intraday_split_heal as ish
    want = {s.upper() for s in syms}
    q = ("SELECT night, ticker, tf, ts, o, h, l, c, v FROM junk_remove_undo WHERE undone IS NULL"
         + (" AND night=?" if night is not None else "") + " ORDER BY ticker, tf, ts")
    try:
        logged = bs._conn().execute(q, (int(night),) if night is not None else ()).fetchall()
    except sqlite3.OperationalError:
        return {"restored": 0, "kept": 0}
    by: Dict[tuple, list] = {}
    for r in logged:
        if not want or r[1] in want:
            by.setdefault((r[1], r[2]), []).append(r)
    out = {"restored": 0, "kept": 0}
    for (sym, tf), rs in sorted(by.items()):
        for i in range(0, len(rs), BATCH):
            part = rs[i:i + BATCH]
            with bs._WRITE_LOCK:
                c = bs._conn()
                if c.in_transaction:
                    c.commit()
                    bs._committed(c)
                c.execute("BEGIN IMMEDIATE")
                try:
                    back = [r for r in part if c.execute(
                        "INSERT OR IGNORE INTO ohlcv (ticker, tf, ts, o, h, l, c, v) VALUES (?,?,?,?,?,?,?,?)",
                        (sym, tf, int(r[3]), *r[4:9])).rowcount]
                    c.executemany("UPDATE junk_remove_undo SET undone=? WHERE night=? AND ticker=? AND tf=? AND ts=?",
                                  [(time.time(), int(r[0]), sym, tf, int(r[3])) for r in part])
                    if back:
                        bs.bump_series_revs(c, [(sym, tf)], history=True, changed_from=min(int(r[3]) for r in back))
                        bs._stamp_txn(c, [(sym, tf)])
                    c.commit()
                    bs._committed(c)
                except BaseException:
                    c.rollback()
                    bs._rolled_back(c)
                    raise
            if back:
                bs._track(((sym, tf),))
            out["restored"] += len(back)
            out["kept"] += len(part) - len(back)
            time.sleep(PAUSE_S)
        ish._invalidate_served_caches(sym, [tf])
    _log.warning("[junk-remove] undo %s %s: %s", "ALL" if night is None else night, sorted(want) or "every ticker", out)
    return out


# ---- the night ---------------------------------------------------------------------------------------------------

def _fresh_state(how: str) -> dict:
    return {"mode": how, "cutoff": cutoff(), "cursor": "", "failed": {}, "done": False, "nights": 0,
            "last_night": None, "counts": {k: 0 for k in _COUNTS}}


def _load_state() -> dict:
    try:
        with open(_path(STATE_FILE), encoding="utf-8") as f:
            s = json.load(f)
        return s if isinstance(s, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_state(s: dict) -> None:
    p = _path(STATE_FILE)
    tmp = f"{p}.tmp.{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(s, f, sort_keys=True)
    os.replace(tmp, p)


def _owed(night: int) -> bool:
    st = _load_state()
    return not (st.get("mode") == mode() and st.get("cutoff") == cutoff()
                and (st.get("done") or st.get("last_night") == int(night)))


def due(now: datetime) -> Optional[int]:
    """bars-api: the settled day to run for, or None (not off, the leader's settle done, quiet hours, the night fill
    and the vendor check not due, owed)."""
    from api.services import bars_live_store as bls, bars_night_fill as fill, bars_vendor_check as vc
    if mode() == "off":
        return None
    night = int(bls._settle.get("done_ymd") or 0)
    if not (night and bls.SETTLE_ENABLED and bls.enabled()) or bls._settle.get("running") or vc._must_stop(now):
        return None
    if fill.due(now) is not None or vc.due(now) is not None or not _owed(night):
        return None
    return night


def before_build(asof: date, now: Optional[datetime] = None, clock: Optional[Callable[[], datetime]] = None,
                 read: Optional[Callable] = None, tape: Optional[Callable] = None) -> Optional[dict]:
    """The worker: the night's share before its packs are built from the store (`ffseed._nightly`). Never raises."""
    try:
        if mode() == "off":
            return None
        from api.services import bars_vendor_check as vc
        now = now or datetime.now(_ET)
        night = int(asof.strftime("%Y%m%d"))
        if vc._must_stop(now) or not _owed(night):
            return None
        return run(night, tier="worker", clock=clock, read=read, tape=tape)
    except Exception as e:  # noqa: BLE001 - the packs are built whatever happened here
        _log.warning("[junk-remove] the worker's pass failed (the packs are built as the store is): %s", type(e).__name__)
        return None


def _next(st: dict, tried: set, symbols: Optional[List[str]]) -> Tuple[Optional[str], str]:
    """The next ticker after the cursor (one primary-key seek), then a failed one not tried tonight."""
    if not st.get("through"):
        if symbols is not None:
            nxt = next((s for s in sorted(symbols) if s > st["cursor"]), None)
        else:
            from api.services import bars_sqlite
            r = bars_sqlite._conn().execute("SELECT ticker FROM ohlcv WHERE ticker>? ORDER BY ticker LIMIT 1",
                                            (st["cursor"],)).fetchone()
            nxt = None if r is None else str(r[0])
        if nxt is not None:
            return nxt, "order"
        st["through"] = True
    for sym, n in sorted(st["failed"].items()):
        if int(n) < MAX_ATTEMPTS and sym not in tried:
            return sym, "retry"
    return None, ""


def _say(sym: str, plan: Dict[str, List[tuple]], dry: bool, said: list) -> None:
    if said[0] >= LOG_SERIES:
        return
    tag = " (dry)" if dry else ""
    for tf, rows in sorted(plan.items(), key=lambda kv: int(kv[0])):
        said[0] += 1
        why = {w: sum(1 for *_x, y in rows if y == w) for w in WHY}
        sample = [f"{datetime.fromtimestamp(t, _ET).strftime('%Y-%m-%d %H:%M')} c {r[3]} v {r[4]} {w}"
                  for t, r, w in rows[:LOG_ROWS]]
        _log.warning("[junk-remove]%s %s %sm: %d rows %s, such as %s", tag, sym, tf, len(rows),
                     {k: n for k, n in why.items() if n}, "; ".join(sample))


def run(night: int, *, tier: str = "bars-api", clock: Optional[Callable[[], datetime]] = None,
        read: Optional[Callable] = None, tape: Optional[Callable] = None, splits: Optional[set] = None,
        symbols: Optional[List[str]] = None) -> dict:
    """One night's share of the pass, from the saved cursor (module doc). `read(sym, lo, hi, minutes=, take=)`:
    `bars_night_fill.read_proven`; `tape(sym, lo, hi, take)`: `read_tape`; `splits`: the split list since the span
    began (`bars_night_fill.split_names`; unreadable: the night does not start)."""
    from api.services import bars_api_roles, bars_live_store as bls, bars_regrain, bars_vendor_check as vc
    from api.services import intraday_split_heal as ish
    how = mode()
    if how == "off":
        return {"refused": f"{ENV} is off"}
    bars_api_roles.leader_only("junk bar removal")
    clock = clock or (lambda: datetime.now(_ET))
    if read is None:
        from api.services import bars_night_fill
        read = bars_night_fill.read_proven
    tape = tape or read_tape
    st = _load_state()
    if st.get("mode") != how or st.get("cutoff") != cutoff():
        st = _fresh_state(how)
    st["nights"] = int(st.get("nights") or 0) + 1
    st["last_night"] = int(night)
    total = {k: int((st.get("counts") or {}).get(k, 0)) for k in _COUNTS}
    tonight = {k: 0 for k in _COUNTS}
    t0, ended, budget, cap, row_cap = time.monotonic(), "done", budget_s(tier), max_calls(), max_rows()
    spent, errors, tried, said = [0], 0, set(), [0]

    def take() -> None:
        if spent[0] >= cap:
            raise _Spent()
        bls._settle_take()
        spent[0] += 1
    _state.update(running=True, ended=None)
    try:
        pending = bars_regrain._split_pending()
        if splits is None:
            from api.services import bars_night_fill
            splits = bars_night_fill.split_names(datetime.fromtimestamp(_span()[0], _ET).date())
        if pending is None or splits is None:
            ended = "the split record or the split list is unreadable"
        else:
            while True:
                sym, src = _next(st, tried, symbols)
                if sym is None:
                    break
                if vc._must_stop(clock()) or (tier == "bars-api" and bls._settle.get("running")):
                    ended = "out of time"
                    break
                if time.monotonic() - t0 >= budget:
                    ended = "tonight's seconds are spent"
                    break
                if spent[0] >= cap:
                    ended = "tonight's vendor calls are spent"
                    break
                if tonight["removed" if how == "on" else "rows"] >= row_cap:
                    ended = "tonight's rows are spent"
                    break
                if errors >= BREAKER:
                    ended = "breaker"
                    break
                tried.add(sym)
                busy, before = time.thread_time(), spent[0]
                try:
                    got, plan = plan_ticker(sym, read, take, tape, pending, splits)
                    errors = 0
                    st["failed"].pop(sym, None)
                except _Spent:
                    tonight["calls"] += spent[0] - before
                    total["calls"] += spent[0] - before
                    ended = "tonight's vendor calls are spent"
                    break
                except Exception as e:  # noqa: BLE001 - not proven: nothing of it changed
                    from api.services.log_redaction import redact
                    _log.info("[junk-remove] %s: %s", sym, redact(f"{type(e).__name__}: {e}"))
                    got, plan = {"tickers": 1, "failed": 1}, {}
                    errors += 1
                    st["failed"][sym] = int(st["failed"].get(sym, 0)) + 1
                if plan:
                    _say(sym, plan, how != "on", said)
                if plan and how == "on":
                    for tf, rows in plan.items():
                        r, x = remove_series(sym, tf, night, rows)
                        got["removed"] = got.get("removed", 0) + r
                        got["raced"] = got.get("raced", 0) + x
                    ish._invalidate_served_caches(sym, sorted(plan))
                if src == "order":
                    st["cursor"] = sym
                else:
                    got["tickers"] = 0
                got["calls"] = spent[0] - before
                for k, v in got.items():
                    tonight[k] = tonight.get(k, 0) + v
                    total[k] = total.get(k, 0) + v
                st["counts"] = total
                _save_state(st)
                time.sleep(vc.REST * (time.thread_time() - busy))
        if ended == "done" and any(int(n) < MAX_ATTEMPTS for n in st["failed"].values()):
            ended = "failed tickers are asked again next night"
        if ended == "done":
            st["done"] = True
        st["counts"] = total
        _save_state(st)
    finally:
        _state.update(running=False, ended=ended)
    res = {"mode": how, "tier": tier, "night": int(night), "ended": ended, "done": bool(st.get("done")),
           "cursor": st.get("cursor"), "retry": len(st.get("failed") or {}), "tonight": tonight, "total": total,
           "cutoff": cutoff(), "seconds": round(time.monotonic() - t0, 1)}
    _log.warning("[junk-remove]%s %s", "" if how == "on" else " (dry)", json.dumps(res, sort_keys=True))
    return res


def status() -> dict:
    return {"mode": mode(), "cutoff": cutoff(), "days": days(), "max_calls": max_calls(), "max_rows": max_rows(),
            "budget_s": budget_s(), "worker_budget_s": budget_s("worker"), **_state, "pass": _load_state()}


def _cli(argv: List[str]) -> int:
    if len(argv) >= 2 and argv[0] == "undo":
        night = None if argv[1].upper() == "ALL" else int(argv[1])
        print(json.dumps(undo(night, tuple(argv[2:]))))
        return 0
    print("usage: python -m api.services.bars_junk_remove undo <night YYYYMMDD | ALL> [TICKER ...]")
    return 2


if __name__ == "__main__":                       # pragma: no cover - the operator's undo, on the tier that removed them
    import sys
    raise SystemExit(_cli(sys.argv[1:]))
