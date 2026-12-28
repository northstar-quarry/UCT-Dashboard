"""THE PACK RECONCILE'S STORE REPAIRS (2026-12-27). FLAG: PACK_RECONCILE_REPAIRS = 0 (the default: nothing) | dry | 1.

WHY. bars-api corrects its own store from the vendor, and the worker (whose store builds the device packs) never gets
those corrections, so a device paints the pack's old value and repaints when /api/bars answers the corrected one:
  * THE HALF-TICK REPAIR (`bars_half_tick_repair`, run 202612260235) rewrote 232,525 intraday rows of ~625 tickers,
    2026-11-30 to 12-24, 75% of them 1m. Its line 7 assumed the worker already held the vendor's value. It did not: in a
    random 400 of its keys the worker held the low pre-repair price for 329, the half-up price for 55, and 16 not at all
    (GNS 5m 1798041000: 0.3797 on the worker, 0.3798 on bars-api and at the vendor).
  * THE DAILY ROWS BEFORE ~2026-08-07 are 2-decimal on the worker and 4-decimal on bars-api (ARWR D 20260630 high:
    84.06 against 84.055). `daily_precision_heal` reads bars-api's store, which is already right: it finds nothing.
  * THE VENDOR CHECK (`bars_vendor_check`) writes the vendor's bar over bars-api's 1m and 5m.
The pack reconcile (`pack_reconcile`) missed them: it runs once per pair of published builds, compares 5m / 15m / 30m /
60m only (1m and D are counted), its 1m pack reaches ~2.5 sessions, and a row it sends with an OLD read instant (the
repair's) loses to the worker's seal (`settle_share.apply_day`: `newer_read` / `unproven`).

THE DESIGN: ONE CHANNEL, THE PACK RECONCILE'S, AND THE VENDOR DECIDES. bars-api's repair RECORDS name the keys that were
corrected (they are the work list, never the value); a FRESH vendor read decides each one; the worker applies it with a
rule that matches the repair's own rule, against ITS OWN row. Nothing of bars-api's store is ever copied.
  * BARS-API (`step`, called by pack_reconcile's own loop right after its `step`; the leader; pack_reconcile's quiet
    window (21:30-04:00 ET on a trading day: never RTH) and never while the night's settle is due or running; never
    beside pack_reconcile's own run (they share `pack_reconcile._running`); and only once that night's pair of builds is
    compared (`pack_reconcile.pair_done`), so the build-pair run keeps its priority). Each run, at most
    PACK_RECONCILE_REPAIRS_TICKERS (200) tickers, PACK_RECONCILE_REPAIRS_CALLS (1000) vendor reads on the ARBITER's own
    budget (`pack_reconcile._arb_take`), PACK_RECONCILE_REPAIRS_ROWS (250,000) published rows, and
    PACK_RECONCILE_REPAIRS_DEADLINE_S (1800 s); between tickers it stops for the window, the settle and the deadline. A
    ticker whose split is pending is left (`split_pending`); an unreadable split record starts nothing.
      - half_tick (1m / 5m / 15m / 30m / 60m): every `half_tick_undo` row not undone whose stored row is STILL its post-
        image. The vendor is read (`bars_night_fill.read_proven`: proven complete, else nothing of the ticker); a key
        goes only when the vendor's o / h / l / c still ARE the post-image at 4 decimals (`vendor_moved` otherwise,
        `vendor_lacks` with no bar). The 15m / 30m / 60m are made from the vendor's 5m as the repair made them.
      - vendor_check (1m / 5m only: the vendor's native timeframes; a 15m / 30m / 60m correction is the vendor's 5m-made
        bar, and the worker holds the vendor's NATIVE 15m, which pack_reconcile's arbitration compares in that form):
        every `vendor_check_log` row not undone, still exactly as written; it goes when `bars_vendor_check.mend` finds
        nothing material between the vendor's fresh bar and that row (the vendor still says what the check wrote).
      - d_precision (D, rows dated before BARS_D_PRECISION_HEAL_UNTIL): no record exists (bars-api's own D is right), so
        the D packs (main and ext: the worker's own values, full depth) are compared with bars-api's stored D, at most
        PACK_RECONCILE_REPAIRS_D_TICKERS (1500) symbols a run from a cursor; a bar is a candidate when every price is
        bars-api's at 4 decimals or bars-api's rounded to 2 (`d2_fix`), one at least the latter. One vendor read per
        candidate ticker (`daily_basis_rewrite.vendor_bars`, split-only adjusted); a bar goes when the PACK's row is the
        2-decimal copy of the VENDOR's (`d2_fix` against the vendor). A date the corrections ledger names is left
        (`ledgered`). A ticker whose read failed or whose corrections ledger this process has not loaded (GIVE_UP runs
        at most), or that the worker left pending, is owed (`again`) and read before the cursor goes on.
    Each published row carries its vendor read's instant. ONE object a run (`pack-reconcile/repairs/<run>.json.gz`),
    named in `pack-reconcile/repairs/index.json` (the last INDEX_KEEP objects, kept in this service's own state file).
    `dry` reads and publishes the same (an object marked dry); bars-api writes NOTHING to its store either way.
  * THE WORKER (`run_due`, FIRST in `ffseed.share_steps`: in `spike_share.due`'s window, never while a build runs, and
    never inside a trading day's 09:25-16:05 ET) applies the objects it has not applied, oldest first: one a call, then
    more while the call's rows budget holds the next one whole and APPLY_S has not passed. A
    worker on `1` applies only an object built on `1` (pack_reconcile's review L2). For each key it HOLDS (a key it does
    not hold is never inserted: `not_held`):
      - half_tick: each price the vendor's, or the vendor's stored ONE TICK LOW by Python's round of the half tick
        (`intraday_precision_heal.half_tick_low`, the repair's own test); any other price: the row is left whole
        (`not_this`). Prices only; the volume is never written.
      - d_precision: each price the vendor's at 4 decimals, or the vendor's rounded to 2 (`daily_precision_heal._two`);
        any other: left whole. Prices only. A ledgered date: left.
      - vendor_check: `bars_vendor_check.mend(vendor's bar, our row)` (its own rule: the vendor's open, close and
        volume, never a wick made longer than ours past them), only where our open and close are within
        `spike_share.BASIS_TOL` of the vendor's (`basis` otherwise).
      Left too: a row with any price under $0.01 on either side (`subpenny`, bars_regrain's rule; bars-api never sends
      one either), a key an un-reverted split / basis repair wrote or the spike repair replaced (`held`), an impossible
      result (`inconsistent`), and a key OUR read or write can be as new as the vendor's answer (`newer_read`, SKEW_S
      of the two clocks' difference allowed for: ours =
      the newest of the series' last write (`rev`), our ledger read of the session, and our seal's check instant when it
      covers the key: a series written at all since bars-api's vendor read is left whole and sent again, so nothing of
      ours newer than the vendor's answer is ever overwritten). Every kind of a ticker is judged before any is written.
    THE WRITE: compare-and-set per row (only while it is still exactly what was judged), each row's pre- and post-image
    logged in `repair_bridge_undo` (bars.db) BEFORE its UPDATE, in the same transaction; history_rev moved once per
    changed series (`changed_from` = its oldest changed key: every device holding it re-reads it); the served caches
    dropped. At most PACK_RECONCILE_REPAIRS_APPLY_ROWS (250,000) rows a call. The worker reports each object back
    (`pack-reconcile/repairs/worker-<mode>.json.gz`: the tickers it settled, and those `pending`: a key left
    `newer_read`, raced, past the rows budget, or a D ledger not loaded yet), and bars-api sends a ticker again only when
    the worker did not settle it, its records changed (a key repaired again counts), or no report came within IN_FLIGHT_S.
DRY FIRST: `python -m api.services.pack_reconcile_repairs census` on bars-api (READ ONLY, no vendor read) prints the
backlog per kind and timeframe (`census --daily` the D bars too, in the quiet window only). Then
PACK_RECONCILE_REPAIRS=dry on the worker and bars-api. What to read:
  * bars-api `[pack-reconcile] repairs published {...}`: per kind and timeframe, `published` against `vendor_moved` /
    `vendor_lacks` / `subpenny` / `ledgered`; `failed`, `ended`.
  * bars-api `[pack-reconcile] repairs backlog dry {...}` (also `backlog` in DATA_DIR/pack_reconcile_repairs_publish
    .json): `keys_published` this run, `keys` {total, settled, in_flight, split_pending, left}, `tickers_left`, `daily` (symbols left,
    bars found, bars left at the share found so far), `runs_left` at these budgets, `runs_fit_tonight`, `runs_a_night`,
    `nights_left` (tonight counted; 0: nothing left to send).
  * the worker `[pack-reconcile] repairs worker dry {...}` (also DATA_DIR/pack_reconcile_repairs_worker_dry.json):
    `counts` of the object and `total` over every object so far, per kind and timeframe: `would_write` is what `1`
    writes; `same`, `not_held`, `held`, `not_this`, `basis`, `subpenny`, `ledgered` stay as they are; `newer_read` is
    sent again; `objects_left` wait for the next call. A ticker sent twice counts twice in `total`.
UNDO (worker): `python -m api.services.pack_reconcile_repairs undo <run>` (or `undo ALL`: every run, the newest first)
puts back every logged row still exactly as written (a row written since is `kept`); a run the log does not hold is
REFUSED (exit 2, the runs it holds listed); refused inside a trading day's 09:25-16:05 ET. `runs` lists them. Set
PACK_RECONCILE_REPAIRS=0 on both services first. bars-api still holds those tickers as settled: to send them again later,
delete its DATA_DIR/pack_reconcile_repairs.json.
"""
from __future__ import annotations

