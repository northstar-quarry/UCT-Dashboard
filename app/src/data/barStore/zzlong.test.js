// REVIEW SCRATCH (never merged): how long a short or missing candle stays, the chart watched for 100 s
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { V } from './zzv'
import { before, after, save } from './zzreal.shared'
import { Real, press, at } from './zzpress.shared'
vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
let db
beforeAll(() => { db = installFakeIndexedDB() })
beforeEach(() => before(db))
afterEach(after)
const R = at(10, 5, 0), out = {}
const CASES = {
  '5m half': { lag: 1500, dev: false, o: { tf: '5', roll: R, ask: -300, lat: 100, rtt: 150, press: 900, am: 200 } },
  '5m half, measured times': { lag: 2200, dev: false, o: { tf: '5', roll: R, ask: -1100, lat: 100, rtt: 150, press: 1700, am: 1100 } },
  '1m gone': { lag: 1500, dev: false, o: { tf: '1', roll: R, ask: -300, lat: 100, rtt: 150, press: 900, am: 200 } },
  '1m gone, measured times': { lag: 2200, dev: false, o: { tf: '1', roll: R, ask: -1100, lat: 100, rtt: 150, press: 1700, am: 1100 } },
}
describe('how long', () => {
  for (const [n, c] of Object.entries(CASES)) for (const v of ['head', 'headfix', 'old']) {
    it(`${v}: ${n}`, async () => {
      Object.assign(Real, { lag: c.lag, market: Math.min(c.lag, 1000), dev: c.dev })
      if (c.lag === 1500) Real.market = 300
      const g = await press({ ...V[v], real: true }, { ...c.o, watch: 100_000 })
      out[`${n} ${v}`] = g; save('long', out)
      expect(g.painted).toBeTruthy()
    }, 300_000)
  }
})
