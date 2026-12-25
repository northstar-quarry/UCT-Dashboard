// app/src/components/chart/engine/__tests__/showLastDrawn.test.js
//
// ─── `plot(x, show_last = N)` IS DRAWN ON THE LAST N BARS ONLY (pine/show-last-drawn) ───────────────────────────
//
// ⚰️ THE DEFECT. The host translation listed a plot's `show_last` as "not carried" and drew the whole plot; the
// per-bar lane drew the whole plot and said nothing. `plot(1, show_last = 1)` was a line across the chart where
// TradingView draws one bar; a `plotshape(…, show_last = 1)` label sat on every bar where TradingView keeps the newest.
//
// THE RULE, PINE'S OWN (reference manual, `plot` / `plotshape` / `plotchar`, `show_last (input int)`: "the number of
// bars, counting backwards from the most recent bar, on which the function can draw"): the drawing is limited, and
// that is all. It is the rule a `bgcolor` / `barcolor` already draws by here (`paintRenderColours`, witnessed by the
// capture vw-bgcolor-barcolor-spy-1d-2026-10-02), applied to a plot the same way: after the displacement, counted
// from the newest loaded bar.
//
// ⛔ AND IT IS A DRAWING FACT ONLY. The column (what a scan, an alert, the legend and a `source` reference read)
// keeps every bar's value. ASSUMED, not captured: that TradingView's own legend / Data Window shows a value on a bar
// outside the window. No committed capture shows a plot's last-bars drawing; this file pins the documented behaviour.
import { describe, it, expect, vi, afterEach } from 'vitest'

import { createBinder, lastBarsColumn, showLastOf } from '../binder'
import { createFakeChart } from './fakeChart'
import { validateDefinition } from '../defSchema'
import { translatePine } from '../ast/pine'
import { memberPaneDefinition, __forceRuntimeLaneForTests } from '../../builder/memberPane/memberPaneDefinition'
import { __permitRuntimePaneForTests } from '../runtimePaneGate'
import { __allowEveryRuntimeScriptForTests, __resetRuntimeAllowList } from '../runtimeKill'

afterEach(() => { vi.unstubAllEnvs(); __resetRuntimeAllowList(); __forceRuntimeLaneForTests(false) })

const N = 8
const barsOf = (n) => Array.from({ length: n }, (_, i) => ({ t: 1700000000 + i * 60, o: 10, h: 10, l: 10, c: 10 + i, v: 1 }))
const BARS = barsOf(N)

function harness(defs, columnsFor) {
  const fake = createFakeChart()
  const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
  const registry = {
    getDefinition: (id) => defs.get(id) || null,
    computeFor: (def) => columnsFor(def),
    hasAnyFinite: (col) => Array.from(col || []).some(Number.isFinite),
    columnKeys: (d) => (d.plots || []).map((p) => p.key),
  }
  const markerSets = []
  const run = (instances, bars = BARS, plan = { fresh: true }) => binder.sync({
    enabled: true,
    instances,
    registry,
    bars,
    adjustTime: (t) => t,
    plan,
    applyData: (series, data) => series.setData(data),
    resolvePlacement: () => ({ paneIndex: 1, scaleId: 's', scaleOptions: {} }),
    createSeriesMarkers: (_series, first) => {
      markerSets.push(first)
      return { setMarkers: (m) => markerSets.push(m) }
    },
  })
  const setDataOf = () => fake.calls.filter((c) => c.method === 'setData').map((c) => c.args[0])
  return { run, setDataOf, markerSets }
}
const inst = (defId) => ({ instanceId: `inst:${defId}:1`, defId, inputs: {} })
const lineDef = (id, extra = {}) => ({
  id, schemaVersion: 2, label: id, inputs: [],
  plots: [{ key: 'value', label: 'V', style: 'line', legend: { decimals: 2 }, ...extra }],
})
const valuesAt = (points) => points.map((p) => (p && 'value' in p ? p.value : null))
const ramp = (n) => Float64Array.from({ length: n }, (_, i) => i)

