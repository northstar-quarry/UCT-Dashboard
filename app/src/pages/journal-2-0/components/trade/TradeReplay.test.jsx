/** TradeReplay — bar reveal, marker gating, running-P&L math. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, act, fireEvent, waitFor } from '@testing-library/react'
import TradeReplay from './TradeReplay'
import { buildTradeMarkers } from './tradePageModel'

// The chart (the member's main chart, ReplayChart.jsx) as a stand-in that keeps what it is handed.
const chart = vi.hoisted(() => ({ props: null, all: [] }))
vi.mock('../notebook/ReplayChart', () => ({ default: (props) => { chart.props = props; chart.all.push(props); return <div data-testid="replay-chart" /> } }))

// Daily bars around a 2-day hold: entry 08-04, exit 08-05.
const BARS = [
  { t: '2026-08-03', o: 100, h: 102, l: 99, c: 101 },
  { t: '2026-08-04', o: 101, h: 105, l: 100, c: 104 },   // entry bar
  { t: '2026-08-05', o: 104, h: 110, l: 103, c: 109 },   // exit bar
  { t: '2026-08-06', o: 109, h: 111, l: 107, c: 108 },
]
const TRADE = {
  symbol: 'NVDA', side: 'Long', shares: 10,
  entryPrice: 101, exitPrice: 109, holdDays: 30,          // holdDays>5 → daily tier
  entryDate: '2026-08-04T14:30:00Z', exitDate: '2026-08-05T19:00:00Z',
}

beforeEach(() => {
  chart.props = null
  global.fetch = vi.fn(() => Promise.resolve({
    ok: true, json: () => Promise.resolve({ bars: BARS }),
  }))
})

describe('TradeReplay', () => {
  it('loads bars, states the tier honestly, and starts playing', async () => {
    render(<TradeReplay trade={TRADE} onClose={() => {}} />)
    expect(await screen.findByText('daily bars')).toBeInTheDocument()
    // real timers: playback may already have finished → Pause OR Restart
    expect(screen.getByText(/Pause|Restart|Play/)).toBeInTheDocument()
  })

  it('markers appear only once playback REACHES entry/exit; P&L is side-aware', async () => {
    render(<TradeReplay trade={TRADE} onClose={() => {}} />)
    const scrub = await screen.findByLabelText('Replay position')

    // (the position and the clock start in the render that shows the slider, so a scrub is always the last word)
    await screen.findByTestId('replay-chart')

    // Scrub to just the first (pre-entry) bar → no markers, "Before entry".
    act(() => { fireEvent.change(scrub, { target: { value: '1' } }) })
    expect(chart.props.markers).toEqual([])
    expect(screen.getByText('Before entry')).toBeInTheDocument()
    // Past the entry bar → BUY marker + open P&L off that bar's close:
    // (104 − 101) × 10 = +$30
    act(() => { fireEvent.change(scrub, { target: { value: '2' } }) })
    expect(chart.props.markers).toHaveLength(1)
    expect(screen.getByText(/\+\$30\.00/)).toBeInTheDocument()
    // Past the exit bar → both markers + realized (109 − 101) × 10 = +$80
    act(() => { fireEvent.change(scrub, { target: { value: '3' } }) })
    expect(chart.props.markers).toHaveLength(2)
    expect(screen.getByText(/\+\$80\.00 realized/)).toBeInTheDocument()
  })

  it('ends on the result its page shows, after fees', async () => {
    render(<TradeReplay trade={{ ...TRADE, pnlDollar: 80, fees: 1.5, pnlDollarNet: 78.5 }} onClose={() => {}} />)
    const scrub = await screen.findByLabelText('Replay position')
    act(() => { fireEvent.change(scrub, { target: { value: '4' } }) })
    expect(screen.getByText('+$78.50 realized')).toBeInTheDocument()
  })

  // ⚰️ A short was drawn as a long one: an up arrow in the buy colour where it was sold, against the chart on the same page.
  it.each([['Long', 'Win'], ['Long', 'Loss'], ['Short', 'Win'], ['Short', 'Loss'], ['Short', 'BE']])('marks a %s that ended as %s as the page\'s own chart does', async (side, result) => {
    const trade = { ...TRADE, side, result }
    render(<TradeReplay trade={trade} onClose={() => {}} />)
    const scrub = await screen.findByLabelText('Replay position')
    await screen.findByTestId('replay-chart')
    act(() => { fireEvent.change(scrub, { target: { value: '4' } }) })
    const look = (m) => ({ position: m.position, shape: m.shape, color: m.color, word: m.text.split(' ')[0] })
    expect(chart.props.markers.map(look)).toEqual(buildTradeMarkers(trade, 'D').markers.map(look))
    expect(chart.props.markers.map((m) => m.text.split(' ')[1])).toEqual(['$101.00', '$109.00'])
  })

  it('window with no covering bars shows the honest error', async () => {
    global.fetch = vi.fn(() => Promise.resolve({
      ok: true, json: () => Promise.resolve({ bars: [] }),
    }))
    render(<TradeReplay trade={TRADE} onClose={() => {}} />)
    expect(await screen.findByText(/No bar history covers/)).toBeInTheDocument()
  })

  it('a 5-minute replay forces after-hours bars only for a trade really made then; a date-only trade (midnight UTC) does not', async () => {
    const day = new Date(Date.now() - 3 * 86400e3).toISOString().slice(0, 10)
    const five = Array.from({ length: 200 }, (_, i) => ({ t: Date.parse(`${day}T14:30:00Z`) / 1000 + i * 300, o: 1, h: 1, l: 1, c: 1 }))
    global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ bars: five }) }))
    const replay = async (entryDate, exitDate) => {
      const { unmount } = render(<TradeReplay trade={{ ...TRADE, holdDays: 0, entryDate, exitDate }} onClose={() => {}} />)
      await screen.findByTestId('replay-chart')
      const { extended } = chart.props
      unmount()
      return extended
    }
    expect(await replay(`${day}T15:00:00Z`, `${day}T18:00:00Z`)).toBeNull()        // regular hours: the member's own setting
    expect(await replay(`${day}T15:00:00Z`, `${day}T23:00:00Z`)).toBe(true)        // sold after the close
    expect(await replay(`${day}T00:00:00+00:00`, null)).toBeNull()                 // logged with a date and no time
  })
})
