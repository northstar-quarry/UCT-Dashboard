"""⭐⭐ THE SCRIPT LANE ON THE SERVER (2026-11-29, owner: "You decide it all ... full approval").

A JavaScript indicator (``compute.kind == "script"``) computed for alerts and scans: the SAME prelude the chart runs
(``app/src/components/chart/engine/jsLane/prelude.js``, read verbatim, never a copy), in QuickJS through the ``quickjs``
binding (the same engine family the chart's wasm build is), so one source answers on both hosts.

* ⛔ The same limits as the chart: a time limit and a memory ceiling; a script past either is refused by name.
* ⭐⭐ (2026-12-01) ITS UCT DATA READS (``compute.data``, ``bar.data(id)``) ARE SERVED, AS THE FORMULA LANE'S: each id is
  ONE ordinary formula tree, ``sym(<id>, close)``, computed by the caller (``alert_user_series._make_value_fn``, the
  server's data supply placing it point in time on the alert's own bars) and handed to the run as ``IN.data``; a read
  that lane refuses refuses the script by its own gate. ⛔ The member's own series (``MY:OWN_*``) are private and never
  read by alerts, scans or backtests: refused here by name (``GUARD_OWN_DATA``), never run on empty data.
* ⛔ A host without the binding refuses every script document by name (``available``), never computes it another way.
* ⭐⭐ (2026-11-30, gap #1) ITS OTHER SYMBOLS AND HIGHER TIMEFRAMES (``compute.symbols`` / ``compute.timeframes``) ARE
  SERVED, AS THE FORMULA LANE'S. The declaration is refused whole by name first (``read_refusal``: the shared
  other-symbol guard ``alert_user_series.cross_symbol_refusal`` and the timeframes of ``crossContext.json``); each read
  the script asks for is ONE ordinary formula tree (``read_tree``: ``sym('SPY', close)``, ``tf(close, 'W')``,
  ``sym('XLK', tf(close, 'W'))``), the chart's own (``jsLane/scriptReads.js::readTree``), computed by the caller's
  reader (``alert_user_series._make_value_fn`` on the store's bars) and handed to the sandbox through ``__uctHostRead``.
* ⭐⭐ (2026-11-30, gap #2) ITS DRAWINGS ARE THE CHART'S ONLY. A colour by bar, a fill's colour, a background and a
  candle's colour are NUMBERS in the run's columns (the packed colour word the chart paints), so an alert reads them
  like any value. Labels, boxes, lines and tables are never a column: ``run`` returns them apart (``drawings``), with
  ``DRAWINGS_NOTE``, and nothing an alert reads is built from them. The run gets the same caps as the chart's
  (``drawingBounds.json``) and every drawing refusal by the same name (``UCT-REFUSED[<guard>]``).
"""
from __future__ import annotations

import datetime as _dt
import functools
import json
import math
import pathlib
import re
from typing import Any, Callable, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple
from zoneinfo import ZoneInfo

from api.services import door_in_view   # (2026-12-22) where a check's drawings stand, and what it drew along the way
from api.services import door_last_bar_drawing   # (2026-12-24) the ids left after a check's run
from api.services import door_run_reading   # (2027-01-01) what a run says, as words
from api.services import door_swing_labels   # (2027-01-01) the labels that name their swing

PRELUDE_PATH = (pathlib.Path(__file__).resolve().parents[2] / "app" / "src" / "components" / "chart" / "engine"
                / "jsLane" / "prelude.js")
#: ⭐⭐ (gap #2) the drawing caps, the chart's own file (``jsSandbox.js::DRAWING_CAPS`` reads it too)
DRAWING_BOUNDS_PATH = PRELUDE_PATH.parent / "drawingBounds.json"
#: what an alert or a scan says of a script's drawings: they are on the chart, never a value
DRAWINGS_NOTE = ("its labels, boxes, lines and tables are drawn on the chart only; alerts and scans read the script's "
                 "numbers (its lines, and its colours as numbers), never its drawings")
TIME_LIMIT_S = 2
#: the longest clock a caller may ask for by name (the door's one run at the chart's own depth, `door_chart_depth`). The engine lets
#: every other thread run while it works, so such a run holds the turn that asked and nothing else
LONG_TIME_LIMIT_S = 5
MEMORY_BYTES = 64 * 1024 * 1024
MAX_BARS = 5000

GUARD_UNAVAILABLE = "script:server-unavailable"
GUARD_DATA = "script:server-data"
#: ⭐⭐ (2026-12-01) a script reading the member's own series (``member_own_data.REFUSALS``' code): never on the server
GUARD_OWN_DATA = "own-data:private"
GUARD_RUN = "script:runtime"
GUARD_DEADLINE = "script:deadline"
#: ⭐ (2026-12-21) what an alert says of a script stopped by the clock: the chart fits such a program to its newest bars
#: (``scriptColumns.js::fitAfterStop``); an alert does not yet, and says so instead of "ran past 2 s"
ALERT_TOO_MUCH_WORK = (f"this indicator is too much work for an alert over {MAX_BARS:,} bars; the chart draws it over its "
                       "newest bars")
#: the ids of the paths the sandbox draws for a line shifted ahead (`prelude.js::__run`)
AHEAD_ID = "ahead:"
#: ⭐⭐ (2026-12-14, set d multi_timeframe-D004) the read rounds ran out: a limit of THIS run's supply, not the program's
#: mistake (it was `script:runtime`, so the self-check told the member a build the chart draws "stops with an error")
GUARD_READ_ROUNDS = "script:read-rounds"
#: a declared timeframe outside ``crossContext.json::scriptTimeframes`` (``scriptReads.js::SCRIPT_TIMEFRAME_GUARD``)
GUARD_TIMEFRAME = "script:timeframe"
#: the source declares a symbol or timeframe the stored document does not supply (``SCRIPT_READS_UNDECLARED_GUARD``)
GUARD_READS_UNDECLARED = "script:reads-undeclared"


#: ⭐⭐ (2026-12-12, lane V) what an alert says of a script whose answer depends on where the history starts: the chart runs it
#: over every bar it loads (up to 12,500 daily bars), an alert over the newest ``MAX_BARS``
#: (2026-12-30) what an alert says of a program that uses a saved formula settled by later bars (`definition_uses.used_ahead`)
AHEAD_NOTE = ("it uses {name}, which reads {reach}: on the newest bar, the one an alert looks at, {name} has no final value yet, "
              "so this alert may never fire. To be told when it is known, read it that many bars later in {name} itself")
STARTS_NOTE = ("this indicator's value depends on how far back the history goes (a running total, or a first or highest bar "
               "ever): the alert runs it over the newest 5,000 bars, so on a chart holding more its number can differ")


#: ⭐⭐ (2026-12-29) WHERE THE CHART ENDS. A script that reads ``bar.isLast`` or ``bar.count`` may do it only to draw (a table on
#: the newest bar), or its outputs may depend on it. ⚰️ The text alone was the answer: every output of a script that
#: mentioned either was refused an alert, the line beside a last-bar table included. Now the run says whether it READ either
#: (``meta.live``, the prelude's own getters), and one more run, settled (`run`), says which outputs change.
GUARD_CHART_END = "script:chart-end"
CHART_END_WHY = ("reads where the chart ends (bar.isLast or bar.count), so its value on a bar changes once newer bars "
                 "arrive. An output computed without them can be alerted on")


def reads_chart_end(result: Mapping[str, Any]) -> bool:
    """Did this run read ``bar.isLast`` or ``bar.count``? A run that read neither cannot depend on where the chart ends."""
    return (result.get("meta") or {}).get("live") is True


def _same(a: Any, b: Any) -> bool:
    return a == b or (isinstance(a, float) and isinstance(b, float) and a != a and b != b)


def settles(result: Mapping[str, Any], settled: Mapping[str, Any], key: Optional[str]) -> bool:
    """Is one output the same, bar for bar, in a run and in its settled run (``run(..., settled=True)``)? With ``key``
    None the question is asked of the script's ``bar.alert()`` calls. An output only one of the two returns is not."""
    if key is None:
        return (result.get("alerts") or {}) == (settled.get("alerts") or {})
    a, b = (result.get("columns") or {}).get(key), (settled.get("columns") or {}).get(key)
    return (isinstance(a, list) and isinstance(b, list) and len(a) == len(b)
            and all(_same(x, y) for x, y in zip(a, b)))


def depends_on_start(full: Mapping[str, Any], later: Mapping[str, Any], last: int = 20) -> bool:
    """Do two runs of one script that end on the same bar, the second starting later, disagree on their newest ``last``
    bars? (An average that only still carries a trace of its first bars agrees to 1 part in 10,000.)"""
    for key, col in (full.get("columns") or {}).items():
        other = (later.get("columns") or {}).get(key) or []
        for a, b in zip(col[-last:], other[-last:]):
            if (a is None) != (b is None) or (a is not None and abs(a - b) > 1e-4 * max(1e-9, abs(a), abs(b))):
                return True
    return False


class ScriptRefused(Exception):
    def __init__(self, guard: str, sentence: str):
        super().__init__(f"{guard}: {sentence}")
        self.guard = guard
        self.sentence = sentence


