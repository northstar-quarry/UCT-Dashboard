// The trade log as a piece of a board and on the Trades page: which trades are asked for and which options are added to them, what the
// figures over them say, the menu of its card, a setup that is changed on its row, an option trade named in the address, and what is said
// when there is nothing or a read failed. The rows are TradesTable.test.jsx, the sums lib/tradeLog.test.js.
import { useState } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const world = vi.hoisted(() => ({ phone: false, accountId: null, all: false, exported: [], modes: [], opened: [] }))
vi.mock('../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: world.accountId, account: null, accounts: (world.all ? BOTH : BOTH.slice(0, 1)).map((a, i) => ({ ...a, tradingMode: world.modes[i] })), isAllAccounts: world.all, setAccount: vi.fn(), isLoading: false }) }))
vi.mock('../hooks/useReviewedTradeIds', () => ({ default: () => ({ reviewedIds: new Set() }) }))
vi.mock('../hooks/useBrokerWarming', () => ({ default: () => ({ warming: false, broker: null }) }))
vi.mock('../../../hooks/useBreakpoint', async (real) => ({ ...(await real()), useIsPhone: () => world.phone }))
vi.mock('../lib/exportTrades', () => ({ triggerExport: (...args) => world.exported.push(args) }))
vi.mock('../components/scope/ScopeBar', () => ({ default: () => <div data-testid="filter-bar" /> }))
vi.mock('../components/TradeDrawer', async () => {
  const { useEffect } = await import('react')
  return { default: function TradeDrawer({ trade, onClose }) {
    const id = trade?.id
    useEffect(() => { if (id) world.opened.push(document.querySelector('[data-testid="where"]').textContent) }, [id])
    return trade ? <div role="dialog" aria-label="option trade" data-option={String(trade.isOption)}>{trade.symbol}<button type="button" onClick={onClose}>Close</button></div> : null
  } }
})

import TradeJournalTab from './TradeJournalTab'
import MenuButton from '../board/MenuButton'
import { BoardFiltersContext } from '../lib/boardScope'
import { CardMenuContext } from '../lib/cardMenu'

const BOTH = [{ id: 'acc1', name: 'Robinhood' }, { id: 'acc2', name: 'Swing IRA' }]
const share = (id, symbol, more) => ({ id, symbol, side: 'Long', shares: 10, entryPrice: 10, exitPrice: 11, entryDate: '2026-06-01', exitDate: '2026-06-02', pnlDollar: 10, pnlDollarNet: 9, fees: 1, pnlPercent: 0.1, rMultiple: 1, holdDays: 1, result: 'Win', originalStop: 9, setup: 'VCP', ...more })
const option = (id, underlying, closedAt, more) => ({
  id, underlying, status: 'closed', strategyType: 'long_call', result: 'Win', entryDate: '2026-05-01', closedAt, netEntry: 500, netExit: 800, pnlDollar: 296, fees: 4, pnlPercent: 0.59, rMultiple: null,
  legs: [{ legIndex: 0, side: 'buy', contractType: 'call', expiration: '2026-12-18', strike: 200, qty: 1, entryPrice: 5, exitPrice: 8 }], ...more,
})
const ok = (body) => ({ ok: true, status: 200, json: async () => body })
const no = (status) => ({ ok: false, status, json: async () => ({ detail: 'boom' }) })

let trades, strategies, days, asked, sent, answer
beforeEach(() => {
  Object.assign(world, { phone: false, accountId: null, all: false, exported: [], modes: [], opened: [] })
  localStorage.clear()
  trades = [share('t1', 'AAPL'), share('t2', 'NVDA')]
  strategies = []
  days = null
  asked = []
  sent = []
  answer = {}
  globalThis.fetch = vi.fn(async (url, opts) => {
    const u = new URL(String(url), 'http://x')
    if (opts?.method && opts.method !== 'GET') { sent.push([opts.method, u.pathname, JSON.parse(opts.body)]); return answer.write?.(u, opts) ?? ok({}) }
    asked.push(u)
    if (u.pathname === '/api/j2/options') return answer.options?.() ?? ok({ strategies })
    if (u.pathname.startsWith('/api/j2/options/')) return answer.one?.(u) ?? no(404)
    if (u.pathname !== '/api/j2/trades') return ok({})
    if (answer.trades) return answer.trades(u)
    return ok({ trades: u.searchParams.get('limit') === '1' ? trades.slice(0, 1) : trades, total: answer.total ?? trades.length, window: days })
  })
})
afterEach(() => vi.restoreAllMocks())

const Where = () => { const l = useLocation(); return <output data-testid="where">{l.pathname + l.search}</output> }
const at = () => screen.getByTestId('where').textContent
function Card({ children }) {
  const [items, setItems] = useState(null)
  return <section><Where />{items?.length > 0 && <MenuButton label="Card options" items={items} />}<CardMenuContext.Provider value={setItems}>{children}</CardMenuContext.Provider></section>
}
function log({ route = '/journal/trades?seg=closed', settings = { tradingMode: 'both', setups: ['VCP', 'Flag'] }, view = null, clear = vi.fn() } = {}) {
  const tab = <TradeJournalTab settings={settings} />
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><MemoryRouter initialEntries={[route]}>
      <Card>{view ? <BoardFiltersContext.Provider value={{ view, clear }}>{tab}</BoardFiltersContext.Provider> : tab}</Card>
    </MemoryRouter></SWRConfig>)
  return { clear }
}
const names = () => [...document.querySelectorAll('tbody tr')].map((tr) => tr.querySelector('td a, td button').textContent)
const loaded = () => screen.findByRole('table', { name: 'Trades' })
const figure = (name) => screen.getByText(name).nextSibling.textContent
const reads = (path) => asked.filter((u) => u.pathname === path)
const menu = async () => { await userEvent.setup().click(screen.getByRole('button', { name: 'Card options' })); return screen.getAllByRole('menuitem') }

