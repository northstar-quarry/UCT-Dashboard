# -*- coding: utf-8 -*-
"""⭐⭐ (2026-12-22, rig drive P6034p and the FV2 measurement: 16 of 33 failing picture builds had an ASSUMED number the
picture fixes, and a repair that changed that one number fixed the compared item 5 times in 5) A PICTURE BUILD'S
ASSUMED NUMBER IS FITTED TO WHAT THE PICTURE SHOWS, WITH NO MODEL CALL.

`door_picture_facts.differences` says where the build's run differs from the member's picture (a line's printed value,
a marker's count, how far its lines reach). Until now the only answer was the turn's one repair call, which did not
fit in a long turn, and the writer had been told that a number the picture does not print is the usual default. Here
the door itself re-runs the build over a short ladder of values of the settings the differing part is computed from:

  * ONLY a number setting the member did not type, and only one `door_picture_facts.settings_read_by` says the
    differing output is computed from (a span: the length the lines are as long as). Never a setting the member
    typed, never on a turn without a picture, never on a build that declares reads of other series.
  * The ladder (`candidates`): for a whole-number setting the common lengths (`INT_LADDER`) and the default times
    `INT_TIMES`; for a fraction the default times `FLOAT_TIMES` and `FLOAT_ROUND`; each held to the setting's own
    min, max and step. One setting at a time; with exactly two settings feeding the parts, one more pass on the other
    holding the first at its best. At most `MAX_RUNS` runs and `MAX_S` seconds, on bars read once.
  * The score (`score`): each compared item's miss, normalised: a value by its tolerance (`picture_reads`' own: the
    print's last digit and its share), a count or a box count by the picture's count, a span 0 or 1. Values first
    (a printed number outranks a count), then the rest.
  * ACCEPTED only when the best values bring every compared item inside its tolerance, or lower the score with no
    item made worse; are the ONLY best (a tie between different values fits nothing); and differ from the default.
    The default is then rewritten in the source (that one literal), the rewritten program is run to prove it reads
    the new default and gives the same score, and the door's own check runs again on it (`fitted`): it is kept only
    when its differences are fewer and no new one or new finding appears. One sentence tells the member, from facts.

What is left goes on to the repair and the reply's sentence as before; the repair note names the fitted setting so the
writer keeps it (`with_note`). Route tags: ``picture_fit`` (a fit kept), ``picture_fit_none`` (tried, nothing kept).
Kill switch: ``DOOR_PICTURE_FIT=off`` (nothing is run, nothing is said). ⛔ NEVER RAISES.
"""
from __future__ import annotations

import math
import os
import re
import time
from types import SimpleNamespace
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple

from api.services import door_picture_facts as dpf
from api.services import picture_reads as pr

ENV = "DOOR_PICTURE_FIT"
#: the most runs and seconds the whole fit may take (the proving run of the rewritten program included)
MAX_RUNS, MAX_S = 40, 4.0
#: seconds of the turn kept for shipping (the reply's own call) after the fit; the fit is not started with less
SHIP_RESERVE_S = 10.0
#: the fewest seconds worth starting a fit with
MIN_S = 1.0
#: the most settings tried, and the runs kept back for the second pass when there are exactly two
MAX_SETTINGS, SECOND_PASS_RUNS = 3, 6
#: the lengths a whole-number setting is tried at, and the multiples of its default
INT_LADDER = (5, 8, 9, 10, 12, 13, 14, 20, 21, 26, 30, 34, 50, 55, 89, 100, 150, 200)
INT_TIMES = (0.5, 0.75, 1.5, 2)
#: the multiples of a fraction's default, and the round values it is tried at (a positive default only)
FLOAT_TIMES = (0.5, 0.67, 0.8, 1.25, 1.5, 2)
FLOAT_ROUND = (1, 1.5, 2, 2.5, 3)
#: the kinds of difference a fit is tried for
FIT_KINDS = ("value", "count", "span")
_EPS = 1e-9

_now: Callable[[], float] = time.perf_counter