def declared_uses(source: Any) -> List[Dict[str, Any]]:
    """``[{alias, name, output}]``: the saved indicators a program declares in ``uses``, as the sandbox itself reads its
    declaration (never a regex of the source; no bar is run). [] when it declares none or does not load."""
    if not isinstance(source, str) or "uses" not in source or not available():
        return []
    import quickjs
    try:
        ctx = quickjs.Context()
        ctx.set_memory_limit(MEMORY_BYTES)
        ctx.set_time_limit(TIME_LIMIT_S)
        ctx.eval(prelude())
        ctx.eval(ctx.eval(f"__sited({json.dumps(source)})"))
        return [dict(u) for u in json.loads(ctx.eval("JSON.stringify(__uses)"))]
    except Exception:  # noqa: BLE001 -- a program that does not load is refused by its own run
        return []


def available() -> bool:
    try:
        import quickjs  # noqa: F401
    except Exception:  # noqa: BLE001
        return False
    return PRELUDE_PATH.exists()


@functools.lru_cache(maxsize=1)
def prelude() -> str:
    """The prelude's JavaScript: the text inside ``export const PRELUDE = String.raw`...``` in prelude.js."""
    text = PRELUDE_PATH.read_text(encoding="utf-8")
    start = text.index("String.raw`") + len("String.raw`")
    end = text.rindex("`")
    return text[start:end]


@functools.lru_cache(maxsize=1)
def drawing_caps() -> Dict[str, int]:
    """``{maxDrawings, maxTableCells, maxTextChars, maxFutureBars}`` (``drawingBounds.json``), handed to every run as ``IN.caps``."""
    bounds = json.loads(DRAWING_BOUNDS_PATH.read_text(encoding="utf-8"))
    return {k: int(bounds[k]) for k in ("maxDrawings", "maxTableCells", "maxTextChars", "maxFutureBars")}


def prelude_refusal(message: str) -> Optional[tuple]:
    """``(guard, sentence)`` of a refusal the prelude raised by name (``UCT-REFUSED[<guard>] <sentence>``), or None."""
    at = message.find("UCT-REFUSED[")
    end = message.find("] ", at) if at >= 0 else -1
    if at < 0 or end < 0:
        return None
    return message[at + 12:end], message[end + 2:].strip()


def _cross_context() -> Mapping[str, Any]:
    from api.services import conversation_preflight
    return conversation_preflight.cross_context()


def _names(v: Any) -> List[str]:
    out: List[str] = []
    for x in v if isinstance(v, list) else []:
        if isinstance(x, str) and x.strip() and x.strip().upper() not in out:
            out.append(x.strip().upper())
    return out


def script_reads(definition: Mapping[str, Any]) -> tuple:
    """``(symbols, timeframes)`` the document declares, upper-cased, without repeats (``scriptReads.js::scriptReadsOf``)."""
    compute = definition.get("compute") or {}
    return _names(compute.get("symbols")), _names(compute.get("timeframes"))


#: ⭐⭐ (2026-12-20, SEC-15 measured on Deepvue) the 4th part of a daily read key that asks for THE DAY THE BAR IS INSIDE
#: (a Deepvue program's daily accessor on an intraday chart): ``scriptReads.js::READ_INSIDE``
READ_INSIDE = "now"
# ⭐⭐ (2026-12-20, SEC-06) the daily bars' own arrays on an intraday chart (Deepvue's ``daily.series`` / ``daily.index``):
# ``|D|<field>|raw`` is one value per DAILY bar (``time`` in ms), ``|D|index|raw`` per chart bar the day it is inside
# (``scriptReads.js::READ_RAW``, the twin)
READ_RAW = "raw"
RAW_FIELDS = ("open", "high", "low", "close", "volume", "time", "index")


def read_key(sym: str, tf: str, field: str, back: int = 0, inside: bool = False) -> str:
    """``<sym>|<tf>|<field>``; a read ``back`` closed periods before the last one (2026-12-13) adds ``|<back>``, a daily
    read of the day the bar is inside (2026-12-20) ``|now`` (``scriptReads.js::readKey``)."""
    return f"{sym or ''}|{tf or ''}|{field}" + ("|" + READ_INSIDE if inside else f"|{back}" if back > 0 else "")


def read_back_max() -> int:
    """The most closed periods back one read reaches (``crossContext.json::scriptReadBackMax``)."""
    return int(_cross_context()["scriptReadBackMax"])


#: (2026-12-13) ``bar.intrabars``: the lower codes and fields (``scriptReads.js::SCRIPT_INTRABAR_CODES`` / ``_FIELDS``)
INTRABAR_CODES = ("D",)
INTRABAR_FIELDS = ("open", "high", "low", "close", "volume", "time")
_NEW_YORK = ZoneInfo("America/New_York")
_INTRABAR_FIELD = re.compile(r"([a-z]+)\[(x?)\]")


def intrabar_minutes() -> List[str]:
    """⭐⭐ (2026-12-31) The minute timeframes read INSIDE each bar (``crossContext.json::scriptIntrabarMinutes``)."""
    return [str(c) for c in _cross_context()["scriptIntrabarMinutes"]]


def minute_source(code: str) -> str:
    """The store timeframe a minute code is built from (``lowerTf.js::lowerTfSourceOf``)."""
    return next(s for s in ("15", "5", "1") if int(code) % int(s) == 0)


def _ny(t: Any) -> Optional[tuple]:
    """``(yyyymmdd, minutes after midnight)`` in New York of a bar's time in seconds, or None."""
    if isinstance(t, bool) or not isinstance(t, (int, float)):
        return None
    d = _dt.datetime.fromtimestamp(t, _NEW_YORK)
    return d.year * 10000 + d.month * 100 + d.day, d.hour * 60 + d.minute


def minute_series(rows: Sequence[Mapping[str, Any]], code: str, extended: bool = False) -> List[Dict[str, Any]]:
    """The store's bars as bars of ``code`` minutes, counted from 09:30 to the session's close (from 04:00 to four hours past it
    when ``extended``), each ``{t, o, h, l, c, v, day, minute}`` (``lowerTf.js::intrabarSeries``, the same rule: a minute nobody
    traded has no bar, and a first bar the supply begins inside is left out)."""
    from api.services.tradingview_session import SESSION_OPEN_MINUTE, tradingview_close_minute
    start, step, src = (240 if extended else SESSION_OPEN_MINUTE), int(code), int(minute_source(code))
    days: Dict[int, Dict[int, Dict[int, Any]]] = {}
    closes: Dict[int, Any] = {}
    for b in rows or []:
        at = _ny(b.get("t"))
        if at is None:
            continue
        ymd, m = at
        if ymd not in closes:
            closes[ymd] = tradingview_close_minute(ymd)
        close = closes[ymd]
        if close is None or m < start or m >= (close + 240 if extended else close):
            continue
        days.setdefault(ymd, {}).setdefault((m - start) // step, {}).setdefault(m, b)
    out: List[Dict[str, Any]] = []
    for n, ymd in enumerate(sorted(days)):
        for k in sorted(days[ymd]):
            held = days[ymd][k]
            first, opens = min(held), start + k * step
            if n == 0 and k == min(days[ymd]) and first - opens >= src:
                continue
            bars = [held[m] for m in sorted(held)]
            out.append({"t": bars[0]["t"] - (first - opens) * 60, "o": bars[0].get("o"), "h": max(x["h"] for x in bars),
                        "l": min(x["l"] for x in bars), "c": bars[-1].get("c"),
                        "v": sum(x["v"] for x in bars if isinstance(x.get("v"), (int, float))), "day": ymd, "minute": opens})
    return out


def minute_intrabar_column(chart_rows: Sequence[Mapping[str, Any]], minute_rows: Sequence[Mapping[str, Any]], chart_tf: str,
                           code: str, field: str, extended: bool = False, cut: Optional[Dict[Any, Any]] = None) -> Optional[List[Any]]:
    """⭐⭐ (2026-12-31) per chart bar, ``field`` of every ``code``-minute bar inside it, oldest first: the browser's
    ``scriptIntrabars.js::minuteIntrabarColumn``, one table of cases for both (``tests/fixtures/js_minute_intrabars.json``).
    None where ``code`` is above the chart's timeframe."""
    from api.services import ast_interpret as _lane
    from api.services.tradingview_session import SESSION_OPEN_MINUTE, tradingview_close_minute
    pick = {"open": "o", "high": "h", "low": "l", "close": "c", "volume": "v"}
    chart_tf = str(chart_tf)

    def series(ext: bool) -> List[Dict[str, Any]]:
        if cut is None:
            return minute_series(minute_rows, code, ext)
        if (code, ext) not in cut:
            cut[(code, ext)] = minute_series(minute_rows, code, ext)
        return cut[(code, ext)]

    def val(b: Mapping[str, Any]) -> Any:
        if field == "time":
            return _ms(b.get("t"))
        if field == "minute":
            at = _ny(b.get("t"))
            return at[1] if at else None
        x = b.get(pick[field])
        return x if isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) else None
    if chart_tf.isdigit():
        own = int(chart_tf)
        if int(code) > own:
            return None
        if int(code) == own:
            return [[val(b)] for b in chart_rows]

        def outside(b: Mapping[str, Any]) -> bool:
            at = _ny(b.get("t"))
            close = tradingview_close_minute(at[0]) if at else None
            return close is not None and (at[1] < SESSION_OPEN_MINUTE or at[1] >= close)
        inner = series(any(outside(b) for b in chart_rows))
        out: List[Any] = []
        j = 0
        for i, b in enumerate(chart_rows):
            since = b.get("t")
            upto = since + own * 60
            if i + 1 < len(chart_rows):
                upto = min(upto, chart_rows[i + 1]["t"])
            while j < len(inner) and inner[j]["t"] < since:
                j += 1
            k, got = j, []
            while k < len(inner) and inner[k]["t"] < upto:
                got.append(val(inner[k]))
                k += 1
            out.append(got)
        return out
    key_of = {"W": lambda iso: _lane._tf_bucket(iso, "W"), "M": lambda iso: iso[:7], "D": lambda iso: iso}.get(chart_tf)
    if key_of is None:
        return None
    groups: Dict[str, List[Any]] = {}
    for b in series(bool(extended)):
        d = str(b["day"])
        groups.setdefault(key_of(f"{d[:4]}-{d[4:6]}-{d[6:]}"), []).append(val(b))
    isos = [_lane._iso_day(b.get("t")) for b in chart_rows]
    return [list(groups.get(key_of(iso), [])) if iso else [] for iso in isos]


