// A LINE THAT ENDS PAST THE LAST CANDLE STAYS WHERE IT WAS DRAWN when new candles come (2026-12-29), and so does its alert.
//   T1  5 minutes, an hour of candles later: the line's price at one and the same candle     T2  CONTROL both ends on candles
//   T3  daily, ten candles later                       T4  the alert on T1's line: its level and the line, at once and an hour later
//   T5  its candle is older than the rows loaded: the line stands where it will when they join
//   O1 to O4  the same for a line whose left end is older than the first rows: 5 minutes, CONTROL inside them, a ray, daily
//   T6  drawn on 5 minutes, shown on 15: it ends at the same moment
// The real chart on the real library (a stubbed canvas); the line is read off the strokes of the drawing layer's own canvas and
// turned into a price by the library itself. (Reviewer's test, 2026-12-29.) All prices are synthetic.
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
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

const server = { alerts: [], posts: [], patches: [], reads: 0 }
beforeEach(async () => {
  localStorage.clear(); localStorage.setItem('uct.renderwindow.off', '1')
  Object.assign(S, { calls: [], n: 0, chart: null, charts: [] }); S.ids.clear(); S.live.clear()
  Object.assign(server, { alerts: [], posts: [], patches: [], reads: 0 })
  installRecordingCanvas(); recordCanvases(); _resetBoundAlertSync()
  vi.stubGlobal('fetch', vi.fn((url, init) => {
    const alerts = /watchlist-alerts/.test(String(url)), method = init?.method || 'GET'
    if (alerts && method === 'POST') { const b = JSON.parse(init.body); server.posts.push(b); server.alerts = [{ id: 'a1', is_active: 1, ...b }] }
    if (alerts && method === 'PATCH') { const b = JSON.parse(init.body); server.patches.push(b); server.alerts = server.alerts.map((a) => ({ ...a, ...b })) }
    if (alerts && method === 'GET') server.reads += 1
    const body = alerts && method === 'GET' ? server.alerts.map((a) => ({ ...a })) : { ok: true, id: 'a1' }
    return Promise.resolve({ ok: true, status: 200, headers: { get: () => 'application/json' }, clone() { return this }, json: async () => body, text: async () => JSON.stringify(body) })
  }))
  await mutate(() => true, undefined, { revalidate: false })
})
afterEach(() => { cleanup(); drawingsStore.clearAll('AAA'); localStorage.clear() })

const { default: StockChart } = await import('./StockChart')
const { mergeChartSettings } = await import('./chart/chartDefaults')
const { fromChartTime } = await import('./chart/barTime')
const drawingsStore = await import('./chart/drawingsStore')
const { _resetBoundAlertSync } = await import('./chart/useBoundDrawingAlerts')

const CS = mergeChartSettings(null)
const row = (t, i) => { const c = 105 + 3 * Math.sin(i / 9); return { t, o: c - 0.1, h: c + 0.5, l: c - 0.5, c, v: 1000 } }
// four regular sessions (Mon 2026-11-09 to Thu 2026-11-12, New York = UTC-5), 09:30 on, every five minutes; the last one is cut
const FIVES = [9, 10, 11, 12].flatMap((d, k) => Array.from({ length: 78 }, (_, i) => row(Date.UTC(2026, 10, d, 14, 30) / 1000 + i * 300, k * 78 + i))).slice(0, 276)
const DAILY = Array.from({ length: 150 }, (_, i) => row(new Date(Date.UTC(2026, 5, 1 + i)).toISOString().slice(0, 10), i))
const line = (rows, n, future, more) => ({
  type: 'trendline', color: '#ff00ff', lineWidth: 2, lineStyle: 'solid', tb: 'unix',
  points: [{ time: rows[n - 20].t, price: 100 }, { time: rows[n - 1].t, price: 110, ...(future ? { futureBars: 10, ...more } : {}) }],
})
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
const Page = ({ tf, rows }) => <StockChart sym="AAA" tf={tf} barsOverride={rows} settingsOverride={CS} showDrawingTools />
const open = async (tf, rows) => {
  const h = render(<Page tf={tf} rows={rows} />)
  await waitFor(() => expect(held(), 'the candles this chart draws').toBe(rows.length), { timeout: 10000 })
  await wait(600)
  expect(strokes(), 'NON-VACUITY: the line is drawn').not.toBeNull()
  return h
}
const grow = async (h, tf, rows) => {
  h.rerender(<Page tf={tf} rows={rows} />)
  await waitFor(() => expect(held()).toBe(rows.length), { timeout: 10000 })
  await wait(600)
}

