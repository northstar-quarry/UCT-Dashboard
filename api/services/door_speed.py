"""FAST MODE ON THE DOOR, FOR THE TEST ACCOUNT ONLY (2026-12-12, owner: ONE live test, up to $5; NOT for members).

Fast mode is the same model writing up to 2.5x faster at twice the price ($8 / $40 per million tokens on Opus 5.5 against
$4 / $20). The owner agreed to measure it once, on the door's live check, before deciding anything for members.

A turn is fast only when ALL of these hold, read per request:
  1. the service is ARMED: ``DOOR_FAST_TEST=1`` (unset everywhere by default, so this file changes nothing until then);
  2. the signed-in account IS the smoke test account, as the server already knows it (`auth._smoke_user_id`); and
  3. the request asks for it: ``"speed": "fast"`` in the body.
A member who sends the same field gets normal speed, silently: never an error.

On the wire it is the top-level ``speed`` field. The pinned SDK (anthropic 0.125.0) offers ``speed`` on the BETA messages
resource only, so the door's ordinary calls carry it in ``extra_body``, which the SDK merges into the top level of the body.
A call the API will not run fast (its own rate limit, a 429; or a 400 naming ``speed``) is sent again at normal speed.

The ledger charges a fast answer at the fast price: `priced_as` names the cost guard's fast row, or, for a model with no
fast row, a name the cost guard prices at its dearest rate. A cap is never loosened by an answer it under-counts."""
from __future__ import annotations

import contextvars
import logging
import os
from typing import Any, Dict, Optional

logger = logging.getLogger(__name__)

#: the arm switch: "1" arms the test-account switch; anything else (unset by default) leaves every call at normal speed
ARM_ENV = "DOOR_FAST_TEST"
#: the value a request body sends to ask for it
FAST = "fast"
#: the cost guard's fast row for a model is the model's name with this suffix (`cost_guard._PRICING`)
FAST_SUFFIX = "-fast"
#: what a fast answer from a model with no fast row is charged as: unknown to the cost guard, so its DEAREST rate
UNPRICED_FAST = "unpriced-fast-model"

_ON: "contextvars.ContextVar[bool]" = contextvars.ContextVar("door_fast", default=False)
STATS: Dict[str, int] = {"fast_calls": 0, "fell_back": 0}


def armed() -> bool:
    """Is the switch armed on this service (`DOOR_FAST_TEST` = "1")? Never raises."""
    try:
        return (os.environ.get(ARM_ENV) or "").strip() == "1"
    except Exception:                                   # noqa: BLE001
        return False


def is_test_account(user_id: Any) -> bool:
    """Is this the smoke test account, by the id the server already keeps for it? Never raises."""
    try:
        from api.routers.auth import _smoke_user_id
        return bool(user_id) and str(user_id) == str(_smoke_user_id())
    except Exception:                                   # noqa: BLE001
        return False


def wanted(asked: Any, user_id: Any) -> bool:
    """Should this request's turn run fast: armed, the test account, and asked for by name."""
    return asked == FAST and armed() and is_test_account(user_id)


def begin(on: bool) -> "contextvars.Token[bool]":
    """This context's door calls run fast (``on``) or at normal speed. Give the token to `end`."""
    return _ON.set(bool(on))


def end(token: "contextvars.Token[bool]") -> None:
    try:
        _ON.reset(token)
    except Exception:                                   # noqa: BLE001 -- a token from another context: just switch off
        _ON.set(False)


def active() -> bool:
    return _ON.get()


def is_fast(request: Dict[str, Any]) -> bool:
    body = request.get("extra_body")
    return isinstance(body, dict) and body.get("speed") == FAST


def with_speed(request: Dict[str, Any]) -> Dict[str, Any]:
    """The request, fast when this context is (`active`); else the same object, unchanged."""
    if not active():
        return request
    return dict(request, extra_body={**(request.get("extra_body") or {}), "speed": FAST})


def without(request: Dict[str, Any]) -> Dict[str, Any]:
    """The same request at normal speed."""
    body = {k: v for k, v in (request.get("extra_body") or {}).items() if k != "speed"}
    out = {k: v for k, v in request.items() if k != "extra_body"}
    if body:
        out["extra_body"] = body
    return out


def refused_fast(exc: BaseException) -> bool:
    """Did the API decline to run this call fast: its fast rate limit (429), or a 400 that names ``speed``?"""
    status = getattr(exc, "status_code", None)
    if status == 429:
        return True
    return status == 400 and "speed" in str(getattr(exc, "message", None) or exc).lower()


def send(once: Any, request: Dict[str, Any]) -> Any:
    """ONE door call through ``once``: fast when this context is, and once more at normal speed if the API declines fast."""
    sent = with_speed(request)
    if not is_fast(sent):
        return once(**sent)
    STATS["fast_calls"] += 1
    try:
        return once(**sent)
    except Exception as exc:                            # noqa: BLE001 -- re-raised unless the API declined fast
        if not refused_fast(exc):
            raise
        STATS["fell_back"] += 1
        logger.warning("[door-fast] declined (%s): sent again at normal speed", getattr(exc, "status_code", "?"))
        return once(**without(sent))


def used(msg: Any) -> Optional[str]:
    """The speed the API reports for an answer (``usage.speed``), or None when it reports none."""
    said = getattr(getattr(msg, "usage", None), "speed", None)
    return str(said)[:16] if said else None


def priced_as(model: str, msg: Any) -> str:
    """The name the ledger charges an answer of ``model`` as: its fast row when the API says it ran fast."""
    if used(msg) != FAST:
        return model
    from api.services.catalyst import cost_guard
    fast = model + FAST_SUFFIX
    if cost_guard.is_priced(fast) and fast in cost_guard._PRICING:
        return fast
    logger.error("[door-fast] %s answered fast with no fast price: charged at the dearest rate", model)
    return UNPRICED_FAST
