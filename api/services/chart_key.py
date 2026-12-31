# -*- coding: utf-8 -*-
"""(2026-12-22, set N: capability-N070, capability-N045) THE "On the chart:" KEY SAYS ONLY WHAT A MEMBER CAN CHECK.

The key (`reply_voice.legend_line`) names each line and marker a JavaScript build draws with its colour. Graders failed
it in every sample of two ideas, for four things this module answers:

  1. THE COLOUR WORD IS THE COLOUR, BY EYE (`colour_word`). The word was the nearest of sixteen RGB points, one of them
     "silver": a lavender line and a slate one both read "silver". A colour is now named by its hue family (red, orange,
     yellow, green, teal, aqua, blue, purple, pink, brown) and is grey, white or black only when it has no hue to speak
     of. When the writer's own earlier reply already names that colour with a word that is fair for it ("green" for a
     teal-green, "violet" for a purple), the key says the writer's word, so the two never disagree.
  2. A COLOUR SET BAR BY BAR IS THE COLOUR THE PROGRAM GIVES (`js_items`). The key read only the declared `color:`,
     which a program that returns `{ value, color }` never draws in. The colours are read off the program's own
     `compute`: the colour settings it picks from, at their defaults; several are said together ("green, red or grey").
  3. A HIDDEN COPY IS NOT ON THE CHART. An output switched off by default (`showWhen` on a setting that is off, a value
     returned only while a setting is on, a colour that is clear for the default choice) is not listed.
  4. NOT SURE IS SAID WITHOUT A COLOUR. When the program's colour cannot be read for certain, the item is "line = Name".

The program is READ, never run: a condition is settled only when it compares settings at their defaults; any other
condition keeps both of its sides. ⛔ NEVER RAISES ([] / "").  Kill switch: ``DOOR_CHART_KEY=off`` (the key as it was).
"""
from __future__ import annotations

import colorsys
import os
import re
from typing import Any, Dict, Iterable, List, Optional, Tuple

KEY_ENV = "DOOR_CHART_KEY"
#: the most colours one item names; a line that takes more is named without a colour
MOST_COLOURS = 3
#: the most items one key lists (as it always was)
MOST_ITEMS = 6
#: the words a writer may fairly use for each family the key names (the key then says the writer's word)
FAIR_WORDS: Dict[str, Tuple[str, ...]] = {
    "red": ("red",), "maroon": ("maroon", "red"), "orange": ("orange",), "brown": ("brown",),
    "yellow": ("yellow", "gold"), "olive": ("olive",), "green": ("green", "lime"), "teal": ("teal", "green"),
    "aqua": ("aqua", "cyan", "turquoise"), "blue": ("blue", "navy"),
    "purple": ("purple", "violet", "lavender", "lilac"), "pink": ("pink", "magenta", "fuchsia"),
    "grey": ("grey", "gray", "silver"), "white": ("white",), "black": ("black",),
}
_KINDS = {"marker": "marker", "histogram": "histogram", "fill": "fill", "background": "background",
          "hline": "level", "line": "line", "area": "area", "arrow": "arrow"}
_IDENT = r"[A-Za-z_$][\w$]*"
_UNKNOWN = object()                # a value the reading cannot settle
#: leaves of a reading that are not a colour
_CLEAR, _PLAIN, _UNSURE, _MAYBE_HIDDEN = "<clear>", "<plain>", "<unsure>", "<maybe-hidden>"


def on() -> bool:
    return (os.environ.get(KEY_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


# ── 1. the colour word ──────────────────────────────────────────────────────────────────────────────────────────────

def _rgba(colour: Any) -> Optional[Tuple[int, int, int, float]]:
    """``(r, g, b, opacity)`` of a hex (3, 4, 6 or 8 digits) or an ``rgb()`` / ``rgba()``, else None."""
    if not isinstance(colour, str):
        return None
    c = colour.strip().lower()
    m = re.fullmatch(r"#?([0-9a-f]{3,8})", c)
    if m and len(m.group(1)) in (3, 4, 6, 8) and (c.startswith("#") or len(m.group(1)) in (6, 8)):
        h = m.group(1)
        if len(h) in (3, 4):
            h = "".join(ch * 2 for ch in h)
        r, g, b = (int(h[i:i + 2], 16) for i in (0, 2, 4))
        return r, g, b, (int(h[6:8], 16) / 255 if len(h) == 8 else 1.0)
    m = re.fullmatch(r"rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*([\d.]+)\s*)?\)", c)
    if m:
        try:
            return (min(255, int(m.group(1))), min(255, int(m.group(2))), min(255, int(m.group(3))),
                    float(m.group(4)) if m.group(4) is not None else 1.0)
        except ValueError:
            return None
    return None


def _lab(r: int, g: int, b: int) -> Tuple[float, float, float]:
    def lin(c: float) -> float:
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    rl, gl, bl = lin(r / 255), lin(g / 255), lin(b / 255)
    x = (0.4124 * rl + 0.3576 * gl + 0.1805 * bl) / 0.95047
    y = 0.2126 * rl + 0.7152 * gl + 0.0722 * bl
    z = (0.0193 * rl + 0.1192 * gl + 0.9505 * bl) / 1.08883

    def f(t: float) -> float:
        return t ** (1 / 3) if t > 0.008856 else 7.787 * t + 16 / 116

    return 116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))


