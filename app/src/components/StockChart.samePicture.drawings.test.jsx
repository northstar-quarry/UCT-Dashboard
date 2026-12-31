// ⛔ (2026-12-29, the review of #6772) A MEMBER'S OWN DRAWING DOES NOT MOVE AFTER A SWAP TO THE SAME PICTURE (chart/samePicture).
// The drawing overlay finds a point's place by its bar, so a drawing that starts before the hidden chart's first row changes
// when older rows join. The setup is StockChart.samePicture.test.jsx's (the real StockChart, library and bar store); here the
// device's copy holds the newest 1,000 regular rows, one saved drawing is shown, and what the overlay's own canvas holds is
// read at the swap and after its catch-up. The first four tests are the reviewer's.
//   K1 CONTROL a line whose older end is inside the drawn rows: swapped, and it stays
//   K2 a trend line, a ray, a line ending past the last candle, their older end before them: refused ('drawing'). Its place is
//      then a count of the calendar's candles (drawingTimeBase placeOf): right where every candle traded, and shown all the
//      same it stays; wrong where some did not (a quiet stock, a halt), and there it moves. The rows drawn cannot tell which
//   K3 an anchored VWAP from before them: refused; shown all the same, it is missing in the first frame
//   K4 a horizontal line (also one placed by hand on a bar before them), and a line at daily dates (which no 5-minute bar
//      matches): swapped, and nothing moves
//   K5 asked at the press: a line made after the report is refused, a hidden one is not, nor any with drawings turned off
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
const realRect = Element.prototype.getBoundingClientRect
beforeAll(() => {
  Element.prototype.getBoundingClientRect = function () { return { x: 0, y: 0, left: 0, top: 0, right: 900, bottom: 500, width: 900, height: 500, toJSON() { return {} } } }
})
afterAll(() => { clock.restore(); Element.prototype.getBoundingClientRect = realRect })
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

/** The same name when only every third candle traded before those rows: the calendar counts more candles than there are. */
const THIN = Object.freeze(WHOLE.filter((b, i) => b.t >= DEVICE[0].t || i % 3 === 0))

const noop = () => {}
const INK = '#ff00ff'
const line = (older, newer, x = {}) => ({ id: 'd1', type: 'trendline', color: INK, lineWidth: 2, tb: 'unix', points: [{ time: older, price: 46 }, { time: newer, price: 41 }], ...x })
const vwap = (from) => line(from, from, { type: 'avwap', points: [{ time: from, price: 46 }] })

/** Every canvas keeps the calls of its last picture (from its last clearRect). */
function recordOverlays() {
  const base = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = function (...a) {
    const c = base.apply(this, a)
    if (!this.__ctx) {
      const ops = this.__ops = []
      this.__ctx = new Proxy({}, {
        get: (_t, k) => {
          const v = c[k]
          if (typeof v !== 'function' || k === 'measureText' || k === 'createLinearGradient' || k === 'getImageData') return v
          return (...x) => {
            if (k === 'clearRect') ops.length = 0
            ops.push([String(k), ...x.map((n) => (typeof n === 'number' ? Math.round(n * 100) / 100 : typeof n === 'string' ? n : '?'))])
            return v(...x)
          }
        },
        set: (_t, k, v) => { ops.push([`${String(k)}=`, typeof v === 'object' ? '?' : v]); c[k] = v; return true },
      })
    }
    return this.__ctx
  }
}
/** What the drawing overlay shows: the strokes in the drawing's own colour (null: no overlay). */
function drawn(root) {
  const own = [...root.querySelectorAll('canvas')].filter((c) => !c.closest('.tv-lightweight-charts') && c.__ops && c.style.zIndex === '4')
  if (own.length !== 1) return null
  const ops = own[0].__ops, from = ops.findIndex((o) => o[0] === 'strokeStyle=' && String(o[1]).toLowerCase() === INK)
  return from < 0 ? [] : ops.slice(from).filter((o) => o[0] === 'moveTo' || o[0] === 'lineTo')
}

