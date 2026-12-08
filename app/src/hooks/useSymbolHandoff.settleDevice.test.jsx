// ⭐ (2026-12-08) THE SETTLE COUNTS A DEVICE COPY THAT PAINTS NOW AS WARM. The burst rule (useSymbolSettle.settleAction)
// shows a request inside a burst at once only when its rows are "warm"; the host's test is the legacy mem cache
// (ChartWidget `memHas`), which a device copy never fills. So a row the device would paint at once waited BURST_SETTLE_MS
// anyway (measured on production, 2026-12-08: the 5m chart's record `+120ms outcome=- gate=unasked` on rapid row clicks
// 120-320 ms apart). The settle only decides WHEN a switch is asked; what it paints is still the route's (paintsWholeNow).
//   D1 a request the device paints now (devicePaints on the key the chart reads) is shown at once inside a burst
//   D2 control: one it does not paint still waits BURST_SETTLE_MS (and the rule asked the chart's own key and session)
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const paints = new Set()
const asked = []
vi.mock('../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../data/deviceStore/switch', () => ({ deviceStoreEnabled: () => true }))
vi.mock('../data/barStore/prefetch', () => ({
  peekDisplayable: () => true,
  lakePending: () => false,
  deepPending: () => false,
  holdsBars: () => true,
  heldRows: () => 0,
  noDataNow: () => false,
  deviceHold: () => null,
  deviceVerdict: () => ({ paints: false, reason: 'none', held: 'none' }),
  devicePaints: (sym, tf, opts) => { asked.push([sym, tf, opts?.showExtended]); return paints.has(sym) },
  prepareForDisplay: () => new Promise(() => {}),
  prepareDailyForDisplay: () => new Promise(() => {}),
  prefetchBarsToIDB: () => {},
}))
vi.mock('../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../utils/barsMemCache', () => ({ memPeek: () => null }))
vi.mock('../components/chart/engine/serverCompute', () => ({
  columnsReadyFor: () => true,
  whenColumnsReady: () => Promise.resolve(true),
  warmColumnsFor: () => {},
}))

import useSymbolHandoff from './useSymbolHandoff'
import { BURST_SETTLE_MS, QUIET_MS } from './useSymbolSettle'

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_800_000_000_000); paints.clear(); asked.length = 0 })
afterEach(() => { vi.useRealTimers() })

// the host's own test: nothing is in the legacy mem cache
const settle = { debounceMs: 90, isWarm: () => false }

describe('the settle and a device copy that paints now', () => {
  it('D1 inside a burst, a request the device paints now is shown at once once the last one is BURST_SETTLE_MS old', async () => {
    paints.add('CCC')
    const h = renderHook(({ s }) => useSymbolHandoff(s, '5', { settle, showExtended: false }), { initialProps: { s: 'AAA' } })
    act(() => { h.rerender({ s: 'BBB' }) })                 // quiet: at once
    expect(h.result.current).toBe('BBB')
    await act(async () => { await vi.advanceTimersByTimeAsync(BURST_SETTLE_MS + 10) })
    expect(BURST_SETTLE_MS + 10).toBeLessThan(QUIET_MS)    // still a burst by the clock
    act(() => { h.rerender({ s: 'CCC' }) })
    expect(h.result.current).toBe('CCC')
    expect(asked).toContainEqual(['CCC', '5', false])       // the key the chart reads: its fetch tf and its session
  })

  it('D2 control: a request the device does not paint still waits BURST_SETTLE_MS', async () => {
    const h = renderHook(({ s }) => useSymbolHandoff(s, '5', { settle, showExtended: false }), { initialProps: { s: 'AAA' } })
    act(() => { h.rerender({ s: 'BBB' }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(BURST_SETTLE_MS + 10) })
    act(() => { h.rerender({ s: 'DDD' }) })
    expect(h.result.current).toBe('BBB')
    await act(async () => { await vi.advanceTimersByTimeAsync(BURST_SETTLE_MS + 5) })
    expect(h.result.current).toBe('DDD')
  })
})
