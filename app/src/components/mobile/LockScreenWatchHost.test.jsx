import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, waitFor } from '@testing-library/react'

const prices = { current: {} }
const priceSubs = []
vi.mock('../../hooks/useRealtimePrices', () => ({
  default: (tickers) => { priceSubs.push([...tickers]); return { prices: prices.current } },
}))
vi.mock('../../hooks/useWatchlistAlerts', () => ({ default: () => ({ alerts: [] }) }))
const listeners = { change: null, resume: null }
vi.mock('../../lib/nativeBridge', async (orig) => ({
  ...(await orig()),
  hasNativeCapability: vi.fn((name) => name === 'live-activity'),
  getLiveWatchState: vi.fn(async () => null),
  updateLiveWatch: vi.fn(async () => ({ active: true })),
  onLiveWatchChange: vi.fn((cb) => { listeners.change = cb; return () => { listeners.change = null } }),
  onAppResume: vi.fn((cb) => { listeners.resume = cb; return () => { listeners.resume = null } }),
}))

import * as bridge from '../../lib/nativeBridge'
import { MIN_FEED_MS, __resetLockScreenWatchForTest, getWatch } from '../../lib/lockScreenWatch'
import LockScreenWatchHost from './LockScreenWatchHost'

const RUNNING = { active: true, id: 'w0123456789abcdef', symbol: 'NVDA' }

beforeEach(() => {
  __resetLockScreenWatchForTest()
  vi.clearAllMocks()
  priceSubs.length = 0
  prices.current = {}
  bridge.getLiveWatchState.mockResolvedValue(null)
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ available: false }) })))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })

describe('LockScreenWatchHost: the running watch, kept fed from anywhere in the app', () => {
  it('with nothing running it asks the shell once and subscribes to no price', async () => {
    const { container } = render(<LockScreenWatchHost />)
    await waitFor(() => expect(bridge.getLiveWatchState).toHaveBeenCalledTimes(1))
    expect(container.innerHTML).toBe('')
    expect(priceSubs).toEqual([])
    expect(bridge.updateLiveWatch).not.toHaveBeenCalled()
  })

  it('picks a running watch back up after a reload and feeds it the live price of ITS symbol', async () => {
    bridge.getLiveWatchState.mockResolvedValue(RUNNING)
    prices.current = { NVDA: { price: 182.5, change_pct: 3.1, updated_at: Math.floor(Date.now() / 1000) } }
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + MIN_FEED_MS + 1000) // past the first throttle window
    render(<LockScreenWatchHost />)
    await waitFor(() => expect(bridge.updateLiveWatch).toHaveBeenCalled())
    expect(priceSubs.at(-1)).toEqual(['NVDA'])
    expect(bridge.updateLiveWatch.mock.calls[0][0]).toMatchObject({ last: 182.5, changePct: 3.1 })
  })

  it('an end the shell reports (Stop on the notification) stops the feed', async () => {
    bridge.getLiveWatchState.mockResolvedValue(RUNNING)
    render(<LockScreenWatchHost />)
    await waitFor(() => expect(getWatch().active).toBe(true))
    const before = priceSubs.length
    await act(async () => { listeners.change({ type: 'ended', id: RUNNING.id, symbol: 'NVDA', reason: 'stopped' }) })
    expect(getWatch().active).toBe(false)
    await act(async () => {})
    expect(priceSubs.length).toBe(before) // the feed component is gone: no further price subscription
  })

  it('asks the shell again when the app comes back to the front', async () => {
    render(<LockScreenWatchHost />)
    await waitFor(() => expect(bridge.getLiveWatchState).toHaveBeenCalledTimes(1))
    bridge.getLiveWatchState.mockResolvedValue(RUNNING)
    await act(async () => { listeners.resume() })
    await waitFor(() => expect(getWatch()).toMatchObject({ active: true, symbol: 'NVDA' }))
  })

  it('unsubscribes from the shell when it unmounts', async () => {
    const { unmount } = render(<LockScreenWatchHost />)
    await waitFor(() => expect(listeners.change).toBeTypeOf('function'))
    unmount()
    expect(listeners.change).toBeNull()
    expect(listeners.resume).toBeNull()
  })
})
