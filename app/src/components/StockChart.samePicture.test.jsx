// ⛔⛔ (2026-12-29, chart/samePicture) A SWAP TO THE SAME PICTURE FROM OTHER ROWS CHANGES NO PIXEL AFTERWARDS. The rule shows
// a hidden regular-hours chart whose rows differ from the store's only in rows it never draws, and its waiting re-render
// runs AFTER the paint. Here the REAL StockChart on the REAL library members run (testing/stockChartLibraryTrace.js, every
// canvas call of a full redraw recorded) and the real bar store: a hidden 5-minute layer draws a device's copy (regular
// hours only, a half day among them) and reports; the server's whole day then joins it in the store (pre- and post-market
// rows at prices and volumes no regular bar has); the layer is shown as useDoubleBuffer shows it; its catch-up runs.
//   C1 the drawing AT the swap, call for call, is the drawing after the catch-up, on a board with everything that reads
//      rows on: averages, volume with its average and gold bar, RSI, MACD, Bollinger, Stochastic, ATR, session VWAP, the
//      previous day's levels, the pre-market levels, session breaks and shading. Non-vacuity: the rows the chart holds
//      did change under it, the catch-up did run after the swap, and the whole-array rules call the layer 'stale'
//   C2 a chart the normal switch draws from the server's rows alone holds the same rows in every series
//   C3 CONTROL one regular bar of the server's answer differs: the rule refuses, and the recorder sees the difference
//   C5 (2027-01-01, `uct.press.softVolume`) volumes of the store a share or two apart in bars off screen that nothing reads: no canvas call
//      differs between the swap and its catch-up, and afterwards the chart holds the store's volumes
//   C4 what a chart says it reads (`rowsBack` in its report): a number on that board; null in the extended view, with a
//      script or a server study, a comparison, a custom header stat, Heikin Ashi, and with the switch off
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
const DEVICE = Object.freeze(WHOLE.filter((b) => isRthBar(b.t)).map((b) => Object.freeze({ ...b })))

const study = (defId, target = 'pane') => ({ instanceId: `t:${defId}`, defId, inputs: {}, hidden: false, placement: { target } })
const BOARD = Object.freeze({
  indicatorInstances: [study('rsi'), study('macd'), study('stoch'), study('atr'), study('bb', 'price'), study('vwap', 'price')],
  prevDayLevels: { high: { enabled: true }, low: { enabled: true }, close: { enabled: true } },
  preMarketLevels: true, sessionBreaks: true, extendedHoursShading: true,
})
const noop = () => {}

async function load({ on = true } = {}) {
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
  localStorage.setItem('uct.press.samePicture', on ? '1' : '0')
  const M = await loadWithBarStore(true, async () => ({
    StockChart: (await import('./StockChart')).default,
    store: (await import('../data/barStore/index')).getBarStore(),
    ACTION: (await import('../data/barStore/types')).ACTION,
    chartKeyFor: (await import('./chart/useBarSnapshotBars')).chartKeyFor,
    vis: await import('./chart/boardVisibility'),
    LayerPaintContext: (await import('./chart/layerPaint')).LayerPaintContext,
    db: await import('./chart/doubleBuffer'),
    sw: await import('./chart/pressSwitch'),
    barsNowFor: (await import('./chart/useDoubleBuffer')).barsNowFor,
  }))
  expect(M.__barStore, 'NON-VACUITY: the chart reads the bar store').toBe(true)
  M.rec = installRecordingCanvas()
  M.key = M.chartKeyFor({ sym: 'SYN', resolvedTf: '5', showExtended: false, replayCutoff: null, hasOverride: false })
  M.land = (type, payload) => M.store.registry.dispatch(M.key, { type, key: M.key, gen: M.store.registry.getSnapshot(M.key).gen, payload })
  return M
}
const answer = (bars) => ({ ticker: 'SYN', sym: 'SYN', tf: '5', bars: bars.map((b) => ({ ...b })), newest_bar_is_forming: false })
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
  M.store.registry.dispatch(old, { type: M.ACTION.REST_FULL, key: old, gen: M.store.registry.getSnapshot(old).gen, payload: { ...answer(rows), ticker: 'OLD', sym: 'OLD' } })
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
/** Every series' rows as the library holds them (numbers to 1e-9). */
const held = () => [...S.live.values()].filter((x) => x.chart === S.chart).map(({ s, kind }) => `${kind} ${JSON.stringify(s.data(), (k, v) => (typeof v === 'number' ? +v.toFixed(9) : v))}`)

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear() })
beforeAll(async () => { await load() }, 60_000)   // (the cold import)

