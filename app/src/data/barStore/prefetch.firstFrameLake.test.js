// ⭐⭐ (2026-12-04, production, real Chrome: a watchlist + 5m + 60m board, never-seen rows clicked 120-320 ms apart, still
// made 38-46 /api/hist requests a click after #3918) THE FIRST FRAME READS ONLY THE LAKE PIECES IT DRAWS.
// A cold 5m regular-hours view draws 600 rows and its first tail page holds 468 of them, so the switch's prepare loads
// the lake, and that load was the WHOLE depth (20,000 bars: every quarter back to it, 5 pieces of a mid name, 15 of a
// thin one), asked at once, for a symbol the member was passing through. It now reads the newest pieces that hold the
// rows the frame draws (`_frameBars`); the rest of the depth is the shown chart's, once the member stays (#3918).
// The whole stack below the chart is real here (prefetch, store, network, historyFeed, the lake source); only `fetch`
// and the piece decoder are stand-ins, so a piece REQUEST is what is counted.
//   F1 (red first) a cold 5m regular-hours prepare asks 1 piece, not 5 (a thin name: 2, not 15), and its index once
//   F2 the first frame is whole: the prepare reports only once the rows cover the view (never a staged paint)
//   F3 (red first) a pass-through of N cold symbols: N pieces in all, none older than the newest
//   F4 a stay still gets the full depth: the shown chart reads the rest after SHOWN_DEPTH_QUIET_MS
//   F5 scroll-back is unchanged: a scroll during the wait reads its older window at once
//   F6 a name whose regular session is thinner than the bound assumed: the whole depth is read after all, BEFORE the
//      report (the first frame is never short for the bound)
//   F7 a young listing (the lake holds less than the bound): one read settles it, nothing is asked twice
//   F8 CONTROL a caller naming no need loads the whole depth at once, as before
//   F9 (red first) a row the pointer rests on (prefetchBarOnIntent, 5m): the pieces its view draws, not the depth
//   F10 a chart painted short of its view asks for itself (lakeForView): the pieces its view draws; need 0 the depth
//   F11 ...and the whole depth after them when they leave the view short
//   F12 the frame's pieces fail: the whole depth is not asked on top
//   F13 (2026-12-10) a typed ticker's linked chart: the pieces its view draws, primed and joined; the whole depth once that
//      chart is shown and the member stays
//   F14 ...and Enter during that load waits for nothing more
//   F15 (2026-12-10) the typed chart's OWN key: the same (a regular-hours 5m answer is short of its view): one piece, the
//      whole depth after the stay; a thin name's Enter waits for its two pieces, never for fifteen
//   the store's bounded load (network.lakeSeed `bars`)
//     B1 (red first) a bounded load leaves the depth DUE (lakePending), a whole load settles it
//     B2 a caller that wants the whole depth while a bounded load is in flight gets the whole depth, after it
// All prices are synthetic.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { installFakeBarsServer, OPEN } from './testing/fakeBarsServer'
import { etMidnightEpoch } from '../historyLake/adjust'
import { isRthBar } from '../../components/chart/barTime'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const NOW = (OPEN + 32 * 60 + 20) * 1000          // Tue 2026-11-10 10:02:20 ET: the fake server answers 7 5m rows
let fakeDb
let hadScheduler
beforeAll(() => { fakeDb = installFakeIndexedDB() })
beforeEach(() => {
  fakeDb._clear()
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  localStorage.setItem('barspack.version', 'test')   // the daily pack is held
  // the lake's `nextTask` on the fake clock: a later TASK, never a microtask (network.passThrough.test.js)
  hadScheduler = Object.getOwnPropertyDescriptor(globalThis, 'scheduler')
  Object.defineProperty(globalThis, 'scheduler', { configurable: true, value: { yield: () => new Promise((resolve) => setTimeout(resolve, 0)) } })
})
afterEach(() => {
  if (hadScheduler) Object.defineProperty(globalThis, 'scheduler', hadScheduler); else delete globalThis.scheduler
  vi.useRealTimers(); localStorage.removeItem('barspack.version')
})

