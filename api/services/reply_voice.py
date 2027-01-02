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
MASTER_EDIT_SHORT_RULE = (
    "For a change to an existing script, the reply says only what changed and its new value, naming any setting the "
    "change added, removed or left off, in one or two sentences (then the one offer); it does not restate the parts "
    "that stayed the same.")
#: the reply rules of both script lanes and the reply-only call, in one string
#: ⭐⭐ (2026-12-11, REPORT-1200 communication) ...and the SHAPE every lane's reply takes (`reply_voice_shape`)
from api.services.reply_voice_shape import REPLY_SHAPE_RULE  # noqa: E402 -- a pure constant, no import cycle
MASTER_SCRIPT_REPLY_RULES = " ".join((READ_IT_RULE, DEFAULTS_RULE, PLAIN_WORDS_RULE, ONE_NEXT_STEP_RULE, REPLY_SHAPE_RULE))
#: ⭐⭐ (2026-12-25) what is on the chart first, then what to check; short; settings only when asked; one offer on a first
#: build only (`reply_brief`; DOOR_REPLY_BRIEF=off: the rules above, exactly). The formula lane keeps its own.
from api.services import reply_brief  # noqa: E402 -- pure constants, no import cycle
SCRIPT_REPLY_RULES = (" ".join((reply_brief.ORDER_RULE, reply_brief.SETTINGS_RULE, PLAIN_WORDS_RULE, reply_brief.OFFER_RULE))
                      if reply_brief.on() else MASTER_SCRIPT_REPLY_RULES)
EDIT_SHORT_RULE = reply_brief.EDIT_RULE if reply_brief.on() else MASTER_EDIT_SHORT_RULE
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


def closing_offer(text: Any) -> Optional[str]:
    """The reply's closing offer (its last sentence, a question, after at least one other), or None."""
    t = str(text or "").strip()
    at = _offer_at(t)
    return t[at:].strip() if at > 0 else None


def offer_last(said: Any, offer: Optional[str]) -> str:
    """⭐ (2026-12-20, headline HL1220 long_conversation-D001 / volume-D003, set N N535 x3: "Want a flatten-at-the-close
    rule? On the last 4019 5-minute bars, ending 12 Dec, the table reads ...") THE ASSISTANT'S CLOSING OFFER STAYS THE
    LAST THING READ, whatever door lines were added after it: ``offer`` (`closing_offer` of the reply before the door's
    lines) is moved back to the end. Text without it, or already ending on it: unchanged."""
    text = str(said or "").strip()
    if not offer or offer not in text or text.endswith(offer):
        return text
    i = text.rfind(offer)
    rest = re.sub(r"\s{2,}", " ", (text[:i].rstrip() + " " + text[i + len(offer):].lstrip()).strip())
    return (rest + " " + offer).strip()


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


_LIST_ROW = re.compile(r"^\s*(?:[-*\u2022]|\d{1,2}[.)])\s+(.+?)\s*$")


def list_said(text: Any) -> Any:
    """⭐⭐ (2027-01-01) A LIST IN A REPLY IS SAID AS A SENTENCE. The window shows a reply as running text, so "The rules are:" and seven
    rows read "- close above the 150 - the 150 above the 200 ... high Each bar is judged". Its rows are joined by semicolons and
    closed by a full stop; a reply with no list is returned as it came."""
    if not isinstance(text, str) or "\n" not in text:
        return text
    out: List[str] = []
    rows: List[str] = []

    def close() -> None:
        if rows:
            said = "; ".join(r.rstrip(" .;,") for r in rows) + "."
            out.append(f"{out.pop()} {said}" if out and out[-1].rstrip().endswith(":") else said)
            rows.clear()

    for line in text.split("\n"):
        m = _LIST_ROW.match(line)
        if m:
            rows.append(m.group(1))
        elif line.strip():
            close()
            out.append(line)
    close()
    return "\n".join(out)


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
    from api.services import chart_key                 # noqa: PLC0415 -- (2026-12-22) the colour by eye, never "silver"
    if chart_key.on():
        return chart_key.family(hexstr if hexstr.startswith("#") else "#" + hexstr)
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


