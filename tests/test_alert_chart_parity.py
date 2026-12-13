"""⭐⭐ ALERTS FIRE EXACTLY WHEN THE CHART SAYS — the chart-vs-server parity harness (2026-12-12, plan item 2).

For every alertable kind (a built-in, a formula, a JavaScript indicator) this runs the CHART'S OWN PROGRAM in node
(`indicators.js` for a built-in, `ast/interpret.js` for a formula, the JavaScript lane's sandbox `jsLane/jsRun.js` for a
script) and the SERVER'S ALERT LANE in Python on the SAME bars, then compares, bar for bar, where each alert option
fires against where the chart shows its signal (`engine/alertMarks.js::chartSignalBars`, the chart's rule, run in the
same node process). Daily (`spy_daily`, 400 bars) and intraday (`intraday5m`, 579 bars).

WHAT "THE SERVER FIRES ON BAR i" MEANS HERE. The closed lane judges bar ``i`` once it has closed, as
``check_condition(condition, series[i], series[i-1], threshold)`` on the column its value function computes
(`indicator_alert_evaluator._evaluate_one_closed`). The harness computes that column once over the whole window and
applies the same decider to every bar, AND it replays `_evaluate_one_closed` itself over the newest bars of every
case with the clock set just after bar ``i`` closed (bar ``i+1`` forming) and just before (bar ``i`` forming): the
replay must judge bar ``i`` (never the forming bar) and agree with the column. That is TradingView's "once per bar
close".

WHICH OPTIONS. Every option the panel OFFERS (`alert_catalog` for a built-in; `alert_user_series.user_catalog` for a
member's indicator). A level option is tried at three levels taken from the chart's own column (its 25th, 50th and
75th percentile, rounded to 2 decimals: the kind of number a member types) and at the conventional levels the
indicator declares. A yes/no or marker option is tried under each trigger policy.

AND WHAT MUST BE OFFERED. Every marker an indicator draws (a JavaScript `marker` / `arrow` output, a formula's yes/no
plot) must be offered as a SIGNAL (`output_type` events or condition), never only as a number to type a level for.

The numbers (options compared, fires compared, options that differ) are printed by `test_print_the_parity_report`
(`pytest -s`) so the before/after can be quoted.
"""
from __future__ import annotations

import json
import os
import statistics
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))

import alert_replay as ar                                          # noqa: E402
import ast_conformance as conf                                     # noqa: E402
from api.services import alert_series                              # noqa: E402
from api.services import alert_user_series as aus                  # noqa: E402
from api.services import indicator_alert_evaluator as ev           # noqa: E402
from api.services import user_definitions as ud                    # noqa: E402
from api.services.alert_conditions import check_condition          # noqa: E402
from api.services import alert_trigger_policy as policy            # noqa: E402
from tests._p0_legacy_rows import save_legacy                      # noqa: E402

USER = "user-parity"
SYM = "PRTY"
FIXTURES = {"D": "spy_daily", "5": "intraday5m"}
#: how many of the newest bars of each case the real evaluator is replayed over, clock and forming bar included
REPLAY_TAIL = 12

ENGINE = ROOT / "app" / "src" / "components" / "chart" / "engine"
ALERT_MARKS = ENGINE / "alertMarks.js"
INDICATORS = ROOT / "app" / "src" / "components" / "chart" / "indicators.js"
JS_RUN = ROOT / "app" / "src" / "components" / "chart" / "engine" / "jsLane" / "jsSandbox.js"
JS_DEF = ROOT / "app" / "src" / "components" / "chart" / "builder" / "authoring" / "jsScriptAnswer.js"


# ─── the chart side: ONE node process runs the chart's programs and the chart's rule ─────────────────────────────

