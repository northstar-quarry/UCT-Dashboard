// The calendar's week and year: this week unless told otherwise, Sunday to Saturday like the month, the days and trades the
// server answers for, all of them on the screen, and amounts that stay inside their day.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { dayAmount, tradeDay, weekDays, weekLabel, weekOf, weeksIn } from '../../lib/calendar'
import CalendarHeader from './CalendarHeader'
import MonthView from './MonthView'
import WeekView from './WeekView'
import YearView from './YearView'

const mockTrades = { trades: [], failed: false, error: null, refresh: vi.fn() }
const mockAsked = []
vi.mock('../../hooks/useJ2Trades', () => ({ default: (params) => { mockAsked.push(params); return mockTrades } }))
let mockOptions = []
const mockOptionsRead = { error: null, failed: false, refresh: vi.fn() }
vi.mock('../../hooks/useJ2OptionStrategies', () => ({ default: ({ status }) => ({ strategies: status === 'ended' ? mockOptions : [], ...mockOptionsRead }) }))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-24T15:00:00Z'))
  Object.assign(mockTrades, { trades: [], failed: false, error: null }); mockAsked.length = 0
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const day = (date, over = {}) => ({ date, pnlDollar: 5009.91, pnlPercent: 0.0501, rSum: 5, tradeCount: 3, winners: 3, losers: 0, ...over })
const trade = (id, symbol, exitDate, pnlDollarNet, rMultiple = 1) => ({ id, symbol, exitDate, pnlDollarNet, rMultiple })
/** A grid whose weekdays are laid out `w` px wide. */
const daysOf = (w) => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(w)
}

describe('weeks', () => {
  it('are Sunday to Saturday, with the number the server gives their Monday', () => {
    expect(weekOf('2026-12-24')).toEqual({ year: 2026, week: 52 })
    expect(weekDays(2026, 52)).toEqual(['2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26'])
    expect([weekOf('2026-12-27'), weekOf('2027-01-02'), weekOf('2027-01-03'), weekOf('2027-01-04'), weekOf('2025-12-28')])
      .toEqual([{ year: 2026, week: 53 }, { year: 2026, week: 53 }, { year: 2027, week: 1 }, { year: 2027, week: 1 }, { year: 2026, week: 1 }])
  })
  it('no day is in two of them, and every day is in the one it is said to be in', () => {
    for (const year of [2025, 2026]) {
      const all = Array.from({ length: weeksIn(year) }, (_, i) => weekDays(year, i + 1)).flat()
      expect(new Set(all).size).toBe(all.length)
      for (const d of all) expect(weekDays(weekOf(d).year, weekOf(d).week)).toContain(d)
    }
  })
  it('a long year has 53 of them, and the next button reaches the last one', () => {
    expect([weeksIn(2026), weeksIn(2025), weeksIn(2020)]).toEqual([53, 52, 53])
    const onPeriodChange = vi.fn()
    const at = (year, week) => <CalendarHeader view="week" year={year} week={week} totals={null} onViewChange={() => {}} onPeriodChange={onPeriodChange} />
    const { rerender } = render(at(2026, 52)); fireEvent.click(screen.getByRole('button', { name: 'Next period' }))
    rerender(at(2026, 53)); fireEvent.click(screen.getByRole('button', { name: 'Next period' }))
    rerender(at(2027, 1)); fireEvent.click(screen.getByRole('button', { name: 'Previous period' }))
    expect(onPeriodChange.mock.calls.map(c => c[0])).toEqual([{ year: 2026, week: 53 }, { year: 2027, week: 1 }, { year: 2026, week: 53 }])
  })
  it('are named by their days', () => {
    expect([weekLabel(2026, 52), weekLabel(2026, 53), weekLabel(2026, 40)]).toEqual(['Dec 20 to 26, 2026', 'Dec 27, 2026 to Jan 2, 2027', 'Sep 27 to Oct 3, 2026'])
  })
  it('go without the year when it is the one that is not said, never for another year', () => {
    const at = (year, week) => weekLabel(year, week, { bareIn: 2026 })
    expect([at(2026, 52), at(2026, 53), at(2026, 1), at(2025, 52), at(2027, 2)]).toEqual(['Dec 20 to 26', 'Dec 27 to Jan 2', 'Dec 28 to Jan 3', 'Dec 21 to 27, 2025', 'Jan 10 to 16, 2027'])
  })
  it('a trade is on the day it closed in New York; a day typed without a time is that day', () => {
    expect([tradeDay('2026-12-22T01:30:00+00:00'), tradeDay('2026-12-22T00:00:00+00:00'), tradeDay('2026-12-22'), tradeDay(null), tradeDay('soon')])
      .toEqual(['2026-12-21', '2026-12-22', '2026-12-22', null, null])
  })
})

