"""G11 (2026-11-29) -- WATCHLIST AND SCREENER COLUMNS FROM ANY INDICATOR.

A member adds a saved indicator (their own, one installed from a share, or a UCT house indicator) as a column of a
watchlist or screener table. Each row shows that indicator's value on the symbol's newest CLOSED daily bar (or yes/no
for a signal output), with the bar's date beside it.

ONE ENGINE, NOT TWO. A member's definition is computed by the SERVER lane H8's nightly re-check uses
(``definition_recheck.compute_columns``: the alerts' and scans' ``alert_user_series`` admissions, the formula
evaluator, the script lane, the runtime service); a house indicator by the alert table's own column function
(``alert_series.series_for``, read at the last element as the closed alert lane does). Nothing here computes a value.

NEVER A WRONG OR STALE NUMBER. A cell is a value, a yes/no, or a REFUSAL BY NAME:
  * ``gate-off``      ``INDICATOR_COLUMNS_ENABLED`` is off;
  * ``not-found``     the definition is not one of the member's live indicators (deleted, or never theirs);
  * ``not-computable`` the server lane refuses the definition (its own sentence: an engine withhold, an admission);
  * ``another-symbol`` the output reads another symbol, whose bars this column does not pin;
  * ``no-bars``       this server holds no closed daily bars for the symbol;
  * ``data-late``     the newest closed bar is LATE by H10's daily rule (``data_freshness.due_of('daily', ...)``):
                      the last closed session is on or past ``lateFrom`` of the newest bar, so the bar the value
                      would sit on is missing and the value it would show is yesterday's carried forward;
  * ``no-value``      the output has no value on the newest closed bar (warm-up, or na there). An older bar's value
                      is NEVER shown in its place.
  * ``too-many``      past the per-request caps (named, never silently truncated).

FLAG: ``INDICATOR_COLUMNS_ENABLED``, default ON (owner rule: live when ready). ``0`` refuses every cell by name.
"""
from __future__ import annotations

import math
import os
import re
import time
from datetime import date, datetime, timedelta
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence

FLAG = "INDICATOR_COLUMNS_ENABLED"
TF = "D"
#: The most symbols and columns one request computes.
MAX_SYMBOLS = 400
MAX_COLUMNS = 8

KEY_PREFIX = "ind:"
USER_KEY_RE = re.compile(r"^ind:(u_[0-9a-f]{12})\.([A-Za-z][A-Za-z0-9_]*)$")
HOUSE_KEY_RE = re.compile(r"^ind:h:([a-z_][a-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)?)$")
#: H8's sentence for an output the server lane skipped because it reads another symbol.
_ANOTHER_SYMBOL_RE = re.compile(r"reads another symbol \(([^)]*)\)")

STATE_VALUE = "value"
STATE_SIGNAL = "signal"
STATE_REFUSED = "refused"

R_GATE_OFF = "gate-off"
R_NOT_FOUND = "not-found"
R_NOT_COMPUTABLE = "not-computable"
R_ANOTHER_SYMBOL = "another-symbol"
R_NO_BARS = "no-bars"
R_DATA_LATE = "data-late"
R_NO_VALUE = "no-value"
R_TOO_MANY = "too-many"
REASONS = (R_GATE_OFF, R_NOT_FOUND, R_NOT_COMPUTABLE, R_ANOTHER_SYMBOL, R_NO_BARS, R_DATA_LATE, R_NO_VALUE,
           R_TOO_MANY)

#: The short word a cell shows for each refusal (the full sentence is its tooltip).
REASON_WORDS = {
    R_GATE_OFF: "Off", R_NOT_FOUND: "Missing", R_NOT_COMPUTABLE: "Refused", R_ANOTHER_SYMBOL: "Other symbol",
    R_NO_BARS: "No data", R_DATA_LATE: "Late", R_NO_VALUE: "No value", R_TOO_MANY: "Too many",
}


def enabled() -> bool:
    return os.environ.get(FLAG, "1").strip().lower() not in ("0", "false", "off", "no")


def refused(reason: str, sentence: str) -> dict:
    return {"state": STATE_REFUSED, "reason": reason, "word": REASON_WORDS[reason], "why": sentence}


# ─── the column key ──────────────────────────────────────────────────────────

