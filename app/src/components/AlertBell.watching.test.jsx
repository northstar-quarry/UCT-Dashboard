// App defect D12 (2026-12-19): an empty bell says how many price alerts are being watched, instead of "No alerts yet".
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { AuthContext } from '../context/AuthContext'
import AlertBell from './AlertBell'

vi.mock('../utils/alertSound', () => ({
  playAlertSound: () => {}, showBrowserNotification: () => {}, requestNotificationPermission: () => {},
}))
vi.mock('../hooks/usePreferences', () => ({ default: () => ({ prefs: { alert_sound: 'off' }, savePref: () => {} }) }))

let watching = []
beforeEach(() => {
  watching = []
  global.fetch = vi.fn((url) => {
    const u = String(url)
    const body = u.startsWith('/api/watchlist-alerts') ? watching : u.startsWith('/api/alerts') ? [] : {}
    return Promise.resolve({ ok: true, json: () => Promise.resolve(body) })
  })
})
const open = () => {
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <MemoryRouter>
        <AuthContext.Provider value={{ user: { id: 'u1' }, loading: false }}><AlertBell /></AuthContext.Provider>
      </MemoryRouter>
    </SWRConfig>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
}

describe('AlertBell empty state', () => {
  it('names the watched price alerts when nothing has fired', async () => {
    watching = [{ id: 1, sym: 'NVDA', is_active: 1 }, { id: 2, sym: 'AMD', is_active: 1 }, { id: 3, sym: 'X', is_active: 0 }]
    open()
    await waitFor(() => expect(screen.getByText('Nothing has fired yet. Watching 2 price alerts.')).toBeTruthy())
  })
  it('control: nothing watched reads "No notifications yet" (the bell is the notification feed)', async () => {
    open()
    await waitFor(() => expect(screen.getByText('No notifications yet')).toBeTruthy())
  })
  it('a closed bell does not read the watched alerts (no poll for a closed panel)', async () => {
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <MemoryRouter>
          <AuthContext.Provider value={{ user: { id: 'u1' }, loading: false }}><AlertBell /></AuthContext.Provider>
        </MemoryRouter>
      </SWRConfig>,
    )
    await new Promise((r) => setTimeout(r, 30))
    expect(global.fetch.mock.calls.some(([u]) => String(u).startsWith('/api/watchlist-alerts'))).toBe(false)
  })
})
