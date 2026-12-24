"""A BUILD THAT DRAWS ONLY WHAT THE MEMBER TYPES INTO ITS SETTINGS, TOLD APART FROM ONE THAT DRAWS NOTHING.

(2026-12-21, rig set N.) Two builds end a check with the same finding, "its boxes, lines and labels draw nothing on any
of these bars" (`drawings-none`):

* capability-N145 (find bases, draw the shape, mark the pivot): the detector never fires on 1,500 daily bars. That is a
  part of the build the member will not see, and it shipped unrepaired with the finding as the reply's last sentence.
* capability-N044 (a trade planner: "let me type in up to 8 trades"): every slot starts empty (a ticker of '', an entry of
  0), so on its defaults it rightly draws nothing. A repair there spends a model call inventing sample trades.

`door_self_verify.SHOWS_NOTHING_CODES` left `drawings-none` out of the repair that is made whenever a call fits, for the
second build's sake. `member_filled` is the guard that tells them apart, and `draws_nothing` is the first build's finding
only: a `drawings-none` on the whole history read, of a program with no setting that starts empty.

The guard reads the program's text, never a run: a setting is an object literal with a `type` and a `default`, however it
is put into `inputs` (N044 builds its 48 settings in a loop). It errs to "member-filled": a wrong yes leaves the build
with its note, as before; a wrong no costs one repair call.
"""
from __future__ import annotations

import re
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple

DRAWINGS_NONE = "drawings-none"
#: a setting written out: `{ type: 'symbol', default: '', label: 'Trade 1 ticker' }` (no nested braces)
_SETTING_RX = re.compile(r"\{[^{}]*\btype\s*:\s*['\"](\w+)['\"][^{}]*\}")
_DEFAULT_RX = re.compile(r"\bdefault\s*:\s*(''|\"\"|``|null|undefined|-?\d+(?:\.\d+)?|['\"][^'\"]*['\"])")
_LABEL_RX = re.compile(r"\blabel\s*:\s*(['\"`])(.*?)\1")
#: the types whose value is something a member types: empty until they do
_TYPED = ("symbol", "text", "string", "date", "time", "datetime")
_NUMERIC = ("int", "float", "number", "price")
#: a number setting that starts at 0 is a member's own figure only when its label says so (an offset of 0 is a choice)
_OWN_FIGURE_RX = re.compile(r"\b(?:entry|entries|stops?|targets?|price|level|shares|quantity|qty|size|cost|strike|"
                            r"trade|position|fill|basis|bought|sold)\b", re.I)


def _zero(value: str) -> bool:
    try:
        return float(value) == 0
    except ValueError:
        return False


def empty_settings(source: Any) -> List[str]:
    """The labels (or types) of the settings a JavaScript program declares that start empty: a ticker, text or date of
    nothing, or a member's own figure (`_OWN_FIGURE_RX`) of 0. `//` comments are not read. Never raises."""
    if not isinstance(source, str):
        return []
    out: List[str] = []
    try:
        code = "\n".join(line.split("//", 1)[0] for line in source.splitlines())
        for m in _SETTING_RX.finditer(code):
            kind, text = m.group(1).lower(), m.group(0)
            default = _DEFAULT_RX.search(text)
            label = _LABEL_RX.search(text)
            name = label.group(2) if label else kind
            value = default.group(1) if default else None
            blank = value is None or value in ("''", '""', "``", "null", "undefined")
            if kind in _TYPED and blank:
                out.append(name)
            elif kind in _NUMERIC and _OWN_FIGURE_RX.search(name) and (blank or _zero(value)):
                out.append(name)
    except Exception:                                  # noqa: BLE001 -- unreadable: nothing is claimed
        return out
    return out


def member_filled(source: Any) -> bool:
    """Does this program hold a setting that starts empty (`empty_settings`), so that what it draws may wait on the member?"""
    return bool(empty_settings(source))


