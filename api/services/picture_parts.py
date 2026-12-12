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
KINDS = ("line", "band", "fill", "histogram", "marker", "label", "box", "segment", "table", "colour",
         "zone", "channel", "profile", "heatmap")
#: ⭐⭐ (2026-12-10, round 3) the kinds no formula draws: a picture showing any of them goes straight to a script lane
SCRIPT_KINDS = frozenset({"box", "segment", "label", "table", "zone", "channel", "profile", "heatmap"})
PARTS_MAX = 10
PART_CHARS = 80
#: a picture with more parts than this is built core first
CORE_PARTS = 6

PARTS_FIELD = {
    "type": "array", "maxItems": PARTS_MAX,
    "items": {"type": "object", "additionalProperties": False, "required": ["part", "kind", "drawn"],
              "properties": {"part": {"type": "string", "maxLength": PART_CHARS},
                             "kind": {"type": "string", "enum": list(KINDS)},
                             "drawn": {"type": "boolean"}}},
    "description": ("ONLY when the member attached a picture: every distinct part the picture shows (a line, a band, "
                    "a fill, a histogram, markers, labels, boxes, zones, a channel, a volume profile, line segments "
                    "between bars, a table, bar colours), "
                    "each in a few plain words with its kind, and `drawn`: whether THIS script draws it. Name parts by "
                    "what they do, never by a name or brand in the picture. Omit the field on any other turn."),
}

PICTURE_CORE_RULE = (
    "BIG PICTURE, MAIN PART FIRST: list every part the picture shows in `parts`. When it shows more than "
    f"{CORE_PARTS} parts, build its core this turn (the main lines, zones and signals: at most {CORE_PARTS} parts, "
    "complete and working, in the fewest lines) and mark every other part `drawn: false`; UCT offers those as the "
    "member's next step, so never cram them in. Never mark a part drawn that the script does not draw")

#: ⭐⭐ (2026-12-10, picture round 4) WHAT A PICTURE'S BUILD GETS RIGHT, in every lane that sees a picture. General
#: rules from a blind grading of 30 pictures: fills between lines (and their colour switching), higher timeframes the
#: picture names, divergence segments, labels at their bar, styled tables, and nothing the picture does not show.
PICTURE_FIDELITY_RULE = (
    "DRAW IT AS THE PICTURE DOES: (a) an area shaded between two lines is a FILL between those two lines; when its "
    "colour changes with which line is on top (or with the trend), compute that colour per bar, and a ribbon of several "
    "lines fills each gap between neighbours in its own colour. (b) A series the picture labels with a higher timeframe "
    "(a weekly, a 4h, 'MTF', 'HTF') is READ on that timeframe (JavaScript `bar.tf` / `bar.symbol(t, src, tf)` with the "
    "code in `timeframes`; Pine `request.security`), never recomputed on the chart's own bars; a timeframe the "
    "picture names that is not above THIS chart's own is read from the chart's own bars (or the nearest higher one) "
    "and the reply says which. (c) A divergence is a "
    "segment from one pivot to the next on the oscillator (and, when the picture shows it, on price), drawn where "
    "price and the oscillator disagree, with its small label at the second pivot's bar. (d) Every label and box text "
    "sits at the bar it describes (a pivot's bar; a box's text at its middle bar), never at a fixed or first bar. "
    "(e) A table keeps the picture's look: each cell's background and text colour as shown, written with one small "
    "cell helper so the table code stays short. (f) Build ONLY the parts "
    "the picture shows (and what the member asked for): never add signals, markers, labels or tables the picture does "
    "not show. (g) A heatmap or a volume profile is boxes binned by price (rows; and by bars for a heatmap): every "
    "bin drawn, none left empty, each filled along a colour ramp from its lowest to its highest value. (h) A line "
    "the picture shows as a smooth curve is computed on a smoothed source (an EMA or ALMA of it), never raw or "
    "stepped")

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
    "zone": (r"\bbox\.new\s*\(|\bbar\s*\.\s*box\s*\(|\bfill\s*\(|" + _T.format("fill|background")),
    "channel": r"\bline\.new\s*\(|\bbar\s*\.\s*line\s*\(|\bplot\s*\(|" + _T.format("line|step"),
    "profile": r"\bbox\.new\s*\(|\bbar\s*\.\s*box\s*\(",
    "heatmap": r"\bbox\.new\s*\(|\bbar\s*\.\s*box\s*\(",
    # (round 7) bar or background colouring: Pine `barcolor` / `bgcolor`, a JavaScript barColor line or a barcolor /
    # background / candles output
    "colour": (r"\bbarcolor\s*\(|\bbgcolor\s*\(|\bbarColor\s*:\s*true\b|"
               + _T.format("barcolor|background|candles")),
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
#: a box carried to the newest bar: a JavaScript box redrawn each bar with its right edge at `bar.index`, or a Pine box
#: whose right edge is set to `bar_index` (round 3: the recreate run's gap boxes were drawn this way, not with extend)
_BOX_TO_NOW = re.compile(r"\bbar\s*\.\s*box\s*\(\s*[^,()]+,\s*[^,()]+,\s*[^,()]+,\s*bar\s*\.\s*index\s*,|"
                         r"\bbox\.set_right\s*\(\s*[^,()]+,\s*bar_index\s*\)|"
                         r"\bbox\.new\s*\([^;\n]*\bright\s*=\s*bar_index\b")
