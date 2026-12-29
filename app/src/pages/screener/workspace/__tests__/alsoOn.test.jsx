// "Why it's here" names the other ready-made lists the stock is on, and opening one of them keeps the stock.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../../charts/widgets/ChartWidget', () => ({ default: () => null }))
vi.mock('../../../../components/StockChart', () => ({ default: () => null }))
vi.mock('../../../charts/grid/MultiChartGrid', () => ({ default: () => null }))
vi.mock('../../../Watchlists', () => ({ default: () => null }))
vi.mock('../../shell/ScannerShell', () => ({ default: () => null }))
vi.mock('../../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../../../../hooks/useNeighborWarm', () => ({ useNeighborWarm: () => {} }))
vi.mock('../../../../utils/prefetchBars', () => ({ prefetchBars: () => {}, prefetchBarsToIDB: () => {}, warmMemFromIDB: () => {}, prewarmVisibleList: () => {}, prefetchListDeep: () => {} }))
import ScreenerWorkspace from '../ScreenerWorkspace'
import { AuthContext } from '../../../../context/AuthContext'
import { __resetRevisionStateForTests } from '../../../../hooks/usePreferences'
import { __resetCountCache } from '../../focus/useLazyCounts'
import { installFetch, net, pin, resetNet, scanBodies } from '../../focus/__tests__/rsHarness'
import { ON_LISTS_URL, SEVERAL_LISTS, listsOf } from '../../hooks/useOnLists'
import { WORKSPACE_PREF } from '../boardModel'
import { RESULTS, WHY } from '../widgetTypes'
import { SCREENER_BOARD_CHUNKS, preloadLazyChunks } from '../../../../testing/lazyChunks'

preloadLazyChunks(...SCREENER_BOARD_CHUNKS)

const starter = (id, name, key, more = {}) => ({ id, name, description: `${name}, in a sentence`, group: 'Momentum leaders', spec: { filters: [{ key, op: 'gte', min: 1 }], sort: { key: 'rs_rank', dir: 'desc' }, view: 'bases' }, ...more })
const NEAR = starter('starter_near_buy_point', 'Near a buy point', 'rs_rank')
const EARN = starter('starter_earnings_leaders', 'Earnings leaders', 'eps_yoy_last')
const TREND = starter('starter_trend_template', 'Trend template', 'price')
const MANY = starter(SEVERAL_LISTS, 'On several lists', 'on_lists')
const GONE = starter('starter_old', 'An old list', 'price', { hidden: true })
const row = (ticker, over = {}) => ({ ticker, company: `${ticker} Inc`, price: 50, chg_pct_1d: 1, rs_rank: 90, base_render: 'Flat Base', on_lists: 3, ...over })
const ANSWER = { lists: [NEAR, EARN, TREND, GONE, { id: 'starter_unknown', name: 'Not in this menu' }].map(({ id, name }) => ({ id, name })), on: { AAA: [0], BBB: [0, 1, 2, 3, 4], CCC: [0, 2] } }

let answer, asked
const W = (id, type, x, y, w, h, opts) => ({ id, type, x, y, w, h, color: 'A', ...(opts ? { opts } : {}) })
const size = { clientWidth: 1200, clientHeight: 800 }
const real = Object.fromEntries(Object.keys(size).map(k => [k, Object.getOwnPropertyDescriptor(Element.prototype, k)]))
const board = (item, ...more) => { net.prefs = { [WORKSPACE_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: {}, boards: [{ id: 'b-1', name: 'Mine', preset: null, changed: true,
  widgets: [W('w-r', RESULTS, 0, 0, 10, 10, { spec: item.spec, screen: { id: item.id, name: item.name, kind: 'starter', spec: item.spec } }), W('w-y', WHY, 0, 10, 10, 10), ...more] }] }) } }
beforeEach(() => {
  __resetCountCache(); __resetRevisionStateForTests(); localStorage.clear(); sessionStorage.clear(); resetNet()
  for (const [k, value] of Object.entries(size)) Object.defineProperty(Element.prototype, k, { configurable: true, get: () => value })
  net.starters = [MANY, NEAR, EARN, TREND, GONE]
  net.scan = body => (body.filters.some(f => f.key === 'eps_yoy_last') ? ['CCC', 'DDD', 'BBB'] : body.filters.some(f => f.key === 'price') ? ['DDD', 'EEE'] : ['AAA', 'BBB', 'CCC']).map(t => row(t))
  answer = ANSWER; asked = 0
  board(NEAR)
  pin([NEAR.id])
  installFetch()
  const rest = globalThis.fetch
  globalThis.fetch = vi.fn((u, o) => { if (String(u) !== ON_LISTS_URL) return rest(u, o); asked++; return Promise.resolve(answer ? { ok: true, status: 200, json: async () => answer } : { ok: false, status: 502, json: async () => ({}) }) })
})
afterEach(async () => { await act(() => new Promise(r => setTimeout(r, 550))); for (const [k, d] of Object.entries(real)) if (d) Object.defineProperty(Element.prototype, k, d) })