def family(colour: Any) -> str:
    """The plain family word of a colour, by eye: its hue when it has one, else grey, white or black. '' for a text
    that is no colour. A colour with a hue is NEVER grey: a lavender is purple, a slate blue-grey is grey."""
    rgba = _rgba(colour)
    if rgba is None:
        return ""
    r, g, b, _ = rgba
    light, a, bb = _lab(r, g, b)
    chroma = (a * a + bb * bb) ** 0.5
    hue = colorsys.rgb_to_hls(r / 255, g / 255, b / 255)[0] * 360
    # no hue to speak of: nearly none at all, or a faint cool cast (a slate, a blue-grey)
    if chroma < 10 or (chroma < 17 and 170 <= hue < 265):
        return "white" if light >= 93 else "black" if light <= 26 else "grey"
    if hue >= 345 or hue < 10:
        return "pink" if light > 78 else "maroon" if light < 32 else "red"
    if hue < 42:
        return "brown" if light < 50 else "orange"
    if hue < 64:
        return "olive" if light < 55 else "yellow"
    if hue < 165:
        return "green"
    if hue < 183:
        return "aqua" if hue >= 175 and max(r, g, b) >= 238 else "teal"
    if hue < 195:
        return "aqua"
    if hue < 248:
        return "blue"
    if hue < 310:
        return "purple"
    return "maroon" if light < 32 else "pink"


def _sentences(texts: Iterable[Any]) -> List[str]:
    """The writer's own sentences of earlier replies, newest first (UCT's own lines, this key included, left out)."""
    out: List[str] = []
    try:
        from api.services import reply_claims, reply_voice     # noqa: PLC0415 -- they import this module
        for t in reversed([t for t in texts if isinstance(t, str) and t.strip()]):
            out.extend(s.strip() for s in reply_voice.sentences(t)
                       if s.strip() and not reply_claims.DOOR_LINE.search(s.strip()))
    except Exception:                                   # noqa: BLE001
        return []
    return out


def said_texts(turns: Any) -> List[str]:
    """The assistant's earlier replies of a conversation, oldest first ([] for none)."""
    try:
        return [t["text"] for t in (turns or []) if isinstance(t, dict) and t.get("role") == "assistant"
                and isinstance(t.get("text"), str)]
    except Exception:                                   # noqa: BLE001
        return []


def colour_word(colour: Any, said: Iterable[Any] = (), label: str = "") -> str:
    """The word the key says for a colour: a colour NAME as written ('aqua'), else the family of the hex (`family`), or
    the writer's own earlier word for it when that word is fair for the colour (`FAIR_WORDS`; a sentence naming
    ``label`` first, else the newest). '' for a text that is no colour, or one that is fully clear."""
    try:
        if not isinstance(colour, str) or not colour.strip():
            return ""
        c = colour.strip().lower()
        rgba = _rgba(c)
        if rgba is None:
            from api.services import reply_voice              # noqa: PLC0415
            return c if c in reply_voice._COLOUR_WORDS else ""
        if rgba[3] <= 0:
            return ""
        fam = family(c)
        fair = FAIR_WORDS.get(fam, (fam,))
        rx = re.compile(r"\b(" + "|".join(fair) + r")\b", re.I)
        sentences = _sentences(said)
        named = [s for s in sentences if label and label.lower() in s.lower()]
        for s in named + sentences:
            m = rx.search(s)
            if m:
                return m.group(1).lower()
        return fam
    except Exception:                                   # noqa: BLE001
        return ""


# ── 2. reading a JavaScript program ─────────────────────────────────────────────────────────────────────────────────

def _no_comments(src: str) -> str:
    """The program with its comments blanked (strings kept), every character where it was."""
    out, i, quote, n = [], 0, None, len(src)
    while i < n:
        ch = src[i]
        if quote:
            out.append(ch)
            if ch == "\\" and i + 1 < n:
                out.append(src[i + 1])
                i += 2
                continue
            if ch == quote:
                quote = None
        elif ch in "'\"`":
            quote = ch
            out.append(ch)
        elif src.startswith("//", i):
            while i < n and src[i] != "\n":
                out.append(" ")
                i += 1
            continue
        elif src.startswith("/*", i):
            end = src.find("*/", i + 2)
            end = n if end < 0 else end + 2
            out.append(re.sub(r"[^\n]", " ", src[i:end]))
            i = end
            continue
        else:
            out.append(ch)
        i += 1
    return "".join(out)


