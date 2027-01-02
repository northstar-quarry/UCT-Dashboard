// What is open, as a table: the plan's reference position (§14.7), what stands where there is no figure, how it sorts, and what a press
// does with a chart beside it and without one. The table itself (one Tab stop, all rows sorted, more rows on demand) is BookTable.test.jsx.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { standAt } from '../../../testing/clock'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router-dom'

const notes = vi.hoisted(() => ({ chips: {} }))
vi.mock('../hooks/useThesisChips', () => ({ default: () => ({ chips: notes.chips }) }))
vi.mock('../lib/thesisChips', async (real) => ({ ...(await real()), thesisChipsEnabled: () => true }))

import PositionsTable from './PositionsTable'
import { BoardChartContext, createPickStore } from '../lib/boardChart'
import { positionChoices } from '../lib/positionChoices'
import { POSITIONS_COLUMNS } from '../lib/positionColumns'

standAt('2026-12-28T15:00:00Z')

const YSS = { id: 'yss-1', symbol: 'YSS', side: 'Long', entryDate: '2026-04-09T00:00:00Z', shares: 250, originalShares: 250, entryPrice: 29.57, stopPrice: 27.9, breakevenStop: null, raiseToBreakeven: false, source: 'manual' }
const PRICES = { YSS: { price: 35.53 } }
const CALL = { id: 'o9', isOption: true, symbol: 'CRWV Oct 16 $110C', side: 'Long call', sideKind: 'long', underlying: 'CRWV', entryDate: '2026-04-20', shares: 2, entryPrice: 2, optCurrent: 3, optMarketValue: 600, optPnlDollar: 200, optPnlPercent: 0.5, strategy: { id: 'o9' } }

const Where = () => <output data-testid="where">{useLocation().pathname}</output>
const at = () => screen.getByTestId('where').textContent
function table(positions, { prices = PRICES, store = null, ...rest } = {}) {
  const grid = <PositionsTable positions={positions} prices={prices} accountSize={100_000} columns={POSITIONS_COLUMNS} {...rest} />
  return render(<MemoryRouter><Where />{store ? <BoardChartContext.Provider value={{ store, follows: true }}>{grid}</BoardChartContext.Provider> : grid}</MemoryRouter>)
}
const heads = () => [...document.querySelectorAll('thead th')].map((th) => th.textContent.replace(/[▲▼]/g, ''))
const rowOf = (sym) => screen.getByRole('link', { name: sym }).closest('tr')
const cell = (sym, label) => rowOf(sym).children[heads().indexOf(label)]
const order = () => [...document.querySelectorAll('tbody tr')].map((tr) => tr.querySelector('a').textContent)
const press = (label) => fireEvent.click(screen.getByRole('button', { name: label }))

beforeEach(() => { notes.chips = {} })

describe('the reference position (§14.7)', () => {
  it('every figure of the row', () => {
    table([{ ...YSS, accountId: 'a2' }], { accountNames: new Map([['a2', 'Swing']]) })
    const said = Object.fromEntries(heads().map((h, i) => [h, rowOf('YSS').children[i].textContent]))
    expect(said).toEqual({
      Symbol: 'YSS', Side: 'Long', Account: 'Swing', 'Entry date': 'Apr 9', Shares: '250', Entry: '$29.57', Price: '$35.53', Stop: '$27.90', 'P&L': '+$1,490.00', 'P&L %': '+20.16%',
      '% of account': '8.9%', Risk: '$417.50', 'To stop': '21.5%', 'Risk %': '0.42%', Heat: '$1,907.50', 'Breakeven sell': '55 (22%)',      // 55, not 56: rounded, not up
    })
  })
  it('a card draws only the columns it was given, and Symbol first of them', () => {
    const only = POSITIONS_COLUMNS.filter((c) => ['side', 'symbol'].includes(c.key)).reverse()
    table([YSS], { columns: only })
    expect(heads()).toEqual(['Symbol', 'Side'])
    expect(screen.queryByText('$417.50')).toBeNull()
  })
  it("the member's own size and money can be hidden; prices and percents stay", () => {
    table([YSS])
    const hidden = heads().filter((h, i) => rowOf('YSS').children[i].querySelector('[data-private]'))
    expect(hidden).toEqual(['Shares', 'P&L', 'Risk', 'Heat', 'Breakeven sell'])
  })
})

