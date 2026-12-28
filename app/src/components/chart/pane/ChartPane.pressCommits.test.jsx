// ⭐ (2026-12-28, press design B) WHAT ONE PRESS COSTS A WHOLE PANE, HEADER AND CHART: the real ChartPane over the real StockChart, on
// the bar store, switched onto a symbol whose rows the store holds, as a click does when no hidden layer is ready
// (press-profile 2026-12-28: three commits and 226 component renders a press on production). Everything React runs
// synchronously from the press is inside it: its commits, their layout and passive effects, and what those start.
//   PC1 (red first) the counts, each piece of design B on and off (the log names them). With all of them on: the chart body
//       renders once, and the ONE commit after the press's own holds the readout and nothing else (its numbers are read off the
//       chart's own pass, the layout effect of the press's commit). MEASURED 2026-12-28, off -> on, per press: on 60m 3 commits
//       -> 2, 146 component renders -> 114, the chart body 3 -> 1; on D 2 -> 2, 129 -> 113, 1.3 -> 1
//   PC2 (red first) THE FIRST FRAME THAT SHOWS THE NEW CANDLES SHOWS THE NEW HEADER AND THE NEW READOUT, on D and on 60m; the same
//       with every switch off
//   PC3 THE HIDDEN LAYER (what cost PR #5868 its arrows: a layer that reports later is a refused press): the double buffer's hidden
//       pane is re-targeted to a row the store holds, as a transition, as useDoubleBuffer does it. Counted up to the moment its
//       chart REPORTS the row: the pane's commits, the component renders and the body's renders. No piece may raise a commit
//       or a body render there. MEASURED 2026-12-28, off -> all on: on 60m 3 commits -> 2, 149 renders -> 114, the body 3 -> 1; on
//       D 3 -> 2, 132 -> 113, the body 1 -> 1. "Off" counted the same here with master's own chart sources in place of these
//   PC4 (2026-12-28, `uct.press.tfUnsplit`, chart/tfUnsplit.js) A DEEP HIDDEN LAYER ON THE BAR STORE, sent to a row in one synchronous
//       commit as a timeframe button's preparation sends it: marked, its chart reports inside that commit though it holds over
//       9,000 rows (its lines are handed the plot window); not marked, only after it
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest'
import { Profiler, startTransition, useState } from 'react'
import { flushSync } from 'react-dom'
import { render, act, cleanup } from '@testing-library/react'
import { pinWallClock } from '../../../testing/pinnedWallClock'
import { loadWithBarStore } from '../../../testing/barStoreModes'
import { renderedComponents } from '../../../lib/reactProfHook'

