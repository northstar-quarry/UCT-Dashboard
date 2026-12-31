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
  * ``not-computable`` also names, in a table of more than ``DATA_READ_SYMBOLS`` symbols, an output that reads UCT data
                      (see below) or a timeframe it cannot build from the row's own daily bars (2026-12-29: its own
                      weeks and months are built from them, in a table of any size);
  * ``no-bars``       this server holds no closed daily bars for the symbol;
  * ``data-late``     the newest closed bar is LATE by H10's daily rule (``data_freshness.due_of('daily', ...)``):
                      the last closed session is on or past ``lateFrom`` of the newest bar, so the bar the value
                      would sit on is missing and the value it would show is yesterday's carried forward;
  * ``no-value``      the output has no value on the newest closed bar (warm-up, or na there). An older bar's value
                      is NEVER shown in its place.
  * ``too-many``      past the per-request caps (named, never silently truncated).

UCT DATA (2026-12-28). An output that reads UCT data (a script's ``bar.data``, a formula's data read: RS Rating,
statements, short interest, breadth, economic series ...) was refused in every table, by the nightly re-check's own
reason, though the alert lane computes the same output with the same value functions. A table of at most
``DATA_READ_SYMBOLS`` symbols now computes it (the board's My Indicators widget is a table of one). A larger table
still names it: each row costs that symbol's reads, and nothing has measured four hundred of them in one request.

FLAG: ``INDICATOR_COLUMNS_ENABLED``, default ON (owner rule: live when ready). ``0`` refuses every cell by name.
"""
from __future__ import annotations

import math
import os
import re
import time
from datetime import date, datetime, timedelta
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence
from api.services.plot_label_text import shown_indicator_name, shown_plot_label

FLAG = "INDICATOR_COLUMNS_ENABLED"
TF = "D"
#: The most symbols and columns one request computes.
MAX_SYMBOLS = 400
MAX_COLUMNS = 8
#: The largest table whose columns compute UCT data reads (a larger one names them: the module's header says why).
DATA_READ_SYMBOLS = 25

KEY_PREFIX = "ind:"
USER_KEY_RE = re.compile(r"^ind:(u_[0-9a-f]{12})\.([A-Za-z][A-Za-z0-9_]*)$")
HOUSE_KEY_RE = re.compile(r"^ind:h:([a-z_][a-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)?)$")
#: H8's sentence for an output the server lane skipped because it reads another symbol.
_ANOTHER_SYMBOL_RE = re.compile(r"reads another symbol \(([^)]*)\)")
#: the re-check's words for a read it does not compute (``definition_recheck.compute_columns``); a column says its own
_UNPINNED = "cannot pin to last night's window"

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


#: ⭐ (2026-12-30) house outputs that never hold a value on the NEWEST DAILY bar, and why. Not offered as a column; one a
#: member already has says this. `test_indicator_columns_house.py` derives the set by computing every address.
NEVER_ON_THE_NEWEST_DAY = {
    "vwap": "VWAP starts again each session, so a daily bar has none; it is drawn on charts below a day",
    "ichimoku.chikou": "the Chikou Span is the close drawn 26 bars back, so the newest bar never has one; "
                       "add the Price (Close) column for that number",
}


def house_column(address: str, sym: str, *, now: float, reader: BarsReader) -> dict:
    """One house output's cell. ⭐⭐ (2026-12-30) CALLED AS AN ALERT ON IT IS (`alert_user_series.call_series`): an RS
    output is the symbol against its benchmark, so its column is told the symbol and the timeframe. ⚰️ It was called
    with the bars alone, which that lane answers with no value on any bar: the RS line, its average and the rating read
    "No value" for every symbol, and its events (a new high, a cross) read "no" for every symbol, which was not known.
    """
    from api.services import alert_rs_series
    from api.services import alert_series
    from api.services import alert_user_series as aus
    from api.services import indicator_alert_evaluator as ev
    plots = _house_plots()
    plot = plots.get(address)
    fn = alert_series.series_function(ev.resolve_address(address)) if plot is not None else None
    if fn is None:
        return refused(R_NOT_FOUND, f"{address} is not a UCT house indicator")
    if address in NEVER_ON_THE_NEWEST_DAY:
        return refused(R_NO_VALUE, NEVER_ON_THE_NEWEST_DAY[address])
    want = ev.bars_needed_for_alert({"indicator": address, "params_json": None})
    closed = closed_bars(sym, want, now, reader)
    if not closed:
        return refused(R_NO_BARS, f"this server holds no closed daily bars for {sym}")
    late = late_sentence(closed, now)
    if late:
        return refused(R_DATA_LATE, late)
    inputs = dict(plot["inputs"])
    col = list(aus.call_series(fn, closed, inputs, tf=TF, sym=sym) or [])
    if len(col) != len(closed):
        return refused(R_NOT_COMPUTABLE, "the house column answered a column of the wrong length")
    if not any(_finite(v) for v in col):
        # ⛔ a signal with no number on any bar is not known, which is not "no"
        blank = alert_rs_series.blank_benchmark(address, sym, TF, inputs, closed)
        if blank:
            name, itself = blank
            return refused(R_NO_VALUE, f"it is measured against {name}, which is this symbol itself" if itself else
                           f"it is measured against {name}, and this server holds no daily bars for {name}")
        return refused(R_NO_VALUE, f"no value on any of the {len(closed)} closed daily bars held for {sym}")
    return cell_of(col, closed[-1].get("t"), signal=plot["signal"])


def bars_wanted(row: Mapping[str, Any], output: str, sym: str) -> int:
    """How many daily bars one output of a member definition reads (the alert lane's own derivation)."""
    from api.services import indicator_alert_evaluator as ev
    return ev.bars_needed_for_alert({"indicator": f"{row.get('def_id')}.{output}", "user_id": row.get("user_id"),
                                     "def_version": row.get("version"), "sym": sym, "tf": TF})


def user_columns(row: Mapping[str, Any], outputs: Sequence[str], sym: str, *, now: float,
                 reader: BarsReader, want: Optional[int] = None,
                 keep: Optional[dict] = None, params: Optional[Mapping[str, Any]] = None,
                 data_reads: bool = False) -> Dict[str, dict]:
    """Every asked output of one member definition on ``sym``: ONE server-lane computation for all of them.

    ``want`` (G15): the bars to read, when the caller derived it once for a whole universe (``bars_wanted``).
    ``keep`` (G15): handed a dict, it receives the closed bars (``closed``) and the computed columns (``columns``),
    so a caller that needs the whole column (the nightly "find more like this") reads THIS computation, never a
    second one.
    ``params`` (2026-12-12, plan item 4): the member's settings for this indicator, as the chart holds them; the
    columns are computed at THOSE settings (``definition_recheck.compute_columns``), never the author's defaults.
    ``data_reads`` (2026-12-28): compute the outputs that read UCT data (a table of at most ``DATA_READ_SYMBOLS``
    symbols asks for it, ``columns_for``); off, such an output is named."""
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
        # ⭐ (2026-12-12, plan item 4) through the scan lane's per-(version, settings, symbol, bar) cache: a column, a
        # condition column, an on-demand scan and the nightly lists share one computation of the same bars
        from api.services import alert_user_series as aus
        from api.services import indicator_scan
        known = {str(p.get("key")) for p in definition.get("plots") or []
                 if isinstance(p, Mapping) and p.get("key") and p.get("style") != "hlines"}
        if aus.is_runtime_document(definition):
            known |= set(aus.runtime_output_keys(definition))
        ask = [o for o in outputs if o in known]
        more = {"data_reads": True, "now": now} if data_reads else {}
        cols, skipped = (indicator_scan.columns_on(row, ask, sym, closed, params=params or None, **more)
                         if ask else ({}, {}))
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
            out[o] = _skip_cell(skipped[o])
        else:
            out[o] = refused(R_NOT_FOUND, f"this indicator has no output {o!r}")
    return out


def _skip_cell(why: str) -> dict:
    """The server lane's reason for not computing an output, in a COLUMN's words. The lane's own sentence for a read
    is the nightly re-check's ("... this check cannot pin to last night's window"), which says nothing a member
    looking at a table can use. A read outside the row's own bars is named only in a table of more than
    ``DATA_READ_SYMBOLS`` symbols (2026-12-28: a smaller one computes UCT data, another symbol and a higher
    timeframe, so these sentences are not reached there)."""
    from api.services import definition_recheck as dr
    if dr.short_history(why):
        return refused(R_NO_VALUE, why)
    other = _ANOTHER_SYMBOL_RE.search(why)
    if other:
        return refused(R_ANOTHER_SYMBOL, f"it reads another symbol ({other.group(1)}); a table of more than "
                                         f"{DATA_READ_SYMBOLS} symbols computes each row on its own daily bars only")
    if _UNPINNED not in why:
        return refused(R_NOT_COMPUTABLE, why)
    reads = why.split(", whose", 1)[0]                 # "it reads SPY, the W timeframe" / "it reads UCT data (X)"
    return refused(R_NOT_COMPUTABLE, f"{reads}; a table of more than {DATA_READ_SYMBOLS} symbols computes each row "
                                     f"on its own daily bars only")


# ─── a table's request ───────────────────────────────────────────────────────

#: ⭐ 2026-11-30 (live check) -- THE LABELS, DERIVED HERE AND NOWHERE ELSE. Every surface that names a member's
#: indicator column (the Screener's column picker and header, the Morning Wire's "Your indicator on today's picks"
#: picker, the Compass's `definition.valueOn` answer) reads the catalog's or the cells' label, and both come from
#: `labels_for`. Members read "ATR Extensio: ext", "Oops Reversa" twice and "Uncharted: out2" ... "out24" because this
#: read `meta.shortName` first (the legend chip's abbreviation, cut at 12 characters MID-WORD) and a plot's `title` (a
#: key no builder plot carries: a plot names itself in `label`), so it fell back to the raw key. Now:
#:   * the indicator's NAME (`meta.name`; `shortName` only when it has none), whole, or cut at a WORD boundary with an
#:     ellipsis past `NAME_MAX`, never mid-word;
#:   * the plot's own `label` (then `title`); the key only when the definition gives nothing;
#:   * two indicators with one name are told apart by when each was saved (then by their order), from the data.
NAME_MAX = 40
#: A table header's short label (the full label is the header's tooltip).
SHORT_MAX = 18
ELLIPSIS = "…"


def shorten(text: Any, limit: int) -> str:
    """``text`` whole when it fits in ``limit`` characters; else cut at the last WORD boundary that fits, with an
    ellipsis. ⛔ Never mid-word: a first word longer than the limit is kept whole."""
    s = " ".join(str(text or "").split())
    if len(s) <= limit:
        return s
    head = s[:max(1, limit - 1) + 1]               # one past the room, so a word ending exactly there is kept
    cut = head.rfind(" ")
    kept = s[:cut] if cut > 0 else s.split(" ", 1)[0]
    if kept == s:
        return s
    return kept.rstrip(" :,;-·") + ELLIPSIS


def indicator_name(row: Mapping[str, Any]) -> str:
    """What the member called the indicator: ``meta.name``, else ``meta.shortName``, else its id."""
    meta = (row.get("definition") or {}).get("meta") or {}
    for k in ("name", "shortName"):
        v = meta.get(k)
        if isinstance(v, str) and v.strip():
            return shown_indicator_name(row.get("definition"), " ".join(v.split()))
    return str(row.get("def_id") or "")


def column_plots(definition: Mapping[str, Any]) -> List[Mapping[str, Any]]:
    """The plots a table may add as a column: every keyed plot but a level-lines guide."""
    return [p for p in definition.get("plots") or []
            if isinstance(p, Mapping) and p.get("key") and p.get("style") != "hlines"]


def output_labels(definition: Mapping[str, Any]) -> Dict[str, str]:
    """``{output key: its label}``: the plot's own ``label`` (then ``title``), the key only when it has neither. Two
    outputs of one indicator with one label are told apart by their keys."""
    raw: Dict[str, str] = {}
    for p in column_plots(definition):
        said = next((" ".join(str(p.get(k)).split()) for k in ("label", "title")
                     if isinstance(p.get(k), str) and str(p.get(k)).strip()), "")
        said = shown_plot_label(definition, p, said)
        raw[str(p["key"])] = said or str(p["key"])
    count: Dict[str, int] = {}
    for v in raw.values():
        count[v.casefold()] = count.get(v.casefold(), 0) + 1
    return {k: (f"{v} ({k})" if count[v.casefold()] > 1 and v != k else v) for k, v in raw.items()}


def _saved_words(created_at: Any, *, with_time: bool) -> str:
    if isinstance(created_at, bool) or not isinstance(created_at, (int, float)) or created_at <= 0:
        return ""
    t = float(created_at) / (1000.0 if created_at > 1e11 else 1.0)          # seconds (or milliseconds)
    from zoneinfo import ZoneInfo
    d = datetime.fromtimestamp(t, ZoneInfo("America/New_York"))
    day = f"{d.strftime('%b')} {d.day}, {d.year}"
    return f"saved {day} {d.strftime('%H:%M')}" if with_time else f"saved {day}"


def display_names(rows: Sequence[Mapping[str, Any]]) -> Dict[str, str]:
    """``{def_id: the name its columns show}`` over ALL of a member's live indicators (``rows``, the store's order).
    Two or more with one name each say when they were saved (the day, then the minute); when even that is one, their
    order among them."""
    named = [(str(r.get("def_id")), shorten(indicator_name(r), NAME_MAX), r.get("created_at"))
             for r in rows if isinstance(r, Mapping) and r.get("def_id")]
    groups: Dict[str, list] = {}
    for item in named:
        groups.setdefault(item[1].casefold(), []).append(item)
    out: Dict[str, str] = {}
    for same in groups.values():
        if len(same) == 1:
            out[same[0][0]] = same[0][1]
            continue
        for with_time in (False, True):
            words = [_saved_words(c, with_time=with_time) for _d, _n, c in same]
            if all(words) and len(set(words)) == len(words):
                break
        else:
            words = [str(i + 1) for i in range(len(same))]
        for (def_id, name, _c), w in zip(same, words):
            out[def_id] = f"{name} ({w})"
    return out


def labels_for(row: Mapping[str, Any], name: Optional[str] = None) -> Dict[str, dict]:
    """``{output key: {label, short, indicator, output}}`` for one of the member's indicators; ``name`` is its
    display name (`display_names`; the indicator's own name, shortened, when not given). One output: the name alone;
    many: ``<name>: <output label>``, with ``output`` the output's own label."""
    name = name if name is not None else shorten(indicator_name(row), NAME_MAX)
    outs = output_labels(row.get("definition") or {})
    many = len(outs) > 1
    out = {}
    for k, said in outs.items():
        label = f"{name}: {said}" if many else name
        out[k] = {"label": label, "short": shorten(label, SHORT_MAX), "indicator": name,
                  "output": said if many else None}
    return out


def _label_of(row: Mapping[str, Any], output: str, name: Optional[str] = None) -> dict:
    """One output's labels (`labels_for`); an output the definition does not list reads as its key."""
    got = labels_for(row, name).get(output)
    if got:
        return got
    name = name if name is not None else shorten(indicator_name(row), NAME_MAX)
    label = f"{name}: {output}"
    return {"label": label, "short": shorten(label, SHORT_MAX), "indicator": name, "output": output}


def columns_for(user_id: Any, keys: Sequence[str], syms: Sequence[str], *, now: Optional[float] = None,
                reader: Optional[BarsReader] = None,
                load: Optional[Callable[[Any, str], Optional[dict]]] = None,
                settings: Optional[Mapping[str, Any]] = None,
                conditions: Optional[Sequence[Mapping[str, Any]]] = None) -> dict:
    """``{key: {label, short, cells: {SYM: cell}}}`` for a table's indicator columns.

    ``load`` (tests): one definition by id. By default the member's live indicators are read ONCE
    (``user_definitions.list_for_user``), so a column's label is told apart from another indicator of the same name
    exactly as the catalog tells it (`display_names`).

    ``settings`` (2026-12-12, plan item 4): ``{column key: the member's settings}``; a member's column is computed at
    them (two columns of one indicator at two settings are two computations). ``conditions``: condition columns,
    ``[{key, def_id, output, test, params}]`` (``indicator_scan``'s rule), each cell yes/no on the newest closed bar
    (``indicator_scan.judge_symbol``: the scan's own answer, so a column and a scan never disagree), or refused by
    name."""
    now = time.time() if now is None else now
    reader = reader or _read_bars
    want_syms = [str(s).upper() for s in syms if str(s).strip()]
    want_syms = list(dict.fromkeys(want_syms))
    out: dict = {}
    parsed = []
    for key in keys:
        spec = parse_key(key)
        if spec is None:
            # ⛔ refused BY NAME, never dropped: a key that is not a column key would otherwise answer nothing at all
            shown = str(key)[:80]
            out[str(key)] = {"label": shown, "short": shorten(shown, SHORT_MAX), "cells": {},
                             "refused": refused(R_NOT_FOUND, f"{shown!r} is not an indicator column key "
                                                             "(ind:u_<id>.<output> or ind:h:<address>)")}
            continue
        parsed.append((str(key), spec))
    names: Dict[str, str] = {}
    if load is None and any(spec["kind"] == "user" for _k, spec in parsed):
        from api.services import user_definitions
        live = list(user_definitions.list_for_user(user_id))
        by_id = {str(r.get("def_id")): r for r in live}
        names = display_names(live)
        load = lambda _uid, def_id: by_id.get(def_id)              # noqa: E731
    elif load is None:
        from api.services import user_definitions
        load = user_definitions.get
    settings = dict(settings or {})
    by_def: Dict[tuple, List[str]] = {}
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
            from api.services import indicator_scan as _isc
            sig = _isc.settings_signature(settings.get(key)) if settings.get(key) else ""
            by_def.setdefault((spec["def_id"], sig), []).append(key)
        else:
            plot = _house_plots().get(spec["address"])
            out[key] = {"label": (plot or {}).get("label") or spec["address"], "cells": {}}
    syms_now, syms_over = want_syms[:MAX_SYMBOLS], want_syms[MAX_SYMBOLS:]
    # (2026-12-28) a small table computes UCT data reads; the count is the table's, not the cap's
    data_reads = len(want_syms) <= DATA_READ_SYMBOLS
    rows: Dict[str, Optional[dict]] = {}
    cond_defs = [str(c.get("def_id")) for c in (conditions or []) if isinstance(c, Mapping)]
    for def_id in [d for d, _s in by_def] + cond_defs:
        if def_id in rows:
            continue
        try:
            rows[def_id] = load(user_id, def_id)
        except ValueError:
            rows[def_id] = None
    if not names:
        names = display_names([r for r in rows.values() if r is not None])
    for (def_id, _sig), ks in by_def.items():
        row = rows[def_id]
        for k in ks:
            if row:
                lab = _label_of(row, parse_key(k)["output"], names.get(def_id))
                out[k] = {"label": lab["label"], "short": lab["short"], "cells": {}}
            else:
                out[k] = {"label": k, "short": shorten(k, SHORT_MAX), "cells": {}}
            if row is None:
                out[k]["refused"] = refused(R_NOT_FOUND, "this indicator is not one of your saved indicators "
                                                         "(it may have been deleted)")
    conds = _condition_columns(conditions, rows, names, out, len(parsed))
    from api.services import alert_rs_series
    # one benchmark read for the whole table; the server's own reader is the pass's default one
    with alert_rs_series.rs_pass(None if reader is _read_bars else reader):
        _fill_cells(out, syms_now, by_def, rows, parsed, conds, settings, now=now, reader=reader, data_reads=data_reads)
    for sym in syms_over:
        for key in out:
            if "refused" not in out[key]:
                out[key]["cells"][sym] = refused(R_TOO_MANY, f"only the first {MAX_SYMBOLS} symbols of a table are "
                                                             "computed")
    return out


def _fill_cells(out: dict, syms: Sequence[str], by_def: Mapping[tuple, List[str]], rows: Mapping[str, Optional[dict]],
                parsed: Sequence[tuple], conds: Mapping[str, tuple], settings: Mapping[str, Any], *, now: float,
                reader: BarsReader, data_reads: bool) -> None:
    """Every column's cell for each of ``syms``, written into ``out``."""
    for sym in syms:
        for (def_id, _sig), ks in by_def.items():
            row = rows.get(def_id)
            if row is None:
                continue
            outputs = [parse_key(k)["output"] for k in ks]
            cells = user_columns(row, outputs, sym, now=now, reader=reader, params=settings.get(ks[0]) or None,
                                 data_reads=data_reads)
            for k, o in zip(ks, outputs):
                out[k]["cells"][sym] = cells[o]
        for key, spec in parsed[:MAX_COLUMNS]:
            if spec["kind"] == "house" and "refused" not in out.get(key, {}):
                out[key]["cells"][sym] = house_column(spec["address"], sym, now=now, reader=reader)
        for key, (row, c) in conds.items():
            out[key]["cells"][sym] = condition_cell(row, c, sym, now=now, reader=reader, data_reads=data_reads)


#: a condition column's key: ``cond:`` and the caller's own name for it
COND_PREFIX = "cond:"


def _condition_columns(conditions: Optional[Sequence[Mapping[str, Any]]], rows: Mapping[str, Optional[dict]],
                       names: Mapping[str, str], out: dict, used: int) -> Dict[str, tuple]:
    """Each asked condition column: its label and its whole-column refusal by name, or ``(row, rule)`` to compute."""
    from api.services import indicator_scan as isc
    ready: Dict[str, tuple] = {}
    for n, c in enumerate(conditions or []):
        if not isinstance(c, Mapping):
            continue
        key = str(c.get("key") or "")
        if not key.startswith(COND_PREFIX):
            key = f"{COND_PREFIX}{n}"
        row = rows.get(str(c.get("def_id")))
        output = str(c.get("output") or "")
        label = key
        if row is not None:
            lab = _label_of(row, output, names.get(str(c.get("def_id"))))
            try:
                label = isc.describe(lab["indicator"], lab.get("output") or output,
                                     isc.parse_test(row.get("definition") or {}, output, c.get("test")))
            except isc.ScanConditionRefused:
                label = lab["label"]
        out[key] = {"label": label, "short": shorten(label, SHORT_MAX), "cells": {}}
        if used + n >= MAX_COLUMNS:
            out[key]["refused"] = refused(R_TOO_MANY, f"at most {MAX_COLUMNS} indicator columns are computed per table")
            continue
        try:
            rule = isc.admit(row, output, c.get("test"))
        except isc.ScanConditionRefused as exc:
            reason = R_NOT_FOUND if exc.gate == isc.G_NOT_FOUND else (
                R_GATE_OFF if exc.gate == isc.G_OFF else R_NOT_COMPUTABLE)
            out[key]["refused"] = refused(reason, exc.sentence)
            continue
        ready[key] = (row, {"output": output, "test": rule, "params": c.get("params") or None})
    return ready


def condition_cell(row: Mapping[str, Any], c: Mapping[str, Any], sym: str, *, now: float,
                   reader: BarsReader, data_reads: bool = False) -> dict:
    """One condition column's cell: the scan's own answer on ``sym`` (``indicator_scan.judge_symbol``).
    ``data_reads``: as a value column's (``user_columns``): a small table judges an output that reads UCT data."""
    from api.services import indicator_scan as isc
    got = isc.judge_symbol(row, c["output"], c["test"], sym, now=now, reader=reader, params=c.get("params"),
                           data_reads=data_reads)
    if got["state"] in (isc.HIT, isc.MISS):
        return {"state": STATE_SIGNAL, "fired": got["state"] == isc.HIT, "t": got.get("t"),
                **({"value": got["value"]} if _finite(got.get("value")) else {})}
    reason = got["reason"] if got["reason"] in REASONS else R_NOT_COMPUTABLE
    return refused(reason, got.get("why") or got["reason"])


def catalog_for(user_id: Any) -> list:
    """What the column picker offers: the member's live indicators (one entry per output) and the house ones.

    A member's entry also carries ``def_id``, ``indicator`` (the indicator's display name) and ``output`` (the
    output's own label, or None for a one-output indicator), so a picker groups an indicator's outputs under its
    name instead of listing them as unrelated entries."""
    from api.services import user_definitions
    out = []
    live = list(user_definitions.list_for_user(user_id))
    names = display_names(live)
    for row in live:
        for k, lab in labels_for(row, names.get(str(row.get("def_id")))).items():
            out.append({"key": f"{KEY_PREFIX}{row['def_id']}.{k}", "label": lab["label"], "short": lab["short"],
                        "group": "Your indicators", "def_id": row["def_id"], "indicator": lab["indicator"],
                        "output": lab["output"]})
    for address, plot in _house_plots().items():
        if address in NEVER_ON_THE_NEWEST_DAY:
            continue
        out.append({"key": f"{KEY_PREFIX}h:{address}", "label": plot["label"], "group": "UCT indicators"})
    return out
