import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useNavigate, useSearchParams } from 'react-router-dom'

// ── mocks (mock-prefixed so vi.mock hoisting can reference them) ──────────────
let mockAccountId = null
const mockSetAccount = vi.fn()
let mockAccounts = []
let mockAll = false

vi.mock('../../hooks/useJ2SelectedAccount', () => ({
  default: () => ({
    accountId: mockAccountId,
    account: null,
    accounts: mockAccounts,
    setAccount: mockSetAccount,
    isLoading: false,
    isAllAccounts: mockAll,
  }),
}))

// What was used on the trades of all accounts, by field; asked with null it answers nothing.
let mockUsed = {}
vi.mock('../../hooks/useUsedTags', () => ({ default: (field) => ({ data: field ? mockUsed[field] : undefined }) }))

let mockSettings = { setups: [], mistakeTags: [], emotionTags: [] }
vi.mock('../../hooks/useJ2Settings', () => ({
  default: () => ({ settings: mockSettings, isLoading: false }),
}))

let mockIsTouch = false
vi.mock('../../../../hooks/useBreakpoint', () => ({
  useIsTouch: () => mockIsTouch,
}))

import ScopeBar from './ScopeBar'

// A probe that renders the live querystring so tests can assert URL writes.
function QsProbe() {
  const [params] = useSearchParams()
  return <div data-testid="qs">{params.toString()}</div>
}

function renderBar(props = {}, { route = '/journal' } = {}) {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <ScopeBar surface="journal" {...props} />
      <QsProbe />
    </MemoryRouter>,
  )
}

// Emoji ranges (common blocks) — deliberately excludes basic punctuation/arrows
// so "·" and normal glyphs never false-positive.
const EMOJI_RE =
  /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{FE0F}]/u

beforeEach(() => {
  mockAccountId = null
  mockAll = false
  mockUsed = { setup: ['Flag', 'VCP'], mistake: ['late'], emotion: ['bored'] }
  mockSetAccount.mockClear()
  mockAccounts = [
    { id: 'acc1', name: 'Robinhood' },
    { id: 'acc2', name: 'Fidelity' },
  ]
  mockSettings = {
    setups: ['VCP', 'Breakout'],
    mistakeTags: ['fomo', 'chasing'],
    emotionTags: ['calm'],
  }
  mockIsTouch = false
})

