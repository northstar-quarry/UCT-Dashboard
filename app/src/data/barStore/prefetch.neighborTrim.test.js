// ⭐ (2026-12-11, the heap rig, 126 switches on a 4-chart board) A ROW THE NEIGHBOUR HOLD PINS THAT IS NOT ABOUT TO BE SHOWN
// KEEPS ITS VIEW, NOT ITS DEPTH. The registry held ~1.2M bars, all pinned; 687k were the hold's rows, mostly rows the member
// had arrowed past, still as deep as their chart had made them. Synthetic symbols and prices only.
//   NT1 a held intraday row that is not one of the hold's `deep` rows keeps its newest NEIGHBOR_TRIM_VIEWS x the page's
//       widest view, and they are its newest rows; a `deep` row keeps all of its depth
//   NT2 never a row a chart reads (a subscriber), never a D/W/M row
//   NT4 (review of #4776) HYSTERESIS: a row is trimmed only after NEIGHBOR_TRIM_MOVES selection changes AND
//       NEIGHBOR_TRIM_AFTER_MS out of the deep rows; arrowing back and forth at the deep rows' edge trims nothing there
//   NT3 the trim itself (registry.trimView / reducer TRIM_VIEW): the scroll-back floor goes, `restFrom` moves to the first
//       row kept, the registry's total follows; a subscribed entry is refused
//   NT5 (the paired ABBA of #4776: B's clicks onto trimmed rows waited 50-220 ms on a lake join, `gate=route:prepare
//       wait=join:N`) A TRIMMED ROW STILL COVERS ITS VIEW BY THE SWITCH'S OWN COUNT. A key holding extended-hours rows (5m,
//       and the 1h 'session' grid's pre- and post-market clock hours) keeps the newest rows its regular-hours view DRAWS
//       NEIGHBOR_TRIM_VIEWS x the view of: heldRows (what useSymbolHandoff paintsWholeNow reads) covers the view, so a
//       press paints at once. 1,200 raw rows drew ~490. (follow-up of #4776, L1) A hold whose charts show EXTENDED hours
//       trims by the same regular-hours count (a superset of what its own view needs): a member who turns extended hours
//       off after the trim never lands on a short row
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
  const { createPrefetch, NEIGHBOR_TRIM_VIEWS, NEIGHBOR_TRIM_AFTER_MS } = await import('./prefetch')
  const { pageViewNeed } = await import('../../components/chart/paintLog')
  const registry = createRegistry({ maxKeys: 500, barBudget: 10_000_000 })
  const store = createBarStore({
    registry, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  // the hold's clock and its one trim timer, driven by the test
  const clock = { t: 1_000_000, timers: [] }
  const pf = createPrefetch({ store, tickerMeta: () => {}, steady: () => clock.t,
    setTimer: (fn, ms) => { const h = { fn, at: clock.t + ms }; clock.timers.push(h); return h },
    clearTimer: (h) => { clock.timers = clock.timers.filter((x) => x !== h) } })
  /** Move the hold's clock on by `ms`, firing the timers that come due. */
  const advance = (ms) => {
    clock.t += ms
    for (const h of clock.timers.filter((x) => x.at <= clock.t)) { clock.timers = clock.timers.filter((x) => x !== h); h.fn() }
  }
  return { registry, pf, advance, afterMs: NEIGHBOR_TRIM_AFTER_MS, keepRows: (tf) => NEIGHBOR_TRIM_VIEWS * pageViewNeed(tf) }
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
/** The weekdays before 2026-11-10, oldest first, enough for `n` rows at `perDay` a day. */
function weekdays(n, perDay) {
  const days = []
  const day = new Date(Date.UTC(2026, 10, 9))
  while (days.length * perDay < n) {
    day.setUTCDate(day.getUTCDate() - 1)
    const wd = day.getUTCDay()
    if (wd !== 0 && wd !== 6) days.unshift(day.toISOString().slice(0, 10))
  }
  return days
}
const row = (t) => ({ t, o: 10, h: 11, l: 9, c: 10, v: 1 })
/** `n` closed 5-minute rows of both sessions (04:00-20:00 ET, 192 a day: 78 of them regular-hours), oldest first. */
function rowsExt5(n) {
  const out = []
  for (const iso of weekdays(n, 192)) for (let k = 0; k < 192; k++) out.push(row(etUnix(iso, 240 + k * 5)))
  return out.slice(out.length - n)
}
/** `n` closed 1h rows on the 'session' grid (barTime's 60-minute policy): pre-market clock hours 04:00-08:00 and the 09:00
 *  bar, the regular 09:30 ... 15:30, post-market 16:00-19:00: 17 a day, 7 of them regular-hours. Oldest first. */
function rowsExt60(n) {
  const mins = [240, 300, 360, 420, 480, 540, 570, 630, 690, 750, 810, 870, 930, 960, 1020, 1080, 1140]
  const out = []
  for (const iso of weekdays(n, mins.length)) for (const m of mins) out.push(row(etUnix(iso, m)))
  return out.slice(out.length - n)
}
const DEEP = 6000

describe('a neighbour row not about to be shown keeps its view, not its depth', () => {
  it('NT1 + NT2 held rows outside `deep` are trimmed to their newest view rows; deep, shown and daily rows are not', async () => {
    const { registry, pf, keepRows, advance, afterMs } = await boot()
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
    // three selection changes (the rows out of `deep` count two after the first), then the wait
    for (const sel of ['S1', 'S2', 'S3']) hold.set(['AAA', 'BBB', 'CCC', 'DDD'], '5', { deep: ['BBB'], selected: sel })
    await settle()
    expect(registry.peek(k('AAA')).depth, 'trimmed before the wait').toBe(d0)
    advance(afterMs)
    const newest = held.slice(d0 - keep)
    for (const s of ['AAA', 'CCC']) {
      const e = registry.peek(k(s))
      expect(e.depth, `${s} kept its depth`).toBe(keep)
      expect(e.bars.map((b) => b.t)).toEqual(newest)
    }
    expect(registry.peek(k('BBB')).depth, 'a deep row lost depth').toBeGreaterThanOrEqual(d0)
    expect(registry.peek(k('DDD')).depth, 'a shown row lost depth').toBe(d0)

    const dHold = pf.createNeighborHold()
    for (const sel of ['S1', 'S2', 'S3']) dHold.set(['EEE'], 'D', { deep: [], selected: sel })
    advance(afterMs)
    await settle()
    expect(dD).toBeGreaterThan(keep)
    expect(registry.peek(k('EEE', 'D')).depth, 'a daily row lost depth').toBe(dD)
    shown()
    hold.clear(); dHold.clear()
  })

  it('NT4 back and forth at the edge of the deep rows: the rows going in and out of `deep` are never trimmed', async () => {
    const { registry, pf, keepRows, advance, afterMs } = await boot()
    const k = (s) => pf.keyFor(s, '5')
    for (const s of ['FAR', 'EDGE1', 'EDGE2']) registry.dispatch(k(s), full(rows5(DEEP)))
    const d0 = registry.peek(k('EDGE1')).depth
    const hold = pf.createNeighborHold()
    // ~100 alternating presses, a second apart: EDGE1 and EDGE2 swap in and out of the deep rows each press
    for (let i = 0; i < 100; i++) {
      hold.set(['FAR', 'EDGE1', 'EDGE2'], '5', { deep: [i % 2 ? 'EDGE1' : 'EDGE2'], selected: i % 2 ? 'X' : 'Y' })
      advance(1000)
    }
    await settle()
    expect(registry.peek(k('EDGE1')).depth, 'an edge row was trimmed').toBeGreaterThanOrEqual(d0)
    expect(registry.peek(k('EDGE2')).depth, 'an edge row was trimmed').toBeGreaterThanOrEqual(d0)
    // CONTROL: the row never in `deep` was trimmed (the pass ran, over the same presses)
    expect(afterMs).toBeLessThan(100 * 1000)
    expect(registry.peek(k('FAR')).depth).toBe(keepRows('5'))
    hold.clear()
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

  it('NT5 a key with extended-hours rows keeps the rows its regular-hours view DRAWS (5m and the 1h session grid)', async () => {
    const { registry, pf, keepRows, advance, afterMs } = await boot()
    const { NEIGHBOR_TRIM_VIEWS } = await import('./prefetch')
    const ext5 = rowsExt5(6000)
    const ext60 = rowsExt60(4000)
    for (const s of ['XA', 'XB']) {
      registry.dispatch(pf.keyFor(s, '5', { showExtended: false }), full(ext5))
      registry.dispatch(pf.keyFor(s, '60', { showExtended: false }), full(ext60))
    }
    registry.dispatch(pf.keyFor('XE', '5', { showExtended: true }), full(ext5))
    const trim = (tf, ext, syms = ['XA', 'XB']) => {
      const hold = pf.createNeighborHold()
      for (const sel of ['S1', 'S2', 'S3']) hold.set(syms, tf, { showExtended: ext, deep: ['XB'], selected: sel })
      advance(afterMs)
      return hold
    }
    const holds = [trim('5', false), trim('60', false)]
    await settle()
    for (const tf of ['5', '60']) {
      const need = keepRows(tf) / NEIGHBOR_TRIM_VIEWS
      const k = pf.keyFor('XA', tf, { showExtended: false })
      const d0 = registry.peek(pf.keyFor('XB', tf, { showExtended: false })).depth
      const e = registry.peek(k)
      // the fixture's view draws well under half its rows (else this could not tell a view count from a raw one)
      expect(pf.heldRows('XA', tf, { showExtended: false, upTo: Infinity }), `${tf}: the view draws fewer`).toBeLessThan(e.depth * 0.5)
      expect(e.depth, `${tf}: not trimmed`).toBeLessThan(d0)
      // ...the switch's own count: the view drawn NEIGHBOR_TRIM_VIEWS times over, and the newest rows
      expect(pf.heldRows('XA', tf, { showExtended: false, upTo: Infinity }), `${tf}: short of the view`).toBe(keepRows(tf))
      expect(pf.heldRows('XA', tf, { showExtended: false, upTo: need }), `${tf}: paintsWholeNow would hold it`).toBeGreaterThanOrEqual(need)
      expect(e.bars.at(-1).t).toBe((tf === '5' ? ext5 : ext60).at(-1).t)
    }
    // (L1) a hold on EXTENDED-hours charts trims by the regular-hours count too: extended hours turned off after the trim,
    // the row still covers the view; and its own extended view holds more than the rows it draws
    holds.push(trim('5', true, ['XE', 'XB']))
    await settle()
    const xe = registry.peek(pf.keyFor('XE', '5', { showExtended: true }))
    expect(xe.depth, 'XE not trimmed').toBeLessThan(ext5.length)
    expect(pf.heldRows('XE', '5', { showExtended: false, upTo: Infinity }), 'extended off: short of the view').toBe(keepRows('5'))
    expect(pf.heldRows('XE', '5', { showExtended: true, upTo: Infinity })).toBeGreaterThan(keepRows('5'))
    for (const h of holds) h.clear()
  })
})