def intrabar_column(chart_rows: Sequence[Mapping[str, Any]], day_rows: Sequence[Mapping[str, Any]], chart_tf: str,
                    field: str) -> Optional[List[Any]]:
    """⭐⭐ (2026-12-13) per chart bar, ``field`` of every daily bar inside it, oldest first (``time`` in ms): on a weekly
    chart the days of its week, on a monthly one of its month, on a daily chart the day itself (``day_rows`` unused). None
    on a chart below a day (``scriptColumns.js::intrabarColumn``, the same rule)."""
    from api.services import ast_interpret as _lane
    key_of = {"W": lambda iso: _lane._tf_bucket(iso, "W"), "M": lambda iso: iso[:7], "D": lambda iso: iso}.get(str(chart_tf))
    if key_of is None:
        return None
    pick = {"open": "o", "high": "h", "low": "l", "close": "c", "volume": "v"}

    def val(b: Mapping[str, Any]) -> Any:
        if field == "time":
            return _ms(b.get("t"))
        x = b.get(pick[field])
        return x if isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) else None
    if str(chart_tf) == "D":
        return [[val(b)] for b in chart_rows]
    groups: Dict[str, List[Any]] = {}
    for b in day_rows or []:
        iso = _lane._iso_day(b.get("t"))
        if iso:
            groups.setdefault(key_of(iso), []).append(val(b))
    out: List[Any] = []
    for b in chart_rows:
        iso = _lane._iso_day(b.get("t"))
        out.append(list(groups.get(key_of(iso), [])) if iso else [])
    return out


def read_ahead() -> int:
    """(2026-12-20, set n capability-N118) the days after a read k back computed in the same round
    (``crossContext.json::scriptReadAhead``, ``jsWorkerClient.js::withReadsAhead``)."""
    return int(_cross_context()["scriptReadAhead"])


_PLAIN_READ = re.compile(r"^([^|]*)\|([^|]+)\|(open|high|low|close|volume|time)(?:\|([1-9][0-9]*))?$")


def with_reads_ahead(keys: Sequence[str]) -> List[str]:
    """Each key, then for a plain read k periods back the same field's next ``read_ahead()`` periods (to the bound): a loop
    over days stops at its first missing value, so each round named one more day (82 rounds on N118). Never raises.

    ⭐⭐ (2026-12-29) ONLY FROM A READ THAT IS ALREADY k > 0 PERIODS BACK. ⚰️ `bar.tf('W', 'close')`, the newest finished
    week, brought the 31 weeks before it, each its own pass over the whole history: 95% of the run (828 ms a symbol at
    750 bars for one weekly and one monthly read, 41 ms for a program that reads neither), in every alert check, table
    cell and nightly screen. A loop asks for period 1 in its next round, and the read-ahead starts there."""
    out: List[str] = []
    for key in keys:
        if key not in out:
            out.append(key)
        m = _PLAIN_READ.match(str(key))
        if not m:
            continue
        back = int(m.group(4) or 0)
        if back == 0:
            continue
        for k in range(back + 1, min(read_back_max(), back + read_ahead()) + 1):
            nk = f"{m.group(1)}|{m.group(2)}|{m.group(3)}|{k}"
            if nk not in out:
                out.append(nk)
    return out


def parse_read_key(key: str) -> Optional[Dict[str, Any]]:
    """``{base, sym, tf, field, back}`` of a read key, or None (``scriptReads.js::parseReadKey``): ``base`` is the same read
    at back 0, the key a declaration supplies."""
    parts = str(key).split("|")
    if len(parts) not in (3, 4):
        return None
    sym, tf, field = parts[0], parts[1], parts[2]
    m = _INTRABAR_FIELD.fullmatch(field)
    if field.endswith(("[]", "[x]")):
        if len(parts) != 3 or not m:
            return None
        if not sym and tf in intrabar_minutes():       # (2026-12-31) the minutes inside each bar, `[x]` the extended hours too
            if m.group(1) not in INTRABAR_FIELDS + ("minute",):
                return None
            return {"base": f"|{tf}|close", "sym": "", "tf": tf, "field": m.group(1), "back": 0, "intrabars": True,
                    **({"extended": True} if m.group(2) else {})}
        if m.group(2):
            return None
        # (2026-12-13) the lower timeframe's bars inside each chart bar (``bar.intrabars``, ``scriptReads.js::parseReadKey``)
        if sym or tf not in INTRABAR_CODES or m.group(1) not in INTRABAR_FIELDS:
            return None
        return {"base": f"|{tf}|close", "sym": "", "tf": tf, "field": m.group(1), "back": 0, "intrabars": True}
    if len(parts) == 3 and tf and read_helper(field):
        # (2026-12-13) a helper on a higher timeframe: allowed wherever that timeframe's own read is
        return {"base": f"{sym}|{tf}|close", "sym": sym, "tf": tf, "field": field, "back": 0, "helper": True}
    if len(parts) == 4 and parts[3] == READ_RAW:
        if tf != "D" or field not in RAW_FIELDS:
            return None
        return {"base": f"{sym}|{tf}|close", "sym": sym, "tf": tf, "field": field, "back": 0, "raw": True}
    if len(parts) == 4 and parts[3] == READ_INSIDE:
        # (2026-12-20) the day the bar is inside: a daily read (any symbol), or (2026-12-21) a weekly or monthly read of the
        # chart's own symbol, the period the bar is inside (``scriptReads.js::parseReadKey``)
        if not (tf == "D" or (not sym and tf in ("W", "M"))):
            return None
        base = f"{sym}|{tf}|close" if read_helper(field) else f"{sym}|{tf}|{field}"
        return {"base": base, "sym": sym, "tf": tf, "field": field, "back": 0, "inside": True,
                **({"helper": True} if read_helper(field) else {})}
    back = 0
    if len(parts) == 4:
        if not re.fullmatch(r"[1-9][0-9]*", parts[3]):
            return None
        back = int(parts[3])
        if back > read_back_max() or not tf:
            return None
    if field == "time":
        # (2026-12-22) the start of a finished week or month of the chart's own symbol: allowed wherever its values are
        return ({"base": f"|{tf}|close", "sym": "", "tf": tf, "field": field, "back": back, "start": True}
                if not sym and tf in ("W", "M") else None)
    if tf and read_helper(field):                      # (2027-01-02) a helper k closed periods back (``bar.tfTa(..., k)``)
        return {"base": f"{sym}|{tf}|close", "sym": sym, "tf": tf, "field": field, "back": back, "helper": True}
    return {"base": f"{sym}|{tf}|{field}", "sym": sym, "tf": tf, "field": field, "back": back}


def daily_raw_column(field: str, frame_bars: List[Mapping[str, Any]], chart_bars: List[Mapping[str, Any]], chart_tf: Any,
                     newest_final: bool) -> List[Any]:
    """⭐⭐ (2026-12-20, SEC-06) one ``|D|<field>|raw`` answer on one set of daily bars, as the chart holds them (the door's
    self-check; an alert's bars each stand in their own day so far, ``daily_raw_walk``): each field one value per DAILY bar
    (``time`` in ms, ``_ms``), ``index`` per chart bar the day it is inside, -1 where that day is not held
    (``scriptColumns.js``, the twin)."""
    from api.services import ast_interpret
    if field == "index":
        at, _stale = ast_interpret.daily_read_placement(list(frame_bars), list(chart_bars), chart_tf, newest_final, inside=True)
        return [j if isinstance(j, int) and j >= 0 else -1 for j in at]
    short = {"open": "o", "high": "h", "low": "l", "close": "c", "volume": "v"}.get(field)
    out: List[Any] = []
    for r in frame_bars:
        x = _ms(r.get("t")) if field == "time" else r.get(short)
        out.append(x if isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) else None)
    return out


