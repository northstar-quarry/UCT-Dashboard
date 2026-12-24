// "Your reports" on /support (Release 2 spec B9): every conversation has a number and one of the SERVER's words for
// where it stands. The server fields (public_no, kind, status_word, status_note) are mocked here as the contract
// gives them (spec B8, D2). Every name and address is made up.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { SWRConfig } from 'swr'
import Support, { closedLine, reportNote } from './Support'
import { AuthContext } from '../context/AuthContext'
import { __resetNotebookFlags } from './journal-2-0/lib/offline/notebookFlags'
import { feedbackMenuMounted, openReport } from '../components/feedbackDoor'
import { collectReportContext } from '../components/help/reportContext'

const { CONTEXT } = vi.hoisted(() => ({
  CONTEXT: {
    v: 1, page: { path: '/support', name: 'Support' }, screen: { w: 390, h: 844, dpr: 3, touch: true },
    build: 'assets/index-4f2a91c8.js', trail: [{ path: '/charts', at: 1766500000 }], failed: [], crash: false,
  },
}))
vi.mock('../components/feedbackDoor', async (orig) => ({
  ...(await orig()), openReport: vi.fn(), feedbackMenuMounted: vi.fn(() => true),
}))
vi.mock('../components/help/reportContext', () => ({ collectReportContext: vi.fn(() => CONTEXT) }))

const row = (over) => ({
  category: 'bug', message_count: 1, last_message: '', last_sender: 'user', unread: 0,
  created_at: '2026-12-20 10:00:00', updated_at: '2026-12-20 11:00:00', ...over,
})
const ROWS = [
  row({ id: 't1', public_no: 1047, kind: 'problem', status: 'open', status_word: 'Sent', subject: 'Alert sound plays twice on my phone' }),
  row({ id: 't2', public_no: 1042, kind: 'problem', status: 'in_progress', status_word: 'We replied', subject: 'Today’s candle is missing',
    last_sender: 'admin', last_message: 'We found it.', unread: 1 }),
  row({ id: 't3', public_no: 1031, kind: 'problem', status: 'resolved', status_word: 'Fixed', subject: 'Screener columns reset after a refresh' }),
  row({ id: 't4', public_no: 1029, kind: 'idea', status: 'resolved', status_word: 'Planned', status_note: 'It is on the list for January.', subject: 'Weekly RS line' }),
  row({ id: 't5', public_no: 1020, kind: 'idea', status: 'resolved', status_word: 'Not planned', status_note: 'It would slow every scan down.', subject: 'Scan every minute' }),
  row({ id: 't6', public_no: 1012, kind: 'question', status: 'resolved', status_word: 'Answered', subject: 'Where is the export' }),
  row({ id: 't7', public_no: 1007, kind: 'message', status: 'open', status_word: 'Seen', category: 'account', subject: 'Card was declined' }),
]

let tickets
let listAnswer
let threads
let posts
let postAnswer

beforeEach(() => {
  __resetNotebookFlags()
  window.localStorage.clear()
  tickets = ROWS
  listAnswer = () => ({ ok: true, json: async () => tickets })
  threads = {}
  posts = []
  postAnswer = () => ({ ok: true, json: async () => ({ id: 'new1', message_id: 'm1', public_no: 1050, kind: 'question' }) })
  feedbackMenuMounted.mockReturnValue(true)
  openReport.mockClear()
  collectReportContext.mockClear()
  globalThis.fetch = vi.fn(async (url, init) => {
    const u = String(url)
    if (init?.method === 'POST') {
      posts.push({ url: u, body: init.body ? JSON.parse(init.body) : null })
      return postAnswer(u)
    }
    if (u === '/api/auth/tickets') return listAnswer()
    const one = /^\/api\/auth\/tickets\/([^/]+)$/.exec(u)
    if (one) {
      return threads[one[1]]
        ? { ok: true, status: 200, json: async () => threads[one[1]] }
        : { ok: false, status: 404, json: async () => ({}) }
    }
    if (/\/attachments$/.test(u)) return { ok: true, json: async () => ({ attachments: [] }) }
    if (u === '/api/auth/support/response-time') return { ok: true, json: async () => ({ median_minutes: null, sample: 0 }) }
    if (u === '/api/auth/faq-votes') return { ok: true, json: async () => ({ votes: [] }) }
    if (u === '/api/support/status') return { ok: true, json: async () => ({ status: 'operational', components: [] }) }
    return { ok: true, json: async () => ({}) }
  })
})
afterEach(() => { __resetNotebookFlags(); vi.restoreAllMocks() })

