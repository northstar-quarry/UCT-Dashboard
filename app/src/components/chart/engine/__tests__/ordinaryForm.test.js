// ⭐⭐ (2026-12-12) ONE SAVED SCRIPT, THE LANE ITS CHART CAN DRAW (`engine/ordinaryForm.js`). A costly script is saved as a
// bar-by-bar document, which starts at the symbol's listing and drew nothing on any intraday chart. There the chart draws
// the script's ordinary form under the same id, plots and settings; where the listing is held, the saved document, untouched.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { memberPaneDefinition } from '../../builder/memberPane/memberPaneDefinition'
import * as registry from '../nativeRegistry'
import { __permitRuntimePaneForTests } from '../runtimePaneGate'
import { __allowEveryRuntimeScriptForTests } from '../runtimeKill'
import { __setHeldWithholdsForTests, __ignoreHeldWithholdsForTests } from '../heldWithholds'
import { sha256Hex } from '../ast/parse'
import { hostLaneRunsOffThread, isHostLanePending } from '../hostLaneAsync'
import { astLaneColumns } from '../astColumns'
import { createBinder } from '../binder'
import { addInstance } from '../instanceControls'
import { mergeChartSettings } from '../../chartDefaults'
import { createFakeChart } from './fakeChart'
import { runtimeColumnsFor, setStartTaintEnabled } from '../runtime/runtimeColumns'
import {
  chartWantsOrdinaryForm, definitionOfInstance, ordinaryFormOf, ORDINARY_PENDING, registerOrdinaryFormBuilder,
  registryForChart, withInputDefault,
} from '../ordinaryForm'

const OPENING_RANGE = `//@version=5
indicator("Opening range", overlay=true)
minutes = input.int(15, "Minutes", minval=5)
var float orh = na
var float orl = na
var int start = na
newDay = ta.change(time("D")) != 0
if newDay
    start := time
    orh := high
    orl := low
else if time - start < minutes * 60000
    orh := math.max(orh, high)
    orl := math.min(orl, low)
plot(orh, "High")
plot(orl, "Low")`
const SESSION_RANGE = `//@version=5
indicator("Session range", overlay=true)
sess = input.session("0930-0945", "Range")
var float hi = na
var float lo = na
inside = not na(time(timeframe.period, sess))
if inside and not inside[1]
    hi := high
    lo := low
else if inside
    hi := math.max(hi, high)
    lo := math.min(lo, low)
plot(hi, "High")
plot(lo, "Low")`
const FIRST_HOUR = `//@version=5
indicator("First hour", overlay=true)
sess = input.session("0930-1600", "Session")
inside = not na(time(timeframe.period, sess))
var int start = na
var float hi = na
var float lo = na
if inside and not inside[1]
    start := time
    hi := high
    lo := low
else if inside and time - start < 3600000
    hi := math.max(hi, high)
    lo := math.min(lo, low)
plot(not na(start) ? hi : na, "High")
plot(not na(start) ? lo : na, "Low")`
/** `days` regular sessions of 5-minute bars (78 a day from 09:30 New York, June), weekdays only; each bar's high is its own. */
const DAYS = 12
const BARS = (() => {
  const out = []
  for (let d = 0, day = Date.UTC(2026, 5, 1); d < DAYS; day += 86400000) {
    const wd = new Date(day).getUTCDay()
    if (wd === 0 || wd === 6) continue
    for (let i = 0; i < 78; i++) {
      const c = 500 + d + i / 10
      out.push({ t: day / 1000 + 13.5 * 3600 + i * 300, o: c, h: c + 1, l: c - 1, c, v: 1000 })
    }
    d += 1
  }
  return out
})()
const INTRADAY = { tf: '5', bars: BARS, newestBarIsForming: false, symbol: { ticker: 'SPY', exchange: 'AMEX' }, sym: 'SPY' }
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }

let saved
let landed
let builds
beforeEach(async () => {
  vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
  vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
  __permitRuntimePaneForTests()
  __allowEveryRuntimeScriptForTests()
  __ignoreHeldWithholdsForTests()
  const { installed } = registry.installUserDefinitions([memberPaneDefinition({ source: OPENING_RANGE, id: 'u_or', name: 'Mine' }).definition])
  saved = installed[0]
  landed = vi.fn()
  builds = []
  // the ordinary form is for a script whose run is refused here: so it is in every case below but the last block's
  registry.registerRuntimeLane(runtimeColumnsFor)
  setStartTaintEnabled(false)
  registerOrdinaryFormBuilder(async (source) => { builds.push(source); return memberPaneDefinition({ source }) }, landed)
})
afterEach(() => {
  registerOrdinaryFormBuilder(null)
  registry.uninstallUserDefinition('u_or')
  registry.registerRuntimeLane(null)
  setStartTaintEnabled(true)
  __ignoreHeldWithholdsForTests()
  vi.unstubAllEnvs()
})
const inst = (inputs = {}) => ({ instanceId: 'i1', defId: 'u_or', inputs })
const drawnOn = (ctx, inputs) => {
  const view = registryForChart(registry, ctx)
  const def = definitionOfInstance(view, inst(inputs))
  return { view, def, cols: view.computeFor(def, ctx.bars, inputs, ctx) }
}

describe('which charts ask', () => {
  it('⭐ every chart that does not start at the listing, and a daily one only once its whole history is in', () => {
    for (const tf of ['1', '5', '60', 'W', 'M']) expect(chartWantsOrdinaryForm({ tf, bars: BARS }), tf).toBe(true)
    expect(chartWantsOrdinaryForm({ tf: 'D', bars: new Array(600) })).toBe(false)
    expect(chartWantsOrdinaryForm({ tf: 'D', bars: new Array(12500) })).toBe(true)
    for (const tf of ['D', 'W', '5']) expect(chartWantsOrdinaryForm({ tf, bars: new Array(12500), historyFromListing: true }), tf).toBe(false)
  })
  it('⛔ a chart from the listing reads the page\'s own registry and nothing is built', () => {
    expect(registryForChart(registry, { tf: 'D', bars: BARS, historyFromListing: true })).toBe(registry)
    expect(builds).toEqual([])
  })
})

