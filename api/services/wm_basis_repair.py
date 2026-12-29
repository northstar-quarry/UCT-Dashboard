"""THE STORE'S OLD W / M ROWS ON THE APP'S BASIS, AND THE REPAIR-HELD ROWS AT THE GRAIN (2026-12-19). TWO SWITCHES.

WHY (job `basis`, BARS_WM_BASIS_REPAIR). On 2026-12-19 the seed build left 45 tickers' W (6 M) out of the device packs as
`seam` (ffseed_wm_exceptions): bars-api's newest served W row and the worker's stored row of the same week sat on two
corporate-action bases. A read of both stores (/api/bars = bars-api, /api/bars-history = the worker) against the vendor's
adjusted aggregates (Massive `adjusted=true`, which IS the app's basis: bars_fetch fetches every D / W / M with it) found
both kinds of wrong row:
  * a W / M row at ONE ratio to its own store's daily while that daily IS the vendor's: the W / M row alone carries a
    split-like factor nothing else does. LGND (worker W / 1.6 before 2022-11, the OmniAb spin-off applied as a split),
    CASS (worker W / 1.44 before 2018-12, its stock dividends applied twice), CIG (worker W / 1.3 before 2022-05), BAM
    (worker W / 1.5 before 2020-03-20: its 2020-04 3-for-2 applied twice), ACMR (bars-api M x3 before 2022-03), and the
    worker W of eight thin names a 2026 reverse split rescaled in D only (GP, CTNT, AUUD, AGRZ, RPGL, ZBAO, ZCSH, ELPW).
    Members see those wrong rows on the surface that serves that store. THIS JOB rewrites them.
  * a DAILY that is not the vendor's (XLF / IHG / ITUB / SWBI on the worker; POST / SKM / CIG / BEP on both stores
    before a spin-off): the W / M rows there follow it. Not this job's: counted `daily-off`, written NEVER.
WHAT (2026-12-29: A WEEKLY / MONTHLY CANDLE IS MADE FROM THE TICKER'S OWN DAILY). Every finished W / M period whose stored
row is more than VENDOR_TOL off the store's own daily resampled to it, on any of the four prices, is a candidate. It is
rewritten to THAT RESAMPLE at the store's grain (prices and volume; the daily as members get it, corrections ledger
applied), and only when the daily is proven, period by period:
  * the vendor has a row of the period: it is within VENDOR_TOL of the resample on all four prices (else `daily-off`: the
    DAILY is the doubtful one, and is never spread), and not of the stored row too (`vendor-between`: it cannot tell).
  * the vendor has none (before 2003-09-10, or before a symbol change; and in the period its series begins in, of which it
    has a part): only a row at ONE ratio to the resample (four price ratios within ONE_RATIO of their median: another
    scale, not a print), in the range a second source backs in api/data/wm_second_source.json.
A wrong print whose open and close are the daily's is not made WIDER (`wider`, named): the vendor is no second witness for
its own print (TD 2018-05-17: a high 28% over any other source's), and the daily chart clamps such a wick when it is read.
A row that is NOT at one ratio needs every session of its period in the daily (`incomplete` else); at one ratio the daily
has the whole candle, whatever the calendar says (it knows no holiday before 2000, nor a day a thin name did not trade).
ALL OR NOTHING, per ticker and timeframe (review of #6794, 2026-12-29: single weeks left at the old scale inside a mended
stretch gave AA's weekly 555 false steps where it had one). A period left so far that lies in a stretch of mended ones, at
its end, or on the junction (some prices on each scale) goes with it (`_with_the_stretch`), if the daily's SCALE is proven
there (the vendor's close, or the list). Then the series is left WHOLE, exactly as it is, and named with why (`left`):
  * a period at another scale could not be proven: that period's own reason; `before-daily`: older rows than the daily, on
    the scale the mended ones would leave;
  * `no-days`: a stored period the daily has no session of stands next to a mended one: its scale cannot be told;
  * `would-jump`: the series would have more scale steps (`_steps`) than it has now, whatever the reason;
  * `held`: the ticker is in the file's `hold`: its DAILY has a false step (BVFL -43% on 2023-08-01, IEP +72% on 2012-03-13:
    in both stores, and the vendor may agree with it), so the W / M may be the right one. Out until the daily is mended;
  * `unreviewed` / `list-changed`: it has periods at another scale and is not in the file, or the file's reviewed closes
    (one a year) are not this store's daily's (the worker's is not always bars-api's). A new one is added by a review;
  * `flips`: the ticker is in the file's `flip`: a chart request that finds too few W / M rows fetches the vendor's (or
    Yahoo's, before 2003) and REPLACES the stored ones, and theirs miss a real split or share exchange (CNI and HTLD's 3-for-2
    of 2004, CANG, LSBK, RBKB; ADI, CRD-B, KELYA at Yahoo): the old candles would come back, and go, and come back;
  * `rebuilt`: members get the ticker's daily from bars_rebuild, not from this store.
The corrections ledger not loaded in this process (`ledger-unread`): the daily is not what members get, nothing is planned.
A series with a wrong print only, and nothing at another scale, needs no list. 2026-12-29: ~208 tickers carried 3 or more
periods at another scale (AA W x0.8 to 2016-10, ENVX W x0.8 to 2026-11-06, CNI x3, PENN x4.4): spin-off and split repairs,
and old rows joined without their scale, wrote the W / M; the daily was repaired since and nothing made the W / M again. So
a finished pass starts over after RESCAN_DAYS. ⛔ A REUSED SYMBOL (2026-12-20, BBBY: Bed Bath & Beyond's 2003-2023 rows under the ticker Beyond Inc took in
2025-08, all of its stored W at k = 1/1.1 to that earlier company's daily) is read from its CURRENT listing only
(`listing_break.start_index` over the stored daily, the chart's own cut): a W / M row of an earlier listing is never
proved or written (`earlier-listing`), the vendor's rows under that name being another company's. Left as they are, and
counted: `daily-off`, `no-vendor` (the vendor has no row there), `vendor-unread`,
`incomplete`, `undone` (a key a wm_rewrite undo restored), and a ticker whose split the split check has not finished.
PROVEN_DAILY (a row at one ratio only): a ticker whose vendor series is not on the split basis under that name (BAM: the symbol was reassigned in
2022-12 and the vendor lists no split for it, so its adjusted rows before 2020-04 are the raw prices), proven by hand from
BOTH stores' dailies agreeing on every session and bars-api's W agreeing with them (2026-12-19).

WHY (job `held`, BARS_REGRAIN_HELD). `bars_regrain` leaves a row past the grain alone when an un-reverted split / basis
repair wrote it (`repair_held`: its undo compares the row with the post-image it logged, so a re-grain would orphan that
undo). The worker's dry pass found 0 re-grainable rows and 7,155 repair_held ones in A..AVA, and ~171 tickers' W
(ALLY 12-09 high 37.560326) stay out of the device packs (`ffseed_format.OffGrainError`). THIS JOB re-grains such a
row (`bars_regrain.regrained`: the write door's rounding) AND moves the holding repair's post-image to it in the same
transaction, so that repair's undo still finds what it wrote. The `zero` / `subpenny` rules are regrain's.

THE WRITE (both jobs): compare-and-set per row (only while it is exactly what was read; `basis`: one row that moved since
the plan takes the whole series back, `raced`); every holding repair's
post-image that equals the row read (wm_rewrite_undo, junction_repair_undo, split_repair_undo, split_heal_undo) moves to
the row written, in the same transaction; each row's pre / post image and the holders it moved in `wm_basis_undo`
(bars.db), same transaction; history_rev moved once per changed series; served caches dropped. `undo` puts back, once,
every logged row still exactly as written, and the holders' post-images with it.
WHEN. bars-api: the leader's settle loop, after `bars_regrain`. Worker: its nightly seed build, BEFORE the packs
(`ffseed._nightly`). Each tier repairs ITS OWN store. Quiet hours only (`bars_vendor_check._must_stop`), once per night
and mode, at most CAP rows, VENDOR_CAP vendor reads and BUDGET_S seconds a night, resumable (DATA_DIR/<job>.json). The
tickers the list file names under `first` are read before the rest (the known ones, in the first night). A ticker the
vendor gave no answer for is asked again after the rest (`unread` in the line; counted once, when it is settled), UNREAD_TRIES times in all;
UNREAD_IN_A_ROW of them one after the other end the night.
SWITCHES, on bars-api AND worker, read per night: BARS_WM_BASIS_REPAIR / BARS_REGRAIN_HELD = "dry" (DEFAULT: the same
scan, writes nothing, one line `[wm-basis] (dry) {...}` / `[regrain-held] (dry) {...}` per night) | "1" | "undo" | "0".
"""
from __future__ import annotations

