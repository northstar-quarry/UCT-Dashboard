# -*- coding: utf-8 -*-
"""⭐⭐ (2026-12-21, every saved rig follow-up replayed through `definition_conversation.carried_intent`: 635 of 7,747
follow-ups sent with a working script were read as a NEW indicator, 28 distinct messages, and 25 of the 28 plainly change
the script on screen) A FOLLOW-UP THAT CHANGES THE INDICATOR ON SCREEN STAYS AN EDIT.

Read as new, the working script is dropped and written again from the conversation: the colours, settings and outputs
the member did not name come back different. The misreads fall into a few shapes, each read here by one precise rule:

  * `without_part_phrases`: words `_NEW_CUE` took for "a new indicator" that name a part, in a sentence that opens by
    adding or that a rule below reads as an edit ("move that into a separate pane", "add a second condition", "add a
    second one at 40"); and, ONLY in a sentence a rule below reads as an edit, a moment of price ("a new 30 bar high":
    a first ask that marks "a new 52-week high" after another script stays new).
  * `plainly_an_edit`, read before the whole-request rule (a long sentence that does not open on "it" is its own request):
      - `makes_the`: "make the stop distance 1.25%": "make the ..." acts on something that is there ("make a ..." builds);
      - `verb_that`: "move that into a pane below": "that" as the verb's object;
      - `own_word`: the opening verb's object is a word of the script's OWN vocabulary that is not a word of every chart
        ("colour ADL blue above its mean", "default the anchor to ..."); after a verb that also builds ("show",
        "plot", "draw") only "the <a word of the script's NAME>" ("show the range name in a label"), never a bare
        word ("show RSI on daily, weekly and monthly" beside an RSI script is its own request);
      - `own_label`: a sentence that opens with a change and says back, as written, a short label the script itself
        declares ("tint between P2 and Q2", "put a 10 week mean on the RS line");
      - `too`: a sentence that ends "too", or opens by judging what is on screen ("too busy. ...");
      - `show_as`: "show as a share of the mean": a new look for what is drawn, with no object of its own;
      - `everything`: "round everything to 2 decimals".

Never an edit here: words that ask for an indicator by that word ("a separate RSI indicator"); the caller keeps its own
earlier reads (`_NEW_CUE`, `_RECREATES`) and a built-in asked for by name. Kill switch: ``DOOR_FOLLOWUP_EDITS=off``.
Pure functions over text; ⛔ NEVER RAISES.
"""
from __future__ import annotations

import os
import re
from typing import Any, Iterable, Optional

ENV = "DOOR_FOLLOWUP_EDITS"

_LEAD = r"^\W*(?:please\s+|now\s+|ok(?:ay)?[,\s]+|and\s+|also\s+|but\s+|then\s+|just\s+|can\s+you\s+|could\s+you\s+)*"

#: a moment of price or a stretch of time, said after "a new": never an indicator
_PRICE_MOMENT = (r"(?:highs?|lows?|closes?|peaks?|troughs?|tops?|bottoms?|records?|extremes?|bars?|candles?|sessions?|"
                 r"days?|weeks?|months?|quarters?|years?|swings?|pivots?|legs?|streaks?|cross(?:es|overs?|unders?)?|"
                 r"breakouts?|breakdowns?|uptrends?|downtrends?)")
#: "a new 30 bar high", "a new 26 week high", "a new all-time low", "a new week"
_A_NEW_MOMENT = re.compile(r"\ba\s+new\s+(?:[\w%.-]+\s+){0,3}?" + _PRICE_MOMENT + r"\b", re.I)
#: "a separate pane", "a second condition", "another new table": one more PART of the script on screen
_ONE_MORE_PART = re.compile(
    r"\b(?:a|another|one\s+more)\s+(?:new|separate|different|second)\s+(?:panes?|panels?|sub-?panes?|windows?|"
    r"conditions?|rules?|thresholds?|tables?|histograms?|signals?|versions?)\b", re.I)
#: "add a second one at 40", "and a second one when it drops under 30": one more of what is there
_ADDS_A_SECOND_ONE = re.compile(_LEAD + r"(?:(?:add|put|include|draw|plot)\s+)?a\s+second\s+one\b", re.I)
_ADDS_OPENER = re.compile(r"^\W*(?:please\s+|now\s+|ok(?:ay)?[,\s]+|then\s+|just\s+|can\s+you\s+|could\s+you\s+)*"
                          r"(?:and|also|but|plus|add|put|include)\b", re.I)
