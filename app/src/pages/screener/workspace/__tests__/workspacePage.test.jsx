// The Screener as boards, whole: what its widgets do for each other. The network is the Screener page's own
// harness; the chart is a stand-in that shows the stock its colour is on, because this is about the wiring.
import { act, fireEvent, screen, render, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../../charts/widgets/ChartWidget', async () => {
  const { useWorkspace } = await import('../../../charts/WorkspaceContext')
  return { default: function Chart({ color, opts, onOptsChange }) {
    const { groupSyms, setGroupSym, floatNewWidget, applyThemeToAllCharts } = useWorkspace()
    return (
      <div data-testid={`chart-${color}`} data-sym={groupSyms[color] || ''}>
        <button onClick={() => setGroupSym(color, 'TSLA')}>type TSLA on {color}</button>
        <button onClick={() => onOptsChange({ ...opts, tf: 'W' })}>weekly {color}</button>
        <button onClick={() => onOptsChange({ ...opts, settings: { ...opts.settings, background: 'edited' } })}>recolour {color}</button>
        <button onClick={() => floatNewWidget('themes', { x: 1, y: 1 })}>add beside {color}</button>
        <button onClick={() => applyThemeToAllCharts(CHART_THEME_BY_ID.graphite)}>graphite everywhere {color}</button>
        <i data-testid={`bg-${color}`}>{opts?.settings?.background}</i>
      </div>
    )
  } }
})
vi.mock('../../../../components/StockChart', () => ({ default: () => null }))
vi.mock('../../../charts/grid/MultiChartGrid', () => ({ default: ({ mc, onCellPress }) => mc.state.cells.filter(c => c.sym).map(c => <div key={c.id} data-testid={`cell-${c.sym}`} onPointerDown={() => onCellPress(c.sym)} />) }))
vi.mock('../../shell/ScannerShell', () => ({ default: () => <div data-testid="scan-builder" /> }))
vi.mock('../../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../../../../hooks/useNeighborWarm', () => ({ useNeighborWarm: () => {} }))
vi.mock('../../../../utils/prefetchBars', () => ({ prefetchBars: () => {}, prefetchBarsToIDB: () => {}, warmMemFromIDB: () => {}, prewarmVisibleList: () => {} }))
import ScreenerWorkspace from '../ScreenerWorkspace'
import { CHART_THEME_BY_ID } from '../../../../components/chart/chartThemes'
import { AuthContext } from '../../../../context/AuthContext'
import { __resetRevisionStateForTests } from '../../../../hooks/usePreferences'
import { __resetCountCache } from '../../focus/useLazyCounts'
import { encodeSpec } from '../../shell/specUrl'
import { stateOfSpec } from '../../shell/useScreenSpec'
import { installFetch, net, pin, prefPosts, resetNet } from '../../focus/__tests__/rsHarness'
import { PLAIN_STARTERS } from '../../focus/__tests__/rsScreensFixture'
import { WORKSPACE_PREF } from '../boardModel'
import { RESULTS, SCREENS, WHY } from '../widgetTypes'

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

const open = (props = {}) => render(
  <MemoryRouter><AuthContext.Provider value={{ user: { id: 'member-a' } }}>
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><ScreenerWorkspace {...props} /></SWRConfig>
  </AuthContext.Provider></MemoryRouter>)