import json
import logging
import math
import os
import sqlite3
import time
import zlib
from bisect import bisect_left, bisect_right
from datetime import date, datetime, timedelta
from typing import Callable, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

from api.services import listing_break

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
JOBS = ("basis", "held")
ENVS = {"basis": "BARS_WM_BASIS_REPAIR", "held": "BARS_REGRAIN_HELD"}
TAGS = {"basis": "wm-basis", "held": "regrain-held"}
TFS = ("W", "M")
BASIS_PCT = 1.0                   # a ratio this far from 1 (percent): another basis
ONE_RATIO = 0.005                 # ...the four price ratios within this (relative) of their median
VENDOR_TOL = 0.01                 # the daily's resample IS the vendor's period: four prices within this
CAP_DEFAULT = 50_000
VENDOR_CAP_DEFAULT = 600
BUDGET_S_DEFAULT = 600.0
BATCH = 2000
MARK_STEP = 0.005                 # `mark`: one step of a close, relative
GRAIN = 1e-4                      # the prices of a cheap row are this coarse
TOP = 20
UNREAD_IN_A_ROW = 3               # tickers the vendor did not answer for, one after the other: it is down, the night ends
UNREAD_TRIES = 3                  # ...and such a ticker is asked again at the end of the pass, this often in all
RESCAN_DAYS = 7                   # a finished `basis` pass (dry or 1) starts over after this many days
LIST_FILE = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "wm_second_source.json")
#: tickers whose daily was proven by hand where the vendor cannot prove it (module doc)
PROVEN_DAILY = {
    "BAM": "symbol reassigned 2022-12; the vendor's BAM before 2020-04 is not split-adjusted. Both stores' D agree on "
           "every session and bars-api's W equals its D resample (read 2026-12-19)",
}
#: the repairs whose undo compares a row with the post-image it logged: (table, its entry column)
HOLDERS = (("wm_rewrite_undo", "at_ms"), ("junction_repair_undo", "at_ms"), ("split_repair_undo", "at_ms"),
           ("split_heal_undo", "healed_at_ms"))
_UNDO_DDL = ("CREATE TABLE IF NOT EXISTS wm_basis_undo (ticker TEXT NOT NULL, tf TEXT NOT NULL, at_ms INTEGER NOT NULL, "
             "ts INTEGER NOT NULL, kind TEXT NOT NULL, o REAL, h REAL, l REAL, c REAL, v REAL, o2 REAL, h2 REAL, l2 REAL, "
             "c2 REAL, v2 INTEGER, holders TEXT, reverted INTEGER, PRIMARY KEY (ticker, tf, at_ms, ts)) WITHOUT ROWID")
_COUNTS = ("tickers", "candidates", "rows", "written", "raced", "held_moved", "daily-off", "no-vendor", "vendor-unread",
           "incomplete", "earlier-listing", "undone", "split_pending", "zero", "subpenny", "vendor_calls", "failed",
           "vendor-between", "list-changed", "listed", "scale", "held", "stretch", "refused",
           "wider", "ledger-unread")
_state: dict = {"basis": {"running": False, "ended": None}, "held": {"running": False, "ended": None}}


def mode(job: str = "basis") -> str:
    """"dry" (the default) | "on" | "undo" | "off"."""
    v = (os.environ.get("BARS_WM_BASIS_REPAIR", "dry") if job == "basis"
         else os.environ.get("BARS_REGRAIN_HELD", "dry")).strip().lower()
    return {"1": "on", "on": "on", "true": "on", "dry": "dry", "": "dry", "undo": "undo", "0": "off", "off": "off",
            "false": "off"}.get(v, "dry")


def _knob(name: str, default, cast):
    try:
        return max(cast(1), cast(os.environ.get(name) or default))
    except ValueError:
        return default


def cap() -> int:
    return _knob("BARS_WM_BASIS_CAP", CAP_DEFAULT, int)


def vendor_cap() -> int:
    return _knob("BARS_WM_BASIS_VENDOR_CAP", VENDOR_CAP_DEFAULT, int)


def budget_s() -> float:
    return _knob("BARS_WM_BASIS_BUDGET_S", BUDGET_S_DEFAULT, float)


