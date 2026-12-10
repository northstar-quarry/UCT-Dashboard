"""PIPELINE STEP 7, DESCRIBE FROM THE RUN (plan `PLAN-capable-of-anything-2026-12-10`).

The reply's FACTS, taken from the turn's intent spec (`door_spec`), the build (`door_check.Artifact`) and the run on
the chart's bars (`door_self_verify.Verdict.record`), never from the model's own account of what it built:

  * ``drew``          what the chart shows: each visual the build declares, its colour, and (with a run) how often
                      it drew; a visual the spec asked for and the build does not draw is NOT here;
  * ``numbers``       each number the spec names, with who chose it (the member, or UCT) and whether it is a setting;
  * ``not_included``  each spec part the check found missing, and each part the spec itself marks impossible;
  * ``assumed``       each ambiguity settled by its standard default;
  * ``next_step``     one: the first open choice, else "say what to change".

`reply_of(facts)` writes them as plain sentences. ⭐ BEHIND ``DOOR_SPEC``: in ``shadow`` the facts are stored beside the
model's reply (admin answers carry them as ``door_describe``); ``describe`` puts the written reply in its place.
⛔ It never claims anything the facts do not hold. ⛔ NEVER RAISES.
"""
from __future__ import annotations

import logging
from typing import Any, Dict, List, Mapping, Optional

from api.services import door_check

logger = logging.getLogger(__name__)

_KIND_WORDS = {"line": "a line", "histogram": "columns", "marker": "markers", "label": "labels",
               "background": "background shading", "bar_colour": "coloured candles", "gradient": "a colour gradient",
               "level": "a horizontal level", "fill": "a fill", "table": "a table", "box": "boxes",
               "line_drawing": "drawn lines", "polyline": "a drawn path", "alert": "an alert"}
_COUNTED = ("marker", "background", "bar_colour", "label", "box", "line_drawing", "polyline", "table")


def facts(spec: Any, art: Optional[door_check.Artifact], record: Optional[Mapping[str, Any]] = None,
          findings: Optional[List[door_check.Finding]] = None) -> Dict[str, Any]:
    """The reply's facts (see the module). ``{}`` when there is no spec or no build. Never raises."""
    try:
        if not isinstance(spec, Mapping) or art is None:
            return {}
        findings = list(findings) if findings is not None else door_check.check(spec, art, record)
        missing_parts = {f.part for f in findings if f.code in ("operand-missing", "number-missing", "visual-missing",
                                                                 "visual-not-drawn")}
        drew: List[Dict[str, Any]] = []
        for v in spec.get("visuals") or []:
            if not isinstance(v, Mapping):
                continue
            kind = str(v.get("kind"))
            ok = door_check.VISUAL_OK.get(kind, frozenset({kind}))
            if not (ok & art.visuals):
                continue
            count = door_check._drawn_count(kind, record) if isinstance(record, Mapping) and kind in _COUNTED else None
            if count == 0:
                continue
            colour = _colour_for(kind, v, art)
            drew.append({"kind": kind, "part": v.get("part"), "colour": colour, "count": count})
        numbers = []
        for part in spec.get("parts") or []:
            if not isinstance(part, Mapping) or part.get("possible") is False:
                continue
            for p in part.get("parameters") or []:
                if not isinstance(p, Mapping) or p.get("unit") == "colour" or isinstance(p.get("value"), (str, bool)):
                    continue
                value = float(p["value"]) if isinstance(p.get("value"), (int, float)) else None
                if value is None:
                    continue
                forms = door_check._forms(value, p.get("unit"))
                if not door_check._has(art.numbers, forms):
                    continue
                numbers.append({"name": p.get("name"), "value": p["value"], "unit": p.get("unit"),
                                "chosen_by": "member" if p.get("provenance") == "member" else "uct",
                                "setting": door_check._has(art.editable, forms)})
        not_included = []
        for part in spec.get("parts") or []:
            if not isinstance(part, Mapping):
                continue
            pid = str(part.get("id"))
            if part.get("possible") is False:
                not_included.append({"part": pid, "what": part.get("what"), "why": "impossible"})
            elif pid in missing_parts:
                not_included.append({"part": pid, "what": part.get("what"), "why": "missing"})
        assumed = [{"question": a.get("question"), "default": a.get("standard_default")}
                   for a in spec.get("ambiguities") or []
                   if isinstance(a, Mapping) and str(a.get("standard_default") or "").strip()]
        nxt = (f"Say if you want something other than {assumed[0]['default']}." if assumed
               else "Say what you would like changed.")
        return {"summary": spec.get("summary"), "drew": drew, "numbers": numbers, "not_included": not_included,
                "assumed": assumed, "next_step": nxt, "ran": isinstance(record, Mapping) and bool(record)}
    except Exception:                               # noqa: BLE001
        logger.exception("[door-describe] facts failed")
        return {}


def _colour_for(kind: str, visual: Mapping[str, Any], art: door_check.Artifact) -> Optional[str]:
    """The colour the BUILD gives this visual (never the spec's wish): a drawn entry of the same kind with a colour,
    matched to the spec's colour when it names one."""
    wanted = visual.get("colour") if isinstance(visual.get("colour"), str) else None
    for d in art.drawn:
        c = d.get("colour")
        if isinstance(c, str) and d.get("kind") in door_check.VISUAL_OK.get(kind, frozenset({kind})) | {kind}:
            if wanted is None or door_check.colour_matches(wanted, c):
                return wanted if wanted is not None else c
    return None


def _num(v: Any) -> str:
    return f"{v:g}" if isinstance(v, float) else str(v)


def reply_of(f: Mapping[str, Any]) -> str:
    """The facts as the member reads them: what was built and how to read it, the numbers chosen, what is not
    included, one next step. "" for no facts."""
    if not f:
        return ""
    out: List[str] = []
    if isinstance(f.get("summary"), str) and f["summary"].strip():
        out.append("Built: " + f["summary"].strip().rstrip(".") + ".")
    shown = []
    for d in f.get("drew") or []:
        words = _KIND_WORDS.get(d.get("kind"), str(d.get("kind")))
        if d.get("colour"):
            words = f"{d['colour']} {words}"
        if isinstance(d.get("count"), int):
            words += f" ({d['count']} on these bars)"
        shown.append(words)
    if shown:
        out.append("On the chart: " + ", ".join(shown) + ".")
    nums = f.get("numbers") or []
    if nums:
        said = ", ".join(f"{n.get('name')} {_num(n.get('value'))}{'%' if n.get('unit') == 'percent' else ''}"
                         + ("" if n.get("chosen_by") == "member" else " (UCT's choice)") for n in nums)
        settings = all(n.get("setting") for n in nums)
        out.append(f"Numbers: {said}" + ("; each can be changed in Settings." if settings else "."))
    missing = f.get("not_included") or []
    if missing:
        out.append("Not included: " + "; ".join(
            f"{m.get('what') or m.get('part')}" + (" (no chart data can show it)" if m.get("why") == "impossible" else "")
            for m in missing) + ".")
    for a in (f.get("assumed") or [])[:2]:
        if a.get("default"):
            out.append(f"Assumed: {a['default']}.")
    if f.get("next_step"):
        out.append(str(f["next_step"]))
    return " ".join(out)