const widget = id => document.querySelector(`[data-widget-id="${id}"]`)
const inWidget = id => within(widget(id))
const rowOf = async (id, t) => { await waitFor(() => expect(widget(id)).not.toBeNull()); return inWidget(id).findByTestId(`focus-row-${t}`) }
const sym = (color = 'A') => screen.getAllByTestId(`chart-${color}`)[0].dataset.sym
// The grid writes percentages of its width (the body's, less 6 px a side) until something moves, then pixels.
const px = v => Math.round(v.endsWith('%') ? parseFloat(v) * (box.clientWidth - 12) / 100 : parseFloat(v))
const boxes = () => [...document.querySelectorAll('[data-widget-id]')].map(el => [el.dataset.widgetId, ...['left', 'top', 'width', 'height'].map(k => px(el.style[k]))].join(' '))
const savedWidgets = () => prefPosts(WORKSPACE_PREF).at(-1)?.boards[0].widgets || []
const saved = async () => { await waitFor(() => expect(prefPosts(WORKSPACE_PREF).length).toBeGreaterThan(0), { timeout: 3000 }); return prefPosts(WORKSPACE_PREF).at(-1).boards[0].widgets }
const settle = ms => act(() => new Promise(r => setTimeout(r, ms)))

describe('a list and the widgets on its colour', () => {
  test('its first stock goes on the chart, and "Why it\'s here" is about that stock', async () => {
    open()
    await rowOf('w-r', 'NVDA')
    await waitFor(() => expect(sym()).toBe('NVDA'))
    expect(widget('w-y')).toHaveTextContent('NVDA')
  })
  test('a stock picked in the list moves both, and nothing is saved for it', async () => {
    open()
    fireEvent.click(await rowOf('w-r', 'AMD'))
    await waitFor(() => expect(sym()).toBe('AMD'))
    expect(widget('w-y')).toHaveTextContent('AMD Inc')
    await settle(700)
    expect(prefPosts(WORKSPACE_PREF)).toEqual([])
  })
  test('a stock typed on the chart that the list does not hold is never explained as another one', async () => {
    open()
    await rowOf('w-r', 'NVDA')
    await waitFor(() => expect(sym()).toBe('NVDA'))
    fireEvent.click(screen.getByText('type TSLA on A'))
    await waitFor(() => expect(widget('w-y')).toHaveTextContent(`TSLA is not in ${ONE.name}.`))
    fireEvent.click(inWidget('w-y').getByRole('button', { name: 'Back to NVDA' }))
    await waitFor(() => expect(sym()).toBe('NVDA'))
  })
  test('two lists on one colour: the first leads, until the member picks in the other', async () => {
    net.prefs = board([W('w-1', RESULTS, 0, 0, 6, 20, 'A', keep(ONE)), W('w-a', 'chart', 6, 0, 12, 12), W('w-y', WHY, 6, 12, 12, 8), W('w-2', RESULTS, 18, 0, 6, 20, 'A', keep(TWO))])
    open()
    await rowOf('w-1', 'NVDA'); const other = await rowOf('w-2', 'MU')
    await settle(50)
    expect(sym()).toBe('NVDA')
    fireEvent.click(other)
    await waitFor(() => expect(sym()).toBe('MU'))
    expect(widget('w-y')).toHaveTextContent('MU Inc') // and the reasons are that list's now
  })
  test('a stock typed where no list leads is there again after a reload', async () => {
    net.prefs = board([W('w-r', RESULTS, 0, 0, 8, 20, 'A', keep(ONE)), W('w-b', 'chart', 8, 0, 8, 20, 'B'), W('w-n', 'chart', 16, 0, 8, 20, 'N')])
    const first = open()
    await rowOf('w-r', 'NVDA')
    fireEvent.click(screen.getByText('type TSLA on B'))
    fireEvent.click(screen.getByText('type TSLA on N:w-n'))
    await waitFor(() => expect(prefPosts(WORKSPACE_PREF).at(-1)?.settings.symbols).toEqual({ B: 'TSLA', 'N:w-n': 'TSLA' }), { timeout: 3000 })
    first.unmount()
    open()
    await waitFor(() => expect([screen.getByTestId('chart-B').dataset.sym, screen.getByTestId('chart-N:w-n').dataset.sym]).toEqual(['TSLA', 'TSLA']))
  })
  test('another colour is left alone', async () => {
    net.prefs = board([W('w-1', RESULTS, 0, 0, 6, 20, 'A', keep(ONE)), W('w-a', 'chart', 6, 0, 6, 20), W('w-2', RESULTS, 12, 0, 6, 20, 'B', keep(TWO)), W('w-b', 'chart', 18, 0, 6, 20, 'B')])
    open()
    fireEvent.click(await rowOf('w-2', 'TSLA'))
    await waitFor(() => expect([sym('A'), sym('B')]).toEqual(['NVDA', 'TSLA']))
    expect(batches).toEqual([2]) // and the two screens were one request
  })
})

