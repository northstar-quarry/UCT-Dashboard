# -*- coding: utf-8 -*-
"""⭐⭐ (2026-12-09, communication audit of 416 Create Indicator replies) HOW EVERY LANE TALKS TO A TRADER.

One home for the reply rules the three lanes share (formula `definition_conversation`, Pine `script_conversation` /
`script_reply`, JavaScript `script_js_conversation`), and for the deterministic text the door adds to a script reply:

  * ONE NEXT STEP (`ONE_NEXT_STEP_RULE`): every reply ends with exactly one offer the member can say back. The formula
    lane had six separate "offer ... in one sentence of `reply`" rules that stacked into a menu; each now defers to this.
  * HOW TO READ IT (`READ_IT_RULE`, `legend_line`): a script reply names each line, marker, fill and background with
    its colour and meaning. When the model's reply names no colour, the door adds a legend read off the script itself.
  * DEFAULTS STATED (`DEFAULTS_RULE`, `settings_line`): every number the member did not give is named once and said to
    be changeable in the settings. On a first build the door names the settings the reply left unsaid.
  * NO JARGON (`PLAIN_WORDS_RULE`, `plain_words`): no function names, data codes or words about how UCT runs it.
  * EDIT REPLIES SHORT (`EDIT_SHORT_RULE`).
  * DOOR LINES HAVE THEIR OWN ROOM (`with_line`): a line the door adds never cuts the model's sentence to fit, and it
    goes BEFORE the reply's closing offer, so the offer stays the last thing the member reads.

Everything here is a pure function of its arguments and never raises.
"""
from __future__ import annotations

import re
from typing import Any, Dict, List, Optional, Tuple

# ── the shared rules (prompt text) ──────────────────────────────────────────────────────────────────────────────────

ONE_NEXT_STEP_RULE = (
    "End the reply with exactly ONE offer: the single next change this trader is most likely to want, phrased as "
    "something they can say back (for example: \"Want an alert when it fires?\"). Never offer two or more things, never "
    "join choices with \"or\", and never put a list of what was not built where the offer belongs.")
#: what each stacked formula-lane "offer X in one sentence of `reply`" rule now says instead
AS_THE_ONE_OFFER = "make that the reply's ONE closing offer when it is the likeliest next step (never a second offer)"
READ_IT_RULE = (
    "Say what appears on the chart and what each thing means, with its colour and place (for example: \"aqua triangles "
    "under the bar mark each retest; the orange line is the breakout level\"): every line, marker, fill and background "
    "the build draws.")
DEFAULTS_RULE = (
    "Name every number you chose that the member did not give (a lookback, a threshold, a pivot length) once, with its "
    "value, and say it can be changed in the indicator's settings. Never repeat back the numbers the member gave.")
PLAIN_WORDS_RULE = (
    "Plain trader English: no function or variable names (ta.*, alertcondition, max_*_count, bar.*), no data codes "
    "(ECON:, EV-, SCR:), and no words about how UCT runs it (engine, lane, door, bench, served, bar store, hidden plot) "
    "unless the member used them.")
EDIT_SHORT_RULE = (
    "For a change to an existing script, the reply says only what changed and its new value, in one or two sentences "
    "(then the one offer); it does not restate the parts that stayed the same.")
#: the reply rules of both script lanes and the reply-only call, in one string
SCRIPT_REPLY_RULES = " ".join((READ_IT_RULE, DEFAULTS_RULE, PLAIN_WORDS_RULE, ONE_NEXT_STEP_RULE))
#: what a script lane's `not_built` list may hold
NOT_BUILT_RULE = (
    "ONLY parts the member's OWN words asked for that this build leaves out (a message it cannot send, data it cannot "
    "read, a capability this engine lacks), each in a few plain words naming what is missing (never starting with "
    "\"No\"). Never a feature the member did not mention (alerts, labels, tables), and never a caveat or a note on how "
    "it works. Most builds have none: an empty list. UCT adds these to the reply itself.")

# ── door lines: their own allowance, before the closing offer ───────────────────────────────────────────────────────

