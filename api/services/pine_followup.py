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
    the JavaScript lane (2026-12-11, for a script the DOOR had chosen Pine for), and no reply said so.

⭐⭐ (2026-12-22, rig drive of this module's first form, 2 reps of 3 ideas) KEEPING THE PINE WAS NOT ENOUGH. That form kept
the Pine edit whenever the chart already could not draw the carried script: the routing held (Pine kept in 5 of 6 runs,
0 of 6 before) and two of the three ideas graded LOWER, because the Pine it kept was Pine the chart refuses or draws
in part. So the member's Pine is kept ONLY when the chart draws all of it (`ruling`, after the edit and the lane's own
one repair):

  (a) the edited script draws: it ships (`pine_followup_edit`);
  (b) it does not, and neither did the script the member had (or that cannot be known): the fault is not the edit. The
      JavaScript lane writes it, as before, and the reply says what that is (`CANNOT_RUN_LINE`: a rewrite in the chart's
      own script language, why, the Pine script untouched; for a strategy `STRATEGY_LINE`: its trade numbers are its
      own, never the Pine strategy's) (`pine_followup_cannot_run`);
  (c) it does not, and the script the member had DID draw: the edit broke it. The change is not applied, the member
      keeps the working script and reads why (`NOT_APPLIED`, the words of `door_stopped_build.KEPT_REPLY`), with no
      further call (`pine_followup_edit_refused`).

What the door knows of the carried script is its source alone (`definition_conversation.carried_script`: no check result
rides with it), so "did it draw" is one run of the same check on that source (`door_self_verify.verify_pine`: an engine
run, no model call), made only when the edited script does not draw. A check that did not run is "not known": (b).

⭐⭐ (2026-12-24, offline replay of the rig drive of f764e6b1) AN EDIT WHOSE OWN CHECK DID NOT RUN IS NOT KNOWN TO DRAW.
An empty findings list was read as "draws": three follow-ups shipped Pine whose check had stopped on another symbol's
data, the chart drew none of it, and master had sent the same follow-ups to a JavaScript rewrite that drew. So:

  (d) on a follow-up this module took from the intent read (``pine_followup_read``: master wrote those in JavaScript),
      an edit whose check did not run (no ``verified`` on the answer) is handed to the JavaScript lane as (b), said with
      `CANNOT_RUN_UNKNOWN_LINE` (`not_known`). The carried script is NOT checked for it: nothing a pass of the original
      could show makes the edit drawable. The check ran on the original's source with the same chart, bars, store
      and engine that could not run the edit, so the gap is the edit's own (a new symbol read, a form the check cannot
      run), and the outcome cannot depend on that run, so it would cost an engine run for nothing. Where no rewrite
      is made (Pine asked by name, no call left, the rewrite failed) the Pine edit ships with the lane's own "could not
      test" line (`door_self_verify.SELF_CHECK_UNFINISHED_LINE`), never as checked (`pine_followup_unchecked`). A plain
      edit (one the intent read itself took as an edit) is untouched: as on master, it ships as the lane wrote it.

