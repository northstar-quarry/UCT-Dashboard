"""A QUESTION ABOUT A FORMULA INDICATOR IS ANSWERED FROM ITS OWN RUN (2027-01-02, a blind conversation).

A member with a formula alert asked when it would last have gone off. The formula lane is handed the formula and never what
it does on the chart, so it could not say; the turn was handed on, and the whole indicator was written again as a program with a
table nobody asked for, to answer one date. The JavaScript lane has read its build's own run for a question since 2026-12-19
(`script_js_conversation.run_facts_block`). This is the same for the formula lane: the working definition the browser sent is run
unchanged on the chart's own bars (`door_self_verify`), and what it reads goes beside the request as one more note.

Only for a message that asks something (`door_run_reading.asks`) about a formula that is on the bench and was sent with the turn.
``DOOR_FORMULA_READING=off`` switches it off. No model call. Never raises.
"""
from __future__ import annotations

import os
from typing import Any, Dict, Mapping

ENV = "DOOR_FORMULA_READING"
#: the note's key in the turn's language notes
NOTE = "run_facts"
TRACE = "run_facts"
MAX_CHARS = 3000
HOW = ("What the indicator on the bench shows on the member's own chart bars, run just now. When the member asks what it reads, when "
       "or how often something happened, or how the newest bar stands, answer from these figures in `reply` (disposition answer, no ops) "
       "with the date of the bar. Add no table, line or reading to answer a question, and never say a figure here is not known. Their "
       "live chart may hold a newer bar: say so once.")


def on() -> bool:
    return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


def notes(message: Any, view: Any, chart: Any, working: Any) -> Dict[str, Any]:
    """``{NOTE: {...}}`` for the turn's notes, or {}."""
    try:
        from api.services import door_run_reading as reading
        from api.services import door_self_verify as dsv
        if not on() or not reading.asks(message) or not isinstance(view, Mapping) or view.get("empty") is not False:
            return {}
        base, where = dsv.working_of(working), dsv.chart_of(chart)
        if not base or not where:
            return {}
        named = base.get("meta") if isinstance(base.get("meta"), Mapping) else base
        name = str(named.get("name") or "").strip() or "Indicator"
        # the run goes through the builder's own apply step, which takes no empty change: the name it has, given again
        same = {"contract": "uct.authoring.patch/1", "disposition": "change", "ops": [{"op": "rename_definition", "name": name}],
                "reply": "", "baseRevision": view.get("revision")}
        v = dsv.verify_formula(same, "", chart, view, working=working)
        said = dsv.run_facts_text(v.facts) if v.ran and not v.facts.get("unread") else ""
        if not said:
            return {}
        return {NOTE: {"figures": "\n".join(x for x in (said, v.reading) if x)[:MAX_CHARS], "how": HOW}}
    except Exception:                                  # noqa: BLE001 -- a question is still answered without them
        return {}
