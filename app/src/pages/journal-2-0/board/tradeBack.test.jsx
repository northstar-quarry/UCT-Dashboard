// A trade opened from the log of a board in a tab of its own (or its page loaded again), then "Trades" at its top: the boards are as they were.
// Until 2026-12-31 the days in that trade's address became the boards' own: "90 days" stood still, and no new trade counted any more.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { useEffect } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { SWRConfig } from 'swr'

const store = vi.hoisted(() => ({ prefs: {}, watchers: new Set(), put(next) { Object.assign(store, next); store.watchers.forEach((w) => w()) } }))
vi.mock('../../../hooks/usePreferences', async (real) => {
  const { useReducer, useEffect: effect } = await import('react')
  return { ...(await real()), default: function usePreferences() {
    const [, again] = useReducer((n) => n + 1, 0)
    effect(() => { store.watchers.add(again); return () => { store.watchers.delete(again) } }, [])
    return { prefs: store.prefs, loading: false, readFailed: false, setPref: (key, value) => store.put({ prefs: { ...store.prefs, [key]: value } }) }
  } }
})
vi.mock('../featureFlags', () => ({ useFeatureFlag: () => false }))
vi.mock('../../../components/chart/pane/ChartPane', () => ({ default: () => null }))
vi.mock('../../../context/AuthContext', async () => {
  const { createContext } = await import('react')
  return { useIsPaid: () => true, useAuth: () => ({ user: null }), AuthContext: createContext({ user: null }) }
})
vi.mock('../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: 'a-1', account: null, accounts: [{ id: 'a-1', name: 'Main' }], isAllAccounts: false, setAccount: () => {} }) }))
vi.mock('../hooks/useJ2Settings', () => ({ default: () => ({ settings: { setups: ['VCP'], mistakeTags: [], emotionTags: ['calm'] } }) }))
vi.mock('../hooks/useReviewedTradeIds', () => ({ default: () => ({ reviewedIds: new Set() }) }))
vi.mock('../hooks/useBrokerWarming', () => ({ default: () => ({ warming: false, broker: null }) }))
vi.mock('../components/TradeDrawer', () => ({ default: () => null }))
vi.mock('../components/trade/TradeScreenshots', () => ({ default: () => null }))
vi.mock('../components/notebook/LinkedNotesPanel', () => ({ default: () => null }))
vi.mock('../components/EntryContextCard', () => ({ default: () => null }))
vi.mock('../components/trade/TradeMoreMenu', () => ({ default: () => null }))
vi.mock('../components/ResearchMenu', () => ({ default: () => null }))

import TradeJournalTab from '../tabs/TradeJournalTab'
import TradeDetailPage from '../components/trade/TradeDetailPage'
import { BoardFiltersContext } from '../lib/boardScope'
import { mapJ2TabToRoute } from '../j2tabRedirect'
import { BOARDS_PREF } from './boardModel'
import { viewOf } from './filters'
import useBoardAddress, { useAddress } from './useBoardAddress'
import useJournalBoards from './useJournalBoards'

const W = (id, type) => ({ id, type, x: 0, y: 0, w: 4, h: 4 })
const BOARDS = [{ id: 'b-1', name: 'First', widgets: [W('w-1', 'net-pnl')] }, { id: 'b-2', name: 'Trades', preset: 'trades', widgets: [W('w-2', 'open-book'), W('w-4', 'trade-log')] }]
const kept = (settings) => ({ [BOARDS_PREF]: JSON.stringify({ v: 1, boardId: 'b-2', settings: { sections: 1, tidy: 1, ...settings }, boards: BOARDS }) })
const stored = () => { const v = store.prefs[BOARDS_PREF]; const { sections: _s, tidy: _t, ...rest } = (typeof v === 'string' ? JSON.parse(v) : v).settings; return rest }
const trade = (id, symbol, day) => ({
  id, symbol, side: 'Long', shares: 10, entryPrice: 10, exitPrice: 11, entryDate: `${day}T15:00:00Z`, exitDate: `${day}T18:00:00Z`, pnlDollar: 10, pnlDollarNet: 10, fees: 0, pnlPercent: 0.1,
  rMultiple: 1, result: 'Win', originalStop: 9, setup: 'VCP', notes: '', mistakeTags: [], emotionTags: [], accountId: 'a-1',
})
const TRADES = [trade('t1', 'NVDA', '2026-12-30'), trade('t2', 'NVDA', '2026-12-14')]
let days
beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-31T15:00:00Z'))
  globalThis.fetch = vi.fn(async (url) => {
    const path = String(url).split('?')[0]
    const body = path === '/api/j2/trades' ? { trades: TRADES, total: 2, window: days } : path === '/api/j2/trades/t1' ? { trade: TRADES[0], brokerActivities: [] } : path === '/api/j2/options' ? { strategies: [] } : {}
    return { ok: true, status: 200, json: async () => body }
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })
const fresh = (children, url) => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><MemoryRouter initialEntries={[url]}>{children}</MemoryRouter></SWRConfig>)

