"""(2026-12-28) A MEMBER'S JAVASCRIPT INDICATOR'S TABLE, OUTSIDE A CHART.

A JavaScript indicator can draw a table (``bar.table``, ``bar.rows``): a stats panel, a dashboard of other symbols, a
checklist. On a chart it sits in a corner of the pane. This module computes it for ONE symbol with no chart: the
"My Indicators" board widget shows it beside the indicator values.

How: the program is run by the server's own script lane (``script_server_lane.run``) over the symbol's CLOSED daily
bars, with every read it declares supplied exactly as an alert on it is supplied (another symbol, a higher timeframe,
UCT data: ``alert_user_series``'s read functions), and the run's raw drawings are returned. The table records are the
ones the chart's own renderer draws (``scriptDrawings.js::scriptObjectsPayload``), so the widget and the chart draw
one table one way.

⛔ ONE ENGINE. Nothing here computes a cell: the program does, in the sandbox the alert lane runs it in, under its
limits. ⛔ CLOSED BARS ONLY (``indicator_columns.closed_bars``, the late rule included), so the table is the one the
widget's values stand beside. ⛔ ONE member, their own saved indicator: ``load`` reads the caller's own row.

FLAG: ``indicator_columns.FLAG`` (the widget's values and its tables are one surface: off, both are refused by name).
"""
from __future__ import annotations

import re
import threading
import time
from collections import OrderedDict
from typing import Any, Callable, Dict, List, Mapping, Optional

TF = "D"
#: An answer that read outside the symbol's own bars is held this long at most (``indicator_scan.DATA_READ_TTL_S``'s
#: reason: a late feed fills in, another symbol's bar arrives).
TTL_S = 900
CACHE_MAX = 64
#: The tables of one program a request returns, and the cells of each (the chart's own bound is 400 a run).
MAX_TABLES = 4
MAX_CELLS = 400

STATE_OK = "ok"
STATE_EMPTY = "empty"

_CACHE: "OrderedDict[tuple, tuple]" = OrderedDict()
_LOCK = threading.Lock()

_COMMENTS = re.compile(r"/\*.*?\*/|//[^\n]*", re.S)
#: A program that can draw a table says so in its code: a call of ``.table(`` / ``.rows(``, or an output of that type.
_DRAWS = re.compile(r"\.\s*(?:table|rows)\s*\(|['\"]table['\"]")


def cache_clear() -> None:
    with _LOCK:
        _CACHE.clear()


def may_draw_table(definition: Mapping[str, Any]) -> bool:
    """Does this definition's PROGRAM name a table anywhere in its code (comments are not code)? A reading of the
    text, never a run: the picker lists what could draw one, and the answer for a symbol says when it drew none."""
    from api.services import definition_recheck as dr
    if not isinstance(definition, Mapping) or dr.lane_kind(definition) != "script":
        return False
    source = str((definition.get("compute") or {}).get("source") or "")
    return bool(_DRAWS.search(_COMMENTS.sub(" ", source)))


def catalog_for(user_id: Any) -> list:
    """``[{def_id, name}]``: the member's saved JavaScript indicators whose program can draw a table."""
    from api.services import indicator_columns as ic
    from api.services import user_definitions
    live = list(user_definitions.list_for_user(user_id))
    names = ic.display_names(live)
    return [{"def_id": str(r["def_id"]), "name": names.get(str(r["def_id"])) or ic.indicator_name(r)}
            for r in live if r.get("def_id") and may_draw_table(r.get("definition") or {})]


def _refused(reason: str, why: str, **more: Any) -> dict:
    from api.services import indicator_columns as ic
    return dict(ic.refused(reason, why), **more)


def _tables_of(drawings: Any) -> List[dict]:
    """The run's table records, as the chart's renderer reads them: ``{id, props, cells: [{row, col, props}]}``."""
    out: List[dict] = []
    for d in drawings if isinstance(drawings, list) else []:
        if not isinstance(d, Mapping) or d.get("kind") != "table":
            continue
        cells = [{"row": c.get("row"), "col": c.get("col"), "props": dict(c.get("props") or {})}
                 for c in (d.get("cells") or [])[:MAX_CELLS]
                 if isinstance(c, Mapping) and isinstance(c.get("row"), int) and isinstance(c.get("col"), int)]
        if cells:
            out.append({"id": str(d.get("id")), "kind": "table", "born": d.get("born"), "at": d.get("at"),
                        "props": dict(d.get("props") or {}), "cells": cells})
    return out[:MAX_TABLES]


def _want(row: Mapping[str, Any], sym: str) -> int:
    """The bars the run reads: what an alert on its first output reads, or the alert lane's floor for a program that
    plots nothing."""
    from api.services import indicator_alert_evaluator as ev
    from api.services import indicator_columns as ic
    plots = [p.get("key") for p in ((row.get("definition") or {}).get("plots") or [])
             if isinstance(p, Mapping) and p.get("key")]
    return ic.bars_wanted(row, str(plots[0]), sym) if plots else ev.BARS_MIN


