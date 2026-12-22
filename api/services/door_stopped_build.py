"""⭐⭐ (2026-12-22) A BUILD THE CHECK SAW STOP ON THE MEMBER'S CHART IS NEVER ANSWERED AS IF IT DRAWS.

The door runs every JavaScript build on the chart's own bars before it answers (`door_self_verify.verify_js`). A run that
stops there (`runtime-error`: the script threw, or the engine refused one of its drawings by name) draws nothing on that
chart. Rig drive of 21 Dec, three builds in fifteen (local, never in the repo):

- two had a first call of 31 s and 36 s. A repair of a self-check finding started only inside the 45 s hint budget
  (`definition_conversation.soft_repair_fits`: the first call done by about 30 s), so none was made, with 45 s of the
  90 s turn unused, and the build shipped;
- one was repaired once (the engine's words were sent back), came back stopping on ANOTHER line, and had no call left;
- all three shipped under the writer's own reply ("purple boxes mark bases, a green arrow marks the breakout ...") with
  the check's "some or all of it may not draw" as its last sentence. The two with no follow-up graded 10 and 15 for
  accuracy, where the same ask, drawn, graded 52 to 58.

Both errors were one-line fixes the engine had named. So, in this order:

1. a stopped build is repaired whenever a repair call fits the turn (`stopped`, read beside
   `door_self_verify.must_repair`), with the engine's own message in the note, not only inside the hint budget;
2. when the answer in hand stopped and an earlier build of the turn RUNS, that one ships (`runs`);
3. when the turn's calls are used and nothing that runs is in hand, ONE more repair call is made if it ends inside the
   member's wait (`extra_on`, and the lane's own `shape_extra_fits`: the rule a late shape failure already has);
4. otherwise the build ships under `reply_for`: that it stopped, what the error is in plain words, and that "fix it"
   repairs it. Never the writer's account of what it draws. The follow-up is then told the error (`with_problem`).

⛔ No function here raises or makes a model call. A turn whose build runs does exactly what it did.
"""
from __future__ import annotations

import os
import re
from typing import Any, Callable, List, Mapping, Optional

#: the self-check's finding for a run that stopped on the chart's bars (`door_self_verify._threw`)
STOPPED_CODE = "runtime-error"
#: `DOOR_STOPPED_EXTRA=off`: no call past the lane's usual ones for a stopped build (rule 3)
EXTRA_ENV = "DOOR_STOPPED_EXTRA"
#: the words every such reply carries, and the next turn knows it by
STOPPED_MARK = "stopped with an error on this chart"
REPLY = ("This indicator {mark}, so it is not drawing here yet. What went wrong: {why}. "
         "Reply \"fix it\" and I will repair it.")
#: the longest quote of the engine's own words a member is shown, when no plain sentence is known for them
QUOTE_MAX = 160

_LEAD = re.compile(r"^it stops with an error on these bars\s*\(?", re.I)
_ON_BARS = re.compile(r"^on the chart's [\d,]+ bars:\s*", re.I)
_ERROR_TYPE = re.compile(r"^(?:[A-Z][A-Za-z]*Error|InternalError|Error):\s*")
_STACK = re.compile(r"\s+at\s+[\w$.<>]+\s*\(<.*$", re.S)

#: the engine's refusals a member is told in a trader's words: (what the engine says, the sentence). First match wins.
PLAIN = (
    (re.compile(r"the id '([^']{1,40})' already names an? (\w+)"),
     lambda m: f"it draws two different kinds of drawing under one name ('{m.group(1)}'), and the chart keeps one "
               "drawing per name"),
    (re.compile(r"a period's date is read on 'D' only"),
     lambda m: "it reads the date of a week or a month, and the chart gives a date for finished days only"),
    (re.compile(r"more than ([\d,]+) drawings at once"),
     lambda m: f"it keeps more than {m.group(1)} drawings on the chart at once"),
    (re.compile(r"more than ([\d,]+) table cells"),
     lambda m: f"its tables hold more than {m.group(1)} cells"),
    (re.compile(r"is not declared in the indicator's (symbols|data|timeframes) list"),
     lambda m: {"symbols": "it reads another symbol it did not list", "data": "it reads a data series it did not list",
                "timeframes": "it reads a timeframe it did not list"}[m.group(1)]),
    (re.compile(r"\bis not defined\b|\bis not a function\b|\bcannot read propert|\bnot a function\b", re.I),
     lambda m: "the code uses a name or a value that is not there when it runs"),
)