describe('lastBarsColumn: the window, and only that', () => {
  it('the last 3 of 6 keep their values, the first 3 are whitespace', () => {
    expect(Array.from(lastBarsColumn(ramp(6), 3))).toEqual([NaN, NaN, NaN, 3, 4, 5])
  })

  it('0 draws nothing; a window as long as the series, or longer, is the column itself', () => {
    const col = ramp(4)
    expect(Array.from(lastBarsColumn(col, 0))).toEqual([NaN, NaN, NaN, NaN])
    expect(lastBarsColumn(col, 4)).toBe(col)
    expect(lastBarsColumn(col, 99)).toBe(col)
  })

  it('no window is the identity, and the column handed in is never changed', () => {
    const col = ramp(4)
    expect(lastBarsColumn(col, null)).toBe(col)
    lastBarsColumn(col, 1)
    expect(Array.from(col)).toEqual([0, 1, 2, 3])
    expect(lastBarsColumn(col, 1)).toBe(lastBarsColumn(col, 1))
  })

  it('a colour list is windowed with null, not NaN', () => {
    expect(lastBarsColumn(['a', 'b', 'c'], 1)).toEqual([null, null, 'c'])
  })

  it('showLastOf reads a whole number of bars from the plot and nothing else', () => {
    expect(showLastOf({ showLast: 5 })).toBe(5)
    expect(showLastOf({ showLast: 0 })).toBe(0)
    for (const bad of [{}, { showLast: -1 }, { showLast: 1.5 }, { showLast: '5' }, null]) expect(showLastOf(bad)).toBe(null)
  })
})

describe('the binder draws the last N bars', () => {
  it('a line with `showLast: 3` has points on the last three bars only, every bar still on the time axis', () => {
    const defs = new Map([['u_s', lineDef('u_s', { showLast: 3 })]])
    const { run, setDataOf } = harness(defs, () => ({ value: ramp(N) }))
    run([inst('u_s')])
    const pts = setDataOf()[0]
    expect(pts.map((p) => p.time)).toEqual(BARS.map((b) => b.t))
    expect(valuesAt(pts)).toEqual([null, null, null, null, null, 5, 6, 7])
  })

  it('CONTROL: the same line without it is drawn on every bar', () => {
    const defs = new Map([['u_p', lineDef('u_p')]])
    const { run, setDataOf } = harness(defs, () => ({ value: ramp(N) }))
    run([inst('u_p')])
    expect(valuesAt(setDataOf()[0])).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
  })

  it('the window follows the newest bar: two more bars loaded, and the last three are the new last three', () => {
    const defs = new Map([['u_s', lineDef('u_s', { showLast: 3 })]])
    let loaded = N
    const { run, setDataOf } = harness(defs, () => ({ value: ramp(loaded) }))
    run([inst('u_s')])
    loaded = N + 2
    run([inst('u_s')], barsOf(N + 2))
    const sets = setDataOf()
    expect(valuesAt(sets[sets.length - 1])).toEqual([null, null, null, null, null, null, null, 7, 8, 9])
  })

  it('one new bar arriving on a chart already drawn: the window moves forward by one and the bar that left it is blank', () => {
    // not a fresh pass: the chart's own writer is handed the whole new picture and decides how to write it
    // (`showLastRealChart.test.js` drives that writer against the real library)
    const defs = new Map([['u_s', lineDef('u_s', { showLast: 3 })]])
    let loaded = N
    const { run, setDataOf } = harness(defs, () => ({ value: ramp(loaded) }))
    run([inst('u_s')])
    expect(valuesAt(setDataOf().at(-1))).toEqual([null, null, null, null, null, 5, 6, 7])
    loaded = N + 1
    run([inst('u_s')], barsOf(N + 1), {})
    expect(valuesAt(setDataOf().at(-1))).toEqual([null, null, null, null, null, null, 6, 7, 8])
  })

  it('with a leftward offset the window counts DRAWN bars: offset -2 then the last 3 leaves one point', () => {
    // bar j shows the value computed at j + 2; the last two bars are empty; the last three bars are 5, 6, 7
    const defs = new Map([['u_o', lineDef('u_o', { showLast: 3, displace: -2 })]])
    const { run, setDataOf } = harness(defs, () => ({ value: ramp(N) }))
    run([inst('u_o')])
    expect(valuesAt(setDataOf()[0])).toEqual([null, null, null, null, null, 7, null, null])
  })

  it('the column is not touched', () => {
    const col = ramp(N)
    const defs = new Map([['u_s', lineDef('u_s', { showLast: 2 })]])
    const { run } = harness(defs, () => ({ value: col }))
    run([inst('u_s')])
    expect(Array.from(col)).toEqual(Array.from(ramp(N)))
  })

  it('a marker row keeps its newest marks only', () => {
    const ev = Float64Array.from([1, NaN, 1, NaN, 1, NaN, 1, 1])
    const marker = { shape: 'circle', position: 'aboveBar' }
    const mk = (id, extra) => ({ id, schemaVersion: 2, label: id, inputs: [],
      plots: [{ key: 'value', label: 'M', style: 'markers', legend: { decimals: 2 }, marker, ...extra }] })
    const all = harness(new Map([['u_m', mk('u_m', {})]]), () => ({ value: ev }))
    all.run([inst('u_m')])
    expect(all.markerSets[all.markerSets.length - 1].map((m) => m.time)).toEqual([0, 2, 4, 6, 7].map((i) => BARS[i].t))
    const two = harness(new Map([['u_m', mk('u_m', { showLast: 2 })]]), () => ({ value: ev }))
    two.run([inst('u_m')])
    expect(two.markerSets[two.markerSets.length - 1].map((m) => m.time)).toEqual([6, 7].map((i) => BARS[i].t))
  })
})

