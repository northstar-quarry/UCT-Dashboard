import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

// CompassOverview is presentational — it reads its whole shape from the
// `overview` prop and renders synchronously, no hooks to mock.
import CompassOverview from './CompassOverview'

// The running year is left out of a date in words, and the dates here are of 2026.
beforeEach(() => { vi.setSystemTime(new Date('2026-12-28T17:00:00Z')) })
afterEach(() => { vi.useRealTimers() })

const baseOverview = {
  profile_excerpt: 'Trades breakouts, sizes conservatively.',
  onboarded: true,
  this_weeks_focus: 'Cut losers **faster**.',
  week_to_date: { trade_count: 5, wins: 3, losses: 1, net_pnl_dollar: 5010.4, avg_r: 0.4 },
  today: { date: '2026-12-21', trade_count: 1, wins: 0, losses: 1, net_pnl_dollar: -748, has_eod_recap: false },
  regime: 'green',
  active_interventions_count: 0,
  pending_profile_suggestions_count: 0,
  recent_trade_reviews: [],
}
const show = (over = {}, children) => render(<MemoryRouter><CompassOverview overview={over && { ...baseOverview, ...over }}>{children}</CompassOverview></MemoryRouter>)
const row = (name) => screen.getByRole('heading', { name }).closest('li')

describe('CompassOverview', () => {
  it('renders null when overview is null', () => {
    const { container } = show(null)
    expect(container).toBeEmptyDOMElement()
  })

  it('what comes first is shown even when nothing else was read', () => {
    show(null, <li>You are down today.</li>)
    expect(screen.getByText('You are down today.')).toBeInTheDocument()
    expect(screen.queryByRole('heading')).toBeNull()
  })

  it('the week and today: how many, the result with its sign and masked, the average', () => {
    show()
    expect(row('Week so far')).toHaveTextContent('5 trades, 3 won, 1 lost+$5,010+0.40R on average')
    expect(screen.getByText('+$5,010')).toHaveAttribute('data-private')
    expect(row('Today, Dec 21')).toHaveTextContent('1 trade, 0 won, 1 lost-$748The recap is written at 4:30 PM ET.')
    expect(screen.getByText('-$748')).toHaveAttribute('data-private')
  })

  it('no trades: no result and no recap to wait for', () => {
    show({ week_to_date: { trade_count: 0, net_pnl_dollar: 0, avg_r: null }, today: { date: '2026-12-21', trade_count: 0, net_pnl_dollar: 0 } })
    expect(row('Week so far').querySelector('p').textContent).toBe('No closed trades')
    expect(row('Today, Dec 21').querySelector('p').textContent).toBe('No closed trades')
  })

  it('a recap that is written is said', () => {
    show({ today: { ...baseOverview.today, has_eod_recap: true } })
    expect(row('Today, Dec 21')).toHaveTextContent('The recap is ready.')
  })

  it('the focus is read as text; without one it says where it comes from', () => {
    const { unmount } = show()
    expect(row('This week’s focus').querySelector('strong').textContent).toBe('faster')
    expect(document.body.textContent).not.toMatch(/\*/)
    unmount()
    show({ this_weeks_focus: null })
    expect(row('This week’s focus')).toHaveTextContent('Your next weekly review sets it.')
  })

  // PACKET-W CP1 (fingerprint 425778f2c): the header label is retired --
  // `overview.regime` is unchanged (still reads the four-tier bucket), only
  // the displayed word is renamed away from "Regime".
  it('names the row "Exposure backdrop" (sentence case, the value capitalised), never "Regime"', () => {
    show()
    expect(row('Exposure backdrop').querySelector('p').textContent).toBe('Green')
    expect(screen.queryByText(/^Regime:?/i)).not.toBeInTheDocument()
  })

  it('never renders the bare word "regime" anywhere a member reads', () => {
    const { container } = show()
    expect(container.textContent).not.toMatch(/\bregimes?\b/i)
  })

  it('omits the row entirely when regime is falsy', () => {
    const { container } = show({ regime: null })
    expect(container.textContent).not.toMatch(/Exposure Backdrop/i)
  })

  it('each reviewed trade leads to its trade', () => {
    show({ recent_trade_reviews: [{ id: 'r1', trade_id: 't/1', symbol: 'NVDA', r_multiple: 2.1, summary: 'You **waited**.' }, { id: 'r2', trade_id: 't2', symbol: 'AMD', r_multiple: null, summary: null },
      { id: 'r3', trade_id: 'o1', symbol: 'SPY', r_multiple: null, summary: null, is_option: true }] })
    const links = within(row('Its reviews of your last trades')).getAllByRole('link')
    expect(links.map((a) => [a.getAttribute('href'), a.textContent])).toEqual([['/journal-2-0/trade/t%2F1', 'NVDA+2.10RYou waited.'], ['/journal-2-0/trade/t2', 'AMD'],
      ['/journal?j2tab=journal&openTrade=o1', 'SPY']])      // an option trade has no page of its own: the trade log opens it
  })

  it('what it knows about the member is not said here: it has its own part', () => {
    show()
    expect(document.body.textContent).not.toContain('Trades breakouts')
  })
})
