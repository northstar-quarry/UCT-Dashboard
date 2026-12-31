// The boards go along when the bar is drawn anew: a trade's own page and the board it was opened from are two pages to the app (App.jsx).
import { useEffect } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom'

const store = vi.hoisted(() => ({ prefs: {}, loading: false, watchers: new Set(), put(next) { Object.assign(store, next); store.watchers.forEach((w) => w()) } }))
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

const seen = { go: null, api: null }
function Bar() {
  const [boards, api] = useJournalBoards(true, null, useAddress())
  const { showsPage, go } = useBoardAddress(boards, api)
  const navigate = useNavigate()
  useEffect(() => { Object.assign(seen, { go: navigate, api }) })
  return (
    <>
      <output>{showsPage ? 'a page' : boards.board.name}</output>
      {boards.boards.map((b) => <button key={b.id} type="button" onClick={() => go(b.id)}>{b.name}</button>)}
      <button type="button" onClick={() => { if (api.addBoard('New one')) go() }}>New board</button>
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
beforeEach(() => { vi.useFakeTimers(); store.prefs = kept('b-2'); store.loading = false })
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
})
