// ⭐ (2026-12-11, the heap rig, 126 switches on a 4-chart board) A ROW THE NEIGHBOUR HOLD PINS THAT IS NOT ABOUT TO BE SHOWN
// KEEPS ITS VIEW, NOT ITS DEPTH. The registry held ~1.2M bars, all pinned; 687k were the hold's rows, mostly rows the member
// had arrowed past, still as deep as their chart had made them. Synthetic symbols and prices only.
//   NT1 a held intraday row that is not one of the hold's `deep` rows keeps its newest NEIGHBOR_TRIM_VIEWS x the page's
//       widest view, and they are its newest rows; a `deep` row keeps all of its depth
//   NT2 never a row a chart reads (a subscriber), never a D/W/M row
//   NT3 the trim itself (registry.trimView / reducer TRIM_VIEW): the scroll-back floor goes, `restFrom` moves to the first
//       row kept, the registry's total follows; a subscribed entry is refused
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { installFakeBarsServer } from './testing/fakeBarsServer'
import { etUnix } from './__fixtures__/seededSeries'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { fakeDb._clear() })

async function boot() {
  installFakeBarsServer()
  const { createRegistry } = await import('./registry')
  const { createBarStore } = await import('./index')
  const { createPrefetch, NEIGHBOR_TRIM_VIEWS } = await import('./prefetch')
  const { pageViewNeed } = await import('../../components/chart/paintLog')
  const registry = createRegistry({ maxKeys: 500, barBudget: 10_000_000 })
  const store = createBarStore({
    registry, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  return { registry, pf: createPrefetch({ store, tickerMeta: () => {} }), keepRows: (tf) => NEIGHBOR_TRIM_VIEWS * pageViewNeed(tf) }
}
const settle = () => new Promise((r) => setTimeout(r, 30))

/** `n` closed 5-minute regular-session rows on the weekdays before 2026-11-10, oldest first. */
function rows5(n) {
  const out = []
  const day = new Date(Date.UTC(2026, 10, 9))
  const days = []
  while (days.length * 78 < n) {
    day.setUTCDate(day.getUTCDate() - 1)
    const wd = day.getUTCDay()
    if (wd !== 0 && wd !== 6) days.unshift(day.toISOString().slice(0, 10))
  }
  for (const iso of days) for (let k = 0; k < 78; k++) out.push({ t: etUnix(iso, 570 + k * 5), o: 10, h: 11, l: 9, c: 10, v: 1 })
  return out.slice(out.length - n)
}
const dailyRows = (n) => Array.from({ length: n }, (_, i) => ({ t: etUnix('2026-11-09', 0) - (n - i) * 86400, o: 10, h: 11, l: 9, c: 10, v: 1 }))
const full = (bars) => ({ type: 'rest-full', payload: { bars } })
const DEEP = 6000

describe('a neighbour row not about to be shown keeps its view, not its depth', () => {
  it('NT1 + NT2 held rows outside `deep` are trimmed to their newest view rows; deep, shown and daily rows are not', async () => {
    const { registry, pf, keepRows } = await boot()
    const k = (s, tf = '5') => pf.keyFor(s, tf)
    const all = rows5(DEEP)
    for (const s of ['AAA', 'BBB', 'CCC', 'DDD']) registry.dispatch(k(s), full(all))
    registry.dispatch(k('EEE', 'D'), full(dailyRows(DEEP)))
    // (what the entries hold: the session clamp drops the fixture's holiday rows)
    const d0 = registry.peek(k('AAA')).depth
    const held = registry.peek(k('AAA')).bars.map((b) => b.t)
    expect(d0).toBeGreaterThan(DEEP * 0.9)
    for (const s of ['BBB', 'CCC', 'DDD']) expect(registry.peek(k(s)).depth).toBe(d0)
    const dD = registry.peek(k('EEE', 'D')).depth
    const shown = registry.subscribe(k('DDD'), () => {})        // a chart reads DDD
    const keep = keepRows('5')
    expect(keep).toBeLessThan(d0)

    const hold = pf.createNeighborHold()
    hold.set(['AAA', 'BBB', 'CCC', 'DDD'], '5', { deep: ['BBB'] })
    await settle()
    const newest = held.slice(d0 - keep)
    for (const s of ['AAA', 'CCC']) {
      const e = registry.peek(k(s))
      expect(e.depth, `${s} kept its depth`).toBe(keep)
      expect(e.bars.map((b) => b.t)).toEqual(newest)
    }
    expect(registry.peek(k('BBB')).depth, 'a deep row lost depth').toBe(d0)
    expect(registry.peek(k('DDD')).depth, 'a shown row lost depth').toBe(d0)

    const dHold = pf.createNeighborHold()
    dHold.set(['EEE'], 'D', { deep: [] })
    await settle()
    expect(dD).toBeGreaterThan(keep)
    expect(registry.peek(k('EEE', 'D')).depth, 'a daily row lost depth').toBe(dD)
    shown()
    hold.clear(); dHold.clear()
  })

  it('NT3 the trim: floor dropped, restFrom moved, total kept, a subscribed entry refused', async () => {
    const { createRegistry } = await import('./registry')
    const { keyOf } = await import('./types')
    const reg = createRegistry({ maxKeys: 500, barBudget: 10_000_000 })
    const K = keyOf({ sym: 'TRM', tf: '5' })
    const K2 = keyOf({ sym: 'TRN', tf: '5' })
    const all = rows5(3000)
    reg.dispatch(K, full(all))
    reg.dispatch(K2, full(all))
    const s0 = reg.peek(K)
    expect(s0.restFrom).toBe(s0.bars[0].t)
    const total0 = reg.stats().bars
    const order0 = reg.keys()
    expect(reg.trimView(K, 1000)).toBe(true)
    const s1 = reg.peek(K)
    expect(s1.depth).toBe(1000)
    expect(s1.bars[0].t).toBe(s0.bars[s0.depth - 1000].t)
    expect(s1.restFrom).toBe(s0.bars[s0.depth - 1000].t)
    expect(s1.depthFloor || 0).toBeLessThanOrEqual(1000)
    expect(reg.stats().bars).toBe(total0 - (s0.depth - 1000))
    expect(reg.keys()).toEqual(order0)
    expect(reg.trimView(K, 1000), 'nothing more to trim').toBe(false)
    const off = reg.subscribe(K2, () => {})
    expect(reg.trimView(K2, 1000), 'a shown entry was trimmed').toBe(false)
    expect(reg.peek(K2).depth).toBe(s0.depth)
    off()
  })
})
