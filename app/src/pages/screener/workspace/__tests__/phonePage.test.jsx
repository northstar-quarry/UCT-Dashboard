// The Screener's boards on a phone, whole: one widget on show, the list in use kept behind it, a pressed stock over both.
// The server is the stand-in the other page tests use; the chart is one that shows which stock it was handed.
import { useEffect } from 'react'
import { cleanup, act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useNavigate } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
const hub = vi.hoisted(() => ({ args: null, eligible: false, move: null }))
vi.mock('../../../../hub/useHubActive', () => ({ useHubEligible: () => hub.eligible, default: () => hub.eligible }))
vi.mock('../../../../hub/sections/screenerSection', async () => {
  const { useState } = await import('react')
  return { default: function usePad(args) {
    const [index, setIndex] = useState(0)
    hub.args = args; hub.move = setIndex
    return { resultsRef: { current: null }, hubMount: <div data-testid="hub-mount" />, cursor: { index, scrubTo: d => setIndex(Math.round(d * (args.displayRows.length - 1))), itemProps: i => (i === index ? { 'data-hub-cursor': 'active' } : {}) } }
  } }
})
vi.mock('../../focus/ScreenerChartWidget', () => ({ default: p => <div data-testid="chart" data-sym={p.sym} data-phone={String(!!p.phone)} /> }))
vi.mock('../../../../components/StockChart', () => ({ default: () => null }))
vi.mock('../../../Watchlists', () => ({ default: () => null }))
vi.mock('../../shell/ScannerShell', () => ({ default: () => <div data-testid="scan-builder" /> }))
vi.mock('../../../../components/screener/MethodologyPanel', () => ({ default: () => <p>every column</p> }))
vi.mock('../../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../../../../hooks/useNeighborWarm', () => ({ useNeighborWarm: () => {} }))
vi.mock('../../../../utils/prefetchBars', () => ({ prefetchBars: () => {}, prefetchBarsToIDB: () => {}, warmMemFromIDB: () => {}, prewarmVisibleList: () => {}, prefetchListDeep: () => {}, prefetchGridWarm: () => {} }))
import PhoneWorkspace from '../phone/PhoneWorkspace'
import { AuthContext } from '../../../../context/AuthContext'
import { __resetRevisionStateForTests } from '../../../../hooks/usePreferences'
import { __resetCountCache } from '../../focus/useLazyCounts'
import { META, installFetch, net, pin, prefPosts, resetNet } from '../../focus/__tests__/rsHarness'
import { PLAIN_STARTERS } from '../../focus/__tests__/rsScreensFixture'
import { encodeSpec } from '../../shell/specUrl'
import { stateOfSpec } from '../../shell/useScreenSpec'
import { MAX_WIDGETS, WORKSPACE_PREF, WORKSPACE_PREF_PHONE } from '../boardModel'
import { COMPARE, DAYS, GROUPS, PLOT, RESULTS, SCREENS, SPREAD } from '../widgetTypes'
import { AgentContext } from '../../../../agent/agentApp'
import agentOnBoard from './agentOnBoard'
import { analyze, passes } from './fakeAnalyze'
import { SCREENER_BOARD_CHUNKS, preloadLazyChunks } from '../../../../testing/lazyChunks'

preloadLazyChunks(...SCREENER_BOARD_CHUNKS, 'scanStockSheet')

const [ONE, TWO] = PLAIN_STARTERS
const row = (ticker, price, sector, rs_rank) => ({ ticker, company: `${ticker} Inc`, price, sector, rs_rank, chg_pct_1d: 1, market_cap: price * 1e9 })
const LISTS = {
  [JSON.stringify(ONE.spec.filters)]: [row('NVDA', 100, 'Technology', 99), row('LLY', 90, 'Healthcare', 91), row('AMD', 80, 'Technology', 84)],
  [JSON.stringify(TWO.spec.filters)]: [row('MU', 70, 'Technology', 95), row('PFE', 20, 'Healthcare', 81)],
}
const field = (key, type, label) => ({ key, column: key, label, category: 'technical', type, presets: [{ label: 'Any' }] })
const W = (id, type, y, opts) => ({ id, type, x: 0, y, w: 24, h: 1, color: 'A', ...(opts ? { opts } : {}) })
const item = s => ({ id: s.id, name: s.name, kind: 'starter', spec: s.spec })
const keep = s => ({ spec: s.spec, screen: item(s) })
const store = (key, widgets, name = 'Mine') => ({ [key]: JSON.stringify({ v: 1, boardId: 'b-1', settings: {}, boards: [{ id: 'b-1', name, preset: null, changed: true, widgets }] }) })
const mine = (...widgets) => store(WORKSPACE_PREF_PHONE, widgets)
const LIST = W('w-r', RESULTS, 0, keep(ONE))

