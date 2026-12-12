"""⭐ THE NAMED-INDICATOR LIBRARY: a named indicator means ONE checked formula. Lookup, not recall.

`api/data/named_indicators.json` is the ONE store of named formulas. When a member names an
indicator in it ("Add the McGinley Dynamic"), the planner hands the assistant THAT formula as
data, and the door accepts the change only if the patch holds it (`holds`). The assistant is never
asked to remember what the McGinley Dynamic is, and can never substitute something near it.

WHY IT EXISTS. A run of Title-Case words the planner does not know is refused before any model
call (the McGinley rule, `definition_concierge._named_phrases`): found live, a model asked for the
McGinley Dynamic returned an EMA and reported success. That rule is right, and it locked out every
named indicator the engine can compute. This file is the key: a KNOWN name passes, WITH its formula.

ONE ENTRY: id, name, aliases (the words members use; never a bare two- or three-letter acronym,
several are tickers), parameters, outputs (the formula as TEXT a person wrote, the TREE the shipped
parser makes of it, and the SITES where each parameter's number sits), its evidence, and its
versions. `tools/named_indicators_build.py` writes the derived halves.

EVIDENCE, per entry (`evidence`):
  (a) `value_check`  an independent plain-Python calculation it is held equal to
                     (`tests/test_named_indicators_values.py`). The minimum; an entry without one
                     fails the file's own test.
  (b) `published`    who defined it and the page the definition was READ on.
  (c) `capture`      a TradingView capture it was graded against, where TradingView ships it. Only
                     a grade in `CAPTURE_SAID` counts; an explained difference is recorded and
                     claims nothing.
A name passes the planner at (a) and (b) or better (`passes`). The member is told which
(`member_sentence`). ⛔ An entry below that is REFUSED by name, never approximated.

⛔ NOT A SECOND STORE OF THE SAME THING. `chart_twins` holds the Screener's columns (authority:
the Screener); the house set holds UCT's own indicators. One id never appears in two of the three
(`tests/test_named_indicators.py`).
"""
from __future__ import annotations

import hashlib
import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

PATH = Path(__file__).resolve().parents[1] / "data" / "named_indicators.json"

#: The lexicon section a library name is filed under: what marks a planner term as one of these.
SECTION = "named_indicators"

#: The longest sentence an assumption may carry (the patch contract's `maxTextLength`; held equal
#: to it by `tests/test_named_indicators.py`).
SENTENCE_MAX = 300


@lru_cache(maxsize=1)
def library() -> Dict[str, Any]:
    return json.loads(PATH.read_text(encoding="utf-8"))


def entries() -> List[Dict[str, Any]]:
    """The indicators with a formula."""
    return list(library()["indicators"])


def held_names() -> List[Dict[str, Any]]:
    """⭐ HELD NAMES: indicators UCT knows BY NAME and has no checked formula for (the definition
    could not be confirmed on a page read, or it belongs to another store). Each is refused by
    name, in any spelling, with the way forward: `describe` is the rule in plain words, as an
    example of what the member can ask for instead. A held name has no formula here at all, so
    there is nothing a model could be handed and nothing it could approximate from."""
    return list(library().get("held") or [])


def entry(entry_id: Any) -> Optional[Dict[str, Any]]:
    return next((e for e in entries() + held_names() if e["id"] == entry_id), None)


def phrases() -> Tuple[Tuple[str, str], ...]:
    """Every (words a member uses, entry id), the name itself included, held names too, and each
    entry's acronyms (read by the Create Indicator door, which is the only reader of this)."""
    return tuple((spelling, e["id"]) for e in entries() + held_names()
                 for spelling in list(e["aliases"]) + list(e.get("acronyms") or ()))


# ── a misspelt name (2026-12-02 final sweep, T019 "demarkr", lane L1) ─────────

#: A spelling is read as a library name it is this many edits from (insert, delete, change, swap two letters) when it
#: is at least TYPO_MIN_CHARS long: one edit below TYPO_LONG_CHARS characters, two from there.
TYPO_MIN_CHARS = 5
TYPO_LONG_CHARS = 8
#: ...and only when the next nearest OTHER entry is at least this many edits further: never a coin toss.
TYPO_MARGIN = 2
#: A word is only ever corrected into another word when both are at least this long.
TYPO_WORD_CHARS = 4


def _is_known(word: str, vocabulary: Any) -> bool:
    """Is this word one the product knows (as written, or by the planner's own stem of it)?"""
    if word in vocabulary:
        return True
    try:
        from api.services import definition_concierge as dc          # noqa: PLC0415 -- the planner's own stemming
        stems, _cost = dc._stem_key(dc._form_tokens(word))
    except Exception:                              # noqa: BLE001 -- unknown is the cautious answer for a stem
        return False
    return bool(stems) and all(s in vocabulary for s in stems)


def edit_distance(a: str, b: str, cap: int = 3) -> int:
    """Optimal-string-alignment distance (a swap of two neighbouring letters is one edit), stopped at ``cap``."""
    if abs(len(a) - len(b)) >= cap:
        return cap
    prev2: List[int] = []
    prev = list(range(len(b) + 1))
    for i in range(1, len(a) + 1):
        cur = [i] + [0] * len(b)
        for j in range(1, len(b) + 1):
            cost = 0 if a[i - 1] == b[j - 1] else 1
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
            if i > 1 and j > 1 and a[i - 1] == b[j - 2] and a[i - 2] == b[j - 1]:
                cur[j] = min(cur[j], prev2[j - 2] + 1)
        if min(cur) >= cap:
            return cap
        prev2, prev = prev, cur
    return min(prev[-1], cap)


def _allowed_edits(spelling: str) -> int:
    return 1 if len(spelling) < TYPO_LONG_CHARS else 2


#: ⭐ (2026-12-11, 1,200-idea eval style_heavy-015: "a column chart whose colour gets DARKER the higher ADX is" was read as
#: the DeMarker indicator and asked about) an inflected English word (a comparative, superlative, adverb, participle) is a
#: word, never a library name TWO edits away: a real misspelling of a name is one slip ("demarkr")
_INFLECTED = re.compile(r"^[a-z]{3,}(?:er|est|ly|ing|ed)$")


