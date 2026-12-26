import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BOOT_MAX_AGE_MS, MAINTENANCE_URL, ME_URL, PREFS_URL, SAVED_SCREENS_URL, SIGNED_IN_HINT, __resetBootFetchForTests, noteBootUser,
  setSignedInHint, startBootFetches, takeBootMaintenance, takeBootMe, takeBootPreferences,
} from './bootFetch'

const memStorage = (init = {}) => {
  const m = new Map(Object.entries(init))
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }
}
const res = (tag) => ({ ok: true, tag })

describe('boot fetches: the sign-in check and the member preferences start as the page loads', () => {
  afterEach(() => { __resetBootFetchForTests(); vi.useRealTimers() })

  it('starts /me always, and preferences and the maintenance check only when this browser was signed in last time', async () => {
    const f1 = vi.fn((u) => Promise.resolve(res(u)))
    startBootFetches({ fetchImpl: f1, storage: memStorage() })
    await Promise.resolve(); await Promise.resolve()
    expect(f1.mock.calls.map((c) => c[0])).toEqual([ME_URL])
    __resetBootFetchForTests()
    const f2 = vi.fn((u) => Promise.resolve(res(u)))
    startBootFetches({ fetchImpl: f2, storage: memStorage({ [SIGNED_IN_HINT]: '1' }) })
    await Promise.resolve(); await Promise.resolve()
    expect(f2.mock.calls.map((c) => c[0])).toEqual([ME_URL, PREFS_URL, MAINTENANCE_URL])
  })

  // (2026-11-29, the cold first open) /charts asks preferences with the page even without the mark
  it('a member-only page asks preferences with /me without the mark; the maintenance check keeps the mark rule', async () => {
    const f = vi.fn((u) => Promise.resolve(res(u)))
    startBootFetches({ fetchImpl: f, storage: memStorage(), path: '/charts' })
    await Promise.resolve(); await Promise.resolve()
    expect(f.mock.calls.map((c) => c[0])).toEqual([ME_URL, PREFS_URL])
    __resetBootFetchForTests()
    const g = vi.fn((u) => Promise.resolve(res(u)))
    startBootFetches({ fetchImpl: g, storage: memStorage(), path: '/dashboard' })
    await Promise.resolve(); await Promise.resolve()
    expect(g.mock.calls.map((c) => c[0])).toEqual([ME_URL])
    __resetBootFetchForTests()
    const h = vi.fn((u) => Promise.resolve(res(u)))
    startBootFetches({ fetchImpl: h, storage: memStorage(), path: '/Charts/' })
    await Promise.resolve(); await Promise.resolve()
    expect(h.mock.calls.map((c) => c[0])).toEqual([ME_URL, PREFS_URL])
  })

  // (2026-12-24, a new browser's first open) the Screener's first list waits for the member's screens
  it('the Screener asks for the settings and the saved screens with /me, with or without the mark, and no other page does', async () => {
    const asked = async (path, init) => {
      __resetBootFetchForTests()
      const f = vi.fn((u) => Promise.resolve(res(u)))
      startBootFetches({ fetchImpl: f, storage: memStorage(init), path })
      await Promise.resolve(); await Promise.resolve()
      return f.mock.calls.map((c) => c[0])
    }
    expect(await asked('/screener')).toEqual([ME_URL, PREFS_URL, SAVED_SCREENS_URL])
    expect(await asked('/Screener/', { [SIGNED_IN_HINT]: '1' })).toEqual([ME_URL, PREFS_URL, SAVED_SCREENS_URL, MAINTENANCE_URL])
    expect(await asked('/charts', { [SIGNED_IN_HINT]: '1' })).not.toContain(SAVED_SCREENS_URL)
    expect(await asked('/screener/shared/abc')).toEqual([ME_URL])
  })

  it('without the mark, a signed-out visit costs one 401 and its answer is never handed out', async () => {
    const f = vi.fn((u) => Promise.resolve(u === PREFS_URL ? { ok: false, status: 401 } : res(u)))
    startBootFetches({ fetchImpl: f, storage: memStorage(), path: '/charts' })
    await Promise.resolve(); await Promise.resolve()
    noteBootUser(null)   // the boot /me said signed out
    expect(takeBootPreferences('A')).toBeNull()
    expect(takeBootPreferences(null)).toBeNull()
    expect(f.mock.calls.filter((c) => c[0] === PREFS_URL)).toHaveLength(1)
  })

  it('without the mark, the answer goes to the member the boot /me named, once', async () => {
    startBootFetches({ fetchImpl: (u) => Promise.resolve(res(u)), storage: memStorage(), path: '/charts' })
    noteBootUser('A')
    expect(takeBootPreferences('B')).toBeNull()
    __resetBootFetchForTests()
    startBootFetches({ fetchImpl: (u) => Promise.resolve(res(u)), storage: memStorage(), path: '/charts' })
    noteBootUser('A')
    expect((await takeBootPreferences('A')).tag).toBe(PREFS_URL)
    expect(takeBootPreferences('A')).toBeNull()
  })

  it('starts the maintenance check with the page when signed in last time, bounded, taken once', async () => {
    const f = vi.fn((u) => Promise.resolve(res(u)))
    startBootFetches({ fetchImpl: f, storage: memStorage({ [SIGNED_IN_HINT]: '1' }) })
    await Promise.resolve(); await Promise.resolve()
    expect(f.mock.calls.map((c) => c[0])).toEqual([ME_URL, PREFS_URL, MAINTENANCE_URL])
    const init = f.mock.calls[2][1]
    if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) expect(init.signal).toBeInstanceOf(AbortSignal)
    expect((await takeBootMaintenance()).tag).toBe(MAINTENANCE_URL)
    expect(takeBootMaintenance()).toBeNull()
  })

  it('each answer is taken once; a failed request is "no answer"', async () => {
    startBootFetches({ fetchImpl: (u) => (u === ME_URL ? Promise.reject(new Error('net')) : Promise.resolve(res(u))), storage: memStorage({ [SIGNED_IN_HINT]: '1' }) })
    const me = takeBootMe()
    expect(await me).toBeNull()
    expect(takeBootMe()).toBeNull()
  })

  it('preferences go only to the member the boot sign-in check named, and only once', async () => {
    startBootFetches({ fetchImpl: (u) => Promise.resolve(res(u)), storage: memStorage({ [SIGNED_IN_HINT]: '1' }) })
    noteBootUser('A')
    noteBootUser('B') // a later refetch can never re-point it
    expect(takeBootPreferences('B')).toBeNull()       // another member: dropped unread
    expect(takeBootPreferences('A')).toBeNull()       // and it is gone, not kept for later
    __resetBootFetchForTests()
    startBootFetches({ fetchImpl: (u) => Promise.resolve(res(u)), storage: memStorage({ [SIGNED_IN_HINT]: '1' }) })
    noteBootUser('A')
    expect((await takeBootPreferences('A')).tag).toBe(PREFS_URL)
  })

  it('never hands out preferences when the boot check said signed out, or before it answered', () => {
    startBootFetches({ fetchImpl: (u) => Promise.resolve(res(u)), storage: memStorage({ [SIGNED_IN_HINT]: '1' }) })
    expect(takeBootPreferences('A')).toBeNull()
    __resetBootFetchForTests()
    startBootFetches({ fetchImpl: (u) => Promise.resolve(res(u)), storage: memStorage({ [SIGNED_IN_HINT]: '1' }) })
    noteBootUser(null)
    expect(takeBootPreferences(null)).toBeNull()
  })

  it('an answer older than the freshness limit is never handed out', () => {
    vi.useFakeTimers()
    startBootFetches({ fetchImpl: (u) => Promise.resolve(res(u)), storage: memStorage({ [SIGNED_IN_HINT]: '1' }) })
    noteBootUser('A')
    vi.advanceTimersByTime(BOOT_MAX_AGE_MS + 1)
    expect(takeBootMe()).toBeNull()
    expect(takeBootPreferences('A')).toBeNull()
  })

  it('the hint follows every definitive answer', () => {
    const s = memStorage()
    setSignedInHint(true, s)
    expect(s.getItem(SIGNED_IN_HINT)).toBe('1')
    setSignedInHint(false, s)
    expect(s.getItem(SIGNED_IN_HINT)).toBeNull()
  })
})

describe('the three call sites stay wired', () => {
  const read = async (p) => (await import('node:fs')).readFileSync((await import('node:path')).resolve(globalThis.process.cwd(), p), 'utf8')
  it('main.jsx starts the boot fetches before any other import', async () => {
    const src = await read('src/main.jsx')
    const firstImport = src.split(/\r?\n/).find((l) => l.startsWith('import '))
    expect(firstImport).toBe("import './lib/bootFetchStart'")
  })
  it('AuthContext takes the boot /me and notes only that response as the boot member', async () => {
    const src = await read('src/context/AuthContext.jsx')
    expect(src).toMatch(/const boot = takeBootMe\(\)/)
    expect(src).toMatch(/if \(fromBoot\) noteBootUser\(data\.user\?\.id \?\? null\)/)
  })
  it('the preferences fetcher takes the boot answer only for the current member', async () => {
    const src = await read('src/hooks/usePreferences.js')
    expect(src).toMatch(/takeBootPreferences\(prefsUser\(\)\)/)
  })
})