def daily_raw_walk(field: str, days: List[Mapping[str, Any]], bars: List[Mapping[str, Any]]) -> Dict[str, Any]:
    """⭐⭐⭐ (2026-12-22) one ``|D|<field>|raw`` answer for the ALERT lane, where each bar walks the days as they stood when it
    closed. ``days``: the finished ones, of the alert's symbol or of another it reads; the newest of ``bars`` is inside a day
    after them, which has a place at the end with its date and no price. ``index`` is the place of each bar's own day (-1 where
    it is not held) and carries ``ends``, how many days came before that day: the prelude (``__dvDaysAt``) ends the arrays
    there and fills the bar's own place with the day so far THROUGH THAT BAR, the values its ``daily.close`` reads.
    ⚰️ With the finished days alone every bar of today had index -1, and an alert on a by-hand ATR of the daily bars was
    silent all session. ⛔ Never a price of today in the array itself: it would be the newest bar's, on every bar (look-ahead)."""
    from bisect import bisect_left

    from api.services.ast_interpret import _et_date_of
    today = _et_date_of(bars[-1].get("t")) if bars else None
    if field != "index":
        return {"v": daily_raw_column(field, days, [], None, True) + [_ms(today) if field == "time" else None]}
    held = [_et_date_of(r.get("t")) or "" for r in days] + [today or ""]
    ends = [bisect_left(held, _et_date_of(b.get("t")) or "") for b in bars]
    return {"v": [j if held[j] == _et_date_of(b.get("t")) else -1 for j, b in zip(ends, bars)], "ends": ends}


def weeks_on_days(code: str, field: str, back: int, frame_bars: List[Mapping[str, Any]], chart_bars: List[Mapping[str, Any]],
                  chart_tf: Any, newest_final: bool) -> List[Any]:
    """⭐⭐ (2026-12-20) a WEEKLY or MONTHLY read below a day, computed on the symbol's DAILY bars (the official closes, every
    week they hold) and placed on the day each chart bar is inside: a daily chart shows the last COMPLETED week on each
    day, so each bar shows the last completed week (``scriptColumns.js::weeksOnDays``, the twin)."""
    from api.services import ast_interpret
    rows = [dict(b) for b in frame_bars]
    col = ast_interpret.interpret(read_tree("", code, field, back), rows, opts={"tf": "D"})
    at, _stale = ast_interpret.daily_read_placement(rows, list(chart_bars), chart_tf, newest_final, inside=True)
    out: List[Any] = []
    for j in at:
        v = col[j] if isinstance(j, int) and 0 <= j < len(col) else None
        out.append(v if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None)
    return out


#: (2026-12-22) the chart's words (``scriptColumns.js::monthsFromWeeksSentence``), for a run that holds no days
MONTHS_FROM_WEEKS_NOTE = ("no daily bars are held here for {who}, so its months on this weekly run are put together from whole weeks: "
                          "each can start and end a few days off the calendar month")


def months_on_weeks(day_rows: Sequence[Mapping[str, Any]], chart_bars: Sequence[Mapping[str, Any]]) -> Callable[..., List[Any]]:
    """⭐⭐⭐ (2026-12-22, found with set x X051) A MONTHLY READ ON A WEEKLY CHART: the calendar month, computed on the symbol's DAILY
    bars exactly as on a daily chart, each week showing what its last held day shows there (``scriptColumns.js::monthsOnDays``,
    the twin). None on a week whose days are not held. ``read(field, back, starts)``; ``starts``: the month's calendar start
    instead of its close. ⭐ Each field is computed ONCE: a day shows its month's one value, and k months back is the value the
    k-th month before shows. ⚰️ One compute per k cost a run 5 s (the read-ahead asks about thirty of them)."""
    from api.services import ast_interpret as _lane
    rows = [dict(b) for b in day_rows]
    last: Dict[str, int] = {}
    month_of: List[int] = []                 # each day's month, counted from the first one held
    ends: List[int] = []                     # each month's last day
    seen = None
    for j, r in enumerate(rows):
        iso = _lane._iso_day(r.get("t"))
        if iso:
            last[_lane._tf_bucket(iso, "W")] = j
            if iso[:7] != seen:
                seen = iso[:7]
                ends.append(j)
            ends[-1] = j
        month_of.append(len(ends) - 1)
    at = [last.get(_lane._tf_bucket(iso, "W")) if iso else None for iso in (_lane._iso_day(b.get("t")) for b in chart_bars)]
    shown: Dict[Tuple[str, bool], List[Any]] = {}

    def read(field: str, back: int = 0, starts: bool = False) -> List[Any]:
        by_month = shown.get((field, starts))
        if by_month is None:
            dated = rows
            if starts:
                firsts = [period_start_ms(_lane._iso_day(r.get("t")), "M") for r in rows]
                dated = [{**r, "o": v, "h": v, "l": v, "c": v} for r, v in zip(rows, firsts)]
            col = _lane.interpret(read_tree("", "M", field, 0), dated, opts={"tf": "D"})
            by_month = shown[(field, starts)] = [
                float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None
                for v in (col[j] for j in ends)]
        return [by_month[month_of[j] - back] if j is not None and month_of[j] >= back else None for j in at]
    return read


def period_start_ms(iso: Optional[str], code: str) -> Optional[float]:
    """The calendar start of the week (Monday) or month (the 1st) a day is in, in ms (``scriptColumns.js::periodStartMs``)."""
    if not iso:
        return None
    d = _dt.date.fromisoformat(iso[:10])
    d = d.replace(day=1) if code == "M" else d - _dt.timedelta(days=d.weekday())
    return float((d - _dt.date(1970, 1, 1)).days * 86400000)


def period_starts(code: str, back: int, chart_bars: List[Mapping[str, Any]], chart_tf: Any,
                  frame: Optional[Mapping[str, Any]] = None) -> List[Any]:
    """⭐⭐ (2026-12-22, dev ask multi_timeframe-D004) THE START OF THE WEEK OR MONTH A CLOSE IS OF (``bar.tf('W', 'time', k)``):
    the close's own read, on the same rows with each row's prices replaced by the start of its period, so it is placed, moved
    back and blanked exactly as the close is (``scriptColumns.js::periodStarts``, the twin). ``frame``: the symbol's daily
    bars, below a day; without them no bar has a date."""
    from api.services import ast_interpret

    def dated(rows: Iterable[Mapping[str, Any]]) -> List[Dict[str, Any]]:
        out = []
        for r in rows:
            at = period_start_ms(ast_interpret._iso_day(r.get("t")), code)
            out.append({**r, "o": at, "h": at, "l": at, "c": at})
        return out
    if ast_interpret.is_below_a_day(chart_tf):
        if not frame or not frame.get("bars"):
            return [None] * len(chart_bars)
        return weeks_on_days(code, "close", back, dated(frame["bars"]), chart_bars, chart_tf, frame.get("newestFinal") is True)
    own = own_timeframe_read(code, chart_tf)
    col = ast_interpret.interpret(read_tree("", "" if own else code, "close", back), dated(chart_bars), opts={"tf": chart_tf})
    return [v if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None for v in col]


def periods_on_rows(code: str, field: str, rows: List[Mapping[str, Any]]) -> List[Any]:
    """⭐⭐⭐ (2026-12-21, MEASURED on Deepvue's real chart: community 284 on AMD daily read the week holding the bar) a
    Deepvue weekly or monthly read of the chart's symbol, one value per DAILY row: the rows grouped into weeks or months as
    the resamplers bucket them (``ast_interpret._tf_bucket``), the read computed on those periods (a past one complete, the
    forming one so far), each day its own period's value (``scriptColumns.js::periodsInside``, the twin)."""
    from api.services import ast_interpret
    periods: List[Dict[str, Any]] = []
    period_of: List[Optional[int]] = []
    last_key: Any = object()
    for row in rows:
        iso = ast_interpret._iso_day(row.get("t"))
        if iso is None:
            # (2026-12-21) a row whose day cannot be read is in no period: no value (``periodsInside``, the twin, skips it)
            period_of.append(None)
            continue
        key = ast_interpret._tf_bucket(iso, code)
        if not periods or key != last_key:
            periods.append({"t": row.get("t"), "o": row.get("o"), "h": row.get("h"), "l": row.get("l"), "c": row.get("c"), "v": 0})
            last_key = key
        p = periods[-1]
        h, lo, c, v = row.get("h"), row.get("l"), row.get("c"), row.get("v")
        if isinstance(h, (int, float)) and math.isfinite(h):
            p["h"] = h if not (isinstance(p["h"], (int, float)) and math.isfinite(p["h"])) else max(p["h"], h)
        if isinstance(lo, (int, float)) and math.isfinite(lo):
            p["l"] = lo if not (isinstance(p["l"], (int, float)) and math.isfinite(p["l"])) else min(p["l"], lo)
        if isinstance(c, (int, float)) and math.isfinite(c):
            p["c"] = c
        if isinstance(v, (int, float)) and math.isfinite(v):
            p["v"] += v
        period_of.append(len(periods) - 1)
    if not periods:
        return []
    col = ast_interpret.interpret(read_tree("", "", field, 0), periods, opts={"tf": code})
    out: List[Any] = []
    for k in period_of:
        v = col[k] if k is not None and k < len(col) else None
        out.append(v if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None)
    return out