def draws_nothing(findings: Sequence[Any], source: Any) -> bool:
    """Is one of ``findings`` a `drawings-none` on the whole history read (never one looked for in a few held sessions),
    of a program with no setting that starts empty? Never raises."""
    try:
        return (any(getattr(f, "code", None) == DRAWINGS_NONE and not getattr(f, "sessions", 0) for f in findings or ())
                and isinstance(source, str) and not member_filled(source))
    except Exception:                                  # noqa: BLE001 -- a gate never breaks a turn
        return False


# ------------------------------------------------------------------------------------------- a sample, filled in

#: ⭐⭐ (2026-12-21, rig P5784, ask N044: 3 of 3 builds in both arms) THE CHECK RAN A TRADE PLANNER ON ITS EMPTY SLOTS AND
#: TOLD THE MEMBER IT DRAWS NOTHING. "Enter each trade's ticker, side, entry, stop, date and shares in the settings" was
#: followed by "UCT's check on 1500 AAPL daily bars: its lines, labels, boxes and tables draw nothing on any of these
#: bars, so any such drawing described here is not shown on the chart": true of the empty slots, false of the build, and
#: three graders read it as the reply contradicting itself. One build was sent back for it and returned the same.
#: A build whose silence may wait on the member is run ONCE MORE with a sample typed in (`sample_inputs`: the chart's
#: own ticker, a price near its bars, a stop below it, 100 shares). A silence the sample ends was the empty slots': it is
#: no finding, no repair is made for it, and the member is told what to fill in (`waits_line`). A silence the sample
#: does not end stays a finding, said as before.
#:
#: ⭐⭐ (2026-12-22, the second drive of the same ask: 0 of 3 again) THREE WAYS THE SAMPLE RUN STILL MISSED.
#: 1. A FALSE WARNING. A planner whose first slot starts on the chart's own ticker (the others on SPY) draws on the
#:    member's chart as it stands. The run made with the chart's ticker in hand named that ticker alone as supplied; the
#:    engine refuses a run whose symbol settings name a ticker its host did not declare, the refusal was read as "no
#:    answer", and the first run's "draw nothing" (made with no ticker in hand at all) was said. `with_chart_symbol`
#:    now declares every ticker the settings hold, and a run that cannot be made is NOT TESTED, never "draws nothing".
#: 2. SLOTS ON ANOTHER TICKER. Eight slots that all start on SPY, checked on AAPL: the sample typed entries and stops
#:    and left SPY, so nothing matched the chart. A ticker slot (`slot_tickers`) is typed the chart's own symbol, and a
#:    slot date past the newest bar is typed a day the bars hold.
#: 3. NEVER SEEN. `compute(b)` draws with `b.box(...)`; the check looked for `bar.box(` only, found no drawing call,
#:    said nothing and never ran a sample (`draw_call_rx`, read by `door_self_verify.js_drawing_families`).
#: THE RULE: with settings that start empty, "draws nothing" is said only after a sample on the chart's own symbol and
#: price range was run and still drew nothing. What the check could not fill in or supply is said as not tested.
WAITS_CODES = ("drawings-none", "plots-empty", "never-fires", "pane-empty", "drawings-family-none")
#: how far back the sample trade is dated, in bars
SAMPLE_BACK = 30
_TICKER_RX = re.compile(r"\b(?:tickers?|symbols?)\b", re.I)
#: a symbol setting that is something the program compares the chart WITH, never a slot the member's own ticker goes in
_OTHER_SYMBOL_RX = re.compile(r"\b(?:benchmark|index|compar\w*|versus|vs|relative|market|sector|peer|ratio|against|"
                              r"second|other|base|reference)\b", re.I)
