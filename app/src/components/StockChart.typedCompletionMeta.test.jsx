// app/src/components/StockChart.typedCompletionMeta.test.jsx
//
// (2026-12-11, typed-switch requests on live production: a completion named for a half-typed text, XLC for "XL", got the
// hidden chart's research, delisted, markers, ticker-meta, ipo and single-stock-ETF requests for a ticker never opened)
// A HIDDEN LAYER HOLDING A TYPED COMPLETION THE TEXT HAS NOT REACHED RUNS NONE OF THE CHART'S METADATA FETCHES
// (neighborFrames.typedCompletionHeld, ChartMetaFeed). On the production path: the bar store on, the REAL StockChart.
//   M1 a hidden chart on a completion name: no metadata read; the text reaching it (confirmTypedExact): every read goes,
//      while the chart is still hidden
//   M2 AN EXACT TYPED NAME'S FLIP SHOWS ITS METADATA AT THE FLIP: read while hidden, drawn in the show's own task
//   M3 a SHOWN chart on a symbol that is a standing completion elsewhere reads as before (only hidden layers are held)
import React, { Profiler } from 'react'
import { describe, it, expect, vi, afterAll } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'

const S = vi.hoisted(() => ({
  scRenders: 0, hold: false, held: [], urls: [],
  draw: { wm: null, badges: {}, nextEarn: undefined, markers: null, logo: undefined },
}))
// ⭐ THE RENDER COUNTER: StockChart's body calls this hook once per render, and nothing else calls it
// (grep `useLegacyDailyTickE`); the metadata feed and the readout islands do not.
vi.mock('./chart/legacyLiveWriters', async (orig) => {
  const m = await orig()
  return { ...m, useLegacyDailyTickE: (...a) => { S.scRenders++; return m.useLegacyDailyTickE(...a) } }
})
// ⭐ WHAT THE CHART DRAWS from the metadata, read off the real primitives' own setters
vi.mock('./chart/watermarkPrimitive', async (orig) => {
  const m = await orig()
  return {
    ...m,
    createWatermarkPrimitive: (...a) => {
      const c = m.createWatermarkPrimitive(...a)
      const set = c.setOptions
      c.setOptions = (patch) => {
        if (patch && patch.lines) S.draw.wm = patch.lines.map((l) => l.text).join(' | ')
        if (patch && 'logoImg' in patch) S.draw.logo = patch.logoImg ? patch.logoImg._src : null
        return set(patch)
      }
      return c
    },
  }
})
vi.mock('./chart/earningsBadgePrimitive', async (orig) => {
  const m = await orig()
  return {
    ...m,
    createEarningsBadgePrimitive: (init = {}) => {
      const c = m.createEarningsBadgePrimitive(init)
      const glyph = init.glyph || 'E'
      const set = c.setPoints
      c.setPoints = (pts) => { S.draw.badges[glyph] = (pts || []).map((p) => String(p.time)); return set(pts) }
      return c
    },
  }
})
vi.mock('./chart/nextEarningsMark', async (orig) => {
  const m = await orig()
  return {
    ...m,
    createNextEarningsPrimitive: () => {
      const c = m.createNextEarningsPrimitive()
      const set = c.set
      c.set = (next) => { S.draw.nextEarn = next ? JSON.stringify(next) : null; return set(next) }
      return c
    },
  }
})
vi.mock('../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
vi.mock('lightweight-charts', async (importOriginal) => {
  const real = await importOriginal()
  const make = () => ({
    setData: () => {}, update: () => {}, data: () => [],
    applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
    createPriceLine: () => ({ applyOptions: () => {} }), removePriceLine: () => {}, setMarkers: () => {}, attachPrimitive: () => {},
    detachPrimitive: () => {}, priceToCoordinate: () => 0, coordinateToPrice: () => 0, options: () => ({}),
    getPane: () => ({ paneIndex: () => 0, getHeight: () => 300, getHTMLElement: () => document.createElement('div'), getSeries: () => [] }),
    priceFormatter: () => ({ format: (x) => String(x) }), moveToPane: () => {}, seriesOrder: () => 0, setSeriesOrder: () => {},
    dataByIndex: () => null, barsInLogicalRange: () => null,
    subscribeDataChanged: () => {}, unsubscribeDataChanged: () => {},
  })
  const chart = {
    addSeries: () => make(), addCandlestickSeries: make, addHistogramSeries: make, addLineSeries: make, addAreaSeries: make, addBarSeries: make,
    removeSeries: () => {}, applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
    timeScale: () => ({
      applyOptions: () => {}, fitContent: () => {}, setVisibleLogicalRange: () => {}, getVisibleLogicalRange: () => null,
      setVisibleRange: () => {}, scrollToPosition: () => {}, subscribeVisibleLogicalRangeChange: () => {},
      unsubscribeVisibleLogicalRangeChange: () => {}, timeToCoordinate: () => 0, coordinateToTime: () => null,
      resetTimeScale: () => {}, options: () => ({}), width: () => 600, logicalToCoordinate: () => 0,
      subscribeSizeChange: () => {}, unsubscribeSizeChange: () => {},
      subscribeVisibleTimeRangeChange: () => {}, unsubscribeVisibleTimeRangeChange: () => {},
    }),
    paneSize: () => ({ width: 600, height: 300 }),
    subscribeCrosshairMove: () => {}, unsubscribeCrosshairMove: () => {}, subscribeClick: () => {}, unsubscribeClick: () => {},
    subscribeDblClick: () => {}, unsubscribeDblClick: () => {},
    panes: () => [{ getHeight: () => 300, getHTMLElement: () => document.createElement('div'), getSeries: () => [], setHeight: () => {}, setStretchFactor: () => {}, getStretchFactor: () => 1, paneIndex: () => 0 }],
    resize: () => {}, remove: () => {}, takeScreenshot: () => document.createElement('canvas'),
    chartElement: () => document.createElement('div'),
  }
  const createSeriesMarkers = (_series, initial) => {
    S.draw.markers = (initial || []).map((m) => m.id || m.text)
    return { setMarkers: (m) => { S.draw.markers = (m || []).map((x) => x.id || x.text) } }
  }
  return { ...real, createChart: () => chart, createSeriesMarkers }
})
vi.mock('../utils/barsIDB', async (orig) => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

// a Saturday: the newest daily bar is settled and nothing forms
const clock = pinWallClock('2026-11-14T16:00:00Z')
afterAll(() => clock.restore())
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))

