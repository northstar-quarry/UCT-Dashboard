// ⛔⛔ A CHART IS NEVER SHOWN AS ONE CANDLE, NOR WITH BARS MISSING INSIDE ITS VIEW (2026-12-10, production, after hours: NVDA, ORCL,
// CVS, CSCO 1h as one candle for 0.1 - 0.3 s; MRVL, NEM, SNOW, BE 1h with 8 - 60 bars missing, then added).
//   P1 (red first) a key a switch is about to show stays held while a page over its bar budget drops the rest, whoever leaves it
//   P2 (red first) a chart that leaves a key and comes back in one task finds it as it was
//   P3 (red first) a saved copy with bars missing before the live feed's candle is not current, whichever landed first
//   P4 (red first) the live feed's one candle, with no bar and no answer, is not current either: 1h, D, W, M
//   P5 (red first) the switch waits for the server on such a copy, and shows a whole one at once (CONTROL)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { installFakeBarsServer, intradayRows, OPEN } from './testing/fakeBarsServer'
import { createRegistry } from './registry'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { initialState, reduce } from './reducer'
import { ACTION, STATUS, keyOf } from './types'
import { memClear } from '../../utils/barsMemCache'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { fakeDb._clear(); memClear(); vi.useFakeTimers(); localStorage.setItem('barspack.version', 't') })
afterEach(() => { vi.useRealTimers(); localStorage.removeItem('barspack.version') })

const px = { o: 10, h: 11, l: 9, c: 10.5, v: 100 }
const bar = (t) => ({ t, ...px })
const push = (key, sym, t) => ({ type: ACTION.PUSH_BAR, key, event: { sym, t, ...px, rev: 1 } })
const saved = (bars) => ({ type: ACTION.IDB_HIT, payload: { bars } })

describe('a key about to be shown stays held', () => {
  const NOW = (OPEN + 3600) * 1000
  const five = (n) => Array.from({ length: n }, (_, i) => bar(OPEN - (n - i) * 300))
  function reg() {
    const idles = []
    const r = createRegistry({ barBudget: 100, recentSymbols: 0, ctx: () => ({ nowMs: NOW }), idle: (fn) => idles.push(fn) })
    const hold = (sym, n) => r.dispatch(`${sym}_5`, saved(five(n)))
    return { r, hold, idle: () => { for (const fn of idles.splice(0)) fn() } }
  }

  it('P1 pinned until the switch ends, though the hidden chart on it leaves and the budget is past', () => {
    const { r, hold, idle } = reg()
    hold('NVDA', 60)
    const off = r.subscribe('NVDA_5', () => {})          // the hidden layer's chart
    const end = r.pinFor('NVDA_5', 8000)
    off(); idle()
    hold('AMD', 90)
    expect(r.peek('NVDA_5')?.depth).toBe(60)
    end()
    expect(r.peek('NVDA_5')?.depth, 'not in the task that ends the switch: its chart is still to arrive').toBe(60)
    idle()
    expect(r.has('NVDA_5')).toBe(false)
    end()
    // CONTROL: unpinned it goes, at the next landing
    hold('NVDA', 60); hold('AMD', 91)
    expect(r.has('NVDA_5')).toBe(false)
  })

  it('P1b the pin has a bound', () => {
    const { r, hold, idle } = reg()
    hold('NVDA', 60)
    r.pinFor('NVDA_5', 8000)
    vi.advanceTimersByTime(7999); idle(); hold('AMD', 90)
    expect(r.has('NVDA_5')).toBe(true)
    vi.advanceTimersByTime(2); idle()
    expect(r.has('NVDA_5')).toBe(false)
    expect(r.pinFor('GONE_5', 8000), 'a key not held is not made').toBeTypeOf('function')
    expect(r.has('GONE_5')).toBe(false)
  })

  it('P2 left and taken up again in one task: as it was', () => {
    const { r, hold, idle } = reg()
    const store = createBarStore({ registry: r, history: null, device: null, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
      request: () => new Promise(() => {}), isHidden: () => false, onVisible: () => () => {}, idle: () => {} })
    const off = store.subscribe('NVDA_5', () => {})
    hold('NVDA', 60)
    const other = store.subscribe('AMD_5', () => {})
    hold('AMD', 90)
    off()
    const back = store.subscribe('NVDA_5', () => {})
    idle()
    expect(store.peek('NVDA_5')?.depth).toBe(60)
    back(); idle()
    expect(store.peek('NVDA_5'), 'CONTROL: left for good, it goes').toBeNull()
    other()
  })
})