def second_source() -> Optional[dict]:
    """{"first": [ticker], "hold": {ticker: YYYYMMDD}, "flip": [ticker], "tickers": {ticker: {tf: [first key, last key,
    [[key, `mark` of the daily's close], ...]]}}} of LIST_FILE, or None: it cannot be read, and without `hold` nothing may be written."""
    try:
        with open(LIST_FILE, encoding="utf-8") as f:
            d = json.load(f)
        return {"first": [str(x) for x in d["first"]], "hold": {str(k): int(v) for k, v in d["hold"].items()},
                "flip": [str(x) for x in d["flip"]], "tickers": dict(d["tickers"])}
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None


def _rule(job: str) -> str:
    """The rule a pass was made under: another list or another rule is another pass (the state file is not carried)."""
    if job != "basis":
        return ""
    return "own-daily-4:%08x" % zlib.crc32(json.dumps(second_source(), sort_keys=True).encode())


def _path(name: str) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), name)


# ---- the basis: what is wrong, and what proves it -----------------------------------------------------------------

def one_ratio(row, ref) -> Optional[float]:
    """k when the four prices of `row` sit at ONE ratio k to `ref`'s, k another basis (module doc); else None."""
    try:
        rs = sorted(float(a) / float(b) for a, b in zip(row[:4], ref[:4]))
    except (TypeError, ValueError, ZeroDivisionError):
        return None
    if len(rs) < 4 or rs[0] <= 0:
        return None
    k = (rs[1] + rs[2]) / 2.0
    if rs[-1] - rs[0] > ONE_RATIO * k or abs(k - 1.0) * 100.0 <= BASIS_PCT:
        return None
    return k


def near(a, b, tol: float = VENDOR_TOL) -> bool:
    try:
        return all(float(y) > 0 and abs(float(x) / float(y) - 1.0) <= tol for x, y in zip(a[:4], b[:4]))
    except (TypeError, ValueError):
        return False


def _stored(sym: str, tf: str) -> Dict[int, tuple]:
    """{key: (o, h, l, c, v)} AS STORED (no read door, no correction: the compare-and-set's own image)."""
    from api.services import bars_sqlite as bs
    return {int(r[0]): tuple(r[1:6]) for r in bs._conn().execute(
        "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? ORDER BY ts", (sym, tf)).fetchall()}


def resample(daily: Dict[int, tuple], tf: str) -> Dict[int, tuple]:
    """{period key: (o, h, l, c, v)} of a stored daily, by the store's own period keys (`bars_fetch._wm_key_of`)."""
    from api.services import bars_fetch as bf
    out: Dict[int, list] = {}
    for d in sorted(daily):
        o, h, l, c, v = daily[d]
        k = bf._wm_key_of(tf, d)
        cur = out.get(k)
        if cur is None:
            out[k] = [o, h, l, c, v or 0]
        else:
            cur[1], cur[2], cur[3], cur[4] = max(cur[1], h), min(cur[2], l), c, cur[4] + (v or 0)
    return {k: tuple(r) for k, r in out.items()}


def vendor_rows(sym: str, tf: str, lo: int, hi: int) -> Optional[Dict[int, tuple]]:
    """{period key: (o, h, l, c)}: the vendor's adjusted W / M aggregates of [lo, hi] (YYYYMMDD), or None (no answer)."""
    from api.services import bars_fetch as bf, reseal_backfill
    span = "week" if tf == "W" else "month"
    try:
        reseal_backfill._take()             # a vendor rate token
        data = bf._get_client().get_rest_json(f"/v2/aggs/ticker/{bf.to_polygon_symbol(sym)}/range/1/{span}/{_iso(lo)}/"
                                              f"{_iso(hi)}?adjusted=true&sort=asc&limit=50000", timeout=25.0)
        if data.get("next_url"):
            return None
        out = {}
        for b in data.get("results") or []:
            d = datetime.fromtimestamp(int(b["t"]) / 1000 + 43200, _ET).date()
            if tf == "W" and d.weekday() == 6:
                d += timedelta(days=1)       # the vendor's week opens on the Sunday: the store's is that ISO week
            out[bf._wm_key_of(tf, int(d.strftime("%Y%m%d")))] = (float(b["o"]), float(b["h"]), float(b["l"]),
                                                                 float(b["c"]))
        return out
    except Exception as e:  # noqa: BLE001 - no answer: the ticker's candidates are left
        _log.warning("[wm-basis] vendor read of %s %s: %s", sym, tf, type(e).__name__)
        return None


def _iso(key: int) -> str:
    s = str(int(key))
    return f"{s[:4]}-{s[4:6]}-{s[6:]}"


def _own_daily(sym: str) -> Dict[int, tuple]:
    """{YYYYMMDD: (o, h, l, c, v)}: the store's daily as members get it (the corrections ledger applied)."""
    from api.services import bars_corrections
    rows = [(t, *r) for t, r in _stored(sym, "D").items()]
    return {int(r[0]): tuple(r[1:6]) for r in bars_corrections.apply_rows(sym, "D", rows)
            if all(x is not None and float(x) > 0 for x in r[1:5])}


def _step(close) -> int:
    return round(math.log(float(close)) / MARK_STEP)


def _mark(sym: str, key: int, step: int) -> int:
    return zlib.crc32(f"{sym}|{int(key)}|{step}".encode())


def mark(sym: str, key: int, close) -> int:
    """A reviewed close as LIST_FILE holds it: a check word, not the price (the repo is public, the prices are licensed)."""
    return _mark(sym, key, _step(close))


def _listed(sym: str, entry, refs: Dict[int, tuple]) -> Optional[Tuple[int, int]]:
    """(first key, last key) a second source backs this store's daily over, or None: a reviewed close is not this daily's
    (more than 1.0 to 1.5% off)."""
    lo, hi, marks = entry
    if not marks or any(k not in refs or word not in {_mark(sym, k, _step(refs[k][3]) + j) for j in range(-2, 3)}
                        for k, word in marks):
        return None
    return int(lo), int(hi)


def _steps(rows: Dict[int, tuple], refs: Dict[int, tuple], line: List[int]) -> int:
    """How many scale steps a member sees along `line`: from one price to the next (open, close, next open, ...) the
    row's ratio to the daily's resample changes by more than VENDOR_TOL."""
    rs = [float(rows[k][i]) / float(refs[k][i]) for k in line for i in (0, 3)]
    return sum(abs(b / a - 1.0) > VENDOR_TOL for a, b in zip(rs, rs[1:]))


