"""FAST MODE ON THE DOOR, FOR EVERY MEMBER (owner, 2026-12-12: "sure build fast mode").

Fast mode is the same model writing up to 2.5x faster at twice the price ($8 / $40 per million tokens on Opus 5.5 against
$4 / $20). #5112 measured it on the smoke test account ($0.13 -> $0.26 a request); the owner then approved it for every
Create Indicator request. It is ON BY DEFAULT, in code: no variable arms it.

⛔ THE OFF SWITCH: ``DOOR_FAST=off`` (also ``0`` / ``false`` / ``no`` / ``normal``) sends every door call at normal speed.
It is read on EVERY call, so setting it needs no code deploy and a turn already running obeys it from its next call.

What runs fast: every door model call (`definition_conversation.door_create`: the formula, Pine script and JS script
lanes, the picture formula), the two picture calls (`picture_parts.read_parts`, `picture_compare.compare`) and the house
spec call (`door_spec.compute`). A request may ask for ``"speed": "normal"`` and gets normal speed for its own turn.

A call goes fast only when ALL of these hold, decided per call in `send`:
  1. the off switch is not set (`enabled`), and the request did not ask for normal speed;
  2. the model has a fast price row in the cost guard (`fast_name`): a model with none is never asked (the API would only
     refuse it), and a model the API refused fast for (a 400 naming ``speed``) is not asked again in this process;
  3. ⛔ THE CALL'S WORST CASE AT THE FAST PRICE FITS what is left of every limit it is charged against (`fits`): the
     member's own daily allowance, the interactive lanes' reservation and the day's hard ceiling (a member call); the
     background limit and the hard ceiling (the house spec call). Those limits are checked BEFORE a call against spend
     already made, so a call may overshoot by its own cost; fast mode never adds to that: when the fast worst case does
     not fit, the call runs at normal speed, exactly as it did before fast mode existed. A call with no limit to check
     against (no `room`) runs at normal speed. A ledger that cannot be read: normal speed.

On the wire it is the top-level ``speed`` field. The pinned SDK (anthropic 0.125.0) offers ``speed`` on the BETA messages
resource only, so the door's ordinary calls carry it in ``extra_body``, which the SDK merges into the top level of the body.
A call the API will not run fast (its own rate limit, a 429; or a 400 naming ``speed``) is sent again at normal speed.

The ledger charges a fast answer at the fast price: `priced_as` names the cost guard's fast row when the answer reports
``usage.speed == "fast"``; a fast call that reports no usage (a timeout, a dropped stream) is charged its worst case at the
fast price (`unreported_as`). A cap is never loosened by an answer it under-counts."""
from __future__ import annotations

import contextvars
import json
import logging
import math
import os
from typing import Any, Dict, NamedTuple, Optional, Set

logger = logging.getLogger(__name__)

#: the off switch: "off" (or 0/false/no/normal) sends every door call at normal speed; unset = fast (the default)
OFF_ENV = "DOOR_FAST"
OFF_VALUES = frozenset({"off", "0", "false", "no", "normal"})
#: the value the API's ``speed`` field takes, and a request body's opt-out
FAST = "fast"
NORMAL = "normal"
#: the cost guard's fast row for a model is the model's name with this suffix (`cost_guard._PRICING`)
FAST_SUFFIX = "-fast"
#: what a fast answer from a model with no fast row is charged as: unknown to the cost guard, so its DEAREST rate
UNPRICED_FAST = "unpriced-fast-model"
#: ⛔ the worst case's token count from a request's bytes. The door's formula prompt is ~190 KB for ~70,000 tokens
#: (2.7 bytes a token, 2026-12-12); 2 over-counts it by a third, so the worst case is a bound, not a typical figure.
BYTES_PER_TOKEN_WORST = 2


class Room(NamedTuple):
    """The limits a call is charged against: a member's (``user_id`` + the door's ``cap_usd``), or the house's."""
    kind: str
    user_id: Any = None
    cap_usd: float = 0.0


MEMBER = "member"
#: the house spec call (`door_spec.HOUSE_TICKER`): a background lane, never a member's allowance
HOUSE = Room("house")


class _State(NamedTuple):
    on: Optional[bool]          # None: no request decided (follow the switch); False: this request asked for normal speed
    room: Optional[Room]


