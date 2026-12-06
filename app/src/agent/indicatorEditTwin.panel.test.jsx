// RC-B / Q-1 / Q-2 through the REAL Agent panel (CHARTS-FULFILMENT-AUDIT 12-06). The model is scripted as a correct model
// reading this head's context; fixture tickers only, no market data.
//   RC-B (owner (i)): the edits aimed at each chart's `indicators` row land on THAT chart (and only it); the receipt names it.
//   Q-1 (acceptance 2c): a remove of an indicator that was never on the chart is not called "not on it any more".
//   Q-2 ((f) / 3a): after chartGrid.set re-symbols the reused chart, the same request's change on it is receipted by its NEW ticker.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup, screen } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, bareSettings } from './testing/panelHarness'
import { mergeChartSettings } from '../components/chart/chartDefaults'
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()
afterEach(() => { vi.restoreAllMocks(); cleanup(); document.body.innerHTML = '' })

const W = (id, x, y, w, h, { tf = 'D', bare = false } = {}) => ({ id, x, y, w, h, type: 'chart', color: 'N', opts: { tf, ...(bare ? { settings: bareSettings() } : {}) } })
const QUAD = (syms, o = {}) => ({ widgets: [W('c0', 0, 0, 12, 10, o), W('c1', 12, 0, 12, 10, o), W('c2', 0, 10, 12, 10, o), W('c3', 12, 10, 12, 10, o)], syms })
const TRIO = (syms, o = {}) => ({ widgets: [W('c0', 0, 0, 8, 20, o), W('c1', 8, 0, 8, 20, o), W('c2', 16, 0, 8, 20, o)], syms })
const SOLO = (sym, o = {}) => ({ widgets: [W('c0', 0, 0, 24, 20, o)], syms: [sym] })

const cref = (b, S) => (b.context.charts || []).find(c => c.symbol === S)?.ref
const iref = (b, S) => (b.context.indicators || []).find(e => e.symbol === S)?.ref
const xref = (b, S) => (b.context.indicatorEdits || []).find(e => e.symbol === S)?.ref
const inst = (b, S, name) => ((b.context.indicators || []).find(e => e.symbol === S)?.indicators || []).find(i => i.name === name)?.id
const cgrid = (symbols, replace = null) => ({ action: 'chartGrid.set', target: 'board', args: { symbols, timeframe: null, layout: 'grid', new_charts: null, watchlist: null, replace } })

// one chart's indicators as drawn (legacy overlays and instances in one list): "sma(200)", "ema(9):yellow", "rsi(28)"
const YELLOW = /#ffff00/i
function drawn(board) {
  return Object.fromEntries(board.state.widgets.filter(w => w.type === 'chart').map(w => {
    const cs = mergeChartSettings(w.opts?.settings ? JSON.stringify(w.opts.settings) : null)
    const ovl = (cs.overlays || []).filter(o => o && o.enabled !== false && !o.removed).map(o => `${o.type}(${o.period})${YELLOW.test(o.color || '') ? ':yellow' : ''}`)
    const ind = (cs.indicatorInstances || []).filter(i => !i.deleted).map(i => `${i.defId === 'movingAverage' ? (i.inputs?.maType || 'ma') : i.defId}${i.inputs?.period != null ? `(${i.inputs.period})` : ''}${YELLOW.test(JSON.stringify([i.inputs?.color, i.presentation])) ? ':yellow' : ''}`)
    return [board.state.groupSyms[`N:${w.id}`], { tf: w.opts?.tf || null, ind: [...ovl, ...ind] }]
  }))
}

async function run(board, say, plan, { setup = [], tickers = [] } = {}) {
  const p = setupPanel({ tickers })
  const m = p.mount(board.widgets, Object.fromEntries(board.widgets.map((w, i) => [`N:${w.id}`, board.syms[i]])))
  for (const [s, pl] of setup) { p.st.envelopes.push((b) => p.env('apply', pl(b))); await m.say(s) }
  const before = drawn(m.board)
  let body = null
  p.st.envelopes.push((b) => { body = b; return p.env('apply', plan(b)) })
  let out = String(await m.say(say) || '')
  const proposed = p.proposals().length ? out : null
  if (p.proposals().length && screen.queryAllByRole('button', { name: 'Apply' }).length) out += String(await m.click('Apply') || '')
  return { p, m, out, proposed, before, after: drawn(m.board), body }
}

