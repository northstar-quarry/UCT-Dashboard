import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

// PlaybookSection reads its rows from useJ2Playbook, reads and writes the filters through useScope, and opens the trades
// with useNavigate (analytics/useTradesDoor.js, which has its own tests). The three are mocked; the rest of react-router-dom is real.
const setFacet = vi.fn()
const navigate = vi.fn()
let playbook
let scope
let onBoard

vi.mock('../../hooks/useScope', () => ({ default: () => ({ apiParams: {}, scope, setFacet, onBoard }) }))
vi.mock('../../hooks/useJ2Playbook', () => ({ default: () => playbook }))
vi.mock('../../hooks/useJ2Settings', () => ({ default: () => ({ settings: { emotionTags: ['calm'] } }) }))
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
  scope = { acct: 'a-1', from: null, to: null, symbol: null, sides: [], setups: [], tags: [] }
  onBoard = undefined
  __resetNotebookFlags()
  playbook = { stats: [FLAG, VCP], isLoading: false, error: null, allAccounts: false, refresh: vi.fn() }
})

describe('PlaybookSection, the setups', () => {
  it('has one row to a setup, with the result, the counts and the averages the server sent', () => {
    open()
    const row = rowOf('VCP')
    expect(cell(row, 'Net P&L').textContent).toBe('+$2,124.00')
    expect(cell(row, 'Trades').textContent).toBe('24')
    expect(cell(row, 'Win rate').textContent).toBe('65% (15 of 23)')     // the break-even trade is not in it
    expect(cell(row, 'Average R').textContent).toBe('+0.90R')
    expect(cell(row, 'Expectancy').textContent).toBe('+$88.50')
    expect(cell(row, 'Profit factor').textContent).toBe('2.10')
    expect(within(cell(row, 'Last 5')).getByText('win, win, loss, win, breakeven')).toBeInTheDocument()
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
    expect(columns()).toEqual(expect.arrayContaining(['Setup', 'Net P&L', 'Trades', 'Win rate', 'Average R', 'Expectancy', 'Profit factor']))
  })

  // Until 2026-12-31 the setup went into the address of this page and the trades opened in a board that did not read it: all of them.
  it('the number of trades opens those trades, with the setup as the filter, in one move', () => {
    playbook.stats = [{ ...VCP, setup: 'VCP, late' }]
    scope = { ...scope, from: '2026-10-01', to: '2026-12-31' }
    open()
    fireEvent.click(screen.getByRole('button', { name: 'View 24 VCP, late trades in the journal' }))
    expect(navigate.mock.calls).toHaveLength(1)
    const to = new URL(navigate.mock.calls[0][0], 'http://x')
    expect(to.pathname).toBe('/journal/trades')
    // Each name encoded once: a comma parts two names. The dates of this page go along, the account is the chosen one there too.
    expect(Object.fromEntries(to.searchParams)).toEqual({ seg: 'closed', sc_from: '2026-10-01', sc_to: '2026-12-31', sc_setup: 'VCP%2C%20late', sc_v: '1' })
    expect(setFacet).not.toHaveBeenCalled()
  })

  it('on a board of the last 20 trades, which no address can say, the setup becomes the filter of the boards', () => {
    onBoard = true
    scope = { ...scope, range: 'last_20_trades' }
    open()
    fireEvent.click(screen.getByRole('button', { name: 'View 24 VCP trades in the journal' }))
    expect(setFacet.mock.calls).toEqual([['setups', ['VCP']]])
    expect(navigate.mock.calls).toEqual([['/journal/trades?seg=closed']])
  })

  // 24 and 5 of the 31 trades that are counted: the setups added up to less than the total, without a word.
  it('says how many closed trades have no setup, with the way to give them one, and nothing where every trade has one', () => {
    const { unmount } = open({ analytics: { tradeCount: 31, attribution: { bySetup: [{ setup: 'VCP', tradeCount: 24 }, { setup: 'Flag', tradeCount: 5 }] } } })
    const line = screen.getByText(/no setup/)
    expect(line.textContent).toBe('2 closed trades have no setup and are not here. Give them a setup')
    // All of them: without a word about it the boards that open kept their own 90 days.
    expect(within(line).getByRole('link', { name: 'Give them a setup' })).toHaveAttribute('href', '/journal/trades?seg=closed&sc_all=1')
    expect(setups().contains(line)).toBe(false)
    unmount()
    open({ analytics: { tradeCount: 29, attribution: { bySetup: [{ setup: 'VCP', tradeCount: 24 }, { setup: 'Flag', tradeCount: 5 }] } } }).unmount()
    expect(screen.queryByText(/no setup/)).toBeNull()
    playbook.stats = []
    open({ analytics: { tradeCount: 5, attribution: { bySetup: [] } } })      // the empty part says what to do itself
    expect(screen.queryByText(/not here/)).toBeNull()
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
    expect(cell(row, 'Net P&L').textContent).toBe('+$900.00')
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
  const symbols = (n) => Array.from({ length: n }, (_, i) => ({ symbol: `S${String(i).padStart(2, '0')}`, totalPnl: 1000 - 200 * i, tradeCount: 12 - i, winRate: 0.5, winCount: 6, lossCount: 6 - i, avgPnl: 10 }))

  it('a symbol has the same names and the same words for a small count as a setup above it', () => {
    open({ analytics: { attribution: { bySymbol: symbols(5) } } })
    const table = screen.getByRole('table', { name: 'Results by symbol' })
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Symbol', 'Net P&L', 'Trades', 'Win rate', 'Expectancy'])
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows.map((r) => cell(r, 'Win rate').textContent)).toEqual(['50%', '50%', '50%', '6 of 9', '6 of 8'])      // of 12, 11, 10, 9 and 8 trades
    expect(rows.map((r) => within(r).queryByText('Too few to judge') != null)).toEqual([false, false, false, true, true])
  })

  it.each([[2, 'all'], [12, 'the two lists']])('the number of trades of a symbol opens those trades, and only of that symbol: %i symbols, %s', (n) => {
    scope = { ...scope, setups: ['VCP'], symbol: 'S' }
    open({ analytics: { attribution: { bySymbol: symbols(n) } } })
    fireEvent.click(screen.getByRole('button', { name: 'View 11 S01 trades in the journal' }))
    expect(navigate.mock.calls).toEqual([['/journal/trades?seg=closed&sc_sym=S01&sc_exact=1&sc_setup=VCP&sc_v=1']])
  })

  // "S" finds every symbol that begins with it here; a board is on one symbol. Its log was empty behind "View 24 VCP trades".
  it('while the letters typed found several symbols, a setup\'s number is plain; when they found one it leads to that one', () => {
    scope = { ...scope, symbol: 'S' }
    open({ analytics: { attribution: { bySymbol: symbols(5) } } }).unmount()
    open({ analytics: { attribution: { bySymbol: symbols(5) } } })
    expect(screen.queryByRole('button', { name: 'View 24 VCP trades in the journal' })).toBeNull()
    expect(cell(screen.getAllByRole('row').find((r) => /^VCP/.test(r.textContent)), 'Trades').textContent).toBe('24')
  })
  it('and when they found one, that number leads to it', () => {
    scope = { ...scope, symbol: 'S' }
    open({ analytics: { attribution: { bySymbol: symbols(1) } } })
    fireEvent.click(screen.getByRole('button', { name: 'View 24 VCP trades in the journal' }))
    expect(navigate.mock.calls).toEqual([['/journal/trades?seg=closed&sc_sym=S00&sc_exact=1&sc_setup=VCP&sc_v=1']])
  })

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
