"""⭐⭐ (2026-12-24, rig shortfall rank class 12) UCT'S "SETTINGS REMOVED" LINE SAYS ONLY WHAT IS TRUE AND NOT SAID.

After an edit the door adds one line naming each setting the working script had and the edited one no longer declares
(`reply_claims.dropped_settings_line`). Three of its words were wrong on graded follow-ups:

* a setting KEPT and only greyed out (``activeWhen: { key: 'shared', equals: false }``) was listed as removed: the
  declaration holds a nested object, and the reader of an ``inputs`` entry stopped at its first inner brace, so the
  edited script seemed not to declare it;
* the line repeated a removal the reply had just stated in its own words ("I removed the 'Initial stop ATRs' setting.");
* one setting was announced as "Settings ... any of them".

Here the entries are read with their nested objects; the line is left out when the reply already says each removed
setting, by its name, in a sentence that says it went (and not that it stays); one setting reads in the singular.
``DOOR_DROPPED_LINE_CLEAN=off`` restores the line as it was. Never raises: on any failure the line is master's.
"""
from __future__ import annotations

import os
import re
from typing import Any, Dict, List, Optional

ENV = "DOOR_DROPPED_LINE_CLEAN"

#: the line for one setting (`reply_claims.DROPPED_SETTINGS_LINE` is the line for several)
ONE_DROPPED_LINE = "Setting removed by this change: {names}. Ask if you want it back."

#: one ``inputs`` entry, with at most one level of nested object inside it (``activeWhen: {...}``, ``options``)
_ENTRY = re.compile(r"([A-Za-z_$][\w$]*)\s*:\s*\{((?:[^{}]|\{[^{}]*\})*)\}")
_LABEL = re.compile(r"\blabel\s*:\s*(['\"`])((?:(?!\1).){1,60})\1")
#: a sentence that says a setting went ...
_GONE = re.compile(r"\b(?:removed|deleted|dropped|gone|taken\s+out|no\s+longer\s+(?:a\s+setting|in\s+the\s+(?:panel|settings)))\b",
                   re.I)
#: ... and not that it stays
_STAYS = re.compile(r"\b(?:kept|keeps?|stays?|remains?|still|unchanged|inactive|greyed|grayed)\b", re.I)
_SENTENCE = re.compile(r"(?<=[.!?])\s+")


def on() -> bool:
    return os.environ.get(ENV, "").strip().lower() not in ("off", "0", "false", "no")


def _inputs_body(code: str) -> Optional[str]:
    m = re.search(r"\binputs\s*:\s*\{", code)
    if not m:
        return None
    depth, i = 1, m.end()
    while i < len(code) and depth:
        depth += {"{": 1, "}": -1}.get(code[i], 0)
        i += 1
    return code[m.end():i - 1]


def js_setting_names(source: Any) -> Optional[Dict[str, str]]:
    """``{key: label}`` for each JavaScript ``inputs`` entry, nested objects in an entry read as part of it; None when
    the program has no ``inputs`` block (the caller's own reading stands)."""
    if not isinstance(source, str):
        return None
    body = _inputs_body(re.sub(r"//[^\n]*", "", source))
    if body is None:
        return None
    out: Dict[str, str] = {}
    for key, inner in _ENTRY.findall(body):
        lab = _LABEL.search(inner)
        out[key] = lab.group(2) if lab else key
    return out


def _named(label: str, sentence: str) -> bool:
    return bool(re.search(r"(?<![\w$])" + re.escape(label) + r"(?![\w$])", sentence, re.I))


def said_gone(said: Any, labels: List[str]) -> bool:
    """Does the reply say each of ``labels`` went: named in a sentence that says it was removed and not that it stays?"""
    if not isinstance(said, str) or not said.strip() or not labels:
        return False
    sentences = [s for s in _SENTENCE.split(said) if _GONE.search(s) and not _STAYS.search(s)]
    return all(any(_named(lab, s) for s in sentences) for lab in labels)


def line(gone: List[str], said: Any, many_line: str) -> str:
    """The line for the settings in ``gone`` (labels, in order): "" when ``said`` already says each went; the singular
    for one; ``many_line`` (with ``{names}``) for several."""
    if not gone or said_gone(said, gone):
        return ""
    names = ", ".join(f"`{n}`" for n in gone[:6])
    return (ONE_DROPPED_LINE if len(gone) == 1 else many_line).format(names=names)
