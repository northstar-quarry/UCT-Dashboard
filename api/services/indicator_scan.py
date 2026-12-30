"""⭐⭐ (2026-12-12, plan item 4) A MEMBER'S INDICATOR AS A SCAN CONDITION: any output, any rule, at THEIR settings.

A member's saved indicator (a formula, a JavaScript indicator, a pasted Pine script run by the Pine engine) is asked a
question on every symbol of a universe: "on the newest CLOSED daily bar, is this output above 70 / crossing my other
line / marked / in state 1?". The answer per symbol is a hit, a miss, or a REFUSAL BY NAME.

ONE ENGINE, THE CHART'S. Each symbol's columns are computed by the server lane every other consumer of a member's
definition uses (``definition_recheck.compute_columns``: the alert lane's value functions, the formula evaluator, the
script lane's QuickJS run of the chart's prelude, the Pine runtime service running the chart's own bundle), handed the
member's settings the way an alert row hands them (``params``). Nothing here computes an indicator value.

ONE DECIDER, THE ALERT'S. A level and a trigger policy are judged by ``alert_conditions.check_condition`` on
``(series[i], series[i-1])`` exactly as the closed alert lane judges them (``_closed_judgements``), a drawn mark through
``alert_user_series.signal_column`` exactly as it does, so a scan hit on a bar IS an alert fire on that bar, and the
alert lane is held equal to the chart bar for bar (``tests/test_alert_chart_parity.py``). The scan's own parity rail is
``tests/test_scan_chart_parity.py``: the chart's program in node against this module, per kind, per symbol, per bar.

THE RULES (``test``):
  * ``level``  ``{"kind": "level", "condition": above|below|cross_above|cross_below, "threshold": <number>}``
  * ``signal`` ``{"kind": "signal", "policy": is_true|becomes_true|becomes_false}``: a yes/no output, a marker, an
               arrow, a shaded bar, a Pine ``plotshape``/``alertcondition``. A NUMBER is refused (``signal:numeric-output``):
               "true when RSI > 0.5" is a question the member never asked.
  * ``cross``  ``{"kind": "cross", "condition": above|below|cross_above|cross_below, "other": <output key>}``: this
               output against another output of the same indicator, on the same bar (both lines as the chart draws them).
  * ``state``  ``{"kind": "state", "equals": <number>, "mode": is|enters|leaves}``: an output holding a few whole-number
               states (a trend of 1 / 0 / -1). An output that is not such a column on a symbol is refused there
               (``not-discrete``), never compared with ``==`` on a price.

NEVER A WRONG ANSWER. A symbol is refused, by name, when the answer could differ from the chart's:
``no-bars`` / ``data-late`` / ``no-value`` / ``not-computable`` / ``another-symbol`` (``indicator_columns``'s own),
``not-discrete``, ``signal:numeric-output``, and ``not-reached`` (the run's wall budget ended first). A hit is never
claimed on a bar that is not the symbol's newest closed one.

COST: local bars only, one computation per (definition version, settings, symbol, newest bar) held in a bounded cache
(``_CACHE``) that a screener column, an on-demand run and the nightly list all read; a pause every ``BATCH`` symbols so
the pod's request threads get the interpreter; a wall budget per run. The universe-wide run is the NIGHTLY one
(``indicator_scan_store``), beside the scan sweep; a member's on-demand run is capped (``scan_run.MAX_RUN_SYMBOLS``)
and runs on one worker thread, never on a request.

FLAG: ``INDICATOR_SCANS_ENABLED``, default ON (owner rule: live when ready). ``0`` refuses every run by name.
"""
from __future__ import annotations

import hashlib
from array import array
import json
import math
import os
import threading
import time
from collections import OrderedDict
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence

FLAG = "INDICATOR_SCANS_ENABLED"
TF = "D"

KIND_LEVEL, KIND_SIGNAL, KIND_CROSS, KIND_STATE = "level", "signal", "cross", "state"
KINDS = (KIND_LEVEL, KIND_SIGNAL, KIND_CROSS, KIND_STATE)
LEVEL_CONDITIONS = ("above", "below", "cross_above", "cross_below")
STATE_MODES = ("is", "enters", "leaves")
#: A state column holds at most this many distinct whole numbers on a symbol's window.
STATE_MAX_DISTINCT = 32