def periods_inside(code: str, field: str, frame_bars: List[Mapping[str, Any]], chart_bars: List[Mapping[str, Any]],
                   chart_tf: Any, newest_final: bool, today: Optional[Sequence[Optional[Mapping[str, Any]]]] = None
                   ) -> List[Any]:
    """The same read below a day: each chart bar the value of the day it is inside (``periods_on_rows``). ``today``: one
    day-so-far row per chart bar (``alert_daily_supply.running_rows``), so each of today's bars reads its period through
    ITSELF and never a later bar (``ast_interpret.today_values``)."""
    from api.services import ast_interpret
    rows = [dict(b) for b in frame_bars]
    per_day = periods_on_rows(code, field, rows)
    at, _stale = ast_interpret.daily_read_placement(rows, list(chart_bars), chart_tf, newest_final, inside=True)
    out = [per_day[j] if isinstance(j, int) and 0 <= j < len(per_day) else None for j in at]
    if today is not None and len(today) == len(out):
        vals = ast_interpret.today_values(("periods", code, field), rows, today,
                                          lambda rs: (periods_on_rows(code, field, rs) or [None])[-1])
        out = list(vals)                                   # every bar its own day so far, or no value
    return out


_SOURCE_PARTS = {"hl2": ["high", "low"], "hlc3": ["high", "low", "close"], "ohlc4": ["open", "high", "low", "close"]}


def _source_tree(name: str) -> Dict[str, Any]:
    """A source as the formula lane's tree (``scriptReads.js::sourceTree``): a derived one is its own sum."""
    parts = _SOURCE_PARTS.get(name)
    if not parts:
        return {"type": "series", "name": name}
    node: Dict[str, Any] = {"type": "series", "name": parts[0]}
    for p in parts[1:]:
        node = {"type": "op", "name": "+", "args": [node, {"type": "series", "name": p}]}
    return {"type": "op", "name": "/", "args": [node, {"type": "num", "value": len(parts)}]}


_HELPER_FIELD = re.compile(r"([a-z]+)\((?:([a-z0-9]+),)?([1-9][0-9]{0,3})\)")


def read_helper(field: str) -> Optional[Dict[str, Any]]:
    """⭐⭐ (2026-12-13) ``{name, src, len}`` of a read that computes a helper ON a higher timeframe (``bar.tfTa``,
    ``scriptReads.js::readHelperOf``, ``crossContext.json::scriptReadHelpers``), or None."""
    m = _HELPER_FIELD.fullmatch(str(field))
    cc = _cross_context()
    helpers = cc.get("scriptReadHelpers") or {}
    if not m or m.group(1) not in helpers:
        return None
    n = int(m.group(3))
    if n > int(cc["scriptReadHelperLenMax"]):
        return None
    spec = helpers[m.group(1)]
    if (spec["series"] == "src") != (m.group(2) is not None):
        return None
    if m.group(2) is not None and m.group(2) not in cc["scriptReadHelperSources"]:
        return None
    series = [m.group(2)] if spec["series"] == "src" else list(spec["series"])
    return {"name": m.group(1), "fn": spec["fn"], "series": series, "src": m.group(2), "len": n}


def read_plan(symbols: List[str], timeframes: List[str]) -> List[tuple]:
    """Every ``(key, sym, tf, field)`` a declaration supplies (``scriptReads.js::scriptReadPlan``, the same order)."""
    fields = list(_cross_context()["scriptReadFields"])
    out: List[tuple] = []

    def add(sym: str, tf: str) -> None:
        for field in fields:
            out.append((read_key(sym, tf, field), sym, tf, field))
    for sym in symbols:
        add(sym, "")
        for tf in timeframes:
            add(sym, tf)
    for tf in timeframes:
        add("", tf)
    return out


def read_tree(sym: str, tf: str, field: str, back: int = 0, inside: bool = False) -> Dict[str, Any]:
    """One read as the formula lane's tree (``scriptReads.js::readTree``): ``sym`` outside ``tf``, except a daily read
    (``D``), which holds the other symbol (``tf(sym('SPY', close), 'D')``, the formula lane's own placement). ``back``
    (2026-12-13): ``tf(field[back], code)``, the offset on the period's own bars."""
    helper = read_helper(field)
    node: Dict[str, Any] = {"type": "series", "name": field}
    if helper:
        node = {"type": "call", "name": helper["fn"],
                "args": [_source_tree(s) for s in helper["series"]] + [{"type": "num", "value": helper["len"]}]}
    if back > 0:
        node = {"type": "offset", "value": back, "args": [node]}
    if tf == "D":
        if sym:
            node = {"type": "sym", "value": sym, "args": [node]}
        # (2026-12-20) ``inside``: the day the bar is inside (``ast_interpret.daily_read_placement``'s ``inside``)
        return {"type": "tf", "value": tf, "inside": True, "args": [node]} if inside else {"type": "tf", "value": tf, "args": [node]}
    if tf:
        node = {"type": "tf", "value": tf, "args": [node]}
    if sym:
        node = {"type": "sym", "value": sym, "args": [node]}
    return node


def own_timeframe_read(code: Any, chart_tf: Any) -> bool:
    """⭐⭐ (2026-12-19) Is a declared timeframe read the chart's own timeframe? Then it is computed on the chart's own bars
    (``read_tree(sym, "", field, back)``), as Pine's request.security at the chart's timeframe is. The browser's twin is
    ``scriptColumns.js::ownTimeframeRead``."""
    if not code or chart_tf in (None, ""):
        return False
    return str(code).strip().upper() == str(chart_tf).strip().upper()


def read_refusal(definition: Mapping[str, Any]) -> Optional[ScriptRefused]:
    """Why the declared reads cannot be supplied at all, by the shared guard's name, or None.
    ⭐⭐ D1 (2026-12-12) every declared read is asked of THE DATA REGISTRY (``data_registry.check_declaration``), the
    same answer the chart gives (``engine/dataRegistry.js``): an index's letters name the UCT data read and the ETF that
    stands in, a ``bar.data`` id no registry source owns is refused by name (``script:data-unknown``)."""
    from api.services import data_registry
    symbols, timeframes = script_reads(definition)
    data = _names((definition.get("compute") or {}).get("data"))
    why = data_registry.refusal(data_registry.check_declaration(symbols, timeframes, data))
    if why is None:
        return None
    if why.code == data_registry.FAN_OUT:
        from api.services import alert_user_series as aus
        return ScriptRefused(why.code, "it reads %d other symbols (%s); one indicator may read at most %d"
                             % (len({aus.store_ticker(t) for t in symbols}), ", ".join(sorted(symbols)),
                                int(_cross_context()["maxOtherSymbols"])))
    return ScriptRefused(why.code, why.sentence)


def refusal_of(definition: Mapping[str, Any]) -> Optional[ScriptRefused]:
    """Why a server lane cannot run this script document, or None."""
    if not available():
        return ScriptRefused(GUARD_UNAVAILABLE, "this server cannot run a JavaScript indicator")
    why = read_refusal(definition)
    if why is not None:
        return why
    from api.services import member_own_data
    own = [str(d) for d in (definition.get("compute") or {}).get("data") or [] if member_own_data.is_door_ticker(d)]
    if own:
        return ScriptRefused(GUARD_OWN_DATA, f"it {member_own_data.REFUSALS[GUARD_OWN_DATA]} (" + ", ".join(own[:3])
                             + "), which is private: never read by alerts, scans or backtests; it still draws on your "
                             "own chart")
    return None


#: ⭐⭐ (gap #1) how many runs a script may take to name the reads it asks for (``run``): each round supplies what the
#: previous one asked; past it every declared read is supplied at once for the last run
MAX_READ_ROUNDS = 12        # (2026-12-14, set d multi_timeframe-D004: a pivot loop that stops at its first missing read names one read a round; 3 ran out on a build the chart draws)
#: the reader a round installs in the sandbox, over the reads already computed (no call into Python: the binding refuses
#: a host call while a time limit is set). A key it does not hold is recorded in ``__uctNeed`` and answered with an empty
#: column marked pending (2026-12-13): the run stops at the end of that bar (``prelude.js``), so ONE round gathers every
#: read a bar needs, never one read a round, and a round still costs one bar.
_ROUND_READER = ("var __uctNeed = []; var __uctData = %s; "
                 "function __uctHostRead(k) { k = String(k); "
                 "if (Object.prototype.hasOwnProperty.call(__uctData, k)) return JSON.stringify(__uctData[k]); "
                 "if (__uctNeed.indexOf(k) < 0) __uctNeed.push(k); return '{\"v\":[],\"pending\":1}'; }")


#: the chart's own default body of a label or box a script gave none (``objectDefaults.js``: Pine's blue)
_DEFAULT_LABEL_BODY, _DEFAULT_BOX_BODY = "#2962FF", "#2962FF33"