def typo_reading(text: Any, vocabulary: Any = frozenset(),
                 term_of: Any = None) -> Tuple[str, List[Dict[str, str]]]:
    """⭐⭐ A MISSPELT LIBRARY NAME IS READ AS THE NAME ("demarkr 14" was asked about, T019). Each run of one to four
    words of the request (separated by spaces only), at least ``TYPO_MIN_CHARS`` letters, that is no spelling the
    library holds and holds a word the product does not know (``vocabulary``), is read as the library spelling it is
    one edit from (two from eight letters), when that spelling's entry is the ONLY one that near: the next nearest
    other entry is at least ``TYPO_MARGIN`` edits further. Returns the text with each such run replaced by the spelling
    (everything else exactly as written), and ``[{wrote, read_as, id}]`` for the door to say.
    ``term_of(phrase)`` (the door's lexicon) names what a phrase is a term of: a correction that, with the word before
    or after it, makes another term ("average true rang" is the ATR, not the True Range) is not made."""
    raw = str(text or "")
    tokens = list(re.finditer(r"[A-Za-z][A-Za-z0-9']*", raw))
    if not tokens:
        return raw, []
    spellings = [(sp.lower(), i) for sp, i in phrases() if len(sp) >= TYPO_MIN_CHARS]
    known = {sp for sp, _i in spellings}
    found: List[Dict[str, str]] = []
    edits: List[Tuple[int, int, str]] = []
    i = 0
    while i < len(tokens):
        took = None
        for n in (4, 3, 2, 1):
            run = tokens[i:i + n]
            if len(run) < n or any(raw[x.end():y.start()] != " " for x, y in zip(run, run[1:])):
                continue
            words = [t.group(0).lower() for t in run]
            wrote = " ".join(words)
            if len(wrote) < TYPO_MIN_CHARS or wrote in known or all(_is_known(w, vocabulary) for w in words):
                continue
            best: Dict[str, int] = {}
            spell_of: Dict[str, str] = {}
            for spelling, entry_id in spellings:
                if spelling.count(" ") != n - 1:
                    continue
                d = edit_distance(wrote, spelling, cap=2 + TYPO_MARGIN + 1)   # (past two edits plus the margin)
                if d < best.get(entry_id, 99):
                    best[entry_id], spell_of[entry_id] = d, spelling
            if not best:
                continue
            ranked = sorted(best.items(), key=lambda kv: kv[1])
            entry_id, d = ranked[0]
            runner_up = ranked[1][1] if len(ranked) > 1 else 99
            if 1 <= d <= _allowed_edits(spell_of[entry_id]) and runner_up - d >= TYPO_MARGIN:
                if term_of is not None:
                    before = tokens[i - 1].group(0).lower() if i > 0 else None
                    after = tokens[i + n].group(0).lower() if i + n < len(tokens) else None
                    wider = [p for p in (f"{before} {spell_of[entry_id]}" if before else None,
                                         f"{spell_of[entry_id]} {after}" if after else None) if p]
                    if any(term_of(p) not in (None, entry_id) for p in wider):
                        continue
                if any(w != s and (len(w) < TYPO_WORD_CHARS or len(s) < TYPO_WORD_CHARS)
                       for w, s in zip(words, spell_of[entry_id].split())):
                    continue                       # a short word is never "corrected" ("the" is not "t3")
                if d >= 2 and n == 1 and _INFLECTED.search(wrote):
                    continue                       # (2026-12-11) "darker" is a word, not "demarker" two edits away
                took = (n, spell_of[entry_id], entry_id)
                break
        if took:
            n, spelling, entry_id = took
            start, end = tokens[i].start(), tokens[i + n - 1].end()
            edits.append((start, end, spelling))
            found.append({"wrote": raw[start:end], "read_as": spelling, "id": entry_id})
            i += n
        else:
            i += 1
    for start, end, spelling in reversed(edits):
        raw = raw[:start] + spelling + raw[end:]
    return raw, found


def initials(name: Any) -> str:
    """"On Balance Volume" -> "obv"."""
    return "".join(word[0] for word in re.findall(r"[A-Za-z]+", str(name or ""))).lower()


def acronym_entry(wrote: Any) -> Optional[str]:
    """The id of the entry these letters are an ACRONYM of (in any capitals), or None."""
    want = str(wrote or "").strip().lower()
    return next((e["id"] for e in entries() if want in (e.get("acronyms") or ())), None)


def built_in(e: Any) -> Optional[Mapping[str, Any]]:
    """⭐ `built_in` {indicator, name, what} when this name IS one of UCT's own built-in indicators
    (ruling 2026-11-18): computed by the server, already shipped, and not a formula this library
    holds. `indicator` is the native registry's id and `name` its name there."""
    got = e.get("built_in") if isinstance(e, Mapping) else None
    if not isinstance(got, Mapping):
        return None
    if not all(isinstance(got.get(k), str) and got[k] for k in ("indicator", "name", "what")):
        return None
    # ⛔ a `setting` that does not read is NOT a plain built-in: adding the indicator without the
    # setting would add something other than what the member asked for
    return got if "setting" not in got or _setting_of(got) is not None else None


def _setting_of(b: Mapping[str, Any]) -> Optional[Mapping[str, Any]]:
    got = b.get("setting")
    if not isinstance(got, Mapping):
        return None
    values = got.get("values")
    ok = (all(isinstance(got.get(k), str) and got[k] for k in ("input", "label", "default"))
          and isinstance(values, list) and bool(values) and all(isinstance(v, str) and v for v in values)
          and got["default"] in values)
    return got if ok else None


def built_in_setting(e: Any) -> Optional[Mapping[str, Any]]:
    """⭐ `built_in.setting` {input, label, values, default} when this name is ONE SETTING of a
    built-in indicator, not an indicator of its own (2026-11-19: VWAP's standard-deviation bands are
    the Session VWAP with its "Std dev bands" setting on). `input` and `label` are the native
    registry's input key and its label there; `values` are the values the door may ask for, and
    `default` the one it asks for when the member named none."""
    b = built_in(e)
    return _setting_of(b) if b is not None else None


def built_ins() -> List[Dict[str, Any]]:
    """The held names that are UCT's own built-in indicators."""
    return [e for e in held_names() if built_in(e) is not None]


#: ⭐⭐ (2026-11-30, hidden set H34) WHICH BUILT-INS ARE UCT'S OWN. A read-back said "Dollar Volume is one of UCT's own
#: indicators": every built-in was called UCT's own, and Dollar Volume (like ATR Bands or Session VWAP) is a standard
#: indicator built into the charts, not UCT's. The registry decides, never this file: `builtInNames.json` is generated
#: from the running native registry (`builtInNames.test.js`, byte for byte), and its `uctOwn` is the registry's own
#: fact (computed by UCT's server from UCT's own data: the RS family).
BUILT_IN_NAMES_PATH = (Path(__file__).resolve().parents[2] / "app" / "src" / "components" / "chart" / "builder"
                       / "authoring" / "builtInNames.json")
OWN_WORDS = "one of UCT's own indicators"
STANDARD_WORDS = "an indicator built into UCT's charts"


@lru_cache(maxsize=1)
def registry_rows() -> Dict[str, Dict[str, Any]]:
    """``{registry id: row}`` of the native registry's built-ins. ⛔ Unreadable: {} (nothing is then called UCT's own:
    the claim fails closed, never open)."""
    try:
        doc = json.loads(BUILT_IN_NAMES_PATH.read_text(encoding="utf-8"))
        return {r["id"]: r for r in doc.get("names") or [] if isinstance(r, dict) and isinstance(r.get("id"), str)}
    except Exception:                              # noqa: BLE001
        return {}


def uct_own(indicator: Any) -> bool:
    """Is this registry id one of UCT's OWN indicators (the registry's `uctOwn`)? False for a standard built-in and
    for anything the registry does not hold."""
    row = registry_rows().get(indicator) if isinstance(indicator, str) else None
    return bool(row and row.get("uctOwn") is True)


def kind_words(b: Any) -> str:
    """How a built-in is named in a sentence: UCT's own only when the registry says so."""
    return OWN_WORDS if isinstance(b, Mapping) and uct_own(b.get("indicator")) else STANDARD_WORDS


