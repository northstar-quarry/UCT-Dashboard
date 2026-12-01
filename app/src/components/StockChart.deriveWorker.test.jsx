// ⭐ A1b (2026-12-01, `uct.deriveWorker`) — the REAL StockChart on the owner's board shapes, switching to the next row of
// the list that drives it: with the derive worker OFF the next row's per-bar arrays are derived on the page (idle
// slices, chartDerived); ON they are typed frames (the worker's, a row source the render window slices). What the
// renderer is HANDED on the switch (every series' `setData`, in order, with its data) must be IDENTICAL:
//   E1 D with moving averages and the RS line, frames derived inline (no Worker: the page has none in jsdom)
//   E2 the same through the real worker host (a fake Worker whose other end is derive.worker.js's host)
//   E3 a worker that dies on its first job: every frame is answered on the page, the same data
//   E4 10m (a custom timeframe resampled from 5m) with moving averages
// and the ON runs really took frames (non-vacuity: the frame counters; E2 the worker answered).
import { describe, it, expect, vi, afterAll } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'

const S = vi.hoisted(() => ({ log: [], n: 0, rec: false }))
vi.mock('../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
vi.mock('lightweight-charts', async (importOriginal) => {
  const real = await importOriginal()
  const make = (type) => {
    const id = ++S.n
    const kind = type === real.CandlestickSeries ? 'candle' : type === real.HistogramSeries ? 'histogram' : type === real.LineSeries ? 'line' : 'other'
    return {
      setData: (d) => { if (S.rec) S.log.push([`${kind}#${id}`, 'setData', JSON.stringify(d)]) },
      update: (p) => { if (S.rec) S.log.push([`${kind}#${id}`, 'update', JSON.stringify(p)]) },
      data: () => [],
      applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {}, width: () => 0 }),
      createPriceLine: () => ({ applyOptions: () => {} }), removePriceLine: () => {}, setMarkers: () => {}, attachPrimitive: () => {},
      detachPrimitive: () => {}, priceToCoordinate: () => 0, coordinateToPrice: () => 0, options: () => ({}),
      getPane: () => ({ paneIndex: () => 0, getHeight: () => 300, getHTMLElement: () => document.createElement('div'), getSeries: () => [] }),
      priceFormatter: () => ({ format: (x) => String(x) }), moveToPane: () => {}, seriesOrder: () => 0, setSeriesOrder: () => {},
      dataByIndex: () => null, barsInLogicalRange: () => null,
      subscribeDataChanged: () => {}, unsubscribeDataChanged: () => {},
    }
  }
  const chart = {
    addSeries: (type) => make(type),
    addCandlestickSeries: () => make(real.CandlestickSeries), addHistogramSeries: () => make(real.HistogramSeries),
    addLineSeries: () => make(real.LineSeries), addAreaSeries: () => make(null), addBarSeries: () => make(null),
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
  return { ...real, createChart: () => chart, createSeriesMarkers: () => ({ setMarkers: () => {} }) }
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

// a Saturday: the newest bar is settled and nothing forms
const clock = pinWallClock('2026-11-14T16:00:00Z')
afterAll(() => clock.restore())
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))