/** The last `n` weekdays ending Tue 2026-11-10, oldest first (ISO dates). */
function weekdays(n) {
  const out = []
  const d = new Date('2026-11-10T12:00:00Z')
  while (out.length < n) { const wd = d.getUTCDay(); if (wd !== 0 && wd !== 6) out.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() - 1) }
  return out.reverse()
}
/** 5m rows of one extended session (04:00-20:00 ET, 192 buckets), the fake server's own prices (a shared bar proves the
 *  basis). `rthEvery`: keep one regular-session bucket in that many (a name thin in the regular session). */
function sessionRows(iso, { rthEvery = 1 } = {}) {
  const out = []
  const t0 = etMidnightEpoch(iso) + 4 * 3600
  for (let k = 0; k < 192; k++) {
    const t = t0 + k * 300
    if (t * 1000 > NOW) break                       // (today: nothing from the future)
    if (rthEvery > 1 && isRthBar(t) && k % rthEvery) continue
    out.push({ t, o: 10, h: 11, l: 9, c: 10.5, v: 100 })
  }
  return out
}
/**
 * A lake of `sessions` sessions cut into pieces of `per` sessions each (the lake's 5m piece is a quarter: 21 sessions of
 * 192 buckets, 4,032 bars, stand in for a mid name's quarter; 7 sessions, 1,344 bars, for a thin name's).
 * `calls`: every request the page made ({ url, method, signal }); `ms`: each answers that long after it was asked.
 */
