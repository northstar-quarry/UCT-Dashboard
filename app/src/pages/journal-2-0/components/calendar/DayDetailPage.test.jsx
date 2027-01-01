import { cleanup, render, screen, fireEvent, within } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { MemoryRouter, Outlet, Routes, Route } from 'react-router-dom'

const mockNavigate = vi.fn()
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom')
  return { ...actual, useNavigate: () => mockNavigate }
})

let mockDayDetail = {
  metrics: {
    basis: 'account', accountBalanceChange: 500, realizedPnl: 200,
    unrealizedChange: 300, netPnlDollar: 200, pnlPercent: 0.005,
    rSum: 1, tradeCount: 1, winners: 1, losers: 0, winRate: 1,
  },
  trades: [], strategies: { closed: [], expiring: [] }, notes: null,
  isLoading: false, error: null, refresh: () => {},
}
// Data hooks — account-mode metrics with the balance breakdown.
vi.mock('../../hooks/useJ2DayDetail', () => ({
  default: () => mockDayDetail,
}))
vi.mock('../../hooks/useJ2SelectedAccount', () => ({
  default: () => ({ accountId: 'a1', account: { balanceSource: 'snaptrade' } }),
}))
vi.mock('../../../../hooks/usePreferences', () => ({
  default: () => ({ prefs: { j2_calendar_pnl_basis: 'account' }, setPref: () => {} }),
  parsePref: (raw, fallback) => raw ?? fallback,
}))
vi.mock('../../hooks/useJ2DayNotesMutation', () => ({
  default: () => ({ save: () => {}, error: null }),
}))
vi.mock('../../hooks/useJournalRules', () => ({ default: () => ({ rules: [] }) }))
// Presentational children that fetch/own state — stub to no-ops.
vi.mock('./MiniMonthNav', () => ({ default: () => null }))
vi.mock('./DayReflection', () => ({ default: vi.fn(() => null) }))
vi.mock('./DayAttachments', () => ({ default: () => null }))
vi.mock('./DayRulesChecklist', () => ({ default: () => null }))
// TradeDrawer renders only when `trade` is truthy — capture what it was
// given so tests can assert the exact row that reached it.
vi.mock('../TradeDrawer', () => ({
  default: ({ trade }) => (trade ? <div data-testid="trade-drawer">{trade.symbol}</div> : null),
}))
// What an open option is worth now — stubbed so tests never touch the network.
let mockMarks = null
vi.mock('../../hooks/useJ2OptionMarks', () => ({
  default: () => ({ marks: mockMarks, isLoading: false, isError: false }),
}))

import DayDetailPage from './DayDetailPage'
import DayReflection from './DayReflection'
import { forgetPlaces, rememberPlace } from '../../lib/wayBack'

function renderAt(date) {
  return render(
    <MemoryRouter initialEntries={[`/journal-2-0/calendar/${date}`]}>
      <Routes>
        <Route path="/journal-2-0/calendar/:date" element={<DayDetailPage />} />
      </Routes>
    </MemoryRouter>,
  )
}

/** What it says, with every space an ordinary one: the day in an option's name does not break (`dayInOnePiece`). */
const words = (el) => el.textContent.replaceAll('\u00a0', ' ')

describe('the space beside the page', () => {
  const at = (frame) => render(
    <MemoryRouter initialEntries={['/journal-2-0/calendar/2026-06-02']}>
      <Routes><Route element={frame}><Route path="/journal-2-0/calendar/:date" element={<DayDetailPage />} /></Route></Routes>
    </MemoryRouter>,
  ).container.firstChild
  it('is the frame\'s in the Journal, and its own where nothing stands around it', () => {
    expect(at(<Outlet context={{ settings: null }} />)).toHaveAttribute('data-framed')
    cleanup()
    expect(at(<Outlet />)).not.toHaveAttribute('data-framed')
  })
})