OPEN_DEFECTS_PATH = Path(__file__).resolve().parents[1] / "data" / "builtin_open_defects.json"
OPEN_DEFECTS_CONTRACT = "uct.builtin-open-defects/1"
#: Said beside a built-in a member could also have their own version of (coordinator's ruling 2026-11-19).
OWN_VERSION_LINE = "Add it with one tap, or describe what you'd change and I'll build your own."


@lru_cache(maxsize=1)
def open_defects() -> Dict[str, Dict[str, Any]]:
    """⭐ THE OPEN PARITY DEFECTS OF UCT'S OWN BUILT-INS, by registry id (`builtin_open_defects.json`).
    A recorded fact per built-in, so an answer's wording FOLLOWS it: a built-in listed here is never
    offered without saying what differs. Unreadable or malformed: {} (and a test holds the file)."""
    try:
        doc = json.loads(OPEN_DEFECTS_PATH.read_text(encoding="utf-8"))
    except Exception:                              # noqa: BLE001
        return {}
    rows = doc.get("defects") if isinstance(doc, dict) and doc.get("contract") == OPEN_DEFECTS_CONTRACT else None
    if not isinstance(rows, dict):                  # (a list or a string here used to raise, on every built-in answer)
        return {}
    return {k: v for k, v in rows.items()
            if isinstance(k, str) and isinstance(v, Mapping) and isinstance(v.get("what"), str) and v["what"].strip()}


def open_defect(indicator: Any) -> Optional[str]:
    """What differs today in this built-in (plain words), or None when nothing is recorded open."""
    row = open_defects().get(indicator) if isinstance(indicator, str) else None
    return row["what"].strip() if row else None


def own_version(e: Any) -> bool:
    """May a member have their own version of this built-in built (a formula could hold it)? False for
    one the server computes (the RS family): nothing a formula here could be."""
    b = built_in(e)
    return bool(b and b.get("own_version") is True)


def built_in_answer(e: Mapping[str, Any]) -> str:
    """What a member is told when the browser CAN add the built-in from where they are: what it
    is. The offer to add it rides beside this sentence, never inside it.
    ⛔ It never calls a built-in checked; and a built-in with an OPEN DEFECT says what differs."""
    b = built_in(e) or {}
    defect = open_defect(b.get("indicator"))
    differs = f" UCT's built-in differs from the published indicator today: {defect}; a fix is pending." if defect else ""
    kind = kind_words(b)                           # ⭐ H34: UCT's own only when the registry says so
    if own_version(e):
        named = e["name"] if e["name"] == b["name"] else f"{e['name']} ({b['name']})"
        return f"{named} is {kind}: {b['what']}.{differs} {OWN_VERSION_LINE}"
    s = built_in_setting(e)
    if s is not None:
        return (f"{b['name']}, {kind}, draws {e['name']} itself when its {s['label']} setting "
                f"is on: {b['what']}.{differs} It is not a formula to build here.")
    named = e["name"] if e["name"] == b["name"] else f"{e['name']} is {kind}, {b['name']}"
    if e["name"] == b["name"]:
        return f"{named} is {kind}: {b['what']}.{differs} It is not a formula to build here."
    return f"{named}: {b['what']}.{differs} It is not a formula to build here."


#: ⭐ ANOTHER PUBLISHER'S OWN NUMBER (found by the first full live run of the value cases, 2026-11-22). Asked for "the
#: same proprietary RS Rating number IBD publishes", the door answered by name: "RS Rating is one of UCT's own
#: indicators, UCT RS Rating: ...", with the offer to add it. It never said it is NOT IBD's number. A named offer under
#: the words of another publisher's proprietary number reads as a yes.
#: Each row: the name the member is told, and the words that name that publisher. Only publishers of ratings, ranks
#: and scores of their own; a data vendor or a charting site named in passing is not one.
OTHER_PUBLISHERS: Tuple[Tuple[str, str], ...] = (
    ("IBD", r"\bibd\b|investor'?s\s+business\s+daily|\bmarket\s?smith\b|\bmarket\s?surge\b"),
    ("Zacks", r"\bzacks\b"),
    ("Morningstar", r"\bmorningstar\b"),
    ("Value Line", r"\bvalue\s+line\b"),
    ("TipRanks", r"\btip\s?ranks\b"),
    ("Barchart", r"\bbarchart\b"),
    ("Seeking Alpha", r"\bseeking\s+alpha\b"),
)


def other_publisher(message: Any) -> Optional[str]:
    """The other publisher the member's words name (the first of the table that they do), or None."""
    if not isinstance(message, str):
        return None
    import re
    for name, words in OTHER_PUBLISHERS:
        if re.search(words, message, re.I):
            return name
    return None


#: What the member is told for a publisher's own number UCT has NOTHING by the name of (`their_unknown_name`).
THEIR_UNKNOWN_NAME = ('"{name}" is {publisher}\'s own number and is not available here. UCT has nothing by that name. '
                      "To build something of your own, describe the rule (what it measures, over how many bars) and "
                      "the assistant will build exactly that.")


def publisher_of(message: Any, phrase: Any) -> Optional[str]:
    """The publisher an unknown name BELONGS to in the member's words, or None. It belongs to a publisher when the
    publisher's word is in the name itself ("Zacks Rank"), stands right before it ("IBD's Composite Rating", "the IBD
    Composite Rating"), or right after it with "from", "by" or "of" ("the Composite Rating from IBD"). A publisher
    named elsewhere in the sentence ("plot the Foo Line, I saw it on Barchart") does not claim the name."""
    if not isinstance(message, str) or not isinstance(phrase, str) or not phrase.strip():
        return None
    import re
    said = re.escape(phrase.strip()).replace(r"\ ", r"\s+")
    for name, words in OTHER_PUBLISHERS:
        if re.search(words, phrase, re.I):
            return name
        if re.search(rf"(?:{words})(?:'s|\u2019s)?\s+(?:own\s+|proprietary\s+)?{said}", message, re.I):
            return name
        if re.search(rf"{said}\s+(?:from|by|of)\s+(?:the\s+)?(?:{words})", message, re.I):
            return name
    return None


def their_unknown_name(message: Any, phrase: Any) -> Optional[str]:
    """The door's sentence for an unknown name that is a publisher's own number, or None (the usual sentence stands)."""
    publisher = publisher_of(message, phrase)
    return None if publisher is None else THEIR_UNKNOWN_NAME.format(name=str(phrase).strip(), publisher=publisher)


def is_their_unknown_name(reason: Any, phrase: Any) -> bool:
    """`reason` is that sentence for `phrase`, whichever publisher it names."""
    return isinstance(reason, str) and isinstance(phrase, str) and any(
        reason == THEIR_UNKNOWN_NAME.format(name=phrase.strip(), publisher=name) for name, _words in OTHER_PUBLISHERS)


