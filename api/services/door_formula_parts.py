"""⭐⭐ (2026-12-12, fix lane G, canary "missing part") EVERY ASKED PART IS BUILT, ON THE FORMULA LANE.

session_seasonal-023 asked for half days AND holiday-adjacent sessions; the patch shaded one and said nothing. The formula
lane is the only one whose answer never says which asked part is built by what.

The model now DECLARES it (`FIELD`, on its copy of the tool only: the browser's contract never sees it): each asked part,
HOW the build shows it and WHICH outputs do. The door compares that list with the patch's own structure. No word of the
member's, of a label or of the reply is matched:

  * a part declared shown by an output the patch does not have, or by a mark, a paint, a table or an alert it never makes;
  * a part declared left out for "later" (no limit), or for a limit the capability registry proves false.

⛔ WHAT A FALSE POSITIVE MAY COST (the bar: #4942 called a legend value a missing line): one model call, never the build.
The check runs only on a NEW build that passed every gate with a clean run; that build is KEPT and ships unless the
repair leaves fewer parts unbuilt, runs clean and still has every output the kept build had (`keeps`). Nothing of the
check is said to the member. Every function is total."""
from __future__ import annotations

import logging
from typing import Any, Dict, List, Mapping, Optional

logger = logging.getLogger(__name__)

GATE = "door:formula-parts"
NAME = "parts"
PARTS_MAX, PART_CHARS = 10, 80
#: how a part can be shown. ``value`` is a number in the legend or readout, ``setting`` an input: neither is checked
SHOWN = ("line", "marker", "background", "candles", "fill", "level", "table", "alert", "value", "setting", "not_shown")
#: why a part is not shown
REASONS = ("data_not_held", "cannot_be_drawn", "later")

FIELD: Dict[str, Any] = {
    "type": "array", "maxItems": PARTS_MAX,
    "items": {"type": "object", "additionalProperties": False, "required": ["part", "shown"],
              "properties": {"part": {"type": "string", "maxLength": PART_CHARS},
                             "shown": {"type": "string", "enum": list(SHOWN)},
                             "outputs": {"type": "array", "maxItems": 8, "items": {"type": "string", "maxLength": 40}},
                             "reason": {"type": "string", "enum": list(REASONS)}}},
    "description": (
        "For a NEW indicator only: every separate thing the member ASKED to see, one entry each (two conditions joined "
        "by \"and\" are two parts; each named state, line, mark, table row and alert is a part). `shown`: how your ops "
        "show it; `outputs`: the output keys that do. A part your ops do not show is `not_shown` with its `reason`: "
        "data_not_held (UCT has no such data), cannot_be_drawn (a formula cannot draw it), later (you left it out). "
        "Be exact: UCT checks this list against your ops. Never list a thing the member did not ask for."),
}

#: the ops that make each kind, and the paint channel where the op names one
_MAKES = {"marker": ("set_marker",), "background": ("set_paint", "set_color_rule", "set_color_states"),
          "candles": ("set_paint", "set_color_rule", "set_color_states"), "fill": ("set_fill",),
          "table": ("set_table",), "alert": ("request_alert",)}

#: the kinds an output key must stand behind (a level, a table or a fill may be named by the model's own word)
_BY_KEY = frozenset({"line", "marker", "background", "candles", "alert"})


def take(answer: Any) -> tuple:
    """``(the answer without its list, the list)``: the contract's validator never meets the field."""
    if not isinstance(answer, Mapping) or NAME not in answer:
        return answer, []
    rest = {k: v for k, v in answer.items() if k != NAME}
    raw = answer.get(NAME)
    parts = [dict(p) for p in raw if isinstance(p, Mapping) and isinstance(p.get("part"), str) and p["part"].strip()
             and p.get("shown") in SHOWN] if isinstance(raw, list) else []
    return rest, parts[:PARTS_MAX]


def _ops(envelope: Any) -> List[Mapping[str, Any]]:
    return [o for o in ((envelope or {}).get("ops") or []) if isinstance(o, Mapping)] if isinstance(envelope, Mapping) else []


def outputs_of(envelope: Any) -> Dict[str, bool]:
    """``{output key: is its own line hidden}`` a new build's ops leave."""
    out: Dict[str, bool] = {}
    for o in _ops(envelope):
        if o.get("op") == "create":
            out.update({str(m["key"]): m.get("hidden") is True for m in o.get("outputs") or []
                        if isinstance(m, Mapping) and m.get("key")})
        elif o.get("op") == "add_output" and o.get("key"):
            out[str(o["key"])] = o.get("hidden") is True
        elif o.get("op") == "remove_output":
            out.pop(str(o.get("output")), None)
        elif o.get("op") == "set_style" and isinstance(o.get("hidden"), bool) and str(o.get("output")) in out:
            out[str(o["output"])] = o["hidden"]
    return out


def unbuilt(parts: Any, envelope: Any) -> List[Dict[str, Any]]:
    """The declared parts this new build does not show, each with ``because``. [] on any failure."""
    try:
        have = outputs_of(envelope)
        made = {o.get("op") for o in _ops(envelope)}
        out = []
        for p in parts or []:
            shown, keys = p["shown"], [str(k) for k in p.get("outputs") or []]
            gone = [k for k in keys if k not in have]
            because = None
            if shown == "not_shown":
                if p.get("reason") in (None, "later"):
                    because = "it was left out, and no limit stops it"
                elif p["reason"] == "cannot_be_drawn" and _drawable(p["part"]):
                    because = "UCT's charts do draw it"
            elif gone and len(gone) == len(keys) and shown in _BY_KEY:
                because = f"no output `{gone[0]}` is in the ops"
            elif shown in _MAKES and not made & set(_MAKES[shown]):
                because = f"the ops make no {shown}"
            elif shown == "line" and keys and all(have.get(k) for k in keys):
                because = "its output is hidden"
            if because:
                out.append({**p, "because": because})
        return out
    except Exception:                                  # noqa: BLE001 -- a check never breaks a turn
        logger.exception("[formula-parts] the list could not be checked")
        return []


def _drawable(part: str) -> bool:
    from api.services import capability_registry as cr
    return any(c.get("verdict") == cr.FALSE_LIMIT for c in cr.claims(f"A formula cannot draw {part}", "formula"))


def keeps(parts: Any, envelope: Any, run: Any, before: Mapping[str, Any]) -> bool:
    """May this repaired build replace the kept one (``before``: ``{missing, outputs, ran}``)?"""
    try:
        if getattr(run, "findings", None) or (before["ran"] and not getattr(run, "ran", False)) or not parts:
            return False
        have = outputs_of(envelope)
        same = all(k in have and have[k] <= hidden for k, hidden in before["outputs"].items())   # none lost, none newly hidden
        return same and len(unbuilt(parts, envelope)) < before["missing"]
    except Exception:                                  # noqa: BLE001
        return False


def repair_note(missing: List[Mapping[str, Any]]) -> str:
    named = "; ".join(f"`{p['part']}` ({p['because']})" for p in missing)
    return (f"EVERY PART THE MEMBER ASKED FOR IS BUILT. Not in this build: {named}. Send the whole patch again with each of "
            "these added, and every output you already have kept exactly as it is, under the same key. A part that truly "
            "cannot be built stays `not_shown` with its reason.")
