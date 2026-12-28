import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'

vi.mock('../../../hooks/useRealtimePrices', () => ({ default: vi.fn() }))
vi.mock('../../../hooks/useHeaderQuote', async () => { const { default: rt } = await import('../../../hooks/useRealtimePrices'); return { default: (s) => rt([s])?.prices?.[s] || null } })
vi.mock('../../../hooks/useRealtimeBarPrices', () => ({
  default: vi.fn(() => ({})),
  pickFreshPrice: (a, b) => a?.price ?? b?.price ?? null,
}))
vi.mock('../WorkspaceContext', () => ({ useWorkspace: () => ({ chartsTheme: 'dark' }) }))

import useRealtimePrices from '../../../hooks/useRealtimePrices'
import ChartDayGain from './ChartDayGain'

describe('ChartDayGain', () => {
  beforeEach(() => vi.clearAllMocks())

  it('uses the feed change_pct, not (live − prevClose) which reads 0.00% on weekends', () => {
    // Weekend: the streamed live price sits AT the prev close → (live − prevClose)
    // would be 0.00%. The feed's server-computed change_pct is the real move.
    useRealtimePrices.mockReturnValue({
      prices: { ORKA: { price: 83.04, prev_close: 83.04, change_pct: 11.75, change: 9.66 } },
    })
    render(<ChartDayGain sym="ORKA" />)
    expect(screen.getByText(/\+9\.66 \(\+11\.75%\)/)).toBeInTheDocument()
  })

  it('falls back to (live − prevClose) when the feed has no change_pct', () => {
    useRealtimePrices.mockReturnValue({
      prices: { ORKA: { price: 92.70, prev_close: 83.04 } },
    })
    render(<ChartDayGain sym="ORKA" />)
    expect(screen.getByText(/\+9\.66 \(\+11\.63%\)/)).toBeInTheDocument()
  })

  it('pre-market: regular number FREEZES at the last session change, ignoring the live pre-market move', () => {
    // change_pct here is the LIVE pre-market move (Massive's day aggregate has rolled
    // to the new date) — the regular readout must IGNORE it and show prev_change_pct,
    // the last completed regular session's change. Ext box = ext_price (250) vs
    // prev_close (200) = +25%.
    useRealtimePrices.mockReturnValue({
      prices: { DDOG: {
        price: 200, prev_close: 200, ext_price: 250, ext_session: 'pre_market',
        change_pct: 5.0, prev_change: -4.5, prev_change_pct: -2.2,
      } },
    })
    render(<ChartDayGain sym="DDOG" />)
    expect(screen.getByText(/-4\.50 \(-2\.20%\)/)).toBeInTheDocument()   // last session, NOT +5%
    expect(screen.getByText('Pre')).toBeInTheDocument()
    expect(screen.getByText(/\+50\.00 \(\+25\.00%\)/)).toBeInTheDocument() // ext box
  })

  it('after-hours: regular number is today\'s frozen change; a Post box shows the after-hours move vs the 4pm close', () => {
    useRealtimePrices.mockReturnValue({
      prices: { DDOG: {
        price: 220, prev_close: 200, day_close: 220, ext_price: 209,
        ext_session: 'post_market', change_pct: 10, change: 20,
      } },
    })
    render(<ChartDayGain sym="DDOG" />)
    expect(screen.getByText(/\+20\.00 \(\+10\.00%\)/)).toBeInTheDocument()  // regular (frozen)
    expect(screen.getByText('Post')).toBeInTheDocument()
    expect(screen.getByText(/-11\.00 \(-5\.00%\)/)).toBeInTheDocument()     // ext box: 209 vs 220
  })

  it('regular hours: no extended-hours box', () => {
    useRealtimePrices.mockReturnValue({
      prices: { DDOG: { price: 210, prev_close: 200, change_pct: 5, change: 10, ext_session: null } },
    })
    // ⛔ (2026-12-01) the MARKET CLOCK pinned to regular hours (a Tuesday, 11:00 ET): the pill's hidden room follows the
    // clock too (review of #3327), so on the wall clock this read 'Pre' / 'Post' before 09:30 and after 16:00 ET
    render(<ChartDayGain sym="DDOG" now={() => new Date('2026-12-01T16:00:00Z')} />)
    expect(screen.getByText(/\+10\.00 \(\+5\.00%\)/)).toBeInTheDocument()
    expect(screen.queryByText('Pre')).toBeNull()
    expect(screen.queryByText('AH')).toBeNull()
  })
})

// ⚡ (2026-12-13, the flip's renders: 1.1 ms of an arrow flip) a leaf memo'd on its primitive props
describe('ChartDayGain: renders for its own inputs only', () => {
  it('M1 the row it sits in rendering again with the same props does not render it; a new symbol or colour does', () => {
    useRealtimePrices.mockReturnValue({ prices: { ORKA: { price: 83.04, prev_close: 83.04, change_pct: 11.75, change: 9.66 }, DDOG: { price: 1, prev_close: 1, change_pct: 1, change: 0.01 } } })
    const Host = ({ n, sym = 'ORKA', up = null }) => <div data-n={n}><ChartDayGain sym={sym} upOverride={up} downOverride={null} splitPct /></div>
    const { rerender } = render(<Host n={1} />)
    const calls = useRealtimePrices.mock.calls.length
    expect(calls, 'NON-VACUITY: its render asks its price hook').toBeGreaterThan(0)
    rerender(<Host n={2} />)
    rerender(<Host n={3} />)
    expect(useRealtimePrices.mock.calls.length, 'the same props: no render').toBe(calls)
    rerender(<Host n={4} sym="DDOG" />)
    expect(useRealtimePrices.mock.calls.length).toBeGreaterThan(calls)
    const c2 = useRealtimePrices.mock.calls.length
    rerender(<Host n={5} sym="DDOG" up="#00ff00" />)
    expect(useRealtimePrices.mock.calls.length).toBeGreaterThan(c2)
    expect(document.body.textContent).toContain('+0.01')
  })
})
