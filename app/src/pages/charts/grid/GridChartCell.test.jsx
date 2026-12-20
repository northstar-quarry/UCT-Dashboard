// app/src/pages/charts/grid/GridChartCell.test.jsx
//
// Covers the same ticker-search-vs-shortcut arbitration rule as
// ChartWidget.test.jsx, applied to the Multi-Chart Grid cell's own keydown
// handler (handleCellKeyDown) — the second, near-identical handler that had
// the same "digit swallowed by ticker search" defect.

import { render, screen, fireEvent, act } from '@testing-library/react'
import { vi } from 'vitest'

// Mock StockChart (heavy chart lib) and the symbol-search component with a
// forwardRef exposing `openWith`, mirroring ChartWidget.test.jsx's approach.
// The mock also records every settingsOverride it's called with (by object
// reference) so tests can assert on both its shape (toEqual) and, separately,
// its referential identity across a re-render (toBe) — the settingsOverride
// contract StockChart depends on as a memo dep.
const stockChartCalls = []
const stockChartProps = []
vi.mock('../../../components/StockChart', () => ({
  default: (props) => {
    stockChartCalls.push(props.settingsOverride)
    stockChartProps.push(props)
    return <div data-testid="chart-sym">{props.sym}</div>
  },
}))
const openWithSpy = vi.fn()
vi.mock('../../../components/chart/SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return {
    default: forwardRef((_props, ref) => {
      useImperativeHandle(ref, () => ({ openWith: (...a) => openWithSpy(...a) }))
      return <span>search</span>
    }),
  }
})
vi.mock('../widgets/ChartDayGain', () => ({ default: () => <span>gain</span> }))
vi.mock('../widgets/ChartMarketClock', () => ({ default: () => <span>clock</span> }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useWatchlistAlerts', () => ({ default: () => ({ alerts: [], createAlert: () => {}, deleteAlert: () => {} }) }))
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
// The member's header stats (ChartPane's own hook): records what each cell asks for, answers one stat.
const statCalls = []
vi.mock('../../../components/chart/pane/useHeaderStatItems', () => ({
  default: (args) => {
    statCalls.push(args)
    return { metaItems: args.enabled ? [{ key: 'mcap', label: 'Market Cap', short: 'MC', value: '2.5T' }] : [], shownCustomStats: null, onHeaderCustomStats: () => {}, nextEarningsHintDate: null }
  },
}))
vi.mock('../../../hooks/useEtfSymbols', () => ({ default: () => ({ isEtf: (t) => t === 'SPY' }) }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))
// Mutable so tests can shape `prefs` (in particular `charts_workspace_layout`,
// read by useChartSurfaceSettings inside GridChartCell) without re-mocking.
let mockPrefs = {}
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: mockPrefs, setPref: () => {}, loading: false }) }))

// Imported AFTER the mocks are registered.
import GridChartCell from './GridChartCell'

beforeEach(() => {
  mockPrefs = {}
  stockChartCalls.length = 0
  stockChartProps.length = 0
  statCalls.length = 0
})

const baseCell = { id: 'c1', sym: 'SPY', tf: 'D', chartType: null }

// Builds the element with a given cell + any prop overrides — shared by both
// the initial render and a later `rerender()` call so a test can vary ONE
// unrelated prop (forcing React.memo to actually re-render) while keeping
// `cell` (and therefore every settingsOverride input) referentially the same.
function cellElement(cell = baseCell, extraProps = {}) {
  return (
    <GridChartCell
      cell={cell}
      badge={null}
      rationale={null}
      scanning={false}
      onChange={() => {}}
      crosshairBus={null}
      rangeBus={null}
      volPanePct={null}
      isActive={() => true}
      dailyDefaultBars={126}
      canvasTheme={null}
      onOpenSettings={() => {}}
      onBarsReady={() => {}}
      isMaximized={false}
      onToggleMaximize={() => {}}
      deepWarm={false}
      {...extraProps}
    />
  )
}

function renderCell(cell = baseCell, extraProps = {}) {
  return render(cellElement(cell, extraProps))
}

// The cell's chart region is the only tabIndex=0 element (the TF <select>
// is a native control, not this focus wrapper).
function cellSurface(container) {
  const el = container.querySelector('[tabindex="0"]')
  if (!el) throw new Error('cell surface not found')
  return el
}

test('typing a bare letter opens ticker search', () => {
  openWithSpy.mockClear()
  const { container } = renderCell()
  fireEvent.keyDown(cellSurface(container), { key: 'n' })
  expect(openWithSpy).toHaveBeenCalledWith('n')
})

test('typing a bare digit does NOT open ticker search (digits are timeframes)', () => {
  openWithSpy.mockClear()
  const { container } = renderCell()
  const surface = cellSurface(container)
  fireEvent.keyDown(surface, { key: '1' })
  fireEvent.keyDown(surface, { key: '5' })
  fireEvent.keyDown(surface, { key: '9' })
  expect(openWithSpy).not.toHaveBeenCalled()
})

test('Shift+letter types the ticker, does not fire the toggle', () => {
  openWithSpy.mockClear()
  const { container } = renderCell()
  // Shift+H is bound to the Heikin Ashi toggle, but a letter is a ticker
  // character first (traders type tickers uppercase) — it must type "H" into
  // the search box rather than firing the toggle.
  fireEvent.keyDown(cellSurface(container), { key: 'H', code: 'KeyH', shiftKey: true })
  expect(openWithSpy).toHaveBeenCalledWith('H')
})

