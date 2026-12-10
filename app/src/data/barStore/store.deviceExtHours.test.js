// AN EXTENDED-HOURS COPY, THROUGH THE REAL STORE (2026-12-10, deviceStore/extHours.js): an extended chart paints the device's
// copy of BOTH sessions at once, under the same paint rules at the extended clock; a regular-session copy never paints one,
// and with the packs off nothing is read that was not.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch, deviceRefusalOf } from './prefetch'
import { deriveStatus } from './status'
import { keyOf, ACTION, STATUS } from './types'
import { COVER_ROWS } from './coverRows'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'
import { _resetExtHours } from '../deviceStore/extHours'
import { setViewShowExtended, holdOvernightView } from '../../utils/viewSession'
import { isRthBar } from '../../components/chart/barTime'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const NIGHT = Date.UTC(2026, 10, 19, 2, 0)                     // Wed 2026-11-18 21:00 ET
const CLOSE_20 = Date.UTC(2026, 10, 19, 1, 0) / 1000           // 20:00 ET
const PRE = Date.UTC(2026, 10, 19, 13, 2, 30)                  // Thu 08:02:30 ET

/** The newest `n` 5m bars before `end`, 04:00-20:00 ET days. */
function both(n, end = CLOSE_20) {
  const out = []
  for (let t = end - 300; out.length < n; t -= 300) {
    const etMin = ((t - 5 * 3600) % 86400) / 60                // (EST)
    const day = new Date((t - 5 * 3600) * 1000).getUTCDay()
    if (day !== 0 && day !== 6 && etMin >= 240 && etMin < 1200) out.unshift({ t, o: 5, h: 5.1, l: 4.9, c: 5.05, v: 100 })
  }
  return out
}
const hit = (rows, through, eth) => ({ rows, n: rows.length, through, savedAt: through * 1000, lastT: rows[rows.length - 1].t, wholeFrom: null, ...(eth ? { eth: true } : {}) })

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NIGHT); _resetExtHours({ on: true, account: true }); setViewShowExtended(true) })
afterEach(() => { vi.useRealTimers(); _resetExtHours(); setViewShowExtended(false) })

function boot(copies) {
  const device = { peek: vi.fn((s, t) => copies[t] ?? null), read: vi.fn(async (s, t) => copies[t] ?? null) }
  const store = createBarStore({
    request: vi.fn(() => new Promise(() => {})), device,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null,
  })
  const pf = createPrefetch({ store, tickerMeta: () => {} })
  const land = async (tf = '5') => { await pf.deviceWarm('AAA', tf, { showExtended: true }); await vi.advanceTimersByTimeAsync(20) }
  return { store, pf, device, land, asked: () => new Set(device.read.mock.calls.map((c) => c[1])) }
}