def legend_items_js(source: Any, turns: Any = None) -> List[str]:
    """The JavaScript lane's legend: each output on the chart with a label, in the colour the program draws it in
    (`chart_key.js_items`; ``turns``: the conversation, for the writer's own colour words)."""
    if not isinstance(source, str) or not source.strip():
        return []
    from api.services import chart_key                 # noqa: PLC0415
    if chart_key.on():
        return chart_key.js_items(source, chart_key.said_texts(turns))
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


#: a count a member writes as a word ("three weeks", "twice its average"); "one" is left out: it is rarely a number given
_NUMBER_WORDS = {"two": 2.0, "three": 3.0, "four": 4.0, "five": 5.0, "six": 6.0, "seven": 7.0, "eight": 8.0, "nine": 9.0,
                 "ten": 10.0, "twelve": 12.0, "twenty": 20.0, "thirty": 30.0, "fifty": 50.0, "hundred": 100.0,
                 "twice": 2.0, "double": 2.0, "triple": 3.0, "half": 0.5}


#: a member's number with thousands separators or a unit after it: "9,000,000", "1R", "1.5x", "3%", "9M", "9 million"
_UNIT_NUMBER = re.compile(
    r"(?<![\w.,])(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s?"
    r"(r|x|%|k|m|mm|mn|b|bn|thousand|million|mil|billion)?(?![\w])", re.I)
#: what a size word multiplies by
_SCALES = {"k": 1e3, "thousand": 1e3, "m": 1e6, "mm": 1e6, "mn": 1e6, "million": 1e6, "mil": 1e6, "b": 1e9, "bn": 1e9,
           "billion": 1e9}


def _unit_numbers(text: str) -> List[float]:
    """Every number in ``text`` with its separators read and, for a K / M / B size, both as written and at full size."""
    out: List[float] = []
    for m in _UNIT_NUMBER.finditer(text or ""):
        try:
            x = float(m.group(1).replace(",", ""))
        except ValueError:
            continue
        out.append(x)
        scale = _SCALES.get((m.group(2) or "").lower())
        if scale:
            out.append(round(x * scale, 6))
    return out


def _num_in(n: str, text: str) -> bool:
    try:
        v = float(n)
    except ValueError:
        return False
    # ⭐ (2026-12-14, set d multi_timeframe-D006 / relative_strength-D002) a member's "-1" or "minus 2" is the same number
    # as a setting's -1: compared by size, so a signed default is never listed as a number the assistant chose
    for m in re.finditer(r"(?<![\w.])(\d+(?:\.\d+)?)(?:x|%|st|nd|rd|th)?(?![\w])", text or ""):
        try:
            if abs(float(m.group(1))) == abs(v):
                return True
        except ValueError:
            continue
    # ⭐⭐ (2026-12-21, shortfall triage #7: capability-M037 / N041 / N435) A NUMBER THE MEMBER WROTE WITH A UNIT IS THEIRS.
    # "moves to breakeven after a 1R gain", "2R, 3R and 6R targets" and "over 9 million shares" were answered "Numbers I
    # chose: Gain to breakeven (R) 1", "Target 3 (R) 6" and "Heavy volume (shares) 9000000": an R multiple, a K / M / B
    # size (as written, 9, and at full size, 9,000,000) and a number with thousands separators all name the setting
    if any(abs(x) == abs(v) for x in _unit_numbers(text)):
        return True
    # ⭐⭐ (2026-12-16, dev asks J012, J026 and J025) A NUMBER THE MEMBER GAVE IN WORDS, OR INSIDE A RANGE THEY GAVE, IS
    # THEIRS. "volume twice its average" and "three weeks in a row" were answered "Numbers I chose: Volume multiple 2" and
    # "Tight weeks in a row 3"; "8 EMAs from 10 to 80" listed four of the lengths in between as the assistant's choice.
    low = (text or "").lower()
    for word, n in _NUMBER_WORDS.items():
        if n == abs(v) and re.search(r"\b" + word + r"\b", low):
            return True
    for m in re.finditer(r"\b(?:from|between)\s+(\d+(?:\.\d+)?)\s+(?:to|and)\s+(\d+(?:\.\d+)?)", low):
        if float(m.group(1)) < abs(v) < float(m.group(2)):
            return True
    return False


