// A TICKER TYPED INTO ONE CELL RENDERS THAT CELL'S CHART, NOT THE OTHER SEVEN (2026-12-10). The grid handed every cell a
// fresh object on each of its renders, so the cells' memo never held and eight charts rendered for one ticker (two or
// three times inside the press), for the pointer crossing into a cell, and on every live price poll. The real grid,
// cells and queue; a stand-in chart that counts its renders.
//   R1 (red first) a ticker typed into one cell   R2 (red first) a live price poll, with a group's badges too
//   R3 (red first) a ticker waiting in the queue and the pointer moving over it: no chart renders, the old one stays
//   R4 CONTROL: what does concern a cell still renders it: its timeframe, its badge's own change
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useRef, useSyncExternalStore } from 'react'
import { render, screen, act, cleanup, fireEvent } from '@testing-library/react'

const H = vi.hoisted(() => ({ prefs: {}, hold: new Set(), count: {}, prices: {}, subs: new Set() }))
vi.mock('../../../components/chart/barStoreSwitch', () => ({ BARSTORE: false }))
vi.mock('../../../hooks/useSymbolHandoff', () => ({
  default: (requested) => {
    const shown = useRef(requested)
    if (!H.hold.has(requested)) shown.current = requested
    return shown.current
  },
}))
vi.mock('../../../components/StockChart', () => ({ default: (p) => {
  H.count[p.chartId] = (H.count[p.chartId] || 0) + 1
  return <div data-testid="chart">{`${p.sym} ${p.tf}`}</div>
} }))
vi.mock('../../../components/chart/SymbolSearch', async () => { const { forwardRef } = await import('react'); return { default: forwardRef(() => null) } })
vi.mock('../widgets/ChartDayGain', () => ({ default: () => null }))
vi.mock('../widgets/ChartMarketClock', () => ({ default: () => null }))
vi.mock('../../../components/chart/pane/useHeaderStatItems', () => ({ default: () => ({ metaItems: [], shownCustomStats: null, onHeaderCustomStats: () => {}, nextEarningsHintDate: null }) }))
vi.mock('../../../hooks/useEtfSymbols', () => ({ default: () => ({ isEtf: () => false }) }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useWatchlistAlerts', () => ({ default: () => ({ createAlert: () => {} }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../hooks/useMarketOpen', () => { const s = { isOpen: false }; return { default: () => s } })
vi.mock('../../../hooks/useMarketIndicators', () => { const m = new Map(); return { default: () => m } })
vi.mock('../../../hooks/useLivePrices', () => ({
  default: () => ({ prices: useSyncExternalStore((cb) => { H.subs.add(cb); return () => H.subs.delete(cb) }, () => H.prices) }),
}))
vi.mock('../../../utils/barsWarm', async (orig) => ({ ...(await orig()), prefetchGridWarm: () => {} }))
vi.mock('../../../components/chart/ChartSettingsModal', () => ({ default: () => null }))
vi.mock('../../../hooks/usePreferences', async (orig) => {
  const setPref = () => {}
  return { ...(await orig()), default: () => ({ prefs: H.prefs, setPref, loading: false }) }
})
vi.mock('../../../context/AuthContext', () => ({ useAuth: () => ({ user: null }), AuthContext: { Provider: ({ children }) => children } }))
vi.mock('react-router-dom', async (orig) => ({ ...(await orig()), useSearchParams: () => [new URLSearchParams()] }))
vi.mock('../WorkspaceContext', () => ({ useWorkspace: () => ({ chartsTheme: null }) }))
vi.mock('./groupsApi', () => ({ fetchPeers: async () => ({}), fetchGroups: async () => [], fetchGroupTop: async () => ({ rows: [], total: 8 }) }))

import useMultiChartState from './useMultiChartState'
import MultiChartGrid from './MultiChartGrid'

const A = ['A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7']
let mc = null
function Host() { mc = useMultiChartState(); return <MultiChartGrid mc={mc} /> }
const shown = () => screen.getAllByTestId('chart').map((e) => e.textContent.split(' ')[0])
const settle = () => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve() })
const setCell = async (i, patch) => { act(() => { mc.updateCellAt(i, { ...mc.state.cells[i], ...patch }) }); await settle() }
const poll = async (prices) => { act(() => { H.prices = prices; for (const cb of [...H.subs]) cb() }); await settle() }
const open = async (more = {}) => {
  H.prefs = { multichart_state: JSON.stringify({ mode: 'grid', layout: '2x4', cells: A.map((sym, i) => ({ id: `c${i}`, sym, tf: 'D' })), ...more }) }
  render(<Host />)
  await settle()
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })   // every cell admitted, every slot timed out
  expect(shown(), 'NON-VACUITY: eight charts').toEqual(A)
  H.count = {}
}

beforeEach(() => { vi.useFakeTimers(); H.hold = new Set(); H.prices = {}; H.subs.clear() })
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('the charts of the grid that a change does not concern are not rendered for it', () => {
  it('R1 a ticker typed into one cell', async () => {
    await open()
    await setCell(3, { sym: 'B3' })
    expect(shown()[3]).toBe('B3')
    expect(Object.keys(H.count)).toEqual(['c3'])
  })

  it('R2 a live price poll, on a plain grid and on a group with badges', async () => {
    await open()
    await poll({ A1: { change_pct: 1.5 } })
    expect(H.count).toEqual({})
    cleanup()
    H.prices = {}
    await open({ group: { id: 'industry:X', name: 'X' }, groupsMode: true })
    await poll({ A1: { change_pct: 1.5 } })
    expect(Object.keys(H.count), 'the badge that moved').toEqual(['c1'])
    H.count = {}
    await poll({ A1: { change_pct: 1.5 }, ZZ: { change_pct: 9 } })
    expect(H.count).toEqual({})
  })

  it('R3 a ticker waiting its turn: the old chart stays, and the pointer crossing the grid renders none', async () => {
    await open()
    H.hold = new Set(['W0', 'W1', 'W2'])
    for (const i of [0, 1, 2]) await setCell(i, { sym: `W${i}` })
    await setCell(5, { sym: 'W5' })
    expect(shown()[5], 'NON-VACUITY: it waits').toBe('A5')
    H.count = {}
    const cells = screen.getAllByTestId('chart').map((e) => e.closest('[data-grid-cell-id]').parentElement)
    for (const c of cells) { fireEvent.pointerEnter(c); await settle() }
    expect(H.count).toEqual({})
  })

  it('R4 CONTROL: a timeframe of its own renders that cell', async () => {
    await open()
    await setCell(2, { tf: 'W' })
    expect(Object.keys(H.count)).toEqual(['c2'])
    expect(screen.getAllByTestId('chart')[2].textContent).toBe('A2 W')
  })
})
