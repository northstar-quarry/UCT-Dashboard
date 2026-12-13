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
_PROBLEMS = (("empty", "source is empty"), ("empty", "no script was written"), ("too-long", " is longer than "), ("too-long", " characters; the most is "),
             ("no-indicator-call", "never calls indicator"), ("forbidden-call", "the sandbox does not have"), ("reads-ahead", " AHEAD"),
             ("past-of-this-bar", "a value worked out on THIS bar"), ("break-includes-this-bar", "a window that INCLUDES this bar"),
             ("unknown-data", "not a UCT data read"), ("undeclared-data", "without listing it in data"),
             ("symbols", "symbols lists "), ("undeclared-symbol", "without listing it in symbols"), ("timeframe-too-low", "which is not above this chart"),
             ("timeframes", "timeframes lists "), ("undeclared-timeframe", "without listing it in timeframes"), ("fund-financials", "holds no company filings"),
             # what running it said (`program_check`): a program that throws had no code of its own (picture N02, 3 of 3)
             ("throws", "stops with an error when UCT runs it"), ("output-breaks", "an output breaks when UCT runs it"),
             ("draws-nothing", "draws nothing when UCT runs"), ("draws-nothing", "no number on any of UCT's"), ("draws-nothing", "it shows nothing"),
             ("cut-off", "output limit"), ("cut-off", "stopped at"), ("cut-off", "the script was cut off"),
             ("version", "//@version"), ("wrong-declaration", "the script must declare"), ("unknown-function", "which the script never defines"),
             ("outer-reassignment", "declared outside it"), ("brackets", "its brackets do not match"), ("does-not-compile", "does not compile"),
             ("no-tool-call", "no tool"), ("no-tool-call", "emit_"),
             # (2026-12-13, live check LC11) a table-only program with no declared output: logged as `other` until now
             ("no-output", "declares no output"))


def problem_code(problem: Any) -> str:
    """The code of a shape problem's text: one of `_PROBLEMS`, ``other``, or ``none`` when no text was kept."""
    if not isinstance(problem, str) or not problem:
        return "none"
    return next((code for code, words in _PROBLEMS if words in problem), "other")


def came_back(lane: str, answer: Any, problem: Any, schema: Any) -> None:
    """(2026-12-12, the owner's table) WHAT A REFUSED SCRIPT ANSWER HELD: the problem's code and each field the model sent, with
    its length. Live, two answers too short to hold a program were refused and nothing said so. Field names are the tool's own
    (any other key is counted, never named); never a value. Never raises."""
    try:
        known = list((schema or {}).get("properties") or {})
        got = answer if isinstance(answer, Mapping) else {}
        size = lambda v: len(v) if isinstance(v, (str, list, dict)) else 1                # noqa: E731
        fields = [f"{k}:{size(got[k])}" for k in known if k in got]
        missing = [k for k in known if k not in got]
        logger.info("[converse:%s] a script answer was refused: %s | came back %s | left out %s | unknown keys %d%s", lane,
                    problem_code(problem), ",".join(fields) or "nothing", ",".join(missing) or "-",
                    sum(1 for k in got if k not in known), "" if isinstance(answer, Mapping) else " | no tool answer")
    except Exception:                                  # noqa: BLE001 -- a log line never breaks a turn
        logger.debug("[door-repair-log] failed", exc_info=True)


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
