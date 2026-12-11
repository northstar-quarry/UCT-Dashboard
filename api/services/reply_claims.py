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

import json
import re
from typing import Any, Dict, List, Mapping, Optional, Tuple

#: The runtime's per-bar step limit (`app/src/components/chart/engine/runtime/limits.js`, INSTRUCTIONS_PER_BAR).
STEP_LIMIT = 25_000_000
#: (owner ruling 2026-12-10: raised from 200,000 with limits.js; tests/test_reply_claims.py reads limits.js and fails
#: if the two ever disagree, so this sentence never names a limit the chart does not enforce.)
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


#: a plain colour word names its family: the reply says "green" over `color.lime` (vcp-contraction-boxes, gallery 1531d7)
_COLOUR_FAMILY = {"gray": {"grey", "gray", "silver"}, "grey": {"grey", "gray", "silver"}, "green": {"lime"},
                  "red": {"maroon"}, "blue": {"navy"}, "purple": {"fuchsia", "violet"}}


def _sentences(text: str) -> List[str]:
    return [s for s in re.split(r"(?<=[.!?])(?<!\d\.)\s+|(?<=\d\.)\s+(?!\d)|\n+", text) if s.strip()]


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
        if sentence.rstrip().endswith("?"):                 # (2026-12-10, drawing_set-019) an offer, never a claim
            continue
        for way, rx in _ARROW.items():
            m = rx.search(sentence)
            if m and _said(sentence, m.start()) and not _ARROW_CODE[way].search(code):
                whys.append(f"draws no {way} arrow or triangle")
        if colours_readable:
            for m in _COLOUR_CLAIM.finditer(sentence):
                word = (m.group(1) or m.group(2) or "").lower()
                names = {word} | _COLOUR_FAMILY.get(word, set())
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
        whys += _rule_whys(sentence, code)
        if whys:
            out.append({"sentence": sentence.strip(), "why": "; ".join(dict.fromkeys(whys))})
    return out


# ── ⭐⭐ (2026-12-10, house gallery round 3) THE RULE THE REPLY STATES IS THE RULE BUILT ───────────────────────────────
# up-down-volume-ratio said "green at or above 1.0" over `> 1` (exactly 1.0 is red); trend-template-check said "all nine
# of your conditions" over a condition of eight. Two claims the program text settles: a BOUNDARY (which side of a number,
# and whether the number itself counts) and a COUNT ("all N conditions" against the operands of the `and` / `&&` chain).

_NUM = r"(-?\d+(?:\.\d+)?)"
#: the reply's words for each side of a number: GE / GT (upper side), LE / LT (lower side). The inclusive phrases are
#: read first; a strict word inside one ("above" in "at or above") is not read again.
_SAID_BOUNDARY = (
    ("GE", re.compile(r"\b(?:at\s+or\s+above|at\s+or\s+over|at\s+least|no\s+less\s+than|greater\s+than\s+or\s+equal\s+to)\s+"
                      + _NUM + r"|\b" + _NUM + r"\s+or\s+(?:above|more|higher|greater|over)\b|(?:≥|>=)\s*" + _NUM, re.I)),
    ("LE", re.compile(r"\b(?:at\s+or\s+below|at\s+or\s+under|at\s+most|no\s+more\s+than|less\s+than\s+or\s+equal\s+to)\s+"
                      + _NUM + r"|\b" + _NUM + r"\s+or\s+(?:below|less|lower|under|fewer)\b|(?:≤|<=)\s*" + _NUM, re.I)),
    ("GT", re.compile(r"\b(?:above|over|greater\s+than|more\s+than|higher\s+than|exceeds?|exceeding)\s+" + _NUM
                      + r"|(?<![<>=])>\s*" + _NUM, re.I)),
    ("LT", re.compile(r"\b(?:below|under|less\s+than|lower\s+than|fewer\s+than)\s+" + _NUM + r"|(?<![<>=])<\s*" + _NUM, re.I)),
)
_SIDE = {"GE": "up", "GT": "up", "LE": "down", "LT": "down"}
_CLASS = {">=": "GE", ">": "GT", "<=": "LE", "<": "LT"}
_FLIP = {">=": "<=", "<=": ">=", ">": "<", "<": ">"}
_WORDS = {"GE": "at or above {n}", "GT": "above {n}", "LE": "at or below {n}", "LT": "below {n}"}
#: `x > 1`: a comparison against a bare number -- not `x > 1.3 * low` (a product) nor `sma(close, 50) > x` (an argument)
_CODE_CMP = re.compile(r"(?<![<>=!])(>=|<=|>|<)(?!=)\s*" + _NUM + r"(?![\w.\[(])(?!\s*[*/+\-%^])")
_CODE_CMP_LEFT = re.compile(r"(?<![\w.])" + _NUM + r"\s*(>=|<=|>|<)(?![=<>])")


