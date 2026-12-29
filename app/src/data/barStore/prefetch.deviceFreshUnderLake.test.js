// A QUIET NAME'S DEVICE ROWS UNDER THE LAKE'S NAME ARE JUDGED BY THE DEVICE'S STAMP (2026-12-19, the 12-18 market-hours sweep:
// 22 slow switches with `pre=held:lake` / `held:idb` and the device's copy `ext:ok`). A thin name's newest bar can be days
// old (JACS 60m: 8 days). Held by the device alone, its copy is judged by its own complete-through stamp (_bucketsBehind:
// `_deviceHeld`), which says nothing newer exists. Once the lake's depth (or a saved copy) joined it, the entry is named
// after the joiner, the device's rows stay (reducer `deviceRows`), and the bare clock called it days behind: only the
// switch's own server answer cleared it (_ownGrace). Now an entry still holding device rows is judged by the device's
// stamp, through THE ONE device refusal (deviceRefusalOf): fresh for the view's session and bucket, or judged by the clock.
// The real store and prefetch, a fake device source, a server that never answers. Fri 2026-11-20, 5m, 11:01:30 ET.
//   F1 (red first) the lake joined a fresh device copy whose newest bar is Tuesday's: displayable now
//   F2 (red first) the same under a saved copy that joined it
//   F3 a STALE device copy under the lake is still refused, and the typed tail still asks the server for it
//   F4 CONTROL: the same rows from the lake alone (no device rows): behind the clock, as before (and the typed tail asks)
//   F5 CONTROL: the extended view of the same key (the device copy holds the regular session only): behind, as before
//   F6 (red first) a stale PUSHED bar the entry keeps over the device's complete row of that bucket (the stream's part of
//      it): the joined entry is never displayable on the stamp (the clock judges it, the typed tail asks); or the row is
//      the device's. F6t (red first) the same for a bar a TICK opened. F6b CONTROL: with no live bar the row is the
//      device's and the entry displayable
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf, ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const MON = '2026-11-16', TUE = '2026-11-17', FRI = '2026-11-20'
const etOpen = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000 + 14 * 3600 + 30 * 60
const et = (hh, mm, ss = 0) => etOpen(FRI) + ((hh - 9) * 60 + (mm - 30)) * 60 + ss
const rth = (iso, n = 78, every = 1) => Array.from({ length: n }, (_, i) => {
  const t = etOpen(iso) + i * every * 300, o = 50 + ((t / 300) % 23) / 4
  return { t, o, h: o + 0.5, l: o - 0.5, c: o + 0.25, v: 1000 + i }
})
/** A thin name: a few 5m bars on Monday and Tuesday, nothing since. The device says it is complete through `through`. */
const thin = () => [...rth(MON, 4, 9), ...rth(TUE, 3, 11)]

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

async function make({ device: withDevice = true, at = et(11, 1, 30), through = et(11, 1) } = {}) {
  const cur = { through, rows: thin() }
  const device = { peek: () => null, read: vi.fn(() => { const c = { rows: cur.rows, through: cur.through, savedAt: cur.through * 1000 }; return new Promise((res) => setTimeout(() => res(c), 10)) }) }
  const io = { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} }
  vi.setSystemTime(at * 1000)
  const request = vi.fn(() => new Promise(() => {}))
  const store = createBarStore({ request, device: withDevice ? device : null, io, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null })
  const key = keyOf({ sym: 'QUIET', tf: '5' })
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => false })
  if (withDevice) {
    pf.deviceWarm('QUIET', '5')
    await vi.advanceTimersByTimeAsync(30)
    expect(pf.deviceVerdict('QUIET', '5'), 'NON-VACUITY: the device copy paints alone').toMatchObject({ paints: true, held: 'device' })
    expect(pf.peekDisplayable('QUIET', '5', { showExtended: false }), 'NON-VACUITY: held by the device alone, displayable').toBe(true)
  }
  return { store, device, cur, key, pf, request }
}
// the lake's depth: older sessions and the sealed rows the device holds too (a lake load reads the same stored series)
const lake = (b, bars = [...rth('2026-11-13', 6, 12), ...thin()]) => b.store.registry.dispatch(b.key, { type: ACTION.LAKE_HIT, key: b.key, payload: { sym: 'QUIET', bars } })
const saved = (b) => b.store.registry.dispatch(b.key, { type: ACTION.IDB_HIT, key: b.key, payload: {
  sym: 'QUIET', bars: [...rth('2026-11-13', 6, 12), ...thin()], cache_key: 'b1:QUIET:5:rth', history_rev: 3, series_rev: 9000, saved_at: et(9, 0) * 1000 } })

