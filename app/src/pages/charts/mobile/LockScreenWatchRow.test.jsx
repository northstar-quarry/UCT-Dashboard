import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

// The live price and the alerts the chart already reads (never fetched to draw the row).
const prices = { current: { NVDA: { price: 181.25, change_pct: 2.41 } } }
vi.mock('../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: prices.current }) }))
vi.mock('../../../hooks/useWatchlistAlerts', () => ({
  default: () => ({ alerts: [{ id: 'a1', sym: 'NVDA', target_price: 185, direction: 'above', is_active: 1 }] }),
}))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../components/mobile/haptics', () => ({ default: { tap: vi.fn(), success: vi.fn(), light: vi.fn(), impact: vi.fn(), warn: vi.fn() } }))
vi.mock('../../../lib/nativeBridge', async (orig) => ({
  ...(await orig()),
  hasNativeCapability: vi.fn((name) => name === 'live-activity'),
  getLiveWatchAvailability: vi.fn(async () => ({ available: true, reason: '' })),
  getLiveWatchState: vi.fn(async () => null),
  startLiveWatch: vi.fn(async () => ({ active: true, id: 'w0123456789abcdef', reason: '' })),
  updateLiveWatch: vi.fn(async () => ({ active: true })),
  endLiveWatch: vi.fn(async () => ({ ended: true })),
}))
// Monday 2026-12-21 3:42 PM New York unless a test says otherwise.
const open = { current: true }
vi.mock('../../../lib/marketClock/marketClock', async (orig) => ({
  ...(await orig()),
  sessionState: () => ({ isOpen: open.current, isPremarket: false, isExtended: false }),
}))

import * as bridge from '../../../lib/nativeBridge'
import { __resetLockScreenWatchForTest, getWatch } from '../../../lib/lockScreenWatch'
import LockScreenWatchRow from './LockScreenWatchRow'
import MobileMoreSheet from './MobileMoreSheet'

const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ available: false }) }))

