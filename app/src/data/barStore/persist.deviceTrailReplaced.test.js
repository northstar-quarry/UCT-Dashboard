// (2026-12-13, diagnostics) A SAVED COPY THAT TAKES A KEY FROM THE DEVICE COPY IS NAMED ON THE TESTER'S TRAIL
// (persist.deviceTrailOf): `replaced:<source>/<invalidatedFor>`, with what the key holds then (`saved`). The 12-12
// extended-hours sweeps saw 54 typed switches whose device copy joined and then lost the key ('stamped'), and no rail built
// from the trail as it was reproduced it. Through the real store; here a saved copy on another price basis took the device rows
// away (reducer: a local copy over `lakeOnly` rows whose shared bars do not prove one basis). (2026-12-30) Since that day neither of
// two such copies is left (`replaced:idb/price_dispute`, reducer `_disputes`); with its switch off the saved one replaces, as before.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { keyOf } from './types'
import { META_VERSION } from './persist'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'
import { _resetExtHours } from '../deviceStore/extHours'
import { setViewShowExtended } from '../../utils/viewSession'
import { __setPressPriceDisputeForTests } from '../../components/chart/pressSwitch'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const NIGHT = Date.UTC(2026, 10, 19, 4, 0)                     // Wed 2026-11-18 23:00 ET
const CLOSE_20 = Date.UTC(2026, 10, 19, 1, 0) / 1000           // 20:00 ET
function both(n, px = 5) {
  const out = []
  for (let t = CLOSE_20 - 300; out.length < n; t -= 300) {
    const etMin = ((t - 5 * 3600) % 86400) / 60
    const day = new Date((t - 5 * 3600) * 1000).getUTCDay()
    if (day !== 0 && day !== 6 && etMin >= 240 && etMin < 1200) out.unshift({ t, o: px, h: px * 1.02, l: px * 0.98, c: px * 1.01, v: 100 })
  }
  return out
}
const DEV = both(1000)
const hit = { rows: DEV, n: DEV.length, through: CLOSE_20, savedAt: CLOSE_20 * 1000, lastT: DEV.at(-1).t, wholeFrom: null, eth: true }
const KEY = keyOf({ sym: 'AAA', tf: '5', session: 'eth' })

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NIGHT); _resetExtHours({ on: true, account: true }); setViewShowExtended(true) })
afterEach(() => { vi.useRealTimers(); _resetExtHours(); setViewShowExtended(false); localStorage.removeItem('uct.deviceStore.diag'); __setPressPriceDisputeForTests(null) })

async function run(tester, px) {
  localStorage.setItem('uct.deviceStore.diag', tester ? '1' : '0')
  const rows = both(700, px)
  const record = { bars: rows, savedAt: (CLOSE_20 + 1800) * 1000, meta: { v: META_VERSION, key: KEY, cacheKey: 'b1:AAA:5:eth', historyRev: 3, seriesRev: 9000 } }
  const store = createBarStore({
    request: vi.fn(() => new Promise(() => {})), device: { peek: vi.fn(() => hit), read: vi.fn(async () => hit) },
    io: { idbGet: () => new Promise((r) => setTimeout(() => r(record), 30)), idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {} },
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: null,
  })
  const pf = createPrefetch({ store, tickerMeta: () => {} })
  pf.deviceWarm('AAA', '5', { showExtended: true })              // the device copy takes the key
  await vi.advanceTimersByTimeAsync(5)
  pf.warmTypedCandidates(['AAA'], '5', { showExtended: true })    // a later hydrate: the saved copy lands on it
  await vi.advanceTimersByTimeAsync(100)
  const out = { trail: pf.deviceTrailOf('AAA', '5', { showExtended: true }), source: store.peek(KEY).source }
  store.dispose()
  return out
}

describe('the device trail names a saved copy that took the key from the device copy', () => {
  it('replaced:idb/price_dispute, with the saved copy as it landed: on another price basis neither of the two is left', async () => {
    const { trail, source } = await run(true, 10)
    expect(source, 'the key holds neither').toBe(null)
    expect(trail[0].why, 'NON-VACUITY: the device copy held it first').toBe('joined')
    const r = trail.find((x) => x.why.startsWith('replaced:'))
    expect(r).toMatchObject({ why: 'replaced:idb/price_dispute', saved: { source: 'idb', deviceRows: false, n: 700, last: DEV.at(-1).t, cacheKey: 'b1:AAA:5:eth', historyRev: 3 } })
  })

  it('...its switch off: replaced:<source>/<invalidatedFor>, with the saved copy as the key holds it (its rows replaced the device rows)', async () => {
    __setPressPriceDisputeForTests(false)
    const { trail, source } = await run(true, 10)
    expect(source, 'NON-VACUITY: the saved copy took the key').toBe('idb')
    expect(trail[0].why, 'NON-VACUITY: the device copy held it first').toBe('joined')
    const r = trail.find((x) => x.why.startsWith('replaced:'))
    expect(r).toMatchObject({ why: 'replaced:idb/lake_basis', saved: { source: 'idb', deviceRows: false, n: 700, last: DEV.at(-1).t, cacheKey: 'b1:AAA:5:eth', historyRev: 3, forming: null } })
  })

  it('a saved copy that JOINS the device rows says so (deviceRows), and the device copy takes the key back; no trail on any other page', async () => {
    const same = await run(true, 5)
    expect(same.source, 'NON-VACUITY: the device keeps it').toBe('device')
    const whys = same.trail.map((x) => x.why)
    const i = whys.indexOf('replaced:idb/-')
    expect(i, whys.join()).toBeGreaterThan(0)
    expect(same.trail[i].saved.deviceRows).toBe(true)
    expect(whys[i + 1]).toBe('joined')
    expect((await run(false, 10)).trail).toBe(null)
  })
})
