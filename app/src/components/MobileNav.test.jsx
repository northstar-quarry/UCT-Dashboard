// Notebook simplify pass 2 (A7): the phone top bar names the page a member is on. On the Notebook it said
// "Journal" (the longest matching prefix was /journal); it says "Notebook" on every /journal/notebook address,
// and every other Journal page still says "Journal".
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { SWRConfig } from 'swr'
import MobileNav, { titleFor } from './MobileNav'
import { AuthContext } from '../context/AuthContext'
import useSupportUnread, { SUPPORT_UNREAD_KEY } from '../hooks/useSupportUnread'

// the bell brings its own requests and sounds: not what is under test here
vi.mock('./AlertBell', () => ({ default: () => <button type="button" aria-label="Alerts" /> }))

describe('the phone top bar title (titleFor)', () => {
  it('reads "Notebook" on the Notebook and on any address under it', () => {
    expect(titleFor('/journal/notebook')).toBe('Notebook')
    expect(titleFor('/journal/notebook/setups')).toBe('Notebook')
  })

  it('still reads "Journal" on the rest of the Journal', () => {
    expect(titleFor('/journal')).toBe('Journal')
    expect(titleFor('/journal/trades')).toBe('Journal')
    // a prefix match is whole segments only: a sibling that merely starts with the word is not the Notebook
    expect(titleFor('/journal/notebooks')).toBe('Journal')
  })

  it('an address no row names falls back to the app name', () => {
    expect(titleFor('/nowhere')).toBe('UCT')
  })
})

// 2026-12-26: on a phone nothing showed that support had replied until the menu was opened. The top bar carries its
// own mark while a reply is waiting. Every name here is made up.
describe('the phone top bar: a reply from support, not yet read', () => {
  let count
  beforeEach(() => {
    count = 0
    globalThis.fetch = vi.fn(async (url) => (String(url) === SUPPORT_UNREAD_KEY
      ? { ok: true, json: async () => ({ count }) }
      : { ok: true, json: async () => ({}) }))
  })
  afterEach(() => { vi.restoreAllMocks() })

  const asked = () => globalThis.fetch.mock.calls.filter(([url]) => String(url) === SUPPORT_UNREAD_KEY).length
  function Where() {
    const loc = useLocation()
    return <output data-testid="where">{loc.pathname + loc.search}</output>
  }
  /** The sidebar's own reader of the count: it is mounted at every width, phones included (Layout.jsx). */
  function Sidebar() {
    return <output data-testid="sidebar">{useSupportUnread(true)}</output>
  }
  function bar({ at = '/today', user = { id: 'u1', email: 'm@local.dev' }, sidebar = false, auth = true } = {}) {
    const tree = (
      <MemoryRouter initialEntries={[at]}>
        {sidebar && <Sidebar />}
        <MobileNav />
        <Where />
      </MemoryRouter>
    )
    return render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 8000 }}>
        {auth ? <AuthContext.Provider value={{ user }}>{tree}</AuthContext.Provider> : tree}
      </SWRConfig>,
    )
  }
  const mark = () => document.querySelector('[data-support-reply-mark]')

  it('nothing unread: no mark, and the bar is as it was', async () => {
    bar()
    await waitFor(() => expect(asked()).toBe(1))
    expect(mark()).toBeNull()
    expect(within(screen.getByRole('banner')).getAllByRole('button').map((b) => b.getAttribute('aria-label')))
      .toEqual(['Search', 'Market movers', 'Alerts'])
  })

  it('one unread reply: a button named for it, with the unread dot, first in the row so nothing after it moves', async () => {
    count = 1
    bar()
    const button = await screen.findByRole('button', { name: 'Support, 1 new reply' })
    expect(button).toBe(mark())
    const dot = button.querySelector('[data-support-unread]')
    expect(dot).not.toBeNull()
    expect(dot.getAttribute('aria-hidden')).toBe('true')            // the name says it; the dot is for the eye
    expect(within(screen.getByRole('banner')).getAllByRole('button').map((b) => b.getAttribute('aria-label')))
      .toEqual(['Support, 1 new reply', 'Search', 'Market movers', 'Alerts'])
  })

  it('several: "Support, 3 new replies"', async () => {
    count = 3
    bar()
    expect(await screen.findByRole('button', { name: 'Support, 3 new replies' })).toBeInTheDocument()
  })

  it('a press opens Support, where the conversation is marked; there the mark is not shown', async () => {
    count = 2
    bar({ at: '/charts' })
    fireEvent.click(await screen.findByRole('button', { name: 'Support, 2 new replies' }))
    expect(screen.getByTestId('where').textContent).toBe('/support')
    expect(mark()).toBeNull()
  })

  it('on Support itself (a conversation open, too) there is no mark', async () => {
    count = 2
    bar({ at: '/support?t=t1' })
    await waitFor(() => expect(asked()).toBe(1))
    expect(mark()).toBeNull()
  })

  it('⛔ the same request as the sidebar: with both mounted, the count is asked for ONCE', async () => {
    count = 1
    bar({ sidebar: true })
    await screen.findByRole('button', { name: 'Support, 1 new reply' })
    expect(screen.getByTestId('sidebar').textContent).toBe('1')
    expect(asked()).toBe(1)
  })

  it('nobody signed in: nothing is asked for and nothing is shown', async () => {
    count = 4
    bar({ user: null })
    await Promise.resolve()
    expect(asked()).toBe(0)
    expect(mark()).toBeNull()
  })

  it('with no member context at all (an isolated render) the bar still draws', () => {
    count = 4
    expect(() => bar({ auth: false })).not.toThrow()
    expect(screen.getByRole('button', { name: 'Search' })).toBeInTheDocument()
    expect(asked()).toBe(0)
  })

  it('the dot is the app\'s unread dot (6px, the house gold) and the button is a full touch target', () => {
    const here = fileURLToPath(import.meta.url)
    const css = fs.readFileSync(here.replace(/MobileNav\.test\.jsx$/, 'MobileNav.module.css'), 'utf8')
    const dot = /\.replyDot\s*\{([^}]*)\}/.exec(css)?.[1] || ''
    expect(dot).toMatch(/width:\s*6px/)
    expect(dot).toMatch(/height:\s*6px/)
    expect(dot).toMatch(/border-radius:\s*50%/)
    expect(dot).toMatch(/background:\s*var\(--ut-gold\)/)
    // it wears the top bar's own button class, whose box is the 44px floor
    const source = fs.readFileSync(here.replace(/MobileNav\.test\.jsx$/, 'MobileNav.jsx'), 'utf8')
    expect(source).toMatch(/styles\.moversBtn\} \$\{styles\.replyBtn\}/)
    const box = /\.moversBtn\s*\{([^}]*)\}/.exec(css)?.[1] || ''
    expect(box).toMatch(/width:\s*var\(--tap-min\)/)
    expect(box).toMatch(/height:\s*var\(--tap-min\)/)
  })
})