describe('the board', () => {
  test('two bare lists open on two different pinned screens', async () => {
    net.prefs = board([W('w-1', RESULTS, 0, 0, 12, 20), W('w-2', RESULTS, 12, 0, 12, 20, 'A', { nth: 1 })])
    open()
    await rowOf('w-1', 'NVDA')
    await rowOf('w-2', 'MU')
  })
  test('closing a widget moves nothing else, and Undo brings it back where it was', async () => {
    open()
    await rowOf('w-r', 'NVDA')
    const was = boxes()
    fireEvent.click(inWidget('w-y').getByRole('button', { name: 'Close widget' }))
    expect(boxes()).toEqual(was.filter(b => !b.startsWith('w-y ')))
    fireEvent.click(document.querySelector('[data-guide="screener.layouts"]'))
    fireEvent.click(within(document.querySelector('[data-bar-menu]')).getByText(/^Undo/))
    expect(boxes().sort()).toEqual(was.sort())
    await saved()
  })
  test('a widget is added from the menu, and saved', async () => {
    net.prefs = board([W('w-r', RESULTS, 0, 0, 10, 20, 'A', keep(ONE))])
    open()
    await rowOf('w-r', 'NVDA')
    fireEvent.click(document.querySelector('[data-guide="screener.addWidget"]'))
    fireEvent.click(document.querySelector(`[data-add-widget="${SCREENS}"]`))
    await waitFor(() => expect(document.querySelectorAll(`[data-widget-id][data-widget-type="${SCREENS}"]`)).toHaveLength(1))
    expect((await saved()).map(w => w.type)).toEqual([RESULTS, SCREENS])
  })
  // The chart here is the member's own Charts chart (owner 2026-12-19).
  const MAIN = { preset: 'custom', background: 'mine' }
  const onCharts = () => { net.prefs = { ...net.prefs, charts_workspace_layout: JSON.stringify({ widgets: [{ id: 'c1', type: 'chart', x: 0, y: 0, w: 24, h: 20, color: 'A', opts: { settings: MAIN } }] }) } }
  const chartsWrites = () => fetch.mock.calls.filter(([u, o]) => String(u).startsWith('/api/auth/preferences') && o?.method === 'POST').map(([, o]) => JSON.parse(o.body)).filter(b => /^chart/.test(b.key))
  test('the chart is drawn as on Charts and keeps only its own timeframe here', async () => {
    onCharts(); open()
    await rowOf('w-r', 'NVDA')
    expect(screen.getByTestId('bg-A')).toHaveTextContent('mine')
    fireEvent.click(screen.getByText('weekly A'))
    expect((await saved()).find(w => w.id === 'w-c').opts).toEqual({ tf: 'W' })
    expect(chartsWrites()).toEqual([])
  })
  test('changing its settings changes the chart on Charts', async () => {
    onCharts(); open()
    await rowOf('w-r', 'NVDA')
    fireEvent.click(screen.getByText('recolour A'))
    await waitFor(() => expect(chartsWrites().map(b => [b.key, JSON.stringify(b.value).includes('edited')])).toEqual([['charts_workspace_layout', true]]), { timeout: 3000 })
  })
  test("the gear opens the widget's page in Widget settings, and a change there is this widget's", async () => {
    open()
    await rowOf('w-r', 'NVDA')
    expect(widget('w-r').querySelector('[data-testid="results-w-r"]').style.background).toBeTruthy() // it wears the chart
    fireEvent.click(inWidget('w-r').getByRole('button', { name: 'Results settings' }))
    const slot = await screen.findByTestId('widget-settings-slot', {}, { timeout: 5000 })
    fireEvent.click(await within(slot).findByText('Company logos', {}, { timeout: 5000 }))
    await waitFor(() => expect(savedWidgets().find(w => w.id === 'w-r').opts.logos).toBe(true), { timeout: 3000 })
    const kept = savedWidgets().find(w => w.id === 'w-r').opts
    expect(kept.settings).toBeUndefined()
    expect(kept.ownLook).toBeUndefined()
    expect(kept.screen.id).toBe(ONE.id)
  })
  test('a widget that others must give up room for is shown before it is placed, and Cancel leaves the board alone', async () => {
    open()
    await rowOf('w-r', 'NVDA')
    const add = () => { fireEvent.click(screen.getByRole('button', { name: 'Add widget' })); fireEvent.click(document.querySelector(`[data-add-widget="${SCREENS}"]`)) }
    add()
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    expect(document.querySelectorAll('[data-widget-id]')).toHaveLength(3)
    add()
    await screen.findByRole('button', { name: 'Place' })
    expect(document.querySelectorAll('[data-widget-id]')).toHaveLength(3)
    fireEvent.keyDown(window, { key: 'Enter' })
    await waitFor(() => expect(document.querySelectorAll('[data-widget-id]')).toHaveLength(4))
    expect((await saved()).map(w => w.type)).toContain(SCREENS)
    expect(screen.queryByRole('button', { name: 'Place' })).toBeNull()
  })
  test('a pop-up the browser blocks leaves the widget on the board', async () => {
    const was = window.open
    window.open = vi.fn(() => null)
    open()
    await rowOf('w-r', 'NVDA')
    await act(async () => { fireEvent.click(inWidget('w-y').getByRole('button', { name: 'Pop out widget' })) })
    expect(window.open).toHaveBeenCalled()
    await waitFor(() => expect(widget('w-y')).not.toBeNull())
    expect(screen.getByText(/Your browser blocked the pop-out window/)).toBeInTheDocument()
    window.open = was
  })
  test('"All charts" gives the theme to the Charts chart and to a chart in a tab here', async () => {
    net.prefs = board([W('w-c', 'chart', 0, 0, 12, 20, 'A', { chartTabs: [{ id: 't1', sym: 'QQQ', settings: { background: 'tab' } }] }), W('w-r', RESULTS, 12, 0, 12, 20, 'A', keep(ONE))])
    onCharts(); open()
    await rowOf('w-r', 'NVDA')
    fireEvent.click(screen.getByText('graphite everywhere A'))
    await waitFor(() => expect(chartsWrites().at(-1)?.key).toBe('charts_workspace_layout'), { timeout: 3000 })
    const look = JSON.parse(chartsWrites().at(-1).value).widgets[0].opts.settings.background
    expect(look).not.toBe('mine')
    expect((await saved())[0].opts.chartTabs[0].settings.background).toBe(look)
    expect(savedWidgets()[0].opts.settings).toBeUndefined()
  })
  test('a list drawn again, on another board or in its settings, is there at once, on the stock it stood on', async () => {
    const two = { id: 'b-2', name: 'Other', preset: null, changed: true, widgets: [W('w-c2', 'chart', 0, 0, 14, 20), W('w-r2', RESULTS, 14, 0, 10, 20, 'A', keep(TWO))] }
    const asked = []
    net.scan = body => { asked.push(JSON.stringify(body.filters)); return LISTS[JSON.stringify(body.filters)] }
    net.prefs = board(SIDE, { boards: [{ id: 'b-1', name: 'Mine', preset: null, changed: true, widgets: SIDE }, two] })
    open()
    fireEvent.click(await rowOf('w-r', 'AMD'))
    expect(sym()).toBe('AMD')
    fireEvent.click(screen.getByRole('tab', { name: 'Other' }))
    await rowOf('w-r2', 'MU')
    await waitFor(() => expect(sym()).toBe('MU'))
    const before = asked.length
    fireEvent.click(screen.getByRole('tab', { name: 'Mine' }))
    expect(inWidget('w-r').getByTestId('focus-row-AMD')).toHaveAttribute('aria-selected', 'true') // no wait: nothing is asked for it
    expect(sym()).toBe('AMD')
    await settle(60)
    expect(asked.length).toBe(before)
    fireEvent.click(inWidget('w-r').getByRole('button', { name: 'Results settings' }))
    const copy = within(await screen.findByRole('dialog')).getByTestId('focus-row-AMD')
    expect(copy).toHaveAttribute('aria-selected', 'true')
  })
  test('a list can be shown as charts; pressing one puts its stock on the colour', async () => {
    open()
    await rowOf('w-r', 'NVDA')
    fireEvent.click(inWidget('w-r').getByRole('button', { name: 'More for this list' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Charts' }))
    const cell = await inWidget('w-r').findByTestId('cell-AMD')
    expect(inWidget('w-r').queryByTestId('focus-row-AMD')).toBeNull()
    fireEvent.pointerDown(cell)
    await waitFor(() => expect(sym()).toBe('AMD'))
    expect((await saved()).find(w => w.id === 'w-r').opts.rows).toBe('charts')
    // Its settings draw a copy of it, which must not claim the keys the list has.
    fireEvent.click(inWidget('w-r').getByRole('button', { name: 'Results settings' }))
    expect(await within(await screen.findByRole('dialog')).findByTestId('cell-AMD')).toBeInTheDocument()
  })
  test('a new board asks for its name in its tab, and the Layouts menu renames there too', async () => {
    open()
    await rowOf('w-r', 'NVDA')
    fireEvent.click(screen.getByRole('button', { name: 'New board' }))
    const type = (text, key = 'Enter') => { const box = screen.getByRole('textbox', { name: 'Board name' }); fireEvent.change(box, { target: { value: text } }); fireEvent.keyDown(box, { key }) }
    type('Gappers')
    expect(screen.getAllByRole('tab').map(t => t.textContent)).toEqual(['Mine', 'Gappers'])
    fireEvent.click(screen.getByRole('button', { name: 'Layouts, Gappers' }))
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }))
    type('Movers')
    expect(screen.getByRole('tab', { name: 'Movers' })).toHaveAttribute('aria-selected', 'true')
  })
  test('a widget added from a chart joins the colour of the list in use', async () => {
    net.prefs = board([W('w-c', 'chart', 0, 0, 12, 10, 'B'), W('w-r', RESULTS, 0, 10, 12, 10, 'B', keep(ONE))])
    open()
    await rowOf('w-r', 'NVDA')
    fireEvent.click(screen.getByText('add beside B'))
    await waitFor(() => expect(document.querySelectorAll('[data-widget-id]')).toHaveLength(3))
    expect((await saved()).at(-1)).toMatchObject({ type: 'themes', color: 'B' })
  })
  test('a save that fails is said, and Retry sends it again', async () => {
    net.saveFails = true
    open()
    await rowOf('w-r', 'NVDA')
    fireEvent.click(screen.getByText('weekly A'))
    const retry = await screen.findByRole('button', { name: /Couldn.t save/ }, { timeout: 3000 })
    net.saveFails = false
    fireEvent.click(retry)
    await waitFor(() => expect(screen.queryByRole('button', { name: /Couldn.t save/ })).toBeNull(), { timeout: 3000 })
    expect(JSON.parse(net.prefs[WORKSPACE_PREF]).boards[0].widgets.find(w => w.id === 'w-c').opts).toEqual({ tf: 'W' })
  })
  test('on a merged board nothing can be dragged, and it says how to undo that', async () => {
    net.prefs = board(SIDE, { settings: { merged: true } })
    open()
    await rowOf('w-r', 'NVDA')
    expect(document.querySelectorAll('.react-draggable').length).toBe(0)
    expect(screen.getByRole('button', { name: 'Unmerge Widgets' })).toHaveAttribute('aria-pressed', 'true')
  })
})

