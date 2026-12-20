// (2026-12-19, perf/typed-stale-prefix) A HELD WARM READ ITS CALLER GAVE UP READS NOTHING. The typed candidate pool
// (prefetch warmTypedCandidates) re-ranks on every key; its hydrates (IndexedDB reads, rows built ahead, dispatches) landed
// between the keys, in front of the reply to the member's own device read of the top name (~100 ms of page-queue wait,
// client.opTimes `dl`). They are now WARM reads, held for input quiet, under the candidate's own abort signal:
//   X1 an aborted held warm read reads nothing when its turn comes (no IndexedDB read), and the gate's next held read goes
//   X2 CONTROL: the same held read, not aborted, reads at the release
//   X3 a read that is not held ignores the signal (a display may wait on it): it reads at once
//   X4 a held warm's device copy is applied only once its hold ends, and never once aborted (the device read itself leaves now)
//   X5 CONTROL for X4: not aborted, the device copy is applied at the release
// All prices are synthetic.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createPersist } from './persist'
import { INPUT_QUIET_MS } from './inputQuiet'
import { keyOf } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { etUnix } from './__fixtures__/seededSeries'
import { isHolidayISO } from '../../utils/marketSession'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

function sessions(days) {
  const dates = []
  for (let d = new Date(Date.UTC(2026, 10, 10)); dates.length < days; d = new Date(d.getTime() - 86400000)) {
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6 && !isHolidayISO(d.toISOString().slice(0, 10))) dates.unshift(d.toISOString().slice(0, 10))
  }
  const out = []
  for (const iso of dates) for (let m = 570; m < 960; m += 5) { const i = out.length; const c = 50 + (i % 37) * 0.01; out.push({ t: etUnix(iso, m), o: c, h: c + 0.05, l: c - 0.05, c, v: 100 + i }) }
  return out
}
const NOW = Date.UTC(2026, 10, 10, 23, 0)                    // Tue 18:00 ET
const ROWS = sessions(4)
const K = keyOf({ sym: 'AAA', tf: '5' })
const K2 = keyOf({ sym: 'BBB', tf: '5' })
const HIT = { rows: ROWS, n: ROWS.length, through: ROWS.at(-1).t + 300, savedAt: NOW, lastT: ROWS.at(-1).t, wholeFrom: null }
const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve() }

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

function rig({ device = null } = {}) {
  const clock = { input: -Infinity }
  const registry = createRegistry({ ctx: () => ({ nowMs: NOW }) })
  const io = {
    memPeekEntry: vi.fn(() => null),
    memPutMonotonic: vi.fn(() => {}),
    idbGet: vi.fn(async () => null),
    idbGetHistoryEntry: vi.fn(async () => null),
    idbPutMonotonic: vi.fn(async () => null),
    idbPutHistory: vi.fn(async () => null),
  }
  const persist = createPersist({ registry, io, device, idle: () => {}, lastInput: () => clock.input })
  const press = (agoMs = 0) => { clock.input = Date.now() - agoMs }
  const readsOf = (sym) => io.idbGet.mock.calls.filter(([s]) => s === sym).length
  return { registry, io, persist, press, readsOf }
}

describe('a held warm read its caller gave up reads nothing', () => {
  it('X1 aborted while held: no IndexedDB read at its turn, and the next held read goes', async () => {
    const r = rig()
    r.press()
    const ctl = new AbortController()
    const a = r.persist.hydrate(K, { warm: true, signal: ctl.signal })
    const b = r.persist.hydrate(K2, { warm: true })
    await settle()
    expect(r.persist.quietStats().held, 'NON-VACUITY: both held').toBe(2)
    ctl.abort()
    await vi.advanceTimersByTimeAsync(INPUT_QUIET_MS)
    await a
    await settle()
    expect(r.readsOf('AAA')).toBe(0)
    expect(r.io.idbGetHistoryEntry.mock.calls.filter(([s]) => s === 'AAA')).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    await b
    expect(r.readsOf('BBB'), 'the gate moved on at once').toBe(1)
  })

  it('X2 CONTROL: not aborted, the held read reads at the release', async () => {
    const r = rig()
    r.press()
    const ctl = new AbortController()
    const a = r.persist.hydrate(K, { warm: true, signal: ctl.signal })
    await settle()
    expect(r.readsOf('AAA')).toBe(0)
    await vi.advanceTimersByTimeAsync(INPUT_QUIET_MS)
    await a
    expect(r.readsOf('AAA')).toBe(1)
  })

  it('X3 a read that is not held ignores the signal', async () => {
    const r = rig()
    r.press()
    const ctl = new AbortController()
    ctl.abort()
    await r.persist.hydrate(K, { signal: ctl.signal })
    expect(r.readsOf('AAA'), 'not warm: read at once, abort or not').toBe(1)
  })

  it('X4 + X5 a held warm device copy: applied at the release, never once aborted; the read leaves at once', async () => {
    for (const abort of [false, true]) {
      const device = { peek: vi.fn(() => null), read: vi.fn(async () => HIT) }
      const r = rig({ device })
      r.press()
      const ctl = new AbortController()
      const a = r.persist.hydrate(K, { warm: true, signal: ctl.signal })
      await settle()
      expect(device.read, 'the device read leaves now').toHaveBeenCalledTimes(1)
      expect(r.registry.peek(K)?.source ?? null, 'nothing applied while held').not.toBe('device')
      if (abort) ctl.abort()
      await vi.advanceTimersByTimeAsync(INPUT_QUIET_MS)
      await a
      await settle()
      const src = r.registry.peek(K)?.source ?? null
      if (abort) expect(src, 'aborted: the copy is never applied').not.toBe('device')
      else expect(src, 'CONTROL: applied at the release').toBe('device')
    }
  })
})