const dailyFor = (k) => {
  const out = []
  const d = new Date(Date.UTC(2021, 0, 4))
  let i = 0
  while (d.toISOString().slice(0, 10) <= '2026-11-13') {
    const dow = d.getUTCDay()
    if (dow !== 0 && dow !== 6) {
      const c = 40 * k + Math.sin(i / 11) * 6 * k + i * 0.01
      out.push({ t: d.toISOString().slice(0, 10), o: c - 0.5, h: c + 1.5, l: c - 1.7 + ((i % 9) === 0 ? 1.6 : 0), c, v: 1e6 + ((i * 7919 * k) % 500000) })
      i++
    }
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return out
}
// 5m regular-session bars (09:30-16:00 ET, EST: 14:30-21:00 UTC) for the 30 sessions to Fri 2026-11-13
const fiveFor = (k) => {
  const out = []
  const days = []
  const d = new Date(Date.UTC(2026, 10, 13))
  while (days.length < 30) { const dow = d.getUTCDay(); if (dow !== 0 && dow !== 6) days.unshift(new Date(d)); d.setUTCDate(d.getUTCDate() - 1) }
  let i = 0
  for (const day of days) {
    const open = Math.floor(day.getTime() / 1000) + 14 * 3600 + 30 * 60
    for (let m = 0; m < 78; m++) {
      const c = 20 * k + Math.sin(i / 17) * 2 * k + i * 0.001
      out.push({ t: open + m * 300, o: c - 0.05, h: c + 0.2, l: c - 0.22, c, v: 5000 + ((i * 7919 * k) % 9000) })
      i++
    }
  }
  return out
}
const DAILY = { AAA: dailyFor(1), BBB: dailyFor(2), SPY: dailyFor(3) }
const FIVE = { AAA: fiveFor(1), BBB: fiveFor(2), SPY: fiveFor(3) }

// the owner's board: averages on price, the RS line
const MAS = [
  { instanceId: 'own-ma10', defId: 'movingAverage', inputs: { source: 'close', period: 10 }, hidden: false },
  { instanceId: 'own-ma21', defId: 'movingAverage', inputs: { source: 'close', period: 21, type: 'ema' }, hidden: false },
  { instanceId: 'own-ma50', defId: 'movingAverage', inputs: { source: 'close', period: 50 }, hidden: false },
]
const SETTINGS_D = { indicatorInstances: [...MAS, { instanceId: 'own-rs', defId: 'rsLine', inputs: {}, hidden: false }] }
const SETTINGS_10 = { indicatorInstances: MAS }
const noop = () => {}

// a Worker whose other end is the real derive worker host (asynchronous, as a real one is)
function hostWorkerClass(createDeriveHost, { dieOnFirstJob = false } = {}) {
  return class HostWorker {
    constructor() {
      HostWorker.made = (HostWorker.made || 0) + 1
      this.host = createDeriveHost({ post: (msg) => setTimeout(() => this.onmessage?.({ data: msg }), 0), schedule: (fn) => setTimeout(fn, 0) })
      setTimeout(() => this.onmessage?.({ data: { ready: true } }), 0)
    }
    postMessage(m) {
      if (dieOnFirstJob && m.op === 'frame') { setTimeout(() => this.onerror?.({ preventDefault() {} }), 0); return }
      HostWorker.jobs = (HostWorker.jobs || 0) + (m.op === 'frame' ? 1 : 0)
      setTimeout(() => this.host.onMessage(m), 0)
    }
    terminate() {}
  }
}

/** Mount AAA, hold BBB in the store, let the next row be prepared, switch to BBB. What the switch handed. */
async function switchOnce({ derive, tf = 'D', settings = SETTINGS_D, worker = null }) {
  vi.stubGlobal('requestIdleCallback', (cb) => setTimeout(() => cb({ timeRemaining: () => 10, didTimeout: false }), 5))
  vi.stubGlobal('cancelIdleCallback', (h) => clearTimeout(h))
  S.log.length = 0
  S.n = 0
  S.rec = false
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    const m = /\/api\/bars\/([A-Z]+)/.exec(u)
    const tfq = /[?&]tf=([^&]+)/.exec(u)?.[1] || 'D'
    const src = tfq === 'D' ? DAILY : FIVE
    if (!m || !src[m[1]]) return Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => ({}) })
    const body = { ticker: m[1], tf: tfq, bars: src[m[1]], newest_bar_is_forming: false }
    return Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body })
  }))
  const M = await loadWithBarStore(true, async () => ({
    StockChart: (await import('./StockChart')).default,
    nf: await import('./chart/neighborFrames'),
    df: await import('./chart/deriveFrames'),
    dc: await import('../data/derive/deriveClient'),
    host: await import('../data/derive/derive.worker'),
    store: (await import('../data/barStore/index')).getBarStore(),
    chartKeyFor: (await import('./chart/useBarSnapshotBars')).chartKeyFor,
    customSpecOf: (await import('./chart/customTfRows')).customSpecOf,
  }))
  M.nf.__setNeighborFramesForTests(true)
  M.nf.__resetNeighborFramesStatsForTests()
  M.df.__setDeriveFramesForTests(derive)
  let W = null
  if (derive) {
    W = worker ? hostWorkerClass(M.host.createDeriveHost, worker) : null
    M.df.__setDeriveClientForTests(M.dc.createDeriveClient({ makeWorker: W ? () => new W() : null, enabled: () => !!W, register: false }))
  }
  const keyTf = M.customSpecOf(tf, false) ? M.customSpecOf(tf, false).base : tf
  const key = M.chartKeyFor({ sym: 'BBB', resolvedTf: keyTf, showExtended: false, replayCutoff: null, hasOverride: false })
  const view = render(<M.StockChart sym="AAA" tf={tf} backgroundWarm={false} settingsOverride={settings} onSettingsPersist={noop} />)
  await wait(900)
  M.store.registry.acquire(key)
  await act(async () => { await M.store.ensure(key, { priority: 'urgent' }) })
  M.nf.publishScanNeighbors('AAA', ['BBB'], [])
  await wait(2500)
  const before = derive ? M.df.deriveFramesStats() : null
  S.rec = true
  view.rerender(<M.StockChart sym="BBB" tf={tf} backgroundWarm={false} settingsOverride={settings} onSettingsPersist={noop} />)
  await wait(700)
  S.rec = false
  const after = derive ? M.df.deriveFramesStats() : null
  cleanup()
  M.store.registry.release(key)
  M.nf.__setNeighborFramesForTests(null)
  M.df.__setDeriveFramesForTests(null)
  M.df.__setDeriveClientForTests(null)
  M.df.__resetDeriveFramesForTests()
  return { log: S.log.slice(), before, after, W: W ? { made: W.made || 0, jobs: W.jobs || 0 } : null }
}

