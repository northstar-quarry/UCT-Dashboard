// The widgets that draw a list, on a board: what each one shows of the list beside it, and what a press in one leaves on
// that list. The server is a stand-in that counts the same rows the list shows (fakeAnalyze.js).
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../../charts/widgets/ChartWidget', async () => {
  const { useWorkspace } = await import('../../../charts/WorkspaceContext')
  const Chart = ({ color }) => <div data-testid={`chart-${color}`} data-sym={useWorkspace().groupSyms[color] || ''} />
  return { default: Chart }
})
vi.mock('../../../../components/StockChart', () => ({ default: () => null }))
vi.mock('../../../Watchlists', () => ({ default: () => null }))
vi.mock('../../shell/ScannerShell', () => ({ default: () => null }))
vi.mock('../../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../../../../hooks/useNeighborWarm', () => ({ useNeighborWarm: () => {} }))
vi.mock('../../../../utils/prefetchBars', () => ({ prefetchBars: () => {}, prefetchBarsToIDB: () => {}, warmMemFromIDB: () => {}, prewarmVisibleList: () => {}, prefetchListDeep: () => {} }))
import ScreenerWorkspace from '../ScreenerWorkspace'
import { AuthContext } from '../../../../context/AuthContext'
import { __resetRevisionStateForTests } from '../../../../hooks/usePreferences'
import { __resetCountCache } from '../../focus/useLazyCounts'
import { META, installFetch, net, pin, prefPosts, resetNet } from '../../focus/__tests__/rsHarness'
import { PLAIN_STARTERS } from '../../focus/__tests__/rsScreensFixture'
import { RS_CONTROLS_PREF } from '../../focus/rsScreens'
import { WORKSPACE_PREF } from '../boardModel'
import { COMPARE, DAYS, GROUPS, HEAT, NUMBERS, PLOT, RESULTS, SPREAD } from '../widgetTypes'
import { analyze, passes } from './fakeAnalyze'
import { SCREENER_BOARD_CHUNKS, preloadLazyChunks } from '../../../../testing/lazyChunks'

preloadLazyChunks(...SCREENER_BOARD_CHUNKS)

const [ONE, TWO] = PLAIN_STARTERS
const row = (ticker, price, sector, rs_rank, over) => ({ ticker, company: `${ticker} Inc`, price, sector, rs_rank, chg_pct_1d: 1, market_cap: price * 1e9, above_50sma: rs_rank > 85 ? 1 : 0, above_200sma: price < 95 ? 1 : 0, vars_state: rs_rank > 85 ? 'Strong, rising' : 'Strong, fading', eps_growth: price - 85, dist_52w_high_pct: -price / 10, ...over })
const TECH = 'Technology', CARE = 'Healthcare'
const LISTS = {
  [JSON.stringify(ONE.spec.filters)]: [row('NVDA', 100, TECH, 99), row('LLY', 90, CARE, 91), row('AMD', 80, TECH, 84)],
  [JSON.stringify(TWO.spec.filters)]: [row('MU', 70, TECH, 95), row('NVDA', 100, TECH, 99), row('PFE', 20, CARE, 81)],
}
const field = (key, type, label, over) => ({ key, column: key, label, category: 'technical', type, presets: [{ label: 'Any' }], ...over })
const FIELDS = { ...META, filters: [...META.filters.map(f => ({ ...f, column: f.key })), field('sector', 'enum', 'Sector'), field('chg_pct_1d', 'range', 'Change', { unit: '%' }), field('market_cap', 'range', 'Market Cap', { unit: '$' }),
  field('dist_52w_high_pct', 'range', '% From High', { unit: '%' }), field('above_50sma', 'bool', 'Above 50 SMA'), field('above_200sma', 'bool', 'Above 200 SMA'), field('vars_state', 'enum', 'RS State'), field('eps_growth', 'range', 'EPS Growth')] }
const W = (id, type, x, y, w, h, color = 'A', opts) => ({ id, type, x, y, w, h, color, ...(opts ? { opts } : {}) })
const item = s => ({ id: s.id, name: s.name, kind: 'starter', spec: s.spec })
const keep = s => ({ spec: s.spec, screen: item(s) })
const board = widgets => ({ [WORKSPACE_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: {}, boards: [{ id: 'b-1', name: 'Mine', preset: null, changed: true, widgets }] }) })
const LIST = W('w-r', RESULTS, 0, 0, 8, 10, 'A', keep(ONE)), CHART = W('w-c', 'chart', 0, 10, 8, 10)
/** The list, its chart, and up to two of these widgets beside them. */
const beside = (...types) => board([LIST, CHART, ...types.map((t, i) => (Array.isArray(t) ? W(`w-${i + 1}`, t[0], 8, i * 10, 16, 10, 'A', t[1]) : W(`w-${i + 1}`, t, 8, i * 10, 16, 10)))])