function lake({ sessions = 168, per = 21, ms = 30, rthEvery = 1 } = {}) {
  const days = weekdays(sessions)
  const pieces = []                                 // oldest first
  for (let i = days.length; i > 0; i -= per) pieces.unshift(days.slice(Math.max(0, i - per), i).flatMap((d) => sessionRows(d, { rthEvery })))
  const rowsOf = new Map()
  const indexFor = (sym) => {
    const series = {}
    pieces.forEach((rows, i) => {
      const period = `P${String(i).padStart(3, '0')}`
      rowsOf.set(period, rows)
      series[period] = { bars: rows.length, bytes: 8, crc: 1000 + i, off: i * 8, first: rows[0].t, last: rows[rows.length - 1].t }
    })
    return { symbol: sym, series: { '5': series }, splits: [] }
  }
  const calls = []
  const fetch = (url, init = {}) => new Promise((resolve, reject) => {
    calls.push({ url: String(url), method: init.method || 'GET', signal: init.signal || null })
    init.signal?.addEventListener?.('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e) })
    setTimeout(() => {
      const index = /\/v1\/index\/s-([A-Z]+)\.json$/.exec(String(url))
      if (index) return resolve(new Response(JSON.stringify(indexFor(index[1])), { status: 200 }))
      const piece = /\/v1\/5\/([^/]+)\/(P\d+)\.ubh\?c=(\d+)/.exec(String(url))
      if (!piece) return resolve(new Response('{}', { status: 404 }))
      const header = { symbol: decodeURIComponent(piece[1]).replace(/^s-/, ''), series: '5', period: piece[2], crc: Number(piece[3]) }
      resolve(new Response(new Uint8Array(8), { status: 200, headers: { 'X-Ubh-Header': JSON.stringify(header) } }))
    }, ms)
  })
  const decoder = {
    warm() {},
    decode(headerJson) {
      const header = JSON.parse(headerJson)
      const rows = rowsOf.get(header.period) || []
      const col = (k) => Float64Array.from(rows, (b) => b[k])
      return { header, t: col('t'), o: col('o'), h: col('h'), l: col('l'), c: col('c'), v: col('v'), n: new Float64Array(rows.length) }
    },
  }
  const pieceCalls = (sym = null) => calls.filter((c) => /\.ubh\?/.test(c.url) && (!sym || c.url.includes(`/s-${sym}/`)))
  const periods = (sym = null) => [...new Set(pieceCalls(sym).map((c) => /\/(P\d+)\.ubh/.exec(c.url)[1]))].sort()
  const newest = `P${String(pieces.length - 1).padStart(3, '0')}`
  return { fetch, decoder, calls, pieceCalls, periods, newest, pieces, total: pieces.reduce((n, p) => n + p.length, 0),
    indexCalls: (sym) => calls.filter((c) => c.url.endsWith(`/v1/index/s-${sym}.json`)) }
}

async function boot(lk) {
  vi.resetModules()
  const server = installFakeBarsServer()
  const { createBarStore } = await import('./index')
  const pfm = await import('./prefetch')
  const net = await import('./network')
  const { createHistoryFeed } = await import('./historyFeed')
  const { createHistorySource } = await import('../historyLake/source')
  const { keyOf } = await import('./types')
  const { lakeTargetBars } = await import('../../utils/historyPrepend')
  const history = createHistoryFeed({ source: createHistorySource({ fetch: lk.fetch, decoder: lk.decoder }) })
  const store = createBarStore({
    stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(),
    isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn(), history,
  })
  const pf = pfm.createPrefetch({ store, tickerMeta: () => {} })
  return { server, store, pf, pfm, net, lake: lk, k: (sym, tf = '5') => keyOf({ sym, tf }), target: lakeTargetBars('5') }
}
const settled = (p) => { let v = 'PENDING'; p.then((x) => { v = x }, () => { v = 'REJECTED' }); return () => v }
/** One cold switch onto `sym` at 5m regular hours, the default view (600 rows): its answer at ~40 ms, then `ms` more. */
async function prepare(w, sym, { need = 600, signal = null, ms = 400 } = {}) {
  const state = settled(w.pf.prepareForDisplay(sym, '5', { need, ...(signal ? { signal } : {}) }))
  await vi.advanceTimersByTimeAsync(40)
  await w.server.drain()
  await vi.advanceTimersByTimeAsync(ms)
  return state
}
const rthRows = (w, sym) => w.pf.heldRows(sym, '5', { upTo: 100000 })
/** The member's click: the page's press clock (lib/pressClock) is what the shown chart's depth waits on. */
const click = () => window.dispatchEvent(new Event('pointerdown'))
/** A chart's own ask for the rows its view draws (lakeForView), run to its settle. */
async function view(w, need) {
  const state = settled(w.pf.lakeForView(w.k('COLD'), { showExtended: false, need }))
  await vi.advanceTimersByTimeAsync(3000)
  expect(state(), 'the ask never settled').not.toBe('PENDING')
}
/** A key holding its server answer (the list's warm, a prepare before). */
async function answered(w, sym) {
  const key = w.k(sym)
  w.pf.prefetch([key], { priority: 'urgent' })
  await vi.advanceTimersByTimeAsync(40); await w.server.drain(); await vi.advanceTimersByTimeAsync(20)
  return key
}
/** CONTROL: the rows a key holds after ONE whole-depth load on its answer (what a stay must end with). */
async function wholeRows(opts) {
  const w = await boot(lake(opts))
  const key = await answered(w, 'COLD')
  w.store.lakeSeed(key, { awaited: true })
  await vi.advanceTimersByTimeAsync(1000)
  return w.store.peek(key).bars.length
}

/** A ticker typed on a daily chart linked to a 5m one, `ms` after its last letter (its answers in). */
async function typeIt(w, sym, ms = 1500) {
  w.pf.warmTypedSymbol(sym, 'D', { alsoTfs: ['5'] })
  await vi.advanceTimersByTimeAsync(60)
  await w.server.drain()
  await vi.advanceTimersByTimeAsync(ms / 2)
  await w.server.drain()
  await vi.advanceTimersByTimeAsync(ms / 2)
}

describe('the first frame reads only the lake pieces it draws', () => {
  it('F13 a typed ticker\'s linked chart: the pieces its view draws; the whole depth once it is shown and the member stays', async () => {
    const want = await wholeRows()
    const w = await boot(lake())
    await typeIt(w, 'COLD')
    expect(w.store.peek(w.k('COLD')).restSeen, 'NON-VACUITY: the linked chart was answered').toBe(true)
    // (asked twice, primed then read: the second from the browser's cache)
    expect(w.lake.periods('COLD'), 'a typed ticker read lake pieces no frame draws').toEqual([w.lake.newest])
    expect(rthRows(w, 'COLD'), 'what it read does not cover the view').toBeGreaterThanOrEqual(600)
    expect(w.pf.lakePending('COLD', '5'), 'the frame\'s pieces marked the depth done').toBe(true)
    click()
    const off = w.store.subscribe(w.k('COLD'), () => {})      // Enter: the chart shows it, and the member stays
    await vi.advanceTimersByTimeAsync(w.net.SHOWN_DEPTH_QUIET_MS + 3500)
    expect(w.lake.periods('COLD').length, 'the shown chart never read the rest').toBe(5)
    expect(w.store.peek(w.k('COLD')).bars.length).toBe(want)
    off()
  })

  it('F15 the typed chart\'s own key: the pieces its view draws; the whole depth once it is shown and the member stays', async () => {
    const want = await wholeRows()
    const w = await boot(lake())
    w.pf.warmTypedCandidates(['COLD'], '5')
    w.pf.warmTypedSymbol('COLD', '5', { alsoTfs: [] })
    await vi.advanceTimersByTimeAsync(100); await w.server.drain(); await vi.advanceTimersByTimeAsync(1500)
    expect(w.store.peek(w.k('COLD')).restSeen, 'NON-VACUITY: it was answered').toBe(true)
    expect(w.lake.periods('COLD'), 'a typed ticker read lake pieces its frame does not draw').toEqual([w.lake.newest])
    const rows = w.store.peek(w.k('COLD')).bars.length
    expect(rthRows(w, 'COLD')).toBeGreaterThanOrEqual(600)
    click()
    const state = await prepare(w, 'COLD')                    // Enter
    expect(state()).toBe('current')
    expect(w.store.peek(w.k('COLD')).bars.length - rows, 'Enter read more than its frame').toBeLessThanOrEqual(1)
    const off = w.store.subscribe(w.k('COLD'), () => {})
    await vi.advanceTimersByTimeAsync(w.net.SHOWN_DEPTH_QUIET_MS + 3500)
    expect(w.lake.periods('COLD').length, 'the shown chart never read the rest').toBe(5)
    expect(w.store.peek(w.k('COLD')).bars.length).toBe(want)
    off()
  })

  it('F15 a thin name, Enter 155 ms after its last letter: two pieces, never fifteen', async () => {
    const w = await boot(lake({ per: 7, ms: 80 }))
    w.pf.warmTypedSymbol('COLD', '5', { alsoTfs: [] })
    await vi.advanceTimersByTimeAsync(100); await w.server.drain(); await vi.advanceTimersByTimeAsync(55)
    const t0 = Date.now()
    let done = null
    w.pf.prepareForDisplay('COLD', '5', { need: 600 }).then(() => { done = Date.now() - t0 })
    for (let i = 0; i < 80 && done == null; i++) { await vi.advanceTimersByTimeAsync(10); await w.server.drain() }
    expect(rthRows(w, 'COLD'), 'never short').toBeGreaterThanOrEqual(600)
    expect(w.lake.periods('COLD').length).toBe(2)
    expect(done, `reported ${done} ms after Enter`).toBeLessThanOrEqual(200)
  })

  it('F14 Enter while that load is in flight waits for nothing more', async () => {
    const w = await boot(lake({ ms: 300 }))
    w.pf.warmTypedSymbol('COLD', 'D', { alsoTfs: ['5'] })
    await vi.advanceTimersByTimeAsync(60)
    await w.server.drain()
    await vi.advanceTimersByTimeAsync(350)                    // the index is in, its piece on the way
    await w.server.drain()
    expect(w.lake.pieceCalls('COLD').length).toBe(1)
    const state = settled(w.pf.prepareForDisplay('COLD', '5', { need: 600 }))
    await vi.advanceTimersByTimeAsync(40)
    await w.server.drain()
    await vi.advanceTimersByTimeAsync(400)
    expect(state()).toBe('current')
    expect(rthRows(w, 'COLD')).toBeGreaterThanOrEqual(600)
    await vi.advanceTimersByTimeAsync(3000)
    expect(w.lake.periods('COLD'), 'the switch read more than its frame').toEqual([w.lake.newest])
  })

  it('F1 a cold 5m regular-hours prepare asks 1 piece, not 5 (a thin name: 2, not 15), and its index once', async () => {
    const mid = await boot(lake())
    const state = await prepare(mid, 'COLD')
    expect(state()).toBe('current')
    expect(mid.lake.pieces.length, 'NON-VACUITY: the whole depth is 5 of these pieces').toBe(8)
    expect(Math.ceil(mid.target / 4032), 'NON-VACUITY: the whole depth is 5 of these pieces').toBe(5)
    expect(mid.lake.pieceCalls('COLD').length, 'a cold 5m switch asked more lake pieces than its frame draws').toBe(1)
    expect(mid.lake.periods('COLD')).toEqual([mid.lake.newest])
    expect(mid.lake.indexCalls('COLD').length).toBe(1)

    const thin = await boot(lake({ per: 7 }))
    const state2 = await prepare(thin, 'COLD')
    expect(state2()).toBe('current')
    expect(Math.ceil(thin.target / 1344), 'NON-VACUITY: the whole depth is 15 of these pieces').toBe(15)
    expect(thin.lake.pieceCalls('COLD').length, 'a thin name\'s cold 5m switch asked more pieces than its frame draws').toBe(2)
  })

  it('F2 the first frame is whole: the prepare reports only once the rows cover the view', async () => {
    const w = await boot(lake({ ms: 120 }))
    const state = settled(w.pf.prepareForDisplay('COLD', '5', { need: 600 }))
    await vi.advanceTimersByTimeAsync(40)
    await w.server.drain()
    await vi.advanceTimersByTimeAsync(60)
    expect(rthRows(w, 'COLD'), 'NON-VACUITY: the answer alone is short of the view').toBeLessThan(600)
    expect(state(), 'the prepare reported a frame short of its view (a staged paint)').toBe('PENDING')
    await vi.advanceTimersByTimeAsync(400)
    expect(state()).toBe('current')
    expect(rthRows(w, 'COLD'), 'the first frame is short of the rows its view draws').toBeGreaterThanOrEqual(600)
    // one join: the rows the frame draws arrived in ONE step, with the newest bar the answer brought
    const bars = w.store.peek(w.k('COLD')).bars
    expect(bars[bars.length - 1].t).toBeGreaterThanOrEqual(OPEN)
  })

  it('F3 a pass-through of N cold symbols: N pieces in all, none older than the newest', async () => {
    const w = await boot(lake())
    const SYMS = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF']
    let prev = null
    for (const sym of SYMS) {
      prev?.abort()                                   // the member moves on: the switch before is left
      prev = new AbortController()
      await prepare(w, sym, { signal: prev.signal, ms: 110 })   // ~150 ms a symbol
    }
    prev.abort()
    await vi.advanceTimersByTimeAsync(5000)
    expect(w.lake.pieceCalls().length, 'symbols the member passed through read lake depth no frame drew').toBe(SYMS.length)
    expect(w.lake.periods(), 'a pass-through read a piece older than the newest').toEqual([w.lake.newest])
    expect(w.lake.calls.filter((c) => c.url.includes('/v1/index/')).length).toBe(SYMS.length)
  })

  it('F4 a stay still gets the full depth: the shown chart reads the rest after SHOWN_DEPTH_QUIET_MS', async () => {
    const want = await wholeRows()
    const w = await boot(lake())
    click()
    await prepare(w, 'COLD')
    const key = w.k('COLD')
    expect(w.lake.pieceCalls('COLD').length).toBe(1)
    expect(w.pf.lakePending('COLD', '5'), 'the bounded first read marked the depth done: the stay would never read it').toBe(true)
    const off = w.store.subscribe(key, () => {})      // the chart commits and shows the key
    await vi.advanceTimersByTimeAsync(w.net.SHOWN_DEPTH_QUIET_MS - 600)   // (the prepare took ~440 ms of the wait)
    expect(w.lake.pieceCalls('COLD').length, 'the depth was read before the member had stayed').toBe(1)
    await vi.advanceTimersByTimeAsync(3500)
    expect(w.lake.periods('COLD').length, 'the member stayed and the whole depth was never read').toBe(5)
    expect(want, 'NON-VACUITY: the whole depth is far past the frame').toBeGreaterThan(15000)
    expect(w.store.peek(key).bars.length, 'the whole depth did not join').toBe(want)
    expect(w.pf.lakePending('COLD', '5')).toBe(false)
    off()
  })

  it('F5 scroll-back is unchanged: a scroll during the wait reads its older window at once', async () => {
    const run = async (need) => {
      const w = await boot(lake())
      click()
      await prepare(w, 'COLD', { need, ms: 150 })
      const key = w.k('COLD')
      const off = w.store.subscribe(key, () => {})
      await vi.advanceTimersByTimeAsync(50)
      await w.server.drain()                          // (the shown chart's own tail request: a scroll queues behind it)
      await vi.advanceTimersByTimeAsync(20)
      const before = w.store.peek(key).bars.length
      const asked = w.lake.pieceCalls('COLD').length
      const res = settled(w.store.scrollBack(key))    // the member scrolled back
      await vi.advanceTimersByTimeAsync(300)
      const out = { res: res(), added: w.store.peek(key).bars.length - before, asked: w.lake.pieceCalls('COLD').length - asked }
      off()
      return out
    }
    const { LAKE_WINDOW_BARS } = await import('../../utils/historyPrepend')
    const got = await run(600)
    expect(got.res?.ok, 'a scroll-back after a bounded first read did not land at once').toBe(true)
    expect(got.asked, 'a scroll-back after a bounded first read asked no older piece').toBeGreaterThan(0)
    expect(got.added, 'a scroll-back after a bounded first read is not one lake window').toBeGreaterThanOrEqual(LAKE_WINDOW_BARS)
    expect(got.res.added).toBe(got.added)
  })

  it('F6 a regular session thinner than the bound assumed: the whole depth is read after all, before the report', async () => {
    const w = await boot(lake({ rthEvery: 4 }))        // one regular-session bucket in four: ~20 regular rows a session
    const state = await prepare(w, 'COLD', { ms: 600 })
    expect(w.lake.periods('COLD').length, 'NON-VACUITY: the bounded read left the view short, and more was read').toBeGreaterThan(1)
    expect(state()).toBe('current')
    expect(rthRows(w, 'COLD'), 'the first frame was reported short of its view while the lake held the rows').toBeGreaterThanOrEqual(600)
  })

  it('F7 a young listing (the lake holds less than the bound): one read settles it, nothing is asked twice', async () => {
    const w = await boot(lake({ sessions: 3, per: 21 }))
    const state = await prepare(w, 'COLD', { ms: 700 })
    expect(state()).toBe('current')
    expect(rthRows(w, 'COLD'), 'NON-VACUITY: the listing is short of the view').toBeLessThan(600)
    expect(w.lake.pieceCalls('COLD').length, 'a young listing\'s only piece was asked more than once').toBe(1)
    expect(w.pf.lakePending('COLD', '5'), 'a lake read whole still reads as due: the switch would hold for nothing').toBe(false)
  })

  it('F8 CONTROL a caller naming no need loads the whole depth at once, as before', async () => {
    const w = await boot(lake())
    const state = await prepare(w, 'COLD', { need: 0 })
    expect(state()).toBe('current')
    expect(w.lake.periods('COLD').length).toBe(5)
    expect(w.pf.lakePending('COLD', '5')).toBe(false)
  })

  it('F9 a row the pointer rests on (5m): the pieces its view draws, not the depth', async () => {
    const w = await boot(lake())
    w.pf.prefetchBarOnIntent('COLD', '5')
    await vi.advanceTimersByTimeAsync(130)
    for (let i = 0; i < 10; i++) { await w.server.flush(60); await vi.advanceTimersByTimeAsync(20) }
    await w.server.drain()
    await vi.advanceTimersByTimeAsync(3000)
    expect(w.store.peek(w.k('COLD'))?.restSeen, 'NON-VACUITY: the row\'s own page was asked and answered').toBe(true)
    expect(w.lake.periods('COLD'), 'a row the pointer crossed read the whole depth').toEqual([w.lake.newest])
    expect(rthRows(w, 'COLD'), 'the row the pointer rests on is not ready for its click').toBeGreaterThanOrEqual(600)
  })

  it('F10 a chart painted short of its view (lakeForView): the pieces that view draws; need 0: the whole depth', async () => {
    const w = await boot(lake())
    await answered(w, 'COLD')                                 // (the chart painted its page: short of the view)
    await view(w, 600)
    expect(w.lake.periods('COLD'), 'a short first paint read the whole depth').toEqual([w.lake.newest])
    expect(rthRows(w, 'COLD')).toBeGreaterThanOrEqual(600)
    expect(w.pf.lakePending('COLD', '5'), 'the depth past the view is still due').toBe(true)
    await view(w, 0)
    expect(w.lake.periods('COLD').length, 'CONTROL: no need named reads the whole depth').toBe(5)
  })

  it('F10b (review of #4672) the same ask from a hidden chart (the next row\'s): no chart waits on its pieces', async () => {
    const of = async (o) => {
      const lk = lake()
      const real = lk.fetch
      const pr = []
      lk.fetch = (url, init) => { if (/\.ubh\?/.test(url)) pr.push(init?.priority); return real(url, init) }
      const w = await boot(lk)
      await answered(w, 'COLD')
      w.pf.lakeForView(w.k('COLD'), { showExtended: false, need: 600, ...o })
      await vi.advanceTimersByTimeAsync(3000)
      return pr
    }
    expect(await of({ ahead: true })).toEqual(['low'])
    expect(await of({}), 'CONTROL: the chart in front').toEqual(['high'])
  })

  it('F11 a view thinner than the bound assumed: lakeForView reads the whole depth after its pieces', async () => {
    const w = await boot(lake({ rthEvery: 4 }))
    await answered(w, 'COLD')
    await view(w, 600)
    expect(w.lake.periods('COLD').length, 'the view stayed short: the depth was never asked').toBeGreaterThan(2)
    expect(rthRows(w, 'COLD')).toBeGreaterThanOrEqual(600)
  })

  it('F12 the pieces of the frame FAIL: the whole depth is not asked on top (the chart says unavailable at once)', async () => {
    const lk = lake()
    const real = lk.fetch
    const fail = true
    lk.fetch = (url, init) => (fail && /\.ubh\?/.test(url) ? Promise.reject(new Error('lake down')) : real(url, init))
    const w = await boot(lk)
    await answered(w, 'COLD')
    const asks = []
    const seed = w.store.lakeSeed
    w.store.lakeSeed = (key, opts) => { asks.push(opts?.bars ?? 0); return seed(key, opts) }
    await view(w, 600)
    expect(asks.length, 'NON-VACUITY: the frame was asked').toBe(1)
    expect(asks[0]).toBeGreaterThan(0)
    expect(w.pf.lakeUnavailable('COLD', '5')).toBe(true)
  })
})

describe('the store\'s bounded lake load (lakeSeed `bars`)', () => {
  it('B1 a bounded load leaves the depth due; a whole load settles it', async () => {
    const w = await boot(lake())
    const key = await answered(w, 'COLD')
    const r = settled(w.store.lakeSeed(key, { awaited: true, bars: 1700 }))
    await vi.advanceTimersByTimeAsync(200)
    expect(r(), 'NON-VACUITY: the bounded load joined rows').toBe('join')
    expect(w.lake.periods('COLD')).toEqual([w.lake.newest])
    expect(w.store.lakePending(key), 'a bounded load settled the depth: the rest would never be read').toBe(true)
    const r2 = settled(w.store.lakeSeed(key, { awaited: true }))
    await vi.advanceTimersByTimeAsync(300)
    expect(r2()).toBe('join')
    expect(w.lake.periods('COLD').length).toBe(5)
    expect(w.store.lakePending(key)).toBe(false)
  })

  it('B2 a caller that wants the whole depth while a bounded load is in flight gets the whole depth, after it', async () => {
    const want = await wholeRows({ ms: 100 })
    const w = await boot(lake({ ms: 100 }))
    const key = await answered(w, 'COLD')
    const bounded = settled(w.store.lakeSeed(key, { awaited: true, bars: 1700 }))
    await vi.advanceTimersByTimeAsync(20)
    const whole = settled(w.store.lakeSeed(key, { awaited: true }))   // (the neighbour hold's deepen, a subscribe)
    await vi.advanceTimersByTimeAsync(1500)
    expect(bounded()).toBe('join')
    expect(whole(), 'the whole-depth caller was answered by the bounded load').toBe('join')
    expect(w.store.peek(key).bars.length, 'a caller that asked the whole depth was left with the bounded rows').toBe(want)
    expect(w.store.lakePending(key)).toBe(false)
  })
})
