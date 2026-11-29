// app/src/context/AuthContext.bootPrefs.test.jsx
//
// ─── (2026-11-29, /charts first open) THE BOOT PREFERENCES ARE TAKEN, NOT THROWN AWAY ──────────────────────────────
// Production trace of a warm /charts reload (rig ACT-open-m1, run 46215464324 and a local trace): main.jsx started
// GET /api/auth/preferences beside /me (lib/bootFetch.js), yet the page sent a SECOND preferences read the moment /me
// answered (1226 ms, answered 1453), and the board's charts asked for bars only after it: ~160-230 ms of every open.
// Cause: the preferences fetcher hands out the boot answer only for `prefsUser()` (lib/prefsSession), which AuthContext
// published in a passive effect AFTER the commit that set the user. The member-gated readers (usePreferences(!loading &&
// !!user) at the app root, the board) mount in that same commit and SWR fetches from a layout effect, which runs BEFORE
// the provider's passive effect: prefsUser() was still undefined, takeBootFor() consumed the boot answer and refused it,
// and the fetcher asked again.
//   P1 a reader that mounts in the commit that sets the user takes the boot answer: ONE preferences read in total
//   P2 the member is published before React renders the new user (prefsUser() already names them in that render)
//   P3 a signed-out answer publishes null at once too (no stale member while the logged-out shell renders)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { AuthProvider, useAuth } from './AuthContext'
import usePreferences from '../hooks/usePreferences'
import { startBootFetches, SIGNED_IN_HINT, __resetBootFetchForTests } from '../lib/bootFetch'
import { prefsUser, __resetPrefsSessionForTests } from '../lib/prefsSession'
import { __resetRevisionStateForTests } from '../hooks/usePreferences'
import { __resetForTest as resetLivePriceStore } from '../hooks/livePriceStore'

const ME = { user: { id: 'm1', email: 'member@uct.dev', role: 'user', email_verified: true }, plan: 'pro', subscription: { status: 'active' }, trial: null, billing: {} }
const ok = (data) => ({ ok: true, status: 200, headers: { get: () => null }, json: () => Promise.resolve(data) })
const signedIn = () => ({ getItem: (k) => (k === SIGNED_IN_HINT ? '1' : null), setItem() {}, removeItem() {} })
const prefsReads = (f) => f.mock.calls.filter(([u, o]) => String(u) === '/api/auth/preferences' && !(o && o.method === 'POST')).length

let seenInRender = []
function Reader() {
  const { user, loading } = useAuth()
  if (user) seenInRender.push(prefsUser())
  usePreferences(!loading && !!user)
  return null
}
const settle = async () => { await act(async () => { for (let i = 0; i < 20; i++) { await new Promise((r) => setTimeout(r, 5)) } }) }

let fetchMock
beforeEach(() => {
  seenInRender = []
  __resetBootFetchForTests()
  __resetPrefsSessionForTests()
  __resetRevisionStateForTests()
  fetchMock = vi.fn((url) => Promise.resolve(String(url) === '/api/auth/me' ? ok(ME) : ok({ theme: 'oled' })))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); resetLivePriceStore(); __resetBootFetchForTests(); __resetPrefsSessionForTests() })

const renderApp = () => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <AuthProvider><Reader /></AuthProvider>
  </SWRConfig>,
)

describe('the boot preferences reach the first reader', () => {
  it('P1 one preferences read in total: the reader mounted with the user takes the boot answer', async () => {
    startBootFetches({ fetchImpl: fetchMock, storage: signedIn() })
    expect(prefsReads(fetchMock)).toBe(1)   // the boot request itself
    renderApp()
    await settle()
    expect(prefsReads(fetchMock)).toBe(1)
  })

  it('P2 the member is published before the render that shows them', async () => {
    startBootFetches({ fetchImpl: fetchMock, storage: signedIn() })
    renderApp()
    await settle()
    expect(seenInRender.length).toBeGreaterThan(0)
    expect(seenInRender[0]).toBe('m1')
  })

  it('P3 a signed-out answer publishes null at once', async () => {
    fetchMock.mockImplementation((url) => Promise.resolve(String(url) === '/api/auth/me' ? { ok: false, status: 401, json: () => Promise.resolve({}) } : ok({})))
    startBootFetches({ fetchImpl: fetchMock, storage: signedIn() })
    renderApp()
    await settle()
    expect(prefsUser()).toBe(null)
  })
})
