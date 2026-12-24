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

⭐⭐ (2026-12-24, rig set n capability-N042, replay of P6043) A TABLE WHOSE VALUES WERE REPLACED BY ONE MESSAGE ROW. The
same sizing table, written another way, read no n/a at all: with its default stop above price it kept its header
("Risk | $ at risk | Shares | Position") and wrote one row of text under it with every other cell empty, and the check
passed it. `replaced` reads that shape: a header row (text in every cell right of the first, no digit in any) followed,
to the end of the table, only by rows whose first cell is text and whose other cells are all empty. It counts toward
the same finding and the same one repair. A note under real values, a section title with values under it, and a
header with no row under it are not it.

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
#: a message row's first cell is words, not a number or a mark
_WORD = re.compile(r"[A-Za-z]{2}")
DETAIL = ("A table that reads n/a at its default settings shows the member nothing. If a default causes it (a stop on "
          "the wrong side of price, a choice that has no value on this chart, a lookback longer than the bars loaded), "
          "choose the default that gives values here. If a value is read from bars the chart does not load, read it from "
          "the series that holds it. What the symbol truly does not have stays n/a: then write the reason in the table "
          "in place of the blanks, and say it in `reply`. Keep every other read, setting and drawing exactly as written.")
CODE = "table-blank"
#: (2026-12-24) the run's drawing facts key for a table whose values were replaced by a message row (`message_row`)
REPLACED = "message"
#: the most of a message row's text a finding or sentence quotes
MESSAGE_MAX = 80
DETAIL_REPLACED = ("A table that shows one message row in place of its values at its default settings shows the member "
                   "nothing. If a default causes it (a stop on the wrong side of price, a choice that has no value on "
                   "this chart, a lookback longer than the bars loaded), choose the default that gives values here. Only "
                   "what this chart truly cannot have stays a message: then say it in `reply`. Keep every other read, "
                   "setting and drawing exactly as written.")
SAID_REPLACED = "On this chart, at its default settings, its table shows \"{text}\" in place of its values."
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
        blank, values = int(read.get("blank") or 0), int(read.get("values") or 0)
        if blank < MIN_BLANK or blank < values:
            return []
        return [Finding(CODE, str(read.get("table") or "table"),
                        f"on these bars, at its default settings, {blank} of the {blank + values} values its table "
                        f"shows read n/a", detail=DETAIL)]
    except Exception:                              # noqa: BLE001 -- a check never breaks a turn
        return []


def _text(c: Any) -> Optional[str]:
    q = c.get("props") if isinstance(c, Mapping) and isinstance(c.get("props"), Mapping) else {}
    return q.get("text") if isinstance(q.get("text"), str) else None


def replaced(cells: Any) -> Optional[Dict[str, Any]]:
    """``{"text": message, "under": [header cells]}`` when a table's values were replaced by a message: a header row (two
    or more cells right of the first, all text, no digit in any) followed, to the table's end, only by rows whose first
    cell is text and whose other cells are all empty. None for anything else. Never raises."""
    try:
        rows: Dict[int, Dict[int, str]] = {}
        for c in cells or []:
            t = _text(c)
            if isinstance(c, Mapping) and isinstance(c.get("row"), int) and isinstance(c.get("col"), int) and t is not None:
                rows.setdefault(c["row"], {})[c["col"]] = t.strip()
        order = sorted(rows)
        width = max((col for r in rows.values() for col in r), default=0)
        if width < 2:
            return None
        for i in range(len(order) - 2, -1, -1):
            head = rows[order[i]]
            right = [head.get(col, "") for col in range(1, width + 1)]
            if not all(right) or any(_NUMBER.search(x) for x in right):
                continue
            under = [rows[r] for r in order[i + 1:]]
            if not all(_WORD.search(u.get(0, "")) and all(not u.get(col) for col in range(1, width + 1))
                       for u in under):
                return None
            return {"text": under[0][0][:MESSAGE_MAX], "under": [x for x in [head.get(0, "")] + right if x]}
        return None
    except Exception:                                  # noqa: BLE001 -- nothing is read
        return None


def message_row(drawings: Any) -> Optional[Dict[str, Any]]:
    """The first table of a run (`script_server_lane.run`'s drawings) whose values were replaced by a message row
    (`replaced`), with its id (``table``); None when there is none. Never raises."""
    try:
        for d in drawings if isinstance(drawings, list) else []:
            if isinstance(d, Mapping) and d.get("kind") == "table":
                got = replaced(d.get("cells"))
                if got is not None:
                    return {**got, "table": str(d.get("id") or "table")}
    except Exception:                                  # noqa: BLE001 -- nothing is read
        return None
    return None


def replaced_values(record: Any) -> List[Any]:
    """The finding (code ``table-blank``, `DETAIL_REPLACED`) for a run whose table shows a message row in place of its
    values (the record's ``drawings.message``, `message_row`): [] when there is none, when the table already makes the
    mostly-n/a finding (one finding for one table), or switched off. Never raises."""
    try:
        if not on() or mostly_blank(record):
            return []
        draw = (record or {}).get("drawings") if isinstance(record, Mapping) else None
        message = draw.get(REPLACED) if isinstance(draw, Mapping) else None
        if not isinstance(message, Mapping) or not message.get("text"):
            return []
        from api.services.door_self_verify import Finding
        return [Finding(CODE, str(message.get("table") or "table"),
                        f"on these bars, at its default settings, its table shows the row \"{message['text']}\" in place "
                        f"of the values under {', '.join(str(x) for x in (message.get('under') or [])[:4])}",
                        detail=DETAIL_REPLACED)]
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
        if replaced_values(record) and isinstance(said, str):   # (2026-12-24) a message row in place of values
            line = SAID_REPLACED.format(text=record["drawings"][REPLACED]["text"])
            return said if line in said else f"{said} {line}".strip()
        found = mostly_blank(record)
        if not found or not isinstance(said, str):
            return said
        read = record["drawings"]["blank"]
        blank, values = int(read["blank"]), int(read["values"])
        line = SAID.format(blank=blank, total=blank + values)
        return said if line in said else f"{said} {line}".strip()
    except Exception:                              # noqa: BLE001 -- the reply stands as written
        return said
