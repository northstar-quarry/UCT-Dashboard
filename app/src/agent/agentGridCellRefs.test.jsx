// ⭐ GRID CELL REFS (fix 3, second half; owner live test (f), 2026-12-05) — through the REAL panel (panelHarness: AgentPanel + useAgent
// + registry, planner, policy, runtime, receipts, Undo) on the REAL board writer. Stand-in: the model, scripted in the two shapes a
// model writes for "Open four charts in a 2x2 grid with SPY top left, QQQ top right, NVDA bottom left, TSLA bottom right. Make SPY
// and QQQ daily and NVDA and TSLA hourly."
//
// Before: chartGrid.set had ONE timeframe for every cell and gave the charts it makes no refs, so the per-chart timeframes went
// on the board ref ("chart.setTimeframe doesn't apply to that."). Now the grid takes a per-cell `timeframes`, and declares a ref
// per cell (`as`): a chart.setTimeframe — or a chart.setSymbol of the cell's OWN ticker — on a cell ref is ABSORBED into the
// grid's one write (one receipt, one Undo; nothing escapes the grid's Undo). Anything else on a cell ref is refused, as before.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, waitFor, screen } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, ONE, TWO, FOUR } from './testing/panelHarness'
import { planOps, collectTargets } from './executor'
import { getCapability } from './capabilities'
import { installStepServer } from './testing/stepServer'
import { _resetAgentConfig } from './agentClient'
import { aliasOf } from './steps'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

let p
beforeEach(() => { p = setupPanel() })
afterEach(() => { vi.restoreAllMocks(); cleanup() })

const F_TEXT = 'Open four charts in a 2x2 grid with SPY top left, QQQ top right, NVDA bottom left, TSLA bottom right. Make SPY and QQQ daily and NVDA and TSLA hourly.'
const SYMS = ['SPY', 'QQQ', 'NVDA', 'TSLA']
const boardRef = (b) => b.context.board[0].ref
const grid = (b, extra = {}) => ({ action: 'chartGrid.set', target: boardRef(b), args: { symbols: SYMS, timeframe: null, layout: 'grid', new_charts: null, watchlist: null, replace: null, ...extra } })
// every chart on the board: symbol → timeframe
const tfs = (m) => Object.fromEntries(m.h.charts.list().map(c => [c.symbol, c.tf]))
const REFUSED = /doesn['’]t apply to that|I didn['’]t change anything/
const WANT = { SPY: 'D', QQQ: 'D', NVDA: '60', TSLA: '60' }

describe('(f) four charts in a 2x2 grid, two daily and two hourly — on a board that already shows NVDA (hourly)', () => {
  const start = () => { const [w, g] = ONE('NVDA'); w[0].opts.tf = '60'; return [w, g] }

  it('shape 1: one chartGrid.set with per-cell timeframes → every chart on its own timeframe', async () => {
    const m = p.mount(...start())
    p.st.envelopes.push(b => p.env('apply', [grid(b, { timeframes: ['D', 'D', '60', '60'] })]))
    const out = await m.say(F_TEXT)
    expect(out).not.toMatch(REFUSED)
    expect(tfs(m), out).toEqual(WANT)
  }, 60000)

  it('shape 2: chartGrid.set declaring a ref per cell, then chart.setTimeframe on each cell ref → absorbed, ONE write', async () => {
    const m = p.mount(...start())
    p.st.envelopes.push(b => p.env('apply', [
      grid(b, { as: ['g1', 'g2', 'g3', 'g4'] }),
      { action: 'chart.setTimeframe', target: 'g1', args: { timeframe: 'D' } },
      { action: 'chart.setTimeframe', target: 'g2', args: { timeframe: 'D' } },
      { action: 'chart.setTimeframe', target: 'g3', args: { timeframe: '60' } },
      { action: 'chart.setTimeframe', target: 'g4', args: { timeframe: '60' } },
    ]))
    const out = await m.say(F_TEXT)
    expect(out).not.toMatch(REFUSED)
    expect(tfs(m), out).toEqual(WANT)
    // one Undo takes the whole grid back — the reused NVDA chart's timeframe included
    const undone = await m.say('undo')
    expect(m.h.charts.list().map(c => [c.symbol, c.tf]), undone).toEqual([['NVDA', '60']])
  }, 60000)

  it('a chart.setSymbol of the cell\'s OWN ticker on its ref is absorbed too (nothing changes for it)', async () => {
    const m = p.mount(...start())
    p.st.envelopes.push(b => p.env('apply', [
      grid(b, { as: ['g1', 'g2', 'g3', 'g4'], timeframes: ['D', 'D', '60', '60'] }),
      { action: 'chart.setSymbol', target: 'g4', args: { symbol: 'TSLA' } },
    ]))
    const out = await m.say(F_TEXT)
    expect(out).not.toMatch(REFUSED)
    expect(tfs(m), out).toEqual(WANT)
  }, 60000)
})