describe('the saved document on a 5-minute chart', () => {
  it('CONTROL: it is the bar-by-bar document, and no other form of it is asked of a document that is not one', () => {
    expect(saved.compute.kind).toBe('runtime')
    expect(saved.meta.runtimeHistory).toBe('listing')
    const ast = memberPaneDefinition({ source: '//@version=5\nindicator("x")\nplot(close)' }).definition
    expect(ordinaryFormOf(ast, {})).toBe(null)
    expect(builds).toEqual([])
  })
  it('⭐⭐ computes while the form is built, then draws the opening range, off the chart\'s thread, under the same id and plots', async () => {
    const first = drawnOn(INTRADAY)
    expect(first.def).toBe(registry.getDefinition('u_or'))
    expect(first.cols).toEqual({})
    expect(registry.runtimeRunPendingOf(first.def, first.cols)).toMatchObject({ what: 'values' })
    await settle()
    expect(landed).toHaveBeenCalledTimes(1)
    const { view, def, cols } = drawnOn(INTRADAY)
    expect(def).not.toBe(saved)
    expect(def).toBe(definitionOfInstance(view, inst()))          // one object: the chart's memos hold
    expect(view).toBe(registryForChart(registry, INTRADAY))
    expect([def.id, def.compute.kind, def.meta.name]).toEqual(['u_or', 'ast', 'Mine'])
    expect(def.plots.map((p) => p.key)).toEqual(saved.plots.map((p) => p.key))
    expect(hostLaneRunsOffThread(def)).toBe(true)
    // installed as a saved document is: its colours resolve to the script's own
    const raw = ordinaryFormOf(saved, {})
    expect(def).toEqual(registry.validateUserDefinitions([raw]).defs[0])
    expect(def).not.toEqual(raw)                                   // CONTROL: installing it changes it
    // each session's high of its first three bars (15 minutes), on its last bar
    // (from the fourth day: an earlier value has not settled whatever it was before the chart)
    for (let d = 4; d < DAYS; d++) expect(cols[def.plots[0].key][d * 78 + 77], `day ${d}`).toBeCloseTo(500 + d + 0.2 + 1, 10)
    expect(registry.getDefinition('u_or')).toBe(saved)            // the stored document is never changed
    expect(builds).toHaveLength(1)
  })
  it('⭐⭐ a setting the formulas folded is drawn at the member\'s value, not the script\'s', async () => {
    const range = memberPaneDefinition({ source: SESSION_RANGE, id: 'u_sr', name: 'Range' }).definition
    const doc = registry.installUserDefinitions([range]).installed[0]
    expect(doc.compute.kind).toBe('runtime')
    const high = async (inputs) => {
      for (let i = 0; i < 2; i++) { ordinaryFormOf(doc, inputs); await settle() }
      const view = registryForChart(registry, INTRADAY)
      view.computeFor(doc, BARS, inputs, INTRADAY)                                // the run, refused here
      const def = definitionOfInstance(view, { instanceId: 'i2', defId: 'u_sr', inputs })
      return view.computeFor(def, BARS, inputs, INTRADAY)[def.plots[0].key][5 * 78 + 77]
    }
    try {
      expect(await high({})).toBeCloseTo(505 + 0.2 + 1, 10)                       // three bars, as written
      expect(ordinaryFormOf(doc, {}).inputs.some((i) => i.key === 'sess'), 'CONTROL: the formulas hold it').toBe(false)
      expect(await high({ sess: '0930-1000' })).toBeCloseTo(505 + 0.5 + 1, 10)    // six
      expect(await high({ sess: '0930-0945' })).toBeCloseTo(505 + 0.2 + 1, 10)
    } finally { registry.uninstallUserDefinition('u_sr') }
  })
  it('⛔ a script with no ordinary form, or one that draws another picture, keeps the document and its refusal', async () => {
    const other = [
      () => ({ ok: false, reason: 'no' }),
      () => memberPaneDefinition({ source: '//@version=5\nindicator("x", overlay=true)\nplot(high, "High")' }),
      () => { throw new Error('the worker died') },
    ]
    for (const build of other) {
      registerOrdinaryFormBuilder(async () => build(), landed)
      drawnOn(INTRADAY)
      await settle()
      const { def } = drawnOn(INTRADAY)
      expect(def).toBe(saved)
      expect(ordinaryFormOf(saved, {})).toBe(null)
    }
  })
  it('⛔ a script with an element held for differing from TradingView is never drawn by its formulas instead', () => {
    __setHeldWithholdsForTests({ scripts: [{ sha256: sha256Hex(OPENING_RANGE), withholds: [{ door: 'runtime', scope: 'output', title: 'High', evidence: ['cap'] }] }] })
    expect(ordinaryFormOf(saved, {})).toBe(null)
    expect(builds).toEqual([])
  })
  it('two scripts are built one after the other, each once', async () => {
    let running = 0
    let most = 0
    registerOrdinaryFormBuilder(async (source) => {
      running += 1; most = Math.max(most, running)
      await settle()
      running -= 1
      return memberPaneDefinition({ source })
    }, landed)
    for (let i = 0; i < 3; i++) { ordinaryFormOf(saved, {}); ordinaryFormOf({ ...saved, compute: { ...saved.compute, source: `${OPENING_RANGE}\n` } }, {}) }
    for (let i = 0; i < 20; i++) await settle()
    expect(most).toBe(1)
    expect(landed).toHaveBeenCalledTimes(2)
    expect(ordinaryFormOf(saved, {})).not.toBe(ORDINARY_PENDING)
  })
})