_CHART_DRIVER = r"""
import { register } from 'node:module'
import { pathToFileURL } from 'node:url'
register('./jsonhook.mjs', import.meta.url)
// Vite resolves an extensionless relative import ('./parse'); node does not, so try '.js' (then '/index.js') first
const EXT_HOOK = `export async function resolve(spec, ctx, next) {
  if ((spec.startsWith('./') || spec.startsWith('../')) && !/\\.[a-z]+$/i.test(spec)) {
    for (const tail of ['.js', '.jsx', '/index.js']) { try { return await next(spec + tail, ctx) } catch {} }
  }
  return next(spec, ctx)
}`
register('data:text/javascript,' + encodeURIComponent(EXT_HOOK), import.meta.url)
let raw = ''
process.stdin.setEncoding('utf8')
for await (const chunk of process.stdin) raw += chunk
const P = JSON.parse(raw)
const marks = await import(pathToFileURL(P.paths.alertMarks).href)
const ind = await import(pathToFileURL(P.paths.indicators).href)
const interp = await import(pathToFileURL(P.paths.interpret).href)
const sem = await import(pathToFileURL(P.paths.semantics).href)
let Q = null, js = null, jsDef = null
const plain = (col) => Array.from(col || [], (v) => {
  const x = v !== null && typeof v === 'object' ? v.value : v
  return typeof x === 'number' && Number.isFinite(x) ? x : null
})
const out = {}
for (const c of P.cases) {
  const bars = P.bars[c.tf]
  const n = bars.length
  let columns = {}, definition = null, alerts = null
  if (c.kind === 'builtin') {
    const fn = ind[c.chart.fn]
    if (typeof fn !== 'function') throw new Error(`indicators.js has no ${c.chart.fn}`)
    let r = fn(bars, ...(c.chart.args || []))
    if (c.chart.field) r = r[c.chart.field]
    columns.value = plain(r)
    if (!r || !r.length) columns.value = new Array(n).fill(null)
    if (c.chart.operand) {
      let o = ind[c.chart.operand.fn](bars, ...(c.chart.operand.args || []))
      if (c.chart.operand.field) o = o[c.chart.operand.field]
      columns.operand = plain(o)
    }
    if (c.chart.close) columns.value = bars.map((b) => b.c)
  } else if (c.kind === 'formula') {
    // the stored document's own evaluation (`semanticsOptsFor`, what the chart's binder reads off the saved definition)
    const opts = sem.semanticsOptsFor(c.definition)
    for (const [key, tree] of Object.entries(c.definition.compute.trees)) columns[key] = plain(interp.interpret(tree, bars, {}, undefined, undefined, opts))
  } else if (c.kind === 'script') {
    if (!js) {
      js = await import(pathToFileURL(P.paths.jsRun).href)
      jsDef = await import(pathToFileURL(P.paths.jsDef).href)
      Q = await js.loadSandbox()
    }
    // the member's settings, every type, exactly as the chart hands its own run (`scriptColumns.js`)
    const r = js.runScript(Q, c.source, { bars, inputs: c.inputs || {} })
    for (const [k, v] of Object.entries(r.columns || {})) columns[k] = plain(v)
    definition = jsDef.definitionFromScript({ source: c.source }, r.meta, { id: c.defId })
    alerts = Object.keys(r.alerts || {}).map(Number).sort((a, b) => a - b)
  }
  const fires = {}
  for (const o of c.rules || []) {
    const col = columns[o.column]
    if (!col) { fires[o.id] = { error: `no column ${o.column}` }; continue }
    const rule = { ...o.rule }
    if (rule.operandColumn) rule.operand = columns[rule.operandColumn]
    fires[o.id] = marks.chartSignalBars(col, rule)
  }
  out[c.id] = { columns, definition, alerts, fires }
}
process.stdout.write(JSON.stringify({ ok: true, out }))
"""


def run_chart(cases: list, bars_by_tf: dict) -> dict:
    payload = {"paths": {"alertMarks": str(ALERT_MARKS), "indicators": str(INDICATORS),
                         "interpret": conf.JS_INTERPRET_PATH,
                         "semantics": str(ENGINE / "definitionSemantics.js"), "jsRun": str(JS_RUN), "jsDef": str(JS_DEF)},
               "bars": bars_by_tf, "cases": cases}
    return conf._node_run(_CHART_DRIVER, payload)["out"]


# ─── the cases ─────────────────────────────────────────────────────────────────────────────────────────────────

#: address -> the chart's own program for it (`nativeRegistry.NATIVE_COMPUTE`, the functions it calls, at the
#: server's declared defaults `alert_series.series_function(a).inputs`)
BUILTIN_CHART = {
    "rsi": {"fn": "computeRSI", "args": [14]},
    "macd": {"fn": "computeMACD", "args": [12, 26, 9], "field": "macd"},
    "macd.signal": {"fn": "computeMACD", "args": [12, 26, 9], "field": "signal"},
    "macd.histogram": {"fn": "computeMACD", "args": [12, 26, 9], "field": "histogram"},
    "stoch": {"fn": "computeStochastic", "args": [14, 3], "field": "k"},
    "stoch.d": {"fn": "computeStochastic", "args": [14, 3], "field": "d"},
    "williams_r": {"fn": "computeWilliamsR", "args": [14]},
    "cci": {"fn": "computeCCI", "args": [20]},
    "mfi": {"fn": "computeMFI", "args": [14]},
    "atr": {"fn": "computeATR", "args": [14]},
    "adx.adx": {"fn": "computeADX", "args": [14], "field": "adx"},
    "adx.plusDI": {"fn": "computeADX", "args": [14], "field": "plusDI"},
    "adx.minusDI": {"fn": "computeADX", "args": [14], "field": "minusDI"},
    "obv": {"fn": "computeOBV", "args": []},
    "donchian.upper": {"fn": "computeDonchian", "args": [20], "field": "upper"},
    "donchian.lower": {"fn": "computeDonchian", "args": [20], "field": "lower"},
    "ichimoku.tenkan": {"fn": "computeIchimoku", "args": [9, 26, 52], "field": "tenkan"},
    "ichimoku.kijun": {"fn": "computeIchimoku", "args": [9, 26, 52], "field": "kijun"},
    "close": {"fn": "computeATR", "args": [14], "close": True},
    # a price-vs-band rule reads the CLOSE against the band on the same bar
    "bb": {"fn": "computeATR", "args": [14], "close": True,
           "operands": {"touch_upper": {"fn": "computeBB", "args": [20, 2], "field": "upper"},
                        "touch_lower": {"fn": "computeBB", "args": [20, 2], "field": "lower"}}},
    "sar.priceCrossedSar": {"fn": "computeParabolicSAREvents", "args": [0.02, 0.2], "field": "priceCrossedSar"},
    "sar.trendFlipped": {"fn": "computeParabolicSAREvents", "args": [0.02, 0.2], "field": "trendFlipped"},
}
#: the conventional levels each bounded oscillator is read at, beside the three taken from the data
CONVENTIONAL = {"rsi": [70, 30, 50], "stoch": [80, 20], "stoch.d": [80, 20], "williams_r": [-20, -80],
                "cci": [100, -100, 0], "mfi": [80, 20], "adx.adx": [25, 20]}

