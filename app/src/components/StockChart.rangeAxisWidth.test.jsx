// app/src/components/StockChart.rangeAxisWidth.test.jsx
//
// ⭐ (2026-12-29, the PC pair of the dates-and-ranges build 2: BC and ERNA) A RANGE BUTTON RIGHT AFTER A TICKER CLICK SHOWS ITS VIEW
// ONCE. The two presses drew the range asked, and about 50 ms later the plot was narrower and the view's left edge had moved
// 0.86%: three months of 5-minute volume need a longer label than the last day does, so the price axis widens, and the library
// laid the wider axis out a frame after the range (scripts/chartLibraryPatch.mjs "a wider price axis is laid out in the draw
// that widens it"). The REAL StockChart as /charts shows it (the axis fitted to its labels, volume in its own pane) on the
// REAL library members run; a frame here is one run of the page's animation frames.
// ⛔ PRESS THE BUTTON AS A MOUSE DOES. The pointer going down hands the chart the range's rows ahead of the click (StockChart
// prepareRangeOnPress), so the click only moves the view; a bare `.click()` hands them over itself, which makes the library work
// its labels out again, and the fault is not there.
//   X1 (red without the edit) a ticker click, its older rows drawn, then 3M pressed: the first painted frame of the range has the
//      axis and the view that are there 2 s later, and no frame between them differs
//   X2 the same with the older rows held but not drawn when the button goes down
//   X3 a bare click on rows held but not drawn (a keyboard's Enter)
//   X4 CONTROL volume no larger in the older rows: the axis never changes, one view as well
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'
import { installRecordingCanvas } from '../testing/stockChartLibraryTrace'
import { etUnix } from '../data/barStore/__fixtures__/seededSeries'

const S = vi.hoisted(() => ({ calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [], renders: 0 }))
vi.mock('lightweight-charts', async () => (await import('../testing/stockChartLibraryTrace')).recordingLibrary(S))
vi.mock('./chart/useNeighborFrames', async (orig) => {
  const real = await orig()
  return { ...real, useNeighborFrames: (o) => { S.renders += 1; return real.useNeighborFrames(o) } }   // (once per StockChart render)
})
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
const KEY = 'RB_5'
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))

/** `n` sessions of regular-hours 5-minute rows up to Fri 2026-11-13, oldest first. */
function sessions(n, then, now = 8000) {
  const dates = []
  for (let ms = Date.UTC(2026, 10, 13); dates.length < n; ms -= 86_400_000) {
    const wd = new Date(ms).getUTCDay()
    if (wd !== 0 && wd !== 6) dates.push(new Date(ms).toISOString().slice(0, 10))
  }
  const out = []
  let i = 0
  for (const d of dates.reverse()) for (let m = 570; m < 960; m += 5, i++) {
    const c = 80 + Math.sin(i / 17) * 6
    // (the newest sessions trade up to 9,000 shares a bar, the older ones up to `then`: 9.12K against 412.35K on the axis)
    out.push({ t: etUnix(d, m), o: c - 0.3, h: c + 0.9, l: c - 1.1, c, v: 1000 + ((i * 7919) % (i > n * 78 - 1200 ? now : then)) })
  }
  return out
}
const LOUD = sessions(170, 411_000)       // 13,260 rows
const QUIET = sessions(170, 4000, 4000)
let ALL = LOUD
const HELD = 14 * 78
let M, asks, windowRows, answerAfter, held, drawn

/** What the library shows now: how many bars across, how many empty slots left of its first row, and the time at the centre. */
function shown() {
  const ts = S.chart?.timeScale()
  const c = [...S.live.values()].filter((x) => x.kind === 'candle' && x.chart === S.chart).at(-1)
  const r = ts?.getVisibleLogicalRange()
  const rows = c?.s.data() || []
  if (!r || !rows.length) return null
  return { across: r.to - r.from, blank: Math.max(0, -r.from), rows: rows.length, mid: rows[Math.round((r.from + r.to) / 2)]?.time ?? null }
}
const button = (label) => screen.getByText(label)
const until = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return Date.now() - t0; await wait(15) } return null }
beforeEach(async () => {
  Object.assign(S, { calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [], renders: 0 })
  localStorage.clear()
  asks = []; windowRows = 9000; answerAfter = 120; held = ALL
  vi.stubGlobal('requestIdleCallback', (cb) => setTimeout(() => cb({ timeRemaining: () => 10, didTimeout: false }), 5))
  vi.stubGlobal('cancelIdleCallback', (h) => clearTimeout(h))
  vi.stubGlobal('fetch', vi.fn((url) => {
    const json = (body) => { const r = { ok: true, status: 200, headers: { get: () => null }, json: async () => body }; r.clone = () => r; return r }
    const u = String(url)
    const T = /\/api\/bars\/(RB|RC)\?tf=5(&|$)/.exec(u)?.[1]
    if (!T) return Promise.resolve(json({}))
    const to = /[?&]to=([^&]+)/.exec(u)?.[1]
    if (!to) return Promise.resolve(json({ ticker: T, tf: '5', bars: held.slice(-(T === 'RB' ? HELD : HELD - 78)), newest_bar_is_forming: false }))
    asks.push(T === 'RB' ? to : `${T} ${to}`)
    // the rows up to and including that day, `windowRows` of them (a window meets the rows held at its last day)
    const end = etUnix(to, 960)
    const body = { ticker: T, tf: '5', bars: held.filter((b) => b.t < end).slice(-windowRows) }
    return answerAfter == null ? new Promise(() => {}) : new Promise((r) => setTimeout(() => r(json(body)), answerAfter))
  }))
  M = await loadWithBarStore(true, async () => ({
    StockChart: (await import('./StockChart')).default,
    store: (await import('../data/barStore')).getBarStore(),
    fit: (await import('./chart/axisFitContext')).AxisFitContext,
  }))
  installRecordingCanvas()
  // (a frame counts once the library has drawn in it: a range applied in the press is read before it is drawn)
  const get = HTMLCanvasElement.prototype.getContext, ctx = get.call(null)
  drawn = 0
  const spy = new Proxy({}, { get: (_t, k) => { if (k === 'clearRect' || k === 'fillRect') drawn += 1; return ctx[k] }, set: (_t, k, v) => { ctx[k] = v; return true } })
  HTMLCanvasElement.prototype.getContext = () => spy
}, 90_000)
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

