"""⭐⭐ (2026-12-22, 937 graded builds read: 28 shipped "Not added yet: ..." with an "Add the rest" press, all 28 scored low)
THE NOT-ADDED LIST NAMES ONLY WHAT THE BUILD DOES NOT HAVE.

Where those 28 came from, read off the saved runs:

  * 12 (two short table / setup asks) were the seven-part cap telling the writer to leave parts out. `whole_ask` (merged the
    same day) ended that: none of the 14 runs after it left a part out.
  * 11 were pieces of a pasted study cut at its semicolons, and 2 were one bare word of a pair. `door_reply_facts` (merged)
    ended those.
  * 3 were long specs the cap cut (another change's, open as this is written).
  * What is left is the list itself being wrong over a build that HAS the part: a part asking that every row can be
    switched, said to be missing under a table whose seven rows each have an on/off setting, and half of a rule about a
    one-letter grade (cut at its "and"), said to be missing under a program that marks that grade. Each was said, offered
    as a press, and marked down as a false statement about a right build.

So the list is mended before it is said (`mended`), on evidence in the program, for the writer's own `later` list and for the
door's list by name alike. An entry is dropped when:

  * `named`: one name the program declares (a setting's or an output's label, the first cell of a table row) holds every word
    of the entry. A writer that left "cash flow" for later and wrote a `Cash flow` row anyway.
  * `switch`: the entry asks only that things can be switched ("each row with its own switch") and the program declares at least
    `SWITCHES` on/off settings.
  * `code`: the entry is program text, not a part: an index or an assignment anywhere (`wasUp[1]`), and in an ask that
    holds pasted code (`door_reply_facts.holds_code`) a call or a bare identifier of that code (`Average(x, 40)`, `loudBar`).
  * `clause` (the door's list by name only, never the writer's): the entry is a rule about something too short to be read
    off a program ("B when drift"): `output_budget.unbuilt_parts` already stays silent on a short name, and half of its
    rule is not a part.

Anything else stays listed, in the member's words, with its press. When nothing is left there is no line and no press. What
was dropped is traced by its reason only (`traced`: `js:later_mended`), never by the member's words.

No second writer call is made here. The saved runs gave no case for one on today's master: the short asks that left a
buildable part out no longer do, and the one short ask still listed had already used its repair and 68 s of its turn.

Kill switch: `DOOR_DEFERRED_MEND=off` (the list as it was). `DOOR_UNBUILT_NAMED_ONLY=off` (`door_reply_facts`: the door's
list by name as it was before that module) also leaves the list by name unmended. Deterministic. No model call. Never raises.
"""
from __future__ import annotations

import contextvars
import os
import re
from typing import Any, List, Mapping, Optional, Tuple

MEND_ENV = "DOOR_DEFERRED_MEND"
#: the trace key of the JavaScript lane (`definition_conversation.JS_STEP_FLAGS`): the reasons entries were dropped for
TRACE_KEY = "later_mended"
#: this many on/off settings make "each row with its own switch" a thing the program has
SWITCHES = 2

#: words of an entry that name nothing (articles, asking verbs, joiners)
_STOP = frozenset("""a an the and or plus also then with of for to on in at by from as its it this that these those my me i
want would like please add show plot draw mark make give put display each every when whenever if is are be than into one all
some any new same own their them there here just only""".split())
_WORD = re.compile(r"[a-z][a-z0-9%]{2,}")
#: a name the program declares: a label of a setting or an output, or the first cell of a table row
_LABEL = re.compile(r"""\blabel\s*:\s*(['"`])((?:(?!\1)[^\\\n])*)\1""")
_ROW_NAME = re.compile(r"""\[\s*(['"`])((?:(?!\1)[^\\\n])*)\1\s*[,\]]""")
_BOOL_INPUT = re.compile(r"""\btype\s*:\s*(['"`])bool\1""")
_COMMENT = re.compile(r"//[^\n]*|/\*.*?\*/", re.S)

#: an entry that only asks for switches: every word is one of these, and at least one says "switch"
_SWITCH_WORD = re.compile(r"^(?:switch\w*|toggl\w*|optional|hideable)$")
_SWITCH_SCOPE = frozenset("""every each all row rows section sections line lines part parts item items one its own with a an the
of and to be can made is are individually separately on off""".split())

#: program text in any ask: an index (`x[1]`, `close[2]`) or an assignment / equality
_INDEXED = re.compile(r"[A-Za-z_]\w*\[[^\]]*\]|:=|==|(?<![<>=!])=(?![=>])")
#: program text in an ask that holds pasted code: a call (`Name(...)`, `a.b(`) or a comparison
_CALL = re.compile(r"[A-Za-z_][\w.]*\(|[<>]")
#: a bare identifier as code writes one: `dryUp`, `DryUp`, `stop_dist`
_IDENTIFIER = re.compile(r"^(?:[A-Za-z]+_\w+|[a-z]+[A-Z]\w*|[A-Z][a-z0-9]+[A-Z]\w*)$")

#: a rule word; an entry with one after a subject too short to read off a program is half of a rule
_RULE_WORD = re.compile(r"\b(?:when|whenever|if|while|unless|until)\b", re.I)

_DROPPED: "contextvars.ContextVar[Tuple[str, ...]]" = contextvars.ContextVar("door_later_mended", default=())


