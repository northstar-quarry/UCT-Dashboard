import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { writeDraft, readDraft, clearOwnDraft, settleDraft, draftKey, hydrateFromServer } from './builderDraft'
import { __resetServerDrafts, deviceId } from '../../../../../lib/serverDrafts'

// Lane X13: the kept widget draft also lives on the server, per device. What goes up is the work, never `session`
// or `pending`; a device with no draft takes another device's, as "a draft another open kept".

const OWNER_KEY = 'uct.memberScope.owner'
const PLAN = { kind: 'stat', title: 'Win rate' }
let calls = []
let remote = null

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem(OWNER_KEY, 'u1')
  __resetServerDrafts()
  calls = []
  remote = null
  vi.stubGlobal('fetch', vi.fn((url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null })
    const body = (opts.method || 'GET') === 'GET' ? remote : { stored: true, rev: 1 }
    const ok = (opts.method || 'GET') !== 'GET' || !!remote
    return Promise.resolve({ ok, status: ok ? 200 : 404, json: () => Promise.resolve(body || { detail: 'No draft.' }) })
  }))
})
afterEach(() => { vi.unstubAllGlobals(); localStorage.clear() })

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('builderDraft server copy (X13)', () => {
  it('a kept draft goes up without its session or its pending save', async () => {
    const pending = { key: 'k'.repeat(32), kind: 'create', body: { a: 1 } }
    expect(writeDraft('u1', { plan: PLAN, nameTouched: true, target: null, session: 's1', pending }, 1000)).toBe(true)
    await flush()
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ url: '/api/me/drafts/widget/builder', method: 'PUT' })
    expect(calls[0].body.payload).toEqual({ v: 1, at: 1000, plan: PLAN, nameTouched: true, target: null, etag: null })
  })

  it("nothing goes up for the placeholder member, or another account's browser data", async () => {
    writeDraft('me', { plan: PLAN, session: 's1' })
    localStorage.setItem(OWNER_KEY, 'u2')
    writeDraft('u1', { plan: PLAN, session: 's1' })
    await flush()
    expect(calls).toEqual([])
  })

  it("an empty slot takes another device's draft, offered as another open's; discarding it settles THAT row", async () => {
    remote = { device: 'dphone000001', rev: 2,
               payload: { v: 1, at: Date.now(), plan: PLAN, nameTouched: false, target: null, etag: null } }
    expect(await hydrateFromServer('u1')).toBe(true)
    const kept = readDraft('u1', null)
    expect(kept.plan).toEqual(PLAN)
    expect(kept.session).toBe('remote:dphone000001')
    expect(kept.pending).toBeNull()
    clearOwnDraft('u1', ['s-this-open'])                     // not this open's: stays
    expect(readDraft('u1', null)).not.toBeNull()
    clearOwnDraft('u1', ['remote:dphone000001'])             // the member discards the resumed draft
    expect(readDraft('u1', null)).toBeNull()
    await flush()
    expect(calls.some((c) => c.method === 'DELETE' && c.url.includes('device=dphone000001'))).toBe(true)
  })

  it('never replaces a local draft, and never takes its own row or an expired one', async () => {
    writeDraft('u1', { plan: { kind: 'local' }, session: 's1' })
    remote = { device: 'dphone000001', payload: { v: 1, at: Date.now(), plan: PLAN } }
    expect(await hydrateFromServer('u1')).toBe(false)
    expect(readDraft('u1', null).plan).toEqual({ kind: 'local' })
    localStorage.removeItem('uct.nb.widgetDraft.u1')
    remote = { device: deviceId(), payload: { v: 1, at: Date.now(), plan: PLAN } }
    expect(await hydrateFromServer('u1')).toBe(false)
    remote = { device: 'dphone000001', payload: { v: 1, at: Date.now() - 25 * 3600 * 1000, plan: PLAN } }
    expect(await hydrateFromServer('u1')).toBe(false)
  })

  it('a landed save that equals the draft settles this device\'s row', async () => {
    writeDraft('u1', { plan: PLAN, nameTouched: false, session: 's1' })
    settleDraft('u1', { session: 's1', savedKey: draftKey(PLAN, false), target: 'w1' })
    expect(readDraft('u1', null)).toBeNull()
    await flush(); await flush()
    expect(calls.map((c) => c.method)).toEqual(['PUT', 'DELETE'])
  })
})
