# -*- coding: utf-8 -*-
"""⭐⭐ (2026-12-21, rig grades: "picture-rebuild fidelity", 191 rows, 41% FAIL among the builds that carry one) A BUILD MADE
FROM A PICTURE IS COMPARED WITH WHAT THE PICTURE PRINTS.

picture-P015: the picture shows ONE marker and the rebuild, on an assumed "2x the 50-day average", put five or six on
the same bars; the reply said the multiple was assumed and nothing of the difference. picture-P011: the picture's
legend reads 0.5287 for the line and the rebuild, on an assumed benchmark, reads 0.4802 on the same bar. In both the
writer had the number in front of it and never checked its build against it.

The writer of a picture build now also says what the picture PRINTS (`FIELD`, the answer's ``picture_reads``): the
ticker, the newest candle's close, about how many candles it shows, how many of a marker it shows, and the number it
prints for a line. UCT has the build's own run on the member's chart (`door_self_verify`), so it compares the two:

  * ONLY ON THE SAME CHART. A picture of another symbol, another day or another timeframe says nothing about this
    run, so nothing is compared unless the picture's ticker is the chart's and its newest close is the close of one of
    the chart's newest bars (`same_bar`, within `CLOSE_TOLERANCE`). That bar is where the picture ends.
  * A MARKER COUNT differs when the picture's count would be a rare draw (under `RARE`) from the build's own count on
    the same stretch of bars, read with the stretch a quarter shorter and a quarter longer than the writer's estimate
    of it (`BARS_SLACK`): 5 against 1 differs, 3 against 1 does not, 0 against 3 does.
  * A LINE'S VALUE differs when the build's value on that bar is further from the printed number than the print's own
    last digit and `VALUE_TOLERANCE` of it allow.

A difference is a finding for the turn's ONE existing self-check repair (`findings`: the assumed numbers are changed,
never what the picture shows) and, whatever the repair did, a plain sentence in the reply when the build that ships
still differs (`disclosure`). Kill switch: ``DOOR_PICTURE_READS=off`` (the field stays in the schema; nothing is
compared or said). Pure functions over what the run already holds; ⛔ NEVER RAISES.
"""
from __future__ import annotations

import math
import os
import re
from typing import Any, Dict, List, Mapping, Optional, Sequence

ENV = "DOOR_PICTURE_READS"
KEY = "picture_reads"
#: the picture's newest close and a chart bar's close are the same bar's within this share (a vendor's rounding)
CLOSE_TOLERANCE = 0.0005
#: how far back from the chart's newest bar the picture's newest bar is looked for
NEWEST_BARS = 30
#: the writer's count of the candles across the picture is an estimate: the stretch is read this much shorter and longer
BARS_SLACK = 0.25
#: a picture's count that the build's own count would give less often than this is a difference
RARE = 0.05
#: a line's value may sit this share from the printed number (another vendor's close, a rounding inside the formula)
VALUE_TOLERANCE = 0.02
#: ⭐⭐ (2026-12-22, rig picture-P014: two EMAs 0.3-0.7 off the legend's 347.38 / 347.72, inside 2%: +-6.96) a value the
#: picture PRINTS as text (the writer marks it ``printed``) may sit only its last digit and this share from the build's
#: (`value_differs`); one the writer did not mark keeps `VALUE_TOLERANCE` (`DOOR_PICTURE_REPAIR_ALWAYS=off`: always)
PRINTED_TOLERANCE = 0.001
#: kill switch for the picture findings' repair whenever it fits the turn, the printed value's tolerance and the reply
#: naming both figures (`door_picture_facts`): ``DOOR_PICTURE_REPAIR_ALWAYS=off`` is master before them
ALWAYS_ENV = "DOOR_PICTURE_REPAIR_ALWAYS"
#: the fewest candles a picture's stretch is compared over, and the most markers counted one by one
MIN_BARS, MAX_COUNT = 20, 60

FIELD = {
    "type": "object", "additionalProperties": False,
    "properties": {
        "symbol": {"type": "string", "maxLength": 16},
        "last_close": {"type": "number"},
        "bars": {"type": "integer", "minimum": 10, "maximum": 5000},
        "markers": {"type": "array", "maxItems": 4, "items": {
            "type": "object", "additionalProperties": False, "required": ["output", "count"],
            "properties": {"output": {"type": "string", "maxLength": 60},
                           "count": {"type": "integer", "minimum": 0, "maximum": MAX_COUNT}}}},
        "values": {"type": "array", "maxItems": 4, "items": {
            "type": "object", "additionalProperties": False, "required": ["output", "value"],
            "properties": {"output": {"type": "string", "maxLength": 60},
                           "value": {"type": "string", "maxLength": 20}}}},
    },
    "description": ("ONLY when the member attached a picture: what the picture PRINTS or plainly shows, each one left "
                    "out unless it can be read beyond doubt (never a guess). `symbol`: the ticker printed on it. "
                    "`last_close`: its newest candle's close, as printed. `bars`: about how many candles it shows "
                    "across. `markers`: for a marker output of THIS script (its key), how many of that marker the "
                    "picture shows, counted one by one (left out when they crowd or run off the edge). `values`: for "
                    "a line output of THIS script (its key), the number the picture prints for that line on its "
                    "newest bar (a legend value or an axis tag), copied as printed. UCT runs this script on the "
                    "member's chart and compares. Omit the field on any other turn."),
}

