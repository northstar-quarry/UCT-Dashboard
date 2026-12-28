// ⭐ (R1b, review of #3339) A FLIP OF A PREPARED SLOT MEASURES NOTHING IN ITS FRAME: the REAL ChartWidget with the double
// buffer on, the REAL StockChart (lightweight-charts mocked), the real useDoubleBuffer, adaptiveFrameLoop and boardLoopGate.
// The flip is the PARENT's layout effect (useDoubleBuffer: handles[f].flip('visible')); StockChart's no-deps layout effect
// invalidates its loops on every commit and React runs a child's layout effects first. Were the shown chart rendered in the
// flip's commit, that invalidate would clear the hidden placement before the gate opens, and the flip would measure anyway.
//   P1 a SYMBOL flip: the shown slot's opt-in (chrome placement) loop was prepared while hidden, and takes the prepared path
//   P2 a TIMEFRAME flip (lane C: each layer's tf is read against db.front) the same
import { render, act } from '@testing-library/react'
import { useMemo, useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { vi, beforeEach, afterEach, test, expect } from 'vitest'
import { WorkspaceContext } from '../WorkspaceContext'

const loops = vi.hoisted(() => [])
vi.mock('../../../components/chart/adaptiveFrameLoop', async (orig) => {
  const m = await orig()
  return { ...m, createAdaptiveFrameLoop: (o) => { const l = m.createAdaptiveFrameLoop(o); loops.push({ o, l }); return l } }
})
const S = vi.hoisted(() => ({ created: 0 }))
vi.mock('lightweight-charts', () => {
  const makeSeries = () => ({
    setData: () => {}, update: () => {}, applyOptions: () => {}, options: () => ({}),
    getPane: () => ({ paneIndex: () => 0, getHeight: () => 300, setStretchFactor: () => {}, getSeries: () => [] }),
    priceScale: () => ({ applyOptions: () => {} }),
    createPriceLine: () => ({}), removePriceLine: () => {}, setMarkers: () => {},
    attachPrimitive: () => {}, detachPrimitive: () => {}, priceToCoordinate: () => 0, coordinateToPrice: () => 0,
    priceFormatter: () => ({ format: (v) => String(v) }), data: () => [], moveToPane: () => {},
    dataByIndex: () => null, barsInLogicalRange: () => null, seriesType: () => 'Candlestick',
  })
  const makeChart = () => {
    let range = null
    const ts = {
      applyOptions: () => {}, fitContent: () => {}, setVisibleLogicalRange: (r) => { range = r ? { from: r.from, to: r.to } : null }, getVisibleLogicalRange: () => range,
      setVisibleRange: () => {}, scrollToPosition: () => {}, subscribeVisibleLogicalRangeChange: () => {},
      unsubscribeVisibleLogicalRangeChange: () => {}, timeToCoordinate: () => 0, coordinateToTime: () => null,
      resetTimeScale: () => {}, options: () => ({}), width: () => 600, height: () => 28,
      subscribeVisibleTimeRangeChange: () => {}, unsubscribeVisibleTimeRangeChange: () => {},
      subscribeSizeChange: () => {}, unsubscribeSizeChange: () => {},
      getVisibleRange: () => null, coordinateToLogical: () => 0, logicalToCoordinate: () => 0, timeToIndex: () => 0, scrollPosition: () => 0,
    }
    const el = document.createElement('div')
    return {
      addSeries: () => makeSeries(), addCustomSeries: () => makeSeries(), removeSeries: () => {},
      applyOptions: () => {},
      priceScale: () => ({ applyOptions: () => {}, width: () => 76 }),
      timeScale: () => ts,
      subscribeCrosshairMove: () => {}, unsubscribeCrosshairMove: () => {}, subscribeClick: () => {}, unsubscribeClick: () => {},
      subscribeDblClick: () => {}, unsubscribeDblClick: () => {},
      panes: () => [{ getHeight: () => 300, paneIndex: () => 0, setStretchFactor: () => {}, getHTMLElement: () => document.createElement('div'), getSeries: () => [], attachPrimitive: () => {} }],
      resize: () => {}, remove: () => {}, takeScreenshot: () => document.createElement('canvas'),
      chartElement: () => el,
    }
  }
  return {
    createChart: (container) => { S.created++; const c = makeChart(); container?.appendChild?.(c.chartElement()); return c },
    ColorType: { Solid: 'solid', VerticalGradient: 'gradient' },
    CrosshairMode: { Normal: 0, Magnet: 1 }, LineStyle: { Solid: 0, Dotted: 1, Dashed: 2, LargeDashed: 3 },
    LineType: { Simple: 0, WithSteps: 1, Curved: 2 },
    CandlestickSeries: {}, HistogramSeries: {}, LineSeries: {}, AreaSeries: {}, BarSeries: {}, BaselineSeries: {},
    createSeriesMarkers: () => ({ setMarkers: () => {}, detach: () => {} }),
  }
})
vi.mock('../../../hooks/useRealtimePrices', async (orig) => ({ ...(await orig()), default: () => ({ prices: {}, status: 'idle' }) }))
vi.mock('../../../hooks/useRealtimeBars', async (orig) => ({ ...(await orig()), default: () => ({}) }))
vi.mock('../../../hooks/useRealtimeBarPrices', async (orig) => ({ ...(await orig()), default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))
vi.mock('../../../utils/barsIDB', async (orig) => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, mergeDelta: (_a, b) => b }))
vi.mock('./ChartDetailDock', () => ({ default: ({ children }) => (<>{children}</>) }))
vi.mock('../../../components/community/ShareToFloor', () => ({ default: () => null }))
vi.mock('../../../components/chart/ChartSettingsModal', () => ({ default: () => null }))
vi.mock('./ChartMarketClock', () => ({ default: () => null }))
vi.mock('./ChartDayGain', () => ({ default: () => null }))
vi.mock('./AiSearchWidget', () => ({ default: () => null }))
vi.mock('../../../hooks/useFlagged', async (orig) => ({ ...(await orig()), useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useWatchlistAlerts', async (orig) => ({ ...(await orig()), default: () => ({ alerts: [], createAlert: () => {}, deleteAlert: () => {} }) }))
vi.mock('../../../hooks/useFundamentalSnapshot', async (orig) => ({ ...(await orig()), default: () => ({ data: null, isLoading: false }) }))
vi.mock('../../../hooks/usePreferences', async (orig) => ({ ...(await orig()), default: () => ({ prefs: {}, setPref: () => {}, loading: false }) }))
vi.mock('../../../hooks/useThemeIndexBars', async (orig) => ({ ...(await orig()), default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }) }))
vi.mock('../../../hooks/useTickerMeta', async (orig) => ({ ...(await orig()), default: () => null }))
vi.mock('../../../hooks/useMarketOpen', async (orig) => ({ ...(await orig()), default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))

import ChartWidget from './ChartWidget'
import { createGroupSymsStore } from '../groupSymsStore'
import * as nf from '../../../components/chart/neighborFrames'
import * as dbm from '../../../components/chart/doubleBuffer'
import { __setDoubleBufferStoreForTests, __setDoubleBufferBarsSourceForTests } from '../../../components/chart/useDoubleBuffer'
import { __resetKeptCatchUpForTests } from '../../../components/chart/boardVisibility'
import { frameLoopStats, _sharedPending } from '../../../components/chart/adaptiveFrameLoop'

const NOW = new Date('2026-09-16T15:55:00-04:00').getTime()
const BAR_DATES = Array.from({ length: 200 }, (_, i) => new Date(Date.UTC(2026, 8, 15) - (199 - i) * 86400000).toISOString().slice(0, 10))
const barsFor = (sym) => BAR_DATES.map((t, i) => ({ t, o: 10 + i, h: 11 + i, l: 9 + i, c: 10.5 + i, v: 1000 + i + sym.length }))

let setGroup = null
let setWidgetTf = null
function Wrap({ initial = 'AAA' }) {
  const [store] = useState(() => createGroupSymsStore({ A: initial, B: null, C: null, D: null }))
  setGroup = (s) => store.set((p) => ({ ...p, A: s }))
  const value = useMemo(() => ({
    groupSyms: store.get(), groupSymsStore: store, setGroupSym: (c, s) => store.set((p) => ({ ...p, [c]: s })),
    chartsTheme: 'default', crosshairBus: { emit: () => {}, subscribe: () => () => {} },
    aiSearchBus: { subscribe: () => () => {}, request: () => false }, activeChartRef: { current: null }, replayCutoff: null,
  }), [store])
  return (
    <MemoryRouter>
      <WorkspaceContext.Provider value={value}><ChartWidget color="A" opts={{ tf: 'D' }} /></WorkspaceContext.Provider>
    </MemoryRouter>
  )
}
function WrapTf() {
  const [store] = useState(() => createGroupSymsStore({ A: 'AAA', B: null, C: null, D: null }))
  const [opts, setOpts] = useState({ tf: 'D', settings: { header: { timeframes: ['60', 'D', 'W'] } } })
  setWidgetTf = (tf) => setOpts((o) => ({ ...o, tf }))
  const value = useMemo(() => ({
    groupSyms: store.get(), groupSymsStore: store, setGroupSym: (c, sv) => store.set((p) => ({ ...p, [c]: sv })),
    chartsTheme: 'default', crosshairBus: { emit: () => {}, subscribe: () => () => {} },
    aiSearchBus: { subscribe: () => () => {}, request: () => false }, activeChartRef: { current: null }, replayCutoff: null,
  }), [store])
  return (
    <MemoryRouter>
      <WorkspaceContext.Provider value={value}><ChartWidget color="A" opts={opts} onOptsChange={(o) => setOpts(o)} /></WorkspaceContext.Provider>
    </MemoryRouter>
  )
}
// (one long advance can starve the shared animation-frame chain under fake timers: advance in slices)
const settle = async (ms = 400) => { for (let t = 0; t < ms; t += 200) await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(200, ms - t)) }) }
const layer = (role) => document.querySelector(`[data-db-layer="${role}"]`)

