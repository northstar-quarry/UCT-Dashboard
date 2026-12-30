// ⭐ (2026-12-30, the cloud rig: 12 liquid tickers typed on a 5m + 60m board, regular hours) THE 1h CHART'S FIRST FRAME IS SIZED BY THE
// ROWS IT DRAWS. A regular-hours 60m answer holds whole days (1,138 bars: pre-market, regular and post-market hours; production,
// AAPL and MSFT: 470 of them regular), and the view draws only the regular ones. The page took each of them for a drawn row, so
// its bounded lake load ("the newest pieces holding 616 bars") found 1,138 held and read nothing, the view was still short, and
// every piece back to 2009 was read after it: Enter waited 150-190 ms for that join (MSFT, AMZN) with the first piece in hand.
//   A1 (red first) typed: one bounded read, sized for the regular hours; the rows cover the view before Enter
//   A2 (red first) ...and Enter waits for nothing: the prepare reads no further piece
//   A3 (red first) a cold switch asks that read beside the request, not after its answer
//   A4 (red first) the row the pointer rests on gets it too
//   A5 the extended 1h chart (every row drawn) is sized as before
//   A6 the server's page alone is short of the view: what the sizes stand on
// ⭐ (2026-12-30, production, 41 names) ...AND A SWITCH WAITS FOR THOSE PIECES ONLY WHERE THE ROWS THAT LANDED ARE SHORT OF THE VIEW. A name
// that trades little outside regular hours has a page of mostly drawn rows: 600 and more in 21 of 33 mid and small names at 1h,
// in 32 of 33 at 5m, and each cold switch to one waited for a lake load that added only scroll-back.
//   C1 (red first) such a name, 1h and 5m: the report comes with its answer, and the load is given up (nothing joins under the
//      picture just painted; the depth stays due, the shown chart's own)
//   C2 a load somebody else waits on by then is not given up
//   C3 CONTROL a caller naming no need waits for the whole depth, as before
//   C4 rows still short when the wait's bound ends it: the load goes on and joins
//   C5 a switch the member left gives its load up, short or not
//   C6 rows short of the view: the picture comes with the older rows, whole, from one bounded read
// All prices are synthetic.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { parseBarsUrl, OPEN } from './testing/fakeBarsServer'
import { etMidnightEpoch } from '../historyLake/adjust'
import { isRthBar } from '../../components/chart/barTime'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const NOW = (OPEN + 6.5 * 3600 + 5 * 60) * 1000      // Tue 2026-11-10 16:05 ET, after the close
const NEED = 600
let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => { fakeDb._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW); localStorage.setItem('barspack.version', 'test') })
afterEach(() => { vi.useRealTimers(); localStorage.removeItem('barspack.version') })

/** The 1h rows of `days` weekdays up to now, oldest first. `rth`: the server's regular-session grid, 04:00-09:00, 09:30-15:30 and
 *  16:00-19:00 (17 a day, 7 of them regular); else the clock's hours (16 a day, the extended chart's). */
