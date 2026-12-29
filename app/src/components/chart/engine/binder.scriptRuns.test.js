// app/src/components/chart/engine/binder.scriptRuns.test.js
//
// ⭐⭐ (2026-12-27) WHAT A JAVASCRIPT INDICATOR IS COMPUTED WITH, FOR A READER BESIDE THE CHART (`binder.scriptRuns()`).
// The Code tab's "Look inside a bar" runs the member's program with the reads the chart hands it; the binder is the only
// place that knows them (the other symbols' bars, the daily bars, the chart's session). This holds what it hands out to
// the context it computes with: the SAME object shape, built by the same thunk.
//   S1 a script instance is listed with its bars, its settings and a context equal to the one its compute was handed
//   S2 it is listed on a pass that recomputed nothing (the memo's pass), still equal
//   S3 an indicator that is not a script is never listed
//   S4 an instance taken off the chart is no longer listed
import { describe, it, expect } from 'vitest'
import { createBinder } from './binder'
import { createFakeChart, makeBars } from './__tests__/fakeChart'
import * as nativeRegistry from './nativeRegistry'

const SCRIPT = { schemaVersion: 1, id: 'u_scriptruns01', version: 1,
  compute: { kind: 'script', fn: 'script:u_scriptruns01', rev: 1, source: 'indicator({ outputs: { a: {} }, compute(bar) { return { a: bar.close } } })', data: [] },
  meta: { name: 'S', shortName: 'S', category: 'Custom' }, placement: { target: 'pane', pane: { height: 0.2 } }, inputs: [],
  plots: [{ key: 'a', label: 'a', style: 'line', role: 'primary' }] }
const bars = makeBars(120, 1_700_000_000)
const scriptInst = { instanceId: 'i:script', defId: SCRIPT.id, inputs: { len: 5 }, hidden: false }
const rsiInst = { instanceId: 'legacy:rsi', defId: 'rsi', inputs: {}, hidden: false }

function spyRegistry() {
  const ctxs = []
  const reg = { ...nativeRegistry,
    getDefinition: (id) => (id === SCRIPT.id ? SCRIPT : nativeRegistry.getDefinition(id)),
    computeFor: (def, b, inputs, ctx) => { if (def === SCRIPT) ctxs.push(ctx); return def === SCRIPT ? { a: Float64Array.from(b, (x) => x.c) } : nativeRegistry.computeFor(def, b, inputs, ctx) } }
  return { reg, ctxs }
}
const secondary = new Map([['SPY', { status: 'available', bars }]])
const exchangeOf = () => null
const ctxFor = (registry, instances) => ({ enabled: true, registry, instances, bars, sym: 'AAA', tf: 'D', extended: true, secondary,
  symbol: { ticker: 'AAA', exchange: 'NASDAQ' }, exchangeOf,
  adjustTime: (t) => t, plan: { fresh: true }, applyData: (s, d) => s && d && s.setData(d),
  resolvePlacement: (i) => ({ paneIndex: 1, scaleId: i.defId }) })

describe('binder.scriptRuns(): what each JavaScript indicator is computed with', () => {
  it('S1 lists a script with its bars, settings and the context its compute was handed', () => {
    const { reg, ctxs } = spyRegistry()
    const fake = createFakeChart()
    const b = createBinder({ chart: fake.chart, LWC: fake.LWC })
    b.sync(ctxFor(reg, [scriptInst, rsiInst]))
    expect(ctxs.length).toBe(1)
    const runs = b.scriptRuns()
    expect(runs.length).toBe(1)                                    // S3: the RSI is not a script
    const run = runs[0]
    expect(run).toMatchObject({ instanceId: 'i:script', defId: SCRIPT.id, source: SCRIPT.compute.source, inputs: { len: 5 } })
    expect(run.bars).toBe(bars)
    expect(run.registry).toBe(reg)
    const handed = run.ctx()
    expect(handed).toEqual(ctxs[0])
    expect(handed.secondary).toBe(secondary)                       // the chart's own reads, not a copy
    expect(handed).toMatchObject({ sym: 'AAA', tf: 'D', extended: true })
  })

  it('S2 still lists it on a pass that recomputed nothing', () => {
    const { reg, ctxs } = spyRegistry()
    const fake = createFakeChart()
    const b = createBinder({ chart: fake.chart, LWC: fake.LWC })
    b.sync(ctxFor(reg, [scriptInst]))
    b.sync(ctxFor(reg, [scriptInst]))
    expect(ctxs.length).toBe(1)                                    // the second pass is the memo's
    expect(b.scriptRuns().length).toBe(1)
    expect(b.scriptRuns()[0].ctx()).toEqual(ctxs[0])
  })

  it('S4 an instance taken off the chart is no longer listed', () => {
    const { reg } = spyRegistry()
    const fake = createFakeChart()
    const b = createBinder({ chart: fake.chart, LWC: fake.LWC })
    b.sync(ctxFor(reg, [scriptInst, rsiInst]))
    expect(b.scriptRuns().length).toBe(1)
    b.sync(ctxFor(reg, [rsiInst]))
    expect(b.scriptRuns()).toEqual([])
  })
})
