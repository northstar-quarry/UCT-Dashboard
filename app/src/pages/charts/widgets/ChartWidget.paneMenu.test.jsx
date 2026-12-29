import { render, renderHook, screen, act, fireEvent } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { test, expect, vi, beforeEach } from 'vitest'
import { WorkspaceContext } from '../WorkspaceContext'
import { HostWidgetsContext } from '../hostWidgets'
import useToolbarMenuDismiss from '../useToolbarMenuDismiss'

// ─── B9 (2026-11-07) — right-click inside an indicator pane ─────────────────
//
// StockChart hands its host `paneIndicator` (the pane owner's chip rows, built by
// `chipMenu.paneMenuItems`) on the `onBarContextMenu` payload. ChartWidget leads
// its menu with those rows and keeps the rest of its menu below a rule. The rows
// are the chip's, so pressing one must call the row's own handler, nothing else.
//
// StockChart is stubbed to capture the callback; the payload is the shape
// `StockChart.openMenuAt` sends (pinned there by stockChartWiring's B9 block).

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

function Wrap({ host = null, ...door }) {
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
        <HostWidgetsContext.Provider value={host}><ChartWidget color="A" opts={{}} /></HostWidgetsContext.Provider>
      </WorkspaceContext.Provider>
    </MemoryRouter>
  )
}

/** The rows `paneMenuItems` returns for an RS pane, with spies for handlers. */
function rsPane() {
  const h = { settings: vi.fn(), hidden: vi.fn(), alerts: vi.fn(), about: vi.fn(), classic: vi.fn(), phase: vi.fn() }
  return {
    h,
    pane: {
      instanceId: 'inst:rs', defId: 'rsLine', name: 'UCT RS',
      items: [
        { key: 'settings', label: 'UCT RS settings…', icon: 'sliders', onClick: h.settings },
        { key: 'preset', label: 'Preset', icon: 'library', trailing: 'Phase (21 EMA)', submenu: [
          { key: 'preset-classic', presetId: 'classic', label: "Classic (O'Neil)", origin: 'IBD, MarketSurge', checked: false, onClick: h.classic },
          { key: 'preset-phase', presetId: 'phase', label: 'Phase (21 EMA)', origin: '', checked: true, onClick: h.phase },
          { key: 'preset-custom', presetId: null, label: 'Custom', origin: '', checked: false, custom: true },
        ] },
        { key: 'hidden', label: 'Hide', icon: 'eye', onClick: h.hidden },
        { key: 'alerts', label: 'Add alert…', icon: 'bell', onClick: h.alerts },
        { key: 'about', label: 'About UCT Relative Strength', icon: 'info', onClick: h.about },
      ],
    },
  }
}

const open = (extra = {}) => {
  expect(captured.onBarContextMenu, 'ChartWidget handed StockChart no onBarContextMenu').toBeTypeOf('function')
  act(() => {
    captured.onBarContextMenu({
      clientX: 200, clientY: 150, event: null, bar: null, clickPrice: null, currentPrice: 100,
      region: { type: 'indicator', key: 'rsLine', hostKey: 'inst:rs' },
      resetView: () => {}, openSettings: () => {}, clearDrawings: () => {}, hasDrawings: false,
      onWatermark: false, onCandle: false,
      ...extra,
    })
  })
  return document.body.querySelector('[data-guide="chart.contextMenu"]')
}
const ids = (menu) => [...menu.querySelectorAll(':scope > [data-menu-id], :scope > div > [data-menu-id]')]
  .map(b => b.getAttribute('data-menu-id'))

beforeEach(() => { captured.onBarContextMenu = null })

