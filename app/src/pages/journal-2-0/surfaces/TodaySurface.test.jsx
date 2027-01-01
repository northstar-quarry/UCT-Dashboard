/**
 * TodaySurface (B1) — state-routing tests.
 *
 * The Today surface is the flagship `/journal` landing. It routes to ONE of a
 * small set of experiences keyed on `useTodayState()`:
 *   - zeroData  → the guided checklist (fresh account)
 *   - allAccounts → the overview lead + "pick an account" affordance
 *   - concrete account → the SESSION lead (premarket readiness / market hero /
 *     post-close EOD recap), with a manual-account fallback for the market lead
 *   - active scope → a muted "not applied on Today" note (always, when scoped)
 *
 * These tests exercise the STATE ROUTING, not the heavy leaf components — the
 * broker hero + EOD recap + holdings list are stubbed so a session flip lands on
 * the right module deterministically.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

// Spies shared with the hoisted module mocks below.
const { mutateSpy, navigateSpy, capturedPositionOnSaveRef } = vi.hoisted(() => ({
  mutateSpy: vi.fn(),
  navigateSpy: vi.fn(),
  // P0-18 fix: exposes the real onSave TodaySurface hands to AddPositionModal,
  // so a test can invoke it directly and inspect what it resolves to -- the
  // stub button's onClick discards the return value, same as the pre-fix bug.
  capturedPositionOnSaveRef: { current: null },
}))

// ── controllable hook state ──────────────────────────────────────────────────
let market = { isOpen: false, isPremarket: false, isExtended: false }
let account = { id: 'a1', name: 'Default', balanceSource: 'broker' }
let accountId = 'a1'
let positions = []
let optionStrategies = []
let comparison = [{ id: 'a1', tradeCount: 12 }]
let overview = {
  today: { date: '2026-07-10', trade_count: 3, net_pnl_dollar: 250, has_eod_recap: false },
  regime: 'Uptrend',
  week_to_date: { trade_count: 8, net_pnl_dollar: 900 },
  this_weeks_focus: 'Cut losers faster',
}
let recaps = []
const generateSpy = vi.fn()
let disciplineState = null
let scopeActive = false
// Controls the isLoading flag of the three fetches behind useTodayState's
// zeroData signal — flip true to exercise the cold-cache loading gate (I1).
let loading = false
// Lane E2: which of the three reads FAILED with nothing to show ('positions' | 'options' | 'comparison').
let failedReads = new Set()
const retrySpies = { positions: vi.fn(), options: vi.fn(), comparison: vi.fn() }
const failedErr = (k) => (failedReads.has(k) ? new Error('500') : null)
// P0 First-Insight: controls whether the First Edge Report leads. Default OFF so
// the existing routing tests are unaffected (the trigger's own gating logic is
// unit-tested in useFirstReport / FirstEdgeReport tests).
let firstReportShow = false

vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => market }))
vi.mock('../hooks/useJ2SelectedAccount', () => ({
  default: () => ({ accountId, account, accounts: [account], setAccount: vi.fn(), isLoading: false }),
}))
vi.mock('../hooks/useJ2Positions', () => ({
  default: () => ({ positions, isLoading: loading, error: failedErr('positions'), failed: failedReads.has('positions'), refresh: retrySpies.positions }),
}))
vi.mock('../hooks/useJ2OptionStrategies', () => ({
  default: () => ({ strategies: optionStrategies, isLoading: loading, error: failedErr('options'), failed: failedReads.has('options'), refresh: retrySpies.options }),
}))
vi.mock('../hooks/useJ2AccountComparison', () => ({
  default: () => ({ accounts: comparison, isLoading: loading, error: failedErr('comparison'), failed: failedReads.has('comparison'), refresh: retrySpies.comparison }),
}))
vi.mock('../hooks/useCompassOverview', () => ({
  default: () => ({ overview, isLoading: false, error: null, refresh: vi.fn() }),
}))
vi.mock('../hooks/useScope', () => ({
  default: () => ({ isActive: true, scope: scopeActive ? { acct: 'acc1', symbol: 'NVDA', sides: [], setups: [], tags: [] } : { acct: 'acc1', sides: [], setups: [], tags: [] }, activeCount: 1 }),
}))
vi.mock('../hooks/useJ2EODRecaps', () => ({
  default: () => ({ recaps, isLoading: false, error: null, generate: generateSpy, refresh: vi.fn() }),
}))
vi.mock('../hooks/useJ2DisciplineState', () => ({
  default: () => ({ state: disciplineState, isLoading: false, error: null, refresh: vi.fn() }),
}))
// P0 First-Insight trigger — controllable per test (default OFF).
vi.mock('../hooks/useFirstReport', () => ({
  default: () => ({ show: firstReportShow, dismiss: vi.fn() }),
}))
// The report self-fetches analytics; stub it so these routing tests stay about
// the lead-module state machine (its stats + composition are tested separately).
vi.mock('../components/onboarding/FirstEdgeReport', () => ({
  default: ({ onDismiss }) => (
    <div data-testid="first-edge-report">
      <button type="button" onClick={onDismiss}>Continue to Today</button>
    </div>
  ),
}))
vi.mock('../../../hooks/useRealtimePrices', () => ({
  default: () => ({ prices: {}, isStreaming: false, isLoading: false, staleSymbols: [] }),
}))

// heavy leaf children → stubs so tests are about routing, not the components
vi.mock('../components/BrokerAccountHero', () => ({
  default: ({ options, optionMarketValue }) => <div data-testid="broker-hero" data-options={optionMarketValue} data-held={options?.map((s) => s.id).join()} />,
}))
vi.mock('../components/EODRecap', () => ({
  default: () => <div data-testid="eod-recap" />,
}))
vi.mock('../components/HoldingsList', () => ({
  default: () => <div data-testid="holdings-list" />,
}))
// B2 CoachStrip is its own tested unit — stub it here so these routing tests
// stay about the lead-module state machine, not the coach-strip union sources.
vi.mock('../components/CoachStrip', () => ({
  default: () => <div data-testid="coach-strip-stub" />,
}))

// B3 secondary modules: the week strip + goals are their own units (WeekStrip
// has its own file; GoalProgress is pre-existing) — stub them so these tests
// assert TodaySurface's MOUNTING/GATING, not their internals. Quick actions are
// exercised for real (navigation + the log-trade shortcut).
vi.mock('./today/TodayWeekStrip', () => ({
  default: () => <div data-testid="today-week-strip" />,
}))
vi.mock('../components/accounts/GoalProgress', () => ({
  default: ({ account }) => <div data-testid="goal-progress">{account?.name}</div>,
}))

// Add-flow modals → stubs that expose a save button invoking `onSave`, so the
// B1 first-trade revalidation path is testable without the heavy real modals.
vi.mock('../components/AddTradeModal', () => ({
  default: ({ onSave }) => (
    <button type="button" data-testid="stub-save-trade" onClick={() => onSave({ symbol: 'NVDA', side: 'long' })}>
      save trade
    </button>
  ),
}))
vi.mock('../components/AddPositionModal', () => ({
  default: ({ onSave }) => {
    capturedPositionOnSaveRef.current = onSave
    return (
      <button type="button" data-testid="stub-save-position" onClick={() => onSave({ symbol: 'NVDA', side: 'long' })}>
        save position
      </button>
    )
  },
}))

// Spy on the SWR global mutate (the B1 revalidation) + on router navigation
// (the quick-action shortcuts). Both keep the rest of each module real.
vi.mock('swr', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, useSWRConfig: () => ({ mutate: mutateSpy }) }
})
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, useNavigate: () => navigateSpy }
})

import TodaySurface from './TodaySurface'

function renderToday() {
  return render(
    <MemoryRouter>
      <TodaySurface />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  mutateSpy.mockClear()
  navigateSpy.mockClear()
  // Benign fetch stub — the B1 onSave posts a trade; the surface's other reads
  // are all mocked at the hook level.
  global.fetch = vi.fn(() =>
    Promise.resolve({ ok: true, json: () => Promise.resolve({ id: 't1', symbol: 'NVDA' }) }),
  )
  market = { isOpen: false, isPremarket: false, isExtended: false }
  account = { id: 'a1', name: 'Default', balanceSource: 'broker' }
  accountId = 'a1'
  positions = [{ id: 'p1', symbol: 'NVDA', shares: 10, entryPrice: 100 }]
  optionStrategies = []
  comparison = [{ id: 'a1', tradeCount: 12 }]
  overview = {
    today: { date: '2026-07-10', trade_count: 3, net_pnl_dollar: 250, has_eod_recap: false },
    regime: 'Uptrend',
    week_to_date: { trade_count: 8, net_pnl_dollar: 900 },
    this_weeks_focus: 'Cut losers faster',
  }
  recaps = []
  disciplineState = null
  scopeActive = false
  loading = false
  firstReportShow = false
  failedReads = new Set()
  Object.values(retrySpies).forEach((f) => f.mockClear())
})

describe('TodaySurface — session leads (concrete account with data)', () => {
  it('premarket → the readiness lead renders (not the hero)', () => {
    market = { isOpen: false, isPremarket: true, isExtended: false }
    renderToday()
    expect(screen.getByTestId('today-premarket')).toBeInTheDocument()
    expect(screen.queryByTestId('broker-hero')).not.toBeInTheDocument()
  })

  it('market (broker account) → the BrokerAccountHero lead renders', () => {
    market = { isOpen: true, isPremarket: false, isExtended: false }
    renderToday()
    expect(screen.getByTestId('broker-hero')).toBeInTheDocument()
    expect(screen.queryByTestId('today-premarket')).not.toBeInTheDocument()
  })

  // The move after the close is said in percent of what the account was worth then. An option moved there from another broker is no part of it.
  it('market (broker account) → the hero hears only of the options that this broker sent', () => {
    market = { isOpen: true, isPremarket: false, isExtended: false }
    optionStrategies = [{ id: 'o1', source: 'broker', brokerCurrentValue: 300 }, { id: 'o2', source: 'moved', brokerCurrentValue: 5000 }]
    renderToday()
    expect(screen.getByTestId('broker-hero')).toHaveAttribute('data-options', '300')
    expect(screen.getByTestId('broker-hero')).toHaveAttribute('data-held', 'o1,o2')      // its line of the day sorts them out itself
  })

  it('post-close → the EOD recap lead renders with a Generate CTA when no recap', () => {
    market = { isOpen: false, isPremarket: false, isExtended: false }
    recaps = []
    renderToday()
    expect(screen.getByTestId('today-postclose')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /generate today.s recap/i })).toBeInTheDocument()
  })

  it('post-close → a recap that was not written says why, in words', async () => {
    market = { isOpen: false, isPremarket: false, isExtended: true }
    const ask = async (answer) => {
      generateSpy.mockReset().mockImplementation(answer)
      const { unmount } = renderToday()
      fireEvent.click(screen.getByRole('button', { name: /generate today.s recap/i }))
      const lead = within(screen.getByTestId('today-postclose'))
      const line = await waitFor(() => lead.queryByRole('alert') || lead.getByRole('status'))
      const out = [line.getAttribute('role'), line.textContent]
      unmount()
      return out
    }
    const failed = (status) => async () => { throw Object.assign(new Error('Compass is disabled for this account'), { status }) }
    expect(await ask(async () => ({ skipped: true, reason: 'no_activity' }))).toEqual(['status', 'There is nothing to recap: you closed no trade today and hold no position.'])
    expect(await ask(failed(403))).toEqual(['alert', 'Compass is turned off for this account. Turn it on in Account settings.'])
    expect(await ask(failed(429))).toEqual(['alert', 'You have used today’s recaps. There are more after midnight, New York time.'])
    expect(await ask(failed(503))).toEqual(['alert', 'Couldn’t write today’s recap. Try again.'])
  })

  it('post-close → the way to the notes is the page of that day', () => {
    market = { isOpen: false, isPremarket: false, isExtended: true }
    renderToday()
    expect(screen.getByRole('link', { name: 'Write today’s notes' })).toHaveAttribute('href', '/journal-2-0/calendar/2026-07-10')
  })

  it('post-close → the recap renders when one exists for today', () => {
    market = { isOpen: false, isPremarket: false, isExtended: false }
    recaps = [{ id: 'r1', day: '2026-07-10', body: 'Solid day.' }]
    renderToday()
    expect(screen.getByTestId('eod-recap')).toBeInTheDocument()
  })
})

describe('TodaySurface — zero-data / no-sync / all-accounts variants', () => {
  it('zeroData (0 positions + 0 options + 0 trades) → the guided checklist, NOT the hero', () => {
    market = { isOpen: true, isPremarket: false, isExtended: false }
    positions = []
    optionStrategies = []
    comparison = [{ id: 'a1', tradeCount: 0 }]
    renderToday()
    expect(screen.getByTestId('today-zero-data')).toBeInTheDocument()
    expect(screen.getByText(/import csv/i)).toBeInTheDocument()
    expect(screen.queryByTestId('broker-hero')).not.toBeInTheDocument()
  })

  it('no-sync manual account (market session) → manual day-P&L fallback, not the broker hero', () => {
    market = { isOpen: true, isPremarket: false, isExtended: false }
    account = { id: 'a1', name: 'Manual', balanceSource: 'manual' }
    renderToday()
    expect(screen.getByTestId('today-no-sync')).toBeInTheDocument()
    expect(screen.queryByTestId('broker-hero')).not.toBeInTheDocument()
  })

  it('all-accounts (accountId null) → the overview lead + "select an account" affordance', () => {
    accountId = null
    account = null
    market = { isOpen: true, isPremarket: false, isExtended: false }
    renderToday()
    expect(screen.getByTestId('today-all-accounts')).toBeInTheDocument()
    expect(screen.getByText(/select a single account/i)).toBeInTheDocument()
    expect(screen.queryByTestId('broker-hero')).not.toBeInTheDocument()
  })
})

describe('TodaySurface — scope note', () => {
  it('says the filters are not applied here when a filter (a symbol) narrows the other pages', () => {
    scopeActive = true
    renderToday()
    expect(screen.getByText(/today always shows everything/i)).toBeInTheDocument()
  })

  it('says nothing when only an account is chosen: an account is not a filter', () => {
    scopeActive = false
    renderToday()
    expect(screen.queryByText(/today always shows everything/i)).not.toBeInTheDocument()
  })
})

describe('TodaySurface — B3 secondary modules (week strip / goals / quick actions)', () => {
  it('mounts the week strip + goals + quick actions for a concrete account', () => {
    // default beforeEach: concrete broker account, has data → not zero-data
    renderToday()
    expect(screen.getByTestId('today-week-strip')).toBeInTheDocument()
    expect(screen.getByTestId('goal-progress')).toBeInTheDocument()
    expect(screen.getByTestId('goal-progress')).toHaveTextContent('Default')
    expect(screen.getByTestId('qa-log-trade')).toBeInTheDocument()
    expect(screen.getByTestId('qa-open-journal')).toBeInTheDocument()
    expect(screen.getByTestId('qa-review-trade')).toBeInTheDocument()
  })

  it('hides GoalProgress on All-Accounts (needs a concrete account) but keeps the strip', () => {
    accountId = null
    account = null
    market = { isOpen: true, isPremarket: false, isExtended: false }
    renderToday()
    expect(screen.queryByTestId('goal-progress')).not.toBeInTheDocument()
    // the all-accounts lead already carries the "pick an account" affordance
    expect(screen.getByText(/select a single account/i)).toBeInTheDocument()
    // the week strip + quick actions still render (aggregate view)
    expect(screen.getByTestId('today-week-strip')).toBeInTheDocument()
    expect(screen.getByTestId('qa-log-trade')).toBeInTheDocument()
  })

  it('suppresses ALL secondary modules on the zero-data experience', () => {
    market = { isOpen: true, isPremarket: false, isExtended: false }
    positions = []
    optionStrategies = []
    comparison = [{ id: 'a1', tradeCount: 0 }]
    renderToday()
    expect(screen.getByTestId('today-zero-data')).toBeInTheDocument()
    expect(screen.queryByTestId('today-week-strip')).not.toBeInTheDocument()
    expect(screen.queryByTestId('goal-progress')).not.toBeInTheDocument()
    expect(screen.queryByTestId('qa-log-trade')).not.toBeInTheDocument()
  })

  it('quick action "Open Notebook" navigates to /journal/notebook', () => {
    renderToday()
    fireEvent.click(screen.getByTestId('qa-open-journal'))
    expect(navigateSpy).toHaveBeenCalledWith('/journal/notebook')
  })

  // Follow-up B, item 1a: the two day pages are one press apart. "Daily brief" sits right after "Open Notebook".
  it('quick action "Daily brief" navigates to the Notebook\'s Daily brief, placed after "Open Notebook"', () => {
    renderToday()
    const row = screen.getByRole('region', { name: 'Quick actions' })
    const labels = [...row.querySelectorAll('button')].map((b) => b.textContent)
    expect(labels).toEqual(['Log trade', 'Open Notebook', 'Daily brief', 'Review a trade'])
    fireEvent.click(screen.getByTestId('qa-daily-brief'))
    expect(navigateSpy).toHaveBeenCalledWith('/journal/notebook?view=today')
  })

  it('quick action "Review a trade" navigates to the closed-trades segment', () => {
    renderToday()
    fireEvent.click(screen.getByTestId('qa-review-trade'))
    expect(navigateSpy).toHaveBeenCalledWith('/journal/trades?seg=closed')
  })

  it('quick action "Log trade" opens the add flow', () => {
    renderToday()
    expect(screen.queryByTestId('stub-save-trade')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('qa-log-trade'))
    expect(screen.getByTestId('stub-save-trade')).toBeInTheDocument()
  })
})

describe('TodaySurface — B1 first-trade revalidation fix', () => {
  it('mutates the comparison + overview SWR keys after AddTradeModal onSave', async () => {
    renderToday()
    // open the add flow, then invoke the modal's onSave via the stub
    fireEvent.click(screen.getByTestId('qa-log-trade'))
    fireEvent.click(screen.getByTestId('stub-save-trade'))

    await waitFor(() => expect(mutateSpy).toHaveBeenCalled())
    const predicates = mutateSpy.mock.calls.map((c) => c[0]).filter((f) => typeof f === 'function')
    // the comparison key (zero-data signal) is revalidated
    expect(predicates.some((f) => f('/api/j2/accounts/comparison'))).toBe(true)
    // the coach overview key (lead + coach strip source) is revalidated
    expect(predicates.some((f) => f('/api/j2/accounts/a1/coach/overview'))).toBe(true)
    // so is every other view made from trades (lib/invalidateJournal.js), and never the note being typed in
    expect(predicates.some((f) => f(['/api/j2/analytics/board', '[]']))).toBe(true)
    expect(predicates.some((f) => f('/api/j2/notes'))).toBe(false)
  })

  it('mutates the comparison + overview SWR keys after AddPositionModal onSave', async () => {
    // A manual account in the market session lands on the no-sync lead, which
    // exposes a "Log a position" quick-entry → the AddPositionModal path.
    market = { isOpen: true, isPremarket: false, isExtended: false }
    account = { id: 'a1', name: 'Manual', balanceSource: 'manual' }
    renderToday()
    fireEvent.click(screen.getByRole('button', { name: /log a position/i }))
    fireEvent.click(screen.getByTestId('stub-save-position'))

    await waitFor(() => expect(mutateSpy).toHaveBeenCalled())
    const predicates = mutateSpy.mock.calls.map((c) => c[0]).filter((f) => typeof f === 'function')
    expect(predicates.some((f) => f('/api/j2/accounts/comparison'))).toBe(true)
    expect(predicates.some((f) => f('/api/j2/accounts/a1/coach/overview'))).toBe(true)
  })
})

describe('TodaySurface — AddPositionModal onSave (P0-18 fix)', () => {
  it('returns the created position -- AddPositionModal.handleSave needs created.id to attach a thesis link', async () => {
    market = { isOpen: true, isPremarket: false, isExtended: false }
    account = { id: 'a1', name: 'Manual', balanceSource: 'manual' }
    renderToday()
    fireEvent.click(screen.getByRole('button', { name: /log a position/i }))
    await waitFor(() => expect(capturedPositionOnSaveRef.current).not.toBeNull())

    const created = await capturedPositionOnSaveRef.current({ symbol: 'NVDA', side: 'long' })

    expect(created).toEqual({ id: 't1', symbol: 'NVDA' })
  })

  it('does not close the modal itself -- AddPositionModal owns when to close so its own retry-on-link-failure footer can stay visible', async () => {
    market = { isOpen: true, isPremarket: false, isExtended: false }
    account = { id: 'a1', name: 'Manual', balanceSource: 'manual' }
    renderToday()
    fireEvent.click(screen.getByRole('button', { name: /log a position/i }))
    fireEvent.click(screen.getByTestId('stub-save-position'))

    await waitFor(() => expect(mutateSpy).toHaveBeenCalled())
    // Pre-fix, onSave called closeModal() itself, unmounting the modal the
    // instant the position write resolved -- before AddPositionModal's own
    // handleSave could even attempt the thesis-link POST.
    expect(screen.getByTestId('stub-save-position')).toBeInTheDocument()
  })
})

describe('TodaySurface — I1 cold-cache loading gate', () => {
  it('shows a skeleton (NOT the zeroData checklist) while the fetches are loading', () => {
    // Cold SWR cache: hooks report loading AND default to empty — the pre-fix
    // bug would compute zeroData=true here and flash the fresh-account checklist
    // to an established broker user. The loading gate must win.
    loading = true
    positions = []
    optionStrategies = []
    comparison = []
    market = { isOpen: true, isPremarket: false, isExtended: false }
    renderToday()
    expect(screen.getByTestId('today-loading')).toBeInTheDocument()
    expect(screen.queryByTestId('today-zero-data')).not.toBeInTheDocument()
    // and no lead / secondary modules leak through during the skeleton
    expect(screen.queryByTestId('broker-hero')).not.toBeInTheDocument()
    expect(screen.queryByTestId('today-week-strip')).not.toBeInTheDocument()
  })

  it('once settled with data, renders the real lead (no skeleton)', () => {
    loading = false
    market = { isOpen: true, isPremarket: false, isExtended: false }
    // default beforeEach data: concrete broker account with positions + trades
    renderToday()
    expect(screen.queryByTestId('today-loading')).not.toBeInTheDocument()
    expect(screen.getByTestId('broker-hero')).toBeInTheDocument()
  })

  it('once settled with a genuinely empty account, DOES show the zeroData checklist', () => {
    loading = false
    market = { isOpen: true, isPremarket: false, isExtended: false }
    positions = []
    optionStrategies = []
    comparison = [{ id: 'a1', tradeCount: 0 }]
    renderToday()
    expect(screen.queryByTestId('today-loading')).not.toBeInTheDocument()
    expect(screen.getByTestId('today-zero-data')).toBeInTheDocument()
  })
})

describe('TodaySurface — First Edge Report lead (P0 First-Insight)', () => {
  it('leads with the First Edge Report when the trigger fires (suppresses the normal lead + modules)', () => {
    firstReportShow = true
    market = { isOpen: true, isPremarket: false, isExtended: false }
    // default beforeEach data: concrete broker account w/ positions + 12 trades →
    // would normally show the broker hero; the report must win.
    renderToday()
    expect(screen.getByTestId('first-edge-report')).toBeInTheDocument()
    expect(screen.queryByTestId('broker-hero')).not.toBeInTheDocument()
    expect(screen.queryByTestId('today-week-strip')).not.toBeInTheDocument()
    expect(screen.queryByTestId('goal-progress')).not.toBeInTheDocument()
  })

  it('does NOT show the report when the trigger is off (the normal lead renders)', () => {
    firstReportShow = false
    market = { isOpen: true, isPremarket: false, isExtended: false }
    renderToday()
    expect(screen.queryByTestId('first-edge-report')).not.toBeInTheDocument()
    expect(screen.getByTestId('broker-hero')).toBeInTheDocument()
  })
})

describe('TodaySurface — a trading lock before the open', () => {
  it('is left to the strip right under the lead: the lead does not say it a second time, and there is NO Override button', () => {
    market = { isOpen: false, isPremarket: true, isExtended: false }
    disciplineState = {
      locked: true,
      reasons: [{ type: 'daily_loss', message: 'Daily loss cap hit', unlockAt: null }],
    }
    renderToday()
    const lead = screen.getByTestId('today-premarket')
    expect(lead).not.toHaveTextContent(/daily loss cap hit|locked/i)
    // the strip (a stub here) comes right after it; what it says of a lock is in CoachStrip.test.jsx
    expect(lead.nextElementSibling).toBe(screen.getByTestId('coach-strip-stub'))
    expect(screen.queryByRole('button', { name: /override/i })).not.toBeInTheDocument()
  })

  it('says the day, what is carried into it and the way to its plan', () => {
    market = { isOpen: false, isPremarket: true, isExtended: false }
    disciplineState = null
    positions = [{ id: 'p1', symbol: 'NVDA' }, { id: 'p2', symbol: 'AMD' }]
    renderToday()
    const lead = screen.getByTestId('today-premarket')
    expect(lead).toHaveTextContent('You carry 2 positions into today. Check their stops.')
    expect(within(lead).getByRole('link', { name: 'Write today’s plan' }).getAttribute('href')).toMatch(/^\/journal-2-0\/calendar\/\d{4}-\d{2}-\d{2}$/)
  })

  // ⚰️ It counted shares only: "You carry no position into today", with an option trade open.
  it('counts an open option trade as something carried', () => {
    market = { isOpen: false, isPremarket: true, isExtended: false }
    disciplineState = null
    positions = []
    optionStrategies = [{ id: 's1', underlying: 'NVDA', status: 'open' }]
    renderToday()
    const lead = screen.getByTestId('today-premarket')
    expect(lead).toHaveTextContent('You carry 1 position into today. Check its stop.')
  })
})

// Top-tier audit round 2, Lane E2: a FAILED read leaves the same empty lists a fresh account has, and it routed to the
// onboarding checklist ("you have nothing") for a member with positions. It says what did not load, with Try again.
describe('TodaySurface — a failed read is said, never the fresh-account onboarding', () => {
  for (const [key, what] of [['positions', 'your open positions'], ['options', 'your open options'], ['comparison', 'your trade history']]) {
    it(`a failed ${key} read shows the failure with Try again, not the checklist`, () => {
      market = { isOpen: true, isPremarket: false, isExtended: false }
      positions = []
      optionStrategies = []
      comparison = []
      failedReads = new Set([key])
      renderToday()
      expect(screen.queryByTestId('today-zero-data')).not.toBeInTheDocument()
      expect(screen.queryByTestId('broker-hero')).not.toBeInTheDocument()
      const block = screen.getByTestId('today-load-failed')
      expect(block.textContent).toContain(what)
      expect(block.textContent).not.toMatch(/500/)
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
      expect(retrySpies[key]).toHaveBeenCalledTimes(1)
    })
  }

  it('control: the same empty lists with no failure still show the checklist', () => {
    market = { isOpen: true, isPremarket: false, isExtended: false }
    positions = []
    optionStrategies = []
    comparison = [{ id: 'a1', tradeCount: 0 }]
    renderToday()
    expect(screen.queryByTestId('today-load-failed')).not.toBeInTheDocument()
    expect(screen.getByTestId('today-zero-data')).toBeInTheDocument()
  })
})
