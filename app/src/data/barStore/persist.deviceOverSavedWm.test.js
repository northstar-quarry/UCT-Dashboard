// A SAVED W / M COPY NEVER KEEPS THE DEVICE'S OUT (2026-12-10, persist `_savedWm`). A weekly copy saved in this browser painted
// at once however old, and the server's answer then changed its candles; the device's copy (proven that night, its week in
// progress built from today) was never read beside it.
//   W1 the device's copy of a newer history replaces the saved one whole; of the same history it joins and its candles stand,
//      the week in progress too
//   W2 refused as ever: a saved copy of a NEWER history, a device copy that is not fresh, a saved copy a chart shows
//   W3 W / M reads off, or a daily chart: the device is not asked over a saved copy
//   W4 a chart is on the key (a timeframe press, a page load) and refuses the copy for its age: the device's takes its place
//   W5 a saved copy landing after the device's does not overwrite its candles; one of a newer history does
//   W6 (2026-12-13) a saved copy that ENDS A WEEK BEFORE the device's, its history_rev read as newer (an epoch-summed number,
//      bar_contract.py): the device's copy takes the key (reducer `_deviceOverSaved` 'wm'; the 12-13 sweep: M charts saved
//      through November waited on the server with December on the device)
//   W7 (2026-12-13) ...and one landing AFTER the device's never overwrites its candles, not even for a moment
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createPersist } from './persist'
import { keyOf, ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { memClear } from '../../utils/barsMemCache'
import { setDeviceWmNamed } from '../deviceStore/tfs'
// W / M reads OFF at load, whatever the app's default (deviceStore/tfs reads the key once): this file states the off half too.
vi.hoisted(() => { vi.stubGlobal('localStorage', { getItem: (k) => (k === 'uct.deviceWM' ? '0' : null), setItem() {}, removeItem() {} }) })
vi.unstubAllGlobals()

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const DAY = 86400
const NOW = Date.UTC(2026, 10, 10, 23, 0)                     // Tue 2026-11-10, 18:00 ET
const FRI = Date.UTC(2026, 10, 13) / 1000                     // the label of the week in progress
const THROUGH = Date.UTC(2026, 10, 11) / 1000                 // complete through Tuesday's session
const rows = (tf, close) => Array.from({ length: 30 }, (_, i) => ({ t: (tf === 'W' ? FRI : Date.UTC(2026, 10, 10) / 1000) - (29 - i) * (tf === 'W' ? 7 : 1) * DAY, o: 50, h: 60, l: 40, c: close(i), v: 100 }))
const OLD = (i) => (i === 27 ? 41 : i === 29 ? 43 : 50)       // a week frozen as its first day; last week's save of this one
const GOOD = (i) => (i === 29 ? 57 : 50)

function rig({ tf = 'W', saved = 5, device = 6, through = THROUGH, shown = false, age = 20 * 3600e3, cut = 0 } = {}) {
  const K = keyOf({ sym: 'AAA', tf })
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const got = rows(tf, GOOD)
  const hit = { n: 30, rows: got, through, savedAt: through * 1000, formingT: got[29].t, lastT: got[29].t, wholeFrom: got[0].t, historyRev: device }
  const DEV = { peek: vi.fn(() => null), read: vi.fn(async () => hit) }
  const record = { bars: rows(tf, OLD).slice(0, 30 - cut), savedAt: NOW - age, meta: { v: 1, key: K, cacheKey: 'k', historyRev: saved } }
  const io = { memPeekEntry: () => record, memPutMonotonic: () => {}, idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => null, idbPutHistory: async () => null }
  const persist = createPersist({ registry, io, device: DEV, idle: (fn) => fn(), lastInput: () => 0, onScreen: () => shown })
  persist.hydrateMem(K)
  const s0 = registry.peek(K)
  expect([s0.source, s0.restSeen], 'NON-VACUITY: a saved copy').toEqual(['mem', false])
  const go = async () => { await persist.refreshDevice(K, { urgent: true }); const s = registry.peek(K); return { source: s.source, closes: [...s.bars.map((b) => b.c), ...(s.developing ? [s.developing.c] : [])], rev: s.historyRev } }
  return { go, DEV, s0, entry: () => registry.peek(K) }
}
const good = Array.from({ length: 30 }, (_, i) => GOOD(i))

beforeAll(() => { installFakeIndexedDB() })
beforeEach(() => { memClear(); vi.useFakeTimers(); vi.setSystemTime(NOW); setDeviceWmNamed(true) })
afterEach(() => { vi.useRealTimers(); setDeviceWmNamed(false) })

describe('a saved weekly copy and the device\'s', () => {
  it('W1 a newer history replaces it, the same one joins it: the device\'s candles, this week\'s too', async () => {
    for (const device of [6, 5]) {
      const r = rig({ device })
      expect(await r.go(), `device history ${device}`).toEqual({ source: 'device', closes: good, rev: device })
    }
  })
  it('W2 refused: a newer saved history, a copy behind the session, a chart showing it', async () => {
    for (const [name, o, asked] of [['an older history', { device: 4 }, 1], ['behind', { through: THROUGH - DAY }, 1], ['shown, saved since the close', { shown: true, age: 3600e3 }, 0]]) {
      const r = rig(o)
      await r.go()
      expect(r.entry(), name).toBe(r.s0)
      expect(r.DEV.read, name).toHaveBeenCalledTimes(asked)
    }
  })
  it('W4 on screen and refused for its age, or for no saved time: replaced', async () => {
    for (const o of [{}, { age: NaN }]) expect(await rig({ shown: true, ...o }).go()).toEqual({ source: 'device', closes: good, rev: 6 })
  })
  it('W5 a saved copy landing on the device\'s: the device\'s candles stand', async () => {
    const land = async (saved, through = THROUGH, cut = 0) => {
      const K = keyOf({ sym: 'AAA', tf: 'W' })
      const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
      const got = rows('W', GOOD)
      const hit = { n: 30, rows: got, through, savedAt: through * 1000, formingT: got[29].t, lastT: got[29].t, wholeFrom: got[0].t, historyRev: 5 }
      const idbGet = () => new Promise((r) => setTimeout(() => r({ bars: rows('W', OLD).slice(0, 30 - cut), savedAt: NOW - 20 * 3600e3, meta: { v: 1, key: K, cacheKey: 'k', historyRev: saved } }), 30))
      const io = { memPeekEntry: () => null, memPutMonotonic: () => {}, idbGet, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => null, idbPutHistory: async () => null }
      const persist = createPersist({ registry, io, device: { peek: () => null, read: () => new Promise((r) => setTimeout(() => r(hit), 5)) }, idle: (fn) => fn(), lastInput: () => 0, onScreen: () => true })
      const seen = []
      const note = () => { const s = registry.peek(K); seen.push((s?.bars || []).some((b) => b.c === 41)) }
      const done = persist.hydrate(K, { urgent: true })
      await vi.advanceTimersByTimeAsync(10); note()
      expect(registry.peek(K).source, 'NON-VACUITY: the device first').toBe('device')
      await vi.advanceTimersByTimeAsync(23); note()                        // (the saved copy has landed; a re-read would not have)
      await vi.advanceTimersByTimeAsync(200); await done; note()
      return [registry.peek(K).source, seen, persist.savedAtOf(K)]
    }
    expect(await land(5)).toEqual(['device', [false, false, false], THROUGH * 1000])
    expect((await land(7))[1], 'CONTROL: a newer history').toEqual([false, true, true])
    // W7 ...but one of a "newer" history that ends a week before the device's copy: the device's candles stand throughout
    const w7 = await land(7, THROUGH, 1)
    expect([w7[0], w7[1]], 'W7').toEqual(['device', [false, false, false]])
  })
  it('W6 a saved copy a week behind, its history read as newer: the device\'s copy takes the key', async () => {
    const r = rig({ saved: 7, device: 6, cut: 1 })
    expect(r.s0.bars.at(-1).t, 'NON-VACUITY: the saved copy ends a week before the device\'s').toBe(FRI - 7 * DAY)
    expect(await r.go()).toEqual({ source: 'device', closes: good, rev: 6 })
  })
  it('W3 the reads off, or a daily chart: not asked', async () => {
    const d = rig({ tf: 'D' })
    await d.go()
    expect([d.DEV.read.mock.calls.length, d.entry() === d.s0]).toEqual([0, true])
    setDeviceWmNamed(false)
    const w = rig()
    await w.go()
    expect([w.DEV.read.mock.calls.length, w.entry() === w.s0]).toEqual([0, true])
  })
})
