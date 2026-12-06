"""⭐⭐ (2026-12-06, owner rulings via coordinator; capability matrix IM069 + Deepvue round 2 item 2) THE REPLY SAYS ONLY
WHAT THE CODE DOES, and the door says when a script is likely to meet the chart's step limit.

Deepvue's reply claimed down arrows and a conditional fill colour its code never set; UCT's IM069 reply said "both
starting at 100" over a rolling product. Four claims a reply makes that the program's text can settle, deterministically:

  * an ARROW (up or down) the reply says is drawn: the source must draw one that way;
  * a COLOUR the reply names for what is drawn: the source must name that colour (a source that writes any colour
    as hex or rgb cannot be read for it, and is not judged);
  * a START VALUE ("starts at 100"): that number must be written in the source;
  * a STAT the reply names (profit factor, win rate, max drawdown, Sharpe, expectancy, net return): the source must
    carry its words.

Both script lanes ask :func:`unbacked_claims`. The JavaScript lane sends a contradicted sentence back once, then cuts it
(`script_js_conversation.reply_fidelity_problems`). The Pine lane adds :func:`correction_line` to its reply.

:func:`step_cap_line` is the ruling's one plain sentence when a script's loops are LIKELY to meet the runtime's
per-bar step limit (`engine/runtime/limits.js` INSTRUCTIONS_PER_BAR): estimated from the nested loop bounds the source
writes (a number, or a setting's default), never run. The chart still names a limit that is hit.
"""
from __future__ import annotations

import re
from typing import Any, Dict, List, Optional

#: The runtime's per-bar step limit (`app/src/components/chart/engine/runtime/limits.js`, INSTRUCTIONS_PER_BAR).
STEP_LIMIT = 200_000
#: Steps one loop iteration costs, measured: IM066's 252 x 24 profile loop came to 200,037 steps (about 33 each).
STEPS_PER_ITERATION = 33
#: Said once the estimate reaches this share of the limit.
LIKELY_SHARE = 0.5

_NEG = re.compile(r"\b(?:no|not|never|without|instead of|rather than|if you|would|could|can add|you can|I can)\b", re.I)

_ARROW = {
    "down": re.compile(r"\b(?:down(?:ward)?[\s-]+(?:arrows?|triangles?|markers?)|(?:arrows?|triangles?)\s+(?:pointing\s+)?down)\b", re.I),
    "up": re.compile(r"\b(?:up(?:ward)?[\s-]+(?:arrows?|triangles?|markers?)|(?:arrows?|triangles?)\s+(?:pointing\s+)?up)\b", re.I),
}
_ARROW_CODE = {
    "down": re.compile(r"(?:arrow|triangle|label|shape|style)[\w.'\"]*down|down[\w'\"]*(?:arrow|triangle)|plotarrow|▼|↓", re.I),
    "up": re.compile(r"(?:arrow|triangle|label|shape|style)[\w.'\"]*up\b|up[\w'\"]*(?:arrow|triangle)|plotarrow|▲|↑", re.I),
}
_COLOURS = ("red", "green", "blue", "orange", "yellow", "purple", "teal", "aqua", "lime", "maroon", "fuchsia",
            "navy", "olive", "silver", "gray", "grey", "white", "black")
_COLOUR_CLAIM = re.compile(
    r"\b(?:in|turns?|turning|coloured|colored|shaded|painted|fills?|filled|bars?)\s+(?:\w+\s+){0,2}?(" + "|".join(_COLOURS) + r")\b"
    r"|\b(" + "|".join(_COLOURS) + r")\s+(?:fill|shade|shading|background|line|bars?|arrows?|markers?|zones?|boxes?)\b", re.I)
_UNREADABLE_COLOUR = re.compile(r"#[0-9a-f]{3,8}\b|\brgba?\s*\(|color\.rgb\s*\(|\bhsl\s*\(", re.I)
_START = re.compile(r"\bstart(?:s|ing|ed)?\s+(?:at|from)\s+\$?(\d+(?:\.\d+)?)\b", re.I)
_STATS = {
    "profit factor": (re.compile(r"\bprofit\s+factor\b", re.I), re.compile(r"profit\s*_?factor|profitfactor|\bpf\b|grosswin|gross_?win|gross\s*win", re.I)),
    "win rate": (re.compile(r"\bwin(?:ning)?\s+(?:rate|ratio|percentage)\b", re.I), re.compile(r"win\s*_?(?:rate|ratio|pct|percent)|winrate|\bwins\b", re.I)),
    "max drawdown": (re.compile(r"\bmax(?:imum)?\s+draw\s*-?downs?\b", re.I), re.compile(r"draw\s*_?down|maxdd|max_?dd", re.I)),
    "Sharpe ratio": (re.compile(r"\bsharpe\b", re.I), re.compile(r"sharpe", re.I)),
    "expectancy": (re.compile(r"\bexpectancy\b", re.I), re.compile(r"expectancy", re.I)),
}


