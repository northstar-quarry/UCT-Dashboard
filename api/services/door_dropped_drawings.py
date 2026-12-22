"""(2026-12-22) MORE DRAWINGS OF A KIND THAN THE CHART KEEPS: said in the reply, from the check's own longer run.

A JavaScript chart keeps an indicator's newest `maxDrawings` drawings of each kind and drops the older ones
(`prelude.js::__oadd`); the run answers how many are missing, by kind, as `dropped` (`script_server_lane.run`). The
member's chart says so beside the indicator; the reply said nothing, so a build that marks every event read as one that
marks them all.

⛔ ONLY FROM THE RUN ON THE CHART'S LONGER HISTORY (`door_self_verify.verify_js`, its `history()` run). The check's first
run reads fewer bars than the chart: nothing dropped there proves nothing about the chart, so this never says "nothing is
dropped", and it names the bars its count is of (the chart may hold more, and drop more).
⛔ NOT A FINDING AND NEVER A REPAIR: the member may want only the newest ones, and the chart draws them.
"""
from __future__ import annotations

from typing import Any, Dict, Mapping, Optional

#: the kinds a run counts, in the order they are said, each in the member's words (the chart's own:
#: `scriptDrawings.js::KIND_WORDS`)
KIND_WORDS = {"label": ("label", "labels"), "box": ("box", "boxes"), "line": ("line", "lines"),
              "table": ("table", "tables"), "linefill": ("fill between lines", "fills between lines"),
              "polyline": ("path", "paths")}
FACT = "dropped_drawings"


def fact(run: Any, bars: int) -> Optional[Dict[str, Any]]:
    """``{"bars", "kept", "dropped": {kind: n}}`` for a run on the chart's longer history that dropped drawings, else
    None. Never raises."""
    try:
        from api.services import script_server_lane as ssl
        got = run.get("dropped") if isinstance(run, Mapping) else None
        dropped = {k: int(got[k]) for k in KIND_WORDS
                   if isinstance(got, Mapping) and isinstance(got.get(k), int) and not isinstance(got[k], bool) and got[k] > 0}
        if not dropped or int(bars) <= 0:
            return None
        return {"bars": int(bars), "kept": int(ssl.drawing_caps()["maxDrawings"]), "dropped": dropped}
    except Exception:                                  # noqa: BLE001 -- a note is never a failure
        return None


def _listed(parts: list) -> str:
    return parts[0] if len(parts) == 1 else ", ".join(parts[:-1]) + " and " + parts[-1]


def said_line(facts: Any) -> Optional[str]:
    """The member's sentence for `fact`, or None. Its opening is `door_self_verify._checked_on`'s, which
    `reply_claims.DOOR_LINE` knows as UCT's own words."""
    try:
        f = facts.get(FACT) if isinstance(facts, Mapping) else None
        if not isinstance(f, Mapping) or not f.get("dropped") or not facts.get("tf"):
            return None
        from api.services import door_self_verify as dsv
        kinds = [k for k in KIND_WORDS if f["dropped"].get(k)]
        one = len(kinds) == 1
        older = [f"{f['dropped'][k]} older {'ones' if one and f['dropped'][k] != 1 else 'one' if one else KIND_WORDS[k][f['dropped'][k] != 1]}"
                 for k in kinds]
        single = one and f["dropped"][kinds[0]] == 1
        return (f"On the last {f['bars']} {dsv.tf_word(str(facts['tf']))} bars, it draws more "
                f"{_listed([KIND_WORDS[k][1] for k in kinds])} than the chart keeps: the newest {f['kept']}"
                f"{'' if one else ' of each'} stay and {_listed(older)} {'is' if single else 'are'} not drawn.")
    except Exception:                                  # noqa: BLE001
        return None
