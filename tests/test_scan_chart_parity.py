"""⭐⭐ A SCAN ANSWERS WHAT THE CHART SHOWS, BAR FOR BAR (2026-12-12, plan item 4).

For each kind of member indicator (a formula, a JavaScript indicator, a JavaScript indicator at the member's moved
settings, a pasted Pine script run by the Pine engine), this runs the CHART'S OWN PROGRAM in node (the alert parity
harness's driver, `tests/test_alert_chart_parity.py::run_chart`: `ast/interpret.js`, the JavaScript lane's sandbox,
`alertMarks.js::chartSignalBars` for a level or a signal) over each sampled symbol's whole series, and the SCAN LANE
(`api/services/indicator_scan.run`) as of each of that symbol's newest ``TAIL`` bars: the store answers the bars up to
and including the next (forming) bar, and the clock stands one second after the judged bar closed, so the scan must
judge THAT bar, never the forming one. On every (kind, symbol, rule, bar):

  * the scan says HIT exactly where the chart shows the signal / where the chart's own lines meet the rule;
  * the value the scan read equals the chart's value on that bar (``REL_TOL``);
  * a refusal only where the chart has no value either (warm-up, na).

THE SAMPLE. Daily symbols: ``SPY`` (`spy_daily`), ``GAPD`` (`gap_daily`), and three intraday tapes laid on SPY's own
sessions as daily bars (``NVDX`` `nvda_5m_extended`, ``HVOL`` `high_vol_5m`, ``THIN`` `thin_illiquid_5m`): five
price shapes (a trend, gaps, a 5-minute drift, a high-volatility run, an illiquid tape). The Pine engine case runs on
the one tape the Pine fixture holds (`tests/fixtures/alerts/runtime_parity.json`, committed by the chart's own run,
`alertRuntimeParity.test.js`) at its own 5-minute timeframe, through the fake service that answers what the runtime
computes on the bars it is sent.

`test_print_the_scan_parity_report` prints the numbers (`pytest -s`).
"""
from __future__ import annotations

import json
import math

import pytest

from tests.test_alert_chart_parity import (  # noqa: F401 -- fixtures are imported for pytest to find
    SCRIPT_DEF, SCRIPT_SOURCE, SETTINGS_DEF, SETTINGS_INPUTS, SETTINGS_PARAMS, SETTINGS_SOURCE, USER, _levels,
    _script_lane_or_skip, ar, defs_db, formula_definition, run_chart, runtime_world)
from api.services import alert_trigger_policy as policy
from api.services import alert_user_series as aus
from api.services import indicator_alert_evaluator as ev
from api.services import indicator_scan as isc
from api.services import user_definitions as ud
from tests._p0_legacy_rows import save_legacy

#: the newest bars of each symbol the scan is run as of (each one a separate scan, its own clock)
TAIL = 40
REL_TOL = 1e-9
TAPES = {"NVDX": "nvda_5m_extended", "HVOL": "high_vol_5m", "THIN": "thin_illiquid_5m"}


# ─── the sample ──────────────────────────────────────────────────────────────

@pytest.fixture(scope="module")
def sample():
    spy = ar.load_fixture("spy_daily")["bars"]
    days = [b["t"] for b in spy]
    out = {"SPY": spy, "GAPD": ar.load_fixture("gap_daily")["bars"]}
    for sym, name in TAPES.items():
        tape = ar.load_fixture(name)["bars"][-len(days):]
        out[sym] = [dict(b, t=d) for b, d in zip(tape, days[-len(tape):])]
    return out


class AsOf:
    """The bar store as of bar ``i``: the bars up to ``i`` and the forming one after it, the newest ``want``."""

    def __init__(self, bars_by_sym: dict, i_by_sym: dict):
        self.bars, self.i = bars_by_sym, i_by_sym

    def __call__(self, sym: str, tf: str, want: int) -> list:
        bars = self.bars[sym][:self.i[sym] + 2]
        return bars[-int(want):]


# ─── the rules each kind is asked ────────────────────────────────────────────

def level_rules(output: str, column: list, extra=()) -> list:
    return [{"kind": "level", "condition": c, "threshold": thr}
            for c in isc.LEVEL_CONDITIONS for thr in _levels(column, extra)]