RSI = {"type": "call", "name": "rsi", "args": [{"type": "series", "name": "close"}, {"type": "num", "value": 14}]}
SMA20 = {"type": "call", "name": "sma", "args": [{"type": "series", "name": "close"}, {"type": "num", "value": 20}]}
ABOVE = {"type": "op", "name": ">", "args": [{"type": "series", "name": "close"}, SMA20]}

FORMULA_DEF = "u_00000000f001"
SCRIPT_DEF = "u_00000000f002"

SCRIPT_SOURCE = (
    "indicator({ name: 'Parity', pane: 'own', outputs: {\n"
    "  osc: { type: 'line' },\n"
    "  up: { type: 'marker', position: 'below' },\n"
    "  dot: { type: 'marker', position: 'above' },\n"
    "  push: { type: 'arrow' },\n"
    "}, compute(bar) {\n"
    "  const r = bar.ta.rsi('close', 14)\n"
    "  const m = bar.ta.sma('close', 20)\n"
    "  if (r !== null && r > 65) bar.alert('hot ' + bar.close)\n"
    "  return { osc: r, up: m !== null && bar.close > m, dot: (r !== null && r < 40) ? bar.low : null,\n"
    "    push: m === null ? null : (bar.close > m ? 1 : (bar.close < m ? -1 : 0)) }\n"
    "} })\n"
)


#: ⭐⭐ (2026-12-12) EVERY SETTING TYPE REACHES THE ALERT: a program whose numbers move with a bool, an option, a source,
#: a number and a session setting, run on the chart and armed on the server with the member's NON-default values
SETTINGS_DEF = "u_00000000f003"
SETTINGS_SOURCE = (
    "indicator({ name: 'Settings', pane: 'own', inputs: {\n"
    "  len: { type: 'int', default: 14 }, fast: { type: 'bool', default: false },\n"
    "  avg: { type: 'select', default: 'SMA', options: ['SMA', 'EMA'] },\n"
    "  src: { type: 'source', default: 'close' }, hue: { type: 'color', default: '#26a69a' },\n"
    "  note: { type: 'text', default: 'x' }, rth: { type: 'session', default: '0930-1600' },\n"
    "}, outputs: { line: { type: 'line' }, hit: { type: 'marker', position: 'above' } }, compute(bar) {\n"
    "  const n = bar.input.fast ? Math.max(2, Math.round(bar.input.len / 2)) : bar.input.len\n"
    "  const m = bar.input.avg === 'EMA' ? bar.ta.ema(bar.input.src, n) : bar.ta.sma(bar.input.src, n)\n"
    "  const shift = bar.input.hue === '#26a69a' ? 0 : 1\n"
    "  const tag = bar.input.note === 'x' ? 0 : 0.5\n"
    "  const v = m === null ? null : m + shift + tag + (bar.input.rth === '0930-1600' ? 0 : 0.25)\n"
    "  return { line: v, hit: v !== null && bar.close > v }\n"
    "} })\n"
)
#: the settings as the panel stores them (`jsLane/inputSchema.js::storedInputOf`'s vocabulary)
SETTINGS_INPUTS = [
    {"key": "len", "label": "len", "type": "int", "default": 14, "min": 1, "max": 500},
    {"key": "fast", "label": "fast", "type": "bool", "default": False},
    {"key": "avg", "label": "avg", "type": "enum", "default": "SMA", "options": [["SMA", "SMA"], ["EMA", "EMA"]]},
    {"key": "src", "label": "src", "type": "enum", "default": "close",
     "options": [[s, s] for s in ("open", "high", "low", "close", "hl2", "hlc3", "ohlc4", "volume")]},
    {"key": "hue", "label": "hue", "type": "color", "default": "#26a69a"},
    {"key": "note", "label": "note", "type": "string", "default": "x", "maxLength": 64},
]
# (a `session` setting on a JavaScript document is refused by master's save door until the typed-settings build lands; its
# value path is railed in `tests/test_alert_drawn_signals.py::test_every_setting_type_reaches_the_script_run`)
#: every one moved off its default
SETTINGS_PARAMS = {"len": 30, "fast": True, "avg": "EMA", "src": "hl2", "hue": "#ff0000", "note": "y"}