def their_number(message: Any, e: Mapping[str, Any], can_add: bool) -> Optional[str]:
    """What the door says, IN PLACE of its usual sentence, when the member asked for another publisher's own number
    and named something UCT holds by that name. None when the words name no other publisher (the usual sentence
    stands). It says FIRST that the publisher's number cannot be given here; only then that UCT has its own, what
    that is (the built-in's own `what`, said once), and that it is not theirs. `can_add`: this browser can add the
    built-in now (the one-tap offer rides beside the sentence), else where to look for it."""
    publisher = other_publisher(message)
    if publisher is None:
        return None
    first = f"{publisher}'s {e['name']} is {publisher}'s own and is not available here."
    b = built_in(e)
    if b is None:
        return f"{first} {way_forward(e)}"
    defect = open_defect(b.get("indicator"))
    differs = f" UCT's built-in differs from the published indicator today: {defect}; a fix is pending." if defect else ""
    # ⭐ H34: "UCT has its own" only of an indicator the registry calls UCT's own
    has = (f"UCT has its own, {b['name']}" if uct_own(b.get("indicator"))
           else f"UCT's charts have a built-in {b['name']}")
    said = f"{first} {has}: {b['what']}.{differs} It is not {publisher}'s number"
    return said + (", and it is not a formula to build here." if can_add else f". Look for {b['name']} in the Indicators list.")


def house_term(e: Any) -> Optional[str]:
    """⭐ 2026-11-30 -- the Screener column whose chart twin IS this held name's house definition (`chart_twins.TWINS`,
    held equal to the column by `tests/test_chart_twins_parity.py`), or None. A held name with one is not held on the
    chart door: a request for it builds that formula (`definition_conversation.understand_turn`). One authority: the
    twin; this entry carries no formula of its own."""
    column = e.get("house_term") if isinstance(e, Mapping) else None
    if not isinstance(column, str) or not column:
        return None
    from api.services import chart_twins            # noqa: PLC0415 -- the twins are the authority, read where asked
    return column if chart_twins.twin_of(column) is not None else None


def checked_as(e: Any) -> Optional[Dict[str, Any]]:
    """⭐⭐ (2026-12-01, capability sweep S049) the CHECKED library entry a held name is read as (its ``checked_as``), or
    None. "TTM Squeeze": John Carter's own formula is not published, and the Squeeze Momentum Indicator in the library
    is that squeeze (the Bollinger Bands inside the Keltner Channels) with its momentum, checked against its published
    source. A held name with one is built as that entry, and the read-back says so (``read_as_said``). One authority: the
    checked entry; the held name carries no formula of its own."""
    target_id = e.get("checked_as") if isinstance(e, Mapping) else None
    if not isinstance(target_id, str) or not target_id:
        return None
    target = next((x for x in entries() if x["id"] == target_id), None)
    return target if target is not None and passes(target) else None


def formula_read(e: Any) -> Optional[str]:
    """⭐⭐ (2026-12-02, capability sweep T052 / T078) the formula DATA READ that holds this built-in's own value
    (``built_in.formula_read``: "UCT RS Rating" is ``EV-FRR-D0``, the rating as UCT's nightly job recorded it), or None.
    A built-in with one is still offered by name when the member only wants it added; a request that USES its value (a
    cross, an alert, a threshold, a comparison) is built in the formula lane over that read. Only a read the formula
    vocabulary serves counts (`definition_conversation.formula_data_reads`): one it stops serving falls back closed."""
    b = built_in(e)
    ticker = b.get("formula_read") if b is not None else None
    if not isinstance(ticker, str) or not ticker:
        return None
    from api.services.definition_conversation import formula_data_reads   # noqa: PLC0415 -- the vocabulary is the authority
    return ticker if ticker in formula_data_reads() else None


def needs_script(e: Any) -> Optional[str]:
    """Why a held name can only be a script (its published form is more than a formula holds), or None."""
    because = e.get("needs_script") if isinstance(e, Mapping) else None
    return because if isinstance(because, str) and because.strip() else None


def way_forward(e: Mapping[str, Any]) -> str:
    """What a member is told when they name something UCT will not build by name yet."""
    example = f" (for example: {e['describe']})" if e.get("describe") else ""
    describe = (f"describe the rule itself in your own words{example} and the assistant will build exactly that, "
                "as your own formula.")
    b = built_in(e)
    if b is not None:
        # a browser that did not say it can add it (an older tab, or a build that does not offer
        # it): where to look, and nothing promised about what that list shows
        s = built_in_setting(e)
        if s is not None:
            return (f"{e['name']} is a setting of {kind_words(b)} ({b['name']}), not a formula this window "
                    f"builds. Look for {b['name']} in the Indicators list and turn on its {s['label']} setting.")
        return (f"{e['name']} is {kind_words(b)} ({b['name']}), not a formula this window builds. "
                f"Look for {b['name']} in the Indicators list.")
    because = needs_script(e)
    if because:
        return (f"{e['name']} needs the script builder: {because}. Paste a Pine version of it into the builder's "
                f"script tab. Or {describe}")
    lives = e.get("lives_in") if isinstance(e.get("lives_in"), Mapping) else None
    if lives and lives.get("what") and lives.get("where"):
        return (f"{e['name']} is {lives['what']} in UCT today ({lives['where']}), not a chart line yet. To draw "
                f"something like it here, {describe}")
    return f"{e['name']} isn't in UCT's checked library yet. D{describe[1:]}"


# ── text ─────────────────────────────────────────────────────────────────────

def number_text(value: Any) -> str:
    """A number as formula text: 14, 1.5, never 14.0."""
    return str(int(value)) if isinstance(value, float) and value.is_integer() else str(value)


def formula_at(formula: str, values: Mapping[str, Any]) -> str:
    """The formula text with each `{param}` replaced by its number."""
    out = formula
    for key, value in values.items():
        out = out.replace("{" + key + "}", number_text(value))
    if "{" in out or "}" in out:
        raise ValueError(f"an unknown parameter in: {formula}")
    return out


def defaults(e: Mapping[str, Any]) -> Dict[str, Any]:
    return {p["key"]: p["default"] for p in e["params"]}


def tree_at(output: Mapping[str, Any], values: Mapping[str, Any]) -> Dict[str, Any]:
    """The output's tree with each parameter's number written at its sites (a copy)."""
    tree = json.loads(json.dumps(output["tree"]))
    for key, paths in (output.get("sites") or {}).items():
        if key not in values:
            continue
        for path in paths:
            node = tree
            for i in path:
                node = node["args"][i]
            node["value"] = values[key]
    return tree


# ── identity ─────────────────────────────────────────────────────────────────

def fingerprint(e: Mapping[str, Any]) -> str:
    """The whole-maths fingerprint of an entry: every output's tree at its default numbers."""
    body = json.dumps([[o["key"], o["tree"]] for o in e["outputs"]], sort_keys=True, separators=(",", ":"))
    return "sha256:" + hashlib.sha256(body.encode("utf-8")).hexdigest()


def version(e: Mapping[str, Any]) -> int:
    return int(e["versions"][-1]["version"])


#: The capture grades that count as tier (c), and what each lets the member be told. Any other
#: grade (a difference explained but not gone, a divergence) says nothing about TradingView.
CAPTURE_SAID = {
    "EQUAL": ", and equal to TradingView's own on captured charts",
    "EQUAL AFTER WARM-UP": ", and equal to TradingView's own after the first bars of captured charts",
}


# ── evidence ─────────────────────────────────────────────────────────────────

def tiers(e: Mapping[str, Any]) -> Tuple[bool, bool, bool]:
    """(value-checked, published definition read, graded equal to a TradingView capture)."""
    ev = e.get("evidence") or {}                             # a held name has none
    published = ev.get("published") or {}
    capture = ev.get("capture") or {}
    return (bool(ev.get("value_check")),
            bool(published.get("by") and published.get("url")),
            bool(capture.get("id") and capture.get("grade") in CAPTURE_SAID))


