"""A BUILD THAT DRAWS ONLY WHAT THE MEMBER TYPES INTO ITS SETTINGS, TOLD APART FROM ONE THAT DRAWS NOTHING.

(2026-12-21, rig set N.) Two builds end a check with the same finding, "its boxes, lines and labels draw nothing on any
of these bars" (`drawings-none`):

* capability-N145 (find bases, draw the shape, mark the pivot): the detector never fires on 1,500 daily bars. That is a
  part of the build the member will not see, and it shipped unrepaired with the finding as the reply's last sentence.
* capability-N044 (a trade planner: "let me type in up to 8 trades"): every slot starts empty (a ticker of '', an entry of
  0), so on its defaults it rightly draws nothing. A repair there spends a model call inventing sample trades.

`door_self_verify.SHOWS_NOTHING_CODES` left `drawings-none` out of the repair that is made whenever a call fits, for the
second build's sake. `member_filled` is the guard that tells them apart, and `draws_nothing` is the first build's finding
only: a `drawings-none` on the whole history read, of a program with no setting that starts empty.

The guard reads the program's text, never a run: a setting is an object literal with a `type` and a `default`, however it
is put into `inputs` (N044 builds its 48 settings in a loop). It errs to "member-filled": a wrong yes leaves the build
with its note, as before; a wrong no costs one repair call.
"""
from __future__ import annotations

import re
from typing import Any, List, Sequence

DRAWINGS_NONE = "drawings-none"
#: a setting written out: `{ type: 'symbol', default: '', label: 'Trade 1 ticker' }` (no nested braces)
_SETTING_RX = re.compile(r"\{[^{}]*\btype\s*:\s*['\"](\w+)['\"][^{}]*\}")
_DEFAULT_RX = re.compile(r"\bdefault\s*:\s*(''|\"\"|``|null|undefined|-?\d+(?:\.\d+)?|['\"][^'\"]*['\"])")
_LABEL_RX = re.compile(r"\blabel\s*:\s*(['\"`])(.*?)\1")
#: the types whose value is something a member types: empty until they do
_TYPED = ("symbol", "text", "string", "date", "time", "datetime")
_NUMERIC = ("int", "float", "number", "price")
#: a number setting that starts at 0 is a member's own figure only when its label says so (an offset of 0 is a choice)
_OWN_FIGURE_RX = re.compile(r"\b(?:entry|entries|stops?|targets?|price|level|shares|quantity|qty|size|cost|strike|"
                            r"trade|position|fill|basis|bought|sold)\b", re.I)


def _zero(value: str) -> bool:
    try:
        return float(value) == 0
    except ValueError:
        return False


def empty_settings(source: Any) -> List[str]:
    """The labels (or types) of the settings a JavaScript program declares that start empty: a ticker, text or date of
    nothing, or a member's own figure (`_OWN_FIGURE_RX`) of 0. `//` comments are not read. Never raises."""
    if not isinstance(source, str):
        return []
    out: List[str] = []
    try:
        code = "\n".join(line.split("//", 1)[0] for line in source.splitlines())
        for m in _SETTING_RX.finditer(code):
            kind, text = m.group(1).lower(), m.group(0)
            default = _DEFAULT_RX.search(text)
            label = _LABEL_RX.search(text)
            name = label.group(2) if label else kind
            value = default.group(1) if default else None
            blank = value is None or value in ("''", '""', "``", "null", "undefined")
            if kind in _TYPED and blank:
                out.append(name)
            elif kind in _NUMERIC and _OWN_FIGURE_RX.search(name) and (blank or _zero(value)):
                out.append(name)
    except Exception:                                  # noqa: BLE001 -- unreadable: nothing is claimed
        return out
    return out


def member_filled(source: Any) -> bool:
    """Does this program hold a setting that starts empty (`empty_settings`), so that what it draws may wait on the member?"""
    return bool(empty_settings(source))


def draws_nothing(findings: Sequence[Any], source: Any) -> bool:
    """Is one of ``findings`` a `drawings-none` on the whole history read (never one looked for in a few held sessions),
    of a program with no setting that starts empty? Never raises."""
    try:
        return (any(getattr(f, "code", None) == DRAWINGS_NONE and not getattr(f, "sessions", 0) for f in findings or ())
                and isinstance(source, str) and not member_filled(source))
    except Exception:                                  # noqa: BLE001 -- a gate never breaks a turn
        return False
