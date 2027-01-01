"""A YES/NO ADDED TO AN INDICATOR ON THE CANDLES IS A MARKER, OR NOTHING AT ALL: never a line from 0 to 1.

(2027-01-01, alerts-001 of a fresh run.) A second alert asked for beside the first came back as `add_output` with a yes/no formula
and `request_alert`, and nothing said how it looks. An output with no look is a line, so a flat line at 0 and 1 joined candles
near 300, under a reply that said "it draws nothing on the chart"; the self-check saw it ("runs 0 to 1 on the price pane"), said
so, and the turn's one repair was not spent on it. What the look should be is settled by the words already there: the reply says
it draws nothing, so it is hidden (an alert reads a hidden output all the same); otherwise it is a small marker on the bars it is
true on, and the door says so. No model call.
"""
from __future__ import annotations

import logging
import re
from typing import Any, Mapping, Tuple

logger = logging.getLogger(__name__)

#: the ops that read an output without saying how it looks
_READS = ("request_alert", "request_info_value", "rename_output")
_DRAWS_NOTHING = re.compile(r"\b(?:it|this|that|which|and)\s+(?:draws|shows|adds|plots)\s+nothing\b|\bnothing\s+(?:new\s+)?(?:is\s+)?"
                            r"(?:drawn|added|shown)\s+(?:on|to)\s+the\s+chart\b|\b(?:not|never|isn't)\s+(?:drawn|shown|plotted)\s+on\s+the\s+chart\b",
                            re.I)
_DOWN = re.compile(r"\b(?:below|under|down\w*|break\s?down|bear\w*|sell|short|loses?|lost|falls?|lower|exit|stop)\b", re.I)
NOTE = "Drawn as a small marker {where} each bar it is true on."


def _on_candles(view: Any, ops: list) -> bool:
    definition = view.get("definition") if isinstance(view, Mapping) else None
    at = (definition or {}).get("placement")
    at = at.get("target") if isinstance(at, Mapping) else at
    for o in ops:
        if o.get("op") == "set_placement":
            at = o.get("target")
    return at == "price"


def _named(node: Any, key: str) -> bool:
    if isinstance(node, Mapping):
        return any((k != "op" and v == key) or _named(v, key) for k, v in node.items())
    return isinstance(node, list) and any(_named(v, key) for v in node)


def mended(envelope: Any, view: Any) -> Tuple[Any, int]:
    """``(envelope, how many added yes/no outputs were given a look)``. Never raises (the envelope as it came)."""
    try:
        ops = [o for o in (envelope.get("ops") or []) if isinstance(o, Mapping)]
        added = [o for o in ops if o.get("op") == "add_output" and not o.get("hidden") and isinstance(o.get("tree"), Mapping)]
        if not added or not _on_candles(view, ops):
            return envelope, 0
        from api.services import ast_table, scan_definition
        from api.services import definition_conversation as dc
        out, notes, looked = [], [], 0
        quiet = bool(_DRAWS_NOTHING.search(str(envelope.get("reply") or "")))
        for o in envelope["ops"]:
            out.append(o)
            if not any(o is a for a in added):
                continue
            key, tree = o.get("key"), o["tree"]
            if tree.get("type") == "num" or not scan_definition.is_boolean_tree(tree, ast_table.TABLE):
                continue
            # another op says how it looks, or another formula, colour or label reads it: its look is theirs to say
            if any(_named({k: v for k, v in x.items() if k != "key" or x is not o}, key) for x in ops if x is not o and x.get("op") not in _READS):
                continue
            looked += 1
            if quiet:
                out[-1] = {**o, "hidden": True}
                continue
            down = bool(_DOWN.search(str(o.get("label") or "")))
            out.append({"op": "set_marker", "output": key, "shape": "triangleDown" if down else "triangleUp",
                        "position": "aboveBar" if down else "belowBar", "color": "#ef5350" if down else "#089981"})
            notes.append({"text": NOTE.format(where="above" if down else "below"), "output": key})
        if not looked:
            return envelope, 0
        return dc._with_door_notes({**envelope, "ops": out}, notes), looked
    except Exception:                                  # noqa: BLE001 -- the patch as it came
        logger.debug("[added-condition] left as it came", exc_info=True)
        return envelope, 0