#: the characters door lines may add beyond a lane's own reply limit (the model's words keep all of theirs)
DOOR_LINES_ALLOWANCE = 600

#: a sentence ends at . ! or ? before whitespace or the end, never between digits ("0.5") or inside a name ("bar.alert")
_SENTENCE = re.compile(r"\S.*?(?:[.!?](?=\s|$)|$)", re.S)


def sentences(text: Any) -> List[str]:
    """The sentences of ``text``, digit- and name-safe."""
    if not isinstance(text, str):
        return []
    return [m.group(0) for m in _SENTENCE.finditer(text) if m.group(0).strip()]


def _offer_at(text: str) -> int:
    """Where the reply's closing offer (a last sentence that is a question) starts, or -1."""
    parts = list(_SENTENCE.finditer(text))
    if len(parts) < 2:
        return -1
    last = parts[-1]
    return last.start() if last.group(0).rstrip().endswith("?") else -1


def fit(text: str, room: int) -> str:
    """`text` in at most `room` characters: whole, else to its last sentence end when that keeps half the room, else to
    its last whole word with "..."."""
    if len(text) <= room:
        return text
    cut = text[:room]
    ends = [m.end() for m in _SENTENCE.finditer(cut) if m.group(0).rstrip()[-1:] in ".!?"]
    end = ends[-1] if ends else -1
    if end >= room // 2:
        return cut[:end].rstrip()
    cut = text[:max(0, room - 3)]
    space = cut.rfind(" ")
    return (cut[:space] if space > 0 else cut).rstrip(" ,;:(") + "..."


def with_line(said: Any, line: str, cap: int) -> str:
    """The reply with one of UCT's own lines added: never said twice, never cut, placed BEFORE the reply's closing
    offer (a last sentence that is a question). ``cap`` is the lane's own reply limit; door lines have
    `DOOR_LINES_ALLOWANCE` more. Only past that is the reply itself fitted, as the last resort."""
    text = str(said or "").strip()
    line = str(line or "").strip()
    total = cap + DOOR_LINES_ALLOWANCE
    if not line or line in text:
        return text if len(text) <= total else fit(text, total)
    if len(text) + 1 + len(line) > total:
        text = fit(text, max(0, total - len(line) - 1))
    at = _offer_at(text)
    if at > 0:
        return (text[:at].rstrip() + " " + line + " " + text[at:]).strip()
    return (text + " " + line).strip()


# ── the not-built line ───────────────────────────────────────────────────────────────────────────────────────────────

NOT_INCLUDED_LINE = "Not included: {what}."
_LEADING_NO = re.compile(r"^(?:no|not|without)\s+(?:any\s+)?", re.I)
#: features a build commonly pads `not_built` with; dropped when the member's words name none of their family
_UNASKED_FAMILIES = (
    (re.compile(r"\balert\w*|\bnotif\w*|\balarm\w*", re.I), re.compile(r"\balert|\bnotif|\balarm|\bping\b|\btell me\b|\bwarn", re.I)),
    (re.compile(r"\blabel\w*", re.I), re.compile(r"\blabel|\btext\b|\bwrite\b|\bannotat", re.I)),
    (re.compile(r"\btables?\b|\bdashboard\b|\bpanel\b", re.I), re.compile(r"\btable|\bdashboard|\bpanel|\bstats?\b|\bstatistic|\bsummar", re.I)),
)


def not_included_item(item: str) -> str:
    """One `not_built` item as the member reads it: no leading "No"/"Not", first letter lower-case (a proper noun or an
    acronym kept), cut at its last whole word within 140 characters."""
    t = re.sub(r"\s+", " ", str(item or "")).strip().rstrip(".;")
    t = _LEADING_NO.sub("", t)
    if len(t) > 140:
        cut = t[:140]
        space = cut.rfind(" ")
        t = (cut[:space] if space > 40 else cut).rstrip(" ,;:(")
    if t[:1].isupper() and not t[1:2].isupper():
        t = t[:1].lower() + t[1:]
    return t


