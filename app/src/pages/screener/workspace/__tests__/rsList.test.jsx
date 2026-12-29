// A list of the strongest stocks on a board: what stands above its first stock, and that "Why it's here" says what the list says.
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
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
vi.mock('../../../../lib/saveFile', async own => ({ ...(await own()), saveFileOrSay: vi.fn() }))
vi.mock('../../../journal-2-0/lib/sendToJournal', () => ({ sendCaptureToJournal: vi.fn(async () => 'Added to your notebook') }))
vi.mock('../../../../utils/prefetchBars', () => ({ prefetchBars: () => {}, prefetchBarsToIDB: () => {}, warmMemFromIDB: () => {}, prewarmVisibleList: () => {}, prefetchListDeep: () => {} }))
import ScreenerWorkspace from '../ScreenerWorkspace'
import { AuthContext } from '../../../../context/AuthContext'
import { __resetRevisionStateForTests } from '../../../../hooks/usePreferences'
import { __resetCountCache } from '../../focus/useLazyCounts'
import { META, installFetch, net, pin, resetNet, scanBodies } from '../../focus/__tests__/rsHarness'
import { LEADERS, RS_ROWS } from '../../focus/__tests__/rsScreensFixture'
import { marketDay } from '../../focus/dates'
import { fileColumns } from '../../focus/listFile'
import useMarketNote, { MARKET_READ_KEY } from '../marketNote'
import { WORKSPACE_PREF, cleanState, freshState } from '../boardModel'
import { PRESETS } from '../presets'
import { RESULTS, WHY, typesFor } from '../widgetTypes'
import { SCREENER_BOARD_CHUNKS, preloadLazyChunks } from '../../../../testing/lazyChunks'
import { saveFileOrSay } from '../../../../lib/saveFile'
import { sendCaptureToJournal } from '../../../journal-2-0/lib/sendToJournal'

preloadLazyChunks(...SCREENER_BOARD_CHUNKS)

const CAUTION = { state: 'caution', text: 'Leadership reverses hardest in rebounds after bear markets.', asof: '2026-12-23' }
const W = (id, type, x, y, w, h, opts) => ({ id, type, x, y, w, h, color: 'A', ...(opts ? { opts } : {}) })
const size = { clientWidth: 1200, clientHeight: 800 }
const real = Object.fromEntries(Object.keys(size).map(k => [k, Object.getOwnPropertyDescriptor(Element.prototype, k)])), realWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
// The title row as a browser would measure it: `wide` for what the name and the counts share, seven pixels a letter for the name (its count comes later).
let wide
const isTitle = el => /uctSlot/.test(el.className) && !!el.querySelector('[data-guide="screener.screens"]')
beforeEach(() => {
  __resetCountCache(); __resetRevisionStateForTests(); localStorage.clear(); sessionStorage.clear(); resetNet(); saveFileOrSay.mockClear()
  wide = 390
  for (const [k, value] of Object.entries(size)) Object.defineProperty(Element.prototype, k, { configurable: true, get() { return k === 'clientWidth' && isTitle(this) ? wide : value } })
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return this.dataset.guide === 'screener.screens' ? this.querySelector('span').textContent.length * 7 : 0 } })
  net.starters = [LEADERS]
  net.market = CAUTION
  net.scan = () => RS_ROWS.map(r => ({ ...r, base_render: 'Climax Top', rs_flag: 'one_day_move', price: r.price ?? 100 }))
  net.diff = { state: 'ok', entered: ['AAA'], exited: ['BBB', 'CCC'], new_since_label: 'since yesterday' }
  net.prefs = { [WORKSPACE_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: {}, boards: [{ id: 'b-1', name: 'Mine', preset: null, changed: true,
    widgets: [W('w-r', RESULTS, 0, 0, 10, 10, { spec: LEADERS.spec, screen: { id: LEADERS.id, name: LEADERS.name, kind: 'starter', spec: LEADERS.spec } }), W('w-y', WHY, 0, 10, 10, 10)] }] }) }
  pin([LEADERS.id])
  installFetch()
})
afterEach(async () => { await act(() => new Promise(r => setTimeout(r, 550))); for (const [k, d] of Object.entries(real)) if (d) Object.defineProperty(Element.prototype, k, d); Object.defineProperty(HTMLElement.prototype, 'offsetWidth', realWidth) })