// What UCT Agent answers a sentence with (createPlan.js).
const PLAN = { kind: 'screen', name: 'Second list', notes: [], columns: [], rows: null, lists: [], rules: [], from_open: false, kept: false, spec: { ...TWO.spec, logic: null, rank: null } }
let refuseSave, plan, gallery // `gallery`: what the community's boards answer, or null where they are switched off
const box = { clientWidth: 390, clientHeight: 640 } // a drawing has marks only where it has room
const real = Object.fromEntries(Object.keys(box).map(k => [k, Object.getOwnPropertyDescriptor(Element.prototype, k)]))
const realMatchMedia = window.matchMedia
const found = spec => LISTS[JSON.stringify(spec.filters)] || []
const settle = ms => act(() => new Promise(r => setTimeout(r, ms)))
beforeEach(() => {
  Object.assign(hub, { args: null, eligible: false })
  refuseSave = false
  plan = PLAN
  gallery = null
  // 390 wide; no pointer, hover or motion question is answered yes
  window.matchMedia = query => {
    const max = /max-width:\s*(\d+)px/.exec(query), min = /min-width:\s*(\d+)px/.exec(query)
    return { media: query, matches: !/pointer|hover|reduce/.test(query) && (!max || 390 <= +max[1]) && (!min || 390 >= +min[1]), addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }
  }
  for (const [k, value] of Object.entries(box)) Object.defineProperty(Element.prototype, k, { configurable: true, get: () => value })
  __resetCountCache(); __resetRevisionStateForTests(); localStorage.clear(); sessionStorage.clear(); resetNet()
  window.history.replaceState(null, '', '/screener')
  net.starters = PLAIN_STARTERS
  net.meta = { ...META, filters: [...META.filters.map(f => ({ ...f, column: f.key })), field('sector', 'enum', 'Sector'), field('chg_pct_1d', 'range', 'Change'), field('market_cap', 'range', 'Market Cap')] }
  net.prefs = mine(LIST, W('w-g', GROUPS, 1), W('w-d', DAYS, 2))
  pin([ONE.id, TWO.id])
  installFetch()
  const plain = globalThis.fetch
  const listed = spec => { const all = found(spec), rows = all.filter(r => passes(spec.only, r)); return { rows, total: rows.length, page: 1, ...(spec.only ? { whole: all.length } : {}) } }
  globalThis.fetch = vi.fn(async (u, o) => {
    const url = String(u), ok = body => ({ ok: true, status: 200, json: async () => body })
    if (url === '/api/screener/scan') return ok(listed(JSON.parse(o.body)))
    if (url === '/api/screener/scan/batch') return ok({ scans: JSON.parse(o.body).specs.map(listed) })
    if (url === '/api/screener/analyze') return ok({ answers: JSON.parse(o.body).asks.map(a => analyze(a, found)) })
    if (url === '/api/screener/days') return ok({ days: [], left: 0 })
    if (url === '/api/screener/compile') return ok({ available: true })
    if (url === '/api/screener/count/batch') return ok({ counts: JSON.parse(o.body).specs.map(sp => ({ count: found(sp).length })) })
    if (url === '/api/screener/create') return ok(plan)
    if (url.startsWith('/api/screener/layout-gallery')) return ok(o?.method === 'POST' ? { ok: true } : gallery)
    if (refuseSave && url.startsWith('/api/auth/preferences') && o?.method === 'POST') return { ok: false, status: 502, json: async () => ({}) }
    return plain(u, o)
  })
})
// A change waits half a second before it is saved; the page must still be there when it is.
afterEach(async () => { await settle(550); window.matchMedia = realMatchMedia; for (const [k, d] of Object.entries(real)) Object.defineProperty(Element.prototype, k, d) })