def asked_parts(items: List[str], message: Any) -> List[str]:
    """The items the member's words asked for: an item about alerts, labels or tables is dropped when the member's
    message names nothing of that family. Without a message every item is kept."""
    if not isinstance(message, str) or not message.strip():
        return list(items)
    out = []
    for it in items:
        unasked = any(item_rx.search(it) and not ask_rx.search(message) for item_rx, ask_rx in _UNASKED_FAMILIES)
        if not unasked:
            out.append(it)
    return out


# ── plain words: a small, safe swap of the commonest internal words ─────────────────────────────────────────────────

_SWAPS: Tuple[Tuple["re.Pattern[str]", str], ...] = (
    (re.compile(r"\b(?:this|the) engine (?:does not|doesn't) serve\b", re.I), "UCT's charts do not support"),
    (re.compile(r"\b(?:this|the) engine (?:cannot|can't|can not)\b", re.I), "UCT's charts cannot"),
    (re.compile(r"\b(?:this|the) engine (?:does not|doesn't)\b", re.I), "UCT's charts do not"),
    (re.compile(r"\b(?:on|in|through|from|at) (?:this|the) (?:door|lane)\b", re.I), "here"),
    (re.compile(r"\bthe formula lane\b", re.I), "a formula"),
    (re.compile(r"\bthe (?:Pine |JavaScript |JS )?script lane\b", re.I), "a script"),
    (re.compile(r"\bUCT's bar store\b", re.I), "UCT's price data"),
    (re.compile(r"\b(is|are|isn't|aren't|is not|are not) served\b", re.I), r"\1 available"),
    (re.compile(r"\bnot served\b", re.I), "not available"),
)


def plain_words(text: Any, message: Any = "") -> Any:
    """The reply with the commonest internal words swapped for a trader's (a word the member used is left alone)."""
    if not isinstance(text, str) or not text:
        return text
    asked = str(message or "").lower()
    out = text
    for rx, word in _SWAPS:
        if rx.search(asked):                       # the member's own words are theirs
            continue
        out = rx.sub(lambda m, w=word: _cased(m, m.expand(w)), out)
    return out


def _cased(m: "re.Match[str]", repl: str) -> str:
    """The replacement with the first letter's case of what it replaces, at a sentence start."""
    if m.group(0)[:1].isupper() and repl[:1].islower():
        return repl[:1].upper() + repl[1:]
    return repl


# ── how to read it: the legend, read off the script ─────────────────────────────────────────────────────────────────

_COLOUR_WORDS = ("red", "green", "blue", "orange", "yellow", "purple", "teal", "aqua", "lime", "maroon", "fuchsia",
                 "navy", "olive", "silver", "gray", "grey", "white", "black", "pink", "violet", "cyan", "magenta",
                 "gold", "brown")
_NAMES_A_COLOUR = re.compile(r"\b(?:" + "|".join(_COLOUR_WORDS) + r")\b", re.I)
#: the nearest plain name for a hex colour
_PALETTE = {"red": (230, 40, 40), "green": (40, 170, 70), "blue": (40, 90, 230), "orange": (255, 152, 0),
            "yellow": (250, 220, 40), "purple": (150, 60, 200), "teal": (0, 140, 140), "aqua": (0, 220, 230),
            "lime": (130, 230, 40), "maroon": (128, 0, 0), "fuchsia": (240, 40, 220), "navy": (0, 0, 128),
            "gray": (128, 128, 128), "white": (250, 250, 250), "black": (10, 10, 10), "silver": (192, 192, 192)}
_PINE_SHAPES = {"triangleup": "triangle", "triangledown": "triangle", "arrowup": "up arrow", "arrowdown": "down arrow",
                "labelup": "label", "labeldown": "label", "circle": "dot", "cross": "cross", "xcross": "x",
                "diamond": "diamond", "square": "square", "flag": "flag"}
_PINE_LOCATIONS = {"belowbar": "under the bar", "abovebar": "above the bar", "top": "at the top",
                   "bottom": "at the bottom"}
