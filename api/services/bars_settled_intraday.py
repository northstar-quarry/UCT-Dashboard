"""A SETTLED 15m / 30m / 60m BUCKET STOPS BEING SHORT (2026-12-24, CLEAN1222 class D). ONE SWITCH: BARS_SETTLED_INTRADAY.

WHY. bars-api stores a 15m bar (and the 30m / 60m above it) captured while it was still forming, and keeps it short until
the 20:30 ET settle. Measured read-only on production 2026-12-24 ~15:43 ET, bars-api's own store against its own 5m and
the vendor's REST 15m:
  VCSH 15m 09:45  stored v 123,542 h 77.135 c 77.1241   its 5m: v 157,149 h 77.14 c 77.13   vendor v 157,150 h 77.14
  IVV  15m 09:45  stored v  34,863 h 741.45             its 5m: v  90,299 h 741.70           vendor v  90,300 h 741.70
  GMEU 15m 10:45  stored v   4,906 l 6.125              its 5m: v  25,397 l 6.115            vendor = its 5m
  BBAI 15m 10:15  stored v 668,605 h 1.66               its 5m: v 1,183,624 h 1.67           vendor = its 5m
  BW   15m 10:30  stored v 108,280 l 4.75               its 5m: v 235,031 l 4.715            vendor = its 5m
In each case the short row is the NEWEST stored 15m: the last write of that series was a read (or a fetch) inside the
bucket, and nothing rewrote the bucket after it closed (the read path re-derives only from a tier's newest stored bucket
on a later READ; the derive hook plans nothing, because no 5m write lands after the bucket closes).

THE RULE (this module, one thread on bars-api's leader). At every 15m boundary E, once the stream PROVES the 5m complete
through E (`bars_live_store.proven_through_s`, read ONCE a boundary: past the grace it is the market's watermark for every
covered ticker) and E + BARS_SETTLED_INTRADAY_GRACE_S (150 s: off the minute edge; the AM minute E+60..E+120 lands about
E+121) has passed:
  * CANDIDATES (one statement per timeframe per CHUNK tickers, returning only the short ones): a covered ticker whose
    NEWEST stored 15m / 30m / 60m that has closed by E (today, from 04:00 ET) is short of its stored 5m (EVERY timeframe
    against the 5m, so a short child under a full-looking parent is found too). Each row spans its REAL bucket
    (`bars_fetch._bucket_end`: the 60m's 30-minute 09:00 stub and its half bar at the close, 15:30 or 12:30 on a half
    day; a fixed hour would make every ticker look short at 10:00 / 10:15 and 16:30 / 16:45). The newest one, not only
    the bucket ending at E: a boundary missed for any reason (a conflict, the cap, a failed read, a restart, an epoch
    reset) is recovered at the next one, idempotently (`recovered`). A ticker whose every planned row was REFUSED is
    held for the rest of the ET day while its candidate rows and their 5m (v / h / l and the 5m's sum / max / min) stay
    the same (`held`), but only when every refusal is one that signature decides (HOLDS; `basis` on a row of it, whose
    open and first 5m open it holds; `spike_rth` / `spike_base` on a row of it once its bucket ended DERIVE_NEAR_S
    before the boundary, when the neighbours have all arrived: SETTLES). Any other refusal is planned again at each
    boundary (`replanned`; later 5m can un-isolate a breakout).
    A recovered row more than MUTABLE_WINDOW_S behind its series' tail is held history: writing it moves `history_rev`,
    and devices re-read that series' window (bounded by the candidates).
  * THE PLAN of a candidate: its target 15m slots (E-15 min and the start of each newest short row), and the 30m / 60m
    above each target that have ENDED by E. Every 15m slot under those parents is judged against its own 5m too, so a parent is built from the 15m AS
    THIS PLAN REBUILDS THEM (a short earlier child is rebuilt and written in the same plan); a slot the store does not hold
    is made of its 5m for the parent (`from_5m`) and never inserted (the read path owns the series' tail). A parent over
    a child refused below as short or suspect (any reason but `same` / `no_growth` / `base_short` / `narrow`, STANDS,
    whose stored row stands and is the parent's child) is not written (`child_refused`).
  * A ROW IS WRITTEN only when all of these hold (each refusal counted per timeframe): the store holds it (`absent`) and it
    is readable (`invalid`); the 5m series does not start inside it (`head`); not a half day's 13:00-16:00 (`halfday`);
    not a 15m the spike repair changed (`spike`); the same open (`basis`); it only GROWS: more shares than stored beyond
    the rounding (`no_growth`, DERIVE_VOL_TOL_PER_MIN a minute), never fewer (`base_short`, `bars_fetch._derive_volume`);
    a high / low only WIDENED toward the base, never narrowed (`narrow`, either session); a widened extreme is not ONE
    isolated base row (`spike_rth`, regular session: the extended hours' isolated-outlier test `bars_fetch._derive_isolated`
    against the base rows within DERIVE_NEAR_S and the stored bar: the EET 60m 2026-07-14 10:30 35.76 -> 107.06 kind).
    EXTENDED HOURS: the derive rule's own guard (`bars_fetch._derive_guard`); where it would keep a stored extreme the base
    widens or narrows (`thin_widen` / `thin_narrow`) the row is REFUSED WHOLE: the stored range of a partial capture is the
    incomplete one, and a full-volume bar narrower than its own 5m would look settled and stay wrong.
  * ⛔ THE REGULAR-HOURS THIN GUARD (c) OF THE DERIVE RULE (`bars_fetch._derive_rth_thin`, BARS_DERIVE_RTH_THIN_VOL) IS NOT
    APPLIED HERE, by choice: it exists because a rebuild could replace a vendor bar with a base that is missing prints or
    holds a stray one; here the write only ever GROWS the stored bar toward a base the stream proved complete, and GMEU
    (25k shares) is one of the measured class-D rows it would refuse. Exposure: every planned regular-hours row the derive
    rule would refuse is counted `thin_rth` (`notes`, dry and on), so the owner reads it before and after arming.
THE WRITE, per ticker, right after its own read: give way to a live push in flight, read, plan, write compare-and-set on
the 5m / 15m / 30m / 60m series revs read with the plan (`bars_fetch._apply_rederive`, the 15m first, each row undo-logged
first to <DATA_DIR>/bars_settled_intraday_log-<ET yyyymmdd>.jsonl under its OWN cap BARS_SETTLED_INTRADAY_LOG_MAX_MB
(64 a day); full: `log_full`, an ERROR line, nothing more that boundary). A conflict (a push moved a series between the
read and the write) re-reads and re-plans the ticker, up to `bars_fetch.DERIVE_CAS_TRIES` (`conflicts`; still failing:
`lost`, recovered at the next boundary by the newest-15m candidates). Dry runs the same check without writing:
`would_conflict`. Paced by its OWN rate (BARS_SETTLED_INTRADAY_WRITE_RATE rows a minute, 3000), taken before the read.

THE SWITCH, read per pass: BARS_SETTLED_INTRADAY = "0" (default: off; no thread is started, nothing is read or written) |
"dry" (plans and logs `[settled-intraday] (dry)` per boundary, writes nothing; a row it does not write is planned again
at the next boundary, counted `again`) | "1". Independent of BARS_DERIVE_FROM_BASE and its peer clamp.
UNDO: set BARS_SETTLED_INTRADAY=0 and restart bars-api FIRST (a running thread appends to the log), then in quiet hours
`bars_derive_backfill.undo(bars_settled_intraday.log_path(<yyyymmdd>))` for each day to put back.
CPU: its own thread (`bars_cpu_pin.background_thread`: off the serving CPU); at most BARS_SETTLED_INTRADAY_MAX_PLAN (2000)
tickers planned a boundary, the cap ROTATING through the candidates (`capped`); REST_S between statements. A boundary
older than LAG_MAX_S is not run (its rows are recovered by the newest-15m candidates, or the settle).
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from datetime import datetime

from api.services import bars_fetch as bf

_log = logging.getLogger(__name__)

ENV = "BARS_SETTLED_INTRADAY"
LOG_PREFIX = "bars_settled_intraday_log"
LOG_MAX_MB = 64
GRACE_S = 150
MAX_PLAN = 2000
WRITE_RATE = 3000
CHUNK = 1000
REST_S = 0.05
TICK_S = 20.0
LAG_MAX_S = 1800
TOP = 20
TFS = ("15", "30", "60")
COUNTS = ("planned", "same", "absent", "invalid", "from_5m", "head", "halfday", "spike", "basis", "no_growth",
          "base_short", "narrow", "spike_rth", "spike_base", "thin_widen", "thin_narrow", "thin_rth", "child_refused")
#: a 15m refused for these is not short (`same` / `no_growth`: its 5m's shares; `base_short` / `narrow`: MORE than its 5m,
#: e.g. a native bar with a late print): it stands as stored and a parent is built over it
STANDS = ("same", "no_growth", "base_short", "narrow")
#: the refusals the hold signature (the rows' o / v / h / l and their own 5m's first open / sum / max / min) fully
#: decides (`thin_*`: the volumes and extremes; refusals, so never STANDS); `basis` too, on a row of the signature
HOLDS = ("same", "no_growth", "base_short", "narrow", "absent", "head", "halfday", "thin_widen", "thin_narrow")
#: decided only once the neighbours within DERIVE_NEAR_S have all arrived: on a row of the signature whose bucket ended
#: at least DERIVE_NEAR_S before the boundary. Any other refusal (spike: the repair's keys; invalid; child_refused; a
#: settling spike) is planned again at the next boundary (`replanned`).
SETTLES = ("spike_rth", "spike_base")
#: counted, never a refusal: `thin_rth` (a planned regular-hours row the derive rule's guard (c) would refuse), `from_5m`
NOTES = ("thin_rth", "from_5m")
_EPS = 0.5 * 10 ** -bf.PRICE_DP
_ET = bf._DERIVE_ET


def mode() -> str:
    """"off" (default) | "dry" | "on": BARS_SETTLED_INTRADAY, read per call."""
    v = os.environ.get("BARS_SETTLED_INTRADAY", "0").strip().lower()
    return {"1": "on", "on": "on", "true": "on", "dry": "dry"}.get(v, "off")


def _num_env(name: str, default: float, lo: float) -> float:
    try:
        return max(lo, float(os.environ.get(name) or default))
    except ValueError:
        return float(default)


def grace_s() -> float:
    return _num_env("BARS_SETTLED_INTRADAY_GRACE_S", GRACE_S, 30.0)


def max_plan() -> int:
    return int(_num_env("BARS_SETTLED_INTRADAY_MAX_PLAN", MAX_PLAN, 0.0))


def log_max_bytes() -> int:
    return int(_num_env("BARS_SETTLED_INTRADAY_LOG_MAX_MB", LOG_MAX_MB, 0.0) * 1024 * 1024)


_write_rate = bf._Rate("BARS_SETTLED_INTRADAY_WRITE_RATE", WRITE_RATE)


def _ymd(t: float) -> int:
    return int(datetime.fromtimestamp(int(t), _ET).strftime("%Y%m%d"))


def log_path(day: int | None = None) -> str:
    """The undo log of ET day `day` (yyyymmdd, or an instant in it; default today): one file a day, each under its own
    cap."""
    if day is None:
        d = _ymd(time.time())
    else:
        d = int(day) if int(day) < 1e8 else _ymd(int(day))
    return os.path.join(os.environ.get("DATA_DIR", "/data"), f"{LOG_PREFIX}-{d}.jsonl")


def _day_floor(t: int) -> int:
    """04:00 ET of the ET day the instant `t` lies in."""
    d = datetime.fromtimestamp(int(t), _ET)
    return int(datetime(d.year, d.month, d.day, 4, 0, tzinfo=_ET).timestamp())


# ── which tickers are short: ONE statement per timeframe per CHUNK tickers, returning only the short ones ─────────────
#: each ticker's NEWEST stored `tf` row in [:floor, :last] (:last the newest CLOSED start), with its stored 5m in
#: [start, end): end = start + :span on the regular 15m / 30m grid; the 60m's (:span 0) from :bk ([[start, end], ...],
#: `bars_fetch._bucket_end`: its 30-minute 09:00 stub and half bar at the close; a start not on it is never returned): the stored v / h / l and the 5m's SUM(v) / MAX(h) / MIN(l), only where the 5m is wider or larger
_NEWEST_SQL = ("SELECT s, t, o, v, h, l, fo, sv, mh, ml FROM (SELECT s, t, o, h, l, v, "
               "(SELECT b.o FROM ohlcv b WHERE b.ticker=s AND b.tf='5' AND b.ts>=t AND b.ts<fe ORDER BY b.ts LIMIT 1) AS fo, "
               "(SELECT SUM(b.v) FROM ohlcv b WHERE b.ticker=s AND b.tf='5' AND b.ts>=t AND b.ts<fe) AS sv, "
               "(SELECT MAX(b.h) FROM ohlcv b WHERE b.ticker=s AND b.tf='5' AND b.ts>=t AND b.ts<fe) AS mh, "
               "(SELECT MIN(b.l) FROM ohlcv b WHERE b.ticker=s AND b.tf='5' AND b.ts>=t AND b.ts<fe) AS ml "
               "FROM (SELECT j.value AS s, f.ts AS t, f.o AS o, f.h AS h, f.l AS l, f.v AS v, "
               "CASE WHEN :span > 0 THEN f.ts + :span ELSE (SELECT json_extract(k.value, '$[1]') FROM json_each(:bk) k "
               "WHERE json_extract(k.value, '$[0]')=f.ts) END AS fe "
               "FROM json_each(:syms) j CROSS JOIN ohlcv f WHERE f.ticker=j.value AND f.tf=:tf AND f.ts=("
               "SELECT MAX(x.ts) FROM ohlcv x WHERE x.ticker=j.value AND x.tf=:tf AND x.ts>=:floor AND x.ts<=:last)) "
               ") "
               "WHERE sv > v + :tol OR mh > h + :eps OR ml < l - :eps")


def closed_buckets(tf: str, e: int) -> list:
    """[[start, end], ...] of the `tf` buckets of `e`'s ET day (from 04:00) that have ENDED by `e`, on the real grid."""
    out: dict = {}
    for q in range(_day_floor(int(e) - 900), int(e) - 899, 900):
        p = bf._derived_bucket_start(tf, q)
        end = bf._bucket_end(tf, p, int(tf) * 60)
        if end <= int(e):
            out[p] = end
    return [[p, out[p]] for p in sorted(out)]