const S = vi.hoisted(() => ({ series: [], subs: new Set(), snap: { prices: {}, staleSymbols: new Set(), connected: false }, ranges: new Set(), renders: 0, range: null }))
vi.mock('../useNeighborFrames', async (orig) => {
  const real = await orig()
  return { ...real, useNeighborFrames: (o) => { S.renders += 1; return real.useNeighborFrames(o) } }
})
vi.mock('../../../lib/realtimeBarsGate', () => ({ realtimeBarsEnabled: () => false }))
vi.mock('../../../lib/priceStreamManager', () => ({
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
        if (last && String(last.time) === String(p.time)) s.points[s.points.length - 1] = { ...p }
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
      // the view, as the library keeps it: a logical range the chart sets, read back as set, announced to listeners
      applyOptions: () => {}, fitContent: () => {},
      setVisibleLogicalRange: (r) => { S.range = r ? { from: r.from, to: r.to } : null; for (const h of [...S.ranges]) h(S.range) },
      getVisibleLogicalRange: () => S.range,
      setVisibleRange: () => {}, scrollToPosition: () => {}, subscribeVisibleLogicalRangeChange: (h) => S.ranges.add(h),
      unsubscribeVisibleLogicalRangeChange: (h) => S.ranges.delete(h), timeToCoordinate: () => 0, coordinateToTime: () => null,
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
vi.mock('../../../utils/barsIDB', async (orig) => ({ ...(await orig()), idbGet: async () => null, idbPut: async () => {}, idbPutMonotonic: async () => {} }))
vi.mock('../../../hooks/useRealtimeBars', () => ({ default: () => ({}) }))
vi.mock('../../../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))
vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({ user: null, plan: 'free', isPaid: false, loading: false }),
  useIsPaid: () => false,
  AuthContext: { Provider: ({ children }) => children },
}))
vi.mock('../ChartSettingsModal', () => ({ default: () => null }))
vi.mock('../../../pages/charts/widgets/ChartMarketClock', () => ({ default: () => <span /> }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))

// Tue 2026-11-10 11:00 ET, mid-session
const clock = pinWallClock('2026-11-10T16:00:00Z')
afterAll(() => clock.restore())
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
const candle = () => S.series.filter((s) => s.kind === 'candle').at(-1)
const lastClose = () => (candle()?.points || []).filter((pt) => Number.isFinite(pt.close)).at(-1)?.close

const dailyRows = (n, k) => {
  const out = []
  const d = new Date(Date.UTC(2026, 10, 9))
  while (out.length < n) {
    const iso = d.toISOString().slice(0, 10)
    const dow = d.getUTCDay()
    if (dow !== 0 && dow !== 6) out.unshift({ t: iso, o: 99 * k, h: 101 * k, l: 98 * k, c: 100 * k, v: 1_000_000 })
    d.setUTCDate(d.getUTCDate() - 1)
  }
  return out
}
// 60m: RTH hourly rows (09:30 .. 15:30 ET), Nov 2026 is EST (UTC-5)
const hourlyRows = (days, k) => {
  const out = []
  const d = new Date(Date.UTC(2026, 10, 9))
  let left = days
  while (left > 0) {
    const dow = d.getUTCDay()
    if (dow !== 0 && dow !== 6) {
      const open = Math.floor(d.getTime() / 1000) + 14 * 3600 + 1800
      const day = []
      for (let h = 0; h < 7; h++) day.push({ t: open + h * 3600, o: 99 * k, h: 101 * k, l: 98 * k, c: 100 * k, v: 50_000 })
      out.unshift(...day)
      left -= 1
    }
    d.setUTCDate(d.getUTCDate() - 1)
  }
  return out
}
const SYMS = { AAA: 1, BBB: 1.5, CCC: 2, DDD: 2.5, EEE: 3 }
// rows of different lengths, as real symbols have (different listing dates)
const LEN = { AAA: 1, BBB: 0.6, CCC: 1.3, DDD: 0.8, EEE: 10 }   // (EEE: the deep one, PC4)
function stubFetch() {
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    const m = /\/api\/bars\/([A-Z]+)/.exec(u)
    if (!m || !SYMS[m[1]]) return Promise.resolve({ ok: true, status: 200, json: async () => ({}) })
    const tf = /[?&]tf=([^&]+)/.exec(u)?.[1] || 'D'
    const rows = tf === 'D' ? dailyRows(Math.round(1200 * LEN[m[1]]), SYMS[m[1]]) : hourlyRows(Math.round(150 * LEN[m[1]]), SYMS[m[1]])
    const body = { ticker: m[1], tf, bars: rows, newest_bar_is_forming: false }
    return Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, clone() { return this }, json: async () => body })
  }))
}


/** What a ReadoutIsland renders under it. */
const READOUT = new Set(['ReadoutIsland', 'LegendRow', 'RowActs', 'UIcon', 'StickyText', 'IndicatorChip'])
const PIECES = ['afterPaint', 'tfOnePass', 'heldSpan', 'headerInRender', 'quietResets']
const noop = () => {}
const MEMBER = {}

/** The fiber of the <Profiler> around the pane (its subtree is timed, so each commit's renders can be read off it). */
function profilerFiber(container) {
  const key = Object.keys(container).find((k) => k.startsWith('__reactContainer$'))
  let f = container[key]?.stateNode?.current ?? null
  while (f && f.tag !== 12) f = f.child
  return f
}

/** Mount AAA, then press onto BBB, CCC and DDD with their rows held: per press, the pane's commits, the component renders under it,
 *  the chart body's renders, and what the frame after the press shows. */
