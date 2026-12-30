/**
 * "This week": the days it shows, what each of them says while the week is read, after it was read and when it could not be,
 * and where a day leads. The feed and the account are mocked; the days and the words are the strip's own.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const h = vi.hoisted(() => ({
  navigate: vi.fn(), feed: vi.fn(), refresh: vi.fn(), prefs: {},
  calendar: null, account: null, accountId: 'a1', privacy: false,
}))
vi.mock('react-router-dom', async (importOriginal) => ({ ...(await importOriginal()), useNavigate: () => h.navigate }))
vi.mock('../../hooks/useJ2SelectedAccount', () => ({
  default: () => ({ accountId: h.accountId, account: h.account, accounts: [h.account], setAccount: vi.fn(), isLoading: false }),
}))
vi.mock('../../hooks/useJ2Calendar', () => ({ default: (args) => { if (args.view) h.feed(args); return h.calendar } }))
vi.mock('../../../../hooks/usePreferences', async (importOriginal) => ({ ...(await importOriginal()), default: () => ({ prefs: h.prefs, setPref: vi.fn(), loading: false }) }))
vi.mock('../../../../components/a11y/usePrivacyOn', () => ({ default: () => h.privacy }))

import TodayWeekStrip from './TodayWeekStrip'
import { BoardPartContext } from '../../lib/tabHotkey'

const day = (date, pnlDollar, tradeCount) => ({ date, pnlDollar, tradeCount, winners: 0, losers: 0 })
const read = (days = [], over) => ({ days, basis: 'closed', isLoading: false, failed: false, error: null, refresh: h.refresh, ...over })
const show = (board = false) => render(
  <MemoryRouter initialEntries={['/journal?b=today']}>{board ? <BoardPartContext.Provider value><TodayWeekStrip /></BoardPartContext.Provider> : <TodayWeekStrip />}</MemoryRouter>)
const cells = () => screen.getAllByTestId('week-cell')
const words = () => cells().map((c) => c.textContent)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T18:00:00Z') })   // a Wednesday
  h.navigate.mockReset(); h.feed.mockReset(); h.refresh.mockReset()
  Object.assign(h, { calendar: read(), account: { id: 'a1', name: 'Default', balanceSource: 'manual' }, accountId: 'a1', prefs: {}, privacy: false })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('TodayWeekStrip', () => {
  it('is Monday to Friday of this week; a weekend day is there when something was traded on it', () => {
    const { unmount } = show()
    expect(words()).toEqual(['Mon 21No trades', 'Tue 22No trades', 'Wed 23No trades yet', 'Thu 24', 'Fri 25'])
    unmount()
    h.calendar = read([day('2026-12-20', 40, 1), day('2026-12-26', 0, 0)])
    show()
    expect(words()[0]).toBe('Sun 20+$40.001 trade')
    expect(cells()).toHaveLength(6)
  })

  it('on a Sunday it keeps the week that just ended, until something is traded that day', () => {
    vi.setSystemTime(new Date('2026-12-27T18:00:00Z'))   // a Sunday: it opens the calendar's next week
    h.calendar = read([day('2026-12-24', 75, 2)])
    const { unmount } = show()
    expect(h.feed).toHaveBeenCalledWith(expect.objectContaining({ view: 'week', year: 2026, week: 53, accountId: 'a1' }))
    expect(h.feed).toHaveBeenCalledWith(expect.objectContaining({ view: 'week', year: 2026, week: 52, accountId: 'a1' }))
    expect(words()).toEqual(['Mon 21No trades', 'Tue 22No trades', 'Wed 23No trades', 'Thu 24+$75.002 trades', 'Fri 25No trades'])
    unmount()
    h.calendar = read([day('2026-12-27', 10, 1)])
    show()
    expect(words()[0]).toBe('Sun 27+$10.001 trade')
    expect(words()[1]).toBe('Mon 28')
  })

  it('on any other day only this week is asked for', () => {
    show()
    expect(h.feed.mock.calls.map(([a]) => a.week)).toEqual([52])
  })

  it('a day leads to its page, which leads back here', () => {
    show()
    cells().forEach((c) => fireEvent.click(c))
    expect(h.navigate.mock.calls.map(([to]) => to)).toEqual(['21', '22', '23', '24', '25'].map((d) => `/journal-2-0/calendar/2026-12-${d}`))
    expect(h.navigate.mock.calls[0][1]).toEqual({ state: { from: '/journal?b=today' } })
  })

  it('says what a day made and how many trades it had, and marks today', () => {
    h.calendar = read([day('2026-12-21', 250, 3), day('2026-12-22', -80.5, 1), day('2026-12-23', 0, 1)])
    const { container } = show()
    expect(words().slice(0, 3)).toEqual(['Mon 21+$250.003 trades', 'Tue 22-$80.501 trade', 'Wed 23$01 trade'])
    expect(cells()[0]).toHaveAccessibleName('Monday, December 21, +$250.00')
    expect(container.querySelectorAll('[class*="_today_"]')).toHaveLength(1)
    expect(container.querySelector('[class*="_today_"]').textContent).toMatch(/^Wed 23/)
  })

  it('from $1,000 no day says its cents', () => {
    h.calendar = read([day('2026-12-21', 1234.56, 3), day('2026-12-22', -80.5, 1)])
    show()
    expect(words().slice(0, 2)).toEqual(['Mon 21+$1,2353 trades', 'Tue 22-$811 trade'])
  })

  it('in a narrow column whole dollars, and short amounts in every day once one is too long for it', () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(60)
    h.calendar = read([day('2026-12-21', 980.4, 3), day('2026-12-22', -80.5, 1)])
    const { unmount } = show()
    expect(words().slice(0, 2)).toEqual(['Mon 21+$9803 trades', 'Tue 22-$811 trade'])
    unmount()
    h.calendar = read([day('2026-12-21', 11280.01, 3), day('2026-12-22', -1234.5, 1)])
    show()
    expect(words().slice(0, 2)).toEqual(['Mon 21+$11K3 trades', 'Tue 22\u2212$1.2K1 trade'])
  })

  it('on a phone a week with a weekend trade is a line a day, up to today; one without stays five columns', () => {
    vi.stubGlobal('matchMedia', (q) => ({ matches: /max-width:\s*640px/.test(q), media: q, addEventListener() {}, removeEventListener() {} }))
    h.calendar = read([day('2026-12-20', 40, 1), day('2026-12-21', -980.4, 3)])
    const { container, unmount } = show()
    expect(container.querySelectorAll('[data-lines]')).toHaveLength(1)
    expect(words()).toEqual(['Sun 20+$40.001 trade', 'Mon 21-$980.403 trades', 'Tue 22No trades', 'Wed 23No trades yet'])
    unmount()
    h.calendar = read([day('2026-12-21', -980.4, 3)])
    const five = show()
    expect(five.container.querySelectorAll('[data-lines]')).toHaveLength(0)
    expect(cells()).toHaveLength(5)
  })

  it('while the week is read no day says that nothing was traded', () => {
    h.calendar = read([], { isLoading: true })
    show()
    expect(words()).toEqual(['Mon 21—', 'Tue 22—', 'Wed 23—', 'Thu 24', 'Fri 25'])
    expect(screen.queryByText(/No trades/)).toBeNull()
  })

  it('a week that could not be read says so and asks again', () => {
    h.calendar = read([], { failed: true, error: new Error('boom') })
    show()
    expect(screen.getByText("Couldn't load this week.")).toBeInTheDocument()
    expect(screen.queryAllByTestId('week-cell')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(h.refresh).toHaveBeenCalledTimes(1)
  })

  it('a broker account is read on the basis the member chose, like the calendar and the day page', () => {
    h.account = { id: 'a1', name: 'IBKR', balanceSource: 'broker' }
    const { unmount } = show()
    expect(h.feed).toHaveBeenLastCalledWith(expect.objectContaining({ basis: 'account' }))
    unmount()
    h.prefs = { j2_calendar_pnl_basis: '"closed"' }
    show()
    expect(h.feed).toHaveBeenLastCalledWith(expect.objectContaining({ basis: 'closed' }))
  })

  it('on the account basis a day without a trade says how the account moved', () => {
    h.calendar = read([day('2026-12-21', 120, 0)], { basis: 'account' })
    show()
    expect(words().slice(0, 2)).toEqual(['Mon 21+$120.00', 'Tue 22—'])
  })

  it('in privacy mode the label says "hidden" and the amount carries the mask', () => {
    h.privacy = true
    h.calendar = read([day('2026-12-21', 250, 3)])
    show()
    expect(cells()[0]).toHaveAccessibleName('Monday, December 21, P&L hidden')
    expect(screen.getByText('+$250.00')).toHaveAttribute('data-private')
  })

  it('has its own heading on a page, and none on a board', () => {
    const { unmount } = show()
    expect(screen.getByRole('heading', { name: 'This week' })).toBeInTheDocument()
    unmount()
    show(true)
    expect(screen.queryByRole('heading')).toBeNull()
    expect(screen.getByRole('region', { name: 'This week' })).toBeInTheDocument()
  })
})