describe('the week view', () => {
  function Where() { const at = useLocation(); return <p data-testid="where">{at.pathname}|{at.state?.from}</p> }
  const draw = (days, over = {}) => render(<MemoryRouter initialEntries={['/journal/calendar?view=week']}><WeekView year={2026} week={52} days={days} {...over} /><Where /></MemoryRouter>)
  const words = (c) => [...c.querySelectorAll('[data-date]')].map((d) => d.textContent)
  it('says what each day was, and nothing for a day that has not come or a closed weekend', () => {
    const { container } = draw([day('2026-12-21')])
    expect(words(container)).toEqual(['Sun20', 'Mon21+$5,009.913 trades+5.01%', 'Tue22No trades', 'Wed23No trades', 'Thu24No trades yet', 'Fri25', 'Sat26'])
  })
  it('by R, a day whose trades had none has a dash, as its trades have', () => {
    mockTrades.trades = [trade('a', 'NVDA', '2026-12-21T19:00:00+00:00', 12.5, null)]
    const { container } = draw([day('2026-12-21', { tradeCount: 1, rSum: null }), day('2026-12-22', { tradeCount: 1, rSum: 0 })], { mode: 'r' })
    expect(words(container).slice(1, 3)).toEqual(['Mon21NVDA+$5,009.911 trade—NVDA—', 'Tue22+$5,009.911 trade0R'])
  })
  it('claims nothing about a day before the week is read', () => {
    const { container } = draw([], { known: false })
    expect(words(container)).toEqual(['Sun20', 'Mon21', 'Tue22', 'Wed23', 'Thu24', 'Fri25', 'Sat26'])
  })
  it('lists the trades of a day, the biggest first, and says how many more there are', () => {
    mockTrades.trades = [
      trade('a', 'NVDA', '2026-12-21T19:00:00+00:00', 12.5), trade('b', 'AMD', '2026-12-21T20:00:00+00:00', -310),
      ...Array.from({ length: 9 }, (_, i) => trade(`c${i}`, 'SPY', '2026-12-21T20:30:00+00:00', 1)),
    ]
    const { container } = draw([day('2026-12-21', { tradeCount: 12 })], { scopeParams: { account_id: 'acc1' } })
    const rows = [...container.querySelectorAll('[data-date="2026-12-21"] [class*=_trade_]')].map((r) => r.textContent)
    expect(rows.slice(0, 2)).toEqual(['AMD-$310.00', 'NVDA+$12.50'])
    expect(rows).toHaveLength(7)
    expect(screen.getByText('5 more')).toBeInTheDocument()     // twelve that day, one of them not read yet
    expect(mockAsked[0]).toEqual({ account_id: 'acc1', date_from: '2026-12-20', date_to: '2026-12-26' })
  })
  it('lists the options closed that day too, held to the calendar\'s own filters, and names them by their stock', () => {
    const option = (id, underlying, closedAt, pnlDollar) => ({ id, underlying, strategyType: 'long_call', status: 'expired', netEntry: 200, netExit: 0, closedAt, pnlDollar, rMultiple: -1, legs: [{ expiration: '2027-01-15', strike: 140, qty: 1, side: 'buy' }] })
    mockTrades.trades = [trade('a', 'NVDA', '2026-12-21T19:00:00+00:00', 12.5)]
    mockOptions = [option('a', 'NVDA', '2026-12-21', 464.8), option('b', 'TSLA', '2026-12-22T21:00:00Z', -20000.4), option('c', 'TSLA', '2026-12-28', 900)]
    const lines = (c) => [...c.querySelectorAll('[class*=_trade_]')].map((r) => r.textContent)
    const { container, unmount } = draw([day('2026-12-21', { tradeCount: 2 }), day('2026-12-22', { tradeCount: 1 })])
    expect(lines(container)).toEqual(['NVDA+$464.80', 'NVDA+$12.50', 'TSLA-$20,000'])
    expect(container.querySelector('[data-date="2026-12-21"] [class*=_symbols_]').textContent).toBe('NVDA')       // a phone's row
    unmount()
    // The share trades are the server's to filter: here they always come.
    const left = (scope, scopeParams) => { const view = draw([day('2026-12-21')], { scope, scopeParams }); const got = lines(view.container); view.unmount(); return got }
    expect(left({ symbol: 'NVD', sides: ['Long'] })).toEqual(['NVDA+$464.80', 'NVDA+$12.50'])
    expect(left({ symbol: 'NVD' }, { symbol: 'NVD', symbol_exact: 'true' })).toEqual(['NVDA+$12.50'])
    for (const scope of [{ sides: ['Short'] }, { setups: ['VCP'] }, { tags: ['FOMO'] }]) expect(left(scope)).toEqual(['NVDA+$12.50'])
    mockOptions = []
  })
  it('says it when the trades could not be read, with a way to ask again', async () => {
    Object.assign(mockTrades, { error: new Error('500'), failed: true })
    draw([day('2026-12-21')])
    expect(screen.getByText("Couldn't load the trades of this week.")).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })) })
    expect(mockTrades.refresh).toHaveBeenCalled()
  })
  it('says it of the option trades too: the day\'s figures count them and the list under them does not have them', async () => {
    Object.assign(mockOptionsRead, { error: new Error('500'), failed: true })
    mockTrades.refresh.mockClear()
    const { unmount } = draw([day('2026-12-21')])
    expect(screen.getByText("Couldn't load the option trades of this week.")).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })) })
    expect(mockOptionsRead.refresh).toHaveBeenCalledTimes(1)
    expect(mockTrades.refresh).not.toHaveBeenCalled()      // only what failed is asked for again
    unmount()
    Object.assign(mockTrades, { error: new Error('500'), failed: true })
    draw([day('2026-12-21')])
    expect(screen.getByText("Couldn't load the trades of this week and its option trades.")).toBeInTheDocument()
    Object.assign(mockOptionsRead, { error: null, failed: false })
  })
  it('gives the weekend a full column only when something was traded in it', () => {
    const { container, unmount } = draw([day('2026-12-21')])
    expect(container.querySelector('[data-weekends]')).toBeNull()
    unmount()
    expect(draw([day('2026-12-20')]).container.querySelector('[data-weekends="wide"]')).toBeTruthy()
  })
  it('opens a day, and the day page can come back here', () => {
    draw([])
    fireEvent.click(screen.getByRole('button', { name: /^Tuesday, December 22/ }))
    expect(screen.getByTestId('where').textContent).toBe('/journal-2-0/calendar/2026-12-22|/journal/calendar?view=week')
  })
})