def _newest(c, syms: list, e: int, sleep=time.sleep) -> dict:
    """{ticker: {(tf, start): (v, h, l, the 5m's sum v, max h, min l)}} of each ticker's NEWEST stored 15m / 30m / 60m
    that has closed by `e` (same ET day, from 04:00) and is short of its stored 5m (every timeframe against the 5m, so a
    short child under a parent is found with it). Reads only."""
    out: dict = {}
    floor = _day_floor(int(e) - 900)
    n = 0
    for tf in TFS:
        bk = closed_buckets(tf, e)
        if not bk:
            continue
        args = {"tf": tf, "span": 0 if tf == "60" else int(tf) * 60, "floor": floor, "last": bk[-1][0],
                "bk": json.dumps(bk if tf == "60" else []),
                "tol": bf.DERIVE_VOL_TOL_PER_MIN * int(tf), "eps": _EPS}
        for j in range(0, len(syms), CHUNK):
            if n:
                sleep(REST_S)
            n += 1
            for sym, t, *sig in c.execute(_NEWEST_SQL, {**args, "syms": json.dumps(syms[j:j + CHUNK])}).fetchall():
                out.setdefault(str(sym), {})[(tf, int(t))] = tuple(sig)
    return out


def newest_short(c, syms: list, e: int, sleep=time.sleep) -> dict:
    """{ticker: {starts}}: `_newest`'s rows by start. Reads only."""
    return {s: {t for _tf, t in rows} for s, rows in _newest(c, syms, e, sleep).items()}