def follows_house(e: Mapping[str, Any]) -> Optional[Mapping[str, Any]]:
    """⭐ `evidence.house` when this entry FOLLOWS UCT'S OWN READER (ruling 2026-11-18): the product
    already computes this indicator in one place (a Screener detector), and the entry is the chart
    formula of THAT, proved equal to it bar for bar by the test it names. {reader, proof, whose,
    what}. It stands where a published definition would: there is one authority, and it is ours."""
    house = (e.get("evidence") or {}).get("house")
    if not isinstance(house, Mapping):
        return None
    return house if all(isinstance(house.get(k), str) and house[k] for k in ("reader", "proof", "whose", "what")) else None


def passes(e: Mapping[str, Any]) -> bool:
    """May the assistant build it? Value-checked AND a published definition read (or better), or
    value-checked and proved equal to UCT's own reader."""
    checked, published, _captured = tiers(e)
    return checked and (published or follows_house(e) is not None)


def follows_a_capture(e: Mapping[str, Any]) -> Optional[Mapping[str, Any]]:
    """`evidence.follows` when this entry's definition IS a graded capture: {whose, what, others}.
    Only an entry graded EQUAL on every bar may say so; anything less and it is not followed."""
    ev = e.get("evidence") or {}
    follows = ev.get("follows")
    if not isinstance(follows, Mapping) or (ev.get("capture") or {}).get("grade") != "EQUAL":
        return None
    return follows if all(isinstance(follows.get(k), str) and follows[k] for k in ("whose", "what", "others")) else None


def member_sentence(e: Mapping[str, Any], values: Mapping[str, Any]) -> str:
    """What the member is told about an output built to this entry: its numbers and its evidence."""
    # a parameter one of the member's own settings drives (None) is theirs to read off the setting
    numbers = ", ".join(f"{p['label'].lower()} {number_text(values[p['key']])}" for p in e["params"]
                        if values.get(p["key"]) is not None)
    _checked, _published, captured = tiers(e)
    by = (e["evidence"].get("published") or {}).get("by")
    follows = follows_a_capture(e)
    house = follows_house(e)
    if house and not follows:
        # ⭐ THE HOUSE'S OWN READER IS THE DEFINITION: the member is told whose it is and that the
        # chart agrees with it bar for bar. ⛔ It says nothing about any vendor.
        proof = f"it follows {house['whose']} ({house['what']}), and is equal to it bar for bar"
    elif follows:
        # ⭐ THE CAPTURE IS THE DEFINITION (ruling 2026-11-18, TRIX): the pages read describe another
        # form, so the member is told whose form this is, what it is, and that others differ.
        proof = (f"it follows {follows['whose']}, {follows['what']}, and is equal to it on captured charts. "
                 f"{follows['others']}").rstrip(".")
    else:
        proof = f"checked against an independent calculation and the definition published by {by}"
        if captured:
            proof += CAPTURE_SAID[e["evidence"]["capture"]["grade"]]
    said = f"Built to UCT's checked formula for {e['name']}" + (f" ({numbers})" if numbers else "") + f": {proof}."
    if len(said) > SENTENCE_MAX:                              # the numbers are on the chart; the evidence is not
        said = f"Built to UCT's checked formula for {e['name']}: {proof}."
    return said


# ── does a tree hold it? ─────────────────────────────────────────────────────

def _site_value(node: Any, lib: Mapping[str, Any], param: Mapping[str, Any], inputs: frozenset) -> Tuple[bool, Any]:
    """Is `node` an acceptable number for `param` at a site the library holds as `lib`?
    Returns (ok, what it is bound to): a literal, or the name of a declared input."""
    if not isinstance(node, dict):
        return False, None
    if lib.get("type") == "num" and node.get("type") == "series" and node.get("name") in inputs:
        return True, ("input", node["name"])                    # the member's own setting drives it
    if node.get("type") != lib.get("type"):
        return False, None
    v = node.get("value")
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return False, None
    if param.get("integer") and float(v) != int(v):
        return False, None
    if not (param["min"] <= v <= param["max"]):
        return False, None
    return True, ("num", float(v))


def _same(node: Any, lib: Any, path: Tuple[int, ...], sites: Mapping[Tuple[int, ...], str],
          params: Mapping[str, Mapping[str, Any]], inputs: frozenset, bound: Dict[str, Any]) -> bool:
    if not isinstance(node, dict) or not isinstance(lib, dict):
        return False
    key = sites.get(path)
    if key is not None:
        ok, got = _site_value(node, lib, params[key], inputs)
        if not ok or bound.setdefault(key, got) != got:         # one parameter is ONE number, everywhere
            return False
        if lib.get("type") == "num":
            return True                                         # a number: nothing beneath it
    elif node.get("type") != lib.get("type") or node.get("name") != lib.get("name") or node.get("value") != lib.get("value"):
        return False
    if key is not None and (node.get("type") != lib.get("type") or node.get("name") != lib.get("name")):
        return False
    a, b = node.get("args") or [], lib.get("args") or []
    return len(a) == len(b) and all(_same(x, y, path + (i,), sites, params, inputs, bound) for i, (x, y) in enumerate(zip(a, b)))


def output_in(tree: Any, e: Mapping[str, Any], output: Mapping[str, Any],
              inputs: Sequence[str] = ()) -> Optional[Dict[str, Any]]:
    """Does `tree` hold this library output, whole, anywhere inside it? Equal in shape and in
    every number except a declared parameter's, which may be another number in its range (or one
    of the member's own inputs) and must be the SAME one at each of its sites.

    Returns the parameters' numbers as found ({key: number, or None when an input drives it}), or
    None when the tree does not hold it."""
    params = {p["key"]: p for p in e["params"]}
    sites = {tuple(path): key for key, paths in (output.get("sites") or {}).items() for path in paths}
    declared = frozenset(inputs)
    stack = [tree]
    while stack:
        node = stack.pop()
        if not isinstance(node, dict):
            continue
        bound: Dict[str, Any] = {}
        if _same(node, output["tree"], (), sites, params, declared, bound):
            return {k: (v[1] if v[0] == "num" else None) for k, v in bound.items()}
        longer = long_restart_at(node, e, output, inputs)
        if longer is not None:
            return longer
        stack.extend(node.get("args") or [])
    return None


# ── a filter restarted further back for a longer period (door follow-ups 2026-12-03) ─────────────────────────────────
#: ⭐⭐ A RUNNING VALUE'S RESTART IS SIZED FROM ITS PERIOD WHERE ONE NUMBER CANNOT SERVE EVERY PERIOD. The checked Super
#: Smoother restarts 300 bars back, and the longest critical period whose start fades inside that (by the door's
#: running-value rule: `running_values.classify` at its default share, the door's ``RUNNING_VALUE_SETTLED``) is its
#: entry's maximum, 109. A member's 150 or 200 is the SAME filter restarted further back. One restart long enough for
#: 200 on EVERY Super Smoother would blank twice as many first bars on the common short one, so the restart is the
#: smallest that settles for the period asked (never below the checked 300), only above the entry's maximum and only up
#: to ``longest``. The library's format holds one tree per output, so this rule lives here: the door writes that
#: restart into a build at a longer period (`definition_conversation.mend_long_restarts`) and holds a build to it
#: (`long_restart_at`). The window's copy of the library does not carry it: such a line is not bound in its Inputs.
#: ``{entry id: {output, the period's parameter, where the restart sits in the tree, the longest period}}``.
LONG_RESTARTS: Mapping[str, Mapping[str, Any]] = {
    "super_smoother": {"output": "filter", "param": "length", "at": (1,), "longest": 203},
}


