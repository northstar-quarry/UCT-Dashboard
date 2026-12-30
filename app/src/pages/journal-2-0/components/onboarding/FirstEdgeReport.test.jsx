/**
 * FirstEdgeReport + useFirstReport — P0 First-Insight onboarding.
 *
 * Two units, one file:
 *   A. FirstEdgeReport (presentational) — composes "Your first edge report" from
 *      a mocked `/api/j2/analytics` payload: best setup, win rate, result in R,
 *      edge score, biggest leak. A thin figure says so and an absent one is left
 *      out; loading and failed say so; dismiss/explore actions; flag gate.
 *   B. useFirstReport (trigger) — flag + closed-trade-count(≥10) + seen gating.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, fireEvent, renderHook, act, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const { navigateSpy } = vi.hoisted(() => ({ navigateSpy: vi.fn() }))

// ── controllable mock state ──────────────────────────────────────────────────
let analyticsData = null
let analyticsError = null
const refresh = vi.fn()
let selAccountId = 'a1'
let comparison = [{ id: 'a1', tradeCount: 12 }]

vi.mock('../../hooks/useJ2Analytics', () => ({
  default: () => ({ data: analyticsData, isLoading: !analyticsData && !analyticsError, error: analyticsError, refresh }),
}))
vi.mock('../../hooks/useJ2SelectedAccount', () => ({
  default: () => ({ accountId: selAccountId, account: null, accounts: [], setAccount: vi.fn(), isLoading: false }),
}))
vi.mock('../../hooks/useJ2AccountComparison', () => ({
  default: () => ({ accounts: comparison, isLoading: false, error: null, refresh: vi.fn() }),
}))
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, useNavigate: () => navigateSpy }
})

import FirstEdgeReport from './FirstEdgeReport'
import useFirstReport, { FIRST_REPORT_SEEN_KEY } from '../../hooks/useFirstReport'
import { setFeatureFlag } from '../../featureFlags'

// A rich payload: best setup = VCP (expectancy 1200/15 = $80 > Flat Base 300/12);
// leak = no_stop -$412; edge score present; win rate + R expectancy present.
const RICH = {
  tradeCount: 42,
  attribution: {
    bySetup: [
      { setup: 'Flat Base', totalPnl: 300, winRate: 0.5, avgR: 0.4, tradeCount: 12 },
      { setup: 'VCP', totalPnl: 1200, winRate: 0.62, avgR: 0.8, tradeCount: 15 },
    ],
  },
  edgeScore: {
    score: 0.842,
    components: { winRate: 0.57, profitFactor: 1.8, rConsistency: 0.6, tradeCount: 42 },
    trend: [],
  },
  psychology: {
    costOfMistakes: {
      total: -532,
      byMistake: [
        { mistake: 'no_stop', total: -412, count: 6 },
        { mistake: 'fomo', total: -120, count: 3 },
      ],
    },
    taggedTradeCount: 20,
  },
  risk: {
    coverageReady: true,
    decisiveCount: 40,
    noRCount: 0,
    expectancyR: 0.32,
    drawdown: { maxDrawdownDollar: 800, currentDrawdownDollar: 200 },
  },
}

// A thin payload: no tagged setups (best setup omitted), no R (no edge score),
// no mistakes + risk not covered (leak omitted), win rate on n=4 (a count, no rate).
const THIN = {
  tradeCount: 4,
  attribution: { bySetup: [] },
  edgeScore: {
    score: null,
    components: { winRate: 0.5, profitFactor: 1.2, rConsistency: null, tradeCount: 4 },
    trend: [],
  },
  psychology: { costOfMistakes: { total: 0, byMistake: [] }, taggedTradeCount: 0 },
  risk: { coverageReady: false, decisiveCount: 4, noRCount: 4, expectancyR: null, drawdown: null },
}

function renderReport(props = {}) {
  return render(
    <MemoryRouter>
      <FirstEdgeReport accountId="a1" onDismiss={vi.fn()} {...props} />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  localStorage.clear()
  navigateSpy.mockClear()
  refresh.mockClear()
  analyticsData = RICH
  analyticsError = null
  selAccountId = 'a1'
  comparison = [{ id: 'a1', tradeCount: 12 }]
})

const words = (id) => screen.getByTestId(id).textContent

describe('FirstEdgeReport — composition from analytics', () => {
  it('leads with the setup that makes the most a trade, and shows the other figures of a rich payload', () => {
    renderReport()
    expect(screen.getByRole('heading', { name: 'Your first edge report' })).toBeInTheDocument()
    expect(screen.getByText('From your 42 closed trades')).toBeInTheDocument()
    // VCP makes 1200/15 = $80 a trade, Flat Base 300/12 = $25
    expect(words('stat-best-setup')).toBe('Your best setupVCP+$80.00 a trade on average, over 15 trades')
    expect(within(screen.getByTestId('stat-best-setup')).getByText('+$80.00')).toHaveAttribute('data-private')
    expect(words('stat-winrate')).toBe('Win rate57% (23 of 40)')
    expect(words('stat-expectancy')).toBe('Average R+0.32R')
    expect(words('stat-edge-score')).toBe('Edge score0.842')
    // the mistake that cost the most, in words
    expect(words('stat-leak')).toBe('Biggest leak-$412.00No stop, 6 trades')
    expect(within(screen.getByTestId('stat-leak')).getByText('-$412.00')).toHaveAttribute('data-private')
  })

  it('has one main figure: the best setup, or the win rate where no setup is named', () => {
    const { unmount } = renderReport()
    expect(document.querySelectorAll('[data-lead]')).toHaveLength(0)
    unmount()
    analyticsData = { ...RICH, attribution: { bySetup: [] } }
    renderReport()
    expect(screen.queryByTestId('stat-best-setup')).toBeNull()
    expect([...document.querySelectorAll('[data-lead]')].map((el) => el.textContent)).toEqual(['57% (23 of 40)'])
  })

  it('a setup with one lucky trade does not go before one with enough trades to judge', () => {
    analyticsData = { ...RICH, attribution: { bySetup: [{ setup: 'Lucky', totalPnl: 5000, winRate: 1, avgR: 9, tradeCount: 1 }, ...RICH.attribution.bySetup] } }
    renderReport()
    expect(words('stat-best-setup')).toContain('VCP')
    expect(document.body.textContent).not.toContain('Lucky')
  })

  it('where every setup has too few trades the best of them is shown and called that', () => {
    analyticsData = { ...RICH, attribution: { bySetup: [{ setup: 'VCP', totalPnl: 120, tradeCount: 3 }, { setup: 'Flag', totalPnl: -30, tradeCount: 2 }] } }
    renderReport()
    expect(words('stat-best-setup')).toBe('Your best setupVCP+$40.00 a trade on average, over 3 trades. Too few to judge')
    expect(within(screen.getByTestId('stat-best-setup')).getByText('+$40.00')).not.toHaveAttribute('data-tone')
  })

  it('a thin book: a count instead of a rate, what is missing left out, and what the score needs', () => {
    analyticsData = THIN
    renderReport()
    // no tagged setups → no best setup; no leak source → no leak; no R → no score and no average
    for (const id of ['stat-best-setup', 'stat-leak', 'stat-edge-score', 'stat-expectancy']) expect(screen.queryByTestId(id)).not.toBeInTheDocument()
    expect(words('stat-winrate')).toBe('Win rate2 of 4Too few to judge')
    expect(document.body.textContent).not.toMatch(/50%|—/)
    expect(screen.getByText('Your edge score shows once your trades have a stop: it needs your results in R.')).toBeInTheDocument()
  })

  it('while it loads and when it did not load it states no number at all', () => {
    analyticsData = null
    const { unmount } = renderReport()
    expect(screen.getByRole('status')).toHaveTextContent('Loading')
    expect(document.body.textContent).not.toMatch(/\d/)
    unmount()
    analyticsError = new Error('500')
    renderReport()
    expect(screen.getByText("Couldn't load your first edge report.")).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/\d/)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('falls back to the largest drawdown when no mistakes are tagged', () => {
    analyticsData = {
      ...RICH,
      psychology: { costOfMistakes: { total: 0, byMistake: [] }, taggedTradeCount: 0 },
    }
    renderReport()
    // it comes from risk.drawdown.maxDrawdownDollar ($800), and is called what it is
    expect(words('stat-leak')).toBe('Max drawdown-$800.00From peak to low')
  })

  it('"Continue to Today" calls onDismiss', () => {
    const onDismiss = vi.fn()
    renderReport({ onDismiss })
    fireEvent.click(screen.getByRole('button', { name: /continue to today/i }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('"Explore your Insights" dismisses AND routes to the Insights hub', () => {
    const onDismiss = vi.fn()
    renderReport({ onDismiss })
    fireEvent.click(screen.getByRole('button', { name: /explore your insights/i }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(navigateSpy).toHaveBeenCalledWith('/journal/insights')
  })

  it('renders nothing when the firstInsight flag is off', () => {
    setFeatureFlag('firstInsight', false)
    renderReport()
    expect(screen.queryByTestId('first-edge-report')).not.toBeInTheDocument()
  })
})

describe('useFirstReport — trigger gating', () => {
  // the account's own count holds option trades too (2026-12-28), and the report is made of share trades
  it.each([
    ['ten option trades and no share trade: no report, it would stand there empty', { tradeCount: 10, shareTradeCount: 0 }, false],
    ['ten share trades: the report', { tradeCount: 14, shareTradeCount: 10 }, true],
  ])('%s', (_, counts, shown) => {
    comparison = [{ id: 'a1', ...counts }]
    expect(renderHook(() => useFirstReport()).result.current.show).toBe(shown)
  })

  it('shows once the account has ≥10 closed trades and it is unseen', () => {
    comparison = [{ id: 'a1', tradeCount: 12 }]
    const { result } = renderHook(() => useFirstReport())
    expect(result.current.show).toBe(true)
    expect(result.current.count).toBe(12)
  })

  it('does not show below 10 closed trades', () => {
    comparison = [{ id: 'a1', tradeCount: 4 }]
    const { result } = renderHook(() => useFirstReport())
    expect(result.current.show).toBe(false)
  })

  it('never shows when the firstInsight flag is off', () => {
    setFeatureFlag('firstInsight', false)
    comparison = [{ id: 'a1', tradeCount: 30 }]
    const { result } = renderHook(() => useFirstReport())
    expect(result.current.show).toBe(false)
  })

  it('sums closed trades across accounts on All-Accounts', () => {
    selAccountId = null // All-Accounts
    comparison = [{ id: 'a1', tradeCount: 6 }, { id: 'a2', tradeCount: 7 }]
    const { result } = renderHook(() => useFirstReport())
    expect(result.current.count).toBe(13)
    expect(result.current.show).toBe(true)
  })

  it('dismiss persists the seen flag and stops showing (drops through to Today)', () => {
    comparison = [{ id: 'a1', tradeCount: 12 }]
    const { result } = renderHook(() => useFirstReport())
    expect(result.current.show).toBe(true)
    act(() => result.current.dismiss())
    expect(localStorage.getItem(FIRST_REPORT_SEEN_KEY)).toBe('1')
    expect(result.current.show).toBe(false)
  })

  it('stays dismissed on a fresh mount (seen flag already set)', () => {
    localStorage.setItem(FIRST_REPORT_SEEN_KEY, '1')
    comparison = [{ id: 'a1', tradeCount: 50 }]
    const { result } = renderHook(() => useFirstReport())
    expect(result.current.show).toBe(false)
  })
})
