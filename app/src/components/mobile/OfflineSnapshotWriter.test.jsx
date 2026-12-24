/* (uct-ios v11, lane R3) The writer: a signed-in member's pages reach the app after first paint, and again when the
 * app leaves the screen; a signed-out page hands it nothing. */
import { render, act } from '@testing-library/react'
import { vi, describe, test, expect, beforeEach, afterEach } from 'vitest'
import { SWRConfig } from 'swr'

const A = vi.hoisted(() => ({ user: null }))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: A.user }) }))
vi.mock('../../hooks/livePriceStore', () => ({ getSnapshot: () => ({ NVDA: { price: 180, change_pct: 1 } }) }))

const { default: OfflineSnapshotWriter, FIRST_SAVE_MS } = await import('./OfflineSnapshotWriter')
const { __resetOfflineSnapshotForTest } = await import('../../lib/offlineSnapshot')
const { USER_LISTS_URL } = await import('../../hooks/useUserTickerSet')

let app
function mount() {
  const cache = new Map([[USER_LISTS_URL, { data: [{ id: 1, name: 'Leaders', items: [{ sym: 'NVDA' }] }] }]])
  return render(<SWRConfig value={{ provider: () => cache }}><OfflineSnapshotWriter /></SWRConfig>)
}
const hide = () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.useFakeTimers()
  __resetOfflineSnapshotForTest()
  app = {
    platform: 'ios', bridgeVersion: 11, capabilities: ['offline-snapshot'],
    offline: { save: vi.fn(async () => ({ saved: true })), clear: vi.fn(async () => true) },
  }
  window.uctNative = app
})
afterEach(() => {
  vi.useRealTimers()
  delete window.uctNative
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
})

describe('OfflineSnapshotWriter', () => {
  test('a signed-in member: nothing before first paint settles, the pages after it, for their account', async () => {
    A.user = { id: 'u-7' }
    mount()
    await act(async () => { await vi.advanceTimersByTimeAsync(FIRST_SAVE_MS - 100) })
    expect(app.offline.save).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(app.offline.save.mock.calls.map(([r]) => [r.account, r.page.kind])).toEqual([['u-7', 'today'], ['u-7', 'watchlist']])
  })

  test('leaving the screen saves at once', async () => {
    A.user = { id: 'u-7' }
    mount()
    await act(async () => { hide(); await vi.advanceTimersByTimeAsync(0) })
    expect(app.offline.save).toHaveBeenCalled()
  })

  test('signed out: nothing is handed to the app', async () => {
    A.user = null
    mount()
    await act(async () => { hide(); await vi.advanceTimersByTimeAsync(FIRST_SAVE_MS * 20) })
    expect(app.offline.save).not.toHaveBeenCalled()
  })
})