describe('the document: a whole number of bars, or refused', () => {
  it('accepted on a plot; a negative, a fraction and a text are each refused by name', () => {
    expect(validateDefinition(lineDef('u_ok', { showLast: 4 })).errors.filter((e) => /showLast/.test(e))).toEqual([])
    expect(validateDefinition(lineDef('u_ok', { showLast: 0 })).errors.filter((e) => /showLast/.test(e))).toEqual([])
    for (const bad of [-1, 1.5, '3', null]) {
      const errs = validateDefinition(lineDef('u_bad', { showLast: bad })).errors.filter((e) => /plots\[0\]\.showLast/.test(e))
      expect(errs.length, String(bad)).toBe(1)
    }
  })
})

const H = '//@version=5\nindicator("SL")\n'
const rowsOf = (src) => {
  const t = translatePine(src, { strict: true })
  expect(t.ok, (t.refusal || {}).message).toBe(true)
  return t
}
const chartOnly = (t) => (t.notes || []).filter((n) => n.code === 'pine:chart-only').map((n) => n.message)

describe('the translation reads it', () => {
  it('by name, on a plot, a shape and a char', () => {
    const t = rowsOf(`${H}plot(close, "A", show_last = 5)\nplotshape(close > open, "B", show_last = 2)\nplotchar(close > open, "C", show_last = 1)\nplot(open, "D")\n`)
    expect(t.outputs.map((o) => [o.title, o.showLast])).toEqual([['A', 5], ['B', 2], ['C', 1], ['D', undefined]])
    // carried, so no longer listed as not carried
    expect(chartOnly(t).filter((m) => m.includes('show_last'))).toEqual([])
  })

  it('by position: the eleventh argument on v5, the twelfth on v4 (after `transp`)', () => {
    const v5 = rowsOf(`${H}plot(close, "A", color.red, 1, plot.style_line, false, 0, 0, false, true, 7)\n`)
    expect(v5.outputs[0].showLast).toBe(7)
    const v4 = rowsOf('//@version=4\nstudy("SL")\nplot(close, "A", color.red, 1, plot.style_line, 0, false, 0, 0, false, true, 9)\n')
    expect(v4.outputs[0].showLast).toBe(9)
    // ten positionals on v5 is `editable`, not a window
    expect(rowsOf(`${H}plot(close, "A", color.red, 1, plot.style_line, false, 0, 0, false, true)\n`).outputs[0].showLast).toBe(undefined)
  })

  it('a constant and an input fold to the number', () => {
    const t = rowsOf(`${H}n = 4\nm = input.int(6, "Bars")\nplot(close, "A", show_last = n * 2)\nplot(open, "B", show_last = m)\n`)
    expect(t.outputs.map((o) => o.showLast)).toEqual([8, 6])
  })

  it('`show_last = na` is no window; `trackprice` is still listed as not carried', () => {
    const t = rowsOf(`${H}plot(close, "A", show_last = na, trackprice = true)\n`)
    expect(t.outputs[0].showLast).toBe(undefined)
    // nothing was asked for, so nothing is listed as not carried for it
    expect(chartOnly(t).some((m) => m.includes('show_last'))).toBe(false)
    expect(chartOnly(t).some((m) => m.includes('trackprice'))).toBe(true)
  })

  it('a window that is not a whole number of bars is not carried, and is listed as not carried (never guessed)', () => {
    const t = rowsOf(`${H}plot(close, "A", show_last = -3)\nplot(open, "B", show_last = 2.5)\n`)
    expect(t.outputs.map((o) => o.showLast)).toEqual([undefined, undefined])
    expect(chartOnly(t).filter((m) => m.includes('show_last')).length).toBe(2)
  })

  it('a candle keeps its own rule: nothing is carried on its rows, and since engine 152 it is drawn, so no longer named', () => {
    const t = rowsOf(`${H}plotcandle(open, high, low, close, "K", show_last = 3)\n`)
    expect(t.outputs.every((o) => o.showLast === undefined)).toBe(true)
    expect(chartOnly(t).some((m) => m.includes('show_last'))).toBe(false)
  })
})

