// A chart of the board: over all of it and back, and the keys that step its list.
import { act, createEvent, fireEvent, screen, render, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../../charts/widgets/ChartWidget', async () => {
  const { useWorkspace } = await import('../../../charts/WorkspaceContext')
  const { WidgetChromeContext } = await import('../../../charts/widgetChromeContext')
  const { useContext } = await import('react')
  const Frame = () => useContext(WidgetChromeContext)?.right || null // the frame's buttons, in the chart's own bar
  return { default: function Chart({ color }) { return <div><Frame /><div role="region" aria-label="daily price chart" tabIndex={0} data-testid={`chart-${color}`} data-sym={useWorkspace().groupSyms[color] || ''}><button type="button">1D</button><input aria-label="Symbol" /></div></div> } }
})
vi.mock('../../../../components/StockChart', () => ({ default: () => null }))
vi.mock('../../../charts/grid/MultiChartGrid', () => ({ default: ({ mc, onCellPress }) => mc.state.cells.filter(c => c.sym).map(c => <div key={c.id} data-testid={`cell-${c.sym}`} onPointerDown={() => onCellPress(c.sym)} />) }))
vi.mock('../../../Watchlists', () => ({ default: p => { charts.list = p; return null } })) // Charts' own list: what it was handed
vi.mock('../../../charts/CompareRotation', () => ({ default: () => <div data-testid="rotation-map" /> }))
vi.mock('../../shell/ScannerShell', () => ({ default: () => <div data-testid="scan-builder" /> }))
vi.mock('../../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../../../../hooks/useNeighborWarm', () => ({ useNeighborWarm: () => {} }))
vi.mock('../../../../utils/prefetchBars', () => ({ prefetchBars: () => {}, prefetchBarsToIDB: () => {}, warmMemFromIDB: () => {}, prewarmVisibleList: () => {}, prefetchListDeep: () => {} }))
import ScreenerWorkspace from '../ScreenerWorkspace'
import { AuthContext } from '../../../../context/AuthContext'
import { __resetRevisionStateForTests } from '../../../../hooks/usePreferences'
import { __resetCountCache } from '../../focus/useLazyCounts'
import { installFetch, net, pin, resetNet } from '../../focus/__tests__/rsHarness'
import { PLAIN_STARTERS } from '../../focus/__tests__/rsScreensFixture'
import { WORKSPACE_PREF } from '../boardModel'
import { RESULTS, SCREENS, WHY } from '../widgetTypes'
import { SCREENER_BOARD_CHUNKS, preloadLazyChunks } from '../../../../testing/lazyChunks'

preloadLazyChunks(...SCREENER_BOARD_CHUNKS)

const charts = { list: null }

const [ONE, TWO] = PLAIN_STARTERS
const row = (ticker, price) => ({ ticker, company: `${ticker} Inc`, price, chg_pct_1d: 1, rs_rank: 90 })
const LISTS = { [JSON.stringify(ONE.spec.filters)]: [row('NVDA', 100), row('AMD', 90)], [JSON.stringify(TWO.spec.filters)]: [row('MU', 80), row('TSLA', 70)] }
const W = (id, type, x, y, w, h, color = 'A', opts) => ({ id, type, x, y, w, h, color, ...(opts ? { opts } : {}) })
const keep = s => ({ spec: s.spec, screen: { id: s.id, name: s.name, kind: 'starter', spec: s.spec } })
const board = (widgets, over = {}) => ({ [WORKSPACE_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: {}, boards: [{ id: 'b-1', name: 'Mine', preset: null, changed: true, widgets }], ...over }) })
const SIDE = [W('w-c', 'chart', 0, 0, 14, 20), W('w-r', RESULTS, 14, 0, 10, 10, 'A', keep(ONE)), W('w-y', WHY, 14, 10, 10, 10)]

