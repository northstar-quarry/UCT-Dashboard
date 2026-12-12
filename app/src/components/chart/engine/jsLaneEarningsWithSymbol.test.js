// (2026-12-12, a swing setup with "earnings markers" and "relative strength against SPY") AN INDICATOR READING AN EARNINGS
// FIGURE AND ANOTHER SYMBOL DREW NOTHING: the Pine lane's decision on the earnings read also decided SPY, which carries no
// Pine spelling in a JavaScript indicator or a formula, and refused it (`other-symbol:unspelled`).
import { describe, it, expect } from 'vitest'
import { resolveFormulaSymbols, dataReadsOnDailyBars } from './otherSymbols'
import { SOURCE_STATUS } from './secondaryBars.js'

const DAYS = ['2026-01-05', '2026-01-06', '2026-01-07']
const bars = DAYS.map((t, k) => ({ t, o: 10 + k, h: 12 + k, l: 9 + k, c: 11 + k, v: 100 }))
const EARN = 'EV-FRD-D0'
const close = { type: 'series', name: 'close' }
const sym = (value) => ({ type: 'sym', value, args: [close] })
const script = (symbols) => ({ id: 'u_jses1', name: 'js', version: 1,
  compute: { kind: 'script', fn: 'script:u_jses1', rev: 1, data: [EARN], ...(symbols.length ? { symbols } : {}), source: 'x' } })
const formula = { id: 'u_fes1', version: 1, meta: { name: 'f', formulaDataReads: [EARN] },
  compute: { kind: 'ast', fn: 'f:u_fes1', rev: 1, ast: { type: 'op', name: '+', args: [sym('SPY'), sym(EARN)] } } }
const ctx = { tf: 'D', symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, chartBars: bars, exchangeOf: () => null,
  secondary: new Map([['SPY', { status: SOURCE_STATUS.AVAILABLE, bars }]]) }
const codesOf = (r, ticker) => r.refused.filter((x) => x.ticker === ticker).map((x) => x.code)

describe('an earnings read beside another symbol', () => {
  it.each([['a JavaScript indicator', script(['SPY'])], ['a formula', formula]])('%s: SPY is served and never refused', (_, def) => {
    const r = resolveFormulaSymbols(def, ctx)
    expect(codesOf(r, 'SPY')).toEqual([])
    expect(r.served.filter((t) => t === 'SPY')).toEqual(['SPY'])
    expect(r.symbols.SPY).toBeTruthy()
  })

  it('the earnings read keeps its own decision, the one it has alone', () => {
    const both = resolveFormulaSymbols(script(['SPY']), ctx)
    const alone = resolveFormulaSymbols(script([]), ctx)
    expect(codesOf(both, EARN).length).toBe(1)                       // (no figures in hand here: refused, by name)
    expect(codesOf(both, EARN)).toEqual(codesOf(alone, EARN))
  })

  it('below a day, the earnings read on the daily bars says nothing of SPY', () => {
    const r = dataReadsOnDailyBars(script(['SPY']), [EARN], ctx, bars)
    expect(r.refused.map((x) => x.ticker)).toEqual([EARN])
  })
})
