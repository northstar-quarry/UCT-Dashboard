// The headings of a list in its own row style: they sort, size and add columns.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../../../components/StockChart', () => ({ default: () => null }))
vi.mock('../../shell/ScannerShell', () => ({ default: () => null }))
vi.mock('../../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../../../../hooks/useNeighborWarm', () => ({ useNeighborWarm: () => {} }))
vi.mock('../../../../utils/prefetchBars', () => ({ prefetchBars: () => {}, prefetchBarsToIDB: () => {}, warmMemFromIDB: () => {}, prewarmVisibleList: () => {} }))
import ScreenerWorkspace from '../ScreenerWorkspace'
import { AuthContext } from '../../../../context/AuthContext'
import { __resetRevisionStateForTests } from '../../../../hooks/usePreferences'
import { __resetCountCache } from '../../focus/useLazyCounts'
import { META, installFetch, net, pin, prefPosts, resetNet } from '../../focus/__tests__/rsHarness'
import { PLAIN_STARTERS } from '../../focus/__tests__/rsScreensFixture'
import { WORKSPACE_PREF } from '../boardModel'
import { RESULTS } from '../widgetTypes'

const [ONE, TWO] = PLAIN_STARTERS
const ROWS = [
  { ticker: 'NVDA', company: 'NVIDIA', price: 100, chg_pct_1d: 1.5, rs_rank: 95, market_cap: 3.2e12, vol_ratio: 1.4, industry: 'Semiconductors', chg_pct_1m: -4 },
  { ticker: 'AMD', company: 'AMD Inc', price: 90, chg_pct_1d: -2, rs_rank: 71, market_cap: 2.1e11, vol_ratio: 0.8, industry: 'Semiconductors', chg_pct_1m: null }]
const kept = (s, over = {}) => ({ spec: { ...s.spec, ...over }, screen: { id: s.id, name: s.name, kind: 'starter', spec: s.spec } })
const board = opts => ({ [WORKSPACE_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: {}, boards: [{ id: 'b-1', name: 'Mine', preset: null, changed: true, widgets: [{ id: 'w-r', type: RESULTS, x: 0, y: 0, w: 24, h: 20, color: 'A', opts: { rows: 'table', ...opts } }] }] }) })
const box = { clientWidth: 1200, clientHeight: 800 }
const real = Object.fromEntries(Object.keys(box).map(k => [k, Object.getOwnPropertyDescriptor(Element.prototype, k)]))
let asked
beforeEach(() => {
  __resetCountCache(); __resetRevisionStateForTests(); localStorage.clear(); sessionStorage.clear(); resetNet()
  window.history.replaceState(null, '', '/screener')
  for (const [k, value] of Object.entries(box)) Object.defineProperty(Element.prototype, k, { configurable: true, get: () => value })
  net.starters = PLAIN_STARTERS
  asked = []
  net.scan = body => { asked.push(body); return ROWS }
  pin([ONE.id, TWO.id])
  installFetch()
})
// A change waits half a second before it is saved; the page must still be there when it is.
afterEach(async () => { await settle(550); for (const [k, d] of Object.entries(real)) if (d) Object.defineProperty(Element.prototype, k, d) })

const open = async opts => {
  net.prefs = board(opts)
  render(<MemoryRouter><AuthContext.Provider value={{ user: { id: 'member-a' } }}><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><ScreenerWorkspace /></SWRConfig></AuthContext.Provider></MemoryRouter>)
  return screen.findByTestId('focus-row-NVDA')
}
const settle = ms => act(() => new Promise(r => setTimeout(r, ms)))
const cols = () => screen.getByRole('group', { name: 'Columns of the list' })
const col = name => within(cols()).getByRole('button', { name })
const heads = () => screen.getAllByRole('columnheader').map(h => h.querySelector('button')?.textContent.replace(/[↑↓⋯]/g, '') || h.textContent.replace('⋯', ''))
const LIST = { rows: 'line' }
const bag = async () => { await waitFor(() => expect(prefPosts(WORKSPACE_PREF).length).toBeGreaterThan(0), { timeout: 3000 }); await settle(600); return prefPosts(WORKSPACE_PREF).at(-1).boards[0].widgets[0].opts }