_PINE_PLOT_STYLES = {"style_stepline": "step line", "style_histogram": "histogram", "style_columns": "columns",
                     "style_circles": "dots", "style_cross": "crosses", "style_area": "area",
                     "style_linebr": "line", "style_line": "line", "style_stepline_diamond": "step line"}


def names_a_colour(text: Any) -> bool:
    """Does the reply already name a colour (so it already says how to read the build)?"""
    return isinstance(text, str) and bool(_NAMES_A_COLOUR.search(text))


def _hex_name(hexstr: str) -> str:
    h = hexstr.lstrip("#")
    if len(h) in (3, 4):
        h = "".join(c * 2 for c in h[:3])
    try:
        rgb = tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))
    except ValueError:
        return ""
    return min(_PALETTE, key=lambda n: sum((a - b) ** 2 for a, b in zip(_PALETTE[n], rgb)))


def _top_args(args: str) -> List[str]:
    """The top-level comma-separated arguments of a call's argument text."""
    out, depth, cur, quote = [], 0, "", None
    for ch in args:
        if quote:
            cur += ch
            if ch == quote:
                quote = None
            continue
        if ch in "\"'":
            quote = ch
        elif ch in "([{":
            depth += 1
        elif ch in ")]}":
            depth -= 1
        if ch == "," and depth == 0:
            out.append(cur.strip())
            cur = ""
            continue
        cur += ch
    if cur.strip():
        out.append(cur.strip())
    return out


def _call_args(src: str, open_at: int) -> str:
    depth, i, quote = 0, open_at, None
    while i < len(src) and i < open_at + 1200:
        ch = src[i]
        if quote:
            if ch == quote:
                quote = None
        elif ch in "\"'":
            quote = ch
        elif ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth == 0:
                return src[open_at + 1:i]
        i += 1
    return src[open_at + 1:i]


def _kw(args: List[str], name: str) -> Optional[str]:
    for a in args:
        m = re.match(r"^" + name + r"\s*=\s*(.+)$", a, re.S)
        if m:
            return m.group(1).strip()
    return None


def _arg(args: List[str], name: str, pos: int) -> Optional[str]:
    """An argument by keyword, else by position (only while every argument before it is positional)."""
    got = _kw(args, name)
    if got is not None:
        return got
    if len(args) > pos and not any(re.match(r"^\w+\s*=(?!=)", a) for a in args[:pos + 1]):
        return args[pos]
    return None


def _title(args: List[str], positional_at: int) -> str:
    t = _kw(args, "title")
    if t is None and len(args) > positional_at and not re.match(r"^\w+\s*=", args[positional_at]):
        t = args[positional_at]
    m = re.match(r"""^["']([^"'\n]{1,60})["']$""", (t or "").strip())
    return m.group(1).strip() if m else ""


def _colour_words(expr: Optional[str], variables: Dict[str, str], depth: int = 0) -> List[str]:
    """The plain colour names an expression can take (``cond ? color.green : color.red`` -> green, red). A fully
    transparent colour (``color.new(x, 100)``) or ``na`` names none."""
    if not expr or depth > 3:
        return []
    e = expr.strip()
    if re.search(r"color\.new\s*\([^()]*,\s*100\s*\)", e):
        return []
    found: List[str] = []
    for m in re.finditer(r"\bcolor\.(\w+)\b|(#[0-9A-Fa-f]{3,8})\b|\b([A-Za-z_]\w*)\b", e):
        word = m.group(1)
        if word and word not in ("new", "rgb", "from_gradient", "r", "g", "b", "t"):
            name = "gray" if word in ("gray", "grey") else word
        elif m.group(2):
            name = _hex_name(m.group(2))
        elif m.group(3) and m.group(3) in variables:
            for n in _colour_words(variables[m.group(3)], variables, depth + 1):
                if n not in found:
                    found.append(n)
            continue
        else:
            continue
        if name and name not in found:
            found.append(name)
    return found[:2]


_ASSIGN = re.compile(r"(?m)^[ \t]*(?:var\s+|varip\s+)?(?:color\s+)?([A-Za-z_]\w*)[ \t]*:?=[ \t]*([^\n]+)$")


