// P0 2026-12 (Lane M1): the account's flags live on the SERVER; a device never wipes them.
//
// Before the fix every page load posted this browser's copy as a FULL REPLACE, so one sign-in from a fresh device
// (a new phone, the iOS app, a cleared browser) erased the account's flags (Lane L reproduced it on prod).
//
// Each "device" here is a fresh page: localStorage is that device's, the module-level sync state is reset
// (__resetFlaggedSyncForTests), and every device talks to ONE fake server that implements the real route's
// two body shapes (the delta form and the legacy whole-set form).
import React from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import { AuthContext } from '../context/AuthContext'
import { useFlagged, __resetFlaggedSyncForTests } from './useFlagged'
import { FLAGGED_STORAGE_KEY, FLAGGED_PENDING_KEY, FLAGGED_OWNER_KEY } from './flaggedStore'

const USER = { id: 'u1', display_name: 'Pat' }

let server // Set of the account's flagged symbols
let online
let syncBodies

function json(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

function fakeFetch(url, init = {}) {
  if (!online) return Promise.reject(new TypeError('Failed to fetch'))
  const items = () => [...server].map((sym) => ({ sym }))
  if (url === '/api/watchlists/flagged' && (!init.method || init.method === 'GET')) {
    return Promise.resolve(json({ name: 'Flagged', is_public: 0, items: items() }))
  }
  if (url === '/api/watchlists/flagged/sync' && init.method === 'POST') {
    const body = JSON.parse(init.body)
    syncBodies.push(body)
    if (Array.isArray(body.symbols)) {
      // The legacy whole-set form (what the pre-fix hook sent): replace.
      server = new Set(body.symbols.map((s) => s.toUpperCase()))
    } else {
      for (const s of body.remove || []) server.delete(s.toUpperCase())
      for (const s of body.add || []) server.add(s.toUpperCase())
    }
    return Promise.resolve(json({ name: 'Flagged', is_public: 0, items: items() }))
  }
  return Promise.resolve(json({}, 404))
}

const wrapper = ({ children }) => (
  <AuthContext.Provider value={{ user: USER }}>{children}</AuthContext.Provider>
)

// A device = its own localStorage. Swap the whole store in and out between "devices".
const devices = {}
function useDevice(name) {
  __resetFlaggedSyncForTests()
  localStorage.clear()
  for (const [k, v] of Object.entries(devices[name] || {})) localStorage.setItem(k, v)
}
function saveDevice(name) {
  const snap = {}
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)
    snap[k] = localStorage.getItem(k)
  }
  devices[name] = snap
}

async function loadPage() {
  const view = renderHook(() => useFlagged(), { wrapper })
  // Hydration = one sync round-trip whose answer becomes this device's copy.
  await waitFor(() => expect(localStorage.getItem(FLAGGED_OWNER_KEY)).toBe(USER.id))
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  return view
}

async function settle() {
  await act(async () => { await new Promise((r) => setTimeout(r, 350)) })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}

beforeEach(() => {
  server = new Set()
  online = true
  syncBodies = []
  for (const k of Object.keys(devices)) delete devices[k]
  localStorage.clear()
  __resetFlaggedSyncForTests()
  vi.stubGlobal('fetch', vi.fn(fakeFetch))
})

afterEach(() => {
  vi.unstubAllGlobals()
  __resetFlaggedSyncForTests()
  localStorage.clear()
})

