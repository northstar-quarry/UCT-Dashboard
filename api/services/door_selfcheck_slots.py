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
WAITS_CODES = ("drawings-none", "plots-empty", "never-fires", "pane-empty")
#: how far back the sample trade is dated, in bars
SAMPLE_BACK = 30
_TICKER_RX = re.compile(r"\b(?:ticker|symbol)\b", re.I)
_SWITCH_RX = re.compile(r"\b(?:on|show|shown|use|used|enable|enabled|active|include|included)\b", re.I)
_STOP_RX = re.compile(r"\bstops?\b", re.I)
_TARGET_RX = re.compile(r"\btargets?\b", re.I)
_COUNT_RX = re.compile(r"\b(?:shares|quantity|qty|size|position|contracts)\b", re.I)
_DATE_RX = re.compile(r"\bdate\b", re.I)


def _blank(value: Any) -> bool:
    return value is None or value == "" or (isinstance(value, (int, float)) and not isinstance(value, bool) and value == 0)


def _day(t: Any) -> str:
    try:
        n = int(t)
        return f"{n // 10000:04d}-{n // 100 % 100:02d}-{n % 100:02d}" if 19000101 <= n <= 21001231 else ""
    except (TypeError, ValueError):
        return ""


def sample_inputs(inputs: Any, sym: Any, bars: Sequence[Mapping[str, Any]]) -> Tuple[Dict[str, Any], List[str]]:
    """(the settings a member would set, filled with a sample; their labels) for a program's declared ``inputs`` as the
    run reports them (``meta.inputs``: key -> {type, default, label}). A ticker or text that starts empty is the chart's
    own symbol, an entry or price of 0 a close ``SAMPLE_BACK`` bars back, a stop 5% under it, a target 10% over it, a
    share count 100, a date that bar's day; a switch that starts off is turned on (and is the sample where nothing
    starts empty: the labels are then the switches'). ({}, []) when there is nothing to set or the bars give no price.
    Never raises."""
    try:
        if not isinstance(inputs, Mapping) or not bars:
            return {}, []
        at = bars[max(0, len(bars) - 1 - SAMPLE_BACK)]
        price = at.get("c")
        if not isinstance(price, (int, float)) or not price > 0:
            return {}, []
        filled: Dict[str, Any] = {}
        labels: List[str] = []
        switches: Dict[str, Any] = {}
        switch_labels: List[str] = []
        for key, spec in inputs.items():
            if not isinstance(spec, Mapping):
                continue
            kind, default = str(spec.get("type") or "").lower(), spec.get("default")
            label = str(spec.get("label") or key)
            if kind == "bool":
                if default is False and _SWITCH_RX.search(label):
                    switches[str(key)] = True
                    switch_labels.append(label)
                continue
            if not _blank(default):
                continue
            if kind == "symbol" or (kind in ("text", "string") and _TICKER_RX.search(label)):
                value: Any = str(sym or "")
            elif kind in ("date", "time", "datetime") or (kind in ("text", "string") and _DATE_RX.search(label)):
                value = _day(at.get("t"))
            elif kind in _NUMERIC and _OWN_FIGURE_RX.search(label):
                value = (round(price * 0.95, 2) if _STOP_RX.search(label) else round(price * 1.10, 2) if _TARGET_RX.search(label)
                         else 100 if _COUNT_RX.search(label) else round(float(price), 2))
                if kind == "int":
                    value = int(round(value))
            else:
                continue
            if value in ("", None):
                continue
            filled[str(key)] = value
            labels.append(label)
        return ({**switches, **filled}, labels or switch_labels) if (filled or switches) else ({}, [])
    except Exception:                                  # noqa: BLE001 -- no sample: the check stands as it was
        return {}, []


_ROW_FIELD = {"open": "o", "high": "h", "low": "l", "close": "c", "volume": "v"}


