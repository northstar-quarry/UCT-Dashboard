"""⭐⭐ (2026-12-02 capability sweep, theme C) A WORD WITH ONE STATED READING IS BUILT, NEVER ASKED ABOUT.

The sweep's door asked instead of building seven requests whose reading is the common one, each with the other reading a
sentence away: "mstr/ibit" (which way round?), "max pain lvl" and "dark pool level" (the current level or the recorded
line?), "wr7 wide range bars" (which reading of WR7?), "HVE HVY HVQ markers" (what are they?), "double bottom where the
2nd low undercuts the 1st a little" (which pivots, how deep, how far apart?), "mcclellen summation" (which universe?).
Each is built with its
reading SAID and the other OFFERED in the reply, so the member gets a chart and one sentence that tells them how to get
the other one.

THE READINGS ARE DATA (``api/data/door_readings.json``) plus two DERIVED kinds:
  * a bare ratio of two tickers ("mstr/ibit", "SPY/QQQ ratio"; never a "spread", which may be a difference): the
    first's close over the second's, each read by name,
    both tickers read by the door's own ticker reader (``conversation_preflight.named_tickers``), never a vocabulary
    word ("h/l", "close/open");
  * a level UCT holds BOTH as a CURRENT read and as a RECORDED daily line (``formulaDataReads.json``: a read marked
    ``current`` and its twin whose field is the same field ``_RECORDED``): the current level is drawn (today's only,
    which the door already says: ``current_read_notes``) and the recorded line is offered by its id. A request that
    asks for the level's history ("recorded", "history", "past", "each day") is the recorded line's, and is left alone.

What the door does with them (``definition_conversation._converse_turn``):
  * ``turn_notes(message)``: the reading, what to build, what to say and offer, as data in the user turn;
  * ``check_questions(envelope, message)``: a question about such a word is refused, with the build as its repair;
  * ``door_notes(envelope, message)``: the member's sentence for each reading a change was built to.
"""
from __future__ import annotations

import functools
import json
import re
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional

PATH = Path(__file__).resolve().parents[1] / "data" / "door_readings.json"
CONTRACT = "uct.door-readings/1"
GATE = "envelope:asked-a-stated-reading"

READING_RULE = (
    "a word UCT reads ONE stated way. Build `build` (never ask which reading: disposition change, not clarify), say in "
    "`reply` that the word is read as `said`, and offer `offer` in one sentence of `reply` as the other way it could be "
    "read")

#: "mstr/ibit", "$SPY / $QQQ ratio": the WHOLE request is two tickers divided, with at most a noun for it.
_RATIO = re.compile(r"^\s*\$?([A-Za-z][A-Za-z.]{0,5})\s*/\s*\$?([A-Za-z][A-Za-z.]{0,5})"
                    r"(?:\s+(?:ratio|ratio\s+line|line|chart|rs|relative\s+strength))?\s*[.!?]*\s*$")
#: A request that asks for a level's PAST is the recorded line's, never the current level's.
_HISTORY_ASKED = re.compile(r"\b(?:record(?:ed|s)?|history|historical|past|over\s+time|each\s+(?:day|session)|"
                            r"every\s+(?:day|session)|day[\s-]+by[\s-]+day|daily\s+line|as\s+a\s+line)\b", re.I)
#: ⭐⭐ (review of #3712) A QUESTION IS REFUSED ONLY WHEN IT OFFERS THE READING'S ALTERNATIVES, never because it repeats
#: the word ("Do you want MSTR/IBIT on a log scale?", "Which colour when the close is below max pain?" are the model's).
#: A current level: the question asks which read, or offers the current level OR the recorded line (an either/or in
#: one sentence, choices that split them, or the current level beside a recorded LINE). (Leftovers of #3743: a
#: recorded word that is not the recorded line is the model's: "today's level be saved as a template", "an alert on
#: the latest max pain, saved to your alerts", "shaded each day it holds", "stored with your layout ... nightly".)
_CURRENT_WORD = re.compile(r"\b(?:current|today['’]?s?|live|latest)\b", re.I)
_RECORDED_WORD = re.compile(r"\b(?:record(?:ed|s)?|history|historical|day[\s-]+by[\s-]+day|each\s+(?:day|session|night)|"
                            r"every\s+(?:day|session|night)|past\s+(?:days|sessions)|saved|stored|nightly)\b", re.I)
