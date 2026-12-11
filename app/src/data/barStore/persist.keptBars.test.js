// ⛔ (2026-12-10) BARS KEPT ABOVE AN ANSWER THAT LACKED THEM ARE NEVER SAVED AS THE SERVER'S (reducer `keptFrom`; P3-L1's reason:
// written as a server-backed copy, they came back on a later page unmarked). Every writer's gate; saved once the server sends
// them. The rule itself: reducer.keepNewer.test.js.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createPersist, PERSIST_DEBOUNCE_MS } from './persist'
import { keyOf, ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { etUnix } from './__fixtures__/seededSeries'
import { memClear } from '../../utils/barsMemCache'

const NOW = Date.UTC(2026, 10, 10, 23, 0)                    // Tue 18:00 ET
const K = keyOf({ sym: 'AAA', tf: '5' })
const BARS = ['2026-11-09', '2026-11-10'].flatMap((iso) => Array.from({ length: 78 }, (_, i) => {
  const c = 50 + (i % 37) * 0.01
  return { t: etUnix(iso, 570 + i * 5), o: c, h: c + 0.05, l: c - 0.05, c, v: 100 + i }
}))
const ENV = { ticker: 'AAA', tf: '5', contract: 1, grid: 'eth-clock', session: 'rth', cache_key: 'b1:AAA:5:eth-clock', history_rev: 5, series_rev: 1000, developing: null }
const answer = (bars, over) => ({ type: ACTION.REST_FULL, key: K, neverShrink: true, payload: { ...ENV, bars, tail_status: 'unverified', ...over } })

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

function rig() {
  const io = { idbPutMonotonic: vi.fn(async () => null), idbPutHistory: vi.fn(async () => null), memPutMonotonic: vi.fn(() => {}) }
  const registry = createRegistry({ ctx: () => ({ nowMs: NOW }) })
  const persist = createPersist({ registry, io, idle: (fn) => fn() })
  registry.dispatch(K, { type: ACTION.IDB_HIT, key: K, payload: { sym: 'AAA', bars: BARS, cache_key: ENV.cache_key, history_rev: 5, series_rev: 900, verified_through: etUnix('2026-11-10', 961), saved_at: NOW } })
  const writes = () => io.memPutMonotonic.mock.calls.length + io.idbPutMonotonic.mock.calls.length
  return { registry, persist, writes }
}
const lacking = () => answer(BARS.slice(0, -5))
const whole = () => answer(BARS, { series_rev: 1001, tail_status: 'verified', verified_through: etUnix('2026-11-10', 961) })

describe('bars kept above an answer that lacked them', () => {
  it('writeOnce and writeSoon save nothing while they are held, and save once the server has sent them', async () => {
    const r = rig()
    r.registry.dispatch(K, lacking())
    expect(r.registry.peek(K).keptFrom, 'NON-VACUITY').toBe(BARS.at(-5).t)
    expect(await r.persist.writeOnce(K)).toBe(false)
    expect(r.persist.writeSoon(K)).toBe(false)
    await vi.advanceTimersByTimeAsync(PERSIST_DEBOUNCE_MS * 2)
    expect(r.writes()).toBe(0)
    r.registry.dispatch(K, whole())
    expect(r.registry.peek(K).keptFrom ?? null).toBe(null)
    expect(await r.persist.writeOnce(K)).toBe(true)
    expect(r.writes(), 'CONTROL: saved').toBeGreaterThan(0)
  })
  it('a watched key: the same', async () => {
    const r = rig()
    const off = r.persist.attach(K)
    r.registry.dispatch(K, lacking())
    await vi.advanceTimersByTimeAsync(PERSIST_DEBOUNCE_MS * 3)
    expect(r.writes()).toBe(0)
    r.registry.dispatch(K, whole())
    await vi.advanceTimersByTimeAsync(PERSIST_DEBOUNCE_MS * 3)
    expect(r.writes(), 'CONTROL: saved').toBeGreaterThan(0)
    off?.()
  })
})
