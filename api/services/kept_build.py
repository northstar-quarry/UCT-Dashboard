"""⭐⭐ (2026-12-12) A FINISHED BUILD IS NEVER LOST TO A LATER CALL (coordinator ruling; shared by every lane, text or picture).

The Opus 5.5 picture arms lost builds the door already had: a program that ran was sent back for a better one, the call
making it ran out the turn, and the member read "I ran out of time" (R04: 3 of 3 runs). The lanes' own `fallback` ships
the first program when the LANE gets to end; nothing covered a turn cut at its ceiling, nor a repair made with no
fallback set, nor a build finished in one lane before another lane's call.

* Each lane HOLDS its whole answer here the moment its build passes every gate that can refuse it (`hold`), before any
  optional repair, second indicator or check on the chart. A later hold replaces an earlier one of the same turn.
* A build whose run on the chart's own bars FAILED is let go (`let_go`): the member never gets one that does not run.
* The turn's end (`definition_conversation._bounded_turn`) asks `answer`: a turn cut at its ceiling, or one whose last
  call failed for a reason that says nothing about the build (`FAILED_GATES`), is answered with the held build. An answer
  that built something, asked something or declined stands as it is.

Per turn: the box is a plain dict the turn's thread and its waiter share (`open_turn`). Never raises into a lane."""
from __future__ import annotations

import contextvars
import logging
import threading
from typing import Any, Callable, Dict, Mapping, Optional

logger = logging.getLogger(__name__)

_BOX: "contextvars.ContextVar[Optional[Dict[str, Any]]]" = contextvars.ContextVar("door_kept_build", default=None)
_LOCK = threading.Lock()

#: the ends of a turn that say nothing about the build it already had: no time, no answer, a malformed LATER answer, the
#: day's spend, the door's own error. Never a ruling on the request (an unserved symbol, data nobody holds, a decline).
FAILED_GATES = frozenset({"internal:timeout", "internal:error", "model:transport", "model:no-tool", "envelope:schema",
                          "model:js-shape", "converse:js-rounds", "script:shape", "script:rounds",
                          "cost:global", "cost:user"})
#: what a run on the chart's bars that FAILED says (`door_self_verify`'s finding codes)
DOES_NOT_RUN = frozenset({"runtime-error", "chart-refuses"})


def open_turn(box: Optional[Dict[str, Any]]) -> None:
    """This thread's turn holds its builds in ``box`` (None: holds nothing)."""
    _BOX.set(box)


def hold(make: Callable[[], Any], lane: str) -> None:
    """Hold the whole answer ``make()`` returns. A lane's held answer is the one it would ship with no further call."""
    box = _BOX.get()
    if box is None or box.get("closed"):
        return
    try:
        built = make()
        if isinstance(built, Mapping) and built.get("ok"):
            with _LOCK:
                if not box.get("closed"):
                    box["kept"] = (dict(built), lane)
    except Exception:                              # noqa: BLE001 -- nothing held; the turn goes on
        logger.exception("[converse] a finished build could not be held (%s)", lane)


def let_go(lane: str) -> None:
    """This lane's held build does not run on the chart (another lane's stands)."""
    box = _BOX.get()
    if box is not None:
        with _LOCK:
            if (box.get("kept") or (None, None))[1] == lane:
                box.pop("kept", None)


def restored(trace: Dict[str, Any], key: str, make: Callable[[], Any]) -> Any:
    """``make()`` with the turn's ``trace`` (and its ``trace[key]``) left as they were: a held answer is written by the
    lane's own `ship`, whose trace entries belong to the answer the member actually gets."""
    parts = [trace] + ([trace[key]] if isinstance(trace.get(key), dict) else [])
    before = [dict(p) for p in parts]
    try:
        return make()
    finally:
        for live, was in zip(parts, before):
            for k in [k for k in live if k not in was]:
                live.pop(k, None)
            live.update(was)


def does_not_run(verdict: Any) -> bool:
    """Did this run on the chart's own bars (`door_self_verify.Verdict`) fail outright?"""
    return any(getattr(f, "code", None) in DOES_NOT_RUN for f in getattr(verdict, "findings", None) or [])


def answer(result: Any, box: Optional[Dict[str, Any]], trace: Optional[Dict[str, Any]] = None) -> Any:
    """``result``, or the held build when the turn was cut (None) or its last call failed (`FAILED_GATES`). The box is
    closed: a thread still running past the ceiling holds nothing more."""
    if box is None:
        return result
    with _LOCK:
        box["closed"] = True
        kept = box.get("kept")
    failed = result is None or (isinstance(result, Mapping) and not result.get("ok")
                                and result.get("gate") in FAILED_GATES)
    if not failed or kept is None:
        return result
    built, lane = kept
    after = "ceiling" if result is None else str(result.get("gate"))
    logger.info("[converse] a finished %s build was kept after %s", lane, after)
    if trace is not None:
        trace["kept_build"] = {"lane": lane, "after": after}
    return built