function Where() {
  const loc = useLocation()
  return <output data-testid="where">{loc.pathname + loc.search}</output>
}
function open(entry = '/support', { isPaid = true } = {}) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <AuthContext.Provider value={{ user: { id: 'u1', email: 'm@local.dev' }, plan: isPaid ? 'pro' : 'free', isPaid }}>
        <MemoryRouter initialEntries={[entry]}>
          <Routes><Route path="/support" element={<><Support /><Where /></>} /></Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    </SWRConfig>,
  )
}
const where = () => screen.getByTestId('where').textContent
// The card sits under the answers while the list loads and moves above them once there are reports, so it is read
// AFTER the rows have arrived (`loaded`); `card` alone is for a list that stays empty.
const card = async () => (await screen.findByRole('heading', { level: 2, name: 'Your reports' })).closest('section')
const loaded = async (subject = ROWS[ROWS.length - 1].subject) => { await screen.findByText(subject); return card() }
const rowOf = async (subject) => (await screen.findByText(subject)).closest('button')
const rowSubjects = (c) => within(c).getAllByRole('listitem').map(li => li.querySelector('[class*="ticketSubject"]').textContent)

describe('the card', () => {
  it('is "Your reports", with the line that says every report keeps its number', async () => {
    const c = await (open(), loaded())
    expect(within(c).getByText('Every report keeps its number. We reply here within one business day.')).toBeInTheDocument()
    await rowOf('Card was declined')
    expect(rowSubjects(c)).toHaveLength(ROWS.length)
  })

  it('"Report a problem" opens the report panel over this page, and hands focus back to itself', async () => {
    const c = await (open(), loaded())
    const button = within(c).getByRole('button', { name: 'Report a problem' })
    fireEvent.click(button)
    expect(openReport).toHaveBeenCalledWith({ kind: 'problem', returnTo: button })
    expect(where()).toBe('/support')
  })

  it('with no host to open the panel (outside the app shell) it opens the form instead', async () => {
    feedbackMenuMounted.mockReturnValue(false)
    const c = await (open(), loaded())
    fireEvent.click(within(c).getByRole('button', { name: 'Report a problem' }))
    expect(openReport).not.toHaveBeenCalled()
    expect(where()).toBe('/support?view=new')
  })

  it('"Write to support" stays, and opens the form', async () => {
    await (open(), loaded())
    const doors = screen.getAllByRole('button', { name: 'Write to support' })
    expect(doors).toHaveLength(2)          // the page's own, and the "Talk to us" card's
    fireEvent.click(doors[0])
    expect(where()).toBe('/support?view=new')
    expect(screen.getByRole('heading', { name: 'Write to support' })).toBeInTheDocument()
  })
})