const address = {} // `go`: to another one, as the search bar does
function Goer() { const go = useNavigate(); useEffect(() => { address.go = go }, [go]); return null }
let agent = null // UCT Agent, for a member who has it (agentOnBoard.js)
afterEach(() => { agent = null })
const open = async (props = {}, first = 'NVDA') => { // `first`: the stock to wait for, or null on a board without any
  render(<MemoryRouter><Goer /><AuthContext.Provider value={{ user: { id: 'member-a' }, screenerLayoutGalleryEnabled: !!gallery }}><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><AgentContext.Provider value={agent?.app || null}><PhoneWorkspace {...props} /></AgentContext.Provider></SWRConfig></AuthContext.Provider></MemoryRouter>)
  return first ? screen.findByTestId(`focus-row-${first}`) : screen.findByRole('tablist', { name: 'Widgets on this board' })
}
const widget = id => document.querySelector(`[data-widget="${id}"]`)
const strip = () => within(screen.getByRole('tablist', { name: 'Widgets on this board' }))
const tabs = () => strip().getAllByRole('tab').map(t => t.textContent)
const tab = name => strip().getByRole('tab', { name })
const front = () => strip().getAllByRole('tab', { selected: true }).map(t => t.textContent)
const stocks = () => [...document.querySelectorAll('[data-testid^="focus-row-"]')].map(r => r.dataset.testid.slice(10))
const pressStock = t => fireEvent.click(screen.getByTestId(`focus-row-${t}`))
const sheet = name => screen.findByRole('dialog', { name })
const press = (where, name) => fireEvent.click(within(where).getByRole('button', { name }))
const saved = async key => { await waitFor(() => expect(prefPosts(key).length).toBeGreaterThan(0), { timeout: 3000 }); return prefPosts(key).at(-1) }

describe('one widget at a time', () => {
  test('the list is on show first, under the board\'s name; the others are named, and not drawn', async () => {
    await open()
    expect(screen.getByRole('button', { name: 'Boards, Mine' })).toBeInTheDocument()
    expect(tabs()).toEqual(['Results', 'Breakdown', 'Matches by day'])
    expect(front()).toEqual(['Results'])
    expect(widget('w-g')).toBeNull()
    expect(stocks()).toEqual(['NVDA', 'LLY', 'AMD'])
  })
  test('another widget comes to the front and the list stays as it was behind it, out of reach', async () => {
    await open()
    const list = widget('w-r')
    expect(list).not.toHaveAttribute('inert')
    fireEvent.click(tab('Breakdown'))
    await within(widget('w-g')).findByRole('button', { name: 'Technology: 2, 67% of the list, +1.0% today on average' })
    expect(widget('w-r')).toBe(list)
    expect(list).toHaveAttribute('inert')
    expect(list).not.toHaveAttribute('data-shown')
    fireEvent.click(tab('Matches by day'))
    expect(widget('w-g')).toBeNull()
    fireEvent.click(tab('Results'))
    expect(widget('w-r')).toBe(list)
    expect(list).not.toHaveAttribute('inert')
  })
  test('of two lists only the one opened last is there, and the widgets draw that one', async () => {
    net.prefs = mine(LIST, W('w-2', RESULTS, 1, keep(TWO)), W('w-g', GROUPS, 2))
    await open()
    fireEvent.click(tab(TWO.name))
    await screen.findByTestId('focus-row-MU')
    expect(widget('w-r')).toBeNull()
    fireEvent.click(tab('Breakdown'))
    await within(widget('w-g')).findByRole('button', { name: 'Technology: 1, 50% of the list, +1.0% today on average' })
  })
  test('a list that is not drawn keeps its name, also when it is on the screen it began with', async () => {
    net.prefs = mine(W('w-r', RESULTS, 0), W('w-2', RESULTS, 1, keep(TWO)))
    await open()
    await waitFor(() => expect(tabs()).toEqual([ONE.name, TWO.name]))
    fireEvent.click(tab(TWO.name))
    await screen.findByTestId('focus-row-MU')
    expect(widget('w-r')).toBeNull()
    expect(tabs()).toEqual([ONE.name, TWO.name])
  })
  test('the Stocks and Options switch is on the page\'s first line', async () => {
    await open({ modeTabs: <div data-testid="modes" /> })
    expect(screen.getByTestId('modes').nextElementSibling).toBe(screen.getByRole('button', { name: 'Boards, Mine' }))
  })
})