def _restart_node(tree: Any, at: Sequence[int]) -> Any:
    node = tree
    for i in at:
        args = node.get("args") if isinstance(node, dict) else None
        if not isinstance(args, list) or i >= len(args):
            return None
        node = args[i]
    return node


def long_restart_rule(e: Mapping[str, Any], output: Mapping[str, Any]) -> Optional[Mapping[str, Any]]:
    rule = LONG_RESTARTS.get(str(e.get("id")))
    return rule if rule is not None and rule["output"] == output.get("key") else None


def restart_for(e: Mapping[str, Any], output: Mapping[str, Any], period: Any) -> Optional[int]:
    """The restart a build of this output at ``period`` is written with: the checked one up to the entry's maximum, the
    smallest that settles above it (up to the rule's ``longest``), or None (no such period, or no rule)."""
    rule = long_restart_rule(e, output)
    if rule is None or isinstance(period, bool) or not isinstance(period, (int, float)):
        return None
    param = next(p for p in e["params"] if p["key"] == rule["param"])
    base = _restart_node(output["tree"], rule["at"])["value"]
    if param["min"] <= period <= param["max"]:
        return base
    if not (param["max"] < period <= rule["longest"]) or (param.get("integer") and float(period) != int(period)):
        return None
    from api.services import ast_budget, running_values               # noqa: PLC0415 -- the door's own rule
    got = running_values.classify(tree_at(output, {rule["param"]: period}), cap=ast_budget.LOOKBACK_CAP[
        ast_budget.LOOKBACK_RECURRENCE])
    needs = got.get("needs")
    return max(int(base), int(needs)) if isinstance(needs, int) else None


def param_max(e: Mapping[str, Any], param: Mapping[str, Any]) -> Any:
    """The largest number a build may give ``param``: its own maximum, or the rule's ``longest`` for the period a longer
    restart serves (`LONG_RESTARTS`)."""
    rule = LONG_RESTARTS.get(str(e.get("id")))
    return rule["longest"] if rule is not None and rule["param"] == param.get("key") else param["max"]


def restart_to_write(node: Any, e: Mapping[str, Any], output: Mapping[str, Any]) -> Optional[int]:
    """For ``node`` written as this output's checked tree (its checked restart) at a period above the entry's maximum and
    up to the rule's ``longest``: the restart that period needs (`restart_for`), else None."""
    rule = long_restart_rule(e, output)
    if rule is None or not isinstance(node, dict) or node.get("type") != output["tree"].get("type") \
            or node.get("name") != output["tree"].get("name"):
        return None
    lib_restart = _restart_node(output["tree"], rule["at"])
    here = _restart_node(node, rule["at"])
    if not (isinstance(here, dict) and here.get("type") == "num" and here.get("value") == lib_restart["value"]):
        return None
    params = {p["key"]: (dict(p, max=rule["longest"]) if p["key"] == rule["param"] else p) for p in e["params"]}
    sites = {tuple(path): key for key, paths in (output.get("sites") or {}).items() for path in paths}
    bound: Dict[str, Any] = {}
    if not _same(node, output["tree"], (), sites, params, frozenset(), bound):
        return None
    kind, period = bound.get(rule["param"], (None, None))
    need = restart_for(e, output, period) if kind == "num" else None
    return need if need is not None and need != lib_restart["value"] else None


def long_restart_at(node: Any, e: Mapping[str, Any], output: Mapping[str, Any],
                    inputs: Sequence[str] = ()) -> Optional[Dict[str, Any]]:
    """Is ``node`` this output at a period above the entry's maximum (up to the rule's ``longest``), restarted at least as
    far back as that period needs (`restart_for`) and no further than the recurrence class's lookback cap? Its numbers
    as `output_at` gives them, or None. A period a member's setting drives is never one: no restart is sized from it."""
    rule = long_restart_rule(e, output)
    # (review of #3833) the cheap shape test first: most trees are no such filter, and are never copied
    if rule is None or not isinstance(node, dict) or node.get("type") != output["tree"].get("type") \
            or node.get("name") != output["tree"].get("name"):
        return None
    lib_restart = _restart_node(output["tree"], rule["at"])
    here = _restart_node(node, rule["at"]) if rule is not None else None
    if not (isinstance(here, dict) and here.get("type") == "num" and isinstance(here.get("value"), int)
            and not isinstance(here.get("value"), bool) and here.get("value") != lib_restart["value"]):
        return None
    probe = json.loads(json.dumps(node))
    _restart_node(probe, rule["at"])["value"] = lib_restart["value"]
    params = {p["key"]: (dict(p, max=rule["longest"]) if p["key"] == rule["param"] else p) for p in e["params"]}
    sites = {tuple(path): key for key, paths in (output.get("sites") or {}).items() for path in paths}
    bound: Dict[str, Any] = {}
    if not _same(probe, output["tree"], (), sites, params, frozenset(inputs), bound):
        return None
    kind, period = bound.get(rule["param"], (None, None))
    need = restart_for(e, output, period) if kind == "num" else None
    from api.services import ast_budget                                # noqa: PLC0415
    top = ast_budget.LOOKBACK_CAP[ast_budget.LOOKBACK_RECURRENCE]
    # (a period at or under the entry's maximum gets the checked restart from `restart_for`, which `here` is not)
    if need is None or need == lib_restart["value"] or not (need <= here["value"] < top):
        return None
    return {k: (v[1] if v[0] == "num" else None) for k, v in bound.items()}


def output_at(tree: Any, e: Mapping[str, Any], output: Mapping[str, Any],
              inputs: Sequence[str] = ()) -> Optional[Dict[str, Any]]:
    """Is `tree` this library output AT ITS ROOT -- the whole line, not a line that holds it inside?
    The same match as `output_in` (shape, numbers, one parameter one number), read at the root only.

    ⭐ E1 (2026-12-02): `output_in` answers "is the checked formula anywhere inside", which is right for
    a rule over the named line (crosses, thresholds) and wrong for the line itself: a double-smoothed
    signal wrapped around a checked SMI held the SMI inside it and was accepted as the SMI."""
    if not isinstance(tree, dict):
        return None
    params = {p["key"]: p for p in e["params"]}
    sites = {tuple(path): key for key, paths in (output.get("sites") or {}).items() for path in paths}
    bound: Dict[str, Any] = {}
    if _same(tree, output["tree"], (), sites, params, frozenset(inputs), bound):
        return {k: (v[1] if v[0] == "num" else None) for k, v in bound.items()}
    return long_restart_at(tree, e, output, inputs)


