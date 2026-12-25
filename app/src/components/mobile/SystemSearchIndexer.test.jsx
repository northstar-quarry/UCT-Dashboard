/* (uct-ios v13, lane SH) The indexer: each ticker hub a signed-in member opens reaches the phone's search, and their
 * lists do once they settle; a signed-out page hands it nothing. */
import { render, act } from '@testing-library/react'
import { vi, describe, test, expect, beforeEach, afterEach } from 'vitest'
import { SWRConfig, useSWRConfig } from 'swr'

const A = vi.hoisted(() => ({ user: null, sym: null, flagged: [] }))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: A.user }) }))
vi.mock('../../hooks/useFlagged', () => ({ useFlagged: () => ({ flagged: A.flagged }) }))
vi.mock('./TickerHubContext', () => ({ useTickerHub: () => ({ sym: A.sym }) }))

const { default: SystemSearchIndexer, WATCHLIST_SETTLE_MS, watchlistEntries } = await import('./SystemSearchIndexer')
const { USER_LISTS_URL } = await import('../../hooks/useUserTickerSet')

let app
const LISTS = [{ id: 1, name: 'Leaders', items: [{ sym: 'nvda', name: 'NVIDIA Corp' }, { ticker: 'AMD' }] }, { id: 2, items: [{ sym: 'NVDA' }] }]
function mount(lists = LISTS) {
  const cache = new Map([[USER_LISTS_URL, { data: lists }]])
  return render(<SWRConfig value={{ provider: () => cache, revalidateOnMount: false, revalidateIfStale: false }}><SystemSearchIndexer /></SWRConfig>)
}

beforeEach(() => {
  vi.useFakeTimers()
  A.user = null; A.sym = null; A.flagged = []
  app = {
    platform: 'ios', bridgeVersion: 13, capabilities: ['system-search'],
    systemSearch: { viewed: vi.fn(async () => ({ indexed: 1 })), setWatchlist: vi.fn(async () => ({ indexed: 2 })), clear: vi.fn(async () => true) },
  }
  window.uctNative = app
})
afterEach(() => { vi.useRealTimers(); delete window.uctNative })

describe('SystemSearchIndexer', () => {
  test('the lists, once, after they settle: Flagged first, each symbol once, names kept', async () => {
    A.user = { id: 'u-1' }
    A.flagged = ['TSLA', 'NVDA']
    const v = mount()
    await act(async () => { await vi.advanceTimersByTimeAsync(WATCHLIST_SETTLE_MS - 100) })
    expect(app.systemSearch.setWatchlist).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(app.systemSearch.setWatchlist.mock.calls).toEqual([[[{ symbol: 'TSLA' }, { symbol: 'NVDA' }, { symbol: 'AMD' }]]])
    v.rerender(<SWRConfig value={{ provider: () => new Map([[USER_LISTS_URL, { data: LISTS }]]) }}><SystemSearchIndexer /></SWRConfig>)
    await act(async () => { await vi.advanceTimersByTimeAsync(WATCHLIST_SETTLE_MS * 2) })
    expect(app.systemSearch.setWatchlist).toHaveBeenCalledTimes(1) // nothing new: no second write
    v.unmount()
  })

  test("the app shell's own refresh of the lists reaches the phone; this one never asks by itself", async () => {
    A.user = { id: 'u-1' }
    const asked = vi.fn(async () => ({ ok: true, json: async () => LISTS }))
    vi.stubGlobal('fetch', asked)
    let shellAnswers
    const Shell = () => { const { mutate } = useSWRConfig(); shellAnswers = (lists) => mutate(USER_LISTS_URL, lists, { revalidate: false }); return null }
    const cache = new Map([[USER_LISTS_URL, { data: LISTS }]])
    const v = render(<SWRConfig value={{ provider: () => cache, revalidateOnMount: false, revalidateIfStale: false }}><Shell /><SystemSearchIndexer /></SWRConfig>)
    await act(async () => { await vi.advanceTimersByTimeAsync(180_000) })
    expect(asked).not.toHaveBeenCalled()
    await act(async () => { await shellAnswers([{ id: 1, items: [{ sym: 'PLTR' }] }]); await vi.advanceTimersByTimeAsync(WATCHLIST_SETTLE_MS + 100) })
    expect(app.systemSearch.setWatchlist).toHaveBeenLastCalledWith([{ symbol: 'PLTR' }])
    v.unmount()
    vi.unstubAllGlobals()
  })

  test('an opened hub is reported', async () => {
    A.user = { id: 'u-1' }
    A.sym = 'NVDA'
    mount().unmount()
    expect(app.systemSearch.viewed).toHaveBeenCalledWith('NVDA')
  })

  test('signed out: nothing reaches the app', async () => {
    A.sym = 'NVDA'
    const v = mount()
    await act(async () => { await vi.advanceTimersByTimeAsync(WATCHLIST_SETTLE_MS * 3) })
    expect(app.systemSearch.viewed).not.toHaveBeenCalled()
    expect(app.systemSearch.setWatchlist).not.toHaveBeenCalled()
    v.unmount()
  })

  test('watchlistEntries reads both row shapes and the MON envelope', () => {
    expect(watchlistEntries({ body: [{ items: [{ sym: 'x', company_name: ' X Corp ' }] }] })).toEqual([{ symbol: 'X', name: 'X Corp' }])
    expect(watchlistEntries(undefined, ['A'])).toEqual([{ symbol: 'A' }])
    expect(watchlistEntries([{ items: null }])).toEqual([])
  })
})
