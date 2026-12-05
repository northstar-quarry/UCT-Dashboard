"""The COMMON prior-turn skeleton registry (C:/w/AGENT-COMMON-ARCHITECTURE.md §3.3, 2026-12-05). First instance:
study.run (R2).

    register_skeleton(action, fn)       fn(stored request args) -> {"what": str, "args": dict} | None
    skeleton_of(action, args)           the registered fn's skeleton, shape-checked and bounded, or None
    replay_items(data, local_actions)   a stored LOCAL outcome row's requests, paired with their actions, as skeletons

A LOCAL-ONLY result (turn.LOCAL_ONLY_ACTIONS) never reaches a model; until now its row replayed only that a result was
shown (turn.LOCAL_RESULT_NOTE), so a follow-up ("redo that study, but ...") had to rebuild the request from the member's
words. A capability may now register a skeleton: its OWN value-free description of the request, REBUILT FROM VALIDATED
ARGS ONLY (the request_note precedent of breadth_events / history_note). turn.outcome_for_model replays it inside a
<prior_request> block, after LOCAL_RESULT_NOTE.

* VALUE-FREE BY CONSTRUCTION: a skeleton is built from the request (what was asked), never from the result. The row's
  requests are what the browser stored (`requests: local.map(o => o.args)`); a registered fn must VALIDATE them and
  return None for anything that does not validate (a tampered or older row replays nothing).
* FAIL CLOSED: a row whose requests cannot be paired with its local actions one to one replays no skeleton.
* ISOLATION: this module imports neither the gateway nor any capability's engine. A data kind's skeleton
  (gateway Kind.skeleton) is registered by the ROUTER (turn.py never imports the gateway: isolation audit L6).
"""
from __future__ import annotations

import json
import logging
from typing import Any, Callable, Optional

log = logging.getLogger("uct_agent.skeleton")

MAX_ITEMS = 4                   # skeletons replayed per row (the row's request cap, turn._local_requests)
MAX_WHAT = 300
MAX_ARGS_CHARS = 3200           # one skeleton's args as compact JSON; longer = not replayed

_SKELETONS: dict = {}


def register_skeleton(action: str, fn: Callable[[dict], Optional[dict]]) -> None:
    """One skeleton per action; registering again replaces it (a router wired twice never replays twice)."""
    _SKELETONS[action] = fn


def registered(action: str) -> bool:
    return action in _SKELETONS


def skeleton_of(action: str, args: Any) -> Optional[dict]:
    fn = _SKELETONS.get(action)
    if fn is None or not isinstance(args, dict):
        return None
    try:
        got = fn(args)
    except Exception:                       # noqa: BLE001 -- a skeleton never breaks a turn
        log.warning("[uct-agent] skeleton failed for %s", str(action)[:40])
        return None
    if not isinstance(got, dict) or not isinstance(got.get("what"), str) or not got["what"].strip():
        return None
    what = " ".join(got["what"].split())[:MAX_WHAT]
    a = got.get("args") if isinstance(got.get("args"), dict) else {}
    try:
        text = json.dumps(a, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    except (TypeError, ValueError):
        return None
    if len(text) > MAX_ARGS_CHARS:
        a = {}
    return {"action": action, "what": what, "args": a}


def replay_items(data: Any, local_actions) -> list:
    """The skeletons of a stored LOCAL outcome row: its `requests` paired, in order, with the row's actions that are
    local-only (the browser stores the args of exactly those). [] when they do not pair one to one (fail closed)."""
    if not isinstance(data, dict):
        return []
    reqs, acts = data.get("requests"), data.get("actions")
    if not isinstance(reqs, list) or not isinstance(acts, list) or not all(isinstance(a, str) for a in acts):
        return []
    local = [a for a in acts if a in local_actions]
    if len(local) != len(reqs):
        return []
    out = []
    for action, args in list(zip(local, reqs))[:MAX_ITEMS]:
        sk = skeleton_of(action, args) if registered(action) else None
        if sk:
            out.append(sk)
    return out