describe('which trades', () => {
  it('every one that matches, in one read without a page', async () => {
    log({ route: '/journal/trades?seg=closed&sc_sym=NV&sc_side=Long' })
    await loaded()
    const [first] = reads('/api/j2/trades')
    expect(Object.fromEntries(first.searchParams)).toEqual({ symbol: 'NV', sides: 'Long' })
    expect(screen.queryByRole('button', { name: /next|prev/i })).toBeNull()
  })
  it('the closed options with them, once each, newest first', async () => {
    strategies = [option('o1', 'TSLA', '2026-06-03'), option('o2', 'NVDA', '2026-06-01')]
    log()
    await loaded()
    expect(names()).toEqual([expect.stringMatching(/^TSLA /), 'NVDA', 'AAPL', expect.stringMatching(/^NVDA /)])      // by the day it was closed; the two of one day in the server's order
    expect(figure('Trades')).toBe('4')
  })
  // The log asked for the ones a member closed by hand. One that ran out worthless was in the calendar's day and not here.
  it('an option that expired, was assigned or was rolled is over too; an open one is not', async () => {
    trades = []
    strategies = ['closed', 'expired', 'assigned', 'rolled', 'open'].map((status, i) => option(`o${i}`, `S${i}`, '2026-06-03', { status }))
    log()
    await loaded()
    expect(names().map((n) => n.slice(0, 2)).sort()).toEqual(['S0', 'S1', 'S2', 'S3'])
    expect(reads('/api/j2/options')[0].searchParams.get('status')).toBeNull()
  })
  it.each([['shares', ['NVDA', 'AAPL']], ['options', ['TSLA']]])('a member who trades %s sees those', async (tradingMode, want) => {
    strategies = [option('o1', 'TSLA', '2026-06-03')]
    log({ settings: { tradingMode } })
    await loaded()
    expect(names()).toEqual(want.map((n) => expect.stringContaining(n)))
  })
  it("on a board: the board's own filter, and the options held to the days the server says it came to", async () => {
    days = { from: '2026-06-02', to: '2026-06-30' }
    strategies = [option('in', 'NVDA', '2026-06-15'), option('early', 'NVDA', '2026-05-15'), option('other', 'NVDL', '2026-06-15')]
    log({ view: { range: '30d', scope: { symbol: 'NVDA' } } })
    await loaded()
    expect(Object.fromEntries(reads('/api/j2/trades')[0].searchParams)).toEqual({ range: '30d', symbol: 'NVDA', symbol_exact: 'true' })
    await waitFor(() => expect(names()).toHaveLength(3))      // the two shares the server answered with, and the one option
  })
  // Two accounts in one table, and no row said whose it was.
  it.each([[false, 'one account: nothing to tell apart'], [true, 'all of them: each row says which it is in, options too']])('all accounts %s, %s', async (all) => {
    Object.assign(world, { all })
    trades = [share('t1', 'AAPL', { accountId: 'acc1' }), share('t2', 'NVDA', { accountId: 'acc2' })]
    strategies = [option('o1', 'TSLA', '2026-06-03', { accountId: 'acc2' })]
    log()
    const heads = [...(await loaded()).querySelectorAll('thead th')].map((th) => th.textContent.replace(/[▲▼]/g, ''))
    expect(heads.slice(0, 4)).toEqual(all ? ['Symbol', 'Side', 'Account', 'Entry date'] : ['Symbol', 'Side', 'Entry date', 'Exit date'])
    if (all) expect([...document.querySelectorAll('tbody tr')].map((tr) => tr.children[2].textContent)).toEqual(['Swing IRA', 'Swing IRA', 'Robinhood'])
  })
  it('All accounts: every trade goes by its own account, not by the settings of the first one', async () => {
    world.all = true
    world.modes = ['options', 'both']
    trades = [share('t1', 'AAPL', { accountId: 'acc1' }), share('t2', 'NVDA', { accountId: 'acc2' })]
    strategies = [option('o1', 'TSLA', '2026-06-03', { accountId: 'acc1' })]
    log({ settings: { tradingMode: 'options' } })
    await loaded()
    expect(names()).toEqual([expect.stringMatching(/^TSLA /), 'NVDA'])
    expect(screen.getByText('1 share trade is hidden, but still counts in your results: some of your accounts show one kind only. Change it in the menu at the top, under Account settings.')).toBeInTheDocument()
  })
  // "The last 3" of the figures are the newest three of both kinds: two of them are options, and the third option is in no figure.
  it('"last 3 trades" of an account that shows shares only: how many of the three that count are hidden', async () => {
    days = { lastN: 3, from: null, to: null }
    trades = [share('t1', 'AAPL', { exitDate: '2026-06-10' }), share('t2', 'NVDA', { exitDate: '2026-06-05' }), share('t3', 'MSFT', { exitDate: '2026-06-01' })]
    strategies = [option('a', 'TSLA', '2026-06-09'), option('b', 'AMD', '2026-06-06'), option('c', 'META', '2026-06-03')]
    log({ view: { range: 'last3' }, settings: { tradingMode: 'shares' } })
    await loaded()
    expect(names()).toEqual(['AAPL', 'NVDA', 'MSFT'])
    expect(await screen.findByText(/^2 option trades are hidden, but still count in your results: only shares are shown\./)).toBeInTheDocument()
  })
  it('"last 3 trades" are the newest three of shares and options together, and a trade opens among those', async () => {
    days = { lastN: 3, from: null, to: null }
    trades = [share('t1', 'AAPL', { exitDate: '2026-06-10' }), share('t2', 'NVDA', { exitDate: '2026-06-05' }), share('t3', 'MSFT', { exitDate: '2026-06-01' })]
    strategies = [option('in', 'TSLA', '2026-06-06'), option('out', 'AMD', '2026-06-04')]
    log({ view: { range: 'last3' } })
    await loaded()
    await waitFor(() => expect(names()).toEqual(['AAPL', expect.stringMatching(/^TSLA /), 'NVDA']))
    expect(figure('Trades')).toBe('3')
    await userEvent.setup().click(screen.getByRole('link', { name: 'AAPL' }))
    expect(new URLSearchParams(at().split('?')[1]).get('sc_from')).toBe('2026-06-05')
  })
  it('on a board that address has the board\'s symbol, whole', async () => {
    log({ view: { range: 'last_90d', scope: { symbol: 'AAPL' } } })
    await loaded()
    expect(screen.getByRole('link', { name: 'AAPL' })).toHaveAttribute('href', '/journal-2-0/trade/t1?sc_sym=AAPL&sc_exact=1&sc_v=1')
  })
  it('and one of every trade says nothing', async () => {
    log({ view: { range: 'all' } })
    await loaded()
    expect(screen.getByRole('link', { name: 'AAPL' })).toHaveAttribute('href', '/journal-2-0/trade/t1')
  })
  it('a share trade opens on its own page, carrying the filter it was found under', async () => {
    log({ route: '/journal/trades?seg=closed&sc_sym=AA' })
    await loaded()
    await userEvent.setup().click(screen.getByRole('link', { name: 'AAPL' }))
    expect(at()).toBe('/journal-2-0/trade/t1?seg=closed&sc_sym=AA')
  })
})