describe('where there is no figure', () => {
  const why = (sym, label) => within(cell(sym, label)).getByText('—').getAttribute('title')
  it('without a price: a dash that says why, and never a zero', () => {
    table([YSS], { prices: {} })
    for (const label of ['Price', 'P&L', 'P&L %', '% of account', 'To stop', 'Heat', 'Breakeven sell']) expect(why('YSS', label)).toBe('There is no price for it right now.')
    expect(cell('YSS', 'Risk').textContent).toBe('$417.50')      // risk needs no price
  })
  it("a quiet live feed: the broker's last price, and what follows from it", () => {
    table([{ ...YSS, symbol: 'BRK', entryPrice: 100, stopPrice: 90, shares: 10, brokerPrice: 110, source: 'broker' }], { prices: {} })
    expect([cell('BRK', 'Price').textContent, cell('BRK', 'P&L').textContent]).toEqual(['$110.00', '+$100.00'])
  })
  // A position logged without a stop is stored with a stop of 0, a broker's import with its entry price. Neither protects anything: the first
  // was shown as "$0.00" and the whole position was counted as risk.
  it.each([['logged without a stop', { stopPrice: 0, source: 'manual' }], ['imported from a broker', { stopPrice: 29.57, source: 'broker' }]])('%s: no stop, no risk, no heat', (_name, of) => {
    table([{ ...YSS, ...of }])
    for (const label of ['Stop', 'Risk', 'Risk %', 'To stop', 'Heat', 'Breakeven sell']) expect(why('YSS', label)).toBe('No stop set.')
    expect(rowOf('YSS').textContent).not.toMatch(/\$0\.00/)
  })
  it('CONTROL: the same position with a stop has all of them', () => {
    table([{ ...YSS, stopPrice: 25 }])
    expect([cell('YSS', 'Stop').textContent, cell('YSS', 'Risk').textContent]).toEqual(['$25.00', '$1,142.50'])
  })
  it('an account whose size is not known: only the shares of it are missing', () => {
    table([YSS], { accountSize: null })
    for (const label of ['% of account', 'Risk %']) expect(why('YSS', label)).toBe('The size of your account is not known.')
    expect(cell('YSS', 'P&L').textContent).toBe('+$1,490.00')
  })
  it('a date the broker did not give is said to be missing, not guessed', () => {
    table([{ ...YSS, entryEstimated: true }])
    expect(why('YSS', 'Entry date')).toBe('Your broker did not say when it was opened.')
  })
  // Behind its entry the sum asks for more shares than there are: "500 (200%)" is nothing anyone can do.
  it.each([['behind its entry', 28.5], ['through its stop', 27]])('a break-even sell only once it has made enough: %s', (_name, price) => {
    table([YSS], { prices: { YSS: { price } } })
    expect(why('YSS', 'Breakeven sell')).toBe('It has not made enough for that yet.')
  })
  it('a price through the stop is a warning, not a distance', () => {
    table([{ ...YSS, stopPrice: 36 }])
    expect(within(cell('YSS', 'To stop')).getByTitle('The price is through the stop').textContent).toMatch(/^-1\.3%$/)
  })
  it('an option: contracts, premium and result; the rest is not worked out for options', () => {
    table([CALL], { prices: {} })
    const name = 'CRWV Oct 16 $110C'
    expect(['Side', 'Shares', 'Entry', 'Price', 'P&L', 'P&L %', '% of account'].map((h) => cell(name, h).textContent)).toEqual(['Long call', '2', '$2.00', '$3.00', '+$200.00', '+50.0%', '0.6%'])
    expect(why(name, 'Risk')).toBe('Not worked out for options.')
  })
  it.each([
    ["from the broker waits for the broker's next sync", 'broker', 'Its price comes with your broker’s next sync.'],
    ['logged by hand waits for no sync: until 2026-12-31 it was promised one', null, 'No price for it yet.'],
    ['moved out of its broker’s account waits for no sync', 'moved', 'No price for it yet.'],
  ])('an option without a price, %s', (_name, source, says) => {
    table([{ ...CALL, source, optCurrent: null, optMarketValue: null, optPnlDollar: null, optPnlPercent: null }], { prices: {} })
    expect(why('CRWV Oct 16 $110C', 'P&L')).toBe(says)
  })
})

describe('sorting', () => {
  const three = [{ ...YSS, id: '1', symbol: 'ZZZ' }, { ...YSS, id: '2', symbol: 'AAA' }, { ...YSS, id: '3', symbol: 'MMM' }]
  it('by symbol to begin with; the heading turns it round', () => {
    table(three)
    expect(order()).toEqual(['AAA', 'MMM', 'ZZZ'])
    expect(document.querySelector('th[aria-sort]')).toHaveTextContent('Symbol')
    press('Symbol')
    expect(order()).toEqual(['ZZZ', 'MMM', 'AAA'])
  })
  it('by a figure: the biggest first, then the smallest; what has none is last both ways', () => {
    table(three, { prices: { ZZZ: { price: 40 }, AAA: { price: 30 } } })
    press('P&L')
    expect(order()).toEqual(['ZZZ', 'AAA', 'MMM'])
    press('P&L')
    expect(order()).toEqual(['AAA', 'ZZZ', 'MMM'])
  })
  // After hours the broker's price is shown and the live one is missing. The rows sorted by the live one, so they stood in no order at all.
  it('by the price the row shows', () => {
    const broker = [['AAA', 10], ['BBB', 30], ['CCC', 20]].map(([symbol, brokerPrice]) => ({ ...YSS, id: symbol, symbol, entryPrice: 5, stopPrice: 4, brokerPrice, source: 'broker' }))
    table(broker, { prices: {} })
    press('Price')
    expect(order()).toEqual(['BBB', 'CCC', 'AAA'])
  })
})

