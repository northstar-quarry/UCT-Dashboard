// absentNamedChartAsk's own guards (deixis.js), kinds and capabilities injected; the ticker search's verdicts seeded through
// groundSymbols with a stand-in search. Fixture tickers only.
import { describe, it, expect, beforeEach } from 'vitest'
import { absentNamedChartAsk } from './deixis'
import { groundSymbols, _resetGrounding } from './nl/tickers'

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
  it('a word the search never grounded → not asked', () => {
    expect(ask('switch the ZQZQ chart to hourly', [{ action: 'chart.setTimeframe', target: 'w1', args: { timeframe: '60' } }])).toBeNull()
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
