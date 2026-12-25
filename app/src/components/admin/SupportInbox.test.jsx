// The Admin Support inbox (2026-12-10): who waits longest is first, notes and saved replies, feedback answered.
// 2026-12-23: the open conversation is `?t=` in the URL, the card leads with who is waiting and the on-time share,
// and the digest can be sent by hand.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import SupportInbox, { digestResultLine, fillSavedReply, isLongWait, onTimeLine, sortForInbox, waitedFor } from './SupportInbox'

let posts
let gets
let tickets
let feedback
let saved
let threads
let threadFailStatus
let digestAnswer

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

/** A server-style stamp (UTC, no zone) this many hours ago. */
const hoursAgo = (h) => new Date(Date.now() - h * 3.6e6).toISOString().slice(0, 19).replace('T', ' ')

beforeEach(() => {
  posts = []
  gets = []
  tickets = [
    { id: 'a', subject: 'Answered', status: 'in_progress', updated_at: '2026-12-10 12:00:00', waiting_since: null, message_count: 2, email: 'a@x.dev' },
    { id: 'b', subject: 'Waiting a little', status: 'open', updated_at: '2026-12-10 11:00:00', waiting_since: '2026-12-10 11:00:00', message_count: 1, email: 'b@x.dev' },
    { id: 'c', subject: 'Waiting longest', status: 'open', updated_at: '2026-12-10 09:00:00', waiting_since: '2026-12-09 09:00:00', message_count: 1, email: 'c@x.dev' },
  ]
  feedback = [{ id: 'f1', user_id: 'u1', email: 'pat@x.dev', page: '/charts', message: 'Add weekly RS', kind: 'idea', status: 'new', created_at: '2026-12-10 08:00:00' }]
  saved = [{ id: 's1', title: 'Refund done', body: 'Hi {name}, refunded.' }]
  threads = { t1: thread }
  threadFailStatus = 404
  digestAnswer = () => ({ ok: true, status: 200, json: async () => ({ ok: true, discord: true, pushed: 1 }) })
  global.fetch = vi.fn(async (url, init) => {
    const u = String(url)
    if (init?.method === 'POST') {
      posts.push({ url: u, body: JSON.parse(init.body) })
      if (u === '/api/auth/admin/support/digest/send') return digestAnswer()
      return { ok: true, json: async () => (u.includes('/admin/feedback/') ? { ticket_id: 't1' } : { ok: true }) }
    }
    gets.push(u)
    if (u.startsWith('/api/auth/admin/tickets?')) return { ok: true, json: async () => tickets }
    if (u.startsWith('/api/auth/admin/feedback')) return { ok: true, json: async () => feedback }
    if (u === '/api/auth/admin/support/saved-replies') return { ok: true, json: async () => ({ replies: saved }) }
    const one = /^\/api\/auth\/admin\/tickets\/([^/?]+)$/.exec(u)
    if (one) {
      return threads[one[1]]
        ? { ok: true, status: 200, json: async () => threads[one[1]] }
        : { ok: false, status: threadFailStatus, json: async () => ({ detail: 'Ticket not found' }) }
    }
    if (/^\/api\/auth\/tickets\/[^/]+\/attachments$/.test(u)) return { ok: true, json: async () => ({ attachments: [] }) }
    return { ok: true, json: async () => ({}) }
  })
})
afterEach(() => { vi.restoreAllMocks() })

// Where the router is, and a Back button: closing must not leave an entry behind.
function Where() {
  const loc = useLocation()
  const navigate = useNavigate()
  return (
    <>
      <output data-testid="where">{loc.pathname + loc.search}</output>
      <button type="button" onClick={() => navigate(-1)}>Browser back</button>
    </>
  )
}
function renderInbox(stats = {}, entries = ['/admin?section=support']) {
  return render(
    <MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
      <SupportInbox stats={stats} />
      <Where />
    </MemoryRouter>,
  )
}
const where = () => screen.getByTestId('where').textContent

