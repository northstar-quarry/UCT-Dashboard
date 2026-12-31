import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, cleanup, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const week = vi.hoisted(() => ({ value: null, asked: [] }))
const day = vi.hoisted(() => ({ value: null, asked: [] }))
vi.mock('../hooks/useJ2CoachReviews', () => ({ default: (id) => { week.asked.push(id); return week.value } }))
vi.mock('../hooks/useJ2EODRecaps', () => ({ default: (id) => { day.asked.push(id); return day.value } }))
const compass = vi.hoisted(() => ({ value: null }))
vi.mock('../hooks/useCompassOff', () => ({ default: () => compass.value }))
vi.mock('../components/CompassReview', () => ({ default: ({ review, accountId, onFeedback, onRegenerate, onForget }) => (
  <div data-testid="review" data-id={review.id} data-account={accountId} data-again={!!onRegenerate}>
    <button onClick={() => onFeedback('up')}>up</button><button onClick={onRegenerate}>again</button><button onClick={onForget}>forget</button>
  </div>) }))
vi.mock('../components/EODRecap', () => ({ default: ({ recap, onRegenerate }) => <div data-testid="recap" data-id={recap.id} data-again={!!onRegenerate} /> }))

import { WeekReview, DayRecap, WORDS } from './CoachReads'
import { BOUND_PARTS } from './PartWidget'
import { PARTS } from './parts'
import { lastClosedWeek } from '../lib/coachWeek'
import { todayET } from '../lib/calendar'
import { forgetOutliving } from '../hooks/useOutliving'

