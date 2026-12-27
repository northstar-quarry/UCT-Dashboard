// The finish of the owner's Support inbox (2026-12-26), one block per item of the audit it answers:
//   1 a list that does not load   2 drafts   3 it reads itself again, and "New"   4 search and filters
//   5 one way to close   6 plain words   7 times   8 the keyboard   9 they wrote again   10 the truth about email
// Every address and name below is made up.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import SupportInbox, { isNewFromMember, isUrgent, kindOf, searchWasIgnored, sortForInbox } from './SupportInbox'
import { AuthContext } from '../../context/AuthContext'
import { DRAFTS_KEY, SIGNED_OUT_EVENT } from './supportDrafts'
import { __resetDeskVisibility } from '../../lib/deskVisibility'
import { exactTime } from '../../lib/supportTime'
import { SIGNED_OUT_SEND } from '../../lib/supportWords'

/** A server-style stamp (UTC, no zone) this many hours ago. */
const hoursAgo = (h) => new Date(Date.now() - h * 3.6e6).toISOString().slice(0, 19).replace('T', ' ')
const ok = (body) => ({ ok: true, status: 200, json: async () => body })
const fail = (status, detail) => ({ ok: false, status, json: async () => ({ detail }) })
const LIST = '/api/auth/admin/tickets?limit=200'

let tickets
let threads
let feedback
let saved
let posts
let gets
let listAnswer      // how the server answers the list
let searchAnswer    // ... a search (q)
let replyAnswer     // ... a reply
let emailAnswer     // ... "Send the email again"

const threadOf = (patch = {}) => ({
  ticket: { id: 't1', subject: 'Chart froze', status: 'open', priority: 'normal', kind: 'problem', email: 'sam@local.dev',
    user_display_name: 'Sam Member', created_at: hoursAgo(5), user_id: 'u1', ...patch.ticket },
  messages: patch.messages || [
    { id: 'm1', sender_role: 'user', message: 'It froze', created_at: hoursAgo(5), email: 'sam@local.dev' },
    { id: 'm2', sender_role: 'note', message: 'Safari only', created_at: hoursAgo(4), display_name: 'Ana' },
    { id: 'm3', sender_role: 'admin', message: 'Try now', created_at: hoursAgo(3) },
  ],
  member: { plan: 'pro', plan_status: 'active', joined_at: '2026-01-01 00:00:00', other_tickets: [] },
  ...(patch.top || {}),
})
const oneRow = (patch = {}) => ({ id: 't1', subject: 'Chart froze', status: 'open', kind: 'problem', updated_at: hoursAgo(3), waiting_since: null, message_count: 3, email: 'sam@local.dev', ...patch })

beforeEach(() => {
  localStorage.clear()
  __resetDeskVisibility()
  posts = []
  gets = []
  tickets = [
    { id: 'a', subject: 'Answered', status: 'in_progress', updated_at: hoursAgo(2), waiting_since: null, message_count: 2, email: 'a@local.dev' },
    { id: 'b', subject: 'Waiting a little', status: 'open', updated_at: hoursAgo(3), waiting_since: hoursAgo(3), message_count: 1, email: 'b@local.dev' },
    { id: 'c', subject: 'Waiting longest', status: 'open', updated_at: hoursAgo(30), waiting_since: hoursAgo(30), message_count: 1, email: 'c@local.dev' },
  ]
  threads = { t1: threadOf() }
  feedback = []
  saved = [{ id: 's1', title: 'Refund done', body: 'Hi {name}, refunded.' }]
  listAnswer = () => ok(tickets)
  searchAnswer = () => ok(tickets)                     // a server from before q: it answers with its whole list
  replyAnswer = () => ok({ id: 'm9' })
  emailAnswer = () => ok({ email: 'sent' })
  global.fetch = vi.fn(async (url, init) => {
    const u = String(url)
    if (init?.method === 'POST') {
      const body = init.body ? JSON.parse(init.body) : null
      posts.push({ url: u, body })
      if (/\/messages\/[^/]+\/email$/.test(u)) return emailAnswer(u)
      if (u.endsWith('/reply')) return replyAnswer(u, body)
      return ok({ ok: true })
    }
    // the cards the inbox only places read their own data
    if (u.startsWith('/api/auth/admin/discord-reports')) return ok({ new: 0, reports: [] })
    if (u === '/api/auth/admin/whats-new') return ok({ this_week: '2026-12-21', discord_ready: false, weeks: [] })
    if (u === '/api/auth/admin/support/notice') return ok({ notice: null, hours: 24, max: 160 })
    gets.push(u)
    if (u.startsWith('/api/auth/admin/tickets?')) {
      const q = new URLSearchParams(u.split('?')[1]).get('q')
      return q != null ? searchAnswer(q) : listAnswer()
    }
    if (u.startsWith('/api/auth/admin/feedback')) return ok(feedback)
    if (u === '/api/auth/admin/support/saved-replies') return ok({ replies: saved })
    const one = /^\/api\/auth\/admin\/tickets\/([^/?]+)$/.exec(u)
    if (one) return threads[one[1]] ? ok(threads[one[1]]) : fail(404, 'Ticket not found')
    if (/^\/api\/auth\/tickets\/[^/]+\/attachments$/.test(u)) return ok({ attachments: [] })
    return ok({})
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  delete document.visibilityState
  __resetDeskVisibility()
})

function renderInbox({ stats = {}, owner = 'owner-1', onStatsChanged } = {}) {
  const ui = (
    <MemoryRouter initialEntries={['/admin?section=support']}>
      <SupportInbox stats={stats} onStatsChanged={onStatsChanged} />
    </MemoryRouter>
  )
  return render(owner ? <AuthContext.Provider value={{ user: { id: owner, role: 'admin' } }}>{ui}</AuthContext.Provider> : ui)
}
const card = () => screen.getByRole('region', { name: 'Conversations' })
const rowOf = (id) => document.querySelector('button[data-ticket="' + id + '"]')
const rowNames = () => screen.queryAllByRole('button', { name: /^Open: / }).map(b => b.getAttribute('aria-label'))
const listReads = () => gets.filter(u => u === LIST).length
const threadReads = () => gets.filter(u => u === '/api/auth/admin/tickets/t1').length
const type = (typed) => fireEvent.change(screen.getByLabelText('Search conversations'), { target: { value: typed } })
const tab = (name) => fireEvent.click(screen.getByRole('tab', { name }))
/** One conversation in the list, opened. */
async function openOne(rowPatch = {}) {
  tickets = [oneRow(rowPatch)]
  renderInbox()
  return openRow()
}
async function openRow(name = /^Open: Chart froze/) {
  fireEvent.click(await screen.findByRole('button', { name }))
  const d = await screen.findByRole('dialog', { name: 'Conversation' })
  await within(d).findByText('Try now')
  return d
}
const replyBox = (d) => within(d).getByLabelText('Reply to member')
const closeX = (d) => within(d).getByRole('button', { name: 'Close' })
const emailLine = (d) => d.querySelector('[data-email-line]').textContent
const gone = () => waitFor(() => expect(screen.queryByRole('dialog', { name: 'Conversation' })).toBeNull())

// ── 1 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe('1. a list that does not load is said, never drawn as an empty inbox', () => {
  it('says the inbox did not load, offers "Try again", and says nothing about nobody waiting', async () => {
    listAnswer = () => fail(500)
    renderInbox({ stats: { waiting: 0 } })
    const alert = await within(card()).findByRole('alert')
    expect(alert.textContent).toBe('The inbox didn’t load.Try again')
    expect(screen.queryByTestId('inbox-waiting')).toBeNull()
    expect(screen.queryByText(/Nobody is waiting|No conversations here|Loading conversations/)).toBeNull()
    expect(rowNames()).toEqual([])
    // the server is back
    listAnswer = () => ok(tickets)
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('button', { name: 'Open: Waiting a little' })).toBeInTheDocument()
    expect(within(card()).queryByRole('alert')).toBeNull()
  })

  it('HTTP 401: he is signed out, and is told to sign in again', async () => {
    listAnswer = () => fail(401, 'Not authenticated')
    renderInbox()
    const alert = await within(card()).findByRole('alert')
    expect(alert.textContent).toBe('You are signed out. Sign in again, then press Try again.Try again')
  })

  it.each([
    ['no answer at all', () => Promise.reject(new Error('offline'))],
    ['an answer that is not a list', () => ok({ detail: 'nope' })],
  ])('%s is a failed read too', async (_name, answer) => {
    listAnswer = answer
    renderInbox({ stats: null })
    expect((await within(card()).findByRole('alert')).textContent).toMatch(/^The inbox didn’t load\./)
    expect(screen.queryByTestId('inbox-waiting')).toBeNull()
  })

  it('a refresh that fails keeps the list and adds one quiet line; a good one takes the line away', async () => {
    renderInbox({ stats: null })
    await screen.findByRole('button', { name: 'Open: Waiting a little' })
    listAnswer = () => fail(503)
    fireEvent.click(screen.getByRole('button', { name: /Refresh/ }))
    const stale = await waitFor(() => { const el = card().querySelector('[data-list-stale]'); expect(el).not.toBeNull(); return el })
    expect(stale.textContent).toBe('The last refresh didn’t work. This list is from just now.')
    expect(within(stale).getByRole('status').textContent).toBe('The last refresh didn’t work.')   // the age is not read out each minute
    expect(rowNames()).toEqual(['Open: Waiting longest', 'Open: Waiting a little'])
    expect(within(card()).queryByRole('alert')).toBeNull()
    expect(screen.getByTestId('inbox-waiting').textContent).toMatch(/^2 waiting on us/)
    listAnswer = () => ok(tickets)
    fireEvent.click(screen.getByRole('button', { name: /Refresh/ }))
    await waitFor(() => expect(card().querySelector('[data-list-stale]')).toBeNull())
    expect(rowNames()).toHaveLength(2)
  })

  it('"Nobody is waiting on us." is said after a read that worked, and taken back when the next one fails', async () => {
    tickets = [tickets[0]]
    renderInbox({ stats: { waiting: 0 } })
    await screen.findByRole('button', { name: 'Open: Answered' })
    expect(screen.getByTestId('inbox-waiting').textContent).toBe('Nobody is waiting on us.')
    listAnswer = () => fail(401)
    fireEvent.click(screen.getByRole('button', { name: /Refresh/ }))
    await waitFor(() => expect(screen.queryByTestId('inbox-waiting')).toBeNull())
    expect(card().querySelector('[data-list-stale]').textContent).toBe('You are signed out. Sign in again to see what is new. This list is from just now.')
    tab('Waiting on us')
    expect(screen.getByText('No conversations here.')).toBeInTheDocument()
    expect(screen.queryByText(/Nobody is waiting/)).toBeNull()
  })
})