describe('a link', () => {
  const link = s => window.history.replaceState(null, '', `/screener?s=${encodeSpec(stateOfSpec(s.spec))}`)
  test('opens in the first list, and what the member kept is untouched', async () => {
    link(TWO)
    open()
    await rowOf('w-r', 'MU')
    await settle(700)
    expect(prefPosts(WORKSPACE_PREF)).toEqual([])
  })
  test('a shared screen opens in the first list once it has been read', async () => {
    window.history.replaceState(null, '', '/screener?screen=tok')
    let answer
    const plain = globalThis.fetch
    globalThis.fetch = vi.fn(async (u, o) => { if (!String(u).includes('tok')) return plain(u, o); await new Promise(r => { answer = r }); return { ok: true, status: 200, json: async () => ({ spec: TWO.spec }) } })
    open()
    await waitFor(() => { expect(answer).toBeTypeOf('function'); expect(widget('w-r')).not.toBeNull() })
    expect(inWidget('w-r').getByText('Loading results')).toBeInTheDocument()
    answer()
    await rowOf('w-r', 'MU')
  })
  test('a shared screen that is gone says so, and the list opens on its own screen', async () => {
    window.history.replaceState(null, '', '/screener?screen=tok')
    const plain = globalThis.fetch
    globalThis.fetch = vi.fn(async (u, o) => (String(u).includes('tok') ? { ok: false, status: 404, json: async () => ({}) } : plain(u, o)))
    open()
    await rowOf('w-r', 'NVDA')
    expect(screen.getByText(/That shared screen could not be opened/)).toBeInTheDocument()
    expect(window.location.search).toBe('')
  })
  test('is kept, and leaves the address, once the member changes something in it', async () => {
    link(TWO)
    open()
    await rowOf('w-r', 'MU')
    fireEvent.click(inWidget('w-r').getByRole('button', { name: /Change screen/ }))
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^Open ${ONE.name}`) }))
    await rowOf('w-r', 'NVDA')
    expect((await saved()).find(w => w.id === 'w-r').opts.screen.name).toBe(ONE.name)
    expect(window.location.search).toBe('')
  })
})

describe('the settings window', () => {
  test('draws a second copy of a widget that says and moves nothing on the board', async () => {
    open()
    fireEvent.click(await rowOf('w-r', 'AMD'))
    await waitFor(() => expect(sym()).toBe('AMD'))
    fireEvent.click(screen.getByRole('button', { name: /Widget settings/ }))
    const win = await screen.findByRole('dialog', {}, { timeout: 8000 })
    await waitFor(() => expect(within(win).queryAllByTestId('focus-row-NVDA').length).toBeGreaterThan(0), { timeout: 5000 })
    await settle(100)
    expect(sym()).toBe('AMD')
    expect(widget('w-y')).toHaveTextContent('AMD Inc')
    fireEvent.click(within(win).getAllByTestId('focus-row-NVDA')[0])
    expect(sym()).toBe('AMD')
    fireEvent.keyDown(win, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(widget('w-y')).toHaveTextContent('AMD Inc') // the copy going did not take the list with it
  })
})

test('the scan builder is a door away and comes back to the same board', async () => {
  open()
  await rowOf('w-r', 'NVDA')
  fireEvent.click(document.querySelector('[data-guide="screener.tools"]'))
  fireEvent.click(screen.getByText('Scan builder'))
  expect(await screen.findByTestId('scan-builder')).toBeInTheDocument()
  expect(window.location.search).toContain('s=')
  fireEvent.click(screen.getByRole('button', { name: /Back to my boards/ }))
  await rowOf('w-r', 'NVDA')
  expect(window.location.search).toBe('')
})
