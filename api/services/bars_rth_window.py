"""The first-paint ask counted in DRAWN rows: `/api/bars/{t}?...&rth_rows=N` (2026-12-09).

WHY. A regular-hours intraday chart draws only the regular-session rows of what it is sent (the client's
`barTime.keepRthBars` / `isRthBar`), but `bars=` counts STORED rows, extended hours included: the first ask
(`barsBackfill.firstPaintBarsFor`, capped at 1199 to stay under `bars_fetch._DEEP_REQUEST_THRESHOLD`) drew
390-468 rows (AAPL, bars.db: 5m 1152 stored -> 468 drawn; 60m 1138 -> 402), under the 600 a view needs
(`coverRows.COVER_ROWS`: ~200 visible bars and the 200-bar average's lookback). So every regular-hours first answer
was short, and the switch waited for the lake's depth join (~80 ms on the 12-09 ledger) for rows the store held.

WHAT. `rth_rows=N` (rounded UP onto the client's ladder, RTH_ROWS_LADDER: never a value per pane width, so the edge's
copies are not fragmented) asks for the stored rows from the regular open of the session that completes N regular-session
buckets and a few to spare (SPARE_OF), counted on the CALENDAR back from the newest stored session (that session is not
counted: it may be today's, still forming), extended-hours rows in between included: `bars` becomes that count.
  * ONE INDEX READ, NO ROW READ (review of #4438): the series' bounds (MIN/MAX ts) and a COUNT(*) over the index range;
    the serve's own read then reads the rows once.
  * ⚰️ (2026-12-30) COUNTED AS THE SERVE READS: without the night. A name that trades overnight has rows from 20:00 to
    04:00 ET that no answer carries (`bars_fetch.read_newest`). Counted in, they were made up for with older rows nobody
    asked for: AAPL's 5m answered 2,230 rows for a window of about 1,600 (production, 12-30), and a store that ends just
    behind the window counted as short of the ask, which on this path is a vendor fetch the first paint waits for.
  * FROM STORED ROWS ONLY: the store holds every row it counts (its oldest row is at or before the window's start), so
    the serve reads a window the store already has: `_depth_n >= bars`, never `is_partial`, so never the synchronous
    deep fetch (bars_fetch, `is_partial and _is_deep_request(bars)`) or a background backfill.
  * A STORE THAT DOES NOT REACH IT (a short or young series, a cold key): `bars` is left exactly as asked, so the
    answer is today's first answer, byte for byte (its `series_from` stamp included). No new slow path.
  * Only an ordinary regular-hours intraday first read: native 1/5/15/30/60, no `since=` (a delta), no `to=` (a
    replay), session rth or absent (ETH draws every row: `bars` already counts drawn rows there).
  * Never fewer rows than `bars` asked.
  * The session calendar is `rth_calendar` (`is_trading_day`, `rth_close_min`: the server's copy of the client's
    `isRthBar` day, the one the device packs are cut with): no second session rule. A thin name missing buckets draws fewer than
    N: its answer is still never shorter than today's.
An ask without `rth_rows` never reaches this module (`serve_bars_http`): an old client's answer is unchanged.
"""
from __future__ import annotations

import math
from datetime import date, datetime, timedelta
from typing import Callable, Optional

from api.services import rth_calendar as cal

#: Minutes per bucket of each timeframe an `rth_rows` ask counts (the stored intraday grids the client's RTH filter draws).
PERIOD_MIN = {"1": 1, "5": 5, "15": 15, "30": 30, "60": 60}
#: ⛔ THE CLIENT'S LADDER (app/src/data/barStore/drawnRows.js RTH_ROWS_LADDER; tests/test_bars_rth_rows_ladder_parity.py
#: pins the two equal): an N is rounded UP onto it, and past its top capped there.
RTH_ROWS_LADDER = (600, 800, 1000, 1200, 1600, 2000)
#: One bucket in this many on top of N. The calendar can meet an N to the row: 600 at 15m is exactly the 24 sessions before
#: 2026-12-30, both half days of the season among them. A name with one empty quarter of an hour in five weeks was then a row
#: short of its view (1 of 218 of the main names that morning) and waited for the lake as if it had asked for nothing.
SPARE_OF = 50
#: The most sessions the calendar walk takes (a 1m view of 2000 rows is ~6 sessions; 60m ~290).
MAX_SESSIONS = 400


def ladder(n: int) -> int:
    """`n` rounded up onto RTH_ROWS_LADDER (capped at its top)."""
    for v in RTH_ROWS_LADDER:
        if n <= v:
            return v
    return RTH_ROWS_LADDER[-1]


def _buckets(tf: str, d: date) -> int:
    """Regular-session buckets of `tf` on trading day `d` (an early close has fewer)."""
    close = cal.rth_close_min(int(d.strftime("%Y%m%d")))
    return int(math.ceil((close - cal.RTH_OPEN_MIN) / PERIOD_MIN[tf]))


def window_start(tf: str, newest_ts: int, n: int) -> Optional[int]:
    """The regular open (unix s) of the session that, with every session after it up to (not including) the newest
    stored row's session, holds `n` regular-session buckets of `tf` and one in SPARE_OF more; None when the calendar cannot say."""
    if cal.ET is None:
        return None
    d = datetime.fromtimestamp(int(newest_ts), cal.ET).date()
    have, want = 0, n + n // SPARE_OF
    for _ in range(MAX_SESSIONS):
        d -= timedelta(days=1)
        while not cal.is_trading_day(d):
            d -= timedelta(days=1)
        have += _buckets(tf, d)
        if have >= want:
            o = cal.RTH_OPEN_MIN
            return int(datetime(d.year, d.month, d.day, o // 60, o % 60, tzinfo=cal.ET).timestamp())
    return None


def first_paint_bars(ticker: str, tf: str, bars: int, rth_rows, *, since: str = "", to: str = "",
                     session: Optional[str] = "", bounds: Optional[Callable] = None,
                     count_from: Optional[Callable] = None) -> int:
    """The `bars` an ask with `rth_rows` is served at: the stored rows from the window's start (window_start), or `bars`
    unchanged (not such an ask, or the store does not reach that far back). Never raises."""
    try:
        n = int(rth_rows or 0)
        bars = int(bars)
    except (TypeError, ValueError):
        return bars
    tf = str(tf)
    if n <= 0 or tf not in PERIOD_MIN or since or to or (session or "rth") != "rth":
        return bars
    try:
        if bounds is None or count_from is None:
            from api.services import bars_sqlite
            bounds = bounds or bars_sqlite.ts_bounds
            count_from = count_from or bars_sqlite.count_from
        sym = str(ticker).upper()
        b = bounds(sym, tf)
        if not b:
            return bars
        start = window_start(tf, int(b[1]), ladder(n))
        if start is None or int(b[0]) > start:      # the store does not reach the window: today's ask
            return bars
        from api.services import extended_session
        return max(bars, int(count_from(sym, tf, start, without_night=extended_session.applies(sym))))
    except Exception:  # noqa: BLE001 -- any doubt: today's ask
        return bars