#: an indicator asked for by that word: nothing here reads it as an edit
_AN_INDICATOR = re.compile(r"\ban?\s+(?:[\w%/.-]+\s+){0,4}?(?:indicator|study|oscillator|strategy|script)\b", re.I)

#: "make the ...", "make both ...": a definite thing, so one that is there
_MAKES_THE = re.compile(_LEAD + r"make\s+(?:the|its|both|each|every|all\s+(?:the|of\s+the)|those|these)\s+\S", re.I)
#: "move that into ...", "put that on ...": "that" right after the verb, followed by where or how (never "days that ...")
_VERB_THAT = re.compile(_LEAD + r"[a-z]+\s+that\s+(?:in|into|on|onto|to|as|at|under|above|below|over|up|down|back|out|"
                                r"off|by|a\s+(?:bit|little|lot)|instead|too|\d)\b", re.I)
#: the verbs that open a change, a mark or a drawing (the object slot follows)
_OPEN_VERB = re.compile(
    _LEAD + r"(?:change|make|set|use|increase|decrease|raise|lower|bump|reduce|switch|swap|turn|rename|recolou?r|colou?r|"
            r"move|shift|remove|delete|drop|hide|unhide|thicken|thin|widen|narrow|smooth|fix|tweak|adjust|update|replace|"
            r"edit|modify|double|halve|extend|shorten|lengthen|flip|invert|reverse|add|include|put|label|mark|highlight|"
            r"shade|tint|fill|count|flag|show|plot|draw|display|default|round|format|scale|keep|leave|start|end)\b", re.I)
#: ...of which these as often ask for something of its own
_ALSO_BUILDS = re.compile(r"\b(?:show|plot|draw|display|make|add|include|put|use|count|flag|mark|label|highlight)\W*$",
                          re.I)
#: words between the verb and its object that are not the object
_FILLER = frozenset("just only all both the its each every my that this those these".split())
#: where the object slot ends
_SLOT_END = frozenset("""a an some one two three four five six several many when whenever where if once while with
as in on at to into from by for of and or but so than
above below over under between through across after before until unless since is are was be green red blue orange
yellow purple white black grey gray pink teal lime""".split())
#: words of every chart and every script: saying one points at nothing
GENERIC = frozenset("""price prices close closes open opens high highs low lows volume volumes bar bars candle candles
day days daily week weeks weekly month months monthly quarter quarters year years yearly session sessions time times
today yesterday intraday average averages avg mean median level levels line lines value values signal signals
percent percentage pct number numbers chart charts stock stocks symbol symbols ticker tickers market markets index
up down above below over under cross crosses crossover buy sell long short entry entries exit exits trade trades
trend trends move moves gap gaps length period periods lookback source colour color colours colors label labels
marker markers mark marks arrow arrows dot dots shape shapes text title name names table tables pane panes
background fill fills band bands plot plots histogram column columns width style size alert alerts setting
settings input inputs output outputs default defaults show hide new old first last next previous big small
upper lower top bottom left right middle mid one two three all any each every the and for not""".split())
#: a short label a script declares: a letter and a digit ("P2", "R1"), or two capitals ("RS")
_LABEL = re.compile(r"(?<![\w.%$-])([A-Za-z]\d|[A-Z]{2})(?![\w%-])")
#: two capitals that are words of the language, never a label
_NOT_A_LABEL = frozenset("OK US AM PM IF OR ON IN AT TO OF IS IT AS BY NO SO UP DO GO MY WE ME AN BE".split())
_ENDS_TOO = re.compile(r"\btoo\W*$", re.I)
#: "too busy.", "still too crowded,", "it's too slow -": a judgement of what is on screen, then what to do about it
_JUDGES_IT = re.compile(r"^\W*(?:(?:it|that|this)(?:'s|\s+is|\s+looks|\s+feels)?\s+|still\s+|way\s+|far\s+)*too\s+"
                        r"[a-z]+\s*[.,;:!-]", re.I)