// ── 2 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe('2. a half-written reply is kept on this device', () => {
  it('Escape while typing closes the drawer; the words and the "Close as" choice come back, and the row says "Draft"', async () => {
    const d = await openOne()
    fireEvent.change(replyBox(d), { target: { value: 'Half a reply' } })
    fireEvent.change(within(d).getByLabelText('Close as'), { target: { value: 'answered' } })
    expect(within(d).getByText('Kept as a draft on this device.')).toBeInTheDocument()
    fireEvent.keyDown(replyBox(d), { key: 'Escape' })
    await gone()
    const row = screen.getByRole('button', { name: 'Open: Chart froze, draft' })
    expect(row.querySelector('[data-draft]').textContent).toBe('Draft')
    fireEvent.click(row)
    const again = await screen.findByRole('dialog', { name: 'Conversation' })
    expect(replyBox(again).value).toBe('Half a reply')
    expect(await within(again).findByLabelText('Close as')).toHaveValue('answered')
    expect(posts).toEqual([])                                 // kept, never sent
  })

  it('a click on the dimmed page and the X keep them too, and an internal note comes back as a note', async () => {
    const d = await openOne()
    fireEvent.click(within(d).getByRole('tab', { name: 'Internal note' }))
    fireEvent.change(within(d).getByLabelText('Internal note'), { target: { value: 'Ask Ana about Safari' } })
    fireEvent.click(document.querySelector('[class*="backdrop"]'))
    await gone()
    const again = await openRow()
    expect(within(again).getByRole('tab', { name: 'Internal note', selected: true })).toBeInTheDocument()
    expect(within(again).getByLabelText('Internal note').value).toBe('Ask Ana about Safari')
    fireEvent.click(closeX(again))
    await gone()
    expect(within(await openRow()).getByLabelText('Internal note').value).toBe('Ask Ana about Safari')
  })

  it('only his own words are stored: no message of the member, no address', async () => {
    const d = await openOne()
    fireEvent.change(replyBox(d), { target: { value: 'Half a reply' } })
    const raw = localStorage.getItem(DRAFTS_KEY)
    expect(raw).toContain('Half a reply')
    expect(raw).not.toMatch(/It froze|Safari only|Try now|local\.dev|Sam/)
    expect(Object.keys(JSON.parse(raw).drafts)).toEqual(['t1'])
    expect(JSON.parse(raw).owner).toBe('owner-1')
  })

  it('sending it clears it', async () => {
    const d = await openOne()
    fireEvent.change(replyBox(d), { target: { value: 'Fixed in the next release.' } })
    expect(localStorage.getItem(DRAFTS_KEY)).not.toBeNull()
    fireEvent.click(within(d).getByRole('button', { name: 'Send reply' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    await waitFor(() => expect(localStorage.getItem(DRAFTS_KEY)).toBeNull())
    expect(replyBox(d).value).toBe('')
    expect(rowOf('t1').querySelector('[data-draft]')).toBeNull()
  })

  it('a send that fails keeps the words in the box and the draft', async () => {
    replyAnswer = () => fail(500)
    const d = await openOne()
    fireEvent.change(replyBox(d), { target: { value: 'Fixed in the next release.' } })
    fireEvent.click(within(d).getByRole('button', { name: 'Send reply' }))
    expect(await within(d).findByText('The reply didn’t send. It is still in the box.')).toBeInTheDocument()
    expect(replyBox(d).value).toBe('Fixed in the next release.')
    expect(JSON.parse(localStorage.getItem(DRAFTS_KEY)).drafts.t1.text).toBe('Fixed in the next release.')
  })

  it('signing out clears every draft', async () => {
    const d = await openOne()
    fireEvent.change(replyBox(d), { target: { value: 'Half a reply' } })
    fireEvent.click(closeX(d))
    await gone()
    expect(rowOf('t1').querySelector('[data-draft]')).not.toBeNull()
    act(() => { window.dispatchEvent(new Event(SIGNED_OUT_EVENT)) })
    expect(localStorage.getItem(DRAFTS_KEY)).toBeNull()
    expect(rowOf('t1').querySelector('[data-draft]')).toBeNull()
    expect(replyBox(await openRow()).value).toBe('')
  })

  it('a different account that signs in does not get it', async () => {
    tickets = [oneRow()]
    const first = renderInbox({ owner: 'owner-1' })
    const d = await openRow()
    fireEvent.change(replyBox(d), { target: { value: 'For the first admin only' } })
    first.unmount()
    renderInbox({ owner: 'owner-2' })
    const row = await screen.findByRole('button', { name: 'Open: Chart froze' })
    expect(row.querySelector('[data-draft]')).toBeNull()
    expect(replyBox(await openRow()).value).toBe('')
    expect(localStorage.getItem(DRAFTS_KEY)).toBeNull()
  })

  it('⛔ "Kept as a draft on this device." is said only when it is true: a browser that will not store keeps the line away', async () => {
    tickets = [oneRow()]
    renderInbox()
    const d = await openRow()
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError') })
    fireEvent.change(replyBox(d), { target: { value: 'Half a reply' } })
    expect(within(d).queryByText('Kept as a draft on this device.')).toBeNull()
    full.mockRestore()
    fireEvent.change(replyBox(d), { target: { value: 'Half a reply, and more' } })
    expect(within(d).getByText('Kept as a draft on this device.')).toBeInTheDocument()
  })

  it('the developers\' panel closes with the newest message the drawer shows, so a member\'s later words stop it', async () => {
    tickets = [oneRow()]
    threads.t1 = threadOf({ top: { handoff: {
      state: 'live', self: false, round: 1, note: '', pr: null, commit: null, report_open: true, steps: [],
      live_how: 'served', live_why: '', fixed_line: 'Fixed: the chart no longer freezes. Tell us if it is still wrong.',
      member_words: 'withheld', note_required: true, words_line: '', told_how: null, deletion_line: '', note_gone_line: '', again_line: '',
      can: { send: false, take_back: false, tell: true, mark_told: true, close_self: false },
    } } })
    renderInbox()
    const d = await openRow()
    fireEvent.click(await within(d).findByRole('button', { name: 'Tell the reporter' }))
    await waitFor(() => expect(posts.some(p => p.url.endsWith('/reply'))).toBe(true))
    expect(posts.find(p => p.url.endsWith('/reply')).body).toMatchObject({ outcome: 'fixed', handoff_round: 1, seen_message_id: 'm3' })
  })

  it('with nobody named as signed in, nothing is kept', async () => {
    tickets = [oneRow()]
    renderInbox({ owner: null })
    const d = await openRow()
    fireEvent.change(replyBox(d), { target: { value: 'Half a reply' } })
    expect(within(d).queryByText('Kept as a draft on this device.')).toBeNull()
    expect(localStorage.getItem(DRAFTS_KEY)).toBeNull()
  })
})

// ── 3 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe('3. the inbox reads itself again, and says what is new', () => {
  /** The tab's visibility, and a clock that can be moved on. */
  function clockAndTab() {
    const real = Date.now.bind(Date)
    const state = { skew: 0, tab: 'visible' }
    vi.spyOn(Date, 'now').mockImplementation(() => real() + state.skew)
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state.tab })
    return {
      later: (ms) => { state.skew += ms },
      show: (tabState) => { state.tab = tabState; act(() => { document.dispatchEvent(new Event('visibilitychange')) }) },
    }
  }

  it('every minute while the page is visible: the list and the count, without the Refresh button flickering', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const onStatsChanged = vi.fn()
    renderInbox({ onStatsChanged })
    await screen.findByRole('button', { name: 'Open: Waiting a little' })
    expect(listReads()).toBe(1)
    const counts = onStatsChanged.mock.calls.length
    await act(async () => { vi.advanceTimersByTime(60000) })
    expect(listReads()).toBe(2)
    expect(onStatsChanged.mock.calls.length).toBe(counts + 1)
    expect(screen.getByRole('button', { name: /Refresh/ })).toBeEnabled()
    await act(async () => { vi.advanceTimersByTime(60000) })
    expect(listReads()).toBe(3)
  })

  it('not while the tab is hidden, and at once when it is looked at again', async () => {
    const { later, show } = clockAndTab()
    renderInbox()
    await screen.findByRole('button', { name: 'Open: Waiting a little' })
    show('hidden')
    later(10 * 60000)
    expect(listReads()).toBe(1)
    show('visible')
    await waitFor(() => expect(listReads()).toBe(2))
  })

  it('a refresh touches neither an open conversation nor what he is typing', async () => {
    const { later, show } = clockAndTab()
    tickets = [oneRow()]
    renderInbox()
    await screen.findByRole('button', { name: 'Open: Chart froze' })
    type('chart')
    const d = await openRow()
    fireEvent.change(replyBox(d), { target: { value: 'Half a rep' } })
    replyBox(d).focus()
    const before = listReads()
    show('hidden')
    later(2 * 60000)
    show('visible')
    await waitFor(() => expect(listReads()).toBe(before + 1))
    expect(screen.getByRole('dialog', { name: 'Conversation' })).toBe(d)
    expect(replyBox(d).value).toBe('Half a rep')
    expect(document.activeElement).toBe(replyBox(d))
    expect(screen.getByLabelText('Search conversations').value).toBe('chart')
  })

  it('a row the member wrote in since it was last opened says "New", first in its side column', async () => {
    tickets = [
      { id: 'n1', subject: 'Wrote again', status: 'open', updated_at: hoursAgo(1), waiting_since: hoursAgo(1), message_count: 3, new_from_member: true },
      { id: 'n2', subject: 'Seen already', status: 'open', updated_at: hoursAgo(2), waiting_since: hoursAgo(2), message_count: 1, new_from_member: false },
    ]
    renderInbox()
    await screen.findByRole('button', { name: 'Open: Wrote again, new' })
    expect(rowOf('n1').querySelector('[data-new]').textContent).toBe('New')
    expect(rowOf('n1').lastElementChild.firstElementChild.textContent).toBe('New')
    expect(rowOf('n1').className).toMatch(/rowNew/)
    expect(rowOf('n2').querySelector('[data-new]')).toBeNull()
    expect(rowOf('n2').getAttribute('aria-label')).toBe('Open: Seen already')
    expect(rowOf('n2').className).not.toMatch(/rowNew/)
  })

  it('isNewFromMember: the server\'s word when it gives one; from an older server only what the row itself proves', () => {
    expect(isNewFromMember({ new_from_member: true })).toBe(true)
    expect(isNewFromMember({ new_from_member: false, waiting_since: hoursAgo(1), admin_seen_at: null })).toBe(false)   // the server said no
    expect(isNewFromMember({ new_from_member: 1, waiting_since: hoursAgo(1), admin_seen_at: null })).toBe(false)       // only a real true
    // an older server: no field
    expect(isNewFromMember({ waiting_since: hoursAgo(1), admin_seen_at: null })).toBe(true)                // never opened
    expect(isNewFromMember({ waiting_since: hoursAgo(1), admin_seen_at: hoursAgo(2) })).toBe(true)         // they wrote after it was last opened
    expect(isNewFromMember({ waiting_since: hoursAgo(3), admin_seen_at: hoursAgo(2) })).toBe(false)        // opened since: nothing can be proved
    expect(isNewFromMember({ waiting_since: null, admin_seen_at: null })).toBe(false)                      // nobody is waiting
    expect(isNewFromMember({ waiting_since: hoursAgo(1) })).toBe(false)                                    // the row does not say when it was opened
    expect(isNewFromMember({ waiting_since: 'soon', admin_seen_at: 'never' })).toBe(false)                 // stamps that do not parse
    expect(isNewFromMember(null)).toBe(false)
  })

  it('an older server\'s rows are marked the same way on screen', async () => {
    tickets = [
      { id: 'o1', subject: 'Never opened', status: 'open', updated_at: hoursAgo(1), waiting_since: hoursAgo(1), admin_seen_at: null, message_count: 1 },
      { id: 'o2', subject: 'Opened since', status: 'open', updated_at: hoursAgo(3), waiting_since: hoursAgo(3), admin_seen_at: hoursAgo(2), message_count: 1 },
      { id: 'o3', subject: 'No stamp sent', status: 'open', updated_at: hoursAgo(4), waiting_since: hoursAgo(4), message_count: 1 },
    ]
    renderInbox()
    await screen.findByRole('button', { name: 'Open: Never opened, new' })
    expect(['o1', 'o2', 'o3'].map(id => Boolean(rowOf(id).querySelector('[data-new]')))).toEqual([true, false, false])
  })

  it('opening it takes the mark away, and closing it reads the list again; the old list never brings the mark back', async () => {
    tickets = [oneRow({ waiting_since: hoursAgo(1), new_from_member: true })]
    renderInbox()
    fireEvent.click(await screen.findByRole('button', { name: 'Open: Chart froze, new' }))
    const d = await screen.findByRole('dialog', { name: 'Conversation' })
    await within(d).findByText('Try now')
    expect(rowOf('t1').querySelector('[data-new]')).toBeNull()               // he is looking at it
    const before = listReads()
    let answerNow
    listAnswer = () => new Promise(resolve => { answerNow = () => resolve(ok([oneRow({ waiting_since: hoursAgo(1), new_from_member: false })])) })
    fireEvent.click(closeX(d))
    await gone()
    await waitFor(() => expect(listReads()).toBe(before + 1))                // closing read the list again
    expect(rowOf('t1').querySelector('[data-new]')).toBeNull()               // the list on screen is the old one: held back
    await act(async () => { answerNow() })
    expect(rowOf('t1').querySelector('[data-new]')).toBeNull()
  })

  it('when a read asked after he closed it still says New (they wrote again), the mark is back', async () => {
    tickets = [oneRow({ waiting_since: hoursAgo(1), new_from_member: true })]
    renderInbox()
    fireEvent.click(await screen.findByRole('button', { name: 'Open: Chart froze, new' }))
    const d = await screen.findByRole('dialog', { name: 'Conversation' })
    const before = listReads()
    fireEvent.click(closeX(d))
    await gone()
    await waitFor(() => expect(listReads()).toBe(before + 1))
    await waitFor(() => expect(rowOf('t1').querySelector('[data-new]')).not.toBeNull())
  })
})

