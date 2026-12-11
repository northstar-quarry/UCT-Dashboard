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


def repair_text(lost: List[str]) -> str:
    """What the repair call is told."""
    return (f"the member's words only ADD to the indicator, but this patch also takes away {'; '.join(lost)}. Keep "
            "everything the member did not name: add the new part with add_output / set_marker / add_clause, and to add "
            "a level send set_levels with the levels already there AND the new one. Take nothing away unless asked.")


#: what the member reads when the last attempt still took something away
SHIPPED_LINE = "Note: this change also took away {what}, which you did not ask to remove; say the word and I'll put it back."


# ── ⭐⭐ (2026-12-11, REPORT-1200 follow-up edits, the script lanes) AN EDIT OF A SCRIPT PATCHES IT ─────────────────────
# session_seasonal-022: "compare up vs down days" after a last-hour highlight came back as a NEW program (the highlight
# and its table gone, "Replaced the last-hour highlight"); drawing_set-009: "colour the support green and resistance red"
# made two hidden helper plots visible. An edit keeps every part of the working script the member did not ask to take
# out (a build whose outputs are all gone was REPLACED, not edited), and a part drawn invisibly stays invisible unless
# the words ask to show it. Read by the two script lanes' rewrite repair (`script_conversation.rewrite_note`) and, when
# the repair still loses something, said after the reply (`script_conversation.with_kept_line`).

#: words that ask to take parts out of a script, or to start it again
REMOVES = re.compile(r"\b(?:remove|drop|delete|hide|take\s+(?:out|off|away)|without|get\s+rid|no\s+more|only|instead|"
                     r"replace|swap|turn\s+\w+(?:\s+\w+)?\s+into|convert|rather|keep\s+only|in\s+place\s+of|"
                     r"start\s+(?:over|again)|from\s+scratch|rebuild|rewrite|re-?do|scrap|undo|revert|"
                     r"just\s+(?:show|keep|the))\b", re.I)
#: words that ask to show something
SHOWS = re.compile(r"\b(?:show|unhide|un-hide|display|visible|reveal|make\s+\w+(?:\s+\w+)?\s+(?:visible|appear)|"
                   r"plot\s+(?:the|it|them)|bring\s+back)\b", re.I)

_JS_OUTPUTS = re.compile(r"\boutputs\s*:\s*\{")
_JS_DRAW = re.compile(r"\bbar\s*\.\s*(line|label|box|table|polyline|fill)\s*\(")
_PINE_PLOT = re.compile(r"(?m)^[^/\n]*?\b(plot|plotshape|plotchar|plotarrow|plotcandle|plotbar|hline)\s*\(")
_PINE_DRAW = re.compile(r"\b(line|label|box|table|polyline|linefill)\s*\.\s*new\s*\(")
_DRAW_WORDS = {"line": "lines", "label": "labels", "box": "boxes", "table": "table", "polyline": "polylines",
               "fill": "fills", "linefill": "fills"}


def _balanced(text: str, start: int, open_ch: str = "(", close_ch: str = ")") -> str:
    """The text from ``start`` (just past an opening bracket) to its matching close (strings skipped)."""
    depth, i, quote = 1, start, None
    while i < len(text):
        c = text[i]
        if quote:
            if c == "\\":
                i += 2
                continue
            if c == quote:
                quote = None
        elif c in "'\"`":
            quote = c
        elif c == open_ch:
            depth += 1
        elif c == close_ch:
            depth -= 1
            if depth == 0:
                return text[start:i]
        i += 1
    return text[start:]


def _invisible_colour(spec: str) -> bool:
    return bool(re.search(r"#[0-9a-fA-F]{6}00\b|color\.new\([^()]*(?:\([^()]*\))?[^()]*,\s*100\s*\)|"
                          r"\bcolor\s*[:=]\s*na\b|display\s*=\s*display\.none", spec))


