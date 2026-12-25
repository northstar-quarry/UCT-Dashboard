"""⭐⭐ (2026-12-25, rig 72 h: ~36 base-side rows, 24 FAILs) THE REPLY CHECK SAYS WHERE THE BUILD DIFFERS FROM THE RULE
THE MEMBER STATED, AND WHICH READING IT TOOK.

The reply check (`script_reply.checked_reply`, one reply-only model call after every JS build) already receives the
member's ask, the previous code on a follow-up, the code and the draft, but it was asked only to make the reply true
to the code. Nothing asked whether the code builds the rule as the member stated it. The failures it leaves are of
one family:
- a condition read off the wrong variable;
- an asked output cut down (two of the counts drawn, one value copied to every row);
- a basis swapped (a stop at the average's value where the bar's low was asked);
- units or timeframe wrong;
- a condition added that was not asked.

Alongside those are asks where either reading is fair (a trail "on" an average: a stop at it, or an exit on a close
below it).

The SAME call (no new model call) now also returns one tagged block before its reply, one item per condition the
member stated:

    <rules>
    as stated | <condition>
    differs | <what the code does instead> | <what the member said>
    reading | <the member's phrase> | <the reading the code took>
    </rules>

`parse` reads the block deterministically. A missing or malformed block, or a malformed line, is nothing: today's
reply exactly. `with_said` adds at most `MAX_LINES` of UCT's own lines, shortest first, never one the reply already
says. The lines are:
- "Built with X where you said Y; say if you want it as you said." (contract rule 21 asks the reply to name a hidden
  change);
- "I read 'P' as R; say if you meant the other."

Both open as `reply_claims.DOOR_LINE` knows, so no truth rail judges them as the assistant's. No repair round. The
items' counts ride the trace (`rule_items`, routes `js:rule_differs` / `js:rule_reading` / `js:rule_said`).

Kill switch: ``DOOR_CHECK_RULE_NOTES=off`` restores today's instruction and parsing exactly.
"""
from __future__ import annotations

import os
import re
from typing import Any, Dict, List, Optional

ENV = "DOOR_CHECK_RULE_NOTES"
MAX_LINES = 2
FIELD_MAX_CHARS = 110

#: the reply check's last paragraph as master has it: the one sentence this module replaces while on
MASTER_OUTPUT = ("Output the reply between <reply> and </reply> and nothing else: no working, no notes, no list of what "
                 "you changed.")
#: while on, in its place: the rules block first, then the reply
OUTPUT = (
    "First, between <rules> and </rules>, judge the CODE against each condition the member stated in the request, one "
    "line each: \"as stated | <condition>\"; \"differs | <what the code does instead> | <what the member said>\" "
    "(another variable, basis, unit, timeframe or count, a part cut down, a condition added); or, only when the "
    "member's words have two fair readings, \"reading | <their phrase> | <the reading the code took>\". Plain trader "
    "words, each part under 15 words. Then output the reply between <reply> and </reply> and nothing else: no "
    "working, no notes, no list of what you changed.")

DIFFERS_LINE = "Built with {built} where you said {asked}; say if you want it as you said."
READING_LINE = "I read '{phrase}' as {reading}; say if you meant the other."

_BLOCK = re.compile(r"<rules>(.*?)</rules>", re.S | re.I)
_CODE_LIKE = re.compile(r"[`{}=<>_\[\]\\|]|\b\w+\(|\bbar\.|\binput\.", re.I)
_KINDS = {"as stated": "stated", "differs": "differs", "reading": "reading"}


def on() -> bool:
    return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


def system(check_system: str) -> str:
    """The reply check's instruction: ``check_system`` exactly while off (or when its output sentence is not there);
    else with `OUTPUT` in place of `MASTER_OUTPUT`."""
    text = str(check_system or "")
    if not on() or text.count(MASTER_OUTPUT) != 1:
        return text
    return text.replace(MASTER_OUTPUT, OUTPUT)


