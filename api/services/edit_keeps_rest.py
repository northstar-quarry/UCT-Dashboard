# -*- coding: utf-8 -*-
"""⭐⭐ (2026-12-21, rig grades: "edit side effects", 91 rows, 35% FAIL among the builds that carry one) AN EDIT KEEPS WHAT
THE MEMBER DID NOT NAME.

"make the 70 a setting" came back with the pane's 0 to 100 scale gone, the RSI line's width of 2 dropped and another
setting's bounds moved; "only show the most recent base" moved a default nobody named. The line-count check
(`script_conversation.rewrite_note`) only says "you rewrote N lines", and `script_js_conversation.lost_in_edit` only
sees a setting or an output that is GONE. This reads what both versions DECLARE and names each kept part whose declared
look or numbers moved without the member's words asking for it:

  * a JavaScript program: the pane's `scale` and `pane`; each setting's `min`, `max`, `step` (never its default: that is how most asks are built); each output's
    colour, width, style, shape, position, size, type and level;
  * a Pine script (same `//@version` only): each input's bounds, each titled plot's colour, width and style.

A part is the same part when its key is the same, or its label is (a part under a new key with its old label is kept).
Something ADDED is never a finding, and neither is a part that is gone (`lost_in_edit` owns that).

"ASKED" IS READ GENEROUSLY, so a finding is rare and right: a change is the member's when their words name the part
(a word of its label or key), a number it moved from or to, or its KIND (any colour or look word for a colour, "thicker"
for a width, "range" for a bound...); and a message that asks for a rewrite, a restyle, an undo or "everything" is not
judged at all.

The findings go into the edit's ONE existing repair (the note `with_changes` writes, beside `rewrite_note`'s when both
hold). Kill switch: ``DOOR_EDIT_KEEPS_REST=off``. Pure functions; ⛔ NEVER RAISES.
"""
from __future__ import annotations

import os
import re
from typing import Any, Dict, List, Optional, Tuple

ENV = "DOOR_EDIT_KEEPS_REST"
#: at most this many changes are named to the repair
MAX_SAID = 6

_COLOUR = re.compile(r"\b(?:red|green|blue|orange|yellow|purple|teal|aqua|lime|maroon|fuchsia|navy|olive|silver|gr[ae]y|"
                     r"white|black|pink|violet|cyan|magenta|gold|brown)\b", re.I)
#: words that make an edit about how the build LOOKS (`script_js_conversation._LOOK_WORD`'s list)
_LOOK = re.compile(r"#[0-9a-f]{3,8}\b|\b(?:colou?r\w*|shade\w*|tint\w*|hue|palette|theme|bright\w*|dark\w*|light\w*|"
                   r"pale\w*|bold\w*|vivid|muted|dim\w*|contrast|visible|stand\w* out|pop|fad\w+|transparen\w+|"
                   r"opac\w+|neutral|style\w*|looks?)\b", re.I)
#: a message that asks for more than one change of one part: nothing is judged
_WHOLE = re.compile(r"\b(?:rewrit\w+|redo|re-do|start (?:over|again)|from scratch|overhaul|clean\w* (?:it )?up|simplif\w+|"
                    r"tidy\w*|restyl\w+|revamp\w*|undo|revert\w*|reset\w*|restore\w*|back to|everything|all of (?:it|them)|"
                    r"whole (?:thing|script|indicator)|defaults?|convert\w*|translate\w*|port)\b", re.I)