async function scanPresses(M, tf) {
  let commits = [], container = null
  const onRender = () => { const f = profilerFiber(container); commits.push(f ? renderedComponents(f).map((r) => r[0]) : []) }
  const view = (sym) => (
    <M.PaintMemberContext.Provider value={MEMBER}>
      <Profiler id="pane" onRender={onRender}>
        <M.ChartPane sym={sym} tf={tf} onTfChange={noop} onSymbolChange={noop} onTypedIntent={noop} stockChartProps={{ backgroundWarm: true, alwaysShowLegend: true }} />
      </Profiler>
    </M.PaintMemberContext.Provider>
  )
  S.series.length = 0
  container = document.createElement('div')
  document.body.appendChild(container)
  const r = render(view('AAA'), { container })
  await wait(2500)
  expect(candle()?.points.length, 'AAA painted').toBeGreaterThan(100)
  const keyOf = (sym, ext) => M.chartKeyFor({ sym, resolvedTf: tf, showExtended: ext, replayCutoff: null, hasOverride: false })
  const ext = M.store.isActive(keyOf('AAA', true))
  expect(M.store.isActive(keyOf('AAA', ext)), 'the mounted chart holds the key the test prepares the next one under').toBe(true)
  const out = []
  for (const sym of ['BBB', 'CCC', 'DDD']) {
    const key = keyOf(sym, ext)
    M.store.registry.acquire(key)
    await act(async () => { await M.store.ensure(key, { priority: 'urgent' }) })
    await wait(400)
    commits = []; S.renders = 0
    let frame = null
    act(() => {
      flushSync(() => { r.rerender(view(sym)) })
      // the frame: header, readout and candles as the browser would paint them now
      // (without the words for a screen reader, which are rewritten 600 ms after a change settles: ChartSpokenSummary)
      const shown = container.cloneNode(true)
      for (const el of shown.querySelectorAll('.sr-only')) el.remove()
      const text = shown.textContent
      frame = { candles: lastClose(), header: text.includes(sym), old: ['AAA', 'BBB', 'CCC', 'DDD'].filter((s) => s !== sym && text.includes(s)), readout: text.includes((100 * SYMS[sym]).toFixed(2)) }
    })
    out.push({ sym, commits: commits.length, renders: commits.reduce((n, c) => n + c.length, 0), body: S.renders, by: commits.map((c) => c.length), later: [...new Set(commits.slice(1).flat())], frame })
    await wait(900)
  }
  r.unmount()
  return out
}

