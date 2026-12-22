"""⭐⭐ (2026-12-10, picture round 5) RENDER AND COMPARE: a picture build is drawn and put next to the member's picture.

Round 4 measured that rule text alone does not change what the model builds (fills that switch colour, parts the
picture does not show, one side of a bull / bear pair). So the build is LOOKED AT: after it passes its own checks, it
is run on the chart's own bars by the engine its own self-check uses (a JavaScript build in the sandbox,
`script_server_lane.run`; a Pine build through the door-verify bundle, `door_verify_engine.run`), drawn
(`picture_render.render_png`), and ONE vision call compares the member's picture with that render and lists the concrete visual differences. The list goes
to the one repair (`definition_conversation.picture_review`); when the turn still has room, the repaired build is
compared too and the better of the two (by the comparer's score) is kept.

* FLAGGED (`PICTURE_RENDER_COMPARE`, on unless "0"), recorded in the trace (`picture_compare`), never said to the member.
* BOUNDED: skipped when fewer than `MIN_LEFT_S` seconds remain in the turn; its own timeout is capped to the time left.
* The picture is the member's (already through `picture_content`'s gates); the render lives in memory for this call
  and is never stored or logged. Charged in the turn's ledger like every call.
* What the self-check engines run here: a JavaScript build, its declared other-symbol / timeframe / data reads supplied
  from the store as its self-check supplies them (round 6); a Pine build the chart door computes on its host lane, its
  boxes, lines, labels and tables PLACED by the bundle (round 6, `doorVerifyDrawings.placedOf`). That engine answers no
  plot colours, so the comparer is told to leave colours out.
* ROUND 6, THE TURN'S TIME: a picture whose parts are all settled by presence and all drawn is not compared
  (`picture_parts.plan_settled_by_presence`); a compare alone sends a build to the repair only when its score is under
  `REPAIR_BELOW`; the repaired build is not compared again unless `RECHECK_FLAG` is "1". Cheaper comparers were
  measured (round 6, 18 pictures): Sonnet 5 saved about 1 s a call and agreed with Opus at r = 0.66; Haiku 4.5 was
  slower here and agreed at r = 0.45. The door's own model stays.
Never raises: None when it cannot compare."""
from __future__ import annotations

import base64
import logging
import os
import re
import time
from typing import Any, Dict, List, Mapping, Optional

from api.services import capped_call

logger = logging.getLogger(__name__)

FLAG = "PICTURE_RENDER_COMPARE"
MIN_LEFT_S = 25.0
COMPARE_TIMEOUT_S = 25.0
COMPARE_MAX_TOKENS = 600
COMPARE_EFFORT = "low"
TOOL_NAME = "list_visual_differences"
DIFFS_MAX = 6
DIFF_CHARS = 160


#: ⭐⭐ (round 6) a compare with no other finding sends the build to the repair only under this score (env override)
REPAIR_BELOW_ENV = "PICTURE_COMPARE_REPAIR_BELOW"
REPAIR_BELOW_DEFAULT = 40
#: ⭐⭐ (round 6) the repaired build compared again (the better kept): off unless "1" (it cost a call on every repair)
RECHECK_FLAG = "PICTURE_COMPARE_RECHECK"


def repair_below() -> int:
    try:
        return int(os.environ.get(REPAIR_BELOW_ENV, REPAIR_BELOW_DEFAULT))
    except ValueError:
        return REPAIR_BELOW_DEFAULT


def recheck_enabled() -> bool:
    return os.environ.get(RECHECK_FLAG, "0").strip() == "1"


def low(diff: Optional[Mapping[str, Any]]) -> bool:
    """A compare whose score is under `repair_below` (a compare with no score is never low)."""
    score = diff.get("score") if isinstance(diff, Mapping) else None
    return isinstance(score, int) and score < repair_below()


def enabled() -> bool:
    return os.environ.get(FLAG, "1").strip() != "0"


def tool() -> Dict[str, Any]:
    return {"name": TOOL_NAME,
            "description": "The concrete visual differences between the member's indicator picture and UCT's render.",
            "input_schema": {"type": "object", "additionalProperties": False, "required": ["differences", "score"],
                             "properties": {
                                 "differences": {"type": "array", "maxItems": DIFFS_MAX,
                                                 "items": {"type": "string", "maxLength": DIFF_CHARS}},
                                 "score": {"type": "integer", "minimum": 0, "maximum": 100,
                                           "description": "how closely the render matches the picture's indicator, "
                                                          "out of 100"}}}}


