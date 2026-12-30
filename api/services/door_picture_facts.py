# -*- coding: utf-8 -*-
"""⭐⭐ (2026-12-22, rig measurement of master afe6e4a8: the pictures set scored lowest of five, 6 of 15 FAIL, every one
"the build does not match the member's picture") MORE OF A PICTURE IS HELD AGAINST THE BUILD'S OWN RUN.

`picture_reads` (2026-12-21) already compares a marker's count and a line's printed value, on the member's own chart. It
was live in that measurement and four of the six fails went past it. What each one needed, read off the run's captures:

  * picture-P015: the writer DID say "1 marker over about 160 candles" and the build marked 4 on the stretch read a
    quarter shorter, 5 a quarter longer. `picture_reads.count_differs` asks for a rare draw (under 5%) and 1 against 4
    is a 9% one, so nothing was said. On the SAME bars of the SAME chart a count off by half is not chance: `wide_gap`
    (a later drive, the same day: weighed on the stretch the writer READ, `read_gap`).
  * picture-P008: four boxes start inside the picture and the build starts one there. Nothing counted boxes: `boxes`.
  * picture-P007: the picture paints price candles orange and the build colours none, unsaid: `candles_coloured`.
  * picture-P003: the picture's channel runs past its left edge (over 160 candles) and the build's is an assumed 100
    bars, starting inside it, unsaid: `lines_past_left`.
  * picture-P014: the reply said "`Equity` reads 122.876 on the newest bar, where your picture prints 67,284". The
    build's equity starts at 100 on the first bar of whatever run it is given, and the check's run is the newest 1,500
    bars, not the chart's whole history: the 122.876 is the check's number, never the chart's. A value that is carried
    from bar to bar since the run began is NOT compared unless the run read the whole history (`carried_from_start`).

The writer of a picture build says these in `picture_facts` (`FIELD`), beside `picture_reads`, in the SAME call. What is
compared, and why nothing else is:

  * `candles_coloured` and `lines_past_left` are about the picture alone (is a thing there; does a line leave the
    frame), so they hold on any symbol. The second is compared only when the build's longest line is exactly as long
    as one of its own whole-number settings that the member did not type, and is placed a number of bars back from
    the bar being computed: an assumed length, not an anchor that falls elsewhere on another chart.
  * `boxes`, and the wider marker tolerance, are counts on bars: compared ONLY when the picture is provably of the
    member's chart (`picture_reads.same_bar`), over the stretch read a quarter shorter and a quarter longer.
  * NOT compared: a total a table prints (the picture's history is as long as its own platform loaded, never known),
    the texts of labels (one misread tag would make a difference of a build that has none), whether a pane belongs to
    the indicator (a picture's volume pane is the chart's), and anything on a chart that is not provably the member's.

A difference is a finding for the turn's ONE existing self-check repair and a plain sentence when the build that ships
still differs (`findings`, `disclosure`: `picture_reads`' own for its kinds, then these). No model call is added.

Kill switch: ``DOOR_PICTURE_FACTS=off``. Every function then answers as `picture_reads` alone does and the run keeps no
`placed`. The tool's field (`tool_field`) is read ONCE, at import, as every tool schema is: set the switch before the
process starts and the request's bytes are yesterday's. ⛔ NEVER RAISES.
"""
from __future__ import annotations

import math
import os
import re
from typing import Any, Dict, List, Mapping, Optional, Sequence

from api.services import picture_reads as pr

ENV = "DOOR_PICTURE_FACTS"
KEY = "picture_facts"
#: the most boxes a picture's count is taken for: past this, or overlapping, they are miscounted (a picture of some
#: twenty overlapping gap zones read as "12" would send a build that matches it back for repair)
BOX_MAX = 10
#: a count is a wide gap when one is at least this many times the other AND they are at least `GAP_MIN` apart
GAP_RATIO, GAP_MIN = 2, 3
#: (2026-12-22, rig picture-P015) the share of the writer's candle count left off the far end of the stretch a marker
#: count is weighed on (`read_gap`), rounded up to a whole bar. The read is a count of candles, good to a few in a
#: hundred: the one measured was 155 for a picture of 160, 3% out. A read that is SHORT only leaves bars of the picture
#: uncounted; a read that is LONG counts marks past the picture's left edge, so that end is what is trimmed, by more
#: than the error measured. (A read further out than this is still held by `read_gap`'s second test.)
READ_MARGIN = 0.05
#: how many of a kind's starts the run keeps the places of (the ones nearest the newest bar)
PLACED_MAX = 200
#: a line carried on to the left has no start
NO_START = 10 ** 9

