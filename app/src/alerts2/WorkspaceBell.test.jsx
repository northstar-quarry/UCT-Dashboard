// app/src/alerts2/WorkspaceBell.test.jsx — the bell wiggles when an alert goes off and counts what hasn't been checked.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { AuthContext } from '../context/AuthContext'
import WorkspaceBell from './WorkspaceBell'
import { popSampleAlert } from './popBus'

const renderBell = () => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <AuthContext.Provider value={{ user: { id: 'u1' } }}>
      <MemoryRouter><WorkspaceBell /></MemoryRouter>
    </AuthContext.Provider>
  </SWRConfig>)

describe('WorkspaceBell badge', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => [] })))
  })
  it('wiggles and counts each alert that goes off; opening the bell clears the count', () => {
    renderBell()
    expect(screen.queryByTestId('bell-count')).toBeNull()
    act(() => { popSampleAlert(); popSampleAlert() })
    expect(screen.getByTestId('bell-count').textContent).toBe('2')
    expect(screen.getByTestId('workspace-bell').querySelector('span').className).toMatch(/wiggle/)
    fireEvent.click(screen.getByTestId('workspace-bell'))
    expect(screen.queryByTestId('bell-count')).toBeNull()
  })
})

describe('WorkspaceBell inbox', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => [] })))
  })
  it('lists the sample alerts it counted', () => {
    renderBell()
    act(() => { popSampleAlert() })
    fireEvent.click(screen.getByTestId('workspace-bell'))
    expect(screen.getByTestId('workspace-bell-menu').textContent).toMatch(/NVDA|AAPL|TSLA|SPY/)
    expect(screen.getByTestId('workspace-bell-menu').textContent).toMatch(/Sample ·/)
  })
})

describe('WorkspaceBell inbox actions', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => [] })))
  })
  it('Delete asks first, then removes the row; Clear all asks first, then empties the Inbox', () => {
    renderBell()
    act(() => { popSampleAlert(); popSampleAlert(); popSampleAlert() })
    fireEvent.click(screen.getByTestId('workspace-bell'))
    expect(screen.getAllByTestId('bell-inbox-row')).toHaveLength(3)
    fireEvent.click(screen.getAllByTestId('bell-row-delete')[0])
    fireEvent.click(screen.getByTestId('bell-row-delete-confirm'))
    expect(screen.getAllByTestId('bell-inbox-row')).toHaveLength(2)
    fireEvent.click(screen.getByTestId('bell-clear'))
    expect(screen.getAllByTestId('bell-inbox-row')).toHaveLength(2)
    fireEvent.click(screen.getByTestId('bell-clear-confirm'))
    expect(screen.queryAllByTestId('bell-inbox-row')).toHaveLength(0)
  })
  it('Set again on a sample opens Create alert on its symbol', async () => {
    renderBell()
    const opened = []
    const on = (e) => opened.push(e.detail)
    window.addEventListener('uct:alert-create', on)
    act(() => { popSampleAlert() })
    fireEvent.click(screen.getByTestId('workspace-bell'))
    fireEvent.click(screen.getByTestId('bell-row-again'))
    await act(async () => {})
    window.removeEventListener('uct:alert-create', on)
    expect(opened[0]?.sym).toMatch(/^[A-Z]+$/)
  })
})

// ⛔ The bell is a PASSIVE reader of the feed the app-wide center alert polls (ChartsWorkspace.routeLayer RL2): it lists
// what that poller read and never fetches the feed on its own, except when the member opens it.
import useSWR from 'swr'
function Poller() {   // the same key and options as alerts2/AlertPopHost
  useSWR(['/api/alerts?limit=20', 'u1'], ([url]) => fetch(url).then((r) => r.json()), { refreshInterval: 60000 })
  return null
}
describe('WorkspaceBell reads the shared feed', () => {
  const ROW = { id: 77, title: 'NVDA crossed above 150 (sample)', message: 'm', read: false, timestamp: new Date().toISOString() }
  beforeEach(() => { localStorage.clear() })
  const mount = (withPoller) => render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <AuthContext.Provider value={{ user: { id: 'u1' } }}>
        {withPoller && <Poller />}
        <MemoryRouter><WorkspaceBell /></MemoryRouter>
      </AuthContext.Provider>
    </SWRConfig>)
  it('alone, it fetches nothing', async () => {
    const f = vi.fn(async () => ({ ok: true, json: async () => [ROW] }))
    vi.stubGlobal('fetch', f)
    mount(false)
    await act(() => new Promise((r) => setTimeout(r, 30)))
    expect(f.mock.calls.filter(([u]) => String(u).startsWith('/api/alerts?'))).toEqual([])
  })
  it('beside the poller, it counts and lists the poller\'s rows', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => [ROW] })))
    mount(true)
    expect(await screen.findByTestId('bell-count')).toHaveTextContent('1')
    fireEvent.click(screen.getByTestId('workspace-bell'))
    expect(await screen.findByText(/NVDA crossed above 150/)).toBeInTheDocument()
  })
})

