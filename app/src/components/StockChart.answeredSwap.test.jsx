// ⚡⚡ (2026-12-29) THE CHART A PRESS SHOWS IS NOT DRAWN AGAIN INSIDE THE PRESS BECAUSE THE SERVER HAS ANSWERED. On the rig 23 of
// 2,769 swapped presses did (13 of them over 60 ms): the hidden chart drew the device's copy, the server's answer for the
// newest rows said the same bars, the older rows joined in front, then the click. The press proved the rows and swapped, and
// the snapshot's "answered" marks (data/barStore/useBarSnapshot onlyAnswerMarksMoved) sent the waiting re-render into the
// handler. The setup is StockChart.samePicture.test.jsx's: the REAL StockChart, library and bar store.
//   P1 what moves in the store between the drawn copy and the press, field by field, as the real reducer moves it
//   P2 the layer told that the picture stands ('picture': useDoubleBuffer shownProof): nothing is drawn in the show, the
//      catch-up lands after the paint, and every canvas call of a full redraw is the one it was at the swap
//   P3 CONTROL told only that the bars stand (`true`, as before): the same change draws the chart again inside the show, and
//      the page counts why
//   P4 the newest bar is forming in the server's answer: told 'picture', drawn again inside the show all the same
// All prices are synthetic.
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'
import { installRecordingCanvas } from '../testing/stockChartLibraryTrace'
import { etUnix } from '../data/barStore/__fixtures__/seededSeries'
import { isRthBar } from './chart/barTime'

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

// a Saturday: every session is closed, nothing forms; Friday 11-27 (inside the rows) closed at 13:00
const clock = pinWallClock('2026-12-05T16:00:00Z')
afterAll(() => clock.restore())
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))

const HALF = '2026-11-27'
const DATES = []
for (let ms = Date.UTC(2026, 11, 4); DATES.length < 16; ms -= 86_400_000) {
  const d = new Date(ms), iso = d.toISOString().slice(0, 10)
  if (d.getUTCDay() % 6 && iso !== '2026-11-26') DATES.unshift(iso)
}
// (a half day's post-market ends at 17:00: the store keeps no later row)
const WHOLE = Object.freeze(DATES.flatMap((d) => Array.from({ length: d === HALF ? 156 : 192 }, (_, k) => {
  const m = 240 + k * 5, t = etUnix(d, m)
  if (!(m >= 570 && m < (d === HALF ? 780 : 960))) return Object.freeze({ t, o: 90, h: 99, l: 80, c: 95, v: 9_000_000 })
  const i = Math.floor(t / 300) % 100_000, c = 40 + Math.sin(i / 17) * 4 + (i % 13) * 0.07
  return Object.freeze({ t, o: +(c - 0.3).toFixed(4), h: +(c + 0.9).toFixed(4), l: +(c - 1.1).toFixed(4), c: +c.toFixed(4), v: 1000 + ((i * 7919) % 90000) })
})))
const REGULAR = Object.freeze(WHOLE.filter((b) => isRthBar(b.t)).map((b) => Object.freeze({ ...b })))
const DEVICE = Object.freeze(REGULAR.slice(-1000))   // (the count a device's pack holds)

const study = (defId, target = 'pane') => ({ instanceId: `t:${defId}`, defId, inputs: {}, hidden: false, placement: { target } })
const BOARD = Object.freeze({
  indicatorInstances: [study('rsi'), study('macd'), study('stoch'), study('atr'), study('bb', 'price'), study('vwap', 'price')],
  prevDayLevels: { high: { enabled: true }, low: { enabled: true }, close: { enabled: true } },
  preMarketLevels: true, sessionBreaks: true, extendedHoursShading: true,
})
const noop = () => {}

