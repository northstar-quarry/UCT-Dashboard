// (2026-12-31, useBarSnapshotBars swapFlushTakes) THE REAL CHART, SHOWN BY A SWAP AFTER THE SERVER HAS ANSWERED: ITS FIRST FRAME HAS THE
// LIVE PRICE. The setup is StockChart.answeredSwap.test.jsx's: the REAL StockChart, library and bar store. The hidden chart drew the first
// answer; then the server's next answer landed (the newest candle as of the last closed minute) and the stream's candle went on.
//   SP1 (red before) when the call that shows the layer returns, the newest candle, its volume and the averages' newest points are the live ones
//       (the next trade draws that very picture), the older rows were not set again and the view stands. The catch-up after the paint moves
//       nothing but the averages' newest points: a full redraw takes those from the server's candle until the next trade, on every chart
//   SP2 CONTROL the live candle's switch off: the older price until the catch-up; and from there on the same picture as with it
// All prices are synthetic.
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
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
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

const clock = pinWallClock('2026-12-04T20:57:30Z')   // Friday 15:57:30 ET: the 15:55 candle is forming
afterAll(() => clock.restore())
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
const DATES = []
for (let ms = Date.UTC(2026, 11, 4); DATES.length < 14; ms -= 86_400_000) {
  const d = new Date(ms), iso = d.toISOString().slice(0, 10)
  if (d.getUTCDay() % 6 && !['2026-11-26', '2026-11-27'].includes(iso)) DATES.unshift(iso)
}
const ROWS = Object.freeze(DATES.flatMap((d) => Array.from({ length: 78 }, (_, k) => {
  const t = etUnix(d, 570 + k * 5), i = Math.floor(t / 300) % 100_000, c = 40 + Math.sin(i / 17) * 4 + (i % 13) * 0.07
  return Object.freeze({ t, o: +(c - 0.3).toFixed(4), h: +(c + 0.9).toFixed(4), l: +(c - 1.1).toFixed(4), c: +c.toFixed(4), v: 1000 + ((i * 7919) % 90000) })
})))
const CLOSED = ROWS.slice(0, -1), LAST = ROWS.at(-1)
const PLAIN = Object.freeze({ indicatorInstances: [] })
const noop = () => {}

async function load(off) {
  cleanup()
  Object.assign(S, { calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] })
  vi.stubGlobal('requestIdleCallback', (cb) => setTimeout(() => cb({ timeRemaining: () => 10, didTimeout: false }), 5))
  vi.stubGlobal('cancelIdleCallback', (h) => clearTimeout(h))
  vi.stubGlobal('fetch', vi.fn((url) => {
    if (/\/api\/bars/.test(String(url))) return new Promise(() => {})
    const r = { ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => ({}) }
    return Promise.resolve(r)
  }))
  localStorage.clear()
  if (off) localStorage.setItem('uct.liveSoon', '0')
  const M = await loadWithBarStore(true, async () => ({
    StockChart: (await import('./StockChart')).default,
    store: (await import('../data/barStore/index')).getBarStore(),
    ACTION: (await import('../data/barStore/types')).ACTION,
    chartKeyFor: (await import('./chart/useBarSnapshotBars')).chartKeyFor,
    vis: await import('./chart/boardVisibility'),
    LayerPaintContext: (await import('./chart/layerPaint')).LayerPaintContext,
    db: await import('./chart/doubleBuffer'),
    barsNowFor: (await import('./chart/useDoubleBuffer')).barsNowFor,
  }))
  expect(M.__barStore, 'NON-VACUITY: the chart reads the bar store').toBe(true)
  M.rec = installRecordingCanvas()
  M.keyOf = (sym) => M.chartKeyFor({ sym, resolvedTf: '5', showExtended: false, replayCutoff: null, hasOverride: false })
  M.send = (sym, action) => { const key = M.keyOf(sym); M.store.registry.dispatch(key, { key, gen: M.store.registry.getSnapshot(key).gen, ...action }) }
  /** The server's answer number `n`: the closed rows, and the forming candle as of the minute it is sure of. */
  M.answer = (sym, n, { c, v }) => M.send(sym, { type: M.ACTION.REST_FULL, payload: {
    ticker: sym, sym, tf: '5', contract: 1, grid: 'session', session: 'rth', cache_key: `b1:${sym}:5:session`, series_rev: n, history_rev: 7,
    tail_status: 'verified', verified_through: LAST.t + n * 60, bars: CLOSED.map((b) => ({ ...b })), developing: { ...LAST, c, v, rev: Date.now() - 10_000 + n } } })
  return M
}
const series = (kind) => [...S.live.values()].find((x) => x.chart === S.chart && x.kind === kind)?.s.data() || []
async function settle(pred, what) {
  const t0 = performance.now()
  while (!pred()) { if (performance.now() - t0 > 25_000) throw new Error(`never: ${what} (candles ${series('candle').length}, library calls ${S.calls.length})`); await wait(20) }
  let n = S.calls.length
  for (let quiet = 0; quiet < 4;) { await wait(50); if (S.calls.length === n) quiet += 1; else { n = S.calls.length; quiet = 0 } }
}

/** The hidden chart draws the first answer; the second one lands, and the stream's candle; the double buffer shows it. Input stays
 *  recent, so the catch-up waits as it does behind a member's click. */
