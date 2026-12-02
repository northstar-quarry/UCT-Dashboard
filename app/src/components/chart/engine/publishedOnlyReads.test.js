// ⭐⭐ Unit 2 point in time (2026-11-29) -- a computation reads UCT's own breadth series AS UCT PUBLISHED THEM
// (`/api/bars/<symbol>?pit=1`, `api/services/breadth_published.py`), never the chart's reconstructed or rebuilt
// history; before the first published session the read is empty and its sentence names where its history begins.
import { describe, it, expect, beforeEach } from 'vitest'
import {
  secondaryBarsUrl, secondaryFetchOf, primeSecondaryBars, cachedBars, clearSecondaryBars, fetchSecondaryBars,
  publicationScheduleOf, PUBLISHED_ONLY_SYMBOLS,
} from './secondaryBars'
import { dataFreshnessRecordOf } from './otherSymbols'
import { dataFreshnessSentence } from './ast/interpret'

const FROM = "the first session the Morning Wire published the current rating; values rebuilt for earlier sessions are never read"
const PAYLOAD = {
  ticker: 'UCTEXP', tf: 'D', pit: true, bars: [{ t: '2026-08-24', o: 70, h: 70, l: 70, c: 70, v: 0 }],
  freshness: { rule: 'daily', lastUpdated: '2026-08-24', historyBegins: '2026-08-24', nextDue: '2026-08-25',
    lateFrom: '2026-08-27', historyBasis: 'published', historyFrom: FROM },
}

describe('UCT breadth series are read as published', () => {
  beforeEach(() => clearSecondaryBars())

  it('every one of the 45 UCT series asks pit=1; a listed ticker and the chart symbol path do not', () => {
    // (lane D2, 2026-12-01) and the 123 Breadth Library identities over US / NYSE / Nasdaq (read over each session's members)
    expect(PUBLISHED_ONLY_SYMBOLS.size).toBe(45 + 123)
    expect(secondaryBarsUrl('US:A50', 'D', 400)).toBe('/api/bars/US%3AA50?tf=D&bars=400&pit=1')
    for (const s of ['UCTEXP', 'UCTHS', 'UCTA50', 'UCTFG']) {
      expect(secondaryBarsUrl(s, 'D', 400)).toBe(`/api/bars/${s}?tf=D&bars=400&pit=1`)
    }
    expect(secondaryBarsUrl('ucths', 'W', 10)).toContain('&pit=1')
    expect(secondaryBarsUrl('UCTT', 'D', 400)).toBe('/api/bars/UCTT?tf=D&bars=400')      // a real listed fund
    expect(secondaryBarsUrl('SPY', 'D', 400)).toBe('/api/bars/SPY?tf=D&bars=400')
    expect(secondaryFetchOf('UCTEXP', 'D', 400).fetchUrl).toContain('&pit=1')
  })

  it('the fetch asks the published read and keeps its history sentence', async () => {
    const asked = []
    await fetchSecondaryBars('UCTEXP', 'D', 400, async (u) => { asked.push(u); return PAYLOAD })
    expect(asked).toEqual(['/api/bars/UCTEXP?tf=D&bars=400&pit=1'])
    const entry = cachedBars('UCTEXP', 'D', 400)
    expect(entry.bars.map((b) => b.t)).toEqual(['2026-08-24'])
    expect(entry.freshness.historyBasis).toBe('published')
    expect(entry.freshness.historyFrom).toBe(FROM)
  })

  it('a caller holding the CHART answer never primes the published read', () => {
    const chart = { ticker: 'UCTEXP', tf: 'D', bars: [{ t: '2008-01-02', o: 10, h: 10, l: 10, c: 10, v: 0 }] }
    primeSecondaryBars('UCTEXP', 'D', 400, chart)
    expect(cachedBars('UCTEXP', 'D', 400)).toBe(null)
    primeSecondaryBars('SPY', 'D', 400, { ticker: 'SPY', bars: chart.bars })      // CONTROL: an ordinary symbol primes
    expect(cachedBars('SPY', 'D', 400).bars).toHaveLength(1)
  })

  it('the history sentence names where the published history begins and why', () => {
    const f = publicationScheduleOf(PAYLOAD)
    expect(f.historyBasis).toBe('published')
    const rec = dataFreshnessRecordOf('UCTEXP', { freshness: f })
    expect(rec.historyFrom).toBe(FROM)
    const words = dataFreshnessSentence(rec)
    expect(words).toContain(`its history here begins 2026-08-24, ${FROM};`)
    expect(words).not.toContain('—')
    // CONTROL: a block with no published basis says what it always said
    const plain = dataFreshnessSentence(dataFreshnessRecordOf('UCTEXP', { freshness: { ...f, historyBasis: undefined } }))
    expect(plain).toContain('its history here begins 2026-08-24; the next update')
  })
})