def formula_definition() -> dict:
    trees = {"rsi": RSI, "above": ABOVE}
    return {
        "schemaVersion": 1, "id": FORMULA_DEF, "version": 1,
        "meta": {"name": "Parity formula", "shortName": "PF"},
        "compute": {"kind": "ast", "ast": RSI, "source": "rsi(close, 14)", "trees": trees,
                    "sources": {"rsi": "rsi(close, 14)", "above": "close > sma(close, 20)"},
                    "treesHash": ud.trees_hash(trees), "scanPlot": "rsi"},
        "placement": {"target": "pane"},
        "plots": [{"key": "rsi", "style": "line", "role": "primary"},
                  {"key": "above", "style": "markers", "marker": {"shape": "circle", "position": "belowBar"}},
                  {"key": "levels", "style": "hlines", "levels": [70, 30]}],
        "inputs": [],
    }


# ─── fixtures ─────────────────────────────────────────────────────────────────────────────────────────────────

@pytest.fixture(scope="module")
def bars_by_tf():
    return {tf: ar.load_fixture(name)["bars"] for tf, name in FIXTURES.items()}


@pytest.fixture
def defs_db(tmp_path, monkeypatch):
    path = tmp_path / "user_definitions.db"
    monkeypatch.setenv("USER_DEFINITIONS_DB_PATH", str(path))
    monkeypatch.setattr(ud, "_DB_PATH", str(path))
    ud._init_db()
    aus.forget()
    try:
        yield path
    finally:
        aus.forget()


def _script_lane_or_skip():
    from api.services import script_server_lane as ssl
    if ssl.available():
        return
    if os.environ.get("CI"):
        pytest.fail("the JavaScript lane's server half (quickjs) is missing on CI: the script cases would read green "
                    "by not running")
    pytest.skip("quickjs is not installed on this machine: the script cases run on CI (`tools/remote_tests.py`)")


# ─── the server side ─────────────────────────────────────────────────────────────────────────────────────────

def _levels(column: list, extra=()) -> list:
    vals = sorted(v for v in column if v is not None)
    if len(vals) < 8:
        return list(extra)
    q = statistics.quantiles(vals, n=4)
    out = []
    for v in [*extra, *q]:
        r = round(float(v), 2)
        if r not in out:
            out.append(r)
    return out


def closed_series(address: str, bars: list) -> list:
    """The column the closed lane judges for a built-in (`_evaluate_one_closed`: `alert_series.closed_column`).
    `replay` proves the real evaluator agrees with it on the newest bars."""
    return list(alert_series.closed_column(alert_series.series_function(address))(bars, {}))


def server_fires(series: list, condition: str, threshold, operand=None) -> list:
    """The closed lane's decision on every bar: `check_condition(series[i], series[i-1])` exactly as
    `_evaluate_one_closed` makes it (it needs bar i-1, so never on bar 0)."""
    out = []
    for i in range(1, len(series)):
        thr = operand[i] if operand is not None else threshold
        if operand is not None and thr is None:
            continue
        if series[i] is None:
            continue
        if check_condition(condition, series[i], series[i - 1], thr):
            out.append(i)
    return out


def replay(alert: dict, bars: list, tf: str, fires: list, *, tail: int = REPLAY_TAIL) -> list:
    """The REAL evaluator over the newest bars: clock just after bar i closed with bar i+1 forming, and just before
    (bar i forming, so bar i-1 is judged). Returns the disagreements with ``fires``."""
    bad = []
    fire_set = set(fires)
    n = len(bars)
    for i in range(max(2, n - tail - 1), n - 1):
        window = bars[:i + 2]
        close_i = ev.bar_close_epoch(bars[i]["t"], tf)
        _v, triggered, judged = ev._evaluate_one_closed(alert, window, now_epoch=close_i + 1)
        if judged != i or bool(triggered) != (i in fire_set):
            bad.append({"bar": i, "judged": judged, "triggered": triggered, "column_says": i in fire_set})
        _v, triggered, judged = ev._evaluate_one_closed(alert, window[:i + 1], now_epoch=close_i - 1)
        if judged != i - 1 or bool(triggered) != (i - 1 in fire_set):
            bad.append({"bar": i - 1, "forming": i, "judged": judged, "triggered": triggered,
                        "column_says": i - 1 in fire_set})
    return bad


class Report:
    def __init__(self):
        self.rows = []

    def add(self, kind, tf, option, chart, server, replay_bad=()):
        # bar 0 of a window has no bar before it, and the closed lane never judges it (`i < 1`): the newest closed
        # bar of a real alert's window (hundreds of bars) is never its first, so the comparison starts at bar 1
        chart, server = [i for i in chart if i >= 1], [i for i in server if i >= 1]
        self.rows.append({"kind": kind, "tf": tf, "option": option, "chart": chart, "server": server,
                          "missed": sorted(set(chart) - set(server)), "extra": sorted(set(server) - set(chart)),
                          "replay": list(replay_bad)})

    def bad(self):
        return [r for r in self.rows if r["missed"] or r["extra"] or r["replay"]]

    def summary(self) -> dict:
        by = {}
        for r in self.rows:
            k = (r["kind"], r["tf"])
            s = by.setdefault(k, {"options": 0, "options_equal": 0, "chart_fires": 0, "missed": 0, "extra": 0})
            s["options"] += 1
            s["options_equal"] += int(not (r["missed"] or r["extra"] or r["replay"]))
            s["chart_fires"] += len(r["chart"])
            s["missed"] += len(r["missed"])
            s["extra"] += len(r["extra"])
        return {f"{k}/{tf}": v for (k, tf), v in sorted(by.items())}