#: what ends a box: deleted / removed, its right edge set to a bar that is not the newest, or a fill / mitigation /
#: break rule in the code
_BOX_ENDED = re.compile(r"\bbox\.delete\s*\(|\bbar\s*\.\s*remove\s*\(|"
                        r"\bbox\.set_right\s*\(\s*[^,()]+,(?!\s*bar_index\s*\))[^)]+\)|"
                        r"\bmitigat\w*|\bfill(?:ed|s)\b|\bbroken\b|\bbreach\w*|\binvalidat\w*|\bclos(?:ed|es)\s+(?:through|beyond|above|below)",
                        re.I)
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
    carried = _BOX_EXTENDS.search(text) or _BOX_TO_NOW.search(text)
    if boxes and _GAP_WORDS.search(said + " " + text) and carried and not _BOX_ENDED.search(text):
        found.append("every box is carried to the newest bar (extended right, or its right edge redrawn at the newest "
                     "bar) and none ends where price fills, mitigates or breaks it")
    if _CHANNEL_WORDS.search(said) and len(_LINE_SITES.findall(text)) < 2 and len(_PLOT_SITES.findall(text)) < 2:
        found.append("the channel draws one bounding line, not both")
    return found


#: ⭐⭐ (2026-12-10, picture round 4) the kinds a build most often ADDS that the picture does not show, each with the
#: picture kinds that already account for it and the member's words that ask for it
_EXTRA_KINDS = {
    "marker": ({"marker", "label"}, r"\b(?:signals?|markers?|arrows?|triangles?|dots?|buy|sell|entries|exits?)\b"),
    "table": ({"table"}, r"\b(?:tables?|dashboards?|grid|panel)\b"),
    "label": ({"label", "marker", "box", "zone", "table"}, r"\b(?:labels?|text|tags?)\b"),
}


def extra_findings(source: Any, words: Any, plan: Any) -> List[str]:
    """Kinds the source draws that the picture's parts (`read_parts`) do not show and the member did not ask for."""
    parts = plan.get("parts") if isinstance(plan, Mapping) else None
    if not parts:
        return []
    shown = {p.get("kind") for p in parts if isinstance(p, Mapping)}
    text, said = str(source or ""), str(words or "")
    out = []
    for kind, (covers, asked) in _EXTRA_KINDS.items():
        if shown & covers or re.search(asked, said, re.I):
            continue
        rx = _DRAWS_RX["marker"] if kind == "marker" else _DRAWS_RX[kind]
        if kind == "marker":
            rx = re.compile(r"\bplot(?:shape|char|arrow)\s*\(|" + _T.format("marker|arrow"), re.I)
        if rx.search(text):
            out.append(f"it draws {kind}s the picture does not show: remove them")
    return out


#: ⭐⭐ (2026-12-10, picture round 5) BOTH SIDES OF A PAIR. Graded builds drew bearish divergences only, or one zone
#: colour. A CHECK, not a rule (round 4 measured that rule text alone does not change builds): a build with a branch for
#: one side of these pairs, or a picture whose parts name both sides, must have both sides' branches in its source
_SIDES = ((r"\bbull", r"\bbear", "bullish", "bearish"), (r"\bdemand", r"\bsupply", "demand", "supply"),
          (r"\bbuy", r"\bsell", "buy", "sell"))
#: the member asked for one side only ("only the bullish ones", "just bearish divergences")
_ONE_SIDE_ASKED = re.compile(r"\b(?:only|just)\s+(?:the\s+)?(?:bull|bear|buy|sell|demand|supply|long|short)", re.I)


def symmetry_findings(source: Any, words: Any = "", plan: Any = None) -> List[str]:
    """One side of a bull / bear (demand / supply, buy / sell) pair built without the other, when the build has one
    side's branch or the picture's parts (`read_parts`) name both; never when the member asked for one side only."""
    text = str(source or "")
    if not text or _ONE_SIDE_ASKED.search(str(words or "")):
        return []
    parts = plan.get("parts") if isinstance(plan, Mapping) else None
    shown = " ".join(str(p.get("part") or "") for p in parts or [] if isinstance(p, Mapping))
    out = []
    for a, b, an, bn in _SIDES:
        has_a, has_b = bool(re.search(a, text, re.I)), bool(re.search(b, text, re.I))
        both_shown = bool(re.search(a, shown, re.I)) and bool(re.search(b, shown, re.I))
        if has_a == has_b and not (both_shown and not has_a):
            continue
        if shown and not both_shown:
            # ⭐⭐ (round 8b) THE PICTURE DECIDES: its parts read one side (a buy entry and its exit), so the other side
            # is a part the picture does not show (518f57 picture-002: this check added a short side)
            continue
        if has_a or has_b:
            there, missing = (an, bn) if has_a else (bn, an)
            out.append(f"it builds the {there} side but never the {missing} side: draw both, each in its own colour")
        elif bool(_UP.search(text)) != bool(_DOWN.search(text)):
            # the picture names both and the script names neither: its own up / down words must still come in pairs
            out.append(f"the picture shows both {an} and {bn} sides and the script builds only one direction: draw "
                       f"both, each in its own colour")
    return out


#: a script's own words for the two directions, read when it names neither side of a pair the picture shows
_UP = re.compile(r"\b(?:up|long|pos)", re.I)
_DOWN = re.compile(r"\b(?:down|dn|short|neg)", re.I)


