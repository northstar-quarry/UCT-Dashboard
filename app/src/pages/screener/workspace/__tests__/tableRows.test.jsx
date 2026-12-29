// A Results widget as a table: its columns, how they are changed, and what is kept.
import { act, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
const heads = () => screen.getAllByRole('columnheader').map(h => h.querySelector('button')?.textContent.replace(/[↑↓]/, '') || h.textContent)
const head = name => screen.getAllByRole('columnheader').find(h => h.querySelector('button')?.textContent.startsWith(name))
const bag = async () => { await waitFor(() => expect(prefPosts(WORKSPACE_PREF).length).toBeGreaterThan(0), { timeout: 3000 }); await settle(600); return prefPosts(WORKSPACE_PREF).at(-1).boards[0].widgets[0].opts }

describe('a table', () => {
  test('on a screen for one pattern the Structure column says that pattern, and the tip the row\'s own first one', async () => {
    net.meta = { ...META, filters: [...META.filters, { key: 'base_structure', label: 'Base Structure', category: 'pattern', type: 'enum',
      presets: [{ label: 'Flat Base', op: 'contains', value: ',flat-base,' }, { label: 'Three Weeks Tight', op: 'contains', value: ',three-weeks-tight,' }] }] }
    net.scan = () => [{ ...ROWS[0], base_render: 'Three Weeks Tight (Flat Base)' }, { ...ROWS[1], base_render: 'Flat Base' }]
    const row = await open({ ...kept(ONE, { filters: [{ key: 'base_structure', op: 'contains', value: ',flat-base,' }] }), cols: ['price', 'base_render'] })
    const cell = await within(row).findByText('Flat Base')
    expect(cell).toHaveAttribute('title', expect.stringMatching(/^Flat Base · also Three/))
    expect(within(row).queryByText(/^Three/)).toBeNull()
    expect(within(screen.getByTestId('focus-row-AMD')).getByText('Flat Base')).toBeInTheDocument()
  })
  test('its columns follow the screen, are asked for, and are written as on the scanner', async () => {
    const row = await open(kept(ONE, { sort: { key: 'chg_pct_1m', dir: 'desc' } }))
    expect(heads().slice(0, 4)).toEqual(['Symbol', 'Price', 'Chg%', '1M%'])
    expect(asked.at(-1).columns).toEqual(expect.arrayContaining(['chg_pct_1m', 'market_cap', 'industry']))
    expect(row).toHaveTextContent('$3.2T')
    expect(within(row).getByText('-4.0%').className).toMatch(/down/)
    expect(screen.getByRole('grid', { name: 'Screen results' })).toContainElement(row)
    expect(row).toHaveAttribute('aria-selected', 'true')
  })
  test('a row shows the color the member gave the stock, and has the stock\'s menu', async () => {
    const plain = globalThis.fetch
    globalThis.fetch = vi.fn((u, o) => (String(u) === '/api/ticker-tags' ? Promise.resolve({ ok: true, json: async () => ({ AMD: 'teal' }) }) : plain(u, o)))
    await open({ ...kept(ONE), cols: ['price'] })
    const amd = screen.getByTestId('focus-row-AMD')
    expect(await within(amd).findByRole('img', { name: /^Tagged/ })).toBeInTheDocument()
    expect(within(screen.getByTestId('focus-row-NVDA')).queryByRole('img', { name: /^Tagged/ })).toBeNull()
    fireEvent.contextMenu(within(amd).getByText('AMD'))
    expect(await screen.findByRole('button', { name: /about AMD/ })).toBeInTheDocument()
  })
  test('a header sorts, and says so; again reverses it', async () => {
    await open({ ...kept(ONE), cols: ['price', 'rs_rank'] })
    fireEvent.click(head('Price').querySelector('button'))
    await waitFor(() => expect(asked.at(-1).sort).toEqual({ key: 'price', dir: 'desc' }))
    expect(head('Price')).toHaveAttribute('aria-sort', 'descending')
    fireEvent.click(head('Price').querySelector('button'))
    await waitFor(() => expect(asked.at(-1).sort).toEqual({ key: 'price', dir: 'asc' }))
  })
  test('the arrow keys step the rows, and a header button keeps its own keys', async () => {
    await open({ ...kept(ONE), cols: ['price'] })
    fireEvent.keyDown(head('Price').querySelector('button'), { key: 'ArrowDown' })
    expect(screen.getByTestId('focus-row-NVDA')).toHaveAttribute('aria-selected', 'true')
    fireEvent.keyDown(screen.getByRole('grid', { name: 'Screen results' }), { key: 'ArrowDown' })
    expect(screen.getByTestId('focus-row-AMD')).toHaveAttribute('aria-selected', 'true')
  })
  test('a column is removed from its own menu, and both the widget and its screen keep that', async () => {
    await open({ ...kept(ONE), cols: ['price', 'rs_rank', 'market_cap'] })
    fireEvent.contextMenu(head('RS'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove column' }))
    await waitFor(() => expect(heads()).toEqual(['Symbol', 'Price', 'Mkt Cap']))
    const opts = await bag()
    expect([opts.cols, opts.spec.columns, opts.rows]).toEqual([['price', 'market_cap'], ['price', 'market_cap'], 'table'])
  })
  test('Alt and an arrow move a column', async () => {
    await open({ ...kept(ONE), cols: ['price', 'rs_rank'] })
    fireEvent.keyDown(head('RS').querySelector('button'), { key: 'ArrowLeft', altKey: true })
    await waitFor(() => expect(heads()).toEqual(['Symbol', 'RS', 'Price']))
  })
  test('dragging a header moves the column and does not sort by it', async () => {
    await open({ ...kept(ONE), cols: ['price', 'rs_rank', 'market_cap'] })
    ;['Price', 'RS', 'Mkt'].forEach((n, i) => { head(n).getBoundingClientRect = () => ({ left: 100 * i, width: 100, right: 100 * i + 100, top: 0, bottom: 20 }) })
    const grab = head('Price').querySelector('button')
    const fire = (type, clientX) => { const e = createEvent[type](grab, { bubbles: true, button: 0 }); Object.defineProperties(e, { clientX: { value: clientX }, button: { value: 0 }, pointerType: { value: 'mouse' } }); fireEvent(grab, e) }
    const before = asked.at(-1).sort
    fire('pointerDown', 50); fire('pointerMove', 270); fire('pointerUp', 270); fireEvent.click(grab)
    await waitFor(() => expect(heads()).toEqual(['Symbol', 'RS', 'Mkt Cap', 'Price']))
    expect(head('Price')).toHaveAttribute('aria-sort', 'none')
    await settle(100)
    expect(asked.at(-1).sort).toEqual(before)
  })
  test('a width is kept when the edge is let go', async () => {
    await open({ ...kept(ONE), cols: ['price', 'rs_rank'] })
    head('Price').getBoundingClientRect = () => ({ width: 100 })
    const grip = head('Price').lastElementChild
    const fire = (type, clientX) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.assign(e, { clientX }); fireEvent(grip, e) }
    fire('pointerdown', 100); fire('pointermove', 160)
    await settle(700) // longer than a change waits to be saved
    expect(prefPosts(WORKSPACE_PREF)).toEqual([])
    expect(screen.getByRole('grid', { name: 'Screen results' }).style.getPropertyValue('--tcols')).toContain(' 160px')
    fire('pointerup', 160)
    expect((await bag()).widths).toEqual({ price: 160 })
  })
})

describe('a screen the member saved', () => {
  const OWN = { id: 7, name: 'My leaders', spec: { ...ONE.spec, columns: ['price', 'rs_rank', 'market_cap'] } }
  const own = { spec: OWN.spec, screen: { ...OWN, kind: 'saved' }, cols: OWN.spec.columns }
  const menu = async () => { fireEvent.click(await screen.findByRole('button', { name: /^My leaders/ })); return screen.findByRole('button', { name: 'Save as new…' }) }
  const back = () => screen.queryByRole('button', { name: /^Save changes to/ })
  const puts = () => fetch.mock.calls.filter(([u, o]) => o?.method === 'PUT' && String(u) === '/api/screener/saved-screens/7').map(([, o]) => JSON.parse(o.body))
  beforeEach(() => { net.saved = [OWN] })
  test.each([['list', 'line'], ['table', 'table']])('opens in a %s, with nothing to save back', async (_name, rows) => {
    await open({ ...own, rows })
    await menu()
    expect(back()).toBeNull()
  })
  test('columns changed in its table are saved back to it', async () => {
    await open(own)
    fireEvent.contextMenu(head('RS'))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove column' }))
    await waitFor(() => expect(heads()).toEqual(['Symbol', 'Price', 'Mkt Cap']))
    await menu()
    fireEvent.click(back())
    await waitFor(() => expect(puts().map(p => p.spec.columns)).toEqual([['price', 'market_cap']]))
    await screen.findByText('Saved changes to "My leaders"')
    await menu()
    expect(back()).toBeNull()
  })
})

describe('choosing columns', () => {
  const chooser = () => screen.getByRole('dialog', { name: 'Columns' })
  test('one more column shows at once and is asked for; it can follow the screen again', async () => {
    await open({ ...kept(ONE), cols: ['price'] })
    fireEvent.click(screen.getByRole('button', { name: 'Columns' }))
    fireEvent.change(within(chooser()).getByRole('textbox', { name: 'Find a column' }), { target: { value: 'company' } })
    fireEvent.click(within(chooser()).getByRole('checkbox', { name: 'Company' }))
    await waitFor(() => expect(heads()).toEqual(['Symbol', 'Price', 'Company']))
    await waitFor(() => expect(asked.at(-1).columns).toContain('company'))
    fireEvent.click(within(chooser()).getByRole('button', { name: 'Follow the screen' }))
    await waitFor(() => expect(heads().length).toBeGreaterThan(5))
    const opts = await bag()
    expect([opts.cols, opts.spec.columns]).toEqual([undefined, undefined])
  })
  test('a column goes by the name the Sort menu gives it, and is found by its header and its filter\'s name too', async () => {
    await open({ ...kept(ONE), cols: ['price', 'chg_pct_1d'] })
    fireEvent.click(screen.getByRole('button', { name: 'Columns' }))
    const find = words => fireEvent.change(within(chooser()).getByRole('textbox', { name: 'Find a column' }), { target: { value: words } })
    find('Change today'); expect(within(chooser()).getByRole('checkbox', { name: 'Change today' })).toBeInTheDocument()
    find('Chg%'); expect(within(chooser()).getByRole('checkbox', { name: 'Change today' })).toBeInTheDocument()
    for (const typed of ['today change', '1d chg']) { find(typed); expect(within(chooser()).getByRole('checkbox', { name: 'Change today' })).toBeInTheDocument() }
    find('no such column'); expect(within(chooser()).queryAllByRole('checkbox')).toHaveLength(0)
  })
  test('when the other columns cannot be loaded it says so, and the shown ones can still be changed', async () => {
    const plain = globalThis.fetch
    globalThis.fetch = vi.fn(async (u, o) => (String(u).startsWith('/api/screener/meta') ? { ok: false, status: 503, json: async () => ({}) } : plain(u, o)))
    await open({ ...kept(ONE), cols: ['price', 'chg_pct_1d'] })
    fireEvent.click(screen.getByRole('button', { name: 'Columns' }))
    await waitFor(() => expect(chooser()).toHaveTextContent("The other columns couldn't be loaded."))
    fireEvent.click(within(chooser()).getByRole('checkbox', { name: 'Change today' }))
    await waitFor(() => expect(heads()).toEqual(['Symbol', 'Price']))
  })
  test('the last column cannot be taken away, and Escape closes the panel', async () => {
    await open({ ...kept(ONE), cols: ['price'] })
    fireEvent.click(screen.getByRole('button', { name: 'Columns' }))
    expect(within(chooser()).getAllByRole('checkbox', { checked: true })[0]).toBeDisabled()
    fireEvent.keyDown(chooser(), { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Columns' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Columns' })).toHaveFocus()
  })
  test('the widget keeps its columns when another screen is opened in it; a screen saved with columns shows its own', async () => {
    await open({ ...kept(ONE), cols: ['rs_rank'] })
    fireEvent.click(document.querySelector('[data-guide="screener.screens"]'))
    fireEvent.click((await screen.findAllByText(TWO.name)).at(-1))
    await waitFor(() => expect(asked.at(-1).filters).toEqual(TWO.spec.filters))
    expect(heads()).toEqual(['Symbol', 'RS'])
  })
  test('columns kept with the screen win over the widget\'s', async () => {
    await open({ ...kept(ONE, { columns: ['market_cap'] }), cols: ['rs_rank'] })
    expect(heads()).toEqual(['Symbol', 'Mkt Cap'])
  })
})

test('every heading that can be changed has its menu beside its name, and the room for it', async () => {
  await open({ ...kept(ONE), cols: ['price', 'rs_rank'] })
  for (const name of ['Price', 'RS']) expect(head(name).querySelector('[class*="more"] [aria-haspopup="menu"]')).toBeTruthy()
})
test('a name an older build kept is never sent: the server would refuse the whole list', async () => {
  await open({ ...kept(ONE), cols: ['price', 'column_of_the_past'] })
  expect(asked.flatMap(b => b.columns)).not.toContain('column_of_the_past')
})