def _sides(line: List[int], at: Dict[int, float]) -> Dict[int, tuple]:
    """{key: (the scale of the nearest period of `at` before it, ...after it)}; `at`: the periods whose scale is known
    ({key: ratio}, 1.0 = the daily's own). A key of the line's end has None on that side."""
    out: Dict[int, list] = {k: [None, None] for k in line}
    for side, keys in ((0, line), (1, line[::-1])):
        cur = None
        for k in keys:
            out[k][side] = cur
            cur = at.get(k, cur)
    return {k: tuple(v) for k, v in out.items()}


def _beside(line: List[int], moved, loose: List[int]) -> bool:
    """Does a period of `loose` stand next to one of `moved`? (`loose`: the daily has no session of it, so nobody can say
    which scale it is on, and `_steps` does not see it.)"""
    return any(line[max(0, i - 1)] in moved or line[min(i, len(line) - 1)] in moved for i in (bisect_left(line, k) for k in loose))


def _same(a, b) -> bool:
    return bool(a and b) and abs(float(a) / float(b) - 1.0) <= VENDOR_TOL


def _one_candle(own, ref, k: float = 1.0) -> bool:
    """`own` (a row stored at scale `k`, divided by it) is `ref`: within VENDOR_TOL, or the grain its prices were stored at."""
    return all(abs(float(x) - float(y)) <= max(VENDOR_TOL * float(y), 1.5 * GRAIN / k) for x, y in zip(own[:4], ref[:4]))


def _wider(own, ref) -> bool:
    """The same open and close, and `ref` only reaches further: a session the row misses, or a bad print in the daily.
    What it reaches less, inside VENDOR_TOL, is no reason to write it (a row divided by its scale is rounded, too)."""
    return _same(own[0], ref[0]) and _same(own[3], ref[3]) and float(ref[1]) >= float(own[1]) * (1.0 - VENDOR_TOL) \
        and float(ref[2]) <= float(own[2]) * (1.0 + VENDOR_TOL)


def _with_the_stretch(row, ref, a: Optional[float], b: Optional[float], whole: bool) -> Tuple[Optional[float], Optional[tuple]]:
    """(the scale of the stretch this left row belongs to, or None: a print on the daily's own scale; the row to write, or
    None: it cannot be told). `a`, `b`: the scale before and after it (`_sides`); `whole`: the daily has every session.
    A whole period is the daily's resample, but never a wider one (`_wider`). One that misses a session keeps its own shape,
    divided by the scale, unless that IS the resample (a holiday the calendar does not know, a day without a trade)."""
    q = [float(x) / float(y) for x, y in zip(row[:4], ref[:4])]
    off = [x for x in (a, b) if x and not _same(x, 1.0)]
    if not off:
        return None, None
    if a and b and not _same(a, b):                              # between two scales: the junction's own candle?
        lo, hi = min(a, b) * (1.0 - VENDOR_TOL), max(a, b) * (1.0 + VENDOR_TOL)
        on = [x for x in off if any(_same(y, x) for y in q)]
        if on and all(_same(q[i], a) or _same(q[i], b) for i in (0, 3)) and all(lo <= y <= hi for y in q):
            return on[0], ref                                    # each price is the daily's, on the one scale or the other
        k = next((x for x in off if _same(q[3], x)), None)
        if k is None:
            return (on or off)[0] if on or len(off) == 2 else None, ref if whole else None
    else:
        k = off[0]
    by = q[3] if _same(q[3], k) else k
    own = tuple(float(x) / by for x in row[:4]) + (ref[4],)
    if _one_candle(own, ref, k) or (whole and not _wider(own, ref)):
        return k, ref
    if abs(math.log(q[3])) < abs(math.log(q[3] / k)):
        return k, None                                           # its close is on the daily's scale already
    return k, own


