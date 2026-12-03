// ⚡ ONE PRICE-AXIS WIDTH FOR EVERY CHART (2026-12-02, the speed rig's press trace: ~47 ms per press at 4x CPU was the
// library's follow-up frames after the price axis re-measured to a new width). chart/axisWidth.js holds the rule.
//
// The REAL StockChart on the REAL library (the production build as the build patches it, src/testing/chartLibraryBuilds),
// with the canvas measuring text as the shipped axis face does (its glyph advances, below), so the library sizes the
// axis column exactly as it does for a member:
//   W1  a /charts widget (the host passes its old 60 px floor) keeps ONE column width from a $5 symbol to a $12,345.67
//       one: the axis never re-measures to a new width between symbols (master: 60 -> 70, a re-layout per press);
//   W2  that width holds the long label: the library's own width for what it shows (the pin taken off) is no wider,
//       so nothing is clipped and nothing grows; and the short label's chart is not narrower (one column);
//   W3  the rule fits every realistic label (a 5-digit price, a negative percentage, the volume pane's abbreviations)
//       at every scale text size, by the library's own width formula and the face's advances.
// Synthetic prices only.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'
import { axisPinWidth, libraryAxisWidthFor, WIDEST_AXIS_LABELS, AXIS_PIN_AT_11 } from './chart/axisWidth'

vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))
vi.mock('../utils/barsIDB', async (orig) => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))

// The axis face's advances (public/fonts/instrument-sans-v4-latin-tab.woff2, read with fontTools: em units of 1000,
// the default 400 weight); anything else a generous 0.7 em.
const ADV = { '0': 600, '1': 600, '2': 600, '3': 600, '4': 600, '5': 600, '6': 600, '7': 600, '8': 600, '9': 600,
  '.': 255, ',': 255, '-': 506, '%': 600, K: 692, M: 906, B: 636, ' ': 200, $: 608 }
const textWidth = (s, px) => [...String(s)].reduce((w, c) => w + (ADV[c] ?? 700), 0) / 1000 * px

const S = vi.hoisted(() => ({ chart: null }))
vi.mock('lightweight-charts', async () => {
  const builds = await import('../testing/chartLibraryBuilds')
  builds.stubCanvasForChartLibrary()
  // ...with a context that measures text as the face does, at the font the library sets
  const base = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = function (...a) {
    const ctx = base.apply(this, a)
    let font = '11px sans-serif'
    return new Proxy(ctx, {
      get: (t, k) => {
        if (k === 'font') return font
        if (k === 'measureText') return (s) => ({ width: textWidth(s, Number(/([\d.]+)px/.exec(font)?.[1] || 11)), actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 })
        return t[k]
      },
      set: (t, k, v) => { if (k === 'font') font = String(v); return true },
    })
  }
  const lib = (await builds.loadChartLibraryBuilds()).patched
  const createChart = (el, options) => {
    const chart = lib.createChart(el, { ...(options || {}), autoSize: false, width: 900, height: 500 })
    S.chart = chart
    return chart
  }
  return { ...lib, createChart }
})

// Tue 2026-09-22 13:17 ET
const clock = pinWallClock('2026-09-22T17:17:05Z')
afterAll(() => clock.restore())
const et = (h, m) => Math.floor(Date.UTC(2026, 8, 22, h + 4, m) / 1000)
const PRICE = { LOW: 5.12, HIGH: 12345.67 }
const rows = (p) => {
  const out = []
  for (let t = et(9, 30), i = 0; t <= et(13, 16); t += 60, i++) {
    const c = +(p * (1 + Math.sin(i / 9) * 0.004)).toFixed(2)
    out.push({ t, o: c, h: +(c * 1.001).toFixed(2), l: +(c * 0.999).toFixed(2), c, v: 1000 + (i % 7) * 100 })
  }
  return out
}
function stubFetch() {
  vi.stubGlobal('fetch', vi.fn((url) => {
    const m = /\/api\/bars\/([A-Z]+)/.exec(String(url))
    if (!m || !PRICE[m[1]]) return Promise.resolve({ ok: true, status: 200, json: async () => ({}) })
    const body = { ticker: m[1], tf: '1', bars: rows(PRICE[m[1]]) }
    return Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body })
  }))
}
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
const axisWidth = () => S.chart.priceScale('right').width()

describe('one price-axis width for every chart', () => {
  let M
  beforeAll(async () => {
    stubFetch()
    M = await loadWithBarStore(true, async () => ({ StockChart: (await import('./StockChart')).default }))
  }, 30_000)
  afterAll(() => cleanup())

  it('W1/W2 a /charts widget keeps one axis width from a $5 symbol to a $12,345.67 one, and it holds the long label', async () => {
    // (axisFloor 60: what the /charts widget passed; a host floor can only raise the pin now)
    const el = (sym) => <M.StockChart sym={sym} tf="1" backgroundWarm={false} axisFloor={60} />
    const R = render(el('LOW'))
    await wait(1200)
    const low = axisWidth()
    R.rerender(el('HIGH'))
    await wait(1200)
    const high = axisWidth()
    expect(Math.abs(S.chart.panes()[0].getSeries().find((s) => s.seriesType() === 'Candlestick').data().at(-1).close - PRICE.HIGH) / PRICE.HIGH,
      'non-vacuity: the long-label symbol is drawn').toBeLessThan(0.01)
    expect(high, `the column does not re-measure between symbols (${low} -> ${high})`).toBe(low)
    expect(high, 'the pin at 11 px scale text').toBe(axisPinWidth(11))
    // W2: the library's own width for what it shows now, with the pin taken off, is no wider (nothing clipped, nothing grows)
    S.chart.applyOptions({ rightPriceScale: { minimumWidth: 0 } })
    await wait(100)
    const own = axisWidth()
    expect(own, 'non-vacuity: the long label needs more than the 60 px floor').toBeGreaterThan(60)
    expect(own, `the library's own width for the long label (${own}) fits the pin (${high})`).toBeLessThanOrEqual(high)
    R.unmount()
  }, 30_000)

  it('W3 the rule fits every realistic label at every scale text size, by the library\'s own width formula', () => {
    for (const fs of [10, 11, 12, 13, 14, 16, 18]) {
      const pin = axisPinWidth(fs)
      for (const label of WIDEST_AXIS_LABELS) {
        const need = libraryAxisWidthFor(textWidth(label, fs), fs)
        expect(need, `${label} at ${fs} px needs ${need}, the pin is ${pin}`).toBeLessThanOrEqual(pin)
      }
    }
    expect(axisPinWidth(11)).toBe(AXIS_PIN_AT_11)
    expect(libraryAxisWidthFor(textWidth('12345.67', 11), 11), 'CONTROL: a 5-digit price out-grows the old 60 px widget floor').toBeGreaterThan(60)
    expect(libraryAxisWidthFor(textWidth('5.12', 11), 11), 'CONTROL: a short label sits well inside the pin').toBeLessThan(axisPinWidth(11))
  })
})
