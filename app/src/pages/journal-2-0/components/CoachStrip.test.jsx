/**
 * CoachStrip (B2) — the consolidated coach strip that folds the banner pile.
 *
 * These tests mock the union sources (nudges / interventions / broker-review /
 * unviewed EOD / discipline lock) and assert:
 *   - a nudge + intervention + broker-review render as CONSISTENT rows,
 *     severity-ordered, and a trading lock is one line above them
 *   - dismiss on an intervention calls its dismiss; snooze on a nudge works
 *   - NULL when every source is empty (the calm-surface guarantee)
 *   - a deep-link row navigates to the right surface
 *   - no emoji
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { standAt } from '../../../testing/clock'
import { render, screen, fireEvent, within } from '@testing-library/react'

// ── controllable mock state ──────────────────────────────────────────────────
// P0 poller collapse: nudges / interventions / broker-review are now folded into
// the ONE Compass-overview payload, so the mock composes them into `overview`
// (the celebrations tests still set `overview` directly and they merge).
let accountId = 'a1'
let nudges = null
let interventions = []
let unviewed = null
let disciplineState = null
let brokerData = { total: 0 }
let trustData = { anyBroker: false, accounts: [] }
let overview = null

const refreshOverview = vi.fn()
const markViewed = vi.fn(() => Promise.resolve())
const navSpy = vi.fn()

vi.mock('../hooks/useJ2SelectedAccount', () => ({
  default: () => ({ accountId, account: null, accounts: [], setAccount: vi.fn(), isLoading: false }),
}))
vi.mock('../hooks/useJ2UnviewedEOD', () => ({ default: () => ({ unviewed }) }))
vi.mock('../hooks/useJ2EODRecaps', () => ({ default: () => ({ markViewed }) }))
vi.mock('../hooks/useJ2DisciplineState', () => ({ default: () => ({ state: disciplineState }) }))
// The single overview payload carries the folded advisory fields.
vi.mock('../hooks/useCompassOverview', () => ({
  default: () => ({
    overview: {
      ...(overview || {}),
      nudges,
      interventions,
      broker_unreviewed_count: brokerData?.total ?? 0,
    },
    refresh: refreshOverview,
  }),
}))
// Only the trust fetch (broken-token re-auth nudge) still goes through SWR; the
// broker-review count is folded into overview, so no /broker/unreviewed key.
vi.mock('swr', () => ({
  default: (key) => {
    if (typeof key === 'string' && key.includes('/broker/trust')) return { data: trustData }
    return { data: undefined }
  },
}))
vi.mock('react-router-dom', () => ({ useNavigate: () => navSpy }))

import CoachStrip from './CoachStrip'
import { BoardPartContext } from '../lib/tabHotkey'

standAt('2026-12-28T15:00:00Z')

beforeEach(() => {
  accountId = 'a1'
  nudges = null
  interventions = []
  unviewed = null
  disciplineState = null
  brokerData = { total: 0 }
  trustData = { anyBroker: false, accounts: [] }
  overview = null
  refreshOverview.mockClear()
  markViewed.mockClear()
  navSpy.mockClear()
  localStorage.clear()
})

describe('CoachStrip — union + severity ordering', () => {
  it('renders intervention + broker-review + nudge as consistent rows, a trading lock in its own line above them', () => {
    disciplineState = { locked: true, reasons: [{ type: 'daily_loss', message: 'Daily loss cap hit.' }] }
    interventions = [{ id: 'iv1', rule: 'loss_streak', severity: 'warning', message: 'Three losers in a row.' }]
    brokerData = { total: 2 }
    nudges = { lossStreakCount: 3, winStreakCount: 0, staleCount: 0, thresholds: { loss: 3, win: 5, staleDays: 30 } }

    render(<CoachStrip />)

    const rows = screen.getAllByTestId('coach-row')
    // one row per source: intervention, review, nudge(loss)
    expect(rows).toHaveLength(3)
    // every row shares the same consistent base testid + role
    rows.forEach((r) => expect(r).toHaveAttribute('role', 'status'))
    const kinds = rows.map((r) => r.getAttribute('data-kind'))
    expect(kinds).toEqual(['intervention', 'review', 'nudge'])
    // the lock comes first, and is said once
    const lock = screen.getByRole('region', { name: 'Trade entry locked' })
    expect(lock).toHaveTextContent('Trade entry locked. Daily loss cap hit.')
    expect(lock.compareDocumentPosition(rows[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getAllByText(/daily loss cap hit/i)).toHaveLength(1)
    expect(within(lock).getAllByRole('button').map((b) => b.textContent)).toEqual(['Open Compass'])
  })

  it('orders interventions danger before warning within the group', () => {
    interventions = [
      { id: 'w', rule: 'x', severity: 'warning', message: 'warn msg' },
      { id: 'd', rule: 'y', severity: 'danger', message: 'danger msg' },
    ]
    render(<CoachStrip />)
    const rows = screen.getAllByTestId('coach-row')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveTextContent('danger msg')
    expect(rows[1]).toHaveTextContent('warn msg')
  })
})

describe('CoachStrip — dismiss / snooze semantics', () => {
  it('dismiss on an intervention POSTs to the dismiss endpoint (folded overview)', () => {
    interventions = [{ id: 'iv7', rule: 'rapid_fire', severity: 'danger', message: 'Slow down.' }]
    const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue({ ok: true })
    render(<CoachStrip />)
    fireEvent.click(screen.getByRole('button', { name: /dismiss intervention/i }))
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/coach/interventions/iv7/dismiss'),
      expect.objectContaining({ method: 'POST' }),
    )
    // Optimistically drops the row via the overview refresh (revalidate:false).
    expect(refreshOverview).toHaveBeenCalled()
    fetchSpy.mockRestore()
  })

  it('snooze on a nudge removes the row (localStorage-backed)', () => {
    nudges = { lossStreakCount: 4, winStreakCount: 0, staleCount: 0, thresholds: { loss: 3, win: 5, staleDays: 30 } }
    render(<CoachStrip />)
    expect(screen.getByText('4 losses in a row today. Take a break before the next trade.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /snooze loss-streak nudge/i }))
    expect(screen.queryByText(/4 losses in a row/i)).not.toBeInTheDocument()
    // persisted so the Open positions strip stays in sync
    expect(localStorage.getItem('uct.j2.nudges.dismissed.a1')).toContain('loss')
  })
})

describe('CoachStrip — on a board', () => {
  it('two reasons are one line with one way to Compass, and nothing else is said when there is nothing else', () => {
    disciplineState = { locked: true, reasons: [{ type: 'daily_loss', message: 'You are down 3.2% today' }, { type: 'cooling_off', message: 'Cooling off after a losing trade' }] }
    render(<CoachStrip />)
    expect(screen.getByRole('status').textContent).toBe('Trade entry locked. You are down 3.2% today. Cooling off after a losing trade.')
    expect(screen.getAllByRole('button')).toHaveLength(1)
    expect(screen.queryByTestId('coach-strip')).toBeNull()
  })

  it('leaves the lock to the line above the board, and keeps everything else', () => {
    disciplineState = { locked: true, reasons: [{ type: 'daily_loss', message: 'Daily loss cap hit.' }] }
    brokerData = { total: 2 }
    const { rerender } = render(<BoardPartContext.Provider value><CoachStrip /></BoardPartContext.Provider>)
    expect(screen.getAllByTestId('coach-row').map((r) => r.getAttribute('data-kind'))).toEqual(['review'])
    expect(screen.queryByText(/daily loss cap hit/i)).toBeNull()
    rerender(<BoardPartContext.Provider value={false}><CoachStrip /></BoardPartContext.Provider>)
    expect(screen.getAllByTestId('coach-row').map((r) => r.getAttribute('data-kind'))).toEqual(['review'])
    expect(screen.getByText(/daily loss cap hit/i)).toBeInTheDocument()
  })
})

describe('CoachStrip — calm surface', () => {
  it('renders null when every source is empty', () => {
    render(<CoachStrip />)
    expect(screen.queryByTestId('coach-strip')).not.toBeInTheDocument()
  })
})

describe('CoachStrip — deep-links', () => {
  it('broker-review row navigates to the closed-trades surface', () => {
    brokerData = { total: 1 }
    render(<CoachStrip />)
    expect(screen.getByText('1 trade from your broker has no setup yet.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Add setups' }))
    expect(navSpy).toHaveBeenCalledWith('/journal/trades?seg=closed')
  })

  it('EOD recap row navigates to Compass AND marks the recap viewed', () => {
    unviewed = { id: 'r9', day: '2026-07-10' }
    render(<CoachStrip />)
    expect(screen.getByText('Compass wrote up Jul 10.')).toBeInTheDocument()   // the day in words, not 2026-07-10
    fireEvent.click(screen.getByRole('button', { name: /read recap/i }))
    expect(markViewed).toHaveBeenCalledWith('r9')
    expect(navSpy).toHaveBeenCalledWith('/journal/compass?part=day')      // the recap itself, not whichever part is in front
  })
})

describe('CoachStrip — celebrations (P6-7)', () => {
  it('renders a celebration from the overview as a success row', () => {
    overview = {
      celebrations: [
        { key: 'goal_daily_2026-07-11', kind: 'goal', message: 'Daily goal hit — $540. Bank it.' },
      ],
    }
    render(<CoachStrip />)
    const rows = screen.getAllByTestId('coach-row')
    const cel = rows.find((r) => r.getAttribute('data-kind') === 'celebration')
    expect(cel).toBeTruthy()
    expect(cel).toHaveAttribute('role', 'status')
    expect(cel).toHaveTextContent('Daily goal hit — $540. Bank it.')
  })

  it('flag off → celebration rows are not rendered', () => {
    localStorage.setItem('uct.j2.feature.celebrate', '0')
    overview = {
      celebrations: [
        { key: 'winstreak_6', kind: 'streak', message: '6 wins in a row — the process is working.' },
      ],
    }
    render(<CoachStrip />)
    expect(screen.queryByText(/6 wins in a row/i)).not.toBeInTheDocument()
    expect(screen.queryByTestId('coach-strip')).not.toBeInTheDocument()
  })

  it('a celebration is purely additive — other rows still render', () => {
    brokerData = { total: 1 }
    overview = {
      celebrations: [
        { key: 'cleanday_2026-07-11', kind: 'discipline', message: "Full session, no discipline breaches. That's the edge." },
      ],
    }
    render(<CoachStrip />)
    const kinds = screen.getAllByTestId('coach-row').map((r) => r.getAttribute('data-kind'))
    expect(kinds).toContain('review')
    expect(kinds).toContain('celebration')
  })
})

describe('CoachStrip — broken broker connection re-auth nudge', () => {
  it('pushes a warn row when the trust data reports a broken token', () => {
    trustData = {
      anyBroker: true,
      accounts: [{ brokerAccountId: 'b1', brokerageName: 'Robinhood', tokenState: 'broken', status: 'broken' }],
    }
    render(<CoachStrip />)
    const rows = screen.getAllByTestId('coach-row')
    const reauth = rows.find((r) => r.getAttribute('data-kind') === 'reauth')
    expect(reauth).toBeTruthy()
    expect(reauth).toHaveAttribute('role', 'status')
    expect(reauth).toHaveTextContent('Robinhood has to be connected again. Until then new trades may be missing.')
    // Connections are managed in Settings.
    fireEvent.click(screen.getByRole('button', { name: 'Connect again' }))
    expect(navSpy).toHaveBeenCalledWith('/settings?section=connections')
  })

  it('also fires for an expiring token', () => {
    trustData = {
      anyBroker: true,
      accounts: [{ brokerAccountId: 'b1', brokerageName: 'Schwab', tokenState: 'expiring', status: 'active' }],
    }
    render(<CoachStrip />)
    expect(screen.getByText(/Schwab has to be connected again/i)).toBeInTheDocument()
  })

  it('absent when the connection is healthy', () => {
    trustData = {
      anyBroker: true,
      accounts: [{ brokerAccountId: 'b1', brokerageName: 'Robinhood', tokenState: 'ok', status: 'active' }],
    }
    render(<CoachStrip />)
    expect(screen.queryByText(/connected again/i)).not.toBeInTheDocument()
    expect(screen.queryByTestId('coach-strip')).not.toBeInTheDocument()
  })
})

describe('CoachStrip — no emoji', () => {
  it('renders no emoji glyphs anywhere in the strip', () => {
    disciplineState = { locked: true, reasons: [{ type: 'cooling_off', message: 'Cooling off.' }] }
    interventions = [{ id: 'iv1', rule: 'x', severity: 'info', message: 'Heads up.' }]
    brokerData = { total: 3 }
    nudges = { lossStreakCount: 5, winStreakCount: 6, staleCount: 2, thresholds: { loss: 3, win: 5, staleDays: 30 } }
    unviewed = { id: 'r1', day: '2026-07-10' }

    const { container } = render(<CoachStrip />)
    expect(container.textContent).not.toMatch(/\p{Extended_Pictographic}/u)
  })
})
