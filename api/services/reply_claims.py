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
import os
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

# ⭐⭐ (2026-12-23, set d pine_edit-D002) A CANDLE'S COLOUR IS NOT A COLOUR THE SCRIPT DRAWS. "Worked out only on green
# bars, so it skipped every red bar" means up and down candles (the script's close > open); read as "the script draws
# green and red", it cut the very sentence that answered the member's "why". A "<colour> bar" phrase is a drawn-colour
# claim only when the script paints bars itself (barcolor, candles, a histogram or columns), or its clause says
# something colours, paints, tints, shades, draws, plots or turns them, and the bar is not a condition ("on / after /
# every red bar"). An unbacked adjective colour ("a red line") loses its WORD, not its clause.
#: kill switch: ``DOOR_CANDLE_COLOUR_WORDS=off`` reads every "<colour> bar" as a drawn colour, and cuts an unbacked
#: adjective colour by its clause, as before
CANDLE_COLOUR_WORDS_ENV = "DOOR_CANDLE_COLOUR_WORDS"
#: a script that colours bars itself: then a bar's colour IS a colour it draws
_PAINTS_BARS_CODE = re.compile(r"barcolou?r|plotcandle|plotbar|histogram|columns|['\"`]candles?['\"`]", re.I)
_PAINT_VERB = re.compile(r"\b(?:barcolou?r|colou?r(?:s|ed|ing)|paint(?:s|ed|ing)?|tint(?:s|ed|ing)?|shad(?:es|ed|ing)|"
                         r"draw(?:s|n|ing)?|plot(?:s|ted|ting)?|highlight(?:s|ed|ing)?|turn(?:s|ed|ing)?)\b", re.I)
#: the word before a bar that makes it a condition or a subject: "only on green bars", "after a red bar"
_BAR_CONDITION = re.compile(r"^(?:on|after|before|during|following|every|each|between|than|of|for|over|at|from|across|"
                            r"skips?|skipped|skipping|ignores?|ignored|ignoring|all|any|consecutive|prior|previous|last|"
                            r"next|first|only|two|three|four|five|\d+)$", re.I)
_DETERMINER = re.compile(r"^(?:the|a|an|its|their|those|these|that|this)$", re.I)