let asked, scanned, refuse, blank
const box = { clientWidth: 1200, clientHeight: 800 }
const real = Object.fromEntries(Object.keys(box).map(k => [k, Object.getOwnPropertyDescriptor(Element.prototype, k)]))
const found = spec => LISTS[JSON.stringify(spec.filters)] || Object.values(LISTS).flat().filter((r, i, all) => all.findIndex(x => x.ticker === r.ticker) === i && passes(spec.filters.filter(f => f.key in r), r))
beforeEach(() => {
  __resetCountCache(); __resetRevisionStateForTests(); localStorage.clear(); sessionStorage.clear(); resetNet()
  window.history.replaceState(null, '', '/screener')
  for (const [k, value] of Object.entries(box)) Object.defineProperty(Element.prototype, k, { configurable: true, get: () => value })
  net.starters = PLAIN_STARTERS
  net.meta = FIELDS
  pin([ONE.id, TWO.id])
  installFetch()
  asked = []; scanned = []; refuse = null; blank = false
  const plain = globalThis.fetch
  const listed = spec => { scanned.push(spec); const all = found(spec), rows = blank && spec.only ? [] : all.filter(r => passes(spec.only, r)); return { rows, total: rows.length, page: 1, ...(spec.only ? { whole: all.length } : {}) } }
  globalThis.fetch = vi.fn(async (u, o) => {
    const url = String(u)
    if (url === '/api/screener/scan') return { ok: true, json: async () => listed(JSON.parse(o.body)) }
    if (url === '/api/screener/scan/batch') return { ok: true, json: async () => ({ scans: JSON.parse(o.body).specs.map(listed) }) }
    if (url !== '/api/screener/analyze') return plain(u, o)
    const { asks } = JSON.parse(o.body)
    asked.push(asks)
    if (refuse?.status) return { ok: false, status: refuse.status, json: async () => ({}) }
    return { ok: true, json: async () => ({ answers: asks.map(a => refuse?.(a) || analyze(a, found)) }) }
  })
})
const settle = ms => act(() => new Promise(r => setTimeout(r, ms)))
// A change waits half a second before it is saved; the page must still be there when it is.
afterEach(async () => { await settle(550); for (const [k, d] of Object.entries(real)) if (d) Object.defineProperty(Element.prototype, k, d) })

const open = widgets => {
  net.prefs = widgets
  return render(<MemoryRouter><AuthContext.Provider value={{ user: { id: 'member-a' } }}><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><ScreenerWorkspace /></SWRConfig></AuthContext.Provider></MemoryRouter>)
}
const widget = id => document.querySelector(`[data-widget-id="${id}"]`)
const inWidget = id => within(widget(id))
const find = async (id, name) => { await waitFor(() => expect(widget(id)).not.toBeNull()); return inWidget(id).findByRole('button', { name }) }
const press = async (id, name, how) => fireEvent.click(await find(id, name), how)
const listed = () => [...widget('w-r').querySelectorAll('[role="option"]')].map(r => r.dataset.testid.replace('focus-row-', ''))
const shows = (...t) => waitFor(() => expect(listed()).toEqual(t))
const line = () => inWidget('w-r').queryByRole('group', { name: 'Only part of the list is shown' })
const sym = () => screen.getByTestId('chart-A').dataset.sym
const pressed = id => [...widget(id).querySelectorAll('[data-mark][aria-pressed="true"]')].map(b => b.getAttribute('aria-label'))
const savedOpts = async id => { await waitFor(() => expect(prefPosts(WORKSPACE_PREF).length).toBeGreaterThan(0), { timeout: 3000 }); return prefPosts(WORKSPACE_PREF).at(-1).boards[0].widgets.find(w => w.id === id)?.opts }

