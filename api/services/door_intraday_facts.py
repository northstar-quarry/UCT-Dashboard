"""AN INTRADAY BUILD IS TOLD WHAT THE CHART SHOWS (2026-12-25, intraday trace of the door's builds).

Nothing told the JavaScript writer whether the chart's bars run through extended hours or where the newest bar is. The
contract's opening-range example returns early from `compute` on a bar outside the regular session, and builds copied
that return ahead of their drawings: on an extended-hours chart whose newest bar is after the close, every line then
stopped at 15:55 and a label meant for the newest bar was never drawn.

On an INTRADAY chart only (no word added to a daily, weekly or monthly one), the writer's request gets one fact line and
one rule sentence (`text`):

* the fact, from the bars the door holds for this chart (`door_self_verify.read_history`): whether they run outside
  09:30-16:00 ET (extended hours) or not, and the newest bar's New York time and whether it is inside the regular
  session. The door holds the stored series of the timeframe, which is what an extended-hours chart (the chart's
  default view) shows; the chart's own view is not sent to the door yet.
* the rule, only when some bars lie outside the regular session: a return on such a bar skips every drawing after it,
  so newest-bar labels and lines that run to the newest bar are drawn before any such return, and the reply says when
  lines end at the session's last bar.

Kill switch: DOOR_INTRADAY_FACTS=off adds nothing. Never raises.
"""
from __future__ import annotations

import datetime as _dt
import os
import zoneinfo
from typing import Any, Callable, List, Mapping, Optional, Sequence

ENV = "DOOR_INTRADAY_FACTS"
#: the bars read for the facts (the self-check's own intraday read)
READ_BARS = 400
OPEN_MIN, CLOSE_MIN = 570, 960
_NY = zoneinfo.ZoneInfo("America/New_York")

RULE = (" Returning early from compute on a bar outside the regular session skips every drawing after that return: "
        "draw newest-bar labels and lines that run to the newest bar before any such return, and say in the reply when "
        "lines end at the session's last bar.")


def on() -> bool:
    return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


def _minutes(tf: Any) -> Optional[int]:
    from api.services import definition_conversation as dconv   # noqa: PLC0415
    return dconv._chart_bar_minutes({"tf": tf})


def _new_york(t: Any) -> Optional[_dt.datetime]:
    from api.services import door_self_verify as dsv   # noqa: PLC0415
    secs = dsv._unix_seconds(t)
    if secs is None:
        return None
    try:
        return _dt.datetime.fromtimestamp(secs, tz=_dt.timezone.utc).astimezone(_NY)
    except (OverflowError, OSError, ValueError):
        return None


def _regular(at: _dt.datetime) -> bool:
    minute = at.hour * 60 + at.minute
    return at.weekday() < 5 and OPEN_MIN <= minute < CLOSE_MIN


def facts_of(bars: Sequence[Mapping[str, Any]]) -> Optional[dict]:
    """``{extended, newest: "HH:MM", where: "inside" | "after" | "before"}`` from intraday bars, or None."""
    times: List[_dt.datetime] = [at for at in (_new_york((b or {}).get("t")) for b in bars or []) if at is not None]
    if not times:
        return None
    newest = times[-1]
    minute = newest.hour * 60 + newest.minute
    where = "inside" if _regular(newest) else ("before" if minute < OPEN_MIN and newest.weekday() < 5 else "after")
    return {"extended": any(not _regular(at) for at in times if at.weekday() < 5),
            "newest": f"{newest.hour:02d}:{newest.minute:02d}", "where": where}


def text(chart: Any, read: Optional[Callable[[str, str, int], Sequence[Mapping[str, Any]]]] = None) -> str:
    """The fact line and the rule for an intraday chart's request, or "" (a daily or longer chart, no bars held, the
    switch off). Never raises."""
    try:
        if not on() or not isinstance(chart, Mapping):
            return ""
        from api.services import door_self_verify as dsv   # noqa: PLC0415
        held = dsv.chart_of(chart)
        if not held:
            return ""
        sym, tf = held
        minutes = _minutes(tf)
        if minutes is None or minutes >= 1440:
            return ""
        got = facts_of((read or dsv.read_history)(sym, tf, READ_BARS))
        if not got:
            return ""
        hours = ("run through extended hours (premarket from 04:00 ET, after hours to 20:00 ET)" if got["extended"]
                 else "hold the regular session only (09:30 to 16:00 ET)")
        where = {"inside": "inside the regular session", "after": "after the regular session's close",
                 "before": "before the regular session's open"}[got["where"]]
        line = f" This chart's bars {hours}; its newest bar is stamped {got['newest']} ET, {where}."
        return line + (RULE if got["extended"] else "")
    except Exception:                                  # noqa: BLE001 -- a fact line never fails a turn
        return ""
