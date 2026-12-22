// A PUSHED BAR THE STREAM LEFT BEHIND NEVER BEATS THE DEVICE'S ROW OF ITS BUCKET (2026-12-21, review of #5761). A row ahead
// of the selection rides the push stream for a while, then the selection moves on and no more frames come. Its last
// pushed bar stayed the entry's forming bar and nothing judged its age again:
//   * the device's newer forming row of that bucket was discarded for it (reducer `_applyLocal`: a live bar is never
//     dropped), and the paint rule reads only the device's stamp, so the chart drew a forming bar minutes old (60m: most
//     of an hour);
//   * past the roll it was closed INTO the rows with its millisecond `rev`, where it beat the device's complete row of the
//     bucket (`_wins`: the copy's rows carry none): a closed bar built from part of its bucket.
// The rule (reducer `_pushedBehind`): a pushed forming bar written BEFORE the moment the landing device copy is complete to
// yields to that copy's row of its bucket. Through the real store (registry + reducer + persist) and the real prefetch, a
// fake device source, a server that never answers. Fri 2026-11-20, 5m.
//   SP1 (red first) a device-owned entry, a bar pushed at 11:02:20, the stream gone: at 11:04:40 the forming bar is the
//       device's row (complete to 11:04), and it paints
//   SP2 (red first) ...and past the roll the closed 11:00 bar is the device's complete row, with or without the
//       forward-move in between
//   SP3 (red first) the entry that held ONLY the pushed bar (persist `_liveStub`): seeded beneath a bar already behind,
//       the forming bar is the device's; seeded beneath a current one, the closed bar past the roll is the device's
// ...and the rows such a bar became before the device's copy came (reducer `_withoutLiveBehind`):
//   SP4 (red first) a pushed bar the stream itself closed by opening the next bucket, with no final (a `push` row): the
//       device's complete row of the bucket replaces it
//   SP5 (red first) a bar a TICK opened and the next tick closed (a `tick` row, a flat open): the same
// CONTROLS (the stream's bar stands, as before):
//   SC1 a bar pushed AFTER the moment the copy is complete to stays the forming bar, and the stream's own final closes it
//   SC2 a copy that holds no row of the pushed bar's bucket takes nothing away
//   SC3 a copy with no stamp judges nothing (the reducer alone)
//   SC4 a `push` row written AFTER the moment the copy is complete to (a late frame of the closed bucket) stays
//   SC5 the stream's FINAL of a bucket stays over the device's closed row of it
//   SC6 a `push` row of a bucket the copy holds no closed row of stays, though the copy spans it
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf, ACTION, DEV_SRC } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const THU = '2026-11-19', FRI = '2026-11-20'
const etOpen = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000 + 14 * 3600 + 30 * 60
const et = (hh, mm, ss = 0) => etOpen(FRI) + ((hh - 9) * 60 + (mm - 30)) * 60 + ss
const px = (t) => { const o = 50 + ((t / 300) % 23) / 4; return { o, h: o + 0.5, l: o - 0.5, c: o + 0.25, v: 1000 + ((t / 300) % 97) } }
const rth = (iso, n = 78) => Array.from({ length: n }, (_, i) => { const t = etOpen(iso) + i * 300; return { t, ...px(t) } })
const T11 = et(11, 0), T1105 = et(11, 5)
/** The stream's bar of the 11:00 bucket: values no copy holds, so the test sees whose bar the entry keeps. */
const PUSHED = { o: 70, h: 70.6, l: 69.9, c: 70.3, v: 4321 }
/** The device's forming row of 11:00 as it stands at `through` (its volume says when). */
const forming = (through) => ({ t: T11, o: 60, h: 61, l: 59, c: 60, v: through - T11 })
/** The device's copy complete through `through`: closed to 10:55 and (`form`) 11:00 as it stands. */
const copy = (through, form = true) => ({ rows: [...rth(THU), ...rth(FRI, 18), ...(form ? [forming(through)] : [])], through, savedAt: through * 1000, ...(form ? { formingT: T11 } : {}) })
/** ...past the roll: 11:00 closed and complete, 11:05 forming. */
const rolled = (through) => ({ rows: [...rth(THU), ...rth(FRI, 19), { t: T1105, o: 61, h: 62, l: 60, c: 61, v: 77 }], through, savedAt: through * 1000, formingT: T1105 })

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function boot(sec) {
  const cur = { copy: null }
  const device = { peek: () => null, read: vi.fn((s, t) => new Promise((res) => setTimeout(() => res(s === 'NEWB' && t === '5' ? cur.copy : null), 10))) }
  const io = { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} }
  vi.setSystemTime(sec * 1000)
  const store = createBarStore({ request: vi.fn(() => new Promise(() => {})), device, io, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null })
  const key = keyOf({ sym: 'NEWB', tf: '5' })
  return { store, device, cur, key, pf: createPrefetch({ store, tickerMeta: () => {}, extended: () => false }) }
}
/** A key the device seeded at 11:01:30 (a list's warm; no trade in the 11:00 bucket yet). */
async function warmed() {
  const b = boot(et(11, 1, 30))
  b.cur.copy = copy(et(11, 1), false)
  b.pf.deviceWarm('NEWB', '5')
  await vi.advanceTimersByTimeAsync(30)
  expect(b.store.peek(b.key), 'NON-VACUITY: the device owns the entry').toMatchObject({ source: 'device', deviceRows: true })
  return b
}
/** The stream delivers the bar of bucket `t` at `at` (unix s): its `rev` is the broadcaster's millisecond clock. */
const pushAt = (b, at, t = T11, bar = PUSHED) => {
  vi.setSystemTime(at * 1000)
  b.store.registry.dispatch(b.key, { type: ACTION.PUSH_BAR, key: b.key, event: { sym: 'NEWB', t, ...bar, rev: at * 1000 } })
}
/** The switch's own look at `sec`, the device holding `c`: its read lands and the entry is read. */
async function look(b, sec, c) {
  vi.setSystemTime(sec * 1000)
  b.cur.copy = c
  const read = b.store.persist.refreshDevice(b.key, { urgent: true })
  await vi.advanceTimersByTimeAsync(30)
  await read
  return b.store.peek(b.key)
}
const row = (s, t) => s.bars.find((r) => r.t === t)

