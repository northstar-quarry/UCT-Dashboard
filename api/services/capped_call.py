# -*- coding: utf-8 -*-
"""A MODEL CALL THAT RAN OUT ITS TOKEN CAP IS NOT AN ANSWER (2026-12-12).

`max_tokens` covers everything the model writes, its thinking included, and the API simply stops there with
``stop_reason: "max_tokens"``: a reply without its end, half a tool input, or thinking and no answer at all. `call` sends
the request; when the answer was cut and the turn has time, it sends the SAME request once more with more room and / or
less effort. The cut answer is never sent back, and tool_choice, thinking and messages are never touched. Both calls'
tokens are on the answer returned, so the ledger charges what was used. A cap is a ceiling, never a price.

The ONE implementation for every door call: the reply-only call here, the tool calls through `door_call_shape`."""
from __future__ import annotations

import logging
from typing import Any, Callable, Dict, Optional

logger = logging.getLogger(__name__)

#: seconds the turn must have left for the second ask
MIN_LEFT_S = 12.0
_TOKENS = ("input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens")


def is_cut(msg: Any) -> bool:
    """Did the answer stop at its token cap? Nothing else is a cut."""
    return getattr(msg, "stop_reason", None) == "max_tokens"


def _add_usage(into: Any, extra: Any) -> None:
    u, x = getattr(into, "usage", None), getattr(extra, "usage", None)
    if u is None or x is None:
        return
    for k in _TOKENS:
        setattr(u, k, int(getattr(u, k, 0) or 0) + int(getattr(x, k, 0) or 0))


def call(send: Callable[..., Any], request: Dict[str, Any], seconds_left: Optional[Callable[[], Optional[float]]] = None,
         *, cap: Optional[int] = None, effort: Optional[str] = None, min_left_s: float = MIN_LEFT_S) -> Any:
    """``send(**request)``; a cut answer (`is_cut`) is asked for once more, with ``max_tokens=cap`` and / or
    ``output_config.effort=effort``, when one of them changes the request and the turn has ``min_left_s``. A second cut
    is returned as it is: `is_cut` says so and the caller decides. An error of the FIRST send is the caller's; when the
    second fails, the first answer stands, paid for and charged."""
    msg = send(**request)
    if not is_cut(msg):
        return msg
    again = dict(request)
    if cap is not None:
        again["max_tokens"] = cap
    if effort is not None:
        again["output_config"] = {**(request.get("output_config") or {}), "effort": effort}
    if again == request:
        return msg                                      # the same ask would stop at the same place
    left = seconds_left() if callable(seconds_left) else None
    if left is not None and left < min_left_s:
        return msg
    try:
        second = send(**again)
    except Exception as exc:                            # noqa: BLE001
        logger.info("[capped-call] the second ask failed: %s", type(exc).__name__)
        return msg
    _add_usage(second, msg)
    return second