# ─── 1. built-ins ────────────────────────────────────────────────────────────────────────────────────────────

def builtin_report(bars_by_tf) -> Report:
    rep = Report()
    catalog = {}
    for entry in ev.alert_catalog():
        for p in (entry.get("plots") or [{"value": entry["indicator"], "conditions": entry["conditions"]}]):
            catalog[p["value"]] = [c["value"] for c in p["conditions"]]
    for tf, bars in bars_by_tf.items():
        cases, plan = [], {}
        for address, chart in BUILTIN_CHART.items():
            if address not in catalog:
                continue
            series = closed_series(address, bars)
            rules = []
            for condition in catalog[address]:
                operand_spec = (chart.get("operands") or {}).get(condition)
                declared = ev.THRESHOLD_OPERAND.get((address, condition))
                if operand_spec or (declared and declared.get("kind") == "address"):
                    rid = f"{address}|{condition}"
                    rules.append({"id": rid, "column": "value",
                                  "rule": {"kind": "level", "condition": condition, "operandColumn": "operand"}})
                    plan[rid] = (address, condition, None)
                    continue
                if declared and declared.get("kind") == "const":
                    thresholds = [declared["value"]]
                elif condition == "cross_zero":
                    thresholds = [None]
                else:
                    thresholds = _levels(series, CONVENTIONAL.get(address, ()))
                for thr in thresholds:
                    rid = f"{address}|{condition}|{thr}"
                    rules.append({"id": rid, "column": "value",
                                  "rule": {"kind": "level", "condition": condition, "threshold": thr}})
                    plan[rid] = (address, condition, thr)
            ops = chart.get("operands") or {}
            for condition, spec in ops.items():
                cases.append({"id": f"{address}|op|{condition}", "kind": "builtin", "tf": tf,
                              "chart": {**chart, "operand": spec},
                              "rules": [r for r in rules if r["id"] == f"{address}|{condition}"]})
            if not ops:
                cases.append({"id": address, "kind": "builtin", "tf": tf, "chart": chart, "rules": rules})
        chart_out = run_chart(cases, {tf: bars})
        for case in cases:
            got = chart_out[case["id"]]
            for r in case["rules"]:
                address, condition, thr = plan[r["id"]]
                series = closed_series(address, bars)
                operand = None
                if thr is None and condition in ("touch_upper", "touch_lower"):
                    spec = ev.THRESHOLD_OPERAND[(address, condition)]
                    operand = closed_series(spec["address"], bars)
                server = server_fires(series, condition, thr, operand)
                alert = {"id": 1, "indicator": address, "sym": SYM, "tf": tf, "condition": condition,
                         "threshold": thr, "params_json": "{}"}
                rep.add("builtin", tf, r["id"], got["fires"][r["id"]], server, replay(alert, bars, tf, server))
    return rep


# ─── 2/3. a member's formula and a member's JavaScript indicator ───────────────────────────────────────────────

def seam(address: str, tf: str, bars: list, params: dict | None = None):
    """The value function the EVALUATOR gets for a member's plot (`_user_value_function`: a registry miss re-arms
    through `arm_for_alert`, the 1e-9 cross-lane proof included), never a shortcut."""
    return ev._user_value_function({"id": 1, "indicator": address, "sym": SYM, "tf": tf, "user_id": USER,
                                    "params_json": json.dumps(params or {})}, bars)


def _chart_rule_for(plot: dict, output_type, condition_or_policy, threshold=None) -> dict:
    """The chart's rule for an option on ``plot``: a marker plot is read as the marks it draws, a formula yes/no as
    its truth, a line as a level."""
    if condition_or_policy in policy.POLICIES:
        kind = "event" if plot.get("marker") and output_type != "condition" else "condition"
        return {"kind": kind, "policy": condition_or_policy}
    return {"kind": "level", "condition": condition_or_policy, "threshold": threshold}


