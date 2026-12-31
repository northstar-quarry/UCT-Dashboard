// A CHART LEFT BEFORE ITS SERVER ANSWERED, SEEN AGAIN MINUTES LATER (2026-12-31, the study of the open, eth lane). The first visit paints the
// device's copy, whose newest candle is running, and a price tick moves it (`ticked`). Nobody answers before the member goes on. Minutes later the
// chart is asked for again and the device's copy, newer by those minutes, lands on the entry: the old running candle used to stand over the
// copy's own row of it. A candle that had closed meanwhile was drawn as it stood at the first visit, a running one lacked every minute since,
// until the server's answer (0.1 s; seconds at an open).
//   TA1 the candle has closed since: the device's whole candle, not the part of it (both sessions' copies and the regular ones)
//   TA2 it is still running: the device's row of it with the device's close, which is newer than the tick; the range the ticks painted stands
//   TA3 ...a tick after the copy's last minute stays the close, also over the same copy again; the next copy passes it
//   TA4 through the chart's own doors: two visits, the price stream, the paint decision
//   TA5 a bar the server sent, or the stream pushed after the copy's last minute, is not this rule's
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf, ACTION, DEV_SRC } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'
import { _resetExtHours } from '../deviceStore/extHours'
import { setViewShowExtended } from '../../utils/viewSession'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const T = (h, m, s = 0) => Date.UTC(2026, 11, 21, h + 5, m, s) / 1000            // Mon 2026-12-21, New York
const STEP = { 5: 300, 15: 900, 30: 1800, 60: 3600 }
/** One trade a minute from 04:00 (extended) or 09:30, and 700 candles before today. */
const px = (m) => 50 + ((m * 37) % 53) / 100
function rowsAt(tf, ext, through) {
  const step = STEP[tf], out = new Map(), first = ext ? T(4, 0) : T(9, 30)
  const start = (t) => (tf === '60' && !ext ? T(9, 30) + Math.floor((t - T(9, 30)) / 3600) * 3600 : Math.floor(t / step) * step)
  for (let t = first; t < through; t += 60) {
    const k = start(t), p = px(t / 60), b = out.get(k)
    if (!b) out.set(k, { t: k, o: p, h: p, l: p, c: p, v: 100 }); else { b.h = Math.max(b.h, p); b.l = Math.min(b.l, p); b.c = p; b.v += 100 }
  }
  const past = []
  for (let d = 1; past.length < 700; d++) {
    const day = first - d * 86400, dow = new Date(day * 1000).getUTCDay()
    if (dow === 0 || dow === 6) continue
    const rows = []
    for (let t = day; t < day + (ext ? 16 : 6.5) * 3600; t += step) rows.push({ t, o: 49, h: 49.5, l: 48.5, c: 49.2, v: 1000 })
    past.unshift(...rows)
  }
  return { rows: [...past, ...out.values()], start }
}

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); _resetExtHours(); setViewShowExtended(false) })