describe('ScopeBar — facets (desktop)', () => {
  it("offers dates, side, symbol, setup and tag, and leaves the account to the Journal's own bar", () => {
    renderBar()
    expect(screen.queryByRole('button', { name: /Account/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Date range: All time' })).toBeInTheDocument()
    expect(screen.getByLabelText('Symbol starts-with filter')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Side: All sides' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Setup/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Tag/ })).toBeInTheDocument()
  })

  it('its choice buttons wear the member’s theme on every page that has it, with boards or without', () => {
    renderBar()
    for (const name of ['Date range: All time', 'Side: All sides']) expect(screen.getByRole('button', { name }).closest('[data-menus="theme"]')).not.toBeNull()
  })

  it('a list to tick stays open while two setups are ticked, says how many, and closes on Escape', () => {
    renderBar()
    fireEvent.click(screen.getByRole('button', { name: 'Setup' }))
    const list = screen.getByRole('group', { name: 'Setup' })
    // on <body>, so no edge of the page or of a card can cut it
    expect(list.parentElement).toBe(document.body)
    fireEvent.click(within(list).getByRole('checkbox', { name: 'VCP' }))
    expect(screen.getByRole('button', { name: 'Setup · VCP' })).toBeInTheDocument()
    fireEvent.click(within(list).getByRole('checkbox', { name: 'Breakout' }))
    expect(screen.getByRole('button', { name: 'Setup · 2' })).toBeInTheDocument()
    expect(within(list).getByRole('checkbox', { name: 'VCP' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByTestId('qs').textContent).toMatch(/sc_setup=VCP/)
    fireEvent.keyDown(list, { key: 'Escape' })
    expect(screen.queryByRole('group', { name: 'Setup' })).toBeNull()
  })

  it('an open list goes with its button when the page scrolls, and closes when the button is out of sight', () => {
    const { container } = renderBar()
    const btn = screen.getByRole('button', { name: 'Setup' })
    let at = 100
    btn.getBoundingClientRect = () => ({ left: 50, right: 120, top: at, bottom: at + 28 })
    fireEvent.click(btn)
    const list = screen.getByRole('group', { name: 'Setup' })
    expect(list.style.top).toBe('132px')
    fireEvent.scroll(list)
    expect(list.style.top).toBe('132px')
    at = 60; fireEvent.scroll(container)
    expect(list.style.top).toBe('92px')
    expect(within(list).getAllByRole('checkbox')[0]).toHaveFocus()
    at = -40; fireEvent.scroll(container)
    expect(screen.queryByRole('group', { name: 'Setup' })).toBeNull()
  })

  it('a list with nothing in it says what to do; a value that is on but gone from the settings can still be ticked off', () => {
    mockSettings = { setups: [], mistakeTags: [], emotionTags: [] }
    renderBar({}, { route: '/journal?sc_setup=Old&sc_v=1' })
    fireEvent.click(screen.getByRole('button', { name: 'Tag' }))
    expect(screen.getByRole('group', { name: 'Tag' })).toHaveTextContent('You have no tags yet. Add them in Account settings.')
    fireEvent.click(screen.getByRole('button', { name: 'Setup · Old' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Old' }))
    expect(screen.getByTestId('qs').textContent).not.toContain('sc_setup')
  })

  // The settings are one account's. Until 2027-01-01 a member with their setups on a second account was told that they had none.
  it('with all accounts it lists what was used on any of them; with one, that one\'s own', () => {
    const listed = (name) => { fireEvent.click(screen.getByRole('button', { name })); return within(screen.getByRole('group', { name })).getAllByRole('checkbox').map((c) => c.getAttribute('aria-label') || c.closest('label')?.textContent || c.textContent) }
    mockSettings = { setups: ['VCP'], mistakeTags: [], emotionTags: [] }
    const one = renderBar()
    expect(listed('Setup')).toHaveLength(1)
    one.unmount()
    mockAll = true
    renderBar()
    expect(listed('Setup')).toHaveLength(2)
    expect(listed('Tag')).toHaveLength(2)
  })

  it('tags stand there as words, and the address keeps the tag itself', () => {
    mockSettings = { setups: [], mistakeTags: ['fomo', 'early_exit'], emotionTags: ['calm'] }
    renderBar()
    fireEvent.click(screen.getByRole('button', { name: 'Tag' }))
    const list = screen.getByRole('group', { name: 'Tag' })
    expect(within(list).getAllByRole('checkbox')).toEqual(['FOMO', 'Early exit', 'Calm'].map((name) => within(list).getByRole('checkbox', { name })))
    fireEvent.click(within(list).getByRole('checkbox', { name: 'Early exit' }))
    expect(screen.getByRole('button', { name: 'Tag · Early exit' })).toBeInTheDocument()
    expect(screen.getByTestId('qs').textContent).toContain('sc_tag=early_exit')
  })

  it('the side menu sets one side, and All sides clears it, in one write each', async () => {
    renderBar()
    fireEvent.click(screen.getByRole('button', { name: 'Side: All sides' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Short' }))
    expect(screen.getByTestId('qs').textContent).toContain('sc_side=Short')
    fireEvent.click(screen.getByRole('button', { name: 'Side: Short' }))
    fireEvent.click(await screen.findByRole('option', { name: 'All sides' }))
    expect(screen.getByTestId('qs').textContent).not.toContain('sc_side')
  })

  it('typing a symbol writes sc_sym to the URL', async () => {
    const user = userEvent.setup()
    renderBar()
    await user.type(screen.getByLabelText('Symbol starts-with filter'), 'N')
    expect(screen.getByTestId('qs').textContent).toContain('sc_sym=N')
  })
})

describe('ScopeBar — date facet muting (Calendar)', () => {
  it('the calendar sets its own dates: no range is offered there at all', () => {
    renderBar({ dateApplies: false })
    expect(screen.queryByRole('button', { name: /^Date range/ })).toBeNull()
    expect(screen.queryByLabelText('From date')).toBeNull()
  })

  it('a preset sets both dates at once; Custom dates opens the two date boxes; a range no preset makes reads Custom', async () => {
    const { unmount } = renderBar()
    expect(screen.queryByLabelText('From date')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Date range: All time' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Year to date' }))
    const qs = screen.getByTestId('qs').textContent
    expect(qs).toContain('sc_from=')
    expect(qs).toContain('sc_to=')
    expect(screen.getByRole('button', { name: 'Date range: Year to date' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Date range: Year to date' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Custom dates' }))
    expect(screen.getByLabelText('From date')).not.toBeDisabled()
    unmount()
    renderBar({}, { route: '/journal?sc_from=2020-01-02&sc_to=2020-02-03&sc_v=1' })
    expect(screen.getByRole('button', { name: 'Date range: Custom dates' })).toBeInTheDocument()
    expect(screen.getByLabelText('From date').value).toBe('2020-01-02')
  })
})

describe('ScopeBar — the ranges are the boards\' (lib/rangeDays.js)', () => {
  const pick = async (from, to) => {
    fireEvent.click(screen.getByRole('button', { name: `Date range: ${from}` }))
    fireEvent.click(await screen.findByRole('option', { name: to }))
  }
  const days = () => { const q = new URLSearchParams(screen.getByTestId('qs').textContent); return [q.get('sc_from'), q.get('sc_to')] }
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }) })
  afterEach(() => { vi.useRealTimers() })

  it('"Last 90 days" is one of them, in New York days: at 9 pm there it is not tomorrow yet', async () => {
    vi.setSystemTime(new Date('2027-01-01T02:00:00Z'))
    renderBar()
    await pick('All time', 'Last 90 days')
    expect(days()).toEqual(['2026-10-03', '2026-12-31'])
    await pick('Last 90 days', 'Today')
    expect(days()).toEqual(['2026-12-31', '2026-12-31'])
    await pick('Today', 'All time')
    expect(days()).toEqual([null, null])
  })
  it('on a page that was opened from a board the symbol stays the whole one when other dates are chosen', async () => {
    vi.setSystemTime(new Date('2026-12-31T15:00:00Z'))
    renderBar({}, { route: '/journal?sc_sym=NVDA&sc_exact=1&sc_v=1' })
    await pick('All time', 'Year to date')
    expect(screen.getByTestId('qs').textContent).toBe('sc_from=2026-01-01&sc_to=2026-12-31&sc_sym=NVDA&sc_exact=1&sc_v=1')
  })
  it('the range that was chosen keeps its name on a day when another one says the same', async () => {
    vi.setSystemTime(new Date('2027-01-01T15:00:00Z'))
    renderBar()
    await pick('All time', 'Year to date')
    expect(days()).toEqual(['2027-01-01', '2027-01-01'])
    expect(screen.getByRole('button', { name: 'Date range: Year to date' })).toBeInTheDocument()
  })
})

describe('ScopeBar — what the page says before its filters', () => {
  it('the page\'s name and count stand on the same line', () => {
    renderBar({ lead: <h2>Insights</h2> })
    const bar = screen.getByRole('region', { name: 'Filters' })
    expect(within(bar).getByRole('heading', { name: 'Insights' })).toBeInTheDocument()
    expect(within(bar).getByRole('button', { name: 'Side: All sides' })).toBeInTheDocument()
  })
})

describe('ScopeBar — while a filter is on (the account is not one)', () => {
  it('a filter facet (setup) shows Clear + "N of M trades"', () => {
    renderBar({ resultCount: 5, totalCount: 20 }, { route: '/journal?sc_setup=VCP&sc_v=1' })
    expect(screen.getByRole('button', { name: /Clear/ })).toBeInTheDocument()
    expect(screen.getByText('5 of 20 trades')).toBeInTheDocument()
  })

  it('a mere account selection does NOT bring Clear or "N of M"', () => {
    mockAccountId = 'acc1'
    renderBar({ resultCount: 5, totalCount: 20 }, { route: '/journal' })
    expect(screen.queryByRole('button', { name: /Clear/ })).not.toBeInTheDocument()
    expect(screen.queryByText(/of 20 trades/)).not.toBeInTheDocument()
  })

  it('"N of M" only shows when resultCount + totalCount are provided', () => {
    renderBar({}, { route: '/journal?sc_setup=VCP&sc_v=1' })
    // active (Clear present) but no counts passed → no "trades" line
    expect(screen.getByRole('button', { name: /Clear/ })).toBeInTheDocument()
    expect(screen.queryByText(/trades/)).not.toBeInTheDocument()
  })

  it('Clear wipes the scope facets from the URL (clearScope)', async () => {
    const user = userEvent.setup()
    renderBar({ resultCount: 5, totalCount: 20 }, { route: '/journal?sc_setup=VCP&sc_v=1' })
    expect(screen.getByTestId('qs').textContent).toContain('sc_setup=VCP')

    await user.click(screen.getByRole('button', { name: /Clear/ }))

    expect(screen.getByTestId('qs').textContent).not.toContain('sc_setup')
    expect(screen.queryByRole('button', { name: /Clear/ })).not.toBeInTheDocument()
  })
})

describe('ScopeBar — touch (a sheet)', () => {
  it('one Filters button opens a sheet with the same filters, and says how many are on', async () => {
    mockIsTouch = true
    const user = userEvent.setup()
    renderBar({}, { route: '/journal?sc_side=Long&sc_setup=VCP&sc_v=1' })
    expect(screen.queryByLabelText('Symbol starts-with filter')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Filters · 2' }))

    const sheet = screen.getByRole('dialog', { name: 'Filters' })
    expect(within(sheet).getByLabelText('Symbol starts-with filter')).toBeInTheDocument()
    expect(within(sheet).getByRole('button', { name: 'Dates: All time' })).toBeInTheDocument()
    expect(within(sheet).getByRole('button', { name: 'Side: Long' })).toBeInTheDocument()
    expect(within(sheet).getByRole('checkbox', { name: 'VCP' })).toHaveAttribute('aria-checked', 'true')
    expect(within(sheet).getByRole('checkbox', { name: 'FOMO' })).toHaveAttribute('aria-checked', 'false')
    expect(within(sheet).queryByText('Account')).toBeNull()
    await user.click(within(sheet).getByRole('button', { name: 'Clear filters' }))
    expect(screen.getByTestId('qs').textContent).toBe('')
  })

  it('the button names the dates when they are not all time, and counts the other filters', () => {
    mockIsTouch = true
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T15:00:00Z') })
    try {
      const says = (query, props = {}) => {
        const { unmount } = renderBar(props, { route: `/journal${query}` })
        const button = screen.getByRole('button', { name: /^Filters/ })
        const text = button.textContent
        unmount()
        return text
      }
      expect(says('')).toBe('Filters')
      expect(says('?sc_from=2026-10-03&sc_to=2026-12-31&sc_v=1')).toBe('Last 90 days')
      expect(says('?sc_from=2026-10-03&sc_to=2026-12-31&sc_side=Long&sc_setup=VCP&sc_v=1')).toBe('Last 90 days · 2')
      expect(says('?sc_from=2020-01-02&sc_v=1')).toBe('Custom dates')
      // a calendar sets its own dates, so none are named there
      expect(says('?sc_from=2026-10-03&sc_to=2026-12-31&sc_side=Long&sc_v=1', { dateApplies: false })).toBe('Filters · 1')
    } finally { vi.useRealTimers() }
  })
})

describe('ScopeBar — shared-link account hydration', () => {
  it('mounting with ?sc_acct=acc2 while live account is acc1 calls setAccount once', () => {
    mockAccountId = 'acc1'
    renderBar({}, { route: '/journal?sc_acct=acc2&sc_v=1' })
    expect(mockSetAccount).toHaveBeenCalledTimes(1)
    expect(mockSetAccount).toHaveBeenCalledWith('acc2')
  })

  it('does NOT re-hydrate when sc_acct already matches the live account', () => {
    mockAccountId = 'acc2'
    renderBar({}, { route: '/journal?sc_acct=acc2&sc_v=1' })
    expect(mockSetAccount).not.toHaveBeenCalled()
  })

  const address = () => Object.fromEntries(new URLSearchParams(screen.getByTestId('qs').textContent))

  it("an account that is not the member's is not chosen, and leaves the address", () => {
    mockAccountId = 'acc1'
    renderBar({}, { route: '/journal?sc_acct=of-another-member&sc_side=Long&sc_v=1' })
    expect(mockSetAccount).not.toHaveBeenCalled()
    expect(address()).toEqual({ sc_acct: 'acc1', sc_side: 'Long', sc_v: '1' })
  })

  it("another account chosen in the Journal's bar goes into the address, so a reload does not bring the first one back", () => {
    mockAccountId = 'acc1'
    const page = () => <MemoryRouter initialEntries={['/journal?ins=edge&sc_acct=acc1&sc_side=Long&sc_v=1']}><ScopeBar surface="journal" /><QsProbe /></MemoryRouter>
    const { rerender } = render(page())
    mockAccountId = 'acc2'
    rerender(page())
    expect(address()).toEqual({ ins: 'edge', sc_acct: 'acc2', sc_side: 'Long', sc_v: '1' })
    mockAccountId = null
    rerender(page())
    expect(address(), 'all accounts').toEqual({ ins: 'edge', sc_side: 'Long', sc_v: '1' })
    mockAccountId = 'acc1'
    rerender(page())
    expect(address(), 'an address without an account gets none').toEqual({ ins: 'edge', sc_side: 'Long', sc_v: '1' })
    expect(mockSetAccount).not.toHaveBeenCalled()
  })

  it('Back to a page that was left with another account keeps the one chosen since', () => {
    mockAccountId = 'acc2'
    const Back = () => { const go = useNavigate(); return <button type="button" onClick={() => go(-1)}>Back</button> }
    render(
      <MemoryRouter initialEntries={['/start', '/journal?sc_acct=acc1&sc_side=Long&sc_v=1', '/other']} initialIndex={2}>
        <Back /><Routes><Route path="/journal" element={<ScopeBar surface="journal" />} /><Route path="*" element={null} /></Routes><QsProbe />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByRole('region', { name: 'Filters' })).toBeInTheDocument()
    expect(mockSetAccount).not.toHaveBeenCalled()
    expect(address()).toEqual({ sc_acct: 'acc2', sc_side: 'Long', sc_v: '1' })
  })
})

describe('ScopeBar — filtered export (A11)', () => {
  it('desktop: Export CSV downloads the scoped, server-authoritative URL', async () => {
    const user = userEvent.setup()
    let href = null
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function () {
        href = this.href
      })
    renderBar({}, { route: '/journal?sc_setup=VCP&sc_v=1' })

    await user.click(screen.getByRole('button', { name: 'Export these trades' }))
    await user.click(screen.getByRole('menuitem', { name: 'Export as CSV' }))

    expect(href).toContain('/api/j2/trades/export')
    expect(href).toContain('format=csv')
    // The active scope rides along (export == what's on screen).
    expect(href).toContain('setups=VCP')
    clickSpy.mockRestore()
  })

  it('desktop: export URL EXCLUDES pagination (limit/offset) — full match set, not one page', async () => {
    const user = userEvent.setup()
    let href = null
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function () {
        href = this.href
      })
    renderBar({}, { route: '/journal?sc_setup=VCP&sc_v=1' })

    await user.click(screen.getByRole('button', { name: 'Export these trades' }))
    await user.click(screen.getByRole('menuitem', { name: 'Export as CSV' }))

    // The codec ALWAYS emits limit=50&offset=0 (correct for the trades TABLE),
    // but the export is the FULL filtered set — those must NOT ride the download
    // URL or the backend truncates it to one page (B5 pagination leak).
    expect(href).not.toContain('limit')
    expect(href).not.toContain('offset')
    // …the real facets + format still do.
    expect(href).toContain('format=csv')
    expect(href).toContain('setups=VCP')
    clickSpy.mockRestore()
  })

  it('desktop: Export JSON downloads with format=json + the scope', async () => {
    const user = userEvent.setup()
    let href = null
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function () {
        href = this.href
      })
    renderBar({}, { route: '/journal?sc_setup=VCP&sc_v=1' })

    await user.click(screen.getByRole('button', { name: 'Export these trades' }))
    await user.click(screen.getByRole('menuitem', { name: 'Export as JSON' }))

    expect(href).toContain('format=json')
    expect(href).toContain('setups=VCP')
    clickSpy.mockRestore()
  })

  it('touch: the export menu stands beside the Filters button', async () => {
    mockIsTouch = true
    const user = userEvent.setup()
    renderBar()
    await user.click(screen.getByRole('button', { name: 'Export these trades' }))
    expect(screen.getByRole('menuitem', { name: 'Export as CSV' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Export as JSON' })).toBeInTheDocument()
  })
})

describe('ScopeBar — no emoji', () => {
  it('renders no emoji characters (icons are UIcon SVGs)', () => {
    const { container } = renderBar(
      { resultCount: 5, totalCount: 20 },
      { route: '/journal?sc_setup=VCP&sc_v=1' },
    )
    expect(container.textContent).not.toMatch(EMOJI_RE)
  })
})