describe('the list', () => {
  it('opens on "Waiting on us" when someone waits, longest wait first', async () => {
    renderInbox({ open: 2, in_progress: 1 })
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

  it('no stamp, or one that does not parse, is no wait at all (never "NaNd" or a wait since 1970)', () => {
    expect(waitedFor(null)).toBe('')
    expect(waitedFor(undefined)).toBe('')
    expect(waitedFor('not a date')).toBe('')
    expect(isLongWait(null)).toBe(false)
    expect(isLongWait('not a date')).toBe(false)
    expect(isLongWait(hoursAgo(30))).toBe(true)
    expect(isLongWait(hoursAgo(2))).toBe(false)
  })
})

describe('a conversation', () => {
  async function openIt() {
    tickets = [{ id: 't1', subject: 'Chart froze', status: 'open', updated_at: '2026-12-10 11:00:00', waiting_since: null, message_count: 2 }]
    renderInbox({})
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

describe('the conversation has an address: /admin?section=support&t=<id>', () => {
  beforeEach(() => {
    tickets = [{ id: 't1', subject: 'Chart froze', status: 'open', updated_at: '2026-12-10 11:00:00', waiting_since: null, message_count: 2 }]
  })

  it('a link with t opens that conversation', async () => {
    renderInbox({}, ['/admin?section=support&t=t1'])
    const d = await screen.findByRole('dialog', { name: 'Conversation' })
    expect(await within(d).findByRole('heading', { name: 'Chart froze' })).toBeInTheDocument()
    expect(within(d).getByText('Try now')).toBeInTheDocument()
    expect(gets).toContain('/api/auth/admin/tickets/t1')
  })

  it('closing takes t out of the address without adding a history entry', async () => {
    renderInbox({}, ['/admin?section=members', '/admin?section=support&t=t1'])
    const d = await screen.findByRole('dialog', { name: 'Conversation' })
    await within(d).findByText('Try now')
    fireEvent.click(within(d).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Conversation' })).toBeNull())
    expect(where()).toBe('/admin?section=support')
    // One Back leaves the inbox. Had closing pushed, Back would land on the conversation again.
    fireEvent.click(screen.getByRole('button', { name: 'Browser back' }))
    await waitFor(() => expect(where()).toBe('/admin?section=members'))
    expect(screen.queryByRole('dialog', { name: 'Conversation' })).toBeNull()
  })

  it('opening one from the list puts its id in the address, also without a history entry', async () => {
    renderInbox({}, ['/admin?section=members', '/admin?section=support'])
    fireEvent.click(await screen.findByRole('button', { name: 'Open: Chart froze' }))
    await screen.findByRole('dialog', { name: 'Conversation' })
    expect(where()).toBe('/admin?section=support&t=t1')
    fireEvent.click(screen.getByRole('button', { name: 'Browser back' }))
    await waitFor(() => expect(where()).toBe('/admin?section=members'))
  })

  it('closing puts focus back on the row that opened it', async () => {
    renderInbox({})
    const row = await screen.findByRole('button', { name: 'Open: Chart froze' })
    fireEvent.click(row)
    const d = await screen.findByRole('dialog', { name: 'Conversation' })
    await waitFor(() => expect(document.activeElement).toBe(d))
    fireEvent.click(within(d).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open: Chart froze' })))
  })

  it('an id the server does not know shows the inbox and one plain line', async () => {
    renderInbox({}, ['/admin?section=support&t=gone-1'])
    expect(await screen.findByText('That conversation was not found.')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Conversation' })).toBeNull())
    expect(screen.getByRole('button', { name: 'Open: Chart froze' })).toBeInTheDocument()
    expect(where()).toBe('/admin?section=support')
    expect(gets).toContain('/api/auth/admin/tickets/gone-1')
    // Opening a real one takes the line away.
    fireEvent.click(screen.getByRole('button', { name: 'Open: Chart froze' }))
    await screen.findByRole('dialog', { name: 'Conversation' })
    expect(screen.queryByText('That conversation was not found.')).toBeNull()
  })

  it('a t that cannot be a ticket id is not found too, and is never sent to the server', async () => {
    renderInbox({}, ['/admin?section=support&t=..%2Fusers'])
    expect(await screen.findByText('That conversation was not found.')).toBeInTheDocument()
    await waitFor(() => expect(where()).toBe('/admin?section=support'))
    expect(screen.queryByRole('dialog', { name: 'Conversation' })).toBeNull()
    expect(gets.some(u => u.includes('users'))).toBe(false)
  })

  it('a read that fails says it did not load, and can be tried again: it is not "not found"', async () => {
    threadFailStatus = 500
    threads = {}
    renderInbox({}, ['/admin?section=support&t=t1'])
    const d = await screen.findByRole('dialog', { name: 'Conversation' })
    expect(await within(d).findByText('That conversation didn’t load.')).toBeInTheDocument()
    expect(screen.queryByText('That conversation was not found.')).toBeNull()
    expect(where()).toBe('/admin?section=support&t=t1')
    threads = { t1: thread }
    fireEvent.click(within(d).getByRole('button', { name: 'Try again' }))
    expect(await within(d).findByText('Try now')).toBeInTheDocument()
  })
})

describe('the line the inbox leads with', () => {
  const ON_TIME = { pct: 62, answered_in_time: 8, total: 13 }

  it('says how many wait on us (not how many are open) and how long the first of them has waited', async () => {
    renderInbox({ open: 5, in_progress: 1, waiting: 2, oldest_waiting_at: hoursAgo(72), on_time: ON_TIME })
    expect(screen.getByTestId('inbox-waiting').textContent).toBe('2 waiting on us, oldest 3d')
    await screen.findByRole('tab', { name: 'Waiting on us (2)' })
  })

  it('shows the share answered within one business day', async () => {
    renderInbox({ waiting: 2, oldest_waiting_at: hoursAgo(72), on_time: ON_TIME })
    expect(screen.getByText('Answered within one business day: 62% (8 of 13, last 90 days)')).toBeInTheDocument()
    await screen.findByRole('tab', { name: 'Waiting on us (2)' })
  })

  it('leaves that sentence out when the server has no number (null, or an older server with no field)', async () => {
    const { unmount } = renderInbox({ waiting: 2, oldest_waiting_at: hoursAgo(72), on_time: null })
    expect(screen.getByTestId('inbox-waiting')).toBeInTheDocument()
    expect(screen.queryByText(/Answered within one business day/)).toBeNull()
    await screen.findByRole('tab', { name: 'Waiting on us (2)' })
    unmount()
    renderInbox({ waiting: 2, oldest_waiting_at: hoursAgo(72) })
    expect(screen.queryByText(/Answered within one business day/)).toBeNull()
    await screen.findByRole('tab', { name: 'Waiting on us (2)' })
  })

  it('says so when nobody waits', async () => {
    renderInbox({ waiting: 0, oldest_waiting_at: null, on_time: ON_TIME })
    expect(screen.getByTestId('inbox-waiting').textContent).toBe('Nobody is waiting on us.')
    await screen.findByRole('tab', { name: 'Waiting on us (2)' })
  })

  it('counts from the list when the stats have not arrived, and says nothing before either has', async () => {
    renderInbox(null)
    expect(screen.queryByTestId('inbox-waiting')).toBeNull()
    await screen.findByRole('tab', { name: 'Waiting on us (2)' })
    expect(screen.getByTestId('inbox-waiting').textContent).toMatch(/^2 waiting on us, oldest \d+[mhd]$/)
  })

  it('the sentence helpers', () => {
    expect(onTimeLine(ON_TIME)).toBe('Answered within one business day: 62% (8 of 13, last 90 days)')
    expect(onTimeLine(null)).toBe('')
    expect(onTimeLine(undefined)).toBe('')
    expect(onTimeLine({ pct: 0, answered_in_time: 0, total: 0 })).toBe('')
    expect(digestResultLine({ ok: true, discord: true, pushed: 2 })).toBe('Posted to Discord, and sent as a notification to admin devices that have them on.')
    expect(digestResultLine({ ok: true, discord: true, pushed: 0 })).toBe('Posted to Discord. No notification went out.')
    expect(digestResultLine({ ok: true, discord: false, pushed: 1 })).toBe('Sent as a notification to admin devices that have them on. Not posted to Discord.')
    expect(digestResultLine({ ok: true, discord: false, pushed: 0 })).toBe('')
  })
})

describe('"Send today’s digest now"', () => {
  const SEND = 'Send today’s digest now'

  it('posts the digest and then reads where it went', async () => {
    renderInbox({})
    fireEvent.click(await screen.findByRole('button', { name: SEND }))
    expect(await screen.findByText('Posted to Discord, and sent as a notification to admin devices that have them on.')).toBeInTheDocument()
    expect(posts.map(p => p.url)).toEqual(['/api/auth/admin/support/digest/send'])
    // It went: the button is not offered again, so a second tap cannot post it twice.
    expect(screen.queryByRole('button', { name: SEND })).toBeNull()
  })

  it('a refused send says it did not send, and the button is still there to try again', async () => {
    digestAnswer = () => ({ ok: false, status: 500, json: async () => ({ detail: 'boom' }) })
    renderInbox({})
    fireEvent.click(await screen.findByRole('button', { name: SEND }))
    expect(await screen.findByRole('alert')).toHaveTextContent('It didn’t send. Try again.')
    expect(screen.queryByText('Posted to Discord, and sent as a notification to admin devices that have them on.')).toBeNull()
    digestAnswer = () => ({ ok: true, status: 200, json: async () => ({ ok: true, discord: true, pushed: 1 }) })
    fireEvent.click(screen.getByRole('button', { name: SEND }))
    expect(await screen.findByText('Posted to Discord, and sent as a notification to admin devices that have them on.')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a send that reached neither place did not send', async () => {
    digestAnswer = () => ({ ok: true, status: 200, json: async () => ({ ok: true, discord: false, pushed: 0 }) })
    renderInbox({})
    fireEvent.click(await screen.findByRole('button', { name: SEND }))
    expect(await screen.findByRole('alert')).toHaveTextContent('It didn’t send. Try again.')
  })

  it('a send that reached only Discord says only Discord', async () => {
    digestAnswer = () => ({ ok: true, status: 200, json: async () => ({ ok: true, discord: true, pushed: 0 }) })
    renderInbox({})
    fireEvent.click(await screen.findByRole('button', { name: SEND }))
    expect(await screen.findByText('Posted to Discord. No notification went out.')).toBeInTheDocument()
  })
})

describe('feedback', () => {
  it('a reply to feedback opens the conversation it started', async () => {
    renderInbox({})
    fireEvent.click(await screen.findByRole('button', { name: 'Reply' }))
    fireEvent.change(screen.getByLabelText('Reply to pat@x.dev'), { target: { value: 'On the list!' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    await waitFor(() => expect(posts[0]).toEqual({ url: '/api/auth/admin/feedback/f1/reply', body: { message: 'On the list!' } }))
    expect(await screen.findByRole('dialog', { name: 'Conversation' })).toBeInTheDocument()
    expect(where()).toBe('/admin?section=support&t=t1')
  })

  it('"No reply needed" puts feedback aside: it leaves New without a reply, and can still be answered', async () => {
    const real = globalThis.fetch
    globalThis.fetch = vi.fn(async (url, init) => {
      if (init?.method === 'POST' && String(url) === '/api/auth/admin/feedback/f1/read') feedback = [{ ...feedback[0], status: 'read' }]
      return real(url, init)
    })
    renderInbox({})
    expect(await screen.findByRole('tab', { name: 'New (1)' })).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: 'No reply needed' }))
    await waitFor(() => expect(posts).toEqual([{ url: '/api/auth/admin/feedback/f1/read', body: {} }]))
    expect(await screen.findByText('No new feedback.')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'New (0)' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'All feedback' }))
    expect(await screen.findByText('Read, no reply needed')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reply' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'No reply needed' })).toBeNull()
  })

  it('when putting it aside fails it says so, and the feedback stays in New', async () => {
    const real = globalThis.fetch
    globalThis.fetch = vi.fn(async (url, init) => (
      init?.method === 'POST' && String(url).endsWith('/read') ? { ok: false, status: 500, json: async () => ({}) } : real(url, init)))
    renderInbox({})
    fireEvent.click(await screen.findByRole('button', { name: 'No reply needed' }))
    expect(await screen.findByText('That didn’t save. Try again.')).toBeInTheDocument()
    expect(screen.getByText('Add weekly RS')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'New (1)' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'No reply needed' })).toBeEnabled()
  })

  it('feedback already answered offers neither button', async () => {
    feedback = [{ ...feedback[0], status: 'replied', ticket_id: 't1' }]
    renderInbox({})
    fireEvent.click(await screen.findByRole('tab', { name: 'All feedback' }))
    expect(await screen.findByText('Replied')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'No reply needed' })).toBeNull()
    expect(screen.getByRole('tab', { name: 'New (0)' })).toBeInTheDocument()
  })
})

describe('the count on the lead line', () => {
  it('is asked for again as the inbox opens (the Admin page read it when IT opened)', async () => {
    const onStatsChanged = vi.fn()
    render(
      <MemoryRouter initialEntries={['/admin?section=support']}>
        <SupportInbox stats={{ waiting: 2 }} onStatsChanged={onStatsChanged} />
      </MemoryRouter>,
    )
    await screen.findByRole('tab', { name: 'Waiting on us (2)' })
    expect(onStatsChanged).toHaveBeenCalledTimes(1)
  })
})
