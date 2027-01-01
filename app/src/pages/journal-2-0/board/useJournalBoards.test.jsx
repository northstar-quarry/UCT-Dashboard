// The boards go along when the bar is drawn anew: a trade's own page and the board it was opened from are two pages to the app (App.jsx).
import { useEffect } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'

const store = vi.hoisted(() => ({ prefs: {}, loading: false, feelings: null, watchers: new Set(), put(next) { Object.assign(store, next); store.watchers.forEach((w) => w()) } }))
vi.mock('../../../hooks/usePreferences', async () => {
  const { useReducer, useEffect: effect } = await import('react')
  return { default: function usePreferences() {
    const [, again] = useReducer((n) => n + 1, 0)
    effect(() => { store.watchers.add(again); return () => { store.watchers.delete(again) } }, [])
    return { prefs: store.prefs, loading: store.loading, readFailed: false, setPref: (key, value) => store.put({ prefs: { ...store.prefs, [key]: value } }) }
  } }
})
import { BOARDS_PREF } from './boardModel'
import useBoardAddress, { useAddress } from './useBoardAddress'
import useJournalBoards from './useJournalBoards'

const W = (id, type) => ({ id, type, x: 0, y: 0, w: 4, h: 4 })
const BOARDS = [{ id: 'b-1', name: 'First', widgets: [W('w-1', 'net-pnl')] }, { id: 'b-2', name: 'Trades', preset: 'trades', widgets: [W('w-2', 'open-book')] },
  { id: 'b-3', name: 'Mine', widgets: [W('w-3', 'net-pnl')] }]
const kept = (boardId, settings = {}) => ({ [BOARDS_PREF]: JSON.stringify({ v: 1, boardId, settings: { sections: 1, tidy: 1, ...settings }, boards: BOARDS }) })
const stored = () => { const v = store.prefs[BOARDS_PREF]; return typeof v === 'string' ? JSON.parse(v) : v }

