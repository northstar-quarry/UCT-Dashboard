"""THE DOOR'S CALL SHAPE: a forced tool call (today) or `auto` + strict tool + an instruction naming the tool (prototype).

⭐ WHY (platform docs, define-tools > "Forcing tool use", read 2026-12-11): a forced call (`tool_choice` `tool`/`any`)
SKIPS THINKING on every model that accepts it ("the response starts with the tool_use block and has no thinking block"),
and Claude Opus 5.5 / Sonnet 5.5 reject it with a 400. The docs' alternative: `auto` with strict tool use.

⛔ PROTOTYPE, MEASURE ONLY. `DOOR_CALL_SHAPE` unset (or anything but `auto`) is today's forced call, byte for byte. The
owner's 2026-11-23 ruling ("never fall back to tool_choice: auto") stands until the owner rules again. Under `auto`
a reply with no tool call is NOT a silent fall back: the door re-asks ONCE, naming the tool, and a second reply with no
call reaches the lane exactly as a forced call that did not call the tool does today.
"""
from __future__ import annotations

import copy
import logging
import os
from typing import Any, Dict, List, Optional

logger = logging.getLogger(__name__)

SHAPE_ENV = "DOOR_CALL_SHAPE"
SHAPE_FORCED, SHAPE_AUTO = "forced", "auto"
#: the words the re-ask adds (the rig counts re-asks by them)
NUDGE = ("Call the `{name}` tool now, with your whole answer as its input. Do not answer in prose: a reply "
         "without the tool call cannot be shown to the member.")
INSTRUCTION = "Answer by calling the `{name}` tool."
#: seconds of turn a re-ask needs to be worth making
RETRY_MIN_LEFT_S = 15.0

#: counters for the measurement (no tool call on the first reply / still none after the re-ask)
STATS: Dict[str, int] = {"auto_calls": 0, "no_tool_first": 0, "no_tool_after_retry": 0, "retries": 0}


def shape() -> str:
    try:
        return SHAPE_AUTO if (os.environ.get(SHAPE_ENV) or "").strip().lower() == SHAPE_AUTO else SHAPE_FORCED
    except Exception:                                   # noqa: BLE001
        return SHAPE_FORCED


def is_auto() -> bool:
    return shape() == SHAPE_AUTO


def _tool_name(request: Dict[str, Any]) -> Optional[str]:
    tc = request.get("tool_choice")
    if isinstance(tc, dict) and tc.get("name"):
        return tc["name"]
    tools = request.get("tools") or []
    return tools[0].get("name") if tools and isinstance(tools[0], dict) else None


def _append_text(messages: List[dict], text: str) -> List[dict]:
    out = list(messages)
    if not out or out[-1].get("role") != "user":
        return out + [{"role": "user", "content": text}]
    last = dict(out[-1])
    c = last.get("content")
    blocks = [{"type": "text", "text": c}] if isinstance(c, str) else list(c or [])
    blocks.append({"type": "text", "text": text})
    last["content"] = blocks
    out[-1] = last
    return out


def prepare(request: Dict[str, Any]) -> Dict[str, Any]:
    """The request as this shape sends it. Forced: unchanged (the same object)."""
    if not is_auto() or not request.get("tools"):
        return request
    name = _tool_name(request)
    r = dict(request)
    r["tool_choice"] = {"type": "auto"}
    r["tools"] = [dict(t, strict=True) if isinstance(t, dict) else t for t in request["tools"]]
    if name:
        r["messages"] = _append_text(request.get("messages") or [], INSTRUCTION.format(name=name))
    return r


def called(msg: Any, name: Optional[str]) -> bool:
    for b in getattr(msg, "content", None) or []:
        if getattr(b, "type", None) == "tool_use" and (name is None or getattr(b, "name", None) == name):
            return True
    return False


def retry_request(sent: Dict[str, Any], msg: Any) -> Dict[str, Any]:
    name = _tool_name(sent) or "the"
    said = " ".join(getattr(b, "text", "") or "" for b in (getattr(msg, "content", None) or [])
                    if getattr(b, "type", None) == "text").strip()
    msgs = list(sent.get("messages") or [])
    msgs.append({"role": "assistant", "content": said or "(no tool call)"})
    msgs.append({"role": "user", "content": NUDGE.format(name=name)})
    return dict(sent, messages=msgs)


def add_usage(into: Any, extra: Any) -> None:
    """Fold a re-ask's tokens into the answer's usage, so the door's ledger charges both calls."""
    u, x = getattr(into, "usage", None), getattr(extra, "usage", None)
    if u is None or x is None:
        return
    for k in ("input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"):
        try:
            setattr(u, k, int(getattr(u, k, 0) or 0) + int(getattr(x, k, 0) or 0))
        except Exception:                               # noqa: BLE001
            pass


def create(call, request: Dict[str, Any], seconds_left=None) -> Any:
    """ONE door model call in this shape: `call(**request)` makes the HTTP call. Under `auto`, a reply with no tool
    call is re-asked once (when the turn has room); the answer is the message the lane reads, as today."""
    if not is_auto() or not request.get("tools"):
        return call(**request)
    sent = prepare(request)
    name = _tool_name(request)
    STATS["auto_calls"] += 1
    msg = call(**sent)
    if called(msg, name):
        return msg
    STATS["no_tool_first"] += 1
    left = seconds_left() if callable(seconds_left) else None
    if left is not None and left < RETRY_MIN_LEFT_S:
        STATS["no_tool_after_retry"] += 1
        logger.info("door_call_shape: no tool call, no room to re-ask (%.1fs left)", left)
        return msg
    STATS["retries"] += 1
    again = call(**retry_request(sent, msg))
    add_usage(again, msg)
    if not called(again, name):
        STATS["no_tool_after_retry"] += 1
    logger.info("door_call_shape: no tool call on first reply; re-ask %s", "called" if called(again, name) else "did not call")
    return again