describe('RC-B: edits aimed at the read-only indicators rows land on the same chart', () => {
  it('owner (i): remove SMA 200 from QQQ, EMA 9 on SPY yellow, RSI on NVDA 14 → 28 — every op at the indicators ref', async () => {
    const { out, before, after, body } = await run(QUAD(['SPY', 'QQQ', 'NVDA', 'TSLA']),
      'Remove the SMA 200 from QQQ, change the EMA 9 on SPY to bright yellow, and change the RSI period on NVDA from 14 to 28',
      (b) => [
        { action: 'indicator.remove', target: iref(b, 'QQQ'), args: { instance: inst(b, 'QQQ', 'SMA 200') } },
        { action: 'indicatorStyle.set', target: iref(b, 'SPY'), args: { instance: inst(b, 'SPY', 'EMA 9'), property: 'color', value: '#FFFF00', output: null } },
        { action: 'indicator.update', target: iref(b, 'NVDA'), args: { instance: inst(b, 'NVDA', 'RSI (14)'), inputs: [{ key: 'period', value: 28 }] } },
      ],
      { setup: [['add RSI to NVDA', (b) => [{ action: 'indicator.add', target: xref(b, 'NVDA'), args: { defId: 'rsi', inputs: null } }]]] })
    expect(iref(body, 'QQQ')).not.toBe(xref(body, 'QQQ'))                      // the context still lists both tables
    expect(out).not.toMatch(/not on the workspace/)
    expect(before.QQQ.ind).toContain('sma(200)')
    expect(before.SPY.ind).toContain('ema(9)')
    expect(before.NVDA.ind).toContain('rsi(14)')
    // each edit on its own chart, and only that edit
    expect(after.QQQ.ind).toEqual(before.QQQ.ind.filter(o => o !== 'sma(200)'))
    expect(after.SPY.ind).toEqual(before.SPY.ind.map(o => (o === 'ema(9)' ? 'ema(9):yellow' : o)))
    expect(after.NVDA.ind).toEqual(before.NVDA.ind.map(o => (o === 'rsi(14)' ? 'rsi(28)' : o)))
    expect(after.TSLA).toEqual(before.TSLA)
  }, 60000)

  it('one remove at QQQ\'s indicators ref: lands on QQQ only, and the receipt names QQQ\'s chart', async () => {
    const { out, before, after } = await run(QUAD(['SPY', 'QQQ', 'NVDA', 'TSLA']), 'Remove the SMA 200 from QQQ',
      (b) => [{ action: 'indicator.remove', target: iref(b, 'QQQ'), args: { instance: inst(b, 'QQQ', 'SMA 200') } }])
    expect(out).not.toMatch(/not on the workspace/)
    expect(before.QQQ.ind).toContain('sma(200)')
    expect(after.QQQ.ind).toEqual(before.QQQ.ind.filter(o => o !== 'sma(200)'))
    for (const s of ['SPY', 'NVDA', 'TSLA']) expect(after[s]).toEqual(before[s])
    expect(out).toMatch(/\(QQQ\)/)
    expect(out).not.toMatch(/\((?:SPY|NVDA|TSLA)\)/)
  }, 60000)

  it('guardrail: a chart op aimed at an indicators ref is still refused, nothing changes', async () => {
    const { out, before, after } = await run(QUAD(['SPY', 'QQQ', 'NVDA', 'TSLA']), 'QQQ to weekly',
      (b) => [{ action: 'chart.setTimeframe', target: iref(b, 'QQQ'), args: { timeframe: 'W' } }])
    expect(after).toEqual(before)
    expect(out).toMatch(/didn.t change anything/)
  }, 60000)
})

describe('Q-1 (acceptance 2c): an indicator that was never on the chart', () => {
  it('"remove the 100 EMA from XLK" → "That indicator isn\'t on Chart (XLK)." — not "any more"', async () => {
    const { out, after } = await run(TRIO(['XLK', 'XLV', 'XLY'], { tf: 'W', bare: true }), 'XLK to daily, add MACD to XLV and XLY, and remove the 100 EMA from XLK',
      (b) => [{ action: 'chart.setTimeframe', target: cref(b, 'XLK'), args: { timeframe: 'D' } },
        { action: 'indicator.add', target: xref(b, 'XLV'), args: { defId: 'macd', inputs: null } },
        { action: 'indicator.add', target: xref(b, 'XLY'), args: { defId: 'macd', inputs: null } },
        { action: 'indicator.remove', target: xref(b, 'XLK'), args: { instance: '#100:ema' } }],
      { tickers: ['XLV', 'XLY'] })
    expect(out).toContain("That indicator isn't on Chart (XLK).")
    expect(out).not.toMatch(/any more/)
    expect(after.XLK.tf).toBe('D')
  }, 60000)
})

describe('Q-2 ((f) / 3a): the reused chart is receipted by the ticker it now shows', () => {
  it.each([
    ['3a', 'build a 2x2 of AMD, AVGO, MU and INTC with AMD and AVGO on weekly and the other two on 5-minute', ['AMD', 'AVGO', 'MU', 'INTC'], 'W', 'AMD', /Weekly/],
    ['(f)', 'Open four charts in a 2x2 grid with SPY, QQQ, NVDA and TSLA. Make SPY and QQQ daily and NVDA and TSLA hourly.', ['SPY', 'QQQ', 'NVDA', 'TSLA'], 'D', 'SPY', /Daily/],
  ])('%s: chartGrid.set + the reused chart\'s timeframe', async (_id, say, syms, tf, first, tfWord) => {
    const { out, after } = await run(SOLO('AAPL', { tf: '15' }), say,
      (b) => [cgrid(syms), { action: 'chart.setTimeframe', target: cref(b, 'AAPL'), args: { timeframe: tf } }])
    expect(after[first].tf).toBe(tf)
    expect(out).toMatch(new RegExp(`\\(${first}\\): Switched timeframe to ${tfWord.source}`))
    expect(out).not.toMatch(/\(AAPL\)/)
  }, 60000)
  it('the PROPOSAL (replace: "charts" asks first) already names the reused chart by its new ticker, and Apply lands it', async () => {
    const { proposed, out, after } = await run(SOLO('AAPL', { tf: '15' }), 'replace my charts with a 2x2 of AMD, AVGO, MU and INTC, AMD on weekly',
      (b) => [cgrid(['AMD', 'AVGO', 'MU', 'INTC'], 'charts'), { action: 'chart.setTimeframe', target: cref(b, 'AAPL'), args: { timeframe: 'W' } }])
    expect(proposed, 'a replace asks before it acts').toBeTruthy()
    expect(proposed).toMatch(/\(AMD\): Switch timeframe to Weekly/)
    expect(proposed).not.toMatch(/\(AAPL\)/)
    expect(after.AMD.tf).toBe('W')
    expect(out.slice(proposed.length)).not.toMatch(/\(AAPL\)/)
  }, 60000)
})
