// The calendar's week and year: this week unless told otherwise, the days the server answers for, all of them on the
// screen, and amounts that stay inside their day.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { weekDays, weekLabel, weekOf, weeksIn } from '../../lib/calendar'
import CalendarHeader from './CalendarHeader'
import MonthView from './MonthView'
import WeekView from './WeekView'
import YearView from './YearView'

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-24T15:00:00Z')) })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const day = (date, over = {}) => ({ date, pnlDollar: 5009.91, pnlPercent: 0.0501, rSum: 5, tradeCount: 3, winners: 3, losers: 0, ...over })
/** A grid whose weekdays are laid out `w` px wide. */
const daysOf = (w) => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(w)
}

describe('weeks', () => {
  it('are Monday to Sunday, numbered as the server numbers them', () => {
    expect(weekOf('2026-12-24')).toEqual({ year: 2026, week: 52 })
    expect(weekDays(2026, 52)).toEqual(['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27'])
    expect([weekOf('2027-01-03'), weekOf('2027-01-04'), weekOf('2025-12-29')]).toEqual([{ year: 2026, week: 53 }, { year: 2027, week: 1 }, { year: 2026, week: 1 }])
    for (const d of ['2024-02-29', '2025-06-15', '2026-03-08', '2026-11-01']) { const w = weekOf(d); expect(weekDays(w.year, w.week)).toContain(d) }
  })
  it('a long year has 53 of them, and the next button reaches the last one', () => {
    expect([weeksIn(2026), weeksIn(2025), weeksIn(2020)]).toEqual([53, 52, 53])
    const onPeriodChange = vi.fn()
    const at = (year, week) => <CalendarHeader view="week" year={year} week={week} totals={null} mode="pct" onViewChange={() => {}} onPeriodChange={onPeriodChange} onModeChange={() => {}} />
    const { rerender } = render(at(2026, 52)); fireEvent.click(screen.getByRole('button', { name: 'Next period' }))
    rerender(at(2026, 53)); fireEvent.click(screen.getByRole('button', { name: 'Next period' }))
    rerender(at(2027, 1)); fireEvent.click(screen.getByRole('button', { name: 'Previous period' }))
    expect(onPeriodChange.mock.calls.map(c => c[0])).toEqual([{ year: 2026, week: 53 }, { year: 2027, week: 1 }, { year: 2026, week: 53 }])
  })
  it('are named by their days', () => {
    expect([weekLabel(2026, 52), weekLabel(2026, 53), weekLabel(2026, 40)]).toEqual(['Dec 21 to 27, 2026', 'Dec 28, 2026 to Jan 3, 2027', 'Sep 28 to Oct 4, 2026'])
  })
})

describe('the week view', () => {
  function Where() { const at = useLocation(); return <p data-testid="where">{at.pathname}|{at.state?.from}</p> }
  const draw = (days) => render(<MemoryRouter initialEntries={['/journal/calendar?view=week']}><WeekView year={2026} week={52} days={days} /><Where /></MemoryRouter>)
  it('says what each day was, and nothing for a day that has not come or a closed weekend', () => {
    draw([day('2026-12-21')])
    const cards = screen.getAllByRole('button').map(b => b.parentElement.textContent)
    expect(cards).toEqual(['Mon 21+$5,009.91+5.01%+5.0R3 trades3W/0L', 'Tue 22No trades', 'Wed 23No trades', 'Thu 24No trades yet', 'Fri 25', 'Sat 26', 'Sun 27'])
  })
  it('gives the weekend a full column only when something was traded in it', () => {
    const { container, unmount } = draw([day('2026-12-21')])
    expect(container.querySelector('[data-weekends]')).toBeNull()
    unmount()
    expect(draw([day('2026-12-27')]).container.querySelector('[data-weekends="wide"]')).toBeTruthy()
  })
  it('opens a day, and the day page can come back here', () => {
    draw([])
    fireEvent.click(screen.getByRole('button', { name: /Tue 22/ }))
    expect(screen.getByTestId('where').textContent).toBe('/journal-2-0/calendar/2026-12-22|/journal/calendar?view=week')
  })
})

describe('an amount stays inside its day', () => {
  const month = () => render(<MemoryRouter><MonthView year={2026} month={12} days={[day('2026-12-21')]} /></MemoryRouter>)
  it('whole dollars in a narrow day, in the month and in the week', () => {
    daysOf(82)
    const a = month(); expect(a.container.textContent).toContain('+$5,010'); expect(a.container.querySelectorAll('[data-narrow]').length).toBeGreaterThan(20); a.unmount()
    render(<MemoryRouter><WeekView year={2026} week={52} days={[day('2026-12-21')]} /></MemoryRouter>)
    expect(screen.getByText('+$5,010')).toBeInTheDocument()
  })
  it('CONTROL: the cents stay where there is room', () => {
    daysOf(150)
    expect(month().container.textContent).toContain('+$5,009.91')
  })
})

it('the year opens on today where the card is too narrow for twelve months', () => {
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(760)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(320)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function box() { return { right: this.hasAttribute('data-today') ? 700 : 320 } })
  const { container } = render(<MemoryRouter><YearView year={2026} days={[]} /></MemoryRouter>)
  expect(container.firstChild.scrollLeft).toBe(420)
})