def member_words(turns: Any) -> str:
    """⭐ (2026-12-14, set d state_machine-D006) everything the member wrote in the conversation's recent turns: a first
    build after a question ("ok, the first one") carries the numbers the member gave a turn earlier."""
    return " ".join(t["text"] for t in (turns or []) if isinstance(t, dict) and t.get("role") == "member"
                    and isinstance(t.get("text"), str))


def conversation_words(turns: Any) -> str:
    """⭐⭐ (2026-12-21, shortfall triage #7: state_machine-D006, capability-M038 / N041) everything said in the
    conversation's recent turns, by the member AND by the assistant. A number either side has already named is not a
    number this build newly chose: a follow-up whose build keeps the settings of the first answered "Numbers I chose:
    Heavy volume (shares) 9000000" again, and "Labels kept 50" after the first reply had said the newest 50 labels are
    kept. So the settings line names only what is new to the conversation, and says nothing when nothing is."""
    return " ".join(t["text"] for t in (turns or []) if isinstance(t, dict) and t.get("role") in ("member", "assistant")
                    and isinstance(t.get("text"), str))


def unstated_settings(source: Any, message: Any, reply: Any, lane: str = "pine", turns: Any = None) -> List[str]:
    """The numeric settings of a build ("Breakout lookback 20") whose default the member's words (this message and the
    member's earlier turns), the assistant's earlier turns and this reply do not say, in script order (at most four)."""
    if not isinstance(source, str):
        return []
    said = f"{message or ''} {conversation_words(turns)} {reply or ''}"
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


def settings_line(source: Any, message: Any, reply: Any, lane: str = "pine", turns: Any = None) -> str:
    """"Numbers I chose, all changeable in the indicator's settings: <title> <value>, ..." for a first build whose
    reply left them unsaid, else ""."""
    if reply_brief.on():                               # (2026-12-25) no inventory of the panel's defaults
        return ""
    items = unstated_settings(source, message, reply, lane, turns)
    if not items:
        return ""
    return "Numbers I chose, all changeable in the indicator's settings: " + ", ".join(items) + "."


# ── ⭐⭐ (2026-12-11, REPORT-1200 set A cluster 2: 28 FAIL items) THE MEMBER SEES ONLY THE FINAL BUILD ──────────────────
# A build the door checked and sent back for ONE repair comes home with the model's account of the REPAIR ("Fixed: the
# required hidden plot now carries the bar's high", "Same counter, with the running count now started 200 bars back
# instead of 300", "Everything else is unchanged"). The member never saw the attempt it repairs: to them that is talk
# about a hidden draft, and on a first build "unchanged" describes nothing they have. The reply describes the build.

#: the member's own words that ask for a repair: then "Fixed ..." answers them
FIX_ASKED = re.compile(r"\b(?:fix\w*|broke\w*|wrong|bug\w*|errors?|not\s+working|doesn'?t\s+work|isn'?t\s+working|"
                       r"blank|empty|nothing\s+(?:shows?|appears?|draws?|plots?)|missing|issue|problem|glitch\w*|"
                       r"squash\w*|squeez\w*)\b", re.I)