def _field(text: Any) -> Optional[str]:
    t = re.sub(r"\s+", " ", str(text or "")).strip().strip("\"'").strip().rstrip(".;:,").strip()
    if len(t) < 2 or len(t) > FIELD_MAX_CHARS or _CODE_LIKE.search(t):
        return None
    if t[:1].isupper() and not t[1:2].isupper() and not t.startswith("I "):
        t = t[:1].lower() + t[1:]
    return t


def parse(text: Any) -> List[Dict[str, str]]:
    """The items of the check's <rules> block, in its order; [] while off, for no block, or for nothing usable. A line
    of an unknown kind, the wrong number of parts, or a part that is empty, too long or code-like is skipped. Never
    raises."""
    try:
        if not on():
            return []
        found = _BLOCK.search(str(text or ""))
        if not found:
            return []
        out: List[Dict[str, str]] = []
        for raw in found.group(1).splitlines():
            parts = [p.strip() for p in raw.strip().lstrip("-*").split("|")]
            kind = _KINDS.get(parts[0].lower()) if parts else None
            if kind == "stated" and len(parts) == 2 and _field(parts[1]):
                out.append({"kind": "stated", "condition": _field(parts[1]) or ""})
            elif kind == "differs" and len(parts) == 3 and _field(parts[1]) and _field(parts[2]):
                built, asked = _field(parts[1]) or "", _field(parts[2]) or ""
                if built.lower() != asked.lower():
                    out.append({"kind": "differs", "built": built, "asked": asked})
            elif kind == "reading" and len(parts) == 3 and _field(parts[1]) and _field(parts[2]):
                out.append({"kind": "reading", "phrase": _field(parts[1]) or "", "reading": _field(parts[2]) or ""})
        return out
    except Exception:                                  # noqa: BLE001 -- the reply is said as checked
        return []


def line_of(item: Dict[str, str]) -> str:
    if item.get("kind") == "differs":
        return DIFFERS_LINE.format(built=item["built"], asked=item["asked"])
    if item.get("kind") == "reading":
        return READING_LINE.format(phrase=item["phrase"], reading=item["reading"])
    return ""


def _says(said: str, line: str, item: Dict[str, str]) -> bool:
    """The reply already says it: the same sentence, or the item's own two parts both named in it."""
    from api.services import reply_says_once, reply_voice
    key = reply_says_once._key(line)
    if any(reply_says_once._key(s) == key for s in reply_voice.sentences(said)):
        return True
    low = said.lower()
    pair = (item.get("built"), item.get("asked")) if item.get("kind") == "differs" else (item.get("phrase"), item.get("reading"))
    return all(p and p.lower() in low for p in pair)


def lines_for(said: Any, items: Any) -> List[str]:
    """At most `MAX_LINES` lines for the ``items`` that differ or took a reading, shortest first, none the reply
    already says. Never raises."""
    try:
        text = str(said or "")
        lines = sorted(((line_of(i), i) for i in (items or []) if line_of(i)), key=lambda p: len(p[0]))
        out: List[str] = []
        for line, item in lines:
            if len(out) >= MAX_LINES:
                break
            if line not in out and not _says(text, line, item):
                out.append(line)
        return out
    except Exception:                                  # noqa: BLE001
        return []


def counts(items: Any) -> Dict[str, int]:
    got = {"stated": 0, "differs": 0, "reading": 0}
    for i in items or []:
        if isinstance(i, dict) and i.get("kind") in got:
            got[i["kind"]] += 1
    return got


def with_said(said: Any, items: Any, cap: int, trace: Optional[Dict[str, Any]] = None) -> Any:
    """``said`` with the items' lines added before its closing offer (`reply_voice.with_line`); the counts traced.
    ``said`` unchanged while off or for no items. Never raises."""
    try:
        if not on() or not items or not isinstance(said, str):
            return said
        n = counts(items)
        if trace is not None:
            trace["rule_items"] = n
            trace["rule_differs"] = n["differs"] > 0
            trace["rule_reading"] = n["reading"] > 0
        from api.services import reply_voice
        out = said
        for line in lines_for(said, items):
            out = reply_voice.with_line(out, line, cap)
        if out != said and trace is not None:
            trace["rule_said"] = True
        return out
    except Exception:                                  # noqa: BLE001
        return said
