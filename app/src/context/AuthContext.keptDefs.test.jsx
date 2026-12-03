// (2026-12-02, review of #3733) A PRESSED SIGN-OUT LEAVES NO KEPT DEFINITIONS LIST ON THE DEVICE, whatever answers while
// its request is out. logout() forgets the list first (a held request, a closed tab), but until setUser(null) the member
// is still the list's owner (useUserDefinitions `_defsCacheOwner`), so a list read answering in that window writes it back.
//   KD1 the list is gone before the sign-out request is answered
//   KD2 (red first) a list written back while the request is out is gone once logout resolves
//   KD3 CONTROL: with no sign-out the kept list stays (the storage and the key are the real ones)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { AuthProvider, useAuth } from './AuthContext'
import { __resetBootFetchForTests } from '../lib/bootFetch'
import { __resetPrefsSessionForTests } from '../lib/prefsSession'
import { DEFS_CACHE_KEY } from '../lib/userDefsForget'
import { writeCachedDefinitionRows, readCachedDefinitionRows } from '../lib/userDefsCache'
import { __resetForTest as resetLivePriceStore } from '../hooks/livePriceStore'

const ME = { user: { id: 'm1', email: 'm@uct.dev', role: 'user', email_verified: true }, plan: 'pro', subscription: null, trial: null, billing: {} }
const res = (data, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: () => Promise.resolve(data) })
const settle = async () => { await act(async () => { for (let i = 0; i < 10; i++) { await new Promise((r) => setTimeout(r, 5)) } }) }
const ROW = { id: 'd1', name: 'kept' }
const keep = () => writeCachedDefinitionRows('m1', 'v-test', [ROW])
const kept = () => readCachedDefinitionRows('m1', 'v-test')

let seen, answerLogout
function Probe() { seen = useAuth(); return null }
const boot = async () => {
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    if (u === '/api/auth/me') return Promise.resolve(res(ME))
    if (u === '/api/auth/logout') return new Promise((r) => { answerLogout = () => r(res({})) })
    return Promise.resolve(res({}))
  }))
  render(<SWRConfig value={{ provider: () => new Map() }}><AuthProvider><Probe /></AuthProvider></SWRConfig>)
  await settle()
  expect(seen.user?.id, 'CONTROL: signed in').toBe('m1')
}

beforeEach(() => { localStorage.clear(); seen = null; answerLogout = null; __resetBootFetchForTests(); __resetPrefsSessionForTests() })
afterEach(() => { cleanup(); vi.unstubAllGlobals(); resetLivePriceStore(); __resetBootFetchForTests(); __resetPrefsSessionForTests() })

describe('a pressed sign-out and the kept definitions list', () => {
  it('KD1 gone before the request is answered', async () => {
    await boot()
    keep()
    expect(kept(), 'CONTROL: the list is kept').toEqual([ROW])
    let done
    act(() => { done = seen.logout() })
    await settle()
    expect(answerLogout, 'CONTROL: the request is out').toBeTypeOf('function')
    expect(localStorage.getItem(DEFS_CACHE_KEY)).toBeNull()
    await act(async () => { answerLogout(); await done })
  })

  it('KD2 (red first) written back while the request is out: gone once logout resolves', async () => {
    await boot()
    keep()
    let done
    act(() => { done = seen.logout() })
    await settle()
    keep()                                            // a list read answering in the window, as its fetcher writes it
    expect(kept(), 'CONTROL: it was written back').toEqual([ROW])
    await act(async () => { answerLogout(); await done })
    expect(seen.user, 'CONTROL: signed out').toBeNull()
    expect(localStorage.getItem(DEFS_CACHE_KEY), 'the kept list outlived the sign-out').toBeNull()
  })

  it('KD3 CONTROL: no sign-out, the kept list stays', async () => {
    await boot()
    keep()
    await settle()
    expect(kept()).toEqual([ROW])
  })
})
