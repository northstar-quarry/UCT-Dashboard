// ⭐⭐ (2026-11-29, the chart's boot garbage) A NATIVE INDICATOR'S COLUMNS ARE COMPUTED ONCE PER BARS ARRAY, FOR EVERY
// BINDER. The chart in front, its hidden double-buffer layer and the preparer of the next rows each have a binder; since
// #3210 they read the same bars array, and each computed the same natives over it (a Moving Average column is 128 KB at
// 16k rows; ~100 computes per /charts open). Two binders on two fake charts, one registry:
//   • the second binder on the same bars computes NO native (red on 9e141b2e27: it computed every one);
//   • what it hands the renderer is exactly what an independent binder (the switch off) hands it;
//   • a param change, a basis change (re-adjusted values) or a session change (another bars array) recomputes.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createBinder, sharedColumnStats, __resetSharedColumnsForTests } from './binder'
import { createFakeChart, makeBars } from './__tests__/fakeChart'
import * as nativeRegistry from './nativeRegistry'
import { clearServerColumns } from './serverCompute'
import { __setNeighborFramesForTests, __resetNeighborFramesStatsForTests } from '../neighborFrames'

const inst = (defId, extra = {}) => ({ instanceId: `legacy:${defId}`, defId, inputs: {}, hidden: false, ...extra })
const MAS = (p = [10, 21, 50, 200]) => p.map((period, i) => inst('movingAverage', { instanceId: `ma:${i}`, inputs: { source: 'close', period } }))
const MIXED = () => [
  inst('rsi'),
  inst('macd'),
  inst('bb'),
  ...MAS(),
  // a dependent: an average OF the RSI (its source is the RSI's column, shared too)
  inst('movingAverage', { instanceId: 'ma:rsi', inputs: { source: '@legacy:rsi::rsi', period: 9 } }),
]
const placement = (instance) => ({ paneIndex: instance.defId === 'movingAverage' || instance.defId === 'bb' ? 0 : 1, scaleId: instance.defId })
const applyData = (plan) => (series, data) => { if (series && data && !plan.noop) series.setData(data) }
const ADJUST = (t) => (typeof t === 'number' ? t + 0 : t)
const ctxFor = ({ registry, instances, bars, sym = 'AAA', tf = 'D' }) => {
  const plan = { fresh: true }
  return { enabled: true, registry, instances, bars, sym, tf, cs: null, adjustTime: ADJUST, plan, applyData: applyData(plan), resolvePlacement: placement }
}
const handed = (fake) => fake.calls.filter((c) => c.on === 'series' || c.on === 'priceScale').map((c) => [c.method, JSON.stringify(c.args)])
function countingRegistry() {
  const calls = []
  const outs = []
  const reg = { ...nativeRegistry, computeFor: (def, ...rest) => { calls.push(def.id); const v = nativeRegistry.computeFor(def, ...rest); outs.push(v); return v } }
  return { reg, calls, outs }
}
/** An independent binder with the switch off (nothing shared), over these bars: what it hands the renderer. */
function independent(instances, bars) {
  __setNeighborFramesForTests(false)
  const fake = createFakeChart()
  createBinder({ chart: fake.chart, LWC: fake.LWC }).sync(ctxFor({ registry: nativeRegistry, instances, bars }))
  __setNeighborFramesForTests(true)
  return handed(fake)
}

const bars = makeBars(2000, 1_700_000_000)

beforeEach(() => { __resetNeighborFramesStatsForTests(); clearServerColumns(); __resetSharedColumnsForTests(); __setNeighborFramesForTests(true) })
afterEach(() => { __setNeighborFramesForTests(null); clearServerColumns() })

