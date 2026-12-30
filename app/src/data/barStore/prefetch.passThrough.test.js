// ⭐⭐ (2026-12-04, production: a watchlist + 5m + 60m board, rows clicked at random 120-320 ms apart: ~1,700-1,950
// /api/hist requests in 20 clicks, the click's own /api/bars at p50 78-92 ms behind them)
// DEPTH THE FIRST FRAME DOES NOT NEED IS NOT ASKED FOR A SYMBOL THE MEMBER PASSES THROUGH.
//   the switch's prepare (prepareForDisplay): a view its first tail page covers with room to spare (`need` rows against
//   the page: an extended 5m view draws 600, its page holds 960) starts no lake load
//     H1 (red first) N symbols switched through faster than LAKE_REST_MS: zero lake reads, each report at its answer
//     H2 the answer is slow and the member stays: the lake load starts LAKE_REST_MS on (the lake is a contestant)
//     H3 (red first) ...and never for a prepare left before that
//     H4 CONTROL a view that needs more rows than its page holds loads the lake AT ONCE, beside the request, as before
//     H5 the rows that landed are short of the view after all (a young listing): the lake load starts then, and the
//        report waits for its join
//     H6 (red first) a prepare LEFT while its lake load is in flight: the read is aborted and its rows are not applied
//     H7 LAKE_REST_MS is the chart's own rule for its older history (useBarSnapshotBars DEEP_ARM_MS)
//   a list's rows (prefetchBarsToIDB `edge: true`): their lake primes (the whole depth each) wait for the list to rest
//     N1 (red first) presses closer than NEIGHBOR_DEEP_MS prime nothing; the rest primes the last press's rows only
//     N2 the same rows named again (a list refresh) keep the wait already running
//     N3 CONTROL a chart's own dwell (it carries a signal) primes at once, as before
//   a row the pointer rests on (prefetchBarOnIntent)
//     I1 (red first) an extended 15m chart, the default view: its tail is asked, the lake is not; CONTROL 5m in regular hours
//        (its page is short of the view): primed and joined, as before
//     I2 (2026-12-30) the 1h chart in regular hours is short of its view too (its page holds whole days: 470 of 1,138 rows are
//        drawn): the pieces its frame draws, never the whole depth
// All prices are synthetic.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { installFakeBarsServer, OPEN } from './testing/fakeBarsServer'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const NOW = (OPEN + 32 * 60 + 20) * 1000          // Tue 10:02:20 ET, mid-session: the fake server answers 7 5m rows
let fakeDb
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => {
  fakeDb._clear()
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  localStorage.setItem('barspack.version', 'test')   // the daily pack is held
})
afterEach(() => { vi.useRealTimers(); localStorage.removeItem('barspack.version') })

