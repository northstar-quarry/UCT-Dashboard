import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import PushNotificationsRow from './PushNotificationsRow'

// iOS PR-9 — the phone app's push row. A fake shell (bridge v3 shape, tests/fixtures/ios_bridge.json)
// and a fake server; nothing here reaches Apple or the network.
const TOKEN = { value: 'A1'.repeat(32), platform: 'ios', environment: 'production',
  bundleId: 'com.uctintelligence.app', appVersion: '1.0.0' }
const AVAILABLE = [{ id: 'price_alerts', label: 'Price alerts' }, { id: 'community', label: 'Community replies' }]

let shell
let server
let calls

function makeShell({ perm = 'prompt', after = 'granted', token = TOKEN, capabilities } = {}) {
  let state = perm
  let tok = { ...token, value: '' }
  const listeners = []
  return {
    platform: 'ios',
    bridgeVersion: 3,
    capabilities: capabilities || ['native-push', 'haptics'],
    push: {
      getPermission: vi.fn(async () => ({ receive: state })),
      requestPermission: vi.fn(async () => { state = after; return { receive: state } }),
      register: vi.fn(async () => { tok = token; setTimeout(() => listeners.forEach((cb) => cb({ value: tok.value })), 5) }),
      onToken: vi.fn((cb) => { listeners.push(cb); return () => {} }),
      onRegistrationError: vi.fn(() => () => {}),
      onTap: vi.fn(() => () => {}),
      onForeground: vi.fn(() => () => {}),
      clearDelivered: vi.fn(async () => {}),
      getToken: vi.fn(async () => tok),
    },
    haptics: { impact: vi.fn(), notify: vi.fn(), select: vi.fn() },
  }
}

function makeServer({ config = { configured: true, devices: [] }, configStatus = 200 } = {}) {
  const prefs = { categories: { price_alerts: true, community: false }, time_sensitive: true,
    quiet_hours: { enabled: false, start: '22:00', end: '07:00', tz: 'America/New_York' }, available: AVAILABLE }
  return async (url, opts = {}) => {
    const method = opts.method || 'GET'
    const body = opts.body ? JSON.parse(opts.body) : undefined
    calls.push({ url, method, body })
    const ok = (data) => ({ ok: true, status: 200, json: async () => data })
    if (url === '/api/app/push/available') return ok({ available: configStatus === 200 })
    if (url === '/api/app/push/config') return configStatus === 200 ? ok(config) : { ok: false, status: configStatus, json: async () => ({}) }
    if (url === '/api/app/push/prefs' && method === 'GET') return ok(prefs)
    if (url === '/api/app/push/prefs' && method === 'PUT') {
      Object.assign(prefs.categories, body.categories || {})
      Object.assign(prefs.quiet_hours, body.quiet_hours || {})
      if (body.time_sensitive !== undefined) prefs.time_sensitive = body.time_sensitive
      return ok(prefs)
    }
    if (url === '/api/app/push/register') return ok({ ok: true })
    if (url === '/api/app/push/unregister') return ok({ removed: true })
    if (url === '/api/app/push/test') return ok({ queued: true })
    return { ok: false, status: 404, json: async () => ({}) }
  }
}

beforeEach(() => {
  calls = []
  shell = makeShell()
  window.uctNative = shell
  server = makeServer()
  vi.stubGlobal('fetch', vi.fn((u, o) => server(u, o)))
})

afterEach(() => {
  delete window.uctNative
  vi.unstubAllGlobals()
})

describe('AppPushRow (inside the Android app)', () => {
  const FCM = { value: 'fAk3_T0ken:APA91b' + 'Xy-_9'.repeat(28), platform: 'android', environment: 'production',
    bundleId: 'com.uctintelligence.app', appVersion: '1.0.0' }

  it('says phone and Google, posts the FCM token as is, and hides the iOS-only Focus switch', async () => {
    window.uctNative = shell = { ...makeShell({ token: FCM }), platform: 'android' }
    render(<PushNotificationsRow />)
    const sw = await screen.findByRole('checkbox', { name: 'Notifications on this phone' })
    expect(screen.queryByText(/iPhone/)).toBeNull()
    fireEvent.click(sw)
    await waitFor(() => expect(calls.some((c) => c.url === '/api/app/push/register')).toBe(true))
    expect(calls.find((c) => c.url === '/api/app/push/register').body).toEqual(FCM)
    await screen.findByTestId('app-push-categories')
    expect(screen.queryByTestId('app-push-time-sensitive')).toBeNull()
  })

  it('a refused permission points at the phone settings, not the iPhone Settings app', async () => {
    window.uctNative = shell = { ...makeShell({ token: FCM, after: 'denied' }), platform: 'android' }
    render(<PushNotificationsRow />)
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Notifications on this phone' }))
    expect(await screen.findByText(/Settings, Apps, UCT Intelligence, Notifications/)).toBeTruthy()
  })
})

