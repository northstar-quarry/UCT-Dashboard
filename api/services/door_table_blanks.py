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

from api.services import door_false_findings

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
          "in place of the blanks, and say it in `reply`. Keep every other read, setting and drawing, and every row and "
          "column of the table, exactly as written.")
CODE = "table-blank"
#: what the member reads when the build that ships still has the table
SAID = "On this chart, at its default settings, {blank} of the {total} values in its table read n/a."


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                              # noqa: BLE001
        return True


def blanks(drawings: Any, bars: Any = None) -> Optional[Dict[str, Any]]:
    """``{"table": id, "values": n, "blank": m}`` for the run's table with the most "n/a" cells: the cells right of its
    first column that hold a number, and those that read n/a. None when the run drew no table. Never raises.

    ⭐⭐ (2026-12-22, rig FV2 set n, capability-N288: ten dated events from 2000 on, a check run that starts in 2020, 21
    of 40 values n/a, and a repair that swapped the member's events for ones inside the run) ``bars``: the bars run. A row dated
    before the first of them (`door_false_findings.row_before`) needs history this run does not hold and the member's
    chart can: its cells are counted apart (``"unseen"``, only when there are any) and are never the finding."""
    best: Optional[Dict[str, Any]] = None
    try:
        first = door_false_findings.first_day(bars)
        for d in drawings if isinstance(drawings, list) else []:
            if not isinstance(d, Mapping) or d.get("kind") != "table":
                continue
            values = blank = unseen = 0
            rows: Dict[Any, Dict[int, str]] = {}
            for c in d.get("cells") or []:
                q = c.get("props") if isinstance(c, Mapping) and isinstance(c.get("props"), Mapping) else {}
                if isinstance(c, Mapping) and isinstance(c.get("col"), int) and isinstance(q.get("text"), str):
                    rows.setdefault(c.get("row"), {})[c["col"]] = q["text"]
            tally = tally_on()
            head = header_row(rows) if tally else None
            bar = _bar_minutes(bars) if (tally or unheld_on()) else None
            empty: List[Any] = []
            below: List[Any] = []
            above: Dict[str, int] = {}
            cut = 0
            for r, cells in rows.items():
                if head is not None and r == head:
                    continue                           # (2026-12-24) the header row names the columns: no value
                old = door_false_findings.row_before([cells[k] for k in sorted(cells)], first)
                # (2026-12-25) a value in words counts only in a row that also holds a number ("Above both" beside an
                # RSI); a row of words alone is a label row or a note ("Side | Long", "Risk % | Shares", "stop on wrong side")
                numbered = tally and any(_NUMBER.search(t) for col, t in cells.items() if col >= 1)
                for col, text in cells.items():
                    if col < 1:
                        continue
                    if _BLANK.match(text.strip()):
                        blank += 1
                        unseen += 1 if old else 0
                    elif (_NUMBER.search(text) or (numbered and text.strip())) and not old:
                        values += 1
                body = [t for col, t in cells.items() if col >= 1]
                higher = _above(str(cells.get(0) or ""), bar) if not old else None
                if higher:                             # (2026-12-27) its n/a cells, by its timeframe (`with_unread`)
                    n = sum(1 for t in body if _BLANK.match(t.strip()))
                    if n:
                        above[str(higher)] = above.get(str(higher), 0) + n
                if tally and body and not old and all(_BLANK.match(t.strip()) for t in body):
                    label = str(cells.get(0) or "").strip()
                    empty.append((label, len(body)))
                    if _below(label, bar):             # (2026-12-25) structural: never the finding (`_below`)
                        below.append(label)
                        blank -= len(body)
                        cut += len(body)
            if best is None or blank - unseen > best["blank"] - best.get("unseen", 0):
                best = {"table": str(d.get("id") or "table"), "values": values, "blank": blank,
                        **({"unseen": unseen} if unseen else {}),
                        **({"below": cut, "below_rows": below} if below else {}),
                        **({"above": above} if above else {}),
                        **_by_design(empty, blank - unseen + cut, bar)}
    except Exception:                                  # noqa: BLE001 -- nothing is read
        return None
    return best


