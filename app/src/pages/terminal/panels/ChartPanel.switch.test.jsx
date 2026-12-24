// A TERMINAL PRICE CHART SWITCHES ON THE /charts BOARD'S OWN PATH (chart/useSoloSwitch, 2026-12-09).
//   T1 a security not held yet: the old candles stay whole, and the panel reports them as what is on screen, until the
//      prepare reports; the chart is the same one (never rebuilt)
//   T2 a coin switches as a stock does: from a stock, to another coin, and back, all in the one chart, and the coin the
//      pointer rests on is asked for before the click
//   T3 a security about to be picked (a row under the pointer, the command line) is read from the device, with no network
//   T5 a pointer swept down a list queues one background read at a time, never one per row
//   T4 a frame render that changes nothing the chart reads does not render the chart
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useState } from 'react'
import { render, screen, cleanup, act } from '@testing-library/react'

const st = vi.hoisted(() => ({ held: new Set(), land: null, renders: 0, mounts: 0 }))
const deviceWarm = vi.hoisted(() => vi.fn(() => Promise.resolve(false)))
const net = vi.hoisted(() => vi.fn())
vi.mock('../../../lib/cryptoPairs', async (orig) => ({ ...(await orig()), useCryptoPair: () => null }))
vi.mock('./marketRead', async (orig) => ({ ...(await orig()), useMarketRead: () => ({ body: null }) }))
vi.mock('../../../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../../data/deviceStore/switch', async (orig) => ({ ...(await orig()), deviceStoreEnabled: () => true }))
vi.mock('../../../data/barStore/prefetch', () => ({
  peekDisplayable: (s) => st.held.has(s), holdsBars: (s) => st.held.has(s), peekBars: () => null,
  heldRows: (s) => (st.held.has(s) ? 900 : 0), deepPending: () => false, lakePending: () => false,
  devicePaints: () => false, deviceVerdict: () => ({ paints: false, reason: 'none', held: 'none' }),
  prepareForDisplay: () => new Promise(() => {}), prefetchBarsToIDB: () => {}, watch: () => () => {},
  prepareDailyForDisplay: (s) => new Promise((r) => { st.land = () => { st.held.add(s); r('current') } }),
  warmTypedSymbol: net, warmTypedCandidates: net, prepareTypedDaily: net, deviceWarm,
}))
vi.mock('../../../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
// (2026-12-13) the stock chart's double buffer reads the chart settings it proves a flip against: no request here
vi.mock('../../../hooks/usePreferences', async (orig) => ({ ...(await orig()), default: () => ({ prefs: {} }) }))
vi.mock('../../../components/chart/engine/serverCompute', () => ({ columnsReadyFor: () => true, whenColumnsReady: () => Promise.resolve(true), warmColumnsFor: () => {} }))
vi.mock('../../../components/StockChart', () => ({ default: function Chart(p) {
  st.renders += 1
  const [n] = useState(() => { st.mounts += 1; return st.mounts })
  return <div data-testid="chart" data-n={n}>{p.sym}</div>
} }))
import ChartPanel from './ChartPanel'
import { PanelShownSymContext } from '../../../components/terminal/terminalPanel'
import { primeSoloCharts } from '../../../components/chart/soloPrime'

const report = vi.fn()
const el = (props) => <PanelShownSymContext.Provider value={report}><ChartPanel {...props} /></PanelShownSymContext.Provider>
beforeEach(() => { st.held = new Set(['NVDA']); st.land = null; st.renders = 0; st.mounts = 0; report.mockClear(); deviceWarm.mockClear(); net.mockClear() })
afterEach(cleanup)

describe('GP switches security', () => {
  it('T1 the old candles stay until the new ones can paint whole; one chart throughout', async () => {
    const { rerender } = render(el({ sym: 'NVDA' }))
    expect(report.mock.calls.at(-1)).toEqual(['NVDA'])
    rerender(el({ sym: 'ATEN' }))
    expect(screen.getByTestId('chart').textContent).toBe('NVDA')
    expect(report.mock.calls.at(-1)).toEqual(['NVDA'])
    await act(async () => { st.land(); await Promise.resolve() })
    expect(screen.getByTestId('chart').textContent).toBe('ATEN')
    expect(report.mock.calls.at(-1)).toEqual(['ATEN'])
    expect(st.mounts).toBe(1)
  })

  it('T2 a stock, a coin, another coin, a stock: the old candles stay each time, one chart throughout', async () => {
    const { rerender } = render(el({ sym: 'NVDA' }))
    let shown = 'NVDA'
    for (const next of ['BTCUSD', 'ETHUSD', 'ATEN']) {
      rerender(el({ sym: next }))
      expect(screen.getByTestId('chart').textContent, next).toBe(shown)
      await act(async () => { st.land(); await Promise.resolve() })
      expect(screen.getByTestId('chart').textContent).toBe(next)
      expect(report.mock.calls.at(-1)).toEqual([next])
      shown = next
    }
    expect(st.mounts).toBe(1)
  })

  it('T2b on a coin\'s chart, the coin the pointer rests on is asked for before the click', async () => {
    render(el({ sym: 'BTCUSD', tf: '60' }))
    primeSoloCharts('SOLUSD')
    await act(async () => { await new Promise((r) => setTimeout(r, 90)) })
    expect(net.mock.calls.map((c) => [c[0], c[1], c[2].showExtended])).toEqual([['SOLUSD', '60', true]])
  })

  it('T3 a security about to be picked is read from the device on this chart\'s timeframe, and nothing after it closes', () => {
    const { unmount } = render(el({ sym: 'NVDA', tf: 'W' }))
    primeSoloCharts('aten')
    expect(deviceWarm.mock.calls.map((c) => [c[0], c[1]])).toEqual([['ATEN', 'W']])
    primeSoloCharts('NVDA')
    expect(deviceWarm, 'the one on screen').toHaveBeenCalledTimes(1)
    expect(net).not.toHaveBeenCalled()
    unmount()
    primeSoloCharts('SPY')
    expect(deviceWarm).toHaveBeenCalledTimes(1)
  })

  it('T5 a pointer swept down a list: one background read at a time, the newest row kept, the ones passed dropped', async () => {
    let done = null
    deviceWarm.mockImplementationOnce(() => new Promise((r) => { done = r }))
    render(el({ sym: 'NVDA' }))
    for (let i = 0; i < 30; i++) primeSoloCharts(`ROW${i}`)
    expect(deviceWarm.mock.calls.map((c) => [c[0], c[2].background])).toEqual([['ROW0', true]])
    await act(async () => { done(false); await Promise.resolve(); await Promise.resolve() })
    expect(deviceWarm.mock.calls.map((c) => c[0])).toEqual(['ROW0', 'ROW29'])
  })

  it('T4 a frame render with the same props does not render the chart (CONTROL: a new security does)', () => {
    st.held.add('ATEN')
    const { rerender } = render(el({ sym: 'NVDA' }))
    const was = st.renders
    rerender(el({ sym: 'NVDA' }))
    expect(st.renders).toBe(was)
    rerender(el({ sym: 'ATEN' }))
    expect(st.renders).toBeGreaterThan(was)
  })
})