const hook = (key, list, more = {}) => ({ [key]: list, isLoading: false, error: null, regenerate: vi.fn(() => Promise.resolve()), feedback: vi.fn(), forget: vi.fn(), ...more })
const draw = el => render(<MemoryRouter>{el}</MemoryRouter>)
beforeEach(() => { forgetOutliving(); compass.value = { off: false, openSettings: null } })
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
    expect(screen.getByRole('status').textContent).toBe('Loading')
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByText(WORDS.weekNone, { exact: false })).toBeNull()
    b.unmount()
    const refresh = vi.fn()
    week.value = hook('reviews', [], { error: new Error('403'), refresh, generate })
    draw(<WeekReview accountId="acc-1" />)
    expect(screen.getByText("Couldn't load your weekly reviews.")).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/403/)
    expect(screen.queryByText(WORDS.weekNone, { exact: false })).toBeNull()
    expect(screen.getAllByRole('button').map(n => n.textContent)).toEqual(['Try again'])   // not "write": one may be there
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('one that is being written is still being written when the tab is opened again: it is not asked for twice', async () => {
    let fail
    const generate = vi.fn(() => new Promise((_, no) => { fail = no }))
    week.value = hook('reviews', [], { generate })
    const a = draw(<WeekReview accountId="acc-1" />)
    fireEvent.click(screen.getByRole('button', { name: WORDS.writeWeek }))
    a.unmount()                                             // another tab of the card is opened
    const other = draw(<WeekReview accountId="acc-2" />)
    expect(screen.getByRole('button', { name: WORDS.writeWeek }).disabled).toBe(false)      // that is another account
    other.unmount()
    const b = draw(<WeekReview accountId="acc-1" />)
    expect(screen.getByRole('button', { name: WORDS.writing }).disabled).toBe(true)
    b.unmount()
    await act(async () => { fail(new Error('500')) })
    draw(<WeekReview accountId="acc-1" />)
    expect(screen.getByRole('status').textContent).toBe(WORDS.failedWrite)
    expect(screen.getByRole('button', { name: WORDS.writeWeek }).disabled).toBe(false)
    expect(generate).toHaveBeenCalledTimes(1)
  })

  it('a later read that fails leaves the review on screen, and says so over it', () => {
    week.value = hook('reviews', [{ id: 'r1' }], { error: new Error('503'), refresh: vi.fn() })
    draw(<WeekReview accountId="acc-1" />)
    expect(screen.getByTestId('review').dataset.id).toBe('r1')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
  })

  it('says which of them is shown', () => {
    day.value = hook('recaps', [{ id: 'd3' }, { id: 'd2' }, { id: 'd1' }])
    draw(<DayRecap accountId="acc-9" />)
    expect(screen.getByText('1 of 3')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Older' }))
    expect(screen.getByText('2 of 3')).toBeTruthy()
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

  it('"You did not trade today" is said once: it is not still there when the member comes back after a trade', async () => {
    day.value = hook('recaps', [], { generate: vi.fn(() => Promise.resolve({ skipped: true })) })
    const a = draw(<DayRecap accountId="acc-9" />)
    fireEvent.click(screen.getByRole('button', { name: WORDS.writeDay }))
    expect(await screen.findByText(WORDS.quiet)).toBeTruthy()
    a.unmount()
    draw(<DayRecap accountId="acc-9" />)
    expect(screen.queryByText(WORDS.quiet)).toBeNull()
    expect(screen.getByRole('button', { name: WORDS.writeDay }).disabled).toBe(false)
  })

  it.each([
    [403, 'Compass is turned off for this account. Turn it on in the menu at the top, under Account settings.'],
    [429, 'You have used today’s rewrites. There are more after midnight, New York time.'],
  ])('a refusal that trying again cannot change says why: %s', async (status, words) => {
    week.value = hook('reviews', [], { generate: vi.fn(() => Promise.reject(Object.assign(new Error('x'), { status }))) })
    draw(<WeekReview accountId="acc-1" />)
    fireEvent.click(screen.getByRole('button', { name: WORDS.writeWeek }))
    expect(await screen.findByText(words)).toBeTruthy()
    expect(screen.queryByText(WORDS.failedWrite)).toBeNull()
  })

  it('"Not now" to the question about AI is no failure: nothing is said, and it can be asked for again', async () => {
    week.value = hook('reviews', [], { generate: vi.fn(() => Promise.reject(Object.assign(new Error('428'), { status: 428, notNow: true }))) })
    draw(<WeekReview accountId="acc-1" />)
    fireEvent.click(screen.getByRole('button', { name: WORDS.writeWeek }))
    expect(screen.getByRole('button', { name: WORDS.writing })).toBeTruthy()
    expect((await screen.findByRole('button', { name: WORDS.writeWeek })).disabled).toBe(false)
    expect(screen.queryByText(WORDS.failedWrite)).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('Compass turned off, and nothing written: says that and leads to the switch, and offers no writing', () => {
    compass.value = { off: true, openSettings: vi.fn() }
    week.value = hook('reviews', [])
    day.value = hook('recaps', [])
    for (const [Part, none] of [[WeekReview, WORDS.weekNone], [DayRecap, WORDS.dayNone]]) {
      const { unmount } = draw(<Part accountId="acc-1" />)
      expect(screen.getByText('Compass is turned off for this account.')).toBeTruthy()
      expect(screen.queryByText(none, { exact: false })).toBeNull()
      expect(screen.queryByRole('button', { name: /^Write/ })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Open Account settings' }))
      unmount()
    }
    expect(compass.value.openSettings).toHaveBeenCalledTimes(2)
  })

  it('Compass turned off: what it wrote can still be read, and nothing asks for more of it', () => {
    compass.value = { off: true, openSettings: vi.fn() }
    week.value = hook('reviews', [{ id: 'r2', week_start: '2026-12-07' }, { id: 'r1', week_start: '2026-11-30' }])
    day.value = hook('recaps', [{ id: 'd1', day: '2026-12-01' }])
    draw(<><WeekReview accountId="acc-1" /><DayRecap accountId="acc-1" /></>)
    expect(screen.getByTestId('review').dataset).toMatchObject({ id: 'r2', again: 'false' })
    expect(screen.getByTestId('recap').dataset).toMatchObject({ id: 'd1', again: 'false' })
    expect(screen.queryByRole('button', { name: /^Write/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Older' }))
    expect(screen.getByTestId('review').dataset.id).toBe('r1')
    cleanup()
    compass.value = { off: false, openSettings: null }
    draw(<WeekReview accountId="acc-1" />)
    expect(screen.getByTestId('review').dataset.again).toBe('true')
    expect(screen.getByRole('button', { name: WORDS.writeWeek })).toBeTruthy()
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
    for (const s of Object.values(WORDS)) expect(s).not.toMatch(/—|generate/i)
  })
})