describe('an amount stays inside its day', () => {
  const month = () => render(<MemoryRouter><MonthView year={2026} month={12} days={[day('2026-12-21')]} /></MemoryRouter>)
  it('whole dollars in a narrow day, in the month and in the week', () => {
    daysOf(110)
    const a = month(); expect(a.container.textContent).toContain('+$5,010'); expect(a.container.querySelectorAll('[data-narrow]').length).toBeGreaterThan(20); a.unmount()
    render(<MemoryRouter><WeekView year={2026} week={52} days={[day('2026-12-21')]} /></MemoryRouter>)
    expect(screen.getByText('+$5,010')).toBeInTheDocument()
  })
  it('a short amount where whole dollars have no room either (a phone, a tablet)', () => {
    daysOf(66)
    expect(month().container.textContent).toContain('+$5K')
  })
  it('the days are measured again when a weekend with trades takes its full share', () => {
    const at = (days) => <MemoryRouter><MonthView year={2026} month={12} days={days} /></MemoryRouter>
    daysOf(130)
    const { container, rerender } = render(at([day('2026-12-21')]))
    expect(container.textContent).toContain('+$5,009.91')
    daysOf(100)
    rerender(at([day('2026-12-21'), day('2026-12-20', { pnlDollar: 10 })]))
    expect(container.textContent).toContain('+$5,010')
  })
  it('CONTROL: the cents stay where there is room', () => {
    daysOf(150)
    expect(month().container.textContent).toContain('+$5,009.91')
  })
  it('an amount too long for its form takes the next one', () => {
    const at = (room) => [5009.91, -99999, 123456.78, -1234567.8, 0].map((v) => dayAmount(v, room))
    expect(at('')).toEqual(['+$5,009.91', '-$99,999.00', '+$123,457', '-$1,234,568', '$0'])
    expect(at('narrow')).toEqual(['+$5,010', '-$99,999', '+$123,457', '\u2212$1.2M', '$0'])
    expect(at('tight')).toEqual(['+$5K', '\u2212$100K', '+$123K', '\u2212$1.2M', '$0'])
  })
})

