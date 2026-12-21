// ⭐ (2026-12-21) three things a member reads off the legend and the marks:
//   1. a line coloured bar by bar wears the NEWEST bar's colour in the legend when the pointer is off the chart (the
//      binder recorded that colour and `chipsFrom` read it, but `engineChips` dropped it on the way);
//   2. a number that rounds to zero is "0.00", never "-0.00";
//   3. a marker that writes a percent output's value writes a percent, signed where the output is a result.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { engineChips, legendChips, chipValueText } from './readout'
import { markersFor, compactValue } from './markerPrimitive'
import { markerTextFormatOf, markerPercentText } from './markerValueText'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { withScriptReadings } from './jsLane/scriptReadings.js'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { createBinder } from './binder'
import { createFakeChart } from './__tests__/fakeChart'
import './jsLane/install.js'

const BARS = Array.from({ length: 40 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100, h: 102, l: 98, c: i % 2 ? 101 : 99, v: 1000 }))
let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())

/** A script through the sandbox and the real binder: `{def, bindings, fake}`. */
function bound(src, id) {
  const r = runScript(Q, src, { bars: BARS })
  // (installed as the registry installs it: every drawn value line reads in the legend)
  const def = withScriptReadings(definitionFromScript({ source: src }, r.meta, { id }))
  const fake = createFakeChart()
  const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
  const cols = { ...r.columns }
  const layers = []
  binder.sync({ enabled: true, instances: [{ instanceId: 'i1', defId: def.id, inputs: {} }],
    registry: { getDefinition: () => def, computeFor: () => cols, hasAnyFinite: () => true, columnKeys: (d) => d.plots.map((p) => p.key) },
    bars: BARS, adjustTime: (t) => t, plan: { fresh: true }, applyData: (s, d) => s.setData(d),
    createSeriesMarkers: (series, first) => { const l = { sets: [first] }; layers.push(l); return { setMarkers: (m) => l.sets.push(m) } },
    resolvePlacement: () => ({ paneIndex: 0, scaleId: 'right', scaleOptions: {} }), priceSeries: () => ({ __price: true }) })
  return { def, bindings: binder.bindings(), marks: layers.flatMap((l) => l.sets[l.sets.length - 1] || []), columns: cols }
}

const LAST = BARS[BARS.length - 1]
const NEWEST = LAST.c > LAST.o ? '#26a69a' : '#ef5350'
const SLOPE = `indicator({ name: 'Averages', pane: 'price', outputs: {
    a: { type: 'line', label: 'Fast', color: '#facc15', barColor: true }, b: { type: 'line', label: 'Slow', color: '#22d3ee' } },
  compute(bar) { return { a: { value: bar.close, color: bar.close > bar.open ? '#26a69a' : '#ef5350' }, b: bar.open } } })`

describe('the legend swatch of a line coloured bar by bar, with the pointer off the chart', () => {
  it('⭐ THE CASE: through the binder and `engineChips`, the chip wears the newest bar\'s colour, not the declared one', () => {
    const { def, bindings } = bound(SLOPE, 'u_swatch0001')
    const insts = [{ instanceId: 'i1', defId: def.id, inputs: {} }]
    for (const seriesData of [null, new Map()]) {
      const chips = engineChips(bindings, seriesData, () => def, insts)
      const fast = chips.find((c) => c.plotKey === 'a')
      expect(fast.value).toBe(LAST.c)
      expect(fast.color.toLowerCase()).toBe(NEWEST)
      expect(fast.color.toLowerCase()).not.toBe('#facc15')
    }
  })
  it('⭐ and so does the row the legend draws (`legendChips`)', () => {
    const { def, bindings } = bound(SLOPE, 'u_swatch0002')
    const chips = legendChips(bindings, null, () => def, [{ instanceId: 'i1', defId: def.id, inputs: {} }])
    expect(chips.find((c) => c.plotKey === 'a').color.toLowerCase()).toBe(NEWEST)
  })
  it('⛔ CONTROL: a line in one colour keeps its declared colour', () => {
    const { def, bindings } = bound(SLOPE, 'u_swatch0003')
    const chips = engineChips(bindings, null, () => def, [{ instanceId: 'i1', defId: def.id, inputs: {} }])
    expect(chips.find((c) => c.plotKey === 'b').color.toLowerCase()).toBe('#22d3ee')
  })
  it('⛔ CONTROL: under the pointer, the hovered bar\'s colour still wins over the newest bar\'s', () => {
    const { def, bindings } = bound(SLOPE, 'u_swatch0004')
    const a = bindings.find((b) => b.plotKey === 'a')
    const chips = engineChips(bindings, new Map([[a.series, { value: 99, color: '#123456' }]]), () => def, [{ instanceId: 'i1', defId: def.id, inputs: {} }])
    expect(chips.find((c) => c.plotKey === 'a').color).toBe('#123456')
  })
})