def _parents(e: int) -> dict:
    """{tf: start} of the 15m bucket ending at `e` and of the 30m / 60m buckets that END at `e` too."""
    b0 = int(e) - 900
    out = {"15": b0}
    for tf in ("30", "60"):
        p = bf._derived_bucket_start(tf, b0)
        if bf._bucket_end(tf, p, int(tf) * 60) == int(e):
            out[tf] = p
    return out


def family(targets, e: int) -> dict:
    """{"15": target 15m starts, "30": / "60": {start: end}} of the 30m / 60m above each target that have ENDED by `e`."""
    out: dict = {"15": sorted({int(t) for t in targets}), "30": {}, "60": {}}
    for t in out["15"]:
        for tf in ("30", "60"):
            p = bf._derived_bucket_start(tf, t)
            end = bf._bucket_end(tf, p, int(tf) * 60)
            if end <= int(e):
                out[tf][p] = end
    return out


def spans_for(e: int, targets=None) -> dict:
    """What a plan reads (`bars_fetch._derive_read`): the 5m and 15m within DERIVE_NEAR_S of the family of `targets`
    (default: the 15m ending at `e`), and the 30m / 60m rows of the family."""
    fam = family(targets if targets is not None else [int(e) - 900], e)
    lo = min(fam["15"] + list(fam["30"]) + list(fam["60"]))
    hi = max([t + 900 for t in fam["15"]] + list(fam["30"].values()) + list(fam["60"].values()))
    near = bf.DERIVE_NEAR_S
    return {"5": [[lo - near, hi + near]], "15": [[lo - near, hi + near]],
            **{tf: bf._merge_spans([(p, p + 1) for p in fam[tf]]) or [[lo, lo + 1]] for tf in ("30", "60")}}


