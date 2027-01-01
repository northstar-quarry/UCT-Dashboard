// What is open, as a list: what each row says, what covers it and what stands above that, how it is sorted, and what an empty book says.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'

const notes = vi.hoisted(() => ({ chips: {} }))
vi.mock('../hooks/useHoldingsSparklines', () => ({ default: () => ({ closes: { AAPL: [1, 2, 3], TSLA: [3, 2, 1] }, loading: false }) }))
vi.mock('../../../components/CompanyLogo', () => ({ default: ({ sym }) => <span data-testid={`logo-${sym}`} /> }))
vi.mock('../hooks/useThesisChips', () => ({ default: () => ({ chips: notes.chips }) }))
vi.mock('../lib/thesisChips', async (real) => ({ ...(await real()), thesisChipsEnabled: () => true }))

import HoldingsList from './HoldingsList'
import { BoardChartContext, createPickStore } from '../lib/boardChart'
import { positionChoices } from '../lib/positionChoices'

const HELD = [
  { id: 1, symbol: 'AAPL', side: 'Long', shares: 10, entryPrice: 100, stopPrice: 95, entryDate: '2026-06-01' },
  { id: 2, symbol: 'TSLA', side: 'Short', shares: 5.5, entryPrice: 200, stopPrice: 210, entryDate: '2026-06-01' },
]
const PRICES = { AAPL: { price: 110, change_pct: 2, prev_close: 107.84 }, TSLA: { price: 190, change_pct: -1, prev_close: 191.92 } }
const leg = (expiration, side, strike, entryPrice, legIndex = 0) => ({ legIndex, side, contractType: 'call', strike, expiration, qty: 2, entryPrice })
const LATE = { id: 'o1', underlying: 'CRWV', strategyType: 'long_call', netEntry: 400, brokerCurrentValue: 600, entryDate: '2026-06-01', legs: [leg('2099-10-16', 'buy', 110, 2)] }
const SOON = { id: 'o2', underlying: 'NVDA', strategyType: 'long_call', netEntry: 400, brokerCurrentValue: null, source: 'broker', entryDate: '2026-06-01', legs: [leg('2020-01-17', 'buy', 140, 2)] }
const CHIP = { noteId: 'n1', title: 'AAPL plan', thesisStatus: 'active', entry: 100, stop: 95, target: 130, link: '/journal/notebook?note=n1' }

const Where = () => <output data-testid="where">{useLocation().pathname}</output>
const at = () => screen.getByTestId('where').textContent
function list({ store = null, ...props } = {}) {
  const ui = <HoldingsList positions={HELD} optionStrategies={[]} prices={PRICES} {...props} />
  return render(<MemoryRouter><Where />{store ? <BoardChartContext.Provider value={{ store, follows: true }}>{ui}</BoardChartContext.Provider> : ui}</MemoryRouter>)
}
const names = () => screen.getAllByTestId('holding-sym').map((el) => el.textContent)
const row = (sym) => screen.getAllByTestId('holding-sym').find((el) => el.textContent.startsWith(sym)).closest('li')

beforeEach(() => { localStorage.clear(); notes.chips = {} })

