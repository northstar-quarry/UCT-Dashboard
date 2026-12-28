import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

// PlaybookSection reads its rows from useJ2Playbook, reads and writes the filters through useScope, and opens the trades
// with useNavigate. The three are mocked; the rest of react-router-dom is real.
const setFacet = vi.fn()
const navigate = vi.fn()
let playbook

vi.mock('../../hooks/useScope', () => ({ default: () => ({ apiParams: {}, setFacet }) }))
vi.mock('../../hooks/useJ2Playbook', () => ({ default: () => playbook }))
vi.mock('react-router-dom', async (importOriginal) => ({ ...(await importOriginal()), useNavigate: () => navigate }))
let adherenceOn = true
vi.mock('../../featureFlags', () => ({ useFeatureFlag: (name) => (name === 'adherence' ? adherenceOn : true) }))

import PlaybookSection from './PlaybookSection'
import { PLAYBOOK_FLAG } from '../../lib/myPlaybookLink'
import { __resetNotebookFlags, latchNotebookFlags } from '../../lib/offline/notebookFlags'

const VCP = {
  setup: 'VCP', tradeCount: 24, winCount: 15, lossCount: 8, beCount: 1, winRate: 0.652, profitFactor: 2.1, expectancy: 88.5,
  avgR: 0.9, totalPnlDollar: 2124, exitEfficiency: 0.71, exitEffCoverage: { eligible: 24, computed: 20 },
  // 22 trades with ticks: enough of them for a rate.
  adherence: 0.83, adherenceCoverage: { eligible: 24, computed: 22 },
  adherenceVsExpectancy: { adhered: { expectancy: 120.5, n: 16 }, notAdhered: { expectancy: -45.2, n: 6 } },
  lastFive: ['W', 'W', 'L', 'W', 'B'],
}
const FLAG = {
  setup: 'Flag', tradeCount: 5, winCount: 3, lossCount: 2, beCount: 0, winRate: 0.6, profitFactor: 1.4, expectancy: 42,
  avgR: 0.5, totalPnlDollar: 210, exitEfficiency: 0.55, exitEffCoverage: { eligible: 5, computed: 4 },
  // Four trades with ticks: too few for a rate, and nobody broke a rule.
  adherence: 0.6, adherenceCoverage: { eligible: 5, computed: 4 },
  adherenceVsExpectancy: { adhered: { expectancy: 42, n: 4 }, notAdhered: { expectancy: null, n: 0 } },
  lastFive: ['W', 'L', 'W', 'L', 'W'],
}
const ORB = { setup: 'Opening range', tradeCount: 30, winCount: 21, lossCount: 9, winRate: 0.7, profitFactor: 0.8, expectancy: -10, avgR: -0.1, totalPnlDollar: -300, lastFive: [] }