const seen = { go: null, api: null, first: null }
function Bar() {
  const [boards, api] = useJournalBoards(true, null, { ...useAddress(), feelings: store.feelings })
  const { showsPage, go } = useBoardAddress(boards, api, store.feelings)
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  useEffect(() => { Object.assign(seen, { go: navigate, api, address: pathname + search, first: seen.first || boards.settings }) })
  return (
    <>
      <output>{showsPage ? 'a page' : boards.board.name}</output>
      {boards.boards.map((b) => <button key={b.id} type="button" onClick={() => go(b.id)}>{b.name}</button>)}
      <button type="button" onClick={() => { if (api.addBoard('New one')) go() }}>New board</button>
      {boards.canUndo && <button type="button" onClick={() => api.undo()}>Undo</button>}
    </>
  )
}
const Boards = () => <Bar />            // two components, as in App.jsx: from one to the other the bar is another one
const Own = () => <Bar />
const Elsewhere = () => { const navigate = useNavigate(); useEffect(() => { seen.go = navigate }); return <output>charts</output> }
const at = (...urls) => render(<MemoryRouter initialEntries={urls} initialIndex={urls.length - 1}><Routes>
  <Route path="/journal/*" element={<Boards />} /><Route path="/journal-2-0/*" element={<Own />} /><Route path="/charts" element={<Elsewhere />} />
</Routes></MemoryRouter>)
const shown = () => screen.getByRole('status').textContent
const visit = (to) => act(() => { seen.go(to) })
const tabs = () => screen.getAllByRole('button').map((b) => b.textContent)
const quiet = () => act(() => { vi.runAllTimers() })
beforeEach(() => { vi.useFakeTimers(); store.prefs = kept('b-2'); store.loading = false; store.feelings = null; seen.first = null })
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('the boards, from a trade\'s own page and back', () => {
  it('opens the board that is pressed there, also one without an address of its own', () => {
    at('/journal/trades')
    visit('/journal-2-0/trade/7')
    expect(shown()).toBe('a page')
    fireEvent.click(screen.getByText('Mine'))
    expect(shown()).toBe('Mine')
    act(() => { vi.runAllTimers() })
    expect([shown(), stored().boardId]).toEqual(['Mine', 'b-3'])
  })
  it('a board made there is opened, and stays', () => {
    at('/journal/trades')
    visit('/journal-2-0/trade/7')
    fireEvent.click(screen.getByText('New board'))
    expect(shown()).toBe('New one')
    fireEvent.click(screen.getByText('First'))          // the next change is written over what is stored
    act(() => { vi.runAllTimers() })
    expect(stored().boards.map((b) => b.name)).toEqual(['First', 'Trades', 'Mine', 'New one'])
  })
  it('Back is the board one was on, whatever the Journal opens on', () => {
    store.prefs = kept('b-1', { openOn: 'first' })
    at('/journal')
    fireEvent.click(screen.getByText('Mine'))
    visit('/journal-2-0/position/NVDA')
    visit(-1)
    expect(shown()).toBe('Mine')
  })
  it('CONTROL: from elsewhere in the app it opens as the settings say', () => {
    store.prefs = kept('b-1', { openOn: 'first' })
    at('/journal')
    fireEvent.click(screen.getByText('Mine'))
    visit('/charts')
    visit('/journal')
    expect(shown()).toBe('First')
  })
  it('CONTROL: boards that stand in until the member\'s own are read are not taken over', () => {
    const mine = store.prefs
    store.prefs = {}
    store.loading = true
    at('/journal')
    act(() => { store.prefs = mine; store.loading = false; seen.go('/journal-2-0/trade/7') })      // both at once
    act(() => { vi.runAllTimers() })
    visit('/journal')
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['First', 'Trades', 'Mine', 'New board'])
    expect(stored().boards).toHaveLength(3)
  })
  it('the steps Undo can take back go along: a board deleted before a trade was opened can still be brought back', () => {
    store.prefs = kept('b-1')
    at('/journal')
    act(() => { seen.api.deleteBoard('b-3') })
    visit('/journal-2-0/trade/7')
    visit(-1)
    expect(tabs()).toEqual(['First', 'Trades', 'New board', 'Undo'])
    fireEvent.click(screen.getByText('Undo'))
    expect(tabs()).toEqual(['First', 'Trades', 'Mine', 'New board'])
    quiet()
    expect(stored().boards.map((b) => b.name)).toEqual(['First', 'Trades', 'Mine'])
  })
})

describe('Undo', () => {
  it('takes back the change to the boards, and leaves the dates, the filter and the look as they are now', () => {
    store.prefs = kept('b-1', { range: 'ytd', setups: ['Flag'] })
    at('/journal')
    act(() => { seen.api.removeWidget('w-1') })
    act(() => { seen.api.setSetting('range', 'last_30d'); seen.api.setFilter('side', 'Short'); seen.api.setSetting('setups', undefined); seen.api.setSetting('lookFrom', 'own') })
    act(() => { seen.api.undo() })
    expect(seen.api.peek().boards[0].widgets.map((w) => w.id)).toEqual(['w-1'])
    expect(seen.api.peek().settings).toEqual({ sections: 1, tidy: 1, range: 'last_30d', side: 'Short', lookFrom: 'own' })
  })
  it('of taking the new boards brings the offer of them back; of an earlier change it does not', () => {
    store.prefs = kept('b-1', { tidy: 2 })
    at('/journal')
    act(() => { seen.api.renameBoard('b-3', 'Other') })
    act(() => { seen.api.takeStarters() })
    expect(seen.api.peek().settings.tidy).toBe(1)
    act(() => { seen.api.undo() })
    expect([seen.api.peek().settings.tidy, seen.api.peek().boards.map((b) => b.name)]).toEqual([2, ['First', 'Trades', 'Other']])
    act(() => { seen.api.setSetting('tidy', 1) })        // "Keep mine"
    act(() => { seen.api.undo() })
    expect([seen.api.peek().settings.tidy, seen.api.peek().boards.map((b) => b.name)]).toEqual([1, ['First', 'Trades', 'Mine']])
  })
})