function hours(days, { rth = true } = {}) {
  const out = []
  const d = new Date('2026-11-10T12:00:00Z')
  const grid = rth ? [4, 5, 6, 7, 8, 9, 9.5, 10.5, 11.5, 12.5, 13.5, 14.5, 15.5, 16, 17, 18, 19] : Array.from({ length: 16 }, (_, i) => 4 + i)
  for (let n = 0; n < days; d.setUTCDate(d.getUTCDate() - 1)) {
    const wd = d.getUTCDay()
    if (wd === 0 || wd === 6) continue
    n++
    const t0 = etMidnightEpoch(d.toISOString().slice(0, 10))
    out.unshift(...grid.map((h) => ({ t: t0 + h * 3600, o: 10, h: 11, l: 9, c: 10.5, v: 100 })).filter((b) => b.t * 1000 <= NOW))
  }
  return out
}
/** 5m rows of `days` weekdays up to now; a day has 192 of them, 78 regular. */
function fives(days) {
  const out = []
  const d = new Date('2026-11-10T12:00:00Z')
  for (let n = 0; n < days; d.setUTCDate(d.getUTCDate() - 1)) {
    const wd = d.getUTCDay()
    if (wd === 0 || wd === 6) continue
    n++
    const t0 = etMidnightEpoch(d.toISOString().slice(0, 10)) + 4 * 3600
    out.unshift(...Array.from({ length: 192 }, (_, k) => ({ t: t0 + k * 300, o: 10, h: 11, l: 9, c: 10.5, v: 100 })).filter((b) => b.t * 1000 <= NOW))
  }
  return out
}
const YEAR = 252                                     // a 1h piece of the lake: one year of whole days
const ALL = { rth: hours(6 * YEAR), eth: hours(6 * YEAR, { rth: false }), five: fives(3 * 63) }
/** ...of a name that trades little outside regular hours: one bucket in seven is there. */
const thin = (rows) => rows.filter((b, i) => isRthBar(b.t) || i % 7 === 0)
const THIN = { rth: thin(ALL.rth), eth: thin(ALL.eth), five: thin(ALL.five) }
const kindOf = (key) => (/_60e$/.test(key) ? 'eth' : /_60$/.test(key) ? 'rth' : 'five')
const rowsOf = (key) => (key.startsWith('THIN') ? THIN : ALL)[kindOf(key)]
const PIECE = { rth: YEAR * 17, eth: YEAR * 16, five: 63 * 192 }

async function boot({ extended, serverMs = 40, lakeMs = 30 } = {}) {
  vi.resetModules()
  const asks = []                                    // what the server was asked: { q, at }
  globalThis.fetch = vi.fn((url, opts) => new Promise((resolve, reject) => {
    const q = parseBarsUrl(url)
    asks.push({ q, at: Date.now() })
    const all = (q.sym.startsWith('THIN') ? THIN : ALL)[q.tf === '5' ? 'five' : /session=eth/.test(String(url)) ? 'eth' : 'rth']
    const bars = (q.since != null ? all.filter((b) => b.t > q.since) : all).slice(-q.bars)
    const id = setTimeout(() => resolve({ ok: true, status: 200, headers: { get: () => null }, clone() { return this },
      json: async () => ({ ticker: q.sym, tf: q.tf, bars }) }), serverMs)
    opts?.signal?.addEventListener?.('abort', () => { clearTimeout(id); const e = new Error('aborted'); e.name = 'AbortError'; reject(e) })
  }))
  const reads = []                                   // what the lake was asked: { key, bars, at }
  const olderBars = vi.fn((key, beforeT, { bars = 2000, signal } = {}) => new Promise((resolve, reject) => {
    const mine = { key, bars, at: Date.now(), aborted: false }
    reads.push(mine)
    signal?.addEventListener?.('abort', () => { mine.aborted = true })
    const older = rowsOf(key).filter((b) => b.t < beforeT)
    const piece = PIECE[kindOf(key)]
    const rows = older.slice(-Math.ceil(bars / piece) * piece)                  // whole pieces
    const id = setTimeout(() => resolve({ bars: rows, ...(rows.length === older.length ? { complete: true } : {}) }), lakeMs)
    signal?.addEventListener?.('abort', () => { clearTimeout(id); const e = new Error('aborted'); e.name = 'AbortError'; reject(e) })
  }))
  const lake = { olderBars, prime: vi.fn(), hasSymbol: vi.fn(async () => true) }
  const { createBarStore } = await import('./index')
  const pfm = await import('./prefetch')
  const { keyOf } = await import('./types')
  const { lakeTargetBars } = await import('../../utils/historyPrepend')
  const store = createBarStore({
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: lake,
  })
  const pf = pfm.createPrefetch({ store, tickerMeta: () => {}, ...(extended ? { extended: () => true } : {}) })
  const key = (sym) => keyOf({ sym, tf: '60', session: extended ? 'eth' : 'rth' })
  /** the 1h reads of `sym`'s stored history, and how many regular-hours rows the page holds of it (`k`: another key's) */
  const of = (sym, k = key(sym)) => reads.filter((r) => r.key === k)
  const drawn = (sym, k = key(sym)) => (store.peek(k)?.bars || []).filter((b) => isRthBar(b.t)).length
  return { store, pf, pfm, lake, asks, of, drawn, key, k: (sym, tf) => keyOf({ sym, tf }), depth: lakeTargetBars('60') }
}
/** A cold switch onto (sym, tf), a regular-hours view of `need` rows: `done()` = [report, ms] once it reported. */
function switchTo(w, sym, tf, need = NEED) {
  let done = null
  const t0 = Date.now()
  w.pf.prepareForDisplay(sym, tf, { need, showExtended: false }).then((r) => { done = [r, Date.now() - t0] })
  return async (max = 3000) => { while (done == null && Date.now() - t0 < max) await run(2); return done }
}
const run = (ms) => vi.advanceTimersByTimeAsync(ms)