_SWITCH_RX = re.compile(r"\b(?:on|show|shown|use|used|enable|enabled|active|include|included)\b", re.I)
_STOP_RX = re.compile(r"\bstops?\b", re.I)
_TARGET_RX = re.compile(r"\btargets?\b", re.I)
_COUNT_RX = re.compile(r"\b(?:shares|quantity|qty|size|position|contracts)\b", re.I)
#: "Number of trades", "How many levels": a count that starts at 0 shows nothing; one is the least that shows something
_HOW_MANY_RX = re.compile(r"\b(?:number of|how many|count)\b", re.I)
_DATE_RX = re.compile(r"\bdate\b", re.I)
_SHORT_RX = re.compile(r"^\s*(?:short|sell|sold)\s*$", re.I)
#: a text setting that holds the member's own list (trades, tickers, levels), whatever its format
_LIST_RX = re.compile(r"\b(?:trades|tickers|symbols|levels|prices|positions|entries|stops|targets|list|csv|watchlist|"
                      r"holdings|orders|fills)\b", re.I)
#: the fields of one typed row, as a label names them: "Trade 1 (ticker, entry, stop, shares)"
_FIELD_RX = re.compile(r"\b(ticker|symbol|side|direction|entry|price|level|stop|target|date|shares|qty|quantity|size)\b", re.I)
_ISO_DAY_RX = re.compile(r"^\d{4}-\d{2}-\d{2}$")
#: the name `compute` gives its bar: `compute(b) {`, `compute: function (b) {`, `compute: (b) =>`, `compute: b =>`
_COMPUTE_ARG_RX = re.compile(r"\bcompute\s*(?::\s*(?:async\s+)?(?:function\s*\w*\s*)?)?\(\s*([A-Za-z_$][\w$]*)\s*[,)]"
                             r"|\bcompute\s*:\s*([A-Za-z_$][\w$]*)\s*=>")


def bar_names(source: Any) -> List[str]:
    """The names a JavaScript program calls its bar: `bar`, the parameter `compute` declares, and a plain copy of
    either (`const B = bar`). Never raises (['bar'])."""
    names = ["bar"]
    try:
        if not isinstance(source, str):
            return names
        for m in _COMPUTE_ARG_RX.finditer(source):
            name = m.group(1) or m.group(2)
            if name and name not in names:
                names.append(name)
        held = "|".join(re.escape(n) for n in names)
        for m in re.finditer(r"\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:" + held + r")\s*(?=[;,\n]|$)", source):
            if m.group(1) not in names:
                names.append(m.group(1))
    except Exception:                                  # noqa: BLE001
        return ["bar"]
    return names


def draw_call_rx(source: Any) -> Optional["re.Pattern[str]"]:
    """The pattern of this program's drawing calls when it names its bar something other than `bar`
    (`compute(b) { ... b.box(...) }`), with the family as group 1; None when `bar` is its only name."""
    names = bar_names(source)
    if names == ["bar"]:
        return None
    return re.compile(r"(?<![\w$.])(?:" + "|".join(re.escape(n) for n in names) + r")\s*\.\s*(label|box|line|table)\s*\(")


def _blank(value: Any) -> bool:
    return value is None or value == "" or (isinstance(value, (int, float)) and not isinstance(value, bool) and value == 0)


def _day(t: Any) -> str:
    """A bar's time as a setting's day ('2026-10-01'): a YYYYMMDD number, seconds or milliseconds since 1970, or ISO text."""
    try:
        if isinstance(t, bool) or t is None:
            return ""
        if isinstance(t, str):
            return t[:10] if _ISO_DAY_RX.match(t[:10]) else ""
        n = float(t)
        if 19000101 <= n <= 21001231 and n == int(n):
            n = int(n)
            return f"{n // 10000:04d}-{n // 100 % 100:02d}-{n % 100:02d}"
        import datetime as _dt
        return _dt.datetime.fromtimestamp(n / (1000.0 if n >= 1e11 else 1.0), _dt.timezone.utc).strftime("%Y-%m-%d")
    except (TypeError, ValueError, OverflowError, OSError):
        return ""


def _kind(spec: Mapping[str, Any]) -> str:
    return str(spec.get("type") or "").lower()


def _specs(inputs: Any) -> List[Tuple[str, Mapping[str, Any]]]:
    return [(str(k), s) for k, s in (inputs.items() if isinstance(inputs, Mapping) else ()) if isinstance(s, Mapping)]