def _code_boundaries(code: str) -> Dict[float, set]:
    """``{number: {GE/GT/LE/LT, ...}}``: every comparison of something against a written number in the program."""
    out: Dict[float, set] = {}
    for m in _CODE_CMP.finditer(code):
        out.setdefault(float(m.group(2)), set()).add(_CLASS[m.group(1)])
    for m in _CODE_CMP_LEFT.finditer(code):                 # `1 < x` reads as `x > 1`
        before = code[:m.start()].rstrip()[-1:]
        if before and before in ",(*/+-%[":                 # an argument or an operand, not the compared number
            continue
        out.setdefault(float(m.group(1)), set()).add(_CLASS[_FLIP[m.group(2)]])
    return out


def _boundary_whys(sentence: str, built: Dict[float, set]) -> List[str]:
    """BOUNDARY: the reply puts a number on one side ("at or above 1.0") that the program tests the other way at the
    same number (`> 1`). A number the program never compares against says nothing either way."""
    whys: List[str] = []
    taken: List[Tuple[int, int]] = []
    for cls, rx in _SAID_BOUNDARY:
        for m in rx.finditer(sentence):
            if any(a <= m.start() < b for a, b in taken):
                continue
            taken.append((m.start(), m.end()))
            if not _said(sentence, m.start()):
                continue
            num = next(g for g in m.groups() if g is not None)
            if re.match(r"\.\s+\d", sentence[m.end():]):
                continue                                    # "0. 5": a number broken by a stray space is unread
            tested = {c for c in built.get(float(num), ()) if _SIDE[c] == _SIDE[cls]}
            if tested and cls not in tested:
                how = " and ".join(_WORDS[c].format(n=num) for c in sorted(tested))
                whys.append(f"tests {how} ({'not' if cls in ('GE', 'LE') else 'and'} {num} itself), "
                            f"not {_WORDS[cls].format(n=num)}")
    return whys


_NUMBER_WORDS = {w: i for i, w in enumerate("zero one two three four five six seven eight nine ten eleven twelve "
                                            "thirteen fourteen fifteen sixteen".split())}
_COUNT_SAID = re.compile(r"\ball\s+(\d+|" + "|".join(_NUMBER_WORDS) + r")\s+(?:of\s+(?:your|the|these|its|those)\s+)?"
                         r"(?:\w+\s+)?(?:conditions|rules|checks|criteria|requirements|tests)\b", re.I)


def _most_conditions(code: str) -> int:
    """The most conditions the program ever requires together: every `and` / `&&` of it composed into one chain (a
    variable built of a chain and used in another counts its whole). 0 when it joins none. Quoted text joins nothing."""
    text = re.sub(r"\"(?:\\.|[^\"\\\n])*\"|'(?:\\.|[^'\\\n])*'|`[^`]*`", '""', code)
    joins = len(re.findall(r"&&|\band\b", text))
    return joins + 1 if joins else 0


def _count_whys(sentence: str, most: int) -> List[str]:
    """COUNT: "all nine conditions" over a program that never requires nine together. Only an OVER-count is
    settled: one condition of the ask may honestly be several clauses of the code."""
    if not most:
        return []
    whys: List[str] = []
    for m in _COUNT_SAID.finditer(sentence):
        word = m.group(1).lower()
        n = int(word) if word.isdigit() else _NUMBER_WORDS[word]
        if _said(sentence, m.start()) and n > most:
            whys.append(f"requires {most} conditions together, not {n}")
    return whys


