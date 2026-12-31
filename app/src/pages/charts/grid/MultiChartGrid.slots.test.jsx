// THE GRID'S MOUNT QUEUE FREES A SLOT WHEN ITS CELL SHOWS THE TICKER ASKED FOR (2026-12-10). The chart's own ready signal
// fires once per mount and a ticker change keeps the chart mounted, so every swap held its slot for the 5 s safety
// timeout: eight charts given new tickers loaded three, three more at 5 s, the last two at 10 s. The real grid, cells and
// queue; a stand-in chart (its signal once per mount, as the real one's) and switch (`hold`: a ticker not ready yet).
//   G1 eight new tickers at once: all eight shown, no timer needed
//   G2 CONTROL: the queue still bounds the reads: tickers not ready hold their slots, the fourth waits, one ready lets it in
//   G3 three tickers typed, then a fourth within the 5 s: shown at once; one typed and typed back leaves no slot held
//   G5 a cell that left the board and came back (Undo, a regrown layout) waits its turn
//   G4 a ticker the device store paints whole does not wait behind three server reads; one it does not, waits
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { render, screen, act, cleanup } from '@testing-library/react'

const H = vi.hoisted(() => ({ prefs: {}, hold: new Set(), slow: new Set(), device: new Set(), short: new Set(), subs: new Set(), n: 0 }))
const deviceWarm = vi.hoisted(() => vi.fn(() => Promise.resolve(true)))
// (the grid's hidden chart is no part of this: MultiChartGrid.typedLayer.test)
vi.mock('./gridTypedLayer', async (orig) => ({ ...(await orig()), createGridLayer: () => null }))
vi.mock('../../../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../../data/deviceStore/switch', async (orig) => ({ ...(await orig()), deviceStoreEnabled: () => true }))
vi.mock('../../../data/barStore/prefetch', () => ({
  deviceWarm, devicePaints: (s) => H.device.has(s), heldRows: (s) => (H.short.has(s) ? 40 : 900),
  warmTypedSymbol: () => {}, warmTypedCandidates: () => {}, prepareTypedDaily: () => null,
}))
vi.mock('../../../hooks/useSymbolHandoff', () => ({
  default: (requested) => {
    useSyncExternalStore((cb) => { H.subs.add(cb); return () => H.subs.delete(cb) }, () => H.n)
    const shown = useRef(requested)
    if (!H.hold.has(requested)) shown.current = requested
    return shown.current
  },
}))
vi.mock('../../../components/StockChart', () => ({ default: (p) => {
  const once = useRef(false)
  useEffect(() => { if (!once.current && !H.slow.has(p.sym)) { once.current = true; p.onBarsReady?.() } })
  return <div data-testid="chart" data-cell={p.chartId}>{p.sym}</div>
} }))
vi.mock('../../../components/chart/SymbolSearch', async () => { const { forwardRef } = await import('react'); return { default: forwardRef(() => null) } })
vi.mock('../widgets/ChartDayGain', () => ({ default: () => null }))
vi.mock('../widgets/ChartMarketClock', () => ({ default: () => null }))
vi.mock('../../../components/chart/pane/useHeaderStatItems', () => ({ default: () => ({ metaItems: [], shownCustomStats: null, onHeaderCustomStats: () => {}, nextEarningsHintDate: null }) }))
vi.mock('../../../hooks/useEtfSymbols', () => ({ default: () => ({ isEtf: () => false }) }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useWatchlistAlerts', () => ({ default: () => ({ createAlert: () => {} }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false }) }))
vi.mock('../../../hooks/useLivePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../../../utils/barsWarm', async (orig) => ({ ...(await orig()), prefetchGridWarm: () => {} }))
vi.mock('../../../components/chart/ChartSettingsModal', () => ({ default: () => null }))
vi.mock('../../../hooks/usePreferences', async (orig) => ({ ...(await orig()), default: () => ({ prefs: H.prefs, setPref: () => {}, loading: false }) }))
vi.mock('../../../context/AuthContext', () => ({ useAuth: () => ({ user: null }), AuthContext: { Provider: ({ children }) => children } }))
vi.mock('react-router-dom', async (orig) => ({ ...(await orig()), useSearchParams: () => [new URLSearchParams()] }))
vi.mock('../WorkspaceContext', () => ({ useWorkspace: () => ({ chartsTheme: null }) }))

import useMultiChartState from './useMultiChartState'
import MultiChartGrid from './MultiChartGrid'

const A = ['A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7'], B = A.map((s) => s.replace('A', 'B'))
let mc = null
function Host() { mc = useMultiChartState(); return <MultiChartGrid mc={mc} /> }
const shown = () => screen.getAllByTestId('chart').map((e) => e.textContent)
const settle = () => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve() })
const type = async (i, sym) => { act(() => { mc.updateCellAt(i, { ...mc.state.cells[i], sym }) }); await settle() }
const refill = async (list) => { act(() => { list.forEach((s, i) => mc.updateCellAt(i, { ...mc.state.cells[i], sym: s })) }); await settle() }
const ready = async (...syms) => { for (const s of syms) H.hold.delete(s); act(() => { H.n += 1; for (const cb of [...H.subs]) cb() }); await settle() }

