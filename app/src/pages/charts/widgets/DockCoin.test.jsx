import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'

const reads = []
const CARD = {
  symbol: 'PEPEUSD', asset_class: 'crypto', name: 'Pepe', rank: 41, market_cap: '$1.62B', supply: 4.2e14, price: 0.0000038427,
  fifty_two_week_high: 0.00001, fifty_two_week_low: 0.000002, avg_dollar_vol: 2.0e8, rsi14: 44.4, adr_pct: 6.1,
  changes: { '1w': -3.2, '1m': 12.5, '3m': null, ytd: -40.1, '1y': -55 }, pct_vs_sma50: 1.2, pct_vs_sma200: -20,
}
vi.mock('../../../hooks/useMobileSWR', () => ({ default: (key) => { if (key) reads.push(key); return { data: CARD, isLoading: false } } }))
vi.mock('../../../components/CompanyLogo', () => ({ default: () => null }))

import DockProfile from './DockProfile'
import { companyTabFor, companyTabsFor } from './chartDock'
import { panelKeys } from './dockPrefetch'

beforeEach(() => { reads.length = 0 })

describe('a coin in the Company panel', () => {
  it('shows its own card, from one read, with none of a company’s questions', () => {
    render(<DockProfile sym="PEPEUSD" />)
    expect(screen.getByText('Pepe')).toBeTruthy()
    expect(screen.getByText('Crypto · #41 by market cap')).toBeTruthy()
    expect(screen.getByText('$1.62B')).toBeTruthy()
    expect(screen.getByText('$0.00001000')).toBeTruthy()
    expect(screen.getByText('-61.6%')).toBeTruthy()       // off its 52-week high, from the price beside it
    expect(screen.getByText('+12.5%')).toBeTruthy()
    expect(screen.queryByText(/Revenue|P\/E|Earnings|Debt/)).toBeNull()
    expect(new Set(reads)).toEqual(new Set(['/api/fundamentals-full/PEPEUSD']))
  })
  it('has an overview and news, and a tab it lacks opens the overview', () => {
    expect(companyTabsFor('ETHUSD').map((t) => t.key)).toEqual(['overview', 'news'])
    expect(companyTabFor('ETHUSD', 'earnings')).toBe('overview')
    expect(companyTabFor('ETHUSD', 'news')).toBe('news')
    expect(companyTabFor('NVDA', 'earnings')).toBe('earnings')
    expect(panelKeys('ETHUSD')).toEqual(['/api/fundamentals-full/ETHUSD'])
    expect(panelKeys('NVDA')).toHaveLength(5)
  })
})
