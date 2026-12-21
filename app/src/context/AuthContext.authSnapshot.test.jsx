// ⚡ (2026-11-30, a warm reload's first chart 22.3 s behind a deploy's /api/auth/me; lib/authSnapshot.js) A WARM RELOAD RENDERS
// THE MEMBER THIS BROWSER HOLDS WHILE /me IS ON ITS WAY.
//   AS1 (red first) kept answer for A, the mark held, /me never answers: the guard renders the page as A, before any answer
//   AS2 /me says nobody (401): the seeded page is torn down to /login and the kept answer deleted
//   AS3 /me names B: B replaces the seed, and the kept answer is B's
//   AS4 /me answers A: provisional ends, the kept answer is rewritten
//   AS5 no seed without the signed-in mark, past the age bound, or with the switch off: the splash, as before
//   AS6 nothing of billing is kept at rest
//   AS7 a transient /me (503) keeps the seed and asks again
//   AS8 (review S1) a /me that never answers definitively: the seed ends after AUTH_PROVISIONAL_MAX_MS (the splash, not the page)
//   AS9 (review S1) a seeded admin opens no admin-only page and gets no maintenance bypass until /me confirms
//   AS10 (review S2) sign-out forgets the member on the device BEFORE its request (a held request, a closed tab)
//   AS11 (review S3) only id, display name and role of the member are kept; an unverified member is not kept
import { useEffect, useLayoutEffect } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act, screen } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { SWRConfig } from 'swr'
// every module fresh per test: AuthGuard keeps the maintenance answer in module state (MAINTENANCE_FRESH_MS)
let AuthProvider, useAuth, AuthGuard, __resetBootFetchForTests, __resetPrefsSessionForTests, __resetBoardSnapshotForTests
let AUTH_SNAPSHOT_KEY, AUTH_SNAPSHOT_MAX_AGE_MS, AUTH_PROVISIONAL_RETRY_MS, AUTH_PROVISIONAL_MAX_MS, writeAuthSnapshot, resetLivePriceStore
async function loadModules() {
  vi.resetModules()
  ;({ AuthProvider, useAuth } = await import('./AuthContext'))
  AuthGuard = (await import('../components/AuthGuard')).default
  ;({ __resetBootFetchForTests } = await import('../lib/bootFetch'))
  ;({ __resetPrefsSessionForTests } = await import('../lib/prefsSession'))
  ;({ __resetBoardSnapshotForTests } = await import('../lib/boardSnapshot'))
  ;({ AUTH_SNAPSHOT_KEY, AUTH_SNAPSHOT_MAX_AGE_MS, AUTH_PROVISIONAL_RETRY_MS, AUTH_PROVISIONAL_MAX_MS, writeAuthSnapshot } = await import('../lib/authSnapshot'))
  ;({ __resetForTest: resetLivePriceStore } = await import('../hooks/livePriceStore'))
}

const me = (id, { role = 'member', verified = true } = {}) => ({ user: { id, email: `${id}@uct.dev`, display_name: `Member ${id}`, role, email_verified: verified, created_at: '2026-01-01' }, plan: 'pro', subscription: { id: 'sub_x' }, trial: { active: false }, billing: { annual_available: true } })
const res = (data, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: () => Promise.resolve(data) })
const settle = async () => { await act(async () => { for (let i = 0; i < 10; i++) { await new Promise((r) => setTimeout(r, 5)) } }) }
const pending = () => new Promise(() => {})