HIT, MISS, REFUSED = "hit", "miss", "refused"

# the refusals a SYMBOL can carry (the first seven are G11's, `indicator_columns.REASONS`, the same words)
R_NO_BARS = "no-bars"
R_DATA_LATE = "data-late"
R_NO_VALUE = "no-value"
R_NOT_COMPUTABLE = "not-computable"
R_ANOTHER_SYMBOL = "another-symbol"
R_NOT_DISCRETE = "not-discrete"
R_NUMERIC = "signal:numeric-output"
R_NOT_REACHED = "not-reached"
SYMBOL_REASONS = (R_NO_BARS, R_DATA_LATE, R_NO_VALUE, R_NOT_COMPUTABLE, R_ANOTHER_SYMBOL, R_NOT_DISCRETE, R_NUMERIC,
                  R_NOT_REACHED)

# the refusals a whole RUN carries (nothing was computed)
G_OFF = "gate-off"
G_NOT_FOUND = "not-found"
G_CONDITION = "condition"
G_NOT_COMPUTABLE = "not-computable"
RUN_GATES = (G_OFF, G_NOT_FOUND, G_CONDITION, G_NOT_COMPUTABLE)

#: symbols per batch, and the pause after each, so request threads get the interpreter (G15's manners)
BATCH = 50
BATCH_PAUSE_S = 0.05
#: one on-demand run's wall budget: under `scan_run.MAX_RUN_SECONDS` (60), so the run answers, naming what it missed
ON_DEMAND_BUDGET_S = 45.0
#: the cache's size in entries. An entry is one computation's columns packed as 8-byte doubles (``array('d')``): a
#: 400-bar window of two outputs is ~6.4 KB, so the cache stays near 15 MB on the web pod at its cap. Sized for a
#: screener table's symbols (``indicator_columns.MAX_SYMBOLS``) at a few settings, not for a universe: the nightly
#: run reads each symbol once a night and gains nothing from holding them.
CACHE_MAX = 2_000
#: (2026-12-28) how long a column that reads UCT data is held: the bars do not change when a feed fills in or a series
#: revises, so the bars alone cannot be its key. A table re-reads it this often; the chart reads it live.
DATA_READ_TTL_S = 900


def enabled() -> bool:
    return os.environ.get(FLAG, "1").strip().lower() not in ("0", "false", "off", "no")


class ScanConditionRefused(ValueError):
    """A whole run refused by name: ``gate`` (``RUN_GATES``) and the member's sentence."""

    def __init__(self, gate: str, sentence: str):
        super().__init__(f"[{gate}] {sentence}")
        self.gate = gate
        self.sentence = sentence


