// ⛔ (2026-12-28) THE RESEND CHUNK'S IDLE TIMER OUTLIVED ITS PAGE. `idleWarmResender` arms one 2 s timer per page and nothing cleared it:
// a test file that ended sooner left it to a worker whose `window` was gone, and "window is not defined" marked shards red
// with every test green (seen in ChartSettingsModal.markers.test and StockChart.coveringJoin.test).
//   G1 the last hook unmounts before the timer: nothing is loaded
//   G2 the page is gone while a hook is still mounted: the timer does nothing and throws nothing
//   G3 CONTROL one of two hooks unmounts: the load is the page's, and still comes, once
// (its own file: the timer is armed once per page. The cases run in order.)
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import usePreferences, { __resetRevisionStateForTests, __setResendTimingForTests, __setResendLoaderForTests } from './usePreferences'

let loads = 0
beforeAll(() => {
  __resetRevisionStateForTests()
  __setResendTimingForTests({ warm: 40 })
  __setResendLoaderForTests(() => { loads += 1; return vi.importActual('./prefsResend') })
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) })))
  vi.stubGlobal('requestIdleCallback', undefined)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => { expect(globalThis.window, 'the page is back').toBeDefined() })
afterAll(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  __setResendTimingForTests(null)
  __setResendLoaderForTests(null)
  __resetRevisionStateForTests()
})

describe('the idle load ends with the page', () => {
  it('G1 the last hook unmounts first: nothing is loaded', () => {
    const a = renderHook(() => usePreferences())
    a.unmount()
    vi.advanceTimersByTime(200)
    expect(loads).toBe(0)
  })
  it('G2 the page is gone while a hook is mounted: nothing is thrown and nothing is loaded', () => {
    const a = renderHook(() => usePreferences())
    const page = globalThis.window
    globalThis.window = undefined
    let threw = null
    try { vi.advanceTimersByTime(200) } catch (e) { threw = e } finally { globalThis.window = page }
    expect(threw).toBeNull()
    expect(loads).toBe(0)
    a.unmount()
  })
  it('G3 CONTROL one of two hooks unmounts: the load still comes, once', () => {
    const a = renderHook(() => usePreferences())
    const b = renderHook(() => usePreferences())
    a.unmount()
    vi.advanceTimersByTime(20)
    expect(loads, 'not on the first open').toBe(0)
    vi.advanceTimersByTime(200)
    expect(loads).toBe(1)
    b.unmount()
    renderHook(() => usePreferences()).unmount()
    vi.advanceTimersByTime(200)
    expect(loads, 'asked again').toBe(1)
  })
})
