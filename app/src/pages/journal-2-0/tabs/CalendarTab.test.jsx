import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'

// ── mocks (mock-prefixed so vi.mock hoisting can reference them) ──────────────
let mockAccountId = null
let mockAccount = null
const mockSetAccount = vi.fn()
let mockAccounts = []
let mockPrefs = {}

vi.mock('../hooks/useJ2SelectedAccount', () => ({
  default: () => ({
    accountId: mockAccountId,
    account: mockAccount,
    accounts: mockAccounts,
    setAccount: mockSetAccount,
    isLoading: false,
  }),
}))

vi.mock('../../../hooks/usePreferences', () => ({
  default: () => ({ prefs: mockPrefs, setPref: vi.fn() }),
  parsePref: (raw, fallback) => (raw == null ? fallback : raw),
}))

// ScopeBar stubbed — asserts the tab mounts it with the right props (the real
// ScopeBar has its own test). Calendar mounts it with dateApplies={false}.
vi.mock('../components/scope/ScopeBar', () => ({
  default: ({ surface, dateApplies }) => (
    <div
      data-testid="scope-bar"
      data-surface={surface}
      data-dateapplies={String(dateApplies)}
    />
  ),
}))

// Navigation chrome + views stubbed — this test is about the tab's own wiring.
vi.mock('../components/calendar/CalendarHeader', () => ({
  default: ({ tools, view, year, month, week, showBasis, onViewChange }) => (
    <div data-testid="calendar-header" data-basis-shown={String(!!showBasis)} data-at={[view, year, view === 'month' ? month : view === 'week' ? week : ''].join(' ').trim()}>
      {tools}{['year', 'month', 'week'].map(v => <button key={v} type="button" onClick={() => onViewChange(v)}>{`to ${v}`}</button>)}
    </div>
  ),
}))
vi.mock('../components/calendar/MonthView', () => ({
  default: ({ mode, noted }) => <div data-testid="month-view" data-mode={mode} data-noted={[...(noted || [])].join(' ')} />,
}))
vi.mock('../components/calendar/YearView', () => ({ default: ({ onMonth }) => <button type="button" onClick={() => onMonth(3)}>open March</button> }))
vi.mock('../components/calendar/WeekView', () => ({ default: () => null }))

// The month's picture is behind the picture-export switch: on here, off in the one test that says so.
let mockPng = true
vi.mock('../featureFlags', async (actual) => {
  const real = await actual()
  return { ...real, useFeatureFlag: (name) => (name === 'tradePng' ? mockPng : real.useFeatureFlag(name)) }
})

import CalendarTab from './CalendarTab'
import { BoardPartContext } from '../lib/tabHotkey'
import { CardMenuContext } from '../lib/cardMenu'

// Capture the SWR fetch URL + drive the calendar response.
let capturedUrl = null

beforeEach(() => {
  mockAccountId = null
  mockAccount = null
  mockSetAccount.mockClear()
  mockAccounts = [{ id: 'acc1', name: 'Robinhood' }]
  mockPrefs = {}
  capturedUrl = null
  localStorage.removeItem('uct.j2.calendar.mode')
  global.fetch = vi.fn((url) => {
    capturedUrl = String(url)
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ days: [], totals: null, basis: 'closed', notedDays: ['2026-06-03'] }),
    })
  })
})

function renderTab({ route = '/journal' } = {}) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <MemoryRouter initialEntries={[route]}>
        <CalendarTab />
      </MemoryRouter>
    </SWRConfig>,
  )
}

describe('CalendarTab — ScopeBar (date facet muted)', () => {
  it('mounts <ScopeBar surface="calendar" dateApplies={false}> above the CalendarHeader', async () => {
    renderTab()
    const bar = await screen.findByTestId('scope-bar')
    expect(bar).toHaveAttribute('data-surface', 'calendar')
    expect(bar).toHaveAttribute('data-dateapplies', 'false')
    // The navigation chrome (CalendarHeader) is preserved.
    expect(screen.getByTestId('calendar-header')).toBeInTheDocument()
  })
  it('the menus in it wear the member\'s colours, on a board and on the older page alike', async () => {
    renderTab()
    await screen.findByTestId('scope-bar')
    expect(screen.getByTestId('calendar-header').closest('[data-menus="theme"]')).not.toBeNull()
  })
})

