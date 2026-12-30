// ⭐⭐ (2026-12-30, the open, the live page in new browsers: AMZN's picture 264 ms after Enter, CRWD's 175, MSTR's 108, MSFT's 68, a
// name without any copy 2) THE OLDER ROWS OF A NAME WHOSE COPY HERE IS SHORT LEAVE WITH THE LETTER THAT TELLS IT. A new browser holds
// about 300 newest rows of the busy names (the intraday pack), and a regular-hours view draws 600. That copy is behind the clock, so
// the guess (prefetch.tailAhead, lane 'guess') asked its tail, and only that: the list of its older pieces was left to the
// candidate pool, whose own read of the copy comes first (45 to 370 ms), and nothing joined them before Enter.
// Real store, facade, history feed and lake source; `fetch` (testing/fakeBarsServer, `lakeOf`) and the piece decoder stand in.
//   O1 (red first) the list and the pieces a frame draws leave beside the tail and join behind it: Enter paints from memory, at once
//   O2 (red first) what the pool, the typed warm and Enter ask afterwards is that same reading: nothing new is asked
//   O3 CONTROL a copy that covers the view, one whose older history is all held, another lane, switched off: the tail alone, as before
//   O4 (red first) a newer likeliest name: the older one's piece is given up and nothing of it joins
//   O5 a tail that fails joins nothing; Enter reads for itself
//   O6 (red first) a chart in extended hours the same, at its own rows
//   O7 (red first) the rows the VIEW draws are counted, not the copy's
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { installFakeBarsServer, OPEN } from './testing/fakeBarsServer'
import { createBarStore } from './index'
import { createPrefetch } from './prefetch'
import { createHistoryFeed } from './historyFeed'
import { createHistorySource } from '../historyLake/source'
import { etMidnightEpoch } from '../historyLake/adjust'
import { COVER_ROWS } from './coverRows'
import { __resetPressureForTests } from './serverPressure'
import { idbPutMonotonic } from '../../utils/barsIDB'
import { LIVE_SOON_KEY, __resetLiveSoonForTests } from './liveSoonSwitch'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
vi.mock('../../lib/tickerUniverse', async (original) => ({ ...(await original()), isKnownTicker: (s) => /^H[A-Z]{2}X$/.test(s) }))

const NOW = (OPEN + 32 * 60 + 20) * 1000           // Tue 2026-11-10 10:02:20 ET, mid-session
const STEP = { 5: 300, 15: 900 }
let db, hadScheduler
beforeAll(() => { db = installFakeIndexedDB() })
beforeEach(() => {
  db._clear(); vi.useFakeTimers(); vi.setSystemTime(NOW)
  localStorage.setItem('barspack.version', 'test'); localStorage.setItem('uct.barsHistory.enabled', '0')
  localStorage.removeItem(LIVE_SOON_KEY); __resetLiveSoonForTests(); __resetPressureForTests()
  // (the lake's `nextTask` on the fake clock)
  hadScheduler = Object.getOwnPropertyDescriptor(globalThis, 'scheduler')
  Object.defineProperty(globalThis, 'scheduler', { configurable: true, value: { yield: () => new Promise((resolve) => setTimeout(resolve, 0)) } })
})
const servers = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.drain()
  if (hadScheduler) Object.defineProperty(globalThis, 'scheduler', hadScheduler); else delete globalThis.scheduler
  vi.useRealTimers()
  for (const k of ['barspack.version', 'uct.barsHistory.enabled', LIVE_SOON_KEY]) localStorage.removeItem(k)
  __resetLiveSoonForTests()
})