function boot(tf, ext) {
  _resetExtHours({ on: ext, account: ext }); setViewShowExtended(ext)
  const dev = { through: 0 }, slot = ext ? `e${tf}` : tf
  const copy = () => {
    const { rows, start } = rowsAt(tf, ext, dev.through)
    const last = rows[rows.length - 1].t
    return { rows, n: rows.length, through: dev.through, savedAt: dev.through * 1000, lastT: last, formingT: start(dev.through) === last && dev.through > last ? last : null, wholeFrom: null, ...(ext ? { eth: true } : {}) }
  }
  const prices = fakePrices(), stream = fakeStream()
  stream.st.delivering = false                                                     // (the pair is not on the stream yet: the first moments of a visit)
  const store = createBarStore({
    request: vi.fn(() => new Promise(() => {})), history: null, pushEnabled: () => true,
    device: { peek: vi.fn(() => null), read: vi.fn(async (s, t) => (s === 'AGN' && t === slot ? copy() : null)) },
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream, candle: fakeCandle(), prices, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const key = keyOf({ sym: 'AGN', tf, session: ext ? 'eth' : 'rth' })
  const at = async (s, through) => { vi.setSystemTime(s * 1000); if (through) dev.through = through; await vi.advanceTimersByTimeAsync(1) }
  const land = async () => { await store.persist.refreshDevice(key, { urgent: true }); await vi.advanceTimersByTimeAsync(5) }
  const tick = (p, s) => store.registry.dispatch(key, { type: ACTION.TICK_FALLBACK, key, event: { sym: 'AGN', price: p, ts: s * 1000 } })
  return { store, key, dev, prices, stream, at, land, tick, copy, pf: createPrefetch({ store, tickerMeta: () => {}, extended: () => ext }), held: () => store.peek(key) }
}
const row = (b) => b && [b.t, b.o, b.h, b.l, b.c, b.v]
const MODES = [['5', true], ['15', true], ['30', true], ['60', true], ['5', false], ['60', false]]
const name = (tf, ext) => `${tf}m ${ext ? 'with extended hours' : 'regular hours'}`

describe('a chart left before its server answered, seen again', () => {
  it.each(MODES)('TA1 %sm (extended: %s): the candle has closed since: the device\'s whole candle', async (tf, ext) => {
    const w = boot(tf, ext)
    await w.at(T(10, 2, 20), T(10, 2))
    w.store.registry.acquire(w.key)
    await w.land()
    const running = w.held().developing.t
    w.tick(50.9, T(10, 2, 25))
    expect([name(tf, ext), w.held().developing.src, w.held().developing.ticked], 'NON-VACUITY: the copy\'s own candle, moved by a tick').toEqual([name(tf, ext), DEV_SRC.LOCAL, true])
    await w.at(running + STEP[tf] + 140, running + STEP[tf] + 120)
    await w.land()
    const want = w.copy().rows.find((b) => b.t === running)
    expect([name(tf, ext), row(w.held().bars.find((b) => b.t === running))]).toEqual([name(tf, ext), row(want)])
    w.store.dispose()
  })

  it.each(MODES)('TA2 %sm (extended: %s): still running: the device\'s row and close, the painted range kept', async (tf, ext) => {
    const w = boot(tf, ext)
    await w.at(T(10, 0, 20) + (tf === '60' && !ext ? 1800 : 0), T(10, 1) + (tf === '60' && !ext ? 1800 : 0))
    w.store.registry.acquire(w.key)
    await w.land()
    const running = w.held().developing.t
    w.tick(51.7, Date.now() / 1000)
    w.tick(50.2, Date.now() / 1000)
    await w.at(running + STEP[tf] - 40, running + STEP[tf] - 60)
    await w.land()
    const d = w.copy().rows.at(-1)
    expect(d.t, 'NON-VACUITY: the same candle').toBe(running)
    expect([name(tf, ext), row(w.held().developing)]).toEqual([name(tf, ext), [running, d.o, 51.7, Math.min(d.l, 50.2), d.c, d.v]])
    w.store.dispose()
  })

  it('TA3 a tick after the copy\'s last minute stays the close', async () => {
    const w = boot('15', true)
    await w.at(T(10, 1, 20), T(10, 1))
    w.store.registry.acquire(w.key)
    await w.land()
    w.tick(50.6, T(10, 1, 25))
    await w.at(T(10, 9, 12), T(10, 9))
    w.tick(50.44, T(10, 9, 11))
    await w.land()
    const d = w.copy().rows.at(-1)
    const over = (d, close) => [T(10, 0), d.o, Math.max(d.h, 50.6), Math.min(d.l, 50.44), close, d.v]
    const live = over(d, 50.44)
    expect(row(w.held().developing)).toEqual(live)
    await w.land()
    expect(row(w.held().developing), 'the same copy again').toEqual(live)
    await w.at(T(10, 10, 12), T(10, 10))
    await w.land()
    expect(row(w.held().developing), 'the next minute\'s copy').toEqual(over(w.copy().rows.at(-1), w.copy().rows.at(-1).c))
    w.store.dispose()
  })

  it.each([['5', true], ['5', false], ['60', true]])('TA4 %sm (extended: %s): two short visits through the chart\'s own doors', async (tf, ext) => {
    const w = boot(tf, ext)
    await w.at(T(10, 2, 20), T(10, 2))
    w.pf.peekDisplayable('AGN', tf, { showExtended: ext })
    await w.pf.deviceWarm('AGN', tf, { showExtended: ext })
    await vi.advanceTimersByTimeAsync(20)
    expect(w.pf.peekDisplayable('AGN', tf, { showExtended: ext }), 'NON-VACUITY: the first visit paints the copy').toBe(true)
    const off = w.store.subscribe(w.key, () => {}, { session: ext ? 'eth' : 'rth', priority: 'urgent' })
    w.prices.set('AGN', 50.9, { trade_ts: T(10, 2, 20) * 1000 + 30 })
    await vi.advanceTimersByTimeAsync(120)
    const running = w.held().developing.t
    off()
    await w.at(running + STEP[tf] + 140, running + STEP[tf] + 120)
    await w.pf.deviceWarm('AGN', tf, { showExtended: ext })
    await vi.advanceTimersByTimeAsync(20)
    expect(w.pf.peekDisplayable('AGN', tf, { showExtended: ext }), 'NON-VACUITY: the second visit paints the copy').toBe(true)
    expect(w.held().bars.slice(-12).map(row)).toEqual(w.copy().rows.filter((b) => b.t !== w.held().developing?.t).slice(-12).map(row))
    w.store.dispose()
  })

  it('TA5 a frame the stream pushed after the copy\'s last minute stays', async () => {
    const w = boot('15', true)
    await w.at(T(10, 1, 20), T(10, 1))
    w.store.registry.acquire(w.key)
    await w.land()
    await w.at(T(10, 9, 12), T(10, 9))
    const { o } = w.copy().rows.at(-1)
    w.store.registry.dispatch(w.key, { type: ACTION.PUSH_BAR, key: w.key, event: { sym: 'AGN', t: T(10, 0), o, h: 51.9, l: 49.9, c: 50.8, v: 1500, rev: T(10, 9, 11) * 1000 } })
    await w.land()
    expect([row(w.held().developing), w.held().developing.src]).toEqual([[T(10, 0), o, 51.9, 49.9, 50.8, 1500], DEV_SRC.PUSH])
    w.store.dispose()
  })
})