const rowsFor = (k) => {
  const out = []
  const d = new Date(Date.UTC(2021, 0, 4))
  let i = 0
  while (d.toISOString().slice(0, 10) <= '2026-11-13') {
    const iso = d.toISOString().slice(0, 10)
    const dow = d.getUTCDay()
    if (dow !== 0 && dow !== 6) {
      const c = 40 * k + Math.sin(i / 11) * 6 * k + i * 0.01
      out.push({ t: iso, o: c - 0.5, h: c + 1.5, l: c - 1.7, c, v: 1e6 + ((i * 7919 * k) % 500000) })
      i++
    }
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return out
}
// ⛔ A FRESH SYMBOL PER RUN: SWR is not re-evaluated by `vi.resetModules` (a node_modules dependency), so a read a
// previous run left out (never answered) would be JOINED by the next run's reader under the same key, not asked.
const BARS = { AAA: rowsFor(1), BBB: rowsFor(2), CCC: rowsFor(2), DDD: rowsFor(2), EEE: rowsFor(2), FFF: rowsFor(2), GGG: rowsFor(2) }
const FIRST_BAR = BARS.BBB[0].t   // 2021-01-04
// The owner's layout (2026-11-20): four moving averages and volume, the default IPO marker, earnings on, news on,
// the watermark's company / sector / industry / theme lines and its logo.
const settings = (extra = {}) => ({
  indicatorInstances: [10, 21, 50, 200].map((p) => ({ instanceId: `ma${p}`, defId: 'movingAverage', inputs: { source: 'close', period: p }, hidden: false })),
  markers: { earnings: true, splits: false, dividends: false, ipo: true, news: true },
  watermark: { visible: true, lines: { ticker: true, company: true, sector: true, industry: true, theme: true, logo: true } },
  ...extra,
})
const NEWS_TS = Date.parse('2026-10-14T15:00:00Z') / 1000
// ⭐ The listing date sits 2 calendar days after the first loaded bar: the IPO badge's ≤5-day match DRAWS it, and the
// engine's listing statement (exact date equality, `servedFromListingOf`) is unmoved, so this answer is drawing only.
const answerFor = (u, { ipoDate = '2021-01-06' } = {}) => {
  const m = /\/api\/ticker-meta\/([A-Z]+)/.exec(u)
  if (m) return { name: `${m[1]} Holdings Corp`, sector: 'Technology', industry: 'Semiconductors', theme: 'AI', exchange: 'NASDAQ', security_type: 'Stock' }
  if (/\/api\/ticker-ipo\//.test(u)) return { list_date: ipoDate, first_trade_final: true }
  if (/\/api\/chart\/markers\//.test(u)) return { earnings: [{ date: '2026-10-20', beat: true }], splits: [], dividends: [] }
  if (/\/api\/chart-news\//.test(u)) return { news: [{ time_published: NEWS_TS, url: 'https://example.com/n', title: 'n' }] }
  return null
}
const ok = (body) => Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body })
const META_URL = /\/api\/(ticker-meta|ticker-ipo|chart\/markers|chart-news)\/|^IMG /
const noop = () => {}

function stubNetwork(opts) {
  // ⛔ a cold symbol every run: ticker-meta and ticker-ipo persist their answers to localStorage (fallbackData)
  try { localStorage.clear() } catch { /* jsdom has it */ }
  vi.stubGlobal('requestIdleCallback', (cb) => setTimeout(() => cb({ timeRemaining: () => 10, didTimeout: false }), 5))
  vi.stubGlobal('cancelIdleCallback', (h) => clearTimeout(h))
  // the watermark logo is an <img>: it "loads" when the test releases it, like any other answer
  class FakeImage {
    constructor() { this.naturalWidth = 0; this.onload = null; this.onerror = null }
    set src(v) {
      this._src = v
      const go = () => { this.naturalWidth = 64; this.onload && this.onload() }
      if (S.hold) S.held.push({ url: `IMG ${v}`, go }); else setTimeout(go, 0)
    }
    get src() { return this._src }
  }
  vi.stubGlobal('Image', FakeImage)
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    S.urls.push(u)
    const m = /\/api\/bars\/([A-Z]+)/.exec(u)
    if (m && BARS[m[1]]) return ok({ ticker: m[1], tf: 'D', bars: BARS[m[1]], newest_bar_is_forming: false })
    const body = answerFor(u, opts) ?? {}
    if (S.hold && META_URL.test(u)) return new Promise((res) => { S.held.push({ url: u, go: () => res(ok(body)) }) })
    return ok(body)
  }))
}