def signal_rules() -> list:
    return [{"kind": "signal", "policy": p} for p in policy.POLICIES]


def chart_rule(test: dict, marker: bool) -> dict:
    if test["kind"] == "signal":
        return {"kind": "event" if marker else "condition", "policy": test["policy"]}
    return {"kind": "level", "condition": test["condition"], "threshold": test["threshold"]}


def chart_cross(cond: str, a: list, b: list) -> list:
    """The rule between the chart's two lines, read off the chart's own columns."""
    out = []
    for i in range(len(a)):
        if a[i] is None or b[i] is None:
            continue
        pa, pb = (a[i - 1], b[i - 1]) if i else (None, None)
        if cond == "above" and a[i] > b[i] or cond == "below" and a[i] < b[i]:
            out.append(i)
        elif pa is not None and pb is not None and (
                cond == "cross_above" and pa <= pb and a[i] > b[i] or cond == "cross_below" and pa >= pb and a[i] < b[i]):
            out.append(i)
    return out


def chart_state(eq: float, mode: str, s: list) -> list:
    out = []
    for i, v in enumerate(s):
        p = s[i - 1] if i else None
        if v is None:
            continue
        if mode == "is" and v == eq or mode == "enters" and v == eq and p is not None and p != eq \
                or mode == "leaves" and p == eq and v != eq:
            out.append(i)
    return out


# ─── the comparison ──────────────────────────────────────────────────────────

class Tally:
    def __init__(self):
        self.rows = []

    def add(self, kind, sym, rule, bar, chart_fire, chart_value, got):
        state = got["state"]
        bad = None
        if state == isc.HIT and not chart_fire:
            bad = "scan hit, chart shows nothing"
        elif state == isc.MISS and chart_fire:
            bad = "chart shows it, scan said no"
        elif state == isc.REFUSED:
            if chart_fire:
                bad = f"chart shows it, scan refused ({got['reason']}: {got['why']})"
            elif chart_value is not None and got["reason"] not in (isc.R_NUMERIC, isc.R_NOT_DISCRETE):
                bad = f"scan refused where the chart has a value ({got['reason']}: {got['why']})"
        if bad is None and state != isc.REFUSED and chart_value is not None and _finite(got.get("value")):
            if not math.isclose(got["value"], chart_value, rel_tol=REL_TOL, abs_tol=1e-12):
                bad = f"value {got['value']!r} != chart {chart_value!r}"
        self.rows.append({"kind": kind, "sym": sym, "rule": json.dumps(rule, sort_keys=True), "bar": bar,
                          "chart": bool(chart_fire), "state": state, "bad": bad})

    def bad(self):
        return [r for r in self.rows if r["bad"]]

    def summary(self) -> dict:
        by: dict = {}
        for r in self.rows:
            s = by.setdefault(r["kind"], {"symbols": set(), "rules": set(), "comparisons": 0, "equal": 0,
                                          "chart_signals": 0, "scan_hits": 0, "refused": 0})
            s["symbols"].add(r["sym"])
            s["rules"].add(r["rule"])
            s["comparisons"] += 1
            s["equal"] += int(not r["bad"])
            s["chart_signals"] += int(r["chart"])
            s["scan_hits"] += int(r["state"] == isc.HIT)
            s["refused"] += int(r["state"] == isc.REFUSED)
        return {k: {**v, "symbols": len(v["symbols"]), "rules": len(v["rules"])} for k, v in sorted(by.items())}