describe('DayDetailPage account-mode breakdown', () => {
  it('says what the balance did, realized and open, when the day is read from the account', () => {
    mockDayDetail = {
      metrics: {
        basis: 'account', accountBalanceChange: 500, realizedPnl: 200,
        unrealizedChange: 300, netPnlDollar: 200, pnlPercent: 0.005,
        rSum: 1, tradeCount: 1, winners: 1, losers: 0, winRate: 1,
      },
      trades: [], strategies: { closed: [], expiring: [] }, notes: null,
      isLoading: false, error: null, refresh: () => {},
    }
    renderAt('2026-06-02')
    const figure = (name) => screen.getByText(name).parentElement.textContent
    expect(figure('Balance change')).toBe('Balance change+$500.00')
    expect(figure('Realized')).toBe('Realized+$200.00')
    expect(figure('Open positions')).toBe('Open positions+$300.00')
    expect(figure('Win rate')).toBe('Win rate100%(1 of 1)')
    expect(screen.queryByText('Net P&L')).toBeNull()       // it is the realized figure: said once
  })

  it('a day without a trade has no figures at all, only the words', () => {
    mockDayDetail = {
      metrics: { basis: 'closed', netPnlDollar: 0, pnlPercent: 0, rSum: 0, tradeCount: 0, winners: 0, losers: 0, winRate: null },
      trades: [], strategies: { closed: [], expiring: [] }, notes: null, isLoading: false, error: null, refresh: () => {},
    }
    renderAt('2026-06-02')
    expect(screen.getByTestId('day-result').textContent).toBe('No trades on this day.')
    expect(screen.queryByRole('button', { name: 'Options for this day' })).toBeNull()       // no picture of nothing
  })

  it('a day whose trades had no R has a dash there, not 0', () => {
    mockDayDetail = {
      metrics: { basis: 'closed', netPnlDollar: 60, pnlPercent: 0.001, rSum: null, tradeCount: 1, winners: 1, losers: 0, winRate: 1 },
      trades: [], strategies: { closed: [], expiring: [] }, notes: null, isLoading: false, error: null, refresh: () => {},
    }
    renderAt('2026-06-02')
    expect(screen.getByText('R').parentElement.textContent).toBe('R—')
  })

  it('only a day to come is offered as one to plan', () => {
    mockDayDetail = { metrics: null, trades: [], strategies: { closed: [], expiring: [] }, notes: null, isLoading: false, error: null, refresh: () => {} }
    renderAt('2999-06-03')
    expect(screen.getByTestId('day-result').textContent).toBe('No trades yet. Write the plan before you trade it.')
  })

  it('what a trade made is said after its fees, as the trade log says it', () => {
    const trade = { id: 'a', symbol: 'NVDA', side: 'Long', setup: null, shares: 10, entryPrice: 100, exitPrice: 110, pnlDollar: 100, fees: 1.8, pnlDollarNet: 98.2, pnlPercent: 0.1, rMultiple: 1, result: 'Win' }
    mockDayDetail = { metrics: null, trades: [trade, { ...trade, id: 'b', symbol: 'TSLA', pnlDollarNet: undefined }], strategies: { closed: [], expiring: [] }, notes: null, isLoading: false, error: null, refresh: () => {} }
    renderAt('2026-06-02')
    const made = (symbol) => screen.getByText(symbol).closest('tr').querySelector('td:nth-of-type(7) [data-private]').textContent
    expect([made('NVDA'), made('TSLA')]).toEqual(['+$98.20', '+$100.00'])       // one from before fees were kept has only the one number
  })

  it('a result is said by its sign; a breakeven day gets the word, never "BE"', () => {
    const trade = (id, over) => ({ id, symbol: 'NVDA', side: 'Long', setup: null, shares: 10, entryPrice: 100, exitPrice: 110, pnlDollar: 100, pnlPercent: 0.1, rMultiple: 1, result: 'Win', ...over })
    const day = { metrics: null, strategies: { closed: [], expiring: [] }, notes: null, isLoading: false, error: null, refresh: () => {} }
    mockDayDetail = { ...day, trades: [trade('a'), trade('b', { pnlDollar: -4, result: 'Loss' })] }
    renderAt('2026-06-02')
    expect(screen.queryByRole('columnheader', { name: 'Result' })).toBeNull()
    cleanup()
    mockDayDetail = { ...day, trades: [trade('a'), trade('c', { pnlDollar: 0, result: 'BE' })] }
    const { container } = renderAt('2026-06-02')
    expect(screen.getByRole('columnheader', { name: 'Result' })).toBeInTheDocument()
    expect(container.querySelectorAll('tbody tr')[1].lastElementChild.textContent).toBe('Breakeven')
    expect(container.textContent).not.toMatch(/\bBE\b/)
  })
})

