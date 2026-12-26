// ⭐ (2026-12-26, bytes.notebook_first_open) THE RESEND'S CLOCK IS A LAZY CHUNK, AND NOTHING IS LOST WHILE IT LOADS.
// hooks/prefsResend.js (the timer, the resend, bringing it forward, the pagehide keepalive send) left usePreferences.js,
// which every page loads before it renders. It is loaded at the session's first save, and at any failure.
//   RL1 first open asks nothing of it: mounting the hook and reading the preferences does not load the chunk
//   RL2 the session's first save starts its load
//   RL3 (the rule) a save that FAILS BEFORE THE CHUNK IS IN is recorded, counts as not yet saved, and is resent once the
//       chunk loads, on its base, and then counts as saved (nothing waits for the load, nothing is sent twice)
//   RL4 the page coming back (visible) brings a failed save forward through the loaded chunk
//   RL5 source rail: usePreferences.js imports prefsResend.js only dynamically, and the import is retried after a failure
// Mutation checks (by hand, 2026-12-26): `scheduleResend` without its not-loaded branch (`if (_failedWrites.size) loadResender()...`
// removed) -> RL3 red (the failed save is never resent); `warmResender()` removed from postPref -> RL2 and RL5 red.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { mutate as mutateGlobal } from 'swr'

// the chunk's load is held until a test opens the gate (a slow network, a cold cache)
const gate = vi.hoisted(() => {
  const g = { loads: 0, open: null, opened: null }
  g.reset = () => { g.opened = new Promise((r) => { g.open = r }) }
  g.reset()
  return g
})
vi.mock('./prefsResend', async () => {
  gate.loads += 1
  await gate.opened
  return await vi.importActual('./prefsResend')
})

const { default: usePreferences, PREFS_URL, preferenceWritesOpen, __resetRevisionStateForTests, __setResendTimingForTests } = await import('./usePreferences')

const BASE = 10
let posts, answers, server, readVersion
const ok = (version) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: true, version }) })
const http503 = () => ({ ok: false, status: 503, headers: { get: () => null }, json: async () => ({ detail: 'deploying' }) })
function install() {
  globalThis.fetch = vi.fn(async (url, init) => {
    if (init && init.method === 'POST') {
      const body = JSON.parse(init.body)
      posts.push(body)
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
  __setResendTimingForTests({ base: BASE, cap: 40, window: 400, resume: 0 })
  await mutateGlobal(PREFS_URL, undefined, { revalidate: false })
  posts = []; answers = []; server = { theme: 'oled' }; readVersion = 3
  install()
})
afterEach(() => {
  delete globalThis.fetch
  __resetRevisionStateForTests()
  __setResendTimingForTests(null)
})

// ⛔ ORDER MATTERS: the chunk is one module per page. RL1-RL4 run while it is still held (the gate shut), in this order.
describe('the resend chunk while it is still loading', () => {
  it('RL1 first open asks nothing of it', async () => {
    await mount()
    await sleep(5)
    expect(gate.loads).toBe(0)
  })

  it('RL2 the session\'s first save starts its load, though nothing failed', async () => {
    const { result } = await mount()
    await act(async () => { await result.current.setPref('theme', 'dark') })
    expect(posts.map((p) => p.value)).toEqual(['dark'])
    expect(preferenceWritesOpen()).toBe(null)
    await waitFor(() => expect(gate.loads).toBe(1))
  })

  it('RL3 a save that fails before the chunk is in is resent once it loads', async () => {
    const { result } = await mount()
    answers.push(http503)
    await act(async () => { await result.current.setPref('theme', 'light') })
    expect(posts.map((p) => p.value)).toEqual(['light'])
    expect(preferenceWritesOpen(), 'the failed save counts as not yet saved').toBeTruthy()
    // the retry time passes while the chunk is still loading: nothing can send it yet, and nothing is lost
    await sleep(BASE * 4)
    expect(posts.length).toBe(1)
    expect(preferenceWritesOpen()).toBeTruthy()
    // the chunk arrives: the recorded failure is resent on the same clock, and then counts as saved
    await act(async () => { gate.open() })
    await waitFor(() => expect(posts.length).toBe(2))
    expect(posts[1].value).toBe('light')
    await waitFor(() => expect(preferenceWritesOpen()).toBe(null))
    expect(server.theme).toBe('light')
    await sleep(BASE * 4)
    expect(posts.length, 'sent once more, never twice').toBe(2)
  })

  it('RL4 once loaded, the page coming back brings a failed save forward', async () => {
    const { result } = await mount()
    __setResendTimingForTests({ base: 10_000, cap: 10_000, window: 400_000, resume: 0 })
    answers.push(http503)
    await act(async () => { await result.current.setPref('theme', 'paper') })
    expect(posts.length).toBe(1)
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    await waitFor(() => expect(posts.length).toBe(2))
    expect(posts[1].value).toBe('paper')
  })
})

describe('RL5 source rail', () => {
  const src = readFileSync(join(process.cwd(), 'src', 'hooks', 'usePreferences.js'), 'utf8')
  it('imports prefsResend.js only dynamically (never on first open)', () => {
    expect(src).not.toMatch(/^\s*import[^\n]*['"]\.\/prefsResend['"]/m)
    expect(src).toMatch(/import\('\.\/prefsResend'\)/)
  })
  it('a failed load is asked again next time (the pending load is dropped on its rejection)', () => {
    expect(src).toMatch(/\(e\) => \{ _resenderLoad = null; throw e \}/)
  })
  it('the first save starts the load: postPref calls warmResender right after its stale check', () => {
    expect(src).toMatch(/async function postPref\(key, serialized, op = beginPrefsOp\(\), resendOf = null\) \{\r?\n\s*if \(op\.stale\(\)\) return \{ ok: false, stale: true \}[^\n]*\r?\n\s*warmResender\(\)/)
  })
})