# ── THE PLAN: pure, over what the read gave ───────────────────────────────────────────────────────────────────────────
def _judge(tf: str, b0: int, end: int, made: dict, r, near: list, k: dict, whole: bool = True):
    """The rebuilt bucket `made` as it may be written over the stored row `r`, or None (counted why in `k`)."""
    if r is None:
        k["absent"] += 1
        return None
    if not bf._valid_row(r):
        k["invalid"] += 1
        return None
    bar, short = bf._derive_volume(tf, made, r, whole)
    if short:
        k["base_short"] += 1
        return None
    if not bf._derived_differs(bar, r):
        k["same"] += 1
        return None
    so, sh, sl, sc, sv = (float(x) for x in r[1:6])
    if not bf.same_price(bar["o"], so):
        k["basis"] += 1
        return None
    if int(float(bar["v"])) - int(sv) <= bf.DERIVE_VOL_TOL_PER_MIN * int(tf):
        k["no_growth"] += 1
        return None
    h, l = float(bar["h"]), float(bar["l"])
    if (h < sh and not bf.same_price(h, sh)) or (l > sl and not bf.same_price(l, sl)):
        k["narrow"] += 1
        return None
    new = bf._keep_digits(bar, r)
    if bf._derive_eth(b0):
        guarded = bf._derive_guard(tf, b0, new, r, near, k, end=end)
        return new if guarded is new else None     # a kept stored extreme (thin_widen / thin_narrow): refused whole
    wide_h = h > sh and not bf.same_price(h, sh)
    wide_l = l < sl and not bf.same_price(l, sl)
    if ((wide_h and bf._derive_isolated(h, "h", near, sh, so, sc, suspect=True))
            or (wide_l and bf._derive_isolated(l, "l", near, sl, so, sc, suspect=True))):
        k["spike_rth"] += 1
        return None
    if bf._derive_rth_thin(tf, b0, end, bar, r, near):
        k["thin_rth"] += 1                         # a NOTE (module doc): the derive rule's guard (c) would refuse it
    return new