describe('CalendarTab — non-date Scope facets drive the calendar fetch', () => {
  it('includes non-date facets (symbol) but NOT date_from/date_to', async () => {
    renderTab({ route: '/journal?sc_sym=AAPL&sc_from=2026-01-01&sc_to=2026-12-31&sc_v=1' })
    await screen.findByTestId('scope-bar')
    expect(capturedUrl).toContain('/api/j2/calendar?')
    expect(capturedUrl).toContain('symbol=AAPL')
    // The calendar navigates its OWN dates — the Scope date facet is dropped.
    expect(capturedUrl).not.toContain('date_from')
    expect(capturedUrl).not.toContain('date_to')
  })

  it('includes a setups facet in the calendar fetch URL', async () => {
    renderTab({ route: '/journal?sc_setup=VCP&sc_v=1' })
    await screen.findByTestId('scope-bar')
    expect(capturedUrl).toContain('setups=VCP')
    expect(capturedUrl).not.toContain('date_from')
  })

  it('still carries the calendar own navigation params (view/year)', async () => {
    renderTab({ route: '/journal?sc_sym=TSLA&sc_v=1' })
    await screen.findByTestId('scope-bar')
    expect(capturedUrl).toContain('view=month')
    expect(capturedUrl).toContain('year=')
  })
})

describe('CalendarTab — first-run zero-trades prompt', () => {
  it('shows a subtle first-run prompt when the account has zero closed trades', async () => {
    // beforeEach resolves totals:null (a fresh, never-traded account).
    renderTab()
    expect(await screen.findByTestId('calendar-first-run')).toBeInTheDocument()
    // The grid is NOT replaced — the month view still renders beneath the note.
    expect(screen.getByTestId('month-view')).toBeInTheDocument()
  })

  it('does not say it in another month: a month without a trade is not a new account', async () => {
    renderTab({ route: '/journal?view=month&y=2020&m=2' })
    await waitFor(() => expect(screen.queryByText(/Loading calendar/i)).toBeNull())
    expect(screen.queryByTestId('calendar-first-run')).toBeNull()
  })

  it('does NOT show the first-run prompt when closed trades exist (no false prompt)', async () => {
    global.fetch = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            days: [{ date: '2026-06-02', tradeCount: 2, pnlDollar: 120 }],
            totals: { tradeCount: 2, netPnlDollar: 120, winners: 1, losers: 1 },
            basis: 'closed',
          }),
      }),
    )
    renderTab()
    // Wait for the initial load to finish (the "Loading calendar…" hint clears).
    await waitFor(() => expect(screen.queryByText(/Loading calendar/i)).toBeNull())
    expect(screen.queryByTestId('calendar-first-run')).toBeNull()
  })
})

// The calendar reads its P&L on the same basis the day page and the Today checklist read a day on
// (lib/dayBasis.js effectiveDayBasis): one derivation, so this pins what the fetch asks for.
describe('CalendarTab — the basis it asks for is effectiveDayBasis', () => {
  it('a manual account is read on the closed basis, whatever the preference says', async () => {
    mockAccountId = 'acc1'
    mockAccount = { id: 'acc1', balanceSource: 'manual' }
    mockPrefs = { j2_calendar_pnl_basis: 'account' }
    renderTab()
    await screen.findByTestId('scope-bar')
    expect(capturedUrl).toContain('basis=closed')
  })

  it('a broker account with no preference yet is read on the account basis', async () => {
    mockAccountId = 'acc1'
    mockAccount = { id: 'acc1', balanceSource: 'snaptrade' }
    renderTab()
    await screen.findByTestId('scope-bar')
    expect(capturedUrl).toContain('basis=account')
  })

  it('a broker account follows the preferred basis the member picked', async () => {
    mockAccountId = 'acc1'
    mockAccount = { id: 'acc1', balanceSource: 'snaptrade' }
    mockPrefs = { j2_calendar_pnl_basis: 'closed' }
    renderTab()
    await screen.findByTestId('scope-bar')
    expect(capturedUrl).toContain('basis=closed')
  })

  it('no account (All accounts) is read on the closed basis', async () => {
    mockPrefs = { j2_calendar_pnl_basis: 'account' }
    renderTab()
    await screen.findByTestId('scope-bar')
    expect(capturedUrl).toContain('basis=closed')
  })
})