def _finite(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def explain(t: Tally, limit=12) -> str:
    return "\n".join(f"{r['kind']} {r['sym']} bar {r['bar']} {r['rule']}: {r['bad']}" for r in t.bad()[:limit])


def scan_bars(tally: Tally, kind: str, row: dict, sample: dict, cases: list, params=None, tf="D", tail=TAIL):
    """``cases``: ``[(output, test, {sym: chart fire bars}, {sym: chart value column})]``: every case as of each of
    each symbol's newest ``tail`` bars."""
    for sym, bars in sample.items():
        n = len(bars)
        for i in range(max(1, n - tail), n):
            reader = AsOf(sample, {sym: i})
            now = ev.bar_close_epoch(bars[i]["t"], tf) + 1
            for output, test, fires, values in cases:
                got = isc.run(row, output, test, [sym], now=now, reader=reader, params=params, tf=tf,
                              pause=lambda s: None)["results"][sym]
                tally.add(kind, sym, test, i, i in set(fires[sym]), values[sym][i], got)


# ─── the kinds ───────────────────────────────────────────────────────────────

def chart_columns(kind: str, sample: dict, definition=None, script=None, rules_for=None) -> dict:
    """``{sym: chart output}`` for each symbol (columns, the definition the chart derived, and the fire bars of
    ``rules_for(sym, columns)``'s rules: ``[{id, column, rule}]``)."""
    out = {}
    for sym, bars in sample.items():
        case = {"id": "c", "kind": kind, "tf": "D", "rules": []}
        if kind == "formula":
            case["definition"] = definition
        else:
            case.update(source=script["source"], defId=script["defId"], inputs=script.get("params") or {})
        first = run_chart([case], {"D": bars})["c"]
        if rules_for:
            case["rules"] = rules_for(sym, first["columns"])
            first = run_chart([case], {"D": bars})["c"]
        out[sym] = first
    return out


def formula_tally(sample: dict) -> Tally:
    tally = Tally()
    definition = formula_definition()
    save_legacy(USER, definition["id"], definition)
    row = ud.get(USER, definition["id"], None)
    stored = row["definition"]
    plan = {}

    def rules_for(sym, cols):
        rules = []
        tests = [("rsi", t) for t in level_rules("rsi", cols["rsi"], (70, 30, 50))] + \
                [("above", t) for t in signal_rules()]
        plan[sym] = tests
        for n, (o, t) in enumerate(tests):
            rules.append({"id": str(n), "column": o, "rule": chart_rule(t, marker=False)})
        return rules

    chart = chart_columns("formula", sample, definition=stored, rules_for=rules_for)
    for sym in sample:
        cases = []
        for n, (o, t) in enumerate(plan[sym]):
            cases.append((o, t, {sym: chart[sym]["fires"][str(n)]}, {sym: chart[sym]["columns"][o]}))
        scan_bars(tally, "formula", row, {sym: sample[sym]}, cases)
    return tally


def script_tally(sample: dict, script: dict, kind: str) -> Tally:
    tally = Tally()
    params = script.get("params") or {}
    bars0 = next(iter(sample.values()))
    first = run_chart([{"id": "d", "kind": "script", "tf": "D", "source": script["source"], "defId": script["defId"],
                        "rules": []}], {"D": bars0})["d"]
    definition = first["definition"]
    if script.get("inputs") is not None:
        definition["inputs"] = script["inputs"]
    aus.forget()
    save_legacy(USER, definition["id"], definition)
    row = ud.get(USER, definition["id"], None)
    stored = row["definition"]
    lines = [k for k in isc.output_keys(stored) if isc.is_truth_output(stored, k) is not True]
    marks = [k for k in isc.output_keys(stored) if isc.is_truth_output(stored, k) is True]
    plan = {}

    def rules_for(sym, cols):
        tests = []
        for o in lines:
            if o == "push":
                continue
            tests += [(o, t) for t in level_rules(o, cols[o])]
        for o in marks:
            tests += [(o, t) for t in signal_rules()]
        plan[sym] = tests
        return [{"id": str(n), "column": o, "rule": chart_rule(t, marker=True)} for n, (o, t) in enumerate(tests)]

    chart = chart_columns("script", sample, script=script, rules_for=rules_for)
    for sym in sample:
        cols = chart[sym]["columns"]
        cases = [(o, t, {sym: chart[sym]["fires"][str(n)]}, {sym: cols[o]}) for n, (o, t) in enumerate(plan[sym])]
        if "push" in cols:
            # a state output (-1 / 0 / 1) and a line crossing another line, read off the chart's own columns
            for eq in (1, -1):
                for mode in isc.STATE_MODES:
                    t = {"kind": "state", "equals": eq, "mode": mode}
                    cases.append(("push", t, {sym: chart_state(eq, mode, cols["push"])}, {sym: cols["push"]}))
        if len(lines) >= 2 and all(o in cols for o in lines[:2]) and "push" not in lines[:2]:
            a, b = lines[:2]
            for cond in isc.LEVEL_CONDITIONS:
                t = {"kind": "cross", "condition": cond, "other": b}
                cases.append((a, t, {sym: chart_cross(cond, cols[a], cols[b])}, {sym: cols[a]}))
        scan_bars(tally, kind, row, {sym: sample[sym]}, cases, params=params)
    return tally


#: a two-line script: the cross rule between two of the member's own lines, and a state output
CROSS_DEF = "u_00000000f004"
CROSS_SOURCE = (
    "indicator({ name: 'Two lines', pane: 'price', outputs: {\n"
    "  fast: { type: 'line' }, slow: { type: 'line' }, push: { type: 'line' },\n"
    "}, compute(bar) {\n"
    "  const f = bar.ta.ema('close', 9)\n"
    "  const s = bar.ta.sma('close', 21)\n"
    "  return { fast: f, slow: s, push: (f === null || s === null) ? null : (f > s ? 1 : (f < s ? -1 : 0)) }\n"
    "} })\n"
)


def pine_tally(doc: dict, bars: list, tail: int = 12) -> Tally:
    """The Pine engine at its fixture's own 5-minute timeframe: every level / signal the alert parity's fixture holds
    the chart's fire bars for, as of each of the newest ``tail`` bars."""
    tally = Tally()
    row = ud.get(USER, doc["defId"], None)
    stored = row["definition"]
    cases = []
    for key in isc.output_keys(stored):
        values = {"PINE": doc["columns"].get(key) or [None] * len(bars)}
        if isc.is_truth_output(stored, key):
            for p in policy.POLICIES:
                fires = doc["fires"].get(f"{key}|{p}")
                if fires is not None:
                    cases.append((key, {"kind": "signal", "policy": p}, {"PINE": fires}, values))
        else:
            for c in isc.LEVEL_CONDITIONS:
                for thr in (30, 50, 70):
                    fires = doc["fires"].get(f"{key}|{c}|{thr}")
                    if fires is not None:
                        cases.append((key, {"kind": "level", "condition": c, "threshold": float(thr)},
                                      {"PINE": fires}, values))
    assert cases, "the Pine fixture holds no fire bars to compare with"
    scan_bars(tally, "pine", row, {"PINE": bars}, cases, tf="5", tail=tail)
    return tally


# ─── the tests ───────────────────────────────────────────────────────────────

def test_a_formula_scan_answers_what_the_chart_shows(sample, defs_db):
    t = formula_tally(sample)
    s = t.summary()["formula"]
    assert s["symbols"] == 5 and s["comparisons"] >= 1000 and s["chart_signals"] >= 100, s
    assert not t.bad(), explain(t)


def test_a_javascript_scan_answers_what_the_chart_shows(sample, defs_db):
    _script_lane_or_skip()
    t = script_tally(sample, {"source": SCRIPT_SOURCE, "defId": SCRIPT_DEF}, "script")
    s = t.summary()["script"]
    assert s["symbols"] == 5 and s["comparisons"] >= 1000 and s["chart_signals"] >= 100, s
    assert not t.bad(), explain(t)


def test_two_lines_and_a_state_answer_what_the_chart_shows(sample, defs_db):
    _script_lane_or_skip()
    t = script_tally(sample, {"source": CROSS_SOURCE, "defId": CROSS_DEF}, "script:cross+state")
    s = t.summary()["script:cross+state"]
    assert s["symbols"] == 5 and s["chart_signals"] >= 100, s
    assert not t.bad(), explain(t)


def test_the_members_settings_reach_the_scan(sample, defs_db):
    """Every setting type moved off its default: the scan reads what the chart draws at THOSE settings. CONTROL: the
    chart at the defaults draws another line, so a scan that dropped the settings could not pass."""
    _script_lane_or_skip()
    spec = {"source": SETTINGS_SOURCE, "defId": SETTINGS_DEF, "params": SETTINGS_PARAMS, "inputs": SETTINGS_INPUTS}
    t = script_tally(sample, spec, "script+settings")
    s = t.summary()["script+settings"]
    assert s["symbols"] == 5 and s["chart_signals"] >= 50, s
    assert not t.bad(), explain(t)
    bars = sample["SPY"]
    at = run_chart([{"id": "a", "kind": "script", "tf": "D", "source": SETTINGS_SOURCE, "defId": SETTINGS_DEF,
                     "inputs": SETTINGS_PARAMS, "rules": []},
                    {"id": "d", "kind": "script", "tf": "D", "source": SETTINGS_SOURCE, "defId": SETTINGS_DEF,
                     "rules": []}], {"D": bars})
    assert at["a"]["columns"]["line"] != at["d"]["columns"]["line"]


def test_a_pine_engine_scan_answers_what_the_chart_shows(runtime_world):
    doc, bars = runtime_world
    t = pine_tally(doc, bars)
    s = t.summary()["pine"]
    assert s["rules"] >= 10 and s["chart_signals"] >= 5, s
    assert not t.bad(), explain(t)


def test_the_harness_can_fail(sample, defs_db):
    """CONTROL: a scan that read the bar before, or a level one tick off, is caught by the same comparison."""
    definition = formula_definition()
    save_legacy(USER, definition["id"], definition)
    row = ud.get(USER, definition["id"], None)
    bars = sample["SPY"]
    chart = run_chart([{"id": "c", "kind": "formula", "tf": "D", "definition": row["definition"],
                        "rules": [{"id": "x", "column": "rsi", "rule": {"kind": "level", "condition": "above",
                                                                         "threshold": 50.0}}]}], {"D": bars})["c"]
    fires, values = chart["fires"]["x"], chart["columns"]["rsi"]
    shifted = Tally()
    for i in range(len(bars) - TAIL, len(bars)):
        got = isc.run(row, "rsi", {"kind": "level", "condition": "above", "threshold": 50.0}, ["SPY"],
                      now=ev.bar_close_epoch(bars[i]["t"], "D") + 1, reader=AsOf({"SPY": bars}, {"SPY": i}),
                      pause=lambda s: None)["results"]["SPY"]
        shifted.add("control", "SPY", {}, i, (i - 1) in set(fires), values[i - 1], got)
    assert shifted.bad(), "a scan judged against the bar before still matched: the comparison cannot fail"


def test_a_number_is_never_read_as_a_signal(defs_db):
    definition = formula_definition()
    save_legacy(USER, definition["id"], definition)
    row = ud.get(USER, definition["id"], None)
    with pytest.raises(isc.ScanConditionRefused) as exc:
        isc.admit(row, "rsi", {"kind": "signal", "policy": "is_true"})
    assert exc.value.gate == isc.G_CONDITION and "numeric" in str(exc.value)
    with pytest.raises(isc.ScanConditionRefused) as exc:
        isc.admit(row, "above", {"kind": "level", "condition": "cross_above", "threshold": 1})
    assert exc.value.gate == isc.G_CONDITION
    with pytest.raises(isc.ScanConditionRefused) as exc:
        isc.admit(row, "nope", {"kind": "signal", "policy": "is_true"})
    assert exc.value.gate == isc.G_NOT_FOUND


def test_print_the_scan_parity_report(sample, defs_db, capsys):
    reports = {"formula": formula_tally(sample)}
    from api.services import script_server_lane as ssl
    if ssl.available():
        reports["script"] = script_tally(sample, {"source": SCRIPT_SOURCE, "defId": SCRIPT_DEF}, "script")
        reports["cross"] = script_tally(sample, {"source": CROSS_SOURCE, "defId": CROSS_DEF}, "script:cross+state")
        reports["settings"] = script_tally(sample, {"source": SETTINGS_SOURCE, "defId": SETTINGS_DEF,
                                                    "params": SETTINGS_PARAMS, "inputs": SETTINGS_INPUTS},
                                           "script+settings")
    summary = {}
    for t in reports.values():
        summary.update(t.summary())
    with capsys.disabled():
        print("\nSCAN CHART PARITY")
        print(json.dumps(summary, indent=1))


def test_print_the_pine_scan_parity_report(runtime_world, capsys):
    t = pine_tally(*runtime_world)
    with capsys.disabled():
        print("\nSCAN CHART PARITY (Pine engine)")
        print(json.dumps(t.summary(), indent=1))