describe('useFlagged: the server is the authority (P0 2026-12)', () => {
  it('(a) a fresh device with EMPTY local storage loads and does NOT clear the account\'s flags', async () => {
    server = new Set(['NVDA', 'AAPL', 'TSLA'])
    useDevice('fresh-phone') // nothing in localStorage at all
    const { result, unmount } = await loadPage()
    await settle()
    // The server kept every flag ...
    expect([...server].sort()).toEqual(['AAPL', 'NVDA', 'TSLA'])
    // ... and the new device LEARNED them.
    expect([...result.current.flagged].sort()).toEqual(['AAPL', 'NVDA', 'TSLA'])
    // Nothing was ever posted as a whole set.
    expect(syncBodies.some((b) => Array.isArray(b.symbols))).toBe(false)
    unmount()
  })

  it('(b) flag on device A, load on device B -> B sees it', async () => {
    useDevice('A')
    const a = await loadPage()
    act(() => { a.result.current.toggle('NVDA') })
    await settle()
    expect(server.has('NVDA')).toBe(true)
    a.unmount(); saveDevice('A')

    useDevice('B')
    const b = await loadPage()
    expect(b.result.current.isFlagged('NVDA')).toBe(true)
    b.unmount()
  })

  it('(c) unflag on B -> A sees it gone after reload', async () => {
    server = new Set(['NVDA', 'AMD'])
    useDevice('A')
    const a1 = await loadPage()
    expect(a1.result.current.isFlagged('NVDA')).toBe(true)
    a1.unmount(); saveDevice('A')

    useDevice('B')
    const b = await loadPage()
    act(() => { b.result.current.remove('NVDA') })
    await settle()
    expect(server.has('NVDA')).toBe(false)
    b.unmount(); saveDevice('B')

    // A's own copy still says NVDA; the server's answer wins because A has no pending op for it.
    useDevice('A')
    expect(JSON.parse(localStorage.getItem(FLAGGED_STORAGE_KEY))).toContain('NVDA')
    const a2 = await loadPage()
    expect(a2.result.current.isFlagged('NVDA')).toBe(false)
    expect(a2.result.current.isFlagged('AMD')).toBe(true)
    expect(server.has('NVDA')).toBe(false) // A did not resurrect it
    a2.unmount()
  })

  it('(d) a flag made offline is kept and merged (union) into the server set on the next load', async () => {
    server = new Set(['AMD'])
    useDevice('A')
    const a1 = await loadPage()
    online = false
    act(() => { a1.result.current.toggle('PLTR') })
    await settle()
    expect(server.has('PLTR')).toBe(false)
    expect(JSON.parse(localStorage.getItem(FLAGGED_PENDING_KEY)).ops.PLTR.op).toBe('add')
    a1.unmount(); saveDevice('A')

    // Meanwhile another device adds a flag.
    online = true
    server.add('SMCI')

    useDevice('A')
    const a2 = await loadPage()
    await settle()
    expect([...server].sort()).toEqual(['AMD', 'PLTR', 'SMCI'])
    expect([...a2.result.current.flagged].sort()).toEqual(['AMD', 'PLTR', 'SMCI'])
    expect(localStorage.getItem(FLAGGED_PENDING_KEY)).toBeNull() // the acked op is gone
    a2.unmount()
  })

  it('an unflag made offline still propagates (not resurrected by the server answer)', async () => {
    server = new Set(['AMD', 'NVDA'])
    useDevice('A')
    const a1 = await loadPage()
    online = false
    act(() => { a1.result.current.remove('NVDA') })
    await settle()
    a1.unmount(); saveDevice('A')
    online = true
    useDevice('A')
    const a2 = await loadPage()
    await settle()
    expect(server.has('NVDA')).toBe(false)
    expect(a2.result.current.isFlagged('NVDA')).toBe(false)
    a2.unmount()
  })

  it('a device that ran the old whole-set code merges its copy once, never replacing the server', async () => {
    server = new Set(['AMD'])
    useDevice('legacy')
    localStorage.setItem(FLAGGED_STORAGE_KEY, JSON.stringify(['NVDA'])) // no owner marker = pre-fix device
    const a = await loadPage()
    await settle()
    expect([...server].sort()).toEqual(['AMD', 'NVDA'])
    expect([...a.result.current.flagged].sort()).toEqual(['AMD', 'NVDA'])
    a.unmount()
  })

  it('a cache that belongs to ANOTHER account is not pushed into this one', async () => {
    server = new Set(['AMD'])
    useDevice('shared')
    localStorage.setItem(FLAGGED_STORAGE_KEY, JSON.stringify(['OTHER']))
    localStorage.setItem(FLAGGED_OWNER_KEY, 'someone-else')
    const a = await loadPage()
    await settle()
    expect([...server]).toEqual(['AMD'])
    expect([...a.result.current.flagged]).toEqual(['AMD'])
    a.unmount()
  })
})