Kill switch: ``DOOR_PINE_FOLLOWUP=off`` (the routing and the replies exactly as before). ⛔ NEVER RAISES.
"""
from __future__ import annotations

import os
import re
from typing import Any, Dict, Mapping, Optional

ENV = "DOOR_PINE_FOLLOWUP"

#: (b) said when the JavaScript lane answers a follow-up about a Pine script this chart could not draw before the edit
#: either (UCT's words, whatever the model wrote). ``does``: "run" / "draw all of"; ``what``: the check's own plain fact
CANNOT_RUN_LINE = ("This is a rewrite in the chart's own script language (UCT JavaScript), because this chart cannot yet "
                   "{does} your Pine script{what}. Your Pine script is unchanged and still yours: it is the one above in "
                   "this conversation.")
#: (b) the same when the carried script could not be checked: only the changed script is spoken of
CANNOT_RUN_UNKNOWN_LINE = ("This is a rewrite in the chart's own script language (UCT JavaScript), because this chart "
                           "cannot draw your Pine script with this change in it. Your Pine script is unchanged and still "
                           "yours: it is the one above in this conversation.")
#: (b) for a strategy: a home-made count of trades is never the Pine strategy's backtest
STRATEGY_LINE = ("Any trade numbers the rewrite shows come from a simpler backtest of its own, so they are not your Pine "
                 "strategy's results.")
#: ...and what that count leaves out, said only for what BOTH sources show: the Pine strategy sets it, the rewrite never
#: names it
LEAVES_OUT_LINE = "It leaves out your strategy's {what}."
#: (c) the change that broke a working script is not applied (the words of `door_stopped_build.KEPT_REPLY`, unmerged)
NOT_APPLIED = ("I did not apply that change: {why}. I left your Pine script as it was. Ask again in other words, or for "
               "a smaller change, and I will try again.")
#: (c) why, by the check's first finding on the changed script
NOT_APPLIED_WHY = {
    "runtime-error": "the new version stopped with an error when I ran it on this chart",
    "chart-refuses": "this chart refused the new version when I ran it, so none of it would show",
    "drawings-none": "with it, the script's drawings showed nothing on this chart's bars",
}
NOT_APPLIED_PART = "with it, this chart does not draw all of the script"

#: what a Pine strategy sets that a home-made backtest may not count: (the words, set in the Pine source, named in the
#: rewrite). Read from the two sources, never guessed.
_STRATEGY_SETS = (
    ("commission", re.compile(r"\bcommission_(?:value|type)\s*="), re.compile(r"commission|\bfees?\b|\bcosts?\b", re.I)),
    ("slippage", re.compile(r"\bslippage\s*="), re.compile(r"slip", re.I)),
    ("partial exits", re.compile(r"\bqty_percent\s*="),
     re.compile(r"partial|percent|pct|half|portion|fraction|scale|qty|\btp\d", re.I)),
    ("pyramiding", re.compile(r"\bpyramiding\s*=\s*[1-9]"), re.compile(r"pyramid|\badd|layer|stack|entries|units", re.I)),
)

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


def _listed(items: Any) -> str:
    items = list(items)
    return items[0] if len(items) == 1 else ", ".join(items[:-1]) + " and " + items[-1]


def left_out(pine: Any, js: Any) -> list:
    """What the Pine strategy ``pine`` sets that the rewrite ``js`` never names (`_STRATEGY_SETS`). [] when either source
    cannot be read. Never raises."""
    try:
        if not isinstance(pine, str) or not isinstance(js, str) or not js.strip():
            return []
        code = _code_only(pine)
        return [said for said, sets, named in _STRATEGY_SETS if sets.search(code) and not named.search(js)]
    except Exception:                              # noqa: BLE001
        return []


def _named(findings: Any) -> str:
    """What the check's first cannot-draw finding NAMES, as a member reads it (`door_self_verify.member_sentence`); ""
    for the general refusal, a stopped run, or words that are not plain."""
    try:
        from api.services import door_finding_words as plainly
        from api.services import door_self_verify as dsv
        for f in findings or []:
            if f.code not in dsv.CANNOT_DRAW_CODES:
                continue
            if f.code == "runtime-error" or (f.code == "chart-refuses" and f.key not in dsv.REFUSED_SAYS):
                return ""
            said = dsv.member_sentence(f)
            if said == dsv.NOT_AS_EXPECTED or plainly.machine_words(said) or plainly.reads_as_code(said) or "`" in said:
                return ""
            return said
        return ""
    except Exception:                              # noqa: BLE001
        return ""


class Ruling:
    """What becomes of ONE edit of a carried Pine script (`ruling`). ``after`` / ``before``: how much of the edited /
    the carried script the chart draws (`_level`; ``before`` None when not known). Inert with the switch off, for
    anything that is not a script answer, and on any error: every method then returns what it was given."""

    def __init__(self, live: bool = False, after: int = 0, before: Optional[int] = None, checked: bool = False,
                 named: str = "", prior: Any = None, tags: Any = None, trace: Any = None, unknown: bool = False) -> None:
        self.live, self.after, self.before, self.checked, self.named = live, after, before, checked, named
        self.prior, self.tags, self.trace, self.unknown = prior, list(tags or []), trace, unknown

    def _count(self, route: str) -> None:
        if isinstance(self.trace, dict):
            self.trace[route] = True

    @property
    def not_known(self) -> bool:
        """(d) a follow-up taken from the intent read whose edit's check did not run: it is not known to draw."""
        return self.live and self.unknown

    @property
    def not_applied(self) -> bool:
        """(c) the edit broke a script the chart drew: the change is not applied."""
        return self.live and self.after > 0 and self.before == 0

    def kept(self, edited: Any, revision: Any) -> Any:
        """(c) the answer that changes nothing: the member keeps the working script and reads why (`NOT_APPLIED`). The
        calls the edit cost are carried. ``edited`` itself when it cannot be written."""
        try:
            from api.services import definition_conversation as dcv
            code = next((str(t).split(":", 1)[0] for t in self.tags if str(t).split(":", 1)[0] in NOT_APPLIED_WHY), "")
            answer = dcv.undo_answer(revision, NOT_APPLIED.format(why=NOT_APPLIED_WHY.get(code, NOT_APPLIED_PART)))
            spent = {k: edited[k] for k in ("tokens", "cost_usd", "attempts", "model") if k in edited}
            self._count("pine_followup_edit_refused")
            return {**answer, **spent, "unchanged": True}
        except Exception:                          # noqa: BLE001 -- the edit as written
            return edited

    def line(self, js_source: Any = None) -> str:
        """(b) what the reply of the JavaScript rewrite says, true of what the check found."""
        if self.before:
            what = f": {self.named}" if self.named else ""
            said = CANNOT_RUN_LINE.format(does="run" if self.before == 2 else "draw all of", what=what)
        else:
            said = CANNOT_RUN_UNKNOWN_LINE
        if isinstance(self.prior, Mapping) and self.prior.get("strategy") is True:
            said = f"{said} {STRATEGY_LINE}"
            left = left_out(self.prior.get("source"), js_source)
            if left:
                said = f"{said} {LEAVES_OUT_LINE.format(what=_listed(left))}"
        return said

    def rebuilt(self, written: Any) -> Any:
        """(b) the JavaScript answer, its reply saying what it is (`line`). Unchanged when inert."""
        try:
            if not self.live or not isinstance(written, Mapping):
                return written
            from api.services import script_conversation as sc
            from api.services import script_js_conversation as sjs
            script = written.get("script")
            said = sc.said_with_line(written.get("reply"),
                                     self.line(script.get("source") if isinstance(script, Mapping) else None),
                                     sjs.REPLY_MAX_CHARS)
            env = written.get("envelope")
            self._count("pine_followup_cannot_run")
            return {**written, "reply": said, **({"envelope": {**env, "reply": said}} if isinstance(env, Mapping) else {})}
        except Exception:                          # noqa: BLE001 -- the answer as written
            return written

    def shipped(self, edited: Any) -> Any:
        """The Pine answer that stands, counted by what the check said of it: (a) it draws (`pine_followup_edit`); the
        check did not run (`pine_followup_unchecked`); or it does not draw and no rewrite was made, so it stands with
        its honest line as before (`pine_followup_undrawn`). ``edited`` is never changed."""
        if self.live:
            self._count("pine_followup_undrawn" if self.after else
                        "pine_followup_edit" if self.checked else "pine_followup_unchecked")
        if self.not_known:
            return untested(edited)
        return edited