SYSTEM = ("You compare two pictures of a trading indicator: FIRST the member's picture (the target), SECOND UCT's render "
          "of its rebuild on other bars (other symbol, other dates, other prices: ignore the candles, prices and dates). "
          "List the concrete visual differences in the INDICATOR, most important first, each one short sentence that "
          "says what to change: a part missing, a part the target does not have, a wrong colour, a fill that should "
          "switch colour (and when), one side of a bull / bear pair drawn without the other, labels or boxes in the "
          "wrong place or of the wrong extent, a series in the wrong pane. Never name an author, a brand or a product. "
          "Score how closely the render matches the target's indicator, out of 100; be strict.")


#: a render whose engine does not answer with colours (the Pine lane's door-verify bundle): colours are not compared
NO_COLOURS = " The render's colours are placeholders: list no colour difference."


def _bars(chart: Any) -> tuple:
    """``(bars, (sym, tf) or None)``: the chart's own bars, or the sandbox's probe bars when there is no chart."""
    from api.services import door_self_verify as dsv
    from api.services import script_js_conversation as sjs
    where = dsv.chart_of(chart)
    bars = dsv.read_bars(*where) if where else []
    return (bars, where) if len(bars) >= 30 else (sjs._probe_bars(260), None)


def _js_supply(source: str, where: Optional[tuple]) -> Optional[Any]:
    """⭐⭐ (2026-12-11, picture round 6) THE READS A JAVASCRIPT BUILD DECLARES (other symbols, other timeframes, UCT data),
    supplied from the server's store as its self-check supplies them (`door_self_verify.js_supply`, the alert lane's own
    value functions): ``rows -> ssl.run keyword arguments``, ``{}`` for a build that declares none, None when a read
    cannot be supplied here (or there is no chart to read them for). Never raises."""
    from api.services import door_self_verify as dsv
    from api.services import script_js_conversation as sjs
    try:
        if not (sjs.declared_data(source) or sjs.declared_symbols(source) or sjs.declared_timeframes(source)):
            return lambda rows: {}
        return dsv.js_supply(source, where[0], where[1]) if where is not None else None
    except Exception:                                  # noqa: BLE001 -- a read not supplied: not compared
        return None


#: ⭐⭐ (round 6) the most placed drawings a Pine render asks the bundle for (`doorVerifyDrawings.placedOf`)
PINE_PLACED_MAX = 300


def _run_formula(result: Any, chart: Any) -> Optional[Dict[str, Any]]:
    """⭐⭐ (round 6) a FORMULA build (its patch, `envelope`) run as its self-check runs it: the builder's own `applyTurn`
    and `computeHeadless` in the door-verify bundle, on the chart's bars. That engine answers no colours. Or None."""
    from api.services import door_verify_engine as dve
    env = result.get("envelope") if isinstance(result, Mapping) else None
    if not isinstance(env, Mapping) or not env.get("ops") or not dve.available():
        return None
    bars, where = _bars(chart)
    if where is None:
        return None
    answer = dve.run({"lane": "formula", "envelope": dict(env), "bars": dve.chart_bars(bars), "sym": where[0],
                      "tf": where[1], "cut": 0})
    if not answer or not answer.get("ok"):
        return None
    meta = dict(answer.get("meta") or {})
    if meta.get("pane") == "pane":
        meta["pane"] = "own"
    return {"bars": bars, "meta": meta, "columns": answer.get("columns") or {}, "drawings": None, "colours": False}