const S = { seen: null, commits: [] }
function Probe() { const a = useAuth(); useEffect(() => { S.seen = a }); useLayoutEffect(() => { S.commits.push(a.user?.id ?? null) }); return <div data-testid="page">page as {a.user?.id ?? 'nobody'}</div> }
function boot(meAnswer, { maintenance = pending(), path = '/charts', logoutAnswer = null } = {}) {
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    if (u === '/api/auth/me') return typeof meAnswer === 'function' ? meAnswer() : meAnswer
    if (u.startsWith('/api/maintenance')) return typeof maintenance === 'function' ? maintenance() : maintenance
    if (u === '/api/auth/logout') return logoutAnswer || pending()
    return Promise.resolve(res({}))
  }))
  return render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <AuthProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route element={<AuthGuard />}>
              <Route path="/charts" element={<Probe />} />
              <Route path="/admin" element={<div data-testid="admin">admin</div>} />
            </Route>
            <Route path="/login" element={<div data-testid="login">login</div>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </SWRConfig>,
  )
}
const keep = (id, { at = Date.now(), role = 'member' } = {}) => {
  localStorage.setItem('uct.boardSnapshot', '1')
  localStorage.setItem('uct.signedIn.v1', '1')
  writeAuthSnapshot(me(id, { role }), { now: at })
  // (Lane O1) the /me that wrote the kept answer first made this browser's member data the member's (memberOwner.js)
  localStorage.setItem('uct.memberScope.owner', String(id))
}
const kept = () => JSON.parse(localStorage.getItem(AUTH_SNAPSHOT_KEY) || 'null')

beforeEach(async () => { await loadModules(); localStorage.clear(); S.seen = null; __resetBootFetchForTests(); __resetPrefsSessionForTests(); __resetBoardSnapshotForTests() })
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
    expect(r.data.trial, 'a bare trial flag only (re-review W1)').toEqual({ active: false })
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

  it('AS8 (S1) a /me that never answers definitively: after the window, the splash and not the seeded page', async () => {
    keep('A')
    vi.useFakeTimers({ shouldAdvanceTime: true })
    boot(() => Promise.resolve(res({}, 503)))
    await settle()
    expect(screen.queryByTestId('page')?.textContent, 'NON-VACUITY: the seeded page').toBe('page as A')
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTH_PROVISIONAL_MAX_MS + 1000) })
    expect(screen.queryByTestId('page'), 'the seeded page outlived the window with no /me answer').toBeNull()
    expect(screen.queryByTestId('login'), 'an outage is not a sign-out').toBeNull()
    expect(screen.getByText(/signing you in/i)).toBeTruthy()
  }, 15000)

  it('AS9 (S1) a seeded admin opens no admin page and gets no maintenance bypass before /me confirms', async () => {
    keep('A', { role: 'admin' })
    let answer
    boot(() => new Promise((r) => { answer = r }), { path: '/admin', maintenance: () => Promise.resolve(res({ maintenance: true })) })
    await settle()
    expect(screen.queryByTestId('admin'), 'a seed opened an admin-only page').toBeNull()
    expect(screen.queryByText(/maintenance/i) || screen.queryByText(/signing you in/i), 'NON-VACUITY: a screen instead').toBeTruthy()
    await act(async () => { answer(res(me('A', { role: 'admin' }))) })
    await settle()
    expect(screen.queryByTestId('admin'), 'the confirmed admin does not get the page').not.toBeNull()
  })

  it('AS9c (S1) maintenance on: a seeded admin on a member page is held like any member until /me confirms', async () => {
    keep('A', { role: 'admin' })
    let answer
    boot(() => new Promise((r) => { answer = r }), { maintenance: () => Promise.resolve(res({ maintenance: true })) })
    await settle()
    expect(screen.queryByTestId('page'), 'a seeded admin passed maintenance').toBeNull()
    await act(async () => { answer(res(me('A', { role: 'admin' }))) })
    await settle()
    expect(screen.queryByTestId('page')?.textContent, 'the confirmed admin is not let through').toBe('page as A')
  })

  it('AS9b (S1) no maintenance: a seeded admin still waits for /me on an admin-only page', async () => {
    keep('A', { role: 'admin' })
    let answer
    boot(() => new Promise((r) => { answer = r }), { path: '/admin', maintenance: () => Promise.resolve(res({ maintenance: false })) })
    await settle()
    expect(screen.queryByTestId('admin'), 'a seed opened an admin-only page').toBeNull()
    await act(async () => { answer(res(me('A', { role: 'admin' }))) })
    await settle()
    expect(screen.queryByTestId('admin')).not.toBeNull()
  })

  it('AS10 (S2) sign-out forgets the member on the device before its request answers', async () => {
    keep('A')
    boot(Promise.resolve(res(me('A'))))
    await settle()
    expect(localStorage.getItem(AUTH_SNAPSHOT_KEY), 'NON-VACUITY').not.toBeNull()
    act(() => { S.seen.logout() })            // its request never answers (a deploy)
    expect(localStorage.getItem(AUTH_SNAPSHOT_KEY), 'the kept answer outlived a held sign-out').toBeNull()
    expect(localStorage.getItem('uct.signedIn.v1'), 'the signed-in mark outlived a held sign-out').toBeNull()
    // Isolation: logout() goes on (seal, shell sign-out, device unregister) and only THEN sends its request. Ending the
    // test before that let the request leave after afterEach unstubbed fetch: Node's own fetch then threw
    // ERR_INVALID_URL on '/api/auth/logout' into a later test (a flaky shard). Wait until it reaches the held request.
    await vi.waitFor(() => expect(fetch.mock.calls.some(([u]) => String(u) === '/api/auth/logout')).toBe(true))
  })

  it('AS13 (Lane O1) no seed over ANOTHER account\'s data on this browser: the page waits for /me', async () => {
    keep('A')
    localStorage.setItem('uct.memberScope.owner', 'B')      // the live member data is recorded as B's
    boot(pending())
    await settle()
    expect(screen.queryByText('page as A'), 'seeded A over B\'s data').toBeNull()
    expect(S.seen?.user ?? null).toBeNull()
  })

  it('AS11 (S3) only id, display name and role are kept of the member; an unverified member is not kept', () => {
    keep('A')
    expect(kept().data.user).toEqual({ id: 'A', display_name: 'Member A', role: 'member' })
    localStorage.clear()
    localStorage.setItem('uct.boardSnapshot', '1')
    writeAuthSnapshot(me('U', { verified: false }))
    expect(localStorage.getItem(AUTH_SNAPSHOT_KEY)).toBeNull()
  })
})

