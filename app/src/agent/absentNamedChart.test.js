// absentNamedChartAsk's own guards (deixis.js), kinds and capabilities injected; the ticker search's verdicts seeded through
// groundSymbols with a stand-in search. Fixture tickers only.
import { describe, it, expect, beforeEach } from 'vitest'
import { absentNamedChartAsk } from './deixis'
import { groundSymbols, groundingOf, _resetGrounding } from './nl/tickers'

const KINDS = { chart: { name: 'chart', list: (h) => h.charts.list() }, board: { name: 'board', list: () => [{ ref: 'b1' }] } }
const CAPS = { 'chart.setTimeframe': { target: 'chart' }, 'chart.read': { target: 'chart', query: true }, 'chart.addTab': { target: 'board' } }
const host = { charts: { list: () => [{ ref: 'w1', symbol: 'NVDA', label: 'Chart (NVDA)' }] } }
const ask = (text, ops) => absentNamedChartAsk({ host, ops, text, getTargetKind: (k) => KINDS[k] || null, getCapability: (a) => CAPS[a] || null })
const ROWS = { AMD: [{ ticker: 'AMD', name: 'Fixture AMD' }], ALL: [{ ticker: 'ALL', name: 'Fixture ALL' }], RSI: [{ ticker: 'RSI', name: 'Fixture RSI' }] }
const fetchFn = async (u) => ({ ok: true, json: async () => ({ results: ROWS[(/q=([^&]+)/.exec(u) || [])[1]?.toUpperCase()] || [] }) })
beforeEach(async () => { _resetGrounding(); await groundSymbols(['AMD', 'ALL', 'RSI'], { fetchFn }) })

