// A TERMINAL PRICE CHART'S TYPED SWITCH FLIPS (2026-12-13): the /charts double buffer (chart/useDoubleBuffer, consumed as is)
// under a stock's GP panel, its hidden layer set to the security typed on the command line (chart/soloTyped.js).
//   D1 the typed security, once the text holds, is drawn by the HIDDEN layer: a second chart, under the shown one, which
//      still shows the old security
//   D2 Enter on it FLIPS: the chart that drew it while the member typed is the one shown (no chart drawn anew in Enter's
//      task, no third chart), the old one goes under it; the panel reports the new security as on screen
//   D3 CONTROL: with nothing typed there is no hidden layer and the same switch is no flip
//   D4 a coin typed over a stock flips as a stock does
//   D5 what the member set on the chart is on the next security's, both ways round (components/chart/widgetChoices.js)
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, act } from '@testing-library/react'

const st = vi.hoisted(() => ({ mounts: 0, set: [] }))
const SETTINGS = vi.hoisted(() => ({ look: 1 }))
vi.mock('../../../lib/cryptoPairs', async (orig) => ({ ...(await orig()), useCryptoPair: () => null }))
vi.mock('./marketRead', async (orig) => ({ ...(await orig()), useMarketRead: () => ({ body: null }) }))
vi.mock('../../../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../../data/deviceStore/switch', async (orig) => ({ ...(await orig()), deviceStoreEnabled: () => true }))
vi.mock('../../../components/chart/paintLog', async (orig) => ({ ...(await orig()), recordPaint: () => {} }))
vi.mock('../../../data/barStore/prefetch', async (orig) => ({
  ...(await orig()),
  heldRows: () => 5000, deepPending: () => false, lakePending: () => false, deepUnavailable: () => false, historyComplete: () => true,
  deviceHold: () => null, savedHold: () => null, heldPaints: () => true,
  deepJoinedFor: () => Promise.resolve(), lakeJoined: () => Promise.resolve(),
  warmTypedSymbol: () => Promise.resolve('network'), prepareTypedDaily: () => Promise.resolve('current'),
  warmTypedCandidates: () => null, deviceWarm: () => Promise.resolve(false),
  prepareDailyForDisplay: () => new Promise(() => {}), prepareForDisplay: () => new Promise(() => {}), prefetchBarsToIDB: () => {},
}))
vi.mock('../../../utils/prefetchBars', async (orig) => ({ ...(await orig()), prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../../../components/chart/engine/serverCompute', () => ({ columnsReadyFor: () => true, whenColumnsReady: () => Promise.resolve(true), warmColumnsFor: () => {} }))
vi.mock('../../../hooks/usePreferences', async (orig) => ({ ...(await orig()), default: () => ({ prefs: { chart_settings: SETTINGS } }) }))
// the chart: reports each pass of its symbol to its layer (StockChart's LayerPaintContext report) and hands its view api
vi.mock('../../../components/StockChart', async () => {
  const { useContext, useEffect, useState } = await import('react')
  const { LayerPaintContext } = await import('../../../components/chart/layerPaint')
  const { useWidgetChoice } = await import('../../../components/chart/widgetChoices')
  const meta = () => ({ frame: { fromRight: 152, toRight: -8, locked: false }, activeRange: null, priceAuto: true, replay: { on: false }, plotWidthPx: 1000 })
  return { default: function Chart(p) {
    const report = useContext(LayerPaintContext)
    const [n] = useState(() => { st.mounts += 1; return st.mounts })
    const [bare, setBare] = useWidgetChoice('indicators.hidden', false)
    st.set[n] = setBare
    useEffect(() => { p.onDateNavApi?.({ getDateMeta: meta, restoreView: () => {}, finishSplit: () => false }) }, [])   // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => { if (p.sym) report?.({ sym: p.sym, tf: String(p.tf), ext: !!p.forceExtendedHours, forced: p.forceExtendedHours != null, bars: globalThis.__dbBars?.(p.sym), cutoff: null }) }, [p.sym, p.tf, report])   // eslint-disable-line react-hooks/exhaustive-deps
    return <div data-testid="chart" data-n={n} data-bare={String(bare)} data-how={[p.liveUpdates !== false && 'live', p.forceExtendedHours && 'every hour', p.roundTheClock && 'round the clock', p.breadthSeries && 'series'].filter(Boolean).join()}>{p.sym}</div>
  } }
})

const { default: ChartPanel } = await import('./ChartPanel')
const { PanelShownSymContext } = await import('../../../components/terminal/terminalPanel')
const { typedSoloCharts } = await import('../../../components/chart/soloPrime')
const { __resetSoloTypedForTests } = await import('../../../components/chart/soloTyped')
const { TYPED_LOCAL_SETTLE_MS } = await import('../../../components/chart/typedLocal')
const { __setDoubleBufferBarsSourceForTests } = await import('../../../components/chart/useDoubleBuffer')
const { chartKeyFor } = await import('../../../components/chart/useBarSnapshotBars')
const dbm = await import('../../../components/chart/doubleBuffer')
const nf = await import('../../../components/chart/neighborFrames')

const SYMS = ['AAPL', 'NVDA', 'ETHUSD']
const bars = {}
const report = vi.fn()
const el = (props) => <PanelShownSymContext.Provider value={report}><ChartPanel {...props} /></PanelShownSymContext.Provider>
const layer = (which) => document.querySelector(`[data-db-layer="${which}"] [data-testid="chart"]`)
const tick = (ms = 0) => act(async () => { await new Promise((r) => setTimeout(r, ms)); for (let i = 0; i < 6; i++) await Promise.resolve() })

beforeEach(() => {
  st.mounts = 0; st.set = []
  report.mockClear()
  for (const s of SYMS) bars[s] = Object.freeze([{ t: 1, o: 1, h: 1, l: 1, c: 1, v: 1, s }])
  globalThis.__dbBars = (s) => bars[s]
  const byKey = new Map(SYMS.map((s) => [chartKeyFor({ sym: s, resolvedTf: 'D', showExtended: false, replayCutoff: null, hasOverride: false }), s]))
  __setDoubleBufferBarsSourceForTests((k) => (byKey.has(k) ? bars[byKey.get(k)] : null))
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  dbm.__setDoubleBufferForTests(true)
  dbm.__resetDoubleBufferStatsForTests()
  __resetSoloTypedForTests()
})
afterEach(() => {
  cleanup()
  __resetSoloTypedForTests()
  nf.__setNeighborFramesForTests(null)
  dbm.__setDoubleBufferForTests(null)
  __setDoubleBufferBarsSourceForTests(null)
  delete globalThis.__dbBars
})

describe('GP: the typed security flips', () => {
  it('D1+D2 the typed security is drawn under the shown chart, and Enter flips to it', async () => {
    const { rerender } = render(el({ sym: 'AAPL', tf: 'D' }))
    await tick(30)
    expect(layer('front')?.textContent).toBe('AAPL')
    expect(layer('shadow'), 'nothing typed: no hidden chart').toBeNull()
    act(() => { typedSoloCharts('NVDA') })
    await tick(TYPED_LOCAL_SETTLE_MS + 20)
    await tick(30)
    expect(layer('front').textContent, 'the old security is still the one shown').toBe('AAPL')
    expect(layer('shadow')?.textContent, 'D1: the hidden layer drew the typed security').toBe('NVDA')
    const drawnWhileTyping = layer('shadow').getAttribute('data-n')
    expect(st.mounts).toBe(2)
    // Enter: the shell hands the panel the security
    act(() => { typedSoloCharts(null) })
    rerender(el({ sym: 'NVDA', tf: 'D' }))
    await tick(30)
    expect(layer('front').textContent).toBe('NVDA')
    expect(layer('front').getAttribute('data-n'), 'D2: the chart that drew it while typing is the one shown').toBe(drawnWhileTyping)
    expect(layer('shadow').textContent, 'the old one went under it').toBe('AAPL')
    expect(st.mounts, 'no chart drawn anew').toBe(2)
    expect(dbm.doubleBufferStats().flips).toBe(1)
    expect(report.mock.calls.at(-1)).toEqual(['NVDA'])
  })

  it('D3 CONTROL: nothing typed, no hidden layer, and the switch is no flip', async () => {
    const { rerender } = render(el({ sym: 'AAPL', tf: 'D' }))
    await tick(30)
    rerender(el({ sym: 'NVDA', tf: 'D' }))
    await tick(30)
    expect(dbm.doubleBufferStats().flips).toBe(0)
    expect(document.querySelectorAll('[data-testid="chart"]')).toHaveLength(1)
  })

  it('D4 a coin typed over a stock is drawn under it, and Enter flips to it', async () => {
    const { rerender } = render(el({ sym: 'AAPL', tf: 'D' }))
    await tick(30)
    act(() => { typedSoloCharts('ETHUSD') })
    await tick(TYPED_LOCAL_SETTLE_MS + 20)
    await tick(30)
    expect([layer('front').textContent, layer('shadow')?.textContent]).toEqual(['AAPL', 'ETHUSD'])
    expect([layer('front'), layer('shadow')].map((l) => l.getAttribute('data-how')), 'each layer by its own symbol').toEqual(['live', 'every hour,round the clock,series'])
    act(() => { typedSoloCharts(null) })
    rerender(el({ sym: 'ETHUSD', tf: 'D' }))
    await tick(30)
    expect(layer('front').textContent).toBe('ETHUSD')
    expect([st.mounts, dbm.doubleBufferStats().flips]).toEqual([2, 1])
  })

  it('D5 every indicator hidden on one security: hidden on the next one too, and shown again on the one after', async () => {
    const { rerender } = render(el({ sym: 'AAPL', tf: 'D' }))
    await tick(30)
    const go = async (sym) => {
      act(() => { typedSoloCharts(sym) })
      await tick(TYPED_LOCAL_SETTLE_MS + 20)
      await tick(300)
      act(() => { typedSoloCharts(null) })
      rerender(el({ sym, tf: 'D' }))
      await tick(30)
      return [layer('front').textContent, layer('front').getAttribute('data-n'), layer('front').getAttribute('data-bare')]
    }
    act(() => { st.set[1](true) })
    expect(await go('NVDA'), 'the second chart').toEqual(['NVDA', '2', 'true'])
    act(() => { st.set[2](false) })
    expect(await go('AAPL'), 'the first one again').toEqual(['AAPL', '1', 'false'])
    expect([st.mounts, dbm.doubleBufferStats().flips]).toEqual([2, 2])
  })
})