describe('a stock', () => {
  test('pressed on the list opens its chart, and steps along the list', async () => {
    await open()
    pressStock('LLY')
    const over = await sheet('LLY')
    expect(within(over).getByTestId('chart')).toHaveAttribute('data-sym', 'LLY')
    expect(within(over).getByTestId('chart')).toHaveAttribute('data-phone', 'true')
    expect(within(over).getByTestId('pane-company')).toHaveTextContent('LLY Inc')
    press(over, 'Next stock')
    await waitFor(() => expect(within(over).getByTestId('chart')).toHaveAttribute('data-sym', 'AMD'))
    expect(within(over).getByRole('button', { name: 'Next stock' })).toBeDisabled()
    press(over, 'Previous stock')
    await waitFor(() => expect(within(over).getByTestId('chart')).toHaveAttribute('data-sym', 'LLY'))
    press(over, 'Previous stock')
    await waitFor(() => expect(within(over).getByTestId('chart')).toHaveAttribute('data-sym', 'NVDA'))
    expect(within(over).getByRole('button', { name: 'Previous stock' })).toBeDisabled()
    press(over, /Back to list/)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByTestId('focus-row-NVDA')).toHaveAttribute('aria-selected', 'true')
    pressStock('NVDA') // the stock already selected opens again
    await sheet('NVDA')
  })
  test('pressed in a drawing opens over that widget, and goes back to it', async () => {
    net.prefs = mine(LIST, W('w-p', PLOT, 1))
    await open()
    fireEvent.click(tab('List scatter'))
    const plot = await within(widget('w-p')).findByRole('group', { name: /Enter puts one on the chart/ })
    for (const key of ['ArrowRight', 'ArrowRight', 'ArrowRight', 'Enter']) fireEvent.keyDown(plot, { key })
    const over = await sheet('AMD')
    expect(within(over).getByTestId('pane-company')).toHaveTextContent('AMD Inc')
    press(over, /Back$/)
    expect(front()).toEqual(['List scatter'])
  })
  test('one the list does not hold is looked up; its steps are off, and it can still be flagged', async () => {
    net.prefs = mine(LIST, W('w-c', COMPARE, 1, { with: item(TWO) }))
    net.row = ticker => ({ row: { ticker, company: `${ticker} looked up`, price: 70 } })
    await open()
    fireEvent.click(tab('Compare screens'))
    fireEvent.click(await within(widget('w-c')).findByRole('button', { name: /^PFE/ }))
    const over = await sheet('PFE')
    await waitFor(() => expect(within(over).getByTestId('pane-company')).toHaveTextContent('PFE looked up'))
    expect(within(over).getByRole('button', { name: 'Next stock' })).toBeDisabled()
    expect(within(over).getByRole('button', { name: 'Flag' })).toBeEnabled()
    expect(within(over).queryByText("Why it's here")).toBeNull()
  })
})

