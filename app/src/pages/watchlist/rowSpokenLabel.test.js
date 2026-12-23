import { describe, it, expect } from 'vitest'
import { rowSpokenLabel } from './rowSpokenLabel'
import { quoteLabel } from '../today/Today'

describe('rowSpokenLabel (audit #14: a ticker row read as one element)', () => {
  it('reads symbol, price and the signed change in words', () => {
    expect(rowSpokenLabel({ sym: 'NVDA', price: 181.2, changePct: 2.3 })).toBe('NVDA, 181.20, up 2.30 percent')
    expect(rowSpokenLabel({ sym: 'TSLA', price: 250, changePct: -1.256 })).toBe('TSLA, 250.00, down 1.26 percent')
    expect(rowSpokenLabel({ sym: 'X', price: 0.5, changePct: 0 })).toBe('X, 0.50, unchanged')
    expect(rowSpokenLabel({ sym: 'BRK.A', price: 712345.5, changePct: 0.1 })).toBe('BRK.A, 712,345.50, up 0.10 percent')
  })
  it('leaves out what is not known yet (never "0")', () => {
    expect(rowSpokenLabel({ sym: 'AAPL' })).toBe('AAPL')
    expect(rowSpokenLabel({ sym: 'AAPL', price: null, changePct: null })).toBe('AAPL')
    expect(rowSpokenLabel({ sym: 'AAPL', price: 0, changePct: NaN })).toBe('AAPL')
  })
  it('says when the price is delayed (only when there is a price to be delayed)', () => {
    expect(rowSpokenLabel({ sym: 'NVDA', price: 181.2, changePct: 1, stale: true })).toBe('NVDA, 181.20, up 1.00 percent, delayed')
    expect(rowSpokenLabel({ sym: 'NVDA', stale: true })).toBe('NVDA')
  })
  it('says flagged, and a group row says it is a group and whether it is open', () => {
    expect(rowSpokenLabel({ sym: 'AMD', price: 150, changePct: 1, flagged: true })).toBe('AMD, 150.00, up 1.00 percent, flagged')
    expect(rowSpokenLabel({ sym: 'Semiconductors', isGroup: true, expanded: true })).toBe('Semiconductors, group, expanded')
  })
  it('says a quote in exactly the words a Today row uses (one phrasing app-wide)', () => {
    const quotes = [
      ['NVDA', 181.2, 2.3, false], ['TSLA', 250, -1.256, false], ['X', 0.5, 0, false], ['BRK.A', 712345.5, 0.1, false],
      ['SMCI', 40, 12.345, false], ['NVDA', 181.2, 1, true], ['SPY', 600.123, -0.004, true],
    ]
    for (const [sym, price, changePct, stale] of quotes) {
      expect(rowSpokenLabel({ sym, price, changePct, stale })).toBe(quoteLabel(sym, price, changePct, stale))
    }
  })
})