def _stopped_findings(findings: Any) -> List[Any]:
    try:
        return [f for f in findings or () if getattr(f, "code", None) == STOPPED_CODE]
    except Exception:                                  # noqa: BLE001 -- a check never breaks a turn
        return []


def stopped(findings: Any) -> bool:
    """Did the run on the chart's own bars stop (`STOPPED_CODE` among ``findings``)? Never raises."""
    return bool(_stopped_findings(findings))


def runs(verdict: Any) -> bool:
    """Was this build RUN on the chart's bars to the end: checked, and not stopped? A build whose check did not run is
    not known to run, and is never preferred for it."""
    try:
        return bool(getattr(verdict, "ran", False)) and not stopped(getattr(verdict, "findings", None))
    except Exception:                                  # noqa: BLE001
        return False


def engine_words(findings: Any) -> str:
    """The engine's own message for the stop, without the check's lead, the error's type and its stack: what the writer
    is handed and what `plain` reads. "" when the run did not stop or said nothing."""
    try:
        for f in _stopped_findings(findings):
            text = " ".join(str(getattr(f, "sentence", "") or "").split())
            text = _LEAD.sub("", text)
            text = text[:-1] if text.endswith(")") and text.count("(") < text.count(")") else text
            text = _ERROR_TYPE.sub("", _ON_BARS.sub("", text.strip()))
            text = _STACK.sub("", text).strip()
            if text:
                return text
        return ""
    except Exception:                                  # noqa: BLE001
        return ""


def plain(words: Any) -> str:
    """``words`` (the engine's message) as a member reads it: the known refusal's sentence (`PLAIN`), else the engine's
    own words quoted, whole words within `QUOTE_MAX`; "the chart's engine gave no reason" when there are none."""
    try:
        text = " ".join(str(words or "").split())
        if not text:
            return "the chart's engine gave no reason"
        for rx, say in PLAIN:
            m = rx.search(text)
            if m:
                return say(m)
        text = text.replace('"', "'").rstrip(".")
        if len(text) > QUOTE_MAX:
            text = text[:QUOTE_MAX + 1].rsplit(" ", 1)[0].rstrip(" ,;:(") + " ..."
        return "the chart's engine reported \"" + text + "\""
    except Exception:                                  # noqa: BLE001
        return "the chart's engine gave no reason"


def reply_for(verdict: Any) -> Optional[str]:
    """The whole reply of a build whose run on the chart's bars stopped, or None for any other build (one that ran, or
    one the check could not run): that it stopped, the error in plain words, and that "fix it" repairs it."""
    try:
        findings = getattr(verdict, "findings", None)
        if not getattr(verdict, "ran", False) or not stopped(findings):
            return None
        return REPLY.format(mark=STOPPED_MARK, why=plain(engine_words(findings)))
    except Exception:                                  # noqa: BLE001
        return None


def extra_on() -> bool:
    """Is the one repair call past the lane's usual ones on (`EXTRA_ENV`; on unless switched off)?"""
    return (os.environ.get(EXTRA_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


def told_it_stopped(turns: Any) -> bool:
    """Was the member's LAST answer one of these replies (`STOPPED_MARK` in the newest assistant turn)?"""
    try:
        said = [t.get("text") for t in turns or () if isinstance(t, Mapping) and t.get("role") == "assistant"
                and isinstance(t.get("text"), str)]
        return bool(said) and STOPPED_MARK in said[-1]
    except Exception:                                  # noqa: BLE001
        return False


def with_problem(prior: Any, turns: Any, check: Callable[[str], Any]) -> Any:
    """``prior`` (the working script of a follow-up) with the error it stops with as its ``problem``, which the edit
    request states to the writer (`script_conversation.edit_text`): only after a reply that said it stopped
    (`told_it_stopped`), only when ``check(source)`` (the run on this chart's bars) still stops, and never over a
    problem the script already carries. ``prior`` itself otherwise, and on any failure."""
    try:
        if not isinstance(prior, Mapping) or prior.get("problem") or not told_it_stopped(turns):
            return prior
        source = prior.get("source")
        if not isinstance(source, str) or not source.strip():
            return prior
        words = engine_words(getattr(check(source), "findings", None))
        if not words:
            return prior
        return {**prior, "problem": f"on this chart's bars it stops with an error ({words}), so it draws nothing"}
    except Exception:                                  # noqa: BLE001
        return prior