describe('a quiet name\'s device rows under another copy\'s name are judged by the device\'s stamp', () => {
  for (const [name, join, src] of [['F1 the lake', lake, 'lake'], ['F2 a saved copy', saved, 'idb']]) {
    it(`${name} joined a fresh device copy days behind the clock: displayable now`, async () => {
      const b = await make()
      join(b)
      expect(b.store.peek(b.key), 'NON-VACUITY: renamed, still the device rows').toMatchObject({ source: src, deviceRows: true })
      expect(b.pf.deviceVerdict('QUIET', '5').reason, 'NON-VACUITY: the device rule no longer names it').toBe(`held:${src}`)
      expect(b.pf.peekDisplayable('QUIET', '5', { showExtended: false })).toBe(true)
      b.store.dispose()
    })
  }

  it('F3 a STALE device copy under the lake is still refused, and the typed tail asks the server for it', async () => {
    const b = await make()
    lake(b)
    vi.setSystemTime(et(11, 6, 30) * 1000)   // (the device's stamp 11:01: five minutes, a bucket rolled)
    expect(b.store.peek(b.key)).toMatchObject({ source: 'lake', deviceRows: true })
    expect(b.pf.peekDisplayable('QUIET', '5', { showExtended: false })).toBe(false)
    b.request.mockClear()
    b.pf.tailAhead('QUIET', '5', { showExtended: false })
    await vi.advanceTimersByTimeAsync(5)
    expect(b.request, 'judged by the clock: behind, asked').toHaveBeenCalled()
    b.store.dispose()
  })

  it('F4 CONTROL: the same rows from the lake alone (no device rows) are behind the clock, as before', async () => {
    const b = await make({ device: false })
    lake(b)
    expect(b.store.peek(b.key).deviceRows).not.toBe(true)
    expect(b.store.peek(b.key).bars.length, 'NON-VACUITY: rows held').toBeGreaterThan(0)
    expect(b.pf.peekDisplayable('QUIET', '5', { showExtended: false })).toBe(false)
    // ...and judged behind by the clock itself (not only by its status): the typed tail asks the server for it
    b.request.mockClear()
    b.pf.tailAhead('QUIET', '5', { showExtended: false })
    await vi.advanceTimersByTimeAsync(5)
    expect(b.request, 'judged by the clock: behind, asked').toHaveBeenCalled()
    b.store.dispose()
  })

  it('F5 CONTROL: an extended view of the same key is behind, as before (the device holds the regular session only)', async () => {
    const b = await make()
    lake(b)
    expect(b.pf.peekDisplayable('QUIET', '5', { showExtended: true })).toBe(false)
    b.store.dispose()
  })

  // ⛔ (2026-12-21) THE STAMP VOUCHES FOR THE DEVICE'S ROWS ONLY. The name traded once today, at 10:20. This page saw that
  // bucket's first seconds from the stream (a pushed frame; no final: the subscription ended) and the device then moved
  // forward with the complete bar. Where the entry keeps the stream's part of the bucket over the device's complete row
  // (reducer `_wins`: a pushed row's rev beats a copy's), the stamp says nothing of that candle: the joined entry is
  // judged by the clock, as it was before this rule, and the server's answer puts the candle right. EITHER holds, never
  // neither: the 10:20 row is the device's, or the entry is not displayable on the stamp.
  for (const [name, live] of [
    ['F6 a stale PUSHED bar over the device\'s row, the lake joined: never painted on the stamp', 'push'],
    ['F6t a stale TICK-opened bar over the device\'s row, the lake joined: never painted on the stamp', 'tick'],
    ['F6b CONTROL: the same with no live bar: the device\'s row, displayable', null],
  ]) {
    it(name, async () => {
      const T = et(10, 20), whole = { t: T, o: 50, h: 50.9, l: 49.7, c: 50.6, v: 400 }
      const b = await make({ at: et(10, 19, 30), through: et(10, 19) })
      vi.setSystemTime(et(10, 20, 20) * 1000)
      const pushed = live != null
      if (live === 'push') b.store.registry.dispatch(b.key, { type: ACTION.PUSH_BAR, key: b.key, event: { sym: 'QUIET', t: T, o: 50, h: 50.2, l: 49.9, c: 50.1, v: 100, rev: et(10, 20, 20) * 1000 } })
      if (live === 'tick') b.store.registry.dispatch(b.key, { type: ACTION.TICK_FALLBACK, key: b.key, event: { sym: 'QUIET', price: thin().at(-1).c, ts: et(10, 20, 20) * 1000 } })
      if (pushed) expect(b.store.peek(b.key).developing, 'NON-VACUITY: the live bar was opened').toMatchObject({ t: T, src: live })
      vi.setSystemTime(et(11, 1, 30) * 1000)
      b.cur.through = et(11, 1); b.cur.rows = [...thin(), whole]
      b.pf.deviceWarm('QUIET', '5')
      await vi.advanceTimersByTimeAsync(30)
      lake(b)
      const s = b.store.peek(b.key)
      expect(s, 'NON-VACUITY: the device moved forward, the lake joined its rows').toMatchObject({ source: 'lake', deviceRows: true, deviceThrough: et(11, 1) })
      expect(b.pf.deviceVerdict('QUIET', '5').reason).toBe('held:lake')
      const row = s.bars.find((r) => r.t === T)
      expect(row, 'NON-VACUITY: the 10:20 bucket is held closed').toBeTruthy()
      const devices = ['o', 'h', 'l', 'c', 'v'].every((k) => row[k] === whole[k])
      const shown = b.pf.peekDisplayable('QUIET', '5', { showExtended: false })
      if (!pushed) expect([devices, shown]).toEqual([true, true])
      else {
        expect(devices || shown === false, 'the stream\'s part of a bucket is never painted on the device\'s stamp').toBe(true)
        if (!devices) {
          // judged by the clock (8 buckets behind): the typed tail asks the server, whose answer puts the candle right
          b.request.mockClear()
          b.pf.tailAhead('QUIET', '5', { showExtended: false })
          await vi.advanceTimersByTimeAsync(5)
          expect(b.request, 'judged by the clock: behind, asked').toHaveBeenCalled()
        }
      }
      b.store.dispose()
    })
  }
})
