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
import * as nativeRegistry from '../nativeRegistry'
import { superTrend } from '../../technicalStudies'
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
const N = BARS.length
const K = 25
const DAY = 86400
// stop: drawn to bar K, blank after (coloured bar by bar: green on even bars, red on odd); never: drawn nowhere; gap: drawn
// to bar 10, blank 11..20, drawn again from 21; val: a reading-only value; exit: a marker on bar 30 only; sh: drawn every
// bar, displaced 3 bars ahead
const OUTPUTS = `{ stop: { type: 'line', color: '#F59E0B', label: 'Stop', barColor: true },
    never: { type: 'line', color: '#00BCD4', label: 'Never' }, gap: { type: 'line', color: '#AB47BC', label: 'Gap' },
    val: { type: 'value', legend: true, label: 'Val' },
    exit: { type: 'marker', shape: 'cross', color: '#EF4444', location: 'above_bar', label: 'Exit' },
    sh: { type: 'line', color: '#26A69A', label: 'Shifted', offset: 3 } }`
const VALUES = `({ stop: bar.index <= ${K} ? { value: 100 + bar.index, color: bar.index % 2 ? '#ef5350' : '#26a69a' } : null,
    never: null, gap: bar.index <= 10 || bar.index >= 21 ? 200 + bar.index : null, val: bar.index <= ${K} ? 300 + bar.index : null,
    exit: bar.index === 30 ? 120 : null, sh: 400 + bar.index })`
const DEEPVUE = `var __dvH = { name: "Carry", pane: "price", timeframes: [], symbols: [], reqs: {} };
globalThis.__dvDef = { name: 'Carry', panel: 'overlay', outputs: ${OUTPUTS}, compute: (bar) => ${VALUES} };
indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));`
// the same lines as a plain UCT script (not Deepvue's): unchanged
const PLAIN = `indicator({ pane: 'price', outputs: { stop: { type: 'line', color: '#F59E0B', label: 'Stop' } },
  compute(bar) { return { stop: bar.index <= ${K} ? 100 + bar.index : null } } })`

let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())

function boundOf(src, id, bars = BARS, plotsOf = (ps) => ps, extra = {}) {
  const r = runScript(Q, src, { bars: BARS })
  const made = withScriptReadings(definitionFromScript({ source: src }, r.meta, { id }))
  const def = { ...made, plots: plotsOf(made.plots) }
  const cols = { ...r.columns }
  const inst = { instanceId: 'i1', defId: def.id, inputs: {}, hidden: false }
  const h = harness()
  const binder = createBinder({ chart: h.chart, LWC: h.LWC })
  binder.sync({ enabled: true, instances: [inst], cs: { indicatorInstances: [inst] },
    registry: { getDefinition: () => def, computeFor: () => cols, hasAnyFinite: () => true, columnKeys: (d) => d.plots.map((p) => p.key) },
    bars, sym: 'X', tf: 'D', adjustTime: (t) => t, plan: { fresh: true }, applyData: (s, d) => s.setData(d),
    resolvePlacement: () => ({ paneIndex: 0, scaleId: 'right', scaleOptions: null, autoscale: 'exclude' }), priceSeries: () => ({ __price: true }), ...extra })
  return { binder, def, inst, cols }
}
// (a chip with no value reads null: the legend prints no number)
/** The crosshair's seriesData at time `t`, as the chart hands it: the candles' row, and a row for each series with a point there. */
function hoverAtTime(binder, t, candle = true) {
  const m = new Map(candle ? [[{ candles: true }, { time: t, open: 1, high: 1, low: 1, close: 1 }]] : [])
  for (const b of binder.bindings()) {
    const p = b.series.__data.find((d) => d.time === t)
    if (p) m.set(b.series, p)
  }
  return m
}
const chipsOf = ({ binder, def, inst }, seriesData) => {
  const chips = legendChips(binder.bindings(), seriesData, (id) => (id === def.id ? def : null), [inst])
  return Object.fromEntries(chips.filter((c) => c.instanceId === 'i1').map((c) => [c.plotKey, c]))
}
const chipsAt = (b, i) => chipsOf(b, hoverAtTime(b.binder, BARS[i].t))
/** the chip of `key` must EXIST (a missing chip would pass a "no value" check vacuously) */
const chip = (chips, key) => { expect(chips[key], `no chip for ${key}: ${Object.keys(chips)}`).toBeTruthy(); return chips[key] }