def table_reads(drawings: Any, tables: int = 2, rows: int = 12) -> List[List[List[str]]]:
    """⭐ (2026-12-16, capability set: 12 backtest and study replies never gave the numbers the member asked for) what each
    two-column table says at the end of the run: ``[[label, value], ...]`` per table, in row order, a row kept when both
    cells hold text. A table of any other shape is left out (its reading needs its own header). Never raises."""
    out: List[List[List[str]]] = []
    try:
        for d in drawings if isinstance(drawings, list) else []:
            if not isinstance(d, Mapping) or d.get("kind") != "table" or len(out) >= tables:
                continue
            grid: Dict[int, Dict[int, str]] = {}
            for c in d.get("cells") or []:
                q = c.get("props") if isinstance(c, Mapping) and isinstance(c.get("props"), Mapping) else {}
                if isinstance(c.get("row"), int) and isinstance(c.get("col"), int) and isinstance(q.get("text"), str):
                    grid.setdefault(c["row"], {})[c["col"]] = q["text"].strip()
            if not grid or any(col > 1 for cells in grid.values() for col in cells):
                continue
            pairs = [[cells[0][:60], cells[1][:40]] for _, cells in sorted(grid.items()) if cells.get(0) and cells.get(1)]
            if pairs:
                out.append(pairs[:rows])
    except Exception:                                  # noqa: BLE001 -- nothing is read
        return []
    return out


def _table_blanks(drawings: Any, bars: Any = None) -> Any:
    """(2026-12-21) how much of the run's table reads n/a (`door_table_blanks.blanks`); None when it cannot be read.
    ``bars`` (2026-12-22): the bars run, so a row dated before the first of them is told apart."""
    try:
        from api.services import door_table_blanks
        return door_table_blanks.blanks(drawings, bars)
    except Exception:                                  # noqa: BLE001 -- nothing is read
        return None


def _placed(drawings: Any, bars: int, dropped: Any) -> Dict[str, Any]:
    """(2026-12-22) ``{"placed": where the run's boxes and lines start}`` for a picture build's compare
    (`door_picture_facts.placed`); {} when there is nothing to keep, or the switch is off."""
    try:
        from api.services import door_picture_facts
        spots = door_picture_facts.placed(drawings, bars, dropped)
        return {"placed": spots} if spots else {}
    except Exception:                                  # noqa: BLE001 -- nothing is kept
        return {}


def drawn_texts(drawings: Any, limit: int = 40) -> List[Dict[str, Any]]:
    """⭐ (2026-12-12, lane V) every text a JavaScript run leaves on the chart whose colour the SCRIPT named:
    ``{kind, text, color, under}``, ``under`` the colours behind it, bottom first (the chart itself below them). A text
    with no colour is left out: the chart picks one that reads (``objectTextContrast.js``). One row per distinct
    (kind, colour, under)."""
    out: Dict[Any, Dict[str, Any]] = {}

    def add(kind: str, text: Any, color: Any, under: List[Any]) -> None:
        if not isinstance(text, str) or not text.strip() or not isinstance(color, str) or len(out) >= limit:
            return
        layers = [c for c in under if isinstance(c, str) and c]
        out.setdefault((kind, color, *layers), {"kind": kind, "text": text[:40], "color": color, "under": layers})

    for d in drawings if isinstance(drawings, list) else []:
        if not isinstance(d, Mapping):
            continue
        p = d.get("props") if isinstance(d.get("props"), Mapping) else {}
        if d.get("kind") == "table":
            for c in d.get("cells") or []:
                q = c.get("props") if isinstance(c, Mapping) and isinstance(c.get("props"), Mapping) else {}
                add("cell", q.get("text"), q.get("text_color"), [p.get("bgcolor"), q.get("bgcolor")])
        elif d.get("kind") == "label":
            add("label", p.get("text"), p.get("textcolor"),
                [] if p.get("style") == "none" else [p.get("color") or _DEFAULT_LABEL_BODY])
        elif d.get("kind") == "box":
            add("box", p.get("text"), p.get("text_color"), [p.get("bgcolor") or _DEFAULT_BOX_BODY])
    return list(out.values())


#: the colour props of a label, a box and a line, as the prelude hands them over (``#RRGGBB`` or ``#RRGGBBAA``)
_DRAWN_COLOUR_PROPS = {"label": ("color", "textcolor"), "box": ("border_color", "bgcolor", "text_color"),
                       "line": ("color",)}


def drawn_colors(drawings: Any) -> List[str]:
    """⭐ (2026-12-25, rig set n N496) every colour a label, box or line the run left on the chart wears, upper-cased and
    sorted. A label drawn with no body (``style: "none"``) wears no body colour. A table is not a mark on a bar: its
    colours are not counted. Never raises."""
    out = set()
    try:
        for d in drawings if isinstance(drawings, list) else []:
            p = d.get("props") if isinstance(d, Mapping) and isinstance(d.get("props"), Mapping) else {}
            for key in _DRAWN_COLOUR_PROPS.get(str(d.get("kind")) if isinstance(d, Mapping) else "", ()):
                if key == "color" and d.get("kind") == "label" and p.get("style") == "none":
                    continue
                if isinstance(p.get(key), str) and p[key].strip():
                    out.add(p[key].strip().upper())
    except Exception:                                  # noqa: BLE001 -- no colours known
        return []
    return sorted(out)


def newest_placed(drawings: Any) -> Optional[Dict[str, Any]]:
    """⭐ (2026-12-16) Where the run's drawings reach furthest right: ``{"kind", "x"}``, the label, box or line whose own
    right-most point is the newest (a table has no bar). ``x`` None when one of them is carried on to the right
    (``extend``), which is then on screen whatever its bar. None when nothing is placed on a bar. Never raises."""
    try:
        best: Optional[Dict[str, Any]] = None
        for d in drawings or []:
            props = d.get("props") if isinstance(d, dict) else None
            if not isinstance(props, dict) or d.get("kind") not in ("label", "box", "line"):
                continue
            if props.get("extend") in ("right", "both"):
                return {"kind": str(d.get("kind")), "x": None}
            xs = [props.get(k) for k in ("x", "left", "right", "x1", "x2")]
            xs = [x for x in xs if isinstance(x, (int, float)) and not isinstance(x, bool)]
            if xs and (best is None or max(xs) > best["x"]):
                best = {"kind": str(d.get("kind")), "x": int(max(xs))}
        return best
    except Exception:                                  # noqa: BLE001
        return None


#: ⭐⭐⭐ (2026-12-19, plan T1/T2) a Deepvue program's container: ``globalThis.indicator = {...}``
_DV_CONTAINER_RX = re.compile(r"\bglobalThis\s*\.\s*indicator\s*=(?!=)")
#: what the member reads first in a program the Deepvue layer runs as written
DV_PORT_BANNER = ("// Deepvue indicator, run as written by UCT's Deepvue layer (jsLane/prelude.js `deepvue`). Its declarations are\n"
                  "// read off the program, which follows unchanged but for the name of its container (globalThis.__dvDef).\n")


def is_deepvue_program(source: Any) -> bool:
    """Is ``source`` a Deepvue program (one ``globalThis.indicator = {...}``) and not already a UCT one?"""
    if not isinstance(source, str):
        return False
    # comments aside: a note such as "the indicator (no table)" is not a call
    code = re.sub(r"/\*[\s\S]*?\*/|(?<![:\\])//[^\n]*", "", source)
    return len(_DV_CONTAINER_RX.findall(code)) == 1 and not re.search(r"(^|[^.\w$])indicator\s*\(", code)


_DV_HEADER_LINE_RX = re.compile(r"^var __dvH = (.*);$", re.M)
#: every other place the program names its own container (``globalThis.indicator.compute(...)``)
_DV_SELF_RX = re.compile(r"\bglobalThis\s*\.\s*indicator\b")
_DV_UNREAD_RX = re.compile(r"\bunread:\s*\[([^\]]*)\]")
_DV_ALIAS_RX = re.compile(r"([A-Za-z_$][\w$]*|\"[^\"]+\")\s*:\s*\{\s*tf:\s*\"")


def dv_aliases(source: Any) -> List[str]:
    """The names a ported Deepvue program reads its resolve() requirements by (``bar.tf('daily')``), upper-cased, read off
    the port's own header line: each is declared there with its timeframe, so a static reader takes it as declared."""
    if not isinstance(source, str) or not source.startswith(DV_PORT_BANNER):
        return []
    m = _DV_HEADER_LINE_RX.search(source)
    if not m:
        return []
    names = [a.strip('"').upper() for a in _DV_ALIAS_RX.findall(m.group(1))]
    # (2026-12-20) a requirement at a timeframe this chart does not read is still the program's name (`unread: [...]`):
    # its read is refused at run time by name, not counted as an undeclared timeframe
    u = _DV_UNREAD_RX.search(m.group(1))
    if u:
        names += [a.upper() for a in re.findall(r'"([^"]+)"', u.group(1))]
    return names


#: ⭐⭐ (2026-12-22) the table a port was made with, in its own header line (``deepvueReads.js::portReadsOf``, the twin)
_DV_READS_RX = re.compile(r"^var __dvH = \{[^\n]*? reads: (\{[^{}\n]*\}) \};$", re.M)