def plan(sym: str, got: dict, e: int, targets=None, refusals: list | None = None) -> tuple:
    """READS NOTHING. ({tf: [(start, the stored (o, h, l, c, v), the bar to write)]}, {tf: counts}) for the family of
    `targets` (default: the 15m ending at `e`; module doc), from `got` (`bars_fetch._derive_read` over `spans_for`).
    `refusals`: each row `_judge` refused appended as (tf, start, end, why)."""
    refusals = [] if refusals is None else refusals

    def judged(tf, b0, end, was, k):
        refusals.extend((tf, int(b0), int(end), w) for w in k if k[w] > was[w])
    changes = {tf: [] for tf in TFS}
    counts = {tf: dict.fromkeys(COUNTS, 0) for tf in TFS}
    fam = family(targets if targets is not None else [int(e) - 900], e)
    rows = got["rows"]
    near5 = {t: bf._row_bar(r) for t, r in rows["5"].items() if bf._valid_row(r)}
    keys5 = sorted(near5)
    after15 = {t: bf._row_bar(r) for t, r in rows["15"].items() if bf._valid_row(r)}
    spiked = got.get("spiked") or ()
    first5 = got.get("first5")

    def left(tf: str, b0: int, end: int) -> bool:
        k = counts[tf]
        if first5 is not None and int(first5) > b0:
            k["head"] += 1
            return True
        if bf._derive_halfday(b0, end):
            k["halfday"] += 1
            return True
        return False
    slots = set(fam["15"])
    for tf in ("30", "60"):
        for p, end in fam[tf].items():
            slots.update(range(p, end, 900))
    virtual: dict = {}
    refused: set = set()
    for q in sorted(slots):
        k = counts["15"]
        parts = [near5[t] for t in keys5 if q <= t < q + 900]
        if q + 900 > int(e) or not parts or left("15", q, q + 900):
            continue
        if q in spiked:
            k["spike"] += 1
            continue
        made = [b for b in bf._resample_derived("15", parts) if int(b["t"]) == q]
        r = rows["15"].get(q)
        if r is None:
            k["absent"] += 1                       # never inserted (the read path owns the series' tail) ...
            if len(made) == 1:
                virtual[q] = made[0]               # ... but under a parent it is made of its 5m
                k["from_5m"] += 1
            continue
        was = dict(k)
        new = _judge("15", q, q + 900, made[0], r, bf._derive_near(keys5, near5, q, q + 900), k) if made else None
        if new is None and made:
            judged("15", q, q + 900, was, k)
        if new is None and made and not any(k[w] > was[w] for w in STANDS):
            refused.add(q)                         # a short or suspect child: no parent is built over it
        if new is not None:
            changes["15"].append((q, tuple(r[1:6]), new))
            after15[q] = new
            k["planned"] += 1
    kids15 = {**after15, **virtual}
    keys15 = sorted(kids15)
    for tf in ("30", "60"):
        k = counts[tf]
        for b0, end in sorted(fam[tf].items()):
            if left(tf, b0, end):
                continue
            if refused & set(range(b0, end, 900)):
                k["child_refused"] += 1
                continue
            kids = [kids15[q] for q in range(b0, end, 900) if q in kids15]
            made = [b for b in bf._resample_derived(tf, kids) if int(b["t"]) == b0] if kids else []
            if len(made) != 1:
                k["absent"] += 1
                continue
            whole = {int(b["t"]) for b in kids} == set(range(b0, end, 900))
            r = rows[tf].get(b0)
            was = dict(k)
            new = _judge(tf, b0, end, made[0], r, bf._derive_near(keys15, kids15, b0, end), k, whole)
            if new is None:
                judged(tf, b0, end, was, k)
            if new is not None:
                changes[tf].append((b0, tuple(r[1:6]), new))
                k["planned"] += 1
    return changes, counts


