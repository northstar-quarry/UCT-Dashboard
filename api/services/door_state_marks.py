"""(2027-01-01, a blind ask for one warning when a price is lost) AN ARROW ON EVERY BAR BESIDE AN ALERT THAT FIRES ONCE. The
formula's yes/no output was "the close is at or under the level", its alert fires when that BECOMES true, and its arrow was drawn
on every one of the 95 bars it stayed true while the reply promised the first. The mark and the alert are one event: the build's
one self-check repair is told to draw the bar the condition begins.

Read only on a NEW formula build, only for an output the patch gives both a marker and a `becomes_true` alert, and only when its
bars come in stretches of `RUN` or more on average. ⛔ Never for an ask that wants every such bar. Never raises.
``DOOR_STATE_MARKS`` (default on) is the switch."""
from __future__ import annotations

import logging
import os
import re
from typing import Any, List, Mapping

logger = logging.getLogger(__name__)
ENV = "DOOR_STATE_MARKS"
CODE = "mark-every-bar"
RUN = 4
EVERY = re.compile(r"\b(?:every|each|all(?:\s+the)?)\s+(?:single\s+)?(?:bars?|days?|candles?|closes?|time)\b|\bwhile\b|\bas long as\b|"
                   r"\b(?:shade|highlight|colou?r|paint)\b", re.I)


def on() -> bool:
    return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


def findings(ops: Any, facts: Any, stretches: Any, message: Any) -> List[Any]:
    """``stretches``: ``{output: (bars it was true on, unbroken stretches of them)}`` of the run. At most one `Finding`."""
    try:
        from api.services.door_self_verify import Finding
        rows = [op for op in ops or [] if isinstance(op, Mapping)]
        if not on() or EVERY.search(str(message or "")) or not any(op.get("op") == "create" for op in rows):
            return []
        marked = {op.get("output") for op in rows if op.get("op") == "set_marker"}
        alerts = [op.get("output") for op in rows if op.get("op") == "request_alert" and op.get("triggerPolicy", "becomes_true") == "becomes_true"]
        names = {e.get("key"): e.get("label") for e in (facts or {}).get("events") or []}
        for key in alerts:
            bars, runs = (stretches or {}).get(key) or (0, 0)
            if key in marked and runs and bars >= RUN * runs:
                return [Finding(CODE, str(key), f"`{names.get(key) or key}` marks every bar the condition stays true ({bars} bars), not only the bar it begins",
                                detail=f"Draw the same event the alert fires on: make the tree of `{key}` the condition AND NOT the same condition one bar "
                                       "earlier (offset 1), or a crossUnder / crossOver where it is one value against a level. Keep the "
                                       "condition itself, every other output, the marker and the alert as they are.")]
    except Exception:                                  # noqa: BLE001 -- nothing is said
        logger.info("[self-verify] the marks were not read", exc_info=True)
    return []
