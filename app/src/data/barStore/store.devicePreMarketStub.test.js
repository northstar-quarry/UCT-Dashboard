// A LIVE FORMING BAR ALONE NEVER SHUTS THE DEVICE COPY OUT (2026-12-21, the A/B rig's pre-market "stub"). From 04:00 ET on a
// weekday the stream opens a pre-market bucket (push or tick) on keys a chart, a hidden layer or a warm subscribed before any
// history landed. The entry then held ONE forming bar and no closed row, and persist read that bar as a saved copy's
// ("forming"): every device copy offered to the key was refused (`_joinRefused` 'forming'; `_deviceMay` did not even ask
// it), so the switch waited for the server with the whole regular-session chart on the device. Rig rows: 16 charts on
// 2026-12-21 07:00-10:00Z, `{why:'forming', tail:None, dev:09:00Z, last:Fri 20:30Z}`, painted `rest` 1.8-3.8 s late.
// Through the real store (registry + reducer + persist) and the real prefetch facade:
//   PS1 (red first) a 60m key holding only a pushed 04:00 ET forming bar takes the device copy on the switch's own look
//       (`refreshDevice`): the copy's rows are the entry's, the live bar stays the live feed's, and the regular-hours
//       view is displayable without the server
//   PS2 (red first) ...the same for a forming bar a TICK opened, and for a 5m key (shared by both sessions)
//   PS3 a held forming bar a SAVE left (LOCAL, no closed row) still refuses the copy as before ('forming')
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf, ACTION, DEV_SRC } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const PRE = Date.UTC(2026, 11, 21, 9, 0) / 1000            // Mon 2026-12-21 04:00 ET: the pre-market's first bucket
const NOW = (PRE + 24 * 60) * 1000                         // 04:24 ET
const THROUGH = PRE + 24 * 60                              // the device applied the feed's minutes to 04:24
const FRI = Date.UTC(2026, 11, 18, 14, 30) / 1000          // Fri 2026-12-18 09:30 ET
const THU = FRI - 86400
const px = (i) => ({ o: 50 + i / 10, h: 50.5 + i / 10, l: 49.5 + i / 10, c: 50.2 + i / 10, v: 1000 + i })
// the regular session on the 60m session grid: 09:30 ... 15:30 ET (seven buckets a day)
const hours = (open) => Array.from({ length: 7 }, (_, i) => ({ t: open + i * 3600, ...px(i) }))
const fives = (open) => Array.from({ length: 78 }, (_, i) => ({ t: open + i * 300, ...px(i % 20) }))
const ROWS = { 60: [...hours(THU), ...hours(FRI)], 5: [...fives(THU), ...fives(FRI)] }

function fakeDevice() {
  const of = (rows) => ({ rows, n: rows.length, through: THROUGH, savedAt: THROUGH * 1000, lastT: rows[rows.length - 1].t })
  const hit = (s, t) => (s === 'PMS' && ROWS[t] ? of(ROWS[t]) : null)
  return { peek: vi.fn(() => null), read: vi.fn(async (s, t) => hit(s, t)) }
}

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

function boot() {
  const request = vi.fn(() => new Promise(() => {}))        // the server never answers: the device copy decides
  const store = createBarStore({
    request, device: fakeDevice(), io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
    history: null,
  })
  return { store, pf: createPrefetch({ store, tickerMeta: () => {}, extended: () => false }) }
}

/** An entry that holds only the bucket the stream opened at 04:00 ET (`how`: 'push' | 'tick' | 'saved'). */
function stub(store, tf, how) {
  const key = keyOf({ sym: 'PMS', tf })
  store.registry.acquire(key)
  if (how === 'push') store.registry.dispatch(key, { type: ACTION.PUSH_BAR, key, event: { sym: 'PMS', t: PRE, o: 51, h: 51.2, l: 50.9, c: 51.1, v: 300, rev: 1 } })
  else if (how === 'tick') store.registry.dispatch(key, { type: ACTION.TICK_FALLBACK, key, event: { sym: 'PMS', price: 51.1, ts: (PRE + 30) * 1000 } })
  else store.registry.dispatch(key, { type: ACTION.IDB_HIT, key, payload: { bars: [{ t: PRE, o: 51, h: 51.2, l: 50.9, c: 51.1, v: 300 }] } })
  const s = store.peek(key)
  expect(s.bars.length).toBe(0)
  expect(s.developing?.t).toBe(PRE)
  return key
}

describe('a live pre-market forming bar alone never shuts the device copy out', () => {
  it('PS1 60m, a pushed 04:00 bar: the switch\'s look takes the device copy; the live bar stays; the RTH view paints', async () => {
    const { store, pf } = boot()
    const key = stub(store, '60', 'push')
    await store.persist.refreshDevice(key, { urgent: true })
    const s = store.peek(key)
    expect(s.source).toBe('device')
    expect(s.bars.map((b) => b.t)).toEqual(ROWS[60].map((b) => b.t))
    expect(s.developing?.t).toBe(PRE)
    expect(s.developing?.src).toBe(DEV_SRC.PUSH)
    expect(pf.peekDisplayable('PMS', '60', { showExtended: false })).toBe(true)
    store.dispose()
  })

  it('PS2 a TICK-opened bar, and a 5m key: the same', async () => {
    for (const [tf, how] of [['60', 'tick'], ['5', 'push'], ['5', 'tick']]) {
      const { store, pf } = boot()
      const key = stub(store, tf, how)
      await store.persist.refreshDevice(key, { urgent: true })
      const s = store.peek(key)
      expect([tf, how, s.source]).toEqual([tf, how, 'device'])
      expect(s.bars.length).toBe(ROWS[tf].length)
      expect(s.developing?.t).toBe(PRE)
      expect([tf, how, pf.peekDisplayable('PMS', tf, { showExtended: false })]).toEqual([tf, how, true])
      store.dispose()
    }
  })

  it('PS3 a forming bar a SAVE left (LOCAL) still refuses the copy, as before', async () => {
    const { store } = boot()
    const key = stub(store, '60', 'saved')
    expect(store.peek(key).developing.src).toBe(DEV_SRC.LOCAL)
    await store.persist.refreshDevice(key, { urgent: true })
    expect(store.peek(key).source).not.toBe('device')
    expect(store.peek(key).bars.length).toBe(0)
    store.dispose()
  })
})
