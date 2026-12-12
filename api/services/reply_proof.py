# -*- coding: utf-8 -*-
"""⭐⭐ (2026-12-12, canary A0: 30 of 38 failing runs had a reply that says something the build does not do) THE REPLY IS
PROOFREAD AGAINST THE FINISHED BUILD, before the member reads it.

The writer describes what it MEANT to build: a table no op created, a VIX cell that came out blank, a "gold" histogram
drawn green and red, a colour "restored" to a value it never had. This is one short call that is given only FACTS: the
final program or patch, what its run drew on the chart's own bars, and for an edit what differs from the version before
(`edit_scope`). It returns corrections, and each is held to the facts by UCT, not by the model's word:

  * it replaces ONE WHOLE sentence of the reply, quoted exactly; nothing else of the reply can move;
  * it quotes its evidence, and that text must be in the facts;
  * it is never a refusal and never touches the build. No room, no budget, a failed call: the reply ships as written.

IT IS ASKED ONLY WHERE A BUILD CAN SURPRISE ITS WRITER (`worth_asking`, read off the build, never off the words): an edit,
a script or patch its run could not confirm, another symbol's data, a table. A first formula build that ran clean is not
asked about. On the 80 runs of canary A0 that is 57% of turns instead of 90%, and 25 of the 30 runs with an untrue reply
are still looked at. ``corrections_for`` + ``applied`` are the two steps any other caller (a submit step) needs.

Behind ``DOOR_REPLY_PROOF_ENABLED`` (unset = off): it is a paid call on every build, so a canary arm decides. ⛔ NEVER RAISES."""
from __future__ import annotations

import json
import logging
import os
import re
import time
from typing import Any, Dict, List, Mapping, Optional

from api.services import capped_call, door_call_shape, edit_scope

logger = logging.getLogger(__name__)

TOOL_NAME = "correct_reply"
#: the cap holds what the model thinks too; only tokens used are paid for; a cut answer is asked once more with
#: twice the room (`door_call_shape.create`)
MAX_TOKENS = 4000
#: the turn must have this left, or the reply ships as it is
MIN_LEFT_S = 25.0
EFFORT = "low"
TIMEOUT_S = 15.0
BUILD_CHARS = 14000
MAX_CORRECTIONS = 6
EVIDENCE_MIN = 4

SYSTEM = (
    "You check a short reply about a chart indicator against FACTS of the indicator that was actually built. The member "
    "sees only the reply and the chart. Report a sentence ONLY when the facts show it is untrue: it names a part, line, "
    "table, marker or label the build does not have or that drew nothing; a colour, style or place the build does not "
    "use; a setting that is not one of the build's inputs; a rule the build computes differently; or a change or a "
    "restoration that did not happen between the versions. `sentence` is that whole sentence copied exactly from the "
    "reply. `evidence` is a short exact copy from the facts that proves it. `corrected` is the same sentence made true, "
    "in plain trader's words, about the same length, with no mention of a check, a fix or code; when an asked part is "
    "missing, it says plainly that it is not there. Use an empty `corrected` only for a sentence with nothing true left "
    "to say. Leave matters of taste, omissions, offers and questions alone. Most replies need no correction: return [].")

TOOL = {
    "name": TOOL_NAME, "description": "The sentences of the reply the facts show to be untrue, each made true.",
    "input_schema": {"type": "object", "additionalProperties": False, "required": ["corrections"], "properties": {
        "corrections": {"type": "array", "maxItems": MAX_CORRECTIONS, "items": {
            "type": "object", "additionalProperties": False, "required": ["sentence", "evidence", "corrected"],
            "properties": {"sentence": {"type": "string", "maxLength": 600},
                           "evidence": {"type": "string", "maxLength": 300},
                           "corrected": {"type": "string", "maxLength": 600}}}}}}}


def enabled() -> bool:
    return os.environ.get("DOOR_REPLY_PROOF_ENABLED", "").strip() == "1"


