"""(2026-12-24, shortfall rank class #1 "the last signal never fires", read against the stored builds) ONE STATE, ONE DATE;
AND A MARK THAT FIRED IS SAID BEFORE ONE THAT DID NOT.

The rank read four staged-setup builds (arm, then buy) as "the buy never fires": the check line under each named the arming
twice and never the buy. Run again on the same bars, every one of the four fired its buy (one or two times); the line had
left it out. `door_self_verify.verified_line` says the first two marks it is given, and these builds declare the armed state
TWICE, as a shaded background and as a marker on the bar it arms, so both slots went to one state, with two different
"most recently" dates for one event (a background's newest bar is the last bar it is on, a marker's is the bar it arms):
"`Armed` fired 3 times, most recently 2 Dec; `Setup armed` fired 3 times, most recently 21 Oct". The fourth build also
put a cancel mark that never fired in the second slot, ahead of the buy that did.

Two rules, read off the run's own columns (no model call, no reading of the program):

* `same_state`: a background whose every stretch begins on a bar a marker of the same build fired on (or `ONSET_LAG`
  bars after it), with as many stretches as the marker has fires, shows the same state as that marker. Its event carries
  ``same_as`` (the marker's key), and the line says the state once, by the marker, whose date is the day it began.
* `ordered`: the marks that fired come first, each group in the build's own order, so a silent mark never takes a slot
  from one that fired; a silent one is still said, after them (the 2026-12-21 rule). An alert, which draws nothing,
  keeps a slot it already holds (`with_alert_said` puts an asked alert first).

Nothing else moves: two marks that both fired and are not one state are said as before, and a third that fired is still
left out. ``DOOR_SAID_ONCE=off``: the line as it was. Never raises."""
from __future__ import annotations

import math
import os
from typing import Any, Dict, List, Mapping, Sequence

ENV = "DOOR_SAID_ONCE"
#: a background may begin this many bars after the bar its marker fired on (a state set on the arming bar's close and
#: shown from the next bar)
ONSET_LAG = 1


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def _fired(col: Any) -> List[int]:
    return [i for i, v in enumerate(col or []) if isinstance(v, (int, float)) and not isinstance(v, bool)
            and math.isfinite(v) and v != 0]


def _starts(fired: Sequence[int]) -> List[int]:
    return [i for n, i in enumerate(fired) if n == 0 or i != fired[n - 1] + 1]


def same_state(outputs: Mapping[str, Mapping[str, Any]], columns: Mapping[str, Any]) -> Dict[str, str]:
    """``{background key: marker key}`` for each shown background that shows the same state as a shown marker of the same
    build: as many stretches as the marker has fires (at least one), each beginning on a bar the marker fired on or
    `ONSET_LAG` bars after it. {} when switched off or on any doubt. Never raises."""
    try:
        if not on():
            return {}
        shown = {str(k): s for k, s in (outputs or {}).items() if isinstance(s, Mapping) and not s.get("hidden")}
        marks = {k: set(_fired(columns.get(k))) for k, s in shown.items() if s.get("type") == "marker"}
        out: Dict[str, str] = {}
        for key, spec in shown.items():
            if spec.get("type") != "background":
                continue
            starts = _starts(_fired(columns.get(key)))
            if not starts:
                continue
            for mark, at in marks.items():
                if len(at) == len(starts) and all(any(s - d in at for d in range(ONSET_LAG + 1)) for s in starts):
                    out[key] = mark
                    break
        return out
    except Exception:                                  # noqa: BLE001 -- not read: said as before
        return {}


def mark_same(events: List[Dict[str, Any]], outputs: Mapping[str, Mapping[str, Any]], columns: Mapping[str, Any]) -> None:
    """Each background event that `same_state` pairs with a marker gets ``same_as`` (the marker's key). Never raises."""
    try:
        pairs = same_state(outputs, columns)
        for e in events:
            if e.get("key") in pairs:
                e["same_as"] = pairs[e["key"]]
    except Exception:                                  # noqa: BLE001
        return


def ordered(events: Sequence[Mapping[str, Any]]) -> List[Mapping[str, Any]]:
    """The events the line may say, in the order it says them: a background whose marker is among them left out (one
    state, one date), then the marks that fired before those that did not. As given when switched off. Never raises."""
    try:
        events = list(events)
        if not on():
            return events
        keys = {e.get("key") for e in events}
        kept = [e for e in events if not (e.get("same_as") and e.get("same_as") in keys)]
        # an alert draws nothing and is never a mark: it keeps a slot it holds (first where the ask names an alert)
        held = [id(e) for e in kept[:2] if e.get("unmarked")]
        return ([e for e in kept if e.get("count") or id(e) in held]
                + [e for e in kept if not (e.get("count") or id(e) in held)])
    except Exception:                                  # noqa: BLE001
        return list(events)


def quiet_tail(said: Sequence[Mapping[str, Any]], before: int) -> int:
    """How many of the said marks, at the end, never fired (they follow the scroll-back clause); ``before`` (the line's own
    count of them) when switched off. Never raises."""
    try:
        if not on():
            return before
        n = 0
        for e in reversed(list(said)):
            if e.get("count"):
                break
            n += 1
        return before if n == len(said) else n        # (none fired: nothing comes before them)
    except Exception:                                  # noqa: BLE001
        return before
