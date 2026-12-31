// ⭐⭐ (2026-12-16, dev ask L003) THE CHART AND THE DOOR COUNT ONE BUDGET, AND AN INDICATOR OVER IT SAYS SO.
//
// "Did this stock beat its sector fund?" was written with the eleven sector funds declared, one symbol setting and the
// UCT data read `SECTOR:ETF`. The door's guard counts symbols: 12, the most one indicator may read, so it was saved. The
// chart's fetch plan also counted the data read: 13, so it fetched nothing, the data read never arrived, and the pane
// said "UCT is running this script" for good. Both ends now count the same thing, and a declaration that truly is over
// the budget is refused by name before anything is waited for.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { computeFor, columnErrors } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane } from './scriptColumns'
import { fetchableOtherSymbols } from './otherSymbols'
import { instanceDocumentForFetch } from './symbolInputs.js'
import { OTHER_SYMBOL_BUDGET, OTHER_SYMBOL_FAN_OUT } from './crossSymbolCode.js'
import './jsLane/install.js'

const FUNDS = ['XLK', 'XLF', 'XLV', 'XLY', 'XLP', 'XLE', 'XLI', 'XLB', 'XLU', 'XLRE', 'XLC',
  ...Array.from({ length: 28 }, (_, i) => `AA${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}`)]
const DAYS = Array.from({ length: 30 }, (_, i) => new Date(Date.UTC(2026, 0, 5 + i)).toISOString().slice(0, 10))
const CHART = DAYS.map((t, i) => ({ t, o: 100 + i, h: 101 + i, l: 99 + i, c: 100 + i, v: 1000 }))
const doc = (id, symbols) => ({ id, name: 'Beat or lag', version: 1,
  inputs: [{ key: 'other', label: 'Other fund', type: 'string', default: 'SMH', scriptRead: 'symbol' }],
  compute: { kind: 'script', fn: `script:${id}`, rev: 1, data: ['SECTOR:ETF'], symbols,
    source: `indicator({ data: ['SECTOR:ETF'], symbols: ${JSON.stringify(symbols)},
      inputs: { other: { type: 'symbol', default: 'SMH', label: 'Other fund' } }, outputs: { a: {} },
      compute(bar) { return { a: bar.data('SECTOR:ETF') } } })` },
  outputs: [{ key: 'a', type: 'line' }] })
const ctx = { tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false, exchangeOf: () => 'NYSEARCA', secondary: new Map() }

beforeAll(async () => { await warmScriptLane() })
beforeEach(() => resetScriptColumns())

describe('one fetch budget for the door and the chart', () => {
  it('the case is exactly at the budget by the shared guard', () => {
    expect(FUNDS.length + 1).toBe(OTHER_SYMBOL_BUDGET)
  })

  it('⭐⭐ THE CASE: one short of the budget, a symbol setting and a data read are all fetched', () => {
    const fetched = fetchableOtherSymbols(instanceDocumentForFetch(doc('u_jsbudget', FUNDS), { inputs: {} }))
    for (const t of [...FUNDS, 'SMH', 'SECTOR:ETF']) expect(fetched).toContain(t)
  })

  it('and it waits for those bars as any read does, with no refusal', () => {
    const cols = computeFor(doc('u_jsbudget', FUNDS), CHART, {}, ctx)
    expect(columnErrors(cols)).toEqual({})
  })

  it('⛔ one fund more is over the budget: refused by name, never left running', () => {
    const over = doc('u_jsbudget2', [...FUNDS, 'SOXX'])
    expect(fetchableOtherSymbols(instanceDocumentForFetch(over, { inputs: {} }))).not.toContain('XLK')
    const err = Object.values(columnErrors(computeFor(over, CHART, {}, ctx)))[0]
    expect(err && err.guard).toBe(OTHER_SYMBOL_FAN_OUT)
    expect(err.message).toMatch(new RegExp(`may read at most ${OTHER_SYMBOL_BUDGET}`))
  })
})
