// A LIVE PUSHED BAR OVER A COPY NO CHART SHOWS NEVER SHUTS THE DEVICE COPY OUT (2026-12-21, the regular-hours sweeps of
// 12-21: BE, PLTR, UBER, MU, COST, QQQ 60m, SHOP and BE 15m, `{why: 'stamped' | 'forming', tail: 09:30, dev: 10:30 src push,
// last: 10:30, through: a minute ago}`, each painted from the server 0.5-1.3 s late). A row ahead of the selection and a
// hidden layer ride the push stream, so the next symbol's key holds its saved or pack rows AND the stream's bar of the
// bucket in progress. persist `_joinRefused` read that bar as "a saved copy's own forming bar" and refused every device
// copy; the switch waited for the server with the whole chart on the device. A PUSHED bar is the server's own word for its
// bucket: it stands aside (persist `_liveOver`), the copy beneath it is judged by every other rule as if it held no forming
// bar, and the reducer keeps the pushed bar over the device's forming row. The real store and prefetch, a fake device
// source, a server that never answers. Fri 2026-11-20, 5m (and 1m), in session.
//   LB1 (red first) the device's rows a saved answer joined, then the stream's 11:00 bar: pressed three minutes on, the
//       device is read once and its copy paints; the forming bar is the PUSHED one, never the device's forming row
//   LB2 (red first) ...the same joined by the lake
//   LB3 (red first) rows the stream itself made (a pushed bar closed at the roll) under the next pushed bar, no copy at
//       all: the plain look reads the device (`_deviceMay`) and it joins
//   LB4 (red first) 1m: a device copy never carries a forming row; complete to the pushed minute's start, it joins
// Still refused, the entry left exactly as it was:
//   LR1 the device is short of the pushed bucket (the roll: its forming row is the bucket before; on 1m, its newest
//       minute is not in yet)
//   LR2 the device holds the pushed bucket CLOSED, or a later one (the stream's bar is behind)
//   LR3 a bar a TICK opened (a provisional open, not the server's bar): not asked, and refused when vouched
//   LR4 a chart a member sees shows the key (a join would be a second paint)
//   LR5 a device copy that is not fresh
//   LR6 a daily key (the period in progress is the server's daily row, never a pushed bucket)
//   LR7 a stamped entry that holds no closed row under the pushed bar (no copy to judge)
//   LR8 a pushed bar the stream left behind (written before the moment the device copy is complete to)
//   LR9 a SAVE's own forming bar, however recent its write: never the stream's (prefetch.deviceJoined J4's rule stands)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf, ACTION, DEV_SRC } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const WED = '2026-11-18', THU = '2026-11-19', FRI = '2026-11-20'
const etOpen = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000 + 14 * 3600 + 30 * 60
const et = (hh, mm, ss = 0) => etOpen(FRI) + ((hh - 9) * 60 + (mm - 30)) * 60 + ss
const px = (t, step) => { const o = 50 + ((t / step) % 23) / 4; return { o, h: o + 0.5, l: o - 0.5, c: o + 0.25, v: 1000 + ((t / step) % 97) } }
const rth = (iso, n = 78) => Array.from({ length: n }, (_, i) => { const t = etOpen(iso) + i * 300; return { t, ...px(t, 300) } })
const mins = (iso, n = 390) => Array.from({ length: n }, (_, i) => { const t = etOpen(iso) + i * 60; return { t, ...px(t, 60) } })
const T11 = et(11, 0), T1055 = et(10, 55), T1105 = et(11, 5)
/** The stream's bar of the 11:00 bucket: values no copy holds, so the test sees whose bar the entry keeps. */
const PUSHED = { o: 70, h: 70.6, l: 69.9, c: 70.3, v: 4321 }
/** The device's 5m copy complete through `through`: every closed bucket to 10:55, and (`forming`) the 11:00 one as it stands. */
const copy5 = (through, forming = true) => (forming
  ? { rows: [...rth(THU), ...rth(FRI, 18), { t: T11, o: 60, h: 61, l: 59, c: 60, v: through - T11 }], through, savedAt: through * 1000, formingT: T11 }
  : { rows: [...rth(THU), ...rth(FRI, 18)], through, savedAt: through * 1000 })

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** A store whose device answers `cur.copy` (10 ms a read), at `sec` (unix s). */
function boot(sec, tf = '5') {
  const cur = { copy: null }
  const device = { peek: () => null, read: vi.fn((s, t) => new Promise((res) => setTimeout(() => res(s === 'NEWB' && t === tf ? cur.copy : null), 10))) }
  const io = { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} }
  vi.setSystemTime(sec * 1000)
  const store = createBarStore({ request: vi.fn(() => new Promise(() => {})), device, io, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null })
  const key = keyOf({ sym: 'NEWB', tf })
  return { store, device, cur, key, tf, pf: createPrefetch({ store, tickerMeta: () => {}, extended: () => false }) }
}
/** ...warmed from the device at 11:01:30 ET (the copy a list's warm left, with no forming row: no trade in the bucket yet). */
async function warmed() {
  const b = boot(et(11, 1, 30))
  b.cur.copy = copy5(et(11, 1), false)
  b.pf.deviceWarm('NEWB', '5')
  await vi.advanceTimersByTimeAsync(30)
  expect(b.pf.deviceVerdict('NEWB', '5'), 'NON-VACUITY: the warmed copy paints').toMatchObject({ paints: true })
  return b
}
const lake = (b) => b.store.registry.dispatch(b.key, { type: ACTION.LAKE_HIT, key: b.key, payload: { sym: 'NEWB', bars: [...rth(WED), ...rth(THU)] } })
const saved = (b, bars, savedAt, stamp = true) => b.store.registry.dispatch(b.key, { type: ACTION.IDB_HIT, key: b.key, payload: {
  sym: 'NEWB', bars, ...(stamp ? { cache_key: `b1:NEWB:${b.tf}:rth`, history_rev: 3, series_rev: 9000 } : {}), saved_at: savedAt * 1000 } })
