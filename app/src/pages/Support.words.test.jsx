// A member never reads "ticket", "resolved" or "in progress" on /support (Release 2 spec B8, B9; coordinator ruling 5).
// The routes, the data and the code keep their old names; the words on screen, in a control's name and in an FAQ
// answer do not. Three reads, so a word cannot hide in a state this file never renders:
//   1. what each view renders (the list in every state, one conversation in every state, the form);
//   2. every FAQ's question and answer, rendered from its source (gated ones included);
//   3. every string in Support.jsx's source that is not on the short list of code values below.
// Every name and address is made up.
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { Parser } from 'acorn'
import jsx from 'acorn-jsx'
import Support, { FAQS } from './Support'
import { AuthContext } from '../context/AuthContext'
import { __resetNotebookFlags, latchNotebookFlags } from './journal-2-0/lib/offline/notebookFlags'
import { SEND_FAILED } from '../components/help/reportCopy'

vi.mock('../components/help/reportContext', () => ({ collectReportContext: vi.fn(() => ({ v: 1, page: { path: '/support', name: 'Support' } })) }))

const FORBIDDEN = /ticket|resolved|in progress/i
const SPOKEN = ['aria-label', 'aria-description', 'placeholder', 'title', 'alt']

/** Everything a member can read or hear under `root`: its text, and the names, hints and placeholders of its controls. */
function readable(root = document.body) {
  const out = [root.textContent || '']
  for (const el of root.querySelectorAll('*')) {
    for (const attr of SPOKEN) {
      const v = el.getAttribute(attr)
      if (v) out.push(v)
    }
  }
  return out
}
const offending = (root) => readable(root).filter(s => FORBIDDEN.test(s)).map(s => s.match(new RegExp(`.{0,40}(${FORBIDDEN.source}).{0,40}`, 'i'))[0])

const row = (over) => ({
  category: 'bug', message_count: 2, last_message: 'We are looking at it', last_sender: 'admin', unread: 0,
  created_at: '2026-12-20 10:00:00', updated_at: '2026-12-20 11:00:00', ...over,
})
// one row for each of the server's words, every status and every kind
const ROWS = [
  row({ id: 'a', public_no: 1001, kind: 'problem', status: 'open', status_word: 'Sent', subject: 'Chart froze', last_sender: 'user' }),
  row({ id: 'b', public_no: 1002, kind: 'problem', status: 'open', status_word: 'Seen', subject: 'Alert rang twice', last_sender: 'user' }),
  row({ id: 'c', public_no: 1003, kind: 'question', status: 'in_progress', status_word: 'Looking into it', subject: 'Where is the export' }),
  row({ id: 'd', public_no: 1004, kind: 'problem', status: 'in_progress', status_word: 'We replied', subject: 'Candle missing', unread: 1 }),
  row({ id: 'e', public_no: 1005, kind: 'message', status: 'resolved', status_word: 'Answered', subject: 'Card was declined', category: 'account' }),
  row({ id: 'f', public_no: 1006, kind: 'problem', status: 'resolved', status_word: 'Fixed', subject: 'Columns reset' }),
  row({ id: 'g', public_no: 1007, kind: 'idea', status: 'resolved', status_word: 'Planned', status_note: 'On the list for January.', subject: 'Weekly RS line' }),
  row({ id: 'h', public_no: 1008, kind: 'idea', status: 'resolved', status_word: 'Not planned', status_note: 'It would slow every scan.', subject: 'Scan every minute' }),
  row({ id: 'i', status: 'in_progress', subject: '[URGENT] From before numbers' }),
]

let tickets
let listAnswer
let thread
let threadStatus
let postAnswer

beforeEach(() => {
  __resetNotebookFlags()
  window.localStorage.clear()
  tickets = ROWS
  listAnswer = () => ({ ok: true, json: async () => tickets })
  thread = null
  threadStatus = 200
  postAnswer = () => ({ ok: true, json: async () => ({ id: 'a', message_id: 'm9' }) })
  globalThis.fetch = vi.fn(async (url, init) => {
    const u = String(url)
    if (init?.method === 'POST') return postAnswer(u)
    if (u === '/api/auth/tickets') return listAnswer()
    if (/^\/api\/auth\/tickets\/[^/]+$/.test(u)) {
      return thread && threadStatus === 200
        ? { ok: true, status: 200, json: async () => thread }
        : { ok: false, status: threadStatus === 200 ? 404 : threadStatus, json: async () => ({}) }
    }
    if (/\/attachments$/.test(u)) return { ok: true, json: async () => ({ attachments: [] }) }
    if (u === '/api/auth/support/response-time') return { ok: true, json: async () => ({ median_minutes: 125, sample: 12 }) }
    if (u === '/api/auth/faq-votes') return { ok: true, json: async () => ({ votes: [] }) }
    if (u === '/api/support/status') return { ok: true, json: async () => ({ status: 'operational', components: [] }) }
    return { ok: true, json: async () => ({}) }
  })
})
afterEach(() => { __resetNotebookFlags(); vi.restoreAllMocks() })

