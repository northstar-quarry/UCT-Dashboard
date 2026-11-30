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
#: unjudged rows (stream-only, outside every band) above this share of the judged rows refuse the series
UNJUDGED_MAX = 0.005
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


def digest(tk: str, tf: str, plan: dict) -> str:
    """The plan's identity for approval: the spans and the events, never the rev (a tail write after the last split
    moves the rev and changes nothing this plan writes)."""
    body = json.dumps([tk.upper(), str(tf), [list(e) for e in plan.get("rescale") or ()],
                       [list(e) for e in plan.get("adj_events") or ()]], separators=(",", ":"))
    return hashlib.sha1(body.encode()).hexdigest()[:16]


def plan_rows(tk: str, tf: str, events: Sequence, *, meta: Optional[dict] = None,
              stored: Optional[Iterable] = None, vendor: Optional[Callable] = None,
              daily: Optional[dict] = None, take: Optional[Callable] = None, max_rows: int = 300_000) -> dict:
    """Judge every stored row of (tk, tf) before the last split's session and plan the spans to scale.

    Returns {"tf", "rev", "status", "rescale": [(lo, hi, factor)], "rows", "judged", "rows_scaled", "by_factor",
    "unjudged", "ambiguous", "small_factor", "adj_events", "adj_basis", "digest"}. status: "ok" (nothing or spans to
    scale, stamp), "partial" (spans, no stamp: a few rows unjudged), or a refusal: "ambiguous", "unjudged",
    "fragmented", "too-deep", "vendor-error", "empty", "no-events"."""
    from api.services import adjustment_basis as _ab
    from api.services import bars_sqlite
    tk, tf = tk.upper(), str(tf)
    meta = meta if meta is not None else bars_sqlite.series_meta(tk, tf)
    events = sorted((str(d), float(r)) for d, r in events)
    out = {"tf": tf, "rev": int(meta.get("rev") or 0), "status": "ok", "rescale": [], "rows": 0, "judged": 0,
           "rows_scaled": 0, "by_factor": {}, "by_judge": {"vendor": 0, "band": 0}, "unjudged": 0, "ambiguous": 0,
           "ambiguous_sample": [], "small_factor": False, "adj_events": None, "adj_basis": None}
    if not events:
        out["status"] = "no-events"
        return out
    last_ex = events[-1][0]
    vendor = vendor or (lambda f, t: _default_vendor(tk, tf, f, t))
    take = take or _default_take
    it = iter(stored if stored is not None else bars_sqlite.iter_ts_close(tk, tf))
    spans: list = []
    cur = None                                   # [lo, last_ts, factor] of the open span

    def close_span():
        nonlocal cur
        if cur is not None:
            spans.append((cur[0], cur[1] + 1, cur[2]))
            cur = None

    window: list = []
    win_end = None
    day_cache: dict = {}

    def flush(rows):
        nonlocal cur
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
            if how == "ambiguous":
                out["ambiguous"] += 1
                if len(out["ambiguous_sample"]) < 5:
                    out["ambiguous_sample"].append([s, c, f])
                if _is_small(cands):
                    out["small_factor"] = True
                close_span()
                continue
            if how == "unjudged":
                out["unjudged"] += 1
                close_span()
                continue
            out["judged"] += 1
            out["by_judge"][how] += 1
            key = f"{f:.6g}"
            out["by_factor"][key] = out["by_factor"].get(key, 0) + 1
            if abs(f - 1.0) < 1e-12:
                close_span()
                continue
            out["rows_scaled"] += 1
            if cur is not None and abs(cur[2] / f - 1.0) < 1e-12:
                cur[1] = int(ts)
            else:
                close_span()
                cur = [int(ts), int(ts), f]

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
        close_span()
    except Exception as e:  # noqa: BLE001 - a vendor or store read that failed refuses the series, never guesses
        out["status"] = "vendor-error"
        out["error"] = type(e).__name__
        return out
    if not out["rows"]:
        out["status"] = "empty"
        return out
    out["rescale"] = spans
    judged_pool = out["judged"] + out["unjudged"] + out["ambiguous"]
    if out["ambiguous"]:
        out["status"] = "ambiguous"
    elif judged_pool and out["unjudged"] / judged_pool > UNJUDGED_MAX:
        out["status"] = "unjudged"
    elif len(spans) > MAX_SPANS:
        out["status"] = "fragmented"
    elif out["rows_scaled"] > max_rows:
        out["status"] = "too-deep"
    elif out["unjudged"]:
        out["status"] = "partial"
    if out["status"] in ("ok", "partial"):
        if out["status"] == "ok":
            out["adj_events"] = [list(e) for e in events]
            out["adj_basis"] = _ab.basis_id(events)
        out["digest"] = digest(tk, tf, out)
    else:
        out["rescale"] = []
    return out