it('⭐⭐ a first-hour range is drawn on a long 5-minute history as on a short one', () => {
  // ⚰️ the proof that the bar before the chart does not matter was priced in advance (12,000,000 steps), and past it every bar
  // was withheld: the same script drew on 5,000 bars and nothing on 12,000
  const form = memberPaneDefinition({ source: FIRST_HOUR }).costRoute.ordinary
  const drawn = (days) => {
    const bars = []
    for (let d = 0, day = Date.UTC(2025, 5, 2); d < days; day += 86400000) {
      if (new Date(day).getUTCDay() % 6 === 0) continue
      for (let i = -6; i < 84; i++) {                          // half an hour either side of the session too
        const c = 500 + Math.sin(d + i / 9)
        bars.push({ t: day / 1000 + 13.5 * 3600 + i * 300, o: c, h: c + 1, l: c - 1, c, v: 9 })
      }
      d += 1
    }
    const cols = astLaneColumns(form, bars, {}, { ...INTRADAY, bars })
    return Object.values(cols).map((c) => bars.length - Array.from(c).filter(Number.isFinite).length)
  }
  expect(drawn(130)).toEqual(drawn(30))                         // the same first bars wait, and no others
  expect(drawn(30)[0]).toBeLessThan(300)
}, 60000)

describe('on the chart itself (the real binder)', () => {
  const chart = () => {
    registry.registerRuntimeLane(runtimeColumnsFor)
    const fake = createFakeChart()
    const binder = createBinder({ chart: fake.chart, LWC: fake.LWC })
    const cs = addInstance(mergeChartSettings({}), 'u_or', registry)
    const instances = (cs.indicatorInstances || []).filter((i) => i.defId === 'u_or')
    const sync = (over) => {
      const from = fake.calls.length
      binder.sync({ enabled: true, cs, instances, registry, ...INTRADAY, adjustTime: (t) => t, plan: { fresh: true },
        applyData: (series, data) => series.setData(data),
        resolvePlacement: () => ({ paneIndex: 0, scaleId: 'u_or', scaleOptions: {} }),
        createObjectLayer: () => ({ set: () => {}, clear: () => {} }), ...over })
      // the points each plot was given (a line with gaps is drawn in pieces: summed)
      return fake.calls.slice(from).filter((c) => c.method === 'setData')
        .reduce((n, c) => n + c.args[0].filter((p) => p && Number.isFinite(p.value)).length, 0)
    }
    return { sync }
  }
  it('⭐⭐ one saved script draws on the 5-minute chart once its form is in, and from the listing on the daily one', async () => {
    const c = chart()
    expect(c.sync()).toBe(0)
    await settle()
    const five = c.sync()
    expect(five).toBeGreaterThan(BARS.length * 2 * 0.6)
    const days = Array.from({ length: 420 }, (_, i) => new Date(Date.UTC(2024, 0, 1) + i * 86400000)).filter((d) => d.getUTCDay() % 6 !== 0)
      .map((d, i) => ({ t: d.toISOString().slice(0, 10), o: 10, h: 11 + i, l: 9, c: 10, v: 1 }))
    expect(c.sync({ tf: 'D', bars: days, historyFromListing: true })).toBeGreaterThan(days.length)
    expect(c.sync()).toBe(five)                                // and back
    expect(builds).toHaveLength(1)
  })
})