def user_report(bars_by_tf, definition_of, kind: str, script: dict | None = None) -> tuple:
    """``(Report, unoffered)``: ``unoffered`` lists every marker plot the catalogue does not offer as a signal.
    ``script``: ``{source, defId, params, inputs}`` -- the program, the member's settings on the alert AND the chart
    (``params``), and the stored settings the panel holds (``inputs``, replacing what the chart derived)."""
    rep = Report()
    unoffered = []
    script = script or {"source": SCRIPT_SOURCE, "defId": SCRIPT_DEF, "params": {}, "inputs": None}
    params = script.get("params") or {}
    for tf, bars in bars_by_tf.items():
        if kind == "script":
            first = run_chart([{"id": "def", "kind": "script", "tf": tf, "source": script["source"],
                                "defId": script["defId"], "rules": []}], {tf: bars})["def"]
            definition = first["definition"]
            if script.get("inputs") is not None:
                definition["inputs"] = script["inputs"]
        else:
            definition = definition_of()
        aus.forget()
        save_legacy(USER, definition["id"], definition)
        catalog = [e for e in aus.user_catalog(USER) if e["indicator"] == definition["id"]]
        assert catalog, f"the {kind} indicator is offered no alert at all"
        plots = {p["key"]: p for p in definition["plots"] if isinstance(p, dict)}
        rules, plan = [], {}
        for offered in catalog[0]["plots"]:
            address = offered["value"]
            key = aus.split_user_address(address)[1]
            plot = plots.get(key, {})
            otype = offered.get("output_type")
            if plot.get("marker") and otype not in ("events", "condition"):
                unoffered.append(f"{kind}/{tf}: {key} draws markers and is offered only as a level ({otype})")
            if key == aus.ALERT_CALLS_KEY:
                plan[address] = [("is_true", None)]
                continue
            try:
                fn = seam(address, tf, bars, params)
            except aus.AdmissionRefused as exc:
                unoffered.append(f"{kind}/{tf}: {key} is OFFERED and refused when armed ({exc.gate})")
                continue
            if otype in ("events", "condition"):
                options = [(p, None) for p in policy.POLICIES]
            else:
                col = aus.call_series(fn.column, bars, params, tf=tf, sym=SYM)
                # the levels the panel offers beside this line (the indicator's own guides), plus three from the data
                levels = offered.get("levels") or []
                drawn_guides = [lv for p in definition["plots"] if isinstance(p, dict)
                                for lv in (p.get("levels") or [])]
                if drawn_guides and not levels:
                    unoffered.append(f"{kind}/{tf}: {key} is not offered the guide levels {drawn_guides} it is drawn with")
                options = [(c["value"], thr) for c in offered["conditions"]
                           for thr in _levels(list(col), levels)]
            plan[address] = options
            for opt, thr in options:
                rules.append({"id": f"{address}|{opt}|{thr}", "column": key,
                              "rule": _chart_rule_for(plot, otype, opt, thr)})
        case = {"id": "c", "kind": kind, "tf": tf, "rules": rules}
        if kind == "script":
            case.update(source=script["source"], defId=script["defId"], inputs=params)
        else:
            # the document AS STORED (the save door stamps its semantics), which is what the chart draws
            case.update(definition=ud.get(USER, definition["id"], None)["definition"])
        chart = run_chart([case], {tf: bars})["c"]
        for address, options in plan.items():
            fn = seam(address, tf, bars, params)
            assert fn is not None, f"{address} is offered and has no value function"
            series = list(aus.call_series(fn.column, bars, params, tf=tf, sym=SYM))
            for opt, thr in options:
                if opt in policy.POLICIES:
                    condition, threshold = policy.compile_policy(opt)
                else:
                    condition, threshold = opt, thr
                judged = series
                if getattr(fn, "drawn_signal", None) and opt in policy.POLICIES:
                    judged = aus.signal_column(fn.drawn_signal, series)       # as `_evaluate_one_closed` reads it
                server = server_fires(judged, condition, threshold)
                if aus.is_alert_calls_address(address):
                    want = sorted(int(b) for b in (chart["alerts"] or []))
                    rid = f"{address}|is_true|None"
                else:
                    rid = f"{address}|{opt}|{thr}"
                    want = chart["fires"][rid]
                alert = {"id": 1, "indicator": address, "sym": SYM, "tf": tf, "condition": condition,
                         "threshold": threshold, "params_json": json.dumps(params), "user_id": USER}
                rep.add(kind if not params else f"{kind}+settings", tf, rid, want, server,
                        replay(alert, bars, tf, server))
    return rep, unoffered


# ─── the tests ───────────────────────────────────────────────────────────────────────────────────────────────

def _explain(rep: Report, limit: int = 12) -> str:
    lines = []
    for r in rep.bad()[:limit]:
        lines.append(f"{r['kind']}/{r['tf']} {r['option']}: chart {len(r['chart'])} fires, server {len(r['server'])};"
                     f" missed {r['missed'][:6]} extra {r['extra'][:6]} replay {r['replay'][:2]}")
    return "\n".join(lines)


def test_every_builtin_option_fires_where_the_chart_shows_it(bars_by_tf):
    rep = builtin_report(bars_by_tf)
    assert len(rep.rows) > 100, "the harness compared too few options to mean anything"
    assert sum(len(r["chart"]) for r in rep.rows) > 500, "too few chart signals to mean anything"
    assert not rep.bad(), "server alert fires differ from the chart:\n" + _explain(rep)


def test_every_formula_option_fires_where_the_chart_shows_it(bars_by_tf, defs_db):
    rep, unoffered = user_report(bars_by_tf, formula_definition, "formula")
    assert len(rep.rows) >= 20
    assert not unoffered, "\n".join(unoffered)
    assert not rep.bad(), "server alert fires differ from the chart:\n" + _explain(rep)


def test_every_script_option_fires_where_the_chart_shows_it(bars_by_tf, defs_db):
    _script_lane_or_skip()
    rep, unoffered = user_report(bars_by_tf, None, "script")
    assert len(rep.rows) >= 20
    assert not unoffered, "\n".join(unoffered)
    assert not rep.bad(), "server alert fires differ from the chart:\n" + _explain(rep)