def slot_tickers(inputs: Any) -> List[str]:
    """The keys of the symbol settings that are SLOTS for the member's own tickers: two or more that differ by their
    number alone ("Trade 1 ticker", "Trade 2 ticker"; "1 Ticker" ... "8 Ticker"), or one labelled a ticker or symbol in
    a program that also holds a member's own figure (an entry, a stop). Never one the chart is compared with
    (`_OTHER_SYMBOL_RX`: a benchmark, an index). Never raises ([])."""
    try:
        syms = [(k, str(s.get("label") or k)) for k, s in _specs(inputs) if _kind(s) == "symbol"]
        syms = [(k, label) for k, label in syms if not _OTHER_SYMBOL_RX.search(label)]
        groups: Dict[str, List[str]] = {}
        for k, label in syms:
            if re.search(r"\d", label):
                groups.setdefault(_slot_free(label).lower(), []).append(k)
        out = [k for keys in groups.values() if len(keys) >= 2 for k in keys]
        figures = any(_kind(s) in _NUMERIC and _OWN_FIGURE_RX.search(str(s.get("label") or k)) for k, s in _specs(inputs))
        out += [k for k, label in syms if k not in out and figures and _TICKER_RX.search(label)]
        return out
    except Exception:                                  # noqa: BLE001
        return []


def _slots_on(inputs: Any, sample: Mapping[str, Any], sym: Any) -> List[str]:
    """The tickers the ticker slots hold on a run with ``sample`` typed in, when one of them is the chart's own; else []."""
    held = [str((sample or {}).get(k, s.get("default")) or "").strip().upper()
            for k, s in _specs(inputs) if k in slot_tickers(inputs)]
    return held if str(sym or "").strip().upper() in [h for h in held if h] else []


def _row_sample(label: str, sym: str, price: float, day: str, short: bool) -> str:
    """One typed row for a text setting whose label names its fields in order ("Trade 1 (ticker, entry, stop, shares)"
    -> "AAPL,324.22,308.01,100"), in the label's own separator; '' when the label names fewer than two fields."""
    listed = re.search(r"[(\[:]([^()\[\]]*)[)\]]?\s*$", label)
    if not listed:
        return ""
    body = listed.group(1)
    fields = [f.lower() for f in _FIELD_RX.findall(body)]
    if len(fields) < 2:
        return ""
    sep = next((s for s in (",", ";", "|", "/") if s in body), " ")
    value = {"ticker": sym, "symbol": sym, "side": "Short" if short else "Long", "direction": "Short" if short else "Long",
             "entry": f"{price:.2f}", "price": f"{price:.2f}", "level": f"{price:.2f}",
             "stop": f"{price * (1.05 if short else 0.95):.2f}", "target": f"{price * (0.90 if short else 1.10):.2f}",
             "date": day, "shares": "100", "qty": "100", "quantity": "100", "size": "100"}
    row = sep.join(value[f] for f in fields)
    return row if all(value[f] for f in fields) and len(row) <= 64 else ""    # (a text setting holds 64 characters)