describe('⭐⭐ a run that can settle its values from the chart\'s own bars is drawn, and nothing is built', () => {
  beforeEach(() => setStartTaintEnabled(true))
  it('the opening range, at once, from the first day whose start the chart can see against a whole day before it', () => {
    const { def, cols } = drawnOn({ ...INTRADAY, bars: BARS.map((b) => ({ ...b })) })   // (bars no refused run is held for)
    expect(def).toBe(saved)
    const high = cols[def.plots[0].key]
    for (let d = 2; d < DAYS; d++) expect(high[d * 78 + 77], `day ${d}`).toBeCloseTo(500 + d + 0.2 + 1, 10)
    expect(high.slice(0, 2 * 78).every(Number.isNaN), 'the day the chart starts in, and the one measured against it').toBe(true)
    expect(builds).toEqual([])
  })
  it('at the member\'s own setting, live', () => {
    const { def, cols } = drawnOn(INTRADAY, { minutes: 30 })
    expect(cols[def.plots[0].key][5 * 78 + 77]).toBeCloseTo(505 + 0.5 + 1, 10)
  })
  it('⛔ a script with drawings goes to its ordinary form at once: the run withholds them', () => {
    const { installed } = registry.installUserDefinitions([memberPaneDefinition({ source: `${OPENING_RANGE}\nif newDay\n    label.new(bar_index, high, "day")`, id: 'u_lab', name: 'L' }).definition])
    try {
      expect(installed[0].compute.kind).toBe('runtime')
      const view = registryForChart(registry, INTRADAY)
      expect(view.computeFor(installed[0], BARS.map((b) => ({ ...b })), {}, INTRADAY), 'its run is not drawn').toEqual({})
      expect(ordinaryFormOf(installed[0], {})).toBe(ORDINARY_PENDING)
    } finally { registry.uninstallUserDefinition('u_lab') }
  })
  it('⭐⭐ a live tick keeps the picture, series and all, until the run lands', () => {
    let busy = false
    registry.registerRuntimeLane((...a) => (busy ? {} : runtimeColumnsFor(...a)))
    const view = registryForChart(registry, INTRADAY)
    const first = view.computeFor(saved, BARS.map((b) => ({ ...b })), {}, INTRADAY)
    const tick = [...BARS.slice(0, -1), { ...BARS[BARS.length - 1], c: 600 }]
    busy = true
    const held = view.computeFor(saved, tick, {}, INTRADAY)
    expect(isHostLanePending(held)).toBe(true)
    expect(Array.from(held.value)).toEqual(Array.from(first.value))
    expect(view.computeFor(saved, tick, { minutes: 30 }, INTRADAY), 'never another setting\'s picture').toEqual({})
    const other = registryForChart(registry, { ...INTRADAY, sym: 'QQQ' })
    expect(other.computeFor(saved, tick, {}, { ...INTRADAY, sym: 'QQQ' }), 'nor another symbol\'s').toEqual({})
    busy = false
    expect(isHostLanePending(view.computeFor(saved, tick, {}, INTRADAY))).toBe(false)
  })
  it.each([['runtime:time-budget', true], ['runtime:request', true], ['runtime:awaiting-pick', false]])('a run stopped by %s: the ordinary form is asked for: %s', (guard, asks) => {
    registry.registerRuntimeLane(() => { throw Object.assign(new Error('stopped'), { guard }) })
    const view = registryForChart(registry, { ...INTRADAY, sym: `S${guard}` })
    const cols = view.computeFor(saved, BARS.map((b) => ({ ...b })), {}, INTRADAY)
    if (asks) expect([Object.keys(cols), registry.columnErrors(cols)], 'computing, not refused').toEqual([[], {}])
    else expect(registry.columnErrors(cols).value.guard).toBe(guard)
  })
  it('a run refused on a short chart is asked again once the chart holds half as many bars again', async () => {
    const short = { ...INTRADAY, bars: BARS.slice(0, 60) }     // not one whole day: nothing is settled
    expect(drawnOn(short).cols).toEqual({})
    await settle()
    expect(drawnOn(short).def.compute.kind).toBe('ast')
    expect(drawnOn(INTRADAY).def).toBe(saved)
  })
  it('a refusal holds for every symbol on that timeframe', async () => {
    const lane = vi.fn(() => { throw Object.assign(new Error('stopped'), { guard: 'runtime:history-start' }) })
    registry.registerRuntimeLane(lane)
    drawnOn({ ...INTRADAY, sym: 'ONE' })
    await settle()
    lane.mockClear()
    registry.registerRuntimeLane(lane)
    expect(drawnOn({ ...INTRADAY, sym: 'TWO' }).def.compute.kind).toBe('ast')
    expect(lane).not.toHaveBeenCalled()
    registry.registerRuntimeLane(lane)                             // (building the form put the real one back)
    drawnOn({ ...INTRADAY, sym: 'TWO', tf: '15', bars: BARS.map((b) => ({ ...b })) })
    expect(lane).toHaveBeenCalledTimes(1)
  })
  describe('a slow first run', () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }))
    afterEach(() => vi.useRealTimers())
    const slow = (sym) => {
      const state = { busy: true }
      const lane = () => registry.registerRuntimeLane((...a) => (state.busy ? {} : runtimeColumnsFor(...a)))
      lane()
      // (building a form puts the real lane back)
      registerOrdinaryFormBuilder(async (source) => { builds.push(source); const built = memberPaneDefinition({ source }); lane(); return built }, landed)
      const ctx = { ...INTRADAY, sym, bars: BARS.map((b) => ({ ...b })) }
      return { state, ctx, ask: () => drawnOn(ctx) }
    }
    it('is raced by the ordinary form, which is drawn when it lands first', async () => {
      const { ask } = slow('R1')
      ask()
      expect(builds, 'not before its time').toEqual([])
      vi.advanceTimersByTime(399); ask(); await settle()
      expect(builds).toEqual([])
      vi.advanceTimersByTime(1)
      expect(landed, 'the chart is asked again').toHaveBeenCalled()
      ask()
      await settle()
      expect(builds).toHaveLength(1)
      ask()
      const { def, cols } = ask()
      expect(def.compute.kind).toBe('ast')
      expect(Object.keys(cols).length).toBeGreaterThan(0)
    })
    it('is drawn when it lands first, and its later ticks are not raced', async () => {
      const { state, ctx, ask } = slow('R2')
      const view = registryForChart(registry, ctx)
      ask()
      vi.advanceTimersByTime(400); state.busy = false
      expect(Object.keys(ask().cols).length).toBeGreaterThan(0)
      state.busy = true
      vi.advanceTimersByTime(5000); ask()
      view.computeFor(saved, ctx.bars, { minutes: 30 }, ctx)      // nor is another setting's
      await settle()
      expect(builds).toEqual([])
      expect(ask().def).toBe(saved)
    })
    it('a timeframe switch is never raced: the chart waits for its run, as before the race (a switch is never slower)', async () => {
      const { state, ctx, ask } = slow('R3')
      ask()
      vi.advanceTimersByTime(400); state.busy = false
      expect(Object.keys(ask().cols).length).toBeGreaterThan(0)    // the first load: the run landed first
      state.busy = true
      const other = { ...ctx, tf: '15', bars: ctx.bars.map((b) => ({ ...b })) }
      drawnOn(other)
      vi.advanceTimersByTime(5000); drawnOn(other)
      await settle()
      expect(builds, 'no ordinary form built for the switch').toEqual([])
      expect(drawnOn(other).def).toBe(saved)
    })
  })
})

