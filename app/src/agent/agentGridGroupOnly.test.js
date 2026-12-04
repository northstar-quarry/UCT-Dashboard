// Chart grid composition (inventory #7, gap list G5): a chart in "Group only" compare view (Tools → Compare Symbols → the
// chart's own symbol hidden behind its comparisons) that a grid RE-SYMBOLS must abandon that view, exactly as the member's
// own ticker change does (ChartWidget handleSymbolChange) and as the Agent's chart.setSymbol does: otherwise the new base
// ticker the member asked for is drawn hidden. A plain comparison view (base shown) keeps its overlays, as both do.
// Every Agent ticker change shares one rule (agent/groupOnly.js withoutGroupOnly, mirroring ChartWidget handleSymbolChange). Undo puts the view back.
// chartGrid.set through the REAL planner, policy, runtime and Undo, on the fixture board.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { registerBuiltins } from './builtins'
import { planOps, collectTargets, prepareOps } from './executor'
import { commitPlan, undoEntry } from './runtime'
import { makeBoard } from './__fixtures__/board'

registerBuiltins()
const CTX = { surface: 'charts' }
const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
beforeEach(() => {
  globalThis.fetch = vi.fn(async (url) => {
    const q = /ticker-search\?q=([^&]+)/.exec(String(url))
    if (q) return json({ results: [{ ticker: decodeURIComponent(q[1]) }] })
    return json({})
  })
})

const COMPS = [{ sym: 'SPY', enabled: true, color: '#f59e0b', scaleMode: 'new' }, { sym: 'QQQ', enabled: true, color: '#22d3ee', scaleMode: 'same' }]
const chartAt = (id, x, w, settings) => ({ id, type: 'chart', x, y: 0, w, h: 20, color: 'N', opts: settings ? { settings } : {} })
const grid = (symbols) => ({ action: 'chartGrid.set', target: 'board', args: { symbols, timeframe: null, layout: null, new_charts: null, watchlist: null, replace: null } })
const setSymbol = (ref, symbol) => ({ action: 'chart.setSymbol', target: ref, args: { symbol } })
async function run(b, ops, kinds) {
  const env = await prepareOps(ops)
  const p = planOps(collectTargets(b.host, kinds), ops, env, CTX)
  expect(p.ok, JSON.stringify(p.errors || p)).toBe(true)
  const res = await commitPlan(b.host, p, { env })
  expect(res.ok).toBe(true)
  return res
}
const view = (b, id) => { const c = b.host.charts.read(id); return { symbol: c.symbol, hideBase: !!c.cs.compareHideBase, comps: (c.cs.comparisonSymbols || []).map(x => x.sym) } }

