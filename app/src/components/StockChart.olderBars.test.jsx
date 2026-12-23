// app/src/components/StockChart.olderBars.test.jsx
//
// ⭐⭐ (2026-12-22, `chart/engine/olderBars.js`) THE CHART'S HALF OF "THIS NEEDS OLDER BARS": a multi-chart cell whose run says
// it is short asks for the symbol's older rows ONCE, two cells of one symbol ask together once, and a script that is still
// short on the whole history asks for nothing more and gets its sentence. The bar store is on, as in production.
// Harness: StockChart.barStoreDailyTick.test.jsx's. Synthetic prices only.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { pinWallClock } from '../testing/pinnedWallClock'
import { loadWithBarStore } from '../testing/barStoreModes'

const S = vi.hoisted(() => ({ series: [], subs: new Set(), snap: { prices: {} } }))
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

// Tue 2026-11-10 11:00 ET (EST) — the session is open.
const clock = pinWallClock('2026-11-10T16:00:00Z')
afterAll(() => clock.restore())
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))

const ROWS = (() => {
  const out = []
  for (let d = Date.UTC(2010, 0, 4); ; d += 86400000) {
    const iso = new Date(d).toISOString().slice(0, 10)
    if (iso >= '2026-11-10') return out
    const dow = new Date(d).getUTCDay()
    if (dow !== 0 && dow !== 6) out.push({ t: iso, o: 99, h: 101, l: 98, c: 100, v: 1_000_000 })
  }
})()
const asked = []
const deepAsks = (sym) => asked.filter((u) => u.includes(`/${sym}?`) && Number(/bars=(\d+)/.exec(u)[1]) > 2000)

describe('a cell whose script is short of history', () => {
  let M
  beforeAll(async () => {
    vi.stubGlobal('fetch', vi.fn((url) => {
      const u = String(url)
      const m = /\/api\/bars(-history)?\/(\w+)\?/.exec(u)
      if (!m) return Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => ({}) })
      asked.push(u)
      const bars = ROWS.slice(-Number(/bars=(\d+)/.exec(u)[1]))
      const body = { ticker: m[2], tf: 'D', bars, newest_bar_is_forming: false, ...(m[1] ? { sealed: true } : {}) }   // (the history route answers sealed)
      const answer = { ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body }
      return m[2] === 'SLOW' && bars.length > 2000 ? new Promise((r) => setTimeout(() => r(answer), 6000)) : Promise.resolve(answer)
    }))
    M = await loadWithBarStore(true, async () => ({ StockChart: (await import('./StockChart')).default,
      Note: (await import('./chart/pane/OlderBarsNote')).default,
      older: await import('./chart/engine/olderBars'), registry: await import('./chart/engine/nativeRegistry'),
      pane: await import('./chart/builder/memberPane/memberPaneDefinition'), merge: (await import('./chart/chartDefaults')).mergeChartSettings }))
  })
  afterAll(() => cleanup())

  /** A cell drawing one average of `days` days. */
  const settingsFor = (days) => {
    const got = M.pane.memberPaneDefinition({ id: `u_avg_${days}`, name: `Average ${days}`,
      source: `//@version=5\nindicator("Average ${days}", overlay=true)\nplot(ta.sma(close, ${days}) + 7, "a", color=color.red)` })
    expect(got.ok, got.reason || '').toBe(true)
    const { installed, failed } = M.registry.installUserDefinitions([got.definition])
    expect(installed || [], JSON.stringify(failed || [])).toHaveLength(1)
    return M.merge({ indicatorInstances: [{ instanceId: 'i1', defId: installed[0].id, inputs: {}, hidden: false }] })
  }
  const cells = (settings, syms) => <>{syms.map((sym, i) => (
    <div key={i} data-testid={`cell${i}`}>
      <M.StockChart sym={sym} tf="D" backgroundWarm={false} noticeScope={`cell${i}`} settingsOverride={settings} />
      <M.Note settings={settings} noticeScope={`cell${i}`} />
    </div>))}</>
  /** how many series draw the average (every close is 100 and the script adds 7, so no house average is counted) on the newest bar */
  const averages = () => S.series.filter((s) => s.kind === 'other' && s.points.length && s.points.at(-1).value === 107).length
  const sentence = () => (document.body.textContent.match(/this needs older bars than this chart has/g) || []).length

  it('⛔ CONTROL a script with enough bars asks for nothing and says nothing', async () => {
    render(cells(settingsFor(50), ['CTRL']))
    await wait(2500)
    expect(averages(), 'NON-VACUITY: it draws').toBeGreaterThan(0)
    expect([deepAsks('CTRL').length, sentence()]).toEqual([0, 0])
    cleanup(); S.series.length = 0
  }, 40000)

  it('⭐⭐ a 1,000-day average in two cells of one symbol: older rows are asked for once, and it is drawn', async () => {
    expect(M.__barStore).toBe(true)
    render(cells(settingsFor(1000), ['OLDA', 'OLDA']))
    await wait(3500)
    expect(deepAsks('OLDA'), asked.join('\n')).toHaveLength(1)
    expect(averages(), 'both cells draw it').toBe(2)
    expect(sentence()).toBe(0)
    cleanup(); S.series.length = 0
  }, 40000)

  it('⭐⭐ a 4,500-day average on a symbol with 4,396 days: asked once, never again, and the cell says why it is not drawn', async () => {
    render(cells(settingsFor(4500), ['OLDB']))
    await wait(3500)
    expect(deepAsks('OLDB'), asked.join('\n')).toHaveLength(1)
    expect(sentence()).toBe(1)
    await wait(2500)
    expect(deepAsks('OLDB'), 'no second ask').toHaveLength(1)
    expect(averages()).toBe(0)
    cleanup()
    // ⛔ the binder takes its own half down, so put that half back: what the CHART said must be gone too
    M.older.setWantsOlderBars('i1', 'plots', M.older.olderBarsAt('OLDB', 'D', ROWS), 'cell0')
    expect(M.older.shortOfOlderBars(['i1'], 'cell0'), 'a chart that left says nothing').toEqual([])
    M.older.setWantsOlderBars('i1', 'plots', null, 'cell0')
  }, 40000)

  it('⛔ a chart open alone never says it while its older rows are still on the way', async () => {
    const settings = settingsFor(1000)
    render(<><M.StockChart sym="SLOW" tf="D" noticeScope="alone" settingsOverride={settings} /><M.Note settings={settings} noticeScope="alone" /></>)
    const seen = []
    for (let k = 0; k < 24; k++) { await wait(100); seen.push(sentence()) }
    expect(averages(), 'NON-VACUITY: it is not drawn yet').toBe(0)
    await wait(6500)
    expect(averages()).toBe(1)
    expect([...seen, sentence()].filter(Boolean)).toEqual([])
    cleanup(); S.series.length = 0
  }, 40000)

  it('⛔ an answer about other bars asks nothing: the last symbol\'s, or the short page\'s', async () => {
    render(cells(settingsFor(50), ['OLDC']))
    await wait(2000)
    for (const at of [M.older.olderBarsAt('ELSE', 'D', ROWS.slice(-600)), M.older.olderBarsAt('OLDC', 'D', ROWS)]) {
      await act(async () => { M.older.setWantsOlderBars('i1', 'plots', at, 'cell0') })
      await wait(500)
    }
    expect(deepAsks('OLDC')).toHaveLength(0)
    cleanup()
  }, 40000)
})
