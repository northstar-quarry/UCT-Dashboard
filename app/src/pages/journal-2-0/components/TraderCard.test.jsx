import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import TraderCard from './TraderCard'

const trader = { traderId: 'u1', trader: 'Ada L', isMe: false, tradeCount: 12, wins: 7, losses: 4, bes: 1,
  winRate: 63.6, avgRMultiple: 0.8, avgPnlPercent: 1.2, avgHoldDays: 3, profitFactor: 2.25,
  firstTradeDate: '2026-10-01', lastTradeDate: '2026-11-20' }

describe('TraderCard', () => {
  it('names its profit factor as the percent one, apart from the Journal profit factor in dollars', () => {
    render(<TraderCard trader={trader} onClick={() => {}} />)
    const label = screen.getByText('Profit factor (%)')
    expect(label.getAttribute('title')).toMatch(/No dollar amounts are shared/)
    expect(label.parentElement.textContent).toContain('2.25')
    expect(screen.queryByText('Profit Factor')).toBeNull()
  })
})