#: STYLE (2026-12-10, house gallery d30b49-h: a dashed level called "dotted"): a line style the reply names for a line
#: the build draws in no such style anywhere. A guide line with no style of its own (a formula level, a Pine or JS
#: `hline`) is dashed; circles or crosses may be called dotted. "Solid" is every lane's default and is not judged.
_STYLE_SAID = re.compile(r"\b(dotted|dashed)\s+(?:\w+\s+){0,2}?(?:lines?|levels?|guides?|borders?|outlines?|"
                         r"boxes|box|trendlines?|stops?)\b", re.I)
_STYLE_DRAWN = {"dotted": re.compile(r"dot|circle|cross", re.I), "dashed": re.compile(r"dash|hline", re.I)}


#: a style named in an offer, a list of what was left out, a question or the picture's own look is not a claim about
#: the build (recorded replies: "Not included: ... the dotted horizontal guide", "or add a dotted level at 1")
_STYLE_NOT_CLAIMED = re.compile(r"\b(?:not\s+(?:included|drawn|built|added|shown)|left\s+out|say\s+the\s+word|"
                                r"if\s+you(?:'d|\s+would)?\s+(?:like|want|rather|prefer)|would\s+you|tell\s+me\s+if|"
                                r"or\s+add|i\s+can\s+add|rather\s+than|instead\s+of|picture|screenshot|image|handed\s+(?:it\s+)?on)\b", re.I)


def _style_whys(sentence: str, drawn: str) -> List[str]:
    whys: List[str] = []
    if sentence.rstrip().endswith("?"):
        return whys
    for m in _STYLE_SAID.finditer(sentence):
        word = m.group(1).lower()
        if _STYLE_NOT_CLAIMED.search(sentence[:m.end()]):
            continue
        if _said(sentence, m.start()) and not _STYLE_DRAWN[word].search(drawn):
            whys.append(f"draws no {word} line")
    return whys


def _rule_whys(sentence: str, code: str, drawn: Optional[str] = None) -> List[str]:
    return (_boundary_whys(sentence, _code_boundaries(code)) + _count_whys(sentence, _most_conditions(code))
            + _style_whys(sentence, code if drawn is None else drawn))


def tree_text(node: Any) -> str:
    """A formula envelope's trees as program text, one tree per line (`(a > 1)`, `((a && b) && c)`), so the
    boundary and count claims read a formula build the way they read a script."""
    if isinstance(node, list):
        return "\n".join(t for t in (tree_text(x) for x in node) if t)
    if not isinstance(node, dict):
        return ""
    kind, name = node.get("type"), node.get("name")
    args = node.get("args") if isinstance(node.get("args"), list) else None
    if kind == "num":
        return str(node.get("value"))
    if kind == "series":
        return str(name)
    if kind == "op" and args is not None:
        if name == "?:" and len(args) == 3:
            return f"({tree_text(args[0])} ? {tree_text(args[1])} : {tree_text(args[2])})"
        if len(args) == 2:
            return f"({tree_text(args[0])} {name} {tree_text(args[1])})"
        return f"{name}({', '.join(tree_text(a) for a in args)})"
    if kind in ("call", "offset") and args is not None:
        return f"{name or kind}({', '.join(tree_text(a) for a in args)})"
    return "\n".join(t for t in (tree_text(v) for v in node.values() if isinstance(v, (dict, list))) if t)


def formula_claims(reply: Any, envelope: Any, view: Any = None) -> List[Dict[str, str]]:
    """The BOUNDARY, COUNT and STYLE claims of a formula reply that its envelope's trees do not back ([] for none). The
    arrow, colour and start claims stay with the script lanes: a formula's colours and markers are not text."""
    if not isinstance(reply, str) or not isinstance(envelope, dict) or not reply.strip():
        return []
    ops = envelope.get("ops") or []
    code = tree_text(ops)
    if not code.strip():
        return []
    # the styles a formula build draws: its own set_style values, and a level is the app's dashed guide
    drawn = json.dumps(ops) + (" hline" if any(isinstance(o, dict) and o.get("op") == "set_levels" for o in ops) else "")
    # (2026-12-10, drawing_set-020) an EDIT's patch holds only what changed: the styles already built are in the view
    if isinstance(view, Mapping) and view.get("definition"):
        drawn += " " + json.dumps(view.get("definition"), default=str)
    out: List[Dict[str, str]] = []
    for sentence in _sentences(reply):
        if sentence.rstrip().endswith("?"):                 # an offer, never a claim
            continue
        whys = _rule_whys(sentence, code, drawn)
        if whys:
            out.append({"sentence": sentence.strip(), "why": "; ".join(dict.fromkeys(whys))})
    return out


