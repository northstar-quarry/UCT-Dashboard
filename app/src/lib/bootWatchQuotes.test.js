// (2026-11-29, 3C) the board's watchlists and their first quotes, at boot: the lists are MEMBER DATA (tagged, one use,
// this member's only); the quotes are market data, seeded into the shared store only where it has nothing yet.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { publishPrefsUser, __resetPrefsSessionForTests } from './prefsSession'
import {
  WATCHLISTS_URL, __resetBootWatchQuotesForTests, boardWatchListIds, startBootWatchQuotes, takeBootWatchlists, watchTickers,
} from './bootWatchQuotes'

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
})

describe('the boot lists and first quotes', () => {
  beforeEach(() => { __resetPrefsSessionForTests(); __resetBootWatchQuotesForTests() })
  afterEach(() => vi.useRealTimers())

  it('on /charts: asks the lists, then the lists’ quotes, and seeds them; the lists go to this member’s read, once', async () => {
    publishPrefsUser('A')
    const seed = vi.fn()
    const f = vi.fn((u) => (u === WATCHLISTS_URL ? ok(LISTS) : ok({ AAPL: { price: 1 }, MSFT: { price: 2 } })))
    expect(startBootWatchQuotes(BOARD, { user: 'A', path: '/charts', fetchImpl: f, seed, schedule: noTimer })).toBe(true)
    await flush()
    expect(f.mock.calls.map((c) => c[0])).toEqual([WATCHLISTS_URL, '/api/live-prices?tickers=AAPL,MSFT'])
    expect(seed).toHaveBeenCalledWith({ AAPL: { price: 1 }, MSFT: { price: 2 } })
    expect(await takeBootWatchlists()).toEqual(LISTS)
    expect(takeBootWatchlists()).toBeNull()
  })

  it('⛔ another member gets nothing; a member change drops it', async () => {
    publishPrefsUser('A')
    startBootWatchQuotes(BOARD, { user: 'A', path: '/charts', fetchImpl: () => ok(LISTS), seed: () => {}, schedule: noTimer })
    await flush()
    publishPrefsUser('B')
    expect(takeBootWatchlists()).toBeNull()
    publishPrefsUser('A')
    expect(takeBootWatchlists()).toBeNull()
  })

  it('⛔ asked before the page published its member: handed only if that member is the one asked for', async () => {
    startBootWatchQuotes(BOARD, { user: 'A', path: '/charts', fetchImpl: () => ok(LISTS), seed: () => {}, schedule: noTimer })
    await flush()
    publishPrefsUser('B')   // the first publish is not a "change": only the take-time check can refuse it
    expect(takeBootWatchlists()).toBeNull()
  })

  it('asks nothing off /charts, without a member, or without a member watchlist on the board', () => {
    const f = vi.fn(() => ok(LISTS))
    expect(startBootWatchQuotes(BOARD, { user: 'A', path: '/dashboard', fetchImpl: f, schedule: noTimer })).toBe(false)
    __resetBootWatchQuotesForTests()
    expect(startBootWatchQuotes(BOARD, { user: null, path: '/charts', fetchImpl: f, schedule: noTimer })).toBe(false)
    __resetBootWatchQuotesForTests()
    expect(startBootWatchQuotes({ charts_workspace_layout: '{"widgets":[]}' }, { user: 'A', path: '/charts', fetchImpl: f, schedule: noTimer })).toBe(false)
    expect(f).not.toHaveBeenCalled()
  })

  it('a failed lists read is no answer (the hook asks itself) and asks no quotes', async () => {
    publishPrefsUser('A')
    const f = vi.fn(() => Promise.resolve({ ok: false, status: 502 }))
    startBootWatchQuotes(BOARD, { user: 'A', path: '/charts', fetchImpl: f, seed: () => {}, schedule: noTimer })
    await flush()
    expect(await takeBootWatchlists()).toBeNull()
    expect(f).toHaveBeenCalledTimes(1)
  })
})
