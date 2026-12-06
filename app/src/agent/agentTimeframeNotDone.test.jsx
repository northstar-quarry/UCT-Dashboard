// RC-A (Charts fulfilment audit 2026-12-06; owner (f), acceptance 3a / 3b): "a 2x2 of SPY, QQQ, NVDA and TSLA, SPY and QQQ
// daily and NVDA and TSLA hourly" built the grid and silently left the hourly part undone. Two halves:
//   1. chartGrid.set carries a timeframe PER CELL (#3997 `timeframes`): the grid and every timeframe in one change, the
//      receipt naming each — no new mechanism here, pinned through the real panel;
//   2. FULFILMENT ACCOUNTING (notDone.js timeframeNotDoneLines): when a plan that makes or re-times charts leaves a timeframe
//      the words name on no chart, the turn SAYS so ("Not done: no chart was set to hourly …"), never drops it.
// Real AgentPanel, scripted model plans; fixture tickers only.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup, screen } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel } from './testing/panelHarness'
import { timeframesSaid, timeframeNotDoneLines } from './notDone'
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()
afterEach(() => { vi.restoreAllMocks(); cleanup(); document.body.innerHTML = '' })

const W = (id, x, y, w, h, tf = 'D') => ({ id, x, y, w, h, type: 'chart', color: 'N', opts: { tf } })
const SOLO = (sym, tf) => ({ widgets: [W('c0', 0, 0, 24, 20, tf)], syms: [sym] })
const EMPTY = { widgets: [], syms: [] }
const grid = (symbols, { timeframe = null, timeframes = null } = {}) => ({ action: 'chartGrid.set', target: 'board', args: { symbols, timeframe, layout: 'grid', new_charts: null, watchlist: null, replace: null, timeframes } })
const cref = (b, S) => (b.context.charts || []).find(c => c.symbol === S)?.ref

const F = 'Open four charts in a 2x2 grid with SPY, QQQ, NVDA and TSLA. Make SPY and QQQ daily and NVDA and TSLA hourly.'
const A3 = 'build a 2x2 of AMD, AVGO, MU and INTC with AMD and AVGO on weekly and the other two on 5-minute'
const B3 = 'four charts please: XLF top left, XLE top right, XLU bottom left, XLP bottom right; daily on the top row, hourly on the bottom row'

async function run(board, say, plan, tickers = []) {
  const p = setupPanel({ tickers })
  const m = p.mount(board.widgets, Object.fromEntries(board.widgets.map((w, i) => [`N:${w.id}`, board.syms[i]])))
  p.st.envelopes.push((b) => p.env('apply', plan(b)))
  await m.say(say)
  const charts = m.board.state.widgets.filter(w => w.type === 'chart').map(w => ({ sym: m.board.state.groupSyms[`N:${w.id}`], tf: w.opts?.tf ?? null }))
  return { text: screen.getByTestId('agent-transcript').textContent, charts }
}

describe('the words name per-chart timeframes: chartGrid.set `timeframes` does all of it in one change', () => {
  it.each([
    ['owner (f)', SOLO('AAPL', '15'), F, ['SPY', 'QQQ', 'NVDA', 'TSLA'], ['D', 'D', '60', '60'], [], /SPY \(daily\), QQQ \(daily\), NVDA \(1-hour\) and TSLA \(1-hour\)/],
    ['acceptance 3a', SOLO('AAPL', '15'), A3, ['AMD', 'AVGO', 'MU', 'INTC'], ['W', 'W', '5', '5'], [], /AMD \(weekly\), AVGO \(weekly\), MU \(5-minute\) and INTC \(5-minute\)/],
    ['acceptance 3b', EMPTY, B3, ['XLF', 'XLE', 'XLU', 'XLP'], ['D', 'D', '60', '60'], ['XLU', 'XLP'], /XLF \(daily\), XLE \(daily\), XLU \(1-hour\) and XLP \(1-hour\)/],
  ])('%s: every cell on its own timeframe, the receipt names each, nothing said as not done', async (_n, board, say, syms, tfs, tickers, receipt) => {
    const r = await run(board, say, () => [grid(syms, { timeframes: tfs })], tickers)
    expect(r.charts.map(c => `${c.sym}/${c.tf}`)).toEqual(syms.map((s, i) => `${s}/${tfs[i]}`))
    expect(r.text).toMatch(receipt)
    expect(r.text).not.toMatch(/Not done/)
  }, 60000)
})