#: (2026-12-10, drawing_set-018) words that carry something over from an earlier build: "stay as they were", "everything
#: else is unchanged", "as before". On a turn with NO earlier build the member never saw that thing.
_CARRYOVER = re.compile(r"\b(?:stays?|remains?|is|are|left)\s+(?:just\s+)?as\s+(?:it|they)\s+(?:was|were)\b|"
                        r"\b(?:everything|all)\s+else\s+(?:is|stays|remains)\b|"
                        r"\bthe\s+rest\s+(?:is|stays|remains)\s+(?:unchanged|the\s+same|as)\b|"
                        r"\bsame\s+(?:\w+\s+){0,2}as\s+before\b|\bas\s+before\s*[,.;:]", re.I)


def cut_carryover(text: Any) -> Any:
    """``text`` without the sentences, or the clauses of a sentence, that carry something over from an earlier build:
    for a turn that had none (a follow-up after a refused first turn). Text with none is returned as it came."""
    if not isinstance(text, str) or not _CARRYOVER.search(text):
        return text
    kept: List[str] = []
    for sentence in _sentences(text):
        if not _CARRYOVER.search(sentence):
            kept.append(sentence.strip())
            continue
        parts = re.split(r"(;\s+|:\s+|,\s+(?:and\s+)?)", sentence.strip())
        pieces = [("", parts[0])] + [(parts[k], parts[k + 1]) for k in range(1, len(parts) - 1, 2)]
        rest = [(sep, x) for sep, x in pieces if x.strip() and not _CARRYOVER.search(x)]
        if rest:
            first = rest[0][1].strip()
            joined = first[0].upper() + first[1:] + "".join(sep + x for sep, x in rest[1:])
            kept.append(joined if joined.endswith((".", "!", "?")) else joined + ".")
    return " ".join(kept)


def repair_note(claims: List[Dict[str, str]]) -> str:
    """What the model is told when its reply claims what its program does not do."""
    items = " ".join(f"({i + 1}) \"{c['sentence']}\": the program {c['why']}." for i, c in enumerate(claims))
    return ("[reply:claims] The reply says the program does what its code does not: " + items + " Make the code do "
            "it, or say only what the code does. Return the WHOLE program with the corrected reply.")


def correction_line(claims: List[Dict[str, str]], what: str = "script") -> str:
    """UCT's own sentence after a reply whose claims the code does not back (the Pine and formula lanes ship it)."""
    if not claims:
        return ""
    whys = "; it ".join(dict.fromkeys(c["why"] for c in claims))
    return f"A correction to the description above: the {what} {whys}."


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


#: ⭐⭐ (2026-12-09, communication audit D4) a reply that already says when a pivot is known ("confirmed 10 bars late")
_PIVOT_SAID = re.compile(r"\b\d+\s+bars?\s+(?:late|later|after)\b|\bconfirm(?:ed|s|ation)?\b", re.I)


def pivot_already_said(reply: Any, source: Any, prior_source: Any = None) -> bool:
    """Is `pivot_line` already told? True when the reply says when a pivot is known, or when the working script (an
    edit's ``prior_source``) made the same pivot calls, so the member was told on the turn that made them."""
    if isinstance(reply, str) and _PIVOT_SAID.search(reply):
        return True
    if isinstance(prior_source, str) and isinstance(source, str):
        now = sorted(m.group(0) for m in _PIVOT.finditer(source))
        before = sorted(m.group(0) for m in _PIVOT.finditer(prior_source))
        return bool(now) and now == before and _defaults(source) == _defaults(prior_source)
    return False


# ── the JS lane: its title follows the edit, and its loops are estimated against the run's deadline ─────────────────
# ⭐⭐ (2026-12-06, Deepvue h2h item 6 follow-ups) The Pine lane's `synced_title` / `step_cap_line` above, for the JS
# lane's `indicator({...})` programs. Deepvue IM118: after "add a 50 sma" and "fill green when the 10 is on top" the
# card still read "10 EMA" -- a title that no longer names what is drawn.

