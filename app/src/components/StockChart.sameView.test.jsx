// ⛔⛔ (2026-12-29, chart/samePicture, the extended view and D / W / M) A SWAP TO THE SAME PICTURE CHANGES NO PIXEL AFTERWARDS. The
// setup is StockChart.samePicture.test.jsx's: the REAL StockChart, the real library (every canvas call of a full redraw
// recorded, both axes included) and the real bar store. A hidden chart draws a copy whose rows differ FAR BACK from the
// server's; the answer lands; the layer is shown as useDoubleBuffer shows it; its catch-up runs after the paint.
//   E1 extended 60m: rows of five old sessions are missing in the copy, and older ones: nothing drawn differs, on a board with
//      averages, volume, RSI, MACD, Stochastic, ATR, Bollinger, session VWAP, the previous day's and the pre-market levels,
//      session breaks and shading; nor a word of the chart's own text
//   E2 daily: a closed bar of years ago restated, and older rows: the same
//   E3 CONTROL a bar the 200-bar average reads, left of the view: refused, and shown anyway the picture does move
//   E4 CONTROL THE TIME LABELS: days 16 bars apart under wider labels. One thin day, left of everything the view and its studies
//      read, filled in: refused ('labels'), and shown anyway the labels in view do move
//   E5 CONTROL the first chart a layer ever draws: refused ('panes'), and shown anyway its panes do move
//   E6 CONTROL the regular-hours view of 15 minutes under 3 px a bar, where a label is wider than a day: older days
//      join: refused ('labels'), and shown anyway the days named in view do change
//   E7 the same rows at the usual width: nothing drawn differs. E8 the first chart a layer draws: its word about its panes is right
// All prices are synthetic.
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'
import { isRthBar } from './chart/barTime'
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

const DATES = []
for (let ms = Date.UTC(2026, 11, 4); DATES.length < 1300; ms -= 86_400_000) {
  const d = new Date(ms), iso = d.toISOString().slice(0, 10)
  if (d.getUTCDay() % 6 && iso !== '2026-11-26' && iso !== '2026-11-27') DATES.unshift(iso)
}
const price = (t, i) => { const c = 40 + Math.sin(i / 17) * 4 + (i % 13) * 0.07; return Object.freeze({ t, o: +(c - 0.3).toFixed(4), h: +(c + 0.9).toFixed(4), l: +(c - 1.1).toFixed(4), c: +c.toFixed(4), v: 1000 + ((i * 7919) % 90000) }) }
// (the highest volume held is in view on every side: the gold bar stands)
const loud = (b, i, rows) => (rows.length - i === 50 ? Object.freeze({ ...b, v: 5_000_000 }) : b)
const HOURS = Object.freeze(DATES.slice(-70).flatMap((d) => Array.from({ length: 16 }, (_, k) => etUnix(d, 240 + k * 60))).map(price).map(loud))
// 15 minutes, 04:00 to 20:00, the older part of November left out: its first day is in a view 320 bars wide, October's is not
const QUARTERS = Object.freeze(DATES.slice(-70).filter((d) => !(d >= '2026-11-01' && d < '2026-11-23'))
  .flatMap((d) => Array.from({ length: 64 }, (_, k) => etUnix(d, 240 + k * 15))).map(price).map(loud))
const REGULAR = Object.freeze(QUARTERS.filter((b) => isRthBar(b.t)))
const DAYS = Object.freeze(DATES.map(price).map(loud))
/** `rows` without the ones `back` rows from the newest (1: the newest). */
const without = (rows, back) => rows.filter((_, i) => !back(rows.length - i))
const restated = (rows, back) => rows.map((b, i) => (rows.length - i === back ? { ...b, h: b.h + 6, c: b.c + 5, v: b.v + 7 } : b))

const study = (defId, target = 'pane') => ({ instanceId: `t:${defId}`, defId, inputs: {}, hidden: false, placement: { target } })
const BOARD = Object.freeze({
  indicatorInstances: [study('rsi'), study('macd'), study('stoch'), study('atr'), study('bb', 'price'), study('vwap', 'price')],
  prevDayLevels: { high: { enabled: true }, low: { enabled: true }, close: { enabled: true } },
  preMarketLevels: true, sessionBreaks: true, extendedHoursShading: true,
})
const noop = () => {}

