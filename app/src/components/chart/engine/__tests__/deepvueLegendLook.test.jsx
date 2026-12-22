// @vitest-environment jsdom
// ⭐ (2026-12-22, the 8-marker scoring against Deepvue's own pictures) TWO DEEPVUE LEGEND LOOKS, through the real path: a
// ported program, the lane, its definition, the binder, the legend's chips (`legendChips`), the chip a member sees.
//   311 (ATR-adjusted outperformance arrows): its marker's base colour is rgba(0, 0, 0, 0) (each arrow takes its band's
//     colour), and Deepvue's legend shows the name with NO colour swatch.
//   238 at its defaults draws nothing, and Deepvue's legend shows its swatch, the name and one grey placeholder (an
//     empty-set sign): never a number, never an error. ⭐ (2026-12-22, owner ruling) UCT prints the same muted ∅ in the
//     value cell (`IndicatorChip`'s na mark); it was an empty cell.
// The binder harness is `deepvueLegendCarry.test.js`'s.
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import { createBinder } from '../binder'
import { legendChips } from '../readout'
import { legendRows } from '../../legend/legendRows'
import IndicatorChip from '../../legend/IndicatorChip'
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

let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())
afterEach(() => cleanup())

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
const deepvue = (name, outputs, compute) => `var __dvH = { name: ${JSON.stringify(name)}, pane: "price", timeframes: [], symbols: [], reqs: {} };
globalThis.__dvDef = { name: ${JSON.stringify(name)}, panel: 'overlay', outputs: ${outputs}, compute: (bar) => (${compute}) };
indicator(deepvue(function () { return globalThis.__dvDef; }, __dvH));`

/** The chip row a member sees for a ported program, off the crosshair. */
function rowOf(src, id) {
  const { binder, def, inst } = boundOf(src, id)
  const chips = legendChips(binder.bindings(), null, (k) => (k === def.id ? def : null), [inst])
  const rows = legendRows(chips.filter((c) => c.instanceId === 'i1'))
  expect(rows.length, 'the program has a legend row').toBeGreaterThan(0)
  const { container } = render(<IndicatorChip chip={rows[0].chip} more={rows[0].more} grid onMenu={() => {}} />)
  return { container, def }
}
const valueCell = (container) => container.querySelector('[class*="chipGridVal"]')
const painted = (container) => [...container.querySelectorAll('[style]')].map((el) => el.getAttribute('style'))
  .filter((s) => /--chip-color|background/.test(s))

describe("a Deepvue program's legend row", () => {
  it('CONTROL: a line with a value on the bar prints its number, never the na mark', () => {
    const { container } = rowOf(deepvue('Exit Levels', `{ stop: { type: 'line', color: '#FF5252', label: 'Stop' } }`, '{ stop: 100 + bar.index }'), 'u_dvlegend05')
    expect(valueCell(container).textContent).toMatch(/^\d+\.\d+$/)
    expect(container.querySelector('[data-na-value]')).toBeNull()
  })
  it('311: a program that only draws markers (base colour transparent) shows its name alone: no swatch, no value', () => {
    const src = deepvue('Outperformance Arrows',
      `{ arrow: { type: 'marker', shape: 'arrow_up', color: 'rgba(0, 0, 0, 0)', size: 7, location: 'absolute' } }`,
      `{ arrow: bar.index % 4 === 0 ? 95 : null, arrow_color: bar.index % 4 === 0 ? '#0035C7' : null }`)
    const { container, def } = rowOf(src, 'u_dvlegend01')
    expect(def.plots.find((p) => p.key === 'arrow').color).toMatch(/^(rgba\(0, ?0, ?0, ?0\)|#0{6}00|transparent)$/i)
    expect(container.textContent).toContain('Outperformance Arrows')
    expect(painted(container), 'no swatch').toEqual([])
    expect(valueCell(container).textContent, 'a name-only chip has no value, and no na mark').toBe('')
    expect(container.querySelector('[data-na-value]')).toBeNull()
  })
  it('CONTROLS: a line row does paint its swatch, and a line whose colour is transparent does not', () => {
    const line = (colour, id) => rowOf(deepvue('Level', `{ lvl: { type: 'line', color: '${colour}', label: 'Level' } }`, '{ lvl: 100 + bar.index }'), id).container
    expect(painted(line('#0035C7', 'u_dvlegend02')).length).toBeGreaterThan(0)
    cleanup()
    expect(painted(line('rgba(0, 0, 0, 0)', 'u_dvlegend04'))).toEqual([])
  })
  it('⭐ 238: a line that draws nothing shows its swatch, its name and a muted ∅: no number, no error', () => {
    const { container } = rowOf(deepvue('Exit Levels', `{ stop: { type: 'line', color: '#FF5252', label: 'Stop' } }`, '{ stop: null }'), 'u_dvlegend03')
    expect(container.textContent).toContain('Exit Levels')
    expect(painted(container).length).toBeGreaterThan(0)
    expect(valueCell(container).textContent).toBe('\u2205')
    expect(valueCell(container).querySelector('[data-na-value]').className).toMatch(/chipValNa/)
    expect(container.textContent).not.toMatch(/\d/)
    expect(container.textContent).not.toMatch(/error|unavailable|failed/i)
  })
})
