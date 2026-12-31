// THE GRID CELL BEING WORKED IN READS ITS OTHER TIMEFRAMES BEFORE ONE IS PRESSED (2026-12-10, useWorkedCellWarm). The real
// grid, cells and mount queue; a stand-in chart and switch (`hold`: a ticker not ready yet).
//   W1 (red first) 300 ms after a typed ticker shows: every other timeframe of that cell, and of no other cell; never the
//      one on screen; from the computer first (`edge: 'tail'`), at the hours the cells draw
//   W2 (red first) a ticker not shown yet is asked nothing for; once it shows, it is
//   W3 the pointer crossing a cell asks nothing; resting on it asks for that one, and leaving drops what was asked
//   W4 a timeframe press drops nothing that was asked, and asks from the timeframe now on screen
//   W5 a hidden page asks nothing; shown again, it does
//   W6 (red first) the grid's own warm of every cell waits for the grid to rest, behind this
//   W7 nothing before the page's first chart has painted
//   W8 (2026-12-14, red first) ...and its intraday timeframes' tails are KEPT current (prefetch keepTails), at the hours the
//      cells draw, released when the timeframe or the ticker changes
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { render, screen, act, cleanup, fireEvent } from '@testing-library/react'

const H = vi.hoisted(() => ({ prefs: {}, hold: new Set(), slow: new Set(), device: new Set(), short: new Set(), subs: new Set(), n: 0, next: null, drew: [], grids: 0, warms: [], bulk: [], painted: true, paints: [], kept: [] }))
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
vi.mock('../../../utils/barsWarm', async (orig) => ({ ...(await orig()), prefetchGridWarm: (syms) => H.bulk.push(syms),
  prefetchAllTimeframes: (sym, o) => H.warms.push({ sym, ...o }),
  keepTails: (sym, tfs, o) => { H.kept.push({ sym, tfs, ...o }); return () => {} } }))
vi.mock('../../../lib/firstChartPaint', () => ({ whenFirstChartPainted: (fn) => { if (H.painted) fn(); else H.paints.push(fn); return () => {} } }))
vi.mock('../../../components/chart/ChartSettingsModal', () => ({ default: () => null }))
vi.mock('../../../hooks/usePreferences', async (orig) => ({ ...(await orig()), default: () => ({ prefs: H.prefs, setPref: () => {}, loading: false }) }))
vi.mock('../../../context/AuthContext', () => ({ useAuth: () => ({ user: null }), AuthContext: { Provider: ({ children }) => children } }))
vi.mock('react-router-dom', async (orig) => ({ ...(await orig()), useSearchParams: () => [new URLSearchParams()] }))
vi.mock('../WorkspaceContext', () => ({ useWorkspace: () => ({ chartsTheme: null }) }))

import useMultiChartState from './useMultiChartState'
import MultiChartGrid from './MultiChartGrid'
import { WORKED_CELL_REST_MS } from './useWorkedCellWarm'
import { GRID_WARM_REST_MS } from './gridWarm'
import TF_LABELS from '../../../components/chart/engine/ast/timeframeLabels.json'
import { __resetTfHabitForTests, noteTfPress } from '../../../components/chart/tfHabit'

const A = ['A0', 'A1', 'A2', 'A3']
const ALL = ['1', '5', '15', '30', '60', 'D', 'W', 'M']
let mc = null
function Host() { mc = useMultiChartState(); return <MultiChartGrid mc={mc} /> }
const tick = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const pick = async (i, sym) => { H.next = sym; act(() => { screen.getAllByTestId('search')[i].click() }); await tick(0) }
const cellEl = (i) => document.querySelectorAll('[data-grid-cell-id]')[i].parentElement
const enter = (i) => act(() => { fireEvent.pointerEnter(cellEl(i)) })
const focus = (i) => act(() => { fireEvent.focus(cellEl(i).querySelector('[data-testid="search"]')) })
const others = (tf) => ALL.filter((c) => c !== tf).sort()
const hide = (yes) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (yes ? 'hidden' : 'visible') }); act(() => { document.dispatchEvent(new Event('visibilitychange')) }) }

beforeEach(async () => {
  vi.useFakeTimers()
  localStorage.clear(); __resetTfHabitForTests()
  H.hold = new Set(); H.slow = new Set(); H.device = new Set(); H.short = new Set(); H.warms = []; H.bulk = []; H.painted = true; H.paints = []; H.kept = []
  H.prefs = { multichart_state: JSON.stringify({ mode: 'grid', layout: '2x2', cells: A.map((sym, i) => ({ id: `c${i}`, sym, tf: 'D' })) }) }
  render(<Host />)
  await tick(WORKED_CELL_REST_MS * 2)
  expect(H.warms.map((w) => w.sym), 'NON-VACUITY: the first cell is the one worked in').toEqual(['A0'])
})
afterEach(() => { cleanup(); hide(false); delete document.visibilityState; vi.useRealTimers() })

