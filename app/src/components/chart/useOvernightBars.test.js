// The overnight series' tail splice (the hook re-reads only the tail while a session is live), and the session
// toggle's third state as it is written and read.
import { describe, it, expect } from 'vitest'
import { spliceTail } from './useOvernightBars'
import { sessionToggleWrite, resolveShowOvernight, resolveShowExtended } from '../../utils/viewSession'
import { classifySession, computeSessionBands } from './sessionShadingPrimitive'
import { sessionBreakTimes, preMarketRange } from './sessionMarks'
import { computePrevDayLevels } from './prevDayLevelsPrimitive'
import { TRADING_DAY_SHIFT_SEC } from '../../data/overnight/overnightSession'

const b = (t, c = 1) => ({ t, o: c, h: c, l: c, c, v: 1 })
// ET chart times (the basis these helpers read): seconds since an ET midnight.
const D = 20000 * 86400                                   // an ET midnight (chart time)
const ct = (day, h, m = 0) => D + day * 86400 + h * 3600 + m * 60
const cb = (day, h, m, px = 10) => ({ time: ct(day, h, m), open: px, high: px + 1, low: px - 1, close: px })

describe('spliceTail', () => {
  const rows = [b(100), b(200), b(300)]
  it('is the same array when the tail changes nothing', () => {
    expect(spliceTail(rows, [])).toBe(rows)
    expect(spliceTail(rows, [b(300)])).toBe(rows)
    expect(spliceTail(rows, [b(200), b(300)])).toBe(rows)
  })
  it('replaces the developing bar and appends new ones', () => {
    expect(spliceTail(rows, [b(300, 2)]).map((r) => [r.t, r.c])).toEqual([[100, 1], [200, 1], [300, 2]])
    expect(spliceTail(rows, [b(300, 2), b(400)]).map((r) => r.t)).toEqual([100, 200, 300, 400])
    expect(rows).toHaveLength(3)
  })
})

describe('the session toggle, three states', () => {
  const cs = { extendedHoursShading: false, logScale: true }
  it('24H is extended hours plus the overnight key; RTH and EXT remove it', () => {
    const on = sessionToggleWrite(cs, true, true)
    expect(on).toEqual({ extendedHoursShading: true, logScale: true, overnightSession: true, preset: 'custom' })
    expect(resolveShowOvernight(on)).toBe(true)
    expect(resolveShowExtended(on)).toBe(true)
    expect(sessionToggleWrite(on, true)).toEqual({ extendedHoursShading: true, logScale: true, preset: 'custom' })
    expect(sessionToggleWrite(on, false)).toEqual({ extendedHoursShading: false, logScale: true, preset: 'custom' })
    expect(sessionToggleWrite(cs, false, true)).not.toHaveProperty('overnightSession')   // never with RTH
  })
  it('a blob without the key writes exactly what it wrote before', () => {
    expect(sessionToggleWrite(cs, true)).toEqual({ ...cs, extendedHoursShading: true, preset: 'custom' })
    expect(resolveShowOvernight(cs)).toBe(false)
    expect(resolveShowOvernight({ overnightSession: true, extendedHoursShading: false })).toBe(false)
    expect(resolveShowOvernight({ overnightSession: true }, false)).toBe(false)            // forced regular hours
  })
})

describe('overnight shading is opt-in', () => {
  it('an overnight bar is unshaded by default and its own band when asked', () => {
    expect(classifySession(ct(0, 22))).toBe(null)
    expect(classifySession(ct(0, 2))).toBe(null)
    expect(classifySession(ct(0, 22), true)).toBe('overnight')
    expect(classifySession(ct(0, 2), true)).toBe('overnight')
    expect(classifySession(ct(0, 5), true)).toBe('pre')
    expect(classifySession(ct(0, 17), true)).toBe('post')
    expect(classifySession(ct(0, 11), true)).toBe(null)
  })
  it('bands: post, overnight, pre in order; the default call finds no overnight band', () => {
    const bars = [{ t: ct(0, 19, 55) }, { t: ct(0, 21) }, { t: ct(1, 3, 55) }, { t: ct(1, 4) }]
    expect(computeSessionBands(bars, null, { overnight: true }).map((x) => x.type)).toEqual(['post', 'overnight', 'pre'])
    expect(computeSessionBands(bars).map((x) => x.type)).toEqual(['post', 'pre'])
  })
})

describe('the trading day rolls at 20:00 in the 24-hour view', () => {
  // day 0: extended 04:00-19:55; overnight 21:00 and 03:55; day 1: pre-market 04:00, 09:00, regular 10:00
  const bars = [cb(0, 4, 0, 10), cb(0, 10, 0, 20), cb(0, 19, 55, 15), cb(0, 21, 0, 30), cb(1, 3, 55, 31),
    cb(1, 4, 0, 16), cb(1, 9, 0, 17), cb(1, 10, 0, 18)]
  it('session break: at the 21:00 bar with the shift, at the first bar after midnight without', () => {
    expect(sessionBreakTimes(bars, TRADING_DAY_SHIFT_SEC)).toEqual([ct(0, 21)])
    expect(sessionBreakTimes(bars)).toEqual([ct(1, 3, 55)])
  })
  it('previous-day levels leave the overnight bars out and close on the last bar before 20:00', () => {
    const lv = computePrevDayLevels(bars, TRADING_DAY_SHIFT_SEC, 240)
    expect(lv.high.price).toBe(21)            // the 10:00 bar's high, not the overnight 31 / 32
    expect(lv.close).toEqual({ price: 15, startTime: ct(0, 19, 55) })
    // without the shift the overnight 21:00 bar is the previous calendar day's last: the defect the shift removes
    expect(computePrevDayLevels(bars, 0, 240).close.price).toBe(30)
  })
  it('pre-market range reads the current trading day in both keys', () => {
    expect(preMarketRange(bars, TRADING_DAY_SHIFT_SEC)).toEqual(preMarketRange(bars))
    expect(preMarketRange(bars, TRADING_DAY_SHIFT_SEC).high).toBe(18)
  })
  it('with no overnight bars the shift changes nothing', () => {
    const day = bars.filter((x) => { const h = Math.floor(((x.time - D) % 86400) / 3600); return h >= 4 && h < 20 })
    expect(sessionBreakTimes(day, TRADING_DAY_SHIFT_SEC)).toEqual(sessionBreakTimes(day))
    expect(computePrevDayLevels(day, TRADING_DAY_SHIFT_SEC, 240)).toEqual(computePrevDayLevels(day, 0, 240))
    expect(computePrevDayLevels(day, 0, 240), 'NON-VACUITY').not.toBe(null)
  })
})