/** The newest `n` weekdays before Tue 2026-11-10, oldest first: their 04:00-20:00 ET rows, at the fake server's own prices. */
function rowsBefore(tf, n) {
  const days = [], d = new Date('2026-11-09T12:00:00Z')
  while (days.length < n) { const wd = d.getUTCDay(); if (wd && wd !== 6) days.unshift(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() - 1) }
  const step = STEP[tf]
  return days.flatMap((iso) => { const t0 = etMidnightEpoch(iso) + 4 * 3600; return Array.from({ length: 57600 / step }, (_, i) => ({ t: t0 + i * step, o: 10, h: 11, l: 9, c: 10.5, v: 100 })) })
}
/** The lake at the edge: `per` sessions a piece, eight pieces a series; each request answers `ms` after it was asked. */
function lakeOf({ ms = 40, per = 21, pieces = 8 } = {}) {
  const calls = [], held = new Map()
  const seriesOf = (tf) => {
    const all = rowsBefore(tf, per * pieces), n = all.length / pieces, out = {}
    for (let i = 0; i < pieces; i++) {
      const rows = all.slice(i * n, (i + 1) * n)
      held.set(`${tf}/P${i}`, rows)
      out[`P${i}`] = { bars: rows.length, bytes: 8, crc: 1000 + i, off: i * 8, first: rows[0].t, last: rows[rows.length - 1].t }
    }
    return out
  }
  const series = { 5: seriesOf(5), 15: seriesOf(15) }
  const fetch = (url, init = {}) => new Promise((resolve, reject) => {
    const call = { url: String(url), signal: init.signal || null }
    calls.push(call)
    init.signal?.addEventListener?.('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e) })
    setTimeout(() => {
      const index = /\/v1\/index\/s-([A-Z]+)\.json$/.exec(call.url)
      if (index) return resolve(new Response(JSON.stringify({ symbol: index[1], series, splits: [] }), { status: 200 }))
      const [, tf, sym, period, crc] = /\/v1\/(\d+)\/s-([A-Z]+)\/(P\d+)\.ubh\?c=(\d+)/.exec(call.url)
      resolve(new Response(new Uint8Array(8), { status: 200, headers: { 'X-Ubh-Header': JSON.stringify({ symbol: sym, series: tf, period, crc: Number(crc) }) } }))
    }, ms)
  })
  const decoder = {
    warm() {},
    decode(json) {
      const header = JSON.parse(json), rows = held.get(`${header.series}/${header.period}`)
      const col = (k) => Float64Array.from(rows, (b) => b[k])
      return { header, t: col('t'), o: col('o'), h: col('h'), l: col('l'), c: col('c'), v: col('v'), n: new Float64Array(rows.length) }
    },
  }
  /** What was asked of `sym`, each thing once (a piece read again is answered by the browser's cache): 'list', '5/P7'... */
  const asked = (sym) => [...new Set(calls.filter((c) => c.url.includes(`/s-${sym}`)).map((c) => (/index/.test(c.url) ? 'list' : c.url.replace(/^.*\/v1\/(\d+)\/.*\/(P\d+)\.ubh.*$/, '$1/$2'))))]
  return { fetch, decoder, calls, asked, last: `P${pieces - 1}` }
}

let nth = 0
const nm = () => `H${String.fromCharCode(65 + Math.floor(nth / 26) % 26)}${String.fromCharCode(65 + nth++ % 26)}X`
function boot({ lake = lakeOf(), server = {}, extended = false } = {}) {
  const srv = installFakeBarsServer(server)
  servers.push(srv)
  const history = createHistoryFeed({ source: createHistorySource({ fetch: lake.fetch, decoder: lake.decoder }) })
  const store = createBarStore({ stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), pushEnabled: () => true, history, device: null, isHidden: () => false, onVisible: () => () => {}, idle: (fn) => fn() })
  const pf = createPrefetch({ store, tickerMeta: () => {}, quoteAhead: () => {}, extended: () => extended, visible: () => true })
  const run = async (ms) => { for (let i = 0; i < ms; i += 10) { await vi.advanceTimersByTimeAsync(10); await srv.flush(10) } }
  const until = async (is, ms = 1000) => { for (let i = 0; i < ms && !is(); i += 10) await run(10) }
  const bars = (sym) => srv.calls.filter((c) => c.url.startsWith('/api/bars/') && c.q.sym === sym).map((c) => c.q.tf)
  const lane = (l) => ({ showExtended: extended, lane: l })
  /** The rows its view draws (a regular-hours one: the regular session's). */
  const drawn = (sym, tf) => pf.heldRows(sym, tf, { showExtended: extended, upTo: 100000 })
  const held = (sym, tf) => store.peek(pf.keyFor(sym, tf, { showExtended: extended }))
  /** The pack's copy: the newest `n` rows of last night, every timeframe of `tfs`. (Its write takes turns, on the fake clock.) */
  const copy = async (sym, n = 300, tfs = ['5', '15']) => {
    let left = tfs.length
    for (const tf of tfs) idbPutMonotonic(sym, tf, rowsBefore(Number(tf), 8).slice(-n)).then(() => { left-- })
    for (let i = 0; i < 500 && left; i++) await vi.advanceTimersByTimeAsync(1)
    expect(left, 'NON-VACUITY: written').toBe(0)
  }
  /** Enter: is the chart ready in the key's own turn, with no time gone by? */
  const enter = async (sym, tf) => { let got = 'waits'; pf.prepareForDisplay(sym, tf, { need: COVER_ROWS, showExtended: extended }).then((x) => { got = x }); await vi.advanceTimersByTimeAsync(0); return got }
  return { srv, store, pf, run, until, bars, lane, drawn, held, copy, enter, lake }
}
const TFS = ['5', '15']
/** What the two charts' frames draw: a regular-hours view's 600 rows are about 1,700 of the day's, one piece at 5m, two at 15m. */
const FRAME = ['15/P6', '15/P7', '5/P7', 'list']