for (const [name, what, tf, all, n, future] of [
  ['T1', '5-minute chart, an hour later', '5', FIVES, 264, true],
  ['T2', 'CONTROL both ends on candles, an hour later', '5', FIVES, 264, false],
  ['T3', 'daily chart, ten candles later', 'D', DAILY, 140, true],
]) {
  it(`${name} ${what}: the line's price at the same candle`, async () => {
    act(() => { drawingsStore.addDrawing('AAA', line(all, n, future)) })
    const h = await open(tf, all.slice(0, n))
    const before = lineAt(n - 1)
    await grow(h, tf, all)
    const after = lineAt(n - 1)
    expect(after).toBeCloseTo(before, 1)
  }, 60000)
}

it('T4 the alert set on the line: its level and the line, at the newest candle, at once and an hour later', async () => {
  const n = 264
  act(() => { drawingsStore.addDrawing('AAA', line(FIVES, n, true)) })
  const h = await open('5', FIVES.slice(0, n))
  const id = drawingsStore.getSnapshot('AAA').drawings[0].id
  await act(async () => { window.dispatchEvent(new CustomEvent('uct:drawing-alert', { detail: { sym: 'AAA', drawingId: id, direction: 'above' } })) })
  await waitFor(() => expect(server.posts).toHaveLength(1))
  await wait(400)
  // the server's own sum (watchlist_alert_service._alert_level_now)
  const alertAt = (i) => { const a = server.alerts[0], t = fromChartTime(candles().dataByIndex(i).time); return a.anchor_p1 + ((a.anchor_p2 - a.anchor_p1) * (t - a.anchor_t1)) / (a.anchor_t2 - a.anchor_t1) }
  const at0 = { alert: alertAt(n - 1), line: lineAt(n - 1) }
  await grow(h, '5', FIVES)
  await act(async () => { await mutate('/api/watchlist-alerts') })      // the list's own poll, once a minute
  await wait(600)
  const at1 = { alert: alertAt(FIVES.length - 1), line: lineAt(FIVES.length - 1) }
  expect(at0.alert, 'NON-VACUITY: right when it is set').toBeCloseTo(at0.line, 0)
  expect(server.reads, 'NON-VACUITY: the list was read again').toBeGreaterThan(1)
  expect(at1.alert).toBeCloseTo(at1.line, 0)
  expect(server.patches, 'nobody moved it').toEqual([])
}, 90000)

it('T5 its candle is older than the rows loaded: the line stands where it will when they join', async () => {
  act(() => { drawingsStore.addDrawing('AAA', line(FIVES, 205, true)) })
  const h = await open('5', FIVES.slice(208))
  const before = lineAt(212 - 208)
  await grow(h, '5', FIVES)
  expect(lineAt(212)).toBeCloseTo(100 + (10 * (212 - 185)) / 29, 1)
  expect(before, 'the first picture').toBeCloseTo(lineAt(212), 1)
}, 60000)

for (const [name, what, tf, all, first, i1, i2, type, end = 110] of [
  ['O1', 'the left end is older than the first rows', '5', FIVES, 76, 20, 270, 'trendline'],
  ['O2', 'CONTROL both ends inside the first rows', '5', FIVES, 76, 90, 270, 'trendline'],
  ['O3', 'a ray with an old start', '5', FIVES, 76, 20, 200, 'ray', 104],
  ['O4', 'daily, the left end is older', 'D', DAILY, 50, 10, 145, 'trendline'],
]) {
  it(`${name} ${what}: the line does not move when the older rows join`, async () => {
    act(() => { drawingsStore.addDrawing('AAA', { type, color: '#ff00ff', lineWidth: 2, lineStyle: 'solid', tb: 'unix', points: [{ time: all[i1].t, price: 100 }, { time: all[i2].t, price: end }] }) })
    const h = await open(tf, all.slice(first))
    const seen = all.length - 50   // (a candle on screen in both pictures)
    const before = lineAt(seen - first)
    await grow(h, tf, all)
    const after = lineAt(seen)
    expect(all.length - 1 - S.chart.timeScale().getVisibleLogicalRange().from, 'NON-VACUITY: that candle is on screen').toBeGreaterThan(50)
    expect(after, 'NON-VACUITY: right in the end').toBeCloseTo(100 + ((end - 100) * (seen - i1)) / (i2 - i1), 0)
    expect(before, 'the first picture').toBeCloseTo(after, 1)
  }, 60000)
}

it('T6 drawn on 5 minutes, shown on 15: the same end', async () => {
  const quarter = FIVES.filter((_, i) => i % 3 === 0)
  act(() => { drawingsStore.addDrawing('AAA', line(FIVES, 264, true, { futureTf: '5' })) })
  await open('15', quarter.slice(0, 88))
  // ten bars of five minutes after candle 263: 5-minute candle 273, the 15-minute candle 91 at most (the line ends on a candle)
  const [, x] = strokes()[1], at = S.chart.timeScale().coordinateToLogical(x)
  expect(Math.round(at)).toBeGreaterThanOrEqual(90)
  expect(Math.round(at)).toBeLessThanOrEqual(91)
}, 60000)