describe('part of a list', () => {
  test('a group pressed leaves its stocks on the list; the other widgets follow it, its own picture stays whole', async () => {
    open(beside(GROUPS, NUMBERS))
    await press('w-1', 'Technology: 2, 67% of the list, +1.0% today on average')
    await shows('NVDA', 'AMD')
    expect(within(line()).getByRole('status')).toHaveTextContent('2 of 3')
    await find('w-2', /^Stocks: 2\./)
    expect(pressed('w-1')).toEqual(['Technology: 2, 67% of the list, +1.0% today on average'])
    await find('w-1', 'Healthcare: 1, 33% of the list, +1.0% today on average')
    // The screen itself is as it was: its name, its whole count, nothing to save.
    expect(inWidget('w-r').getByRole('button', { name: new RegExp(ONE.name) })).toHaveTextContent('3')
    await press('w-1', 'Technology: 2, 67% of the list, +1.0% today on average')
    await shows('NVDA', 'LLY', 'AMD')
    expect(line()).toBeNull()
  })
  test('with Ctrl a group is added to the ones pressed, or taken away', async () => {
    open(beside(GROUPS))
    await press('w-1', /^Healthcare/)
    await shows('LLY')
    await press('w-1', /^Technology/, { ctrlKey: true })
    await shows('NVDA', 'LLY', 'AMD')
    expect(line()).toHaveTextContent('Healthcare or Technology')
    await press('w-1', /^Healthcare/, { ctrlKey: true })
    await shows('NVDA', 'AMD')
  })
  test('a screen opened again puts its first stock on the chart, whatever was clicked in it before', async () => {
    open(beside(GROUPS))
    await shows('NVDA', 'LLY', 'AMD')
    fireEvent.click(inWidget('w-r').getByTestId('focus-row-AMD'))
    const pick = async s => { fireEvent.click(inWidget('w-r').getByRole('button', { name: /Change screen/ })); fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^Open ${s.name}`) })) }
    await pick(TWO)
    await waitFor(() => expect(sym()).toBe('MU'))
    await pick(ONE)
    await shows('NVDA', 'LLY', 'AMD')
    await waitFor(() => expect(sym()).toBe('NVDA'))
    expect(inWidget('w-r').getByTestId('focus-row-NVDA')).toHaveAttribute('aria-selected', 'true')
  })
  test('the stock on the chart stays while it is still on the list; else the first one left goes there', async () => {
    open(beside(GROUPS))
    await shows('NVDA', 'LLY', 'AMD')
    fireEvent.click(inWidget('w-r').getByTestId('focus-row-AMD'))
    await press('w-1', /^Technology/)
    await shows('NVDA', 'AMD')
    expect(sym()).toBe('AMD')
    expect(inWidget('w-r').getByTestId('focus-row-AMD')).toHaveAttribute('aria-selected', 'true')
    await press('w-1', /^Healthcare/)
    await shows('LLY')
    await waitFor(() => expect(sym()).toBe('LLY'))
  })
  test('two widgets leave what both of them leave, and each part can go by itself', async () => {
    open(beside(GROUPS, SPREAD))
    await press('w-1', /^Technology/)
    await shows('NVDA', 'AMD')
    await press('w-2', 'RS rank 90 to 99: 1 stock') // of what the first one left
    await shows('NVDA')
    fireEvent.click(within(line()).getByRole('button', { name: 'Stop showing only Technology' }))
    await shows('NVDA', 'LLY')
    fireEvent.click(within(line()).getByRole('button', { name: 'Show all' }))
    await shows('NVDA', 'LLY', 'AMD')
  })
  test('kept as a filter it becomes a rule of the screen, which is then edited', async () => {
    open(beside(GROUPS))
    await press('w-1', /^Technology/)
    await shows('NVDA', 'AMD')
    fireEvent.click(within(line()).getByRole('button', { name: 'Keep as a filter' }))
    await waitFor(() => expect(line()).toBeNull())
    await waitFor(async () => expect((await savedOpts('w-r')).spec.filters).toContainEqual({ key: 'sector', op: 'in', values: [TECH] }), { timeout: 3000 })
  })
  test('ends when its widget is set to draw something else', async () => {
    open(beside(GROUPS))
    await press('w-1', /^Technology/)
    await shows('NVDA', 'AMD')
    await press('w-1', /^Show: Stocks/)
    fireEvent.click(await screen.findByRole('button', { name: /How many/ }))
    fireEvent.click(await screen.findByRole('option', { name: 'Average' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Price' }))
    await shows('NVDA', 'LLY', 'AMD')
    expect(line()).toBeNull()
  })
  test('two figures in percent: the second takes the place of the first, and only its own press ends it', async () => {
    open(beside([NUMBERS, { figures: [{ stat: 'share', field: 'above_50sma' }, { stat: 'share', field: 'above_200sma' }] }]))
    const only = async name => { await press('w-1', name); fireEvent.click(await screen.findByRole('button', { name: 'Show only these stocks' })) }
    await only(/^Above 50-day avg/)
    await shows('NVDA', 'LLY')
    await only(/^Above 200/)
    await shows('LLY', 'AMD')
    await press('w-1', /^Above 200/)
    fireEvent.click(await screen.findByRole('button', { name: 'Show the whole list' }))
    await shows('NVDA', 'LLY', 'AMD')
  })
  test('that was kept with the list is there from its first answer, for the widgets beside it too', async () => {
    const part = { text: 'Sector: Technology', filters: [{ key: 'sector', op: 'in', values: [TECH] }] }
    open(board([{ ...LIST, opts: { ...keep(ONE), part } }, CHART, W('w-1', GROUPS, 8, 0, 16, 10)]))
    await shows('NVDA', 'AMD')
    expect(line()).toHaveTextContent('Sector: Technology')
    await find('w-1', /^Technology: 2, 100% of the list/)
    expect(scanned.filter(s => JSON.stringify(s.filters) === JSON.stringify(ONE.spec.filters) && !s.only)).toEqual([])
    fireEvent.click(within(line()).getByRole('button', { name: 'Show all' }))
    await shows('NVDA', 'LLY', 'AMD')
    await find('w-1', /^Healthcare: 1/)
    await waitFor(async () => expect((await savedOpts('w-r')).part).toBeUndefined(), { timeout: 3000 })
  })
  test('another screen opens whole', async () => {
    open(beside(GROUPS))
    await press('w-1', /^Technology/)
    await shows('NVDA', 'AMD')
    fireEvent.click(inWidget('w-r').getByRole('button', { name: /Change screen/ }))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^Open ${TWO.name}`) }))
    await shows('MU', 'NVDA', 'PFE')
    expect(line()).toBeNull()
  })
  test('that has emptied since says so, with the way back', async () => {
    open(beside(GROUPS))
    await find('w-1', /^Technology/)
    blank = true
    await press('w-1', /^Technology/)
    fireEvent.click(await inWidget('w-r').findByRole('button', { name: 'Show the whole list' }))
    await shows('NVDA', 'LLY', 'AMD')
  })
  test('goes when the widget it was pressed in is taken off the board', async () => {
    open(beside(GROUPS))
    await press('w-1', /^Technology/)
    await shows('NVDA', 'AMD')
    fireEvent.click(inWidget('w-1').getByRole('button', { name: /^(Close|Remove)/ }))
    await shows('NVDA', 'LLY', 'AMD')
  })
})