# ── ONE BOUNDARY ──────────────────────────────────────────────────────────────────────────────────────────────────────
_state: dict = {"done_end": None, "passes": 0, "last": None, "thread": None, "rot": 0, "dry_seen": set(), "day": None,
                "held": {}, "refused": set()}
_lock = threading.Lock()


def _proven(e: int) -> list | None:
    """The covered tickers, when the stream proves their 5m through `e`; None: not yet (or nothing covered). ONE proof
    read a boundary: past the grace (>= LIVE_LATE_S) `proven_through_s` is the market's watermark for every covered
    ticker (its own term, max(own end, now - LIVE_LATE_S), is past `e` already)."""
    from api.services import bars_live_store as bls
    with bls._lock:                            # the live store's own set: a push adds to it on another thread
        syms = list(bls._covered5)
    if not syms:
        return None
    syms.sort()
    p = bls.proven_through_s(syms[0], "5")
    return syms if p is not None and p >= int(e) else None


def _revs(c, sym: str) -> dict:
    return bf._sqlite._series_revs(c, sym, ("5", "15", "30", "60"))


def _one(c, s: str, e: int, targets: list, how: str, out: dict, top: list, sig=frozenset()) -> tuple | None:
    """Plan (and with "on" write) one ticker, re-read and re-planned on a compare-and-set conflict. (the rows planned by
    its last plan, whether every refusal of it is one the hold signature decides: HOLDS); None: the undo log is full
    (stop the boundary)."""
    from api.services import rth_write_budget as _rth
    sp = spans_for(e, targets)
    _write_rate.take(3)
    changes, counts, refusals = {}, {}, []
    for attempt in range(bf.DERIVE_CAS_TRIES):
        _rth.give_way_to_push("settled", bf.DERIVE_YIELD_MAX_S)   # a push in flight lands BEFORE the read
        revs = _revs(c, s)                     # before the rows: a write in between can only make the check fail
        got = bf._derive_read(c, s, sp)
        refusals: list = []
        changes, counts = plan(s, got, e, targets, refusals)
        if not any(changes.values()):
            break
        if how == "dry":
            if _revs(c, s) != revs:
                out["would_conflict"] += 1
            break
        try:
            w = bf._apply_rederive(s, changes, expect=revs, undo_path=log_path(e), undo_max_bytes=log_max_bytes())
            for tf in TFS:
                out["written"][tf] += int(w.get(tf) or 0)
            break
        except bf._sqlite.RevConflict:
            out["conflicts"] += 1              # a series moved between the read and the write: read and plan again
            if attempt == bf.DERIVE_CAS_TRIES - 1:
                out["lost"] += 1               # the next boundary's newest-15m candidates find it again
        except bf.DeriveLogFull as ex:
            out["log_full"] += 1
            _log.error("[settled-intraday] the undo log is FULL (%s): NOTHING is written until BARS_SETTLED_INTRADAY_"
                       "LOG_MAX_MB allows it or the day turns", ex)
            return None
    for tf in TFS:
        for why, n in counts[tf].items():
            if n and why != "planned":
                bucket = out["notes"] if why in NOTES else out["skipped"][tf]
                bucket[why] = bucket.get(why, 0) + n
        out["planned"][tf] += len(changes[tf])
        for b0, old, new in changes[tf]:
            if how == "dry":
                key = (s, tf, int(b0))
                if key in _state["dry_seen"]:
                    out["again"] += 1
                _state["dry_seen"].add(key)
            top.append({"sym": s, "tf": tf, "t": int(b0), "old": list(old),
                        "new": [new["o"], new["h"], new["l"], new["c"], new["v"]],
                        "dv": int(float(new["v"])) - int(float(old[4]))})
    keys = set(sig)                            # `child_refused`: decided when the children it names are (each one is
                                               # a refusal of `refusals`)
    settled = int(e) - bf.DERIVE_NEAR_S
    decided = all(not n or why in HOLDS or why in NOTES or why == "planned" or why == "basis" or why in SETTLES
                  or why == "child_refused" for tf in TFS for why, n in counts[tf].items()) and all(
        why in HOLDS or ((tf, t) in keys and (why == "basis" or (why in SETTLES and end <= settled)))
        for tf, t, end, why in refusals)
    return sum(len(changes[tf]) for tf in TFS), decided


