// app/src/components/StockChart.keptAxis.test.jsx
//
// ⚡ (2026-12-30, GOAL1230R: a ticker typed into a Multi Chart grid, 62 / 68 / 90 ms on 2 / 4 / 8 cells) ONE TICKER CHANGED IN A GRID IS
// ONE CHART'S WORK. The grid's charts share one price-axis width (axisFitContext), and a new share was made for every new ticker: a
// new context value, so every chart rendered, set its column to nothing, was drawn, measured and drawn again. The REAL StockChart,
// three of them side by side as the grid has them, on the REAL library members run; what is counted is each chart's renders and every
// width the library is given.
//   K1 another ticker, no wider than the column: that chart alone renders and is drawn, and no other chart's column is touched
//   K2 the widest chart's ticker changes to a narrower one: every column shrinks, to the width a grid opened on these three has
//   K3 a wider ticker: every column widens with it, and still only that chart renders
//   K4 the widest chart is taken away: the others shrink
//   K5 (the charts long at rest) one of two equally wide charts changes: the other still holds the column
//   K6 a frame already asked for when the column is set anew does not put the old width back
//   K7 CONTROL a share made anew for the new ticker, as before: every chart renders, and the widths end the same
// ...and STANDING STILL while somebody looks (`still`, 2027-01-01: 12 of 168 swapped presses moved 21 to 134 ms after their picture):
//   K8 CONTROL the lasting share as it was: a typed ticker's flip draws the new picture at its own width, then moves it
//   K9 standing still: no chart is told a width, and no picture moves
//   K10 ...and settled, without one frame of the browser's, every column is what these three need
//   K11 settled in front of somebody: one step, in the same frame for all, and none when less would be won than asked
//   K12 (2027-01-01, seen on the live grid: 76, one frame at 60, then 66) ...also where the crosshair's own label is the widest one
import { memo, useMemo } from 'react'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'
import { installRecordingCanvas } from '../testing/stockChartLibraryTrace'
import { etUnix } from '../data/barStore/__fixtures__/seededSeries'

const S = vi.hoisted(() => ({ calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [], renders: [], ink: new Map() }))
vi.mock('lightweight-charts', async () => (await import('../testing/stockChartLibraryTrace')).recordingLibrary(S))
vi.mock('./chart/useNeighborFrames', async (orig) => {
  const real = await orig()
  return { ...real, useNeighborFrames: (o) => { S.renders.push(o.sym); return real.useNeighborFrames(o) } }   // (once per StockChart render)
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
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
const until = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await wait(20) } return false }

// the tickers, by the digits their prices take: the axis is as wide as its longest label
const PRICE = { WIDEA: 482_000, WIDEB: 733_000, MIDA: 5200, LOWA: 80, LOWB: 61, LOWC: 45, LOWD: 72, BUSY: 52 }
const VOLUME = { BUSY: 720_000_000 }   // (the room kept for the crosshair's label on its volume scale, "818.18M", is more than any label drawn here needs)
function rows(base, v = 1000) {
  const out = []
  let i = 0
  for (const d of ['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13']) {
    for (let m = 570; m < 960; m += 5, i++) {
      const c = base * (1 + Math.sin(i / 17) * 0.02)
      out.push({ t: etUnix(d, m), o: c, h: c * 1.002, l: c * 0.998, c, v })
    }
  }
  return out
}
let M, Board
beforeEach(async () => {
  Object.assign(S, { calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [], renders: [] })
  localStorage.clear()
  vi.stubGlobal('requestIdleCallback', (cb) => setTimeout(() => cb({ timeRemaining: () => 10, didTimeout: false }), 5))
  vi.stubGlobal('cancelIdleCallback', (h) => clearTimeout(h))
  vi.stubGlobal('fetch', vi.fn((url) => {
    const json = (body) => { const r = { ok: true, status: 200, headers: { get: () => null }, json: async () => body }; r.clone = () => r; return Promise.resolve(r) }
    const T = /\/api\/bars\/(\w+)\?tf=5(&|$)/.exec(String(url))?.[1]
    if (!T || !PRICE[T]) return json({})
    if (/[?&](to|since)=/.test(String(url))) return json({ ticker: T, tf: '5', bars: [], newest_bar_is_forming: false })
    return json({ ticker: T, tf: '5', bars: rows(PRICE[T], VOLUME[T]), newest_bar_is_forming: false })
  }))
  M = await loadWithBarStore(true, async () => ({
    StockChart: (await import('./StockChart')).default,
    ...(await import('./chart/axisFitContext')),
  }))
  installRecordingCanvas()
  // ...and what is drawn, by canvas: the library's own drawing calls
  const ctx = document.createElement('canvas').getContext('2d')
  HTMLCanvasElement.prototype.getContext = function () {
    return new Proxy({}, { get: (_t, k) => { if (k !== 'canvas' && k !== 'measureText') S.ink.set(this, (S.ink.get(this) || 0) + 1); return ctx[k] }, set: (_t, k, v) => { ctx[k] = v; return true } })
  }
  // each chart a memo, as a grid's cell is: it renders for its own ticker, or for a context it reads
  const Cell = memo(function Cell({ sym, vol }) {
    return <M.StockChart sym={sym} tf="5" backgroundWarm={false} forceExtendedHours={false} keepPresentOnSymbolChange carryDragPlacement={false} {...(vol ? { showVolume: true, volumeSeparatePane: true } : null)} />
  })
  Board = function Board({ syms, kept, still, vol }) {
    const sig = kept ? 'one' : syms.join()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `sig` is when the grid makes one
    const share = useMemo(() => (kept ? M.createKeptAxisShare({ still }) : M.createAxisShare()), [sig, kept, still])
    S.share = share
    return <M.AxisFitContext.Provider value><M.AxisShareContext.Provider value={share}>{syms.map((s, i) => <Cell key={i} sym={s} vol={vol} />)}</M.AxisShareContext.Provider></M.AxisFitContext.Provider>
  }
}, 90_000)
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

