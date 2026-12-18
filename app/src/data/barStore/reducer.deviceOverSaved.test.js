// A FRESHER DEVICE COPY SUPERSEDES A SAVED ONE (2026-12-13, reducer `_deviceOverSaved`). Before any server answer, a copy
// saved in this browser takes the device's rows where the device's are the newer ones, and keeps the deeper saved rows the
// device lacks where the rows the two share prove one basis.
//   A1 a saved MONTHLY copy that ends a month BEFORE the device's, its history_rev read as newer (an epoch-summed number):
//      the device's copy takes the key, December and the November it completed with it (the 12-13 sweep: NVDA M saved
//      through November, the device's copy refused, the chart waited on the server)
//   A2 CONTROL ...one that ends on the device copy's own last month is still refused for its history
//   A3 ...one on ANOTHER basis (a split since the save) is replaced whole: no saved row stays beside the device's
//   A4 ...one DEEPER than the device's, on its basis: the deeper saved months stay
//   B1 a saved 5m answer (sealed) of an OLDER history than the device pack's BUILD: the device's rows replace the bars the
//      two share (the volume the server rewrote since the save), the deeper saved rows and their seals stay
//   B2 CONTROL ...a build older than the saved history: the sealed saved bars stand, as before
//   B3 CONTROL ...a device copy on another basis: refused whole, as before
//   B4 (2026-12-18) ...a saved copy whose tail is the POST-MARKET of the device copy's last session (persist `_joinRefused`
//      lets a regular-hours device copy join it: "the join keeps them"): those saved bars, newer than the device copy's last
//      row, stay; dropped, they vanished from the first paint and came back with the server's answer
//   B5 CONTROL ...a saved bar INSIDE the device copy's span that the device copy lacks still goes (superseded, as before)
// Synthetic prices only.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { reduce, initialState, isSealedRow } from './reducer'
import { keyOf, ACTION } from './types'
import { etUnix } from './__fixtures__/seededSeries'

afterEach(() => { vi.useRealTimers() })