describe('a row', () => {
  it('reads: the noun and number, the server\'s word, then the subject, then when it last moved', async () => {
    open()
    const r = await rowOf('Alert sound plays twice on my phone')
    const [top, subject, time] = r.children
    expect(top.children[0].textContent).toBe('Report 1047')
    expect(top.children[1].textContent).toBe('Sent')
    expect(top.children).toHaveLength(2)
    expect(subject.textContent).toBe('Alert sound plays twice on my phone')
    expect(time.textContent).toMatch(/ago$|^just now$/)
    expect(r.children).toHaveLength(3)
  })

  it.each([
    ['Weekly RS line', 'Idea 1029', 'Planned'],
    ['Where is the export', 'Question 1012', 'Answered'],
    ['Card was declined', 'Message 1007', 'Seen'],
    ['Today’s candle is missing', 'Report 1042', 'We replied'],
  ])('"%s" is %s, %s', async (subject, label, word) => {
    open()
    const top = (await rowOf(subject)).children[0]
    expect(top.children[0].textContent).toBe(label)
    expect(top.children[1].textContent).toBe(word)
  })

  it('the word is the server\'s, never made from the status: a row that carries none shows no chip', async () => {
    tickets = [row({ id: 'old', status: 'in_progress', subject: 'From before numbers' })]
    open()
    const r = await rowOf('From before numbers')
    expect(r.querySelector('[data-status-word]')).toBeNull()
    expect(r.children[0].textContent).toBe('Message')      // no number yet: the noun alone
    expect(r.textContent).not.toMatch(/in.progress|open/i)
  })

  it('"New reply" marks the one row with a reply not yet read', async () => {
    const c = await (open(), loaded())
    await rowOf('Card was declined')
    const tagged = within(c).getAllByRole('listitem').filter(li => within(li).queryByText('New reply'))
    expect(tagged).toHaveLength(1)
    expect(tagged[0].textContent).toContain('Report 1042')
    expect(within(c).getByText('1 new reply')).toBeInTheDocument()
  })

  it('green is for Fixed alone', async () => {
    const c = await (open(), loaded())
    await rowOf('Card was declined')
    const green = [...c.querySelectorAll('[data-status-word]')].filter(el => /badgeDone/.test(el.className))
    expect(green.map(el => el.textContent)).toEqual(['Fixed'])
  })

  it('a Fixed row adds "Tell us if it is still wrong."', async () => {
    open()
    const r = await rowOf('Screener columns reset after a refresh')
    expect(r.children).toHaveLength(4)
    expect(r.children[2].textContent).toBe('Tell us if it is still wrong.')
  })

  it('Planned and Not planned rows add the line we sent with them', async () => {
    open()
    expect((await rowOf('Weekly RS line')).children[2].textContent).toBe('It is on the list for January.')
    expect((await rowOf('Scan every minute')).children[2].textContent).toBe('It would slow every scan down.')
  })

  it('reportNote: every other word adds nothing, and a missing note adds no empty line', () => {
    for (const word of ['Sent', 'Seen', 'Looking into it', 'We replied', 'Answered']) {
      expect(reportNote({ status_word: word, status_note: 'ignored' })).toBe('')
    }
    expect(reportNote({ status_word: 'Planned', status_note: null })).toBe('')
    expect(reportNote({ status_word: 'Fixed', status_note: null })).toBe('Tell us if it is still wrong.')
  })

  it('opens its conversation', async () => {
    open()
    fireEvent.click(await rowOf('Card was declined'))
    expect(where()).toBe('/support?t=t7')
  })
})

describe('finding one', () => {
  const pick = (name) => {
    fireEvent.click(screen.getByRole('button', { name: /^Show reports: / }))
    fireEvent.click(screen.getByRole('option', { name }))
  }

  it('the filter is All, Open (not closed) and Closed, each with its count', async () => {
    const c = await (open(), loaded())
    await rowOf('Card was declined')
    fireEvent.click(screen.getByRole('button', { name: 'Show reports: All (7)' }))
    expect(screen.getAllByRole('option').map(o => o.textContent.replace('✓', ''))).toEqual(['All (7)', 'Open (3)', 'Closed (4)'])
    fireEvent.click(screen.getByRole('option', { name: 'Open (3)' }))
    expect(rowSubjects(c)).toEqual(['Alert sound plays twice on my phone', 'Today’s candle is missing', 'Card was declined'])
    pick('Closed (4)')
    expect(rowSubjects(c)).toEqual(['Screener columns reset after a refresh', 'Weekly RS line', 'Scan every minute', 'Where is the export'])
  })

  it('the search box is "Search your reports", and finds a report by its number or its words', async () => {
    const c = await (open(), loaded())
    await rowOf('Card was declined')
    const box = within(c).getByRole('searchbox', { name: 'Search your reports' })
    expect(box).toHaveAttribute('placeholder', 'Search your reports')
    fireEvent.change(box, { target: { value: '1042' } })
    expect(rowSubjects(c)).toEqual(['Today’s candle is missing'])
    fireEvent.change(box, { target: { value: 'idea 10' } })
    expect(rowSubjects(c)).toEqual(['Weekly RS line', 'Scan every minute'])
    fireEvent.change(box, { target: { value: 'declined' } })
    expect(rowSubjects(c)).toEqual(['Card was declined'])
    fireEvent.change(box, { target: { value: 'zzqqxx' } })
    expect(within(c).getByText('No reports match.')).toBeInTheDocument()
    expect(within(c).queryAllByRole('listitem')).toEqual([])
  })

  it('three or fewer: no filter and no search box to get in the way', async () => {
    tickets = ROWS.slice(0, 3)
    const c = await (open(), loaded('Alert sound plays twice on my phone'))
    expect(within(c).queryByRole('searchbox')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Show reports/ })).toBeNull()
  })
})

