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

Both errors were one-line fixes the engine had named.

⭐⭐ (2026-12-22, the full measurement of master: 563 answers, local) the same again, 3 JavaScript builds: two had a first
call of 30 s and 33 s and got no repair (a week's date read the chart does not serve), with 50 s of the turn unused;
one was repaired and came back stopping (a choice setting with one option), with no call left. A fourth build read an
earnings series the chart serves on daily charts only, on the weekly chart the member asked on: the check cannot run a
build that reads data, so nothing was found, and the chart refused the whole script.

So, in this order, all inside the lane's own calls (never one more):

1. a stopped build is repaired whenever a repair call fits the turn (`stopped`), not only inside the hint budget, and
   BEFORE any lesser repair of the turn (a rewrite note, a colour, a scale, the reply's wording): the turn has one. The
   note carries the engine's own message and the line of the program that raised it (`repair_note`, `offending_line`);
2. when the answer in hand stopped and an earlier build of the turn RUNS, that one ships (`runs`);
3. otherwise, on a FOLLOW-UP whose indicator was not itself stopped, the change is not applied: the member keeps the
   indicator they had, and reads why (`kept_reply`);
4. otherwise (a first build) it ships under `reply_for`: that it does not run yet, what the error is in plain words, and
   that "fix it" repairs it. Never the writer's account of what it draws. The follow-up is then told the error
   (`with_problem`);
5. a financial read the chart serves on other timeframes only is sent back before it is offered, by name
   (`unserved_problem`: the chart's own rule, `otherSymbols.js::financialDecision`, read from the same catalogue).

`DOOR_STOPPED_BUILD=off` turns all of it off. ⛔ No function here raises or makes a model call. A turn whose build runs
does exactly what it did.
"""
from __future__ import annotations

import os
import re
from typing import Any, Callable, List, Mapping, Optional, Tuple

#: the self-check's finding for a run that stopped on the chart's bars (`door_self_verify._threw`)
STOPPED_CODE = "runtime-error"
#: `DOOR_STOPPED_BUILD=off`: a stopped build is repaired, shipped and answered as before this module
ON_ENV = "DOOR_STOPPED_BUILD"
#: the words every such reply carries, and the next turn knows it by
STOPPED_MARK = "stopped with an error on this chart"
REPLY = ("This indicator does not run yet: it {mark}, so it draws nothing here. What went wrong: {why}. "
         "Reply \"fix it\" and I will repair it.")
#: a follow-up whose new version stopped, over an indicator that was not: the change is not applied (never `STOPPED_MARK`:
#: the indicator the member keeps did not stop)
KEPT_REPLY = ("I did not apply that change: the new version stopped with an error when I ran it on this chart, so it "
              "would draw nothing. What went wrong: {why}. I left the indicator as it was. Ask again in other words, "
              "or for a smaller change, and I will try again.")
#: what a member reads of an error whose engine words are code
UNSAID = "the script has an error that only shows when it runs on this chart's bars"
#: the longest line of the program quoted to the writer
LINE_MAX = 200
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
    (re.compile(r"a choice setting needs options"),
     lambda m: "one of its settings offers a choice with fewer than two options, and a choice needs at least two"),
    (re.compile(r"\bis not defined\b|\bis not a function\b|\bcannot read propert|\bnot a function\b", re.I),
     lambda m: "the script uses a name or a value that is not there when it runs"),
)


def on() -> bool:
    """Is this module's behaviour on (`ON_ENV`; on unless switched off)?"""
    return (os.environ.get(ON_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


def _stopped_findings(findings: Any) -> List[Any]:
    try:
        return [f for f in findings or () if getattr(f, "code", None) == STOPPED_CODE]
    except Exception:                                  # noqa: BLE001 -- a check never breaks a turn
        return []


def stopped(findings: Any) -> bool:
    """Did the run on the chart's own bars stop (`STOPPED_CODE` among ``findings``)? Never when switched off (`on`).
    Never raises."""
    return on() and bool(_stopped_findings(findings))


def first(findings: Any) -> List[Any]:
    """``findings`` with the stop before every other one, the rest in their order: a repair note names its first three
    (`door_self_verify.repair_note`), and a build that does not run is never the fourth."""
    try:
        found = list(findings or ())
        return _stopped_findings(found) + [f for f in found if getattr(f, "code", None) != STOPPED_CODE]
    except Exception:                                  # noqa: BLE001
        return list(findings or ()) if isinstance(findings, (list, tuple)) else []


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
        from api.services import door_finding_words    # noqa: PLC0415 -- what a member's sentence never holds
        if door_finding_words.reads_as_code(text) or door_finding_words.machine_words(text):
            return UNSAID
        text = text.replace('"', "'").rstrip(".")
        if len(text) > QUOTE_MAX:
            text = text[:QUOTE_MAX + 1].rsplit(" ", 1)[0].rstrip(" ,;:(") + " ..."
        return "the chart's engine reported \"" + text + "\""
    except Exception:                                  # noqa: BLE001
        return "the chart's engine gave no reason"


def reply_for(verdict: Any) -> Optional[str]:
    """The whole reply of a build whose run on the chart's bars stopped, or None for any other build (one that ran, or
    one the check could not run): that it does not run yet, the error in plain words, and that "fix it" repairs it."""
    try:
        findings = getattr(verdict, "findings", None)
        if not getattr(verdict, "ran", False) or not stopped(findings):
            return None
        return REPLY.format(mark=STOPPED_MARK, why=plain(engine_words(findings)))
    except Exception:                                  # noqa: BLE001
        return None


def kept_reply(prior: Any, verdict: Any, check: Callable[[str], Any]) -> Optional[str]:
    """The whole reply of a FOLLOW-UP whose new version stopped (``verdict``) when the indicator it changes (``prior``)
    is not itself known to be broken: the change was not applied, why in plain words, the indicator is as it was, and
    what to do. None for a first build, for a new version that did not stop, and when ``prior`` carries a problem or
    ``check(its source)`` (the run on this chart's bars) stops too: then the new version ships saying so (`reply_for`),
    where "fix it" can reach it. Never raises."""
    try:
        findings = getattr(verdict, "findings", None)
        if not getattr(verdict, "ran", False) or not stopped(findings):
            return None
        if not isinstance(prior, Mapping) or prior.get("problem"):
            return None
        source = prior.get("source")
        if not isinstance(source, str) or not source.strip():
            return None
        if _stopped_findings(getattr(check(source), "findings", None)):
            return None
        return KEPT_REPLY.format(why=plain(engine_words(findings)))
    except Exception:                                  # noqa: BLE001 -- the new version ships saying it stopped
        return None


_CALL_SAID = re.compile(r"\bbar((?:\.[A-Za-z_]\w*)+)\(\s*(?:(['\"])([^'\"]{1,40})\2)?")
_INPUT_SAID = re.compile(r"\b(?:inputs|outputs)\.([A-Za-z_$][\w$]*)")
_NAME_SAID = re.compile(r"(?:^|[\s'\"`(])([A-Za-z_$][\w$]*) is not (?:defined|a function)")


def offending_line(source: Any, words: Any) -> Optional[Tuple[int, str]]:
    """``(line number, the line)`` of the program that raised the engine's message ``words``, read from what the
    message names: the call (`bar.tf("W", ...)`: the first line that makes that call with that first text, else the
    first that makes the call), the setting or output (`inputs.htf`: the line that declares it), or the name that is
    not defined. None when the message names nothing the program holds: never a guess."""
    try:
        if not isinstance(source, str) or not isinstance(words, str) or not words.strip():
            return None
        wanted: List[str] = []
        call = _CALL_SAID.search(words)
        if call:
            method = re.escape(call.group(1).rsplit(".", 1)[-1])
            if call.group(3):
                wanted.append(rf"\.{method}\(\s*['\"`]{re.escape(call.group(3))}['\"`]")
            wanted.append(rf"\.{method}\(")
        declared = _INPUT_SAID.search(words)
        if declared:
            wanted.append(rf"(?<![\w$.]){re.escape(declared.group(1))}\s*:")
        named = _NAME_SAID.search(words)
        if named:
            wanted.append(rf"(?<![\w$.]){re.escape(named.group(1))}(?![\w$])")
        lines = source.splitlines()
        for pattern in wanted:
            rx = re.compile(pattern)
            for n, line in enumerate(lines, 1):
                if rx.search(line):
                    text = " ".join(line.split())
                    return n, text if len(text) <= LINE_MAX else text[:LINE_MAX].rsplit(" ", 1)[0] + " ..."
        return None
    except Exception:                                  # noqa: BLE001
        return None


def repair_note(note: Any, source: Any, findings: Any) -> Any:
    """``note`` (the self-check's repair request, `door_self_verify.repair_note`) for a build that stopped: that it does
    not run at all and is fixed before anything else, and the line of the program that raised the engine's message
    when it can be read (`offending_line`). ``note`` as given for a build that did not stop."""
    try:
        if not isinstance(note, str) or not stopped(findings):
            return note
        said = " This build does not run at all, so nothing it describes is drawn: fix this before anything else."
        at = offending_line(source, engine_words(findings))
        if at:
            said += f" The engine's message comes from line {at[0]} of the program: `{at[1]}`."
        return note + said
    except Exception:                                  # noqa: BLE001
        return note


#: the chart codes a financial read is placed on by its own bars (`otherSymbols.js::financialTimeframeCode`); an
#: intraday chart reads it another way (the last finished day) and is not judged here
_PLACED_ON = {"D": "daily", "1D": "daily", "W": "weekly", "1W": "weekly", "M": "monthly", "1M": "monthly"}


def unserved_problem(data_ids: Any, chart: Any, catalogue: Callable[[], Any]) -> Optional[str]:
    """⭐⭐ (2026-12-22, a weekly chart's earnings marks: the whole script was refused on the member's chart, and the
    check, which cannot run a build that reads data, had said only "I couldn't test this one") A FINANCIAL READ THE
    CHART SERVES ON OTHER TIMEFRAMES ONLY, on this daily, weekly or monthly chart: the sentence its repair is sent, or
    None. The chart's own rule (`otherSymbols.js::financialDecision`: the catalogue's ``charts`` of the read does not
    hold the chart's code, so it is refused by name and the script stops), read from the same catalogue
    (``catalogue()``: `definition_conversation.formula_data_reads`). Never for a read with no ``charts``, another
    family, or an intraday chart. Never raises."""
    try:
        if not on() or not isinstance(chart, Mapping):
            return None
        here = _PLACED_ON.get(str(chart.get("tf") or "").strip().upper())
        if not here:
            return None
        reads = catalogue()
        out: List[str] = []
        only: List[str] = []
        for value in data_ids or ():
            entry = reads.get(value) if isinstance(value, str) and isinstance(reads, Mapping) else None
            charts = entry.get("charts") if isinstance(entry, Mapping) else None
            if not isinstance(entry, Mapping) or entry.get("family") != "financial" or not isinstance(charts, list):
                continue
            served = [_PLACED_ON[c] for c in charts if c in _PLACED_ON]
            if not served or here in served:
                continue
            out.append(value)
            only = only or served
        if not out:
            return None
        return (f"data lists {', '.join(out[:5])}, which is served on a {' or '.join(only)} chart only, and this chart is "
                f"{here}: the chart refuses that read and the whole script stops, so nothing draws. Do not read it "
                f"here: build every part that does not need it, use a read this {here} chart serves for the rest "
                "where one exists, and otherwise leave that part out and say so in `reply` and `not_built`")
    except Exception:                                  # noqa: BLE001 -- the build goes on to its other checks
        return None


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
        if not on() or not isinstance(prior, Mapping) or prior.get("problem") or not told_it_stopped(turns):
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
