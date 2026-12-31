// A TICKER TYPED INTO A CELL IS ADMITTED IN THE PRESS (2026-12-10). The mount queue admitted it in an effect: the press
// rendered the grid with the cell's OLD chart, then again with the new one, all before the frame. Where the queue would let
// it in anyway (a slot free, nothing waiting; or a copy on this computer, which needs none) the press says so itself.
// The real grid, cells and queue; a stand-in chart and switch (`hold`: a ticker not ready yet).
//   P1 (red first) a slot free: the cell's next render is its new ticker
//   P2 (red first) no slot free, and the device paints it whole: the same, and it takes no slot from a server read
//   P3 CONTROL: no slot free and nothing on the device: it waits, as before; and so does one behind a waiting one
//   P4 CONTROL: a ticker admitted in its press holds a slot until it is ready, as any other
//   P5 (red first) the press is ONE render of the grid: the queue's follow-up finds the ticker it replaced already gone
//   P6 (red first) a ticker typed over one still being read takes its slot over: admitted at once, and the count stays right
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { render, screen, act, cleanup } from '@testing-library/react'

const H = vi.hoisted(() => ({ prefs: {}, hold: new Set(), slow: new Set(), device: new Set(), short: new Set(), subs: new Set(), n: 0, next: null, drew: [], grids: 0 }))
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
  H.drew.push(`${p.chartId} ${p.sym}`)
  useEffect(() => { if (!once.current && !H.slow.has(p.sym)) { once.current = true; p.onBarsReady?.() } })
  return <div data-testid="chart" data-cell={p.chartId}>{p.sym}</div>
} }))
vi.mock('../../../components/chart/SymbolSearch', async () => { const { forwardRef } = await import('react'); return { default: forwardRef((p, ref) => <button ref={ref} data-testid="search" onClick={() => p.onSymbolChange(H.next)} />) } })
vi.mock('../widgets/ChartDayGain', () => ({ default: () => null }))
vi.mock('../widgets/ChartMarketClock', () => ({ default: () => null }))
vi.mock('../../../components/chart/pane/useHeaderStatItems', () => ({ default: () => ({ metaItems: [], shownCustomStats: null, onHeaderCustomStats: () => {}, nextEarningsHintDate: null }) }))
vi.mock('../../../hooks/useEtfSymbols', () => ({ default: () => ({ isEtf: () => false }) }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useWatchlistAlerts', () => ({ default: () => ({ createAlert: () => {} }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false }) }))
vi.mock('../../../hooks/useLivePrices', () => ({ default: () => { H.grids += 1; return { prices: {} } } }))
vi.mock('../../../utils/barsWarm', async (orig) => ({ ...(await orig()), prefetchGridWarm: () => {} }))
vi.mock('../../../components/chart/ChartSettingsModal', () => ({ default: () => null }))
vi.mock('../../../hooks/usePreferences', async (orig) => ({ ...(await orig()), default: () => ({ prefs: H.prefs, setPref: () => {}, loading: false }) }))
vi.mock('../../../context/AuthContext', () => ({ useAuth: () => ({ user: null }), AuthContext: { Provider: ({ children }) => children } }))
vi.mock('react-router-dom', async (orig) => ({ ...(await orig()), useSearchParams: () => [new URLSearchParams()] }))
vi.mock('../WorkspaceContext', () => ({ useWorkspace: () => ({ chartsTheme: null }) }))

import useMultiChartState from './useMultiChartState'
import MultiChartGrid from './MultiChartGrid'

const A = ['A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7']
let mc = null
function Host() { mc = useMultiChartState(); return <MultiChartGrid mc={mc} /> }
const shown = () => screen.getAllByTestId('chart').map((e) => e.textContent)
const settle = () => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve() })
// Enter in cell i's ticker search: what its chart rendered in that press, before anything else could run
const pick = (i, sym) => {
  H.next = sym; H.drew = []
  act(() => { screen.getAllByTestId('search')[i].click() })
  return H.drew.filter((d) => d.startsWith(`c${i} `)).map((d) => d.split(' ')[1])
}