#: what a picture turn's request says of the field (the JavaScript lane's first user turn, before the picture note)
ASK_NOTE = ("\n\nALSO SAY WHAT THE PICTURE PRINTS, in `picture_reads`: its ticker, its newest close, about how many "
            "candles it shows, how many of each marker you can count, and the number its legend prints for a line. "
            "Only what can be read beyond doubt. UCT runs this build on the member's chart and checks it against them.")


def always_on() -> bool:
    """Is `ALWAYS_ENV` on (on unless off / 0 / false / no)? Never raises (on)."""
    try:
        return (os.environ.get(ALWAYS_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                              # noqa: BLE001
        return True


#: what the writer says of a value it copied as text (`PRINTED_TOLERANCE`); a value not so marked keeps the wide margin
PRINTED_NOTE = (" `printed`: true when that number is printed as text on the picture, not judged from the line's "
                "height.")
if always_on():           # read ONCE, at import, as every tool schema is (`ALWAYS_ENV=off`: yesterday's bytes)
    FIELD["properties"]["values"]["items"]["properties"]["printed"] = {"type": "boolean"}
    FIELD["description"] += PRINTED_NOTE


def ask_note(picture: Any) -> str:
    """`ASK_NOTE` on a picture turn while the switch is on, else ''."""
    return ASK_NOTE if picture and on() else ""


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                              # noqa: BLE001
        return True


# ---------------------------------------------------------------------------------------------- what the picture says
_SUFFIX = {"k": 1e3, "m": 1e6, "b": 1e9, "t": 1e12}
_PRINTED = re.compile(r"^\s*([+\-−]?)\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?\s*([kmbt]?)\s*%?\s*$", re.I)


def printed_number(text: Any) -> Optional[Dict[str, float]]:
    """A number as a chart prints it (``0.5287``, ``1,204.5``, ``41.3M``, ``-2.4%``): ``{"value", "unit"}`` where
    ``unit`` is what one step of its last printed digit is worth. None for anything else."""
    if isinstance(text, bool) or not isinstance(text, (str, int, float)):
        return None
    m = _PRINTED.match(str(text))
    if not m:
        return None
    scale = _SUFFIX.get(m.group(4).lower(), 1.0)
    decimals = len(m.group(3) or "")
    value = float(m.group(2).replace(",", "") + ("." + m.group(3) if m.group(3) else "")) * scale
    return {"value": -value if m.group(1) in ("-", "−") else value, "unit": scale * 10 ** -decimals}


def _ticker(text: Any) -> str:
    """A printed ticker as compared: upper case, an exchange prefix and a class dot or dash left out."""
    t = str(text or "").strip().upper().split(":")[-1]
    return re.sub(r"[^A-Z0-9]", "", t)


def reads_of(answer: Any, outputs: Sequence[Mapping[str, Any]]) -> Optional[Dict[str, Any]]:
    """The answer's ``picture_reads``, held to what can be compared: ``{symbol, last_close, bars, markers: {key:
    count}, values: {key: {value, unit}}}``. An output is named by its key or its label and must be one the program
    declares; anything else, and anything malformed, is left out. None when nothing is left."""
    try:
        raw = answer.get(KEY) if isinstance(answer, Mapping) else None
        if not isinstance(raw, Mapping):
            return None
        by_name: Dict[str, str] = {}
        for o in outputs or []:
            if isinstance(o, Mapping) and isinstance(o.get("key"), str):
                by_name[o["key"].lower()] = o["key"]
                if isinstance(o.get("label"), str) and o["label"].strip():
                    by_name.setdefault(o["label"].strip().lower(), o["key"])
        out: Dict[str, Any] = {"symbol": _ticker(raw.get("symbol")), "markers": {}, "values": {}}
        close, bars = raw.get("last_close"), raw.get("bars")
        out["last_close"] = (float(close) if isinstance(close, (int, float)) and not isinstance(close, bool)
                             and math.isfinite(close) and close > 0 else None)
        out["bars"] = int(bars) if isinstance(bars, int) and not isinstance(bars, bool) and bars >= MIN_BARS else None
        for row in raw.get("markers") or []:
            key = by_name.get(str(row.get("output") or "").strip().lower()) if isinstance(row, Mapping) else None
            n = row.get("count") if isinstance(row, Mapping) else None
            if key and isinstance(n, int) and not isinstance(n, bool) and 0 <= n <= MAX_COUNT:
                out["markers"][key] = n
        for row in raw.get("values") or []:
            key = by_name.get(str(row.get("output") or "").strip().lower()) if isinstance(row, Mapping) else None
            number = printed_number(row.get("value")) if isinstance(row, Mapping) else None
            if number and row.get("printed") is True:
                number["printed"] = True       # copied as text: held to its last digit (`value_differs`)
            if key and number:
                out["values"][key] = number
        return out if out["markers"] or out["values"] else None
    except Exception:                              # noqa: BLE001
        return None


def merged(later: Any, earlier: Any) -> Any:
    """Two answers' reads of ONE picture as one: each part the later answer says, and every part it left out from the
    earlier one (a part given as null is left out). The later alone when there is no earlier, and the other way round."""
    if not isinstance(later, Mapping):
        return dict(earlier) if isinstance(earlier, Mapping) else earlier
    if not isinstance(earlier, Mapping):
        return later
    return {**earlier, **{k: v for k, v in later.items() if v is not None}}


def carried(answer: Any, earlier: Any) -> Any:
    """What a repaired answer says of the picture, put on it: its own reads, and each part it left out from the turn's
    first answer. The picture did not change between the two. Returns the reads the answer now carries.

    (2026-12-22, rig picture-P015) the field was taken WHOLE from a repaired answer that gave it: one came back without
    `bars`, and with no candle count no marker count is compared and nothing is said. A part is the picture's, whichever
    answer read it (`merged`)."""
    try:
        if isinstance(answer, dict):
            now = merged(answer.get(KEY), earlier)
            if isinstance(now, Mapping):
                answer[KEY] = now
                return now
    except Exception:                              # noqa: BLE001
        pass
    return earlier


# --------------------------------------------------------------------------------------------------- the same chart
def same_bar(reads: Mapping[str, Any], sym: Any, closes: Sequence[Any]) -> Optional[int]:
    """How many bars back from the chart's newest bar the picture's newest bar is (0: the newest), or None when the
    picture is not provably of this chart: its ticker is the chart's, and its newest close is the close of exactly
    one of the chart's `NEWEST_BARS` newest bars (the nearest, within `CLOSE_TOLERANCE`)."""
    try:
        close = reads.get("last_close")
        if not reads.get("symbol") or reads["symbol"] != _ticker(sym) or not close:
            return None
        tail = list(closes)[-NEWEST_BARS:]
        hits = [len(tail) - 1 - i for i, c in enumerate(tail)
                if isinstance(c, (int, float)) and not isinstance(c, bool) and abs(c - close) <= CLOSE_TOLERANCE * close]
        return hits[0] if len(hits) == 1 else None
    except Exception:                              # noqa: BLE001
        return None


def _at_most(k: int, mean: float) -> float:
    """P(X <= k) for a Poisson count of mean ``mean``."""
    if mean <= 0:
        return 1.0
    term = total = math.exp(-mean)
    for i in range(1, k + 1):
        term *= mean / i
        total += term
    return min(1.0, total)


def count_differs(picture: int, fewest: int, most: int) -> Optional[str]:
    """``"more"`` when the build marks more than the picture shows, ``"fewer"`` when fewer, None when the two agree
    within what a count can say. ``fewest`` / ``most``: the build's count over the stretch read a quarter shorter / a
    quarter longer. The picture's count has to be a rare draw (`RARE`) from the build's nearer count."""
    if picture < fewest and _at_most(picture, float(fewest)) < RARE:
        return "more"
    if picture > most and 1.0 - _at_most(picture - 1, max(float(most), 0.5)) < RARE:
        return "fewer"
    return None


def value_differs(printed: Mapping[str, Any], built: float) -> bool:
    """Is the build's value further from the printed number than the print can tell: one step of its last digit (half a
    step either way, for its rounding), and `VALUE_TOLERANCE` of the number, or `PRINTED_TOLERANCE` of it when the
    writer said the number is printed as text (`ALWAYS_ENV` on)."""
    share = PRINTED_TOLERANCE if printed.get("printed") is True and always_on() else VALUE_TOLERANCE
    return abs(built - printed["value"]) > printed["unit"] + share * abs(printed["value"])


def differences(answer: Any, outputs: Sequence[Mapping[str, Any]], verdict: Any, chart: Any,
                closes: Optional[Sequence[Any]] = None) -> List[Dict[str, Any]]:
    """Where the build's run differs from what the picture prints: ``[{kind: "count" | "value", key, label, picture,
    build, ...}]``. [] when nothing was read, the run did not happen, the picture is not provably of this chart, or
    the two agree. ``closes``: the chart's closes, oldest first (read from the store when not given). Never raises."""
    try:
        if not on() or verdict is None or not getattr(verdict, "ran", False):
            return []
        reads = reads_of(answer, outputs)
        if not reads:
            return []
        from api.services import door_self_verify as dsv
        where = dsv.chart_of(chart)
        if where is None:
            return []
        if closes is None:
            closes = [r.get("c") for r in dsv.read_bars(*where)]
        back = same_bar(reads, where[0], closes)
        if back is None:
            return []
        record = (getattr(verdict, "record", None) or {}).get("outputs") or {}
        facts = getattr(verdict, "facts", None) or {}
        out: List[Dict[str, Any]] = []
        n = reads.get("bars")
        for key, shown in reads["markers"].items():
            row = record.get(key) or {}
            recent, fired = row.get("recent"), row.get("fired")
            if not n or not isinstance(recent, list) or not isinstance(fired, int):
                continue
            short, long_ = int(n * (1 - BARS_SLACK)), int(math.ceil(n * (1 + BARS_SLACK)))
            if len(recent) < fired and recent and max(recent) < back + long_:
                continue                               # more fires than the run kept the places of: not counted here
            fewest = sum(1 for b in recent if back <= b < back + short)
            most = sum(1 for b in recent if back <= b < back + long_)
            way = count_differs(shown, fewest, most)
            if way:
                out.append({"kind": "count", "key": key, "label": row.get("label") or key, "picture": shown,
                            "build": fewest if way == "more" else most, "way": way, "bars": n, "sym": where[0]})
        if back == 0 and reads["values"]:
            labels = {key: (record.get(key) or {}).get("label") or key for key in reads["values"]}
            newest = {str(r.get("label")): r for r in facts.get("last_values") or [] if isinstance(r, Mapping)}
            for key, printed in reads["values"].items():
                row = newest.get(str(labels[key]))
                if not row or row.get("on") or not isinstance(row.get("value"), (int, float)):
                    continue                           # no value on the newest bar: nothing to hold the print against
                if value_differs(printed, float(row["value"])):
                    out.append({"kind": "value", "key": key, "label": labels[key], "picture": printed["value"],
                                "build": float(row["value"]), "sym": where[0]})
        return out
    except Exception:                              # noqa: BLE001 -- a check never breaks a turn
        return []


def _n(v: float) -> str:
    return f"{v:,.4f}".rstrip("0").rstrip(".") if abs(v) < 1000 else f"{v:,.0f}"


def _times(n: int) -> str:
    return "once" if n == 1 else f"{n} times"


def findings(diffs: Sequence[Mapping[str, Any]]) -> List[Any]:
    """`door_self_verify.Finding`s (code ``picture-differs``) for the turn's one self-check repair: each difference,
    and (``detail``) that the ASSUMED numbers are what to change. [] for none. Never raises."""
    try:
        from api.services.door_self_verify import Finding
        out: List[Any] = []
        for d in diffs:
            if d["kind"] == "count":
                said = (f"`{d['label']}` marks {_times(d['build'])} on the stretch of {d['sym']} bars the member's "
                        f"picture shows, where the picture shows it {_times(d['picture'])}")
            else:
                said = (f"`{d['label']}` reads {_n(d['build'])} on the newest {d['sym']} bar, where the member's "
                        f"picture prints {_n(d['picture'])} for it on that same bar")
            detail = ("" if out else "The picture is of this same chart, so the build can match it: a number or a "
                      "choice this script ASSUMED (a multiple, a length, a benchmark, a scale) is not the picture's. "
                      "Change the assumed one so the run comes out as the picture shows, keep everything read from "
                      "the picture, and say in `reply` what was assumed. If nothing assumed can explain it, keep the "
                      "build and say plainly in `reply` how it differs from the picture.")
            out.append(Finding("picture-differs", str(d["key"]), said, detail=detail))
        return out
    except Exception:                              # noqa: BLE001
        return []


def disclosure(diffs: Sequence[Mapping[str, Any]]) -> str:
    """The member's sentence for a build that ships still differing from their picture ('' for none)."""
    try:
        said: List[str] = []
        for d in diffs[:2]:
            if d["kind"] == "count":
                said.append(f"`{d['label']}` marks {_times(d['build'])} on the bars your picture shows, where your "
                            f"picture shows it {_times(d['picture'])}")
            else:
                said.append(f"`{d['label']}` reads {_n(d['build'])} on the newest bar, where your picture prints "
                            f"{_n(d['picture'])}")
        if not said:
            return ""
        return ("Against your picture: " + "; ".join(said) + ". A number I assumed is not the picture's, so tell me "
                "the picture's own settings and I will match it.")
    except Exception:                              # noqa: BLE001
        return ""
