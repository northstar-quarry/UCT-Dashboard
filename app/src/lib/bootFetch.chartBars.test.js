// (2026-11-29, the cold first open) the boot preferences ANSWER starts the board's first chart bars as it lands
// (lib/bootChartBars.js), from a clone: the preferences hook still reads the whole body. A failed or non-ok answer starts
// nothing.
import { afterEach, describe, expect, it, vi } from 'vitest'

const started = vi.hoisted(() => [])
vi.mock('./bootChartBars', () => ({ startBootChartBars: (j, o) => { started.push([j, o]) } }))
import { ME_URL, PREFS_URL, SIGNED_IN_HINT, __resetBootFetchForTests, noteBootUser, startBootFetches, takeBootPreferences } from './bootFetch'

const storage = { getItem: (k) => (k === SIGNED_IN_HINT ? '1' : null), setItem() {}, removeItem() {} }
const body = { charts_workspace_layout: '{"widgets":[]}' }
const response = (ok = true, json = body) => {
  const make = () => ({ ok, status: ok ? 200 : 502, json: async () => json, clone: () => make() })
  return make()
}
const me = (id) => response(true, { user: id == null ? null : { id } })
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }

describe('the boot preferences answer starts the early chart bars', () => {
  afterEach(() => { __resetBootFetchForTests(); started.length = 0 })
  it('an ok answer hands its JSON over as it lands, and the hook still gets the response', async () => {
    startBootFetches({ fetchImpl: (u) => Promise.resolve(u === PREFS_URL ? response() : u === ME_URL ? me('A') : { ok: true }), storage })
    await flush()
    expect(started).toEqual([[body, { user: 'A' }]])
    noteBootUser('A')
    const r = await takeBootPreferences('A')
    expect(await r.json()).toEqual(body)
  })
  it('a failed or non-ok answer starts nothing', async () => {
    startBootFetches({ fetchImpl: (u) => (u === PREFS_URL ? Promise.resolve(response(false)) : Promise.resolve({ ok: true })), storage })
    await flush()
    __resetBootFetchForTests()
    startBootFetches({ fetchImpl: (u) => (u === PREFS_URL ? Promise.reject(new Error('net')) : Promise.resolve({ ok: true })), storage })
    await flush()
    expect(started).toEqual([])
  })
})

describe('only for the member the boot /me names', () => {
  afterEach(() => { __resetBootFetchForTests(); started.length = 0 })
  it('a signed-out /me (no user) starts nothing', async () => {
    startBootFetches({ fetchImpl: (u) => Promise.resolve(u === PREFS_URL ? response() : u === ME_URL ? me(null) : { ok: true }), storage })
    await flush()
    expect(started).toEqual([])
  })
})

describe('the no-mark /charts path (#3255) starts them too, behind the same member check', () => {
  afterEach(() => { __resetBootFetchForTests(); started.length = 0 })
  const noMark = { getItem: () => null, setItem() {}, removeItem() {} }
  it('/charts without the mark: the member /me names gets them', async () => {
    startBootFetches({ fetchImpl: (u) => Promise.resolve(u === PREFS_URL ? response() : u === ME_URL ? me('A') : { ok: true }), storage: noMark, path: '/charts' })
    await flush()
    expect(started).toEqual([[body, { user: 'A' }]])
  })
  it('/charts without the mark, signed out: nothing', async () => {
    startBootFetches({ fetchImpl: (u) => Promise.resolve(u === PREFS_URL ? { ok: false, status: 401 } : u === ME_URL ? me(null) : { ok: true }), storage: noMark, path: '/charts' })
    await flush()
    expect(started).toEqual([])
  })
})

