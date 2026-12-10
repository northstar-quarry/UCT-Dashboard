"""⭐⭐ (2026-12-10, recreate-from-a-picture run, round 2) WHAT A PICTURE BUILD DRAWS, CHECKED AGAINST WHAT THE PICTURE SHOWS.

A script lane that rebuilds an indicator from a picture lists the picture's parts (`PARTS_FIELD`, its `parts`), each
with the kind of thing it is and whether this build draws it. Three things follow, all lane-agnostic (Pine and
JavaScript read the same text):

* MAIN PART FIRST (`PICTURE_CORE_RULE`). A picture with many parts was asked as one giant script and ran past the
  turn's ceiling with nothing built. A big picture is now built core first, the rest marked ``drawn: false``, and the
  door offers those as ONE planned follow-up (`next_step`): its words already name every part left.
* SHAPES TRADERS EXPECT (`SHAPE_RULES`, `shape_findings`). Gap and order-block boxes ran to the right edge forever,
  a channel drew one line, zones never stopped at a break. The rule tells both lanes; a cheap read of the source
  catches the commonest miss.
* COMPLETENESS (`missing_parts`). A part the build says it draws but whose kind the source never draws (a "table"
  with no table call) is missing. With room in the turn the door makes ONE repair call naming what is missing
  (`repair_note`); otherwise the reply says plainly which parts are not drawn yet.

Pure functions; nothing here calls a model, and every function is total (never raises)."""
from __future__ import annotations

import re
from typing import Any, Dict, List, Mapping, Optional

#: the kinds a part may be (what the picture shows it as)
KINDS = ("line", "band", "fill", "histogram", "marker", "label", "box", "segment", "table", "colour")
PARTS_MAX = 10
PART_CHARS = 80
#: a picture with more parts than this is built core first
CORE_PARTS = 4

PARTS_FIELD = {
    "type": "array", "maxItems": PARTS_MAX,
    "items": {"type": "object", "additionalProperties": False, "required": ["part", "kind", "drawn"],
              "properties": {"part": {"type": "string", "maxLength": PART_CHARS},
                             "kind": {"type": "string", "enum": list(KINDS)},
                             "drawn": {"type": "boolean"}}},
    "description": ("ONLY when the member attached a picture: every distinct part the picture shows (a line, a band, "
                    "a fill, a histogram, markers, labels, boxes, line segments between bars, a table, bar colours), "
                    "each in a few plain words with its kind, and `drawn`: whether THIS script draws it. Name parts by "
                    "what they do, never by a name or brand in the picture. Omit the field on any other turn."),
}

PICTURE_CORE_RULE = (
    "BIG PICTURE, MAIN PART FIRST: list every part the picture shows in `parts`. When it shows more than "
    f"{CORE_PARTS} parts, build its core this turn (the main lines, zones and signals: at most {CORE_PARTS} parts, "
    "complete and working, in the fewest lines) and mark every other part `drawn: false`; UCT offers those as the "
    "member's next step, so never cram them in. Never mark a part drawn that the script does not draw")

#: the shape rule both script lanes read in their system block (`door_build_rules.SHAPE_RULE`, one authority)
from api.services.door_build_rules import SHAPE_RULE as SHAPE_RULES  # noqa: E402

#: the source calls that draw each kind, Pine and JavaScript together
_T = r"\btype\s*:\s*['\"](?:{})['\"]"          # a JavaScript output of these types
_DRAWS = {
    "table": r"\btable\.new\s*\(|\bbar\s*\.\s*table\s*\(",
    "label": r"\blabel\.new\s*\(|\bbar\s*\.\s*label\s*\(|\bplot(?:shape|char)\s*\([^)]*\btext\s*=|\btext\s*:\s*['\"]",
    "box": r"\bbox\.new\s*\(|\bbar\s*\.\s*box\s*\(",
    "segment": r"\bline\.new\s*\(|\bbar\s*\.\s*line\s*\(",
    "marker": (r"\bplot(?:shape|char|arrow)\s*\(|\blabel\.new\s*\(|\bbar\s*\.\s*label\s*\(|"
               + _T.format("marker|arrow")),
    "histogram": (r"style\s*=\s*plot\.style_(?:histogram|columns)|" + _T.format("histogram")),
    "fill": (r"\bfill\s*\(|\bbgcolor\s*\(|\bbox\.new\s*\(|\bbar\s*\.\s*box\s*\(|"
             + _T.format("fill|background|area")),
    "band": (r"\bplot\s*\(|\bfill\s*\(|\bbox\.new\s*\(|\bbar\s*\.\s*box\s*\(|\bline\.new\s*\(|"
             + _T.format("line|step|area|fill")),
    "line": (r"\bplot\s*\(|\bhline\s*\(|\bline\.new\s*\(|\bbar\s*\.\s*line\s*\(|"
             + _T.format("line|step|area|hline")),
}
_DRAWS_RX = {k: re.compile(v, re.I) for k, v in _DRAWS.items()}


