import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const week = vi.hoisted(() => ({ value: null, asked: [] }))
const day = vi.hoisted(() => ({ value: null, asked: [] }))
vi.mock('../hooks/useJ2CoachReviews', () => ({ default: (id) => { week.asked.push(id); return week.value } }))
vi.mock('../hooks/useJ2EODRecaps', () => ({ default: (id) => { day.asked.push(id); return day.value } }))
vi.mock('../components/CompassReview', () => ({ default: ({ review, accountId, onFeedback, onRegenerate, onForget }) => (
  <div data-testid="review" data-id={review.id} data-account={accountId}>
    <button onClick={() => onFeedback('up')}>up</button><button onClick={onRegenerate}>again</button><button onClick={onForget}>forget</button>
  </div>) }))
vi.mock('../components/EODRecap', () => ({ default: ({ recap }) => <div data-testid="recap" data-id={recap.id} /> }))

import { WeekReview, DayRecap, WORDS } from './CoachReads'
import { BOUND_PARTS } from './PartWidget'
import { PARTS } from './parts'

const hook = (key, list, more = {}) => ({ [key]: list, isLoading: false, error: null, regenerate: vi.fn(() => Promise.resolve()), feedback: vi.fn(), forget: vi.fn(), ...more })
const draw = el => render(<MemoryRouter>{el}</MemoryRouter>)
afterEach(() => { cleanup(); week.asked.length = 0; day.asked.length = 0 })

describe('what Compass wrote, on a board', () => {
  it('shows the latest weekly review only, for the chosen account, with its own controls wired', () => {
    week.value = hook('reviews', [{ id: 'r-new' }, { id: 'r-old' }])
    draw(<WeekReview accountId="acc-1" />)
    const shown = screen.getAllByTestId('review')
    expect(shown.map(n => n.dataset.id)).toEqual(['r-new'])
    expect(shown[0].dataset.account).toBe('acc-1')
    expect(week.asked).toContain('acc-1')
    fireEvent.click(screen.getByText('up')); fireEvent.click(screen.getByText('again')); fireEvent.click(screen.getByText('forget'))
    expect(week.value.feedback).toHaveBeenCalledWith('r-new', 'up')
    expect(week.value.regenerate).toHaveBeenCalledWith('r-new')
    expect(week.value.forget).toHaveBeenCalledWith('r-new')
  })

  it('a rewrite that fails does not throw out of the widget', async () => {
    week.value = hook('reviews', [{ id: 'r1' }], { regenerate: vi.fn(() => Promise.reject(new Error('429'))) })
    draw(<WeekReview accountId="acc-1" />)
    fireEvent.click(screen.getByText('again'))
    await Promise.resolve()
    expect(screen.getByTestId('review')).toBeTruthy()
  })

  it('says what is missing and points at Compass: none yet, loading, unreadable', () => {
    week.value = hook('reviews', [])
    const a = draw(<WeekReview accountId="acc-1" />)
    expect(screen.getByText(WORDS.weekNone, { exact: false })).toBeTruthy()
    expect(screen.getByRole('link', { name: WORDS.open }).getAttribute('href')).toBe('/journal/compass')
    a.unmount()
    week.value = hook('reviews', [], { isLoading: true })
    const b = draw(<WeekReview accountId="acc-1" />)
    expect(screen.getByRole('status').textContent).toBe(WORDS.loading)
    expect(screen.queryByRole('link')).toBeNull()
    b.unmount()
    week.value = hook('reviews', [], { error: new Error('403') })
    draw(<WeekReview accountId="acc-1" />)
    expect(screen.getByText(WORDS.failed, { exact: false })).toBeTruthy()
    expect(screen.queryByText(WORDS.weekNone, { exact: false })).toBeNull()
  })

  it('the day recap is the latest recap, with its own empty sentence', () => {
    day.value = hook('recaps', [{ id: 'd2' }, { id: 'd1' }])
    const a = draw(<DayRecap accountId="acc-9" />)
    expect(screen.getAllByTestId('recap').map(n => n.dataset.id)).toEqual(['d2'])
    expect(day.asked).toContain('acc-9')
    a.unmount()
    day.value = hook('recaps', [])
    draw(<DayRecap accountId="acc-9" />)
    expect(screen.getByText(WORDS.dayNone, { exact: false })).toBeTruthy()
  })

  it('both are in the picker and both are drawn', () => {
    for (const part of ['week-review', 'day-recap']) {
      expect(BOUND_PARTS).toContain(part)
      expect(PARTS.filter(p => p.part === part)).toHaveLength(1)
    }
    for (const s of Object.values(WORDS)) expect(s).not.toMatch(/—/)
  })
})
