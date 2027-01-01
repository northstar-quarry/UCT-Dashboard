// A SAVED W / M COPY WRITTEN BEFORE THE DEVICE COPY'S PACK WAS BUILT NEVER PAINTS OVER IT (2026-12-23, CLEAN1222 class G
// "stale saved W / M copy", persist `_savedBeforeBuild` / `_builtAfterSave`, reducer `_deviceOverSaved`). QPUX W, slow device,
// 12-22 18:48 ET: the device's copy painted the week of 12-11 at 2,197,407 shares (the server's, then and now); 1.2 s later a
// copy saved in this browser landed and the week read 2,113,753 (the server's before a correction the build had read). Its
// rows carry the answer's `rev` and the device's none (reducer `_wins`), and its history_rev, an epoch-summed number, read
// as newer: so it won every bucket the two share. The fact that orders the two looks at the server is TIME: when the copy
// was written against when the device's pack was built. Prices equal throughout (one basis): only the volume of a closed
// week differs, exactly the CLEAN1222 rows.
//   S1 device first, a mem copy saved BEFORE the build lands: the device's candles stand (the mem door had no guard)
//   S2 device first, an IndexedDB copy saved before the build lands: the device's candles stand at every step
//   S3 saved copy first (same last week, a "newer" history_rev), the device's built after it was written: the device's
//      candles take the key (the join's 'built' door, by the save's time)
//   N1 CONTROL: a copy saved AFTER the build (a correction since) lands as before, through both doors, and in S3's order the
//      device's copy is refused as before
//   N2 a save time or a build time that is unknown: as before (only a proven-older copy is held back)
//   N3 a daily key: this rule is W / M only (the same answer with and without a build time), both orders (N3b). Since 2027-01-02 a daily and an intraday
//      copy have their own (`uct.press.deviceSaved`, store.deviceSaved.test.js): off here
//   N4 an entry the server has answered: the saved copy's deeper rows still join (the rule is for the device's rows alone)
//   N5 an entry whose device rows went (an invalidate): a saved copy lands on it as on any entry
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createPersist } from './persist'
import { keyOf, ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { memClear } from '../../utils/barsMemCache'
import { setDeviceWmNamed } from '../deviceStore/tfs'
import { __setPressDeviceSavedForTests } from '../../components/chart/pressSwitch'
vi.hoisted(() => { vi.stubGlobal('localStorage', { getItem: (k) => (k === 'uct.deviceWM' ? '0' : null), setItem() {}, removeItem() {} }) })
vi.unstubAllGlobals()

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const DAY = 86400
const NOW = Date.UTC(2026, 11, 23, 0, 5)                      // Mon 2026-12-22 19:05 ET, after the close
const FRI = Date.UTC(2026, 11, 25) / 1000                     // the label of the week in progress
const THROUGH = Date.UTC(2026, 11, 23) / 1000                 // the device copy: the seed's own stamp, the whole day
const BUILT = Date.UTC(2026, 11, 22, 7, 54)                   // the device's pack: built 12-22 07:54Z
const DEV_REV = 1797919717806                                 // the server's W history_rev the build read
const SAVED_REV = 1798292367422                               // a saved copy's, epoch-summed: reads "newer"
const WEEK = 27                                               // the closed week the two copies disagree on (QPUX 12-11)
const GOOD_V = 2197407, OLD_V = 2113753
const rowsOf = (tf, vAt, n = 30) => Array.from({ length: n }, (_, i) => {
  const t = tf === 'D' ? Date.UTC(2026, 11, 22) / 1000 - (n - 1 - i) * DAY : FRI - (n - 1 - i) * 7 * DAY
  return { t, o: 5.23, h: 5.3993, l: 4.18, c: 4.62, v: vAt(i, n) }
})
const goodV = (i, n) => (i === n - 30 + WEEK ? GOOD_V : 1000 + i)
const oldV = (i, n) => (i === n - 30 + WEEK ? OLD_V : 1000 + i)

function hitOf(tf, { built = BUILT } = {}) {
  const rows = rowsOf(tf, goodV)
  return { n: rows.length, rows, through: THROUGH, savedAt: THROUGH * 1000, formingT: rows.at(-1).t, lastT: rows.at(-1).t,
    // (a W / M copy states the history its exceptions were read at, deviceStore/resample.composeExceptions; a D copy none)
    wholeFrom: rows[0].t, ...(tf === 'D' ? null : { historyRev: DEV_REV }), ...(built == null ? null : { builtAt: built }) }
}
const recordOf = (K, tf, savedAt, n = 30) => ({ bars: rowsOf(tf, oldV, n), savedAt, meta: { v: 1, key: K, cacheKey: 'k', historyRev: SAVED_REV, seriesRev: SAVED_REV, ...(stampedRec ? { serverStamped: true } : null) } })
/** The volume of the disputed week (day, for D) as the entry holds it (a closed row, or the forming bar). */
const weekV = (s, tf = 'W') => {
  const t = rowsOf(tf, goodV)[WEEK].t
  const b = [...(s?.bars || []), ...(s?.developing ? [s.developing] : [])].find((x) => x.t === t)
  return b ? b.v : null
}

/** S1 / N1 / N2 / N3: the device's copy first (hydrateMem's peek), then a mem record saved at `savedAt`. */
function memAfterDevice({ tf = 'W', savedAt, built = BUILT } = {}) {
  const K = keyOf({ sym: 'QPUX', tf })
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const hit = hitOf(tf, { built })
  let record = null
  const DEV = { peek: vi.fn(() => hit), read: vi.fn(async () => hit) }
  const io = { memPeekEntry: () => record, memPutMonotonic: () => {}, idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => null, idbPutHistory: async () => null }
  const persist = createPersist({ registry, io, device: DEV, idle: (fn) => fn(), lastInput: () => 0, skewKnown: () => skewOn, onScreen: () => true })
  persist.hydrateMem(K)
  const s0 = registry.peek(K)
  expect([s0?.source, weekV(s0, tf)], 'NON-VACUITY: the device copy first, the server\'s week').toEqual(['device', GOOD_V])
  record = recordOf(K, tf, savedAt)
  const seen = []                                             // the entry after EVERY dispatch, not just the last
  const dispatch = registry.dispatch
  registry.dispatch = (k, a, x) => { const out = dispatch(k, a, x); seen.push(weekV(registry.peek(k), tf)); return out }
  persist.hydrateMem(K)
  return { s: registry.peek(K), persist, K, seen }
}

/** S2 / N1: the device's copy first (its read lands at 5 ms), the IndexedDB record at 30 ms. */
async function idbAfterDevice({ savedAt, built = BUILT } = {}) {
  const K = keyOf({ sym: 'QPUX', tf: 'W' })
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const hit = hitOf('W', { built })
  const idbGet = () => new Promise((r) => setTimeout(() => r(recordOf(K, 'W', savedAt)), 30))
  const memPut = vi.fn()
  const io = { memPeekEntry: () => null, memPutMonotonic: memPut, idbGet, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => null, idbPutHistory: async () => null }
  const persist = createPersist({ registry, io, device: { peek: () => null, read: () => new Promise((r) => setTimeout(() => r(hit), 5)) }, idle: (fn) => fn(), lastInput: () => 0, skewKnown: () => skewOn, onScreen: () => true })
  const seen = []
  const note = () => seen.push(weekV(registry.peek(K)))
  const done = persist.hydrate(K, { urgent: true })
  await vi.advanceTimersByTimeAsync(10); note()
  expect(registry.peek(K).source, 'NON-VACUITY: the device first').toBe('device')
  await vi.advanceTimersByTimeAsync(23); note()
  await vi.advanceTimersByTimeAsync(200); await done; note()
  return { seen, source: registry.peek(K).source, savedAt: persist.savedAtOf(K), promoted: memPut.mock.calls.length }
}

/** S3 / N1: a mem record saved at `savedAt` holds the key (no chart shows it), then the device's copy is asked. The saved
 *  copy is ten weeks DEEPER than the device's (the join's own 'built' door: one no deeper is joined already). */
async function deviceAfterSaved({ savedAt, built = BUILT } = {}) {
  const K = keyOf({ sym: 'QPUX', tf: 'W' })
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const hit = hitOf('W', { built })
  const DEV = { peek: vi.fn(() => null), read: vi.fn(async () => hit) }
  const record = recordOf(K, 'W', savedAt, 40)
  const io = { memPeekEntry: () => record, memPutMonotonic: () => {}, idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => null, idbPutHistory: async () => null }
  const persist = createPersist({ registry, io, device: DEV, idle: (fn) => fn(), lastInput: () => 0, skewKnown: () => skewOn, onScreen: () => false })
  persist.hydrateMem(K)
  const s0 = registry.peek(K)
  expect([s0.source, weekV(s0)], 'NON-VACUITY: the saved copy holds the key').toEqual(['mem', OLD_V])
  await persist.refreshDevice(K, { urgent: true })
  expect(DEV.read, 'NON-VACUITY: the device was asked').toHaveBeenCalled()
  const s = registry.peek(K)
  return { source: s.source, v: weekV(s), same: s === s0 }
}

/** N3b: the other order through the hydrate (the IndexedDB record at 5 ms, the device's copy at 30 ms), any timeframe. */
async function deviceAfterIdb({ tf, savedAt, built = BUILT } = {}) {
  const K = keyOf({ sym: 'QPUX', tf })
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const hit = hitOf(tf, { built })
  const idbGet = () => new Promise((r) => setTimeout(() => r(recordOf(K, tf, savedAt, 40)), 5))
  const io = { memPeekEntry: () => null, memPutMonotonic: () => {}, idbGet, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => null, idbPutHistory: async () => null }
  const persist = createPersist({ registry, io, device: { peek: () => null, read: () => new Promise((r) => setTimeout(() => r(hit), 30)) }, idle: (fn) => fn(), lastInput: () => 0, skewKnown: () => skewOn, onScreen: () => false })
  const done = persist.hydrate(K, { urgent: true })
  await vi.advanceTimersByTimeAsync(10)
  expect(registry.peek(K).source, 'NON-VACUITY: the saved copy first').toBe('idb')
  await vi.advanceTimersByTimeAsync(300); await done
  const s = registry.peek(K)
  return [s.source, s.bars.map((x) => x.v), s.developing?.v ?? null]
}

beforeAll(() => { installFakeIndexedDB() })
beforeEach(() => { memClear(); vi.useFakeTimers(); vi.setSystemTime(NOW); setDeviceWmNamed(true); skewOn = true; stampedRec = false })
afterEach(() => { vi.useRealTimers(); setDeviceWmNamed(false); __setPressDeviceSavedForTests(null) })

const BEFORE = BUILT - 14 * 3600e3      // 12-21 17:54Z: before the build
let skewOn = true                       // the page's server-clock skew is known (persist `skewKnown`)
let stampedRec = false                  // the saved record says it was stamped on the server's clock (meta `serverStamped`)
const AFTER = BUILT + 3600e3            // 12-22 08:54Z: after it

describe('a saved W / M copy and the device copy whose pack was built after it', () => {
  it('S1 the mem door: a copy saved before the build lands on the device\'s copy, the device\'s week stands', () => {
    const r = memAfterDevice({ savedAt: BEFORE })
    expect([r.s.source, weekV(r.s), r.s.deviceUntil ?? null], '(the copy of a week names no span: that is the rule of the day and below)').toEqual(['device', GOOD_V, null])
    expect(r.seen.includes(OLD_V), 'never told, not even for a moment (the other order would put it back)').toBe(false)
    expect(r.persist.savedAtOf(r.K), 'the key keeps the device copy\'s saved time').toBe(THROUGH * 1000)
  })
  it('S2 the IndexedDB door: the device\'s week stands at every step', async () => {
    const r = await idbAfterDevice({ savedAt: BEFORE })
    expect([r.source, r.seen, r.savedAt]).toEqual(['device', [GOOD_V, GOOD_V, GOOD_V], THROUGH * 1000])
  })
  it('S3 the other order: a copy written before the build holds the key, the device\'s copy takes it', async () => {
    expect(await deviceAfterSaved({ savedAt: BEFORE })).toEqual({ source: 'device', v: GOOD_V, same: false })
  })
  it('N1 CONTROL: a copy saved after the build lands as before (both doors), and is not superseded', async () => {
    const m = memAfterDevice({ savedAt: AFTER })
    expect([weekV(m.s), m.seen.includes(OLD_V)], 'mem').toEqual([OLD_V, true])
    const i = await idbAfterDevice({ savedAt: AFTER })
    expect(i.seen, 'idb').toEqual([GOOD_V, OLD_V, OLD_V])
    expect(await deviceAfterSaved({ savedAt: AFTER }), 'device after it').toEqual({ source: 'mem', v: OLD_V, same: true })
  })
  it('N2 an unknown save time or build time: as before', async () => {
    expect(weekV(memAfterDevice({ savedAt: null }).s), 'no save time').toBe(OLD_V)
    expect(weekV(memAfterDevice({ savedAt: BEFORE, built: null }).s), 'no build time').toBe(OLD_V)
    expect((await idbAfterDevice({ savedAt: BEFORE, built: null })).seen, 'idb, no build time').toEqual([GOOD_V, OLD_V, OLD_V])
    expect(await deviceAfterSaved({ savedAt: BEFORE, built: null }), 'device after it, no build time').toEqual({ source: 'mem', v: OLD_V, same: true })
    expect(await deviceAfterSaved({ savedAt: null }), 'device after it, no save time').toEqual({ source: 'mem', v: OLD_V, same: true })
  })
  it('N3 a daily key: the same answer with and without a build time', () => {
    expect(weekV(memAfterDevice({ tf: 'D', savedAt: BEFORE }).s, 'D'), 'its own rule on: the device\'s day').toBe(GOOD_V)
    __setPressDeviceSavedForTests(false)
    const a = memAfterDevice({ tf: 'D', savedAt: BEFORE }).s
    const b = memAfterDevice({ tf: 'D', savedAt: BEFORE, built: null }).s
    expect([a.source, a.bars.map((x) => x.v), a.developing?.v ?? null]).toEqual([b.source, b.bars.map((x) => x.v), b.developing?.v ?? null])
  })
  it('N3b the other order through the hydrate: W takes the device\'s week, a daily key answers as without a build time', async () => {
    const w = await deviceAfterIdb({ tf: 'W', savedAt: BEFORE })
    expect([w[0], w[1][10 + WEEK]], 'W').toEqual(['device', GOOD_V])
    const wc = await deviceAfterIdb({ tf: 'W', savedAt: AFTER })
    expect([wc[0], wc[1][10 + WEEK]], 'W CONTROL: saved after the build').toEqual(['idb', OLD_V])
    __setPressDeviceSavedForTests(false)
    expect(await deviceAfterIdb({ tf: 'D', savedAt: BEFORE }), 'D').toEqual(await deviceAfterIdb({ tf: 'D', savedAt: BEFORE, built: null }))
  })
  it('N4 an answered entry holding the device\'s rows: an older saved copy\'s deeper rows still join', () => {
    const K = keyOf({ sym: 'QPUX', tf: 'W' })
    const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
    const hit = hitOf('W')
    let record = null
    const io = { memPeekEntry: () => record, memPutMonotonic: () => {}, idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => null, idbPutHistory: async () => null }
    const persist = createPersist({ registry, io, device: { peek: () => hit, read: async () => hit }, idle: (fn) => fn(), lastInput: () => 0, skewKnown: () => skewOn, onScreen: () => true })
    persist.hydrateMem(K)
    const ans = rowsOf('W', goodV)
    registry.dispatch(K, { type: ACTION.REST_FULL, key: K, gen: registry.peek(K).gen, payload: { bars: ans.slice(0, -1), cache_key: 'k', history_rev: DEV_REV, series_rev: DEV_REV, contract: 1, complete_through: null, developing: ans.at(-1) } })
    const s1 = registry.peek(K)
    expect([s1.restSeen, s1.deviceRows, s1.bars[0].t], 'NON-VACUITY: answered, the device\'s rows marked').toEqual([true, true, ans[0].t])
    record = recordOf(K, 'W', BEFORE, 40)                     // ten weeks deeper than everything held
    persist.hydrateMem(K)
    expect(registry.peek(K).bars[0].t).toBe(ans[0].t - 10 * 7 * DAY)
  })
  it('C1 (review of #6230) COLD LOAD: the skew unknown, the device paints, an older saved copy (no server stamp) lands: the device copy stays', async () => {
    skewOn = false
    const mem = memAfterDevice({ savedAt: BEFORE })
    expect([weekV(mem.s), mem.seen.includes(OLD_V)], 'mem').toEqual([GOOD_V, false])
    expect((await idbAfterDevice({ savedAt: BEFORE })).seen, 'idb').toEqual([GOOD_V, GOOD_V, GOOD_V])
    expect((await deviceAfterSaved({ savedAt: BEFORE })).source, 'the other order').toBe('device')
  })
  it('F1b a server-stamped save within the 5-minute margin before the build lands; one 10 minutes before is held back', async () => {
    stampedRec = true
    expect(weekV(memAfterDevice({ savedAt: BUILT - 2 * 60e3 }).s), 'two minutes before').toBe(OLD_V)
    expect(weekV(memAfterDevice({ savedAt: BUILT - 10 * 60e3 }).s), 'ten minutes before').toBe(GOOD_V)
    expect(await deviceAfterSaved({ savedAt: BUILT - 2 * 60e3 }), 'the other order, two minutes before').toEqual({ source: 'mem', v: OLD_V, same: true })
    expect((await deviceAfterSaved({ savedAt: BUILT - 10 * 60e3 })).source, 'the other order, ten minutes before').toBe('device')
  })
  it('F1c a save with no server stamp is held to the 60-minute margin: 30 minutes before the build lands, 2 hours before is held back', async () => {
    expect(weekV(memAfterDevice({ savedAt: BUILT - 30 * 60e3 }).s), 'thirty minutes before').toBe(OLD_V)
    expect(weekV(memAfterDevice({ savedAt: BUILT - 120 * 60e3 }).s), 'two hours before').toBe(GOOD_V)
    expect(await deviceAfterSaved({ savedAt: BUILT - 30 * 60e3 }), 'the other order, thirty minutes before').toEqual({ source: 'mem', v: OLD_V, same: true })
    expect((await deviceAfterSaved({ savedAt: BUILT - 120 * 60e3 })).source, 'the other order, two hours before').toBe('device')
  })
  it('F1d a copy written while the skew is known says serverStamped; one written while it is unknown does not', async () => {
    vi.useRealTimers()
    const metaWritten = async (known) => {
      skewOn = known
      const K = keyOf({ sym: 'QPUX', tf: 'W' })
      const st = Object.freeze({ key: K, tf: 'W', bars: rowsOf('W', goodV), restSeen: true, sealedSpans: [], completeThrough: null, baseRev: 1, gen: 1, cacheKey: 'k', historyRev: DEV_REV })
      const registry = { peek: () => st, getSnapshot: () => st, subscribe: () => () => {} }
      const memPut = vi.fn(), idbPut = vi.fn(async () => null)
      const io = { memPeekEntry: () => null, memPutMonotonic: memPut, idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: idbPut, idbPutHistory: async () => null }
      const persist = createPersist({ registry, io, device: null, skewKnown: () => skewOn })
      expect(await persist.writeOnce(K), 'NON-VACUITY: written').toBe(true)
      return [memPut.mock.calls[0]?.[3]?.meta?.serverStamped ?? null, idbPut.mock.calls[0]?.[3]?.meta?.serverStamped ?? null]
    }
    expect(await metaWritten(true), 'known').toEqual([true, true])
    expect(await metaWritten(false), 'unknown').toEqual([null, null])
  })
  it('F3 (review of #6224) a copy held back at the IndexedDB door is not copied into the memory cache; one that lands is', async () => {
    expect((await idbAfterDevice({ savedAt: BEFORE })).promoted, 'held back').toBe(0)
    expect((await idbAfterDevice({ savedAt: AFTER })).promoted, 'CONTROL: landed').toBe(1)
  })
  it('N5 the device\'s rows gone (an invalidate): an older saved copy lands', () => {
    const K = keyOf({ sym: 'QPUX', tf: 'W' })
    const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
    const hit = hitOf('W')
    let record = null
    let dev = hit
    const io = { memPeekEntry: () => record, memPutMonotonic: () => {}, idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => null, idbPutHistory: async () => null }
    const persist = createPersist({ registry, io, device: { peek: () => dev, read: async () => dev }, idle: (fn) => fn(), lastInput: () => 0, skewKnown: () => skewOn, onScreen: () => true })
    persist.hydrateMem(K)
    expect(registry.peek(K).deviceRows, 'NON-VACUITY: the device\'s rows').toBe(true)
    registry.dispatch(K, { type: ACTION.INVALIDATE, key: K, reason: 'test' })
    expect([registry.peek(K).deviceRows, registry.peek(K).bars.length], 'NON-VACUITY: gone').toEqual([false, 0])
    dev = null
    record = recordOf(K, 'W', BEFORE)
    persist.hydrateMem(K)
    expect([registry.peek(K).source, weekV(registry.peek(K))]).toEqual(['mem', OLD_V])
  })
})
