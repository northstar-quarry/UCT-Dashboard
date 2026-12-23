// Lane R2 (iPad hardware keyboards): Cmd/Ctrl+1..5 pick the tab bar's tabs (More last), / opens search where the page
// did not use the key, and in the iPad app the same list goes to the hold-Command overlay (bridge v10 `key-commands`)
// and a press there comes back as { id }.
import { render, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { AuthContext } from '../../context/AuthContext'
import AppTabBar, { keyMenuFor } from './AppTabBar'

function Where() { return <div data-testid="where">{useLocation().pathname}</div> }

let touch = true
beforeEach(() => {
  touch = true
  window.matchMedia = vi.fn((q) => ({ matches: q.includes('max-width: 1024px') ? touch : false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
})
afterEach(() => { delete window.uctNative; vi.useRealTimers() })

function renderBar({ user = { id: 'u1' }, community = true, onMore = vi.fn(), onSearch = vi.fn() } = {}) {
  global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ enabled: community }) }))
  const r = render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <AuthContext.Provider value={{ user, isPaid: true }}>
        <MemoryRouter initialEntries={['/charts']}>
          <AppTabBar onMore={onMore} onSearch={onSearch} />
          <Routes><Route path="*" element={<Where />} /></Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    </SWRConfig>,
  )
  return { ...r, onMore, onSearch }
}

const where = () => screen.getByTestId('where').textContent

function fakeShell() {
  const sent = []
  const subs = []
  window.uctNative = {
    platform: 'ios', bridgeVersion: 10, capabilities: ['key-commands'],
    keyCommands: {
      set: vi.fn(async (list) => { sent.push(list); return { count: list.length } }),
      onCommand: vi.fn((cb) => { subs.push(cb); return () => subs.splice(subs.indexOf(cb), 1) }),
    },
  }
  return { sent, subs }
}

describe('AppTabBar hardware keyboard (lane R2)', () => {
  test('Cmd+2 opens the second tab, Ctrl+4 the fourth, Cmd+5 opens More', async () => {
    const { onMore } = renderBar()
    await screen.findByText('Community')
    fireEvent.keyDown(window, { key: '2', metaKey: true })
    expect(where()).toBe('/journal')
    fireEvent.keyDown(window, { key: '4', ctrlKey: true })
    expect(where()).toBe('/options-flow')
    fireEvent.keyDown(window, { key: '5', metaKey: true })
    expect(onMore).toHaveBeenCalledTimes(1)
  })

  test('with Community dark the visible tabs renumber: Cmd+3 is Options Flow, Cmd+4 is More', async () => {
    const { onMore } = renderBar({ community: false })
    await act(async () => {})
    fireEvent.keyDown(window, { key: '3', metaKey: true })
    expect(where()).toBe('/options-flow')
    fireEvent.keyDown(window, { key: '4', metaKey: true })
    expect(onMore).toHaveBeenCalledTimes(1)
  })

  test('a bare digit, a shifted digit and the desktop tier leave the key alone', async () => {
    renderBar()
    await screen.findByText('Community')
    fireEvent.keyDown(window, { key: '2' })
    fireEvent.keyDown(window, { key: '2', metaKey: true, shiftKey: true })
    expect(where()).toBe('/charts')
    touch = false
    const ev = new KeyboardEvent('keydown', { key: '2', metaKey: true, cancelable: true })
    window.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(false)
    expect(where()).toBe('/charts')
  })

  test('an open modal sheet keeps the tab keys from moving the page under it', async () => {
    renderBar()
    await screen.findByText('Community')
    const sheet = document.createElement('div')
    sheet.setAttribute('aria-modal', 'true')
    document.body.appendChild(sheet)
    fireEvent.keyDown(window, { key: '2', metaKey: true })
    expect(where()).toBe('/charts')
    sheet.remove()
  })

  test('/ opens search unless the page used the key, and never from a text field', () => {
    vi.useFakeTimers()
    const { onSearch } = renderBar()
    fireEvent.keyDown(window, { key: '/' })
    vi.advanceTimersByTime(5)
    expect(onSearch).toHaveBeenCalledTimes(1)
    // a page that answers / itself prevents it (Settings' section search, the screener's filters)
    const used = (e) => { if (e.key === '/') e.preventDefault() }
    document.addEventListener('keydown', used)
    fireEvent.keyDown(document.body, { key: '/' })
    vi.advanceTimersByTime(5)
    expect(onSearch).toHaveBeenCalledTimes(1)
    document.removeEventListener('keydown', used)
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    fireEvent.keyDown(input, { key: '/' })
    vi.advanceTimersByTime(5)
    expect(onSearch).toHaveBeenCalledTimes(1)
    input.remove()
  })

  test('signed out: no key does anything', () => {
    vi.useFakeTimers()
    const { onSearch } = renderBar({ user: null })
    fireEvent.keyDown(window, { key: '/' })
    vi.advanceTimersByTime(5)
    expect(onSearch).not.toHaveBeenCalled()
  })

  test('the menu: Search, then each visible tab with Cmd+N, More last', () => {
    expect(keyMenuFor([{ label: 'Charts' }, { label: 'Journal' }])).toEqual([
      { id: 'search', title: 'Search', input: 'k', modifiers: ['command'] },
      { id: 'tab.1', title: 'Charts', input: '1', modifiers: ['command'] },
      { id: 'tab.2', title: 'Journal', input: '2', modifiers: ['command'] },
      { id: 'tab.3', title: 'More', input: '3', modifiers: ['command'] },
    ])
  })

  test('in the iPad app the overlay gets the visible tabs, and a press there picks the tab or opens search', async () => {
    const shell = fakeShell()
    const { onSearch, onMore } = renderBar()
    await screen.findByText('Community')
    await act(async () => {})
    expect(shell.sent.at(-1).map((c) => c.title)).toEqual(['Search', 'Charts', 'Journal', 'Community', 'Options Flow', 'More'])
    act(() => shell.subs[0]({ id: 'tab.2' }))
    expect(where()).toBe('/journal')
    act(() => shell.subs[0]({ id: 'tab.5' }))
    expect(onMore).toHaveBeenCalledTimes(1)
    act(() => shell.subs[0]({ id: 'search' }))
    expect(onSearch).toHaveBeenCalledTimes(1)
    act(() => shell.subs[0]({ id: '' }))
    expect(where()).toBe('/journal')
  })

  test('signed out in the app, the overlay is emptied', async () => {
    const shell = fakeShell()
    renderBar({ user: null })
    await act(async () => {})
    expect(shell.sent.at(-1)).toEqual([])
    expect(shell.subs).toHaveLength(0)
  })
})