async function load(saved) {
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
  localStorage.setItem('uct-chart-drawings', JSON.stringify({ SYN: saved }))
  const M = await loadWithBarStore(true, async () => ({
    StockChart: (await import('./StockChart')).default,
    store: (await import('../data/barStore/index')).getBarStore(),
    ACTION: (await import('../data/barStore/types')).ACTION,
    chartKeyFor: (await import('./chart/useBarSnapshotBars')).chartKeyFor,
    vis: await import('./chart/boardVisibility'),
    LayerPaintContext: (await import('./chart/layerPaint')).LayerPaintContext,
    db: await import('./chart/doubleBuffer'),
    barsNowFor: (await import('./chart/useDoubleBuffer')).barsNowFor,
    drawings: await import('./chart/drawingsStore'),
  }))
  expect(M.__barStore, 'NON-VACUITY: the chart reads the bar store').toBe(true)
  installRecordingCanvas()
  recordOverlays()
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
async function hiddenLayer(M, { settings = {}, props = {}, rows = DEVICE } = {}) {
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
        <M.StockChart sym={sym} tf="5" backgroundWarm={false} forceExtendedHours={false} settingsOverride={settings} onSettingsPersist={noop} showSavedDrawings {...props} />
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

/** The server's whole days join, the press decides (`unasked`: as if the chart had no drawing), and the layer is shown as
 *  useDoubleBuffer shows it: what the overlay holds then, and after the catch-up. A refused press shows nothing. */
async function press(saved, { unasked = false, whole = WHOLE } = {}) {
  const M = await load(saved)
  const x = await hiddenLayer(M)
  const report = { ...x.reports.at(-1), ...(unasked ? { drawingsFrom: () => Infinity } : {}) }
  expect(report.bars.length, 'NON-VACUITY: it drew the device copy').toBe(DEVICE.length)
  let decision = null
  act(() => {
    M.land(M.ACTION.REST_FULL, answer(whole))
    decision = decide(M, report)
    if (!decision.flip) return
    M.vis.noteBoardInput()   // (the press itself: the catch-up waits until input has been quiet for a moment)
    x.vis.showsCurrent = 'tail'
    try { x.vis.flip('visible') } finally { x.vis.showsCurrent = false }
  })
  if (!decision.flip) return { decision }
  const pressing = setInterval(() => M.vis.noteBoardInput(), 30)
  await wait(500)
  expect(x.reports.at(-1).bars, 'NON-VACUITY: the catch-up has not run').toBe(report.bars)
  const atSwap = drawn(x.view.container)
  clearInterval(pressing)
  await settle(() => x.reports.at(-1).bars.length === whole.length, 'the catch-up after the paint')
  await wait(200)
  const after = drawn(x.view.container)
  expect(atSwap, 'NON-VACUITY: the overlay is there').not.toBeNull()
  expect(after).not.toBeNull()
  return { decision, atSwap, after }
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear() })
beforeAll(async () => { await load([]) }, 60_000)   // (the cold import)

describe('a saved drawing at the swap and after its catch-up', () => {
  const older = REGULAR[100].t                      // before the 1,000 rows the hidden chart drew
  const inside = REGULAR[REGULAR.length - 900].t
  const newer = REGULAR[REGULAR.length - 60].t
  const SAME = { flip: true, same: true }
  const REFUSED = { flip: false, why: 'stale', same: 'drawing' }

  it('K1 CONTROL a line inside the drawn rows: swapped, and it stays', async () => {
    const r = await press([line(inside, newer)])
    expect(r.decision).toMatchObject(SAME)
    expect(r.atSwap.length, 'NON-VACUITY: the line is drawn').toBe(2)
    expect(r.after).toEqual(r.atSwap)
  }, 90_000)

  it.each([
    ['a trend line', (old) => line(old, newer)],
    ['a ray', (old) => line(old, newer, { type: 'ray' })],
    ['a line that ends ten bars past the last candle', (old) => line(old, newer, {
      points: [{ time: old, price: 46 }, { time: REGULAR.at(-1).t, price: 41, futureBars: 10, futureTf: '5' }] })],
  ])('K2 %s from before them: refused; it would have moved where not every candle traded, and only there', async (_, make) => {
    const old = THIN.find((b) => isRthBar(b.t) && b.t >= older).t
    expect(old, 'NON-VACUITY: before the rows drawn').toBeLessThan(DEVICE[0].t)
    for (const whole of [WHOLE, THIN]) {
      expect((await press([make(old)], { whole })).decision).toEqual(REFUSED)
      const r = await press([make(old)], { unasked: true, whole })
      expect(r.decision).toMatchObject(SAME)
      expect(r.atSwap.length, 'NON-VACUITY: the line is drawn').toBe(2)
      if (whole === WHOLE) expect(r.after, 'every candle traded: the count is right').toEqual(r.atSwap)
      else expect(r.after, 'the rule guards nothing: the line stays by itself').not.toEqual(r.atSwap)
    }
  }, 240_000)

  it('K3 an anchored VWAP from before them: refused; it would have been missing', async () => {
    expect((await press([vwap(older)])).decision).toEqual(REFUSED)
    const r = await press([vwap(older)], { unasked: true })
    expect(r.atSwap).toEqual([])
    expect(r.after.length, 'the rule guards nothing: the average is never drawn').toBeGreaterThan(100)
  }, 120_000)

  it('K4 a horizontal line and a line at daily dates: swapped, and nothing moves', async () => {
    for (const at of [{ price: 42 }, { time: older, price: 42 }]) {
      const h = await press([line(0, 0, { type: 'horizontal', points: [at] })])
      expect(h.decision, JSON.stringify(at)).toMatchObject(SAME)
      expect(h.atSwap.length, 'NON-VACUITY: the level is drawn').toBe(2)
      expect(h.after).toEqual(h.atSwap)
    }
    const d = await press([line('2026-06-01', '2026-12-01')])
    expect(d.decision).toMatchObject(SAME)
    expect(d.after).toEqual(d.atSwap)
  }, 150_000)

  it('K5 asked at the press: what is saved and shown then', async () => {
    const M = await load([])
    const x = await hiddenLayer(M)
    const report = x.reports.at(-1), seen = () => x.reports.length
    expect(report.drawingsFrom()).toBe(Infinity)
    const passes = seen()
    act(() => { M.drawings.addDrawing('SYN', line(older, newer)) })
    expect(report.drawingsFrom(), 'the report was not asked again').toBe(older)
    act(() => { M.land(M.ACTION.REST_FULL, answer(WHOLE)) })
    expect(decide(M, report)).toEqual(REFUSED)
    const id = M.drawings.getSnapshot('SYN').drawings[0].id
    act(() => { M.drawings.updateDrawing('SYN', id, { hidden: true }) })
    expect(decide(M, report)).toMatchObject(SAME)
    expect(seen(), 'NON-VACUITY: the same report answered').toBe(passes)
    const off = await load([line(older, newer)])
    const y = await hiddenLayer(off, { settings: { hideDrawings: true } })
    expect(y.reports.at(-1).drawingsFrom()).toBe(Infinity)
  }, 120_000)
})
