// How a stock's group moves today: said on its card, and over the rows of the list that stands in the order of the groups.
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
import { META, installFetch, net, pin, resetNet, scanBodies } from '../../focus/__tests__/rsHarness'
import { GROUP_FIELDS } from '../../focus/itsGroup'
import { WORKSPACE_PREF } from '../boardModel'
import { RESULTS, WHY } from '../widgetTypes'
import { SCREENER_BOARD_CHUNKS, preloadLazyChunks } from '../../../../testing/lazyChunks'

preloadLazyChunks(...SCREENER_BOARD_CHUNKS)

const starter = (id, name, filters, sort, more = {}) => ({ id, name, description: `${name}, in a sentence`, group: 'Momentum leaders', spec: { filters, sort }, ...more })
const NEAR = starter('starter_near_buy_point', 'Near a buy point', [{ key: 'rs_rank', op: 'gte', min: 90 }], { key: 'rs_rank', dir: 'desc' })
const BEST = starter('starter_strongest_groups', 'Strongest groups today', [{ key: 'group_place_1d', op: 'lte', max: 5 }], { key: 'group_place_1d', dir: 'asc' },
  { empty: { text: 'No group is rising together right now. A group counts when 3 in 4 of its stocks are up.' } })
const ALONE = starter('starter_on_their_own', 'Moving on their own today', [{ key: 'chg_pct_1d', op: 'gte', min: 4 }, { key: 'group_chg_1d', op: 'lt', max: 1 }], { key: 'vs_group_1d', dir: 'desc' })
const group = (name, chg, n, up, place = null) => ({ group_name: name, group_chg_1d: chg, group_n: n, group_up: up, group_down: n - up, group_place_1d: place })
const QUANTUM = group('Quantum Computing', -5.1, 5, 0), CHIPS = group('Semiconductor Equipment', 2.03, 20, 19, 1), SHIPS = group('Shipping', 1.46, 22, 20, 3)
const row = (ticker, over = {}) => ({ ticker, company: `${ticker} Inc`, price: 50, chg_pct_1d: 1, rs_rank: 90, base_render: 'Flat Base', ...over })

const W = (id, type, x, y, w, h, opts) => ({ id, type, x, y, w, h, color: 'A', ...(opts ? { opts } : {}) })
const size = { clientWidth: 1200, clientHeight: 800 }
const real = Object.fromEntries(Object.keys(size).map(k => [k, Object.getOwnPropertyDescriptor(Element.prototype, k)]))
// `sort`: the member's own order on that list, as the widget keeps it
const board = (item, { opts = {}, card = true, sort = item.spec.sort } = {}) => { net.prefs = { [WORKSPACE_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: {}, boards: [{ id: 'b-1', name: 'Mine', preset: null, changed: true,
  widgets: [W('w-r', RESULTS, 0, 0, 10, 10, { spec: { ...item.spec, sort }, screen: { id: item.id, name: item.name, kind: 'starter', spec: item.spec }, ...opts }), ...(card ? [W('w-y', WHY, 0, 10, 10, 10)] : [])] }] }) } }
const asks = (body, key) => body.filters.find(f => f.key === key)
beforeEach(() => {
  __resetCountCache(); __resetRevisionStateForTests(); localStorage.clear(); sessionStorage.clear(); resetNet()
  for (const [k, value] of Object.entries(size)) Object.defineProperty(Element.prototype, k, { configurable: true, get: () => value })
  net.starters = [BEST, ALONE, NEAR]
  net.scan = body => (asks(body, 'group_place_1d') ? [row('LRCX', CHIPS), row('AMAT', CHIPS), row('KLAC', { ...CHIPS, chg_pct_1d: -1 }), row('FRO', SHIPS), row('ZIM', SHIPS)]
    : asks(body, 'group_name') ? [row('IONQ', QUANTUM), row('QBTS', QUANTUM), row('RGTI', QUANTUM)]
      : asks(body, 'group_chg_1d') ? [row('AAA', { ...SHIPS, group_chg_1d: 0.2 }), row('BBB', { ...SHIPS, group_chg_1d: -0.04 })]
        : [row('AAPL', { group_name: null, group_chg_1d: null, group_n: null }), row('QBTS', QUANTUM), row('FRO', SHIPS)])
  board(NEAR)
  pin([NEAR.id])
  installFetch()
})
afterEach(async () => { await act(() => new Promise(r => setTimeout(r, 550))); for (const [k, d] of Object.entries(real)) if (d) Object.defineProperty(Element.prototype, k, d) })

