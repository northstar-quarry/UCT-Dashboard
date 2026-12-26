# -*- coding: utf-8 -*-
"""(2026-12-25, speed census) WHAT THE DOOR IS DOING, SAID WHILE IT DOES IT: the opt-in event stream of one `/converse` turn.

A member who asks for an indicator used to wait for the whole turn (writer call, self-check, a repair, then the reply
check) and see nothing until the end. The reply check is about a fifth of a first build (p50 36 s, p90 57 s over 738
stored turns) and changes only the WORDS: the program it checks is already the one the turn ships. So a turn asked for as
a stream (`POST /api/user-definitions/converse/stream`) says, as it goes:

  * ``{"event": "stage", "stage": <one of STAGES>}`` -- the stage the server is in now, from where it really is;
  * ``{"event": "program_ready", "turn": "js", "script": {name, source, data, round}}`` -- the JavaScript program the
    turn will answer with, the moment it is final (after its self-check and any repair, before the words are checked):
    the same ``script`` the final answer carries, and no reply text. The browser may draw it provisionally;
  * then the final answer, exactly the body `/converse` returns (`api/routers/user_definitions.py`).

⛔ A RECORD OF WHAT HAPPENED, NEVER A SECOND AUTHORITY. Nothing here changes the turn: the same calls, the same caps, the
same answer, one usage record. No event is said outside a streamed turn (no listener: every call here is a no-op), and
none after the turn's answer (`Listener.close`). `program_ready` is a promise only about the program: the final answer
can still differ (a turn cut at its ceiling answers with its held build, a later step can hand the turn to another
lane), and the browser compares it with the final answer's and withdraws its drawing when they differ.

Kill switch: DOOR_TURN_STREAM=off -- the stream door answers as `/converse` does (one JSON body), and nothing is said.
Never raises into a lane.
"""
from __future__ import annotations

import contextvars
import logging
import os
import threading
from typing import Any, Callable, Mapping, Optional

logger = logging.getLogger(__name__)

SWITCH = "DOOR_TURN_STREAM"

#: the closed vocabulary of stages, in the order a turn usually meets them. The browser holds the words for each
#: (`app/src/components/chart/builder/studio/turnStages.js`): a stage it does not know is not shown.
WRITING = "writing"          # the writer is writing the program
TESTING = "testing"          # the program is run on the chart's own bars and checked (`door_self_verify`)
FIXING = "fixing"            # a repair call: the check or a gate found a problem
CHECKING = "checking"        # the reply is checked against the program it ships with (`script_reply.checked_reply`)
EXPLAINING = "explaining"    # the writer said nothing, so one reply-only call writes the words (`script_reply.model_reply`)
STAGES = (WRITING, TESTING, FIXING, CHECKING, EXPLAINING)

#: the event names, closed too
STAGE_EVENT = "stage"
PROGRAM_READY_EVENT = "program_ready"
RESULT_EVENT = "result"
ERROR_EVENT = "error"


def enabled() -> bool:
    """On unless `DOOR_TURN_STREAM` is off (read per call)."""
    return (os.environ.get(SWITCH) or "on").strip().lower() not in ("0", "off", "false", "no")


class Listener:
    """One streamed turn's ear: ``send(event)`` for each event, until `close`. Thread-safe; a stage the turn is already
    in is not said twice in a row; at most one `program_ready` per program source."""

    def __init__(self, send: Callable[[dict], None]):
        self._send = send
        self._lock = threading.Lock()
        self._closed = False
        self._stage: Optional[str] = None
        self._ready: Optional[str] = None

    def emit(self, event: dict) -> bool:
        with self._lock:
            if self._closed:
                return False
            if event.get("event") == STAGE_EVENT:
                if event.get("stage") == self._stage:
                    return False
                self._stage = event.get("stage")
            elif event.get("event") == PROGRAM_READY_EVENT:
                source = (event.get("script") or {}).get("source")
                if source == self._ready:
                    return False
                self._ready = source
                self._stage = None          # the next stage is said even if it repeats the one before
            try:
                self._send(event)
            except Exception:                      # noqa: BLE001 -- a lost listener never breaks a turn
                logger.warning("[converse:stream] an event could not be sent", exc_info=True)
                return False
            return True

    def close(self) -> None:
        with self._lock:
            self._closed = True

    @property
    def closed(self) -> bool:
        return self._closed


_LISTENER: "contextvars.ContextVar[Optional[Listener]]" = contextvars.ContextVar("door_turn_events", default=None)


def listen(listener: Optional[Listener]) -> "contextvars.Token":
    """This thread's turn is heard by ``listener`` (None: by nobody)."""
    return _LISTENER.set(listener)


def unlisten(token: "contextvars.Token") -> None:
    _LISTENER.reset(token)


def snapshot() -> Optional[Listener]:
    """The listener of this thread's turn, to carry into the turn's own thread (`definition_conversation._bounded_turn`)."""
    return _LISTENER.get()


def adopt(listener: Optional[Listener]) -> None:
    """The turn's own thread is heard by the request's listener."""
    _LISTENER.set(listener)


def stage(name: str) -> None:
    """Say that the turn is now in stage ``name`` (one of `STAGES`). A no-op outside a streamed turn. Never raises."""
    try:
        heard = _LISTENER.get()
        if heard is not None and name in STAGES and enabled():
            heard.emit({"event": STAGE_EVENT, "stage": name})
    except Exception:                              # noqa: BLE001
        pass


def program_ready(script: Mapping[str, Any], turn: str = "js") -> None:
    """Say the program the turn will answer with (``script``: ``{name, source, data, round}``, as the final answer
    carries it). A no-op outside a streamed turn. Never raises."""
    try:
        heard = _LISTENER.get()
        if heard is None or not enabled() or not isinstance(script, Mapping):
            return
        if not isinstance(script.get("source"), str) or not script["source"].strip():
            return
        heard.emit({"event": PROGRAM_READY_EVENT, "turn": turn,
                    "script": {k: script[k] for k in ("name", "source", "data", "round") if k in script}})
    except Exception:                              # noqa: BLE001
        pass