describe('what a widget does to the list behind it', () => {
  test('a group pressed is said under the widget, with the way to the list', async () => {
    await open()
    fireEvent.click(tab('Breakdown'))
    const group = await within(widget('w-g')).findByRole('button', { name: 'Technology: 2, 67% of the list, +1.0% today on average' })
    expect(screen.queryByText('See the list')).toBeNull()
    fireEvent.click(group)
    const line = (await screen.findByText('See the list')).closest('p')
    expect(line).toHaveTextContent(`${ONE.name} shows only Technology`)
    fireEvent.click(screen.getByText('See the list'))
    expect(front()).toEqual(['Results'])
    await waitFor(() => expect(stocks()).toEqual(['NVDA', 'AMD']))
    expect(screen.queryByText('See the list')).toBeNull()
  })
  test('a screen chosen in Screens opens in the list, which comes to the front', async () => {
    net.prefs = mine(LIST, W('w-s', SCREENS, 1))
    await open()
    fireEvent.click(tab('Screens'))
    fireEvent.click(await within(widget('w-s')).findByRole('button', { name: new RegExp(`^${TWO.name}`) }))
    await waitFor(() => expect(stocks()).toEqual(['MU', 'PFE']))
    expect(front()).toEqual(['Results'])
    expect(within(widget('w-r')).getByRole('button', { name: new RegExp(TWO.name) })).toBeInTheDocument()
  })
})