def _close(text: str, at: int) -> int:
    """Where the bracket that opens at ``text[at]`` closes (strings skipped), or -1."""
    depth, i, quote = 0, at, None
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
        elif ch in "([{":
            depth += 1
        elif ch in ")]}":
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return -1


def _expr_end(text: str, start: int, entry: bool = False) -> int:
    """Where the expression that starts at ``start`` ends: a top-level ``;``, the closer of what holds it, a top-level
    ``,`` (an object ``entry``), or a line end that nothing carries on (a statement)."""
    depth, i, quote, n = 0, start, None, len(text)
    while i < n:
        ch = text[i]
        if quote:
            if ch == "\\":
                i += 2
                continue
            if ch == quote:
                quote = None
        elif ch in "'\"`":
            quote = ch
        elif ch in "([{":
            depth += 1
        elif ch in ")]}":
            if depth == 0:
                return i
            depth -= 1
        elif depth == 0:
            if ch == ";" or (ch == "," and entry):
                return i
            if ch == "\n" and not entry:
                before = text[start:i].rstrip()
                after = text[i:].lstrip()
                if not (before[-1:] in "?:|&+-*/%<>=!,(." or re.match(r"[?:.|&+*/%]", after)) and before:
                    return i
        i += 1
    return n


def _split(expr: str, ops: Tuple[str, ...]) -> List[str]:
    """``expr`` split at each top-level occurrence of one of ``ops`` (strings and brackets skipped)."""
    parts, depth, i, quote, last, n = [], 0, 0, None, 0, len(expr)
    while i < n:
        ch = expr[i]
        if quote:
            if ch == "\\":
                i += 2
                continue
            if ch == quote:
                quote = None
        elif ch in "'\"`":
            quote = ch
        elif ch in "([{":
            depth += 1
        elif ch in ")]}":
            depth -= 1
        elif depth == 0:
            hit = next((o for o in ops if expr.startswith(o, i)), None)
            if hit:
                parts.append(expr[last:i])
                i += len(hit)
                last = i
                continue
        i += 1
    parts.append(expr[last:])
    return parts


def _ternary(expr: str) -> Optional[Tuple[str, str, str]]:
    """``(condition, then, else)`` of a top-level ``a ? b : c`` (``?.`` and ``??`` are not it), else None."""
    depth, i, quote, n, q, nested = 0, 0, None, len(expr), -1, 0
    while i < n:
        ch = expr[i]
        if quote:
            if ch == "\\":
                i += 2
                continue
            if ch == quote:
                quote = None
        elif ch in "'\"`":
            quote = ch
        elif ch in "([{":
            depth += 1
        elif ch in ")]}":
            depth -= 1
        elif depth == 0 and ch == "?":
            if expr.startswith("??", i):
                i += 2
                continue
            if expr[i + 1:i + 2] == "." and not expr[i + 2:i + 3].isdigit():
                i += 2
                continue
            if q < 0:
                q = i
            else:
                nested += 1
        elif depth == 0 and ch == ":" and q >= 0:
            if nested:
                nested -= 1
            else:
                return expr[:q], expr[q + 1:i], expr[i + 1:]
        i += 1
    return None


def _bare(expr: str) -> str:
    e = expr.strip()
    while e.startswith("(") and _close(e, 0) == len(e) - 1:
        e = e[1:-1].strip()
    return e


def _string(expr: str) -> Optional[str]:
    """The text of a plain string literal (a template with no ``${``), else None."""
    e = expr.strip()
    if len(e) >= 2 and e[0] in "'\"`" and e[-1] == e[0] and e[0] not in e[1:-1] and "\\" not in e:
        return None if e[0] == "`" and "${" in e else e[1:-1]
    return None


def _entries(literal: str) -> Optional[List[Tuple[str, str]]]:
    """The entries of an object literal ``{ a: x, b, ...c }`` as ``(key, expression)`` (a shorthand is its own name, a
    spread is ``('...', expression)``), or None when it is not one."""
    e = literal.strip()
    if not (e.startswith("{") and _close(e, 0) == len(e) - 1):
        return None
    out: List[Tuple[str, str]] = []
    for part in _split(e[1:-1], (",",)):
        p = part.strip()
        if not p:
            continue
        if p.startswith("..."):
            out.append(("...", p[3:]))
            continue
        m = re.match(r"(?:(" + _IDENT + r")|(['\"])([^'\"]+)\2)\s*:(?!:)", p)
        if m:
            out.append((m.group(1) or m.group(3), p[m.end():]))
        elif re.fullmatch(_IDENT, p):
            out.append((p, p))
        else:
            return None
    return out


class _Fn:
    def __init__(self, params: List[str], body: str, at: int, end: int, block: bool):
        self.params, self.body, self.at, self.end, self.block = params, body, at, end, block