def on() -> bool:
    """Is the fit on: its own switch (on unless off / 0 / false / no) and `door_picture_facts`'?"""
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no") and dpf.on()
    except Exception:                              # noqa: BLE001
        return False


# --------------------------------------------------------------------------------------------------- the candidates
def _num(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def whole(spec: Mapping[str, Any], default: str) -> bool:
    """Is this setting a whole number: declared ``int``, or of no type (or ``number``) with a whole default."""
    kind = spec.get("type") if isinstance(spec, Mapping) else None
    if kind == "int":
        return True
    return kind in (None, "number") and re.fullmatch(r"-?\d+", str(default)) is not None


def candidates(spec: Mapping[str, Any], default: str) -> List[float]:
    """The values a setting is tried at, nearest its default first (by ratio), each inside its declared min / max and
    on its step, never the default itself, never 0, never across 0. [] for a default of 0 (a blank the member fills)."""
    try:
        d = float(default)
    except (TypeError, ValueError):
        return []
    if not math.isfinite(d) or d == 0:
        return []
    spec = spec if isinstance(spec, Mapping) else {}
    lo = spec.get("min") if _num(spec.get("min")) else None
    hi = spec.get("max") if _num(spec.get("max")) else None
    step = spec.get("step") if _num(spec.get("step")) and spec.get("step") > 0 else None
    is_int = whole(spec, default)
    if is_int:
        raw = [float(v) for v in INT_LADDER] + [d * k for k in INT_TIMES]
        if d < 0:
            raw = [-v for v in INT_LADDER] + [d * k for k in INT_TIMES]
    else:
        raw = [d * k for k in FLOAT_TIMES] + ([float(v) for v in FLOAT_ROUND] if d > 0 else [])
    out: List[float] = []
    for v in raw:
        if step:
            base = lo if lo is not None else 0.0
            v = base + round((v - base) / step) * step
        v = float(round(v)) if is_int else float(f"{v:.4g}")
        if lo is not None and v < lo or hi is not None and v > hi:
            continue
        if v == 0 or (v > 0) != (d > 0) or abs(v - d) <= _EPS * max(1.0, abs(d)):
            continue
        if not any(abs(v - w) <= _EPS * max(1.0, abs(w)) for w in out):
            out.append(v)
    return sorted(out, key=lambda v: (abs(math.log(abs(v) / abs(d))), v))


def literal(value: float, is_int: bool) -> str:
    """How a value is written as a default: a whole number bare, a fraction with at most 6 significant digits."""
    if is_int:
        return str(int(round(value)))
    text = f"{value:.6g}"
    return text if "e" not in text else repr(float(value))


def _typed(words: str, default: str) -> bool:
    """Did the member type this number (as written, or a whole default without its ``.0``)?"""
    forms = {str(default)}
    try:
        if float(default).is_integer():
            forms.add(str(int(float(default))))
    except (TypeError, ValueError):
        pass
    return any(re.search(rf"(?<![\w.]){re.escape(f)}(?![\w.]*\d)", words) for f in forms)


# ------------------------------------------------------------------------------------------------------- the score
def items(answer: Any, source: str, outputs: Sequence[Mapping[str, Any]], run: Any, sym: str,
          closes: Sequence[Any], span: Optional[Mapping[str, Any]] = None) -> Dict[Tuple[str, str], Dict[str, Any]]:
    """Every item the picture's read can be held against on this run, ``{(kind, key): {kind, key, label, picture,
    build, miss, inside}}``: the values `picture_reads` compares (not one carried from the run's start), the marker
    counts, the box count (`door_picture_facts`' own stretch and rules) and, given the span difference, how far the
    lines reach. ``miss`` is normalised (1.0 = at the edge of the tolerance for a value); ``inside``: the door's own
    compare would not call it a difference."""
    out: Dict[Tuple[str, str], Dict[str, Any]] = {}
    record = getattr(run, "record", None) or {}
    rows = record.get("outputs") or {}
    reads = pr.reads_of(answer, outputs)
    back = pr.same_bar(reads, sym, closes) if reads else None
    if reads and back is not None:
        n = reads.get("bars")
        newest = {str(r.get("label")): r for r in (getattr(run, "facts", None) or {}).get("last_values") or []
                  if isinstance(r, Mapping)}
        for key, printed in (reads["values"].items() if back == 0 else ()):
            if dpf.carried_from_start(source, key):
                continue
            label = (rows.get(key) or {}).get("label") or key
            row = newest.get(str(label))
            if not row or row.get("on") or not _num(row.get("value")):
                continue
            share = pr.PRINTED_TOLERANCE if printed.get("printed") is True and pr.always_on() else pr.VALUE_TOLERANCE
            tol = printed["unit"] + share * abs(printed["value"])
            built = float(row["value"])
            out[("value", key)] = {"kind": "value", "key": key, "label": label, "picture": printed["value"],
                                   "build": built, "miss": abs(built - printed["value"]) / max(tol, _EPS),
                                   "inside": not pr.value_differs(printed, built)}
        for key, shown in (reads["markers"].items() if n else ()):
            row = rows.get(key) or {}
            recent, fired = row.get("recent"), row.get("fired")
            short, long_ = int(n * (1 - pr.BARS_SLACK)), int(math.ceil(n * (1 + pr.BARS_SLACK)))
            if (not isinstance(recent, list) or not isinstance(fired, int)
                    or (len(recent) < fired and recent and max(recent) < back + long_)):
                continue
            fewest = sum(1 for b in recent if back <= b < back + short)
            most = sum(1 for b in recent if back <= b < back + long_)
            exact = sum(1 for b in recent if back <= b < back + n)
            # (2026-12-26, rig P6469p picture-P015) "inside" is what the check calls a difference, `read_gap` included:
            # with the older rule alone the fit read the check's own count finding as "agrees here" and never ran
            seen = sum(1 for b in recent if back <= b < back + dpf.read_stretch(n))
            out[("count", key)] = {"kind": "count", "key": key, "label": row.get("label") or key, "picture": shown,
                                   "build": exact, "miss": abs(exact - shown) / max(1, shown),
                                   "inside": (dpf.count_differs(shown, fewest, most) is None
                                              and dpf.read_gap(shown, fewest, seen, most) is None)}
    facts = dpf.facts_of(answer)
    drawn = record.get("drawings") if isinstance(record.get("drawings"), Mapping) else {}
    spots = drawn.get("placed") if isinstance(drawn.get("placed"), Mapping) else None
    if facts and facts.get("bars") and spots is not None:
        n = facts["bars"]
        short, long_ = int(n * (1 - pr.BARS_SLACK)), int(math.ceil(n * (1 + pr.BARS_SLACK)))
        starts = spots.get("box")
        fback = pr.same_bar(facts, sym, closes) if facts.get("boxes") is not None else None
        if fback is not None and isinstance(starts, list):
            cut = "box" in (spots.get("cut") or []) and (not starts or max(starts) < fback + long_)
            if not cut and int(spots.get("strips") or 0) <= len(starts):
                fewest = sum(1 for b in starts if fback <= b < fback + short)
                most = sum(1 for b in starts if fback <= b < fback + long_)
                exact = sum(1 for b in starts if fback <= b < fback + n)
                out[("boxes", "boxes")] = {"kind": "boxes", "key": "boxes", "label": "boxes",
                                           "picture": facts["boxes"], "build": exact,
                                           "miss": abs(exact - facts["boxes"]) / max(1, facts["boxes"]),
                                           "inside": dpf.count_differs(facts["boxes"], fewest, most) is None}
        if span is not None:
            reach = spots.get("reach")
            reach = int(reach) if _num(reach) else 0
            out[("span", str(span["key"]))] = {"kind": "span", "key": str(span["key"]), "label": span.get("label"),
                                               "picture": n, "build": reach, "miss": 0.0 if reach >= n else 1.0,
                                               "inside": reach >= short}
    elif span is not None:
        out[("span", str(span["key"]))] = {"kind": "span", "key": str(span["key"]), "label": span.get("label"),
                                           "picture": span.get("bars"), "build": 0, "miss": 1.0, "inside": False}
    return out


def score(found: Mapping[Tuple[str, str], Mapping[str, Any]]) -> Tuple[float, float]:
    """(the values' misses, every other item's): compared values first, a printed number outranking a count."""
    return (sum(i["miss"] for i in found.values() if i["kind"] == "value"),
            sum(i["miss"] for i in found.values() if i["kind"] != "value"))


def _lower(a: Tuple[float, float], b: Tuple[float, float]) -> bool:
    """Is score ``a`` strictly lower than ``b`` (values first)?"""
    if a[0] < b[0] - _EPS:
        return True
    return abs(a[0] - b[0]) <= _EPS and a[1] < b[1] - _EPS


def _same(a: Tuple[float, float], b: Tuple[float, float]) -> bool:
    return abs(a[0] - b[0]) <= _EPS and abs(a[1] - b[1]) <= _EPS


def accepted(base: Mapping[Tuple[str, str], Mapping[str, Any]], best: Mapping[Tuple[str, str], Mapping[str, Any]]) -> bool:
    """The accept rule: a lower score than the default's, and either every item inside its tolerance or no item made
    worse (an item the default had and the candidate lost is worse)."""
    if not _lower(score(best), score(base)):
        return False
    if set(base) - set(best):
        return False
    if all(i["inside"] for i in best.values()):
        return True
    return all(best[k]["miss"] <= base[k]["miss"] + _EPS for k in base)


# ------------------------------------------------------------------------------------------------------- the search
class _Stop(Exception):
    """The fit's runs or seconds are spent."""


def search(evaluate: Callable[[Dict[str, float]], Optional[Dict[Tuple[str, str], Dict[str, Any]]]],
           ladders: Mapping[str, List[float]], started: float, budget_s: float, runs: Optional[List[int]] = None,
           max_runs: int = MAX_RUNS, base: Any = None) -> Dict[str, Any]:
    """The coordinate search over ``ladders`` ({setting: values}), each run ``evaluate(inputs)`` (None: it did not
    run). ``{"base", "best", "inputs", "tie", "runs", "stopped"}``; ``best``/``inputs`` the lowest-scoring values
    tried (None when none ran); ``tie`` when other values scored the same as the best. ``base``: the default's items,
    when already run (``runs`` then counts that run). One run is kept back for the proof."""
    seen: List[Tuple[Dict[str, float], Dict[Tuple[str, str], Dict[str, Any]]]] = []
    count = runs if runs is not None else [0]
    slowest = [0.0]

    def ev(inputs: Dict[str, float]) -> Optional[Dict[Tuple[str, str], Dict[str, Any]]]:
        if count[0] >= max_runs - 1 or _now() - started + slowest[0] > budget_s:
            raise _Stop()
        t0 = _now()
        count[0] += 1
        got = evaluate(inputs)
        slowest[0] = max(slowest[0], _now() - t0)
        if got is not None and inputs:
            seen.append((dict(inputs), got))
        return got

    out: Dict[str, Any] = {"base": None, "best": None, "inputs": None, "tie": False, "stopped": False}
    try:
        out["base"] = base if base is not None else ev({})
        if out["base"] is None:
            return {**out, "runs": count[0]}
        keys = list(ladders)
        room = max_runs - 2 - (SECOND_PASS_RUNS if len(keys) == 2 else 0)
        per = max(1, room // max(1, len(keys)))
        for key in keys:
            for v in ladders[key][:per]:
                ev({key: v})
        if len(keys) == 2 and seen:
            first = min(seen, key=lambda s: score(s[1]))
            (k1, v1), = first[0].items()
            other = keys[1] if k1 == keys[0] else keys[0]
            mine = {s[0][other]: score(s[1]) for s in seen if list(s[0]) == [other]}
            for v in sorted(ladders[other], key=lambda x: mine.get(x, (math.inf, math.inf))):
                ev({k1: v1, other: v})
    except _Stop:
        out["stopped"] = True
    out["runs"] = count[0]
    if not seen or out["base"] is None:
        return out
    best = min(seen, key=lambda s: score(s[1]))
    ties = [s for s in seen if _same(score(s[1]), score(best[1])) and s[0] != best[0]]
    out["best"], out["inputs"], out["tie"] = best[1], best[0], bool(ties)
    return out


# --------------------------------------------------------------------------------------------- the source rewritten
def rewrite(source: str, key: str, text: str) -> Optional[str]:
    """``source`` with the ``default`` of the setting ``key`` (in its ``inputs``, as `door_picture_facts.numeric_settings`
    reads it) written as ``text``: that one literal, nothing else. None when the setting is not found exactly once."""
    try:
        m = re.search(r"\binputs\s*:\s*\{", source)
        if not m:
            return None
        hits = []
        for e in dpf._INT_INPUT.finditer(source, m.end()):
            if re.search(r"\b(?:compute|outputs)\b", source[m.end():e.start()]):
                break
            if e.group(1) == key:
                hits.append(e)
        if len(hits) != 1:
            return None
        d = dpf._NUMBER_DEFAULT.search(hits[0].group(2))
        if not d:
            return None
        at = hits[0].start(2) + d.start(1)
        return source[:at] + text + source[at + len(d.group(1)):]
    except Exception:                              # noqa: BLE001
        return None


# --------------------------------------------------------------------------------------------------- what is said
def _part(i: Mapping[str, Any]) -> str:
    if i["kind"] == "value":
        return f"is what makes the `{i['label']}` read {pr._n(i['picture'])}"
    if i["kind"] == "count":
        return f"marks `{i['label']}` {pr._times(int(i['picture']))} on these bars"
    if i["kind"] == "boxes":
        n = int(i["picture"])
        return f"starts {'1 box' if n == 1 else f'{n} boxes'} on these bars"
    return "makes the lines run on past the left edge"


def sentence(changed: Sequence[Mapping[str, Any]], resolved: Sequence[Mapping[str, Any]]) -> str:
    """The member's one sentence: ``I set `Length` to 34 instead of the usual 20 because that is what makes the
    `Upper band` read 352.1 like your picture.`` '' when nothing was changed or resolved."""
    if not changed or not resolved:
        return ""
    names = " and ".join(f"`{c['label']}` to {c['now']}" for c in changed)
    was = " and ".join(str(c["was"]) for c in changed)
    ordered = sorted(resolved, key=lambda i: (i["kind"] != "value", str(i["key"])))[:2]
    return f"I set {names} instead of the usual {was} because that {' and '.join(_part(i) for i in ordered)} like your picture."


def said_line(fit: Any, source: Any) -> str:
    """The fit's sentence while the shipped ``source`` still holds every fitted default; '' otherwise."""
    try:
        if not isinstance(fit, Mapping) or not fit.get("said") or not isinstance(source, str):
            return ""
        now = {s["key"]: s["default"] for s in dpf.numeric_settings(source)}
        for c in fit.get("changed") or []:
            if c["key"] not in now or abs(float(now[c["key"]]) - float(c["now"])) > _EPS * max(1.0, abs(float(c["now"]))):
                return ""
        return str(fit["said"])
    except Exception:                              # noqa: BLE001
        return ""


def with_note(note: Any, fit: Any) -> Any:
    """The repair call's ``note`` with what the door already fitted, so the writer keeps it."""
    try:
        if not isinstance(fit, Mapping) or not fit.get("changed") or not isinstance(note, str):
            return note
        said = ", ".join(f"`{c['key']}` to {c['now']} (it was {c['was']})" for c in fit["changed"])
        return (f"{note}\n[js:picture-fit] UCT already set {said} so the run matches the member's picture there: keep "
                "that default and change only what still differs.")
    except Exception:                              # noqa: BLE001
        return note


# ------------------------------------------------------------------------------------------------------- the step
def _budget() -> float:
    """The seconds the fit may take now: `MAX_S`, less when the turn has little left (`SHIP_RESERVE_S` is kept)."""
    try:
        from api.services import definition_conversation as dconv
        left = dconv.turn_seconds_left()
        if left is None:
            return MAX_S
        return min(MAX_S, left - max(dconv.TURN_MARGIN_S, dconv.STREAM_RESERVE_S) - SHIP_RESERVE_S)
    except Exception:                              # noqa: BLE001
        return 0.0


def fit(answer: Any, source: str, outputs: Sequence[Mapping[str, Any]], chart: Any, message: Any,
        before: Sequence[Mapping[str, Any]], earlier: Sequence[Any] = (), trace: Optional[Dict[str, Any]] = None
        ) -> Optional[Dict[str, Any]]:
    """The fit for the differences ``before`` (`door_picture_facts.differences` of this build): ``{"source", "changed":
    [{key, label, was, now}], "base", "best"}`` (the rewritten program, proved to read its new default) or None, with
    why in ``trace["picture_fit_why"]``."""
    trace = trace if isinstance(trace, dict) else {}
    started = _now()
    from api.services import door_self_verify as dsv
    from api.services import script_server_lane as ssl
    from api.services import script_js_conversation as sjs   # noqa: PLC0415 -- the lane that imports this module

    def why(text: str) -> None:
        trace["picture_fit_why"] = text

    budget = _budget()
    if budget < MIN_S:
        return why("no-time")
    where = dsv.chart_of(chart)
    if where is None or not ssl.available():
        return why("no-run")
    if sjs.declared_data(source) or sjs.declared_symbols(source) or sjs.declared_timeframes(source):
        return why("reads")
    words = " ".join(str(w) for w in [message, *(earlier or ())] if isinstance(w, str))
    numbers = {s["key"]: s for s in dpf.numeric_settings(source)}
    feed: List[str] = []
    span = None
    for d in before:
        if d.get("kind") == "span":
            keys, span = [str(d.get("key"))], d
        else:
            keys = dpf.settings_read_by(source, d.get("key")) or []
        feed += [k for k in keys if k in numbers and k not in feed and not _typed(words, numbers[k]["default"])]
    feed = feed[:MAX_SETTINGS]
    if not feed:
        return why("no-setting")
    rows = dsv.read_bars(*where)
    if len(rows) < 30:
        return why("few-bars")
    closes = [r.get("c") for r in rows]
    sym = where[0]
    runs = [0]
    meta_held: Dict[str, Any] = {}

    def run(src: str, inputs: Mapping[str, float]) -> Optional[Any]:
        try:
            full = ssl.run(src, rows, inputs=dict(inputs) or None, ticker=sym)
        except ssl.ScriptRefused:
            return None
        meta, cols = full.get("meta") or {}, full.get("columns") or {}
        meta_held.setdefault(src, meta)
        return SimpleNamespace(ran=True, record=dsv.run_record(meta, cols, full.get("drawings")),
                               facts=dsv.last_values(meta, cols, rows), meta=meta)

    def evaluate(inputs: Dict[str, float]) -> Optional[Dict[Tuple[str, str], Dict[str, Any]]]:
        got = run(source, inputs)
        return None if got is None else items(answer, source, outputs, got, sym, closes, span)

    # the ladders need the declared min / max / step: the base run's own reading of `inputs`
    probe = run(source, {})
    runs[0] += 1
    if probe is None:
        return why("no-run")
    specs = (probe.meta.get("inputs") or {}) if isinstance(probe.meta, Mapping) else {}
    ladders = {k: candidates(specs.get(k) or {}, numbers[k]["default"]) for k in feed}
    ladders = {k: v for k, v in ladders.items() if v}
    if not ladders:
        return why("no-ladder")
    base = items(answer, source, outputs, probe, sym, closes, span)
    targets = {(d.get("kind"), str(d.get("key"))) for d in before if d.get("kind") in FIT_KINDS}
    if not any(k in base and not base[k]["inside"] for k in targets):
        return why("agrees-here")               # this run does not show the check's difference: nothing to fit
    found = search(evaluate, ladders, started, budget, runs, base=base)
    trace["picture_fit_runs"] = runs[0]
    if found["stopped"]:
        trace["picture_fit_capped"] = True
    best, inputs = found["best"], found["inputs"]
    if best is None:
        return why("nothing-ran")
    if found["tie"]:
        return why("tie")
    if not accepted(base, best):
        return why("no-better")
    changed: List[Dict[str, Any]] = []
    new = source
    for key, value in inputs.items():
        is_int = whole(specs.get(key) or {}, numbers[key]["default"])
        text = literal(value, is_int)
        if text == numbers[key]["default"]:
            return why("same-default")
        new = rewrite(new, key, text) if new else None
        changed.append({"key": key, "label": numbers[key]["label"], "was": numbers[key]["default"], "now": text})
    if not new:
        return why("rewrite")
    # the proof: the rewritten program reads its new default and scores as the candidate did
    proof = run(new, {})
    runs[0] += 1
    trace["picture_fit_runs"] = runs[0]
    held = (proof.meta.get("inputs") or {}) if proof is not None and isinstance(proof.meta, Mapping) else {}
    if proof is None or any(not _num((held.get(c["key"]) or {}).get("default"))
                            or abs(float(held[c["key"]]["default"]) - float(c["now"])) > _EPS for c in changed):
        return why("rewrite-not-read")
    again = items(answer, new, outputs, proof, sym, closes, span)
    if set(again) != set(best) or not _same(score(again), score(best)):
        return why("rewrite-differs")
    return {"source": new, "changed": changed, "base": base, "best": best}


def fitted(answer: Any, source: Any, verdict: Any, chart: Any, message: Any, verified: Callable[[str], Any],
           trace: Optional[Dict[str, Any]], outputs: Sequence[Mapping[str, Any]], earlier: Sequence[Any] = ()
           ) -> Optional[Dict[str, Any]]:
    """⭐⭐ The JavaScript lane's step, on a picture turn whose build ran: the fit (`fit`) for the build's picture
    differences of a fitted kind, kept only when the door's own check of the rewritten program (``verified``) finds
    fewer differences, no new one and no new finding. ``{"source", "verdict", "changed", "said"}`` or None (the build
    as it was). Sets ``trace["picture_fit"]`` / ``trace["picture_fit_none"]`` when it ran. With the switch off, None
    and nothing traced. Never raises."""
    if not on():
        return None
    trace = trace if isinstance(trace, dict) else {}
    started = _now()
    try:
        if not isinstance(source, str) or verdict is None or not getattr(verdict, "ran", False):
            return None
        before = dpf.differences(answer, source, outputs, verdict, chart, message=message)
        if not any(d.get("kind") in FIT_KINDS for d in before):
            return None
        got = fit(answer, source, outputs, chart, message, before, earlier, trace)
        kept = _kept(got, answer, source, verdict, chart, message, verified, outputs, before, trace) if got else None
        trace["picture_fit_ms"] = int((_now() - started) * 1000)
        if kept is None:
            trace["picture_fit_none"] = True
            return None
        trace["picture_fit"] = [f"{c['key']}:{c['was']}->{c['now']}" for c in kept["changed"]]
        return kept
    except Exception:                              # noqa: BLE001 -- a fit never breaks a turn
        trace["picture_fit_none"] = True
        trace["picture_fit_why"] = "error"
        return None


def _kept(got: Mapping[str, Any], answer: Any, source: str, verdict: Any, chart: Any, message: Any,
          verified: Callable[[str], Any], outputs: Sequence[Mapping[str, Any]], before: Sequence[Mapping[str, Any]],
          trace: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """The fit, held to the door's own check of the program that would ship."""
    new = got["source"]
    v2 = verified(new)
    if v2 is None or not getattr(v2, "ran", False):
        trace["picture_fit_why"] = "check-did-not-run"
        return None
    after = dpf.differences(answer, new, outputs, v2, chart, message=message)
    was = {(d.get("kind"), str(d.get("key"))) for d in before}
    now = {(d.get("kind"), str(d.get("key"))) for d in after}
    codes = {getattr(f, "code", None) for f in getattr(verdict, "findings", None) or []}
    if not now < was or any(getattr(f, "code", None) not in codes for f in getattr(v2, "findings", None) or []):
        trace["picture_fit_why"] = "check-disagrees"
        return None
    resolved = [i for k, i in got["best"].items() if k in was and k not in now]
    return {"source": new, "verdict": v2, "changed": got["changed"], "said": sentence(got["changed"], resolved)}
