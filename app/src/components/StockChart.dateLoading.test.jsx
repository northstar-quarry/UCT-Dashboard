// app/src/components/StockChart.dateLoading.test.jsx
//
// ⭐ (2026-12-28, the PC scorecard: SNGX 1m at 6/28/2013) A DATE JUMP WHOSE BARS ARE STILL COMING SAYS SO, AND A QUICK ONE SHOWS THE CHART AND
// NOTHING ELSE. The chart it leaves stays on screen while the window is read (the date hold), and nothing showed that the
// press was heard until the loading cover, 1.2 s later. The REAL StockChart on the REAL bar store.
//   L1 the server answers `warming`: the note, then the loading cover instead of it, then the server's word ("no bars at this
//      date"), and no note
//   L2 the window's rows are in hand: the date is drawn, and no note was ever there
//   L3 the read is answered at 100 ms: no note at any time, then or later (red with the note in the press)
//   L4 the read is answered at 600 ms: the note from 200 ms until the bars paint, over the whole old chart; the candles go from
//      the old chart to the whole new one and are never anything else (red without the note)
//   L5 another date, or another timeframe, 150 ms after the press: the 200 ms start again (red without the key); another ticker: no
//      note of the press before it
//   L6 a timeframe press with NO date, held past 200 ms: no note (red with the note on any hold; review of #6681)
// L3 to L6 step the page's timers by hand (the wall clock and the store's own work stay real), so a slow machine cannot move them.
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'
import { installRecordingCanvas } from '../testing/stockChartLibraryTrace'
import { etUnix } from '../data/barStore/__fixtures__/seededSeries'

const S = vi.hoisted(() => ({ calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] }))
vi.mock('lightweight-charts', async () => (await import('../testing/stockChartLibraryTrace')).recordingLibrary(S))
vi.mock('../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
vi.mock('../utils/barsIDB', async (orig) => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }), useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

const clock = pinWallClock('2026-11-14T16:00:00Z')   // a Saturday: nothing forms
afterAll(() => clock.restore())
const DATE = '2013-06-28'
const realTimeout = globalThis.setTimeout.bind(globalThis)   // L3 to L5 replace the page's
const wait = (ms) => act(() => new Promise((r) => realTimeout(r, ms)))
const until = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await wait(20) } return false }
const session = (iso) => Array.from({ length: 390 }, (_, i) => ({ t: etUnix(iso, 570 + i), o: 10, h: 10.5, l: 9.5, c: 10 + (i % 5) * 0.1, v: 1000 + i }))
const TODAY = ['2026-11-11', '2026-11-12', '2026-11-13'].flatMap(session)
const THEN = ['2013-06-25', '2013-06-26', '2013-06-27', '2013-06-28'].flatMap(session)
const note = () => document.querySelector('[data-view-date-loading]')
const drawn = () => [...S.live.values()].filter((x) => x.kind === 'candle' && x.chart === S.chart).at(-1)?.s.data() || []
let M, windowAnswer, windowMs, asked, silentTf

async function chart() {
  Object.assign(S, { calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] })
  localStorage.clear()
  windowMs = 60; asked = []; silentTf = null
  vi.stubGlobal('requestIdleCallback', (cb) => setTimeout(() => cb({ timeRemaining: () => 10, didTimeout: false }), 5))
  vi.stubGlobal('cancelIdleCallback', (h) => clearTimeout(h))
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    const reply = (status, b, head = {}) => { const r = { ok: status < 400, status, headers: { get: (h) => head[h] ?? null }, json: async () => b }; r.clone = () => r; return r }
    const u = String(url)
    if (/\/api\/bars\/SNG\w\?(.*&)?to=/.test(u)) {
      asked.push(u)
      await new Promise((r) => setTimeout(r, windowMs))
      return windowAnswer(reply)
    }
    if (silentTf && u.includes('/api/bars/SNGX?') && u.includes(`tf=${silentTf}`)) { asked.push(u); return new Promise(() => {}) }   // (L6: never answered)
    if (/\/api\/bars\/SNGX\?tf=1(&|$)/.test(u)) return reply(200, { ticker: 'SNGX', tf: '1', bars: TODAY, newest_bar_is_forming: false })
    return reply(200, {})
  }))
  M = await loadWithBarStore(true, async () => ({ StockChart: (await import('./StockChart')).default, store: (await import('../data/barStore')).getBarStore(), vw: await import('./chart/viewWindow') }))
  installRecordingCanvas()
  const el = (more = {}) => <M.StockChart sym="SNGX" tf="1" backgroundWarm={false} forceExtendedHours={false} {...more} />
  const view = render(el())
  expect(await until(() => drawn().length > 0, 20_000), 'the chart is up').toBe(true)
  await wait(400)
  expect(note()).toBeNull()
  return { go: (more = {}) => act(async () => { view.rerender(el({ anchorDate: DATE, anchorWidth: 200, onAnchorRelease: () => {}, ...more })) }) }
}
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