#: ⭐⭐ (2026-12-11, picture round 6) THE PICTURE'S OWN PARTS, CHECKED AGAINST THE SOURCE. `missing_parts` trusts the
#: build's own `parts` list; the round-5 grades' commonest miss was a part the PICTURE shows (a fill between two lines, a
#: value-area fill, labels, zones) that the build never drew and never listed. The plan (`read_parts`, read before the
#: build) names each part's kind: a kind the source never draws is a finding for the one repair.
def plan_missing_findings(source: Any, plan: Any, words: Any = "") -> List[str]:
    """Each part the picture's plan shows whose kind the source never draws (a colour is never checked), in plain words,
    unless the member's words leave it out ("without the labels")."""
    parts = plan.get("parts") if isinstance(plan, Mapping) else None
    text, said = str(source or ""), str(words or "")
    out = []
    for p in parts or []:
        if not isinstance(p, Mapping):
            continue
        kind = p.get("kind")
        rx = _DRAWS_RX.get(kind)
        if rx is None or rx.search(text) or re.search(r"\b(?:without|no|skip|drop)\b[^.]{0,30}\b" + str(kind), said, re.I):
            continue
        out.append(f"the picture shows {p.get('part')} (a {kind}) and the script draws no {kind}: draw it")
    return out[:4]


#: ⭐⭐ (round 6) the kinds whose presence in the source settles them: a picture of only these parts, all drawn, and no
#: other finding, needs no render-and-compare (`picture_review` skips it: "agreed"). A fill, a colour, a zone, a box, a
#: label, a table or a profile can be present and still wrong (its colour switch, its extent, its place), so a picture
#: showing one is compared.
PRESENCE_SETTLES = frozenset({"line", "histogram", "marker", "segment", "channel", "band"})


def plan_settled_by_presence(plan: Any) -> bool:
    parts = plan.get("parts") if isinstance(plan, Mapping) else None
    return bool(parts) and all(isinstance(p, Mapping) and p.get("kind") in PRESENCE_SETTLES for p in parts)


#: (round 7) a colour CHOSEN per bar: a conditional whose branch is a colour (a hex string, a Pine `color.*`), a Pine
#: gradient, or a colour value taken from a variable set by a condition
_CHOSEN_COLOUR = re.compile(r"\?\s*(?:color\.\w+|['\"]?#[0-9a-fA-F]{3,8}\b)|"
                            r"(?:color\.\w+|['\"]?#[0-9a-fA-F]{3,8}\b['\"]?)\s*\)?\s*:\s*(?:color\.\w+|['\"]?#)|"
                            r"\bcolor\.from_gradient\s*\(", re.I)


def switch_findings(source: Any, plan: Any) -> List[str]:
    """⭐⭐ (round 7) a part the picture shows changing colour with the trend (`switches`) while the source never chooses a
    colour per bar: drawn in one colour. In plain words for the one repair."""
    parts = plan.get("parts") if isinstance(plan, Mapping) else None
    text = str(source or "")
    switching = [p for p in parts or [] if isinstance(p, Mapping) and (p.get("switches") or p.get("colours"))]
    if not switching or not text or _CHOSEN_COLOUR.search(text):
        return []
    named = "; ".join(str(p.get("part")) for p in switching[:3])
    return [f"the picture's {named} changes colour with the trend or its condition, and the script draws it in one "
            f"colour: choose its colour on every bar (e.g. green while up, red while down)"]


#: ⭐⭐ (round 8b) a part left for later whose kind the build ALREADY draws costs no new machinery: the one repair adds it
#: (518f57 picture-020: the volume block of a table the build drew was left out of "recreate this indicator")
CHEAP_LEFT_MAX = 3
#: the kinds a part of which is one more cell, row or text of what the build already draws (a box, a zone or a line needs
#: its own logic, so core-first leaves it for later as before)
CHEAP_LEFT_KINDS = frozenset({"table", "label"})


def cheap_left_findings(parts: Any, source: Any, plan: Any = None) -> List[str]:
    """Each part the build leaves for later (`drawn: false`) whose kind its source already draws, in plain words; never
    a kind the picture's own parts (`read_parts`, when read) do not show."""
    text = str(source or "")
    shown = {q.get("kind") for q in (plan.get("parts") if isinstance(plan, Mapping) else None) or []
             if isinstance(q, Mapping)}
    out = []
    for p in left_for_later(parts):
        if shown and p.get("kind") not in shown:
            continue
        rx = _DRAWS_RX.get(p.get("kind")) if p.get("kind") in CHEAP_LEFT_KINDS else None
        if rx is not None and text and rx.search(text):
            out.append(f"the picture also shows {p.get('part')} (a {p.get('kind')}), which the script leaves out though "
                       f"it already draws {p.get('kind')}s: add it the same way and mark it drawn")
    return out[:CHEAP_LEFT_MAX]


#: ⭐⭐ (round 8b) a guide literal: Pine `hline(70` and a JavaScript `hline` output's `price: 70`
_HLINE_PINE = re.compile(r"\bhline\s*\(\s*([^,)]*)")
_HLINE_JS = re.compile(r"\btype\s*:\s*['\"]hline['\"][^}]*?\b(?:price|value)\s*:\s*([^,}]*)")
_NUMBER = re.compile(r"^\s*(-?\d+(?:\.\d+)?)\s*$")