test('a bare digit reaches the document (not swallowed by the cell container)', () => {
  const { container } = renderCell()
  const surface = cellSurface(container)
  const received = vi.fn()
  document.addEventListener('keydown', received)
  try {
    const event = new KeyboardEvent('keydown', { key: '1', bubbles: true, cancelable: true })
    act(() => { surface.dispatchEvent(event) })
    expect(received).toHaveBeenCalledTimes(1)
    expect(event.defaultPrevented).toBe(false)
  } finally {
    document.removeEventListener('keydown', received)
  }
})

test('Shift+digit does NOT open ticker search (still wins as a timeframe shortcut)', () => {
  openWithSpy.mockClear()
  const { container } = renderCell()
  fireEvent.keyDown(cellSurface(container), { key: '!', code: 'Digit1', shiftKey: true })
  expect(openWithSpy).not.toHaveBeenCalled()
})

test('a bare letter bound to a drawing tool still opens ticker search', () => {
  openWithSpy.mockClear()
  const { container } = renderCell()
  // 't' is bound to tool:trendline — with no modifiers, ticker search must
  // still win so TSLA/etc. can be typed.
  fireEvent.keyDown(cellSurface(container), { key: 't' })
  expect(openWithSpy).toHaveBeenCalledWith('t')
})

// ── Owner 2026-12-05 (1a): a cell draws the MAIN chart. settingsOverride is the main chart's own
// blob as-is; a stored per-cell Style (`cell.chartType`) or fork (`cell.settings`) is not read.
describe('settingsOverride — the main chart, nothing per cell', () => {
  const MAIN = { chartType: 'candles', background: '#111abc' }
  const withMain = () => { mockPrefs = { charts_workspace_layout: { widgets: [{ id: 'w-chart', type: 'chart', opts: { settings: MAIN } }] } } }

  test("is the main chart's blob, whatever the cell stored", () => {
    withMain()
    renderCell({ id: 'c1', sym: 'SPY', tf: 'D', chartType: 'line', settings: { background: '#000000' } })
    expect(stockChartCalls).toHaveLength(1)
    expect(stockChartCalls[0]).toEqual(MAIN)
  })

  // Identity-stability: StockChart consumes settingsOverride as a memo dep. A real re-render (an
  // unrelated `rationale` change; React.memo skips identical props) must hand the SAME object.
  test('keeps referential identity across a re-render with unchanged inputs', () => {
    withMain()
    const cell = { id: 'c1', sym: 'SPY', tf: 'D', chartType: 'line' }
    const { rerender } = renderCell(cell, { rationale: 'r1' })
    const first = stockChartCalls[0]
    rerender(cellElement(cell, { rationale: 'r2' }))
    expect(stockChartCalls).toHaveLength(2)
    expect(stockChartCalls[1]).toBe(first)
  })
})

// ── The member's chart LOOK comes from paneLookProps (the authority ChartPane uses), sized for the cell.
describe("the cell draws with the main chart's look", () => {
  test('canvas, legend, watermark and volume follow the member, not a grid copy', () => {
    renderCell(baseCell, { canvasTheme: 'sunrise' })
    const p = stockChartProps.at(-1)
    expect(p.canvasTheme).toBe('sunrise')
    expect(p.userCanvas).toBe(true)
    expect(p.alwaysShowLegend).toBe(true)
    expect(p.centerWatermarkOnPlot).toBe(true)
    expect(p.volumePaneByDefault).toBe(true)
    expect(p.volumeSeparatePane).toBeUndefined()
    expect(p.hideWatermark).toBe(true)   // sized for a cell: the header names the stock
  })

  test("the volume pane is the member's height, capped at 9% on a dense grid", () => {
    mockPrefs = { charts_vol_pane_pct: '20' }
    renderCell(baseCell, { dense: false })
    expect(stockChartProps.at(-1).volumePaneHeightPct).toBe(20)
    renderCell({ ...baseCell, id: 'c2' }, { dense: true })
    expect(stockChartProps.at(-1).volumePaneHeightPct).toBe(9)
  })
})

describe("the cell's header shows the member's header stats, as the main chart does (owner 2a; 2026-12-19)", () => {
  const MAIN = { chartType: 'bars', header: { fields: ['mcap'] } }
  // (2026-12-19) the label abbreviates as the MAIN chart's does: only when the row runs out of room (the ladder). jsdom
  // lays nothing out, so the row is at full width: the full label, exactly what the main chart shows there.
  it("a member whose header shows MARKET CAP sees its label and value in the cell", () => {
    renderCell(baseCell, { mainChartSource: MAIN })
    expect(screen.getByText('Market Cap')).toBeTruthy()
    expect(screen.getByText('2.5T')).toBeTruthy()
    expect(screen.queryByText('UCT Rating')).toBeNull()
    const last = statCalls.at(-1)
    expect(last.sym).toBe('SPY')
    expect(last.enabled).toBe(true)
    expect(last.cs.header.fields).toEqual(['mcap'])
  })
  it('an ETF or index is fund-like, as the main chart reads it (Market Cap shows "—")', () => {
    renderCell(baseCell, { mainChartSource: MAIN })
    expect(statCalls.at(-1).isFundLike).toBe(true)
    statCalls.length = 0
    renderCell({ ...baseCell, id: 'c2', sym: 'NVDA' }, { mainChartSource: MAIN })
    expect(statCalls.at(-1).isFundLike).toBe(false)
    renderCell({ ...baseCell, id: 'c3', sym: '^VIX' }, { mainChartSource: MAIN })
    expect(statCalls.at(-1).isFundLike).toBe(true)
  })
  it('an empty cell asks for no stats', () => {
    renderCell({ ...baseCell, sym: null }, { mainChartSource: MAIN })
    expect(statCalls.every((c) => c.enabled === false)).toBe(true)
    expect(screen.queryByText('Market Cap')).toBeNull()
  })
})