def _sentences(text: str) -> List[str]:
    return [s for s in re.split(r"(?<=[.!?])\s+|\n+", text) if s.strip()]


def _said(sentence: str, at: int) -> bool:
    """A claim, not an offer, a condition or a denial: nothing of `_NEG` in the clause before it."""
    clause = re.split(r"[;,:]\s", sentence[:at])[-1]
    return not _NEG.search(clause)


def unbacked_claims(reply: Any, source: Any) -> List[Dict[str, str]]:
    """Each claim in ``reply`` the program text does not back, as ``{"sentence", "why"}``; [] when none (or nothing
    to read)."""
    if not isinstance(reply, str) or not isinstance(source, str) or not reply.strip() or not source.strip():
        return []
    code = re.sub(r"//[^\n]*", "", source)              # a comment draws nothing
    out: List[Dict[str, str]] = []
    colours_readable = not _UNREADABLE_COLOUR.search(code)
    for sentence in _sentences(reply):
        whys: List[str] = []
        for way, rx in _ARROW.items():
            m = rx.search(sentence)
            if m and _said(sentence, m.start()) and not _ARROW_CODE[way].search(code):
                whys.append(f"draws no {way} arrow or triangle")
        if colours_readable:
            for m in _COLOUR_CLAIM.finditer(sentence):
                word = (m.group(1) or m.group(2) or "").lower()
                names = {word, "gray", "grey"} if word in ("gray", "grey") else {word}
                if _said(sentence, m.start()) and not any(re.search(r"\b" + n + r"\b", code, re.I) for n in names):
                    whys.append(f"sets no {word} colour")
        for m in _START.finditer(sentence):
            n = m.group(1)
            if _said(sentence, m.start()) and not re.search(r"(?<![\d.])" + re.escape(n) + r"(?:\.0+)?(?![\d])", code):
                whys.append(f"starts nothing at {n}")
        for stat, (said_rx, code_rx) in _STATS.items():
            m = said_rx.search(sentence)
            if m and _said(sentence, m.start()) and not code_rx.search(code):
                whys.append(f"computes no {stat}")
        if whys:
            out.append({"sentence": sentence.strip(), "why": "; ".join(dict.fromkeys(whys))})
    return out


def repair_note(claims: List[Dict[str, str]]) -> str:
    """What the model is told when its reply claims what its program does not do."""
    items = " ".join(f"({i + 1}) \"{c['sentence']}\": the program {c['why']}." for i, c in enumerate(claims))
    return ("[reply:claims] The reply says the program does what its code does not: " + items + " Make the code do "
            "it, or say only what the code does. Return the WHOLE program with the corrected reply.")


def correction_line(claims: List[Dict[str, str]]) -> str:
    """UCT's own sentence after a reply whose claims the code does not back (the Pine lane ships it)."""
    if not claims:
        return ""
    whys = "; it ".join(dict.fromkeys(c["why"] for c in claims))
    return f"A correction to the description above: the script {whys}."


# ── the step limit ────────────────────────────────────────────────────────────────────────────────────────────────

_PINE_FOR = re.compile(r"^(\s*)for\s+\w+\s*=\s*(.+?)\s+to\s+(.+?)(?:\s+by\s+.+)?\s*$")
_JS_FOR = re.compile(r"for\s*\(\s*(?:let|var|const)?\s*\w+\s*=\s*([^;]+);\s*\w+\s*<=?\s*([^;]+);")
_PINE_INPUT = re.compile(r"^\s*(\w+)\s*=\s*input(?:\.int|\.float)?\s*\(\s*(?:defval\s*=\s*)?(\d+(?:\.\d+)?)")
_PINE_MIN = re.compile(r"^\s*(?:(?:var|int|float)\s+)*(\w+)\s*:?=\s*math\.min\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)\s*$")
_PINE_CONST = re.compile(r"^\s*(?:(?:var|const|int|float)\s+)*(\w+)\s*=\s*(\d+(?:\.\d+)?)\s*$")


def _bound(expr: str, known: Dict[str, float]) -> Optional[float]:
    """A loop bound: a number, a setting's default, or one of those plus or minus a number; None when unknown."""
    e = re.sub(r"\s+", "", expr)
    m = re.fullmatch(r"(\w+(?:\.\w+)?)([+-]\d+(?:\.\d+)?)?", e)
    if not m:
        return None
    base = m.group(1)
    v = float(base) if re.fullmatch(r"\d+(?:\.\d+)?", base) else known.get(base)
    if v is None:
        return None
    return v + (float(m.group(2)) if m.group(2) else 0.0)


