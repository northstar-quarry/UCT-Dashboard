"""The first-paint ask counted in DRAWN rows: `/api/bars/{t}?...&rth_rows=N` (2026-12-09).

WHY. A regular-hours intraday chart draws only the regular-session rows of what it is sent (the client's
`barTime.keepRthBars` / `isRthBar`), but `bars=` counts STORED rows, extended hours included: the first ask
(`barsBackfill.firstPaintBarsFor`, capped at 1199 to stay under `bars_fetch._DEEP_REQUEST_THRESHOLD`) drew
390-468 rows (AAPL, bars.db: 5m 1152 stored -> 468 drawn; 60m 1138 -> 402), under the 600 a view needs
(`coverRows.COVER_ROWS`: ~200 visible bars and the 200-bar average's lookback). So every regular-hours first answer
was short, and the switch waited for the lake's depth join (~80 ms on the 12-09 ledger) for rows the store held.

WHAT. `rth_rows=N` asks for the stored rows back to the Nth regular-session row (and one session more, PAD, for the
rows the live tier has not written yet), extended-hours rows in between included: `bars` becomes that count.
  * FROM STORED ROWS ONLY: the count is read off the store (`bars_sqlite.get_bars`). The store holds every row it
    names, so the serve reads a window the store already has: `_depth_n >= bars`, never `is_partial`, so never the
    synchronous deep fetch (bars_fetch, `is_partial and _is_deep_request(bars)`) or a background backfill.
  * A STORE THAT DOES NOT HOLD THEM (a thin or young series, a cold key): `bars` is left exactly as asked, so the
    answer is today's first answer, byte for byte. No new slow path.
  * Only an ordinary regular-hours intraday first read: native 1/5/15/30/60, no `since=` (a delta), no `to=` (a
    replay), session rth or absent (ETH draws every row: `bars` already counts drawn rows there).
  * Never fewer rows than `bars` asked.
  * The regular-session rule is ffseed's `is_rth_bar`, the server's copy of the client's `isRthBar` (the device packs
    are cut with it): no second session rule.
An ask without `rth_rows` never reaches this module (`serve_bars_http`): an old client's answer is unchanged.
"""
from __future__ import annotations

import math
from typing import Callable, Optional

#: The timeframes an `rth_rows` ask counts (the stored intraday grids the client's RTH filter draws from).
#: Value: one regular session's buckets of the tf, the PAD for rows newer than the store (the live tier writes them).
SESSION_BUCKETS = {"1": 390, "5": 78, "15": 26, "30": 13, "60": 7}
#: The largest N honoured (a wide pane's need: viewNeed is the measured span plus 400; ~1,600 visible bars).
RTH_ROWS_MAX = 2000
#: Stored rows read per drawn row at most: an extended day holds ~2.5 stored rows per regular one (960 / 390 minutes);
#: a series past that for its whole window is not counted (today's ask stands).
SCAN_PER_ROW = 3
#: The most stored rows the count reads.
SCAN_CAP = 9000


def _rth_rule() -> Callable[[int], bool]:
    from api.services.ffseed import is_rth_bar
    return is_rth_bar


def first_paint_bars(ticker: str, tf: str, bars: int, rth_rows, *, since: str = "", to: str = "",
                     session: Optional[str] = "", read_rows: Optional[Callable] = None) -> int:
    """The `bars` an ask with `rth_rows` is served at: the stored rows back to the (N + PAD)th regular-session row, or
    `bars` unchanged (not such an ask, or the store does not hold them). Never raises."""
    try:
        n = int(rth_rows or 0)
        bars = int(bars)
    except (TypeError, ValueError):
        return bars
    tf = str(tf)
    if n <= 0 or tf not in SESSION_BUCKETS or since or to or (session or "rth") != "rth":
        return bars
    want = min(n, RTH_ROWS_MAX) + SESSION_BUCKETS[tf]
    limit = min(SCAN_CAP, max(int(bars), int(math.ceil(want * SCAN_PER_ROW))))
    try:
        if read_rows is None:
            from api.services import bars_sqlite
            read_rows = bars_sqlite.get_bars
        rows = read_rows(str(ticker).upper(), tf, limit) or []
        is_rth = _rth_rule()
        seen = 0
        # oldest-first rows: walk from the newest back
        for i in range(len(rows) - 1, -1, -1):
            if is_rth(int(rows[i][0])):
                seen += 1
                if seen >= want:
                    return max(bars, len(rows) - i)
    except Exception:  # noqa: BLE001 -- any doubt: today's ask
        return bars
    return bars
