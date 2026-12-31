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


# ---------------------------------------------------------------------------------------------------------------------
# ⭐⭐ (2026-12-22, the saved follow-ups replayed on master after the rules above: 25 of 2,876 sent with a working script
# were still read as NEW, 8 distinct messages, and the whole rewrites that remain are exactly those: "show the tally in a
# table in the corner" kept 40% and 47% of the script's lines) A FOLLOW-UP THAT REFERS TO WHAT IS THERE IS AN EDIT.
#
# The rules above read the WORDS. These read the words against what the conversation HOLDS: the program's own words
# (its name, titles, keys, identifiers and the strings it writes into tables and labels) and what the member asked for
# in the earlier turns. "New" keeps its positive signs with the caller (an indicator asked for by that word, a built-in
# by name, "a new ...", "start over") and every long request that points at nothing here.
#
#   * `it_opens`      "it flickers too much. A class must hold 5 days ...": a message that OPENS on "it" or "they" has
#                     nothing of its own for the word to stand for;
#   * `itself`        "show the reading itself ...": the opening verb's object "itself" is something that is there;
#   * `shows_it_in`   "show the tally in a table in the corner": a definite thing, shown or put INTO a table, a label, a
#                     pane, a legend or a corner, when the thing is a word of the program or of the earlier asks, or a
#                     word for what a program reads out (`_READ_OUT`);
#   * `its_own`       "round the shares down to the nearest 10": the opening verb's own object is "the / its / my /
#                     those <a word the program holds>" (a string it writes counts: the row is called "Shares"); a
#                     pointing word further on is not its object ("... one stopped at the anchor bar's low"), and
#                     a verb that also builds ("show", "plot", "add") takes a thing of its own;
#   * `counted_parts` "shade the gap between the two lines ...": "the two lines", "both bands", "those three levels";
#   * `the_one`       "I only need the weekly one in the end": "the <word> one" picks one of several that are there;
#   * `part_of_its_own` "put a small table top right with trades, win rate and net profit": one table, label or legend
#                     ADDED, whose words are at least two of the conversation's own.
#
# Kill switch for these alone: ``DOOR_FOLLOWUP_REFERS=off``.
REFERS_ENV = "DOOR_FOLLOWUP_REFERS"
_IT_OPENS = re.compile(_LEAD + r"(?:it|they)(?:'s|'re|\s+(?:is|are|was|were))?\s+(?!should\s+(?:show|plot|draw)\b)[a-z]", re.I)
#: "... the reading itself": said of the opening verb's own object (a list's "the low itself" is not)
_ITSELF = re.compile(r"\s+(?:(?:just|only|me)\s+)?(?:the|its|their|that|this|those|these)\s+(?:[\w%'-]+\s+){1,3}?"
                     r"(?:itself|themselves)\b", re.I)
_POINTER = r"(?:the|its|their|my|those|these|both(?:\s+the)?|all\s+(?:the|of\s+the))"
#: what a thing is shown IN: a display of a value, never a kind of plot ("as a line" builds one)
_CONTAINER = (r"(?:tables?|labels?|panes?|panels?|sub-?panes?|legend|corner|rows?|columns?|tooltips?|read-?outs?|"
              r"status\s+line|data\s+window)")
_SHOWS_IT_IN = re.compile(
    _LEAD + r"(?:show|display|put|move|list|print|write|place|give\s+me)\s+" + _POINTER + r"\s+((?:[\w%'-]+\s+){1,5}?)"
    r"(?:in|into|inside|on|onto|to)\s+(?:an?|the|its\s+own|their\s+own)\s+(?:[\w-]+\s+){0,2}?" + _CONTAINER + r"\b", re.I)
#: words for what a program reads out, whatever it calls it
_READ_OUT = frozenset("""tally reading result count stat statistic figure total score readout summary outcome
record streak""".split())
#: the opening verb's own object: the pointing word right after the verb, then at most two words before the thing
_POINTED = re.compile(r"\s+(?:(?:just|only|me)\s+)?" + _POINTER + r"\s+((?:[\w%'-]+\s+){0,2}?[A-Za-z][\w'-]*)", re.I)
_COUNTED_PARTS = re.compile(
    r"\b(?:(?:the|those|these|my)\s+(?:two|three|four|five|2|3|4|5)|both(?:\s+(?:the|of\s+the))?)\s+(?:[a-z-]+\s+)?"
    r"(?:lines?|bands?|averages?|levels?|markers?|arrows?|labels?|dots?|box(?:es)?|zones?|plots?|curves?|series|"
    r"channels?|tables?|panes?|signals?|histograms?|settings?|inputs?|stops?|targets?|columns?|rows?)\b", re.I)
_ADDS_A_PART = re.compile(
    _LEAD + r"(?:add|put|show|display|include|give\s+me|draw|place|make)\s+(?:me\s+)?an?\s+(?:[\w-]+\s+){0,3}?"
    r"(?:table|label|legend|panel|read-?out|tooltip|note|summary|row|column)\b", re.I)
#: "the weekly one", "that slower one": one of several things that are there
_THE_ONE = re.compile(r"\b(?:the|that|this)\s+(?!new\b|next\b|only\b|right\b|best\b)[a-z][\w-]*\s+one\b(?!\s+(?:of|that|which|from)\b)", re.I)
_STRING = re.compile(r"'((?:[^'\\\n]|\\.){1,80})'|\"((?:[^\"\\\n]|\\.){1,80})\"")
_WORD = re.compile(r"[A-Za-z][A-Za-z0-9]{2,}")
#: where the opening verb's own clause ends: what follows says when or how, and stands for itself
_CLAUSE_END = re.compile(r"\b(?:when|whenever|if|once|while|where|unless|so\s+that|because)\b|[.;:!?]", re.I)