import gzip
import hashlib
import json
import logging
import os
import sqlite3
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Callable, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

from api.services import pack_reconcile as pr
from api.services import rth_write_budget as _rth

log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

ENV = "PACK_RECONCILE_REPAIRS"
KIND = "pack-reconcile-repairs"
VERSION = 1
PREFIX = "pack-reconcile/repairs/"
INDEX_KEY = PREFIX + "index.json"
OBJ_KEY = PREFIX + "{run}.json.gz"
REPORT_KEY = PREFIX + "worker-{mode}.json.gz"
INDEX_KEEP = 30
REPORT_KEEP = 60
HT, VC, D2 = "half_tick", "vendor_check", "d_precision"
KINDS = (HT, VC, D2)
HT_TFS = ("1", "5", "15", "30", "60")
VC_TFS = ("1", "5")
UNDO_TABLE = "repair_bridge_undo"
_UNDO_DDL = (f"CREATE TABLE IF NOT EXISTS {UNDO_TABLE} (night TEXT NOT NULL, ticker TEXT NOT NULL, tf TEXT NOT NULL, "
             "ts INTEGER NOT NULL, o REAL, h REAL, l REAL, c REAL, v REAL, o2 REAL, h2 REAL, l2 REAL, c2 REAL, v2 REAL, "
             "kind TEXT NOT NULL, at REAL NOT NULL, undone REAL, PRIMARY KEY (night, ticker, tf, ts))")
TICKERS_DEFAULT = 200
CALLS_DEFAULT = 1000
ROWS_DEFAULT = 250_000
DEADLINE_S_DEFAULT = 1800
D_TICKERS_DEFAULT = 1500
APPLY_ROWS_DEFAULT = 250_000
#: a ticker published and never reported by the worker is sent again after this long
IN_FLIGHT_S = 86400.0
#: bars-api's runs are at least this far apart (a run that found nothing waits for the records to change). The vendor's
#: pace is the arbiter's own rate, never this
GAP_S = 300.0
#: (D) a symbol whose vendor read failed this many runs is passed (counted `gave_up`); this many failures in a row end
#: the run (the vendor is not answering)
GIVE_UP = 3
FAILS_IN_A_ROW = 5
#: the two services' clocks agree to within this: a write or read of ours less than this BEFORE the vendor's answer may
#: really be after it, and is taken so (`newer_read`)
SKEW_S = 60.0
#: the worker starts another object in the same call only within this long of the call's start
APPLY_S = 600.0
#: the runs of the last this many seconds are this night's (`backlog`)
NIGHT_S = 12 * 3600.0
#: the calendar span one vendor read covers (pack_reconcile's: 45 days of 1m stay under one 50,000-row page)
CHUNK_DAYS = pr.ARB_CHUNK_DAYS
BATCH = 2000
_EPS = 1e-9
STATE_FILE = "pack_reconcile_repairs.json"
PUBLISH_FILE = "pack_reconcile_repairs_publish.json"
APPLIED_FILE = "pack_reconcile_repairs_applied.json"
WORKER_FILE = "pack_reconcile_repairs_worker_{mode}.json"
REPORT_FILE = "pack_reconcile_repairs_report_{mode}.json"
TOP = 50
_running = threading.Event()


def mode() -> str:
    """"0" (off, the default), "dry" or "1". Read per call, on both services."""
    m = os.environ.get(ENV, "0").strip().lower()
    return m if m in ("dry", "1") else "0"


def _num(raw: Optional[str], default: int) -> int:
    try:
        return max(0, int(raw))
    except (TypeError, ValueError):                       # not set, or no number
        return default


def caps() -> dict:
    return {"tickers": _num(os.environ.get("PACK_RECONCILE_REPAIRS_TICKERS"), TICKERS_DEFAULT),
            "calls": _num(os.environ.get("PACK_RECONCILE_REPAIRS_CALLS"), CALLS_DEFAULT),
            "rows": _num(os.environ.get("PACK_RECONCILE_REPAIRS_ROWS"), ROWS_DEFAULT),
            "deadline_s": _num(os.environ.get("PACK_RECONCILE_REPAIRS_DEADLINE_S"), DEADLINE_S_DEFAULT),
            "d_tickers": _num(os.environ.get("PACK_RECONCILE_REPAIRS_D_TICKERS"), D_TICKERS_DEFAULT),
            "apply_rows": _num(os.environ.get("PACK_RECONCILE_REPAIRS_APPLY_ROWS"), APPLY_ROWS_DEFAULT)}


# ── the rules (PURE): what a repair's correction is, judged against any store's row ────────────────────────────────────

def _subpenny(row) -> bool:
    """Any of o / h / l / c under $0.01 (`bars_regrain.SUBPENNY`): the grain is a visible share of the price, and every
    repair leaves such a row as it is."""
    from api.services.bars_regrain import SUBPENNY
    return any(x is not None and float(x) < SUBPENNY for x in row[:4])


def _consistent(o: float, h: float, l: float, c: float) -> bool:
    return h >= max(o, c) and l <= min(o, c) and l > 0


def ht_fix(have, vendor) -> Tuple[Optional[tuple], str]:
    """(the corrected (o, h, l, c), "fix") when each of `have`'s o / h / l / c is `vendor`'s or `vendor`'s stored one tick
    low by Python's round of a half tick (`intraday_precision_heal.half_tick_low`) and one at least the latter; else
    (None, "same" | "not_this" | "inconsistent"). PURE."""
    from api.services.intraday_precision_heal import half_tick_low
    new, moved = [], 0
    for s, v in zip(have[:4], vendor[:4]):
        s, v = float(s), float(v)
        if abs(s - v) <= _EPS:
            new.append(s)
        elif half_tick_low(s, v):
            new.append(v)
            moved += 1
        else:
            return None, "not_this"
    if not moved:
        return None, "same"
    if not _consistent(*new):
        return None, "inconsistent"
    return tuple(new), "fix"


def d2_fix(have, vendor) -> Tuple[Optional[tuple], str]:
    """(the corrected (o, h, l, c), "fix") when each of `have`'s o / h / l / c is `vendor`'s at 4 decimals or `vendor`'s
    rounded to 2 (Python's round or half up: `daily_precision_heal._two`) and one at least the latter; else (None,
    "same" | "not_this" | "inconsistent"). PURE."""
    from api.services.daily_precision_heal import _two
    new, moved = [], 0
    for s, v in zip(have[:4], vendor[:4]):
        s, v4 = float(s), round(float(v), 4)
        if abs(s - v4) <= _EPS:
            new.append(s)
        elif any(abs(s - x) <= _EPS for x in _two(v4)):
            new.append(v4)
            moved += 1
        else:
            return None, "not_this"
    if not moved:
        return None, "same"
    if not _consistent(*new):
        return None, "inconsistent"
    return tuple(new), "fix"