const open = () => render(
  <MemoryRouter><AuthContext.Provider value={{ user: { id: 'member-a' }, screenerNewTodayEnabled: true }}>
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><ScreenerWorkspace /></SWRConfig>
  </AuthContext.Provider></MemoryRouter>)
const list = () => screen.getByTestId('results-w-r')
const first = async () => screen.findByTestId(`focus-row-${RS_ROWS[0].ticker}`)

describe('the list as a file', () => {
  test('it is asked for with its own columns, each in the words of the page, and is called what the list is called', async () => {
    const page = globalThis.fetch, sent = []
    globalThis.fetch = vi.fn((url, init) => {
      if (String(url).startsWith('/api/exports/quota')) return Promise.resolve(new Response(JSON.stringify({ used: 0, cap: 25 })))
      if (!String(url).startsWith('/api/exports/screener')) return page(url, init)
      sent.push([String(url), JSON.parse(init.body)])
      return Promise.resolve(new Response('a file', { headers: { 'X-Export-Rows': '2', 'Content-Disposition': 'attachment; filename="screen_2026-12-28.csv"' } }))
    })
    open()
    await first()
    const save = async words => {
      fireEvent.click(within(list()).getByRole('button', { name: 'More for this list' }))
      fireEvent.click(await screen.findByRole('menuitem', { name: words }))
    }
    await save('Export CSV')
    await waitFor(() => expect(saveFileOrSay).toHaveBeenCalledTimes(1))
    const [[url, body]] = sent
    expect([url, saveFileOrSay.mock.calls[0][1]]).toEqual(['/api/exports/screener?format=csv', `${LEADERS.name} ${marketDay()}.csv`])
    expect(Object.keys(body.labels)).toEqual(body.columns)
    expect(body.columns.slice(0, 5)).toEqual(['ticker', 'company', 'price', 'chg_pct_1d', 'base_render'])
    expect(body.columns).not.toContain('bars_asof')
    expect(body.labels).toMatchObject({ ticker: 'Symbol', base_render: 'Setup', price: 'Price', chg_pct_1d: 'Change today (%)', rs_rank: 'RS Rank' })
    expect(body.filters).toEqual(scanBodies().at(-1).filters)
    await save('Export Excel')
    await waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]).toEqual(['/api/exports/screener?format=xlsx', body])
    expect(saveFileOrSay.mock.calls[1][1]).toBe(`${LEADERS.name} ${marketDay()}.xlsx`)
  })

  test('a table is asked for as it is shown, with the setup when the table has it', async () => {
    const board = JSON.parse(net.prefs[WORKSPACE_PREF])
    Object.assign(board.boards[0].widgets[0].opts, { rows: 'table', cols: ['market_cap', 'price'], setup: true })
    net.prefs[WORKSPACE_PREF] = JSON.stringify(board)
    const page = globalThis.fetch, sent = []
    globalThis.fetch = vi.fn((url, init) => {
      if (String(url).startsWith('/api/exports/quota')) return Promise.resolve(new Response(JSON.stringify({ used: 0, cap: 25 })))
      if (!String(url).startsWith('/api/exports/screener')) return page(url, init)
      sent.push(JSON.parse(init.body))
      return Promise.resolve(new Response('a file'))
    })
    open()
    await first()
    fireEvent.click(within(list()).getByRole('button', { name: 'More for this list' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Export CSV' }))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0].columns).toEqual(['ticker', 'base_render', 'market_cap', 'price'])
  })

  test('changed filters are said in its name, as in the head of the list', async () => {
    const board = JSON.parse(net.prefs[WORKSPACE_PREF])
    board.boards[0].widgets[0].opts.spec = { ...LEADERS.spec, filters: LEADERS.spec.filters.slice(0, 1) }
    net.prefs[WORKSPACE_PREF] = JSON.stringify(board)
    const page = globalThis.fetch
    globalThis.fetch = vi.fn((url, init) => (String(url).startsWith('/api/exports/quota') ? Promise.resolve(new Response('{}', { status: 404 })) : page(url, init)))
    open()
    await first()
    expect(screen.getByRole('button', { name: new RegExp(`^${LEADERS.name} \\(edited\\)`) })).toBeInTheDocument()
    fireEvent.click(within(list()).getByRole('button', { name: 'More for this list' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Export CSV' }))
    await waitFor(() => expect(saveFileOrSay.mock.calls.map(c => c[1])).toEqual([`${LEADERS.name} (edited) ${marketDay()}.csv`]))
  })
})

describe('the list in the notebook', () => {
  test('it has the columns of the file that the list has read, and no empty one', async () => {
    net.meta = { ...META, views: [...META.views, { key: 'wide', columns: ['ticker', 'price', 'chg_pct_1y', 'rs_rank'] }] }
    const board = JSON.parse(net.prefs[WORKSPACE_PREF]), spec = { ...LEADERS.spec, view: 'wide' }
    expect(fileColumns(spec, net.meta)).toContain('chg_pct_1y') // in the file, off the table of this view; the lines do not read it
    board.boards[0].widgets[0].opts.spec = spec
    net.prefs[WORKSPACE_PREF] = JSON.stringify(board)
    open()
    await first()
    const read = scanBodies().at(-1).columns
    expect(read).not.toContain('chg_pct_1y')
    fireEvent.click(within(list()).getByRole('button', { name: 'Save' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Add to Notebook/ }))
    await waitFor(() => expect(sendCaptureToJournal).toHaveBeenCalledTimes(1))
    const keys = sendCaptureToJournal.mock.calls[0][1].columns.map(c => c.key)
    expect(keys.slice(0, 5)).toEqual(['ticker', 'company', 'price', 'chg_pct_1d', 'base_render'])
    expect(keys.filter(k => !read.includes(k) || k === 'bars_asof')).toEqual([])
  })
})

describe('an empty list', () => {
  test('"Why it\'s here" does not ask for a stock there is none of', async () => {
    net.scan = () => []
    open()
    expect(await screen.findByText(`No stock is on ${LEADERS.name} right now.`)).toBeInTheDocument()
    expect(screen.queryByText('Pick a stock from the list')).toBeNull()
  })
})

describe('above the first stock', () => {
  test('what is new and dropped stands beside the name in a wide list, and among the controls in a narrow one', async () => {
    const { unmount } = open()
    await first()
    const dropped = await screen.findByRole('button', { name: '2 dropped' })
    expect(screen.getAllByRole('button', { name: '2 dropped' })).toHaveLength(1)
    expect(list()).not.toContainElement(dropped)
    unmount()
    wide = 187
    open()
    await first()
    const among = await screen.findByRole('button', { name: '2 dropped' })
    expect(within(list()).getByRole('button', { name: /^Filters/ }).parentElement).toContainElement(among)
  })
  test('with a few pixels less than the hairline between the two needs, the counts keep their place and the hairline goes', async () => {
    const { unmount } = open()
    await first()
    const dropped = await screen.findByRole('button', { name: '2 dropped' }), counts = dropped.closest('[class*="counts"]')
    expect(counts).not.toHaveAttribute('data-close')
    const texts = document.querySelector('[data-guide="screener.screens"] span').textContent.length * 7 + (counts.textContent.length + 2) * 6.1 // the dot between the two has its spaces from the layout
    unmount()
    for (const [spare, beside, close] of [[30, true, false], [22, true, true], [12, false, false]]) {
      wide = Math.ceil(texts) + spare
      const { unmount: shut } = open()
      await first()
      const now = await screen.findByRole('button', { name: '2 dropped' })
      expect([spare, !list().contains(now), !!now.closest('[data-close]')]).toEqual([spare, beside, close])
      shut()
    }
  })
  // The board opened on another screen than the strongest stocks.
  const onScreen = screenOf => {
    net.starters = [screenOf]
    net.prefs = { [WORKSPACE_PREF]: net.prefs[WORKSPACE_PREF].split(JSON.stringify(LEADERS.spec)).join(JSON.stringify(screenOf.spec)).replaceAll(LEADERS.id, screenOf.id).replaceAll(LEADERS.name, screenOf.name) }
  }
  test('a screen for one pattern is headed by its buy point when the server says the pattern has one', async () => {
    const flat = value => ({ key: 'base_structure', label: 'Base Structure', category: 'pattern', type: 'enum', presets: [{ label: 'Flat Base', op: 'contains', value: ',flat-base,', ...value }] })
    onScreen({ id: 'starter_flat', name: 'Flat Base', group: 'Leaders', description: 'x', spec: { filters: [{ key: 'base_structure', op: 'contains', value: ',flat-base,' }] } })
    net.meta = { ...META, filters: [...META.filters, flat({ pivot: true })] }
    const { unmount } = open()
    await first()
    expect(await within(list()).findByText('Buy point')).toBeInTheDocument()
    unmount()
    net.meta = { ...META, filters: [...META.filters, flat({})] }
    open()
    await first()
    expect(within(list()).queryByText('Buy point')).toBeNull()
  })
  test('the number a ranked screen goes by is asked for, so Why it is here can show it', async () => {
    onScreen({ id: 'starter_ranked', name: 'Ranked', group: 'Leaders', description: 'x', spec: { filters: [{ key: 'price', op: 'gte', min: 5 }], rank: { criteria: [{ key: 'uct_composite', weight: 1, dir: 'desc' }], top_n: 50 } } })
    open()
    await first()
    expect(scanBodies().some(b => b.columns?.includes('uct_composite'))).toBe(true)
  })
  test('a ranked list can be sorted: the same stocks in another order, and back to its own', async () => {
    const RANK = { criteria: [{ key: 'uct_composite', weight: 1 }], top_n: 50 }
    onScreen({ id: 'starter_ranked', name: 'Best fifty', group: 'Leaders', description: 'x', spec: { filters: [{ key: 'price', op: 'gte', min: 5 }], rank: RANK } })
    const best = net.scan()
    net.scan = b => (b.sort?.in_rank ? [...best].reverse() : best)
    open()
    await first()
    const sort = () => screen.getByRole('button', { name: /^Sort: / }), asked = () => scanBodies().filter(b => b.rank).at(-1)
    const top = () => screen.getAllByTestId(/^focus-row-/)[0].dataset.testid.replace('focus-row-', '')
    const own = sort().textContent
    fireEvent.click(within(screen.getByRole('group', { name: 'Columns of the list' })).getByRole('button', { name: /^Sort by Price/ }))
    await waitFor(() => expect(asked()).toMatchObject({ rank: RANK, sort: { key: 'price', in_rank: true } }))
    await waitFor(() => expect(sort()).toHaveAccessibleName(/^Sort: Price/i))
    await waitFor(() => expect(top()).toBe(best.at(-1).ticker))
    expect(screen.getByRole('button', { name: /^Best fifty/ })).not.toHaveTextContent('edited')
    fireEvent.click(sort())
    const menu = within(screen.getByRole('menu', { name: /^Sort: / })), items = menu.getAllByRole('menuitem').map(i => i.textContent)
    expect(items.filter(t => t.startsWith(own.replace(/^Sort /, '')))).toHaveLength(1) // its own order is offered, once
    expect(items.at(-1)).toMatch(/^Reverse order/)
    fireEvent.click(menu.getAllByRole('menuitem')[0])
    await waitFor(() => expect(sort().textContent).toBe(own))
    await waitFor(() => expect(top()).toBe(best[0].ticker))
    fireEvent.click(sort())
    expect(within(screen.getByRole('menu', { name: /^Sort: / })).queryByRole('menuitem', { name: /^Reverse order/ })).toBeNull()
  })
  test('the order a list came with stands first in its Sort menu, so a press on a heading has a way back', async () => {
    const OWN = { key: 'on_lists', dir: 'desc', then: { key: 'rs_rank', dir: 'desc' } } // no column of this list
    onScreen({ id: 'starter_several', name: 'Several', group: 'Leaders', description: 'x', spec: { filters: [{ key: 'price', op: 'gte', min: 5 }], sort: OWN } })
    const best = net.scan(), top = () => screen.getAllByTestId(/^focus-row-/)[0].dataset.testid.replace('focus-row-', '')
    net.scan = b => (b.sort?.then ? best : [...best].reverse()) // the order it came with has a second key
    open()
    await first()
    const sort = () => screen.getByRole('button', { name: /^Sort: / }), entries = () => within(screen.getByRole('menu', { name: /^Sort: / })).getAllByRole('menuitem')
    const own = sort().textContent
    const price = () => within(screen.getByRole('group', { name: 'Columns of the list' })).getByRole('button', { name: /Price/ })
    fireEvent.click(price())
    await waitFor(() => expect(sort()).toHaveAccessibleName(/^Sort: Price/i))
    await waitFor(() => expect(top()).toBe(best.at(-1).ticker))
    fireEvent.click(sort())
    const said = entries().map(i => i.textContent.replace(/[↓↑]/, '').trim())
    expect(own).toContain(said[0])
    expect(said.filter(t => t === said[0])).toHaveLength(1)
    expect(entries()[0].textContent).not.toMatch(/[↓↑]/) // not the order in use
    fireEvent.click(entries()[0])
    await waitFor(() => expect(sort().textContent).toBe(own))
    await waitFor(() => expect(top()).toBe(best[0].ticker))
    fireEvent.click(sort())
    expect(entries()[0].textContent).toMatch(/↓$/) // the order in use again
  })
  test('the live price re-sorts a ranked list only in an order it goes by', async () => {
    const RANK = { criteria: [{ key: 'uct_composite', weight: 1 }], top_n: 50 }, BY_CHANGE = { key: 'chg_pct_1d', dir: 'desc' }
    const stored = net.prefs, starters = net.starters
    for (const [sort, offered] of [[BY_CHANGE, false], [{ ...BY_CHANGE, in_rank: true }, true]]) { // the first: left over from the list before
      net.prefs = stored; net.starters = starters
      onScreen({ id: 'starter_ranked', name: 'Best fifty', group: 'Leaders', description: 'x', spec: { filters: [{ key: 'price', op: 'gte', min: 5 }], rank: RANK, sort } })
      const { unmount } = open()
      await first()
      fireEvent.click(within(list()).getByRole('button', { name: 'More for this list' }))
      expect(await screen.findByRole('menuitem', { name: /^Export/ })).toBeInTheDocument()
      expect(!!screen.queryByRole('menuitem', { name: /^Re-sort by live price/ }), JSON.stringify(sort)).toBe(offered)
      unmount()
      __resetRevisionStateForTests(); localStorage.clear(); sessionStorage.clear()
    }
  })
  test('a plain list with a long name says it under the stocks, never among the controls', async () => {
    const PLAIN = { id: 'starter_long', name: 'A rather long name for a ready-made screen', group: 'Leaders', description: 'x', spec: { filters: [{ key: 'price', op: 'gte', min: 5 }] } }
    onScreen(PLAIN)
    wide = 277
    open()
    await first()
    const dropped = await screen.findByRole('button', { name: '2 dropped' })
    const bar = within(list()).getByRole('button', { name: /^Filters/ }).parentElement
    expect(list()).toContainElement(dropped)
    expect(bar).not.toContainElement(dropped)
    expect(bar.compareDocumentPosition(dropped) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(dropped.compareDocumentPosition(await screen.findByTestId(`focus-row-${RS_ROWS.at(-1).ticker}`)) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
  })
  test('a live screen has no count yet: its name keeps the room, and the data note under the list says when they come', async () => {
    net.diff = { state: 'live_screen' }
    open()
    await first()
    expect(screen.queryByText(/New markers follow/)).toBeNull()
    fireEvent.click(within(list()).getByRole('button', { name: /close|data|live/i, expanded: false }))
    expect(await screen.findByText('New and dropped names are counted after the overnight build.')).toBeInTheDocument()
  })
  test('the market sentence is read once: then a button at the foot says it again', async () => {
    const { unmount } = open()
    await first()
    fireEvent.click(await screen.findByRole('button', { name: 'Got it' }))
    expect(screen.queryByText(CAUTION.text)).toBeNull()
    unmount()
    net.market = { ...CAUTION, asof: '2026-12-24' } // the next day's is the same sentence
    open()
    await first()
    const again = await screen.findByRole('button', { name: 'Market note' })
    expect(screen.queryByText(CAUTION.text)).toBeNull()
    fireEvent.click(again)
    expect(screen.getByText(CAUTION.text)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Market note' })).toBeNull()
  })
})

describe('what counts as read', () => {
  const at = market => renderHook(() => useMarketNote(market.state === 'normal' ? null : market, market)).result.current
  test('another state is said in full, and a normal market forgets', () => {
    localStorage.setItem(MARKET_READ_KEY, 'caution')
    expect(at(CAUTION)).toMatchObject({ full: false, small: true })
    expect(at({ state: 'pressure', text: 'x' })).toMatchObject({ full: true, small: false })
    expect(at({ state: 'normal' })).toMatchObject({ full: false, small: false })
    expect(at(CAUTION)).toMatchObject({ full: true, small: false })
  })
})

test('"Why it\'s here" calls the stock what the list calls it, and counts the filters the list counts', async () => {
  open()
  await first()
  const card = await screen.findByTestId('board-details')
  const theirs = within(await first()).getByText(/One-day move/)
  expect(theirs).toBeInTheDocument()
  const tags = [...card.querySelectorAll('[class*="setupTag"]')].map(t => t.textContent)
  expect(tags[1]).toBe('One-day move')
  expect((await first()).textContent).toContain(tags[0])
  expect(card.textContent).toContain('Exhaustion run after a long advance')
  expect(tags).not.toContain('Exhaustion run after a long advance')
  const n = within(list()).getByRole('button', { name: /^Filters/ }).textContent.replace(/\D/g, '')
  await waitFor(() => expect(within(card).getByRole('button', { name: /^Show all/ })).toHaveTextContent(`Show all ${n} filters`))
})

describe('the ready-made "Board" with a taller list', () => {
  const types = typesFor('desktop')
  const made = freshState({ presets: PRESETS, types }).boards[0]
  const OLD = { 'w-board-2': { h: 12 }, 'w-board-3': { y: 12, h: 8 } }
  const older = { ...made, widgets: made.widgets.map(w => ({ ...w, ...OLD[w.id] })) }
  const read = b => cleanState({ boardId: b.id, boards: [b] }, types).boards[0]
  test('one nobody rearranged is on it too', () => {
    expect(older.widgets).not.toEqual(made.widgets)
    expect(read(older).widgets).toEqual(made.widgets)
    expect(read(made).widgets).toEqual(made.widgets)
  })
  test('one the member changed stays as it is', () => {
    expect(read({ ...older, changed: true }).widgets).toEqual(older.widgets)
  })
})

describe('a screen about the buy point', () => {
  const openScreen = async (filters, onScan) => {
    const spec = { filters, sort: { key: 'rs_rank', dir: 'desc' }, view: 'bases' }
    const NEAR = { id: 'starter_near_buy_point', name: 'Near a buy point', description: 'x', spec }
    net.starters = [NEAR]
    net.scan = body => { onScan?.(body); return [{ ...RS_ROWS[0], rs_setup: null, base_render: 'Double Bottom', price: 97, base_pivot_px: 100, eps_yoy_last: 60 }] }
    net.prefs = { [WORKSPACE_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: {}, boards: [{ id: 'b-1', name: 'Mine', preset: null, changed: true,
      widgets: [W('w-r', RESULTS, 0, 0, 10, 10, { spec, screen: { id: NEAR.id, name: NEAR.name, kind: 'starter', spec } })] }] }) }
    open()
    return first()
  }
  const heads = () => screen.getByRole('group', { name: 'Columns of the list' })
  test('its rows say how far each stock is from it', async () => {
    expect(await openScreen([{ key: 'base_pivot_dist_pct', op: 'between', min: -5, max: 0 }])).toHaveTextContent('3.0% below')
  })
  test('a screen about earnings says the growth, and asks for it when no filter does', async () => {
    let asked
    const row = await openScreen([{ key: 'eps_yoy_low_3', op: 'gte', min: 25 }], body => { asked = body })
    expect(row).toHaveTextContent('EPS +60%')
    expect(heads()).toHaveTextContent('SetupEPS growth') // the number has its own heading
    expect(asked.columns).toContain('eps_yoy_last')
  })
  test('another screen\'s rows do not', async () => {
    expect(await openScreen([{ key: 'price', op: 'gte', min: 5 }])).not.toHaveTextContent('3.0% below')
    expect(heads()).toHaveTextContent('SetupRS')
  })
})
