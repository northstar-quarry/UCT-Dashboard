"""⭐⭐ (2026-12-23, rig set n capability-N288, 7 of 10 builds in two drives) A TABLE'S n/a ON ROWS DATED BEFORE THE
CHECK'S FIRST BAR IS NOT A BLANK OF THE MEMBER'S CHART.

The self-check reads a daily build on its last 1,500 bars (`door_self_verify.CONFIRM_CAP`). A member's chart loads the
symbol's whole held history (`door_chart_depth.CHART_BARS`, served from the same store). A build with dated rows in
its own settings (an event study whose `date` settings start years back) has no bars for those rows in the check's
window, so its table reads n/a there and `door_table_blanks` sent it back as "mostly n/a". On the chart the same rows
have values. The repair told the writer to write the reason in the table and say it in the reply, and the shipped
replies then said that rows the chart fills "read before chart history", or the preloaded rows were cut to the newest
few "for charts that load more history".

The test is the build's own, with no model call: the run is made once more on the same bars with each `date` setting
that lies before the check's first bar (and on or after the first bar the member's chart holds) moved forward by whole
years into the bars read. Where that run's table has its values (fewer n/a cells than `door_table_blanks.MIN_BLANK`
left), the blanks were the dates', and the record's table read is marked (`MARK`): `door_table_blanks` then makes no
finding and says no sentence of it. A table that still reads n/a with its dates inside the bars is left exactly as it
was (a stop on the wrong side of price, a symbol that truly has no value), even where the move filled more cells than
it left, and so is a date the member's chart does not reach either (a symbol listed after it).

Kill switch: `DOOR_TABLE_DATES=off`. Never raises.
"""
from __future__ import annotations

import copy
import datetime as _dt
import os
import re
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple

ENV = "DOOR_TABLE_DATES"
#: the key on the record's table read (`run_record`'s ``drawings.blank``) that `door_table_blanks` honours
MARK = "dated_before"
#: the key in a verdict's facts (and the trace's `js:table_dates_kept`)
FACT = "table_dates"
_ISO = re.compile(r"^\d{4}-\d{2}-\d{2}$")
#: timeframes whose bars are keyed by a calendar day (the chart's depth is known only for these)
DATE_TFS = ("D", "W", "M")


def on() -> bool:
    try:
        return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")
    except Exception:                                  # noqa: BLE001
        return True


def _day(t: Any) -> Optional[str]:
    from api.services import listing_history
    return listing_history.store_day(t)


def moved(day: str, first: str) -> Optional[str]:
    """``day`` moved forward by the fewest whole years that put it on or after ``first`` (both ISO days); 29 Feb lands
    on 28 Feb. None when either is not an ISO day."""
    try:
        d, f = _dt.date.fromisoformat(day), _dt.date.fromisoformat(first)
    except (TypeError, ValueError):
        return None
    for k in range(1, 200):
        y = d.year + k
        try:
            cand = d.replace(year=y)
        except ValueError:                             # 29 Feb in a common year
            cand = _dt.date(y, 2, 28)
        if cand >= f:
            return cand.isoformat()
    return None


def early_dates(inputs: Any, first: str, reach: Optional[str]) -> List[Tuple[str, str]]:
    """The build's `date` settings (key, default) dated before ``first`` (the check's first bar) and on or after
    ``reach`` (the first bar the member's chart holds). [] when ``reach`` is not known."""
    if not isinstance(inputs, Mapping) or not reach:
        return []
    out = []
    for key, spec in inputs.items():
        if not isinstance(spec, Mapping) or spec.get("type") != "date":
            continue
        d = spec.get("default")
        if isinstance(d, str) and _ISO.match(d.strip()) and reach <= d.strip() < first:
            out.append((str(key), d.strip()))
    return out


def chart_first_day(sym: Any, tf: Any) -> Optional[str]:
    """The day of the first bar the member's chart of ``sym`` holds at its own depth, from the store the chart is served
    (`door_chart_depth.chart_bars`), or None (no bars held, a timeframe whose depth is not the chart's)."""
    try:
        from api.services import door_chart_depth
        from api.services import door_self_verify as dsv
        cap = door_chart_depth.chart_bars(tf)
        if cap is None or not isinstance(sym, str) or not sym.strip():
            return None
        rows = dsv.read_history(sym.strip().upper(), str(tf).upper(), cap)
        return _day(rows[0].get("t")) if rows else None
    except Exception:                                  # noqa: BLE001 -- not known: nothing is marked
        return None


def _blank_floor() -> int:
    """The fewest n/a cells `door_table_blanks` calls a blank table (fewer is a gap)."""
    from api.services import door_table_blanks
    return door_table_blanks.MIN_BLANK


def _mostly(read: Any) -> bool:
    from api.services import door_table_blanks
    return bool(door_table_blanks.mostly_blank({"drawings": {"blank": read}}))


def marked(record: Any, meta: Any, rows: Sequence[Mapping[str, Any]], sym: Any, tf: Any,
           run: Callable[[Dict[str, Any]], Any],
           reach: Optional[Callable[[], Optional[str]]] = None) -> Tuple[Any, Optional[Dict[str, Any]]]:
    """``(record, fact)``: the run's ``record`` (`door_self_verify.run_record`, made on ``rows``) with its table read
    marked (`MARK`) when the table is mostly n/a and the run again on ``rows`` with the early `date` settings moved into
    those bars (``run(inputs) -> the run``) is not; ``fact`` then says what was moved. Anything else: ``(record, None)``,
    and no run is made unless the table is mostly n/a and an early date is one the member's chart holds. Never raises."""
    try:
        if not on() or str(tf).upper() not in DATE_TFS or not rows:
            return record, None
        draw = record.get("drawings") if isinstance(record, Mapping) else None
        read = draw.get("blank") if isinstance(draw, Mapping) else None
        if not isinstance(read, Mapping) or read.get(MARK) or not _mostly(read):
            return record, None
        first = _day(rows[0].get("t"))
        inputs = meta.get("inputs") if isinstance(meta, Mapping) else None
        if not first or not any(isinstance(s, Mapping) and s.get("type") == "date" for s in (inputs or {}).values()):
            return record, None
        early = early_dates(inputs, first, (reach or (lambda: chart_first_day(sym, tf)))())
        on_ = {k: moved(d, first) for k, d in early}
        on_ = {k: d for k, d in on_.items() if d}
        if not on_:
            return record, None
        got = (((run(on_) or {}).get("drawings") or {}).get("blank"))
        # still n/a with its dates inside the bars: as it was. ⭐⭐ (2026-12-25) the blanks are the dates' only when moving
        # the dates fills them: cells that still read n/a (a sizing table's shares and size under a stop on the wrong
        # side) are a blank of their own, even where the move filled more cells than it left ("mostly" no longer)
        if not isinstance(got, Mapping) or int(got.get("blank") or 0) >= _blank_floor():
            return record, None
        fact = {"first": first, "moved": len(on_), "blank": int(read.get("blank") or 0),
                "blank_moved": int(got.get("blank") or 0), "values_moved": int(got.get("values") or 0)}
        out = copy.deepcopy(dict(record))
        out["drawings"]["blank"] = {**read, MARK: fact}
        return out, fact
    except Exception:                                  # noqa: BLE001 -- the record stands as it was
        return record, None
