import { beforeEach, describe, it, expect, vi, afterEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'

const drafts = vi.hoisted(() => ({ on: false, today: '2026-05-11', day: vi.fn() }))
vi.mock('../lib/reviewDrafts', () => ({
  reviewDraftsEnabled: () => drafts.on, draftDailyReview: drafts.day, draftWeeklyReview: vi.fn(), draftMonthlyReview: vi.fn(),
  todayDayIso: () => drafts.today, mondayOfIso: () => '2026-05-11', thisMonthIso: () => '2026-05',
}))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: { notebook_daily_template: 'tpl7' }, setPref: () => {} }) }))
import EODRecap from './EODRecap'
import { takeQueuedNotebookNotice } from '../lib/dailyNote'

// The running year is left out of a date in words, and the dates here are of 2026.
beforeEach(() => { vi.setSystemTime(new Date('2026-12-28T17:00:00Z')) })
afterEach(() => { vi.useRealTimers() })

const SAMPLE = {
  id: 'e1',
  body: "Today's two trades were a mixed read. The Pullback on AAPL (+2.1R) was clean. What was different about today's AAPL entry vs your prior Pullbacks?",
  summary: "Mixed day.",
  metadata: { day: '2026-05-11', validation: { passed: true, flags: [] } },
  feedback: null,
  created_at: '2026-05-11T20:00:00+00:00',
  validation: { passed: true, flags: [] },
  day: '2026-05-11',
}
const Where = () => <p data-testid="where">{useLocation().pathname + useLocation().search}</p>
const open = (props = {}) => render(<MemoryRouter><EODRecap recap={SAMPLE} onFeedback={() => {}} onRegenerate={() => {}} onForget={() => {}} accountId="acc1" {...props} /><Where /></MemoryRouter>)
const menu = () => { fireEvent.click(screen.getByRole('button', { name: 'Options for this recap' })); return screen.getByRole('menu') }
const items = () => within(menu()).getAllByRole('menuitem').map((m) => m.textContent)

beforeEach(() => {
  sessionStorage.clear()
  Object.assign(drafts, { on: false, today: '2026-05-11' })
  drafts.day.mockReset().mockResolvedValue({ note: { id: 'daily1' } })
})

describe('EODRecap', () => {
  it('renders the recap body and its day in words', () => {
    open()
    expect(screen.getByText(/Pullback on AAPL/i)).toBeInTheDocument()
    expect(document.querySelector('header').textContent).toBe('May 11, written May 11')
    expect(document.body.textContent).not.toContain('2026-05-11')
  })

  it('says it over the text where it claims what the trades do not show, and how often', () => {
    const { unmount } = open({ recap: { ...SAMPLE, validation: { passed: false, flags: ['unverified R-multiple: 9.9R', 'x'] } } })
    expect(screen.getByRole('note')).toHaveTextContent('Unverified claims in this recap: 2. Check them before you act on them.')
    expect(document.body.textContent).not.toContain('R-multiple')
    unmount()
    open()
    expect(screen.queryByRole('note')).toBeNull()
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
    fireEvent.click(within(menu()).getByRole('menuitem', { name: 'Forget this recap' }))
    expect(onForget).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Forget the recap' }))
    await waitFor(() => expect(onForget).toHaveBeenCalledTimes(1))
  })

  // Wave 13 lane 13F.
  it('no draft of a note is offered while that is off (default)', () => {
    open()
    expect(items()).toEqual(['Write it again', 'Copy the text', 'Forget this recap'])
  })
})

describe('EODRecap — "Draft in today’s note" (wave 13 lane 13F, flag on)', () => {
  beforeEach(() => { drafts.on = true })

  // Pass 2 final fix (R1): this can be the first door of the day. A recap on a day with no note makes it from the
  // member's daily template and asks for today's plan lines (draftDailyReview applies the seed only to today's day).
  it('drafts the daily recap with the member’s daily template and the seed, and opens the note', async () => {
    open()
    fireEvent.click(within(menu()).getByRole('menuitem', { name: 'Draft in today’s note' }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/journal/notebook?note=daily1'))
    expect(drafts.day.mock.calls[0][0]).toEqual({ accountId: 'acc1', day: SAMPLE.day, templateId: 'tpl7', seedToday: true })
    expect(sessionStorage.getItem('uct.nb.pendingNotice')).toBeNull()
  })

  it('an OLDER recap says "that day’s note" and drafts its own day (fin-data M1)', async () => {
    drafts.today = '2026-05-14'   // the recap is of May 11
    open()
    expect(items().slice(0, 2)).toEqual(['Draft in that day’s note', 'Draft in today’s note'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Draft in that day’s note' }))
    await waitFor(() => expect(drafts.day).toHaveBeenCalledTimes(1))
    expect(drafts.day.mock.calls[0][0].day).toBe('2026-05-11')
  })

  // Fix round 1 (review finding 7): the recap made the day's note and the Daily folder in silence. A NEW note queues
  // the sentence for the Notebook (this page is left).
  it('a draft that MADE the day’s note queues "Saved with your daily notes."', async () => {
    drafts.day.mockResolvedValue({ note: { id: 'daily1' }, created: true })
    open()
    fireEvent.click(within(menu()).getByRole('menuitem', { name: 'Draft in today’s note' }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toContain('daily1'))
    expect(takeQueuedNotebookNotice({ noteId: 'daily1' })).toBe('Saved with your daily notes.')
  })
})
