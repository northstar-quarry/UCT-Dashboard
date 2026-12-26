"""(2026-12-26) A COLOUR WORD IN A JAVASCRIPT REPLY IS A COLOUR THE PROGRAM DRAWS, AND A DRAWN COLOUR IS NEVER "FIXED".

`reply_claims.corrected` reads colour words only against a program that names its colours in words: it stops at the
first hex. Every JavaScript build writes hex, so its reply's colour words were never read. Two wrong facts reached
members that way: a colour word no colour of the program is ("three blue boxes" over boxes drawn only in amber; "a
lime triangle" over a teal one), and a clause saying an output's colour "cannot" be changed (picture-P015: "The
triangle colour cannot."; capability-N028: "every colour except the orange signal line can be changed") when the
indicator's settings list a colour swatch for every colour a member script's plot is drawn in
(`ChartSettingsIndicators.drawnEntriesOf`, `drawnColours.coloursOfPlot`).

What this does, with no model call, after the writer's reply is checked and before the door's own lines:

  1. A colour word said as an adjective of something drawn ("a lime triangle", "blue boxes") that is FAIR for no colour
     the program writes is replaced by the family of the colour it draws (`chart_key.family`) when that is one family,
     else the word goes and the sentence stays ("a triangle"). FAIR is generous at family borders, as a member names a
     colour on a chart: a word is fair for a colour when it is one of the words `chart_key.FAIR_WORDS` allows for the
     colour's family (teal #26a69a is "teal" or "green"), or its hue is within ``HUE_SLACK`` degrees of the colour's
     (`door_check._hue`), or both are hueless (grey, white, black, silver). A program whose colours are built in code
     (``rgb()``, a hex put together from parts) is not read at all.
  2. The same for the one marker output a program draws: a colour word of a triangle, arrow or marker the program
     draws in exactly one marker output, in colours read for certain, is that marker's colour.
  3. A sentence or clause saying a drawn output's colour cannot be changed goes ("The triangle colour cannot."), and
     "every colour except the X can be changed" loses its "except the X".

Never touched: a question (an offer), a colour inside quotes or in capitals (a label's own text), a colour word that
is not an adjective of a drawn thing ("in the red", "green bars" for up candles, "red while it falls"), a word with a
negation before it in its clause (`reply_claims._said`), and UCT's own lines (`reply_claims.DOOR_LINE`).

Kill switch: ``DOOR_REPLY_COLOURS=off`` (the reply as written). Route tags (`definition_conversation.JS_STEP_FLAGS`):
``reply_colour_words`` (how many colour words were changed or dropped) and ``reply_colour_fixed_cut`` (how many
"cannot be changed" clauses went). ⛔ NEVER RAISES (the reply as it came).
"""
from __future__ import annotations

import os
import re
from typing import Any, Dict, Iterable, List, Optional, Tuple

ENV = "DOOR_REPLY_COLOURS"
#: the trace keys (counts) `definition_conversation.JS_STEP_FLAGS` names
WORDS_KEY = "reply_colour_words"
FIXED_KEY = "reply_colour_fixed_cut"
#: how far (degrees of hue) a colour word may be from the colour it names and still be fair: green (120) for a teal
#: (#26a69a, 174) is fair; red (0) for that teal, or lime (100) for it, is not
HUE_SLACK = 60

_WORDS = ("red", "green", "blue", "orange", "yellow", "purple", "teal", "aqua", "cyan", "pink", "magenta", "grey",
          "gray", "white", "black", "violet", "lime", "maroon", "navy", "gold", "brown", "silver", "fuchsia", "olive",
          "turquoise", "lavender")