_STATE: "contextvars.ContextVar[_State]" = contextvars.ContextVar("door_fast", default=_State(None, None))
#: was the last call `send` made in this context sent fast (and not refused)? For a call that reports no usage.
_LAST_FAST: "contextvars.ContextVar[bool]" = contextvars.ContextVar("door_fast_last", default=False)
#: models the API refused fast for with a 400 naming ``speed``: not asked again in this process
_REFUSED_MODELS: Set[str] = set()
STATS: Dict[str, int] = {"fast_calls": 0, "fell_back": 0, "no_room": 0}


def enabled() -> bool:
    """Is fast mode on for this service? On unless ``DOOR_FAST`` is an off value. Never raises (off on an error)."""
    try:
        return (os.environ.get(OFF_ENV) or "").strip().lower() not in OFF_VALUES
    except Exception:                                   # noqa: BLE001
        return False


def wanted(asked: Any = None) -> bool:
    """A request's own choice: fast unless its body asks for ``"speed": "normal"``. The switch is read per call (`send`)."""
    return asked != NORMAL


def member(user_id: Any, cap_usd: Any) -> Optional[Room]:
    """The member's room for `begin`, or None (no positive cap to check against: such a turn runs at normal speed)."""
    try:
        cap = float(cap_usd)
    except (TypeError, ValueError):
        return None
    if user_id is None or not math.isfinite(cap) or cap <= 0:
        return None
    return Room(MEMBER, user_id, cap)


def begin(on: bool, room: Optional[Room] = None) -> "contextvars.Token[_State]":
    """This context's door calls may run fast (``on``) against ``room``'s limits. Give the token to `end`."""
    return _STATE.set(_State(bool(on), room))


def end(token: "contextvars.Token[_State]") -> None:
    try:
        _STATE.reset(token)
    except Exception:                                   # noqa: BLE001 -- a token from another context: back to the default
        _STATE.set(_State(None, None))


def snapshot() -> _State:
    """This context's choice and room, to carry into another thread (`adopt`)."""
    return _STATE.get()


def adopt(state: _State) -> None:
    _STATE.set(state)


def active() -> bool:
    """Would a call made now be ASKED fast (before its model and its room are checked)?"""
    return enabled() and _STATE.get().on is not False


def is_fast(request: Dict[str, Any]) -> bool:
    body = request.get("extra_body")
    return isinstance(body, dict) and body.get("speed") == FAST


def fast(request: Dict[str, Any]) -> Dict[str, Any]:
    """The same request, sent fast."""
    return dict(request, extra_body={**(request.get("extra_body") or {}), "speed": FAST})


def without(request: Dict[str, Any]) -> Dict[str, Any]:
    """The same request at normal speed."""
    body = {k: v for k, v in (request.get("extra_body") or {}).items() if k != "speed"}
    out = {k: v for k, v in request.items() if k != "extra_body"}
    if body:
        out["extra_body"] = body
    return out


def fast_name(model: Any) -> str:
    """The name the cost guard prices ``model`` in fast mode by: its fast row, else the dearest rate (`UNPRICED_FAST`)."""
    from api.services.catalyst import cost_guard
    name = f"{model}{FAST_SUFFIX}"
    return name if name in cost_guard._PRICING else UNPRICED_FAST


def runs_fast(model: Any) -> bool:
    """Can ``model`` be asked fast: it has a fast price row and the API has not refused it fast in this process."""
    return isinstance(model, str) and fast_name(model) != UNPRICED_FAST and model not in _REFUSED_MODELS


