// ⚡ (2026-11-30, production: a live tick's receive -> first paint p50 ~32 ms on a 1m + 5m board; goal p50 ~15) THE
// DEVELOPING-BAR PAINT NEVER WAITS FOR AN ANIMATION FRAME ON A SHOWN PAGE. The dev channel (wake 'dev': the chart's
// series.update paint) was coalesced to the next requestAnimationFrame, so the paint ran INSIDE a frame callback and
// lightweight-charts' own draw (requestAnimationFrame, asked from inside a frame callback) landed a whole frame later.
//   D1 a shown page: the dev subscriber is called in a microtask of the dispatching task, with no animation frame
//   D2 every change of one task is coalesced into ONE call, with the latest snapshot
//   D3 a hidden page: nothing until an animation frame (no paint is due there)
//   D4 CONTROL: an injected `frame` is still used as given (the tests' and the hosts' seam)
// Synthetic prices only.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createRegistry } from './registry'
import { keyOf } from './types'
import { etUnix } from './__fixtures__/seededSeries'

const DAY = '2026-11-24'
const NOW = etUnix(DAY, 13 * 60 + 5) * 1000 + 20_000
const key = keyOf({ sym: 'GPX', tf: '1' })
const row = (t, c = 10) => ({ t, o: 10, h: 10.5, l: 9.8, c, v: 9 })
const devT = etUnix(DAY, 13 * 60 + 5)
const push = (registry, c, rev) => registry.dispatch(key, { type: 'push-bar', key,
  event: { sym: 'GPX', bar: { t: devT * 1000, o: 10, h: 10.5, l: 9.8, c, v: 9 }, rev } }, { nowMs: NOW, streamLive: true })

let rafQ = []
let hidden = false
beforeEach(() => {
  rafQ = []
  globalThis.requestAnimationFrame = (cb) => { rafQ.push(cb); return rafQ.length }
  hidden = false
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
})
afterEach(() => { delete globalThis.requestAnimationFrame; delete document.hidden })

function world(opts = {}) {
  const registry = createRegistry({ ctx: () => ({ nowMs: NOW }), ...opts })
  registry.acquire(key)
  const rows = []
  for (let m = 9 * 60 + 30; m < 13 * 60 + 5; m++) rows.push(row(etUnix(DAY, m)))
  registry.dispatch(key, { type: 'rest-full', key, payload: { bars: rows, verified_through: devT } }, { nowMs: NOW })
  push(registry, 10.0, NOW)                                 // the forming bar opens (a base change)
  const got = []
  registry.subscribe(key, (s) => got.push(s.developing?.c), { wake: 'dev' })
  return { registry, got }
}

describe('the dev channel paints in the dispatching task on a shown page', () => {
  it('D1 a shown page: called in a microtask, with no animation frame', async () => {
    const { registry, got } = world()
    push(registry, 10.1, NOW + 1)
    expect(got, 'never synchronously inside the dispatch').toEqual([])
    await Promise.resolve()
    expect(got).toEqual([10.1])
    expect(rafQ.length, 'no animation frame asked for').toBe(0)
  })

  it('D2 every change of one task: ONE call with the latest snapshot', async () => {
    const { registry, got } = world()
    push(registry, 10.1, NOW + 1)
    push(registry, 10.2, NOW + 2)
    push(registry, 10.3, NOW + 3)
    await Promise.resolve()
    expect(got).toEqual([10.3])
  })

  it('D3 a hidden page: nothing until an animation frame', async () => {
    const { registry, got } = world()
    hidden = true
    push(registry, 10.1, NOW + 1)
    await Promise.resolve()
    expect(got).toEqual([])
    expect(rafQ.length).toBe(1)
    rafQ.shift()()
    expect(got).toEqual([10.1])
  })

  it('D4 CONTROL: an injected frame is used as given', async () => {
    const q = []
    const { registry, got } = world({ frame: (fn) => q.push(fn) })
    push(registry, 10.1, NOW + 1)
    await Promise.resolve()
    expect(got).toEqual([])
    q.shift()()
    expect(got).toEqual([10.1])
  })
})
