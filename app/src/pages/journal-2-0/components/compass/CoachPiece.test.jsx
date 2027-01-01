import { beforeEach, describe, it, expect, vi, afterEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import CoachPiece from './CoachPiece'
import { CardMenuContext } from '../../lib/cardMenu'
import { forgetOutliving } from '../../hooks/useOutliving'

// The running year is left out of a date in words, and the dates here are of 2026.
beforeEach(() => { vi.setSystemTime(new Date('2026-12-28T17:00:00Z')); forgetOutliving() })
afterEach(() => { vi.useRealTimers() })

const NONE = { items: [], drafting: false, failed: null }
const props = (over = {}) => ({
  id: 'r1', name: 'review', when: 'Week of Dec 14', writtenAt: '2026-12-21T03:30:00Z', text: 'You **waited**.\n\n- Net P&L: +$842', feedback: null,
  onFeedback: vi.fn(), onRegenerate: vi.fn(), onForget: vi.fn(), about: 'x', drafts: NONE, ...over,
})
const menu = () => { fireEvent.click(screen.getByRole('button', { name: /^Options for this / })); return screen.getByRole('menu') }
const items = () => within(menu()).getAllByRole('menuitem').map((m) => m.textContent)
const choose = (name) => fireEvent.click(within(menu()).getByRole('menuitem', { name }))

beforeEach(() => { Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockResolvedValue() }, configurable: true }) })