// ── 4 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe('4. search and filters', () => {
  const searches = () => gets.filter(u => u.includes('&q='))
  const pause = (ms) => new Promise(resolve => setTimeout(resolve, ms))
  const found = (patch) => ({ status: 'resolved', outcome: 'fixed', waiting_since: null, message_count: 4, new_from_member: false, ...patch })

  it('the words go to the server once the typing pauses, as q', async () => {
    renderInbox()
    await screen.findByRole('button', { name: 'Open: Waiting a little' })
    type('le')
    type('leg')
    type('legend & more')
    expect(searches()).toEqual([])                                           // not on every letter
    await waitFor(() => expect(searches()).toEqual([LIST + '&q=legend%20%26%20more']))
  })

  it('a conversation the server finds by its messages joins the list, and so does one older than the list', async () => {
    searchAnswer = () => ok([
      { ...tickets[0], new_from_member: false },
      found({ id: 'old-1', public_no: 77, subject: 'From last year', updated_at: '2025-11-02 10:00:00', email: 'old@local.dev' }),
    ])
    renderInbox()
    await screen.findByRole('button', { name: 'Open: Waiting a little' })
    tab('All')
    type('legend')
    expect(rowNames()).toEqual([])                                           // no subject, address or name says it
    expect(within(card()).getByRole('status').textContent).toBe('Searching…')
    expect(screen.queryByText('No conversations here.')).toBeNull()
    await screen.findByRole('button', { name: 'Open: R-77 From last year' })
    expect(rowNames()).toEqual(['Open: Answered', 'Open: R-77 From last year'])
    tab('Closed')                                                            // the tabs still narrow what was found
    expect(rowNames()).toEqual(['Open: R-77 From last year'])
  })

  it('what the list on screen matches by itself shows at once, and the server only adds to it', async () => {
    searchAnswer = () => ok([found({ id: 'old-2', subject: 'Something else', updated_at: '2025-10-01 10:00:00' })])
    renderInbox()
    await screen.findByRole('button', { name: 'Open: Waiting a little' })
    tab('All')
    type('waiting')
    expect(rowNames()).toEqual(['Open: Waiting longest', 'Open: Waiting a little'])       // at once
    await screen.findByRole('button', { name: 'Open: Something else' })
    expect(rowNames()).toEqual(['Open: Waiting longest', 'Open: Waiting a little', 'Open: Something else'])
  })

  it('an older server answers a search with its whole list: the list is narrowed here, as before', async () => {
    renderInbox()
    await screen.findByRole('button', { name: 'Open: Waiting a little' })
    tab('All')
    type('longest')
    expect(rowNames()).toEqual(['Open: Waiting longest'])
    await waitFor(() => expect(searches()).toHaveLength(1))
    await pause(30)
    expect(rowNames()).toEqual(['Open: Waiting longest'])
    type('nothing says this')
    await waitFor(() => expect(searches()).toHaveLength(2))
    expect(await screen.findByText('No conversation matches that search.')).toBeInTheDocument()
  })

  it('a search the server could not answer is not said: what was found here stays', async () => {
    searchAnswer = () => fail(500)
    renderInbox()
    await screen.findByRole('button', { name: 'Open: Waiting a little' })
    tab('All')
    type('longest')
    await waitFor(() => expect(searches()).toHaveLength(1))
    await pause(30)
    expect(rowNames()).toEqual(['Open: Waiting longest'])
    expect(within(card()).queryByRole('alert')).toBeNull()
  })

  it('a marked number is a number: its words are not searched', async () => {
    renderInbox()
    await screen.findByRole('button', { name: 'Open: Waiting a little' })
    type('R-12')
    await pause(450)
    expect(searches()).toEqual([])
  })

  it('a long search is cut to the 100 characters the server reads', async () => {
    renderInbox()
    await screen.findByRole('button', { name: 'Open: Waiting a little' })
    type('x'.repeat(130))
    await waitFor(() => expect(searches()).toEqual([LIST + '&q=' + 'x'.repeat(100)]))
  })

  it('searchWasIgnored: the whole list came back, from a server that does not mark its rows', () => {
    const loaded = [{ id: 'a' }, { id: 'b' }]
    expect(searchWasIgnored([{ id: 'a' }, { id: 'b' }], loaded)).toBe(true)
    expect(searchWasIgnored([{ id: 'b' }, { id: 'a' }, { id: 'new' }], loaded)).toBe(true)        // one more arrived meanwhile
    expect(searchWasIgnored([{ id: 'a' }], loaded)).toBe(false)                                   // it narrowed
    expect(searchWasIgnored([], loaded)).toBe(false)                                              // it found nothing
    expect(searchWasIgnored([{ id: 'a', new_from_member: false }, { id: 'b', new_from_member: true }], loaded)).toBe(false)   // a server that reads q: every row matched
    expect(searchWasIgnored(null, loaded)).toBe(false)
    expect(searchWasIgnored([{ id: 'a' }], [])).toBe(false)
  })

  describe('the Kind filter', () => {
    beforeEach(() => {
      tickets = [
        { id: 'k1', subject: 'It is broken', kind: 'problem', category: 'bug', status: 'in_progress', updated_at: hoursAgo(1), waiting_since: null, message_count: 2 },
        { id: 'k2', subject: 'Add a thing', kind: 'idea', category: 'feature', status: 'in_progress', updated_at: hoursAgo(2), waiting_since: null, message_count: 2 },
        { id: 'k3', subject: 'How do I', kind: 'question', category: 'question', status: 'in_progress', updated_at: hoursAgo(3), waiting_since: null, message_count: 2 },
        { id: 'k4', subject: 'Hello there', kind: 'message', category: 'account', status: 'in_progress', updated_at: hoursAgo(4), waiting_since: null, message_count: 2 },
        { id: 'k5', subject: 'Old idea', category: 'feature', status: 'in_progress', updated_at: hoursAgo(5), waiting_since: null, message_count: 2 },   // from before kinds
        { id: 'k6', subject: 'Old note', category: 'general', status: 'in_progress', updated_at: hoursAgo(6), waiting_since: null, message_count: 2 },
      ]
    })
    const pick = (value) => fireEvent.change(screen.getByLabelText('Kind'), { target: { value } })
    const ids = () => screen.queryAllByRole('button', { name: /^Open: / }).map(b => b.dataset.ticket)

    it('is a plain select in the filter row: All kinds, Problem, Idea, Question, Message', async () => {
      renderInbox()
      await screen.findByRole('button', { name: 'Open: It is broken' })
      const select = screen.getByLabelText('Kind')
      expect(select.tagName).toBe('SELECT')
      expect([...select.options].map(o => o.textContent)).toEqual(['All kinds', 'Problem', 'Idea', 'Question', 'Message'])
      expect(select.value).toBe('all')
      expect(select.closest('[class*="toolbar"]')).toBe(screen.getByRole('tablist', { name: 'Show' }).parentElement)
      expect(ids()).toHaveLength(6)
    })

    it('narrows the list; a row from before kinds reads its category', async () => {
      renderInbox()
      await screen.findByRole('button', { name: 'Open: It is broken' })
      pick('problem')
      expect(ids()).toEqual(['k1'])
      pick('idea')
      expect(ids()).toEqual(['k2', 'k5'])
      pick('question')
      expect(ids()).toEqual(['k3'])
      pick('message')
      expect(ids()).toEqual(['k4', 'k6'])
      pick('all')
      expect(ids()).toHaveLength(6)
    })

    it('works with a tab and with the search', async () => {
      renderInbox()
      await screen.findByRole('button', { name: 'Open: It is broken' })
      pick('idea')
      type('old')
      expect(ids()).toEqual(['k5'])
      // No closed idea says "old": the one that does is brought from the other tabs, with the line that says so, and
      // the Kind he chose still holds ("Old note" is not an idea).
      tab('Closed')
      expect(ids()).toEqual(['k5'])
      expect(document.querySelector('[data-search-widened]').textContent)
        .toBe('Nothing under “Closed” matches. These are from every conversation.')
      type('nothing says this')
      expect(await screen.findByText('No conversation matches that search.')).toBeInTheDocument()   // once the search has answered
      expect(ids()).toEqual([])
    })

    it('with a kind chosen, an empty Waiting tab does not claim nobody is waiting', async () => {
      tickets = [...tickets, { id: 'w1', subject: 'Waiting problem', kind: 'problem', status: 'open', updated_at: hoursAgo(1), waiting_since: hoursAgo(1), message_count: 1 }]
      renderInbox()
      await screen.findByRole('button', { name: 'Open: Waiting problem' })
      pick('idea')
      expect(ids()).toEqual([])
      expect(screen.getByText('No conversations here.')).toBeInTheDocument()
      expect(screen.queryByText(/Nobody is waiting on us\. Nice/)).toBeNull()
    })

    it('kindOf', () => {
      expect(kindOf({ kind: 'problem' })).toBe('problem')
      expect(kindOf({ kind: 'idea', category: 'bug' })).toBe('idea')             // the kind is the server's word
      expect(kindOf({ kind: 'question' })).toBe('question')
      expect(kindOf({ kind: 'message', category: 'bug' })).toBe('message')
      expect(kindOf({ category: 'bug' })).toBe('problem')
      expect(kindOf({ category: 'feature' })).toBe('idea')
      expect(kindOf({ category: 'question' })).toBe('question')
      expect(kindOf({ category: 'account' })).toBe('message')
      expect(kindOf({ kind: 'something new', category: 'other' })).toBe('message')
      expect(kindOf({})).toBe('message')
      expect(kindOf(null)).toBe('message')
    })
  })

  describe('urgent ones lead the waiting list', () => {
    const waiting = (id, hours, patch = {}) => ({ id, subject: 'Row ' + id, status: 'open', updated_at: hoursAgo(hours), waiting_since: hoursAgo(hours), message_count: 1, ...patch })

    it('isUrgent: the member\'s mark on the subject, or the team\'s priority', () => {
      expect(isUrgent({ subject: '[URGENT] Cannot sign in' })).toBe(true)
      expect(isUrgent({ subject: '[urgent] cannot sign in' })).toBe(true)
      expect(isUrgent({ subject: 'Cannot sign in', priority: 'urgent' })).toBe(true)
      expect(isUrgent({ subject: 'Not [URGENT] at the start', priority: 'high' })).toBe(false)
      expect(isUrgent({ subject: 'Plain' })).toBe(false)
      expect(isUrgent(null)).toBe(false)
    })

    it('sortForInbox: among those waiting, urgent first, each group by the longest wait; the rest as before', () => {
      const rows = [
        waiting('long', 40),
        waiting('urgent-short', 1, { priority: 'urgent' }),
        waiting('urgent-long', 5, { subject: '[URGENT] Row' }),
        waiting('mid', 10),
        { id: 'answered-urgent', subject: 'x', status: 'in_progress', priority: 'urgent', updated_at: hoursAgo(0.5), waiting_since: null },
        { id: 'answered', subject: 'y', status: 'in_progress', updated_at: hoursAgo(0.2), waiting_since: null },
      ]
      expect(sortForInbox(rows).map(t => t.id)).toEqual(['urgent-long', 'urgent-short', 'long', 'mid', 'answered', 'answered-urgent'])
    })

    it('on screen, and the lead line still names the longest wait', async () => {
      tickets = [waiting('long', 30), waiting('urgent', 2, { priority: 'urgent' })]
      renderInbox({ stats: null })
      await screen.findByRole('button', { name: 'Open: Row long' })
      expect(screen.queryAllByRole('button', { name: /^Open: / }).map(b => b.dataset.ticket)).toEqual(['urgent', 'long'])
      expect(screen.getByTestId('inbox-waiting').textContent).toBe('2 waiting on us, oldest 30h')
    })
  })
})

