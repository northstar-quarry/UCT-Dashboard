# -*- coding: utf-8 -*-
"""⭐⭐ (2026-12-22, measurement of master afe6e4a8: every follow-up sent with a working PINE script was answered by the
JavaScript lane, 3 of 3) A FOLLOW-UP ON THE MEMBER'S PINE SCRIPT STAYS PINE.

Since the one JavaScript lane (2026-12-12) a Pine script is the working script only because the member brought it (a
paste, a saved script) or asked for Pine by name. Two routes took it away on the next message, and neither said so:

  * THE INTENT READ. A long follow-up that does not open on "it" is read as a request of its own
    (`definition_conversation._whole_request`): the script is dropped and the JavaScript lane writes "a new indicator"
    from the conversation, which is the member's Pine written again in another language. Two shapes are read here as
    the edit they are (`edits_it`), for a carried Pine script only:
      - `its_drawing`: the words point, with a determiner, at a kind of drawing the script itself builds ("the table is
        getting big, let me choose its corner": the script calls `table.new`);
      - `its_results`: the script is a strategy and the words name two or more of a backtest's own results ("a table
        with trades, win rate and net profit"): those exist nowhere but in that strategy.
    Never when the words say new, ask for an indicator by that word, name another indicator the door knows, or paste code.
  * THE HAND-OFF. An edit whose result the chart cannot draw (`door_self_verify.chart_cannot_draw`) was written again by
    the JavaScript lane (2026-12-11, for a script the DOOR had chosen Pine for). With the one JavaScript lane the Pine was
    the member's choice, and when the chart could not draw the script they ALREADY had, the edit changed nothing about
    that: the Pine edit stands with its honest line (`stays_pine`). Only an edit that newly loses the chart is still
    rebuilt, and then the reply says so in UCT's words (`REBUILT_LINE`), which no reply did before.

Kill switch: ``DOOR_PINE_FOLLOWUP=off`` (the routing and the replies exactly as before). ⛔ NEVER RAISES.
"""
from __future__ import annotations

import os
import re
from typing import Any, Dict, Mapping, Optional

ENV = "DOOR_PINE_FOLLOWUP"

#: said when the JavaScript lane answers a follow-up about a working Pine script (UCT's words, whatever the model wrote)
REBUILT_LINE = ("This chart cannot draw the changed Pine script, so it was rebuilt as a UCT JavaScript indicator: what "
                "you have now is no longer a Pine script. Your Pine version is the one above in this conversation.")

_DET = r"(?:the|its|my|that|this|those|these|each|every|both)"
#: a kind of drawing a Pine script builds by an explicit call, the words that name it, and the call that builds it
_DRAWING_KINDS = (
    (re.compile(r"\b" + _DET + r"\s+(?:[a-z][a-z-]*\s+)?tables?\b", re.I), re.compile(r"\btable\.(?:new|cell)\s*\(")),
    (re.compile(r"\b" + _DET + r"\s+(?:[a-z][a-z-]*\s+)?labels?\b", re.I), re.compile(r"\blabel\.new\s*\(")),
    (re.compile(r"\b" + _DET + r"\s+(?:[a-z][a-z-]*\s+)?box(?:es)?\b", re.I), re.compile(r"\bbox\.new\s*\(")),
    (re.compile(r"\b" + _DET + r"\s+(?:[a-z][a-z-]*\s+)?backgrounds?\b", re.I), re.compile(r"\bbgcolor\s*\(")),
)
#: what only a backtest reports, each counted once
_RESULTS = tuple(re.compile(p, re.I) for p in (
    r"\btrades?\b", r"\bwin\s*(?:rate|%|percent(?:age)?)\b", r"\bnet\s+profit\b", r"\bprofit\s+factor\b",
    r"\b(?:max(?:imum)?\s+)?draw\s*down\b", r"\bequity(?:\s+curve)?\b", r"\bp\s*(?:&|and|/)\s*l\b|\bpnl\b",
    r"\bexpectancy\b"))