describe('the window across loads (re-review W1)', () => {
  it('AS12 seed, /me 503, a reload 3 min later with /me still failing: the splash, not the seeded page', async () => {
    keep('A')
    boot(() => Promise.resolve(res({}, 503)))
    await settle()
    expect(screen.queryByTestId('page')?.textContent, 'NON-VACUITY: the first load is seeded').toBe('page as A')
    expect(Number.isFinite(kept().failedSince), 'the failed /me was not noted in the record').toBe(true)
    cleanup()
    // the reload, 3 minutes on: the record says the window is spent
    const rec = kept()
    localStorage.setItem(AUTH_SNAPSHOT_KEY, JSON.stringify({ ...rec, failedSince: Date.now() - 3 * 60_000 }))
    await loadModules()
    S.commits.length = 0
    boot(() => Promise.resolve(res({}, 503)))
    await settle()
    expect(S.commits, 'a reload committed the seeded page (even for one frame)').toEqual([])
    expect(screen.queryByTestId('page'), 'a reload seeded a fresh window').toBeNull()
    expect(screen.getByText(/signing you in/i)).toBeTruthy()
    expect(kept(), 'the record must stay for a later good answer').not.toBeNull()
  })

  it('AS13 a definitive answer clears the failure note; a trial member is seeded paid (a bare trial flag)', async () => {
    keep('A')
    const rec = kept()
    localStorage.setItem(AUTH_SNAPSHOT_KEY, JSON.stringify({ ...rec, failedSince: Date.now() - 10_000 }))
    boot(Promise.resolve(res({ ...me('A'), plan: 'free', trial: { active: true, days_left: 3 } })))
    await settle()
    expect(kept().failedSince, 'the answer left the failure note').toBeUndefined()
    expect(kept().data.trial).toEqual({ active: true })
    cleanup()
    await loadModules()
    boot(pending())
    await settle()
    expect(S.seen.isPaid, 'a trial member\'s seed is not paid (the paywall would flash)').toBe(true)
  })
})