// ── 5 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe('4b. a search looks past the open tab', () => {
  const closedRow = { id: 'd', subject: 'Waiting was long', status: 'resolved', updated_at: hoursAgo(50), waiting_since: null, message_count: 4, email: 'd@local.dev' }

  it('shows what matches under the other tabs when nothing under this one does, and says so', async () => {
    renderInbox()
    await screen.findByRole('button', { name: /^Open: Waiting longest/ })       // the first load opened "Waiting on us"
    type('Answered')                                                            // ... and "Answered" is not waiting
    await waitFor(() => expect(rowNames()).toEqual([expect.stringMatching(/^Open: Answered/)]))
    expect(document.querySelector('[data-search-widened]').textContent)
      .toBe('Nothing under “Waiting on us” matches. These are from every conversation.')
    expect(document.querySelector('[data-search-widened]').getAttribute('role')).toBe('status')
    expect(document.querySelector('[data-search-elsewhere]')).toBeNull()
    expect(screen.getByRole('tab', { name: /^Waiting on us/ }).getAttribute('aria-selected')).toBe('true')   // the tab is his
  })

  it('keeps to the open tab while it has matches, counts the rest, and "Show all" opens them', async () => {
    tickets.push(closedRow)
    renderInbox()
    await screen.findByRole('button', { name: /^Open: Waiting longest/ })
    type('waiting')
    await waitFor(() => expect(rowNames()).toHaveLength(2))
    expect(document.querySelector('[data-search-widened]')).toBeNull()
    const more = document.querySelector('[data-search-elsewhere]')
    expect(more.textContent).toBe('1 more under other tabs. Show all')
    fireEvent.click(within(more).getByRole('button', { name: 'Show all' }))
    await waitFor(() => expect(rowNames()).toHaveLength(3))
    expect(screen.getByRole('tab', { name: 'All' }).getAttribute('aria-selected')).toBe('true')
    expect(document.querySelector('[data-search-elsewhere]')).toBeNull()
  })

  it('says nothing of other tabs with no search, and the Kind he chose still narrows what is brought', async () => {
    tickets.push({ ...closedRow, kind: 'idea' })
    renderInbox()
    await screen.findByRole('button', { name: /^Open: Waiting longest/ })
    expect(document.querySelector('[data-search-widened], [data-search-elsewhere]')).toBeNull()
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'problem' } })
    type('was long')                                                            // only the idea has these words
    await waitFor(() => expect(screen.getByText('No conversation matches that search.')).toBeInTheDocument())
    expect(rowNames()).toEqual([])
    expect(document.querySelector('[data-search-widened]')).toBeNull()
  })

  it('a search that matches nothing anywhere says so in its own words', async () => {
    renderInbox()
    await screen.findByRole('button', { name: /^Open: Waiting longest/ })
    type('zebra')
    expect(await screen.findByText('No conversation matches that search.')).toBeInTheDocument()
    expect(screen.queryByText('No conversations here.')).toBeNull()
  })
})