def guide_findings(source: Any, plan: Any) -> List[str]:
    """⭐⭐ (round 8b) THE PICTURE'S GUIDE LEVELS (`level` on a line part: an oscillator's 70 / 50 / 30), checked against
    the guides the source draws: fewer guide lines than the picture shows, or a guide at a value the picture does not
    show (518f57 picture-005: 30/50/70 replaced by 45/55)."""
    parts = plan.get("parts") if isinstance(plan, Mapping) else None
    want = sorted({float(p["level"]) for p in parts or [] if isinstance(p, Mapping)
                   and isinstance(p.get("level"), (int, float)) and not isinstance(p.get("level"), bool)})
    text = str(source or "")
    if not want or not text:
        return []
    sites = _HLINE_PINE.findall(text) + _HLINE_JS.findall(text)
    said = ", ".join(f"{v:g}" for v in want)
    if len(sites) < len(want):
        return [f"the picture shows guide lines at {said} and the script draws {len(sites)}: draw each guide at its "
                f"value"]
    have = [float(m.group(1)) for m in (_NUMBER.match(x) for x in sites) if m]
    tol = 1e-6 + 0.01 * max(abs(v) for v in want)
    stray = [v for v in have if not any(abs(v - w) <= tol for w in want)]
    if stray:
        return [f"the picture's guide lines sit at {said}; the script draws guides at "
                f"{', '.join(f'{v:g}' for v in stray)}: draw them at the picture's values"]
    return []


#: ⭐⭐ (round 8b) the plotted lines of a source (Pine `plot(`, a JavaScript line / step / area output)
_LINE_OUTPUTS = re.compile(r"(?<![\w.])plot\s*\(|" + _T.format("line|step|area"))


def line_count_findings(source: Any, plan: Any) -> List[str]:
    """⭐⭐ (round 8b) THE PICTURE'S LINES COUNTED: a picture showing N lines (its `line` parts that are not fixed guides)
    built with fewer plotted lines. A kind's presence settles nothing when the picture shows two of it (518f57
    picture-005: the oscillator drawn, its average computed and never plotted). Not counted when the source draws
    lines as drawings (`line.new` / `bar.line`), whose number the source does not say."""
    parts = plan.get("parts") if isinstance(plan, Mapping) else None
    lines = [p for p in parts or [] if isinstance(p, Mapping) and p.get("kind") == "line" and "level" not in p]
    text = str(source or "")
    if len(lines) < 2 or not text or _LINE_SITES.search(text):
        return []
    have = len(_LINE_OUTPUTS.findall(text))
    if have >= len(lines):
        return []
    return [f"the picture shows {len(lines)} lines ({'; '.join(str(p.get('part')) for p in lines[:4])}) and the "
            f"script plots {have}: plot each one"]


def source_findings(source: Any, words: Any, parts: Any, plan: Any) -> List[str]:
    """Every check of a picture build read off its SOURCE alone (no run, no model call), in one list: used to find what
    the one repair should fix and to tell whether the repair made the build worse (`picture_review`)."""
    return (missing_kinds_said(missing_parts(parts, source)) + shape_findings(source, words, parts)
            + extra_findings(source, words, plan) + symmetry_findings(source, words, plan)
            + plan_missing_findings(source, plan, words) + switch_findings(source, plan)
            + guide_findings(source, plan) + line_count_findings(source, plan))


def missing_kinds_said(missing: List[Dict[str, Any]]) -> List[str]:
    return [f"{p.get('kind')} for {p.get('part')}" for p in missing if isinstance(p, Mapping)]


#: ⭐⭐ (round 8b) THE MEMBER'S WORDS OUTRANK THE PICTURE: "only keep gaps that haven't been filled", "remove broken zones"
#: (518f57 picture-010: a repair kept every filled gap on the chart, the opposite of the ask)
_SPENT = r"(?:fill(?:ed)?|mitigat\w*|broken|break\w*|touch\w*|tested|invalidat\w*|crossed|closed\s+through|used)"
_OPEN = r"(?:un-?fill\w*|unmitigat\w*|unbroken|untested|untouched|open|active|live|fresh|valid|intact)"
DROP_SPENT_ASKED = re.compile(
    r"\b(?:only|just)\s+(?:keep|show|draw|display|leave)?\s*(?:the\s+)?(?:ones?\s+|gaps?\s+|zones?\s+|levels?\s+|boxes\s+)?"
    r"(?:that\s+)?(?:(?:have\s*n[o']t|haven't|have\s+not|are\s*n[o']t|aren't|not)\s+(?:been\s+|yet\s+)?(?:yet\s+)?"
    + _SPENT + r"|" + _OPEN + r")|"
    r"\b(?:remove|delete|hide|drop|clear|erase|get\s+rid\s+of)\s+(?:the\s+|any\s+|all\s+)?(?:\w+\s+){0,2}?"
    + _SPENT + r"|\b" + _SPENT + r"\s+(?:ones?|gaps?|zones?|levels?|boxes)\s+(?:are\s+|get\s+)?(?:removed|deleted|hidden|gone)",
    re.I)


def asked_to_drop_spent(words: Any) -> bool:
    """Did the member ask to keep only the open ones (gaps not filled, zones not broken), so a spent one is removed?"""
    return bool(DROP_SPENT_ASKED.search(str(words or "")))


#: the member's own words, carried into the one repair above every finding
ASKED_LINE = "The member asked: \"{words}\". That ask decides over every point above"


#: ⭐⭐ (round 8b) the repair's reply is the member's FIRST description of the build: 518f57 picture-002 / -005 replies
#: read "is now", "are gone", "replaced by", describing a version the member never saw
FIRST_REPLY_RULE = ("Write the reply as the first description of this build: the member never saw the version before "
                    "this fix, so never say 'now', 'no longer', 'gone', 'replaced' or 'instead'")


