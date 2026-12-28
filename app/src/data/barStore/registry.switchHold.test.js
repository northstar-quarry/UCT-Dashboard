// ⭐⭐ (2026-12-21, RTH switch profiles) THE DEVELOPING-BAR PAINT WAITS FOR A SWITCH IN FLIGHT; THE STORE NEVER DOES
// (registry defaultDevTick + lib/switchHold).
//   W1 a switch in flight: the frame is in the store AT ONCE (getSnapshot: the newest forming bar, what the switched-to
//      chart renders), the dev subscriber's paint is not called, not even after the microtasks
//   W2 the switch's end: ONE paint, in the next task, with the LATEST forming bar (every tick of the switch coalesced)
//   W3 CONTROL: no switch in flight: the paint comes in a microtask, as before (registry.devTick D1)
//   W4 a switch that never reports: the paint comes at TICK_HOLD_MAX_MS
// Synthetic prices only.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { keyOf } from './types'
import { etUnix } from './__fixtures__/seededSeries'
import { TICK_HOLD_MAX_MS, switchHoldOpen, switchHoldDone, __resetSwitchHoldForTests } from '../../lib/switchHold'

const DAY = '2026-11-24'
const NOW = etUnix(DAY, 13 * 60 + 5) * 1000 + 20_000
const key = keyOf({ sym: 'GPX', tf: '1' })
const row = (t, c = 10) => ({ t, o: 10, h: 10.5, l: 9.8, c, v: 9 })
const devT = etUnix(DAY, 13 * 60 + 5)
const push = (registry, c, rev) => registry.dispatch(key, { type: 'push-bar', key,
  event: { sym: 'GPX', bar: { t: devT * 1000, o: 10, h: 10.5, l: 9.8, c, v: 9 }, rev } }, { nowMs: NOW, streamLive: true })

beforeEach(() => { vi.useFakeTimers(); __resetSwitchHoldForTests(() => Date.now()) })
afterEach(() => { __resetSwitchHoldForTests(); vi.useRealTimers() })

function world() {
  const registry = createRegistry({ ctx: () => ({ nowMs: NOW }) })
  registry.acquire(key)
  const rows = []
  for (let m = 9 * 60 + 30; m < 13 * 60 + 5; m++) rows.push(row(etUnix(DAY, m)))
  registry.dispatch(key, { type: 'rest-full', key, payload: { bars: rows, verified_through: devT } }, { nowMs: NOW })
  push(registry, 10.0, NOW)                                 // the forming bar opens (a base change)
  const got = []
  registry.subscribe(key, (s) => got.push(s.developing?.c), { wake: 'dev' })
  return { registry, got }
}
const microtasks = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }

describe('a live tick during a switch: in the store at once, painted after the switch', () => {
  it('W1 + W2 held while the switch is in flight, then ONE paint with the latest bar', async () => {
    const { registry, got } = world()
    switchHoldOpen('charts:A')
    push(registry, 10.1, NOW + 1)
    expect(registry.getSnapshot(key).developing.c, 'the store holds the tick at once').toBe(10.1)
    await microtasks()
    push(registry, 10.2, NOW + 2)
    expect(registry.getSnapshot(key).developing.c).toBe(10.2)
    await microtasks()
    vi.advanceTimersByTime(50)
    expect(got, 'no paint while the switch is in flight').toEqual([])
    switchHoldDone('charts:A')
    await microtasks()
    expect(got, 'not inside the switch end itself').toEqual([])
    vi.advanceTimersByTime(0)
    expect(got).toEqual([10.2])
    vi.advanceTimersByTime(20)                              // (past DEV_MICROTASK_MIN_MS: the next tick is a microtask again)
    push(registry, 10.3, NOW + 3)
    await microtasks()
    expect(got, 'after the switch: a microtask, as before').toEqual([10.2, 10.3])
  })

  it('W3 CONTROL: no switch in flight, the paint comes in a microtask', async () => {
    const { registry, got } = world()
    push(registry, 10.1, NOW + 1)
    await microtasks()
    expect(got).toEqual([10.1])
  })

  it('W4 a switch that never reports: the paint comes at its cap', async () => {
    const { registry, got } = world()
    switchHoldOpen('charts:A')
    push(registry, 10.1, NOW + 1)
    await microtasks()
    vi.advanceTimersByTime(TICK_HOLD_MAX_MS - 1)
    expect(got).toEqual([])
    vi.advanceTimersByTime(1)
    expect(got).toEqual([10.1])
  })
})