#: a word `door_check._hue` does not know, as the word it does
_HUE_AS = {"gold": "yellow", "violet": "purple", "lavender": "purple", "turquoise": "aqua", "brown": "orange"}
_HUELESS = {"grey", "gray", "white", "black", "silver"}
_COLOUR = r"(?P<word>" + "|".join(_WORDS) + r")"
#: words that may stand between a colour and the thing it colours ("a lime dashed line", "deep red shading")
_BETWEEN = (r"(?:(?:dashed|dotted|solid|thick|thicker|thin|bold|small|large|tiny|big|up|down|upward|downward|"
            r"horizontal|vertical|shaded|filled|hollow|translucent|faint|pale|light|dark|bright|deep|soft|"
            r"see-through|step|stepped|trend|signal|[a-z]+-[a-z]+)\s+){0,2}")
#: the drawn things a colour word may be an adjective of; ``mark`` are the marker outputs (`_marker_colours`)
_MARK = r"triangles?|arrows?|markers?|diamonds?|squares?|crosses|stars?|flags?"
_DRAWN = (r"(?:(?P<mark>" + _MARK + r")|lines?|segments?|dots?|circles?|labels?|box(?:es)?|zones?|bands?|fills?|"
          r"shading|background|histograms?|columns?|levels?|areas?|clouds?|ribbons?|tags?|bubbles?)")
_PHRASE = re.compile(r"\b" + _COLOUR + r"\s+" + _BETWEEN + _DRAWN + r"\b", re.I)
#: a program whose colours are made in code: its colours cannot be read off the text
_BUILT_COLOUR = re.compile(r"rgba?\s*\(|hsla?\s*\(|toString\(\s*16|['\"`]#['\"`]\s*\+|`#\$\{|padStart", re.I)
_HEX = re.compile(r"#[0-9a-fA-F]{8}\b|#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b")
_NAMED = re.compile(r"['\"`](" + "|".join(_WORDS) + r")['\"`]", re.I)

#: "The triangle colour cannot." / "the signal line's colour cannot be changed" / "the colour of the dots is fixed"
_CANNOT = re.compile(
    r"(?P<what>(?:\b(?:the|its|their)\s+)?[\w%' -]{1,40}?)\s+colou?rs?\s+(?:cannot|can't|can not|is not|isn't|are not|"
    r"aren't)\s*(?:be\s+changed|be\s+set|be\s+adjusted|changeable|adjustable|a\s+setting|in\s+the\s+settings)?\s*$"
    r"|\bcolou?rs?\s+of\s+(?P<what2>(?:the\s+)?[\w%' -]{1,40}?)\s+(?:cannot|can't|can not)\s+be\s+changed\s*$"
    r"|(?P<what3>(?:\b(?:the|its)\s+)?[\w%' -]{1,40}?)(?:'s)?\s+colou?rs?\s+(?:is|are)\s+(?:fixed|hard-?coded)\s*$",
    re.I)
#: "every colour except the orange signal line can be changed": the exception goes
_EXCEPT = re.compile(r"\b(?P<all>every|each|all(?:\s+the)?)\s+(?P<noun>colou?rs?)\s+except(?:\s+for)?\s+(?:the\s+|its\s+)?"
                     r"(?P<what>[^,;.]{1,60}?)\s+(?=(?:can|are|is)\b)", re.I)
_KIND_WORDS = {"marker": r"triangles?|arrows?|markers?|diamonds?|squares?|crosses|dots?|circles?",
               "arrow": r"arrows?", "line": r"lines?|averages?|ema|sma|signal", "step": r"lines?|steps?",
               "histogram": r"histograms?|columns?|bars?", "background": r"background|shading",
               "fill": r"fills?|bands?|clouds?|ribbons?|shading", "area": r"areas?|fills?", "hline": r"lines?|levels?|guides?"}


def on() -> bool:
    return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


# ── which colour words are fair for which colours ──────────────────────────────────────────────────────────────────