describe('controls — nothing guessed, nothing beside the grid', () => {
  const kinds = (ops) => [...new Set(ops.map(o => o.action === 'chartGrid.set' ? 'board' : 'chart'))]
  const plan = (m, ops) => planOps(collectTargets(m.h, kinds(ops)), ops, {}, null)
  const G = (extra = {}) => ({ action: 'chartGrid.set', target: 'board', args: { symbols: SYMS, timeframe: null, layout: 'grid', new_charts: null, watchlist: null, replace: null, ...extra } })

  it('timeframes of a different length than symbols → refused', () => {
    const m = p.mount(...ONE('NVDA'))
    const r = plan(m, [G({ timeframes: ['D', '60'] })])
    expect(r.ok).toBe(false)
    expect(r.refusals[0].reason).toBe('Give one timeframe per chart, in the order of the tickers.')
  })
  it('a cell ref used BEFORE the grid op → refused', () => {
    const m = p.mount(...ONE('NVDA'))
    const r = plan(m, [{ action: 'chart.setTimeframe', target: 'g1', args: { timeframe: 'D' } }, G({ as: ['g1', 'g2', 'g3', 'g4'] })])
    expect(r.ok).toBe(false)
    expect(r.refusals.map(x => x.reason)).toContain('“g1” is used before it is created.')
  })
  it('a symbol change to ANOTHER ticker on a cell ref → refused (never folded)', () => {
    const m = p.mount(...ONE('NVDA'))
    const r = plan(m, [G({ as: ['g1', 'g2', 'g3', 'g4'] }), { action: 'chart.setSymbol', target: 'g1', args: { symbol: 'AMD' } }])
    expect(r.ok).toBe(false)
    expect(r.refusals[0]).toMatchObject({ index: 1, reason: 'That new widget cannot be configured in the same request yet.' })
  })
  it('anything else on a cell ref (a chart type) → refused', () => {
    const m = p.mount(...ONE('NVDA'))
    const r = plan(m, [G({ as: ['g1', 'g2', 'g3', 'g4'] }), { action: 'chart.setType', target: 'g2', args: { type: 'line' } }])
    expect(r.ok).toBe(false)
    expect(r.refusals[0]).toMatchObject({ index: 1, reason: 'That new widget cannot be configured in the same request yet.' })
  })
  // AUDIT G1: two DIFFERENT timeframes asked for ONE cell are never picked between (the last never silently wins)
  it('“make g1 daily … make g1 weekly” in one plan → refused; nothing absorbed', () => {
    const m = p.mount(...ONE('NVDA'))
    const r = plan(m, [G({ as: ['g1', 'g2', 'g3', 'g4'] }), { action: 'chart.setTimeframe', target: 'g1', args: { timeframe: 'D' } },
      { action: 'chart.setTimeframe', target: 'g1', args: { timeframe: 'W' } }])
    expect(r.ok).toBe(false)
    expect(r.refusals.map(x => x.reason)).toContain('That new widget cannot be configured in the same request yet.')
  })
  // AUDIT G6: one name for two cells is refused (a later step could never say which cell it meant). Through the planner the
  // executor's generic alias rule says it first ("used twice"); the capability's own check says it too (defence in depth: a
  // caller of check() that skips the executor's alias pass) — pinned directly, so removing it is caught
  it('the same `as` name on two cells → refused (the planner), and by chartGrid.set’s own check', () => {
    const m = p.mount(...ONE('NVDA'))
    const r = plan(m, [G({ as: ['g1', 'g1', 'g3', 'g4'] })])
    expect(r.ok).toBe(false)
    expect(r.refusals[0].reason).toBe('“g1” is used twice in one request.')
    const args = { symbols: SYMS, timeframe: null, layout: 'grid', new_charts: null, watchlist: null, replace: null, timeframes: null }
    const check = getCapability('chartGrid.set').check
    expect(check({}, { ...args, as: ['g1', 'g1', 'g3', 'g4'] }, { target: {} })).toBe('Give each chart of the grid its own name, one per ticker.')
  })
  it('the old single-timeframe form plans exactly as before (no timeframes, no as)', () => {
    const m = p.mount(...ONE('NVDA'))
    const r = plan(m, [G({ timeframe: 'W' })])
    expect(r.ok).toBe(true)
    expect(r.plans).toHaveLength(1)
    const g = r.plans[0].after.grid
    expect([...g.reuse.map(x => x.tf), ...g.add.map(x => x.tf)]).toEqual(['W', 'W', 'W', 'W'])
  })
})