describe('what the widgets show', () => {
  test('all the questions of a moment go out together, the same one once', async () => {
    open(beside(NUMBERS, NUMBERS))
    await find('w-1', /^Stocks: 3\./)
    await find('w-2', /^Stocks: 3\./)
    expect(asked).toHaveLength(1)
    // Six figures of the list and of the whole market, though two widgets show them.
    expect(asked[0]).toHaveLength(12)
  })
  test('a field is found by the name the page does not show, and by its words in any order', async () => {
    open(beside([NUMBERS, { figures: [{ stat: 'count' }] }]))
    await press('w-1', 'Add a figure')
    const search = await screen.findByRole('combobox', { name: 'Find a field' })
    const type = typed => { fireEvent.change(search, { target: { value: typed } }); return within(search.closest('[role="dialog"]')).queryAllByRole('option').map(o => o.textContent) }
    expect(type('52w high')).toEqual(['From 52-week high'])
    expect(type('% from high')).toEqual(['From 52-week high']) // the server's own name for it
    expect(type('today change')).toEqual(['Change today'])
    expect(type('technical 52-week')).toEqual(['From 52-week high']) // the name of its group counts too
    expect(type('zebra')).toEqual([])
    expect(screen.getByText('Nothing matches “zebra”.')).toBeInTheDocument()
  })
  test('figures: the list next to the market; one is changed, one added, one removed', async () => {
    open(beside([NUMBERS, { figures: [{ stat: 'count' }, { stat: 'avg', field: 'rs_rank' }, { stat: 'share', field: 'above_50sma' }] }]))
    expect(await find('w-1', /^Average RS rank: 91/)).toHaveTextContent('Market 9')
    await press('w-1', /^Average RS rank/)
    fireEvent.click(await screen.findByRole('button', { name: 'Remove this figure' }))
    await waitFor(() => expect(inWidget('w-1').queryByRole('button', { name: /^Average RS rank/ })).toBeNull())
    await press('w-1', 'Add a figure')
    fireEvent.click(await screen.findByRole('option', { name: 'Price' }))
    await find('w-1', /^Average price: \$?90/)
    expect((await savedOpts('w-1')).figures).toEqual([{ stat: 'count', field: null }, { stat: 'share', field: 'above_50sma' }, { stat: 'avg', field: 'price' }])
  })
  describe('color says something', () => {
    // Technology rose, Healthcare fell, and one that did not move is neither.
    const list = [row('NVDA', 100, TECH, 99, { chg_pct_1d: 3 }), row('AMD', 80, TECH, 84, { chg_pct_1d: 1 }), row('LLY', 90, CARE, 91, { chg_pct_1d: -4 }), row('PEP', 90, 'Staples', 91, { chg_pct_1d: 0.02 })]
    const was = LISTS[JSON.stringify(ONE.spec.filters)]
    beforeEach(() => { LISTS[JSON.stringify(ONE.spec.filters)] = list })
    afterEach(() => { LISTS[JSON.stringify(ONE.spec.filters)] = was })
    const bar = async name => (await find('w-1', name)).querySelector('i')
    test('a group by how its stocks moved on the day, with the number beside it', async () => {
      open(beside(GROUPS))
      const tech = await find('w-1', /^Technology: 2, 50% of the list, \+2\.0% today on average/)
      expect(tech).toHaveTextContent('+2.0%')
      expect((await bar(/^Technology/)).dataset.way).toBe('up')
      expect((await bar(/^Healthcare/)).dataset.way).toBe('down')
      expect((await bar(/^Staples/)).dataset.way).toBeUndefined()
      const ink = async n => parseInt((await bar(n)).style.getPropertyValue('--ink'), 10)
      expect(await ink(/^Healthcare/)).toBeGreaterThan(await ink(/^Technology/)) // the larger move is the stronger
      expect(asked.flat().find(a => a.kind === 'groups').tint).toBe('chg_pct_1d')
    })
    test('bars already of a number with an up and a down are colored by that number alone', async () => {
      open(beside([GROUPS, { by: 'sector', stat: 'avg', field: 'chg_pct_1d' }]))
      await find('w-1', /^Technology/)
      expect(asked.flat().find(a => a.kind === 'groups').tint).toBeUndefined()
      expect(widget('w-1')).not.toHaveTextContent('Today')
      expect((await bar(/^Healthcare/)).dataset.way).toBe('down')
    })
    test('an answer without it (a server from before) is neutral bars and no empty column', async () => {
      const plain = globalThis.fetch
      globalThis.fetch = vi.fn(async (u, o) => {
        const r = await plain(u, o)
        if (String(u) !== '/api/screener/analyze') return r
        const { answers } = await r.json()
        return { ok: true, json: async () => ({ answers: answers.map(a => (a.groups ? { ...a, groups: a.groups.map(({ tint: _, ...g }) => g) } : a)) }) }
      })
      open(beside(GROUPS))
      await find('w-1', /^Technology: 2, 50% of the list$/)
      expect(widget('w-1')).not.toHaveTextContent('Today')
    })
    test('a spread of moves is red under zero and green over it, and the bar the stock on the chart is in is marked', async () => {
      open(beside([SPREAD, { field: 'rs_rank' }], [SPREAD, { field: 'chg_pct_1d' }]))
      await find('w-1', 'RS rank 90 to 99: 3 stocks')
      const bars = id => [...widget(id).querySelectorAll('path[data-mark], path[class*="stick"]')]
      await waitFor(() => expect(bars('w-1').filter(b => 'mine' in b.dataset)).toHaveLength(1))
      expect(bars('w-1').every(b => !b.dataset.way)).toBe(true) // a rank has no zero to be over
      expect(new Set(bars('w-2').map(b => b.dataset.way))).toEqual(new Set(['up', 'down']))
    })
  })
  test('a figure in percent can leave the stocks that say yes on the list', async () => {
    open(beside(NUMBERS))
    await press('w-1', /^Above 50-day avg: 67%/)
    fireEvent.click(await screen.findByRole('button', { name: 'Show only these stocks' }))
    await shows('NVDA', 'LLY')
  })
  test('a scatter: the arrow keys step through the stocks, Enter puts one on the chart', async () => {
    open(beside([PLOT, { y: 'rs_rank' }]))
    await waitFor(() => expect(widget('w-1')?.querySelector('[data-plot]')).toBeTruthy())
    const plot = widget('w-1').querySelector('[data-plot]')
    fireEvent.keyDown(plot, { key: 'ArrowRight' })
    fireEvent.keyDown(plot, { key: 'ArrowRight' })
    expect(within(plot).getByRole('status')).toHaveTextContent(/^LLY, .*RS rank 91/)
    // A Watchlist on the board listens on the window, and would go down its own list with the same key.
    const heard = vi.fn(); window.addEventListener('keydown', heard)
    fireEvent.keyDown(plot, { key: 'ArrowDown' }); fireEvent.keyDown(plot, { key: 'ArrowUp' })
    expect(heard).not.toHaveBeenCalled()
    fireEvent.keyDown(plot, { key: 'x' })
    window.removeEventListener('keydown', heard)
    expect(heard).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(plot, { key: 'Enter' })
    expect(sym()).toBe('LLY')
  })
  test('a heat map: a stock goes on the chart, a group leaves its stocks on the list', async () => {
    open(beside(HEAT))
    await press('w-1', /^LLY, Change today/)
    expect(sym()).toBe('LLY')
    await press('w-1', 'Healthcare')
    await shows('LLY')
  })
  test('until the open "Change today" is the last session\'s, and says so; nothing is said once prices are live, or of another field', async () => {
    const at = state => { refuse = a => ({ ...analyze(a, found), snapshot_date: '2026-12-24', snapshot: { live: { state } } }) }
    const three = () => beside([HEAT, {}], [NUMBERS, { figures: [{ stat: 'avg', field: 'chg_pct_1d' }, { stat: 'avg', field: 'rs_rank' }] }])
    at('nightly')
    const page = open(three())
    await waitFor(() => expect(widget('w-1')).toHaveTextContent('Change today is as of the Dec 23 close'))
    expect(await find('w-2', /^Average change today: /)).toHaveTextContent(/Market .* · Dec 23 close$/)
    expect(await find('w-2', /^Average RS rank: /)).not.toHaveTextContent('close')
    page.unmount()
    at('live')
    open(three())
    expect(await find('w-2', /^Average change today: \S/)).toHaveTextContent('Market')
    await find('w-1', /^LLY, Change today/)
    expect(document.body).not.toHaveTextContent('Dec 23 close')
  })
  test('a spread or a scatter that gets smaller under the pointer goes on', async () => {
    open(board([LIST, CHART, W('w-1', SPREAD, 8, 0, 8, 10), W('w-2', PLOT, 16, 0, 8, 10), W('w-3', GROUPS, 8, 10, 16, 10, 'A', { by: 'vars_state' })]))
    const bars = () => [...(widget('w-1')?.querySelectorAll('[data-mark]') || [])], plot = () => widget('w-2')?.querySelector('[data-plot]')
    await waitFor(() => expect(bars()).toHaveLength(2)) // RS rank 80 to 100
    await waitFor(() => expect(plot()).toBeTruthy())
    fireEvent.focus(bars()[1])
    fireEvent.keyDown(plot(), { key: 'ArrowRight' }); fireEvent.keyDown(plot(), { key: 'ArrowRight' })
    expect(within(plot()).getByRole('status')).toHaveTextContent(/^LLY/)
    await press('w-3', /^Strong, fading/)
    await shows('AMD')
    await waitFor(() => expect(bars()).toHaveLength(1))
    await waitFor(() => expect(within(plot()).getByRole('status')).toHaveTextContent(/^$/)) // LLY has left the picture
    fireEvent.keyDown(plot(), { key: 'Enter' })
    expect(sym()).toBe('AMD')
  })
  test('a heat map by a field whose words have a comma in them keeps each word whole', async () => {
    open(beside([HEAT, { by: 'vars_state' }]))
    await press('w-1', 'Strong, rising')
    await shows('NVDA', 'LLY')
  })
  test('a heat map says which stocks have no size to draw', async () => {
    open(beside([HEAT, { size: 'eps_growth' }]))
    await find('w-1', /^NVDA, /)
    expect(widget('w-1')).toHaveTextContent('1 stock at or below zero is not drawn')
    expect(inWidget('w-1').queryByRole('button', { name: /^AMD, / })).toBeNull()
  })
  test('another screen beside the list: what is in both, and what is only there', async () => {
    open(beside(COMPARE))
    await waitFor(() => expect(widget('w-1')).not.toBeNull())
    fireEvent.click((await inWidget('w-1').findAllByRole('button', { name: 'Choose a screen' }))[0])
    fireEvent.click(await screen.findByRole('option', { name: TWO.name }))
    const both = within(await inWidget('w-1').findByRole('region', { name: 'In both' }))
    expect(both.getByRole('button', { name: 'NVDA' })).toBeTruthy()
    expect(inWidget('w-1').getByRole('button', { name: `With ${TWO.name}. Change` })).toBeTruthy()
    const there = within(inWidget('w-1').getByRole('region', { name: `Only in ${TWO.name}` }))
    expect(there.getAllByRole('button').map(b => b.textContent)).toEqual(['MU', 'PFE'])
    fireEvent.click(both.getAllByRole('button').find(b => b.hasAttribute('aria-pressed')))
    await shows('NVDA')
    expect(within(line()).queryByRole('button', { name: 'Keep as a filter' })).toBeNull() // names are not a rule
  })
})

