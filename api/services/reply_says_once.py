"""⭐⭐ (2026-12-19, dev asks M012, M018, L033, K003, K030 and M030) A REPLY SAYS A THING ONCE.

Six graders' notes named a reply that repeats itself. Read against the saved turns, three of the sources are exact and
are closed here, each a pure function that never raises:

* ``without_twin_sentences``: a sentence that is, letter for letter (case and spacing aside), an earlier sentence of the
  same reply is said once.
* ``without_repeated_offer`` (M030): the closing offer ("Want the fill to darken as the bands widen?") the assistant
  already made on an earlier turn, word for word, is not made again after the member moved on to something else. An
  offer the member just answered ("yes", "sure", "no") is left as written.
* ``unchanged_once`` (K003, K030): a no-change answer whose own words say nothing changed ("so nothing needed
  changing", "Nothing else changed.") is not followed by UCT's line saying it again
  (`script_conversation.unchanged_answer`).
* ``sentence_end`` (M012's stray "They stand."): one of UCT's list items cut at its length limit ends at the last
  whole sentence it holds, never two words into the next one (`script_conversation.whole_item`).

⛔ NOT done here, on purpose: the same LIMIT said in the assistant's words and again in UCT's "Not included:" line
(M012, M018, L033). The two share no exact text, and UCT's line is the one the member is owed, so only a guess could
drop either.

``DOOR_REPLY_SAYS_ONCE=off`` (0 / false / off / no) is the kill switch: every function then returns what it was given.
"""
from __future__ import annotations

import os
import re
from typing import Any, List, Mapping, Optional

ENV = "DOOR_REPLY_SAYS_ONCE"

#: a sentence ends at . ! or ? before whitespace or the end (`reply_voice._SENTENCE`: digit- and name-safe)
_SENTENCE = re.compile(r"\S.*?(?:[.!?](?=\s|$)|$)", re.S)
#: a twin shorter than this many words is not judged (an abbreviation's stop can end a "sentence")
TWIN_MIN_WORDS = 3
#: how an offer opens
_OFFER = re.compile(r"^(?:want|should\s+i|shall\s+i|would\s+you\s+like)\b", re.I)
#: the member answering the offer just made, in a few words
_ANSWERS = re.compile(r"^\W*(?:yes|yeah|yep|yup|ya|sure|ok|okay|k|please|pls|do\s+it|do\s+that|go\s+ahead|go\s+for\s+it|"
                      r"sounds\s+good|absolutely|definitely|of\s+course|why\s+not|add\s+it|add\s+that|no|nope|nah|"
                      r"not\s+now|no\s+thanks)\b", re.I)
ANSWER_MAX_WORDS = 6
#: the assistant's own words that nothing changed, in the forms `script_conversation._SAYS_UNCHANGED` does not read.
#: ⭐ (2026-12-21, rig M028) "Nothing in the script needed to change." / "so nothing in the script needs to change" were
#: followed by UCT's "Nothing in the script changed.": the words may name what did not change (the script, indicator, code)
_NOTHING_CHANGED = re.compile(r"\bnothing\s+(?:else\s+)?(?:(?:in|on|about)\s+(?:the|your|this)\s+(?:script|indicator|code|chart)\s+)?"
                              r"(?:(?:was|has|had|is)\s+)?(?:need(?:ed|s)\s+(?:changing|to\s+change|"
                              r"to\s+be\s+changed)|changed)\b|\bno\s+changes?\s+(?:(?:was|were|is|are)\s+)?needed\b", re.I)
#: ...said as a sentence of its own ("Nothing else changed."): UCT's line is that sentence, said in UCT's words
_BARE_NOTHING_CHANGED = re.compile(r"^nothing\s+(?:else\s+)?(?:(?:was|has)\s+)?changed[.!]?$", re.I)


def on() -> bool:
    return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


def _key(sentence: str) -> str:
    return re.sub(r"\s+", " ", sentence).strip().lower()


def _without(text: str, spans: List["tuple[int, int]"]) -> str:
    """``text`` with each ``(start, end)`` taken out, the words either side one space apart."""
    for start, end in sorted(spans, reverse=True):
        head, tail = text[:start].rstrip(), text[end:].lstrip()
        text = f"{head} {tail}".strip() if head and tail else (head or tail)
    return text


def without_twin_sentences(said: Any) -> Any:
    """``said`` without a sentence that is word for word an earlier sentence of it (the first is kept)."""
    try:
        if not on() or not isinstance(said, str) or not said.strip():
            return said
        seen, drop = set(), []
        for m in _SENTENCE.finditer(said):
            key = _key(m.group(0))
            if len(key.split()) < TWIN_MIN_WORDS:
                continue
            if key in seen:
                drop.append((m.start(), m.end()))
            seen.add(key)
        return _without(said, drop) if drop else said
    except Exception:                                   # noqa: BLE001
        return said


def _closing_offer(text: Any) -> "Optional[tuple[int, int, str]]":
    """``(start, end, sentence)`` of the reply's offer: its last sentence that is a question and opens like one."""
    if not isinstance(text, str):
        return None
    for m in reversed(list(_SENTENCE.finditer(text))):
        s = m.group(0).strip()
        if s.endswith("?"):
            return (m.start(), m.end(), s) if _OFFER.match(s) else None
    return None


