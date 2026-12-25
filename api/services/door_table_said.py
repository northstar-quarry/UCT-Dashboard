"""(2026-12-25, member's-eye read of the door's replies) A TABLE THE BUILD DREW IS ALWAYS SAID.

A build that puts a table on the chart (`bar.rows`, `bar.table`) often shipped under a reply with no word for it: a
position sizer described its entry and stop lines and never said that a ten-row sizing table sat in the corner; a
backtest's results table went unmentioned because its door line (`door_self_verify.RESULTS_ON_CHART`) is a routine
line that `door_reply_lines` never says, and it is written only for a table of two or more result rows anyway.

Two small steps, no model call:

  * `first_column` reads the run's own tables (`script_server_lane.run`): the first-column text of each row, the
    title row left out (`_is_title`);
  * `said_with` adds ONE plain line to the reply ("On the chart: a table lists Entry, Stop, Shares and Risk / share,
    and 6 more.") when the run drew a table, the reply has no word for one (`SAYS_TABLE`), and the table is new on this
    turn (a first build, or an edit of a build that drew none). Its opening is one `reply_claims.DOOR_LINE` knows as
    UCT's own; it goes before the writer's closing offer (`reply_voice.with_line`).

Only the run's own cells are said, at most `NAMED_MAX` of them; a table whose first column is mostly numbers or dates
(dates, prices) is said by its row count alone. Trace: ``table_said``. Kill switch: ``DOOR_TABLE_SAID=off``. Never raises.
"""
from __future__ import annotations

import os
import re
from typing import Any, Dict, List, Mapping, Optional

ENV = "DOOR_TABLE_SAID"
#: the most row names said; the rest are counted ("and 6 more")
NAMED_MAX = 4
#: the tables of one run read (the first is the one said)
TABLES_READ = 2
#: a name longer than this is not a row name
NAME_MAX_CHARS = 40
#: words a reply uses for a table it describes
#: (a "row" is a table's, unless it is "two closes in a row")
SAYS_TABLE = re.compile(r"\b(?:tables?|grid|panel|dashboard|scoreboard|readout|checklist)\b|(?<!\bin a )\brows?\b", re.I)
#: a build that draws a table (an edit whose earlier build drew none makes the table new)
DRAWS_TABLE = re.compile(r"\bbar\.(?:rows|table)\s*\(")
#: the right-hand title of a two-column table's title row ("Sizing | Value")
_COLUMN_TITLE = re.compile(r"^(?:values?|readings?|results?|now|current|latest|today|levels?|prices?|amounts?|counts?|"
                           r"stats?|numbers?|figures?|data|status)$", re.I)
_DIGIT = re.compile(r"\d")
#: a row name that is a number or a date ("2025-03-07", "7 Mar 2025", "Mar 7"), not a word
_NUMBERED = re.compile(r"^[^A-Za-z]*$|^\W*\d{1,2} [A-Z][a-z]{2}(?: \d{2,4})?\W*$|^\W*[A-Z][a-z]{2} \d{1,2}(?:,? \d{4})?\W*$")
LINE = "On the chart: a table lists {listed}."
ROWS_LINE = "On the chart: a table of {n} rows."


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def _is_title(first: List[str], ncols: int) -> bool:
    """Is a table's first row its title row? No number in it, and either three or more columns (a row of column
    titles), or two whose right-hand one is a column title ("Value", "Reading")."""
    if any(_DIGIT.search(t) for t in first):
        return False
    if ncols >= 3:
        return True
    return ncols == 2 and len(first) == 2 and bool(_COLUMN_TITLE.match(first[1].strip()))


def first_column(drawings: Any) -> List[List[str]]:
    """The first-column text of each row of the run's tables (at most `TABLES_READ`), in row order, the title row left
    out. ``drawings``: the run's drawings as the sandbox hands them over. [] when it drew none. Never raises."""
    out: List[List[str]] = []
    try:
        for d in drawings if isinstance(drawings, list) else []:
            if not isinstance(d, Mapping) or d.get("kind") != "table" or len(out) >= TABLES_READ:
                continue
            grid: Dict[int, Dict[int, str]] = {}
            for c in d.get("cells") or []:
                q = c.get("props") if isinstance(c, Mapping) and isinstance(c.get("props"), Mapping) else {}
                if isinstance(c.get("row"), int) and isinstance(c.get("col"), int) and isinstance(q.get("text"), str):
                    grid.setdefault(c["row"], {})[c["col"]] = q["text"].strip()
            if not grid:
                continue
            ncols = 1 + max(col for cells in grid.values() for col in cells)
            rows = [cells for _, cells in sorted(grid.items())]
            if len(rows) >= 2 and _is_title([rows[0][k] for k in sorted(rows[0])], ncols):
                rows = rows[1:]
            names = [str(cells.get(0) or "").rstrip(" :") for cells in rows]
            out.append([n for n in names if n])
    except Exception:                                  # noqa: BLE001 -- nothing is read
        return []
    return out


def line_for(names: List[str]) -> Optional[str]:
    """The one line about a table whose rows are ``names``. None for none."""
    if not names:
        return None
    if sum(1 for n in names if _NUMBERED.match(n)) * 2 > len(names) or any(len(n) > NAME_MAX_CHARS for n in names[:NAMED_MAX]):
        return ROWS_LINE.format(n=len(names)) if len(names) > 1 else None
    shown, more = names[:NAMED_MAX], len(names) - NAMED_MAX
    if more > 0:
        listed = ", ".join(shown) + f", and {more} more"
    else:
        listed = ", ".join(shown[:-1]) + " and " + shown[-1] if len(shown) > 1 else shown[0]
    return LINE.format(listed=listed)


def said_with(said: Any, record: Any, prior_source: Any, cap: int,
              trace: Optional[Dict[str, Any]] = None) -> Any:
    """``said`` with the one table line when the shipped build's run (``record``: `door_self_verify.run_record`, whose
    ``drawings.tables_listed`` is `first_column`) drew a table that is new on this turn and the reply names none.
    ``prior_source``: the build this turn edits (None for a first build). Unchanged otherwise. Never raises."""
    try:
        if not on() or not isinstance(said, str) or not said.strip() or SAYS_TABLE.search(said):
            return said
        if prior_source and DRAWS_TABLE.search(str(prior_source)):
            return said                                # the table was there before: an edit does not say it again
        drawn = (record or {}).get("drawings") if isinstance(record, Mapping) else None
        tables = (drawn or {}).get("tables_listed") if isinstance(drawn, Mapping) else None
        names = next((t for t in tables or [] if t), None)
        line = line_for(list(names or []))
        if not line:
            return said
        from api.services import reply_voice
        out = reply_voice.with_line(said, line, cap)
        if trace is not None and out != said:
            trace["table_said"] = True
        return out
    except Exception:                                  # noqa: BLE001 -- the reply as it was
        return said
