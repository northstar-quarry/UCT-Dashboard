// The Admin Support inbox (2026-12-10): who waits longest is first, notes and saved replies, feedback answered.
// 2026-12-23: the open conversation is `?t=` in the URL, the card leads with who is waiting and the on-time share,
// and the digest can be sent by hand.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import SupportInbox, {
  digestResultLine, fillSavedReply, isLongWait, matchesSearch, onTimeLine, pictureLine, recordingLine, refNo, sentRows, shotAlt,
  sortForInbox, waitedFor,
} from './SupportInbox'
import { KIND_COPY } from '../help/reportCopy'

const CSS = readFileSync(join(globalThis.process.cwd(), 'src/components/admin/SupportInbox.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
/** Everything inside every `@media <query> { ... }` block of the stylesheet, joined. */
function mediaBlock(query) {
  const open = `@media ${query} {`
  let out = ''
  for (let at = CSS.indexOf(open); at !== -1; at = CSS.indexOf(open, at + 1)) {
    let depth = 1
    let i = at + open.length
    const from = i
    for (; i < CSS.length && depth > 0; i++) depth += CSS[i] === '{' ? 1 : CSS[i] === '}' ? -1 : 0
    out += CSS.slice(from, i - 1)
  }
  return out
}
/** The declarations of the rule whose selector is exactly `selector`, in `css`. '' when there is none. */
function rule(css, selector) {
  const m = new RegExp(`(?:^|[}\\n])\\s*${selector.replace(/[.:+]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(css)
  return m ? m[1].replace(/\s+/g, ' ').trim() : ''
}

let posts
let gets
let cardReads
let tickets
let feedback
let saved
let threads
let threadFailStatus
let digestAnswer
let beyond          // conversations the server has that the list (its 200 newest) did not load
let answerNo        // how the server answers ?no=<n>
let shots           // the images on the open conversation (GET /api/auth/tickets/<id>/attachments)
let deletes         // Release 5: every DELETE of a hand-off
let handoffAnswer   // Release 5: how the server answers the two hand-off routes: (url, method, body) => response

const thread = {
  ticket: { id: 't1', subject: 'Chart froze', status: 'open', priority: 'normal', email: 'pat@x.dev', user_display_name: 'Pat Member',
    created_at: '2026-12-10 10:00:00', member_seen_at: '2026-12-10 11:30:00', user_id: 'u1' },
  messages: [
    { id: 'm1', sender_role: 'user', message: 'It froze', created_at: '2026-12-10 10:00:00' },
    { id: 'm2', sender_role: 'note', message: 'Safari only', created_at: '2026-12-10 10:30:00', display_name: 'Ana' },
    { id: 'm3', sender_role: 'admin', message: 'Try now', created_at: '2026-12-10 11:00:00' },
  ],
  member: { plan: 'pro', plan_status: 'active', joined_at: '2026-01-01 00:00:00', other_tickets: [{ id: 't0', public_no: 1001, subject: 'Old one', status: 'resolved', created_at: '2026-06-01 00:00:00' }] },
}

/** A server-style stamp (UTC, no zone) this many hours ago. */
const hoursAgo = (h) => new Date(Date.now() - h * 3.6e6).toISOString().slice(0, 19).replace('T', ' ')

beforeEach(() => {
  posts = []
  gets = []
  cardReads = []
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
  beyond = []
  shots = []
  answerNo = (n) => ({ ok: true, status: 200, json: async () => beyond.filter(t => t.public_no === n) })
  deletes = []
  handoffAnswer = () => ({ ok: true, status: 200, json: async () => ({ handoff: null }) })
  global.fetch = vi.fn(async (url, init) => {
    const u = String(url)
    if (init?.method === 'DELETE' && u.endsWith('/handoff')) {
      deletes.push(u)
      return handoffAnswer(u, 'DELETE')
    }
    if (init?.method === 'POST') {
      posts.push({ url: u, body: JSON.parse(init.body) })
      if (u.endsWith('/handoff')) return handoffAnswer(u, 'POST', JSON.parse(init.body))
      if (u === '/api/auth/admin/support/digest/send') return digestAnswer()
      return { ok: true, json: async () => (u.includes('/admin/feedback/') ? { ticket_id: 't1' } : { ok: true }) }
    }
    // Release 6's two cards read their own data. They are answered apart, so `gets` stays the inbox's own reads.
    if (u.startsWith('/api/auth/admin/discord-reports')) {
      cardReads.push(u)
      return { ok: true, status: 200, json: async () => ({ new: 0, reports: [] }) }
    }
    if (u === '/api/auth/admin/whats-new') {
      cardReads.push(u)
      return { ok: true, status: 200, json: async () => ({ this_week: '2026-12-21', discord_ready: false, weeks: [] }) }
    }
    // "Notice to members" (2026-12-26) reads its own data too
    if (u === '/api/auth/admin/support/notice') {
      cardReads.push(u)
      return { ok: true, status: 200, json: async () => ({ notice: null, hours: 24, max: 160 }) }
    }
    gets.push(u)
    const asked = /^\/api\/auth\/admin\/tickets\?no=(\d+)$/.exec(u)
    if (asked) return answerNo(Number(asked[1]))
    if (u.startsWith('/api/auth/admin/tickets?')) return { ok: true, json: async () => tickets }
    if (u.startsWith('/api/auth/admin/feedback')) return { ok: true, json: async () => feedback }
    if (u === '/api/auth/admin/support/saved-replies') return { ok: true, json: async () => ({ replies: saved }) }
    const one = /^\/api\/auth\/admin\/tickets\/([^/?]+)$/.exec(u)
    if (one) {
      return threads[one[1]]
        ? { ok: true, status: 200, json: async () => threads[one[1]] }
        : { ok: false, status: threadFailStatus, json: async () => ({ detail: 'Ticket not found' }) }
    }
    if (/^\/api\/auth\/tickets\/[^/]+\/attachments$/.test(u)) return { ok: true, json: async () => ({ attachments: shots }) }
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

describe('Release 6: the cards the inbox places', () => {
  it('Notice to members sits under the conversations; From Discord between Feedback and Saved replies; the What\'s new editor last', async () => {
    const { container } = renderInbox()
    await waitFor(() => expect(container.querySelector('#member-notice')).not.toBeNull())
    await waitFor(() => expect(container.querySelector('#from-discord')).not.toBeNull())
    await waitFor(() => expect(container.querySelector('#whats-new-editor')).not.toBeNull())
    const cards = [...container.querySelector('#from-discord').parentElement.children].filter(el => el.tagName === 'SECTION')
    expect(cards.map(el => el.id || el.getAttribute('aria-labelledby'))).toEqual(
      ['inbox-title', 'member-notice', 'fb-title', 'from-discord', 'saved-title', 'whats-new-editor'])
    expect(cardReads.some(u => u.startsWith('/api/auth/admin/discord-reports?status='))).toBe(true)
    expect(cardReads).toContain('/api/auth/admin/whats-new')
    expect(cardReads).toContain('/api/auth/admin/support/notice')
    expect(gets.some(u => u.includes('discord-reports') || u.includes('whats-new') || u.includes('/support/notice'))).toBe(false)
  })

  it('opening the inbox posts no notice: only his own press of Post does (MemberNotice.test.jsx)', async () => {
    const { container } = renderInbox()
    await waitFor(() => expect(container.querySelector('#member-notice')).not.toBeNull())
    expect(posts.filter(p => p.url.includes('/support/notice'))).toEqual([])
  })
})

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

  it('the member\'s other conversations lead with their R-number, and a closed one reads "Closed"', async () => {
    const d = await openIt()
    const other = await within(d).findByRole('button', { name: /Old one/ })
    expect(other.textContent).toBe('R-1001Old one')
    expect(other.firstElementChild.textContent).toBe('R-1001')
    expect(other.closest('li').textContent).toMatch(/^R-1001Old oneClosed · /)
  })

  it('the drawer takes focus when it opens and Escape closes it', async () => {
    const d = await openIt()
    await waitFor(() => expect(document.activeElement).toBe(d))
    fireEvent.keyDown(within(d).getByText('Chart froze', { selector: 'h2, h3, div' }), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Conversation' })).toBeNull())
  })

  it('an internal note posts as a note; a saved reply fills in the first name; send and close', async () => {
    const d = await openIt()
    await within(d).findByText('Try now')
    fireEvent.click(within(d).getByRole('tab', { name: 'Internal note' }))
    fireEvent.change(within(d).getByLabelText('Internal note'), { target: { value: 'checking logs' } })
    fireEvent.click(within(d).getByRole('button', { name: 'Add note' }))
    await waitFor(() => expect(posts[0]).toEqual({ url: '/api/auth/admin/tickets/t1/reply', body: { message: 'checking logs', note: true, resolve: false, seen_message_id: 'm3' } }))

    fireEvent.click(within(d).getByRole('tab', { name: 'Reply to member' }))
    fireEvent.change(within(d).getByLabelText('Insert a saved reply'), { target: { value: 's1' } })
    expect(within(d).getByLabelText('Reply to member').value).toBe('Hi Pat, refunded.')
    expect(within(d).queryByRole('button', { name: 'Send and resolve' })).toBeNull()
    fireEvent.change(within(d).getByLabelText('Close as'), { target: { value: 'answered' } })
    fireEvent.click(within(d).getByRole('button', { name: 'Send and close' }))
    await waitFor(() => expect(posts[1].body).toEqual({ message: 'Hi Pat, refunded.', note: false, resolve: false, outcome: 'answered', seen_message_id: 'm3' }))
  })
})

// Release 2 (2026-12-23): the number a member reads as "Report 1042" is "R-1042" here; the search finds it; the drawer
// shows what the report carried; and closing says how it ended. Every address below is made up.
describe('the report number', () => {
  beforeEach(() => {
    tickets = [
      { id: 't1', public_no: 1042, kind: 'problem', subject: 'Chart froze', status: 'open', updated_at: '2026-12-10 11:00:00', waiting_since: null, message_count: 2, email: 'm@local.dev' },
      { id: 't2', public_no: 1043, kind: 'idea', subject: 'Weekly RS line', status: 'open', updated_at: '2026-12-10 10:00:00', waiting_since: null, message_count: 1, email: 'n@local.dev' },
      { id: 't3', public_no: 1107, kind: 'question', subject: 'Error 104 on sign-in', status: 'open', updated_at: '2026-12-10 09:00:00', waiting_since: null, message_count: 1, email: 'o@local.dev' },
    ]
    threads = { t1: { ...thread, ticket: { ...thread.ticket, public_no: 1042, kind: 'problem', email: 'm@local.dev' } } }
  })
  const rowNames = () => screen.queryAllByRole('button', { name: /^Open: / }).map(b => b.getAttribute('aria-label'))

  it('leads the row and the drawer head, before the subject', async () => {
    renderInbox({})
    const row = await screen.findByRole('button', { name: 'Open: R-1042 Chart froze' })
    expect(row.querySelector('[class*="rowSubject"]').textContent).toBe('R-1042Chart froze')
    fireEvent.click(row)
    const d = await screen.findByRole('dialog', { name: 'Conversation' })
    const head = await within(d).findByRole('heading', { level: 2 })
    expect(head.textContent).toBe('R-1042Chart froze')
    expect(head.firstElementChild.textContent).toBe('R-1042')
  })

  it('a row with no number (an older server) reads as it did', async () => {
    tickets = [{ id: 't1', subject: 'Chart froze', status: 'open', updated_at: '2026-12-10 11:00:00', waiting_since: null, message_count: 2 }]
    renderInbox({})
    const row = await screen.findByRole('button', { name: 'Open: Chart froze' })
    expect(row.textContent).not.toMatch(/R-/)
    expect(refNo(null)).toBe('')
    expect(refNo(0)).toBe('')
    expect(refNo('abc')).toBe('')
    expect(refNo(1042)).toBe('R-1042')
  })

  it('the search box says what it finds', async () => {
    renderInbox({})
    expect(await screen.findByPlaceholderText('Search words, email or number')).toBeInTheDocument()
  })

  it.each([
    ['1042', ['Open: R-1042 Chart froze']],
    ['R-1042', ['Open: R-1042 Chart froze']],
    ['r-1042', ['Open: R-1042 Chart froze']],
    ['#1042', ['Open: R-1042 Chart froze']],
    ['R-104', ['Open: R-1042 Chart froze', 'Open: R-1043 Weekly RS line']],           // the start of the number
    ['104', ['Open: R-1042 Chart froze', 'Open: R-1043 Weekly RS line', 'Open: R-1107 Error 104 on sign-in']],   // digits alone: the number or the words
    ['#104', ['Open: R-1042 Chart froze', 'Open: R-1043 Weekly RS line']],            // marked as a number: never the words
    ['R-42', []],                                                                      // a prefix, not "contains"
    ['weekly', ['Open: R-1043 Weekly RS line']],
    ['n@local', ['Open: R-1043 Weekly RS line']],
  ])('typing "%s" finds %j', async (typed, found) => {
    renderInbox({})
    await screen.findByRole('button', { name: 'Open: R-1042 Chart froze' })
    fireEvent.change(screen.getByLabelText('Search conversations'), { target: { value: typed } })
    expect(rowNames()).toEqual(found)
  })

  it.each([['r1042', ['Open: R-1042 Chart froze']], ['R104', ['Open: R-1042 Chart froze', 'Open: R-1043 Weekly RS line']]])(
    '"%s" (no hyphen) is a number too: %j, never the words', async (typed, found) => {
      renderInbox({})
      await screen.findByRole('button', { name: 'Open: R-1042 Chart froze' })
      fireEvent.change(screen.getByLabelText('Search conversations'), { target: { value: typed } })
      expect(rowNames()).toEqual(found)
    })

  it('matchesSearch: a marked number is the number and nothing else, even when the words quote it', () => {
    const quoting = { subject: 'Same as r1042 and #1042 again', email: 'm@local.dev', public_no: 1099 }
    for (const typed of ['r1042', 'R-1042', '#1042']) expect(matchesSearch(quoting, typed), typed).toBe(false)
    expect(matchesSearch(quoting, '1042')).toBe(true)              // CONTROL: digits alone do read the words
    expect(matchesSearch(quoting, '#1099')).toBe(true)             // CONTROL: and its own number finds it
  })

  it('matchesSearch: a number search never matches a row without a number', () => {
    expect(matchesSearch({ subject: 'Old one', email: 'm@local.dev' }, 'R-1')).toBe(false)
    expect(matchesSearch({ subject: 'Old one', email: 'm@local.dev' }, '')).toBe(true)
    expect(matchesSearch({ subject: 'Old one', email: 'm@local.dev', public_no: 1001 }, '  R-1001 ')).toBe(true)
  })
})

// Fix round 2: the list is the 200 newest conversations, and a member can quote any number. A number no loaded row has
// is asked of the server (?no=<n>), which answers with a list of that one conversation, or an empty list.
describe('a number the list did not load', () => {
  const old = { id: 't9', public_no: 2001, kind: 'problem', subject: 'Old chart bug', status: 'resolved', outcome: 'fixed', updated_at: '2026-03-01 09:00:00', waiting_since: null, message_count: 4, email: 'm@local.dev' }
  const asks = () => gets.filter(u => u.includes('?no='))
  const rowNames = () => screen.queryAllByRole('button', { name: /^Open: / }).map(b => b.getAttribute('aria-label'))
  const type = (typed) => fireEvent.change(screen.getByLabelText('Search conversations'), { target: { value: typed } })
  // the card's own status line (the test harness's <output> is a status too)
  const said = () => within(screen.getByRole('region', { name: 'Conversations' })).queryByRole('status')
  async function ready() {
    renderInbox({})
    await screen.findByRole('tab', { name: 'Waiting on us (2)', selected: true })
  }
  beforeEach(() => { beyond = [old] })

  it.each(['2001', '#2001', 'R-2001', 'r2001'])('"%s": says it is looking, asks the server once for that number, and shows the row', async (typed) => {
    await ready()
    type(typed)
    const looking = said()
    expect(looking.textContent).toBe('Looking for R-2001…')
    expect(screen.queryByText(/Nobody is waiting|No conversations here/)).toBeNull()
    expect(await screen.findByRole('button', { name: 'Open: R-2001 Old chart bug' })).toBeInTheDocument()
    expect(asks()).toEqual(['/api/auth/admin/tickets?no=2001'])
    expect(screen.queryByText(/Looking for/)).toBeNull()
    // a closed conversation, found from the "Waiting on us" tab: a number is a name, the tab does not hide it
    expect(screen.getByRole('tab', { name: 'Waiting on us (2)', selected: true })).toBeInTheDocument()
    expect(rowNames()).toEqual(['Open: R-2001 Old chart bug'])
  })

  it('the row it finds opens like any other', async () => {
    threads = { t9: { ...thread, ticket: { ...thread.ticket, id: 't9', public_no: 2001, subject: 'Old chart bug' } } }
    await ready()
    type('R-2001')
    fireEvent.click(await screen.findByRole('button', { name: 'Open: R-2001 Old chart bug' }))
    const d = await screen.findByRole('dialog', { name: 'Conversation' })
    expect((await within(d).findByRole('heading', { level: 2 })).textContent).toBe('R-2001Old chart bug')
    expect(where()).toBe('/admin?section=support&t=t9')
  })

  it('a number nobody has: "No report has that number.", said in the same status line', async () => {
    await ready()
    type('R-3000')
    const line = said()
    expect(line.textContent).toBe('Looking for R-3000…')
    await waitFor(() => expect(line.textContent).toBe('No report has that number.'))
    expect(line).toBeInTheDocument()                     // the same element: a screen reader hears the change
    expect(asks()).toEqual(['/api/auth/admin/tickets?no=3000'])
    expect(rowNames()).toEqual([])
  })

  it('a server from before ?no= answers with its whole list: the first row is never taken for the one asked for', async () => {
    answerNo = () => ({ ok: true, status: 200, json: async () => tickets })
    await ready()
    type('2001')
    expect(await screen.findByText('No report has that number.')).toBeInTheDocument()
    expect(rowNames()).toEqual([])
  })

  it.each([
    ['the server answers 500', () => ({ ok: false, status: 500, json: async () => ({}) })],
    ['the request never lands', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('when %s it says so, and "Try again" asks again', async (_why, failing) => {
    answerNo = failing
    await ready()
    type('R-2001')
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Couldn’t look up R-2001.Try again')
    expect(screen.queryByText(/No report has that number|Looking for|No conversations here|Nobody is waiting/)).toBeNull()
    answerNo = (n) => ({ ok: true, status: 200, json: async () => beyond.filter(t => t.public_no === n) })
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(said().textContent).toBe('Looking for R-2001…')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(await screen.findByRole('button', { name: 'Open: R-2001 Old chart bug' })).toBeInTheDocument()
    expect(asks()).toEqual(['/api/auth/admin/tickets?no=2001', '/api/auth/admin/tickets?no=2001'])
  })

  it('asks after the typing pauses: one request for the number as it ended, none for the digits on the way', async () => {
    await ready()
    for (const typed of ['2', '20', '200', '2001']) type(typed)
    expect(asks()).toEqual([])                           // nothing has gone out yet
    await new Promise((r) => setTimeout(r, 150))
    expect(asks()).toEqual([])                           // nor a moment later: it waits for the typing to pause
    await screen.findByRole('button', { name: 'Open: R-2001 Old chart bug' })
    expect(asks()).toEqual(['/api/auth/admin/tickets?no=2001'])
  })

  it('an answer that lands after the search has moved on is dropped', async () => {
    let land
    answerNo = (n) => (n === 2001
      ? new Promise((resolve) => { land = () => resolve({ ok: true, status: 200, json: async () => [old] }) })
      : { ok: true, status: 200, json: async () => [] })
    await ready()
    type('2001')
    await waitFor(() => expect(asks()).toEqual(['/api/auth/admin/tickets?no=2001']))
    type('3000')
    expect(await screen.findByText('No report has that number.')).toBeInTheDocument()
    land()
    await new Promise((r) => setTimeout(r, 30))
    expect(rowNames()).toEqual([])
    expect(screen.getByText('No report has that number.')).toBeInTheDocument()
  })

  it('a loaded row with exactly that number is never asked for, and the tab does not hide it', async () => {
    tickets = [...tickets, { ...old, id: 't8', public_no: 1500, subject: 'Closed last week' }]
    await ready()
    expect(rowNames()).toEqual(['Open: Waiting longest', 'Open: Waiting a little'])   // "Waiting on us": the closed one is not listed
    type('R-1500')
    expect(rowNames()).toEqual(['Open: R-1500 Closed last week'])
    await new Promise((r) => setTimeout(r, 400))         // past the pause
    expect(asks()).toEqual([])
    expect(said()).toBeNull()
  })

  it.each(['waiting', 'R-', '#', 'error 500', '10 42', 'r-10x', 'R--2001', '0', '#0', '99999999999999999999', ''])(
    'what is not a number ("%s") is never asked of the server', async (typed) => {
      await ready()
      type(typed)
      await new Promise((r) => setTimeout(r, 380))       // well past the pause
      expect(asks()).toEqual([])
      expect(screen.queryByText(/Looking for|No report has that number/)).toBeNull()
    })

  it.each([[' # 2001 ', 2001], ['R2001', 2001], ['02001', 2001]])('"%s" asks for %i', async (typed, n) => {
    await ready()
    type(typed)
    await waitFor(() => expect(asks()).toEqual([`/api/auth/admin/tickets?no=${n}`]))
  })

  it('with rows on screen (the start of a number) the look-up stays quiet, and the exact row leads when it is found', async () => {
    tickets = [
      { id: 't1', public_no: 2001, subject: 'Chart froze', status: 'open', updated_at: '2026-12-10 11:00:00', waiting_since: '2026-12-10 11:00:00', message_count: 2 },
      { id: 't2', public_no: 2002, subject: 'Weekly RS line', status: 'open', updated_at: '2026-12-10 10:00:00', waiting_since: '2026-12-10 10:00:00', message_count: 1 },
    ]
    beyond = [{ ...old, public_no: 200, subject: 'Number two hundred' }]
    await ready()
    type('200')
    expect(rowNames()).toEqual(['Open: R-2002 Weekly RS line', 'Open: R-2001 Chart froze'])
    expect(said()).toBeNull()
    await waitFor(() => expect(rowNames()).toEqual(['Open: R-200 Number two hundred', 'Open: R-2002 Weekly RS line', 'Open: R-2001 Chart froze']))
    expect(said()).toBeNull()
  })

  it('after Refresh the number is asked for again (the conversation may have changed)', async () => {
    await ready()
    type('2001')
    await screen.findByRole('button', { name: 'Open: R-2001 Old chart bug' })
    beyond = [{ ...old, subject: 'Old chart bug, reopened' }]
    tickets = [...tickets]                               // as a real answer is: a new list each time
    fireEvent.click(screen.getByRole('button', { name: /Refresh/ }))
    expect(await screen.findByRole('button', { name: 'Open: R-2001 Old chart bug, reopened' })).toBeInTheDocument()
    expect(asks()).toHaveLength(2)
  })
})

// Fix round 2: one name for one thing. The server's `resolved` reads "Closed" in every place it is named.
describe('"Closed" is the one name', () => {
  it('the tab, the pill of a closed row with no outcome, and the drawer\'s status box', async () => {
    tickets = [{ id: 't1', subject: 'Chart froze', status: 'resolved', outcome: null, updated_at: '2026-12-10 11:00:00', waiting_since: null, message_count: 2 }]
    threads = { t1: { ...thread, ticket: { ...thread.ticket, status: 'resolved', resolved_by: 'admin' } } }
    renderInbox({})
    const row = await screen.findByRole('button', { name: 'Open: Chart froze' })
    expect(screen.getAllByRole('tab').slice(0, 5).map(t => t.textContent)).toEqual(['Waiting on us', 'All', 'Open', 'In progress', 'Closed'])
    expect(row.querySelector('[class*="pill"]').textContent).toBe('Closed')
    fireEvent.click(screen.getByRole('tab', { name: 'Closed' }))
    expect(screen.getByRole('button', { name: 'Open: Chart froze' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'Open' }))
    expect(screen.queryByRole('button', { name: 'Open: Chart froze' })).toBeNull()      // CONTROL: the tab still filters
    fireEvent.click(screen.getByRole('tab', { name: 'Closed' }))
    fireEvent.click(screen.getByRole('button', { name: 'Open: Chart froze' }))
    const d = await screen.findByRole('dialog', { name: 'Conversation' })
    await within(d).findByText(/^Closed by us\./)
    expect([...within(d).getByLabelText('Status').options].map(o => o.textContent)).toEqual(['Open', 'In progress', 'Closed'])
    expect(document.body.textContent).not.toMatch(/Resolved/)
  })
})

// Fix round 2: a phone. Five tabs do not fit across 390 px; a wrap left "Closed" alone on a second row.
describe('the tabs on a phone: one row that scrolls sideways', () => {
  const phone = mediaBlock('(max-width: 640px)')

  it('the stylesheet: no wrap, a sideways scroll, tabs that keep their width', () => {
    expect(rule(CSS, '.filters')).toMatch(/flex-wrap: wrap/)                   // CONTROL: the desktop rule, read by the same helper
    const strip = rule(phone, '.filters')
    expect(strip).toMatch(/flex-wrap: nowrap/)
    expect(strip).toMatch(/overflow-x: auto/)
    expect(strip).toMatch(/min-width: 0/)
    const tab = rule(phone, '.filter')
    expect(tab).toMatch(/flex: 0 0 auto/)
    expect(tab).toMatch(/white-space: nowrap/)
  })

  /** The inbox with its tab strip measured as a phone would lay it out: `wide` px of tabs in a 300 px strip. */
  async function phoneStrip({ wide = 520, scrolled = 0 } = {}) {
    renderInbox({})
    await screen.findByRole('tab', { name: 'Waiting on us (2)', selected: true })
    const strip = screen.getByRole('tablist', { name: 'Show' })
    Object.defineProperties(strip, { scrollWidth: { value: wide }, clientWidth: { value: 300 } })
    strip.getBoundingClientRect = () => ({ left: 0, right: 300 })
    strip.scrollLeft = scrolled
    const tabAt = (name, left, right) => {
      const tab = screen.getByRole('tab', { name })
      tab.getBoundingClientRect = () => ({ left, right })
      return tab
    }
    return { strip, tabAt }
  }

  it('choosing a tab that is cut off on the right brings it into view in the strip, and never scrolls the page', async () => {
    const into = vi.fn()
    Element.prototype.scrollIntoView = into
    try {
      const { strip, tabAt } = await phoneStrip()
      fireEvent.click(tabAt('Closed', 440, 510))
      expect(strip.scrollLeft).toBe(218)                 // 510 - 300, and 8 to spare
      expect(into).not.toHaveBeenCalled()
    } finally {
      delete Element.prototype.scrollIntoView
    }
  })

  it('one cut off on the left comes back the other way', async () => {
    const { strip, tabAt } = await phoneStrip({ scrolled: 200 })
    fireEvent.click(tabAt('All', -40, 30))
    expect(strip.scrollLeft).toBe(152)                   // 40 back, and 8 to spare
  })

  it('a tab already in view moves nothing, and neither does a strip with nothing to scroll (a desktop)', async () => {
    const first = await phoneStrip({ scrolled: 50 })
    fireEvent.click(first.tabAt('Open', 120, 190))
    expect(first.strip.scrollLeft).toBe(50)
    cleanup()
    const desk = await phoneStrip({ wide: 300 })
    fireEvent.click(desk.tabAt('Closed', 440, 510))
    expect(desk.strip.scrollLeft).toBe(0)
  })
})

describe('"What was sent"', () => {
  const context = {
    page_path: '/charts', page_name: 'Charts', symbol: 'NVDA', timeframe: '1D', build_id: 'assets/index-4f2a91c8.js',
    client: {
      v: 1, page: { path: '/charts', name: 'Charts' }, indicators: ['EMA 9', 'EMA 21'], board: 'My board',
      screen: { w: 390, h: 844, dpr: 3, touch: true },
      trail: [{ path: '/screener', at: 1766500000 }, { path: '/journal/notebook/:id', at: 1766500100 }],
      failed: [{ path: '/api/bars/:id', status: 500, at: 1766500200 }, { path: '/api/live-prices', status: 0, at: 1766500300 }],
      crash: false,
    },
    server: { errors_24h: 3, plan: 'pro', client: 'ios', ua: 'Mozilla/5.0 (made up)' },
    flags: '',
  }
  async function openWith(ctx) {
    tickets = [{ id: 't1', public_no: 1042, subject: 'Chart froze', status: 'open', updated_at: '2026-12-10 11:00:00', waiting_since: null, message_count: 2 }]
    threads = { t1: { ...thread, context: ctx } }
    renderInbox({})
    fireEvent.click(await screen.findByRole('button', { name: 'Open: R-1042 Chart froze' }))
    const d = await screen.findByRole('dialog', { name: 'Conversation' })
    await within(d).findByText('Try now')
    return d
  }

  it('is a folded block under the member strip, listing what the report carried', async () => {
    const d = await openWith(context)
    const fold = within(d).getByText('What was sent').closest('details')
    expect(fold.open).toBe(false)
    // under the member strip, above the status controls
    const strip = d.querySelector('[class*="memberStrip"]')
    const controls = d.querySelector('[class*="controls"]')
    expect(strip.compareDocumentPosition(fold) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(fold.compareDocumentPosition(controls) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const rows = Object.fromEntries([...fold.querySelectorAll('dt')].map(dt => [dt.textContent, dt.nextElementSibling.textContent]))
    expect(Object.keys(rows)).toEqual(['Page', 'Symbol', 'Timeframe', 'Indicators', 'Board', 'Screen', 'Build', 'Client', 'Plan',
      'Errors in 24 hours', 'Recent pages', 'Failed requests', 'Browser'])
    expect(rows.Page).toBe('Charts (/charts)')
    expect(rows.Symbol).toBe('NVDA')
    expect(rows.Timeframe).toBe('1D')
    expect(rows.Indicators).toBe('EMA 9, EMA 21')
    expect(rows.Board).toBe('My board')
    expect(rows.Screen).toBe('390 × 844, 3x, touch')
    expect(rows.Build).toBe('assets/index-4f2a91c8.js')
    expect(rows.Client).toBe('ios')
    expect(rows.Plan).toBe('pro')
    expect(rows['Errors in 24 hours']).toBe('3')
    expect(rows['Recent pages']).toMatch(/^\/journal\/notebook\/:id.*\/screener/)        // newest first
    expect(rows['Failed requests']).toMatch(/^No answer \/api\/live-prices.*500 \/api\/bars\/:id/)
  })

  it('is absent when the report carried nothing', async () => {
    const d = await openWith(null)
    expect(within(d).queryByText('What was sent')).toBeNull()
    expect(sentRows(null)).toEqual([])
    expect(sentRows({ client: {}, server: {} })).toEqual([])
  })

  it('leaves out a part with nothing in it, shows a zero count, and says when it came from the error screen', () => {
    const rows = sentRows({ page_path: '/charts', page_name: '', client: { crash: true, trail: [] }, server: { errors_24h: 0 } })
    expect(rows.map(r => r.label)).toEqual(['Page', 'Errors in 24 hours', 'Error screen'])
    expect(rows[0].value).toBe('/charts')
    expect(rows[1].value).toBe('0')
  })
})

describe('the report’s picture (Release 3)', () => {
  const stored = { id: 'a1', url: '/api/auth/tickets/t1/attachments/one.webp', width: 1440, height: 900, bytes: 51234, amounts_hidden: true, source: 'page' }
  const base = { page_path: '/charts', page_name: 'Charts', client: { v: 1, board: 'My board', screen: { w: 1440, h: 900 } }, server: {}, flags: 'picture,redacted' }
  /** The Picture row's words for this picture and this `shot`, or undefined when there is no such row. */
  const row = (picture, shot) => sentRows({ ...base, client: { ...base.client, ...(shot === undefined ? {} : { shot }) }, picture })
    .find(r => r.label === 'Picture')?.value

  async function openWith(context, images = []) {
    tickets = [{ id: 't1', public_no: 1042, subject: 'Chart froze', status: 'open', updated_at: '2026-12-10 11:00:00', waiting_since: null, message_count: 2 }]
    threads = { t1: { ...thread, context } }
    shots = images
    renderInbox({})
    fireEvent.click(await screen.findByRole('button', { name: 'Open: R-1042 Chart froze' }))
    const d = await screen.findByRole('dialog', { name: 'Conversation' })
    await within(d).findByText('Try now')
    return d
  }
  const image = (id, message_id = 'm1') => ({ id, message_id, filename: `${id}.webp`, url: `/api/auth/tickets/t1/attachments/${id}.webp` })

  it('"What was sent" says what picture went, in four wordings', () => {
    expect(row(stored)).toBe('Attached, amounts hidden')
    expect(row({ ...stored, amounts_hidden: false })).toBe('Attached, amounts showing')
    expect(row({ ...stored, amounts_hidden: false, source: 'chosen' })).toBe('Chosen by the member')
    expect(row({ expired: true, amounts_hidden: true, source: 'page' })).toBe('Deleted after 180 days')
    expect(row({ expired: true, amounts_hidden: false, source: 'chosen' })).toBe('Deleted after 180 days')
    expect(pictureLine(stored)).toBe('Attached, amounts hidden')
  })

  it('no picture is no row; a report from before pictures reads as it did', () => {
    expect(row(null)).toBeUndefined()
    expect(row(undefined)).toBeUndefined()
    expect(row(null, 'none')).toBeUndefined()
    expect(sentRows({ ...base, picture: null }).map(r => r.label)).toEqual(['Page', 'Board', 'Screen'])
    expect(pictureLine(null)).toBe('')
  })

  it('with no picture it says why, when the member’s device said why', () => {
    expect(row(null, 'removed')).toBe('Removed by the member')
    expect(row(null, 'slow')).toBe('Not attached: it took too long')
    expect(row(null, 'unavailable')).toBe('Not available in their browser')
    // "page" and "chosen" say a picture was in the panel, not that one is stored: with none stored the row is silent.
    for (const shot of ['page', 'chosen', 'none', '', 'constructor', 'toString', 7, null]) expect(row(null, shot)).toBeUndefined()
    // A stored picture is what the row is about, whatever the device reported.
    expect(row(stored, 'removed')).toBe('Attached, amounts hidden')
    expect(row({ expired: true, amounts_hidden: false, source: 'page' }, 'slow')).toBe('Deleted after 180 days')
  })

  it('the row sits after Board, in the drawer’s folded block', async () => {
    const d = await openWith({ ...base, picture: stored }, [image('a1')])
    const fold = within(d).getByText('What was sent').closest('details')
    const rows = Object.fromEntries([...fold.querySelectorAll('dt')].map(dt => [dt.textContent, dt.nextElementSibling.textContent]))
    expect(Object.keys(rows)).toEqual(['Page', 'Board', 'Picture', 'Screen'])
    expect(rows.Picture).toBe('Attached, amounts hidden')
  })

  it('the thumbnail under the first message is named "Picture of the page" and still opens full size in a new tab', async () => {
    const d = await openWith({ ...base, picture: stored }, [image('a1'), image('a2')])
    const picture = await within(d).findByAltText('Picture of the page')
    const other = within(d).getByAltText('Screenshot')
    expect(picture.getAttribute('src')).toBe('/api/auth/tickets/t1/attachments/a1.webp')
    expect(other.getAttribute('src')).toBe('/api/auth/tickets/t1/attachments/a2.webp')
    for (const img of [picture, other]) {
      const link = img.closest('a')
      expect(link.getAttribute('href')).toBe(img.getAttribute('src'))
      expect(link.getAttribute('target')).toBe('_blank')
    }
    // under the member's first message, nowhere else
    expect(picture.closest('li')).toBe(within(d).getByText('It froze').closest('li'))
    expect(within(d).getAllByRole('img')).toHaveLength(2)
  })

  it('a picture the member chose is named for that, and without a report picture every thumbnail is a screenshot', async () => {
    const d = await openWith({ ...base, picture: { ...stored, amounts_hidden: false, source: 'chosen' } }, [image('a1')])
    expect(await within(d).findByAltText('Picture the member chose')).toBeInTheDocument()
    cleanup()
    const plain = await openWith({ ...base, picture: null }, [image('a1'), image('a2')])
    await waitFor(() => expect(within(plain).getAllByAltText('Screenshot')).toHaveLength(2))
    expect(shotAlt({ id: 'a1' }, null)).toBe('Screenshot')
    expect(shotAlt({ id: 'a1' }, { expired: true })).toBe('Screenshot')
    expect(shotAlt({ id: 'a2' }, stored)).toBe('Screenshot')
    expect(shotAlt({ id: 'a1' }, stored)).toBe('Picture of the page')
  })

  it('a picture that arrives after the drawer opened (it is uploaded a moment after the words) shows without reopening', async () => {
    const looks = []
    const realSet = globalThis.setInterval
    vi.spyOn(globalThis, 'setInterval').mockImplementation((fn, ms, ...rest) => {
      if (ms === 4000) { looks.push(fn); return 0 }
      return realSet(fn, ms, ...rest)
    })
    const d = await openWith({ ...base, picture: null, flags: '' })
    expect(within(d).queryByRole('img')).toBeNull()
    expect(looks.length).toBeGreaterThan(0)

    // The same look with nothing new reads the thread and stops there.
    const before = gets.filter(u => u.endsWith('/attachments')).length
    await act(async () => { looks.at(-1)(); await Promise.resolve() })
    await waitFor(() => expect(gets.filter(u => u === '/api/auth/admin/tickets/t1').length).toBeGreaterThan(1))
    expect(gets.filter(u => u.endsWith('/attachments')).length).toBe(before)

    // The picture lands: same messages, same status, a pointer that was not there.
    threads = { t1: { ...thread, context: { ...base, picture: stored } } }
    shots = [image('a1')]
    await act(async () => { looks.at(-1)(); await Promise.resolve() })
    expect(await within(d).findByAltText('Picture of the page')).toBeInTheDocument()
    const fold = within(d).getByText('What was sent').closest('details')
    expect([...fold.querySelectorAll('dt')].map(dt => dt.textContent)).toContain('Picture')
  })
})

describe('the report’s recording (2026-12-26)', () => {
  const stored = { id: 'v1', url: '/api/auth/tickets/t1/recordings/one.webm', bytes: 204800, seconds: 18, mime: 'video/webm', amounts_hidden: true, message_id: 'm1' }
  const base = { page_path: '/charts', page_name: 'Charts', client: { v: 1, board: 'My board', screen: { w: 1440, h: 900 } }, server: {}, flags: '' }
  const row = (recording) => sentRows({ ...base, recording }).find(r => r.label === 'Recording')?.value
  const chip = (d) => d.querySelector('[data-recording-chip]')

  async function openWith(context) {
    tickets = [{ id: 't1', public_no: 1042, subject: 'Chart froze', status: 'open', updated_at: '2026-12-10 11:00:00', waiting_since: null, message_count: 2 }]
    threads = { t1: { ...thread, context } }
    renderInbox({})
    fireEvent.click(await screen.findByRole('button', { name: 'Open: R-1042 Chart froze' }))
    const d = await screen.findByRole('dialog', { name: 'Conversation' })
    await within(d).findByText('Try now')
    return d
  }

  it('"What was sent" says a recording went, how long it is and whether amounts were hidden in it', () => {
    expect(row(stored)).toBe('Attached, 0:18, amounts hidden')
    expect(row({ ...stored, amounts_hidden: false, seconds: 75 })).toBe('Attached, 1:15, amounts showing')
    // a length the browser did not say is left out, never shown as 0:00
    expect(row({ ...stored, seconds: 0 })).toBe('Attached, amounts hidden')
    expect(row({ expired: true, amounts_hidden: true })).toBe('Deleted after 180 days')
    expect(recordingLine(stored)).toBe('Attached, 0:18, amounts hidden')
  })

  it('no recording is no row; a report from before recordings reads as it did', () => {
    for (const none of [null, undefined, '', 7]) expect(row(none)).toBeUndefined()
    expect(sentRows({ ...base, recording: null }).map(r => r.label)).toEqual(['Page', 'Board', 'Screen'])
    expect(recordingLine(null)).toBe('')
  })

  it('the row sits after Picture, in the drawer’s folded block', async () => {
    const d = await openWith({ ...base, recording: stored, picture: { id: 'a1', url: '/api/auth/tickets/t1/attachments/one.webp', amounts_hidden: true, source: 'page' } })
    const fold = within(d).getByText('What was sent').closest('details')
    expect([...fold.querySelectorAll('dt')].map(dt => dt.textContent)).toEqual(['Page', 'Board', 'Picture', 'Recording', 'Screen'])
  })

  it('it plays from under the member’s first message, in the team’s words', async () => {
    const d = await openWith({ ...base, recording: stored })
    const button = chip(d)
    expect(button.getAttribute('aria-label')).toBe('Watch the recording, 0:18, amounts hidden')
    expect(within(button).getByText('Member’s recording')).toBeInTheDocument()
    expect(button.closest('li')).toBe(within(d).getByText('It froze').closest('li'))
    expect(d.querySelectorAll('[data-recording-chip]')).toHaveLength(1)
    fireEvent.click(button)
    const player = screen.getByRole('dialog', { name: 'Member’s recording' })
    expect(player.querySelector('video').getAttribute('src')).toBe('/api/auth/tickets/t1/recordings/one.webm')
    expect(within(player).getByText('Recorded by the member and sent with this report.')).toBeInTheDocument()
  })

  it('one that has expired is a row, and nothing to play', async () => {
    const d = await openWith({ ...base, recording: { expired: true, amounts_hidden: false } })
    const fold = within(d).getByText('What was sent').closest('details')
    expect([...fold.querySelectorAll('dt')].map(dt => dt.textContent)).toContain('Recording')
    expect(chip(d)).toBeNull()
  })

  it('⛔ an address that is not the server’s own route for the file is never played', async () => {
    const d = await openWith({ ...base, recording: { ...stored, url: 'https://elsewhere.example/one.webm' } })
    expect(chip(d)).toBeNull()
    expect(d.querySelector('video')).toBeNull()
  })

  it('a recording that arrives after the drawer opened (it uploads after the words) shows without reopening', async () => {
    const looks = []
    const realSet = globalThis.setInterval
    vi.spyOn(globalThis, 'setInterval').mockImplementation((fn, ms, ...rest) => {
      if (ms === 4000) { looks.push(fn); return 0 }
      return realSet(fn, ms, ...rest)
    })
    const d = await openWith({ ...base, recording: null })
    expect(chip(d)).toBeNull()
    threads = { t1: { ...thread, context: { ...base, recording: stored } } }
    await act(async () => { looks.at(-1)(); await Promise.resolve() })
    await waitFor(() => expect(chip(d)).not.toBeNull())
  })
})

describe('"Close as"', () => {
  async function openKind(kind, ticketPatch = {}) {
    tickets = [{ id: 't1', public_no: 1042, kind, subject: 'Chart froze', status: 'open', updated_at: '2026-12-10 11:00:00', waiting_since: null, message_count: 2 }]
    threads = { t1: { ...thread, ticket: { ...thread.ticket, public_no: 1042, kind, ...ticketPatch } } }
    renderInbox({})
    fireEvent.click(await screen.findByRole('button', { name: 'Open: R-1042 Chart froze' }))
    const d = await screen.findByRole('dialog', { name: 'Conversation' })
    await within(d).findByText('Try now')
    return d
  }
  const choices = (d) => [...within(d).getByLabelText('Close as').options].map(o => o.textContent)
  const primary = (d, name) => within(d).getByRole('button', { name })

  it('leaves it open by default; a problem can close as Fixed or Answered', async () => {
    const d = await openKind('problem')
    expect(within(d).getByLabelText('Close as').value).toBe('')
    expect(choices(d)).toEqual(['Leave open', 'Fixed', 'Answered'])
    expect(primary(d, 'Send reply')).toBeDisabled()
  })

  it('an idea can also close as Planned or Not planned', async () => {
    const d = await openKind('idea')
    expect(choices(d)).toEqual(['Leave open', 'Fixed', 'Answered', 'Planned', 'Not planned'])
  })

  it('a conversation from before kinds reads its category: a feature idea is an idea', async () => {
    const d = await openKind(undefined, { category: 'feature' })
    expect(choices(d)).toContain('Planned')
  })

  it('Fixed with an empty box reads "Close", is enabled, and sends the outcome with no words', async () => {
    const d = await openKind('problem')
    fireEvent.change(within(d).getByLabelText('Close as'), { target: { value: 'fixed' } })
    const close = primary(d, 'Close as Fixed')      // its name says how; the drawer's own X is the other "Close"
    expect(close.textContent).toBe('Close')
    expect(close).toBeEnabled()
    fireEvent.click(close)
    await waitFor(() => expect(posts[0]).toEqual({ url: '/api/auth/admin/tickets/t1/reply', body: { message: '', note: false, resolve: false, outcome: 'fixed', seen_message_id: 'm3' } }))
  })

  it('Answered with words reads "Send and close"', async () => {
    const d = await openKind('question')
    fireEvent.change(within(d).getByLabelText('Close as'), { target: { value: 'answered' } })
    expect(primary(d, 'Close as Answered').textContent).toBe('Close')
    fireEvent.change(within(d).getByLabelText('Reply to member'), { target: { value: 'It is under Settings.' } })
    fireEvent.click(primary(d, 'Send and close'))
    await waitFor(() => expect(posts[0].body).toEqual({ message: 'It is under Settings.', note: false, resolve: false, outcome: 'answered', seen_message_id: 'm3' }))
  })

  // Fix round 2: the line used to appear ABOVE the row and push it down 27 px. It is under the row now, in a line that
  // is there for every idea whether or not it has words, so the row moves in neither direction.
  it('the line that asks for a reply sits UNDER the row, in a place kept for it on every idea', async () => {
    const d = await openKind('idea')
    const slot = d.querySelector('#inbox-close-as-hint')
    const row = within(d).getByLabelText('Close as').closest('[class*="actions"]')
    const box = within(d).getByLabelText('Reply to member')
    expect(slot).not.toBeNull()                          // there before anything is chosen
    expect(slot.textContent).toBe('')
    expect(row.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(slot.parentElement).toBe(row.parentElement)   // the composer's own child, straight after the row
    expect(row.nextElementSibling).toBe(slot)
    expect(box).not.toHaveAttribute('aria-describedby')  // nothing to describe yet
    fireEvent.change(within(d).getByLabelText('Close as'), { target: { value: 'planned' } })
    expect(d.querySelector('#inbox-close-as-hint')).toBe(slot)   // the same element: nothing was added or taken away
    expect(slot.textContent).toBe('Add one line. It is sent as your reply.')
    expect(box).toHaveAttribute('aria-describedby', 'inbox-close-as-hint')
    fireEvent.change(within(d).getByLabelText('Close as'), { target: { value: 'fixed' } })
    expect(slot.textContent).toBe('')
    expect(box).not.toHaveAttribute('aria-describedby')
    // and the kept line has a height with no words in it
    expect(rule(CSS, '.closeHint')).toMatch(/min-height: 1\.5em/)
    expect(rule(CSS, '.closeHint')).toMatch(/line-height: 1\.5\b/)
  })

  it('the button beside "Close as" keeps one width, so the list does not slide when its words change', async () => {
    const d = await openKind('idea')
    const choice = within(d).getByLabelText('Close as').closest('label')
    expect(choice.nextElementSibling).toBe(primary(d, 'Send reply'))      // the rule below reads "the button straight after it"
    fireEvent.change(within(d).getByLabelText('Close as'), { target: { value: 'fixed' } })
    expect(choice.nextElementSibling).toBe(primary(d, 'Close as Fixed'))
    expect(rule(CSS, '.closeAs + .btnPrimary')).toMatch(/min-width: 9\.25em/)
    expect(rule(CSS, '.closeAs .select')).toMatch(/max-width: 100%/)       // CONTROL: a rule beside it, read by the same helper
    expect(rule(CSS, '.closeAs + .quiet')).toBe('')                        // CONTROL: and no answer for a rule that is not there
  })

  it('a conversation that is not an idea keeps no such line (Planned and Not planned are not offered)', async () => {
    const d = await openKind('problem')
    expect(d.querySelector('#inbox-close-as-hint')).toBeNull()
    fireEvent.click(within(d).getByRole('tab', { name: 'Internal note' }))
    expect(d.querySelector('#inbox-close-as-hint')).toBeNull()
  })

  it('a note on an idea: no "Close as", so no line kept for it', async () => {
    const d = await openKind('idea')
    fireEvent.click(within(d).getByRole('tab', { name: 'Internal note' }))
    expect(d.querySelector('#inbox-close-as-hint')).toBeNull()
  })

  it.each([['planned', 'Planned'], ['not_planned', 'Not planned']])('%s needs a line: the hint shows and nothing sends without one', async (value) => {
    const d = await openKind('idea')
    expect(within(d).queryByText('Add one line. It is sent as your reply.')).toBeNull()
    fireEvent.change(within(d).getByLabelText('Close as'), { target: { value } })
    expect(within(d).getByText('Add one line. It is sent as your reply.')).toBeInTheDocument()
    const send = primary(d, 'Send and close')
    expect(send).toBeDisabled()
    expect(within(d).queryByRole('button', { name: /^Close as / })).toBeNull()   // never the bare "Close"
    fireEvent.keyDown(within(d).getByLabelText('Reply to member'), { key: 'Enter', ctrlKey: true })
    expect(posts).toEqual([])
    fireEvent.change(within(d).getByLabelText('Reply to member'), { target: { value: 'Not this quarter.' } })
    expect(send).toBeEnabled()
    fireEvent.click(send)
    await waitFor(() => expect(posts[0].body).toEqual({ message: 'Not this quarter.', note: false, resolve: false, outcome: value, seen_message_id: 'm3' }))
  })

  it('a note never closes: the control is not offered and the outcome is not sent', async () => {
    const d = await openKind('problem')
    fireEvent.change(within(d).getByLabelText('Close as'), { target: { value: 'fixed' } })
    fireEvent.click(within(d).getByRole('tab', { name: 'Internal note' }))
    expect(within(d).queryByLabelText('Close as')).toBeNull()
    expect(primary(d, 'Add note')).toBeDisabled()
    fireEvent.change(within(d).getByLabelText('Internal note'), { target: { value: 'checking' } })
    fireEvent.click(primary(d, 'Add note'))
    await waitFor(() => expect(posts[0].body).toEqual({ message: 'checking', note: true, resolve: false, seen_message_id: 'm3' }))
  })

  it.each([
    [{ status: 'resolved', resolved_by: 'admin', outcome: 'fixed' }, 'Closed as Fixed by us.'],
    [{ status: 'resolved', resolved_by: 'admin', outcome: 'not_planned' }, 'Closed as Not planned by us.'],
    [{ status: 'resolved', resolved_by: 'admin', outcome: null }, 'Closed by us.'],
    [{ status: 'resolved', resolved_by: 'member', outcome: null }, 'Closed by the member.'],
  ])('under a closed thread (%j): "%s", and no "Close as"', async (patch, line) => {
    const d = await openKind('idea', patch)
    expect(within(d).getByText(new RegExp(`^${line}`))).toBeInTheDocument()
    expect(within(d).queryByLabelText('Close as')).toBeNull()
  })

  // 2026-12-26: the member's "Yes, it's fixed" reaches the team on the closing it answers.
  it.each([
    ['closed as fixed, and the member confirmed', { status: 'resolved', resolved_by: 'admin', outcome: 'fixed', fix_confirmed_at: '2026-12-25 12:00:00' }, true],
    ['closed as fixed, not confirmed yet', { status: 'resolved', resolved_by: 'admin', outcome: 'fixed', fix_confirmed_at: null }, false],
    ['closed another way, with an old stamp', { status: 'resolved', resolved_by: 'admin', outcome: 'planned', fix_confirmed_at: '2026-12-25 12:00:00' }, false],
  ])('%s: "The member confirmed it is fixed." %s', async (_what, patch, said) => {
    const d = await openKind('problem', patch)
    await within(d).findByText(/^Closed as /)
    const line = d.querySelector('[data-fix-confirmed]')
    if (said) expect(line.textContent.trim()).toBe('The member confirmed it is fixed.')
    else expect(line).toBeNull()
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
  // Fix round 2: the card named "the Help menu's Send feedback", a row that is gone. It names the rows that are there.
  it('the card says where feedback comes from now: the Help menu\'s three rows, by their own names', async () => {
    renderInbox({})
    const lede = (await screen.findByRole('heading', { name: 'Feedback' })).closest('section').querySelector('p')
    for (const kind of ['problem', 'idea', 'question']) expect(lede.textContent).toContain(KIND_COPY[kind].title)
    expect(lede.textContent).not.toMatch(/Send feedback/)
    expect(lede.textContent).toMatch(/A reply here opens a conversation in the member’s Support page and emails them\./)
  })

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

// ── Release 5: the developers' hand-off ──────────────────────────────────────────────────────────────────────────────
// The mark on a row, the "With developers" tab, and the hand-off panel in the drawer (its own states are in
// HandoffPanel.test.jsx; here, what the drawer and the list do around it).

const HANDOFF_INCLUDED = 'Their words are included: this member has agreed to AI features.'
const HANDOFF_PREFILL = "We can see the problem and have passed it to our developers. We'll tell you here when it is fixed."
const HANDOFF_PREFILL_IDEA = "We have passed your idea to our developers. We'll tell you here when there is news."
const HANDOFF_NO_TAP = { send: false, take_back: false, tell: false, mark_told: false, close_self: false }
const HANDOFF_LINE = 'Fixed: The 30 minute chart shows yesterday\'s bars. Tell us if it is still wrong.'
const handoffSteps = (stamps = {}, own = false) => [
  { key: 'queued', label: 'Sent to developers', at: stamps.queued || null },
  { key: 'picked', label: 'Picked up', at: stamps.picked || null },
  { key: 'merged', label: 'Fix merged', at: stamps.merged || null },
  { key: 'live', label: 'Fix live', at: stamps.live || null },
  { key: 'told', label: own ? 'Closed' : 'Reporter told', at: stamps.told || null },
]
/** The admin thread's "handoff", as api/services/support_handoff.py view() answers it. */
const handoffView = (over = {}) => ({
  state: 'none', self: false, round: 0, note: '', pr: null, commit: null, report_open: true, steps: handoffSteps(),
  live_how: null, live_why: '', fixed_line: HANDOFF_LINE, member_words: 'included', note_required: false,
  words_line: HANDOFF_INCLUDED, told_how: null, deletion_line: '', note_gone_line: '', again_line: '',
  can: { ...HANDOFF_NO_TAP, send: true }, ...over,
})
const handoffQueued = (over = {}) => handoffView({
  state: 'queued', round: 1, steps: handoffSteps({ queued: '2026-12-24T09:00:00Z' }),
  can: { ...HANDOFF_NO_TAP, take_back: true }, ...over,
})
const handoffLive = (over = {}) => handoffView({
  state: 'live', round: 1, pr: 6301, commit: '4f2a91c8d0', live_how: 'served',
  steps: handoffSteps({ queued: '2026-12-24T09:00:00Z', picked: '2026-12-24T09:05:00Z', merged: '2026-12-24T10:00:00Z', live: '2026-12-24T10:30:00Z' }),
  can: { ...HANDOFF_NO_TAP, send: true, tell: true, mark_told: true }, ...over,
})

describe('the hand-off mark on a row (Release 5)', () => {
  const row = (id, patch) => ({ id, public_no: 2000 + Number(id.slice(1)), subject: `Report ${id}`, status: 'in_progress', updated_at: '2026-12-10 11:00:00', waiting_since: null, message_count: 1, email: `${id}@x.dev`, ...patch })
  const rowOf = (id) => document.querySelector(`button[data-ticket="${id}"]`)
  const markOf = (id) => rowOf(id).querySelector('[data-handoff]')

  beforeEach(() => {
    tickets = [
      row('r1', { handoff_state: 'queued', handoff_at: '2026-12-24T09:00:00Z', handoff_self: false }),
      row('r2', { handoff_state: 'picked', handoff_at: '2026-12-24T09:00:00Z', handoff_self: false }),
      row('r3', { handoff_state: 'merged', handoff_at: '2026-12-24T09:00:00Z', handoff_self: false }),
      row('r4', { handoff_state: 'live', handoff_at: '2026-12-24T09:00:00Z', handoff_self: false, status: 'open', waiting_since: '2026-12-10 11:00:00' }),
      row('r5', { handoff_state: 'live', handoff_at: '2026-12-24T09:00:00Z', handoff_self: true }),
      row('r6', { handoff_state: 'told', handoff_at: '2026-12-24T09:00:00Z', handoff_self: false, status: 'resolved', outcome: 'fixed' }),
      row('r7', { handoff_state: 'off', handoff_at: '2026-12-24T09:00:00Z', handoff_self: false }),
      row('r8', { handoff_state: null, handoff_at: null, handoff_self: false }),
      row('r9', {}),                                  // a server from before hand-offs sends no field at all
    ]
  })
  async function showAll() {
    renderInbox({})
    fireEvent.click(await screen.findByRole('tab', { name: 'All' }))
    await screen.findByRole('button', { name: /^Open: R-2009 / })
  }

  it('says where the report stands while the developers have it', async () => {
    await showAll()
    expect(markOf('r1').textContent).toBe('With the developers')
    expect(markOf('r2').textContent).toBe('Developers are on it')
    expect(markOf('r3').textContent).toBe('Fix ready, not live yet')
    expect(['r1', 'r2', 'r3'].map(id => markOf(id).getAttribute('data-handoff'))).toEqual(['queued', 'picked', 'merged'])
  })

  it('a fix that is live reads "Fixed, tell them" (his own: "Fixed, close it"), and is the only gold mark', async () => {
    await showAll()
    expect(markOf('r4').textContent).toBe('Fixed, tell them')
    expect(markOf('r5').textContent).toBe('Fixed, close it')
    expect(['r4', 'r5'].map(id => markOf(id).getAttribute('data-handoff'))).toEqual(['live', 'live'])
    expect(['r1', 'r2', 'r3', 'r4', 'r5'].map(id => /devGold/.test(markOf(id).className))).toEqual([false, false, false, true, true])
    expect(rule(CSS, '.devGold')).toBe('color: var(--ut-gold); background: var(--ut-gold-dim);')
    expect(rule(CSS, '.dev')).not.toMatch(/gold/)
  })

  it('told, taken back and never sent carry no mark', async () => {
    await showAll()
    expect(['r6', 'r7', 'r8', 'r9'].map(id => markOf(id))).toEqual([null, null, null, null])
    expect(document.querySelectorAll('[data-handoff]')).toHaveLength(5)
  })

  it('sits in the row\'s side column, before the wait pill and before the status pill', async () => {
    await showAll()
    const side = (id) => [...rowOf(id).lastElementChild.children].map(el => el.textContent)
    expect(side('r4').slice(0, 2)).toEqual(['Fixed, tell them', `Waiting ${waitedFor('2026-12-10 11:00:00')}`])
    expect(side('r1').slice(0, 2)).toEqual(['With the developers', 'In progress'])
    expect(side('r8')[0]).toBe('In progress')
  })

  it('is part of what a screen reader hears for the row; a row without one reads as it did', async () => {
    await showAll()
    expect(rowOf('r4').getAttribute('aria-label')).toBe('Open: R-2004 Report r4, Fixed, tell them')
    expect(rowOf('r1').getAttribute('aria-label')).toBe('Open: R-2001 Report r1, With the developers')
    expect(rowOf('r6').getAttribute('aria-label')).toBe('Open: R-2006 Report r6')
    expect(rowOf('r9').getAttribute('aria-label')).toBe('Open: R-2009 Report r9')
  })
})

describe('the "With developers" tab (Release 5)', () => {
  const row = (id, patch) => ({ id, subject: `Report ${id}`, status: 'in_progress', updated_at: '2026-12-10 11:00:00', waiting_since: null, message_count: 1, email: `${id}@x.dev`, handoff_state: null, handoff_at: null, handoff_self: false, ...patch })
  const shownRows = () => screen.queryAllByRole('button', { name: /^Open: / }).map(b => b.dataset.ticket).sort()

  beforeEach(() => {
    tickets = [
      row('q', { handoff_state: 'queued', status: 'in_progress' }),
      row('p', { handoff_state: 'picked', status: 'open', waiting_since: '2026-12-10 11:00:00' }),
      row('m', { handoff_state: 'merged', status: 'resolved' }),          // the member closed it; the fix is still owed
      row('l', { handoff_state: 'live', handoff_self: true }),
      row('t', { handoff_state: 'told', status: 'resolved', outcome: 'fixed' }),
      row('o', { handoff_state: 'off' }),
      row('n', {}),
    ]
  })

  it('comes after "Closed"', async () => {
    renderInbox({})
    await screen.findByRole('tab', { name: 'All' })
    const tabs = within(screen.getByRole('tablist', { name: 'Show' })).getAllByRole('tab').map(t => t.textContent)
    expect(tabs).toEqual(['Waiting on us (1)', 'All', 'Open', 'In progress', 'Closed', 'With developers'])
  })

  it('lists the reports that are queued, picked up, merged or live, whatever their status', async () => {
    renderInbox({})
    fireEvent.click(await screen.findByRole('tab', { name: 'With developers' }))
    expect(screen.getByRole('tab', { name: 'With developers', selected: true })).toBeInTheDocument()
    expect(shownRows()).toEqual(['l', 'm', 'p', 'q'])
    // the other tabs still go by status, and are not narrowed by it
    fireEvent.click(screen.getByRole('tab', { name: 'Closed' }))
    expect(shownRows()).toEqual(['m', 't'])
    fireEvent.click(screen.getByRole('tab', { name: 'All' }))
    expect(shownRows()).toHaveLength(7)
  })

  it('with nothing sent it says there is nothing here', async () => {
    tickets = tickets.map(t => ({ ...t, handoff_state: null }))
    renderInbox({})
    fireEvent.click(await screen.findByRole('tab', { name: 'With developers' }))
    expect(shownRows()).toEqual([])
    expect(screen.getByText('No conversations here.')).toBeInTheDocument()
  })

  it('the search still narrows it', async () => {
    renderInbox({})
    fireEvent.click(await screen.findByRole('tab', { name: 'With developers' }))
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search conversations' }), { target: { value: 'q@x.dev' } })
    expect(shownRows()).toEqual(['q'])
  })
})

describe('the hand-off panel in the drawer (Release 5)', () => {
  const sentContext = { page_path: '/charts', page_name: 'Charts', client: { page: { path: '/charts', name: 'Charts' } }, server: { client: 'web', plan: 'pro', errors_24h: 0 } }
  /** Open R-1042 with this hand-off. `patch` changes the thread (its ticket, its context). */
  async function openReport(handoff, patch = {}) {
    tickets = [{ id: 't1', public_no: 1042, kind: 'problem', subject: 'Chart froze', status: 'open', updated_at: '2026-12-10 11:00:00', waiting_since: null, message_count: 2 }]
    threads = { t1: { ...thread, context: sentContext, ...patch, ticket: { ...thread.ticket, public_no: 1042, kind: 'problem', ...patch.ticket }, handoff } }
    renderInbox({})
    fireEvent.click(await screen.findByRole('button', { name: 'Open: R-1042 Chart froze' }))
    const d = await screen.findByRole('dialog', { name: 'Conversation' })
    await within(d).findByText('Try now')
    return d
  }
  const region = (d) => within(d).queryByRole('region', { name: 'Developers' })
  const replyBox = (d) => within(d).getByLabelText('Reply to member')
  const threadReads = () => gets.filter(u => u === '/api/auth/admin/tickets/t1').length
  const listReads = () => gets.filter(u => u.startsWith('/api/auth/admin/tickets?limit=')).length
  /** The server after a tap: the next read of the thread carries this hand-off. */
  const serverNow = (handoff, ticketPatch = {}) => { threads = { t1: { ...threads.t1, ticket: { ...threads.t1.ticket, ...ticketPatch }, handoff } } }
  const follows = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

  it('sits under "What was sent" and above the status box and the thread', async () => {
    const d = await openReport(handoffView())
    const fold = within(d).getByText('What was sent').closest('details')
    expect(follows(fold, region(d))).toBe(true)
    expect(follows(region(d), within(d).getByLabelText('Status'))).toBe(true)
    expect(follows(region(d), within(d).getByRole('list', { name: 'Messages' }))).toBe(true)
    expect(fold.contains(region(d))).toBe(false)
  })

  it('is there on a report that carried nothing ("What was sent" is absent), and is given this conversation', async () => {
    const d = await openReport(handoffQueued(), { context: null })
    expect(d.querySelector('[data-what-was-sent]')).toBeNull()
    expect(region(d).getAttribute('data-handoff-panel')).toBe('queued')
    fireEvent.click(within(d).getByRole('button', { name: 'Take back' }))
    await waitFor(() => expect(deletes).toEqual(['/api/auth/admin/tickets/t1/handoff']))
  })

  it('a thread with no hand-off (an older server, or one that could not be read) shows no panel', async () => {
    const d = await openReport(undefined)
    expect(region(d)).toBeNull()
    cleanup()
    const d2 = await openReport(null)
    expect(region(d2)).toBeNull()
  })

  it('after "Send to developers" the drawer reads the report again, then the list', async () => {
    handoffAnswer = () => { serverNow(handoffQueued(), { status: 'in_progress' }); return { ok: true, status: 200, json: async () => ({ handoff: handoffQueued() }) } }
    const d = await openReport(handoffView())
    const [threadBefore, listBefore] = [threadReads(), listReads()]
    fireEvent.click(within(d).getByRole('button', { name: 'Send to developers' }))
    fireEvent.change(within(d).getByLabelText('Note for the developers (optional)'), { target: { value: 'Look at the legend' } })
    fireEvent.click(within(d).getByRole('button', { name: 'Send to developers' }))
    expect(await within(d).findByText('Sent to developers.')).toBeInTheDocument()
    expect(posts).toEqual([{ url: '/api/auth/admin/tickets/t1/handoff', body: { note: 'Look at the legend' } }])
    // the new state is on screen without reopening
    expect(await within(d).findByRole('button', { name: 'Take back' })).toBeInTheDocument()
    expect(region(d).getAttribute('data-handoff-panel')).toBe('queued')
    expect(within(d).getByLabelText('Status').value).toBe('in_progress')
    expect(threadReads()).toBe(threadBefore + 1)
    await waitFor(() => expect(listReads()).toBe(listBefore + 1))
  })

  it('the holding reply fills an empty reply box, and nothing is sent', async () => {
    handoffAnswer = () => { serverNow(handoffQueued()); return { ok: true, status: 200, json: async () => ({ handoff: handoffQueued() }) } }
    const d = await openReport(handoffView())
    expect(replyBox(d).value).toBe('')
    fireEvent.click(within(d).getByRole('button', { name: 'Send to developers' }))
    fireEvent.click(within(d).getByRole('button', { name: 'Send to developers' }))
    await within(d).findByText('Sent to developers.')
    await waitFor(() => expect(replyBox(d).value).toBe(HANDOFF_PREFILL))
    // it waits for him: the only post is the hand-off, and "Close as" is left as it was
    expect(posts.map(p => p.url)).toEqual(['/api/auth/admin/tickets/t1/handoff'])
    expect(within(d).getByLabelText('Close as').value).toBe('')
    expect(within(d).getByRole('button', { name: 'Send reply' })).toBeEnabled()
  })

  it('the holding reply leaves a box that has words in it alone', async () => {
    handoffAnswer = () => { serverNow(handoffQueued()); return { ok: true, status: 200, json: async () => ({ handoff: handoffQueued() }) } }
    const d = await openReport(handoffView())
    fireEvent.change(replyBox(d), { target: { value: 'Thanks, looking now.' } })
    fireEvent.click(within(d).getByRole('button', { name: 'Send to developers' }))
    fireEvent.click(within(d).getByRole('button', { name: 'Send to developers' }))
    await within(d).findByText('Sent to developers.')
    await within(d).findByRole('button', { name: 'Take back' })
    expect(replyBox(d).value).toBe('Thanks, looking now.')
  })

  it('the holding reply never lands in an internal note', async () => {
    handoffAnswer = () => { serverNow(handoffQueued()); return { ok: true, status: 200, json: async () => ({ handoff: handoffQueued() }) } }
    const d = await openReport(handoffView())
    fireEvent.click(within(d).getByRole('tab', { name: 'Internal note' }))
    fireEvent.click(within(d).getByRole('button', { name: 'Send to developers' }))
    fireEvent.click(within(d).getByRole('button', { name: 'Send to developers' }))
    await within(d).findByText('Sent to developers.')
    await within(d).findByRole('button', { name: 'Take back' })
    expect(within(d).getByLabelText('Internal note').value).toBe('')
    fireEvent.click(within(d).getByRole('tab', { name: 'Reply to member' }))
    expect(replyBox(d).value).toBe('')
  })

  it('an idea gets its own holding reply: "We have passed your idea to our developers."', async () => {
    handoffAnswer = () => { serverNow(handoffQueued()); return { ok: true, status: 200, json: async () => ({ handoff: handoffQueued() }) } }
    const d = await openReport(handoffView(), { ticket: { kind: 'idea' } })
    fireEvent.click(within(d).getByRole('button', { name: 'Send to developers' }))
    fireEvent.click(within(d).getByRole('button', { name: 'Send to developers' }))
    await within(d).findByText('Sent to developers.')
    await waitFor(() => expect(replyBox(d).value).toBe(HANDOFF_PREFILL_IDEA))
    expect(posts.map(p => p.url)).toEqual(['/api/auth/admin/tickets/t1/handoff'])
  })

  it('a row from before kinds reads its category: a feature request is an idea', async () => {
    handoffAnswer = () => { serverNow(handoffQueued()); return { ok: true, status: 200, json: async () => ({ handoff: handoffQueued() }) } }
    const d = await openReport(handoffView(), { ticket: { kind: null, category: 'feature' } })
    fireEvent.click(within(d).getByRole('button', { name: 'Send to developers' }))
    fireEvent.click(within(d).getByRole('button', { name: 'Send to developers' }))
    await within(d).findByText('Sent to developers.')
    await waitFor(() => expect(replyBox(d).value).toBe(HANDOFF_PREFILL_IDEA))
  })

  it('his own report gets no holding reply', async () => {
    const mine = { self: true, fixed_line: '', words_line: 'Your words are included: this is your own report.' }
    handoffAnswer = () => { serverNow(handoffQueued(mine)); return { ok: true, status: 200, json: async () => ({ handoff: handoffQueued(mine) }) } }
    const d = await openReport(handoffView(mine))
    fireEvent.click(within(d).getByRole('button', { name: 'Send to developers' }))
    fireEvent.click(within(d).getByRole('button', { name: 'Send to developers' }))
    await within(d).findByText('Sent to developers.')
    await within(d).findByRole('button', { name: 'Take back' })
    expect(replyBox(d).value).toBe('')
  })

  it('"Edit first" puts the ready line in the reply box, sets "Close as" to Fixed, and sends nothing', async () => {
    const d = await openReport(handoffLive(), { ticket: { status: 'in_progress' } })
    fireEvent.click(within(d).getByRole('button', { name: 'Edit first' }))
    expect(replyBox(d).value).toBe(HANDOFF_LINE)
    expect(within(d).getByLabelText('Close as').value).toBe('fixed')
    expect(within(d).getByRole('button', { name: 'Send and close' })).toBeEnabled()
    expect(document.activeElement).toBe(replyBox(d))
    expect(posts).toEqual([])
    // he edits it and sends it himself: one reply, closed as Fixed
    fireEvent.change(replyBox(d), { target: { value: `${HANDOFF_LINE} Thanks for telling us.` } })
    fireEvent.click(within(d).getByRole('button', { name: 'Send and close' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toEqual({ url: '/api/auth/admin/tickets/t1/reply', body: { message: `${HANDOFF_LINE} Thanks for telling us.`, note: false, resolve: false, outcome: 'fixed', seen_message_id: 'm3' } })
  })

  it('"Edit first" never replaces a draft he has typed: the line is added under it, a blank line between', async () => {
    const d = await openReport(handoffLive(), { ticket: { status: 'in_progress' } })
    fireEvent.change(replyBox(d), { target: { value: 'Thanks for your patience, Pat.' } })
    fireEvent.click(within(d).getByRole('button', { name: 'Edit first' }))
    expect(replyBox(d).value).toBe(`Thanks for your patience, Pat.\n\n${HANDOFF_LINE}`)
    expect(within(d).getByLabelText('Close as').value).toBe('fixed')
    expect(document.activeElement).toBe(replyBox(d))
    expect(posts).toEqual([])
    // pressed again it is not added a second time
    fireEvent.click(within(d).getByRole('button', { name: 'Edit first' }))
    expect(replyBox(d).value).toBe(`Thanks for your patience, Pat.\n\n${HANDOFF_LINE}`)
    // and what he sends is his words and the line, once
    fireEvent.click(within(d).getByRole('button', { name: 'Send and close' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0].body.message).toBe(`Thanks for your patience, Pat.\n\n${HANDOFF_LINE}`)
  })

  it('"Edit first" under a draft that ends in blank lines still leaves exactly one between', async () => {
    const d = await openReport(handoffLive(), { ticket: { status: 'in_progress' } })
    fireEvent.change(replyBox(d), { target: { value: 'Sorry about that.\n\n\n  ' } })
    fireEvent.click(within(d).getByRole('button', { name: 'Edit first' }))
    expect(replyBox(d).value).toBe(`Sorry about that.\n\n${HANDOFF_LINE}`)
  })

  it('a box with only spaces in it is an empty box: the line goes in alone', async () => {
    const d = await openReport(handoffLive(), { ticket: { status: 'in_progress' } })
    fireEvent.change(replyBox(d), { target: { value: '   \n ' } })
    fireEvent.click(within(d).getByRole('button', { name: 'Edit first' }))
    expect(replyBox(d).value).toBe(HANDOFF_LINE)
  })

  it('"Edit first" while an empty internal note is open goes to the reply, never into the note', async () => {
    const d = await openReport(handoffLive(), { ticket: { status: 'in_progress' } })
    fireEvent.click(within(d).getByRole('tab', { name: 'Internal note' }))
    fireEvent.click(within(d).getByRole('button', { name: 'Edit first' }))
    expect(within(d).getByRole('tab', { name: 'Reply to member', selected: true })).toBeInTheDocument()
    expect(replyBox(d).value).toBe(HANDOFF_LINE)
    expect(within(d).getByRole('button', { name: 'Send and close' })).toBeInTheDocument()
  })

  it('"Edit first" over a half-written internal note leaves the note alone and says what to do', async () => {
    const d = await openReport(handoffLive(), { ticket: { status: 'in_progress' } })
    fireEvent.click(within(d).getByRole('tab', { name: 'Internal note' }))
    fireEvent.change(within(d).getByLabelText('Internal note'), { target: { value: 'Refund was already issued' } })
    fireEvent.click(within(d).getByRole('button', { name: 'Edit first' }))
    // the note is not replaced, not added to, and not turned into a reply to the member
    expect(within(d).getByRole('tab', { name: 'Internal note', selected: true })).toBeInTheDocument()
    expect(within(d).getByLabelText('Internal note').value).toBe('Refund was already issued')
    expect(within(region(d)).getByRole('status').textContent).toBe('Send or clear your internal note first.')
    expect(posts).toEqual([])
    // cleared, the same press works
    fireEvent.change(within(d).getByLabelText('Internal note'), { target: { value: '' } })
    fireEvent.click(within(d).getByRole('button', { name: 'Edit first' }))
    expect(replyBox(d).value).toBe(HANDOFF_LINE)
    expect(within(region(d)).getByRole('status').textContent).toBe('')
  })

  it('"Tell the reporter" sends the server\'s line as his reply, closed as Fixed, and the drawer shows it', async () => {
    const d = await openReport(handoffLive(), { ticket: { status: 'in_progress' } })
    const threadBefore = threadReads()
    const sent = { id: 'm9', sender_role: 'admin', message: HANDOFF_LINE, created_at: '2026-12-24 11:00:00' }
    fireEvent.click(within(d).getByRole('button', { name: 'Tell the reporter' }))
    // the server stores the reply before the drawer reads again
    threads = { t1: { ...threads.t1, ticket: { ...threads.t1.ticket, status: 'resolved', outcome: 'fixed' }, messages: [...thread.messages, sent],
      handoff: handoffLive({ state: 'told', told_how: 'reply', report_open: false, steps: handoffSteps({ queued: '2026-12-24T09:00:00Z', live: '2026-12-24T10:30:00Z', told: new Date().toISOString() }), can: HANDOFF_NO_TAP }) } }
    expect(await within(d).findByText('Told. Closed as Fixed.')).toBeInTheDocument()
    // the round goes with the press, so a second press is answered with the first result and nothing is sent twice
    // ... and so does the newest message the drawer showed: the server will not close over one the member wrote after it
    expect(posts).toEqual([{ url: '/api/auth/admin/tickets/t1/reply', body: {
      message: HANDOFF_LINE, outcome: 'fixed', handoff_round: 1, seen_message_id: thread.messages[thread.messages.length - 1].id,
    } }])
    expect(await within(d).findByText('Reporter told just now.')).toBeInTheDocument()
    expect(within(within(d).getByRole('list', { name: 'Messages' })).getByText(HANDOFF_LINE)).toBeInTheDocument()
    expect(within(d).queryByRole('button', { name: 'Tell the reporter' })).toBeNull()
    expect(threadReads()).toBe(threadBefore + 1)
  })

  it('a hand-off that moves while the drawer is open (a coding session picked it up) shows without reopening', async () => {
    const looks = []
    const realSet = globalThis.setInterval
    vi.spyOn(globalThis, 'setInterval').mockImplementation((fn, ms, ...rest) => {
      if (ms === 4000) { looks.push(fn); return 0 }
      return realSet(fn, ms, ...rest)
    })
    const d = await openReport(handoffQueued())
    expect(within(d).getByText('Waiting for the developers to pick it up.')).toBeInTheDocument()
    expect(looks.length).toBeGreaterThan(0)

    // The same look with nothing new reads the thread and stops there.
    const before = gets.filter(u => u.endsWith('/attachments')).length
    await act(async () => { looks.at(-1)(); await Promise.resolve() })
    await waitFor(() => expect(threadReads()).toBeGreaterThan(1))
    expect(gets.filter(u => u.endsWith('/attachments')).length).toBe(before)

    // Picked up: same messages, same status, a hand-off that moved.
    serverNow(handoffQueued({ state: 'picked', steps: handoffSteps({ queued: '2026-12-24T09:00:00Z', picked: '2026-12-24T09:05:00Z' }) }))
    await act(async () => { looks.at(-1)(); await Promise.resolve() })
    expect(await within(d).findByText('The developers are working on it.')).toBeInTheDocument()
    expect(region(d).getAttribute('data-handoff-panel')).toBe('picked')
  })

  it('whose words would go is watched too: a member who agrees to AI features while the drawer is open', async () => {
    const looks = []
    const realSet = globalThis.setInterval
    vi.spyOn(globalThis, 'setInterval').mockImplementation((fn, ms, ...rest) => {
      if (ms === 4000) { looks.push(fn); return 0 }
      return realSet(fn, ms, ...rest)
    })
    const withheldLine = 'Their words are NOT included: this member has not agreed to AI features. Write what the developers need to know.'
    const d = await openReport(handoffView({ member_words: 'withheld', note_required: true, words_line: withheldLine }))
    expect(within(d).getByText(withheldLine)).toBeInTheDocument()
    serverNow(handoffView())
    await act(async () => { looks.at(-1)(); await Promise.resolve() })
    expect(await within(d).findByText(HANDOFF_INCLUDED)).toBeInTheDocument()
    expect(within(d).queryByText(withheldLine)).toBeNull()
  })

  it('"Already told them" marks it told through its own route: no reply is sent, and the drawer shows it', async () => {
    const d = await openReport(handoffLive(), { ticket: { status: 'in_progress' } })
    const threadBefore = threadReads()
    fireEvent.click(within(d).getByRole('button', { name: 'Already told them' }))
    // the server marks the hand-off told and leaves the report as it is
    serverNow(handoffLive({ state: 'told', told_how: 'by_hand', steps: handoffSteps({ queued: '2026-12-24T09:00:00Z', picked: '2026-12-24T09:05:00Z', merged: '2026-12-24T10:00:00Z', live: '2026-12-24T10:30:00Z', told: new Date().toISOString() }), can: { ...HANDOFF_NO_TAP, send: true } }))
    expect(await within(d).findByText('Marked as told. Nothing was sent.')).toBeInTheDocument()
    expect(posts).toEqual([{ url: '/api/auth/admin/tickets/t1/handoff/told', body: { round: 1 } }])
    expect(await within(d).findByText('Marked as told just now.')).toBeInTheDocument()
    // nothing went to the member: no reply was posted, the thread has no new message, the box is as it was
    expect(within(within(d).getByRole('list', { name: 'Messages' })).queryByText(HANDOFF_LINE)).toBeNull()
    expect(replyBox(d).value).toBe('')
    expect(within(d).getByLabelText('Status').value).toBe('in_progress')
    expect(threadReads()).toBe(threadBefore + 1)
  })

  it('what the server says about the member is watched too: a member who asks to delete their account while the drawer is open', async () => {
    const looks = []
    const realSet = globalThis.setInterval
    vi.spyOn(globalThis, 'setInterval').mockImplementation((fn, ms, ...rest) => {
      if (ms === 4000) { looks.push(fn); return 0 }
      return realSet(fn, ms, ...rest)
    })
    // as shipped their words are withheld before and after: only the server's line about them changes
    const before = handoffQueued({ member_words: 'withheld', note_required: true, words_line: 'Their words are not included.', note: 'Look at the legend' })
    const d = await openReport(before)
    expect(d.querySelector('[data-deletion-line]')).toBeNull()
    serverNow({ ...before, deletion_line: 'This member has asked to delete their account.' })
    await act(async () => { looks.at(-1)(); await Promise.resolve() })
    const line = await within(d).findByText('This member has asked to delete their account.')
    // above the Developers block, under "What was sent"
    expect(follows(line, region(d))).toBe(true)
    expect(region(d).contains(line)).toBe(false)
    expect(follows(within(d).getByText('What was sent').closest('details'), line)).toBe(true)
  })

  it('a brief that lost its words after sending is watched too', async () => {
    const looks = []
    const realSet = globalThis.setInterval
    vi.spyOn(globalThis, 'setInterval').mockImplementation((fn, ms, ...rest) => {
      if (ms === 4000) { looks.push(fn); return 0 }
      return realSet(fn, ms, ...rest)
    })
    const gone = 'There is no note either, so the developers have nothing to work from. Take it back, then send it again with a note.'
    const before = handoffQueued({ member_words: 'withheld', note_required: true, words_line: 'Their words are not included.' })
    const d = await openReport(before)
    expect(within(d).queryByText(gone)).toBeNull()
    serverNow({ ...before, note_gone_line: gone })
    await act(async () => { looks.at(-1)(); await Promise.resolve() })
    expect(await within(d).findByText(gone)).toBeInTheDocument()
    expect(within(d).getByRole('button', { name: 'Take back' })).toBeInTheDocument()
  })
})

// ── Release 4: a report about one chart bar ─────────────────────────────────
describe('the reported bar in the drawer (Release 4)', () => {
  const BAR = { v: 1, sym: 'NVDA', tf: '5', start: '2026-12-22T15:30:00Z', o: 134.2, h: 134.8, l: 133.9, c: 134.55, vol: 1200000, forming: false, ha: false, ext: true, style: 'candles', pick: 'pointed' }
  const LINE = 'Bar: NVDA, 5 minute, Dec 22 10:30 ET. Open 134.20, High 134.80, Low 133.90, Close 134.55, Volume 1.2M.'
  const plain = { page_path: '/charts', page_name: 'Charts', symbol: 'NVDA', timeframe: '5', client: { page: { path: '/charts', name: 'Charts' } }, server: { client: 'web', plan: 'pro', errors_24h: 0 } }
  const withBar = { ...plain, bar: BAR, bar_line: LINE }
  const values = { o: '134.20', h: '134.80', l: '133.90', c: '134.55', vol: '1.2M' }
  // The answer as the server words it for this bar (api/services/bar_report_check.py; tests/test_bar_report.py pins
  // the same sentences, and BarCheck.test.jsx quotes them the same way). No sentence here is one the server never sends.
  const ANSWER = {
    verdict: 'match', reason: '', small: false, headline: 'This bar matches the provider.', caption: 'NVDA, 5 minute, Dec 22 10:30 ET', basis: 'seen',
    columns: [
      { key: 'seen', title: 'Member saw', values, differs: [], empty: '' },
      { key: 'stored', title: 'Stored now', values, differs: [], empty: '' },
      { key: 'provider', title: 'Provider', values, differs: [], empty: '' },
    ],
    notes: ["Stored now is this web server's copy. The member's chart may have read another copy.", 'Extended hours were showing.'],
    reply: 'This bar matches our data provider. We checked NVDA, 5 minute, Dec 22 10:30 ET: Open 134.20, High 134.80, Low 133.90, Close 134.55, Volume 1.2M. If it still looks off on your chart, reply here and tell us what you expected to see.',
    check_again_at: null, fix_action: null, checked_at: 1798045205,
  }
  let barPosts
  /** Open R-1042 with this context. The bar check's own route is answered here; every other request is the inbox's. */
  async function openWith(ctx) {
    tickets = [{ id: 't1', public_no: 1042, kind: 'problem', subject: 'Chart froze', status: 'open', updated_at: '2026-12-10 11:00:00', waiting_since: null, message_count: 2 }]
    threads = { t1: { ...thread, context: ctx, ticket: { ...thread.ticket, public_no: 1042, kind: 'problem' }, handoff: handoffView() } }
    barPosts = []
    const inbox = globalThis.fetch
    globalThis.fetch = vi.fn(async (url, init) => {
      if (String(url).endsWith('/bar-check')) {
        barPosts.push({ url: String(url), method: init?.method, body: init?.body })
        return { ok: true, status: 200, json: async () => ANSWER }
      }
      return inbox(url, init)
    })
    renderInbox({})
    fireEvent.click(await screen.findByRole('button', { name: 'Open: R-1042 Chart froze' }))
    const d = await screen.findByRole('dialog', { name: 'Conversation' })
    await within(d).findByText('Try now')
    return d
  }
  const fold = (d) => d.querySelector('[data-what-was-sent]')
  const panel = (d) => d.querySelector('[data-bar-check]')
  const developers = (d) => within(d).getByRole('region', { name: 'Developers' })
  const follows = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
  const labels = (rows) => rows.map(r => r.label)

  it('a report with no bar has no Bar row and no bar check', async () => {
    const d = await openWith(plain)
    expect(panel(d)).toBeNull()
    expect(within(d).queryByRole('button', { name: 'Check this bar' })).toBeNull()
    expect([...fold(d).querySelectorAll('dt')].map(dt => dt.textContent)).toEqual(['Page', 'Symbol', 'Timeframe', 'Client', 'Plan', 'Errors in 24 hours'])
    expect(barPosts).toEqual([])
  })

  it('"What was sent" gains a Bar row under Timeframe: the sentence the member read', async () => {
    const d = await openWith(withBar)
    const rows = Object.fromEntries([...fold(d).querySelectorAll('dt')].map(dt => [dt.textContent, dt.nextElementSibling.textContent]))
    expect(Object.keys(rows)).toEqual(['Page', 'Symbol', 'Timeframe', 'Bar', 'Client', 'Plan', 'Errors in 24 hours'])
    expect(rows.Bar).toBe('NVDA, 5 minute, Dec 22 10:30 ET. Open 134.20, High 134.80, Low 133.90, Close 134.55, Volume 1.2M.')
    // a line that is not text adds no row
    expect(labels(sentRows({ ...withBar, bar_line: { sym: 'NVDA' } }))).not.toContain('Bar')
    expect(labels(sentRows({ ...withBar, bar_line: '' }))).not.toContain('Bar')
  })

  it('the check sits directly under "What was sent", above the Developers block, and asks nothing until pressed', async () => {
    const d = await openWith(withBar)
    expect(fold(d).nextElementSibling).toBe(panel(d))
    expect(follows(panel(d), developers(d))).toBe(true)
    expect(within(panel(d)).getByText(LINE)).toBeInTheDocument()
    expect(within(panel(d)).getByRole('button', { name: 'Check this bar' })).toBeInTheDocument()
    expect(barPosts).toEqual([])
  })

  it('"Check this bar" asks about this report; "Use this reply" fills the reply box and sends nothing', async () => {
    const d = await openWith(withBar)
    fireEvent.click(within(panel(d)).getByRole('button', { name: 'Check this bar' }))
    await within(panel(d)).findByText(ANSWER.headline)
    expect(barPosts).toEqual([{ url: '/api/auth/admin/tickets/t1/bar-check', method: 'POST', body: '{}' }])
    const box = within(d).getByLabelText('Reply to member')
    expect(box.value).toBe('')
    fireEvent.click(within(panel(d)).getByRole('button', { name: 'Use this reply' }))
    expect(box.value).toBe(ANSWER.reply)
    expect(document.activeElement).toBe(box)
    // Nothing went to the member, to the thread or to the developers: the only request was the check itself.
    expect(posts).toEqual([])
    expect(barPosts).toHaveLength(1)
  })

  it('over a half-written internal note, "Use this reply" leaves the note alone and says what to do', async () => {
    const d = await openWith(withBar)
    fireEvent.click(within(d).getByRole('tab', { name: 'Internal note' }))
    fireEvent.change(within(d).getByLabelText('Internal note'), { target: { value: 'Refund was already issued' } })
    fireEvent.click(within(panel(d)).getByRole('button', { name: 'Check this bar' }))
    await within(panel(d)).findByText(ANSWER.headline)
    fireEvent.click(within(panel(d)).getByRole('button', { name: 'Use this reply' }))
    expect(within(d).getByRole('tab', { name: 'Internal note', selected: true })).toBeInTheDocument()
    expect(within(d).getByLabelText('Internal note').value).toBe('Refund was already issued')
    expect(within(panel(d)).getByRole('alert').textContent).toBe('Send or clear your internal note first.')
    expect(posts).toEqual([])
  })
})
