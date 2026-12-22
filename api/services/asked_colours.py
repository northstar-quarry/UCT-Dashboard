# -*- coding: utf-8 -*-
"""⭐⭐ (2026-12-21, rig grades: "asked colour not honoured", capability-M032 "a small green triangle" kept the house teal
#26a69a, capability-M024 "light green background" was a teal shade) A COLOUR THE MEMBER NAMES IS IN THE BUILD.

The JavaScript writer's examples draw an up mark in the house teal, and a member who says "green" got that teal: the
settings read-back (`colourWords.json`, the one authority for colour words) then calls it "teal". Two steps, both read
off the member's words and the program's own colour values:

  * WHICH COLOURS WERE ASKED (`asked`): a colour word the member GIVES to something ("a small green triangle", "make
    the line blue", "in red", "red arrows"). Never one that only POINTS at a part ("make the green line thicker"),
    is taken away or replaced ("not red", "instead of blue"), or names a state of the market ("on red days", "after a
    green candle").
  * IS IT THERE (`missing`): the program names no colour of that family at all. Families are wide on purpose (a rose
    is a red, an indigo a blue), so a finding means a clearly different colour. A value the authority itself names is
    that name: `#089981` is green, `#26A69A` is teal.

What follows:
  * the house teal standing in for an asked green is PUT RIGHT WITH NO CALL (`mended`): every `#26a69a` becomes the
    authority's green, its opacity kept;
  * any other asked colour that is missing is a finding for ONE repair while the turn has room (`repair_note`).

A program whose colours cannot all be read (`hsl(...)`, a colour built in code) is not judged. Kill switch:
``DOOR_ASKED_COLOURS=off``. Pure functions; ⛔ NEVER RAISES.
"""
from __future__ import annotations

import colorsys
import functools
import json
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

ENV = "DOOR_ASKED_COLOURS"
HOUSE_TEAL = "26a69a"
_AUTHORITY = (Path(__file__).resolve().parents[2] / "app" / "src" / "components" / "chart" / "builder" / "authoring"
              / "colourWords.json")

#: the member's word -> its family
_WORDS = {"red": "red", "crimson": "red", "scarlet": "red", "green": "green", "lime": "green", "blue": "blue",
          "navy": "blue", "orange": "orange", "amber": "orange", "yellow": "yellow", "gold": "yellow",
          "purple": "purple", "violet": "purple", "pink": "pink", "magenta": "pink", "fuchsia": "pink",
          "white": "white", "black": "black", "grey": "grey", "gray": "grey", "silver": "grey", "teal": "teal",
          "cyan": "teal", "aqua": "teal", "turquoise": "teal"}
#: the families a build may use for an asked one: itself and the neighbours people call by the same word
_ACCEPTS = {"red": {"red", "pink"}, "green": {"green"}, "blue": {"blue", "teal", "purple"},
            "orange": {"orange", "yellow", "red"}, "yellow": {"yellow", "orange"}, "purple": {"purple", "pink", "blue"},
            "pink": {"pink", "purple", "red"}, "white": {"white", "grey"}, "black": {"black", "grey"},
            "grey": {"grey", "white", "black"}, "teal": {"teal", "green", "blue"}}
#: a green by hue reaches this far into the blue-greens (a jade is a green); past it is a teal
GREEN_HUE_MAX = 185.0
_COLOUR = r"(?:" + "|".join(sorted(_WORDS, key=len, reverse=True)) + r")"
_SHADE = r"(?:light|dark|bright|pale|deep|soft|faint|solid|neon|dull|muted)"
#: what a colour is given TO
_PART = (r"(?:arrows?|triangles?|dots?|circles?|squares?|diamonds?|cross(?:es)?|flags?|markers?|marks?|labels?|lines?|"
         r"histograms?|columns?|backgrounds?|shad(?:e|es|ing)|fills?|bands?|box(?:es)?|zones?|clouds?|ribbons?|areas?|"
         r"dash(?:es)?|text|tags?|bubbles?|cells?|rows?|x|xs|crosses|signals?)")
_OCCURS = re.compile(r"\b" + _COLOUR + r"\b", re.I)
#: a determiner up to two words before a colour: with a part after it, the colour POINTS at that part ("the small
#: green triangle"), it is not given to it
_POINTS = re.compile(r"\b(?:the|that|those|these|this|its|their|my|your|existing|current|old|each|every|both)\s+"
                     r"(?:\w+\s+){0,2}$", re.I)