describe('a plan that leaves a named timeframe on no chart: the part is SAID, never dropped (the audit plans)', () => {
  it('owner (f): one grid, only the reused chart re-timed — "hourly" is said as not done', async () => {
    const r = await run(SOLO('AAPL', '15'), F, (b) => [grid(['SPY', 'QQQ', 'NVDA', 'TSLA']), { action: 'chart.setTimeframe', target: cref(b, 'AAPL'), args: { timeframe: 'D' } }])
    expect(r.text).toMatch(/Not done: no chart was set to hourly/)
  }, 60000)
  it('acceptance 3a: weekly is set on one chart, 5-minute on none — only 5-minute is said', async () => {
    const r = await run(SOLO('AAPL', '15'), A3, (b) => [grid(['AMD', 'AVGO', 'MU', 'INTC']), { action: 'chart.setTimeframe', target: cref(b, 'AAPL'), args: { timeframe: 'W' } }])
    expect(r.text).toMatch(/Not done: no chart was set to 5-minute —/)
    expect(r.text).not.toMatch(/set to weekly/)
  }, 60000)
  it('acceptance 3b: a grid with no timeframe at all — hourly is said (daily is the new charts\' default)', async () => {
    const r = await run(EMPTY, B3, () => [grid(['XLF', 'XLE', 'XLU', 'XLP'])], ['XLU', 'XLP'])
    expect(r.text).toMatch(/Not done: no chart was set to hourly/)
  }, 60000)
})

describe('never a false "not done"', () => {
  it('a timeframe a chart on the board already shows ("keep SPY weekly") is not missing', async () => {
    const r = await run({ widgets: [W('c0', 0, 0, 12, 20, 'W'), W('c1', 12, 0, 12, 20)], syms: ['SPY', 'QQQ'] },
      'keep SPY weekly and make QQQ hourly', (b) => [{ action: 'chart.setTimeframe', target: cref(b, 'QQQ'), args: { timeframe: '60' } }])
    expect(r.text).not.toMatch(/Not done/)
  }, 60000)
  it('a timeframe the plan spells its own way ("1W", "weekly") is read as the schema reads it', () => {
    for (const t of ['1W', 'weekly', 'w', 'W']) {
      expect(timeframeNotDoneLines('QQQ to the weekly timeframe', { ops: [{ action: 'chart.setTimeframe', args: { timeframe: t } }] }), t).toEqual([])
    }
  })
  it('a request that makes or re-times no chart says nothing about timeframes ("a daily RSI")', () => {
    expect(timeframeNotDoneLines('add a daily RSI to NVDA', { ops: [{ action: 'indicator.add', args: {} }] })).toEqual([])
  })
})

describe('timeframesSaid: by grammar, only with a number or as an -ly word', () => {
  it.each([
    ['SPY daily and NVDA hourly', ['D', '60']],
    ['AMD weekly, the other two on 5-minute', ['W', '5']],
    ['a 1 hour chart and a 15 min one', ['60', '15']],
    ['monthly', ['M']],
    ['the 200-day SMA and the 50 day', []],            // a period, not a chart timeframe (not a value a chart offers)
    ['every day this week', []],                       // bare units never read
    ['a 4-hour chart', []],                            // not a timeframe a chart offers: not read (setTimeframe refuses it itself)
  ])('%s', (t, want) => { expect(timeframesSaid(t)).toEqual(want) })
  it('the line lists every missing timeframe once, in the order said', () => {
    expect(timeframeNotDoneLines('SPY daily, NVDA hourly and AMD weekly', { ops: [{ action: 'chartGrid.set', args: { symbols: ['SPY', 'NVDA', 'AMD'], timeframe: null } }] }))
      .toEqual(['Not done: no chart was set to hourly and weekly — say which charts should be hourly and weekly and I\'ll change them.'])
  })
})