#: a sentence that narrates a repair, on any turn: "Fixed ...", the defect it had ("was coming out blank"), plumbing
REPAIR_LEAD = re.compile(r"^(?:I\s+(?:have\s+)?)?(?:Fixed|Repaired|Corrected)\b", re.I)
REPAIR_DEFECT = re.compile(
    r"\b(?:was|were)\s+(?:coming\s+out|returning|being\s+(?:wiped|read|squash\w*|carried)|reading\s+as|drawing\s+nothing)\b|"
    r"\b(?:lines?|plots?|values?|levels?|outputs?|it|they)\s+(?:was|were)\s+(?:coming\s+out\s+)?(?:blank|empty)\b|\bwhich\s+is\s+what\s+was\b|\bcould\s+never\s+(?:fire|draw|plot|show)\b|\bnothing\s+ever\s+qualified\b|"
    r"\b(?:no\s+longer|stopped)\s+(?:squash\w*|squeez\w*|reads?\s+as\s+empty|comes?\s+out\s+blank|blank)\b|"
    r"\bscale\s+problem\b|\bthe\s+(?:required\s+)?hidden\s+(?:plot|reference\s+line|value)\b[^.]*\b(?:now|instead|no\s+longer)\b|"
    r"\bTo\s+get\s+the\s+[\w+\-]+(?:\s+[\w+\-]+)?\s+(?:lines?\s+)?(?:plotting|working|drawing|to\s+(?:plot|draw|show))\b|"
    r"\binstead\s+of\s+(?:leaving\s+(?:them|it|those\s+bars)\s+)?blank\b|\bso\s+the\s+(?:line|level|mark|marker)\s+is\s+drawn\s+instead\b|"
    r"\bnothing\s+(?:drew|was\s+drawn|showed|plotted|fired)\s+before\b|\bwhy\s+nothing\s+(?:drew|showed|plotted|was\s+showing)\b|"
    r"\b(?:and|so\s+it)\s+drew\s+nothing\b|\bsquash\w*|\bsqueez\w*\s+(?:the\s+)?(?:candles|price|pane|scale|plot)\b|"
    r"^(?:Only|Just)\s+the\s+(?:hidden|required)\b",
    re.I)
#: on a FIRST build only (nothing was built before): a CLAUSE that carries something over from a build the member never
#: had ("everything else is unchanged", "same measure as before", "no longer")
FIRST_CARRYOVER = re.compile(
    # ⚰️ (2027-01-02, sfresh-034) the bare words were cut too: "Partly cloudy: everything else" is a RULE, and the member read "Partly
    # cloudy." with nothing behind it. What is carried over is said to be kept, or to be the same
    r"\bas\s+before\b|\b(?:everything|all)\s+else\s+(?:(?:is|are|was|were|stays?|stayed|remains?|remained|keeps?|kept|works?|looks?|reads?)\s+)?"
    r"(?:still\s+|exactly\s+|just\s+|left\s+)?(?:unchanged|untouched|unaltered|identical|intact|preserved|kept|the\s+same|as\s+(?:it|they|is|was|you)|in\s+place|alone)\b|"
    r"\b(?:kept|keeps?|keeping|left|leaves?|leaving|preserv(?:ed|es|ing))\s+(?:everything|all)\s+else\b|"
    r"\b(?:the\s+)?(?:rest|labels?|lines?|rules?|logic|measure|colou?rs|settings|inputs|averages?|markers?|shading|band|"
    r"levels?|counts?|table|triangles?|arrows?|zones?|boxes)\b[^.;,]*\b(?:is|are|stays?|remains?)\s+(?:still\s+)?unchanged\b|"
    r"\bnothing\s+about\s+the\s+(?:rules?|colou?rs|numbers)\b|\bonly\s+(?:changed|renamed)\b",
    re.I)
#: a LEAD clause that carries over ("Same counter, with ...", "I kept the same measure and only changed ..."): the
#: sentence keeps only what follows its first colon, else it goes
FIRST_LEAD = re.compile(r"^(?:I\s+)?(?:Dropped|Removed|Swapped)\b|^(?:The\s+)?Same\s+(?:\w+[\s/-]+){0,2}?(?:as\s+before|rule|rules|measure|measurement|formula|"
                        r"counter|script|build|indicator|logic|setup|lines?|panel|reading)\b|^I\s+kept\s+the\s+same\b|"
                        r"^(?:Only|Just)\s+the\s+(?:hidden|required)\b", re.I)
