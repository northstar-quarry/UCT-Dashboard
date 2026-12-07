// ⛔⛔ (2026-12-07, owner on production: NYAD never went below zero; TC2000's does) A SIGNED SERIES KEEPS ITS DAYS BELOW
// ZERO. The server sent 4,399 NYAD days; the store kept 1,092, every one with o/h/l/c above zero, because `toBar` read a
// value <= 0 as malformed. The server owns price sanity for securities (`bars_fetch._fmt_sqlite_bars`), so the store takes
// any finite row; the live-merge rules take the series' domain from `seriesDomain.seriesIsSigned`.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { reduce, initialState } from './reducer'
import { keyOf } from './types'
import { mergePushBar, reconcileWithServerTail, isCompleteOhlc } from '../../lib/liveBarMerge'

const NOW = Date.UTC(2026, 11, 7, 21, 0, 0)
const ctx = { nowMs: NOW, streamLive: false }

// 40 sessions of a net-advancers-shaped series: alternate sides of zero, with days that cross it intraday.
const DAYS = []
for (let d = new Date(Date.UTC(2026, 9, 1)); DAYS.length < 40; d = new Date(d.getTime() + 86400000)) {
  const wd = d.getUTCDay()
  if (wd !== 0 && wd !== 6) DAYS.push(d.toISOString().slice(0, 10))
}
const rows = DAYS.map((t, i) => {
  const c = (i % 3 === 0 ? -1 : 1) * (200 + i * 7)
  const o = i % 2 ? -50 : 40
  return { t, o, h: Math.max(o, c) + 90, l: Math.min(o, c) - 90, c, v: 0 }
})
const answer = (sym, bars) => ({ type: 'rest-full', payload: { bars, contract: 1, grid: 'plain', session: 'rth',
  cache_key: `b1:${sym}:D:plain`, series_rev: 1, history_rev: 1, complete_through: null, verified_through: null } })

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

describe('the store keeps every finite server row', () => {
  for (const sym of ['NYSE:NA', 'UCTNA']) {
    it(`${sym}: all ${rows.length} days, those below zero included`, () => {
      const K = keyOf({ sym, tf: 'D' })
      const s = reduce(initialState(K, ctx), answer(sym, rows), ctx)
      expect(s.bars.length).toBe(rows.length)
      expect(s.bars.filter((b) => b.c < 0).length).toBe(rows.filter((r) => r.c < 0).length)
      expect(s.bars.filter((b) => b.l < 0).length).toBe(rows.filter((r) => r.l < 0).length)
    })
  }

  it('still drops a malformed row (not finite, or low above high)', () => {
    const K = keyOf({ sym: 'NYSE:NA', tf: 'D' })
    const bad = [...rows.slice(0, 3), { t: '2026-11-30', o: 1, h: 1, l: 2, c: 1, v: 0 }, { t: '2026-12-01', o: NaN, h: 1, l: 0, c: 1, v: 0 }]
    expect(reduce(initialState(K, ctx), answer('NYSE:NA', bad), ctx).bars.length).toBe(3)
  })
})

describe('the live-merge rules read the series domain', () => {
  const neg = { time: 1000, open: -120, high: -40, low: -300, close: -90, volume: 0 }

  it('a signed series: a bar below zero is complete; a price series: it is not', () => {
    expect(isCompleteOhlc(neg, { signed: true })).toBe(true)
    expect(isCompleteOhlc(neg)).toBe(false)
    expect(isCompleteOhlc({ time: 1, open: 0, high: 1, low: 0, close: 1 })).toBe(false)   // a zero price stays absent
  })

  it('mergePushBar keeps a signed forming bar and widens its range below zero (I1)', () => {
    expect(mergePushBar(null, neg).kind).toBe('drop')
    const first = mergePushBar(null, neg, { signed: true })
    expect(first.kind).toBe('new')
    const next = mergePushBar(first.bar, { ...neg, high: -60, low: -420, close: -200 }, { signed: true })
    expect(next.kind).toBe('update')
    expect(next.bar.open).toBe(-120)          // I2: the open set once
    expect(next.bar.high).toBe(-40)           // I1: the high never falls
    expect(next.bar.low).toBe(-420)
    expect(next.bar.close).toBe(-200)
  })

  it('reconcileWithServerTail keeps a signed live close and range', () => {
    const live = { ...neg, sym: 'NYSE:NA' }
    const server = { time: 1000, open: -100, high: -50, low: -250, close: -150, volume: 0 }
    const r = reconcileWithServerTail(live, server, { sym: 'NYSE:NA', signed: true })
    expect(r.bar.close).toBe(-90)             // the live close stands
    expect(r.bar.low).toBe(-300)              // the low the live bar showed is kept
  })
})

describe('seriesIsSigned: the series identity decides, never its values', async () => {
  const { seriesIsSigned } = await import('./seriesDomain')
  const { __setBreadthSymbolsForTest } = await import('../../hooks/useBreadthSymbols')

  it('breadth ids are signed, a stock is not, and nothing is signed before the registry lands', () => {
    __setBreadthSymbolsForTest(null)
    expect(seriesIsSigned('NYSE:NA')).toBe(false)
    __setBreadthSymbolsForTest(['NYSE:NA', 'UCTNA', 'US:NA'])
    expect(seriesIsSigned('NYSE:NA')).toBe(true)
    expect(seriesIsSigned('uctna')).toBe(true)
    expect(seriesIsSigned('AAPL')).toBe(false)
    expect(seriesIsSigned('')).toBe(false)
    __setBreadthSymbolsForTest(null)
  })
})
