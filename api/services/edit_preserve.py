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


def only_adds(message: Any) -> bool:
    """Do the member's words only ADD to the indicator?"""
    return isinstance(message, str) and bool(ADDS.search(message)) and not TAKES_AWAY.search(message)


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


# ------------------------------------------------------------------------------- an edit changes only what it named
#: ⭐⭐ (2026-12-11, set A edit categories down 10-13 points: edit_followup-005 "make the squares bigger" added a clause and
#: the squeeze-off marks fell from 217 to 4; long_conversation-005 an onset clause nobody asked for; multi_part-004
#: "switch the base to the 21 EMA" also moved the levels and colour thresholds to 2 and 3) THE EDIT'S SCOPE. The patch is
#: read as the aspects it changes (`OP_ASPECT`) and each aspect must be one the member's words reach: a LOOKS ask
#: (size, colour, style, shape, a label) changes no computation; a level moves only when the words name a level or one
#: of its new numbers. Anything else the patch changes on a part the view already draws is a repair finding.

#: what each op changes
OP_ASPECT = {
    "add_clause": "logic", "remove_clause": "logic", "set_output_tree": "logic", "set_slot": "logic",
    "set_input": "logic", "remove_input": "logic", "set_calculation_timeframe": "logic",
    "set_levels": "levels",
    "set_style": "looks", "set_style_preset": "looks", "set_paint": "looks", "set_color_rule": "looks",
    "set_color_states": "looks", "set_fill": "looks", "set_marker": "looks", "set_placement": "looks",
    "rename_output": "looks", "rename_definition": "looks",
}
#: words about how it LOOKS
LOOKS_WORDS = re.compile(
    r"\b(?:bigger|smaller|larger|tiny|thick\w*|thin\w*|wider|narrower|width|size[ds]?|colou?r\w*|red|green|blue|orange|"
    r"yellow|purple|pink|teal|grey|gray|white|black|gold|lime|aqua|cyan|magenta|dark\w*|light\w*|bright\w*|fade\w*|"
    r"dashed|dotted|solid|styles?|opacity|transparen\w*|bold|fonts?|shapes?|dots?|circles?|squares?|triangles?|"
    r"diamonds?|arrows?|crosses|histogram|columns?|area|step(?:ped)?|line\s+instead|instead\s+of\s+(?:a\s+)?"
    r"(?:line|histogram|columns?|dots?)|rename|renamed|call\s+it|name\s+it|title|legend|label(?:led|s)?\s+(?:text|it)|"
    r"pane|overlay|on\s+(?:the\s+)?price|hide|unhide|visible|invisible)\b", re.I)
#: words that reach the computation
LOGIC_WORDS = re.compile(
    r"\b(?:length|period|lookback|window|bars?|days?|weeks?|when|whenever|only|if|unless|cross\w*|above|below|over|"
    r"under|signal|conditions?|rules?|calculat\w*|formula|averages?|ema|sma|wma|rma|vwap|atr|rsi|threshold|levels?|"
    r"percent|ratio|fires?|firing|trigger\w*|filter\w*|based\s+on|reset\w*|source|smooth\w*|first|every|each|"
    r"onset|repaint\w*|confirm\w*|timeframe|daily|weekly|hourly|minutes?)\b|%|\d", re.I)
#: words that name a level
LEVEL_WORDS = re.compile(r"\b(?:levels?|guides?|thresholds?|bands?|zones?|overbought|oversold|lines?\s+at|"
                         r"horizontal|hlines?|midline|zero\s+line)\b", re.I)
_NUMBER = re.compile(r"(?<![\w.])-?\d+(?:\.\d+)?")


def looks_only(message: Any) -> bool:
    """Do the member's words ask only about how it LOOKS (and reach no computation)?"""
    return isinstance(message, str) and bool(LOOKS_WORDS.search(message)) and not LOGIC_WORDS.search(message)


def _op_value(v: Any) -> Any:
    return v.get("value") if isinstance(v, Mapping) else v


def unasked_changes(envelope: Any, message: Any, view: Any) -> List[str]:
    """What this patch changes on what the view already draws that the member's words do not reach, in plain words
    ([] when nothing; a first build, with nothing drawn before, is never read). Never raises ([])."""
    try:
        if not isinstance(envelope, Mapping) or envelope.get("disposition") not in (None, "change"):
            return []
        if not isinstance(message, str) or not message.strip():
            return []
        drawn = _visible(view)
        levels = _levels(view)
        if not drawn and not levels:
            return []
        looks = looks_only(message)
        said = {float(n) for n in _NUMBER.findall(message)}
        out: List[str] = []
        for op in envelope.get("ops") or []:
            if not isinstance(op, Mapping):
                continue
            name = op.get("op")
            aspect = OP_ASPECT.get(name)
            key = op.get("output") or op.get("key") or op.get("input")
            if aspect == "logic" and looks and (key in drawn or name in ("set_input", "remove_input", "set_slot",
                                                                         "set_calculation_timeframe")):
                what = f"how {key!r} is computed" if key in drawn else "a setting the computation reads"
                out.append(f"{what} ({name})")
            elif aspect == "levels" and levels:
                new = [float(_op_value(v)) for v in op.get("values") or []
                       if isinstance(_op_value(v), (int, float)) and not isinstance(_op_value(v), bool)]
                moved = sorted(set(new) ^ set(levels))
                if moved and not LEVEL_WORDS.search(message) and not (set(new) - set(levels)) & said:
                    out.append("the levels (" + ", ".join(f"{v:g}" for v in levels) + " became "
                               + (", ".join(f"{v:g}" for v in new) or "none") + ")")
        return list(dict.fromkeys(out))
    except Exception:                                   # noqa: BLE001
        return []


def change_text(changed: List[str], message: Any) -> str:
    """What the repair call is told of an edit that reached past its ask."""
    return (f"the member asked {str(message)[:160]!r}, but this patch also changes {'; '.join(changed)}, which those words "
            "do not ask for. An edit changes ONLY what was asked: send just the ops the ask needs and leave every other "
            "part exactly as it is (its computation, its conditions, its levels and its settings).")


#: what the member reads when the last attempt still changed what was not asked
CHANGED_LINE = "Note: this change also altered {what}, which you did not ask to change; say the word and I'll put it back."


def repair_text(lost: List[str]) -> str:
    """What the repair call is told."""
    return (f"the member's words only ADD to the indicator, but this patch also takes away {'; '.join(lost)}. Keep "
            "everything the member did not name: add the new part with add_output / set_marker / add_clause, and to add "
            "a level send set_levels with the levels already there AND the new one. Take nothing away unless asked.")


#: what the member reads when the last attempt still took something away
SHIPPED_LINE = "Note: this change also took away {what}, which you did not ask to remove; say the word and I'll put it back."