def fair(word: str, colour: str) -> bool:
    """Is ``word`` a fair name for ``colour`` (a hex, or a colour word the program wrote), generous at family borders?"""
    from api.services import chart_key, door_check     # noqa: PLC0415 -- they import half the door
    w = word.strip().lower()
    c = colour.strip().lower()
    if w == c or (w in _HUELESS and c in _HUELESS):
        return True
    fam = chart_key.family(c) if c.startswith("#") else ""
    if fam and w in chart_key.FAIR_WORDS.get(fam, (fam,)):
        return True
    a, b = door_check._hue(_HUE_AS.get(w, w)), door_check._hue(c)
    if a is None or b is None:
        return False
    if a[1] == 0.0 or b[1] == 0.0:
        return a[1] == b[1]
    diff = abs(a[0] - b[0]) % 360
    return min(diff, 360 - diff) <= HUE_SLACK


def _drawn_colours(code: str) -> List[str]:
    """Every colour the program writes: its hex colours that are not fully clear, and the colour words in its strings."""
    out = [h for h in _HEX.findall(code) if not (len(h) == 9 and h[7:].lower() == "00")]
    return out + [m.lower() for m in _NAMED.findall(code)]


def _family(colours: Iterable[str]) -> str:
    """The one family of the colours with a hue (the hueless ones left out when any has a hue), or ''."""
    from api.services import chart_key                 # noqa: PLC0415
    fams = {chart_key.family(c) if c.startswith("#") else c for c in colours}
    fams.discard("")
    hued = {f for f in fams if f not in ("grey", "white", "black")}
    fams = hued or fams
    return next(iter(fams)) if len(fams) == 1 else ""


def _marker_colours(source: str) -> Optional[List[str]]:
    """The colours of the program's ONE visible marker output, read for certain (`chart_key`), or None: no marker, two
    or more, a label or drawn shape that could be the marker said, or a colour the reading cannot settle."""
    from api.services import chart_key                 # noqa: PLC0415
    if re.search(r"\bbar\.(?:label|polyline)\s*\(", source):
        return None
    program = chart_key._Program(source)
    marks = [o for o in program.outputs if o["type"] in ("marker", "arrow") and not o["hidden"]]
    if len(marks) != 1:
        return None
    o = marks[0]
    if o["type"] == "arrow":
        return None
    leaves = program.output(o["key"])
    if chart_key._PLAIN in leaves:
        leaves = leaves + ([o["colour"]] if o["colour"] else [chart_key._UNSURE])
    if chart_key._UNSURE in leaves or chart_key._MAYBE_HIDDEN in leaves:
        return None
    colours = [x for x in leaves if x not in (chart_key._CLEAR, chart_key._PLAIN)]
    if not colours or any(chart_key._rgba(c) is None and c.lower() not in _WORDS for c in colours):
        return None
    return colours


# ── 1 and 2: the colour words ──────────────────────────────────────────────────────────────────────────────────────

def _quoted(sentence: str, at: int) -> bool:
    """Is ``at`` inside a quoted span of ``sentence`` (a label's own text)?"""
    before = sentence[:at]
    return before.count('"') % 2 == 1 or len(re.findall(r"[\u201c]", before)) > len(re.findall(r"[\u201d]", before))


def _word_edits(sentence: str, colours: List[str], marker: Optional[List[str]]) -> List[Tuple[int, int, str]]:
    """``[(start, end, words)]`` for each colour adjective in ``sentence`` the program's colours do not bear out."""
    from api.services import reply_claims              # noqa: PLC0415
    edits: List[Tuple[int, int, str]] = []
    for m in _PHRASE.finditer(sentence):
        word = m.group("word")
        if word.isupper() and len(word) > 1 or _quoted(sentence, m.start()) or not reply_claims._said(sentence, m.start()):
            continue
        own = marker if (m.group("mark") and marker) else None
        if any(fair(word, c) for c in (own or colours)):
            continue
        family = _family(own or colours)
        a, b = m.start("word"), m.end("word")
        if family:
            new = family.capitalize() if word[:1].isupper() else family
            edits.append((a, b, new))
            continue
        b += 1                                          # the word and the space after it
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


# ── 3: "cannot be changed" ─────────────────────────────────────────────────────────────────────────────────────────