it('the figures are of the trades listed, after fees; under ten there is no percent', async () => {
  trades = [share('t1', 'AAPL', { pnlDollarNet: 100 }), share('t2', 'NVDA', { pnlDollarNet: -40, result: 'Loss', rMultiple: null })]
  strategies = [option('o1', 'TSLA', '2026-06-03', { pnlDollar: 1200 })]
  log()
  await loaded()
  expect([figure('Trades'), figure('Win rate'), figure('Average R')]).toEqual(['3', '2 of 3', '+1.0Rof 1'])
  expect(screen.getByText('+$1,260')).toHaveAttribute('data-private')
})

describe('the menu of its card', () => {
  const words = (items) => items.map((m) => m.textContent)
  it('on the page: the columns and deleting; the filter bar there has the export', async () => {
    log()
    await loaded()
    expect(words(await menu())).toEqual(['Choose columns', 'Delete all trades'])
  })
  it('on a board: the same trades as a file too', async () => {
    log({ view: { range: '30d' } })
    await loaded()
    expect(words(await menu())).toEqual(['Choose columns', 'Export as CSV', 'Export as JSON', 'Delete all trades'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Export as CSV' }))
    expect(world.exported).toEqual([['csv', { range: '30d' }, 'both']])      // the file holds what this account's log holds
  })
  it('on a phone there are no columns to choose', async () => {
    world.phone = true
    log()
    await screen.findByRole('list', { name: 'Trades' })
    expect(words(await menu())).toEqual(['Delete all trades'])
  })
  it('with nothing listed there is nothing to export or delete', async () => {
    trades = []
    log({ view: { range: '30d' } })
    await screen.findByText('No closed trades yet.', { exact: false })
    for (const item of (await menu()).slice(1)) expect(item).toBeDisabled()
  })
  // The window used to say how many the filter showed, and deleted all of them.
  it('deleting says how many there are in ALL, wants the word typed, and tells what it did', async () => {
    answer = { total: 236, write: () => ok({ deleted: 236 }) }
    log({ route: '/journal/trades?seg=closed&sc_sym=AA' })
    await loaded()
    await menu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete all trades' }))
    const ask = await screen.findByRole('dialog')
    await waitFor(() => expect(ask).toHaveTextContent('236'))
    expect(Object.fromEntries(reads('/api/j2/trades').at(-1).searchParams)).toEqual({ limit: '1' })      // no filter in that count
    const go = within(ask).getByRole('button', { name: 'Delete all trades' })
    expect(go).toBeDisabled()
    await userEvent.setup().type(within(ask).getByRole('textbox'), 'DELETE')
    fireEvent.click(go)
    expect(await screen.findByText('Deleted 236 trades')).toBeInTheDocument()
    expect(sent).toEqual([['DELETE', '/api/j2/trades', { confirm: 'DELETE' }]])
  })
})

describe('the setup, changed on its row', () => {
  const pick = async (name) => {
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /^Setup for AAPL/ }))
    await user.click(screen.getByRole('option', { name }))
  }
  const now = () => screen.getByRole('button', { name: /^Setup for AAPL/ }).textContent
  it('is written on the row before the server has answered, and saved', async () => {
    let done
    answer.write = () => new Promise((r) => { done = () => { trades = [share('t1', 'AAPL', { setup: 'Flag' }), trades[1]]; r(ok(trades[0])) } })
    log()
    await loaded()
    await pick('Flag')
    await waitFor(() => expect(now()).toBe('Flag'))
    expect(sent).toEqual([['PATCH', '/api/j2/trades/t1', { setup: 'Flag' }]])
    await act(async () => { done(); await new Promise((r) => setTimeout(r, 30)) })
    expect(now()).toBe('Flag')      // and still there once everything was read again
  })
  it("an option trade's is saved as the option's own, on a row that carries the same id as a share trade", async () => {
    strategies = [option('t1', 'TSLA', '2026-06-03', { setup: null })]
    const cell = () => screen.getByRole('button', { name: /^Setup for TSLA/ }).textContent
    answer.write = () => { strategies = [{ ...strategies[0], setup: 'Flag' }]; return ok(strategies[0]) }
    log()
    await loaded()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /^Setup for TSLA/ }))
    await user.click(screen.getByRole('option', { name: 'Flag' }))
    await waitFor(() => expect(cell()).toBe('Flag'))
    expect(sent).toEqual([['PUT', '/api/j2/options/t1', { setup: 'Flag' }]])
    expect(now()).toBe('VCP')
    // refused: back to what it was
    vi.spyOn(console, 'error').mockImplementation(() => {})
    answer.write = () => no(500)
    await user.click(screen.getByRole('button', { name: /^Setup for TSLA/ }))
    await user.click(screen.getByRole('option', { name: 'VCP' }))
    expect(await screen.findByText(/^The setup of TSLA .* could not be saved\. It is as it was\.$/)).toBeInTheDocument()
    expect(cell()).toBe('Flag')
  })
  // Sent side by side, the first of two quick picks could reach the server last and be the one that stayed.
  it('two quick picks are saved one after the other, and the row shows the newest all along', async () => {
    const done = []
    answer.write = () => new Promise((r) => { done.push(() => r(ok({}))) })
    log()
    await loaded()
    await pick('Flag')
    await pick('No setup')
    expect(sent.map((x) => x[2].setup)).toEqual(['Flag'])
    await act(async () => { done[0](); await new Promise((r) => setTimeout(r, 30)) })
    expect(sent.map((x) => x[2].setup)).toEqual(['Flag', null])
    expect(now()).not.toMatch(/Flag|VCP/)
    trades = [share('t1', 'AAPL', { setup: null }), trades[1]]
    await act(async () => { done[1](); await new Promise((r) => setTimeout(r, 30)) })
    expect(now()).not.toMatch(/Flag|VCP/)
  })
  it('goes back to what it was when it could not be saved, and says so without the code', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    answer.write = () => no(500)
    log()
    await loaded()
    await pick('Flag')
    expect(await screen.findByText('The setup of AAPL could not be saved. It is as it was.')).toBeInTheDocument()
    expect(now()).toBe('VCP')
    expect(document.body.textContent).not.toMatch(/500|boom/)
  })
})