/** The stream delivers the bar of bucket `t` now (a row ahead of the selection rides it: prefetch createNeighborHold `live`).
 *  Its `rev` is the broadcaster's millisecond clock (bar_broadcaster.py): when it was written. */
const push = (b, t, bar = PUSHED) => b.store.registry.dispatch(b.key, { type: ACTION.PUSH_BAR, key: b.key, event: { sym: 'NEWB', t, ...bar, rev: Date.now() } })
/** The press at `sec`: what the switch's prepare reports within 60 ms. */
async function press(b, sec) {
  vi.setSystemTime(sec * 1000)
  b.device.read.mockClear()
  const ctl = new AbortController()
  let out = 'pending'
  b.pf.prepareForDisplay('NEWB', b.tf, { need: 50, showExtended: false, signal: ctl.signal }).then((r) => { out = r })
  await vi.advanceTimersByTimeAsync(60)
  ctl.abort()
  return out
}
const BEHIND = Object.freeze({ urgent: true, behind: true })

describe('a pushed bar over a copy no chart shows: the device copy joins beneath it', () => {
  for (const [name, join, src] of [
    ['LB1 a saved answer', (b) => saved(b, [...rth(WED), ...rth(THU), ...rth(FRI, 6)], et(10, 0)), 'idb'],
    ['LB2 the lake', lake, 'lake'],
  ]) {
    it(`${name} joined the device's rows, then the stream's bar: the device is read once and paints; the pushed bar stays`, async () => {
      const b = await warmed()
      join(b)
      vi.setSystemTime(et(11, 4, 20) * 1000)
      push(b, T11)                                              // the stream's newest word, ten seconds before the press
      const held = b.store.peek(b.key)
      expect(held, 'NON-VACUITY: renamed, the device rows, the pushed bar over them').toMatchObject({ source: src, deviceRows: true, developing: { t: T11, src: DEV_SRC.PUSH } })
      const n = held.bars.length
      b.cur.copy = copy5(et(11, 4))
      expect(await press(b, et(11, 4, 30))).toBe('current')
      const s = b.store.peek(b.key)
      expect(b.pf.deviceVerdict('NEWB', '5')).toMatchObject({ paints: true, held: 'device' })
      expect(s.developing, 'the stream’s bar, never the device’s forming row').toMatchObject({ t: T11, src: DEV_SRC.PUSH, ...PUSHED })
      expect(s.bars.length, 'the joined history stays, and no bucket is added or lost').toBe(n)
      expect(s.bars[0].t).toBe(etOpen(WED))
      expect(s.bars.at(-1)).toMatchObject({ t: T1055, ...px(T1055, 300) })
      expect(b.device.read, 'one read').toHaveBeenCalledTimes(1)
      b.store.dispose()
    })
  }

  it('LB3 rows the stream itself made under its next bar: the plain look asks the device, and its copy joins', async () => {
    const b = boot(et(10, 58))
    push(b, T1055, px(T1055, 300))                              // a row ahead subscribed before any history landed
    vi.setSystemTime(et(11, 2, 10) * 1000)
    push(b, T11)                                                // past the roll: the 10:55 bar closes, the stream's 11:00 bar
    const held = b.store.peek(b.key)
    expect(held.bars.map((r) => r.t), 'NON-VACUITY: one closed row, the stream’s').toEqual([T1055])
    expect(held.developing).toMatchObject({ t: T11, src: DEV_SRC.PUSH })
    vi.setSystemTime(et(11, 2, 30) * 1000)
    b.cur.copy = copy5(et(11, 2))
    const read = b.store.persist.refreshDevice(b.key, { urgent: true })   // (the switch's own look: `_deviceMay` lets it ask)
    await vi.advanceTimersByTimeAsync(30)
    expect(await read, 'the copy moved the entry').toBe(true)
    expect(b.device.read).toHaveBeenCalledTimes(1)
    const s = b.store.peek(b.key)
    expect(s.source).toBe('device')
    expect(s.bars.length).toBe(78 + 18)
    expect(s.developing).toMatchObject({ t: T11, src: DEV_SRC.PUSH, ...PUSHED })
    expect(b.pf.peekDisplayable('NEWB', '5', { showExtended: false })).toBe(true)
    b.store.dispose()
  })

  it('LB4 1m: a copy with no forming row, complete to the pushed minute, joins a pack copy under the pushed bar', async () => {
    const b = boot(et(11, 4, 30), '1')
    const T1104 = et(11, 4)
    saved(b, [...mins(THU), ...mins(FRI, 60)], et(10, 30), false)     // the pack's rows: no stamp, through 10:29
    push(b, T1104)
    expect(b.store.peek(b.key), 'NON-VACUITY').toMatchObject({ source: 'idb', developing: { t: T1104, src: DEV_SRC.PUSH } })
    b.cur.copy = { rows: [...mins(THU), ...mins(FRI, 94)], through: T1104, savedAt: T1104 * 1000 }   // closed through 11:03
    const read = b.store.persist.refreshDevice(b.key, { urgent: true })
    await vi.advanceTimersByTimeAsync(30)
    expect(await read, 'the copy moved the entry').toBe(true)
    const s = b.store.peek(b.key)
    expect(s.source).toBe('device')
    expect(s.bars.at(-1).t).toBe(et(11, 3))
    expect(s.bars.length).toBe(390 + 94)
    expect(s.developing).toMatchObject({ t: T1104, src: DEV_SRC.PUSH, ...PUSHED })
    expect(b.pf.peekDisplayable('NEWB', '1', { showExtended: false })).toBe(true)
    b.store.dispose()
  })
})

