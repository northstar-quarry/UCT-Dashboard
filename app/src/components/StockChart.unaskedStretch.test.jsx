// ⛔ (2026-12-31) THE HOUR NOBODY ASKED FOR LANDS UNDER A DRAWN CHART (data/barStore/reducer `unaskedFrom`): a one-minute chart shows
// yesterday's saved candles to 10:00, then the first answer's from 11:00 on; a second later the hour between lands in the MIDDLE of
// the rows. The REAL StockChart, the real library (every canvas call of a full redraw recorded, both axes included), the real bar
// store. Synthetic prices.
//   V1 regular hours, the hour left of the view: nothing drawn moves, nor a word of the chart's own text
//   V2 extended hours: the same, with the hour left of the rows the library is handed (chart/windowedChart) and with every row handed
//   V3 a view wide enough to show the seam: every candle from the answer on stays on its pixel, the older ones make room to the left
//   V4 CONTROL the harness sees a move: an average that reads across the seam was wrong before, and is put right
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'
import { isRthBar } from './chart/barTime'
import { RENDER_WINDOW_OFF_KEY } from './chart/windowedChart'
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

// a Saturday: every session is closed, nothing forms
const clock = pinWallClock('2026-12-05T16:00:00Z')
afterAll(() => clock.restore())
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
const price = (t, i) => { const c = 40 + Math.sin(i / 17) * 4 + (i % 13) * 0.07; return Object.freeze({ t, o: +(c - 0.3).toFixed(4), h: +(c + 0.9).toFixed(4), l: +(c - 1.1).toFixed(4), c: +c.toFixed(4), v: 1000 + ((i * 7919) % 90000) }) }
/** Every minute of 04:00 to 20:00, four trading days. */
const MINUTES = Object.freeze(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'].flatMap((d) => Array.from({ length: 960 }, (_, k) => etUnix(d, 240 + k))).map(price))
const SEAM = [etUnix('2026-12-03', 600), etUnix('2026-12-03', 660)]                       // Thursday 10:00 to 11:00
const HOLED = MINUTES.filter((b) => b.t < SEAM[0] || b.t >= SEAM[1])
const averages = (...periods) => Object.freeze({ overlays: periods.map((period) => ({ enabled: true, type: 'SMA', period })), indicatorInstances: [], volume: { hvcEnabled: false } })
const noop = () => {}

async function load(ext) {
  cleanup()
  Object.assign(S, { calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] })
  vi.stubGlobal('requestIdleCallback', (cb) => setTimeout(() => cb({ timeRemaining: () => 10, didTimeout: false }), 5))
  vi.stubGlobal('cancelIdleCallback', (h) => clearTimeout(h))
  vi.stubGlobal('fetch', vi.fn((url) => (/\/api\/bars/.test(String(url)) ? new Promise(() => {})
    : Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => ({}) }))))
  localStorage.clear()
  const M = await loadWithBarStore(true, async () => ({
    StockChart: (await import('./StockChart')).default,
    store: (await import('../data/barStore/index')).getBarStore(),
    ACTION: (await import('../data/barStore/types')).ACTION,
    chartKeyFor: (await import('./chart/useBarSnapshotBars')).chartKeyFor,
  }))
  expect(M.__barStore, 'NON-VACUITY: the chart reads the bar store').toBe(true)
  M.rec = installRecordingCanvas()
  M.key = M.chartKeyFor({ sym: 'SYN', resolvedTf: '1', showExtended: ext, replayCutoff: null, hasOverride: false })
  return M
}
const candles = () => [...S.live.values()].find((x) => x.chart === S.chart && x.kind === 'candle')?.s.data() || []
async function settle(pred, what) {
  const t0 = performance.now()
  while (!pred()) { if (performance.now() - t0 > 25_000) throw new Error(`never: ${what} (candles ${candles().length}, library calls ${S.calls.length})`); await wait(20) }
  let n = S.calls.length
  for (let quiet = 0; quiet < 4;) { await wait(50); if (S.calls.length === n) quiet += 1; else { n = S.calls.length; quiet = 0 } }
}
/** the chart's own text, the clock of the running bar left out */
const words = (view) => view.container.textContent.replace(/\d+(:\d\d)+/g, '')
/** The calls that differ by more than `px` of a pixel (or in anything but a number), and the largest difference of all.
 *  (An exponential average forgets an old bar to 6e-6 of it, never wholly: historyLookback SETTLE_LN.) */
function moved(a, b, px = 0.002) {
  let most = a.length === b.length ? 0 : Infinity
  const out = []
  a.forEach((c, i) => {
    if (c === b[i] || b[i] === undefined) return
    const num = /-?\d+(?:\.\d+)?/g, x = c.match(num) || [], y = b[i].match(num) || []
    const d = c.replace(num, '#') === b[i].replace(num, '#') ? Math.max(...x.map((v, k) => Math.abs(v - y[k]))) : Infinity
    most = Math.max(most, d)
    if (d > px) out.push(`${i}: ${c} -> ${b[i]}`)
  })
  return { most, calls: out.slice(0, 6).join(' | ') }
}
const labels = (calls) => calls.filter((c) => c.startsWith('fillText('))

