"""(2026-12-21, shortfall triage theme 4, item 3) "WITHOUT REPAINTING" IS ANSWERED IN ONE SENTENCE, FROM THE CODE.

Set d multi_timeframe-D001 ("show the 60 minute 20 EMA and the daily 10 EMA, both without repainting"): 19 grade notes
that the reply spoke of the candle colour only and never said how the higher-timeframe lines are read, which was the
member's question. How they are read is not the writer's to describe: it is what the read does.

In the JavaScript lane `bar.tf(...)` and `bar.tfTa(...)` answer with the LAST CLOSED period of the timeframe, on every
bar (`api/data/script_lane_contract.md`), so a build that reads a higher timeframe only through them reads closed bars.

When the member's words ask about repainting or closed / confirmed bars, the build reads a higher timeframe that way,
and no sentence of the reply already says so, the reply gains one sentence of UCT's own (`reply_claims.DOOR_LINE`
knows its lead). Nothing is said of a build that also reads a forming period (`bar.intrabars`), whose timeframe cannot
be read off the source, or of another lane: how a Pine `request.security` call merges depends on its arguments
(`pine_authoring.lookahead_problems` is that lane's check), and the graded asks were all built here.
`DOOR_CLOSED_BAR_NOTE=off` turns it off. Never raises.
"""
from __future__ import annotations

import os
import re
from typing import Any, List, Optional

NOTE_ENV = "DOOR_CLOSED_BAR_NOTE"
#: the member asks how values behave while a bar is still forming
ASKS = re.compile(
    r"\b(?:non[- ]?)?repaint\w*|\b(?:closed|finished|completed|confirmed)\s+(?:bars?|candles?|periods?|closes?)\b|"
    r"\b(?:bar|candle)\s+close\b|\bclose\s+of\s+the\s+(?:bar|candle)\b|\bno\s+look[- ]?ahead\b|"
    r"\bonce\s+(?:the|a)\s+(?:bar|candle)\s+(?:has\s+)?clos\w+", re.I)
#: a sentence of the reply that already says it: a closed-bar word beside a timeframe's name
_CLOSED_WORD = re.compile(r"\b(?:closed|finished|completed|last\s+full)\b", re.I)
_TF_WORD = re.compile(r"\b(?:\d+[- ]?(?:minute|min|hour)s?|hour(?:ly)?|daily|day|weekly|week|monthly|month|"
                      r"higher[- ]timeframes?|periods?)\b", re.I)
_JS_READ = re.compile(r"\b[A-Za-z_$][\w$]*\s*\.\s*tf(?:Ta)?\s*\(\s*([^,()]+)")
_JS_FORMING = re.compile(r"\.\s*intrabars\s*\(")
_TF_NAMES = {"D": "daily", "W": "weekly", "M": "monthly"}
NOTE = "UCT's check: {what} read from that timeframe's last closed bar, never the bar still forming."


def on() -> bool:
    try:
        return (os.environ.get(NOTE_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def _tf_word(code: str) -> Optional[str]:
    code = code.strip().upper()
    if code in _TF_NAMES:
        return _TF_NAMES[code]
    return f"{int(code)}-minute" if re.fullmatch(r"\d{1,4}", code) else None


def js_timeframes(source: str) -> Optional[List[str]]:
    """The higher timeframes a JavaScript program reads through `bar.tf` / `bar.tfTa`, as words ("60-minute",
    "daily"), in the order read; a code held in a setting is its default. [] when it reads none; None when it also
    reads a forming period, or a code cannot be read off the source."""
    code = re.sub(r"//[^\n]*|/\*.*?\*/", " ", source, flags=re.S)
    if _JS_FORMING.search(code):
        return None
    out: List[str] = []
    for m in _JS_READ.finditer(code):
        said = m.group(1).strip()
        quoted = re.fullmatch(r"(['\"])(\w+)\1", said)
        if quoted:
            word = _tf_word(quoted.group(2))
        else:
            key = re.fullmatch(r"(?:[A-Za-z_$][\w$]*\s*\.\s*)+([A-Za-z_$][\w$]*)", said)
            default = re.search(r"\b" + re.escape(key.group(1)) + r"\s*:\s*\{[^{}]*\bdefault\s*:\s*(['\"])(\w+)\1", code) if key else None
            word = _tf_word(default.group(2)) if default else None
        if word is None:
            return None
        if word not in out:
            out.append(word)
    return out


def already_said(reply: Any) -> bool:
    """Does a sentence of the reply already say a timeframe's values come from closed bars?"""
    return any(_CLOSED_WORD.search(s) and _TF_WORD.search(s) for s in re.split(r"(?<=[.!?])\s+", str(reply or "")))


def line(message: Any, lane: str, built: Any, reply: Any = "") -> Optional[str]:
    """The sentence for this turn, or None: the ask is about repainting, the build reads a higher timeframe on closed
    periods only, and the reply does not already say so."""
    try:
        if not on() or not isinstance(message, str) or not ASKS.search(message) or already_said(reply):
            return None
        read = js_timeframes(built) if lane == "js" and isinstance(built, str) else None
        if not read:
            return None
        if len(read) == 1:
            what = f"the {read[0]} values are"
        else:
            what = "the " + ", ".join(read[:-1]) + f" and {read[-1]} values are each"
        return NOTE.format(what=what)
    except Exception:                                  # noqa: BLE001 -- nothing is said
        return None


def with_note(said: Any, message: Any, lane: str, built: Any) -> str:
    """``said`` with the sentence added (`line`), once."""
    text = str(said or "")
    note = line(message, lane, built, text)
    return f"{text.rstrip()} {note}".strip() if note and note not in text else text
