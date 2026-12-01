"""The intraday split heal's ROW planner: which stored rows sit on which split basis, judged ROW BY ROW.

⭐ WHY A SECOND PLANNER. `intraday_split_heal.plan_series` proves ONE junction: exactly one bar step of the split's
size, inside the split's own session window, and no inverse step. The store holds shapes that proof refuses by design,
measured on production 2026-11-29:
  * a RAW ISLAND: SNDK 15m is adjusted before 2026-02-18, raw from 02-18 to 11-09, adjusted after (two junctions, a
    deep fetch on each side); 30m and 60m the same from 2025-09-23;
  * a junction OUTSIDE the window: SNDK 5m and SSG 15m turn at 2026-11-09, nine sessions before the split;
  * INTERLEAVED rows: SSG 1m/5m/60m premarket rows of 11-17 and 11-18 flip bases bar to bar; SSG 30m's after-hours
    rows of 2026-09-24 to 10-05 alternate 10.6 <-> 21.2 (stream rows on the old basis between lake rows on the new);
  * COMPOUNDED splits: a row older than two splits can sit at either one's factor or their product.
Every one of those is one question per row: WHICH cumulative factor (1, r_last, r_last*r_prev, ... over the splits
after the row's session, latest first) is this row's close on? This module answers it per row and plans SPANS of equal factor.

⭐ THE JUDGE (review of the design, 2026-11-29). Where the vendor holds the row's key, the stored close / the vendor's
ADJUSTED close is the factor itself, to the vendor's precision (`VENDOR_TOL`). Only a row the vendor does not hold
(a stream-only row) falls back to the session's stored DAILY band [l, h] (adjusted) with `BAND_SLACK`: ETH and penny
prints routinely sit outside the day aggregate's range (11% of 11-27's first bars), so the band is loose by design and
a row that fits no candidate is UNJUDGED, never guessed. A row that fits MORE than one candidate is AMBIGUOUS and
refuses the whole series (status "ambiguous"); a small factor (a 1.05 stock dividend, 3:2) beside 1 inside a wide band
is the usual cause, flagged `small_factor` for a later pass.

⭐ WHAT IS WRITTEN is a scale, never a replacement: `bars_sqlite.apply_split_basis` divides the prices of each span by
its factor (volume x factor) in the heal's ONE transaction per series with its rev check, its undo pre-image and its
adj_basis stamp. Spike-repaired and half-day rows keep their shape: they are scaled, not re-read.

⭐ BOUNDED. The stored closes stream (`iter_ts_close`, PK pages); the vendor is read one WINDOW at a time
(`_WINDOW_DAYS` per tf, about one 50k page), a rate token taken per window; only rows BEFORE the last split's session
are judged (rows after it can only be on the current basis). Memory: one window of stored closes and one of vendor
closes, plus the spans.
"""
from __future__ import annotations

import hashlib
import json
import logging
from array import array
from datetime import date, datetime, timedelta
from typing import Callable, Iterable, Optional, Sequence
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

#: stored close / vendor adjusted close = the factor, to this much (a stream bar vs the vendor's aggregate)
VENDOR_TOL = 0.01
#: the stored daily [l, h] widened by this much for a stream-only row (ETH and penny prints sit outside it)
BAND_SLACK = 0.15
#: a candidate factor this close to another (or to 1) is a SMALL factor: its ambiguity is listed for a later pass
SMALL_FACTOR = 1.25
#: context: the nearest vendor-judged row on each side, in the same ET session and at most this many rows away
CONTEXT_REACH = 8
#: context: adjusted prices of a row and its neighbour agree to this much (a bar-to-bar move, not a basis step)
CONTINUITY_TOL = 0.12
#: a lone band verdict (no vendor neighbour in reach) must fit WITHOUT slack when two candidates are closer than this
#: (2:1, 1:2, 3:1 and 1:3 keep the strict rule: a 15% slack spans half of a 2x gap)
LONE_STRICT_BELOW = 3.0
#: (2026-12-01, AXG 15m) a v=0 row at a key the vendor HOLDS carries only when, under the carried factor, it sits within
#: this much of the vendor's bar there: a stale carry beside the real bar (AXG 09-09 08:30: 12.5% off), never a row
#: on another basis or a different price altogether
CARRY_VENDOR_TOL = 0.25
#: more spans than this (rows flipping basis bar by bar for months) is not a basis question: refused
MAX_SPANS = 5000
#: calendar days of one vendor read per tf (about one 50k-row page at full ETH density)
_WINDOW_DAYS = {"1": 25, "5": 120, "15": 360, "30": 700, "60": 700}


