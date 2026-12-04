// Chart settings family (#17, gap list C1): Chart Settings → "Apply to all charts" — THIS chart's look onto every OTHER chart in
// the open layout — had no Agent path (chartSettingsDescriptors `applyToAllCharts` is KNOWN only: the Agent could name it,
// never do it). chartSetup.copyLookAll runs the button's OWN computation (pages/charts/chartAppearanceAll
// applyAppearanceToOtherCharts over components/chart/chartAppearance): "look" is exactly what the button copies; each chart's
// symbol, timeframe, indicators, drawings, panes, compare symbols and scales stay its own. One board change, one Undo,
// proposed first (a whole-board write, as the button asks before it applies).
// Real planner, policy, runtime and Undo on the fixture board.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { registerBuiltins } from './builtins'
import { planOps, collectTargets, prepareOps } from './executor'
import { decideMode } from './policy'
import { commitPlan, undoEntry } from './runtime'
import { makeBoard } from './__fixtures__/board'
import { applyAppearanceToOtherCharts } from '../pages/charts/chartAppearanceAll'
import { mergeChartSettings } from '../components/chart/chartDefaults'
import { routedNames } from './qa/capabilityRegression/testing/route'
import { buildChartSource } from './host'
import { GRID_BOARD_KEY, gridCellKey } from '../pages/charts/grid/gridAgentAdapter'

registerBuiltins()
const CTX = { surface: 'charts' }
beforeEach(() => { globalThis.fetch = vi.fn(async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })) })

const LOOK = { chartType: 'line', bgMode: 'solid', background: '#101820', grid: { lines: 'none' }, theme: 'dark', preset: 'custom' }
const OWN = (n) => ({ logScale: n % 2 === 1, indicatorInstances: [{ id: `i${n}`, defId: 'movingAverage', inputs: { period: 10 * n, maType: 'EMA' }, visible: true }],
  comparisonSymbols: n === 2 ? [{ sym: 'SPY', enabled: true, color: '#f59e0b', scaleMode: 'new' }] : [] })
const C = (id, x, settings, extra = {}) => ({ id, type: 'chart', x, y: 0, w: 8, h: 20, color: 'N', opts: { settings, tf: 'D', ...extra } })
const THREE = () => makeBoard([C('c1', 0, { ...OWN(1), ...LOOK }), C('c2', 8, OWN(2)), C('c3', 16, OWN(3), { tf: 'W' })], { 'N:c1': 'NVDA', 'N:c2': 'AMD', 'N:c3': 'TSLA' })
const op = (from) => ({ action: 'chartSetup.copyLookAll', target: 'board', args: { from } })
async function plan(b, ops) {
  const env = await prepareOps(ops)
  return { p: planOps(collectTargets(b.host, ['board']), ops, env, CTX), env }
}
const settingsOf = (b, id) => b.state.widgets.find(w => w.id === id).opts.settings

