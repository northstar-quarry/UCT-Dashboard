"""(2026-12-30) A MEMBER'S OWN STYLE: the colours, risk, average and second timeframe their saved indicators already use.

A request leaves small choices open ("colour the trend", "size the trade", "add a moving average"). The assistant filled them
the same way for everyone. Here they are read from the member's OWN saved indicators, formulas and programs alike, and handed to
the writer with the request, only where the request's words leave that choice open, and only when it is a habit: at least
`MIN_INDICATORS` of their indicators, more than half of those that make the choice, no tie (`indicator_habits`' own rule).

Nothing is stored. It is derived each time, it is no other member's, and the values are closed (a colour, a number, a kind of
average, a timeframe): none of the member's words reaches the writer. Settings lists each one, and one can be switched off there:
that switch is the only thing kept, in the account row `indicator_memory` already keeps (id ``style_<what>``, value ``off``).
"""
from __future__ import annotations

import logging
import re
from collections import Counter
from typing import Any, Dict, Iterable, List, Mapping, Optional, Tuple

from api.services import indicator_habits

logger = logging.getLogger(__name__)

MEMORY_PREFIX = "style_"
OFF = "off"
OFF_LABEL = "Not used"
MIN_INDICATORS = indicator_habits.MIN_INDICATORS
#: what each part is called in Settings, in the order it is shown. (The usual average has its own row there already: the
#: question the assistant asks about it, `definition_conversation.usual_sentence`.)
TITLES = (("colors", "Up and down colours"), ("risk", "Risk per trade"), ("timeframe", "Higher timeframe"))
#: UCT's own pair: a member whose indicators use it has no colour of their own to tell
HOUSE_COLORS = ("#26a69a", "#ef5350")

_HEX = re.compile(r"^#[0-9a-f]{6}$")
_UP = re.compile(r"\b(?:up|bull\w*|buy\w*|long|rising|above|gain\w*|positive|green)\b", re.I)
_DOWN = re.compile(r"\b(?:down|bear\w*|sell\w*|short|falling|below|loss\w*|negative|red)\b", re.I)
_RISK = re.compile(r"\brisk\b[^a-z]*(?:%|pct\b|percent|per trade|of (?:the )?account)|\baccount risk\b", re.I)
_FRAMES = {"D": "daily", "W": "weekly", "M": "monthly", "60": "hourly", "240": "4-hour"}


def _doc(row: Any) -> Mapping[str, Any]:
    doc = row.get("definition") if isinstance(row, Mapping) and isinstance(row.get("definition"), Mapping) else row
    return doc if isinstance(doc, Mapping) else {}


def _settings(doc: Mapping[str, Any]) -> List[Mapping[str, Any]]:
    rows = doc.get("inputs")
    return [r for r in rows if isinstance(r, Mapping)] if isinstance(rows, list) else []


def _hex(value: Any) -> Optional[str]:
    low = str(value or "").strip().lower()
    return low if _HEX.match(low) else None


def _colors_of(doc: Mapping[str, Any]) -> Optional[Tuple[str, str]]:
    """The one colour this indicator gives up and the one it gives down. None where it names either twice or not at all."""
    named = [(r.get("label") or r.get("key"), r.get("default")) for r in _settings(doc) if r.get("type") == "color"]
    plots = doc.get("plots")
    named += [(p.get("label") or p.get("key"), p.get("color")) for p in (plots if isinstance(plots, list) else []) if isinstance(p, Mapping)]
    up, down = set(), set()
    for words, value in named:
        color, text = _hex(value), str(words or "")
        rises, falls = bool(_UP.search(text)), bool(_DOWN.search(text))
        if color and rises != falls:
            (up if rises else down).add(color)
    return (up.pop(), down.pop()) if len(up) == 1 and len(down) == 1 else None


def _risk_of(doc: Mapping[str, Any]) -> Optional[float]:
    found = {float(r["default"]) for r in _settings(doc)
             if isinstance(r.get("default"), (int, float)) and not isinstance(r.get("default"), bool)
             and _RISK.search(str(r.get("label") or r.get("key") or "")) and 0 < r["default"] <= 10}
    return found.pop() if len(found) == 1 else None