// The server's own rows (fakeBarsServer intradayRows), so a lake copy that shares bars with an answer proves its basis.
const likeServer = (from, to) => { const out = []; for (let t = from; t <= to; t += 300) out.push({ t, o: 10, h: 11, l: 9, c: 10.5, v: 100 }) ; return out }
const DEEP = likeServer(OPEN - 300 * 60, OPEN + 600)
/** A lake whose reads stay in flight until landed: `reads` = [{ key, opts, land() }]. `ms`: each lands by itself then. */
// `complete`: these rows are ALL the lake holds (historyFeed barsBefore), so a bounded read of them settles the depth
function heldLake({ ms = null, complete = false } = {}) {
  const reads = []
  const olderBars = vi.fn((key, beforeT, opts = {}) => new Promise((resolve, reject) => {
    const land = () => resolve({ bars: DEEP.filter((b) => b.t < beforeT), ...(complete ? { complete: true } : {}) })
    opts.signal?.addEventListener?.('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e) })
    reads.push({ key, opts, land })
    if (ms != null) setTimeout(land, ms)
  }))
  return { olderBars, prime: vi.fn(), hasSymbol: vi.fn(async () => true), reads }
}

async function boot({ lake = null, extended = null } = {}) {
  vi.resetModules()
  const server = installFakeBarsServer()
  const { createBarStore } = await import('./index')
  const pfm = await import('./prefetch')
  const { keyOf } = await import('./types')
  const store = createBarStore({
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history: lake,
  })
  const pf = pfm.createPrefetch({ store, tickerMeta: () => {}, ...(extended ? { extended } : {}) })
  return { server, store, pf, pfm, lake, bars: [], k: (sym, tf) => keyOf({ sym, tf }) }
}
const settled = (p) => { let v = 'PENDING'; p.then((x) => { v = x }, () => { v = 'REJECTED' }); return () => v }
const settle = async (w) => { await w.server.flush(60); await vi.advanceTimersByTimeAsync(1); await w.server.flush(60) }
const origin = (w) => w.server.calls.filter((c) => !c.q.history)

describe('the switch\'s prepare asks the lake only where the first frame needs it', () => {
  it('H1 N symbols switched through faster than LAKE_REST_MS: zero lake reads, each report at its answer', async () => {
    const w = await boot({ lake: heldLake() })
    for (const sym of ['COLD', 'REAL', 'AAA', 'BBB', 'CCC']) {
      const ctl = new AbortController()
      const state = settled(w.pf.prepareForDisplay(sym, '5', { need: 5, signal: ctl.signal }))
      await vi.advanceTimersByTimeAsync(40)
      await w.server.drain()                                               // the answer at ~40 ms
      await vi.advanceTimersByTimeAsync(20)
      expect(w.store.peek(w.k(sym, '5')).bars.length, 'NON-VACUITY: the answer covers the 5-row view').toBeGreaterThanOrEqual(5)
      expect(state(), `${sym}: the report waited for a lake join its view does not need`).toBe('current')
      await vi.advanceTimersByTimeAsync(w.pfm.LAKE_REST_MS - 100)          // the member moves on before the rest
    }
    await vi.advanceTimersByTimeAsync(3000)
    expect(w.lake.olderBars, 'a symbol the member passed through read the lake').not.toHaveBeenCalled()
  })

  it('H2 the answer is slow and the member stays: the lake load starts LAKE_REST_MS on', async () => {
    const w = await boot({ lake: heldLake() })
    const state = settled(w.pf.prepareForDisplay('COLD', '5', { need: 5 }))
    await vi.advanceTimersByTimeAsync(w.pfm.LAKE_REST_MS - 20)
    expect(w.lake.olderBars, 'the lake was read before the member had stayed').not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(40)
    expect(w.lake.olderBars, 'a prepare still waiting past the rest never asked the lake').toHaveBeenCalledTimes(1)
    expect(state()).toBe('PENDING')
    await w.server.drain()
  })

  it('H3 ...and never for a prepare left before that', async () => {
    const w = await boot({ lake: heldLake() })
    const ctl = new AbortController()
    const state = settled(w.pf.prepareForDisplay('COLD', '5', { need: 5, signal: ctl.signal }))
    await vi.advanceTimersByTimeAsync(100)
    ctl.abort()                                                            // a newer symbol
    await vi.advanceTimersByTimeAsync(3000)
    expect(state(), 'NON-VACUITY: the left prepare reported').not.toBe('PENDING')
    expect(w.lake.olderBars, 'a prepare the member left read the lake').not.toHaveBeenCalled()
  })

  it('H4 CONTROL a view that needs more rows than its page holds loads the lake at once, beside the request', async () => {
    const w = await boot({ lake: heldLake() })
    const state = settled(w.pf.prepareForDisplay('COLD', '5', { need: 600 }))   // a 5m regular-hours page draws 468 rows
    await vi.advanceTimersByTimeAsync(w.pfm.HYDRATE_WAIT_MS + 5)
    expect(w.pfm.HYDRATE_WAIT_MS + 5, 'NON-VACUITY: well inside the rest').toBeLessThan(w.pfm.LAKE_REST_MS)
    expect(w.lake.olderBars, 'a view that needs the lake for its first frame waited for it').toHaveBeenCalledTimes(1)
    expect(state()).toBe('PENDING')
    await w.server.drain()
    const w2 = await boot({ lake: heldLake() })
    w2.pf.prepareForDisplay('COLD', '5')                                    // a caller naming no need: as before
    await vi.advanceTimersByTimeAsync(w2.pfm.HYDRATE_WAIT_MS + 5)
    expect(w2.lake.olderBars, 'a caller naming no need lost its lake load').toHaveBeenCalledTimes(1)
    await w2.server.drain()
  })

  it('H5 rows short of the view after all (a young listing): the lake load starts then, and the report waits for its join', async () => {
    const w = await boot({ lake: heldLake({ ms: 150, complete: true }) })   // (a young listing: the lake holds no more)
    const state = settled(w.pf.prepareForDisplay('COLD', '5', { need: 100 }))   // the page would cover 100; the answer holds 7
    await vi.advanceTimersByTimeAsync(40)
    expect(w.lake.olderBars).not.toHaveBeenCalled()
    await w.server.drain()
    await vi.advanceTimersByTimeAsync(20)
    expect(w.lake.olderBars, 'rows short of the view and the lake was never asked: nothing says "no more is coming"').toHaveBeenCalledTimes(1)
    expect(state(), 'the report did not wait for the join that covers the view').toBe('PENDING')
    await vi.advanceTimersByTimeAsync(200)
    expect(state()).toBe('current')
    expect(w.store.peek(w.k('COLD', '5')).bars[0].t).toBe(OPEN - 300 * 60)
  })

  it('H6 a prepare left while its lake load is in flight: the read is aborted and its rows are not applied', async () => {
    const run = async (leave) => {
      const w = await boot({ lake: heldLake() })
      const ctl = new AbortController()
      w.pf.prepareForDisplay('COLD', '5', { need: 600, signal: ctl.signal })
      await vi.advanceTimersByTimeAsync(w.pfm.HYDRATE_WAIT_MS + 5)
      const read = w.lake.reads[0]
      expect(read, 'NON-VACUITY: the lake load is in flight').toBeTruthy()
      if (leave) ctl.abort()
      const aborted = !!read.opts.signal?.aborted
      read.land()
      await vi.advanceTimersByTimeAsync(50)
      return { aborted, rows: w.store.peek(w.k('COLD', '5'))?.bars?.length ?? 0, w }
    }
    const stayed = await run(false)
    expect(stayed.aborted).toBe(false)
    expect(stayed.rows, 'CONTROL: a prepare that stays paints the lake\'s rows').toBeGreaterThan(0)
    await stayed.w.server.drain()
    const left = await run(true)
    expect(left.aborted, 'the lake read of a prepare the member left stayed in flight').toBe(true)
    expect(left.rows, 'the rows of a read the member had left were applied').toBe(0)
  })

  it('H7 LAKE_REST_MS is the chart\'s own rest before its older history (useBarSnapshotBars DEEP_ARM_MS)', async () => {
    const { LAKE_REST_MS } = await import('./prefetch')
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/components/chart/useBarSnapshotBars.js'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')   // comments stripped: the declaration only
    const m = /export const DEEP_ARM_MS = (\d+)\b/.exec(src)
    expect(m, 'DEEP_ARM_MS is no longer declared as a literal').toBeTruthy()
    expect(LAKE_REST_MS).toBe(Number(m[1]))
  })
})