describe('5. one way to close', () => {
  it('the Status box of an open conversation offers Open and In progress, never Closed, and says where closing is', async () => {
    const d = await openOne()
    expect([...within(d).getByLabelText('Status').options].map(o => o.textContent)).toEqual(['Open', 'In progress'])
    expect(d.querySelector('[data-close-how]').textContent).toBe('To close it, use “Close as” under the reply box.')
    expect(within(d).getByLabelText('Close as')).toBeInTheDocument()
  })

  it('it still moves a conversation to In progress', async () => {
    const d = await openOne()
    fireEvent.change(within(d).getByLabelText('Status'), { target: { value: 'in_progress' } })
    await waitFor(() => expect(posts).toEqual([{ url: '/api/auth/admin/tickets/t1/status', body: { status: 'in_progress', priority: 'normal' } }]))
  })

  it('a value of Closed forced into it (an old page, a script) closes nothing', async () => {
    const d = await openOne()
    const box = within(d).getByLabelText('Status')
    const option = document.createElement('option')
    option.value = 'resolved'
    box.appendChild(option)
    fireEvent.change(box, { target: { value: 'resolved' } })
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(posts).toEqual([])
  })

  it('a closed conversation reads Closed there, and choosing Open reopens it', async () => {
    threads = { t1: threadOf({ ticket: { status: 'resolved', resolved_by: 'admin', outcome: 'answered' } }) }
    const d = await openOne({ status: 'resolved', outcome: 'answered' })
    const box = within(d).getByLabelText('Status')
    expect(box.value).toBe('resolved')
    expect([...box.options].map(o => o.textContent)).toEqual(['Open', 'In progress', 'Closed'])
    expect(d.querySelector('[data-close-how]')).toBeNull()
    fireEvent.change(box, { target: { value: 'open' } })
    await waitFor(() => expect(posts).toEqual([{ url: '/api/auth/admin/tickets/t1/status', body: { status: 'open', priority: 'normal' } }]))
  })
})