def repair_note(missing: List[Dict[str, Any]], findings: List[str], words: Any = "") -> str:
    """The edit sent back for ONE repair: the parts the build says it draws but does not, and the shape misses."""
    bits = []
    if missing:
        bits.append("these parts of the picture are listed as drawn but the script draws no " + "; ".join(
            f"{p['kind']} for \"{p['part']}\"" for p in missing))
        # (the kind names the call the script is missing: a table part needs a table, a label part labels)
    if findings:
        bits.append("; ".join(findings))
    return ("Fix the script you just wrote so it matches the picture: " + ". Also, ".join(bits) + ". Keep everything "
            "else exactly as it is, and keep `parts` true to what the script draws. " + FIRST_REPLY_RULE + "."
            + (" " + ASKED_LINE.format(words=re.sub(r"\s+", " ", str(words)).strip()[:300]) + "."
               if str(words or "").strip() else ""))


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


# -- round 3: the picture's parts read BEFORE anything is built ---------------------------------------------------------
#: ⭐⭐ (2026-12-10, round 3) THE LANE IS CHOSEN FROM THE PICTURE, NOT THE WORDS. "Recreate this indicator" names nothing;
#: a picture of zones went to the formula lane, which drew step bands, and the script lanes' shape rule never saw it.
#: One cheap call reads the parts (and any data UCT does not hold); a part no formula draws (`SCRIPT_KINDS`) sends the
#: turn straight to a script lane, with the parts as its plan.
PLAN_TOOL_NAME = "read_picture_parts"
PLAN_MAX_TOKENS = 700
PLAN_EFFORT = "low"
PLAN_TIMEOUT_S = 25.0
NOT_HELD_MAX = 4
#: data a picture may show that UCT does not hold (`data_catalogue.CLAIMS`' note, and the registry's not-served list)
NOT_HELD_DATA = ("float (free-float shares)", "a stock borrow fee", "an options chain by strike",
                 "analysts' forward growth estimates")


def _not_held_list() -> List[str]:
    out = list(NOT_HELD_DATA)
    try:
        from api.services import capability_registry
        out += [str(n.get("what") or "") for n in capability_registry.registry().get("not_served") or [] if n.get("what")]
    except Exception:                              # noqa: BLE001
        pass
    return [o for o in out if o]


#: ⭐⭐ (2026-12-11, picture round 7) TWO LOOKS THE R6 GRADES MISSED MOST, read with the parts: a part whose colour changes
#: with the trend or a condition (a fill green above / red below, candles recoloured by state), and a stepped level drawn
#: as separate flat segments (no vertical join where it changes). Each is then CHECKED against the build
#: (`switch_findings`, `picture_compare.break_findings`), never only told to it.
SWITCHES_SAID = ("true when this part's colour changes along the chart with the trend or a condition (green when up / "
                 "above, red when down / below; candles or background recoloured by state)")
BREAKS_SAID = ("true when this part is a stepped level drawn as separate flat segments, with a gap (no vertical line) "
               "where its value changes")
PLAN_FLAGS = ("switches", "breaks", "smooth", "candle_edges")
#: ⭐⭐ (2026-12-12, picture round 8) how many distinct colours a part shows (a dot series white above and pink below
#: is 2), read to be COUNTED against the build's own distinct colours per output (`picture_compare.colour_findings`),
#: and whether a line is a smooth curve (`picture_compare.smooth_findings`: a raw, stepped or jagged series is not)
COLOURS_SAID = "how many distinct colours this part shows along the chart (1 when it is one colour)"
SMOOTH_SAID = "true when this part is a smooth curve (no corners or steps)"
COLOURS_MAX = 6
#: ⭐⭐ (2026-12-12, picture round 8b) THREE READS THE 518f57 GRADES MISSED, each CHECKED against the build: where a level
#: or zone the picture draws STOPS (`picture_compare.ends_findings`), a zone whose top and bottom are one candle's own
#: prices (`picture_compare.edge_findings`), and the value of a fixed guide line (`guide_findings`)
ENDS = ("cross", "next", "latest")
ENDS_SAID = ("ONLY for a level, segment, box or zone: where each one stops. 'cross': at the bar where price closes "
             "through it; 'next': where the next one of its kind starts; 'latest': it runs on to the newest bar")
CANDLE_EDGES_SAID = ("true when this zone's or box's top and bottom are one candle's own prices (its body and its wick, "
                     "its high or low), not a distance around a level")
LEVEL_SAID = "ONLY for a horizontal guide line at a fixed value (an oscillator's 70, 50, 30 or 0): that value"
#: ⭐⭐ (round 8b) WHAT THE PICTURED INDICATOR IS, in plain words by what it does (never a name, author or brand shown):
#: said first when the member asked "what is this indicator?" (518f57 picture-012: the reply never said)
WHAT_IT_IS_SAID = ("what kind of indicator this is, in one short plain phrase by what it does (\"a trend cloud: a fill "
                   "between a fast average and a slower baseline, coloured by which is on top\"); never a name, author "
                   "or brand shown in the picture")
WHAT_IT_IS_CHARS = 200


#: ⭐⭐ (2026-12-11, picture-018: the pane's legend read "WaveTrend Momentum (Expo)"; one sample of three rebuilt it as an
#: EMA 9/21 difference) THE PICTURE'S OWN NAME FOR ITSELF. The plan call reads the indicator's title off its legend, word
#: for word; a title that names an indicator in UCT's checked library (`named_indicators`) hands every lane that
#: indicator's checked definition as the build's core (`named_note`). The title is read, never guessed: a picture with
#: no legend, or a legend naming nothing in the library, changes nothing.
TITLE_CHARS = 80
TITLE_SAID = ("the indicator's own title as the picture's legend shows it (the text at the top-left of its pane or on "
              "the chart), copied word for word; '' when no title is shown. Never a name you infer from the look.")