_JS_INPUT_DEFAULT = re.compile(r"([A-Za-z_$][\w$]*)\s*:\s*\{[^{}]*?\bdefault\s*:\s*(-?\d+(?:\.\d+)?)\b")
_JS_TITLE = re.compile(r"\bname\s*:\s*(['\"`])((?:(?!\1).){0,200})\1")
_JS_CONST = re.compile(r"\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(\d+(?:\.\d+)?)\s*[;\n]")
_JS_FOR_FULL = re.compile(r"\bfor\s*\(\s*(?:let|var|const)?\s*\w+\s*=\s*([^;]+);\s*\w+\s*(<=?|>=?)\s*([^;]+);")

#: The JS sandbox's run: at most `jsSandbox.js::MAX_BARS` bars inside `LIMITS.deadlineMs` (2 s). How many loop
#: iterations fit in that is an ESTIMATE (QuickJS in the browser, a few million simple iterations a second); the
#: sentence says "roughly" and never promises a stop or a pass.
JS_MAX_BARS = 5000
JS_DEADLINE_S = 2
JS_ITERATIONS_BUDGET = 5_000_000


def _js_inputs_block(source: str) -> str:
    m = re.search(r"\binputs\s*:\s*\{", source)
    if not m:
        return ""
    depth, i = 0, m.end() - 1
    for j in range(i, len(source)):
        depth += {"{": 1, "}": -1}.get(source[j], 0)
        if depth == 0:
            return source[i:j + 1]
    return source[i:]


def js_defaults(source: Any) -> Dict[str, str]:
    """``{input key: its default as written}`` of a JS program's ``inputs: {...}``."""
    if not isinstance(source, str):
        return {}
    return {k: v for k, v in _JS_INPUT_DEFAULT.findall(_js_inputs_block(source))}


def _js_outputs(source: Any) -> List[Dict[str, Any]]:
    from api.services import script_js_conversation as sjc       # noqa: PLC0415 -- the one reader of `outputs`
    return sjc.declared_outputs(source)


#: (2026-12-07 coordinator ruling) words that mark a new line DERIVED from a line already drawn: a band, a signal, a
#: fill, a marker of the same base. A new line reading as one of these keeps the old title; any other new line is a PEER.
_JS_DERIVED_WORDS = frozenset({"upper", "lower", "up", "dn", "down", "band", "bands", "signal", "fill", "basis", "mid",
                               "middle", "hist", "histogram", "marker", "markers", "cross", "dev", "deviation", "top",
                               "bottom", "cloud", "channel", "envelope"})
_JS_DERIVED_TYPES = frozenset({"fill", "marker", "markers", "shape", "shapes", "background", "bgcolor"})


def _js_words(text: str) -> "set[str]":
    spaced = re.sub(r"([a-z])([A-Z])", r"\1 \2", text or "")
    return {w for w in re.split(r"[^a-z0-9]+", spaced.lower()) if w}


def _js_derived(out: Dict[str, Any], kept: List[Dict[str, Any]]) -> bool:
    """A new output reads as derived from the lines still drawn: a fill / marker type, a band or signal word in its key
    or label, or a label naming a kept line ("VWAP upper")."""
    if str(out.get("type") or "").lower() in _JS_DERIVED_TYPES:
        return True
    words = _js_words(str(out.get("key") or "")) | _js_words(str(out.get("label") or ""))
    if words & _JS_DERIVED_WORDS:
        return True
    base = set()
    for k in kept:
        base |= _js_words(str(k.get("key") or "")) | _js_words(str(k.get("label") or ""))
    return bool(words & {w for w in base if not w.isdigit()})


