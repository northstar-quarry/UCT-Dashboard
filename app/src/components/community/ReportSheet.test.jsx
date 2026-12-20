// The Report sheet (iOS PR-5, App Store Guideline 1.2). Asserted by rendered TEXT and by the
// request the server receives, never by class names.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import ReportSheet, { REPORT_REASONS, CONFIRMATION, NOTE_MAX, reportRequest } from './ReportSheet'

const calls = []
beforeEach(() => {
  calls.length = 0
  globalThis.fetch = vi.fn(async (url, init) => {
    calls.push({ url, body: init?.body ? JSON.parse(init.body) : undefined })
    return { ok: true, status: 200, json: async () => ({ id: 1 }) }
  })
})
afterEach(() => { vi.restoreAllMocks() })

function open(props = {}) {
  const onDone = vi.fn()
  const onClose = vi.fn()
  render(<ReportSheet open target={{ kind: 'thread', id: 42 }} authorId="u-bad"
    onDone={onDone} onClose={onClose} {...props} />)
  return { onDone, onClose }
}

describe('ReportSheet', () => {
  it('offers the seven reasons the server accepts', () => {
    expect(REPORT_REASONS.map((r) => r.key)).toEqual(
      ['spam', 'harassment', 'hate', 'sexual', 'violence', 'impersonation', 'other'])
    open()
    for (const r of REPORT_REASONS) expect(screen.getByText(r.label)).toBeInTheDocument()
    expect(screen.getByText('Report this post')).toBeInTheDocument()
  })

  it('cannot send until a reason is chosen', () => {
    open()
    const send = screen.getByRole('button', { name: 'Send report' })
    expect(send).toBeDisabled()
    fireEvent.click(screen.getByText('Hate speech'))
    expect(send).not.toBeDisabled()
  })

  it('sends the reason and the note to the report door, then shows the 24-hour promise', async () => {
    const { onDone } = open()
    fireEvent.click(screen.getByText('Spam or scam / pump'))
    fireEvent.change(screen.getByLabelText(/Anything a moderator should know/), { target: { value: '  pump group  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send report' }))
    await waitFor(() => expect(screen.getByText(CONFIRMATION)).toBeInTheDocument())
    expect(CONFIRMATION).toBe('Thanks — a moderator reviews every report within 24 hours.')
    expect(calls).toEqual([{ url: '/api/community/reports', body: { thread_id: 42, category: 'spam', reason: 'pump group' } }])
    expect(onDone).toHaveBeenCalledWith({ blocked: false })
  })

  it('routes a comment and a chat message to their doors', () => {
    expect(reportRequest({ kind: 'post', id: 7 }, 'hate', '')).toEqual(
      ['/api/community/reports', { post_id: 7, category: 'hate', reason: '' }])
    expect(reportRequest({ kind: 'message', id: 9 }, 'other', 'x')).toEqual(
      ['/api/community/chat/reports', { message_id: 9, category: 'other', reason: 'x' }])
  })

  it('caps the note at 500 characters and counts it', () => {
    open()
    const box = screen.getByLabelText(/Anything a moderator should know/)
    fireEvent.change(box, { target: { value: 'x'.repeat(NOTE_MAX + 40) } })
    expect(box.value.length).toBe(NOTE_MAX)
    expect(screen.getByText(`${NOTE_MAX}/${NOTE_MAX}`)).toBeInTheDocument()
  })

  it('says why when the report fails and keeps the sheet open', async () => {
    globalThis.fetch = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({ detail: 'That post is no longer there' }) }))
    open()
    fireEvent.click(screen.getByText('Something else'))
    fireEvent.click(screen.getByRole('button', { name: 'Send report' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('That post is no longer there'))
    expect(screen.queryByText(CONFIRMATION)).toBeNull()
  })

  it('hides "Also block this member" unless blocking is on', () => {
    open()
    expect(screen.queryByText('Also block this member')).toBeNull()
  })

  it('with blocking on, the box blocks the author after the report', async () => {
    const { onDone } = open({ canBlock: true })
    fireEvent.click(screen.getByText('Harassment or bullying'))
    fireEvent.click(screen.getByText('Also block this member'))
    fireEvent.click(screen.getByRole('button', { name: 'Send report' }))
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ blocked: true }))
    expect(calls.map((c) => c.url)).toEqual(['/api/community/reports', '/api/community/blocks/u-bad'])
  })
})
