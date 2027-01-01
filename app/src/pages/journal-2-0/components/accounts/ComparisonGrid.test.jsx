import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import ComparisonGrid from './ComparisonGrid'

const ACCOUNT = { id: 'a', name: 'Main', color: 'teal', currentBalance: 26000, totalReturn: 0.04, totalPnl: 1000, tradeCount: 20, winRate: 0.55, profitFactor: 1.5, avgWin: 150, avgLoss: -80, expectancy: 50, maxDrawdown: -200, maxDrawdownPct: -0.01 }
const said = (name) => screen.getByRole('row', { name: new RegExp(`^${name}`) }).textContent

describe('the accounts side by side', () => {
  // The same numbers as on the boards, so under the same names (board/catalogue.json). Until 2026-12-31: "P&L" and "Average per trade".
  it('the total after fees and what an average trade makes have the names they have everywhere', () => {
    render(<ComparisonGrid accounts={[ACCOUNT]} />)
    expect(screen.getAllByRole('rowheader').map((h) => h.textContent)).toEqual(['Balance', 'Return', 'Net P&L', 'Trades', 'Win rate', 'Profit factor', 'Average win', 'Average loss', 'Expectancy', 'Max drawdown'])
    expect(said('Net P&L')).toBe('Net P&L+$1,000.00')
    expect(said('Expectancy')).toBe('Expectancy+$50.00')
    expect(screen.getByRole('rowheader', { name: 'Expectancy' })).toHaveAttribute('title', 'What an average trade makes, after fees')
  })
})