const ROWS = (reply) => reply(200, { ticker: 'SNGX', tf: '1', bars: THEN, tail_status: 'verified' })
/** The page's timers by hand from here on: `to` moves them 10 ms at a time and calls `each` after every step. */
function handTimers() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  asked = []
  const h = { at: 0 }
  h.to = async (ms, each = () => {}) => {
    while (h.at < ms) { h.at += 10; await act(async () => { await vi.advanceTimersByTimeAsync(10) }); each() }
  }
  // the store's own work is real; what it leaves to a timer gets a step
  h.until = async (fn) => { for (let i = 0; i < 20; i++) { if (await until(fn, 1000)) return true; await h.to(h.at + 10) } return false }
  return h
}
/** Every note there was, at any time from now on. */
function watchNotes() {
  const seen = []
  const see = () => { const t = note()?.textContent; if (t && seen.at(-1) !== t) seen.push(t) }
  const o = new MutationObserver(see)
  o.observe(document.body, { childList: true, subtree: true, characterData: true })
  return { seen, stop: () => o.disconnect() }
}
/** How many bars each hand-over of candles held, from call `from` on. */
function candleSets(from = 0) {
  const ids = new Set(S.calls.filter((x) => x.m === 'add' && x.kind === 'candle').map((x) => x.id))
  return S.calls.slice(from).filter((x) => x.m === 'setData' && ids.has(x.id)).map((x) => x.rows.filter((r) => r[1] === 'c').length)
}