/** The same pane as a HIDDEN layer: re-targeted in a transition; each count is taken when its chart reports the new row. */
async function scanRetargets(M, tf) {
  let commits = [], container = null, setSym = null, want = null, at = null, told = null
  const onRender = () => { const f = profilerFiber(container); told = f?.actualStartTime ?? null; commits.push(f ? renderedComponents(f).map((r) => r[0]) : []) }
  const vis = M.createBoardVisibility({ layer: true, current: true })
  const report = (r) => {
    if (at || r.sym !== want) return
    // (a report made inside a commit's layout phase: React has not told the Profiler of that commit yet, so it is read off
    // the tree and counted too)
    const f = profilerFiber(container)
    const open = f && f.actualStartTime !== told ? [renderedComponents(f)] : []
    const upTo = [...commits, ...open]
    at = { commits: upTo.length, renders: upTo.reduce((n, c) => n + c.length, 0), body: S.renders }
  }
  function Layer() {
    const [sym, set] = useState('AAA')
    setSym = set
    return (
      <M.BoardVisibilityContext.Provider value={vis}>
        <M.LayerPaintContext.Provider value={report}>
          <M.PaintMemberContext.Provider value={MEMBER}>
            <Profiler id="pane" onRender={onRender}>
              <M.ChartPane sym={sym} tf={tf} onTfChange={noop} onSymbolChange={noop} onTypedIntent={noop} stockChartProps={{ backgroundWarm: true, alwaysShowLegend: true }} />
            </Profiler>
          </M.PaintMemberContext.Provider>
        </M.LayerPaintContext.Provider>
      </M.BoardVisibilityContext.Provider>
    )
  }
  S.series.length = 0
  container = document.createElement('div')
  document.body.appendChild(container)
  const r = render(<Layer />, { container })
  await wait(2500)
  expect(candle()?.points.length, 'AAA painted').toBeGreaterThan(100)
  act(() => { vis.set('hidden') })
  await wait(300)
  const keyOf = (sym, ext) => M.chartKeyFor({ sym, resolvedTf: tf, showExtended: ext, replayCutoff: null, hasOverride: false })
  const ext = M.store.isActive(keyOf('AAA', true))
  const out = []
  for (const sym of ['BBB', 'CCC', 'DDD']) {
    const key = keyOf(sym, ext)
    M.store.registry.acquire(key)
    await act(async () => { await M.store.ensure(key, { priority: 'urgent' }) })
    await wait(400)
    commits = []; S.renders = 0; at = null; want = sym
    await act(async () => { startTransition(() => setSym(sym)); await new Promise((ok) => setTimeout(ok, 60)) })
    await wait(1200)   // (past the chart's own timers of this row, 900 ms the longest: none lands in the next one's count)
    expect(at, `${sym}: SCENE, the hidden chart never reported its row`).not.toBe(null)
    out.push({ sym, ...at, all: commits.length })
  }
  r.unmount()
  return out
}
/** The hidden pane sent to EEE in one synchronous commit: the rows its chart reported inside it (null: none), and after it. */
async function deepLayer(M, tf, marked) {
  let setSym = null
  const got = []
  const vis = M.createBoardVisibility({ layer: true, current: true })
  function Layer() {
    const [sym, set] = useState('AAA')
    setSym = set
    return (
      <M.BoardVisibilityContext.Provider value={vis}>
        <M.LayerPaintContext.Provider value={(r) => { if (r.sym === 'EEE') got.push(r.bars?.length ?? 0) }}>
          <M.PaintMemberContext.Provider value={MEMBER}>
            <M.ChartPane sym={sym} tf={tf} onTfChange={noop} onSymbolChange={noop} onTypedIntent={noop} stockChartProps={{ backgroundWarm: true, alwaysShowLegend: true }} />
          </M.PaintMemberContext.Provider>
        </M.LayerPaintContext.Provider>
      </M.BoardVisibilityContext.Provider>
    )
  }
  S.series.length = 0
  const r = render(<Layer />)
  await wait(2500)
  act(() => { vis.set('hidden') })
  await wait(300)
  const keyOf = (sym, ext) => M.chartKeyFor({ sym, resolvedTf: tf, showExtended: ext, replayCutoff: null, hasOverride: false })
  const key = keyOf('EEE', M.store.isActive(keyOf('AAA', true)))
  M.store.registry.acquire(key)
  await act(async () => { await M.store.ensure(key, { priority: 'urgent' }) })
  await wait(400)
  vis.tfAim = marked ? { sym: 'EEE', tf, until: performance.now() + 60000 } : null
  let inside = null
  act(() => { flushSync(() => setSym('EEE')); inside = got[0] ?? null })
  await wait(1500)
  r.unmount()
  return { inside, after: got[0] ?? null }
}
/** The least of the three re-targets: about one in fifty holds an extra commit of the page's own, with every piece on or off. */
const least = (l, k) => Math.min(...l.map((x) => x[k]))
const mean = (l, k) => Math.round((l.reduce((n, x) => n + x[k], 0) / l.length) * 10) / 10