def vc_fix(have, vendor) -> Tuple[Optional[tuple], str]:
    """(the stored row's new (o, h, l, c, v), "fix") by the vendor check's own rule (`bars_vendor_check.mend`) over
    `have` (o, h, l, c, v) from the vendor's (o, h, l, c, v), only on the same basis (open and close within BASIS_TOL);
    else (None, "same" | "basis")."""
    from api.services import bars_vendor_check as vcm
    from api.services import spike_share
    if not (spike_share._near(vendor[0], have[0]) and spike_share._near(vendor[3], have[3])):
        return None, "basis"
    got = vcm.mend(dict(zip("ohlcv", (float(x) for x in vendor[:5]))), (0, *have[:5]))
    if got is None:
        return None, "same"
    return tuple(float(x) for x in got[:4]) + (int(round(float(got[4] or 0))),), "fix"


# ── bars-api: the records (READ ONLY) ────────────────────────────────────────────────────────────────────────────────

def _q(c, sql: str, args=()) -> list:
    try:
        return c.execute(sql, args).fetchall()
    except sqlite3.OperationalError:                      # no such table: that repair never ran here
        return []


def records(c=None) -> Dict[str, dict]:
    """{SYM: {"half_tick": {tf: {ts: post (o, h, l, c)}}, "vendor_check": {tf: {ts: post (o, h, l, c, v)}}, "fp"}}: every
    key a repair wrote on THIS store, not undone, whose stored row is STILL exactly what it wrote (anything written over
    it since is another writer's: not this repair's correction). READ ONLY."""
    from api.services import bars_sqlite
    c = c or bars_sqlite._conn()
    out: Dict[str, dict] = {}
    for sym, tf, ts, o, h, l, cl in _q(
            c, "SELECT DISTINCT r.ticker, r.tf, r.ts, r.o2, r.h2, r.l2, r.c2 FROM half_tick_undo r JOIN ohlcv o ON "
               "o.ticker = r.ticker AND o.tf = r.tf AND o.ts = r.ts WHERE r.undone IS NULL AND o.o IS r.o2 AND "
               "o.h IS r.h2 AND o.l IS r.l2 AND o.c IS r.c2"):
        if str(tf) in HT_TFS and None not in (o, h, l, cl):
            out.setdefault(str(sym), {}).setdefault(HT, {}).setdefault(str(tf), {})[int(ts)] = (o, h, l, cl)
    for sym, tf, ts, o, h, l, cl, v in _q(
            c, "SELECT DISTINCT r.ticker, r.tf, r.ts, r.o2, r.h2, r.l2, r.c2, r.v2 FROM vendor_check_log r JOIN ohlcv o "
               "ON o.ticker = r.ticker AND o.tf = r.tf AND o.ts = r.ts WHERE r.undone IS NULL AND r.tf IN ('1', '5') "
               "AND o.o IS r.o2 AND o.h IS r.h2 AND o.l IS r.l2 AND o.c IS r.c2 AND o.v IS r.v2"):
        if None not in (o, h, l, cl):
            out.setdefault(str(sym), {}).setdefault(VC, {}).setdefault(str(tf), {})[int(ts)] = (o, h, l, cl, v or 0)
    for sym, e in out.items():
        # the values too: a key repaired again (a later night's check) is a new correction
        e["fp"] = hashlib.sha1(json.dumps({k: {tf: sorted((t, *p) for t, p in ks.items()) for tf, ks in e[k].items()}
                                           for k in (HT, VC) if k in e}, sort_keys=True).encode()).hexdigest()[:16]
    return out


def _records_stamp(c) -> list:
    """A cheap stamp of the record tables (count, newest night): a run that found nothing waits for it to change."""
    return [list(r) for t in ("half_tick_undo", "vendor_check_log")
            for r in (_q(c, f"SELECT COUNT(*), MAX(night) FROM {t} WHERE undone IS NULL") or [[0, None]])]


def _n_keys(e: dict) -> int:
    return sum(len(ks) for k in (HT, VC) for ks in (e.get(k) or {}).values())


