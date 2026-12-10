// A clicked bar, for a reader beside the chart (`barClickChannel.js`).
import { describe, it, expect, vi } from 'vitest'
import { createBarClickChannel, barClickSubscriber, barIndexOfChartTime } from './barClickChannel'
import { toChartTime } from './barTime'

const DAILY = ['2026-01-05', '2026-01-06', '2026-01-07'].map((t) => ({ t, c: 1 }))
const INTRA = [1767623400, 1767623700, 1767624000].map((t) => ({ t, c: 1 }))   // unix seconds, 5-minute bars

describe('barIndexOfChartTime: the library\'s click time -> the bar the chart drew there', () => {
  it('a daily bar by its session date, as the series is fed it', () => {
    expect(barIndexOfChartTime(DAILY, '2026-01-06')).toBe(1)
  })
  it('a daily bar the library reports as a business day', () => {
    expect(barIndexOfChartTime(DAILY, { year: 2026, month: 1, day: 7 })).toBe(2)
  })
  it('an intraday bar by its ET-shifted chart time (never the raw instant)', () => {
    expect(barIndexOfChartTime(INTRA, toChartTime(INTRA[0].t))).toBe(0)
    expect(barIndexOfChartTime(INTRA, INTRA[0].t)).toBe(-1)
  })
  it('CONTROL: no bar there (the blank space past the newest candle), no bars, no time', () => {
    expect(barIndexOfChartTime(DAILY, '2026-02-01')).toBe(-1)
    expect(barIndexOfChartTime([], '2026-01-06')).toBe(-1)
    expect(barIndexOfChartTime(DAILY, null)).toBe(-1)
  })
})

describe('the channel', () => {
  it('hands a click to every reader subscribed, and to none after it unsubscribes', () => {
    const ch = createBarClickChannel()
    const ref = { current: ch }
    const fn = vi.fn()
    const off = barClickSubscriber(ref)(fn)
    expect(ch.size()).toBe(1)
    ch.emit({ index: 3 })
    expect(fn).toHaveBeenCalledWith({ index: 3 })
    off()
    expect(ch.size()).toBe(0)
    ch.emit({ index: 4 })
    expect(fn).toHaveBeenCalledTimes(1)
  })
  it('a reader that throws does not stop the others', () => {
    const ch = createBarClickChannel()
    const good = vi.fn()
    ch.subscribe(() => { throw new Error('reader') })
    ch.subscribe(good)
    ch.emit({ index: 0 })
    expect(good).toHaveBeenCalledTimes(1)
  })
})