def _frame_of(doc: Mapping[str, Any]) -> Optional[str]:
    compute = doc.get("compute")
    source = compute.get("source") if isinstance(compute, Mapping) and compute.get("kind") == "script" else None
    found = re.search(r"\btimeframes\s*:\s*\[([^\]]*)\]", source) if isinstance(source, str) else None
    frames = set(re.findall(r"['\"]([\w]+)['\"]", found.group(1))) if found else set()
    one = frames.pop() if len(frames) == 1 else None
    return one if one in _FRAMES else None


def _habit(values: Iterable[Any]) -> Optional[Dict[str, Any]]:
    """The one value used by enough of them (`indicator_habits`' rule), as {value, indicators, of}."""
    counts = Counter(v for v in values if v is not None)
    total = sum(counts.values())
    if not counts:
        return None
    (value, n), rest = counts.most_common(1)[0], counts.most_common(2)[1:]
    if n < MIN_INDICATORS or n <= indicator_habits.MAJORITY * total or (rest and rest[0][1] == n):
        return None
    return {"value": value, "indicators": n, "of": total}


def style(definitions: Any) -> Dict[str, Dict[str, Any]]:
    """What these saved indicators usually use, a part only where it is a habit."""
    rows = list(definitions or [])[:indicator_habits.MAX_DEFINITIONS]
    docs = [_doc(r) for r in rows]
    out: Dict[str, Dict[str, Any]] = {}
    colors = _habit(_colors_of(d) for d in docs)
    if colors and colors["value"] != HOUSE_COLORS:
        out["colors"] = colors
    risk = _habit(_risk_of(d) for d in docs)
    if risk:
        out["risk"] = risk
    counts = indicator_habits.habits(rows)
    kind = indicator_habits.usual_kind(counts)
    if kind:
        out["average"] = {**kind, "lengths": [r["value"] for r in indicator_habits.usual_lengths(counts)]}
    frame = _habit(_frame_of(d) for d in docs)
    if frame:
        out["timeframe"] = frame
    return out


def _off(memory: Any, part: str) -> bool:
    try:
        kept = memory.choice(MEMORY_PREFIX + part) if memory is not None else None
    except Exception:                              # noqa: BLE001 -- a switch that cannot be read is treated as switched off
        return True
    return bool(kept) and kept.get("value") == OFF


_COLOR_WORD = re.compile(r"#[0-9a-f]{6}\b|\bcolou?r(?:s|ed)? (?:it|them|the \w+) "
                         r"(?!(?:by|with|when|while|if|on|for|to|as|based|according|depending|so|and|where|whenever|using|from|differently)\b)\w+|"
                         r"\b(?:green|red|blue|orange|yellow|purple|"
                         r"violet|teal|pink|white|black|gr[ae]y|cyan|magenta|gold|lime|navy|maroon|brown|aqua)\b", re.I)
#: an ask that sets one side against the other, or marks bars: the only kind an up and a down colour belong to
_SIDES = re.compile(r"\b(?:up|down|bull\w*|bear\w*|buy\w*|sell\w*|long|short|trend\w*|signals?|mark\w*|colou?r\w*|shad(?:e|es|ed|ing)|"
                    r"highlight\w*|cross\w*|above|below|arrows?|break\w*|gaps?|revers\w*|flip\w*|momentum|histogram)\b", re.I)
_AVERAGE = re.compile(r"\b(?:moving averages?|average line|mas?)\b", re.I)
_KIND = re.compile(r"\b(?:simple|exponential|weighted|hull|volume[- ]weighted|smoothed|adaptive|sma|ema|wma|hma|vwma|vwap|rma|"
                   r"kama|dema|tema|alma)s?\b", re.I)
_SIZING = re.compile(r"\brisk(?:ing)?\b|\bposition siz\w*|\bhow many shares\b|\bshares? (?:to buy|size|count)\b|\bshare size\b|"
                     r"\bsize (?:the|my|a) (?:trade|position)\b|\btrade plan\w*", re.I)