def parts_of(answer: Any) -> List[Dict[str, Any]]:
    """The answer's `parts`, cleaned: well-formed entries only, at most `PARTS_MAX`. [] when there are none."""
    raw = answer.get("parts") if isinstance(answer, Mapping) else None
    out: List[Dict[str, Any]] = []
    for p in raw if isinstance(raw, list) else []:
        if not isinstance(p, Mapping):
            continue
        part = re.sub(r"\s+", " ", str(p.get("part") or "")).strip()[:PART_CHARS]
        kind = p.get("kind") if p.get("kind") in KINDS else None
        if part and kind and isinstance(p.get("drawn"), bool):
            out.append({"part": part, "kind": kind, "drawn": p["drawn"]})
    return out[:PARTS_MAX]


def missing_parts(parts: Any, source: Any) -> List[Dict[str, Any]]:
    """Parts the build says it draws whose kind the source never draws (a colour is never checked)."""
    text = str(source or "")
    out = []
    for p in parts if isinstance(parts, list) else []:
        rx = _DRAWS_RX.get(p.get("kind")) if isinstance(p, Mapping) else None
        if p.get("drawn") and rx is not None and not rx.search(text):
            out.append(p)
    return out


def left_for_later(parts: Any) -> List[Dict[str, Any]]:
    """Parts the build says it does not draw yet."""
    return [p for p in parts if isinstance(p, Mapping) and p.get("drawn") is False] if isinstance(parts, list) else []


_GAP_WORDS = re.compile(r"\b(?:fvg|fair[\s-]*value|gaps?|imbalances?|order[\s-]*blocks?|\bob\b|mitigat\w*|"
                        r"supply|demand|zones?|support|resistance|s/r)\b", re.I)
_CHANNEL_WORDS = re.compile(r"\bchannels?\b", re.I)
_BOX_EXTENDS = re.compile(r"extend\s*[=:]\s*(?:extend\.(?:right|both)|['\"](?:right|both)['\"])", re.I)
_BOX_ENDED = re.compile(r"\bbox\.(?:set_right|delete)\s*\(|\.\s*set_right\s*\(|\bbar\s*\.\s*remove\s*\(|"
                        r"\bmitigat\w*|\bfilled\b|\bbroken\b|\bbreak\w*\b", re.I)
_LINE_SITES = re.compile(r"\bline\.new\s*\(|\bbar\s*\.\s*line\s*\(")
#: a channel drawn as two plotted outputs (Pine `plot(`, a JavaScript `line` / `step` output) is two lines
_PLOT_SITES = re.compile(r"(?<![\w.])plot\s*\(|" + _T.format("line|step"))


def shape_findings(source: Any, words: Any = "", parts: Any = None) -> List[str]:
    """What the source draws in a shape a trader would not accept (`SHAPE_RULES`), in plain words for a repair.
    Cheap reads only: boxes that extend right and are never ended; a channel asked with fewer than two line sites."""
    text = str(source or "")
    said = " ".join([str(words or "")] + [str(p.get("part") or "") for p in (parts or []) if isinstance(p, Mapping)])
    found: List[str] = []
    boxes = re.search(r"\bbox\.new\s*\(|\bbar\s*\.\s*box\s*\(", text)
    if boxes and _GAP_WORDS.search(said + " " + text) and _BOX_EXTENDS.search(text) and not _BOX_ENDED.search(text):
        found.append("every box extends to the right edge and none ends where price fills, mitigates or breaks it")
    if _CHANNEL_WORDS.search(said) and len(_LINE_SITES.findall(text)) < 2 and len(_PLOT_SITES.findall(text)) < 2:
        found.append("the channel draws one bounding line, not both")
    return found


def repair_note(missing: List[Dict[str, Any]], findings: List[str]) -> str:
    """The edit sent back for ONE repair: the parts the build says it draws but does not, and the shape misses."""
    bits = []
    if missing:
        bits.append("these parts of the picture are listed as drawn but the script draws no " + "; ".join(
            f"{p['kind']} for \"{p['part']}\"" for p in missing))
        # (the kind names the call the script is missing: a table part needs a table, a label part labels)
    if findings:
        bits.append("; ".join(findings))
    return ("Fix the script you just wrote so it matches the picture: " + ". Also, ".join(bits) + ". Keep everything "
            "else exactly as it is, and keep `parts` true to what the script draws.")


NOT_DRAWN_LINE = "Not drawn yet from the picture: {parts}."
NEXT_STEP_LABEL = "Add the rest of the picture"
NEXT_STEP_MESSAGE = "Add the parts of the picture not drawn yet: {parts}."
NEXT_STEP_MAX_CHARS = 600


def not_drawn_line(parts: List[Dict[str, Any]]) -> str:
    return NOT_DRAWN_LINE.format(parts="; ".join(p["part"] for p in parts)) if parts else ""


def next_step(parts: List[Dict[str, Any]]) -> Optional[Dict[str, str]]:
    """The one planned follow-up for the parts not drawn: a label and the words it sends. None when nothing is left."""
    if not parts:
        return None
    named = "; ".join(f"{p['part']} ({p['kind']})" for p in parts)
    return {"label": NEXT_STEP_LABEL, "message": NEXT_STEP_MESSAGE.format(parts=named)[:NEXT_STEP_MAX_CHARS]}