describe('WorkspaceBell: Show in Inbox (owner 12-28: "say they only want their alerts")', () => {
  beforeEach(() => { localStorage.clear() })
  it('the filter in the menu turns a kind of notification off, and back on', async () => {
    const now = new Date().toISOString()
    const rows = [
      { id: 1, type: 'price_alert', title: 'Alert: SPY sample', message: 'm', read: false, timestamp: now },
      { id: 2, type: 'catalyst_alert', title: 'Catalyst: sample', message: 'm', read: false, timestamp: now },
    ]
    vi.stubGlobal('fetch', vi.fn(async (u) => ({ ok: true, json: async () => (String(u).startsWith('/api/alerts?') ? rows : {}) })))
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <AuthContext.Provider value={{ user: { id: 'u1' } }}>
          <Poller />
          <MemoryRouter><WorkspaceBell /></MemoryRouter>
        </AuthContext.Provider>
      </SWRConfig>)
    expect(await screen.findByTestId('bell-count')).toHaveTextContent('2')
    fireEvent.click(screen.getByTestId('workspace-bell'))
    expect(await screen.findByText('Catalyst: sample')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('bell-kinds'))
    const box = screen.getByTestId('bell-kind-catalysts')
    expect(box).toBeChecked()
    fireEvent.click(box)
    expect(screen.getByTestId('bell-kind-catalysts')).not.toBeChecked()
    fireEvent.click(screen.getByText('Done'))
    expect(screen.queryByText('Catalyst: sample')).toBeNull()
    expect(screen.getByText('Alert: SPY sample')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('bell-kinds'))
    fireEvent.click(screen.getByTestId('bell-kind-catalysts'))
    fireEvent.click(screen.getByText('Done'))
    expect(screen.getByText('Catalyst: sample')).toBeInTheDocument()
  })
})

describe('WorkspaceBell: Active rows (owner 12-29: hover actions like the Inbox)', () => {
  beforeEach(() => { localStorage.clear() })
  it('Pause asks the server, and Delete asks first, then deletes', async () => {
    const armed = [{ id: 9, sym: 'SPY', direction: 'above', target_price: 9999, is_active: 1, paused: 0 }]
    const f = vi.fn(async (u) => ({ ok: true, status: 200, headers: new Headers(),
      json: async () => (String(u).startsWith('/api/watchlist-alerts') ? armed : {}), text: async () => '{}' }))
    vi.stubGlobal('fetch', f)
    renderBell()
    fireEvent.click(screen.getByTestId('workspace-bell'))
    fireEvent.click(screen.getByRole('tab', { name: /Active/ }))
    expect(await screen.findByTestId('bell-active-row')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('bell-active-pause'))
    await act(async () => {})
    expect(f.mock.calls.some(([u, o]) => String(u) === '/api/watchlist-alerts/9/pause' && o?.method === 'POST' && JSON.parse(o.body).paused === true)).toBe(true)
    fireEvent.click(screen.getByTestId('bell-active-delete'))
    expect(f.mock.calls.some(([, o]) => o?.method === 'DELETE')).toBe(false)
    fireEvent.click(screen.getByTestId('bell-active-delete-confirm'))
    await act(async () => {})
    expect(f.mock.calls.some(([u, o]) => String(u) === '/api/watchlist-alerts/9' && o?.method === 'DELETE')).toBe(true)
  })
})