describe('a list\'s rows prime the lake only once the list rests', () => {
  const LIST = ['AAA', 'AAPL', 'AMZN', 'COLD', 'CRBG', 'CRM', 'CRWD', 'GOOG', 'NVDA', 'REAL']
  const world = async () => {
    const w = await boot()
    const primed = []
    w.store.primeLake = (k, o) => { primed.push({ k, o }) }
    return { ...w, primed, keys: () => primed.map((p) => p.k).sort() }
  }
  it('N1 presses closer than NEIGHBOR_DEEP_MS prime nothing; the rest primes the last press\'s rows only', async () => {
    const w = await world()
    for (let i = 0; i < 6; i++) {
      w.pf.prefetchBarsToIDB(LIST.slice(i, i + 3), '5', { priority: true, edge: true })
      await settle(w)
      await vi.advanceTimersByTimeAsync(w.pfm.NEIGHBOR_DEEP_MS - 200)       // the next press, inside the rest
    }
    expect(w.primed, 'a row the member passed primed the lake').toEqual([])
    await vi.advanceTimersByTimeAsync(250)
    expect(w.keys(), 'the list rested and its rows were never primed').toEqual(LIST.slice(5, 8).map((s) => w.k(s, '5')).sort())
    expect(origin(w), 'CONTROL: still no /api/bars for the rows around').toEqual([])
  })
  it('N2 the same rows named again keep the wait already running', async () => {
    const w = await world()
    w.pf.prefetchBarsToIDB(LIST.slice(0, 3), '5', { priority: true, edge: true })
    await settle(w)
    await vi.advanceTimersByTimeAsync(w.pfm.NEIGHBOR_DEEP_MS - 100)
    w.pf.prefetchBarsToIDB(LIST.slice(0, 3), '5', { priority: true, edge: true })   // a list refresh, the same selection
    await settle(w)
    await vi.advanceTimersByTimeAsync(150)
    expect(w.keys(), 'a refresh of the same rows restarted the rest').toEqual(LIST.slice(0, 3).map((s) => w.k(s, '5')).sort())
  })
  it('N4 (2026-12-10) the rows the member has left: their primes end; a row still around keeps its own', async () => {
    const w = await world()
    w.pf.prefetchBarsToIDB(LIST.slice(0, 3), '5', { priority: true, edge: true })
    await settle(w)
    await vi.advanceTimersByTimeAsync(w.pfm.NEIGHBOR_DEEP_MS + 50)
    const at = Object.fromEntries(w.primed.map((p) => [p.k, p.o.signal]))
    expect(Object.keys(at).length, 'NON-VACUITY: primed').toBe(3)
    w.pf.prefetchBarsToIDB(LIST.slice(1, 4), '5', { priority: true, edge: true })     // the next press
    await settle(w)
    expect(LIST.slice(0, 3).map((s) => at[w.k(s, '5')].aborted)).toEqual([true, false, false])
  })
  it('N3 CONTROL a chart\'s own dwell (it carries a signal) primes at once', async () => {
    const w = await world()
    const ctl = new AbortController()
    w.pf.prefetchBarsToIDB(['CRM'], '5', { edge: true, signal: ctl.signal, warmers: false })
    await settle(w); await settle(w)
    expect(w.keys()).toEqual([w.k('CRM', '5')])
  })
})