async function load(tf = '60', ext = true) {
  cleanup()
  Object.assign(S, { calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] })
  vi.stubGlobal('requestIdleCallback', (cb) => setTimeout(() => cb({ timeRemaining: () => 10, didTimeout: false }), 5))
  vi.stubGlobal('cancelIdleCallback', (h) => clearTimeout(h))
  // the server's answer for the bars never comes by itself: each test lands it
  vi.stubGlobal('fetch', vi.fn((url) => {
    if (/\/api\/bars/.test(String(url))) return new Promise(() => {})
    const r = { ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => ({}) }
    return Promise.resolve(r)
  }))
  localStorage.clear()
  localStorage.setItem(ext ? 'uct.press.samePictureWide' : 'uct.press.samePicture', '1')   // (each view by its own switch)
  const M = await loadWithBarStore(true, async () => ({
    StockChart: (await import('./StockChart')).default,
    store: (await import('../data/barStore/index')).getBarStore(),
    ACTION: (await import('../data/barStore/types')).ACTION,
    chartKeyFor: (await import('./chart/useBarSnapshotBars')).chartKeyFor,
    vis: await import('./chart/boardVisibility'),
    LayerPaintContext: (await import('./chart/layerPaint')).LayerPaintContext,
    db: await import('./chart/doubleBuffer'),
    barsNowFor: (await import('./chart/useDoubleBuffer')).barsNowFor,
    snap: await import('../data/barStore/useBarSnapshot'),
    same: await import('./chart/samePicture'),
  }))
  expect(M.__barStore, 'NON-VACUITY: the chart reads the bar store').toBe(true)
  M.rec = installRecordingCanvas()
  M.key = M.chartKeyFor({ sym: 'SYN', resolvedTf: tf, showExtended: ext, replayCutoff: null, hasOverride: false })
  M.land = (type, payload, more = {}) => M.store.registry.dispatch(M.key, { type, key: M.key, gen: M.store.registry.getSnapshot(M.key).gen, payload, ...more })
  return M
}
const candles = () => [...S.live.values()].find((x) => x.chart === S.chart && x.kind === 'candle')?.s.data() || []
async function settle(pred, what) {
  const t0 = performance.now()
  while (!pred()) { if (performance.now() - t0 > 25_000) throw new Error(`never: ${what} (candles ${candles().length}, library calls ${S.calls.length})`); await wait(20) }
  let n = S.calls.length
  for (let quiet = 0; quiet < 4;) { await wait(50); if (S.calls.length === n) quiet += 1; else { n = S.calls.length; quiet = 0 } }
}

/** A hidden CURRENT layer, as on a board: it drew another symbol, then `rows`, the device's copy (of both sessions), and reported.
 *  `first`: the copy is the first chart it ever draws. */