function open(entry = '/support', { isPaid = true } = {}) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <AuthContext.Provider value={{ user: { id: 'u1', email: 'm@local.dev' }, plan: isPaid ? 'pro' : 'free', isPaid }}>
        <MemoryRouter initialEntries={[entry]}>
          <Routes><Route path="/support" element={<Support />} /></Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    </SWRConfig>,
  )
}

describe('the reader itself', () => {
  it('CONTROL: it sees each word, in text and in a control\'s name, whatever the case', () => {
    const { container } = render(
      <div>
        <p>Your Tickets</p>
        <button type="button" aria-label="Mark as RESOLVED">x</button>
        <input placeholder="work in progress" />
        <p>Nothing wrong here: a ticker, a resolve, progress.</p>
      </div>,
    )
    expect(offending(container).map(s => s.match(FORBIDDEN)[0])).toEqual(['Ticket', 'RESOLVED', 'in progress'])
    expect(offending(container.lastElementChild.lastElementChild)).toEqual([])      // a ticker, a resolve, progress
  })
})

describe('the list', () => {
  it('with every kind of row, the filter open and the tours armed', async () => {
    latchNotebookFlags({ notebook_onboarding_enabled: true, notebook_getting_started_enabled: true, j2_share_links_enabled: true, notebook_publish_enabled: true })
    open()
    await screen.findByText('Scan every minute')
    expect(document.querySelectorAll('[data-status-word]')).toHaveLength(8)      // non-vacuity: every word is on screen
    fireEvent.click(screen.getByRole('button', { name: /^Show reports: / }))
    expect(screen.getAllByRole('option')).toHaveLength(3)
    expect(offending()).toEqual([])
    fireEvent.click(screen.getByRole('option', { name: /^Closed/ }))
    expect(offending()).toEqual([])
  })

  it('a search with no match, in the reports and in the answers', async () => {
    open()
    await screen.findByText('Scan every minute')
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search your reports' }), { target: { value: 'zzqqxx' } })
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search help' }), { target: { value: 'zzqqxx' } })
    expect(screen.getByText('No reports match.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'write to support' })).toBeInTheDocument()
    expect(offending()).toEqual([])
  })

  it('every answer, opened in turn', async () => {
    latchNotebookFlags({ notebook_onboarding_enabled: true, notebook_getting_started_enabled: true, j2_share_links_enabled: true, notebook_publish_enabled: true })
    open()
    await screen.findByText('Scan every minute')
    const questions = [...document.querySelectorAll('[id^="answer-"] button[aria-expanded]')]
    expect(questions.length).toBeGreaterThanOrEqual(20)
    for (const q of questions) {
      fireEvent.click(q)
      expect(q).toHaveAttribute('aria-expanded', 'true')
      expect(offending(), q.textContent).toEqual([])
    }
  })

  it('empty, and when it did not load', async () => {
    tickets = []
    const first = open()
    await screen.findByText('Nothing reported yet.')
    expect(offending()).toEqual([])
    first.unmount()
    listAnswer = () => ({ ok: false, status: 500, json: async () => ({}) })
    open()
    await screen.findByText(/We couldn’t load your reports/)
    expect(offending()).toEqual([])
  })

  it('for a member with no plan', async () => {
    open('/support', { isPaid: false })
    await screen.findByText('Scan every minute')
    expect(offending()).toEqual([])
  })
})

describe('one conversation', () => {
  const conversation = (over = {}, messages) => ({
    ticket: { id: 'a', public_no: 1004, kind: 'problem', subject: 'Candle missing', status: 'in_progress', status_word: 'We replied',
      category: 'bug', created_at: '2026-12-20 10:00:00', updated_at: '2026-12-20 11:00:00', admin_seen_at: '2026-12-20 10:30:00', rating: null, ...over },
    messages: messages || [
      { id: 'm1', sender_role: 'user', message: 'No bar for today.', created_at: '2026-12-20 10:00:00' },
      { id: 'm2', sender_role: 'admin', message: 'We found it.', created_at: '2026-12-20 11:00:00' },
    ],
  })

  it('waiting on the member ("Did this answer it?")', async () => {
    thread = conversation()
    open('/support?t=a')
    await screen.findByRole('button', { name: 'Yes, it’s solved' })
    expect(offending()).toEqual([])
  })

  it('waiting on us, seen', async () => {
    thread = conversation({ status: 'open', status_word: 'Seen' }, [{ id: 'm1', sender_role: 'user', message: 'No bar for today.', created_at: '2026-12-20 10:00:00' }])
    open('/support?t=a')
    await screen.findByText('Seen by support')
    expect(offending()).toEqual([])
  })

  it.each([
    [{ resolved_by: 'member', status_word: 'Answered' }],
    [{ resolved_by: 'admin', status_word: 'Answered' }],
    [{ resolved_by: 'admin', status_word: 'Fixed', fix_confirmed: false }],   // asked "Is it fixed for you?"
    [{ resolved_by: 'admin', status_word: 'Fixed', fix_confirmed: true }],    // the member said yes
    [{ resolved_by: 'admin', status_word: 'Fixed' }],                         // an older server: it does not say, so it is not asked
    [{ resolved_by: 'admin', status_word: 'Planned', kind: 'idea' }],
    [{ resolved_by: 'admin', status_word: 'Not planned', kind: 'idea' }],
    [{ resolved_by: 'admin', status_word: 'Answered', kind: 'message', category: 'account', rating: 3 }],
  ])('closed: %j', async (over) => {
    thread = conversation({ status: 'resolved', ...over })
    open('/support?t=a')
    const asked = over.status_word === 'Fixed' && over.fix_confirmed === false
    await screen.findByRole('button', { name: asked ? 'Yes, it’s fixed' : 'Reopen' })
    // the rating card, opened (it waits while "Is it fixed for you?" is still open: one question at a time)
    if (asked) expect(screen.queryByRole('button', { name: 'Not good' })).toBeNull()
    else if (!over.rating) fireEvent.click(screen.getByRole('button', { name: 'Not good' }))
    expect(offending()).toEqual([])
  })

  it('not theirs, and one that did not load', async () => {
    const first = open('/support?t=nope')
    await screen.findByText(/We couldn’t find that\. /)
    expect(offending()).toEqual([])
    first.unmount()
    threadStatus = 500
    thread = conversation()
    open('/support?t=a')
    await screen.findByText(/We couldn’t load this conversation/)
    expect(offending()).toEqual([])
  })

  it('a reply, a "solved" and a reopen the server refuses each say so in the page\'s words', async () => {
    postAnswer = () => { throw new TypeError('Failed to fetch') }
    thread = conversation()
    const first = open('/support?t=a')
    fireEvent.change(await screen.findByLabelText('Your reply'), { target: { value: 'Any news?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    await screen.findByText(/Your reply didn’t send/)
    expect(offending()).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Yes, it’s solved' }))
    await screen.findByText(/We couldn’t mark it solved/)
    expect(offending()).toEqual([])
    first.unmount()
    thread = conversation({ status: 'resolved', resolved_by: 'admin', status_word: 'Answered' })
    const second = open('/support?t=a')
    fireEvent.click(await screen.findByRole('button', { name: 'Reopen' }))
    await screen.findByText(/We couldn’t reopen it/)
    expect(offending()).toEqual([])
    second.unmount()
    // "Is it fixed for you?": a yes and a "Still wrong" the server refuses
    thread = conversation({ status: 'resolved', resolved_by: 'admin', status_word: 'Fixed', fix_confirmed: false })
    open('/support?t=a')
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, it’s fixed' }))
    await screen.findByText(/We couldn’t save that/)
    expect(offending()).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Still wrong' }))
    await screen.findByText(/We couldn’t reopen it/)
    expect(offending()).toEqual([])
  })
})

describe('the form', () => {
  it('empty, with answers suggested, and after a send that failed', async () => {
    postAnswer = () => { throw new TypeError('Failed to fetch') }
    open('/support?view=new')
    expect(offending()).toEqual([])
    fireEvent.change(await screen.findByLabelText('Subject'), { target: { value: 'reset my password' } })
    await screen.findByText('This might already answer it')
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'It does not arrive.' } })
    fireEvent.click(screen.getByRole('button', { name: /^Topic: / }))
    expect(offending()).toEqual([])
    fireEvent.click(screen.getByRole('option', { name: /^Question/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Send to support' }))
    await screen.findByText(SEND_FAILED)
    expect(offending()).toEqual([])
  })

  it('sent: the conversation opens with its confirmation', async () => {
    thread = { ticket: { ...ROWS[0], admin_seen_at: null, rating: null }, messages: [{ id: 'm9', sender_role: 'user', message: 'It froze.', created_at: '2026-12-20 10:00:00' }] }
    open('/support?view=new')
    fireEvent.change(await screen.findByLabelText('Subject'), { target: { value: 'Chart froze' } })
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'It froze.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send to support' }))
    await waitFor(() => expect(screen.getByText(/^Sent\. /)).toBeInTheDocument())
    expect(offending()).toEqual([])
  })
})

describe('the answers, from their source', () => {
  it('no question and no answer says one of the words (gated articles included)', () => {
    expect(FAQS.length).toBeGreaterThanOrEqual(20)
    const bad = []
    for (const f of FAQS) {
      const html = renderToStaticMarkup(<MemoryRouter>{f.a}</MemoryRouter>)
      const text = html.replace(/<[^>]+>/g, ' ')
      expect(text.trim().length, f.id).toBeGreaterThan(10)
      if (FORBIDDEN.test(f.q) || FORBIDDEN.test(text) || FORBIDDEN.test(html.replace(/href="[^"]*"/g, ''))) bad.push(f.id)
    }
    expect(bad).toEqual([])
  })
})

describe('every string in Support.jsx', () => {
  // What the code itself must still call things. Nothing here reaches a member's eyes:
  const CODE_VALUES = [
    (s) => s === 'resolved',              // the stored status the page compares against (closed or not)
    (s) => s.startsWith('/api/'),         // a route
    (s) => s === 'ticket-replies',        // an answer's stable id: its votes and its link are stored under it
  ]
  /** Every string a member could be shown: string literals, template text and JSX text, with what holds each. */
  function strings(source) {
    const ast = Parser.extend(jsx()).parse(source, { ecmaVersion: 'latest', sourceType: 'module' })
    const out = []
    const walk = (node, parent) => {
      if (!node || typeof node.type !== 'string') return
      if (node.type === 'ImportDeclaration') return
      if (node.type === 'Literal' && typeof node.value === 'string') out.push({ text: node.value, parent })
      else if (node.type === 'TemplateElement') out.push({ text: node.value.cooked || '', parent })
      else if (node.type === 'JSXText') out.push({ text: node.value, parent })
      for (const key of Object.keys(node)) {
        const child = node[key]
        if (Array.isArray(child)) child.forEach(c => walk(c, node))
        else if (child && typeof child === 'object') walk(child, node)
      }
    }
    walk(ast, null)
    return out
  }
  // an answer's search words are matched against what a member types and are never shown
  const isSearchWords = (s) => s.parent?.type === 'Property' && s.parent.key?.name === 'keywords'
  const leaks = (source) => strings(source)
    .filter(s => FORBIDDEN.test(s.text) && !isSearchWords(s) && !CODE_VALUES.some(ok => ok(s.text)))
    .map(s => s.text.trim().slice(0, 80))

  it('CONTROL: the reader finds a word in a string, a template and JSX text, and passes the code values', () => {
    const sample = [
      'const a = { keywords: "ticket reply", id: "ticket-replies", label: "All tickets" }',
      'const b = t.status === "resolved" ? fetch(`/api/auth/tickets/${id}/resolve`) : `${n} in progress`',
      'const c = <p title="Resolved by us">Open a ticket</p>',
    ].join('\n')
    expect(leaks(sample)).toEqual(['All tickets', 'in progress', 'Resolved by us', 'Open a ticket'])
  })

  it('says none of the words outside those code values', () => {
    const source = fs.readFileSync(fileURLToPath(import.meta.url).replace(/Support\.words\.test\.jsx$/, 'Support.jsx'), 'utf8')
    expect(strings(source).length).toBeGreaterThan(500)        // non-vacuity: the file was read and parsed
    expect(leaks(source)).toEqual([])
  })
})
