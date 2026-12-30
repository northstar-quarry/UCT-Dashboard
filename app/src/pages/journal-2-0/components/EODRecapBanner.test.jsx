import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
vi.mock('../lib/calendar', async (importOriginal) => ({ ...(await importOriginal()), todayET: () => '2026-12-28' }))
import EODRecapBanner from './EODRecapBanner'

// The running year is left out of a date in words, and the dates here are of 2026.
beforeEach(() => { vi.setSystemTime(new Date('2026-12-28T17:00:00Z')) })
afterEach(() => { vi.useRealTimers() })

describe('EODRecapBanner', () => {
  it.each([['2026-12-28', "Compass wrote today's recap."], ['2026-12-24', 'Compass wrote the recap of Dec 24.'], [undefined, "Compass wrote today's recap."]])('of %s it says "%s"', (day, words) => {
    render(<EODRecapBanner day={day} />)
    expect(screen.getByText(words)).toBeInTheDocument()
  })

  it('opens it, or puts it aside', () => {
    const onClick = vi.fn(), onDismiss = vi.fn()
    render(<EODRecapBanner day="2026-12-28" onClick={onClick} onDismiss={onDismiss} />)
    fireEvent.click(screen.getByRole('button', { name: 'Read it' }))
    expect([onClick.mock.calls.length, onDismiss.mock.calls.length]).toEqual([1, 0])
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect([onClick.mock.calls.length, onDismiss.mock.calls.length]).toEqual([1, 1])
  })
})