describe('a device W / M copy newer than a saved one', () => {
  const NOW = Date.UTC(2026, 11, 12, 17)                     // Sat 2026-12-12, noon ET: December in progress
  const ctx = { nowMs: NOW, streamLive: true }
  const K = keyOf({ sym: 'SIM', tf: 'M' })
  const month = (y, m) => Date.UTC(y, m, 1) / 1000
  /** The months from (y0, m0) through (y1, m1), prices x `k`, `close(t)` a month's close. */
  const months = (y0, m0, y1, m1, { k = 1, close = () => 100.5 } = {}) => {
    const out = []
    for (let y = y0, m = m0; y < y1 || (y === y1 && m <= m1); m === 11 ? (y++, m = 0) : m++) {
      const t = month(y, m)
      out.push({ t, o: 100 * k, h: 101 * k, l: 99 * k, c: close(t) * k, v: 1000 })
    }
    return out
  }
  const NOV = month(2026, 10), DEC = month(2026, 11)
  // the saved copy caught November while it was forming: its close as of the save
  const SAVED_CLOSE = (t) => (t === NOV ? 99.5 : 100.5)
  const saved = (bars, history_rev = 1797520782940) => ({ type: ACTION.IDB_HIT, payload: { bars, cache_key: 'b1:SIM:M:plain', history_rev } })
  const device = (bars, history_rev = 1797000000000) => ({ type: ACTION.DEVICE_HIT, payload: { sym: 'SIM', bars, forming_t: bars.at(-1).t, whole_from: bars[0].t, history_rev } })
  const top = (s) => s.developing?.t ?? s.bars.at(-1)?.t

  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })

  it('A1 a saved copy ending a month earlier, of a history_rev read as newer: the device copy takes the key', () => {
    const s0 = reduce(initialState(K, ctx), saved(months(2020, 0, 2026, 10, { close: SAVED_CLOSE })), ctx)
    expect([s0.source, top(s0), s0.historyRev], 'NON-VACUITY: a saved copy through November').toEqual(['idb', NOV, 1797520782940])
    const s = reduce(s0, device(months(2020, 0, 2026, 11)), ctx)
    expect(s.source).toBe('device')
    expect(s.deviceRows).toBe(true)
    expect(top(s)).toBe(DEC)
    expect(s.bars.find((b) => b.t === NOV).c).toBe(100.5)          // November as it closed, not as it was saved
    expect(s.historyRev).toBe(1797000000000)
    expect(s.restSeen).toBe(false)
  })

  it('A2 CONTROL ...a device copy ending on the saved copy\'s own last month: refused for its history, as before', () => {
    const s0 = reduce(initialState(K, ctx), saved(months(2020, 0, 2026, 10, { close: SAVED_CLOSE })), ctx)
    const pay = { ...device(months(2020, 0, 2026, 10)).payload }
    delete pay.forming_t
    expect(reduce(s0, { type: ACTION.DEVICE_HIT, payload: pay }, ctx)).toBe(s0)
  })

  it('A3 ...on another basis (a split since the save): replaced whole, no saved month beside the device\'s', () => {
    const s0 = reduce(initialState(K, ctx), saved(months(2015, 0, 2026, 10)), ctx)
    const s = reduce(s0, device(months(2020, 0, 2026, 11, { k: 0.5 })), ctx)
    expect(s.source).toBe('device')
    expect(s.bars[0].t).toBe(month(2020, 0))
    expect([...new Set(s.bars.map((b) => b.o))]).toEqual([50])
    expect(top(s)).toBe(DEC)
  })

  it('A4 ...deeper than the device copy, on its basis: the deeper saved months stay', () => {
    const s0 = reduce(initialState(K, ctx), saved(months(2015, 0, 2026, 10, { close: SAVED_CLOSE })), ctx)
    const s = reduce(s0, device(months(2020, 0, 2026, 11)), ctx)
    expect(s.source).toBe('device')
    expect(s.bars[0].t).toBe(month(2015, 0))
    expect(s.bars.find((b) => b.t === NOV).c).toBe(100.5)
    expect(top(s)).toBe(DEC)
  })
})

