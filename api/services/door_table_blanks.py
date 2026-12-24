"""⭐⭐ (2026-12-21, set N capability-N042 x6, N134, N086) A TABLE THAT MOSTLY READS "n/a" IS SENT BACK ONCE.

A position-size table whose default stop sat on the wrong side of price read "n/a" on every share count; a table of
dated events read "n/a" on 8 of 9 dates. Both passed the self-check, which counted that a table was drawn and never read
it, and both replies described the numbers as if they were there. Two small steps, no model call:

  * `blanks` reads the run's tables (`script_server_lane.run`): how many of the cells right of the first column answer
    with a number, and how many answer "n/a";
  * `mostly_blank` makes that a finding (code ``table-blank``) for the turn's ONE existing self-check repair when at least
    `MIN_BLANK` cells read "n/a" and they are at least as many as the cells that hold a number. The repair is told what
    to do about it; a table with a few blanks among its numbers is left alone.

⭐⭐ (2026-12-22, rig Tn-P5821-c1 / -c2, capability-N042) THE FINDING IS NEVER LOST. In c1 the table read n/a on 7 of 12
values and the member was told nothing: the build's first call took 30.6 s, a hint repair may start only inside the 45 s
hint budget, and a finding that is not the run's own (`Verdict.findings`) is never said. Two more steps:

  * `whenever_fits`: its one repair is started whenever a repair call fits the turn, as an output that shows nothing is
    (`door_self_verify.SHOWS_NOTHING_CODES`), not only inside the hint budget;
  * `said_with`: the build that SHIPS (unrepaired, or repaired and still mostly n/a) says so in one plain sentence.

In c2 the repair was made and its table said why, but the rewrite also swapped the day's low for one bar's low: the
repair is now told to keep every other read, setting and drawing.

Kill switch: `DOOR_TABLE_BLANKS=off`. Never raises.
"""
from __future__ import annotations

import os
import re
from typing import Any, Dict, List, Mapping, Optional

ENV = "DOOR_TABLE_BLANKS"
#: fewer blank cells than this is a table with a gap, not an empty table
MIN_BLANK = 3
#: what a table writes where it has no value
_BLANK = re.compile(r"^(?:n\s?/\s?a|na|nan|null|none|-{1,2}|\u2014|\u2013)$", re.I)
_NUMBER = re.compile(r"\d")
DETAIL = ("A table that reads n/a at its default settings shows the member nothing. If a default causes it (a stop on "
          "the wrong side of price, a choice that has no value on this chart, a lookback longer than the bars loaded), "
          "choose the default that gives values here. If a value is read from bars the chart does not load, read it from "
          "the series that holds it. What the symbol truly does not have stays n/a: then write the reason in the table "
          "in place of the blanks, and say it in `reply`. Keep every other read, setting and drawing exactly as written.")
CODE = "table-blank"
#: what the member reads when the build that ships still has the table
SAID = "On this chart, at its default settings, {blank} of the {total} values in its table read n/a."


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                              # noqa: BLE001
        return True


def blanks(drawings: Any) -> Optional[Dict[str, Any]]:
    """``{"table": id, "values": n, "blank": m}`` for the run's table with the most "n/a" cells: the cells right of its
    first column that hold a number, and those that read n/a. None when the run drew no table. Never raises."""
    best: Optional[Dict[str, Any]] = None
    try:
        for d in drawings if isinstance(drawings, list) else []:
            if not isinstance(d, Mapping) or d.get("kind") != "table":
                continue
            values = blank = 0
            for c in d.get("cells") or []:
                q = c.get("props") if isinstance(c, Mapping) and isinstance(c.get("props"), Mapping) else {}
                text = q.get("text")
                if not isinstance(c.get("col"), int) or c["col"] < 1 or not isinstance(text, str):
                    continue
                if _BLANK.match(text.strip()):
                    blank += 1
                elif _NUMBER.search(text):
                    values += 1
            if best is None or blank > best["blank"]:
                best = {"table": str(d.get("id") or "table"), "values": values, "blank": blank}
    except Exception:                                  # noqa: BLE001 -- nothing is read
        return None
    return best


def mostly_blank(record: Any) -> List[Any]:
    """`door_self_verify.Finding`s (code ``table-blank``) off a run's record (`door_self_verify.run_record`, whose
    ``drawings.blank`` is `blanks`): [] unless a table is mostly n/a. Never raises."""
    try:
        if not on():
            return []
        from api.services.door_self_verify import Finding
        read = ((record or {}).get("drawings") or {}).get("blank") if isinstance(record, Mapping) else None
        if not isinstance(read, Mapping):
            return []
        from api.services import door_table_dates  # (2026-12-23) n/a only on rows dated before the check's bars
        if read.get(door_table_dates.MARK):
            return []
        blank, values = int(read.get("blank") or 0), int(read.get("values") or 0)
        if blank < MIN_BLANK or blank < values:
            return []
        return [Finding(CODE, str(read.get("table") or "table"),
                        f"on these bars, at its default settings, {blank} of the {blank + values} values its table "
                        f"shows read n/a", detail=DETAIL)]
    except Exception:                              # noqa: BLE001 -- a check never breaks a turn
        return []


def whenever_fits(findings: Any) -> bool:
    """Is a mostly-n/a table among ``findings``? Its repair is started whenever a repair call fits the turn (the caller
    asks `definition_conversation.another_call_fits`), not only inside the hint budget. Never raises."""
    try:
        return any(getattr(f, "code", None) == CODE for f in findings or ())
    except Exception:                              # noqa: BLE001 -- a gate never breaks a turn
        return False


def said_with(said: Any, record: Any) -> Any:
    """``said`` with the one sentence (`SAID`) when the shipped build's run (``record``) has a table that is mostly n/a;
    unchanged otherwise, and when it is already there. Never raises."""
    try:
        found = mostly_blank(record)
        if not found or not isinstance(said, str):
            return said
        read = record["drawings"]["blank"]
        blank, values = int(read["blank"]), int(read["values"])
        line = SAID.format(blank=blank, total=blank + values)
        return said if line in said else f"{said} {line}".strip()
    except Exception:                              # noqa: BLE001 -- the reply stands as written
        return said
