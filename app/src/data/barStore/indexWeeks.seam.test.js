// AN INDEX'S WEEKS SAVED ON THE EVENING THEY WERE DATED ON SUNDAYS (2026-12-31, api/index_bars.py `_monday_weeks`). The right weeks have their own key,
// `b2:SPX:W:plain`, so a page replaces the weeks it saved with their key. The older preloader (utils/prefetchBars) saves bars without one.
//   P1 a saved copy without a key, or with the older one: the server's answer stands alone, on this page, in what it saves, and on the next page
//   P2 every other series saved without a key (a stock's weeks under any key, VIX's, an index's days): it stays beside a shorter answer, as before
//   P3 a page that holds no weeks yet, only a live price: its first answer lands as under the older key (no change of the series)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createPersist } from './persist'
import { ACTION, keyOf } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { memClear } from '../../utils/barsMemCache'
import { idbPutMonotonic } from '../../utils/barsIDB'

const NOW = Date.UTC(2027, 0, 1, 1, 0), WEEK = 7 * 86400                       // Thursday December 31, 20:00 in New York
/** `n` weeks up to the one of December 28, each `off` days from its Monday. */
const weeks = (n, off = 0) => Array.from({ length: n }, (_, i) => {
  const c = 7000 + (n - i) * 3
  return { t: Date.UTC(2026, 11, 28) / 1000 - (n - 1 - i) * WEEK + off * 86400, o: c - 5, h: c + 20, l: c - 30, c, v: 1000 + i }
})
const answer = (sym, bars, version, tf = 'W') => ({ type: ACTION.REST_FULL, key: keyOf({ sym, tf }), payload: { ticker: sym, tf, contract: 1, grid: 'plain', session: null,
  cache_key: `${version}:${sym}:${tf}:plain`, history_rev: null, series_rev: null, developing: null, bars } })
const dates = (bars) => bars.map((b) => new Date(b.t * 1000).toISOString().slice(0, 10))

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

/** A page that opens this chart: what it reads back from this browser first. */
async function page(sym, tf = 'W') {
  memClear()
  const key = keyOf({ sym, tf }), registry = createRegistry({ ctx: () => ({ nowMs: NOW }) }), persist = createPersist({ registry, idle: (fn) => fn() })
  await persist.hydrate(key)
  return {
    held: () => dates(registry.peek(key)?.bars ?? []),
    asksAll: () => !!registry.peek(key)?.needsFull,
    week: () => { const e = registry.peek(key); return { last: e.bars.at(-1)?.c, live: e.developing?.c, high: e.developing?.h } },
    price: (p) => registry.dispatch(key, { type: ACTION.TICK_FALLBACK, key, event: { sym, price: p, ts: NOW / 1000 } }),
    get: (a) => registry.dispatch(key, a),
    save: () => persist.writeOnce(key),
  }
}

describe('P1 the weeks of an index', () => {
  it.each([...['SPX', 'NDX', 'RUT', 'DJX', 'XSP', 'XND'].map((s) => [s, 'without a key', {}]),
    ['SPX', 'with the older key', { meta: { v: 1, key: keyOf({ sym: 'SPX', tf: 'W' }), cacheKey: 'b1:SPX:W:plain' } }]])('%s saved %s', async (sym, _, meta) => {
    await idbPutMonotonic(sym, 'W', weeks(60, -1), meta)
    const one = await page(sym)
    expect(one.held(), 'NON-VACUITY: the Sundays are read back').toEqual(dates(weeks(60, -1)))
    one.get({ ...answer(sym, weeks(60).slice(-1), 'b2'), type: ACTION.REST_DELTA })
    expect([one.held(), one.asksAll()], 'an answer with the newest week only: nothing is merged, the whole is asked for').toEqual([dates(weeks(60, -1)), true])
    one.get(answer(sym, weeks(60), 'b2'))
    expect(one.held()).toEqual(dates(weeks(60)))
    expect(await one.save()).toBe(true)
    const next = await page(sym)
    expect(next.held(), 'the next page').toEqual(dates(weeks(60)))
  })
})

describe('P2 everything else', () => {
  it.each([['SPY', 'W', 'b1'], ['SPY', 'W', 'b2'], ['VIX', 'W', 'b1'], ['SPX', 'W', 'b1'], ['SPX', 'D', 'b2']])('%s %s saved without a key, deeper than the answer under %s', async (sym, tf, version) => {
    await idbPutMonotonic(sym, tf, weeks(60), {})
    const one = await page(sym, tf)
    one.get(answer(sym, weeks(40), version, tf))
    expect(one.held()).toEqual(dates(weeks(60)))
  })
})

describe('P3 only a live price held', () => {
  it('the first answer does not take it back', async () => {
    const land = async (version) => {
      const one = await page('SPX')
      one.price(7030)
      expect(one.week().live, 'NON-VACUITY: the price came first').toBe(7030)
      one.get(answer('SPX', weeks(60), version))
      expect(one.held()).toEqual(dates(weeks(60)))
      return one.week()
    }
    expect(await land('b2')).toEqual(await land('b1'))
  })
})
