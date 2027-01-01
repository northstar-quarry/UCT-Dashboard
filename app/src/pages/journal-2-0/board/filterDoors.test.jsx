// From a number on Insights to its trades on a board: the real door, address and boards; only what is stored stands in.
import { useEffect } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'

const store = vi.hoisted(() => ({ prefs: {}, watchers: new Set(), put(next) { Object.assign(store, next); store.watchers.forEach((w) => w()) } }))
vi.mock('../../../hooks/usePreferences', async () => {
  const { useReducer, useEffect: effect } = await import('react')
  return { default: function usePreferences() {
    const [, again] = useReducer((n) => n + 1, 0)
    effect(() => { store.watchers.add(again); return () => { store.watchers.delete(again) } }, [])
    return { prefs: store.prefs, loading: false, readFailed: false, setPref: (key, value) => store.put({ prefs: { ...store.prefs, [key]: value } }) }
  } }
})
vi.mock('../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: 'a-1', setAccount: () => {} }) }))
vi.mock('../hooks/useJ2Settings', () => ({ default: () => ({ settings: { emotionTags: ['calm'] } }) }))
import { BOARDS_PREF } from './boardModel'
import { viewOf } from './filters'
import useBoardAddress, { useAddress } from './useBoardAddress'
import useJournalBoards from './useJournalBoards'
import useTradesDoor from '../components/analytics/useTradesDoor'
import { BoardFiltersContext, boardScope } from '../lib/boardScope'
import { rangeDays } from '../lib/rangeDays'

const W = (id, type) => ({ id, type, x: 0, y: 0, w: 4, h: 4 })
const FIRST = { id: 'b-1', name: 'First', widgets: [W('w-1', 'net-pnl')] }
const BOARDS = [FIRST, { id: 'b-2', name: 'Trades', preset: 'trades', widgets: [W('w-2', 'open-book'), W('w-4', 'trade-log')] }]
const kept = (boardId, settings = {}, boards = BOARDS) => ({ [BOARDS_PREF]: JSON.stringify({ v: 1, boardId, settings: { sections: 1, tidy: 1, ...settings }, boards }) })
const seen = {}
function Insights() { const door = useTradesDoor(seen.symbols); useEffect(() => { seen.door = door }); return <i>insights</i> }
function Journal() {
  const [boards, api] = useJournalBoards(true, null, { ...useAddress(), feelings: ['calm'] })
  const { showsPage } = useBoardAddress(boards, api, ['calm'])
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  useEffect(() => { Object.assign(seen, { go: navigate, api, address: pathname + search }) })
  const card = showsPage ? null : boards.board.widgets.find((w) => w.type === 'insights-page')      // Insights as a page, or as a widget
  const view = card ? { ...viewOf(boards.settings, 'a-1'), ...(card.opts?.range ? { range: card.opts.range } : {}) } : null
  return (
    <>
      <output>{showsPage ? `page ${pathname}` : boards.board.name}</output>
      {(card || (showsPage && pathname === '/journal/insights')) && <BoardFiltersContext.Provider value={view && { view, set: api.setFilter, clear: api.clearFilters }}><Insights /></BoardFiltersContext.Provider>}
    </>
  )
}
const at = (url) => render(<MemoryRouter initialEntries={[url]}><Routes><Route path="/journal/*" element={<Journal />} /></Routes></MemoryRouter>)
const shown = () => screen.getByRole('status').textContent
const settle = () => act(() => { vi.runAllTimers() })
const open = (only) => { act(() => { seen.door.toTrades(only)() }); settle() }
/** What the trade log on the board asks the server for. */
const asks = () => { const { limit: _l, offset: _o, account_id: _a, ...rest } = boardScope(viewOf(seen.api.peek().settings, 'a-1')).apiParams; return rest }
/** The address the page's own filter bar writes for a range (ScopeBar.jsx). */
const page = (key) => { const [from, to] = rangeDays(key); return `/journal/insights?sc_from=${from}&sc_to=${to}&sc_v=1` }
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2027-01-12T15:00:00Z')); store.prefs = kept('b-1'); seen.symbols = null })
afterEach(() => { cleanup(); vi.useRealTimers() })

it.each(['2027-01-04T15:00:00Z', '2027-01-12T15:00:00Z'])('"Year to date" is it on the boards too, also in January, when "This month" has the same days: %s', (now) => {
  vi.setSystemTime(new Date(now))
  at(page('ytd'))
  open({ symbol: 'NVDA' })
  expect(shown()).toBe('Trades')
  expect(asks()).toEqual({ range: 'ytd', symbol: 'NVDA', symbol_exact: 'true' })
})

it.each([['on 90 days', {}], ['on a filter of their own', { range: 'this_month', setups: ['Flag'] }]])('"3 trades have no setup" was counted over all of them, and opens all of them, with the boards %s', (_, own) => {
  store.prefs = kept('b-1', own)
  at('/journal/insights')
  const to = seen.door.all
  act(() => { seen.go(to) })
  settle()
  expect(shown()).toBe('Trades')
  expect(asks()).toEqual({ range: 'all' })
})

it('"NV" typed on the page found NVDA alone: the board is on NVDA', () => {
  seen.symbols = [{ symbol: 'NVDA' }]
  at('/journal/insights?sc_sym=NV&sc_v=1')
  open({ setups: ['VCP'] })
  expect(asks()).toEqual({ range: 'all', symbol: 'NVDA', symbol_exact: 'true', setups: 'VCP' })
})

it.each(['/ES', 'ES=F', 'BTC/USD', 'BRK B', 'NQ1!'])('a symbol with a sign in it opens its own trades: %s', (symbol) => {
  at('/journal/insights')
  open({ symbol })
  expect(asks()).toEqual({ range: 'all', symbol, symbol_exact: 'true' })
})

describe('Insights as a widget on a board', () => {
  const MINE = (range) => ({ id: 'b-3', name: 'Mine', widgets: [{ ...W('w-9', 'insights-page'), ...(range ? { opts: { range } } : {}) }] })
  it('with a range of its own: the log counts the same days', () => {
    vi.setSystemTime(new Date('2027-06-12T15:00:00Z'))
    store.prefs = kept('b-3', {}, [...BOARDS, MINE('ytd')])
    at('/journal')
    expect(shown()).toBe('Mine')
    open({ symbol: 'NVDA' })
    expect(shown()).toBe('Trades')
    expect(asks()).toEqual({ range: 'ytd', symbol: 'NVDA', symbol_exact: 'true' })
  })
  it('for a member with no trade log on any board: the Trades page has the filter in its address', () => {
    store.prefs = kept('b-3', {}, [FIRST, MINE()])
    at('/journal')
    open({ setups: ['VCP'] })
    expect(shown()).toBe('page /journal/trades')
    const filter = new URLSearchParams(seen.address.split('?')[1])
    expect([filter.get('sc_setup'), filter.get('sc_from'), filter.get('sc_to')]).toEqual(['VCP', '2026-10-15', '2027-01-12'])
  })
})
