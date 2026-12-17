// ⭐⭐ (2026-12-15, failure map: the model reached for a marker coloured bar by bar three ways in three ideas -- a colour
// string, { value, color } and barColor -- and each was refused or dropped) Pine's plotshape takes a series colour; a JS
// marker declared barColor: true returns { value, color } and each glyph is drawn in its own bar's colour.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { loadSandbox, runScript, ScriptLaneError } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer.js'
import { validateDefinition } from './defSchema'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { createBinder } from './binder'
import { createFakeChart } from './__tests__/fakeChart'
import './jsLane/install.js'

const BARS = Array.from({ length: 60 }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100, h: 102, l: 98, c: i % 2 ? 101 : 99, v: 1000 }))
let Q
beforeAll(async () => { Q = await loadSandbox(); await warmScriptLane() })
beforeEach(() => resetScriptColumns())

const SRC = `indicator({ pane: 'price', outputs: { m: { type: 'marker', position: 'below', shape: 'arrowUp', color: '#2962ff', barColor: true } },
  compute(bar) { return { m: bar.index % 5 === 0 ? { value: true, color: bar.close > bar.open ? '#26a69a' : '#ef5350' } : false } } })`
const refusal = (source) => { try { runScript(Q, source, { bars: BARS }); return null } catch (e) { return e instanceof ScriptLaneError ? e.code : String(e) } }

describe('a marker coloured bar by bar', () => {
  it('⭐ THE CASE: each glyph reaches the chart in its own bar\'s colour', () => {
    const r = runScript(Q, SRC, { bars: BARS })
    const def = definitionFromScript({ source: SRC }, r.meta, { id: 'u_jsmcolour01' })
    expect(validateDefinition(def).errors || []).toEqual([])
    const fake = createFakeChart()
    const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
    const layers = []
    const cols = {}; for (const [k, v] of Object.entries(r.columns)) cols[k] = v
    binder.sync({ enabled: true, instances: [{ instanceId: 'i1', defId: def.id, inputs: {} }],
      registry: { getDefinition: () => def, computeFor: () => cols, hasAnyFinite: () => true, columnKeys: (d) => d.plots.map((p) => p.key) },
      bars: BARS, adjustTime: (t) => t, plan: { fresh: true }, applyData: (s, d) => s.setData(d),
      resolvePlacement: () => ({ paneIndex: 0, scaleId: 'right', scaleOptions: {} }), priceSeries: () => ({ __price: true }),
      createSeriesMarkers: (series, first) => { const l = { series, sets: [first] }; layers.push(l); return { setMarkers: (m) => l.sets.push(m) } } })
    const marks = layers.flatMap((l) => l.sets[l.sets.length - 1] || [])
    expect(marks.length).toBe(12)
    const byTime = new Map(BARS.map((b) => [b.t, b]))
    for (const m of marks) {
      const b = byTime.get(m.time)
      expect(String(m.color).toLowerCase()).toBe(b.c > b.o ? '#26a69a' : '#ef5350')
    }
  })
  it('a value marker coloured bar by bar takes { value: price, color }', () => {
    const src = SRC.replace("position: 'below'", "position: 'value'").replace('{ value: true, color:', '{ value: bar.low, color:').replace(': false } }', ': null } }')
    const r = runScript(Q, src, { bars: BARS })
    expect(Array.from(r.columns.m__at).filter((v) => Number.isFinite(v)).length).toBe(12)
  })
  it('CONTROL: without barColor an object or a colour string is still refused by name', () => {
    expect(refusal(SRC.replace(', barColor: true', ''))).toBe('script:output')
    expect(refusal(SRC.replace(', barColor: true', '').replace("{ value: true, color: bar.close > bar.open ? '#26a69a' : '#ef5350' }", "'#26a69a'"))).toBe('script:output')
  })
})