const sameLogs = (on, off) => {
  expect(on.log.length).toBe(off.log.length)
  for (let i = 0; i < off.log.length; i++) expect(on.log[i], `call ${i} (${off.log[i][0]} ${off.log[i][1]})`).toEqual(off.log[i])
}
const tookFrames = (on) => {
  expect(on.after.prepared, 'the preparer posted frames').toBeGreaterThan(0)
  expect(on.after.ohlc - on.before.ohlc, 'the switch read its candles from a frame').toBeGreaterThan(0)
  expect(on.after.vol - on.before.vol, '...and its volume').toBeGreaterThan(0)
  expect(on.after.client.nowHit - on.before.client.nowHit, 'the frames were READY at the switch (prepared, not built)').toBeGreaterThan(0)
}

describe('A1b: a switch from frames hands the renderer what the computed switch does', () => {
  let offD
  it('the computed switch drew the new row (D + averages + RS line)', async () => {
    offD = await switchOnce({ derive: false })
    expect(offD.log.filter(([s, m]) => s.startsWith('candle') && m === 'setData').length).toBeGreaterThan(0)
    expect(offD.log.length).toBeGreaterThan(8)
  }, 60_000)
  it('E1 D, frames on the page: the same setData, in the same order', async () => {
    const on = await switchOnce({ derive: true })
    sameLogs(on, offD)
    tookFrames(on)
  }, 60_000)
  it('E2 D, frames through the worker host: the same, and the worker answered', async () => {
    const on = await switchOnce({ derive: true, worker: {} })
    sameLogs(on, offD)
    tookFrames(on)
    expect(on.W.jobs).toBeGreaterThan(0)
  }, 60_000)
  it('E3 a worker that dies on its first job: the frames are answered on the page, the same data', async () => {
    const on = await switchOnce({ derive: true, worker: { dieOnFirstJob: true } })
    sameLogs(on, offD)
    expect(on.after.client.lane.dead).toBe(true)
    expect(on.after.ohlc - on.before.ohlc).toBeGreaterThan(0)
  }, 60_000)
  it('E4 10m (resampled from 5m) with averages: the same setData', async () => {
    const off = await switchOnce({ derive: false, tf: '10', settings: SETTINGS_10 })
    expect(off.log.filter(([s, m]) => s.startsWith('candle') && m === 'setData').length).toBeGreaterThan(0)
    const on = await switchOnce({ derive: true, tf: '10', settings: SETTINGS_10, worker: {} })
    sameLogs(on, off)
    tookFrames(on)
  }, 90_000)
})
