// Lane O1 (2026-12-20) — THROUGH THE REAL AuthProvider: account A's data on this browser never appears for account B.
//   MS1 sign-out then sign-in as B (one page): A's data is gone from B's view before B renders, and the page reloads
//   MS2 the session died (/me 401, no sign-out pressed), then B: the same
//   MS3 CONTROL: A signs out and back in: A's data is all there, and no reload
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { AuthProvider, useAuth } from './AuthContext'
import { __resetBootFetchForTests } from '../lib/bootFetch'
import { __resetPrefsSessionForTests } from '../lib/prefsSession'
import { __resetForTest as resetLivePriceStore } from '../hooks/livePriceStore'
import { __resetMemberScopeForTests, __setReloaderForTests, OWNER_KEY } from '../lib/persistence/memberOwner'

const me = (id) => ({ user: { id, email: `${id}@uct.dev`, role: 'user', email_verified: true }, plan: 'pro', subscription: null, trial: null, billing: {} })
const res = (data, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: () => Promise.resolve(data) })
const settle = async () => { await act(async () => { for (let i = 0; i < 10; i++) { await new Promise((r) => setTimeout(r, 5)) } }) }
const A_DRAW = '{"NVDA":[{"id":"a-secret"}]}'

let seen, meAnswer, reloads
function Probe() { seen = useAuth(); return null }
const boot = async () => {
  vi.stubGlobal('fetch', vi.fn((url, init) => {
    const u = String(url)
    if (u === '/api/auth/me') return Promise.resolve(meAnswer ? res(meAnswer) : res({ detail: 'no' }, 401))
    if (u === '/api/auth/login') { const who = JSON.parse(init.body).email.split('@')[0]; meAnswer = me(who); return Promise.resolve(res(me(who))) }
    if (u === '/api/auth/logout') { meAnswer = null; return Promise.resolve(res({})) }
    return Promise.resolve(res({}))
  }))
  render(<SWRConfig value={{ provider: () => new Map() }}><AuthProvider><Probe /></AuthProvider></SWRConfig>)
  await settle()
}

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); seen = null; reloads = 0
  __resetBootFetchForTests(); __resetPrefsSessionForTests(); __resetMemberScopeForTests()
  __setReloaderForTests(() => { reloads += 1 })
})
afterEach(() => {
  cleanup(); vi.unstubAllGlobals(); resetLivePriceStore(); __resetBootFetchForTests(); __resetPrefsSessionForTests()
  __setReloaderForTests(() => {})
})

describe('AuthProvider keeps one account\'s data per browser (Lane O1)', () => {
  it('MS1 A signs out, B signs in on the same page: none of A\'s data, and the page reloads', async () => {
    meAnswer = me('A')
    await boot()
    expect(seen.user?.id).toBe('A')
    localStorage.setItem('uct-chart-drawings', A_DRAW)
    await act(async () => { await seen.logout() })
    expect(localStorage.getItem('uct-chart-drawings')).toBeNull()
    await act(async () => { await seen.login('B@uct.dev', 'pw') })
    expect(seen.user?.id).toBe('B')
    expect(localStorage.getItem('uct-chart-drawings')).toBeNull()
    expect(localStorage.getItem(OWNER_KEY)).toBe('B')
    expect(reloads).toBe(1)
  })

  it('MS2 the session died (/me 401, nothing pressed), then B signs in: none of A\'s data', async () => {
    meAnswer = me('A')
    await boot()
    localStorage.setItem('uct-chart-drawings', A_DRAW)
    meAnswer = null
    await act(async () => { await seen.refetch() })
    expect(seen.user).toBeNull()
    expect(localStorage.getItem('uct-chart-drawings')).toBeNull()
    await act(async () => { await seen.login('B@uct.dev', 'pw') })
    expect(localStorage.getItem('uct-chart-drawings')).toBeNull()
  })

  it('MS3 CONTROL: A signs out and back in: A\'s data is back, and no reload', async () => {
    meAnswer = me('A')
    await boot()
    localStorage.setItem('uct-chart-drawings', A_DRAW)
    await act(async () => { await seen.logout() })
    await act(async () => { await seen.login('A@uct.dev', 'pw') })
    expect(localStorage.getItem('uct-chart-drawings')).toBe(A_DRAW)
    expect(reloads).toBe(0)
  })
})