describe('a pushed bar the stream left behind yields to the device’s row of its bucket', () => {
  it('SP1 the same bucket, minutes later: the forming bar is the device’s row, and it paints', async () => {
    const b = await warmed()
    pushAt(b, et(11, 2, 20))                                   // the row rides the stream; then the selection moves on
    expect(b.store.peek(b.key).developing, 'NON-VACUITY: the pushed bar over the device rows').toMatchObject({ t: T11, src: DEV_SRC.PUSH, ...PUSHED })
    const s = await look(b, et(11, 4, 40), copy(et(11, 4)))    // 2 m 20 s on: the device is complete to 11:04
    expect(s.developing).toMatchObject({ ...forming(et(11, 4)), src: DEV_SRC.LOCAL })
    expect(b.pf.deviceVerdict('NEWB', '5')).toMatchObject({ paints: true, held: 'device' })
    expect(b.pf.peekDisplayable('NEWB', '5', { showExtended: false })).toBe(true)
    b.store.dispose()
  })

  for (const between of [true, false]) {
    it(`SP2 past the roll${between ? ', after a forward-move in the bucket' : ', with no look in between'}: the closed 11:00 bar is the device’s complete row`, async () => {
      const b = await warmed()
      pushAt(b, et(11, 2, 20))
      if (between) await look(b, et(11, 4, 40), copy(et(11, 4)))
      const s = await look(b, et(11, 6, 30), rolled(et(11, 6)))
      expect(row(s, T11), 'the device’s complete bucket, never the stream’s partial one').toMatchObject({ t: T11, ...px(T11) })
      expect(s.developing).toMatchObject({ t: T1105, v: 77, src: DEV_SRC.LOCAL })
      expect(s.bars.length).toBe(78 + 19)
      expect(b.pf.peekDisplayable('NEWB', '5', { showExtended: false })).toBe(true)
      b.store.dispose()
    })
  }

  it('SP3 the entry that held only the pushed bar: seeded beneath one already behind, the forming bar is the device’s', async () => {
    const b = boot(et(11, 2, 20))
    b.store.registry.acquire(b.key)
    pushAt(b, et(11, 2, 20))                                   // a key subscribed before any history: only the stream's bar
    expect(b.store.peek(b.key), 'NON-VACUITY: the live stub').toMatchObject({ developing: { t: T11, src: DEV_SRC.PUSH } })
    expect(b.store.peek(b.key).bars.length).toBe(0)
    const s = await look(b, et(11, 4, 40), copy(et(11, 4)))    // the stream left at 11:02:20; the device seeds at 11:04:40
    expect(s.source).toBe('device')
    expect(s.developing).toMatchObject({ ...forming(et(11, 4)), src: DEV_SRC.LOCAL })
    b.store.dispose()
  })

  it('SP3b ...seeded beneath a current one, then the stream leaves: past the roll the closed bar is the device’s', async () => {
    const b = boot(et(11, 4, 20))
    b.store.registry.acquire(b.key)
    pushAt(b, et(11, 4, 20))
    const seeded = await look(b, et(11, 4, 30), copy(et(11, 4)))
    expect(seeded, 'NON-VACUITY: seeded beneath the current pushed bar, which stays').toMatchObject({ source: 'device', developing: { t: T11, src: DEV_SRC.PUSH, ...PUSHED } })
    const s = await look(b, et(11, 6, 30), rolled(et(11, 6)))
    expect(row(s, T11)).toMatchObject({ t: T11, ...px(T11) })
    expect(s.developing).toMatchObject({ t: T1105, src: DEV_SRC.LOCAL })
    b.store.dispose()
  })
})

