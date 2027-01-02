// The open book as a piece of a board: the positions first, how they are shown, what the broker's line may say and where, what a read
// that failed leaves standing, and what a delete does with the keyboard. The rows are PositionsTable.test.jsx and HoldingsList.test.jsx.
import { useState, useSyncExternalStore } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const world = vi.hoisted(() => {
  const w = { phone: false, account: { id: 'a1', name: 'Test' }, other: null, options: {}, read: {}, brokers: [], refresh: null, listeners: new Set(), positions: [] }
  w.set = (next) => { w.positions = next; w.listeners.forEach((f) => f()) }
  return w
})
vi.mock('../hooks/useJ2Positions', () => ({
  default: function useJ2Positions() {
    const positions = useSyncExternalStore((f) => { world.listeners.add(f); return () => world.listeners.delete(f) }, () => world.positions)
    return { positions, isLoading: false, error: null, failed: false, refresh: world.refresh, ...world.read }
  },
}))
vi.mock('../hooks/useJ2OptionStrategies', () => ({ default: () => ({ strategies: NO_OPTIONS, isLoading: false, error: null, failed: false, refresh: vi.fn(), ...world.options }) }))
vi.mock('../hooks/useJ2OptionMarks', () => ({ default: () => ({ marks: null }) }))
vi.mock('../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: world.other ? null : 'a1', account: world.other ? null : world.account, accounts: [world.account, world.other].filter(Boolean), isAllAccounts: Boolean(world.other) }) }))
vi.mock('../hooks/useJ2Nudges', () => ({ default: () => ({ nudges: null }) }))
vi.mock('../hooks/useJ2BrokerPerformance', () => ({ default: () => ({ data: null }) }))
vi.mock('../hooks/useBrokerWarming', () => ({ default: () => ({ warming: false, broker: null }) }))
vi.mock('../hooks/useSyncTrust', () => ({ default: () => ({ trust: { accounts: world.brokers } }) }))
vi.mock('../hooks/useHoldingsSparklines', () => ({ default: () => ({ closes: {} }) }))
vi.mock('../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: world.prices || LIVE, isStreaming: false }) }))
vi.mock('../../../hooks/useBrokerMarkPreference', () => ({ default: () => false }))
vi.mock('../../../hooks/useBreakpoint', async (real) => ({ ...(await real()), useIsPhone: () => world.phone, useIsTouch: () => world.phone }))
vi.mock('../../../components/TickerPopup', () => ({ default: ({ sym }) => <div data-testid="big-chart">{sym}</div> }))
vi.mock('../components/BrokerAccountHero', () => ({ default: ({ positions, options }) => <div data-testid="account-chart" data-book={[...positions, ...options].map((x) => x.id).join()} /> }))
vi.mock('../components/NudgesBanner', () => ({ default: () => null }))
vi.mock('../components/PortfolioAttentionBanner', () => ({ default: () => null }))
vi.mock('../components/trust/SyncTrustCenter', () => ({ default: () => <div data-testid="broker-line" /> }))

import OpenPositionsTab from './OpenPositionsTab'
import MenuButton from '../board/MenuButton'
import { OpenBookSummary } from '../components/OpenBookStats'
import { BoardFiltersContext } from '../lib/boardScope'
import { CardMenuContext } from '../lib/cardMenu'

const NO_OPTIONS = [], LIVE = { AAPL: { price: 110, change_pct: 2 } }
const pos = (id, symbol, more) => ({ id, symbol, side: 'Long', shares: 10, originalShares: 10, entryPrice: 100, stopPrice: 95, entryDate: '2026-09-01T00:00:00Z', ...more })
const CALL = { id: 'o1', status: 'open', underlying: 'CRWV', strategyType: 'long_call', netEntry: 400, brokerCurrentValue: 600, entryDate: '2026-09-01', legs: [{ legIndex: 0, side: 'buy', contractType: 'call', strike: 110, expiration: '2099-10-16', qty: 2, entryPrice: 2 }] }
const BROKER = { id: 'a1', name: 'Schwab', balanceSource: 'broker', brokerTotalEquity: 20_000, brokerCash: 18_900, brokerBuyingPower: 40_000 }

const Where = () => <output data-testid="where">{useLocation().pathname}</output>
/** The card it stands on: its "…" holds what the piece puts there. */
function Card({ children }) {
  const [items, setItems] = useState(null)
  return <section><Where />{items?.length > 0 && <MenuButton label="Card options" items={items} />}<CardMenuContext.Provider value={setItems}>{children}</CardMenuContext.Provider></section>
}
const book = (props, view = null) => {
  const tab = <OpenPositionsTab settings={{}} {...props} />
  const clear = vi.fn()
  return { clear, ...render(<MemoryRouter><Card>{view ? <BoardFiltersContext.Provider value={{ view, clear }}>{tab}</BoardFiltersContext.Provider> : tab}</Card></MemoryRouter>) }
}
const table = () => screen.queryByRole('table', { name: 'Open positions' })
const menu = (name) => { fireEvent.click(screen.getByRole('button', { name })); return screen.getAllByRole('menuitem', { hidden: true }).concat(screen.queryAllByRole('menuitemradio')) }
const e500 = new Error('500')

beforeEach(() => {
  localStorage.clear()
  Object.assign(world, { phone: false, prices: null, account: { id: 'a1', name: 'Test' }, other: null, options: {}, read: {}, brokers: [], positions: [pos(1, 'AAPL'), pos(2, 'MSFT'), pos(3, 'NVDA')], refresh: vi.fn(async () => world.set([...world.positions])) })
})

describe('how it is shown', () => {
  it('a table to begin with; the list is in the menu of the card, and the choice is kept', () => {
    const { unmount } = book()
    expect(table()).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Card options' }))
    expect(screen.getByRole('menuitemradio', { name: 'Table' })).toBeChecked()
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'List' }))
    expect(table()).toBeNull()
    expect(screen.getAllByTestId('holding-sym')).toHaveLength(3)
    expect(localStorage.getItem('uct.j2.openPositions.view')).toBe('list')
    unmount()
    book()
    expect(table()).toBeNull()
  })
  it('the columns are chosen from the same menu, and only a table has them', () => {
    book()
    fireEvent.click(screen.getByRole('button', { name: 'Card options' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Choose columns' }))
    const box = screen.getByRole('dialog', { name: 'Column visibility and order' })
    fireEvent.click(within(box).getByRole('checkbox', { name: 'Show Side' }))
    expect([...table().querySelectorAll('thead th')].map((th) => th.textContent)).not.toContain('Side')
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Card options' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'List' }))
    fireEvent.click(screen.getByRole('button', { name: 'Card options' }))
    expect(screen.queryByRole('menuitem', { name: 'Choose columns' })).toBeNull()
  })
  it('on a phone it is always the list, with nothing to choose', () => {
    world.phone = true
    localStorage.setItem('uct.j2.openPositions.view', 'table')
    book()
    expect(table()).toBeNull()
    expect(screen.getAllByTestId('holding-sym')).toHaveLength(3)
    expect(screen.queryByRole('button', { name: 'Card options' })).toBeNull()
  })
  // Two accounts in one book, and no row said whose it was.
  it.each([[false], [true]])('with all accounts chosen each row says which it is in, options too (phone %s)', (phone) => {
    Object.assign(world, { phone, other: { id: 'a2', name: 'Swing IRA' }, positions: [pos(1, 'AAPL', { accountId: 'a1' }), pos(2, 'MSFT', { accountId: 'a2' })], options: { strategies: [{ ...CALL, accountId: 'a2' }] } })
    book()
    if (phone) {
      expect(screen.getByText(/shares · Test$/)).toBeInTheDocument()
      expect(screen.getAllByText(/ · Swing IRA$/)).toHaveLength(2)
    } else {
      expect(within(table()).getByRole('columnheader', { name: 'Account' })).toBeInTheDocument()
      expect([...table().querySelectorAll('tbody tr')].map((tr) => `${tr.children[0].textContent}: ${tr.children[2].textContent}`)).toEqual(['AAPL: Test', 'CRWV Oct 16 $110C: Swing IRA', 'MSFT: Swing IRA'])
    }
  })
  it('there is no button of its own on it: adding one is the bar’s, the rest is in the menus', () => {
    book()
    const said = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') || b.textContent)
    expect(said.filter((w) => /add|log |view|column|import/i.test(w))).toEqual([])
  })
  it.each([['shares', ['AAPL', 'MSFT', 'NVDA']], ['options', ['CRWV Oct 16 $110C']], ['both', ['AAPL', 'CRWV Oct 16 $110C', 'MSFT', 'NVDA']]])('a member who trades %s sees those, and the figures over them count those', (tradingMode, names) => {
    world.options = { strategies: [CALL] }
    book({ settings: { tradingMode } })
    expect(screen.getByText('Positions').parentElement).toHaveTextContent(`Positions${names.length}`)
    expect([...table().querySelectorAll('tbody tr')].map((tr) => tr.querySelector('a').textContent.replace(/ \d{4}/, '').replace(', ', ' '))).toEqual(names.map((n) => expect.stringContaining(n.slice(0, 4))))
  })
})

describe('what stands around the positions', () => {
  const line = () => screen.getByTestId('broker-line')
  const after = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
  it('one line about the broker: under the positions while all is well, over them when it needs the member', () => {
    world.brokers = [{ brokerageName: 'Schwab', status: 'active', lastSyncAt: new Date().toISOString() }]
    const { unmount } = book()
    expect(after(table(), line())).toBe(true)
    unmount()
    world.brokers = [{ brokerageName: 'Schwab', status: 'broken' }]
    book()
    expect(after(line(), table())).toBe(true)
    expect(screen.getAllByTestId('broker-line')).toHaveLength(1)
  })
  it("a broker account says what it is worth; its chart unfolds under the figure and stays as the member left it", () => {
    world.account = BROKER
    const { unmount } = book()
    expect(screen.getByText('Buying power')).toBeInTheDocument()
    expect(screen.queryByText('Positions')).toBeNull()      // said by the rows
    expect(screen.queryByTestId('account-chart')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Account value' }))
    expect(screen.getByTestId('account-chart')).toBeInTheDocument()
    expect(localStorage.getItem('uct.j2.openPositions.account')).toBe('open')
    unmount()
    book()
    expect(screen.getByTestId('account-chart')).toBeInTheDocument()
  })
  it('its chart is of the whole account, whatever the list leaves out', () => {
    localStorage.setItem('uct.j2.openPositions.account', 'open')
    Object.assign(world, { account: BROKER, positions: [pos(1, 'AAPL')], options: { strategies: [CALL] } })
    book({ settings: { tradingMode: 'shares' } })
    expect(screen.queryByText(/CRWV/)).toBeNull()
    expect(screen.getByTestId('account-chart')).toHaveAttribute('data-book', `${pos(1, 'AAPL').id},${CALL.id}`)
  })
  it('options past their last day are closed as expired from one line, and the member is told', async () => {
    const refresh = vi.fn()
    world.options = { strategies: [{ ...CALL, legs: [{ ...CALL.legs[0], expiration: '2020-01-17' }] }], refresh }
    globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }))
    book()
    expect(screen.getByRole('alert')).toHaveTextContent('An option has expired: CRWV.')
    fireEvent.click(screen.getByRole('button', { name: 'Close as expired' }))
    expect(await screen.findByText('Closed as expired')).toBeInTheDocument()
    const [url, sent] = globalThis.fetch.mock.calls[0]
    expect([url, sent.method, JSON.parse(sent.body)]).toEqual(['/api/j2/options/mark-expired-batch', 'POST', { strategyIds: ['o1'] }])
    expect(refresh).toHaveBeenCalled()
  })
  it('one with a leg that still runs is not over; and nothing is called closed that the server left open', async () => {
    const near = { ...CALL.legs[0], expiration: '2020-01-17' }, two = (id, ...legs) => ({ ...CALL, id, strategyType: 'calendar', legs })
    world.options = { strategies: [two('o1', near, { ...CALL.legs[0], legIndex: 1 })], refresh: vi.fn() }
    const { unmount } = book()
    expect(screen.queryByRole('alert')).toBeNull()
    unmount()
    world.options = { strategies: [two('o1', near), two('o2', near)], refresh: vi.fn() }
    for (const [marked, said] of [[1, '1 of 2 options closed as expired. The others could not be closed.'], [0, 'Those options could not be closed. Nothing was changed.']]) {
      globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ marked, skipped: [] }) }))
      const { unmount: gone } = book()
      fireEvent.click(screen.getByRole('button', { name: 'Close as expired' }))
      expect(await screen.findByText(said)).toBeInTheDocument()
      gone()
    }
  })
  it('a board’s filter that hides them all is said, and can be cleared there; "no open positions" would be untrue', () => {
    const { clear } = book({}, { scope: { symbol: 'TSLA' } })
    expect(screen.getByText('None of your 3 open positions match this board’s filters.')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/no open positions\./i)
    fireEvent.click(screen.getByRole('button', { name: 'Clear the filters' }))
    expect(clear).toHaveBeenCalledTimes(1)
  })
  it('an account that shows options only: the shares it holds are said to be hidden, not to be none', () => {
    book({ settings: { tradingMode: 'options' } })
    expect(screen.getByText(/^3 share positions are hidden: only options are shown\. .*Account settings\.$/)).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/no open positions/i)
  })
  it('All accounts: the first account\'s "Options only" hides its own shares and nobody else\'s', () => {
    world.account = { id: 'a1', name: 'Test', tradingMode: 'options' }
    world.other = { id: 'a2', name: 'Swing', tradingMode: 'both' }
    world.positions = [pos('p1', 'AAPL', { accountId: 'a1' }), pos('p2', 'NVDA', { accountId: 'a2' })]
    book({ settings: { tradingMode: 'options' } })
    const rows = within(table()).getAllByRole('row').map((r) => r.textContent)
    expect(rows.some((r) => /NVDA/.test(r))).toBe(true)
    expect(rows.some((r) => /AAPL/.test(r))).toBe(false)
  })
})

