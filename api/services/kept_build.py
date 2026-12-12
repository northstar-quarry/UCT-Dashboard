"""⭐⭐ (2026-12-12) A FINISHED BUILD IS NEVER LOST TO A LATER CALL (coordinator ruling; shared by every lane, text or picture).

The Opus 5.5 picture arms lost builds the door already had: a program that ran was sent back for a better one, the call
making it ran out the turn, and the member read "I ran out of time" (R04: 3 of 3 runs). The lanes' own `fallback` ships
the first program when the LANE gets to end; nothing covered a turn cut at its ceiling, nor a repair made with no
fallback set, nor a build finished in one lane before another lane's call.

* Each lane HOLDS its whole answer here once its build passed every gate that can refuse it AND its check on the chart's
  own bars was made (`hold`), before any optional repair or second indicator. A build that failed on those bars
  (`does_not_run`) is never held, so it never replaces one that ran either; the newest held build is the one answered.
* A repair that will be COMPARED with the build it repairs waits until the choice is made (`judge`, `settle`).
* A build that leaves out something asked is held again with the line that says so (`hold_again`): a stand-in, a second
  indicator still being written, a part of a picture not drawn yet.
* The turn's end (`definition_conversation._bounded_turn`) asks `answer`: a turn cut at its ceiling, or one whose last
  call failed for a reason that says nothing about the build (`FAILED_GATES`), is answered with the held build. An answer
  that built something, asked something or declined stands as it is.

Per turn: the box is a plain dict the turn's thread and its waiter share (`open_turn`). Never raises into a lane."""
from __future__ import annotations

import contextvars
import logging
import os
import threading
from typing import Any, Callable, Dict, Mapping, Optional

logger = logging.getLogger(__name__)

_BOX: "contextvars.ContextVar[Optional[Dict[str, Any]]]" = contextvars.ContextVar("door_kept_build", default=None)
_LOCK = threading.Lock()
SWITCH = "DOOR_KEEP_BUILD"

#: the ends of a turn that say nothing about the build it already had: no time, no answer, a malformed LATER answer, the
#: day's spend, the door's own error. Never a ruling on the request (an unserved symbol, data nobody holds, a decline).
FAILED_GATES = frozenset({"internal:timeout", "internal:error", "model:transport", "model:no-tool", "envelope:schema",
                          "model:js-shape", "converse:js-rounds", "script:shape", "script:rounds",
                          "envelope:formula-size", "resolve:expansion-size",
                          "model:unavailable", "cost:global", "cost:user"})
#: what a run on the chart's bars that FAILED says (`door_self_verify`'s finding codes)
DOES_NOT_RUN = frozenset({"runtime-error", "chart-refuses"})


def open_turn(box: Optional[Dict[str, Any]]) -> None:
    """This thread's turn holds its builds in ``box`` (None: holds nothing)."""
    _BOX.set(box)


def enabled() -> bool:
    """On unless `DOOR_KEEP_BUILD` is "0" (the switch back to answering a cut turn with its timeout)."""
    return os.environ.get(SWITCH, "").strip() != "0"


def held() -> bool:
    """Has this turn a finished build in hand: what the member gets if every later call fails?"""
    box = _BOX.get()
    return box is not None and not box.get("closed") and box.get("kept") is not None and enabled()


def hold(make: Callable[[], Any], lane: str, checked: Any) -> None:
    """Hold the whole answer ``make()`` returns: the one the lane would ship with no further call. ``checked`` is the
    build's own check on the chart's bars (`door_self_verify.Verdict`)."""
    box = _BOX.get()
    if box is None or box.get("closed") or does_not_run(checked) or not enabled():
        return
    try:
        built = make()
        if isinstance(built, Mapping) and built.get("ok"):
            with _LOCK:
                if not box.get("closed"):
                    box["pending" if box.get("judging") else "kept"] = (dict(built), lane)
    except Exception:                              # noqa: BLE001 -- nothing held; the turn goes on
        logger.exception("[converse] a finished build could not be held (%s)", lane)


def hold_again(built: Mapping[str, Any], lane: str) -> None:
    """The same lane's held build with its reply rewritten; nothing when that lane holds none."""
    box = _BOX.get()
    if box is None:
        return
    with _LOCK:
        if not box.get("closed") and (box.get("kept") or (None, None))[1] == lane:
            box["kept"] = (dict(built), lane)


def judge() -> None:
    """A repair is about to be written and then compared with the held build: until `settle`, what it holds waits, so a
    turn cut before the choice is answered with the build the choice was about, never with one nobody judged."""
    box = _BOX.get()
    if box is not None:
        with _LOCK:
            box["judging"] = True
            box.pop("pending", None)


def settle(repaired: bool) -> None:
    """The choice was made: the repair's build is the held one, or the first still is."""
    box = _BOX.get()
    if box is not None:
        with _LOCK:
            waiting = box.pop("pending", None)
            box.pop("judging", None)
            if repaired and waiting is not None and not box.get("closed"):
                box["kept"] = waiting


def close(box: Optional[Dict[str, Any]]) -> None:
    """The turn is over for the member: its thread may run on, and holds nothing more."""
    if box is not None:
        with _LOCK:
            box["closed"] = True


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
    close(box)
    with _LOCK:
        kept = box.get("kept") or box.get("pending")      # (a build not yet judged beats none at all)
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