describe('what a press does', () => {
  it('opens the position; an option opens the stock it is on', async () => {
    const user = userEvent.setup()
    table([YSS, CALL])
    await user.click(cell('YSS', 'P&L'))
    expect(at()).toBe('/journal-2-0/position/YSS')
    await user.click(cell('CRWV Oct 16 $110C', 'P&L'))
    expect(at()).toBe('/journal-2-0/position/CRWV')
  })
  it('beside a chart that follows, the row goes to the chart with its entry and stop and the symbol still opens it', () => {
    const store = createPickStore()
    table([YSS], { store })
    fireEvent.click(cell('YSS', 'Shares'))
    expect(at()).toBe('/')
    expect(store.get()).toMatchObject({ sym: 'YSS', id: 'yss-1', day: '2026-04-09' })
    expect(store.get().lines.map((l) => l.price)).toEqual([29.57, 27.9])
    expect(rowOf('YSS')).toHaveAttribute('data-on-chart')
    fireEvent.click(screen.getByRole('link', { name: 'YSS' }))
    expect(at()).toBe('/journal-2-0/position/YSS')
  })
  it("the row's menu does what it says, on this row, and opens nothing else", async () => {
    const user = userEvent.setup()
    const acts = { edit: vi.fn(), close: vi.fn(), remove: vi.fn() }
    table([YSS], { choicesFor: (p) => positionChoices(p, { acts }) })
    const more = screen.getByRole('button', { name: 'Options for YSS' })
    await user.click(more)
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Edit', 'Close position', 'Delete'])
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }))
    expect(acts.remove).toHaveBeenCalledWith(YSS, more)      // the button: where the keyboard goes on from once the row is gone
    await user.click(more)
    await user.click(screen.getByRole('menuitem', { name: 'Edit' }))
    expect(acts.edit).toHaveBeenCalledWith(YSS)
    expect(at()).toBe('/')
  })
  it('nothing that can be pressed stands inside something else that can', () => {
    notes.chips = { YSS: { noteId: 'n1', title: 'The plan', thesisStatus: 'active', entry: 30, stop: 28, target: 40, link: '/journal/notebook?note=n1' } }
    table([YSS, CALL], { choicesFor: (p) => positionChoices(p, { acts: {} }) })
    const all = [...document.querySelectorAll('tbody button, tbody a[href]')]
    expect(all.length).toBeGreaterThanOrEqual(5)
    expect(all.filter((el) => el.querySelector('button, a[href], input, [tabindex]'))).toEqual([])
    expect([...document.querySelectorAll('tbody tr')].filter((tr) => tr.hasAttribute('role') || tr.hasAttribute('tabindex'))).toEqual([])      // still a table's rows
  })
  it('the joystick finds each row by its position', () => {
    table([YSS])
    expect(rowOf('YSS')).toHaveAttribute('data-hub-pos', 'yss-1')
  })
})

describe('which way it is held', () => {
  const without = POSITIONS_COLUMNS.filter((c) => c.key !== 'side')
  it('a short says so beside its symbol where the Side column is not drawn, and nothing twice where it is', () => {
    const book = [YSS, { ...YSS, id: 's-1', symbol: 'TSLA', side: 'Short' }, { ...CALL, id: 'o-2', symbol: 'AMD Oct 16 $90P', side: 'Short put', sideKind: 'short' }]
    const { unmount } = table(book, { columns: without })
    expect(['YSS', 'TSLA', 'AMD Oct 16 $90P'].map((name) => rowOf(name).querySelector('td').textContent)).toEqual(['YSS', 'TSLAShort', 'AMD Oct 16 $90PShort'])
    unmount()
    table(book)
    expect(rowOf('TSLA').querySelector('td').textContent).toBe('TSLA')
  })
})

describe('a note about it', () => {
  const chip = { noteId: 'n1', title: 'The plan', thesisStatus: 'active', entry: 30, stop: 28, target: 40, link: '/journal/notebook?note=n1' }
  it("stands beside the shares' symbol, not beside an option's, and opens its own preview without opening the row", async () => {
    notes.chips = { YSS: chip, CRWV: chip }
    const user = userEvent.setup()
    table([YSS, CALL])
    const mark = screen.getByRole('button', { name: /Thesis note/ })
    expect(rowOf('YSS')).toContainElement(mark)
    expect(mark.closest('a')).toBeNull()
    await user.click(mark)
    expect(screen.getByText('The plan')).toBeInTheDocument()
    expect(at()).toBe('/')
  })
})
