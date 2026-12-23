import { describe, it, expect } from 'vitest'
import { emptyStateRows, EMPTY_CAP, RECENT_CAP } from './searchEmpty'

const POP = [{ ticker: 'SPY', name: 'SPDR S&P 500' }, { ticker: 'NVDA', name: 'NVIDIA' }, { ticker: 'AAPL', name: 'Apple' }]

describe('the search box before anything is typed', () => {
  it('Recent first, then the member\'s lists, then Popular; each symbol once', () => {
    const rows = emptyStateRows({ recents: ['nvda', 'TSLA'], held: ['TSLA', 'AMD'], popular: POP })
    expect(rows.map((r) => [r.ticker, r.group])).toEqual([
      ['NVDA', 'recent'], ['TSLA', 'recent'], ['AMD', 'held'], ['SPY', 'popular'], ['AAPL', 'popular'],
    ])
    expect(rows[0].name).toBe('NVIDIA')   // a Popular name reaches a recent row
  })

  it('caps each group and the whole list', () => {
    const many = Array.from({ length: 30 }, (_, i) => `S${i}`)
    const rows = emptyStateRows({ recents: many, held: many.map((s) => `H${s}`), popular: POP })
    expect(rows.filter((r) => r.group === 'recent')).toHaveLength(RECENT_CAP)
    expect(rows.length).toBeLessThanOrEqual(EMPTY_CAP)
  })

  it('a fresh member still sees Popular, and pseudo-symbols are never listed', () => {
    expect(emptyStateRows({ popular: POP }).map((r) => r.ticker)).toEqual(['SPY', 'NVDA', 'AAPL'])
    expect(emptyStateRows({ recents: ['$IDX:AI', 'ECON:USCPI'], popular: [] })).toEqual([])
  })
})
