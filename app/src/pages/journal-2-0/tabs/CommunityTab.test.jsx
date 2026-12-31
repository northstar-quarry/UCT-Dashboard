// The community: the traders who share their trades, a row each, and the page of one of them.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: { NVDA: { price: 110 }, SMCI: { price: 45 } } }) }))

import CommunityTab from './CommunityTab'
import { BoardPartContext } from '../lib/tabHotkey'

const trader = (traderId, name, more = {}) => ({ traderId, trader: name, isMe: false, tradeCount: 12, wins: 7, losses: 4, bes: 1,
  winRate: 63.6, avgRMultiple: 0.8, avgPnlPercent: 1.2, avgHoldDays: 3.46, profitFactor: 2.25, firstTradeDate: '2026-10-01', lastTradeDate: '2026-11-20', ...more })
const ADA = trader('u1', 'Ada L')
const ME = trader('u2', 'Grace H', { isMe: true, tradeCount: 40, wins: 10, losses: 30, winRate: 25, avgRMultiple: -0.3, profitFactor: 0.6, lastTradeDate: '2026-12-20' })
const NEW = trader('u3', 'Joan C', { tradeCount: 3, wins: 3, losses: 0, bes: 0, winRate: 100, avgRMultiple: null, profitFactor: null, lastTradeDate: '2026-12-01' })
const closed = (id, result, pnlPercent, more = {}) => ({ id, traderId: 'u1', symbol: 'NVDA', side: 'Long', entryPrice: 100, entryDate: '2026-11-10', exitPrice: 104, exitDate: '2026-11-12', holdDays: 2,
  setup: null, notes: null, pnlPercent, rMultiple: 1.2, result, ...more })
const TRADES = [closed('t1', 'Win', 0.04), closed('t2', 'Win', 0.02), closed('t3', 'Loss', -0.01, { symbol: 'PLTR' })]
const HELD = [
  { id: 'p1', traderId: 'u1', symbol: 'NVDA', side: 'Long', entryPrice: 100, entryDate: '2026-12-01', stopPrice: 95, raiseToBreakeven: true, breakevenStop: 100, setup: 'VCP', notes: null },
  { id: 'p2', traderId: 'u1', symbol: 'SMCI', side: 'Short', entryPrice: 50, entryDate: '2026-12-01', stopPrice: 52, raiseToBreakeven: false, breakevenStop: null, setup: null, notes: null },
]

let answers
beforeEach(() => {
  answers = { traders: { traders: [ADA, ME, NEW] }, trades: { trades: TRADES }, positions: { positions: HELD } }
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    const body = answers[String(url).split('/').pop().split('?')[0]]
    return body ? { ok: true, status: 200, json: async () => body } : { ok: false, status: 503, json: async () => ({}) }
  }))
})
afterEach(() => { vi.unstubAllGlobals() })

const Where = () => <output data-testid="where">{useLocation().search}</output>
const where = () => screen.getByTestId('where').textContent
function show({ at = '/journal/community', onBoard = false } = {}) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <MemoryRouter initialEntries={[at]}>
        <BoardPartContext.Provider value={onBoard}><CommunityTab /></BoardPartContext.Provider>
        <Where />
      </MemoryRouter>
    </SWRConfig>,
  )
}
const names = () => within(screen.getByRole('table')).getAllByRole('rowheader').map((h) => within(h).getByRole('button').textContent)
const row = (name) => screen.getByRole('button', { name }).closest('tr')
const sortBy = (label) => { fireEvent.click(screen.getByRole('button', { name: /^Sort by/ })); fireEvent.click(screen.getByRole('option', { name: label })) }