class _Env:
    """Where an expression is read: the parameters bound by the call that led here, and the function it is in."""

    def __init__(self, fn: Optional[_Fn] = None, bound: Optional[Dict[str, Tuple[str, "_Env"]]] = None,
                 outer: Optional["_Env"] = None):
        self.fn, self.bound, self.outer = fn, bound or {}, outer

    def param(self, name: str) -> Optional[Tuple[str, "_Env"]]:
        env: Optional[_Env] = self
        while env is not None:
            if name in env.bound:
                return env.bound[name]
            if env.fn is not None and name in env.fn.params:
                return None                              # a parameter nothing bound: not a variable of an outer scope
            env = env.outer
        return None

    def unbound(self, name: str) -> bool:
        env: Optional[_Env] = self
        while env is not None:
            if name in env.bound:
                return False
            if env.fn is not None and name in env.fn.params:
                return True
            env = env.outer
        return False


class _Program:
    """A JavaScript program's declarations and the statements of its ``compute``, read off the text."""

    def __init__(self, source: str):
        text = _no_comments(source.replace("\r\n", "\n"))
        self.inputs: Dict[str, Dict[str, Any]] = {}
        self.outputs: List[Dict[str, Any]] = []
        body = text
        for name in ("inputs", "outputs"):
            m = re.search(r"\b" + name + r"\s*:\s*\{", body)
            if not m:
                continue
            end = _close(body, m.end() - 1)
            if end < 0:
                continue
            for key, inner in self._declared(body[m.end():end]):
                (self._input if name == "inputs" else self._output)(key, inner)
            body = body[:m.start()] + " " * (end + 1 - m.start()) + body[end + 1:]     # never read as a statement
        self.text = body
        self.steps = 0
        self.fns: Dict[str, List[_Fn]] = {}
        self.assigned: Dict[str, List[Tuple[int, str]]] = {}
        self.props: Dict[Tuple[str, str], List[Tuple[int, str]]] = {}
        self.aliases = {"bar.input", "input", "inputs"}
        self.picked: Dict[str, str] = {}                 # `const { upCol } = bar.input`
        self.compute: Optional[_Fn] = None
        self._statements()

    @staticmethod
    def _declared(block: str) -> List[Tuple[str, str]]:
        out, i = [], 0
        for e in re.finditer(r"(" + _IDENT + r")\s*:\s*\{", block):
            if e.start() < i:
                continue
            end = _close(block, e.end() - 1)
            if end < 0:
                break
            out.append((e.group(1), block[e.end():end]))
            i = end
        return out

    def _input(self, key: str, inner: str) -> None:
        t = re.search(r"\btype\s*:\s*['\"](\w+)['\"]", inner)
        d = re.search(r"\bdefault\s*:\s*(?:(['\"])((?:(?!\1).)*)\1|(true|false)\b|(-?\d+(?:\.\d+)?)\b)", inner)
        default: Any = _UNKNOWN
        if d:
            default = d.group(2) if d.group(1) else (d.group(3) == "true") if d.group(3) else float(d.group(4))
        self.inputs[key] = {"type": t.group(1) if t else "", "default": default}

    def _output(self, key: str, inner: str) -> None:
        t = re.search(r"\btype\s*:\s*['\"](\w+)['\"]", inner)
        label = re.search(r"\blabel\s*:\s*(['\"`])((?:(?!\1).){1,60})\1", inner)
        colour = re.search(r"\bcolou?r\s*:\s*['\"`]([^'\"`]{1,30})['\"`]", inner)
        held = re.search(r"\bcolou?r\s*:\s*(" + _IDENT + r"(?:\." + _IDENT + r")?)\s*(?:,|$)", inner)
        show = re.search(r"\bshowWhen\s*:\s*['\"](" + _IDENT + r")['\"]", inner)
        self.outputs.append({"key": key, "type": t.group(1) if t else "line",
                             "label": label.group(2).strip() if label else "",
                             "colour": colour.group(1).strip() if colour else "",
                             "colour_from": held.group(1) if held and not colour else "",
                             "show_when": show.group(1) if show else "",
                             "hidden": bool(re.search(r"\b(?:hidden\s*:\s*true|visible\s*:\s*false)\b", inner))})

    def _statements(self) -> None:
        text = self.text
        for m in re.finditer(r"\bfunction\s+(" + _IDENT + r")\s*\(([^()]*)\)\s*\{", text):
            end = _close(text, m.end() - 1)
            if end > 0:
                self._fn(m.group(1), m.group(2), text[m.end() - 1:end + 1], m.end() - 1, end, True)
        m = re.search(r"\bcompute\s*(?::\s*(?:function\s*)?)?\(([^()]*)\)\s*(?:=>\s*)?\{", text)
        if m:
            end = _close(text, m.end() - 1)
            if end > 0:
                self.compute = _Fn(self._params(m.group(1)), text[m.end() - 1:end + 1], m.end() - 1, end, True)
        for m in re.finditer(r"(?<![\w$.])(?:const|let|var)\s*\{([^{}]*)\}\s*=\s*([\w$.]+)", text):
            if m.group(2) in self.aliases:
                for part in m.group(1).split(","):
                    names = [p.strip() for p in part.split(":")]
                    if names[0] and re.fullmatch(_IDENT, names[-1]):
                        self.picked[names[-1]] = names[0]
        for m in re.finditer(r"(?<![\w$.])(?:(?:const|let|var)\s+)?(" + _IDENT + r")\s*=(?![=>])\s*", text):
            end = _expr_end(text, m.end())
            expr = text[m.end():end].strip()
            arrow = re.match(r"(?:async\s+)?(?:\(([^()]*)\)|(" + _IDENT + r"))\s*=>\s*", expr)
            if arrow:
                body = expr[arrow.end():].strip()
                self._fn(m.group(1), arrow.group(1) if arrow.group(1) is not None else arrow.group(2), body,
                         m.end(), end, body.startswith("{"))
                continue
            if expr in self.aliases:
                self.aliases.add(m.group(1))
            self.assigned.setdefault(m.group(1), []).append((m.start(), expr))
        for m in re.finditer(r"(?<![\w$.])(" + _IDENT + r")(?:\.(" + _IDENT + r")|\[\s*['\"]([^'\"]+)['\"]\s*\])"
                             r"\s*=(?![=>])\s*", text):
            end = _expr_end(text, m.end())
            self.props.setdefault((m.group(1), m.group(2) or m.group(3)), []).append((m.start(), text[m.end():end]))

    @staticmethod
    def _params(text: str) -> List[str]:
        return [p.split("=")[0].strip() for p in text.split(",") if p.strip()]

    def _fn(self, name: str, params: str, body: str, at: int, end: int, block: bool) -> None:
        self.fns.setdefault(name, []).append(_Fn(self._params(params), body, at, end, block))

    # -- what a name stands for ------------------------------------------------------------------------------------
    def _inside(self, pos: int, env: _Env) -> int:
        """How closely a statement at ``pos`` belongs to where ``env`` reads (0: the same function; larger: an outer
        one; 99: elsewhere)."""
        depth, e = 0, env
        while e is not None:
            if e.fn is not None and e.fn.at <= pos <= e.fn.end:
                return depth
            depth, e = depth + 1, e.outer
        return 99

    def _nearest(self, found: List[Tuple[int, str]], env: _Env) -> List[str]:
        if not found:
            return []
        best = min(self._inside(pos, env) for pos, _ in found)
        return [expr for pos, expr in found if self._inside(pos, env) == best]

    def _returns(self, fn: _Fn) -> List[str]:
        """What a function hands back: its expression, or each ``return`` of its block (not those of a function
        written inside it)."""
        if not fn.block:
            return [fn.body]
        inner = [(f.at, f.end) for fs in self.fns.values() for f in fs if fn.at < f.at and f.end <= fn.end]
        out = []
        for m in re.finditer(r"(?<![\w$.])return\b", self.text[fn.at:fn.end + 1]):
            pos = fn.at + m.end()
            if any(a <= pos <= b for a, b in inner):
                continue
            out.append(self.text[pos:_expr_end(self.text, pos)])
        return out

    def _call(self, expr: str, env: _Env) -> Optional[List[Tuple[_Fn, _Env]]]:
        """A call of a function the program itself writes, as each definition with the environment its arguments
        bind; None when ``expr`` is not one."""
        m = re.match(r"(" + _IDENT + r")\s*\(", expr)
        if not m or m.group(1) not in self.fns or _close(expr, m.end() - 1) != len(expr) - 1:
            return None
        args = [a.strip() for a in _split(expr[m.end():-1], (",",))]
        out = []
        for fn in self.fns[m.group(1)]:
            home = env
            while home is not None and not (home.fn is not None and home.fn.at <= fn.at <= home.fn.end):
                home = home.outer
            out.append((fn, _Env(fn, {p: (args[i], env) for i, p in enumerate(fn.params) if i < len(args)}, home)))
        return out

    def _setting(self, expr: str) -> Optional[Dict[str, Any]]:
        """The setting an expression reads (``i.upCol`` after ``const i = bar.input``), else None."""
        e = expr.strip()
        if e in self.picked:
            return self.inputs.get(self.picked[e])
        head, _, key = e.rpartition(".")
        if head.strip() in self.aliases and re.fullmatch(_IDENT, key.strip()):
            return self.inputs.get(key.strip(), {"type": "", "default": _UNKNOWN})
        return None

    def _setting_test(self, cond: str, env: _Env, depth: int = 0) -> bool:
        """Is a condition a test of SETTINGS alone (``i.style.toLowerCase() === k``, ``!i.show``), with nothing of the
        bar in it? Such a condition, when its settings cannot be read, may hold a copy the member has switched off."""
        seen = False
        for part in _split(cond, ("!==", "===", "!=", "==", "&&", "||")):
            e = _bare(part)
            while e.startswith("!"):
                e = _bare(e[1:])
            e = re.sub(r"(?:\.(?:toLowerCase|toUpperCase|trim)\(\s*\))+$", "", e).strip()
            if self._setting(e) is not None:
                seen = True
                continue
            if _string(e) is not None or re.fullmatch(r"true|false|null|-?\d+(?:\.\d+)?", e):
                continue
            if not re.fullmatch(_IDENT, e) or depth > 2:
                return False
            bound = env.param(e)
            found = [bound[0]] if bound is not None else self._nearest(self.assigned.get(e, []), env)
            if not found or env.unbound(e):
                return False
            inner = [self._setting_test(f, bound[1] if bound is not None else env, depth + 1) for f in found]
            literal = all(_string(_bare(f)) is not None for f in found)
            if not (all(inner) or literal):
                return False
            seen = seen or all(inner)
        return seen

    def _tick(self) -> bool:
        self.steps += 1
        return self.steps > 3000

    # -- a condition over settings at their defaults ----------------------------------------------------------------
    def const(self, expr: str, env: _Env, depth: int = 0) -> Any:
        """The value of an expression that only settings at their defaults decide, else ``_UNKNOWN``."""
        if depth > 12 or self._tick():
            return _UNKNOWN
        e = _bare(expr)
        if e in ("true", "false"):
            return e == "true"
        if e in ("null", "undefined"):
            return None
        s = _string(e)
        if s is not None:
            return s
        if re.fullmatch(r"-?\d+(?:\.\d+)?", e):
            return float(e)
        for ops, both in ((("||",), False), (("&&",), True)):
            parts = _split(e, ops)
            if len(parts) > 1:
                vals = [self.const(p, env, depth + 1) for p in parts]
                if any(v is not _UNKNOWN and bool(v) is not both for v in vals):
                    return not both
                return _UNKNOWN if any(v is _UNKNOWN for v in vals) else both
        for op in ("!==", "===", "!=", "=="):
            parts = _split(e, (op,))
            if len(parts) == 2:
                a, b = self.const(parts[0], env, depth + 1), self.const(parts[1], env, depth + 1)
                if a is _UNKNOWN or b is _UNKNOWN:
                    return _UNKNOWN
                return (a == b) is (not op.startswith("!"))
            if len(parts) > 2:
                return _UNKNOWN
        if e.startswith("!"):
            v = self.const(e[1:], env, depth + 1)
            return _UNKNOWN if v is _UNKNOWN else not v
        m = re.fullmatch(r"(.+)\.(toLowerCase|toUpperCase|trim)\(\s*\)", e, re.S)
        if m:
            v = self.const(m.group(1), env, depth + 1)
            return {"toLowerCase": str.lower, "toUpperCase": str.upper, "trim": str.strip}[m.group(2)](v) \
                if isinstance(v, str) else _UNKNOWN
        setting = self._setting(e)
        if setting is not None:
            return setting["default"]
        if re.fullmatch(_IDENT, e):
            bound = env.param(e)
            if bound is not None:
                return self.const(bound[0], bound[1], depth + 1)
            if env.unbound(e):
                return _UNKNOWN
            found = self._nearest(self.assigned.get(e, []), env)
            if len(found) == 1:
                return self.const(found[0], env, depth + 1)
        return _UNKNOWN

    def _branches(self, expr: str, env: _Env, read: Any, depth: int) -> Optional[List[str]]:
        """A ``a ? b : c`` read: the side a settled condition takes, else both; a condition over a setting that could
        not be settled, with a side that draws nothing, may be a copy the member has switched off."""
        t = _ternary(expr)
        if t is None:
            return None
        cond = self.const(t[0], env, depth + 1)
        if cond is not _UNKNOWN:
            return read(t[1] if cond else t[2], env, depth + 1)
        sides = [read(t[1], env, depth + 1), read(t[2], env, depth + 1)]
        out = sides[0] + sides[1]
        if any(all(x == _CLEAR for x in s) for s in sides) and self._setting_test(t[0], env):
            out.append(_MAYBE_HIDDEN)
        return out

    # -- the colours a colour expression can be ----------------------------------------------------------------------
    def colours(self, expr: str, env: _Env, depth: int = 0) -> List[str]:
        if depth > 14 or self._tick():
            return [_UNSURE]
        e = _bare(expr)
        if e in ("null", "undefined"):
            return [_PLAIN]                              # no colour given: the output's own
        s = _string(e)
        if s is not None:
            rgba = _rgba(s)
            if s.strip().lower() == "transparent" or (rgba is not None and rgba[3] <= 0):
                return [_CLEAR]
            from api.services import reply_voice              # noqa: PLC0415
            return [s.strip()] if rgba is not None or s.strip().lower() in reply_voice._COLOUR_WORDS else [_UNSURE]
        got = self._branches(e, env, self.colours, depth)
        if got is not None:
            return got
        parts = _split(e, ("||", "??"))
        if len(parts) > 1:
            return [x for p in parts for x in self.colours(p, env, depth + 1)]
        setting = self._setting(e)
        if setting is not None:
            return self.colours(repr(setting["default"]), env, depth + 1) \
                if setting["type"] == "color" and isinstance(setting["default"], str) else [_UNSURE]
        called = self._call(e, env)
        if called is not None:
            return [x for fn, inner in called for r in self._returns(fn) for x in self.colours(r, inner, depth + 1)] \
                or [_UNSURE]
        if re.fullmatch(_IDENT, e):
            bound = env.param(e)
            if bound is not None:
                return self.colours(bound[0], bound[1], depth + 1)
            found = [] if env.unbound(e) else self._nearest(self.assigned.get(e, []), env)
            return [x for f in found for x in self.colours(f, env, depth + 1)] or [_UNSURE]
        m = re.fullmatch(r"(" + _IDENT + r")\.(" + _IDENT + r")", e)
        if m:
            held = self.member(m.group(1), m.group(2), env, depth + 1)
            if held is not None:
                return [x for h, inner in held for x in self.colours(h, inner, depth + 1)] or [_UNSURE]
        return [_UNSURE]

    # -- what an output's value is drawn in ---------------------------------------------------------------------------
    def member(self, expr: str, key: str, env: _Env, depth: int = 0) -> Optional[List[Tuple[str, _Env]]]:
        """Each expression the entry ``key`` of an object can hold (the object written out, held in a variable, set
        entry by entry, or handed back by one of the program's functions); None when the object cannot be followed."""
        if depth > 14 or self._tick():
            return None
        e = _bare(expr)
        if e in ("null", "undefined", "false", ""):
            return []
        entries = _entries(e) if e.startswith("{") else None
        if entries is not None:
            out: Optional[List[Tuple[str, _Env]]] = []
            for k, v in entries:
                if k == "...":
                    more = self.member(v, key, env, depth + 1)
                    if more is None:
                        return None
                    out.extend(more)
                elif k == key:
                    out.append((v, env))
            return out
        t = _ternary(e)
        if t is not None:
            cond = self.const(t[0], env, depth + 1)
            sides = [t[1], t[2]] if cond is _UNKNOWN else [t[1] if cond else t[2]]
            got = [self.member(s, key, env, depth + 1) for s in sides]
            return None if any(g is None for g in got) else [x for g in got for x in g]     # type: ignore[union-attr]
        called = self._call(e, env)
        if called is not None:
            got = [self.member(r, key, inner, depth + 1) for fn, inner in called for r in self._returns(fn)]
            return None if any(g is None for g in got) else [x for g in got for x in g]     # type: ignore[union-attr]
        if re.fullmatch(_IDENT, e):
            bound = env.param(e)
            if bound is not None:
                return self.member(bound[0], key, bound[1], depth + 1)
            if env.unbound(e):
                return None
            found = self._nearest(self.assigned.get(e, []), env)
            if not found:
                return None
            got = [self.member(f, key, env, depth + 1) for f in found]
            if any(g is None for g in got):
                return None
            return [x for g in got for x in g] + [(p, env) for p in self._nearest(self.props.get((e, key), []), env)]
        return None

    def drawn(self, expr: str, env: _Env, depth: int = 0) -> List[str]:
        """What a returned value is drawn in: its colours, ``_PLAIN`` for a value with no colour of its own, nothing
        for a value that draws nothing (null, false)."""
        if depth > 14 or self._tick():
            return [_UNSURE]
        e = _bare(expr)
        if e in ("null", "undefined", "false", "NaN", ""):
            return []
        got = self._branches(e, env, self.drawn, depth)
        if got is not None:
            return got
        parts = _split(e, ("||", "??"))
        if len(parts) > 1:
            return [x for p in parts for x in self.drawn(p, env, depth + 1)]
        parts = _split(e, ("&&",))
        if len(parts) > 1:
            if any(self.const(p, env, depth + 1) is False for p in parts[:-1]):
                return []
            got = self.drawn(parts[-1], env, depth + 1)
            unsettled = [p for p in parts[:-1] if self.const(p, env, depth + 1) is _UNKNOWN]
            return got + ([_MAYBE_HIDDEN] if any(self._setting_test(p, env) for p in unsettled) else [])
        if e.startswith("{"):
            entries = _entries(e)
            if entries is None:
                return [_UNSURE]
            colour = [v for k, v in entries if k == "color"]
            if colour:
                return self.colours(colour[-1], env, depth + 1)
            return [_UNSURE] if any(k == "..." for k, _ in entries) else [_PLAIN]
        called = self._call(e, env)
        if called is not None:
            return [x for fn, inner in called for r in self._returns(fn) for x in self.drawn(r, inner, depth + 1)]
        if re.fullmatch(_IDENT, e):
            if e in ("true", "Infinity"):
                return [_PLAIN]
            bound = env.param(e)
            if bound is not None:
                return self.drawn(bound[0], bound[1], depth + 1)
            if env.unbound(e):
                return [_UNSURE]
            found = self._nearest(self.assigned.get(e, []), env)
            return [x for f in found for x in self.drawn(f, env, depth + 1)] if found else [_UNSURE]
        m = re.fullmatch(r"(" + _IDENT + r")\.(" + _IDENT + r")", e)
        if m and m.group(1) not in self.aliases and (m.group(1) in self.assigned or env.param(m.group(1))):
            held = self.member(m.group(1), m.group(2), env, depth + 1)
            if held is None:
                return [_UNSURE]
            return [x for h, inner in held for x in self.drawn(h, inner, depth + 1)]
        return [_PLAIN]                                  # a number, a comparison, a read of the bar: no colour of its own

    def output(self, key: str) -> List[str]:
        """Everything the output ``key`` is drawn in over a run at the default settings (see `drawn`)."""
        if key in ("value", "color"):
            return [_UNSURE]
        if self.compute is None:
            return [_PLAIN]
        self.steps = 0                                   # each output has its own allowance
        env = _Env(self.compute)
        out: List[str] = []
        given = False
        for ret in self._returns(self.compute):
            held = self.member(ret, key, env)
            if held is None:
                return [_UNSURE]
            for expr, inner in held:
                given = True
                out.extend(self.drawn(expr, inner))
        if not given:
            return [_PLAIN]                              # never handed back by name: its declaration is all there is
        if not out and re.search(r"[\w$\])]\s*\[\s*[A-Za-z_$][^\]]*\]\s*=(?!=)|[{,]\s*\[", self.text):
            return [_UNSURE]                             # entries written by a computed name: not followed
        return out


