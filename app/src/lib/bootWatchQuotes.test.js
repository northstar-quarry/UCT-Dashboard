// (2026-11-29, 3C) the board's watchlists' first quotes, at boot: from the ONE lists read the app shell makes (never a
// second one), only for the member the boot named, seeded into the shared store only where it has nothing yet.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { publishPrefsUser, __resetPrefsSessionForTests } from './prefsSession'
import { __resetUserListsAnswerForTests, noteUserListsAnswer, onUserListsAnswer, USER_LISTS_URL } from './userListsUrl'
import { __resetBootWatchQuotesForTests, boardWatchListIds, startBootWatchQuotes, watchTickers } from './bootWatchQuotes'

const BOARD = { charts_workspace_layout: JSON.stringify({ widgets: [
  { id: 'c1', type: 'chart', color: 'A' },
  { id: 'w1', type: 'watchlist', opts: { watchKey: 'user:7' } },
  { id: 'w2', type: 'watchlist', opts: { watchKey: 'flagged' } },
] }) }
const LISTS = [{ id: 7, name: 'Momentum', items: [{ sym: 'AAPL' }, { sym: 'MSFT' }, { sym: '$IDX:CYBER' }] }, { id: 8, items: [{ sym: 'TSLA' }] }]
const ok = (json) => Promise.resolve({ ok: true, json: async () => json })
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }
const noTimer = () => {}

describe('what the boot asks', () => {
  it('the member lists the board shows; their tickers, in order, no index pseudo-tickers', () => {
    expect(boardWatchListIds(BOARD)).toEqual(['7'])
    expect(watchTickers(LISTS, ['7'])).toEqual(['AAPL', 'MSFT'])
    expect(watchTickers(null, ['7'])).toEqual([])
  })
  it('the shared read is the member’s own lists', () => {
    expect(USER_LISTS_URL).toBe('/api/watchlists?include_prebuilt=0')
  })
})

describe('the boot quotes', () => {
  beforeEach(() => { __resetPrefsSessionForTests(); __resetBootWatchQuotesForTests(); __resetUserListsAnswerForTests() })

  it('never asks the lists itself: it waits for the shell’s answer, then asks the lists’ quotes once and seeds them', async () => {
    publishPrefsUser('A')
    const seed = vi.fn()
    const f = vi.fn(() => ok({ AAPL: { price: 1 }, MSFT: { price: 2 } }))
    expect(startBootWatchQuotes(BOARD, { user: 'A', path: '/charts', fetchImpl: f, seed, schedule: noTimer })).toBe(true)
    await flush()
    expect(f).not.toHaveBeenCalled()                 // nothing before the shell's lists
    noteUserListsAnswer(LISTS)
    noteUserListsAnswer(LISTS)                       // a second answer (a revalidation) asks nothing more
    await flush()
    expect(f.mock.calls.map((c) => c[0])).toEqual(['/api/live-prices?tickers=AAPL,MSFT'])
    expect(seed).toHaveBeenCalledWith({ AAPL: { price: 1 }, MSFT: { price: 2 } })
  })

  it('a lists answer that landed just before the boot is used at once', async () => {
    publishPrefsUser('A')
    noteUserListsAnswer(LISTS)
    const f = vi.fn(() => ok({}))
    startBootWatchQuotes(BOARD, { user: 'A', path: '/charts', fetchImpl: f, seed: () => {}, schedule: noTimer })
    await flush()
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('⛔ the page’s member changed before the lists landed: nothing is asked', async () => {
    publishPrefsUser('A')
    const f = vi.fn(() => ok({}))
    startBootWatchQuotes(BOARD, { user: 'A', path: '/charts', fetchImpl: f, seed: () => {}, schedule: noTimer })
    publishPrefsUser('B')
    noteUserListsAnswer(LISTS)
    await flush()
    expect(f).not.toHaveBeenCalled()
  })

  it('asks nothing off /charts, without a member, or without a member watchlist on the board', () => {
    const on = vi.fn(onUserListsAnswer)
    expect(startBootWatchQuotes(BOARD, { user: 'A', path: '/dashboard', fetchImpl: vi.fn(), onLists: on, schedule: noTimer })).toBe(false)
    __resetBootWatchQuotesForTests()
    expect(startBootWatchQuotes(BOARD, { user: null, path: '/charts', fetchImpl: vi.fn(), onLists: on, schedule: noTimer })).toBe(false)
    __resetBootWatchQuotesForTests()
    expect(startBootWatchQuotes({ charts_workspace_layout: '{"widgets":[]}' }, { user: 'A', path: '/charts', fetchImpl: vi.fn(), onLists: on, schedule: noTimer })).toBe(false)
    expect(on).not.toHaveBeenCalled()
  })

  it('a non-array answer is not an answer', async () => {
    publishPrefsUser('A')
    const f = vi.fn(() => ok({}))
    startBootWatchQuotes(BOARD, { user: 'A', path: '/charts', fetchImpl: f, seed: () => {}, schedule: noTimer })
    noteUserListsAnswer({ detail: 'nope' })
    await flush()
    expect(f).not.toHaveBeenCalled()
  })
})
