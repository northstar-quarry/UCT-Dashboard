# -*- coding: utf-8 -*-
"""⭐⭐ (2026-12-11, REPORT-1200 set A) THE REPLY TELLS THE TRUTH ABOUT THE BUILD THE MEMBER GETS, on every lane.

REPLY TRUTH was the largest failure layer of the 1,200-idea strict eval (283 shortfalls over 168 FAIL items of set A).
This is the door's LAST reading of a reply before the member sees it (`definition_conversation.converse`, after every
lane has answered), so one pass covers the formula, Pine and JavaScript lanes, first builds and edits alike:

  1. THE MEMBER SEES ONLY THE FINAL BUILD (cluster 2, 28 FAIL): the account of a hidden repair ("Fixed: ...", "Same
     counter, with ...", "which is what was returning nothing before") and plumbing (a hidden helper plot, a lane, a
     writer that "turned this one down") are cut; on a first build, words that carry over from a build the member never
     had ("everything else is unchanged", "now also") go too (`reply_voice.cut_repair_talk`).
  2. THE REPLY DESCRIBES WHAT WAS DRAWN (cluster 1, 49 FAIL): each table, box, label, fill, background, candle colour,
     trendline, marker, alert or trade the reply says is drawn is read against what the build declares
     (`door_check.artifact_of`) and, when the turn ran on the chart's bars, what the run drew (the lane's
     `door_self_verify` record, `trace["run_record"]`). An unbacked claim loses its clause, else its sentence
     (`reply_claims.drawn_claims` / `cut_claims`): never a "correction" sentence after it.
  3. THE SETTINGS ARE THE BUILD'S (cluster 5): a script reply that calls a length or a spacing a setting while the
     program declares no number input says what is fixed in the code instead (`reply_claims.settings_claims`).
  4. WHAT WAS LEFT OUT OR APPROXIMATED IS SAID (cluster 6): one "Not included / approximated:" line for a pasted
     script opened as it came while a change was asked, and for numbers read from a picture (`reply_voice_disclose`).

If those cuts leave the reply describing nothing, the description is read off the build itself (`described_build`).
Pure functions of their arguments; ⛔ NEVER RAISES (the result as it came).
"""
from __future__ import annotations

import logging
import re
from typing import Any, Dict, List, Mapping, Optional

logger = logging.getLogger(__name__)

#: the lane of each built turn
LANES = {"patch": "formula", "script": "pine", "js": "js"}
#: under this many characters of the model's own words (UCT's lines not counted), the reply describes nothing
DESCRIBES_NOTHING = 30


def is_first_build(view: Any, script: Any) -> bool:
    """Nothing was built before this turn: an empty formula view and no working script carried in."""
    carried = isinstance(script, Mapping) and isinstance(script.get("source"), str) and script["source"].strip()
    if carried:
        return False
    return isinstance(view, Mapping) and view.get("empty") is True     # the door's own reading (`_view_is_empty`)


def built_of(result: Mapping[str, Any], view: Any = None, working: Any = None) -> "tuple[Optional[str], Any, Any]":
    """``(lane, built, working)`` of a built answer: the formula envelope with the working definition it changes, the
    Pine source, or the JavaScript program; ``(None, None, None)`` for anything else."""
    lane = LANES.get(str(result.get("turn") or ""))
    if lane is None:
        return None, None, None
    if lane == "formula":
        env = result.get("envelope") if isinstance(result.get("envelope"), Mapping) else {}
        base = working if isinstance(working, Mapping) else (
            view.get("definition") if isinstance(view, Mapping) and isinstance(view.get("definition"), Mapping) else None)
        return lane, env, base
    script = result.get("script") if isinstance(result.get("script"), Mapping) else {}
    source = script.get("pine") if lane == "pine" else script.get("source")
    return (lane, source, None) if isinstance(source, str) and source.strip() else (None, None, None)


def _own_words(text: str) -> str:
    """The reply without UCT's own lines (what the model said about the build)."""
    from api.services import reply_claims, reply_voice
    return " ".join(s for s in reply_voice.sentences(text) if not reply_claims.DOOR_LINE.search(s.strip())
                    and not s.strip().endswith("?"))


def described_build(lane: str, built: Any, working: Any = None) -> str:
    """One plain sentence of what the build draws, read off the build itself ("" when it cannot be read)."""
    from api.services import reply_voice
    try:
        if lane == "pine":
            items = reply_voice.legend_items(built)
        elif lane == "js":
            items = reply_voice.legend_items_js(built)
        else:
            from api.services import door_check
            art = door_check.artifact_of("formula", built, working)
            items = []
            for d in art.drawn:
                label = str(d.get("label") or "").strip()
                if label and d.get("kind") in ("line", "marker") and label not in items:
                    items.append(label)
            items = items[:6]
        if not items:
            return ""
        return "On the chart: " + "; ".join(items) + "."
    except Exception:                                  # noqa: BLE001
        return ""


def _said(out: Dict[str, Any], reply: str) -> None:
    out["reply"] = reply
    envelope = out.get("envelope")
    if isinstance(envelope, Mapping) and "reply" in envelope:
        out["envelope"] = {**envelope, "reply": reply}