describe('AppPushRow (inside the phone app)', () => {
  it('replaces the browser toggle and never shows the Home Screen instruction', async () => {
    render(<PushNotificationsRow />)
    expect(await screen.findByRole('checkbox', { name: 'Notifications on this iPhone' })).toBeInTheDocument()
    expect(screen.queryByText(/Home Screen/)).toBeNull()
    expect(calls.some((c) => c.url === '/api/push/config')).toBe(false)
  })

  it('renders nothing while the server channel is dark (404) or the member is free (402)', async () => {
    for (const status of [404, 402]) {
      server = makeServer({ configStatus: status })
      const { container, unmount } = render(<PushNotificationsRow />)
      await new Promise((r) => setTimeout(r, 10))
      expect(container.innerHTML).toBe('')
      unmount()
    }
  })

  it('QA pass 3 follow-up: a dark channel is learned from /available, so the page never asks /config (no 404 per visit)', async () => {
    server = makeServer({ configStatus: 404 })
    const { container } = render(<PushNotificationsRow />)
    await waitFor(() => expect(calls.some((c) => c.url === '/api/app/push/available')).toBe(true))
    await new Promise((r) => setTimeout(r, 10))
    expect(container.innerHTML).toBe('')
    expect(calls.some((c) => c.url === '/api/app/push/config')).toBe(false)
  })

  it('an older app without native push gets no row at all (never the browser one)', async () => {
    window.uctNative = makeShell({ capabilities: ['haptics'] })
    const app = server
    server = (url, opts) => (url === '/api/push/config'          // the browser channel IS configured
      ? Promise.resolve({ ok: true, status: 200, json: async () => ({ configured: true, public_key: 'BKEY' }) })
      : app(url, opts))
    const { container } = render(<PushNotificationsRow />)
    await new Promise((r) => setTimeout(r, 10))
    expect(container.innerHTML).toBe('')
  })

  it('asks iOS permission only on the tap, then registers the shell token verbatim', async () => {
    render(<PushNotificationsRow />)
    const sw = await screen.findByRole('checkbox', { name: 'Notifications on this iPhone' })
    expect(shell.push.requestPermission).not.toHaveBeenCalled()
    fireEvent.click(sw)
    await waitFor(() => expect(sw).toHaveAttribute('aria-checked', 'true'))
    expect(shell.push.requestPermission).toHaveBeenCalledTimes(1)
    const reg = calls.find((c) => c.url === '/api/app/push/register')
    expect(reg.body).toEqual(TOKEN)
  })

  it('a refused permission points at the iPhone Settings app and registers nothing', async () => {
    window.uctNative = shell = makeShell({ after: 'denied' })
    render(<PushNotificationsRow />)
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Notifications on this iPhone' }))
    expect(await screen.findByText(/Settings, UCT, Notifications/)).toBeInTheDocument()
    expect(calls.some((c) => c.url === '/api/app/push/register')).toBe(false)
  })

  it('shows the categories once on, and a switch saves only that category', async () => {
    window.uctNative = shell = makeShell({ perm: 'granted' })
    shell.push.getToken.mockResolvedValue(TOKEN)
    server = makeServer({ config: { configured: true, devices: [{ platform: 'ios' }] } })
    render(<PushNotificationsRow />)
    const community = await screen.findByRole('checkbox', { name: 'Community replies' })
    expect(community).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(community)
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ categories: { community: true } }))
    await waitFor(() => expect(community).toHaveAttribute('aria-checked', 'true'))
  })

  it('turning off unregisters this iPhone', async () => {
    window.uctNative = shell = makeShell({ perm: 'granted' })
    shell.push.getToken.mockResolvedValue(TOKEN)
    server = makeServer({ config: { configured: true, devices: [{ platform: 'ios' }] } })
    render(<PushNotificationsRow />)
    const sw = await screen.findByRole('checkbox', { name: 'Notifications on this iPhone' })
    await waitFor(() => expect(sw).toHaveAttribute('aria-checked', 'true'))
    fireEvent.click(sw)
    await waitFor(() => expect(sw).toHaveAttribute('aria-checked', 'false'))
    expect(calls.find((c) => c.url === '/api/app/push/unregister').body).toEqual({ token: TOKEN.value })
  })
})

describe('PushNotificationsRow outside the phone app', () => {
  it('a browser never calls the app routes', async () => {
    delete window.uctNative
    render(<PushNotificationsRow />)
    await new Promise((r) => setTimeout(r, 10))
    expect(calls.some((c) => c.url.startsWith('/api/app/push'))).toBe(false)
  })
})