/** The chart as drawn over the seam, `range` bars wide, and as drawn once the hour has landed. */
async function lands(ext, range, settings, windowed = false) {
  const M = await load(ext)
  localStorage.setItem(RENDER_WINDOW_OFF_KEY, windowed ? '0' : '1')
  const drawn = (rows) => (ext ? rows : rows.filter((b) => isRthBar(b.t)))
  const view = render(<M.StockChart sym="SYN" tf="1" backgroundWarm={false} forceExtendedHours={ext} settingsOverride={settings} onSettingsPersist={noop} />)
  const stamp = { ticker: 'SYN', sym: 'SYN', tf: '1', contract: 1, grid: 'eth-clock', cache_key: 'b1:SYN:1:eth-clock', history_rev: 1, tail_status: 'verified', verified_through: MINUTES.at(-1).t + 60, complete_through: MINUTES.at(-1).t + 60 }
  const land = (type, rows, more) => act(() => { M.store.registry.dispatch(M.key, { type, key: M.key, gen: M.store.registry.getSnapshot(M.key).gen, payload: { ...stamp, bars: rows.map((b) => ({ ...b })), ...more } }) })
  land(M.ACTION.REST_FULL, HOLED, { series_rev: 1 })
  await settle(() => (windowed ? candles().length > 1000 : candles().length === drawn(HOLED).length), 'the chart over the seam')
  expect(candles().length < drawn(HOLED).length, 'NON-VACUITY: a window of the rows, or all of them').toBe(windowed)
  const ts = S.chart.timeScale(), n = candles().length                 // (the library counts from its own first row)
  act(() => ts.setVisibleLogicalRange({ from: n - range, to: n + 6 }))
  await settle(() => true, 'the view')
  const since = drawn(HOLED).filter((b) => b.t >= SEAM[1]).length, before = candles().at(-since - 1)?.time
  const look = () => ({ canvas: M.rec.drawingOf(S.chart), text: words(view), x: windowed ? [] : candles().slice(-since).map((c) => ts.timeToCoordinate(c.time)), left: windowed ? null : ts.timeToCoordinate(before), span: ts.getVisibleLogicalRange() })
  const at = look()
  land(M.ACTION.REST_DELTA, MINUTES.filter((b) => b.t >= SEAM[0] - 60), { series_rev: 2, since: SEAM[0] - 60 })
  expect(M.store.registry.getSnapshot(M.key).bars.length, 'NON-VACUITY: the hour is held').toBe(MINUTES.length)
  await settle(() => windowed || candles().length === drawn(MINUTES).length, 'the hour landed')
  const after = look()
  expect(after.span.to - after.span.from, 'the same width').toBeCloseTo(at.span.to - at.span.from, 3)
  if (!windowed) expect(at.x.length, 'NON-VACUITY: a day of candles from the answer on').toBeGreaterThan(600)
  return { at, after }
}
/** (a level line that starts left of the canvas starts further left once 60 candles joined in front: nothing in view of it differs) */
const inView = (calls) => calls.map((c, i) => {
  const a = /^moveTo\((-\d[\d.]*),(-?[\d.]+)\)$/.exec(c), b = a && /^lineTo\((-?[\d.]+),(-?[\d.]+)\)$/.exec(calls[i + 1] || '')
  return b && a[2] === b[2] ? `moveTo(left of the canvas,${a[2]})` : c
})
const still = ({ at, after }) => {
  expect(at.canvas.length, 'NON-VACUITY: the recorder saw a chart').toBeGreaterThan(1000)
  const m = moved(inView(at.canvas), inView(after.canvas))
  expect(m.calls, `the picture moved when the hour landed (by up to ${m.most} px)`).toBe('')
  expect(after.canvas.length).toBe(at.canvas.length)
  expect(after.text, 'a word on the chart changed').toBe(at.text)
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear() })
beforeAll(async () => { await load(true) }, 60_000)   // (the cold import)

describe('the hour between a saved copy and the first answer lands under a drawn chart', () => {
  it('V1 regular hours, the default width', async () => still(await lands(false, 390, averages(5, 10, 20, 50))), 60_000)
  it.each([true, false])('V2 extended hours, a window of the rows: %s', async (windowed) => still(await lands(true, 390, averages(5, 10, 20, 50, 200), windowed)), 60_000)
  it('V3 a view that shows the seam: from the answer on, no candle leaves its pixel', async () => {
    const r = await lands(false, 760, averages())
    expect(r.at.left, 'NON-VACUITY: the seam is in view').toBeGreaterThan(0)
    r.at.x.forEach((x, i) => expect(r.after.x[i]).toBeCloseTo(x, 6))
    expect(r.after.left).toBeLessThan(r.at.left - 30)
  }, 60_000)
  it('V4 CONTROL an average that reads across the seam', async () => {
    const r = await lands(false, 600, averages(200))
    expect(moved(r.at.canvas, r.after.canvas).most).toBeGreaterThan(0.5)
  }, 60_000)
})