def with_chart_symbol(given: Any, inputs: Any, sample: Mapping[str, Any], sym: Any,
                      bars: Sequence[Mapping[str, Any]]) -> Dict[str, Any]:
    """``given`` (a run's supply) with the chart's own symbol readable, when a SYMBOL setting holds it (as the sample
    typed it, or as its own default). The chart supplies a symbol setting's value as a read like a declared one
    (`scriptReads.js::scriptDocumentAt`), so `bar.symbol(ticker, 'close')` answers there; a ticker kept in a text
    setting is not a read on the chart and is not one here. ``given`` as it was when no symbol setting holds the chart's
    symbol. Never raises."""
    try:
        name = str(sym or "").upper()
        typed = [k for k, spec in (inputs.items() if isinstance(inputs, Mapping) else ())
                 if isinstance(spec, Mapping) and str(spec.get("type") or "").lower() == "symbol"
                 and str(sample.get(str(k), spec.get("default")) or "").upper() == name]
        if not name or not typed:
            return dict(given or {})
        out = dict(given or {})
        had = out.get("reads") if isinstance(out.get("reads"), Mapping) else {}
        inner = had.get("read") if callable(had.get("read")) else None

        def read(key: str) -> Any:
            part = str(key).split("|")
            if len(part) >= 3 and part[0].upper() == name and part[1] == "" and part[2] in _ROW_FIELD:
                col = [b.get(_ROW_FIELD[part[2]]) for b in bars]
                back = int(part[3]) if len(part) > 3 and part[3].isdigit() else 0
                return {"v": ([None] * back + col[:len(col) - back]) if back else col}
            return inner(key) if inner else {"v": [None] * len(bars)}
        symbols = list(had.get("symbols") or [])
        out["reads"] = {"symbols": symbols + ([name] if name not in [str(x).upper() for x in symbols] else []),
                        "timeframes": list(had.get("timeframes") or []), "read": read}
        return out
    except Exception:                                  # noqa: BLE001
        return dict(given or {}) if isinstance(given, Mapping) else {}


def reads_chart_symbol(inputs: Any, sym: Any) -> bool:
    """Does a symbol setting start on the chart's own symbol?"""
    name = str(sym or "").upper()
    return bool(name) and any(isinstance(spec, Mapping) and str(spec.get("type") or "").lower() == "symbol"
                              and str(spec.get("default") or "").upper() == name
                              for spec in (inputs.values() if isinstance(inputs, Mapping) else ()))


def waiting_on_member(findings: List[Any], inputs: Any, sym: Any, bars: Sequence[Mapping[str, Any]],
                      rerun: Callable[[Dict[str, Any]], Optional[List[Any]]]) -> Tuple[List[Any], Optional[Dict[str, Any]]]:
    """(the findings, what it waits on): each silence in ``findings`` (`WAITS_CODES`, on the whole history read) that a
    run with a sample typed in no longer shows is dropped, and the labels the sample filled are returned for the
    member's line. ``rerun(inputs) -> that run's findings`` (None: it could not be run). No silence, nothing that
    starts empty, or a sample that changes nothing: the findings as they were and None. Never raises."""
    try:
        silent = [f for f in findings if getattr(f, "code", None) in WAITS_CODES and not getattr(f, "sessions", 0)]
        if not silent:
            return findings, None
        if reads_chart_symbol(inputs, sym):
            # a symbol setting that already names this chart: the chart supplies that read and the first run did not,
            # so the build is run as it stands with the read in hand before anything is typed for the member
            as_is = rerun({})
            if as_is is not None:
                still = {(getattr(f, "code", None), getattr(f, "key", None)) for f in as_is}
                findings = [f for f in findings if f not in silent or (f.code, f.key) in still]
                silent = [f for f in silent if (f.code, f.key) in still]
                if not silent:
                    return findings, None
        sample, labels = sample_inputs(inputs, sym, bars)
        if not sample:
            return findings, None
        again = rerun(sample)
        if again is None:
            return findings, None
        still = {(getattr(f, "code", None), getattr(f, "key", None)) for f in again}
        ended = [f for f in silent if (f.code, f.key) not in still]
        if not ended:
            return findings, None
        typed = any(not isinstance(v, bool) for v in sample.values())
        return [f for f in findings if f not in ended], {"settings": labels, "sym": str(sym or ""), "typed": typed}
    except Exception:                                  # noqa: BLE001 -- the sample run is evidence, never a new fault
        return findings, None


def _slot_free(label: str) -> str:
    """"Trade 1 ticker" -> "ticker": the kind of thing to fill, without the slot's number."""
    return re.sub(r"^\s*(?:trade|position|slot|level|alert|row|line)?\s*#?\d+\s*[:.-]?\s*", "", label, flags=re.I).strip() or label


def _listed(items: List[str]) -> str:
    return items[0] if len(items) == 1 else ", ".join(items[:-1]) + " and " + items[-1]


def waits_line(facts: Any) -> Optional[str]:
    """The member's line for a build that waits on what they set: that a sample drew, and what to fill in. None when the
    check found no such wait."""
    try:
        waits = facts.get("waits_on") if isinstance(facts, Mapping) else None
        if not isinstance(waits, Mapping) or not waits.get("settings"):
            return None
        kinds: List[str] = []
        for label in waits["settings"]:
            kind = _slot_free(str(label))
            kind = kind if kind.isupper() else kind[:1].lower() + kind[1:]
            if kind and kind not in kinds:
                kinds.append(kind)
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