describe('one press on a real pane', () => {
  let M
  beforeAll(async () => {
    stubFetch()
    M = await loadWithBarStore(true, async () => ({
      ChartPane: (await import('./ChartPane')).default,
      PaintMemberContext: (await import('../paintLog')).PaintMemberContext,
      store: (await import('../../../data/barStore/index')).getBarStore(),
      chartKeyFor: (await import('../useBarSnapshotBars')).chartKeyFor,
      press: await import('../pressSwitch'),
      BoardVisibilityContext: (await import('../boardVisibility')).BoardVisibilityContext,
      createBoardVisibility: (await import('../boardVisibility')).createBoardVisibility,
      LayerPaintContext: (await import('../layerPaint')).LayerPaintContext,
    }))
  }, 60_000)
  const set = (v) => { for (const p of PIECES) M.press.__setPressSwitchForTests(p, v) }
  afterEach(() => { set(null); cleanup() })

  it('PC4 (red first) a deep hidden layer a timeframe button named reports inside its commit; not named, after it', async () => {
    set(false)
    const named = await deepLayer(M, '60', true)
    expect(named.inside, 'reported nothing inside the commit').not.toBe(null)
    expect(named.inside, 'NON-VACUITY: a deep layer').toBeGreaterThan(9000)
    const plain = await deepLayer(M, '60', false)
    expect(plain.inside, 'CONTROL: a layer nobody named is still split').toBe(null)
    expect(plain.after).toBeGreaterThan(9000)
  }, 60_000)

  for (const tf of ['D', '60']) {
    it(`${tf}: PC1 the counts with design B on and off; PC2 the first frame with the new candles has the new header and readout`, async () => {
      const table = {}
      for (const [name, on] of [['off', []], ...PIECES.slice(2).map((p) => [p, [p]]), ['all', PIECES]]) {
        set(false)
        for (const p of on) M.press.__setPressSwitchForTests(p, true)
        const l = await scanPresses(M, tf)
        table[name] = { commits: mean(l, 'commits'), renders: mean(l, 'renders'), body: mean(l, 'body'), by: l.map((x) => x.by.join('+')), later: [...new Set(l.flatMap((x) => x.later))] }
        for (const x of l) {
          expect(x.frame.candles, `${name} ${x.sym}: SCENE, the press did not draw the new candles`).toBe(100 * SYMS[x.sym])
          expect([x.frame.header, x.frame.old], `${name} ${x.sym}: the header at the first frame with the new candles`).toEqual([true, []])
          expect(x.frame.readout, `${name} ${x.sym}: the readout at the first frame with the new candles`).toBe(true)
        }
      }
      console.log(`[press commits] ${tf} ${JSON.stringify(table, (k, v) => (k === 'later' ? v.slice(0, 14) : v))}`)
      expect(table.all.commits).toBeLessThanOrEqual(2)
      expect(table.off.commits + table.off.renders).toBeGreaterThan(table.all.commits + table.all.renders)
      expect(table.all.later.filter((n) => !READOUT.has(n)), "after the press's own commit something besides the readout rendered").toEqual([])
      expect(table.off.later.filter((n) => !READOUT.has(n)).length, 'CONTROL: with design B off nothing else renders there').toBeGreaterThan(0)
      expect(table.all.body, 'the chart body renders once a press').toBe(1)
    }, 170_000)

    it(`${tf}: PC3 a hidden layer's re-target, up to its chart's report`, async () => {
      const table = {}
      // ('off' first AND last: what the first pane of a file costs alone, its lazy parts, must not be read as a piece's gain)
      for (const [name, on] of [['first', []], ['off', []], ...PIECES.slice(2).map((p) => [p, [p]]), ['all', PIECES], ['offAgain', []]]) {
        set(false)
        for (const p of on) M.press.__setPressSwitchForTests(p, true)
        const l = await scanRetargets(M, tf)
        table[name] = { commits: least(l, 'commits'), renders: least(l, 'renders'), body: least(l, 'body'), each: l.map((x) => `${x.commits}/${x.renders}/${x.body}`) }
      }
      console.log(`[hidden report] ${tf} ${JSON.stringify(table)}`)
      expect([table.offAgain.commits, table.offAgain.body], 'NON-VACUITY: the same setting reads the same').toEqual([table.off.commits, table.off.body])
      for (const [name, t] of Object.entries(table)) {
        if (name === 'first') continue
        expect(t.commits, `${name}: commits of the hidden pane before its chart reported`).toBeLessThanOrEqual(table.off.commits)
        expect(t.body, `${name}: chart body renders before the report`).toBeLessThanOrEqual(table.off.body)
      }
    }, 170_000)
  }
})
