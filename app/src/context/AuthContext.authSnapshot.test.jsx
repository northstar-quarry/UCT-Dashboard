// ⚡ (2026-11-30, a warm reload's first chart 22.3 s behind a deploy's /api/auth/me; lib/authSnapshot.js) A WARM RELOAD RENDERS
// THE MEMBER THIS BROWSER HOLDS WHILE /me IS ON ITS WAY.
//   AS1 (red first) kept answer for A, the mark held, /me never answers: the guard renders the page as A, before any answer
//   AS2 /me says nobody (401): the seeded page is torn down to /login and the kept answer deleted
//   AS3 /me names B: B replaces the seed, and the kept answer is B's
//   AS4 /me answers A: provisional ends, the kept answer is rewritten
//   AS5 no seed without the signed-in mark, past the age bound, or with the switch off: the splash, as before
//   AS6 nothing of billing is kept at rest
//   AS7 a transient /me (503) keeps the seed and asks again
import { useEffect } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act, screen } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { AuthProvider, useAuth } from './AuthContext'
import AuthGuard from '../components/AuthGuard'
import { __resetBootFetchForTests } from '../lib/bootFetch'
import { __resetPrefsSessionForTests } from '../lib/prefsSession'
import { __resetBoardSnapshotForTests } from '../lib/boardSnapshot'
import { AUTH_SNAPSHOT_KEY, AUTH_SNAPSHOT_MAX_AGE_MS, AUTH_PROVISIONAL_RETRY_MS, writeAuthSnapshot } from '../lib/authSnapshot'
import { __resetForTest as resetLivePriceStore } from '../hooks/livePriceStore'

const me = (id) => ({ user: { id, email: `${id}@uct.dev`, role: 'user', email_verified: true }, plan: 'pro', subscription: { id: 'sub_x' }, trial: { active: false }, billing: { annual_available: true } })
const res = (data, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: () => Promise.resolve(data) })
const settle = async () => { await act(async () => { for (let i = 0; i < 10; i++) { await new Promise((r) => setTimeout(r, 5)) } }) }
const pending = () => new Promise(() => {})

const S = { seen: null }
function Probe() { const a = useAuth(); useEffect(() => { S.seen = a }); return <div data-testid="page">page as {a.user?.id ?? 'nobody'}</div> }
function boot(meAnswer, { maintenance = pending() } = {}) {
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    if (u === '/api/auth/me') return typeof meAnswer === 'function' ? meAnswer() : meAnswer
    if (u.startsWith('/api/maintenance')) return maintenance
    return Promise.resolve(res({}))
  }))
  return render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <AuthProvider>
        <MemoryRouter initialEntries={['/charts']}>
          <Routes>
            <Route element={<AuthGuard />}><Route path="/charts" element={<Probe />} /></Route>
            <Route path="/login" element={<div data-testid="login">login</div>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </SWRConfig>,
  )
}
const keep = (id, { at = Date.now() } = {}) => {
  localStorage.setItem('uct.boardSnapshot', '1')
  localStorage.setItem('uct.signedIn.v1', '1')
  writeAuthSnapshot(me(id), { now: at })
}
const kept = () => JSON.parse(localStorage.getItem(AUTH_SNAPSHOT_KEY) || 'null')

beforeEach(() => { localStorage.clear(); S.seen = null; __resetBootFetchForTests(); __resetPrefsSessionForTests(); __resetBoardSnapshotForTests() })
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); resetLivePriceStore(); __resetBootFetchForTests(); __resetPrefsSessionForTests() })

describe('a warm reload renders the held member while /me is out', () => {
  it('AS1 (red first) the page renders as the kept member before /me answers, the maintenance check still out', async () => {
    keep('A')
    boot(pending())
    await settle()
    expect(screen.queryByTestId('page')?.textContent, 'the splash held the page for an answer that has not come').toBe('page as A')
    expect(S.seen.authProvisional).toBe(true)
  })

  it('AS2 a rejection tears the seeded page down to /login and deletes the kept answer', async () => {
    keep('A')
    let answer
    boot(() => new Promise((r) => { answer = r }))
    await settle()
    expect(screen.queryByTestId('page'), 'NON-VACUITY: the seeded page').not.toBeNull()
    await act(async () => { answer(res({ detail: 'no' }, 401)) })
    await settle()
    expect(screen.queryByTestId('page'), 'cached content stayed on screen after auth said no').toBeNull()
    expect(screen.queryByTestId('login')).not.toBeNull()
    expect(localStorage.getItem(AUTH_SNAPSHOT_KEY)).toBeNull()
  })

  it('AS3 another member\'s answer replaces the seed and is the one kept', async () => {
    keep('A')
    let answer
    boot(() => new Promise((r) => { answer = r }))
    await settle()
    await act(async () => { answer(res(me('B'))) })
    await settle()
    expect(screen.queryByTestId('page')?.textContent).toBe('page as B')
    expect(S.seen.authProvisional).toBe(false)
    expect(kept()?.userId).toBe('B')
  })

  it('AS4 the same member\'s answer ends the provisional state and rewrites the kept answer', async () => {
    keep('A', { at: Date.now() - 60_000 })
    const before = kept().at
    boot(Promise.resolve(res(me('A'))))
    await settle()
    expect(S.seen.authProvisional).toBe(false)
    expect(S.seen.isPaid === undefined || typeof S.seen.isPaid === 'boolean').toBe(true)
    expect(kept().at).toBeGreaterThan(before)
  })

  it('AS5 no seed without the mark, past the age bound, or with the switch off', async () => {
    keep('A'); localStorage.removeItem('uct.signedIn.v1')
    boot(pending()); await settle()
    expect(screen.queryByTestId('page'), 'seeded without the signed-in mark').toBeNull()
    cleanup(); localStorage.clear()
    keep('A', { at: Date.now() - AUTH_SNAPSHOT_MAX_AGE_MS - 1 })
    boot(pending()); await settle()
    expect(screen.queryByTestId('page'), 'seeded past the age bound').toBeNull()
    cleanup(); localStorage.clear()
    keep('A'); localStorage.setItem('uct.boardSnapshot', '0')
    boot(pending()); await settle()
    expect(screen.queryByTestId('page'), 'seeded with the switch off').toBeNull()
  })

  it('AS6 nothing of billing is kept at rest', () => {
    keep('A')
    const r = kept()
    expect(r.data.user.id).toBe('A')
    expect(r.data.subscription).toBeUndefined()
    expect(r.data.trial).toBeUndefined()
    expect(r.data.billing).toBeUndefined()
  })

  it('AS7 a transient /me keeps the seed and asks again', async () => {
    keep('A')
    let n = 0
    boot(() => { n += 1; return Promise.resolve(res({}, 503)) })
    await settle()
    expect(screen.queryByTestId('page')?.textContent).toBe('page as A')
    const asked = n
    await act(async () => { await new Promise((r) => setTimeout(r, AUTH_PROVISIONAL_RETRY_MS + 200)) })
    expect(n, 'a provisional member whose /me could not answer is never asked again').toBeGreaterThan(asked)
    expect(screen.queryByTestId('page')?.textContent).toBe('page as A')
  }, 15000)
})