def plan_series(S: str, tf: str, stored: Dict[int, tuple], daily: Dict[int, tuple], vendor: Callable, entry: dict,
                keep: Optional[str] = None, cut: bool = False, reverted=frozenset()) -> Tuple[List[tuple], Dict[str, int], Optional[str]]:
    """([(key, stored, new)], counts, why the series is left whole or None) of one W / M series (module doc, ALL OR
    NOTHING). `keep`: why the ticker is not to be touched. `cut`: `daily` is only the current listing's."""
    from api.services import bars_fetch as bf, bars_sqlite as bs
    counts: Dict[str, int] = {}

    def n(k, by=1):
        if by:
            counts[k] = counts.get(k, 0) + by
    refs, days = resample(daily, tf), sorted(daily)
    first, last = days[0], days[-1]
    k0, k1 = bf._wm_key_of(tf, first), bf._wm_key_of(tf, last)
    older = min(stored) < k0
    if cut:
        n("earlier-listing", sum(k < k0 or (k == k0 and older) for k in stored))
    line = [k for k in sorted(stored) if k in refs and k0 <= k <= k1 and not (k == k0 and older)
            and all(x is not None and float(x) > 0 for x in stored[k][:4])]
    ratio = {k: one_ratio(stored[k], refs[k]) for k in line if k < k1 and not near(stored[k], refs[k])}
    scaled = sum(r is not None for r in ratio.values())
    if not ratio:
        return [], counts, None
    if keep:
        n("held", len(ratio))
        return [], counts, keep if scaled else None
    span_ok = _listed(S, entry[tf], refs) if tf in entry else None
    if scaled and span_ok is None and S not in PROVEN_DAILY:     # which side is right, the row or the daily, needs a review
        n("list-changed", int(tf in entry))
        return [], counts, "list-changed" if tf in entry else "unreviewed"
    whole = {}
    for key in ratio:
        start, end = bf._wm_period_start(tf, key), bf._wm_period_end_ymd(tf, key)
        span = [(d,) for d in days[bisect_left(days, start):bisect_right(days, end)]]
        whole[key] = bf._wm_period_rows_complete(tf, key, span, last, first if key == k0 else None)
    why = {k: "undone" for k in ratio if k in reverted}
    #: four prices at ONE ratio to the resample: the daily has the whole candle, whatever the calendar says of its days
    why.update({k: "incomplete" for k, r in ratio.items() if r is None and not whole[k] and k not in why})
    cands = [k for k in line if k in ratio and k not in why]
    n("candidates", len(cands))
    V: Optional[Dict[int, tuple]] = {}
    if cands and S not in PROVEN_DAILY:
        n("vendor_calls")
        ask = line[max(0, line.index(min(ratio)) - 1)]           # (one period more: where the vendor's series begins)
        V = vendor(S, tf, bf._wm_period_start(tf, ask), bf._wm_period_end_ymd(tf, max(ratio)))
        if V is None:
            n("vendor-unread", len(cands))
            return [], counts, "vendor-unread" if scaled else None
        begins = min(V) if V and min(V) > ask else None          # (its first period may hold a part of the sessions)
    else:
        begins = None

    def listed(key):
        return bool(span_ok and span_ok[0] <= key <= span_ok[1])

    def backed(key, k=None):
        """The daily's SCALE is proven in this period: the vendor closes it there (or where the row on scale `k` closes:
        a last session the daily misses), or the list where it has no row."""
        v = V.get(key)
        if S in PROVEN_DAILY or v is None:
            return S in PROVEN_DAILY or listed(key)
        return (_same(v[3], refs[key][3]) or bool(k) and _same(v[3], float(stored[key][3]) / k)) \
            and (key != begins or listed(key))
    plan: Dict[int, tuple] = {}
    for key in cands:
        row, ref, v = stored[key], refs[key], V.get(key)
        if ratio[key] and (S in PROVEN_DAILY or (v is None or key == begins) and listed(key) and backed(key)):
            n("listed", int(S not in PROVEN_DAILY))
        elif v is None:
            why[key] = "no-vendor"
            continue
        elif not near(ref, v):
            why[key] = "daily-off"
            continue
        elif near(row, v):
            why[key] = "vendor-between"
            continue
        elif ratio[key] is None and _wider([float(x) * float(ref[3]) / float(row[3]) for x in row[:4]], ref):
            why[key] = "wider"
            continue
        plan[key] = ref
    # THE STRETCH: a period left so far that lies in a stretch of mended ones, or at its end, goes with it
    at = {k: 1.0 for k in line if k not in ratio}
    at.update({k: ratio[k] for k in plan if ratio[k]})
    stays = None
    for key, (a, b) in _sides(line, at).items():
        if key not in why:
            continue
        ref, v = refs[key], V.get(key)
        k, new = _with_the_stretch(stored[key], ref, a, b, whole[key] or bool(v) and near(ref, v))
        if k is None and ratio[key] is None:
            continue                                             # a print on the daily's scale: left as it is
        if new is None or why[key] == "undone" or not backed(key, k):
            stays = stays or why[key]
            continue
        plan[key] = new
        n("stretch")
        del why[key]
    for x in why.values():
        n(x)
    out = []
    for key in sorted(plan):
        new = tuple(bs.stored_image(dict(zip("ohlcv", plan[key]))))
        if not all(x is not None and float(x) > 0 for x in new[:4]):
            n("zero")
            stays = stays or "zero"
            continue
        out.append((key, stored[key], new))
    if not out:
        return [], counts, stays
    if stays is None:
        after = {**stored, **{k: new for k, _old, new in out}}
        if _steps(after, refs, line) > _steps(stored, refs, line):
            stays = "would-jump"
        elif not cut and older and not _same(ratio.get(line[0]) or 1.0, 1.0):
            stays = "before-daily"                               # older rows than the daily, on the scale it leaves
        elif _beside(line, {k for k, old, new in out if not _same(old[3], new[3])}, [k for k in stored if k0 < k < k1 and k not in refs]):
            stays = "no-days"
    if stays:
        n("refused", len(out))
        return [], counts, stays
    n("scale", sum(ratio[k] is not None for k, _o, _n in out))
    n("rows", len(out))
    return out, counts, None


def plan_basis(sym: str, vendor: Callable = vendor_rows, lists: Optional[dict] = None,
               left: Optional[dict] = None) -> Tuple[Dict[str, List[tuple]], dict]:
    """({tf: [(key, stored, new)]}, counts) of one ticker (module doc, WHAT). READ ONLY but for the vendor's reads.
    `lists`: `second_source()`, read here when not given. `left`: filled with {tf: why} of a series left whole."""
    from api.services import bars_fetch as bf
    S = sym.upper()
    counts: Dict[str, int] = {}
    out: Dict[str, List[tuple]] = {}
    lists = second_source() if lists is None else lists
    if lists is None:
        return out, {"failed": 1}
    from api.services import bars_rebuild, wm_from_daily
    if wm_from_daily.ledger(S) is None:
        return out, {"ledger-unread": 1}
    keep = "held" if S in lists["hold"] else "flips" if S in lists["flip"] else "rebuilt" if bars_rebuild.active(S) else None
    daily = _own_daily(S)
    if not daily:
        return out, counts
    days = sorted(daily)
    cut = listing_break.start_index(days, [daily[d][3] for d in days])
    if cut:                                    # a reused symbol: only its CURRENT listing (module doc)
        daily = {d: daily[d] for d in days[cut:]}
    for tf in TFS:
        stored = _stored(S, tf)
        if not stored:
            continue
        rows, got, why = plan_series(S, tf, stored, daily, vendor, lists["tickers"].get(S) or {},
                                     keep, bool(cut), bf._wm_reverted_keys(S, tf))
        for k, v in got.items():
            counts[k] = counts.get(k, 0) + v
        if rows:
            out[tf] = rows
        if why and left is not None:
            left[tf] = why
    return out, counts


# ---- the held re-grain ----------------------------------------------------------------------------------------------

def plan_held(sym: str) -> Tuple[Dict[str, List[tuple]], dict]:
    """({tf: [(ts, stored, at the grain)]}, counts): the rows past the grain that `bars_regrain` leaves as repair_held."""
    from api.services import bars_regrain as rg, bars_sqlite as bs
    S = sym.upper()
    counts: Dict[str, int] = {}
    out: Dict[str, List[tuple]] = {}
    c = bs._conn()
    for tf in rg.TFS:
        rows = [r for r in c.execute(rg._candidates_sql(), (S, str(tf))).fetchall() if bs.off_grain(*r[1:6])]
        if not rows:
            continue
        held = rg._held_keys(c, S, tf)
        todo = []
        for r in rows:
            if int(r[0]) not in held:
                continue                    # bars_regrain's own
            new = rg.regrained(tuple(r[1:6]))
            if any(x is not None and float(x) > 0 and not float(y) > 0 for x, y in zip(r[1:5], new[:4])):
                counts["zero"] = counts.get("zero", 0) + 1
                continue
            if any(x is not None and float(x) < rg.SUBPENNY for x in r[1:5]):
                counts["subpenny"] = counts.get("subpenny", 0) + 1
                continue
            todo.append((int(r[0]), tuple(r[1:6]), new))
        if todo:
            out[str(tf)] = todo
            counts["candidates"] = counts.get("candidates", 0) + len(todo)
            counts["rows"] = counts.get("rows", 0) + len(todo)
    return out, counts


# ---- the write and its undo ---------------------------------------------------------------------------------------