def _humanised(ident: str) -> str:
    words = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", ident).replace("_", " ").strip().lower()
    return words if re.fullmatch(r"[a-z][a-z0-9 ]{1,40}", words) else ""


def legend_items(pine: Any) -> List[str]:
    """What a Pine script draws, each as "<colour> <thing> [<place>] = <meaning>", read off its source: plots (with
    their style), plotshape / plotchar markers, bgcolor and fill. Only a drawn thing with a title (or a named condition)
    is listed; a fully transparent (hidden) plot never is."""
    if not isinstance(pine, str) or not pine.strip():
        return []
    src = "\n".join(line.split("//")[0] for line in pine.replace("\r\n", "\n").split("\n"))
    variables: Dict[str, str] = {}
    for m in _ASSIGN.finditer(src):
        val = m.group(2).strip()
        inp = re.match(r"input\.color\s*\(\s*(?:defval\s*=\s*)?([^,)]+)", val)
        variables.setdefault(m.group(1), inp.group(1) if inp else val)
    items: List[str] = []
    for m in re.finditer(r"(?m)^[ \t]*(?:[A-Za-z_]\w*[ \t]*=[ \t]*)?(plotshape|plotchar|plot|bgcolor|fill)[ \t]*\(", src):
        call = m.group(1)
        args = _top_args(_call_args(src, m.end() - 1))
        if not args:
            continue
        if re.search(r"display\s*=\s*display\.none", ",".join(args)):
            continue
        if call == "plot":
            colours = _colour_words(_arg(args, "color", 2), variables)
            title = _title(args, 1)
            if not colours or not title:
                continue
            style = _arg(args, "style", 4) or ""
            kind = next((v for k, v in _PINE_PLOT_STYLES.items() if style.endswith(k)), "line")
            items.append(f"{'/'.join(colours)} {kind} = {title}")
        elif call in ("plotshape", "plotchar"):
            colours = _colour_words(_arg(args, "color", 4 if call == "plotshape" else 5), variables)
            title = _title(args, 1)
            if not title:
                cond = args[0] if "=" not in args[0] else ""
                title = _humanised(cond) if re.fullmatch(r"[A-Za-z_]\w*", cond.strip()) else ""
            if not colours or not title:
                continue
            style = ((_arg(args, "style", 2) if call == "plotshape" else _kw(args, "style")) or "").split(".")[-1]
            shape = _PINE_SHAPES.get(style, "mark" if call == "plotchar" else "x")
            if call == "plotshape" and not style:
                shape = "x"
            loc = (_arg(args, "location", 3) or "location.abovebar").split(".")[-1]
            place = _PINE_LOCATIONS.get(loc, "")
            items.append(f"{'/'.join(colours)} {shape}{' ' + place if place else ''} = {title}")
        elif call == "bgcolor":
            colour_expr = _kw(args, "color") or args[0]
            colours = _colour_words(colour_expr, variables)
            title = _title(args, 2) if _kw(args, "title") else ""
            if not title:
                cond = re.match(r"^\(?\s*([A-Za-z_]\w*)\s*\)?\s*\?", colour_expr or "")
                title = _humanised(cond.group(1)) if cond else ""
            if not colours or not title:
                continue
            items.append(f"{'/'.join(colours)} background = {title}")
        elif call == "fill":
            colours = _colour_words(_arg(args, "color", 2), variables)
            title = _title(args, 3) if _kw(args, "title") else ""
            if not colours or not title:
                continue
            items.append(f"{'/'.join(colours)} fill = {title}")
        if len(items) >= 6:
            break
    return items