async function press(off = false) {
  const M = await load(off), OLD = { c: LAST.c, v: LAST.v }, LIVE = { h: +(LAST.h + 0.8).toFixed(4), c: +(LAST.c + 1.3).toFixed(4), v: LAST.v + 5000 }
  for (const sym of ['OLD', 'SYN']) { M.store.registry.acquire(M.keyOf(sym)); M.answer(sym, 1, OLD) }
  const reports = [], vis = M.vis.createBoardVisibility({ layer: true, current: true })
  vis.state = 'hidden'
  const board = (sym) => (
    <M.LayerPaintContext.Provider value={(r) => reports.push(r)}>
      <M.vis.BoardVisibilityContext.Provider value={vis}>
        <M.StockChart sym={sym} tf="5" backgroundWarm={false} forceExtendedHours={false} settingsOverride={PLAIN} onSettingsPersist={noop} />
      </M.vis.BoardVisibilityContext.Provider>
    </M.LayerPaintContext.Provider>
  )
  const view = render(board('OLD'))
  await settle(() => reports.at(-1)?.sym === 'OLD' && series('candle').length > 0, 'the hidden layer drew another symbol')
  view.rerender(board('SYN'))
  await settle(() => reports.at(-1)?.sym === 'SYN' && series('candle').length > 0, 'the hidden layer drew its symbol and reported')
  const report = reports.at(-1), pressing = setInterval(() => M.vis.noteBoardInput(), 20)
  M.vis.noteBoardInput()
  await act(async () => {
    M.answer('SYN', 2, { c: +(LAST.c + 0.4).toFixed(4), v: LAST.v + 900 })
    M.send('SYN', { type: M.ACTION.PUSH_BAR, event: { sym: 'SYN', bar: { ...LAST, t: LAST.t * 1000, ...LIVE }, rev: Date.now() } })
    await Promise.resolve(); await Promise.resolve()
  })
  const last = () => { const k = series('candle').at(-1); return { high: k.high, close: k.close, volume: series('histogram').at(-1)?.value } }
  expect(last(), 'NON-VACUITY: hidden, it still shows the first answer').toEqual({ high: LAST.h, close: OLD.c, volume: OLD.v })
  expect(M.store.getSnapshot(M.keyOf('SYN')).developing, 'NON-VACUITY: the page holds the live candle').toMatchObject(LIVE)
  const d = M.db.flipDecision({ sym: 'SYN', tf: '5', ext: false, settings: 1, need: 600 }, { ...report, settings: 1 }, M.barsNowFor, () => 'ok')
  expect(d, 'NON-VACUITY: the press swaps, on the rows but for the newest').toMatchObject({ flip: true, tail: true })
  const range = () => S.chart.timeScale().getVisibleLogicalRange(), was = range(), calls = S.calls.length
  let shown = null
  act(() => {
    vis.showsCurrent = 'tail'; try { vis.flip('visible') } finally { vis.showsCurrent = false }
    shown = { ...last(), set: S.calls.slice(calls).filter((x) => x.m === 'setData').length, view: range() }
  })
  const atSwap = M.rec.drawingOf(S.chart), rows = series('candle').length
  clearInterval(pressing)
  await settle(() => reports.at(-1).bars !== report.bars, 'the catch-up')
  const after = M.rec.drawingOf(S.chart), end = { ...last(), rows: series('candle').length }
  await act(async () => { M.send('SYN', { type: M.ACTION.PUSH_BAR, event: { sym: 'SYN', bar: { ...LAST, t: LAST.t * 1000, ...LIVE, v: LIVE.v + 1 }, rev: Date.now() + 1 } }) })
  await settle(() => last().volume === LIVE.v + 1, 'the next trade')
  return { OLD, LIVE, shown, was, atSwap, after, rows, end, next: M.rec.drawingOf(S.chart) }
}
/** The canvas calls in which two drawings differ, as [was, is]. */
const moved = (a, b) => { expect(b).toHaveLength(a.length); return a.flatMap((x, i) => (x === b[i] ? [] : [[x, b[i]]])) }
const lines = (m) => m.filter(([x]) => x.startsWith('lineTo('))

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear() })
beforeAll(async () => { await load() }, 60_000)   // (the cold import)

describe('a swap to a chart that drew an older answer, the stream having gone on since', () => {
  let first = null
  it('SP1 (red before) the live candle is there when the layer is shown, and nothing moves after it', async () => {
    const r = await press()
    expect(r.shown, 'the first frame').toEqual({ high: r.LIVE.h, close: r.LIVE.c, volume: r.LIVE.v, set: 0, view: r.was })
    expect(r.end, 'the catch-up').toEqual({ high: r.LIVE.h, close: r.LIVE.c, volume: r.LIVE.v, rows: r.rows })
    expect(r.atSwap.length, 'NON-VACUITY: the recorder saw a chart').toBeGreaterThan(1000)
    const m = moved(r.atSwap, r.after)
    expect(m, 'the picture moved after the swap').toEqual(lines(m))
    expect(new Set(m.flat().map((x) => x.split(',')[0])).size, 'the averages, at one place: the newest candle').toBe(1)
    expect(lines(moved(r.after, r.next)).length, 'NON-VACUITY: the next trade moves them').toBe(m.length)
    expect(lines(moved(r.atSwap, r.next)), '...to where they were at the swap').toEqual([])
    first = r
  }, 90_000)

  it('SP2 CONTROL switched off: the older price, until the catch-up', async () => {
    const r = await press(true)
    expect(r.shown).toMatchObject({ close: r.OLD.c, volume: r.OLD.v, set: 0 })
    expect(r.end).toMatchObject({ close: r.LIVE.c, volume: r.LIVE.v })
    expect(moved(r.atSwap, r.after).length, 'NON-VACUITY: the drawing says so').toBeGreaterThan(lines(moved(r.atSwap, r.after)).length)
    expect([r.after, r.next], 'the same picture as with it, from the catch-up on').toEqual([first.after, first.next])
  }, 90_000)
})