describe('which list a widget is about', () => {
  test('one of its own: a press opens that screen in the list, with only that part', async () => {
    open(beside([GROUPS, { of: item(TWO) }]))
    await press('w-1', /^Healthcare: 1/)
    await shows('PFE')
    expect(inWidget('w-r').getByRole('button', { name: new RegExp(TWO.name) })).toHaveTextContent('3')
    expect(line()).toHaveTextContent('1 of 3')
  })
  test('one of its own is drawn whole, whatever is on show of the list beside it', async () => {
    open(beside(GROUPS, [GROUPS, { of: item(TWO) }]))
    await find('w-2', /^Healthcare: 1/)
    await press('w-1', /^Technology/)
    await shows('NVDA', 'AMD')
    await settle(50)
    await find('w-2', /^Healthcare: 1/)
    expect(asked.flat().filter(a => a.spec.only && JSON.stringify(a.spec.filters) === JSON.stringify(TWO.spec.filters))).toEqual([])
  })
  test('one of its own opens as it was drawn, not with the quick choices remembered for that screen', async () => {
    const picky = { ...TWO, controls: [{ id: 'size', label: 'Size', keys: ['price'], options: [{ id: 'any', label: 'Any', default: true, filters: [] }, { id: 'big', label: 'Big', filters: [{ key: 'price', op: 'gte', min: 50 }] }] }] }
    net.starters = [ONE, picky]
    open({ ...beside([GROUPS, { of: item(TWO) }]), [RS_CONTROLS_PREF]: JSON.stringify({ [TWO.id]: { size: 'big' } }) })
    await press('w-1', /^Healthcare: 1/)
    await shows('PFE')
    expect(pressed('w-1')).toEqual([expect.stringMatching(/^Healthcare/)])
    await press('w-1', /^Healthcare: 1/)
    await shows('MU', 'NVDA', 'PFE')
  })
  test('without a list on its colour it offers one', async () => {
    open(board([CHART, W('w-1', GROUPS, 8, 0, 16, 10)]))
    await press('w-1', 'Add a Results widget')
    await waitFor(() => expect(document.querySelectorAll('[data-widget-id]')).toHaveLength(3))
    await waitFor(() => expect(inWidget('w-1').queryByRole('button', { name: 'Add a Results widget' })).toBeNull())
  })
  test('a list on a past day is not drawn as today, and goes back with a press', async () => {
    net.prefs = {}
    open(board([{ ...LIST, opts: { ...keep(ONE), asOf: '2026-12-01' } }, CHART, W('w-1', GROUPS, 8, 0, 16, 10)]))
    await press('w-1', 'Back to today')
    await find('w-1', /^Technology: 2/)
  })
})

