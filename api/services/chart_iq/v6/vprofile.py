"""Chart IQ v6 volume profile: a faithful Python port of app/src/components/chart/volumeProfileCompute.js (r19 B3 item 14).

The chart's own volume profile (StockChart.jsx::drawVolumeProfile draws what the JS returns) is the ONE definition of
"volume by price" in the product; this file repeats it line for line so the engine's shelves are the rows a member sees
when they turn the profile on. Ported functions (JS name -> Python name):

  addBar          -> _add_bar          spread one bar's volume evenly over the rows its [low, high] range touches
  valueAreaRows   -> value_area_rows   TradingView's value area: step ONE row at a time towards the larger neighbour
  volumeNodes     -> volume_nodes      HVN / LVN = strict local extrema of the 3-row smoothed histogram, edges excluded
  volumeProfile   -> volume_profile    {min_p, max_p, step, rows, poc, poc_price, va_low, va_high, val, vah, hvn, lvn, ...}

Not ported: profileRange / sessionProfiles (intraday session slicing; the engine reads daily bars) and the disclosure
string. `tests/test_chart_iq_v6_b3.py` holds the parity cases (numbers produced by the JS module on the same bars).

`shelves(S, k, start)` is the engine's use of it: the point of control and the strongest 1-2 high-volume nodes of the
last year, as S/R candidates for sr.py (never a histogram: the chart draws none by default). Pure.
"""
from __future__ import annotations

import math
from typing import Optional

DEFAULT_VALUE_AREA_PCT = 70

SHELF_BARS = 252          # the profile's reach: the last year of sessions (inside the sr area's split start)
SHELF_BINS = 40           # rows over that range (the JS default is 24: a year's range at 24 rows is too coarse for S/R)
SHELF_NODES = 2           # the top 1-2 high-volume nodes beside the point of control
SHELF_NODE_MIN = 0.55     # a node's row volume at least this share of the POC row's (a small bump is not a shelf)


def _finite(x) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def _add_bar(rows: list, b: dict, min_p: float, step: float, n: int) -> None:
    """JS addBar: spread one bar's volume evenly over the rows its [low, high] range touches (a doji: its one row)."""
    lo, hi = min(b["l"], b["h"]), max(b["l"], b["h"])
    first = max(0, min(n - 1, math.floor((lo - min_p) / step)))
    last = max(0, min(n - 1, math.floor((hi - min_p) / step)))
    if hi <= lo or first == last:
        rows[first] += b["v"]
        return
    for i in range(first, last + 1):          # the share of the range inside each row
        a = max(lo, min_p + i * step)
        z = min(hi, min_p + (i + 1) * step)
        if z > a:
            rows[i] += b["v"] * ((z - a) / (hi - lo))


def value_area_rows(rows: list, poc: int, pct: float = DEFAULT_VALUE_AREA_PCT) -> tuple:
    """JS valueAreaRows: from the POC, step ONE row at a time towards the larger neighbouring row (a tie steps up), and
    add it only while the value area stays within `pct` of the volume. Returns (low_row, high_row)."""
    total = sum(rows)
    target = total * (pct / 100)
    lo = hi = poc
    inside = rows[poc]
    while lo > 0 or hi < len(rows) - 1:
        can_up, can_dn = hi < len(rows) - 1, lo > 0
        up = rows[hi + 1] if can_up else -math.inf
        dn = rows[lo - 1] if can_dn else -math.inf
        nxt = up if up >= dn else dn
        if inside + nxt > target:
            break
        inside += nxt
        if up >= dn:
            hi += 1
        else:
            lo -= 1
    return lo, hi


def volume_nodes(rows: list) -> dict:
    """JS volumeNodes: rows that are strict local maxima (HVN) / minima (LVN) of the 3-row smoothed histogram, edges
    excluded; a plateau counts once, at its first row."""
    n = len(rows)
    s = []
    for i in range(n):
        tot, k = 0.0, 0
        for j in range(i - 1, i + 2):
            if 0 <= j < n:
                tot += rows[j]
                k += 1
        s.append(tot / k)
    hvn, lvn = [], []
    for i in range(1, n - 1):
        if s[i] > s[i - 1] and s[i] >= s[i + 1]:
            j = i
            while j + 1 < n and s[j + 1] == s[i]:
                j += 1
            if j + 1 < n and s[j + 1] < s[i]:
                hvn.append(i)
        if s[i] < s[i - 1] and s[i] <= s[i + 1]:
            j = i
            while j + 1 < n and s[j + 1] == s[i]:
                j += 1
            if j + 1 < n and s[j + 1] > s[i]:
                lvn.append(i)
    return {"hvn": hvn, "lvn": lvn}