_KIND = {
    "bound": re.compile(r"\b(?:min\w*|max\w*|range\w*|limit\w*|bound\w*|allow\w*|steps?|increment\w*|decimal\w*|between|"
                        r"at (?:least|most)|up to|cap\w*|floor|ceiling|negative|zero|fraction\w*|slider)\b", re.I),
    "width": re.compile(r"\b(?:thick\w*|thin\w*|width\w*|weight|bold\w*|heav\w+|fine\w*|px|pixels?|wider|narrow\w*|fat\w*|"
                        r"slim\w*|prominent|subtle|faint\w*|emphasi\w+|highlight\w*)\b", re.I),
    "style": re.compile(r"\b(?:dash\w*|dot\w*|solid|step\w*|circles?|stair\w*|histogram|columns?|area)\b", re.I),
    "mark": re.compile(r"\b(?:shape\w*|arrow\w*|triangle\w*|circle\w*|dot\w*|square\w*|diamond\w*|cross\w*|flag\w*|"
                       r"label\w*|marker\w*|icon\w*|symbol\w*|above|below|under\w*|over|top|bottom|on the (?:line|bar|"
                       r"candle|value)|siz\w+|big\w*|small\w*|large\w*|tiny|huge|plac\w+|position\w*|mov\w+|put|sit\w*)\b",
                       re.I),
    "type": re.compile(r"\b(?:histogram|columns?|bars?|area|lines?|step\w*|markers?|dots?|background|shad\w+|fill\w*|"
                       r"candle\w*|label\w*|table|arrow\w*)\b", re.I),
    "level": re.compile(r"\b(?:levels?|lines?|threshold\w*|guides?|flip\w*|invert\w*|shift\w*|offset\w*|rescal\w+|"
                        r"scal\w+|cent(?:er|re)\w*|normali\w+|range\w*|runs?)\b", re.I),
    "pane": re.compile(r"\b(?:panes?|overlay\w*|price|chart|below|under\w*|own|separate|main|sub|window|mov\w+|top|"
                       r"bottom|candles)\b", re.I),
    "scale": re.compile(r"\b(?:scal\w+|range\w*|axis|zoom\w*|fit\w*|auto\w*|fixed|squash\w*|squeez\w*|compress\w*|"
                        r"stretch\w*|panes?|height|percent\w*|normali\w+|\d+\s*(?:-|to)\s*\d+)\b|%", re.I),
}
#: which kind each declared property is (a colour is `_COLOUR` / `_LOOK`)
_JS_OUTPUT_PROPS = {"color": "colour", "colorUp": "colour", "colorDown": "colour", "width": "width", "style": "style",
                    "dash": "style", "shape": "mark", "position": "mark", "size": "mark", "type": "type",
                    "price": "level", "pane": "pane"}
#: a setting's DEFAULT is never judged: it is how most asks are built ("only the most recent base" is `Bases kept` 20
#: to 1), and no reading of the words tells that from a default nobody named. Its bounds are, while the default stays
_JS_INPUT_PROPS = {"min": "bound", "max": "bound", "step": "bound"}
_PINE_INPUT_PROPS = {"minval": "bound", "maxval": "bound", "step": "bound"}
_DEFAULT = {"js": "default", "pine": "defval"}
#: only a value written out is compared (a number, a string, a list or an object of them): a name is the program's own
_LITERAL = re.compile(r"'[^']*'|-?\d+(?:\.\d+)?|true|false|[\[{][^A-Za-z_$]*(?:(?:'[^']*'|\b(?:min|max|true|false)\b)"
                      r"[^A-Za-z_$]*)*[\]}]|color\.\w+|#[0-9a-fA-F]{3,8}|(?:plot|shape|location|size|hline)\.\w+")
_PINE_PLOT_PROPS = {"color": "colour", "linewidth": "width", "style": "style", "linestyle": "style", "location": "mark",
                    "size": "mark"}
#: words of a label or key that name no one part
_STOP = frozenset("""the and for with from line lines level levels value values length len period colour color show
setting settings input inputs output outputs signal signals marker markers mark marks above below over under size width
type style source src bar bars day days when each every only""".split())
_NUMBER = re.compile(r"(?<![\w.])-?\d+(?:\.\d+)?")


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                              # noqa: BLE001
        return True


