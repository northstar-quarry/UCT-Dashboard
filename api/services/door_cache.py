# -*- coding: utf-8 -*-
"""⭐⭐ (2026-12-22) HOW LONG THE DOOR'S CACHED PROMPT PREFIX LIVES, AND WHAT A WRITE OF IT COSTS.

Each lane of the Create-an-Indicator door sends one constant prefix (its tool, then one marked system block: about 39,000
tokens on the JavaScript lane, 77,000 on the formula lane). The marker's default lifetime is 5 minutes, and members'
turns are usually further apart than that, so a turn re-wrote the whole prefix at 1.25x input where a read costs 0.05x.
The marker now asks for the 1-hour lifetime: ``{"type": "ephemeral", "ttl": "1h"}`` (generally available, no beta
header; a 1-hour write costs 2x input, a read costs the same and renews the hour).

⛔ BEHAVIOUR-NEUTRAL BY CONSTRUCTION. ``cache_control`` is a billing instruction on a block: it is not text and the
model does not read it. No system text, tool or message changes; `tests/test_door_cache_ttl.py` proves the request is
byte-identical either way once the marker is set aside, and that ``5m`` sends exactly the marker sent before.

SWITCH: ``DOOR_CACHE_TTL`` = ``1h`` (default) or ``5m`` (the lifetime before this change), read on every call.

ONE LIFETIME PER REQUEST. The API requires a longer lifetime to come before a shorter one. Every door request carries a
single breakpoint (the system block), so the rule holds; a second breakpoint added later must use `mark()` too, or sit
after this one.

THE LEDGER. The answer's ``usage.cache_creation`` says how many written tokens were 5-minute and how many 1-hour
(``ephemeral_5m_input_tokens`` / ``ephemeral_1h_input_tokens``). `written_1h` reads the 1-hour count and
`cost_guard.estimate_cost` charges those at 2x (the rest at 1.25x, as before). An answer that gives no breakdown is
priced as before (every write at 1.25x) and is logged once: the API documents the breakdown, and the eval rig's
stand-in transport, which ignores the markers altogether, gives none.
"""
from __future__ import annotations

import logging
import os
from typing import Any, Dict, Optional

logger = logging.getLogger(__name__)

ENV = "DOOR_CACHE_TTL"
HOUR = "1h"
FIVE_MINUTES = "5m"

_SAID_NO_BREAKDOWN = [False]


def ttl() -> str:
    """The lifetime the door asks for: ``5m`` only when the switch says exactly that, else ``1h``."""
    return FIVE_MINUTES if (os.environ.get(ENV) or "").strip().lower() == FIVE_MINUTES else HOUR


def mark() -> Dict[str, str]:
    """The ``cache_control`` of a door breakpoint. ``5m`` is the marker as it was always sent (no ``ttl`` key)."""
    return {"type": "ephemeral", "ttl": HOUR} if ttl() == HOUR else {"type": "ephemeral"}


def _count(value: Any) -> Optional[int]:
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None


def _breakdown(usage: Any) -> Any:
    return usage.get("cache_creation") if isinstance(usage, dict) else getattr(usage, "cache_creation", None)


def _hour_of(parts: Any) -> Optional[int]:
    if parts is None:
        return None
    return _count(parts.get("ephemeral_1h_input_tokens") if isinstance(parts, dict)
                  else getattr(parts, "ephemeral_1h_input_tokens", None))


def written_1h(usage: Any) -> int:
    """How many of an answer's cache-write tokens were written at the 1-hour lifetime: its own breakdown's count, never
    more than the writes it reports. 0 when it gives no breakdown (priced as before). Never raises."""
    try:
        total = _count(usage.get("cache_creation_input_tokens") if isinstance(usage, dict)
                       else getattr(usage, "cache_creation_input_tokens", None)) or 0
        hour = _hour_of(_breakdown(usage))
        if hour is None:
            if total and ttl() == HOUR and not _SAID_NO_BREAKDOWN[0]:
                _SAID_NO_BREAKDOWN[0] = True
                logger.info("[door-cache] an answer wrote %d cache tokens and gave no lifetime breakdown: priced at "
                            "the 5-minute rate (said once)", total)
            return 0
        return min(total, hour)
    except Exception:                                   # noqa: BLE001 -- a price never breaks a turn
        logger.debug("[door-cache] could not read the write breakdown", exc_info=True)
        return 0


def hour_priced(usage: Any) -> Dict[str, int]:
    """`cost_guard.record`'s keyword for an answer's 1-hour writes; nothing at all for an answer with none, so a call
    that wrote none is recorded with the arguments it always had."""
    hour = written_1h(usage)
    return {"cache_creation_1h_tokens": hour} if hour else {}


def fold(into: Any, extra: Any) -> None:
    """Add ``extra``'s 1-hour write count to ``into``'s (two answers charged as one, `door_call_shape.add_usage`), so
    the first answer's 1-hour write is still priced as one after the totals are added. Never raises."""
    try:
        more = _hour_of(_breakdown(extra))
        if not more:
            return
        parts = _breakdown(into)
        have = _hour_of(parts) or 0
        if parts is None:
            setattr(into, "cache_creation", {"ephemeral_1h_input_tokens": more})
        elif isinstance(parts, dict):
            parts["ephemeral_1h_input_tokens"] = have + more
        else:
            setattr(parts, "ephemeral_1h_input_tokens", have + more)
    except Exception:                                   # noqa: BLE001
        logger.debug("[door-cache] could not fold a write breakdown", exc_info=True)


def _is_hour(block: Any) -> bool:
    control = block.get("cache_control") if isinstance(block, dict) else None
    return isinstance(control, dict) and control.get("ttl") == HOUR


def hour_part(request: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """The part of ``request`` a 1-hour breakpoint can write, for its WORST-CASE price (`door_speed.worst_usd`): the
    tools and the system blocks up to the last one marked 1-hour; all of it when a message block is marked; None when
    nothing is. Read from the request itself, never from the switch, so the bound is of what was sent."""
    try:
        for message in request.get("messages") or []:
            content = message.get("content") if isinstance(message, dict) else None
            if isinstance(content, list) and any(_is_hour(b) for b in content):
                return {k: request.get(k) for k in ("system", "messages", "tools", "tool_choice", "output_config")}
        system = request.get("system")
        if isinstance(system, list):
            marked = [i for i, block in enumerate(system) if _is_hour(block)]
            if marked:
                return {"system": system[:marked[-1] + 1], "tools": request.get("tools")}
        tools = request.get("tools") or []
        if any(_is_hour(t) for t in tools):
            return {"tools": tools}
        return None
    except Exception:                                   # noqa: BLE001 -- unsure: all of it, the dearest reading
        return {k: request.get(k) for k in ("system", "messages", "tools", "tool_choice", "output_config")}
