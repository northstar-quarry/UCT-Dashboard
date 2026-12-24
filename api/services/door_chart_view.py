"""THE SELF-CHECK READS THE BARS OF THE MEMBER'S VIEW (2026-12-24).

WHY. An intraday chart draws one of two series for the same symbol and timeframe, by the chart's session toggle
(`extendedHoursShading`, default ON: app chartDefaultValues / viewSession.resolveShowExtended):
  * extended hours, 60m: CLOCK hours (04:00 ... 09:00, 10:00 ... 19:00), built on read from the stored 15m rows by the
    route (`routers.bars._serve_eth_hourly` -> `bars_fetch._session_resample_hourly(rows, grid="eth")`). The stored tf=60
    series is the OTHER grid (`bars_fetch.SIXTY_MIN_GRID`, 09:30, 10:30 ...), so the 09:00 bar of the stored series ends
    at the open while the chart's spans it.
  * regular hours, any native intraday timeframe: the route's rows with every row outside 09:30 to the day's close left
    out by the chart (`barTime.keepRthBars` / `isRthBar`; server twin `ffseed.is_rth_bar`).
The door's check read the stored series of the timeframe as it is (`local_bars.read_bars`) whatever the view, so on a
default 60m chart and on any regular-hours intraday chart the dates, counts and values it stated were of other bars.

WHAT. The browser sends the chart's view with the turn (`chart.session`: "extended" | "regular"; absent = an older
client = the chart default, extended). `hold` keeps it for the check's own symbol (`door_self_verify.chart_of`), and
`rows` answers the check's read of that symbol on an intraday timeframe with the view's bars:
  * 60 on extended hours: the stored 15m rows, formatted as the route formats them (`bars_fetch._fmt_sqlite_bars`),
    through the route's own resampler on the clock grid; the oldest hour dropped when the read may have cut it (the
    route's rule, `clock_hours`). No 15m rows held: no bars, and the check says it could not check on this view (`few_reason`).
  * 1/5/15/30/60 on regular hours: the stored rows as the route formats them, regular-session rows only.
  * 1/5/15/30 on extended hours, D/W/M, another symbol: None (the read as before).
  * A custom intraday timeframe (240, 120, 45 ...) the browser builds from a native base itself: the view's base bars
    (60 extended: the clock hours above; otherwise the route's rows of the base), bucketed by the client's own rule
    (`door_chart_buckets`, held to the JS source by its test), the oldest bucket dropped (a cut read may start inside
    it). Left unchecked BY NAME (`few_reason`), never stated from other bars, where that cannot be proven: a name no
    regular session cuts (an index, a pair), a row the client buckets by the browser engine (`door_chart_buckets`).
Kill switch: `DOOR_SELF_CHECK_CHART_VIEW=0` reads as before (no view held, every read the stored series)."""
from __future__ import annotations

import contextvars
import os
from typing import Any, Dict, List, Mapping, Optional

ENV = "DOOR_SELF_CHECK_CHART_VIEW"
EXTENDED = "extended"
REGULAR = "regular"
#: the chart's default view (`chartDefaultValues.extendedHoursShading: true`)
DEFAULT_VIEW = EXTENDED
#: the intraday timeframes the store holds (`bars_rth_window.PERIOD_MIN`)
NATIVE_INTRADAY = ("1", "5", "15", "30", "60")
#: stored rows read per regular-session row wanted (an extended day holds about 2.5 times its regular rows)
REGULAR_READ_FACTOR = 3

#: skip reasons a check names to the member (`door_self_verify.view_line`)
SKIP_NO_15M = "view:no-15m"
SKIP_CUSTOM_TF = "view:custom-tf"
SKIPS = (SKIP_NO_15M, SKIP_CUSTOM_TF)

_HELD: "contextvars.ContextVar[Optional[tuple]]" = contextvars.ContextVar("door_chart_view", default=None)


def enabled() -> bool:
    return os.environ.get(ENV, "1").strip().lower() not in ("0", "off", "false", "no")


def view_of(chart: Any) -> Optional[str]:
    """The chart's session view as the browser sent it: "regular" or "extended" (absent or unknown: the chart default).
    None when the switch is off or there is no chart."""
    if not enabled() or not isinstance(chart, Mapping):
        return None
    said = chart.get("session")
    if isinstance(said, str) and said.strip().lower() in (REGULAR, "rth"):
        return REGULAR
    return DEFAULT_VIEW


def hold(sym: Optional[str], chart: Any) -> None:
    """Keep ``chart``'s view for reads of ``sym`` in this context (None: nothing held). Never raises."""
    view = view_of(chart) if sym else None
    _HELD.set((sym.strip().upper(), view) if view else None)


def held(sym: Any) -> Optional[str]:
    got = _HELD.get()
    if not got or not isinstance(sym, str) or sym.strip().upper() != got[0]:
        return None
    return got[1]


def custom_intraday(tf: Any) -> bool:
    """A minutes code the store does not hold ('240', '120', '45'): the browser builds it from a native base."""
    return isinstance(tf, str) and tf.isdigit() and tf not in NATIVE_INTRADAY