describe('nothing to show', () => {
  it('none yet: "Nothing reported yet."', async () => {
    tickets = []
    const c = await (open(), card())
    expect(await within(c).findByText('Nothing reported yet.')).toBeInTheDocument()
    expect(within(c).getByRole('button', { name: 'Report a problem' })).toBeInTheDocument()
  })

  it('while it loads the list says so to a screen reader', async () => {
    let finish
    listAnswer = () => new Promise((resolve) => { finish = () => resolve({ ok: true, json: async () => [] }) })
    const c = await (open(), card())
    expect(within(c).getByRole('list', { name: 'Loading your reports' })).toHaveAttribute('aria-busy', 'true')
    finish()
    expect(await within(c).findByText('Nothing reported yet.')).toBeInTheDocument()
  })

  it('a list that did not load says so, and can be tried again', async () => {
    listAnswer = () => ({ ok: false, status: 500, json: async () => ({}) })
    const c = await (open(), card())
    expect(await within(c).findByText(/We couldn’t load your reports\./)).toBeInTheDocument()
    listAnswer = () => ({ ok: true, json: async () => ROWS })
    fireEvent.click(within(c).getByRole('button', { name: 'Try again' }))
    expect(rowSubjects(await loaded())).toHaveLength(ROWS.length)
  })
})

describe('one conversation', () => {
  const thread = (over = {}) => ({
    ticket: { id: 't2', public_no: 1042, kind: 'problem', subject: 'Today’s candle is missing', status: 'in_progress', status_word: 'We replied',
      category: 'bug', created_at: '2026-12-20 10:00:00', updated_at: '2026-12-20 11:00:00', admin_seen_at: null, rating: null, ...over },
    messages: [
      { id: 'm1', sender_role: 'user', message: 'No bar for today.', created_at: '2026-12-20 10:00:00' },
      { id: 'm2', sender_role: 'admin', message: 'We found it.', created_at: '2026-12-20 11:00:00' },
    ],
  })

  it('leads with its number and the server\'s word; the way back is "All reports"', async () => {
    threads = { t2: thread() }
    open('/support?t=t2')
    const subject = await screen.findByRole('heading', { level: 2, name: 'Today’s candle is missing' })
    const lead = subject.previousElementSibling
    expect(lead.children[0].textContent).toBe('Report 1042')
    expect(lead.children[1].textContent).toBe('We replied')
    expect(screen.queryByRole('list', { name: 'Where this conversation is' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'All reports' }))
    expect(where()).toBe('/support')
  })

  it('a report is named by its kind; a message from the form keeps its topic', async () => {
    threads = { t2: thread(), t7: thread({ id: 't7', public_no: 1007, kind: 'message', category: 'account', subject: 'Card was declined' }) }
    const first = open('/support?t=t2')
    const meta = (await screen.findByRole('heading', { level: 2, name: 'Today’s candle is missing' })).nextElementSibling
    expect(meta.textContent).toMatch(/^Opened /)
    first.unmount()
    open('/support?t=t7')
    const meta7 = (await screen.findByRole('heading', { level: 2, name: 'Card was declined' })).nextElementSibling
    expect(meta7.textContent).toMatch(/^Account or billing·Opened /)
  })

  it('one that is not theirs: "We couldn’t find that report."', async () => {
    open('/support?t=nope')
    expect(await screen.findByText('We couldn’t find that report. It may belong to another account.')).toBeInTheDocument()
  })

  it.each([
    [{ resolved_by: 'member', status_word: 'Answered' }, 'You marked this solved. Still stuck? Reopen it, or just reply.'],
    [{ resolved_by: 'admin', status_word: 'Fixed' }, 'We marked this fixed. Tell us if it is still wrong: reopen it, or just reply.'],
    [{ resolved_by: 'admin', status_word: 'Planned' }, 'We marked this planned. Something to add? Reopen it, or just reply.'],
    [{ resolved_by: 'admin', status_word: 'Not planned' }, 'We marked this not planned. Something to add? Reopen it, or just reply.'],
    [{ resolved_by: 'admin', status_word: 'Answered' }, 'We closed this. Still stuck? Reopen it, or just reply.'],
    [{ resolved_by: 'admin' }, 'We closed this. Still stuck? Reopen it, or just reply.'],
  ])('closed (%j) says: %s', async (over, line) => {
    expect(closedLine({ status: 'resolved', ...over })).toBe(line)
    threads = { t2: thread({ status: 'resolved', ...over }) }
    open('/support?t=t2')
    expect(await screen.findByText(line)).toBeInTheDocument()
  })

  it('Reopen with an empty box sends "I would like to reopen this."', async () => {
    threads = { t2: thread({ status: 'resolved', resolved_by: 'admin', status_word: 'Fixed' }) }
    open('/support?t=t2')
    fireEvent.click(await screen.findByRole('button', { name: 'Reopen' }))
    await waitFor(() => expect(posts[0]).toEqual({ url: '/api/auth/tickets/t2/messages', body: { message: 'I would like to reopen this.' } }))
  })
})