def sample_inputs(inputs: Any, sym: Any, bars: Sequence[Mapping[str, Any]]) -> Tuple[Dict[str, Any], List[str]]:
    """(the settings a member would set, filled with a sample; their labels) for a program's declared ``inputs`` as the
    run reports them (``meta.inputs``: key -> {type, default, label}). A ticker or text that starts empty is the chart's
    own symbol, as is each ticker SLOT when none of them starts on it (`slot_tickers`); an entry or price of 0 is a close
    ``SAMPLE_BACK`` bars back, a stop 5% on the losing side of it, a target 10% on the winning side, a share count 100,
    a count of things 1; a date that starts empty or past the newest bar is that bar's day; a text row whose label names
    its fields is one such trade (`_row_sample`); a switch that starts off is turned on (and is the sample where nothing
    else is typed: the labels are then the switches'). ({}, []) when there is nothing to set or the bars give no price.
    Never raises."""
    try:
        if not isinstance(inputs, Mapping) or not bars:
            return {}, []
        at = bars[max(0, len(bars) - 1 - SAMPLE_BACK)]
        price = at.get("c")
        if not isinstance(price, (int, float)) or not price > 0:
            return {}, []
        day, newest = _day(at.get("t")), _day(bars[-1].get("t"))
        name = str(sym or "").strip()
        slots_ = slot_tickers(inputs)
        if _slots_on(inputs, {}, name):                # a slot already holds this chart's ticker: the others are left
            slots_ = []
        short = any(_kind(s) == "choice" and _SHORT_RX.match(str(s.get("default") or "")) for _, s in _specs(inputs))
        filled: Dict[str, Any] = {}
        labels: List[str] = []
        switches: Dict[str, Any] = {}
        switch_labels: List[str] = []
        for key, spec in _specs(inputs):
            kind, default = _kind(spec), spec.get("default")
            label = str(spec.get("label") or key)
            value: Any = None
            if kind == "bool":
                if default is False and _SWITCH_RX.search(label):
                    switches[key] = True
                    switch_labels.append(label)
                continue
            if kind == "symbol":
                if _blank(default) or (key in slots_ and str(default).strip().upper() != name.upper()):
                    value = name
            elif kind in ("date", "time", "datetime"):
                late = isinstance(default, str) and _ISO_DAY_RX.match(default.strip()) and newest and default.strip() > newest
                if _blank(default) or late:
                    value = day
            elif not _blank(default):
                continue
            elif kind in ("text", "string"):
                value = (name if _TICKER_RX.search(label) and not re.search(r"[(\[:,]", label)
                         else _row_sample(label, name, float(price), day, short) or (day if _DATE_RX.search(label) else None))
            elif kind in _NUMERIC:
                if _COUNT_RX.search(label):
                    value = 100
                elif _HOW_MANY_RX.search(label):
                    value = 1
                elif _OWN_FIGURE_RX.search(label):
                    value = (round(price * (1.05 if short else 0.95), 2) if _STOP_RX.search(label)
                             else round(price * (0.90 if short else 1.10), 2) if _TARGET_RX.search(label)
                             else round(float(price), 2))
                if value is not None and kind == "int":
                    value = int(round(value))
            if value in ("", None):
                continue
            filled[key] = value
            labels.append(label)
        return ({**switches, **filled}, labels or switch_labels) if (filled or switches) else ({}, [])
    except Exception:                                  # noqa: BLE001 -- no sample: the check stands as it was
        return {}, []


def unfilled(inputs: Any, sample: Mapping[str, Any]) -> List[str]:
    """The labels of the settings a member types their own data into that start empty and that ``sample`` does not
    fill: a ticker or date of nothing, a text setting that holds the member's list (`_LIST_RX`: "Trades", "Levels").
    The check cannot say what such a build draws once they are filled. Never raises ([])."""
    out: List[str] = []
    try:
        for key, spec in _specs(inputs):
            kind, label = _kind(spec), str(spec.get("label") or key)
            if key in (sample or {}) or not (spec.get("default") is None or spec.get("default") == ""):
                continue
            if kind in ("symbol", "date", "time", "datetime") or (
                    kind in ("text", "string") and (_LIST_RX.search(label) or len(_FIELD_RX.findall(label)) >= 2)):
                out.append(label)
    except Exception:                                  # noqa: BLE001
        return []
    return out


#: the engine's refusal of a run whose HOST did not declare a ticker its settings name: the check's supply, not the program
HOST_SUPPLY_GUARD = "script:reads-undeclared"
_ROW_FIELD = {"open": "o", "high": "h", "low": "l", "close": "c", "volume": "v"}