_WHICH_READ = re.compile(r"\bwhich\s+reads?\b|\breads\b[^?]{0,60}\bwhich\b", re.I)
_EITHER = r"\b(?:or|vs\.?|versus|instead\s+of|rather\s+than)\b"
_CUR, _REC = _CURRENT_WORD.pattern, _RECORDED_WORD.pattern
_CURRENT_OR_RECORDED = re.compile(rf"{_CUR}[^?]{{0,60}}{_EITHER}[^?]{{0,60}}{_REC}|{_REC}[^?]{{0,60}}{_EITHER}[^?]{{0,60}}{_CUR}",
                                  re.I)
_RECORDED_LINE = re.compile(r"\b(?:recorded|historical|saved|stored|nightly)\s+(?:(?:daily|max\s+pain|dark[\s-]+pool)\s+)*"
                            r"(?:lines?|levels?|values?|strikes?|reads?|series|zones?)\b|"
                            r"\b(?:line|level|value|strike|read|one|zone)\s+(?:that\s+)?(?:UCT|we|it)\s+(?:has\s+|have\s+)?"
                            r"(?:saved|stored|recorded|records|saves|stores)\b", re.I)
#: A bare ratio: the question asks which way round it is read. (Follow-up of #3712: a bare "which way" ("which way:
#: above or below shading?") and "invert" ("invert the colours") are not; "on top" counts only "of the ratio", or
#: with BOTH tickers each put on top, built per question in `_ratio_way`. Leftovers of #3743: "flip the ratio's
#: colour" is the colour's; "AAPL on top of the chart as an overlay" is the pane's.)
_RATIO_WAY = re.compile(r"\bway\s+round\b|\bother\s+way\b|\b(?:this|the)\s+chart['’]s\s+close\b|"
                        r"\bchart\s+symbol['’]?s?\s+close\b|\bnumerator\b|\bdenominator\b|"
                        r"\b(?:invert|flip|reverse)\s+(?:the\s+)?ratio\b(?!['’]s)|\binverted\s+ratio\b|"
                        r"\b(?:top|bottom)\s+of\s+the\s+ratio\b(?!['’]s)|\bwhich\s+(?:symbol|ticker|one)\s+(?:goes\s+)?"
                        r"(?:on\s+top|first|divides|is\s+divided)\b", re.I)
#: ⭐⭐ (follow-up of #3712) A QUESTION ASKS WHAT A WORD MEANS ONLY WHEN THE WORD IS ITS SUBJECT: the define word sits
#: on the term ("What should a WR7 bar mean", "which reading of WR7", "define HVE"), never a few words away from it
#: ("What does pocket pivot mean to you here, alongside HVE?", "For the stop beside WR7, which rule: 2 ATR or 3 ATR?",
#: "Which version of the HVE alert", "What should the target for the double bottom mean"). `{T}` is the row's term.
_ART = r"(?:(?:an?|the|each|every)\s+)?"
_NOUN = r"(?:\s+(?:bars?|markers?|signals?|candles?|days?|readings?|tests?))?"
_TERMS = r"(?:{T})(?:\s*(?:,|and|or|,\s*and)\s*(?:{T}))*"
_DEFINE_ON = (
    rf"\bwhat\s+(?:does|do|should|would|is|are)\s+{_ART}{_TERMS}{_NOUN}\s+(?:mean|stand\s+for|mark|count|test)\b",
    rf"\b(?:meaning|definition|reading|version|rule)s?\s+(?:of|for)\s+{_ART}{_TERMS}{_NOUN}(?![\w-])\s*(?:[?,.:;]|$|\s+(?:do|you|should|would|is|are|here|to)\b)",
    rf"\bwhich\s+(?:reading|rule|version|definition)\s+(?:of\s+|for\s+)?{_ART}{_TERMS}{_NOUN}(?![\w-])\s*(?:[?,.:;]|$|\s+(?:do|you|should|would|is|are|here|to)\b)",
    rf"\b(?:define|spell(?:ed)?\s+out|explain)\s+(?:what\s+)?{_ART}{_TERMS}",
    rf"\bwhat\s+{_ART}{_TERMS}{_NOUN}\s+(?:means?|stands?\s+for)\b",
    rf"\b(?:how|should|is|are)\s+{_ART}{_TERMS}{_NOUN}\s+(?:be\s+)?defined\b",
    rf"{_TERMS}{_NOUN}\s*(?:\?\s*)?(?:[^.?]{{0,30}}[.?]\s*)?(?:they|it|these|those)\s+(?:aren['’]?t|are\s+not|isn['’]?t|is\s+not)\s+(?:a\s+)?terms?\s+I\s+(?:know|recogni[sz]e)\b",
)