// jsdom lays nothing out: every clientHeight is 0 and the chrome tick (which places nothing on a zero-height chart) never settles
const realClientHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')
beforeEach(() => {
  Object.defineProperty(Element.prototype, 'clientHeight', { configurable: true, get: () => 400 })
  vi.useFakeTimers(); vi.setSystemTime(NOW)
  __resetKeptCatchUpForTests()
  vi.stubGlobal('requestIdleCallback', undefined)
  vi.stubGlobal('fetch', vi.fn((url) => {
    const m = /\/api\/bars\/([A-Z]+)/.exec(String(url))
    return Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, json: () => Promise.resolve(m ? { ticker: m[1], bars: barsFor(m[1]) } : {}) })
  }))
  dbm.__setDoubleBufferForTests(true)
  __setDoubleBufferStoreForTests(true)
  __setDoubleBufferBarsSourceForTests((key, report) => report?.bars ?? null)
  dbm.__resetDoubleBufferStatsForTests()
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  nf.publishScanNeighbors('AAA', ['BBB', 'CCC'], [])
  nf.publishScanNeighbors('BBB', ['CCC'], ['AAA'])
  loops.length = 0
})
afterEach(() => {
  Object.defineProperty(Element.prototype, 'clientHeight', realClientHeight)
  vi.useRealTimers(); vi.unstubAllGlobals()
  dbm.__setDoubleBufferForTests(null); nf.__setNeighborFramesForTests(null); __setDoubleBufferStoreForTests(null); __setDoubleBufferBarsSourceForTests(null)
})