describe('a row the pointer rests on asks the lake only where the view needs it', () => {
  const world = async (extended) => {
    const w = await boot({ extended })
    const primed = []
    w.store.primeLake = (k, o) => { primed.push(k); w.bars.push(o?.bars ?? null) }
    w.store.lakeCarries = () => true
    w.store.lakeSeed = vi.fn(async () => false)
    return { ...w, primed }
  }
  it('I1 a row its page covers: its tail is asked, the lake is not; CONTROL 5m in regular hours: primed and joined', async () => {
    const w = await world(() => true)
    w.pf.prefetchBarOnIntent('CRM', '15')
    await vi.advanceTimersByTimeAsync(130)
    for (let i = 0; i < 10 && !origin(w).length; i++) await settle(w)
    expect(origin(w).map((c) => `${c.q.sym} ${c.q.tf}`), 'NON-VACUITY: the row\'s own page is still asked').toEqual(['CRM 15'])
    await w.server.drain(); await settle(w)
    expect(w.primed, 'a row its page covers primed its whole depth').toEqual([])
    expect(w.store.lakeSeed, 'a row its page covers joined its whole depth').not.toHaveBeenCalled()

    const c = await world()
    c.pf.prefetchBarOnIntent('CRM', '5')
    await vi.advanceTimersByTimeAsync(130)
    for (let i = 0; i < 10 && !origin(c).length; i++) await settle(c)
    await c.server.drain(); await settle(c)
    expect(c.primed, 'CONTROL: a 5m row (its page is short of the view) lost its prime').toEqual([c.k('CRM', '5')])
    expect(c.store.lakeSeed, 'CONTROL: a 5m row lost its lake join').toHaveBeenCalled()
  })
  it('I2 the 1h chart in regular hours: the pieces its frame draws are primed and joined, never the whole depth', async () => {
    const w = await world()
    w.pf.prefetchBarOnIntent('CRM', '60')
    await vi.advanceTimersByTimeAsync(130)
    for (let i = 0; i < 10 && !origin(w).length; i++) await settle(w)
    await w.server.drain(); await settle(w)
    expect(w.primed).toEqual([w.k('CRM', '60')])
    const joined = w.store.lakeSeed.mock.calls.map(([k, o]) => [k, o?.bars])
    expect(joined).toEqual([[w.k('CRM', '60'), w.bars[0]]])
    expect(w.bars[0], 'more than the 1,138 rows its page holds (whole days)').toBeGreaterThan(1200)
    expect(w.bars[0], 'the whole depth').toBeLessThan(2500)
  })
})
