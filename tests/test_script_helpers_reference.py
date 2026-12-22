"""Every `bar.ta` helper of a JavaScript indicator answers the same in the chart's engine and in the server's.

`jsLaneReference*.test.js` hold the chart's engine (QuickJS as WebAssembly) to a plain reference for every helper on every
awkward series. This file runs THE SAME programs on THE SAME bars (`__tests__/helperReferenceKit.js` writes both) through
the chart's `runScript` in node and through `script_server_lane.run`, and wants the same answers, digit for digit, so what
an alert or a scan reads is what the chart draws and both are the reference's.

`bar.ta.candles()` has its reference here: UCT's candle catalogue, on fresh seeds, a missing bar and a flat stretch.
"""
from __future__ import annotations

import json
import math
import os
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))

import ast_conformance as conf                                     # noqa: E402
from api.services import script_server_lane as lane                # noqa: E402

ENGINE = ROOT / "app" / "src" / "components" / "chart" / "engine"
FIELDS = {"open": "o", "high": "h", "low": "l", "close": "c", "volume": "v"}
CANDLES = [{"id": "candles", "js": {"": "bar.ta.candles()"}}]

_DRIVER = r"""
import { register } from 'node:module'
import { pathToFileURL } from 'node:url'
register('./jsonhook.mjs', import.meta.url)
let raw = ''
process.stdin.setEncoding('utf8')
for await (const chunk of process.stdin) raw += chunk
const P = JSON.parse(raw)
const at = (p) => import(pathToFileURL(`${P.engine}/${p}`).href)
const { loadSandbox, runScript } = await at('jsLane/jsSandbox.js')
const kit = await at('__tests__/helperReferenceKit.js')
const refs = await at('__tests__/helperReferences.js')
const Q = await loadSandbox()
const F = { open: 'o', high: 'h', low: 'l', close: 'c', volume: 'v' }
const cases = P.cases || refs[P.group]
const out = {}
if (P.group === 'HIGHER') {
  // a higher timeframe's reads: every column the chart's run asked for is handed over as it was answered
  for (const name of Object.keys(kit.HIGHER_SERIES)) {
    const h = kit.higherOf(name), source = kit.higherProgramOf(refs.HIGHER, h.tf), held = {}
    const reads = { ...h.reads, read: (key) => (held[key] ??= h.reads.read(key)) }
    const r = runScript(Q, source, { bars: h.bars, reads }, { deadlineMs: 120000, ticks: 1e7, memoryBytes: 512 * 1024 * 1024 })
    out[name] = { source, bars: h.bars, spy: null, tf: h.tf, held, alerts: r.alerts }
  }
}
const series = P.group === 'HIGHER' ? {} : P.series || Object.fromEntries(Object.entries(kit.SERIES).map(([k, make]) => [k, make()]))
for (const [name, bars] of Object.entries(series)) {
  const dv = P.group === 'DEEPVUE', spy = dv ? kit.spyBeside(bars) : null
  const source = dv ? kit.deepvueProgramOf(cases) : kit.programOf(cases)
  const reads = dv ? { reads: { symbols: ['SPY'], timeframes: [], read: (key) => ({ v: spy.map((b) => b[F[key.split('|')[2]]]) }) } } : {}
  const r = runScript(Q, source, { bars, ...reads }, { deadlineMs: 120000, ticks: 1e7, memoryBytes: 512 * 1024 * 1024 })
  out[name] = { source, bars, spy, alerts: r.alerts }
}
process.stdout.write(JSON.stringify({ ok: true, out }))
"""


def _chart(**payload) -> dict:
    return conf._node_run(_DRIVER, {"engine": str(ENGINE), **payload})["out"]


def _server(case: dict) -> dict:
    spy = case["spy"]
    reads = None if spy is None else {"symbols": ["SPY"], "timeframes": [],
                                      "read": lambda key: {"v": [b[FIELDS[key.split("|")[2]]] for b in spy]}}
    if case.get("held"):
        reads = {"symbols": [], "timeframes": [case["tf"]], "read": lambda key: case["held"][key]}
    return lane.run(case["source"], case["bars"], reads=reads)["alerts"]