def answers_an_offer(message: Any) -> bool:
    """Is the member's message an answer to an offer ("yes", "sure, do it", "no thanks"), not a new ask?"""
    text = message if isinstance(message, str) else ""
    return bool(_ANSWERS.match(text)) and len(text.split()) <= ANSWER_MAX_WORDS


def without_repeated_offer(said: Any, message: Any, turns: Any) -> Any:
    """``said`` without its closing offer when an earlier assistant turn closed on the same offer, word for word, and
    the member's ``message`` did not answer it. A reply that is only the offer keeps it."""
    try:
        if not on() or not isinstance(said, str):
            return said
        offer = _closing_offer(said)
        if offer is None or answers_an_offer(message):
            return said
        earlier = [_closing_offer(t.get("text")) for t in (turns or [])
                   if isinstance(t, Mapping) and t.get("role") == "assistant"]
        if not any(e is not None and _key(e[2]) == _key(offer[2]) for e in earlier):
            return said
        rest = _without(said, [(offer[0], offer[1])])
        return rest if rest.strip() else said
    except Exception:                                   # noqa: BLE001
        return said


#: UCT's own notes that stay true from one turn to the next: where a far mark is, and how many drawings are kept
_FAR_MARK = re.compile(r"(?:;\s+|(?<![^.!?]\s))(the (?:newest|latest) [^;.]*?(?:is|are) further back than the chart first shows: scroll back on the chart to see (?:it|them))",
                       re.I)
#: each mark of such a note, with its date; and a mark said to have never fired
_FAR_ONE = re.compile(r"the (?:newest|latest) `?([^`,;]+?)`?(?: signal)?, on (\d{1,2} [A-Z][a-z]{2}(?: \d{4})?)", re.I)
_SILENT = re.compile(r";\s+`?([^`;.:]{1,60}?)`? has not fired(?=[;.])")
_SAID_SILENT = re.compile(r"`?([^`;.:]{1,60}?)`? (?:has not fired|never fired)\b")
_KEPT_NEWEST = re.compile(r"It keeps only the newest (\d+) [^.]*?: older ones are removed as new ones are drawn, so history further "
                          r"back is not marked\.")


def without_known_notes(said: Any, turns: Any) -> Any:
    """⭐ (2027-01-01, two blind conversations: the same two notes closed every follow-up) ``said`` without a note of UCT's an
    earlier reply already gave: a far mark at the same date (each mark of the note, in any order), a mark that has still never
    fired (or one named after it: "Turns heat wave"), or a cap on the drawings whose number an
    earlier reply named. A changed date or number is news, and is said."""
    try:
        if not on() or not isinstance(said, str):
            return said
        earlier = [t["text"] for t in (turns or []) if isinstance(t, Mapping) and t.get("role") == "assistant"
                   and isinstance(t.get("text"), str)]
        if not earlier:
            return said
        far = {(n.lower(), d) for e in earlier for m in _FAR_MARK.finditer(e) for n, d in _FAR_ONE.findall(m.group(1))}
        silent = {n.strip().lower() for e in earlier for n in _SAID_SILENT.findall(e)}
        drop = [(m.start(), m.end()) for m in _FAR_MARK.finditer(said) if m.group(0).startswith(";")
                and (ones := {(n.lower(), d) for n, d in _FAR_ONE.findall(m.group(1))}) and ones <= far]
        drop = sorted(drop + [(m.start(), m.end()) for m in _SILENT.finditer(said) if any(n and n in m.group(1).lower() for n in silent)])
        out = said
        for a, b in reversed(drop):
            out = out[:a] + out[b:]
        kept = [(m.start(), m.end()) for m in _KEPT_NEWEST.finditer(out)
                if any(re.search(rf"\bnewest {m.group(1)}\b", e) for e in earlier)]
        out = _without(out, kept) if kept else out
        return out if out.strip() else said
    except Exception:                                   # noqa: BLE001
        return said


def once(said: Any, message: Any = None, turns: Any = None) -> Any:
    """All three: no sentence twice in the reply, no note an earlier reply gave, no offer the member already left behind."""
    return without_repeated_offer(without_known_notes(without_twin_sentences(said), turns), message, turns)


def unchanged_once(said: Any, line: str) -> Optional[str]:
    """For a no-change answer: ``said`` when its own words already say nothing changed (a bare "Nothing else changed."
    becomes UCT's ``line``, so the line is still said, once). None when they do not: the caller adds its line."""
    try:
        if not on() or not isinstance(said, str) or not _NOTHING_CHANGED.search(said):
            return None
        bare = [m for m in _SENTENCE.finditer(said) if _BARE_NOTHING_CHANGED.match(m.group(0).strip())]
        if not bare:
            return said
        out = _without(said, [(m.start(), m.end()) for m in bare[1:]])      # (spans after the first: it does not move)
        return out[:bare[0].start()] + line + out[bare[0].end():]
    except Exception:                                   # noqa: BLE001
        return None


def sentence_end(head: Any, floor: int = 40) -> int:
    """Where the last WHOLE sentence of a cut ``head`` ends (the index of its stop), when one ends past ``floor``;
    else -1. What follows that stop in a cut text is the start of a sentence the cut did not keep."""
    try:
        if not on() or not isinstance(head, str):
            return -1
        ends = [m.start() for m in re.finditer(r"[.!?](?=\s+[A-Z])", head)]
        return ends[-1] if ends and ends[-1] > floor else -1
    except Exception:                                   # noqa: BLE001
        return -1