#: the words just before a colour that take it away or replace it
_TAKEN = re.compile(r"(?:\b(?:not|no|non|without|remove|delete|drop|hide|from|than|isn'?t|aren'?t|never|unlike)\s+|"
                    r"\binstead\s+of\s+|\brather\s+than\s+|\bfrom\s+" + _COLOUR + r"\s+to\s+)(?:an?\s+)?(?:" + _SHADE
                    + r"\s+)?$", re.I)
#: a colour word that names what the MARKET did, never a colour to draw in
_STATE = re.compile(r"^\s*(?:candles?|bars?|days?|weeks?|months?|sessions?|closes?|opens?|prints?|volume|territory|"
                    r"streaks?|runs?|to\s+" + _COLOUR + r")\b", re.I)
#: the part a colour is given to, right after it ("red arrows", "green up triangle")
_GIVEN_TO = re.compile(r"^\s*(?:\w+\s+){0,1}?" + _PART + r"\b", re.I)
#: ...and, for a pointer, the part after it past another colour ("the red and green lines")
_POINTED_AT = re.compile(r"^\s*(?:(?:and|or|,)\s*" + _COLOUR + r"\s+)?(?:\w+\s+){0,1}?" + _PART + r"\b", re.I)
#: the words that GIVE the colour right after them: "in red", "as a light blue", "make the line green", "change it to
#: blue". Never a verb of what the market or the indicator DOES ("closes red", "turns green", "is red")
_GIVES = re.compile(r"(?:\b(?:in|as)\s+(?:an?\s+)?(?:\w+\s+)?|"
                    r"\b(?:make|turn|colou?r|recolou?r|paint|shade)\s+(?:\w+\s+){1,3}?|"
                    r"\b(?:change|switch|set|recolou?r)\b[^.;!?\n]{0,40}?\bto\s+(?:an?\s+)?)(?:" + _SHADE + r"\s+)?$", re.I)
_CLAUSE = re.compile(r"[.;!?\n]")


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                              # noqa: BLE001
        return True


@functools.lru_cache(maxsize=1)
def _authority() -> Tuple[Dict[str, str], Dict[str, str]]:
    """``(words, names)`` of the one authority for colour words: word -> value, and value (lower, no #) -> family."""
    raw = json.loads(_AUTHORITY.read_text(encoding="utf-8"))
    names: Dict[str, str] = {}
    for value, name in raw["names"].items():
        family = next((_WORDS[w] for w in reversed(str(name).lower().split()) if w in _WORDS), None)
        if family:
            names[value.lstrip("#").lower()] = family
    return {w: v for w, v in raw["words"].items()}, names


def authority_value(family: str) -> str:
    """The value the authority writes for a family's own word ('' when it has none), lower case."""
    try:
        return str(_authority()[0].get(family, "")).lower()
    except Exception:                              # noqa: BLE001
        return ""


# ------------------------------------------------------------------------------------------------- what was asked
def asked(message: Any) -> List[Tuple[str, str, str]]:
    """The colours the member GIVES to something, in order: ``(family, the member's word, what it is given to)`` (the
    last '' when the words name no part). One entry a family. [] when none. Never raises."""
    try:
        if not isinstance(message, str):
            return []
        out: List[Tuple[str, str, str]] = []
        for m in _OCCURS.finditer(message):
            word = m.group(0).lower()
            family = _WORDS[word]
            before, after = _CLAUSE.split(message[:m.start()])[-1], message[m.end():]
            if _TAKEN.search(before) or _STATE.match(after):
                continue
            if _POINTS.search(before) and _POINTED_AT.match(after):
                continue
            part = _GIVEN_TO.match(after)
            if not part and not _GIVES.search(before):
                continue
            if family not in {f for f, _, _ in out}:
                out.append((family, word, part.group(0).strip().lower() if part else ""))
        return out
    except Exception:                              # noqa: BLE001
        return []


# --------------------------------------------------------------------------------------------- the program's colours
_COMMENT = re.compile(r"\"(?:\\.|[^\"\\\n])*\"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`|//[^\n]*|/\*.*?\*/", re.S)
_HEX = re.compile(r"#([0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b")
_RGB = re.compile(r"\b(?:rgba?|color\.rgb)\s*\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})")
_PINE_NAME = re.compile(r"\bcolor\.(red|green|lime|blue|navy|orange|yellow|purple|fuchsia|white|black|gray|silver|teal|"
                        r"aqua|maroon|olive)\b")
_CSS_NAME = re.compile(r"['\"](" + _COLOUR + r"|maroon|olive)['\"]", re.I)
#: a colour this reader cannot place: the program is not judged
_UNREAD = re.compile(r"\bhsla?\s*\(|\bhsv\s*\(|\bcolor\.from_gradient\b|\bfromHsl\b|\blerp\w*\s*\(", re.I)


