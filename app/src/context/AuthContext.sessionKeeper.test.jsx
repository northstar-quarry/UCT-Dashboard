// app/src/context/AuthContext.sessionKeeper.test.jsx
//
// iOS PR-10, site side: inside the phone app (capability `session-keeper`, bridge v3) the page
//   * asks the shell to sign its device out BEFORE its own logout request (the shell revokes the
//     "stay signed in" credential while the cookie still works, then wipes the Keychain), and
//   * on a 401 from /api/auth/me asks the shell to recover (re-sign in with the device credential).
// In a browser neither call exists. Uses the REAL AuthProvider with a stubbed fetch and a fake shell.
//
// Mutation proof (restore from a saved copy, never `git checkout`):
//   1. drop the sessionSignOut() await in logout   -> "signs the device out first" RED
//   2. call it AFTER the logout request            -> "signs the device out first" RED
//   3. drop the 401 sessionRecover()               -> "a 401 asks the shell" RED
//   4. recover on any 4xx (drop the 401 check)     -> "a 403 does not" RED
//   5. drop the push unregister in logout          -> "unregisters this iPhone" RED
//   6. drop either clearOfflinePages() in logout   -> "forgets them at sign-out" RED
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { AuthProvider, useAuth } from './AuthContext'
import { __resetForTest as resetLivePriceStore } from '../hooks/livePriceStore'

const ME = { user: { id: 7, email: 'member@uct.dev', role: 'user', email_verified: true }, plan: 'pro', trial: null,
  billing: { annual_available: false } }
const headers = () => ({ get: () => null })
const res = (status, data = {}) => ({ ok: status < 400, status, headers: headers(), json: () => Promise.resolve(data) })

let order
let meStatus
let shell

function Probe() {
  const { user, logout } = useAuth()
  return (
    <div>
      <div data-testid="user">{user ? user.email : 'none'}</div>
      <button onClick={() => logout()}>logout</button>
    </div>
  )
}

function makeShell() {
  return {
    platform: 'ios', bridgeVersion: 3, capabilities: ['session-keeper'],
    session: {
      enroll: vi.fn(async () => {}),
      recover: vi.fn(async () => { order.push('shell.recover') }),
      signOut: vi.fn(async () => { order.push('shell.signOut') }),
      status: vi.fn(async () => ({ enrolled: true, available: true })),
    },
  }
}

beforeEach(() => {
  order = []
  meStatus = 200
  shell = makeShell()
  window.uctNative = shell
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    order.push(u)
    if (u === '/api/auth/me') return Promise.resolve(meStatus === 200 ? res(200, ME) : res(meStatus, { detail: 'no' }))
    if (u === '/api/auth/logout') return Promise.resolve(res(200, { ok: true }))
    return Promise.resolve(res(404))
  }))
})

afterEach(() => {
  delete window.uctNative
  vi.unstubAllGlobals()
  resetLivePriceStore()
})

describe('the phone app keeps the member signed in', () => {
  it('signs the device out first, then logs out', async () => {
    render(<AuthProvider><Probe /></AuthProvider>)
    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('member@uct.dev'))
    fireEvent.click(screen.getByText('logout'))
    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('none'))
    const i = order.indexOf('shell.signOut')
    expect(i).toBeGreaterThan(-1)
    expect(order.indexOf('/api/auth/logout')).toBeGreaterThan(i)
  })

  it('a 401 asks the shell to recover', async () => {
    meStatus = 401
    render(<AuthProvider><Probe /></AuthProvider>)
    await waitFor(() => expect(shell.session.recover).toHaveBeenCalledTimes(1))
  })

  it('a 403 does not (that is the server saying no, not a dropped cookie)', async () => {
    meStatus = 403
    render(<AuthProvider><Probe /></AuthProvider>)
    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('none'))
    await new Promise((r) => setTimeout(r, 10))
    expect(shell.session.recover).not.toHaveBeenCalled()
  })

  it('a phone with native push unregisters this iPhone before the logout request (iOS PR-9)', async () => {
    const token = { value: 'AB'.repeat(32), platform: 'ios', environment: 'production', bundleId: 'b', appVersion: '1.0.0' }
    shell.capabilities = ['session-keeper', 'native-push']
    shell.push = {
      getPermission: vi.fn(), requestPermission: vi.fn(), register: vi.fn(), onToken: vi.fn(() => () => {}),
      onRegistrationError: vi.fn(), onTap: vi.fn(), onForeground: vi.fn(), clearDelivered: vi.fn(),
      getToken: vi.fn(async () => token),
    }
    const bodies = []
    const base = fetch
    vi.stubGlobal('fetch', vi.fn((url, opts) => { if (String(url) === '/api/app/push/unregister') bodies.push(opts.body); return base(url, opts) }))
    render(<AuthProvider><Probe /></AuthProvider>)
    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('member@uct.dev'))
    fireEvent.click(screen.getByText('logout'))
    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('none'))
    const i = order.indexOf('/api/app/push/unregister')
    expect(i).toBeGreaterThan(-1)
    expect(order.indexOf('/api/auth/logout')).toBeGreaterThan(i)
    expect(JSON.parse(bodies[0])).toEqual({ token: token.value })
  })

  it('a phone with offline pages forgets them at sign-out, before and after the logout request (uct-ios v11)', async () => {
    shell.capabilities = ['session-keeper', 'offline-snapshot']
    shell.offline = { save: vi.fn(async () => ({ saved: true })), clear: vi.fn(async () => { order.push('shell.offline.clear'); return true }) }
    render(<AuthProvider><Probe /></AuthProvider>)
    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('member@uct.dev'))
    fireEvent.click(screen.getByText('logout'))
    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('none'))
    const clears = order.flatMap((x, i) => (x === 'shell.offline.clear' ? [i] : []))
    const out = order.indexOf('/api/auth/logout')
    expect(clears.length).toBe(2)
    expect(clears[0]).toBeLessThan(out)
    expect(clears[1]).toBeGreaterThan(out)
  })

  it('in a browser, logout is exactly as before', async () => {
    delete window.uctNative
    render(<AuthProvider><Probe /></AuthProvider>)
    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('member@uct.dev'))
    fireEvent.click(screen.getByText('logout'))
    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('none'))
    expect(order).not.toContain('shell.signOut')
    expect(order).not.toContain('/api/app/push/unregister')
  })
})