#: ... and the words of one: "now", "now also", "instead of <the hidden attempt>", "alongside the existing"
_FIRST_WORDS = (
    (re.compile(r",?\s+instead\s+of\s+[^,.;:()]*", re.I), ""),
    (re.compile(r"(?<!right\s)(?<!from\s)\bnow\s+(?=\w)(?!on\b)", re.I), ""),
    (re.compile(r"\balongside\s+the\s+existing\b", re.I), "alongside the"),
    (re.compile(r"\bthe\s+existing\s+", re.I), "the "),
)
#: the word rewrite runs only on a sentence that speaks of the build as CHANGED ("now ... instead of", "the existing"): an
#: "instead of" alone is a substitution the member must hear (a 50-day SMA instead of an EMA), never cut
_NOW_OR_INSTEAD = re.compile(r"(?<!right\s)(?<!from\s)\bnow\b(?!\s+on\b)[^.;:]*\binstead\s+of\b|\bnow\s+also\b|"
                             r"\bthe\s+existing\b", re.I)
#: a defect said as the REASON for a substitution the member should know ("needs more monthly history than this chart
#: loads"): a disclosure, kept
_SUBSTITUTION_REASON = re.compile(r"\bneeds?\s+more\b|\bthan\s+(?:this|the)\s+chart\s+(?:loads|has|holds)\b", re.I)
_CLAUSES = re.compile(r"(;\s+|:\s+|,\s+(?:and|so|but|with|while)\s+|,\s+)")


def _clause_cut(sentence: str, rx: "re.Pattern[str]") -> str:
    """``sentence`` without its clauses that ``rx`` finds; "" when every clause goes or what is left is a scrap."""
    parts = _CLAUSES.split(sentence)
    pieces = [("", parts[0])] + [(parts[k], parts[k + 1]) for k in range(1, len(parts) - 1, 2)]
    rest = [(sep, x) for sep, x in pieces if x.strip() and not rx.search(x)]
    if len(rest) == len(pieces):
        return sentence
    if not rest:
        return ""
    first = rest[0][1].strip().rstrip(".!?,;")
    joined = (first[:1].upper() + first[1:] + "".join(sep + x for sep, x in rest[1:])).strip().rstrip(" ,;:")
    if len(joined) < 25:
        return ""
    return joined if joined.endswith((".", "!", "?")) else joined + "."


def _first_words(sentence: str) -> str:
    out = sentence
    for rx, repl in _FIRST_WORDS:
        out = rx.sub(repl, out)
    out = re.sub(r"\s{2,}", " ", out).strip()
    return out[:1].upper() + out[1:] if out else out


#: (cluster 2, plumbing) a clause about how UCT ran it: a hidden helper plot, a lane or a writer that turned it down
PLUMBING = re.compile(r"\bhidden\s+(?:dummy\s+|session-code\s+|helper\s+|reference\s+|pass/fail\s+)?(?:plot|column|value|series|output|line)s?\b|"
                      r"\bdummy\s+plot\b|\bUCT's\s+(?:Pine|JavaScript|JS|formula)\s+(?:writer|lane)\b|\bturned\s+this\s+(?:one\s+)?down\b|"
                      r"\bthat\s+lane\b|\bthe\s+(?:Pine|JavaScript|JS|formula)\s+lane\b", re.I)


#: a thing the chart draws, named (never "bars", which a defect's history also speaks of)
_DRAWN_THING = re.compile(r"\b(?:lines?|histogram|columns|markers?|triangles?|arrows?|dots?|labels?|tables?|boxes|box|"
                          r"fill|shad\w+|background|band|cloud|guide|step\s+line|candles?)\b", re.I)


