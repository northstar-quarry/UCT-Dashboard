// TODAY'S CANDLE WHEN A MEMBER COMES BACK TO A TICKER (2026-12-30, pressSwitch `dayReturn`). A D / W / M chart the server had answered in
// this page's life was shown at once, however old: read at 15:40 and pressed at 17:05, with 15:40's candle.
//   DR1 an answer from before the last close is refused to the switch (`dailyCopyRefused`) and to the swap to a hidden chart
//       (`savedHold`), on D, W and M, of a stock and of an index, on the day's evening, on Saturday and on Monday before the open; in the session never
//   DR2 the switch's own ask and its prepare really go to the server, though the copy reads 'current'; one answer is enough
//   DR3 ahead of the press: the rows ahead, a typed name and its linked charts, and a hover ask it once after the close is settled, not before
//   DR4 never held for it: a request that failed, a wait that ran out, breadth, a crypto pair, a chart at a date
//   DR5 off, and under the server's kill: every rule as before
// (the rule's hours: data/deviceStore/fresh.answeredDay.test.js; the real chart: components/StockChart.dayReturn.test.jsx)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch, DATE_NEIGHBOR_DEEP_MS } from './prefetch'
import { keyOf, installSymbolIds, ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { et } from './testing/quietMarket'
import { LAST_DAY as FRI, dailyAnswer } from './testing/dailyMarket'
import { memClear } from '../../utils/barsMemCache'
import { __resetChartSpeedForTests } from '../../lib/chartSpeed'
import { __setPressDayReturnForTests } from '../../components/chart/pressSwitch'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const SAT = '2026-11-21', MON = '2026-11-23'
const KILL = 'uct_chart_speed'
let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); __setPressDayReturnForTests(null); document.cookie = `${KILL}=; Max-Age=0; path=/`; __resetChartSpeedForTests() })

/** One page, open since `start` (unix s). */
function world(start) {
  vi.setSystemTime(start * 1000)
  const w = { asked: [], down: false }
  const request = async (url) => {
    const m = /^\/api\/bars\/([^?]+)\?tf=([DWM])\b/.exec(String(url))
    if (!m) throw new Error('not in this rail')
    w.asked.push(`${decodeURIComponent(m[1])} ${m[2]}`)
    if (w.down) throw new Error('down')
    return dailyAnswer(decodeURIComponent(m[1]), m[2], Math.floor(Date.now() / 1000))
  }
  const store = createBarStore({
    request, stream: fakeStream(), pushEnabled: () => false, candle: fakeCandle(), prices: fakePrices(), history: null,
    io: { idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => {}, memPutMonotonic: () => {} },
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(),
  })
  const pf = createPrefetch({ store, tickerMeta: () => {}, extended: () => false, random: () => 0 })
  return Object.assign(w, {
    store, pf,
    key: (sym, tf) => keyOf({ sym, tf }),
    held: (sym, tf) => store.peek(keyOf({ sym, tf })),
    close: (sym, tf) => { const s = store.peek(keyOf({ sym, tf })); return (s.developing ?? s.bars.at(-1)).c },
    go: (to) => vi.advanceTimersByTimeAsync(Math.max(0, to * 1000 - Date.now())),
    step: (ms) => vi.advanceTimersByTimeAsync(ms),
    /** The page reads these at `at`, as a list's warm does. */
    async read(names, at) {
      await w.go(at)
      pf.prefetch(names.map(([sym, tf]) => keyOf({ sym, tf })), { priority: 'urgent' })
      await w.step(20)
      for (const [sym, tf] of names) expect(w.held(sym, tf)?.restSeen, `the server answered ${sym} ${tf}`).toBe(true)
      w.asked.length = 0
    },
    /** Refused to the switch, and to the swap. */
    refused: (sym, tf) => [pf.dailyCopyRefused(sym, tf), pf.savedHold(sym, tf)],
    /** `run` a step of the switch, answered in 20 ms; what the server was asked. */
    async during(run) { w.asked.length = 0; const p = run(); await w.step(20); await p; return [...w.asked] },
  })
}
const HELD = [true, 'behind'], SHOWN = [false, null]
const NAMES = ['QQ', 'SPX'].flatMap((sym) => ['D', 'W', 'M'].map((tf) => [sym, tf]))

describe('DR1 an answer from before the last close is not shown as it is', () => {
  it.each(NAMES)('%s %s: held in the evening, on Saturday and on Monday, in its session too; not in the session it was read in', async (sym, tf) => {
    const w = world(et(FRI, 15, 39))
    await w.read([[sym, tf]], et(FRI, 15, 40))
    expect(w.refused(sym, tf), 'just read').toEqual(SHOWN)
    for (const [at, want] of [[et(FRI, 15, 59, 50), SHOWN], [et(FRI, 17, 5), HELD], [et(SAT, 10), HELD], [et(MON, 8), HELD], [et(MON, 9, 31), HELD], [et(MON, 11), HELD]]) {
      await w.go(at)
      expect(w.refused(sym, tf), new Date(at * 1000).toISOString()).toEqual(want)
    }
  })
  it('one read after the close is shown until the next session ends', async () => {
    const w = world(et(FRI, 17))
    await w.read(NAMES, et(FRI, 17, 5))
    for (const at of [et(FRI, 23), et(SAT, 10), et(MON, 8), et(MON, 12)]) { await w.go(at); for (const [sym, tf] of NAMES) expect(w.refused(sym, tf), `${sym} ${tf}`).toEqual(SHOWN) }
    await w.go(et(MON, 16, 30))
    for (const [sym, tf] of NAMES) expect(w.refused(sym, tf), `${sym} ${tf}, the next evening`).toEqual(HELD)
  })
})