describe('a setting written into the script', () => {
  it.each([
    ['a = input.int(15, "A")', 15, 30, 'a = input.int(30, "A")'],
    ['float a = input.float(defval = 1.5, title="A")', 1.5, 2, 'float a = input.float(defval = 2, title="A")'],
    ['a = input.session("0930-1000", "S")', '0930-1000', '0930-1030', 'a = input.session("0930-1030", "S")'],
    ['a = input(true)', true, false, 'a = input(false)'],
  ])('%s', (src, was, now, want) => { expect(withInputDefault(`x = 1\n${src}\nplot(x)`, 'a', was, now)).toBe(`x = 1\n${want}\nplot(x)`) })
  it.each([
    ['not where the default is computed', 'a = input.int(5 * 3, "A")', 15],
    ['not where it is another value than the document says', 'a = input.int(20)', 15],
    ['not where it is written twice', 'a = input.int(15)\na = input.int(15)', 15],
    ['not where it is a source', 'a = input.source(close)', 'close'],
  ])('⛔ %s', (_n, src, was) => { expect(withInputDefault(src, 'a', was, 30)).toBe(null) })
  it('⛔ nor with a value that could end the text', () => {
    expect(withInputDefault('a = input.string("x")', 'a', 'x', 'y") plot(1')).toBe(null)
  })
})