FIELD = {
    "type": "object", "additionalProperties": False,
    "properties": {
        "candles_coloured": {"type": "boolean"},
        "boxes": {"type": "integer", "minimum": 0, "maximum": BOX_MAX},
        "lines_past_left": {"type": "boolean"},
    },
    "description": ("ONLY when the member attached a picture, beside `picture_reads`: what else the picture plainly "
                    "shows of the indicator, each one left out unless it is beyond doubt (never a guess). "
                    "`candles_coloured`: true when some of the price candles are painted a colour of the indicator's "
                    "own (a third colour, beside the chart's usual up and down candle colours). `boxes`: how many "
                    "rectangles or zones of the indicator START inside the picture (the left edge of each is in "
                    f"view), counted one by one; left out when there are more than {BOX_MAX}, or they overlap or "
                    "crowd. `lines_past_left`: true when the "
                    "indicator's straight drawn lines or channel run on past the picture's left edge (they start "
                    "before the first candle shown). UCT runs this script on the member's chart and compares. Omit "
                    "the field on any other turn."),
}

#: what a picture turn's request adds, after `picture_reads.ASK_NOTE`
ASK_NOTE = (" In `picture_facts`, also only beyond doubt: whether some price candles are painted a colour of the "
            "indicator's own, how many of its boxes start inside the picture, and whether its straight lines run on "
            "past the picture's left edge.")


def on() -> bool:
    """Is this module's part on: its own switch, and `picture_reads`' (its ticker, close and candle count are read)."""
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no") and pr.on()
    except Exception:                              # noqa: BLE001
        return False


