// ⭐⭐ (2026-12-21, MEASURED on Deepvue's real AMD charts, 1D and 5m) A DEEPVUE PROGRAM'S LINE, on a bar it is not drawn on,
// shows its LAST DRAWN VALUE at or before that bar in the legend (`gapRuns.carryAtFor`, `readout.chipsFrom`). Measured:
// #535's protective stop read 512.00 on the last 5 minute bar where the line is blank (last drawn 12-18 15:15); #500 kept a
// closed trade's entry, stop and target on the exit bar; #78's offset lines their last values. A marker is not carried
// (#535's 512.12 exit marker did not show). Every other indicator reads the bar it is on, as before.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { createBinder } from '../binder'
import { legendChips } from '../readout'
import { loadSandbox, runScript } from '../jsLane/jsSandbox.js'
import { definitionFromScript } from '../../builder/authoring/jsScriptAnswer.js'
import { withScriptReadings } from '../jsLane/scriptReadings.js'
import { resetScriptColumns, warmScriptLane } from '../scriptColumns'
import '../jsLane/install.js'

function harness() {
  const chart = {
    addSeries: (ctor, options, paneIndex) => {
      const series = {
        __data: [], ctor, options: { ...options }, paneIndex, __alive: true,
        setData: (d) => { series.__data = d },
        update: (p) => { series.__data = [...series.__data.slice(0, -1), p] },
        applyOptions: (o) => Object.assign(series.options, o),
        moveToPane: (i) => { series.paneIndex = i },
        priceScale: () => ({ applyOptions: () => {} }),
        createPriceLine: () => ({}), removePriceLine: () => {}, setMarkers: () => {},
        attachPrimitive: () => {}, detachPrimitive: () => {},
        data: () => series.__data,
      }
      return series
    },
    removeSeries: (sr) => { sr.__alive = false },
    panes: () => [{ paneIndex: () => 0, setHeight: () => {}, getHeight: () => 100 }],
    priceScale: () => ({ applyOptions: () => {} }),
  }
  const LWC = { LineSeries: 'LineSeries', HistogramSeries: 'HistogramSeries', CandlestickSeries: 'CandlestickSeries',
    BarSeries: 'BarSeries', AreaSeries: 'AreaSeries', BaselineSeries: 'BaselineSeries',
    LineStyle: { Solid: 0, Dotted: 1, Dashed: 2, LargeDashed: 3, SparseDotted: 4 }, LineType: { Simple: 0, WithSteps: 1 } }
  return { chart, LWC }
}

const BARS = Array.from({ length: 40 }, (_, i) => ({ t: 1_700_000_000 + i * 86400, o: 100, h: 102, l: 98, c: 100 + (i % 3), v: 1000 }))
const K = 25
// the stop is drawn to bar K and blank after it; `never` is drawn nowhere; the exit marker is on bar 30 only
const OUTPUTS = `{ stop: { type: 'line', color: '#F59E0B', label: 'Stop' }, never: { type: 'line', color: '#00BCD4', label: 'Never' },
    exit: { type: 'marker', shape: 'cross', color: '#EF4444', location: 'above_bar', label: 'Exit' } }`
const VALUES = `({ stop: bar.index <= ${K} ? 100 + bar.index : null, never: null, exit: bar.index === 30 ? 120 : null })`
const DEEPVUE = `var __dvH = { name: "Carry", pane: "price", timeframes: [], symbols: [], reqs: {} };
globalThis.__dvDef = { name: 'Carry', panel: 'overlay', outputs: ${OUTPUTS}, compute: (bar) => ${VALUES} };
indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));`
// the same lines as a plain UCT script (not Deepvue's): unchanged
const PLAIN = `indicator({ pane: 'price', outputs: ${OUTPUTS}, compute(bar) { return ${VALUES} } })`

let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())

function boundOf(src, id) {
  const r = runScript(Q, src, { bars: BARS })
  const def = withScriptReadings(definitionFromScript({ source: src }, r.meta, { id }))
  const cols = { ...r.columns }
  const inst = { instanceId: 'i1', defId: def.id, inputs: {}, hidden: false }
  const h = harness()
  const binder = createBinder({ chart: h.chart, LWC: h.LWC })
  binder.sync({ enabled: true, instances: [inst], cs: { indicatorInstances: [inst] },
    registry: { getDefinition: () => def, computeFor: () => cols, hasAnyFinite: () => true, columnKeys: (d) => d.plots.map((p) => p.key) },
    bars: BARS, sym: 'X', tf: 'D', adjustTime: (t) => t, plan: { fresh: true }, applyData: (s, d) => s.setData(d),
    resolvePlacement: () => ({ paneIndex: 0, scaleId: 'right', scaleOptions: null, autoscale: 'exclude' }), priceSeries: () => ({ __price: true }) })
  return { binder, def, inst, cols }
}
// (a chip with no value reads null: the legend prints no number)
/** The crosshair's seriesData at bar `i`, as the chart hands it: a row for each series with a point there. */
function hoverAt(binder, i) {
  const t = BARS[i].t
  const m = new Map([[{ candles: true }, { time: t, open: 1, high: 1, low: 1, close: 1 }]])
  for (const b of binder.bindings()) {
    const p = b.series.__data.find((d) => d.time === t)
    if (p) m.set(b.series, p)
  }
  return m
}
const chipsAt = ({ binder, def, inst }, i) => {
  const chips = legendChips(binder.bindings(), hoverAt(binder, i), (id) => (id === def.id ? def : null), [inst])
  return Object.fromEntries(chips.filter((c) => c.instanceId === 'i1').map((c) => [c.plotKey, c.value]))
}

describe('⭐⭐ a Deepvue program\'s line in the legend, on a bar it is not drawn on', () => {
  it('⭐⭐ THE CASE: shows its last drawn value (bar K\'s) on every later bar', () => {
    const b = boundOf(DEEPVUE, 'u_dvcarry')
    expect(chipsAt(b, K - 3).stop).toBe(100 + K - 3)                   // drawn there: its own value
    expect(chipsAt(b, K).stop).toBe(100 + K)
    for (const i of [K + 1, 30, BARS.length - 1]) expect(chipsAt(b, i).stop, `bar ${i}`).toBe(100 + K)
    expect(Number.isFinite(b.cols.stop[K + 1])).toBe(false)             // (the line really is blank there)
  })
  it('a line drawn nowhere up to the bar shows no value', () => {
    const b = boundOf(DEEPVUE, 'u_dvcarry2')
    for (const i of [0, K + 5, BARS.length - 1]) expect(Number.isFinite(chipsAt(b, i).never), `bar ${i}`).toBe(false)
  })
  it('a MARKER is not carried: on a bar without its mark it shows nothing', () => {
    const b = boundOf(DEEPVUE, 'u_dvcarry3')
    expect(Number.isFinite(b.cols.exit[30])).toBe(true)
    expect(Number.isFinite(chipsAt(b, 35).exit)).toBe(false)
    const exit = b.binder.bindings().find((x) => x.plotKey === 'exit')
    if (exit) expect(exit.carryAt).toBe(undefined)
  })
})

describe('CONTROL: every other indicator reads the bar it is on, as before', () => {
  it('the same line in a plain UCT script shows nothing where it is blank', () => {
    const b = boundOf(PLAIN, 'u_plaincarry')
    expect(chipsAt(b, K).stop).toBe(100 + K)
    expect(Number.isFinite(chipsAt(b, K + 3).stop)).toBe(false)
    expect(b.binder.bindings().some((x) => typeof x.carryAt === 'function')).toBe(false)
  })
})