// the charts on the page as they stand there (the library is asked for each when its bars are in: a ticker seen before comes first)
const charts = () => S.charts.filter((c) => c.chartElement().isConnected)
  .sort((a, b) => (a.chartElement().compareDocumentPosition(b.chartElement()) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
const widths = () => charts().map((c) => c.priceScale('right').width())
const priceOf = (i) => { const c = [...S.live.values()].filter((x) => x.kind === 'candle' && x.chart === charts()[i]).at(-1); return c?.s.data().at(-1)?.close ?? null }
const near = (i, sym) => { const p = priceOf(i); return p != null && Math.abs(p / PRICE[sym] - 1) < 0.05 }

/** A board of charts up and at rest. `S.told[i]`: every width the library was given for chart i since. */
async function open(syms, { kept = true, still = false, vol = false, rest = 1200 } = {}) {
  const view = render(<Board syms={syms} kept={kept} still={still} vol={vol} />)
  expect(await until(() => charts().length === syms.length && syms.every((s, i) => near(i, s)), 20_000), `up: ${syms}`).toBe(true)
  await wait(rest)
  S.told = syms.map(() => [])
  charts().forEach((c, i) => {
    const set = c.applyOptions.bind(c)
    c.applyOptions = (o) => { const w = o?.rightPriceScale?.minimumWidth; if (w !== undefined) S.told[i].push(w); return set(o) }
  })
  S.renders.length = 0; S.ink.clear()
  return {
    async to(next, meanwhile = null) { await act(async () => { meanwhile?.(); view.rerender(<Board syms={next} kept={kept} still={still} vol={vol} />) }); expect(await until(() => next.every((s, i) => near(i, s)), 10_000), `shows ${next}`).toBe(true); await wait(1200) },
    close: () => { view.unmount() },
  }
}
const rendered = () => [...new Set(S.renders)].sort()
/** Which of the charts the library drew anything in since the board was at rest. */
const drew = () => charts().map((c) => [...c.chartElement().querySelectorAll('canvas')].some((el) => S.ink.has(el)))
const LONG = 7000   // (past the first seconds in which every chart measures again and again)
/** The one width of a board opened on these tickers. */
async function widthOf(syms, opts) {
  const b = await open(syms, opts)
  const w = widths()
  b.close()
  expect(new Set(w).size, `one width: ${w}`).toBe(1)
  return w[0]
}

describe('three charts with one price-axis width', () => {
  it('K1 a ticker no wider than the column: one chart renders, no other column is touched', async () => {
    const low = await widthOf(['LOWA', 'LOWB', 'LOWC'])
    const b = await open(['WIDEA', 'LOWA', 'LOWB'])
    const was = widths()
    expect(was[1], 'NON-VACUITY: the wide ticker sets the column').toBeGreaterThan(low)
    await b.to(['WIDEA', 'LOWC', 'LOWB'])
    expect(rendered()).toEqual(['LOWC'])
    expect(drew(), 'the library draws in that one alone').toEqual([false, true, false])
    expect(S.told[0]).toEqual([])
    expect(S.told[2]).toEqual([])
    expect(widths()).toEqual(was)
  }, 120_000)

  it('K2 the widest one changes to a narrower ticker: every column shrinks to what these three need', async () => {
    const want = await widthOf(['LOWC', 'LOWA', 'MIDA'])
    const b = await open(['WIDEA', 'LOWA', 'MIDA'])
    expect(widths()[0], 'NON-VACUITY').toBeGreaterThan(want)
    await b.to(['LOWC', 'LOWA', 'MIDA'])
    expect(rendered()).toEqual(['LOWC'])
    expect(widths()).toEqual([want, want, want])
  }, 120_000)

  it('K3 a wider ticker widens every column, and renders alone', async () => {
    const want = await widthOf(['LOWA', 'WIDEA', 'LOWB'])
    const b = await open(['LOWA', 'LOWC', 'LOWB'], { rest: LONG })
    expect(widths()[0], 'NON-VACUITY').toBeLessThan(want)
    await b.to(['LOWA', 'WIDEA', 'LOWB'])
    expect(rendered()).toEqual(['WIDEA'])
    expect(widths()).toEqual([want, want, want])
  }, 120_000)

  it('K4 the widest one is taken away: the others shrink', async () => {
    const want = await widthOf(['LOWA', 'LOWB'])
    const b = await open(['LOWA', 'LOWB', 'WIDEA'])
    const [a, c] = charts()
    await b.to(['LOWA', 'LOWB'])
    expect([a, c].map((x) => x.priceScale('right').width())).toEqual([want, want])
    expect(rendered()).toEqual([])
  }, 120_000)

  it('K5 one of two equally wide charts changes: the other holds the column', async () => {
    const b = await open(['WIDEA', 'LOWA', 'WIDEB'], { rest: LONG })
    const was = widths()
    await b.to(['WIDEA', 'LOWA', 'LOWC'])
    expect(widths(), 'the third changed').toEqual(was)
    await b.to(['WIDEA', 'LOWA', 'WIDEB'])
    await wait(LONG)
    await b.to(['LOWB', 'LOWA', 'WIDEB'])
    expect(widths(), 'the first changed').toEqual(was)
  }, 120_000)

  it('K6 a chart that was about to say its width when the column is set anew says the new one', async () => {
    const want = await widthOf(['LOWC', 'LOWA', 'MIDA'])
    const ticks = [], real = globalThis.setInterval   // (each chart's own: it asks for a frame, and measures there)
    const spy = vi.spyOn(globalThis, 'setInterval').mockImplementation((fn, ms, ...a) => { if (ms === 750) ticks.push(fn); return real(fn, ms, ...a) })
    const b = await open(['WIDEA', 'LOWA', 'MIDA'])
    expect(ticks.length, 'NON-VACUITY').toBeGreaterThanOrEqual(3)
    await b.to(['LOWC', 'LOWA', 'MIDA'], () => { for (const tick of [...ticks]) tick() })
    spy.mockRestore()
    expect(widths()).toEqual([want, want, want])
  }, 120_000)

  it('K7 CONTROL a new share for the new ticker: every chart renders, to the same widths', async () => {
    const b = await open(['WIDEA', 'LOWA', 'LOWB'], { kept: false })
    const was = widths()
    await b.to(['WIDEA', 'LOWC', 'LOWB'])
    expect(rendered()).toEqual(['LOWB', 'LOWC', 'WIDEA'])
    expect(drew(), 'every one of them drawn').toEqual([true, true, true])
    expect(S.told[0]).toContain(0)
    expect(widths()).toEqual(was)
  }, 120_000)
})

/** The widths the charts stood at on screen from now on, one entry a change: read behind each frame, when all that asked for it have drawn. */
function watchWidths() {
  const seen = []
  let on = true
  const look = () => {
    if (!on) return
    const w = widths()
    if (seen.at(-1)?.join() !== w.join()) seen.push(w)
    requestAnimationFrame(() => setTimeout(look, 0))
  }
  requestAnimationFrame(() => setTimeout(look, 0))
  return () => { on = false; return seen }
}

describe('the column while somebody looks', () => {
  // A typed ticker's flip, as the share hears of it (charts/grid/CellChartLayers): the new ticker's chart has been drawn, hidden; the one
  // it replaces set the column, and says it is gone. LOWC is the chart now in front, and MIDA beside it needs more room than it does.
  async function flip(still) {
    const b = await open(['LOWC', 'LOWA', 'MIDA'], { still }), left = {}
    const need = widths()
    act(() => { S.share.report(left, 120) })
    await wait(200)
    expect(widths(), 'the one that leaves set the column').toEqual([120, 120, 120])
    S.told.forEach((t) => { t.length = 0 })
    const stop = watchWidths()
    await wait(100)   // (seen at rest before the press)
    act(() => { S.share.drop(left) })
    await wait(1200)
    const seen = stop()
    b.close()
    return { seen, need: need[0], told: S.told }
  }

  it('K8 CONTROL the lasting share as it was: the new picture is drawn at its own width, then moved', async () => {
    const own = await widthOf(['LOWC'])
    const { seen, need, told } = await flip(false)
    expect(own, 'NON-VACUITY').toBeLessThan(need)
    expect(seen).toEqual([[120, 120, 120], [own, own, need], [need, need, need]])
    expect(told.map((t) => t[0]), 'every column was set to nothing').toEqual([0, 0, 0])
  }, 120_000)

  it('K9 standing still: no column is touched, no picture moves, by a flip or by another ticker on the widest chart', async () => {
    const { seen, told } = await flip(true)
    expect(seen).toEqual([[120, 120, 120]])
    expect(told).toEqual([[], [], []])
    const b = await open(['WIDEA', 'LOWA', 'LOWB'], { still: true, rest: LONG })
    const [w] = widths()
    const stop = watchWidths()
    await b.to(['LOWC', 'LOWA', 'LOWB'])
    expect(stop()).toEqual([[w, w, w]])
    expect([S.told[0].filter((x) => x !== w), S.told[1], S.told[2]]).toEqual([[], [], []])   // (the new ticker's own options name the width it has)
    expect(rendered()).toEqual(['LOWC'])
  }, 120_000)

  it('K10 settled with no frame of the browser: every column is what these three need', async () => {
    const want = await widthOf(['LOWC', 'LOWA', 'MIDA'])
    const b = await open(['WIDEA', 'LOWA', 'MIDA'], { still: true })
    const [w] = widths()
    await b.to(['LOWC', 'LOWA', 'MIDA'])
    expect([want < w, widths()], 'NON-VACUITY').toEqual([true, [w, w, w]])
    const held = []   // (a page in the background: what asks for a frame gets the one of the return)
    const frames = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((f) => held.push(f))
    try { act(() => { S.share.settle() }) } finally { frames.mockRestore() }
    expect(S.share.get()).toBe(want)
    expect(S.told.map((t) => t.at(-1)), 'every chart is given it').toEqual([want, want, want])
    act(() => { for (const f of held) f(performance.now()) })
    expect(widths(), 'the first frame of the return').toEqual([want, want, want])
    expect(rendered()).toEqual(['LOWC'])
  }, 120_000)

  it('K11 settled in front of somebody: one step for all, or none', async () => {
    const b = await open(['WIDEA', 'LOWA', 'MIDA'], { still: true })
    const [w] = widths()
    await b.to(['LOWC', 'LOWA', 'MIDA'])
    await wait(LONG)
    const seen = watchWidths()
    await act(async () => { await new Promise((r) => setTimeout(r, 100)); S.share.settle(4); await new Promise((r) => setTimeout(r, 1000)) })
    const [want] = widths()
    expect(want).toBeLessThan(w - 3)
    expect(seen()).toEqual([[w, w, w], [want, want, want]])
    b.close()
    const c = await open(['WIDEA', 'LOWA', 'MIDA'], { still: true })
    await c.to(['LOWC', 'LOWA', 'MIDA'])
    const stop = watchWidths()
    await act(async () => { await new Promise((r) => setTimeout(r, 100)); S.share.settle(w - want + 1); await new Promise((r) => setTimeout(r, 1000)) })
    expect(stop()).toEqual([[w, w, w]])
  }, 120_000)

  it('K12 one step also where the crosshair\'s own label needs the most room', async () => {
    const want = await widthOf(['LOWC', 'LOWA', 'BUSY'], { vol: true })
    expect(want, 'NON-VACUITY: wider than the prices need').toBeGreaterThan(await widthOf(['LOWC', 'LOWA', 'LOWB'], { vol: true }))
    const b = await open(['WIDEA', 'LOWA', 'BUSY'], { still: true, vol: true })
    const [w] = widths()
    await b.to(['LOWC', 'LOWA', 'BUSY'])
    await wait(LONG)
    const seen = watchWidths()
    await act(async () => { await new Promise((r) => setTimeout(r, 100)); S.share.settle(4); await new Promise((r) => setTimeout(r, 1000)) })
    expect(seen()).toEqual([[w, w, w], [want, want, want]])
  }, 120_000)
})
