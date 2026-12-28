import { beforeEach, describe, it, expect, vi, afterEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'

const drafts = vi.hoisted(() => ({ on: false, week: vi.fn() }))
vi.mock('../lib/reviewDrafts', () => ({
  reviewDraftsEnabled: () => drafts.on, draftWeeklyReview: drafts.week, draftMonthlyReview: vi.fn(), draftDailyReview: vi.fn(),
  todayDayIso: () => '2026-05-14', mondayOfIso: () => '2026-05-11', thisMonthIso: () => '2026-05',
}))
import CompassReview from './CompassReview'

// The running year is left out of a date in words, and the dates here are of 2026.
beforeEach(() => { vi.setSystemTime(new Date('2026-12-28T17:00:00Z')) })
afterEach(() => { vi.useRealTimers() })

const SAMPLE_REVIEW = {
  id: 'r1',
  body: '# Week of 2026-05-04\n\nHead coach line.\n\n## Performance\n- Net P&L: +$500',
  summary: 'Head coach line.',
  metadata: { week_start: '2026-05-04', key_observations: ['a', 'b'] },
  feedback: null,
  created_at: '2026-05-11T20:00:00+00:00',
}
const Where = () => <p data-testid="where">{useLocation().pathname + useLocation().search}</p>
const open = (props = {}) => render(<MemoryRouter><CompassReview review={SAMPLE_REVIEW} onFeedback={() => {}} onRegenerate={() => {}} onForget={() => {}} accountId="acc1" {...props} /><Where /></MemoryRouter>)
const menu = () => { fireEvent.click(screen.getByRole('button', { name: 'Options for this review' })); return screen.getByRole('menu') }
const items = () => within(menu()).getAllByRole('menuitem').map((m) => m.textContent)

beforeEach(() => { drafts.on = false; drafts.week.mockReset().mockResolvedValue({ note: { id: 'weekly1' } }) })

describe('CompassReview', () => {
  it('renders the review body as markdown', () => {
    open()
    // the week is said once, in words: the text's own "# Week of 2026-05-04" title is left out
    expect(screen.getByText(/^Week of May 4/)).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('2026-05-04')
    // a list right under its heading is a list, not more heading
    expect(screen.getByRole('heading', { name: 'Performance' })).toBeInTheDocument()
    expect(screen.getAllByRole('listitem').map(n => n.textContent)).toEqual(['Net P&L: +$500'])
    expect(screen.getByText(/Head coach line/i)).toBeInTheDocument()
    expect(screen.getByText('+$500')).toHaveAttribute('data-private')
  })

  it('a thumb calls onFeedback with "helpful"', async () => {
    const onFeedback = vi.fn()
    open({ onFeedback })
    fireEvent.click(screen.getByRole('button', { name: /helpful/i }))
    await waitFor(() => expect(onFeedback).toHaveBeenCalledWith('helpful'))
  })

  it('Forget is in the "…", asks first, and then calls onForget', async () => {
    const onForget = vi.fn()
    open({ onForget })
    fireEvent.click(within(menu()).getByRole('menuitem', { name: 'Forget this review' }))
    expect(onForget).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Forget the review' }))
    await waitFor(() => expect(onForget).toHaveBeenCalledTimes(1))
  })

  // Wave 13 lane 13F.
  it('no draft of a note is offered while that is off (default)', () => {
    open()
    expect(items()).toEqual(['Write it again', 'Copy the text', 'Forget this review'])
  })

  it('switched on, the week on screen is drafted for this account and its note opens', async () => {
    drafts.on = true
    open()
    expect(items()).toEqual(['Draft a note for the week of May 4', 'Draft a note for this week', 'Draft a note for this month', 'Write it again', 'Copy the text', 'Forget this review'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Draft a note for the week of May 4' }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/journal/notebook?note=weekly1'))
    expect(drafts.week.mock.calls[0][0]).toEqual({ accountId: 'acc1', weekStart: '2026-05-04' })
  })

  it('no review: nothing', () => {
    open({ review: null })
    expect(document.querySelector('article')).toBeNull()
  })
})
