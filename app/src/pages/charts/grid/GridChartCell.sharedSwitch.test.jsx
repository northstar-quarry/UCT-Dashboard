// A MULTI-CHART CELL SWITCHES ON THE BOARD'S OWN PATH (chart/useSoloSwitch, 2026-12-09). The cell handed its ticker
// straight to StockChart: the old candles were torn down before the new ones existed, nothing was prepared ahead, and a
// typed ticker read nothing before Enter (the device sweep: 0-33% of typed grid switches inside 60 ms).
//   S1 a ticker not held yet: the cell keeps drawing the old one, its header too, until the prepare reports
//   S2 a ticker held whole: drawn at once
//   S3 an empty cell: its first ticker is drawn at once (nothing to keep), a cleared one is cleared at once
//   S4 the chart paints under an identity (the switch then counts the rows THIS cell's view draws)
//   S5 typing: the device read on the key with no network; the pool's warms on the cell's own timeframe and session
//   S6 a timeframe button the pointer RESTS on (the main chart's ChartTfBar rule): the device read of that timeframe, never of the one shown
//   S8 (red first, 2026-12-30) the mouse on the timeframe buttons: the ticker shown goes on the live stream at each of them (prefetch tfsAhead)
import { describe, it, test, expect, vi, beforeEach } from 'vitest'
import { useContext } from 'react'
import { render, screen, act, fireEvent } from '@testing-library/react'
import { TF_HOVER_REST_MS } from '../../../components/chart/pane/ChartTfBar'

const st = vi.hoisted(() => ({ held: new Set(), land: null, members: [], search: null }))
const pf = vi.hoisted(() => ({
  deviceWarm: vi.fn(() => Promise.resolve(false)), warmTypedSymbol: vi.fn(() => Promise.resolve('cache')),
  warmTypedCandidates: vi.fn(), prepareTypedDaily: vi.fn(() => null), tfsAhead: vi.fn(),
}))
vi.mock('../../../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../../data/deviceStore/switch', async (orig) => ({ ...(await orig()), deviceStoreEnabled: () => true }))
vi.mock('../../../data/barStore/prefetch', () => ({
  peekDisplayable: (s) => st.held.has(s), holdsBars: (s) => st.held.has(s), peekBars: () => null,
  heldRows: (s) => (st.held.has(s) ? 900 : 0), deepPending: () => false, lakePending: () => false,
  devicePaints: () => false, deviceVerdict: () => ({ paints: false, reason: 'none', held: 'none' }),
  prepareForDisplay: () => new Promise(() => {}), prefetchBarsToIDB: () => {}, watch: () => () => {},
  prepareDailyForDisplay: (s) => new Promise((r) => { st.land = () => { st.held.add(s); r('current') } }),
  ...pf,
}))
vi.mock('../../../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../../../components/chart/engine/serverCompute', () => ({ columnsReadyFor: () => true, whenColumnsReady: () => Promise.resolve(true), warmColumnsFor: () => {} }))
vi.mock('../../../components/StockChart', async () => {
  const { PaintMemberContext } = await import('../../../components/chart/paintLog')
  return { default: (p) => { st.members.push(useContext(PaintMemberContext)); return <div data-testid="chart">{p.sym}_{p.tf}</div> } }
})
vi.mock('../../../components/chart/SymbolSearch', async () => {
  const { forwardRef } = await import('react')
  return { default: forwardRef((p, _r) => { st.search = p; return <span data-testid="search">{p.sym}</span> }) }
})
vi.mock('../widgets/ChartDayGain', () => ({ default: () => null }))
vi.mock('../widgets/ChartMarketClock', () => ({ default: () => null }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useWatchlistAlerts', () => ({ default: () => ({ createAlert: () => {} }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../components/chart/pane/useHeaderStatItems', () => ({ default: () => ({ metaItems: [], shownCustomStats: null, onHeaderCustomStats: () => {}, nextEarningsHintDate: null }) }))
vi.mock('../../../hooks/useEtfSymbols', () => ({ default: () => ({ isEtf: () => false }) }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {}, loading: false }) }))

import GridChartCell from './GridChartCell'

const el = (cell) => <GridChartCell cell={cell} badge={null} rationale={null} scanning={false} onChange={() => {}} crosshairBus={null}
  rangeBus={null} isActive={() => true} dailyDefaultBars={126} canvasTheme={null} onOpenSettings={() => {}} onBarsReady={() => {}}
  isMaximized={false} onToggleMaximize={() => {}} deepWarm={false} />
const cell = (sym, tf = 'D') => ({ id: 'c1', sym, tf })
const shown = () => screen.queryByTestId('chart')?.textContent ?? null

beforeEach(() => { st.held = new Set(['SPY']); st.land = null; st.members = []; st.search = null; for (const f of Object.values(pf)) f.mockClear() })

describe('the switch', () => {
  it('S1 a ticker not held yet: the old chart and its header stay until the prepare reports', async () => {
    const { rerender } = render(el(cell('SPY')))
    expect(shown()).toBe('SPY_D')
    rerender(el(cell('OGCP')))
    expect(shown(), 'the old candles, never a torn-down chart').toBe('SPY_D')
    expect(screen.getByTestId('search').textContent, 'never a new name over old candles').toBe('SPY')
    await act(async () => { st.land(); await Promise.resolve() })
    expect(shown()).toBe('OGCP_D')
    expect(screen.getByTestId('search').textContent).toBe('OGCP')
  })

  it('S2 a ticker held whole is drawn at once', () => {
    st.held.add('RSSL')
    const { rerender } = render(el(cell('SPY')))
    rerender(el(cell('RSSL')))
    expect(shown()).toBe('RSSL_D')
  })

  it('S3 an empty cell: the first ticker at once, and a cleared one at once', () => {
    const { rerender } = render(el(cell(null)))
    expect(shown()).toBeNull()
    rerender(el(cell('OGCP')))
    expect(shown()).toBe('OGCP_D')
    rerender(el(cell(null)))
    expect(shown()).toBeNull()
  })

  it('S4 the chart paints under one identity, kept across a switch', () => {
    st.held.add('RSSL')
    const { rerender } = render(el(cell('SPY')))
    rerender(el(cell('RSSL')))
    expect(st.members[0]).toBeTruthy()
    expect(new Set(st.members).size).toBe(1)
  })
})