def synced_title_js(prior_source: Any, prior_name: Any, source: str, name: str) -> "tuple[str, str]":
    """``(source, name)`` of an edited JS program whose title follows the edit: (1) each number in the title and the name
    that was a setting's default moves to the new default ("21 EMA" -> "10 EMA"), as ``synced_title`` does for Pine;
    (2) when the edit changed WHICH outputs are drawn and the name still reads as the old one (2026-12-07 ruling): a new
    line DERIVED from one still drawn (band, signal, fill, marker) keeps the title ("Session VWAP" + a band stays
    "Session VWAP"); a new PEER line is appended ("10 EMA" + a 50 SMA -> "10 EMA + 50 SMA"); when an output the title
    named is gone, the title becomes the drawn outputs' labels."""
    old, new = js_defaults(prior_source), js_defaults(source)
    changed = {o: new[k] for k, o in old.items() if k in new and new[k] != o}
    unchanged_values = {v for k, v in new.items() if old.get(k) == v}
    moves = {o: n for o, n in changed.items() if o not in unchanged_values and list(changed).count(o) == 1}

    def move(text: str) -> str:
        for o, n in moves.items():
            text = re.sub(r"(?<![\d.])" + re.escape(o) + r"(?![\d])", n, text)
        return text

    name = move(name or "")
    m = _JS_TITLE.search(source or "")
    title = move(m.group(2)) if m else ""
    before, after = _js_outputs(prior_source), _js_outputs(source)
    pm = _JS_TITLE.search(prior_source) if isinstance(prior_source, str) else None
    # the model already retitled the program (its source's title is not the old one): its title stands
    retitled = bool(m and pm and title.strip() != move(pm.group(2)).strip())
    untouched = (name.strip() == move(str(prior_name or "")).strip() or not name.strip()) and not retitled
    before_keys, after_keys = {o["key"] for o in before}, {o["key"] for o in after}
    joined = ""
    if before and after and before_keys != after_keys and untouched:
        if not before_keys <= after_keys:
            # an output the title named is gone (the turn replaced the subject): the title becomes what is drawn
            joined = " + ".join(o["label"] or o["key"] for o in after)
        else:
            # every line it named is still drawn: a DERIVED new line keeps the title, a PEER line is appended to it
            kept = [o for o in after if o["key"] in before_keys]
            peers = [o["label"] or o["key"] for o in after
                     if o["key"] not in before_keys and not _js_derived(o, kept)]
            if peers:
                joined = " + ".join([name.strip() or title] + peers)
    if joined:
        name = joined if len(joined) <= 60 else joined[:59].rstrip() + "…"
        title = name
    if m and title != m.group(2):
        q = m.group(1)
        source = source[:m.start(2)] + title.replace(q, "") + source[m.end(2):]
    return source, name


def js_loop_iterations(source: Any) -> int:
    """The largest estimated loop iterations per bar of a nest of ``for`` loops whose bounds the program writes (a
    number, an input's default through ``bar.input.x``, or a ``const``), nesting read off the braces."""
    if not isinstance(source, str):
        return 0
    known: Dict[str, float] = {k: float(v) for k, v in js_defaults(source).items()}
    for k, v in _JS_CONST.findall(source):
        known.setdefault(k, float(v))
    text = re.sub(r"\bbar\.input\.", "", re.sub(r"//[^\n]*", "", source))
    worst, depth, stack = 0.0, 0, []              # stack: (brace depth the loop's body opened at, iterations)
    i = 0
    while i < len(text):
        f = _JS_FOR_FULL.match(text, i)
        if f:
            a, op, b = f.group(1), f.group(2), f.group(3)
            lo, hi = _bound(a, known), _bound(b, known)
            if lo is not None and hi is not None:
                n = abs(hi - lo) + (1 if "=" in op else 0)
            else:
                n = 1.0
            stack.append((depth + 1, max(1.0, n)))
            total = 1.0
            for _, k in stack:
                total *= k
            worst = max(worst, total)
            i = f.end()
            continue
        c = text[i]
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            while stack and stack[-1][0] > depth:
                stack.pop()
        i += 1
    return int(worst)


def js_step_line(source: Any) -> str:
    """One plain sentence when the program's loops over the run's bars likely come near the sandbox's deadline, else ""."""
    per_bar = js_loop_iterations(source)
    total = per_bar * JS_MAX_BARS
    if total < JS_ITERATIONS_BUDGET * LIKELY_SHARE:
        return ""
    return (f"Its loops come to roughly {per_bar:,} steps on every bar at the default settings, about {total:,} over "
            f"the {JS_MAX_BARS:,} bars a chart runs, near or over what fits in the {JS_DEADLINE_S}-second run: on a "
            "long history the chart may stop it and say so. A shorter lookback keeps it inside.")