def compute(row: Mapping[str, Any], bars: List[Mapping[str, Any]], sym: str,
            params: Optional[Mapping[str, Any]] = None) -> List[dict]:
    """The tables ``row``'s program draws over ``bars`` (closed, oldest first) on ``sym``. Raises
    ``definition_recheck.NotComputable`` with the lane's own sentence when it cannot run."""
    from api.services import alert_daily_supply
    from api.services import alert_user_series as aus
    from api.services import definition_recheck as dr
    from api.services import script_server_lane as ssl
    from api.services import user_definitions
    definition = row.get("definition") or {}
    def_id = str(row.get("def_id"))
    why = user_definitions.engine_withheld_reason(row)
    if why:
        raise dr.NotComputable(f"today's engine withholds this version ({why})")
    try:
        aus._gate_lane(row)
    except aus.AdmissionRefused as exc:
        raise dr.NotComputable(str(exc)) from exc
    if dr.lane_kind(definition) != "script":
        raise dr.NotComputable("only a JavaScript indicator draws a table this widget can show")
    at = aus.script_document_at(definition, params)
    refusal = ssl.read_refusal(at)
    if refusal is not None:
        raise dr.NotComputable(str(refusal))
    # a program that reads a timeframe below a day cannot be run on daily bars: said as a column of it says it
    low = aus.script_lower_timeframe_why(definition, params, TF)
    if low:
        raise dr.NotComputable(low[1])
    try:
        reads = aus._script_read_fns(def_id, at)
        data_fns = aus._script_data_fns(def_id, at)
    except aus.AdmissionRefused as exc:
        raise dr.NotComputable(str(exc)) from exc
    rows = list(bars or [])
    source = str((definition.get("compute") or {}).get("source") or "")
    try:
        supply = aus._script_reads_supply(at, reads, rows, TF, sym, sym)
        with alert_daily_supply.judging(None):
            run = ssl.run(source, rows, aus.script_inputs_for(definition, params), supply,
                          aus._script_data_supply(data_fns, rows, TF, sym), raw_drawings=True, ticker=sym)
    except Exception as exc:  # noqa: BLE001 -- a refusal or a failure is named (the column lane's rule), never a 500
        raise dr.NotComputable(str(getattr(exc, "sentence", "") or exc)[:300] or type(exc).__name__) from exc
    return _tables_of(run.get("drawings_raw"))


def table_for(user_id: Any, def_id: str, sym: str, *, now: Optional[float] = None,
              reader: Optional[Callable] = None,
              load: Optional[Callable[[Any, str], Optional[dict]]] = None,
              params: Optional[Mapping[str, Any]] = None) -> dict:
    """One saved indicator's tables for one symbol on its newest closed daily bar.

    ``{"state": "ok", "name", "t", "bars", "tables": [...]}``; ``{"state": "empty", "name", "t", "why"}`` when the
    program ran and drew no table; or a refusal by name (``indicator_columns.refused``: the gate, not one of the
    member's indicators, no closed bars, late data, not computable with the lane's sentence)."""
    from api.services import definition_recheck as dr
    from api.services import indicator_columns as ic
    from api.services import indicator_scan as isc
    now = time.time() if now is None else now
    reader = reader or ic._read_bars
    symbol = str(sym or "").strip().upper()
    if not ic.enabled():
        return _refused(ic.R_GATE_OFF, "indicator columns are switched off on this server")
    if load is None:
        from api.services import user_definitions
        load = user_definitions.get
    try:
        row = load(user_id, str(def_id))
    except ValueError:
        row = None
    if not row:
        return _refused(ic.R_NOT_FOUND, "this indicator is not one of your saved indicators (it may have been deleted)")
    name = ic.indicator_name(row)
    if not symbol:
        return _refused(ic.R_NO_BARS, "no symbol was named", name=name)
    closed = ic.closed_bars(symbol, _want(row, symbol), now, reader)
    if not closed:
        return _refused(ic.R_NO_BARS, f"this server holds no closed daily bars for {symbol}", name=name)
    day = ic._iso(closed[-1].get("t")) or str(closed[-1].get("t"))
    late = ic.late_sentence(closed, now)
    if late:
        return _refused(ic.R_DATA_LATE, late, name=name, t=day)
    # a program that reads outside its own bars (another symbol, UCT data) is asked again after TTL_S: those fill in
    held = int(now // TTL_S) if isc.may_read_data(row.get("definition") or {}) else 0
    key = (str(user_id), str(def_id), row.get("version"), isc.settings_signature(params) if params else "", symbol,
           isc._bars_key(closed), held)
    with _LOCK:
        got = _CACHE.get(key)
        if got is not None:
            _CACHE.move_to_end(key)
    if got is None:
        try:
            got = ("ok", compute(row, closed, symbol, params))
        except dr.NotComputable as exc:
            got = ("refused", exc.sentence)
        with _LOCK:
            _CACHE[key] = got
            while len(_CACHE) > CACHE_MAX:
                _CACHE.popitem(last=False)
    if got[0] == "refused":
        return _refused(ic.R_NOT_COMPUTABLE, got[1], name=name, t=day)
    tables = got[1]
    if not tables:
        return {"state": STATE_EMPTY, "name": name, "t": day,
                "why": f"it drew no table on {symbol}'s bars through {day}"}
    return {"state": STATE_OK, "name": name, "t": day, "bars": len(closed), "tables": tables}