/** The chart shows RC, then RB is clicked: its first rows drawn, nothing older asked. */
async function clickTo() {
  const el = (sym) => <M.fit.Provider value><M.StockChart sym={sym} tf="5" backgroundWarm={false} forceExtendedHours={false} showRangeSelector showVolume volumeSeparatePane /></M.fit.Provider>
  const view = render(el('RC'))
  expect(await until(() => shown()?.rows > 0 && !!screen.queryByText('3M'), 20_000), 'the 5m chart is up, with its range bar').not.toBeNull()
  await wait(400)
  await act(async () => { view.rerender(el('RB')) })
  expect(await until(() => M.store.peek(KEY)?.bars?.length === HELD && shown()?.rows > 0, 5000), 'RB is up').not.toBeNull()
  await wait(400)
  expect(shown().across, 'NON-VACUITY: an ordinary view').toBeLessThan(700)
  expect([...S.live.values()].some((x) => x.kind === 'histogram' && x.chart === S.chart && x.s.data().length), 'NON-VACUITY: volume is drawn').toBe(true)
}
/** the older rows reach the store the chart draws from, as a window that landed (its bar at the seam included) */
const land = (rows = ALL) => M.store.registry.dispatch(KEY, { type: 'scroll-back', key: KEY, gen: M.store.registry.getSnapshot(KEY).gen, server: true,
  payload: { ticker: 'RB', tf: '5', bars: rows.slice(0, rows.length - HELD) } })
/** The axis and the view after every frame the library drew from the press on, for 2 s.
 *  ⛔ Never wrap a series' setData here: the render window takes a wrapped one for another's and steps aside. */
async function press3M(mouse) {
  const ts = S.chart.timeScale(), seen = []
  const now = () => { const r = ts.getVisibleLogicalRange(), n = shown().rows; return { axis: S.chart.priceScale('right').width(), left: Math.round((n - 1 - r.from) * 10) / 10, right: Math.round((r.to - n + 1) * 10) / 10 } }
  let live = true
  let at = 0
  const loop = () => { if (!live) return; if (drawn !== at) { at = drawn; seen.push(now()) } requestAnimationFrame(loop) }
  const was = globalThis.IS_REACT_ACT_ENVIRONMENT
  globalThis.IS_REACT_ACT_ENVIRONMENT = false
  try {
    if (mouse) { fireEvent.pointerDown(button('3M'), { button: 0, pointerType: 'mouse' }); await new Promise((r) => setTimeout(r, 100)) }
    at = drawn
    button('3M').click()
    requestAnimationFrame(loop)
    await new Promise((r) => setTimeout(r, 2000))
  } finally { live = false; globalThis.IS_REACT_ACT_ENVIRONMENT = was }
  const first = seen.findIndex((x) => x.left > 3000)
  return { painted: seen.slice(first), end: now(), first }
}
async function run({ rows, drawn = false, mouse = true }) {
  ALL = held = rows
  await clickTo()
  const before = S.chart.priceScale('right').width()
  const was = globalThis.IS_REACT_ACT_ENVIRONMENT
  globalThis.IS_REACT_ACT_ENVIRONMENT = false
  try { land(rows) } finally { globalThis.IS_REACT_ACT_ENVIRONMENT = was }
  if (drawn) await wait(1200)
  else expect(shown().across, 'NON-VACUITY: not drawn yet').toBeLessThan(700)
  return { before, ...(await press3M(mouse)) }
}
const kinds = (list) => [...new Set(list.map((x) => JSON.stringify(x)))].map((x) => JSON.parse(x))

describe('3M on a 5m chart right after a ticker click', () => {
  it.each([['X1 older rows drawn', true, true], ['X2 older rows held, not drawn', false, true], ['X3 a bare click', false, false]])('%s: one view, at the width the axis ends with', async (_n, drawn, mouse) => {
    const r = await run({ rows: LOUD, drawn, mouse })
    expect(r.first, 'the range was framed').toBeGreaterThanOrEqual(0)
    expect(r.end.axis, 'NON-VACUITY: three months of volume need a wider axis').toBeGreaterThan(r.before)
    expect(r.painted[0], `the first painted frame is the view 2 s later: ${JSON.stringify(kinds(r.painted))}, before ${r.before}`).toEqual(r.end)
    expect(kinds(r.painted), 'and no frame between them differs').toEqual([r.end])
  }, 90_000)

  it('X4 CONTROL volume no larger in the older rows: the axis never changes, one view', async () => {
    const r = await run({ rows: QUIET })
    expect(r.end.axis).toBe(r.before)
    expect(kinds(r.painted)).toEqual([r.end])
  }, 90_000)
})