def port_reads(definition: Mapping[str, Any]) -> Dict[str, str]:
    """``{Deepvue spelling: UCT data read}`` of a ported Deepvue program (``ADV-NYSE`` -> ``NYSE:ADV``); ``{}`` for any
    other document."""
    source = (definition.get("compute") or {}).get("source")
    m = _DV_READS_RX.search(source) if isinstance(source, str) and "indicator(deepvue(" in source else None
    try:
        return dict(json.loads(m.group(1))) if m else {}
    except ValueError:
        return {}


def uct_read_of(table: Mapping[str, str], value: Any) -> Optional[str]:
    """The UCT read ``value`` names in ``table`` (a Deepvue spelling, or a read's own id), or None."""
    t = value.strip().upper() if isinstance(value, str) else ""
    return table.get(t) or (t if t in table.values() else None)


#: ⭐⭐ (2026-12-30) what ``bar.options()`` reads (``jsLane/optionsNow.js``, the same two names)
OPTIONS_READ = "EV-FOS-D0"
OPTIONS_NOW_KEY = OPTIONS_READ + "|now"


def now_key(read_id: str) -> str:
    """The key a run is handed a list as it stands now under (``jsLane/pictures.js``): an object, or None where UCT has none."""
    return read_id + "|now"


def options_now_column(now: Optional[Mapping[str, Any]], n: int) -> List[Optional[float]]:
    """The options picture as it stands now, at the end of a column of ``n`` values, newest bar first
    (``optionsNow.js::optionsNowColumn``): asOf in ms, spot, the two walls, zero gamma, how many strikes, then five numbers a
    strike. A run too short for every strike keeps those with the most open interest."""
    def num(v: Any) -> Optional[float]:
        return v if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None
    out: List[Optional[float]] = [None] * n
    if not isinstance(now, Mapping) or not isinstance(now.get("strikes"), list):
        return out
    rows = [r for r in now["strikes"] if isinstance(r, (list, tuple)) and len(r) == 5 and all(num(v) is not None for v in r)]
    kept = sorted(sorted(rows, key=lambda r: -(r[1] + r[2]))[:max(0, (n - 6) // 5)], key=lambda r: r[0])
    as_of = num(now.get("asOf"))
    flat = [None if as_of is None else as_of * 1000, num(now.get("spot")), num(now.get("callWall")), num(now.get("putWall")),
            num(now.get("zeroGamma")), len(kept), *(v for r in kept for v in r)]
    for k, v in enumerate(flat[:n]):
        out[n - 1 - k] = v
    return out


def data_field_key(read_id: str, field: str) -> str:
    """The key a run is handed one field of a data read under (``deepvueReads.js::dataFieldKey``)."""
    return read_id if field == "close" else f"{read_id}|{field}"


def breadth_note(ids: Sequence[str]) -> Optional[str]:
    """What the member reads of a port's breadth reads (``deepvueReads.js::breadthNote``, the twin), or None for none."""
    from api.services import data_registry
    table = data_registry.deepvue_reads()
    read = [i for i in dict.fromkeys(ids or []) if i in table["reads"].values()]
    if not read:
        return None
    listed = list(dict.fromkeys(table["listed"][i.split(":")[0]] for i in read))
    return table["note"].replace("{reads}", ", ".join(read)).replace("{listed}", " and ".join(listed))


def _named_defaults(body: str, table: Mapping[str, str]) -> str:
    """The program with each symbol setting's breadth default (``default: 'ADV-NYSE'``) written as the read it is,
    ``default: ("NYSE:ADV")``. In brackets because it is no ticker: the lane's readers of a program's text take a quoted
    default of a symbol setting for another symbol's bars (``script_js_conversation.symbol_setting_defaults``)."""
    from api.services import script_js_conversation as sjs

    def setting(m: "re.Match[str]") -> str:
        def default(d: "re.Match[str]") -> str:
            read = uct_read_of(table, d.group(1))
            return f"default: ({json.dumps(read)})" if read else d.group(0)
        return sjs._DEFAULT_RX.sub(default, m.group(0), count=1)
    return sjs._SYMBOL_SETTING_RX.sub(setting, body)


def port_deepvue(source: str) -> Dict[str, Any]:
    """⭐⭐⭐ (2026-12-19) A Deepvue program as a UCT program that runs IT, with no model: ``{"source", "notes"}``. The
    program is kept verbatim (its container becomes ``globalThis.__dvDef``, a global, so a container set inside a
    wrapping function, or named again by the program, is the same one) behind one ``indicator(deepvue(...))`` call
    whose header (``__dvHeaderText``, computed in the sandbox from the program's own definition) declares its name, pane,
    timeframes, symbols, settings and outputs. ``notes`` name what has no counterpart yet. Raises ``ScriptRefused``.
    ⭐⭐ (2026-12-22) Market breadth it names as a symbol (``ADV-NYSE``) is the UCT data read that serves it
    (``deepvueReads.json``): declared in ``data``, its setting's default spelled as that read, and said in ``notes`` first."""
    import quickjs
    if not is_deepvue_program(source):
        raise ScriptRefused(GUARD_RUN, "this is not one Deepvue program (one globalThis.indicator = {...})")
    m = _DV_CONTAINER_RX.search(source)
    body = _DV_SELF_RX.sub("globalThis.__dvDef", source[:m.start()] + "globalThis.__dvDef =" + source[m.end():])
    from api.services import data_registry
    table = data_registry.deepvue_reads()
    body = _named_defaults(body, table["reads"])
    ctx = quickjs.Context()
    ctx.set_memory_limit(MEMORY_BYTES)
    ctx.set_time_limit(TIME_LIMIT_S)
    try:
        ctx.eval(prelude())
        ctx.eval(f"__dvReads = {json.dumps(table['reads'])};")
        ctx.eval(body)
        got = json.loads(ctx.eval("__dvHeaderText(globalThis.__dvDef)"))
    except quickjs.JSException as exc:
        raise ScriptRefused(GUARD_RUN, f"the Deepvue program could not be read: {str(exc)[:240]}") from exc
    ported = (DV_PORT_BANNER + "var __dvH = " + got["text"] + ";\n\n" + body.rstrip() + "\n\n"
              + "indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));\n")
    said = breadth_note(got.get("data") or [])
    return {"source": ported, "notes": ([said, table["intraday"]] if said else []) + [str(n) for n in got.get("notes") or []]}


def chart_ticker(sym: Any) -> str:
    """⭐⭐ (2026-12-21) The symbol a run is for, as the script reads it (``bar.ticker``): the text, trimmed, upper case; ''
    for anything that is not text. The twin of the chart's ``packBars.js::scriptTicker``."""
    return sym.strip().upper() if isinstance(sym, str) else ""


def run(source: str, bars: List[Mapping[str, Any]], inputs: Optional[Mapping[str, Any]] = None,
        reads: Optional[Mapping[str, Any]] = None, data_columns: Optional[Mapping[str, Any]] = None,
        raw_drawings: bool = False, ticker: Optional[str] = None, max_bars: Optional[int] = None,
        time_limit_s: Optional[float] = None, settled: bool = False) -> Dict[str, Any]:
    """Run a script over ``bars`` (``{o, h, l, c, v, t}``, oldest first). ``{"meta": ..., "columns": {key: [float|None]},
    "drawings": {"count", "kinds", "note"}}`` (gap #2: the drawings are counted and noted, never a column).
    ``"dropped"`` (2026-12-22): ``{kind: how many}``, the drawings missing because newer ones of their kind took their place.
    ``reads`` (gap #1): ``{"symbols", "timeframes", "read": key -> {"v": [...]} | {"guard", "message"}}``, the declared
    reads this run supplies and the reader of one (``read_key``). The ``quickjs`` binding cannot call into Python while a
    time limit is set, so the reads are supplied in ROUNDS: a run records each read it asks for and does not hold yet,
    those are computed (only those: never the whole declared set unless the rounds run out) and the script runs again,
    every run under the same limits. A read the reader refuses (or one the script did not declare) stops the run under
    its own guard. ``data_columns`` (2026-12-01): ``{id: [value|None per bar]}``, each declared UCT data read as the formula lane
    computed it on these bars (``bar.data``). ``ticker`` (2026-12-21): the symbol these bars are of, read by the script as
    ``bar.ticker`` (`chart_ticker`, the chart's own spelling); without one ``bar.ticker`` is ''. ``max_bars`` (2026-12-22,
    `door_chart_depth`): a run as deep as a member's chart loads, past ``MAX_BARS``, given the memory the chart's worker
    gives a run that long (`scriptLimits.js::limitsFor`); ``time_limit_s``: a shorter clock for it. Without them nothing
    changes. ``settled`` (2026-12-29): the same run as every bar reads once newer bars have arrived (no bar is the last,
    the count is far ahead); `settles` compares the two. Raises ``ScriptRefused`` by name."""
    import quickjs
    if not isinstance(source, str) or not source.strip():
        raise ScriptRefused(GUARD_RUN, "the indicator has no source")
    rows = list(bars or [])[-max(MAX_BARS, int(max_bars or 0)):]
    memory = MEMORY_BYTES + 8192 * max(0, len(rows) - MAX_BARS)
    clock = time_limit_s if time_limit_s and 0 < time_limit_s <= LONG_TIME_LIMIT_S else TIME_LIMIT_S
    supplied = None
    allowed: List[str] = []
    if reads is not None and callable(reads.get("read")):
        supplied = {"symbols": list(reads.get("symbols") or []), "timeframes": list(reads.get("timeframes") or [])}
        allowed = [k for k, *_ in read_plan(supplied["symbols"], supplied["timeframes"])]
    data: Dict[str, Any] = {}

    def supply(key: str) -> None:
        # (2026-12-13) a read k closed periods back (``|k``) is allowed where its declared read is
        parsed = parse_read_key(key)
        if parsed is None or parsed["base"] not in allowed:
            raise ScriptRefused(GUARD_READS_UNDECLARED, f"the script asked for a read it does not declare ({key})")
        try:
            ans = reads["read"](key)
        except ScriptRefused:
            raise
        except Exception as exc:  # noqa: BLE001 -- a reader's failure is the run's named refusal
            ans = {"guard": getattr(exc, "guard", None) or GUARD_RUN, "message": str(exc)[:300]}
        if not isinstance(ans, Mapping) or not isinstance(ans.get("v"), list):
            raise ScriptRefused(str((ans or {}).get("guard") or GUARD_RUN),
                                str((ans or {}).get("message") or f"the read {key} could not be computed")[:300])
        data[key] = {"v": ans["v"], **({"ends": ans["ends"]} if isinstance(ans.get("ends"), list) else {})}

    payload = {"bars": [[b.get("o"), b.get("h"), b.get("l"), b.get("c"), b.get("v"), _ms(b.get("t"))] for b in rows],
               "inputs": dict(inputs or {}), "caps": drawing_caps(),
               # (2026-12-31) a list as it stands now (`now_key`) is one object, not a value per bar
               "data": {str(k): v if v is None or isinstance(v, Mapping) else list(v)[-len(rows):] if rows else []
                        for k, v in (data_columns or {}).items()},
               **({"reads": supplied} if supplied is not None else {}),
               **({"ticker": chart_ticker(ticker)} if chart_ticker(ticker) else {}),
               **({"settled": True} if settled else {})}
    for rnd in range(MAX_READ_ROUNDS + 1):
        if supplied is not None and rnd == MAX_READ_ROUNDS:
            for key in allowed:                      # the rounds ran out: every declared read, once, for the last run
                if key not in data:
                    supply(key)
        ctx = quickjs.Context()
        ctx.set_memory_limit(memory)
        ctx.set_time_limit(clock)
        failure = None
        out = None
        try:
            if supplied is not None:
                ctx.eval(_ROUND_READER % json.dumps(data))
            ctx.eval(prelude())
            ctx.eval(ctx.eval(f"__sited({json.dumps(source)})"))    # (2026-12-29) as the page does (`jsRun.js`)
            door_in_view.record_in(ctx)                # (2026-12-22) what it draws along the way, kept by kind
            out = ctx.eval(f"__run({json.dumps(payload)})")
        except quickjs.JSException as exc:
            failure = exc
        need: List[str] = []
        if supplied is not None:
            try:
                need = list(dict.fromkeys(json.loads(ctx.eval("JSON.stringify(__uctNeed)"))))
            except Exception:  # noqa: BLE001 -- a context that cannot answer asked for nothing more
                need = []
        if need:
            for key in need:
                supply(str(key))
            for key in with_reads_ahead([str(k) for k in need]):   # the days after a read k back, in the same round
                if key not in data:
                    try:
                        supply(key)
                    except ScriptRefused:                      # a day ahead the reader refuses is asked for, if ever, by name
                        pass
            continue
        if failure is not None:
            msg = str(failure)
            if "interrupted" in msg.lower():
                raise ScriptRefused(GUARD_DEADLINE, f"the script ran past {clock:g} s and was stopped") from failure
            named = prelude_refusal(msg)
            if named is not None:
                raise ScriptRefused(named[0], named[1][:300]) from failure
            if "UCT-READS-UNDECLARED:" in msg:
                raise ScriptRefused(GUARD_READS_UNDECLARED,
                                    msg.split("UCT-READS-UNDECLARED:", 1)[1].strip()[:300]) from failure
            raise ScriptRefused(GUARD_RUN, msg[:300]) from failure
        break
    else:
        raise ScriptRefused(GUARD_READ_ROUNDS, "the script kept asking for reads it had already been given")
    parsed = json.loads(out)
    # (2026-12-21, capability N535) the run's bar.trade book as the engine kept it: the closed trades (their entry and exit
    # bars, newest 500) and the one still open, so a check can tell the bars a position was held on
    try:
        book = json.loads(ctx.eval("JSON.stringify(typeof __trades === 'object' ? "
                                   "{closed: __trades.api.trades(500), open: __trades.api.open} : null)"))
    except Exception:  # noqa: BLE001 -- a book the context cannot hand over is no book
        book = None
    cols = {}
    for k, col in (parsed.get("columns") or {}).items():
        cols[k] = [v if isinstance(v, (int, float)) and math.isfinite(v) else None for v in col]
    drawings = parsed.get("drawings") if isinstance(parsed.get("drawings"), list) else []
    # (2026-12-16) the part of a line shifted ahead that the sandbox hands the drawing layer (`prelude.js`, ids 'ahead:')
    # is the LINE, not a drawing of the script's: it is not counted, noted or checked as one
    ahead = [d for d in drawings if isinstance(d, dict) and str(d.get("id") or "").startswith(AHEAD_ID)
             and d.get("kind") == "polyline" and d.get("at") == -1]
    drawings = [d for d in drawings if not any(d is x for x in ahead)]
    # (coverage item 2, 2026-12-06) bar.alert(message): {bar index in this run: [message, ...]}
    said_by_bar = parsed.get("alerts") if isinstance(parsed.get("alerts"), dict) else {}
    alerts = {int(k): [str(m) for m in said] for k, said in said_by_bar.items()
              if str(k).isdigit() and isinstance(said, list)}
    return {"meta": parsed.get("meta") or {}, "columns": cols, "alerts": alerts,
            "trades": book if isinstance(book, dict) else None,
            # (2026-12-22) by kind, the drawings missing because the newest `maxDrawings` of that kind took their place
            # (`jsRun.js`'s own field, the same prelude): {} when none
            "dropped": {str(k): int(v) for k, v in (parsed.get("dropped") or {}).items()},
            "drawings": {"count": len(drawings),
                         "kinds": sorted({str(d.get("kind")) for d in drawings if isinstance(d, dict)}),
                         "texts": drawn_texts(drawings),
                         "colors": drawn_colors(drawings),
                         "swings": door_swing_labels.reads(drawings),   # (2027-01-01) the labels that name their swing
                         "tables": table_reads(drawings),
                         "said": door_run_reading.said_of(drawings),   # (2027-01-01) its tables and newest labels, as words
                         "blank": _table_blanks(drawings, rows),
                         "newest": newest_placed(drawings),
                         **_placed(drawings, len(rows), parsed.get("dropped")),
                         # (2026-12-22) where each stands, and what was drawn and taken off before the last bar
                         # (its own key: `placed` is the picture compare's, another shape)
                         "stand": door_in_view.placed(drawings), "drew": door_in_view.recorded(ctx),
                         "ids": door_last_bar_drawing.alive_ids(drawings),   # (2026-12-24) the check's only
                         "note": DRAWINGS_NOTE if drawings else None},
            # ⭐ (2026-12-10, picture round 5) the drawings themselves, for `picture_render` (asked for, never kept)
            **({"drawings_raw": drawings} if raw_drawings else {})}


#: ⛔⛔ (2026-11-30) the bar store keys a DATE bar (D/W/M) by its ``YYYYMMDD`` integer (``bars_sqlite``) and an intraday
#: bar by unix seconds. Read as seconds, 20260226 was 1970-08-23 to every script reading ``bar.time``/``bar.session``.
#: The same range rule ``alert_user_series._wire_time`` uses for the runtime lane's date bars.
_YMD_MIN, _YMD_MAX = 19000101, 99991231


def _ms(t: Any) -> Optional[float]:
    """A bar's time as the prelude reads it (``bar.time``: ms since 1970, UTC), exactly the chart's
    (``jsSandbox.js::barTimeMs``): a date bar at UTC midnight of its trading date (the chart's ``Date.parse('YYYY-MM-DD')``),
    an intraday bar at its own instant."""
    if isinstance(t, bool):
        return None
    if isinstance(t, int) and _YMD_MIN <= t <= _YMD_MAX:
        from datetime import datetime, timezone
        try:
            return datetime(t // 10000, (t // 100) % 100, t % 100, tzinfo=timezone.utc).timestamp() * 1000.0
        except ValueError:
            return None
    if isinstance(t, (int, float)):
        return float(t) * (1000.0 if t < 1e11 else 1.0)          # seconds or milliseconds since 1970
    if isinstance(t, str):
        from datetime import datetime, timezone
        try:
            d = datetime.fromisoformat(t[:19] if "T" in t else t[:10])
        except ValueError:
            return None
        if d.tzinfo is None:
            d = d.replace(tzinfo=timezone.utc)
        return d.timestamp() * 1000.0
    return None
