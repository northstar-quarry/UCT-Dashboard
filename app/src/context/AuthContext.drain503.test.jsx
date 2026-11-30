// app/src/context/AuthContext.drain503.test.jsx
//
// A web deploy drain answers 503 + Retry-After (api/services/web_follower_proxy.py `_shed`). Sign-in, the 2FA step
// and sign-out ride it (lib/retryAfter503.js) so the member never resubmits; a 503 that outlasts the retries shows the
// honest restarting message. Uses the REAL AuthProvider with a stubbed fetch.
//
// Mutation proof (restore from a saved copy, never `git checkout`):
//   1. login uses plain fetch                  -> "login answered 503 then 200 signs in" RED
//   2. fetchRiding503 ignores Retry-After       -> all three ride rails RED
//   3. MAX_RETRIES unbounded (100)              -> "a 503 that persists" RED (3 calls)
//   4. failureDetail drops the 503 fallback     -> "a 503 with no readable detail" RED
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { AuthProvider, useAuth } from './AuthContext'
import { __resetForTest as resetLivePriceStore } from '../hooks/livePriceStore'
import { MAX_RETRIES, RESTARTING_MESSAGE } from '../lib/retryAfter503'

const LOGIN_OK = {
  user: { id: 7, email: 'member@uct.dev', role: 'user', email_verified: true },
  plan: 'pro', trial: null, billing: { annual_available: false },
}
const SHED_DETAIL = 'Server restarting, try again in a moment'

const headers = (h) => ({ get: (k) => (h[k.toLowerCase()] ?? null) })
const okRes = (data) => ({ ok: true, status: 200, headers: headers({}), json: () => Promise.resolve(data) })
const shed = (detail = SHED_DETAIL) => ({
  ok: false, status: 503, headers: headers({ 'retry-after': '0' }),
  json: () => Promise.resolve({ detail, reason: 'draining' }),
})
const gateway503 = () => ({ ok: false, status: 503, headers: headers({}), json: () => Promise.reject(new SyntaxError('html')) })
const unauth = () => ({ ok: false, status: 401, headers: headers({}), json: () => Promise.resolve({ detail: 'nope' }) })

function Probe() {
  const { user, login, verifyTotp, logout } = useAuth()
  const setErr = (msg) => { window.__err = msg }
  return (
    <div>
      <div data-testid="user">{user ? user.email : 'none'}</div>
      <button onClick={() => login('member@uct.dev', 'pw').catch((e) => setErr(e.message))}>login</button>
      <button onClick={() => verifyTotp('chal', '123456').catch((e) => setErr(e.message))}>totp</button>
      <button onClick={() => logout()}>logout</button>
    </div>
  )
}

let fetchMock
let routes

function route(url) {
  const u = String(url)
  for (const [prefix, queue] of Object.entries(routes)) {
    if (u === prefix) return queue.length > 1 ? queue.shift() : queue[0]
  }
  return unauth()
}

beforeEach(() => {
  window.__err = undefined
  routes = { '/api/auth/me': [unauth()] }
  fetchMock = vi.fn((url) => Promise.resolve(route(url)))
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  resetLivePriceStore()
})

const calls = (path) => fetchMock.mock.calls.filter(([u]) => String(u) === path).length

async function mounted() {
  render(<AuthProvider><Probe /></AuthProvider>)
  await waitFor(() => expect(calls('/api/auth/me')).toBeGreaterThan(0))
}

describe('sign-in rides a deploy drain', () => {
  it('login answered 503 then 200 signs in without the member resubmitting', async () => {
    routes['/api/auth/login'] = [shed(), okRes(LOGIN_OK)]
    await mounted()
    fireEvent.click(screen.getByText('login'))
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('member@uct.dev'))
    expect(calls('/api/auth/login')).toBe(2)
    expect(window.__err).toBeUndefined()
  })

  it('a 503 that persists shows the honest message, after at most MAX_RETRIES retries', async () => {
    routes['/api/auth/login'] = [shed()]
    await mounted()
    fireEvent.click(screen.getByText('login'))
    await waitFor(() => expect(window.__err).toBe(SHED_DETAIL))
    expect(calls('/api/auth/login')).toBe(1 + MAX_RETRIES)
    expect(MAX_RETRIES).toBe(2)
    expect(screen.getByTestId('user')).toHaveTextContent('none')
  })

  it('a 503 with no readable detail (a gateway page) says the server is restarting, and is not retried', async () => {
    routes['/api/auth/login'] = [gateway503()]
    await mounted()
    fireEvent.click(screen.getByText('login'))
    await waitFor(() => expect(window.__err).toBe(RESTARTING_MESSAGE))
    expect(calls('/api/auth/login')).toBe(1)
  })

  it('the 2FA step rides it too', async () => {
    routes['/api/auth/login/totp-verify'] = [shed(), okRes(LOGIN_OK)]
    await mounted()
    fireEvent.click(screen.getByText('totp'))
    await waitFor(() => expect(screen.getByTestId('user')).toHaveTextContent('member@uct.dev'))
    expect(calls('/api/auth/login/totp-verify')).toBe(2)
  })

  it('sign-out is retried until the server really ended the session', async () => {
    routes['/api/auth/logout'] = [shed(), okRes({ ok: true })]
    await mounted()
    fireEvent.click(screen.getByText('logout'))
    await waitFor(() => expect(calls('/api/auth/logout')).toBe(2))
  })
})
