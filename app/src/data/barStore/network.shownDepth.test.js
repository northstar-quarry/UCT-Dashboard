// ⭐⭐ (2026-12-01, the 9-chart board) A SHOWN KEY'S DEPTH WAITS FOR THE PRESSES TO STOP (network SHOWN_DEPTH_QUIET_MS).
// After every arrow press ~950 ms of the main thread went to long frames: each chart's depth for the row it had just
// switched to (the subscribe's lake join, the first answer's older window) landed inside the member's next press.
//   S1 (red first) shown: the first answer lands; no lake read until the page has been free of presses that long, then idle
//   S2 a press inside the wait pushes it later; one at the idle turn sends it back to waiting
//   S3 the subscribe's lake load: deferred for a shown key that paints rows; a key with NO rows (awaited) loads now
//   S4 a scroll the member makes (an 'urgent' window) is not held by the wait
//   S5 the chart left during the wait: nothing is read for it
//   S6 every subscriber went hidden during the wait: the depth is owed the hidden way (paid on the next show)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, SHOWN_DEPTH_QUIET_MS } from './network'
import { keyOf } from './types'

function rows5(n, end = Date.UTC(2026, 10, 9, 20, 55) / 1000) {
  const out = []
  for (let i = n - 1; i >= 0; i--) { const t = end - i * 300; out.push({ t, o: 100, h: 101, l: 99, c: 100, v: 10 }) }
  return out
}
let press = -Infinity
let idles = []
function world() {
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.UTC(2026, 10, 9, 21, 0) }) })
  const request = vi.fn(async () => ({ ticker: 'SIM', tf: '5', bars: rows5(300) }))
  const history = { olderBars: vi.fn(async () => ({ bars: rows5(2000) })), prime: vi.fn() }
  const net = createNetwork({
    registry, request, history, isHidden: () => false, onVisible: () => () => {},
    idle: (fn) => { idles.push(fn); return () => { idles = idles.filter((f) => f !== fn) } },
    lastInput: () => -Infinity, lastPress: () => press, now: () => Date.now(),
  })
  return { registry, request, history, net, key: keyOf({ sym: 'SIM', tf: '5' }) }
}
const runIdle = () => { const q = idles; idles = []; q.forEach((f) => f()) }
const flush = async () => { for (let i = 0; i < 6; i++) { await vi.advanceTimersByTimeAsync(0); await Promise.resolve() } }

beforeEach(() => { vi.useFakeTimers(); press = -Infinity; idles = [] })
afterEach(() => { vi.useRealTimers() })

describe('network: a shown key\'s depth waits until presses are quiet', () => {
  it('S1 (red first) shown: the first answer lands; the depth only after SHOWN_DEPTH_QUIET_MS of no press, then idle', async () => {
    const w = world()
    press = Date.now()                                   // the press that switched the chart
    const stop = w.net.start(w.key, {})
    await flush()
    expect(w.request, 'NON-VACUITY: the first answer was asked').toHaveBeenCalled()
    expect(w.registry.peek(w.key).bars.length, 'the shown chart has its first answer').toBeGreaterThan(0)
    expect(w.history.olderBars, 'the depth landed inside the press window').not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(SHOWN_DEPTH_QUIET_MS - 50)
    expect(idles.length, 'the depth was taken before presses were quiet').toBe(0)
    await vi.advanceTimersByTimeAsync(100)
    expect(idles.length).toBe(1)
    runIdle(); await flush()
    expect(w.history.olderBars, 'the depth never came').toHaveBeenCalled()
    stop()
  })
  it('S2 a press inside the wait pushes it later; one at the idle turn sends it back to waiting', async () => {
    const w = world()
    press = Date.now()
    const stop = w.net.start(w.key, {})
    await flush()
    await vi.advanceTimersByTimeAsync(SHOWN_DEPTH_QUIET_MS - 100)
    press = Date.now()                                   // the member presses again
    await vi.advanceTimersByTimeAsync(200)
    expect(idles.length, 'the depth went just after a press').toBe(0)
    await vi.advanceTimersByTimeAsync(SHOWN_DEPTH_QUIET_MS)
    expect(idles.length).toBe(1)
    press = Date.now()                                   // a press while idle time was awaited
    runIdle(); await flush()
    expect(w.history.olderBars, 'the depth landed on a press').not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(SHOWN_DEPTH_QUIET_MS + 10)
    runIdle(); await flush()
    expect(w.history.olderBars).toHaveBeenCalled()
    stop()
  })
  it('S3 the subscribe lake load: deferred for a shown key with rows; a key with no rows (awaited) loads now', async () => {
    const w = world()
    press = Date.now()
    const stop = w.net.start(w.key, {})
    await flush()
    await w.net.lakeSeedOnSubscribe(w.key, { awaited: false })
    expect(w.history.olderBars, 'a deepening of a key that paints landed in the press window').not.toHaveBeenCalled()
    stop()
    const w2 = world()
    const stop2 = w2.net.start(w2.key, {})                 // no rows yet: its paint waits on the lake
    await w2.net.lakeSeedOnSubscribe(w2.key, { awaited: true })
    expect(w2.history.olderBars, 'CONTROL: a key with no rows must load the lake now').toHaveBeenCalled()
    stop2()
  })
  it('S4 a scroll the member makes is not held by the wait', async () => {
    const w = world()
    press = Date.now()
    const stop = w.net.start(w.key, {})
    await flush()
    const res = w.net.scrollBack(w.key)                  // 'urgent' (the default)
    await flush()
    await res
    expect(w.history.olderBars).toHaveBeenCalled()
    stop()
  })
  it('S5 the chart left during the wait: nothing is read for it', async () => {
    const w = world()
    press = Date.now()
    const stop = w.net.start(w.key, {})
    await flush()
    stop()
    await vi.advanceTimersByTimeAsync(SHOWN_DEPTH_QUIET_MS + 50)
    runIdle(); await flush()
    expect(w.history.olderBars).not.toHaveBeenCalled()
  })
  it('S6 hidden during the wait: owed, paid on the next show', async () => {
    const w = world()
    press = Date.now()
    const stop = w.net.start(w.key, {})
    await flush()
    stop.setHidden(true)
    await vi.advanceTimersByTimeAsync(SHOWN_DEPTH_QUIET_MS + 50)
    expect(w.history.olderBars, 'a hidden key read its depth').not.toHaveBeenCalled()
    stop.setHidden(false)
    await flush()
    await vi.advanceTimersByTimeAsync(SHOWN_DEPTH_QUIET_MS + 50)
    runIdle(); await flush()
    expect(w.history.olderBars).toHaveBeenCalled()
    stop()
  })
})