def few_reason(sym: Any, tf: Any) -> Optional[str]:
    """Why a check on the held view has too few bars, when the view is the reason; else None (`few-bars` as before)."""
    view = held(sym)
    if view is None:
        return None
    if custom_intraday(tf):
        return SKIP_CUSTOM_TF
    if tf == "60" and view == EXTENDED:
        return SKIP_NO_15M
    return None


def chart_name(tf: Any) -> str:
    """A minutes code as the chart menu says it: '240' -> '4-hour', '45' -> '45-minute' (`timeframes.tfSpokenLabel`)."""
    n = int(tf) if isinstance(tf, str) and tf.isdigit() else 0
    if n <= 0:
        return "this"
    return f"{n // 60}-hour" if n % 60 == 0 else f"{n}-minute"


def unchecked_line(reason: Any, tf: Any) -> str:
    """The member's sentence for a check the view left undone (`SKIPS`)."""
    if reason == SKIP_NO_15M:
        return ("I couldn't test this one on your extended-hours 1-hour chart's bars (the 15-minute bars they are built "
                "from are not held here), so check that it looks right.")
    return f"I couldn't test this one on a {chart_name(tf)} chart's bars, so check that it looks right."


def _formatted(sym: str, tf: str, n: int) -> List[Dict[str, Any]]:
    """``n`` stored rows of ``sym`` ``tf``, as the route formats them (`bars_fetch._fmt_sqlite_bars`)."""
    from api.services import bars_fetch, bars_sqlite
    return bars_fetch._fmt_sqlite_bars(bars_sqlite.get_bars(sym, tf, int(n)) or [], tf, sym)


def clock_hours(sym: str, cap: int) -> List[Dict[str, Any]]:
    """The extended-hours 60m chart's bars: the newest ``cap`` clock hours from the stored 15m rows, by the route's own
    resampler (`routers.bars._serve_eth_hourly`)."""
    from api.services import bars_fetch
    n15 = (int(cap) + 2) * bars_fetch.ETH_SRC_PER_HOUR
    src = [r for r in _formatted(sym, "15", n15) if isinstance(r.get("t"), (int, float))]
    # (the route drops the oldest hour of a cut read: it may start mid-hour) an hour holds at most four rows, so the
    # rows of `cap + 2` hours span at least `cap + 2` hours and the newest `cap` never include the oldest one
    return bars_fetch._session_resample_hourly(src, grid="eth")[-int(cap):]


def regular_rows(sym: str, tf: str, cap: int) -> List[Dict[str, Any]]:
    """The regular-hours chart's bars: the route's rows of ``tf``, regular-session rows only (`ffseed.is_rth_bar`, the
    server twin of the chart's `barTime.isRthBar`), the newest ``cap``."""
    from api.services import ffseed
    rows = _formatted(sym, tf, int(cap) * REGULAR_READ_FACTOR)
    return [r for r in rows if isinstance(r.get("t"), int) and ffseed.is_rth_bar(r["t"])][-int(cap):]


def custom_rows(sym: str, tf: str, view: str, cap: int) -> List[Dict[str, Any]]:
    """The ``view`` chart's bars of a custom minutes code (newest ``cap``): the base the chart builds them from, read
    on the view's grid, bucketed by the browser's rule (`door_chart_buckets`). [] where that rule's answer cannot be
    proven here (the check is then left unchecked by name)."""
    from api.services import door_chart_buckets as dcb
    got = dcb.spec(tf, view)
    if got is None:
        return []
    minutes, base, anchor = got
    n = dcb.base_rows_for(minutes, base, cap)
    if view == EXTENDED:                               # the extended view's base is on the extended grid (`resampleSpec`)
        src = clock_hours(sym, n) if base == 60 else _formatted(sym, str(base), n)
    else:                                              # the regular view's base answer, regular rows taken by the bucketer
        src = _formatted(sym, str(base), min(dcb.CHART_BASE_ROWS, n * REGULAR_READ_FACTOR))
    built = dcb.bucket(src, minutes, anchor, regular=view == REGULAR)
    # the oldest bucket may hold only the rows the read reached: dropped, so no bar is stated from part of the chart's
    return (built or [])[1:][-int(cap):]


def rows(sym: str, tf: str, cap: int) -> Optional[List[Dict[str, Any]]]:
    """The held view's bars of ``sym`` ``tf`` (newest ``cap``), or None when the view does not change the read."""
    if tf not in NATIVE_INTRADAY and not custom_intraday(tf):
        return None                                    # D/W/M: no view changes the read, nothing more is looked at
    view = held(sym)
    if view is None:
        return None
    if custom_intraday(tf):
        from api.services import extended_session
        if not extended_session.applies(sym):
            return []                                  # an index, a pair: its custom bars are not proven here, said
        return custom_rows(sym.strip().upper(), tf, view, cap)
    if view == EXTENDED:
        return clock_hours(sym.strip().upper(), cap) if tf == "60" else None
    from api.services import extended_session
    if not extended_session.applies(sym):
        return None                                    # a name no regular session cuts (an index, a pair): as stored
    return regular_rows(sym.strip().upper(), tf, cap)
