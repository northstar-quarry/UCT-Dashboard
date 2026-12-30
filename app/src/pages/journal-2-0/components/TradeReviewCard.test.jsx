import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { CardMenuContext } from '../lib/cardMenu'
import { VoiceContext } from '../../../context/VoiceContext'
import TradeReviewCard from './TradeReviewCard'

// The running year is left out of a date in words, and the dates here are of 2026.
beforeEach(() => { vi.setSystemTime(new Date('2026-12-28T17:00:00Z')) })
afterEach(() => { vi.useRealTimers() })

const menu = () => { fireEvent.click(screen.getByRole('button', { name: 'Options for this review' })); return screen.getByRole('menu') }

describe('TradeReviewCard', () => {
  it('renders nothing when review + isLoading are both falsy', () => {
    const { container } = render(<TradeReviewCard review={null} isLoading={false} />)
    expect(container.firstChild).toBeNull()
  })

  it('says that the first review is being written when isLoading', () => {
    render(<TradeReviewCard review={null} isLoading={true} />)
    expect(screen.getByText('Compass is writing the review…')).toBeInTheDocument()
  })

  it('renders review body as text, without its marks', () => {
    render(<TradeReviewCard review={{
      id: 'r1', body: 'This NVDA **Bull Flag** at +2.0R landed cleanly.\n\n- Repeat the rhythm.', created_at: '2026-12-21T15:00:00Z',
    }} isLoading={false} />)
    expect(screen.getByText('Bull Flag').tagName).toBe('STRONG')
    expect(screen.getByRole('listitem')).toHaveTextContent('Repeat the rhythm.')
    expect(screen.getByText('Written Dec 21')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/\*/)
  })

  it('the review stays to read while it is written again', () => {
    render(<TradeReviewCard review={{ id: 'r1', body: 'hi' }} isLoading />)
    expect(screen.getByText('hi')).toBeInTheDocument()
    expect(screen.queryByText('Compass is writing the review…')).toBeNull()
  })

  it('only one that was written just now is read aloud: opening an old trade starts no sound', async () => {
    const voice = { getPlayGen: () => 1, status: 'idle', mode: null, playWhenCurrent: vi.fn() }
    globalThis.fetch = vi.fn(async (url) => ({ ok: true, json: async () => ({ proactive_speak: true, enabled: true }), blob: async () => new Blob(['x']), url }))
    globalThis.URL.createObjectURL = () => 'blob:1'
    const card = (fresh) => <MemoryRouter><VoiceContext.Provider value={voice}><TradeReviewCard review={{ id: 'r-old', body: 'hi' }} fresh={fresh} /></VoiceContext.Provider></MemoryRouter>
    const { rerender } = render(card(false))
    expect(fetch).not.toHaveBeenCalled()
    rerender(card(true))
    await waitFor(() => expect(voice.playWhenCurrent).toHaveBeenCalledTimes(1))
  })

  it('clicking helpful fires onFeedback("helpful")', async () => {
    const onFeedback = vi.fn()
    const user = userEvent.setup()
    render(<TradeReviewCard review={{ id: 'r1', body: 'hi' }} isLoading={false}
                            onFeedback={onFeedback} />)
    await user.click(screen.getByRole('button', { name: /helpful/i }))
    expect(onFeedback).toHaveBeenCalledWith('helpful')
  })

  it('the rest is in its own "…", also in a window opened from a card of a board, and Forget asks', async () => {
    const onForget = vi.fn(), onRegenerate = vi.fn(), ofTheCard = vi.fn()
    render(<CardMenuContext.Provider value={ofTheCard}><TradeReviewCard review={{ id: 'r1', body: 'hi' }} onForget={onForget} onRegenerate={onRegenerate} /></CardMenuContext.Provider>)
    expect(ofTheCard).not.toHaveBeenCalled()
    expect(within(menu()).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Write it again', 'Copy the text', 'Forget this review'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Forget this review' }))
    expect(onForget).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Forget the review' }))
    await waitFor(() => expect(onForget).toHaveBeenCalledTimes(1))
    fireEvent.click(within(menu()).getByRole('menuitem', { name: 'Write it again' }))
    await waitFor(() => expect(onRegenerate).toHaveBeenCalledTimes(1))
  })
})