def runs_left(cap: dict, *, tickers: int, keys: int, pace: Optional[int] = None, d_symbols: int = 0,
              d_tickers: int = 0) -> int:
    """bars-api's runs still needed at these budgets: the record tickers left (at most `pace`, what a run the budgets
    ended really read, else the tickers cap) and their keys (the rows cap), then the D symbols left to compare and the
    vendor reads of the `d_tickers` expected among them. PURE."""
    def up(n, per):
        return -(-int(n) // max(1, int(per))) if n > 0 else 0
    return max(up(tickers, pace or cap["tickers"]), up(keys, cap["rows"])) + max(up(d_symbols, cap["d_tickers"]),
                                                                                  up(d_tickers, cap["calls"]))


def _runs_fit(now: datetime, seconds: float) -> int:
    """How many more runs of `seconds` fit before the quiet window closes (24 h at most)."""
    left = 0
    while left < 86400 and pr._quiet(now + timedelta(seconds=left + 300)):
        left += 300
    return int(left // (GAP_S + max(1.0, seconds)))


def nights(runs: int, fit: int, a_night: int) -> int:
    """The nights `runs` more runs need, tonight counted: `fit` still fit tonight, `a_night` in a night like it. PURE."""
    if runs <= 0:
        return 0
    return 1 if runs <= fit else 1 + -(-(runs - fit) // max(1, a_night))


def backlog(recs: Dict[str, dict], st: dict, m: str, *, cap: dict, published: int, pace: Optional[int], d_total: int,
            now: datetime, seconds: float, waiting: frozenset = frozenset()) -> dict:
    """THE BACKLOG after a run (its state `st` already moved): the record keys settled by the worker, sent and not yet
    reported (`in_flight`), waiting for their ticker's split (`waiting`: no run sends them), and left; the D symbols left to compare and the bars expected among them (the share found so
    far; None before the first D run); the runs left at these budgets, the runs of a night like this one, the nights."""
    done, flight = st["done"][m], st["flight"][m]
    keys = {"total": 0, "settled": 0, "in_flight": 0, "split_pending": 0, "left": 0}
    left = 0
    for s, e in recs.items():
        n = _n_keys(e)
        keys["total"] += n
        where = "settled" if done.get(s) == e["fp"] else "in_flight" if s in flight else \
            "split_pending" if s in waiting else "left"
        keys[where] += n
        left += where == "left"
    d = (st.get("d") or {}).get(m) or {}
    seen, again = int(d.get("seen") or 0), len(d.get("again") or ())
    d_left = 0 if d.get("done") else max(0, int(d_total) - seen)
    share = d_left / seen if seen else 0.0
    d_tickers = int(round(int(d.get("cand_tickers") or 0) * share))
    runs = runs_left(cap, tickers=left, keys=keys["left"], pace=pace, d_symbols=d_left + again,
                     d_tickers=d_tickers + again)
    fit = _runs_fit(now, seconds)
    a_night = max(1, sum(1 for t in st.get("ends") or () if time.time() - float(t) < NIGHT_S) + fit)
    return {"keys_published": int(published), "keys": keys, "tickers_left": left,
            "daily": {"symbols": int(d_total), "symbols_left": d_left, "again": again,
                      "bars_found": int(d.get("cand_bars") or 0),
                      "bars_left_estimate": int(round(int(d.get("cand_bars") or 0) * share)) if seen else None},
            "runs_left": runs, "runs_fit_tonight": fit, "runs_a_night": a_night, "nights_left": nights(runs, fit, a_night)}


def census(c=None, *, daily: bool = False, get=None, now: Optional[datetime] = None) -> dict:
    """THE BACKLOG, READ ONLY, NO VENDOR READ: the keys each repair wrote and still holds, per timeframe; the tickers;
    what this store's state says was sent / settled per mode. `daily`: the published D packs compared whole with this
    store's D too (the candidate bars and tickers; refused outside the quiet window: it reads every packed daily bar)."""
    now = now or datetime.now(_ET)
    if daily and not pr._quiet(now):
        return {"refused": "census --daily compares every packed daily bar: only in the quiet window (21:30-04:00 ET, "
                           "or a day with no session)"}
    recs = records(c)
    out: dict = {"half_tick": {}, "vendor_check": {}, "tickers": len(recs)}
    for e in recs.values():
        for k in (HT, VC):
            for tf, ks in (e.get(k) or {}).items():
                out[k][tf] = out[k].get(tf, 0) + len(ks)
    st = _load_state()
    out["state"] = {m: {"settled": sum(1 for s, fp in (st.get("done", {}).get(m) or {}).items()
                                       if (recs.get(s) or {}).get("fp") == fp),
                        "in_flight": len((st.get("flight", {}).get(m) or {})),
                        "d": (st.get("d") or {}).get(m)} for m in ("dry", "1")}
    cand: Dict[str, dict] = {}
    if daily:
        if get is None:
            from api.services import data_sync
            get = data_sync.get_bytes
        syms = 0
        for data in (pr._pack_bytes(get, e) for e in _d_packs(pr._manifests(get)[0])):
            if data is None:
                return {"refused": "a D pack could not be read"}
            from api.services import ffseed_format as fmt
            names = sorted(fmt.iter_symbols(fmt.read_trailer(data)))
            syms += len(names)
            cand.update(d_candidates(data, names, c))
        out["d_precision"] = {"symbols": syms, "tickers": len(cand), "bars": sum(len(v) for v in cand.values())}
    out["runs_at_these_budgets"] = runs_left(
        caps(), tickers=len(recs), keys=sum(_n_keys(e) for e in recs.values()),
        d_symbols=(out.get("d_precision") or {}).get("symbols", 0), d_tickers=len(cand))
    return out


def _load_state() -> dict:
    return pr._read_json(STATE_FILE)


def _save_state(st: dict) -> None:
    pr._write_json(STATE_FILE, st)


def _absorb_report(st: dict, m: str, get) -> None:
    """The worker's report of the objects it applied: a ticker it settled is done for this mode (at the records it was
    sent for); one it left pending, or one never reported within IN_FLIGHT_S, is sent again (a D ticker: the D state's
    `again`, read before the cursor goes on)."""
    try:
        raw = get(REPORT_KEY.format(mode=m))
        rep = json.loads(gzip.decompress(raw)) if raw else {}
    except Exception:  # noqa: BLE001 - no report yet
        rep = {}
    objs = (rep or {}).get("objects") or {}
    flight = st.setdefault("flight", {}).setdefault(m, {})
    done = st.setdefault("done", {}).setdefault(m, {})
    now = time.time()
    for sym in list(flight):
        f = flight[sym]
        got = objs.get(str(f.get("run")))
        if got is not None:
            if sym in set(got.get("settled") or ()):
                done[sym] = f.get("fp")
            flight.pop(sym)
        elif now - float(f.get("at") or 0) > IN_FLIGHT_S:
            flight.pop(sym)
    dflight = st.setdefault("dflight", {}).setdefault(m, {})
    d = st.setdefault("d", {}).setdefault(m, {})
    for sym in list(dflight):
        f = dflight[sym]
        got = objs.get(str(f.get("run")))
        if got is not None and sym in set(got.get("settled") or ()):
            dflight.pop(sym)
        elif got is not None or now - float(f.get("at") or 0) > IN_FLIGHT_S:
            dflight.pop(sym)
            d["again"] = sorted(set(d.get("again") or ()) | {sym})


# ── bars-api: the vendor (fresh reads) ───────────────────────────────────────────────────────────────────────────────

class _Spent(Exception):
    """The run's vendor calls are spent: the ticker being read is left whole."""


def _day_ymd(t: int) -> int:
    return int(datetime.fromtimestamp(int(t), _ET).strftime("%Y%m%d"))


def _chunks(keys: List[int]) -> List[Tuple[int, int]]:
    """[lo, hi) spans of at most CHUNK_DAYS calendar days holding every key (ascending; `hi` past the last key's day)."""
    out: List[Tuple[int, int]] = []
    for k in sorted(set(keys)):
        if out and k - out[-1][0] < CHUNK_DAYS * 86400:
            out[-1] = (out[-1][0], k)
        else:
            out.append((k, k))
    return [(lo - lo % 60, hi + 86400) for lo, hi in out]


def vendor_rows(sym: str, tfs: set, lo: int, hi: int, read: Callable, take: Callable) -> Dict[str, Dict[int, tuple]]:
    """{tf: {ts: (o, h, l, c, v)}} of the vendor over [lo, hi): its own 1m and 5m, and the 15m / 30m / 60m made from that
    5m as the store makes them (`bars_fetch._resample_derived`). Every read PROVEN (raises otherwise), all made before
    this returns."""
    from api.services import bars_fetch

    def tab(rows):
        return {int(b["t"]): (b["o"], b["h"], b["l"], b["c"], b.get("v") or 0) for b in rows
                if None not in (b.get("o"), b.get("h"), b.get("l"), b.get("c"))}
    out: Dict[str, Dict[int, tuple]] = {}
    if tfs & {"5", "15", "30", "60"}:
        five = read(sym, lo, hi, minutes=5, take=take)
        out["5"] = tab(five)
        if tfs & {"15", "30", "60"}:
            fifteen = bars_fetch._resample_derived("15", five)
            out["15"] = tab(fifteen)
            out["30"] = tab(bars_fetch._resample_derived("30", fifteen))
            out["60"] = tab(bars_fetch._resample_derived("60", fifteen))
    if "1" in tfs:
        out["1"] = tab(read(sym, lo, hi, minutes=1, take=take))
    return out


def _same4(a, b) -> bool:
    return all(round(float(x), 4) == round(float(y), 4) for x, y in zip(a[:4], b[:4]))


def _count(st: dict, kind: str, tf: str, what: str, n: int = 1) -> None:
    st.setdefault(kind, {}).setdefault(tf, {}).setdefault(what, 0)
    st[kind][tf][what] += n


def decide_intraday(sym: str, rec: dict, read: Callable, take: Callable, st: dict) -> Dict[str, Dict[str, list]]:
    """{kind: {tf: [row]}} to publish for one ticker's records: each key the vendor's fresh read still says what the
    repair wrote. half_tick rows [t, o, h, l, c, at]; vendor_check rows [t, o, h, l, c, v, at]. Raises (nothing of the
    ticker) when a read is not proven or the calls are spent."""
    keys = [t for k in (HT, VC) for ks in (rec.get(k) or {}).values() for t in ks]
    tfs = {tf for k in (HT, VC) for tf in (rec.get(k) or {})}
    answers = []
    for lo, hi in _chunks(keys):
        at = time.time()
        answers.append((lo, hi, at, vendor_rows(sym, tfs, lo, hi, read, take)))
    out: Dict[str, Dict[str, list]] = {}
    for kind in (HT, VC):
        for tf, ks in sorted((rec.get(kind) or {}).items()):
            for t, post in sorted(ks.items()):
                lo, hi, at, vm = next(a for a in answers if a[0] <= t < a[1])
                v = (vm.get(tf) or {}).get(t)
                if v is None:
                    _count(st, kind, tf, "vendor_lacks")
                    continue
                if _subpenny(v) or _subpenny(post):
                    _count(st, kind, tf, "subpenny")          # the grain is a visible share of the price: never
                    continue
                if kind == HT:
                    ok = _same4(v, post)
                else:
                    from api.services import bars_vendor_check as vcm
                    ok = vcm.mend(dict(zip("ohlcv", (float(x) for x in v[:5]))), (t, *post[:5])) is None
                if not ok:
                    _count(st, kind, tf, "vendor_moved")       # the vendor no longer says what the repair wrote
                    continue
                row = [int(t), *(round(float(x), 4) for x in v[:4])]
                if kind == VC:
                    row.append(int(round(float(v[4] or 0))))
                out.setdefault(kind, {}).setdefault(tf, []).append(row + [float(at)])
                _count(st, kind, tf, "published")
    return out


# ── bars-api: the daily candidates (the D packs against this store) ──────────────────────────────────────────────────

def _d_until() -> int:
    from api.services import daily_precision_heal as dph
    return dph._ymd(dph.until())


def d_candidates(data: bytes, syms: List[str], c=None) -> Dict[str, Dict[int, tuple]]:
    """{SYM: {YYYYMMDD: the pack's (o, h, l, c)}} of the D pack's bars dated before UNTIL whose prices are the 2-decimal
    copy of this store's (`d2_fix`). READ ONLY."""
    from api.services import bars_sqlite
    from api.services import ffseed_format as fmt
    c = c or bars_sqlite._conn()
    tr = fmt.read_trailer(data)
    held = set(fmt.iter_symbols(tr))
    until = _d_until()
    out: Dict[str, Dict[int, tuple]] = {}
    for sym in syms:
        if sym not in held:
            continue
        served = fmt.read_served(data, sym, tr) or []
        bars = {int(str(b["t"]).replace("-", "")): (b["o"], b["h"], b["l"], b["c"]) for b in served}
        bars = {k: b for k, b in bars.items() if k < until}
        if not bars:
            continue
        mine = pr._stored(c, sym, "D", min(bars), max(bars))
        for k, b in bars.items():
            m = mine.get(k)
            if m is not None and d2_fix(b, m[1:5])[1] == "fix":
                out.setdefault(sym, {})[k] = tuple(float(x) for x in b)
        time.sleep(0)                                    # the serving threads' turn
    return out


def decide_daily(sym: str, cand: Dict[int, tuple], vendor_daily: Callable, take: Callable, st: dict) -> List[list]:
    """[[YYYYMMDD, o, h, l, c, at]] of the candidate bars whose PACKED row is the 2-decimal copy of the vendor's fresh
    bar. One vendor read (raises on a failed page, or when this process cannot read the corrections ledger yet: the
    ticker is owed). A ledgered date is left."""
    from api.services import daily_precision_heal as dph
    led = dph._ledgered(sym)
    if led is None:
        raise LookupError("corrections ledger not loaded")
    take()
    at = time.time()
    vend = vendor_daily(sym, dph.FLOOR, dph._last_day())
    out = []
    for k, packed in sorted(cand.items()):
        if dph._iso(k) in led:
            _count(st, D2, "D", "ledgered")
            continue
        v = vend.get(k)
        if v is None:
            _count(st, D2, "D", "vendor_lacks")
            continue
        if _subpenny(v) or _subpenny(packed):
            _count(st, D2, "D", "subpenny")
            continue
        if d2_fix(packed, v[:4])[1] != "fix":
            _count(st, D2, "D", "vendor_moved")
            continue
        out.append([int(k), *(round(float(x), 4) for x in v[:4]), float(at)])
        _count(st, D2, "D", "published")
    return out


def _d_packs(main: Optional[dict]) -> List[dict]:
    return [e for e in ((main or {}).get("tfs", {}).get("D"), (main or {}).get("ext", {}).get("D")) if isinstance(e, dict)]


# ── bars-api: one run ────────────────────────────────────────────────────────────────────────────────────────────────

def run(*, get, put, clock: Optional[Callable[[], datetime]] = None, read: Optional[Callable] = None,
        vendor_daily: Optional[Callable] = None, window: Optional[Callable[[], bool]] = None) -> Optional[dict]:
    """bars-api's run (dry or 1): the records' tickers not settled, then the D cursor; one object published. Stats, or
    None (off). Never raises."""
    try:
        m = mode()
        if m == "0":
            return None
        from api.services import bars_regrain, bars_sqlite, split_auto
        clock = clock or (lambda: datetime.now(_ET))
        if read is None:
            from api.services import bars_night_fill
            read = bars_night_fill.read_proven
        if vendor_daily is None:
            from api.services import daily_basis_rewrite
            vendor_daily = daily_basis_rewrite.vendor_bars
        cap = caps()
        t0 = time.monotonic()
        run_id = f"{m}-{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')}"
        pending = bars_regrain._split_pending()
        if pending is None:
            log.warning("[pack-reconcile] repairs: the split check's record is unreadable: nothing started")
            return {"mode": m, "refused": "split record unreadable"}
        st_file = _load_state()
        _absorb_report(st_file, m, get)
        c = bars_sqlite._conn()
        recs = records(c)
        done = st_file["done"][m]
        flight = st_file["flight"][m]
        todo = sorted(s for s, e in recs.items() if done.get(s) != e["fp"] and s not in flight)
        calls = [0]

        def take() -> None:
            if calls[0] >= cap["calls"]:
                raise _Spent()
            pr._arb_take()
            calls[0] += 1

        def stop() -> Optional[str]:
            if time.monotonic() - t0 > cap["deadline_s"]:
                return "deadline"
            if window is not None and not window():
                return "window"
            if pr.settle_running():
                return "settle"
            return None
        counts: dict = {}
        tickers: Dict[str, dict] = {}
        sent: Dict[str, str] = {}
        rows_n, ended, failed, n_syms = 0, "done", [], 0
        for sym in todo:
            why = stop()
            if why:
                ended = why
                break
            if n_syms >= cap["tickers"] or rows_n >= cap["rows"]:
                ended = "tickers" if n_syms >= cap["tickers"] else "rows"
                break
            if split_auto._norm(sym) in pending:
                counts["split_pending"] = counts.get("split_pending", 0) + 1
                continue
            n_syms += 1
            try:
                got = decide_intraday(sym, recs[sym], read, take, counts)
            except _Spent:
                ended = "calls"
                break
            except Exception as e:  # noqa: BLE001 - not proven: nothing of the ticker goes; it is read again next run
                failed.append(sym)
                log.info("[pack-reconcile] repairs %s: %s", sym, type(e).__name__)
                continue
            if got:
                tickers.setdefault(sym, {}).update(got)
                rows_n += sum(len(r) for k in got.values() for r in k.values())
            sent[sym] = recs[sym]["fp"]
        d_state = st_file.setdefault("d", {}).get(m) or {}
        until = _d_until()
        if d_state.get("until") != until:
            d_state = {"until": until, "cursor": "", "done": False, "again": list(d_state.get("again") or ())}
        main, _eth = pr._manifests(get)
        dpacks = _d_packs(main)
        d_moved = None
        if ended == "done" and dpacks and (not d_state.get("done") or d_state.get("again")):
            d_moved, ended = _run_daily(dpacks, d_state, get, vendor_daily, take, stop, cap, counts, tickers, pending,
                                        rows_n)
        st_file["d"][m] = d_state
        obj = None
        ok = True
        if tickers:
            body = {"v": VERSION, "kind": KIND, "mode": m, "run": run_id, "at": time.time(), "tickers": tickers}
            digest = hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
            obj = dict(body, digest=digest)
            key = OBJ_KEY.format(run=run_id)
            ok = bool(put(key, gzip.compress(json.dumps(obj, sort_keys=True, separators=(",", ":")).encode(), 6, mtime=0),
                          "application/gzip"))
            if ok:
                # the index is this state's own list (the leader is its one writer), never the bucket's copy read back:
                # a failed read there answers like an empty one, and would drop every object not applied yet
                objs = [o for o in (st_file.get("objects") or []) if isinstance(o, dict)]
                objs = (objs + [{"run": run_id, "key": key, "digest": digest, "mode": m, "at": body["at"]}])[-INDEX_KEEP:]
                ok = bool(put(INDEX_KEY, json.dumps({"objects": objs}, sort_keys=True).encode(), "application/json"))
                if ok:
                    st_file["objects"] = objs
        if ok:
            now = time.time()
            for sym, fp in sent.items():
                if sym in tickers:
                    flight[sym] = {"fp": fp, "run": run_id, "at": now}
                else:
                    done[sym] = fp                       # nothing to send: the vendor no longer says otherwise
            for sym, e in tickers.items():
                if D2 in e:
                    st_file["dflight"][m][sym] = {"run": run_id, "at": now}
            if d_moved is not None:
                d_state.update(d_moved)
        st_file["last"] = {"at": time.time(), "run": run_id, "ended": ended, "published": bool(tickers),
                           "stamp": _records_stamp(c),
                           "d_done": (bool(d_state.get("done")) and not d_state.get("again")) or not dpacks,
                           "build": (main or {}).get("build")}
        st_file["ends"] = [t for t in st_file.get("ends") or () if time.time() - float(t) < NIGHT_S] + [time.time()]
        _save_state(st_file)
        seconds = round(time.monotonic() - t0, 1)
        rows_out = sum(len(r) for e in tickers.values() for k in e.values() for r in k.values())
        left = backlog(recs, st_file, m, cap=cap, published=rows_out,
                       pace=n_syms if ended in ("calls", "rows", "deadline") and n_syms else None,
                       d_total=sum(int(e.get("symbols") or 0) for e in dpacks), now=clock(), seconds=seconds,
                       waiting=frozenset(s for s in todo if split_auto._norm(s) in pending))
        res = {"mode": m, "run": run_id if tickers else None, "ended": ended, "tickers_read": n_syms,
               "tickers_published": len(tickers), "rows": rows_out,
               "calls": calls[0], "failed": len(failed), "uploaded": ok,
               "d": {k: d_state.get(k) for k in ("cursor", "done")}, "counts": counts, "seconds": seconds}
        pr._write_json(PUBLISH_FILE, dict(res, backlog=left, failed_tickers=failed[:200]))
        log.warning("[pack-reconcile] repairs published %s", json.dumps(res, sort_keys=True))
        log.warning("[pack-reconcile] repairs backlog %s %s", m, json.dumps(left, sort_keys=True))
        res["backlog"] = left
        return res
    except Exception as e:  # noqa: BLE001 - nothing changes; the next run tries again
        log.warning("[pack-reconcile] repairs run failed: %s", type(e).__name__)
        return None


def _run_daily(dpacks, d_state, get, vendor_daily, take, stop, cap, counts, tickers, pending, rows_n):
    """The D share of this run: the tickers owed again (`again`: left pending by the worker, or a vendor read that
    failed), then the cursor's. (what the state moves to once published, how the run ended)."""
    from api.services import split_auto
    datas = [pr._pack_bytes(get, e) for e in dpacks]
    if None in datas:
        return None, "pack_unread"                       # never a cursor over one pack alone: it would pass the other's
    from api.services import ffseed_format as fmt
    syms = sorted({s for d in datas for s in fmt.iter_symbols(fmt.read_trailer(d))})
    cur = str(d_state.get("cursor") or "")
    owed = set(d_state.get("again") or ()) & set(syms)    # (one no pack holds any more is owed nothing)
    fresh = [s for s in syms if s > cur and s not in owed]
    todo = (sorted(owed) + fresh)[:cap["d_tickers"]]
    cand: Dict[str, Dict[int, tuple]] = {}
    for d in datas:                                      # ext symbols are another universe: one pack per symbol
        for s, ks in d_candidates(d, todo).items():
            cand.setdefault(s, {}).update(ks)
    _count(counts, D2, "D", "candidates", sum(len(v) for v in cand.values()))
    last, ended, again, fails = cur, "done", set(owed), dict(d_state.get("fails") or {})
    seen, cand_n, bars_n, in_a_row = 0, 0, 0, 0
    for sym in todo:
        why = stop()
        if why:
            ended = why
            break
        if rows_n >= cap["rows"]:
            ended = "rows"
            break
        rows, failed = [], False
        if sym in cand and split_auto._norm(sym) in pending:
            _count(counts, D2, "D", "split_pending", len(cand[sym]))    # its split's repair re-reads its dailies whole
        elif sym in cand:
            try:
                rows = decide_daily(sym, cand[sym], vendor_daily, take, counts)
                in_a_row = 0
                fails.pop(sym, None)
            except _Spent:
                ended = "calls"
                break
            except Exception as e:  # noqa: BLE001 - read again next run, GIVE_UP runs at most; the cursor goes on
                log.info("[pack-reconcile] repairs D %s: %s", sym, type(e).__name__)
                in_a_row += 1
                if in_a_row >= FAILS_IN_A_ROW:
                    ended = "failed"                         # the vendor is not answering: this run ends here
                    break
                fails[sym] = int(fails.get(sym) or 0) + 1
                failed = fails[sym] < GIVE_UP
                if not failed:
                    fails.pop(sym)
                    _count(counts, D2, "D", "gave_up")
        if rows:
            tickers.setdefault(sym, {})[D2] = {"D": rows}
            rows_n += len(rows)
        if sym not in owed:
            last = sym
            seen += 1
            cand_n += sym in cand
            bars_n += len(cand.get(sym) or ())
        (again.add if failed else again.discard)(sym)
    return {"cursor": last, "done": ended == "done" and not any(s > last for s in fresh), "again": sorted(again),
            "fails": fails, "seen": int(d_state.get("seen") or 0) + seen,
            "cand_tickers": int(d_state.get("cand_tickers") or 0) + cand_n,
            "cand_bars": int(d_state.get("cand_bars") or 0) + bars_n}, ended


# ── bars-api: the loop ───────────────────────────────────────────────────────────────────────────────────────────────

def due(now: datetime, get) -> bool:
    """bars-api may start a run now: on, quiet hours, no settle due or running, the night's pair of builds compared
    (pack_reconcile first), GAP_S since the last run, and (after a run that had nothing left) the records or the D
    pass changed since."""
    if mode() == "0" or pr._running.is_set() or _running.is_set():
        return False
    if not pr._quiet(now) or pr._settle_busy(now):
        return False
    if pr.mode() != "0" and not pr.pair_done(get):
        return False
    st = _load_state()
    last = st.get("last") or {}
    if time.time() - float(last.get("at") or 0) < GAP_S:
        return False
    if last and last.get("ended") == "done" and not last.get("published") and last.get("d_done") \
            and not any((st.get(k) or {}).get(mode()) for k in ("flight", "dflight")):
        from api.services import bars_sqlite
        if last.get("stamp") == _records_stamp(bars_sqlite._conn()):
            return False                                 # nothing new since a run that found nothing left
    return True


def step(now: Optional[datetime] = None, *, get=None, put=None, background: bool = True,
         clock: Optional[Callable[[], datetime]] = None) -> bool:
    """From pack_reconcile's loop, after its `step`: a run when `due`, in its own thread, holding pack_reconcile's
    `_running` (the two never run together). True when one started. Never raises."""
    try:
        if mode() == "0":
            return False
        from api.services import bars_api_roles, data_sync
        if bars_api_roles.is_follower() or (get is None and not data_sync.credentials_ok()):
            return False
        get = get or data_sync.get_bytes
        put = put or data_sync.put_bytes
        now = now or datetime.now(_ET)
        if not due(now, get):
            return False
        clock = clock or (lambda: datetime.now(_ET))
        pr._running.set()
        _running.set()

        def go():
            try:
                run(get=get, put=put, clock=clock, window=lambda: pr._quiet(clock()))
            finally:
                _running.clear()
                pr._running.clear()
        if background:
            from api.services import bars_cpu_pin as _cpu_pin
            threading.Thread(target=_cpu_pin.bg(go), daemon=True, name="pack-reconcile-repairs").start()
        else:
            go()
        return True
    except Exception as e:  # noqa: BLE001
        _running.clear()
        pr._running.clear()
        log.warning("[pack-reconcile] repairs step failed: %s", type(e).__name__)
        return False


# ── the worker ───────────────────────────────────────────────────────────────────────────────────────────────────────

def load(key: str, *, get) -> Optional[dict]:
    try:
        raw = get(key)
        obj = json.loads(gzip.decompress(raw)) if raw else None
        if isinstance(obj, dict) and obj.get("kind") == KIND and obj.get("v") == VERSION \
                and isinstance(obj.get("tickers"), dict):
            return obj
    except Exception as e:  # noqa: BLE001
        log.warning("[pack-reconcile] repairs object %s unreadable: %s", key, type(e).__name__)
    return None


def _ours(sym: str, tf: str, keys: List[int], led: Optional[dict] = None) -> Dict[int, Optional[float]]:
    """{key: the newest instant THIS store can have read or written it}: the newest of the series' LAST WRITE (`rev`:
    no row of it was written later), our ledger read of the session (intraday) and our seal's check instant where the
    seal covers the key (both can be newer than any write: a read that found the row right). None: no write of the
    series was ever recorded, and no read. `led`: `settle_share.read_ledger()`. READ ONLY."""
    from api.services import bars_sqlite, settle_share
    led = settle_share.read_ledger() if led is None else led
    meta = bars_sqlite.series_meta(sym, tf) or {}
    seal = meta.get("sealed_checked_at")
    covered = set(bars_sqlite.sealed_drops(sym, tf, keys, -1.0)) if seal is not None and tf != "D" else set()
    rev = float(meta.get("rev") or 0) / 1000.0 or None
    reads: Dict[int, Optional[float]] = {}
    out = {}
    for t in keys:
        known = [rev]
        if tf != "D":
            day = settle_share._et_ymd(int(t))
            if day not in reads:
                reads[day] = settle_share.last_read(sym, tf, day, led)
            known.append(reads[day])
            known.append(seal if t in covered else None)
        else:
            known.append(seal)
        known = [x for x in known if x is not None]
        out[t] = max(known) if known else None
    return out


def _held(c, sym: str, tf: str, lo: int, hi: int) -> set:
    """Keys left alone: an un-reverted split / basis repair's, and (intraday) the spike repair's."""
    from api.services import bars_regrain, spike_repair
    out = set(bars_regrain._held_keys(c, sym, tf))
    if tf != "D":
        step = int(tf) * 60
        rep = sorted(k for src in ("1", "5", "15") if int(src) <= int(tf)
                     for k in spike_repair.repaired_keys(sym, src, lo, hi + step))
        if rep:                                         # a bar holding a repaired key (`settle_share._spike_repaired`)
            import bisect
            ks = [int(r[0]) for r in c.execute("SELECT ts FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<=?",
                                                (sym, tf, int(lo), int(hi))).fetchall()]
            out |= {t for t in ks if bisect.bisect_left(rep, t) < len(rep) and rep[bisect.bisect_left(rep, t)] < t + step}
    return out


def plan_series(sym: str, tf: str, kind: str, rows: List[list], *, conn=None,
                reads: Optional[dict] = None) -> Tuple[List[tuple], dict]:
    """([(ts, old (o, h, l, c, v), new (o, h, l, c, v), at)], counts) of one published series over THIS store. READ ONLY."""
    from api.services import bars_sqlite
    c = conn or bars_sqlite._conn()
    counts: Dict[str, int] = {}

    def n(what):
        counts[what] = counts.get(what, 0) + 1
    if not rows:
        return [], counts
    ts = [int(r[0]) for r in rows]
    have = pr._stored(c, sym, tf, min(ts), max(ts))
    held = _held(c, sym, tf, min(ts), max(ts))
    ours = _ours(sym, tf, [t for t in ts if t in have], reads)
    led = None
    if kind == D2:
        from api.services import daily_precision_heal as dph
        led = dph._ledgered(sym)
    out = []
    for r in rows:
        t = int(r[0])
        at = float(r[-1])
        h0 = have.get(t)
        if h0 is None:
            n("not_held")                                # never a bar this store does not hold
            continue
        if t in held:
            n("held")
            continue
        if kind == D2 and led is None:
            n("ledger_unread")                           # this process cannot tell yet: sent again
            continue
        if kind == D2 and dph._iso(t) in led:
            n("ledgered")
            continue
        old = tuple(float(x) for x in h0[1:5]) + (h0[5],)
        if _subpenny(old) or _subpenny(r[1:5]):
            n("subpenny")                                # (bars_regrain's rule) never a sub-cent row
            continue
        if kind == VC:
            new, why = vc_fix(old, r[1:6])
        else:
            new, why = (ht_fix if kind == HT else d2_fix)(old, r[1:5])
            if new is not None:
                new = tuple(new) + (h0[5],)
        if new is None:
            n(why)
            continue
        mine = ours.get(t)
        if mine is not None and mine >= at - SKEW_S:
            n("newer_read")                              # our own read or write is as new as the vendor's answer
            continue
        out.append((t, (*h0[1:5], h0[5]), new, at))
        n("would_write")
    return out, counts


def write_series(sym: str, tf: str, run_id: str, kind: str, plan: List[tuple]) -> Tuple[int, int]:
    """`plan` ([(ts, old, new, at)]) written: compare-and-set on the whole row, BATCH rows a transaction, each row's pre /
    post image in `repair_bridge_undo` BEFORE its UPDATE (same transaction), history_rev moved ONCE for the series.
    (written, raced)."""
    from api.services import bars_sqlite as bs
    sym, tf = sym.upper(), str(tf)
    parts = [plan[i:i + BATCH] for i in range(0, len(plan), BATCH)]
    acc: dict = {}
    written = raced = 0
    try:
        for part in parts:
            with bs._WRITE_LOCK:
                c = bs._conn()
                if c.in_transaction:
                    c.commit()
                    bs._committed(c)
                c.execute("BEGIN IMMEDIATE")
                try:
                    c.execute(_UNDO_DDL)
                    done = [p for p in part if c.execute(
                        "SELECT 1 FROM ohlcv WHERE ticker=? AND tf=? AND ts=? AND o IS ? AND h IS ? AND l IS ? AND c IS ? "
                        "AND v IS ?", (sym, tf, int(p[0]), *p[1])).fetchone()]
                    if done:
                        c.executemany(f"INSERT OR REPLACE INTO {UNDO_TABLE} VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)",
                                      [(run_id, sym, tf, int(t), *old, *new, kind, float(at)) for t, old, new, at in done])
                        c.executemany("UPDATE ohlcv SET o=?, h=?, l=?, c=?, v=? WHERE ticker=? AND tf=? AND ts=?",
                                      [(*new, sym, tf, int(t)) for t, _old, new, _at in done])
                        lo = min(int(p[0]) for p in done)
                        if len(parts) == 1:
                            bs.bump_series_revs(c, [(sym, tf)], history=True, changed_from=lo)
                        else:
                            bs.bump_series_revs(c, [(sym, tf)])
                            acc["hist"] = bs._min_merge(acc.get("hist") or {}, {(sym, tf): lo})
                    c.commit()
                    bs._committed(c)
                except BaseException:
                    c.rollback()
                    bs._rolled_back(c)
                    raise
            written += len(done)
            raced += len(part) - len(done)
            if done:
                bs._track(((sym, tf),))
    finally:
        if acc.get("hist"):
            bs.bump_history_once(acc)
    return written, raced


def _invalidate(sym: str, tfs) -> None:
    try:
        from api.services import intraday_split_heal as ish
        ish._invalidate_served_caches(sym, list(tfs))
    except Exception:  # noqa: BLE001
        pass


@_rth.bulk_writes("pack-reconcile-repairs")
def apply(obj: dict, *, write: bool, max_rows: Optional[int] = None) -> dict:
    """One object over THIS (the worker's) store: listed (dry) or written (`write`). {kind: {tf: counts}}, the tickers
    settled and those `pending` (a key left `newer_read` / `ledger_unread`, raced, or past the rows budget: bars-api
    reads and sends them again), and a sample of the changes."""
    max_rows = caps()["apply_rows"] if max_rows is None else max_rows
    run_id = str(obj.get("run"))
    st: dict = {"run": run_id, "write": bool(write), "counts": {}, "planned": 0, "written": 0, "raced": 0, "cut": False}
    from api.services import settle_share
    reads = settle_share.read_ledger()
    settled, left, top = [], [], []
    left_rows = max_rows
    for sym, e in sorted((obj.get("tickers") or {}).items()):
        sym = str(sym).upper()
        if left_rows <= 0:
            st["cut"] = True
            left.append(sym)
            continue
        pend = False
        touched = set()
        plans = []                                       # all judged before any is written: a write moves its series' `rev`
        for kind in KINDS:
            for tf, rows in sorted(((e or {}).get(kind) or {}).items()):
                plan, counts = plan_series(sym, tf, kind, rows, reads=reads)
                for k, v in counts.items():
                    _count(st["counts"], kind, tf, k, v)
                pend = pend or bool(counts.get("newer_read") or counts.get("ledger_unread"))
                if len(plan) > left_rows:
                    plan, pend, st["cut"] = plan[:left_rows], True, True   # the rest waits: sent again
                if plan:
                    plans.append((kind, tf, plan))
                    left_rows -= len(plan)
                    st["planned"] += len(plan)
        for kind, tf, plan in plans:
            top += [{"sym": sym, "tf": tf, "kind": kind, "t": t, "old": list(o), "new": list(nw)}
                    for t, o, nw, _a in plan[:5]]
            if write:
                w, r = write_series(sym, tf, run_id, kind, plan)
                st["written"] += w
                st["raced"] += r
                pend = pend or bool(r)                   # written over between the judging and the write: judged again
                touched.add(tf)
        if touched:
            _invalidate(sym, touched)
        (left if pend else settled).append(sym)
    st["settled"], st["pending"] = settled, left
    st["top"] = top[:TOP]
    return st


def _publish_report(m: str, run_id: str, st: dict, put) -> Tuple[bool, dict]:
    """(uploaded, {kind: {tf: counts}} summed over every object of this mode the report still holds)."""
    rep = pr._read_json(REPORT_FILE.format(mode=m))
    objs = rep.get("objects") or {}
    objs[run_id] = {"settled": st["settled"], "pending": st["pending"], "counts": st["counts"], "at": time.time()}
    objs = dict(sorted(objs.items(), key=lambda kv: kv[1].get("at") or 0)[-REPORT_KEEP:])
    pr._write_json(REPORT_FILE.format(mode=m), {"objects": objs})
    total: dict = {}
    for o in objs.values():
        for kind, by in (o.get("counts") or {}).items():
            for tf, ks in by.items():
                for k, v in ks.items():
                    _count(total, kind, tf, k, v)
    try:
        body = gzip.compress(json.dumps({"objects": {r: {k: o.get(k) for k in ("settled", "pending", "at")}
                                                     for r, o in objs.items()}}, separators=(",", ":")).encode(), 6, mtime=0)
        return bool(put(REPORT_KEY.format(mode=m), body, "application/gzip")), total
    except Exception:  # noqa: BLE001
        return False, total


def _rows_in(obj: dict) -> int:
    return sum(len(r) for e in obj["tickers"].values() for by in (e or {}).values() for r in by.values())


def run_due(now: Optional[datetime] = None, *, get=None, put=None) -> Optional[dict]:
    """The worker, FIRST in `ffseed.share_steps`: in `spike_share.due`'s window and never inside a trading day's
    09:25-16:05 ET, the published objects not applied for this mode, oldest first, each applied (`1`, only an object
    built on `1`) or listed (`dry`): one, then more while the call's rows budget holds the next one whole and APPLY_S
    has not passed. Off: nothing is read. The last object's stats. Never raises."""
    try:
        m = mode()
        if m == "0":
            return None
        from api.services import spike_share

        def may() -> bool:
            t = now or datetime.now(_ET)
            return spike_share.due(t) is not None and not pr._in_session(t)
        if not may():
            return None
        if get is None or put is None:
            from api.services import data_sync
            get = get or data_sync.get_bytes
            put = put or data_sync.put_bytes
        raw = get(INDEX_KEY)
        idx = json.loads(raw) if raw else None
        objs = [o for o in ((idx or {}).get("objects") or []) if isinstance(o, dict) and o.get("key")]
        applied = pr._read_json(APPLIED_FILE)
        mine = set(applied.get(m) or [])
        owed = [e for e in objs if str(e.get("run")) not in mine and (m != "1" or e.get("mode") == "1")]
        left, t0, st = caps()["apply_rows"], time.monotonic(), None
        for i, e in enumerate(owed):
            if st is not None and (time.monotonic() - t0 > APPLY_S or not may()):
                break
            obj = load(str(e["key"]), get=get)
            if obj is None or obj.get("digest") != e.get("digest"):
                continue
            if st is not None and _rows_in(obj) > left:
                break
            st = apply(obj, write=(m == "1"), max_rows=left)
            left -= st["planned"]
            mine.add(str(e["run"]))
            applied[m] = sorted(mine & {str(o.get("run")) for o in objs})   # a run the index dropped never comes back
            pr._write_json(APPLIED_FILE, applied)
            st["reported"], st["total"] = _publish_report(m, str(e["run"]), st, put)
            st["objects_left"] = len(owed) - i - 1
            pr._write_json(WORKER_FILE.format(mode=m), st)
            log.warning("[pack-reconcile] repairs worker %s %s", m,
                        json.dumps({k: v for k, v in st.items() if k not in ("settled", "pending", "top")} |
                                   {"settled": len(st["settled"]), "pending": len(st["pending"])}, sort_keys=True))
            for ch in st["top"][:pr.LOG_BARS]:
                log.warning("[pack-reconcile] repairs worker %s %s %s tf=%s t=%s %s -> %s", m, ch["kind"], ch["sym"],
                            ch["tf"], ch["t"], ch["old"], ch["new"])
        return st or {"mode": m, "applied": True}
    except Exception:  # noqa: BLE001 - the next tick tries again
        log.exception("[pack-reconcile] repairs apply failed")
        return None


# ── the worker: undo ─────────────────────────────────────────────────────────────────────────────────────────────────

class UnknownRun(LookupError):
    """No row of the run is in the undo log: a wrong id (a dry's, a typo), never "nothing to put back"."""


def runs() -> List[str]:
    from api.services import bars_sqlite as bs
    return [str(r[0]) for r in _q(bs._conn(), f"SELECT DISTINCT night FROM {UNDO_TABLE} ORDER BY night DESC")]


def undo(run_id: str, *, now: Optional[datetime] = None) -> dict:
    """Put back every row run `run_id` wrote on this store, each only while it is still exactly as written (a row
    written since is `kept`, left in the log). Raises UnknownRun when the log holds no row of it; refused inside a
    trading day's 09:25-16:05 ET."""
    from api.services import bars_sqlite as bs
    if pr._in_session(now):
        return {"refused": "inside a trading day's 09:25-16:05 ET: run it after the close"}
    known = runs()
    if str(run_id) not in known:
        raise UnknownRun(f"no run {run_id} in {UNDO_TABLE} (the runs it holds: {known[:10] or 'none'})")
    logged = _q(bs._conn(), f"SELECT ticker, tf, ts, o, h, l, c, v, o2, h2, l2, c2, v2 FROM {UNDO_TABLE} WHERE night=? "
                            "AND undone IS NULL ORDER BY ticker, tf, ts", (str(run_id),))
    by: Dict[tuple, list] = {}
    for r in logged:
        by.setdefault((r[0], r[1]), []).append(r)
    out = {"restored": 0, "kept": 0}
    for (sym, tf), rs in sorted(by.items()):
        with bs._WRITE_LOCK:
            c = bs._conn()
            if c.in_transaction:
                c.commit()
                bs._committed(c)
            c.execute("BEGIN IMMEDIATE")
            try:
                back = [r for r in rs if c.execute(
                    "UPDATE ohlcv SET o=?, h=?, l=?, c=?, v=? WHERE ticker=? AND tf=? AND ts=? AND o IS ? AND h IS ? "
                    "AND l IS ? AND c IS ? AND v IS ?", (*r[3:8], sym, tf, r[2], *r[8:13])).rowcount]
                if back:
                    c.executemany(f"UPDATE {UNDO_TABLE} SET undone=? WHERE night=? AND ticker=? AND tf=? AND ts=?",
                                  [(time.time(), str(run_id), sym, tf, r[2]) for r in back])
                    bs.bump_series_revs(c, [(sym, tf)], history=True, changed_from=min(r[2] for r in back))
                c.commit()
                bs._committed(c)
            except BaseException:
                c.rollback()
                bs._rolled_back(c)
                raise
        out["restored"] += len(back)
        out["kept"] += len(rs) - len(back)
        if back:
            _invalidate(sym, [tf])
    log.warning("[pack-reconcile] repairs undo %s: %s", run_id, json.dumps(out, sort_keys=True))
    return out


def main(argv: Optional[List[str]] = None) -> int:  # pragma: no cover - the operator's door
    import argparse
    p = argparse.ArgumentParser(prog="python -m api.services.pack_reconcile_repairs")
    sub = p.add_subparsers(dest="cmd", required=True)
    cs = sub.add_parser("census")
    cs.add_argument("--daily", action="store_true")
    sub.add_parser("runs")
    u = sub.add_parser("undo")
    u.add_argument("run")
    a = p.parse_args(argv)
    if a.cmd == "census":
        print(json.dumps(census(daily=a.daily), sort_keys=True, default=str))
    elif a.cmd == "runs":
        print(json.dumps(runs()))
    else:
        try:
            print(json.dumps({r: undo(r) for r in runs()} if a.run == "ALL" else undo(a.run)))
        except UnknownRun as e:
            print(f"REFUSED: {e}", file=sys.stderr)
            return 2
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
