// Chart grid composition (inventory #7, gap list G4): the MODEL's plan that only ADDS charts ("include SPY and QQQ too" →
// widget.addCharts, or widget.add + chart.setSymbol on the new charts) on a board with no empty space is re-tiled into ONE
// chartGrid.set (multiChart.js screenGridOnly). On master the grid it builds REUSES the board's charts unless the member's
// words say new / more / another / open — so a correct add plan became a re-symbol of the chart the member has, which the
// chart rail then refused ("I didn't change anything"). The plan is the model's reading of the request: an add-only plan
// stays an ADD (new charts beside the board's, re-tiled); only the member's own count / grid-shape words (the GRID-REUSE
// ruling, owner 11-04: a count of charts with their tickers IS the grid) still reuse the board's charts. No word list.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { registerBuiltins } from './builtins'
import { planOps, collectTargets, prepareOps } from './executor'
import { commitPlan } from './runtime'
import { screenChartGrid } from './multiChart'
import { chartRailRefusal } from './chartRail'
import { makeBoard } from './__fixtures__/board'

registerBuiltins()
const CTX = { surface: 'charts' }
const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
beforeEach(() => {
  globalThis.fetch = vi.fn(async (url) => {
    const q = /ticker-search\?q=([^&]+)/.exec(String(url))
    if (q) return json({ results: [{ ticker: decodeURIComponent(q[1]).toUpperCase() }] })
    return json({})
  })
})

// one chart filling the board: no empty space, so every add is re-tiled by the screen
const FULL = () => makeBoard([{ id: 'c1', type: 'chart', x: 0, y: 0, w: 24, h: 20, color: 'N' }], { 'N:c1': 'NVDA' })
const addCharts = (symbols) => [{ action: 'widget.addCharts', target: 'workspace', args: { symbols, timeframe: null, chart_type: null, exact: null } }]
const addEach = (symbols) => symbols.flatMap((s, i) => [
  { action: 'widget.add', target: 'workspace', args: { type: 'chart', as: `n${i}` } },
  { action: 'chart.setSymbol', target: `n${i}`, args: { symbol: s } }])
const charts = (b) => b.state.widgets.filter(w => w.type === 'chart')
const syms = (b) => charts(b).map(w => b.host.charts.read(w.id).symbol).sort()

async function runScreened(b, text, ops) {
  const r = screenChartGrid(ops, text, b.host)
  const env = await prepareOps(r.ops)
  const p = planOps(collectTargets(b.host, ['board', 'workspace', 'chart']), r.ops, env, CTX)
  return { r, p, env, refusal: chartRailRefusal(p, { words: text, host: b.host, mode: 'apply' }) }
}

// what members say when they want MORE charts, with no count or grid shape: the model plans an add
const ADDITIVE = ['include SPY and QQQ too', 'throw SPY and QQQ up there as well', 'I also want SPY and QQQ', 'SPY and QQQ as well please', 'put up SPY and QQQ beside it']

describe('an add-only model plan stays an ADD when the screen re-tiles it', () => {
  for (const [shape, plan] of [['widget.addCharts', addCharts], ['widget.add + setSymbol', addEach]]) {
    for (const text of ADDITIVE) {
      it(`${shape}: "${text}" → NVDA kept, SPY + QQQ added beside it (re-tiled), no refusal`, async () => {
        const b = FULL()
        const { r, p, env, refusal } = await runScreened(b, text, plan(['SPY', 'QQQ']))
        expect(r.corrected).toBe(true)
        expect(r.ops).toHaveLength(1)
        expect(r.ops[0].action).toBe('chartGrid.set')
        expect(r.ops[0].args.new_charts, `"${text}": an add plan never reuses the member's chart`).toBe(true)
        expect(p.ok, JSON.stringify(p.errors || p.lines)).toBe(true)
        expect(refusal).toBe(null)
        expect((await commitPlan(b.host, p, { env })).ok).toBe(true)
        expect(b.host.charts.read('c1').symbol).toBe('NVDA')
        expect(syms(b)).toEqual(['NVDA', 'QQQ', 'SPY'])
      })
    }
  }
})

describe('the GRID-REUSE ruling still holds: a count / grid shape in the member\'s words IS the grid', () => {
  // each wording names the grid through ONE of the readers the GRID-REUSE ruling already has (multiChart.js), so each is pinned
  // alone: COUNT_RE only ("two weekly separate charts"), ANY_COUNT only ("two equal charts"), GRID_SHAPE_WORDS only ("a 1x2"),
  // GRID_LAYOUT only ("in a grid"); the first two name it through several. REPLACE_INTENT only ("replace my charts with …"):
  // the member asked to replace, so an (incorrect) add plan never adds beside the charts they asked to replace (probe vs master)
  for (const text of ['make 2 charts for SPY and QQQ', 'SPY and QQQ on two charts', 'a 2x2 of SPY QQQ IWM DIA', 'SPY QQQ IWM DIA in a grid',
    'SPY and QQQ as two weekly separate charts', 'SPY and QQQ as two equal charts', 'SPY and QQQ in a 1x2', 'replace my charts with SPY and QQQ']) {
    it(`"${text}" with an add plan → the board's chart is reused (new_charts not set)`, () => {
      const b = FULL()
      const tickers = text.includes('IWM') ? ['SPY', 'QQQ', 'IWM', 'DIA'] : ['SPY', 'QQQ']
      const r = screenChartGrid(addCharts(tickers), text, b.host)
      expect(r.corrected).toBe(true)
      expect(r.ops[0].action).toBe('chartGrid.set')
      expect(r.ops[0].args.new_charts).toBeFalsy()
    })
  }
  it('a plan that re-symbols the board\'s own chart is the member\'s grid, never turned into an add', () => {
    const b = FULL()
    const ops = [{ action: 'chart.setSymbol', target: 'c1', args: { symbol: 'SPY' } }, ...addEach(['QQQ'])]
    const r = screenChartGrid(ops, 'include SPY and QQQ too', b.host)
    expect(r.corrected).toBe(true)
    expect(r.ops[0].args.new_charts).toBeFalsy()
  })
})
