// A script that reads which bars are on the screen (engine 153, `visibleBars.js`), and four forms measured beside it. Graded against
// TradingView: hist-check-550 (NYSE:RDDT 1D, taken with the chart dragged back in time), -551, -554 to -556, -558 to -561.
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { paste, walk, openDoor, closeDoor } from './memberDoorRun.js'
import { readsVisibleBars, visibleTimesOf, withVisibleBars, VISIBLE_LEFT, VISIBLE_RIGHT } from '../../visibleBars.js'
import { buildRuntimeIr } from '../../ast/pineRuntimeFrontend.js'
import { lowerIrProgram } from '../lowerIr.js'
import { execute } from '../vm.js'
import { createBinder } from '../../binder.js'
import { createFakeChart } from '../../__tests__/fakeChart.js'
import * as nativeRegistry from '../../nativeRegistry.js'
import { __setNeighborFramesForTests } from '../../../neighborFrames.js'
import { memberPaneDefinition } from '../../../builder/memberPane/memberPaneDefinition'
import { computeRuntimeColumns, setRuntimeRunner } from '../runtimeColumns'
import { workerRunner, resetRuntimeAsync } from '../runtimeAsync'
import { runtimeErrorNotices, resetRuntimeErrorNotices } from '../../runtimeErrorNotice'
import { registerPineLibrary, clearPineLibraries } from '../../ast/pineLibraryStore'
import { fixtureLibrary } from '../../ast/__tests__/libraryFixture.js'

beforeAll(openDoor)
afterAll(closeDoor)
afterEach(() => __setNeighborFramesForTests(null))

const capture = (n) => JSON.parse(readFileSync(path.resolve(process.cwd(), '..', `tests/fixtures/vendor/harness/hist-check-${n}-rddt-1d-2026-12-24.json`), 'utf8'))
const barsOf = (d) => d.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
const none = (x) => x === null || x === undefined || Number.isNaN(x)
const run = (d, opts) => {
  const bars = barsOf(d)
  const b = buildRuntimeIr(d.source.text, { bars, inputs: {}, tf: 'D', basePeriod: 'D', pane: true, historyFromListing: true, newestBarIsForming: false,
    symbol: { ticker: 'RDDT', exchange: 'NYSE' }, interpretOpts: { tf: 'D' }, ...opts })
  if (!b.ok) throw new Error(`${b.refusal.guard}: ${b.refusal.message}`)
  const p = lowerIrProgram(b.ir, { historyFromListing: true })
  return execute(p, { bars: bars.length, series: ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(bars, (x) => x[k])), columns: p.columns, confirmed: true,
    barTimes: bars.map((x) => x.t), historyFromListing: true, historyWindowBars: 5000 }, undefined, {}).outputs
}
const grade = (d, outputs) => {
  const rows = d.plotValues.rows
  expect(outputs).toHaveLength(d.plotValues.fields.length - 1)
  outputs.forEach((o, k) => {
    const col = o
    const off = rows.findIndex((r, i) => (none(r[k + 1]) || none(col[i]) ? none(r[k + 1]) !== none(col[i]) : Math.abs(r[k + 1] - col[i]) > 1e-7 * Math.max(1, Math.abs(col[i]))))
    expect(off < 0 ? null : [`plot ${k + 1}`, off, rows[off][k + 1], col[off]]).toBe(null)
  })
}

describe('graded bar by bar against TradingView', () => {
  it('hist-check-550: the first and the last bar in view, and what a script computes from them', () => {
    const d = capture(550)
    // where that chart's own time scale stood: 61.06 .. 277.33 of its newest 300 bars
    const times = visibleTimesOf({ from: 394 + 61.06060572727273, to: 394 + 277.333333 }, barsOf(d), 'D')
    expect(times).toEqual({ [VISIBLE_LEFT]: 1768401000000, [VISIBLE_RIGHT]: 1795530600000 })
    grade(d, run(d, { visibleBars: times }))
  })
  it('hist-check-551: `array.every` and `array.some` in v5, an empty list and a list of nothing but na', () => {
    const d = capture(551)
    grade(d, run(d, {}))
  })
  it.each([[554, 'the same two in v6, of an empty list too'], [555, 'in v5 beside `na`: it counts as false unless every element is one'],
    [556, 'a `max_bars_back` worked out from a name bounds nothing'], [558, 'v2: the past of a name declared further down'],
    [559, 'whole numbers past 2^53 are rounded as any other number is, and nothing is plotted from 1e100 up'], [560, 'v5: `%` is the exact remainder, of a fraction and of a negative too'], [561, 'the same in v6']])('hist-check-%i: %s', (n) => {
    const d = capture(n)
    grade(d, run(d, {}))
  })
  it('v2: … at a length a setting holds too, the same numbers as with the length written out', () => {
    const d = capture(558)
    const src = (n) => `//@version=2\nstudy("x")\nn = input(2)\nerr = abs(nz(est[${n}], close[1]) - close)\nest = nz(est[1], close[1]) + 0.3 * err\nplot(est)\n`
    const [a, b] = ['n', '2'].map((n) => run({ ...d, source: { ...d.source, text: src(n) } }, {}))
    expect(a[0].slice(5).every((x) => Number.isFinite(x))).toBe(true)
    expect(a).toEqual(b)
  })
})