describe('a closed row the stream or a tick left behind yields to the device’s closed row of its bucket', () => {
  it('SP4 a pushed bar the stream closed by opening the next bucket (no final): the device’s complete row replaces it', async () => {
    const b = await warmed()
    pushAt(b, et(11, 2, 20))
    pushAt(b, et(11, 5, 2), T1105, { o: 71, h: 71.1, l: 70.9, c: 71, v: 12 })   // the stream moves on: 11:00 closes as it last stood
    expect(row(b.store.peek(b.key), T11), 'NON-VACUITY: a `push` row, the partial bucket').toMatchObject({ src: 'push', ...PUSHED })
    const s = await look(b, et(11, 6, 30), rolled(et(11, 6)))
    expect(row(s, T11), 'the device’s complete bucket').toMatchObject({ t: T11, ...px(T11) })
    expect(row(s, T11).src).not.toBe('push')
    expect(s.bars.length).toBe(78 + 19)
    b.store.dispose()
  })

  it('SP5 a bar a tick opened and the next tick closed (a flat open): the device’s complete row replaces it', async () => {
    const b = await warmed()
    vi.setSystemTime(et(11, 2, 20) * 1000)
    b.store.registry.dispatch(b.key, { type: ACTION.TICK_FALLBACK, key: b.key, event: { sym: 'NEWB', price: 55.1, ts: et(11, 2, 20) * 1000 } })
    vi.setSystemTime(et(11, 5, 10) * 1000)
    b.store.registry.dispatch(b.key, { type: ACTION.TICK_FALLBACK, key: b.key, event: { sym: 'NEWB', price: 55.4, ts: et(11, 5, 10) * 1000 } })
    const flat = row(b.store.peek(b.key), T11)
    expect(flat, 'NON-VACUITY: a `tick` row, a flat open').toMatchObject({ src: 'tick', o: 55.1, h: 55.1, l: 55.1, c: 55.1 })
    const s = await look(b, et(11, 6, 30), rolled(et(11, 6)))
    expect(row(s, T11), 'the device’s complete bucket').toMatchObject({ t: T11, ...px(T11) })
    expect(row(s, T11).src).not.toBe('tick')
    b.store.dispose()
  })
})