async function hiddenLayer(M, tf, rows, settings, first, ext) {
  const newest = rows.at(-1).t, through = tf === 'D' ? etUnix(newest, 960) : newest + Number(tf) * 60
  vi.spyOn(M.store.persist, 'deviceThroughOf').mockReturnValue(through)
  M.store.registry.acquire(M.key)
  M.land(M.ACTION.DEVICE_HIT, { sym: 'SYN', bars: rows.map((b) => ({ ...b })), saved_at: Date.now() - 3_600_000, through, eth: ext })
  const other = M.chartKeyFor({ sym: 'OLD', resolvedTf: tf, showExtended: ext, replayCutoff: null, hasOverride: false })
  M.store.registry.acquire(other)
  M.store.registry.dispatch(other, { type: M.ACTION.REST_FULL, key: other, gen: M.store.registry.getSnapshot(other).gen, payload: { ticker: 'OLD', sym: 'OLD', tf, bars: rows.map((b) => ({ ...b })), newest_bar_is_forming: false } })
  const reports = []
  const vis = M.vis.createBoardVisibility({ layer: true, current: true })
  vis.state = 'hidden'
  const board = (sym) => (
    <M.LayerPaintContext.Provider value={(r) => reports.push(r)}>
      <M.vis.BoardVisibilityContext.Provider value={vis}>
        <M.StockChart sym={sym} tf={tf} backgroundWarm={false} forceExtendedHours={ext} settingsOverride={settings} onSettingsPersist={noop} />
      </M.vis.BoardVisibilityContext.Provider>
    </M.LayerPaintContext.Provider>
  )
  const view = render(board(first ? 'SYN' : 'OLD'))
  if (!first) {
    await settle(() => reports.at(-1)?.sym === 'OLD' && candles().length > 0, 'the hidden layer drew another symbol')
    view.rerender(board('SYN'))
  }
  await settle(() => reports.at(-1)?.sym === 'SYN' && candles().length === rows.length, 'the hidden layer drew the device copy and reported')
  return { vis, reports, view }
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
const PLAIN = Object.freeze({ overlays: [5, 10, 20, 50].map((period) => ({ enabled: true, type: 'SMA', period })), indicatorInstances: [], volume: { hvcEnabled: false } })
/** (a session VWAP has no session on a daily chart: that board says it cannot tell) */
const DAILY = Object.freeze({ ...BOARD, indicatorInstances: BOARD.indicatorInstances.filter((x) => x.defId !== 'vwap') })

/** The copy is drawn, the server's answer lands, the layer is shown whatever the rule says of it: the rule's answer, and what the
 *  chart draws and says at the swap and once its catch-up has run. */
async function swap(tf, copy, answer, { settings = BOARD, range = null, first = false, ext = true } = {}) {
  const M = await load(tf, ext)
  const x = await hiddenLayer(M, tf, copy, settings, first, ext)
  const report = x.reports.at(-1), ts = S.chart.timeScale()
  expect(candles().length, 'NON-VACUITY: it drew the copy').toBe(copy.length)
  expect(report.ext).toBe(ext)
  if (range) { act(() => ts.setVisibleLogicalRange({ from: copy.length - range, to: copy.length + 6 })); await wait(150) }
  const r = ts.getVisibleLogicalRange(), span = r.to - r.from
  const pressing = setInterval(() => M.vis.noteBoardInput(), 20)
  M.vis.noteBoardInput()
  act(() => { M.land(M.ACTION.REST_FULL, { ticker: 'SYN', sym: 'SYN', tf, bars: answer.map((b) => ({ ...b })), newest_bar_is_forming: false }) })
  const now = M.barsNowFor(report)
  expect(now, 'NON-VACUITY: the answer joined').not.toBe(report.bars)   // (a day the exchange was closed is not kept)
  expect(now.length).toBeGreaterThan(answer.length - 65)
  expect(M.vis.hasPendingCurrent(x.vis), 'NON-VACUITY: its re-render waits').toBe(true)
  const want = { sym: 'SYN', tf, ext, settings: 1, need: Math.max(600, Math.ceil(span) + 400), seen: () => (ext ? { span, forming: false } : null) }
  const said = M.db.flipDecision(want, { ...report, settings: 1 }, M.barsNowFor, () => 'ok')
  const calls = S.calls.length
  act(() => { x.vis.showsCurrent = 'tail'; try { x.vis.flip('visible') } finally { x.vis.showsCurrent = false } })
  expect(S.calls.length, 'the catch-up ran inside the show').toBe(calls)
  const at = { canvas: M.rec.drawingOf(S.chart), text: words(x.view) }
  clearInterval(pressing)
  await settle(() => x.reports.at(-1).bars !== report.bars && candles().length === (ext ? now : now.filter((b) => isRthBar(b.t))).length, 'the catch-up')
  const q = ts.getVisibleLogicalRange()
  expect(q.to - q.from, 'the same width').toBeCloseTo(span, 3)
  return { said, report, span, at, after: { canvas: M.rec.drawingOf(S.chart), text: words(x.view) } }
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear() })
beforeAll(async () => { await load() }, 60_000)   // (the cold import)