describe('read through a library (2026-12-27)', () => {
  const LIB = 'PineCoders/VisibleChart/5'
  const lib = '//@version=6\nlibrary("VisibleChart")\nexport inView() =>\n    time >= chart.left_visible_bar_time and time <= chart.right_visible_bar_time\nexport highest() =>\n    var float h = na\n    if inView()\n        h := math.max(nz(h, high), high)\n    h\n'
  const byLibrary = `//@version=6\nindicator("x", overlay = true)\nimport ${LIB} as v\nplot(v.inView() ? 1 : 0)\nplot(v.highest())\n`
  const byHand = '//@version=6\nindicator("x", overlay = true)\ninView = time >= chart.left_visible_bar_time and time <= chart.right_visible_bar_time\nvar float h = na\nif inView\n    h := math.max(nz(h, high), high)\nplot(inView ? 1 : 0)\nplot(h)\n'
  beforeAll(() => registerPineLibrary(fixtureLibrary({ path: LIB, source: lib, licence: 'test-fixture', attribution: 'visible bars (test fixture)' })))
  afterAll(() => clearPineLibraries())
  it('the library\'s own lines read the bars in view, as the script\'s do', () => {
    const d = capture(550)
    const bars = barsOf(d)
    const times = visibleTimesOf({ from: 400, to: 520 }, bars, 'D')
    const [a, b] = [byLibrary, byHand].map((text) => run({ ...d, source: { ...d.source, text } }, { visibleBars: times }))
    expect(a[0].reduce((s, x) => s + x, 0)).toBe(121)
    expect(a).toEqual(b)
  })
  it('the chart knows such a script follows the view, and the door opens it', () => {
    const built = memberPaneDefinition({ source: byLibrary, id: 'u_member-pane-view' })
    expect(built.ok, built.reason).toBe(true)
    expect(readsVisibleBars(built.definition)).toBe(true)
    expect(readsVisibleBars({ compute: { source: '//@version=6\nindicator("x")\nimport TradingView/ta/10\nplot(close)' } })).toBe(false)
  })
  it('⛔ told no view it stops by name', () => {
    expect(() => run({ ...capture(550), source: { text: byLibrary } }, {})).toThrow(/left_visible_bar_time/)
  })
})

describe('the view as two times', () => {
  const T = barsOf(capture(550)).slice(0, 10)
  it('a view past the newest bar ends at the newest, one before the first starts at the first', () => {
    expect(visibleTimesOf({ from: -4.2, to: 30 }, T, 'D')).toEqual({ [VISIBLE_LEFT]: T[0].t * 1000, [VISIBLE_RIGHT]: T[9].t * 1000 })
  })
  it('⛔ no view, no bars: nothing', () => {
    expect(visibleTimesOf(null, T, 'D')).toBe(null)
    expect(visibleTimesOf({ from: 0, to: 3 }, [], 'D')).toBe(null)
  })
})