def _session(ts: int) -> str:
    return datetime.fromtimestamp(int(ts), _ET).date().isoformat()


def candidates(session_iso: str, events: Sequence) -> list:
    """The factors a row of `session_iso` can be on: a row FETCHED at time T is adjusted for every split up to T and raw
    for every split after T, so its factor is the product of the LATEST k splits after its session: 1, r_last,
    r_last * r_prev, ... (never r_first alone: a fetch cannot have been adjusted for a later split and not an earlier)."""
    out, f = [1.0], 1.0
    for d, r in sorted(events, reverse=True):
        if d > session_iso:
            f *= float(r)
            out.append(f)
    return out


def _is_small(cands: Sequence[float]) -> bool:
    xs = sorted(cands)
    return any(xs[i + 1] / xs[i] < SMALL_FACTOR for i in range(len(xs) - 1))


def judge(c: float, vendor_c: Optional[float], band: Optional[tuple], cands: Sequence[float]):
    """('vendor'|'band', factor) | ('unjudged', None) | ('ambiguous', [factors])."""
    if vendor_c and vendor_c > 0:
        q = c / vendor_c
        hit = [f for f in cands if abs(q / f - 1.0) <= VENDOR_TOL]
        if len(hit) == 1:
            return "vendor", hit[0]
        if len(hit) > 1:
            return "ambiguous", hit
    if band:
        h, l = band
        hit = [f for f in cands if l * f * (1 - BAND_SLACK) <= c <= h * f * (1 + BAND_SLACK)]
        if len(hit) == 1:
            return "band", hit[0]
        if len(hit) > 1:
            return "ambiguous", hit
    return "unjudged", None


def _default_vendor(tk: str, tf: str, frm: str, to: str) -> dict:
    from api.services import bars_fetch
    rows = bars_fetch._fetch_intraday_range(tk, tf, frm, to, raise_errors=True)
    return {int(b["t"]): float(b["c"]) for b in rows or () if b.get("c")}


def _default_daily(tk: str, lo_iso: str, hi_iso: str) -> dict:
    from api.services import bars_sqlite
    lo, hi = int(lo_iso.replace("-", "")), int(hi_iso.replace("-", ""))
    rows = bars_sqlite._conn().execute("SELECT ts, h, l FROM ohlcv WHERE ticker=? AND tf='D' AND ts>=? AND ts<=?",
                                       (tk, lo, hi)).fetchall()
    out = {}
    for ts, h, l in rows:
        s = str(ts)
        if h and l and h > 0 and l > 0:
            out[f"{s[:4]}-{s[4:6]}-{s[6:8]}"] = (float(h), float(l))
    return out


def _default_take() -> None:
    from api.services import reseal_backfill
    reseal_backfill._take()


def _zero_volume_keys(tk: str, tf: str) -> set:
    """The keys of (tk, tf)'s stored v=0 rows (one indexed range read of the series)."""
    from api.services import bars_sqlite
    return {int(r[0]) for r in bars_sqlite._conn().execute(
        "SELECT ts FROM ohlcv WHERE ticker=? AND tf=? AND v=0", (tk.upper(), str(tf))).fetchall()}


def digest(tk: str, tf: str, plan: dict) -> str:
    """The plan's identity for approval: the spans and the events, never the rev (a tail write after the last split
    moves the rev and changes nothing this plan writes)."""
    body = json.dumps([tk.upper(), str(tf), [list(e) for e in plan.get("rescale") or ()],
                       [list(e) for e in plan.get("adj_events") or ()]], separators=(",", ":"))
    return hashlib.sha1(body.encode()).hexdigest()[:16]