// (an index's D / W / M ask twice, switch on or off: their answers carry no revision)
const STOCKS = NAMES.filter(([sym]) => sym !== 'SPX')
describe('DR2 the switch asks the server again, once', () => {
  it.each([
    ['its ask', (pf, sym, tf) => pf.askForDisplay(sym, tf)],
    ['its prepare', (pf, sym, tf) => pf.prepareDailyForDisplay(sym, tf)],
  ])('%s', async (_, run) => {
    const w = world(et(FRI, 15, 39))
    await w.read(NAMES, et(FRI, 15, 40))
    await w.go(et(FRI, 17, 5))
    for (const tf of ['D', 'W', 'M']) {
      expect(await w.during(() => run(w.pf, 'SPX', tf))).toContain(`SPX ${tf}`)
      expect(w.refused('SPX', tf), `SPX ${tf} after its answer`).toEqual(SHOWN)
    }
    for (const [sym, tf] of STOCKS) {
      const was = w.close(sym, tf)
      expect(await w.during(() => run(w.pf, sym, tf)), `${sym} ${tf}`).toEqual([`${sym} ${tf}`])
      expect(w.refused(sym, tf), `${sym} ${tf} after its answer`).toEqual(SHOWN)
      expect([w.close(sym, tf) === was, w.close(sym, tf)], 'the day\'s own close is held now').toEqual([false, dailyAnswer(sym, tf, et(FRI, 17, 5)).bars.at(-1).c])
      expect(await w.during(() => run(w.pf, sym, tf)), 'a second press').toEqual([])
    }
  })
})

describe('DR3 ahead of the press', () => {
  const AHEAD = [
    ['a warm', (w) => w.pf.prefetch([w.key('QQ', 'D')], { priority: 'urgent' })],
    ['the rows ahead', (w) => { const hold = w.pf.createNeighborHold(); hold.set(['AAA', 'QQ'], 'D', { deep: ['QQ'] }) }],
    ['a typed name', (w) => w.pf.warmTypedSymbol('QQ', 'D')],
    ['a typed name\'s prepare', (w) => w.pf.prepareTypedDaily('QQ', 'D')],
    ['a hover', (w) => w.pf.prefetchBarOnIntent('QQ', 'D')],
  ]
  it.each(AHEAD)('%s: once after the close is settled, and the press finds the day', async (_, ask) => {
    const w = world(et(FRI, 15, 39))
    await w.read([['QQ', 'D']], et(FRI, 15, 40))
    const asks = async () => { w.asked.length = 0; ask(w); await w.step(DATE_NEIGHBOR_DEEP_MS + 1500); return w.asked.filter((x) => x === 'QQ D') }
    expect(await asks(), 'CONTROL: in the session what is held is warm').toEqual([])
    await w.go(et(FRI, 17, 5))
    expect(await asks()).toEqual(['QQ D'])
    expect(w.refused('QQ', 'D')).toEqual(SHOWN)
    await w.go(et(SAT, 10))
    expect(await asks(), 'on Saturday').toEqual([])
  })
  it('a typed name on a board whose linked charts are daily and weekly: theirs too', async () => {
    const w = world(et(FRI, 15, 39))
    await w.read([['QQ', 'D'], ['QQ', 'W'], ['QQ', 'M']], et(FRI, 15, 40))
    await w.go(et(FRI, 17, 5))
    w.pf.warmTypedSymbol('QQ', 'D', { alsoTfs: ['W', 'M'] })
    await w.step(1500)
    expect([...new Set(w.asked)].sort()).toEqual(['QQ D', 'QQ M', 'QQ W'])
  })
  it('one asked a moment before the close was settled is asked again when it is: that answer\'s cooldown says nothing', async () => {
    const w = world(et(FRI, 16, 2))
    await w.read([['QQ', 'D']], et(FRI, 16, 3))
    const warm = () => w.during(() => w.pf.prefetch([w.key('QQ', 'D')], { priority: 'urgent' }))
    await w.go(et(FRI, 16, 4, 59))
    expect(await warm()).toEqual([])
    await w.go(et(FRI, 16, 5, 1))
    expect(await warm()).toEqual(['QQ D'])
    expect(await warm()).toEqual([])
  })
  it('in the five minutes in which the close may still move, the switch asks and a warm does not', async () => {
    const w = world(et(FRI, 15, 39))
    await w.read([['QQ', 'D']], et(FRI, 15, 40))
    await w.go(et(FRI, 16, 2))
    expect(await w.during(() => w.pf.prefetch([w.key('QQ', 'D')], { priority: 'urgent' }))).toEqual([])
    expect(w.refused('QQ', 'D')).toEqual(HELD)
    expect(await w.during(() => w.pf.askForDisplay('QQ', 'D'))).toEqual(['QQ D'])
    expect(w.refused('QQ', 'D')).toEqual(SHOWN)
  })
})