describe('...and the stream’s bar stands wherever it is the newer word', () => {
  it('SC1 a bar pushed after the moment the copy is complete to stays the forming bar; the stream’s final closes it', async () => {
    const b = await warmed()
    pushAt(b, et(11, 4, 20))                                   // written 20 s after the minute the device is complete to
    const s = await look(b, et(11, 4, 40), copy(et(11, 4)))
    expect(s.developing, 'the stream’s bar, never the device’s older forming row').toMatchObject({ t: T11, src: DEV_SRC.PUSH, ...PUSHED })
    // the stream stays on: it closes 11:00 itself (a final) and opens 11:05, before the device's minute lands
    const FINAL = { o: 70, h: 71, l: 69.5, c: 70.9, v: 9000 }
    vi.setSystemTime(et(11, 5, 1) * 1000)
    b.store.registry.dispatch(b.key, { type: ACTION.PUSH_FINAL, key: b.key, event: { sym: 'NEWB', t: T11, ...FINAL, rev: et(11, 5, 1) * 1000, final: true } })
    pushAt(b, et(11, 5, 2), T1105, { o: 71, h: 71.1, l: 70.9, c: 71, v: 12 })
    const after = await look(b, et(11, 5, 8), copy(et(11, 5)))  // the device: 11:00 still its forming row, complete to 11:05
    expect(row(after, T11), 'the stream’s final is the closed bar').toMatchObject({ t: T11, ...FINAL })
    expect(after.developing).toMatchObject({ t: T1105, src: DEV_SRC.PUSH })
    b.store.dispose()
  })

  it('SC2 a copy that holds no row of the pushed bar’s bucket takes nothing away', async () => {
    const b = await warmed()
    pushAt(b, et(11, 2, 20))
    const s = await look(b, et(11, 4, 40), copy(et(11, 4), false))   // complete to 11:04, and no 11:00 row (its minute not in the copy)
    expect(s.developing).toMatchObject({ t: T11, src: DEV_SRC.PUSH, ...PUSHED })
    b.store.dispose()
  })

  it('SC4 a `push` row written after the moment the copy is complete to stays', async () => {
    const b = await warmed()
    pushAt(b, et(11, 2, 20))
    pushAt(b, et(11, 5, 2), T1105, { o: 71, h: 71.1, l: 70.9, c: 71, v: 12 })
    const LATE = { o: 70, h: 71.2, l: 69.4, c: 70.8, v: 9100 }
    pushAt(b, et(11, 6, 10), T11, LATE)                           // a late frame of the closed 11:00 bucket, after the device's 11:06 stamp
    expect(row(b.store.peek(b.key), T11), 'NON-VACUITY: the late frame is the held row').toMatchObject({ src: 'push', ...LATE })
    const s = await look(b, et(11, 6, 30), rolled(et(11, 6)))
    expect(row(s, T11)).toMatchObject({ t: T11, src: 'push', ...LATE })
    b.store.dispose()
  })

  it('SC5 the stream’s final of a bucket stays over the device’s closed row of it', async () => {
    const b = await warmed()
    pushAt(b, et(11, 2, 20))
    const FINAL = { o: 70, h: 71, l: 69.5, c: 70.9, v: 9000 }
    vi.setSystemTime(et(11, 5, 1) * 1000)
    b.store.registry.dispatch(b.key, { type: ACTION.PUSH_FINAL, key: b.key, event: { sym: 'NEWB', t: T11, ...FINAL, rev: et(11, 5, 1) * 1000, final: true } })
    expect(row(b.store.peek(b.key), T11), 'NON-VACUITY: the final is the held row').toMatchObject({ src: 'final', ...FINAL })
    const s = await look(b, et(11, 6, 30), rolled(et(11, 6)))
    expect(row(s, T11)).toMatchObject({ t: T11, src: 'final', ...FINAL })
    b.store.dispose()
  })

  it('SC6 a `push` row of a bucket the copy does not hold closed stays', async () => {
    const b = await warmed()
    pushAt(b, et(11, 2, 20))
    pushAt(b, et(11, 5, 2), T1105, { o: 71, h: 71.1, l: 70.9, c: 71, v: 12 })
    // the device: complete to 11:06, 11:05 forming, and no row of 11:00 at all (its minutes are not in the copy)
    const c = { rows: [...rth(THU), ...rth(FRI, 18), { t: T1105, o: 61, h: 62, l: 60, c: 61, v: 77 }], through: et(11, 6), savedAt: et(11, 6) * 1000, formingT: T1105 }
    const s = await look(b, et(11, 6, 30), c)
    expect(s.deviceThrough, 'NON-VACUITY: the copy landed').toBe(et(11, 6))
    expect(row(s, T11)).toMatchObject({ t: T11, src: 'push', ...PUSHED })
    b.store.dispose()
  })

  it('SC3 a copy with no stamp judges nothing', async () => {
    const b = await warmed()
    pushAt(b, et(11, 2, 20))
    const before = b.store.peek(b.key)
    vi.setSystemTime(et(11, 4, 40) * 1000)
    const c = copy(et(11, 4))
    b.store.registry.dispatch(b.key, { type: ACTION.DEVICE_HIT, key: b.key, gen: before.gen, payload: { sym: 'NEWB', bars: c.rows, forming_t: T11 } })
    expect(b.store.peek(b.key).developing).toMatchObject({ t: T11, src: DEV_SRC.PUSH, ...PUSHED })
    b.store.dispose()
  })
})