describe('an extended chart and the device', () => {
  it('paints the copy of both sessions, whole (NON-VACUITY: its rows are both sessions\')', async () => {
    const rows = both(COVER_ROWS)
    expect(rows.filter((b) => !isRthBar(b.t)).length).toBeGreaterThan(200)
    const b = boot({ e5: hit(rows, CLOSE_20, true), 5: hit(rows.filter((r) => isRthBar(r.t)), CLOSE_20, false) })
    await b.land()
    expect(b.asked()).toEqual(new Set(['e5']))
    expect(b.pf.deviceVerdict('AAA', '5', { showExtended: true })).toMatchObject({ paints: true, held: 'device' })
    expect(b.pf.peekDisplayable('AAA', '5', { showExtended: true })).toBe(true)
    expect(b.pf.heldRows('AAA', '5', { showExtended: true })).toBe(COVER_ROWS)
  })

  it('the extended 60m reads its own pack', async () => {
    const rows = both(COVER_ROWS * 12).filter((b) => b.t % 3600 === 0)
    const b = boot({ e60: hit(rows, CLOSE_20, true) })
    await b.land('60')
    expect(b.pf.deviceVerdict('AAA', '60', { showExtended: true })).toMatchObject({ paints: true })
  })

  it('with the packs off: the regular copy, and it does not paint an extended chart', async () => {
    _resetExtHours({ on: false, account: true })
    const b = boot({ e5: hit(both(COVER_ROWS), CLOSE_20, true), 5: hit(both(COVER_ROWS).filter((r) => isRthBar(r.t)), CLOSE_20, false) })
    await b.land()
    expect(b.asked()).toEqual(new Set(['5']))
    expect(b.pf.deviceVerdict('AAA', '5', { showExtended: true })).toMatchObject({ paints: false, reason: 'ext-hours' })
  })

  it('pre-market: only a copy of the last two minutes; one through last night\'s close waits for the server', async () => {
    vi.setSystemTime(PRE)
    const behind = boot({ e5: hit(both(COVER_ROWS), CLOSE_20, true) })
    await behind.land()
    expect(behind.pf.deviceVerdict('AAA', '5', { showExtended: true }).paints).toBe(false)
    expect(behind.pf.peekDisplayable('AAA', '5', { showExtended: true })).toBe(false)
    const through = Date.UTC(2026, 10, 19, 13, 2) / 1000
    const now = boot({ e5: hit(both(COVER_ROWS, Date.UTC(2026, 10, 19, 13, 0) / 1000), through, true) })
    await now.land()
    expect(now.pf.deviceVerdict('AAA', '5', { showExtended: true })).toMatchObject({ paints: true })
  })

  it('the 24-hour view still waits for the server', async () => {
    const b = boot({ e5: hit(both(COVER_ROWS), CLOSE_20, true) })
    await b.land()
    expect(b.pf.deviceVerdict('AAA', '5', { showExtended: true }).paints, 'CONTROL').toBe(true)
    const letGo = holdOvernightView()
    expect(b.pf.deviceVerdict('AAA', '5', { showExtended: true })).toMatchObject({ paints: false, reason: 'ext-hours' })
    letGo()
    // the chart that shows it, by its own word, before the page has heard of it (its first render)
    const s = b.store.registry.peek(keyOf({ sym: 'AAA', tf: '5', session: 'eth' }))
    const of = (o) => deviceRefusalOf(s, { extended: true, through: CLOSE_20, nowMs: NIGHT, ...o })
    expect([of({}), of({ overnight: true })]).toEqual([null, 'ext-hours'])
  })

  it('a regular copy joined to it, before or after, and no extended chart draws the entry', async () => {
    const key = keyOf({ sym: 'AAA', tf: '5', session: 'eth' })
    const rows = both(COVER_ROWS)
    const send = (store, list, eth, through) => store.registry.dispatch(key, { type: ACTION.DEVICE_HIT, key, gen: store.registry.getSnapshot(key).gen, payload: { sym: 'AAA', bars: list, through, ...(eth ? { eth: true } : {}) } })
    const rth = both(COVER_ROWS * 2).filter((r) => isRthBar(r.t))
    for (const order of [['eth', 'rth'], ['rth', 'eth']]) {
      const { store } = boot({})
      for (const k of order) send(store, k === 'eth' ? rows : rth, k === 'eth', CLOSE_20)
      const s = store.registry.peek(key)
      expect(s.bars.length, 'NON-VACUITY: they joined').toBeGreaterThan(COVER_ROWS)
      expect(deviceRefusalOf(s, { extended: true, through: CLOSE_20, nowMs: NIGHT }), order.join()).toBe('ext-hours')
      expect(deviceRefusalOf(s, { extended: false, through: CLOSE_20, nowMs: NIGHT }), `${order} regular hours, as before`).toBe(null)
    }
  })

  it('a mixed board: each chart gets its own session\'s copy, whichever chart published last', async () => {
    const rth = both(COVER_ROWS * 4).filter((r) => isRthBar(r.t))
    const copies = { e5: hit(both(COVER_ROWS), CLOSE_20, true), 5: hit(rth, CLOSE_20, false) }
    const regular = { showExtended: false }
    const b = boot(copies)                                     // (the page heard last from an extended chart)
    await b.pf.deviceWarm('AAA', '5', regular)
    await vi.advanceTimersByTimeAsync(20)
    expect(b.asked()).toEqual(new Set(['5']))
    expect(b.pf.deviceVerdict('AAA', '5', regular)).toMatchObject({ paints: true })
    // the same ticker on both: the regular chart still gets the rows it draws, though the extended copy landed first
    const c = boot(copies)
    await c.land()
    expect(c.pf.heldRows('AAA', '5', regular), 'NON-VACUITY: too few of them are the regular session\'s').toBeLessThan(COVER_ROWS)
    await c.pf.deviceWarm('AAA', '5', regular)
    await vi.advanceTimersByTimeAsync(20)
    expect(c.pf.heldRows('AAA', '5', regular)).toBe(COVER_ROWS)
    expect(c.pf.deviceVerdict('AAA', '5', regular)).toMatchObject({ paints: true })
    expect(c.pf.deviceVerdict('AAA', '5', { showExtended: true })).toMatchObject({ paints: false, reason: 'ext-hours' })
  })

  it('a thin name\'s copy that ends hours before the extended close is current by the copy\'s word, and not once it is behind', () => {
    const s = { key: 'AAA_5', sym: 'AAA', tf: '5', bars: both(50, CLOSE_20 - 4 * 3600), deviceRows: true, deviceThrough: CLOSE_20, restSeen: false }
    expect(deriveStatus(s, { nowMs: NIGHT, session: 'eth' })).toBe(STATUS.PROVISIONAL)
    expect(deriveStatus({ ...s, deviceExt: true }, { nowMs: NIGHT, session: 'eth' })).toBe(STATUS.CONTEXT)
    expect(deriveStatus({ ...s, deviceExt: true, deviceThrough: CLOSE_20 - 3600 }, { nowMs: NIGHT, session: 'eth' })).toBe(STATUS.PROVISIONAL)
  })
})