# ⭐⭐ (2026-12-24, rig set x challenge-X050: "8 of the 15 values in its table read n/a" under a 16-value table, 5 builds)
# THE TALLY COUNTS THE TABLE'S VALUES. It counted a header cell with a digit ("Off 52w high", "RSI 14") as a value and a
# value written in words ("Above both") as none. Now the header row is never values (`header_row`) and a body cell in
# words is one when its row also holds a number; an empty cell is layout, neither. (2026-12-25, replay over the 72 h of
# stored table builds: counting EVERY word cell took the finding off 5 capability-N042 sizing tables whose share rows all
# read n/a, by counting "Long", "Stop on wrong side" and a second header row as values; and a two-column first row
# "Status | Buy setup 2/9" was taken for a header.) Two more steps, on the same switch:
#   * `quiet_by_design`: no line when every n/a cell is in rows that are all n/a and the reply already says why each
#     is (it names the row under "Not included", or the row is a timeframe shorter than the chart's bars and a sentence
#     of the reply that says so names it);
#   * (2026-12-25, drive P6414x of this change: a repair note that asked for the reason "once, as one note row" was met
#     by DELETING the member's 15 min and hourly rows in 3 of 3 repairs; master's note kept them in 1 of 1) A ROW THAT IS
#     n/a THROUGHOUT AND IS A TIMEFRAME BELOW THE RUN'S OWN BARS IS STRUCTURAL: a daily chart has no 15-minute bars, and no
#     default the writer picks gives them. Its cells are taken out of ``blank`` (kept as ``below``) so they never send a
#     table to repair; they are only said to the member, by the same line and with the same quiet when the reply says
#     why. The repair note stays master's, and its "keep every other read" now names every row and column too.
# Kill switch: ``DOOR_TABLE_TALLY=off`` (the first count, every structural cell counted, every line said).
TALLY_ENV = "DOOR_TABLE_TALLY"
#: a cell that is a number as written (a value, never a column's name)
_VALUE = re.compile(r"^[-+\u2212]?[$\u20ac\u00a3]?\d[\d,.]*\s*[%xKMBT]?$", re.I)
_WORD = re.compile(r"[A-Za-z]{2}")
#: a timeframe as a table row or a reply names it, in minutes
_TF = (
    (re.compile(r"\b(\d+)\s*-?\s*(?:m|mins?|minutes?)\b", re.I), 1),
    (re.compile(r"\b(\d+)\s*-?\s*(?:h|hrs?|hours?)\b", re.I), 60),
    (re.compile(r"\bhourly\b", re.I), 60),
    (re.compile(r"\b(?:daily|1\s*d)\b", re.I), 1440),
    (re.compile(r"\b(?:weekly|1\s*w)\b", re.I), 10080),
    (re.compile(r"\bmonthly\b", re.I), 43200),
)
#: a sentence that says a row has no values here
_UNREAD = re.compile(r"not included|\bn\s?/\s?a\b|unavailable|not available|\bcan(?:no|')t\b|not filled|"
                     r"(?:below|under|shorter than|finer than|lower than) the chart|only (?:on|from) an?\b|"
                     r"\bneeds? an? \w+(?:[ -]\w+)? chart", re.I)
_NOT_INCLUDED = re.compile(r"not included", re.I)


