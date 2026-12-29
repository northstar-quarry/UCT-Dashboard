// WHERE THE CHART DRAWS A SLOPED LINE AT ITS NEWEST CANDLE, against the cases the server's alert level is held to
// (tests/fixtures/alert_candles.json, read by tests/test_alert_candles.py as well): the same line, the same candle, the same
// price, over a night, a weekend, a holiday, a half day, in extended hours, on timeframes made of others, on days, weeks and
// months, and for a line whose end is still to come. And what the page tells the server of that line (`candle_mark`).
// The real chart on the real library (a stubbed canvas), as in StockChart.futurePoint.test.jsx. All prices are synthetic.
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { mutate } from 'swr'
import { installRecordingCanvas } from '../testing/stockChartLibraryTrace'
import { loadWithBarStore } from '../testing/barStoreModes'

const S = vi.hoisted(() => ({ calls: [], n: 0, ids: new Map(), live: new Map(), chart: null, charts: [] }))
vi.mock('lightweight-charts', async () => (await import('../testing/stockChartLibraryTrace')).recordingLibrary(S))
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', async () => {
  const { createContext } = await import('react')
  const me = { user: { id: 'u1' }, plan: 'pro', isPaid: true, loading: false }
  return { useAuth: () => me, useIsPaid: () => true, AuthContext: createContext(me) }
})
vi.mock('./chart/ChartToolbar', async (orig) => {
  const { forwardRef } = await import('react')
  return { ...(await orig()), default: forwardRef(function Bar() { return null }) }
})

const realRect = Element.prototype.getBoundingClientRect
const realContext = HTMLCanvasElement.prototype.getContext
beforeAll(() => {
  Element.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 900, bottom: 500, width: 900, height: 500, x: 0, y: 0, toJSON() {} })
})
afterAll(() => { Element.prototype.getBoundingClientRect = realRect; HTMLCanvasElement.prototype.getContext = realContext; vi.unstubAllGlobals() })

/** Every canvas keeps the calls of its last picture (from its last clearRect). */
function recordCanvases() {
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
            ops.push([String(k), ...x])
            return v(...x)
          }
        },
        set: (_t, k, v) => { ops.push([`${String(k)}=`, typeof v === 'object' ? '?' : v]); c[k] = v; return true },
      })
    }
    return this.__ctx
  }
}
/** The saved line's two ends on the drawing layer's canvas, in pixels. */
const strokes = () => {
  for (const c of document.querySelectorAll('canvas')) {
    if (c.closest('.tv-lightweight-charts') || !c.__ops || c.style.zIndex !== '4') continue
    const from = c.__ops.findIndex((o) => o[0] === 'strokeStyle=' && /ff00ff/i.test(String(o[1])))
    if (from < 0) continue
    const st = c.__ops.slice(from).filter((o) => o[0] === 'moveTo' || o[0] === 'lineTo')
    if (st.length >= 2) return st
  }
  return null
}

beforeEach(async () => {
  localStorage.clear(); localStorage.setItem('uct.renderwindow.off', '1')
  Object.assign(S, { calls: [], n: 0, chart: null, charts: [] }); S.ids.clear(); S.live.clear()
  installRecordingCanvas(); recordCanvases(); _resetBoundAlertSync()
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, status: 200, headers: { get: () => 'application/json' }, clone() { return this }, json: async () => ({}), text: async () => '{}' })))
  await mutate(() => true, undefined, { revalidate: false })
})
afterEach(() => { cleanup(); for (const sym of ['AAA', 'BTCUSD']) drawingsStore.clearAll(sym); localStorage.clear() })

// (the bar store on, as members have it: the older path waits for a fetch on a timeframe made of others, handed rows or not)
const { StockChart, mergeChartSettings, fromChartTime, toChartTime, drawingsStore, anchorsForDrawing, _resetBoundAlertSync, __barStore } = await loadWithBarStore(true, async () => ({
  StockChart: (await import('./StockChart')).default,
  drawingsStore: await import('./chart/drawingsStore'),
  ...(await import('./chart/chartDefaults')),
  ...(await import('./chart/barTime')),
  ...(await import('./chart/drawingAlertAnchors')),
  ...(await import('./chart/useBoundDrawingAlerts')),
}))
it('CONTROL the bar store is on', () => { expect(__barStore).toBe(true) })

