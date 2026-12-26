import { render, screen, act, fireEvent } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { test, expect, vi, beforeEach } from 'vitest'
import { WorkspaceContext } from '../WorkspaceContext'
import { HostWidgetsContext } from '../hostWidgets'

// Release 4 ("Report this bar"), spec C5: the /charts chart's own right-click menu draws the row StockChart built for it.
// StockChart hands `reportItem` ({ id, label, onSelect }) on the `onBarContextMenu` payload; ChartWidget keeps it with
// the open menu and draws it as the LAST row. The widget knows nothing of the feature: it shows the label and, on a
// press, closes its menu and calls the row.
//
// StockChart is stubbed to capture the callback (ChartWidget.paneMenu.test.jsx's harness); the payload is the shape
// StockChart.openMenuAt sends (pinned there by StockChart.reportBar.test.jsx).

const captured = { onBarContextMenu: null }
vi.mock('../../../components/StockChart', () => ({
  default: (props) => {
    captured.onBarContextMenu = props.onBarContextMenu
    return <span data-testid="chart-sym">{props.sym}</span>
  },
}))
vi.mock('../../../components/chart/SymbolSearch', () => ({ default: () => <span>search</span> }))
vi.mock('../../../components/community/ShareToFloor', () => ({ default: () => <span>share</span> }))
vi.mock('../../../components/chart/ChartSettingsModal', () => ({ default: () => null }))
vi.mock('./ChartMarketClock', () => ({ default: () => <span>clock</span> }))
vi.mock('./ChartDayGain', () => ({ default: () => <span>gain</span> }))
vi.mock('./AiSearchWidget', () => ({ default: () => null }))
vi.mock('./TimeframeMenu', () => ({ default: () => null }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useWatchlistAlerts', () => ({ default: () => ({ alerts: [], createAlert: () => {}, deleteAlert: () => {} }) }))
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
vi.mock('../../../hooks/usePreferences', () => ({
  default: () => ({ prefs: {}, setPref: () => {}, loading: false }),
  parsePref: (_raw, fallback) => fallback,
}))
vi.mock('../../../hooks/useThemeIndexBars', () => ({ default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))

// Imported AFTER the mocks are registered.
import ChartWidget from './ChartWidget'

function Wrap(door) {
  const [groupSyms, setGroupSyms] = useState({ A: 'SPY', B: null, C: null, D: null })
  const value = {
    groupSyms,
    setGroupSym: (c, s) => setGroupSyms(prev => ({ ...prev, [c]: s })),
    chartsTheme: 'default',
    crosshairBus: { emit: () => {}, subscribe: () => () => {} },
    aiSearchBus: { subscribe: () => () => {}, request: () => false },
    activeChartRef: { current: null },
    ...door,
  }
  return (
    <MemoryRouter>
      <WorkspaceContext.Provider value={value}>
        <HostWidgetsContext.Provider value={null}><ChartWidget color="A" opts={{}} /></HostWidgetsContext.Provider>
      </WorkspaceContext.Provider>
    </MemoryRouter>
  )
}

const LABEL = 'Report this bar (Dec 22 10:30 ET)'
const MENU = '[data-guide="chart.contextMenu"]'
const menuNow = () => document.body.querySelector(MENU)
const open = (extra = {}) => {
  expect(captured.onBarContextMenu, 'ChartWidget handed StockChart no onBarContextMenu').toBeTypeOf('function')
  act(() => {
    captured.onBarContextMenu({
      clientX: 200, clientY: 150, event: null, bar: { t: 1757700000, c: 180.5 }, clickPrice: 180, currentPrice: 181,
      region: { type: 'price' }, paneIndicator: null,
      resetView: () => {}, openSettings: () => {}, clearDrawings: () => {}, hasDrawings: false,
      onWatermark: false, onCandle: true,
      ...extra,
    })
  })
  return menuNow()
}
const ids = (menu) => [...menu.querySelectorAll('[data-menu-id]')].map(b => b.getAttribute('data-menu-id'))
const row = (menu) => menu.querySelector('[data-menu-id="report-bar"]')

beforeEach(() => { captured.onBarContextMenu = null })

test('the row is drawn with the label it was given, as the last row of the menu', () => {
  render(<Wrap />)
  const menu = open({ reportItem: { id: 'report-bar', label: LABEL, onSelect: vi.fn() } })
  expect(menu, 'no context menu rendered').toBeTruthy()
  expect(row(menu).tagName).toBe('BUTTON')
  expect(row(menu).getAttribute('type')).toBe('button')
  expect(row(menu).textContent).toBe(LABEL)
  expect(row(menu).querySelector('svg'), 'the row has no icon').toBeTruthy()
  const order = ids(menu)
  expect(order.at(-1)).toBe('report-bar')
  expect(order.at(-2)).toBe('ask-ai')
  expect(order.filter(id => id === 'report-bar')).toHaveLength(1)
  expect([...menu.querySelectorAll('button')].at(-1)).toBe(row(menu))
})

test('a press closes the menu and calls the row exactly once', () => {
  render(<Wrap />)
  const onSelect = vi.fn()
  const menu = open({ reportItem: { id: 'report-bar', label: LABEL, onSelect } })
  expect(onSelect).not.toHaveBeenCalled()
  fireEvent.click(row(menu))
  expect(onSelect).toHaveBeenCalledTimes(1)
  expect(onSelect.mock.calls[0]).toEqual([])
  expect(menuNow(), 'the menu stayed open').toBeNull()
})

test('no row without one on the payload, and the rest of the menu is the same either way', () => {
  render(<Wrap />)
  const withRow = ids(open({ reportItem: { id: 'report-bar', label: LABEL, onSelect: vi.fn() } }))
  act(() => { fireEvent.click(document.body.querySelector('[class*="chartCtxBackdrop"]')) })
  const without = ids(open({}))
  expect(without).not.toContain('report-bar')
  expect(withRow).toEqual([...without, 'report-bar'])
  act(() => { fireEvent.click(document.body.querySelector('[class*="chartCtxBackdrop"]')) })
  expect(row(open({ reportItem: null }))).toBeNull()
})

test('the row does not need the menu\'s own bar: a click on blank plot space still offers it', () => {
  render(<Wrap />)
  const menu = open({ bar: null, clickPrice: null, onCandle: false, reportItem: { id: 'report-bar', label: LABEL, onSelect: vi.fn() } })
  expect(ids(menu)).not.toContain('ask-ai')
  expect(row(menu).textContent).toBe(LABEL)
})

test('the row of one opening is not kept for the next', () => {
  render(<Wrap />)
  open({ reportItem: { id: 'report-bar', label: LABEL, onSelect: vi.fn() } })
  act(() => { fireEvent.click(document.body.querySelector('[class*="chartCtxBackdrop"]')) })
  expect(menuNow()).toBeNull()
  expect(row(open({}))).toBeNull()
  expect(screen.getByTestId('chart-sym').textContent).toBe('SPY')
})

test('the Add widget picker shows its own rows only', () => {
  render(<Wrap floatNewWidget={() => {}} />)
  const menu = open({ reportItem: { id: 'report-bar', label: LABEL, onSelect: vi.fn() } })
  fireEvent.click(menu.querySelector('[data-menu-id="add-widget"]'))
  expect(row(menuNow())).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '‹ Back' }))
  expect(row(menuNow()).textContent).toBe(LABEL)
})