# ── speed5 honesty (2026-12-07): what the reply says, read against what was BUILT ─────────────────────────────────

#: An internal catalogue code a member must never read: a UCT data read's ticker (`EV-FSI-D0`, `EV-FED-QB4`) or a
#: screener read (`SCR:IV_RANK`). The member-facing name lives in the words around it.
INTERNAL_ID = re.compile(r"\bEV-[A-Z0-9]{2,4}-[A-Z0-9]{1,4}\b|\bSCR:[A-Z0-9_]+\b")
_ID_IN_PARENS = re.compile(r"\s*\(\s*(?:" + INTERNAL_ID.pattern + r")(?:\s*[,/;]\s*(?:" + INTERNAL_ID.pattern
                           + r"))*\s*\)")


def scrub_internal_ids(text: Any) -> Any:
    """``text`` with every internal id taken out: an id alone in brackets goes with its brackets, a bare one becomes
    "that series". A non-string is returned as it came. Never raises."""
    if not isinstance(text, str) or not INTERNAL_ID.search(text):
        return text
    try:
        out = _ID_IN_PARENS.sub("", text)
        out = INTERNAL_ID.sub("that series", out)
        return re.sub(r"[ \t]{2,}", " ", re.sub(r"\s+([.,;:!?])", r"\1", out)).strip()
    except Exception:                              # noqa: BLE001
        return text


_HIDDEN_WORDS = re.compile(r"\b(?:transparent|invisible|hidden)\b", re.I)
#: A purpose the model gives a hidden plot: "so the script can be used in alerts", "there for alerts".
_ALERT_PURPOSE = re.compile(
    r",?\s*(?:(?:so|in\s+order)\s+(?:that\s+)?(?:the\s+script|the\s+indicator|it|this|they|you)\s+can\s+"
    r"(?:be\s+used\s+(?:in|for|with)|drive|trigger|power|back|work\s+with|set)\s+(?:an?\s+)?alerts?"
    r"|(?:kept\s+|there\s+|included\s+)?(?:for|to\s+support|to\s+allow|to\s+enable|to\s+power)\s+(?:an?\s+)?alerts?)"
    r"(?:\s+on\s+it)?\b", re.I)
_ALERT_CODE = re.compile(r"\balert(?:condition)?\s*\(", re.I)
#: The true reason a Pine script here keeps a plot it does not show (`pine_authoring` "no-plot": a script with no
#: plot is refused).
HIDDEN_PLOT_REASON = " because a script here must plot at least one value"


def hidden_plot_reasons_cut(reply: Any, source: Any) -> str:
    """The reply with each reason it gives a hidden plot ("so the script can be used in alerts") replaced by the true
    one, when the program sets no alert (`alertcondition(` / `alert(`). A program that does set one keeps the words.
    Never raises (the reply as it came)."""
    if not isinstance(reply, str) or not reply.strip():
        return reply if isinstance(reply, str) else ""
    try:
        code = re.sub(r"//[^\n]*", "", str(source or ""))
        if _ALERT_CODE.search(code):
            return reply
        pine = bool(re.search(r"\bindicator\s*\(", code)) and bool(re.search(r"\bplot\s*\(", code))
        out = []
        for s in re.split(r"(?<=[.!?])(\s+)", reply):
            if _HIDDEN_WORDS.search(s) and _ALERT_PURPOSE.search(s):
                s = _ALERT_PURPOSE.sub(HIDDEN_PLOT_REASON if pine else "", s, count=1)
            out.append(s)
        return "".join(out)
    except Exception:                              # noqa: BLE001
        return reply


#: The insider read (`formulaDataReads.json` EV-FIN-D0: Form 4 purchases LESS sales, in dollars).
INSIDER_READ = "EV-FIN-D0"
_NARROW_SAID = re.compile(r"outweigh|exceed|more\s+than\s+(?:\w+\s+){0,3}(?:sold|sales|selling)|"
                          r"net\s+of\s+(?:sales|selling)", re.I)
NET_BUYING_LINE = ("Only sessions where insider purchases outweighed insider sales in dollars are marked: a session "
                   "with some buying but more selling gets no mark.")
