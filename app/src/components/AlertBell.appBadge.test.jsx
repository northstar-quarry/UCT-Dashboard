/**
 * AlertBell inside the phone app (owner decision D4, 2026-12-20): the app icon's badge IS the bell's unread count,
 * so reading the alerts clears it; and the app's "Alerts" quick action opens the list.
 * The controls first prove the bell really has unread rows, so "badge.set(0)" is a change, not a default.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { AuthContext } from '../context/AuthContext'
import AlertBell from './AlertBell'
import { QUICK_ACTION_OPEN_ALERTS } from '../lib/quickActions'

vi.mock('../utils/alertSound', () => ({
  playAlertSound: () => {}, showBrowserNotification: () => {}, requestNotificationPermission: () => {},
}))
vi.mock('../hooks/usePreferences', () => ({
  default: () => ({ prefs: { alert_sound: 'off' }, savePref: () => {} }),
}))

const row = (id, read = false) => ({ id, type: 'price_alert', severity: 'warning', title: `Alert ${id}`,
  message: 'm', timestamp: new Date().toISOString(), read, data: {} })

let feed = []
let uid = 0
const nextUser = () => `badge_u${++uid}` // a fresh SWR key per test

function renderAs(userId) {
  return render(
    <MemoryRouter>
      <AuthContext.Provider value={{ user: { id: userId, email: 'x@t.test' }, loading: false }}>
        <AlertBell />
      </AuthContext.Provider>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  feed = []
  window.uctNative = {
    platform: 'ios', bridgeVersion: 4, shellVersion: '0.1.0', billingMode: 'none', capabilities: ['badge'],
    badge: { set: vi.fn(async () => {}), clear: vi.fn(async () => {}) },
  }
  globalThis.fetch = vi.fn((url, opts) => {
    if (String(url) === '/api/alerts/read-all' && opts?.method === 'POST') {
      feed = feed.map((a) => ({ ...a, read: true }))
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) })
    }
    if (String(url).startsWith('/api/alerts')) return Promise.resolve({ ok: true, json: () => Promise.resolve(feed) })
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) })
  })
})
afterEach(() => { delete window.uctNative; vi.restoreAllMocks() })

describe('AlertBell and the phone app', () => {
  it('sets the icon badge to the unread count, and reading them all clears it', async () => {
    feed = [row('a1'), row('a2'), row('a3', true)]
    renderAs(nextUser())
    await waitFor(() => expect(window.uctNative.badge.set).toHaveBeenCalledWith(2))
    fireEvent.click(screen.getByLabelText('Notifications'))
    await act(async () => { fireEvent.click(screen.getByText('Mark all read')) })
    await waitFor(() => expect(window.uctNative.badge.set).toHaveBeenLastCalledWith(0))
  })

  it('does not touch the badge before the feed has answered', async () => {
    let release
    globalThis.fetch = vi.fn((url) => (String(url).startsWith('/api/alerts?')
      ? new Promise((r) => { release = () => r({ ok: true, json: () => Promise.resolve([row('a1')]) }) })
      : Promise.resolve({ ok: true, json: () => Promise.resolve({}) })))
    renderAs(nextUser())
    await act(() => new Promise((r) => setTimeout(r, 20)))
    expect(window.uctNative.badge.set).not.toHaveBeenCalled()
    await act(async () => { release() })
    await waitFor(() => expect(window.uctNative.badge.set).toHaveBeenCalledWith(1))
  })

  it('the "Alerts" quick action opens the list', async () => {
    feed = [row('q1')]
    renderAs(nextUser())
    await waitFor(() => expect(screen.getByText('1')).toBeInTheDocument())
    expect(screen.queryByText('Alert q1')).toBeNull() // closed: the control
    act(() => { window.dispatchEvent(new Event(QUICK_ACTION_OPEN_ALERTS)) })
    await waitFor(() => expect(screen.getByText('Alert q1')).toBeInTheDocument())
  })
})