describe('a filter that stands in the address of a board', () => {
  const NARROWED = { range: 'ytd', side: 'Long', symbol: 'AMD', mistakes: ['chased'] }
  const VCP = '/journal/trades?seg=closed&sc_acct=a-1&sc_setup=VCP&sc_v=1'
  const own = { sections: 1, tidy: 1 }
  const asked = { ...own, range: 'all', setups: ['VCP'] }
  const settings = () => seen.api.peek().settings
  beforeEach(() => { store.prefs = kept('b-1', NARROWED) })

  it.each([
    ['a press in the app', () => { at('/journal'); visit(VCP) }],
    ['a link or a reload', () => { at(VCP); expect(seen.first, 'from the first draw on').toEqual(asked) }],
    ['a link, with the boards still to be read', () => { store.loading = true; at(VCP); act(() => store.put({ loading: false })) }],
    ['a link, for a member with no boards kept yet', () => { store.prefs = {}; store.loading = true; at(VCP); act(() => store.put({ loading: false })) }],
  ])('is the board\'s own from then on: %s', (_, arrive) => {
    arrive()
    expect(shown()).toBe('Trades')
    expect(settings()).toEqual(asked)                    // what the address does not name is cleared: the log shows what the door counted
    expect(tabs()).not.toContain('Undo')
    quiet()
    expect(seen.address, 'and out of the address, which keeps the rest').toBe('/journal/trades?seg=closed')
    expect(stored().settings).toEqual(asked)
    // so what the member chooses next stays, also over a reload
    act(() => { seen.api.setFilter('setups', undefined) })
    quiet()
    cleanup()
    at(seen.address)
    expect(settings()).toEqual({ ...own, range: 'all' })
  })
  it('on the Journal\'s own address it goes to the board the Journal opens on', () => {
    at('/journal?sc_side=Short')
    quiet()
    expect([shown(), seen.address]).toEqual(['First', '/journal'])
    expect(settings()).toEqual({ ...own, range: 'all', side: 'Short' })
    cleanup()
    store.prefs = kept('b-2', NARROWED)
    at('/journal?x=1&sc_side=Short')
    quiet()
    expect([shown(), seen.address, settings().side]).toEqual(['Trades', '/journal/trades?x=1', 'Short'])
  })
  it('its dates are the range that says the same', () => {
    vi.setSystemTime(new Date('2026-12-31T15:00:00Z'))
    at('/journal/trades?sc_from=2026-10-03&sc_to=2026-12-31&sc_v=1')
    expect(settings()).toEqual({ ...own, range: 'last_90d' })
  })
  it('a tag waits in the address until the account says whether it is a feeling', () => {
    at('/journal/trades?sc_tag=fomo,late')
    quiet()
    expect(seen.address).toBe('/journal/trades?sc_tag=fomo,late')
    act(() => store.put({ feelings: ['fomo'] }))
    quiet()
    expect(seen.address).toBe('/journal/trades')
    expect(settings()).toEqual({ ...own, range: 'all', mistakes: ['late'], emotions: ['fomo'] })
  })
  it('an address without one changes nothing, and neither does one that names only the account', () => {
    at('/journal')
    visit('/journal/trades?seg=closed')
    visit('/journal/trades?sc_acct=a-1&sc_v=1')
    quiet()
    expect(settings()).toEqual({ ...own, ...NARROWED })
    expect(seen.address).toBe('/journal/trades')
  })
  it('a page no board stands for keeps its filter in its address, and the boards keep theirs', () => {
    for (const page of ['/journal/insights?sc_setup=VCP&sc_v=1', '/journal-2-0/trade/7?sc_setup=VCP&sc_v=1']) {
      at('/journal')
      visit(page)
      quiet()
      expect([shown(), seen.address]).toEqual(['a page', page])
      expect(settings()).toEqual({ ...own, ...NARROWED })
      cleanup()
    }
  })
})
