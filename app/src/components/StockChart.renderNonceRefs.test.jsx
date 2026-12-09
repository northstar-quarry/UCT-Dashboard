import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import React, { Suspense, memo, startTransition, useState } from 'react'
import { render, act, cleanup } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'

const S = vi.hoisted(() => ({ series: [], subs: new Set(), snap: { prices: {} }, asked: [] }))
vi.mock('../lib/liveQuote', async (orig) => {
  const real = await orig()
  return { ...real, readLiveFeed: (sym) => { S.asked.push(sym); return real.readLiveFeed(sym) } }
})
vi.mock('../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
vi.mock('../lib/priceStreamManager', () => ({
  subscribe: (_t, cb) => { S.subs.add(cb); return () => S.subs.delete(cb) },
  getSnapshot: () => S.snap,
  getLastResume: () => 0, reconnectNow: () => {}, isConnected: () => false, _resetForTests: () => {},
  MAX_SSE_TICKERS: 50, REBUILD_DEBOUNCE_MS: 400, openQuotesEventSource: () => null,
}))
vi.mock('lightweight-charts', async (importOriginal) => {
  const real = await importOriginal()
  const make = (type) => {
    const s = {
      kind: type === real.CandlestickSeries ? 'candle' : type === real.HistogramSeries ? 'volume' : 'other',
      points: [],
      setData: (d) => { s.points = Array.isArray(d) ? d.map((p) => ({ ...p })) : [] },
      update: (p) => {
        const last = s.points[s.points.length - 1]
        const key = (x) => (typeof x === 'object' && x ? `${x.year}-${x.month}-${x.day}` : String(x))
        if (last && key(last.time) === key(p.time)) s.points[s.points.length - 1] = { ...p }
        else s.points.push({ ...p })
      },
      data: () => s.points,
      applyOptions: () => {}, priceScale: () => ({ applyOptions: () => {} }),
      createPriceLine: () => ({ applyOptions: () => {} }), removePriceLine: () => {}, setMarkers: () => {}, attachPrimitive: () => {},
      detachPrimitive: () => {}, priceToCoordinate: () => 0, coordinateToPrice: () => 0, options: () => ({}),
      getPane: () => ({ paneIndex: () => 0 }), priceFormatter: () => ({ format: (x) => String(x) }),
      dataByIndex: () => null, barsInLogicalRange: () => null,
      subscribeDataChanged: () => {}, unsubscribeDataChanged: () => {},
    }
    S.series.push(s)
    return s
  }
  const chart = {
    addSeries: (type) => make(type),
    addCandlestickSeries: () => make(real.CandlestickSeries), addHistogramSeries: () => make(real.HistogramSeries),
    addLineSeries: () => make(null), addAreaSeries: () => make(null), addBarSeries: () => make(null),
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
    panes: () => [{ getHeight: () => 300, getHTMLElement: () => document.createElement('div') }],
    resize: () => {}, remove: () => {}, takeScreenshot: () => document.createElement('canvas'),
  }
  return { ...real, createChart: () => chart, createSeriesMarkers: () => ({ setMarkers: () => {} }) }
})
vi.mock('../utils/barsIDB', async (orig) => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
// The chart's quote hook sees the same feed (its prev_close / change_pct must NOT drive the D %).
vi.mock('../hooks/useRealtimePrices', () => ({ default: () => ({ prices: S.snap.prices, status: 'idle' }) }))
vi.mock('../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))

// Tue 2026-11-10 11:00 ET (EST) — the session is open; today's daily bar is forming.
const clock = pinWallClock('2026-11-10T16:00:00Z')
afterAll(() => clock.restore())
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
const candle = () => S.series.filter((s) => s.kind === 'candle').at(-1)
const volume = () => S.series.filter((s) => s.kind === 'volume').at(-1)
const dailyRows = () => {
  const out = []
  const d = new Date(Date.UTC(2026, 6, 1))
  while (out.length < 90) {
    const iso = d.toISOString().slice(0, 10)
    const dow = d.getUTCDay()
    if (dow !== 0 && dow !== 6 && iso < '2026-11-10') out.push({ t: iso, o: 99, h: 101, l: 98, c: 100, v: 1_000_000 })
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return out
}
let tickSym = 'DTX'
const tick = (price, volume) => {
  S.snap = { prices: { ...S.snap.prices, [tickSym]: { price, volume, prev_close: 101.9, change_pct: 0.5 } } }
  for (const cb of S.subs) cb()
}

// ⛔ (the abandoned re-target, lead 2026-12-02) THE REAL StockChart: a render React DISCARDS leaves its render-phase refs on
// the discarded symbol, and a render with a new `layerRenderNonce` (what useDoubleBuffer asks for a held layer, through
// ChartWidget -> ChartPane -> StableStockChart) puts them back on the committed one.
//   - behaviour: `_liveSymRef.current` is read through the product's own live path (see THE INSTRUMENT). After the
//     discarded render it names the other symbol; after the nonce render it names the committed one.
//   - source: the refs named in the review are written by plain statements at the top level of the render function, so
//     ANY render writes all of them.
describe('the real StockChart: a nonce render restores the refs a discarded render moved', () => {
  let M
  const ctl = {}
  const never = new Promise(() => {})
  function Block() { throw never }
  function Host() {
    // as useDoubleBuffer's overlay: a transition's write counts only while the press it was planned under stands
    const [ovl, setOvl] = useState(null)
    const [nonce, setNonce] = useState(0)
    const [press, setPress] = useState(0)
    const { sym, block } = ovl && ovl.press === press ? ovl : { sym: 'DTX', block: false }
    ctl.discard = () => startTransition(() => setOvl({ press, sym: 'OTH', block: true }))
    ctl.abandon = () => setPress((n) => n + 1)   // a press: urgent; the pending write no longer counts
    ctl.heal = () => setNonce((n) => n + 1)
    return (
      <Suspense fallback={null}>
        <M.StableStockChart sym={sym} tf="D" backgroundWarm={false} alwaysShowLegend {...(nonce ? { layerRenderNonce: nonce } : {})} />
        {block ? <Block /> : null}
      </Suspense>
    )
  }
  beforeAll(async () => {
    const rows = dailyRows()
    vi.stubGlobal('fetch', vi.fn((url) => {
      const u = String(url)
      const m = /\/api\/bars\/(DTX|OTH)/.exec(u)
      if (!m) return Promise.resolve({ ok: true, status: 200, json: async () => ({}) })
      if (fetch.mock.calls.filter((c) => String(c[0]).includes(`/api/bars/${m[1]}`)).length > 1) return new Promise(() => {})
      const dev = { t: '2026-11-10', o: 101, h: 102, l: 100.5, c: 101.5, v: 400_000 }
      const body = { ticker: m[1], tf: 'D', bars: [...rows, dev], developing: dev }
      return Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body })
    }))
    M = await loadWithBarStore(true, async () => ({ StableStockChart: (await import('./chart/pane/StableStockChart')).default }))
  }, 90_000)   // the chart module's first import alone can pass the 10 s hook default on a loaded box
  afterAll(() => cleanup())

  // THE INSTRUMENT: on every live publish the chart's quiet hook calls `liveRenderKey(_liveSymRef.current, ...)`, which
  // calls `readLiveFeed(sym)` (wrapped below, the real function still answers). So the FIRST symbol asked after a publish
  // IS `_liveSymRef.current` as the last render of the chart left it, read through the product's own path.
  const liveSymAtNextTick = async (px, vol) => {
    const n = S.asked.length
    await act(async () => { tick(px, vol) })
    await wait(40)
    expect(S.asked.length, 'the publish reached the chart').toBeGreaterThan(n)
    return S.asked[n]
  }
  const mount = async () => {
    cleanup()
    tickSym = 'DTX'
    S.snap = { prices: { DTX: { price: 101.5, volume: 400_000, prev_close: 101.9, change_pct: 0.5 } } }
    render(<Host />)
    await wait(800)
    expect(candle()?.points.length, 'painted').toBeGreaterThan(50)
    // CONTROL: the committed chart reads DTX and follows it
    expect(await liveSymAtNextTick(103.21, 455_000)).toBe('DTX')
    expect(closeNow()).toBe(103.21)
    // a transition renders the chart with OTH; a press abandons it before it commits
    await act(async () => { ctl.discard() })
    await wait(40)
    expect(document.body.textContent, 'still DTX on screen').not.toContain('OTH')
    await act(async () => { ctl.abandon() })
    await wait(40)
  }
  const closeNow = () => candle().points.at(-1).close

  it('NON-VACUITY, no nonce: the discarded render left _liveSymRef on the other symbol', async () => {
    await mount()
    expect(await liveSymAtNextTick(104.75, 462_000)).toBe('OTH')
  })

  it('a nonce render puts it back on the committed symbol, and the next tick paints the candle', async () => {
    await mount()
    await act(async () => { ctl.heal() })
    await wait(40)
    expect(await liveSymAtNextTick(105.75, 470_000)).toBe('DTX')
    expect(closeNow()).toBe(105.75)
    expect(await liveSymAtNextTick(106.25, 480_000)).toBe('DTX')
    expect(closeNow()).toBe(106.25)
  })

  // (review of #3711) THE MEMO CHAIN, link by link: ChartWidget puts the nonce in `stockChartProps` (pinned in
  // useDoubleBuffer.pressOnce: source) -> ChartPane's memo comparator sees it -> ChartPane spreads `stockChartProps` onto
  // StableStockChart -> StableStockChart hands every prop on -> memo(StockChart) renders (the two tests above: the real
  // components). NOT covered: one mount of the real ChartWidget down to the chart.
  it('the memo chain passes a nonce: samePaneProps sees it, ChartPane spreads it onto StableStockChart', async () => {
    const { samePaneProps } = await import('./chart/pane/samePaneProps')
    const fn = () => {}
    const base = { sym: 'DTX', stockChartProps: { onX: fn, hideHeader: true } }
    expect(samePaneProps(base, { sym: 'DTX', stockChartProps: { onX: fn, hideHeader: true } }), 'CONTROL: rebuilt, alike: no render').toBe(true)
    expect(samePaneProps(base, { sym: 'DTX', stockChartProps: { onX: fn, hideHeader: true, layerRenderNonce: 1 } }), 'a first nonce').toBe(false)
    expect(samePaneProps({ sym: 'DTX', stockChartProps: { onX: fn, layerRenderNonce: 1 } }, { sym: 'DTX', stockChartProps: { onX: fn, layerRenderNonce: 2 } }), 'a later nonce').toBe(false)
    const fs = await import('node:fs')
    const path = await import('node:path')
    const strip = (x) => x.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
    const pane = strip(fs.readFileSync(path.resolve(import.meta.dirname, 'chart/pane/ChartPane.jsx'), 'utf8'))
    const el = pane.match(/<StableStockChart\b[\s\S]*?\n\s*\/>/g) || []
    expect(el.length, 'CONTROL: the pane renders StableStockChart').toBeGreaterThanOrEqual(1)
    expect(el.filter((x) => x.includes('{...(stockChartProps || {})}')).length).toBe(el.length)
    const stable = strip(fs.readFileSync(path.resolve(import.meta.dirname, 'chart/pane/StableStockChart.jsx'), 'utf8'))
    expect(stable.match(/const out = \{ \.\.\.props \}/g), 'every prop is handed on').toHaveLength(1)
    expect(stable.match(/const MemoStockChart = memo\(StockChart\)/g), 'no comparator that could drop a prop').toHaveLength(1)
  })

  it('the refs named in the review are written at the top level of the render function (comments stripped, with a control)', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
    const sc = strip(fs.readFileSync(path.resolve(import.meta.dirname, 'StockChart.jsx'), 'utf8')).replace(/\r\n/g, '\n')
    for (const ref of ['_liveSymRef', '_onLiveTickRef', 'filteredBarsRef', 'drawBarsRef', 'activeSymRef', 'addDrawingRef']) {
      const all = sc.match(new RegExp(`^ *${ref}\\.current = `, 'gm')) || []
      const top = sc.match(new RegExp(`^  ${ref}\\.current = `, 'gm')) || []
      expect(top.length, `${ref}: written at the render function's top level`).toBeGreaterThanOrEqual(1)
      expect(all.length, `CONTROL ${ref}`).toBeGreaterThanOrEqual(top.length)
    }
    const pane = strip(fs.readFileSync(path.resolve(import.meta.dirname, 'chart/pane/ChartPane.jsx'), 'utf8')).replace(/\r\n/g, '\n')
    expect((pane.match(/^  symRef\.current = chartSym$/gm) || []).length).toBe(1)
    // CONTROL: the scan tells a nested write from a top-level one
    expect(('  a.current = 1\n    a.current = 2\n').match(/^  a\.current = /gm)).toHaveLength(1)
  })
})