def script_parts(source: Any, lane: str) -> Dict[str, Any]:
    """``{"outputs": {name: hidden?}, "drawings": {kind, ...}}`` of a script: a JavaScript program's outputs by key (hidden
    when ``hidden: true`` or drawn in a fully transparent colour) and the kinds of drawing it makes; a Pine script's
    plots by title (hidden when ``display.none`` or a colour at 100% transparency) and the kinds of ``*.new`` drawing.
    Never raises (empty parts)."""
    out: Dict[str, Any] = {"outputs": {}, "drawings": set()}
    try:
        text = source if isinstance(source, str) else ""
        if lane == "js":
            m = _JS_OUTPUTS.search(text)
            if m:
                body = _balanced(text, m.end(), "{", "}")
                i = 0
                for km in re.finditer(r"(?:^|[,{\s])([A-Za-z_$][\w$]*)\s*:\s*\{", body):
                    if km.start() < i:
                        continue
                    spec = _balanced(body, km.end(), "{", "}")
                    i = km.end() + len(spec)
                    out["outputs"][km.group(1)] = bool(re.search(r"\bhidden\s*:\s*true\b", spec)) or _invisible_colour(spec)
            out["drawings"] = {m.group(1) for m in _JS_DRAW.finditer(text)}
        else:
            for m in _PINE_PLOT.finditer(text):
                args = _balanced(text, m.end())
                title = re.search(r"\btitle\s*=\s*([\"'])(.*?)\1", args) or re.search(r",\s*([\"'])(.*?)\1", args)
                name = title.group(2) if title else f"{m.group(1)} {len(out['outputs']) + 1}"
                out["outputs"][name] = _invisible_colour(args)
            out["drawings"] = {m.group(1) for m in _PINE_DRAW.finditer(text)}
    except Exception:                                  # noqa: BLE001
        return {"outputs": {}, "drawings": set()}
    return out


def _labels(source: Any, lane: str) -> set:
    """The labels a JavaScript program's outputs carry (a renamed key keeps its label)."""
    if lane != "js" or not isinstance(source, str):
        return set()
    m = _JS_OUTPUTS.search(source)
    body = _balanced(source, m.end(), "{", "}") if m else ""
    return {x.strip().lower() for x in re.findall(r"\blabel\s*:\s*['\"]([^'\"]+)['\"]", body)}


#: a REPLACED build keeps less than this share of the working script's lines (`script_conversation.kept_lines`)
REPLACED_KEPT_SHARE = 0.25


def script_losses(prior: Any, new: Any, lane: str, message: Any) -> List[str]:
    """What an EDIT of a script did that the member's words did not ask for, in plain words: the build REPLACED (none
    of its two or more visible outputs kept by key or label, and under a quarter of its lines; unless the words take
    something out or start again), or a part drawn invisibly now shown (unless the words ask to show something). A
    single output renamed or reworked is an edit, not a loss (the corpus check: those read as renames). [] when nothing.
    Never raises ([])."""
    try:
        from api.services import script_conversation as sc
        words = message if isinstance(message, str) else ""
        before, after = script_parts(prior, lane), script_parts(new, lane)
        said: List[str] = []
        visible = [k for k, hidden in before["outputs"].items() if not hidden]
        if len(visible) >= 2 and not REMOVES.search(words):
            labels = _labels(new, lane)
            kept_any = any(k in after["outputs"] for k in visible) or bool(_labels(prior, lane) & labels)
            kept, total = sc.kept_lines(prior, new)
            if not kept_any and total and kept < total * REPLACED_KEPT_SHARE:
                said.append("the build it replaced (" + ", ".join(f"'{k}'" for k in visible) + " are gone)")
        if not SHOWS.search(words):
            shown = [k for k, hidden in before["outputs"].items() if hidden and after["outputs"].get(k) is False]
            if shown:
                said.append(("the hidden helper " if len(shown) == 1 else "the hidden helpers ")
                            + ", ".join(f"'{k}'" for k in shown) + " (now drawn)")
        return said
    except Exception:                                  # noqa: BLE001
        return []


def script_repair_text(losses: List[str], label: str) -> str:
    """The repair note for an edit of a script that lost or showed parts nobody asked about."""
    return (f"[{label}:edit] This edit also changed parts of the member's script the request never named: "
            + "; ".join(losses) + ". An edit patches the working script, never builds a new one: keep every part "
            "the member did not ask about as it was (a hidden one stays hidden) and make only the asked change, returning "
            "the whole script.")


SCRIPT_SHIPPED_LINE = ("Note: this change also affected {what}, which you did not ask about; say the word and I'll put "
                       "it back as it was.")


# ── ⭐⭐ (2026-12-11, REPORT-1200 long_conversation-015) A COMPANION FOLLOWS ITS BENCH, OR IS SAID ─────────────────────
# "change bands to 2.5 std" changed the Bollinger Bands on the bench; the %B companion beside them kept its own 2, so
# the two disagreed until the member asked again. A formula edit that moves a number from OLD to NEW, beside a companion
# script that computes the same study and holds OLD as a setting's default (and nowhere NEW), is said after the reply.