const open = () => render(
  <MemoryRouter><AuthContext.Provider value={{ user: { id: 'member-a' } }}>
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><ScreenerWorkspace /></SWRConfig>
  </AuthContext.Provider></MemoryRouter>)
const pickStock = async t => { fireEvent.click(await screen.findByTestId(`focus-row-${t}`)); return screen.findByRole('region', { name: `${t} details` }) }
const its = card => within(card).queryByRole('group', { name: 'Its group today' })
const picked = () => screen.getAllByRole('option', { selected: true }).map(r => r.dataset.testid)
// the list from the top: a heading as its words, a stock as its symbol
const listed = () => [...screen.getByLabelText('Screen results').children].filter(e => !e.matches('[data-list-head], [aria-hidden="true"]')).map(e => e.dataset.testid?.replace('focus-row-', '') || e.textContent)

describe('on the card', () => {
  test('its group, how it moves and how many of its stocks do, for the stock picked', async () => {
    open()
    let card = await pickStock('QBTS')
    expect(its(card)).toHaveTextContent(/^Its group Quantum Computing\s*−5\.1% · 5 of 5 down today$/)
    expect(within(its(card)).getByText('−5.1%').className).toMatch(/down/)
    card = await pickStock('FRO')
    expect(its(card)).toHaveTextContent(/^Its group Shipping\s*\+1\.5% · 20 of 22 up today$/)
    expect(within(its(card)).getByText('+1.5%').className).toMatch(/up/)
    expect(within(its(card)).getByText('+1.5%').parentElement.textContent, 'the number and its words wrap as one').toBe('+1.5% · 20 of 22 up today')
    expect(its(await pickStock('AAPL')), 'a stock without a group').toBeNull()
  })
  test('a theme that is the group is said once, one that is not beside it', async () => {
    net.themes = { QBTS: 'Quantum Computing', FRO: 'Tankers' }
    open()
    let card = await pickStock('QBTS')
    await waitFor(() => expect(fetch.mock.calls.some(([u]) => String(u).startsWith('/api/watchlists/themes-batch'))).toBe(true))
    await act(() => new Promise(r => setTimeout(r, 50)))
    expect(within(card).getAllByText('Quantum Computing')).toHaveLength(1)
    card = await pickStock('FRO')
    expect(await within(card).findByText('Tankers')).toBeInTheDocument()
    expect(within(card).getByText('Shipping')).toBeInTheDocument()
  })
  test('the list reads it with its own rows, and only where a card shows it', async () => {
    open()
    await pickStock('QBTS')
    expect(scanBodies().at(-1).also).toEqual([...GROUP_FIELDS].sort())
    expect(scanBodies().at(-1).columns).not.toContain('group_name')
  })
  test('a board without the card asks nothing more', async () => {
    board(NEAR, { card: false })
    open()
    await screen.findByTestId('focus-row-QBTS')
    expect(scanBodies().at(-1)).not.toHaveProperty('also')
  })
  test('its name opens exactly the stocks it speaks of, on the same stock, and is then a plain word', async () => {
    open()
    const card = await pickStock('QBTS')
    fireEvent.click(within(its(card)).getByRole('button', { name: 'Quantum Computing' }))
    await screen.findByTestId('focus-row-IONQ')
    expect(scanBodies().at(-1)).toMatchObject({ sort: { key: 'chg_pct_1d', dir: 'desc' }, filters: [
      { key: 'group_name', op: 'in', values: ['Quantum Computing'] }, { key: 'price', op: 'gte', min: 5 }, { key: 'dollar_vol_30d', op: 'gte', min: 10000000 }, { key: 'security_type', op: 'not_in', values: ['ETF'] }] })
    expect(picked()).toEqual(['focus-row-QBTS']) // second in this list, not its first
    expect(screen.getAllByText('Quantum Computing').length).toBeGreaterThan(1) // the list is called by it
    const now = its(screen.getByRole('region', { name: 'QBTS details' }))
    expect(now).toHaveTextContent('Its group Quantum Computing')
    expect(within(now).queryByRole('button')).toBeNull()
  })
})

