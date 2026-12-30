// REVIEW SCRATCH (never merged): the requests and connections of single presses that are worse than today's
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { V, pools } from './zzv'
import { before, after, save } from './zzreal.shared'
import { Stream, Real, arrow, at } from './zzpress.shared'
vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
let db
beforeAll(() => { db = installFakeIndexedDB() })
beforeEach(() => before(db))
afterEach(after)
const CASES = {
  118: { o: { tf: '1', roll: at(13, 15), ask: -490, press: 890, rtt: 640, lat: 90, visitedAgo: 20_000 }, am: 940, market: 950, store: 1440, dev: false },
  0: { o: { tf: '5', roll: at(10, 25), ask: 990, press: -910, rtt: 1120, lat: 140, visitedAgo: 300_000 }, am: 1220, market: 1070, store: 2000, dev: true },
  74: { o: { tf: '5', roll: at(10, 15), ask: 210, press: -70, rtt: 810, lat: 60, visitedAgo: 300_000 }, am: 1600, market: 1080, store: 2120, dev: true },
}
const out = {}
describe('single presses on a row ahead', () => {
  for (const i of Object.keys(CASES)) for (const v of ['head', 'headfix', 'old']) it(`${i} ${v}`, async () => {
    const c = CASES[i]
    for (const p of pools) p._resetForTests()
    Object.assign(Stream, { am: c.am, first: 'newest', lagOf: null }); Object.assign(Real, { market: c.market, lag: c.store, dev: c.dev })
    out[`${i} ${v}`] = await arrow({ ...V[v], real: true, trace: true }, { ...c.o, watch: 6000 })
    save('trace', out)
    expect(out[`${i} ${v}`].painted).toBeTruthy()
  }, 120_000)
})
