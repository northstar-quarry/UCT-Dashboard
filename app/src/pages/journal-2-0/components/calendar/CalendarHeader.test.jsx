import { fireEvent, render, screen } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import CalendarHeader from './CalendarHeader'

const base = {
  view: 'month', year: 2026, month: 6, week: undefined,
  totals: null, mode: 'pct',
  onViewChange: () => {}, onPeriodChange: () => {}, onModeChange: () => {},
  onBasisChange: () => {},
}

describe('CalendarHeader basis toggle', () => {
  it('shows the basis dropdown when showBasisToggle is true', () => {
    render(<CalendarHeader {...base} showBasisToggle basis="account" />)
    expect(screen.getByRole('button', { name: 'P&L basis: Account balance' })).toBeInTheDocument()
  })

  it('hides the basis dropdown when showBasisToggle is false', () => {
    render(<CalendarHeader {...base} showBasisToggle={false} basis="closed" />)
    expect(screen.queryByRole('button', { name: /^P&L basis/ })).toBeNull()
  })
})

// UCT Signature: the view and the colouring are dropdowns, never a row of pills.
describe('CalendarHeader choices are dropdowns', () => {
  it('names the current view and colouring, and a pick reports its key', async () => {
    const onViewChange = vi.fn()
    const onModeChange = vi.fn()
    render(<CalendarHeader {...base} onViewChange={onViewChange} onModeChange={onModeChange} />)
    expect(screen.queryByRole('radiogroup')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Calendar view: Month' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Week' }))
    expect(onViewChange).toHaveBeenCalledWith('week')
    fireEvent.click(screen.getByRole('button', { name: 'Color by: Percent' }))
    fireEvent.click(await screen.findByRole('option', { name: 'R multiple' }))
    expect(onModeChange).toHaveBeenCalledWith('r')
  })
})

describe('CalendarHeader when the calendar did not load', () => {
  const figures = (c) => [...c.querySelectorAll('[class*=statValue]')].map((e) => e.textContent)
  it('shows a dash for every figure: a 0 would say there were no trades', () => {
    const { container } = render(<CalendarHeader {...base} unread />)
    expect(figures(container)).toEqual(['—', '—', '—', '—', '—', '—'])
  })
  it('CONTROL: a month that was read and holds nothing still says 0', () => {
    const { container } = render(<CalendarHeader {...base} />)
    expect(figures(container).slice(1, 4)).toEqual(['0', '0', '0'])
  })
})