def js_items(source: Any, said: Iterable[Any] = ()) -> List[str]:
    """The key's items for a JavaScript program: each output that is on the chart at the default settings, as
    "<colour> <kind> = <label>" in the colours the program draws it in, or "<kind> = <label>" when they cannot be read
    for certain. ``said``: the writer's earlier replies (`colour_word`). Never raises ([])."""
    try:
        if not isinstance(source, str) or not source.strip():
            return []
        program = _Program(source)
        said = list(said or ())
        items: List[str] = []
        for o in program.outputs:
            kind = _KINDS.get(o["type"])
            if not kind or not o["label"] or o["hidden"]:
                continue
            if o["show_when"] and program.inputs.get(o["show_when"], {}).get("default") is not True:
                continue                                 # drawn only while a setting is on, and it is off (or unread)
            leaves = program.output(o["key"])
            declared = o["colour"]
            if not declared and o["colour_from"]:
                # (2026-12-30: "line = Peer 1; line = Peer 2") a colour kept in a named list (`color: COLS.p1`), read as
                # one in `compute` is; one that cannot be settled leaves the line without a colour, as before
                named_one = program.colours(o["colour_from"], _Env())
                declared = named_one[0] if len(named_one) == 1 and _rgba(named_one[0]) is not None else ""
            if _PLAIN in leaves:
                rgba = _rgba(declared)
                if not declared:
                    if all(x == _PLAIN for x in leaves):
                        continue                         # no colour declared and none given: the chart's own palette
                    leaves = leaves + [_UNSURE]
                elif declared.lower() == "transparent" or (rgba is not None and rgba[3] <= 0):
                    leaves = leaves + [_CLEAR]
                else:
                    leaves = leaves + [declared]
            colours = [x for x in leaves if x not in (_CLEAR, _PLAIN, _UNSURE, _MAYBE_HIDDEN)]
            unsure = _UNSURE in leaves
            if _MAYBE_HIDDEN in leaves or not (colours or unsure):
                continue                                 # hidden, never drawn, or a copy a setting may have switched off
            words: List[str] = []
            for c in colours:
                w = colour_word(c, said, o["label"])
                if not w:
                    unsure = True
                elif w not in words:
                    words.append(w)
            if unsure or not 1 <= len(words) <= MOST_COLOURS:
                items.append(f"{kind} = {o['label']}")
            else:
                named = words[0] if len(words) == 1 else ", ".join(words[:-1]) + " or " + words[-1]
                items.append(f"{named} {kind} = {o['label']}")
            if len(items) >= MOST_ITEMS:
                break
        return items
    except Exception:                                   # noqa: BLE001 -- no key rather than a wrong one
        return []