def _same(a, b) -> bool:
    """Equal numbers and equal nones. The two sandboxes are two builds of one engine: they may spell the same number with
    another last decimal, and on Windows their exp() may differ in its last bit (alma: 5e-16 of the value). CI is exact."""
    if a == b:
        return True
    return os.name == "nt" and all(type(v) in (int, float) for v in (a, b)) and math.isclose(a, b, rel_tol=2e-15, abs_tol=0)


@pytest.fixture(autouse=True)
def _time_for_hundreds_of_helpers_a_bar(monkeypatch):
    # a program here asks up to 250 helpers on every bar: the numbers are under test, not the two seconds or the memory
    monkeypatch.setattr(lane, "TIME_LIMIT_S", 60)
    monkeypatch.setattr(lane, "MEMORY_BYTES", 512 * 1024 * 1024)


@pytest.mark.parametrize("group", ["WINDOWS", "RECURSIVE", "EVENTS", "STRUCTURES", "DEEPVUE", "HIGHER"])
def test_the_server_answers_what_the_chart_does(group):
    chart = _chart(group=group)
    assert len(chart) >= (5 if group == "HIGHER" else 18)
    said = 0
    for name, case in chart.items():
        server = _server(case)
        assert sorted(server) == sorted(int(i) for i in case["alerts"]) == list(range(len(case["bars"]))), name
        for i, parts in case["alerts"].items():
            if server[int(i)] != parts:
                a, b = json.loads("".join(parts)), json.loads("".join(server[int(i)]))
                assert {k: list(a[k]) for k in a} == {k: list(b[k]) for k in b}, f"{group} on {name}, bar {i}"
                bad = [(k, f, a[k][f], b[k][f]) for k in a for f in a[k] if not _same(a[k][f], b[k][f])]
                if bad:
                    pytest.fail(f"{group} on {name}, bar {i}: [helper, arguments, chart, server] {bad[:3]}")
            said += len(parts)
    assert said > 1000


def test_candles_is_the_catalogue_on_both():
    from tools import js_candle_parity_fixture as fx
    raw = {f"seed {seed}": fx.series(seed, 90) for seed in range(900001, 900009)}
    raw["a missing bar"] = [None if i in (30, 31, 60) else b for i, b in enumerate(fx.series(900011, 90))]
    raw["a flat stretch"] = [[5.0] * 4 if 40 <= i < 70 else b for i, b in enumerate(fx.series(900012, 90))]
    raw["very small prices"] = [[x / 1e4 for x in b] for b in fx.series(900013, 90)]
    series = {name: [dict(zip("ohlc", b or [None] * 4), v=1000, t=1696204800 + 86400 * i) for i, b in enumerate(rows)]
              for name, rows in raw.items()}
    chart = _chart(cases=CANDLES, group="CANDLES", series=series)
    named = 0
    for name, rows in raw.items():
        answers = iter(fx.answers([b for b in rows if b]))            # the catalogue's history is the bars there are
        want = [next(answers) if b else None for b in rows]
        for lane_said in (chart[name]["alerts"], {str(i): p for i, p in _server(chart[name]).items()}):
            got = [json.loads("".join(lane_said[str(i)]))["candles"][""] for i in range(len(rows))]
            assert [None if g["type"] is None else [g["type"], g["matches"], g["trend"]] for g in got] == want, name
        named += sum(w is not None for w in want)
    assert named > 500


def test_control_a_helper_that_differs_is_seen(monkeypatch):
    chart = _chart(group="RECURSIVE")
    real = lane.prelude()
    broken = real.replace("2 / (len + 1), __i)", "2 / (len + 2), __i)", 1)
    assert broken != real
    monkeypatch.setattr(lane, "prelude", lambda: broken)
    case = chart["random 1"]
    assert _server(case) != {int(i): p for i, p in case["alerts"].items()}
