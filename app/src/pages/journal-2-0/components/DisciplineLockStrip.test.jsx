/**
 * The trading lock, said once on a screen: one line with every reason, and nothing at all when there is no lock.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'

const { lockState, navSpy, accountsAsked } = vi.hoisted(() => ({
  lockState: { current: null },
  navSpy: vi.fn(),
  accountsAsked: [],
}))

vi.mock('../hooks/useJ2DisciplineState', () => ({
  default: (accountId) => { accountsAsked.push(accountId); return { state: lockState.current } },
}))
vi.mock('react-router-dom', () => ({ useNavigate: () => navSpy }))

import DisciplineLockStrip from './DisciplineLockStrip'
import DisciplineLockBanner from './DisciplineLockBanner'
import { endsIn } from './disciplineLockWords'

beforeEach(() => {
  lockState.current = null
  navSpy.mockReset()
  accountsAsked.length = 0
})

describe('DisciplineLockStrip', () => {
  it('when the account is locked it says so once, with every reason, and one way to Compass', () => {
    lockState.current = {
      locked: true,
      reasons: [
        { type: 'daily_loss', message: 'Daily loss cap hit.' },
        { type: 'cooling_off', message: 'Cooling off after three losses.' },
      ],
    }
    render(<DisciplineLockStrip accountId="a1" />)
    const region = screen.getByRole('region', { name: 'Trade entry locked' })
    expect(within(region).getByRole('status').textContent).toBe('Trade entry locked. Daily loss cap hit. Cooling off after three losses.')
    expect(accountsAsked.at(-1)).toBe('a1')
    fireEvent.click(within(region).getByRole('button', { name: 'Open Compass' }))
    expect(navSpy).toHaveBeenCalledWith('/journal/compass')
  })

  it('dollars in a reason carry the privacy mask', () => {
    lockState.current = { locked: true, reasons: [{ type: 'daily_loss', message: 'You are down $612 today' }] }
    const { container } = render(<DisciplineLockStrip accountId="a1" />)
    expect(container.querySelector('[data-private]').textContent).toBe('$612')
  })

  it('a reason with an end says when it ends', () => {
    const unlockAt = new Date(Date.now() + 5 * 60 * 1000 + 30 * 1000).toISOString()
    lockState.current = { locked: true, reasons: [
      { type: 'daily_loss', message: 'Down 1.23% today (limit 1%)' }, { type: 'cooling_off', message: 'Cooling off after loss (30 min)', unlockAt },
    ] }
    render(<DisciplineLockStrip accountId="a1" />)
    expect(screen.getByRole('status').textContent).toBe('Trade entry locked. Down 1.23% today (limit 1%). Cooling off after loss (30 min), ends in 6 min.')
  })

  it.each([
    ['no state yet', null],
    ['not locked', { locked: false, reasons: [] }],
    ['locked with no reasons listed', { locked: true }],
  ])('renders nothing when there is %s', (_, state) => {
    lockState.current = state
    const { container } = render(<DisciplineLockStrip accountId="a1" />)
    expect(container.innerHTML).toBe('')
  })
})

describe('when a lock ends, in words', () => {
  const now = Date.parse('2026-12-28T15:00:00Z')
  const at = (minutes) => new Date(now + minutes * 60000).toISOString()
  it.each([[0.4, 'in 1 min'], [12, 'in 12 min'], [60, 'in 1 h'], [200, 'in 3 h 20 min'], [2261, 'in 37 h 41 min'], [2880, 'in 2 days'], [-1, null]])('%s minutes: %s', (minutes, words) => {
    expect(endsIn(at(minutes), now)).toBe(words)
  })
  it('names no time it was not given', () => { expect(endsIn(null, now)).toBeNull() })
})

describe('the lock in a log form', () => {
  const state = { locked: true, reasons: [{ type: 'daily_loss', message: 'Down 1.23% today (limit 1%)' }, { type: 'cooling_off', message: 'Cooling off after loss (30 min)' }] }
  it('has a line for each reason and the way past it, then says that it is on', () => {
    const arm = vi.fn()
    const { rerender } = render(<DisciplineLockBanner state={state} overrideArmed={false} onArmOverride={arm} />)
    expect(screen.getByRole('alert').textContent).toBe('Trade entry lockedDown 1.23% today (limit 1%).Cooling off after loss (30 min).Override')
    fireEvent.click(screen.getByRole('button', { name: 'Override' }))
    expect(arm).toHaveBeenCalledTimes(1)
    rerender(<DisciplineLockBanner state={state} overrideArmed onArmOverride={arm} />)
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText('Override is on. Save will log it anyway.')).toBeInTheDocument()
  })
  it('is not there when nothing is locked', () => {
    const { container } = render(<DisciplineLockBanner state={{ locked: false, reasons: [] }} />)
    expect(container.innerHTML).toBe('')
  })
})
