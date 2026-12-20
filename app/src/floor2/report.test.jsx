// The Floor's Report action (iOS PR-5, App Store Guideline 1.2): every post and comment a member
// did not write carries Report; their own carry Delete instead. A press hands the item to the
// Floor's report sheet through the card's dispatch.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import PostCard from './PostCard'
import PostDetail from './PostDetail'
import Comment from './Comment'

const post = {
  id: 11, author: 'u-other', authorInfo: { name: 'Other' }, flair: 'Discussion', title: 'A post',
  body: '', tickers: [], votes: 0, myVote: 0, saved: false, pinned: false, reactions: [],
  commentCount: 0, createdAt: Date.now(), comments: [], addressLinks: [],
}
const comment = {
  id: 21, author: 'u-other', authorInfo: { name: 'Other' }, body: '', votes: 0, myVote: 0,
  reactions: [], replies: [], createdAt: Date.now(), addressLinks: [],
}
const me = { id: 'u-me', name: 'Me' }

describe('Floor Report action', () => {
  it('a feed card from another member reports the post', () => {
    const dispatch = vi.fn()
    render(<PostCard post={post} onOpen={() => {}} dispatch={dispatch} mine={false} />)
    fireEvent.click(screen.getByRole('button', { name: 'Report this post' }))
    expect(dispatch).toHaveBeenCalledWith({ type: 'REPORT', target: { kind: 'thread', id: 11 }, authorId: 'u-other' })
  })

  it('my own feed card has Delete, not Report', () => {
    render(<PostCard post={{ ...post, author: 'u-me' }} onOpen={() => {}} dispatch={() => {}} mine />)
    expect(screen.queryByRole('button', { name: 'Report this post' })).toBeNull()
    expect(screen.getByText('Delete')).toBeInTheDocument()
  })

  it('the open post reports itself, and not when it is mine', () => {
    const dispatch = vi.fn()
    const { unmount } = render(<PostDetail post={post} dispatch={dispatch} onBack={() => {}} me={me} />)
    fireEvent.click(screen.getByRole('button', { name: 'Report this post' }))
    expect(dispatch).toHaveBeenCalledWith({ type: 'REPORT', target: { kind: 'thread', id: 11 }, authorId: 'u-other' })
    unmount()
    render(<PostDetail post={{ ...post, author: 'u-me' }} dispatch={dispatch} onBack={() => {}} me={me} />)
    expect(screen.queryByRole('button', { name: 'Report this post' })).toBeNull()
  })

  it('a comment reports as a post row (its id is a posts id)', () => {
    const dispatch = vi.fn()
    render(<Comment postId={11} comment={comment} dispatch={dispatch} me={me} />)
    fireEvent.click(screen.getByRole('button', { name: 'Report this comment' }))
    expect(dispatch).toHaveBeenCalledWith({ type: 'REPORT', target: { kind: 'post', id: 21 }, authorId: 'u-other' })
  })

  it('my own comment has no Report', () => {
    render(<Comment postId={11} comment={{ ...comment, author: 'u-me' }} dispatch={() => {}} me={me} />)
    expect(screen.queryByRole('button', { name: 'Report this comment' })).toBeNull()
  })

  it('a reply by a member I blocked shows only the hidden line (iOS PR-6)', () => {
    render(<Comment postId={11} comment={{ ...comment, blocked: true, body: '' }} dispatch={() => {}} me={me} />)
    expect(screen.getByText('Hidden — you blocked this member')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Report this comment' })).toBeNull()
  })
})
