import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

// Select a daily (non-1D) range so the mocked broker-performance equitySeries
// drives the curve (the default 1D range reconstructs from intraday bars).
const selectDailyRange = () => {
  fireEvent.click(screen.getByRole('button', { name: /^Period: Today/ }))
  fireEvent.click(screen.getByRole('option', { name: '3 months' }))
}

let mockPerf = {
  data: {
    timeWeighted: 0.21,
    dollarPnl: 1234.5,
    netDeposits: 5000,
    equitySeries: [
      { date: '2026-04-01', value: 12000, estimated: true },
      { date: '2026-05-01', value: 13500, estimated: true },
      { date: '2026-06-16', value: 14000, estimated: false },
      { date: '2026-06-17', value: 14632.18, estimated: false },
    ],
  },
  isLoading: false,
  error: null,
}
vi.mock('../hooks/useJ2BrokerPerformance', () => ({ default: () => mockPerf }))

let mockToday = { series: null, loading: false, failedSymbols: [] }
let mockAsked = null                 // what the line of the day was asked for
vi.mock('../hooks/useIntradayEquityCurve', () => ({ default: (of) => { mockAsked = of; return mockToday } }))

import BrokerAccountHero, { indexFromFraction } from './BrokerAccountHero'
import { resolveHeadlineEquity } from '../lib/accountHeadline'

describe('resolveHeadlineEquity (broker-truth coherence guard)', () => {
  it('trusts the live reconstruction when it agrees with broker truth', () => {
    // live net-liq $20 off a $10k broker equity → coherent → show the live value
    expect(resolveHeadlineEquity({ brokerTotalEquity: 10000, liveNetLiq: 10020, perfBase: 9990 }))
      .toBe(10020)
  })

  it('falls back to broker truth when the reconstruction diverges (the −$17,774 bug)', () => {
    // full margin cash + partial market value collapsed the recompute; broker
    // truth is +$9,588.17 — the headline must show that, never the −$17,774.
    expect(resolveHeadlineEquity({
      brokerTotalEquity: 9588.17, liveNetLiq: -17774.10, perfBase: 9588.17,
    })).toBe(9588.17)
  })

  it('never shows a negative headline when the funded account reports positive equity', () => {
    const v = resolveHeadlineEquity({ brokerTotalEquity: 9588.17, liveNetLiq: -17774.10 })
    expect(v).toBeGreaterThan(0)
    expect(v).toBe(9588.17)
  })

  it('uses the perf base, then broker truth, when there is no live reconstruction', () => {
    expect(resolveHeadlineEquity({ brokerTotalEquity: 14632.18, perfBase: 14600 })).toBe(14600)
    expect(resolveHeadlineEquity({ brokerTotalEquity: 14632.18 })).toBe(14632.18)
  })

  it('keeps the live value when broker truth is unavailable (no false fallback)', () => {
    expect(resolveHeadlineEquity({ liveNetLiq: 12345, perfBase: 12000 })).toBe(12345)
  })

  it('does NOT clamp a legitimate large intraday GAIN to the stale broker figure', () => {
    // broker equity is ~morning-stale; a +20% live move on complete data must
    // reach the headline (not revert to a stale, self-contradictory number).
    expect(resolveHeadlineEquity({ brokerTotalEquity: 10000, liveNetLiq: 12000, perfBase: 10000 }))
      .toBe(12000)
  })

  it('does NOT clamp a moderate intraday LOSS', () => {
    expect(resolveHeadlineEquity({ brokerTotalEquity: 10000, liveNetLiq: 9000 })).toBe(9000)
  })

  it('still clamps a severe positive collapse (partial positions, no sign flip)', () => {
    // live far below truth AND below half of it = the missing-positions signature
    // even without going negative → fall back to broker truth.
    expect(resolveHeadlineEquity({ brokerTotalEquity: 10000, liveNetLiq: 3000 })).toBe(10000)
  })
})

describe('indexFromFraction (scrub math)', () => {
  it('maps a 0..1 pointer fraction to a clamped data index', () => {
    expect(indexFromFraction(0, 5)).toBe(0)
    expect(indexFromFraction(1, 5)).toBe(4)        // last index
    expect(indexFromFraction(0.5, 5)).toBe(2)      // middle
    expect(indexFromFraction(-0.3, 5)).toBe(0)     // clamp low
    expect(indexFromFraction(2, 5)).toBe(4)        // clamp high
    expect(indexFromFraction(0.5, 1)).toBe(0)      // single point
    expect(indexFromFraction(0.5, 0)).toBe(0)      // empty
  })
})

const brokerAccount = {
  id: 'a1', balanceSource: 'broker', brokerTotalEquity: 14632.18,
  brokerCash: -12053.04, brokerBuyingPower: 9470.11,
}
const aggregates = { unrealized: 1204, invested: 1.78 }

