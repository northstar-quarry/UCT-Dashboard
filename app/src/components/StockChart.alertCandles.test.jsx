// WHERE THE CHART DRAWS A SLOPED LINE AT ITS NEWEST CANDLE, against the cases the server's alert level is held to
// (tests/fixtures/alert_candles.json, read by tests/test_alert_candles.py as well): the same line, the same candle, the same
// price, over a night, a weekend, a holiday, a half day, in extended hours and on daily candles. And what the page tells the
// server of that line: the chart it stands on, and the candles between its ends.
// The real chart on the real library (a stubbed canvas), as in StockChart.futurePoint.test.jsx. All prices are synthetic.
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { mutate } from 'swr'
import { installRecordingCanvas } from '../testing/stockChartLibraryTrace'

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
afterEach(() => { cleanup(); drawingsStore.clearAll('AAA'); localStorage.clear() })

const { default: StockChart } = await import('./StockChart')
const { mergeChartSettings } = await import('./chart/chartDefaults')
const { fromChartTime } = await import('./chart/barTime')
const drawingsStore = await import('./chart/drawingsStore')
const { anchorsForDrawing } = await import('./chart/drawingAlertAnchors')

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
const Page = ({ tf, rows, ext }) => <StockChart sym="AAA" tf={tf} barsOverride={rows} settingsOverride={CS} forceExtendedHours={ext} showDrawingTools />
const open = async (tf, rows, ext) => {
  render(<Page tf={tf} rows={rows} ext={ext} />)
  await waitFor(() => expect(held(), 'the candles this chart draws').toBe(rows.length), { timeout: 10000 })
  await wait(600)
  expect(strokes(), 'NON-VACUITY: the line is drawn').not.toBeNull()
}
const { cases } = JSON.parse(readFileSync('../tests/fixtures/alert_candles.json', 'utf8'))

for (const c of cases) {
  it(`${c.name} (${c.clock})`, async () => {
    const times = c.rows || c.days.flatMap(([t, n]) => Array.from({ length: n }, (_, i) => t + i * c.step))
    const rows = times.slice(0, c.candle + 1).map(row), [tf, hours] = c.clock.split(':')
    const d = { type: 'trendline', color: '#ff00ff', lineWidth: 2, lineStyle: 'solid', tb: 'unix', points: [{ time: times[c.from], price: c.p1 }, { time: times[c.to], price: c.p2 }] }
    act(() => { drawingsStore.addDrawing('AAA', d) })
    await open(tf, rows, hours === 'ext')
    expect(lineAt(c.candle), 'the line at the newest candle').toBeCloseTo(c.price, 1)
    expect(anchorsForDrawing(d, { bars: rows, tf, etOffset: fromChartTime })).toMatchObject({ candle_clock: c.clock, anchor_bars: c.to - c.from, anchor_p1: c.p1, anchor_p2: c.p2 })
  }, 60000)
}