def facts_text(lane: str, built: Any, *, record: Any = None, before: Any = None, base: Any = None,
               view: Any = None) -> str:
    """The facts of a finished build, as text. '' when there is nothing to read."""
    body = built if isinstance(built, str) else json.dumps(
        (built or {}).get("ops") if isinstance(built, Mapping) else built, ensure_ascii=False)
    if not body or body in ("null", "[]"):
        return ""
    out = [f"THE BUILD ({lane}):\n{body[:BUILD_CHARS]}"]
    if len(body) > BUILD_CHARS:
        out.append("(the build is longer than shown: do not call a part missing because it is not above)")
    if lane == "formula" and isinstance(base, Mapping):
        out.append("THE INDICATOR IT CHANGES:\n" + json.dumps(base, ensure_ascii=False)[:BUILD_CHARS])
    if isinstance(record, Mapping) and record:
        out.append("WHAT ITS RUN DREW ON THE CHART:\n" + json.dumps(record, ensure_ascii=False, default=str)[:4000])
    if isinstance(before, str) and before.strip() and isinstance(built, str):
        changed = edit_scope.script_changes(before, built, "js" if lane == "js" else "pine")
        old = edit_scope.parts_of(before, "js" if lane == "js" else "pine")
        lines = [f"- {c['part']} ({c['kind']}), before: {str((old.get(c['part']) or {}).get('text') or 'absent')[:300]}"
                 for c in changed[:12]]
        out.append("CHANGED SINCE THE VERSION BEFORE:\n" + ("\n".join(lines) or "nothing"))
    elif lane == "formula" and isinstance(view, Mapping):
        lines = [f"- {c['part']} ({c['kind']})" for c in edit_scope.formula_changes((built or {}).get("ops"), view)[:12]]
        if lines:
            out.append("CHANGED SINCE THE VERSION BEFORE:\n" + "\n".join(lines))
    return "\n\n".join(out)


_OTHER_DATA = re.compile(r"\"sym\"|request\.\w+\s*\(|\bbar\.(?:data|symbol|tf)\s*\(")
_TABLE = re.compile(r"\btable\.(?:new|cell)\b|\bbar\.(?:table|cell)\s*\(|\"set_table\"")


def worth_asking(built: Any, *, edit: bool, confirmed: bool) -> bool:
    """Could this build differ from what its writer believes? ``confirmed``: its run on the chart's bars found nothing
    wrong."""
    body = built if isinstance(built, str) else json.dumps(built, ensure_ascii=False, default=str)
    return bool(edit or not confirmed or _OTHER_DATA.search(body) or _TABLE.search(body))


def _flat(text: Any) -> str:
    return re.sub(r"\s+", " ", str(text or "")).strip()


def applied(reply: str, corrections: Any, facts: str) -> "tuple[str, List[Dict[str, str]]]":
    """``reply`` with each correction that holds, and those that did: the sentence is one of the reply's own whole
    sentences, and the evidence is in the facts."""
    from api.services import reply_claims, reply_voice
    sentences = [s.strip() for s in reply_voice.sentences(reply)]
    have, made = _flat(facts), []
    for c in corrections[:MAX_CORRECTIONS] if isinstance(corrections, list) else []:
        if not isinstance(c, Mapping):
            continue
        said, proof, better = str(c.get("sentence") or "").strip(), _flat(c.get("evidence")), _flat(c.get("corrected"))
        if said not in sentences or reply_claims.DOOR_LINE.search(said) or len(proof) < EVIDENCE_MIN or proof not in have:
            continue
        if better and better[-1] not in ".!?":
            better += "."
        if better == said:
            continue
        sentences[sentences.index(said)] = better
        made.append({"sentence": said, "corrected": better})
    return (" ".join(s for s in sentences if s), made) if made else (reply, [])