describe('a date whose bars are still coming', () => {
  it('L1 says so over the chart it leaves; then the loading cover; then the answer', async () => {
    let settled = false
    windowAnswer = (reply) => (settled ? reply(200, { ticker: 'SNGX', tf: '1', bars: [], no_data: true, reason: 'no_intraday_history' })
      : reply(503, { ticker: 'SNGX', tf: '1', bars: [], error: 'warming' }, { 'Retry-After': '3' }))
    const c = await chart()
    const before = drawn().length
    const w = watchNotes()
    await c.go()
    expect(note(), 'not in the press').toBeNull()
    expect(drawn().length, 'the chart it leaves stays').toBe(before)
    expect(await until(() => document.body.textContent.includes('Loading SNGX'), 5000), 'the loading cover').toBe(true)
    expect(w.seen, 'the note before it').toEqual(['Loading 1m history to 6/28/2013…'])
    expect(note(), 'one of the two, never both').toBeNull()
    settled = true
    expect(await until(() => /No 1m bars for SNGX at this date/.test(document.body.textContent), 8000), 'the answer').toBe(true)
    expect(note()).toBeNull()
    w.stop()
  }, 60_000)

  it('L2 the rows are in hand: the date is drawn and no note was ever there', async () => {
    windowAnswer = ROWS
    const c = await chart()
    const key = `SNGX_1@to=${M.vw.viewWindowOfDate(DATE, '1').to}`
    await act(async () => { await M.store.ensure(key, { depth: 1000 }) })
    expect(M.store.peek(key)?.bars?.length, 'NON-VACUITY: in hand').toBe(THEN.length)
    const w = watchNotes()
    await c.go()
    expect(await until(() => drawn().length === THEN.length, 3000), 'the date is drawn').toBe(true)
    await wait(400)
    w.stop()
    expect(w.seen).toEqual([])
  }, 60_000)

  it('L3 answered at 100 ms: the date is drawn and no note was ever there', async () => {
    windowAnswer = ROWS
    const c = await chart()
    const before = drawn().length
    const h = handTimers(); windowMs = 100
    const w = watchNotes()
    await c.go()
    expect(await h.until(() => asked.length > 0), 'NON-VACUITY: the window is asked for').toBe(true)
    await h.to(90)
    expect(drawn().length, 'NON-VACUITY: not in hand yet').toBe(before)
    await h.to(100)
    expect(await h.until(() => drawn().length === THEN.length), 'the date is drawn').toBe(true)
    expect(h.at, 'NON-VACUITY: drawn before the note is due').toBeLessThan(200)
    await h.to(800)
    w.stop()
    expect(w.seen).toEqual([])
  }, 60_000)

  it('L4 answered at 600 ms: the note from 200 ms until the bars paint, and never a partial chart', async () => {
    windowAnswer = ROWS
    const c = await chart()
    const before = drawn().length
    const old = candleSets().at(-1)
    const h = handTimers(); windowMs = 600
    const from = S.calls.length
    await c.go()
    expect(await h.until(() => asked.length > 0), 'NON-VACUITY: the window is asked for').toBe(true)
    await h.to(190, () => expect(note(), `at ${h.at} ms`).toBeNull())
    await h.to(590, () => {
      expect(note()?.textContent, `at ${h.at} ms`).toBe('Loading 1m history to 6/28/2013…')
      expect(note().getAttribute('role')).toBe('status')
      expect(drawn().length, `the whole old chart at ${h.at} ms`).toBe(before)
    })
    expect(await h.until(() => drawn().length === THEN.length), 'the date is drawn').toBe(true)
    expect(note(), 'gone with the paint').toBeNull()
    await h.to(h.at + 600)
    expect(note()).toBeNull()
    const sets = candleSets(from)
    expect(sets, 'NON-VACUITY: the new candles were handed over').toContain(THEN.length)
    expect(sets.filter((n) => n !== old && n !== THEN.length), 'the old chart or the whole new one').toEqual([])
  }, 60_000)

  it.each([
    ['another date', { anchorDate: '2014-06-27' }, 'Loading 1m history to 6/27/2014…'],
    ['another timeframe', { tf: '5' }, 'Loading 5m history to 6/28/2013…'],
    ['another ticker', { sym: 'SNGY' }, null],
  ])('L5 %s 150 ms after the press: the 200 ms start again', async (_what, more, text) => {
    windowAnswer = ROWS
    const c = await chart()
    const h = handTimers(); windowMs = 60_000   // no answer in this test
    const w = watchNotes()
    await c.go()
    expect(await h.until(() => asked.length > 0), 'NON-VACUITY: the window is asked for').toBe(true)
    await h.to(150)
    await c.go(more)
    await h.to(340)
    expect(w.seen, 'nothing yet').toEqual([])
    await h.to(350)
    w.stop()
    expect(w.seen).toEqual(text ? [text] : [])
  }, 60_000)

  it('L6 a timeframe press with no date, held past 200 ms: the old chart stays and no note is ever there', async () => {
    windowAnswer = ROWS
    const c = await chart()
    const before = drawn().length
    const h = handTimers(); silentTf = '5'
    const w = watchNotes()
    await c.go({ tf: '5', anchorDate: null, anchorWidth: null, onAnchorRelease: undefined })
    expect(await h.until(() => asked.length > 0), 'NON-VACUITY: the 5m bars are asked for').toBe(true)
    await h.to(1000)
    expect(drawn().length, 'NON-VACUITY: held: the old chart is still whole').toBe(before)
    expect(document.body.textContent, 'NON-VACUITY: held: with no hold the loading cover comes at 150 ms').not.toContain('Loading SNGX')
    await h.to(1400)
    expect(document.body.textContent, 'the hold had its loading cover at 1.2 s').toContain('Loading SNGX')
    w.stop()
    expect(w.seen).toEqual([])
  }, 60_000)
})