def run_boundary(e: int, *, syms: list | None = None, how: str | None = None, conn=None, sleep=time.sleep) -> dict:
    """Plan (and with "on" write) the boundary `e` for `syms` (default: the proven covered tickers). The pass's line as
    a dict. Never raises past a failed read (then {"error"})."""
    how = how or mode()
    t0, c0 = time.perf_counter(), time.process_time()
    out = {"mode": how, "e": int(e), "tickers": 0, "candidates": 0, "held": 0, "replanned": 0, "recovered": 0, "capped": 0, "conflicts": 0,
           "lost": 0, "would_conflict": 0, "again": 0, "log_full": 0, "failed": 0,
           "planned": dict.fromkeys(TFS, 0), "written": dict.fromkeys(TFS, 0), "notes": {},
           "skipped": {tf: {} for tf in TFS}, "top": []}
    if how == "off":
        return out
    if syms is None:
        syms = _proven(e)
        if syms is None:
            out["unproven"] = True
            return out
    out["tickers"] = len(syms)
    if _state["day"] != _ymd(e):
        _state.update(day=_ymd(e), dry_seen=set(), refused=set())   # `held` needs none: its keys name today's rows
    c = conn if conn is not None else bf._sqlite._conn()
    try:
        rows = _newest(c, syms, e, sleep=sleep)
    except Exception as ex:                # noqa: BLE001 — nothing written; the next boundary looks again
        out["error"] = type(ex).__name__
        _log.warning("[settled-intraday] boundary %s: read failed: %s", e, type(ex).__name__)
        return out
    held = _state["held"]
    sigs = {s: frozenset(r.items()) for s, r in rows.items()}
    newest = {s: {t for _tf, t in r} for s, r in rows.items()}
    cand_l = []
    for s in sorted(rows):
        if held.get(s) == sigs[s]:
            out["held"] += 1                   # refused before, its rows and their 5m unchanged since: not again today
        else:
            cand_l.append(s)
    cap = max_plan()
    if len(cand_l) > cap:                      # rotating: past the cap, a different slice each boundary
        with _lock:
            rot = _state["rot"] % len(cand_l)
            _state["rot"] = rot + cap
        out["capped"] = len(cand_l) - cap
        cand_l = (cand_l[rot:] + cand_l[:rot])[:cap]
    out["candidates"] = len(cand_l)
    out["recovered"] = sum(1 for s in cand_l if newest[s] - {int(e) - 900, *_parents(e).values()})
    top: list = []
    from api.services import rth_write_budget as _rth
    with _rth.bulk_writes("settled"):          # every write-lock acquisition gives way to a live push first
        for s in cand_l:
            targets = sorted({int(e) - 900} | newest[s])
            try:
                if s in _state["refused"]:
                    out["replanned"] += 1      # refused at an earlier boundary today and not held: planned again
                got = _one(c, s, int(e), targets, how, out, top, rows[s])
                if got is None:
                    break                      # fail closed: the undo log is full
                _state["refused"].discard(s)
                if got == (0, True):
                    held[s] = sigs[s]          # every row refused, by the signature: held while it stays the same
                elif got[0] == 0:
                    _state["refused"].add(s)
            except Exception as ex:            # noqa: BLE001 — one ticker's failure never stops the pass
                out["failed"] += 1
                _log.warning("[settled-intraday] %s: %s", s, type(ex).__name__)
    top.sort(key=lambda x: (-abs(x["dv"]), x["sym"], x["tf"]))
    out["top"] = top[:TOP]
    out["ms"] = round((time.perf_counter() - t0) * 1000.0, 1)
    out["cpu_ms"] = round((time.process_time() - c0) * 1000.0, 1)
    return out