describe('⭐⭐ a Deepvue program\'s line in the legend, on a bar it is not drawn on', () => {
  it('⭐⭐ THE CASE: shows its last drawn value (bar K\'s) on every later bar', () => {
    const b = boundOf(DEEPVUE, 'u_dvcarry')
    expect(chip(chipsAt(b, K - 3), 'stop').value).toBe(100 + K - 3)
    expect(chip(chipsAt(b, K), 'stop').value).toBe(100 + K)
    for (const i of [K + 1, 30, N - 1]) expect(chip(chipsAt(b, i), 'stop').value, `bar ${i}`).toBe(100 + K)
    expect(Number.isFinite(b.cols.stop[K + 1])).toBe(false)             // (the line really is blank there)
  })
  it('⭐⭐ off the crosshair (the legend at rest): the last drawn value, never the blank last bar', () => {
    const b = boundOf(DEEPVUE, 'u_dvcarry_off')
    expect(chip(chipsOf(b, null), 'stop').value).toBe(100 + K)
  })
  it('⭐⭐ in the empty space right of the last candle, and on a forming bar not yet run: the last drawn value', () => {
    const b = boundOf(DEEPVUE, 'u_dvcarry_right')
    expect(chip(chipsOf(b, hoverAtTime(b.binder, BARS[N - 1].t + 3 * DAY)), 'stop').value).toBe(100 + K)
    expect(chip(chipsOf(b, new Map()), 'stop').value).toBe(100 + K)           // no row at all under the cursor
    // a forming bar the chart holds and the script has not been run on (its columns are one bar short)
    const forming = [...BARS, { t: BARS[N - 1].t + DAY, o: 100, h: 101, l: 99, c: 100, v: 1 }]
    const f = boundOf(DEEPVUE, 'u_dvcarry_forming', forming)
    expect(chip(chipsOf(f, hoverAtTime(f.binder, forming[N].t)), 'stop').value).toBe(100 + K)
  })
  it('the carried value wears the colour of the bar it was drawn on (a line coloured bar by bar)', () => {
    const b = boundOf(DEEPVUE, 'u_dvcarry_col')
    const want = K % 2 ? '#ef5350' : '#26a69a'
    expect(chip(chipsAt(b, K + 3), 'stop').color.toLowerCase()).toBe(want)
    expect(chip(chipsOf(b, null), 'stop').color.toLowerCase()).toBe(want)
  })
  it('"at or before": a line that resumes after a gap carries the run before the gap, then reads its own value', () => {
    const b = boundOf(DEEPVUE, 'u_dvcarry_gap')
    expect(chip(chipsAt(b, 15), 'gap').value).toBe(210)
    expect(chip(chipsAt(b, 25), 'gap').value).toBe(225)
    expect(chip(chipsAt(b, 5), 'gap').value).toBe(205)
  })
  it('a line displaced ahead: the value drawn on each bar (3 bars back), and past the end the one drawn on the last bar', () => {
    const b = boundOf(DEEPVUE, 'u_dvcarry_sh')
    expect(chip(chipsAt(b, 10), 'sh').value).toBe(400 + 10 - 3)
    expect(chip(chipsAt(b, N - 1), 'sh').value).toBe(400 + N - 1 - 3)
    expect(chip(chipsOf(b, hoverAtTime(b.binder, BARS[N - 1].t + 30 * DAY)), 'sh').value).toBe(400 + N - 1 - 3)
    expect(chip(chipsOf(b, null), 'sh').value).toBe(400 + N - 1 - 3)
    expect(Number.isFinite(chip(chipsAt(b, 1), 'sh').value)).toBe(false)               // nothing drawn there yet
  })
  it('with a plot window starting after the line\'s last drawn bar, the value still carries (a line joined across blanks)', () => {
    // (`sparse: false`: a line that does not break at its blanks, whose points are otherwise built from the window start)
    const joined = (ps) => ps.map((p) => (p.key === 'stop' ? { ...p, sparse: false } : p))
    const b = boundOf(DEEPVUE, 'u_dvcarry_win', BARS, joined, { plotWindowFrom: BARS[30].t })
    expect(b.binder.bindings().find((x) => x.plotKey === 'stop').series.__data[0].time).toBe(BARS[30].t)   // (windowed)
    expect(chip(chipsAt(b, 35), 'stop').value).toBe(100 + K)
    expect(chip(chipsOf(b, null), 'stop').value).toBe(100 + K)
  })
  it('a line drawn nowhere up to the bar shows no value', () => {
    const b = boundOf(DEEPVUE, 'u_dvcarry2')
    for (const i of [0, K + 5, N - 1]) expect(Number.isFinite(chip(chipsAt(b, i), 'never').value), `bar ${i}`).toBe(false)
    expect(Number.isFinite(chip(chipsOf(b, null), 'never').value)).toBe(false)
  })
  it('a MARKER is not carried: on a bar without its mark it shows nothing', () => {
    const b = boundOf(DEEPVUE, 'u_dvcarry3')
    expect(Number.isFinite(b.cols.exit[30])).toBe(true)
    const exit = b.binder.bindings().find((x) => x.plotKey === 'exit')
    expect(exit, 'the marker has a binding').toBeTruthy()
    expect(exit.carryAt).toBe(undefined)
    const c = chipsAt(b, 35).exit
    expect(c === undefined || !Number.isFinite(c.value)).toBe(true)
  })
  it('a reading-only VALUE output is not carried (Deepvue was not measured for one)', () => {
    // (a Deepvue port's value output is hidden today; a def that reads one, as a script's `type: 'value', legend: true` is
    // read, must still not be carried)
    const b = boundOf(DEEPVUE, 'u_dvcarry_val', BARS, (ps) => ps.map((p) => (p.key === 'val'
      ? { ...p, hidden: false, readingOnly: true, lastValueVisible: false, legend: { decimals: 2, label: 'Val' } } : p)))
    const val = b.binder.bindings().find((x) => x.plotKey === 'val')
    expect(val, 'the value output has a binding').toBeTruthy()
    expect(val.carryAt).toBe(undefined)
    expect(chip(chipsAt(b, K), 'val').value).toBe(300 + K)
    expect(Number.isFinite(chip(chipsAt(b, K + 3), 'val').value)).toBe(false)
  })
})

