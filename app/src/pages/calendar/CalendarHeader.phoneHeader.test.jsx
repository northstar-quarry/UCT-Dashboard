// app/src/pages/calendar/CalendarHeader.phoneHeader.test.jsx
// The phone header's WIRING (2026-12-21). Layout is railed in a real browser by
// tests/test_calendar_phone_header_layout.py; this rail holds which element sits in which row:
// on a phone the week picker, ⚙ Filters and Hub share the actions row under the view switcher and the
// navigator is only ‹ [day strip] ›; on desktop the picker stays in the navigator and Hub in the top row.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

let phone = true
vi.mock('../../hooks/useBreakpoint', () => ({ useIsPhone: () => phone }))
vi.mock('../../components/mobile', () => ({ FiltersSheet: () => null }))

import CalendarHeader from './CalendarHeader'

const DAY_TABS = [
  { ds: '2026-12-21', label: 'Mon Dec 21', count: 4, mineN: 0, is_today: true },
  { ds: '2026-12-22', label: 'Tue Dec 22', count: 9, mineN: 2, is_today: false },
  { ds: '2026-12-23', label: 'Wed Dec 23', count: 0, mineN: 0, is_today: false },
  { ds: '2026-12-24', label: 'Thu Dec 24', count: 1, mineN: 0, is_today: false },
  { ds: '2026-12-25', label: 'Fri Dec 25', count: 0, mineN: 0, is_today: false },
]

function renderHeader(view = 'wire') {
  return render(
    <MemoryRouter>
      <CalendarHeader
        view={view} setView={vi.fn()} weekLabel="Week of Dec 21–25, 2026"
        filters={{ audience: 'all', minMcap: 0, sort: 'mine', minAvgVol: null, priceMin: null, priceMax: null }}
        setFilters={vi.fn()} mySources={[]} setMySources={vi.fn()}
        monthCursor={{ year: 2026, month: 12 }} setMonthCursor={vi.fn()}
        eventTypes={new Set(['earnings'])} setEventTypes={vi.fn()}
        dayTabs={DAY_TABS} onDayTab={vi.fn()} onGotoWeek={vi.fn()} onSearchJump={vi.fn()}
        isCurrentWeek
      />
    </MemoryRouter>,
  )
}

describe('CalendarHeader — phone header rows', () => {
  beforeEach(() => { phone = true })

  it.each(['wire', 'board', 'table'])('%s: picker, Filters and Hub share the actions row', (view) => {
    renderHeader(view)
    const actions = screen.getByTestId('calendar-phone-actions')
    const picker = within(actions).getByLabelText('Pick a week')
    expect(within(actions).getByLabelText('Open filters')).toBeTruthy()
    expect(within(actions).getByRole('link', { name: /Hub/ }).getAttribute('href')).toBe('/calendar/mystocks')
    // the day strip names the days, so the phone label drops "Week of"
    expect(picker.textContent).toMatch(/^Dec 21–25, 2026/)
    // exactly one picker and one Hub on the page
    expect(screen.getAllByLabelText('Pick a week')).toHaveLength(1)
    expect(screen.getAllByRole('link', { name: /Hub/ })).toHaveLength(1)
  })

  it('the navigator is only ‹ [day strip] › on a phone', () => {
    renderHeader('wire')
    const nav = screen.getByTestId('calendar-week-nav')
    expect(within(nav).queryByLabelText('Pick a week')).toBeNull()
    expect(within(nav).getByLabelText('Previous week')).toBeTruthy()
    expect(within(nav).getByLabelText('Next week')).toBeTruthy()
    expect(within(nav).getAllByRole('button', { name: /^Go to / })).toHaveLength(5)
  })

  it('the phone picker still opens the week list', () => {
    renderHeader('table')
    fireEvent.click(screen.getByLabelText('Pick a week'))
    expect(screen.getByText('this week')).toBeTruthy()
  })

  it('a day tab keeps its weekday and date as separate cells (stacked on a phone by CSS)', () => {
    renderHeader('wire')
    const tab = screen.getByLabelText('Go to Fri Dec 25')
    expect(tab.textContent).toMatch(/^FRI 25/)
    expect(tab.querySelector('[class*="dayTabWd"]').textContent).toBe('FRI')
    expect(tab.querySelector('[class*="dayTabNum"]').textContent).toBe('25')
  })

  it('month: Filters and Hub share the actions row, no week picker', () => {
    renderHeader('month')
    const actions = screen.getByTestId('calendar-phone-actions')
    expect(within(actions).getByLabelText('Open filters')).toBeTruthy()
    expect(within(actions).getByRole('link', { name: /Hub/ })).toBeTruthy()
    expect(screen.queryByLabelText('Pick a week')).toBeNull()
  })

  it('desktop is unchanged: picker in the navigator with the full label, Hub in the top row, no actions row', () => {
    phone = false
    renderHeader('table')
    expect(screen.queryByTestId('calendar-phone-actions')).toBeNull()
    const picker = within(screen.getByTestId('calendar-week-nav')).getByLabelText('Pick a week')
    expect(picker.textContent).toMatch(/^Week of Dec 21–25, 2026/)
    expect(screen.getByRole('link', { name: /Hub/ }).parentElement.className).toMatch(/hrow/)
  })
})