_SHOW_AS = re.compile(_LEAD + r"(?:show|display|plot|draw)\s+(?:(?:it|them|this|these|those)\s+)?as\b", re.I)
_EVERYTHING = re.compile(r"\s+(?:everything|all\s+of\s+(?:it|them)|them\s+all)\b", re.I)


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                              # noqa: BLE001
        return True


def _singular(word: str) -> str:
    if len(word) > 4 and word.endswith("ies"):
        return word[:-3] + "y"
    if len(word) > 3 and word.endswith("s") and not word.endswith("ss"):
        return word[:-1]
    return word


def without_part_phrases(words: Any, edits: bool = False) -> Any:
    """``words`` with each phrase blanked that says "new", "separate" or "second" of a PART of the script ("a separate
    pane", "a second condition", "a second one"), in a sentence that opens by adding ("add", "and", "also", "put") or
    when ``edits`` (the words are plainly an edit by `plainly_an_edit`); and, only when ``edits``, of a moment of price
    ("a new 30 bar high"). The caller's new-indicator cue then reads only what is left. The words unchanged when they
    ask for an indicator by that word, when the switch is off, or when they are not text. Never raises."""
    try:
        if not isinstance(words, str) or not on() or _AN_INDICATOR.search(words):
            return words
        out = _A_NEW_MOMENT.sub(" ", words) if edits else words
        if edits or _ADDS_OPENER.match(words):
            out = _ADDS_A_SECOND_ONE.sub(" ", _ONE_MORE_PART.sub(" ", out))
        return out
    except Exception:                              # noqa: BLE001
        return words


def _own(word: str, vocabulary: frozenset) -> bool:
    w = _singular(word.lower().strip("'"))
    return len(w) > 2 and w in vocabulary and w not in GENERIC and word.lower() not in GENERIC


def _object_is_its_own(words: str, vocabulary: frozenset, names: frozenset) -> bool:
    """Is the opening verb's object one of the script's own words: the first words after the verb, up to where the
    sentence turns to a condition, a place or a colour ("colour ADL blue ...", "tag just the anchor sessions with")?
    After a verb that also builds, only a word of the script's NAME that follows a pointing word ("show the range")."""
    m = _OPEN_VERB.match(words)
    if not m:
        return False
    builds = bool(_ALSO_BUILDS.search(m.group(0)))
    seen, pointed = 0, False
    for token in re.findall(r"[A-Za-z][\w'-]*|\S", words[m.end():]):
        low = token.lower()
        if low in _FILLER:
            pointed = pointed or low not in ("just", "only")
            continue
        if low in _SLOT_END or not token[0].isalpha() or seen >= 3:
            return False
        if _own(token, names if builds else vocabulary) and (pointed or not builds):
            return True
        seen += 1
    return False


def _says_its_label(words: str, declared: str) -> bool:
    """A short label the script declares (in its name, or an input's or an output's title), said back as written."""
    held = {m.group(1).upper() for m in _LABEL.finditer(declared or "")}
    if not held:
        return False
    return any(m.group(1).upper() in held and m.group(1) not in _NOT_A_LABEL for m in _LABEL.finditer(words))


def plainly_an_edit(words: Any, vocabulary: Iterable[str] = (), declared: Any = "",
                    names: Iterable[str] = ()) -> Optional[str]:
    """The name of the rule by which these words plainly change the script on screen, or None. ``vocabulary`` is the
    script's own words (its name, titles, identifiers and keys, singular), ``names`` those of its name alone, and
    ``declared`` the text of its name and titles. None for words that ask for an indicator by that word, and with the
    switch off. Never raises (None)."""
    try:
        if not isinstance(words, str) or not words.strip() or not on() or _AN_INDICATOR.search(words):
            return None
        said = words.strip()
        own = frozenset(vocabulary or ())
        if _MAKES_THE.match(said):
            return "makes_the"
        if _VERB_THAT.match(said):
            return "verb_that"
        if _SHOW_AS.match(said):
            return "show_as"
        opens = _OPEN_VERB.match(said)
        if opens and _EVERYTHING.match(said[opens.end():]):
            return "everything"
        if _ENDS_TOO.search(said) or _JUDGES_IT.match(said):
            return "too"
        if own and _object_is_its_own(said, own, frozenset(names or ())):
            return "own_word"
        if isinstance(declared, str) and opens and _says_its_label(said, declared):
            return "own_label"
        return None
    except Exception:                              # noqa: BLE001
        return None