describe('ahead of the switch', () => {
  it('S5 typing: the device read with the key, and the pool on the cell\'s own timeframe', () => {
    render(el(cell('SPY')))
    st.search.onTypedLocal(['SPY', 'NVDA', 'NVDL'])
    expect(pf.deviceWarm.mock.calls.map((c) => [c[0], c[1]])).toEqual([['NVDA', 'D']])
    expect(pf.warmTypedSymbol, 'the keystroke asks no network').not.toHaveBeenCalled()
    st.search.onTypedCandidates(['NVDA', 'NVDL'])
    expect(pf.warmTypedCandidates.mock.calls[0].slice(0, 2)).toEqual([['NVDA', 'NVDL'], 'D'])
    st.search.onTypedCandidates(['NVDA', 'NVDL'])
    expect(pf.warmTypedSymbol.mock.calls.map((c) => [c[0], c[1]]), 'the top name once').toEqual([['NVDA', 'D']])
    expect(pf.warmTypedSymbol.mock.calls[0][2].cover).toBeGreaterThanOrEqual(600)
    expect(pf.prepareTypedDaily).toHaveBeenCalledTimes(1)
    st.search.onTypedCandidates(null)
    st.search.onTypedLocal(null)
    expect(pf.warmTypedCandidates).toHaveBeenCalledTimes(2)
  })

  it('S5b an intraday cell runs no daily prepare, and names its session (the 1h key depends on it)', () => {
    render(el(cell('SPY', '60')))
    st.search.onTypedIntent('NVDA')
    expect(pf.prepareTypedDaily).not.toHaveBeenCalled()
    expect(pf.warmTypedSymbol.mock.calls[0]).toEqual(['NVDA', '60', expect.objectContaining({ showExtended: true })])
  })

  // (2026-12-19) the cell's timeframe row is ChartPane's own ChartTfBar now (owner: every chart's header the main
  // chart's), so a button is NAMED by the main chart's rule: a mouse resting TF_HOVER_REST_MS on it (or a press).
  const withMouse = (fn) => async () => {
    const saved = window.PointerEvent
    window.PointerEvent = class extends MouseEvent { constructor(t, i = {}) { super(t, i); this.pointerType = i.pointerType || '' } }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try { await fn() } finally { vi.useRealTimers(); window.PointerEvent = saved }
  }
  const rest = (name) => {
    fireEvent.pointerEnter(screen.getByRole('button', { name }), { pointerType: 'mouse' })
    act(() => { vi.advanceTimersByTime(TF_HOVER_REST_MS) })
  }

  it('S6 a timeframe button under the pointer is read from the device; the one shown is not', withMouse(() => {
    render(el(cell('SPY')))
    rest('1D')
    expect(pf.deviceWarm).not.toHaveBeenCalled()
    rest('1h')
    expect(pf.deviceWarm.mock.calls.map((c) => [c[0], c[1], c[2].background])).toEqual([['SPY', '60', true]])
  }))

  it('S8 (red first) the mouse on the timeframe buttons: the ticker shown, at each of them, in the cell\'s hours', withMouse(() => {
    render(el(cell('SPY', '5')))
    fireEvent.pointerDown(screen.getByRole('button', { name: '1h' }), { pointerType: 'mouse', button: 0, bubbles: true })
    expect(pf.tfsAhead.mock.calls).toEqual([['SPY', expect.arrayContaining(['1', '5', '15', '30', '60']), { showExtended: expect.any(Boolean) }]])
  }))

  it('S7 a pointer crossing the timeframe bar: one read at a time, the newest kept, the ones passed dropped', withMouse(async () => {
    let done = null
    pf.deviceWarm.mockImplementationOnce(() => new Promise((r) => { done = r }))
    render(el(cell('SPY')))
    for (const name of ['1m', '5m', '15m', '30m', '1h']) rest(name)
    expect(pf.deviceWarm.mock.calls.map((c) => c[1])).toEqual(['1'])
    await act(async () => { done(false); await Promise.resolve(); await Promise.resolve() })
    expect(pf.deviceWarm.mock.calls.map((c) => c[1])).toEqual(['1', '60'])
  }))

  it('S7b a pointer that passes over a button without resting on it reads nothing (the main chart\'s rule)', withMouse(() => {
    render(el(cell('SPY')))
    fireEvent.pointerEnter(screen.getByRole('button', { name: '1h' }), { pointerType: 'mouse' })
    fireEvent.pointerLeave(screen.getByRole('button', { name: '1h' }), { pointerType: 'mouse' })
    act(() => { vi.advanceTimersByTime(TF_HOVER_REST_MS * 2) })
    expect(pf.deviceWarm).not.toHaveBeenCalled()
  }))
})

test('a warm that throws costs the cell nothing', () => {
  pf.deviceWarm.mockImplementationOnce(() => { throw new Error('x') })
  render(el(cell('SPY')))
  expect(() => st.search.onTypedLocal(['NVDA'])).not.toThrow()
  expect(shown()).toBe('SPY_D')
})