describe('what a copy says it is', () => {
  // Thursday 2026-12-10, 17:05 ET: the extended session, on the 1h clock grid
  const at = (d, h) => Date.UTC(2026, 11, d, h + 5) / 1000
  const ctx = { nowMs: (at(10, 17) + 300) * 1000, session: 'eth' }
  const hours = (to) => { const out = []; for (const d of [7, 8, 9, 10]) for (let h = 4; h < 20; h++) if (at(d, h) <= to) out.push(bar(at(d, h))); return out }
  const K = keyOf({ sym: 'MRVL', tf: '60', session: 'eth' })
  const run = (key, ...actions) => actions.reduce((s, a) => reduce(s, a, ctx), initialState(key, ctx))

  it('P3 bars missing before the live candle: not current, whichever landed first', () => {
    const behind = saved(hours(at(10, 8)))
    const live = push(K, 'MRVL', at(10, 17))
    for (const s of [run(K, behind, live), run(K, live, behind)]) {
      expect(s.developing?.t, 'NON-VACUITY: the live candle').toBe(at(10, 17))
      expect(s.bars.at(-1).t).toBe(at(10, 8))
      expect(s.liveGapFrom).toBe(at(10, 9))
      expect(s.status).toBe(STATUS.PROVISIONAL)
      expect(s.deltaFrom, 'the next ask covers them').toBeLessThanOrEqual(at(10, 9))
    }
    // from the lake, days behind
    const lake = run(K, { type: ACTION.LAKE_HIT, payload: { bars: hours(at(9, 19)) } }, live)
    expect(lake.bars.length).toBeGreaterThan(40)
    expect(lake.status).toBe(STATUS.PROVISIONAL)
    // CONTROL: nothing missing
    for (const s of [run(K, saved(hours(at(10, 16))), live), run(K, live, saved(hours(at(10, 16))))]) {
      expect(s.liveGapFrom).toBe(null)
      expect(s.status).toBe(STATUS.CONTEXT)
    }
  })

  it('P3b a regular-hours 5m key: the bars missing of the session shown', () => {
    const now = { nowMs: (OPEN + 32 * 60 + 20) * 1000 }
    const K5 = keyOf({ sym: 'SNOW', tf: '5' })
    const s5 = (acts, c = now) => acts.reduce((s, a) => reduce(s, a, c), initialState(K5, c))
    const live = push(K5, 'SNOW', OPEN + 1800)
    expect(s5([live, saved(intradayRows(5, OPEN + 600, { from: OPEN - 86400 }))]).status).toBe(STATUS.PROVISIONAL)
    expect(s5([live, saved(intradayRows(5, OPEN + 1500, { from: OPEN - 86400 }))]).status).toBe(STATUS.CONTEXT)
  })

  it('P4 one live candle and nothing else is not current', () => {
    for (const [tf, t] of [['60', at(10, 17)], ['D', '2026-12-10'], ['W', '2026-12-07'], ['M', '2026-12-01']]) {
      const key = keyOf({ sym: 'NVDA', tf, ...(tf === '60' ? { session: 'eth' } : {}) })
      const s = run(key, push(key, 'NVDA', t))
      expect(s.developing, `NON-VACUITY ${tf}`).not.toBe(null)
      expect(s.bars.length).toBe(0)
      expect(s.status, tf).toBe(STATUS.PROVISIONAL)
    }
  })
})

describe('the switch to such a copy', () => {
  const NOW = (OPEN + 32 * 60 + 20) * 1000   // 10:02:20 ET
  async function go(sym, to) {
    vi.setSystemTime(NOW)
    const server = installFakeBarsServer()
    const store = createBarStore({ history: null, device: null, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
      isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn() })
    const pf = createPrefetch({ store, tickerMeta: () => {} })
    const key = keyOf({ sym, tf: '5' })
    store.registry.dispatch(key, saved(intradayRows(5, to, { from: OPEN - 20 * 86400 })))
    store.registry.dispatch(key, push(key, sym, OPEN + 1800))
    let out = null
    pf.prepareForDisplay(sym, '5').then((r) => { out = r })
    await vi.advanceTimersByTimeAsync(900)
    const before = out
    await server.drain()
    await vi.advanceTimersByTimeAsync(100)
    return { before, after: out, shows: pf.peekDisplayable(sym, '5') }
  }

  it('P5 waits for the server, then shows; a whole copy at once', async () => {
    const gap = await go('SNOW', OPEN + 600)
    expect(gap.before, 'four bars short').toBe(null)
    expect(gap.after).toBe('current')
    expect(gap.shows).toBe(true)
    expect((await go('WHOL', OPEN + 1500)).before, 'CONTROL').toBe('current')
  })
})
