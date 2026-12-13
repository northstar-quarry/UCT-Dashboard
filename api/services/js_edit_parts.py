"""⭐⭐ (2026-12-12, plan-beat-deepvue D) AN EDIT KEEPS ITS PARTS.

"Follow-up broke something" was 5 of the 37 fails of the latest 100 fresh ideas: "add a signal line" came back without
the histogram, "make the labels bigger" without the alert, "colour the bars" with the oscillator moved onto the candles.
An edit of a JavaScript indicator keeps every earlier OUTPUT, PANE, DRAWING family and ALERT (and setting: S4,
`script_settings_pass.lost_settings`) unless the member's ask removes it. This is checked mechanically, on the program
the edit came back with; a part lost gets ONE repair, the program that lost it as its fallback, and a part still lost
after it is said in the reply.

What a part is, read off the program (comments never read):
* an output: its key (a renamed key with the same label and kind is the same output);
* a pane: the indicator's own pane (``pane: 'own'``), the price pane (``pane: 'price'``), and any output's own ``pane``;
* a drawing family: ``bar.label`` / ``bar.line`` / ``bar.box`` / ``bar.table`` / ``bar.polyline`` calls;
* an alert: ``bar.alert(...)`` calls.

The ask removes a part when it holds a removal word ("remove", "drop", "without", "instead", "replace", "only show")
and names the part (its key, a word of its label, or its kind: "the histogram", "the labels", "the alert"). An ask that
starts over ("from scratch", "a new indicator") or keeps only some parts removes everything it does not name.
NEVER raises out of a public function.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Dict, List, Mapping, Optional, Set, Tuple

#: the words that remove a part (with `script_settings_pass._REMOVE_RX`'s)
_REMOVE = re.compile(
    r"\b(?:remove\w*|drop\w*|delet\w*|without|get\s+rid|no\s+longer|lose|take\s+(?:out|away|off)|strip|ditch|hide|"
    r"instead(?:\s+of)?|replac\w*|swap\w*|turn\s+off|switch\s+off|disable|no\s+more|kill|scrap|cut|not\s+(?:show|draw|plot)|"
    r"don'?t\s+(?:show|draw|plot|need|want)|change\s+\w+\s+(?:to|into)|convert|turn\s+(?:it|\w+)\s+into|make\s+(?:it|\w+)\s+(?:a|an)\b)",
    re.I)
#: an ask that starts the indicator over, or keeps only what it names
_START_OVER = re.compile(r"\b(?:from\s+scratch|start\s+over|new\s+indicator|something\s+else|completely\s+different|"
                         r"rewrite\s+(?:it|the\s+whole)|only\s+(?:show|keep|draw|plot|display|want|leave)|"
                         r"just\s+(?:show|keep|draw|plot|display|want|leave|the)\b|nothing\s+but)\b", re.I)
#: an ask that moves the indicator between panes
_MOVE_PANE = re.compile(r"\b(?:move|put|place|overlay|over\s+the\s+(?:candles|price|chart)|on\s+(?:the\s+)?(?:price|candles|"
                        r"chart)|(?:own|separate|new|lower|sub)[\s-]?(?:pane|panel|window)|pane)\b", re.I)
_DRAW = re.compile(r"\b[A-Za-z_$][\w$]*\s*\.\s*(label|line|box|table|polyline)\s*\(")
_ALERT = re.compile(r"\b[A-Za-z_$][\w$]*\s*\.\s*alert\s*\(")

#: the member's words for each kind of part
_KIND_WORDS: Dict[str, Tuple[str, ...]] = {
    "line": ("line", "lines", "plot"), "step": ("line", "step"), "area": ("area", "fill", "shading"),
    "histogram": ("histogram", "bars", "columns", "histo"), "marker": ("marker", "markers", "signal", "signals", "arrow",
                                                                       "arrows", "dot", "dots", "triangle", "triangles",
                                                                       "shape", "shapes", "icon"),
    "arrow": ("arrow", "arrows"), "background": ("background", "shading", "shade", "highlight"),
    "hline": ("level", "levels", "line", "lines", "guide"), "fill": ("fill", "band", "cloud", "shading", "zone"),
    "barcolor": ("candle", "candles", "bar colour", "bar color", "colouring", "coloring"), "candles": ("candle", "candles"),
    "value": ("value", "readout", "number"),
    "label": ("label", "labels", "text", "tag", "tags", "callout"), "box": ("box", "boxes", "zone", "zones", "rectangle"),
    "table": ("table", "dashboard", "panel", "grid"), "polyline": ("polyline", "path", "zigzag", "line", "lines"),
    "alert": ("alert", "alerts", "notification", "notify"),
}
_FAMILY_NOUN = {"label": "labels", "line": "drawn lines", "box": "boxes", "table": "table", "polyline": "polylines"}


@dataclass
class Parts:
    outputs: Dict[str, Tuple[str, str]] = field(default_factory=dict)      # key -> (type, label)
    panes: Set[str] = field(default_factory=set)
    drawings: Set[str] = field(default_factory=set)
    alerts: bool = False


def _code(source: str) -> str:
    from api.services import js_declaration
    return js_declaration._code(source)


def parts_of(source: Any) -> Optional[Parts]:
    """The parts a program declares and draws, read off its text; None for no program."""
    if not isinstance(source, str) or not source.strip():
        return None
    try:
        from api.services import script_js_conversation as sjs
        code = _code(source)
        p = Parts()
        for o in sjs.declared_outputs(code):
            p.outputs[o["key"]] = (o["type"], o["label"] or o["key"])
        p.panes.add(sjs.declared_pane(code) or "own")
        for m in re.finditer(r"\bpane\s*:\s*(['\"])(\w[\w -]{0,30})\1", _outputs_text(code)):
            p.panes.add(m.group(2))
        p.drawings = {m.group(1) for m in _DRAW.finditer(code)}
        p.alerts = bool(_ALERT.search(code))
        return p
    except Exception:                                  # noqa: BLE001
        return None


def _outputs_text(code: str) -> str:
    from api.services import script_js_conversation as sjs
    m = re.search(r"\boutputs\s*:\s*\{", code)
    return sjs._block(code, m.end() - 1) if m else ""


def _named(low: str, words: List[str]) -> bool:
    for w in words:
        w = w.strip().lower()
        if len(w) >= 3 and re.search(r"(?<![a-z0-9])" + re.escape(w) + r"(?![a-z0-9])", low):
            return True
    return False


_STOP = frozenset({"line", "lines", "level", "levels", "average", "value", "values", "the", "and", "with", "above", "below",
                   "zero", "signal", "fill", "band", "upper", "lower", "fast", "slow"})


def _label_words(label: str) -> List[str]:
    """The words that name an output: each word of its label of 3+ letters, and a short name with a slash ("A/D")."""
    words = [w for w in re.split(r"[^A-Za-z0-9%/]+", label) if w]
    return [w for w in words if (len(w) > 3 or "/" in w or (len(w) == 3 and w.isupper())) and not w.isdigit()]


def _naming_words(label: str) -> set:
    """The distinctive words of a label (not "line", "average"...): two outputs sharing one name the same thing."""
    return {w.lower() for w in _label_words(label) if w.lower() not in _STOP}


def lost_parts(prior_source: Any, source: Any, message: Any) -> List[Dict[str, str]]:
    """The earlier parts this edit lost while the ask does not remove them: ``[{kind, name, what}]`` (``kind`` one of
    output, pane, drawing, alert). [] when nothing is lost, when either program cannot be read, or when the ask starts
    over or keeps only some parts."""
    before, after = parts_of(prior_source), parts_of(source)
    if before is None or after is None:
        return []
    text = str(message or "")
    if _START_OVER.search(text):
        return []
    low = text.lower()
    removing = bool(_REMOVE.search(text))
    out: List[Dict[str, str]] = []
    after_by_label = {(lab.strip().lower(), typ) for typ, lab in after.outputs.values()}
    #: outputs the edit ADDED: each may stand for ONE earlier output it renamed (a shared distinctive label word:
    #: "CMF (scaled)" became "CMF" once the A/D line it was scaled to was dropped)
    new_keys = [k for k in after.outputs if k not in before.outputs]
    for key, (typ, label) in before.outputs.items():
        if key in after.outputs or (label.strip().lower(), typ) in after_by_label:
            continue
        if removing and _named(low, [key, label] + _label_words(label) + list(_KIND_WORDS.get(typ, ()))):
            continue
        heir = next((k for k in new_keys if _naming_words(label) & _naming_words(after.outputs[k][1])), None)
        if heir is not None:
            new_keys.remove(heir)
            continue
        out.append({"kind": "output", "name": key, "what": f"{label} ({typ})"})
    if not _MOVE_PANE.search(text):
        for pane in sorted(before.panes - after.panes):
            out.append({"kind": "pane", "name": pane,
                        "what": "its own pane" if pane == "own" else ("the price pane" if pane == "price" else f"the pane {pane}")})
    #: an ask that removes one kind of drawing removes the drawings that go with it ("remove the divergence lines": the
    #: divergence labels go too)
    drawings_removed = removing and any(_named(low, list(_KIND_WORDS.get(f, ())) + [f]) for f in before.drawings)
    for fam in sorted(before.drawings - after.drawings):
        if drawings_removed:
            continue
        out.append({"kind": "drawing", "name": fam, "what": _FAMILY_NOUN.get(fam, fam)})
    if before.alerts and not after.alerts and not (removing and _named(low, list(_KIND_WORDS["alert"]))):
        out.append({"kind": "alert", "name": "alert", "what": "the bar.alert() messages"})
    return out


def repair_note(lost: List[Dict[str, str]]) -> str:
    """The one repair note for parts an edit lost."""
    named = "; ".join(
        (f"the output `{x['name']}` ({x['what']})" if x["kind"] == "output" else
         f"the indicator's {x['what']}" if x["kind"] == "pane" else
         f"the {x['what']} ({'bar.' + x['name']} calls)" if x["kind"] == "drawing" else x["what"]) for x in lost[:8])
    return (f"[js:parts-kept] the edit drops parts the member already has, and the ask does not remove them: {named}. "
            f"Return the whole program with every earlier output under its own key, its pane, every drawing and every "
            f"alert, and change only what the ask changes.")


def lost_line(lost: List[Dict[str, str]]) -> str:
    """The member's sentence for parts still lost after the repair: never a silent loss."""
    if not lost:
        return ""
    names = []
    for x in lost[:5]:
        if x["kind"] == "output":
            names.append(x["what"].rsplit(" (", 1)[0])
        elif x["kind"] == "pane":
            names.append(x["what"])
        else:
            names.append(x["what"])
    return ("This change no longer draws " + ", ".join(names)
            + " from the earlier version; ask to bring it back, or use Undo to return to that version.")


def ask_removed_parts(prior_source: Any, source: Any, message: Any) -> bool:
    """Did the ask REMOVE parts this edit dropped (a removal word, and an earlier output or drawing family gone that the ask
    names)? Then the settings that fed them go with them (`script_settings_pass.lost_settings` is not repaired for those):
    set A multi_part-023 "drop A/D" took the A/D average's length, picture-018 "remove the divergence lines" its pivots."""
    before, after = parts_of(prior_source), parts_of(source)
    if before is None or after is None or not _REMOVE.search(str(message or "")):
        return False
    low = str(message or "").lower()
    gone_outputs = [(k, v) for k, v in before.outputs.items() if k not in after.outputs]
    if any(_named(low, [k, lab] + _label_words(lab) + list(_KIND_WORDS.get(typ, ()))) for k, (typ, lab) in gone_outputs):
        return True
    return any(_named(low, list(_KIND_WORDS.get(f, ())) + [f]) for f in before.drawings - after.drawings)
