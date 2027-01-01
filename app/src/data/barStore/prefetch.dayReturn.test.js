// TODAY'S CANDLE WHEN A MEMBER COMES BACK TO A TICKER (2026-12-30, pressSwitch `dayReturn`). A D / W / M chart the server had answered in
// this page's life was shown at once, however old: read at 15:40 and pressed at 17:05, with 15:40's candle.
//   DR1 an answer from before the last close is refused to the switch (`dailyCopyRefused`) and to the swap to a hidden chart
//       (`savedHold`), on D, W and M, of a stock and of an index, on the day's evening, on Saturday and on Monday before the open; in the session never (an index: DR8, DR9)
//   DR2 the switch's own ask and its prepare really go to the server, though the copy reads 'current'; one answer is enough
//   DR3 ahead of the press: the rows ahead, a typed name and its linked charts, and a hover ask it once after the close is settled, not before
//   DR4 never held for it: a request that failed, a wait that ran out, breadth, a crypto pair, a chart at a date
//   DR5 off, and under the server's kill: every rule as before
//   DR6 an index's day is final 45 minutes after the close (it is corrected at 30 to 36), a stock's 5: on a normal day and on a half day
//   DR7 ...but for one question after each of two later reads of the server, 3 h 10 and 6 h 10 after the close; a stock's day is never asked for again
//   DR8 in the session an index's answer from before the open is asked again first (the page has no price to draw today's candle with), and a server that has none yet
//       is asked at most every 90 seconds, and not after the first minutes (VIX and RUT, whose source is late: the first 22)
//   DR9 ...but once it is more than five minutes old, until the close (DR8 is the rule without this part, the index clock at `open`)
// (the rule's hours: data/deviceStore/fresh.answeredDay.test.js; the real chart: components/StockChart.dayReturn.test.jsx)
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createBarStore } from './index'
import { createPrefetch, DATE_NEIGHBOR_DEEP_MS } from './prefetch'
import { keyOf, installSymbolIds, ACTION } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { et } from './testing/quietMarket'
import { LAST_DAY as FRI, INDEXES, dailyAnswer } from './testing/dailyMarket'
import { memClear } from '../../utils/barsMemCache'
import { __resetChartSpeedForTests } from '../../lib/chartSpeed'
import { __setPressDayReturnForTests, __setPressIndexClockForTests } from '../../components/chart/pressSwitch'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const SAT = '2026-11-21', MON = '2026-11-23'
const KILL = 'uct_chart_speed'
let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { memClear(); fakeDb._clear(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); __setPressDayReturnForTests(null); __setPressIndexClockForTests(null); document.cookie = `${KILL}=; Max-Age=0; path=/`; __resetChartSpeedForTests() })

/** One page, open since `start` (unix s). `cut`: an index's answer as production's: the days that were asked for, and no word on how far back they go. `late`: an
 *  index's answer is as old as this, seconds. */