function open(props = {}, route = '/journal?j2tab=analytics') {
  return render(<MemoryRouter initialEntries={[route]}><PlaybookSection {...props} /></MemoryRouter>)
}
const setups = () => screen.getByRole('table', { name: 'Results by setup' })
const rowOf = (name) => within(setups()).getByRole('rowheader', { name: new RegExp(`^${name}`) }).closest('tr')
const cell = (row, label) => [...row.querySelectorAll('td')].find((td) => td.dataset.label === label)
const order = (table) => [...table.querySelectorAll('tbody tr:not([data-line])')].map((r) => r.getAttribute('data-row'))
/** The remark on the line under a row, or null. */
const remark = (name) => { const next = rowOf(name).nextElementSibling; return next?.hasAttribute('data-line') ? next : null }
const columns = () => within(setups()).getAllByRole('columnheader').map((h) => h.textContent)
const sortBy = (menu, choice) => {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${menu}`) }))
  fireEvent.click(screen.getByRole('option', { name: choice }))
}

beforeEach(() => {
  setFacet.mockClear()
  navigate.mockClear()
  adherenceOn = true
  __resetNotebookFlags()
  playbook = { stats: [FLAG, VCP], isLoading: false, error: null, allAccounts: false, refresh: vi.fn() }
})

describe('PlaybookSection, the setups', () => {
  it('has one row to a setup, with the result, the counts and the averages the server sent', () => {
    open()
    const row = rowOf('VCP')
    expect(cell(row, 'P&L').textContent).toBe('+$2,124.00')
    expect(cell(row, 'Trades').textContent).toBe('24')
    expect(cell(row, 'Win rate').textContent).toBe('65% (15 of 23)')     // the break-even trade is not in it
    expect(cell(row, 'Average R').textContent).toBe('+0.90R')
    expect(cell(row, 'Expectancy').textContent).toBe('+$88.50')
    expect(cell(row, 'Profit factor').textContent).toBe('2.10')
    expect(within(cell(row, 'Last 5')).getByText('win, win, loss, win, break-even')).toBeInTheDocument()
    expect(order(setups())).toEqual(['VCP', 'Flag'])
  })

  it('marks every amount of money for privacy mode, and nothing else', () => {
    open()
    const row = rowOf('VCP')
    const marked = (el) => [...el.querySelectorAll('[data-private]')].map((x) => x.textContent)
    expect(marked(row)).toEqual(['+$2,124.00', '+$88.50'])
    expect(marked(remark('VCP'))).toEqual(['+$120.50', '-$45.20'])
  })

  it('opens at the highest result, and the menu puts them in another order', () => {
    playbook.stats = [{ ...FLAG, winCount: 5, lossCount: 0, winRate: 1 }, VCP, ORB]
    open()
    expect(order(setups())).toEqual(['VCP', 'Flag', 'Opening range'])
    sortBy('Sort setups by', 'Most trades')
    expect(order(setups())).toEqual(['Opening range', 'VCP', 'Flag'])
    sortBy('Sort setups by', 'Highest win rate')
    // Five wins of five are too few to judge: they do not stand over 21 of 30.
    expect(order(setups())).toEqual(['Opening range', 'VCP', 'Flag'])
  })

  it('says it where a setup has too few trades to judge, and gives its win rate as a count', () => {
    open()
    expect(within(rowOf('Flag')).getByText('Too few to judge')).toBeInTheDocument()
    expect(cell(rowOf('Flag'), 'Win rate').textContent).toBe('3 of 5')
    expect(rowOf('Flag')).toHaveAttribute('data-few')
    expect(within(rowOf('VCP')).queryByText('Too few to judge')).toBeNull()
    expect(rowOf('VCP')).not.toHaveAttribute('data-few')
  })

  it('shows the exit efficiency only where 10 trades and 90% of them were analysed, as Exits does', () => {
    playbook.stats = [
      { ...VCP, setup: 'HTF', tradeCount: 30, exitEfficiency: 0.82, exitEffCoverage: { eligible: 30, computed: 29 } },
      { ...VCP, setup: 'ORB', tradeCount: 30, exitEfficiency: 0.77, exitEffCoverage: { eligible: 30, computed: 15 } },
    ]
    open()
    expect(cell(rowOf('HTF'), 'Exit efficiency').textContent).toBe('82%')
    expect(cell(rowOf('ORB'), 'Exit efficiency').textContent).toBe('—')
    expect(setups().textContent).not.toContain('77%')
  })

  it('has no column that nobody has a figure for', () => {
    open()      // VCP: 20 of 24 analysed, Flag: 4 of 5
    expect(columns()).not.toContain('Exit efficiency')
    expect(columns()).toContain('Rules kept')
  })

  it('shows how often the rules were kept from 10 ticked trades on, whatever share of the trades that is', () => {
    playbook.stats = [VCP, FLAG, { ...ORB, tradeCount: 52, adherence: 0.77, adherenceCoverage: { eligible: 52, computed: 12 } }]
    open()
    expect(cell(rowOf('VCP'), 'Rules kept').textContent).toBe('83%')
    expect(cell(rowOf('Flag'), 'Rules kept').textContent).toBe('—')
    expect(cell(rowOf('Opening range'), 'Rules kept').textContent).toBe('77%')
    expect(setups().textContent).not.toContain('60%')
  })

  it('says what keeping the rules was worth, only with trades on both sides of it', () => {
    open()
    expect(remark('VCP').textContent).toBe('Rules kept: +$120.50 a trade (16). Broken: -$45.20 (6).')
    expect(remark('VCP').querySelector('td').colSpan).toBe(columns().length)
    expect(remark('Flag')).toBeNull()
    expect(setups().textContent.match(/Broken/g)).toHaveLength(1)
  })

  it('says nothing about rules while that switch is off, and the other columns stay', () => {
    adherenceOn = false
    open()
    expect(columns()).not.toContain('Rules kept')
    expect(setups().textContent).not.toContain('Broken')
    expect(columns()).toEqual(expect.arrayContaining(['Setup', 'P&L', 'Trades', 'Win rate', 'Average R', 'Expectancy', 'Profit factor']))
  })

  it('the number of trades opens those trades in the journal, with the setup as the filter', () => {
    playbook.stats = [{ ...VCP, setup: 'VCP, late' }]
    open()
    fireEvent.click(screen.getByRole('button', { name: 'View 24 VCP, late trades in the journal' }))
    expect(setFacet).toHaveBeenCalledWith('setups', ['VCP, late'])
    expect(navigate).toHaveBeenCalledTimes(1)
    const params = new URLSearchParams(navigate.mock.calls[0][0].slice(1))
    expect(params.get('j2tab')).toBe('journal')
    expect(params.get('sc_setup')).toBe('VCP%2C%20late')     // each name encoded once: a comma parts two names
    expect(navigate.mock.calls[0][1]).toEqual({ replace: true })
  })

  it('has a quiet link to each setup in My Playbook while that is on, and none while it is off', () => {
    open().unmount()
    expect(screen.queryByRole('link')).toBeNull()
    latchNotebookFlags({ [PLAYBOOK_FLAG]: true })
    playbook.stats = [VCP, { ...FLAG, setup: 'Bull flag' }]
    open()
    expect(within(rowOf('Bull flag')).getByRole('link', { name: 'Details of Bull flag' })).toHaveAttribute('href', '/journal-2-0/playbook?setup=Bull%20flag')
    expect(screen.getAllByRole('link').map((a) => a.textContent)).toEqual(['Details', 'Details'])
  })
})

describe('PlaybookSection, nothing to show', () => {
  it('no setups: one line that says what to do, and no table', () => {
    playbook.stats = []
    open()
    expect(screen.getByText('No setups yet. Give your trades a setup and this shows how each one did.')).toBeInTheDocument()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('while they load it says neither that there are none nor a figure', () => {
    playbook = { ...playbook, stats: [], isLoading: true }
    open()
    expect(screen.getByRole('status')).toHaveTextContent('Loading')
    expect(screen.queryByText(/No setups yet/)).toBeNull()
  })

  it('a read that failed says so with Try again, never that there are none', () => {
    playbook = { ...playbook, stats: [], error: new Error('500') }
    open()
    expect(screen.getByText("Couldn't load your playbook.")).toBeInTheDocument()
    expect(screen.queryByText(/No setups yet/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(playbook.refresh).toHaveBeenCalledTimes(1)
  })

  it('all accounts: the rows are the page’s own, and it says what one account adds', () => {
    playbook = { ...playbook, stats: [], allAccounts: true }
    open({ analytics: { attribution: { bySetup: [{ setup: 'VCP', tradeCount: 40, winRate: 0.6, avgR: 0.4, totalPnl: 900 }] } } })
    const row = rowOf('VCP')
    expect(cell(row, 'P&L').textContent).toBe('+$900.00')
    expect(cell(row, 'Win rate').textContent).toBe('60%')     // the answer has no count of wins
    expect(columns()).not.toContain('Expectancy')
    expect(screen.getByText('Choose one account to see expectancy, profit factor and the last five trades too.')).toBeInTheDocument()
  })

  it('all accounts without that answer: asks for one account', () => {
    playbook = { ...playbook, stats: [], allAccounts: true }
    open()
    expect(screen.getByText('Choose one account to see your setups.')).toBeInTheDocument()
    expect(screen.queryByText(/No setups yet/)).toBeNull()
  })
})

describe('PlaybookSection, the symbols', () => {
  const symbols = (n) => Array.from({ length: n }, (_, i) => ({ symbol: `S${String(i).padStart(2, '0')}`, totalPnl: 1000 - 200 * i, tradeCount: 12 - i, winRate: 0.5, avgPnl: 10 }))

  it('up to ten are one table', () => {
    open({ analytics: { attribution: { bySymbol: symbols(10) } } })
    expect(order(screen.getByRole('table', { name: 'Results by symbol' }))).toHaveLength(10)
    expect(screen.queryByRole('button', { name: /^Show all/ })).toBeNull()
  })

  it('more than ten: the five highest and the five lowest, and the list of all of them is one press away', () => {
    open({ analytics: { attribution: { bySymbol: symbols(12) } } })
    expect(order(screen.getByRole('table', { name: 'Symbols with the highest result' }))).toEqual(['S00', 'S01', 'S02', 'S03', 'S04'])
    expect(order(screen.getByRole('table', { name: 'Symbols with the lowest result' }))).toEqual(['S11', 'S10', 'S09', 'S08', 'S07'])
    fireEvent.click(screen.getByRole('button', { name: 'Show all 12 symbols' }))
    const all = screen.getByRole('table', { name: 'Results by symbol' })
    expect(order(all)).toHaveLength(12)
    sortBy('Sort symbols by', 'Most trades')
    expect(order(all)[0]).toBe('S00')
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }))
    expect(screen.getByRole('table', { name: 'Symbols with the lowest result' })).toBeInTheDocument()
  })

  it('no symbols: the part is not there', () => {
    open({ analytics: { attribution: { bySymbol: [] } } })
    expect(screen.queryByText('By symbol')).toBeNull()
  })
})

it('PlaybookSection renders no emoji (all iconography via UIcon)', () => {
  const { container } = open()
  expect(container.textContent).not.toMatch(/\p{Extended_Pictographic}/u)
})