describe('...and every case that must still refuse leaves the entry as it was', () => {
  /** The device's rows a saved answer joined, under the stream's bar of bucket `t`, written at `at` (unix s). */
  async function held(t = T11, at = et(11, 4, 20)) {
    const b = await warmed()
    saved(b, [...rth(WED), ...rth(THU), ...rth(FRI, 6)], et(10, 0))
    vi.setSystemTime(at * 1000)
    push(b, t)
    return b
  }

  it('LR1 the device is short of the pushed bucket (the roll): refused', async () => {
    const b = await held(T1105, et(11, 5, 2))                    // 11:05:02: the stream opened the next bucket
    const before = b.store.peek(b.key)
    expect(before.developing).toMatchObject({ t: T1105, src: DEV_SRC.PUSH })
    b.cur.copy = copy5(et(11, 4))                                // the device: 11:00 still forming, the 11:04 minute not in
    expect(await press(b, et(11, 5, 3))).toBe('pending')
    expect(b.device.read, 'NON-VACUITY: the device was asked').toHaveBeenCalled()
    expect(b.store.peek(b.key)).toBe(before)
    b.store.dispose()
  })

  it('LR1b 1m at the roll: the minute before the pushed one is not in the device yet: refused', async () => {
    const b = boot(et(11, 5, 3), '1')
    saved(b, [...mins(THU), ...mins(FRI, 60)], et(10, 30), false)
    push(b, T1105)                                               // the stream opened 11:05
    const before = b.store.peek(b.key)
    b.cur.copy = { rows: [...mins(THU), ...mins(FRI, 94)], through: et(11, 4), savedAt: et(11, 4) * 1000 }   // closed through 11:03 only
    const read = b.store.persist.refreshDevice(b.key, { urgent: true })
    await vi.advanceTimersByTimeAsync(30)
    expect(await read).toBe(false)
    expect(b.device.read, 'NON-VACUITY: the device was asked').toHaveBeenCalled()
    expect(b.store.peek(b.key)).toBe(before)
    b.store.dispose()
  })

  it('LR2 the device holds the pushed bucket CLOSED, or a later one: the stream’s bar is behind, refused', async () => {
    for (const forming of [false, true]) {
      const b = await held(T11, et(11, 5, 35))                   // (the stream's last word for 11:00 came late, after the roll)
      const before = b.store.peek(b.key)
      // 11:05:40, no trade since the roll: the device closed 11:00 (and, `forming`, already forms 11:05)
      const closed = [...rth(THU), ...rth(FRI, 19)]
      b.cur.copy = forming
        ? { rows: [...closed, { t: T1105, o: 60, h: 61, l: 59, c: 60, v: 5 }], through: et(11, 5) + 30, savedAt: (et(11, 5) + 30) * 1000, formingT: T1105 }
        : { rows: closed, through: et(11, 5), savedAt: et(11, 5) * 1000 }
      expect([forming, await press(b, et(11, 5, 40))]).toEqual([forming, 'pending'])
      expect(b.device.read, 'NON-VACUITY: the device was asked').toHaveBeenCalled()
      expect(b.store.peek(b.key)).toBe(before)
      b.store.dispose()
    }
  })

  it('LR3 a bar a TICK opened is not the server’s bar: not asked, and refused when vouched', async () => {
    // (unstamped rows: the plain look would ask for a claimless copy, and must not for one under a tick's open)
    const a = boot(et(11, 2, 30))
    saved(a, [...rth(THU), ...rth(FRI, 6)], et(10, 0), false)
    a.store.registry.dispatch(a.key, { type: ACTION.TICK_FALLBACK, key: a.key, event: { sym: 'NEWB', price: 70.3, ts: (T11 + 60) * 1000 } })
    const was = a.store.peek(a.key)
    expect(was.developing, 'NON-VACUITY: a tick-opened bar over the rows').toMatchObject({ t: T11, src: DEV_SRC.TICK })
    a.cur.copy = copy5(et(11, 2))
    expect(await a.store.persist.refreshDevice(a.key, { urgent: true })).toBe(false)
    await vi.advanceTimersByTimeAsync(30)
    expect(a.device.read).not.toHaveBeenCalled()
    expect(a.store.peek(a.key)).toBe(was)
    a.store.dispose()
    // (a stamped saved answer: the switch's vouched read goes, and the copy is refused)
    const b = boot(et(11, 2, 30))
    saved(b, [...rth(THU), ...rth(FRI, 6)], et(10, 0))
    b.store.registry.dispatch(b.key, { type: ACTION.TICK_FALLBACK, key: b.key, event: { sym: 'NEWB', price: 70.3, ts: (T11 + 60) * 1000 } })
    const before = b.store.peek(b.key)
    expect(before.developing).toMatchObject({ t: T11, src: DEV_SRC.TICK })
    b.cur.copy = copy5(et(11, 2))
    const read = b.store.persist.refreshDevice(b.key, BEHIND)
    await vi.advanceTimersByTimeAsync(30)
    expect(await read).toBe(false)
    expect(b.device.read, 'NON-VACUITY: the vouched read went').toHaveBeenCalled()
    expect(b.store.peek(b.key)).toBe(before)
    b.store.dispose()
  })

  it('LR4 a chart a member sees shows the key: nothing joins under its pushed bar', async () => {
    // (unstamped rows under a pushed bar: asked and joined when unseen, LB3; seen, not even asked)
    const a = boot(et(11, 2, 30))
    saved(a, [...rth(THU), ...rth(FRI, 6)], et(10, 0), false)
    push(a, T11)
    const off = a.store.subscribe(a.key, () => {})
    const was = a.store.peek(a.key)
    a.cur.copy = copy5(et(11, 2))
    expect(await a.store.persist.refreshDevice(a.key, { urgent: true })).toBe(false)
    await vi.advanceTimersByTimeAsync(30)
    expect(a.device.read).not.toHaveBeenCalled()
    expect(a.store.peek(a.key).bars).toBe(was.bars)
    off()
    a.store.dispose()
    // ...and a chart that subscribes while the read is out keeps its first paint
    const b = boot(et(11, 2, 30))
    saved(b, [...rth(THU), ...rth(FRI, 6)], et(10, 0), false)
    push(b, T11)
    b.cur.copy = copy5(et(11, 2))
    const read = b.store.persist.refreshDevice(b.key, { urgent: true })
    await Promise.resolve()
    await Promise.resolve()
    expect(b.device.read, 'NON-VACUITY: the read left while no chart showed the key').toHaveBeenCalled()
    const offB = b.store.subscribe(b.key, () => {})
    await vi.advanceTimersByTimeAsync(30)
    expect(await read).toBe(false)
    expect(b.store.peek(b.key).source).toBe('idb')
    expect(b.store.peek(b.key).bars.at(-1).t).toBe(et(9, 55))
    offB()
    b.store.dispose()
  })

  it('LR5 a device copy that is not fresh never joins', async () => {
    const b = await held()
    const before = b.store.peek(b.key)
    b.cur.copy = copy5(et(11, 1))                                // complete to 11:01, read at 11:04:30: over two minutes old
    expect(await press(b, et(11, 4, 30))).toBe('pending')
    expect(b.device.read, 'NON-VACUITY: the device was asked').toHaveBeenCalled()
    expect(b.store.peek(b.key)).toBe(before)
    b.store.dispose()
  })

  it('LR6 a daily key: a pushed bar over saved rows shuts the device out as before', async () => {
    const b = boot(et(11, 2, 30), 'D')
    const day = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000
    const d = (iso) => ({ t: day(iso), ...px(day(iso), 86400) })
    saved(b, [d(WED), d(THU)], et(9, 0), false)
    push(b, day(FRI))
    const before = b.store.peek(b.key)
    expect(before.developing, 'NON-VACUITY: a pushed daily bar over the rows').toMatchObject({ t: day(FRI), src: DEV_SRC.PUSH })
    b.cur.copy = { rows: [d(WED), d(THU), d(FRI)], through: et(11, 2), savedAt: et(11, 2) * 1000, formingT: day(FRI) }
    expect(await b.store.persist.refreshDevice(b.key, { urgent: true })).toBe(false)
    await vi.advanceTimersByTimeAsync(30)
    expect(b.device.read).not.toHaveBeenCalled()
    expect(b.store.peek(b.key)).toBe(before)
    b.store.dispose()
  })

  it('LR7 a stamped entry with no closed row under the pushed bar: the vouched read is refused, as before', async () => {
    const b = boot(et(11, 2, 30))
    saved(b, [{ t: T11, o: 60, h: 61, l: 59, c: 60, v: 5 }], et(11, 1))     // a save that held only its forming bar
    push(b, T11)                                                 // ...which the stream then made its own
    const before = b.store.peek(b.key)
    expect(before, 'NON-VACUITY: stamped, no closed row, the pushed bar').toMatchObject({ cacheKey: 'b1:NEWB:5:rth', developing: { t: T11, src: DEV_SRC.PUSH } })
    expect(before.bars.length).toBe(0)
    b.cur.copy = copy5(et(11, 2))
    const read = b.store.persist.refreshDevice(b.key, BEHIND)
    await vi.advanceTimersByTimeAsync(30)
    expect(await read).toBe(false)
    expect(b.device.read, 'NON-VACUITY: the vouched read went').toHaveBeenCalled()
    expect(b.store.peek(b.key)).toBe(before)
    b.store.dispose()
  })

  it('LR8 a pushed bar the stream left behind (older than the device copy is complete to): refused', async () => {
    const b = await held(T11, et(11, 1, 40))                     // the row rode the stream at 11:01:40, and no longer does
    const before = b.store.peek(b.key)
    b.cur.copy = copy5(et(11, 4))                                // the device: complete to 11:04, its forming row newer than that bar
    expect(await press(b, et(11, 4, 30))).toBe('pending')
    expect(b.device.read, 'NON-VACUITY: the device was asked').toHaveBeenCalled()
    expect(b.store.peek(b.key)).toBe(before)
    // ...and a `rev` that is not a time never passes
    const c = await warmed()
    saved(c, [...rth(WED), ...rth(THU), ...rth(FRI, 6)], et(10, 0))
    vi.setSystemTime(et(11, 4, 20) * 1000)
    c.store.registry.dispatch(c.key, { type: ACTION.PUSH_BAR, key: c.key, event: { sym: 'NEWB', t: T11, ...PUSHED, rev: 10000 } })
    const was = c.store.peek(c.key)
    expect(was.developing, 'NON-VACUITY').toMatchObject({ t: T11, src: DEV_SRC.PUSH })
    c.cur.copy = copy5(et(11, 4))
    expect(await press(c, et(11, 4, 30))).toBe('pending')
    expect(c.store.peek(c.key)).toBe(was)
    b.store.dispose()
    c.store.dispose()
  })

  it('LR9 a forming bar a SAVE left, written after the device copy is complete to, is not the stream’s: refused', async () => {
    const b = await warmed()
    vi.setSystemTime(et(11, 4, 25) * 1000)
    // (a save of 11:04:20 whose series was last written then: its forming bar's `rev` is as recent as any pushed bar's)
    b.store.registry.dispatch(b.key, { type: ACTION.IDB_HIT, key: b.key, payload: { sym: 'NEWB',
      bars: [...rth(WED), ...rth(THU), ...rth(FRI, 18), { t: T11, o: 60, h: 64, l: 59, c: 63, v: 12000 }],
      cache_key: 'b1:NEWB:5:rth', history_rev: 3, series_rev: et(11, 4, 20) * 1000, saved_at: et(11, 4, 20) * 1000 } })
    const before = b.store.peek(b.key)
    expect(before, 'NON-VACUITY: the save’s own forming bar over the device rows').toMatchObject({ source: 'idb', deviceRows: true, developing: { t: T11, src: DEV_SRC.LOCAL, v: 12000 } })
    expect(before.developing.rev, 'NON-VACUITY: a rev past the device stamp').toBeGreaterThanOrEqual(et(11, 4) * 1000)
    b.cur.copy = copy5(et(11, 4))
    expect(await press(b, et(11, 4, 30))).toBe('pending')
    expect(b.device.read, 'NON-VACUITY: the device was asked').toHaveBeenCalled()
    expect(b.store.peek(b.key)).toBe(before)
    b.store.dispose()
  })
})