describe('when it does not work', () => {
  test('while the fields or the answer are on their way it says it is loading', async () => {
    let go
    const was = globalThis.fetch, held = new Promise(r => { go = r })
    globalThis.fetch = vi.fn(async (u, o) => { if (String(u).startsWith('/api/screener/meta')) await held; return was(u, o) })
    open(beside(GROUPS))
    await shows('NVDA', 'LLY', 'AMD')
    expect(widget('w-1')).toHaveTextContent('Loading')
    go()
    await find('w-1', /^Technology: 2/)
    expect(widget('w-1')).not.toHaveTextContent('Loading')
  })
  test('a failure is said, with a way to ask again', async () => {
    refuse = { status: 503 }
    open(beside(GROUPS))
    expect(await find('w-1', 'Retry')).toBeTruthy()
    refuse = null
    await press('w-1', 'Retry')
    await find('w-1', /^Technology: 2/)
  })
  test('a figure too', async () => {
    refuse = { status: 503 }
    open(beside([NUMBERS, { figures: [{ stat: 'avg', field: 'rs_rank' }] }]))
    expect(await find('w-1', /^Average RS rank: Not available/)).not.toHaveTextContent('Not available') // Retry stands there
    fireEvent.click(await find('w-1', 'Retry: Average RS rank'))
    await waitFor(() => expect(asked.length).toBeGreaterThan(1))
    refuse = null
    await press('w-1', 'Retry: Average RS rank')
    await find('w-1', /^Average RS rank: 91/)
    expect(inWidget('w-1').queryByRole('button', { name: /^Retry/ })).toBeNull()
  })
  test('a figure that cannot be worked out says so, and offers nothing to press', async () => {
    refuse = a => (a.field === 'rs_rank' ? { error: 'not a field this can be worked out for' } : null)
    open(beside([NUMBERS, { figures: [{ stat: 'count', field: null }, { stat: 'avg', field: 'rs_rank' }] }]))
    await waitFor(() => expect(inWidget('w-1').getByRole('button', { name: /^Average RS rank: Not available/ })).toHaveTextContent('Not available'))
    expect(inWidget('w-1').queryByRole('button', { name: /^Retry/ })).toBeNull()
  })
  test('the field a spread marks is read beside the list, where a field that is not there costs the list nothing', async () => {
    open(beside([SPREAD, { field: 'dist_52w_high_pct' }]))
    await shows('NVDA', 'LLY', 'AMD')
    await waitFor(() => expect(scanned.at(-1).also).toEqual(['dist_52w_high_pct']))
    expect(scanned.every(s => !s.columns.includes('dist_52w_high_pct'))).toBe(true)
  })
  test('one question that cannot be answered leaves the widgets beside it alone', async () => {
    refuse = a => (a.kind === 'groups' ? { error: 'not a field this can be worked out for' } : null)
    open(beside(GROUPS, SPREAD))
    await waitFor(() => expect(widget('w-1')).toHaveTextContent('This cannot be worked out here.'))
    expect(inWidget('w-1').queryByRole('button', { name: 'Retry' })).toBeNull() // asking again would say the same
    await find('w-2', 'RS rank 90 to 99: 2 stocks')
  })
})

