// (2026-11-30, zero shifts: diag 46418248396) The Floor's rail row from the first paint for a member whose last answer
// said it is on (lib/communityGateMemory.js). Every rail item moved ~30 px when the row joined after the status answer.
//   G1 remembered on for this member: the Community row is in the rail before /api/community/status answers
//   G2 remembered for ANOTHER member, or none: the row waits for the answer, as before
//   G3 the live answer rules and is remembered (off replaces a remembered on); recency-ordered, capped, booleans only
import { vi, test, expect, beforeEach, afterEach } from 'vitest'
import { renderWithProviders, screen } from '../test-utils'
import NavBar from './NavBar'
import { COMMUNITY_GATE_MEMBERS_MAX, COMMUNITY_GATE_STORE_NAME, readCommunityEnabled, rememberCommunityEnabled } from '../lib/communityGateMemory'

let statusAnswer
beforeEach(() => {
  localStorage.clear()
  statusAnswer = new Promise(() => {})   // the status never answers unless a test says so
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    if (u.startsWith('/api/auth/me')) return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ user: { id: 7, email: 'p@local', role: 'admin', email_verified: true }, plan: 'lifetime' }) })
    if (u.startsWith('/api/community/status')) return statusAnswer
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) })
  }))
})
afterEach(() => { vi.unstubAllGlobals(); localStorage.clear() })

test('G1 remembered on for this member: the row is there before the status answers', async () => {
  rememberCommunityEnabled(7, true)
  renderWithProviders(<NavBar />)
  expect(await screen.findByRole('link', { name: /^community$/i })).toBeInTheDocument()
})

test('G2 remembered for another member only: no row until the answer', async () => {
  rememberCommunityEnabled(8, true)
  renderWithProviders(<NavBar />)
  await screen.findByRole('link', { name: /^morning wire$/i })   // NON-VACUITY: the member's rail rendered
  expect(screen.queryByRole('link', { name: /^community$/i })).toBeNull()
})

test('G3 the live answer rules and is remembered; the store is booleans by member, newest last, capped', async () => {
  rememberCommunityEnabled(7, true)
  statusAnswer = Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ enabled: false }) })
  renderWithProviders(<NavBar />)
  await vi.waitFor(() => expect(readCommunityEnabled(7)).toBe(false))
  await vi.waitFor(() => expect(screen.queryByRole('link', { name: /^community$/i })).toBeNull())
  for (let i = 0; i < COMMUNITY_GATE_MEMBERS_MAX; i++) rememberCommunityEnabled(`m${i}`, true)
  rememberCommunityEnabled('m0', false)
  rememberCommunityEnabled('new', true)
  const list = JSON.parse(localStorage.getItem(COMMUNITY_GATE_STORE_NAME)).members
  expect(list).toHaveLength(COMMUNITY_GATE_MEMBERS_MAX)
  expect(list.map(([id]) => id)).not.toContain('m1')
  expect(list.at(-1)).toEqual(['new', true])
  expect(list.every(([, v]) => typeof v === 'boolean')).toBe(true)
})