async function loadChart() {
  return loadWithBarStore(true, async () => ({
    StockChart: (await import('./StockChart')).default,
    nf: await import('./chart/neighborFrames'),
    bv: await import('./chart/boardVisibility'),
  }))
}
const SETTINGS = settings()
const metaFor = (sym) => S.urls.filter((u) => META_URL.test(u) && u.includes(`/${sym}`))
async function mount(M, sym, vis) {
  const el = <M.bv.BoardVisibilityContext.Provider value={vis}><M.StockChart sym={sym} tf="D" backgroundWarm={false} settingsOverride={SETTINGS} onSettingsPersist={noop} alwaysShowLegend /></M.bv.BoardVisibilityContext.Provider>
  return render(el)
}
const hiddenLayer = (M) => { const v = M.bv.createBoardVisibility({ layer: true, current: true }); v.set('hidden'); return v }

describe('a hidden layer on a typed completion asks for no metadata', () => {
  it('M1 no read while it is a completion; every read once the text reaches it, still hidden', async () => {
    S.hold = false; S.urls.length = 0
    stubNetwork({})
    const M = await loadChart()
    M.nf.__setNeighborFramesForTests(true)
    M.nf.publishTypedNext('AAA', 'EEE', { exact: false })
    expect(M.nf.typedCompletionHeld('EEE'), 'NON-VACUITY: a completion stands').toBe(true)
    const view = await mount(M, 'EEE', hiddenLayer(M))
    await wait(1500)
    expect(S.urls.some((u) => u.includes('/api/bars/EEE')), 'NON-VACUITY: the hidden chart is live (its bars)').toBe(true)
    expect(metaFor('EEE'), 'metadata read for a completion the text has not reached').toEqual([])
    act(() => { M.nf.confirmTypedExact('AAA', 'EEE') })
    await wait(800)
    for (const part of ['/api/ticker-meta/EEE', '/api/ticker-ipo/EEE', '/api/chart/markers/EEE']) {
      expect(metaFor('EEE').some((u) => u.includes(part)), `${part} once exact (urls ${JSON.stringify(metaFor('EEE'))})`).toBe(true)
    }
    view.unmount(); M.nf.__setNeighborFramesForTests(null); M.nf.__resetScanForTests()
  }, 60000)

  it("M2 an exact typed name: read while hidden, its metadata drawn in the show's own task", async () => {
    S.hold = false; S.urls.length = 0
    S.draw = { wm: null, badges: {}, nextEarn: undefined, markers: null, logo: undefined }
    stubNetwork({})
    const M = await loadChart()
    M.nf.__setNeighborFramesForTests(true)
    M.nf.publishTypedNext('AAA', 'FFF')                    // exact (the default)
    const vis = hiddenLayer(M)
    const view = await mount(M, 'FFF', vis)
    await wait(1500)
    expect(metaFor('FFF').some((u) => u.includes('/api/ticker-meta/FFF')), 'read while hidden').toBe(true)
    act(() => { vis.set('visible') })                       // the flip: no wait after it
    expect(S.draw.wm || '', 'the flipped chart draws its company line at the flip').toContain('FFF Holdings Corp')
    view.unmount(); M.nf.__setNeighborFramesForTests(null); M.nf.__resetScanForTests()
  }, 60000)

  it('M3 a shown chart on a symbol that is a completion elsewhere reads as before', async () => {
    S.hold = false; S.urls.length = 0
    stubNetwork({})
    const M = await loadChart()
    M.nf.__setNeighborFramesForTests(true)
    M.nf.publishTypedNext('AAA', 'GGG', { exact: false })
    const view = await mount(M, 'GGG', M.bv.createBoardVisibility({ layer: true, current: true }))
    await wait(1500)
    expect(metaFor('GGG').some((u) => u.includes('/api/ticker-meta/GGG'))).toBe(true)
    view.unmount(); M.nf.__setNeighborFramesForTests(null); M.nf.__resetScanForTests()
  }, 60000)
})
