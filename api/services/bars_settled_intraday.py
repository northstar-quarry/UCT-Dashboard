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
on a later READ; the derive hook plans nothing, because no 5m write lands after the bucket closes). A device/server
compare or a server fetch in the session then shows the short bar, and the candle changes after paint.

THE RULE (this module, one thread on bars-api's leader). At every 15m boundary E, once the stream PROVES the 5m under the
bucket [E - 15 min, E) complete (`bars_live_store.proven_through_s(t, "5") >= E`) and E + BARS_SETTLED_INTRADAY_GRACE_S
(120) has passed, every covered ticker whose STORED 15m at E - 15 min is short of its stored 5m (volume beyond the rounding,
or a high / low its 5m reaches past) is rebuilt from the stored 5m by THE derivation (`bars_fetch._resample_derived`), and
every 30m / 60m bucket ENDING at E likewise from the stored 15m (as this pass leaves them). A row is written only when ALL of
these hold (each refusal counted per timeframe):
  * the store holds the row (`absent`: a missing bucket is the read path's, never inserted here) and it is readable;
  * the 5m series does not start inside it (`head`); not a half day's 13:00-16:00 (`halfday`); not a 15m the spike
    repair changed (`spike`). A 30m / 60m is made of its stored 15m; a 15m slot under it the store does not hold yet (the
    15m series' tail stops at the bar the read path last wrote, often the short one) is made of its 5m for the 30m / 60m
    (`from_5m`) and never inserted (that is the read path's tail);
  * the same open (`basis`: a short bar keeps its first part's open);
  * it only GROWS: more shares than stored beyond the store's rounding (`no_growth`: DERIVE_VOL_TOL_PER_MIN a minute),
    never fewer (`base_short`, `bars_fetch._derive_volume`), and a high / low only WIDENED toward what the base holds:
    a rebuilt extreme inside the stored one is never written (`narrow`; a stored extreme stays, whichever session);
  * a widened extreme is not ONE isolated base row (`spike_rth` in the regular session: the extended hours' isolated-
    outlier test, `bars_fetch._derive_isolated`, against the base rows within DERIVE_NEAR_S and the stored bar: the
    EET 60m 2026-07-14 10:30 high 35.76 -> 107.06 kind); an extended-hours bucket passes the derive rule's own guard
    (`bars_fetch._derive_guard`: `spike_base`, `thin_widen`, `thin_narrow`).
The written bar keeps every stored price that is the same price (`_keep_digits`); its close is the base's.
Writes: compare-and-set on the 5m / 15m revs the plan read (`bars_fetch._apply_rederive`, `RevConflict` = `conflicts`), the
15m first, each row undo-logged first to <DATA_DIR>/bars_settled_intraday_log.jsonl (the derive hook log's shape:
`bars_derive_backfill.undo(path)` puts them back); paced by the derive rule's write rate and its give-way to a live push.

THE SWITCH, read per pass: BARS_SETTLED_INTRADAY = "0" (default: off; no thread is started, nothing is read or written) |
"dry" (plans and logs `[settled-intraday] (dry)` per boundary: candidates, planned per tf, refusals, the 20 largest;
writes nothing; a dry 15m plan stands in for the stored 15m under the 30m / 60m above it, so the dry line counts what "1"
would write) | "1". Independent of BARS_DERIVE_FROM_BASE and its peer clamp: this changes only bars-api's store, only
the buckets that just closed, and only toward the base.
CPU: its own thread (`bars_cpu_pin.background_thread`: off the serving CPU); candidates by ONE statement per
CHUNK tickers that returns only the short ones; at most BARS_SETTLED_INTRADAY_MAX_PLAN (2000) tickers planned a boundary
(past it `capped`); REST_S between statements. A boundary older than LAG_MAX_S is left to the settle.
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time

from api.services import bars_fetch as bf

_log = logging.getLogger(__name__)

ENV = "BARS_SETTLED_INTRADAY"
LOG_NAME = "bars_settled_intraday_log.jsonl"
GRACE_S = 120
MAX_PLAN = 2000
CHUNK = 1000
REST_S = 0.05
TICK_S = 20.0
LAG_MAX_S = 1800
TOP = 20
DRY_KEEP_S = 4 * 3600
TFS = ("15", "30", "60")
COUNTS = ("candidates", "planned", "written", "same", "absent", "invalid", "children_missing", "from_5m", "head", "halfday",
          "spike", "basis", "no_growth", "base_short", "narrow", "spike_rth", "spike_base", "thin_widen", "thin_narrow",
          "thin_rth")
_EPS = 0.5 * 10 ** -bf.PRICE_DP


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


def log_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), LOG_NAME)


# ── which rows are short: ONE statement per CHUNK tickers, returning only the short ones ───────────────────────────────
_CAND_SQL = (
    "SELECT s FROM (SELECT j.value AS s, f.h AS h, f.l AS l, f.v AS v, "
    "(SELECT SUM(b.v) FROM ohlcv b WHERE b.ticker=j.value AND b.tf=:base AND b.ts>=:lo AND b.ts<:hi) AS sv, "
    "(SELECT MAX(b.h) FROM ohlcv b WHERE b.ticker=j.value AND b.tf=:base AND b.ts>=:lo AND b.ts<:hi) AS mh, "
    "(SELECT MIN(b.l) FROM ohlcv b WHERE b.ticker=j.value AND b.tf=:base AND b.ts>=:lo AND b.ts<:hi) AS ml "
    "FROM json_each(:syms) j CROSS JOIN ohlcv f WHERE f.ticker=j.value AND f.tf=:tf AND f.ts=:lo) "
    "WHERE sv > v + :tol OR mh > h + :eps OR ml < l - :eps")


def candidates(c, syms: list, tf: str, lo: int, hi: int, sleep=time.sleep) -> set:
    """The tickers of `syms` whose stored `tf` row at `lo` is short of its stored base in [lo, hi) (more shares there
    beyond the rounding, or a high / low past it). Reads only."""
    out: set = set()
    base = bf.derive_base_of(tf)
    tol = bf.DERIVE_VOL_TOL_PER_MIN * int(tf)
    for i in range(0, len(syms), CHUNK):
        part = syms[i:i + CHUNK]
        rows = c.execute(_CAND_SQL, {"syms": json.dumps(part), "base": base, "tf": str(tf), "lo": int(lo),
                                     "hi": int(hi), "tol": tol, "eps": _EPS}).fetchall()
        out.update(str(r[0]) for r in rows)
        if i + CHUNK < len(syms):
            sleep(REST_S)
    return out


def _parents(e: int) -> dict:
    """{tf: start} of the 15m bucket ending at `e` and of the 30m / 60m buckets that END at `e` too."""
    b0 = int(e) - 900
    out = {"15": b0}
    for tf in ("30", "60"):
        p = bf._derived_bucket_start(tf, b0)
        if bf._bucket_end(tf, p, int(tf) * 60) == int(e):
            out[tf] = p
    return out


def spans_for(e: int) -> dict:
    """What a plan for the boundary `e` reads (`bars_fetch._derive_read`): the 5m and 15m within DERIVE_NEAR_S of the
    buckets ending at `e` (the spike test's neighbours), and the 30m / 60m rows those buckets name."""
    b0 = int(e) - 900
    p30, p60 = bf._derived_bucket_start("30", b0), bf._derived_bucket_start("60", b0)
    near = bf.DERIVE_NEAR_S
    return {"5": [[b0 - near, int(e) + near]], "15": [[min(b0, p30, p60) - near, int(e) + near]],
            "30": [[p30, p30 + 1]], "60": [[p60, p60 + 1]]}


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
        return bf._derive_guard(tf, b0, new, r, near, k, end=end)
    wide_h = h > sh and not bf.same_price(h, sh)
    wide_l = l < sl and not bf.same_price(l, sl)
    if ((wide_h and bf._derive_isolated(h, "h", near, sh, so, sc, suspect=True))
            or (wide_l and bf._derive_isolated(l, "l", near, sl, so, sc, suspect=True))):
        k["spike_rth"] += 1
        return None
    return new


def plan(sym: str, got: dict, e: int, overlay: dict | None = None) -> tuple:
    """READS NOTHING. ({tf: [(start, the stored (o, h, l, c, v), the bar to write)]}, {tf: counts}) for the buckets
    ending at the boundary `e` (module doc), from `got` (`bars_fetch._derive_read`'s answer over `spans_for(e)`).
    `overlay` ({15m start: bar}): 15m bars planned but not written (dry) that stand in for the stored ones."""
    changes = {tf: [] for tf in TFS}
    counts = {tf: dict.fromkeys(COUNTS, 0) for tf in TFS}
    want = _parents(e)
    rows = got["rows"]
    near5 = {t: bf._row_bar(r) for t, r in rows["5"].items() if bf._valid_row(r)}
    keys5 = sorted(near5)
    after15 = {t: bf._row_bar(r) for t, r in rows["15"].items() if bf._valid_row(r)}
    for t, b in (overlay or {}).items():
        after15[int(t)] = dict(b)
    first5 = got.get("first5")
    for tf, b0 in sorted(want.items(), key=lambda x: int(x[0])):
        k = counts[tf]
        k["candidates"] += 1
        end = int(e)
        if first5 is not None and int(first5) > b0:
            k["head"] += 1
            continue
        if bf._derive_halfday(b0, end):
            k["halfday"] += 1
            continue
        if tf == "15":
            if b0 in (got.get("spiked") or ()):
                k["spike"] += 1
                continue
            parts = [near5[t] for t in keys5 if b0 <= t < end]
            if not parts:
                k["absent"] += 1
                continue
            made = [b for b in bf._resample_derived("15", parts) if int(b["t"]) == b0]
            r = rows["15"].get(b0)
            new = _judge("15", b0, end, made[0], r, bf._derive_near(keys5, near5, b0, end), k) if made else None
            if new is not None:
                changes["15"].append((b0, tuple(r[1:6]), new))
                after15[b0] = new
                k["planned"] += 1
            continue
        slots = range(b0, end, 900)
        if any(q in (got.get("spiked") or ()) for q in slots if q not in after15):
            k["spike"] += 1
            continue
        kids, ok = [], True
        for q in slots:
            if q in after15:
                kids.append(after15[q])
                continue
            parts = [near5[t] for t in keys5 if q <= t < q + 900]
            if not parts:
                continue                      # no trade in that 15m (the stream proves its 5m)
            made15 = [b for b in bf._resample_derived("15", parts) if int(b["t"]) == q]
            if len(made15) != 1:
                ok = False
                break
            kids.append(made15[0])            # a 15m the store does not hold yet: made of its 5m, never inserted
            k["from_5m"] += 1
        if not ok:
            k["children_missing"] += 1
            continue
        made = [b for b in bf._resample_derived(tf, kids) if int(b["t"]) == b0] if kids else []
        if len(made) != 1:
            k["absent"] += 1
            continue
        whole = {int(b["t"]) for b in kids} == set(slots)
        near15 = {**after15, **{int(b["t"]): b for b in kids}}
        r = rows[tf].get(b0)
        new = _judge(tf, b0, end, made[0], r, bf._derive_near(sorted(near15), near15, b0, end), k, whole)
        if new is not None:
            changes[tf].append((b0, tuple(r[1:6]), new))
            k["planned"] += 1
    return changes, counts


# ── ONE BOUNDARY ──────────────────────────────────────────────────────────────────────────────────────────────────────
_dry15: dict = {}                     # {TICKER: {15m start: bar}} planned in dry, not written (the 30m / 60m read them)
_state: dict = {"done_end": None, "passes": 0, "last": None, "thread": None}
_lock = threading.Lock()


def _proven(e: int) -> list | None:
    """The covered tickers whose 5m the stream proves through `e`; None: the stream proves nothing through `e` yet."""
    from api.services import bars_live_store as bls
    with bls._lock:                            # the live store's own set: a push adds to it on another thread
        syms = sorted(bls._covered5)
    if not syms:
        return []
    out = [s for s in syms if (bls.proven_through_s(s, "5") or 0) >= int(e)]
    return out or None


def run_boundary(e: int, *, syms: list | None = None, how: str | None = None, conn=None, sleep=time.sleep) -> dict:
    """Plan (and with "on" write) the buckets ending at the boundary `e` for `syms` (default: the proven covered
    tickers). The pass's line as a dict. Never raises past a failed read (then {"error"})."""
    how = how or mode()
    t0, c0 = time.perf_counter(), time.process_time()
    out = {"mode": how, "e": int(e), "tickers": 0, "candidates": 0, "capped": 0, "conflicts": 0, "log_full": 0,
           "failed": 0, "planned": dict.fromkeys(TFS, 0), "written": dict.fromkeys(TFS, 0),
           "from_5m": 0, "skipped": {tf: {} for tf in TFS}, "top": []}
    if how == "off":
        return out
    if syms is None:
        syms = _proven(e)
        if syms is None:
            out["unproven"] = True
            return out
    out["tickers"] = len(syms)
    c = conn if conn is not None else bf._sqlite._conn()
    want = _parents(e)
    cand: set = set()
    try:
        for tf, b0 in want.items():
            cand |= candidates(c, syms, tf, b0, int(e), sleep=sleep)
        if how == "dry":
            lo = min(want.values())
            cand |= {s for s in syms if any(lo <= t < int(e) for t in _dry15.get(s, ()))
                     and ("30" in want or "60" in want)}
        cand_l = sorted(cand)
        cap = max_plan()
        if len(cand_l) > cap:
            out["capped"] = len(cand_l) - cap
            cand_l = cand_l[:cap]
        out["candidates"] = len(cand_l)
        sp = spans_for(e)
        gots = bf._derive_read_many(c, {s: sp for s in cand_l}) if cand_l else {}
    except Exception as ex:                # noqa: BLE001 — nothing written; the settle covers the day
        out["error"] = type(ex).__name__
        _log.warning("[settled-intraday] boundary %s: read failed: %s", e, type(ex).__name__)
        return out
    top: list = []
    from api.services import rth_write_budget as _rth
    with _rth.bulk_writes("settled"):
        for s in cand_l:
            got = gots.get(s)
            if got is None:
                continue
            changes, counts = plan(s, got, int(e), _dry15.get(s) if how == "dry" else None)
            for tf in TFS:
                out["from_5m"] += counts[tf]["from_5m"]
                for why, n in counts[tf].items():
                    if n and why not in ("candidates", "planned", "written", "from_5m"):
                        out["skipped"][tf][why] = out["skipped"][tf].get(why, 0) + n
                out["planned"][tf] += len(changes[tf])
                for b0, old, new in changes[tf]:
                    top.append({"sym": s, "tf": tf, "t": int(b0), "old": list(old),
                                "new": [new["o"], new["h"], new["l"], new["c"], new["v"]],
                                "dv": int(float(new["v"])) - int(float(old[4]))})
            if not any(changes.values()):
                continue
            if how == "dry":
                for b0, _old, new in changes["15"]:
                    _dry15.setdefault(s, {})[int(b0)] = dict(new)
                continue
            try:
                w = bf._apply_rederive(s, changes, expect=dict(got.get("revs") or {}) or None, paced=True,
                                       undo_path=log_path())
                for tf in TFS:
                    out["written"][tf] += int(w.get(tf) or 0)
            except bf._sqlite.RevConflict:
                out["conflicts"] += 1          # a base moved since the plan: its own writer's hook owns it
            except bf.DeriveLogFull:
                out["log_full"] += 1
                break                          # fail closed: nothing more this boundary
            except Exception as ex:            # noqa: BLE001 — one ticker's failure never stops the pass
                out["failed"] += 1
                _log.warning("[settled-intraday] %s: %s", s, type(ex).__name__)
    top.sort(key=lambda x: (-abs(x["dv"]), x["sym"], x["tf"]))
    out["top"] = top[:TOP]
    out["ms"] = round((time.perf_counter() - t0) * 1000.0, 1)
    out["cpu_ms"] = round((time.process_time() - c0) * 1000.0, 1)
    return out


def _prune_dry(now: float) -> None:
    cut = now - DRY_KEEP_S
    for s in list(_dry15):
        keep = {t: b for t, b in _dry15[s].items() if t >= cut}
        if keep:
            _dry15[s] = keep
        else:
            del _dry15[s]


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
    _prune_dry(now)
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
        return {"mode": mode(), "done_end": _state["done_end"], "passes": _state["passes"], "last": _state["last"],
                "dry_tickers": len(_dry15)}


__all__ = ["mode", "plan", "run_boundary", "step", "start", "status", "candidates", "spans_for", "due_boundaries"]