def tool_field() -> Dict[str, Any]:
    """``{KEY: FIELD}`` for the script tool's properties, or {} with the switch off (read when the tool is built)."""
    try:
        return {KEY: FIELD} if (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no") else {}
    except Exception:                              # noqa: BLE001
        return {}


def ask_note(picture: Any) -> str:
    """`picture_reads.ask_note`, and `ASK_NOTE` after it on a picture turn while the switch is on."""
    said = pr.ask_note(picture)
    return said + ASK_NOTE if said and on() else said


# ------------------------------------------------------------------------------------------- what the run keeps for it
def placed(drawings: Any, bars: int, dropped: Any = None) -> Optional[Dict[str, Any]]:
    """Where a run's boxes and lines START, small: ``{"box": [bars back from the newest bar, ...], "strips": n,
    "reach": bars back | None, "cut": [kind, ...]}``. ``box``: each box wider than one bar, nearest first, at most
    `PLACED_MAX`; ``strips``: the boxes one bar wide or less (a shading built of slices, never a zone); ``reach``: how
    far back the longest straight line starts (`NO_START` when one is carried on to the left); ``cut``: the kinds whose
    older drawings the run no longer holds (replaced by newer ones, or past `PLACED_MAX`). None with the switch off,
    with nothing placed, or when it cannot be read."""
    try:
        if not on() or not isinstance(drawings, list) or not isinstance(bars, int) or bars <= 0:
            return None
        last = bars - 1
        boxes: List[int] = []
        strips, reach = 0, None
        for d in drawings:
            p = d.get("props") if isinstance(d, Mapping) and isinstance(d.get("props"), Mapping) else None
            if p is None:
                continue
            if d.get("kind") == "box":
                left, right = p.get("left"), p.get("right")
                if not _n(left) or not _n(right):
                    continue
                if abs(right - left) <= 1:
                    strips += 1
                else:
                    boxes.append(int(last - min(left, right)))
            elif d.get("kind") == "line":
                xs = [x for x in (p.get("x1"), p.get("x2")) if _n(x)]
                if not xs:
                    continue
                back = NO_START if p.get("extend") in ("left", "both") else int(last - min(xs))
                reach = back if reach is None else max(reach, back)
        if not boxes and not strips and reach is None:
            return None
        cut = sorted(str(k) for k, v in (dropped or {}).items() if _n(v) and v > 0) if isinstance(dropped, Mapping) else []
        boxes.sort()
        if len(boxes) > PLACED_MAX:
            boxes, cut = boxes[:PLACED_MAX], sorted(set(cut) | {"box"})
        return {"box": boxes, "strips": strips, "reach": reach, "cut": cut}
    except Exception:                              # noqa: BLE001 -- nothing is kept, nothing is compared
        return None


def _n(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


# ---------------------------------------------------------------------------------------------- what the picture says
def facts_of(answer: Any) -> Optional[Dict[str, Any]]:
    """The answer's ``picture_facts`` and the frame `picture_reads` gives them (its ticker, newest close and candle
    count): ``{candles, boxes, lines_past_left, symbol, last_close, bars}``, each None when it was not said or is
    malformed. None when no fact was said (an answer of the older shape)."""
    try:
        raw = answer.get(KEY) if isinstance(answer, Mapping) else None
        if not isinstance(raw, Mapping):
            return None
        boxes = raw.get("boxes")
        out: Dict[str, Any] = {
            "candles": raw.get("candles_coloured") if isinstance(raw.get("candles_coloured"), bool) else None,
            "boxes": boxes if isinstance(boxes, int) and not isinstance(boxes, bool) and 0 <= boxes <= BOX_MAX else None,
            "lines_past_left": raw.get("lines_past_left") if isinstance(raw.get("lines_past_left"), bool) else None,
        }
        if all(v is None for v in out.values()):
            return None
        frame = answer.get(pr.KEY) if isinstance(answer.get(pr.KEY), Mapping) else {}
        close, bars = frame.get("last_close"), frame.get("bars")
        out["symbol"] = pr._ticker(frame.get("symbol"))
        out["last_close"] = float(close) if _n(close) and close > 0 else None
        out["bars"] = int(bars) if isinstance(bars, int) and not isinstance(bars, bool) and bars >= pr.MIN_BARS else None
        return out
    except Exception:                              # noqa: BLE001
        return None


def carried(answer: Any, earlier: Any) -> Dict[str, Any]:
    """What a repaired answer says of the picture: its own `picture_reads` and `picture_facts`, or (one left out) the
    turn's first, put on it. ``earlier``: what this returned for the answer before (None for the first)."""
    was = earlier if isinstance(earlier, Mapping) else {}
    reads = pr.carried(answer, was.get(pr.KEY))
    facts = was.get(KEY)
    try:
        if isinstance(answer, dict) and on():
            if isinstance(answer.get(KEY), Mapping):
                facts = answer[KEY]
            elif isinstance(facts, Mapping):
                answer[KEY] = dict(facts)
    except Exception:                              # noqa: BLE001
        pass
    return {pr.KEY: reads, KEY: facts}


# ------------------------------------------------------------------------------------------------------- the compare
def wide_gap(picture: int, fewest: int, most: int) -> Optional[str]:
    """``"more"`` / ``"fewer"`` when the build's count on the picture's own bars is at least `GAP_RATIO` times the
    picture's (or the picture's that many times the build's) and at least `GAP_MIN` apart; None otherwise. ``fewest``
    / ``most`` as `picture_reads.count_differs`: 1 against 4 is wide, 2 against 4 and 3 against 1 are not."""
    if fewest >= GAP_RATIO * picture and fewest - picture >= GAP_MIN:
        return "more"
    if picture >= GAP_RATIO * most and picture - most >= GAP_MIN:
        return "fewer"
    return None


def read_gap(picture: int, fewest: int, seen: int, most: int) -> Optional[str]:
    """A marker count against the picture's: ``"more"`` / ``"fewer"`` / None. ``seen``: the build's count over the
    stretch the writer READ, less `READ_MARGIN`; ``fewest`` / ``most``: over it a quarter shorter / longer.

    (2026-12-22, rig picture-P015) "more" was weighed on the quarter-shorter stretch alone. The writer read 155 candles,
    that stretch was 116 bars, and the picture's OWN mark sat 117 bars back: the build's two marks beside it fell one
    bar outside, 2 were counted where the build marks 4 against the picture's 1, and nothing was said (a read of 160
    counts them: the rule turned on five candles of an estimate). So "more" has two tests, and both must hold:

      * HOW MANY is weighed where the picture is: a `wide_gap` between the picture's count and ``seen``;
      * and the build marks more than the picture on the quarter-shorter stretch too (``fewest`` above the picture's).
        A build that IS the picture's rule marks, on any stretch inside the picture, no more than the picture shows,
        so it can never be found while the read is under a third too long: exactly what held it before.

    "Fewer" is `wide_gap`'s, on the quarter-longer stretch, as it was."""
    if fewest > picture and wide_gap(picture, seen, seen) == "more":
        return "more"
    return "fewer" if wide_gap(picture, fewest, most) == "fewer" else None


def read_stretch(n: int) -> int:
    """The bars ``seen`` is counted over for a read of ``n`` candles: the read less `READ_MARGIN` (rounded up), never
    shorter than the quarter-shorter stretch. One authority: `differences` and `door_picture_fit.items` both read it."""
    return max(int(n * (1 - pr.BARS_SLACK)), n - int(math.ceil(n * READ_MARGIN)))


def count_differs(picture: int, fewest: int, most: int) -> Optional[str]:
    """`picture_reads.count_differs` (a rare draw), or a `wide_gap`."""
    return pr.count_differs(picture, fewest, most) or wide_gap(picture, fewest, most)


#: a name the script gives `bar.state` (`const st = bar.state, i = bar.input`)
_STATE_NAME = re.compile(r"(?<![\w$.])([A-Za-z_$][\w$]*)\s*=\s*bar\s*\.\s*state\b")


def carried_from_start(source: Any, key: Any) -> bool:
    """Is the output ``key``'s value one the script carries from bar to bar since the run's first bar (an equity curve,
    a running count: kept in `bar.state`, or a trade book's)? Read off the text: what the script returns for the key,
    and (a bare name) what that name was set to. Such a value depends on where the run starts."""
    try:
        if not isinstance(source, str) or not isinstance(key, str) or not key:
            return False
        names = set(_STATE_NAME.findall(source))
        held = re.compile(r"\bbar\s*\.\s*(?:state|trade)\b"
                          + "".join(rf"|(?<![\w$.]){re.escape(n)}\s*\." for n in sorted(names)))
        k = re.escape(key)
        said = [m.group(1) for m in re.finditer(rf"(?<![\w$.]){k}\s*:\s*([^,}}\n]+)", source)]
        if re.search(rf"[{{,]\s*{k}\s*[,}}]", source):         # shorthand: `return { f, s, eq }`
            said.append(key)
        if pr.always_on():      # ⭐⭐ (2026-12-22, rig picture-P014) `eq: { value: eq, color: ... }`: its value is `eq`
            said += [m.group(1) for e in list(said) for m in re.finditer(r"\bvalue\s*:\s*([^,}\n]+)", e)]
        for expr in list(said):
            name = expr.strip()
            if re.fullmatch(r"[A-Za-z_$][\w$]*", name):
                said += [m.group(1) for m in re.finditer(
                    rf"(?<![\w$.]){re.escape(name)}\s*=(?!=)\s*([^;\n]+)", source)]
        return any(held.search(e) for e in said)
    except Exception:                              # noqa: BLE001
        return False


def _whole_history(verdict: Any) -> bool:
    try:
        from api.services import door_self_verify as dsv
        facts = getattr(verdict, "facts", None) or {}
        return isinstance(facts.get("bars"), int) and dsv.read_whole_history(facts.get("tf"), facts["bars"])
    except Exception:                              # noqa: BLE001
        return False


_PLOTTED = ("line", "step", "area", "histogram", "candles")
#: a drawing placed a number of bars back from the bar being computed (never from a remembered bar: an anchor)
_FROM_NEWEST = re.compile(r"\bbar\s*\.\s*index\s*-")
_INT_INPUT = re.compile(r"([A-Za-z_$][\w$]*)\s*:\s*\{([^{}]*)\}")


def _whole_settings(source: Any) -> List[Dict[str, Any]]:
    """The script's whole-number settings, ``[{key, label, default}]``, read off its ``inputs`` (each on one level)."""
    out: List[Dict[str, Any]] = []
    m = re.search(r"\binputs\s*:\s*\{", source if isinstance(source, str) else "")
    if not m:
        return out
    for e in _INT_INPUT.finditer(source, m.end()):
        if re.search(r"\b(?:compute|outputs)\b", source[m.end():e.start()]):
            break
        default = re.search(r"\bdefault\s*:\s*(\d+)\s*(?:[,}]|$)", e.group(2))
        label = re.search(r"\blabel\s*:\s*(['\"`])((?:(?!\1).){0,80})\1", e.group(2))
        if default:
            out.append({"key": e.group(1), "label": label.group(2) if label else e.group(1), "default": int(default.group(1))})
    return out


def _typed(message: Any, number: int) -> bool:
    return bool(re.search(rf"(?<![\w.]){number}(?![\w.]*\d)", str(message or "")))


def differences(answer: Any, source: Any, outputs: Sequence[Mapping[str, Any]], verdict: Any, chart: Any,
                closes: Optional[Sequence[Any]] = None, message: Any = None) -> List[Dict[str, Any]]:
    """`picture_reads.differences`, less a value that cannot be compared (`carried_from_start`), plus a marker count
    a `read_gap` apart and what `picture_facts` says that the build's run does not show (``kind``: "candles", "boxes",
    "span"). With the switch off: `picture_reads.differences` as it is. Never raises."""
    if not on():
        return pr.differences(answer, outputs, verdict, chart, closes)
    try:
        from api.services import door_self_verify as dsv
        where = dsv.chart_of(chart)
        ran = verdict is not None and bool(getattr(verdict, "ran", False))
        framed = isinstance(answer, Mapping) and isinstance(answer.get(pr.KEY), Mapping)
        if closes is None and framed and where is not None and ran:       # read once, for both compares
            closes = [r.get("c") for r in dsv.read_bars(*where)]
        out = pr.differences(answer, outputs, verdict, chart, closes)
    except Exception:                              # noqa: BLE001 -- a check never breaks a turn
        return []
    try:
        if out and not _whole_history(verdict):
            out = [d for d in out if not (d.get("kind") == "value" and carried_from_start(source, d.get("key")))]
        record = (getattr(verdict, "record", None) or {}) if ran else {}
        reads = pr.reads_of(answer, outputs) if ran and where is not None else None
        back = pr.same_bar(reads, where[0], closes or []) if reads else None
        if reads and back is not None and reads.get("bars"):
            n = reads["bars"]
            short, long_ = int(n * (1 - pr.BARS_SLACK)), int(math.ceil(n * (1 + pr.BARS_SLACK)))
            near = read_stretch(n)
            for key, shown in reads["markers"].items():
                row = (record.get("outputs") or {}).get(key) or {}
                recent, fired = row.get("recent"), row.get("fired")
                if (any(d.get("key") == key for d in out) or not isinstance(recent, list) or not isinstance(fired, int)
                        or (len(recent) < fired and recent and max(recent) < back + long_)):
                    continue
                fewest = sum(1 for b in recent if back <= b < back + short)
                most = sum(1 for b in recent if back <= b < back + long_)
                seen = sum(1 for b in recent if back <= b < back + near)
                way = read_gap(shown, fewest, seen, most)
                if way:
                    out.append({"kind": "count", "key": key, "label": row.get("label") or key, "picture": shown,
                                "build": seen if way == "more" else most, "way": way, "bars": n, "sym": where[0]})
        facts = facts_of(answer)
        if not facts:
            return out
        if facts["candles"] is True and isinstance(source, str) and source.strip() and not any(
                isinstance(o, Mapping) and o.get("type") == "barcolor" for o in outputs or []):
            out.append({"kind": "candles", "key": "candles"})
        spots = (record.get("drawings") or {}).get("placed") if isinstance(record.get("drawings"), Mapping) else None
        if not isinstance(spots, Mapping) or not facts["bars"]:
            return out
        n = facts["bars"]
        short, long_ = int(n * (1 - pr.BARS_SLACK)), int(math.ceil(n * (1 + pr.BARS_SLACK)))
        starts = spots.get("box")
        if facts["boxes"] is not None and isinstance(starts, list) and where is not None:
            back = pr.same_bar(facts, where[0], closes or [])
            # older boxes the run no longer holds, with every one it does hold inside the stretch: not counted here
            cut = (back is not None and "box" in (spots.get("cut") or [])
                   and (not starts or max(starts) < back + long_))
            strips = int(spots.get("strips") or 0)       # a shading built of slices is not a count of zones
            if back is not None and not cut and strips <= len(starts):
                fewest = sum(1 for b in starts if back <= b < back + short)
                most = sum(1 for b in starts if back <= b < back + long_)
                way = count_differs(facts["boxes"], fewest, most)
                if way:
                    out.append({"kind": "boxes", "key": "boxes", "picture": facts["boxes"],
                                "build": fewest if way == "more" else most, "way": way, "bars": n, "sym": where[0]})
        reach = spots.get("reach")
        if (facts["lines_past_left"] is True and isinstance(reach, int) and not isinstance(reach, bool)
                and 0 < reach < short and _FROM_NEWEST.search(source if isinstance(source, str) else "")
                and not any(isinstance(o, Mapping) and o.get("type", "line") in _PLOTTED for o in outputs or [])):
            setting = next((s for s in _whole_settings(source) if abs(s["default"] - reach) <= 1
                            and not _typed(message, s["default"])), None)
            if setting:
                out.append({"kind": "span", "key": setting["key"], "label": setting["label"],
                            "default": setting["default"], "build": reach, "bars": n})
        return out
    except Exception:                              # noqa: BLE001 -- what `picture_reads` found stands
        return out


_BASE = ("count", "value")
ASSUMED_DETAIL = ("The picture is of this same chart, so the build can match it: a number or a rule this script ASSUMED "
                  "is not the picture's. Change the assumed one so the run comes out as the picture shows, keep "
                  "everything read from the picture, and say in `reply` what was assumed. If nothing assumed can "
                  "explain it, keep the build and say plainly in `reply` how it differs from the picture.")
CANDLES_DETAIL = ("Paint those candles: an output of type 'barcolor', in the picture's colour, on the bars where the "
                  "condition the picture highlights holds, and keep everything else. ONLY if the member's words ask "
                  "for one other part of the picture and not this, keep the script as it is and say in `reply` that "
                  "the picture's candle colours are not included.")
SPAN_DETAIL = ("The picture's lines are longer than this setting's default, or are carried on to the left of where "
               "they are fitted: match the picture (a longer default, or the same lines extended to the left), keep "
               "everything else, and say in `reply` that the length is assumed.")


def _boxes(n: int) -> str:
    return "1 box" if n == 1 else f"{n} boxes"


def findings(diffs: Sequence[Mapping[str, Any]]) -> List[Any]:
    """`door_self_verify.Finding`s (code ``picture-differs``) for the turn's one self-check repair: `picture_reads`'
    own for a count or a value, then one for each other kind. [] for none. Never raises."""
    try:
        out = list(pr.findings([d for d in diffs if d.get("kind") in _BASE]))
        told = bool(out)                               # `picture_reads` already said what to change
        from api.services.door_self_verify import Finding
        for d in diffs:
            if d.get("kind") == "candles":
                out.append(Finding("picture-differs", "candles", (
                    "the member's picture paints some of its price candles in a colour of the indicator's own, and "
                    "this script colours no candle (it declares no output of type 'barcolor')"), detail=CANDLES_DETAIL))
            elif d.get("kind") == "boxes":
                out.append(Finding("picture-differs", "boxes", (
                    f"it starts {_boxes(d['build'])} on the stretch of {d['sym']} bars the member's picture shows, "
                    f"where the picture shows {_boxes(d['picture'])} starting"), detail="" if told else ASSUMED_DETAIL))
            elif d.get("kind") == "span":
                out.append(Finding("picture-differs", str(d["key"]), (
                    f"its lines start {d['build']} bars back (`{d['label']}`, {d['default']}), inside the picture: the "
                    f"member's picture shows about {d['bars']} candles and its lines run across all of them and on "
                    "past its left edge"), detail=SPAN_DETAIL))
        return out
    except Exception:                              # noqa: BLE001
        return []


_CANDLES_SAID = re.compile(r"\bcandles?\b[^.!?]*\b(?:colou?r\w*|paint\w*|highlight\w*)\b|"
                           r"\b(?:colou?r\w*|paint\w*|highlight\w*)\b[^.!?]*\bcandles?\b", re.I)


def disclosure(diffs: Sequence[Mapping[str, Any]], reply: Any = None, source: Any = None) -> str:
    """The member's sentences for a build that ships still differing from their picture ('' for none):
    `picture_reads.disclosure` for a count or a value (given the ``source``, with `picture_reads.ALWAYS_ENV` on:
    `mismatch_said`), then at most two of these. ``reply``: what the reply already says; candle colours it already
    speaks of are not said again."""
    try:
        base = [d for d in diffs if d.get("kind") in _BASE]
        said = [mismatch_said(base, source) if isinstance(source, str) and pr.always_on() else pr.disclosure(base)]
        more: List[str] = []
        for d in diffs:
            if d.get("kind") == "boxes":
                more.append(f"Your picture shows {_boxes(d['picture'])} starting on these bars, and this draws "
                            f"{_boxes(d['build'])} there. The rule that places them is my assumption, so tell me the "
                            "picture's own settings and I will match it.")
            elif d.get("kind") == "span":
                more.append("Your picture's lines run across the whole picture and past its left edge, and these start "
                            f"{d['build']} bars back. `{d['label']}` ({d['default']}) is my assumption: raise it in the "
                            "settings to stretch them.")
            elif d.get("kind") == "candles" and not (isinstance(reply, str) and _CANDLES_SAID.search(reply)):
                more.append("Your picture also colours some of the price candles, and this build does not colour "
                            "candles. Ask and I will add that.")
        return " ".join(s for s in said + more[:2] if s)
    except Exception:                              # noqa: BLE001
        return ""


# ------------------------------------------------------------------ (2026-12-22) a picture finding that is not resolved
# ⭐⭐ rig drive P6034p: a picture finding was repaired only inside the 45 s hint budget, so every picture whose first
# call took over ~19 s shipped with the finding as one vague sentence ("A number I assumed is not the picture's").
# A picture finding is now repaired whenever a repair call fits the TURN (`whenever_fits`; the caller asks
# `definition_conversation.another_call_fits`), and one that survives is said with both figures (`mismatch_said`).
# Kill switch for both, and for the printed value's tolerance: `picture_reads.ALWAYS_ENV` (off: as before).
def whenever_fits(findings: Any) -> bool:
    """Is a ``picture-differs`` finding among ``findings`` (and `picture_reads.ALWAYS_ENV` on)? Its repair is started
    whenever a repair call fits the turn, not only inside the hint budget. Never raises."""
    try:
        return pr.always_on() and any(getattr(f, "code", None) == "picture-differs" for f in findings or ())
    except Exception:                              # noqa: BLE001 -- a gate never breaks a turn
        return False


_IDENT = re.compile(r"(?<![\w$.'\"])([A-Za-z_$][\w$]*)")
_QUOTED = re.compile(r"(['\"`])((?:(?!\1).)*)\1")
_INPUT_ALIAS = re.compile(r"([A-Za-z_$][\w$]*)\s*=\s*bar\s*\.\s*input\b(?!\s*\.)")
_NUMERIC_TYPE = re.compile(r"\btype\s*:\s*['\"](?:int|float|number)['\"]")
_ANY_TYPE = re.compile(r"\btype\s*:")
_NUMBER_DEFAULT = re.compile(r"\bdefault\s*:\s*(-?\d+(?:\.\d+)?)\s*(?:[,}]|$)")
#: the most expressions followed back from an output to the settings it reads
_FOLLOW_MAX = 60


def _one_expr(text: str, start: int) -> str:
    """The expression that starts at ``start``: up to the first comma or semicolon outside brackets and quotes, a
    closing bracket that was not opened in it, or a line's end outside brackets."""
    depth, quote, i = 0, "", start
    while i < len(text):
        ch = text[i]
        if quote:
            if ch == "\\":
                i += 1
            elif ch == quote:
                quote = ""
        elif ch in "'\"`":
            quote = ch
        elif ch in "([{":
            depth += 1
        elif ch in ")]}":
            depth -= 1
            if depth < 0:
                break
        elif depth == 0 and (ch in ",;" or ch == "\n"):
            break
        i += 1
    return text[start:i]


def numeric_settings(source: Any) -> List[Dict[str, Any]]:
    """The script's number settings, ``[{key, label, default}]`` (``default`` as written), read off its ``inputs``:
    each of type int / float / number, or of no type with a number for its default."""
    out: List[Dict[str, Any]] = []
    m = re.search(r"\binputs\s*:\s*\{", source if isinstance(source, str) else "")
    if not m:
        return out
    for e in _INT_INPUT.finditer(source, m.end()):
        if re.search(r"\b(?:compute|outputs)\b", source[m.end():e.start()]):
            break
        default = _NUMBER_DEFAULT.search(e.group(2))
        if default and (_NUMERIC_TYPE.search(e.group(2)) or not _ANY_TYPE.search(e.group(2))):
            label = re.search(r"\blabel\s*:\s*(['\"`])((?:(?!\1).){0,80})\1", e.group(2))
            out.append({"key": e.group(1), "label": label.group(2) if label else e.group(1),
                        "default": default.group(1)})
    return out


def settings_read_by(source: Any, key: Any) -> Optional[List[str]]:
    """The keys of the settings the output ``key``'s value is computed from, read off ``compute``: what it returns for
    the key, followed back through the names and the `bar.set` series it reads. None when that cannot be told (no
    ``compute``, settings read whole, a value kept in `bar.state`, a function of the script's own, or too long a
    chain): a setting is then never named."""
    try:
        if not isinstance(source, str) or not isinstance(key, str) or not re.fullmatch(r"[A-Za-z_$][\w$]*", key):
            return None
        m = re.search(r"\bcompute\s*\(", source)
        if not m:
            return None
        body = source[m.start():]
        if re.search(r"\}\s*=\s*bar\s*\.\s*input\b", body) or re.search(r"\bbar\s*\.\s*input\s*\[", body):
            return None
        aliases = set(_INPUT_ALIAS.findall(body))
        states = set(_STATE_NAME.findall(body))
        queue = [_one_expr(body, e.end()) for e in re.finditer(rf"(?<![\w$.]){re.escape(key)}\s*:(?!:)", body)]
        if re.search(rf"[{{,]\s*{re.escape(key)}\s*[,}}]", body):
            queue.append(key)
        if not queue:
            return None
        seen: set = set()
        read: List[str] = []
        steps = 0
        while queue:
            steps += 1
            if steps > _FOLLOW_MAX:
                return None
            e = queue.pop()
            if re.search(r"\bbar\s*\.\s*state\b", e) or any(re.search(rf"(?<![\w$.]){re.escape(n)}\s*\.", e)
                                                            for n in states):
                return None
            for alias in sorted(aliases) + ["bar.input"]:
                read += re.findall(rf"(?<![\w$]){re.escape(alias)}\s*\.\s*([A-Za-z_$][\w$]*)", e)
            for q in _QUOTED.findall(e):
                name = q[1]
                if ("'" + name) in seen or not re.fullmatch(r"[A-Za-z_$][\w$]*", name):
                    continue
                seen.add("'" + name)
                sets = list(re.finditer(rf"\bbar\s*\.\s*set\s*\(\s*['\"`]{re.escape(name)}['\"`]\s*,", body))
                if len(sets) > 1:              # a series set in two places: which one holds is a condition's
                    return None
                queue += [_one_expr(body, x.end()) for x in sets]
            for name in _IDENT.findall(_QUOTED.sub("''", e)):
                if name in seen or name in aliases or name == "bar":
                    continue
                seen.add(name)
                if re.search(rf"\bfunction\s+{re.escape(name)}\b|(?<![\w$.]){re.escape(name)}\s*=\s*"
                             r"(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*=>", body):
                    return None
                given = list(re.finditer(rf"(?<![\w$.]){re.escape(name)}\s*(?:[-+*/]?=)(?![=>])", body))
                # a name given its value in more than one place, or declared to be changed (`let`), may take it
                # under a condition the expression does not show: what it reads cannot be told from here
                changed = re.search(rf"\b(?:let|var)\s+(?:[^;]*?[\s,])?{re.escape(name)}\b", body)
                if len(given) > 1 or (given and changed):
                    return None
                queue += [_one_expr(body, x.end()) for x in given]
        return sorted(set(read))
    except Exception:                              # noqa: BLE001
        return None


def setting_of(source: Any, key: Any) -> Optional[Dict[str, Any]]:
    """The ONE number setting the output ``key`` is computed from, or None: when it reads none, more than one, or
    what it reads cannot be told (`settings_read_by`)."""
    read = settings_read_by(source, key)
    if read is None:
        return None
    numbers = {s["key"]: s for s in numeric_settings(source)}
    hit = [numbers[k] for k in read if k in numbers]
    return hit[0] if len(hit) == 1 else None


def mismatch_said(diffs: Sequence[Mapping[str, Any]], source: Any) -> str:
    """The member's sentence for each count or value (at most two) the shipped build still differs from the picture
    on: the part, the picture's figure, the build's figure, and (when the part is computed from exactly one number
    setting, `setting_of`) that setting. '' for none. Never raises."""
    try:
        said: List[str] = []
        for d in diffs[:2]:
            if d.get("kind") == "count":
                line = (f"Your picture shows `{d['label']}` {pr._times(d['picture'])} on these bars and mine marks it "
                        f"{pr._times(d['build'])}")
            elif d.get("kind") == "value":
                line = (f"Your picture's `{d['label']}` reads {pr._n(d['picture'])} on the last bar and mine reads "
                        f"{pr._n(d['build'])}")
            else:
                continue
            setting = setting_of(source, d.get("key"))
            said.append(f"{line}: changing `{setting['label']}` ({setting['default']}) in the settings moves it."
                        if setting else f"{line}.")
        return " ".join(said)
    except Exception:                              # noqa: BLE001
        return pr.disclosure(diffs)