describe('before the open, when the prices move and the groups are still as they closed', () => {
  const answers = state => { const rows = net.scan; net.scan = body => ({ rows: rows(body), total: 5, says: { snapshot_date: '2026-12-29', snapshot: { live: { state } } } }) }
  test('the card and every heading name the day', async () => {
    answers('nightly')
    board(BEST)
    open()
    const card = await pickStock('FRO')
    expect(within(card).getByRole('group', { name: 'Its group today' })).toHaveTextContent(/\+1\.5% · 20 of 22 up on Mon$/)
    expect(listed().filter(l => / of /.test(l))).toEqual(['Semiconductor Equipment+2.0%19 of 20 up Mon', 'Shipping+1.5%20 of 22 up Mon'])
  })
  test('and none once the prices are live', async () => {
    answers('live')
    board(BEST)
    open()
    expect(its(await pickStock('FRO'))).toHaveTextContent(/20 of 22 up today$/)
    expect(listed().filter(l => / of /.test(l))).toEqual(['Semiconductor Equipment+2.0%19 of 20 up', 'Shipping+1.5%20 of 22 up'])
  })
})

describe('the list in the order of the groups', () => {
  const HEADED = ['Semiconductor Equipment+2.0%19 of 20 up', 'LRCX', 'AMAT', 'KLAC', 'Shipping+1.5%20 of 22 up', 'FRO', 'ZIM']
  test.each(['line', 'two', 'compact', 'cards', 'table'])('stands under their names, each with its change and how many are up (%s)', async rows => {
    board(BEST, { opts: { rows } })
    open()
    await screen.findByTestId('focus-row-FRO')
    expect(listed()).toEqual(HEADED)
    expect(within(screen.getByLabelText('Screen results')).getByText('+2.0%').className).toMatch(/up/)
    expect(scanBodies().at(-1).columns).toEqual(expect.arrayContaining(GROUP_FIELDS))
  })
  const NONE = { group_name: null, group_chg_1d: null, group_n: null, group_place_1d: null }, SOFT = group('Software', 0.4, 9, 5)
  test('any other list in that order: the stocks of no rising group share one heading', async () => {
    board(NEAR, { sort: { key: 'group_place_1d', dir: 'asc' } })
    net.scan = () => [row('LRCX', CHIPS), row('FRO', SHIPS), row('QBTS', QUANTUM), row('AAPL', NONE), row('SAP', SOFT)]
    open()
    await screen.findByTestId('focus-row-SAP')
    expect(listed()).toEqual(['Semiconductor Equipment+2.0%19 of 20 up', 'LRCX', 'Shipping+1.5%20 of 22 up', 'FRO', 'Not in a rising group', 'QBTS', 'AAPL', 'SAP'])
    expect(scanBodies().at(-1).columns).toEqual(expect.arrayContaining([...GROUP_FIELDS, 'group_place_1d']))
  })
  const knows = (key, label) => { net.meta = { ...META, filters: [...META.filters, { key, column: key, label, category: 'technical', type: 'range', presets: [{ label: 'Any' }] }] } }
  test('any list goes under its groups from its sort menu, rising or not, the strongest first', async () => {
    knows('group_chg_1d', 'Group Today')
    open()
    await screen.findByTestId('focus-row-QBTS')
    net.scan = () => [row('FRO', SHIPS), row('SAP', SOFT), row('NOW', SOFT), row('QBTS', QUANTUM), row('AAPL', NONE)]
    fireEvent.click(await screen.findByRole('button', { name: /^Sort: / }))
    fireEvent.click(await within(screen.getByRole('menu', { name: /^Sort: / })).findByRole('menuitem', { name: 'Its group today' }))
    await screen.findByTestId('focus-row-SAP')
    expect(scanBodies().at(-1).sort).toEqual({ key: 'group_chg_1d', dir: 'desc' })
    expect(listed()).toEqual(['Shipping+1.5%20 of 22 up', 'FRO', 'Software+0.4%5 of 9 up', 'SAP', 'NOW', 'Quantum Computing−5.1%5 of 5 down', 'QBTS', 'No group', 'AAPL'])
  })
  test.each(['its column', 'the sort menu'])('on a list with that column, the place starts with the first (%s)', async from => {
    knows('group_place_1d', "Group's Place Today")
    const cols = ['price', 'group_place_1d'], mine = { ...NEAR, spec: { ...NEAR.spec, columns: cols } }
    net.starters = [mine]
    board(mine, { opts: { rows: 'table', cols } })
    open()
    await screen.findByTestId('focus-row-QBTS')
    if (from === 'its column') fireEvent.click(screen.getAllByRole('columnheader').find(h => /^Group Place/.test(h.textContent)).querySelector('button'))
    else {
      fireEvent.click(await screen.findByRole('button', { name: /^Sort: / }))
      fireEvent.click(await within(screen.getByRole('menu', { name: /^Sort: / })).findByRole('menuitem', { name: "Its group's place today" }))
    }
    await waitFor(() => expect(scanBodies().at(-1).sort).toEqual({ key: 'group_place_1d', dir: 'asc' }))
  })
  test('"Group by setup" does not pull a group apart', async () => {
    net.scan = () => [row('LRCX', { ...CHIPS, base_render: 'Flat Base' }), row('AMAT', { ...CHIPS, base_render: 'Cup with Handle' }), row('FRO', { ...SHIPS, base_render: 'Flat Base' })]
    board(BEST, { opts: { group: true } })
    open()
    await screen.findByTestId('focus-row-FRO')
    expect(listed()).toEqual(['Semiconductor Equipment+2.0%19 of 20 up', 'LRCX', 'AMAT', 'Shipping+1.5%20 of 22 up', 'FRO'])
  })
  test('the names come and go with the rows, not with the list that is being waited for', async () => {
    board(BEST)
    open()
    await screen.findByTestId('focus-row-FRO')
    let letGo
    const held = new Promise(r => { letGo = r }), rest = globalThis.fetch
    globalThis.fetch = vi.fn(async (u, o) => { if (String(u) === '/api/screener/scan') await held; return rest(u, o) })
    fireEvent.click(within(screen.getByRole('group', { name: 'Columns of the list' })).getByRole('button', { name: /^Sort by Price/ }))
    await waitFor(() => expect(document.querySelector('[data-pending]')).not.toBeNull())
    expect(listed()).toEqual(HEADED) // the rows of the list being left keep their names
    await act(async () => { letGo() })
    await waitFor(() => expect(document.querySelector('[data-pending]')).toBeNull())
    expect(listed()).toEqual(['LRCX', 'AMAT', 'KLAC', 'FRO', 'ZIM'])
  })
  test('says so when no group is rising together', async () => {
    net.scan = () => []
    board(BEST)
    open()
    expect(await screen.findByText('No group is rising together right now.')).toBeInTheDocument()
  })
})

test('each stock that moves on its own says how its group moves', async () => {
  board(ALONE)
  open()
  expect(await screen.findByTestId('focus-row-AAA')).toHaveTextContent('Group +0.2%')
  expect(screen.getByTestId('focus-row-BBB')).toHaveTextContent('Group 0.0%')
  expect(screen.getByRole('group', { name: 'Columns of the list' })).toHaveTextContent('Its group')
  expect(listed()).toEqual(['AAA', 'BBB'])
})
