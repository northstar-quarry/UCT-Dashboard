// The measurement-only wait (localStorage `uct.hiddenQuiet.measure`, 2026-12-04): one production build walked at several
// waits. The default is HIDDEN_QUIET_MS; only a whole number 0..220 replaces it, for this page load.
//   M1 no key, an empty key, text, a fraction, a negative, 221: the default
//   M2 '40': whenInputQuiet holds a pass 40 ms after the press, not HIDDEN_QUIET_MS
//   M3 '0': no wait after a handled press (still its own task when not `sync`)
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  whenInputQuiet, noteBoardInput, hiddenQuietMs, HIDDEN_QUIET_MS, HIDDEN_QUIET_MEASURE_KEY,
  __resetHiddenQuietForTests, __resetKeptCatchUpForTests,
} from './boardVisibility'

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.removeItem(HIDDEN_QUIET_MEASURE_KEY)
  __resetHiddenQuietForTests()
  __resetKeptCatchUpForTests()
  vi.stubGlobal('navigator', { ...globalThis.navigator, scheduling: { isInputPending: () => false } })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.removeItem(HIDDEN_QUIET_MEASURE_KEY); __resetHiddenQuietForTests() })

describe('the measurement-only wait', () => {
  it('M1 anything but a whole number 0..220 is the default', () => {
    expect(hiddenQuietMs()).toBe(HIDDEN_QUIET_MS)
    for (const v of ['', 'fast', '40.5', '-1', '221', 'NaN']) {
      localStorage.setItem(HIDDEN_QUIET_MEASURE_KEY, v)
      __resetHiddenQuietForTests()
      expect(hiddenQuietMs(), v).toBe(HIDDEN_QUIET_MS)
    }
  })

  it('M2 the key sets how long a pass is held after a press', () => {
    localStorage.setItem(HIDDEN_QUIET_MEASURE_KEY, '40')
    __resetHiddenQuietForTests()
    expect(hiddenQuietMs()).toBe(40)
    noteBoardInput(Date.now())
    const fn = vi.fn()
    whenInputQuiet(fn, { sync: true })
    vi.advanceTimersByTime(39)
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(2)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('M3 zero: a handled press holds nothing', () => {
    localStorage.setItem(HIDDEN_QUIET_MEASURE_KEY, '0')
    __resetHiddenQuietForTests()
    noteBoardInput(Date.now())
    const fn = vi.fn()
    whenInputQuiet(fn, { sync: true })
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('control: with no key the same press holds the pass HIDDEN_QUIET_MS', () => {
    noteBoardInput(Date.now())
    const fn = vi.fn()
    whenInputQuiet(fn, { sync: true })
    vi.advanceTimersByTime(HIDDEN_QUIET_MS - 1)
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(2)
    expect(fn).toHaveBeenCalledTimes(1)
  })
})