test('"Add widget" offers the page\'s own widgets, and is not there on a page that cannot add one', () => {
  const add = vi.fn()
  const { unmount } = render(<Wrap floatNewWidget={add} host={{ types: { screenX: { label: 'My list', icon: 'screener' } }, tabTypes: ['screenX', 'chart'] }} />)
  const menu = open()
  fireEvent.click(menu.querySelector('[data-menu-id="add-widget"]'))
  expect([...menu.querySelectorAll('button')].map(b => b.textContent)).toEqual(['‹ Back', 'My list', 'Chart'])
  expect(menu.lastElementChild.style.maxHeight).toBe(`${window.innerHeight - 66}px`)   // the last of a long list stays inside the window, wherever the press was
  fireEvent.click(screen.getByRole('button', { name: 'My list' }))
  expect(add).toHaveBeenCalledWith('screenX', { x: 200, y: 150 })
  unmount()
  render(<Wrap floatNewWidget={null} />)
  expect(ids(open())).not.toContain('add-widget')
})

test('Escape closes the menu and goes no further; with a window open over it the key is that window\'s', () => {
  const page = vi.fn()
  document.addEventListener('keydown', page)
  render(<Wrap />)
  open()
  const menu = () => document.querySelector('[data-guide="chart.contextMenu"]')
  const press = () => fireEvent.keyDown(document.body, { key: 'Escape' })
  const over = document.body.appendChild(document.createElement('div'))
  over.setAttribute('aria-modal', 'true')
  press()
  expect([!!menu(), page.mock.calls.length]).toEqual([true, 1])
  over.remove()
  press()
  expect([!!menu(), page.mock.calls.length]).toEqual([false, 1])
  press()
  expect(page, 'closed: the key is the page\'s again').toHaveBeenCalledTimes(2)
  document.removeEventListener('keydown', page)
})

test('one press closes the menu alone: a menu that was open behind it stays for the next press', () => {
  const closeBehind = vi.fn()
  const { unmount } = renderHook(() => useToolbarMenuDismiss(true, closeBehind, 'toolbarMenu'))   // bound first, so it hears the key first
  render(<Wrap />)
  open()
  const press = () => fireEvent.keyDown(document.body, { key: 'Escape' })
  press()
  expect([!!document.querySelector('[data-guide="chart.contextMenu"]'), closeBehind.mock.calls.length]).toEqual([false, 0])
  press()
  expect(closeBehind).toHaveBeenCalledTimes(1)
  unmount()
})

test('in a window of its own the menu stays inside that window, whatever the size of the page behind it', () => {
  const frame = document.body.appendChild(document.createElement('iframe'))
  const there = frame.contentWindow
  for (const [name, value] of [['innerWidth', 480], ['innerHeight', 500]]) Object.defineProperty(there, name, { value, configurable: true })
  vi.spyOn(there.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 236, height: 380 })
  const { unmount } = render(<Wrap />, { container: there.document.body.appendChild(there.document.createElement('div')) })
  open({ clientX: 400, clientY: 450 })
  const { left, top } = there.document.querySelector('[data-guide="chart.contextMenu"]').style
  expect([left, top]).toEqual(['236px', '112px'])
  unmount()
  frame.remove()
})

test('an indicator pane leads the menu with its rows, then a rule, then the chart menu', () => {
  render(<Wrap />)
  const { pane } = rsPane()
  const menu = open({ paneIndicator: pane })
  expect(menu, 'no context menu rendered').toBeTruthy()
  const order = ids(menu)
  // Reset view leads every menu (owner 11-15); the pane's own rows come straight after it
  expect(order[0]).toBe('reset')
  expect(order.slice(1, 6)).toEqual(['pane-settings', 'pane-preset', 'pane-hidden', 'pane-alerts', 'pane-about'])
  // the existing menu is all still there, below the pane block
  for (const id of ['journal', 'reset', 'settings', 'template', 'add-widget']) expect(order).toContain(id)
  expect(order.indexOf('journal')).toBeGreaterThan(order.indexOf('pane-about'))
  // …separated by a rule
  const about = menu.querySelector('[data-menu-id="pane-about"]')
  expect(about.nextElementSibling.className).toMatch(/menuDivider/)
  expect(menu.querySelector('[data-menu-id="pane-settings"]').textContent).toBe('UCT RS settings…')
  expect(about.textContent).toBe('About UCT Relative Strength')
})

