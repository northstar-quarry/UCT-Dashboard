// A server-directed live cadence (2026-12-04, breadth intraday): the poll follows `live_poll_ms` while, and only
// while, an answer carries it; without it the ordinary pacing is exactly as before.
import { describe, it, expect } from 'vitest'
import {
  nextTailPollMs, createTailPollState, intradayDedupMs, livePollOf,
  INTRADAY_POLL_MS, INTRADAY_DEDUP_MS, REPAIR_DEDUP_MS, LIVE_POLL_MIN_MS,
} from './intradayTailPoll'

describe('live cadence', () => {
  it('follows the server while its candle forms, bounded', () => {
    expect(livePollOf(2000)).toBe(2000)
    expect(livePollOf(10)).toBe(LIVE_POLL_MIN_MS)
    expect(livePollOf(10 * 60_000)).toBe(INTRADAY_POLL_MS)
    for (const v of [null, undefined, 0, -5, 'x', NaN]) expect(livePollOf(v)).toBe(null)
  })

  it('a live answer polls at its cadence and never spends the repair budget', () => {
    const st = createTailPollState()
    for (let i = 0; i < 10; i++) expect(nextTailPollMs(st, 'UCTNA_1', { tailT: null, tf: '1', livePollMs: 2000 })).toBe(2000)
    expect(st.tries).toBe(0)
  })

  it('without the cadence (closed, stalled) the ordinary pacing returns at once', () => {
    const st = createTailPollState()
    expect(nextTailPollMs(st, 'UCTNA_1', { tailT: null, tf: '1', livePollMs: 2000 })).toBe(2000)
    expect(nextTailPollMs(st, 'UCTNA_1', { tailT: null, tf: '1' })).toBe(INTRADAY_POLL_MS)
  })

  it('the dedupe window never swallows a live tick', () => {
    expect(intradayDedupMs({ livePollMs: 2000 })).toBe(REPAIR_DEDUP_MS)
    expect(intradayDedupMs({})).toBe(INTRADAY_DEDUP_MS)
  })

  it('a server-paced series has the narrow window BEFORE any answer (SWR keeps the first-render window of a key)', () => {
    // measured on localhost: decided from the answer alone, the first window (15 s) held for the key's life and the
    // 2 s cadence fetched every ~16 s
    expect(intradayDedupMs({ serverPaced: true })).toBe(REPAIR_DEDUP_MS)
    expect(intradayDedupMs({ serverPaced: false, livePollMs: null })).toBe(INTRADAY_DEDUP_MS)
  })
})