describe('changing the board', () => {
  test('a widget added is opened, and kept with the phone\'s boards alone', async () => {
    net.prefs = { ...net.prefs, ...store(WORKSPACE_PREF, [W('w-x', RESULTS, 0)], 'At my desk') }
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Add a widget' }))
    press(await sheet('Add a widget'), /^Spread/)
    expect(front()).toEqual(['Spread'])
    const { boards } = await saved(WORKSPACE_PREF_PHONE)
    expect(boards[0].widgets.map(w => [w.type, w.x, w.y, w.w, w.color])).toEqual([[RESULTS, 0, 0, 24, 'A'], [GROUPS, 0, 1, 24, 'A'], [DAYS, 0, 2, 24, 'A'], [SPREAD, 0, 3, 24, 'A']])
    expect(prefPosts(WORKSPACE_PREF)).toEqual([])
  })
  test('a widget is moved and removed, and one press brings it back', async () => {
    await open()
    fireEvent.click(tab('Breakdown'))
    press(widget('w-g'), /^More for/)
    press(await sheet('Breakdown'), 'Move right')
    expect(tabs()).toEqual(['Results', 'Matches by day', 'Breakdown'])
    press(widget('w-g'), /^More for/)
    expect(within(await sheet('Breakdown')).getByRole('button', { name: 'Move right' })).toBeDisabled()
    press(await sheet('Breakdown'), 'Remove from this board')
    expect(tabs()).toEqual(['Results', 'Matches by day'])
    expect(front()).toEqual(['Results'])
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(tabs()).toEqual(['Results', 'Matches by day', 'Breakdown'])
    expect(screen.queryByText('Breakdown is off this board.')).toBeNull()
  })
  test('a copy of a list is one of its own, on the same screen', async () => {
    await open()
    expect(within(widget('w-r')).getAllByRole('button', { name: /^More for/ }).map(b => b.getAttribute('aria-label'))).toEqual(['More for this list']) // one menu, not two
    press(widget('w-r'), 'More for this list')
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Move, copy or remove' }))
    press(await sheet('Results'), 'Duplicate')
    expect(tabs()).toEqual([ONE.name, 'Breakdown', 'Matches by day', ONE.name])
    await screen.findByTestId('focus-row-NVDA')
    expect(widget('w-r')).toBeNull()
  })
  test('a board made on the computer is copied here in reading order, and stays as it is there', async () => {
    const desk = [{ ...W('w-g', GROUPS, 10), x: 12, w: 12, h: 10 }, { ...W('w-c', 'chart', 0), w: 14, h: 20 }, { ...W('w-r', RESULTS, 0, keep(TWO)), x: 14, w: 10, h: 10, color: 'B' }]
    net.prefs = { ...net.prefs, ...store(WORKSPACE_PREF, desk, 'At my desk') }
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Boards, Mine' }))
    press(within(await sheet('Boards')).getByRole('region', { name: 'From your computer' }), 'At my desk')
    await waitFor(() => expect(stocks()).toEqual(['MU', 'PFE']))
    expect(screen.getByRole('button', { name: 'Boards, At my desk' })).toBeInTheDocument()
    expect(tabs()).toEqual(['Results', 'Breakdown'])
    await saved(WORKSPACE_PREF_PHONE)
    expect(prefPosts(WORKSPACE_PREF)).toEqual([])
  })
  test('a board from the community opens as one of the member\'s, on a screen they pinned, and is kept', async () => {
    const wide = [{ type: 'chart', x: 0, y: 0, w: 14, h: 20, color: 'A' }, { type: RESULTS, x: 14, y: 0, w: 10, h: 10, color: 'A', opts: { nth: 1, rows: 'line' } }, { type: GROUPS, x: 14, y: 10, w: 10, h: 10, color: 'A' }]
    gallery = { items: [{ id: 'g1', name: 'Swing desk', author: 'Sam', uses: 2, status: 'approved', layout: { v: 2, for: 'wide', widgets: wide } }], mine: [] }
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Boards, Mine' }))
    press(await sheet('Boards'), /^Community boards…/)
    const all = await screen.findByRole('dialog', { name: 'Community boards' }, { timeout: 5000 })
    await within(all).findByText('Swing desk')
    press(all, 'Use this board')
    expect(await screen.findByRole('button', { name: 'Boards, Swing desk' })).toBeInTheDocument()
    await waitFor(() => expect(stocks()).toEqual(['MU', 'PFE'])) // the second screen this member pinned
    expect(tabs()).toEqual(['Results', 'Breakdown'])
    expect((await saved(WORKSPACE_PREF_PHONE)).boards.map(b => b.name)).toEqual(['Mine', 'Swing desk'])
  })
  test('deleting a board asks for a second press', async () => {
    net.prefs = { [WORKSPACE_PREF_PHONE]: JSON.stringify({ v: 1, boardId: 'b-1', settings: {}, boards: ['One', 'Two'].map((name, i) => ({ id: `b-${i + 1}`, name, preset: null, changed: true, widgets: [LIST] })) }) }
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Boards, One' }))
    press(await sheet('Boards'), 'Delete')
    expect(screen.getByRole('button', { name: 'Boards, One' })).toBeInTheDocument()
    press(await sheet('Boards'), 'Delete this board?')
    expect(screen.getByRole('button', { name: 'Boards, Two' })).toBeInTheDocument()
  })
  test('a widget\'s settings open in a sheet, change it, and go back to the board\'s look', async () => {
    await open()
    press(widget('w-r'), 'Results settings')
    const page = await sheet('Widget settings')
    fireEvent.click(await within(page).findByRole('button', { name: 'Size: Standard' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Large' }))
    const own = () => prefPosts(WORKSPACE_PREF_PHONE).at(-1)?.boards[0].widgets[0].opts.settings
    await waitFor(() => expect(own()?.fontSize).toBeGreaterThan(11), { timeout: 3000 })
    press(page, "Back to the board's look")
    await waitFor(() => expect(own()).toBeUndefined(), { timeout: 3000 })
  })
  test('a change that could not be saved says so, and is sent again', async () => {
    await open()
    refuseSave = true
    fireEvent.click(screen.getByRole('button', { name: 'Add a widget' }))
    press(await sheet('Add a widget'), /^Spread/)
    const line = (await screen.findByText('Your last change is not saved.', {}, { timeout: 3000 })).closest('p')
    refuseSave = false
    press(line, 'Try again')
    await waitFor(() => expect(screen.queryByText('Your last change is not saved.')).toBeNull(), { timeout: 3000 })
    expect((await saved(WORKSPACE_PREF_PHONE)).boards[0].widgets).toHaveLength(4)
  })
})

describe('Create', () => {
  const ask = async words => {
    fireEvent.click(await screen.findByRole('button', { name: 'Create' }))
    const box = within(await sheet('Create')).getByRole('textbox', { name: 'What do you want to see?' })
    fireEvent.change(box, { target: { value: words } })
    fireEvent.keyDown(box, { key: 'Enter' })
    return screen.findByRole('region', { name: 'The plan' })
  }
  test('a new list opens at the end of the strip and on show, a finger high to a row', async () => {
    await open()
    press(await ask('my second list'), 'Open as a new list')
    await waitFor(() => expect(stocks()).toEqual(['MU', 'PFE']))
    expect(tabs()).toEqual([ONE.name, 'Breakdown', 'Matches by day', 'Second list'])
    expect(front()).toEqual(['Second list'])
    expect(screen.queryByRole('dialog', { name: 'Create' })).toBeNull()
    expect((await saved(WORKSPACE_PREF_PHONE)).boards[0].widgets.at(-1)).toMatchObject({ type: RESULTS, opts: { rows: 'two', screen: { name: 'Second list' } } })
  })
  test('a plan put in the list in use brings that list to the front', async () => {
    await open()
    fireEvent.click(tab('Breakdown'))
    press(await ask('my second list'), `Open in place of ${ONE.name}`)
    await waitFor(() => expect(stocks()).toEqual(['MU', 'PFE']))
    expect(front()).toEqual(['Results'])
    expect(tabs()).toHaveLength(3)
  })
  test('a widget it adds is the one on show, set to what was asked', async () => {
    plan = { kind: 'widget', name: '', notes: [], columns: [], rows: null, widget: SPREAD, fields: ['price'], measures: [], screens: [ONE.name] }
    await open()
    press(await ask('how far apart are the prices'), 'Add Spread')
    expect(front()).toEqual(['Spread'])
    expect((await saved(WORKSPACE_PREF_PHONE)).boards[0].widgets.at(-1)).toMatchObject({ type: SPREAD, opts: { field: 'price' } })
  })
  test('a full board has no room for one more, and says so when one is asked for', async () => {
    net.prefs = mine(LIST, ...Array.from({ length: MAX_WIDGETS - 1 }, (_, i) => W(`w-${i}`, SPREAD, i + 1)))
    await open()
    expect(within(await ask('my second list')).getByRole('button', { name: 'Open as a new list' })).toBeDisabled()
    press(await sheet('Create'), 'Close')
    fireEvent.click(screen.getByRole('button', { name: 'Add a widget' }))
    press(await sheet('Add a widget'), /^Breakdown/)
    expect(await screen.findByText('This board is full. Remove a widget first.')).toBeInTheDocument()
    expect(tabs()).toHaveLength(MAX_WIDGETS)
  })
})

describe('a link', () => {
  const arrive = s => window.history.replaceState(null, '', `/screener?s=${encodeSpec(stateOfSpec(s.spec))}`)
  test('opens in the first list, and what the member kept is untouched', async () => {
    arrive(TWO)
    await open({}, 'MU')
    expect(stocks()).toEqual(['MU', 'PFE'])
    await settle(700)
    expect(prefPosts(WORKSPACE_PREF_PHONE)).toEqual([])
  })
  test('on a board without a list it still opens', async () => {
    net.prefs = mine(W('w-g', GROUPS, 0))
    arrive(TWO)
    await open({}, 'MU')
    expect(front()).toEqual(['Results'])
    expect(tabs()).toEqual(['Breakdown', 'Results'])
    // the list was made for the link once: taken off the board, it stays off
    fireEvent.click(screen.getByRole('button', { name: 'More for this list' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Move, copy or remove' }))
    press(await sheet('Results'), 'Remove from this board')
    await waitFor(() => expect(tabs()).toEqual(['Breakdown']))
    await settle(100)
    expect(tabs()).toEqual(['Breakdown'])
  })
  test('a saved screen picked in the search bar opens in the list, which comes to the front', async () => {
    net.saved = [{ id: 7, name: 'My second', spec: TWO.spec }]
    await open()
    fireEvent.click(tab('Breakdown'))
    expect(front()).toEqual(['Breakdown'])
    act(() => { address.go('/screener?savedScreen=7') })
    await screen.findByTestId('focus-row-MU')
    expect(front()).toEqual(['Results'])
    expect(within(widget('w-r')).getByRole('button', { name: /My second/ })).toBeInTheDocument()
  })
})

test('an empty board says so and offers a widget', async () => {
  net.prefs = mine()
  await open({}, null)
  press((await screen.findByText('This board is empty.')).parentElement, 'Add a widget')
  press(await sheet('Add a widget'), /^Results/)
  await waitFor(() => expect(tabs()).toEqual(['Results']))
  expect(screen.queryByText('This board is empty.')).toBeNull()
})

describe('the rest of the page', () => {
  test('Tools open the Methodology and the scan builder, and the boards come back', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }))
    expect(within(await sheet('Tools')).queryByRole('button', { name: /Keyboard/ })).toBeNull()
    press(await sheet('Tools'), /^Methodology/)
    expect(await within(await sheet('Methodology')).findByText('every column')).toBeInTheDocument()
    press(await sheet('Methodology'), 'Close')
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }))
    press(await sheet('Tools'), /^Scan builder/)
    expect(await screen.findByTestId('scan-builder')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back to my boards' }))
    await screen.findByTestId('focus-row-NVDA')
  })
  test('UCT Agent opens from the Tools of a member who has it, and is not named to another', async () => {
    agent = agentOnBoard({ open: false })
    agent.app.setOpen = vi.fn()
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }))
    press(await sheet('Tools'), /^UCT Agent/)
    expect(agent.app.setOpen).toHaveBeenCalledWith(true)
    cleanup()
    agent = agentOnBoard({ allowed: false })
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }))
    expect(within(await sheet('Tools')).queryByRole('button', { name: /UCT Agent/ })).toBeNull()
  })
  test('the joystick steps the list both ways, and opens its screens', async () => {
    hub.eligible = true
    await open()
    expect(hub.args.displayRows.map(r => r.ticker)).toEqual(['NVDA', 'LLY', 'AMD'])
    expect(screen.getByTestId('focus-row-NVDA')).toHaveAttribute('data-hub-cursor', 'active')
    act(() => hub.move(2))
    await waitFor(() => expect(screen.getByTestId('focus-row-AMD')).toHaveAttribute('aria-selected', 'true'))
    pressStock('LLY')
    await waitFor(() => expect(screen.getByTestId('focus-row-LLY')).toHaveAttribute('data-hub-cursor', 'active'))
    press(await sheet('LLY'), /Back to list/)
    fireEvent.click(tab('Breakdown'))
    act(() => hub.args.onOpenScans())
    expect(front()).toEqual(['Results'])
    expect(await sheet('Screens')).toBeInTheDocument()
  })
  test('without the joystick no row carries its mark', async () => {
    await open()
    expect(document.querySelector('[data-hub-cursor]')).toBeNull()
  })
})