describe('the list of traders', () => {
  it('has a row for each, with the win rate and what it is out of', async () => {
    show()
    expect(await screen.findByRole('button', { name: 'Ada L' })).toBeInTheDocument()
    expect(row('Ada L')).toHaveTextContent('64% (7 of 11)')
    expect(row('Joan C')).toHaveTextContent('3 of 3')               // three trades make no percent
    expect(row('Grace H')).toHaveTextContent('You')
    expect(row('Ada L')).not.toHaveTextContent('You')
  })

  it('its menu wears the member\'s colours, on a board and on the older page alike', async () => {
    show()
    expect((await screen.findByRole('button', { name: /^Sort by/ })).closest('[data-menus="theme"]')).not.toBeNull()
  })

  it('names its profit factor as the percent one, apart from the Journal profit factor in dollars', async () => {
    show()
    const head = await screen.findByRole('columnheader', { name: 'Profit factor (%)' })
    expect(head.getAttribute('title')).toMatch(/No dollar amounts are shared/)
    expect(row('Ada L').cells[head.cellIndex]).toHaveTextContent('2.25')
    expect(row('Joan C').cells[head.cellIndex]).toHaveTextContent('No losses')
    expect(screen.queryByText(/^Profit factor$/i)).toBeNull()
  })

  it('stands in the order that was chosen; no loss at all beats every factor', async () => {
    show()
    await screen.findByRole('table')
    expect(names()).toEqual(['Grace H', 'Ada L', 'Joan C'])
    sortBy('Profit factor (%)')
    expect(names()).toEqual(['Joan C', 'Ada L', 'Grace H'])
    sortBy('Average R')
    expect(names()).toEqual(['Ada L', 'Grace H', 'Joan C'])
    sortBy('Latest trade')
    expect(names()).toEqual(['Grace H', 'Joan C', 'Ada L'])
  })

  it('finds a trader by name, and leads back when there is none', async () => {
    show()
    fireEvent.change(await screen.findByRole('textbox', { name: 'Search traders by name' }), { target: { value: 'gra' } })
    expect(names()).toEqual(['Grace H'])
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'zzz' } })
    expect(screen.queryByRole('table')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show all traders' }))
    expect(names()).toHaveLength(3)
  })

  it('says how to be the first when nobody shares, with nothing to search or sort', async () => {
    answers.traders = { traders: [] }
    show()
    expect(await screen.findByText(/Nobody shares their trades yet.*“Share this account’s trades with the community” in Account settings/)).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Sort by/ })).toBeNull()
  })

  it('a list that did not load says so and is read again', async () => {
    answers.traders = null
    show()
    expect(await screen.findByText(/Couldn't load the community's traders/)).toBeInTheDocument()
    expect(screen.queryByText(/Nobody shares/)).toBeNull()
    answers.traders = { traders: [ADA] }
    fireEvent.click(screen.getByRole('button', { name: /Try again/ }))
    expect(await screen.findByRole('button', { name: 'Ada L' })).toBeInTheDocument()
  })

  it('does not read trades or positions before a trader is opened', async () => {
    show()
    await screen.findByRole('table')
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/j2/community/traders'])
  })
})

