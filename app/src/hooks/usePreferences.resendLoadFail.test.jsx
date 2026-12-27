// ⭐ (review-6563 F1) THE RESEND'S CHUNK CAN FAIL TO LOAD, AND A FAILED SAVE IS STILL NOT LOST.
// A deploy deletes the old build's hashed chunks, so a tab on the old build gets a 404 for hooks/prefsResend.js for good;
// a deploy window can fail the save and the chunk's fetch together.
//   LF1 a failed load is retried on the resend's backoff (RETRY_BASE_MS, doubling), and once it loads the failed save is
//       resent, on its base, once, and then counts as saved
//   LF2 a chunk that NEVER loads: the tab closing still sends the failed save (pagehide keepalive, kept in
//       usePreferences.js), and the retries stop once no failed save is recorded
// Mutation checks (by hand, 2026-12-26): `retryResenderLoad()` removed from scheduleResend's reject handler -> LF1 red;
// the pagehide listener gated on the loaded chunk (`if (_resender) ...`) -> LF2 red; `_failedWrites.size &&` dropped from
// scheduleResend's guard (the one records check) -> LF2 red (the retries never stop).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { mutate as mutateGlobal } from 'swr'
import usePreferences, {
  PREFS_URL, preferenceWritesOpen, __resetRevisionStateForTests, __setResendTimingForTests, __setResendLoaderForTests,
} from './usePreferences'

const BASE = 10
let posts, answers, server, readVersion, loads, failLoads
const ok = (version) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: true, version }) })
const http503 = () => ({ ok: false, status: 503, headers: { get: () => null }, json: async () => ({ detail: 'deploying' }) })
function install() {
  globalThis.fetch = vi.fn(async (url, init) => {
    if (init && init.method === 'POST') {
      const body = JSON.parse(init.body)
      posts.push({ ...body, keepalive: !!init.keepalive })
      const next = answers.shift()
      if (next) return next(body)
      server = { ...server, [body.key]: body.value }
      readVersion += 1
      return ok(readVersion)
    }
    const snapshot = { ...server }
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => snapshot }
  })
}
async function mount() {
  const r = renderHook(() => usePreferences())
  await waitFor(() => expect(r.result.current.loading).toBe(false))
  return r
}
const sleep = (ms) => act(() => new Promise((res) => { setTimeout(res, ms) }))

beforeEach(async () => {
  __resetRevisionStateForTests()
  __setResendTimingForTests({ base: BASE, cap: 40, window: 400, resume: 0, warm: 600_000 })
  loads = 0; failLoads = Infinity
  // (a fresh loader per test: the real chunk once `failLoads` refusals have been answered, a 404 before)
  __setResendLoaderForTests(() => {
    loads += 1
    if (loads <= failLoads) return Promise.reject(new TypeError('Failed to fetch dynamically imported module (404)'))
    return vi.importActual('./prefsResend')
  })
  await mutateGlobal(PREFS_URL, undefined, { revalidate: false })
  posts = []; answers = []; server = { theme: 'oled' }; readVersion = 3
  install()
})
afterEach(() => {
  delete globalThis.fetch
  __resetRevisionStateForTests()
  __setResendTimingForTests(null)
  __setResendLoaderForTests(null)
})

// (each test has its own loader: they pass alone and in any order)
describe('a resend chunk that fails to load', () => {
  it('LF2 a chunk that never loads: closing the tab still sends the failed save, and the retries stop once it is saved', async () => {
    const { result } = await mount()
    answers.push(http503)
    await act(async () => { await result.current.setPref('theme', 'sepia') })
    await sleep(BASE * 4)
    expect(loads).toBeGreaterThanOrEqual(2)                                    // asked again, on the backoff
    expect(posts.map((p) => [p.value, p.keepalive])).toEqual([['sepia', false]])
    await act(async () => { window.dispatchEvent(new Event('pagehide')) })
    expect(posts.map((p) => [p.value, p.keepalive])).toEqual([['sepia', false], ['sepia', true]])
    await waitFor(() => expect(preferenceWritesOpen()).toBe(null))
    const after = loads
    await sleep(BASE * 10)
    expect(loads - after).toBeLessThanOrEqual(1)                               // (one retry may have been armed already)
    const settled = loads
    await sleep(BASE * 10)
    expect(loads).toBe(settled)                                                // nothing recorded: no more retries
  })

  it('LF1 a failed load is retried on the backoff, and once it loads the failed save is resent once', async () => {
    failLoads = 2
    const { result } = await mount()
    answers.push(http503)
    await act(async () => { await result.current.setPref('theme', 'light') })
    expect(posts.map((p) => p.value)).toEqual(['light'])
    expect(preferenceWritesOpen()).toBeTruthy()
    await waitFor(() => expect(loads).toBe(3), { timeout: 2000 })              // refused, refused (BASE, 2*BASE), loaded
    await waitFor(() => expect(posts.length).toBe(2), { timeout: 2000 })
    expect(posts[1].value).toBe('light')
    await waitFor(() => expect(preferenceWritesOpen()).toBe(null))
    expect(server.theme).toBe('light')
    await sleep(BASE * 8)
    expect(posts.length).toBe(2)
  })
})