def _held_symbols(inputs: Any, sample: Mapping[str, Any], declared: bool = True) -> List[str]:
    """The tickers the symbol settings hold on a run with ``sample`` typed in. ``declared``: as the engine declares its
    reads, which is every setting's DEFAULT when the program is defined (`prelude.js`, `indicator()`) and its typed
    value at the run; else as the program reads them (the typed value, or the default where nothing was typed)."""
    out: List[str] = []
    for key, spec in _specs(inputs):
        if _kind(spec) != "symbol":
            continue
        typed = (sample or {}).get(key)
        for value in ((spec.get("default"), typed) if declared else (typed if key in (sample or {}) else spec.get("default"),)):
            held = str(value or "").strip().upper()
            if held and held not in out:
                out.append(held)
    return out


def unsupplied_symbols(given: Any, inputs: Any, sample: Mapping[str, Any], sym: Any) -> List[str]:
    """The tickers the symbol settings hold on a run with ``sample`` typed in that the run has no bars for: neither the
    chart's own symbol nor one the run's supply declares. A build that reads one may wait on it. Never raises ([])."""
    try:
        reads = given.get("reads") if isinstance(given, Mapping) and isinstance(given.get("reads"), Mapping) else {}
        have = {str(x).upper() for x in (reads.get("symbols") or [])} | {str(sym or "").upper()}
        return [s for s in _held_symbols(inputs, sample, declared=False) if s not in have]
    except Exception:                                  # noqa: BLE001
        return []


def with_chart_symbol(given: Any, inputs: Any, sample: Mapping[str, Any], sym: Any,
                      bars: Sequence[Mapping[str, Any]]) -> Dict[str, Any]:
    """``given`` (a run's supply) with the chart's own symbol readable, when a SYMBOL setting holds it (as the sample
    typed it, or as its own default). The chart supplies a symbol setting's value as a read like a declared one
    (`scriptReads.js::scriptDocumentAt`), so `bar.symbol(ticker, 'close')` answers there; a ticker kept in a text
    setting is not a read on the chart and is not one here. EVERY ticker the symbol settings hold is declared, because
    the engine refuses a run whose settings name one its host did not (`UCT-READS-UNDECLARED`): the chart's own answers
    from ``bars``, one ``given`` already supplies answers as it did, and any other has no value on any bar
    (`unsupplied_symbols` names those). ``given`` as it was when no symbol setting holds the chart's symbol.
    Never raises."""
    try:
        name = str(sym or "").upper()
        held = _held_symbols(inputs, sample)
        if not name or name not in held:
            return dict(given or {})
        out = dict(given or {})
        had = out.get("reads") if isinstance(out.get("reads"), Mapping) else {}
        inner = had.get("read") if callable(had.get("read")) else None
        symbols = [str(x) for x in (had.get("symbols") or [])]
        theirs = {s.upper() for s in symbols}

        def read(key: str) -> Any:
            part = str(key).split("|")
            if len(part) >= 3 and part[0].upper() == name and part[1] == "" and part[2] in _ROW_FIELD:
                col = [b.get(_ROW_FIELD[part[2]]) for b in bars]
                back = int(part[3]) if len(part) > 3 and part[3].isdigit() else 0
                return {"v": ([None] * back + col[:len(col) - back]) if back else col}
            if inner and (part[0].upper() in theirs or (len(part) > 1 and part[1])):
                return inner(key)
            return {"v": [None] * len(bars)}
        out["reads"] = {"symbols": symbols + [s for s in held if s not in theirs],
                        "timeframes": list(had.get("timeframes") or []), "read": read}
        return out
    except Exception:                                  # noqa: BLE001
        return dict(given or {}) if isinstance(given, Mapping) else {}


def reads_chart_symbol(inputs: Any, sym: Any) -> bool:
    """Does a symbol setting start on the chart's own symbol?"""
    name = str(sym or "").upper()
    return bool(name) and name in _held_symbols(inputs, {})


