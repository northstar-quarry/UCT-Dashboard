// The other bell (phone nav, Terminal strip) lists what the workspace bell lists (owner 12-29): the member's
// Show in Inbox choices, deleted rows and Clear all are one setting (alert_center_settings), and its Filter sets them too.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { AuthContext } from '../context/AuthContext'
import AlertBell from './AlertBell'

vi.mock('../utils/alertSound', () => ({
  playAlertSound: () => {}, showBrowserNotification: () => {}, requestNotificationPermission: () => {}, setAlertVolume: () => {},
}))

const now = new Date().toISOString()
const ROWS = [
  { id: 1, type: 'price_alert', title: 'Alert: SPY sample', message: 'm', read: false, timestamp: now },
  { id: 2, type: 'catalyst_alert', title: 'Catalyst: sample', message: 'm', read: false, timestamp: now },
]
let prefs = {}
beforeEach(() => {
  prefs = {}
  vi.stubGlobal('fetch', vi.fn(async (u) => {
    const url = String(u)
    const body = url.startsWith('/api/alerts?') ? ROWS : url.startsWith('/api/auth/preferences') ? prefs : url.startsWith('/api/watchlist-alerts') ? [] : {}
    return { ok: true, status: 200, headers: new Headers(), json: async () => body, text: async () => JSON.stringify(body) }
  }))
})
const mount = () => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <MemoryRouter>
      <AuthContext.Provider value={{ user: { id: 'u1' }, loading: false }}><AlertBell /></AuthContext.Provider>
    </MemoryRouter>
  </SWRConfig>)

describe('AlertBell: the member\'s Inbox choices', () => {
  it('a kind turned off elsewhere is not listed or counted here', async () => {
    prefs = { alert_center_settings: JSON.stringify({ inboxMuted: ['catalysts'] }) }
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    expect(await screen.findByText('Alert: SPY sample')).toBeInTheDocument()
    expect(screen.queryByText('Catalyst: sample')).toBeNull()
    expect(screen.getByRole('button', { name: 'Notifications' }).textContent).toMatch(/1/)
  })
  it('control: nothing turned off lists both', async () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    expect(await screen.findByText('Catalyst: sample')).toBeInTheDocument()
    expect(screen.getByText('Alert: SPY sample')).toBeInTheDocument()
  })
  it('inside the phone app an alert about a post on X is neither listed nor counted (lib/xPosts)', async () => {
    ROWS.push({ id: 3, type: 'news_match', title: 'Tweet: ZZQA', message: 'm', read: false, timestamp: now, data: { tweet_url: 'https://x.com/a/status/1' } })
    window.uctNative = { platform: 'android', bridgeVersion: 13, capabilities: [], billingMode: 'none' }
    try {
      mount()
      fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
      expect(await screen.findByText('Alert: SPY sample')).toBeInTheDocument()
      expect(screen.queryByText('Tweet: ZZQA')).toBeNull()
      expect(screen.getByRole('button', { name: 'Notifications' }).textContent).toMatch(/2/)
    } finally { ROWS.pop(); delete window.uctNative }
  })
  it('its Filter turns a kind off, and back on', async () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    expect(await screen.findByText('Catalyst: sample')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('alertbell-kinds'))
    fireEvent.click(screen.getByTestId('alertbell-kind-catalysts'))
    expect(screen.getByTestId('alertbell-kind-catalysts')).not.toBeChecked()
    fireEvent.click(screen.getByTestId('alertbell-kinds'))
    expect(screen.queryByText('Catalyst: sample')).toBeNull()
    expect(screen.getByText('Alert: SPY sample')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('alertbell-kinds'))
    fireEvent.click(screen.getByTestId('alertbell-kind-catalysts'))
    fireEvent.click(screen.getByTestId('alertbell-kinds'))
    expect(screen.getByText('Catalyst: sample')).toBeInTheDocument()
  })
})