def _finite(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def refused(reason: str, sentence: str, **extra) -> dict:
    return {"state": REFUSED, "reason": reason, "why": sentence, **extra}


# ─── the outputs a scan may read ─────────────────────────────────────────────

def output_keys(definition: Mapping[str, Any]) -> List[str]:
    """The outputs a scan may read: every keyed plot but a level-lines guide, and a runtime document's mapped outputs
    (the alert lane's own enumeration, ``runtime_output_keys``), less the hidden columns that hold only a COLOUR."""
    from api.services import alert_user_series as aus
    keys = [str(p.get("key")) for p in (definition.get("plots") or [])
            if isinstance(p, Mapping) and p.get("key") and p.get("style") != "hlines"]
    if aus.is_runtime_document(definition):
        keys = [k for k in aus.runtime_output_keys(definition) if k != aus.ALERT_CALLS_KEY]
    colours = aus.colour_columns(definition)
    return [k for k in dict.fromkeys(keys) if k not in colours]


def is_truth_output(definition: Mapping[str, Any], output: str) -> Optional[bool]:
    """True when the output is a yes/no BY DECLARATION (a formula condition, a drawn mark, a shaded bar, a markers
    plot); False when it is declared a number (a formula series); None when only its column can say (a script or Pine
    line, which a run may or may not fill with 0/1)."""
    from api.services import alert_trigger_policy as policy
    from api.services import alert_user_series as aus
    if aus.drawn_signal(definition, output):
        return True
    for p in definition.get("plots") or []:
        if isinstance(p, Mapping) and str(p.get("key")) == output \
                and (p.get("style") == "markers" or isinstance(p.get("marker"), Mapping)):
            return True
    kind = policy.output_type_of(definition, output)
    if kind is not None:
        return policy.is_truth_type(kind)
    return None


def parse_test(definition: Mapping[str, Any], output: str, test: Any) -> dict:
    """The rule, normalised, or ``ScanConditionRefused`` (gate ``condition``) naming what is wrong. Pure."""
    from api.services import alert_trigger_policy as policy
    keys = output_keys(definition)
    if output not in keys:
        from api.services import alert_user_series as aus
        if output in aus.colour_columns(definition):
            raise ScanConditionRefused(G_CONDITION, f"{output!r} holds a line's COLOUR, not a value; a scan reads the "
                                                    "line it colours")
        raise ScanConditionRefused(G_NOT_FOUND, f"this indicator has no output {output!r} (its outputs: "
                                                f"{', '.join(keys) or 'none'})")
    if not isinstance(test, Mapping):
        raise ScanConditionRefused(G_CONDITION, "a scan condition needs a rule: level, signal, cross or state")
    kind = test.get("kind")
    if kind == KIND_LEVEL:
        cond, thr = test.get("condition"), test.get("threshold")
        if cond not in LEVEL_CONDITIONS:
            raise ScanConditionRefused(G_CONDITION, f"{cond!r} is not a level rule ({', '.join(LEVEL_CONDITIONS)})")
        if not _finite(thr):
            raise ScanConditionRefused(G_CONDITION, "a level rule needs a number to compare with")
        if is_truth_output(definition, output) and policy.dead_on_truth_domain(cond, float(thr)):
            raise ScanConditionRefused(G_CONDITION, f"{output!r} is a yes/no (1 or 0 on every bar), so {cond} "
                                                    f"{thr} can never be true. Use a signal rule: is true, becomes "
                                                    "true or becomes false.")
        return {"kind": KIND_LEVEL, "condition": cond, "threshold": float(thr)}
    if kind == KIND_SIGNAL:
        name = test.get("policy")
        try:
            policy.compile_policy(name)
        except policy.PolicyRefused as exc:
            raise ScanConditionRefused(G_CONDITION, str(exc)) from exc
        if is_truth_output(definition, output) is False:
            raise ScanConditionRefused(G_CONDITION, f"[{R_NUMERIC}] {policy.NUMERIC_SENTENCE}")
        return {"kind": KIND_SIGNAL, "policy": name}
    if kind == KIND_CROSS:
        cond, other = test.get("condition"), test.get("other")
        if cond not in LEVEL_CONDITIONS:
            raise ScanConditionRefused(G_CONDITION, f"{cond!r} is not a rule between two lines "
                                                    f"({', '.join(LEVEL_CONDITIONS)})")
        if other not in keys or other == output:
            raise ScanConditionRefused(G_CONDITION, f"{other!r} is not another output of this indicator "
                                                    f"(its outputs: {', '.join(keys)})")
        return {"kind": KIND_CROSS, "condition": cond, "other": str(other)}
    if kind == KIND_STATE:
        eq, mode = test.get("equals"), test.get("mode", "is")
        if not _finite(eq) or float(eq) != int(eq):
            raise ScanConditionRefused(G_CONDITION, "a state rule names a whole-number state (1, 0, -1 ...)")
        if mode not in STATE_MODES:
            raise ScanConditionRefused(G_CONDITION, f"{mode!r} is not a state rule ({', '.join(STATE_MODES)})")
        return {"kind": KIND_STATE, "equals": float(eq), "mode": mode}
    raise ScanConditionRefused(G_CONDITION, f"{kind!r} is not a scan rule ({', '.join(KINDS)})")


def outputs_read(output: str, test: Mapping[str, Any]) -> List[str]:
    return [output, test["other"]] if test.get("kind") == KIND_CROSS else [output]


def describe(name: str, output_label: str, test: Mapping[str, Any]) -> str:
    """The rule in words, for a list's title."""
    k = test["kind"]
    words = {"above": "above", "below": "below", "cross_above": "crosses above", "cross_below": "crosses below"}
    if k == KIND_LEVEL:
        return f"{name}: {output_label} {words[test['condition']]} {test['threshold']:g}"
    if k == KIND_SIGNAL:
        return f"{name}: {output_label} {test['policy'].replace('_', ' ')}"
    if k == KIND_CROSS:
        return f"{name}: {output_label} {words[test['condition']]} {test['other']}"
    return f"{name}: {output_label} {test['mode']} state {test['equals']:g}"


def settings_signature(params: Optional[Mapping[str, Any]]) -> str:
    text = json.dumps(dict(params or {}), sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


# ─── the judgement on one bar ────────────────────────────────────────────────

def _cmp(condition: str, a: Optional[float], b: Optional[float], pa: Optional[float], pb: Optional[float]) -> bool:
    """``check_condition`` between two lines: ``a`` against ``b`` on this bar, ``pa`` against ``pb`` on the bar
    before. Crossing above: at or below on the bar before, strictly above now (the alert rule, line for line)."""
    if a is None or b is None:
        return False
    if condition == "above":
        return a > b
    if condition == "below":
        return a < b
    if pa is None or pb is None:
        return False
    if condition == "cross_above":
        return pa <= pb and a > b
    if condition == "cross_below":
        return pa >= pb and a < b
    return False


def discrete(column: Sequence[Optional[float]]) -> bool:
    seen = set()
    for v in column:
        if v is None:
            continue
        if not float(v).is_integer():
            return False
        seen.add(v)
        if len(seen) > STATE_MAX_DISTINCT:
            return False
    return bool(seen)


def zero_one(column: Sequence[Optional[float]]) -> bool:
    return all(v is None or v in (0, 1) for v in column)


def judge_at(test: Mapping[str, Any], cols: Mapping[str, Sequence[Optional[float]]], output: str,
             drawn: Optional[str], i: int) -> dict:
    """The rule on bar ``i`` of ``cols`` (the columns of the outputs it reads): hit / miss / refused by name."""
    from api.services import alert_trigger_policy as policy
    from api.services import alert_user_series as aus
    from api.services.alert_conditions import check_condition
    s = cols[output]
    cur = s[i] if 0 <= i < len(s) else None
    prev = s[i - 1] if i >= 1 else None
    k = test["kind"]
    if k == KIND_SIGNAL:
        raw = cur                       # the value the chart draws the mark at (a price, 1, an arrow's sign)
        if drawn:
            s = aus.signal_column(drawn, s)
            cur, prev = s[i], (s[i - 1] if i >= 1 else None)
        elif not zero_one(s):
            return refused(R_NUMERIC, "this output holds numbers, not a yes/no, on this symbol; a signal rule would "
                                      "read it as true wherever it is above 0.5")
        if cur is None:
            return refused(R_NO_VALUE, "no value on the newest closed bar")
        condition, threshold = policy.compile_policy(test["policy"])
        return {"state": HIT if check_condition(condition, cur, prev, threshold) else MISS, "value": raw}
    if cur is None:
        return refused(R_NO_VALUE, "no value on the newest closed bar")
    if k == KIND_LEVEL:
        return {"state": HIT if check_condition(test["condition"], cur, prev, test["threshold"]) else MISS,
                "value": cur}
    if k == KIND_CROSS:
        o = cols[test["other"]]
        b = o[i] if i < len(o) else None
        if b is None:
            return refused(R_NO_VALUE, f"{test['other']!r} has no value on the newest closed bar")
        pb = o[i - 1] if i >= 1 else None
        return {"state": HIT if _cmp(test["condition"], cur, b, prev, pb) else MISS, "value": cur, "other": b}
    # state
    if not discrete(s):
        return refused(R_NOT_DISCRETE, "this output is not a few whole-number states on this symbol (it holds "
                                       "fractions or many values), so a state cannot be read from it")
    eq, mode = test["equals"], test["mode"]
    if mode == "is":
        hit = cur == eq
    elif mode == "enters":
        hit = cur == eq and prev is not None and prev != eq
    else:
        hit = prev == eq and cur != eq
    return {"state": HIT if hit else MISS, "value": cur}


# ─── one symbol, computed once per (version, settings, symbol, newest bar) ───

_CACHE: "OrderedDict[tuple, Any]" = OrderedDict()
_CACHE_LOCK = threading.Lock()
_STATS = {"hits": 0, "misses": 0}


def _bars_key(bars: Sequence[Mapping[str, Any]]) -> tuple:
    """Every bar, every field: a digest over the whole window, so a revised OLDER bar (a split adjustment, a vendor
    correction) is a new key, never a cached column computed on the bars it replaced."""
    h = hashlib.blake2b(digest_size=16)
    for b in bars:
        h.update(repr((b.get("t"), b.get("o"), b.get("h"), b.get("l"), b.get("c"), b.get("v"))).encode())
    return (len(bars), h.hexdigest())


def cache_clear() -> None:
    with _CACHE_LOCK:
        _CACHE.clear()
        _STATS.update(hits=0, misses=0)


def cache_stats() -> dict:
    with _CACHE_LOCK:
        return {"entries": len(_CACHE), **_STATS}


def may_read_data(definition: Mapping[str, Any]) -> bool:
    """Could an output of this definition read something that is not its own bars? A script that declares data; a
    formula with a ``sym`` node (a data id or another symbol: this errs towards yes, which only shortens a hold)."""
    compute = (definition or {}).get("compute") or {}
    if compute.get("kind") == "script":
        # (2026-12-28) and another symbol or a higher timeframe, declared or chosen by a setting
        return bool(compute.get("data") or compute.get("symbols") or compute.get("timeframes")
                    or any(isinstance(x, Mapping) and x.get("scriptRead") for x in (definition or {}).get("inputs") or []))

    def walk(node: Any) -> bool:
        if isinstance(node, Mapping):
            return node.get("type") == "sym" or any(walk(v) for v in node.values())
        return isinstance(node, (list, tuple)) and any(walk(v) for v in node)
    return walk(compute.get("ast"))


def columns_on(row: Mapping[str, Any], outputs: Sequence[str], sym: str, bars: List[Mapping[str, Any]], *,
               params: Optional[Mapping[str, Any]] = None, tf: str = TF, data_reads: bool = False,
               now: Optional[float] = None) -> tuple:
    """``({output: column}, {output: why not})`` on ``bars``, through the cache. ``NotComputable`` propagates.

    The cache holds the whole computed column only while the key holds: the definition's version, the settings, the
    symbol and the bars (their count, first time and the newest bar's every field: a revised bar is a new key).

    ``data_reads`` (2026-12-28): compute the outputs that read UCT data, another symbol or a higher timeframe
    (``definition_recheck.compute_columns``: its ``data_reads`` and ``other_reads``, one switch here). Such
    a column is held for ``DATA_READ_TTL_S`` at most, and never shares an entry with a caller that left it off (that
    caller's answer for the same output is a refusal)."""
    from api.services import definition_recheck as dr
    key = (str(row.get("user_id")), str(row.get("def_id")), row.get("version"), tuple(sorted(outputs)),
           settings_signature(params), sym, tf, _bars_key(bars))
    if data_reads:
        held = int((time.time() if now is None else now) // DATA_READ_TTL_S) \
            if may_read_data(row.get("definition") or {}) else 0
        key = key + ("data", held)
    with _CACHE_LOCK:
        packed = _CACHE.get(key)
        if packed is not None:
            _CACHE.move_to_end(key)
            _STATS["hits"] += 1
    if packed is not None:
        return _unpack(packed)
    with _CACHE_LOCK:
        _STATS["misses"] += 1
    more = {"data_reads": True, "other_reads": True} if data_reads else {}
    more["name_blanks"] = True               # (2026-12-28) a blank column says why, in a table of any size
    more["own_frames"] = True                # (2026-12-29) and a program's own weeks and months are computed in one of any size
    if params:
        got = dr.compute_columns(row, bars, sym, tf, params=params, outputs=list(outputs), **more)
    else:
        got = dr.compute_columns(row, bars, sym, tf, outputs=list(outputs), **more)
    # ⭐⭐ (2026-12-28, seen on production) an answer that says its figures are still being gathered is not held: the
    # next ask may have them, and holding it showed a blank for the whole of the hold
    if dr.passing(got[1]):
        return got
    with _CACHE_LOCK:
        _CACHE[key] = _pack(got)
        while len(_CACHE) > CACHE_MAX:
            _CACHE.popitem(last=False)
    return got


def _pack(got: tuple) -> tuple:
    cols, skipped = got
    return ({k: array("d", (math.nan if v is None else float(v) for v in col)) for k, col in cols.items()},
            dict(skipped))


def _unpack(packed: tuple) -> tuple:
    cols, skipped = packed
    return ({k: [None if math.isnan(v) else v for v in col] for k, col in cols.items()}, dict(skipped))


def _skip_refusal(why: str) -> dict:
    """The lane's reason, in a scan's words. A read outside the row's own bars is named only where the run did not
    compute it: a run over more than ``indicator_columns.DATA_READ_SYMBOLS`` symbols (2026-12-28: a smaller run
    computes UCT data, another symbol and a higher timeframe, so none of these sentences is reached there)."""
    import re
    from api.services import definition_recheck as dr
    from api.services import indicator_columns as ic
    if dr.short_history(why):
        return refused(R_NO_VALUE, why)
    other = re.search(r"reads another symbol \(([^)]*)\)", why)
    if other:
        return refused(R_ANOTHER_SYMBOL, f"it reads another symbol ({other.group(1)}); a scan over more than "
                                         f"{ic.DATA_READ_SYMBOLS} symbols computes each row on its own bars only")
    if "cannot pin to last night's window" in why or "reads UCT data" in why:
        return refused(R_NOT_COMPUTABLE, "it reads another series (a higher timeframe, another symbol or UCT data) "
                                         "a scan does not hold bar for bar yet: " + why.split(", whose")[0])
    return refused(R_NOT_COMPUTABLE, why)


def bars_wanted(row: Mapping[str, Any], output: str, sym: str, tf: str = TF) -> int:
    """How many bars one output reads at ``tf``: the alert lane's own derivation (``bars_needed_for_alert``), so a
    scan reads the window an alert on the same output reads."""
    from api.services import indicator_alert_evaluator as ev
    return ev.bars_needed_for_alert({"indicator": f"{row.get('def_id')}.{output}", "user_id": row.get("user_id"),
                                     "def_version": row.get("version"), "sym": sym, "tf": tf})


def judge_symbol(row: Mapping[str, Any], output: str, test: Mapping[str, Any], sym: str, *, now: float,
                 reader: Callable, params: Optional[Mapping[str, Any]] = None, want: Optional[int] = None,
                 tf: str = TF, data_reads: bool = False) -> dict:
    """One symbol's answer on its newest CLOSED bar (``indicator_columns.closed_bars``, H10's late rule).

    ``data_reads`` (2026-12-28): judge an output that reads UCT data (``columns_on``); a run over at most
    ``indicator_columns.DATA_READ_SYMBOLS`` symbols and a small table's condition column ask for it."""
    from api.services import definition_recheck as dr
    from api.services import indicator_columns as ic
    from api.services import alert_user_series as aus
    if want is None:
        want = bars_wanted(row, output, sym, tf)
    if tf == ic.TF:
        closed = ic.closed_bars(sym, want, now, reader)
    else:
        closed = dr.closed_only(list(reader(sym, tf, int(want)) or []), tf, now, sym)
    if not closed:
        return refused(R_NO_BARS, f"this server holds no closed bars for {sym}")
    day = ic._iso(closed[-1].get("t")) or closed[-1].get("t")
    if tf == ic.TF:
        late = ic.late_sentence(closed, now)
        if late:
            return refused(R_DATA_LATE, late, t=day)
    reads = outputs_read(output, test)
    try:
        more = {"data_reads": True, "now": now} if data_reads else {}
        cols, skipped = columns_on(row, reads, sym, closed, params=params, tf=tf, **more)
    except dr.NotComputable as exc:
        return dict(_skip_refusal(exc.sentence), t=day)
    for o in reads:
        if o not in cols:
            return dict(_skip_refusal(skipped.get(o) or "the server lane did not compute it"), t=day)
    drawn = aus.drawn_signal(row.get("definition") or {}, output)
    out = judge_at(test, cols, output, drawn, len(closed) - 1)
    out["t"] = day
    return out


# ─── a run over a universe ───────────────────────────────────────────────────

def admit(row: Optional[Mapping[str, Any]], output: str, test: Any) -> dict:
    """The whole-run gates, in cost order: the flag, the definition, the rule, the lane's own admission (a withheld
    engine version, a lane that refuses the document). Returns the normalised rule; RAISES ``ScanConditionRefused``."""
    if not enabled():
        raise ScanConditionRefused(G_OFF, "indicator scans are switched off on this server")
    if row is None:
        raise ScanConditionRefused(G_NOT_FOUND, "this indicator is not one of your saved indicators (it may have "
                                                "been deleted)")
    definition = row.get("definition") or {}
    parsed = parse_test(definition, output, test)
    from api.services import alert_user_series as aus
    from api.services import user_definitions
    why = user_definitions.engine_withheld_reason(row)
    if why:
        raise ScanConditionRefused(G_NOT_COMPUTABLE, f"today's engine withholds this version ({why})")
    try:
        aus._gate_lane(row)
    except aus.AdmissionRefused as exc:
        raise ScanConditionRefused(G_NOT_COMPUTABLE, str(exc)) from exc
    return parsed


def _assert_closes(universe: int, answered: int, refused_n: int, not_reached: int) -> None:
    if answered + refused_n + not_reached != universe:
        raise AssertionError(f"indicator scan coverage does not close: {answered} answered + {refused_n} refused + "
                             f"{not_reached} not reached != {universe} symbols")


def run(row: Mapping[str, Any], output: str, test: Any, symbols: Sequence[str], *, now: Optional[float] = None,
        reader: Optional[Callable] = None, params: Optional[Mapping[str, Any]] = None,
        budget_s: float = ON_DEMAND_BUDGET_S, clock: Callable[[], float] = time.monotonic,
        pause: Callable[[float], None] = time.sleep, tf: str = TF) -> dict:
    """The rule over ``symbols``: ``{rule, hits, results, coverage}``. ``coverage`` always closes:
    ``answered + refused + not_reached == universe``; a symbol the budget did not reach is named, never a "no"."""
    from api.services import indicator_columns as ic
    parsed = admit(row, output, test)
    now = time.time() if now is None else now
    reader = reader or ic._read_bars
    syms = list(dict.fromkeys(str(s).strip().upper() for s in symbols if str(s).strip()))
    # (2026-12-28) a run over a small list judges an output that reads UCT data, as a small table's column computes it
    # (`indicator_columns`, same bound, same reason); a larger universe still names it on every symbol
    data_reads = len(syms) <= ic.DATA_READ_SYMBOLS
    started = clock()
    want = bars_wanted(row, output, syms[0], tf) if syms else 0
    results: Dict[str, dict] = {}
    reached = 0
    for n, sym in enumerate(syms):
        if clock() - started > budget_s:
            break
        try:
            results[sym] = judge_symbol(row, output, parsed, sym, now=now, reader=reader, params=params, want=want,
                                        tf=tf, data_reads=data_reads)
        except Exception as exc:  # noqa: BLE001 -- one symbol's failure is named on that symbol, never a quiet "no"
            results[sym] = refused(R_NOT_COMPUTABLE, f"{type(exc).__name__}: {exc}"[:300])
        reached += 1
        if (n + 1) % BATCH == 0:
            pause(BATCH_PAUSE_S)
    for sym in syms[reached:]:
        results[sym] = refused(R_NOT_REACHED, f"the run's {budget_s:g} s budget ended before {sym} was reached")
    hits = [s for s in syms if results[s]["state"] == HIT]
    answered = sum(1 for r in results.values() if r["state"] in (HIT, MISS))
    not_reached = len(syms) - reached
    by_reason: Dict[str, int] = {}
    for r in results.values():
        if r["state"] == REFUSED:
            by_reason[r["reason"]] = by_reason.get(r["reason"], 0) + 1
    refused_n = sum(by_reason.values()) - (by_reason.get(R_NOT_REACHED, 0))
    _assert_closes(len(syms), answered, refused_n, not_reached)
    return {"rule": parsed, "output": output, "def_id": row.get("def_id"), "version": row.get("version"),
            "settings": dict(params or {}), "hits": hits, "results": results,
            "coverage": {"universe": len(syms), "answered": answered, "hits": len(hits), "refused": refused_n,
                         "not_reached": not_reached, "by_reason": by_reason,
                         "seconds": round(clock() - started, 3)}}


# ─── ⭐ (2026-12-12, plan item 4 follow-up) SEVERAL CONDITIONS, ONE ANSWER PER SYMBOL ───────────────────────────────
# A saved scan may hold several conditions on one indicator at one set of settings, joined by AND or OR. Each condition
# is its own `run` (the same engine, the same decider, the same per-symbol cache, so the indicator is computed once per
# symbol); this joins their answers per symbol with THREE-VALUED logic, so a refusal is never read as a "no":
#   AND: any miss -> miss; else any refusal -> refused (the first one, named); else hit.
#   OR:  any hit  -> hit;  else any refusal -> refused (the first one, named); else miss.
# The browser's builder joins on-demand runs by the same rule (`app/src/pages/screener/indicatorScan/scanConditions.js`).

OP_AND, OP_OR = "and", "or"
OPS = (OP_AND, OP_OR)
#: conditions per saved scan: each is a run over the universe inside the night's budget
MAX_CONDITIONS = 4


def combine(runs: Sequence[Mapping[str, Any]], op: str, symbols: Sequence[str]) -> dict:
    """The conditions' ``run`` results joined per symbol: ``run``'s own shape (``hits``, ``results``, a coverage that
    closes), each symbol's ``value`` the first condition's and ``values`` every condition's, a refusal carrying the
    condition (``cond``, 0-based) that decided it."""
    if op not in OPS:
        raise ValueError(f"{op!r} is not a way to join conditions ({', '.join(OPS)})")
    syms = list(dict.fromkeys(str(s).strip().upper() for s in symbols if str(s).strip()))
    results: Dict[str, dict] = {}
    for sym in syms:
        answers = [(r.get("results") or {}).get(sym) or refused(R_NOT_REACHED, "this condition did not answer for "
                                                                               f"{sym}") for r in runs]
        states = [a["state"] for a in answers]
        refusals = [(i, a) for i, a in enumerate(answers) if a["state"] not in (HIT, MISS)]
        if op == OP_OR:
            verdict = HIT if HIT in states else (REFUSED if refusals else MISS)
        else:
            verdict = MISS if MISS in states else (REFUSED if refusals else HIT)
        if verdict == REFUSED:
            i, a = refusals[0]
            results[sym] = refused(a.get("reason") or R_NOT_COMPUTABLE, a.get("why") or "", cond=i,
                                   **({"t": a["t"]} if a.get("t") else {}))
            continue
        t = next((a.get("t") for a in answers if a.get("t")), None)
        values = [a.get("value") if a["state"] in (HIT, MISS) and _finite(a.get("value")) else None for a in answers]
        results[sym] = {"state": verdict, "value": values[0], "values": values, **({"t": t} if t else {})}
    hits = [s for s in syms if results[s]["state"] == HIT]
    answered = sum(1 for r in results.values() if r["state"] in (HIT, MISS))
    by_reason: Dict[str, int] = {}
    for r in results.values():
        if r["state"] == REFUSED:
            by_reason[r["reason"]] = by_reason.get(r["reason"], 0) + 1
    not_reached = by_reason.get(R_NOT_REACHED, 0)
    refused_n = sum(by_reason.values()) - not_reached
    _assert_closes(len(syms), answered, refused_n, not_reached)
    first = runs[0] if runs else {}
    return {"rule": [r.get("rule") for r in runs], "op": op, "output": first.get("output"),
            "def_id": first.get("def_id"), "version": first.get("version"), "settings": first.get("settings") or {},
            "hits": hits, "results": results,
            "coverage": {"universe": len(syms), "answered": answered, "hits": len(hits), "refused": refused_n,
                         "not_reached": not_reached, "by_reason": by_reason,
                         "seconds": round(sum(float((r.get("coverage") or {}).get("seconds") or 0) for r in runs), 3)}}