describe('chartSetup.copyLookAll: "make every chart look like this one" = Chart Settings → Apply to all charts', () => {
  it('every OTHER chart wears the source\'s look — exactly the button\'s result — and keeps its own indicators, compare, scale, symbol and timeframe; one Undo restores the board', async () => {
    const b = THREE()
    const before = JSON.stringify(b.state.widgets)
    // the button's own result on the same layout (source = c1's main tab, its look = what c1 draws now)
    const oracle = applyAppearanceToOtherCharts(JSON.parse(before), { chartId: 'c1', tabId: null }, b.host.charts.read('c1').cs, null)
    const { p, env } = await plan(b, [op('c1')])
    expect(p.ok, JSON.stringify(p.errors || p)).toBe(true)
    expect(decideMode('apply', p)).toBe('propose')                       // a whole-board change: proposed first
    const res = await commitPlan(b.host, p, { env })
    expect(res.ok).toBe(true)
    expect(JSON.stringify(b.state.widgets.map(w => w.opts))).toBe(JSON.stringify(oracle.widgets.map(w => w.opts)))
    for (const id of ['c2', 'c3']) {
      const s = settingsOf(b, id)
      expect(s.chartType).toBe('line')
      expect(s.background).toBe('#101820')
      expect(s.indicatorInstances).toEqual(OWN(Number(id[1])).indicatorInstances)
      expect(s.logScale).toBe(OWN(Number(id[1])).logScale)
      expect(s.comparisonSymbols).toEqual(OWN(Number(id[1])).comparisonSymbols)
    }
    expect(b.host.charts.read('c3').tf).toBe('W')
    expect(['c1', 'c2', 'c3'].map(id => b.host.charts.read(id).symbol)).toEqual(['NVDA', 'AMD', 'TSLA'])
    expect(JSON.stringify(b.state.widgets.find(w => w.id === 'c1'))).toBe(JSON.stringify(JSON.parse(before).find(w => w.id === 'c1')))   // source untouched
    expect(p.lines.join(' ')).toMatch(/2 other charts/)
    expect((await undoEntry(b.host, res.undo)).ok).toBe(true)
    expect(JSON.stringify(b.state.widgets)).toBe(before)
  })

  it('a chart that was never edited starts from the member\'s chart settings (the seed), as the button does', async () => {
    const b = makeBoard([C('c1', 0, { ...LOOK }), { id: 'c2', type: 'chart', x: 8, y: 0, w: 8, h: 20, color: 'N', opts: {} }], { 'N:c1': 'NVDA', 'N:c2': 'AMD' })
    // logScale is NOT part of the look: a never-edited chart keeps the seed's own value (the defaults would say linear)
    const seedPref = { chartType: 'candles', textSize: 13, logScale: true }
    b.host.prefs = { ...(b.host.prefs || {}), read: () => ({ chart_settings: JSON.stringify(seedPref) }) }
    const oracle = applyAppearanceToOtherCharts(JSON.parse(JSON.stringify(b.state.widgets)), { chartId: 'c1', tabId: null }, b.host.charts.read('c1').cs, mergeChartSettings(seedPref))
    const { p, env } = await plan(b, [op('c1')])
    expect(p.ok, JSON.stringify(p.errors || p)).toBe(true)
    expect((await commitPlan(b.host, p, { env })).ok).toBe(true)
    expect(settingsOf(b, 'c2')).toEqual(oracle.widgets.find(w => w.id === 'c2').opts.settings)
    expect(settingsOf(b, 'c2').logScale).toBe(true)
  })

  it("the source is an added chart TAB: the button's source is that tab, so the widget's main chart takes the look too", async () => {
    const tabbed = { chartTabs: [{ id: 't1', symbol: 'MSFT', settings: { ...OWN(4), ...LOOK } }] }
    const b = makeBoard([C('c1', 0, OWN(1)), C('c2', 8, OWN(2), tabbed)], { 'N:c1': 'NVDA', 'N:c2': 'AMD' })
    const list = b.host.charts.list
    b.host.charts.list = () => [...list(), { ref: 'c2~t1', label: 'Chart (MSFT)', cs: mergeChartSettings({ ...OWN(4), ...LOOK }), surface: { chartId: 'c2', tabId: 't1' } }]
    const { p, env } = await plan(b, [op('c2~t1')])
    expect(p.ok, JSON.stringify(p.errors || p)).toBe(true)
    expect((await commitPlan(b.host, p, { env })).ok).toBe(true)
    expect(settingsOf(b, 'c1').chartType).toBe('line')
    expect(settingsOf(b, 'c2').chartType).toBe('line')                                     // the tab's own widget, main tab
    expect(settingsOf(b, 'c2').indicatorInstances).toEqual(OWN(2).indicatorInstances)
    expect(p.lines.join(' ')).toMatch(/2 other charts/)
  })

  it('a chart\'s extra chart tabs are charts too (the button walks every surface)', async () => {
    const tabbed = { chartTabs: [{ id: 't1', symbol: 'MSFT', settings: OWN(4) }] }
    const b = makeBoard([C('c1', 0, { ...LOOK }), C('c2', 8, OWN(2), tabbed)], { 'N:c1': 'NVDA', 'N:c2': 'AMD' })
    const { p, env } = await plan(b, [op('c1')])
    expect(p.ok, JSON.stringify(p.errors || p)).toBe(true)
    expect((await commitPlan(b.host, p, { env })).ok).toBe(true)
    const tab = b.state.widgets.find(w => w.id === 'c2').opts.chartTabs[0]
    expect(tab.settings.chartType).toBe('line')
    expect(tab.settings.indicatorInstances).toEqual(OWN(4).indicatorInstances)
    expect(p.lines.join(' ')).toMatch(/2 other charts/)
  })

  it('refused, nothing written: no other chart; an unknown source; a source the layout does not hold', async () => {
    const one = makeBoard([C('c1', 0, { ...LOOK })], { 'N:c1': 'NVDA' })
    const r1 = await plan(one, [op('c1')])
    expect(r1.p.ok).toBe(false)
    expect(JSON.stringify(r1.p.errors || r1.p)).toMatch(/no other chart/i)
    const b = THREE()
    const r2 = await plan(b, [op('zz')])
    expect(r2.p.ok).toBe(false)
    expect(JSON.stringify(r2.p.errors || r2.p)).toMatch(/which chart/i)
    // a chart the Agent sees that is not one of the layout's chart surfaces (a Multi Chart cell: no surface; a gone widget)
    for (const surface of [null, { chartId: 'gone', tabId: null }]) {
      const c = THREE()
      const list = c.host.charts.list
      c.host.charts.list = () => list().map(x => (x.ref === 'c1' ? { ...x, surface } : x))
      const before = JSON.stringify(c.state.widgets)
      const r3 = await plan(c, [op('c1')])
      expect(r3.p.ok, JSON.stringify(surface)).toBe(false)
      expect(JSON.stringify(r3.p.errors || r3.p)).toMatch(/isn't one of this layout's charts/)
      expect(JSON.stringify(c.state.widgets)).toBe(before)
    }
  })

  // (the source's look is what it DRAWS — its merged settings, as the button reads chartCs — so a chart whose sparse stored blob
  // draws the same is still written once, exactly as the button writes it; a SECOND apply then changes nothing)
  it('applied twice: the second time every other chart already wears that look → a no-op, said; nothing written', async () => {
    const b = THREE()
    const first = await plan(b, [op('c1')])
    expect((await commitPlan(b.host, first.p, { env: first.env })).ok).toBe(true)
    const after1 = JSON.stringify(b.state.widgets)
    const { p } = await plan(b, [op('c1')])
    expect(p.ok).toBe(true)
    expect(p.changed).toBeFalsy()
    expect(p.lines).toEqual([])
    expect(p.noops.join(' ')).toMatch(/already has that look/)
    expect(JSON.stringify(b.state.widgets)).toBe(after1)
  })

  // routing: reached through chartSetup's OWN words (it lives beside chartSetup.copyLook) — no new phrase reading. Routing v2
  // (production) reaches every phrasing; v1 (the kill-switch fallback) only where chartSetup's existing words name it ("look
  // like", "copy the look") — "apply this chart's look to all charts" names no chartSetup word for v1, and no word is added.
  const PHRASES = ['make all my charts look like this one', 'make every chart look like the NVDA chart', 'copy the look of this chart to the other charts']
  for (const [v2, list] of [[false, PHRASES], [true, [...PHRASES, 'apply this chart\'s look to all charts']]]) {
    for (const text of list) {
      it(`${v2 ? 'v2' : 'v1'} routing: "${text}" carries chartSetup.copyLookAll`, () => {
        expect(routedNames(text, { host: THREE().host, v2 }).names).toContain('chartSetup.copyLookAll')
      })
    }
  }
})

