// A DAY WITH NO TRADE IS NO CANDLE (2026-12-10, the ticker sweep: RDACU, BTCK). Synthetic prices only.
// The server drops a daily bar of volume 0 whose four prices are equal, except the newest. A copy saved or packed while
// such a day WAS the newest kept it when the next day joined: a flat candle for a day the stock did not trade.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { reduce, initialState } from './reducer'
import { toCacheRows } from './persist'
import { keyOf, ACTION } from './types'

const K = keyOf({ sym: 'THIN', tf: 'D' })
const ctx = { nowMs: Date.UTC(2026, 11, 10, 15), streamLive: true }
const day = (t, c, v) => ({ t, o: c, h: v ? c + 1 : c, l: v ? c - 1 : c, c, v })
const flat = (t, c = 10.8) => ({ t, o: c, h: c, l: c, c, v: 0 })
const dates = (s) => s.bars.map((b) => new Date(b.t * 1000).toISOString().slice(0, 10))
const device = (bars) => ({ type: ACTION.DEVICE_HIT, key: K, payload: { sym: 'THIN', bars, through: 1796860800 } })
const saved = (bars) => ({ type: ACTION.IDB_HIT, key: K, payload: { bars } })
const OLD = [day('2026-11-03', 10.8, 316), day('2026-11-04', 10.9, 50)]
const of = (...actions) => actions.reduce((s, a) => reduce(s, a, ctx), initialState(K, ctx))

describe('the no-trade day of a daily series', () => {
  it('N1 a saved copy holding two of them keeps neither once a later day is held', () => {
    expect(dates(of(saved([...OLD, flat('2026-12-04'), flat('2026-12-07'), day('2026-12-08', 11, 900)]))))
      .toEqual(['2026-11-03', '2026-11-04', '2026-12-08'])
  })

  it('N2 the newest stays: a session not traded yet is the present', () => {
    expect(dates(of(saved([...OLD, flat('2026-12-07'), flat('2026-12-08')])))).toEqual(['2026-11-03', '2026-11-04', '2026-12-08'])
  })

  it('N3 a device copy joined onto a saved one, then a server answer: one candle for the newest only', () => {
    const s = of(saved([...OLD, flat('2026-12-07')]), device([...OLD, flat('2026-12-08')]),
      { type: ACTION.REST_DELTA, key: K, payload: { sym: 'THIN', tf: 'D', contract: 1, since: '2026-12-08', bars: [flat('2026-12-08'), flat('2026-12-09')] } })
    expect(dates(s)).toEqual(['2026-11-03', '2026-11-04', '2026-12-09'])
  })

  it('N4 a forming day opens: the flat day before it goes', () => {
    const s0 = of(saved([...OLD, flat('2026-12-09')]))
    expect(dates(s0).at(-1)).toBe('2026-12-09')
    const s = reduce(s0, { type: ACTION.REST_DELTA, key: K, payload: { sym: 'THIN', tf: 'D', contract: 1, bars: [],
      since: '2026-12-09', developing: { ...day('2026-12-10', 11, 5), rev: 5 } } }, ctx)
    expect(s.developing).not.toBeNull()
    expect(dates(s)).toEqual(['2026-11-03', '2026-11-04'])
  })

  it('N5 the same answer again is a no-op (the same snapshot)', () => {
    const answer = { type: ACTION.REST_DELTA, key: K, payload: { sym: 'THIN', tf: 'D', contract: 1, since: '2026-12-08', series_rev: 9,
      bars: [flat('2026-12-08'), flat('2026-12-09')] } }
    const s = of(saved(OLD), answer)
    expect(reduce(s, answer, ctx)).toBe(s)
  })

  // the stream is down: ticks alone open a day, one print, no volume anywhere on the tick
  const tickAt = (s, iso, price) => {
    vi.setSystemTime(new Date(iso))
    return reduce(s, { type: ACTION.TICK_FALLBACK, key: K, event: { price, ts: Date.parse(iso) / 1000 } }, { nowMs: Date.parse(iso), streamLive: false })
  }
  describe('a day only ticks saw', () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }) })
    afterEach(() => { vi.useRealTimers() })
    const twoDays = () => tickAt(tickAt(of(saved([...OLD, day('2026-12-08', 11, 900)])), '2026-12-09T15:00:00Z', 11), '2026-12-10T15:00:00Z', 11)

    it('T1 it traded: unknown volume is not zero, so the tick of the next day leaves its candle', () => {
      const s = twoDays()
      expect(s.developing).not.toBeNull()
      expect(dates(s)).toEqual(['2026-11-03', '2026-11-04', '2026-12-08', '2026-12-09'])
    })

    it('T2 ...and so does a reload of the saved copy of it', () => {
      const rows = toCacheRows(twoDays())
      expect(rows.at(-1).v).toBeNull()
      expect(dates(of(saved([...rows, day('2026-12-10', 11, 5)])))).toContain('2026-12-09')
    })
  })

  it('C1 a series with no volume anywhere (an index, a breadth line) keeps every bar', () => {
    const line = ['2026-12-04', '2026-12-07', '2026-12-08', '2026-12-09'].map((t, i) => flat(t, 50 + i))
    expect(of(saved(line)).bars.length).toBe(4)
  })

  it('C2 a flat day with volume, a volume-less day with a range, and other timeframes stay', () => {
    const rows = [...OLD, { ...flat('2026-12-04'), v: 100 }, { ...flat('2026-12-07'), h: 11 }, day('2026-12-08', 11, 9)]
    expect(of(saved(rows)).bars.length).toBe(5)
    const W = keyOf({ sym: 'THIN', tf: 'W' })
    const w = reduce(initialState(W, ctx), { type: ACTION.IDB_HIT, key: W, payload: { bars: [day('2026-11-20', 10, 5), flat('2026-11-27'), day('2026-12-04', 11, 5)] } }, ctx)
    expect(w.bars.length).toBe(3)
  })
})
