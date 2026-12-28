import { beforeEach, describe, it, expect, vi, afterEach } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const drafts = vi.hoisted(() => ({ on: true, day: vi.fn(), week: vi.fn(), month: vi.fn() }))
vi.mock('../lib/reviewDrafts', () => ({
  reviewDraftsEnabled: () => drafts.on, draftDailyReview: drafts.day, draftWeeklyReview: drafts.week, draftMonthlyReview: drafts.month,
  todayDayIso: () => '2026-10-02', mondayOfIso: () => '2026-09-28', thisMonthIso: () => '2026-10',
}))
const navigate = vi.fn()
vi.mock('react-router-dom', async (importOriginal) => ({ ...(await importOriginal()), useNavigate: () => navigate }))
let prefs = {}
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs }) }))
import useReviewDrafts, { DRAFT_FAILED } from './useReviewDrafts'
import { takeQueuedNotebookNotice } from '../lib/dailyNote'

// The running year is left out of a date in words, and the dates here are of 2026.
beforeEach(() => { vi.setSystemTime(new Date('2026-12-28T17:00:00Z')) })
afterEach(() => { vi.useRealTimers() })

const use_ = (accountId = 'acc1') => renderHook(() => useReviewDrafts(accountId), { wrapper: MemoryRouter }).result
const labels = (items) => items.map((i) => i.label)
const run = (item) => act(async () => { await item.run() })

beforeEach(() => {
  drafts.on = true
  prefs = {}
  sessionStorage.clear()
  navigate.mockClear()
  for (const f of [drafts.day, drafts.week, drafts.month]) f.mockReset()
  drafts.day.mockResolvedValue({ note: { id: 'd 1' } })
  drafts.week.mockResolvedValue({ note: { id: 'w1' } })
  drafts.month.mockResolvedValue({ note: { id: 'm1' } })
})

describe('useReviewDrafts', () => {
  it('offers nothing while the feature is off', () => {
    drafts.on = false
    const r = use_()
    expect(r.current.dayItems('2026-10-01')).toEqual([])
    expect(r.current.weekItems('2026-09-21')).toEqual([])
  })

  it('beside a recap: today’s note, and that day’s own where it is of another day', () => {
    const r = use_()
    expect(labels(r.current.dayItems('2026-10-02'))).toEqual(['Draft in today’s note'])
    expect(labels(r.current.dayItems())).toEqual(['Draft in today’s note'])
    expect(labels(r.current.dayItems('2026-09-30'))).toEqual(['Draft in that day’s note', 'Draft in today’s note'])
  })

  it('beside a review: this week, this month, and its own week where it is another', () => {
    const r = use_()
    expect(labels(r.current.weekItems('2026-09-28'))).toEqual(['Draft a note for this week', 'Draft a note for this month'])
    expect(labels(r.current.weekItems('2026-09-21'))).toEqual(['Draft a note for the week of Sep 21', 'Draft a note for this week', 'Draft a note for this month'])
  })

  it('an older recap drafts its own day (fin-data M1)', async () => {
    const r = use_()
    await run(r.current.dayItems('2026-09-30')[0])
    expect(drafts.day.mock.calls[0][0]).toMatchObject({ day: '2026-09-30', accountId: 'acc1' })
    expect(navigate).toHaveBeenCalledWith('/journal/notebook?note=d%201')
  })

  it('each week and the month draft exactly that, and open the note', async () => {
    const r = use_()
    const [older, week, month] = r.current.weekItems('2026-09-21')
    await run(older)
    await run(week)
    await run(month)
    expect(drafts.week.mock.calls.map(([x]) => x.weekStart)).toEqual(['2026-09-21', '2026-09-28'])
    expect(drafts.month.mock.calls[0][0]).toMatchObject({ month: '2026-10' })
    expect(navigate.mock.calls.map(([to]) => to)).toEqual(['/journal/notebook?note=w1', '/journal/notebook?note=w1', '/journal/notebook?note=m1'])
  })

  // Pass 2 final fix (R1): this can be the first door of the day. The note it makes starts from the
  // member's daily template with today's plan lines, as the Notebook's own doors make it.
  it('the day note is made like the Notebook makes it: the member’s daily template and the seed', async () => {
    prefs = { notebook_daily_template: 'tpl7' }
    const r = use_()
    await run(r.current.dayItems()[0])
    expect(drafts.day.mock.calls[0][0]).toMatchObject({ day: '2026-10-02', templateId: 'tpl7', seedToday: true })
  })

  // Fix round 1 (review finding 7): a draft that MADE the day's note says where it went; the card navigates away.
  it('a draft that made the note queues "Saved with your daily notes."; one that found it does not', async () => {
    drafts.day.mockResolvedValue({ note: { id: 'd1' }, created: true })
    const r = use_()
    await run(r.current.dayItems()[0])
    expect(takeQueuedNotebookNotice({ noteId: 'd1' })).toBe('Saved with your daily notes.')
    drafts.day.mockResolvedValue({ note: { id: 'd1' }, created: false })
    await run(r.current.dayItems()[0])
    expect(sessionStorage.getItem('uct.nb.pendingNotice')).toBeNull()
  })

  it('a refusal the door wrote for the member is said in its own words, any other in ours, and neither leaves the page', async () => {
    const r = use_()
    drafts.day.mockRejectedValueOnce(Object.assign(new Error('x'), { memberMessage: 'This note is still syncing — try again in a moment.' }))
    await run(r.current.dayItems()[0])
    expect(r.current.failed).toBe('This note is still syncing — try again in a moment.')
    drafts.week.mockRejectedValueOnce(new Error('boom'))
    await run(r.current.weekItems()[0])
    expect(r.current.failed).toBe(DRAFT_FAILED)
    expect(DRAFT_FAILED).toBe('The note could not be drafted. Try again.')
    expect(navigate).not.toHaveBeenCalled()
    await run(r.current.weekItems()[0])
    expect(r.current.failed).toBeNull()
  })

  it('says that a note is being drafted while it is', async () => {
    let done
    drafts.week.mockReturnValue(new Promise((resolve) => { done = resolve }))
    const r = use_()
    act(() => { r.current.weekItems()[0].run() })
    expect(r.current.drafting).toBe(true)
    await act(async () => { done({ note: { id: 'w1' } }) })
    await waitFor(() => expect(r.current.drafting).toBe(false))
  })
})