describe('the 1h chart\'s first frame is sized by the rows it draws', () => {
  it('A6 the server\'s page alone is short of a regular-hours view', async () => {
    const w = await boot()
    w.store.ensure(w.key('COLD'), { priority: 'visible', warm: true }); await run(200)
    expect(w.store.peek(w.key('COLD')).bars.length, 'more rows than the view needs, were each of them drawn').toBeGreaterThan(1000)
    expect(w.drawn('COLD')).toBeGreaterThan(400)
    expect(w.drawn('COLD')).toBeLessThan(NEED)
  })

  it('A1 typed: one bounded read, and the rows cover the view before Enter; A2 Enter reads no further piece', async () => {
    const w = await boot()
    w.pf.warmTypedSymbol('COLD', '5', { alsoTfs: ['5', '60'] })
    await run(1500)
    expect(w.store.peek(w.key('COLD')).restSeen, 'NON-VACUITY: the 1h chart was answered').toBe(true)
    expect(w.of('COLD').length, 'its stored history was not read once').toBe(1)
    expect(w.of('COLD')[0].bars, 'the whole history was read').toBeLessThan(w.depth / 5)
    expect(w.drawn('COLD'), 'the rows are short of the view').toBeGreaterThanOrEqual(NEED)
    const done = await switchTo(w, 'COLD', '60')()
    expect(done?.[1], 'Enter waited').toBeLessThanOrEqual(20)
    expect(w.of('COLD').length, 'Enter read more of the history').toBe(1)
  })

  it('A3 a cold switch asks that read beside the request, not after its answer', async () => {
    const w = await boot({ serverMs: 300 })
    const report = switchTo(w, 'COLD', '60')
    await run(w.pfm.HYDRATE_WAIT_MS + 5)
    expect(w.asks.filter((a) => a.q.tf === '60').length, 'NON-VACUITY: the page is asked').toBe(1)
    expect(w.of('COLD').length, 'the stored history waited for the server').toBe(1)
    const done = await report()
    expect(w.drawn('COLD'), 'a first frame short of its view').toBeGreaterThanOrEqual(NEED)
    expect(w.of('COLD').map((r) => r.bars < w.depth / 5), 'the whole history was read').toEqual([true])
    expect(done?.[1]).toBeLessThanOrEqual(340)
  })

  it('A4 the row the pointer rests on: the same bounded read, before the click', async () => {
    const w = await boot()
    w.pf.prefetchBarOnIntent('COLD', '60')
    await run(1500)
    expect(w.of('COLD').map((r) => r.bars < w.depth / 5)).toEqual([true])
    expect(w.lake.prime.mock.calls.filter((c) => c[0] === w.key('COLD')).map((c) => [c[1]?.pieces, c[1]?.bars])).toEqual([[1, w.of('COLD')[0].bars]])
    expect(w.drawn('COLD')).toBeGreaterThanOrEqual(NEED)
  })

  it('A5 the extended 1h chart draws every row and is sized as before', async () => {
    const w = await boot({ extended: true })
    w.pf.warmTypedSymbol('COLD', '5', { alsoTfs: ['5', '60'], showExtended: true })
    await run(1500)
    expect(w.of('COLD').length).toBe(1)
    expect(w.of('COLD')[0].bars).toBeGreaterThanOrEqual(NEED)
    expect(w.of('COLD')[0].bars).toBeLessThan(700)
    expect(w.store.peek(w.key('COLD')).bars.length).toBeGreaterThanOrEqual(NEED)
  })
})