@functools.lru_cache(maxsize=1)
def load() -> Dict[str, Any]:
    data = json.loads(PATH.read_text(encoding="utf-8"))
    if data.get("contract") != CONTRACT:
        raise ValueError(f"door_readings.json: contract {data.get('contract')!r} != {CONTRACT!r}")
    return data


def _vocabulary() -> Dict[str, Mapping[str, Any]]:
    from api.services import definition_conversation as dc        # noqa: PLC0415 -- the door imports this module
    return dc.formula_data_reads()


def recorded_twin(ticker: str, vocabulary: Optional[Mapping[str, Mapping[str, Any]]] = None) -> Optional[str]:
    """The RECORDED daily read of a CURRENT read (its field with ``_RECORDED``), or None."""
    vocabulary = _vocabulary() if vocabulary is None else vocabulary
    row = vocabulary.get(ticker) or {}
    if not row.get("current"):
        return None
    want = f"{row.get('field')}_RECORDED"
    return next((t for t, r in vocabulary.items() if r.get("field") == want), None)


def _short(words: Any) -> str:
    return str(words or "").split(" (")[0]


def ratio_reading(message: Any) -> Optional[Dict[str, Any]]:
    """The reading of a bare two-ticker ratio, or None."""
    m = _RATIO.match(str(message or ""))
    if not m:
        return None
    from api.services import conversation_preflight as cp
    a, b = m.group(1).upper(), m.group(2).upper()
    if a == b or cp.named_tickers(f"{a}/{b}", {}) != [a, b]:
        return None
    return {"id": "ratio", "wrote": m.group(0).strip(), "words": [a, b],
            "build": f"sym('{a}', close) / sym('{b}', close), in its own pane, each symbol read by name",
            "said": f"{a}'s close divided by {b}'s close, each read by name, so it draws the same on any chart",
            "offer": f"the other way round ({b} / {a})", "reads": [a, b]}


def current_readings(message: Any, vocabulary: Optional[Mapping[str, Mapping[str, Any]]] = None) -> List[Dict[str, Any]]:
    """The current levels a request names that UCT also records daily, when it does not ask for their past."""
    text = str(message or "")
    if _HISTORY_ASKED.search(text):
        return []
    vocabulary = _vocabulary() if vocabulary is None else vocabulary
    out = []
    for row in load().get("current") or []:
        m = re.search(row["words"], text, re.I)
        reads = [t for t in row["reads"] if t in vocabulary]
        if not m or not reads:
            continue
        twins = [recorded_twin(t, vocabulary) for t in reads]
        if not all(twins):
            continue
        first = _short(vocabulary[reads[0]].get("words"))
        build = (f"sym('{reads[0]}', close)" if len(reads) == 1 else
                 " and ".join(f"sym('{t}', close)" for t in reads) + " (the level and its edges)")
        out.append({"id": "current:" + reads[0], "wrote": m.group(0), "words": [row["words"]],
                    "build": f"{build}, compared only with this bar (a current level has no past values)",
                    "said": f"{first}, today's level only (UCT's current read is never drawn on past bars)",
                    "offer": f"the level as UCT recorded it after each session, a line with history ({', '.join(twins)})",
                    "reads": reads})
    return out


def build_of(row: Mapping[str, Any]) -> str:
    """⭐⭐ (live verify of #3712, T111) What the model is handed to build: the row's words and, for a row with a `tree`,
    that tree printed as the formula it writes. The tree is the authority: the prose said "within 60 bars" and "a higher
    high between them" and was built as two checks that always pass (a bars-since of the newest pivot, always 0; the
    highest high of 60 bars over the lows, always above them)."""
    if not row.get("tree"):
        return str(row["build"])
    from api.services import definition_concierge                 # noqa: PLC0415
    return f"{row['build']}. Exactly: {definition_concierge.formula_for(row['tree'])}"