// Journal / Trade Lifecycle Convergence V1 — every row of the day's trades opens its trade.
describe('DayDetailPage closed-trade click-through (Journal / Trade Lifecycle Convergence V1)', () => {
  beforeEach(() => { mockNavigate.mockClear() })

  const EQUITY_TRADE = {
    id: 'trade-123', symbol: 'NVDA', side: 'Long', setup: null, shares: 10,
    entryPrice: 100, exitPrice: 110, pnlDollar: 100, pnlPercent: 0.1,
    rMultiple: 1, result: 'Win',
  }
  const CLOSED_STRATEGY = {
    id: 'strat-456', underlying: 'SPY', strategyType: 'long_call',
    legs: [{ expiration: '2026-06-20', strike: 500, qty: 1, entryPrice: 2, exitPrice: 3 }],
    entryDate: '2026-06-01', closedAt: '2026-06-02', pnlDollar: 100, pnlPercent: 0.5,
    result: 'Win', fees: 0, exitFees: 0, source: 'manual', tradeRef: null,
  }

  it('clicking an equity trade row navigates to the trade detail page (real j2_trades.id — this endpoint never returns option rows in `trades`)', () => {
    mockDayDetail = {
      metrics: null,
      trades: [EQUITY_TRADE],
      strategies: { closed: [], expiring: [] },
      notes: null, isLoading: false, error: null, refresh: () => {},
    }
    const { container } = renderAt('2026-06-02')
    const row = container.querySelector('tbody tr[role="button"]')
    fireEvent.click(row)
    expect(mockNavigate).toHaveBeenCalledWith('/journal-2-0/trade/trade-123')
  })

  it('clicking a keyboard-focused equity trade row (Enter) also navigates', () => {
    mockDayDetail = {
      metrics: null,
      trades: [EQUITY_TRADE],
      strategies: { closed: [], expiring: [] },
      notes: null, isLoading: false, error: null, refresh: () => {},
    }
    const { container } = renderAt('2026-06-02')
    const row = container.querySelector('tbody tr[role="button"]')
    fireEvent.keyDown(row, { key: 'Enter' })
    expect(mockNavigate).toHaveBeenCalledWith('/journal-2-0/trade/trade-123')
  })

  it('clicking a CLOSED option-strategy row opens the TradeDrawer via optionClosedToRow, not raw navigation', () => {
    mockDayDetail = {
      metrics: null,
      trades: [],
      strategies: { closed: [CLOSED_STRATEGY], expiring: [] },
      notes: null, isLoading: false, error: null, refresh: () => {},
    }
    renderAt('2026-06-02')
    fireEvent.click(screen.getByText(/SPY/))
    expect(screen.getByTestId('trade-drawer')).toBeInTheDocument()
    expect(mockNavigate).not.toHaveBeenCalled()
  })

  it('options stand among the day\'s trades, in the one table: the day\'s figures count them already', () => {
    mockDayDetail = {
      metrics: { basis: 'closed', netPnlDollar: 100, pnlPercent: 0.001, rSum: 1, tradeCount: 3, winners: 2, losers: 1, winRate: 0.6667 },
      trades: [EQUITY_TRADE],
      strategies: { expiring: [], closed: [
        { ...CLOSED_STRATEGY, rMultiple: 1.2 },
        { ...CLOSED_STRATEGY, id: 'spread', underlying: 'TSLA', strategyType: 'vertical_credit_put', netEntry: -310, netExit: -505, pnlDollar: -200.2, pnlPercent: -0.41, rMultiple: null, result: 'Loss',
          legs: [{ expiration: '2026-06-20', strike: 250, qty: 1, side: 'sell' }, { expiration: '2026-06-20', strike: 240, qty: 1, side: 'buy' }] },
      ] },
      notes: null, isLoading: false, error: null, refresh: () => {},
    }
    const { container } = renderAt('2026-06-02')
    expect(container.querySelectorAll('table')).toHaveLength(1)
    const cells = [...container.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((td) => words(td.firstElementChild ?? td)))
    expect(cells).toEqual([
      ['NVDA', 'Long', '—', '10', '$100.00', '$110.00', '+$100.00', '+10.00%', '+1.0R'],
      ['SPY Jun 20 $500C', 'Long call', '—', '1', '$2.00', '$3.00', '+$100.00', '+50.0%', '+1.2R'],
      ['TSLA 240/250 put credit spread Jun 20', 'Short', '—', '1', '$3.10', '$5.05', '-$200.20', '-41.0%', '—'],
    ])
    expect(screen.getAllByText('Win rate')).toHaveLength(1)
    expect(container.textContent).not.toMatch(/strateg|\d{3,}%/i)
  })

  it('an option still open on its last day says how it stands: by the live mark, else by the broker\'s', () => {
    const open = { ...CLOSED_STRATEGY, closedAt: null, pnlDollar: null, netEntry: 420, brokerCurrentValue: 510 }
    mockDayDetail = {
      metrics: null, trades: [], notes: null, isLoading: false, error: null, refresh: () => {},
      strategies: { closed: [], expiring: [{ ...open, id: 'x1', setup: 'Breakdown' }, { ...open, id: 'x2', underlying: 'AMD' }, { ...open, id: 'x3', underlying: 'MU', brokerCurrentValue: null }] },
    }
    mockMarks = { x2: { currentValue: 400 } }
    renderAt('2999-06-20')
    const card = screen.getByRole('region', { name: 'Expiring on this day' })
    expect(within(card).getAllByRole('listitem').map(words)).toEqual([
      'SPY Jun 20 $500C Long call · Breakdown+$90.00', 'AMD Jun 20 $500C Long call-$20.00', 'MU Jun 20 $500C Long call',
    ])
    expect(within(card).getByRole('link', { name: 'Open book' })).toHaveAttribute('href', '/journal/trades?seg=open')
    expect(card.querySelectorAll('[data-private]')).toHaveLength(2)
    cleanup()
    renderAt('2026-06-02')                          // a day that is over
    expect(screen.getByRole('region', { name: 'Expired on this day, still open' })).toBeInTheDocument()
    mockMarks = null
  })

  it('the option trades offered for the day’s note have their rows’ names, and a result in words', () => {
    mockDayDetail = {
      metrics: null, trades: [],
      strategies: { closed: [{ ...CLOSED_STRATEGY, result: 'BE', pnlDollar: 0, rMultiple: null }], expiring: [{ ...CLOSED_STRATEGY, id: 'strat-789', closedAt: null }] },
      notes: null, isLoading: false, error: null, refresh: () => {},
    }
    renderAt('2026-06-02')
    expect(DayReflection.mock.lastCall[0].optionsActivity.split('\n')).toEqual(['Closed 1 option strategy:', '- SPY Jun 20 $500C: $0, Breakeven', '', 'Expiring today (1):', '- SPY Jun 20 $500C'])
  })

  it('an EXPIRING (still-open) option strategy stays inert — TradeDrawer is documented for closed trades only', () => {
    mockDayDetail = {
      metrics: null,
      trades: [],
      strategies: { closed: [], expiring: [{ ...CLOSED_STRATEGY, id: 'strat-789', closedAt: null }] },
      notes: null, isLoading: false, error: null, refresh: () => {},
    }
    renderAt('2026-06-02')
    fireEvent.click(screen.getByText(/SPY/))
    expect(screen.queryByTestId('trade-drawer')).not.toBeInTheDocument()
  })

  it('no click handler is wired when the day has no trades (empty state renders, no crash)', () => {
    mockDayDetail = {
      metrics: null,
      trades: [],
      strategies: { closed: [], expiring: [] },
      notes: null, isLoading: false, error: null, refresh: () => {},
    }
    renderAt('2026-06-02')
    expect(screen.getByText(/no trades on this day/i)).toBeInTheDocument()
  })
})