describe('a heading over the list', () => {
  test.each([['% Chg', 'chg_pct_1d', 'desc', 'high to low'], ['Price', 'price', 'desc', 'high to low'], ['RS', 'rs_rank', 'desc', 'high to low'], ['Symbol', 'ticker', 'asc', 'A to Z']])('%s sorts by it, says so, and turns round', async (name, key, dir, words) => {
    await open({ ...kept(ONE, { sort: { key: 'market_cap', dir: 'desc' } }), ...LIST })
    fireEvent.click(col(`Sort by ${name}`))
    await waitFor(() => expect(asked.at(-1).sort).toEqual({ key, dir }))
    if (key === 'ticker') expect(screen.getByRole('button', { name: 'Sort: Symbol ↑' })).toBeInTheDocument() // the menu calls it what the heading does
    fireEvent.click(col(`${name}, sorted ${words}`))
    await waitFor(() => expect(asked.at(-1).sort).toEqual({ key, dir: dir === 'asc' ? 'desc' : 'asc' }))
    expect((await bag()).rows).toBe('line') // a sort leaves it a list
  })
  test('an edge dragged sizes the column: drawn as it goes, kept when let go, never past what Setup needs', async () => {
    await open({ ...kept(ONE), ...LIST })
    const grip = cols().querySelector('[data-grip="price"]'), list = cols().closest('[data-board-rows]')
    grip.parentElement.getBoundingClientRect = () => ({ width: 60 })
    cols().querySelector('[data-setup]').getBoundingClientRect = () => ({ width: 144 })
    const fire = (type, clientX) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.assign(e, { clientX, button: 0 }); fireEvent(grip, e) }
    fire('pointerdown', 500); fire('pointermove', 470)
    expect(list.style.getPropertyValue('--w-price')).toBe('90px') // its edge is on its left: to the left is wider
    await settle(700)
    expect(prefPosts(WORKSPACE_PREF)).toEqual([])
    fire('pointermove', 200)
    expect(list.style.getPropertyValue('--w-price')).toBe('160px')
    fire('pointerup', 200)
    expect((await bag()).lineWidths).toEqual({ price: 160 })
    expect(list.style.getPropertyValue('--w-price')).toBe('160px')
    fireEvent.doubleClick(grip)
    await waitFor(() => expect(list.style.getPropertyValue('--w-price')).toBe(''))
  })
  test('a drag that is called off puts the width back', async () => {
    await open({ ...kept(ONE), ...LIST, lineWidths: { ticker: 80 } })
    const grip = cols().querySelector('[data-grip="ticker"]'), list = cols().closest('[data-board-rows]')
    grip.parentElement.getBoundingClientRect = () => ({ width: 80 })
    cols().querySelector('[data-setup]').getBoundingClientRect = () => ({ width: 300 })
    const fire = (type, clientX) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.assign(e, { clientX, button: 0 }); fireEvent(grip, e) }
    fire('pointerdown', 100); fire('pointermove', 130)
    expect(list.style.getPropertyValue('--w-ticker')).toBe('110px')
    fire('pointercancel', 130)
    expect(list.style.getPropertyValue('--w-ticker')).toBe('80px')
  })
})

describe('one more column', () => {
  const chooser = () => screen.getByRole('dialog', { name: 'Columns' })
  const pick = name => { fireEvent.change(within(chooser()).getByRole('textbox', { name: 'Find a column' }), { target: { value: name } }); fireEvent.click(within(chooser()).getByRole('checkbox', { name })) }
  test('"+" adds it to what the list shows, which is then a table; the panel stays for another', async () => {
    net.meta = { ...META, views: [{ key: 'overview', columns: ['ticker', 'price', 'industry'] }] }
    const row = await open({ ...kept(ONE), ...LIST })
    const words = row.querySelector('[title]')?.getAttribute('title')
    fireEvent.click(col('Add a column'))
    pick('Company')
    await waitFor(() => expect(heads()).toEqual(['Symbol', 'Setup', 'Company', 'RS', 'Chg%', 'Price']))
    await waitFor(() => expect(asked.at(-1).columns).toContain('company'))
    expect(asked.at(-1).columns).not.toContain('setup') // the list's own words: the server has no such column
    expect(within(screen.getByTestId('focus-row-NVDA')).getByText(words.split(' · ')[0])).toBeInTheDocument()
    pick('Industry')
    await waitFor(() => expect(heads()).toHaveLength(7))
    const kept_ = await bag()
    expect([kept_.rows, kept_.setup, kept_.cols.slice(0, 4)]).toEqual(['table', true, ['company', 'rs_rank', 'chg_pct_1d', 'price']])
  })
  test('a right-click on the headings opens the same panel; a left list is as it was', async () => {
    await open({ ...kept(ONE), ...LIST })
    fireEvent.contextMenu(cols())
    expect(within(chooser()).getAllByRole('checkbox', { checked: true })).toHaveLength(4)
    fireEvent.keyDown(chooser(), { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Columns' })).toBeNull()
    expect(col('Add a column')).toHaveFocus()
  })
  test('Setup comes off a table from its own heading, and goes back from the panel', async () => {
    await open({ ...kept(ONE), rows: 'table', cols: ['price'], setup: true })
    expect(heads()).toEqual(['Symbol', 'Setup', 'Price'])
    fireEvent.click(screen.getByRole('button', { name: 'Setup column' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove column' }))
    await waitFor(() => expect(heads()).toEqual(['Symbol', 'Price']))
    fireEvent.click(screen.getByRole('button', { name: 'Columns' }))
    fireEvent.click(within(chooser()).getByRole('checkbox', { name: 'Setup, in words' }))
    await waitFor(() => expect(heads()).toEqual(['Symbol', 'Setup', 'Price']))
    expect((await bag()).cols).toEqual(['price'])
  })
  test('a table sorts by its symbols too, A first', async () => {
    await open({ ...kept(ONE), rows: 'table', cols: ['price'] })
    fireEvent.click(within(screen.getAllByRole('columnheader')[0]).getByRole('button', { name: 'Symbol' }))
    await waitFor(() => expect(asked.at(-1).sort).toEqual({ key: 'ticker', dir: 'asc' }))
    expect(screen.getAllByRole('columnheader')[0]).toHaveAttribute('aria-sort', 'ascending')
  })
})
