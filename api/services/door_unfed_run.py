"""(2026-12-31) A BUILD WHOSE READS THIS CHECK CANNOT SUPPLY IS STILL RUN.

Live, about 1 build in 12 shipped without a finished self-check ("declares-reads", "supply-missing", "error"), and one of
them was a program the chart stops before it draws anything: it looked back over thousands of bars on every bar of a
5-minute chart, and the member was told "I couldn't test this one". Two steps, both with no model call:

`daily_held`: a UCT figure is a DAILY value, and on an intraday chart each bar holds the last finished day's. So its reads
are supplied as on a daily chart and placed on the intraday bars, and the whole check runs.

`with_stop`: where a read still cannot be supplied, the program runs on the chart's bars with that read empty, for ONE
question: does the chart stop it? Only a refusal that cannot come from the empty read counts (the run's time, the
drawing and output limits). Nothing is said of its values, and a throw is not counted: a program may rest on a value
the chart does have. Kill switch: DOOR_UNFED_RUN=off. Never raises.
"""
from __future__ import annotations

import bisect
import logging
import os
import re
import time
from typing import Any, Dict, List, Mapping, Optional

logger = logging.getLogger(__name__)
ENV = "DOOR_UNFED_RUN"
#: the skips a run with empty reads may still answer
UNFED = ("declares-reads", "supply-missing", "error", "ceiling")
#: daily bars read past the intraday chart's first day, so the first of them holds a value
LEAD_DAYS = 400
_DATA_LIST = re.compile(r"(\bdata\s*:\s*)\[[^\]]*\]")


def on() -> bool:
    return (os.environ.get(ENV) or "on").strip().lower() not in ("0", "off", "false", "no")


def place(rows: List[Mapping[str, Any]], days: List[Mapping[str, Any]], column: List[Any]) -> List[Any]:
    """A daily ``column`` (one value a day of ``days``) on intraday ``rows``: each bar holds the last day BEFORE its own."""
    from api.services.door_self_verify import bar_date
    dates = [bar_date(d.get("t")) for d in days]
    out: List[Any] = []
    for r in rows:
        day = bar_date(r.get("t"))
        i = bisect.bisect_left(dates, day) - 1 if day is not None else -1
        out.append(column[i] if 0 <= i < len(column) else None)
    return out


def daily_held(source: str, sym: str, tf: str) -> Optional[Any]:
    """``rows -> ssl.run keyword arguments`` for a program on an intraday chart whose UCT figures are supplied on daily
    bars and held through the day; None when it declares none, or they (or its other reads) cannot be supplied."""
    try:
        from api.services import door_self_verify as dsv
        from api.services import script_js_conversation as sjs
        ids = sjs.declared_data(source)
        if not on() or not ids or not str(tf).isdigit():
            return None
        rest = dsv._js_reads_supply(_DATA_LIST.sub(r"\1[]", source, count=1), sym, tf)
        # the whole program as a daily one, for its data alone: the fields it reads of each figure are read off its code
        alone = re.sub(r"\b(symbols|timeframes)(\s*:\s*)\[[^\]]*\]", r"\1\2[]", source)
        daily = dsv._js_reads_supply(alone, sym, "D") if rest is not None else None
        if rest is None or daily is None:
            return None

        def kwargs(rows: List[Mapping[str, Any]]) -> Dict[str, Any]:
            out = dict(rest(rows) or {})
            if not rows:
                return {**out, "data_columns": {d: [] for d in ids}}
            span = (dsv.bar_date(rows[-1]["t"]) - dsv.bar_date(rows[0]["t"])).days
            days = dsv.read_history(sym, "D", span + LEAD_DAYS)
            if not days:
                raise LookupError(f"no daily bars of {sym} are held")
            held = (daily(days) or {}).get("data_columns") or {}
            out["data_columns"] = {k: place(rows, days, list(col)) for k, col in held.items()}
            return out
        return kwargs
    except Exception:                                  # noqa: BLE001 -- not supplied, as before
        logger.exception("[self-verify] a daily figure could not be held on an intraday chart")
        return None


def _empty_reads(source: str, n: int) -> Dict[str, Any]:
    from api.services import script_js_conversation as sjs
    syms, tfs = sjs.declared_symbols(source), sjs.declared_timeframes(source)
    out: Dict[str, Any] = {"data_columns": {d: [None] * n for d in sjs.declared_data(source)}}
    if syms or tfs:
        out["reads"] = {"symbols": syms, "timeframes": tfs, "read": lambda key: {"v": [None] * n}}
    return out


def with_stop(v: Any, source: Any, chart: Any) -> Any:
    """``v`` as it is, or (a skipped check of a program the chart STOPS) a verdict that ran with that one finding."""
    try:
        from api.services import door_self_verify as dsv
        from api.services import script_server_lane as ssl
        if v.ran or v.skipped not in UNFED or not on() or not isinstance(source, str):
            return v
        where = dsv.chart_of(chart)
        if where is None or not ssl.available() or dsv.BUILT_READ_LIST.search(source):
            return v
        sym, tf = where
        started = time.monotonic()
        rows = dsv.read_history(sym, tf, dsv.confirm_cap(tf))
        if len(rows) < 30:
            return v
        try:
            ssl.run(source, rows, **_empty_reads(source, len(rows)), ticker=sym)
            return v
        except ssl.ScriptRefused as refused:
            if refused.guard == ssl.GUARD_DEADLINE:
                found = dsv.Finding("work-grows", "", dsv.WORK_STOPPED_SAID.format(n=f"{len(rows):,}"), detail=dsv.WORK_GROWS_REPAIR)
            elif refused.guard in dsv.CAP_GUARDS:
                found = dsv.Finding("runtime-error", "", f"it stops with an error on these bars ({dsv.whole_sentences(refused.sentence, 200)})")
            else:
                return v
        logger.info("[self-verify] run with empty reads after %s: %s", v.skipped, found.code)
        return dsv.Verdict(ran=True, findings=[found], seconds=round(v.seconds + time.monotonic() - started, 4))
    except Exception:                                  # noqa: BLE001 -- the skip stands
        logger.exception("[self-verify] the run with empty reads failed")
        return v
