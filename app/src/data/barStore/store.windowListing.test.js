// (review of #6552, item 1) THE STORE'S WIRING of the listing proof: the app's bar store (index.js createBarStore) reads
// the listing `useTickerIpo` keeps (`tipo:<SYM>` in localStorage, hooks/tickerIpoKept.js) and hands it to the network,
// so a young listing's short date window lands from the lake with no `/api/bars?to=`. Dropped (`listingOf: null`), the
// feature is silently off and every such window waits on the origin: this rail makes that fail loudly.
// Synthetic prices only.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createHistoryFeed } from './historyFeed'
import { keyOf } from './types'
import { viewWindowOfDate } from '../../components/chart/viewWindow'
import { etMidnightEpoch } from '../historyLake/adjust'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { memClear } from '../../utils/barsMemCache'
import { TICKER_IPO_PREFIX } from '../../lib/persistence/tickerCaches'

const LIST = '2006-03-01'
/** 5m bars of the regular session, every weekday from LIST to 2006-03-10 */
function young() {
  const out = []
  let px = 20
  for (let d = new Date(`${LIST}T12:00:00Z`); d <= new Date('2006-03-10T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) {
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue
    const m0 = etMidnightEpoch(d.toISOString().slice(0, 10))
    for (let t = m0 + 9.5 * 3600; t < m0 + 16 * 3600; t += 300) {
      const o = px
      px = Math.round((px + ((out.length % 7) - 3) * 0.01) * 100) / 100
      out.push({ t, o, h: Math.max(o, px) + 0.05, l: Math.min(o, px) - 0.05, c: px, v: 100 + out.length })
    }
  }
  return out
}
const ROWS = young()
/** the lake: one 5m piece (2006Q1) of ROWS */
function source() {
  const col = (rows, k) => Float64Array.from(rows, (b) => b[k])
  return {
    loadIndex: vi.fn(async (sym) => (sym === 'ABC' ? { symbol: 'ABC', splits: [], series: { 5: { '2006Q1': { first: ROWS[0].t, last: ROWS.at(-1).t, bars: ROWS.length, crc: 1, off: 0, bytes: 10 } } } } : null)),
    loadBars: vi.fn(async (sym, tf, { from, to }) => {
      const rows = ROWS.filter((b) => b.t >= from && b.t <= to)
      return { t: col(rows, 't'), o: col(rows, 'o'), h: col(rows, 'h'), l: col(rows, 'l'), c: col(rows, 'c'), v: col(rows, 'v'), n: col(rows, 'v') }
    }),
  }
}
const keep = (d) => localStorage.setItem(`${TICKER_IPO_PREFIX}ABC`, JSON.stringify({ t: Date.now(), d }))
const FINAL = { list_date: LIST, first_trade_date: LIST, first_trade_final: true, history_from_first_trade: true }

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); localStorage.clear() })
afterEach(() => { localStorage.clear() })

/** the date box's read-ahead of ABC 5m at 2006-03-03, through the app's own store; `to=` asks never answer */
async function goTo() {
  const request = vi.fn(() => new Promise(() => {}))
  const store = createBarStore({
    request, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: createHistoryFeed({ source: source() }),
  })
  const K = keyOf({ sym: 'ABC', tf: '5', session: 'rth', window: viewWindowOfDate('2006-03-03', '5') })
  const TIMED_OUT = {}
  const got = await Promise.race([store.ensure(K, { priority: 'background', warm: true }), new Promise((r) => setTimeout(() => r(TIMED_OUT), 1500))])
  const out = { timedOut: got === TIMED_OUT, toAsks: request.mock.calls.filter(([u]) => /[?&]to=/.test(String(u))).length, bars: store.peek(K)?.bars?.length ?? 0 }
  store.dispose?.()
  return out
}

describe('the bar store reads the kept listing (index.js `listingOf`)', () => {
  it('a kept FINAL listing: the young window lands from the lake, no `/api/bars?to=`', async () => {
    keep(FINAL)
    const g = await goTo()
    expect(g.toAsks, 'the origin never asked').toBe(0)
    expect(g.timedOut).toBe(false)
    const cut = etMidnightEpoch('2006-03-04') - 1
    expect(g.bars).toBe(ROWS.filter((b) => b.t <= cut).length)
  })
  it('⛔ CONTROL nothing kept: the window asks the origin, as before', async () => {
    const g = await goTo()
    expect(g.toAsks).toBe(1)
    expect(g.bars).toBe(0)
  })
})
