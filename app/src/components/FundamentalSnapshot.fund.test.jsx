// A fund has no sales, margins or balance sheet: SPY's description page drew all three groups full of
// dashes and a composite scored on two readings (2026-12-23). The server marks the fund; the card
// keeps what is measured from its price and says why the rest is not there.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

const read = vi.hoisted(() => ({ data: null }))
vi.mock('../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: read.data, isLoading: false }) }))
import FundamentalSnapshot from './FundamentalSnapshot'

afterEach(cleanup)

const SPY = {
  sym: 'SPY', name: 'State Street SPDR S&P 500 ETF Trust', about: 'The trust holds the stocks of the index.',
  composite: 53, components: { eps: null, rs: 61, growth: null, value: null, smr: null, accdis: 'D', sponsorship: 'D' },
  checkup: [
    { label: 'ROE ≥ 17%', status: 'neutral', value: '—' },
    { label: 'Within 15% of 52-wk high', status: 'pass', value: '94% of high' },
  ],
  metrics: { pe_trailing: 22.28 }, method: 'Percentile v2',
}

describe('FundamentalSnapshot for a fund', () => {
  it('keeps the price readings and leaves the company blocks out', () => {
    read.data = { ...SPY, not_applicable: 'fund', reason: 'SPY is a fund' }
    render(<FundamentalSnapshot sym="SPY" />)
    expect(screen.getByTestId('snapshot-fund-about')).toHaveTextContent('The trust holds the stocks')
    expect(screen.getByText('Rel Str')).toBeTruthy()
    expect(screen.getByText('94% of high')).toBeTruthy()
    for (const gone of ['UCT Composite', 'Balance Sheet', 'Valuation', 'EPS', 'Sponsor', 'ROE ≥ 17%']) {
      expect(screen.queryByText(gone)).toBeNull()
    }
    expect(document.body.textContent).not.toContain('—')
    expect(screen.getByTestId('snapshot-fund')).toBeTruthy()
  })

  it('a company is drawn as before', () => {
    read.data = SPY
    render(<FundamentalSnapshot sym="X" />)
    for (const there of ['UCT Composite', 'Balance Sheet', 'Valuation', 'EPS', 'Sponsor', 'ROE ≥ 17%']) {
      expect(screen.getAllByText(there, { exact: false }).length).toBeGreaterThan(0)
    }
    expect(screen.queryByTestId('snapshot-fund')).toBeNull()
    expect(screen.queryByTestId('snapshot-fund-about')).toBeNull()
  })
})