describe('the older rows of a likely name whose copy here is short', () => {
  it('O1 (red first) the list and the pieces a frame draws leave beside the tail and join behind it: Enter paints from memory', async () => {
    const w = boot(), A = nm()
    await w.copy(A)
    for (const tf of TFS) w.pf.tailAhead(A, tf, w.lane('guess'))
    await w.run(30)
    expect(w.bars(A).sort()).toEqual(['15', '5'])
    expect(w.drawn(A, '5'), 'NON-VACUITY: its copy is held, and short of the view').toBeGreaterThan(50)
    expect(w.drawn(A, '5')).toBeLessThan(COVER_ROWS)
    expect(w.lake.asked(A), 'the list, beside the tails').toEqual(['list'])
    await w.run(100)
    expect(w.lake.asked(A).sort(), 'then the newest pieces its frame draws, none older').toEqual(FRAME)
    const n = w.held(A, '5').bars.length
    expect(n, 'nothing joins before the tail is in').toBeLessThanOrEqual(300)
    await w.srv.drain(); await w.run(120)
    for (const tf of TFS) {
      expect(w.held(A, tf), tf).toMatchObject({ restSeen: true, error: null })
      expect(w.drawn(A, tf), tf).toBeGreaterThanOrEqual(COVER_ROWS)
    }
    const asked = [w.srv.calls.length, w.lake.calls.length]
    for (const tf of TFS) expect(await w.enter(A, tf), tf).toBe('current')
    expect([w.srv.calls.length, w.lake.calls.length], 'and Enter asks nothing').toEqual(asked)
  })

  it('O2 (red first) what the pool, the typed warm and Enter ask afterwards is that same reading: nothing new is asked', async () => {
    const w = boot(), [A, B] = [nm(), nm()]
    for (const s of [A, B]) await w.copy(s)
    for (const tf of TFS) w.pf.tailAhead(A, tf, w.lane('guess'))                       // the letter, in the page's own order
    w.pf.warmTypedCandidates([A, B], '5', { showExtended: false })
    await w.run(20)
    expect(w.lake.asked(A), 'NON-VACUITY').toEqual(['list'])
    await w.run(180); await w.srv.drain(); await w.run(60)
    const first = w.lake.asked(A).sort()
    expect(first).toEqual(FRAME)
    for (const tf of TFS) w.pf.tailAhead(A, tf, w.lane('typed'))                       // the last letter
    w.pf.warmTypedCandidates([A], '5', { showExtended: false })
    w.pf.warmTypedSymbol(A, '5', { alsoTfs: TFS, showExtended: false })
    await w.run(150)
    for (const tf of TFS) expect(await w.enter(A, tf), tf).toBe('current')
    await w.srv.drain(); await w.run(200)
    expect(w.lake.asked(A).sort()).toEqual(first)
    expect(w.bars(A).sort(), 'one tail a chart').toEqual(['15', '5'])
  })

  it('O3 CONTROL a copy that covers the view, one whose older history is all held, another lane, switched off: the tail alone, as before', async () => {
    const w = boot(), [LONG, WHOLE, TYPED, HOVER, NONE, OFF] = Array.from({ length: 6 }, nm)
    await w.copy(LONG, 1536, ['5'])                                                     // (eight days: 624 rows of the regular session)
    for (const s of [WHOLE, TYPED, HOVER, NONE, OFF]) await w.copy(s, 300, ['5'])
    w.pf.tailAhead(LONG, '5', w.lane('guess')); await w.run(200)
    expect(w.drawn(LONG, '5'), 'NON-VACUITY').toBeGreaterThanOrEqual(COVER_ROWS)
    const due = w.store.lakePending
    w.store.lakePending = (k) => (k.startsWith(WHOLE) ? false : due(k))
    w.pf.tailAhead(WHOLE, '5', w.lane('guess')); await w.run(200)
    w.pf.tailAhead(TYPED, '5', w.lane('typed')); await w.run(200)
    w.pf.tailAhead(HOVER, '5', w.lane('hover')); await w.run(200)
    w.pf.tailAhead(NONE, '5', { showExtended: false }); await w.run(200)
    for (const s of [LONG, WHOLE, TYPED, HOVER, NONE]) expect([w.bars(s), w.lake.asked(s)], s).toEqual([['5'], []])
    localStorage.setItem(LIVE_SOON_KEY, '0'); __resetLiveSoonForTests()
    const off = boot()
    off.pf.tailAhead(OFF, '5', off.lane('guess')); await off.run(200)
    expect([off.bars(OFF), off.lake.asked(OFF)]).toEqual([[], []])
  })

  it('O4 (red first) a newer likeliest name: the older one\'s piece is given up and nothing of it joins', async () => {
    const w = boot(), [A, B, C] = [nm(), nm(), nm()]
    for (const s of [A, B, C]) await w.copy(s, 300, ['5'])
    const pieceOf = (s) => w.lake.calls.find((c) => c.url.includes(`/s-${s}/`))
    w.pf.tailAhead(A, '5', w.lane('guess')); await w.until(() => pieceOf(A), 200)
    const piece = pieceOf(A)
    expect([!!piece, piece?.signal?.aborted], 'NON-VACUITY: its piece is on the way').toEqual([true, false])
    w.pf.tailAhead(B, '5', w.lane('guess')); await w.until(() => w.lake.asked(B).length, 200)
    expect(piece.signal.aborted).toBe(true)
    w.pf.tailAhead(C, '5', w.lane('guess')); await w.run(200)                          // (B's list was not in yet: no piece of it at all)
    expect(w.lake.asked(B)).toEqual(['list'])
    await w.srv.drain(); await w.run(200)
    expect([A, B].map((s) => w.held(s, '5')?.bars.length ?? 0)).toEqual([300, 300])
    expect(w.drawn(C, '5')).toBeGreaterThanOrEqual(COVER_ROWS)
  })

  it('O5 a tail that fails joins nothing; Enter reads for itself', async () => {
    let mode = 'fail'
    const w = boot({ server: { modeFor: () => mode } }), A = nm()
    await w.copy(A, 300, ['5'])
    const joins = vi.spyOn(w.store, 'lakeSeed')
    let answer = null
    w.pf.tailAhead(A, '5', w.lane('guess')).then((x) => { answer = x })
    for (let i = 0; i < 200 && answer == null; i++) { await w.run(50); await w.srv.drain() }
    expect([answer, w.bars(A).length > 0]).toEqual([false, true])
    expect(joins).not.toHaveBeenCalled()
    mode = 'ok'
    let got = null
    w.pf.prepareForDisplay(A, '5', { need: COVER_ROWS, showExtended: false }).then((x) => { got = x })
    for (let i = 0; i < 40 && !got; i++) { await w.run(20); await w.srv.drain() }
    expect(got).toBe('current')
    expect(w.drawn(A, '5')).toBeGreaterThanOrEqual(COVER_ROWS)
  })

  it('O6 (red first) a chart in extended hours the same, at its own rows', async () => {
    const w = boot({ extended: true }), A = nm()
    await w.copy(A, 300, ['5'])
    w.pf.tailAhead(A, '5', w.lane('guess')); await w.run(100)
    expect(w.drawn(A, '5'), 'NON-VACUITY: short').toBeLessThan(COVER_ROWS)
    await w.srv.drain(); await w.run(120)
    expect(w.lake.asked(A)).toEqual(['list', `5/${w.lake.last}`])
    expect(w.drawn(A, '5')).toBeGreaterThanOrEqual(COVER_ROWS)
    expect(await w.enter(A, '5')).toBe('current')
  })

  it('O7 (red first) the rows the VIEW draws are counted: 1,000 of the day\'s are some 400 of a regular-hours view\'s, and cover an extended one', async () => {
    const w = boot(), A = nm()
    await w.copy(A, 1000, ['5'])
    w.pf.tailAhead(A, '5', w.lane('guess')); await w.run(200)
    expect(w.held(A, '5').bars.length, 'NON-VACUITY').toBeGreaterThanOrEqual(1000)
    expect(w.lake.asked(A)).toEqual(['list', `5/${w.lake.last}`])
    const x = boot({ extended: true }), B = nm()
    await x.copy(B, 1000, ['5'])
    x.pf.tailAhead(B, '5', x.lane('guess')); await x.run(200)
    expect([x.bars(B), x.lake.asked(B)]).toEqual([['5'], []])
  })
})
