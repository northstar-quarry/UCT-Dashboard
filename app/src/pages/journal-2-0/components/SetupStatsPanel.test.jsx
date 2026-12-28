import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import SetupStatsPanel from './SetupStatsPanel'

const STATS = { setup: 'Bull Flag', tradeCount: 12, winCount: 5, lossCount: 6, beCount: 1, winRate: 0.4545, avgR: 1.21, totalR: 14.78, totalPnlDollar: 4250, lastFive: ['W', 'L', 'L', 'W', 'B'] }
const facts = () => Object.fromEntries([...document.querySelectorAll('dl > div')].map((d) => [d.querySelector('dt').textContent, d.querySelector('dd')]))
const words = () => Object.fromEntries(Object.entries(facts()).map(([k, dd]) => [k, dd.textContent]))

describe('SetupStatsPanel', () => {
  it('renders nothing when stats is undefined (loading) or null (no setup picked)', () => {
    const { container, rerender } = render(<SetupStatsPanel stats={undefined} />)
    expect(container.firstChild).toBeNull()
    rerender(<SetupStatsPanel stats={null} />)
    expect(container.firstChild).toBeNull()
  })

  it('a setup without a closed trade says so, and shows no figures', () => {
    render(<SetupStatsPanel stats={{ setup: 'Bull Flag', tradeCount: 0, lastFive: [] }} />)
    expect(screen.getByRole('group', { name: 'Your record on Bull Flag' }).textContent).toBe('You have no closed trades on Bull Flag yet.')
  })

  it('the record in one block: the win rate with its count, the averages, the result masked, the last five', () => {
    render(<SetupStatsPanel stats={STATS} />)
    expect(screen.getByRole('group', { name: 'Your record on Bull Flag' }).querySelector('p').textContent).toBe('Your record on Bull Flag: 12 trades')
    expect(words()).toEqual({ 'Win rate': '45% (5 of 11)', Average: '+1.21R', 'In all': '+$4,250.00', 'In R': '+14.78R', 'Last 5': 'WLLWB' })
    expect(facts()['In all']).toHaveAttribute('data-private')
    expect(facts()['Win rate']).not.toHaveAttribute('data-private')
    expect(facts()['Last 5']).toHaveAccessibleName('Last 5 trades: win, loss, loss, win, break-even')
  })

  it('too few trades to judge: the count in place of a rate, the average without a colour, and the words', () => {
    render(<SetupStatsPanel stats={{ ...STATS, tradeCount: 3, winCount: 2, lossCount: 0, beCount: 1, winRate: 1, lastFive: ['W'] }} />)
    expect(words()['Win rate']).toBe('2 of 2')
    expect(facts().Average).not.toHaveAttribute('data-tone')
    expect(screen.getByText(/^too few to judge$/i)).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('100%')
    expect(words()).toHaveProperty('Last one', 'W')
  })

  it('what is not known is a dash, never a zero', () => {
    render(<SetupStatsPanel stats={{ ...STATS, avgR: null, totalR: null, totalPnlDollar: null, winRate: null, winCount: 0, lossCount: 0 }} />)
    expect(words()).toMatchObject({ 'Win rate': '—', Average: '—', 'In all': '—' })
    expect(words()).not.toHaveProperty('In R')
  })

  it('names an A+ setup when isAPlus is true, and only then', () => {
    const { rerender } = render(<SetupStatsPanel stats={{ setup: 'X', tradeCount: 0, lastFive: [] }} isAPlus />)
    expect(screen.getByText('A+ setup')).toBeInTheDocument()
    rerender(<SetupStatsPanel stats={{ setup: 'X', tradeCount: 0, lastFive: [] }} />)
    expect(screen.queryByText('A+ setup')).toBeNull()
  })
})