def refers_on() -> bool:
    try:
        return on() and (os.environ.get(REFERS_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                              # noqa: BLE001
        return True


def _words_of(text: Any) -> set:
    spaced = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", str(text or "")).replace("_", " ")
    return {_singular(w.lower()) for w in _WORD.findall(spaced)}


def written_words(source: Any) -> frozenset:
    """The words of the strings a program writes (its table rows, labels and titles), singular. Never raises."""
    try:
        return frozenset(w for m in _STRING.finditer(str(source or "")) for w in _words_of(m.group(1) or m.group(2)))
    except Exception:                              # noqa: BLE001
        return frozenset()


def earlier_words(earlier: Any) -> frozenset:
    """The words of what the member said in the earlier turns (texts, or ``{role, text}`` rows whose role is the
    member's), singular; pasted code is left out. Never raises."""
    try:
        out: set = set()
        for row in earlier or ():
            if isinstance(row, dict):
                if str(row.get("role") or "member") not in ("member", "user"):
                    continue
                row = row.get("text")
            if isinstance(row, str):
                out |= _words_of(row.split("//@version", 1)[0].split("indicator(", 1)[0][:1200])
        return frozenset(out)
    except Exception:                              # noqa: BLE001
        return frozenset()


def _held(word: str, holds: frozenset) -> bool:
    w = _singular(word.lower().strip("'"))
    return len(w) > 2 and w in holds and w not in GENERIC and word.lower() not in GENERIC


#: ⭐⭐ (2026-12-30, the standard set: "Nasdaq" after a build of NYSE new highs was met with "a change, or a new
#: indicator?", in both runs) ONE BARE VALUE: a market, a timeframe, a ticker. Alone it asks for nothing to be built; said
#: after a build it is the same thing on that value.
_MARKET = (r"nasdaq(?:\s*100)?|nyse|amex|arca|russell(?:\s*(?:1000|2000|3000))?|dow(?:\s+jones)?|small\s*caps?|mid\s*caps?|"
           r"large\s*caps?|mega\s*caps?|semis?|semiconductors?|tech(?:nology)?|financials?|energy|health\s*care|"
           r"industrials?|utilities|staples|discretionary|materials|real\s+estate|biotechs?|(?:the\s+)?(?:whole|full|total)\s+market")
_SPAN = r"daily|weekly|monthly|quarterly|yearly|annual(?:ly)?|hourly|intraday|pre-?market|after\s*hours"
_ONE_VALUE = re.compile(r"^\W*(?:(?:on|in|for|to|the|try|now|and)\s+)*(?:" + _MARKET + "|" + _SPAN + r")(?:\s+(?:please|stocks?|names))?\W*$", re.I)
_A_TICKER = re.compile(r"^\W*([A-Z]{2,5}(?:[.-][A-Z])?)\W*$")
_NOT_A_TICKER = frozenset("OK OKAY YES NO NAH YEP YEAH HMM HM UM WOW LOL OMG WTF THX TY PLS HELP STOP WAIT NICE COOL GOOD GREAT WHAT "
                          "WHY HOW WHO AND BUT THE".split())


def one_value(words: Any) -> bool:
    """Is the whole message one bare value (a market, a timeframe, a ticker in capitals)? The caller has already read
    a built-in's name ("RSI", "MACD") as that indicator. Never raises (False)."""
    try:
        if not isinstance(words, str) or not on():
            return False
        m = _A_TICKER.match(words)
        return bool(_ONE_VALUE.match(words)) or bool(m and m.group(1) not in _NOT_A_TICKER)
    except Exception:                              # noqa: BLE001
        return False


def refers_to_what_is_there(words: Any, program: Iterable[str] = (), earlier: Iterable[str] = ()) -> Optional[str]:
    """The name of the rule by which these words refer to what the conversation already holds, or None. ``program`` is
    the working program's own words (its vocabulary and `written_words`), ``earlier`` the member's earlier words
    (`earlier_words`). None for words that ask for an indicator by that word, and with a switch off. The caller keeps
    "new" for a built-in asked for by name. Never raises (None)."""
    try:
        if not isinstance(words, str) or not words.strip() or not refers_on() or _AN_INDICATOR.search(words):
            return None
        said = words.strip()
        own = frozenset(program or ())
        holds = own | frozenset(earlier or ())
        if _IT_OPENS.match(said):
            return "it_opens"
        opens = _OPEN_VERB.match(said)
        if opens and _ITSELF.match(said, opens.end()):
            return "itself"
        shown = _SHOWS_IT_IN.match(said)
        if shown and any(_held(w, holds) or _singular(w.lower()) in _READ_OUT for w in _WORD.findall(shown.group(1))):
            return "shows_it_in"
        if opens:
            end = _CLAUSE_END.search(said, opens.end())
            clause = said[opens.end():end.start() if end else len(said)]
            # (a verb that also builds takes a thing of its own: "show the distribution of daily returns as ...")
            m = None if _ALSO_BUILDS.search(opens.group(0)) else _POINTED.match(said, opens.end())
            if m and any(_held(w, own) for w in _WORD.findall(m.group(1))):
                return "its_own"
            if _COUNTED_PARTS.search(clause):
                return "counted_parts"
        if _THE_ONE.search(said) and len(said.split()) <= 14:
            return "the_one"
        if _ADDS_A_PART.match(said) and len({_singular(w.lower()) for w in _WORD.findall(said) if _held(w, holds)}) >= 2:
            return "part_of_its_own"
        return None
    except Exception:                              # noqa: BLE001
        return None
