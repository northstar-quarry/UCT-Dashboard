// The Admin Support inbox (2026-12-10): who waits longest is first, notes and saved replies, feedback answered.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import SupportInbox, { fillSavedReply, sortForInbox, waitedFor } from './SupportInbox'

let posts
let tickets
let feedback
let saved

const thread = {
  ticket: { id: 't1', subject: 'Chart froze', status: 'open', priority: 'normal', email: 'pat@x.dev', user_display_name: 'Pat Member',
    created_at: '2026-12-10 10:00:00', member_seen_at: '2026-12-10 11:30:00', user_id: 'u1' },
  messages: [
    { id: 'm1', sender_role: 'user', message: 'It froze', created_at: '2026-12-10 10:00:00' },
    { id: 'm2', sender_role: 'note', message: 'Safari only', created_at: '2026-12-10 10:30:00', display_name: 'Ana' },
    { id: 'm3', sender_role: 'admin', message: 'Try now', created_at: '2026-12-10 11:00:00' },
  ],
  member: { plan: 'pro', plan_status: 'active', joined_at: '2026-01-01 00:00:00', other_tickets: [{ id: 't0', subject: 'Old one', status: 'resolved', created_at: '2026-06-01 00:00:00' }] },
}

beforeEach(() => {
  posts = []
  tickets = [
    { id: 'a', subject: 'Answered', status: 'in_progress', updated_at: '2026-12-10 12:00:00', waiting_since: null, message_count: 2, email: 'a@x.dev' },
    { id: 'b', subject: 'Waiting a little', status: 'open', updated_at: '2026-12-10 11:00:00', waiting_since: '2026-12-10 11:00:00', message_count: 1, email: 'b@x.dev' },
    { id: 'c', subject: 'Waiting longest', status: 'open', updated_at: '2026-12-10 09:00:00', waiting_since: '2026-12-09 09:00:00', message_count: 1, email: 'c@x.dev' },
  ]
  feedback = [{ id: 'f1', user_id: 'u1', email: 'pat@x.dev', page: '/charts', message: 'Add weekly RS', kind: 'idea', status: 'new', created_at: '2026-12-10 08:00:00' }]
  saved = [{ id: 's1', title: 'Refund done', body: 'Hi {name}, refunded.' }]
  global.fetch = vi.fn(async (url, init) => {
    const u = String(url)
    if (init?.method === 'POST') {
      posts.push({ url: u, body: JSON.parse(init.body) })
      return { ok: true, json: async () => (u.includes('/admin/feedback/') ? { ticket_id: 't1' } : { ok: true }) }
    }
    if (u.startsWith('/api/auth/admin/tickets?')) return { ok: true, json: async () => tickets }
    if (u.startsWith('/api/auth/admin/feedback')) return { ok: true, json: async () => feedback }
    if (u === '/api/auth/admin/support/saved-replies') return { ok: true, json: async () => ({ replies: saved }) }
    if (u === '/api/auth/admin/tickets/t1') return { ok: true, json: async () => thread }
    if (u === '/api/auth/tickets/t1/attachments') return { ok: true, json: async () => ({ attachments: [] }) }
    return { ok: true, json: async () => ({}) }
  })
})
afterEach(() => { vi.restoreAllMocks() })

describe('the list', () => {
  it('opens on "Waiting on us" when someone waits, longest wait first', async () => {
    render(<SupportInbox stats={{ open: 2, in_progress: 1 }} />)
    expect(await screen.findByRole('tab', { name: 'Waiting on us (2)', selected: true })).toBeInTheDocument()
    const rows = screen.getAllByRole('button', { name: /^Open: / }).map(b => b.getAttribute('aria-label'))
    expect(rows).toEqual(['Open: Waiting longest', 'Open: Waiting a little'])
    fireEvent.click(screen.getByRole('tab', { name: 'All' }))
    expect(screen.getAllByRole('button', { name: /^Open: / })).toHaveLength(3)
  })

  it('pure helpers', () => {
    expect(sortForInbox(tickets).map(t => t.id)).toEqual(['c', 'b', 'a'])
    expect(waitedFor('2026-12-10 10:00:00', Date.parse('2026-12-10T13:00:00Z'))).toBe('3h')
    expect(fillSavedReply('Hi {name}, done. {name}!', 'Pat Member')).toBe('Hi Pat, done. Pat!')
    expect(fillSavedReply('Hi {name}', '')).toBe('Hi there')
  })
})

describe('a conversation', () => {
  async function openIt() {
    tickets = [{ id: 't1', subject: 'Chart froze', status: 'open', updated_at: '2026-12-10 11:00:00', waiting_since: null, message_count: 2 }]
    render(<SupportInbox stats={{}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Open: Chart froze' }))
    return screen.findByRole('dialog', { name: 'Conversation' })
  }

  it('shows the member, the note as a note, and "Seen by member"', async () => {
    const d = await openIt()
    expect(await within(d).findByText('Internal note · Ana')).toBeInTheDocument()
    expect(within(d).getByText('Seen by member')).toBeInTheDocument()
    expect(within(d).getByText('1 other conversation')).toBeInTheDocument()
  })

  it('the drawer takes focus when it opens and Escape closes it', async () => {
    const d = await openIt()
    await waitFor(() => expect(document.activeElement).toBe(d))
    fireEvent.keyDown(within(d).getByText('Chart froze', { selector: 'h2, h3, div' }), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Conversation' })).toBeNull())
  })

  it('an internal note posts as a note; a saved reply fills in the first name; send and resolve', async () => {
    const d = await openIt()
    await within(d).findByText('Try now')
    fireEvent.click(within(d).getByRole('tab', { name: 'Internal note' }))
    fireEvent.change(within(d).getByLabelText('Internal note'), { target: { value: 'checking logs' } })
    fireEvent.click(within(d).getByRole('button', { name: 'Add note' }))
    await waitFor(() => expect(posts[0]).toEqual({ url: '/api/auth/admin/tickets/t1/reply', body: { message: 'checking logs', note: true, resolve: false } }))

    fireEvent.click(within(d).getByRole('tab', { name: 'Reply to member' }))
    fireEvent.change(within(d).getByLabelText('Insert a saved reply'), { target: { value: 's1' } })
    expect(within(d).getByLabelText('Reply to member').value).toBe('Hi Pat, refunded.')
    fireEvent.click(within(d).getByRole('button', { name: 'Send and resolve' }))
    await waitFor(() => expect(posts[1].body).toEqual({ message: 'Hi Pat, refunded.', note: false, resolve: true }))
  })
})

describe('feedback', () => {
  it('a reply to feedback opens the conversation it started', async () => {
    render(<SupportInbox stats={{}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Reply' }))
    fireEvent.change(screen.getByLabelText('Reply to pat@x.dev'), { target: { value: 'On the list!' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    await waitFor(() => expect(posts[0]).toEqual({ url: '/api/auth/admin/feedback/f1/reply', body: { message: 'On the list!' } }))
    expect(await screen.findByRole('dialog', { name: 'Conversation' })).toBeInTheDocument()
  })
})