describe('CalendarTab: what is chosen now and then is in one menu', () => {
  afterEach(() => { delete document.documentElement.dataset.privacy; mockPng = true })
  const words = (items) => items.map((i) => `${i.label}${i.on ? ' *' : ''}${i.off ? ' (off)' : ''}`)
  /** On a board the card's own menu takes the items: what it was handed last. */
  const board = (route = '/journal') => {
    let got = null
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <MemoryRouter initialEntries={[route]}><BoardPartContext.Provider value><CardMenuContext.Provider value={(items) => { if (items) got = items }}><CalendarTab /></CardMenuContext.Provider></BoardPartContext.Provider></MemoryRouter>
      </SWRConfig>,
    )
    return () => got
  }

  it('on a board: the card\'s menu, with no second one in the calendar', () => {
    const items = board()
    expect(words(items())).toEqual(['Color by percent *', 'Color by dollars', 'Color by R', 'Save image (off)', 'Copy image (off)'])
    expect(screen.queryByRole('button', { name: 'Options for the calendar' })).toBeNull()
  })

  it('on its own page: a menu of its own', async () => {
    renderTab()
    fireEvent.click(screen.getByRole('button', { name: 'Options for the calendar' }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Color by R' }))
    expect(screen.getByTestId('month-view')).toHaveAttribute('data-mode', 'r')
    expect(localStorage.getItem('uct.j2.calendar.mode')).toBe('r')
  })

  it('a broker account also picks what its P&L is read from, and the header says it only when it is not the usual', () => {
    mockAccountId = 'acc1'
    mockAccount = { id: 'acc1', balanceSource: 'snaptrade' }
    const items = board()
    expect(words(items())).toContain('P&L from the account balance *')
    expect(screen.getByTestId('calendar-header')).toHaveAttribute('data-basis-shown', 'false')
  })

  it('and with closed trades picked the header shows it', () => {
    mockAccountId = 'acc1'
    mockAccount = { id: 'acc1', balanceSource: 'snaptrade' }
    mockPrefs = { j2_calendar_pnl_basis: 'closed' }
    const items = board()
    expect(words(items())).toContain('P&L from closed trades *')
    expect(screen.getByTestId('calendar-header')).toHaveAttribute('data-basis-shown', 'true')
  })

  it('CONTROL: with picture export off there is no picture in it, and none for a week or a year', () => {
    mockPng = false
    const off = board()
    expect(words(off()).join()).not.toMatch(/image/)
    mockPng = true
    const week = board('/journal?view=week&y=2026&w=20')
    expect(words(week()).join()).not.toMatch(/image/)
  })

  it('in privacy mode it says why a picture is not offered', () => {
    document.documentElement.dataset.privacy = 'on'
    const items = board()
    expect(words(items()).slice(-2)).toEqual(['Save image (off in privacy mode) (off)', 'Copy image (off in privacy mode) (off)'])
  })
})

describe('CalendarTab: a day with a note and no trade', () => {
  it('is handed to the view, though the feed has no line for it, and takes no read of its own', async () => {
    renderTab({ route: '/journal?view=month&y=2026&m=6' })
    await waitFor(() => expect(screen.getByTestId('month-view')).toHaveAttribute('data-noted', '2026-06-03'))
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })
})

describe('CalendarTab: changing the view stays where you were looking', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-24T15:00:00Z')) })
  afterEach(() => { vi.useRealTimers() })
  const at = () => screen.getByTestId('calendar-header').getAttribute('data-at')
  const to = (view) => fireEvent.click(screen.getByRole('button', { name: `to ${view}` }))
  it('a week with no number in the address is this week, never "Week undefined"', async () => {
    renderTab({ route: '/journal/calendar?view=week' })
    expect(at()).toBe('week 2026 52')
    // A Sunday week is read from the months it is in: the feed's own weeks start on Monday.
    await waitFor(() => expect(capturedUrl).toContain('view=month&year=2026&month=12'))
  })
  it('Week from this month is this week; from another month, its first week', () => {
    const { unmount } = renderTab({ route: '/journal/calendar' })
    to('week'); expect(at()).toBe('week 2026 52'); unmount()
    renderTab({ route: '/journal/calendar?view=month&y=2027&m=1' })
    to('week'); expect(at()).toBe('week 2026 53')          // January 1, 2027 is a Friday in 2026's last week
  })
  it('a month\'s name in the year opens that month', () => {
    renderTab({ route: '/journal/calendar?view=year&y=2025' })
    fireEvent.click(screen.getByRole('button', { name: 'open March' }))
    expect(at()).toBe('month 2025 3')
  })
  it('Month from a week is that week\'s month', () => {
    renderTab({ route: '/journal/calendar?view=week&y=2026&w=40' })
    to('month'); expect(at()).toBe('month 2026 9')         // Sep 27 to Oct 3: most of it is September
    to('year'); expect(at()).toBe('year 2026')
  })
})
