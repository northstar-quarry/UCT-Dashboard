import { describe, expect, it } from 'vitest'
import { hiddenBook, narrowBook, optionToRow } from './openBook'

const P = [{ symbol: 'NVDA', side: 'Long', setup: 'VCP' }, { symbol: 'NVD', side: 'Short', setup: null }, { symbol: 'PLTR', side: 'Long', setup: 'Flag' }]
const S = [{ underlying: 'NVDA', strategyType: 'long_put', setup: 'VCP' }, { underlying: 'TEM', strategyType: 'vertical_credit_put', netEntry: -120 }]
const syms = r => r.positions.map(p => p.symbol)

describe('the board\'s filter bar on what is open', () => {
  it('gives the same lists back when nothing narrows them', () => {
    for (const scope of [null, undefined, {}, { sides: [], setups: [], symbol: null, tags: ['No plan'] }]) {
      const r = narrowBook(P, S, scope)
      expect(r.positions).toBe(P)
      expect(r.strategies).toBe(S)
    }
  })
  it('narrows by side, setup and the exact symbol, together', () => {
    expect(syms(narrowBook(P, S, { sides: ['Long'] }))).toEqual(['NVDA', 'PLTR'])
    expect(syms(narrowBook(P, S, { setups: ['VCP', 'Flag'], sides: ['Long'] }))).toEqual(['NVDA', 'PLTR'])
    expect(syms(narrowBook(P, S, { symbol: 'NVD' }))).toEqual(['NVD'])
  })
  it('BRK.B in the filter finds the shares, which stand here as BRK-B, and an option typed either way', () => {
    const left = narrowBook([...P, { symbol: 'BRK-B', side: 'Long' }], [...S, { underlying: 'BRK.B', strategyType: 'long_call' }, { underlying: 'BRK-B', strategyType: 'long_call' }], { symbol: 'BRK.B' })
    expect([syms(left), left.strategies.map((o) => o.underlying)]).toEqual([['BRK-B'], ['BRK.B', 'BRK-B']])
  })
  it('narrows the options by the same three: a put that was bought is long, a spread that brought money in is short', () => {
    const left = (scope) => narrowBook(P, S, scope).strategies.map((o) => o.underlying)
    expect([left({ sides: ['Short'] }), left({ sides: ['Long'] }), left({ setups: ['VCP'] }), left({ symbol: 'TEM' }), left({ symbol: 'TE' })])
      .toEqual([['TEM'], ['NVDA'], ['NVDA'], ['TEM'], []])
  })
})

describe('an open option trade as a row', () => {
  it('has no opening day when the broker never said it: the stored one is the day of the first sync', () => {
    const s = { id: 'o1', underlying: 'NVDA', strategyType: 'long_call', netEntry: 100, entryDate: '2026-12-01', legs: [{ side: 'buy', contractType: 'call', strike: 100, expiration: '2027-01-15', qty: 1, entryPrice: 1 }] }
    expect([optionToRow(s).entryDate, optionToRow({ ...s, entryEstimated: true }).entryDate]).toEqual(['2026-12-01', null])
  })
})

describe('what an empty open book says', () => {
  const book = (held, positions) => ({ inBook: held.length, positions, optionStrategies: [] })
  it('names the filters when they are what emptied it, and stays quiet otherwise', () => {
    expect(hiddenBook(book(P, []))).toBe('None of your 3 open positions match this board’s filters.')
    expect(hiddenBook(book(P.slice(1, 2), []))).toBe('Your open position does not match this board’s filters.')
    expect(hiddenBook(book([], []))).toBeNull()
    expect(hiddenBook(book(P, P.slice(0, 1)))).toBeNull()
    expect(hiddenBook({ inBook: 2, positions: [], optionStrategies: S })).toBeNull()
  })
})