const hostDoor = (source) => memberPaneDefinition({ source, id: 'u_member-pane-sl', name: 'sl' })
function runtimeDoor(source) {
  vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
  vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
  __permitRuntimePaneForTests()
  __allowEveryRuntimeScriptForTests()
  __forceRuntimeLaneForTests(true)
  return memberPaneDefinition({ source, id: 'u_member-pane-sl', name: 'sl' })
}
const shown = (d) => (d.definition.plots || []).filter((p) => p.hidden !== true).map((p) => [p.label, p.showLast])

describe('both lanes carry it on the row', () => {
  const SRC = `${H}plot(close, "Whole")\nplot(open, "Tail", show_last = 5)\nplotshape(close > open, "Mark", show_last = 1)\n`

  it('the host lane', () => {
    const d = hostDoor(SRC)
    expect(d.ok, d.reason).toBe(true)
    expect(d.lane || 'host').toBe('host')
    expect(shown(d)).toEqual([['Whole', undefined], ['Tail', 5], ['Mark', 1]])
    expect(validateDefinition(d.definition).errors || []).toEqual([])
  })

  it('the per-bar lane, the same three rows with the same windows', () => {
    const d = runtimeDoor(SRC)
    expect(d.ok, d.reason).toBe(true)
    expect(d.lane).toBe('runtime')
    expect(shown(d)).toEqual([['Whole', undefined], ['Tail', 5], ['Mark', 1]])
  })

  it('with an offset, both are on the row (the binder applies the offset, then the window)', () => {
    const d = hostDoor(`${H}plot(close, "Both", offset = -2, show_last = 5)\n`)
    const [p] = d.definition.plots
    expect([p.displace, p.showLast]).toEqual([-2, 5])
  })
})