function world(start, { cut = false, late = 0 } = {}) {
  vi.setSystemTime(start * 1000)
  const w = { asked: [], down: false }
  const request = async (url) => {
    const m = /^\/api\/bars\/([^?]+)\?tf=([DWM])\b/.exec(String(url))
    if (!m) throw new Error('not in this rail')
    w.asked.push(`${decodeURIComponent(m[1])} ${m[2]}`)
    if (w.down) throw new Error('down')
    const { history_from, held_from, ...a } = dailyAnswer(decodeURIComponent(m[1]), m[2], Math.floor(Date.now() / 1000) - (INDEXES.has(m[1]) ? late : 0))
    return cut && m[1] === 'SPX' ? { ...a, bars: a.bars.slice(-Number(/\bbars=(\d+)/.exec(url)[1])) } : { ...a, history_from, held_from }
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
  it.each(NAMES)('%s %s: held in the evening, on Saturday and on Monday, in its session too; not in the session it was read in, an index\'s for five minutes', async (sym, tf) => {
    const w = world(et(FRI, 15, 39))
    await w.read([[sym, tf]], et(FRI, 15, 40))
    expect(w.refused(sym, tf), 'just read').toEqual(SHOWN)
    for (const [at, want] of [[et(FRI, 15, 44, 50), SHOWN], [et(FRI, 15, 59, 50), sym === 'SPX' ? HELD : SHOWN], [et(FRI, 17, 5), HELD], [et(SAT, 10), HELD], [et(MON, 8), HELD], [et(MON, 9, 31), HELD], [et(MON, 11), HELD]]) {
      await w.go(at)
      expect(w.refused(sym, tf), new Date(at * 1000).toISOString()).toEqual(want)
    }
  })
  it.each([['QQ', 17, 5], ['SPX', 22, 11]])('%s: one read after the close (an index\'s: after the server\'s last read of it) is shown until the next session ends, an index\'s until it opens', async (name, h, m) => {
    const w = world(et(FRI, 17)), mine = NAMES.filter(([sym]) => sym === name)
    await w.read(mine, et(FRI, h, m))
    for (const at of [et(FRI, 23), et(SAT, 10), et(MON, 9, 29), et(MON, 12)]) { await w.go(at); for (const [sym, tf] of mine) expect(w.refused(sym, tf), `${sym} ${tf}`).toEqual(name === 'SPX' && at > et(MON, 9, 30) ? HELD : SHOWN) }
    await w.go(et(MON, 16, 30))
    for (const [sym, tf] of mine) expect(w.refused(sym, tf), `${sym} ${tf}, the next evening`).toEqual(HELD)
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

const AHEAD = [
  ['a warm', (w, sym = 'QQ') => w.pf.prefetch([w.key(sym, 'D')], { priority: 'urgent' })],
  ['the rows ahead', (w, sym = 'QQ') => { const hold = w.pf.createNeighborHold(); hold.set(['AAA', sym], 'D', { deep: [sym] }) }],
  ['a typed name', (w, sym = 'QQ') => w.pf.warmTypedSymbol(sym, 'D')],
  ['a typed name\'s prepare', (w, sym = 'QQ') => w.pf.prepareTypedDaily(sym, 'D')],
  ['a hover', (w, sym = 'QQ') => w.pf.prefetchBarOnIntent(sym, 'D')],
]
describe('DR3 ahead of the press', () => {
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

describe('DR6 an index\'s day is final 45 minutes after the close, a stock\'s 5', () => {
  const LIMIT = { SPX: 45, QQ: 5 }
  const DAYS = [['a normal day', FRI, 16], ['a half day', '2026-11-27', 13]]
  it.each(DAYS.flatMap((d) => NAMES.map((n) => [...n, ...d])))('%s %s, %s: read a minute before the limit it is asked again, read at it not', async (sym, tf, _, day, close) => {
    for (const [min, want] of [[LIMIT[sym] - 1, HELD], [LIMIT[sym], SHOWN]]) {
      const w = world(et(day, close, 1))
      await w.read([[sym, tf]], et(day, close, min))
      await w.go(et(day, close + 2))
      expect(w.refused(sym, tf), `read ${min} minutes after the close`).toEqual(want)
    }
  })
  it.each(['D', 'W', 'M'])('SPX %s read at 16:20 and pressed at 17:05: one ask brings the corrected day, and it is shown for the next hours', async (tf) => {
    const w = world(et(FRI, 16, 19))
    await w.read([['SPX', tf]], et(FRI, 16, 20))
    const was = w.close('SPX', tf), corrected = dailyAnswer('SPX', tf, et(FRI, 17, 5)).bars.at(-1).c
    expect(was, 'NON-VACUITY: it is corrected after the read').not.toBe(corrected)
    await w.go(et(FRI, 17, 5))
    expect(w.refused('SPX', tf)).toEqual(HELD)
    expect(await w.during(() => w.pf.askForDisplay('SPX', tf))).toContain(`SPX ${tf}`)
    expect(w.close('SPX', tf)).toBe(corrected)
    for (const at of [et(FRI, 17, 6), et(FRI, 18, 30), et(FRI, 19, 9)]) { await w.go(at); expect(w.refused('SPX', tf), new Date(at * 1000).toISOString()).toEqual(SHOWN) }
  })
  it.each(AHEAD)('%s asks for it in those 45 minutes too, so the press finds it; for a stock once, after its five', async (_, ask) => {
    const w = world(et(FRI, 15, 39))
    await w.read([['SPX', 'D'], ['QQ', 'D']], et(FRI, 15, 40))
    const asks = async (sym) => { w.asked.length = 0; ask(w, sym); await w.step(DATE_NEIGHBOR_DEEP_MS + 1500); return w.asked.includes(`${sym} D`) }
    for (const [min, stock] of [[20, true], [22, false], [44, false], [46, false]]) {
      await w.go(et(FRI, 16, min))
      expect([await asks('SPX'), w.refused('SPX', 'D')], `16:${min}`).toEqual([true, SHOWN])
      expect([await asks('QQ'), w.refused('QQ', 'D')], `16:${min}, a stock`).toEqual([stock, SHOWN])
    }
    // (an index's rows carry no revision: a way that joins the older days too asks for those once more, whatever the hour)
    await w.go(et(FRI, 16, 50))
    await asks('SPX')
    for (const at of [et(FRI, 16, 53), et(FRI, 17, 30), et(FRI, 19, 5)]) { await w.go(at); expect([await asks('SPX'), w.refused('SPX', 'D')], new Date(at * 1000).toISOString()).toEqual([false, SHOWN]) }
  })
  it('the index clock off: an index is as a stock', async () => {
    __setPressIndexClockForTests(false)
    const w = world(et(FRI, 16, 1))
    await w.read([['SPX', 'D']], et(FRI, 16, 6))
    await w.go(et(FRI, 17, 5))
    expect(w.refused('SPX', 'D')).toEqual(SHOWN)
  })
})

describe('DR7 an index\'s day is asked for once more after two later reads of the server', () => {
  it.each(['D', 'W', 'M'])('SPX %s read at 17:00: one ask from 19:10 on brings the day as it was corrected again, one more from 22:10 on, then none until the next open', async (tf) => {
    const w = world(et(FRI, 16, 58))
    await w.read([['SPX', tf]], et(FRI, 17))
    const was = w.close('SPX', tf), then = dailyAnswer('SPX', tf, et(FRI, 19, 10)).bars.at(-1).c
    expect(was, 'NON-VACUITY: it is corrected again').not.toBe(then)
    for (const [at, behind] of [[et(FRI, 19, 9), false], [et(FRI, 19, 10), true], [et(FRI, 22, 9), false], [et(FRI, 22, 10), true], [et(SAT, 10), false], [et(MON, 8), false], [et(MON, 9, 29), false]]) {
      const when = new Date(at * 1000).toISOString()
      await w.go(at)
      expect(w.refused('SPX', tf), when).toEqual(behind ? HELD : SHOWN)
      if (!behind) continue
      expect(await w.during(() => w.pf.askForDisplay('SPX', tf)), when).toContain(`SPX ${tf}`)
      expect([w.refused('SPX', tf), w.close('SPX', tf)], `${when}, after its answer`).toEqual([SHOWN, then])
    }
  })
  it.each(AHEAD)('%s asks for it then too, so the press finds it; never for a stock', async (_, ask) => {
    const w = world(et(FRI, 16, 58))
    await w.read([['SPX', 'D'], ['QQ', 'D']], et(FRI, 17))
    const asks = async (sym) => { w.asked.length = 0; ask(w, sym); await w.step(DATE_NEIGHBOR_DEEP_MS + 1500); return w.asked.includes(`${sym} D`) }
    for (const at of [et(FRI, 19, 11), et(FRI, 22, 11)]) {
      const when = new Date(at * 1000).toISOString()
      await w.go(at)
      expect([await asks('SPX'), w.refused('SPX', 'D')], when).toEqual([true, SHOWN])
      expect([await asks('QQ'), w.refused('QQ', 'D')], `${when}, a stock`).toEqual([false, SHOWN])
      await w.step(120_000)
      await asks('SPX')   // (as above: the older days once more, whatever the hour)
      await w.step(180_000)
      expect(await asks('SPX'), `${when}, five minutes later`).toBe(false)
    }
  })
  it.each([['the press alone', null], ...AHEAD])('...with its older days held, as production answers them: %s', async (_, ask) => {
    const w = world(et(FRI, 16, 58), { cut: true })
    await w.go(et(FRI, 17))
    const rows = w.pf.createNeighborHold()
    rows.set(['AAA', 'SPX'], 'D', { deep: ['SPX'] })
    await w.step(6000)
    rows.clear()
    expect(w.held('SPX', 'D').bars.length, 'NON-VACUITY: more than the 600 of one answer').toBeGreaterThan(1000)
    await w.go(et(FRI, 19, 11))
    expect(w.refused('SPX', 'D'), 'before').toEqual(HELD)
    if (ask) { ask(w, 'SPX'); await w.step(2000); expect(w.refused('SPX', 'D'), 'asked ahead').toEqual(SHOWN) }
    expect(await w.during(() => w.pf.askForDisplay('SPX', 'D')), 'what the press asks').toEqual(ask ? [] : ['SPX D'])
    expect([w.refused('SPX', 'D'), w.close('SPX', 'D')]).toEqual([SHOWN, dailyAnswer('SPX', 'D', et(FRI, 19, 11)).bars.at(-1).c])
    expect(w.held('SPX', 'D').bars.length, 'its older days are still there').toBeGreaterThan(1000)
  })
})

describe('DR8 in the session an index\'s answer from before the open is asked again first', () => {
  beforeEach(() => __setPressIndexClockForTests('open'))
  it.each(['D', 'W', 'M'])('SPX %s read at 09:00: shown until the open, asked for at the first press after it, and shown with today\'s candle until the close; a stock waits for nothing', async (tf) => {
    const w = world(et(MON, 8, 58))
    await w.read([['SPX', tf], ['QQ', tf]], et(MON, 9))
    const was = w.close('SPX', tf), then = dailyAnswer('SPX', tf, et(MON, 10)).bars.at(-1).c
    expect(was, 'NON-VACUITY: another candle').not.toBe(then)
    await w.go(et(MON, 9, 29))
    expect(w.refused('SPX', tf), 'before the open').toEqual(SHOWN)
    await w.go(et(MON, 10))
    expect([w.refused('SPX', tf), w.refused('QQ', tf)], 'after it').toEqual([HELD, SHOWN])
    expect(await w.during(() => w.pf.askForDisplay('SPX', tf))).toContain(`SPX ${tf}`)
    expect([w.refused('SPX', tf), w.close('SPX', tf)], 'after its answer').toEqual([SHOWN, then])
    for (const at of [et(MON, 12), et(MON, 15, 59)]) { await w.go(at); expect(w.refused('SPX', tf), new Date(at * 1000).toISOString()).toEqual(SHOWN) }
  })
  it.each(AHEAD)('%s asks for it then too, so the press asks nothing', async (_, ask) => {
    const w = world(et(MON, 8, 58), { cut: true })
    await w.read([['SPX', 'D']], et(MON, 9))
    await w.go(et(MON, 10))
    ask(w, 'SPX')
    await w.step(2000)
    expect([w.refused('SPX', 'D'), w.close('SPX', 'D')]).toEqual([SHOWN, dailyAnswer('SPX', 'D', et(MON, 10)).bars.at(-1).c])
    expect(await w.during(() => w.pf.askForDisplay('SPX', 'D'))).toEqual([])
  })
  it('the server has no candle of today until 09:36: a press every ten seconds asks every 90, once more at 09:37, and then nothing until the close', async () => {
    const w = world(et(MON, 9), { late: 300 }), asked = []
    await w.read([['SPX', 'D']], et(MON, 9, 10))
    for (let at = et(MON, 9, 29); at < et(MON, 15, 59); at += at < et(MON, 9, 45) ? 10 : 600) {
      await w.go(at)
      if (!w.refused('SPX', 'D')[0]) continue
      await w.during(() => w.pf.askForDisplay('SPX', 'D'))
      asked.push(`${new Date(at * 1000 - 5 * 3_600_000).toISOString().slice(11, 19)} ${w.close('SPX', 'D') > 112 ? 'today' : 'none yet'}`)
      expect(w.refused('SPX', 'D'), `${asked.at(-1)}: shown, whatever the answer holds`).toEqual(SHOWN)
    }
    expect(asked).toEqual(['09:30:00 none yet', '09:31:40 none yet', '09:33:20 none yet', '09:35:00 none yet', '09:36:40 today', '09:37:00 today'])
  })
  it.each(['VIX', 'RUT'])('%s, whose source is a quarter of an hour late: none until 09:46, and a press asks until 09:52, so today\'s candle is there from then on', async (sym) => {
    const w = world(et(MON, 9), { late: 900 }), asked = []
    await w.read([[sym, 'D']], et(MON, 9, 10))
    for (let at = et(MON, 9, 29); at < et(MON, 11); at += 10) {
      await w.go(at)
      if (w.refused(sym, 'D')[0]) { await w.during(() => w.pf.askForDisplay(sym, 'D')); asked.push([at - et(MON, 9, 30), w.close(sym, 'D') > 112]) }
      expect(w.refused(sym, 'D'), 'shown, whatever the answer holds').toEqual(SHOWN)
    }
    const [first] = asked.find(([, today]) => today) ?? [], [last] = asked.at(-1)
    expect([first >= 960 && first < 960 + 100, last, w.close(sym, 'D') > 112, Math.min(...asked.slice(1, -1).map(([t], i) => t - asked[i][0])) >= 90]).toEqual([true, 22 * 60, true, true])
  })
})

describe('DR9 after the first minutes an index\'s answer is good for five minutes, until the close', () => {
  it.each(['D', 'W', 'M'])('SPX %s read at 09:50: shown for five minutes, asked for once at 14:00 and shown with the candle of then for the next five; a stock waits for nothing', async (tf) => {
    const w = world(et(MON, 9, 48), { cut: true })
    await w.read([['SPX', tf], ['QQ', tf]], et(MON, 9, 50))
    const was = w.close('SPX', tf), then = dailyAnswer('SPX', tf, et(MON, 14)).bars.at(-1).c
    expect(was, 'NON-VACUITY: another candle').not.toBe(then)
    await w.go(et(MON, 9, 55))
    expect(w.refused('SPX', tf), 'five minutes old').toEqual(SHOWN)
    await w.go(et(MON, 14))
    expect([w.refused('SPX', tf), w.refused('QQ', tf)], 'at 14:00').toEqual([HELD, SHOWN])
    expect(await w.during(() => w.pf.askForDisplay('SPX', tf))).toContain(`SPX ${tf}`)
    expect([w.refused('SPX', tf), w.close('SPX', tf)], 'after its answer').toEqual([SHOWN, then])
    await w.go(et(MON, 14, 5))
    expect([w.refused('SPX', tf), await w.during(() => w.pf.askForDisplay('SPX', tf))], 'it is right: nothing waits, nothing is asked').toEqual([SHOWN, []])
    await w.go(et(MON, 14, 5, 2))
    expect(w.refused('SPX', tf), 'more than five minutes old').toEqual(HELD)
  })
  it.each(AHEAD)('%s asks for it then too, its older days held, so the press finds the candle of that minute and asks nothing', async (_, ask) => {
    const w = world(et(MON, 9, 48), { cut: true })
    await w.go(et(MON, 9, 50))
    const rows = w.pf.createNeighborHold()
    rows.set(['AAA', 'SPX'], 'D', { deep: ['SPX'] })
    await w.step(6000)
    rows.clear()
    expect(w.held('SPX', 'D').bars.length, 'NON-VACUITY: more than the 600 of one answer').toBeGreaterThan(1000)
    await w.go(et(MON, 9, 54))
    w.asked.length = 0
    ask(w, 'SPX')
    await w.step(2000)
    expect(w.asked, 'CONTROL: not while its answer is good').toEqual([])
    await w.go(et(MON, 14))
    expect(w.refused('SPX', 'D'), 'before').toEqual(HELD)
    ask(w, 'SPX')
    await w.step(2000)
    expect([w.refused('SPX', 'D'), w.close('SPX', 'D')]).toEqual([SHOWN, dailyAnswer('SPX', 'D', et(MON, 14)).bars.at(-1).c])
    expect(await w.during(() => w.pf.askForDisplay('SPX', 'D'))).toEqual([])
  })
  it('presses all day long: what is shown is never more than five minutes old, and once the first minutes are over no two questions are within five minutes', async () => {
    const w = world(et(MON, 9), { cut: true }), asked = []
    await w.read([['SPX', 'D']], et(MON, 9, 10))
    for (let at = et(MON, 9, 30); at < et(MON, 16); at += at < et(MON, 10) ? 10 : 60) {
      await w.go(at)
      if (w.refused('SPX', 'D')[0]) { asked.push(at); expect(await w.during(() => w.pf.askForDisplay('SPX', 'D'))).toContain('SPX D') }
      expect([w.refused('SPX', 'D')[0], at - w.store.network.lastAnsweredAt(w.key('SPX', 'D')) / 1000 <= 300], new Date(at * 1000).toISOString()).toEqual([false, true])
    }
    const later = asked.filter((t) => t >= et(MON, 9, 37)), gaps = later.slice(1).map((t, i) => t - later[i])
    expect([asked.length - later.length, later[0] - et(MON, 9, 30), Math.min(...gaps) > 300, Math.max(...gaps) <= 360], `${later.length} questions after the first minutes`).toEqual([5, 420, true, true])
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
