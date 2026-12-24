"""⭐⭐ (2026-12-24, rig set n capability-N042, replay of P6043) A DRAWING FAMILY THE PROGRAM CALLS AND NEVER DRAWS.

A position-size build drew its table and called `bar.line(...)` for a dashed stop line. With its default stop on the
wrong side of price the line's branch was never taken: no line on any bar of the history, and the reply described
the dashed line. The self-check passed it: `door_self_verify.check_js_drawings` says `drawings-none` only when a run
leaves NO drawing at all, and the table was one.

`undrawn` reads the run's own record, no model call: of the drawing families the source calls
(`door_self_verify.js_drawing_families`: label, box, line, table), a family that was never written on any bar
(`door_in_view.recorded`'s ``wrote``, the sandbox's own drawing calls along the run) and is not on the chart after the
last bar, while another family of the same run did draw, is a finding (code ``drawings-family-none``, key the family).

It is judged as `drawings-none` is, never on the short window alone:

* it is a silence code (`door_self_verify.SILENCE_CODES`): kept only when the run on the chart's longer history
  (1,500 daily bars) finds it too, so a line waiting on a rare event that happened in those years is not said;
* it waits on the member (`door_selfcheck_slots.WAITS_CODES`): a family drawn only once a setting that starts empty is
  typed, or a switch that starts off is turned on, is no finding;
* a run that kept no record (an old sandbox, the recorder switched off) says nothing;
* a TABLE never drawn is not judged (`NOT_JUDGED`): on stored rig builds every one was a guard message drawn only on
  the wrong kind of chart ("needs an intraday chart"), so on the right chart it rightly never draws. A table that
  did draw still counts as the family that drew.

It rides the turn's ONE self-check repair (`DETAIL`), and is said with the drawings' own sentence when it ships.

Kill switch: `DOOR_DRAWING_FAMILIES=off`. Never raises.
"""
from __future__ import annotations

import os
from typing import Any, List, Mapping, Sequence

ENV = "DOOR_DRAWING_FAMILIES"
CODE = "drawings-family-none"
#: the families never called undrawn (a table never drawn is a guard message for another kind of chart)
NOT_JUDGED = ("table",)
_PLURALS = {"label": "labels", "box": "boxes", "line": "lines", "table": "tables", "polyline": "paths"}
DETAIL = ("The program calls for these drawings and none was drawn on any bar of the chart's history, while its other "
          "drawings were: the condition that draws them is never met at its default settings (a stop on the wrong "
          "side of price, conditions that cannot all be true, a value that is never set). Choose the default that "
          "draws them on this chart. If they truly wait on an event this chart has not had, say so in `reply`. Keep "
          "every other read, setting and drawing exactly as written.")


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def _plural(kind: str) -> str:
    return _PLURALS.get(kind, kind + "s")


def undrawn(families: Sequence[str], drawings: Any) -> List[Any]:
    """`door_self_verify.Finding`s (code ``drawings-family-none``), one per family in ``families`` (the source's drawing
    calls) that the run (``drawings``: `script_server_lane.run`'s drawing facts) never drew on any bar, when another
    family did draw. [] when the run kept no record of what it drew, or drew nothing at all (`drawings-none`'s case).
    Never raises."""
    try:
        if not on() or not isinstance(drawings, Mapping) or not families:
            return []
        drew = drawings.get("drew")
        if not isinstance(drew, Mapping) or not isinstance(drew.get("wrote"), Mapping):
            return []
        kinds = drawings.get("kinds") if isinstance(drawings.get("kinds"), (list, tuple)) else []
        have = {str(k) for k in kinds} | {str(k) for k in drew["wrote"]}
        if not have:
            return []
        missing = [f for f in families if f not in have and f not in NOT_JUDGED]
        if not missing:
            return []
        did = [f for f in families if f in have] or sorted(have)
        from api.services.door_self_verify import Finding
        others = " and ".join(_plural(k) for k in did[:2])
        return [Finding(CODE, kind, f"its {_plural(kind)} draw nothing on any of these bars, while its {others} do",
                        detail=DETAIL) for kind in missing]
    except Exception:                                  # noqa: BLE001 -- a check never breaks a turn
        return []