def plan_rows(tk: str, tf: str, events: Sequence, *, meta: Optional[dict] = None,
              stored: Optional[Iterable] = None, vendor: Optional[Callable] = None,
              daily: Optional[dict] = None, take: Optional[Callable] = None, max_rows: int = 300_000,
              zero_volume: Optional[set] = None) -> dict:
    """Judge every stored row of (tk, tf) before the last split's session and plan the spans to scale.

    Returns {"tf", "rev", "status", "rescale": [(lo, hi, factor)], "rows", "judged", "rows_scaled", "by_factor",
    "unjudged", "ambiguous", "small_factor", "adj_events", "adj_basis", "digest"}. status: "ok" (nothing or spans to
    scale, stamp: every row judged, by the vendor, the band or its context), or a refusal: "ambiguous", "unjudged",
    "fragmented", "too-deep", "vendor-error", "empty", "no-events".

    `zero_volume`: the keys of the series' v=0 rows (default: read from the store when `stored` is not given). A v=0 row
    the vendor does not hold that no judge could place CARRIES (see the block above the spans)."""
    from api.services import adjustment_basis as _ab
    from api.services import bars_sqlite
    tk, tf = tk.upper(), str(tf)
    meta = meta if meta is not None else bars_sqlite.series_meta(tk, tf)
    events = sorted((str(d), float(r)) for d, r in events)
    out = {"tf": tf, "rev": int(meta.get("rev") or 0), "status": "ok", "rescale": [], "rows": 0, "judged": 0,
           "rows_scaled": 0, "by_factor": {}, "by_judge": {"vendor": 0, "band": 0, "context": 0}, "unjudged": 0, "ambiguous": 0,
           "ambiguous_sample": [], "small_factor": False, "adj_events": None, "adj_basis": None}
    if not events:
        out["status"] = "no-events"
        return out
    last_ex = events[-1][0]
    vendor = vendor or (lambda f, t: _default_vendor(tk, tf, f, t))
    take = take or _default_take
    it = iter(stored if stored is not None else bars_sqlite.iter_ts_close(tk, tf))
    # One verdict per judged row, compact: ts, factor (0 = none), how (V vendor, B band, U unjudged, A ambiguous).
    v_ts, v_f, v_how = array("q"), array("d"), bytearray()
    v_c, v_s = array("d"), array("l")          # the stored close and the ET session (ordinal) of each row
    v_strict = bytearray()                     # 1 = a band verdict inside its band WITHOUT slack
    v_novend = bytearray()                     # 1 = the vendor holds no row at this key
    v_vc = array("d")                          # the vendor's adjusted close at this key (0.0 when it holds none)
    window: list = []
    win_end = None
    day_cache: dict = {}

    def flush(rows):
        if not rows:
            return
        frm, to = _session(rows[0][0]), _session(rows[-1][0])
        take()
        vc = vendor(frm, to)
        if daily is None:
            day_cache.clear()
            day_cache.update(_default_daily(tk, frm, to))
        dmap = daily if daily is not None else day_cache
        for ts, c in rows:
            s = _session(ts)
            cands = candidates(s, events)
            how, f = judge(c, vc.get(int(ts)), dmap.get(s), cands)
            v_novend.append(0 if vc.get(int(ts)) else 1)
            v_vc.append(float(vc.get(int(ts)) or 0.0))
            if how == "ambiguous":
                out["ambiguous"] += 1
                if len(out["ambiguous_sample"]) < 5:
                    out["ambiguous_sample"].append([s, c, f])
                if _is_small(cands):
                    out["small_factor"] = True
            v_ts.append(int(ts))
            v_c.append(float(c))
            v_s.append(date.fromisoformat(s).toordinal())
            bd = dmap.get(s)
            v_strict.append(1 if how == "band" and bd and bd[1] * f <= c <= bd[0] * f else 0)
            v_f.append(float(f) if how in ("vendor", "band") else 0.0)
            v_how.append({"vendor": 86, "band": 66, "unjudged": 85, "ambiguous": 65}[how])

    try:
        for ts, c in it:
            try:
                c = float(c)
            except (TypeError, ValueError):
                continue
            if not (c > 0):
                continue
            out["rows"] += 1
            s = _session(ts)
            if s >= last_ex:
                continue                         # on or after the last split: only the current basis exists
            if win_end is None:
                win_end = (date.fromisoformat(s) + timedelta(days=_WINDOW_DAYS.get(tf, 120))).isoformat()
            if s > win_end:
                flush(window)
                window = []
                win_end = (date.fromisoformat(s) + timedelta(days=_WINDOW_DAYS.get(tf, 120))).isoformat()
            window.append((int(ts), c))
        flush(window)
    except Exception as e:  # noqa: BLE001 - a vendor or store read that failed refuses the series, never guesses
        out["status"] = "vendor-error"
        out["error"] = type(e).__name__
        return out
    if not out["rows"]:
        out["status"] = "empty"
        return out

    # ⛔ (reviews F1, C1, C2 of #3403) CONTEXT BY PRICE CONTINUITY. A row's context is the nearest VENDOR-judged row on
    # each side IN THE SAME ET SESSION and at most `CONTEXT_REACH` rows away (never across a session, so never across an
    # ex-date). A row under factor f is CONTINUOUS with a neighbour under fn when its adjusted price c/f is within
    # `CONTINUITY_TOL` of the neighbour's cn/fn. A band verdict continuous with no available neighbour is downgraded to
    # unjudged (an interleaved old-basis row beside new-basis rows IS continuous under its own factor and is kept); an
    # unjudged row takes the ONE candidate of its session under which it is continuous with every available neighbour.
    # Any row still unresolved REFUSES the series.
    n = len(v_ts)
    prev_i, next_i = array("l", [-1]) * n, array("l", [-1]) * n
    last = -1
    for k in range(n):
        prev_i[k] = last
        if v_how[k] == 86:
            last = k
    last = -1
    for k in range(n - 1, -1, -1):
        next_i[k] = last
        if v_how[k] == 86:
            last = k

    def _eth(ts):
        t = datetime.fromtimestamp(int(ts), _ET)
        return not (570 <= t.hour * 60 + t.minute < 960)

    def _eth_run(a, b):
        """Every row strictly between a and b (and both ends' side of it) is an extended-hours row."""
        lo, hi = (a, b) if a < b else (b, a)
        return all(_eth(v_ts[i]) for i in range(lo + 1, hi))

    def nbrs(k, long=False):
        # (follow-up of #3403, 1; review) the nearest vendor row on each side in the SAME session, at most
        # CONTEXT_REACH rows away; `long` (VERIFYING a band verdict only, never resolving an unjudged row) also reaches
        # across any run of ETH rows (the vendor rarely holds ETH keys).
        return [j for j in (prev_i[k], next_i[k])
                if j >= 0 and v_s[j] == v_s[k]
                and (abs(j - k) <= CONTEXT_REACH or (long and _eth(v_ts[k]) and _eth_run(j, k)))]

    def _lone_needs_strict(k):
        # (follow-up of #3403, 2) the no-slack rule only where candidates are close enough for the slack to confuse
        d = datetime.fromordinal(v_s[k]).date().isoformat()
        xs = sorted(candidates(d, events))
        return any(xs[i + 1] / xs[i] < LONE_STRICT_BELOW for i in range(len(xs) - 1))

    def continuous(k, f, j):
        return abs((v_c[k] / f) / (v_c[j] / v_f[j]) - 1.0) <= CONTINUITY_TOL

    # ⛔ (review M1) a CONTRADICTED band verdict is never re-resolved to another factor: it is code 88 and refuses the
    # series (a correct f=1 squeeze bar 2x its neighbours, beside a 2:1 candidate, would otherwise be halved). Only an
    # ORIGINALLY unjudged row is resolved by context. (Lone-B) a band verdict with no vendor neighbour in reach stands
    # only when it fits its band WITHOUT slack.
    for k in range(n):
        if v_how[k] == 66:
            ns = nbrs(k, long=True)
            if (ns and not any(continuous(k, v_f[k], j) for j in ns)) or (not ns and not v_strict[k] and _lone_needs_strict(k)):
                v_how[k], v_f[k] = 88, 0.0
                out["band_downgraded" if ns else "band_lone_loose"] =                     out.get("band_downgraded" if ns else "band_lone_loose", 0) + 1
        if v_how[k] == 85:
            ns = nbrs(k)
            if ns:
                d = datetime.fromordinal(v_s[k]).date().isoformat()
                fits = [f for f in candidates(d, events) if all(continuous(k, f, j) for j in ns)]
                if len(fits) == 1:
                    v_how[k], v_f[k] = 67, fits[0]                # C: resolved by context
                    out["by_context"] = out.get("by_context", 0) + 1
    # ⭐ A ZERO-VOLUME ROW NEVER REFUSES A SERIES (2026-12-01, production: ASTN 1m, WCT 5m and AXG 15m were each refused
    # by ONE v=0 bar the vendor does not hold, a carry with no print behind it: no volume, no trade, so no basis
    # evidence). Such a row left unjudged (85) or with its band verdict contradicted (88) CARRIES the factor of the
    # nearest resolved row before it (a carry repeats the prior close, so it sits on the prior row's basis), or after
    # it when none precedes. It is KEPT and scaled with its span, never dropped here. A row WITH volume, or one the
    # vendor holds, still refuses exactly as before; an ambiguous row (65) still refuses.
    if zero_volume is None:
        zero_volume = set() if stored is not None else _zero_volume_keys(tk, tf)
    if zero_volume:
        # (review of #3553, Z1) a carry takes a factor only from a row with NO split event between their sessions (the
        # same candidate set): a leading pre-split carry never takes the post-split row's factor, and a carry never takes
        # a factor across an ex-date from behind either. Otherwise it stays unresolved and the series refuses.
        def _iso(k):
            return datetime.fromordinal(v_s[k]).date().isoformat()

        def _same_era(a, b):
            return candidates(_iso(a), events) == candidates(_iso(b), events)

        def _may_carry(k, f):
            # the vendor holds no bar here, or (AXG 15m) it holds one this carry is a stale copy of under factor f
            return bool(v_novend[k]) or (v_vc[k] > 0 and f > 0
                                         and abs((v_c[k] / f) / v_vc[k] - 1.0) <= CARRY_VENDOR_TOL)

        pending = []
        prev_k = None
        for k in range(n):
            how = v_how[k]
            if how in (86, 66, 67, 91):
                for j in pending:                     # carries with nothing before them take the first factor after
                    if _same_era(j, k) and _may_carry(j, v_f[k]):
                        v_how[j], v_f[j] = 91, v_f[k]
                pending = []
                prev_k = k
            elif how in (85, 88) and v_ts[k] in zero_volume:
                if prev_k is not None:
                    if _same_era(prev_k, k) and _may_carry(k, v_f[prev_k]):
                        v_how[k], v_f[k] = 91, v_f[prev_k]
                else:
                    pending.append(k)
        out["zero_volume_carried"] = sum(1 for h in v_how if h == 91)
    spans: list = []
    cur = None
    for k in range(n):
        how, f, ts = v_how[k], v_f[k], v_ts[k]
        if how in (85, 65, 88):
            key_u = "ambiguous_left" if how == 65 else "unjudged"
            out[key_u] = out.get(key_u, 0) + 1
            if cur is not None:
                spans.append((cur[0], cur[1] + 1, cur[2]))
                cur = None
            continue
        out["judged"] += 1
        out["by_judge"][{86: "vendor", 66: "band", 67: "context", 91: "carry"}[how]] =             out["by_judge"].get({86: "vendor", 66: "band", 67: "context", 91: "carry"}[how], 0) + 1
        key = f"{f:.6g}"
        out["by_factor"][key] = out["by_factor"].get(key, 0) + 1
        if abs(f - 1.0) < 1e-12:
            if cur is not None:
                spans.append((cur[0], cur[1] + 1, cur[2]))
                cur = None
            continue
        out["rows_scaled"] += 1
        if cur is not None and abs(cur[2] / f - 1.0) < 1e-12:
            cur[1] = ts
        else:
            if cur is not None:
                spans.append((cur[0], cur[1] + 1, cur[2]))
            cur = [ts, ts, f]
    if cur is not None:
        spans.append((cur[0], cur[1] + 1, cur[2]))
    out.pop("ambiguous_left", None)
    out["rescale"] = spans
    if out["ambiguous"]:
        out["status"] = "ambiguous"
    elif out["unjudged"]:
        out["status"] = "unjudged"                # never a MIXED series: a row left unresolved refuses it all
    elif len(spans) > MAX_SPANS:
        out["status"] = "fragmented"
    elif out["rows_scaled"] > max_rows:
        out["status"] = "too-deep"
    if out["status"] == "ok":
        out["adj_events"] = [list(e) for e in events]
        out["adj_basis"] = _ab.basis_id(events)
        out["digest"] = digest(tk, tf, out)
    else:
        out["rescale"] = []
    return out
