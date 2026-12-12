// ⛔⛔ (2026-12-12, the 12-11 production sweep: 340 device copies in 280 of 1,605 switches landed `kept:null`, every one with
// no entry before it) A DEVICE READ WHOSE KEY WAS EVICTED WHILE IT WAS OUT MAKES NOTHING (persist._deviceHit). The registry's
// LRU / bar budget dropped the key between the read leaving and landing; the landing's dispatch re-made the key as a NEW,
// EMPTY life that refused the copy for its old generation, and that empty entry evicted another idle key to make room and
// hid the key from the switch's first look (prefetch `if (!peek(key)) _hydrate(key)`).
//   E1 (red first) the stale landing re-makes no entry, and evicts no other key to make room for one
//   E2 the key's next look is a fresh life: the same copy lands there at once
//   E3 CONTROL: the same read on a key that was NOT evicted joins (the rig can tell a landing from none)
// All prices are synthetic.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createPersist } from './persist'
import { keyOf, ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { etUnix } from './__fixtures__/seededSeries'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const DAY = '2026-11-10'
const T = (m) => etUnix(DAY, m)
const bar = (m, c = 50) => ({ t: T(m), o: c, h: c + 0.05, l: c - 0.05, c, v: 100 })
const closedTo = (lastM, fromM = 570) => { const o = []; for (let m = fromM; m <= lastM; m += 5) o.push(bar(m)); return o }
const NOW = T(960 + 120) * 1000                              // 18:00 ET: every bucket of the day has ended
const K = keyOf({ sym: 'AAA', tf: '5' })
const OTHER = keyOf({ sym: 'BBB', tf: '5' })

/** a device hit as deviceStore/source.js makes one (lazy rows, frozen columns as `of`) */
function copy(rows, through) {
  const of = Object.freeze({ id: Symbol('cols') })
  return () => ({ n: rows.length, through, savedAt: through * 1000, formingT: null, lastT: rows[rows.length - 1].t, wholeFrom: null, of, rows })
}

/** One idle key at most (`maxKeys: 1`): any other key's dispatch evicts K. K's first device read is held out until `land`. */
function rig() {
  const registry = createRegistry({ maxKeys: 1 })
  const A = copy(closedTo(685), T(686))
  const device = { peek: vi.fn(() => null), read: vi.fn(async () => A()) }
  const io = { memPeekEntry: () => null, memPutMonotonic: () => {}, idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => null, idbPutHistory: async () => null }
  const persist = createPersist({ registry, io, device, idle: (fn) => fn(), lastInput: () => 0 })
  let land = null
  device.read.mockImplementationOnce(() => new Promise((res) => { land = res }))
  const out = persist.refreshDevice(K, { urgent: true })
  return { registry, persist, device, A, out, land: (v) => land(v), isOut: () => typeof land === 'function' }
}
const ticks = async (n = 10) => { for (let i = 0; i < n; i++) await Promise.resolve() }

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

describe('a device read whose key was evicted while it was out makes nothing', () => {
  it('E1 the stale landing re-makes no entry and evicts no other key', async () => {
    const r = rig()
    await ticks()
    expect(r.isOut(), 'CONTROL: the read is out').toBe(true)
    expect(r.registry.has(K), 'CONTROL: the read made its entry before it left').toBe(true)
    // another key lands: K (idle, unpinned) is evicted while its read is out
    r.registry.dispatch(OTHER, { type: ACTION.DEVICE_KILLED, key: OTHER })
    expect(r.registry.has(K), 'CONTROL: K was evicted').toBe(false)
    expect(r.registry.has(OTHER)).toBe(true)
    r.land(r.A())
    expect(await r.out, 'the stale read moved nothing').toBe(false)
    expect(r.registry.has(K), 'no empty entry is made for the dropped key').toBe(false)
    expect(r.registry.has(OTHER), 'and no other idle key is evicted to make room for one').toBe(true)
    expect(r.registry.keys()).toEqual([OTHER])
  })

  it('E2 the key looked at again is a fresh life, and the same copy lands on it at once', async () => {
    const r = rig()
    await ticks()
    r.registry.dispatch(OTHER, { type: ACTION.DEVICE_KILLED, key: OTHER })
    r.land(r.A())
    await r.out
    expect(r.registry.has(K)).toBe(false)
    expect(await r.persist.refreshDevice(K, { urgent: true }), 'the next look lands the copy').toBe(true)
    expect(r.registry.peek(K).source).toBe('device')
    expect(r.registry.peek(K).bars.length).toBeGreaterThan(0)
  })

  it('E3 CONTROL: the same read on a key that was not evicted joins', async () => {
    const r = rig()
    await ticks()
    r.land(r.A())
    expect(await r.out, 'the read lands').toBe(true)
    expect(r.registry.peek(K).source).toBe('device')
    expect(r.registry.peek(K).bars.length).toBeGreaterThan(0)
  })
})