function resetPerf() {
  mockPerf = {
    data: {
      timeWeighted: 0.21,
      dollarPnl: 1234.5,
      netDeposits: 5000,
      equitySeries: [
        { date: '2026-04-01', value: 12000, estimated: true },
        { date: '2026-05-01', value: 13500, estimated: true },
        { date: '2026-06-16', value: 14000, estimated: false },
        { date: '2026-06-17', value: 14632.18, estimated: false },
      ],
    },
    isLoading: false,
    error: null,
  }
}

describe('BrokerAccountHero', () => {
  beforeEach(resetPerf)

  it('renders account value, the daily equity curve, range change, and margin used', () => {
    const { container } = render(<BrokerAccountHero full account={brokerAccount} aggregates={aggregates} />)
    selectDailyRange()
    expect(screen.getByText('$14,632.18')).toBeInTheDocument()      // account value
    expect(container.querySelector('svg')).toBeInTheDocument()      // the curve
    // 3M change = last − first = 14632.18 − 12000 = +$2,632.18 (est. history)
    expect(screen.getByText(/\+\$2,632\.18/)).toBeInTheDocument()
    expect(screen.getByText('Margin used')).toBeInTheDocument()
    expect(screen.getByText('$12,053.04')).toBeInTheDocument()      // = -brokerCash
    expect(screen.getByText('Open P&L')).toBeInTheDocument()
    expect(screen.getByText('178.0%')).toBeInTheDocument()          // Invested
    // the part before the broker was connected is worked out, and says so
    expect(screen.getByText(', partly estimated')).toBeInTheDocument()
  })

  it('no margin, no figure of it', () => {
    render(<BrokerAccountHero full account={{ ...brokerAccount, brokerCash: 1200 }} aggregates={aggregates} />)
    expect(screen.getByText('$1,200.00')).toBeInTheDocument()       // Cash
    expect(screen.queryByText('Margin used')).toBeNull()
  })

  it('no change is neither won nor lost: it has no color', () => {
    render(
      <BrokerAccountHero full account={brokerAccount} aggregates={aggregates}
        liveSummary={{ netLiq: 14632, today: 0, todayPct: 0 }} />)
    expect(screen.getByText(/^\$0\.00/).className).not.toMatch(/pos|neg/)
  })

  it('a period whose values could not be read says so, with a way to ask again', () => {
    const refresh = vi.fn()
    mockPerf = { data: undefined, isLoading: false, error: new Error('500'), refresh }
    render(<BrokerAccountHero full account={brokerAccount} aggregates={aggregates} />)
    selectDailyRange()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('Cash + Margin used prefer the fill-derived brokerCashLive over the sync-stale cash', () => {
    // 2026-08-26 incident: cash synced pre-market, then an intraday buy — the
    // backend derives the true current cash; every cash consumer must use it.
    const acct = { ...brokerAccount, brokerCashLive: -22047.04, brokerCashLiveFills: 1 }
    render(<BrokerAccountHero full account={acct} aggregates={aggregates} />)
    selectDailyRange()
    expect(screen.getByText('-$22,047.04')).toBeInTheDocument()  // Cash stat
    expect(screen.getByText('$22,047.04')).toBeInTheDocument()   // Margin used
    expect(screen.queryByText('$12,053.04')).not.toBeInTheDocument()
    expect(screen.queryByText('-$12,053.04')).not.toBeInTheDocument()
  })

  it('draws the curve from estimated history even with no real snapshots yet', () => {
    // Freshly connected: only estimated points (from trade history), 0 real
    // snapshots. The curve must STILL render (the bug we are fixing).
    mockPerf.data.equitySeries = [
      { date: '2026-04-01', value: 12000, estimated: true },
      { date: '2026-05-01', value: 14632.18, estimated: true },
    ]
    const { container } = render(<BrokerAccountHero full account={brokerAccount} aggregates={aggregates} />)
    selectDailyRange()
    expect(container.querySelector('svg')).toBeInTheDocument()      // curve shows
    expect(screen.getByText('$14,632.18')).toBeInTheDocument()
  })

  it('renders the day-one 2-point curve (one real snapshot + a live estimated anchor)', () => {
    // Day one: exactly one real net-liq snapshot plus the backend-appended
    // live "now" anchor (estimated: true) → a 2-point baseline. The curve/SVG
    // must render, not the null/empty state.
    mockPerf.data.equitySeries = [
      { date: '2026-06-16', value: 14000, estimated: false },
      { date: '2026-06-17', value: 14632.18, estimated: true },
    ]
    const { container } = render(<BrokerAccountHero full account={brokerAccount} aggregates={aggregates} />)
    selectDailyRange()
    expect(container.querySelector('svg')).toBeInTheDocument()      // curve renders
    expect(screen.getByText('$14,632.18')).toBeInTheDocument()      // account value
  })

  it('returns null for a non-broker account', () => {
    const { container } = render(
      <BrokerAccountHero full account={{ balanceSource: 'manual' }} aggregates={aggregates} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows the live net-liq value + Today when a liveSummary is provided', () => {
    const account = { balanceSource: 'broker', brokerTotalEquity: 10000, brokerCash: 2000 }
    render(
      <BrokerAccountHero
        full
        account={account}
        aggregates={{ unrealized: 0, invested: 0.8, count: 1, value: 8000 }}
        liveSummary={{ netLiq: 10020, marketValue: 8020, today: -50, todayPct: -0.005 }}
        isLive
      />,
    )
    expect(screen.getByText('$10,020.00')).toBeInTheDocument()   // net-liq headline
    expect(screen.getByText(', live')).toBeInTheDocument()
    expect(screen.getByText(/-\$50\.00/)).toBeInTheDocument()    // Today $ (down)
  })

  it('shows broker truth, not a diverged reconstruction, as the headline (the live bug)', () => {
    // Real incident: Robinhood ··2364 — broker equity +$9,588.17, but the client
    // recompute (full −$22,447.21 margin cash + only 2 materialized positions)
    // collapsed to −$17,774.10. The headline must show the broker's number.
    const account = {
      balanceSource: 'broker', brokerTotalEquity: 9588.17,
      brokerCash: -22447.21, brokerBuyingPower: 6464.36,
    }
    render(
      <BrokerAccountHero
        full
        account={account}
        aggregates={{ unrealized: 2236.72, invested: 0.487 }}
        liveSummary={{ netLiq: -17774.10, marketValue: 4673.11, today: 98.07, todayPct: 0.005 }}
        isLive
      />,
    )
    expect(screen.getByText('$9,588.17')).toBeInTheDocument()          // broker truth
    expect(screen.queryByText(/-\$17,774\.10/)).toBeNull()             // never the fabricated negative
  })
})

// ── Under the line of figures of the open positions: the chart, and nothing that line says already ──
describe('the chart alone', () => {
  const live = { netLiq: 14632.18, today: 40, todayPct: 0.003 }
  const chart = (props) => render(<BrokerAccountHero account={brokerAccount} aggregates={aggregates} liveSummary={live} {...props} />)
  beforeEach(() => { resetPerf(); mockToday = { series: null, loading: false, failedSymbols: [] } })

  it('says neither the value nor the dollars of the day nor the figures beside them; the cash is said nowhere else', () => {
    const { container } = chart()
    expect(screen.getByRole('region', { name: 'Account value over time' })).toBeInTheDocument()
    for (const said of ['Account value', 'Buying power', 'Open P&L', 'Invested']) expect(screen.queryByText(said)).toBeNull()
    expect(container.textContent).not.toMatch(/14,632\.18|\$40\.00/)
    expect(screen.getByText('+0.3%')).toHaveTextContent('+0.3% today')
    expect(screen.getByText('Cash').parentElement).toHaveTextContent('-$12,053.04')
    expect(screen.queryByRole('button', { name: /hide|privacy/i })).toBeNull()      // the eye stands beside the value
  })

  it('its menu wears the member\'s colours on every page it stands on', () => {
    chart()
    expect(screen.getByRole('button', { name: /^Period/ }).closest('[data-menus="theme"]')).not.toBeNull()
  })

  it('a longer period says what it made, and the point under the pointer its value and date', () => {
    const { container } = chart()
    selectDailyRange()
    expect(screen.getByText(/\+\$2,632\.18/)).toHaveTextContent('+$2,632.18 (+21.9%) in 3 months, partly estimated')
    const curve = container.querySelector('svg[viewBox="0 0 100 100"]').parentElement
    curve.getBoundingClientRect = () => ({ left: 0, width: 300, top: 0, height: 170, right: 300, bottom: 170 })
    fireEvent.pointerMove(curve, { clientX: 100, pointerType: 'mouse' })
    expect(screen.getByText('$13,500.00')).toHaveAttribute('data-private')
    expect(screen.getByText(/\+\$1,500\.00/)).toHaveTextContent('+$1,500.00 (+12.5%) May 1, 2026')
    fireEvent.pointerLeave(curve)
    expect(screen.queryByText('$13,500.00')).toBeNull()
  })

  it('while the positions load it does not say that there are none', () => {
    chart({ positions: [], loading: true })
    expect(screen.getByText('Loading your positions…')).toBeInTheDocument()
    expect(screen.queryByText(/you hold none/)).toBeNull()
  })

  it('without a line of today it says why', () => {
    const held = [{ symbol: 'NVDA', side: 'Long', shares: 10, entryPrice: 100, source: 'broker' }]
    const { unmount } = chart({ positions: held })
    expect(screen.getByText('Today’s line starts when the market opens.')).toBeInTheDocument()
    unmount()
    const { unmount: second } = chart({ positions: [] })
    expect(screen.getByText('Today’s line is drawn from shares, and you hold none.')).toBeInTheDocument()
    second()
    const { unmount: third } = chart({ positions: [{ ...held[0], source: 'manual' }] })
    expect(screen.getByText('Today’s line is drawn from the shares your broker sent, and there are none.')).toBeInTheDocument()
    third()
    const retry = vi.fn()
    mockToday = { series: null, loading: false, failedSymbols: ['NVDA', 'PLTR'], retry }
    chart({ positions: held })
    expect(screen.getByText("Couldn't load today's prices of NVDA and PLTR.")).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(retry).toHaveBeenCalledTimes(1)
  })
})

// ── The line of the day ends and starts at the figures above it ──────────────
describe('the line of the day', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); mockToday = { series: null, loading: false, failedSymbols: [] } })
  const bar = (iso, value) => ({ t: Date.parse(iso) / 1000, value })
  // Friday: 10 shares from 95 to 102 at the close, and to 120 in the evening
  const SHARES = [{ ...bar('2026-12-18T14:29:59Z', 950), baseline: true }, bar('2026-12-18T14:30:00Z', 1000), bar('2026-12-18T20:55:00Z', 1020), bar('2026-12-18T23:00:00Z', 1200)]
  const AAPL = { symbol: 'AAPL', side: 'Long', shares: 10, entryPrice: 80, entryDate: '2026-06-01', source: 'broker' }
  const CALL = { id: 'o1', source: 'broker', netEntry: 600 }
  const hero = (props) => <BrokerAccountHero full account={brokerAccount} aggregates={aggregates} positions={[AAPL]} prices={{ AAPL: { price: 102, prev_close: 95 } }} {...props} />
  const live = (today, optionsToday = 0) => ({ liveSummary: { netLiq: 14632.18, today, todayPct: today / 14632, optionsToday } })
  const now = (iso) => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(iso)) }
  /** Somebody looks at the page until then: it is drawn anew every minute. */
  const stay = (rerender, until, props) => { for (let t = Date.now() + 60_000; t <= Date.parse(until); t += 60_000) { vi.setSystemTime(t); rerender(hero(props)) } }
  /** What stands above the chart with the pointer at `share` of its width. */
  const under = (container, share) => {
    const curve = container.querySelector('svg[viewBox="0 0 100 100"]').parentElement
    curve.getBoundingClientRect = () => ({ left: 0, width: 300, top: 0, height: 170, right: 300, bottom: 170 })
    fireEvent.pointerMove(curve, { clientX: 300 * share, pointerType: 'mouse' })
    return container.querySelector('header').textContent.replace(/\s+/g, ' ')
  }
  /** What the line says at each of its `n` points after the first. */
  const along = (container, n) => Array.from({ length: n }, (_, i) => /([+-]?\$[\d.]+) \([^)]*\) (\d+:\d\d [AP]M)/.exec(under(container, (i + 1) / n)).slice(1).join(' '))

  it('on Saturday it ends with Friday’s session, as "Today" does, and not with the evening', () => {
    now('2026-12-19T17:00:00Z')
    mockToday = { series: SHARES, loading: false, failedSymbols: [] }
    const { container } = render(hero({ liveSummary: { netLiq: 14632.18, today: 70, todayPct: 0.005 } }))
    expect(under(container, 1)).toMatch(/\$14,632\.18.*\+\$70\.00 .* 3:55 PM/)
    expect(under(container, 0)).toMatch(/\$14,562\.18/)
  })
  // Ten shares from 95 to 102 at the close, sold at 120 at 17:30: "+$250 today" has both. The line had +$140 at 9:30 and +$250 at 3:55 PM.
  it('on Saturday what was sold on Friday evening stands in the evening, and the day is what it was', () => {
    now('2026-12-19T17:00:00Z')
    mockToday = { series: SHARES, loading: false, failedSymbols: [] }
    const closedInSession = [{ symbol: 'AAPL', side: 'Long', shares: 10, from: null, fromAt: null, fromDay: null, to: 120, at: Date.parse('2026-12-18T22:30:00Z') / 1000, day: '2026-12-18' }]
    const prices = { AAPL: { price: 102, day_close: 102, prev_close: 95 } }
    const { container } = render(hero({ ...live(250), account: { ...brokerAccount, closedInSession }, positions: [], prices }))
    expect(along(container, 3)).toEqual(['+$50.00 9:30 AM', '+$70.00 3:55 PM', '+$250.00 6:00 PM'])
  })
  it('while nothing that is held has a price there is no line, and it says so: where it ends nobody knows', () => {
    now('2026-12-18T18:00:30Z')
    mockToday = { series: SHARES.slice(0, 2), readAt: Date.now() / 1000, loading: false, failedSymbols: [] }
    const nothing = { netLiq: 14632.18, today: 0, todayPct: 0, optionsToday: 0, vintage: { basis: 'live', components: { live: 0, broker: 1, cost: 0 } } }
    const { container } = render(hero({ liveSummary: nothing, prices: {} }))
    expect(container.querySelector('svg[viewBox="0 0 100 100"]')).toBeNull()
    expect(screen.getByText('There are no prices for your positions right now.')).toBeInTheDocument()
  })
  it('on the afternoon of a half day it goes on with what still trades; in its evening the day ends at 1 PM', () => {
    const series = [{ ...bar('2026-12-24T14:29:59Z', 950), baseline: true }, bar('2026-12-24T14:30:00Z', 1000), bar('2026-12-24T17:55:00Z', 1020), bar('2026-12-24T19:00:00Z', 1100)]
    now('2026-12-24T19:30:00Z')
    mockToday = { series, loading: false, failedSymbols: [] }
    const { container, unmount } = render(hero({ ...live(150), prices: { AAPL: { price: 110, prev_close: 95 } } }))
    expect(under(container, 1)).toMatch(/\+\$150\.00 .* 2:30 PM/)
    expect(under(container, 0.5)).toMatch(/\+\$70\.00 .* 12:55 PM/)          // the start, 9:30, 12:55, 14:00, now
    expect(mockAsked).toMatchObject({ bell: Infinity, evening: false })
    unmount()
    now('2026-12-24T22:00:00Z')
    const evening = render(hero({ ...live(150), prices: { AAPL: { price: 110, ext_price: 110, ext_session: 'post_market', day_close: 102, prev_close: 95 } } }))
    expect(evening.container.querySelector('header')).toHaveTextContent(/\+\$70\.00.*\+\$80\.00/)
    expect(mockAsked).toMatchObject({ bell: Date.parse('2026-12-24T18:00:00Z') / 1000, evening: true })
  })
  it('on a losing day it is red, also when the shares’ own bars rose', () => {
    now('2026-12-19T17:00:00Z')
    mockToday = { series: SHARES, loading: false, failedSymbols: [] }
    const { container } = render(hero({ liveSummary: { netLiq: 14632.18, today: -20, todayPct: -0.001 } }))
    expect(container.querySelector('svg[viewBox="0 0 100 100"] path[fill="none"]')).toHaveAttribute('stroke', 'var(--set-down)')
  })
  it('on Friday evening it is today and after hours together', () => {
    now('2026-12-18T23:30:00Z')
    mockToday = { series: SHARES, loading: false, failedSymbols: [] }
    const { container } = render(hero({
      liveSummary: { netLiq: 14632.18, today: 250, todayPct: 0.02, optionsToday: 0 },
      prices: { AAPL: { price: 120, ext_price: 120, ext_session: 'post_market', day_close: 102, prev_close: 95 } },
    }))
    expect(container.querySelector('header')).toHaveTextContent(/\+\$70\.00.*\+\$180\.00/)
    expect(under(container, 1)).toMatch(/\+\$250\.00 .* 6:30 PM/)
    expect(under(container, 0.5)).toMatch(/\+\$70\.00 .* 3:55 PM/)       // the start, 9:30, 15:55, 18:00, now
  })
  it('opened in the evening it is right at once when the option’s price comes last', () => {
    now('2026-12-18T22:31:05Z')
    mockToday = { series: [...SHARES.slice(0, 3), bar('2026-12-18T22:25:00Z', 1040)], readAt: Date.now() / 1000, loading: false, failedSymbols: [] }
    const prices = { AAPL: { price: 104, ext_price: 104, ext_session: 'post_market', day_close: 102, prev_close: 95 } }
    const { container, rerender } = render(hero({ ...live(90), prices, options: [CALL] }))
    rerender(hero({ ...live(390, 300), prices, options: [CALL] }))
    expect(along(container, 4)).toEqual(['+$53.85 9:30 AM', '+$370.00 3:55 PM', '+$390.00 5:25 PM', '+$390.00 5:31 PM'])
  })
  it('opened in the evening, a stock has not traded since: the value has it at its close, the line has the evening it says', () => {
    const quiet = (ext) => ({ ...live(70), prices: { AAPL: { price: 102, ext_price: ext, ext_session: 'post_market', day_close: 102, prev_close: 95 } } })
    now('2026-12-18T23:31:05Z')
    mockToday = { series: SHARES, readAt: Date.now() / 1000, loading: false, failedSymbols: [] }
    const { container, rerender } = render(hero(quiet(120)))
    expect(container.querySelector('header')).toHaveTextContent(/\$14,632\.18.*\+\$70\.00.*\+\$180\.00/)
    expect(along(container, 4)).toEqual(['+$50.00 9:30 AM', '+$70.00 3:55 PM', '+$250.00 6:00 PM', '+$250.00 6:31 PM'])
    stay(rerender, '2026-12-18T23:36:05Z', { ...live(260), prices: { AAPL: { price: 121, ext_price: 121, ext_session: 'post_market', day_close: 102, prev_close: 95 } } })
    expect(along(container, 5).slice(2)).toEqual(['+$250.00 6:00 PM', '+$260.00 6:30 PM', '+$260.00 6:36 PM'])
  })
  it('in the night before a session it still trades: the line goes on to what the account is worth now. Before a weekend it ends with the evening', () => {
    const night = (price) => ({ ...live(10 * (price - 95)), prices: { AAPL: { price, ext_price: price, ext_session: 'post_market', day_close: 102, prev_close: 95 } } })
    now('2026-12-18T03:03:00Z')                                                                                    // Thursday, 10:03 PM
    mockToday = { series: SHARES.map((p) => ({ ...p, t: p.t - 86400 })), readAt: Date.now() / 1000, loading: false, failedSymbols: [] }
    const { container, rerender } = render(hero(night(110)))
    expect(along(container, 4)).toEqual(['+$50.00 9:30 AM', '+$70.00 3:55 PM', '+$250.00 6:00 PM', '+$150.00 10:03 PM'])
    vi.setSystemTime(new Date('2026-12-19T03:03:00Z'))
    mockToday = { ...mockToday, series: SHARES }
    rerender(hero(night(120)))
    expect(along(container, 3)).toEqual(['+$50.00 9:30 AM', '+$70.00 3:55 PM', '+$250.00 6:00 PM'])
  })
  it('left open it goes on: every five minutes what the day had made by then, and now at its end', () => {
    now('2026-12-18T18:00:30Z')
    mockToday = { series: SHARES.slice(0, 2), readAt: Date.now() / 1000, loading: false, failedSymbols: [] }
    const { container, rerender } = render(hero(live(50)))
    stay(rerender, '2026-12-18T18:04:30Z', live(55)); stay(rerender, '2026-12-18T18:09:30Z', live(60)); stay(rerender, '2026-12-18T18:11:30Z', live(20))
    expect(along(container, 4)).toEqual(['+$50.00 9:30 AM', '+$55.00 1:00 PM', '+$60.00 1:05 PM', '+$20.00 1:11 PM'])
  })
  it('left open over the close it stays what it was, and the evening goes on behind it', () => {
    now('2026-12-18T20:51:00Z')
    mockToday = { series: [...SHARES.slice(0, 2), bar('2026-12-18T20:50:00Z', 1008)], readAt: Date.now() / 1000, loading: false, failedSymbols: [] }
    const { container, rerender } = render(hero(live(58)))
    stay(rerender, '2026-12-18T20:54:00Z', live(60)); stay(rerender, '2026-12-18T21:05:00Z', live(70))
    stay(rerender, '2026-12-18T21:06:00Z', { ...live(90), prices: { AAPL: { price: 104, ext_price: 104, ext_session: 'post_market', day_close: 102, prev_close: 95 } } })
    expect(container.querySelector('header')).toHaveTextContent(/\+\$70\.00.*\+\$20\.00/)
    expect(along(container, 5)).toEqual(['+$50.00 9:30 AM', '+$60.00 3:50 PM', '+$70.00 3:55 PM', '+$70.00 4:00 PM', '+$90.00 4:06 PM'])
  })
  // At 4:10 PM one coin goes up by $100: its whole day is in "Today", that evening too.
  it('opened after the bell and left open, a coin’s evening moves the day, and no dip stands behind the last bar', () => {
    now('2026-12-18T21:01:00Z')
    mockToday = { series: SHARES.slice(0, 3), readAt: Date.now() / 1000, loading: false, failedSymbols: [] }
    const AT_104 = { price: 104, ext_price: 104, ext_session: 'post_market', day_close: 102, prev_close: 95 }
    const book = (coin) => ({ ...live(coin - 1000 + 90), positions: [AAPL, { ...AAPL, symbol: 'BTCUSD', shares: 1 }], prices: { AAPL: AT_104, BTCUSD: { price: coin, day_close: coin, prev_close: 1000, asset_class: 'crypto', market_session: 'regular' } } })
    const { container, rerender } = render(hero(book(1000)))
    stay(rerender, '2026-12-18T21:09:00Z', book(1000)); stay(rerender, '2026-12-18T21:12:00Z', book(1100))
    expect(container.querySelector('header')).toHaveTextContent(/\+\$170\.00.*\+\$20\.00/)
    expect(along(container, 5)).toEqual(['+$100.00 9:30 AM', '+$170.00 3:55 PM', '+$190.00 4:00 PM', '+$190.00 4:05 PM', '+$190.00 4:12 PM'])
  })
  it('an option sold draws no step: what was noted until then was of another book', () => {
    now('2026-12-18T18:00:30Z')
    mockToday = { series: SHARES.slice(0, 2), readAt: Date.now() / 1000, loading: false, failedSymbols: [] }
    const { container, rerender } = render(hero({ ...live(350, 300), options: [CALL] }))
    stay(rerender, '2026-12-18T18:04:30Z', { ...live(350, 300), options: [CALL] }); stay(rerender, '2026-12-18T18:06:30Z', { ...live(360, 300), options: [CALL] })
    // $300 since 9:30, evenly until 1:04 PM, when it was noted last
    expect(along(container, 3)).toEqual(['+$57.01 9:30 AM', '+$350.00 1:00 PM', '+$360.00 1:06 PM'])
    rerender(hero({ ...live(60), options: [] }))
    expect(along(container, 2)).toEqual(['+$50.00 9:30 AM', '+$60.00 1:06 PM'])
  })
  it('what an option made that was bought today begins with its fill', () => {
    now('2026-12-18T18:00:30Z')
    mockToday = { series: SHARES.slice(0, 2), readAt: Date.now() / 1000, loading: false, failedSymbols: [] }
    const summary = live(350, 300).liveSummary
    const { container } = render(hero({ liveSummary: { ...summary, optionsFrom: Date.parse('2026-12-18T17:00:00Z') / 1000 }, options: [CALL] }))
    expect(along(container, 2)).toEqual(['+$50.00 9:30 AM', '+$350.00 1:00 PM'])
  })
  it.each([
    ['before the first price', { prices: {} }, false],
    ['while nobody knows the close before', { prices: { AAPL: { price: 102 } } }, false],
    ['in the background, where only the stream speaks', {}, true],
  ])('%s nothing is noted: "Today" is not whole then, and the line is', (_, props, hidden) => {
    now('2026-12-18T18:00:30Z')
    const away = vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden)
    mockToday = { series: SHARES.slice(0, 2), readAt: Date.now() / 1000, loading: false, failedSymbols: [] }
    const { container, rerender } = render(hero({ ...live(0), ...props }))
    stay(rerender, '2026-12-18T18:04:30Z', { ...live(0), ...props })
    away.mockReturnValue(false)
    stay(rerender, '2026-12-18T18:06:30Z', live(55))
    expect(along(container, 2)).toEqual(['+$50.00 9:30 AM', '+$55.00 1:06 PM'])
  })
  it('it is made of what the broker sent, as its value is, and not of what was typed in beside it', () => {
    now('2026-12-18T18:00:30Z')
    render(hero({ ...live(50), positions: [AAPL, { ...AAPL, symbol: 'TTT', source: 'manual' }], options: [CALL, { ...CALL, id: 'o2', source: 'moved' }] }))
    expect(mockAsked).toMatchObject({ account: 'a1', positions: [AAPL], options: [CALL], enabled: true })
  })
})