describe('matches by day', () => {
  // Dec 16 is not on file, more stocks are from Dec 17 on, and Dec 22 is what today's list still shows.
  const day = (d, n, over) => ({ d: `2026-12-${d}`, n, of: 3550, new: 0, gone: 0, news: [], gones: [], since: `2026-12-${d - 1}`, ...over })
  const FULL = { live: '2026-12-22', left: 0, days: [
    day(14, 40), day(15, 42, { new: 3, gone: 1, news: ['LLY', 'AMD', 'MU'], gones: ['PFE'] }), { d: '2026-12-16', n: null },
    { d: '2026-12-17', n: 80, of: 10880, cut: 3550 }, { ...day(18, 81, { new: 30, gone: 29, news: ['NVDA'], gones: ['PFE'] }), of: 10880 }, day(21, 82), day(22, 82)] }
  let days, past
  beforeEach(() => {
    days = []; past = []
    FULL.next = []
    const plain = globalThis.fetch
    globalThis.fetch = vi.fn(async (u, o) => {
      const url = String(u)
      if (url === '/api/screener/asof/info') return { ok: true, json: async () => ({ earliest: '2006-01-03', latest: '2026-12-22', sessions: 9 }) }
      if (url === '/api/screener/asof') { const b = JSON.parse(o.body); past.push([b.date, b.spec.filters]); return { ok: true, json: async () => ({ state: 'done', result: { requested: b.date, session: b.date, universe: 3000, total: 2, entry: b.date, entry_rule: 'next_session_close', rows: [{ ticker: 'OLD1', price: 5 }] } }) } }
      if (url !== '/api/screener/days') return plain(u, o)
      days.push(JSON.parse(o.body))
      const { next, ...full } = FULL, now = next.shift() || full
      return now.status ? { ok: false, status: now.status, json: async () => ({}) } : { ok: true, json: async () => now }
    })
  })
  const picture = async (id = 'w-1') => { await waitFor(() => expect(widget(id)?.querySelector('[data-days]')).toBeTruthy()); return widget(id).querySelector('[data-days]') }
  const over = (el, i) => ({ clientX: 34 + (1200 - 44) / FULL.days.length * (i + 0.5), clientY: 100 })
  const said = id => widget(id).querySelector('[data-days] [role="status"]').textContent
  const asOf = async () => (await savedOpts('w-r'))?.asOf
  const strip = (id = 'w-1') => inWidget(id).getByRole('region', { name: /^New and gone on/ })

  test('counts the whole screen, says what is missing and where the archive grew, and is not asked twice', async () => {
    open(beside(DAYS))
    const el = await picture()
    expect(days).toEqual([{ spec: { filters: ONE.spec.filters }, days: 63 }])
    expect([...el.querySelectorAll('[data-day]')].map(b => b.dataset.day.slice(-2))).toEqual(['14', '15', '17', '18', '21', '22'])
    expect(widget('w-1')).toHaveTextContent('10,880 stocks on file from Dec 17, 3,550 before')
    expect(widget('w-1')).toHaveTextContent('1 day not on file')
    for (const [i, words] of [[1, 'Tue, Dec 15, 2026: 42 stocks. 3 new, 1 gone since Dec 14'], [2, 'Wed, Dec 16, 2026: Not on file'], [3, 'Thu, Dec 17, 2026: 80 stocks. 10,880 stocks on file, 3,550 the day before, so none is called new or gone']]) {
      fireEvent.pointerMove(el, over(el, i))
      expect(said('w-1')).toBe(words)
    }
    await settle(1100)
    expect(days).toHaveLength(1)
  })
  test('days from before the archive began are not drawn as gaps: the picture starts at the first one on file', async () => {
    const none = d => ({ d: `2026-12-${d}`, n: null })
    FULL.next = [{ ...FULL, days: [none('09'), none(10), none(11), ...FULL.days] }]
    open(beside(DAYS))
    const el = await picture()
    expect(widget('w-1')).toHaveTextContent('No day before Dec 14 is on file')
    expect(widget('w-1')).toHaveTextContent('1 day not on file') // the gap inside it is still said
    fireEvent.pointerMove(el, over(el, 1))
    expect(said('w-1')).toMatch(/^Tue, Dec 15/)
  })
  test('the day the list is on is the marked one: today when it is on no other', async () => {
    open(beside(DAYS))
    const el = await picture()
    expect([...el.querySelectorAll('[data-day][data-on]')].map(b => b.dataset.day)).toEqual(['2026-12-22'])
  })
  test('while days are still being counted it draws what there is, says how many are left, and asks on', async () => {
    const wait = d => ({ d, n: null, wait: true })
    FULL.next = [{ days: FULL.days.map(d => wait(d.d)), left: 6 }, { days: [wait('2026-12-14'), ...FULL.days.slice(1)], left: 1 }]
    open(beside(DAYS))
    await waitFor(() => expect(widget('w-1')).toHaveTextContent('Counting the past days.'))
    const el = await picture()
    expect(widget('w-1')).toHaveTextContent('Counting, 1 day to go')
    fireEvent.pointerMove(el, over(el, 0))
    expect(said('w-1')).toBe('Mon, Dec 14, 2026: Still being counted')
    await waitFor(() => expect(widget('w-1')).not.toHaveTextContent('Counting'), { timeout: 3000 })
    expect(days).toHaveLength(3)
  })
  test('a count that failed is said, asks no more by itself, and is asked again with Retry', async () => {
    FULL.next = [{ days: [{ d: '2026-12-14', n: null, wait: true }, ...FULL.days.slice(1)], left: 1, failed: true }]
    open(beside(DAYS))
    await picture()
    expect(widget('w-1')).toHaveTextContent('1 day could not be counted')
    await settle(1100)
    expect(days).toHaveLength(1)
    await press('w-1', 'Retry')
    await waitFor(() => expect(widget('w-1')).not.toHaveTextContent('could not be counted'))
    expect(days).toHaveLength(2)
  })
  test('a count that failed before the first day was in says so in the picture', async () => {
    FULL.next = [{ days: FULL.days.map(d => ({ d: d.d, n: null, wait: true })), left: 7, failed: true }]
    open(beside(DAYS))
    await waitFor(() => expect(widget('w-1')).toHaveTextContent('The past days could not be counted just now.'))
    expect(inWidget('w-1').getAllByRole('button', { name: 'Retry' })).toHaveLength(1)
    await press('w-1', 'Retry')
    await picture()
  })
  test('a rule without history is named, and nothing is drawn as none', async () => {
    FULL.next = [{ days: [], left: 0, refused: [{ key: 'vars_state', label: 'RS State', reason: 'has no history' }, { key: 'scan', label: 'another saved scan', reason: 'x' }] }]
    open(beside(DAYS))
    await waitFor(() => expect(widget('w-1')).toHaveTextContent('This screen cannot be counted on past days. There is no history of volatility-adjusted RS vs SPY and another saved scan.'))
    expect(widget('w-1').querySelector('[data-days]')).toBeNull()
  })
  test('a day pressed is the day the list is on; the picture and its choices stay; pressed again it is today', async () => {
    open(beside(DAYS, NUMBERS))
    const el = await picture()
    expect(strip()).toHaveAccessibleName('New and gone on Dec 22, 2026')
    fireEvent.click(el, over(el, 1))
    await waitFor(() => expect(past).toEqual([['2026-12-15', ONE.spec.filters]]))
    expect(await asOf()).toBe('2026-12-15')
    expect(widget('w-1').querySelector('[data-day="2026-12-15"]').dataset.on).toBe('')
    expect(strip()).toHaveTextContent('Dec 153 new, 1 gone since Dec 14')
    expect(await find('w-1', 'Last: 3 months. Change')).toBeInTheDocument()
    expect(widget('w-2')).toHaveTextContent('is showing Dec 15, 2026. This draws today\'s list.')
    fireEvent.click(within(strip()).getByRole('button', { name: 'MU' })) // it is on the list of neither day here
    await waitFor(() => expect(sym()).toBe('MU'))
    fireEvent.click(el, over(el, 1))
    await shows('NVDA', 'LLY', 'AMD')
    await waitFor(async () => expect(await asOf()).toBeUndefined())
    expect(days).toHaveLength(1)
  })
  test('a day not on file cannot be opened; the one today\'s list still shows is today', async () => {
    open(beside(DAYS))
    const el = await picture()
    fireEvent.click(el, over(el, 2))
    fireEvent.click(el, over(el, 6))
    await settle(80)
    expect([past, listed()]).toEqual([[], ['NVDA', 'LLY', 'AMD']])
  })
  test('the arrow keys step through the days, Enter opens one', async () => {
    open(beside(DAYS))
    const el = await picture()
    for (const key of ['End', 'ArrowLeft', 'ArrowLeft']) fireEvent.keyDown(el, { key })
    expect(said('w-1')).toMatch(/^Fri, Dec 18, 2026/)
    fireEvent.keyDown(el, { key: 'Enter' })
    await waitFor(() => expect(past.map(p => p[0])).toEqual(['2026-12-18']))
    expect(strip()).toHaveTextContent('and 28 more')
  })
  test('a screen of its own opens in the list, on the day pressed', async () => {
    open(beside([DAYS, { of: item(TWO) }]))
    const el = await picture()
    expect(days[0].spec).toEqual({ filters: TWO.spec.filters })
    fireEvent.click(el, over(el, 1))
    await waitFor(() => expect(past.at(-1)).toEqual(['2026-12-15', TWO.spec.filters]))
    expect(await inWidget('w-r').findByRole('button', { name: new RegExp(TWO.name) })).toBeInTheDocument()
    expect(widget('w-1').querySelector('[data-day="2026-12-15"]').dataset.on).toBe('')
    expect(past.every(p => JSON.stringify(p[1]) === JSON.stringify(TWO.spec.filters))).toBe(true)
  })
  test('with only part of the list on show it still counts the whole screen, and says so', async () => {
    open(beside(GROUPS, DAYS))
    await picture('w-2')
    await press('w-1', /^Technology/)
    await shows('NVDA', 'AMD')
    await waitFor(() => expect(widget('w-2')).toHaveTextContent('Of the whole screen, not only the part on show'))
    expect(days).toHaveLength(1)
  })
  test('a screen cut to its best 50 finds 50 every day, so it starts with the ones new and gone', async () => {
    const spec = { ...ONE.spec, rank: { by: 'rs_rank', top_n: 50 } }
    open(beside([DAYS, { of: { id: 'best', name: 'Best 50', kind: 'saved', spec } }]))
    const el = await picture()
    expect([...el.querySelectorAll('[data-kind="new"]')].map(b => b.dataset.day.slice(-2))).toEqual(['15', '18'])
    expect(el.querySelectorAll('[data-kind="gone"]')).toHaveLength(2)
    await press('w-1', 'Show: New and gone. Change')
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Stocks found' }))
    await waitFor(() => expect(widget('w-1').querySelectorAll('[data-kind="found"]')).toHaveLength(6))
    expect((await savedOpts('w-1')).show).toBe('found')
  })
})