beforeEach(() => {
  __resetLockScreenWatchForTest()
  vi.clearAllMocks()
  open.current = true
  prices.current = { NVDA: { price: 181.25, change_pct: 2.41 } }
  bridge.hasNativeCapability.mockImplementation((name) => name === 'live-activity')
  bridge.getLiveWatchAvailability.mockResolvedValue({ available: true, reason: '' })
  bridge.getLiveWatchState.mockResolvedValue(null)
  bridge.startLiveWatch.mockResolvedValue({ active: true, id: 'w0123456789abcdef', reason: '' })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const row = () => screen.queryByRole('button', { name: /on the Lock Screen/ })

describe('the Tools sheet row: Watch on Lock Screen', () => {
  it('is not drawn in a browser, the desktop app or an older phone app (no capability), and subscribes to nothing', () => {
    bridge.hasNativeCapability.mockReturnValue(false)
    const { container } = render(<LockScreenWatchRow sym="NVDA" />)
    expect(container.innerHTML).toBe('')
    expect(bridge.getLiveWatchAvailability).not.toHaveBeenCalled()
  })

  it('is not drawn for a symbol that cannot be watched (a pair, a ratio)', () => {
    for (const sym of ['BTCUSD', 'QQQ/SPY', '$SPX']) {
      const { container, unmount } = render(<LockScreenWatchRow sym={sym} />)
      expect(container.innerHTML, sym).toBe('')
      unmount()
    }
  })

  it('is not drawn on a phone whose system cannot show one (iOS below 16.2)', async () => {
    bridge.getLiveWatchAvailability.mockResolvedValue({ available: false, reason: 'os' })
    render(<LockScreenWatchRow sym="NVDA" />)
    await waitFor(() => expect(row()).toBeNull())
  })

  it('starts a watch from the price and the alert already on screen, then closes the sheet', async () => {
    const onDone = vi.fn()
    render(<LockScreenWatchRow sym="NVDA" onDone={onDone} />)
    await waitFor(() => expect(row().disabled).toBe(false))
    expect(row().getAttribute('aria-label')).toBe('Watch NVDA on the Lock Screen')
    expect(row().getAttribute('aria-pressed')).toBe('false')
    await act(async () => { fireEvent.click(row()) })
    expect(bridge.startLiveWatch).toHaveBeenCalledTimes(1)
    expect(bridge.startLiveWatch.mock.calls[0][0]).toMatchObject({ symbol: 'NVDA', last: 181.25, changePct: 2.41, level: 185, levelKind: 'above' })
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(getWatch()).toMatchObject({ active: true, symbol: 'NVDA' })
    // the same row is now the way to stop it
    await waitFor(() => expect(row().getAttribute('aria-label')).toBe('Stop watching NVDA on the Lock Screen'))
    expect(row().getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('Stop watching NVDA')).toBeTruthy()
    await act(async () => { fireEvent.click(row()) })
    expect(bridge.endLiveWatch).toHaveBeenCalledWith('stopped')
    expect(getWatch().active).toBe(false)
    await waitFor(() => expect(screen.getByText('Watch on Lock Screen')).toBeTruthy())
  })

  it('says which symbol a new watch replaces (one at a time)', async () => {
    bridge.getLiveWatchState.mockResolvedValue({ active: true, id: 'wfedcba9876543210', symbol: 'AMD' })
    render(<LockScreenWatchRow sym="NVDA" />)
    await waitFor(() => expect(screen.getByText('Replaces AMD')).toBeTruthy())
    expect(row().disabled).toBe(false)
  })

  it('shows the shell\'s refusal in words and stays open (a denied permission prompt)', async () => {
    const onDone = vi.fn()
    bridge.startLiveWatch.mockResolvedValue({ active: false, id: '', reason: 'permission' })
    render(<LockScreenWatchRow sym="NVDA" onDone={onDone} />)
    await waitFor(() => expect(row().disabled).toBe(false))
    await act(async () => { fireEvent.click(row()) })
    expect(screen.getByRole('status').textContent).toMatch(/Allow notifications for UCT/)
    expect(onDone).not.toHaveBeenCalled()
    expect(getWatch().active).toBe(false)
  })

  it('is disabled with the reason when it is switched off in the phone\'s settings, or the markets are closed', async () => {
    bridge.getLiveWatchAvailability.mockResolvedValue({ available: false, reason: 'disabled' })
    const first = render(<LockScreenWatchRow sym="NVDA" />)
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/switched off for UCT/))
    expect(row().disabled).toBe(true)
    first.unmount()

    bridge.getLiveWatchAvailability.mockResolvedValue({ available: true, reason: '' })
    open.current = false
    render(<LockScreenWatchRow sym="NVDA" />)
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Markets are closed/))
    expect(row().disabled).toBe(true)
    fireEvent.click(row())
    expect(bridge.startLiveWatch).not.toHaveBeenCalled()
  })

  it('a running watch can always be stopped, markets closed or not', async () => {
    bridge.getLiveWatchState.mockResolvedValue({ active: true, id: 'w0123456789abcdef', symbol: 'NVDA' })
    open.current = false
    render(<LockScreenWatchRow sym="NVDA" />)
    await waitFor(() => expect(screen.getByText('Stop watching NVDA')).toBeTruthy())
    await waitFor(() => expect(row().disabled).toBe(false))
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('sits in the Tools sheet under "Set price alert", and only inside the phone app', async () => {
    const { unmount } = render(<MobileMoreSheet open sym="NVDA" onClose={() => {}} />)
    await waitFor(() => expect(row()).toBeTruthy())
    const labels = [...document.querySelectorAll('button')].map((b) => b.textContent.trim())
    expect(labels.indexOf('Watch on Lock Screen')).toBe(labels.findIndex((t) => t.startsWith('Set price alert')) + 1)
    unmount()
    bridge.hasNativeCapability.mockReturnValue(false)
    render(<MobileMoreSheet open sym="NVDA" onClose={() => {}} />)
    expect(screen.getByText(/Set price alert/)).toBeTruthy()
    expect(row()).toBeNull()
  })
})
