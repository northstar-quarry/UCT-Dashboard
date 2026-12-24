import { describe, expect, it } from 'vitest'
import { hiddenBook, narrowBook } from './openBook'

const P = [{ symbol: 'NVDA', side: 'Long', setup: 'VCP' }, { symbol: 'NVD', side: 'Short', setup: null }, { symbol: 'PLTR', side: 'Long', setup: 'Flag' }]
const S = [{ underlying: 'NVDA' }, { underlying: 'TEM' }]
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
  it('narrows an option strategy by its symbol only', () => {
    expect(narrowBook(P, S, { sides: ['Short'] }).strategies).toBe(S)
    expect(narrowBook(P, S, { symbol: 'TEM' }).strategies).toEqual([{ underlying: 'TEM' }])
  })
})

describe('what an empty open book says', () => {
  const book = (held, positions) => ({ held, heldOptions: [], positions, optionStrategies: [] })
  it('names the filters when they are what emptied it, and stays quiet otherwise', () => {
    expect(hiddenBook(book(P, []))).toBe('None of your 3 open positions match this board’s filters.')
    expect(hiddenBook(book(P.slice(1, 2), []))).toBe('Your open position does not match this board’s filters.')
    expect(hiddenBook(book([], []))).toBeNull()
    expect(hiddenBook(book(P, P.slice(0, 1)))).toBeNull()
    expect(hiddenBook({ ...book([], []), heldOptions: S, optionStrategies: [] })).toMatch('None of your 2')
  })
})