const CS = mergeChartSettings(null)
const row = (t, i) => { const c = 105 + 3 * Math.sin(i / 9); return { t, o: c - 0.1, h: c + 0.5, l: c - 0.5, c, v: 1000 } }
const wait = (ms) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const candles = () => [...S.live.values()].find((e) => e.kind === 'candle')?.s
const held = () => (candles()?.data() || []).filter((r) => r.close != null).length
/** The drawn line's price at candle `i`. */
const lineAt = (i) => {
  const st = strokes()
  if (!st) return null
  const x = S.chart.timeScale().logicalToCoordinate(i)
  const [, x0, y0] = st[0], [, x1, y1] = st[1]
  return candles().coordinateToPrice(y0 + ((x - x0) * (y1 - y0)) / (x1 - x0))
}
const Page = ({ sym, tf, rows, ext }) => <StockChart sym={sym} tf={tf} barsOverride={rows} settingsOverride={CS} forceExtendedHours={ext} showDrawingTools />
const open = async (sym, tf, rows, ext) => {
  render(<Page sym={sym} tf={tf} rows={rows} ext={ext} />)
  await waitFor(() => expect(held(), 'the candles this chart draws').toBe(rows.length), { timeout: 10000 })
  await wait(600)
  expect(strokes(), 'NON-VACUITY: the line is drawn').not.toBeNull()
}
const { cases } = JSON.parse(readFileSync('../tests/fixtures/alert_candles.json', 'utf8'))

for (const c of cases) {
  it(`${c.name} (${c.chart})`, async () => {
    const times = c.rows || c.days.flatMap(([t, n, step]) => Array.from({ length: n }, (_, i) => t + i * step))
    const rows = times.slice(0, c.candle + 1).map(row), [tf, hours] = c.chart.split(':'), sym = c.sym || 'AAA'
    const end = c.to > c.made ? { time: times[c.made], price: c.p2, futureBars: c.to - c.made, futureTf: tf } : { time: times[c.to], price: c.p2 }
    const d = { type: 'trendline', color: '#ff00ff', lineWidth: 2, lineStyle: 'solid', tb: 'unix', points: [{ time: times[c.from], price: c.p1 }, end] }
    // what the page says when the alert is set
    const said = (bars) => anchorsForDrawing(d, { bars, tf, etOffset: fromChartTime }).candle_mark
    expect(said(rows.slice(0, c.made + 1))).toBe(c.mark)
    if (c.made - c.from > 9 && !c.within) expect(said(rows.slice(c.from + 1, c.made + 1)), 'its first end is older than the rows loaded').toBe(c.mark)
    // where the chart draws the line at the later moment
    act(() => { drawingsStore.addDrawing(sym, d) })
    await open(sym, tf, rows, hours === 'ext')
    expect(lineAt(c.candle), 'the line at the newest candle').toBeCloseTo(c.price, 1)
  }, 60000)
}

const FIVES = Array.from({ length: 78 }, (_, i) => row(1794925800 + i * 300, i))
it('an old line of the Agent, its times off by the New York shift: the same words', () => {
  const said = (first, more) => anchorsForDrawing({ type: 'trendline', points: [{ time: first, price: 100 }, { time: FIVES[9].t, price: 101 }], ...more }, { bars: FIVES, tf: '5', etOffset: fromChartTime }).candle_mark
  expect(said(toChartTime(FIVES[0].t), {})).toBe(said(FIVES[0].t, { tb: 'unix' }))
})

it('nothing is said of a line this chart cannot place', () => {
  const DAYS = ['2026-11-16', '2026-11-17', '2026-11-18'].map(row)
  const said = (points, bars, tf) => 'candle_mark' in anchorsForDrawing({ type: 'trendline', tb: 'unix', points }, { bars, tf, etOffset: fromChartTime })
  const five = [{ time: FIVES[3].t, price: 100 }, { time: FIVES[9].t, price: 101 }], day = [{ time: '2026-11-16', price: 100 }, { time: '2026-11-17', price: 101 }]
  expect(said(five, FIVES, '5')).toBe(true)
  expect(said(day, DAYS, 'D')).toBe(true)
  expect(said(five, DAYS, 'D'), 'a five-minute line on daily candles').toBe(false)
  expect(said(day, FIVES, '5'), 'a daily line on five-minute candles').toBe(false)
  const toCome = (p) => [p[0], { ...p[1], futureBars: 6 }]
  expect(said(toCome(five), FIVES, '5')).toBe(true)
  expect(said(toCome(five), DAYS, 'D'), 'nor one whose end is still to come').toBe(false)
  expect(said(toCome(day), FIVES, '5'), 'nor the other way round').toBe(false)
  expect(said(day, [], 'D'), 'no candles yet').toBe(false)
  expect(said([five[0], { time: five[0].time, price: 103 }], FIVES, '5'), 'both ends on one candle').toBe(false)
})