let batches
const box = { clientWidth: 1200, clientHeight: 800 }
const real = Object.fromEntries(Object.keys(box).map(k => [k, Object.getOwnPropertyDescriptor(Element.prototype, k)]))
beforeEach(() => {
  __resetCountCache(); __resetRevisionStateForTests(); localStorage.clear(); sessionStorage.clear(); resetNet()
  window.history.replaceState(null, '', '/screener')
  for (const [k, value] of Object.entries(box)) Object.defineProperty(Element.prototype, k, { configurable: true, get: () => value })
  net.starters = PLAIN_STARTERS
  net.scan = body => LISTS[JSON.stringify(body.filters)] || [row('IBM', 10)]
  net.prefs = board(SIDE)
  pin([ONE.id, TWO.id])
  installFetch()
  batches = []
  const plain = globalThis.fetch
  globalThis.fetch = vi.fn(async (u, o) => {
    if (String(u) !== '/api/screener/scan/batch') return plain(u, o)
    const { specs } = JSON.parse(o.body)
    batches.push(specs.length)
    return { ok: true, json: async () => ({ scans: specs.map(s => { const rows = net.scan(s); return { rows, total: rows.length, page: 1 } }) }) }
  })
})
// A change waits half a second before it is saved; the page must still be there when it is.
afterEach(async () => { await settle(550); for (const [k, d] of Object.entries(real)) if (d) Object.defineProperty(Element.prototype, k, d) })

const open = (props = {}, auth = {}) => render(
  <MemoryRouter><AuthContext.Provider value={{ user: { id: 'member-a' }, ...auth }}>
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><ScreenerWorkspace {...props} /></SWRConfig>
  </AuthContext.Provider></MemoryRouter>)
const widget = id => document.querySelector(`[data-widget-id="${id}"]`)
const inWidget = id => within(widget(id))
const rowOf = async (id, t) => { await waitFor(() => expect(widget(id)).not.toBeNull()); return inWidget(id).findByTestId(`focus-row-${t}`) }
const sym = (color = 'A') => screen.getAllByTestId(`chart-${color}`)[0].dataset.sym
// The grid writes percentages of its width (the body's, less 6 px a side) until something moves, then pixels.
const px = v => Math.round(v.endsWith('%') ? parseFloat(v) * (box.clientWidth - 12) / 100 : parseFloat(v))
const boxes = () => [...document.querySelectorAll('[data-widget-id]')].map(el => [el.dataset.widgetId, ...['left', 'top', 'width', 'height'].map(k => px(el.style[k]))].join(' '))
const settle = ms => act(() => new Promise(r => setTimeout(r, ms)))

const MANY = [W('w-c', 'chart', 0, 0, 14, 20), W('w-r', RESULTS, 14, 0, 10, 10, 'A', keep(ONE)), W('w-2', RESULTS, 14, 10, 10, 10, 'B', keep(TWO))]
const chart = () => screen.getByTestId('chart-A')
const grid = () => document.querySelector('.react-grid-layout')
const over = () => [...document.querySelectorAll('[data-maximized]')].map(el => el.dataset.widgetId)
const press = (el, key, more) => fireEvent.keyDown(el, { key, ...more })
const start = async (widgets = MANY, settings = {}) => { net.prefs = board(widgets, { settings }); open(); await rowOf('w-r', 'AMD'); await waitFor(() => expect(sym()).toBe('NVDA')) }