def due_boundaries(now: float, done_end: int | None) -> list:
    """The 15m boundaries to run at `now`: every E with E + grace <= now after `done_end`, none older than LAG_MAX_S,
    only those closing an extended-session 15m of a trading day."""
    latest = int(now - grace_s()) // 900 * 900
    start = latest if done_end is None else int(done_end) + 900
    start = max(start, (int(now) - LAG_MAX_S) // 900 * 900)
    return [e for e in range(start, latest + 1, 900) if bf._base_slot_in_session(e - 900)]


def step(now: float | None = None) -> list:
    """One tick of the thread: every due boundary run (dry or on), the line logged for each. Off: nothing."""
    how = mode()
    if how == "off":
        return []
    now = time.time() if now is None else float(now)
    lines = []
    with _lock:
        done = _state["done_end"]
    latest = int(now - grace_s()) // 900 * 900
    for e in due_boundaries(now, done):
        line = run_boundary(e, how=how)
        if line.get("unproven"):
            break                              # the stream has not proven it yet: the next tick asks again
        lines.append(line)
        _log.warning("[settled-intraday]%s %s", "" if how == "on" else f" ({how})", json.dumps(line, sort_keys=True))
        with _lock:
            _state["done_end"] = e
            _state["passes"] += 1
            _state["last"] = {k: line[k] for k in ("e", "candidates", "planned", "written", "ms")}
    else:
        with _lock:
            _state["done_end"] = max(int(_state["done_end"] or 0), latest) or None
    return lines


def _loop() -> None:
    tick = threading.Event()
    while True:
        try:
            step()
        except Exception as ex:                # noqa: BLE001
            _log.warning("[settled-intraday] step: %s", type(ex).__name__)
        tick.wait(TICK_S)


def start() -> bool:
    """bars-api's leader (`bars_live_store.start`): the thread, once, and only when the switch is not off at boot."""
    from api.services import bars_cpu_pin, bars_live_store as bls
    if mode() == "off" or bls._view is not None:
        return False
    with _lock:
        if _state["thread"] is not None:
            return False
        _state["thread"] = t = bars_cpu_pin.background_thread(_loop, "bars-settled-intraday")
    t.start()
    _log.info("[settled-intraday] started (%s)", mode())
    return True


def status() -> dict:
    with _lock:
        return {"mode": mode(), "done_end": _state["done_end"], "passes": _state["passes"], "last": _state["last"]}


__all__ = ["mode", "plan", "run_boundary", "step", "start", "status", "newest_short", "spans_for",
           "family", "due_boundaries", "log_path"]
