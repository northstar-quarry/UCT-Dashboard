// ⭐ (2026-12-22, cloud A/B c-tfr of PR #5857) afterSwitchesDrawn: `cb` once no switch is waiting for its frame, at THE STAMP
// of the last one (after its count), never in the idle time a switch leaves between its press and its frame. The bars store's
// held background window waits on it (data/barStore/network afterPressDrawn; its rails: network.idleLand.test.js).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  SWITCH_SPEED_GLOBAL, switchObserver, chartPainted, peekSwitchCounts, afterSwitchesDrawn,
  __resetSwitchSpeedForTests, __setSwitchClockForTests,
} from './switchSpeed'

const SCOPE = { board: 1 }
let frames
let clock

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  __resetSwitchSpeedForTests()
  frames = []
  clock = 0
  __setSwitchClockForTests(() => clock)
  vi.stubGlobal('requestAnimationFrame', (cb) => { frames.push(cb); return frames.length })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); __resetSwitchSpeedForTests() })

const member = (tf = '5') => ({ key: {}, tf: () => tf })
/** An ArrowDown whose handler switches `m` (group `g`) to `sym`, in the press's own task; returns the press time. */
function arrow(sym, m, g = 'charts:A') {
  let t0 = null
  const ev = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })
  document.body.addEventListener('keydown', () => { switchObserver.press(SCOPE, g, sym, new Map([[1, m]])); t0 = ev.timeStamp }, { once: true })
  document.body.dispatchEvent(ev)
  return t0
}
/** The frame: the microtask that asks for it, then every callback asked for, with the clock at `at`. */
async function frame(at) {
  await Promise.resolve()
  await Promise.resolve()
  clock = at
  const run = frames.splice(0)
  run.forEach((cb) => cb(at))
  return run.length
}
const samples = () => (peekSwitchCounts()?.cells || []).reduce((n, c) => n + c.slice(5).reduce((a, b) => a + b, 0), 0)

describe('afterSwitchesDrawn', () => {
  it('nothing waiting for a frame: `cb` after the current task (never in it), once', async () => {
    const cb = vi.fn()
    afterSwitchesDrawn(cb)
    expect(cb).not.toHaveBeenCalled()                  // a press's capture listener asks before its handler runs
    await vi.advanceTimersByTimeAsync(0)
    expect(cb).toHaveBeenCalledTimes(1)
    await frame(10)
    await vi.advanceTimersByTimeAsync(100)
    expect(cb).toHaveBeenCalledTimes(1)
  })

  it('a switch waiting: `cb` at its STAMP, after its count; not at the timer, not when its chart drew', async () => {
    const m = member()
    const seen = []
    const cb = vi.fn(() => seen.push(samples()))
    afterSwitchesDrawn(cb)                             // asked in the press's capture listener...
    const t0 = arrow('NVDA', m)                        // ...its handler begins the switch
    await vi.advanceTimersByTimeAsync(0)
    expect(cb).not.toHaveBeenCalled()                  // the switch waits for its frame
    await vi.advanceTimersByTimeAsync(300)             // its preparation: a read, idle time
    expect(cb).not.toHaveBeenCalled()
    chartPainted(m.key, 'NVDA', 300, 'full')
    expect(cb).not.toHaveBeenCalled()                  // drawn, not stamped
    expect(await frame(t0 + 45)).toBe(1)
    expect(cb).toHaveBeenCalledTimes(1)
    expect(seen).toEqual([1])                          // the sample was counted before `cb` ran
  })

  it('two switches waiting (two groups): `cb` only when the LAST has its stamp', async () => {
    const a = member(), b = member('D')
    const cb = vi.fn()
    afterSwitchesDrawn(cb)
    const t0 = arrow('AAA', a, 'charts:A')
    arrow('AAA', b, 'charts:B')
    await vi.advanceTimersByTimeAsync(0)
    chartPainted(a.key, 'AAA', 300, 'full')
    await frame(t0 + 30)
    expect(cb).not.toHaveBeenCalled()                  // charts:B still waits
    chartPainted(b.key, 'AAA', 300, 'full')
    await frame(t0 + 60)
    expect(cb).toHaveBeenCalledTimes(1)
  })

  it('a newer press replacing the waiting switch: `cb` waits for the NEWER one\'s stamp', async () => {
    const m = member()
    const cb = vi.fn()
    afterSwitchesDrawn(cb)
    arrow('AAA', m)
    await vi.advanceTimersByTimeAsync(0)
    const t1 = arrow('BBB', m)                         // the next arrow before AAA drew: superseded
    chartPainted(m.key, 'AAA', 300, 'full')            // (the old symbol's pass: not the answer)
    await frame(t1 + 5)
    expect(cb).not.toHaveBeenCalled()
    chartPainted(m.key, 'BBB', 300, 'full')
    await frame(t1 + 40)
    expect(cb).toHaveBeenCalledTimes(1)
  })

  it('the page hidden while a switch waits (no frame comes): `cb` at once', async () => {
    const cb = vi.fn()
    afterSwitchesDrawn(cb)
    arrow('AAA', member())
    await vi.advanceTimersByTimeAsync(0)
    expect(cb).not.toHaveBeenCalled()
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    try { document.dispatchEvent(new Event('visibilitychange')) } finally { delete document.visibilityState }
    expect(cb).toHaveBeenCalledTimes(1)
  })

  it('cancel, before its first look or while it waits: never', async () => {
    const m = member()
    const early = vi.fn(), late = vi.fn()
    afterSwitchesDrawn(early)()
    const cancelLate = afterSwitchesDrawn(late)
    const t0 = arrow('AAA', m)
    await vi.advanceTimersByTimeAsync(0)
    cancelLate()
    chartPainted(m.key, 'AAA', 300, 'full')
    await frame(t0 + 30)
    await vi.advanceTimersByTimeAsync(100)
    expect(early).not.toHaveBeenCalled()
    expect(late).not.toHaveBeenCalled()
  })

  it('is on the instrument\'s global as `drawn` (the bars store finds it there and never imports this module)', () => {
    expect(window[SWITCH_SPEED_GLOBAL].drawn).toBe(afterSwitchesDrawn)
  })
})
