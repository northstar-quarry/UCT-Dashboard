"""WHAT STARTED A TURN'S SELF-CHECK REPAIR, AND WHETHER ITS PROGRAM WAS KEPT (2026-12-25, speed census).

A repair round costs a whole second writer call. The turn's usage said only that one happened (`js:verify_repaired`), so
the commonest causes could not be counted. This reads the turn's trace and names, for its usage (`usage["repair"]`):

* ``lane``: the lane that repaired ("js", or "script" for Pine);
* ``by``: the step that started the round (``self_check`` for the check's findings, ``in_view``, ``short_line``,
  ``spec``, ``followup_kept``);
* ``codes``: the finding codes that started it (closed code names, never a word of the program or the ask);
* ``kept``: ``repair`` when the repaired program shipped, ``original`` when the draft did (JavaScript lane only), and
  ``original_why``: ``worse`` (`door_repair_choice.repair_is_worse`), ``crowded_marks`` (`door_crowded_marks.keep_draft`)
  or ``repair_failed`` (the repair came back with no program the turn could ship);
* ``reply_fidelity_codes``: the draft's findings that rode a reply-fidelity repair (`door_repair_choice.with_self_check`).

Counts only: nothing here changes what a turn does.
"""
from __future__ import annotations

import re
from typing import Any, Dict, List, Mapping, Optional

#: a code as the checks name them ("lines-one-bar-long", "runtime-error", "spec:missing_output")
_CODE_RX = re.compile(r"^[a-z0-9][a-z0-9:_.\-]{0,47}$")
CODES_MAX = 12
#: the trace key the JavaScript lane's `ship` writes when a self-check repair round was sent ("repair" | "original")
KEPT_KEY = "verify_kept"
WHY = (("verify_repair_worse", "worse"), ("crowded_marks_lost", "crowded_marks"))


def _codes(value: Any) -> List[str]:
    out: List[str] = []
    for c in value if isinstance(value, (list, tuple)) else []:
        if isinstance(c, str) and _CODE_RX.match(c) and c not in out:
            out.append(c)
    return out[:CODES_MAX]


def _started_by(lane: Mapping[str, Any]) -> Optional[str]:
    if isinstance(lane.get("verify_repaired"), (list, tuple)):
        return "self_check"
    if isinstance(lane.get("in_view_repaired"), (list, tuple)):
        return "in_view"
    if lane.get("short_line_repaired"):
        return "short_line"
    if lane.get("spec_repair"):
        return "spec"
    if lane.get(KEPT_KEY):
        return "followup_kept"
    return None


def said(trace: Any) -> Optional[Dict[str, Any]]:
    """The turn's repair record for its usage, or None when no self-check repair round (and no reply-fidelity repair
    carrying the check's findings) was sent. Never raises."""
    try:
        for name in ("js", "script"):
            lane = trace.get(name) if isinstance(trace, Mapping) else None
            if not isinstance(lane, Mapping):
                continue
            out: Dict[str, Any] = {}
            by = _started_by(lane)
            if by:
                codes = _codes(lane.get("verify_repaired")) or _codes(lane.get("in_view_repaired"))
                if by == "short_line":
                    codes = codes or ["lines-one-bar-long"]
                out.update({"lane": name, "by": by, "codes": codes})
                kept = lane.get(KEPT_KEY)
                if kept in ("repair", "original"):
                    out["kept"] = kept
                if kept == "original":
                    out["original_why"] = next((why for key, why in WHY if lane.get(key)), "repair_failed")
            rf = _codes(lane.get("reply_fidelity_with_verify"))
            if rf:
                out.setdefault("lane", name)
                out["reply_fidelity_codes"] = rf
            if out:
                return out
        return None
    except Exception:                                # noqa: BLE001 -- a count never fails a turn
        return None
