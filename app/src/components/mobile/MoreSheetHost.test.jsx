// app/src/components/mobile/MoreSheetHost.test.jsx — the instant More menu (UX audit 2026-12-27, finding 4).
// More opened before the lazy sheet has loaded draws the SHELL's menu in the same commit. These hold it to the full
// menu's own rows (one list, moreNav.js) for every kind of member, pin that one opening is never swapped for another,
// and pin the one opening that still waits for the full menu (a member with no row to draw).
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import useSWR, { SWRConfig } from 'swr'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AuthContext } from '../../context/AuthContext'
import { lazyDoor } from '../lazyDoor'

vi.mock('../../hooks/useSupportUnread', () => ({ default: () => 0 }))
vi.mock('../../hooks/usePreferences', () => ({ default: () => ({ prefs: {} }), parsePref: (raw, fallback) => raw ?? fallback }))
import MoreSheet from './MoreSheet'
import MoreSheetHost from './MoreSheetHost'

const COMMUNITY = '/api/community/status'
const member = (over = {}) => ({ user: { id: 1, display_name: 'Pat', role: null }, plan: 'pro', isPaid: true, logout: async () => {}, ...over })
const inApp = () => { window.uctNative = { platform: 'ios', bridgeVersion: 3, capabilities: [], billingMode: 'none' } }
/** A chunk that never arrives (offline, or a slow first load). */
const neverDoor = () => lazyDoor(() => new Promise(() => {}))

function Where() { const { pathname } = useLocation(); return <div data-testid="where">{pathname}</div> }
/** Renders under one member and one SWR cache (`cache` is what the app already holds, e.g. the tab bar's reads). */
function mount(ui, auth, cache = new Map()) {
  const wrapper = ({ children }) => (
    <SWRConfig value={{ provider: () => cache }}>
      <AuthContext.Provider value={auth}><MemoryRouter initialEntries={['/today']}>{children}<Where /></MemoryRouter></AuthContext.Provider>
    </SWRConfig>
  )
  return render(ui, { wrapper })
}
/** Every row in the sheet's scrolling body, as a member meets it: its name, the page its press warms, whether it is lit. */
const rows = () => [...document.querySelectorAll('[data-sheet-body] button')].map((b) => ({
  name: b.getAttribute('aria-label') || b.textContent.trim(),
  warms: b.getAttribute('data-prefetch-route'),
  lit: b.getAttribute('aria-current'),
}))
const instantMenu = () => document.querySelector('[data-more-instant]')

let communityOn = true
beforeEach(() => {
  communityOn = true
  globalThis.fetch = vi.fn(async (url) => ({ ok: true, json: async () => (String(url).includes(COMMUNITY) ? { enabled: communityOn } : {}) }))
})
afterEach(() => { delete window.uctNative })

test.each([
  ['a paid member on the web', member(), false],
  ['a free member on the web (locked rows)', member({ plan: 'free', isPaid: false }), false],
  ['an admin', member({ user: { id: 1, display_name: 'Pat', role: 'admin' } }), false],
  ['a paid member in the phone app', member(), true],
])('%s: the instant menu lists exactly the rows of the full menu', async (_who, auth, app) => {
  if (app) inApp()
  const cache = new Map()
  const full = mount(<MoreSheet open onClose={() => {}} />, auth, cache)
  await screen.findByText('Community')                 // its own read of the dark-launch gate has landed (and is held in `cache`)
  const fullRows = rows()
  full.unmount()
  expect(fullRows.map((r) => r.name)).toContain('Sign out')   // CONTROL: these are the full menu's rows
  expect(fullRows.length).toBeGreaterThan(15)

  mount(<MoreSheetHost open onClose={() => {}} door={neverDoor()} />, auth, cache)
  expect(instantMenu()).toBeTruthy()
  // everything but Sign out (and the Website link, not a button), which only the full menu has
  expect(rows()).toEqual(fullRows.filter((r) => r.name !== 'Sign out'))
})

test('opened before the door has loaded: the menu is on screen at once, asks the network for nothing, and its rows work', () => {
  const onClose = vi.fn()
  const view = mount(<MoreSheetHost open={false} onClose={onClose} door={neverDoor()} />, member())
  expect(screen.queryByRole('dialog')).toBeNull()      // closed and never loaded: nothing is drawn
  const door = neverDoor()
  view.rerender(<MoreSheetHost open onClose={onClose} door={door} />)
  // no await: the rows are in the commit that opened it
  expect(instantMenu()).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Today' })).toHaveAttribute('aria-current', 'page')
  expect(screen.getByRole('button', { name: 'My alerts' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Report a problem' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Help' })).toBeInTheDocument()
  // nothing is held about Community's dark launch, so its row is left out (the full menu's first frame does the same)
  expect(screen.queryByRole('button', { name: 'Community' })).toBeNull()
  expect(globalThis.fetch).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Morning Wire' }))
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(screen.getByTestId('where').textContent).toBe('/morning-wire')
})

test('Community shows from the answer the tab bar already holds, with no request of its own', async () => {
  const cache = new Map()
  const fetcher = (url) => fetch(url).then((r) => r.json())
  function TabBarStandIn() { const { data } = useSWR(COMMUNITY, fetcher); return <div data-testid="gate">{data?.enabled ? 'on' : 'off'}</div> }
  const held = mount(<TabBarStandIn />, member(), cache)
  await vi.waitFor(() => expect(screen.getByTestId('gate').textContent).toBe('on'))
  held.unmount()
  globalThis.fetch.mockClear()
  mount(<MoreSheetHost open onClose={() => {}} door={neverDoor()} />, member(), cache)
  expect(screen.getByRole('button', { name: 'Community' })).toBeInTheDocument()
  await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
  expect(globalThis.fetch).not.toHaveBeenCalled()
})

test('one opening is one sheet: the door landing does not swap it; the next opening is the full menu', async () => {
  const door = lazyDoor(() => import('./MoreSheet'))
  const view = mount(<MoreSheetHost open onClose={() => {}} door={door} />, member())
  expect(instantMenu()).toBeTruthy()
  await act(async () => { await door.preload() })
  expect(door.loaded()).toBeTruthy()                    // CONTROL: the full menu is now in hand
  view.rerender(<MoreSheetHost open onClose={() => {}} door={door} />)   // the shell re-renders while the menu is open
  expect(instantMenu()).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull()
  view.rerender(<MoreSheetHost open={false} onClose={() => {}} door={door} />)
  expect(screen.queryByRole('dialog')).toBeNull()
  view.rerender(<MoreSheetHost open onClose={() => {}} door={door} />)
  // the full menu, in the commit that opened it (lazyDoor resolves a loaded module in the same frame)
  expect(instantMenu()).toBeNull()
  expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument()
})

test('a free member in the phone app has no row to draw: that opening waits for the full menu and its Sign out', async () => {
  inApp()
  const door = lazyDoor(() => import('./MoreSheet'))
  mount(<MoreSheetHost open onClose={() => {}} door={door} />, member({ plan: 'free', isPaid: false }))
  expect(instantMenu()).toBeNull()
  expect(await screen.findByRole('button', { name: 'Sign out' })).toBeInTheDocument()
  expect(instantMenu()).toBeNull()
})
