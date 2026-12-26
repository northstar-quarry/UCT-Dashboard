"""(2026-12-25, rig grades on level asks: "which line is the stop?", "the levels carry no price") LEVEL LINES CARRY A
NAME AND A PRICE AT THEIR RIGHT END, by the lane's one self-check repair, only where the run's own record says so.

A build asked for levels (an entry, a stop, a target, support and resistance) drew them with ``bar.line`` on the price
chart as flat lines reaching the newest bar, with no label at any of them and no ``legend: true`` value: a member sees
two or more coloured lines and cannot tell which is which or read its price. On the stored rig builds since #6165 the
shape stood on capability-N086 (23 builds), N155 (4), N110 (1) and others; the builds of the same asks that label each
line ("Entry 349.50") were not graded down for it.

THE FACT (`check`, kept in the verdict's facts under `FACT` through `door_in_view.with_fact`, from the run the door
already made; no model call): at least `LEVELS_MIN` and at most `LEVELS_MAX` distinct prices of flat ``bar.line``
drawings standing after the last bar on the price chart, each reaching the newest bar (or carried right), longer than
a one-bar stub (`door_short_line` owns those), with no standing label at any of those prices.

THE FINDING (`findings`): one `door_self_verify.Finding` (`CODE`) added to the turn's self-check findings, so it rides
the lane's ONE repair round (`script_js_conversation.js_turn`) and never makes a call of its own; the repair asks for a
``bar.label`` at each line's right end, in the line's colour, reading its name and price. None when:
* the member's words, this turn or before, ask for no labels or text (`NO_LABEL_WORDS`), or ask for no level (`ASKED`);
* the program declares a ``legend: true`` value or the run stands a label at any line's price (it labels them already).

If the repair does not land, nothing is said: this is a finding for the repair only (`door_self_verify.off_line` never
reads it). Kill switch ``DOOR_LEVEL_LABELS=off``: no fact, no finding. Route tag (`definition_conversation.JS_STEP_FLAGS`):
``level_labels_repaired``. Never raises.
"""
from __future__ import annotations

import logging
import math
import os
import re
from typing import Any, Dict, Iterable, List, Mapping, Optional

logger = logging.getLogger(__name__)

ENV = "DOOR_LEVEL_LABELS"
FACT = "level_lines"
CODE = "level-lines-unlabelled"
REPAIRED = "level_labels_repaired"
LEVELS_MIN = 2
LEVELS_MAX = 6
#: a label stands at a line's price when it is within this share of the price (a label sits on, above or below it)
AT_PRICE = 0.004

#: the member asked for levels
ASKED = re.compile(
    r"\b(?:levels?|entry|entries|stops?|stop[- ]loss|targets?|take[- ]profit|support|resistance|pivots?|ceiling|floor|"
    r"thresholds?|triggers?|breakout (?:price|line)|buy point|risk)\b", re.I)
#: ...or asked for no label, no text, a clean chart
NO_LABEL_WORDS = re.compile(
    r"\b(?:no|without|skip|remove|drop|hide|don'?t (?:want|need|add|show))\s+(?:the\s+|any\s+)?(?:price\s+)?"
    r"(?:labels?|text|tags?|names?|prices?)\b|\bunlabell?ed\b|\blines? only\b|\bjust the lines?\b", re.I)
_LEGEND_VALUE = re.compile(r"\blegend\s*:\s*true\b")

REPAIR = ("TO FIX: the member cannot tell these lines apart or read their prices. At each line's right end (the newest "
          "bar it reaches) add one bar.label in the line's own colour reading its name and its price (\"Stop 41.20\"), "
          "drawn once from the newest bar so the labels are not repeated across history; change nothing else.")


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def _words(message: Any, earlier: Iterable[Any] = ()) -> str:
    return " ".join(str(t) for t in [message, *list(earlier or [])] if isinstance(t, str))