describe('a grid re-symbol abandons "Group only", as every other ticker change does', () => {
  it('two charts, the first in Group only → the grid re-symbols it: the new base is SHOWN, the group overlays cleared; Undo restores both', async () => {
    const b = makeBoard([chartAt('c1', 0, 12, { comparisonSymbols: COMPS, compareHideBase: true }), chartAt('c2', 12, 12)], { 'N:c1': 'SMH', 'N:c2': 'AMD' })
    const before = JSON.stringify(b.state.widgets)
    const res = await run(b, [grid(['NVDA', 'TSLA'])], ['board'])
    expect(view(b, 'c1')).toEqual({ symbol: 'NVDA', hideBase: false, comps: [] })
    expect(view(b, 'c2')).toEqual({ symbol: 'TSLA', hideBase: false, comps: [] })
    expect((await undoEntry(b.host, res.undo)).ok).toBe(true)
    expect(view(b, 'c1')).toEqual({ symbol: 'SMH', hideBase: true, comps: ['SPY', 'QQQ'] })
    expect(JSON.stringify(b.state.widgets)).toBe(before)
  })

  it('the SAME rule as chart.setSymbol: both leave the chart in the identical settings', async () => {
    const a = makeBoard([chartAt('c1', 0, 12, { comparisonSymbols: COMPS, compareHideBase: true }), chartAt('c2', 12, 12)], { 'N:c1': 'SMH', 'N:c2': 'AMD' })
    const s = makeBoard([chartAt('c1', 0, 12, { comparisonSymbols: COMPS, compareHideBase: true }), chartAt('c2', 12, 12)], { 'N:c1': 'SMH', 'N:c2': 'AMD' })
    await run(a, [grid(['NVDA', 'TSLA'])], ['board'])
    await run(s, [setSymbol('c1', 'NVDA')], ['chart'])
    expect(a.host.charts.read('c1').cs).toEqual(s.host.charts.read('c1').cs)
  })

  it('a plain comparison view (base shown) keeps its overlays through the re-symbol, as chart.setSymbol and the ticker box do', async () => {
    const b = makeBoard([chartAt('c1', 0, 12, { comparisonSymbols: COMPS, compareHideBase: false }), chartAt('c2', 12, 12)], { 'N:c1': 'SMH', 'N:c2': 'AMD' })
    const stored = JSON.stringify(b.state.widgets[0].opts)
    await run(b, [grid(['NVDA', 'TSLA'])], ['board'])
    expect(view(b, 'c1')).toEqual({ symbol: 'NVDA', hideBase: false, comps: ['SPY', 'QQQ'] })
    expect(JSON.stringify(b.state.widgets[0].opts)).toBe(stored)          // nothing but the ticker was written
  })

  it('a chart UNLINKED by the grid and re-committed on its OWN ticker is no ticker change: its Group only view stays', async () => {
    // c1 and c2 share link group A (both SMH); the grid moves c1 to TSLA, so c2 is taken out of the group and committed on SMH
    const linked = (id, x, settings) => ({ ...chartAt(id, x, 12, settings), color: 'A' })
    const b = makeBoard([linked('c1', 0), linked('c2', 12, { comparisonSymbols: COMPS, compareHideBase: true })], { A: 'SMH' })
    await run(b, [grid(['TSLA', 'SMH'])], ['board'])
    expect(b.state.widgets.find(w => w.id === 'c2').color).toBe('N')                  // the grid did unlink and re-commit it
    expect(view(b, 'c1').symbol).toBe('TSLA')
    expect(view(b, 'c2')).toEqual({ symbol: 'SMH', hideBase: true, comps: ['SPY', 'QQQ'] })
  })

  // AUDIT-2 X4: the same-ticker guard compares tickers CASE-INSENSITIVELY — a chart whose stored ticker is "aapl" re-committed on
  // "AAPL" (unlinked by the grid) is no ticker change: Group only stays ON and NO settings are written
  it('X4: an unlinked chart re-committed on its own ticker in another CASE ("aapl" → "AAPL") keeps Group only; no settings written', async () => {
    const linked = (id, x, settings) => ({ ...chartAt(id, x, 12, settings), color: 'A' })
    const b = makeBoard([linked('c1', 0), linked('c2', 12, { comparisonSymbols: COMPS, compareHideBase: true })], { A: 'aapl' })
    const opts0 = JSON.stringify(b.state.widgets.find(w => w.id === 'c2').opts)
    await run(b, [grid(['TSLA', 'AAPL'])], ['board'])
    expect(b.state.widgets.find(w => w.id === 'c2').color).toBe('N')                  // unlinked and re-committed…
    expect(view(b, 'c1').symbol).toBe('TSLA')
    expect(view(b, 'c2').symbol.toUpperCase()).toBe('AAPL')                           // …on its own ticker
    expect(view(b, 'c2').hideBase).toBe(true)
    expect(view(b, 'c2').comps).toEqual(['SPY', 'QQQ'])
    expect(JSON.stringify(b.state.widgets.find(w => w.id === 'c2').opts)).toBe(opts0)  // no settings written
  })

  // AUDIT-2 X5: leaving Group only marks the chart's look as the member's own (preset 'custom'), exactly as the ticker box does
  // (ChartWidget.handleSymbolChange: { …, compareHideBase: false, comparisonSymbols: [], preset: 'custom' }) — on BOTH Agent paths
  it('X5: preset is "custom" after leaving Group only — chart.setSymbol and a grid re-symbol alike (the ticker box\'s write)', async () => {
    for (const path of ['setSymbol', 'grid']) {
      const b = makeBoard([chartAt('c1', 0, 12, { comparisonSymbols: COMPS, compareHideBase: true, preset: 'classic' }), chartAt('c2', 12, 12)], { 'N:c1': 'SMH', 'N:c2': 'AMD' })
      if (path === 'setSymbol') await run(b, [setSymbol('c1', 'NVDA')], ['chart'])
      else await run(b, [grid(['NVDA', 'TSLA'])], ['board'])
      expect(b.state.widgets.find(w => w.id === 'c1').opts.settings.preset, path).toBe('custom')
      expect(view(b, 'c1'), path).toEqual({ symbol: 'NVDA', hideBase: false, comps: [] })
    }
  })

  it('a chart in Group only that the grid does NOT re-symbol (already on its ticker) keeps the view', async () => {
    const b = makeBoard([chartAt('c1', 0, 12, { comparisonSymbols: COMPS, compareHideBase: true }), chartAt('c2', 12, 12)], { 'N:c1': 'SMH', 'N:c2': 'AMD' })
    await run(b, [grid(['SMH', 'TSLA'])], ['board'])
    expect(view(b, 'c1')).toEqual({ symbol: 'SMH', hideBase: true, comps: ['SPY', 'QQQ'] })
    expect(view(b, 'c2').symbol).toBe('TSLA')
  })
})
