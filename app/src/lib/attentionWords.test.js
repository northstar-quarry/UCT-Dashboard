import { describe, it, expect } from 'vitest'
import { factDay, factSource } from './attentionWords'

describe('attention facts in plain words', () => {
  it('names the source and its freshness without the server\'s codes', () => {
    expect(factSource({ source: 'fmp', freshness: 'end_of_day' })).toBe('analyst ratings · end of day')
    expect(factSource({ source: 'SEC EDGAR', freshness: 'fresh' })).toBe('SEC EDGAR · fresh')
    expect(factSource({ source: 'live price', freshness: 'unknown' })).toBe('live price')
    expect(factSource({ freshness: 'some_new_state' })).toBe('unknown source · some new state')
  })
  it('shows the fact\'s own day, with the year only when it is another one', () => {
    const now = new Date('2026-12-22T12:00:00Z')
    expect(factDay('2026-12-21', now)).toBe('Dec 21')
    expect(factDay('2025-12-31T23:00:00Z', now)).toBe('Dec 31, 2025')
    expect(factDay(null, now)).toBe('')
    expect(factDay('soon', now)).toBe('')
  })
})