describe('the form', () => {
  const TOKEN = /^[A-Za-z0-9_-]{16,64}$/
  async function fill(subject = 'Chart froze', message = 'It froze at the open.') {
    fireEvent.change(await screen.findByLabelText('Subject'), { target: { value: subject } })
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: message } })
  }
  const send = () => fireEvent.click(screen.getByRole('button', { name: 'Send to support' }))

  it('sends the words exactly as typed, with the context and a token beside them: no fenced block', async () => {
    open('/support?view=new')
    await fill()
    send()
    await waitFor(() => expect(posts).toHaveLength(1))
    const { url, body } = posts[0]
    expect(url).toBe('/api/auth/tickets')
    expect(Object.keys(body).sort()).toEqual(['category', 'context', 'message', 'subject', 'token'])
    expect(body.message).toBe('It froze at the open.')
    expect(JSON.stringify(body)).not.toMatch(/```|diagnostics|m@local\.dev|http/)
    expect(body.context).toEqual(CONTEXT)
    expect(collectReportContext).toHaveBeenCalledTimes(1)
    expect(body.token).toMatch(TOKEN)
    await waitFor(() => expect(where()).toBe('/support?t=new1'))
  })

  it('with "Include diagnostic info" off, no context is collected or sent', async () => {
    open('/support?view=new')
    await fill()
    fireEvent.click(screen.getByRole('checkbox', { name: /Include diagnostic info/ }))
    send()
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(Object.keys(posts[0].body).sort()).toEqual(['category', 'message', 'subject', 'token'])
    expect(collectReportContext).not.toHaveBeenCalled()
  })

  it('a send that failed is retried with the SAME token; the next message gets a new one', async () => {
    postAnswer = () => { throw new TypeError('Failed to fetch') }
    open('/support?view=new')
    await fill()
    send()
    expect(await screen.findByText(/Check your connection and try again/)).toBeInTheDocument()
    postAnswer = () => ({ ok: true, json: async () => ({}) })     // sent; no id, so the page stays on the list
    send()
    await waitFor(() => expect(posts).toHaveLength(2))
    expect(posts[0].body.token).toMatch(TOKEN)
    expect(posts[1].body.token).toBe(posts[0].body.token)
    await waitFor(() => expect(where()).toBe('/support'))
    fireEvent.click(screen.getAllByRole('button', { name: 'Write to support' })[0])
    await fill('Another one', 'Something else.')
    send()
    await waitFor(() => expect(posts).toHaveLength(3))
    expect(posts[2].body.token).toMatch(TOKEN)
    expect(posts[2].body.token).not.toBe(posts[0].body.token)
  })

  it('a context that cannot be collected never stops a send', async () => {
    collectReportContext.mockImplementationOnce(() => { throw new Error('no window') })
    open('/support?view=new')
    await fill()
    send()
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0].body.message).toBe('It froze at the open.')
    expect('context' in posts[0].body).toBe(false)
  })

  it('names its controls in the page\'s words', async () => {
    open('/support?view=new')
    expect(await screen.findByRole('button', { name: 'All reports' })).toBeInTheDocument()
    expect(screen.getByLabelText('Choose screenshots for this message')).toBeInTheDocument()
  })
})