test('each pane row calls its own chip handler and closes the menu', () => {
  for (const key of ['settings', 'hidden', 'alerts', 'about']) {
    const view = render(<Wrap />)
    const { pane, h } = rsPane()
    const menu = open({ paneIndicator: pane })
    fireEvent.click(menu.querySelector(`[data-menu-id="pane-${key}"]`))
    expect(h[key], key).toHaveBeenCalledTimes(1)
    for (const other of ['settings', 'hidden', 'alerts', 'about'].filter(k => k !== key)) {
      expect(h[other], `${key} also fired ${other}`).not.toHaveBeenCalled()
    }
    expect(document.body.querySelector('[data-guide="chart.contextMenu"]'), `${key}: menu stayed open`).toBeNull()
    view.unmount()
  }
})

test('Preset opens a flyout naming the current preset; a preset applies, Custom is a state', () => {
  render(<Wrap />)
  const { pane, h } = rsPane()
  const menu = open({ paneIndicator: pane })
  const row = menu.querySelector('[data-menu-id="pane-preset"]')
  expect(row.querySelector('[data-preset-current]').textContent).toBe('Phase (21 EMA)')
  expect(row.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(row)
  expect(row.getAttribute('aria-expanded')).toBe('true')
  const flyout = row.parentElement.querySelector('[role="menu"]')
  const radios = [...flyout.querySelectorAll('[role="menuitemradio"]')]
  expect(radios.map(r => r.textContent)).toEqual(["Classic (O'Neil)", 'Phase (21 EMA)', 'Custom'])
  expect(radios.map(r => r.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false'])
  expect(radios[0].getAttribute('title')).toBe('IBD, MarketSurge')
  expect(radios[2].disabled, 'Custom is a state, never a choice').toBe(true)
  fireEvent.click(radios[0])
  expect(h.classic).toHaveBeenCalledTimes(1)
  expect(h.phase).not.toHaveBeenCalled()
  expect(document.body.querySelector('[data-guide="chart.contextMenu"]')).toBeNull()
})

test('the Preset and Chart template flyouts never stand open together', () => {
  render(<Wrap />)
  const menu = open({ paneIndicator: rsPane().pane })
  const preset = menu.querySelector('[data-menu-id="pane-preset"]')
  const tpl = menu.querySelector('[data-menu-id="template"]')
  fireEvent.click(preset)
  fireEvent.click(tpl)
  expect(preset.getAttribute('aria-expanded')).toBe('false')
  expect(tpl.getAttribute('aria-expanded')).toBe('true')
  fireEvent.click(preset)
  expect(tpl.getAttribute('aria-expanded')).toBe('false')
})

test('a refused row is shown with its reason and does nothing', () => {
  render(<Wrap />)
  const { pane, h } = rsPane()
  pane.items = pane.items.map(r => (r.key === 'alerts'
    ? { ...r, disabled: 'this chart has no alert form (read-only mount)', onClick: undefined }
    : r))
  const menu = open({ paneIndicator: pane })
  const row = menu.querySelector('[data-menu-id="pane-alerts"]')
  expect(row.disabled).toBe(true)
  expect(row.getAttribute('title')).toBe('Unavailable: this chart has no alert form (read-only mount)')
  fireEvent.click(row)
  expect(h.alerts).not.toHaveBeenCalled()
})

test('no pane rows (price area, read-only, legacy) leaves the menu exactly as before', () => {
  render(<Wrap />)
  const menu = open({ region: { type: 'price' }, paneIndicator: null })
  expect(menu.querySelector('[data-menu-id^="pane-"]')).toBeNull()
  expect(ids(menu)[0]).toBe('reset')      // Reset view leads the menu (owner 11-15)
  expect(ids(menu)[1]).toBe('journal')
  // an empty row list is treated the same as none
  act(() => { fireEvent.click(document.body.querySelector('[class*="chartCtxBackdrop"]')) })
  const again = open({ paneIndicator: { instanceId: 'x', defId: 'rsi', items: [] } })
  expect(again.querySelector('[data-menu-id^="pane-"]')).toBeNull()
  expect(screen.getByTestId('chart-sym').textContent).toBe('SPY')
})