#: the findings that say the chart draws NOTHING of a script (the rest of `CANNOT_DRAW_CODES` lose a part of it)
_DRAWS_NOTHING = ("chart-refuses", "runtime-error")


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                              # noqa: BLE001
        return True


def _code_only(source: str) -> str:
    """The script without its line comments (a call named in a comment builds nothing)."""
    return re.sub(r"(?m)//[^\n]*$", "", source)


def edits_it(words: Any, prior: Any, chart: Any = None, can_add: Any = frozenset()) -> Optional[str]:
    """The rule's name (``"its_drawing"`` / ``"its_results"``) when a follow-up the intent read took for a NEW indicator
    is a change of the carried Pine script ``prior``; None for anything else (the read stands). Never raises (None)."""
    try:
        if not on() or not isinstance(words, str) or not isinstance(prior, Mapping) or prior.get("lane") != "pine":
            return None
        source = prior.get("source")
        if not isinstance(source, str) or not source.strip():
            return None
        from api.services import code_paste
        from api.services import definition_conversation as dcv
        said = words.strip()
        if (dcv._NEW_CUE.search(said) or dcv._RECREATES.match(said) or dcv._AN_INDICATOR.search(said)
                or code_paste.kind_of(said) is not None or dcv.own_data_ask(said)
                or dcv.door_answers_by_name(said, chart, can_add) or dcv._names_another_indicator(said, chart, can_add)):
            return None
        code = _code_only(source)
        if any(named.search(said) and built.search(code) for named, built in _DRAWING_KINDS):
            return "its_drawing"
        if prior.get("strategy") is True and sum(1 for r in _RESULTS if r.search(said)) >= 2:
            return "its_results"
        return None
    except Exception:                              # noqa: BLE001 -- the intent read stands
        return None


def _level(tags: Any) -> int:
    """0 the chart draws it, 1 it loses a part, 2 it draws nothing."""
    from api.services import door_self_verify
    if not door_self_verify.chart_cannot_draw(tags):
        return 0
    return 2 if any(str(t).split(":", 1)[0] in _DRAWS_NOTHING for t in (tags or [])) else 1


def stays_pine(prior: Any, edited_tags: Any, words: Any, chart: Any, user_id: Any = None,
               trace: Optional[Dict[str, Any]] = None) -> bool:
    """Is the chart's refusal of the EDITED script no news: it could not draw the carried script ``prior`` either, to the
    same degree or worse? Then the Pine edit stands and nothing is rebuilt. The carried script is checked exactly as the
    edit was (`door_self_verify.verify_pine`, one run, only when a hand-off is otherwise due). Only where the door's
    one JavaScript lane is on (the Pine was the member's choice). Never raises (False: the hand-off as before)."""
    try:
        if not on() or not isinstance(prior, Mapping) or not isinstance(prior.get("source"), str):
            return False
        from api.services import definition_conversation as dcv
        from api.services import door_self_verify
        from api.services import runtime_definitions
        if not dcv.one_js_lane():
            return False
        verdict = door_self_verify.verify_pine(prior["source"], words, chart,
                                               runtime_permitted=runtime_definitions.pane_permitted(None, user_id))
        before = _level([door_self_verify.finding_tag(f) for f in (verdict.findings or [])])
        kept = before > 0 and before >= _level(edited_tags)
        if kept and isinstance(trace, dict):
            trace["pine_followup_kept"] = True
        return kept
    except Exception:                              # noqa: BLE001 -- the hand-off as before
        return False


def rebuilt(written: Any) -> Any:
    """A JavaScript answer to a follow-up about a Pine script, its reply saying the script changed language
    (`REBUILT_LINE`). Unchanged with the switch off or for anything that is not an answer with a reply."""
    try:
        if not on() or not isinstance(written, Mapping):
            return written
        from api.services import script_conversation as sc
        from api.services import script_js_conversation as sjs
        said = sc.said_with_line(written.get("reply"), REBUILT_LINE, sjs.REPLY_MAX_CHARS)
        env = written.get("envelope")
        return {**written, "reply": said, **({"envelope": {**env, "reply": said}} if isinstance(env, Mapping) else {})}
    except Exception:                              # noqa: BLE001 -- the answer as written
        return written