describe('UCT Agent', () => {
  const start = async () => { agent = agentOnBoard(); await open(); await waitFor(() => expect(agent.reads()?.writable).toBe(true)) }
  test('reads the board as turns, and what it adds comes to the front', async () => {
    await start()
    expect(agent.reads()).toMatchObject({ phone: true, widgets: [{ n: 1, widget: 'Results', shows: ONE.name }, { n: 2, widget: 'Breakdown' }, { n: 3, widget: 'Matches by day' }] })
    await agent.adds('Results', { screen: TWO.name })
    await screen.findByTestId('focus-row-MU')
    expect(front()).toEqual([TWO.name])
    expect((await saved(WORKSPACE_PREF_PHONE)).boards[0].widgets.at(-1)).toMatchObject({ type: RESULTS, color: 'A', x: 0, y: 3, w: 24, h: 1, opts: { rows: 'two' } })
  })
  test('a turn it changes leaves what is on show where it is', async () => {
    await start()
    fireEvent.click(tab('Matches by day'))
    await agent.changes(3, 'left')
    expect(tabs()).toEqual(['Results', 'Matches by day', 'Breakdown'])
    expect(front()).toEqual(['Matches by day'])
  })
  test('opens a screen on the list, which comes to the front', async () => {
    await start()
    fireEvent.click(tab('Breakdown'))
    act(() => agent.host.screenerPage.apply(item(TWO)))
    await screen.findByTestId('focus-row-MU')
    expect(front()).toEqual(['Results'])
  })
  test('hands Create its words', async () => {
    await start()
    await waitFor(() => expect(agent.reads().canCreate).toBe(true))
    await agent.does(['create', { words: 'my second list' }])
    expect(await screen.findByRole('region', { name: 'The plan' })).toBeInTheDocument()
    expect(tabs()).toHaveLength(3)
  })
})
