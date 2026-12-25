"""⭐⭐ (2026-12-24, rig set d multi_timeframe-D001) A BUILD THAT STOPS WITH AN ERROR ON THE CHART'S BARS.

A sample of the JavaScript lane delivered a build that does not run, on both turns of a conversation:

  * the first build RAN and was sent back once for a wording finding that is not part of the run's verdict (a part of the
    ask the code did not name). The repair read a higher intraday timeframe's time to spot a new period, which the engine
    answers on daily, weekly and monthly timeframes only, so it stopped on the first bar and drew nothing. The draft that
    ran was held as the fallback, but `door_repair_choice.repair_is_worse` weighs the draft by its RUN's findings alone
    (none), so the repair shipped;
  * the reply then described the lines and the candles as drawn, with "some or all of it may not draw" after them.

Four small rules, no model call of their own:

  0. a build that stops with an error is repaired whenever a call fits the turn (`must_repair`), not only inside the
     hint budget: of 44 stored builds delivered with a run that threw, 28 came from ONE writing call (most of 20 to
     36 s, the turn's ceiling far off) and were never sent back;
  1. a repair that stops with an error where the draft it replaced ran is never shipped over it: the draft is
     (`keeps_draft`), whatever finding sent it back;
  2. a repair note for that one engine rule names the rule and the read that does the job (`with_repair_hint`): the
     engine's own sentence says what may not be read, not how to read a closed period of that timeframe;
  3. a build that still stops with an error is answered plainly (`said`): it does not run yet, so none of it shows, and
     why when the engine's rule is one a member can be told in plain words. No sentence describing its drawings stays.

Kill switch: `DOOR_THREW_PLAIN=off` (each rule then answers as before). Never raises.
"""
from __future__ import annotations

import os
import re
from typing import Any, Optional, Sequence

ENV = "DOOR_THREW_PLAIN"
CODE = "runtime-error"

#: the engine's refusal of a period's date or time on an intraday timeframe (`jsLane/prelude.js`, ``bar.tf``), as the
#: check carries it in the finding's sentence
_INTRADAY_TIME = re.compile(r"""bar\.tf\("(\d+)", "(?:time|day)"\): a period's date is read on 'D', 'W' and 'M' only""")

#: told to the writer with the check's own note, for that one rule
INTRADAY_TIME_HINT = (
    "The chart answers a period's time or date (`bar.tf(code, 'time')`, `bar.tf(code, 'day')`) only for 'D', 'W' and "
    "'M'; for a minutes code such as '{tf}' that read stops the program. Never spot a new {tf}-minute period by its time: "
    "an average or oscillator of that timeframe is `bar.tfTa('{tf}', name, src, len)` (`bar.tfTa('{tf}', 'ema', 'close', "
    "20)`), which reads its closed bars only and never repaints, and its closed values are `bar.tf('{tf}', src, k)`.")

#: the member's words for a build that does not run
DOES_NOT_RUN = "This build does not run on this chart yet, so none of it shows: it stops with an error on these bars."
#: ...why, for the intraday rule
INTRADAY_TIME_WHY = ("It reads the time of a {tf}-minute bar, and the chart gives a period's time only for daily, weekly "
                     "and monthly bars.")
#: ...and what the member can do next
ASK_FOR_FIX = "Ask for a fix and UCT will rewrite that part."


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def throws(findings: Any) -> bool:
    """Does one of ``findings`` say the run stopped with an error (`door_self_verify._threw`)?"""
    try:
        return any(getattr(f, "code", None) == CODE for f in findings or ())
    except Exception:                                  # noqa: BLE001
        return False


def must_repair(findings: Any) -> bool:
    """Rule 0: a build that stops with an error shows nothing, so its one repair is sent whenever a call fits the turn
    (`definition_conversation.another_call_fits`), not only inside the hint budget."""
    return on() and throws(findings)


def keeps_draft(draft: Any, shipped: Any) -> bool:
    """Rule 1: ``draft`` and ``shipped`` are the two builds' checks (`door_self_verify.Verdict`). True when the build
    about to ship stops with an error and the draft it replaced RAN without one: the draft ships. A draft whose check
    did not run proves nothing and is not preferred."""
    try:
        return (on() and shipped is not None and draft is not None and bool(getattr(draft, "ran", False))
                and throws(getattr(shipped, "findings", None)) and not throws(getattr(draft, "findings", None)))
    except Exception:                                  # noqa: BLE001
        return False


def intraday_time_read(findings: Any) -> Optional[str]:
    """The minutes code of a period time read the engine refused (``"60"``), or None."""
    try:
        for f in findings or ():
            if getattr(f, "code", None) == CODE:
                m = _INTRADAY_TIME.search(str(getattr(f, "sentence", "") or ""))
                if m:
                    return m.group(1)
    except Exception:                                  # noqa: BLE001
        pass
    return None


def with_repair_hint(note: Any, findings: Sequence[Any]) -> Any:
    """Rule 2: ``note`` (a self-check repair note) with the rule and the read that does the job, when one of
    ``findings`` is the engine's refusal of an intraday period's time. ``note`` as given otherwise."""
    try:
        tf = intraday_time_read(findings) if on() and isinstance(note, str) else None
        if not tf:
            return note
        hint = INTRADAY_TIME_HINT.format(tf=tf)
        return note if hint in note else f"{note} {hint}"
    except Exception:                                  # noqa: BLE001
        return note


def said(verdict: Any) -> Optional[str]:
    """Rule 3: the whole reply for a build whose check on the chart's bars stopped with an error, or None (it ran, or
    was not checked). It says the build does not run yet and that none of it shows, why when the engine's rule is one
    said in plain words, and what to do next; never what the build would draw."""
    try:
        if not on() or verdict is None or not getattr(verdict, "ran", False):
            return None
        findings = getattr(verdict, "findings", None)
        if not throws(findings):
            return None
        tf = intraday_time_read(findings)
        why = INTRADAY_TIME_WHY.format(tf=tf) if tf else ""
        return " ".join(x for x in (DOES_NOT_RUN, why, ASK_FOR_FIX) if x)
    except Exception:                                  # noqa: BLE001
        return None