_PERCENT = re.compile(r"\d\s*(?:%|percent|pct)", re.I)
_HIGHER = re.compile(r"\b(?:higher|bigger|larger|longer|second|another|multi(?:ple)?)[- ]?(?:time ?frames?|tfs?)\b", re.I)
_FRAME_NAMED = re.compile(r"\b(?:daily|weekly|monthly|hourly|quarterly|\d+[- ]?(?:m|min\w*|h|hr|hours?)|week|month|hour)\b", re.I)


def open_parts(message: Any) -> List[str]:
    """The parts of a member's style these words leave open."""
    words = str(message or "")
    out = ["colors"] if _SIDES.search(words) and not _COLOR_WORD.search(words) else []
    if _SIZING.search(words) and not _PERCENT.search(words):
        out.append("risk")
    if _AVERAGE.search(words) and not _KIND.search(words):
        out.append("average")
    if _HIGHER.search(words) and not _FRAME_NAMED.search(words):
        out.append("timeframe")
    return out


def _number(value: float) -> str:
    return f"{value:g}"


def _said(part: str, habit: Mapping[str, Any]) -> str:
    value = habit["value"]
    if part == "colors":
        return f"{value[0]} for up and {value[1]} for down"
    if part == "risk":
        return f"{_number(value)}% of the account per trade"
    if part == "average":
        lengths = habit.get("lengths") or []
        return value.upper() + (f", most often {' and '.join(str(n) for n in lengths)} bars" if lengths else "")
    return _FRAMES[value]


#: what the reply calls each part when it used it
_NAMED = {"colors": "your usual colours", "risk": "your usual risk", "average": "your usual average",
          "timeframe": "your usual higher timeframe"}


def lines(message: Any, definitions: Any, memory: Any = None) -> List[str]:
    """What the writer of a NEW indicator is told, one line, [] where nothing applies. Never raises."""
    try:
        parts = open_parts(message)
        mine = style(definitions) if parts else {}
        use = [p for p in parts if p in mine and not _off(memory, p)]
        if "average" in use and memory is not None and memory.choice("average_kind"):
            use.remove("average")                  # they have said which one, when asked: that answer is used, not a count
        if not use:
            return []
        told = "; ".join(f"{_NAMED[p][5:]}: {_said(p, mine[p])}" for p in use)
        return [f"THIS MEMBER'S OWN USUAL CHOICES, counted from the indicators they saved: {told}. Use one only where this build "
                "needs that choice and the request leaves it open: never add a part to use it, and the request's own words "
                f"come first. Where you used one, the reply says so in a few words (\"in {_NAMED[use[0]]}\")."]
    except Exception:                              # noqa: BLE001 -- a courtesy, never a failed turn
        logger.warning("[converse] the member's own style could not be read; none is used")
        return []


# ── Settings ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

def part_of(question_id: Any) -> Optional[str]:
    part = question_id[len(MEMORY_PREFIX):] if isinstance(question_id, str) and question_id.startswith(MEMORY_PREFIX) else None
    return part if part in dict(TITLES) else None


def settings_rows(definitions: Any, memory: Any = None) -> List[Dict[str, Any]]:
    """Each part of the member's style that is a habit: what it is, where it was read, and whether it is used."""
    mine = style(definitions)
    return [{"id": MEMORY_PREFIX + part, "title": title, "said": _said(part, mine[part]),
             "from": f"In {mine[part]['indicators']} of your {mine[part]['of']} saved indicators that choose one.",
             "colors": list(mine[part]["value"]) if part == "colors" else None,
             "used": not _off(memory, part)}
            for part, title in TITLES if part in mine]


def set_used(memory: Any, question_id: Any, value: Any) -> bool:
    """The switch in Settings: ``off`` is kept; anything else is not a value of it (forgetting it switches it back on)."""
    return part_of(question_id) is not None and value == OFF and memory.remember(question_id, OFF, OFF_LABEL, source="settings")


def forget_everything(memory: Any) -> bool:
    """Forget what was learned, and keep what was switched OFF off: a switch is not a memory."""
    off = [MEMORY_PREFIX + part for part, _title in TITLES if _off(memory, part)]
    done = memory.forget(None)
    for question_id in off:
        memory.remember(question_id, OFF, OFF_LABEL, source="settings")
    return done