def parse_key(key: Any) -> Optional[dict]:
    """``ind:u_<12 hex>.<output>`` (a member's indicator) or ``ind:h:<address>`` (a house one); else None."""
    k = str(key or "")
    m = USER_KEY_RE.match(k)
    if m:
        return {"kind": "user", "def_id": m.group(1), "output": m.group(2)}
    m = HOUSE_KEY_RE.match(k)
    if m:
        return {"kind": "house", "address": m.group(1)}
    return None


# ─── the bars: closed only, and late by H10's daily rule ─────────────────────

def _iso(t: Any) -> Optional[str]:
    if isinstance(t, int) and not isinstance(t, bool) and 19000101 <= t <= 99991231:
        return "%04d-%02d-%02d" % (t // 10000, (t // 100) % 100, t % 100)
    return None


def last_closed_session(now: float) -> Optional[str]:
    """The newest session whose daily bar has CLOSED at ``now`` (the closed alert lane's boundary), ISO."""
    from zoneinfo import ZoneInfo
    from api.services import indicator_alert_evaluator as ev
    from api.services.data_freshness import _is_session
    d = datetime.fromtimestamp(now, ZoneInfo("America/New_York")).date()
    for _ in range(14):
        close_at = ev.bar_close_epoch(int(d.strftime("%Y%m%d")), TF)
        if _is_session(d) and close_at is not None and close_at <= now:
            return d.isoformat()
        d -= timedelta(days=1)
    return None


def late_sentence(closed: Sequence[Mapping[str, Any]], now: float) -> Optional[str]:
    """Why the newest closed bar is LATE (H10's daily rule), or None when it is on schedule."""
    from api.services import data_freshness
    if not closed:
        return None
    last = _iso(closed[-1].get("t"))
    due = data_freshness.due_of(data_freshness.RULE_DAILY, last) if last else None
    session = last_closed_session(now)
    if not due or not session:
        return None
    if session >= due["lateFrom"]:
        return (f"the newest daily bar on this server is {last}; the next session's was due {due['nextDue']} "
                f"and is still missing, so a value here would be {last}'s carried forward")
    return None


BarsReader = Callable[[str, str, int], list]


def _read_bars(sym: str, tf: str, want: int) -> list:
    from api.services import definition_recheck as dr
    return dr._read_bars(sym, tf, want)


def closed_bars(sym: str, want: int, now: float, reader: BarsReader) -> list:
    from api.services import definition_recheck as dr
    return dr.closed_only(list(reader(sym, TF, int(want)) or []), TF, now)


# ─── one output's value on the newest closed bar ─────────────────────────────

def _finite(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def is_yes_no(column: Sequence[Any]) -> bool:
    """Every value is 0 or 1, and both occur (G7's ``isYesNo``, the same rule)."""
    one = zero = False
    for v in column:
        if not _finite(v):
            continue
        if v == 1:
            one = True
        elif v == 0:
            zero = True
        else:
            return False
    return one and zero


def is_signal(definition: Mapping[str, Any], output: str, column: Sequence[Any]) -> bool:
    """A signal output: a markers plot, a plot with a marker, an output the member marked, or a yes/no column."""
    from api.services import definition_recheck as dr
    for p in definition.get("plots") or []:
        if isinstance(p, Mapping) and str(p.get("key")) == output:
            if p.get("style") == "markers" or isinstance(p.get("marker"), Mapping):
                return True
    if any(str(m.get("output") or "") == output for m in dr.marks_of(definition)):
        return True
    return is_yes_no(column)


def cell_of(column: Sequence[Any], t: Any, *, signal: bool) -> dict:
    """The cell for a column computed over closed bars: its LAST element, never an earlier one."""
    from api.services import definition_recheck as dr
    day = _iso(t) or str(t)
    if not column:
        return refused(R_NO_VALUE, f"no value on the newest closed bar ({day})")
    if signal:
        fired = dr.fired_at(list(column), len(column) - 1)
        if fired is None:
            return refused(R_NO_VALUE, f"no value on the newest closed bar ({day})")
        return {"state": STATE_SIGNAL, "fired": bool(fired), "t": day}
    v = column[-1]
    if not _finite(v):
        return refused(R_NO_VALUE, f"no value on the newest closed bar ({day})")
    return {"state": STATE_VALUE, "value": float(v), "t": day}


# ─── the two kinds of column ─────────────────────────────────────────────────

def _house_plots() -> Dict[str, dict]:
    """``{address: {label, inputs, signal}}`` from the alert catalog (the one enumeration of house addresses)."""
    from api.services import indicator_alert_evaluator as ev
    out: Dict[str, dict] = {}
    for group in ev.alert_catalog():
        for p in group.get("plots") or [{"value": group.get("indicator"), "label": group.get("label")}]:
            address = str(p.get("value") or "")
            if not address:
                continue
            # ⛔ a RELATION alert (`bb`: the close, judged against a band looked up as the threshold) reports the
            # close, not the indicator its label names; as a column it would print a price under "Bollinger Bands"
            if any(k[0] == address and v.get("kind") == "address" for k, v in ev.THRESHOLD_OPERAND.items()):
                continue
            label = str(p.get("label") or address)
            if label != group.get("label"):
                label = f"{group.get('label')}: {label}"
            signal = any(k[0] == address and v.get("kind") == "const" and v.get("value") == 0.5
                         for k, v in ev.THRESHOLD_OPERAND.items())
            out[address] = {"label": label, "inputs": dict(p.get("inputs") or {}), "signal": signal}
    return out


def house_column(address: str, sym: str, *, now: float, reader: BarsReader) -> dict:
    from api.services import alert_series
    from api.services import indicator_alert_evaluator as ev
    plots = _house_plots()
    plot = plots.get(address)
    if plot is None or alert_series.series_function(ev.resolve_address(address)) is None:
        return refused(R_NOT_FOUND, f"{address} is not a UCT house indicator")
    want = ev.bars_needed_for_alert({"indicator": address, "params_json": None})
    closed = closed_bars(sym, want, now, reader)
    if not closed:
        return refused(R_NO_BARS, f"this server holds no closed daily bars for {sym}")
    late = late_sentence(closed, now)
    if late:
        return refused(R_DATA_LATE, late)
    series = alert_series.series_for(ev.resolve_address(address), closed, dict(plot["inputs"]))
    col = list(series or [])
    if len(col) != len(closed):
        return refused(R_NOT_COMPUTABLE, "the house column answered a column of the wrong length")
    return cell_of(col, closed[-1].get("t"), signal=plot["signal"])


def bars_wanted(row: Mapping[str, Any], output: str, sym: str) -> int:
    """How many daily bars one output of a member definition reads (the alert lane's own derivation)."""
    from api.services import indicator_alert_evaluator as ev
    return ev.bars_needed_for_alert({"indicator": f"{row.get('def_id')}.{output}", "user_id": row.get("user_id"),
                                     "def_version": row.get("version"), "sym": sym, "tf": TF})


def user_columns(row: Mapping[str, Any], outputs: Sequence[str], sym: str, *, now: float,
                 reader: BarsReader, want: Optional[int] = None,
                 keep: Optional[dict] = None) -> Dict[str, dict]:
    """Every asked output of one member definition on ``sym``: ONE server-lane computation for all of them.

    ``want`` (G15): the bars to read, when the caller derived it once for a whole universe (``bars_wanted``).
    ``keep`` (G15): handed a dict, it receives the closed bars (``closed``) and the computed columns (``columns``),
    so a caller that needs the whole column (the nightly "find more like this") reads THIS computation, never a
    second one."""
    from api.services import definition_recheck as dr
    definition = row.get("definition") or {}
    if want is None:
        want = bars_wanted(row, outputs[0], sym)
    closed = closed_bars(sym, want, now, reader)
    if keep is not None:
        keep["closed"] = closed
    if not closed:
        return {o: refused(R_NO_BARS, f"this server holds no closed daily bars for {sym}") for o in outputs}
    late = late_sentence(closed, now)
    if late:
        return {o: refused(R_DATA_LATE, late) for o in outputs}
    try:
        cols, skipped = dr.compute_columns(row, closed, sym, TF)
    except dr.NotComputable as exc:
        cols, skipped = {}, {}
        for part in exc.sentence.split("; "):
            name, sep, why = part.partition(": ")
            if sep and name in outputs:
                skipped[name] = why
        if not skipped:
            return {o: refused(R_NOT_COMPUTABLE, exc.sentence) for o in outputs}
    if keep is not None:
        keep["columns"] = cols
    out: Dict[str, dict] = {}
    for o in outputs:
        if o in cols:
            out[o] = cell_of(cols[o], closed[-1].get("t"), signal=is_signal(definition, o, cols[o]))
        elif o in skipped:
            other = _ANOTHER_SYMBOL_RE.search(skipped[o])
            out[o] = (refused(R_ANOTHER_SYMBOL, f"it reads another symbol ({other.group(1)}); a column is computed "
                                                f"on its row's symbol only")
                      if other else refused(R_NOT_COMPUTABLE, skipped[o]))
        else:
            out[o] = refused(R_NOT_FOUND, f"this indicator has no output {o!r}")
    return out


# ─── a table's request ───────────────────────────────────────────────────────

def _label_of(row: Mapping[str, Any], output: str) -> str:
    d = row.get("definition") or {}
    name = str((d.get("meta") or {}).get("shortName") or (d.get("meta") or {}).get("name") or row.get("def_id"))
    plots = [p for p in d.get("plots") or [] if isinstance(p, Mapping)]
    if len(plots) <= 1:
        return name
    title = next((str(p.get("title") or p.get("key")) for p in plots if str(p.get("key")) == output), output)
    return f"{name}: {title}"


def columns_for(user_id: Any, keys: Sequence[str], syms: Sequence[str], *, now: Optional[float] = None,
                reader: Optional[BarsReader] = None,
                load: Optional[Callable[[Any, str], Optional[dict]]] = None) -> dict:
    """``{key: {label, cells: {SYM: cell}}}`` for a table's indicator columns."""
    now = time.time() if now is None else now
    reader = reader or _read_bars
    if load is None:
        from api.services import user_definitions
        load = user_definitions.get
    want_syms = [str(s).upper() for s in syms if str(s).strip()]
    want_syms = list(dict.fromkeys(want_syms))
    out: dict = {}
    parsed = []
    for key in keys:
        spec = parse_key(key)
        if spec is None:
            continue
        parsed.append((str(key), spec))
    by_def: Dict[str, List[str]] = {}
    for i, (key, spec) in enumerate(parsed):
        if i >= MAX_COLUMNS:
            out[key] = {"label": key, "refused": refused(R_TOO_MANY, f"at most {MAX_COLUMNS} indicator columns "
                                                                     "are computed per table"), "cells": {}}
            continue
        if not enabled():
            out[key] = {"label": key, "refused": refused(R_GATE_OFF, "indicator columns are switched off on this "
                                                                     "server"), "cells": {}}
            continue
        if spec["kind"] == "user":
            by_def.setdefault(spec["def_id"], []).append(key)
        else:
            plot = _house_plots().get(spec["address"])
            out[key] = {"label": (plot or {}).get("label") or spec["address"], "cells": {}}
    syms_now, syms_over = want_syms[:MAX_SYMBOLS], want_syms[MAX_SYMBOLS:]
    rows: Dict[str, Optional[dict]] = {}
    for def_id, ks in by_def.items():
        try:
            rows[def_id] = load(user_id, def_id)
        except ValueError:
            rows[def_id] = None
        row = rows[def_id]
        for k in ks:
            out[k] = {"label": _label_of(row, parse_key(k)["output"]) if row else k, "cells": {}}
            if row is None:
                out[k]["refused"] = refused(R_NOT_FOUND, "this indicator is not one of your saved indicators "
                                                         "(it may have been deleted)")
    for sym in syms_now:
        for def_id, ks in by_def.items():
            row = rows.get(def_id)
            if row is None:
                continue
            outputs = [parse_key(k)["output"] for k in ks]
            cells = user_columns(row, outputs, sym, now=now, reader=reader)
            for k, o in zip(ks, outputs):
                out[k]["cells"][sym] = cells[o]
        for key, spec in parsed[:MAX_COLUMNS]:
            if spec["kind"] == "house" and "refused" not in out.get(key, {}):
                out[key]["cells"][sym] = house_column(spec["address"], sym, now=now, reader=reader)
    for sym in syms_over:
        for key in out:
            if "refused" not in out[key]:
                out[key]["cells"][sym] = refused(R_TOO_MANY, f"only the first {MAX_SYMBOLS} symbols of a table are "
                                                             "computed")
    return out


def catalog_for(user_id: Any) -> list:
    """What the column picker offers: the member's live indicators (one entry per output) and the house ones."""
    from api.services import user_definitions
    out = []
    for row in user_definitions.list_for_user(user_id):
        d = row.get("definition") or {}
        for p in d.get("plots") or []:
            if not isinstance(p, Mapping) or not p.get("key") or p.get("style") == "hlines":
                continue
            out.append({"key": f"{KEY_PREFIX}{row['def_id']}.{p['key']}", "label": _label_of(row, str(p["key"])),
                        "group": "Your indicators"})
    for address, plot in _house_plots().items():
        out.append({"key": f"{KEY_PREFIX}h:{address}", "label": plot["label"], "group": "UCT indicators"})
    return out