describe('VWAP in the 24-hour view anchors at 20:00 ET', () => {
  it('an overnight bar starts the next trading day; unmarked bars bucket as before', async () => {
    const { computeVWAP } = await import('./indicators')
    const { etUnix } = await import('../../data/barStore/__fixtures__/seededSeries')
    const at = (d, h, m = 0) => etUnix(d, h * 60 + m)
    const bar = (t, px, v, on) => ({ t, o: px, h: px, l: px, c: px, v, ...(on ? { on: 1 } : {}) })
    const day1 = [bar(at('2026-12-08', 10), 100, 10), bar(at('2026-12-08', 19, 55), 110, 10)]
    const night = [bar(at('2026-12-08', 21), 200, 10, true), bar(at('2026-12-09', 2), 220, 10, true)]
    const day2 = [bar(at('2026-12-09', 4), 240, 10)]
    const out = computeVWAP([...day1, ...night, ...day2]).map((p) => p.value)
    expect(out[1]).toBe(105)                     // day 1 on its own
    expect(out[2]).toBe(200)                     // 21:00 starts a new day: not (100 + 110 + 200) / 3
    expect(out[3]).toBe(210)                     // midnight does not reset it
    expect(out[4]).toBe(220)                     // the 04:00 open continues the same day
    // the same bars without the mark: the old calendar-day buckets, untouched
    const plain = computeVWAP([...day1, ...night, ...day2].map(({ on: _on, ...b }) => b)).map((p) => p.value)
    expect(plain[2]).toBeCloseTo((100 + 110 + 200) / 3, 9)
    expect(plain[3]).toBe(220)
  })
})

describe('the live stream builds the forming overnight candle', () => {
  it('frameRow: a push frame inside an overnight session becomes a row; anything else is null', async () => {
    const { frameRow } = await import('./useOvernightBars')
    const { etUnix } = await import('../../data/barStore/__fixtures__/seededSeries')
    const night = etUnix('2026-12-09', 22 * 60 + 15), day = etUnix('2026-12-09', 10 * 60), fri = etUnix('2026-12-11', 22 * 60)
    expect(frameRow({ bar: { t: night * 1000, o: 1, h: 2, l: 0.5, c: 1.5, v: 300 }, rev: 9 })).toEqual({ t: night, o: 1, h: 2, l: 0.5, c: 1.5, v: 300 })
    expect(frameRow({ t_s: night, bar: { t: night * 1000, o: 1, h: 2, l: 0.5, c: 1.5 } }).v).toBe(0)
    expect(frameRow({ bar: { t: day * 1000, o: 1, h: 2, l: 0.5, c: 1.5, v: 1 } })).toBe(null)     // the store's own session
    expect(frameRow({ bar: { t: fri * 1000, o: 1, h: 2, l: 0.5, c: 1.5, v: 1 } })).toBe(null)     // Friday night: no session
    expect(frameRow({ bar: { t: night * 1000, o: 1, h: 'x', l: 0.5, c: 1.5 } })).toBe(null)
    expect(frameRow(null)).toBe(null)
  })
  it('frames tick the forming bar in place and open the next one', () => {
    let rows = [b(100), b(200)]
    rows = spliceTail(rows, [b(200, 5)]); expect(rows.map((r) => [r.t, r.c])).toEqual([[100, 1], [200, 5]])
    rows = spliceTail(rows, [b(300, 6)]); expect(rows.map((r) => r.t)).toEqual([100, 200, 300])
  })
  it('settleBefore: the read corrects closed buckets and never touches the forming one', async () => {
    const { settleBefore } = await import('./useOvernightBars')
    const rows = [b(100), b(200, 2), b(300, 7)]                       // 300 is forming, built from the stream
    // the read is a few seconds behind: its 300 says 6.5, and it has the true close of 200
    const out = settleBefore(rows, [b(200, 2.5), b(300, 6.5)], 300)
    expect(out.map((r) => [r.t, r.c])).toEqual([[100, 1], [200, 2.5], [300, 7]])
    // a read that agrees changes nothing, same array
    expect(settleBefore(rows, [b(200, 2), b(300, 1)], 300)).toBe(rows)
    // a read that has not reached the just-closed bucket keeps the stream's copy of it
    expect(settleBefore([b(100), b(200, 2), b(300, 7)], [b(100, 1.1)], 300).map((r) => [r.t, r.c])).toEqual([[100, 1.1], [200, 2], [300, 7]])
    // nothing before the forming bucket in the read: untouched
    expect(settleBefore(rows, [b(300, 6.5)], 300)).toBe(rows)
  })
})