describe('a number that rounds to zero is zero', () => {
  it('⭐ the legend: "0.00%" and "0.0", never "-0.00%" or "-0.0"', () => {
    expect(chipValueText({ value: -0.001, decimals: 2, percent: true })).toBe('0.00%')
    expect(chipValueText({ value: -0.04, decimals: 1 })).toBe('0.0')
    expect(chipValueText({ value: -0.4, decimals: 0 })).toBe('0')
    expect(chipValueText({ value: -0, decimals: 2 })).toBe('0.00')
  })
  it('⭐ a marker\'s compact number: "0", never "-0"', () => {
    expect(compactValue(-0.001)).toBe('0')
    expect(compactValue(-0.004)).toBe('0')
  })
  it('⛔ CONTROL: a real negative keeps its minus, and every other number reads as before', () => {
    expect(chipValueText({ value: -0.54, decimals: 2, percent: true })).toBe('-0.54%')
    expect(chipValueText({ value: -0.06, decimals: 1 })).toBe('-0.1')
    expect(chipValueText({ value: 12.345, decimals: 2 })).toBe('12.35')
    expect(chipValueText({ value: 0, decimals: 2, percent: true })).toBe('0.00%')
    expect([compactValue(1234567), compactValue(45600), compactValue(12.345), compactValue(-0.5), compactValue(-0.54), compactValue(0.01), compactValue(2.5e9)])
      .toEqual(['1.2M', '45.6K', '12.35', '-0.5', '-0.54', '0.01', '2.5B'])
  })
})

const TRADES = (res) => `indicator({ name: 'Model trades', pane: 'price', outputs: {
    out: { type: 'marker', label: 'Exit', position: 'above', shape: 'circle', color: '#9ca3af', text: 'res' },
    res: ${res} },
  compute(bar) { const v = [0.48, -0.54, -0.001, 0, 12.5][bar.index % 5]; return { out: bar.index >= 30, res: v } } })`

describe('a marker that writes a percent output\'s value writes a percent', () => {
  it('⭐ THE CASE: an output named as a result in percent: signed, two decimals, "%", and zero with no sign', () => {
    const { def, marks } = bound(TRADES(`{ type: 'value', label: 'Result %' }`), 'u_mktext0001')
    const exit = def.plots.find((p) => p.key === 'out')
    expect(markerTextFormatOf(def, exit.marker)).toEqual({ percent: true, signed: true, decimals: 2 })
    const texts = marks.map((m) => m.text)
    expect(texts.length).toBe(10)
    expect(texts.slice(0, 5)).toEqual(['+0.48%', '-0.54%', '0.00%', '0.00%', '+12.50%'])
  })
  it('⭐ a declared percent format and its own decimals; a level in percent takes no plus', () => {
    const { def, marks } = bound(TRADES(`{ type: 'value', label: 'Range used', format: 'percent', decimals: 1 }`), 'u_mktext0002')
    expect(markerTextFormatOf(def, def.plots.find((p) => p.key === 'out').marker)).toEqual({ percent: true, signed: false, decimals: 1 })
    expect(marks.slice(0, 5).map((m) => m.text)).toEqual(['0.5%', '-0.5%', '0.0%', '0.0%', '12.5%'])
  })
  it('⛔ CONTROL: an output that is no percent keeps the compact number', () => {
    const { def, marks } = bound(TRADES(`{ type: 'value', label: 'Points' }`), 'u_mktext0003')
    expect(markerTextFormatOf(def, def.plots.find((p) => p.key === 'out').marker)).toBeNull()
    expect(marks.slice(0, 5).map((m) => m.text)).toEqual(['0.48', '-0.54', '0', '0', '12.5'])
  })
  it('⛔ CONTROL: a named indicator whose name holds a % sign (%R, %B) is not a percent', () => {
    const { def } = bound(TRADES(`{ type: 'value', label: 'Williams %R' }`), 'u_mktext0004')
    expect(markerTextFormatOf(def, def.plots.find((p) => p.key === 'out').marker)).toBeNull()
  })
  it('⛔ CONTROL: a marker with fixed words, or none, has no value format', () => {
    expect(markerTextFormatOf({ plots: [] }, { text: 'Buy' })).toBeNull()
    expect(markerTextFormatOf({ plots: [{ key: 'x', valueFormat: 'percent' }] }, { textFrom: 'y' })).toBeNull()
    expect(markerTextFormatOf(null, null)).toBeNull()
  })
  it('the text itself: fixed words stay ahead of the value', () => {
    const out = markersFor({ column: [1, 1], times: [1, 2], color: '#fff', marker: { shape: 'circle', position: 'aboveBar', text: 'Exit' },
      textColumn: [1.234, -0.004], textFormat: { percent: true, signed: true, decimals: 2 } })
    expect(out.map((m) => m.text)).toEqual(['Exit +1.23%', 'Exit 0.00%'])
    expect(markerPercentText(NaN, { percent: true, signed: true, decimals: 2 })).toBe('')
    expect(markerPercentText(0.004, { percent: true, signed: true, decimals: 2 })).toBe('0.00%')
  })
})
