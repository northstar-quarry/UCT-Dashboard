"""(2026-12-12, fix lane G, gate audit on Opus 5.5) WHY A SCRIPT LANE CALLED THE MODEL AGAIN, in the log and the trace.

The formula lane logs the gate of every repair; the Pine and JavaScript lanes did not, so 19 of the 46 repair calls of two
canary arms could not be judged. Every script repair sends its reason back as a refused tool result: this reads it at
the ONE place the next call is made, so a repair added later is logged too.

⛔ CODES ONLY. The repair's text quotes the member's words and the program: only its leading `[lane:tag]` is kept, and the
trace keys set since the last call (with their lists of finding codes). Changes nothing the door decides. Never raises."""
from __future__ import annotations

import logging
import re
from typing import Any, Dict, List, Mapping

logger = logging.getLogger(__name__)

_TAG = re.compile(r"\s*\[([a-z]+:[a-z][a-z-]*)\]")
_CODE = re.compile(r"[a-z][a-z0-9:_-]{0,60}$")
#: set on every script turn, whatever happened: never a reason
_NOT_A_REASON = frozenset({"repairs", "verify_ms", "verify_skipped", "verify_findings", "calls", "chars", "round"})


def _tag(messages: Any) -> str:
    """The leading tag of the refused tool result the next call answers, or ``untagged``."""
    last = messages[-1] if isinstance(messages, list) and messages else None
    for block in (last.get("content") if isinstance(last, Mapping) else None) or []:
        if isinstance(block, Mapping) and block.get("is_error") and isinstance(block.get("content"), str):
            m = _TAG.match(block["content"])
            return m.group(1) if m else "untagged"
    return "untagged"


def _codes(value: Any) -> List[str]:
    return [v for v in value if isinstance(v, str) and _CODE.match(v)][:6] if isinstance(value, list) else []


def note(lane: str, attempt: int, messages: Any, trace: Any, seen: Dict[str, int]) -> None:
    """Called before every model call of a script lane; says why, for every call after the first. ``seen`` is the turn's
    own memory of the trace keys already there."""
    try:
        keys = {k: v for k, v in (trace or {}).items() if k not in _NOT_A_REASON and v not in (None, False)}
        new = sorted(k for k in keys if k not in seen)
        seen.update({k: attempt for k in keys})
        if attempt <= 1:
            return
        why = [k + (":" + "+".join(c) if (c := _codes(keys[k])) else "") for k in new]
        entry = {"attempt": attempt, "tag": _tag(messages), "why": why}
        if isinstance(trace, dict):
            trace.setdefault("repairs", []).append(entry)
        logger.info("[converse:%s] repair call %d: %s %s", lane, attempt, entry["tag"], ",".join(why) or "-")
    except Exception:                                  # noqa: BLE001 -- a log line never breaks a turn
        logger.debug("[door-repair-log] failed", exc_info=True)


#: what a script was turned down for, as a code: the problem's own text can quote the program or the member, so it is
#: matched here against the words the checks are written in and never kept
_PROBLEMS = (("empty", "source is empty"), ("too-long", " is longer than "), ("no-indicator-call", "never calls indicator"),
             ("forbidden-call", "the sandbox does not have"), ("reads-ahead", " AHEAD"), ("unknown-data", "not a UCT data read"),
             ("undeclared-data", "without listing it in data"), ("cut-off", "output limit"), ("cut-off", "stopped at"),
             ("version", "//@version"), ("no-tool-call", "no tool"), ("no-tool-call", "emit_"))


def problem_code(problem: Any) -> str:
    """The code of a shape problem's text: one of `_PROBLEMS`, ``other``, or ``none`` when no text was kept."""
    if not isinstance(problem, str) or not problem:
        return "none"
    return next((code for code, words in _PROBLEMS if words in problem), "other")


def refused(lane: str, gate: str, trace: Any) -> None:
    """(2026-12-12, coordinator) A script turned down FOR GOOD, with no repair after it: the gate, the problem's code and the
    checks that spoke, in the log and the trace. No member text, no program text. Never raises."""
    try:
        keys = {k: v for k, v in (trace or {}).items() if k not in _NOT_A_REASON and k != "shape" and v not in (None, False)}
        entry = {"gate": gate, "code": problem_code((trace or {}).get("shape")),
                 "checks": [k + (":" + "+".join(c) if (c := _codes(keys[k])) else "") for k in sorted(keys)]}
        if isinstance(trace, dict):
            trace["refused"] = entry
        logger.info("[converse:%s] script refused for good: %s %s %s", lane, gate, entry["code"], ",".join(entry["checks"]) or "-")
    except Exception:                                  # noqa: BLE001 -- a log line never breaks a turn
        logger.debug("[door-repair-log] failed", exc_info=True)