def _repair_kind(sentence: str, fix_asked: bool, first: bool = False) -> bool:
    """A sentence that narrates a hidden repair (its lead or the defect it had), the member not having asked for one."""
    return bool(not fix_asked and (REPAIR_LEAD.search(sentence) or REPAIR_DEFECT.search(sentence))
                and not _SUBSTITUTION_REASON.search(sentence))


def cut_repair_talk(text: Any, message: Any = "", first: bool = False) -> Any:
    """``text`` without the sentences that narrate a hidden repair (`REPAIR_LEAD`, `REPAIR_DEFECT`) unless the member's
    own words asked for a fix, and, on a first build, without those that carry something over from an earlier build
    (`FIRST_CARRYOVER`). A sentence whose lead clause (up to its first colon) is repair talk keeps the description after
    it. UCT's own lines are kept. A non-string is returned as it came. Never raises."""
    if not isinstance(text, str) or not text.strip():
        return text
    try:
        from api.services import reply_claims           # noqa: PLC0415
        fix_asked = bool(isinstance(message, str) and FIX_ASKED.search(message))
        kept: List[str] = []
        for sentence in sentences(text):
            s = sentence.strip()
            if reply_claims.DOOR_LINE.search(s):
                kept.append(s)
                continue
            if _repair_kind(s, fix_asked):
                head, colon, tail = s.partition(": ")
                if REPAIR_DEFECT.search(tail):             # keep what the tail says of the build, not its defect,
                    tail = _clause_cut(tail, REPAIR_DEFECT)  # and only when what is left says what is drawn
                    tail = tail if _DRAWN_THING.search(tail) else ""
                if not (colon and tail.strip() and len(tail) > 40 and not PLUMBING.search(head)):
                    continue
                s = tail[:1].upper() + tail[1:]
            if first and FIRST_LEAD.search(s):
                head, colon, tail = s.partition(": ")
                s = (tail[:1].upper() + tail[1:]) if colon and len(tail) > 40 and not FIRST_LEAD.search(tail) else ""
            if first and s:
                s = _clause_cut(s, FIRST_CARRYOVER) if FIRST_CARRYOVER.search(s) else s
                s = _first_words(s) if s and _NOW_OR_INSTEAD.search(s) else s
            if s:
                kept.append(s)
        return cut_plumbing(" ".join(kept), message)
    except Exception:                                   # noqa: BLE001
        return text


_PLUMB_SPLIT = re.compile(r"(;\s+|,\s+(?:and|so|but|while)\s+)")


def cut_plumbing(text: Any, message: Any = "") -> Any:
    """``text`` without each clause about how UCT ran the build (`PLUMBING`): the clause goes, or the sentence when it
    is all plumbing. A clause after ", so" that says what was done instead is kept. Words the member used are theirs.
    Never raises."""
    if not isinstance(text, str) or not PLUMBING.search(text):
        return text
    try:
        if isinstance(message, str) and PLUMBING.search(message):
            return text
        from api.services import reply_claims           # noqa: PLC0415
        kept: List[str] = []
        for sentence in sentences(text):
            s = sentence.strip()
            if reply_claims.DOOR_LINE.search(s) or not PLUMBING.search(s):
                kept.append(s)
                continue
            parts = _PLUMB_SPLIT.split(s)
            pieces = [("", parts[0])] + [(parts[k], parts[k + 1]) for k in range(1, len(parts) - 1, 2)]
            rest = [(sep, x) for sep, x in pieces if x.strip() and not PLUMBING.search(x)]
            if not rest:
                continue
            first_piece = rest[0][1].strip().rstrip(".!?,;")
            if len(first_piece) < 12 and len(rest) == 1:
                continue
            joined = (first_piece[:1].upper() + first_piece[1:] + "".join(sep + x for sep, x in rest[1:])).rstrip(" ,;")
            kept.append(joined if joined.endswith((".", "!", "?")) else joined + ".")
        return " ".join(kept)
    except Exception:                                   # noqa: BLE001
        return text
