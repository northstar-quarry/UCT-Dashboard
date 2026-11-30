// (review of #3309, B1) on /charts the boot's answers start ALL THREE early asks: the layout list (when /me names the
// member), the board's first chart bars and the board's watchlists' quotes (when /me and the preferences landed).
import { afterEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => [])
vi.mock('./bootChartBars', () => ({ startBootChartBars: (j, o) => { calls.push(['bars', o.user]) } }))
vi.mock('./bootChartLayouts', () => ({ startBootChartLayouts: (o) => { calls.push(['layouts', o.user]) } }))
vi.mock('./bootWatchQuotes', () => ({ startBootWatchQuotes: (j, o) => { calls.push(['watch', o.user, o.path]) } }))
import { ME_URL, PREFS_URL, __resetBootFetchForTests, startBootFetches } from './bootFetch'

const response = (json) => { const make = () => ({ ok: true, status: 200, json: async () => json, clone: () => make() }); return make() }
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }

describe('the boot starts all three early asks', () => {
  afterEach(() => { __resetBootFetchForTests(); calls.length = 0 })
  it('/charts, a member: layouts, bars and watch quotes, for that member', async () => {
    startBootFetches({ fetchImpl: (u) => Promise.resolve(u === ME_URL ? response({ user: { id: 'A' } }) : u === PREFS_URL ? response({}) : { ok: true }), storage: { getItem: () => null, setItem() {}, removeItem() {} }, path: '/charts' })
    await flush()
    expect(calls.map((c) => c[0]).sort()).toEqual(['bars', 'layouts', 'watch'])
    expect(calls.every((c) => c[1] === 'A')).toBe(true)
    expect(calls.find((c) => c[0] === 'watch')[2]).toBe('/charts')
  })
})