describe('one chart over the whole board', () => {
  const button = name => inWidget('w-c').getByRole('button', { name })
  test('its button puts it there and back; nothing on the board is moved, sized or saved', async () => {
    await start()
    const was = boxes()
    fireEvent.click(button('Maximize this chart'), { detail: 1 })
    expect(over()).toEqual(['w-c'])
    expect(grid().className).toContain('charts-has-max')
    expect(document.querySelectorAll('[data-guide^="widget.resize"]')).toHaveLength(0)
    expect(screen.queryAllByRole('button', { name: /^Move or resize/ })).toHaveLength(0)
    expect(chart()).toHaveFocus() // the keyboard is the chart's, not the button's
    press(chart(), ' ')
    expect(sym()).toBe('AMD') // the list behind it still leads
    fireEvent.click(button('Restore board'))
    expect(over()).toEqual([])
    expect(grid().className).not.toContain('charts-has-max')
    expect(boxes()).toEqual(was)
    expect(document.querySelectorAll('[data-guide^="widget.resize"]').length).toBeGreaterThan(0)
  })
  test('by the keyboard the button keeps the keyboard; only a chart has one', async () => {
    await start()
    act(() => button('Maximize this chart').focus())
    fireEvent.click(button('Maximize this chart'), { detail: 0 })
    expect(button('Restore board')).toHaveFocus()
    expect(inWidget('w-r').queryByRole('button', { name: 'Maximize this chart' })).toBeNull()
  })
  test('a widget that leaves brings the board back', async () => {
    await start()
    fireEvent.click(button('Maximize this chart'), { detail: 1 })
    fireEvent.click(inWidget('w-r').getByRole('button', { name: 'Close widget' }))
    await waitFor(() => expect(widget('w-r')).toBeNull())
    expect(over()).toEqual([])
  })
  test('on a merged board too, without its seams', async () => {
    await start(MANY, { merged: true })
    const seams = () => document.querySelectorAll('[data-guide="workspace.seam"]').length
    expect(seams()).toBeGreaterThan(0)
    fireEvent.click(button('Maximize this chart'), { detail: 1 })
    expect([over(), seams()]).toEqual([['w-c'], 0])
  })
})

