// The hook end to end with the stream and the REST read mocked: idle when off, history from the read, the forming
// candle from the stream's frames, and a late REST answer never pulling the candle back.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { etUnix } from '../../data/barStore/__fixtures__/seededSeries'

const subs = []
vi.mock('../../lib/barsStreamManager', () => ({
  subscribe: (sym, tf, cbs) => { const s = { sym, tf, cbs, off: false }; subs.push(s); return () => { s.off = true } },
}))
import { useOvernightBars, _resetReads, warmOvernight } from './useOvernightBars'

const T0 = etUnix('2026-12-09', 22 * 60)            // 22:00 ET, a Wednesday night
const row = (t, c, v = 100) => ({ t, o: c, h: c, l: c, c, v })
const frame = (t, c, v) => ({ bar: { t: t * 1000, o: c, h: c, l: c, c, v }, rev: Date.now() })
let answers
beforeEach(() => {
  subs.length = 0
  _resetReads()
  answers = []
  vi.useFakeTimers()
  vi.setSystemTime(new Date((T0 + 400) * 1000))
  globalThis.fetch = vi.fn(async (url) => {
    const body = answers.length ? answers.shift() : { bars: [], live: true, poll_s: 8 }
    return { ok: true, json: async () => ({ ...body, _url: String(url) }) }
  })
})
afterEach(() => { vi.useRealTimers() })
const settle = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }

describe('useOvernightBars', () => {
  it('two charts on one symbol share each read; another symbol asks for itself', async () => {
    answers.push({ bars: [row(T0, 10), row(T0 + 300, 11)], live: true, poll_s: 8 })
    const a = renderHook(() => useOvernightBars({ sym: 'SHR1', minutes: 5, on: true }))
    const b = renderHook(() => useOvernightBars({ sym: 'SHR1', minutes: 5, on: true }))
    await settle(10)
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    expect(a.result.current.rows.map((r) => r.t)).toEqual([T0, T0 + 300])
    expect(b.result.current.rows.map((r) => r.t)).toEqual([T0, T0 + 300])
    await settle(8_000)                                 // the next poll of both: one more request, not two
    expect(globalThis.fetch).toHaveBeenCalledTimes(2)
    const c = renderHook(() => useOvernightBars({ sym: 'SHR2', minutes: 5, on: true }))
    await settle(10)
    expect(globalThis.fetch).toHaveBeenCalledTimes(3)
    a.unmount(); b.unmount(); c.unmount()
  })

  // (2026-12-13, live Sunday night) 2 of 12 switches drew the day candles, then the night candles 200-300 ms later: the
  // overnight read began only when the chart mounted on the new symbol. The typed warm now reads them before Enter.
  it('a warm before Enter: the chart FIRST render on the symbol already holds the overnight rows, from one read', async () => {
    answers.push({ bars: [row(T0, 10), row(T0 + 300, 11)], live: true, poll_s: 8 })
    warmOvernight('warm1', '5')                         // the typed text, as the search tells it
    await settle(0)
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    expect(String(globalThis.fetch.mock.calls[0][0])).toContain('/api/overnight-bars/WARM1?tf=5&sessions=20')
    const h = renderHook(() => useOvernightBars({ sym: 'WARM1', minutes: 15, on: true }))
    expect(h.result.current.rows.map((r) => r.t)).toEqual([T0])        // bucketed to 15m on the very first render
    h.unmount()
  })

  it('a warm still in flight at Enter is joined, not asked again; a 1m chart warms the 1m series', async () => {
    let release
    globalThis.fetch = vi.fn(() => new Promise((r) => { release = r }))
    warmOvernight('WARM2', '1')
    expect(String(globalThis.fetch.mock.calls[0][0])).toContain('tf=1&sessions=3')
    const h = renderHook(() => useOvernightBars({ sym: 'WARM2', minutes: 1, on: true }))
    await settle(0)
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    release({ ok: true, json: async () => ({ bars: [row(T0, 10)], live: true, poll_s: 8 }) })
    await settle(10)
    expect(h.result.current.rows.map((r) => r.t)).toEqual([T0])
    h.unmount()
  })

  it('a warm reads nothing for D/W/M, a bad name, or a symbol already held', async () => {
    answers.push({ bars: [row(T0, 10)], live: true, poll_s: 8 })
    warmOvernight('WARM3', 'D'); warmOvernight('WARM3', 'W'); warmOvernight('', '5'); warmOvernight('$IDX:SPX', '5')
    expect(globalThis.fetch).not.toHaveBeenCalled()
    warmOvernight('WARM3', '5'); await settle(0)
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    await settle(9_000)                                 // past the shared read's age: a second warm still asks nothing
    warmOvernight('WARM3', '5'); await settle(0)
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('a failed first read is asked again within seconds, not a minute', async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) })
      .mockResolvedValue({ ok: true, json: async () => ({ bars: [row(T0, 10)], live: true, poll_s: 8 }) })
    const h = renderHook(() => useOvernightBars({ sym: 'RETRY1', minutes: 5, on: true }))
    await settle(10)
    expect(h.result.current.rows).toHaveLength(0)
    await settle(8_500)
    expect(globalThis.fetch).toHaveBeenCalledTimes(2)
    expect(h.result.current.rows.map((r) => r.t)).toEqual([T0])
    h.unmount()
  })

  it('off: no read, no subscription, one shared empty result', async () => {
    const { result, rerender } = renderHook((p) => useOvernightBars(p), { initialProps: { sym: 'NVDA', minutes: 5, on: false } })
    const first = result.current
    await settle(20_000)
    rerender({ sym: 'TSLA', minutes: 5, on: false })
    expect(globalThis.fetch).not.toHaveBeenCalled()
    expect(subs).toHaveLength(0)
    expect(result.current.rows).toBe(first.rows)
    expect(result.current.rows).toHaveLength(0)
  })

  it('on: history from the read, then the stream ticks the forming candle and opens the next', async () => {
    answers.push({ bars: [row(T0, 10), row(T0 + 300, 11)], live: true, poll_s: 8 })
    const { result, unmount } = renderHook(() => useOvernightBars({ sym: 'AAA1', minutes: 5, on: true }))
    await settle(10)
    expect(result.current.rows.map((r) => [r.t, r.c])).toEqual([[T0, 10], [T0 + 300, 11]])
    expect(result.current.rows.every((r) => r.on === 1)).toBe(true)
    expect(subs).toHaveLength(1)
    expect([subs[0].sym, subs[0].tf, subs[0].cbs.session]).toEqual(['AAA1', '5', 'eth'])

    act(() => { subs[0].cbs.onBar(frame(T0 + 300, 11.4, 250)); subs[0].cbs.onBar(frame(T0 + 300, 11.6, 300)) })
    await settle(300)                                   // frames coalesce into one update
    expect(result.current.rows.at(-1)).toMatchObject({ t: T0 + 300, c: 11.6, v: 300 })
    expect(result.current.live).toBe(true)

    act(() => { subs[0].cbs.onBar(frame(T0 + 600, 12, 40)) })
    await settle(300)
    expect(result.current.rows.map((r) => r.t)).toEqual([T0, T0 + 300, T0 + 600])

    // frames outside an overnight session, and a late frame of a closed bucket, change nothing
    const before = result.current.rows
    act(() => { subs[0].cbs.onBar(frame(etUnix('2026-12-09', 10 * 60), 99, 1)); subs[0].cbs.onBar(frame(T0, 1, 1)) })
    await settle(300)
    expect(result.current.rows).toBe(before)
    unmount()
    expect(subs[0].off).toBe(true)
  })

  it('a REST answer behind the stream settles closed buckets and leaves the forming one alone', async () => {
    answers.push({ bars: [row(T0, 10), row(T0 + 300, 11)], live: true, poll_s: 8 })
    const { result } = renderHook(() => useOvernightBars({ sym: 'BBB1', minutes: 5, on: true }))
    await settle(10)
    act(() => { subs[0].cbs.onBar(frame(T0 + 300, 11.9, 500)); subs[0].cbs.onBar(frame(T0 + 600, 12.5, 60)) })
    await settle(300)
    // the next read is a few seconds stale: the true close of 22:05 (11.95), an older 22:10 (12.1)
    answers.push({ bars: [row(T0 + 300, 11.95, 520), row(T0 + 600, 12.1, 20)], live: true, poll_s: 8 })
    await settle(21_000)
    expect(result.current.rows.map((r) => [r.t, r.c, r.v])).toEqual([[T0, 10, 100], [T0 + 300, 11.95, 520], [T0 + 600, 12.5, 60]])
  })

  it('a one-minute chart reads and streams the one-minute series; an hourly chart buckets the five-minute one', async () => {
    answers.push({ bars: [row(T0, 10), row(T0 + 60, 11)], live: true, poll_s: 8 })
    const one = renderHook(() => useOvernightBars({ sym: 'CCC1', minutes: 1, on: true }))
    await settle(10)
    expect(subs[0].tf).toBe('1')
    expect(String(globalThis.fetch.mock.calls[0][0])).toContain('tf=1')
    expect(one.result.current.rows).toHaveLength(2)
    answers.push({ bars: [row(T0, 10, 5), row(T0 + 300, 11, 7), row(T0 + 3600, 12, 1)], live: true, poll_s: 8 })
    const hour = renderHook(() => useOvernightBars({ sym: 'DDD1', minutes: 60, on: true }))
    await settle(10)
    expect(hour.result.current.rows.map((r) => [r.t, r.c, r.v])).toEqual([[T0, 11, 12], [T0 + 3600, 12, 1]])
  })
})