describe('DayDetailPage back link', () => {
  const day = {
    metrics: { basis: 'closed', netPnlDollar: 0, pnlPercent: 0, rSum: 0, tradeCount: 0, winners: 0, losers: 0, winRate: 0 },
    trades: [], strategies: { closed: [], expiring: [] }, notes: null, isLoading: false, error: null, refresh: () => {},
  }
  const at = (state) => render(
    <MemoryRouter initialEntries={[{ pathname: '/journal-2-0/calendar/2026-06-02', state }]}>
      <Routes><Route path="/journal-2-0/calendar/:date" element={<DayDetailPage />} /></Routes>
    </MemoryRouter>,
  )
  it('goes back to the board the day was opened from', () => {
    mockDayDetail = day
    at({ from: '/journal/boards?b=risk' })
    const link = screen.getByRole('link', { name: /Boards/ })
    expect(link.getAttribute('href')).toBe('/journal/boards?b=risk')
  })
  it('goes back to the view and the month it was opened from, also after another day', () => {
    mockDayDetail = day
    mockNavigate.mockClear()
    const from = '/journal/calendar?view=week&y=2026&w=22'
    at({ from })
    expect(screen.getByRole('link', { name: 'Calendar' }).getAttribute('href')).toBe(from)
    fireEvent.click(screen.getByRole('button', { name: 'Next day' }))
    expect(mockNavigate).toHaveBeenLastCalledWith('/journal-2-0/calendar/2026-06-03', { state: { from, turned: 1, keepFocus: true } })
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' })
    expect(mockNavigate).toHaveBeenLastCalledWith('/journal-2-0/calendar/2026-06-01', { state: { from } })
  })
  it('the arrow that was pressed can be pressed again: it has the focus on the next day', () => {
    mockDayDetail = day
    at({ turned: 1, keepFocus: true })
    expect(screen.getByRole('button', { name: 'Next day' })).toHaveFocus()
    cleanup()
    at({ turned: -1, keepFocus: true })
    expect(screen.getByRole('button', { name: 'Previous day' })).toHaveFocus()
    cleanup()
    at({})
    expect(document.body).toHaveFocus()
  })
  it('goes back to Today when it was opened there', () => {
    mockDayDetail = day
    at({ from: '/journal' })
    expect(screen.getByRole('link', { name: 'Today' }).getAttribute('href')).toBe('/journal')
  })
  it('says the name of the board it was opened from, also when a trade of the day was looked at in between', () => {
    mockDayDetail = day
    rememberPlace({ to: '/journal', label: 'Swing board' })
    rememberPlace({ to: '/journal-2-0/calendar/2026-06-02', label: 'Jun 2, 2026' })
    for (const state of [{ from: '/journal' }, undefined]) {
      at(state)
      expect(screen.getByRole('link', { name: 'Swing board' }).getAttribute('href')).toBe('/journal')
      cleanup()
    }
    at({ from: '/journal/calendar?view=week&y=2026&w=22' })                      // CONTROL: opened from elsewhere since
    expect(screen.getByRole('link', { name: 'Calendar' }).getAttribute('href')).toBe('/journal/calendar?view=week&y=2026&w=22')
    window.history.replaceState(null, '', '/')
    forgetPlaces()
  })
  it('goes to the month of the day otherwise, and never follows a path outside the Journal', () => {
    mockDayDetail = day
    for (const from of ['https://elsewhere.example/journal/boards', '/journalism', '//elsewhere.example/journal', '/settings', undefined]) {
      at({ from })
      expect(screen.getByRole('link', { name: 'Calendar' }).getAttribute('href')).toBe('/journal?j2tab=calendar&view=month&y=2026&m=6')
      cleanup()
    }
  })
  it('an arrow key in a field, a menu or a window, or with Alt, is not a way to another day', () => {
    mockDayDetail = day
    mockNavigate.mockClear()
    const { container } = at(undefined)
    for (const html of ['<input>', '<textarea></textarea>', '<div role="menu"><button>x</button></div>', '<div role="dialog"><button>x</button></div>']) {
      const box = document.createElement('div')
      box.innerHTML = html
      container.append(box)
      fireEvent.keyDown(box.querySelector('input, textarea, button'), { key: 'ArrowRight' })
      box.remove()
    }
    fireEvent.keyDown(document.body, { key: 'ArrowLeft', altKey: true })
    expect(mockNavigate).not.toHaveBeenCalled()
    fireEvent.keyDown(document.body, { key: 'ArrowRight' })                        // CONTROL
    expect(mockNavigate).toHaveBeenCalledTimes(1)
  })
  it('an address that is not a day says so, with the way to the calendar', () => {
    for (const bad of ['tomorrow', '2026-02-31']) {
      renderAt(bad)
      expect(screen.getByRole('heading', { name: 'Day not found' })).toBeInTheDocument()
      expect(screen.getByRole('link', { name: 'Calendar' }).getAttribute('href')).toBe('/journal?j2tab=calendar')
      expect(document.body.textContent).not.toMatch(/YYYY/)
      cleanup()
    }
  })
})