# ------------------------------------------------------------------------------------------- reading a declaration
def _close(text: str, at: int) -> int:
    """The index just past the bracket that closes the one opening at ``text[at]`` (strings skipped); -1 when none."""
    pairs = {"{": "}", "(": ")", "[": "]"}
    stack, i, quote = [], at, None
    while i < len(text):
        ch = text[i]
        if quote:
            if ch == "\\":
                i += 2
                continue
            if ch == quote:
                quote = None
        elif ch in "'\"`":
            quote = ch
        elif ch in pairs:
            stack.append(pairs[ch])
        elif stack and ch == stack[-1]:
            stack.pop()
            if not stack:
                return i + 1
        i += 1
    return -1


_COMMENT = re.compile(r"\"(?:\\.|[^\"\\\n])*\"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`|//[^\n]*|/\*.*?\*/", re.S)


def _uncomment(source: str) -> str:
    """``source`` with its comments blanked (a string that holds `//` is kept)."""
    return _COMMENT.sub(lambda m: m.group(0) if m.group(0)[0] in "\"'`" else " ", source)


def _split(body: str) -> List[str]:
    """``body`` cut at its top-level commas (strings and brackets kept whole)."""
    out, depth, quote, start, i = [], 0, None, 0, 0
    while i < len(body):
        ch = body[i]
        if quote:
            if ch == "\\":
                i += 2
                continue
            if ch == quote:
                quote = None
        elif ch in "'\"`":
            quote = ch
        elif ch in "{([":
            depth += 1
        elif ch in "})]":
            depth -= 1
        elif ch == "," and depth == 0:
            out.append(body[start:i])
            start = i + 1
        i += 1
    out.append(body[start:])
    return [p.strip() for p in out if p.strip()]


def _norm(value: str) -> str:
    """A declared value as compared: quotes and spacing alike, a number by its value, a colour in lower case."""
    v = re.sub(r"\s+", " ", value.strip()).replace('"', "'").replace("`", "'")
    try:
        return f"{float(v):g}"
    except ValueError:
        pass
    v = re.sub(r"\s*([{}\[\]():,])\s*", r"\1", v)
    return v.lower() if re.fullmatch(r"'#[0-9a-fA-F]{3,8}'", v) else v


def _props(body: str) -> Dict[str, str]:
    """``{name: value text}`` of an object body's own ``name: value`` entries, in order (a method is left out)."""
    out: Dict[str, str] = {}
    for piece in _split(body):
        m = re.match(r"(?:['\"]([^'\"]+)['\"]|([A-Za-z_$][\w$]*))\s*:\s*(.+)$", piece, re.S)
        if m:
            out[m.group(1) or m.group(2)] = m.group(3).strip()
    return out


def _inner(value: Optional[str]) -> Optional[str]:
    if not value or not value.startswith("{"):
        return None
    end = _close(value, 0)
    return value[1:end - 1] if end > 0 else None


def js_declaration(source: Any) -> Optional[Dict[str, Any]]:
    """What a JavaScript program declares: ``{scale, pane, inputs: {key: props}, outputs: {key: props}}`` with every
    value as its text (`_norm`). None when the program's ``indicator({...})`` cannot be read."""
    if not isinstance(source, str):
        return None
    source = _uncomment(source)
    m = re.search(r"\bindicator\s*\(\s*\{", source)
    if not m:
        return None
    end = _close(source, m.end() - 1)
    if end < 0:
        return None
    top = _props(source[m.end():end - 1])
    out: Dict[str, Any] = {"scale": _norm(top["scale"]) if "scale" in top else None,
                           "pane": _norm(top["pane"]) if "pane" in top else None, "inputs": {}, "outputs": {}}
    for section in ("inputs", "outputs"):
        body = _inner(top.get(section))
        for key, value in (_props(body) if body is not None else {}).items():
            inner = _inner(value)
            if inner is not None:
                out[section][key] = {k: _norm(v) for k, v in _props(inner).items()}
    return out


_PINE_CALL = re.compile(r"\b(input(?:\.\w+)?|plot(?:shape|char|arrow)?|hline)\s*\(")
_PINE_POSITIONAL = {"input": ("defval", "title"), "input.int": ("defval", "title", "minval", "maxval", "step"),
                    "input.float": ("defval", "title", "minval", "maxval", "step"), "plot": ("series", "title", "color", "linewidth", "style"),
                    "plotshape": ("series", "title", "style", "location", "color"),
                    "plotchar": ("series", "title", "char", "location", "color"),
                    "plotarrow": ("series", "title", "colorup", "colordown"),
                    "hline": ("price", "title", "color", "linestyle", "linewidth")}