def held(trees: Sequence[Any], e: Mapping[str, Any], inputs: Sequence[str] = (),
         names: Optional[Sequence[Any]] = None, asked: Sequence[str] = ()) -> List[Tuple[int, str, Dict[str, Any]]]:
    """Which of these trees hold which of the entry's outputs: (index of the tree, output key, numbers). ``names``, per
    tree (a key, or a (key, label) pair), lets lines of one shape keyed for the entry's lines the member's words ASKED
    for (``asked``, `lines_named_in`) count as those lines (`ribbon_whole`)."""
    out: List[Tuple[int, str, Dict[str, Any]]] = []
    lines = twin_keys(e)
    whole = not lines or ribbon_whole(trees, e, inputs, names, asked)
    for i, tree in enumerate(trees):
        for o in e["outputs"]:
            if not whole and o["key"] in lines:
                continue                        # one EMA is not Guppy's ribbon (`ribbon_whole`)
            got = output_in(tree, e, o, inputs)
            if got is not None:
                out.append((i, o["key"], got))
    return out


def bind(e: Mapping[str, Any], found: Sequence[Tuple[Mapping[str, Any], Dict[str, Any]]],
         taken: Optional[set] = None) -> Optional[Tuple[Mapping[str, Any], Dict[str, Any]]]:
    """⭐ (lane L1 part 3, 2026-12-01) WHICH OUTPUT a line is, when several outputs of one entry hold the WHOLE line.

    Guppy's ribbon is twelve lines of ONE shape (`ema(close, n)`), so `ema(close, 8)` IS every one of them with a
    different number, and the first-found rule read the 5, 8, 10 ... lines all as line 1. In a formula holding the
    whole ribbon (`ribbon_whole`) a line is bound BY ITS ORDER: the first line of the entry not already bound to an
    earlier line of the same formula (`taken`, the output keys bound so far, updated). So a member who moves line 2
    from 5 to 8 (the third line's length) still has line 2. `found` is (output, numbers) in the entry's order. The
    window's port is `checkedLibrary.js::partAt`."""
    if not found:
        return None
    # ⛔ (review of #3677) never past the last line: once every output is bound a further line of the shape is none
    # of them (it used to fall back to the first, so an EMA 200 after the twelve was bound as line 1 again)
    got = next((f for f in found if not taken or f[0]["key"] not in taken), None)
    if got is not None and taken is not None:
        taken.add(got[0]["key"])
    return got


def whole_output(tree: Any, e: Mapping[str, Any], inputs: Sequence[str] = (), taken: Optional[set] = None,
                 ribbon: bool = False) -> Optional[Tuple[Mapping[str, Any], Dict[str, Any]]]:
    """The ONE output of `e` the WHOLE tree is, or None. A line that is several of its outputs at once is one only in a
    formula holding the whole ribbon (`ribbon`, from `ribbon_whole`), bound by its order (`bind`)."""
    params = {p["key"]: p for p in e["params"]}
    found = []
    for o in e["outputs"]:
        sites = {tuple(path): key for key, paths in (o.get("sites") or {}).items() for path in paths}
        bound: Dict[str, Any] = {}
        if _same(tree, o["tree"], (), sites, params, frozenset(inputs), bound):
            found.append((o, {k: (v[1] if v[0] == "num" else None) for k, v in bound.items()}))
        elif long_restart_at(tree, e, o, inputs) is not None:
            found.append((o, long_restart_at(tree, e, o, inputs)))
    if len(found) > 1 and not ribbon:
        return None
    return bind(e, found, taken)


def twin_keys(e: Mapping[str, Any]) -> frozenset:
    """The keys of the outputs that share their WHOLE shape with another output of the entry (Guppy's twelve EMAs of
    the close); empty for every entry whose lines differ in shape."""
    return frozenset(o["key"] for o in e["outputs"] if twins_of(o["tree"], e) > 1)


def ribbon_whole(trees: Sequence[Any], e: Mapping[str, Any], inputs: Sequence[str] = (),
                 names: Optional[Sequence[Any]] = None, asked: Sequence[str] = ()) -> bool:
    """⭐ (lane L1 part 3) DO THESE LINES HOLD THE WHOLE RIBBON? A line of one shape with others (one EMA of the close)
    says nothing on its own: an EMA 10 or an EMA 50 is not Guppy's indicator. Lines of that shape count as the entry
    only when the formula has at least as many of them as the entry has, and are then bound by `bind`.

    ⭐⭐ (2026-12-03, door follow-ups) ...or when EVERY such line is keyed or labelled for a distinct one of the entry's
    lines (`lines_by_name`, ``partial``): "just the Alligator's jaw and teeth" built as two lines keyed ``jaw`` and
    ``teeth`` IS the jaw and the teeth, each still held to its checked formula. A lone line of the shape with no such
    name is still no indicator. (review of #3833, B3) ...and ONLY lines the member's words named (``asked``,
    `lines_named_in`): one line keyed ``jaw`` for "add the Williams Alligator" is not the Alligator."""
    need = len(twin_keys(e))
    if need == 0:
        return True
    shaped = [i for i, t in enumerate(trees) if twins_of(t, e, inputs) > 1]
    if len(shaped) >= need:
        return True
    named = lines_by_name(names, shaped, e, partial=True) if shaped else None
    return bool(named) and set(named.values()) <= set(asked)


#: (re-review of #3833, B3) the words that RESTRICT a build to some of a ribbon's lines, right before the lines they name:
#: "only / just the jaw and teeth" asks for those; "without / except / no / hide / minus the lips" asks for the rest
_ONLY_CUE = r"\b(?:only|just)\s+(?:(?:show|draw|plot|keep|add)\s+)?"
_LEAVE_CUE = r"\b(?:without|except(?:\s+for)?|no|hide|minus)\s+"


def lines_named_in(words: Any, e: Mapping[str, Any]) -> List[str]:
    """(review of #3833, B3) The keys of the entry's lines of one shape that the member's words ask for ALONE, or [] for
    the whole indicator. A line counts only with a restricting cue right next to it (`_ONLY_CUE`: "only the jaw and
    teeth", "just the lips", "the short-term EMAs only"; `_LEAVE_CUE`: "without the lips" asks for every OTHER line).
    A line named anywhere else (a setting, "the jaw at 21"; a condition, "when the lips cross the jaw"; a list, "(jaw,
    teeth and lips)") asks for nothing alone. A line is named by its own key or label, or the label without its
    trailing number (Guppy's "short-term EMAs"). When the lines asked cover every line, it is the whole indicator."""
    keys = [o["key"] for o in e["outputs"] if o["key"] in twin_keys(e)]
    if not keys:
        return []
    text = str(words or "")
    names: Dict[str, List[str]] = {}
    for o in e["outputs"]:
        if o["key"] in keys:
            label = str(o.get("label") or "")
            names[o["key"]] = sorted({n.strip() for n in (o["key"], label, re.sub(r"\s*\d+$", "", label))
                                      if len(n.strip()) >= 3}, key=len, reverse=True)
    alt = "|".join(re.escape(n) for n in sorted({n for ns in names.values() for n in ns}, key=len, reverse=True))
    # (final review of #3833) a line followed by one of its settings or its look ("no jaw shift", "hide the jaw label",
    # "no teeth color change", "the jaw at 21") names that setting, not the line
    one = (rf"(?:(?:the|its)\s+)?(?:[\w-]+['\u2019]s\s+)?(?:{alt})s?(?:\s+lines?)?(?![\w-])"
           r"(?!\s+(?:shift(?:ed|s)?|offsets?|length|period|labels?|colou?rs?|styles?|width)\b)(?!\s+(?:at|to|of)\s+\d)")
    run = rf"{one}(?:\s*(?:,\s*(?:and\s+|or\s+)?|\s+and\s+|\s+or\s+|\s*&\s*){one})*"

    def keys_in(span: str) -> set:
        return {k for k, ns in names.items()
                if any(re.search(rf"(?<![\w-]){re.escape(n)}s?(?![\w-])", span, re.I) for n in ns)}

    only, leave = set(), set()
    for m in re.finditer(rf"{_ONLY_CUE}{run}|(?<![\w-]){run}\s+only\b", text, re.I):
        only |= keys_in(m.group(0))
    for m in re.finditer(rf"{_LEAVE_CUE}{run}", text, re.I):
        leave |= keys_in(m.group(0))
    asked = (only or set(keys)) - leave if (only or leave) else set()
    return [] if not asked or asked == set(keys) else [k for k in keys if k in asked]


