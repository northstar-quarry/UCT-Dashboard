// ⭐⭐ (2026-12-13, failure study breadth-025) ONE READ WITH NO DATA NEVER BLANKS THE WHOLE JAVASCRIPT INDICATOR.
//
// `ECON:UST10Y` held no bars on the chart, the run was refused by that read's name (the pane: "not drawn"), and the
// copper/gold line beside it, which never reads it, drew nothing either. A read whose bars are SETTLED as absent is now a
// column of blanks for the script, and the strip names it; a read still loading still waits, and a read refused for any
// other reason still refuses the run.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors, externalReadNotices } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane, missingReadSentence } from './scriptColumns'
import { storeTickerOf } from './otherSymbols'
import { SOURCE_STATUS } from './secondaryBars.js'
import { FINANCIAL_KEY } from './pineFinancial.js'
import './jsLane/install.js'

const YIELD = 'ECON:UST10Y'
const DAYS = Array.from({ length: 30 }, (_, i) => new Date(Date.UTC(2026, 0, 5 + i)).toISOString().slice(0, 10))
const CHART = DAYS.map((t, i) => ({ t, o: 100 + i, h: 101 + i, l: 99 + i, c: 100 + i, v: 1000 }))
const vals = (c) => Array.from(c || [], (v) => (Number.isFinite(v) ? v : null))

const dataScript = { id: 'u_jsmiss', name: 'Copper gold and yields', version: 1,
  compute: { kind: 'script', fn: 'script:u_jsmiss', rev: 1, data: [YIELD],
    source: `indicator({ data: ['${YIELD}'], outputs: { cg: {}, y: {} },
      compute(bar) { return { cg: bar.close / 2, y: bar.data('${YIELD}') } } })` },
  outputs: [{ key: 'cg', type: 'line' }, { key: 'y', type: 'line' }] }
const symbolScript = { id: 'u_jsmiss2', name: 'Ratio', version: 1,
  compute: { kind: 'script', fn: 'script:u_jsmiss2', rev: 1, symbols: ['XLB'],
    source: `indicator({ symbols: ['XLB'], outputs: { a: {}, r: {} },
      compute(bar) { const x = bar.symbol('XLB'); return { a: bar.close, r: x === null ? null : bar.close / x } } })` },
  outputs: [{ key: 'a', type: 'line' }, { key: 'r', type: 'line' }] }

const countdown = { id: 'u_jsmiss3', name: 'Days to', version: 1,
  compute: { kind: 'script', fn: 'script:u_jsmiss3', rev: 1, data: ['EV-FNE-D0'],
    source: `indicator({ data: ['EV-FNE-D0'], outputs: { f: {}, e: {} },
      compute(bar) { return { f: bar.close * 2, e: bar.data('EV-FNE-D0') } } })` },
  outputs: [{ key: 'f', type: 'line' }, { key: 'e', type: 'line' }] }
const filed = (financial) => ({ ...ctx('XLB', SOURCE_STATUS.NO_DATA), symbol: { ticker: 'SPY', exchange: 'NYSEARCA' },
  secondary: new Map([[FINANCIAL_KEY, financial]]) })

const ctx = (ticker, status) => ({ tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false,
  exchangeOf: () => 'NYSEARCA', secondary: new Map([[storeTickerOf(ticker), { status, bars: [] }]]) })

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

describe('a declared read with no data: blank, named, and the rest still draws', () => {
  it('⭐⭐ THE CASE: the yield has no bars, the copper/gold line draws and the yield line is blank', () => {
    const cols = computeFor(dataScript, CHART, {}, ctx(YIELD, SOURCE_STATUS.NO_DATA))
    expect(columnErrors(cols)).toEqual({})
    expect(vals(cols.cg)).toEqual(CHART.map((b) => b.c / 2))
    expect(vals(cols.y).every((v) => v === null)).toBe(true)
    const said = externalReadNotices(dataScript, cols).map((n) => n.reason)
    expect(said).toContain(missingReadSentence(YIELD))
    expect(missingReadSentence(YIELD)).toMatch(/^10Y Treasury Constant Maturity Yield \(`ECON:UST10Y`\) has no data here/)
  })

  it('⭐ another symbol with no bars is read as blanks too', () => {
    const cols = computeFor(symbolScript, CHART, {}, ctx('XLB', SOURCE_STATUS.NO_DATA))
    expect(columnErrors(cols)).toEqual({})
    expect(vals(cols.a)).toEqual(CHART.map((b) => b.c))
    expect(vals(cols.r).every((v) => v === null)).toBe(true)
    expect(externalReadNotices(symbolScript, cols).map((n) => n.reason).join(' ')).toMatch(/`XLB` has no data here/)
  })

  it('⭐⭐ (2026-12-31) a fund files no company figures: that one is blank and named, the rest draws', () => {
    for (const financial of [{ symbol: 'SPY', familyState: 'none', fields: {} },
      { symbol: 'SPY', familyState: 'ok', fields: { 'UCT_NEXT_EARNINGS_DAYS:D': { state: 'missing' } } }]) {
      resetScriptColumns()
      const cols = computeFor(countdown, CHART, {}, filed({ status: 'available', symbol: 'SPY', rev: '1', financial }))
      expect(columnErrors(cols)).toEqual({})
      expect(vals(cols.f)).toEqual(CHART.map((b) => b.c * 2))
      expect(vals(cols.e).every((v) => v === null)).toBe(true)
      expect(externalReadNotices(countdown, cols).map((n) => n.reason)).toEqual([missingReadSentence('EV-FNE-D0')])
    }
  })

  it('⛔ a company figure still on its way waits, and one that could not be read is still refused', () => {
    expect(vals(computeFor(countdown, CHART, {}, filed({ status: 'loading', symbol: 'SPY' })).f)).toEqual([])
    resetScriptColumns()
    const cols = computeFor(countdown, CHART, {}, filed({ status: 'error', symbol: 'SPY' }))
    expect(Object.keys(columnErrors(cols)).sort()).toEqual(['e', 'f'])
  })

  it('⛔ a read still loading waits: never run on a blank it may yet fill', () => {
    const cols = computeFor(dataScript, CHART, {}, ctx(YIELD, SOURCE_STATUS.LOADING))
    expect(vals(cols.cg)).toEqual([])
  })

  it('⛔ a read refused for its plan is still refused by name', () => {
    const cols = computeFor(dataScript, CHART, {}, ctx(YIELD, SOURCE_STATUS.DENIED))
    expect(Object.keys(columnErrors(cols)).length).toBeGreaterThan(0)
  })
})