def as_bar(source: Any) -> Any:
    """``source`` with each other name it gives its bar (`bar_names`) written `bar`, for the checks that read the
    program's text for `bar.isLast` and the like. ``source`` itself when `bar` is the only name. Never raises."""
    try:
        names = [n for n in bar_names(source) if n != "bar"]
        if not names:
            return source
        return re.sub(r"(?<![\w$.])(?:" + "|".join(re.escape(n) for n in names) + r")(?=\s*\.\s*[A-Za-z_$])", "bar", source)
    except Exception:                                  # noqa: BLE001
        return source


def _ran(rerun: Callable[[Dict[str, Any]], Optional[List[Any]]], on: Dict[str, Any]) -> Tuple[Optional[List[Any]], bool]:
    """(``rerun(on)``, False); (None, False) when that run could not be made; (None, True) when the PROGRAM stopped it
    under a named guard (`ScriptRefused.guard`: it throws, or asks for a read it never declared, once this is typed
    in). The member's chart stops there too, so that is the build's own silence, never the check's gap."""
    try:
        return rerun(on), False
    except Exception as stopped:                       # noqa: BLE001 -- a run that cannot be made is not a finding
        guard = str(getattr(stopped, "guard", None) or "")
        return None, bool(guard) and guard != HOST_SUPPLY_GUARD


def waiting_on_member(findings: List[Any], inputs: Any, sym: Any, bars: Sequence[Mapping[str, Any]],
                      rerun: Callable[[Dict[str, Any]], Optional[List[Any]]],
                      unsupplied: Optional[Callable[[Dict[str, Any]], List[str]]] = None,
                      seen: Optional[Dict[str, Any]] = None) -> Tuple[List[Any], Optional[Dict[str, Any]]]:
    """(the findings, what it waits on): each silence in ``findings`` (`WAITS_CODES`, on the whole history read) is put
    to a run with a sample typed in. ``rerun(inputs) -> that run's findings`` (None or a raise: it could not be run).

    * the build starts on the chart's own ticker and draws once that read is in hand: no finding, nothing waited on;
    * the sample ends the silence: no finding, and the labels the sample filled are returned for the member's line;
    * the sample does not end it, and everything the build reads was typed and supplied: the finding stands;
    * the program itself stops once the sample is typed in (a named guard): the finding stands, as the chart stops too;
    * the sample run could not be made for the check's own reasons, a setting the member types stayed empty (`unfilled`), or a ticker its settings
      hold had no bars (``unsupplied(inputs)``): NOT TESTED. The silence is dropped (it was the empty settings', or the
      check's own gap) and what was not tested is returned (`{"untested": True, ...}`) for the member's line.

    No silence, or nothing that starts empty and nothing the check failed to supply: the findings as they were and None.
    ``seen`` (optional) is filled with what was tried: `typed` (the sample), `drew` ('as-is' | 'sample' | None) and
    `not_tested` (why). Never raises."""
    seen = seen if isinstance(seen, dict) else {}
    try:
        silent = [f for f in findings if getattr(f, "code", None) in WAITS_CODES and not getattr(f, "sessions", 0)]
        if not silent:
            return findings, None
        missing = (lambda on: list(unsupplied(on) or [])) if callable(unsupplied) else (lambda on: [])
        gap: Optional[str] = None
        if reads_chart_symbol(inputs, sym):
            # a symbol setting that already names this chart: the chart supplies that read and the first run did not,
            # so the build is run as it stands with the read in hand before anything is typed for the member
            as_is, stopped = _ran(rerun, {})
            if as_is is None:
                gap = None if stopped else "the run with the chart's own symbol could not be made"
            else:
                still = {(getattr(f, "code", None), getattr(f, "key", None)) for f in as_is}
                findings = [f for f in findings if f not in silent or (f.code, f.key) in still]
                silent = [f for f in silent if (f.code, f.key) in still]
                if not silent:
                    seen.update(drew="as-is")
                    return findings, None
        sample, labels = sample_inputs(inputs, sym, bars)
        left = unfilled(inputs, sample)
        seen.update(typed=dict(sample), drew=None)
        again, stopped = _ran(rerun, sample) if sample else (None, False)
        if again is not None:
            still = {(getattr(f, "code", None), getattr(f, "key", None)) for f in again}
            ended = [f for f in silent if (f.code, f.key) not in still]
            findings = [f for f in findings if f not in ended]
            silent = [f for f in silent if f not in ended]
            if ended:                                  # (a silence it did not end stays a finding beside the wait)
                seen.update(drew="sample")
                typed = any(not isinstance(v, bool) for v in sample.values())
                return findings, {"settings": labels, "sym": str(sym or ""), "typed": typed}
        elif sample and not stopped:
            gap = "the run with a sample typed in could not be made"
        # still silent. "Draws nothing" is said only of a sample that was run with everything typed and supplied.
        on_chart = _slots_on(inputs, sample, sym)      # (a slot on this chart was tried: the other slots' tickers are not a gap)
        others = [s for s in missing(sample) if s not in on_chart]
        if left:
            gap = "settings the check could not fill in: " + ", ".join(left[:4])
        elif others:
            gap = "no bars in hand for " + ", ".join(others[:4])
        if not gap:
            return findings, None
        seen.update(not_tested=gap)
        return ([f for f in findings if f not in silent],
                {"untested": True, "settings": left, "symbols": [] if left else others, "sym": str(sym or "")})
    except Exception:                                  # noqa: BLE001 -- the sample run is evidence, never a new fault
        return findings, None


