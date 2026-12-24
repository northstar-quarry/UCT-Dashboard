"""A CUSTOM MINUTES CHART'S BARS, BUILT AS THE BROWSER BUILDS THEM (2026-12-24).

WHY. A minutes timeframe the store does not hold (240, 120, 45, 65, 195, 2 ...) is drawn from a native base the browser
resamples itself (app `timeframes.resampleSpec` -> `utils/resampleBars.resampleForSpec`). The door's self-check had no
copy of that rule, so on such a chart it was left unchecked by name (`door_chart_view.SKIP_CUSTOM_TF`). This module is
the server copy, so the check reads the bars the member's chart draws. `tests/test_door_chart_buckets.py` reads the
client's rule out of its JS source and holds this copy to it.

THE CLIENT'S RULE (read from the source, not restated from memory):
  * the base: the coarsest native intraday timeframe that divides the minutes evenly and is shorter (60, 30, 15, 5, 1;
    `resampleSpec`), read on the view's own grid (`door_chart_view.base_rows`);
  * the anchor: the view's session start, minutes after ET midnight (`INTRADAY_ANCHOR_MIN`: 09:30 regular, 04:00
    extended);
  * a row's bucket: its time less its offset into the bucket, ``t - ((etMinute - anchor) mod B) * 60``
    (`resampleBars._sessionKey`); every row of a bucket shares the key, no wall clock is rebuilt;
  * a regular-hours spec takes regular-session rows only (`isRthBar`: 09:30 to the day's close, 13:00 on a half-day);
    an extended spec takes every row;
  * a bucket: open of its first row, high max, low min, close of its last row, volumes summed (`_aggregate`); the
    newest bucket is the developing one (as many rows as there are), as on the chart.

WHERE EXACT PARITY CANNOT BE PROVEN, NOTHING IS BUILT (the check is then left unchecked by name, never stated from other
bars): a row in the 00:00-00:59 ET hour on a bucket length that does not divide a day (the client reads that hour as
00 or 24 by the browser engine, `resampleBars._MIDNIGHT_HOUR`), a row whose time or prices are not finite numbers."""
from __future__ import annotations

import math
from datetime import datetime
from typing import Any, Dict, Iterable, List, Mapping, Optional, Tuple
from zoneinfo import ZoneInfo

ET = ZoneInfo("America/New_York")
#: `timeframes.INTRADAY_ANCHOR_MIN`: where a custom intraday timeframe's buckets start, minutes after ET midnight
ANCHOR_MIN = {"regular": 570, "extended": 240}
#: `timeframes.resampleSpec`: the native bases, coarsest first (the first that divides the minutes and is shorter)
BASES = (60, 30, 15, 5, 1)
#: `timeframes.NATIVE_TFS` (intraday): served directly, never resampled
NATIVE_INTRADAY = ("1", "5", "15", "30", "60")
#: `timeframes.customBaseBarsOf`: the base rows the chart builds an intraday custom series from
CHART_BASE_ROWS = 5000
DAY_MIN = 1440


def spec(tf: Any, view: str) -> Optional[Tuple[int, int, int]]:
    """``(minutes, base, anchor)`` of a custom minutes code on ``view`` ("regular" | "extended"), as `resampleSpec`
    gives it; None for a native code, a non-minutes code or an unknown view."""
    if not (isinstance(tf, str) and tf.isdigit()) or tf in NATIVE_INTRADAY or view not in ANCHOR_MIN:
        return None
    minutes = int(tf)
    if minutes < 1:
        return None
    base = next((b for b in BASES if minutes % b == 0 and minutes > b), 1)
    return minutes, base, ANCHOR_MIN[view]


def base_rows_for(minutes: int, base: int, bars: int) -> int:
    """The base rows ``bars`` output bars need (`timeframes.baseBarsFor`: at most ceil(minutes / base) a bucket), one
    bucket more for the oldest one a cut read may start inside, never more than the chart builds from."""
    per = -(-int(minutes) // int(base))
    return min(CHART_BASE_ROWS, (int(bars) + 1) * per)


def _et_minute(t: int) -> int:
    d = datetime.fromtimestamp(int(t), ET)
    return d.hour * 60 + d.minute


def _finite(x: Any) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def bucket(rows: Iterable[Mapping[str, Any]], minutes: int, anchor: int, regular: bool) -> Optional[List[Dict[str, Any]]]:
    """The chart's bars of ``rows`` (a native base, ascending unix seconds) on ``minutes`` buckets from ``anchor``; a
    regular spec keeps regular-session rows only. None when parity with the browser cannot be proven (module doc)."""
    from api.services import ffseed
    B, A = int(minutes), int(anchor)
    if B <= 0:
        return None
    kept = []
    for r in rows:
        t = r.get("t")
        if not _finite(t) or not all(_finite(r.get(k)) for k in ("o", "h", "l", "c")):
            return None
        t = int(t)
        if regular and not ffseed.is_rth_bar(t):
            continue
        m = _et_minute(t)
        if m < 60 and DAY_MIN % B:
            return None                                # the engine-dependent midnight hour: not provably the chart's
        kept.append((t, r, t - ((m - A) % B) * 60))
    kept.sort(key=lambda x: x[0])                      # (stable, as the client's sort of unordered rows)
    out: Dict[int, Dict[str, Any]] = {}
    for _t, r, key in kept:
        cur = out.get(key)
        v = r.get("v") or 0
        if cur is None:
            out[key] = {"t": key, "o": r["o"], "h": r["h"], "l": r["l"], "c": r["c"], "v": v}
        else:
            cur["h"] = max(cur["h"], r["h"])
            cur["l"] = min(cur["l"], r["l"])
            cur["c"] = r["c"]
            cur["v"] += v
    return [out[k] for k in sorted(out)]