describe('a switch waits for older rows only where the ones that landed are short of the view', () => {
  for (const tf of ['60', '5']) {
    it(`C1 a name that trades little outside regular hours, ${tf}m: the report comes with its answer, the load is given up`, async () => {
      const w = await boot({ lakeMs: 400 })
      const k = w.k('THIN', tf)
      const done = await switchTo(w, 'THIN', tf)()
      expect(w.drawn('THIN', k), 'NON-VACUITY: its page covers the view').toBeGreaterThanOrEqual(NEED)
      expect(w.of('THIN', k).length, 'NON-VACUITY: its stored history was asked').toBe(1)
      expect(done?.[0]).toBe('current')
      expect(done?.[1], 'it waited for rows the view does not draw').toBeLessThanOrEqual(80)
      const held = w.store.peek(k).bars.length
      await run(1500)
      expect([w.of('THIN', k)[0].aborted, w.store.peek(k).bars.length], 'its rows joined under the picture just painted').toEqual([true, held])
      expect(w.pf.lakePending('THIN', tf), 'the depth is no longer due').toBe(true)
    })
  }

  it('C2 a load somebody else waits on by then is not given up', async () => {
    const w = await boot({ lakeMs: 400 })
    const k = w.key('THIN')
    const report = switchTo(w, 'THIN', '60')
    await run(30)
    expect(w.of('THIN').length, 'NON-VACUITY: the load is out').toBe(1)
    const theirs = w.store.lakeSeed(k, { awaited: true, bars: w.of('THIN')[0].bars })
    expect((await report())?.[1]).toBeLessThanOrEqual(80)
    const held = w.store.peek(k).bars.length
    await run(1500)
    expect(w.of('THIN').map((r) => r.aborted)).toEqual([false])
    expect(await theirs).toBe('join')
    expect(w.store.peek(k).bars.length).toBeGreaterThan(held)
  })

  it('C4 rows still short when the wait\'s bound ends it: the load goes on and joins', async () => {
    const w = await boot({ lakeMs: 1600 })
    const done = await switchTo(w, 'COLD', '60')()
    expect(done?.[1], 'NON-VACUITY: the bound ended the wait').toBeLessThan(1200)
    expect(w.drawn('COLD'), 'NON-VACUITY: short of the view then').toBeLessThan(NEED)
    await run(1000)
    expect(w.of('COLD')[0].aborted, 'a view still short lost its older rows').toBe(false)
    expect(w.drawn('COLD')).toBeGreaterThanOrEqual(NEED)
  })

  it('C6 rows short of the view: the picture comes with the older rows, whole, from one bounded read', async () => {
    const w = await boot({ lakeMs: 200 })
    const done = await switchTo(w, 'COLD', '60')()
    expect(w.drawn('COLD'), 'reported short of the view').toBeGreaterThanOrEqual(NEED)
    expect(done?.[1]).toBeGreaterThanOrEqual(200)
    expect(done?.[1]).toBeLessThanOrEqual(260)
    expect(w.of('COLD').map((r) => r.bars < w.depth / 5), 'it read the whole history before its report').toEqual([true])
  })

  it('C5 a switch the member left gives its load up, short or not', async () => {
    const w = await boot({ lakeMs: 400, serverMs: 200 })
    const ctl = new AbortController()
    w.pf.prepareForDisplay('COLD', '60', { need: NEED, showExtended: false, signal: ctl.signal })
    await run(60)
    expect(w.of('COLD').map((r) => r.aborted), 'NON-VACUITY: the load is out').toEqual([false])
    ctl.abort(); await run(1500)
    expect(w.of('COLD').map((r) => r.aborted)).toEqual([true])
  })

  it('C3 CONTROL a caller naming no need waits for the whole depth', async () => {
    const w = await boot({ lakeMs: 200 })
    const done = await switchTo(w, 'THIN', '60', 0)()
    expect(done?.[1]).toBeGreaterThanOrEqual(200)
    expect(w.of('THIN').map((r) => [r.bars >= w.depth, r.aborted])).toEqual([[true, false]])
    expect(w.store.peek(w.key('THIN')).bars.length).toBeGreaterThan(5000)
  })
})
