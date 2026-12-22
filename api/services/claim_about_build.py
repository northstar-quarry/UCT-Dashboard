"""⭐⭐ (2026-12-22) A SENTENCE ABOUT THE BUILD IS NOT A CLAIM THAT UCT LACKS A SERIES (`data_catalogue.false_claims`).

Rig traces to 22 Dec (local, never in the repo): the false-claim gate sent 12 JavaScript drafts back in about 6,000
turns. 9 of the 12 sentences said UCT (or the chart) does not hold or read something, and still do. 3 said how the build
works, and each cost the turn its one repair call:


- "... and UCT's RS rating is not one of the rules." The rule set of the build (the house trend template has seven
  rules). The repair ordered the series in; it came back required on every bar, and a series with a few sessions of
  history blanked the whole indicator (graded 41 where the same ask left alone grades 72-78).
- "The share count is not capped by the account ..." What the build does with a number of its own.
- "Sessions UCT did not record, or with no call open interest, show as gaps." Where the drawing has no value.

Over every saved answer of those runs (8,347 distinct): 49 held a sentence the gate reads as a false claim, 45 still do
(each says UCT, its alerts or the chart does not hold or cannot read something); the 4 that no longer do are the three
above and "... skipping days with no implied-volatility reading".

So three shapes are read as talk about the build, each only when its clause has NO word about what UCT holds (has,
holds, serves, reads, data, available ...: the caller says so, `holding`), so "is not one of the rules because UCT has no
RS Rating" is judged exactly as before. `DOOR_CLAIM_ABOUT_BUILD=off`: nothing here is read, the gate as it was.

⛔ No function here raises, makes a model call or reads a clock.
"""
from __future__ import annotations

import os
import re
from typing import Any

#: a part of a build, named for the data it reads ("the RS Rating rule")
_PART = r"(?:rule|condition|criteri(?:on|a)|filter|check|test|requirement|step)s?"
_IS_NOT = r"(?:\b(?:is|are|was|were)\s+(?:not|never)|\b(?:is|are|was|were)n['’]t)"
#: no other "not" between the name and the one read here: the first absence after the name is the one judged
_NO_NOT = r"(?:(?!\b(?:not|never|unavailable|cannot|nor|no)\b|n['’]t)[^.;:!?])"
#: "... is not one of the rules", "... isn't among its seven conditions", "... is not a rule here"
_NOT_AMONG = re.compile(
    r"^" + _NO_NOT + r"{0,40}?" + _IS_NOT + r"\s+(?:one\s+of|any\s+of|among|in|an?)\s+"
    r"(?:(?:the|its|these|those|th(?:is|e)\s+[\w-]+['’]s)\s+)?(?:[\w-]+\s+){0,2}?" + _PART + r"\b", re.I)
#: what a build does to a number of its own ("is not capped by the account"): never a word for holding or showing data
_BUILD_VERBS = (r"(?:capped|limited|clamped|rounded|smoothed|scaled|adjusted|normali[sz]ed|annuali[sz]ed|"
                r"compared|changed|affected|reset|required|needed)")
_NOT_DONE_TO_IT = re.compile(r"^" + _NO_NOT + r"{0,40}?" + _IS_NOT + r"\s+" + _BUILD_VERBS + r"\b", re.I)
#: the absence said BEFORE a name (`data_catalogue._ABSENT_BEFORE`'s words)
_NEGATED = re.compile(r"\b(?:no|not|never|without|nor|lacks?|lacking)\b|n['’]t\b", re.I)
#: the bars (or symbols) that have no value of it: "sessions with no call open interest", "days without short interest"
_UNITS = r"(?:sessions?|bars?|days?|weeks?|months?|dates?|candles?|symbols?|stocks?|tickers?)"
_UNITS_WITHOUT = re.compile(
    r"^.*\b(" + _UNITS + r")\b[^.;:!?]{0,50}?\b(?:with\s+no|without|(?:that|which)\s+ha(?:ve|s|d)\s+no|having\s+no)"
    r"(?:\s+[\w/-]+){0,2}\s*$", re.I | re.S)       # the LAST such bars before the name
#: ... and what the build does there
_DRAWS_NOTHING = re.compile(r"\b(?:gaps?|blank|empty|nothing|skip(?:s|ped|ping)?|left\s+out|no\s+(?:value|line|mark|bar)s?)\b",
                            re.I)

#: what a repair that adds a series is told about a series with little history (`data_catalogue.repair_note`)
SHORT_HISTORY_RULE = (" A series may hold only recent sessions. Never make it a rule that every bar must pass by default: "
                      "everything before its first value would go blank. Use it only on the bars where it has a value, "
                      "judge the earlier bars on the other rules, and say in `reply` which bars it does not cover.")


def enabled() -> bool:
    return os.environ.get("DOOR_CLAIM_ABOUT_BUILD", "1").strip().lower() not in ("0", "false", "off", "no")


def not_among_the_rules(after: Any, holding: bool = False) -> bool:
    """Does the text AFTER a series' name, in its clause, say it is not one of the build's rules? Never when the clause
    speaks of what UCT holds (``holding``)."""
    try:
        return bool(enabled() and not holding and isinstance(after, str) and _NOT_AMONG.search(after))
    except Exception:                                  # noqa: BLE001 -- a reading never breaks a turn
        return False


def how_it_is_built(before: Any, after: Any, holding: Any = None) -> bool:
    """Is the clause around a series' name (``before`` it, ``after`` it) about what the BUILD does with a number, or
    where its drawing has no value, and not about what UCT holds? ``holding``: the caller's pattern for a word about
    what UCT holds (`data_catalogue._HOLDING`); such a word beside the name makes it a claim about the data again."""
    try:
        if not enabled() or not isinstance(before, str) or not isinstance(after, str):
            return False
        held = (lambda text: bool(holding.search(text))) if holding is not None else (lambda text: False)
        if held(after):
            return False
        bars = _UNITS_WITHOUT.search(before)
        # "<bars> with no <name>": the words from those bars on are the name's own; what the build does there is said
        # before or after ("skipping days with no ...", "... show as gaps")
        if bars and not held(before[bars.start(1):]) and (_DRAWS_NOTHING.search(after) or _DRAWS_NOTHING.search(before)):
            return True
        return bool(not held(before) and not _NEGATED.search(before[-50:]) and _NOT_DONE_TO_IT.search(after))
    except Exception:                                  # noqa: BLE001
        return False


def short_history_rule() -> str:
    """`SHORT_HISTORY_RULE`, or "" when the switch is off."""
    return SHORT_HISTORY_RULE if enabled() else ""