def test_every_setting_the_member_moved_reaches_the_alert(bars_by_tf, defs_db):
    """Colour, option, source, bool, number and text settings, all moved off their defaults: the alert computes
    what the chart draws at THOSE settings. CONTROL: the chart at the defaults draws something else, so a lane that
    dropped the settings could not pass."""
    _script_lane_or_skip()
    spec = {"source": SETTINGS_SOURCE, "defId": SETTINGS_DEF, "params": SETTINGS_PARAMS, "inputs": SETTINGS_INPUTS}
    rep, unoffered = user_report(bars_by_tf, None, "script", spec)
    assert len(rep.rows) >= 10 and not unoffered, "\n".join(unoffered)
    assert not rep.bad(), "server alert fires differ from the chart:\n" + _explain(rep)
    bars = bars_by_tf["D"]
    at = run_chart([{"id": "a", "kind": "script", "tf": "D", "source": SETTINGS_SOURCE, "defId": SETTINGS_DEF,
                     "inputs": SETTINGS_PARAMS, "rules": []},
                    {"id": "d", "kind": "script", "tf": "D", "source": SETTINGS_SOURCE, "defId": SETTINGS_DEF,
                     "rules": []}], {"D": bars})
    assert at["a"]["columns"]["line"] != at["d"]["columns"]["line"]


def test_the_harness_can_fail(bars_by_tf):
    """CONTROL: a server that rounds its column one more place than it does, or reads the bar before, is caught."""
    bars = bars_by_tf["5"]
    case = {"id": "rsi", "kind": "builtin", "tf": "5", "chart": BUILTIN_CHART["rsi"],
            "rules": [{"id": "x", "column": "value", "rule": {"kind": "level", "condition": "cross_above",
                                                                "threshold": 50.0}}]}
    chart = run_chart([case], {"5": bars})["rsi"]["fires"]["x"]
    assert chart, "the control needs crossings"
    shifted = [None] + closed_series("rsi", bars)[:-1]
    assert server_fires(shifted, "cross_above", 50.0) != chart
    coarse = [None if v is None else round(v) for v in closed_series("rsi", bars)]
    assert server_fires(coarse, "cross_above", 50.0) != chart


def test_print_the_pine_parity_report(runtime_world, capsys):
    rep, unoffered = runtime_report(*runtime_world)
    with capsys.disabled():
        print("\nALERT CHART PARITY (Pine runtime)")
        print(json.dumps({"summary": rep.summary(), "not_offered_as_signals": unoffered}, indent=1))


def test_print_the_parity_report(bars_by_tf, defs_db, capsys):
    reports = {"builtin": builtin_report(bars_by_tf)}
    reports["formula"], un_f = user_report(bars_by_tf, formula_definition, "formula")
    un_s = []
    from api.services import script_server_lane as ssl
    if ssl.available():
        aus.forget()
        reports["script"], un_s = user_report(bars_by_tf, None, "script")
        aus.forget()
        reports["settings"], un_t = user_report(bars_by_tf, None, "script", {
            "source": SETTINGS_SOURCE, "defId": SETTINGS_DEF, "params": SETTINGS_PARAMS, "inputs": SETTINGS_INPUTS})
        un_s = un_s + un_t
    summary = {}
    for rep in reports.values():
        summary.update(rep.summary())
    report = {"summary": summary, "markers_not_offered_as_signals": un_f + un_s}
    # ⭐ the admin scoreboard (`tools/scoreboard_publish.py --alerts`) reads this same report from a file
    if os.environ.get("ALERT_PARITY_OUT"):
        with open(os.environ["ALERT_PARITY_OUT"], "w", encoding="utf-8") as f:
            json.dump(report, f, indent=1)
    with capsys.disabled():
        print("\nALERT CHART PARITY")
        print(json.dumps(report, indent=1))


# ─── 4. a pasted Pine script run bar by bar (a runtime document) ─────────────────────────────────────────────────
#
# The chart half is `app/src/components/chart/engine/alertRuntimeParity.test.js`: the member door mints the runtime
# document and the chart's worker code runs it over the 5-minute tape; it commits the document, the columns, the
# alert() bars and the fire bars the chart's rule shows (`tests/fixtures/alerts/runtime_parity.json`) and fails if they
# drift. HERE the SERVER runs the document through everything it owns: the wire bars it sends, the output it reads for
# each plot, the codec, the drawn-signal typing, the alert() record and the evaluator. The service itself is the fake
# answering what the runtime computes on THE BARS IT WAS SENT: the chart's run over the same first bars (a run is
# causal, and the service runs the chart's own bundle: the host-parity rail `tools/pine_runtime_host_parity.py`).

RUNTIME_FIXTURE = ROOT / "tests" / "fixtures" / "alerts" / "runtime_parity.json"