def named_of_title(title: Any) -> Optional[Dict[str, str]]:
    """The checked library entry a picture's legend title names, as ``{"id", "name", "title"}``, or None. The longest
    library spelling found in the title as whole words wins; an entry not cleared to build (`named_indicators.passes`)
    is never named. Never raises."""
    try:
        text = re.sub(r"[^a-z0-9%]+", " ", str(title or "").lower()).strip()
        if not text:
            return None
        from api.services import named_indicators as ni
        best = None
        for spelling, entry_id in ni.phrases():
            words = re.sub(r"[^a-z0-9%]+", " ", str(spelling).lower()).strip()
            if len(words) < 3 or not re.search(rf"(?:^| ){re.escape(words)}(?: |$)", text):
                continue
            if best is None or len(words) > len(best[0]):
                best = (words, entry_id)
        e = ni.entry(best[1]) if best else None
        if e is None or not ni.passes(e):
            return None
        return {"id": e["id"], "name": e["name"], "title": re.sub(r"\s+", " ", str(title)).strip()[:TITLE_CHARS]}
    except Exception:                              # noqa: BLE001 -- a picture without a name builds as before
        return None


def named_note(plan: Any) -> str:
    """The checked definition of the indicator the picture's legend names, for every lane's picture turn ("" when the
    legend names none)."""
    try:
        named = plan.get("named") if isinstance(plan, Mapping) else None
        if not isinstance(named, Mapping):
            return ""
        from api.services import named_indicators as ni
        e = ni.entry(named.get("id"))
        if e is None:
            return ""
        at = ni.defaults(e)
        formulas = "; ".join(f"{o['label']} = {ni.formula_at(o['formula'], at)}" for o in e["outputs"])
        numbers = ", ".join(f"{p['label']} {ni.number_text(p['default'])}" for p in e["params"])
        return (f" THE PICTURE NAMES ITSELF: its legend reads \"{named.get('title')}\", which is {e['name']}. Build its core "
                f"on UCT's checked definition of {e['name']} ({formulas}; settings {numbers}, or the numbers the picture "
                f"shows), with the picture's own colouring and extra parts on top of it. Never a stand-in (a moving-average "
                f"difference, another oscillator) under its name.")
    except Exception:                              # noqa: BLE001
        return ""


def plan_tool() -> Dict[str, Any]:
    return {"name": PLAN_TOOL_NAME,
            "description": "List the parts of the indicator in the picture, before anything is built.",
            "input_schema": {"type": "object", "additionalProperties": False, "required": ["parts", "not_held"],
                             "properties": {
                                 "parts": {"type": "array", "maxItems": PARTS_MAX, "items": {
                                     "type": "object", "additionalProperties": False, "required": ["part", "kind"],
                                     "properties": {"part": {"type": "string", "maxLength": PART_CHARS},
                                                    "kind": {"type": "string", "enum": list(KINDS)},
                                                    "switches": {"type": "boolean", "description": SWITCHES_SAID},
                                                    "breaks": {"type": "boolean", "description": BREAKS_SAID},
                                                    "colours": {"type": "integer", "minimum": 1, "maximum": 6,
                                                                "description": COLOURS_SAID},
                                                    "smooth": {"type": "boolean", "description": SMOOTH_SAID},
                                                    "ends": {"type": "string", "enum": list(ENDS),
                                                             "description": ENDS_SAID},
                                                    "candle_edges": {"type": "boolean",
                                                                     "description": CANDLE_EDGES_SAID},
                                                    "level": {"type": "number", "description": LEVEL_SAID}}}},
                                 "what_it_is": {"type": "string", "maxLength": WHAT_IT_IS_CHARS,
                                                "description": WHAT_IT_IS_SAID},
                                 "timeframes": {"type": "array", "maxItems": 3,
                                                "items": {"type": "string", "maxLength": 12},
                                                "description": "higher timeframes the picture's parts are read on "
                                                               "(its labels say W, D, 4h, MTF...), or []"},
                                 "title": {"type": "string", "maxLength": TITLE_CHARS,
                                           "description": TITLE_SAID},
                                 "not_held": {"type": "array", "maxItems": NOT_HELD_MAX,
                                              "items": {"type": "string", "maxLength": PART_CHARS},
                                              "description": "data the picture shows that is on the NOT HELD list"}}}}


PLAN_SYSTEM = ("You read a picture of a trading indicator and list its parts, nothing else. Each part: a few plain words "
               "for what it does (never a name, author or brand shown in the picture) and its kind: line, band (two "
               "lines with or without a fill), fill, histogram, marker (arrows, dots, shapes on bars), label (text on "
               "the chart), box (a rectangle between bars), zone (a shaded price range that starts and stops), channel "
               "(two sloping parallel lines), profile (horizontal volume bars by price), segment (a line between two "
               "points), table, colour (bar or background colouring). Ignore the candles and the chart's own axes. "
               "List the SMALL parts too, each on its own: a key or info panel drawn on the chart (a table), a horizontal "
               "reference or guide line (a line), small labels or dots on a line, a level's price tag drawn on the "
               "chart at its right end (a label). A grid of shaded cells by price and time is a heatmap. "
               "NOT parts: the indicator's title, the value tags on the price scale, a readout of the "
               "current value, the chart's watermark. A horizontal guide level at a fixed value (an oscillator's 70 / "
               "30 or zero line) is a `line`, not a segment; a label is text the indicator writes ON the chart at a "
               "bar, never a tag on the axis. In `timeframes` list any higher timeframe a part is drawn on (a legend or label "
               "naming W, D, 4h, 1h, 'MTF' or 'HTF'); [] when none is shown. Mark a part `switches` when its colour changes "
               "with the trend or a condition, and `breaks` when it is a stepped level drawn as separate flat segments "
               "with gaps where it changes. Give `colours`: how many distinct colours the part shows; mark `smooth` "
               "when a line is a smooth curve. For a level, segment, box or zone give `ends`: where each one stops (at the "
               "bar price closes through it, where the next one starts, or on to the newest bar); mark `candle_edges` "
               "when a zone's top and bottom are one candle's own body and wick; give a guide line's fixed value in "
               "`level`. In `what_it_is` say what kind of indicator it is, by what it does. In `title` copy the indicator's own title from its "
               "legend word for word ('' when none is shown).")