def _num(v: Any) -> Optional[float]:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def check(drawings: Any, meta: Any, newest: Any) -> Optional[Dict[str, Any]]:
    """THE FACT: ``{"levels": [price, ...]}`` (sorted) for a run that stands `LEVELS_MIN`..`LEVELS_MAX` unlabelled flat
    level lines on the price chart reaching bar ``newest``; None otherwise or on any doubt. Never raises."""
    try:
        if not on() or not isinstance(drawings, Mapping) or _num(newest) is None:
            return None
        from api.services import door_in_view as div
        rows = drawings.get(div.STAND)
        if not isinstance(rows, list):
            return None
        price_pane = isinstance(meta, Mapping) and meta.get("pane") == "price"
        levels: List[float] = []
        labels: List[float] = []
        for r in rows:
            if not isinstance(r, Mapping) or not isinstance(r.get("g"), (list, tuple)) or len(r["g"]) != 4:
                continue
            x1, y1, x2, y2 = (_num(v) for v in r["g"])
            if r.get("k") == "label" and y1 is not None:
                labels.append(y1)
            if r.get("k") != "line" or None in (x1, y1, x2, y2) or y1 != y2 or not (price_pane or r.get("p")):
                continue
            reaches = max(x1, x2) >= float(newest) - 1 or r.get("e") in ("right", "both")
            if reaches and (abs(x2 - x1) > 1 or r.get("e") in ("right", "both")):
                levels.append(round(y1, 6))
        levels = sorted(set(levels))
        if not LEVELS_MIN <= len(levels) <= LEVELS_MAX:
            return None
        if any(abs(y - p) <= AT_PRICE * max(abs(p), 1e-9) for p in levels for y in labels):
            return None                                # it labels them already
        return {"levels": levels}
    except Exception:                                  # noqa: BLE001 -- a fact that cannot be read is not used
        logger.debug("[level-labels] no fact", exc_info=True)
        return None


def with_fact(facts: Any, drawings: Any, meta: Any, bars: Any) -> Any:
    """``facts`` with this run's fact under `FACT` (and without an earlier run's). Never raises."""
    try:
        out = {k: v for k, v in dict(facts).items() if k != FACT}
        n = len(bars) if isinstance(bars, (list, tuple)) else None
        got = check(drawings, meta, n - 1 if n else None)
        return {**out, FACT: got} if got else out
    except Exception:                                  # noqa: BLE001
        return facts


def finding(facts: Any, source: Any, message: Any, earlier: Iterable[Any] = ()) -> Optional[Dict[str, Any]]:
    """``{"code", "levels"}`` where the fact holds, the member asked for levels and not for no labels, and the program
    shows no ``legend: true`` value; None otherwise. Never raises."""
    try:
        if not on() or not isinstance(facts, Mapping) or not isinstance(facts.get(FACT), Mapping):
            return None
        words = _words(message, earlier)
        if not ASKED.search(words) or NO_LABEL_WORDS.search(words):
            return None
        if not isinstance(source, str) or _LEGEND_VALUE.search(source):
            return None
        levels = [float(y) for y in facts[FACT].get("levels") or []]
        return {"code": CODE, "levels": levels} if len(levels) >= LEVELS_MIN else None
    except Exception:                                  # noqa: BLE001
        return None


def findings(facts: Any, source: Any, message: Any, earlier: Iterable[Any] = ()) -> List[Any]:
    """`door_self_verify.Finding`s (`CODE`, at most one) for the lane's one self-check repair. Never raises."""
    try:
        f = finding(facts, source, message, earlier)
        if not f:
            return []
        from api.services import door_in_view as div
        from api.services.door_self_verify import Finding
        prices = [div.price(y) for y in f["levels"]]
        listed = ", ".join(prices[:-1]) + " and " + prices[-1]
        sentence = f"its level lines at {listed} carry no name or price where they end, so none can be told apart"
        return [Finding(CODE, "levels", sentence, detail=REPAIR)]
    except Exception:                                  # noqa: BLE001
        return []
