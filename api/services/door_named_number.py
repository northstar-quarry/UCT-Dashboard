"""(2026-12-23, rig idea challenge-X050, two arms) A NUMBER THE MEMBER NAMED, FIXED IN THE SCRIPT, GETS ONE REPAIR.

The lint `door_lints.hardcoded_asked` finds a number the member named ("distance from the 52 week high") written as a
bare number where the build computes, with no setting holding it. Its repair (`door_lints.HARDCODED_ASKED_REPAIR`) rides
the turn's one self-check repair, and that repair is started only inside the hint budget and only while a call of the
lane's two is left. On the rig both samples that carried the finding had spent their second call on a shape repair, so
the build shipped unrepaired, with the door's plain sentence ("the number 52 you named is fixed in the script, not a
setting") beside the writer's own "every length can be changed in the settings". Graders marked both.

What this module gives the JavaScript lane (`script_js_conversation.js_turn`):

* `repairs`: the finding stands and no self-check repair was sent this turn: ONE repair call, which may be the one call
  past the lane's two (as a late shape failure may have), while it ends inside the member's budget. Its note names
  this finding alone.
* `keeps_repair`: the repair is kept only when the finding is gone AND the run is unchanged at the new setting's default
  (the same record: each output's defined and distinct values and fires, the drawings' count and blanks, the newest
  values). Otherwise the draft ships, with its one plain sentence, as before.
* `without_false_claim`: while a fixed-length finding stands in the shipped build (this one, or `hardcoded-length`), a
  writer's sentence claiming EVERY / ALL lengths, numbers, lookbacks or periods are settings is taken out: that one
  sentence only (`_EVERY` with `_SETTING`), never the door's own lines, never the whole reply.

Kill switch: ``DOOR_NAMED_NUMBER_REPAIR=off`` (all three off). Route tags (`definition_conversation.JS_STEP_FLAGS`):
``named_number_repair`` (the repair was sent), ``named_number_kept_draft`` (it came back unkept: the draft shipped),
``named_number_claim_cut`` (a false "every length is a setting" sentence was taken out), ``named_number_with_shape``
(the repair rode a shape repair's call: `with_shape_repair`, the path the stored turns take). Nothing here raises.
"""
from __future__ import annotations

import os
import re
from typing import Any, Dict, List, Mapping, Optional, Sequence

ENV = "DOOR_NAMED_NUMBER_REPAIR"
CODE = "hardcoded-asked"
#: the findings that say a length is fixed in the script: either makes "every length is a setting" false
FIXED_CODES = (CODE, "hardcoded-length")

#: what the repair adds to the lint's own repair: the outputs must not move at the default
KEEP_NOTE = ("At the new setting's default every output must read exactly as it does now: the same values on every bar. "
             "Say in the reply which setting now holds it.")

#: ⭐ A SENTENCE THAT CLAIMS EVERY LENGTH IS A SETTING: "every length", "all lengths", "all the lookbacks", "each period"
#: (up to two words between: "every average length"), in a sentence that says they are settings ("settings",
#: "adjustable", "can be changed"). ⛔ Not "every threshold" or "every colour" alone: those the finding does not touch;
#: and not "all three lengths" or "all these numbers": those point at lengths the reply listed, which may all be settings.
_EVERY = re.compile(r"(?i)\b(?:every|all(?: the| of the)?|each)\s+"
                    r"(?:(?!(?:these|those|two|three|four|five|six|seven|eight|nine|ten|\d+)\b)[a-z-]+\s+){0,2}?"
                    r"(?:lengths?|numbers?|lookbacks?|periods?)\b")
_SETTING = re.compile(r"(?i)\bsettings?\b|\badjustable\b|\bchangeable\b|\beditable\b|"
                      r"\bcan (?:all )?be (?:changed|set|adjusted|edited)\b|\byou can (?:change|set|adjust)\b")
#: the door's own lines, never cut
_DOOR_LINE = re.compile(r"^(?:UCT['’]s (?:check|data)|On this chart|On the (?:last|newest)|Not included|Checked on|A choice for you)")
#: where one sentence ends: after a full stop, ! or ? that a space follows (a decimal point has none)
_ENDS = re.compile(r"(?<=[.!?])(\s+)")


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def _codes(findings: Any) -> List[str]:
    try:
        return [getattr(f, "code", None) for f in findings or ()]
    except Exception:                                  # noqa: BLE001
        return []


def named(findings: Any) -> List[Any]:
    """The named-number findings among ``findings`` ([] when switched off)."""
    try:
        return [f for f in findings or () if getattr(f, "code", None) == CODE] if on() else []
    except Exception:                                  # noqa: BLE001
        return []


