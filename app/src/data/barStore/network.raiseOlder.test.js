// (2026-12-28, the dates-and-ranges build 2) A MEMBER WAITS ON AN OLDER WINDOW ALREADY ON ITS WAY (network raiseOlder: a range button
// pressed, or the pointer resting on it). The resting chart's window ('grid') joins in idle time, up to a second after its
// bytes came: raised, one waiting for idle joins now, one still on its way joins as it arrives; nothing is asked, and once
// released a window waits for idle again.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork } from './network'
import { keyOf } from './types'
import { bucketStartUnix } from '../../components/chart/barTime'
import { bucketEndUnix } from '../../components/chart/liveBuckets'

const T0 = Date.UTC(2026, 10, 10, 15, 0)
const OPEN = Date.UTC(2026, 10, 10, 14, 30) / 1000
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0) })
afterEach(() => { vi.useRealTimers() })
const key = keyOf({ sym: 'SIM', tf: '5' })

/** A chart on `key`, answered; `olderBars` takes 5 ms; idle callbacks run only when the test says so. */
async function world() {
  const idleQ = []
  const idle = (fn) => { const job = { fn, live: true }; idleQ.push(job); return () => { job.live = false } }
  const request = vi.fn(async () => {
    const now = Math.floor(Date.now() / 1000)
    const bars = []
    for (let t = OPEN; t <= now; t = bucketEndUnix(t, 5, {})) bars.push({ t: bucketStartUnix(t, 5, {}), o: 100, h: 101, l: 99, c: 100.5, v: 10 })
    return { bars, contract: 1, grid: 'eth-clock', session: 'rth', cache_key: 'b1:SIM:5:eth-clock', series_rev: Date.now(), history_rev: 1,
      verified_through: now, complete_through: now - 60, developing: null, tail_status: 'verified' }
  })
  const history = { olderBars: vi.fn(async (_k, t) => {
    await new Promise((r) => setTimeout(r, 5))
    return { bars: [...[3, 2, 1].map((i) => ({ t: t - 300 * i, o: 100, h: 101, l: 99, c: 100.4, v: 5 })), { t, o: 100, h: 101, l: 99, c: 100.5, v: 5 }], exhausted: false }
  }), raise: vi.fn() }
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const net = createNetwork({ registry, request, history, idle, isHidden: () => false, onVisible: () => () => {} })
  registry.acquire(key)
  const stop = net.start(key)
  await vi.advanceTimersByTimeAsync(50)
  for (let i = 0; i < 3; i++) { for (const j of idleQ.splice(0)) if (j.live) j.fn(); await vi.advanceTimersByTimeAsync(20) }   // (the chart's own depth is in)
  const oldest = () => registry.getSnapshot(key).bars[0].t
  return { net, history, oldest, stop, from: oldest() }
}

describe('raiseOlder', () => {
  it('a window whose bytes wait for idle joins at once; nothing is asked for it', async () => {
    const w = await world()
    w.net.scrollBack(key, { priority: 'grid' })
    await vi.advanceTimersByTimeAsync(20)
    expect(w.oldest(), 'NON-VACUITY: it waits for idle').toBe(w.from)
    const asks = w.history.olderBars.mock.calls.length
    const release = w.net.raiseOlder(key)
    expect(w.oldest()).toBe(w.from - 900)
    expect(w.history.olderBars.mock.calls.length).toBe(asks)
    expect(w.history.raise, 'its pieces go at a waiting chart\'s rank').toHaveBeenCalled()
    release(); w.stop()
  })
  it('one still on its way joins as it arrives; after the release the next waits for idle again', async () => {
    const w = await world()
    w.net.scrollBack(key, { priority: 'grid' })
    const release = w.net.raiseOlder(key)
    expect(w.oldest()).toBe(w.from)
    await vi.advanceTimersByTimeAsync(20)
    expect(w.oldest()).toBe(w.from - 900)
    release(); release()                                               // (twice: once)
    w.net.scrollBack(key, { priority: 'grid' })
    await vi.advanceTimersByTimeAsync(20)
    expect(w.oldest(), 'joined at once with nobody waiting').toBe(w.from - 900)
    w.stop()
  })
  it('an unknown key: a release that does nothing', async () => {
    const w = await world()
    expect(() => w.net.raiseOlder('NOPE_5')()).not.toThrow()
    w.stop()
  })
})