// The open book is asked for every 15 seconds. ONE failed answer took every position off the screen until the next good one, and the
// notice printed the status code.
describe('when a read fails', () => {
  const retry = () => screen.getByRole('button', { name: 'Try again' })
  it('while it loads: the shape of the rows, said once', () => {
    world.read = { isLoading: true }
    world.positions = []
    book()
    expect(screen.getByText('Loading positions…')).toHaveClass('sr-only')
    expect(document.body.textContent).not.toMatch(/no open positions/i)
  })
  it.each([['the options', 'options'], ['the shares', 'read']])('%s are still on their way: no count of the other half alone', (_, late) => {
    if (late === 'read') world.positions = []
    world.options = { strategies: late === 'options' ? NO_OPTIONS : [CALL] }
    world[late] = { ...world[late], isLoading: true }
    book()
    expect(screen.getByText('Positions').parentElement).not.toHaveTextContent(/[0-9]/)
    expect(table()).toBeNull()
  })
  it('a refresh that failed keeps the positions and says it did not refresh', async () => {
    world.read = { error: e500 }
    book()
    expect(table()).toBeInTheDocument()
    expect(screen.getByText("Couldn't refresh your open positions. What you see is from the last time it loaded.")).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/500/)
    fireEvent.click(retry())
    expect(world.refresh).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(retry()).toBeEnabled())
  })
  it('a book that was never read is the notice alone', () => {
    world.read = { error: e500, failed: true }
    world.positions = []
    book()
    expect(screen.getByText("Couldn't load your open positions.")).toBeInTheDocument()
    expect(table()).toBeNull()
    expect(document.body.textContent).not.toMatch(/no open positions|500/i)
  })
  it('options that did not load are said; the shares stay', () => {
    world.options = { error: e500, failed: true }
    book()
    expect(screen.getByText("Couldn't load your open options.")).toBeInTheDocument()
    expect(table()).toBeInTheDocument()
  })
  it('CONTROL: nothing failed, nothing said', () => {
    book()
    expect(document.querySelector('[data-load-failed]')).toBeNull()
  })
  it("the board's line of figures stays through a failed refresh too, and says so when the book was never read", () => {
    world.read = { error: e500 }
    const { unmount } = render(<MemoryRouter><OpenBookSummary settings={{}} /></MemoryRouter>)
    expect(document.querySelector('[data-load-failed]')).toBeNull()
    expect(screen.getByText('Unrealized')).toBeInTheDocument()
    unmount()
    world.read = { error: e500, failed: true }
    world.positions = []
    render(<MemoryRouter><OpenBookSummary settings={{}} /></MemoryRouter>)
    expect(screen.getByText("Couldn't load your open positions.")).toBeInTheDocument()
  })
})