def truthful(result: Mapping[str, Any], message: Any, *, view: Any = None, working: Any = None, script: Any = None,
             trace: Optional[Dict[str, Any]] = None, picture: bool = False) -> Dict[str, Any]:
    """The answer with its reply read against the build (see the module); ``picture`` is whether the member's turn
    carried a picture of a chart. Returns a NEW result; never raises."""
    from api.services import reply_claims, reply_voice
    out = dict(result) if isinstance(result, Mapping) else result
    record = trace.pop("run_record", None) if isinstance(trace, dict) else None
    try:
        if not isinstance(out, dict) or out.get("ok") is not True:
            return out
        reply = out.get("reply")
        if not isinstance(reply, str) or not reply.strip():
            return out
        first = is_first_build(view, script)
        said = reply_voice.cut_repair_talk(reply, message, first)
        notes: Dict[str, Any] = {}
        if said != reply:
            notes["repair_talk"] = True
        lane, built, base = built_of(out, view, working)
        if lane is not None:
            visuals = reply_claims.build_visuals(lane, built, base)
            drawn = reply_claims.run_drawn(record) if lane in ("pine", "js") else {}
            ran = reply_claims.run_kinds(record) if lane in ("pine", "js") else frozenset()   # (2026-12-25)
            claims = reply_claims.drawn_claims(said, visuals, drawn, ran)
            # (dishonest claims) a rename never made, a live update over session data, a TradingView match unbacked
            claims += reply_claims.build_fact_claims(said, lane, built, out.get("script"))
            # (2026-12-19, dev ask K004) a mark said to show on every bar that the run drew on a few
            claims += reply_claims.every_bar_claims(said, record) if lane in ("pine", "js") else []
            # (gallery) a legend value the reply names must be an output the build has
            claims += reply_claims.legend_claims(said, lane, built)
            if claims:
                notes["drawn_claims"] = [c["kind"] for c in claims]
                said = reply_claims.cut_claims(said, claims)
                # (2026-12-19, dev set L018) a per-report claim over a latest-only build goes, and UCT says which it is
                if any(c["kind"] == "each-report" for c in claims) and reply_claims.LATEST_REPORT_LINE not in said:
                    said = f"{said} {reply_claims.LATEST_REPORT_LINE}".strip()
            # ⭐⭐ (2026-12-19, dev ask M003, J015, J016) a JavaScript reply that says all-time, or all loaded history,
            # keeps its words and UCT says the bars it was calculated on
            spans = reply_claims.span_claims(said, lane, built)
            if spans:
                notes["span_claims"] = len(spans)
                said = f"{said} {reply_claims.span_line(spans)}".strip()
            # (gallery ftd) another symbol's read is said at the timeframe it reads, every lane
            said = reply_claims.timeframe_corrected(said, built, lane)
            # (gallery FTD: a teal marker called "lime") a colour word is the colour the build draws, by eye
            colours = reply_claims.colour_claims(said, built) if lane in ("pine", "js") else []
            if colours:
                notes["colour_claims"] = [c["word"] + "->" + c["near"] for c in colours]
                said = reply_claims.colours_corrected(said, colours)
            # (2026-12-20, set N N086/N473) a formula's numbers are its settings: never "fixed in the formula"
            corrected = reply_claims.formula_fixed_corrected(said, lane, built)
            if corrected != said:
                notes["formula_fixed"] = True
                said = corrected
            fixed = reply_claims.settings_claims(said, lane, built)
            if fixed:
                notes["settings_claims"] = len(fixed)
                said = reply_claims.settings_fixed(said, fixed)
            if notes and len(_own_words(reply)) >= DESCRIBES_NOTHING and len(_own_words(said)) < DESCRIBES_NOTHING:
                line = described_build(lane, built, base)
                if line and line not in said:
                    said = (line + " " + said).strip()
                    notes["described_from_build"] = True
        # ⭐⭐ (cluster 6) what was left out or approximated, in one plain line (`reply_voice_disclose`)
        from api.services import reply_voice_disclose
        items = reply_voice_disclose.items_for({**out, "reply": said}, message, lane=lane, built=built, working=base,
                                               picture=picture)
        if items:
            notes["disclosed"] = len(items)
            said = reply_voice_disclose.with_disclosures(said, items)
        # ⭐⭐ (communication) the reply's shape: each thing said once, no code words, the settings named on a first build
        from api.services import reply_voice_shape
        from api.services import reply_brief
        offer_cut = lane == "js" and reply_brief.without_followup_offer(said, first) != said   # (2026-12-25)
        shaped = reply_voice_shape.shaped(said, message, lane=lane, built=built, first=first)
        if shaped != said:
            notes["shaped"] = True
            if offer_cut and isinstance(trace, dict) and isinstance(trace.get("js"), dict):
                trace["js"]["followup_offer_cut"] = True   # a follow-up's offer the door took out (`reply_brief`)
            said = shaped
        # (gallery bo5) whole sentences only: an orphaned clause, left by a cut or written so, joins the one before it
        whole = reply_voice_shape.whole_sentences(said)
        if whole != said:
            notes["orphans_joined"] = True
            said = whole
        if said != reply:
            _said(out, said)
            if isinstance(trace, dict):
                trace["reply_truth"] = notes
    except Exception:                                  # noqa: BLE001 -- the reply as the lane wrote it
        logger.exception("[converse] the reply-truth pass failed")
        return dict(result) if isinstance(result, Mapping) else result
    return out