def _merged(parts: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """⭐⭐ (round 7) several runs on the same bars drawn as one picture: each output and drawing keeps the pane of the
    part that drew it (`_pane`), the picture has a pane of its own when any part does. None when no part ran."""
    parts = [p for p in parts if p]
    if not parts:
        return None
    own = any((p["meta"] or {}).get("pane") == "own" for p in parts)
    outputs: Dict[str, Any] = {}
    columns: Dict[str, Any] = {}
    drawings: List[Any] = []
    for n, p in enumerate(parts):
        pane = "own" if (p["meta"] or {}).get("pane") == "own" else "price"
        for k, spec in ((p["meta"] or {}).get("outputs") or {}).items():
            if isinstance(spec, Mapping):
                outputs[f"p{n}_{k}"] = {**spec, "_pane": pane}
        for k, col in (p["columns"] or {}).items():
            columns[f"p{n}_{k}"] = col
        drawings += [{**d, "_pane": pane} for d in p["drawings"] or [] if isinstance(d, Mapping)]
    return {"bars": parts[0]["bars"], "meta": {"pane": "own" if own else "price", "outputs": outputs},
            "columns": columns, "drawings": drawings or None, "colours": all(p["colours"] for p in parts)}


def _run_pair(result: Mapping[str, Any], companion: Mapping[str, Any], chart: Any) -> Optional[Dict[str, Any]]:
    """⭐⭐ (round 7) a formula build with a script built beside it (`second_indicator`): both run on the chart's bars and
    drawn as ONE picture (R6b: every Pine build of a picture was such a companion, and none was compared). Or None."""
    first = _run_formula(result, chart)
    second = _run(companion, chart)
    return _merged([first, second]) if first and second else None


def _run(result: Mapping[str, Any], chart: Any) -> Optional[Dict[str, Any]]:
    """The build run as its self-check runs it: ``{bars, meta, columns, drawings, colours}``, or None."""
    from api.services import script_server_lane as ssl
    script = result.get("script") if isinstance(result, Mapping) else None
    if not isinstance(script, Mapping):
        companion = result.get("second_indicator") if isinstance(result, Mapping) else None
        if isinstance(companion, Mapping) and isinstance(companion.get("script"), Mapping):
            return _run_pair(result, companion, chart)
        return _run_formula(result, chart)
    if result.get("turn") == "js":
        source = script.get("source")
        if not isinstance(source, str) or not ssl.available():
            return None
        bars, where = _bars(chart)
        reads_of = _js_supply(source, where)
        if reads_of is None:
            return None
        # (2026-12-21) on the chart's own symbol where there is one (`bar.ticker`)
        supply = lambda rows: {**reads_of(rows), "ticker": where[0] if where else None}   # noqa: E731
        try:
            run = ssl.run(source, bars, raw_drawings=True, **supply(bars))
        except ssl.ScriptRefused:
            return None
        return {"bars": bars, "meta": run.get("meta") or {}, "columns": run.get("columns") or {},
                "drawings": run.get("drawings_raw"), "colours": True}
    source = script.get("pine")
    from api.services import door_verify_engine as dve
    if not isinstance(source, str) or not source.strip() or not dve.available():
        return None
    bars, where = _bars(chart)
    if where is None:
        return None                                    # the chart door computes on a chart's own bars only
    answer = dve.run({"lane": "pine", "source": source, "bars": dve.chart_bars(bars), "sym": where[0],
                      "tf": where[1], "cut": 0, "placed": PINE_PLACED_MAX})
    if not answer or not answer.get("ok"):
        return None
    drawings = answer.get("drawings") if isinstance(answer.get("drawings"), Mapping) else {}
    placed = drawings.get("placed")
    if (drawings.get("ops") or 0) > 0 and not isinstance(placed, list):
        return None                                    # a drawing script whose drawings the bundle did not place
    meta = dict(answer.get("meta") or {})
    if meta.get("pane") == "pane":
        meta["pane"] = "own"                           # the bundle's word for a pane of its own
    return {"bars": bars, "meta": meta, "columns": answer.get("columns") or {}, "drawings": placed or None,
            "colours": False}


def _render(result: Mapping[str, Any], chart: Any) -> Optional[tuple]:
    """``(png, colours_known)`` for this build on the chart's bars, or None."""
    from api.services import picture_render
    run = _run(result, chart)
    if run is None:
        return None
    png = picture_render.render_png(run["bars"], run["meta"], run["columns"], run["drawings"])
    return (png, run["colours"]) if png else None


def compare(picture: Mapping[str, str], result: Any, chart: Any, *, user_id: Any, cap_usd: float,
            calls: List[Dict[str, Any]], trace: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """``{"differences": [str], "score": int}`` for this build against the member's picture, or None (off, no room,
    not renderable, the cap, a failed call)."""
    try:
        if not enabled() or not isinstance(result, Mapping) or not isinstance(picture, Mapping):
            return None
        from api.services import definition_conversation as dconv
        left = dconv.turn_seconds_left()
        if left is not None and left < MIN_LEFT_S:
            trace["picture_compare_skipped"] = "time"
            return None
        started = time.monotonic()
        drawn = _render(result, chart)
        if not drawn:
            trace["picture_compare_skipped"] = "render"
            return None
        from api.services.catalyst import cost_guard
        from api.services import definition_concierge as dc
        market_date = dc._market_date()
        if not cost_guard.may_member_spend(market_date) or dc.spend_for(user_id, market_date) >= cap_usd:
            trace["picture_compare_skipped"] = "cap"
            return None
        from api.services.engine import _get_anthropic_client

        def send(**request: Any) -> Any:             # each ask is cut to what the turn has left when it is made
            left = dconv.turn_seconds_left()
            timeout = COMPARE_TIMEOUT_S if left is None else max(3.0, min(COMPARE_TIMEOUT_S, left - dconv.TURN_MARGIN_S))
            return _get_anthropic_client().with_options(max_retries=0, timeout=timeout).messages.create(**request)

        effort = {"output_config": {"effort": COMPARE_EFFORT}} if dc.door_effort_kwargs() else {}
        png, colours = drawn
        ask = "First: the target picture. Second: UCT's render. List the differences." + ("" if colours else NO_COLOURS)
        content = dconv.picture_content(picture, ask)     # the member's picture first, as every picture call sends it
        content.insert(1, {"type": "image", "source": {"type": "base64", "media_type": "image/png",
                                                       "data": base64.b64encode(png).decode("ascii")}})
        call_started = time.monotonic()
        try:
            from api.services import door_call_shape, door_speed
            # (2026-12-12) fast mode like every door call (`door_speed`), held to the member's allowance
            msg = door_call_shape.create(lambda **r: door_speed.send(send, r), dict(
                model=dc.MODEL, max_tokens=COMPARE_MAX_TOKENS, system=SYSTEM, tools=[tool()],
                tool_choice={"type": "tool", "name": TOOL_NAME}, messages=[{"role": "user", "content": content}], **effort),
                dconv.turn_seconds_left)
        finally:
            dconv.note_call_seconds(time.monotonic() - call_started)
        usage = getattr(msg, "usage", None)
        ins = int(getattr(usage, "input_tokens", 0) or 0)
        outs = int(getattr(usage, "output_tokens", 0) or 0)
        spent = cost_guard.record(market_date, f"concierge:{user_id}", door_call_shape.answered_by(msg, dc.MODEL), ins, outs)
        dc._record_spend(user_id, market_date, spent)
        calls.append({"input_tokens": ins, "output_tokens": outs, "cache_read_tokens": 0, "cache_creation_tokens": 0,
                      "usd": round(spent, 6), "picture_compare": True})
        got = next((getattr(b, "input", None) for b in (getattr(msg, "content", None) or [])
                    if getattr(b, "type", None) == "tool_use" and getattr(b, "name", None) == TOOL_NAME), None)
        if capped_call.is_cut(msg):                  # a fragment is not an answer
            got = None
        if not isinstance(got, Mapping):
            trace["picture_compare_skipped"] = "unread"
            return None
        diffs = [re.sub(r"\s+", " ", str(d)).strip()[:DIFF_CHARS] for d in got.get("differences") or []
                 if isinstance(d, str) and d.strip()][:DIFFS_MAX]
        score = got.get("score")
        score = int(score) if isinstance(score, (int, float)) and 0 <= score <= 100 else None
        trace.setdefault("picture_compare", []).append(
            {"differences": len(diffs), "score": score, "seconds": round(time.monotonic() - started, 2)})
        return {"differences": diffs, "score": score}
    except Exception as exc:                           # noqa: BLE001 -- the build stands as it was
        logger.warning("[converse:picture] compare failed: %s", type(exc).__name__)
        trace["picture_compare_skipped"] = "failed"
        return None


#: ⭐⭐ (round 7) a held level: at least this share of a line's neighbouring defined values equal, and this many changes
HELD_SHARE = 0.6
HELD_JUMPS_MIN = 3


def joined_levels(meta: Mapping[str, Any], columns: Mapping[str, Any]) -> List[str]:
    """The line / step outputs drawn as a held level whose changes are JOINED (both bars around a change hold a value,
    so the chart draws a vertical line there): their names."""
    out = []
    for key, spec in ((meta or {}).get("outputs") or {}).items():
        if not isinstance(spec, Mapping) or spec.get("type", "line") not in ("line", "step") or spec.get("hidden"):
            continue
        col = [v if isinstance(v, (int, float)) and not isinstance(v, bool) else None for v in columns.get(key) or []]
        pairs = [(a, b) for a, b in zip(col, col[1:]) if a is not None and b is not None]
        if len(pairs) < 20:
            continue
        same = sum(1 for a, b in pairs if abs(a - b) <= 1e-9 * max(1.0, abs(a)))
        jumps = len(pairs) - same
        if same >= HELD_SHARE * len(pairs) and jumps >= HELD_JUMPS_MIN:
            out.append(str(key))
    return out


def break_findings(result: Any, chart: Any, plan: Any) -> List[str]:
    """⭐⭐ (round 7) a part the picture shows as separate flat segments (`breaks`) built as one held line joined by
    vertical lines where it changes: in plain words for the one repair. Runs the build only when the picture shows
    such a part. Never raises."""
    try:
        parts = plan.get("parts") if isinstance(plan, Mapping) else None
        if not any(isinstance(p, Mapping) and p.get("breaks") for p in parts or []):
            return []
        run = _run(result, chart)
        joined = joined_levels(run["meta"], run["columns"]) if run else []
        if not joined:
            return []
        return [f"`{joined[0]}` joins its levels with vertical lines where the level changes; the picture breaks it "
                f"into separate flat segments: leave the bar where the level changes empty (null / na) so each level "
                f"stands alone"]
    except Exception:                                  # noqa: BLE001 -- nothing said
        logger.warning("[converse:picture] the break check failed")
        return []


def findings(diff: Optional[Mapping[str, Any]]) -> List[str]:
    """The differences as repair findings ("" never)."""
    if not isinstance(diff, Mapping):
        return []
    items = [d for d in diff.get("differences") or [] if isinstance(d, str) and d]
    return ["side by side with the member's picture, UCT's render of it differs: " + "; ".join(items)] if items else []