describe('the line of figures, when prices are missing', () => {
  const figure = (name) => screen.getByText(name).closest('[class*="stat"]').children[1]
  const unmarked = (id) => ({ ...CALL, id, brokerCurrentValue: null })
  // "Invested $0 0%, Unrealized $0" over two rows of dashes (2026-12-28).
  it('options alone, and no price for any of them: a dash with the reason, never $0', () => {
    Object.assign(world, { positions: [], options: { strategies: [unmarked('o1'), unmarked('o2')] } })
    book()
    expect(figure('Positions')).toHaveTextContent('2')
    for (const name of ['Invested', 'Unrealized']) expect(figure(name).querySelector('[title]').title).toBe('There are no prices for them right now.')
  })
  it('one of two has a price: its sum stands, and how many are not in it', () => {
    Object.assign(world, { positions: [], options: { strategies: [CALL, unmarked('o2')] } })
    book()
    expect(figure('Invested')).toHaveTextContent(/^\$600.*1 without a price$/)
    expect(figure('Unrealized')).toHaveTextContent('+$200')
  })
  it('shares with a price beside an option without one', () => {
    Object.assign(world, { positions: [pos(1, 'AAPL')], options: { strategies: [unmarked('o1')] } })
    book()
    expect(figure('Invested')).toHaveTextContent(/^\$1,100.*1 without a price$/)
  })
})