// ── 6 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe('6. plain words', () => {
  const HANDOFF_NO_TAP = { send: false, take_back: false, tell: false, mark_told: false, close_self: false }
  const steps = (stamps = {}) => [
    { key: 'queued', label: 'Sent to developers', at: stamps.queued || null },
    { key: 'picked', label: 'Picked up', at: stamps.picked || null },
    { key: 'merged', label: 'Fix merged', at: stamps.merged || null },
    { key: 'live', label: 'Fix live', at: stamps.live || null },
    { key: 'told', label: 'Reporter told', at: stamps.told || null },
  ]
  const handoff = (over = {}) => ({
    state: 'none', self: false, round: 0, note: '', pr: null, commit: null, report_open: true, steps: steps(),
    live_how: null, live_why: '', fixed_line: 'Fixed: the chart no longer freezes.', member_words: 'included', note_required: false,
    words_line: 'Their words are included: this member has agreed to AI features.', told_how: null, deletion_line: '', note_gone_line: '', again_line: '',
    can: { ...HANDOFF_NO_TAP, send: true }, ...over,
  })

  it.each([
    [{ median_minutes: 95, sample: 12 }, 'Typical first reply, 12 conversations (30 days)'],
    [{ median_minutes: 95, sample: 1 }, 'Typical first reply, 1 conversation (30 days)'],
    [{ median_minutes: null, sample: 0 }, 'Typical first reply (30 days)'],
  ])('the first-reply figure is "Typical first reply": %j', async (first_reply, label) => {
    renderInbox({ stats: { open: 1, in_progress: 1, waiting: 2, first_reply } })
    await screen.findByRole('button', { name: 'Open: Waiting a little' })
    expect(screen.getByText(label)).toBeInTheDocument()
    expect(card().textContent).not.toMatch(/median|\bmsg\b|ticket/i)
  })

  it('a row counts its messages in words, and a problem is called a problem', async () => {
    tickets = [oneRow({ message_count: 1, category: 'bug' }), { ...tickets[0], message_count: 2 }, { id: 'z', subject: 'No count', status: 'open', updated_at: hoursAgo(9), waiting_since: null }]
    renderInbox()
    await screen.findByRole('button', { name: 'Open: Chart froze' })
    expect(within(rowOf('t1')).getByText('1 message')).toBeInTheDocument()
    expect(within(rowOf('t1')).getByText('Problem')).toBeInTheDocument()
    expect(within(rowOf('a')).getByText('2 messages')).toBeInTheDocument()
    expect(rowOf('z').textContent).not.toMatch(/message/)
  })

  it('the drawer\'s two boxes are "Status" and "Priority"', async () => {
    const d = await openOne()
    expect(within(d).getByLabelText('Status')).toBeInTheDocument()
    expect(within(d).getByLabelText('Priority')).toBeInTheDocument()
    expect(within(d).queryByLabelText(/ticket/i)).toBeNull()
    expect(d.textContent).not.toMatch(/ticket/i)
  })

  it('a row with the developers says so in his words', async () => {
    tickets = [oneRow({ handoff_state: 'queued' }), oneRow({ id: 't2', subject: 'Two', handoff_state: 'picked' }), oneRow({ id: 't3', subject: 'Three', handoff_state: 'merged' })]
    renderInbox()
    await screen.findByRole('button', { name: 'Open: Chart froze, With the developers' })
    expect(['t1', 't2', 't3'].map(id => rowOf(id).querySelector('[data-handoff]').textContent))
      .toEqual(['With the developers', 'Developers are on it', 'Fix ready, not live yet'])
    expect(card().textContent).not.toMatch(/Dev:|queued|merged/)
  })

  it('a fix\'s numbers sit folded behind "Fix details", not in the panel', async () => {
    threads = { t1: threadOf({ top: { handoff: handoff({ state: 'live', round: 1, pr: 6301, commit: '4f2a91c8d0', live_how: 'served',
      steps: steps({ queued: '2026-12-24T09:00:00Z', picked: '2026-12-24T09:05:00Z', merged: '2026-12-24T10:00:00Z', live: '2026-12-24T10:30:00Z' }),
      can: { ...HANDOFF_NO_TAP, send: true, tell: true, mark_told: true } }) } }) }
    const d = await openOne({ handoff_state: 'live' })
    const fold = d.querySelector('[data-fix-details]')
    expect(fold.tagName).toBe('DETAILS')
    expect(fold.open).toBe(false)
    expect(fold.querySelector('summary').textContent).toBe('Fix details')
    expect(fold.querySelector('p').textContent).toBe('For the developers: pull request 6301, commit 4f2a91c8d0')
    const panel = within(d).getByRole('region', { name: 'Developers' })
    expect(within(panel).getByText('Fix ready')).toBeInTheDocument()          // the server's step label says "Fix merged"
    expect(panel.textContent).not.toMatch(/merged|queued/i)
    expect(panel.textContent).not.toMatch(/6301|4f2a91c8d0|Pull request|commit/i)
    expect(panel.contains(fold)).toBe(false)
    expect(panel.compareDocumentPosition(fold) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('with no numbers there is no fold', async () => {
    threads = { t1: threadOf({ top: { handoff: handoff({ state: 'queued', round: 1, steps: steps({ queued: '2026-12-24T09:00:00Z' }), can: { ...HANDOFF_NO_TAP, take_back: true } }) } }) }
    const d = await openOne({ handoff_state: 'queued' })
    expect(within(d).getByText('Waiting for the developers to pick it up.')).toBeInTheDocument()
    expect(d.querySelector('[data-fix-details]')).toBeNull()
  })
})

// ── 7 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe('7. times', () => {
  it('a row\'s time is the short word with the exact date and time behind it', async () => {
    tickets = [oneRow({ updated_at: hoursAgo(3) })]
    renderInbox()
    await screen.findByRole('button', { name: 'Open: Chart froze' })
    const time = rowOf('t1').querySelector('time[data-support-time]')
    expect(time.textContent).toBe('3h ago')
    expect(time.getAttribute('title')).toBe(exactTime(tickets[0].updated_at))
    expect(time.getAttribute('title')).toMatch(/\d{4}, \d{1,2}:\d{2}/)
  })

  it('a row with no stamp shows no time at all (never a dash)', async () => {
    tickets = [oneRow({ updated_at: null })]
    renderInbox()
    await screen.findByRole('button', { name: 'Open: Chart froze' })
    expect(rowOf('t1').querySelector('time')).toBeNull()
    expect(rowOf('t1').textContent).not.toMatch(new RegExp('[' + String.fromCharCode(0x2014, 0x2013) + ']'))
  })

  it('a message has the short word beside the name and its exact date and time under it', async () => {
    const d = await openOne()
    const first = within(d).getByText('It froze').closest('li')
    expect(first.querySelector('time[data-support-time]').textContent).toBe('5h ago')
    expect(first.querySelector('[class*="msgWhen"]').textContent).toBe(exactTime(threads.t1.messages[0].created_at))
    expect(within(d).getByRole('list', { name: 'Messages' }).querySelectorAll('[class*="msgWhen"]')).toHaveLength(3)
  })

  it('the member strip says when they joined as a date', async () => {
    threads = { t1: { ...threadOf(), member: { plan: 'pro', plan_status: 'active', joined_at: '2025-03-15 12:00:00', other_tickets: [] } } }
    const d = await openOne()
    expect(within(d).getByText('Joined Mar 15, 2025')).toBeInTheDocument()
    expect(d.textContent).not.toMatch(/mo ago/)
  })
})