NET_SELLING_LINE = ("Only sessions where insider sales outweighed insider purchases in dollars are marked: a session "
                    "with some selling but more buying gets no mark.")


def _insider_comparisons(ops: Any) -> List[Tuple[str, float]]:
    """``[(op, threshold)]`` for each comparison of the insider read with a number in the patch's trees, as
    ``read <op> n`` (a flipped comparison is turned round)."""
    flip = {">": "<", ">=": "<=", "<": ">", "<=": ">="}
    found: List[Tuple[str, float]] = []

    def is_read(n: Any) -> bool:
        return isinstance(n, dict) and n.get("type") == "sym" and n.get("value") == INSIDER_READ

    def go(n: Any) -> None:
        if isinstance(n, dict):
            args = n.get("args")
            if n.get("type") == "op" and n.get("name") in flip and isinstance(args, list) and len(args) == 2:
                a, b = args
                if is_read(a) and isinstance(b, dict) and b.get("type") == "num":
                    found.append((n["name"], float(b.get("value") or 0)))
                elif is_read(b) and isinstance(a, dict) and a.get("type") == "num":
                    found.append((flip[n["name"]], float(a.get("value") or 0)))
            for v in n.values():
                go(v)
        elif isinstance(n, list):
            for v in n:
                go(v)

    go(ops)
    return found


def narrowed_condition_lines(reply: Any, ops: Any = None, source: Any = None) -> List[str]:
    """The sentences a reply needs when what was BUILT marks a narrower set than the words "insider buying" or
    "insider selling" suggest: the read is NET (purchases less sales), so a comparison with zero marks only the sessions
    one side outweighed the other. [] when the reply already says so, or nothing narrows. Never raises."""
    try:
        said = str(reply or "")
        if _NARROW_SAID.search(said):
            return []
        sides = set()
        for op, n in _insider_comparisons(ops):
            if n == 0 and op in (">", ">="):
                sides.add("buy")
            elif n == 0 and op in ("<", "<="):
                sides.add("sell")
        code = re.sub(r"//[^\n]*", "", str(source or ""))
        if INSIDER_READ in code:
            if re.search(r">=?\s*0(?![\d.])", code):
                sides.add("buy")
            if re.search(r"<=?\s*0(?![\d.])", code):
                sides.add("sell")
        return ([NET_BUYING_LINE] if "buy" in sides else []) + ([NET_SELLING_LINE] if "sell" in sides else [])
    except Exception:                              # noqa: BLE001
        return []


#: Words that ask for a see-through shade.
TRANSLUCENT_ASK = re.compile(r"\b(?:translucent|(?:semi-?)?transparen\w*|faded?|faint|see-?through|light(?:ly)?\s+"
                             r"(?:shad\w*|tint\w*|fill\w*))\b", re.I)
#: The transparency a Pine shade gets when the member asked for a see-through one and the script gave none.
DEFAULT_TRANSP = 80
_PINE_BARE_COLOUR = re.compile(r"(?<![\w.])(color\.(?!new\b|rgb\b|from_gradient\b|na\b)[a-z]+\b|#[0-9A-Fa-f]{6}(?![0-9A-Fa-f]))")


def translucent_pine(message: Any, source: Any) -> Tuple[str, int]:
    """``(source, n)``: when the member asked for a see-through shade, each opaque colour written straight into a
    ``bgcolor(...)`` or ``fill(...)`` call gets ``color.new(<colour>, 80)``. A colour already given a transparency
    (``color.new``) is kept. Never raises (the source as it came, 0)."""
    src = str(source or "")
    if not isinstance(message, str) or not TRANSLUCENT_ASK.search(message) or not src:
        return src, 0
    try:
        n = 0
        lines = src.split("\n")
        for i, line in enumerate(lines):
            code, sep, comment = line.partition("//")
            if not re.search(r"\b(?:bgcolor|fill)\s*\(", code):
                continue
            new, k = _PINE_BARE_COLOUR.subn(lambda m: f"color.new({m.group(1)}, {DEFAULT_TRANSP})", code)
            if k:
                lines[i], n = new + sep + comment, n + k
        return "\n".join(lines), n
    except Exception:                              # noqa: BLE001
        return src, 0
