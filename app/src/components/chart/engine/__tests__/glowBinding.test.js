// app/src/components/chart/engine/__tests__/glowBinding.test.js — visual step 15
//
// The neon glow's lifecycle on a pooled series, as `fillBinding.test.js` holds the fill's:
// attached once for an output whose member entry glows, reused on the next pass, detached when
// the glow is cleared or the series takes another tenant; nothing attached without it.
import { describe, it, expect } from 'vitest'
import { createBinder } from '../binder'
import { createFakeChart } from './fakeChart'

const BARS = Array.from({ length: 4 }, (_, i) => ({ t: 1700000000 + i * 60, c: 10 + i }))
const lineDef = (id) => ({ id, schemaVersion: 2, label: id, inputs: [],
  plots: [{ key: 'v', label: 'V', style: 'line', color: '#2962FF', legend: { decimals: 2 } }] })
const COLUMNS = { v: [3, 4, 5, 6] }

function harness(defs) {
  const fake = createFakeChart()
  const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
  const registry = {
    getDefinition: (id) => defs.get(id) || null,
    computeFor: () => COLUMNS,
    hasAnyFinite: (col) => Array.isArray(col) && col.some(Number.isFinite),
    columnKeys: (d) => (d.plots || []).map((p) => p.key),
  }
  const run = (instances) => binder.sync({ enabled: true, instances, registry, bars: BARS, adjustTime: (t) => t,
    plan: { fresh: true }, applyData: (series, data) => series.setData(data),
    resolvePlacement: () => ({ paneIndex: 1, scaleId: 's', scaleOptions: {} }) })
  const count = (m) => fake.calls.filter((c) => c.method === m).length
  return { run, count }
}
const inst = (defId, glow) => ({ instanceId: `inst:${defId}`, defId, inputs: {},
  ...(glow ? { presentation: { plots: { v: { glow: true } } } } : {}) })

describe('the neon glow attaches once and follows its output', () => {
  it('a glowing output attaches one primitive, reused on the next passes', () => {
    const { run, count } = harness(new Map([['u_l', lineDef('u_l')]]))
    run([inst('u_l', true)]); run([inst('u_l', true)]); run([inst('u_l', true)])
    expect(count('attachPrimitive')).toBe(1)
    expect(count('detachPrimitive')).toBe(0)
  })
  it('no glow attaches nothing (the control)', () => {
    const { run, count } = harness(new Map([['u_l', lineDef('u_l')]]))
    run([inst('u_l', false)])
    expect(count('attachPrimitive')).toBe(0)
  })
  it('clearing the glow (another Look) detaches it', () => {
    const { run, count } = harness(new Map([['u_l', lineDef('u_l')]]))
    run([inst('u_l', true)])
    run([inst('u_l', false)])
    expect(count('detachPrimitive')).toBe(1)
  })
})