// ── 8 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe('8. the keyboard', () => {
  it('Tab stays inside the open drawer, both ways', async () => {
    const d = await openOne()
    fireEvent.change(replyBox(d), { target: { value: 'Words' } })
    const first = closeX(d)
    const last = within(d).getByRole('button', { name: 'Send reply' })
    last.focus()
    expect(fireEvent.keyDown(last, { key: 'Tab' })).toBe(false)
    expect(document.activeElement).toBe(first)
    expect(fireEvent.keyDown(first, { key: 'Tab', shiftKey: true })).toBe(false)
    expect(document.activeElement).toBe(last)
    d.focus()                                                  // where focus sits when the drawer opens
    expect(fireEvent.keyDown(d, { key: 'Tab', shiftKey: true })).toBe(false)
    expect(document.activeElement).toBe(last)
    replyBox(d).focus()                                        // in the middle Tab is the browser's own
    expect(fireEvent.keyDown(replyBox(d), { key: 'Tab' })).toBe(true)
  })

  it('the tabs above the list take Left and Right, and only the chosen one is a Tab stop', async () => {
    renderInbox()
    const chosen = await screen.findByRole('tab', { name: 'Waiting on us (2)', selected: true })
    const tabs = within(screen.getByRole('tablist', { name: 'Show' })).getAllByRole('tab')
    expect(tabs.map(t => t.tabIndex)).toEqual([0, -1, -1, -1, -1, -1])
    chosen.focus()
    fireEvent.keyDown(chosen, { key: 'ArrowRight' })
    expect(screen.getByRole('tab', { name: 'All', selected: true })).toBe(document.activeElement)
    expect(tabs.map(t => t.tabIndex)).toEqual([-1, 0, -1, -1, -1, -1])
    fireEvent.keyDown(document.activeElement, { key: 'ArrowLeft' })
    fireEvent.keyDown(document.activeElement, { key: 'ArrowLeft' })
    expect(screen.getByRole('tab', { name: 'With developers', selected: true })).toBe(document.activeElement)   // round the end
    fireEvent.keyDown(document.activeElement, { key: 'Home' })
    expect(screen.getByRole('tab', { name: 'Waiting on us (2)', selected: true })).toBe(document.activeElement)
  })

  it('the feedback tabs take them too', async () => {
    renderInbox()
    const tabs = within(await screen.findByRole('tablist', { name: 'Show feedback' })).getAllByRole('tab')
    expect(tabs.map(t => t.tabIndex)).toEqual([0, -1])
    tabs[0].focus()
    fireEvent.keyDown(tabs[0], { key: 'ArrowRight' })
    expect(screen.getByRole('tab', { name: 'All feedback', selected: true })).toBe(document.activeElement)
  })

  it('Reply and Internal note take them, and the saved replies are beside the tabs, not among them', async () => {
    const d = await openOne()
    const list = within(d).getByRole('tablist', { name: 'Write' })
    const [reply, note] = within(list).getAllByRole('tab')
    expect([reply.tabIndex, note.tabIndex]).toEqual([0, -1])
    reply.focus()
    fireEvent.keyDown(reply, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(note)
    expect(within(d).getByRole('tab', { name: 'Internal note', selected: true })).toBe(note)
    expect([reply.tabIndex, note.tabIndex]).toEqual([-1, 0])
    expect(within(d).getByLabelText('Internal note')).toBeInTheDocument()
    fireEvent.keyDown(note, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(reply)
    const picker = within(d).getByLabelText('Insert a saved reply')
    expect(list.contains(picker)).toBe(false)
    expect(list.querySelectorAll('select')).toHaveLength(0)
  })

  it('closing puts focus back on the row it was opened from', async () => {
    const d = await openOne()
    await waitFor(() => expect(document.activeElement).toBe(d))
    fireEvent.keyDown(d, { key: 'Escape' })
    await gone()
    expect(document.activeElement).toBe(rowOf('t1'))
  })

  it('opened from somewhere that is not a row (a feedback card), focus goes back to that button', async () => {
    feedback = [{ id: 'f1', user_id: 'u1', email: 'sam@local.dev', message: 'Thank you', kind: 'praise', status: 'replied', ticket_id: 't9', created_at: hoursAgo(30) }]
    threads = { t9: threadOf({ ticket: { id: 't9', subject: 'Thank you' } }) }
    renderInbox()
    await screen.findByRole('button', { name: 'Open: Waiting a little' })
    tab('All feedback')
    const opener = await screen.findByRole('button', { name: 'Open the conversation' })
    opener.focus()
    fireEvent.click(opener)
    const d = await screen.findByRole('dialog', { name: 'Conversation' })
    await waitFor(() => expect(document.activeElement).toBe(d))
    fireEvent.click(closeX(d))
    await gone()
    expect(document.activeElement).toBe(opener)
  })
})