def _pine_version(source: str) -> str:
    m = re.search(r"//\s*@version\s*=\s*(\d+)", source)
    return m.group(1) if m else ""


def pine_declaration(source: Any) -> Optional[Dict[str, Any]]:
    """What a Pine script declares, by TITLE: ``{version, inputs: {title: props}, outputs: {title: props}}``. A call
    with no title, or a title used twice, is left out (it cannot be told from its neighbours)."""
    if not isinstance(source, str) or not source.strip():
        return None
    code = _uncomment(source)
    out: Dict[str, Any] = {"version": _pine_version(source), "inputs": {}, "outputs": {}}
    twice: Dict[str, set] = {"inputs": set(), "outputs": set()}
    for m in _PINE_CALL.finditer(code):
        end = _close(code, m.end() - 1)
        if end < 0:
            continue
        name = m.group(1)
        base = "input" if name.startswith("input") else name
        section = "inputs" if base == "input" else "outputs"
        props: Dict[str, str] = {}
        order = _PINE_POSITIONAL.get(name) or _PINE_POSITIONAL[base]
        for k, piece in enumerate(_split(code[m.end():end - 1])):
            named = re.match(r"([A-Za-z_]\w*)\s*=(?!=)\s*(.+)$", piece, re.S)
            if named:
                props[named.group(1)] = _norm(named.group(2))
            elif k < len(order):
                props[order[k]] = _norm(piece)
        title = props.get("title", "")
        if not re.fullmatch(r"'[^']+'", title):
            continue
        title = title[1:-1]
        if title in out[section] or title in twice[section]:
            out[section].pop(title, None)
            twice[section].add(title)
            continue
        out[section][title] = props
    return out


# ------------------------------------------------------------------------------------------------- what was asked
def _numbers(text: str) -> set:
    out = set()
    for m in _NUMBER.finditer(text):
        try:
            out.add(f"{abs(float(m.group(0))):g}")
        except ValueError:
            pass
    return out


def _stem(word: str) -> str:
    word = word[:-1] if len(word) > 3 and word.endswith("s") else word
    return word[:5] if len(word) > 5 else word


def _names(message: str, *names: str) -> bool:
    """Do the member's words name this part: a word of its label or key, or a number its label holds."""
    said = message.lower()
    for name in names:
        spaced = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", " ", name or "")
        for word in re.findall(r"[A-Za-z]{3,}|\d+(?:\.\d+)?", spaced):
            w = word.lower()
            if w in _STOP:
                continue
            if w[0].isdigit():
                if re.search(r"(?<![\d.])" + re.escape(w) + r"(?![\d.])", said):
                    return True
            elif re.search(r"\b" + re.escape(_stem(w)), said):
                return True
    return False


def _asked(message: str, kind: str, was: Optional[str], now: Optional[str]) -> bool:
    """Is a change of this KIND the member's: their words say the kind, or a number it moved from or to."""
    if kind == "colour":
        return bool(_COLOUR.search(message) or _LOOK.search(message))
    if kind in ("width", "style", "mark") and _LOOK.search(message):
        return True
    if _KIND[kind].search(message):
        return True
    if kind in ("bound", "level", "scale"):
        said = _numbers(message)
        moved = _numbers(was or "") | _numbers(now or "")
        return bool(said & moved)
    return False


# ------------------------------------------------------------------------------------------------------ the diff
def _plain(value: Optional[str]) -> str:
    return (value or "").strip("'")[:40]