def corrections_for(reply: str, message: Any, facts: str, *, user_id: Any, cap_usd: float, calls: List[Dict[str, Any]],
         trace: Dict[str, Any]) -> Any:
    """The one call: the corrections the model proposes (`applied` holds them to the facts), or None when it was not
    made or not finished. Charged in the turn's ledger; what it took is on ``trace["reply_proof_call"]``."""
    from api.services.catalyst import cost_guard
    from api.services import definition_concierge as dc
    from api.services import definition_conversation as dconv
    market_date = dc._market_date()
    left = dconv.turn_seconds_left()
    if not dconv.another_call_fits() or (left is not None and left < MIN_LEFT_S):
        trace["reply_proof"] = "no-room"
        return None
    if not cost_guard.may_member_spend(market_date) or dc.spend_for(user_id, market_date) >= cap_usd:
        trace["reply_proof"] = "cap"
        return None
    from api.services.engine import _get_anthropic_client
    client = _get_anthropic_client()

    def send(**request: Any) -> Any:                    # each ask is bounded by what the turn has left THEN
        now = dconv.turn_seconds_left()
        bound = TIMEOUT_S if now is None else max(3.0, min(TIMEOUT_S, now - dconv.TURN_MARGIN_S))
        return client.with_options(max_retries=0, timeout=bound).messages.create(**request)
    effort = {"output_config": {"effort": EFFORT}} if dc.door_effort_kwargs() else {}
    asked = (f"THE MEMBER ASKED:\n{str(message)[:1500]}\n\nFACTS\n{facts}\n\nTHE REPLY TO CHECK:\n{reply}")
    started = time.monotonic()
    try:
        msg = door_call_shape.create(send, dict(model=dc.MODEL, max_tokens=MAX_TOKENS, system=SYSTEM, tools=[TOOL],
                                                tool_choice={"type": "tool", "name": TOOL_NAME},
                                                messages=[{"role": "user", "content": asked}], **effort),
                                     dconv.turn_seconds_left)
    finally:
        took = time.monotonic() - started
        dconv.note_call_seconds(took)
    usage = getattr(msg, "usage", None)
    ins, outs = int(getattr(usage, "input_tokens", 0) or 0), int(getattr(usage, "output_tokens", 0) or 0)
    spent = cost_guard.record(market_date, f"concierge:{user_id}", dc.MODEL, ins, outs)
    dc._record_spend(user_id, market_date, spent)
    calls.append({"input_tokens": ins, "output_tokens": outs, "cache_read_tokens": 0, "cache_creation_tokens": 0,
                  "usd": round(spent, 6), "reply_proof": True})
    trace["reply_proof_call"] = {"seconds": round(took, 2), "usd": round(spent, 6), "input": ins, "output": outs}
    if capped_call.is_cut(msg):                         # half a list of corrections is none
        trace["reply_proof"] = "cut"
        return None
    got = next((getattr(b, "input", None) for b in (getattr(msg, "content", None) or [])
                if getattr(b, "type", None) == "tool_use" and getattr(b, "name", None) == TOOL_NAME), None)
    return got.get("corrections") if isinstance(got, Mapping) else None


def confirmed(result: Mapping[str, Any], lane: str, built: Any, message: Any, chart: Any, view: Any,
              working: Any) -> bool:
    """Did the build's own run on the chart's bars come back clean? (A formula's run is the one its gate made, kept.)"""
    if lane != "formula":
        v = result.get("verified")
        return isinstance(v, Mapping) and v.get("ok") is True
    from api.services import door_self_verify
    return door_self_verify.verify_formula(built, message, chart, view, working=working).ok


def proofread(result: Any, message: Any, *, view: Any = None, working: Any = None, script: Any = None, user_id: Any,
              cap_usd: float, calls: List[Dict[str, Any]], trace: Optional[Dict[str, Any]] = None,
              cancelled: Any = None, chart: Any = None) -> Any:
    """The answer, its reply corrected where the finished build contradicts it. A NEW result, or the one given."""
    trace = trace if isinstance(trace, dict) else {}
    try:
        if not enabled() or not calls or not isinstance(result, Mapping) or result.get("ok") is not True or (
                cancelled is not None and cancelled.is_set()):
            return result
        reply = result.get("reply")
        if not isinstance(reply, str) or not reply.strip():
            return result
        from api.services import reply_voice_truth
        lane, built, base = reply_voice_truth.built_of(result, view, working)
        if lane is None:
            return result
        prior = script.get("source") if isinstance(script, Mapping) else None
        edit = bool(prior) or (lane == "formula" and bool(edit_scope.formula_changes((built or {}).get("ops"), view)))
        if not worth_asking(built, edit=edit, confirmed=confirmed(result, lane, built, message, chart, view, working)):
            trace["reply_proof"] = "settled"
            return result
        facts = facts_text(lane, built, record=trace.get("run_record"), base=base, view=view,
                           before=prior)
        if not facts:
            return result
        said, made = applied(reply, corrections_for(reply, message, facts, user_id=user_id, cap_usd=cap_usd, calls=calls,
                                                    trace=trace), facts)
        trace.setdefault("reply_proof", {"corrected": len(made)})
        if not made or not said.strip():
            return result
        out = {**result, "reply": said}
        if isinstance(result.get("envelope"), Mapping) and "reply" in result["envelope"]:
            out["envelope"] = {**result["envelope"], "reply": said}
        return out
    except Exception as exc:                            # noqa: BLE001 -- the reply ships as it was written
        logger.warning("[converse] the reply proofread failed: %s", type(exc).__name__)
        trace["reply_proof"] = "failed"
        return result