describe('the real chart, swapped to on the same picture', () => {
  it('C1 no canvas call differs between the swap and its catch-up; C2 nor any row from the normal switch\'s', async () => {
    const M = await load()
    const x = await hiddenLayer(M)
    const report = x.reports.at(-1)
    expect(report.bars.length, 'NON-VACUITY: it was handed the regular hours alone').toBe(DEVICE.length)
    expect(report.rowsBack, 'the board says what it reads').toBeGreaterThan(100)
    expect(decide(M, report)).toEqual({ flip: true, why: 'flip' })
    let atSwap = null
    let callsAtSwap = 0
    act(() => {
      M.land(M.ACTION.REST_FULL, answer(WHOLE))
      const now = M.barsNowFor(report)
      expect(now.length, 'NON-VACUITY: the whole day joined').toBe(WHOLE.length)
      expect(M.vis.hasPendingCurrent(x.vis), 'NON-VACUITY: the layer\'s re-render waits').toBe(true)
      expect(M.db.barsCurrentFor(now, report.bars, 600), 'NON-VACUITY: stale by the whole arrays').toBe(false)
      expect(M.db.barsCurrentButTail(now, report.bars, 600)).toBe(false)
      expect(decide(M, report)).toEqual({ flip: true, why: 'flip', byContent: true, tail: true, same: true })
      x.vis.showsCurrent = 'tail'
      try { x.vis.flip('visible') } finally { x.vis.showsCurrent = false }
      expect(x.reports.at(-1).bars, 'the catch-up ran inside the show').toBe(report.bars)
      callsAtSwap = S.calls.length
      atSwap = { canvas: M.rec.drawingOf(S.chart), held: held() }
    })
    await settle(() => x.reports.at(-1).bars.length === WHOLE.length, 'the catch-up after the paint')
    const after = { canvas: M.rec.drawingOf(S.chart), held: held() }
    expect(atSwap.canvas.length, 'NON-VACUITY: the recorder saw a chart').toBeGreaterThan(1500)
    expect(candles().length).toBeGreaterThanOrEqual(DEVICE.length)
    expect(after.held, 'a series was handed other rows by the catch-up').toEqual(atSwap.held)
    expect(after.canvas, `the picture moved after the swap (${S.calls.length - callsAtSwap} library calls since)`).toEqual(atSwap.canvas)
    // the frame, where a reader of the store's row COUNT would show
    expect(x.vis.state).toBe('visible')

    // C2 the same symbol on a chart that never saw the device's copy
    const N = await load()
    N.store.registry.acquire(N.key)
    N.land(N.ACTION.REST_FULL, answer(WHOLE))
    render(<N.StockChart sym="SYN" tf="5" backgroundWarm={false} forceExtendedHours={false} settingsOverride={BOARD} onSettingsPersist={noop} />)
    await settle(() => candles().length > 0, 'the normal chart drew')
    expect(held().sort()).toEqual([...atSwap.held].sort())
  }, 90_000)

  it('C3 CONTROL one regular bar of the answer differs: refused, and the recorder sees it', async () => {
    const M = await load()
    const x = await hiddenLayer(M)
    const report = x.reports.at(-1)
    const before = M.rec.drawingOf(S.chart)
    const t = etUnix('2026-12-04', 800)
    act(() => {
      M.land(M.ACTION.REST_FULL, answer(WHOLE.map((b) => (b.t === t ? { ...b, h: b.h + 0.6, c: b.c + 0.5 } : b))))
      expect(decide(M, report)).toEqual({ flip: false, why: 'stale', same: 'price' })
      x.vis.flip('visible')
    })
    await settle(() => x.reports.at(-1).bars.length === WHOLE.length, 'the re-render')
    expect(M.rec.drawingOf(S.chart), 'the recorder cannot see a moved bar').not.toEqual(before)
  }, 90_000)

  it('C5 volumes a share or two apart, far off screen: nothing moves, and the store\'s volumes come after the paint', async () => {
    const settings = { ...BOARD, volume: { maPeriod: 50, hvcEnabled: true } }, props = { markVolumeExtremes: true }
    const M = await load()
    const x = await hiddenLayer(M, { settings, props })
    const report = x.reports.at(-1)
    const free = 200 + 4 + report.rowsBack
    expect(report.rowsBack, 'the yearly volume high is read').toBeGreaterThanOrEqual(252)
    expect(free, 'NON-VACUITY: some of the rows compared are free').toBeLessThan(590)
    const apart = new Map(DEVICE.slice(0, -free).filter((b) => b.v >= 2000).map((b, i) => [b.t, b.v + (i % 2 ? 1 : 2)]))
    const server = WHOLE.map((b) => (apart.has(b.t) ? { ...b, v: apart.get(b.t) } : b))
    const volumes = () => [...S.live.values()].filter((y) => y.chart === S.chart).map((y) => y.s.data()).filter((d) => d.length && d.every((p) => p.value === undefined || Number.isInteger(p.value)) && d.at(-1).value === DEVICE.at(-1).v)
    let atSwap = null
    act(() => {
      M.land(M.ACTION.REST_FULL, answer(server))
      M.sw.__setPressSoftVolumeForTests(false)
      expect(decide(M, report), 'its switch off').toEqual({ flip: false, why: 'stale', same: 'volume' })
      M.sw.__setPressSoftVolumeForTests(null)
      expect(decide(M, report)).toEqual({ flip: true, why: 'flip', byContent: true, tail: true, same: true })
      x.vis.showsCurrent = 'tail'
      try { x.vis.flip('visible') } finally { x.vis.showsCurrent = false }
      atSwap = { canvas: M.rec.drawingOf(S.chart), vol: volumes().map((d) => d.map((p) => p.value)) }
    })
    await settle(() => x.reports.at(-1).bars.length === WHOLE.length, 'the catch-up after the paint')
    expect(atSwap.canvas.length, 'NON-VACUITY: the recorder saw a chart').toBeGreaterThan(1500)
    expect(M.rec.drawingOf(S.chart), 'the picture moved after the swap').toEqual(atSwap.canvas)
    expect(atSwap.vol, 'the volume bars, as the device had them').toEqual([DEVICE.map((b) => b.v)])
    expect(volumes().map((d) => d.map((p) => p.value)), '...and as the store has them').toEqual([DEVICE.map((b) => apart.get(b.t) ?? b.v)])
  }, 90_000)

  it('C4 what a chart says it reads', async () => {
    const back = async (opts, settings, props) => {
      const M = await load(opts)
      const x = await hiddenLayer(M, { settings, props })
      const r = x.reports.at(-1).rowsBack
      cleanup()
      return r
    }
    expect(await back({}, { indicatorInstances: [study('rsi')] }), 'a plain board').toBeGreaterThan(0)
    expect(await back({ on: false }, BOARD), 'the switch off').toBe(null)
    expect(await back({}, BOARD, { headerCustomStats: [{ id: 'x' }] }), 'a custom header stat').toBe(null)
    expect(await back({}, { ...BOARD, heikinAshi: true }), 'Heikin Ashi').toBe(null)
    expect(await back({}, { indicatorInstances: [study('rsLine')] }), 'a server study').toBe(null)
    expect(await back({}, { comparisonSymbols: [{ sym: 'QQQ', enabled: true, color: '#fff' }] }), 'a comparison').toBe(null)
  }, 120_000)
})
