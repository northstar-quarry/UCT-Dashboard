"""(2027-01-01, session_seasonal-004) A TABLE THAT IS GONE EVERY EVENING. A minute-chart program left `compute` for every bar
outside 9:30-16:00 before the line that draws its table on the newest bar. On a chart with extended hours the newest bar is an
evening bar from 4 PM on, so the table the reply promised was not there; the check, run on bars ending mid-session, saw it.

Such a program is run once more with ONE evening bar after its newest: a table drawn without it and not with it is the finding,
and the repair is told where to move it. Nothing else is read from that run. ⛔ Never raises: no finding where anything is unsure.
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
CLOSE, EVENING = 16 * 60, (19, 55)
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


def findings(source: Any, tf: Any, rows: Sequence[Mapping[str, Any]], drawings: Any, run: Callable[[List[Any]], Mapping[str, Any]]) -> List[Any]:
    """``run(bars)``: the program's run on other bars. At most one `Finding`."""
    try:
        from api.services import door_self_verify as dsv
        if not (on() and isinstance(source, str) and str(tf).isdigit() and rows and _TABLE.search(source) and _SESSION.search(source)):
            return []
        if "table" not in ((drawings or {}).get("kinds") or []):
            return []
        extra = evening_bar(rows[-1], dsv._ET)
        if extra is None:
            return []
        later = (run(list(rows) + [extra]) or {}).get("drawings")
        if not isinstance(later, Mapping) or "table" in (later.get("kinds") or []):
            return []
        return [dsv.Finding(CODE, "", SAID, detail=REPAIR)]
    except Exception:                                  # noqa: BLE001 -- nothing is said
        logger.info("[self-verify] the evening run was not made", exc_info=True)
        return []
