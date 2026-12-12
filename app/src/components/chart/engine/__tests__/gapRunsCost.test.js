// ⭐⭐ (2026-12-12) A LINE WITH GAPS COSTS WHAT CHANGED. It is one render series per valued run (`gapRuns.js`), and an opening range
// is one run a day: 385 of them a plot on 30,000 5-minute bars, every one set again on each tick of the newest bar.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as registry from '../nativeRegistry'
import { createBinder } from '../binder'
import { addInstance } from '../instanceControls'
import { mergeChartSettings } from '../../chartDefaults'
import { memberPaneDefinition } from '../../builder/memberPane/memberPaneDefinition'
import { runsFrom, sameRun } from '../gapRuns'
import { createFakeChart } from './fakeChart'

// 20 runs of 6 bars, 6 blank bars between them (the first half hour of each hour)
const BARS = Array.from({ length: 240 }, (_, i) => ({ t: 1_780_315_200 + i * 300, o: 10, h: 11, l: 9, c: 10 + i / 100, v: 1 }))
const SRC = '//@version=5\nindicator("g", overlay=true)\nplot(minute < 30 ? close : na, "Half hour", style=plot.style_linebr)'

let fake
let sync
let binder
beforeEach(() => {
  vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
  registry.installUserDefinitions([memberPaneDefinition({ source: SRC, id: 'u_gap', name: 'g' }).definition])
  fake = createFakeChart()
  binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
  const cs = addInstance(mergeChartSettings({}), 'u_gap', registry)
  const instances = cs.indicatorInstances.filter((i) => i.defId === 'u_gap')
  sync = (bars, over = {}) => {
    const from = fake.calls.length
    binder.sync({ enabled: true, cs, instances, registry, bars, tf: '5', sym: 'SPY', symbol: { ticker: 'SPY', exchange: 'AMEX' },
      newestBarIsForming: false, adjustTime: (t) => t, plan: { fresh: true }, applyData: (s, d) => s.setData(d),
      resolvePlacement: () => ({ paneIndex: 0, scaleId: 'u_gap', scaleOptions: {} }), ...over })
    const calls = fake.calls.slice(from)
    return { set: calls.filter((c) => c.method === 'setData').length, removed: calls.filter((c) => c.method === 'removeSeries').length }
  }
})
afterEach(() => { registry.uninstallUserDefinition('u_gap'); vi.unstubAllEnvs() })
const runs = () => binder.bindings()[0].runData
const starts = () => runs().map((r) => r[0].time)
const tick = (bars) => [...bars.slice(0, -1), { ...bars[bars.length - 1], c: 99 }]

describe('a line of 20 runs', () => {
  it('CONTROL: is drawn as its newest run and the 19 before it', () => {
    expect(sync(BARS).set).toBe(20)
    expect(runs()).toHaveLength(19)
    expect(runs().every((r) => r.length === 6)).toBe(true)
  })
  it('⭐⭐ a tick of the newest bar sets the newest run only', () => {
    sync(BARS)
    expect(sync(tick(BARS))).toEqual({ set: 1, removed: 0 })
    expect(runs()).toHaveLength(19)
  })
  it('a run that changed is set again, and no other', () => {
    sync(BARS)
    expect(sync(BARS.map((b, i) => (i === 14 ? { ...b, c: 50 } : b)))).toEqual({ set: 2, removed: 0 })
    expect(runs()[1].some((p) => p.value === 50)).toBe(true)
  })
  it('⭐⭐ only the runs the window reaches are drawn, and going whole brings the rest back', () => {
    const from = BARS[12 * 15 + 3].t                           // inside the sixteenth run
    expect(sync(BARS, { plotWindowFrom: from }).set).toBe(5)
    expect(starts()).toEqual([15, 16, 17, 18].map((k) => BARS[12 * k].t))
    const whole = sync(BARS)
    expect(whole.removed).toBe(0)
    expect(whole.set).toBe(15 + 1)                             // the fifteen it lacked, and the newest run's own series
    expect(starts()).toEqual(Array.from({ length: 19 }, (_, k) => BARS[12 * k].t))
  })
  it('a window that moves on drops the runs behind it', () => {
    sync(BARS)
    expect(sync(BARS, { plotWindowFrom: BARS[12 * 15].t }).removed).toBe(15)
    expect(starts()).toEqual([15, 16, 17, 18].map((k) => BARS[12 * k].t))
  })
})

describe('the two questions', () => {
  it('a run the window cuts through stays, one that ends before it goes, and no window keeps all', () => {
    const list = [[{ time: 1 }, { time: 2 }], [{ time: 4 }, { time: 6 }], [{ time: 8 }]]
    expect(runsFrom(list, 5)).toEqual(list.slice(1))
    expect(runsFrom(list, null)).toBe(list)
    expect(runsFrom(list, '2026-01-01')).toEqual(list)
  })
  it('a run is the same only where every point is, colour included', () => {
    const a = [{ time: 1, value: 2 }, { time: 2, value: 3, color: 'red' }]
    expect(sameRun(a, a.map((p) => ({ ...p })))).toBe(true)
    expect(sameRun(a, [a[0], { ...a[1], color: 'blue' }])).toBe(false)
    expect(sameRun(a, [a[0], { time: 2, value: 3 }])).toBe(false)
    expect(sameRun(a, a.slice(0, 1))).toBe(false)
    expect(sameRun(undefined, a)).toBe(false)
  })
})