// ── 9 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe('9. they wrote again while he was typing', () => {
  it('every reply names the newest message the drawer showed', async () => {
    const d = await openOne()
    fireEvent.change(replyBox(d), { target: { value: 'Looking into it.' } })
    fireEvent.click(within(d).getByRole('button', { name: 'Send reply' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toEqual({ url: '/api/auth/admin/tickets/t1/reply', body: { message: 'Looking into it.', note: false, resolve: false, seen_message_id: 'm3' } })
  })

  it('a close the server refuses keeps his words, shows their new message, and says so; the next press goes through', async () => {
    const d = await openOne()
    fireEvent.change(replyBox(d), { target: { value: 'All fixed now.' } })
    fireEvent.change(within(d).getByLabelText('Close as'), { target: { value: 'fixed' } })
    replyAnswer = () => {
      // the server: they wrote after m3, so nothing is stored
      threads = { t1: { ...threads.t1, messages: [...threads.t1.messages, { id: 'm4', sender_role: 'user', message: 'Still broken on my phone', created_at: hoursAgo(0) }] } }
      return fail(409, 'member_wrote_again')
    }
    fireEvent.click(within(d).getByRole('button', { name: 'Send and close' }))
    const said = await within(d).findByRole('alert')
    expect(said.textContent).toBe('They wrote again while you were typing. Read their new message, then send.')
    expect(await within(d).findByText('Still broken on my phone')).toBeInTheDocument()
    expect(replyBox(d).value).toBe('All fixed now.')
    expect(within(d).getByLabelText('Close as').value).toBe('fixed')
    expect(JSON.parse(localStorage.getItem(DRAFTS_KEY)).drafts.t1.text).toBe('All fixed now.')
    // he has read it and presses again: this press names their message
    replyAnswer = () => ok({ id: 'm5' })
    fireEvent.click(within(d).getByRole('button', { name: 'Send and close' }))
    await waitFor(() => expect(posts).toHaveLength(2))
    expect(posts[1].body.seen_message_id).toBe('m4')
    await waitFor(() => expect(within(d).queryByRole('alert')).toBeNull())
    await waitFor(() => expect(replyBox(d).value).toBe(''))
  })

  it.each([[409, 'something else'], [500, null]])('another refusal (%i) is a plain failure, words kept', async (status, detail) => {
    replyAnswer = () => fail(status, detail)
    const d = await openOne()
    fireEvent.change(replyBox(d), { target: { value: 'All fixed now.' } })
    fireEvent.click(within(d).getByRole('button', { name: 'Send reply' }))
    expect((await within(d).findByRole('alert')).textContent).toBe('The reply didn’t send. It is still in the box.')
    expect(replyBox(d).value).toBe('All fixed now.')
  })

  it('signed out: it says so, in the words the rest of the Help area uses', async () => {
    replyAnswer = () => fail(401, 'Not authenticated')
    const d = await openOne()
    fireEvent.change(replyBox(d), { target: { value: 'All fixed now.' } })
    fireEvent.click(within(d).getByRole('button', { name: 'Send reply' }))
    expect((await within(d).findByRole('alert')).textContent).toBe(SIGNED_OUT_SEND)
    expect(replyBox(d).value).toBe('All fixed now.')
  })
})

// ── 10 ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe('10. the truth about email', () => {
  const QUIET = 'No email for this one, because they were emailed a few minutes ago. They will see it in the app.'
  const inMinutes = (m) => new Date(Date.now() + m * 60000).toISOString().replace(/\.\d+Z$/, 'Z')

  it('the box no longer promises an email; the line under it says what will happen', async () => {
    const d = await openOne()
    expect(replyBox(d).placeholder).toBe('Write to Sam.')
    expect(emailLine(d)).toBe('They get an email with a link.')
    fireEvent.click(within(d).getByRole('tab', { name: 'Internal note' }))
    expect(within(d).getByLabelText('Internal note').placeholder).toBe('Write a note for the team.')
    expect(emailLine(d)).toBe('Only the team sees this. Nothing is emailed.')
  })

  it('while they were emailed a few minutes ago, it says no email will go, except for a reply that closes it as Fixed', async () => {
    threads = { t1: threadOf({ top: { email_quiet_until: inMinutes(6) } }) }
    const d = await openOne()
    expect(emailLine(d)).toBe(QUIET)
    fireEvent.change(replyBox(d), { target: { value: 'Try it now.' } })
    expect(emailLine(d)).toBe(QUIET)
    fireEvent.change(within(d).getByLabelText('Close as'), { target: { value: 'answered' } })
    expect(emailLine(d)).toBe(QUIET)
    fireEvent.change(within(d).getByLabelText('Close as'), { target: { value: 'fixed' } })
    expect(emailLine(d)).toBe('They get an email with a link.')
  })

  it.each([['in the past', () => inMinutes(-1)], ['null', () => null], ['not a time', () => 'soon']])('a quiet time %s promises the email as before', async (_name, until) => {
    threads = { t1: threadOf({ top: { email_quiet_until: until() } }) }
    const d = await openOne()
    expect(emailLine(d)).toBe('They get an email with a link.')
  })

  it('when the quiet time passes, the line changes by itself', async () => {
    threads = { t1: threadOf({ top: { email_quiet_until: new Date(Date.now() + 1500).toISOString() } }) }
    const d = await openOne()
    expect(emailLine(d)).toBe(QUIET)
    await waitFor(() => expect(emailLine(d)).toBe('They get an email with a link.'), { timeout: 4000 })
  })

  it('closing with no words, and a member with no address, are said too', async () => {
    const d = await openOne()
    fireEvent.change(within(d).getByLabelText('Close as'), { target: { value: 'fixed' } })
    expect(emailLine(d)).toBe('Closing without a reply sends no email.')
    fireEvent.click(closeX(d))
    await gone()
    threads = { t1: threadOf({ ticket: { email: null } }) }
    const again = await openRow()
    await waitFor(() => expect(emailLine(again)).toBe('There is no email address for this member. They will see it in the app.'))
  })

  it('under each of his replies: Emailed, didn’t go, none sent; nothing when the server does not say', async () => {
    threads = { t1: threadOf({ messages: [
      { id: 'm1', sender_role: 'user', message: 'It froze', created_at: hoursAgo(5), email: 'sam@local.dev' },
      { id: 'm2', sender_role: 'note', message: 'Safari only', created_at: hoursAgo(4), display_name: 'Ana', email: 'sent' },
      { id: 'm3', sender_role: 'admin', message: 'Try now', created_at: hoursAgo(3), email: 'sent' },
      { id: 'm4', sender_role: 'admin', message: 'And now', created_at: hoursAgo(2.9), email: 'quiet' },
      { id: 'm5', sender_role: 'admin', message: 'Once more', created_at: hoursAgo(2), email: 'failed' },
      { id: 'm6', sender_role: 'admin', message: 'Older reply', created_at: hoursAgo(1), email: null },
    ] }) }
    const d = await openOne()
    const under = (words) => within(d).getByText(words).closest('li').querySelector('[data-reply-email]')
    expect(under('Try now').textContent).toBe('Emailed')
    expect(under('And now').textContent).toBe('No email was sent for this one.Send the email again')
    expect(under('Once more').textContent).toBe('The email didn’t go.Send the email again')
    expect(under('Older reply')).toBeNull()
    expect(under('It froze')).toBeNull()                       // a member's message carries their address there: never read
    expect(under('Safari only')).toBeNull()                    // a note is never emailed
  })

  it('"Send the email again" posts for that reply, says how it went, and reads the conversation again', async () => {
    threads = { t1: threadOf({ messages: [
      { id: 'm1', sender_role: 'user', message: 'It froze', created_at: hoursAgo(5) },
      { id: 'm3', sender_role: 'admin', message: 'Try now', created_at: hoursAgo(3), email: 'failed' },
    ] }) }
    const d = await openOne()
    const reads = threadReads()
    fireEvent.click(within(d).getByRole('button', { name: 'Send the email again' }))
    await waitFor(() => expect(posts).toEqual([{ url: '/api/auth/admin/tickets/t1/messages/m3/email', body: {} }]))
    expect(await within(d).findByText('Emailed')).toBeInTheDocument()
    expect(within(d).queryByRole('button', { name: 'Send the email again' })).toBeNull()
    await waitFor(() => expect(threadReads()).toBeGreaterThan(reads))
  })

  it('and when it does not go again, it says so and can be pressed again', async () => {
    emailAnswer = () => ok({ email: 'failed' })
    threads = { t1: threadOf({ messages: [
      { id: 'm1', sender_role: 'user', message: 'It froze', created_at: hoursAgo(5) },
      { id: 'm3', sender_role: 'admin', message: 'Try now', created_at: hoursAgo(3), email: 'failed' },
    ] }) }
    const d = await openOne()
    fireEvent.click(within(d).getByRole('button', { name: 'Send the email again' }))
    expect(await within(d).findByText('The email still didn’t go. Try again in a minute.')).toBeInTheDocument()
    expect(within(d).getByRole('button', { name: 'Send the email again' })).toBeInTheDocument()
    expect(within(d).queryByText('Emailed')).toBeNull()
  })

  it('what happened to a reply\'s email arrives a moment after the reply, and shows without reopening', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const d = await openOne()
    expect(d.querySelector('[data-reply-email]')).toBeNull()
    threads = { t1: { ...threads.t1, messages: threads.t1.messages.map(m => (m.id === 'm3' ? { ...m, email: 'sent' } : m)) } }
    await act(async () => { vi.advanceTimersByTime(4000) })
    expect(await within(d).findByText('Emailed')).toBeInTheDocument()
  })
})
