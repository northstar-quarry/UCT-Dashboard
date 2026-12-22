// THE DEVICE'S FORMING ROW IS NEVER LOST TO A FLAT TICK BAR OF ITS OWN BUCKET (2026-12-21, review of #5697).
// #5697 lets a device copy seed beneath an entry that holds only a LIVE forming bar (persist `_liveStub`, the reducer's
// `liveOnly`). When that live bar is one a TICK opened, it is flat at the first price this page happened to see
// (o = h = l = c: lib/liveBarMerge `provisionalOpen`, I6: none of its O/H/L may lock). Where the device copy's own last
// row is the SAME bucket in progress (`forming_t`: the open, the high and the low of the bucket so far, the server's own
// minutes), the reducer kept the tick's bar and dropped the device's row (`devIn.t === dev.t`): the first frame drew the
// whole chart from the device with a FLAT candle for the forming bucket, and the server's answer then filled it in. A
// wrong bar painted. The same two writers in the other order (the copy first, the tick after: applyTick folds the
// price into the device's bar) never did that.
// Through the real store (registry + reducer + persist) and the real prefetch facade, Mon 2026-12-21 10:07 ET:
//   FT1 (red first) a 5m / 60m key holding only a tick-opened bar of the device's forming bucket: the forming bar after
//       the copy lands is the DEVICE'S row (its open, high, low, volume) carrying the live close; never flat
//   FT2 (red first) the ticks' own extremes widen it (a print above the device's high, one below its low): union
//   FT3 (red first) both orders reach the same bar (tick then copy == copy then tick)
//   FT4 a PUSHED bar of that bucket, newer than the device's last minute, is not a tick's: this rule leaves it alone
//       (a pushed bar OLDER than the device's row is another rule's question, not judged here)
//   FT5 a tick-opened bar of a LATER bucket than the copy's forming row stays as it is (nothing of the device's to merge)
//   FT6 (red first) the roll: the device's rows, a tick opening the next bucket, then the device's newer copy of it
//   FT7 a live gap that tick opened over is settled by the copy that brings the missing bucket, as it was
//       when the bar stayed the tick's (the merged bar is the device's: the gap rule must still be asked)
//   FT8 (red first) a tick-opened bar alone whose bucket the device's copy holds CLOSED: the device's complete candle
//       stands (the flat bar was settled into the rows, where a tick row outranks a copy's, and replaced it)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf, ACTION, DEV_SRC } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const OPEN = Date.UTC(2026, 11, 21, 14, 30) / 1000         // Mon 2026-12-21 09:30 ET
const NOW_S = OPEN + 37 * 60                               // 10:07 ET
const THROUGH = NOW_S                                      // the device applied the feed's minutes to 10:07
const FRI = OPEN - 3 * 86400                               // Fri 2026-12-18 09:30 ET
const THU = FRI - 86400
const px = (i) => ({ o: 50 + i / 10, h: 50.5 + i / 10, l: 49.5 + i / 10, c: 50.2 + i / 10, v: 1000 + i })
const hours = (open, n = 7) => Array.from({ length: n }, (_, i) => ({ t: open + i * 3600, ...px(i) }))
const fives = (open, n = 78) => Array.from({ length: n }, (_, i) => ({ t: open + i * 300, ...px(i % 20) }))
// the bucket in progress as the device holds it at 10:07: opened 52, traded 51.8 .. 52.6, last 52.2
const FORMING = { o: 52, h: 52.6, l: 51.8, c: 52.2, v: 900 }
const T5 = OPEN + 35 * 60                                  // 5m: the 10:05 bucket
const T60 = OPEN                                           // 60m (session grid): the 09:30 bucket, ends 10:30
const ROWS = {
  5: [...fives(THU), ...fives(FRI), ...fives(OPEN, 7), { t: T5, ...FORMING }],
  60: [...hours(THU), ...hours(FRI), { t: T60, ...FORMING }],
}
const FORMING_T = { 5: T5, 60: T60 }

function fakeDevice(forming = FORMING_T) {
  const of = (rows, tf) => ({ rows, n: rows.length, through: THROUGH, savedAt: THROUGH * 1000, lastT: rows[rows.length - 1].t,
    ...(forming[tf] != null ? { formingT: forming[tf] } : null) })
  const hit = (s, t) => (s === 'FTK' && ROWS[t] ? of(ROWS[t], t) : null)
  return { peek: vi.fn(() => null), read: vi.fn(async (s, t) => hit(s, t)) }
}

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW_S * 1000) })
afterEach(() => { vi.useRealTimers() })