describe('a device intraday copy built after a saved copy\'s history', () => {
  const TODAY = '2026-11-10'
  const T = (d, m) => etUnix(d, m)
  const NOW = T(TODAY, 17 * 60) * 1000                       // 17:00 ET, after the close
  const ctx = { nowMs: NOW, streamLive: true }
  const K = keyOf({ sym: 'SIM', tf: '5' })
  const DAYS = ['2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-09', TODAY]
  const day = (d, { k = 1, v = 10 } = {}) => { const o = []; for (let m = 570; m < 960; m += 5) o.push({ t: T(d, m), o: 100 * k, h: 101 * k, l: 99 * k, c: 100.5 * k, v }); return o }
  const HIST = NOW - 2 * 86400e3                              // the saved copy's history_rev: two days before
  const SAVED = DAYS.flatMap((d) => day(d))
  const FIRST = SAVED[0].t
  const END = T(TODAY, 960)
  const saved = () => ({ type: ACTION.IDB_HIT, payload: { bars: SAVED, cache_key: 'b1:SIM:5:eth-clock', history_rev: HIST, series_rev: 1000, sealed_spans: [[FIRST, END]] } })
  // the device copy: the newest two sessions, their volume as the server serves it now (rewritten since the save)
  const DEV = [...day('2026-11-09', { v: 20 }), ...day(TODAY, { v: 20 })]
  const device = (built_at, { k = 1 } = {}) => ({ type: ACTION.DEVICE_HIT, payload: { sym: 'SIM', bars: k === 1 ? DEV : DEV.map((r) => ({ ...r, o: r.o * k, h: r.h * k, l: r.l * k, c: r.c * k })), through: END, built_at } })
  const vols = (s, from) => [...new Set(s.bars.filter((b) => (from ? b.t >= DEV[0].t : b.t < DEV[0].t)).map((b) => b.v))]

  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })

  it('B1 the device rows replace the bars the two share; the deeper saved rows and their seals stay', () => {
    const s0 = reduce(initialState(K, ctx), saved(), ctx)
    expect([s0.source, s0.bars.length, isSealedRow(s0, s0.bars.at(-1))], 'NON-VACUITY: a sealed saved copy').toEqual(['idb', SAVED.length, true])
    const s = reduce(s0, device(NOW - 3600e3), ctx)
    expect(s.source).toBe('device')
    expect(s.bars.length).toBe(SAVED.length)
    expect(s.bars[0].t).toBe(FIRST)
    expect(vols(s, true)).toEqual([20])                         // the device's: the server's now
    expect(vols(s, false)).toEqual([10])                        // the deeper saved rows
    expect(isSealedRow(s, s.bars[0])).toBe(true)                // ...still sealed
    expect(s.sealedSpans.every(([, c]) => c <= DEV[0].t)).toBe(true)
    expect(s.cacheKey).toBe('b1:SIM:5:eth-clock')
  })

  it('B2 CONTROL ...a build older than the saved history: the sealed saved bars stand', () => {
    const s0 = reduce(initialState(K, ctx), saved(), ctx)
    const s = reduce(s0, device(HIST - 1), ctx)
    expect(vols(s, true)).toEqual([10])
    expect(s.bars.length).toBe(SAVED.length)
  })

  it('B3 CONTROL ...a device copy on another basis: refused whole', () => {
    const s0 = reduce(initialState(K, ctx), saved(), ctx)
    expect(reduce(s0, device(NOW - 3600e3, { k: 2 }), ctx)).toBe(s0)
  })

  // today's post-market, 16:00-16:50 ET: bars a regular-hours device copy never holds
  const POST = []
  for (let m = 960; m <= 1010; m += 5) POST.push({ t: T(TODAY, m), o: 100, h: 101, l: 99, c: 100.5, v: 7 })

  it("B4 ...a saved tail of post-market bars newer than the device copy's last row: they stay, the device rows replace the rest", () => {
    const s0 = reduce(initialState(K, ctx), { type: ACTION.IDB_HIT, payload: { ...saved().payload, bars: [...SAVED, ...POST] } }, ctx)
    expect([s0.source, s0.bars.length], 'NON-VACUITY: the saved post-market bars are held').toEqual(['idb', SAVED.length + POST.length])
    const s = reduce(s0, device(NOW - 3600e3), ctx)
    expect(s.source).toBe('device')
    expect(s.bars.filter((b) => b.t >= DEV[0].t && b.t <= DEV.at(-1).t).every((b) => b.v === 20), 'the device rows over its span').toBe(true)
    for (const p of POST) expect(s.bars.find((b) => b.t === p.t)?.v, `post-market ${p.t}`).toBe(7)
    expect(s.bars.length).toBe(SAVED.length + POST.length)
    expect(s.bars.at(-1).t).toBe(POST.at(-1).t)
  })

  it("B5 CONTROL ...a saved bar inside the device copy's span that the device copy lacks still goes", () => {
    const GONE = T(TODAY, 11 * 60)
    const s0 = reduce(initialState(K, ctx), saved(), ctx)
    expect(s0.bars.some((b) => b.t === GONE), 'NON-VACUITY: the saved copy holds it').toBe(true)
    const pay = { ...device(NOW - 3600e3).payload, bars: DEV.filter((r) => r.t !== GONE) }
    const s = reduce(s0, { type: ACTION.DEVICE_HIT, payload: pay }, ctx)
    expect(s.source).toBe('device')
    expect(s.bars.some((b) => b.t === GONE)).toBe(false)
    expect(s.bars.length).toBe(SAVED.length - 1)
  })
})