beforeEach(async () => {
  vi.useFakeTimers()
  H.hold = new Set(); H.slow = new Set(); H.device = new Set(); H.short = new Set(); deviceWarm.mockClear()
  H.prefs = { multichart_state: JSON.stringify({ mode: 'grid', layout: '2x4', cells: A.map((sym, i) => ({ id: `c${i}`, sym, tf: 'D' })) }) }
  render(<Host />)
  await settle()
})
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('the slot of a cell that shows its ticker is free', () => {
  it('G1 eight new tickers at once: all shown, with no timer', async () => {
    expect(shown(), 'NON-VACUITY: the first eight').toEqual(A)
    await refill(B)
    expect(shown()).toEqual(B)
  })

  it('G2 CONTROL: three not ready hold their slots; the fourth waits; one ready lets the rest through its slot', async () => {
    H.hold = new Set(B)
    await refill(B)
    expect(shown()).toEqual(A)
    H.hold.delete('B5')
    await settle()
    expect(shown()[5], 'a fourth read waits its turn').toBe('A5')
    for (const s of B.slice(3)) H.hold.delete(s)
    await ready('B0')
    expect(shown(), 'one slot freed: the ready ones pass through it').toEqual(['B0', 'A1', 'A2', 'B3', 'B4', 'B5', 'B6', 'B7'])
  })

  it('G3 a fourth ticker typed within the 5 s is shown at once; one typed back leaves no slot held', async () => {
    await type(0, 'B0'); await type(1, 'B1'); await type(2, 'B2')
    await type(3, 'B3')
    expect(shown().slice(0, 4)).toEqual(['B0', 'B1', 'B2', 'B3'])
    H.hold = new Set(['X0', 'X1', 'X2'])
    for (const i of [0, 1, 2]) { await type(i, `X${i}`); await type(i, `B${i}`) }
    await type(4, 'B4')
    expect(shown()).toEqual(['B0', 'B1', 'B2', 'B3', 'B4', 'A5', 'A6', 'A7'])
  })
})

describe('G5 a cell that left the board and came back', () => {
  it('waits its turn: Undo after a group fill mounts three charts at a time', async () => {
    const before = mc.state.cells
    act(() => { mc.fillCells(B, { id: 'g' }) })
    await settle()
    expect(shown(), 'NON-VACUITY: the group filled, in new cells').toEqual(B)
    H.slow = new Set(A)                                   // the restored charts have not drawn yet
    act(() => { mc.restoreCells(before, null) })
    await settle()
    expect(mc.state.cells.map((c) => c.id), 'NON-VACUITY: the same cells are back').toEqual(before.map((c) => c.id))
    expect(shown()).toEqual(['A0', 'A1', 'A2'])
    await act(async () => { await vi.advanceTimersByTimeAsync(5001) })
    expect(shown(), 'the safety timeout still lets the next ones in').toHaveLength(6)
  })
})

describe('G4 a ticker the device store paints', () => {
  it('is not behind three server reads; one it does not paint, or not whole, waits', async () => {
    H.hold = new Set(['B0', 'B1', 'B2'])
    await refill(['B0', 'B1', 'B2'])
    H.device = new Set(['D3', 'D5']); H.short = new Set(['D5'])
    await type(3, 'D3')
    expect(deviceWarm.mock.calls.map((c) => [c[0], c[1]])).toContainEqual(['D3', 'D'])
    expect(shown()[3]).toBe('D3')
    await type(4, 'S4')
    expect(shown()[4], 'a server read keeps its place').toBe('A4')
    await type(5, 'D5')
    expect(shown()[5], 'a copy short of the view is a server read').toBe('A5')
    await ready('B0')
    expect(shown()).toEqual(['B0', 'A1', 'A2', 'D3', 'S4', 'D5', 'A6', 'A7'])
  })
})