def repairs(findings: Any, already_repaired: bool, fits: bool) -> bool:
    """Is ONE named-number repair sent now: the finding stands, no self-check repair was sent this turn, and the call
    ends inside the member's budget (``fits``, the caller's measure)? Never raises."""
    return bool(named(findings)) and not already_repaired and bool(fits)


def with_shape_repair(note: str, source: Any, message: Any, trace: Optional[Dict[str, Any]] = None) -> str:
    """(2026-12-24, rig drives of this repair: its call ran in 0 of 8 samples) THE SHAPE REPAIR CARRIES IT. On every stored
    turn where the finding stood at ship with two calls spent, the FIRST draft already wrote the named number bare and
    was refused for its shape; the shape repair named only the shape, the second draft kept the bare number, and the
    turn had used 52 to 84 s of the member's 60, so the call past the two never fit. The finding is a lint of the code
    alone (`door_lints.lints`, the member's words of this turn), so it is read on the refused draft and its repair rides
    the shape repair's own call (`door_repair_choice.with_self_check`): no further call. ``note`` unchanged when the
    draft has no such number, when switched off, and on any failure."""
    try:
        if not on() or not isinstance(source, str):
            return note
        from api.services import door_lints, door_repair_choice, door_self_verify
        found = [x for x in door_lints.lints("js", source, message) if x.code == CODE]
        if not found:
            return note
        also = door_self_verify.repair_note({}, [door_self_verify.Finding(CODE, "", found[0].sentence)], "js")
        if isinstance(trace, dict):
            trace["named_number_with_shape"] = True
        return door_repair_choice.with_self_check(note, also)
    except Exception:                                  # noqa: BLE001 -- the shape repair goes as it was
        return note


def repair_note(facts: Mapping[str, Any], findings: Sequence[Any], lane: str = "js") -> str:
    """The self-check's repair note for the named-number findings alone, and the rule that the run must not move."""
    from api.services import door_self_verify
    return f"{door_self_verify.repair_note(facts, named(findings), lane)} {KEEP_NOTE}"


def _same_run(a: Any, b: Any) -> bool:
    """Do two runs read the same: each output's type, defined and distinct values and fires, the drawings' count, kinds
    and blanks, and the newest values?"""
    def summary(v: Any) -> Any:
        rec = getattr(v, "record", None) or {}
        outs = rec.get("outputs") if isinstance(rec, Mapping) else None
        draw = rec.get("drawings") if isinstance(rec, Mapping) else None
        facts = getattr(v, "facts", None) or {}
        rows = sorted((str(o.get("type")), o.get("finite"), o.get("distinct"), o.get("fired"), tuple(o.get("recent") or ()))
                      for o in (outs or {}).values() if isinstance(o, Mapping))
        drawn = ({k: draw.get(k) for k in ("count", "kinds", "blank", "live", "ops")} if isinstance(draw, Mapping) else None)
        last = sorted(round(float(x.get("value")), 6) for x in facts.get("last_values") or ()
                      if isinstance(x, Mapping) and isinstance(x.get("value"), (int, float)))
        return rows, repr(drawn), last
    return bool(getattr(a, "ran", False) and getattr(b, "ran", False)) and summary(a) == summary(b)


def keeps_repair(draft: Any, repaired: Any) -> bool:
    """Is the repaired build kept: the finding gone from it, and its run the same as the draft's at the default?"""
    try:
        return CODE not in _codes(getattr(repaired, "findings", None)) and _same_run(draft, repaired)
    except Exception:                                  # noqa: BLE001
        return False


def without_false_claim(said: Any, verdict: Any, trace: Optional[Dict[str, Any]] = None) -> Any:
    """``said`` without a sentence that claims every length is a setting (`_EVERY` with `_SETTING`), while the shipped build still carries
    a fixed-length finding (`FIXED_CODES`). Unchanged otherwise, when switched off, and when nothing else would stay."""
    try:
        if not on() or not isinstance(said, str) or not any(c in FIXED_CODES for c in _codes(getattr(verdict, "findings", None))):
            return said
        bits = _ENDS.split(said)                       # sentence, space, sentence, ...: each keeps the space after it
        parts = [bits[i] + (bits[i + 1] if i + 1 < len(bits) else "") for i in range(0, len(bits), 2)]
        kept = [p for p in parts if _DOOR_LINE.match(p.strip()) or not (_EVERY.search(p) and _SETTING.search(p))]
        if len(kept) == len(parts) or not "".join(kept).strip():
            return said
        if isinstance(trace, dict):
            trace["named_number_claim_cut"] = True
        return re.sub(r"[ \t]{2,}", " ", "".join(kept)).strip()
    except Exception:                                  # noqa: BLE001 -- the reply stands as written
        return said