describe('the year view', () => {
  function Where() { const at = useLocation(); return <p data-testid="where">{at.pathname}|{at.state?.from}</p> }
  const draw = (over = {}) => render(<MemoryRouter initialEntries={['/journal/calendar?view=year&y=2026']}><YearView year={2026} days={[day('2026-12-21')]} {...over} /><Where /></MemoryRouter>)
  const square = (d) => document.querySelector(`button[data-date="${d}"]`)
  it('has every day of the year once, today with its number, and each month its sum', () => {
    const { container } = draw()
    expect(container.querySelectorAll('button[data-date]')).toHaveLength(365)
    expect([...container.querySelectorAll('[data-today]')].map((d) => [d.dataset.date, d.textContent])).toEqual([['2026-12-24', '24']])
    expect(screen.getByRole('button', { name: 'Open December 2026' }).textContent).toBe('December+$5,010')
    expect(screen.getByRole('button', { name: 'Open November 2026' }).textContent).toBe('November')
  })
  it('by R, a month is the R of the days that have one; a day and a month without any have a dash', () => {
    const at = (date, rSum) => day(date, { rSum, tradeCount: 1 })
    draw({ mode: 'r', days: [at('2026-10-05', null), at('2026-11-03', null), at('2026-11-04', -0.5), at('2026-12-21', 1), at('2026-12-22', -1)] })
    const month = (name) => screen.getByRole('button', { name: `Open ${name} 2026` }).textContent
    expect([month('September'), month('October'), month('November'), month('December')]).toEqual(['September', 'October—', 'November-0.5R', 'December0R'])
    expect(square('2026-10-05').getAttribute('aria-label')).toBe('Monday, October 5, +$5,009.91, —, 1 trade')
  })
  it('a month\'s name opens that month', () => {
    const onMonth = vi.fn(); draw({ onMonth })
    fireEvent.click(screen.getByRole('button', { name: 'Open March 2026' }))
    expect(onMonth).toHaveBeenCalledWith(3)
  })
  it('says what a square is, in words, under the pointer and with the keyboard', () => {
    draw({ noted: new Set(['2026-12-23']) })
    fireEvent.pointerOver(square('2026-12-21'))
    expect([...screen.getByRole('tooltip').children].map((x) => x.textContent)).toEqual(['Monday, December 21', '+$5,009.91', '+5.01%', '3 trades'])
    fireEvent.focus(square('2026-12-23'))
    expect([...screen.getByRole('tooltip').children].map((x) => x.textContent)).toEqual(['Wednesday, December 23', 'no trades', 'has a note'])
    fireEvent.keyDown(square('2026-12-23'), { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })
  it('one stop for the Tab key; the arrow keys walk the days', () => {
    const { container } = draw()
    expect([...container.querySelectorAll('button[data-date][tabindex="0"]')].map((d) => d.dataset.date)).toEqual(['2026-12-24'])
    act(() => square('2026-12-24').focus())
    fireEvent.keyDown(square('2026-12-24'), { key: 'ArrowUp' })
    expect(document.activeElement).toBe(square('2026-12-17'))
    fireEvent.keyDown(square('2026-12-17'), { key: 'ArrowRight' })
    expect(document.activeElement).toBe(square('2026-12-18'))
  })
  it('a square does not say "no trades" before the year is read, nor for a day to come', () => {
    draw({ days: [], known: false })
    expect(square('2026-03-04').getAttribute('aria-label')).toBe('Wednesday, March 4')
  })
  it('opens a day, and the day page can come back here', () => {
    draw()
    fireEvent.click(square('2026-12-21'))
    expect(screen.getByTestId('where').textContent).toBe('/journal-2-0/calendar/2026-12-21|/journal/calendar?view=year&y=2026')
  })
  it('keeps its key from Loss to Gain, each step in words', () => {
    draw()
    const key = screen.getByTestId('year-key')
    expect(key.textContent).toBe('LossGain')
    expect(within(key).getByTitle('Over 1% down')).toBeInTheDocument()
    expect(within(key).getByTitle('0.5 to 1% up')).toBeInTheDocument()
  })
  it('on a phone the whole month opens, with no square to press', () => {
    const real = window.matchMedia
    window.matchMedia = q => ({ matches: /max-width:\s*640px/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
    const onMonth = vi.fn()
    const { container } = draw({ onMonth })
    expect(container.querySelectorAll('button')).toHaveLength(12)
    fireEvent.click(screen.getByRole('button', { name: 'Open May 2026' }))
    expect(onMonth).toHaveBeenCalledWith(5)
    window.matchMedia = real
  })
})