const open = () => render(
  <MemoryRouter><AuthContext.Provider value={{ user: { id: 'member-a' } }}>
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><ScreenerWorkspace /></SWRConfig>
  </AuthContext.Provider></MemoryRouter>)
const pickStock = async t => { fireEvent.click(await screen.findByTestId(`focus-row-${t}`)); return screen.findByRole('region', { name: `${t} details` }) }
const names = group => within(group).getAllByRole('button').map(b => b.textContent)
const picked = () => screen.getAllByRole('option', { selected: true }).map(r => r.dataset.testid)

describe('the line', () => {
  test('names the other lists in the menu\'s order: not the open one, not one the menu does not offer', async () => {
    open()
    const card = await pickStock('BBB')
    const also = await within(card).findByRole('group', { name: 'Also on' })
    expect(also).toHaveTextContent(/^Also on Earnings leaders · Trend template$/)
    expect(names(also)).toEqual(['Earnings leaders', 'Trend template'])
    expect(within(also).getByRole('button', { name: 'Earnings leaders' })).toHaveAttribute('title', 'Earnings leaders, in a sentence')
    // what the stock is, then where else it is, then the rules it met
    const parts = [...also.parentElement.parentElement.children].map(e => e.className.replace(/^_?([A-Za-z]+).*/, '$1'))
    expect(parts).toEqual(['dHead', 'dTags', 'dAlso', 'dWhy'])
  })
  test('is not there for a stock on the open list alone, and one answer serves every stock and every card', async () => {
    board(NEAR, W('w-y2', WHY, 10, 10, 10, 10))
    open()
    fireEvent.click(await screen.findByTestId('focus-row-CCC'))
    await waitFor(() => expect(screen.getAllByRole('group', { name: 'Also on' })).toHaveLength(2))
    await pickStock('AAA').catch(() => {}) // two cards now name it
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Also on' })).toBeNull())
    expect(asked).toBe(1)
  })
  test('is left out when the answer does not come, and the card stays', async () => {
    answer = null
    open()
    const card = await pickStock('BBB')
    await waitFor(() => expect(asked).toBeGreaterThan(0))
    expect(within(card).queryByRole('group')).toBeNull()
    expect(within(card).getAllByRole('listitem').length).toBeGreaterThan(0)
  })
})

describe('pressing a name', () => {
  test('opens that list in the same widget, on the same stock', async () => {
    open()
    const card = await pickStock('BBB')
    fireEvent.click(await within(card).findByRole('button', { name: 'Earnings leaders' }))
    await screen.findByTestId('focus-row-DDD')
    expect(scanBodies().at(-1).filters).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'eps_yoy_last' })]))
    expect(picked()).toEqual(['focus-row-BBB']) // third in this list, not its first
    const now = screen.getByRole('region', { name: 'BBB details' })
    expect(names(within(now).getByRole('group', { name: 'Also on' }))).toEqual(['Near a buy point', 'Trend template'])
  })
  test('a stock that has left that list meanwhile leaves its first one picked, and the next list starts at its own first', async () => {
    open()
    const card = await pickStock('BBB')
    fireEvent.click(await within(card).findByRole('button', { name: 'Trend template' }))
    await screen.findByTestId('focus-row-EEE')
    expect(picked()).toEqual(['focus-row-DDD'])
  })
})

test('on the list made of it, the card says how many, and each row does', async () => {
  board(MANY)
  open()
  const card = await pickStock('BBB')
  const on = await within(card).findByRole('group', { name: 'On 3 lists' })
  expect(names(on)).toEqual(['Near a buy point', 'Earnings leaders', 'Trend template'])
  expect(screen.getByTestId('focus-row-BBB')).toHaveTextContent('3 lists')
  expect(screen.getByRole('group', { name: 'Columns of the list' })).toHaveTextContent('Lists')
})

test('a list is only named when the menu has it to open', () => {
  expect(listsOf(ANSWER, 'BBB', [EARN, GONE, NEAR]).map(s => s.name)).toEqual(['Near a buy point', 'Earnings leaders'])
  expect(listsOf(ANSWER, 'BBB', [EARN, NEAR], EARN.id).map(s => s.name)).toEqual(['Near a buy point'])
  expect(listsOf(ANSWER, 'ZZZ', [EARN])).toEqual([])
  expect(listsOf(null, 'BBB', [EARN])).toEqual([])
  expect(listsOf(ANSWER, 'BBB', undefined)).toEqual([])
})