def _names_drawn(what: str, source: str) -> bool:
    """Does ``what`` ("triangle", "the orange signal line", "Signal") name an output the program draws?"""
    from api.services import chart_key                 # noqa: PLC0415
    w = what.strip().lower()
    if not w:
        return False
    program = chart_key._Program(source)
    for o in program.outputs:
        if o["hidden"] or o["type"] in ("value", "barcolor"):
            continue
        label = o["label"].lower()
        if label and (label in w or re.search(r"\b" + re.escape(label) + r"\b", w)):
            return True
        kind = _KIND_WORDS.get(o["type"])
        if kind and re.search(r"\b(?:" + kind + r")\b", w):
            return True
    return False


def _fixed_cuts(text: str, source: str) -> Tuple[str, int]:
    """``text`` with each clause saying a drawn output's colour cannot be changed cut, and how many went."""
    from api.services import reply_claims, reply_voice  # noqa: PLC0415
    out: List[str] = []
    cut = 0
    for sentence in reply_voice.sentences(text):
        s = sentence.strip()
        if not s or s.endswith("?") or reply_claims.DOOR_LINE.search(s):
            out.append(s)
            continue
        m = _EXCEPT.search(s)
        if m and _names_drawn(m.group("what"), source):
            s = s[:m.start()] + f"{m.group('all')} {m.group('noun')} " + s[m.end():]
            cut += 1
        body = s.rstrip(".! ")
        clauses = re.split(r"(;\s+|,\s+(?:but|and|while|though)\s+)", body)
        kept: List[str] = []
        for i in range(0, len(clauses), 2):
            clause = clauses[i]
            c = _CANNOT.search(clause)
            what = c and (c.group("what") or c.group("what2") or c.group("what3") or "")
            if c and c.start() == 0 and _names_drawn(what, source):
                cut += 1
                continue
            kept.append((clauses[i - 1] if i and kept else "") + clause)
        if len(kept) == (len(clauses) + 1) // 2:
            out.append(s)                               # nothing cut here: the sentence as it was
            continue
        if not kept:
            continue
        joined = "".join(kept).strip()
        out.append(joined[:1].upper() + joined[1:] + (s[len(body):] or "."))
    return " ".join(x for x in out if x), cut


# ── the step ───────────────────────────────────────────────────────────────────────────────────────────────────────

def mended(reply: Any, source: Any, trace: Optional[Dict[str, Any]] = None) -> Any:
    """``reply`` with its colour words made the colours ``source`` draws, and its "cannot be changed" colour clauses
    cut (the module's note). ``trace`` (the turn's ``trace["js"]``) gets the counts. Never raises (the reply as given)."""
    if not on() or not isinstance(reply, str) or not isinstance(source, str) or not reply.strip() or not source.strip():
        return reply
    try:
        from api.services import chart_key, reply_claims, reply_voice   # noqa: PLC0415
        code = chart_key._no_comments(source)
        text, changed = reply, 0
        colours = [] if _BUILT_COLOUR.search(code) else _drawn_colours(code)
        if colours:
            marker = _marker_colours(code)
            out: List[str] = []
            for sentence in reply_voice.sentences(reply):
                s = sentence.strip()
                if s and not s.endswith("?") and not reply_claims.DOOR_LINE.search(s):
                    edits = _word_edits(s, colours, marker)
                    for a, b, words in sorted(edits, reverse=True):
                        s = (s[:a] + words + s[b:]).replace("  ", " ")
                    changed += len(edits)
                out.append(s)
            if changed:
                text = " ".join(x for x in out if x)
        text, cut = _fixed_cuts(text, code)
        if not (changed or cut):
            return reply
        if trace is not None:
            if changed:
                trace[WORDS_KEY] = changed
            if cut:
                trace[FIXED_KEY] = cut
        return text
    except Exception:                                   # noqa: BLE001 -- a wording step never fails a turn
        return reply