beforeEach(async () => {
  vi.useFakeTimers()
  H.hold = new Set(); H.slow = new Set(); H.device = new Set(); H.short = new Set(); deviceWarm.mockClear()
  H.prefs = { multichart_state: JSON.stringify({ mode: 'grid', layout: '2x4', cells: A.map((sym, i) => ({ id: `c${i}`, sym, tf: 'D' })) }) }
  render(<Host />)
  await settle()
  expect(shown(), 'NON-VACUITY: eight charts').toEqual(A)
})
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('a ticker typed into a cell', () => {
  it('P1 with a slot free is the next thing that cell draws', () => {
    expect(pick(3, 'B3')[0]).toBe('B3')
    expect(shown()[3]).toBe('B3')
  })

  it('P2 with no slot free, and painted whole from this computer: the same, holding no slot', async () => {
    H.hold = new Set(['B0', 'B1', 'S5'])
    pick(0, 'B0'); await settle(); pick(1, 'B1'); await settle()
    H.device = new Set(['D3', 'D4'])
    expect(pick(3, 'D3')[0]).toBe('D3')
    await settle()
    pick(5, 'S5')   // the third slot
    await settle()
    expect(pick(4, 'D4')[0]).toBe('D4')
  })

  it('P3 CONTROL: with no slot free and no such copy it waits, and the next one behind it', async () => {
    H.hold = new Set(['B0', 'B1', 'B2'])
    for (const i of [0, 1, 2]) { pick(i, `B${i}`); await settle() }
    expect(pick(3, 'B3')).not.toContain('B3')
    H.device = new Set(['T4']); H.short = new Set(['T4'])
    expect(pick(4, 'T4'), 'a copy short of the view is a server read').not.toContain('T4')
    await settle()
    expect(shown().slice(3, 5)).toEqual(['A3', 'A4'])
  })

  it('P4 CONTROL: admitted in its press it holds a slot until it is ready: the queue still bounds the reads at three', async () => {
    H.hold = new Set(['B0', 'B1', 'B2'])
    act(() => { for (const i of [0, 1, 2]) { H.next = `B${i}`; screen.getAllByTestId('search')[i].click() } })
    await settle()
    pick(3, 'B3')
    await settle()
    expect(shown()[3]).toBe('A3')
    await act(async () => { await vi.advanceTimersByTimeAsync(5001) })
    expect(shown()[3], 'the safety timeout frees it').toBe('B3')
  })

  it('P5 the press is one render of the grid: with a slot, and holding none', async () => {
    H.grids = 0
    pick(3, 'B3')
    expect(H.grids).toBe(1)
    await settle()
    H.device = new Set(['D4'])
    H.hold = new Set(['X0', 'X1', 'X2'])
    for (const i of [0, 1, 2]) { pick(i, `X${i}`); await settle() }
    H.grids = 0
    expect(pick(4, 'D4')[0]).toBe('D4')
    expect(H.grids).toBe(1)
    await settle()
    expect(shown().slice(3, 5)).toEqual(['B3', 'D4'])
  })

  it('P6 a ticker typed over one still being read takes its slot over: the queue stays at three reads', async () => {
    H.hold = new Set(['B0', 'B1', 'B2', 'S4'])
    for (const i of [0, 1, 2]) { pick(i, `B${i}`); await settle() }
    H.grids = 0
    expect(pick(1, 'C1')[0], 'three slots, one of them held here').toBe('C1')
    expect(H.grids).toBe(1)
    await settle()
    // C1 is shown, so its slot is free again (the replaced ticker left none behind): one more read is let in, no second one
    expect(pick(3, 'R3')[0]).toBe('R3')
    await settle()
    pick(4, 'S4'); await settle()
    expect(pick(5, 'E5')).not.toContain('E5')
    await settle()
    expect(shown()[5]).toBe('A5')
  })
})