def _carry(c, sym: str, tf: str, ts: int, old: tuple, new: tuple) -> list:
    """Every holding repair's post-image of (sym, tf, ts) that IS `old` becomes `new`. [[table, entry], ...]."""
    out = []
    for table, at in HOLDERS:
        try:
            ats = [r[0] for r in c.execute(
                f"SELECT {at} FROM {table} WHERE ticker=? AND tf=? AND ts=? AND o2 IS ? AND h2 IS ? AND l2 IS ? "
                "AND c2 IS ? AND v2 IS ?", (sym, tf, int(ts), *old)).fetchall()]
        except sqlite3.OperationalError:
            continue                        # (no such table here: nothing it holds)
        for a in ats:
            c.execute(f"UPDATE {table} SET o2=?, h2=?, l2=?, c2=?, v2=? WHERE ticker=? AND tf=? AND ts=? AND {at}=?",
                      (*new, sym, tf, int(ts), a))
            out.append([table, a])
    return out


def _put_back(c, sym: str, tf: str, ts: int, holders: list, now: tuple, was: tuple) -> None:
    for table, a in holders:
        at = dict(HOLDERS).get(table)
        if at is None:
            continue
        try:
            c.execute(f"UPDATE {table} SET o2=?, h2=?, l2=?, c2=?, v2=? WHERE ticker=? AND tf=? AND ts=? AND {at}=? "
                      "AND o2 IS ? AND h2 IS ? AND l2 IS ? AND c2 IS ? AND v2 IS ?", (*was, sym, tf, int(ts), a, *now))
        except sqlite3.OperationalError:
            pass


def _parts(tf: str, rows: list) -> List[list]:
    """BATCH rows a transaction. A W / M series (3,400 rows at most since 1962) is always ONE: its history is announced
    with the rows, so a restart between two parts can never leave the older part unannounced (a device would keep it)."""
    size = max(BATCH, len(rows)) if tf in TFS else BATCH
    return [rows[i:i + size] for i in range(0, len(rows), size)]


def apply_series(sym: str, tf: str, rows: List[tuple], kind: str, at_ms: Optional[int] = None) -> Tuple[int, int, int]:
    """Write `rows` ([(ts, old, new)]): compare-and-set, the holders' post-images carried, logged (module doc), in
    `_parts`, history_rev moved once for the series. `basis`: all of it or nothing. (written, raced, holder post-images
    moved)."""
    from api.services import bars_sqlite as bs
    sym, tf = sym.upper(), str(tf)
    at_ms = int(at_ms if at_ms is not None else time.time() * 1000)
    parts = _parts(tf, rows)
    acc: dict = {}
    written = moved_n = 0
    for part in parts:
        with bs._WRITE_LOCK:
            c = bs._conn()
            if c.in_transaction:
                c.commit()
                bs._committed(c)
            c.execute("BEGIN IMMEDIATE")
            try:
                c.execute(_UNDO_DDL)
                done = []
                for t, old, new in part:
                    if not c.execute("UPDATE ohlcv SET o=?, h=?, l=?, c=?, v=? WHERE ticker=? AND tf=? AND ts=? "
                                     "AND o IS ? AND h IS ? AND l IS ? AND c IS ? AND v IS ?",
                                     (*new, sym, tf, int(t), *old)).rowcount:
                        if kind == "basis":
                            c.rollback()                   # (a W / M series is one part: nothing of it is written)
                            bs._rolled_back(c)
                            return 0, len(rows), 0
                        continue
                    holders = _carry(c, sym, tf, int(t), old, new)
                    moved_n += len(holders)
                    c.execute("INSERT OR REPLACE INTO wm_basis_undo VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)",
                              (sym, tf, at_ms, int(t), kind, *old, *new, json.dumps(holders)))
                    done.append(int(t))
                if done:
                    lo = min(done)
                    if len(parts) == 1:
                        bs.bump_series_revs(c, [(sym, tf)], history=True, changed_from=lo)
                    else:                                  # rev only: the history moves once, after the last part
                        bs.bump_series_revs(c, [(sym, tf)])
                        acc["hist"] = bs._min_merge(acc.get("hist") or {}, {(sym, tf): lo})
                c.commit()
                bs._committed(c)
            except BaseException:
                c.rollback()
                bs._rolled_back(c)
                raise
        if done:
            bs._track(((sym, tf),))
        written += len(done)
    if acc.get("hist"):
        bs.bump_history_once(acc)
    return written, len(rows) - written, moved_n


def undo(kind: Optional[str] = None, kept: Optional[list] = None) -> int:
    """Put back every logged row (of `kind`, or all) still exactly as written, and the holders' post-images. How many.
    `kept`: filled with the (ticker, tf, key) of a row somebody changed since, which stays as it is."""
    from api.services import bars_sqlite as bs
    from api.services import intraday_split_heal as ish
    try:
        logged = bs._conn().execute(
            "SELECT ticker, tf, at_ms, ts, o, h, l, c, v, o2, h2, l2, c2, v2, holders FROM wm_basis_undo "
            "WHERE reverted IS NULL" + (" AND kind=?" if kind else "") + " ORDER BY ticker, tf, at_ms DESC, ts",
            (kind,) if kind else ()).fetchall()
    except sqlite3.OperationalError:
        return 0
    by: Dict[tuple, list] = {}
    for r in logged:
        by.setdefault((r[0], r[1]), []).append(r)
    n = 0
    for (sym, tf), rs in by.items():
        parts = _parts(tf, rs)
        acc: dict = {}
        open_: Dict[int, bool] = {}                   # (a row two passes wrote: what counts is the oldest image)
        for part in parts:
            with bs._WRITE_LOCK:
                c = bs._conn()
                if c.in_transaction:
                    c.commit()
                    bs._committed(c)
                c.execute("BEGIN IMMEDIATE")
                try:
                    back = []
                    for r in part:
                        if c.execute("UPDATE ohlcv SET o=?, h=?, l=?, c=?, v=? WHERE ticker=? AND tf=? AND ts=? "
                                     "AND o IS ? AND h IS ? AND l IS ? AND c IS ? AND v IS ?",
                                     (*r[4:9], sym, tf, r[3], *r[9:14])).rowcount:
                            open_[int(r[3])] = False
                            _put_back(c, sym, tf, r[3], json.loads(r[14] or "[]"), tuple(r[9:14]), tuple(r[4:9]))
                            back.append(int(r[3]))
                        else:
                            open_[int(r[3])] = True
                    c.executemany("UPDATE wm_basis_undo SET reverted=1 WHERE ticker=? AND tf=? AND at_ms=? AND ts=?",
                                  [(sym, tf, r[2], r[3]) for r in part])
                    if back:
                        lo = min(back)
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
            if back:
                bs._track(((sym, tf),))
            n += len(back)
        if acc.get("hist"):
            bs.bump_history_once(acc)
        if kept is not None:
            kept.extend((sym, tf, k) for k, x in sorted(open_.items()) if x)
        ish._invalidate_served_caches(sym, [tf])
    return n