def plan_ask() -> str:
    return ("List the parts of the indicator in this picture. Also list in `not_held` any data the picture shows that "
            "is on this NOT HELD list (UCT does not hold it): " + "; ".join(_not_held_list()) + ". Market cap, shares "
            "outstanding, earnings, sales and short interest ARE held: never list them.")


def read_parts(picture: Mapping[str, str], *, user_id: Any, cap_usd: float, calls: List[Dict[str, Any]],
               trace: Optional[Dict[str, Any]] = None) -> Optional[Dict[str, Any]]:
    """ONE cheap call: ``{"parts": [{part, kind}], "not_held": [str]}`` read off the picture, or None (no room, the cap,
    a failed or unreadable call). Charged in the turn's ledger like every call. Never raises."""
    trace = trace if trace is not None else {}
    try:
        import time
        from api.services.catalyst import cost_guard
        from api.services import definition_concierge as dc
        from api.services import definition_conversation as dconv
        market_date = dc._market_date()
        if not cost_guard.may_member_spend(market_date) or dc.spend_for(user_id, market_date) >= cap_usd:
            trace["picture_plan"] = "cap"
            return None
        from api.services.engine import _get_anthropic_client
        left = dconv.turn_seconds_left()
        timeout = PLAN_TIMEOUT_S if left is None else max(3.0, min(PLAN_TIMEOUT_S, left - dconv.TURN_MARGIN_S))
        client = _get_anthropic_client().with_options(max_retries=0, timeout=timeout)
        effort = {"output_config": {"effort": PLAN_EFFORT}} if dc.door_effort_kwargs() else {}
        started = time.monotonic()
        try:
            msg = client.messages.create(model=dc.MODEL, max_tokens=PLAN_MAX_TOKENS, system=PLAN_SYSTEM,
                                         tools=[plan_tool()], tool_choice={"type": "tool", "name": PLAN_TOOL_NAME},
                                         messages=[{"role": "user", "content": dconv.picture_content(picture, plan_ask())}],
                                         **effort)
        finally:
            dconv.note_call_seconds(time.monotonic() - started)
        usage = getattr(msg, "usage", None)
        ins = int(getattr(usage, "input_tokens", 0) or 0)
        outs = int(getattr(usage, "output_tokens", 0) or 0)
        spent = cost_guard.record(market_date, f"concierge:{user_id}", dc.MODEL, ins, outs)
        dc._record_spend(user_id, market_date, spent)
        calls.append({"input_tokens": ins, "output_tokens": outs, "cache_read_tokens": 0, "cache_creation_tokens": 0,
                      "usd": round(spent, 6), "picture_plan": True})
        got = next((getattr(b, "input", None) for b in (getattr(msg, "content", None) or [])
                    if getattr(b, "type", None) == "tool_use" and getattr(b, "name", None) == PLAN_TOOL_NAME), None)
        if not isinstance(got, Mapping):
            trace["picture_plan"] = "unread"
            return None
        parts = [p for p in parts_of({"parts": [{**p, "drawn": True} for p in got.get("parts") or []
                                                if isinstance(p, Mapping)]})]
        not_held = [re.sub(r"\s+", " ", str(n)).strip()[:PART_CHARS] for n in got.get("not_held") or []
                    if isinstance(n, str) and n.strip()][:NOT_HELD_MAX]
        tfs = [re.sub(r"\s+", "", str(t))[:12] for t in got.get("timeframes") or []
               if isinstance(t, str) and t.strip()][:3]
        named = named_of_title(got.get("title"))
        trace["picture_plan"] = {"kinds": sorted({p["kind"] for p in parts}), "not_held": len(not_held),
                                 "timeframes": len(tfs), **({"named": named["id"]} if named else {})}
        flagged = {}
        for raw in got.get("parts") or []:          # (round 7) the looks read with each part, kept by its words
            if isinstance(raw, Mapping):
                key = re.sub(r"\s+", " ", str(raw.get("part") or "")).strip()[:PART_CHARS]
                flagged[key] = {f: True for f in PLAN_FLAGS if raw.get(f) is True}
                n = raw.get("colours")
                if isinstance(n, int) and not isinstance(n, bool) and 2 <= n <= COLOURS_MAX:
                    flagged[key]["colours"] = n          # (round 8) one colour is the default and never kept
                if raw.get("ends") in ENDS:
                    flagged[key]["ends"] = raw["ends"]
                lv = raw.get("level")
                if isinstance(lv, (int, float)) and not isinstance(lv, bool) and raw.get("kind") == "line":
                    flagged[key]["level"] = lv
        what = re.sub(r"\s+", " ", str(got.get("what_it_is") or "")).strip()[:WHAT_IT_IS_CHARS]
        return {"parts": [{"part": p["part"], "kind": p["kind"], **flagged.get(p["part"], {})} for p in parts],
                "not_held": not_held,
                "timeframes": tfs,
                **({"what_it_is": what} if what else {}),
                **({"named": named} if named else {})}
    except Exception as exc:                       # noqa: BLE001 -- the ordinary routes answer
        import logging
        logging.getLogger(__name__).warning("[converse:picture] parts call failed: %s", type(exc).__name__)
        trace["picture_plan"] = "failed"
        return None