// Wave 3 (Thesis-Trade Link): a note's linked option trade names it in the address. A share trade and a strategy are two tables with ids of
// their own, and can carry the same one: matching by id alone opened the wrong trade.
describe('an option trade named in the address', () => {
  it('opens in its window, and is taken out of the address so Back does not ask for it again', async () => {
    trades = [share('123', 'NVDA')]
    strategies = [option('123', 'TSLA', '2026-06-03')]
    log({ route: '/journal/trades?openTrade=123' })
    const box = await screen.findByRole('dialog', { name: 'option trade' })
    expect(box).toHaveTextContent(/^TSLA/)
    expect(box).toHaveAttribute('data-option', 'true')
    await waitFor(() => expect(at()).toBe('/journal/trades?seg=closed'))      // and the page stays on the log
    fireEvent.click(within(box).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  // The window puts a step of its own into the history as it opens. Tidying the address after that wrote over it.
  it.each([['in the list', []], ['of another account', [404]]])('the window opens on an address that no longer names it (%s)', async (_which, far) => {
    if (far.length) answer.one = () => ok(option('123', 'TSLA', '2026-06-03'))
    else strategies = [option('123', 'TSLA', '2026-06-03')]
    log({ route: '/journal/trades?openTrade=123' })
    await screen.findByRole('dialog', { name: 'option trade' })
    expect(world.opened).toEqual(['/journal/trades?seg=closed'])
  })
  it('on a board, whatever the board is filtered to, and the address keeps nothing of it', async () => {
    strategies = [option('o9', 'TSLA', '2020-06-03')]
    days = { from: '2026-06-01', to: '2026-06-30' }
    log({ route: '/journal?board=b1&openTrade=o9', view: { range: '30d', scope: { symbol: 'AAPL' } } })
    expect(await screen.findByRole('dialog', { name: 'option trade' })).toHaveTextContent('TSLA')
    await waitFor(() => expect(at()).toBe('/journal?board=b1'))
  })
  it('a share trade is never opened by it', async () => {
    log({ route: '/journal/trades?seg=closed&openTrade=t1' })
    await loaded()
    await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  // The list is of the selected account. Until 2026-12-29 the log opened, nothing else happened, and the address went on asking.
  it('one of another account is read by itself, once, and opens', async () => {
    answer.one = () => ok(option('far', 'IWM', '2026-06-03'))
    log({ route: '/journal/trades?openTrade=far' })
    const box = await screen.findByRole('dialog', { name: 'option trade' })
    expect(box).toHaveTextContent(/^IWM/)
    expect(reads('/api/j2/options/far')).toHaveLength(1)
    await waitFor(() => expect(at()).toBe('/journal/trades?seg=closed'))
    fireEvent.click(within(box).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(names()).toEqual(['NVDA', 'AAPL'])      // it is of another account: it is in no row and in no sum here
  })
  it('nothing is read by itself for one that is in the list', async () => {
    strategies = [option('o9', 'TSLA', '2026-06-03')]
    log({ route: '/journal/trades?openTrade=o9' })
    await screen.findByRole('dialog', { name: 'option trade' })
    expect(asked.filter((u) => u.pathname.startsWith('/api/j2/options/'))).toEqual([])
  })
  it('one that is gone: it is said, and the address does not ask again', async () => {
    log({ route: '/journal?board=b1&openTrade=gone', view: { range: '30d', scope: {} } })
    expect(await screen.findByText('That option trade is no longer in your Journal.')).toBeInTheDocument()
    await waitFor(() => expect(at()).toBe('/journal?board=b1'))
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText('That option trade is no longer in your Journal.')).toBeNull()
  })
  it('one that is still open is in no log: its stock\'s page opens', async () => {
    answer.one = () => ok(option('live', 'SPY', null, { status: 'open' }))
    log({ route: '/journal/trades?openTrade=live' })
    await waitFor(() => expect(at()).toBe('/journal-2-0/position/SPY'))
  })
  it('one that could not be read: it is said, and Try again reads it', async () => {
    answer.one = () => no(500)
    log({ route: '/journal/trades?openTrade=far' })
    expect(await screen.findByText("Couldn't load that option trade.")).toBeInTheDocument()
    answer.one = () => ok(option('far', 'IWM', '2026-06-03'))
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('dialog', { name: 'option trade' })).toHaveTextContent(/^IWM/)
  })
})

describe('when there is nothing to list', () => {
  it('no trade at all: how to add one, in one line', async () => {
    trades = []
    log()
    expect(await screen.findByText(/^No closed trades yet\./)).toHaveAttribute('data-nothing')
    expect(screen.queryByText('Average R')).toBeNull()
  })
  // The list had answered "none on these days" and the count over all of them failed: the log then said there were none at all.
  it('whether there is any trade at all is not known: only these days are spoken of', async () => {
    answer.trades = (u) => (u.searchParams.get('limit') === '1' ? no(500) : ok({ trades: [], total: 0, window: days }))
    log({ view: { range: '30d', scope: {} } })
    expect(await screen.findByText('No trade was closed on these days.')).toBeInTheDocument()
    expect(screen.queryByText(/No closed trades yet/)).toBeNull()
  })
  it('none that matches the filter: that, and the way out of it', async () => {
    trades = []
    answer.total = 12
    const { clear } = log({ view: { range: '30d', scope: { symbol: 'ZZZ' } } })
    expect(await screen.findByText('No closed trades match these filters.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Clear the filters' }))
    expect(clear).toHaveBeenCalledTimes(1)
  })
  it('an account that shows one kind only: the other kind is said to be hidden, not to be none', async () => {
    log({ settings: { tradingMode: 'options' } })
    expect(await screen.findByText(/^2 share trades are hidden, but still count in your results: only options are shown\. .*Account settings\.$/)).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/no closed trades/i)
  })
  // With trades of the kind it shows in the table, nothing said that others were left out, while Performance counted them.
  it('and with trades in the table too: how many are not in it', async () => {
    strategies = [option('o1', 'TSLA', '2026-06-03')]
    log({ settings: { tradingMode: 'shares' } })
    await loaded()
    expect(names()).toEqual(['NVDA', 'AAPL'])
    expect(screen.getByText(/^1 option trade is hidden, but still counts in your results: only shares are shown\. /)).toBeInTheDocument()
  })
  it('none on these days, with no filter to blame', async () => {
    trades = []
    answer.total = 12
    log({ view: { range: '7d' } })
    expect(await screen.findByText('No trade was closed on these days.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Clear the filters' })).toBeNull()
  })
})

it('nothing is added up before shares and options have both answered', async () => {
  let arrive
  answer.options = () => new Promise((done) => { arrive = () => done(ok({ strategies: [option('o1', 'TSLA', '2026-06-03')] })) })
  log()
  await waitFor(() => expect(reads('/api/j2/trades')).toHaveLength(1))
  await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
  expect(screen.queryByRole('table', { name: 'Trades' })).toBeNull()
  await act(async () => { arrive() })
  await loaded()
  expect(figure('Trades')).toBe('3')
})

describe('when a read fails', () => {
  it('never read: words and Try again with the filters still there, no code and no "no trades"; Try again brings them', async () => {
    answer.trades = () => no(429)
    log()
    expect(await screen.findByText("Couldn't load your trades.")).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/429|No closed trades?/)
    expect(screen.getByTestId('filter-bar')).toBeInTheDocument()
    answer.trades = null
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await loaded()
    expect(names()).toEqual(['NVDA', 'AAPL'])
    expect(screen.queryByText("Couldn't load your trades.")).toBeNull()
  })
  it('the options alone: said, and the share trades stay', async () => {
    answer.options = () => no(500)
    log()
    await loaded()
    expect(await screen.findByText("Couldn't load your closed options.")).toBeInTheDocument()
    expect(names()).toEqual(['NVDA', 'AAPL'])
  })
})
