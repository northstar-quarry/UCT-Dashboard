// (2026-11-29, the /charts toolbar jump) on /charts, the boot /me naming a member starts that member's layout list
// (lib/bootChartLayouts.js), so the Layout Dock's tabs are known at the workspace's first render. Nowhere else, and never
// for a signed-out visit.
import { afterEach, describe, expect, it, vi } from 'vitest'

const started = vi.hoisted(() => [])
vi.mock('./bootChartLayouts', () => ({ startBootChartLayouts: (o) => { started.push(o.user) } }))
vi.mock('./bootChartBars', () => ({ startBootChartBars: () => {} }))
import { ME_URL, PREFS_URL, SIGNED_IN_HINT, __resetBootFetchForTests, startBootFetches } from './bootFetch'

const mark = { getItem: (k) => (k === SIGNED_IN_HINT ? '1' : null), setItem() {}, removeItem() {} }
const noMark = { getItem: () => null, setItem() {}, removeItem() {} }
const response = (json, ok = true) => {
  const make = () => ({ ok, status: ok ? 200 : 401, json: async () => json, clone: () => make() })
  return make()
}
const fetchFor = (meJson) => (u) => Promise.resolve(u === ME_URL ? response(meJson) : u === PREFS_URL ? response({}) : { ok: true })
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }

describe('the boot asks the layout list on /charts, for the member /me names', () => {
  afterEach(() => { __resetBootFetchForTests(); started.length = 0 })
  it('/charts with or without the mark: the member /me names', async () => {
    startBootFetches({ fetchImpl: fetchFor({ user: { id: 'A' } }), storage: noMark, path: '/charts' })
    await flush()
    expect(started).toEqual(['A'])
    __resetBootFetchForTests(); started.length = 0
    startBootFetches({ fetchImpl: fetchFor({ user: { id: 'B' } }), storage: mark, path: '/charts/' })
    await flush()
    expect(started).toEqual(['B'])
  })
  it('another page asks nothing, even when signed in last time', async () => {
    startBootFetches({ fetchImpl: fetchFor({ user: { id: 'A' } }), storage: mark, path: '/dashboard' })
    await flush()
    expect(started).toEqual([])
  })
  it('a signed-out or failed /me asks nothing', async () => {
    startBootFetches({ fetchImpl: fetchFor({ user: null }), storage: noMark, path: '/charts' })
    await flush()
    __resetBootFetchForTests()
    startBootFetches({ fetchImpl: (u) => (u === ME_URL ? Promise.reject(new Error('net')) : Promise.resolve(response({}))), storage: noMark, path: '/charts' })
    await flush()
    expect(started).toEqual([])
  })
})
