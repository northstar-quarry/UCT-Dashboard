"""HOW LONG EACH MODEL CALL OF A DOOR TURN REALLY TOOK, IN PRODUCTION (2026-12-12, coordinator ruling).

The door's time rules (the 30 s box, `definition_conversation.CALL_SECONDS`) were set from a local rig. Production's usage line
said tokens and never seconds, and said nothing at all of a call that was cut, so nobody could tell what members wait for.

One row for every request actually sent, in order: first calls, repairs, re-asks, the picture's plan and compare, the reply call,
and the ones that were cut. `timed` wraps the one function they all pass through (`door_call_shape.create`). The rows are
`usage.call_times`, beside `usage.per_call`: that list is what was BILLED, and one billed row can hold a call and its re-ask.

⛔ CODES AND NUMBERS ONLY: the tool's own name, seconds, tokens, why it ended. Never a word of the request or the answer."""
from __future__ import annotations

import contextvars
import logging
import time
from typing import Any, Callable, Dict, List, Optional

from api.services import door_cache, door_speed

logger = logging.getLogger(__name__)

_ROWS: "contextvars.ContextVar[Optional[List[Dict[str, Any]]]]" = contextvars.ContextVar("door_call_times", default=None)
#: when the streamed call being made had its first event (`time.monotonic()`), and that it was streamed at all
_FIRST_EVENT: "contextvars.ContextVar[Optional[float]]" = contextvars.ContextVar("door_first_event", default=None)
_STREAMED: "contextvars.ContextVar[bool]" = contextvars.ContextVar("door_streamed", default=False)
MAX_ROWS = 24


def open_turn(rows: Optional[List[Dict[str, Any]]]) -> None:
    """This thread's turn writes its rows into ``rows`` (None: nowhere)."""
    _ROWS.set(rows)


def streaming() -> None:
    """The call being made is streamed (`definition_conversation._door_create_once`)."""
    _STREAMED.set(True)


def first_event() -> None:
    """The first event of the streamed call has arrived. Later ones change nothing."""
    if _FIRST_EVENT.get() is None:
        _FIRST_EVENT.set(time.monotonic())


def _tool(request: Dict[str, Any]) -> str:
    tools = request.get("tools") or []
    return str((tools[0] or {}).get("name") or "?")[:40] if tools else "reply"


def _why(exc: BaseException) -> str:
    """Why a call ended with no answer: ``box`` (its own time box), ``turn`` (the turn's end), else the error's class."""
    from api.services import definition_conversation as dconv
    if type(exc).__name__ == "APITimeoutError" and _STREAMED.get():
        if dconv._CALL_CAP_FIRED.get():
            return "box"
        if dconv._TURN_BOUND_CALL.get():
            return "turn"
    return type(exc).__name__[:40]


def timed(call: Callable[..., Any]) -> Callable[..., Any]:
    """``call``, leaving one row for every request it sends. The answer, or the error, is the caller's, untouched."""
    def send(**request: Any) -> Any:
        rows = _ROWS.get()
        if rows is None:
            return call(**request)
        _FIRST_EVENT.set(None)
        _STREAMED.set(False)
        started = time.monotonic()
        msg, failed = None, None
        try:
            msg = call(**request)
            return msg
        except BaseException as exc:
            failed = exc
            raise
        finally:
            try:
                took, first = time.monotonic() - started, _FIRST_EVENT.get()
                usage = getattr(msg, "usage", None)
                count = lambda name: int(getattr(usage, name, 0) or 0)                    # noqa: E731
                if len(rows) < MAX_ROWS:
                    rows.append({"tool": _tool(request), "s": round(took, 1),
                                 "first_s": round(first - started, 1) if first is not None else None,
                                 "out": count("output_tokens"), "cache_read": count("cache_read_input_tokens"),
                                 "cache_new": count("cache_creation_input_tokens"), "cut": failed is not None,
                                 "end": _why(failed) if failed is not None else str(getattr(msg, "stop_reason", None) or "?")[:24],
                                 # (2026-12-12) the speed the API reports it ran at (`usage.speed`), None when it says none
                                 "speed": door_speed.used(msg)})
                    # (2026-12-22) the tokens written for the 1-hour lifetime, on a row only when there were some
                    hour = door_cache.written_1h(usage)
                    if hour:
                        rows[-1]["cache_1h"] = hour
            except Exception:                          # noqa: BLE001 -- a measurement never breaks a turn
                logger.debug("[door-call-times] failed", exc_info=True)
    return send