describe('the keys on a chart', () => {
  test('step the list on its colour, and that list is then the one with the keys', async () => {
    await start()
    press(chart(), 'ArrowDown'); expect(sym()).toBe('AMD')
    press(chart(), 'ArrowDown'); expect(sym()).toBe('AMD') // the last one
    press(chart(), 'ArrowUp'); expect(sym()).toBe('NVDA')
    expect(inWidget('w-2').getByTestId('focus-row-MU')).toHaveAttribute('aria-selected', 'true') // the other colour stands
  })
  test('Space goes on from the chart and never presses a button twice; typing is typing', async () => {
    await start()
    const tf = within(chart()).getByRole('button', { name: '1D' })
    expect(press(tf, ' ')).toBe(true); expect(sym()).toBe('NVDA')
    expect(press(within(chart()).getByRole('textbox'), 'ArrowDown')).toBe(true); expect(sym()).toBe('NVDA')
    expect(press(chart(), ' ', { shiftKey: true })).toBe(true); expect(sym()).toBe('NVDA')
    expect(press(chart(), 'ArrowDown', { altKey: true })).toBe(true); expect(sym()).toBe('NVDA')
    press(tf, 'ArrowDown'); expect(sym()).toBe('AMD')
    expect(press(chart(), 'ArrowUp')).toBe(false); expect(sym()).toBe('NVDA')
  })
  test('with nothing in hand, the list last used moves', async () => {
    await start()
    press(document.body, 'ArrowDown'); expect(sym()).toBe('AMD')
    fireEvent.click(inWidget('w-2').getByTestId('focus-row-MU'))
    press(document.body, ' ')
    expect(inWidget('w-2').getByTestId('focus-row-TSLA')).toHaveAttribute('aria-selected', 'true')
    expect(sym()).toBe('AMD')
  })
  test('a chart moves its own list, whichever was used last', async () => {
    await start()
    fireEvent.click(inWidget('w-2').getByTestId('focus-row-MU'))
    press(chart(), 'ArrowDown')
    expect(sym()).toBe('AMD')
    expect(inWidget('w-2').getByTestId('focus-row-MU')).toHaveAttribute('aria-selected', 'true')
  })
  test('one of Charts\' own lists beside it: the one used last has the keys, never both', async () => {
    await start([...MANY.slice(0, 2), W('w-l', 'watchlist', 14, 10, 10, 10, 'C')])
    await waitFor(() => expect(charts.list?.activeRef).toBeTruthy())
    const { activeRef, widgetKey } = charts.list
    act(() => { activeRef.current = widgetKey })
    expect(press(chart(), 'ArrowDown')).toBe(true); expect(sym()).toBe('NVDA')
    act(() => { activeRef.current = null })
    press(chart(), 'ArrowDown'); expect(sym()).toBe('AMD')
    expect(activeRef.current).toBe('w-r') // so the other declines this very key, which it hears next
  })
  test('not while a window is open over the page, nor for the copy of a key that another window sends here', async () => {
    await start()
    const over_ = document.body.appendChild(document.createElement('div'))
    over_.setAttribute('role', 'dialog'); over_.setAttribute('aria-modal', 'true')
    over_.getBoundingClientRect = () => ({ width: 300, height: 200, top: 0, left: 0, right: 300, bottom: 200 })
    press(document.body, 'ArrowDown'); expect(sym()).toBe('NVDA')
    over_.remove()
    press(document, 'ArrowDown'); expect(sym()).toBe('NVDA')
    const far = document.implementation.createHTMLDocument(), copy = createEvent.keyDown(document, { key: 'ArrowDown' })
    copy.pressed = { key: 'ArrowDown', target: far.body } // a window of the Charts page's, which no chart here has
    fireEvent(document, copy); expect(sym()).toBe('NVDA')
    press(document.body, 'ArrowDown'); expect(sym()).toBe('AMD')
  })
  test('a chart in a window of its own steps its list from there, one stock a press', async () => {
    const real_ = window.open, frame = document.body.appendChild(document.createElement('iframe')), child = frame.contentWindow
    child.close = () => {}
    window.open = vi.fn(() => child)
    try {
      await start()
      await act(async () => { fireEvent.click(inWidget('w-c').getByRole('button', { name: 'Pop out widget' })) })
      await waitFor(() => expect(child.document.querySelector('[data-testid="chart-A"]')).not.toBeNull())
      const there = child.document.querySelector('[data-testid="chart-A"]'), on = () => inWidget('w-r').getByTestId('focus-row-AMD').getAttribute('aria-selected')
      press(there, 'ArrowDown'); expect([there.dataset.sym, on()]).toEqual(['AMD', 'true'])
      press(there, 'ArrowUp'); expect(there.dataset.sym).toBe('NVDA')
      press(there.querySelector('button'), ' '); expect(there.dataset.sym).toBe('NVDA')
      press(child.document.body, ' '); expect(there.dataset.sym).toBe('AMD')
      const took = e => e.preventDefault(); document.addEventListener('keydown', took) // something on the page had it first
      press(there, 'ArrowUp'); document.removeEventListener('keydown', took); expect(there.dataset.sym).toBe('AMD')
    } finally { window.open = real_; frame.remove() }
  })
  test('a key something else took is not taken again, nor is one it takes heard after it', async () => {
    await start()
    const took = e => e.preventDefault()
    document.addEventListener('keydown', took)
    press(chart(), 'ArrowDown')
    document.removeEventListener('keydown', took)
    expect(sym()).toBe('NVDA')
    const video = vi.fn(); window.addEventListener('keydown', video) // Space also plays a video
    press(chart(), ' '); expect([sym(), video.mock.calls.length]).toEqual(['AMD', 0])
    press(chart(), 'x'); expect(video).toHaveBeenCalledTimes(1)
    window.removeEventListener('keydown', video)
  })
  test('a drawing that is selected has the arrows, not the list; Space is still the list\'s', async () => {
    await start()
    const held = chart().appendChild(document.createElement('canvas')); held.setAttribute('data-drawing-held', '')
    expect(press(chart(), 'ArrowDown')).toBe(true); expect(sym()).toBe('NVDA')
    expect(press(document.body, 'ArrowDown')).toBe(true); expect(sym()).toBe('NVDA')
    press(chart(), ' '); expect(sym()).toBe('AMD')
    held.remove()
    press(chart(), 'ArrowUp'); expect(sym()).toBe('NVDA')
  })
})
