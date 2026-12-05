// A currency pair's chart goes live through its bars poll (2026-12-04, api/crypto_bars.py + api/services/crypto_live.py).
//
// The server folds CoinGecko's live price into the pair's forming bar and directs the poll with `live_poll_ms`; the
// chart follows that cadence (intraday: `nextTailPollMs`, built for breadth; D/W/M: `dailyPollMs`, a pair only) and
// lays each answer on what it holds (`mergeDelta`: same `t` = the answer wins). Pinned here:
//   * a pair's D/W/M poll follows the live cadence while it is present and falls back to 5 minutes when it is not;
//     a stock's never moves, whatever an answer carries;
//   * the provisional forming candle updates in place, a new candle opens on the boundary, and FMP's real bar
//     (re-sent by the server's delta) replaces the provisional one: the client side of each, on real merge code.
import { describe, expect, it } from 'vitest'
import {
  DAILY_POLL_MS, INTRADAY_POLL_MS, REPAIR_DEDUP_MS, createTailPollState, dailyDedupMs, dailyPollMs, nextTailPollMs,
} from './intradayTailPoll'
import { mergeDelta } from './barsMerge'

describe('the poll cadence a pair follows', () => {
  it('a pair\'s D/W/M poll follows the server\'s live cadence, and 5 minutes without it', () => {
    expect(dailyPollMs({ pairLive: true, livePollMs: 5000 })).toBe(5000)
    expect(dailyPollMs({ pairLive: true, livePollMs: null })).toBe(DAILY_POLL_MS)
    expect(dailyPollMs({ pairLive: true, livePollMs: 'junk' })).toBe(DAILY_POLL_MS)
    expect(dailyDedupMs({ pairLive: true, dedupMs: 60000 })).toBe(REPAIR_DEDUP_MS)
  })

  it('a stock\'s daily poll and dedupe never move, whatever the answer says', () => {
    for (const livePollMs of [null, 5000, 1000]) {
      expect(dailyPollMs({ pairLive: false, livePollMs })).toBe(300_000)
    }
    expect(dailyPollMs()).toBe(300_000)
    expect(dailyDedupMs({ pairLive: false, dedupMs: 60000 })).toBe(60000)
  })

  it('an intraday pair answer with live_poll_ms is asked again at that cadence, and at 30 s when it stops', () => {
    const st = createTailPollState()
    const now = Math.floor(Date.now() / 1000)
    expect(nextTailPollMs(st, 'BTCUSD_1', { tailT: now, tf: '1', livePollMs: 3000 })).toBe(3000)
    expect(nextTailPollMs(st, 'BTCUSD_1', { tailT: now, tf: '1', livePollMs: null })).toBeLessThanOrEqual(INTRADAY_POLL_MS)
  })
})

describe('what the chart holds as the answers land', () => {
  const T = 1_800_000_000 - (1_800_000_000 % 60)
  const fmp = (t, c, v = 3) => ({ t, o: c - 1, h: c + 1, l: c - 2, c, v })
  const held = [fmp(T - 180, 100), fmp(T - 120, 101)]

  it('the provisional forming candle moves with each live price (same t: the answer wins)', () => {
    let bars = mergeDelta(held, [{ t: T, o: 101, h: 102, l: 101, c: 102, v: 0 }])
    bars = mergeDelta(bars, [{ t: T, o: 101, h: 104, l: 100.5, c: 100.75, v: 0 }])
    expect(bars.map((b) => b.t)).toEqual([T - 180, T - 120, T])
    expect(bars.at(-1)).toEqual({ t: T, o: 101, h: 104, l: 100.5, c: 100.75, v: 0 })
  })

  it('a new candle opens on the boundary, from the previous close', () => {
    let bars = mergeDelta(held, [{ t: T, o: 101, h: 103, l: 101, c: 103, v: 0 }])
    bars = mergeDelta(bars, [{ t: T, o: 101, h: 103, l: 101, c: 103, v: 0 }, { t: T + 60, o: 103, h: 103.5, l: 103, c: 103.5, v: 0 }])
    expect(bars.at(-1).t).toBe(T + 60)
    expect(bars.at(-1).o).toBe(bars.at(-2).c)
  })

  it('FMP\'s real bar, re-sent by the server, replaces the provisional one with its real volume', () => {
    let bars = mergeDelta(held, [{ t: T, o: 101, h: 103, l: 101, c: 103, v: 0 }, { t: T + 60, o: 103, h: 104, l: 103, c: 104, v: 0 }])
    bars = mergeDelta(bars, [fmp(T, 102.4, 17), { t: T + 60, o: 103, h: 104, l: 103, c: 104.2, v: 0 }])
    expect(bars.find((b) => b.t === T)).toEqual(fmp(T, 102.4, 17))
    expect(bars).toHaveLength(4)
  })
})
