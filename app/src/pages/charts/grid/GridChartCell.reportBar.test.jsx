// app/src/pages/charts/grid/GridChartCell.reportBar.test.jsx
//
// Release 4 ("Report this bar"), spec C6: a Multi-Chart Grid cell's own right-click menu draws the row StockChart
// built for it (`reportItem` on the `onBarContextMenu` payload), as its last row. The cell knows nothing of the
// feature: it shows the label and, on a press, closes its menu and calls the row. The harness is
// GridChartCell.test.jsx's (StockChart stubbed, its props recorded).
import { render, fireEvent, act } from '@testing-library/react'
import { vi, test, expect, beforeEach, afterEach } from 'vitest'

const stockChartProps = []
vi.mock('../../../components/StockChart', () => ({
  default: (props) => {
    stockChartProps.push(props)
    return <div data-testid="chart-sym">{props.sym}</div>
  },
}))
vi.mock('../../../components/chart/SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return {
    default: forwardRef((_props, ref) => {
      useImperativeHandle(ref, () => ({ openWith: () => {} }))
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
vi.mock('../../../components/chart/pane/useHeaderStatItems', () => ({
  default: () => ({ metaItems: [], shownCustomStats: null, onHeaderCustomStats: () => {}, nextEarningsHintDate: null }),
}))
vi.mock('../../../hooks/useEtfSymbols', () => ({ default: () => ({ isEtf: (t) => t === 'SPY' }) }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {}, loading: false }) }))

// Imported AFTER the mocks are registered.
import GridChartCell from './GridChartCell'

const realHeight = window.innerHeight
beforeEach(() => { stockChartProps.length = 0 })
afterEach(() => { window.innerHeight = realHeight })

function renderCell(extraProps = {}) {
  return render(
    <GridChartCell
      cell={{ id: 'c1', sym: 'SPY', tf: 'D', chartType: null }}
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
    />,
  )
}

const LABEL = 'Report this bar (Dec 22, 2026)'
const MENU = '[data-guide="chart.contextMenu"]'
const menuNow = () => document.body.querySelector(MENU)
/** The cell's menu, as StockChart opens it (StockChart.openMenuAt's payload). */
const open = (extra = {}) => {
  const onBar = stockChartProps.at(-1)?.onBarContextMenu
  expect(onBar, 'the cell handed StockChart no onBarContextMenu').toBeTypeOf('function')
  act(() => { onBar({ clientX: 200, clientY: 150, event: null, bar: { t: '2026-12-22', c: 590 }, clickPrice: 590.25, currentPrice: 591, resetView: () => {}, ...extra }) })
  return menuNow()
}
const row = (menu) => menu.querySelector('[data-menu-id="report-bar"]')
const texts = (menu) => [...menu.querySelectorAll('button')].map((b) => b.textContent.trim())

test('the row is drawn with the label it was given, as the last row of the cell menu', () => {
  renderCell()
  const menu = open({ reportItem: { id: 'report-bar', label: LABEL, onSelect: vi.fn() } })
  expect(menu, 'no context menu rendered').toBeTruthy()
  expect(texts(menu)).toEqual(['Set alert @ $590.25', 'Reset view', 'Chart settings', LABEL])
  expect(row(menu).tagName).toBe('BUTTON')
  expect(row(menu).getAttribute('type')).toBe('button')
  expect(row(menu).querySelector('svg'), 'the row has no icon').toBeTruthy()
  expect(menu.querySelectorAll('[data-menu-id="report-bar"]')).toHaveLength(1)
})

test('a press closes the menu and calls the row exactly once', () => {
  renderCell()
  const onSelect = vi.fn()
  const menu = open({ reportItem: { id: 'report-bar', label: LABEL, onSelect } })
  expect(onSelect).not.toHaveBeenCalled()
  fireEvent.click(row(menu))
  expect(onSelect).toHaveBeenCalledTimes(1)
  expect(onSelect.mock.calls[0]).toEqual([])
  expect(menuNow(), 'the menu stayed open').toBeNull()
})

test('no row without one on the payload: the menu is as it was', () => {
  renderCell()
  const menu = open({})
  expect(texts(menu)).toEqual(['Set alert @ $590.25', 'Reset view', 'Chart settings'])
  expect(row(menu)).toBeNull()
  act(() => { fireEvent.click(document.body.querySelector('[class*="chartCtxBackdrop"]')) })
  expect(row(open({ reportItem: null }))).toBeNull()
})

test('the row of one opening is not kept for the next', () => {
  renderCell()
  open({ reportItem: { id: 'report-bar', label: LABEL, onSelect: vi.fn() } })
  act(() => { fireEvent.click(document.body.querySelector('[class*="chartCtxBackdrop"]')) })
  expect(menuNow()).toBeNull()
  expect(row(open({}))).toBeNull()
})

// Owner 12-31 ("that can never happen"): the menu was clamped by an assumed height (186), so one more row put its foot
// past the edge. It opens at the click and is lifted by what it MEASURES (hooks/useKeepOnScreen). jsdom lays nothing
// out, so the menu's box is given: 236 x 230, which the old 186 would have cut.
test('a click near the bottom edge: the whole menu is lifted onto the screen, by its measured height', () => {
  window.innerHeight = 800
  const boxes = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function box() {
    if (!/chartCtxMenu/.test(String(this.className))) return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }
    const top = parseFloat(this.style.top) || 0
    return { left: 200, right: 436, width: 236, top, bottom: top + 230, height: 230 }
  })
  try {
    renderCell()
    const low = open({ clientY: 795, reportItem: { id: 'report-bar', label: LABEL, onSelect: vi.fn() } })
    expect(low.style.top).toBe('795px')
    expect(low.style.translate).toBe('0px -233px')                       // its foot at 792 = 800 - 8
    act(() => { fireEvent.click(document.body.querySelector('[class*="chartCtxBackdrop"]')) })
    // CONTROL a click with room below it opens at the click, and is not moved
    const high = open({ clientY: 300 })
    expect(high.style.top).toBe('300px')
    expect(high.style.translate).toBe('')
  } finally { boxes.mockRestore() }
})