// 2026-12-29 (phone UX audit #13): the chevron was always named for the route's parent ("Back to Charts" on a stock
// page) while the press walked history, so Today -> search NVDA -> Back said Charts and went to Today.
describe('the phone top bar: the Back chevron is named for what the press does', () => {
  const before = window.history.state
  afterEach(() => { window.history.replaceState(before, '') })

  function Where() {
    const loc = useLocation()
    return <output data-testid="where">{loc.pathname}</output>
  }
  /**
   * The app's BrowserRouter numbers its entries on window.history (`state.idx`); a MemoryRouter keeps its own list and
   * writes nothing there, so the test writes the number the member's browser would hold for the last entry.
   */
  function open(entries) {
    window.history.replaceState({ idx: entries.length - 1 }, '')
    return render(
      <MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
        <MobileNav />
        <Where />
      </MemoryRouter>,
    )
  }
  const names = () => within(screen.getByRole('banner')).getAllByRole('button').map((b) => b.getAttribute('aria-label'))

  it('a screen of the app is behind it: plain "Back", and the press returns THERE, not to the parent', () => {
    open(['/today', '/research/NVDA'])
    expect(names()[0]).toBe('Back')
    expect(screen.queryByRole('button', { name: /Back to/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByTestId('where').textContent).toBe('/today')
  })

  it('opened first (a shared link, a notification): "Back to Charts", and the press goes to Charts', () => {
    open(['/research/NVDA'])
    expect(names()[0]).toBe('Back to Charts')
    fireEvent.click(screen.getByRole('button', { name: 'Back to Charts' }))
    expect(screen.getByTestId('where').textContent).toBe('/charts')
  })

  it('the name follows the address: the same bar says "Back" once the member has moved on inside the app', () => {
    open(['/charts', '/community', '/community/abc123'])
    expect(names()[0]).toBe('Back')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByTestId('where').textContent).toBe('/community')
    // a root screen has no chevron at all, with or without history
    expect(names()).toEqual(['Search', 'Market movers', 'Alerts'])
  })
})