describe('two binders on the same bars (the chart in front and its hidden layer)', () => {
  it('the second computes 0 columns, and hands the renderer exactly what an independent compute does', () => {
    const want = independent(MIXED(), bars)
    const { reg, calls, outs } = countingRegistry()
    const f1 = createFakeChart()
    createBinder({ chart: f1.chart, LWC: f1.LWC }).sync(ctxFor({ registry: reg, instances: MIXED(), bars }))
    const first = calls.length
    expect(first).toBe(MIXED().length)   // non-vacuous: the first layer computed every instance
    const f2 = createFakeChart()
    createBinder({ chart: f2.chart, LWC: f2.LWC }).sync(ctxFor({ registry: reg, instances: MIXED(), bars }))
    expect(calls.length - first).toBe(0)
    expect(calls.filter((id) => id === 'movingAverage').length).toBe(5)   // the 5 averages, once
    expect(handed(f2)).toEqual(want)
    expect(handed(f1)).toEqual(want)
    // the shared column sets are frozen
    for (const o of outs) expect(Object.isFrozen(o)).toBe(true)
    expect(() => { outs[0].extra = new Float64Array(1) }).toThrow(TypeError)
    expect(sharedColumnStats().hits).toBeGreaterThanOrEqual(MIXED().length)
  })

  it('a param change recomputes only that instance, and equals an independent compute', () => {
    const { reg, calls } = countingRegistry()
    const f1 = createFakeChart()
    createBinder({ chart: f1.chart, LWC: f1.LWC }).sync(ctxFor({ registry: reg, instances: MAS(), bars }))
    const before = calls.length
    const changed = MAS([10, 21, 50, 100])
    const f2 = createFakeChart()
    createBinder({ chart: f2.chart, LWC: f2.LWC }).sync(ctxFor({ registry: reg, instances: changed, bars }))
    expect(calls.length - before).toBe(1)
    expect(handed(f2)).toEqual(independent(changed, bars))
  })

  it('a basis change (re-adjusted values: a new bars array) and a session change (another bars array) recompute everything', () => {
    const { reg, calls } = countingRegistry()
    const f1 = createFakeChart()
    createBinder({ chart: f1.chart, LWC: f1.LWC }).sync(ctxFor({ registry: reg, instances: MIXED(), bars }))
    // a split: every older bar's prices halved, a new array
    const adjusted = bars.map((b, i) => (i < 1500 ? { ...b, o: b.o / 2, h: b.h / 2, l: b.l / 2, c: b.c / 2 } : b))
    let before = calls.length
    const f2 = createFakeChart()
    createBinder({ chart: f2.chart, LWC: f2.LWC }).sync(ctxFor({ registry: reg, instances: MIXED(), bars: adjusted }))
    expect(calls.length - before).toBe(MIXED().length)
    expect(handed(f2)).toEqual(independent(MIXED(), adjusted))
    // the session filter: another array of (some of) the same rows
    const session = bars.filter((_, i) => i % 5 !== 0)
    before = calls.length
    const f3 = createFakeChart()
    createBinder({ chart: f3.chart, LWC: f3.LWC }).sync(ctxFor({ registry: reg, instances: MIXED(), bars: session }))
    expect(calls.length - before).toBe(MIXED().length)
    expect(handed(f3)).toEqual(independent(MIXED(), session))
  })

  it('with the switch off nothing is shared (every binder computes, as before)', () => {
    __setNeighborFramesForTests(false)
    const { reg, calls } = countingRegistry()
    for (let k = 0; k < 2; k++) {
      const f = createFakeChart()
      createBinder({ chart: f.chart, LWC: f.LWC }).sync(ctxFor({ registry: reg, instances: MAS(), bars }))
    }
    expect(calls.length).toBe(8)
  })
})

describe('the preparer files what the hidden layer then takes', () => {
  it('a row prepared by the front binder is computed 0 more times by the other layer set to that row', () => {
    const { reg, calls } = countingRegistry()
    const other = makeBars(1800, 1_690_000_000).map((b) => ({ ...b, c: b.c * 1.1 }))
    const f1 = createFakeChart()
    const front = createBinder({ chart: f1.chart, LWC: f1.LWC })
    front.sync(ctxFor({ registry: reg, instances: MIXED(), bars }))
    for (const _ of front.prepare({ bars: other, sym: 'BBB', points: false })) { /* drain */ }
    const before = calls.length
    expect(before).toBe(2 * MIXED().length)   // non-vacuous: the preparer computed the other row
    const f2 = createFakeChart()
    createBinder({ chart: f2.chart, LWC: f2.LWC }).sync(ctxFor({ registry: reg, instances: MIXED(), bars: other, sym: 'BBB' }))
    expect(calls.length - before).toBe(0)
    expect(handed(f2)).toEqual(independent(MIXED(), other))
  })
})