describe('absentNamedChartAsk', () => {
  it('a change on the only chart, the words naming AMD → asked', () => {
    expect(ask('switch the AMD chart to hourly', [{ action: 'chart.setTimeframe', target: 'w1', args: { timeframe: '60' } }])?.ask?.text).toBe("AMD isn't on your board. Which chart do you mean?")
  })
  it('a query (a read, no change) on the only chart → not asked', () => {
    expect(ask('what is the AMD chart showing', [{ action: 'chart.read', target: 'w1', args: {} }])).toBeNull()
  })
  it('NO verdict (the search did not answer) for a word that could be a ticker → asked (fail closed, AUDIT-1 F1)', () => {
    expect(ask('switch the zqzq chart to hourly', [{ action: 'chart.setTimeframe', target: 'w1', args: { timeframe: '60' } }])?.ask?.text).toBe("zqzq isn't on your board. Which chart do you mean?")
  })
  it('NO verdict, but plainly a word by its own class — a reserved period word ("ytd") or a pronoun ("one") — never asks, even where the UCT lexicon is not loaded', () => {
    const op = [{ action: 'chart.setTimeframe', target: 'w1', args: { timeframe: '60' } }]
    expect(ask('switch the ytd chart to hourly', op)).toBeNull()
    expect(ask('switch the one chart to hourly', op)).toBeNull()
  })
  it('A9: a timeframe or state description in a chart’s place ("the weekly chart", "the empty chart") never asks with no verdict, even where the UCT lexicon is not loaded', () => {
    const op = [{ action: 'chart.setTimeframe', target: 'w1', args: { timeframe: '60' } }]
    expect(ask('switch the weekly chart to hourly', op)).toBeNull()
    expect(ask('switch the empty chart to hourly', op)).toBeNull()
  })
  it('the search ANSWERED: no such security, no near ticker, in lower case → not asked', async () => {
    await groundSymbols(['zqzq'], { fetchFn })
    expect(ask('switch the zqzq chart to hourly', [{ action: 'chart.setTimeframe', target: 'w1', args: { timeframe: '60' } }])).toBeNull()
  })
  it('…in lower case beside an unrelated ticker in capitals ("like NVDA") → still not asked', async () => {
    await groundSymbols(['zqzq'], { fetchFn })
    expect(ask('switch the zqzq chart to hourly like NVDA', [{ action: 'chart.setTimeframe', target: 'w1', args: { timeframe: '60' } }])).toBeNull()
  })
  it('…in CAPITALS (a ticker typed as one) → asked', async () => {
    await groundSymbols(['ZQZQ'], { fetchFn })
    expect(ask('switch the ZQZQ chart to hourly', [{ action: 'chart.setTimeframe', target: 'w1', args: { timeframe: '60' } }])?.ask).toBeTruthy()
  })
  it('a company name the search found several tickers for, none of them on the board → asked; one of them on the board → not this question', async () => {
    const amb = async (u) => ({ ok: true, json: async () => ({ results: /q=zqco/i.test(u) ? [{ ticker: 'ZQA', name: 'Zqco' }, { ticker: 'ZQB', name: 'Zqco' }] : [] }) })
    await groundSymbols(['zqco'], { fetchFn: amb })
    const op = [{ action: 'chart.setTimeframe', target: 'w1', args: { timeframe: '60' } }]
    expect(ask('switch the zqco chart to hourly', op)?.ask).toBeTruthy()
    const h = { charts: { list: () => [{ ref: 'w1', symbol: 'NVDA', label: 'Chart (NVDA)' }, { ref: 'w2', symbol: 'ZQA', label: 'Chart (ZQA)' }] } }
    expect(absentNamedChartAsk({ host: h, ops: op, text: 'switch the zqco chart to hourly', getTargetKind: (k) => KINDS[k] || null, getCapability: (a) => CAPS[a] || null })).toBeNull()
  })
  it('a failed lookup is not remembered: groundSymbols after a network error leaves no verdict', async () => {
    _resetGrounding()
    await groundSymbols(['ZQFAIL'], { fetchFn: async () => { throw new Error('network') } })
    await groundSymbols(['ZQHTTP'], { fetchFn: async () => ({ ok: false, status: 500, json: async () => ({}) }) })
    expect(groundingOf('ZQFAIL')).toBeNull()
    expect(groundingOf('ZQHTTP')).toBeNull()
  })
  it('a failed NEAR-ticker lookup (the main search answered) is not remembered either, and suggests nothing (AUDIT-1 F3)', async () => {
    _resetGrounding()
    const nearFails = async (u) => { if (/q=ZQN(?:&|$)/i.test(u)) throw new Error('network'); return { ok: true, json: async () => ({ results: [] }) } }
    const out = await groundSymbols(['ZQNN'], { fetchFn: nearFails })
    expect(out.unknown.has('ZQNN')).toBe(true)
    expect(groundingOf('ZQNN')).toBeNull()
  })
  it('an op on no existing chart (a board op without a chart widget) → not asked', () => {
    expect(ask('add a tab to the AMD chart', [{ action: 'chart.addTab', target: 'b1', args: { widget: 'w9', name: 'Swing' } }])).toBeNull()
  })
  it('a reserved word the search also knows as a ticker ("the all chart") → not asked', () => {
    expect(ask('switch the all chart to hourly', [{ action: 'chart.setTimeframe', target: 'w1', args: { timeframe: '60' } }])).toBeNull()
  })
  it('a word a board chart answers to by what it SHOWS (an RSI on it), though the search knows RSI as a ticker → not asked', () => {
    const h = { charts: { list: () => [{ ref: 'w1', symbol: 'NVDA', label: 'Chart (NVDA)', cs: { indicatorInstances: [{ instanceId: 'i1', defId: 'rsi' }] } }] } }
    const r = absentNamedChartAsk({ host: h, ops: [{ action: 'chart.setTimeframe', target: 'w1', args: { timeframe: '60' } }], text: 'switch the rsi chart to hourly', getTargetKind: (k) => KINDS[k] || null, getCapability: (a) => CAPS[a] || null })
    expect(r).toBeNull()
  })
})