describe('what can be done with a row', () => {
  it('is all in its menu, in words', async () => {
    book()
    menu('Options for AAPL')
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Open the position', 'Chart and research', 'Edit', 'Close position', 'Delete'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Chart and research' }))
    expect(screen.getByTestId('big-chart')).toHaveTextContent('AAPL')
    menu('Options for AAPL')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open the position' }))
    expect(screen.getByTestId('where')).toHaveTextContent('/journal-2-0/position/AAPL')
  })

  it.each([['by day', null, '110'], ['in the evening, as its row says it', { AAPL: { price: 110, ext_price: 112.5, ext_session: 'post_market' } }, '112.5']])('closing one begins with the price of now %s', async (_, prices, now) => {
    world.prices = prices
    book()
    menu('Options for AAPL')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Close position' }))
    expect(within(await screen.findByRole('dialog', { name: 'Close AAPL' })).getByDisplayValue(now)).toBeInTheDocument()
  })

  // ⛔ Wave 10 follow-up F7, Part C: a delete takes away the row the keyboard was in, so the place to go on from is noted before it.
  describe('a delete never drops the keyboard', () => {
    beforeEach(() => {
      globalThis.fetch = vi.fn(async (url, opts) => {
        const id = Number(String(url).split('/').pop())
        if (opts?.method === 'DELETE') world.positions = world.positions.filter((p) => p.id !== id)      // the refresh shows it
        return { ok: true, status: 200, json: async () => ({}) }
      })
    })
    const remove = async (sym) => {
      const user = userEvent.setup()
      await user.click(await screen.findByRole('button', { name: `Options for ${sym}` }))
      await user.click(screen.getByRole('menuitem', { name: 'Delete' }))
      const ask = await screen.findByRole('dialog', { name: `Delete ${sym}?` })
      expect(ask).toHaveTextContent('This removes the open long position: 10 shares at $100.00.')
      await user.click(within(ask).getByRole('button', { name: 'Delete position' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      await waitFor(() => expect(screen.queryByRole('button', { name: `Options for ${sym}` })).toBeNull())      // CONTROL: its row is gone
      await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
      return document.activeElement
    }
    it.each(['table', 'list'])('it goes to the next row as they stand on the screen (%s)', async (view) => {
      localStorage.setItem('uct.j2.openPositions.view', view)
      localStorage.setItem('uct.j2.holdings.sort', '{"key":"symbol","dir":"asc"}')
      book()
      expect((await remove('AAPL')).getAttribute('data-row-key')).toBe('2')      // MSFT
      expect(screen.getByText('Deleted AAPL')).toBeInTheDocument()
    })
    it('from the last row to the one before it', async () => {
      book()
      expect((await remove('NVDA')).getAttribute('data-row-key')).toBe('2')
    })
    it('from the only row to the book itself', async () => {
      world.positions = [pos(7, 'AMD')]
      book()
      expect(await remove('AMD')).toHaveAttribute('data-rows-of-book')
    })
    it('an option is asked about under the name its row has', async () => {
      Object.assign(world, { positions: [], options: { strategies: [CALL] } })
      book()
      const user = userEvent.setup()
      for (const [row, title] of [['Close strategy', 'Close CRWV Oct 16 $110C'], ['Delete', 'Delete CRWV Oct 16 $110C?']]) {
        await user.click(screen.getByRole('button', { name: 'Options for CRWV Oct 16 $110C' }))
        await user.click(screen.getByRole('menuitem', { name: row }))
        const box = await screen.findByRole('dialog', { name: title })
        if (row === 'Delete') await user.click(within(box).getByRole('button', { name: 'Delete strategy' }))
        else await user.click(within(box).getByRole('button', { name: 'Cancel' }))
      }
      expect(await screen.findByText('Deleted CRWV Oct 16 $110C')).toBeInTheDocument()
    })
    it('one that did not work says so and leaves the row', async () => {
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
      globalThis.fetch = vi.fn(async () => ({ ok: false, status: 500, json: async () => ({ detail: 'boom' }) }))
      book()
      const user = userEvent.setup()
      await user.click(screen.getByRole('button', { name: 'Options for AAPL' }))
      await user.click(screen.getByRole('menuitem', { name: 'Delete' }))
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete position' }))
      expect(await screen.findByText('AAPL could not be deleted. Nothing was removed.')).toBeInTheDocument()
      expect(document.body.textContent).not.toMatch(/boom|500/)
      expect(screen.getByRole('button', { name: 'Options for AAPL' })).toBeInTheDocument()
      quiet.mockRestore()
    })
  })
})