def ribbon_choice(n: int, size: int, fit: Any) -> Optional[List[int]]:
    """⭐ (re-review of #3677, 2026-12-02) WHICH `size` of `n` lines of one shape are the ribbon, as their indices, in order;
    None when none is. `fit(i, j)`: line i sits on the entry's default number for its j-th line.

    The ribbon is the `size` lines, IN ORDER but not necessarily side by side, that sit on the most default numbers;
    among those the fewest lines skipped between its first and last, then the earliest. So an extra EMA 20 inside
    the twelve (between 15 and 30) is skipped, not bound as the 30 while the 60 goes unbound, and an EMA 200 before or
    after them is left out. ⛔ With MORE lines than the entry has and NOT ONE of them on a default number there is no
    telling which are the ribbon, so none is bound (an exactly-`size` ribbon retuned throughout is still bound by order).
    A dynamic programme over (line, place in the ribbon); the window's twin is `checkedLibrary.js::ribbonChoice`."""
    if size <= 0 or n < size:
        return None
    # best[j][i]: (lines on a default, -lines skipped) for the ribbon's places j.. with place j on line i
    best: List[List[Optional[Tuple[int, int]]]] = [[None] * n for _ in range(size)]
    for j in range(size - 1, -1, -1):
        for i in range(j, n - size + j + 1):
            here = 1 if fit(i, j) else 0
            if j == size - 1:
                best[j][i] = (here, 0)
                continue
            best[j][i] = max((best[j + 1][k][0] + here, best[j + 1][k][1] - (k - i - 1))
                             for k in range(i + 1, n - size + j + 2))
    top = max(best[0][i] for i in range(n - size + 1))
    if n > size and top[0] == 0:
        return None
    pick = [min(i for i in range(n - size + 1) if best[0][i] == top)]
    for j in range(1, size):
        i = pick[-1]
        here = 1 if fit(i, j - 1) else 0
        pick.append(min(k for k in range(i + 1, n - size + j + 1)
                        if (best[j][k][0] + here, best[j][k][1] - (k - i - 1)) == best[j - 1][i]))
    return pick


def _name_key(text: Any) -> str:
    return re.sub(r"[^a-z0-9]", "", str(text or "").lower())


def lines_by_name(names: Sequence[Any], shaped: Sequence[int], e: Mapping[str, Any],
                  partial: bool = False) -> Optional[Dict[int, str]]:
    """⭐⭐ (review of #3817, F3) {tree index: output key} when EVERY line of one shape is NAMED for a distinct one of the
    entry's lines (its key or its label is that output's key or label), else None. The Alligator's jaw, teeth and lips
    are one shape: built in the order lips, teeth, jaw they were bound by ORDER (the lips read as the jaw). A line the
    member keyed "jaw" is the jaw, wherever it sits. ``names``: per tree, a key, or a (key, label) pair.
    ``partial`` (2026-12-03, door follow-ups): fewer lines than the entry has, each named for a distinct one of its lines
    (the member asked for some of them)."""
    keys = [o["key"] for o in e["outputs"] if o["key"] in twin_keys(e)]
    if not names or not shaped or (len(shaped) > len(keys) if partial else len(shaped) != len(keys)):
        return None
    words = {k: {_name_key(o["key"]), _name_key(o.get("label"))} - {""} for o in e["outputs"] for k in [o["key"]] if k in keys}
    out: Dict[int, str] = {}
    for i in shaped:
        n = names[i] if i < len(names) else None
        said = {_name_key(x) for x in (n if isinstance(n, (tuple, list)) else (n,))} - {""}
        hit = [k for k in keys if said & words[k]]
        if len(hit) != 1:
            return None
        out[i] = hit[0]
    return out if len(set(out.values())) == (len(shaped) if partial else len(keys)) else None


def ribbon_lines(trees: Sequence[Any], e: Mapping[str, Any], inputs: Sequence[str] = (),
                 names: Optional[Sequence[Any]] = None) -> List[Optional[str]]:
    """⭐ (review of #3677, 2026-12-02) WHICH output each WHOLE line of a formula is bound to as one of the entry's lines of
    one shape (Guppy's twelve EMAs of the close), or None: one per tree, in order.

    EXACTLY the entry's lines are bound, never more. With an extra EMA beside the ribbon (an EMA 200 before or after the
    twelve) the order rule ran past the last line and bound the extra one as line 1 again. Now the ribbon's lines are
    chosen by `ribbon_choice` (in order, on the most default numbers) and bound by their order; a line not chosen is no
    library output (a plain EMA). A moved line keeps its place: the numbers choose WHICH lines, never a line's place
    among them. Fewer such lines than the entry has: none is bound (`ribbon_whole`).
    The window's port is `checkedLibrary.js::ribbonContext`."""
    keys = [o["key"] for o in e["outputs"] if o["key"] in twin_keys(e)]
    out: List[Optional[str]] = [None] * len(trees)
    shaped = [i for i, t in enumerate(trees) if isinstance(t, dict) and twins_of(t, e, inputs) > 1]
    if not keys:                                    # fewer lines than the entry has: `ribbon_choice` binds none
        return out
    # (review of #3817, F3) lines keyed for their outputs bind by name; (2026-12-03) so do FEWER lines, each keyed for one
    named = lines_by_name(names, shaped, e, partial=True)
    if named is not None:
        for i, k in named.items():
            out[i] = k
        return out
    outputs = {o["key"]: o for o in e["outputs"]}
    defaults = {p["key"]: p["default"] for p in e["params"]}

    def fits(i: int, j: int) -> bool:
        got = output_at(trees[shaped[i]], e, outputs[keys[j]], inputs)
        return got is not None and all(v == defaults.get(k) for k, v in got.items())

    for j, i in enumerate(ribbon_choice(len(shaped), len(keys), fits) or ()):
        out[shaped[i]] = keys[j]
    return out


def twins_of(tree: Any, e: Mapping[str, Any], inputs: Sequence[str] = ()) -> int:
    """How many outputs of `e` the WHOLE tree is (more than one only for lines of one shape, as Guppy's)."""
    params = {p["key"]: p for p in e["params"]}
    return sum(1 for o in e["outputs"] if _same(
        tree, o["tree"], (), {tuple(path): key for key, paths in (o.get("sites") or {}).items() for path in paths},
        params, frozenset(inputs), {}))