describe('CONTROL: every other indicator reads the bar it is on, as before', () => {
  it('the same line in a plain UCT script shows nothing where it is blank', () => {
    const b = boundOf(PLAIN, 'u_plaincarry')
    expect(chip(chipsAt(b, K), 'stop').value).toBe(100 + K)
    expect(Number.isFinite(chip(chipsAt(b, K + 3), 'stop').value)).toBe(false)
    expect(b.binder.bindings().some((x) => typeof x.carryAt === 'function')).toBe(false)
  })
  it('a BUILT-IN indicator (SuperTrend): the inactive side has no value, and nothing is carried', () => {
    const SB = Array.from({ length: 160 }, (_, i) => { const c = 100 + 12 * Math.sin(i / 14); return { t: 1_700_000_000 + i * DAY, o: c - 0.2, h: c + 0.8, l: c - 0.8, c, v: 1e6 } })
    const ST = { instanceId: 'st', defId: 'superTrend', inputs: {}, hidden: false }
    const h = harness()
    const binder = createBinder({ chart: h.chart, LWC: h.LWC })
    binder.sync({ enabled: true, registry: nativeRegistry, instances: [ST], bars: SB, cs: { indicatorInstances: [ST] },
      sym: 'X', tf: 'D', adjustTime: (t) => t,
      resolvePlacement: () => ({ paneIndex: 0, scaleId: 'right', scaleOptions: null, autoscale: 'exclude' }) })
    const r = superTrend(SB, 10, 3)
    const up = r.direction.findIndex((d, i) => d === 1 && i > 20)
    const down = r.direction.findIndex((d, i) => d === -1 && i > up)
    expect(down).toBeGreaterThan(up)
    expect(binder.bindings().some((x) => typeof x.carryAt === 'function')).toBe(false)
    const m = new Map([[{ candles: true }, { time: SB[down].t, open: 1, high: 1, low: 1, close: 1 }]])
    for (const x of binder.bindings()) { const p = x.series.__data.find((d) => d.time === SB[down].t); if (p) m.set(x.series, p) }
    const chips = legendChips(binder.bindings(), m, nativeRegistry, [ST]).filter((c) => c.instanceId === 'st')
    expect(chips.map((c) => c.plotKey)).toEqual(['down'])
  })
})