def family_of(rgb: Tuple[int, int, int]) -> str:
    """The family of one colour, by its hue (a dark one is black, a pale grey white, a dull one grey)."""
    r, g, b = (c / 255.0 for c in rgb)
    h, lum, s = colorsys.rgb_to_hls(r, g, b)
    hue = h * 360.0
    if lum < 0.12:
        return "black"
    if lum > 0.93 or (lum > 0.85 and s < 0.25):
        return "white"
    if s < 0.15:
        return "grey"
    for top, name in ((15, "red"), (45, "orange"), (70, "yellow"), (GREEN_HUE_MAX, "green"), (200, "teal"),
                      (255, "blue"), (290, "purple"), (345, "pink")):
        if hue < top:
            return name
    return "red"


def _hex_rgb(h: str) -> Optional[Tuple[int, int, int]]:
    if len(h) in (3, 4):
        if len(h) == 4 and h[3] == "0":
            return None                                # fully clear: not a colour anyone sees
        h = "".join(c * 2 for c in h[:3])
    elif len(h) == 8 and h[6:].lower() == "00":
        return None
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


def families_in(source: Any) -> Optional[Set[str]]:
    """Every colour family the program names (comments left out), or None when it names none this reader can place
    or holds one it cannot (`_UNREAD`): not judged."""
    if not isinstance(source, str):
        return None
    code = _COMMENT.sub(lambda m: m.group(0) if m.group(0)[0] in "\"'`" else " ", source)
    if _UNREAD.search(code):
        return None
    try:
        names = _authority()[1]
    except Exception:                              # noqa: BLE001
        names = {}
    out: Set[str] = set()
    for m in _HEX.finditer(code):
        h = m.group(1)
        rgb = _hex_rgb(h)
        if rgb is None:
            continue
        six = ("".join(c * 2 for c in h[:3]) if len(h) in (3, 4) else h[:6]).lower()
        out.add(names.get(six) or family_of(rgb))
    for m in _RGB.finditer(code):
        out.add(family_of((min(255, int(m.group(1))), min(255, int(m.group(2))), min(255, int(m.group(3))))))
    for m in _PINE_NAME.finditer(code):
        out.add({"lime": "green", "navy": "blue", "fuchsia": "pink", "gray": "grey", "silver": "grey", "aqua": "teal",
                 "maroon": "red", "olive": "green"}.get(m.group(1), m.group(1)))
    for m in _CSS_NAME.finditer(code):
        w = m.group(1).lower()
        out.add(_WORDS.get(w) or {"maroon": "red", "olive": "green"}[w])
    return out or None


def missing(source: Any, message: Any) -> List[Tuple[str, str, str]]:
    """The asked colours (`asked`) the program names no colour for. [] when none, when the switch is off, or when the
    program's colours cannot be read. Never raises."""
    try:
        if not on():
            return []
        wanted = asked(message)
        if not wanted:
            return []
        have = families_in(source)
        if have is None:
            return []
        return [w for w in wanted if not (_ACCEPTS[w[0]] & have)]
    except Exception:                              # noqa: BLE001 -- a check never breaks a turn
        return []


_TEAL = re.compile(r"#" + HOUSE_TEAL + r"(?=(?:[0-9a-fA-F]{2})?\b)", re.I)


def mended(source: Any, message: Any) -> Any:
    """``source`` with the house teal made the authority's green, opacity kept, when the member GAVE something green,
    the program names no green, and their words name no teal of their own. Otherwise ``source`` as it is. Never raises."""
    try:
        if not isinstance(source, str) or not any(f == "green" for f, _, _ in missing(source, message)):
            return source
        if re.search(r"\b(?:teal|cyan|aqua|turquoise)\b", str(message), re.I):
            return source
        green = authority_value("green")
        if not re.fullmatch(r"#[0-9a-f]{6}", green) or not _TEAL.search(source):
            return source
        return _TEAL.sub(green, source)
    except Exception:                              # noqa: BLE001 -- the script as written
        return source


def repair_note(found: List[Tuple[str, str, str]], lane: str = "js") -> str:
    """The one repair's note for asked colours the build does not hold."""
    said = []
    for family, word, part in found[:3]:
        value = authority_value(family)
        said.append(f"{word}" + (f" {part}" if part else "") + (f" (write {value})" if value else ""))
    return (f"[{lane}:asked-colour] The member asked for {'; '.join(said)}, and no colour in this build is that colour. "
            "Draw the part they named in the colour they named, say it by that name in `reply`, and change nothing "
            "else.")