def on() -> bool:
    try:
        return (os.environ.get(MEND_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                              # noqa: BLE001
        return True


def names(source: Any) -> List[str]:
    """The names a program declares, lower-cased: every `label:` value and the first cell of every table row. Comments are
    not read. Never raises ([])."""
    try:
        code = _COMMENT.sub(" ", source) if isinstance(source, str) else ""
        found = [m.group(2) for m in _LABEL.finditer(code)] + [m.group(2) for m in _ROW_NAME.finditer(code)]
        return [re.sub(r"\s+", " ", n).strip().lower() for n in found if re.search(r"[A-Za-z]", n)]
    except Exception:                              # noqa: BLE001
        return []


def _words(entry: str) -> List[str]:
    return [w for w in _WORD.findall(entry.lower()) if w not in _STOP]


def _in_name(word: str, name: str) -> bool:
    """Is this word of an entry one of the name's own words: whole, or in the plural ("bases" for "base")?"""
    stem = word[:-1] if len(word) > 3 and word.endswith("s") else word
    return re.search(r"(?<![a-z0-9])" + re.escape(stem) + r"(?:e?s)?(?![a-z0-9])", name) is not None


def named(entry: str, declared: List[str]) -> bool:
    """Does ONE declared name hold every word of the entry? An entry with no word of its own is never named."""
    words = _words(entry)
    return bool(words) and any(all(_in_name(w, name) for w in words) for name in declared)


def switch_only(entry: str) -> bool:
    """Does the entry ask only that things can be switched on and off ("each row with its own switch")?"""
    words = re.findall(r"[a-z]+", entry.lower())
    return (bool(words) and any(_SWITCH_WORD.match(w) for w in words)
            and all(_SWITCH_WORD.match(w) or w in _SWITCH_SCOPE for w in words))


def switches(source: Any) -> int:
    """How many on/off settings the program declares."""
    return len(_BOOL_INPUT.findall(_COMMENT.sub(" ", source))) if isinstance(source, str) else 0


def code_token(entry: str, asked: Any) -> bool:
    """Is the entry program text and not a part of an ask: an index or an assignment anywhere, and in an ask that holds
    pasted code a call, a comparison or a bare identifier that code uses?"""
    if _INDEXED.search(entry):
        return True
    from api.services import door_reply_facts      # noqa: PLC0415 -- one reading of "the ask holds code"
    if not door_reply_facts.holds_code(asked):
        return False
    text = entry.strip()
    return bool(_CALL.search(text)) or (bool(_IDENTIFIER.match(text))
                                        and re.search(r"(?<![\w])" + re.escape(text) + r"(?![\w])", str(asked)) is not None)


def short_rule(entry: str) -> bool:
    """Is the entry a rule about something too short to be read off a program ("B when drift": no word of four letters
    stands before its rule word)?"""
    m = _RULE_WORD.search(entry)
    head = entry[:m.start()].strip() if m else ""
    return bool(head) and re.search(r"[A-Za-z]{4,}", head) is None


def reason(entry: Any, source: Any, asked: Any, own: bool, declared: Optional[List[str]] = None) -> Optional[str]:
    """Why this entry of the not-added list is not a part left out (`code`, `named`, `switch`, `clause`), or None: it stays.
    ``own``: the writer listed it itself (`later`); else the door listed it by name. Never raises (None)."""
    try:
        text = re.sub(r"\s+", " ", entry).strip() if isinstance(entry, str) else ""
        if not text:
            return None
        if code_token(text, asked):
            return "code"
        if named(text, names(source) if declared is None else declared):
            return "named"
        if switch_only(text) and switches(source) >= SWITCHES:
            return "switch"
        if not own and short_rule(text):
            return "clause"
        return None
    except Exception:                              # noqa: BLE001 -- unsure: the entry stays as it was
        return None


def mended(parts: Any, answer: Any, asked: Any, own: bool) -> List[str]:
    """``parts`` (the not-added list `output_budget.next_parts` is about to say) without the entries the program shows
    are not left out (`reason`). What was dropped is kept for `traced`. Unchanged with the switch off. Never raises."""
    listed = list(parts) if isinstance(parts, list) else []
    try:
        _DROPPED.set(())
        if not listed or not on():
            return listed
        from api.services import door_reply_facts   # noqa: PLC0415
        if not own and not door_reply_facts.on(door_reply_facts.PROVABLE_ENV):
            return listed                          # that switch asks for the door's list by name exactly as it was
        source = answer.get("source") if isinstance(answer, Mapping) else None
        declared = names(source)
        why = [reason(p, source, asked, own, declared) for p in listed]
        _DROPPED.set(tuple(w for w in why if w))
        return [p for p, w in zip(listed, why) if not w]
    except Exception:                              # noqa: BLE001
        return listed


def traced(result: Any, lane_trace: Any) -> Any:
    """``result`` as given, with the reasons the last `mended` dropped entries for written to the lane's trace
    (`TRACE_KEY`). Never raises."""
    try:
        dropped = _DROPPED.get()
        _DROPPED.set(())
        if dropped and isinstance(lane_trace, dict):
            lane_trace[TRACE_KEY] = list(dropped)
    except Exception:                              # noqa: BLE001
        pass
    return result