_FAMILY = re.compile(r"^[a-z]+")


def _old_slot_values(view: Any) -> Dict[str, Any]:
    from api.services import definition_conversation as dc
    d = view.get("definition") if isinstance(view, Mapping) else None
    found: Dict[str, Any] = {}
    for o in (d or {}).get("outputs") or []:
        if isinstance(o, Mapping) and isinstance(o.get("key"), str):
            for sid, val in dc._slots_of_tree(o["key"], o.get("ast") or o.get("tree")):
                found[sid] = val
    return found


def _families(view: Any) -> set:
    d = view.get("definition") if isinstance(view, Mapping) else None
    names: set = set()

    def walk(n: Any) -> None:
        if isinstance(n, Mapping):
            if n.get("type") == "call" and isinstance(n.get("name"), str):
                m = _FAMILY.match(n["name"])
                if m and len(m.group(0)) >= 2:
                    names.add(m.group(0).lower())
            for a in n.get("args") or []:
                walk(a)
    for o in (d or {}).get("outputs") or []:
        if isinstance(o, Mapping):
            walk(o.get("ast") or o.get("tree"))
    return names


def _setting_defaults(source: str, lane: str) -> List[tuple]:
    """``(name, default)`` of a script's numeric settings."""
    found: List[tuple] = []
    if lane == "js":
        for m in re.finditer(r"([A-Za-z_$][\w$]*)\s*:\s*\{[^{}]*?\btype\s*:\s*['\"](?:int|float|number)['\"][^{}]*?"
                             r"\bdefault\s*:\s*(-?\d+(?:\.\d+)?)[^{}]*?\}", source):
            label = re.search(r"\blabel\s*:\s*['\"]([^'\"]+)['\"]", m.group(0))
            found.append((label.group(1) if label else m.group(1), float(m.group(2))))
    else:
        for m in re.finditer(r"\binput(?:\.int|\.float)?\s*\(\s*(?:defval\s*=\s*)?(-?\d+(?:\.\d+)?)([^)\n]*)", source):
            title = re.search(r"([\"'])(.*?)\1", m.group(2))
            found.append((title.group(2) if title else "a setting", float(m.group(1))))
    return found


def companion_stale(envelope: Any, view: Any, companion: Any) -> List[tuple]:
    """``(companion name, setting, old, new)`` for each number a formula patch moved that the companion beside it (same
    study) still holds as a setting's default. [] when none. Never raises ([])."""
    try:
        if not isinstance(companion, Mapping) or companion.get("companion") is not True:
            return []
        source, lane = str(companion.get("source") or ""), companion.get("lane")
        if lane not in ("js", "pine") or not isinstance(envelope, Mapping):
            return []
        families = _families(view)
        if not families or not any(re.search(r"\b(?:ta\s*\.\s*)" + re.escape(f) + r"\w*\s*\(", source, re.I)
                                   for f in families):
            return []
        old = _old_slot_values(view)
        settings = _setting_defaults(source, lane)
        out: List[tuple] = []
        for op in envelope.get("ops") or []:
            if not (isinstance(op, Mapping) and op.get("op") == "set_slot"):
                continue
            new, was = op.get("value"), old.get(op.get("slot"))
            if not all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in (new, was)) or new == was:
                continue
            if any(d == float(new) for _, d in settings):
                continue
            for name, d in settings:
                row = (str(companion.get("name") or "the companion"), name, was, new)
                if d == float(was) and row not in out:
                    out.append(row)
        return out
    except Exception:                                  # noqa: BLE001
        return []


COMPANION_LINE = ("Note: {name} beside it still uses {old:g} for its {setting} setting; say the word and I'll change "
                  "it to {new:g} too.")


def with_companion_said(result: Any, view: Any, companion: Any) -> Any:
    """``result`` with `COMPANION_LINE` after the reply for each stale companion setting (a formula change only)."""
    try:
        if not isinstance(result, Mapping) or not result.get("ok") or result.get("script"):
            return result
        stale = companion_stale(result.get("envelope"), view, companion)
        if not stale:
            return result
        lines = " ".join(COMPANION_LINE.format(name=n, setting=s, old=o, new=v) for n, s, o, v in stale[:2])
        out = dict(result)
        out["reply"] = (str(out.get("reply") or "").rstrip() + " " + lines).strip()
        if isinstance(out.get("envelope"), Mapping):
            out["envelope"] = {**out["envelope"], "reply": out["reply"]}
        return out
    except Exception:                                  # noqa: BLE001
        return result