describe('DR4 what is shown as it was', () => {
  it('a copy whose request failed, and one whose wait ran out', async () => {
    const w = world(et(FRI, 15, 39))
    await w.read([['QQ', 'D'], ['QQ', 'W']], et(FRI, 15, 40))
    await w.go(et(FRI, 17, 5))
    w.pf.releaseRefusedCopy('QQ', 'W')
    expect(w.refused('QQ', 'W'), 'released').toEqual(SHOWN)
    w.down = true
    expect((await w.during(() => w.pf.askForDisplay('QQ', 'D'))).length, 'NON-VACUITY: it was asked').toBeGreaterThan(0)
    expect([w.held('QQ', 'D').error != null, w.held('QQ', 'D').bars.length > 0]).toEqual([true, true])
    expect(w.refused('QQ', 'D'), 'no answer never means no chart').toEqual(SHOWN)
    await w.go(et(FRI, 17, 7))
    expect(w.refused('QQ', 'W'), 'a release lasts a minute').toEqual(HELD)
  })
  it('a crypto pair, a breadth series, a chart at a date, and a name nothing is held of', async () => {
    const w = world(et(FRI, 15, 39))
    await w.read([['BTCUSD', 'D'], ['NYADV', 'D'], ['QQ', 'D']], et(FRI, 15, 40))
    await w.go(et(FRI, 17, 5))
    expect(w.refused('NYADV', 'D'), 'CONTROL: any other name').toEqual(HELD)
    installSymbolIds({ isBreadth: (s) => s === 'NYADV' })
    try { expect(w.refused('NYADV', 'D')).toEqual(SHOWN) } finally { installSymbolIds({}) }
    for (const sym of ['BTCUSD', 'NEVER']) expect(w.refused(sym, 'D'), sym).toEqual(SHOWN)
  })
  it.each([['no chart shows', false], ['a chart shows', true]])('a window of a past date that %s is read once, however long ago', async (_, shown) => {
    const w = world(et(FRI, 15, 39))
    const key = keyOf({ sym: 'QQ', tf: 'D', window: { to: et('2026-10-01', 16) } })
    await w.go(et(FRI, 15, 40))
    const read = () => w.during(() => w.pf.prefetch([key], { priority: 'urgent' }))
    if (shown) { w.store.subscribe(key, () => {}); await w.step(50) } else expect(await read(), 'NON-VACUITY: it is read').toEqual(['QQ D'])
    expect(w.store.peek(key).restSeen).toBe(true)
    if (shown) expect(w.store.network.lastAnsweredAt(key), 'NON-VACUITY: when it was answered is known').toBeGreaterThan(0)
    await w.go(et(FRI, 17, 5))
    expect(await read()).toEqual([])
  })
  it('a copy saved in this browser, of a name the page had answered before it let the rows go: its own rule decides', async () => {
    const w = world(et(FRI, 15, 39))
    await w.read([['QQ', 'W']], et(FRI, 15, 40))
    await w.go(et(FRI, 17, 5))
    expect(w.refused('QQ', 'W'), 'NON-VACUITY').toEqual(HELD)
    const key = w.key('QQ', 'W'), R = w.store.registry
    R.dispatch(key, { type: ACTION.INVALIDATE, key, reason: 'test' })
    R.dispatch(key, { type: ACTION.IDB_HIT, key, gen: R.getSnapshot(key).gen, payload: { sym: 'QQ', bars: [{ t: '2026-11-13', o: 1, h: 1, l: 1, c: 1, v: 1 }], saved_at: Date.now() } })
    expect([w.held('QQ', 'W').restSeen, w.held('QQ', 'W').bars.length], 'NON-VACUITY: a saved copy is held').toEqual([false, 1])
    expect(w.refused('QQ', 'W')).toEqual(SHOWN)
  })
})

describe('DR5 the way back', () => {
  it.each([
    ['off in the browser', () => __setPressDayReturnForTests(false)],
    ['the server\'s kill', () => { document.cookie = `${KILL}=0; path=/`; __resetChartSpeedForTests() }],
  ])('%s: as before, nothing refused and nothing asked', async (_, off) => {
    const w = world(et(FRI, 15, 39))
    await w.read(NAMES, et(FRI, 15, 40))
    await w.go(et(FRI, 17, 5))
    expect(w.refused('QQ', 'D'), 'NON-VACUITY: refused while it is on').toEqual(HELD)
    off()
    for (const [sym, tf] of STOCKS) {
      expect(w.refused(sym, tf), `${sym} ${tf}`).toEqual(SHOWN)
      for (const run of [() => w.pf.askForDisplay(sym, tf), () => w.pf.prepareDailyForDisplay(sym, tf)]) expect(await w.during(run), `${sym} ${tf}`).toEqual([])
    }
  })
})