describe('the page of a trader', () => {
  const open = async (name = 'Ada L', opts) => { const view = show(opts); fireEvent.click(await screen.findByRole('button', { name })); return view }

  it('opens from anywhere on the row, is in the address, and Back leads to the row it was opened from', async () => {
    show()
    fireEvent.click(within(await screen.findByRole('table')).getByText('0.60'))   // Grace's profit factor
    expect(await screen.findByRole('heading', { name: 'Grace H' })).toHaveFocus()
    expect(where()).toBe('?trader=u2')
    fireEvent.click(screen.getByRole('button', { name: 'Back to all traders' }))
    expect(await screen.findByRole('button', { name: 'Grace H' })).toHaveFocus()
    expect(where()).toBe('')
  })

  it('asks for the trader\'s own closed trades, not for the latest of everybody', async () => {
    await open('Grace H')
    await screen.findByRole('table', { name: 'Closed trades' })
    expect(fetch.mock.calls.map(([url]) => url)).toContain('/api/j2/community/trades?trader=u2')
  })

  it('opens from its address, and Back then leads to the list', async () => {
    show({ at: '/journal/community?trader=u1' })
    expect(await screen.findByRole('heading', { name: 'Ada L' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back to all traders' }))
    expect(await screen.findByRole('table', { name: 'Traders who share their trades' })).toBeInTheDocument()
    expect(where()).toBe('')
  })

  it('CONTROL: on a board the address belongs to the page around it', async () => {
    await open('Ada L', { at: '/journal?tab=b1', onBoard: true })
    expect(await screen.findByRole('heading', { name: 'Ada L' })).toBeInTheDocument()
    expect(where()).toBe('?tab=b1')
    fireEvent.click(screen.getByRole('button', { name: 'Back to all traders' }))
    expect(await screen.findByRole('button', { name: 'Ada L' })).toHaveFocus()
  })

  it('says it when the trader of the address does not share any more', async () => {
    show({ at: '/journal/community?trader=gone' })
    expect(await screen.findByText('That trader does not share their trades any more.')).toBeInTheDocument()
    expect(screen.getByRole('table')).toBeInTheDocument()
  })

  it('shows no figure in dollars: they are not shared, so they are not zero', async () => {
    const { container } = await open()
    await screen.findByRole('table', { name: 'Closed trades' })
    expect(container.textContent).not.toMatch(/\$0(\.00)?\b/)
    expect(container.textContent).not.toMatch(/Total P&L|Largest|Average P&L/)
    expect(screen.queryByRole('columnheader', { name: 'P&L' })).toBeNull()
  })

  it('takes its figures from the whole record, and says what only the latest trades say', async () => {
    await open()
    const figures = screen.getByRole('region', { name: 'Figures' })
    await waitFor(() => expect(figures).toHaveTextContent('Average win+3.00%'))
    expect(figures).toHaveTextContent('Win rate64%(7 of 11)')           // not 2 of the 3 trades that are listed
    expect(figures).toHaveTextContent('Average hold3.5 days')
    expect(figures).toHaveTextContent('Average loss-1.00%')
    expect(figures).toHaveTextContent('Longest streaks2 wins, 1 loss')
    expect(figures).toHaveTextContent('Average win, average loss and streaks are from the latest 3 trades.')
    expect(screen.getByRole('heading', { name: /Closed trades/ })).toHaveTextContent('latest 3 of 12')
  })

  it('CONTROL: a record that is listed whole needs no such line', async () => {
    answers.traders = { traders: [trader('u1', 'Ada L', { tradeCount: 3 })] }
    await open()
    await screen.findByRole('table', { name: 'Closed trades' })
    expect(screen.queryByText(/are from the latest/)).toBeNull()
    expect(screen.getByRole('heading', { name: /Closed trades/ })).toHaveTextContent(/^Closed trades3$/)
  })

  it('works out an open position from its own side, and names a stop at breakeven', async () => {
    await open()
    const table = await screen.findByRole('table', { name: 'Open positions' })
    const [nvda, smci] = within(table).getAllByRole('row').slice(1)
    expect(nvda).toHaveTextContent('+10.00%')
    expect(nvda).toHaveTextContent('breakeven$100.00')
    expect(smci).toHaveTextContent('+10.00%')                          // a short that fell
    expect(smci).not.toHaveTextContent('breakeven')
  })

  it('says where a stop is, and that there is none', async () => {
    const [nvda, smci] = HELD
    answers.positions = { positions: [{ ...nvda, breakevenStop: 108 }, { ...smci, stopPrice: 50 }] }      // a broker's import has its entry for a stop
    show({ at: '/journal/community?trader=u1' })
    const table = await screen.findByRole('table', { name: 'Open positions' })
    const [won, none] = ['NVDA', 'SMCI'].map((symbol) => within(table).getByText(symbol).closest('tr'))
    expect(won).toHaveTextContent('in profit$108.00')
    expect(won).toHaveTextContent('Stop $108.00, in profit')
    expect(won).not.toHaveTextContent('breakeven')
    expect(none).toHaveTextContent('No stop')
  })

  it('trades and positions that did not load are not "none"', async () => {
    answers.trades = null
    answers.positions = null
    await open()
    expect(await screen.findByText(/Couldn't load the closed trades/)).toBeInTheDocument()
    expect(screen.getByText(/Couldn't load the open positions/)).toBeInTheDocument()
    expect(screen.queryByText('None now')).toBeNull()
    expect(screen.queryByText('No closed trades are shared now.')).toBeNull()
    expect(screen.getByRole('region', { name: 'Figures' })).toHaveTextContent('Win rate64%(7 of 11)')
  })

  it('says it when no trade is shared any more, with no figures made of none', async () => {
    answers.trades = { trades: [] }
    answers.positions = { positions: [] }
    await open()
    expect(await screen.findByText('No closed trades are shared now.')).toBeInTheDocument()
    expect(await screen.findByText('None now')).toBeInTheDocument()
    expect(screen.queryByText('Average win')).toBeNull()
  })

  it('a long note is cut to two lines until it is asked for', async () => {
    const words = 'Waited for the retest of the breakout. '.repeat(6)
    answers.trades = { trades: [closed('t1', 'Win', 0.04, { notes: words })] }
    await open()
    const [more] = await screen.findAllByRole('button', { name: 'More' })
    expect(more).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(more)
    expect(screen.getAllByRole('button', { name: 'Less' })[0]).toHaveAttribute('aria-expanded', 'true')
  })
})
