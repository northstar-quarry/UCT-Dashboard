// The switch-speed instrument drives lib/switchHold: a press opens the hold in its own handler, the frame it is stamped in
// ends it (the held paints run in the task after), a superseding press keeps it, a hidden page ends it.
//   K1 a press: held from its handler until its stamp frame; released after it
//   K2 CONTROL: a symbol change with no input in flight (not a press) holds nothing
//   K3 a press the page left (hidden): released
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { switchObserver, chartPainted, __resetSwitchSpeedForTests } from './switchSpeed'
import { switchHeld, afterSwitchPaint, __resetSwitchHoldForTests } from './switchHold'

const G = 'charts:A'
let frames
beforeEach(() => {
  __resetSwitchSpeedForTests()
  __resetSwitchHoldForTests(() => Date.now())
  frames = []
  vi.stubGlobal('requestAnimationFrame', (cb) => { frames.push(cb); return frames.length })
})
afterEach(() => { vi.unstubAllGlobals(); __resetSwitchSpeedForTests(); __resetSwitchHoldForTests(); vi.useRealTimers() })

const member = (tf = '30') => ({ key: {}, tf: () => tf })
function arrow(sym, members) {
  const ev = new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown' })
  document.body.addEventListener('keydown', () => switchObserver.press({ board: 1 }, G, sym, members), { once: true })
  document.body.dispatchEvent(ev)
}
async function frame() { await Promise.resolve(); await Promise.resolve(); frames.splice(0).forEach((cb) => cb(0)) }

describe('the press holds the live paints until its frame', () => {
  it('K1 held from the press to its stamp frame, released in the task after', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const m = member()
    arrow('AAA', new Map([[1, m]]))
    expect(switchHeld()).toBe(true)
    const fn = vi.fn()
    expect(afterSwitchPaint(fn)).toBe(true)
    chartPainted(m.key, 'AAA', 100, 'full')
    expect(switchHeld(), 'drawn, but its frame not stamped yet').toBe(true)
    await frame()
    expect(switchHeld()).toBe(false)
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(0)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('K2 CONTROL: no input in flight, nothing held', () => {
    switchObserver.press({ board: 1 }, G, 'AAA', new Map([[1, member()]]))
    expect(switchHeld()).toBe(false)
  })

  it('K3 a hidden page ends the hold', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    arrow('AAA', new Map([[1, member()]]))
    const fn = vi.fn()
    afterSwitchPaint(fn)
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    delete document.visibilityState
    expect(switchHeld()).toBe(false)
    vi.advanceTimersByTime(0)
    expect(fn).toHaveBeenCalledTimes(1)
  })
})