def tally_on() -> bool:
    try:
        return on() and (os.environ.get(TALLY_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def header_row(rows: Mapping[Any, Mapping[int, str]]) -> Any:
    """The table's header row: its first row, when every cell right of its first column is a name (words, never a
    number as written, never blank or empty) and there are at least two of them. None when the first row holds a value,
    a blank or a gap, and for a two-column table ("Status | Buy setup 2/9" is a value)."""
    try:
        first = min(r for r in rows if isinstance(r, int))
    except ValueError:
        return None
    right = [t.strip() for col, t in rows[first].items() if col >= 1]
    if len(right) >= 2 and all(t and _WORD.search(t) and not _VALUE.match(t) and not _BLANK.match(t) for t in right):
        return first
    return None


def minutes_of(text: Any) -> List[int]:
    """Every timeframe ``text`` names, in minutes, in the order the patterns are written."""
    out: List[int] = []
    for rx, unit in _TF:
        for m in rx.finditer(text if isinstance(text, str) else ""):
            n = unit * (int(m.group(1)) if rx.groups else 1)
            if n not in out:
                out.append(n)
    return out


def _bar_minutes(bars: Any) -> Optional[int]:
    """The length of the run's bars in minutes (the median step between them), or None."""
    try:
        ts = [b.get("t") for b in (bars or [])[-60:] if isinstance(b, Mapping)]
        ts = [t for t in ts if isinstance(t, (int, float)) and not isinstance(t, bool)]
        if len(ts) < 3:
            return None
        from datetime import date
        if all(19000101 <= t <= 99991231 for t in ts):
            days = [date(int(t) // 10000, int(t) // 100 % 100, int(t) % 100).toordinal() for t in ts]
            steps = sorted((b - a) * 1440 for a, b in zip(days, days[1:]))
        else:
            unit = 60000.0 if ts[0] >= 1e11 else 60.0
            steps = sorted((b - a) / unit for a, b in zip(ts, ts[1:]))
        return int(round(steps[len(steps) // 2])) or None
    except Exception:                                  # noqa: BLE001
        return None


def _below(label: str, bar: Optional[int]) -> bool:
    """Does a row's label name ONE timeframe shorter than the run's bars (``bar``, minutes)?"""
    tf = minutes_of(label)
    return bool(bar and len(tf) == 1 and tf[0] < bar)


def _by_design(empty: List[Any], counted: int, bar: Optional[int]) -> Dict[str, Any]:
    """``{"rows_na": [{"label", "below"}]}`` when every n/a cell (``counted``, the structural ones included) is in a
    row that is n/a throughout (``empty``: (first cell, cells)); ``below``: the row names a timeframe shorter than the
    run's bars (`_below`). {} otherwise."""
    if not empty or sum(n for _, n in empty) != counted:
        return {}
    return {"rows_na": [{"label": label, "below": _below(label, bar)} for label, _ in empty]}


def _says(label: str, sentence: str) -> bool:
    """Does the sentence name this row: by its timeframe, or by its words?"""
    tf = minutes_of(label)
    if len(tf) == 1:
        return tf[0] in minutes_of(sentence)
    return bool(label) and label.lower() in sentence.lower()


def quiet_by_design(read: Any, said: Any) -> bool:
    """(see the note above `TALLY_ENV`) Is every n/a cell in a row the reply already says has no value here? False
    whenever it cannot tell."""
    try:
        rows = read.get("rows_na") if tally_on() and isinstance(read, Mapping) else None
        if not rows or not isinstance(said, str):
            return False
        sentences = [s for s in re.split(r"(?<=[.!?])\s+|\n+", said) if s.strip()]
        for row in rows:
            label = str(row.get("label") or "")
            told = any(_says(label, s) for s in sentences if _NOT_INCLUDED.search(s))
            below = row.get("below") and any(_says(label, s) for s in sentences if _UNREAD.search(s))
            if not (told or below):
                return False
        return True
    except Exception:                                  # noqa: BLE001
        return False


# ⭐⭐ (2026-12-27, drive P6414x3, set x challenge-X050 x8) A COUNT TAKEN FROM A RUN SHORTER THAN THE CHART IS NOT
# THE CHART'S. A daily dashboard's Monthly row read n/a in three cells on the check's 260 bars (about twelve months:
# too few for a monthly 20/50 average, RSI 14 or ATR 14) and was filled on the member's chart (4,365 bars, from
# 2009). The reply said "11 of the 21 values in its table read n/a" (2 of 4 candidate builds), and on a base build
# the same three cells sent the table to repair, which wrote a reason into them; graders failed all three. The check
# already knows which declared reads came back with no value on its bars (`door_self_verify.unread`,
# ``facts.unread``: "M"). A row that names ONE timeframe above the run's own bars, when that timeframe is among
# them, holds cells this run cannot judge: they are set aside (``unheld``, `with_unread`), never the finding, and
# while any are, no count is said (the total would be the check's too). Rows below the chart's timeframe stay as
# they were (structural, the same on the chart). Kill switch: ``DOOR_TABLE_UNHELD=off`` (every cell counted).
UNHELD_ENV = "DOOR_TABLE_UNHELD"
#: a read's timeframe code (`script_server_lane.read_plan`) in minutes
_CODE_MINUTES = {"D": 1440, "W": 10080, "M": 43200}


def unheld_on() -> bool:
    try:
        return on() and (os.environ.get(UNHELD_ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def _above(label: str, bar: Optional[int]) -> Optional[int]:
    """The ONE timeframe a row's label names, in minutes, when it is longer than the run's bars (``bar``); else None."""
    tf = minutes_of(label)
    return tf[0] if bar and len(tf) == 1 and tf[0] > bar else None


def _code_minutes(code: Any) -> Optional[int]:
    text = str(code or "").strip().upper()
    return int(text) if text.isdigit() else _CODE_MINUTES.get(text)


def with_unread(record: Any, empty: Any) -> Any:
    """``record`` (`door_self_verify.run_record`) with ``unheld`` on its table read: the n/a cells of rows naming a
    timeframe whose declared read had no value on the check's bars (``empty``, `door_self_verify.watched`). Unchanged
    when there are none, when it cannot tell, and with the switch off. Never raises."""
    try:
        read = record["drawings"]["blank"]
        held = read.get("above") if unheld_on() else None
        codes = {m for m in (_code_minutes(c) for c in empty or ()) if m}
        n = sum(int(v) for k, v in (held or {}).items() if int(k) in codes)
        if not n:
            return record
        return {**record, "drawings": {**record["drawings"], "blank": {**read, "unheld": n}}}
    except Exception:                                  # noqa: BLE001 -- the record as it was
        return record


def _unheld(read: Mapping[str, Any]) -> int:
    return int(read.get("unheld") or 0) if unheld_on() else 0


def _counted(read: Mapping[str, Any]) -> Any:
    """(blank, values) of a table read, without the cells of rows dated before the run's first bar, and (2026-12-27)
    without the cells this run held too little of a higher timeframe to judge (`with_unread`)."""
    blank, values = int(read.get("blank") or 0), int(read.get("values") or 0)
    return max(0, blank - int(read.get("unseen") or 0) - _unheld(read)), values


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
        blank, values = _counted(read)
        if blank < MIN_BLANK or blank < values:
            return []
        detail = f"{DETAIL} {door_false_findings.HISTORY_DETAIL}" if door_false_findings.on() else DETAIL
        return [Finding(CODE, str(read.get("table") or "table"),
                        f"on these bars, at its default settings, {blank} of the {blank + values} values its table "
                        f"shows read n/a", detail=detail)]
    except Exception:                              # noqa: BLE001 -- a check never breaks a turn
        return []


def _mostly_blank_as_shown(record: Any) -> bool:
    """(2026-12-25) Is the table mostly n/a as the member sees it, its structural rows (``below``) counted back in? Only
    the member's line reads this; the repair never does."""
    try:
        read = record["drawings"]["blank"]
        below = int(read.get("below") or 0)
        blank, values = _counted(read)
        return on() and below > 0 and blank + below >= MIN_BLANK and blank + below >= values
    except Exception:                              # noqa: BLE001
        return False


def whenever_fits(findings: Any) -> bool:
    """Is a mostly-n/a table among ``findings``? Its repair is started whenever a repair call fits the turn (the caller
    asks `definition_conversation.another_call_fits`), not only inside the hint budget. Never raises."""
    try:
        return any(getattr(f, "code", None) == CODE for f in findings or ())
    except Exception:                              # noqa: BLE001 -- a gate never breaks a turn
        return False


def said_with(said: Any, record: Any, js: Any = None) -> Any:
    """``said`` with the one sentence (`SAID`) when the shipped build's run (``record``) has a table that is mostly n/a;
    unchanged otherwise, and when it is already there. ``js``: the turn's trace, marked ``table_unheld`` when cells were
    set aside (`with_unread`). Never raises."""
    try:
        if not isinstance(said, str):
            return said
        if _unheld(record["drawings"]["blank"]):       # (2026-12-27) the check's count is not the chart's: none is said
            if isinstance(js, dict):
                js["table_unheld"] = True
            return said
        if not (mostly_blank(record) or _mostly_blank_as_shown(record)):
            return said
        read = record["drawings"]["blank"]
        blank, values = _counted(read)
        blank += int(read.get("below") or 0)           # (2026-12-25) the member is told of every n/a cell shown
        line = SAID.format(blank=blank, total=blank + values)
        if quiet_by_design(read, said):                # (2026-12-24) the reply already says why each blank row is
            return said
        return said if line in said else f"{said} {line}".strip()
    except Exception:                              # noqa: BLE001 -- the reply stands as written
        return said