describe('a swap to a chart whose rows differ far back, every row drawn', () => {
  const YES = { flip: true, why: 'flip', byContent: true, tail: true, same: true }
  const still = (r) => {
    expect(r.at.canvas.length, 'NON-VACUITY: the recorder saw a chart').toBeGreaterThan(1500)
    expect(labels(r.at.canvas).length, 'NON-VACUITY: its time labels among it').toBeGreaterThan(4)
    const m = moved(r.at.canvas, r.after.canvas)
    console.info(`sameView: the largest move ${m.most} px`)
    expect(m.calls, `the picture moved after the swap (by up to ${m.most} px)`).toBe('')
    expect(r.after.canvas.length).toBe(r.at.canvas.length)
    expect(r.after.text, 'a word on the chart changed after the swap').toBe(r.at.text)
  }

  it('E1 extended 60m', async () => {
    const r = await swap('60', without(HOURS.slice(-615), (b) => [480, 481, 500, 533, 590].includes(b)), HOURS)
    expect(r.report.rowsBack, 'the board says what it reads').toBeGreaterThan(199)
    expect([r.report.heldRows(67), r.report.heldRows(400)], 'the library holds the window of this load, however wide a view asks').toEqual([600, 600])
    expect(r.said).toEqual(YES)
    still(r)
  }, 90_000)

  it('E2 daily', async () => {
    const r = await swap('D', restated(DAYS.slice(-1000), 700), DAYS, { settings: DAILY })
    expect(r.report.rowsBack).toBeGreaterThan(199)
    expect(r.said).toEqual(YES)
    still(r)
  }, 90_000)

  it('E3 CONTROL a bar the 200-bar average reads', async () => {
    const r = await swap('60', restated(HOURS.slice(-615), 230), HOURS, { settings: { ...BOARD, indicatorInstances: [] } })
    expect(230, 'NON-VACUITY: left of the view').toBeGreaterThan(r.span + 5)
    expect(r.said).toMatchObject({ flip: false, why: 'stale', same: 'reach' })
    expect(r.after.canvas, 'the recorder cannot see the average move').not.toEqual(r.at.canvas)
  }, 90_000)

  it('E4 CONTROL the time labels follow from rows far left of the view', async () => {
    const day = DATES.at(-19)
    const thin = HOURS.slice(-615).filter((b) => !(b.t >= etUnix(day, 420) && b.t <= etUnix(day, 1140)))
    expect(HOURS.slice(-615).length - thin.length, 'NON-VACUITY: a day of three bars').toBe(13)
    const r = await swap('60', thin, HOURS.slice(-615), { settings: PLAIN, range: 208 })
    expect(r.report.labelRows(), 'NON-VACUITY: labels wider than a day').toBeGreaterThan(17)
    expect(r.report.rowsBack + r.span, 'NON-VACUITY: the day is left of all it reads').toBeLessThan(280)
    expect(`${r.said.why} ${r.said.same}`).toBe('stale labels')
    expect(labels(r.after.canvas), 'the labels stood: the rule refuses too much').not.toEqual(labels(r.at.canvas))
  }, 90_000)

  it('E5 CONTROL the first chart a layer ever draws: its next drawing moves the panes', async () => {
    const r = await swap('D', restated(DAYS.slice(-1000), 700), DAYS, { settings: DAILY, first: true })
    expect(`${r.said.why} ${r.said.same}`).toBe('stale panes')
    expect(moved(r.at.canvas, r.after.canvas).calls, 'the panes stood: the rule refuses too much').not.toBe('')
  }, 90_000)

  it('E8 the first chart a layer ever draws, in regular hours: what it says of its panes is what they do', async () => {
    const r = await swap('15', REGULAR.slice(-754), QUARTERS, { ext: false, first: true })
    const m = moved(r.at.canvas, r.after.canvas).calls
    expect([null, 'panes'].includes(r.said.same ?? null) || r.said.same === true, `refused for ${r.said.same}`).toBe(true)
    expect(m === '', `said ${r.said.why} ${r.said.same}; moved: ${m}`).toBe(r.said.flip)
  }, 90_000)

  it('E6 CONTROL regular hours, 15 minutes, a label wider than a day: older days change which ones are named', async () => {
    const r = await swap('15', REGULAR.slice(-728), QUARTERS, { settings: PLAIN, range: 320, ext: false })   // (from the 3rd trading day of October on: every second day is named, the other ones)
    expect(r.report.labelRows(), 'NON-VACUITY: labels wider than a day').toBeGreaterThan(27)
    expect(`${r.said.why} ${r.said.same}`).toBe('stale labels')
    expect(labels(r.after.canvas), 'the labels stood: the rule refuses too much').not.toEqual(labels(r.at.canvas))
  }, 90_000)

  it('E7 the same rows at the usual width: swapped, and nothing moves', async () => {
    const r = await swap('15', REGULAR.slice(-754), QUARTERS, { ext: false })
    expect(r.said).toEqual(YES)
    still(r)
  }, 90_000)
})