describe('CoachPiece', () => {
  it('says what it is about and the New York day it was written, then the text as text', () => {
    render(<CoachPiece {...props()} />)
    expect(document.querySelector('header').textContent).toBe('Week of Dec 14, written Dec 20')      // 10:30 PM on the 20th
    expect(document.querySelector('strong').textContent).toBe('waited')
    expect(document.body.textContent).not.toMatch(/\*|^- /)
  })

  it('without a name of its own it says only when it was written', () => {
    render(<CoachPiece {...props({ when: undefined })} />)
    expect(document.querySelector('header').textContent).toBe('Written Dec 20')
  })

  it('has the two thumbs and one "…" with everything else', () => {
    render(<CoachPiece {...props({ drafts: { ...NONE, items: [{ label: 'Draft a note for this week', run: vi.fn() }] } })} />)
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['helpful', 'thumbs down', 'Options for this review'])
    expect(items()).toEqual(['Draft a note for this week', 'Write it again', 'Copy the text', 'Forget this review'])
  })

  it('on a card the card’s own "…" holds them, and there is no second one', () => {
    const put = vi.fn()
    render(<CardMenuContext.Provider value={put}><CoachPiece {...props()} /></CardMenuContext.Provider>)
    expect(screen.queryByRole('button', { name: /^Options/ })).toBeNull()
    expect(put.mock.calls.flat(3).filter(Boolean).map((i) => i.label).filter(Boolean)).toEqual(expect.arrayContaining(['Write it again', 'Forget this review']))
  })

  it('a thumb is sent; one that did not save is said', async () => {
    const onFeedback = vi.fn().mockResolvedValueOnce().mockRejectedValueOnce(new Error('500'))
    render(<CoachPiece {...props({ onFeedback, feedback: 'helpful' })} />)
    expect(screen.getByRole('button', { name: 'helpful' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'helpful' }))
    await waitFor(() => expect(onFeedback).toHaveBeenCalledWith('helpful'))
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'thumbs down' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Your answer could not be saved. Try again.')
  })

  it('while it is written again the text can still be read, and it says so', async () => {
    let done
    render(<CoachPiece {...props({ onRegenerate: () => new Promise((resolve) => { done = resolve }) })} />)
    choose('Write it again')
    expect(await screen.findByRole('status')).toHaveTextContent('Compass is writing the review again…')
    expect(screen.getByText('waited')).toBeInTheDocument()
    expect(within(menu()).getByRole('menuitem', { name: 'Write it again' })).toBeDisabled()
    done()
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
  })

  it('it is still being written again when the piece is opened a second time, and only that one', async () => {
    let fail
    const onRegenerate = vi.fn(() => new Promise((_, no) => { fail = no }))
    const { unmount } = render(<CoachPiece {...props({ onRegenerate })} />)
    choose('Write it again')
    unmount()
    const other = render(<CoachPiece {...props({ id: 'r0' })} />)
    expect(screen.queryByRole('status')).toBeNull()
    other.unmount()
    render(<CoachPiece {...props({ onRegenerate })} />)
    expect(screen.getByRole('status')).toHaveTextContent('Compass is writing the review again…')
    expect(within(menu()).getByRole('menuitem', { name: 'Write it again' })).toBeDisabled()
    fail(new Error('500'))
    expect(await screen.findByRole('alert')).toHaveTextContent('The review could not be written again. This one is still yours.')
    expect(onRegenerate).toHaveBeenCalledTimes(1)
  })

  it.each([
    [new Error('500'), 'The review could not be written again. This one is still yours.'],
    [Object.assign(new Error('429'), { status: 429 }), 'You have used today’s rewrites. There are more after midnight, New York time.'],
    [Object.assign(new Error('403'), { status: 403 }), 'Compass is turned off for this account. Turn it on in the menu at the top, under Account settings.'],
  ])('a rewrite that did not work is said: %s', async (error, words) => {
    render(<CoachPiece {...props({ onRegenerate: vi.fn().mockRejectedValue(error) })} />)
    choose('Write it again')
    expect(await screen.findByRole('alert')).toHaveTextContent(words)
    expect(document.body.textContent).not.toMatch(/403|429|500/)
  })

  it('"Not now" to the question about AI is no failure: the piece stands there as before', async () => {
    const onRegenerate = vi.fn().mockRejectedValue(Object.assign(new Error('428'), { status: 428, notNow: true }))
    render(<CoachPiece {...props({ onRegenerate })} />)
    choose('Write it again')
    expect(screen.getByRole('status')).toHaveTextContent('Compass is writing the review again…')
    await waitFor(() => expect(screen.queryByText('Compass is writing the review again…')).toBeNull())
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('Forget asks first; Cancel keeps it; one that did not work is said', async () => {
    const onForget = vi.fn().mockRejectedValueOnce(new Error('500')).mockResolvedValueOnce()
    render(<CoachPiece {...props({ onForget })} />)
    choose('Forget this review')
    expect(screen.getByRole('dialog', { name: 'Forget this review?' })).toHaveTextContent('It goes for good, and Compass no longer reads it.')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onForget).not.toHaveBeenCalled()
    choose('Forget this review')
    fireEvent.click(screen.getByRole('button', { name: 'Forget the review' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The review could not be forgotten. Try again.')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    choose('Forget this review')
    fireEvent.click(screen.getByRole('button', { name: 'Forget the review' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(onForget).toHaveBeenCalledTimes(2)
  })

  it('copies the text without its marks, and says so', async () => {
    render(<CoachPiece {...props()} />)
    choose('Copy the text')
    expect(await screen.findByText('Copied.')).toBeInTheDocument()
    const copied = navigator.clipboard.writeText.mock.calls[0][0]
    expect(copied).toContain('You waited.')
    expect(copied).not.toMatch(/\*/)
    navigator.clipboard.writeText.mockRejectedValue(new Error('denied'))
    choose('Copy the text')
    expect(await screen.findByRole('alert')).toHaveTextContent('The text could not be copied. Select it and copy it yourself.')
  })

  it('a note that is being drafted, and one that failed, are said under the text', () => {
    const { rerender } = render(<CoachPiece {...props({ drafts: { items: [{ label: 'Draft a note for this week', run: vi.fn() }], drafting: true, failed: null } })} />)
    expect(screen.getByRole('status')).toHaveTextContent('Drafting the note…')
    expect(within(menu()).getByRole('menuitem', { name: 'Draft a note for this week' })).toBeDisabled()
    rerender(<CoachPiece {...props({ drafts: { ...NONE, failed: 'The note could not be drafted. Try again.' } })} />)
    expect(screen.getByRole('alert')).toHaveTextContent('The note could not be drafted. Try again.')
  })
})