describe('a row', () => {
  it('says how much is held, what it made, and the price today', () => {
    list()
    expect(row('AAPL').textContent).toBe('AAPL+$100.00+10.00%10 shares$110.00 · +2.00% today')
    expect(row('TSLA').textContent).toBe('TSLA+$55.00+5.00%Short 5.5 shares$190.00 · -1.00% today')
    expect(row('AAPL')).toContainElement(screen.getByTestId('logo-AAPL'))
    expect([...row('AAPL').querySelectorAll('[data-private]')].map((el) => el.textContent)).toEqual(['+$100.00', '10'])
  })
  it('without a price: no result and no zero, with the reason', () => {
    list({ prices: {} })
    expect(within(row('AAPL')).getByText('—')).toHaveAttribute('title', 'There is no price for it right now.')
    expect(row('AAPL')).toHaveTextContent('No price')
  })
  it('the whole of it opens the position, and nothing pressable stands inside the link', () => {
    notes.chips = { AAPL: CHIP }
    list({ choicesFor: (p) => positionChoices(p, { acts: {} }) })
    const cover = screen.getByRole('link', { name: 'AAPL position detail' })
    expect(cover).toHaveAttribute('data-hub-pos', 'e-1')      // the joystick finds the row by it
    expect(cover).toBeEmptyDOMElement()
    const chip = screen.getByRole('button', { name: /Thesis note/ })
    expect(row('AAPL')).toContainElement(chip)
    expect(chip.closest('a')).toBeNull()
    fireEvent.click(chip)
    expect(screen.getByText('AAPL plan')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open note' }).closest('[aria-label="AAPL position detail"]')).toBeNull()
    expect(at()).toBe('/')
    fireEvent.click(cover)
    expect(at()).toBe('/journal-2-0/position/AAPL')
  })
  it('beside a chart that follows, the row goes to the chart and the symbol opens the position', () => {
    const store = createPickStore()
    list({ store })
    fireEvent.click(screen.getByRole('button', { name: 'Show AAPL on the chart' }))
    expect(store.get()).toMatchObject({ sym: 'AAPL', id: '1' })
    expect(row('AAPL')).toHaveAttribute('data-on-chart')
    expect(row('TSLA')).not.toHaveAttribute('data-on-chart')
    expect(at()).toBe('/')
    fireEvent.click(screen.getByRole('link', { name: 'AAPL' }))
    expect(at()).toBe('/journal-2-0/position/AAPL')
  })
  it("on the position's own page it opens nothing", () => {
    list({ here: true })
    expect(screen.queryAllByRole('link')).toEqual([])
  })
  it('its menu acts on this row', () => {
    const acts = { edit: vi.fn(), close: vi.fn(), remove: vi.fn() }
    list({ choicesFor: (p) => positionChoices(p, { acts }) })
    fireEvent.click(screen.getByRole('button', { name: 'Options for TSLA' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Close position' }))
    expect(acts.close).toHaveBeenCalledWith(HELD[1])
  })
})

describe('options', () => {
  it('stand under the shares, the one that runs out first on top, each opening the stock it is on', () => {
    list({ optionStrategies: [LATE, SOON] })
    expect(screen.getByRole('region', { name: 'Options' })).toBeInTheDocument()
    expect(names().slice(2)).toEqual([expect.stringContaining('NVDA'), expect.stringContaining('CRWV')])
    expect(row('CRWV')).toHaveTextContent(/Long call · 2 contracts · [\d,]+ days/)
    expect(row('CRWV')).toHaveTextContent('+$200.00+50.0%')
    expect(row('NVDA')).toHaveTextContent('Long call · 2 contracts · expired')
    expect(within(row('NVDA')).getByText('—')).toHaveAttribute('title', 'Its price comes with your broker’s next sync.')
    fireEvent.click(screen.getByRole('link', { name: /CRWV.*position detail/ }))
    expect(at()).toBe('/journal-2-0/position/CRWV')
  })
  // Its name says call or put, and never whether it was bought or sold: that is the opposite risk (until 2026-12-31 the row left it out).
  it('one that was sold says so, and so does a strategy of several legs that brought money in', () => {
    const put = { ...LATE, strategyType: 'short_put', netEntry: -400, legs: [{ ...leg('2099-10-16', 'sell', 110, 2), contractType: 'put' }] }
    const condor = { ...LATE, id: 'o3', underlying: 'TSLA', strategyType: 'iron_condor', netEntry: -300, legs: [245, 250, 270, 275].map((strike, i) => leg('2099-10-16', i % 3 ? 'sell' : 'buy', strike, 1, i)) }
    list({ positions: [], optionStrategies: [put, condor] })
    expect(row('CRWV')).toHaveTextContent('Short put · 2 contracts · ')
    expect(row('TSLA')).toHaveTextContent('Short · 2 contracts · ')
  })
  it.each([['logged by hand', undefined], ['moved out of its broker’s account', 'moved']])('one that was %s waits for no sync', (_name, source) => {
    list({ positions: [], optionStrategies: [{ ...LATE, source, brokerCurrentValue: null }] })
    expect(within(row('CRWV')).getByText('—')).toHaveAttribute('title', 'No price for it yet.')
  })
  it('alone, need no heading over them', () => {
    list({ positions: [], optionStrategies: [LATE] })
    expect(screen.queryByRole('heading')).toBeNull()
  })
})

describe('sorting', () => {
  const sortBy = (name) => { fireEvent.click(screen.getByRole('button', { name: /^Sort by/ })); fireEvent.click(screen.getByRole('option', { name })) }
  it('by value to begin with; what the member picks is kept', () => {
    const { unmount } = list()
    expect(names()).toEqual(['AAPL', 'TSLA'])      // $1,100 and $1,045
    sortBy('Today %')
    fireEvent.click(screen.getByRole('button', { name: /^Sort direction/ }))
    expect(names()).toEqual(['TSLA', 'AAPL'])
    expect(JSON.parse(localStorage.getItem('uct.j2.holdings.sort'))).toEqual({ key: 'changePct', dir: 'asc' })
    unmount()
    list()
    expect(names()).toEqual(['TSLA', 'AAPL'])
  })
  it('a sort that was stored wrong is the ordinary one', () => {
    localStorage.setItem('uct.j2.holdings.sort', '{"key":"nope","dir":"up"}')
    list()
    expect(names()).toEqual(['AAPL', 'TSLA'])
  })
})

it('an empty book says how to fill it, in one line', () => {
  list({ positions: [] })
  const line = screen.getByTestId('holdings-empty')
  expect(line).toHaveTextContent('No open positions. Press Log trade, at the top, to add one, or connect your broker and they come in by themselves.')
  expect(line).toHaveAttribute('data-nothing')      // a phone's card gives up the room it held (board/keptRoom.js)
  expect(screen.getByRole('link', { name: 'connect your broker' })).toHaveAttribute('href', '/settings?section=connections')
})