def loop_steps(source: Any) -> int:
    """The largest estimated steps per bar of a nest of loops whose bounds the source writes (Pine)."""
    if not isinstance(source, str):
        return 0
    known: Dict[str, float] = {}
    stack: List[tuple] = []                       # (indent, iterations)
    worst = 0.0
    for line in source.splitlines():
        if not line.strip() or line.strip().startswith("//"):
            continue
        m = _PINE_INPUT.match(line) or _PINE_CONST.match(line)
        if m:
            known[m.group(1)] = float(m.group(2))
        else:
            m = _PINE_MIN.match(line)                 # n = math.min(lookback, bar_index + 1): at most the setting
            if m:
                vals = [b for b in (_bound(a, known) for a in m.group(2).split(",")) if b is not None]
                if vals:
                    known[m.group(1)] = min(vals)
        indent = len(line) - len(line.lstrip())
        while stack and indent <= stack[-1][0]:
            stack.pop()
        f = _PINE_FOR.match(line)
        if f:
            lo, hi = _bound(f.group(2), known), _bound(f.group(3), known)
            n = (hi - lo + 1) if lo is not None and hi is not None and hi >= lo else 1.0
            stack.append((indent, max(1.0, n)))
            total = 1.0
            for _, k in stack:
                total *= k
            worst = max(worst, total)
    return int(worst * STEPS_PER_ITERATION)


def step_cap_line(source: Any) -> str:
    """The one plain sentence when the loops are likely to meet the step limit, else ""."""
    steps = loop_steps(source)
    if steps < STEP_LIMIT * LIKELY_SHARE:
        return ""
    return (f"Its loops come to roughly {steps:,} steps on every bar at the default settings, close to or over the "
            f"chart's limit of {STEP_LIMIT:,}: on a long lookback the chart may stop it and say so. Fewer bars or "
            "rows keeps it under.")


# ── the title follows the settings (Deepvue h2h round 1 item 3, round 2 item 3) ────────────────────────────────────

_INPUT_DEFAULT = re.compile(r"^\s*(\w+)\s*=\s*input(?:\.int|\.float)?\s*\(\s*(?:defval\s*=\s*)?(-?\d+(?:\.\d+)?)\b", re.M)
_TITLE = re.compile(r"\b(indicator|strategy)\s*\(\s*(?:title\s*=\s*)?\"([^\"]*)\"")


def _defaults(src: Any) -> Dict[str, str]:
    return {m.group(1): m.group(2) for m in _INPUT_DEFAULT.finditer(src)} if isinstance(src, str) else {}


def synced_title(prior_source: Any, prior_name: Any, source: str, name: str) -> "tuple[str, str]":
    """``(source, name)`` with each number in the script's title and its name that was a setting's default in the
    working script moved to that setting's new default ("60-Day High" becomes "120-Day High" when the 60 became 120).
    A number the title shares with another unchanged setting is left alone (it cannot be told which one it names)."""
    old, new = _defaults(prior_source), _defaults(source)
    changed = {o: new[k] for k, o in old.items() if k in new and new[k] != o}
    unchanged_values = {v for k, v in new.items() if old.get(k) == v}
    moves = {o: n for o, n in changed.items() if o not in unchanged_values
             and list(changed).count(o) == 1}

    def move(text: str) -> str:
        for o, n in moves.items():
            text = re.sub(r"(?<![\d.])" + re.escape(o) + r"(?![\d])", n, text)
        return text

    if not moves:
        return source, name
    m = _TITLE.search(source)
    if m:
        source = source[:m.start(2)] + move(m.group(2)) + source[m.end(2):]
    return source, move(name or "")


# ── a confirmed pivot says where it is drawn, and when (Deepvue h2h round 2 item 5) ────────────────────────────────

_PIVOT = re.compile(r"\bta\.pivot(high|low)\s*\(\s*(?:[^,()]+,\s*)?(\w+)\s*,\s*(\w+)\s*\)")


def pivot_line(source: Any) -> str:
    """One plain sentence for a script that finds pivots with ``ta.pivothigh`` / ``ta.pivotlow``: a pivot is known only
    ``right`` bars after it, and whether the script draws it back on the pivot bar (an offset of -right, or a drawing at
    ``bar_index - right``) or on the bar it is confirmed."""
    if not isinstance(source, str):
        return ""
    m = _PIVOT.search(source)
    if not m:
        return ""
    known = {k: v for k, v in _defaults(source).items()}
    right = m.group(3)
    n = right if re.fullmatch(r"\d+", right) else known.get(right)
    bars = f"{n} bars" if n else f"the right-side bar count ({right})"
    back = re.search(r"offset\s*=\s*-\s*(?:" + re.escape(right) + r"|\d+)\b|bar_index\s*-\s*" + re.escape(right) + r"\b",
                     source)
    where = ("drawn back on the pivot bar itself once confirmed" if back else
             "drawn on the bar that confirms it, not on the pivot bar")
    return (f"A pivot is confirmed only {bars} after it forms, so it is {where}; until then the newest bars can still "
            "gain one, and once confirmed it does not change.")
