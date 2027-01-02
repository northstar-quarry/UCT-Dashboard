# -*- coding: utf-8 -*-
"""⭐⭐ (2026-12-11, REPORT-1200 "follow-up edit broke something": 30 FAIL on set A, 31 on held-out B) AN EDIT THAT ONLY
ADDS KEEPS EVERYTHING IT DID NOT NAME.

Set A's follow-ups that broke the build by taking something away the member never asked to lose:
volatility_regime-001 ("add an Extreme regime above 95" cleared the 33/67 guide lines), long_conversation-013 ("add 80
and 20 lines" replaced the levels the pane had; "mark crosses of %K over %D" removed outputs), multi_timeframe-005 ("add
a label at 100%" dropped the 100 level). The rule: when the member's words only ADD (add, also, mark, show, label, ...)
and say nothing of removing, replacing, changing or moving, the patch may not remove or hide anything the view draws.
Such a patch goes back for its one repair (`definition_conversation.check_unasked_removals`, a soft gate: the last
attempt ships, with a line saying what was taken out).

Pure functions; ⛔ NEVER RAISES.
"""
from __future__ import annotations

import re
from typing import Any, Dict, List, Mapping

#: a follow-up that ADDS
ADDS = re.compile(r"^\s*(?:(?:and|also|now|then|please|pls|can\s+you|could\s+you|i\s+want\s+to|let'?s)\s+)*"
                  r"(?:add|also|plus|include|put|show|mark|draw|overlay|label|highlight|plot|flag|tag|alert|"
                  r"give\s+me|stack)\b|\b(?:as\s+well|too|in\s+addition|on\s+top)\b", re.I)
#: ...unless the words also take away, replace, change or move something
TAKES_AWAY = re.compile(r"\b(?:remove|drop|delete|hide|take\s+(?:out|off|away)|without|get\s+rid|no\s+more|only|"
                        r"instead|replace|swap|turn\s+\w+(?:\s+\w+)?\s+into|convert|change|move|switch|undo|reset|"
                        r"revert|back\s+to|clear|lose|rather|just|stop|keep\s+only|in\s+place\s+of|not\s+the)\b", re.I)

#: ⭐⭐ (2026-12-23, saved rig drives: "forget the <part>" removed a setting with the part, and the edit-lost repair put the
#: setting back with nothing reading it, in every sample) more words that take something away. A reminder ("don't forget
#: to ...", "never forget the colour") and "forgot" take nothing away. Kill switch: ``DOOR_FORGET_TAKES=off``.
FORGET_TAKES_ENV = "DOOR_FORGET_TAKES"
MORE_TAKES_AWAY = re.compile(r"(?<!n't )(?<!n\u2019t )(?<!not )(?<!never )\bforget\b(?!\s+to\b)|\b(?:ditch|scrap|kill|nix)\b|"
                             r"\bno\s+need\s+for\b|\b(?:don'?t|do\s+not)\s+need\s+(?:the|that|this|those|these|it|them|any)\b", re.I)


