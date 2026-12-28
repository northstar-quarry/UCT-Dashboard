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
    PACK_RECONCILE_REPAIRS_DEADLINE_S (1800 s); between tickers it stops for the window, the settle and the deadline.
    Those are PER RUN, and a run may start GAP_S (5 min) after the last: PACK_RECONCILE_REPAIRS_NIGHT_ROWS (not set: none)
    is the cap over all of a night's runs (the rows sent in the last CAP_WINDOW_S; a ticker that does not fit whole waits
    for another night). _TICKERS=0 pauses the recorded kinds, _D_TICKERS=0 the dailies. A ticker whose split is pending is
    left (`split_pending`); an unreadable split record starts nothing. A ticker whose vendor read fails is asked again
    next run, GIVE_UP times, then every NIGHT_S (`failing`); FAILS_IN_A_ROW failures end the run. Each mode has its own
    progress: a finished dry pass says nothing of `1`. It waits while WAITING_MAX of its objects have no report.
      - half_tick (1m / 5m / 15m / 30m / 60m): every `half_tick_undo` row not undone whose stored row is STILL its post-
        image. The vendor is read (`bars_night_fill.read_proven`: proven complete, else nothing of the ticker); a key
        goes only when the vendor's o / h / l / c still ARE the post-image at 4 decimals (`vendor_moved` otherwise,
        `vendor_lacks` with no bar). The 15m / 30m / 60m are made from the vendor's 5m as the repair made them, and go
        only where the vendor's NATIVE 15m agrees (`native_differs` otherwise: `decide_intraday`), unless
        BARS_DERIVE_FROM_BASE is on (then the worker's own are made of its 5m too).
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
        (`ledgered`). A ticker whose read failed, whose corrections ledger this process has not loaded, or that the
        worker left pending, is owed (`again`) and read before the cursor goes on.
    Each published row carries its vendor read's instant. ONE object a run (`pack-reconcile/repairs/<run>.json.gz`),
    named in `pack-reconcile/repairs/index.json` (the last INDEX_KEEP objects, kept in this service's own state file).
    `dry` reads and publishes the same (an object marked dry); bars-api writes NOTHING to its store either way.
  * THE WORKER (`run_due`, FIRST in `ffseed.share_steps`: in `spike_share.due`'s window, never while a build runs, never
    inside a trading day's 09:25-16:05 ET, and ⛔ ONLY ONCE NO BUILD OF THE PUBLISHED SESSION CAN COME ANY MORE (`not_now`:
    after its pre-open republish, or from the next session's 04:00 ET). A write moves its series' revision, which voids
    the builder's proof that the series is whole: written before the pre-open pass, ~700 thin tickers would have been
    left out of the packs it publishes) applies the objects it has not applied, oldest first: one a call, then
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
      A vendor answer older than MAX_AGE_S is `too_old`, a daily from UNTIL on `recent`.
    THE WRITE: in ONE transaction, the checks again (`write_series`: no write of the series since it was judged, no newer
    seal, each row still exactly what was judged), each row's pre- and post-image logged in `repair_bridge_undo` (bars.db)
    BEFORE its UPDATE; then, with BARS_DERIVE_FROM_BASE on, the 15m / 30m / 60m over the written rows are the stored
    base's again (`_derived`, logged too; the object's own 15m / 30m / 60m rows are the rule's then: `by_rule`); history_rev moved once per
    changed series (`changed_from` = its oldest changed key: every device holding it re-reads it); the served caches
    dropped. At most PACK_RECONCILE_REPAIRS_APPLY_ROWS (250,000) rows a call; nothing of an object where the undo log
    (PACK_RECONCILE_REPAIRS_UNDO_MAX) or the volume has no room for it (`undo_room`). The worker reports each object back
    (`pack-reconcile/repairs/worker-<mode>.json.gz`: the tickers it settled, and those `pending`: a key left
    `newer_read`, raced, past the rows budget, or a D ledger not loaded yet), and bars-api sends a ticker again only when
    the worker did not settle it, its records changed (a key repaired again counts), or no report came within IN_FLIGHT_S.
DRY FIRST: `python -m api.services.pack_reconcile_repairs census` on bars-api (READ ONLY, no vendor read) prints the
backlog per kind and timeframe (`census --daily` the D bars too, in the quiet window only). Then
PACK_RECONCILE_REPAIRS=dry on the worker and bars-api. What to read:
  * bars-api `[pack-reconcile] repairs published {...}`, one a run: per kind and timeframe, `published` against
    `vendor_moved` / `vendor_lacks` / `native_differs` / `subpenny` / `ledgered`; `failed`, `ended`.
  * bars-api `[pack-reconcile] repairs backlog dry {...}` (also `backlog` in DATA_DIR/pack_reconcile_repairs_publish
    .json): `keys_published` this run (dailies too), the recorded `keys` {total, decided (their ticker is settled: NOT
    rows written), in_flight, split_pending, failing, left}, `daily` (symbols left, bars found, bars left at the share
    found so far), `runs_left`, `nights_left` (every rows cap counted, tonight too; a floor: tickers sent again are not
    in it; null: the vendor answered nothing) and `not_ready`: what this side still lacks before `1`, [] when nothing.
  * the worker `[pack-reconcile] repairs total dry {...}` (also `total` in DATA_DIR/pack_reconcile_repairs_worker_dry
    .json): `rows_1_would_write`, each ticker once, per kind and timeframe; `left_as_is` and why; `not_ready`, [] when
    nothing. The line `repairs worker dry` before it is the last object alone. `repairs worker dry: waits, ...` says why
    nothing is applied yet.
UNDO (worker): `python -m api.services.pack_reconcile_repairs undo <run>` (or `undo ALL`: every run, the newest first)
puts back every logged row still exactly as written (a row written since is `kept`); a run the log does not hold is
REFUSED (exit 2, the runs it holds listed), a failed read of the log FAILS (exit 1); refused inside a trading day's
09:25-16:05 ET, and while `not_now` says a pack would lose the tickers (`--anytime`: now all the same). `runs` lists them. Set
PACK_RECONCILE_REPAIRS=0 on both services first. bars-api still holds those tickers as settled: to send them again later,
delete its DATA_DIR/pack_reconcile_repairs.json.
"""
from __future__ import annotations

import gzip
import hashlib
import json
import logging
import os
import shutil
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
#: (the undo log's kind) a longer bar re-derived over a written one, with BARS_DERIVE_FROM_BASE on
DERIVED = "derived"
DERIVED_TFS = ("15", "30", "60")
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
#: a ticker whose vendor read failed this many runs waits NIGHT_S before it is asked again; this many failures in a row
#: end the run (the vendor is not answering)
GIVE_UP = 3
FAILS_IN_A_ROW = 5
#: the two services' clocks agree to within this: a write or read of ours less than this BEFORE the vendor's answer may
#: really be after it, and is taken so (`newer_read`)
SKEW_S = 60.0
#: the worker starts another object in the same call only within this long of the call's start
APPLY_S = 600.0
#: the runs of the last this many seconds are this night's (`backlog`); a ticker that failed GIVE_UP runs waits this long
NIGHT_S = 12 * 3600.0
#: PACK_RECONCILE_REPAIRS_NIGHT_ROWS counts what was sent in the last this many seconds: one night, never two
CAP_WINDOW_S = 20 * 3600.0
#: bars-api waits while this many of its objects have no report yet (the index holds INDEX_KEEP: one pushed out of it
#: before the worker applied it would wait IN_FLIGHT_S and be sent again)
WAITING_MAX = 20
#: a row read from the vendor longer ago than this is not written: its ticker is read and sent again
MAX_AGE_S = 48 * 3600.0
#: the undo log: the rows it may hold (PACK_RECONCILE_REPAIRS_UNDO_MAX), what a row takes on disk with its index and the
#: write-ahead log beside it, and what the volume must still have free after a call's writes (the nightly build's room)
UNDO_MAX_DEFAULT = 3_000_000
UNDO_ROW_BYTES = 900
FREE_MIN_BYTES = 10 * 1024 ** 3
#: the pre-open pass's state file (`ffseed_preopen._STATE_FILE`, pinned equal by a test; that module's thread pools stay
#: out of bars-api's import graph)
PREOPEN_FILE = "ffseed_preopen.json"
#: the dry run's own limits (`not_ready`): the share of keys the vendor no longer answers as repaired, and of the
#: worker's rows that are neither the vendor's nor the known defect
MOVED_MAX, ODD_MAX = 0.01, 0.02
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


def _num(raw: Optional[str], default: Optional[int]) -> Optional[int]:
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
            "apply_rows": _num(os.environ.get("PACK_RECONCILE_REPAIRS_APPLY_ROWS"), APPLY_ROWS_DEFAULT),
            "night_rows": _num(os.environ.get("PACK_RECONCILE_REPAIRS_NIGHT_ROWS"), None),      # not set: no cap
            "undo_max": _num(os.environ.get("PACK_RECONCILE_REPAIRS_UNDO_MAX"), UNDO_MAX_DEFAULT)}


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
    """The rows, [] where the table was never made (that repair never ran here). Any other error is raised: a locked or
    failing read is never an empty answer."""
    try:
        return c.execute(sql, args).fetchall()
    except sqlite3.OperationalError as e:
        if "no such table" in str(e).lower():
            return []
        raise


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
              d_tickers: int = 0, d_rows: int = 0) -> int:
    """bars-api's runs still needed at these budgets: the record tickers left (at most `pace`, what a run the budgets
    ended really read, else the tickers cap) and their keys (the rows cap), then the D symbols left to compare, the vendor
    reads of the `d_tickers` expected among them, and their `d_rows` (the rows cap again). PURE."""
    def up(n, per):
        return -(-int(n) // max(1, int(per))) if n > 0 else 0
    return max(up(tickers, pace or cap["tickers"] or TICKERS_DEFAULT), up(keys, cap["rows"])) + max(
        up(d_symbols, cap["d_tickers"] or D_TICKERS_DEFAULT), up(d_tickers, cap["calls"]), up(d_rows, cap["rows"]))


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


def night_room(st: dict, m: str, cap: dict) -> Optional[int]:
    """The rows PACK_RECONCILE_REPAIRS_NIGHT_ROWS still lets this mode send now (CAP_WINDOW_S), None: no cap."""
    if cap["night_rows"] is None:
        return None
    sent = sum(int(n) for at, n in (st.get("sent_rows") or {}).get(m) or () if time.time() - float(at) < CAP_WINDOW_S)
    return max(0, cap["night_rows"] - sent)


def _sits_out(f: Optional[dict], fp: Optional[str] = None) -> bool:
    """A ticker whose vendor read failed GIVE_UP runs waits NIGHT_S before it is asked again (new records: at once)."""
    return bool(f) and int(f.get("n") or 0) >= GIVE_UP and time.time() - float(f.get("at") or 0) < NIGHT_S \
        and (fp is None or f.get("fp") == fp)


def backlog(recs: Dict[str, dict], st: dict, m: str, *, cap: dict, published: int, pace: Optional[int], d_total: int,
            now: datetime, seconds: float, waiting: frozenset = frozenset(), answered: bool = True) -> dict:
    """THE BACKLOG after a run (its state `st` already moved), in the repairs' own keys: `decided` (their ticker is
    settled: written, or left as it is for a reason the worker's line counts; NOT a count of rows written), `in_flight`
    (sent, not reported yet), `split_pending` (no run sends them), `failing` (the vendor's read failed GIVE_UP runs:
    asked again after NIGHT_S) and `left`; the D symbols left to compare and the bars expected among them (the share
    found so far; None before the first D run); the runs left at these budgets, the runs of a night like this one, and
    the nights, the rows caps counted (`nights_left` None: the vendor answered nothing, so there is no pace to tell)."""
    done, flight, fails = st["done"][m], st["flight"][m], (st.get("fails") or {}).get(m) or {}
    keys = {"total": 0, "decided": 0, "in_flight": 0, "split_pending": 0, "failing": 0, "left": 0}
    left = 0
    for s, e in recs.items():
        n = _n_keys(e)
        keys["total"] += n
        where = "decided" if done.get(s) == e["fp"] else "in_flight" if s in flight else \
            "split_pending" if s in waiting else "failing" if _sits_out(fails.get(s), e["fp"]) else "left"
        keys[where] += n
        left += where == "left"
    d = (st.get("d") or {}).get(m) or {}
    paused = {"record_tickers": cap["tickers"] == 0, "dailies": cap["d_tickers"] == 0}
    seen, again = int(d.get("seen") or 0), len(d.get("again") or ())
    d_left = 0 if d.get("done") else max(0, int(d_total) - seen)
    share = d_left / seen if seen else 0.0
    d_tickers = int(round(int(d.get("cand_tickers") or 0) * share))
    d_rows = int(round(int(d.get("cand_bars") or 0) * share))
    work = {"tickers": 0 if paused["record_tickers"] else left, "keys": 0 if paused["record_tickers"] else keys["left"],
            "d_symbols": 0 if paused["dailies"] else d_left + again,
            "d_tickers": 0 if paused["dailies"] else d_tickers + again, "d_rows": 0 if paused["dailies"] else d_rows}
    runs = runs_left(cap, pace=pace, **work)
    fit = _runs_fit(now, seconds)
    a_night = max(1, sum(1 for t in st.get("ends") or () if time.time() - float(t) < NIGHT_S) + fit)
    n = nights(runs, fit, a_night)
    room = night_room(st, m, cap)
    if room is not None and runs:
        rows = work["keys"] + work["d_rows"]
        n = max(n, 1 if rows <= room else 1 + -(-(rows - room) // max(1, cap["night_rows"])))
    return {"keys_published": int(published), "keys": keys, "tickers_left": left,
            "daily": {"symbols": int(d_total), "symbols_left": d_left, "again": again,
                      "bars_found": int(d.get("cand_bars") or 0), "bars_left_estimate": d_rows if seen else None},
            "paused": sorted(k for k, v in paused.items() if v), "night_rows_left": room,
            "runs_left": runs, "runs_fit_tonight": fit, "runs_a_night": a_night, "nights_left": n if answered else None,
            "not_ready": _bars_api_not_ready(keys, d_left, again, (st.get("tally") or {}).get(m) or {}, paused)}


def _bars_api_not_ready(keys: dict, d_left: int, again: int, tally: dict, paused: dict) -> List[str]:
    """What this side of the dry run still lacks before `1` (empty: nothing), in words. PURE."""
    out = [f"{keys[k]} keys {why}" for k, why in (
        ("left", "not sent yet"), ("in_flight", "sent, the worker has not reported them"),
        ("failing", "whose vendor read keeps failing")) if keys[k]]
    if not paused["dailies"] and (d_left or again):
        out.append(f"{d_left + again} daily symbols not compared or owed again")
    for tf, ks in sorted((tally.get(HT) or {}).items()):
        gone = sum(int(ks.get(k) or 0) for k in ("vendor_moved", "vendor_lacks"))
        if gone > MOVED_MAX * sum(int(v) for v in ks.values()):
            out.append(f"half_tick {tf}: {gone} of {sum(int(v) for v in ks.values())} keys the vendor no longer answers "
                       "as repaired")
    return out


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
    out["state"] = {m: {"decided": sum(1 for s, fp in (st.get("done", {}).get(m) or {}).items()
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
        d_symbols=(out.get("d_precision") or {}).get("symbols", 0), d_tickers=len(cand),
        d_rows=(out.get("d_precision") or {}).get("bars", 0))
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


def vendor_rows(sym: str, tfs: set, lo: int, hi: int, read: Callable, take: Callable, *,
                native: bool = False) -> Dict[str, Dict[int, tuple]]:
    """{tf: {ts: (o, h, l, c, v)}} of the vendor over [lo, hi): its own 1m and 5m, and the 15m / 30m / 60m made from that
    5m as the store makes them (`bars_fetch._resample_derived`). `native`: also its NATIVE 15m and the 30m / 60m made of
    it, under "n15" / "n30" / "n60". Every read PROVEN (raises otherwise), all made before this returns."""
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
            if native:
                own = read(sym, lo, hi, minutes=15, take=take)
                out["n15"] = tab(own)
                out["n30"] = tab(bars_fetch._resample_derived("30", own))
                out["n60"] = tab(bars_fetch._resample_derived("60", own))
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
    ticker) when a read is not proven or the calls are spent. ⛔ A 15m / 30m / 60m KEY GOES ONLY WHERE THE VENDOR'S NATIVE
    15m AGREES with the bar made of its 5m (`bars_vendor_check.check`'s own rule; else `native_differs`), unless
    BARS_DERIVE_FROM_BASE is on: with it off the worker stores the vendor's native 15m and makes its 30m / 60m of it
    (`ffseed_intraday.tf_roles`), and an odd lot can count in a 5m bar and not in a 15m one, so its row can be right one
    tick below the 5m-made bar. Such a key is left to pack_reconcile's arbitration."""
    from api.services import bars_fetch
    keys = [(t, tf) for k in (HT, VC) for tf, ks in (rec.get(k) or {}).items() for t in ks]
    native = bars_fetch.derive_mode() != "on"
    answers = []
    for lo, hi in _chunks([t for t, _tf in keys]):
        at = time.time()
        answers.append((lo, hi, at, vendor_rows(sym, {tf for t, tf in keys if lo <= t < hi}, lo, hi, read, take,
                                                native=native)))
    out: Dict[str, Dict[str, list]] = {}
    for kind in (HT, VC):
        for tf, ks in sorted((rec.get(kind) or {}).items()):
            for t, post in sorted(ks.items()):
                lo, hi, at, vm = next(a for a in reversed(answers) if a[0] <= t < a[1])   # (chunks overlap by a day)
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
                if native and tf in ("15", "30", "60") and not _same4(v, vm["n" + tf].get(t) or (0,) * 4):
                    _count(st, kind, tf, "native_differs")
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
        done = st_file["done"][m]
        flight = st_file["flight"][m]
        waiting = {str(f.get("run")) for f in (*flight.values(), *st_file["dflight"][m].values())}
        if len(waiting) >= WAITING_MAX:
            _note_last(st_file, m, {"at": time.time(), "ended": "worker_behind"})
            _save_state(st_file)
            log.warning("[pack-reconcile] repairs %s: %d objects wait for the worker's report: nothing read", m, len(waiting))
            return {"mode": m, "ended": "worker_behind", "waiting": len(waiting)}
        recs = records(c)
        fails = st_file.setdefault("fails", {}).setdefault(m, {})
        todo = sorted(s for s, e in recs.items() if done.get(s) != e["fp"] and s not in flight
                      and not _sits_out(fails.get(s), e["fp"])) if cap["tickers"] else []
        room = night_room(st_file, m, cap)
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
        rows_n, ended, failed, n_syms, in_a_row = 0, "done", [], 0, 0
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
            if in_a_row >= FAILS_IN_A_ROW:
                ended = "failed"                         # the vendor is not answering: this run ends here
                break
            n_syms += 1
            try:
                got = decide_intraday(sym, recs[sym], read, take, counts)
            except _Spent:
                ended = "calls"
                break
            except Exception as e:  # noqa: BLE001 - not proven: nothing of the ticker goes; it is read again next run
                failed.append(sym)
                was = fails.get(sym) or {}
                n = int(was.get("n") or 0) if was.get("fp") == recs[sym]["fp"] and int(was.get("n") or 0) < GIVE_UP else 0
                fails[sym] = {"fp": recs[sym]["fp"], "n": n + 1, "at": time.time()}
                in_a_row += 1
                log.info("[pack-reconcile] repairs %s: %s", sym, type(e).__name__)
                continue
            in_a_row = 0
            fails.pop(sym, None)
            n_rows = sum(len(r) for k in got.values() for r in k.values())
            if room is not None and rows_n + n_rows > room:
                if n_rows <= cap["night_rows"]:
                    ended = "night_rows"                 # the night's cap: this ticker goes another night
                    break
                counts["over_night_cap"] = counts.get("over_night_cap", 0) + 1       # larger than a whole night: left
                continue
            if got:
                tickers.setdefault(sym, {}).update(got)
                rows_n += n_rows
            sent[sym] = recs[sym]["fp"]
        d_state = st_file.setdefault("d", {}).get(m) or {}
        until = _d_until()
        if d_state.get("until") != until:
            d_state = {"until": until, "cursor": "", "done": False, "again": list(d_state.get("again") or ())}
        main, _eth = pr._manifests(get)
        dpacks = _d_packs(main)
        d_moved = None
        if ended == "done" and dpacks and cap["d_tickers"] and (not d_state.get("done") or d_state.get("again")):
            d_moved, ended = _run_daily(dpacks, d_state, get, vendor_daily, take, stop, cap, counts, tickers, pending,
                                        rows_n, room)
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
                # (of this mode only: a dry's objects never push one of `1` out)
                objs = [o for o in (st_file.get("objects") or []) if isinstance(o, dict) and o.get("mode") == m]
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
            if tickers:
                sent_rows = st_file.setdefault("sent_rows", {})
                sent_rows[m] = [x for x in sent_rows.get(m) or () if now - float(x[0]) < CAP_WINDOW_S]
                sent_rows[m].append([now, _rows_in(tickers)])
            tally = st_file.setdefault("tally", {}).setdefault(m, {})
            for kind, by in counts.items():
                for tf, ks in (by.items() if isinstance(by, dict) else ()):
                    for what, n in ks.items():
                        _count(tally, kind, tf, what, n)
        last = {"at": time.time(), "run": run_id, "ended": ended, "published": bool(tickers), "failed": len(failed),
                "stamp": _records_stamp(c), "d_packs": bool(dpacks), "build": (main or {}).get("build")}
        _note_last(st_file, m, last)
        st_file["ends"] = [t for t in st_file.get("ends") or () if time.time() - float(t) < NIGHT_S] + [time.time()]
        _save_state(st_file)
        seconds = round(time.monotonic() - t0, 1)
        rows_out = _rows_in(tickers)
        left = backlog(recs, st_file, m, cap=cap, published=rows_out,
                       pace=n_syms if ended in ("calls", "rows", "deadline") and n_syms else None,
                       d_total=sum(int(e.get("symbols") or 0) for e in dpacks), now=clock(), seconds=seconds,
                       waiting=frozenset(s for s in recs if split_auto._norm(s) in pending),
                       answered=not (n_syms and len(failed) == n_syms) and ended != "failed")
        res = {"mode": m, "run": run_id if tickers else None, "ended": ended, "tickers_read": n_syms,
               "tickers_published": len(tickers), "rows": rows_out,
               "calls": calls[0], "failed": len(failed), "uploaded": ok,
               "d": {k: d_state.get(k) for k in ("cursor", "done")}, "counts": counts, "seconds": seconds}
        pr._write_json(PUBLISH_FILE, dict(res, backlog=left, failed_tickers=failed[:200]))
        log.warning("[pack-reconcile] repairs published %s", json.dumps(res, sort_keys=True))
        log.warning("[pack-reconcile] repairs backlog %s %s", m, json.dumps(left, sort_keys=True))
        res["backlog"] = left
        return res
    except Exception as e:  # noqa: BLE001 - nothing changes; the next run tries again, GAP_S from now
        log.warning("[pack-reconcile] repairs run failed: %s", type(e).__name__)
        st_file = _load_state()
        _note_last(st_file, mode(), {"at": time.time(), "ended": "error"})
        _save_state(st_file)
        return None


def _rows_in(tickers: Dict[str, dict]) -> int:
    return sum(len(r) for e in tickers.values() for by in (e or {}).values() for r in by.values())


def _note_last(st: dict, m: str, last: dict) -> None:
    """This mode's last run. (Each mode its own: a finished dry pass says nothing of `1`.)"""
    was = st.get("last") or {}
    st["last"] = {**{k: v for k, v in was.items() if k in ("dry", "1") and isinstance(v, dict)}, m: last}


def _run_daily(dpacks, d_state, get, vendor_daily, take, stop, cap, counts, tickers, pending, rows_n, room=None):
    """The D share of this run: the tickers owed again (`again`: left pending by the worker, or a vendor read that
    failed), then the cursor's. (what the state moves to once published, how the run ended)."""
    from api.services import split_auto
    datas = [pr._pack_bytes(get, e) for e in dpacks]
    if None in datas:
        return None, "pack_unread"                       # never a cursor over one pack alone: it would pass the other's
    from api.services import ffseed_format as fmt
    syms = sorted({s for d in datas for s in fmt.iter_symbols(fmt.read_trailer(d))})
    cur = str(d_state.get("cursor") or "")
    fails = {k: f for k, f in (d_state.get("fails") or {}).items() if isinstance(f, dict)}
    owed = set(d_state.get("again") or ()) & set(syms)    # (one no pack holds any more is owed nothing)
    fresh = [s for s in syms if s > cur and s not in owed]
    todo = (sorted(s for s in owed if not _sits_out(fails.get(s))) + fresh)[:cap["d_tickers"]]
    cand: Dict[str, Dict[int, tuple]] = {}
    for d in datas:                                      # ext symbols are another universe: one pack per symbol
        for s, ks in d_candidates(d, todo).items():
            cand.setdefault(s, {}).update(ks)
    _count(counts, D2, "D", "candidates", sum(len(v) for v in cand.values()))
    last, ended, again = cur, "done", set(owed)
    seen, cand_n, bars_n, in_a_row = 0, 0, 0, 0
    for sym in todo:
        why = stop() or ("failed" if in_a_row >= FAILS_IN_A_ROW else None)     # (failed: the vendor is not answering)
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
            except Exception as e:  # noqa: BLE001 - owed: asked again next run (GIVE_UP runs, then NIGHT_S later)
                log.info("[pack-reconcile] repairs D %s: %s", sym, type(e).__name__)
                in_a_row, failed = in_a_row + 1, True
                n = int((fails.get(sym) or {}).get("n") or 0)
                fails[sym] = {"n": (n if n < GIVE_UP else 0) + 1, "at": time.time()}
                _count(counts, D2, "D", "failed_tickers")
        if rows and room is not None and rows_n + len(rows) > room:
            ended = "night_rows"                         # the night's cap: read again another night
            break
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
    (pack_reconcile first), GAP_S since this mode's last run, rows left of the night's cap, and (after a run that had
    nothing left) a failed ticker to ask again, or the records or the D pass changed since."""
    if mode() == "0" or pr._running.is_set() or _running.is_set():
        return False
    if not pr._quiet(now) or pr._settle_busy(now):
        return False
    if pr.mode() != "0" and not pr.pair_done(get):
        return False
    st, m, cap = _load_state(), mode(), caps()
    last = (st.get("last") or {}).get(m)
    if not isinstance(last, dict):
        return True                                      # this mode has not run yet, whatever the other one did
    if time.time() - float(last.get("at") or 0) < GAP_S:
        return False
    room = night_room(st, m, cap)
    if room == 0 or (last.get("ended") == "night_rows" and room is not None and room < cap["night_rows"]):
        return False                                     # the night's rows are sent (or the next ticker does not fit them)
    d = (st.get("d") or {}).get(m) or {}
    owed = any(not _sits_out((d.get("fails") or {}).get(s)) for s in d.get("again") or ())
    dailies = cap["d_tickers"] and last.get("d_packs") and (not d.get("done") or owed)
    failing = any(not _sits_out(f) for f in ((st.get("fails") or {}).get(m) or {}).values())
    if last.get("ended") == "done" and not last.get("published") and not dailies and not failing \
            and not any((st.get(k) or {}).get(m) for k in ("flight", "dflight")):
        from api.services import bars_sqlite
        if last.get("stamp") == _records_stamp(bars_sqlite._conn()):
            return False                                 # nothing new since a run that found nothing left
    return True


def step(now: Optional[datetime] = None, *, get=None, put=None, background: bool = True,
         clock: Optional[Callable[[], datetime]] = None) -> bool:
    """From pack_reconcile's loop, after its `step`: a run when `due`, in its own thread, holding pack_reconcile's
    `_running` (the two never run together). True when one started. Never raises."""
    mine = False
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
        mine = True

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
        if mine:                                         # (never pack_reconcile's own run's flag)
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


def _token(c, sym: str, tf: str) -> tuple:
    """The series' last write as the store holds it (its `rev` and the store-wide floor): it moves on every write, by
    any process. Read on `c`, inside its transaction."""
    from api.services import bars_sqlite as bs
    return bs._series_revs(c, sym, (str(tf),))[str(tf)], bs._store_floors(c)[0]


def _ours(sym: str, tf: str, keys: List[int], led: Optional[dict] = None, *, writes: bool = True
          ) -> Dict[int, Optional[float]]:
    """{key: the newest instant THIS store can have read or written it}: the newest of the series' LAST WRITE (`rev`:
    no row of it was written later; `writes` False leaves it out), our ledger read of the session (intraday) and our
    seal's check instant where the seal covers the key (both can be newer than any write: a read that found the row
    right). None: no write of the series was ever recorded, and no read. `led`: `settle_share.read_ledger()`. READ ONLY."""
    from api.services import bars_sqlite, settle_share
    led = settle_share.read_ledger() if led is None else led
    meta = bars_sqlite.series_meta(sym, tf) or {}
    seal = meta.get("sealed_checked_at")
    covered = set(bars_sqlite.sealed_drops(sym, tf, keys, -1.0)) if seal is not None and tf != "D" else set()
    rev = float(meta.get("rev") or 0) / 1000.0 or None
    reads: Dict[int, Optional[float]] = {}
    out = {}
    for t in keys:
        known = [rev if writes else None]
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
                reads: Optional[dict] = None) -> Tuple[List[tuple], dict, tuple]:
    """([(ts, old (o, h, l, c, v), new (o, h, l, c, v), at)], counts, the series' `_token` before anything of it was read)
    of one published series over THIS store. READ ONLY."""
    from api.services import bars_sqlite
    c = conn or bars_sqlite._conn()
    counts: Dict[str, int] = {}

    def n(what):
        counts[what] = counts.get(what, 0) + 1
    token = _token(c, sym, tf)
    if not rows:
        return [], counts, token
    ts = [int(r[0]) for r in rows]
    have = pr._stored(c, sym, tf, min(ts), max(ts))
    held = _held(c, sym, tf, min(ts), max(ts))
    ours = _ours(sym, tf, [t for t in ts if t in have], reads)
    led = None
    if kind == D2:
        from api.services import daily_precision_heal as dph
        led, until = dph._ledgered(sym), _d_until()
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
        if time.time() - at > MAX_AGE_S:
            n("too_old")                                 # the vendor's answer is days old: read and sent again
            continue
        if kind == D2 and t >= until:
            n("recent")                                  # never a daily written at 4 decimals, whatever was sent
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
    return out, counts, token


def write_series(sym: str, tf: str, run_id: str, kind: str, plan: List[tuple], seen: dict) -> Tuple[List[int], int]:
    """`plan` ([(ts, old, new, at)]) written, BATCH rows a transaction. ⛔ EVERY CHECK IS MADE AGAIN INSIDE THE TRANSACTION
    THAT WRITES: the series' `_token` is still `seen["token"]` (read before the rows were judged; any write of the series
    since, by any process, stops the part), no read of ours that found the row right is as new as the vendor's answer
    (the seal, `seen["led"]`), and the whole row is still exactly what was judged. Each row's pre / post image goes to
    `repair_bridge_undo` BEFORE its UPDATE (same transaction); history_rev moves ONCE for the series; `seen["token"]`
    follows our own writes. (the keys written, raced)."""
    from api.services import bars_sqlite as bs
    sym, tf = sym.upper(), str(tf)
    parts = [plan[i:i + BATCH] for i in range(0, len(plan), BATCH)]
    acc: dict = {}
    written: List[int] = []
    raced = 0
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
                    done, token = [], seen["token"]
                    if _token(c, sym, tf) == token:
                        read = _ours(sym, tf, [int(p[0]) for p in part], seen["led"], writes=False)
                        done = [p for p in part if not (read.get(int(p[0])) or 0) >= p[3] - SKEW_S and c.execute(
                            "SELECT 1 FROM ohlcv WHERE ticker=? AND tf=? AND ts=? AND o IS ? AND h IS ? AND l IS ? AND "
                            "c IS ? AND v IS ?", (sym, tf, int(p[0]), *p[1])).fetchone()]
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
                        token = _token(c, sym, tf)
                    c.commit()
                    bs._committed(c)
                except BaseException:
                    c.rollback()
                    bs._rolled_back(c)
                    raise
            seen["token"] = token
            written += [int(p[0]) for p in done]
            raced += len(part) - len(done)
            if done:
                bs._track(((sym, tf),))
    finally:
        if acc.get("hist"):
            moved: dict = {}
            bs.bump_history_once(acc, moved)
            before, after = moved.get((sym, tf)) or (None, None)
            if before == seen["token"][0]:               # (another writer's in between is not ours to follow)
                seen["token"] = (after, seen["token"][1])
    return written, raced


def _derived(sym: str, keys: Dict[str, List[int]], run_id: str) -> Tuple[Dict[str, List[int]], int]:
    """⭐ ONE RULE FOR A DERIVED BAR, where BARS_DERIVE_FROM_BASE is on: the 15m buckets over `keys` ({tf: keys}) are the
    stored 5m's resample, and the 30m / 60m above them the stored 15m's (`bars_fetch.plan_rederive`, its guards
    included), as every other writer of this store leaves them. Written by our own door, so our undo log holds them too
    (the rule itself never lowers a volume: re-deriving after an undo would not put them back). An ET day at a time; a
    bucket the store lacks is left to the rule's nightly sweep. ({tf: the keys written}, raced)."""
    from api.services import bars_fetch, bars_sqlite
    days: Dict[int, set] = {}
    for tf, ks in keys.items():
        for t in ks:
            for b in range(int(t) // 900 * 900, int(t) + int(tf) * 60, 900):
                days.setdefault(_day_ymd(t), set()).add(b)
    wrote: Dict[str, List[int]] = {}
    raced = 0
    c = bars_sqlite._conn()
    seen = {tf: {"token": _token(c, sym, tf), "led": {}} for tf in DERIVED_TFS}
    for fifteen in (sorted(d) for d in days.values()):
        changes, _counts = bars_fetch.plan_rederive(sym, fifteen=fifteen, insert=False)
        for tf in DERIVED_TFS:
            rows = [(int(t), bar) for t, old, bar in changes.get(tf) or () if old is not None]
            if not rows:
                continue
            have = pr._stored(c, sym, tf, rows[0][0], rows[-1][0])
            at = time.time() + SKEW_S                    # (the rule's own row, not a read: no seal of ours outranks it)
            plan = [(t, tuple(have[t][1:6]), (*(round(float(bar[k]), 4) for k in "ohlc"), int(round(float(bar.get("v") or 0)))),
                     at) for t, bar in rows if t in have]
            ks, r = write_series(sym, tf, run_id, DERIVED, plan, seen[tf])
            wrote.setdefault(tf, []).extend(ks)
            raced += r
    return wrote, raced


def undo_room(rows: int) -> dict:
    """Room for `rows` more rows of undo log: {"rows": the rows it holds, "free_gb", "why": None or what is short}: the
    log's own cap, and the volume's free space once they are written (FREE_MIN_BYTES stay free: the nightly build)."""
    from api.services import bars_sqlite
    held = int((_q(bars_sqlite._conn(), f"SELECT COUNT(*) FROM {UNDO_TABLE}") or [[0]])[0][0])
    free = shutil.disk_usage(os.environ.get("DATA_DIR", "/data")).free
    cap, why = caps()["undo_max"], None
    if held + rows > cap:
        why = f"the undo log would hold {held + rows} rows, over PACK_RECONCILE_REPAIRS_UNDO_MAX ({cap})"
    elif free - rows * UNDO_ROW_BYTES < FREE_MIN_BYTES:
        why = f"{free / 1024 ** 3:.1f} GB free is too little for {rows} more rows and the nightly build"
    return {"rows": held, "free_gb": round(free / 1024 ** 3, 1), "why": why}


def _invalidate(sym: str, tfs) -> None:
    try:
        from api.services import intraday_split_heal as ish
        ish._invalidate_served_caches(sym, list(tfs))
    except Exception:  # noqa: BLE001
        pass


#: a key counted under one of these is judged again: its ticker is `pending`, and bars-api reads and sends it again
_AGAIN = ("newer_read", "ledger_unread", "too_old", "cut")


@_rth.bulk_writes("pack-reconcile-repairs")
def apply(obj: dict, *, write: bool, max_rows: Optional[int] = None) -> dict:
    """One object over THIS (the worker's) store: listed (dry) or written (`write`). {kind: {tf: counts}} (`would_write`:
    the rows `1` writes of it, the rows past the budget apart, `cut`), the tickers settled and those `pending` (a key of
    `_AGAIN`, or raced), each ticker's own `would_write` (`by`), and a sample of the changes. Nothing is written, and
    nothing is settled, where the undo log or the volume has no room for the object (`refused`)."""
    max_rows = caps()["apply_rows"] if max_rows is None else max_rows
    run_id = str(obj.get("run"))
    st: dict = {"run": run_id, "write": bool(write), "counts": {}, "planned": 0, "written": 0, "raced": 0, "cut": False,
                "rederived": 0, "settled": [], "pending": [], "top": [], "by": {}}
    from api.services import bars_fetch, settle_share
    rule = bars_fetch.derive_mode() == "on"
    if write:                                            # (the rule on: at most a 15m, a 30m and a 60m over each row too)
        room = undo_room(min(max_rows, _rows_in(obj.get("tickers") or {})) * (4 if rule else 1))
        if room["why"]:
            return dict(st, refused=room["why"])
    reads = settle_share.read_ledger()
    top: list = []
    left_rows = max_rows
    for sym, e in sorted((obj.get("tickers") or {}).items()):
        sym = str(sym).upper()
        pend = False
        plans = []                                       # all judged before any is written: a write moves its series' `rev`
        seen: Dict[str, dict] = {}
        wrote: Dict[str, List[int]] = {}
        by_rule: Dict[str, List[int]] = {}
        for kind in KINDS:
            for tf, rows in sorted(((e or {}).get(kind) or {}).items()):
                if rule and tf in DERIVED_TFS:           # never two writers of one bar: the rule makes it (`_derived`)
                    _count(st["counts"], kind, tf, "by_rule", len(rows))
                    by_rule.setdefault(tf, []).extend(int(r[0]) for r in rows)
                    continue
                plan, counts, token = plan_series(sym, tf, kind, rows, reads=reads)
                seen.setdefault(tf, {"token": token, "led": reads})      # (two kinds of a series: the first one's)
                over = len(plan) - max(0, left_rows)
                if over > 0:                             # the rest waits: sent again
                    plan, st["cut"] = plan[:max(0, left_rows)], True
                    counts["would_write"], counts["cut"] = len(plan), over
                for k, v in counts.items():
                    if v:
                        _count(st["counts"], kind, tf, k, v)
                pend = pend or any(counts.get(k) for k in _AGAIN)
                st["by"].setdefault(sym, {})[f"{kind} {tf}"] = len(plan)
                if plan:
                    plans.append((kind, tf, plan))
                    left_rows -= len(plan)
                    st["planned"] += len(plan)
        for kind, tf, plan in plans:
            top += [{"sym": sym, "tf": tf, "kind": kind, "t": t, "old": list(o), "new": list(nw)}
                    for t, o, nw, _a in plan[:5]]
            if write:
                keys, r = write_series(sym, tf, run_id, kind, plan, seen[tf])
                st["written"] += len(keys)
                st["raced"] += r
                pend = pend or bool(r)                   # written over between the judging and the write: judged again
                wrote.setdefault(tf, []).extend(keys)
        if write and rule and (wrote.get("5") or by_rule):
            made, r = _derived(sym, {**by_rule, "5": wrote.get("5") or []}, run_id)
            st["rederived"] += sum(len(ks) for ks in made.values())
            st["raced"] += r
            pend = pend or bool(r)
            wrote.update(made)
        if wrote:
            _invalidate(sym, wrote)
        st["pending" if pend else "settled"].append(sym)
    st["top"] = top[:TOP]
    return st


def _publish_report(m: str, run_id: str, st: dict, put) -> Tuple[bool, dict]:
    """(uploaded, this mode's record so far): `would` {ticker: {"kind tf": rows}} as each ticker's LAST object left it (a
    ticker sent twice counts once), `open` the tickers pending now, `counts` summed over every object, `written`."""
    rep = pr._read_json(REPORT_FILE.format(mode=m))
    objs = rep.get("objects") or {}
    objs[run_id] = {"settled": st["settled"], "pending": st["pending"], "at": time.time()}
    objs = dict(sorted(objs.items(), key=lambda kv: kv[1].get("at") or 0)[-REPORT_KEEP:])
    would = rep.get("would") or {}
    for sym, by in st["by"].items():
        would.setdefault(sym, {}).update(by)
    total = rep.get("counts") or {}
    for kind, by in st["counts"].items():
        for tf, ks in by.items():
            for k, v in ks.items():
                _count(total, kind, tf, k, v)
    rep = {"objects": objs, "would": would, "counts": total, "written": int(rep.get("written") or 0) + st["written"],
           "open": sorted((set(rep.get("open") or ()) - set(st["settled"])) | set(st["pending"]))}
    pr._write_json(REPORT_FILE.format(mode=m), rep)
    try:
        body = gzip.compress(json.dumps({"objects": objs}, separators=(",", ":")).encode(), 6, mtime=0)
        return bool(put(REPORT_KEY.format(mode=m), body, "application/gzip")), rep
    except Exception:  # noqa: BLE001
        return False, rep


def _verdict(rep: dict, st: dict) -> dict:
    """What the owner decides from: the rows `1` would write in all (dry; each ticker once), per kind and timeframe, or
    those it has written; the rows left as they are and why; and `not_ready`, what this side of the dry run still lacks (empty: nothing). PURE."""
    rows: Dict[str, int] = {}
    for by in rep["would"].values():
        for k, v in by.items():
            rows[k] = rows.get(k, 0) + int(v)
    left: Dict[str, int] = {}
    out = [f"{st['objects_left']} objects wait"] if st["objects_left"] else []
    if rep["open"]:
        out.append(f"{len(rep['open'])} tickers are to be sent again")
    for kind, by in sorted(rep["counts"].items()):
        for tf, ks in sorted(by.items()):
            for k, v in ks.items():
                if k != "would_write" and k not in _AGAIN:
                    left[k] = left.get(k, 0) + v
            n = sum(v for k, v in ks.items() if k not in _AGAIN)
            odd = sum(ks.get(k, 0) for k in ("not_this", "basis", "inconsistent"))
            if odd > ODD_MAX * n:
                out.append(f"{kind} {tf}: {odd} of {n} rows are neither the vendor's nor the known defect")
    if st["undo_room"]["why"]:
        out.append(st["undo_room"]["why"])
    if not st["reported"]:
        out.append("the report did not reach the bucket")
    head = {"rows_written": rep["written"]} if st["write"] else {"rows_1_would_write": sum(rows.values()), "by": rows}
    return {**head, "left_as_is": left, "not_ready": out}


def not_now(now: Optional[datetime] = None) -> Optional[str]:
    """⛔ WHY A WRITE (or an undo) WOULD TAKE ITS TICKERS OUT OF A PACK NOW, or None. Every write moves its series' `rev`,
    and the builder packs an intraday series (and the daily of a quiet name) only while the night's proof names the
    CURRENT one (`ffseed_intraday_proof.known_complete`, `ffseed_onemin.known_complete`): a ticker written between a
    session's proofs and the last build made of them is left out of that build, and its charts first-paint from the
    network. So nothing is written until no build of the published session can come any more: its quiet gap is over
    (the next session's 04:00 ET), or its pre-open pass is done (`ffseed_preopen`, from 01:30 ET: it publishes again),
    no rebuild is held back for its W / M, no gated retry is pending and the extended packs follow the main build; and
    never once the next session's own passes have begun (16:20 ET that day: they write new proofs)."""
    from api.services import ffseed, ffseed_eth, ffseed_intraday, ffseed_onemin
    now = now or datetime.now(_ET)
    ymd = int(ffseed._read_marker() or 0)
    if not ymd:
        return "no session's packs are published"
    asof = datetime.strptime(str(ymd), "%Y%m%d").date()
    nxt, iso = ffseed.next_session(asof), asof.isoformat()
    begins = datetime(nxt.year, nxt.month, nxt.day, tzinfo=_ET).timestamp() + ffseed_onemin.after_close_min() * 60
    if now.timestamp() >= begins:
        return f"the passes of {nxt.isoformat()} have begun and its packs are not out"
    if now.timestamp() >= ffseed_intraday.gap_end(asof):
        return None
    st = pr._read_json(PREOPEN_FILE)
    if st.get("asof") != iso or not st.get("done"):
        return f"the pre-open republish of {iso} is not done"
    if (ffseed.read_held() or {}).get("asof") == iso:
        return f"a rebuild of {iso} is held back for its W / M"
    if ffseed.gated_retry_due(now) is not None:
        return f"a gated retry of {iso} is pending"
    owed = ffseed_eth.owed(asof)
    return f"{owed} of {iso} are to be built again" if owed else None


_said: Dict[str, Optional[str]] = {"why": None}


def run_due(now: Optional[datetime] = None, *, get=None, put=None) -> Optional[dict]:
    """The worker, FIRST in `ffseed.share_steps`: in `spike_share.due`'s window, only while no pack can lose a ticker by it
    (`not_now`), and never inside a trading day's 09:25-16:05 ET (dry too: its counts are then what `1` would find), the
    published objects not applied for this mode, oldest first, each applied (`1`, only an object built on `1`) or listed
    (`dry`): one, then more while the call's rows budget holds the next one whole and APPLY_S has not passed. An object
    that fails stays and is tried again next turn, after the ones behind it. Off: nothing is read. The last object's
    stats. Never raises."""
    try:
        m = mode()
        if m == "0":
            return None
        from api.services import spike_share

        def may() -> bool:
            t = now or datetime.now(_ET)
            if spike_share.due(t) is None or pr._in_session(t):
                return False
            why = not_now(t)
            if why != _said["why"]:
                _said["why"] = why
                log.warning("[pack-reconcile] repairs worker %s: %s", m, f"waits, {why}" if why else "may write now")
            return why is None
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
        left, t0, st, stuck = caps()["apply_rows"], time.monotonic(), None, 0
        for i, e in enumerate(owed):
            if st is not None and (time.monotonic() - t0 > APPLY_S or not may()):
                break
            obj = load(str(e["key"]), get=get)
            if obj is None or obj.get("digest") != e.get("digest"):
                stuck += 1
                continue
            if st is not None and _rows_in(obj["tickers"]) > left:
                break
            try:
                got = apply(obj, write=(m == "1"), max_rows=left)
            except Exception:  # noqa: BLE001 - not marked applied: the next turn tries it again
                log.exception("[pack-reconcile] repairs object %s failed", e.get("run"))
                stuck += 1
                continue
            if got.get("refused"):
                log.error("[pack-reconcile] repairs worker %s: nothing written of %s: %s", m, e.get("run"), got["refused"])
                return got
            st = got
            left -= st["planned"]
            mine.add(str(e["run"]))
            applied[m] = sorted(mine & {str(o.get("run")) for o in objs})   # a run the index dropped never comes back
            pr._write_json(APPLIED_FILE, applied)
            st["reported"], rep = _publish_report(m, str(e["run"]), st, put)
            st["objects_left"] = len(owed) - i - 1 + stuck
            st["undo_room"] = undo_room(max(0, sum(v for by in rep["would"].values() for v in by.values()) - rep["written"])
                                        if m == "dry" else 0)
            st["total"] = _verdict(rep, st)
            st.pop("by")
            pr._write_json(WORKER_FILE.format(mode=m), st)
            log.warning("[pack-reconcile] repairs worker %s %s", m,
                        json.dumps({k: v for k, v in st.items() if k not in ("settled", "pending", "top", "total")} |
                                   {"settled": len(st["settled"]), "pending": len(st["pending"])}, sort_keys=True))
            log.warning("[pack-reconcile] repairs total %s %s", m, json.dumps(st["total"], sort_keys=True))
            for ch in st["top"][:pr.LOG_BARS]:
                log.warning("[pack-reconcile] repairs worker %s %s %s tf=%s t=%s %s -> %s", m, ch["kind"], ch["sym"],
                            ch["tf"], ch["t"], ch["old"], ch["new"])
        return st or (None if stuck else {"mode": m, "applied": True})
    except Exception:  # noqa: BLE001 - the next tick tries again
        log.exception("[pack-reconcile] repairs apply failed")
        return None


# ── the worker: undo ─────────────────────────────────────────────────────────────────────────────────────────────────

class UnknownRun(LookupError):
    """No row of the run is in the undo log: a wrong id (a dry's, a typo), never "nothing to put back"."""


def runs() -> List[str]:
    from api.services import bars_sqlite as bs
    return [str(r[0]) for r in _q(bs._conn(), f"SELECT DISTINCT night FROM {UNDO_TABLE} ORDER BY night DESC")]


def undo(run_id: str, *, now: Optional[datetime] = None, anytime: bool = False) -> dict:
    """Put back every row run `run_id` wrote on this store, each only while it is still exactly as written (a row
    written since is `kept`, left in the log). Raises UnknownRun when the log holds no row of it, and whatever a failed
    read of the log raises (never a quiet zero). Refused inside a trading day's 09:25-16:05 ET, and while a pack could
    lose its tickers by it (`not_now`) unless `anytime` (wrong bars out there weigh more than a slow first paint)."""
    from api.services import bars_sqlite as bs
    if pr._in_session(now):
        return {"refused": "inside a trading day's 09:25-16:05 ET: run it after the close"}
    why = None if anytime else not_now(now)
    if why:
        return {"refused": f"{why}: the tickers put back would be left out of the next build (--anytime does it now)"}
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
    u.add_argument("--anytime", action="store_true")
    a = p.parse_args(argv)
    if a.cmd == "census":
        print(json.dumps(census(daily=a.daily), sort_keys=True, default=str))
        return 0
    try:
        if a.cmd == "runs":
            print(json.dumps(runs()))
            return 0
        todo = runs() if a.run == "ALL" else [a.run]
        if not todo:
            raise UnknownRun(f"{UNDO_TABLE} holds no run")
        out = {}
        for r in todo:
            out[r] = undo(r, anytime=a.anytime)
        print(json.dumps(out))
        return 2 if any("refused" in o for o in out.values()) else 0
    except UnknownRun as e:
        print(f"REFUSED: {e}", file=sys.stderr)
        return 2
    except sqlite3.Error as e:
        print(f"FAILED: {type(e).__name__}: {e} (what was put back before it stays put back: run it again)", file=sys.stderr)
        return 1


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