// PLANNER v2 (V2-COVERAGE 2026-12-05): a grid's cell refs (`as`) bind across SEPARATE v2 responses. Each v2 step runs on its
// own (steps.js); the grid step's `as` names must name the cells it made or reused, so a LATER step can address one. Before:
// steps.aliasOf read `creates(args).alias`, undefined for chartGrid.set's per-cell ARRAY, so no alias was bound and the later
// step was refused ("not on the workspace"). A ticker on two charts is never guessed (left unbound, refused as before).
describe('planner v2: grid cell refs bind across separate v2 responses', () => {
  let srv
  beforeEach(() => { _resetAgentConfig() })
  afterEach(() => { srv?.uninstall?.(); _resetAgentConfig() })
  const settled = async () => { await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 15000 }) }
  const start = () => { const [w, g] = ONE('NVDA'); w[0].opts.tf = '60'; return [w, g] }
  const gridStep = (c) => ({ ...grid({ context: c.body.context }, { as: ['g1', 'g2', 'g3', 'g4'], timeframes: null }) })

  it('aliasOf: chartGrid.set with `as` → one alias per cell (kind chart, its ticker)', () => {
    const al = aliasOf({ action: 'chartGrid.set', target: 'b1', args: { symbols: SYMS, as: ['g1', 'g2', 'g3', 'g4'], timeframes: null } })
    expect(al?.many?.map(a => [a.alias, a.kind, a.symbol])).toEqual([['g1', 'chart', 'SPY'], ['g2', 'chart', 'QQQ'], ['g3', 'chart', 'NVDA'], ['g4', 'chart', 'TSLA']])
    // a single-object creator is unchanged
    expect(aliasOf({ action: 'chartGrid.set', target: 'b1', args: { symbols: SYMS, as: null } })).toBeNull()
  })

  it('grid step (as g1…g4), then SEPARATE steps chart.setTimeframe on g1/g2 (new cells) and g3 (the reused NVDA) → each lands', async () => {
    srv = installStepServer(p, [
      gridStep,
      { action: 'chart.setTimeframe', target: 'g1', args: { timeframe: 'W' } },
      { action: 'chart.setTimeframe', target: 'g3', args: { timeframe: 'D' } },
      { reply: 'Done.' },
    ])
    const m = p.mount(...start())
    await m.say(F_TEXT)
    await settled()
    expect(srv.results.map(r => r.status), JSON.stringify(srv.results)).toEqual(['done', 'done', 'done'])
    expect(tfs(m)).toEqual({ SPY: 'W', QQQ: 'D', NVDA: 'D', TSLA: 'D' })
  }, 60000)

  // AUDIT G7: a cell whose ticker is on TWO charts after the grid step (a NEW NVDA beside the member's own) is never bound to
  // one of them — a later v2 step on it is refused, and neither NVDA chart changes; the other cell binds as usual
  it('ticker on two charts → that cell stays unbound: a later step on it is refused; the other cell lands', async () => {
    srv = installStepServer(p, [
      (c) => ({ action: 'chartGrid.set', target: c.body.context.board[0].ref, args: { symbols: ['SPY', 'NVDA'], timeframe: null, layout: 'grid', new_charts: true, watchlist: null, replace: null, timeframes: null, as: ['g1', 'g2'] } }),
      { action: 'chart.setTimeframe', target: 'g2', args: { timeframe: 'W' } },
      { action: 'chart.setTimeframe', target: 'g1', args: { timeframe: 'W' } },
      { reply: 'Done.' },
    ])
    const m = p.mount(...TWO('NVDA', 'AMD'))
    await m.say('Add a new grid with SPY and a second NVDA chart.')
    await settled()
    expect(srv.results.map(r => r.status), JSON.stringify(srv.results)).toEqual(['done', 'refused', 'done'])
    const charts = m.h.charts.list()
    expect(charts.filter(c => c.symbol === 'NVDA').map(c => c.tf)).toEqual(['D', 'D'])
    expect(charts.find(c => c.symbol === 'SPY').tf).toBe('W')
  }, 60000)

  // AUDIT G8: cells bind by TICKER, never by board order — here the kept charts keep their places (reversed against the
  // cells), so the first cell (SPY) is the bottom-right chart
  it('cells in a different order than the board → g1 names SPY’s chart (bottom-right), not the top-left one', async () => {
    srv = installStepServer(p, [
      (c) => ({ action: 'chartGrid.set', target: c.body.context.board[0].ref, args: { symbols: SYMS, timeframe: null, layout: 'grid', new_charts: null, watchlist: null, replace: 'charts', timeframes: null, as: ['g1', 'g2', 'g3', 'g4'] } }),
      { action: 'chart.setTimeframe', target: 'g1', args: { timeframe: 'W' } },
      { reply: 'Done.' },
    ])
    const m = p.mount(...FOUR(['TSLA', 'NVDA', 'QQQ', 'SPY']))
    await m.say('Replace my charts with a 2x2 grid of SPY, QQQ, NVDA and TSLA.')
    await settled()
    expect(srv.results.map(r => r.status), JSON.stringify(srv.results)).toEqual(['done', 'done'])
    expect(m.h.charts.list().map(c => [c.symbol, c.position, c.tf])).toEqual([['TSLA', 'top-left', 'D'], ['NVDA', 'top-right', 'D'], ['QQQ', 'bottom-left', 'D'], ['SPY', 'bottom-right', 'W']])
  }, 60000)
})