function boot(device = fakeDevice()) {
  const request = vi.fn(() => new Promise(() => {}))        // the server never answers: the device copy decides
  const store = createBarStore({
    request, device, io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
    history: null,
  })
  return { store, pf: createPrefetch({ store, tickerMeta: () => {}, extended: () => false }) }
}
const tick = (store, key, price, atSec) => store.registry.dispatch(key, { type: ACTION.TICK_FALLBACK, key, event: { sym: 'FTK', price, ts: atSec * 1000 } })
const ohlcv = (d) => d && ({ t: d.t, o: d.o, h: d.h, l: d.l, c: d.c, v: d.v })

describe('the device\'s forming row is never lost to a flat tick bar of its own bucket', () => {
  it('FT1 a tick-opened bar alone in the device\'s forming bucket: the device\'s open / high / low stand, the live close on top', async () => {
    for (const tf of ['5', '60']) {
      const { store, pf } = boot()
      const key = keyOf({ sym: 'FTK', tf })
      store.registry.acquire(key)
      tick(store, key, 52.31, NOW_S - 30)                      // 10:06:30: the first price this page saw
      const flat = store.peek(key).developing
      expect([tf, ohlcv(flat)]).toEqual([tf, { t: FORMING_T[tf], o: 52.31, h: 52.31, l: 52.31, c: 52.31, v: 0 }])
      expect(flat.src).toBe(DEV_SRC.TICK)
      await store.persist.refreshDevice(key, { urgent: true })
      const s = store.peek(key)
      expect([tf, s.source]).toEqual([tf, 'device'])
      expect(s.bars.map((b) => b.t)).toEqual(ROWS[tf].slice(0, -1).map((b) => b.t))
      // the device's bucket so far, with the live price as its close: never the flat bar
      expect([tf, ohlcv(s.developing)]).toEqual([tf, { t: FORMING_T[tf], o: 52, h: 52.6, l: 51.8, c: 52.31, v: 900 }])
      expect(s.developing.provisional).toBeUndefined()        // its open is the device's now: it locks (I6)
      expect([tf, pf.peekDisplayable('FTK', tf, { showExtended: false })]).toEqual([tf, true])
      store.dispose()
    }
  })

  it('FT2 the ticks\' own extremes widen the device\'s row: a print above its high and one below its low are kept', async () => {
    const { store } = boot()
    const key = keyOf({ sym: 'FTK', tf: '5' })
    store.registry.acquire(key)
    tick(store, key, 52.9, NOW_S - 40)
    tick(store, key, 51.7, NOW_S - 20)
    expect(ohlcv(store.peek(key).developing)).toEqual({ t: T5, o: 52.9, h: 52.9, l: 51.7, c: 51.7, v: 0 })
    await store.persist.refreshDevice(key, { urgent: true })
    expect(ohlcv(store.peek(key).developing)).toEqual({ t: T5, o: 52, h: 52.9, l: 51.7, c: 51.7, v: 900 })
    store.dispose()
  })

  it('FT3 both orders reach the same forming bar: the tick then the copy, the copy then the tick', async () => {
    const a = boot(), b = boot()
    const key = keyOf({ sym: 'FTK', tf: '5' })
    a.store.registry.acquire(key); b.store.registry.acquire(key)
    tick(a.store, key, 52.31, NOW_S - 30)
    await a.store.persist.refreshDevice(key, { urgent: true })
    await b.store.persist.refreshDevice(key, { urgent: true })
    expect(ohlcv(b.store.peek(key).developing)).toEqual({ t: T5, ...FORMING })
    tick(b.store, key, 52.31, NOW_S - 30)
    const da = a.store.peek(key).developing, db = b.store.peek(key).developing
    expect(ohlcv(da)).toEqual(ohlcv(db))
    expect([da.src, da.ticked]).toEqual([db.src, db.ticked])
    expect(a.store.peek(key).bars.map((r) => r.t)).toEqual(b.store.peek(key).bars.map((r) => r.t))
    a.store.dispose(); b.store.dispose()
  })

  it('FT4 a PUSHED bar of that bucket, newer than the device\'s last minute, is not a tick\'s: this rule leaves it the push\'s', async () => {
    // (the frame's newest trade is 10:07:25, the device's copy complete through 10:07:00: the push is the newer of the two.
    // Which wins when a pushed bar is OLDER than the device's row is another rule's, not judged here: reducer
    // `_pushedBehind`, store.deviceStalePushedBar. That rule reads the frame's `rev`, the broadcaster's millisecond clock
    // (api/services/bar_broadcaster.py), so the frame here carries one: a `rev` that is not a time proves nothing there.)
    const REV = (NOW_S + 30) * 1000
    const { store } = boot()
    const key = keyOf({ sym: 'FTK', tf: '5' })
    store.registry.acquire(key)
    vi.setSystemTime((NOW_S + 30) * 1000)
    store.registry.dispatch(key, { type: ACTION.PUSH_BAR, key, event: { sym: 'FTK', t: T5, o: 52, h: 52.8, l: 51.6, c: 52.4, v: 1500, rev: REV, trade_ts: (NOW_S + 25) * 1000 } })
    expect(store.peek(key).developing?.src, 'NON-VACUITY: the frame was taken').toBe(DEV_SRC.PUSH)
    await store.persist.refreshDevice(key, { urgent: true })
    const s = store.peek(key)
    expect(s.source).toBe('device')
    expect(ohlcv(s.developing)).toEqual({ t: T5, o: 52, h: 52.8, l: 51.6, c: 52.4, v: 1500 })
    expect([s.developing.src, s.developing.rev, s.developing.ticked]).toEqual([DEV_SRC.PUSH, REV, undefined])
    store.dispose()
  })

  it('FT5 a tick-opened bar of a LATER bucket than the copy\'s forming row is left as it is', async () => {
    // the copy is one bucket behind the tick: its last row (10:00, named forming) is not the tick's bucket
    const behind = { 5: OPEN + 30 * 60 }
    const { store } = boot(fakeDevice(behind))
    const rows = ROWS[5]
    ROWS[5] = rows.slice(0, -1)
    try {
      const key = keyOf({ sym: 'FTK', tf: '5' })
      store.registry.acquire(key)
      tick(store, key, 52.31, NOW_S - 30)
      await store.persist.refreshDevice(key, { urgent: true })
      const s = store.peek(key)
      expect(s.source).toBe('device')
      expect(ohlcv(s.developing)).toEqual({ t: T5, o: 52.31, h: 52.31, l: 52.31, c: 52.31, v: 0 })
      expect(s.developing.src).toBe(DEV_SRC.TICK)
    } finally { ROWS[5] = rows }
    store.dispose()
  })

  it('FT6 the roll: a tick opens the next bucket over the device\'s rows, then the device\'s newer copy brings that bucket: its row, the live close', async () => {
    // 10:04: the copy ends on its forming 10:00 row. 10:05:10: a tick opens 10:05, flat. 10:07: the newer copy holds 10:00
    // closed and 10:05 forming.
    const early = [...ROWS[5].slice(0, -2), { t: OPEN + 30 * 60, o: 51.5, h: 51.9, l: 51.4, c: 51.8, v: 700 }]
    let copy = { rows: early, n: early.length, through: NOW_S - 180, savedAt: (NOW_S - 180) * 1000, lastT: OPEN + 30 * 60, formingT: OPEN + 30 * 60 }
    const device = { peek: vi.fn(() => null), read: vi.fn(async (s, t) => (s === 'FTK' && t === '5' ? copy : null)) }
    const { store, pf } = boot(device)
    const key = keyOf({ sym: 'FTK', tf: '5' })
    store.registry.acquire(key)
    vi.setSystemTime((NOW_S - 180) * 1000)
    await store.persist.refreshDevice(key, { urgent: true })
    expect(store.peek(key).developing?.t).toBe(OPEN + 30 * 60)
    vi.setSystemTime((NOW_S - 110) * 1000)
    tick(store, key, 52.05, NOW_S - 110)
    expect(ohlcv(store.peek(key).developing)).toEqual({ t: T5, o: 52.05, h: 52.05, l: 52.05, c: 52.05, v: 0 })
    vi.setSystemTime(NOW_S * 1000)
    copy = { rows: ROWS[5], n: ROWS[5].length, through: THROUGH, savedAt: THROUGH * 1000, lastT: T5, formingT: T5 }
    await store.persist.refreshDevice(key, { urgent: true })
    const s = store.peek(key)
    expect(ohlcv(s.developing)).toEqual({ t: T5, o: 52, h: 52.6, l: 51.8, c: 52.05, v: 900 })
    expect(s.bars.map((b) => b.t)).toEqual(ROWS[5].slice(0, -1).map((b) => b.t))
    expect(pf.peekDisplayable('FTK', '5', { showExtended: false })).toBe(true)
    store.dispose()
  })

  it('FT7 a live gap the tick opened over is settled by the copy that brings the missing bucket, as before the merge', async () => {
    // 10:04: the copy ends on its forming 10:00 row. 10:10:05: a tick opens 10:10 over it, the 10:05 bucket unseen (a live
    // gap). 10:12: the newer copy holds 10:05 closed and 10:10 forming: no gap is left under the bar it joined.
    const T10 = OPEN + 40 * 60, AT = NOW_S + 300
    const early = [...ROWS[5].slice(0, -2), { t: OPEN + 30 * 60, o: 51.5, h: 51.9, l: 51.4, c: 51.8, v: 700 }]
    let copy = { rows: early, n: early.length, through: NOW_S - 180, savedAt: (NOW_S - 180) * 1000, lastT: OPEN + 30 * 60, formingT: OPEN + 30 * 60 }
    const device = { peek: vi.fn(() => null), read: vi.fn(async (s, t) => (s === 'FTK' && t === '5' ? copy : null)) }
    const { store } = boot(device)
    const key = keyOf({ sym: 'FTK', tf: '5' })
    store.registry.acquire(key)
    vi.setSystemTime((NOW_S - 180) * 1000)
    await store.persist.refreshDevice(key, { urgent: true })
    vi.setSystemTime((T10 + 5) * 1000)
    tick(store, key, 52.4, T10 + 5)
    expect(store.peek(key).developing?.t).toBe(T10)
    expect(store.peek(key).liveGapFrom).toBe(T5)
    vi.setSystemTime(AT * 1000)
    const later = [...ROWS[5], { t: T10, o: 52.3, h: 52.7, l: 52.1, c: 52.5, v: 400 }]
    copy = { rows: later, n: later.length, through: AT, savedAt: AT * 1000, lastT: T10, formingT: T10 }
    await store.persist.refreshDevice(key, { urgent: true })
    const s = store.peek(key)
    expect(ohlcv(s.developing)).toEqual({ t: T10, o: 52.3, h: 52.7, l: 52.1, c: 52.4, v: 400 })
    expect(s.bars[s.bars.length - 1].t).toBe(T5)
    expect(s.liveGapFrom).toBe(null)
    store.dispose()
  })

  it('FT8 a tick-opened bar alone whose bucket the device holds CLOSED: the device\'s complete candle stands, never the flat bar', async () => {
    // 10:02: a tick opens the 10:00 bucket, flat; nothing after it. 10:07: the device's copy holds 10:00 closed (every
    // minute of it) and 10:05 forming.
    const T0 = OPEN + 30 * 60
    const { store, pf } = boot()
    const key = keyOf({ sym: 'FTK', tf: '5' })
    store.registry.acquire(key)
    vi.setSystemTime((T0 + 120) * 1000)
    tick(store, key, 50.7, T0 + 120)
    expect(ohlcv(store.peek(key).developing)).toEqual({ t: T0, o: 50.7, h: 50.7, l: 50.7, c: 50.7, v: 0 })
    vi.setSystemTime(NOW_S * 1000)
    await store.persist.refreshDevice(key, { urgent: true })
    const s = store.peek(key)
    expect(s.source).toBe('device')
    expect(s.bars.map((b) => b.t)).toEqual(ROWS[5].slice(0, -1).map((b) => b.t))
    const row = s.bars[s.bars.length - 1]
    expect([ohlcv(row), row.src]).toEqual([{ t: T0, ...px(6) }, 'local'])
    expect([ohlcv(s.developing), s.developing.src, s.developing.ticked]).toEqual([{ t: T5, ...FORMING }, DEV_SRC.LOCAL, undefined])
    expect(pf.peekDisplayable('FTK', '5', { showExtended: false })).toBe(true)
    store.dispose()
  })
})