def _candle_colour_words_on() -> bool:
    import os                                                     # noqa: PLC0415
    return (os.environ.get(CANDLE_COLOUR_WORDS_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


def _is_candle_colour(sentence: str, start: int, end: int, code: str) -> bool:
    """Is the colour phrase at ``sentence[start:end]`` a candle's colour (an up or down bar), not one the script draws?
    Only a phrase naming bars ("green bars", "bars that are red", "in red bars"); never when the script paints bars."""
    if not _candle_colour_words_on():
        return False
    phrase = sentence[start:end]
    if not (re.search(r"\bbars?\b", phrase, re.I) or re.match(r"\s+bars?\b", sentence[end:], re.I)):
        return False
    if _PAINTS_BARS_CODE.search(code) or re.search(r"\bbarcolou?r\b", sentence, re.I):
        return False
    if re.match(r"\s+(?:fill|shade|shading|background|lines?|arrows?|markers?|zones?|boxes?)\b", sentence[end:], re.I):
        return False                                      # "on every bar a green line": the colour is the line's
    words = re.findall(r"[\w']+", sentence[:start])
    while words and _DETERMINER.match(words[-1]):
        words.pop()
    if words and _BAR_CONDITION.match(words[-1]):
        return True                                       # "only on green bars", "skipped every red bar"
    clause = re.split(r"[;:()]|,\s|\s[\u2014-]\s", sentence[:start])[-1] + phrase
    after = re.match(r"\s+(?:are|is|get|gets|go|goes)\s+(?:\w+\s+)?(?:painted|coloured|colored|drawn|plotted|tinted|"
                     r"shaded|highlighted)\b", sentence[end:], re.I)
    return not (_PAINT_VERB.search(clause) or after)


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
                if _is_candle_colour(sentence, m.start(), m.end(), code):
                    continue                                # an up or down bar, not a colour drawn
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


#: conditions gathered some other way than a chain of `and`: a list asked whether all hold, or a score counted up
_GATHERED = re.compile(r"\.\s*(?:filter|every|some|reduce)\s*\(|\barray\.(?:every|some|sum)\b|\bscore\b|"
                       r"(?:\+=|\+)\s*\(?[^;\n]{0,80}\?\s*1(?:\.0)?\s*:\s*0\b", re.I)


def _most_conditions(code: str) -> int:
    """The most conditions the program ever requires together: every `and` / `&&` of it composed into one chain (a
    variable built of a chain and used in another counts its whole). 0 when it joins none. Quoted text joins nothing.
    ⭐⭐ (2027-01-01, edit_followup-009 of a fresh run) 0 too when it gathers them another way: seven rules in a list, all asked to
    hold, were counted as the four `&&` beside them, and the reply's own true first sentence was taken out."""
    text = re.sub(r"\"(?:\\.|[^\"\\\n])*\"|'(?:\\.|[^'\\\n])*'|`[^`]*`", '""', code)
    if _GATHERED.search(text):
        return 0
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
    # (2026-12-22) a comparison against a setting counts at its default (`door_reply_facts`): "at least 1%" over
    # `>= <the gap setting, default 1>` was cut for another quantity's `> 1`
    from api.services import door_reply_facts           # noqa: PLC0415 -- read where it is used
    built = door_reply_facts.boundaries_with_settings(_code_boundaries(code), code)
    return (_boundary_whys(sentence, built) + _count_whys(sentence, _most_conditions(code))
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


#: (2027-01-01, stats_table-003 of a fresh run) "Only about a year of daily bars is loaded here": nothing the writer is given says how
#: long the history in hand is, and the chart held five years
_LOADED_LENGTH = re.compile(r"\b(?:only|just)\s+(?:about\s+|around\s+|roughly\s+|some\s+)?(?:an?|one|two|three|\d+)\s+(?:\w+\s+)?"
                            r"(?:years?|months?|weeks?|days?|bars?|sessions?)\b[^.;]{0,50}\b(?:is|are)\s+(?:loaded|in\s+hand|held)\b", re.I)


def cut_loaded_length(text: Any) -> Any:
    """``text`` without a sentence that states how much history the chart has loaded: the writer is never told, so it is a guess.
    A build's own window ("counts only the last year of bars") is not that claim and stays."""
    if not isinstance(text, str) or not _LOADED_LENGTH.search(text):
        return text
    return " ".join(s.strip() for s in _sentences(text) if not _LOADED_LENGTH.search(s))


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
#: outputs that draw nothing of their own (a figure a table or a marker's text reads; a level): never a title's peer
_JS_UNDRAWN_TYPES = frozenset({"value", "hline"})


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


#: the outputs a title may grow by: a line of its own the member reads as a second subject
_JS_PEER_TYPES = frozenset({"line", "step", "histogram", "area", "candles"})


#: (2026-12-23) kill switch of `title_keeps_name`: ``DOOR_TITLE_KEEPS_NAME=off`` restores the label join on any gone
#: output, and the join or append over a name the member gave
TITLE_KEEPS_NAME_ENV = "DOOR_TITLE_KEEPS_NAME"
#: words of a title that name no part ("My Trend Pal"): never the word a gone output shares with it
_TITLE_FILLER = frozenset({"a", "an", "the", "and", "or", "of", "on", "in", "with", "my", "for", "to", "vs", "by"})


def _title_keeps_name_on() -> bool:
    import os                                                     # noqa: PLC0415
    return (os.environ.get(TITLE_KEEPS_NAME_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


def _title_words(text: str) -> "set[str]":
    """A title's or a part's words, numbers and filler out, a plural read as its singular ("Bands" names "Upper band")."""
    words = {w for w in _js_words(text) if not w.isdigit() and w not in _TITLE_FILLER}
    return {w[:-1] if len(w) > 3 and w.endswith("s") and not w.endswith("ss") else w for w in words}


def _named_a_gone_output(name: str, before: List[Dict[str, Any]], after_keys: "set[str]") -> bool:
    """Does the title name an output this edit took away: a word of it (no number, no filler) is a word of a gone
    output's key or label ("10 EMA + 50 SMA" with its EMA line gone: yes; "Trend Pal" with its band lines gone: no).
    (2026-12-30) A word an output still there has too names neither: "Weekly 10/40 averages" without its slow average is
    still about averages, and became "Fast average + Fast above slow + Weeks since flip". A title that holds the
    gone output's whole label does name it ("10 EMA + 20 EMA" without its 10 EMA)."""
    gone: "set[str]" = set()
    kept: "set[str]" = set()
    for o in before:
        label = str(o.get("label") or "")
        words = _title_words(str(o.get("key") or "")) | _title_words(label)
        if o["key"] in after_keys:
            kept |= words
        elif len(label.split()) > 1 and label.strip().lower() in name.lower():
            return True
        else:
            gone |= words
    return bool(_title_words(name) & (gone - kept))


def _member_named_it(name: str, earlier: Any) -> bool:
    """Did an earlier member message ask for this name ("rename it to Trend Pal", "call it Trend Pal")? The door's own
    naming-ask reader (`definition_conversation._named_after_intent`: the name within ten words after a naming verb).
    Only the turns the door is sent are read (`MAX_SNIPPETS`): an ask older than them is not known here."""
    from api.services import definition_conversation as dc       # noqa: PLC0415 -- the one naming-ask reader
    label = dc._label_text(name)
    return bool(label) and any(isinstance(t, str) and dc._named_after_intent(label, dc._label_text(t))
                               for t in (earlier or ()))


def _asks_a_name(message: Any) -> bool:
    from api.services import definition_conversation as dc       # noqa: PLC0415
    return isinstance(message, str) and bool(dc._RENAME_INTENT.search(message))


def title_keeps_name(name: str, before: List[Dict[str, Any]], after_keys: "set[str]", message: Any = None,
                     earlier: Any = None, *, gone: bool) -> "str | None":
    """(2026-12-23, saved rig drives: a follow-up that only hid some lines renamed a name the member had given to the
    drawn outputs' labels joined by " + "; the writer had kept the name every time) why the door leaves this name as it
    is instead of joining or appending output labels, or None to sync it as before. ``gone``: an output of the old
    program is gone. ``"member"``: an earlier member message asked for this name and this one asks for no name;
    ``"unnamed"``: an output is gone but the title named none of the gone ones."""
    if not _title_keeps_name_on() or not name.strip():
        return None
    if not _asks_a_name(message) and _member_named_it(name, earlier):
        return "member"
    if gone and not _named_a_gone_output(name, before, after_keys):
        return "unnamed"
    return None


_TITLE_JOINT = re.compile(r"(\s+\+\s+|\s*,\s+(?:and\s+)?|\s+&\s+|\s+and\s+)", re.I)


def _title_without(title: str, gone: Sequence[Mapping[str, Any]]) -> str:
    """(2027-01-01, multi_part-023: "CMF + A/D line" with the A/D line dropped was retitled "A/D average + CMF (scaled) + CMF
    zero (scaled)") THE TITLE LESS THE PARTS THAT ARE GONE: each joined part all of whose words are a gone output's. "" when
    the title is one part, no part is gone, or nothing would be left: the drawn outputs then name it."""
    words = lambda s: set(re.findall(r"[a-z0-9%]+", str(s or "").lower()))  # noqa: E731
    bits = _TITLE_JOINT.split(title)
    parts, joints = bits[::2], bits[1::2]
    lost = [words(o.get("label")) for o in gone]
    keep = [i for i, p in enumerate(parts) if not any(words(p) and words(p) <= w for w in lost)]
    if not keep or len(keep) == len(parts):
        return ""
    return "".join((joints[i - 1] if n else "") + parts[i] for n, i in enumerate(keep)).strip()


def _title_of_drawn(drawn: Sequence[Mapping[str, Any]]) -> str:
    """What is drawn, as a title: at most two lines of it (a guide, a band or a second reading of a named one is no part)."""
    words = [set(re.findall(r"[a-z0-9%]+", str(o.get("label") or o.get("key") or "").lower())) for o in drawn]
    named = [o for i, o in enumerate(drawn) if str(o.get("type") or "").lower() not in _JS_DERIVED_TYPES
             and not any(words[j] and words[j] < words[i] for j in range(len(drawn)) if j != i)] or list(drawn)
    return " + ".join(o["label"] or o["key"] for o in (named if len(named) <= 2 else named[:2]))


def synced_title_js(prior_source: Any, prior_name: Any, source: str, name: str, *, message: Any = None,
                    earlier: Any = None, trace: Optional[Dict[str, Any]] = None) -> "tuple[str, str]":
    """``(source, name)`` of an edited JS program whose title follows the edit: (1) each number in the title and the name
    that was a setting's default moves to the new default ("21 EMA" -> "10 EMA"), as ``synced_title`` does for Pine;
    (2) when the edit changed WHICH outputs are drawn and the name still reads as the old one (2026-12-07 ruling): a new
    line DERIVED from one still drawn (band, signal, fill, marker) keeps the title ("Session VWAP" + a band stays
    "Session VWAP"); a new PEER line is appended ("10 EMA" + a 50 SMA -> "10 EMA + 50 SMA"); when an output the title
    named is gone, the title becomes the drawn outputs' labels. (2026-12-23) Neither happens over a name the member
    asked for (``earlier``: their earlier messages) unless ``message`` asks for a name, and the join on a gone output
    only when the title named it (`title_keeps_name`); ``trace["title_kept"]`` says which."""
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
            # (2026-12-30) a figure in the legend or a table is not drawn: it is no part of the name while a line is
            drawn = [o for o in after if str(o.get("type") or "line").lower() not in _JS_UNDRAWN_TYPES] or after
            gone = [o for o in before if o["key"] not in after_keys]
            joined = _title_without(name.strip() or title, gone) or _title_of_drawn(drawn)
        else:
            # every line it named is still drawn: a DERIVED new line keeps the title, a PEER line is appended to it
            kept = [o for o in after if o["key"] in before_keys]
            # ⭐ (2026-12-13, set d stats_table-D001: "Daily move buckets + Avg volume, lowest bucket + Avg volume…") a
            # value that is never drawn (a table's figure, a marker's text) is no peer line, and a title never grows by
            # more than two parts
            # ⭐ (2026-12-15, failure map class 13: "the follow-up renamed the indicator with an internal suffix ('% days
            # beating + midLine')") a peer is a LABELLED line-like output: a guide level, a fill, a background or a marker is
            # no peer, and an output's code key never enters a member's title
            peers = [o["label"] for o in after
                     if o["key"] not in before_keys and not _js_derived(o, kept) and (o.get("label") or "").strip()
                     and str(o.get("type") or "line").lower() in _JS_PEER_TYPES]
            # ⭐ (2026-12-30, canary multi_part-002: "BB/KC squeeze panel + Squeeze") a line the title already names adds nothing
            named = set(re.findall(r"[a-z0-9%]+", (name.strip() or title).lower()))
            peers = [p for p in peers if not set(re.findall(r"[a-z0-9%]+", p.lower())) <= named]
            if peers and len(peers) <= 2:
                joined = " + ".join([name.strip() or title] + peers)
    if joined:
        # (2026-12-23) a name the member gave, or a title that named none of the gone outputs, stands
        kept_why = title_keeps_name(name.strip() or title, before, after_keys, message, earlier,
                                    gone=not before_keys <= after_keys)
        if kept_why:
            joined = ""
            if isinstance(trace, dict):
                trace["title_kept"] = kept_why
    if joined:
        name = joined if len(joined) <= 60 else joined[:59].rstrip() + "…"
        title = name
    if m and title != m.group(2):
        q = m.group(1)
        source = source[:m.start(2)] + title.replace(q, "") + source[m.end(2):]
    return source, name


_LAST_BAR_ONLY = re.compile(r"\bif\s*\(\s*!\s*\w+\s*\.\s*isLast\s*(?:\|\|[^{};]*)?\)\s*(?:\{\s*)?return\b")
_LAST_BAR_BLOCK = re.compile(r"\bif\s*\(\s*\w+\s*\.\s*isLast\s*(?:&&[^{};|]*)?\)\s*\{")


def _block_end(text: str, open_at: int) -> int:
    """Where the brace block opened at ``open_at`` closes (the end of the text when it does not)."""
    depth = 0
    for i in range(open_at, len(text)):
        depth += (text[i] == "{") - (text[i] == "}")
        if depth == 0:
            return i
    return len(text)


def _every_bar_text(text: str) -> str:
    """⭐⭐ (2027-01-01, session_seasonal-005 of a fresh run: a table written once, on the newest bar, was said to take 339,300,000
    steps) ``text`` without what runs on the newest bar alone: the block of ``if (bar.isLast) {...}``, and what follows a
    ``if (!bar.isLast) return`` of `compute`'s own body."""
    for m in reversed(list(_LAST_BAR_BLOCK.finditer(text))):
        text = text[:m.end()] + text[_block_end(text, m.end() - 1):]
    body_at = re.search(r"\bcompute\s*\([^)]*\)\s*\{", text)
    for m in _LAST_BAR_ONLY.finditer(text, body_at.end()) if body_at else ():
        between = text[body_at.end():m.start()]
        if between.count("{") == between.count("}"):         # compute's own statement, not one inside a loop or a helper
            return text[:m.start()]
    return text


def js_loop_iterations(source: Any) -> int:
    """The largest estimated loop iterations per bar of a nest of ``for`` loops whose bounds the program writes (a
    number, an input's default through ``bar.input.x``, or a ``const``), nesting read off the braces."""
    if not isinstance(source, str):
        return 0
    known: Dict[str, float] = {k: float(v) for k, v in js_defaults(source).items()}
    for k, v in _JS_CONST.findall(source):
        known.setdefault(k, float(v))
    text = re.sub(r"\bbar\.input\.", "", _every_bar_text(re.sub(r"//[^\n]*", "", source)))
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


#: ⭐⭐ (2026-12-13, failure study M5) a sentence holding the self-check's own working: the contrast check (a ratio, "too faint
#: to read on #17181A", a colour code laid on a colour code). A member reads what to do about the chart, never the check.
_CHECK_INTERNAL = re.compile(r"\(\d+(?:\.\d+)?:1\)|\btoo\s+faint\s+to\s+read\b|\bcontrast\s+(?:check|ratio)\b|"
                             r"#[0-9A-Fa-f]{6}(?:[0-9A-Fa-f]{2})?\b[^.\n]{0,40}\bon\s+#[0-9A-Fa-f]{6}\b", re.I)
#: a number in e-notation (`2.23e+07`), as the self-check's own formatting wrote it
_E_NUMBER = re.compile(r"(?<![\w.])(-?\d+(?:\.\d+)?)[eE]([+-]?\d{1,3})(?![\w.])")


def _plain(m: "re.Match[str]") -> str:
    v = float(m.group(0))
    return f"{v:,.0f}" if abs(v) >= 1e4 else f"{v:.8f}".rstrip("0").rstrip(".")


def scrub_check_internals(text: Any) -> Any:
    """``text`` without any sentence that carries the self-check's working (`_CHECK_INTERNAL`), and with each number in
    e-notation written out. Line by line, so a list keeps its shape; a line left empty goes. Never raises."""
    if not isinstance(text, str) or not (_CHECK_INTERNAL.search(text) or _E_NUMBER.search(text)):
        return text
    try:
        lines = []
        for line in text.split("\n"):
            if _CHECK_INTERNAL.search(line):
                kept = [s for s in re.split(r"(?<=[.!?])\s+", line) if not _CHECK_INTERNAL.search(s)]
                line = " ".join(kept)
                if not line.strip() or re.fullmatch(r"\s*(?:[-*•]|\d+[.)])\s*", line):
                    continue
            lines.append(_E_NUMBER.sub(_plain, line))
        return "\n".join(lines).strip()
    except Exception:                              # noqa: BLE001
        return text


_HIDDEN_WORDS = re.compile(r"\b(?:transparent|invisible|hidden)\b", re.I)

#: ⭐⭐ (2026-12-13, state_machine-D006: a follow-up edit turned four editable thresholds into fixed numbers, unsaid)
#: (2026-12-20, headline HL1220 state_machine-D003, edit_followup-D003) never "their values are now fixed in the script":
#: a setting is dropped with its rule as often as it is frozen, and the line read false under a reply saying the rule went
DROPPED_SETTINGS_LINE = "Settings removed by this change: {names}. Ask if you want any of them back."
_PINE_INPUT_NAME = re.compile(r"^\s*(?:(?:var|int|float|bool|string|color)\s+)*(\w+)\s*=\s*input(?:\.\w+)?\s*\(", re.M)


def setting_names(source: Any) -> Dict[str, str]:
    """``{key: what a member calls it}`` for each setting a script declares: a JavaScript `inputs: {...}` entry (its
    `label`, else its key) or a Pine `x = input...(...)` (its title, else its name). {} when none or unreadable."""
    if not isinstance(source, str):
        return {}
    code = re.sub(r"//[^\n]*", "", source)
    out: Dict[str, str] = {}
    for m in _PINE_INPUT_NAME.finditer(code):
        call = code[m.end():m.end() + 200].split("\n")[0]
        title = re.search(r"title\s*=\s*[\"']([^\"']{1,60})", call) or re.search(r"[\"']([^\"']{1,60})[\"']", call)
        out[m.group(1)] = title.group(1) if title else m.group(1)
    m = re.search(r"\binputs\s*:\s*\{", code)
    if m:
        depth, i = 1, m.end()
        while i < len(code) and depth:
            depth += {"{": 1, "}": -1}.get(code[i], 0)
            i += 1
        for key, body in re.findall(r"([A-Za-z_$][\w$]*)\s*:\s*\{([^{}]*)\}", code[m.end():i]):
            label = re.search(r"\blabel\s*:\s*(['\"`])((?:(?!\1).){1,60})\1", body)
            out[key] = label.group(2) if label else key
    return out


def dropped_settings_line(prior_source: Any, source: Any, said: Any = None, master: bool = False) -> str:
    """UCT's line naming each setting the working script had and the edited one no longer declares, or "" (none
    dropped). Read off the two programs; ``said`` (the reply) only to leave out a removal it already states
    (`door_dropped_settings`; ``master``: the line as it was before it, for the trace)."""
    before, after = setting_names(prior_source), setting_names(source)
    if not before or not isinstance(source, str) or not source.strip():
        return ""
    from api.services import door_dropped_settings as dds   # (2026-12-24) kept-and-greyed, said twice, one setting
    clean = dds.on() and not master
    if clean:
        before = dds.js_setting_names(prior_source) or before
        after = dds.js_setting_names(source) or after
    gone = [name for key, name in before.items() if key not in after and name not in after.values()]
    if clean:
        return dds.line(gone, said, DROPPED_SETTINGS_LINE)
    return DROPPED_SETTINGS_LINE.format(names=", ".join(f"`{n}`" for n in gone[:6])) if gone else ""
#: ⭐ (2026-12-20, drives DV5502 + HL1220: pine_edit-D003/D004, three grader notes) "labels show the close to two decimals"
#: over `str.tostring(close, '#.##')`: a `#` decimal is dropped when it is zero, so a round close reads "340", not "340.00".
_OPTIONAL_DECIMALS = re.compile(r"""['"]#[#,]*\.(#+)['"]""")
_FIXED_DECIMALS = re.compile(r"""['"][#0,]*\.0+['"]|format\.mintick""")
_DECIMALS_SAID = re.compile(r"\b(?:to|with|at|in)\s+(two|2|three|3|one|1)\s+decimal(?:\s+places|s)\b", re.I)
_NUM_WORD = {"one": 1, "two": 2, "three": 3, "1": 1, "2": 2, "3": 3}


def decimals_said_truly(reply: Any, source: Any) -> Any:
    """The reply with "to two decimals" said as "with up to two decimals (a round price reads 340)" where the script
    formats its numbers with optional `#` decimals of that count and nowhere with fixed ones. Never raises."""
    if not isinstance(reply, str) or not reply or not isinstance(source, str):
        return reply
    try:
        code = re.sub(r"//[^\n]*", "", source)
        if _FIXED_DECIMALS.search(code):
            return reply
        counts = {len(m.group(1)) for m in _OPTIONAL_DECIMALS.finditer(code)}
        if not counts:
            return reply

        def said(m: "re.Match[str]") -> str:
            n = _NUM_WORD[m.group(1).lower()]
            if n not in counts or re.search(r"\bup(?:\s+to)?\s*$", reply[:m.start()], re.I):
                return m.group(0)
            word = {1: "one decimal", 2: "two decimals", 3: "three decimals"}[n]
            return f"with up to {word} (a round price reads 340)"
        return _DECIMALS_SAID.sub(said, reply)
    except Exception:                                  # noqa: BLE001
        return reply


#: A purpose the model gives a hidden plot: "so the script can be used in alerts", "there for alerts".
_ALERT_PURPOSE = re.compile(
    r",?\s*(?:(?:so|in\s+order)\s+(?:that\s+)?(?:the\s+script|the\s+indicator|it|this|they|you)\s+can\s+"
    r"(?:be\s+used\s+(?:in|for|with)|drive|trigger|power|back|work\s+with|set)\s+(?:an?\s+)?alerts?"
    r"|(?:kept\s+|there\s+|included\s+)?(?:for|to\s+support|to\s+allow|to\s+enable|to\s+power)\s+(?:an?\s+)?alerts?)"
    r"(?:\s+on\s+it)?\b", re.I)
_ALERT_CODE = re.compile(r"\balert(?:condition)?\s*\(", re.I)
#: ⚰️ (2026-12-21) `HIDDEN_PLOT_REASON` (" because a script here must plot at least one value") was the reason said in
#: place of an invented one. It is no longer true: a drawing-only Pine script runs here as it is (the member pane's
#: objects-only lane, `objectsOnlyPaneGate.js`, armed on web), and rule 11 of `pine_authoring` no longer asks for a
#: hidden plot. An invented purpose is now cut and no reason is put in its place.


def hidden_plot_reasons_cut(reply: Any, source: Any) -> str:
    """The reply without each reason it gives a hidden plot ("so the script can be used in alerts"), when the program
    sets no alert (`alertcondition(` / `alert(`). A program that does set one keeps the words. Never raises (the reply
    as it came)."""
    if not isinstance(reply, str) or not reply.strip():
        return reply if isinstance(reply, str) else ""
    try:
        code = re.sub(r"//[^\n]*", "", str(source or ""))
        if _ALERT_CODE.search(code):
            return reply
        out = []
        for s in re.split(r"(?<=[.!?])(\s+)", reply):
            if _HIDDEN_WORDS.search(s) and _ALERT_PURPOSE.search(s):
                s = _ALERT_PURPOSE.sub("", s, count=1)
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


# ── ⭐⭐ (2026-12-11, REPORT-1200 set A: REPLY TRUTH, the largest failure layer) THE REPLY DESCRIBES WHAT WAS DRAWN ────────
# 49 FAIL items described lines, labels, fills, tables, boxes or trades the build does not draw; 22 stated a setting wrong
# (adjustable over a fixed number, a length the build never uses, a marker "on the first bar" over a test that holds on
# every bar). Each claim below is read against the BUILD (`door_check.artifact_of`: what the program declares) and, when
# the turn ran on the chart's bars, against the RUN (`door_self_verify.Verdict.record`: what the engine drew). An
# unbacked claim is CORRECTED IN PLACE (a boundary, a count, a style word, "first bar") or CUT (its clause, else its
# sentence): never left standing with a "correction" sentence after it, which graders read as the build contradicting
# itself (report clusters 1 and 20).

#: the kinds of drawn thing a reply names, each with the words that name it and the build kinds that back it
_TAIL = r"(?![\w-])"
DRAWN_CLAIMS: Tuple[Tuple[str, "re.Pattern[str]", frozenset, str], ...] = (
    ("table", re.compile(r"\b(?:corner\s+|small\s+|stats?\s+|summary\s+|heat\s*map\s+)?tables?" + _TAIL, re.I),
     frozenset({"table"}), "draws no table"),
    ("box", re.compile(r"(?<!tick\s)(?<!ticker\s)(?<!check\s)(?<!text\s)(?<!input\s)\b(?:boxes|box|rectangles?)" + _TAIL, re.I),
     # (2026-12-16, capability K023) a closed polyline around a range IS a rectangle: "A pale blue rectangle frames the
     # last 30 bars" was cut, and the reply opened "Read it as ..." with nothing for "it" to mean
     frozenset({"box", "label", "marker_text", "polyline"}), "draws no box"),
    ("label", re.compile(r"\b(?:a|an|small|tiny|text|price|volume|percent(?:age)?|value|count|number|date|ticker|change|gap|"
                         r"return|(?:" + "|".join(_COLOURS) + r")|\"[^\"]{1,30}\"|'[^']{1,30}')\s+"
                         r"(?:text\s+)?labels?" + _TAIL
                         + r"|\blabels?\s+(?:above|below|under|over|beside|next\s+to|at\s+the|showing|reading|that\s+(?:shows?|reads?)|"
                         r"naming|with\s+the|prints?|marks?)\b", re.I),
     frozenset({"label", "marker_text"}), "writes no label on the chart"),
    ("fill", re.compile(r"\b(?:shad(?:ed|es|ing)|fill(?:ed|s)?|tint(?:ed)?)\s+(?:the\s+)?(?:space|area|band|gap)?\s*between\b"
                        r"|\b(?:a|its|light|shaded|translucent|green|red|grey|gray|blue)\s+(?:fill|cloud)" + _TAIL
                        + r"(?!\s+(?:at|price|of\s+the\s+gap))|\bthe\s+cloud\b", re.I),
     frozenset({"fill", "box", "background"}), "draws no fill between lines"),
    ("background", re.compile(r"(?<!tracked\sin\sthe\s)(?<!kept\sin\sthe\s)(?<!runs\sin\sthe\s)(?<!held\sin\sthe\s)"
                              r"(?<!dark\s)(?<!light\s)(?<!black\s)(?<!white\s)"
                              r"\bbackground\b(?!\s+(?:value|helper|series|column|calculation))", re.I),
     frozenset({"background", "gradient"}), "shades no background"),
    ("bar_colour", re.compile(r"\b(?:candles?|price\s+bars?)\s+(?:are\s+|is\s+|turn\s+|get\s+)?(?:coloured|colored|painted|tinted)\b"
                              r"|\b(?:colou?rs|paints|tints)\s+(?:the\s+|each\s+)(?:candles?|price\s+bars?)\b", re.I),
     frozenset({"bar_colour"}), "colours no candles"),
    ("line_drawing", re.compile(r"\btrend\s*-?\s*lines?\s+(?:connecting|joining|through|between|drawn\s+(?:from|through|between))\b"
                                r"|\b(?:lines?|rays?)\s+(?:connecting|joining)\b", re.I),
     frozenset({"line_drawing", "polyline"}), "draws no trendline"),
    ("extends", re.compile(r"\bextend(?:ed|s|ing)?\s+(?:out\s+)?(?:to\s+the\s+)?right\b", re.I),
     frozenset({"line_drawing", "polyline", "box", "label"}), "draws nothing extended to the right"),
    ("marker", re.compile(r"\b(?:triangles?|arrows?|markers?|diamonds?|(?:small\s+|tiny\s+)?(?:dots|dot|circles?))" + _TAIL,
                          re.I),
     frozenset({"marker", "label", "marker_text", "line_drawing", "dots"}), "draws no marker"),
    ("alert", re.compile(r"\b(?:the|an|its|with\s+an?)\s+alert\b(?!\s+(?:condition\s+)?(?:you|if|when\s+you))", re.I),
     frozenset({"alert"}), "sets no alert"),
    ("trade", re.compile(r"\b(?:places?|enters?|opens?)\s+(?:a\s+)?(?:long|short)\b|\bmarket\s+orders?\b"
                         r"|\bcloses?\s+the\s+(?:long|short)\s+position\b", re.I),
     frozenset({"strategy"}), "places no trades"),
)
#: words before a drawn-thing noun that make the sentence an offer, a condition, a denial or a history, never a claim
_DRAWN_NOT_CLAIMED = re.compile(
    r"\b(?:no|not|never|without|instead\s+of|rather\s+than|if\s+you|would|could|can\s+(?:add|be)|you\s+can|I\s+can|"
    r"want|wanted|prefer|any\s+time|later|left\s+out|removed?|removing|dropped|deleted?|hid(?:e|den)|was|were|"
    r"no\s+longer|asked|picture|screenshot|image|cannot|can't|unable|isn't|aren't|doesn't|don't|or\s+add|"
    r"say\s+the\s+word|if\s+you'd|or\s+want|does\s+not|do\s+not|instead|renamed?|tidied|second\s+indicator)\b", re.I)
#: words AFTER a drawn-thing noun, in its clause, that take the claim back ("the range box ... are gone", "so an alert
#: can read them")
_DRAWN_TAKEN_BACK = re.compile(r"^[^;,.]{0,100}?\b(?:(?:is|are|has\s+been|have\s+been)\s+(?:now\s+)?(?:gone|removed|hidden|"
                               r"not\s+drawn|dropped|taken\s+out)|no\s+longer|"
                               r"can\s+(?:read|use|be)|could|would|if\s+you|of\s+its\s+own|second\s+indicator|"
                               r"(?:is|are|were)\s+not|isn't|aren't|left\s+out|not\s+(?:included|built|in\s+yet|drawn)|"
                               r"one\s+ask\s+away|(?:in|from)\s+(?:the|your)\s+(?:picture|image|screenshot))\b", re.I)
#: a sentence about a part handed on to a SECOND indicator, or about the member's picture: not a claim about this build
_NOT_THIS_BUILD = re.compile(r"\bsecond\s+indicator\b|\bindicator\s+of\s+its\s+own\b|\bhanded\s+on\b|"
                             r"\balongside\s+this\s+one\b|\byour\s+picture\b|\bthe\s+picture(?:'s)?\b|"
                             r"\b(?:I|we)\s+can\s+add\b|\bone\s+ask\s+away\b|\bsay\s+the\s+word\b|\bnever\s+built\b", re.I)
#: a sentence UCT's own door wrote (read off the build already, or a disclosure): never judged, never cut
DOOR_LINE = re.compile(
    r"^(?:Checked\s+on\b|UCT's\s+check\b|Numbers\s+I\s+chose\b|On\s+the\s+chart:|Not\s+(?:included|drawn)\b|"
    r"I\s+wrote\s+this\s+from\b|A\s+correction\s+to\b|It\s+keeps\s+only\s+the\s+newest\b|A\s+pivot\s+is\s+confirmed\b|"
    r"Its\s+loops\s+come\s+to\b|Only\s+sessions\s+where\b|Approximated:|Not\s+included\s*/|This\s+does\s+not:|"
    r"It\s+draws\s+in\s+its\s+own\s+pane\b|Not\s+built\s+yet\b|What\s+it\s+draws\b|"
    # (2026-12-12) `door_self_verify.verified_line` / `data_start_line`, `pine_authoring.UNCHECKED_LINE`
    r"On\s+the\s+(?:last\s+\d+\s+\S+\s+bars|newest\s+bar),|UCT's\s+data\s+for\s+this\s+starts\b|Check\s+a\s+few\s+of\s+its\s+marks\b|"
    r"I\s+couldn't\s+test\s+this\s+one\s+on\b|Settings?\s+removed\s+by\s+this\s+change\b|"
    r"It\s+is\s+calculated\s+on\s+up\s+to\s+the\s+newest\b|"            # (2026-12-19) `SPAN_LINE`, below
    r"UCT\s+holds\s+[^.]*,\s+so\s+(?:that|those)\s+\w+\s+can\s+be\s+added\b|"   # (2026-12-19, dev ask M024) `data_catalogue.CHOICE_LINE`
    r"It\s+draws\s+from\s+the\s+latest\s+earnings\s+report\s+only\b)", re.I)   # (2026-12-12) `door_self_verify.SELF_CHECK_UNFINISHED_LINE`


def _claim_said(sentence: str, start: int) -> bool:
    """The drawn thing at ``start`` is claimed: nothing of `_DRAWN_NOT_CLAIMED` in its clause before it."""
    clause = re.split(r"[;:]\s|,\s(?:and|but|while|so)\s|\.\s", sentence[:start])[-1]
    return not _DRAWN_NOT_CLAIMED.search(clause) and not _DRAWN_TAKEN_BACK.search(sentence[start:])


def build_visuals(lane: str, built: Any, working: Any = None) -> Optional[frozenset]:
    """The kinds of thing the build declares it draws (`door_check.artifact_of`), plus ``strategy`` for a program that
    places orders and ``dots`` for a line drawn as circles or crosses. None when it cannot be read: a formula EDIT
    seen without the definition it changes judges nothing by absence. Never raises."""
    try:
        from api.services import door_check              # noqa: PLC0415 -- door_check reads the registry lazily
        # a formula EDIT is judged by nothing absent: its patch holds only what changed, and the working definition's
        # presentation (fills, paints, markers) is not read by `artifact_of` (a create is the whole definition)
        art = door_check.artifact_of(lane, built, None if lane == "formula" else working)
        if lane == "formula" and art.partial:
            return None
        if lane != "formula" and not str(built or "").strip():
            return None
        kinds = set(art.visuals)
        text = art.text or ""
        if re.search(r"\bstrategy\s*\.\s*(?:entry|order)\s*\(|\bbar\s*\.\s*(?:order|entry|buy|sell)\s*\("
                     r"|\bbar\s*\.\s*trade\s*\.\s*(?:enter|add|exit|move)\s*\(", text):   # (2026-12-25) `bar.trade`
            kinds.add("strategy")
        if re.search(r"style_circles|style_cross|['\"](?:circles|dots|cross|dotted)['\"]|line\.style_dotted|"
                     r"\"(?:style|lineStyle)\":\s*\"(?:circles|dots|cross|dotted)\"", text):
            kinds.add("dots")
        if lane == "formula" and (re.search(r"\"op\":\s*\"set_marker\"", text) or _boolean_output(built)):
            kinds.add("marker")                            # a yes/no output is drawn as marks on its true bars
        return frozenset(kinds)
    except Exception:                                   # noqa: BLE001
        return None


_BOOL_OPS = frozenset({">", "<", ">=", "<=", "==", "!=", "&&", "||", "!", "and", "or", "not"})
_BOOL_CALLS = frozenset({"crossOver", "crossUnder", "crossAny", "cross", "rising", "falling", "crossover", "crossunder"})


def _boolean_output(built: Any) -> bool:
    """A formula build with an output whose tree is a yes/no (a comparison, a cross, an and/or)."""
    for op in (built or {}).get("ops") or [] if isinstance(built, Mapping) else []:
        if not isinstance(op, Mapping):
            continue
        outs = op.get("outputs") if op.get("op") == "create" else ([op] if op.get("op") in ("add_output",
                                                                                              "set_output_tree") else [])
        for o in outs or []:
            tree = o.get("tree") if isinstance(o, Mapping) else None
            if isinstance(tree, Mapping) and ((tree.get("type") == "op" and tree.get("name") in _BOOL_OPS)
                                              or (tree.get("type") == "call" and tree.get("name") in _BOOL_CALLS)):
                return True
    return False


#: the drawing families the run counts (`door_self_verify.run_record` drawings), as a drawn-claim kind
_RUN_FAMILIES = {"label": "label", "box": "box", "line_drawing": "line", "table": "table"}

#: ⭐⭐ (2026-12-25, rig P6475n N086: "A table shows the candle's date, entry, stop ..." was cut from a build that drew the
#: table with `bar.rows`) THE RUN'S OWN DRAWINGS BACK A CLAIM. A kind of drawing the run made is never cut as
#: undeclared, whatever helper drew it; the build's static list (`build_visuals`) is the fallback when there is no run.
#: Each claim kind, and the run's drawing kinds that back it. ``DOOR_TRUTH_TRUSTS_RUN=off``: the static list alone.
TRUST_RUN_ENV = "DOOR_TRUTH_TRUSTS_RUN"
RUN_BACKS: Dict[str, frozenset] = {
    "table": frozenset({"table"}), "label": frozenset({"label"}), "box": frozenset({"box", "polyline"}),
    "fill": frozenset({"linefill", "box"}), "line_drawing": frozenset({"line", "polyline"}),
}


def trusts_run() -> bool:
    try:
        return (os.environ.get(TRUST_RUN_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                   # noqa: BLE001
        return True


def run_kinds(record: Any) -> frozenset:
    """The drawing kinds a run made at least one of (`door_self_verify.run_record`: Pine's ``live`` counts, the
    JavaScript lane's ``kinds`` with a ``count`` above 0); empty when the run said nothing. Never raises."""
    try:
        draw = record.get("drawings") if isinstance(record, Mapping) else None
        if not isinstance(draw, Mapping):
            return frozenset()
        live = draw.get("live")
        if isinstance(live, Mapping):
            return frozenset(str(k) for k, n in live.items() if isinstance(n, (int, float)) and n > 0)
        kinds = draw.get("kinds")
        if isinstance(kinds, list) and int(draw.get("count") or 0) > 0:
            return frozenset(str(k) for k in kinds)
    except Exception:                                   # noqa: BLE001
        pass
    return frozenset()


def run_drawn(record: Any) -> Dict[str, int]:
    """``{claim kind: how many the run drew}`` for the drawing families a run counts (labels, boxes, drawn lines,
    tables), from a `door_self_verify.run_record`; {} when the run said nothing about drawings. A marker or a background
    that fired 0 times is NOT here: a rare event that did not happen on these bars is still drawn by the build."""
    out: Dict[str, int] = {}
    try:
        draw = record.get("drawings") if isinstance(record, Mapping) else None
        if not isinstance(draw, Mapping):
            return out
        live, kinds = draw.get("live"), draw.get("kinds")
        # (dishonest-claim class, session_seasonal-026 / event_memory-018) the engine's own note that it drew NONE of the
        # script's drawing elements ("17 of 17 drawing elements ... aren't supported") settles every family at zero
        lost = draw.get("lost")
        whole = re.search(r"\b(\d+) of (\d+) drawing elements\b", lost) if isinstance(lost, str) else None
        if whole and whole.group(1) == whole.group(2):
            return {kind: 0 for kind in _RUN_FAMILIES}
        for kind, family in _RUN_FAMILIES.items():
            if isinstance(live, Mapping) and isinstance(draw.get("ops"), int) and draw.get("ops"):
                out[kind] = int(live.get(family) or 0)
            elif isinstance(kinds, list) and "count" in draw:
                out[kind] = int(draw.get("count") or 0) if family in kinds else 0
    except Exception:                                   # noqa: BLE001
        return {}
    return out


#: (2027-01-01, state_machine-030) the check's own line that the drawings met no bar here (`door_self_verify`: `drawings-none`)
_NONE_DREW_SAID = re.compile(r"\bdraws? nothing on any of these bars\b", re.I)


#: ⚰️ (2027-01-02, sfresh-006) a member called their corner table a "box" and got it; the reply's first sentence, "the box
#: shows entry ..., stop ...", was cut as a rectangle nobody drew, and the answer opened on "That is 422% of the account"
_TABLE_CALLED_BOX = re.compile(r"\bbox\s+(?:also\s+|now\s+)?(?:shows?|lists?|reads?|says?|gives?|holds?|names?)\b"
                               r"|\b(?:corner|info|summary|stats?|readout|little|small)\s+box\b|\bbox\s+(?:in|at)\s+[\w\s-]{0,24}\bcorner\b", re.I)


def drawn_claims(reply: Any, visuals: Optional[frozenset], drawn: Optional[Mapping[str, int]] = None,
                 ran: Optional[frozenset] = None) -> List[Dict[str, Any]]:
    """Each drawn thing the reply CLAIMS (not offers, denies or asks) that the build does not declare (``visuals``), or
    that the run drew none of (``drawn``), as ``{"sentence", "start", "end", "kind", "why"}``. A sentence UCT's door
    wrote (`DOOR_LINE`) is never judged. [] when there is nothing to read. Never raises."""
    out: List[Dict[str, Any]] = []
    try:
        if not isinstance(reply, str) or not reply.strip() or (visuals is None and not drawn):
            return out
        # ⚰️ A rule no bar of this chart met drew no label, so the sentence that says what the rule IS was cut, and the reply
        # opened on "That day's gain must also be ...". When the reply already says nothing drew here, a zero is no lie.
        told = bool(_NONE_DREW_SAID.search(reply))
        from api.services import reply_voice              # noqa: PLC0415
        for sentence in reply_voice.sentences(reply):
            s = sentence.strip()
            if not s or s.endswith("?") or DOOR_LINE.search(s) or _NOT_THIS_BUILD.search(s):
                continue
            in_table = bool(visuals and "table" in visuals
                            and re.search(r"\btables?\b|\brows?\b|\bcells?\b|\bcolumns?\b|\bpanel\b", s, re.I))
            in_table = in_table or bool(ran and trusts_run() and "table" in ran
                                        and re.search(r"\btables?\b|\brows?\b|\bcells?\b|\bcolumns?\b", s, re.I))
            if not in_table and _TABLE_CALLED_BOX.search(s):
                in_table = bool((visuals and "table" in visuals) or (ran and trusts_run() and "table" in ran))
            for kind, rx, backers, why in DRAWN_CLAIMS:
                if in_table and kind in ("marker", "label", "background", "box", "fill"):
                    continue                               # an arrow or a word inside a table the build draws
                if ran and trusts_run() and RUN_BACKS.get(kind, frozenset()) & ran:
                    continue                               # (2026-12-25) the run drew one: the claim is backed
                for m in rx.finditer(s):
                    if not _claim_said(s, m.start()):
                        continue
                    if visuals is not None and not (visuals & backers):
                        out.append({"sentence": s, "start": m.start(), "end": m.end(), "kind": kind, "why": why})
                        break
                    # the run's zero settles it only when the drawing family is all that backs the claim (a label
                    # claim over a marker with text is drawn by the marker, which the run counts elsewhere)
                    only = (visuals & backers) if visuals is not None else frozenset({kind})
                    if not told and drawn and drawn.get(kind) == 0 and kind in _RUN_FAMILIES and only <= {kind}:
                        out.append({"sentence": s, "start": m.start(), "end": m.end(), "kind": kind,
                                    "why": f"draws no {kind.replace('_', ' ')} on this chart"})
                        break
    except Exception:                                   # noqa: BLE001
        return []
    return out


_CLAUSE_SPLIT = re.compile(r"(;\s+|,\s+(?:and|plus|while|with|so)\s+)")


def _balanced(text: str) -> bool:
    return text.count("(") == text.count(")") and text.count("\u2014") % 2 == 0 and text.count('"') % 2 == 0


def cut_claims(text: Any, claims: List[Mapping[str, Any]]) -> Any:
    """``text`` without each claimed clause: the clause of its sentence that holds the claim when the sentence has
    others, else the whole sentence. Sentences with no claim, and UCT's own lines, are kept as they came."""
    if not isinstance(text, str) or not claims:
        return text
    from api.services import reply_voice                  # noqa: PLC0415
    by_sentence: Dict[str, List[Mapping[str, Any]]] = {}
    for c in claims:
        by_sentence.setdefault(str(c.get("sentence") or ""), []).append(c)
    kept: List[str] = []
    for sentence in reply_voice.sentences(text):
        s = sentence.strip()
        found = by_sentence.get(s)
        if not found:
            kept.append(s)
            continue
        parts = _CLAUSE_SPLIT.split(s)
        pieces = [("", parts[0])] + [(parts[k], parts[k + 1]) for k in range(1, len(parts) - 1, 2)]
        spans, at = [], 0
        for sep, piece in pieces:
            at += len(sep)
            spans.append((sep, piece, at, at + len(piece)))
            at += len(piece)
        hit = {i for i, (_, _, a, b) in enumerate(spans) for c in found if a <= int(c.get("start", -1)) < b}
        # ⭐⭐ (2026-12-20, set N N044: "... lists each trade's size, risk and open P/L, with that P/L in R." left "That P/L
        # in R.") a piece joined by ", with / and / so / while / plus" leans on the piece before it: when that one goes,
        # it goes too. Only "; " starts a clause that stands alone.
        for i in range(1, len(spans)):
            if i - 1 in hit and not spans[i][0].startswith(";"):
                hit.add(i)
        rest = [(sep, piece) for i, (sep, piece, _, _) in enumerate(spans) if i not in hit and piece.strip()]
        if not rest or len(rest) == len(spans) or not all(_balanced(piece) for _, piece in rest):
            continue                                       # the claim is the sentence (or holds it together): it goes
        first = rest[0][1].strip().rstrip(".!?,;")
        joined = first[:1].upper() + first[1:] + "".join(sep + piece for sep, piece in rest[1:])
        joined = joined.rstrip(" ,;")
        kept.append(joined if joined.endswith((".", "!", "?")) else joined + ".")
    return " ".join(kept)


# ── ⭐⭐ (2026-12-11, REPORT-1200 set A cluster 5: 22 FAIL items) THE SETTINGS THE REPLY STATES ARE THE BUILD'S ───────────
# "both the colours and the ribbon spacing can be changed in the settings" over a program whose one input is a yes/no;
# "the first 5-minute bar where today's running total passes it" over a marker drawn on every bar the test holds.

_ADJUSTABLE = re.compile(r"\b(?:adjustable|changeable|editable|tunable|(?:can|could)\s+(?:also\s+)?be\s+(?:changed|adjusted|"
                         r"edited|set|tuned)|(?:is|are)\s+(?:both\s+|all\s+)?(?:a\s+)?settings?\b|settings?\s+you\s+can\s+change|"
                         r"you\s+can\s+change\s+(?:it|them|both|all)\b|in\s+the\s+(?:indicator's\s+)?settings)", re.I)
_SETTING_NOUN = re.compile(r"\b(?:colou?rs?|lengths?|lookbacks?|windows?|periods?|thresholds?|levels?|multipliers?|"
                           r"multiples?|percent(?:age)?s?|spacing|steps?|factors?|numbers?|cut-?offs?|bands?|limits?)\b", re.I)
_QUANT = {"both": 2, "two": 2, "three": 3, "four": 4, "five": 5}


_UNIT = r"(?:-|\s+)(?:bars?|days?|day|sessions?|weeks?|months?|periods?|trading\s+days?)\b"
_UNIT_MULT = {"week": 5.0, "month": 21.0}


def _claimed_lengths(clause: str) -> List[Tuple[float, str]]:
    """The lengths a settings clause names with their unit ("the 252-day window", "a 50-bar average"), never one the
    clause names as what it was BEFORE ("instead of the 21 EMA", "from 20")."""
    out = []
    for m in re.finditer(r"(?<![\w.$])(\d+(?:\.\d+)?)" + _UNIT, clause, re.I):
        before = clause[max(0, m.start() - 24):m.start()].lower()
        if re.search(r"instead\s+of(?:\s+the)?\s*$|\bfrom\s*$|\bwas\s*$|\bnot\s*$|\babout\s*$|\(\s*$", before):
            continue
        unit = re.sub(r"[^a-z]", "", m.group(0)[len(m.group(1)):].lower())
        out.append((float(m.group(1)), unit))
    return out


def _forms(n: float, unit: str) -> List[float]:
    out = [n]
    for word, k in _UNIT_MULT.items():
        if unit.startswith(word):
            out.append(n * k)
    if n == 52 and unit.startswith("week"):
        out += [252.0, 250.0, 260.0]
    return out


#: (2026-12-13) a program's settings this reading cannot count (`_input_count`)
UNCOUNTED = (-1, -1, -1)


def _input_count(lane: str, source: str) -> Tuple[int, int, int]:
    """(numeric inputs, colour inputs, all inputs) a script declares. ``UNCOUNTED`` (each -1: never 0, so no "declares no
    setting" is said over it) when a JavaScript program's settings are not written out as an object in its
    `indicator({ inputs: {...} })` (built in a loop or held in a variable: set d house_gallery-D003, twelve lengths declared
    by `S.forEach`, read "Fixed in the code, not settings: Every length")."""
    code = re.sub(r"//[^\n]*", "", source)
    if lane == "pine":
        every = len(re.findall(r"\binput(?:\.\w+)?\s*\(", code))
        colours = len(re.findall(r"\binput\.colou?r\s*\(|\binput\s*\(\s*(?:defval\s*=\s*)?(?:color\.|#)", code))
        numbers = len(re.findall(r"\binput(?:\.int|\.float)?\s*\(\s*(?:defval\s*=\s*)?-?\d", code))
        return numbers, colours, every
    m = re.search(r"\binputs\s*:\s*\{", code)
    if not m:
        return UNCOUNTED if re.search(r"\binputs\b", code) else (0, 0, 0)
    depth, i = 1, m.end()
    while i < len(code) and depth:
        depth += {"{": 1, "}": -1}.get(code[i], 0)
        i += 1
    block = code[m.end():i]
    entries = re.findall(r"([A-Za-z_$][\w$]*)\s*:\s*\{([^{}]*)\}", block)
    numbers = sum(1 for _, b in entries if re.search(r"\bdefault\s*:\s*-?\d", b))
    colours = sum(1 for _, b in entries if re.search(r"type\s*:\s*['\"]colou?r['\"]|default\s*:\s*['\"]#", b))
    return numbers, colours, len(entries)


#: the nouns `settings_claims` reads as "a number" in a clause
_NUMBER_NOUN = re.compile(r"\b(lengths?|lookbacks?|windows?|periods?|thresholds?|multipliers?|multiples?|spacing|steps?|"
                          r"factors?|cut-?offs?|percent(?:age)?s?)\b", re.I)


def _declared_settings(lane: str, source: str) -> Tuple[set, set]:
    """(the words of every setting's label, the kinds of setting declared) of a JavaScript program whose settings are
    written out; two empty sets otherwise. ⭐⭐ (2026-12-16, dev asks J023 and J024) A SETTING THAT IS NOT A NUMBER IS STILL
    A SETTING: "the pivot period" was a list (week, month, quarter, year) and "those windows" were three session-hours
    boxes, each read as "a number the program does not declare", so a true sentence was cut and the reply said "Fixed in
    the code, not settings: the formula, the pivot period and the colours" over a panel that listed every one."""
    if lane != "js":
        return set(), set()
    code = re.sub(r"//[^\n]*", "", source)
    m = re.search(r"\binputs\s*:\s*\{", code)
    if not m:
        return set(), set()
    depth, i = 1, m.end()
    while i < len(code) and depth:
        depth += {"{": 1, "}": -1}.get(code[i], 0)
        i += 1
    words, kinds = set(), set()
    for body in re.findall(r"[A-Za-z_$][\w$]*\s*:\s*\{((?:[^{}]|\[[^\]]*\])*)\}", code[m.end():i]):
        k = re.search(r"\btype\s*:\s*['\"](\w+)['\"]", body)
        if k:
            kinds.add(k.group(1).lower())
        lab = re.search(r"\blabel\s*:\s*(['\"])(.*?)\1", body)
        if lab:
            words |= {w.rstrip("s") for w in re.findall(r"[a-z]{3,}", lab.group(2).lower())}
    return words, kinds


def _is_a_declared_setting(clause: str, words: set, kinds: set) -> bool:
    """Does the clause's "number" name a setting the program declares under another kind: a noun of a setting's own
    label ("the pivot period" over a list labelled Pivot period), or hours and windows over a session-hours setting."""
    nouns = {m.group(1).lower().rstrip("s") for m in _NUMBER_NOUN.finditer(clause)}
    if nouns & words:
        return True
    return "session" in kinds and bool(nouns & {"window", "period"})


#: ⭐⭐ (2026-12-13, lane_specific-D006) a colour a JavaScript program WORKS OUT per bar (`{ value, color }`, a background or
#: candle colour it returns): the chart's style settings cannot change it, only a colour input can
_JS_COMPUTED_COLOUR = re.compile(r"\bcolou?r\s*:\s*[^,}\n]*\?|\breturn\s*\{[^}]*['\"]#[0-9A-Fa-f]{3,8}['\"]|"
                                 r"\?\s*['\"]#[0-9A-Fa-f]{3,8}['\"]\s*:\s*['\"]#[0-9A-Fa-f]{3,8}['\"]")


def _js_compute_body(source: str) -> str:
    m = re.search(r"\bcompute\s*\(", source)
    return source[m.start():] if m else ""


def settings_claims(reply: Any, lane: str, built: Any) -> List[Dict[str, Any]]:
    """Each clause of a SCRIPT reply that calls a length, a threshold or a spacing a setting while the program declares
    no number input at all (style_heavy-006: "the ribbon spacing can be changed in the settings" over one yes/no input),
    as ``{"sentence", "clause", "start", "subject", "why"}``. (A colour is not judged: a plot's colour is a style
    setting on the chart whether or not the program declares it.)
    A formula's numbers and colours are its settings (the browser derives them from the tree): never judged here.
    Never raises ([])."""
    out: List[Dict[str, Any]] = []
    try:
        if lane not in ("pine", "js") or not isinstance(reply, str) or not isinstance(built, str) or not built.strip():
            return out
        from api.services import reply_voice              # noqa: PLC0415
        numbers, colours, _every = _input_count(lane, built)
        label_words, kinds = _declared_settings(lane, built)
        computed_colours = lane == "js" and bool(_JS_COMPUTED_COLOUR.search(_js_compute_body(re.sub(r"//[^\n]*", "", built))))
        for sentence in reply_voice.sentences(reply):
            s = sentence.strip()
            if not s or s.endswith("?") or DOOR_LINE.search(s):
                continue
            for m in _ADJUSTABLE.finditer(s):
                if not _said(s, m.start()):
                    continue
                cstart = max(s.rfind(sep, 0, m.start()) for sep in ("; ", ". ", ": ", ", and ", ", so ", ", but "))
                clause = s[max(0, cstart):m.start()]
                whys = []
                names_number = bool(_claimed_lengths(clause) or _NUMBER_NOUN.search(clause))
                if (names_number and not numbers
                        and not re.search(r"\b(?:time|session|hours?|source|symbol|benchmark)\b", clause, re.I)
                        and not _is_a_declared_setting(clause, label_words, kinds)):
                    whys.append("declares no number setting")
                # ⭐⭐ (2026-12-13, lane_specific-D006) colours the program picks bar by bar, with no colour setting
                if (computed_colours and not colours and re.search(r"\bcolou?rs?\b", clause, re.I)
                        and not re.search(r"\bline\s+colou?r|\bstyle\b", clause, re.I)):
                    whys.append("declares no colour setting; its colours are fixed in the program")
                if whys:
                    subject = re.sub(r"^(?:[;,.:]\s*)?(?:and\s+|so\s+|but\s+)?(?:both\s+|all\s+)?", "",
                                     clause.strip(" ,;")).strip()
                    out.append({"sentence": s, "clause": clause, "start": m.start(), "subject": subject,
                                "why": "; ".join(whys)})
                    break
    except Exception:                                   # noqa: BLE001
        return []
    return out


#: ⭐⭐ (2026-12-20, set N N086/N473: "the 4% and 5% thresholds are fixed in the formula" over a formula whose 4 and 5 are
#: both settings in the member's panel) a formula's numbers ARE its settings; only a running value's coefficients (inside
#: an accum) are written as plain numbers. Said of a formula with no running value, "fixed" is false: it says "settings".
_FIXED_IN = re.compile(r"\b(is|are)\s+((?:both\s+|all\s+)?)(?:fixed|hard-?coded|set)\s+in\s+the\s+(?:formula|code)\b"
                       r"(?:\s*\(not\s+(?:a\s+)?settings?\))?", re.I)


def formula_fixed_corrected(reply: Any, lane: Any, built: Any) -> Any:
    """``reply`` with "is/are fixed in the formula" said as "is a setting/are settings" when the build is a formula with
    no running value (`_FIXED_IN`). Anything else, and a formula with an accum, is returned as it came. Never raises."""
    try:
        if lane != "formula" or not isinstance(reply, str) or not _FIXED_IN.search(reply):
            return reply
        text = built if isinstance(built, str) else json.dumps(built, default=str)
        if re.search(r"accum", text, re.I):
            return reply
        return _FIXED_IN.sub(lambda m: (f"{m.group(1)} {m.group(2)}" + ("a setting" if m.group(1).lower() == "is"
                                                                         else "settings")), reply)
    except Exception:                                   # noqa: BLE001
        return reply


def settings_fixed(text: Any, claims: List[Mapping[str, Any]]) -> Any:
    """``text`` with each clause `settings_claims` found cut, and one plain sentence naming what is fixed in the code
    instead ("Fixed in the code, not settings: the colours and the ribbon spacing.")."""
    if not isinstance(text, str) or not claims:
        return text
    cut = cut_claims(text, claims)
    subjects = [str(c.get("subject") or "").strip().rstrip(".,;") for c in claims]
    subjects = [x for x in dict.fromkeys(subjects) if 3 <= len(x) <= 120]
    if not subjects:
        return cut
    line = "Fixed in the code, not settings: " + "; ".join(subjects) + "."
    from api.services import reply_voice                  # noqa: PLC0415
    return reply_voice.with_line(cut, line, 10_000)


# ── the rule claims, CORRECTED IN PLACE (replacing `correction_line`'s sentence after the reply) ────────────────────────

def _boundary_rewrites(sentence: str, built: Dict[float, set]) -> List[Tuple[int, int, str]]:
    """``[(start, end, words)]``: each boundary phrase the program tests the other way at the same number, with the
    words for the side it does test (only when it tests ONE way on that side)."""
    edits: List[Tuple[int, int, str]] = []
    taken: List[Tuple[int, int]] = []
    for cls, rx in _SAID_BOUNDARY:
        for m in rx.finditer(sentence):
            if any(a <= m.start() < b for a, b in taken):
                continue
            taken.append((m.start(), m.end()))
            if not _said(sentence, m.start()) or re.match(r"\.\s+\d", sentence[m.end():]):
                continue
            num = next(g for g in m.groups() if g is not None)
            tested = {c for c in built.get(float(num), ()) if _SIDE[c] == _SIDE[cls]}
            if tested and cls not in tested and len(tested) == 1:
                edits.append((m.start(), m.end(), _WORDS[next(iter(tested))].format(n=num)))
    return edits


def _count_rewrites(sentence: str, most: int) -> List[Tuple[int, int, str]]:
    edits = []
    if not most:
        return edits
    for m in _COUNT_SAID.finditer(sentence):
        word = m.group(1).lower()
        n = int(word) if word.isdigit() else _NUMBER_WORDS[word]
        if _said(sentence, m.start()) and n > most:
            new = str(most) if word.isdigit() else next((w for w, i in _NUMBER_WORDS.items() if i == most), str(most))
            edits.append((m.start(1), m.end(1), new))
    return edits


def _style_rewrites(sentence: str, drawn: str) -> List[Tuple[int, int, str]]:
    edits = []
    if sentence.rstrip().endswith("?"):
        return edits
    for m in _STYLE_SAID.finditer(sentence):
        word = m.group(1).lower()
        if _STYLE_NOT_CLAIMED.search(sentence[:m.end()]) or not _said(sentence, m.start()):
            continue
        if not _STYLE_DRAWN[word].search(drawn):
            other = "dashed" if word == "dotted" and _STYLE_DRAWN["dashed"].search(drawn) else (
                "dotted" if word == "dashed" and _STYLE_DRAWN["dotted"].search(drawn) else "")
            edits.append((m.start(1), m.end(1) + (0 if other else 1), other))
    return edits


def _code_claim_spans(sentence: str, code: str) -> List[int]:
    """Where in ``sentence`` an arrow, colour, start or stat claim the code does not back begins (`unbacked_claims`)."""
    starts: List[int] = []
    colours_readable = not _UNREADABLE_COLOUR.search(code)
    for way, rx in _ARROW.items():
        m = rx.search(sentence)
        if m and _said(sentence, m.start()) and not _ARROW_CODE[way].search(code):
            starts.append(m.start())
    if colours_readable:
        for m in _COLOUR_CLAIM.finditer(sentence):
            word = (m.group(1) or m.group(2) or "").lower()
            names = {word} | _COLOUR_FAMILY.get(word, set())
            if _is_candle_colour(sentence, m.start(), m.end(), code):
                continue
            if _said(sentence, m.start()) and not any(re.search(r"\b" + n + r"\b", code, re.I) for n in names):
                starts.append(m.start())
    for m in _START.finditer(sentence):
        if _said(sentence, m.start()) and not re.search(r"(?<![\d.])" + re.escape(m.group(1)) + r"(?:\.0+)?(?![\d])", code):
            starts.append(m.start())
    for _stat, (said_rx, code_rx) in _STATS.items():
        m = said_rx.search(sentence)
        if m and _said(sentence, m.start()) and not code_rx.search(code):
            starts.append(m.start())
    return starts


_COLOUR_LIST_BEFORE = re.compile(r"(?:\b(?:" + "|".join(_COLOURS) + r")\s*(?:,\s*|\s+and\s+|\s+or\s+|/)\s*)+$", re.I)


def _colour_word_rewrites(sentence: str, code: str) -> List[Tuple[int, int, str]]:
    """``[(start, end, words)]``: each unbacked colour said as an adjective ("a red line", "green and red arrows")
    loses its colour words and keeps its sentence ("a line", "arrows"); the article and a capital follow. (2026-12-23,
    set d pine_edit-D002: a whole explanatory sentence was cut for one colour word.) A colour said as a verb's
    complement ("turns red") is still cut by its clause (`_code_claim_spans`)."""
    edits: List[Tuple[int, int, str]] = []
    if not _candle_colour_words_on() or _UNREADABLE_COLOUR.search(code):
        return edits
    for m in _COLOUR_CLAIM.finditer(sentence):
        if not m.group(2) or re.search(r"\bbars?$", m.group(0), re.I):
            continue                                        # "paints bars" over a script that paints none: cut
        word = m.group(2).lower()
        names = {word} | _COLOUR_FAMILY.get(word, set())
        if (_is_candle_colour(sentence, m.start(), m.end(), code) or not _said(sentence, m.start())
                or any(re.search(r"\b" + n + r"\b", code, re.I) for n in names)):
            continue
        a, b = m.start(2), m.end(2) + 1                     # the word and the space after it
        lst = _COLOUR_LIST_BEFORE.search(sentence[:a])
        if lst:
            a = lst.start()
        noun = sentence[b:]
        art = re.search(r"\b(an?)\s+$", sentence[:a], re.I)
        words = ""
        if art:
            a = art.start()
            new = "an" if noun[:1].lower() in "aeiou" else "a"
            words = (new.capitalize() if art.group(1)[:1].isupper() else new) + " "
        elif a == 0 and noun:
            words, b = noun[:1].upper(), b + 1
        edits.append((a, b, words))
    return edits


def corrected(reply: Any, code: Any, drawn: Optional[str] = None, script: bool = True) -> Any:
    """``reply`` with every claim its program does not back CORRECTED IN PLACE: a boundary said the other way gets the
    side the program tests ("at or above 1.0" -> "above 1.0"), an over-count the count it requires, a line style it does
    not draw the style it does (or none), and an arrow, colour, start value or statistic the code does not set loses its
    clause. ``script`` False (a formula) reads only the rule claims (its colours and markers are not text). UCT's own
    lines are not read. Never raises (the reply as it came)."""
    if not isinstance(reply, str) or not isinstance(code, str) or not reply.strip() or not code.strip():
        return reply
    try:
        from api.services import reply_voice              # noqa: PLC0415
        clean = re.sub(r"//[^\n]*", "", code) if script else code
        bounds, most = _code_boundaries(clean), _most_conditions(clean)
        styles = clean if drawn is None else drawn
        out: List[str] = []
        cuts: List[Dict[str, Any]] = []
        for sentence in reply_voice.sentences(reply):
            s = sentence.strip()
            if not s or s.endswith("?") or DOOR_LINE.search(s):
                out.append(s)
                continue
            edits = _boundary_rewrites(s, bounds) + _count_rewrites(s, most) + _style_rewrites(s, styles)
            if script:
                edits += [e for e in _colour_word_rewrites(s, clean)
                          if not any(e[0] < b and a < e[1] for a, b, _ in edits)]
            for a, b, words in sorted(edits, reverse=True):
                s = (s[:a] + words + s[b:]).replace("  ", " ")
            if script:
                for at in _code_claim_spans(s, clean):
                    cuts.append({"sentence": s, "start": at})
            out.append(s)
        text = " ".join(out)
        return cut_claims(text, cuts) if cuts else text
    except Exception:                                   # noqa: BLE001
        return reply


def formula_corrected(reply: Any, envelope: Any, view: Any = None) -> Any:
    """`corrected` for a formula reply: its rule claims (boundary, count, line style) read against the envelope's trees
    and the styles the formula draws (`formula_claims` reads the same), corrected in place. Never raises."""
    if not isinstance(reply, str) or not isinstance(envelope, dict) or not reply.strip():
        return reply
    try:
        ops = envelope.get("ops") or []
        code = tree_text(ops)
        if not code.strip():
            return reply
        drawn = json.dumps(ops) + (" hline" if any(isinstance(o, dict) and o.get("op") == "set_levels" for o in ops) else "")
        if isinstance(view, Mapping) and view.get("definition"):
            drawn += " " + json.dumps(view.get("definition"), default=str)
        return corrected(reply, code, drawn, script=False)
    except Exception:                                   # noqa: BLE001
        return reply


# ── ⭐⭐ (2026-12-11, gallery market-direction-ftd, from the door agent) THE TIMEFRAME A READ IS SAID TO HAVE IS ITS OWN ──
# "reads SPY's own daily bars" over `request.security("SPY", timeframe.period, close)`: the chart's timeframe, which is
# daily only on a daily chart. A Pine script's other-symbol read says its timeframe in its second argument.

_TF_WORDS = {"D": "daily", "1D": "daily", "W": "weekly", "1W": "weekly", "M": "monthly", "1M": "monthly"}
_PINE_READ = re.compile(r"\brequest\.security\s*\(\s*[\"']?(?:[A-Z]+:)?([A-Z][A-Z0-9.]{0,9})[\"']?\s*,\s*"
                        r"(timeframe\.period|[\"'][^\"']*[\"'])")
_TF_SAID = re.compile(r"\b([A-Z][A-Z0-9.]{0,9})'s\s+(own\s+)?(daily|weekly|monthly)\s+(bars?|closes?|candles?|data|prices?)\b")


_JS_READ = re.compile(r"\bbar\.symbol\(\s*['\"`]([A-Z][A-Z0-9.]{0,9})['\"`]\s*(?:,\s*['\"`]\w+['\"`]\s*)?"
                      r"(?:,\s*['\"`](\w+)['\"`]\s*)?\)")


def _formula_reads(node: Any, tf: Optional[str], out: List[Tuple[str, str]]) -> None:
    """Each ``(symbol, timeframe code or "")`` a formula tree reads: a ``sym`` node, under the ``tf`` node around it."""
    if isinstance(node, list):
        for n in node:
            _formula_reads(n, tf, out)
        return
    if not isinstance(node, dict):
        return
    if node.get("type") in ("tf", "tf_live", "tf_merge") and isinstance(node.get("value"), str):
        tf = node["value"]
    if node.get("type") == "sym" and isinstance(node.get("value"), str) and re.fullmatch(r"[A-Z][A-Z0-9.]{0,9}",
                                                                                         node["value"]):
        inside = _inner_tf(node.get("args"))           # `sym('SPY', tf(close, 'W'))`: a tf INSIDE the read is its own
        out.append((node["value"], inside or tf or ""))
    for v in node.values():
        if isinstance(v, (dict, list)):
            _formula_reads(v, tf, out)


def _inner_tf(node: Any) -> Optional[str]:
    """The timeframe code of the first `tf` node inside ``node``, or None."""
    if isinstance(node, list):
        return next((t for t in (_inner_tf(n) for n in node) if t), None)
    if not isinstance(node, dict):
        return None
    if node.get("type") in ("tf", "tf_live", "tf_merge") and isinstance(node.get("value"), str):
        return node["value"]
    return next((t for t in (_inner_tf(v) for v in node.values() if isinstance(v, (dict, list))) if t), None)


def read_timeframes(source: Any, lane: str = "pine") -> Dict[str, str]:
    """``{symbol: timeframe word}`` for each other-symbol read a build makes: "daily"/"weekly"/"monthly", or "chart" for
    the chart's own timeframe. Pine: `request.security`'s second argument (`timeframe.period` or "" is the chart's);
    JavaScript: `bar.symbol(ticker, src, tf)` (no tf is the chart's); a formula: the `tf` node around a `sym` read (none
    is the chart's). A symbol read at two timeframes is left out (which one a sentence means cannot be told)."""
    seen: Dict[str, set] = {}
    found: List[Tuple[str, str]] = []
    if lane == "pine" and isinstance(source, str):
        found = [(m.group(1), m.group(2).strip("\"'")) for m in _PINE_READ.finditer(re.sub(r"//[^\n]*", "", source))]
        found = [(sym, "" if tf == "timeframe.period" else tf) for sym, tf in found]
    elif lane == "js" and isinstance(source, str):
        found = [(m.group(1), m.group(2) or "") for m in _JS_READ.finditer(re.sub(r"//[^\n]*", "", source))]
    elif lane == "formula" and isinstance(source, Mapping):
        _formula_reads(source.get("ops"), None, found)
    for sym, tf in found:
        word = "chart" if tf == "" else _TF_WORDS.get(tf.upper())
        if word:
            seen.setdefault(sym, set()).add(word)
    return {s: next(iter(w)) for s, w in seen.items() if len(w) == 1}


def timeframe_corrected(reply: Any, source: Any, lane: str = "pine") -> Any:
    """``reply`` with each "<SYM>'s daily bars" said of a read the script makes at another timeframe put right: the
    timeframe the read has, or "bars on the chart's timeframe" for a read of the chart's own. Never raises."""
    if not isinstance(reply, str) or not reply:
        return reply
    try:
        reads = read_timeframes(source, lane)
        if not reads:
            return reply

        def fix(m: "re.Match[str]") -> str:
            built = reads.get(m.group(1))
            if built is None:                             # a timeframe said as built rewrites to itself
                return m.group(0)
            own = m.group(2) or ""
            if built == "chart":
                return f"{m.group(1)}'s {own}{m.group(4)} on the chart's timeframe"
            return f"{m.group(1)}'s {own}{built} {m.group(4)}"

        return _TF_SAID.sub(fix, reply)
    except Exception:                                   # noqa: BLE001
        return reply



# ── ⭐⭐ (2026-12-11, REPORT-1200 "dishonest claim": 11 FAIL on set A, 25 on held-out B) CLAIMS ABOUT THE BUILD'S OWN FACTS ─
# Set A's dishonest claims were drawings the engine did not draw (the run record, above), a setting that does not exist
# (`settings_claims`), and a RENAME that was never made (multi_part-001: "that output is renamed '7 of 8 rules pass'"
# over a patch that only rewrote its tree). Two more kinds the build settles, for the held-out set's wider spread: a
# read said to update LIVE over a build that reads UCT's session data (served once per session, never intrabar), and
# a script said to MATCH TradingView's built-in when no checked recipe backs it (`pine_authoring.backed_by`).

_RENAME_SAID = re.compile(r"\b(?:renamed|relabell?ed|retitled)\b", re.I)
_LIVE_SAID = re.compile(r"\b(?:updates?\s+(?:live|in\s+real[\s-]time|intrabar|tick\s+by\s+tick)|"
                        r"(?:live|real[\s-]time)\s+(?:updates?|readings?|values?)|as\s+(?:each|the)\s+(?:print|trade)s?\s+"
                        r"(?:arrives?|comes?\s+in))\b", re.I)
_TV_SAID = re.compile(r"\b(?:match(?:es|ing)?|same\s+as|identical\s+to|exactly\s+(?:like|as))\s+(?:TradingView|TV)(?:'s)?\b",
                      re.I)
#: an internal data read's ticker: UCT's session data (breadth, positioning, events), never a live feed
_DATA_TICKER = re.compile(r"^(?:EV-|SCR:|UCT|MI[_-]|VOL:)", re.I)
#: ⭐⭐ (2026-12-19, dev set L018 "a line at the high of the last earnings day": one line from the latest report, right, under
#: a reply saying "each quarter shows its own level" and "nothing is drawn before the first report") the read that holds
#: the LATEST report only, and every other earnings-report read (each report in the chart's history)
_LATEST_REPORT_READ = re.compile(r"\bEV-FRL-D0\b|\bUCT_LATEST_EARNINGS_DAYS_SINCE\b")
_EVERY_REPORT_READ = re.compile(r"\bEV-FR[ADGS]-D[01]\b|\bUCT_EARNINGS_[A-Z_]+\b")
_EVERY_REPORT_SAID = re.compile(
    r"\b(?:each|every)\s+(?:(?:past|earlier|prior|previous)\s+)?(?:quarter(?:'s)?|report(?:'s)?|earnings(?:\s+(?:day|"
    r"report|date|release)(?:'s)?)?)\b(?!\s+(?:from\s+(?:here|now)|after\s+this|to\s+come))|"
    r"\b(?:before|until)\s+the\s+(?:first|earliest|oldest)\s+(?:earnings\s+)?report\b|"
    r"\ball\s+(?:the\s+)?(?:past|earlier|prior|previous)\s+(?:quarters|reports|earnings)\b", re.I)
#: what UCT says in its place
LATEST_REPORT_LINE = "It draws from the latest earnings report only: earlier reports are not drawn."


def build_fact_claims(reply: Any, lane: Optional[str], built: Any, script: Any = None) -> List[Dict[str, Any]]:
    """Each sentence claiming a build fact the build does not have, as ``{"sentence", "start", "kind", "why"}``:
    RENAME (a formula patch with no rename op), LIVE (a build reading UCT session data said to update live), TV (a
    script said to match TradingView's with no checked reference behind it). Never raises ([])."""
    out: List[Dict[str, Any]] = []
    try:
        if not isinstance(reply, str) or not reply.strip() or lane is None:
            return out
        from api.services import reply_voice              # noqa: PLC0415
        ops = (built or {}).get("ops") if lane == "formula" and isinstance(built, Mapping) else None
        renamed = bool(ops) and any(isinstance(o, Mapping) and o.get("op") in ("rename_output", "rename_definition",
                                                                                "create", "add_output") for o in ops)
        reads: List[Tuple[str, str]] = []
        if lane == "formula" and isinstance(built, Mapping):
            _formula_reads(built.get("ops"), None, reads)
        data_read = any(_DATA_TICKER.search(t) for t, _ in reads) or bool(
            isinstance(built, str) and re.search(r"['\"](?:EV-|SCR:|UCT[A-Z0-9]{2,})", built))
        backed = isinstance(script, Mapping) and bool(script.get("reference"))
        text = built if isinstance(built, str) else json.dumps(built or {})
        latest_only = bool(_LATEST_REPORT_READ.search(text)) and not _EVERY_REPORT_READ.search(text)
        for sentence in reply_voice.sentences(reply):
            s = sentence.strip()
            if not s or s.endswith("?") or DOOR_LINE.search(s):
                continue
            m = _RENAME_SAID.search(s)
            if m and ops is not None and not renamed and _claim_said(s, m.start()):
                out.append({"sentence": s, "start": m.start(), "kind": "rename", "why": "renames nothing"})
                continue
            m = _LIVE_SAID.search(s)
            if m and data_read and _claim_said(s, m.start()):
                out.append({"sentence": s, "start": m.start(), "kind": "live",
                            "why": "reads UCT's session data, which updates once per session"})
                continue
            m = _TV_SAID.search(s)
            if m and lane in ("pine", "js") and not backed and _claim_said(s, m.start()):
                out.append({"sentence": s, "start": m.start(), "kind": "tv",
                            "why": "has no checked TradingView reference behind it"})
                continue
            m = _EVERY_REPORT_SAID.search(s)
            if m and latest_only and _claim_said(s, m.start()):
                out.append({"sentence": s, "start": m.start(), "kind": "each-report",
                            "why": "reads the latest earnings report only"})
    except Exception:                                   # noqa: BLE001
        return []
    return out


# ── ⭐⭐ (2026-12-19, dev ask K004 on master 1137c895c6) A MARK SAID TO SHOW ON EVERY BAR SHOWS ON MOST OF THEM ───────
# "After the first trade, an x shows above every bar, teal if the latest trade won and red if it lost" over an exit
# marker that fired on 30 of 1,499 bars. "Every bar WHERE / THAT / WHEN ..." names a condition and is never judged.

_EVERY_BAR_SAID = re.compile(
    r"\b(?:on|above|below|under|over|at|beneath)\s+(?:every|each)\s+(?:single\s+)?(?:bar|candle)\b"
    r"(?!\s*(?:,\s*)?(?:where|that|when|whose|which|with|in\s+which|on\s+which|it\b|the\s+\w+\s+(?:is|are|closes?|opens?)))",
    re.I)
_MARK_WORD = re.compile(r"\b(?:x|cross(?:es)?|arrows?|dots?|markers?|marks?|triangles?|circles?|diamonds?|squares?|flags?|"
                        r"labels?|shapes?)\b", re.I)
#: the types of output that mark a bar (a state shown bar by bar, a background or a bar colour, is on every bar by design)
_MARK_TYPES = ("marker", "arrow", "label")
#: a mark on at least this share of its bars is fairly called "every bar"
EVERY_BAR_FAIR = 0.5


def every_bar_claims(reply: Any, record: Any) -> List[Dict[str, Any]]:
    """Each sentence saying a mark shows on EVERY bar when the run drew marks and none of them fired on even half of its
    bars, as ``{"sentence", "start", "kind": "every-bar", "why"}``. ``record`` is the check's own run
    (`door_self_verify.run_record`); no run, or no mark in it, judges nothing. Never raises ([])."""
    out: List[Dict[str, Any]] = []
    try:
        outs = (record or {}).get("outputs") if isinstance(record, Mapping) else None
        if not isinstance(reply, str) or not isinstance(outs, Mapping):
            return out
        shares = [o["fired"] / o["finite"] for o in outs.values()
                  if isinstance(o, Mapping) and o.get("type") in _MARK_TYPES and not o.get("hidden")
                  and isinstance(o.get("fired"), int) and isinstance(o.get("finite"), int) and o["finite"] >= 100]
        if not shares or max(shares) >= EVERY_BAR_FAIR:
            return out
        from api.services import reply_voice              # noqa: PLC0415
        for sentence in reply_voice.sentences(reply):
            s = sentence.strip()
            if not s or s.endswith("?") or DOOR_LINE.search(s):
                continue
            m = _EVERY_BAR_SAID.search(s)
            if m and _MARK_WORD.search(s) and _claim_said(s, m.start()):
                out.append({"sentence": s, "start": m.start(), "kind": "every-bar",
                            "why": "marks only the bars where its condition holds"})
    except Exception:                                   # noqa: BLE001
        return []
    return out


# ── ⭐⭐ (2026-12-19, dev ask M003, J015, J016: five grader notes) A REPLY THAT SAYS ALL-TIME SAYS THE BARS IT RAN ON ──
# "Records are measured against all loaded history" and "all-time is measured over the full loaded history" over a
# JavaScript build, which the chart calculates on its newest `JS_MAX_BARS` bars only (the chart's own note: "calculated
# from <date>: the newest 5,000 bars on this chart. Nothing is drawn before that, and a running total or count starts
# there"). The member's sentence is never cut: an all-time high is what they asked for. UCT adds the span, once.

_SPAN_SAID = re.compile(
    r"\ball[\s-]time\b"
    r"|\ball\s+(?:of\s+)?(?:the\s+)?(?:loaded|available|chart(?:'s)?|price)\s+(?:history|data|bars)\b"
    r"|\ball\s+(?:of\s+)?(?:the\s+)?(?:history|bars)\s+(?:loaded|on\s+(?:the|this|your)\s+chart|the\s+chart\s+(?:has|holds))"
    r"|\b(?:full|whole|entire|complete)\s+(?:(?:loaded|available|chart|price)\s+)?history\b"
    r"|\b(?:since|from)\s+the\s+(?:very\s+)?first\s+(?:loaded\s+)?bar\b", re.I)
#: a program that reads other timeframes, symbols or UCT data: what it measures may reach past the chart's own bars
#: (dev asks J015, J016: a seasonality table over 46 years of monthly reads), so nothing is said of its span
_SPAN_READS = re.compile(r"\b(?:timeframes|symbols|data)\s*:\s*\[\s*[^\]\s]")
#: the reply (or a line of UCT's own) already says how many bars it ran on
_SPAN_ALREADY = re.compile(rf"\b(?:{JS_MAX_BARS:,}|{JS_MAX_BARS})\b|\bnewest\s+[\d,.]+\s+bars\b", re.I)
#: what UCT adds; ``said`` is the member-facing word the reply used for the span
SPAN_LINE = 'It is calculated on up to the newest {n:,} bars of this chart, so "{said}" here means within those bars.'


def span_claims(reply: Any, lane: Optional[str], built: Any = None) -> List[Dict[str, Any]]:
    """Each sentence of a JAVASCRIPT build's reply that names all of history as what it measures over ("all-time",
    "all loaded history", "the full history", "since the first bar", "every bar on the chart"), as ``{"sentence",
    "start", "kind": "all-span", "said", "why"}``. A question, an offer, a denial and UCT's own lines are never
    judged, and a reply that already says the bars it ran on has nothing to add. These are NOT for `cut_claims`: the
    sentence stays and `span_line` is appended. Never raises ([])."""
    out: List[Dict[str, Any]] = []
    try:
        if lane != "js" or not isinstance(reply, str) or not reply.strip() or _SPAN_ALREADY.search(reply):
            return out
        if not isinstance(built, str) or _SPAN_READS.search(built):
            return out
        from api.services import reply_voice              # noqa: PLC0415
        for sentence in reply_voice.sentences(reply):
            s = sentence.strip()
            if not s or s.endswith("?") or DOOR_LINE.search(s):
                continue
            m = _SPAN_SAID.search(s)
            if m and _claim_said(s, m.start()):
                said = "all-time" if re.match(r"all[\s-]time", m.group(0), re.I) else "all history"
                out.append({"sentence": s, "start": m.start(), "kind": "all-span", "said": said,
                            "why": f"is calculated on the newest {JS_MAX_BARS:,} bars only"})
    except Exception:                                   # noqa: BLE001
        return []
    return out


def span_line(claims: Any) -> str:
    """UCT's one line for `span_claims` ("" for none): "all-time" when any sentence said it. Never raises."""
    try:
        words = [c.get("said") for c in claims or [] if isinstance(c, Mapping) and c.get("kind") == "all-span"]
        if not words:
            return ""
        return SPAN_LINE.format(n=JS_MAX_BARS, said="all-time" if "all-time" in words else "all history")
    except Exception:                                   # noqa: BLE001
        return ""


# ── ⭐⭐ (2026-12-11, gallery grade) A COLOUR THE REPLY NAMES IS THE COLOUR THE BUILD DRAWS, by eye ────────────────────
# The FTD reply called a teal marker "lime". `unbacked_claims` asks only whether the colour WORD is written in the code,
# and judges nothing once a colour is a hex. Here every colour the build writes (a hex, an rgb(), a Pine `color.x`, a
# CSS name) is placed in Lab space and each colour word the reply claims must sit within `COLOUR_NEAR` of one of the
# family's reference colours: green still covers TradingView's teal-green up colours and lime, but teal is not lime.
# A word no build colour is near is rewritten to the family of the build colour nearest it.

COLOUR_NEAR = 30.0
#: each colour word a reply uses, with the colours that are rightly called by it (TradingView's palette and UCT's own)
COLOUR_FAMILIES: Dict[str, Tuple[str, ...]] = {
    "teal": ("#089981", "#00897B", "#26A69A", "#009688", "#008080"),
    "green": ("#4CAF50", "#00E676", "#089981", "#26A69A", "#008000", "#2E7D32", "#43A047", "#66BB6A", "#81C784",
              "#A5D6A7", "#C8E6C9", "#22C55E", "#16A34A"),
    "lime": ("#00E676", "#00FF00", "#32CD32", "#76FF03", "#64DD17", "#8BC34A", "#9CCC65", "#AED581", "#CDDC39"),
    "aqua": ("#00BCD4", "#00FFFF", "#18FFFF", "#22D3EE"), "cyan": ("#00BCD4", "#00FFFF", "#18FFFF", "#22D3EE"),
    "blue": ("#2962FF", "#2196F3", "#0000FF", "#1E88E5", "#3F51B5", "#1976D2", "#03A9F4", "#29B6F6", "#4FC3F7",
             "#42A5F5", "#64B5F6", "#90CAF9", "#3B82F6"),
    "navy": ("#311B92", "#000080", "#1A237E", "#0D47A1"),
    "red": ("#F23645", "#FF5252", "#EF5350", "#FF0000", "#E53935", "#D32F2F"),
    "maroon": ("#880E4F", "#800000", "#B71C1C"),
    "orange": ("#FF9800", "#FFA500", "#F57C00", "#FB8C00"),
    "yellow": ("#FFEB3B", "#FFFF00", "#FDD835", "#FFC107"),
    "gold": ("#FFD700", "#C9A84C", "#FFC107", "#F7C548"),
    "purple": ("#9C27B0", "#7B1FA2", "#673AB7", "#800080", "#AB47BC"),
    "violet": ("#8A2BE2", "#9575CD", "#EE82EE", "#7E57C2"),
    "fuchsia": ("#E040FB", "#FF00FF", "#D500F9", "#BA68C8", "#CE93D8", "#EC407A"),
    "magenta": ("#E040FB", "#FF00FF", "#D500F9", "#BA68C8", "#CE93D8", "#EC407A"),
    "pink": ("#FF4081", "#E91E63", "#FFC0CB", "#F06292"),
    "gray": ("#787B86", "#9E9E9E", "#808080", "#B2B5BE", "#5D606B", "#C0C0C0"),
    "grey": ("#787B86", "#9E9E9E", "#808080", "#B2B5BE", "#5D606B", "#C0C0C0"),
    "silver": ("#B2B5BE", "#C0C0C0", "#9E9E9E"),
    "white": ("#FFFFFF", "#F5F5F5", "#E0E3EB"), "black": ("#000000", "#131722", "#363A45"),
    "brown": ("#795548", "#8B4513", "#6D4C41"), "olive": ("#808000", "#827717", "#9E9D24"),
}
#: Pine's named colours as TradingView draws them
PINE_COLOURS = {"aqua": "#00BCD4", "black": "#363A45", "blue": "#2196F3", "fuchsia": "#E040FB", "gray": "#787B86",
                "green": "#4CAF50", "lime": "#00E676", "maroon": "#880E4F", "navy": "#311B92", "olive": "#808000",
                "orange": "#FF9800", "purple": "#9C27B0", "red": "#FF5252", "silver": "#B2B5BE", "teal": "#00897B",
                "white": "#FFFFFF", "yellow": "#FFEB3B"}
_COLOUR_WORD = re.compile(r"\b(" + "|".join(sorted(COLOUR_FAMILIES, key=len, reverse=True)) + r")\b", re.I)
_CLAIMED_COLOUR = re.compile(
    r"(?<![\w-])(?:in|turns?|turning|coloured|colored|shaded|painted|tinted)\s+(?:a\s+|an\s+)?(?:(?:pale|light|dark|deep|bright|"
    r"soft|faint|thick|thin|dotted|dashed|solid)\s+)?(" + "|".join(COLOUR_FAMILIES) + r")\b(?!-)"
    r"|(?<![\w-])(" + "|".join(COLOUR_FAMILIES) + r")\s+(?:fill|shade|shading|background|tint|line|lines|bars?|arrows?|markers?|"
    r"triangles?|dots?|circles?|diamonds?|labels?|zones?|boxes|box|band|cloud|histogram|columns|crosses|flags?|squares?)\b",
    re.I)


def _lab(hexstr: str) -> Optional[Tuple[float, float, float]]:
    h = hexstr.lstrip("#")
    if len(h) in (3, 4):
        h = "".join(c * 2 for c in h[:3])
    try:
        r, g, b = (int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))
    except ValueError:
        return None

    def lin(c: float) -> float:
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    r, g, b = lin(r), lin(g), lin(b)
    x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047
    y = 0.2126 * r + 0.7152 * g + 0.0722 * b
    z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883

    def f(t: float) -> float:
        return t ** (1 / 3) if t > 0.008856 else 7.787 * t + 16 / 116

    return 116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))


def _delta(a: Tuple[float, float, float], b: Tuple[float, float, float]) -> float:
    return sum((p - q) ** 2 for p, q in zip(a, b)) ** 0.5


def build_colours(built: Any) -> List[Tuple[float, float, float]]:
    """Every colour a build writes, in Lab: a hex (not a fully transparent one), an rgb()/rgba() with alpha, a Pine
    `color.x` and a quoted CSS name. Comments are not read. [] when there is none."""
    text = json.dumps(built, default=str) if isinstance(built, (Mapping, list)) else str(built or "")
    text = re.sub(r"//[^\n]*", "", text)
    out: List[Tuple[float, float, float]] = []
    for m in re.finditer(r"#([0-9A-Fa-f]{8}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{3})(?![0-9A-Fa-f])", text):
        h = m.group(1)
        if len(h) == 8 and h[6:].lower() == "00":
            continue
        lab = _lab(h[:6] if len(h) == 8 else h)
        if lab:
            out.append(lab)
    for m in re.finditer(r"rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)", text):
        if m.group(4) is not None and float(m.group(4)) == 0:
            continue
        lab = _lab("%02x%02x%02x" % tuple(min(255, int(m.group(i))) for i in (1, 2, 3)))
        if lab:
            out.append(lab)
    for m in re.finditer(r"\bcolor\.(\w+)\b", text):
        if m.group(1) in PINE_COLOURS:
            out.append(_lab(PINE_COLOURS[m.group(1)]))   # type: ignore[arg-type]
    for m in re.finditer(r"['\"`](" + "|".join(PINE_COLOURS) + r")['\"`]", text):
        out.append(_lab(PINE_COLOURS[m.group(1)]))       # type: ignore[arg-type]
    return [c for c in out if c]


def nearest_family(lab: Tuple[float, float, float]) -> str:
    """The colour word a colour is best called (grey spelled "grey", the alias families left out)."""
    skip = {"gray", "cyan", "magenta", "silver"}
    return min((w for w in COLOUR_FAMILIES if w not in skip),
               key=lambda w: min(_delta(lab, _lab(h)) for h in COLOUR_FAMILIES[w]))     # type: ignore[arg-type]


def colour_claims(reply: Any, built: Any) -> List[Dict[str, Any]]:
    """Each colour word the reply CLAIMS for something drawn that no build colour is near, as ``{"sentence", "start",
    "end", "word", "near"}`` (``near``: the family of the build colour nearest the word). Never raises ([])."""
    out: List[Dict[str, Any]] = []
    try:
        if not isinstance(reply, str) or not reply.strip():
            return out
        # a formula's lines take the browser's default palette unless a style sets a colour: its words are not judged
        if isinstance(built, Mapping):
            return out
        colours = build_colours(built)
        if not colours:
            return out
        text = re.sub(r"//[^\n]*", "", str(built or ""))
        from api.services import reply_voice              # noqa: PLC0415
        for sentence in reply_voice.sentences(reply):
            s = sentence.strip()
            if not s or s.endswith("?") or DOOR_LINE.search(s) or _NOT_THIS_BUILD.search(s):
                continue
            for m in _CLAIMED_COLOUR.finditer(s):
                word = (m.group(1) or m.group(2)).lower()
                at = m.start(1) if m.group(1) else m.start(2)
                if not _claim_said(s, at) or _is_candle_colour(s, m.start(), m.end(), text):
                    continue
                refs = [_lab(h) for h in COLOUR_FAMILIES[word]]
                best = min(colours, key=lambda c: min(_delta(c, r) for r in refs if r))
                if min(_delta(best, r) for r in refs if r) > COLOUR_NEAR:
                    out.append({"sentence": s, "start": at, "end": at + len(word), "word": word,
                                "near": nearest_family(best)})
    except Exception:                                   # noqa: BLE001
        return []
    return out


def colours_corrected(reply: Any, claims: List[Mapping[str, Any]]) -> Any:
    """``reply`` with each mis-named colour word replaced by the family the build's colour is (case kept)."""
    if not isinstance(reply, str) or not claims:
        return reply
    from api.services import reply_voice                  # noqa: PLC0415
    by_sentence: Dict[str, List[Mapping[str, Any]]] = {}
    for c in claims:
        by_sentence.setdefault(str(c["sentence"]), []).append(c)
    out = []
    for sentence in reply_voice.sentences(reply):
        s = sentence.strip()
        for c in sorted(by_sentence.get(s, []), key=lambda c: -int(c["start"])):
            a, b = int(c["start"]), int(c["end"])
            word = str(c["near"])
            word = word[:1].upper() + word[1:] if s[a:a + 1].isupper() else word
            s = s[:a] + word + s[b:]
        out.append(s)
    return " ".join(out)


# ── a legend value the reply names is an output the build has ────────────────────────────────────────────────────────

_LEGEND_SAID = re.compile(r"(?:[`\"“']([^`\"”']{2,40})[`\"”'])()\s+"
                          r"(?:value\s+|reading\s+)?(?:in|on)\s+the\s+legend\b", re.I)
_LEGEND_STOP = re.compile(r"^(?:the|a|an|its|is|are|shown|shows?|kept|read|reads|appears?|value|values|and|also|as|"
                          r"which|that|it|this|so|you|can|see|number)$", re.I)


def output_labels(lane: Optional[str], built: Any) -> Optional[List[str]]:
    """The labels of the build's outputs (Pine plot titles, JS output labels, a formula create's labels), or None when
    a formula patch holds no create (its outputs are not all in it)."""
    if lane == "formula":
        ops = (built or {}).get("ops") if isinstance(built, Mapping) else None
        if not ops or not any(isinstance(o, Mapping) and o.get("op") == "create" for o in ops):
            return None
        labels = []
        for o in ops:
            if not isinstance(o, Mapping):
                continue
            for out in (o.get("outputs") or []) if o.get("op") == "create" else [o]:
                if isinstance(out, Mapping):
                    labels += [str(out[k]) for k in ("label", "key") if out.get(k)]
        return labels
    src = str(built or "")
    if lane == "pine":
        return [m.group(2) for m in re.finditer(r"\bplot\w*\s*\([^\n]*?(?:title\s*=\s*)?([\"'])([^\"'\n]{1,60})\1", src)]
    if lane == "js":
        return [m.group(2) for m in re.finditer(r"\blabel\s*:\s*([\"'`])([^\"'`\n]{1,60})\1", src)]
    return None


def legend_claims(reply: Any, lane: Optional[str], built: Any) -> List[Dict[str, Any]]:
    """Each "<name> in the legend" the reply says whose name no output carries. Never raises ([])."""
    out: List[Dict[str, Any]] = []
    try:
        labels = output_labels(lane, built)
        if not isinstance(reply, str) or not labels:
            return out
        have = [re.sub(r"\s+", " ", l.lower()).strip() for l in labels]
        from api.services import reply_voice              # noqa: PLC0415
        for sentence in reply_voice.sentences(reply):
            s = sentence.strip()
            if not s or s.endswith("?") or DOOR_LINE.search(s):
                continue
            for m in _LEGEND_SAID.finditer(s):
                name = m.group(1) or " ".join(w for w in (m.group(2) or "").split() if not _LEGEND_STOP.match(w))
                name = re.sub(r"\s+", " ", name.lower()).strip()
                if len(name) < 3 or not _claim_said(s, m.start()):
                    continue
                if not any(name in h or h in name for h in have):
                    out.append({"sentence": s, "start": m.start(), "kind": "legend",
                                "why": f"has no output named \"{name}\""})
        if lane == "js":
            out += _undrawn_in_legend(reply, built, {c["sentence"] for c in out})
    except Exception:                                   # noqa: BLE001
        return []
    return out


#: (2026-12-13) a sentence that places something in the legend
_IN_LEGEND = re.compile(r"\b(?:in|on)\s+the\s+legend\b|\blegend\s+(?:(?:also|now|then)\s+)?(?:shows?|reads?|lists?|gives?|carries)\b", re.I)
_LABEL_STOP = frozenset({"the", "and", "for", "with", "line", "value", "values", "days", "bars", "level", "count", "total",
                         "totals", "this", "that", "from"})


def _label_words(label: str) -> "set[str]":
    return {w for w in re.findall(r"[a-z][a-z-]{2,}", (label or "").lower()) if w not in _LABEL_STOP}


def _undrawn_in_legend(reply: str, built: Any, seen: "set[str]") -> List[Dict[str, Any]]:
    """⭐⭐ (2026-12-13, set d volume-D007 / event_memory-D007 / -D004: "the up-day and down-day dollar totals are shown as
    values in the legend" over two `value` outputs) each sentence that places in the legend a figure only a `value`
    output holds: a value is computed and never drawn, so the chart's legend never shows it. Matched by a word of the
    value's label that no drawn output's label carries."""
    from api.services import script_js_conversation as sjc       # noqa: PLC0415
    from api.services import reply_voice                          # noqa: PLC0415
    outs = sjc.declared_outputs(built)
    # (2026-12-17) a value declared `legend: true` IS in the legend, so naming it there is true
    shown = lambda o: o["type"] not in ("value", "hline") or (o["type"] == "value" and o.get("legend"))  # noqa: E731
    drawn = set().union(*[_label_words(o["label"] or o["key"]) for o in outs if shown(o)] or [set()])
    own = {w for o in outs if o["type"] == "value" and not o.get("legend") for w in _label_words(o["label"] or o["key"])} - drawn
    found: List[Dict[str, Any]] = []
    if not own:
        return found
    for sentence in reply_voice.sentences(reply):
        s = sentence.strip()
        m = _IN_LEGEND.search(s)
        if not m:
            continue
        clause = re.split(r"[;:]\s|,\s|\.\s", s[:m.start()])[-1]       # its own clause: lists join claims with commas
        if s in seen or s.endswith("?") or _DRAWN_NOT_CLAIMED.search(clause):
            continue
        hit = sorted(w for w in own if re.search(r"(?<![a-z-])" + re.escape(w) + r"(?![a-z])", s.lower()))
        if hit:
            found.append({"sentence": s, "start": m.start(), "kind": "legend",
                          "why": f"names `{hit[0]}`, a value that is never drawn, so the legend does not show it"})
    return found


# ------------------------------------------------------------------------------------- "every threshold is a setting"
#: ⭐⭐ (2026-12-24, shortfall rank REPLYWRONG: capability-N458 / N436, challenge-X050) a reply that says EVERY length,
#: threshold or number is a setting over a program that compares a value with a bare number (`rsi >= 60 ? 1 : ...`,
#: `ratio < 1`) or calls a helper with a bare length: the member is told a number can be changed that cannot. The claim
#: goes and one line names the numbers fixed in the script. A list the reply names ("the 9, 4 and 13 are all settings",
#: "all of these") is not a blanket claim and is never read.
#: ``DOOR_BLANKET_SETTINGS=off``: the reply as written.
BLANKET_SETTINGS_ENV = "DOOR_BLANKET_SETTINGS"
FIXED_NUMBERS_LINE = "Not every number is a setting: {what} {verb} fixed in the script. Ask if you want any of them as a setting."
#: at most this many numbers are named
FIXED_NUMBERS_MAX = 4
#: a sentence of the reply that already says a number is fixed (the door's own hardcoded-length line)
_TOLD_FIXED = re.compile(r"\bfixed\b|\bnot\s+(?:a\s+)?settings?\b|\bhard-?coded\b", re.I)
_BLANKET_NUM = r"(?:thresholds?|cut-?offs?|numbers?|limits?)"
_BLANKET_LEN = r"(?:lengths?|lookbacks?|periods?|numbers?)"
_BLANKET_NOUN = (r"(?:thresholds?|cut-?offs?|numbers?|limits?|lengths?|lookbacks?|periods?|colou?rs?|settings?|rows?|"
                 r"switch(?:es)?|levels?|values?|parameters?|inputs?|multiples?)")
#: a universal word, then a list of category nouns with nothing between them but commas, "and", "the" or a count word
_BLANKET = re.compile(rf"\b(?:every|all(?:\s+the)?|each)\s+(?P<list>{_BLANKET_NOUN}(?:\s*(?:,|\band\b|\bthe\b|\btwo\b|"
                      rf"\bthree\b|\bfour\b|\bboth\b)\s*{_BLANKET_NOUN})*)\b", re.I)
_BLANKET_SAID = re.compile(r"\b(?:(?:is|are)\s+(?:a\s+|all\s+)?settings?|(?:is|are)\s+(?:all\s+)?in\s+the\s+settings|"
                           r"can\s+(?:all\s+)?be\s+(?:changed|adjusted|edited|set)|"
                           r"(?:is|are)\s+(?:all\s+)?(?:adjustable|changeable|editable))\b", re.I)
#: "every number you named": the member's own numbers, which `door_lints.hardcoded_asked` already checks
_BLANKET_MINE = re.compile(r"\b(?:you|your)\b", re.I)
_BLANKET_NOT = re.compile(r"\b(?:not|never|would|could|if|unless)\b|n't\b", re.I)
_FIX_CMP = re.compile(r"(?<![=!<>])(>=|<=|>|<)(?![=<>])")
#: the number alone on its side (`x > 60`), never a term of a sum or a product (`pos >= 100 - q`, `dep > 2 * max`)
_FIX_NUM_RIGHT = re.compile(r"\s*\(?\s*(-?\d+(?:\.\d+)?)(?![\w.])(?!\s*[-+*/%])")
_FIX_NUM_LEFT = re.compile(r"(?<![\w.$])(?<![-+*/%]\s)(?<![-+*/%])(-?\d+(?:\.\d+)?)\s*\)?\s*$")
#: an operand that counts or indexes (a list's length, a bar index, a counter) is a structure test, not a cut-off
_FIX_COUNTS = re.compile(r"\.length\b|\b(?:index|count|cnt|idx|n|i|j|k|bars|age|since|len|size|input)\b|"
                         r"(?-i:[a-z0-9](?:Count|Cnt|Idx|Len|Bars|Age|Since)\b)", re.I)
#: ...and a local set from one (`m = bar.index - start.index + 1`)
_FIX_COUNTED = re.compile(r"\.length\b|\bindex\b|\bcount\b")
#: a test on the clock or on the gap between bars (which timeframe the chart is) is not a cut-off a member tunes
_FIX_TIME = re.compile(r"\bbar\s*\.\s*(?:time|tf)\b|\btime\w*|864e5|8\.64e7|86400|3600|60000|\bgap\w*|\bminutes?\b|"
                       r"\bmins?\b|\btimeframe|\btf\b|\b(?:1440|10080|43200|390)\b|\bhours?\b|\bdow\b|\bsession|\bdays?\b",
                       re.I)
#: a test that formats a colour or text (a hex digit's padding, an opacity) is not a cut-off either
_FIX_FORMAT = re.compile(r"toString\s*\(\s*16|padStart|\b255\b|\bhex\w*|\balpha\b|\bopacity\b|\btransp\w*", re.I)
#: a small whole number tested against the program's own state (`s.stage >= 2`) is a step of a state machine
_FIX_STEP_MAX = 5
_FIX_ALIAS = re.compile(r"(?<![\w$.])([A-Za-z_$][\w$]*)\s*=(?![=>])\s*([^;\n,]+)")


def blanket_settings_on() -> bool:
    try:
        import os                                      # noqa: PLC0415
        return (os.environ.get(BLANKET_SETTINGS_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def _fix_body(source: str) -> str:
    m = re.search(r"\bcompute\s*\(", source)
    body = re.sub(r"/\*.*?\*/|//[^\n]*", " ", source[m.start():] if m else "", flags=re.S)
    return re.sub(r"`(?:\\.|[^`\\])*`|'(?:\\.|[^'\\\n])*'|\"(?:\\.|[^\"\\\n])*\"", "''", body)


def _operand(text: str, backward: bool) -> str:
    """The operand beside a comparison, to the nearest delimiter at its own depth of brackets."""
    seq = range(len(text) - 1, -1, -1) if backward else range(len(text))
    opens, closes = ("(", ")") if not backward else (")", "(")
    depth, stop = 0, (0 if backward else len(text))
    for i in seq:
        c = text[i]
        if c == opens:
            depth += 1
        elif c == closes:
            if depth == 0:
                stop = i + 1 if backward else i
                break
            depth -= 1
        elif depth == 0 and c in ",;?:{}=!&|\n":
            stop = i + 1 if backward else i
            break
    return text[stop:] if backward else text[:stop]


def _expanded(expr: str, aliases: Mapping[str, str], depth: int = 2) -> str:
    if depth <= 0:
        return expr
    return " ".join([expr] + [_expanded(aliases[n], aliases, depth - 1)
                              for n in re.findall(r"[A-Za-z_$][\w$]*", expr) if n in aliases])


def fixed_cutoffs(source: Any) -> List[str]:
    """The bare numbers a JavaScript program's compute compares a value with (`rsi >= 60`, `1 > ratio`), as written, in
    order: never 0 or -1 (a sign or a not-found test), a loop's bounds, a count or an index, or a test on the clock or
    the timeframe. [] on any failure."""
    out: List[str] = []
    for num, _where in _fixed_cutoff_sites(source):
        if num not in out:
            out.append(num)
    return out


def _fixed_cutoff_sites(source: Any) -> List[Tuple[str, str]]:
    """`fixed_cutoffs` with the code around each comparison. [] on any failure."""
    try:
        if not isinstance(source, str):
            return []
        body = _fix_body(source)
        aliases: Dict[str, str] = {}
        for a in _FIX_ALIAS.finditer(body):
            aliases.setdefault(a.group(1), a.group(2))
        loops = [(m.start(), m.end()) for m in re.finditer(r"\bfor\s*\([^)]*\)", body)]
        out: List[Tuple[str, str]] = []
        for m in _FIX_CMP.finditer(body):
            if any(a <= m.start() < b for a, b in loops):
                continue
            right, left = body[m.end():m.end() + 80], body[max(0, m.start() - 80):m.start()]
            num = _FIX_NUM_RIGHT.match(right)
            if num:
                other = _operand(left, backward=True)
            else:
                num = _FIX_NUM_LEFT.search(left)
                other = _operand(right, backward=False) if num else ""
            if not num or not re.search(r"[A-Za-z_$]", other) or _FIX_COUNTS.search(other):
                continue
            v = float(num.group(1))
            if v in (0.0, -1.0):
                continue
            # its own statement (a minified program is one line)
            start = max(body.rfind(c, 0, m.start()) for c in ";{}\n") + 1
            ends = [e for e in (body.find(c, m.end()) for c in ";{}\n") if e >= 0]
            line, wide = body[start:min(ends) if ends else len(body)], _expanded(other, aliases)
            if any(p.search(line) or p.search(wide) for p in (_FIX_TIME, _FIX_FORMAT)) or _FIX_COUNTED.search(wide):
                continue
            root = re.match(r"\s*\(?\s*([A-Za-z_$][\w$]*)\s*\.", other)
            if (v.is_integer() and v <= _FIX_STEP_MAX and root
                    and re.search(r"\bbar\s*\.\s*state\b", root.group(1) + " " + aliases.get(root.group(1), ""))):
                continue
            out.append((num.group(1), body[max(0, m.start() - 40):m.end() + 12]))
        return out
    except Exception:                                  # noqa: BLE001
        return []


def fixed_lengths(source: Any) -> List[str]:
    """The bare lengths `door_lints.hardcoded_lengths` finds (`bar.ta.rsi('close', 14)` gives "14"). [] on any failure."""
    try:
        from api.services import door_lints            # noqa: PLC0415
        out: List[str] = []
        for call in door_lints.hardcoded_lengths("js", source):
            m = door_lints._HARD_CALL.search(call.strip("`"))
            at = door_lints._LEN_AT.get(m.group("fn")) if m else None
            args = [a.strip() for a in m.group("args").split(",")] if m else []
            if at is not None and len(args) > at and args[at] not in out:
                out.append(args[at])
        return out
    except Exception:                                  # noqa: BLE001
        return []


def blanket_settings_claims(reply: Any) -> List[Dict[str, Any]]:
    """Each sentence of ``reply`` that says every length, threshold or number is a setting: ``{"sentence", "start",
    "end", "kinds"}`` (``kinds`` of "cutoff" / "length"; ``start``..``end`` the claim's own clause). [] on any failure."""
    try:
        if not isinstance(reply, str):
            return []
        out: List[Dict[str, Any]] = []
        for sentence in _sentences(reply):
            s = sentence.strip()
            if s.endswith("?"):
                continue
            for m in _BLANKET.finditer(s):
                said = _BLANKET_SAID.search(s, m.end(), min(len(s), m.end() + 120))
                between = s[m.end():said.start()] if said else ""
                if (not said or re.search(r"[,;:]|\b(?:is|are|was|were)\b", between) or _BLANKET_MINE.search(between)
                        or _BLANKET_NOT.search(re.split(r"[;,:]\s", s[:m.start()])[-1] + between)):
                    continue
                kinds = {k for k, pat in (("cutoff", _BLANKET_NUM), ("length", _BLANKET_LEN))
                         if re.search(rf"\b{pat}\b", m.group("list"), re.I)}
                if not kinds:
                    continue
                stop = re.search(r"[,;]\s|[.!]?$", s[said.end():])
                out.append({"sentence": s, "start": m.start(), "end": said.end() + stop.start(), "kinds": kinds})
                break
        return out
    except Exception:                                  # noqa: BLE001
        return []


def _without_clause(sentence: str, start: int, end: int) -> str:
    """``sentence`` without the clause ``start``..``end``: a clause after ", and" / "; " / " and " (or opening the
    sentence) goes alone; a claim inside a list takes the whole sentence ("")."""
    head, tail = sentence[:start], sentence[end:]
    tail_s = tail.strip()
    joiner = re.search(r"(?:,\s*and|;|\band)\s*$", head)
    if not head.strip():
        rest = re.sub(r"^[,;]\s*(?:and\s+)?", "", tail_s).strip()
        rest = "" if re.fullmatch(r"[.!]?", rest) else rest
        return (rest[:1].upper() + rest[1:]) if rest else ""
    if not joiner:
        return ""
    kept = head[:joiner.start()].rstrip(" ,;")
    if re.fullmatch(r"[.!]?", tail_s):
        return kept + (tail_s or ".")
    return kept + tail


def _numbers_said(nums: List[str]) -> str:
    return nums[0] if len(nums) == 1 else ", ".join(nums[:-1]) + " and " + nums[-1]


def fixed_numbers_line(cutoffs: List[str], lengths: List[str]) -> str:
    """`FIXED_NUMBERS_LINE` for these cut-offs and lengths (`FIXED_NUMBERS_MAX` in all), or "" for none."""
    cutoffs = list(cutoffs)[:FIXED_NUMBERS_MAX]
    lengths = [n for n in lengths if n not in cutoffs][:FIXED_NUMBERS_MAX - len(cutoffs)]
    parts = ([("the cut-off at " if len(cutoffs) == 1 else "the cut-offs at ") + _numbers_said(cutoffs)] if cutoffs else [])
    parts += [("the length " if len(lengths) == 1 else "the lengths ") + _numbers_said(lengths)] if lengths else []
    if not parts:
        return ""
    many = len(cutoffs) + len(lengths) > 1
    return FIXED_NUMBERS_LINE.format(what=" and ".join(parts), verb="are" if many else "is")


def blanket_settings_cut(reply: Any, source: Any, trace: Any = None) -> Any:
    """⭐⭐ ``reply`` with each blanket "every threshold / length is a setting" claim that the program contradicts taken
    out (`blanket_settings_claims` against `fixed_cutoffs` / `fixed_lengths`), and `FIXED_NUMBERS_LINE` naming the fixed
    numbers (four at most) after it. ``trace["blanket_settings_cut"]`` when it changed. ``reply`` as given when switched
    off, for no claim, or on any failure."""
    try:
        if not blanket_settings_on() or not isinstance(reply, str) or not isinstance(source, str):
            return reply
        claims = blanket_settings_claims(reply)
        if not claims:
            return reply
        cut, lens = fixed_cutoffs(source), fixed_lengths(source)
        out, cuts, lengths = reply, [], []
        for c in claims:
            mine = (cut if "cutoff" in c["kinds"] else [], lens if "length" in c["kinds"] else [])
            if not (mine[0] or mine[1]) or c["sentence"] not in out:
                continue
            cuts += [n for n in mine[0] if n not in cuts]
            lengths += [n for n in mine[1] if n not in lengths]
            out = out.replace(c["sentence"], _without_clause(c["sentence"], c["start"], c["end"]), 1)
        if out == reply:
            return reply
        # a number the reply already says is fixed is not said twice
        told = " ".join(x for x in _sentences(out) if _TOLD_FIXED.search(x))
        new = lambda nums: [n for n in nums if not re.search(rf"(?<![\w.]){re.escape(n)}(?![\w]|\.\d)", told)]  # noqa: E731
        line = fixed_numbers_line(new(cuts), new(lengths))
        out = re.sub(r"[ \t]{2,}", " ", out).strip()
        out = f"{out} {line}".strip() if line else out
        if isinstance(trace, dict):
            trace["blanket_settings_cut"] = True
        return out
    except Exception:                                  # noqa: BLE001
        return reply