def readings(message: Any, vocabulary: Optional[Mapping[str, Mapping[str, Any]]] = None) -> List[Dict[str, Any]]:
    """Every stated reading a request names: the listed words, a bare ratio, the current levels."""
    text = str(message or "")
    out: List[Dict[str, Any]] = []
    for row in load().get("readings") or []:
        m = re.search(row["match"], text, re.I)
        if m and not (row.get("unless") and re.search(row["unless"], text, re.I)):
            out.append({**row, "build": build_of(row), "wrote": m.group(0), "words": [row["match"]]})
    ratio = ratio_reading(text)
    if ratio:
        out.append(ratio)
    return out + current_readings(text, vocabulary)


def turn_notes(message: Any) -> Dict[str, Any]:
    """What the assistant is told about the readings of this request, or {}."""
    found = readings(message)
    if not found:
        return {}
    return {"stated_readings": [{"wrote": r["wrote"], "build": r["build"], "said": r["said"], "offer": r["offer"],
                                 "rule": READING_RULE} for r in found]}


def _question_text(envelope: Mapping[str, Any]) -> str:
    parts: List[str] = []
    for q in envelope.get("questions") or []:
        if isinstance(q, Mapping):
            parts.append(str(q.get("text") or ""))
            parts += [str(c) for c in q.get("choices") or []]
    return " ".join(parts + [str(envelope.get("reply") or "")])


def _choices(envelope: Mapping[str, Any]) -> List[str]:
    return [str(c) for q in envelope.get("questions") or [] if isinstance(q, Mapping) for c in q.get("choices") or []]


def _both_ways(a: str, b: str, said: str) -> bool:
    def way(x: str, y: str) -> bool:
        return bool(re.search(rf"\b{re.escape(x)}\b[^/?]{{0,20}}/\s*\$?{re.escape(y)}\b", said, re.I))
    return way(a, b) and way(b, a)


def _ratio_way(a: str, b: str, said: str) -> bool:
    """Which way round a ratio is read: the words for it, both orders written out, or BOTH tickers put "on top"
    (one ticker on top of the chart is where it is drawn, not which way round)."""
    if _RATIO_WAY.search(said) or _both_ways(a, b, said):
        return True
    return all(re.search(rf"\b{re.escape(t)}\b\s+(?:be\s+|go\s+|goes\s+|sit\s+|sits\s+)?on\s+(?:the\s+)?(?:top|bottom)\b",
                         said, re.I) for t in (a, b))


def defines(term: str, said: str) -> bool:
    """⭐⭐ Does the question ask what ``term`` (a pattern) MEANS, with the term as its subject (`_DEFINE_ON`)?"""
    return any(re.search(p.replace("{T}", term), said, re.I) for p in _DEFINE_ON)


def _term(r: Mapping[str, Any]) -> str:
    """The pattern a question names a listed reading by (``named``; its ``match`` when it has none)."""
    return str(r.get("named") or r.get("match") or r["words"][0])


def offers_alternatives(r: Mapping[str, Any], said: str, choices: Optional[List[str]] = None) -> bool:
    """⭐⭐ Does this question offer the reading's ALTERNATIVES (the other way round, current or recorded, what the
    word means with the word as its subject, the row's own `asks`)? Repeating the word is not enough: a question about
    the pane, the scale, the colour, the alert, a stop or another word in the same request is the model's to ask."""
    if r["id"] == "ratio":
        a, b = r["reads"]
        return _ratio_way(a, b, said)
    if r["id"].startswith("current:"):
        return bool(_WHICH_READ.search(said) or _CURRENT_OR_RECORDED.search(said)
                    or (_CURRENT_WORD.search(said) and _RECORDED_LINE.search(said)) or _split(choices or []))
    if sum(bool(re.search(e, said, re.I)) for e in r.get("either") or ()) >= 2:
        return True                       # two of the reading's choices named (two universes): the alternatives
    return defines(_term(r), said) or bool(r.get("asks") and re.search(r["asks"], said, re.I))