const seen = {}
function Boards() {
  const [boards, api] = useJournalBoards(true, null, { ...useAddress(), feelings: ['calm'] })
  useBoardAddress(boards, api, ['calm'])
  const { pathname, search } = useLocation()
  useEffect(() => { seen.address = pathname + search })
  return <output>{boards.board.name}</output>
}

it.each([
  // `to` is today for every range with a name, "All time" too (filters.py _named_range).
  [{ range: 'last_20_trades' }, { lastN: 20, from: null, to: '2026-12-31' }, '2026-12-31T16:00:00Z', 'the same day'],
  [{ range: 'all' }, { from: null, to: '2026-12-31' }, '2027-01-04T15:00:00Z', 'the next trading day'],
  [{ range: 'last_90d' }, { from: '2026-10-03', to: '2026-12-31' }, '2027-01-04T15:00:00Z', 'the next trading day'],
  [{ range: 'ytd', side: 'Long', symbol: 'NVDA' }, { from: '2026-01-01', to: '2026-12-31' }, '2027-01-04T15:00:00Z', 'the next trading day'],
])('%o, %o, %s, %s', async (settings, window, later) => {
  days = window
  store.prefs = kept(settings)
  const view = viewOf(settings, 'a-1')
  fresh(<BoardFiltersContext.Provider value={{ view, set: () => {}, clear: () => {} }}><TradeJournalTab settings={{ tradingMode: 'both', setups: ['VCP'] }} /></BoardFiltersContext.Provider>, '/journal/trades?seg=closed')
  const link = (await screen.findAllByRole('link', { name: 'NVDA' }))[0].getAttribute('href')
  cleanup()
  fresh(<Routes><Route path="/journal-2-0/trade/:id" element={<TradeDetailPage />} /></Routes>, link)
  await screen.findByRole('heading', { name: /NVDA/ })
  const back = screen.getByRole('link', { name: 'Trades' }).getAttribute('href')
  cleanup()
  vi.setSystemTime(new Date(later))
  const to = mapJ2TabToRoute(new URLSearchParams(back.split('?')[1]))      // where JournalLayout sends that address
  fresh(<Routes><Route path="/journal/*" element={<Boards />} /></Routes>, to.path + to.search)
  await waitFor(() => expect(seen.address).toBe('/journal/trades?seg=closed'))
  await act(async () => { await new Promise((r) => setTimeout(r, 700)) })      // boards are stored half a second after a change
  expect({ link, now: stored() }).toEqual({ link, now: settings })
})

describe('"Trades" at the top of a trade opened by its address', () => {
  const wayBack = async (address) => {
    fresh(<Routes><Route path="/journal-2-0/trade/:id" element={<TradeDetailPage />} /></Routes>, address)
    await screen.findByRole('heading', { name: /NVDA/ })
    return screen.getByRole('link', { name: 'Trades' }).getAttribute('href')
  }
  it('opened from the Trades page: its filter goes back along', async () => {
    expect(await wayBack('/journal-2-0/trade/t1?seg=closed&sc_sym=NV&sc_v=1')).toBe('/journal?j2tab=journal&seg=closed&sc_sym=NV&sc_v=1')
  })
  it('opened from a board, by the version before too, whose page may be open since yesterday: it does not', async () => {
    expect(await wayBack('/journal-2-0/trade/t1?sc_acct=a-1&sc_from=2026-10-03&sc_to=2026-12-31&sc_v=1')).toBe('/journal?j2tab=journal')
  })
})
