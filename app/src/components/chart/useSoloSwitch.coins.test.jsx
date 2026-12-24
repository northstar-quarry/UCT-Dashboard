// A coin under the pointer is asked for before the click (2026-12-23): no pack holds coins, so the device read alone found
// nothing and every coin's first chart waited out the whole trip.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook } from '@testing-library/react'

const bars = vi.hoisted(() => ({ warmTypedSymbol: vi.fn(), prepareTypedDaily: vi.fn(), deviceWarm: vi.fn(() => Promise.resolve(true)) }))
const device = vi.hoisted(() => ({ on: true }))
vi.mock('../../data/barStore/prefetch', () => ({
  ...bars, warmTypedCandidates: vi.fn(),
}))
vi.mock('../../hooks/useSymbolHandoff', () => ({ default: (s) => s }))
vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../data/deviceStore/switch', () => ({ deviceStoreEnabled: () => device.on }))

import useSoloSwitch, { COIN_REST_MS } from './useSoloSwitch'

const prime = (tf = 'D', shown = 'NVDA') => renderHook(() => useSoloSwitch(shown, tf, { current: false })).result.current.primeSym
const asked = () => bars.warmTypedSymbol.mock.calls.map((c) => [c[0], c[1]])

beforeEach(() => { vi.useFakeTimers(); device.on = true; bars.warmTypedSymbol.mockClear(); bars.prepareTypedDaily.mockClear(); bars.deviceWarm.mockClear() })
afterEach(() => vi.useRealTimers())

describe('a coin under the pointer', () => {
  it("is asked for on the chart's own timeframe once the pointer rests on it", () => {
    prime('5')('solusd')
    expect(asked()).toEqual([])
    vi.advanceTimersByTime(COIN_REST_MS)
    expect(asked()).toEqual([['SOLUSD', '5']])
    expect(bars.warmTypedSymbol.mock.calls[0][2], 'a coin has no session: every hour').toMatchObject({ showExtended: true })
    expect(bars.prepareTypedDaily).not.toHaveBeenCalled()
  })
  it('on a daily chart the history its view waits for is asked with it', () => {
    prime('D')('SOLUSD')
    vi.advanceTimersByTime(COIN_REST_MS)
    expect(asked()).toEqual([['SOLUSD', 'D']])
    expect(bars.prepareTypedDaily.mock.calls.map((c) => [c[0], c[1]])).toEqual([['SOLUSD', 'D']])
  })
  it('a pointer swept down the board asks only for the row it stops on', () => {
    const p = prime()
    for (const s of ['BTCUSD', 'ETHUSD', 'BNBUSD', 'XRPUSD']) { p(s); vi.advanceTimersByTime(COIN_REST_MS - 1) }
    vi.advanceTimersByTime(COIN_REST_MS)
    expect(asked()).toEqual([['XRPUSD', 'D']])
  })
  it('a stock passed after a coin drops the coin; a stock itself is read from the device, never asked', () => {
    const p = prime()
    p('BTCUSD'); p('AAPL')
    vi.advanceTimersByTime(COIN_REST_MS * 3)
    expect(asked()).toEqual([])
    expect(bars.deviceWarm.mock.calls.map((c) => c[0])).toContain('BTCUSD')
  })
  it('a coin already on the chart is not asked again; one is asked where the device store is off', () => {
    prime('D', 'BTCUSD')('BTCUSD')
    vi.advanceTimersByTime(COIN_REST_MS)
    expect(asked()).toEqual([])
    device.on = false
    prime()('BTCUSD')
    vi.advanceTimersByTime(COIN_REST_MS)
    expect(asked()).toEqual([['BTCUSD', 'D']])
    expect(bars.deviceWarm).not.toHaveBeenCalled()
  })
})
