"""(2027-01-01, session_seasonal-004) A TABLE THAT IS GONE EVERY EVENING. A minute-chart program left `compute` for every bar
outside 9:30-16:00 before the line that draws its table on the newest bar. On a chart with extended hours the newest bar is an
evening bar from 4 PM on, so the table the reply promised was not there; the check, run on bars ending mid-session, saw it.

Such a program is run once more with ONE evening bar after its newest: a table drawn without it and not with it is the finding,
and the repair is told where to move it. Nothing else is read from that run.

(2027-01-01, two blind asks) ITS LABELS TOO. The names and prices of an opening range's levels, and a gap's "filled" label, were
written on the newest bar inside the same session test. A program that stops drawing at noon has none at the close either, so it is
also run on its bars up to 11:00: labels in the morning and none in the evening is the finding. ⛔ Never raises: no finding where anything is unsure.
``DOOR_AFTER_HOURS`` (default on) is the switch."""
from __future__ import annotations

import datetime as dt
import logging
import os
import re
from typing import Any, Callable, List, Mapping, Sequence

logger = logging.getLogger(__name__)
ENV = "DOOR_AFTER_HOURS"
CODE = "table-after-hours"
SAID = "its table is not on the chart while the newest bar is outside regular hours"
REPAIR = ("`compute` returns for a bar outside the session before it reaches `bar.table`, so in the evening and before the open the "
          "newest bar draws no table. Keep what is counted inside the session test, and draw the table on `bar.isLast` whatever "
          "the newest bar's session.")
CLOSE, EVENING, MORNING = 16 * 60, (19, 55), 11 * 60
LABEL_CODE = "label-after-hours"
LABEL_SAID = "its labels are not on the chart while the newest bar is outside regular hours"
LABEL_REPAIR = ("`compute` returns for a bar outside the session, or outside the window it draws in, before it reaches the labels it writes "
                "on `bar.isLast`, so for most of the day the levels have no name and no price. Keep the levels in `bar.state`, and write "
                "those labels on `bar.isLast` whatever the newest bar's session: a line that ended earlier is labelled where it ends. "
                "Change no level, no line and no rule.")
_LABEL = re.compile(r"\.label\s*\(")
_NEWEST = re.compile(r"\bisLast\b")
_TABLE = re.compile(r"\.table\s*\(")
_SESSION = re.compile(r"\binSession\b|\bsession\b")


def on() -> bool:
    return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


def evening_bar(last: Mapping[str, Any], zone: Any) -> Any:
    """One quiet bar that evening after ``last``; None where ``last`` is not a bar of regular hours."""
    at = dt.datetime.fromtimestamp(last["t"], zone)
    if not 9 * 60 + 30 <= at.hour * 60 + at.minute < CLOSE:
        return None
    t = int(at.replace(hour=EVENING[0], minute=EVENING[1], second=0, microsecond=0).timestamp())
    return {**last, "t": t, "o": last["c"], "h": last["c"], "l": last["c"], "v": 100}


def _morning(rows: Sequence[Mapping[str, Any]], zone: Any, run: Callable[[List[Any]], Mapping[str, Any]]) -> Any:
    """The kinds of drawing the program leaves on its bars up to 11:00 of their newest day."""
    day = dt.datetime.fromtimestamp(rows[-1]["t"], zone).date()
    for n in range(len(rows), 0, -1):
        at = dt.datetime.fromtimestamp(rows[n - 1]["t"], zone)
        if at.date() != day:
            return []
        if at.hour * 60 + at.minute <= MORNING:
            return ((run(list(rows[:n])) or {}).get("drawings") or {}).get("kinds") or []
    return []


def findings(source: Any, tf: Any, rows: Sequence[Mapping[str, Any]], drawings: Any, run: Callable[[List[Any]], Mapping[str, Any]]) -> List[Any]:
    """``run(bars)``: the program's run on other bars. At most one `Finding`."""
    try:
        from api.services import door_self_verify as dsv
        if not (on() and isinstance(source, str) and str(tf).isdigit() and rows and _SESSION.search(source)):
            return []
        kinds = (drawings or {}).get("kinds") or []
        table = bool(_TABLE.search(source)) and "table" in kinds
        label = bool(_LABEL.search(source) and _NEWEST.search(source))
        if not (table or label):
            return []
        extra = evening_bar(rows[-1], dsv._ET)
        if extra is None:
            return []
        later = (run(list(rows) + [extra]) or {}).get("drawings")
        if not isinstance(later, Mapping):
            return []
        evening = later.get("kinds") or []
        if table and "table" not in evening:
            return [dsv.Finding(CODE, "", SAID, detail=REPAIR)]
        if label and "label" not in evening and ("label" in kinds or "label" in _morning(rows, dsv._ET, run)):
            return [dsv.Finding(LABEL_CODE, "", LABEL_SAID, detail=LABEL_REPAIR)]
        return []
    except Exception:                                  # noqa: BLE001 -- nothing is said
        logger.info("[self-verify] the evening run was not made", exc_info=True)
        return []