// ── RH extended-hours split (After-Hours / Overnight) ───────────────────────
describe('extended-hours hero rows', () => {
  afterEach(() => { vi.useRealTimers() })
  const positions = [
    { symbol: 'AAPL', side: 'Long', shares: 10, entryPrice: 100, entryDate: '2026-06-01', source: 'broker' },
  ]

  it('post-market: Today freezes at the close and After hours gets its own line', () => {
    const prices = {
      AAPL: {
        price: 112, ext_price: 112, ext_session: 'post_market',
        day_close: 110, prev_close: 108,
      },
    }
    render(
      <BrokerAccountHero
        full
        account={brokerAccount}
        aggregates={aggregates}
        liveSummary={{ netLiq: 14632, today: 40, todayPct: 0.003 }}
        positions={positions}
        prices={prices}
      />,
    )
    // Today (frozen regular leg) = 10 × (110 − 108) = +$20.00 AND
    // After hours = 10 × (112 − 110) = +$20.00 — one line each.
    expect(screen.getAllByText(/\+\$20\.00/)).toHaveLength(2)
    expect(screen.getByText('Today', { selector: 'span span' })).toBeInTheDocument()
    expect(screen.getByText('After hours')).toBeInTheDocument()
  })

  it('at the weekend what was bought on Friday counts from its fill', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-19T17:00:00Z'))
    const prices = { AAPL: { price: 102, ext_price: 102, ext_session: 'post_market', day_close: 102, prev_close: 95 } }
    render(
      <BrokerAccountHero full account={brokerAccount} aggregates={aggregates} liveSummary={{ netLiq: 14632, today: 20, todayPct: 0.001 }}
        positions={[{ ...positions[0], entryDate: '2026-12-18' }]} prices={prices} />,
    )
    expect(screen.getByText(/\+\$20\.00/)).toBeInTheDocument()      // with the calendar day: +$70.00, from Thursday's close
    expect(screen.queryByText(/\$70\.00/)).toBeNull()
  })

  it('REFUSES the split when the hero is composed from the brokers own marks', () => {
    // Closed session + a sync covering that close ⇒ the hero mirrors the
    // broker (useBrokerMarkPreference). The split's legs come from OUR
    // vendor's day_close/ext_price, so applying them under a broker-marked
    // headline puts two vendors in one line — and we do not model the
    // broker's own after-hours at all (measured 2026-08-29: our ext prices
    // gave -$30.71 where Robinhood showed +$2.28). Today stays whole.
    const prices = {
      AAPL: {
        price: 112, ext_price: 112, ext_session: 'post_market',
        day_close: 110, prev_close: 108,
      },
    }
    render(
      <BrokerAccountHero
        full
        account={brokerAccount}
        aggregates={aggregates}
        liveSummary={{ netLiq: 14632, today: 40, todayPct: 0.003 }}
        positions={positions}
        prices={prices}
        preferBrokerMarks
      />,
    )
    expect(screen.queryByText('After hours')).toBeNull()
    // Today is the whole live-summary move, not the frozen +$20.00 leg.
    expect(screen.getByText(/\+\$40\.00/)).toBeInTheDocument()
    expect(screen.queryByText(/\+\$20\.00/)).toBeNull()
  })

  it('SHOWS which moment the number is from when it is not all live', () => {
    // A number the member cannot account for reads as broken whatever its
    // size — that was the whole 2026-08-29 complaint. This is the line that
    // answers it, and a formatter nothing renders is not a feature.
    render(
      <BrokerAccountHero
        full
        account={brokerAccount}
        aggregates={aggregates}
        liveSummary={{
          netLiq: 9726.10, today: -10, todayPct: -0.001,
          vintage: { basis: 'broker', session: '2026-08-28', conflicts: [],
                     components: { live: 0, broker: 5, cost: 0 } },
        }}
        positions={positions}
        prices={{}}
        preferBrokerMarks
      />,
    )
    expect(screen.getByText('As of Fri Aug 28 close')).toBeInTheDocument()
  })

  it('says NOTHING on an all-live book — a label on every screen is noise', () => {
    render(
      <BrokerAccountHero
        full
        account={brokerAccount}
        aggregates={aggregates}
        liveSummary={{
          netLiq: 9726.10, today: -10, todayPct: -0.001,
          vintage: { basis: 'live', session: null, conflicts: [],
                     components: { live: 5, broker: 0, cost: 0 } },
        }}
        positions={positions}
        prices={{}}
      />,
    )
    expect(screen.queryByText(/As of .* close/)).toBeNull()
    expect(screen.queryByText(/broker's/)).toBeNull()
  })

  it('pre-market: the single change line relabels to Overnight', () => {
    const prices = {
      AAPL: { price: 111, ext_price: 111, ext_session: 'pre_market', prev_close: 108 },
    }
    render(
      <BrokerAccountHero
        full
        account={brokerAccount}
        aggregates={aggregates}
        liveSummary={{ netLiq: 14632, today: 30, todayPct: 0.002 }}
        positions={positions}
        prices={prices}
      />,
    )
    expect(screen.getByText(/Overnight/)).toBeInTheDocument()
    expect(screen.queryByText('After hours')).toBeNull()
    expect(screen.queryByText('Today', { selector: 'span span' })).toBeNull()   // only the period menu says it
  })

  it('regular session: unchanged single Today line', () => {
    const prices = { AAPL: { price: 111, prev_close: 108 } }
    render(
      <BrokerAccountHero
        full
        account={brokerAccount}
        aggregates={aggregates}
        liveSummary={{ netLiq: 14632, today: 30, todayPct: 0.002 }}
        positions={positions}
        prices={prices}
      />,
    )
    expect(screen.getByText('Today', { selector: 'span span' })).toBeInTheDocument()
    expect(screen.queryByText('After hours')).toBeNull()
    expect(screen.queryByText(/Overnight/)).toBeNull()
  })
})
