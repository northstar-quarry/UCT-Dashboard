// The demo's synthetic breadth candles on /charts (2026-12-04): the same shapes the server serves for a breadth
// symbol — intraday `t` in unix seconds (session-anchored buckets), D/W/M `t` as dates, a live cadence only while
// the newest candle forms, and net advancers opening each session near 0. All numbers are synthetic.
import { describe, it, expect, beforeEach } from 'vitest'
import { handleDemoRequest, setBreadthSymbols } from './handlers'
import { nyEpoch } from './calendar'

// Thursday 2026-12-03, 11:07:31 ET (a live session) and 17:00 ET (closed)
const LIVE = (nyEpoch('2026-12-03', 11, 7) + 31) * 1000
const CLOSED = nyEpoch('2026-12-03', 17, 0) * 1000

beforeEach(() => setBreadthSymbols({
  symbols: [{ symbol: 'UCTNA', metric: 'adv_decline' }, { symbol: 'UCTA50', metric: 'pct_above_50sma' },
    { symbol: 'US:NA', metric: 'adv_decline', universe: 'us' }],
  aliases: { UCTAD: 'UCTNA', USAD: 'US:NA' },
}))

const bars = (sym, tf, now = LIVE, extra = '') => handleDemoRequest(`/api/bars/${encodeURIComponent(sym)}?tf=${tf}&bars=400${extra}`, {}, now)

describe('breadth demo: a breadth symbol\'s bars', () => {
  it('serves intraday candles with unix-second, session-anchored time keys', () => {
    for (const [tf, span] of [['1', 60], ['5', 300], ['15', 900], ['30', 1800], ['60', 3600]]) {
      const b = bars('UCTA50', tf).body.bars
      expect(b.length).toBeGreaterThan(5)
      for (const x of b) {
        expect(Number.isInteger(x.t)).toBe(true)
        expect(x.h).toBeGreaterThanOrEqual(Math.max(x.o, x.c))
        expect(x.l).toBeLessThanOrEqual(Math.min(x.o, x.c))
      }
      const today = b.filter(x => x.t >= nyEpoch('2026-12-03', 9, 30))
      expect(today[0].t).toBe(nyEpoch('2026-12-03', 9, 30))                 // 9:30, not a clock hour
      expect((today[1].t - today[0].t) % span).toBe(0)
    }
  })

  it('serves 60m on the grid its session names, and says which (the chart keys 60 and 60e apart)', () => {
    const eth = bars('UCTA50', '60', LIVE, '&session=eth').body
    expect(eth.session).toBe('eth')
    const today = eth.bars.filter(x => x.t >= nyEpoch('2026-12-03', 9, 0))
    expect(today.map(x => x.t)).toEqual([9, 10, 11].map(h => nyEpoch('2026-12-03', h, 0)))   // clock hours
    expect(eth.live).toBe('live')
    const rth = bars('UCTA50', '60', LIVE, '&session=rth').body
    expect(rth.session).toBe('rth')
    expect(rth.bars.filter(x => x.t >= nyEpoch('2026-12-03', 9, 0))[0].t).toBe(nyEpoch('2026-12-03', 9, 30))
    expect(bars('UCTA50', '60').body.session).toBe(null)
  })

  it('ticks only while the newest candle forms', () => {
    const live = bars('UCTAD', '1').body
    expect(live.live).toBe('live')
    expect(live.live_poll_ms).toBe(2000)
    const a = live.bars.at(-1).c
    const later = bars('UCTAD', '1', LIVE + 2000).body.bars.at(-1)
    expect(later.t).toBe(live.bars.at(-1).t)                                // the same forming minute …
    expect(later.c).not.toBe(a)                                             // … with a new reading
    const closed = bars('UCTAD', '1', CLOSED).body
    expect(closed.live).toBe('closed')
    expect(closed.live_poll_ms).toBeUndefined()
  })

  it('a since= poll answers only the tail', () => {
    const all = bars('UCTNA', '1').body.bars
    const since = all.at(-2).t
    const d = bars('UCTNA', '1', LIVE, `&since=${since}`).body
    expect(d.delta).toBe(true)
    expect(d.bars.map(x => x.t)).toEqual(all.slice(-2).map(x => x.t))
  })

  it('net advancers reset daily: each session opens near 0, daily candles are dates, weeks end on Friday', () => {
    const d = bars('UCTAD', 'D').body.bars
    expect(typeof d[0].t).toBe('string')
    const observed = d.filter(x => x.ohlc === 1)
    expect(observed.length).toBeGreaterThan(20)
    for (const x of observed) expect(Math.abs(x.o)).toBeLessThan(Math.max(150, Math.abs(x.c) * 0.5 + 100))
    const older = d.filter(x => x.ohlc !== 1)
    for (const x of older) expect([x.o, x.h, x.l]).toEqual([x.c, x.c, x.c])   // close only
    expect(d.at(-1).t).toBe('2026-12-03')                                    // today, from the intraday record
    const w = bars('UCTAD', 'W').body.bars
    for (const x of w) expect(new Date(`${x.t}T12:00:00Z`).getUTCDay()).toBe(5)
  })

  it('a universe series is provisional; a stock is never answered', () => {
    expect(bars('USAD', '5').body.provisional).toBe(true)
    expect(bars('UCTA50', '5').body.provisional).toBe(false)
    expect(handleDemoRequest('/api/bars/AAPL?tf=5&bars=400', {}, LIVE)).toBe(null)
  })
})
