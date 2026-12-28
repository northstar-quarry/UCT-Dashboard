// The Screener as boards, whole: what its widgets do for each other. The network is the Screener page's own
// harness; the chart is a stand-in that shows the stock its colour is on, because this is about the wiring.
import { act, fireEvent, screen, render, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../../charts/widgets/ChartWidget', async () => {
  const { useWorkspace } = await import('../../../charts/WorkspaceContext')
  const { useEffect } = await import('react')
  return { default: function Chart({ color, opts, onOptsChange }) {
    const { groupSyms, setGroupSym, floatNewWidget, applyThemeToAllCharts, replayCutoff, stepReplayTo, replayArmPick, onReplayCutoffPicked, onReplayPickCancel, periodSortMode, onPeriodSelected, onPeriodCancel, startMarker, startMarkerStyle, exitReplay, canOpenCompare, chartApiById } = useWorkspace()
    useEffect(() => { const all = chartApiById.current; all.set(color, { getComparison: () => compared.now, setComparison: next => { compared.now = next } }); return () => { all.delete(color) } }, [chartApiById, color])
    return (
      <div data-testid={`chart-${color}`} data-sym={groupSyms[color] || ''} data-cut={replayCutoff || ''} data-tf={opts?.tf || ''} data-mark={startMarker ? `${startMarkerStyle} ${startMarker}` : ''} data-compare={String(canOpenCompare)}>
        {periodSortMode && <><button onClick={() => onPeriodSelected('NVDA', 20261120, 20261204, 4.2)}>these days {color}</button><button onClick={onPeriodCancel}>no days {color}</button></>}
        <button onClick={exitReplay}>exit replay {color}</button>
        <button onClick={() => stepReplayTo('2026-12-02')}>next candle {color}</button>
        {replayArmPick && <><button onClick={() => onReplayCutoffPicked('2026-10-05')}>this day {color}</button><button onClick={onReplayPickCancel}>no day {color}</button></>}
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
// Charts' own list, as a past day draws it: its stocks, and what it was handed.
vi.mock('../../../Watchlists', async () => {
  const { useChartsSym } = await import('../../../charts/ChartsSymContext')
  const { useUctControlsSlot } = await import('../../../charts/uctHeaderSlot')
  return { default: function Table(p) {
    const { setSym } = useChartsSym(), slot = useUctControlsSlot()
    pastTable.now = { ...p, answers: () => p.activeRef.current == null || p.activeRef.current === p.widgetKey, inFrame: !!slot && document.contains(slot) }
    return <div>{p.pickSubHeader}{p.scanSymbols.map(t => <button key={t} type="button" data-testid={`past-${t}`} onClick={() => setSym(t)}>{t}</button>)}</div>
  } }
})
vi.mock('../../../charts/CompareRotation', () => ({ default: () => <div data-testid="rotation-map" /> }))
vi.mock('../../shell/ScannerShell', () => ({ default: () => <div data-testid="scan-builder" /> }))
vi.mock('../../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../../../../hooks/useNeighborWarm', () => ({ useNeighborWarm: () => {} }))
vi.mock('../../../../utils/prefetchBars', () => ({ prefetchBars: () => {}, prefetchBarsToIDB: () => {}, warmMemFromIDB: () => {}, prewarmVisibleList: () => {}, prefetchListDeep: () => {} }))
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
import { SCREENER_BOARD_CHUNKS, preloadLazyChunks } from '../../../../testing/lazyChunks'

preloadLazyChunks(...SCREENER_BOARD_CHUNKS)

const pastTable = { now: null }
const compared = { now: [] }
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
const savedWidgets = () => prefPosts(WORKSPACE_PREF).at(-1)?.boards[0].widgets || []
// `has`: what the save must hold, for a test that may have saved something before (a slow machine takes over half a second between two presses).
const saved = async (has = () => true) => { await waitFor(() => expect(prefPosts(WORKSPACE_PREF).length > 0 && has(savedWidgets())).toBeTruthy(), { timeout: 3000 }); return savedWidgets() }
const settle = ms => act(() => new Promise(r => setTimeout(r, ms)))

describe('a list and the widgets on its colour', () => {
  test('its first stock goes on the chart, and "Why it\'s here" is about that stock', async () => {
    open()
    await rowOf('w-r', 'NVDA')
    await waitFor(() => expect(sym()).toBe('NVDA'))
    expect(widget('w-y')).toHaveTextContent('NVDA')
  })
  test('no reason is worded before its filter has a name, and none by the filter\'s key', async () => {
    const plain = globalThis.fetch
    let names
    const held = new Promise(r => { names = r })
    globalThis.fetch = vi.fn(async (u, o) => { if (String(u).startsWith('/api/screener/meta')) await held; return plain(u, o) })
    open()
    await rowOf('w-r', 'NVDA')
    await waitFor(() => expect(widget('w-y')).toHaveTextContent('Loading the reasons'))
    expect(widget('w-y').textContent).not.toMatch(/rs_rank|security_type|≥/)
    await act(async () => { names() })
    await waitFor(() => expect(widget('w-y')).not.toHaveTextContent('Loading the reasons'))
    expect(widget('w-y')).toHaveTextContent(/RS rank/i)
  })
  test.each(['list', 'Filters drawer'])('names that cannot be loaded leave the page\'s own words, and a way to ask again: the %s', async where => {
    const plain = globalThis.fetch
    let down = true
    globalThis.fetch = vi.fn(async (u, o) => (down && String(u).startsWith('/api/screener/meta') ? { ok: false, status: 503, json: async () => ({}) } : plain(u, o)))
    open()
    await rowOf('w-r', 'NVDA')
    expect(await inWidget('w-r').findByRole('alert')).toHaveTextContent("Filters couldn't be loaded.")
    expect(widget('w-y').textContent).not.toMatch(/Loading|rs_rank|security_type/)
    expect(widget('w-y')).toHaveTextContent('RS ≥ 85') // as the column's own heading says it
    let said = inWidget('w-r')
    if (where !== 'list') {
      fireEvent.click(said.getByRole('button', { name: /Filters/ }))
      said = within(await screen.findByRole('dialog', { name: 'Filters' }))
      expect(said.getByRole('alert')).toHaveTextContent("Filters couldn't be loaded.")
    }
    down = false
    fireEvent.click(said.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(said.queryByRole('alert')).toBeNull())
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
    await waitFor(() => expect(widget('w-y')).toHaveTextContent(`TSLA is not among the stocks ${ONE.name} is showing.`))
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
    await waitFor(() => expect(savedWidgets().find(w => w.id === 'w-r').opts.logos).toBe(false), { timeout: 3000 })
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
  test('Widget settings, Board: a UCT theme goes on every widget, one with colours of its own too, and on the chart', async () => {
    const own = { ...keep(ONE), ownLook: true, settings: { bg: '#334455', textColor: '#ff0000', fontSize: 13 } }
    net.prefs = board([W('w-c', 'chart', 0, 0, 12, 20), W('w-r', RESULTS, 12, 0, 12, 10, 'A', own), W('w-y', WHY, 12, 10, 12, 10)])
    onCharts(); open()
    await rowOf('w-r', 'NVDA')
    fireEvent.click(screen.getByRole('button', { name: 'Widget settings' }))
    fireEvent.click(await screen.findByRole('button', { name: /Colors for every widget/ }, { timeout: 5000 }))
    fireEvent.click(await screen.findByText(/^A UCT theme/))
    fireEvent.click(await screen.findByTitle(/^Apply .Graphite. to all widgets/, {}, { timeout: 5000 }))
    await waitFor(() => expect(JSON.parse(net.prefs[WORKSPACE_PREF]).settings).toMatchObject({ match: false, theme: { id: 'graphite' } }), { timeout: 3000 })
    await waitFor(() => expect(chartsWrites().at(-1)?.key).toBe('charts_workspace_layout'), { timeout: 3000 })
    expect(JSON.parse(chartsWrites().at(-1).value).widgets[0].opts.settings.background).not.toBe('mine')
    const list = savedWidgets().find(w => w.id === 'w-r').opts
    expect([list.ownLook, list.settings]).toEqual([undefined, { fontSize: 13 }])
    const wears = widget('w-r').querySelector('[data-testid="results-w-r"]').style.background
    expect(wears).toBeTruthy()
    expect(wears).not.toBe('rgb(51, 68, 85)')
    expect(screen.getByTestId('bg-A')).not.toHaveTextContent('mine')
  })
  test('a stock clicked the moment the list is drawn stays the one on the chart', async () => {
    net.prefs = board(SIDE)
    // The click lands between the rows being drawn and what the list does after that, as a fast hand's can.
    const clicked = new Promise(done => {
      const look = new MutationObserver(() => {
        const row = document.querySelector('[data-widget-id="w-r"] [data-testid="focus-row-AMD"]')
        if (row) { look.disconnect(); row.click(); done() }
      })
      look.observe(document.body, { childList: true, subtree: true })
    })
    open()
    await clicked
    await settle(60)
    expect(sym()).toBe('AMD')
    expect(inWidget('w-r').getByTestId('focus-row-AMD')).toHaveAttribute('aria-selected', 'true')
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
  test('is edge to edge when /charts is, until the member chooses here; /charts keeps its own', async () => {
    net.prefs = { ...board(SIDE), charts_merged: 'true' }
    open()
    await rowOf('w-r', 'NVDA')
    fireEvent.click(screen.getByRole('button', { name: 'Unmerge Widgets' }))
    expect(screen.getByRole('button', { name: 'Merge Widgets' })).toHaveAttribute('aria-pressed', 'false')
    await waitFor(() => expect(JSON.parse(net.prefs[WORKSPACE_PREF]).settings.merged).toBe(false), { timeout: 3000 })
    expect(net.prefs.charts_merged).toBe('true')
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
  test('on a board without a list gets one to open in, once', async () => {
    link(TWO)
    net.prefs = board([SIDE[0], W('w-y', WHY, 14, 0, 10, 8)])
    open()
    await screen.findByTestId('focus-row-MU')
    await settle(300)
    expect(document.querySelectorAll('[data-testid^="results-w"]')).toHaveLength(1)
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
  test.each([['the server failed', async () => ({ ok: false, status: 503, json: async () => ({}) })], ['the network failed', async () => { throw new TypeError('Failed to fetch') }]])('a shared screen that could not be read is not called removed, and its link stays for a reload: %s', async (_, answer) => {
    window.history.replaceState(null, '', '/screener?screen=tok')
    const plain = globalThis.fetch
    globalThis.fetch = vi.fn(async (u, o) => (String(u).includes('tok') ? answer() : plain(u, o)))
    open()
    await rowOf('w-r', 'NVDA')
    expect(screen.getByText('That shared screen could not be opened just now. Reload the page to try again.')).toBeInTheDocument()
    expect(screen.queryByText(/may have been removed/)).toBeNull()
    expect(window.location.search).toBe('?screen=tok')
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

test('Layouts opens the community\'s boards: using one makes a board of the member\'s, and sharing sends the one on show', async () => {
  const plain = globalThis.fetch, sent = []
  const items = [{ id: 'g1', name: 'Swing desk', author: 'Sam', uses: 2, status: 'approved', layout: { v: 2, for: 'wide', widgets: [{ type: RESULTS, x: 0, y: 0, w: 10, h: 20, color: 'A', opts: { nth: 1, rows: 'line' } }, { type: 'chart', x: 10, y: 0, w: 14, h: 20, color: 'A' }] } }]
  globalThis.fetch = vi.fn(async (u, o) => {
    if (!String(u).startsWith('/api/screener/layout-gallery')) return plain(u, o)
    if (o?.method === 'POST') sent.push(JSON.parse(o.body))
    return { ok: true, json: async () => ({ items, mine: [] }) }
  })
  open({}, { screenerLayoutGalleryEnabled: true })
  await rowOf('w-r', 'NVDA')
  const from = async (board, name) => { fireEvent.click(screen.getByRole('button', { name: `Layouts, ${board}` })); fireEvent.click(screen.getByRole('button', { name })); return within(await screen.findByRole('dialog', {}, { timeout: 5000 })) }
  fireEvent.click(await (await from('Mine', /^Community boards…/)).findByRole('button', { name: 'Use this board' }))
  expect(screen.getByRole('tab', { name: 'Swing desk' })).toHaveAttribute('aria-selected', 'true')
  await waitFor(() => expect(screen.getByTestId('focus-row-MU')).toBeInTheDocument()) // the second screen this member pinned
  await waitFor(() => expect(sym()).toBe('MU'))
  fireEvent.click(screen.getByRole('tab', { name: 'Mine' }))
  fireEvent.click((await from('Mine', 'Share this board…')).getByRole('button', { name: 'Share' }))
  await waitFor(() => expect(sent.find(s => s.name)).toEqual({ name: 'Mine', layout: { v: 2, for: 'wide', widgets: [
    { type: 'chart', color: 'A', x: 0, y: 0, w: 14, h: 20 }, { type: RESULTS, color: 'A', x: 14, y: 0, w: 10, h: 10 }, { type: WHY, color: 'A', x: 14, y: 10, w: 10, h: 10 }] } }))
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

describe('a list behind another tab', () => {
  const behind = front => [W('w-c', 'chart', 0, 0, 14, 20), { ...W('w-r', RESULTS, 14, 0, 10, 10, 'A', keep(ONE)), wtabs: [{ id: 't-1', type: SCREENS, color: 'B', opts: {} }], activeWtab: front }, W('w-y', WHY, 14, 10, 10, 10)]
  test('is still the list the widgets on its colour are about', async () => {
    net.prefs = board(behind(0))
    open()
    fireEvent.click(await rowOf('w-r', 'AMD'))
    await waitFor(() => expect(widget('w-y')).toHaveTextContent('AMD Inc'))
    fireEvent.click(inWidget('w-r').getByRole('tab', { name: /Screens/ }))
    await waitFor(() => expect(inWidget('w-r').queryByTestId('focus-row-AMD')?.closest('[style*="none"]') ?? 'gone').toBeTruthy())
    await settle(100)
    expect(widget('w-y')).toHaveTextContent('AMD Inc')
    expect(screen.queryByRole('button', { name: 'Add a Results widget' })).toBeNull()
    fireEvent.click(screen.getByText('type TSLA on A'))
    await waitFor(() => expect(widget('w-y')).toHaveTextContent(`TSLA is not the stock picked in ${ONE.name}, which is behind another tab.`))
  })
  test('one whose tab has not been opened yet is said to be there, and no second list is offered', async () => {
    net.prefs = board(behind(1))
    open()
    await waitFor(() => expect(widget('w-y')).toHaveTextContent('is in a tab that has not been opened yet'))
    expect(screen.queryByRole('button', { name: 'Add a Results widget' })).toBeNull()
  })
})

describe('a list on a past day', () => {
  let asked
  beforeEach(() => {
    asked = []; pastTable.now = null
    const plain = globalThis.fetch
    globalThis.fetch = vi.fn(async (u, o) => {
      if (String(u) === '/api/screener/asof/info') return { ok: true, json: async () => ({ earliest: '2006-01-03', latest: '2026-12-22', sessions: 9 }) }
      if (String(u) !== '/api/screener/asof') return plain(u, o)
      const body = JSON.parse(o.body); asked.push(body)
      const rows = [{ ticker: 'OLD1', price: 5 }, { ticker: 'OLD2', price: 6 }]
      return { ok: true, json: async () => ({ state: 'done', result: { requested: body.date, session: body.date, universe: 3000, total: 1234, entry: '2026-12-02', entry_rule: 'next_session_close', rows } }) }
    })
  })
  const past = { ...keep(ONE), asOf: '2026-12-01' }
  const onPast = (opts = past, more = []) => board([W('w-c', 'chart', 0, 0, 14, 20), W('w-r', RESULTS, 14, 0, 10, 10, 'A', opts), W('w-y', WHY, 14, 10, 10, 10), ...more])

  test('is picked on the list, asks for the same screen on that day, and is kept', async () => {
    open()
    await rowOf('w-r', 'NVDA')
    fireEvent.click(await inWidget('w-r').findByRole('button', { name: 'Check this scan on a past date' }))
    const at = screen.getByRole('textbox')
    fireEvent.change(at, { target: { value: '12/1/2026' } }); fireEvent.submit(at)
    await inWidget('w-r').findByTestId('past-OLD1')
    expect(asked).toEqual([{ date: '2026-12-01', spec: expect.objectContaining({ filters: ONE.spec.filters }) }])
    expect((await saved()).find(w => w.id === 'w-r').opts.asOf).toBe('2026-12-01')
    expect(pastTable.now.answers()).toBe(true) // the arrow keys are its own at once
  })
  test('has the whole count in its title, and nothing about today beside it', async () => {
    net.prefs = onPast()
    open()
    await waitFor(() => expect(widget('w-r')).not.toBeNull())
    await inWidget('w-r').findByTestId('past-OLD1')
    expect(await inWidget('w-r').findByRole('button', { name: new RegExp(`^${ONE.name}, 1,?234 matches`) })).toBeInTheDocument()
    expect(widget('w-y')).toHaveTextContent(`${ONE.name} is showing Dec 1, 2026.`)
    fireEvent.click(inWidget('w-r').getByRole('button', { name: 'More for this list' }))
    expect(screen.queryByRole('menuitem', { name: 'Export CSV' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Table' })).toBeNull()
    expect(pastTable.now.inFrame).toBe(false) // one title and one gear: the widget's
  })
  test("never puts today's first stock on the chart, and a stock picked in it goes there", async () => {
    net.prefs = onPast()
    open()
    fireEvent.click(await screen.findByTestId('past-OLD2'))
    await settle(80)
    expect(sym()).toBe('OLD2')
    fireEvent.click(inWidget('w-y').getByRole('button', { name: 'Back to today' }))
    await rowOf('w-r', 'NVDA')
    expect(sym()).toBe('OLD2')
    expect(widget('w-y')).toHaveTextContent(`OLD2 is not among the stocks ${ONE.name} is showing.`)
  })
  test("before a stock is picked the chart is not given one that is only on today's list", async () => {
    net.prefs = onPast()
    open()
    await screen.findByTestId('past-OLD1')
    await settle(120)
    expect(sym()).not.toBe('NVDA')
  })
  test('another screen opens on today', async () => {
    net.prefs = onPast()
    open()
    await screen.findByTestId('past-OLD1')
    fireEvent.click(inWidget('w-r').getByRole('button', { name: /Change screen/ }))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^Open ${TWO.name}`) }))
    await rowOf('w-r', 'MU')
    expect((await saved()).find(w => w.id === 'w-r').opts.asOf).toBeUndefined()
  })
  test("wears the widget's colours", async () => {
    net.prefs = onPast({ ...past, ownLook: true, settings: { bg: '#102030', upColor: '#00aa00', fontSize: 13 } })
    open()
    await screen.findByTestId('past-OLD1')
    expect(pastTable.now.settingsOverride).toMatchObject({ bg: '#102030', upColor: '#00aa00', tintUp: '#00aa0047', fontSize: 13, showLogos: true })
  })
  test("while today's list beside it has the keyboard, the arrow keys are not the past list's", async () => {
    net.prefs = onPast(past, [W('w-2', RESULTS, 0, 10, 8, 10, 'B', keep(TWO))])
    open()
    const beside = await rowOf('w-2', 'MU')
    await screen.findByTestId('past-OLD1')
    expect(pastTable.now.answers()).toBe(true)
    fireEvent.focus(beside)
    expect(pastTable.now.answers()).toBe(false)
  })
  test('Replay this day stops every chart there; the step bar moves them, and Tools says it is on and ends it', async () => {
    net.prefs = onPast(past, [W('w-c2', 'chart', 0, 10, 8, 10, 'B')])
    open()
    fireEvent.click(await screen.findByRole('button', { name: /Replay this day/ }))
    const cuts = () => ['A', 'B'].map(c => screen.getByTestId(`chart-${c}`).dataset.cut)
    expect(cuts()).toEqual(['2026-12-01', '2026-12-01'])
    fireEvent.click(screen.getByText('next candle A'))
    expect(cuts()).toEqual(['2026-12-02', '2026-12-02'])
    expect(screen.getByRole('button', { name: 'Replaying' })).toHaveAttribute('aria-pressed', 'true') // the list stays on its own day
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }))
    fireEvent.click(screen.getByRole('button', { name: /Replay Mode/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Exit replay' }))
    expect(cuts()).toEqual(['', ''])
  })
})

test('Replay Mode in Tools: a day and a timeframe for every chart, one in a tab too', async () => {
  const tabbed = { ...W('w-n', 'news', 0, 10, 14, 10), activeWtab: 0, wtabs: [{ id: 't-1', type: 'chart', name: 'Chart', opts: {} }] }
  net.prefs = board([W('w-c', 'chart', 0, 0, 14, 10), W('w-r', RESULTS, 14, 0, 10, 20, 'A', keep(ONE)), tabbed])
  open()
  await rowOf('w-r', 'NVDA')
  fireEvent.click(screen.getByRole('button', { name: 'Tools' }))
  fireEvent.click(screen.getByRole('button', { name: 'Replay Mode' }))
  fireEvent.change(screen.getByLabelText('Replay to'), { target: { value: '2026-11-02' } })
  fireEvent.change(screen.getByLabelText('Timeframe'), { target: { value: '30' } })
  fireEvent.click(screen.getByRole('button', { name: 'Start replay' }))
  expect(screen.queryByRole('dialog', { name: 'Replay Mode' })).toBeNull()
  for (const c of screen.getAllByTestId('chart-A')) expect([c.dataset.cut, c.dataset.tf]).toEqual(['2026-11-02', '30'])
  const kept = await saved()
  expect([kept.find(w => w.id === 'w-c').opts.tf, kept.find(w => w.id === 'w-n').wtabs[0].opts.tf]).toEqual(['30', '30'])
})

test('Replay Mode: the day can be picked on a chart, or not after all', async () => {
  open()
  await rowOf('w-r', 'NVDA')
  fireEvent.click(screen.getByRole('button', { name: 'Tools' }))
  fireEvent.click(screen.getByRole('button', { name: 'Replay Mode' }))
  const dialog = () => screen.queryByRole('dialog', { name: 'Replay Mode' })
  fireEvent.click(screen.getByRole('button', { name: /Pick on chart/ }))
  expect(dialog()).toBeNull() // out of the way of the chart
  fireEvent.click(screen.getByText('no day A'))
  expect([!!dialog(), screen.getByTestId('chart-A').dataset.cut]).toEqual([true, ''])
  fireEvent.click(screen.getByRole('button', { name: /Pick on chart/ }))
  fireEvent.click(screen.getByText('this day A'))
  expect(screen.getByTestId('chart-A').dataset.cut).toBe('2026-10-05')
  expect(screen.getByLabelText('Replay to')).toHaveValue('2026-10-05') // back in the dialog, for the timeframe
  expect(screen.queryByText('this day A')).toBeNull()
})

describe('a bare list whose screens come late', () => {
  const bare = () => { net.savedDelay = 3600; net.prefs = board([W('w-c', 'chart', 0, 0, 14, 20), W('w-r', RESULTS, 14, 0, 10, 20)]) }
  test('says it is loading until they come, and never lists every stock in between', async () => {
    const asked = [], scan = net.scan
    net.scan = body => { asked.push(JSON.stringify(body.filters)); return scan(body) }
    bare(); open()
    await waitFor(() => expect(widget('w-r')).toHaveTextContent('Loading screen'), { timeout: 3000 })
    await settle(3200)
    expect([asked, widget('w-r').textContent.includes('Loading screen')]).toEqual([[], true])
    await waitFor(() => expect(widget('w-r')).toHaveTextContent('NVDA'), { timeout: 4000 })
    expect(asked).not.toContain('[]')
  }, 12000)
  // Much later (12 s) it stops waiting. That wait is shortened here; everything else runs at its own pace.
  let quick = null
  afterEach(() => { quick?.mockRestore(); quick = null })
  const late = async () => {
    const plain = globalThis.setTimeout
    quick = vi.spyOn(globalThis, 'setTimeout').mockImplementation((fn, ms, ...more) => plain(fn, ms === 12000 ? 3000 : ms, ...more))
    bare(); open()
    await waitFor(() => expect(widget('w-r')).toHaveTextContent('IBM'), { timeout: 3500 }) // every stock, rather than nothing
  }
  test('opens on its screen when they come', async () => {
    await late()
    await waitFor(() => expect(widget('w-r')).toHaveTextContent('NVDA'), { timeout: 2000 })
  }, 9000)
  test('stays as it is once the member has touched it', async () => {
    await late()
    fireEvent.pointerDown(inWidget('w-r').getByTestId('focus-row-IBM'))
    await settle(1100)
    expect(widget('w-r')).toHaveTextContent('IBM')
    expect(widget('w-r')).not.toHaveTextContent('NVDA')
  }, 9000)
})

describe('where a widget sits', () => {
  const HALF = [W('w-c', 'chart', 0, 0, 10, 20), W('w-r', RESULTS, 10, 0, 7, 20, 'A', keep(ONE))]
  const settingsOf = async id => { fireEvent.click(inWidget(id).getByRole('button', { name: 'Results settings' })); return within(await screen.findByRole('region', { name: 'Place' })) }
  const pick = async (place, name) => { fireEvent.click(place.getByRole('button', { name: /Put in a tab of/ })); fireEvent.click(await screen.findByRole('option', { name })) }

  test('Duplicate puts another one like it on the board', async () => {
    net.prefs = board(HALF)
    open()
    await rowOf('w-r', 'NVDA')
    fireEvent.click((await settingsOf('w-r')).getByRole('button', { name: 'Duplicate' }))
    expect(screen.queryByRole('region', { name: 'Place' })).toBeNull() // the window is out of its way
    const list = await saved()
    const made = list.find(w => !['w-c', 'w-r'].includes(w.id))
    expect([made.type, made.opts]).toEqual([RESULTS, list.find(w => w.id === 'w-r').opts])
    await rowOf(made.id, 'NVDA')
  })
  test('on a full board the copy is shown first, by the name of its screen', async () => {
    open()
    await rowOf('w-r', 'NVDA')
    fireEvent.click((await settingsOf('w-r')).getByRole('button', { name: 'Duplicate' }))
    const place = await screen.findByRole('button', { name: 'Place' })
    expect(place.parentElement.parentElement).toHaveTextContent(ONE.name)
  })
  test("a list put in the chart's tabs keeps its stock, and comes out again with it", async () => {
    net.prefs = board(HALF)
    open()
    fireEvent.click(await rowOf('w-r', 'AMD'))
    await pick(await settingsOf('w-r'), 'Chart')
    expect(widget('w-r')).toBeNull()
    await waitFor(() => expect(inWidget('w-c').getByTestId('focus-row-AMD')).toHaveAttribute('aria-selected', 'true'))
    expect((await saved()).map(w => [w.id, w.wtabs?.map(t => t.type)])).toEqual([['w-c', [RESULTS]]])
    fireEvent.click(within(screen.getByRole('region', { name: 'Place' })).getByRole('button', { name: 'Take out of the tabs' }))
    await waitFor(() => expect(document.querySelectorAll('[data-widget-id]')).toHaveLength(2))
    const made = [...document.querySelectorAll('[data-widget-id]')].find(el => el.dataset.widgetId !== 'w-c').dataset.widgetId
    await waitFor(() => expect(inWidget(made).getByTestId('focus-row-AMD')).toHaveAttribute('aria-selected', 'true'))
    expect(sym()).toBe('AMD')
  })
  test('the arrow keys move and resize it from its handle, say so, and move no list', async () => {
    net.prefs = board([W('w-r', RESULTS, 4, 0, 8, 12, 'A', keep(ONE)), W('w-c', 'chart', 14, 0, 10, 20)])
    open()
    await rowOf('w-r', 'NVDA')
    const heard = vi.fn(); window.addEventListener('keydown', heard)
    const handle = inWidget('w-r').getByRole('button', { name: 'Move or resize Results' })
    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    expect(screen.getByTestId('board-said')).toHaveTextContent('Results moved right.')
    fireEvent.keyDown(handle, { key: 'ArrowDown', shiftKey: true })
    expect(screen.getByTestId('board-said')).toHaveTextContent('Results is taller.')
    fireEvent.keyDown(inWidget('w-c').getByRole('button', { name: 'Move or resize Chart' }), { key: 'ArrowDown' })
    expect(screen.getByTestId('board-said')).toHaveTextContent('Chart cannot move that way.')
    window.removeEventListener('keydown', heard)
    expect(heard).not.toHaveBeenCalled()
    const w = (await saved()).find(q => q.id === 'w-r')
    expect([w.x, w.y, w.w, w.h]).toEqual([5, 0, 8, 13])
  })
  test('a merged board is locked: no handle', async () => {
    net.prefs = board(HALF, { settings: { merged: true } })
    open()
    await rowOf('w-r', 'NVDA')
    expect(screen.queryByRole('button', { name: /Move or resize/ })).toBeNull()
  })
})

test('a place shown for a new widget goes when the boxes it was made for change', async () => {
  net.prefs = board([W('w-c', 'chart', 0, 0, 14, 20), W('w-r', RESULTS, 14, 0, 10, 20, 'A', keep(ONE))])
  open()
  await rowOf('w-r', 'NVDA')
  const add = async () => { fireEvent.click(document.querySelector('[data-guide="screener.addWidget"]')); fireEvent.click(document.querySelector('[data-add-widget="screenWhy"]')) }
  await add()
  const place = () => screen.queryByRole('button', { name: /^Place/ })
  await waitFor(() => expect(place()).not.toBeNull())
  fireEvent.click(inWidget('w-r').getByRole('button', { name: /^(Close|Remove)/ }))
  await waitFor(() => expect(widget('w-r')).toBeNull())
  expect(place()).toBeNull()
})

describe('with a widget in a window of its own', () => {
  const real = window.open
  let shut, child
  beforeEach(() => {
    shut = vi.fn(); child = document.implementation.createHTMLDocument('')
    window.open = vi.fn(() => ({ document: child, closed: false, close: shut, focus: () => {}, addEventListener: () => {}, removeEventListener: () => {},
      getComputedStyle: () => ({ getPropertyValue: () => '' }), matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }), ResizeObserver: undefined, innerWidth: 900, innerHeight: 700, requestAnimationFrame: f => setTimeout(f, 0), cancelAnimationFrame: () => {} }))
  })
  afterEach(() => { window.open = real })
  const popOut = async id => { fireEvent.click(inWidget(id).getByRole('button', { name: /own window|pop/i })); await waitFor(() => expect(widget(id)).toBeNull()) }

  test('the others can still be resized, and it keeps its place', async () => {
    net.prefs = board([W('w-c', 'chart', 0, 0, 14, 10), W('w-r', RESULTS, 14, 0, 10, 10, 'A', keep(ONE)), W('w-y', WHY, 14, 10, 10, 10)])
    open()
    await rowOf('w-r', 'NVDA')
    await popOut('w-y')
    fireEvent.keyDown(inWidget('w-c').getByRole('button', { name: 'Move or resize Chart' }), { key: 'ArrowDown', shiftKey: true })
    expect(screen.getByTestId('board-said')).toHaveTextContent('Chart is taller.')
    const kept = await saved(l => l.find(w => w.id === 'w-c').h === 11)
    expect(kept.map(w => [w.id, w.x, w.y, w.w, w.h])).toEqual([['w-c', 0, 0, 14, 11], ['w-r', 14, 0, 10, 10], ['w-y', 14, 10, 10, 10]])
  })
  test('the window stays open while the scan builder is', async () => {
    net.prefs = board(SIDE)
    open()
    await rowOf('w-r', 'NVDA')
    await popOut('w-y')
    fireEvent.click(document.querySelector('[data-guide="screener.tools"]'))
    fireEvent.click(screen.getByText('Scan builder'))
    expect(await screen.findByTestId('scan-builder')).toBeInTheDocument()
    expect(widget('w-r')).toBeNull()
    await settle(50)
    expect([shut.mock.calls.length, window.open.mock.calls.length, child.body.textContent.includes('NVDA Inc')]).toEqual([0, 1, true])
  })
  test('a board whose every widget is in one says so, and not that it is empty', async () => {
    net.prefs = board([W('w-r', RESULTS, 0, 0, 10, 10, 'A', keep(ONE))])
    open()
    await rowOf('w-r', 'NVDA')
    await popOut('w-r')
    expect(screen.getByTestId('all-away')).toHaveTextContent('The widget here is in a window of its own')
    expect(screen.queryByTestId('empty-board')).toBeNull()
  })
})

test('a link to a saved screen that is gone says so', async () => {
  net.prefs = board(SIDE)
  window.history.replaceState(null, '', '/screener?savedScreen=404')
  open({}, {})
  await rowOf('w-r', 'NVDA')
  expect(await screen.findByText('That saved screen could not be opened. It may have been deleted.')).toBeInTheDocument()
})

test('a widget with every tab it can have is not offered another', async () => {
  const tabs = n => Array.from({ length: n }, (_, i) => ({ id: `t-${i}`, type: SCREENS, color: 'A' }))
  const at = n => board([{ ...W('w-c', 'chart', 0, 0, 14, 20), wtabs: tabs(n), activeWtab: 0 }, W('w-r', RESULTS, 14, 0, 10, 20, 'A', keep(ONE))])
  const more = () => inWidget('w-c').queryByRole('button', { name: /Add (a )?tab/i })
  net.prefs = at(11)
  const { unmount } = open()
  await rowOf('w-r', 'NVDA')
  expect(more()).not.toBeNull()
  unmount(); __resetRevisionStateForTests(); net.prefs = at(12)
  open()
  await rowOf('w-r', 'NVDA')
  expect(more()).toBeNull()
  fireEvent.click(inWidget('w-r').getByRole('button', { name: 'Results settings' }))
  expect(within(await screen.findByRole('region', { name: 'Place' })).queryByRole('button', { name: /Put in a tab of/ })).toBeNull()
})

describe('widgets that were in windows of their own when the page was reloaded', () => {
  let opened
  const real = window.open
  beforeEach(() => { opened = []; window.open = vi.fn(() => { opened.push(1); return null }) })
  afterEach(() => { window.open = real })
  const offer = () => screen.findByRole('button', { name: 'Open again' })

  test('are named, and opened again on a press', async () => {
    net.prefs = board(SIDE, { settings: { windows: ['w-r', 'w-y', 'w-gone'] } })
    open()
    expect((await offer()).parentElement).toHaveTextContent('2 widgets were in windows of their own.')
    await rowOf('w-r', 'NVDA') // until then they are on the board
    fireEvent.click(await offer())
    await waitFor(() => expect(opened).toHaveLength(2))
  })
  test('can stay on the board, for good', async () => {
    net.prefs = board(SIDE, { settings: { windows: ['w-c'] } })
    open()
    expect((await offer()).parentElement).toHaveTextContent('Chart was in a window of its own.')
    fireEvent.click(screen.getByRole('button', { name: 'Keep here' }))
    expect(screen.queryByRole('button', { name: 'Open again' })).toBeNull()
    await waitFor(() => expect(prefPosts(WORKSPACE_PREF).at(-1)?.settings.windows).toBeUndefined())
    await saved()
    expect(prefPosts(WORKSPACE_PREF).at(-1).settings).toEqual({})
  })
  test('a window that is opened is kept for the next time, and one that is closed is not', async () => {
    window.open = real
    const child = document.implementation.createHTMLDocument('')
    const listeners = {}
    window.open = vi.fn(() => ({ document: child, closed: false, close: () => {}, focus: () => {}, addEventListener: (k, f) => { listeners[k] = f }, removeEventListener: () => {},
      getComputedStyle: () => ({ getPropertyValue: () => '' }), matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }), ResizeObserver: undefined, innerWidth: 900, innerHeight: 700, requestAnimationFrame: f => setTimeout(f, 0), cancelAnimationFrame: () => {} }))
    open()
    await rowOf('w-r', 'NVDA')
    fireEvent.click(inWidget('w-y').getByRole('button', { name: /own window|pop/i }))
    await waitFor(() => expect(prefPosts(WORKSPACE_PREF).at(-1)?.settings.windows).toEqual(['w-y']), { timeout: 3000 })
    expect(screen.queryByRole('button', { name: 'Open again' })).toBeNull() // nothing to offer: it is open
    act(() => listeners.beforeunload?.())
    await waitFor(() => expect(prefPosts(WORKSPACE_PREF).at(-1)?.settings.windows).toBeUndefined(), { timeout: 3000 })
    await waitFor(() => expect(widget('w-y')).not.toBeNull())
  })
})

describe('Custom-Period Sort and Compare Symbols, from Tools', () => {
  const tool = name => { fireEvent.click(screen.getByRole('button', { name: 'Tools' })); fireEvent.click(screen.getByRole('button', { name })) }
  const asked = []
  beforeEach(() => {
    asked.length = 0; compared.now = []; pastTable.now = null
    const plain = globalThis.fetch
    globalThis.fetch = vi.fn(async (u, o) => {
      if (!String(u).startsWith('/api/scans/period-change')) return plain(u, o)
      asked.push(String(u))
      return { ok: true, status: 200, json: async () => ({ status: 'ready', coverage: { evaluated: 5277, answered: 4932, dropped: 65, not_computable: 280 }, start: 20261120, end: 20261204, results: [{ sym: 'ZZZ', period_change: 80 }, { sym: 'AMD', period_change: 12 }] }) }
    })
  })
  const TWO_LISTS = [...SIDE.slice(0, 2), W('w-2', RESULTS, 14, 10, 10, 10, 'B', keep(TWO))]
  const highlight = async () => { tool('Custom-Period Sort'); fireEvent.click(screen.getByText('these days A')); return within(await screen.findByRole('dialog', { name: 'Custom-Period Sort' })) }
  const ranked = () => waitFor(() => expect(pastTable.now?.scanSymbols.length).toBeGreaterThan(0))

  test('days highlighted on a chart rank the market; a stock pressed there goes on the chart; docked, it is a widget with those days', async () => {
    open()
    await rowOf('w-r', 'NVDA')
    const dialog = await highlight()
    expect(screen.queryByText('these days A')).toBeNull() // one stretch, and the chart is itself again
    fireEvent.click(dialog.getByRole('button', { name: 'Sort' }))
    await ranked()
    expect(asked[0]).toBe('/api/scans/period-change?start=20261120&end=20261204')
    expect([pastTable.now.scanSymbols, pastTable.now.scanCriteria[0]]).toEqual([['ZZZ', 'AMD'], 'Every US Common Stock'])
    expect(render(pastTable.now.scanFooter).container).toHaveTextContent('5,277 evaluated')
    fireEvent.click(screen.getByTestId('past-ZZZ'))
    expect(sym()).toBe('ZZZ')
    fireEvent.click(screen.getByRole('button', { name: 'Dock' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Place' })) // this board is full: it asks first
    const list = await saved(l => l.some(w => w.type === 'periodsort')) // picking days put the chart on daily, which was saved too
    const made = list.find(w => w.type === 'periodsort')
    expect([made.x, made.y, made.h, list.find(w => w.id === 'w-c').x]).toEqual([0, 0, 20, made.w]) // beside the chart, as tall as it
    expect([made.color, made.opts.start, made.opts.end]).toEqual(['A', 20261120, 20261204])
    expect(screen.queryByRole('button', { name: 'Dock' })).toBeNull()
  })
  test('the ranking can be a tab of a widget, on the colour in use', async () => {
    net.prefs = board(TWO_LISTS)
    open()
    fireEvent.click(await rowOf('w-2', 'TSLA'))
    fireEvent.click((await highlight()).getByRole('button', { name: 'Sort' }))
    await ranked()
    fireEvent.click(screen.getByRole('button', { name: 'Add as tab' }))
    fireEvent.click(screen.getByRole('button', { name: TWO.name }))
    const list = await saved(l => l.some(w => w.wtabs))
    expect(list.find(w => w.id === 'w-2').wtabs.map(t => [t.type, t.color, t.opts.start])).toEqual([['periodsort', 'B', 20261120]])
  })
  test('one list is ranked by itself, all of it, and stays a window', async () => {
    net.prefs = board(TWO_LISTS)
    open()
    await rowOf('w-2', 'MU')
    const dialog = await highlight()
    fireEvent.change(dialog.getByLabelText('Sort'), { target: { value: 'list:w-r' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Sort' }))
    await ranked()
    expect(pastTable.now.scanSymbols).toEqual(['AMD']) // ZZZ is not on it
    expect(pastTable.now.pickName).toContain(ONE.name)
    expect(pastTable.now.scanCriteria[0]).toBe(`The stocks of ${ONE.name}`)
    const foot = render(pastTable.now.scanFooter)
    expect(foot.container).toHaveTextContent('1 of 2 stocks· the rest could not be ranked')
    expect(foot.container).not.toHaveTextContent('evaluated') // that receipt is the whole market's
    expect(screen.queryByRole('button', { name: 'Dock' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add as tab' })).toBeNull()
  })
  test('a list that cannot be read is not ranked, and it says so', async () => {
    open()
    await rowOf('w-r', 'NVDA')
    const dialog = await highlight()
    fireEvent.change(dialog.getByLabelText('Sort'), { target: { value: 'list:w-r' } })
    const plain = globalThis.fetch
    globalThis.fetch = vi.fn(async (u, o) => (String(u) === '/api/screener/scan' ? { ok: false, status: 500, json: async () => ({}) } : plain(u, o)))
    fireEvent.click(dialog.getByRole('button', { name: 'Sort' }))
    expect(await screen.findByText(/That list could not be read, so it was not ranked/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Dock' })).toBeNull()
  })
  test('it can stop the charts at the last day and mark the first; ending the replay takes both away', async () => {
    open()
    await rowOf('w-r', 'NVDA')
    const dialog = await highlight()
    fireEvent.click(dialog.getByRole('checkbox'))
    fireEvent.change(dialog.getByLabelText('Mark start'), { target: { value: 'candle' } })
    fireEvent.change(dialog.getByLabelText('Timeframe'), { target: { value: 'W' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Sort' }))
    const chart = () => { const d = screen.getByTestId('chart-A').dataset; return [d.cut, d.mark, d.tf] }
    expect(chart()).toEqual(['2026-12-04', 'candle 2026-11-20', 'W'])
    fireEvent.click(screen.getByText('exit replay A'))
    expect(chart()).toEqual(['', '', 'W'])
  })
  test('Tools again, or the chart, ends the highlighting; it and picking a replay day are never on together', async () => {
    open()
    await rowOf('w-r', 'NVDA')
    tool('Custom-Period Sort')
    expect(screen.getByText('these days A')).toBeInTheDocument()
    tool(/^Custom-Period Sort/)
    expect(screen.queryByText('these days A')).toBeNull()
    tool('Custom-Period Sort')
    fireEvent.click(screen.getByText('no days A'))
    expect(screen.queryByText('these days A')).toBeNull()
    tool('Replay Mode')
    fireEvent.click(screen.getByRole('button', { name: /Pick on chart/ }))
    expect(screen.getByText('this day A')).toBeInTheDocument()
    tool('Custom-Period Sort')
    expect(screen.queryByText('this day A')).toBeNull()
  })
  test('Compare Symbols puts a stock on the chart, and "Open the rotation map" on a chart opens it there', async () => {
    open()
    await rowOf('w-r', 'NVDA')
    tool('Compare Symbols')
    const box = await screen.findByLabelText('Add symbol')
    fireEvent.change(box, { target: { value: 'spy' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(compared.now.map(c => c.sym)).toEqual(['SPY'])
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('tab', { name: 'Overlay' })).toBeNull()
    expect(screen.getByTestId('chart-A').dataset.compare).toBe('true')
    act(() => { window.dispatchEvent(new CustomEvent('uct:compare-open', { detail: { tab: 'rotation', sym: 'NVDA', group: 'theme' } })) })
    expect(await screen.findByRole('tab', { name: 'Rotation', selected: true })).toBeInTheDocument()
  })
  test('with no chart on the board one is put there first', async () => {
    net.prefs = board([W('w-r', RESULTS, 0, 0, 8, 20, 'A', keep(ONE))])
    open()
    await rowOf('w-r', 'NVDA')
    expect(screen.queryByTestId('chart-A')).toBeNull()
    tool('Compare Symbols')
    expect(await screen.findByRole('tab', { name: 'Overlay' })).toBeInTheDocument()
    expect(screen.getByTestId('chart-A')).toBeInTheDocument()
  })
  test('with no room for a chart it says so and opens nothing', async () => {
    net.prefs = board(Array.from({ length: 16 }, (_, i) => W(`w-${i}`, 'news', (i % 4) * 6, Math.floor(i / 4) * 5, 6, 5)))
    open()
    await waitFor(() => expect(document.querySelectorAll('[data-widget-id]')).toHaveLength(16))
    tool('Compare Symbols')
    expect(screen.getByText(/There is no room left on this board/)).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: 'Overlay' })).toBeNull()
  })
})