def takes_away(message: Any) -> bool:
    """Do the member's words take something away (`TAKES_AWAY`, and `MORE_TAKES_AWAY` unless switched off)?"""
    if not isinstance(message, str):
        return False
    if TAKES_AWAY.search(message):
        return True
    import os                                      # noqa: PLC0415
    on = (os.environ.get(FORGET_TAKES_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    return on and bool(MORE_TAKES_AWAY.search(message))


#: (2027-01-01, edit_followup-002: a request to move one line elsewhere read as words that take something away, so a colour setting the
#: rewrite dropped was never asked back) a part moved to a place is still there: this "move" takes nothing away
_MOVED_TO_A_PLACE = re.compile(r"\b(?:move|switch)\b(?=[^.;!?]{0,60}\b(?:panes?|panels?|below|above|under(?:neath)?|top|bottom|left|right|corner|"
                               r"(?:price|main)\s+chart|own\s+(?:window|scale|axis))\b)", re.I)


def takes_a_part_away(message: Any) -> bool:
    """`takes_away`, with a part only moved to another place left out."""
    return isinstance(message, str) and takes_away(_MOVED_TO_A_PLACE.sub(" ", message))


def only_adds(message: Any) -> bool:
    """Do the member's words only ADD to the indicator?"""
    return isinstance(message, str) and bool(ADDS.search(message)) and not takes_away(message)


def _levels(view: Any) -> List[float]:
    d = view.get("definition") if isinstance(view, Mapping) else None
    vals = (d or {}).get("levels") or []
    return [float(v) for v in vals if isinstance(v, (int, float)) and not isinstance(v, bool)]


def _visible(view: Any) -> Dict[str, Mapping[str, Any]]:
    d = view.get("definition") if isinstance(view, Mapping) else None
    out: Dict[str, Mapping[str, Any]] = {}
    for o in (d or {}).get("outputs") or []:
        if isinstance(o, Mapping) and isinstance(o.get("key"), str) and not o.get("role") and \
                (o.get("presentation") or {}).get("hidden") is not True:
            out[o["key"]] = o
    return out


def unasked_removals(envelope: Any, message: Any, view: Any) -> List[str]:
    """What this patch takes away from the view that an ADD-only follow-up never asked to lose, in plain words
    ([] when nothing, or when the words do more than add). Never raises ([])."""
    try:
        if not only_adds(message) or not isinstance(envelope, Mapping):
            return []
        if envelope.get("disposition") not in (None, "change"):
            return []
        visible = _visible(view)
        levels = _levels(view)
        # a level re-drawn as a line of its own (`add_output` of a constant) is kept, not lost
        constants = {float(o["tree"]["value"]) for o in envelope.get("ops") or []
                     if isinstance(o, Mapping) and o.get("op") == "add_output" and isinstance(o.get("tree"), Mapping)
                     and o["tree"].get("type") == "num" and isinstance(o["tree"].get("value"), (int, float))}
        out: List[str] = []
        for op in envelope.get("ops") or []:
            if not isinstance(op, Mapping):
                continue
            name, key = op.get("op"), op.get("output")
            if name == "remove_output" and key in visible:
                out.append(f"the line {key!r}")
            elif name == "set_style" and op.get("hidden") is True and key in visible:
                out.append(f"the line {key!r} (hidden)")
            elif name in ("remove_paint", "remove_marker", "remove_fill", "remove_table"):
                out.append({"remove_paint": "a colour paint", "remove_marker": "a marker", "remove_fill": "a fill",
                            "remove_table": "the table"}[name] + (f" on {key!r}" if key else ""))
            elif name == "remove_clause":
                out.append(f"a condition of {key!r}" if key else "a condition")
            elif name == "set_color_states" and op.get("states") == []:
                out.append("colours by state" + (f" on {key!r}" if key else ""))
            elif name == "set_color_rule" and op.get("rule") == "none":
                out.append("a colour rule" + (f" on {key!r}" if key else ""))
            elif name == "set_levels" and levels:
                new = [float(v.get("value") if isinstance(v, Mapping) else v) for v in op.get("values") or []
                       if isinstance(v if not isinstance(v, Mapping) else v.get("value"), (int, float))]
                lost = [v for v in levels if v not in new and v not in constants]
                if lost:
                    out.append("the level" + ("s" if len(lost) > 1 else "") + " at " + ", ".join(f"{v:g}" for v in lost))
        return out
    except Exception:                                   # noqa: BLE001
        return []


def repair_text(lost: List[str]) -> str:
    """What the repair call is told."""
    return (f"the member's words only ADD to the indicator, but this patch also takes away {'; '.join(lost)}. Keep "
            "everything the member did not name: add the new part with add_output / set_marker / add_clause, and to add "
            "a level send set_levels with the levels already there AND the new one. Take nothing away unless asked.")


#: what the member reads when the last attempt still took something away
SHIPPED_LINE = "Note: this change also took away {what}; say the word and I'll put it back."