def worst_usd(request: Dict[str, Any]) -> float:
    """⛔ This request's WORST CASE at the fast price: every input token written to the cache (the dearest input rate),
    counted from its bytes at `BYTES_PER_TOKEN_WORST` (a picture as the picture reader's worst case, never its base64),
    plus the API's framing, and every output token it may generate (``max_tokens``)."""
    from api.services.catalyst import cost_guard
    from api.services.uct_agent import budget
    from api.services import indicator_from_image as vision
    pictures = [0]

    def priced(block: Any) -> Any:
        if isinstance(block, dict) and block.get("type") == "image":
            pictures[0] += 1
            return None
        if isinstance(block, dict):
            return {k: priced(v) for k, v in block.items()}
        if isinstance(block, list):
            return [priced(v) for v in block]
        return block

    body = priced({k: request.get(k) for k in ("system", "messages", "tools", "tool_choice", "output_config")})
    size = len(json.dumps(body, ensure_ascii=False, default=str).encode("utf-8"))
    tokens_in = math.ceil(size / BYTES_PER_TOKEN_WORST) + pictures[0] * vision.IMAGE_TOKENS_WORST + budget.FRAMING_TOKENS
    # ⭐⭐ (2026-12-22) a breakpoint marked for the 1-hour lifetime writes what is before it at 2x input, not 1.25x:
    # that part of THIS request (`door_cache.hour_part`: the tools and the marked system prefix) is counted at 2x
    from api.services import door_cache
    hour_part = door_cache.hour_part(request)
    if hour_part is None:
        tokens_hour = 0
    else:
        seen = pictures[0]
        hour_size = len(json.dumps(priced(hour_part), ensure_ascii=False, default=str).encode("utf-8"))
        tokens_hour = min(tokens_in, math.ceil(hour_size / BYTES_PER_TOKEN_WORST)
                          + (pictures[0] - seen) * vision.IMAGE_TOKENS_WORST + budget.FRAMING_TOKENS)
    return cost_guard.estimate_cost(fast_name(request.get("model")), 0, int(request.get("max_tokens") or 0),
                                    cache_creation_tokens=tokens_in, cache_creation_1h_tokens=tokens_hour)


def fits(room: Optional[Room], request: Dict[str, Any]) -> bool:
    """Does this call's worst case at the fast price fit what is left of every limit it is charged against? A member call:
    the member's daily allowance (`definition_concierge.spend_for`, the ledger the door's cap reads), the interactive
    reservation and the hard ceiling. The house call: the background limit and the hard ceiling. No room, or a ledger
    that cannot be read: False (normal speed). Never raises."""
    if room is None:
        return False
    try:
        from api.services.catalyst import cost_guard
        from api.services import definition_concierge as dc
        worst = worst_usd(request)
        market_date = dc._market_date()
        spent = cost_guard.spend_by_kind(market_date)
        if spent["total"] + worst > cost_guard.hard_cap_usd():
            return False
        if room.kind == HOUSE.kind:
            return spent[cost_guard.BACKGROUND] + worst <= cost_guard.background_limit_usd()
        if spent[cost_guard.INTERACTIVE] + worst > cost_guard.interactive_limit_usd():
            return False
        return dc.spend_for(room.user_id, market_date) + worst <= float(room.cap_usd)
    except Exception:                                   # noqa: BLE001 -- unsure: the cheaper speed
        logger.exception("[door-fast] could not check the limits: normal speed")
        return False


def refused_fast(exc: BaseException) -> bool:
    """Did the API decline to run this call fast: its fast rate limit (429), or a 400 that names ``speed``?"""
    status = getattr(exc, "status_code", None)
    if status == 429:
        return True
    return _names_speed(exc)


def _names_speed(exc: BaseException) -> bool:
    return getattr(exc, "status_code", None) == 400 and "speed" in str(getattr(exc, "message", None) or exc).lower()


def send(once: Any, request: Dict[str, Any], *, room: Optional[Room] = None) -> Any:
    """ONE door call through ``once``: fast when every condition in the header holds, and once more at normal speed if
    the API declines fast. ``room`` overrides this context's (the house spec call's own thread)."""
    _LAST_FAST.set(False)
    state = _STATE.get()
    request = without(request) if is_fast(request) else request
    if not (enabled() and state.on is not False and runs_fast(request.get("model"))):
        return once(**request)
    if not fits(room or state.room, request):
        STATS["no_room"] += 1
        return once(**request)
    sent = fast(request)
    STATS["fast_calls"] += 1
    _LAST_FAST.set(True)
    try:
        return once(**sent)
    except Exception as exc:                            # noqa: BLE001 -- re-raised unless the API declined fast
        if not refused_fast(exc):
            raise
        _LAST_FAST.set(False)                           # the declined attempt generated nothing: an HTTP error response
        STATS["fell_back"] += 1
        if _names_speed(exc):
            _REFUSED_MODELS.add(str(request.get("model")))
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
    name = fast_name(model)
    if name == UNPRICED_FAST:
        logger.error("[door-fast] %s answered fast with no fast price: charged at the dearest rate", model)
    return name


def unreported_as(model: str) -> str:
    """The name a call that reported no usage is charged its worst case as: the fast price when the last call this
    context made was sent fast (it may have generated every token at that price)."""
    return fast_name(model) if _LAST_FAST.get() else model
