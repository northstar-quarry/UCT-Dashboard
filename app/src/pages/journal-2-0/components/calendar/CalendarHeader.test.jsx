import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import CalendarHeader from './CalendarHeader'

const base = {
  view: 'month', year: 2026, month: 6, week: undefined,
  totals: null,
  onViewChange: () => {}, onPeriodChange: () => {}, onBasisChange: () => {},
}
const totals = { netPnlDollar: 1974.1, tradeCount: 22, winners: 11, losers: 11, winRate: 0.5, rSum: 6 }

describe('CalendarHeader: what the P&L is read from', () => {
  it('is said, and can be turned back, while it is not the usual', async () => {
    const onBasisChange = vi.fn()
    render(<CalendarHeader {...base} showBasis basis="closed" onBasisChange={onBasisChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'P&L basis: Closed trades' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Account balance' }))
    expect(onBasisChange).toHaveBeenCalledWith('account')
  })

  it('is not on the screen otherwise', () => {
    render(<CalendarHeader {...base} basis="account" />)
    expect(screen.queryByRole('button', { name: /^P&L basis/ })).toBeNull()
  })
})

// UCT Signature: the view is a dropdown, never a row of pills.
describe('CalendarHeader: the view', () => {
  it('is one dropdown that names the current one, and a pick reports its key', async () => {
    const onViewChange = vi.fn()
    render(<CalendarHeader {...base} onViewChange={onViewChange} />)
    expect(screen.queryByRole('radiogroup')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Calendar view: Month' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Week' }))
    expect(onViewChange).toHaveBeenCalledWith('week')
  })
})

describe('CalendarHeader: Today', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-24T15:00:00Z')) })
  afterEach(() => { vi.useRealTimers() })
  // The stylesheet shows one of the two: the short one where the header is a phone's single row.
  it('the period has its whole name and a short one; the short one leaves out this year only from a week', () => {
    const names = (p) => { const { container, unmount } = render(<CalendarHeader {...base} {...p} />); const at = [...container.querySelector('[aria-live]').children].map((e) => e.textContent); unmount(); return at }
    expect(names({ month: 12 })).toEqual(['December 2026', 'Dec 2026'])
    expect(names({ view: 'week', week: 52 })).toEqual(['Dec 20 to 26, 2026', 'Dec 20 to 26'])
    expect(names({ view: 'week', year: 2027, week: 2 })).toEqual(['Jan 10 to 16, 2027', 'Jan 10 to 16, 2027'])
    expect(names({ view: 'year' })).toEqual(['2026', '2026'])
  })
  it('leads to the period that holds today, and is off when that is the one shown', () => {
    const onPeriodChange = vi.fn()
    const at = (p) => <CalendarHeader {...base} {...p} onPeriodChange={onPeriodChange} />
    const { rerender } = render(at({}))
    fireEvent.click(screen.getByRole('button', { name: 'Today' }))
    rerender(at({ view: 'week', year: 2026, week: 3 }))
    fireEvent.click(screen.getByRole('button', { name: 'Today' }))
    rerender(at({ view: 'year', year: 2025 }))
    fireEvent.click(screen.getByRole('button', { name: 'Today' }))
    expect(onPeriodChange.mock.calls.map((c) => c[0])).toEqual([{ year: 2026, month: 12 }, { year: 2026, week: 52 }, { year: 2026 }])
    rerender(at({ view: 'week', year: 2026, week: 52 }))
    expect(screen.getByText('Today')).toBeDisabled()
  })
})

describe('CalendarHeader: the figures', () => {
  const figures = (c) => [...c.querySelectorAll('[class*=_figure_]')].map((e) => e.textContent)
  it('are four, and the win rate says its count', () => {
    const { container } = render(<CalendarHeader {...base} totals={totals} />)
    expect(figures(container)).toEqual(['Net P&L+$1,974.10', 'Trades22', 'Win rate50%(11 of 22)', 'R+6.0R'])
  })
  it('are a dash while the calendar is read and when it could not be: a 0 would say there were no trades', () => {
    const { container, rerender } = render(<CalendarHeader {...base} />)
    const dashes = ['Net P&L—', 'Trades—', 'Win rate—', 'R—']
    expect(figures(container)).toEqual(dashes)
    rerender(<CalendarHeader {...base} totals={totals} unread />)
    expect(figures(container)).toEqual(dashes)
  })
  it('a period whose trades had no R has a dash there, as the trade log has; the rest is known', () => {
    const { container } = render(<CalendarHeader {...base} totals={{ ...totals, rSum: null }} />)
    expect(figures(container)).toEqual(['Net P&L+$1,974.10', 'Trades22', 'Win rate50%(11 of 22)', 'R—'])
  })
  it('CONTROL: a month that was read and holds nothing says 0', () => {
    const { container } = render(<CalendarHeader {...base} totals={{ netPnlDollar: 0, tradeCount: 0, winners: 0, losers: 0, winRate: null, rSum: 0 }} />)
    expect(figures(container)).toEqual(['Net P&L$0', 'Trades0', 'Win rate—', 'R0R'])
  })
})