/** The loops of the HIDDEN slot now (their gate reads paused), split by opt-in. */
const hiddenLoops = () => loops.filter(({ o }) => o.gate && o.gate.paused())
/** Settle until the hidden slot's opt-in loops are all prepared (the hidden placement passes, after paints). */
async function preparedSlot() {
  for (let i = 0; i < 20; i++) {
    const opt = hiddenLoops().filter(({ o }) => o.prepare)
    if (opt.length && opt.every(({ l }) => l.isPrepared())) return opt
    await settle(200)
  }
  return hiddenLoops().filter(({ o }) => o.prepare)
}
async function flipMeasuresNothing(press) {
  const opt = await preparedSlot()
  expect(opt.length, 'NON-VACUITY: the hidden slot runs an opt-in (chrome placement) loop').toBeGreaterThan(0)
  expect(opt.every(({ l }) => l.isPrepared()), 'NON-VACUITY: the hidden slot was placed while hidden').toBe(true)
  const plainOpt = hiddenLoops().filter(({ o }) => !o.prepare).length
  const before = { ...frameLoopStats() }
  const flips = dbm.doubleBufferStats().flips
  act(() => { press() })
  expect(dbm.doubleBufferStats().flips, JSON.stringify(dbm.doubleBufferStats().why)).toBe(flips + 1)
  const st = frameLoopStats()
  expect(opt.every(({ o }) => !o.gate.paused()), 'the flip showed the prepared slot').toBe(true)
  // every opt-in loop of the shown slot took the prepared path (no measure in the flip's frame); the plain gated loops
  // keep the plain rule (opt-in, review R2)
  expect(st.preparedShows - before.preparedShows, 'a prepared slot measured in the flip frame (its placement was invalidated before the gate opened)').toBe(opt.length)
  expect(st.plainShows - before.plainShows).toBe(plainOpt)
}

test('P1 a symbol flip of a prepared slot schedules no frame measure in the flip', async () => {
  render(<Wrap />)
  await settle(1000)
  expect(layer('shadow')?.textContent ?? '', 'NON-VACUITY: the shadow holds the row ahead').toContain('BBB')
  await flipMeasuresNothing(() => setGroup('BBB'))
  await settle(400)
})

test('P2 a timeframe flip of a prepared slot schedules no frame measure in the flip', async () => {
  nf.__resetScanForTests()   // no list: the hidden layer is AAA at the habitual next timeframe (W)
  render(<WrapTf />)
  await settle(1000)
  await flipMeasuresNothing(() => setWidgetTf('W'))
  await settle(400)
})