def _matched(before: Dict[str, Dict[str, str]], after: Dict[str, Dict[str, str]], label: str) -> List[Tuple[str, str]]:
    """``(key before, key after)`` of each part both versions hold: the same key, or the same label under a new key."""
    by_label: Dict[str, str] = {}
    for key, props in after.items():
        text = _plain(props.get(label)).lower()
        if text:
            by_label[text] = "" if text in by_label else key      # a label two parts share names neither
    out = []
    for key, props in before.items():
        if key in after:
            out.append((key, key))
        else:
            other = by_label.get(_plain(props.get(label)).lower())
            if other and other not in before:
                out.append((key, other))
    return out


def _moved(kind_of: Dict[str, str], was: Dict[str, str], now: Dict[str, str], message: str,
           names: Tuple[str, ...]) -> List[str]:
    out = []
    for prop, kind in kind_of.items():
        a, b = was.get(prop), now.get(prop)
        if a is None or a == b or not _LITERAL.fullmatch(a) or (b is not None and not _LITERAL.fullmatch(b)):
            continue
        if prop == "type" and b is None:
            continue
        if _names(message, *names) or _asked(message, kind, a, b):
            continue
        out.append(f"{prop} {_plain(a)} removed" if b is None else f"{prop} {_plain(a)} -> {_plain(b)}")
    kind_changed = [c for c in out if c.startswith("type ")]
    return kind_changed or out                         # another kind of output: what it no longer declares follows


def unasked_changes(prior_source: Any, source: Any, message: Any, lane: str = "js") -> List[str]:
    """Each declared thing this edit changed on a part it KEPT that the member's words do not ask for, in plain words
    (at most `MAX_SAID`). [] when nothing, when the words ask for a rewrite or a restyle, or when either version cannot
    be read. Never raises."""
    try:
        if not on() or not isinstance(message, str) or not message.strip() or _WHOLE.search(message):
            return []
        out: List[str] = []
        if lane == "js":
            was, now = js_declaration(prior_source), js_declaration(source)
            if not was or not now:
                return []
            for prop in ("scale", "pane"):
                a, b = was[prop], now[prop]
                if (a is None or a == b or not _LITERAL.fullmatch(a) or (prop == "pane" and b is None)
                        or _asked(message, prop, a, b)):
                    continue
                out.append(f"the pane's `{prop}` {a} " + ("removed" if b is None else f"-> {b}"))
            tables = (("setting", "inputs", _JS_INPUT_PROPS, "label"), ("output", "outputs", _JS_OUTPUT_PROPS, "label"))
        else:
            was, now = pine_declaration(prior_source), pine_declaration(source)
            if not was or not now or was["version"] != now["version"]:
                return []
            tables = (("input", "inputs", _PINE_INPUT_PROPS, "title"), ("plot", "outputs", _PINE_PLOT_PROPS, "title"))
        for word, section, kind_of, label in tables:
            for key, new_key in _matched(was[section], now[section], label):
                a, b = was[section][key], now[section][new_key]
                names = (key, _plain(a.get(label)), _plain(b.get(label)))
                if section == "inputs" and a.get(_DEFAULT[lane]) != b.get(_DEFAULT[lane]):
                    continue                           # its default moved: the bounds follow it
                moved = _moved(kind_of, a, b, message, names)
                if moved:
                    out.append(f"the {word} `{_plain(a.get(label)) or key}`: " + ", ".join(moved))
        return out[:MAX_SAID]
    except Exception:                              # noqa: BLE001 -- a check never breaks a turn
        return []


def with_changes(note: Optional[str], changes: List[str], label: str) -> Optional[str]:
    """The edit's repair note with the unasked changes named: ``note`` (another edit check's, or None) and this one's."""
    # a bound alone (a setting's min, max or step) is not worth a call of its own: it rides another note
    if not changes or (note is None and all(c.startswith(("the setting ", "the input ")) for c in changes)):
        return note
    said = (f"This edit also changed what the member's words do not name: {'; '.join(changes)}. Put each back exactly "
            "as the working script has it and make only the asked change. If one truly had to change for the asked "
            "change to work, keep it and say so in `reply`.")
    return f"{note} {said}" if note else f"[{label}:edit-rest] {said}"