@pytest.fixture
def runtime_world(tmp_path, monkeypatch, defs_db):
    from api.services import indicator_alert_service as ias
    from api.services import pine_runtime_client as prc
    from api.services import runtime_definitions as rd
    from api.services import ticker_ipo
    from tests.fakes.pine_runtime_fake import FIXTURE_IDENTITY, FIXTURE_SECRET, PineRuntimeFake

    doc = json.loads(RUNTIME_FIXTURE.read_text(encoding="utf-8"))
    auth = tmp_path / "auth.db"
    monkeypatch.setenv("AUTH_DB_PATH", str(auth))
    monkeypatch.setattr(ias, "_DB_PATH", str(auth))
    ias.init_schema()
    monkeypatch.setattr(rd, "save_enabled", lambda: True)
    monkeypatch.setattr(rd, "save_permission", lambda role, user_id=None: None)
    monkeypatch.setattr(rd, "not_graded", lambda source, graded_only=False: None)
    monkeypatch.setattr(rd, "server_lane_refusal", lambda row, *, lane: None)
    monkeypatch.setattr(ticker_ipo, "peek", lambda sym: None)
    bars = ar.load_fixture("intraday5m")["bars"]
    wire_all, _k = aus.runtime_wire_bars(bars, "5", 4e9)
    wire_t = [b["t"] for b in wire_all]
    nan = float("nan")

    def offset(cols):
        first = cols["t"][0]
        assert first in wire_t, "the service was sent a bar the tape does not hold"
        return wire_t.index(first), len(cols["t"])

    def script(cols):
        off, n = offset(cols)
        return {k: [nan if v is None else float(v) for v in col[off:off + n]] for k, col in doc["columns"].items()}

    def alerts(cols):
        off, n = offset(cols)
        return [{"bar": b - off, "message": "hot", "freq": "alert.freq_once_per_bar"}
                for b in (doc["alerts"] or []) if off <= b < off + n]

    fake = PineRuntimeFake(now=lambda: 1_762_200_000, script=script)
    fake.alerts = alerts
    monkeypatch.setattr(prc, "client_from_env", lambda transport=None, identity="read": prc.PineRuntimeClient(
        url="http://pine-runtime.test", secret=FIXTURE_SECRET, identity=FIXTURE_IDENTITY,
        transport=fake, clock=lambda: 1_762_200_000))
    prc._forget_signing_times()
    aus.forget()
    ud.save(USER, doc["defId"], doc["definition"], role="admin")
    yield doc, bars
    aus.forget()
    prc._forget_signing_times()


def runtime_report(doc: dict, bars: list) -> tuple:
    rep, unoffered = Report(), []
    tf = "5"
    [entry] = [e for e in aus.user_catalog(USER) if e["indicator"] == doc["defId"]]
    plots = {p["key"]: p for p in doc["definition"]["plots"]}
    for offered in entry["plots"]:
        address = offered["value"]
        key = aus.split_user_address(address)[1]
        otype = offered.get("output_type")
        if plots.get(key, {}).get("marker") and otype != "events":
            unoffered.append(f"runtime: {key} draws marks and is offered only as a level ({otype})")
        try:
            fn = seam(address, tf, bars)
        except aus.AdmissionRefused as exc:
            unoffered.append(f"runtime: {key} is OFFERED and refused when armed ({exc.gate}): {exc}")
            continue
        series = list(aus.call_series(fn.column, bars, {}, tf=tf, sym=SYM))
        if key == aus.ALERT_CALLS_KEY:
            options = [("is_true", None, doc["alerts"])]
        elif otype == "events":
            options = [(p, None, doc["fires"][f"{key}|{p}"]) for p in policy.POLICIES]
        else:
            options = [(c, thr, doc["fires"][f"{key}|{c}|{thr}"]) for c in ("above", "below", "cross_above", "cross_below")
                       for thr in (30, 50, 70)]
        for opt, thr, want in options:
            condition, threshold = policy.compile_policy(opt) if opt in policy.POLICIES else (opt, thr)
            judged = aus.signal_column(fn.drawn_signal, series) \
                if getattr(fn, "drawn_signal", None) and opt in policy.POLICIES else series
            server = server_fires(judged, condition, threshold)
            alert = {"id": 1, "indicator": address, "sym": SYM, "tf": tf, "condition": condition,
                     "threshold": threshold, "params_json": "{}", "user_id": USER}
            rep.add("pine", tf, f"{address}|{opt}|{thr}", want, server, replay(alert, bars, tf, server))
    return rep, unoffered


def test_every_pine_runtime_option_fires_where_the_chart_shows_it(runtime_world):
    doc, bars = runtime_world
    rep, unoffered = runtime_report(doc, bars)
    assert len(rep.rows) >= 18, "the Pine case compared too few options to mean anything"
    # ⭐ the script's alertcondition() is OFFERED, as a signal, under its own title (2026-12-12: it was not carried)
    [entry] = [e for e in aus.user_catalog(USER) if e["indicator"] == doc["defId"]]
    weak = [p for p in entry["plots"] if p["label"].endswith("Weak")]
    assert len(weak) == 1 and weak[0]["output_type"] == "events", entry["plots"]
    assert any(r["option"].startswith(weak[0]["value"]) and r["chart"] for r in rep.rows)
    assert not unoffered, "\n".join(unoffered)
    assert not rep.bad(), "server alert fires differ from the chart:\n" + _explain(rep)