def _split(choices: List[str]) -> bool:
    """Choices that split the current level from the recorded line: one names the current level, another (that does
    not) the recorded one."""
    cur = [bool(_CURRENT_WORD.search(c)) for c in choices]
    rec = [bool(_RECORDED_WORD.search(c)) and not cur[i] for i, c in enumerate(choices)]
    return any(cur) and any(rec)


def _asked_about(r: Mapping[str, Any], said: str, choices: Optional[List[str]] = None) -> bool:
    """Is this question about the reading itself: it names the word (a ticker or "ratio" for a ratio; the row's
    ``named`` for a listed word) AND offers its alternatives?"""
    if r["id"] == "ratio":
        named = any(re.search(rf"\b{re.escape(t)}\b", said, re.I) for t in r["reads"]) or bool(
            re.search(r"\bratio\b", said, re.I))
    elif r["id"].startswith("current:"):
        named = any(re.search(w, said, re.I) for w in r["words"]) or r["wrote"].lower() in said.lower()
    else:
        named = bool(re.search(_term(r), said, re.I)) or r["wrote"].lower() in said.lower()
    return named and offers_alternatives(r, said, choices)


def asked_about(envelope: Mapping[str, Any], message: Any) -> Optional[Dict[str, Any]]:
    """The stated reading a clarify question offers the alternatives of, or None."""
    if envelope.get("disposition") != "clarify":
        return None
    said = _question_text(envelope)
    return next((r for r in readings(message) if _asked_about(r, said, _choices(envelope))), None)


def check_questions(envelope: Mapping[str, Any], message: Any, *, final: bool = False) -> None:
    """⭐⭐ A QUESTION THAT OFFERS THE ALTERNATIVES OF A WORD WITH A STATED READING IS REFUSED, with the build as the
    repair (T143, T179, T180, T099, T049, T111, T189). Any other question, even one that repeats the word, is the
    model's to ask.

    ⭐⭐ FAIL SOFT (coordinator's ruling for every wording gate, follow-up of #3712): this gate may refuse attempts
    1..n-1 to get the build; on the LAST attempt (``final``) it never dead-ends: the question ships as asked, a
    question the member can answer. (#3701 adds the door's shared `fail_soft` helper and `SOFT_GATES`; when it lands
    this gate belongs in that set and the ``final`` argument here is that helper's to pass.)"""
    if envelope.get("disposition") != "clarify":
        return
    said = _question_text(envelope)
    for r in readings(message):
        if _asked_about(r, said, _choices(envelope)):
            if final:
                return                    # the last attempt: the question ships as asked (fail soft)
            from api.services import definition_conversation as dc
            raise dc._Refused(
                GATE,
                f"\"{r['wrote']}\" has ONE stated reading at UCT: do not ask about it. Build {r['build']} "
                f"(disposition change), say in `reply` that it is read as {r['said']}, and offer in one more sentence {r['offer']}.")


def _built_with(r: Mapping[str, Any], trees: List[Any]) -> bool:
    from api.services import definition_conversation as dc
    nodes = [n for t in trees for n in dc._walk(t) if isinstance(n, Mapping)]
    if r.get("reads"):
        syms = {str(n.get("value")).upper() for n in nodes if n.get("type") == "sym"}
        return all(str(t).upper() in syms for t in r["reads"][:1 if r["id"].startswith("current:") else None])
    if r.get("tree"):
        # ⭐⭐ (review of #3751) a reading with ONE tree is built only when that tree is: a double bottom built with the
        # member's 10% rally (or the model's own numbers) is never told it was read with the stated 5%
        key = json.dumps(r["tree"], sort_keys=True)
        return any(json.dumps(n, sort_keys=True) == key for n in nodes)
    calls = {n.get("name") for n in nodes if n.get("type") == "call"}
    return bool(set(r.get("holds") or ()) & calls)


def door_notes(envelope: Mapping[str, Any], message: Any) -> List[Dict[str, Any]]:
    """The member's sentence for each stated reading a change was built to: what it was read as, and the other way."""
    if envelope.get("disposition") != "change":
        return []
    from api.services import definition_conversation as dc
    trees = [t for _k, t in dc._patch_outputs(envelope)]
    out = []
    for r in readings(message):
        if _built_with(r, trees):
            text = f"“{r['wrote']}” is read as {r['said']}. Ask for {r['offer']} instead."
            out.append({"text": text[:300]})
    return out