describe('the grid cell being worked in', () => {
  it('W1 after a typed ticker shows: every other timeframe of that cell, and of no other', async () => {
    H.warms = []
    noteTfPress('D', '60'); noteTfPress('D', '60')
    focus(2)
    await pick(2, 'B2')
    await tick(WORKED_CELL_REST_MS - 20)
    expect(H.warms, 'not before it has rested').toEqual([])
    await tick(40)
    expect(H.warms.map((w) => w.sym)).toEqual(['B2'])
    const [w] = H.warms
    expect([...w.tfs].sort()).toEqual(others('D'))
    expect(w.tfs[0], 'the one this member goes to').toBe('60')
    expect(w.edge).toBe('tail')
    expect(w.showExtended).toBe(true)
    expect(w.ownSignal).toBe(undefined)
    await tick(5000)
    expect(H.warms.length, 'once').toBe(1)
  })

  it('W1b at the hours the cells draw', async () => {
    cleanup(); H.warms = []
    H.prefs = { ...H.prefs, chart_settings: JSON.stringify({ extendedHoursShading: false }) }
    render(<Host />)
    await tick(WORKED_CELL_REST_MS * 2)
    expect(H.warms.map((w) => w.showExtended)).toEqual([false])
  })

  it('W2 a ticker not shown yet asks nothing; once it shows, it does', async () => {
    H.warms = []; H.hold = new Set(['B0'])
    await pick(0, 'B0')
    await tick(2000)
    expect(H.warms).toEqual([])
    H.hold = new Set(); H.n += 1
    act(() => { for (const cb of H.subs) cb() })
    await tick(WORKED_CELL_REST_MS + 50)
    expect(H.warms.map((w) => w.sym)).toEqual(['B0'])
  })

  it('W3 the pointer crossing cells asks nothing; resting asks for that one; leaving drops it', async () => {
    const first = H.warms[0].signal
    H.warms = []
    enter(1); await tick(100); enter(2); await tick(100); enter(3)
    expect(first.aborted, 'the cell left').toBe(true)
    await tick(WORKED_CELL_REST_MS + 20)
    expect(H.warms.map((w) => w.sym)).toEqual(['A3'])
    expect(H.warms[0].signal.aborted).toBe(false)
    enter(1); await tick(0)
    expect(H.warms[0].signal.aborted).toBe(true)
  })

  it('W4 a timeframe press drops nothing, and asks from the timeframe now on screen', async () => {
    const first = H.warms[0].signal
    H.warms = []
    act(() => { [...cellEl(0).querySelectorAll('button')].find((b) => b.textContent === TF_LABELS['5']).click() })
    await tick(WORKED_CELL_REST_MS + 20)
    expect(first.aborted).toBe(false)
    expect(H.warms.map((w) => [w.sym, [...w.tfs].sort()])).toEqual([['A0', others('5')]])
    await pick(0, 'B0'); await tick(0)
    expect(first.aborted, 'the ticker left').toBe(true)
  })

  it("W8 its intraday timeframes' tails are kept current, released when the timeframe or the ticker changes", async () => {
    expect(H.kept.map((k) => [k.sym, [...k.tfs].sort()]), 'the cell on D: its five intraday timeframes').toEqual([['A0', ['1', '15', '30', '5', '60']]])
    expect(H.kept[0].showExtended, 'at the hours the cells draw').toBe(true)
    const first = H.kept[0].signal
    expect(first.aborted).toBe(false)
    H.kept = []
    act(() => { [...cellEl(0).querySelectorAll('button')].find((b) => b.textContent === TF_LABELS['5']).click() })
    await tick(0)
    expect(first.aborted, 'a timeframe press releases them').toBe(true)
    await tick(WORKED_CELL_REST_MS + 20)
    expect(H.kept.map((k) => [k.sym, [...k.tfs].sort()]), 'and keeps the others of the timeframe now on screen').toEqual([['A0', ['1', '15', '30', '60']]])
    const second = H.kept[0].signal
    await pick(0, 'B0'); await tick(0)
    expect(second.aborted, 'the ticker left').toBe(true)
  })

  it('W5 a hidden page asks nothing; shown again it does', async () => {
    H.warms = []
    hide(true)
    await pick(0, 'B0')
    await tick(3000)
    expect(H.warms).toEqual([])
    hide(false)
    await tick(WORKED_CELL_REST_MS + 20)
    expect(H.warms.map((w) => w.sym)).toEqual(['B0'])
  })

  it('W6 the warm of every cell waits for the grid to rest, after the worked cell', async () => {
    await tick(5000)
    expect(H.bulk.length, 'NON-VACUITY: it ran for the first board').toBe(1)
    H.bulk = []; H.warms = []
    await pick(0, 'B0')
    await tick(1000)
    await pick(0, 'C0')
    await tick(GRID_WARM_REST_MS - 50)
    expect(H.warms.map((w) => w.sym)).toEqual(['B0', 'C0'])
    expect(H.bulk, 'not yet, and not for a ticker typed over').toEqual([])
    await tick(100)
    expect(H.bulk).toEqual([['C0', 'A1', 'A2', 'A3']])
  })

  it('W7 nothing before the first chart of the page has painted', async () => {
    H.warms = []; H.painted = false
    await pick(0, 'B0')
    await tick(WORKED_CELL_REST_MS + 20)
    expect(H.warms).toEqual([])
    expect(H.paints.length).toBe(1)
    act(() => { H.paints[0]() })
    expect(H.warms.map((w) => w.sym)).toEqual(['B0'])
  })
})