def volume_profile(bars: list, bins: int = 24, value_area_pct: float = DEFAULT_VALUE_AREA_PCT,
                   tick: Optional[float] = None) -> Optional[dict]:
    """JS volumeProfile: the profile of `bars` ({h, l, v}), None when there is nothing to profile."""
    use = [b for b in (bars or []) if b and _finite(b.get("h")) and _finite(b.get("l")) and _finite(b.get("v"))
           and b["v"] > 0]
    if not use:
        return None
    min_p = min(min(b["l"], b["h"]) for b in use)
    max_p = max(max(b["l"], b["h"]) for b in use)
    if not max_p > min_p:
        return None
    try:
        nb = int(math.floor(bins + 0.5)) or 24        # JS Math.round(bins) || 24
    except (TypeError, ValueError):
        nb = 24
    n = max(8, min(200, nb))
    raw = (max_p - min_p) / n
    step = math.ceil(raw / tick - 1e-9) * tick if _finite(tick) and tick > 0 else raw
    rows = [0.0] * n
    for b in use:
        _add_bar(rows, b, min_p, step, n)
    poc = 0
    for i in range(1, n):
        if rows[i] > rows[poc]:
            poc = i
    va_low, va_high = value_area_rows(rows, poc, value_area_pct)
    nodes = volume_nodes(rows)

    def mid(i):
        return min_p + (i + 0.5) * step

    return {"min_p": min_p, "max_p": max_p, "step": step, "rows": rows, "poc": poc, "poc_price": mid(poc),
            "va_low": va_low, "va_high": va_high, "val": min_p + va_low * step, "vah": min_p + (va_high + 1) * step,
            "hvn": nodes["hvn"], "lvn": nodes["lvn"], "hvn_prices": [mid(i) for i in nodes["hvn"]],
            "lvn_prices": [mid(i) for i in nodes["lvn"]]}


def shelves(S, k: int, start: int = 0, n_bars: int = SHELF_BARS, bins: int = SHELF_BINS) -> list:
    """The engine's volume shelves at bar k: the point of control and the strongest SHELF_NODES high-volume nodes of the
    last n_bars sessions (from `start`, the sr area's split start, so a split artefact never builds a shelf), each
    [{kind: "poc"|"node", price, lo, hi, share, k_last}]: the row's middle and edges, its volume as a share of the POC
    row's, and the latest session whose range touched it (the shelf's anchor bar). Pure."""
    j0 = max(start, k - n_bars + 1)
    if k - j0 + 1 < 20:
        return []
    bars = [{"h": S.h[j], "l": S.l[j], "v": S.v[j]} for j in range(j0, k + 1)]
    prof = volume_profile(bars, bins=bins)
    if prof is None:
        return []
    rows, step, lo0 = prof["rows"], prof["step"], prof["min_p"]
    top = rows[prof["poc"]] or 1.0
    picks = [("poc", prof["poc"])]
    nodes = sorted((i for i in prof["hvn"] if i != prof["poc"] and abs(i - prof["poc"]) > 1
                    and rows[i] >= SHELF_NODE_MIN * top), key=lambda i: (-rows[i], i))
    for i in nodes:
        if len(picks) > SHELF_NODES:
            break
        if all(abs(i - j) > 1 for _, j in picks):
            picks.append(("node", i))
    out = []
    for kind, i in picks:
        lo, hi = lo0 + i * step, lo0 + (i + 1) * step
        k_last = next((j for j in range(k, j0 - 1, -1) if S.l[j] <= hi and S.h[j] >= lo), k)
        out.append({"kind": kind, "price": lo0 + (i + 0.5) * step, "lo": lo, "hi": hi, "share": rows[i] / top,
                    "k_last": k_last})
    return out