def _slot_free(label: str) -> str:
    """"Trade 1 ticker" -> "ticker", "1 Ticker" -> "Ticker", "Ticker 3" -> "Ticker": the kind of thing to fill, without
    the slot's number."""
    text = re.sub(r"^\s*(?:trade|position|slot|level|alert|row|line)?\s*#?\d+\s*[:.-]?\s*", "", label, flags=re.I)
    text = re.sub(r"\s*#?\d+\s*$", "", text)
    return re.sub(r"\s*\([^()]*\)\s*$", "", text).strip() or label     # ("entry (0 = close on date)" -> "entry")


def _listed(items: List[str]) -> str:
    return items[0] if len(items) == 1 else ", ".join(items[:-1]) + " and " + items[-1]


def _kinds(labels: Sequence[Any]) -> List[str]:
    kinds: List[str] = []
    for label in labels:
        kind = _slot_free(str(label))
        kind = kind if kind.isupper() else kind[:1].lower() + kind[1:]
        if kind and kind not in kinds:
            kinds.append(kind)
    return kinds


def waits_line(facts: Any) -> Optional[str]:
    """The member's line for a build that waits on what they set: that a sample drew, and what to fill in; or, where
    the check could not try it (``untested``), that this part was not tested and why. None when the check found no such
    wait."""
    try:
        waits = facts.get("waits_on") if isinstance(facts, Mapping) else None
        if not isinstance(waits, Mapping):
            return None
        if waits.get("untested"):
            if waits.get("settings"):
                kinds = _kinds(waits["settings"])
                named = _listed(kinds) if len(kinds) <= 3 else ", ".join(kinds[:3]) + " and the rest"
                return ("UCT's check did not test what it draws: that waits on the " + named + " you type into its "
                        "settings, which the check could not fill in.")
            if waits.get("symbols"):
                return ("UCT's check did not test what it draws: it reads " + _listed([str(s) for s in waits["symbols"][:3]])
                        + ", which the check had no bars for.")
            return None
        if not waits.get("settings"):
            return None
        kinds = _kinds(waits["settings"])
        named = _listed(kinds) if len(kinds) <= 5 else ", ".join(kinds[:4]) + " and the rest"
        on = f" on {waits['sym']}" if waits.get("sym") else ""
        if not waits.get("typed"):
            first = str(waits["settings"][0]).strip()
            return (f"UCT's check turned on the setting \"{first}\"{on} and it drew; on your chart it shows nothing "
                    "until you turn that on in its settings.")
        return (f"UCT's check filled in a sample{on} and it drew; on your chart it shows nothing until you fill in "
                f"the {named} in its settings.")
    except Exception:                                  # noqa: BLE001
        return None
