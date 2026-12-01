// ⭐ (2026-12-01, a 1W press downloaded MRVL's whole 60m history lake at +211 ms) A KEY ONLY HIDDEN PANES SHOW OWES ITS DEPTH.
// The double buffer's hidden pane on the habitual 60m subscribed, and every subscribed chart got the lake's depth (its
// prime, its whole-depth join, the answer's older window) inside the press's window. Now:
//   D1 (red first) all subscribers hidden: the first answer lands as any other; no prime, no lake read, no older window
//   D2 the subscriber is shown (the flip): the owed depth runs once presses are quiet (SHOWN_DEPTH_QUIET_MS), in idle time
//   D3 a SHOWN subscriber joining the key pays it too (no key stuck background-only)
//   D4 none shown: once the page has been quiet HIDDEN_DEPTH_QUIET_MS and is idle, ONE older window (the byte cap)
//   D5 a press inside the quiet wait pushes the window later (never inside a press window)
//   D6 CONTROL a shown subscriber: prime at once, the depth on the answer once presses are quiet, in idle time
//   D7 the subscribe's lake load (index._start) is owed for a hidden-only key, loaded for a shown one
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork, HIDDEN_DEPTH_QUIET_MS } from './network'
import { keyOf } from './types'

function rows5(n, end = Date.UTC(2026, 10, 9, 20, 55) / 1000) {
  const out = []
  for (let i = n - 1; i >= 0; i--) { const t = end - i * 300; out.push({ t, o: 100, h: 101, l: 99, c: 100, v: 10 }) }
  return out
}
let input = -Infinity
let idles = []
function world() {
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.UTC(2026, 10, 9, 21, 0) }) })
  const request = vi.fn(async () => ({ ticker: 'SIM', tf: '5', bars: rows5(300) }))
  const history = { olderBars: vi.fn(async () => ({ bars: rows5(2000) })), prime: vi.fn() }
  const net = createNetwork({
    registry, request, history, isHidden: () => false, onVisible: () => () => {},
    idle: (fn) => { idles.push(fn); return () => { idles = idles.filter((f) => f !== fn) } },
    lastInput: () => input, now: () => Date.now(),
  })
  return { registry, request, history, net, key: keyOf({ sym: 'SIM', tf: '5' }) }
}
const runIdle = () => { const q = idles; idles = []; q.forEach((f) => f()) }
const flush = async () => { for (let i = 0; i < 6; i++) { await vi.advanceTimersByTimeAsync(0); await Promise.resolve() } }

beforeEach(() => { vi.useFakeTimers(); input = -Infinity; idles = [] })
afterEach(() => { vi.useRealTimers() })

describe('network: the depth of a key only hidden panes show', () => {
  it('D1 (red first) hidden: the first answer lands; no prime, no lake read, no older window', async () => {
    const w = world()
    const stop = w.net.start(w.key, { hidden: true })
    await flush()
    expect(w.request, 'NON-VACUITY: the first answer was asked').toHaveBeenCalled()
    expect(w.registry.peek(w.key).bars.length, 'the hidden pane has its first answer').toBeGreaterThan(0)
    expect(w.history.prime, 'a hidden-only key primed the lake').not.toHaveBeenCalled()
    expect(w.history.olderBars, 'a hidden-only key read the lake').not.toHaveBeenCalled()
    stop()
  })
  it('D2 the flip: shown, the owed depth runs once presses are quiet, in idle time', async () => {
    const w = world()
    const stop = w.net.start(w.key, { hidden: true })
    await flush()
    stop.setHidden(false)
    await flush()
    runIdle(); await flush()
    expect(w.history.prime).toHaveBeenCalled()
    expect(w.history.olderBars, 'the shown key did not get its depth').toHaveBeenCalled()
    stop()
  })
  it('D3 a shown subscriber joining the key pays it too', async () => {
    const w = world()
    const a = w.net.start(w.key, { hidden: true })
    await flush()
    const b = w.net.start(w.key, { hidden: false })
    await flush()
    runIdle(); await flush()
    expect(w.history.olderBars).toHaveBeenCalled()
    a(); b()
  })
  it('D4 none shown: quiet HIDDEN_DEPTH_QUIET_MS, then idle: one older window', async () => {
    const w = world()
    const stop = w.net.start(w.key, { hidden: true })
    await flush()
    await vi.advanceTimersByTimeAsync(HIDDEN_DEPTH_QUIET_MS - 10)
    expect(idles.length, 'the depth was taken before the page was quiet').toBe(0)
    await vi.advanceTimersByTimeAsync(20)
    expect(idles.length).toBe(1)
    runIdle(); await flush()
    expect(w.history.olderBars).toHaveBeenCalledTimes(1)
    expect(w.history.prime, 'the quiet window is one window, not the lake prime').not.toHaveBeenCalled()
    stop()
  })
  it('D5 a press inside the quiet wait pushes it later', async () => {
    const w = world()
    const stop = w.net.start(w.key, { hidden: true })
    await flush()
    await vi.advanceTimersByTimeAsync(HIDDEN_DEPTH_QUIET_MS - 100)
    input = Date.now()                                   // a press
    await vi.advanceTimersByTimeAsync(200)
    expect(idles.length, 'the depth went just after a press').toBe(0)
    await vi.advanceTimersByTimeAsync(HIDDEN_DEPTH_QUIET_MS)
    expect(idles.length).toBe(1)
    stop()
  })
  it('D6 CONTROL shown: prime at once, the depth on the answer', async () => {
    const w = world()
    const stop = w.net.start(w.key, {})
    expect(w.history.prime).toHaveBeenCalled()
    await flush()
    runIdle(); await flush()
    expect(w.history.olderBars).toHaveBeenCalled()
    stop()
  })
  it('D7 the subscribe lake load: owed for a hidden-only key, loaded for a shown one', async () => {
    const w = world()
    const stop = w.net.start(w.key, { hidden: true })
    await w.net.lakeSeedOnSubscribe(w.key)
    expect(w.history.olderBars).not.toHaveBeenCalled()
    stop.setHidden(false)
    await flush()
    runIdle(); await flush()
    expect(w.history.olderBars).toHaveBeenCalled()
    stop()
  })
})