def needs_script(plan: Any) -> bool:
    """Does the picture show a part no formula draws (`SCRIPT_KINDS`)?"""
    parts = plan.get("parts") if isinstance(plan, Mapping) else None
    if isinstance(plan, Mapping) and plan.get("timeframes"):
        return True                                # (round 4) a higher timeframe is read by a script lane
    return any(isinstance(p, Mapping) and p.get("kind") in SCRIPT_KINDS for p in parts or [])


def _looks(part: Mapping[str, Any]) -> str:
    """(round 7) a part's looks in the plan's words: its colour switches; it breaks into segments; (round 8) its
    colours counted; a smooth curve."""
    return ((", its colour switches per bar" if part.get("switches") else "")
            + (f", {part['colours']} colours" if part.get("colours") else "")
            + (", separate flat segments with gaps where it changes" if part.get("breaks") else "")
            + (", a smooth curve" if part.get("smooth") else "")
            + (_ENDS_LOOK.get(part.get("ends"), ""))
            + (", top and bottom at one candle's own body and wick" if part.get("candle_edges") else "")
            + (f", a fixed guide at {part['level']:g}" if isinstance(part.get("level"), (int, float)) else ""))


#: (round 8b) where a level or zone stops, in the plan's words for the build
_ENDS_LOOK = {"cross": ", each one ends at the bar where price closes through it (kept on the chart, not deleted)",
              "next": ", each one ends where the next one starts",
              "latest": ", runs on to the newest bar"}


def plan_text(plan: Any) -> str:
    """The parts read off the picture, for the script lane's picture note ("" when there is no plan)."""
    parts = plan.get("parts") if isinstance(plan, Mapping) else None
    if not parts:
        return named_note(plan)
    tfs = plan.get("timeframes") or []
    return (" THE PICTURE'S PARTS, read before this build (build each, core first, list them in `parts`, and add "
            "nothing else): " + "; ".join(f"{p['part']} ({p['kind']}{_looks(p)})" for p in parts) + "."
            + (f" Read on a higher timeframe in the picture: {', '.join(tfs)}." if tfs else "") + named_note(plan))


NOT_HELD_LINE = "The picture also shows {what}, which UCT does not hold, so that part is not drawn; the rest is."

#: ⭐⭐ (round 8b) the member asked what the pictured indicator IS
WHAT_ASKED = re.compile(r"\bwhat(?:'s|\s+is|\s+are)\s+(?:this|that|these|those|it)\b|\bwhat\s+(?:indicator|study|tool)\b|"
                        r"\bwhich\s+(?:indicator|study|tool)\b|\bidentify\b|\bwhat\s+am\s+i\s+looking\s+at\b|"
                        r"\bwhat\s+does\s+(?:this|that|it)\s+(?:show|do|mean)\b", re.I)
WHAT_IT_IS_LINE = "This looks like {what}."


def with_identified(result: Any, plan: Any, words: Any) -> Any:
    """⭐⭐ (round 8b) "what is this indicator?" answered first: the plan's `what_it_is` opens the reply of a turn whose
    member asked, once. Never raises."""
    try:
        what = plan.get("what_it_is") if isinstance(plan, Mapping) else None
        if (not what or not isinstance(result, Mapping) or not result.get("ok")
                or not WHAT_ASKED.search(str(words or ""))):
            return result
        line = WHAT_IT_IS_LINE.format(what=str(what).strip().rstrip("."))
        said = str(result.get("reply") or "")
        if line in said:
            return result
        said = f"{line} {said}".strip()
        env = result.get("envelope")
        return {**result, "reply": said, **({"envelope": {**env, "reply": said}} if isinstance(env, Mapping) else {})}
    except Exception:                              # noqa: BLE001
        return result


def with_not_held(result: Any, plan: Any) -> Any:
    """⭐⭐ (round 3) DATA HONESTY: a built answer to a picture showing data UCT does not hold says so in ONE plain line."""
    try:
        not_held = plan.get("not_held") if isinstance(plan, Mapping) else None
        if not not_held or not isinstance(result, Mapping) or not result.get("ok"):
            return result
        line = NOT_HELD_LINE.format(what=" and ".join(not_held))
        said = str(result.get("reply") or "")
        if line in said:
            return result
        said = f"{said} {line}".strip()
        env = result.get("envelope")
        return {**result, "reply": said, **({"envelope": {**env, "reply": said}} if isinstance(env, Mapping) else {})}
    except Exception:                              # noqa: BLE001
        return result


#: ⭐⭐ (2026-12-11) GRACEFUL DEGRADATION: a picture the door cannot read (the vision reader is off, or the picture fails
#: the reader's own gates) never refuses the turn. The turn is built from the member's words, and the reply says so.
PICTURE_UNREAD_LINE = "UCT could not read the picture, so this is built from your words alone."


def with_picture_unread(result: Any) -> Any:
    """The turn's answer with `PICTURE_UNREAD_LINE` added to its reply (and its envelope's), once. Never raises."""
    try:
        if not isinstance(result, Mapping):
            return result
        said = str(result.get("reply") or "")
        if PICTURE_UNREAD_LINE in said:
            return result
        said = f"{said} {PICTURE_UNREAD_LINE}".strip()
        env = result.get("envelope")
        return {**result, "reply": said, **({"envelope": {**env, "reply": said}} if isinstance(env, Mapping) else {})}
    except Exception:                              # noqa: BLE001
        return result
