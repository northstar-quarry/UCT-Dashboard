// app/src/components/chart/engine/__tests__/drawingsOneStore.test.js
//
// ⭐⭐ (engine 134) ONE PASS OF THE DRAWING LANE WORKS A VALUE OUT ONCE, AND A CHECK THAT COULD NOT FINISH SAYS SO.
//
// ⚰️ Each mask call had its own empty store of the values held from a reset, so it priced their formulas from zero:
// `trend-duration-forecast` measured 129 to 133 nodes against the 128 cap, the error was swallowed, and off the listing
// every one of its labels and its line went, with nothing recorded anywhere. The same repeats were most of the time
// `htf-candle-footprint` and `artemis-oscillator-pro` took to draw.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { memberPaneDefinition } from '../../builder/memberPane/memberPaneDefinition'
import { toGraphDocument } from '../ast/graphDocument'
import * as registry from '../nativeRegistry'
import * as IND from '../../indicators.js'
import { hostObjectRun } from '../hostObjects'
import { toRenderState } from '../objectRenderState'

const broken = vi.hoisted(() => ({ check: null, stores: [] }))
vi.mock('../../indicators.js', async (importOriginal) => {
  const m = await importOriginal()
  return { ...m, computeClock: vi.fn(m.computeClock) }
})
// each check the drawing lane asks, able to run out as the node budget does
vi.mock('../ast/interpret.js', async (importOriginal) => {
  const m = await importOriginal()
  const ranOut = (check, fn, when = () => true) => (...args) => {
    if (check === 'withheld-reads') broken.stores.push(args[5] && args[5].switchedKept)
    if (broken.check === check && when(args)) throw Object.assign(new Error('measures 129 and the cap is 128'), { guard: 'budget:nodes' })
    return fn(...args)
  }
  return { ...m,
    withheldReadMask: ranOut('withheld-reads', m.withheldReadMask),
    switchedDependencyMask: ranOut('switched-state', m.switchedDependencyMask),
    lowerTfMask: ranOut('lower-timeframe', m.lowerTfMask),
    interpret: ranOut('seed-probe', m.interpret, (args) => args[5] && typeof args[5].prefixProbe === 'number') }
})

const REPO = path.resolve(process.cwd(), '..')
const read = (f) => fs.readFileSync(path.join(REPO, f), 'utf8')
const CAPTURE = JSON.parse(read('tests/fixtures/vendor/harness/trend-duration-forecast-chartprime-spy-1d-2026-10-03.json'))
const SPY = CAPTURE.bars.rows.map(([t, o, h, l, c, v]) => ({ t: new Date(t * 1000).toISOString().slice(0, 10), o, h, l, c, v }))
const ARTEMIS = 'corpus/committed/artemis-oscillator-pro__ea1097ca9e.pine'
const TREND = 'corpus/committed/trend-duration-forecast-chartprime__2c5c233f31.pine'

/** `form`: the drawing lane reads a script as its trees, or as one shared graph when it is large. */
function drawn(file, bars, form) {
  const pane = memberPaneDefinition({ source: read(file), id: 'u_one_store', name: 'T' })
  expect(pane.ok, pane.reason || '').toBe(true)
  let def = registry.installUserDefinitions([pane.definition]).installed[0]
  try {
    if (form === 'graph') {
      const graph = toGraphDocument(pane.definition)
      expect(graph.ok, graph.reason).toBe(true)
      def = graph.definition
    }
    broken.stores.length = 0          // counted from the drawing: adding a script reads its drawings once too, for their size (engine 152)
    const { reader, run } = hostObjectRun(def, bars, { tf: 'D', symbol: { ticker: 'SPY', exchange: 'AMEX' }, newestBarIsForming: false })
    expect(reader.form === 'graph').toBe(form === 'graph')
    return { reader, run, state: toRenderState(run.live, { bars, tf: 'D', pineVersion: reader.program.pineVersion }) }
  } finally { registry.uninstallUserDefinition('u_one_store') }
}

beforeEach(() => {
  for (const k of ['VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', 'VITE_PINE_RUNTIME_PANE_ENABLED']) vi.stubEnv(k, '1')
  broken.check = null
})
afterEach(() => { vi.unstubAllEnvs(); broken.check = null })

describe('engine 134: one store a pass', () => {
  it('⭐ trend-duration-forecast off the listing draws what TradingView drew on the same bars', () => {
    const { reader, run, state } = drawn(TREND, SPY.slice(-800))
    const tv = CAPTURE.objects.records
    const key = (y, text) => `${Number(y).toFixed(6)} ${text}`
    const theirs = new Set(tv.labels.map((l) => key(l.y, l.t)))
    const ours = state.labels.map((l) => key(l.y, l.text))
    expect(ours.filter((l) => !theirs.has(l))).toEqual([])
    expect(ours.length).toBe(14)
    expect(state.lines.map((l) => [l.y1, l.y2].map((y) => y.toFixed(6)))).toEqual(tv.lines.map((l) => [l.y1, l.y2].map((y) => y.toFixed(6))))
    const cells = (list, text) => list.map((c) => `${c.col},${c.row} ${c[text]}`).sort()
    expect(cells(state.tables[0].cells, 'text')).toEqual(cells(tv.tableCells, 't'))
    expect(tv.tableCells.length).toBe(34)
    expect(run.withheldBy || null).toBe(null)
    expect(reader.refusals).toEqual([])
  })

  it.each(['trees', 'graph'])('⭐ every value of a pass is handed the same store and the same clock (%s)', (form) => {
    const bars = SPY.slice(-400)
    IND.computeClock.mockClear()
    drawn(ARTEMIS, bars, form)
    expect(broken.stores.length).toBeGreaterThan(10)
    expect(new Set(broken.stores).size).toBe(1)
    expect(broken.stores[0]).toBeInstanceOf(Map)
    expect(IND.computeClock.mock.calls.filter(([b]) => b === bars).length).toBe(1)
  })
})

describe('engine 134: a check that could not finish is recorded by name', () => {
  const bars = SPY.slice(-300)
  it.each([['withheld-reads', TREND, 'trees'], ['lower-timeframe', TREND, 'trees'], ['seed-probe', TREND, 'trees'],
    ['switched-state', TREND, 'trees'], ['withheld-reads', ARTEMIS, 'graph']])('⭐ %s (%s, %s)', (check, file, form) => {
    expect(drawn(file, bars, form).reader.refusals.filter((r) => r.check)).toEqual([])        // CONTROL
    broken.check = check
    const { reader } = drawn(file, bars, form)
    const said = reader.refusals.filter((r) => r.check)
    expect(said.length).toBeGreaterThan(0)
    expect([...new Set(said.map((r) => r.check))]).toEqual([check])
    expect(said[0]).toMatchObject({ guard: 'budget:nodes' })
    expect(said[0].message).toContain('measures 129 and the cap is 128')
    // …and every bar of that value is withheld, not drawn on a guess
    expect(reader.readUnknown(said[0].node, bars.length - 1)).toBe(true)
  })
})
