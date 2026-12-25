"""(2026-12-24, shortfall rank class MARK_OUT_OF_VIEW, read against the stored builds) A KIND OF MARK WHOSE NEWEST ONE IS
FURTHER BACK THAN THE CHART FIRST SHOWS IS SAID, BY NAME, EVEN WHEN ANOTHER KIND IS IN VIEW.

`door_self_verify.verified_line` sends the member back ("scroll back on the chart to see them") only when EVERY mark it says
lies further back than the chart's first view (`FIRST_VIEW_BARS`). A build with one kind in view and another far back got
no such word: a market-cycle build whose day-1 circles fired 13 bars back and whose follow-through flags last fired 172
bars back opened on a chart with no flag on it, under a reply that promised flags, and the dock (which shows the count
sentence only where it sends the member back) said nothing of where the newest flag was.

`said` reads the line's own events (no model call, no reading of the program). Where at least one kind that fired is in
the first view and today's line does not already send the member back, each named kind that fired, draws something
(an alert draws nothing) and does not come back every session, and whose newest mark is `FIRST_VIEW_BARS` bars back or
more, is named with that mark's date, `MAX_NAMED` of them at most, then "and N more":

    "; the newest `Follow-through day`, on 8 Apr, is further back than the chart first shows: scroll back on the chart to
    see it"

Kinds in view are said as before. When every kind is out of view the line's own clause is said, unchanged. The dock
(`dockText.withoutCountLine`) keeps this clause and drops the counts beside it, as it does for the line's own clause.
``DOOR_FAR_MARK_SAID=off``: the line as it was. Never raises."""
from __future__ import annotations

import os
import re
from typing import Any, Mapping, Optional, Sequence

ENV = "DOOR_FAR_MARK_SAID"
#: kinds named, at most; the rest are counted ("and 2 more")
MAX_NAMED = 2
#: the words the dock knows the clause by (`dockText.js` FAR_CLAUSE): keep the two in step
FURTHER = "further back than the chart first shows: scroll back on the chart to see"
#: a label read badly after "the newest" ("the newest New low") is said as "the latest `<label>` signal"
#: (`door_self_verify.LABEL_OPENS_NEWEST`, `dockText.js` LABEL_OPENS_NEWEST)
_OPENS_NEWEST = re.compile(r"\s*(?:new|newest|latest|last|first)\b", re.I)


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def _back(e: Mapping[str, Any]) -> Optional[int]:
    b = e.get("back")
    return b if isinstance(b, int) and not isinstance(b, bool) else None


def said(named: Sequence[Mapping[str, Any]], first: Any) -> str:
    """The clause naming each far kind of ``named`` (the line's events with a member's label), or "" where there is none,
    where no fired kind is in view, or when switched off. ``first``: the chart's first view in bars. Never raises."""
    try:
        if not on() or not isinstance(first, int) or first <= 0:
            return ""
        shown = [e for e in named or [] if e.get("count") and not e.get("unmarked") and _back(e) is not None]
        far = [e for e in shown if _back(e) >= first and not e.get("each_session") and e.get("last")]
        if not far or not any(_back(e) < first or e.get("each_session") for e in shown):
            return ""
        names = [(f"the latest `{e['label']}` signal" if _OPENS_NEWEST.match(str(e["label"]))
                  else f"the newest `{e['label']}`") + f", on {e['last']}" for e in far[:MAX_NAMED]]
        more = len(far) - MAX_NAMED
        listed = (", ".join(names) + f", and {more} more" if more > 0
                  else ", and ".join(names) + ",")
        many = len(far) > 1
        return f"; {listed} {'are' if many else 'is'} {FURTHER} {'them' if many else 'it'}"
    except Exception:                                  # noqa: BLE001 -- not read: the line as it was
        return ""
