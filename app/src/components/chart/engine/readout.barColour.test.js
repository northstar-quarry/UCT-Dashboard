// ⭐ (2026-12-20, drive DV5502 lane_specific-D006: "the legend swatch stays purple while the line itself draws teal or red")
// a line coloured bar by bar: its legend chip wears the colour of the bar it reads, not the declared one
import { describe, it, expect } from 'vitest'
import { beforeAll, beforeEach } from 'vitest'
import { chipsFrom } from './readout'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { createBinder } from './binder'
import { createFakeChart } from './__tests__/fakeChart'
import './jsLane/install.js'

const DEF = { id: 'u_barcolour', plots: [{ key: 'obv', label: 'OBV', color: '#7e57c2', style: 'line', legend: {} }] }
const registry = (id) => (id === DEF.id ? DEF : null)
const chipOf = (entry, point) => {
  const series = {}
  const data = new Map(point ? [[series, point]] : [])
  return chipsFrom([{ defId: DEF.id, plotKey: 'obv', instanceId: 'i1', series, ...entry }], data, registry, () => ({}))[0]
}

describe('a bar-by-bar coloured line: the chip wears the bar\'s colour', () => {
  it('⭐ THE CASE: the hovered point\'s colour', () => {
    expect(chipOf({}, { value: 4, color: '#26a69a' }).color).toBe('#26a69a')
    expect(chipOf({}, { value: 4, color: '#ef5350' }).color).toBe('#ef5350')
  })
  it('⭐ off the crosshair (the developing-bar fallback): the newest point\'s colour', () => {
    expect(chipOf({ lastValue: 4, lastColor: '#ef5350' }, null).color).toBe('#ef5350')
  })
  it('⛔ CONTROL: a point without a colour, and a fallback without one, wear the declared colour', () => {
    expect(chipOf({}, { value: 4 }).color.toLowerCase()).toBe('#7e57c2')
    expect(chipOf({ lastValue: 4 }, null).color.toLowerCase()).toBe('#7e57c2')
  })
})

const BARS = Array.from({ length: 40 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100, h: 102, l: 98, c: i % 2 ? 101 : 99, v: 1000 }))
let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())

describe('the binder records the newest point\'s colour for the chip', () => {
  it('⭐ a JS line coloured bar by bar: the binding carries lastColor, the newest bar\'s colour', () => {
    const src = `indicator({ pane: 'own', outputs: { o: { type: 'line', color: '#7e57c2', barColor: true } },
  compute(bar) { return { o: { value: bar.close, color: bar.close > bar.open ? '#26a69a' : '#ef5350' } } } })`
    const r = runScript(Q, src, { bars: BARS })
    const def = definitionFromScript({ source: src }, r.meta, { id: 'u_barcolour02' })
    const fake = createFakeChart()
    const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
    const cols = {}; for (const [k, v] of Object.entries(r.columns)) cols[k] = v
    binder.sync({ enabled: true, instances: [{ instanceId: 'i1', defId: def.id, inputs: {} }],
      registry: { getDefinition: () => def, computeFor: () => cols, hasAnyFinite: () => true, columnKeys: (d) => d.plots.map((p) => p.key) },
      bars: BARS, adjustTime: (t) => t, plan: { fresh: true }, applyData: (s, d) => s.setData(d),
      resolvePlacement: () => ({ paneIndex: 1, scaleId: 'right', scaleOptions: {} }), priceSeries: () => ({ __price: true }) })
    const held = binder.bindings().find((b) => b.plotKey === 'o')
    const last = BARS[BARS.length - 1]
    expect(held && held.lastColor && held.lastColor.toLowerCase()).toBe(last.c > last.o ? '#26a69a' : '#ef5350')
  })
})