# ---- the night ------------------------------------------------------------------------------------------------------

def _state_file(job: str) -> str:
    return _path("wm_basis_repair.json" if job == "basis" else "regrain_held.json")


def _load_state(job: str) -> dict:
    try:
        with open(_state_file(job), encoding="utf-8") as f:
            s = json.load(f)
        return s if isinstance(s, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_state(job: str, s: dict) -> None:
    p = _state_file(job)
    tmp = f"{p}.tmp.{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(s, f, sort_keys=True)
    os.replace(tmp, p)


def _stale(job: str, st: dict, night: int) -> bool:
    """Is a finished `basis` pass RESCAN_DAYS old (module doc)? Never an undo."""
    if job != "basis" or not st.get("done") or st.get("mode") not in ("dry", "on"):
        return False
    a, b = (datetime.strptime(str(int(x)), "%Y%m%d").date() for x in (st.get("last_night") or night, night))
    return (b - a).days >= RESCAN_DAYS


def _owed(job: str, night: int) -> bool:
    if job == "basis" and second_source() is None:
        return False                           # (never on a guess; tests/test_wm_basis_repair.py reads the shipped file)
    st = _load_state(job)
    if st.get("mode") != mode(job) or (st.get("rule") or "") != _rule(job):
        return True
    return st.get("last_night") != int(night) and (not st.get("done") or _stale(job, st, night))


def due(now: datetime, job: str = "basis") -> Optional[int]:
    """bars-api: the settled day to run `job` for, or None (the leader's settle done, quiet hours, owed)."""
    from api.services import bars_live_store as bls, bars_night_fill as fill, bars_vendor_check as vc
    night = int(bls._settle.get("done_ymd") or 0)
    if mode(job) == "off" or not (night and bls.SETTLE_ENABLED and bls.enabled()) or bls._settle.get("running") \
            or vc._must_stop(now) or fill.due(now) is not None:
        return None
    return night if _owed(job, night) else None


def skip_reason(now: datetime) -> Optional[str]:
    """Why a nightly pass must not run at `now` (`bars_vendor_check._must_stop`, in words), or None: it may."""
    from api.services import bars_live_store as bls, bars_night_fill as fill, bars_vendor_check as vc
    if not vc._must_stop(now):
        return None
    d = now.astimezone(_ET)
    if 4 * 60 <= d.hour * 60 + d.minute < 20 * 60 or not fill._quiet_hours(now):
        return f"{d:%H:%M:%S} ET is outside the quiet hours"
    if bls._settle_due(now):
        return "the day's settle is due and not done in this process"
    busy = bls._reheal_busy()
    return f"{busy} is running" if busy else "the night fill or the split check is busy"


def before_build(asof: date, now: Optional[datetime] = None, clock: Optional[Callable[[], datetime]] = None) -> dict:
    """The worker: both jobs' share of the night before its packs are built (`ffseed._nightly`). Never raises. A job that
    is armed and does not run says why, once a build (2026-12-29: on a normal night the build began 14 s before the quiet
    hours, every pass was skipped, and no line said so)."""
    out = {}
    for job in JOBS:
        try:
            if mode(job) == "off":
                continue
            night = int(asof.strftime("%Y%m%d"))
            why = skip_reason(now or datetime.now(_ET))
            if why is None and job == "basis" and second_source() is None:
                why = "the reviewed list cannot be read"
            if why is None and not _owed(job, night):
                why = "nothing is owed (the pass is done, or this night's share is)"
            if why:
                _log.warning("[%s] (%s) not run before the build of %s: %s", TAGS[job], mode(job), night, why)
                continue
            out[job] = run(night, job=job, tier="worker", clock=clock)
        except Exception as e:  # noqa: BLE001 - the packs are built whatever happened here
            _log.warning("[%s] the worker's pass failed (the packs are built as the store is): %s", TAGS[job],
                         type(e).__name__)
    return out


def _top(top: list, sym: str, tf: str, rows: List[tuple]) -> list:
    for t, old, new in rows:
        try:
            pct = max(abs(float(b) / float(a) - 1.0) * 100.0 for a, b in zip(old[:4], new[:4]) if a)
        except (TypeError, ValueError):
            pct = 0.0
        top.append({"sym": sym, "tf": tf, "ts": int(t), "old": list(old), "new": list(new), "pct": round(pct, 4)})
    return sorted(top, key=lambda x: (-x["pct"], x["sym"], x["tf"], x["ts"]))[:TOP]


def _tickers(job: str, after: str) -> List[str]:
    from api.services import bars_regrain, bars_sqlite
    if job == "held":
        return bars_regrain._tickers(after)
    return [t for (t,) in bars_sqlite._conn().execute(
        "SELECT DISTINCT ticker FROM series_meta WHERE tf IN ('W', 'M') AND ticker>? ORDER BY ticker",
        (str(after or ""),)).fetchall()]


def run(night: int, *, job: str = "basis", clock: Optional[Callable[[], datetime]] = None, tier: str = "bars-api",
        symbols: Optional[List[str]] = None, vendor: Callable = vendor_rows) -> dict:
    """One night's share of `job`, from the saved cursor (module doc)."""
    from api.services import bars_api_roles, bars_live_store as bls, bars_regrain, bars_vendor_check as vc
    from api.services import intraday_split_heal as ish, split_auto
    how, tag = mode(job), TAGS[job]
    if how == "off":
        return {"refused": f"{ENVS[job]} is off"}
    bars_api_roles.leader_only(tag)
    lists = second_source() if job == "basis" else {}
    if lists is None:
        return {"refused": "the reviewed list cannot be read"}
    clock = clock or (lambda: datetime.now(_ET))
    st = _load_state(job)
    if st.get("mode") != how or (st.get("rule") or "") != _rule(job) or _stale(job, st, night):
        st = {"mode": how, "rule": _rule(job), "first": 0, "cursor": "", "done": False, "nights": 0, "counts": {},
              "per_tf": {}, "top": [], "named": {}, "left": {}, "wide": []}
    st["nights"] = int(st.get("nights") or 0) + 1
    st["last_night"] = int(night)
    total = {k: int((st.get("counts") or {}).get(k, 0)) for k in _COUNTS}
    per_tf = dict(st.get("per_tf") or {})
    named = dict(st.get("named") or {})
    left, wide = dict(st.get("left") or {}), list(st.get("wide") or [])
    tonight = {k: 0 for k in _COUNTS}
    top = list(st.get("top") or [])
    unread = dict(st.get("unread") or {})
    t0, ended, fails = time.monotonic(), "done", 0
    _state[job].update(running=True, ended=None)
    try:
        if how == "undo":
            kept: list = []
            tonight["written"] = total["written"] = undo(job, kept)
            tonight["raced"] = total["raced"] = len(kept)            # (changed by somebody since: not put back)
        else:
            pending = bars_regrain._split_pending()
            if pending is None:
                ended, todo, ahead, walk = "the split check's record is unreadable", [], [], 0
            else:
                todo = [s for s in symbols if s > (st.get("cursor") or "")] if symbols is not None \
                    else _tickers(job, st.get("cursor") or "")
                known = lists.get("first") or [] if symbols is None else []
                ahead = known[int(st.get("first") or 0):]
                todo = ahead + [s for s in todo if s not in set(known)]
                walk = len(todo)
                todo += sorted(unread)                 # (grows below: the unread are asked again after the rest)
            for i, sym in enumerate(todo):
                if vc._must_stop(clock()) or (tier == "bars-api" and bls._settle.get("running")):
                    ended = "out of time"
                    break
                if time.monotonic() - t0 >= budget_s():
                    ended = "tonight's seconds are spent"
                    break
                if tonight["rows"] >= cap():
                    ended = "tonight's rows are spent"
                    break
                if tonight["vendor_calls"] >= vendor_cap():
                    ended = "tonight's vendor reads are spent"
                    break
                busy = time.thread_time()
                got, asked, again = {"tickers": 1}, 0, False
                try:
                    if split_auto._norm(sym) in pending:
                        got["split_pending"] = 1
                    else:
                        why: Dict[str, str] = {}
                        plan, counts = plan_basis(sym, vendor, lists, why) if job == "basis" else plan_held(sym)
                        for tf in TFS:
                            left.pop(f"{sym}:{tf}", None)
                        left.update({f"{sym}:{tf}": x for tf, x in why.items()})
                        asked = counts.get("vendor_calls", 0)
                        again = bool(counts.get("vendor-unread") or counts.get("ledger-unread"))
                        if again and unread.get(sym, 0) + 1 < UNREAD_TRIES:
                            plan, counts, got = {}, {"vendor_calls": asked}, {}      # (counted once, when it is settled)
                        got.update({k: got.get(k, 0) + v for k, v in counts.items()})
                        if counts.get("wider") and sym not in wide:
                            wide.append(sym)
                        changed = []
                        for tf, rows in plan.items():
                            per_tf[tf] = per_tf.get(tf, 0) + len(rows)
                            top = _top(top, sym, tf, rows)
                            if len(named) < 200:
                                named[f"{sym}:{tf}"] = len(rows)
                            if how == "on":
                                w, r, m = apply_series(sym, tf, rows, job)
                                got["written"] = got.get("written", 0) + w
                                got["raced"] = got.get("raced", 0) + r
                                got["held_moved"] = got.get("held_moved", 0) + m
                                if w:
                                    changed.append(tf)
                            else:
                                got["held_moved"] = got.get("held_moved", 0) + _holders_of(sym, tf, rows)
                        if changed:
                            ish._invalidate_served_caches(sym, changed)
                except Exception as e:  # noqa: BLE001 - one ticker's failure leaves its other rows as they are
                    got["failed"] = 1
                    _log.info("[%s] %s: %s", tag, sym, type(e).__name__)
                for k, v in got.items():
                    if k in tonight:
                        tonight[k] += v
                        total[k] += v
                if again:
                    fails += 1
                    unread[sym] = unread.get(sym, 0) + 1
                    if unread[sym] >= UNREAD_TRIES:
                        del unread[sym]
                    elif i < walk:
                        todo.append(sym)
                else:
                    unread.pop(sym, None)
                    fails = 0 if asked else fails
                if i < walk:
                    st.update({"first": int(st.get("first") or 0) + 1} if i < len(ahead) else {"cursor": sym})
                st.update(counts=total, per_tf=per_tf, top=top, named=named, left=left, wide=wide, unread=unread)
                _save_state(job, st)
                if fails >= UNREAD_IN_A_ROW:
                    ended = f"{fails} tickers in a row unread (the vendor, or the corrections ledger)"
                    break
                time.sleep(vc.REST * (time.thread_time() - busy))
        if ended == "done" and not unread:
            st["done"] = True
        st.update(counts=total, per_tf=per_tf, top=top, named=named, left=left, wide=wide)
        _save_state(job, st)
    finally:
        _state[job].update(running=False, ended=ended)
    by_why: Dict[str, list] = {}
    for k in sorted(left):
        by_why.setdefault(left[k], []).append(k)
    res = {"mode": how, "job": job, "tier": tier, "night": int(night), "ended": ended, "done": bool(st.get("done")),
           "cursor": st.get("cursor"), "tonight": tonight, "total": total, "per_tf": per_tf, "named": named, "top": top,
           "wider": wide, "left": by_why, "left_series": {k: len(v) for k, v in by_why.items()},
           "unread": sorted(unread), "seconds": round(time.monotonic() - t0, 1)}
    _log.warning("[%s]%s %s", tag, "" if how == "on" else f" ({how})", json.dumps(res, sort_keys=True))
    return res


def _holders_of(sym: str, tf: str, rows: List[tuple]) -> int:
    """(dry) how many holding post-images a write of `rows` would move. READ ONLY."""
    from api.services import bars_sqlite as bs
    c, n = bs._conn(), 0
    for t, old, _new in rows:
        for table, _at in HOLDERS:
            try:
                n += c.execute(f"SELECT COUNT(*) FROM {table} WHERE ticker=? AND tf=? AND ts=? AND o2 IS ? AND h2 IS ? "
                               "AND l2 IS ? AND c2 IS ? AND v2 IS ?", (sym.upper(), tf, int(t), *old)).fetchone()[0]
            except sqlite3.OperationalError:
                pass
    return n


def status() -> dict:
    return {job: {"mode": mode(job), **_state[job], "pass": _load_state(job)} for job in JOBS} | {
        "cap": cap(), "vendor_cap": vendor_cap(), "budget_s": budget_s()}
