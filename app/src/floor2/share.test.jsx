// QA pass 1 (2026-12-20): The Floor's Share buttons (feed card + open post) did nothing. They share the post's own
// link (/community?thread=<id>) through the phone app's share sheet, else the browser's, else copy it. And every
// icon-only control on a card has a name (the vote arrows were unlabeled buttons to a screen reader and to review).
import { afterEach, describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import PostCard from './PostCard'
import PostDetail from './PostDetail'
import { postUrl } from './sharePost'

const post = {
  id: 11, author: 'u-other', authorInfo: { name: 'Other' }, flair: 'Discussion', title: 'A post',
  body: '', tickers: [], votes: 0, myVote: 0, saved: false, pinned: false, reactions: [],
  commentCount: 0, createdAt: Date.now(), comments: [], addressLinks: [],
}
const me = { id: 'u-me', name: 'Me' }

afterEach(() => { delete window.uctNative; vi.restoreAllMocks(); delete navigator.share })

describe('Floor Share', () => {
  it('the link is the post address door on this site', () => {
    expect(postUrl(11, 'https://uctintelligence.com')).toBe('https://uctintelligence.com/community?thread=11')
  })

  it('in the phone app the card opens the native share sheet with the post link, and does not open the post', async () => {
    const share = vi.fn(() => Promise.resolve())
    window.uctNative = { platform: 'ios', bridgeVersion: 3, capabilities: ['share'], billingMode: 'none', share }
    const onOpen = vi.fn()
    render(<PostCard post={post} onOpen={onOpen} dispatch={() => {}} mine={false} />)
    fireEvent.click(screen.getByRole('button', { name: 'Share this post' }))
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1))
    expect(share.mock.calls[0][0]).toEqual({ title: 'A post', text: 'A post', url: `${window.location.origin}/community?thread=11` })
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('in a browser without a share sheet the open post copies the link and says so', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    render(<PostDetail post={post} dispatch={() => {}} onBack={() => {}} me={me} />)
    fireEvent.click(screen.getByRole('button', { name: 'Share this post' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/community?thread=11`))
    expect(await screen.findByRole('button', { name: 'Link copied' })).toBeInTheDocument()
  })

  it('every control on a card has a name', () => {
    render(<PostCard post={post} onOpen={() => {}} dispatch={() => {}} mine={false} />)
    for (const b of screen.getAllByRole('button')) {
      expect((b.getAttribute('aria-label') || b.getAttribute('title') || b.textContent).trim(), b.outerHTML.slice(0, 80)).not.toBe('')
    }
    expect(screen.getByRole('button', { name: 'Upvote' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Downvote' })).toBeInTheDocument()
  })
})