describe('the day comes first', () => {
  const touch = (on) => { window.matchMedia = (query) => ({ matches: on && /max-width/.test(query), media: query, addEventListener() {}, removeEventListener() {} }) }
  it('the date and its figures stand before the small month, for a reader and in the page alike', () => {
    const { container } = renderAt('2026-06-02')
    const heading = screen.getByRole('heading', { level: 1 })
    expect(heading).toHaveTextContent('Tuesday, June 2, 2026')
    const month = container.querySelector('aside')
    for (const el of [heading, screen.getByTestId('day-result')]) {
      expect(el.compareDocumentPosition(month) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
  })
  it('on a touch screen the month is behind one button, over the day', () => {
    const was = window.matchMedia
    touch(true)
    try {
      const { container } = renderAt('2026-06-02')
      expect(container.querySelector('aside')).toBeNull()
      const open = screen.getByRole('button', { name: 'Month' })
      expect(open.getAttribute('aria-expanded')).toBe('false')
      fireEvent.click(open)
      expect(open.getAttribute('aria-expanded')).toBe('true')
    } finally { window.matchMedia = was }
  })
})

describe('the day as a picture', () => {
  it('Save and Copy are in one menu', () => {
    mockDayDetail = {
      metrics: { basis: 'closed', netPnlDollar: 200, pnlPercent: 0.005, rSum: 1, tradeCount: 1, winners: 1, losers: 0, winRate: 1 },
      trades: [], strategies: { closed: [], expiring: [] }, notes: null, isLoading: false, error: null, refresh: () => {},
    }
    renderAt('2026-06-02')
    expect(screen.queryByText('Save image')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Options for this day' }))
    expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map((b) => b.textContent)).toEqual(['Save image', 'Copy image'])
  })
})