def legend_items_js(source: Any) -> List[str]:
    """The JavaScript lane's legend: each declared output with a colour and a label."""
    if not isinstance(source, str) or not source.strip():
        return []
    try:
        from api.services import script_js_conversation as sjs
    except Exception:                               # noqa: BLE001
        return []
    m = re.search(r"\boutputs\s*:\s*\{", source)
    if not m:
        return []
    body = sjs._block(source, m.end() - 1)
    kinds = {"marker": "marker", "histogram": "histogram", "fill": "fill", "background": "background",
             "hline": "level", "line": "line", "area": "area", "arrow": "arrow"}
    items: List[str] = []
    i = 0
    for e in re.finditer(r"([A-Za-z_$][\w$]*)\s*:\s*\{", body):
        if e.start() < i:
            continue
        inner = sjs._block(body, e.end() - 1)
        i = e.end() + len(inner)
        t = re.search(r"\btype\s*:\s*['\"](\w+)['\"]", inner)
        label = re.search(r"\blabel\s*:\s*(['\"`])((?:(?!\1).){1,60})\1", inner)
        colour = re.search(r"\bcolou?r\s*:\s*['\"`]([^'\"`]{1,30})['\"`]", inner)
        if not (label and colour):
            continue
        c = colour.group(1).strip().lower()
        name = _hex_name(c) if c.startswith("#") else (c if c in _COLOUR_WORDS else "")
        kind = kinds.get(t.group(1) if t else "line")
        if name and kind:
            items.append(f"{name} {kind} = {label.group(2).strip()}")
        if len(items) >= 6:
            break
    return items


def legend_line(reply: Any, items: List[str]) -> str:
    """"On the chart: <item>; <item>." when the reply names no colour of its own, else "" (never said twice)."""
    if not items or names_a_colour(reply):
        return ""
    return "On the chart: " + "; ".join(items) + "."


# ── defaults stated: the settings the member did not give ───────────────────────────────────────────────────────────

_PINE_INPUT = re.compile(
    r"(?m)^[ \t]*(?:[A-Za-z_]\w*)[ \t]*=[ \t]*input(?:\.int|\.float)?[ \t]*\([ \t]*(?:defval[ \t]*=[ \t]*)?"
    r"(-?\d+(?:\.\d+)?)[ \t]*(?:,[ \t]*(?:title[ \t]*=[ \t]*)?[\"']([^\"'\n]{1,60})[\"'])?")
_JS_INPUT = re.compile(r"([A-Za-z_$][\w$]*)\s*:\s*\{([^{}]*?\bdefault\s*:\s*(-?\d+(?:\.\d+)?)\b[^{}]*)\}")


#: a setting of how a build LOOKS (a line width, a transparency, a label size), never a number of its rule
_COSMETIC = re.compile(r"\b(?:width|thickness|size|transparen\w*|opacity|font|decimals?|precision|offset|max\w*|"
                       r"show|display|style)\b", re.I)


def _num_in(n: str, text: str) -> bool:
    try:
        v = float(n)
    except ValueError:
        return False
    for m in re.finditer(r"(?<![\w.])(\d+(?:\.\d+)?)(?![\w])", text or ""):
        try:
            if float(m.group(1)) == v:
                return True
        except ValueError:
            continue
    return False


def unstated_settings(source: Any, message: Any, reply: Any, lane: str = "pine") -> List[str]:
    """The numeric settings of a build ("Breakout lookback 20") whose default the member's words do not give and the
    reply does not say, in script order (at most four)."""
    if not isinstance(source, str):
        return []
    said = f"{message or ''} {reply or ''}"
    out: List[str] = []
    if lane == "pine":
        found = [(m.group(2) or "", m.group(1)) for m in _PINE_INPUT.finditer(source)]
    else:
        found = []
        for m in _JS_INPUT.finditer(source):
            label = re.search(r"\b(?:label|title|name)\s*:\s*(['\"`])((?:(?!\1).){1,60})\1", m.group(2))
            found.append((label.group(2) if label else "", m.group(3)))
    for title, value in found:
        if not title or _COSMETIC.search(title) or _num_in(value, said):
            continue
        out.append(f"{title.strip()} {value}")
        if len(out) >= 4:
            break
    return out


def settings_line(source: Any, message: Any, reply: Any, lane: str = "pine") -> str:
    """"Numbers I chose, all changeable in the indicator's settings: <title> <value>, ..." for a first build whose
    reply left them unsaid, else ""."""
    items = unstated_settings(source, message, reply, lane)
    if not items:
        return ""
    return "Numbers I chose, all changeable in the indicator's settings: " + ", ".join(items) + "."