def untested(edited: Any) -> Any:
    """(d) the Pine answer with the lane's own "could not test" line (`door_self_verify.SELF_CHECK_UNFINISHED_LINE`),
    once. ``edited`` itself when it cannot be written. Never raises."""
    try:
        from api.services import door_self_verify as dsv
        from api.services import script_conversation as sc
        reply = edited.get("reply")
        if not isinstance(reply, str) or dsv.SELF_CHECK_UNFINISHED_LINE in reply:
            return edited
        said = sc.said_with_line(reply, dsv.SELF_CHECK_UNFINISHED_LINE)
        env = edited.get("envelope")
        return {**edited, "reply": said, **({"envelope": {**env, "reply": said}} if isinstance(env, Mapping) else {})}
    except Exception:                              # noqa: BLE001 -- the answer as written
        return edited


def ruling(prior: Any, edited: Any, words: Any, chart: Any, user_id: Any = None,
           trace: Optional[Dict[str, Any]] = None) -> Ruling:
    """The ruling on the answer ``edited`` of an edit of the carried Pine script ``prior``, from the check the lane ran
    on the script it shipped (``trace["script"]["verify_findings"]``). The carried script is checked the same way
    (`door_self_verify.verify_pine`: one engine run, no model call) only when the edited one does not draw. Never
    raises (an inert ruling: the turn as before this module)."""
    try:
        if (not on() or not isinstance(prior, Mapping) or prior.get("lane") != "pine"
                or not isinstance(prior.get("source"), str) or not isinstance(edited, Mapping) or not edited.get("ok")
                or not isinstance(edited.get("script"), Mapping)):
            return Ruling()
        from api.services import door_self_verify
        from api.services import runtime_definitions
        tags = ((trace or {}).get("script") or {}).get("verify_findings") or []
        after = _level(tags)
        checked = isinstance(edited.get("verified"), Mapping)
        if not after:
            # (d) no finding, and no check either, on a follow-up taken from the intent read: not known to draw
            read = isinstance(trace, Mapping) and trace.get("pine_followup_read") is True
            return Ruling(True, 0, None, checked, "", prior, tags, trace, unknown=read and not checked)
        verdict = door_self_verify.verify_pine(prior["source"], words, chart,
                                               runtime_permitted=runtime_definitions.pane_permitted(None, user_id))
        if not verdict.ran:
            return Ruling(True, after, None, True, "", prior, tags, trace)
        before = _level([door_self_verify.finding_tag(f) for f in (verdict.findings or [])])
        return Ruling(True, after, before, True, _named(verdict.findings) if before else "", prior, tags, trace)
    except Exception:                              # noqa: BLE001 -- the turn as before
        return Ruling()