async function load() {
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
  localStorage.setItem('uct.press.samePicture', '1')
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
  M.key = M.chartKeyFor({ sym: 'SYN', resolvedTf: '5', showExtended: false, replayCutoff: null, hasOverride: false })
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

/** A hidden CURRENT layer that drew the device's copy and reported. */
async function hiddenLayer(M, { settings = BOARD, props = {}, rows = DEVICE } = {}) {
  // (the copy's stamp: complete through the last close, as the device reader files it beside the rows it lands)
  vi.spyOn(M.store.persist, 'deviceThroughOf').mockReturnValue(rows.at(-1).t + 300)
  M.store.registry.acquire(M.key)
  M.land(M.ACTION.DEVICE_HIT, { sym: 'SYN', bars: rows, saved_at: Date.now() - 3_600_000, through: rows.at(-1).t + 300 })
  const old = M.chartKeyFor({ sym: 'OLD', resolvedTf: '5', showExtended: false, replayCutoff: null, hasOverride: false })
  M.store.registry.acquire(old)
  M.store.registry.dispatch(old, { type: M.ACTION.REST_FULL, key: old, gen: M.store.registry.getSnapshot(old).gen, payload: { ticker: 'OLD', sym: 'OLD', tf: '5', bars: rows.map((b) => ({ ...b })), newest_bar_is_forming: false } })
  const reports = []
  const vis = M.vis.createBoardVisibility({ layer: true, current: true })
  vis.state = 'hidden'
  const board = (sym) => (
    <M.LayerPaintContext.Provider value={(r) => reports.push(r)}>
      <M.vis.BoardVisibilityContext.Provider value={vis}>
        <M.StockChart sym={sym} tf="5" backgroundWarm={false} forceExtendedHours={false} settingsOverride={settings} onSettingsPersist={noop} {...props} />
      </M.vis.BoardVisibilityContext.Provider>
    </M.LayerPaintContext.Provider>
  )
  const view = render(board('OLD'))
  await settle(() => reports.at(-1)?.sym === 'OLD' && candles().length > 0, 'the hidden layer drew another symbol')
  view.rerender(board('SYN'))
  await settle(() => reports.at(-1)?.sym === 'SYN' && candles().length > 0, 'the hidden layer drew the device copy and reported')
  return { vis, reports, view }
}
const WANT = { sym: 'SYN', tf: '5', ext: false, settings: 1, need: 600 }
const decide = (M, r) => M.db.flipDecision(WANT, { ...r, settings: 1 }, M.barsNowFor, () => 'ok')
/** The device's copy is drawn; the server's answer for the newest rows says the same bars (`forming`: the newest one is still
 *  forming); the older rows join; the press shows the layer, told `proof`. Input stays recent, so a deferred catch-up waits. */
async function press(proof, { forming = false } = {}) {
  const M = await load()
  const x = await hiddenLayer(M)
  const report = x.reports.at(-1)
  const base = () => M.store.getBaseSnapshot(M.key)
  const was = base(), last = DEVICE.at(-1)
  expect(candles().length, 'NON-VACUITY: it drew the device copy').toBe(DEVICE.length)
  const before = M.vis.hiddenFeedStats()
  const pressing = setInterval(() => M.vis.noteBoardInput(), 20)
  M.vis.noteBoardInput()
  let moved = null
  act(() => {
    M.land(M.ACTION.REST_DELTA, { ticker: 'SYN', sym: 'SYN', tf: '5', bars: [{ ...last }], since: last.t, tail_status: 'verified', verified_through: last.t + 300, newest_bar_is_forming: forming })
    M.land(M.ACTION.SCROLL_BACK, { ticker: 'SYN', bars: WHOLE.filter((b) => b.t <= DEVICE[0].t).map((b) => ({ ...b })) }, { lake: true })
    moved = M.snap.fieldsMoved(was, base())
  })
  expect(candles().length, 'NON-VACUITY: the hidden chart has not drawn them yet').toBe(DEVICE.length)
  expect(M.vis.hasPendingCurrent(x.vis), 'NON-VACUITY: its re-render waits').toBe(true)
  const now = M.barsNowFor(report)
  expect(now.length, 'NON-VACUITY: older rows joined').toBeGreaterThan(report.bars.length + 200)
  expect(decide(M, report), 'NON-VACUITY: the press swaps by the whole-array rules').toEqual({ flip: true, why: 'flip', byContent: true })
  expect(M.same.samePictureRefusal(report, now, WANT.need), 'the picture stands').toBe(null)
  const calls = S.calls.length
  act(() => { x.vis.showsCurrent = proof; try { x.vis.flip('visible') } finally { x.vis.showsCurrent = false } })
  const stats = M.vis.hiddenFeedStats()
  const inShow = { rows: candles().length, calls: S.calls.length - calls, answered: stats.answered - before.answered, showSync: stats.showSync - before.showSync, why: Object.keys(stats.showSyncWhy) }
  const atSwap = M.rec.drawingOf(S.chart)
  clearInterval(pressing)
  await settle(() => candles().length === REGULAR.length, 'the catch-up')
  return { moved, inShow, atSwap, after: M.rec.drawingOf(S.chart) }
}
const MARKS = 'tailStatus+verifiedThrough+status+restSeen+newestForming'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear() })
beforeAll(async () => { await load() }, 60_000)   // (the cold import)

describe('a swap to a chart that drew the device copy, the server having answered since', () => {
  it('P1 and P2 the marks alone moved: drawn once, and nothing on it changes when they land', async () => {
    const r = await press('picture')
    expect(r.moved).toBe(MARKS)
    expect(r.inShow, 'the chart was drawn again inside the press').toEqual({ rows: DEVICE.length, calls: 0, answered: 1, showSync: 0, why: [] })
    expect(r.atSwap.length, 'NON-VACUITY: the recorder saw a chart').toBeGreaterThan(1500)
    expect(r.after, 'the picture moved after the swap').toEqual(r.atSwap)
  }, 90_000)

  it('P3 CONTROL only the bars proved: drawn again inside the press, and counted by name', async () => {
    const r = await press(true)
    expect(r.moved).toBe(MARKS)
    expect(r.inShow).toMatchObject({ rows: REGULAR.length, answered: 0, showSync: 1, why: [MARKS] })
    expect(r.inShow.calls).toBeGreaterThan(0)
  }, 90_000)

  it('P4 the newest bar is forming: drawn again inside the press', async () => {
    clock.retarget('2026-12-04T20:58:00Z')   // (Friday 15:58 ET: the copy's newest bar, 15:55, is open)
    try {
      const r = await press('picture', { forming: true })
      expect(r.inShow).toMatchObject({ rows: REGULAR.length, answered: 0, showSync: 1 })
    } finally { clock.retarget('2026-12-05T16:00:00Z') }
  }, 90_000)
})