const VIS = `//@version=5
indicator("t", overlay = true)
var float hi = na
if time >= chart.left_visible_bar_time and time <= chart.right_visible_bar_time
    hi := math.max(nz(hi, high), high)
plot(hi)
`
describe('who is handed them', () => {
  const BARS = walk(29, 40).map((b, i) => ({ ...b, t: 1_700_000_000 + i * 86400 }))
  it('pasted, it builds; on a chart it computes over the bars in view', () => {
    const view = visibleTimesOf({ from: 10.4, to: 19.6 }, BARS, 'D')
    const r = paste(VIS, { bars: BARS, inputs: (def) => withVisibleBars({ defId: def.id, inputs: {} }, def, view).inputs })
    expect(r.ok, r.reason).toBe(true)
    expect(r.errors).toEqual({})
    const col = r.plots[0]
    expect(col[9]).toBeNaN()
    expect(col[39]).toBeCloseTo(Math.max(...BARS.slice(10, 21).map((b) => b.h)), 8)
  })
  it('⛔ with no view (a scan, an alert) the name stops by name', () => {
    const b = buildRuntimeIr(VIS, { bars: BARS, inputs: {}, tf: 'D', basePeriod: 'D', pane: true, interpretOpts: { tf: 'D' } })
    expect(b.ok).toBe(false)
    expect(b.refusal.message).toMatch(/leftmost bar VISIBLE/)
  })
  it('a script that does not read them keeps its instance', () => {
    const def = { compute: { kind: 'runtime', source: 'plot(close)' } }
    const inst = { inputs: {} }
    expect(readsVisibleBars(def)).toBe(false)
    expect(withVisibleBars(inst, def, visibleTimesOf({ from: 1, to: 2 }, BARS, 'D'))).toBe(inst)
  })
  const onAChart = (source) => {
    const own = nativeRegistry.getDefinition('rsi')
    const def = { ...own, compute: { ...own.compute, runtimeObjects: { source } } }
    const given = []
    const registry = { ...nativeRegistry, getDefinition: (id) => (id === 'rsi' ? def : nativeRegistry.getDefinition(id)),
      computeFor: (d, b, inputs, ctx) => { given.push([inputs[VISIBLE_LEFT], inputs[VISIBLE_RIGHT]]); return nativeRegistry.computeFor(own, b, {}, ctx) } }
    const fake = createFakeChart()
    const view = { from: 10.4, to: 19.6 }
    const ts = { ...fake.chart.timeScale(), getVisibleLogicalRange: () => view }
    const binder = createBinder({ chart: { ...fake.chart, timeScale: () => ts }, LWC: fake.LWC })
    const sync = () => binder.sync({ enabled: true, registry, instances: [{ instanceId: 'a', defId: 'rsi', inputs: {}, hidden: false }], bars: BARS, sym: 'AAA', tf: 'D', cs: {},
      adjustTime: (t) => t, plan: { fresh: true }, applyData: (s, d) => s && d && s.setData(d), resolvePlacement: () => ({ paneIndex: 1, scaleId: 'a' }) })
    return { binder, view, given, sync }
  }
  const ms = (i) => BARS[i].t * 1000
  it('the chart computes it for the bars in view, says when the view has left them, and computes it again', () => {
    const { binder, view, given, sync } = onAChart('x = chart.left_visible_bar_time')
    sync()
    expect(given).toEqual([[ms(10), ms(20)]])
    expect(binder.visibleBarsMoved()).toBe(false)
    view.from = 10.9   // the same first bar, cut a little more
    expect(binder.visibleBarsMoved()).toBe(false)
    view.from = 5
    expect(binder.visibleBarsMoved()).toBe(true)
    sync()
    expect(given[1]).toEqual([ms(5), ms(20)])
    expect(binder.visibleBarsMoved()).toBe(false)
  })
  it('⛔ a chart with no such script is never computed again for its view', () => {
    const { binder, view, sync } = onAChart('x = close')
    sync()
    view.from = 1
    expect(binder.visibleBarsMoved()).toBe(false)
  })
  it('⭐ while the run for a moved view is in the worker, what it drew stays, and nothing says it is computing', () => {
    const jobs = []
    setRuntimeRunner(workerRunner(() => ({ postMessage(m) { jobs.push([this, m]) }, terminate() {} })))
    const land = () => { for (const [w, m] of jobs.splice(0)) w.onmessage?.({ data: { id: m.id, ok: true, columns: computeRuntimeColumns(m.def, m.rows, m.ctx) } }) }
    try {
      const built = memberPaneDefinition({ id: 'u_vis_kept', name: 'vis', source: `//@version=5
indicator("t", overlay = true)
var zz = array.new_float(0)
if time == chart.left_visible_bar_time
    array.push(zz, high)
    label.new(bar_index, array.get(zz, 0), "first in view")
plot(close)
` })
      expect(built.ok, built.reason).toBe(true)
      const { installed, errors } = nativeRegistry.installUserDefinitions([built.definition])
      expect(installed, errors.join(' | ')).toHaveLength(1)
      const fake = createFakeChart()
      const view = { from: 10.4, to: 19.6 }
      const ts = { ...fake.chart.timeScale(), getVisibleLogicalRange: () => view }
      const binder = createBinder({ chart: { ...fake.chart, timeScale: () => ts }, LWC: fake.LWC })
      const drew = []
      const sync = () => binder.sync({ enabled: true, registry: nativeRegistry, instances: [{ instanceId: 'a', defId: 'u_vis_kept', inputs: {}, hidden: false }], bars: BARS, sym: 'AAA', tf: 'D', cs: {},
        newestBarIsForming: false, historyFromListing: true, createObjectLayer: () => ({ set: (s) => drew.push(s ? s.labels.length : 0), destroy() {}, detach() {}, invalidate() {} }),
        adjustTime: (t) => t, plan: { fresh: true }, applyData: (s, d) => s && d && s.setData(d), resolvePlacement: () => ({ paneIndex: 0, scaleId: 'right' }) })
      sync(); land(); sync()
      expect(drew.at(-1)).toBe(1)
      drew.length = 0
      view.from = 5
      sync()
      expect(jobs).toHaveLength(1)
      expect(drew).toEqual([])
      expect(runtimeErrorNotices()).toEqual([])
      land(); sync()
      expect(drew.at(-1)).toBe(1)
    } finally {
      nativeRegistry.uninstallUserDefinition('u_vis_kept')
      resetRuntimeErrorNotices()
      resetRuntimeAsync()
      setRuntimeRunner(null)
    }
  })
  it('a row computed ahead for a switch gets the same view, counted from its own newest bar', () => {
    __setNeighborFramesForTests(true)
    const { binder, given, sync } = onAChart('x = chart.left_visible_bar_time')
    sync()
    given.length = 0
    const row = walk(31, 60).map((b, i) => ({ ...b, t: 1_690_000_000 + i * 86400 }))
    for (const _ of binder.prepare({ bars: row, sym: 'BBB' })) { /* drain */ }
    expect(given).toEqual([[row[30].t * 1000, row[40].t * 1000]])
  })
})
