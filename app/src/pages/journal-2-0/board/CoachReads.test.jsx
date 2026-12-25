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
import { lastClosedWeek } from '../lib/coachWeek'
import { todayET } from '../lib/calendar'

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

  it('says what is missing, and offers to write it now: none yet, loading, unreadable', async () => {
    const generate = vi.fn(() => Promise.resolve({}))
    week.value = hook('reviews', [], { generate })
    const a = draw(<WeekReview accountId="acc-1" />)
    expect(screen.getByText(WORDS.weekNone, { exact: false })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: WORDS.writeWeek }))
    expect(generate).toHaveBeenCalledWith(lastClosedWeek(todayET()))
    expect(await screen.findByRole('button', { name: WORDS.writeWeek })).toBeTruthy()
    a.unmount()
    week.value = hook('reviews', [], { isLoading: true })
    const b = draw(<WeekReview accountId="acc-1" />)
    expect(screen.getByRole('status').textContent).toBe(WORDS.loading)
    expect(screen.queryByRole('button')).toBeNull()
    b.unmount()
    week.value = hook('reviews', [], { error: new Error('403') })
    draw(<WeekReview accountId="acc-1" />)
    expect(screen.getByText(WORDS.failed, { exact: false })).toBeTruthy()
    expect(screen.queryByText(WORDS.weekNone, { exact: false })).toBeNull()
  })

  it('with nothing written, the sentence and its button stand together, with no empty row above them', () => {
    week.value = hook('reviews', [], { generate: vi.fn() })
    draw(<WeekReview accountId="acc-1" />)
    const none = screen.getByText(WORDS.weekNone).parentElement
    expect(none.children).toHaveLength(2)
    expect(none.contains(screen.getByRole('button', { name: WORDS.writeWeek }))).toBe(true)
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

  it('reaches the older ones, and offers to write only what is not written yet', () => {
    const week_start = lastClosedWeek(todayET())
    week.value = hook('reviews', [{ id: 'r3', week_start }, { id: 'r2', week_start: '2026-12-07' }, { id: 'r1', week_start: '2026-11-30' }])
    draw(<WeekReview accountId="acc-1" />)
    expect(screen.queryByRole('button', { name: WORDS.writeWeek })).toBeNull()
    expect(screen.getByRole('button', { name: 'Newer' }).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Older' }))
    expect(screen.getByTestId('review').dataset.id).toBe('r2')
    fireEvent.click(screen.getByRole('button', { name: 'Older' }))
    expect(screen.getByTestId('review').dataset.id).toBe('r1')
    expect(screen.getByRole('button', { name: 'Older' }).disabled).toBe(true)
  })

  it('says so when one could not be written, or when there was no trading to recap', async () => {
    day.value = hook('recaps', [], { generate: vi.fn(() => Promise.reject(new Error('500'))) })
    const a = draw(<DayRecap accountId="acc-9" />)
    fireEvent.click(screen.getByRole('button', { name: WORDS.writeDay }))
    expect(await screen.findByText(WORDS.failedWrite)).toBeTruthy()
    a.unmount()
    day.value = hook('recaps', [], { generate: vi.fn(() => Promise.resolve({ skipped: true })) })
    draw(<DayRecap accountId="acc-9" />)
    fireEvent.click(screen.getByRole('button', { name: WORDS.writeDay }))
    expect(await screen.findByText(WORDS.quiet)).toBeTruthy()
  })

  it('names a week by the Monday of the last one that has closed', () => {
    expect(['2026-12-21', '2026-12-22', '2026-12-25'].map(lastClosedWeek)).toEqual(['2026-12-14', '2026-12-14', '2026-12-14'])
    expect(['2026-12-26', '2026-12-27'].map(lastClosedWeek)).toEqual(['2026-12-21', '2026-12-21'])   // the weekend after it
    expect(lastClosedWeek('2027-01-01')).toBe('2026-12-21')
    expect(lastClosedWeek('')).toBeNull()
  })

  it('both are in the picker and both are drawn', () => {
    for (const part of ['week-review', 'day-recap']) {
      expect(BOUND_PARTS).toContain(part)
      expect(PARTS.filter(p => p.part === part)).toHaveLength(1)
    }
    for (const s of Object.values(WORDS)) expect(s).not.toMatch(/—/)
  })
})