// the REAL host: each chart's `surface` is the address ChartWidget gives the button ({ chartId: the widget id, tabId: the open
// extra chart tab or null }); a Multi Chart cell has none, so copyLookAll refuses it (the button is not offered there)
describe("host.buildChartSource: a chart's surface is the button's own source address", () => {
  const adapter = (r) => ({ agent: { read: () => ({ symbol: 'NVDA', tf: 'D', cs: {}, stored: null, ...r }), view: () => null, commit: () => true } })
  it('a board chart: { widget id, null }; an added chart tab: { widget id, its tab id }', () => {
    const apis = new Map([['a', adapter({ chartId: 'w1', tabId: null })], ['b', adapter({ chartId: 'w2', tabId: 't9' })]])
    const src = buildChartSource({ chartApiById: { current: apis }, getWidgets: () => [{ id: 'w1', type: 'chart', x: 0, y: 0, w: 12, h: 10 }, { id: 'w2', type: 'chart', x: 12, y: 0, w: 12, h: 10 }] })
    expect(src.list().map(s => [s.ref, s.surface])).toEqual([['w1', { chartId: 'w1', tabId: null }], ['w2~t9', { chartId: 'w2', tabId: 't9' }]])
  })
  it('a Multi Chart cell: no surface', () => {
    const grid = { cells: () => [{ id: 'k1', sym: 'NVDA', tf: 'D' }], shape: () => ({ rows: 1, cols: 1 }), selected: () => null }
    const apis = new Map([[GRID_BOARD_KEY, { agent: { gridBoard: grid } }], [gridCellKey('k1'), adapter({})]])
    const src = buildChartSource({ chartApiById: { current: apis }, getWidgets: () => [] })
    expect(src.list().map(s => s.surface ?? null)).toEqual([null])
  })
})
