// Pictures on the Support page that arrive without a press of a button (2026-12-26): pasted while typing in the
// message or reply box, or dropped anywhere on the form or the conversation. They get the picker's own checks and
// words. Pasted words stay the box's own. A picture of a kind the server does not store is said, not sent.
// Every name and address is made up.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { SWRConfig } from 'swr'
import Support from './Support'
import { AuthContext } from '../context/AuthContext'
import { __resetNotebookFlags } from './journal-2-0/lib/offline/notebookFlags'
import {
  SUPPORT_DRAFTS_STORE_NAME, formDraft, keepFormDraft, keepReplyDraft, markReplySending, replyDraft, replySending,
} from './support/supportDrafts'

const U1 = { id: 'u1', email: 'm@local.dev' }
const U2 = { id: 'u2', email: 'n@local.dev' }
const SUBJECTS = { t1: 'Chart froze', t2: 'Alerts are late', t3: 'Where is the export' }
const row = (id) => ({
  id, public_no: 1040 + Number(id.slice(1)), kind: 'problem', status: 'open', status_word: 'We replied', subject: SUBJECTS[id],
  category: 'bug', message_count: 2, last_message: 'On it', last_sender: 'admin', unread: 0,
  created_at: '2026-12-20 10:00:00', updated_at: '2026-12-20 11:00:00',
})
let later           // messages the server holds beyond the two below, by conversation
const threadOf = (id) => ({
  ticket: { ...row(id), admin_seen_at: null, rating: null },
  messages: [
    { id: `${id}-m1`, sender_role: 'user', message: 'It happened again', created_at: '2026-12-20 10:00:00' },
    { id: `${id}-m2`, sender_role: 'admin', message: `We are on ${SUBJECTS[id]}`, created_at: '2026-12-20 11:00:00' },
    ...(later[id] || []),
  ],
})

let posts
let postAnswer
let hold            // a POST waits here until letGo()
let letGo

beforeEach(() => {
  __resetNotebookFlags()
  window.localStorage.clear()
  posts = []
  later = {}
  hold = false
  letGo = () => {}
  postAnswer = (u) => (u.endsWith('/messages')
    ? { ok: true, status: 200, json: async () => ({ id: 'sent1' }) }
    : { ok: true, status: 200, json: async () => ({ id: 't3', message_id: 'm1' }) })
  // jsdom has no object URLs; the picker makes one for each picture it shows
  URL.createObjectURL = vi.fn(() => 'blob:picture')
  URL.revokeObjectURL = vi.fn()
  globalThis.fetch = vi.fn(async (url, init) => {
    const u = String(url)
    if (init?.method === 'POST') {
      posts.push({ url: u, body: typeof init.body === 'string' ? JSON.parse(init.body) : null })
      if (hold) await new Promise((resolve) => { letGo = resolve })
      return postAnswer(u)
    }
    if (u === '/api/auth/tickets') return { ok: true, json: async () => ['t1', 't2', 't3'].map(row) }
    const one = /^\/api\/auth\/tickets\/([^/]+)$/.exec(u)
    if (one) return SUBJECTS[one[1]] ? { ok: true, status: 200, json: async () => threadOf(one[1]) } : { ok: false, status: 404, json: async () => ({}) }
    if (/\/attachments$/.test(u)) return { ok: true, json: async () => ({ attachments: [] }) }
    if (/\/recording$/.test(u)) return { ok: true, json: async () => ({ recording: null }) }
    if (u === '/api/auth/support/response-time') return { ok: true, json: async () => ({ median_minutes: null, sample: 0 }) }
    if (u === '/api/auth/faq-votes') return { ok: true, json: async () => ({ votes: [] }) }
    if (u === '/api/support/status') return { ok: true, json: async () => ({ status: 'operational', components: [] }) }
    return { ok: true, json: async () => ({}) }
  })
})
afterEach(() => { __resetNotebookFlags(); vi.restoreAllMocks() })

function Where() {
  const loc = useLocation()
  const navigate = useNavigate()
  return <><output data-testid="where">{loc.pathname + loc.search}</output><button type="button" data-testid="browser-back" onClick={() => navigate(-1)} /></>
}
const tree = (entry, user) => (
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <AuthContext.Provider value={{ user, plan: 'pro', isPaid: true }}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes><Route path="/support" element={<><Support /><Where /></>} /></Routes>
      </MemoryRouter>
    </AuthContext.Provider>
  </SWRConfig>
)
/** Open the page. Opening it again after `unmount()` is a refresh, or the tab closed and the app opened again: nothing
 *  in memory survives, only what is on this device. */
const open = (entry = '/support', user = U1) => render(tree(entry, user))
const where = () => screen.getByTestId('where').textContent
const stored = () => JSON.parse(window.localStorage.getItem(SUPPORT_DRAFTS_STORE_NAME) || 'null')

const replyBox = () => screen.findByLabelText('Your reply')
const typeReply = async (value) => { const box = await replyBox(); fireEvent.change(box, { target: { value } }); return box }
const allReports = async () => { fireEvent.click(screen.getByRole('button', { name: 'All reports' })); await waitFor(() => expect(where()).toBe('/support')) }
const openRow = async (id) => { fireEvent.click((await screen.findByText(SUBJECTS[id])).closest('button')); await waitFor(() => expect(where()).toBe(`/support?t=${id}`)) }
const subjectBox = () => screen.getByLabelText('Subject')
const messageBox = () => screen.getByLabelText('Message')
const topic = () => screen.getByRole('button', { name: /^Topic/ })
const pickTopic = (label) => { fireEvent.click(topic()); fireEvent.click(screen.getByRole('option', { name: new RegExp(`^${label}`) })) }
const writeForm = (subject, message) => {
  fireEvent.change(subjectBox(), { target: { value: subject } })
  fireEvent.change(messageBox(), { target: { value: message } })
}

const png = (name = 'mine.png') => new File(['png'], name, { type: 'image/png' })
const heic = () => new File(['heic'], 'phone.heic', { type: 'image/heic' })
const clip = ({ text = '', files = [] } = {}) => ({
  getData: (kind) => (kind === 'text/plain' ? text : ''),
  items: files.map((f) => ({ kind: 'file', type: f.type, getAsFile: () => f })),
  files,
})
const carried = (files = [png()], types = ['Files']) => ({ types, files, dropEffect: 'none' })
function fire(el, type, extra = {}) {
  const e = new Event(type, { bubbles: true, cancelable: true })
  Object.assign(e, extra)
  act(() => { el.dispatchEvent(e) })
  return e
}
const dropZone = (label) => screen.getByLabelText(label).closest('div')
const REFUSED = 'That kind of picture can’t be attached. Use a PNG, JPEG, WebP or GIF.'

describe('a new message', () => {
  it('a picture pasted while typing in the Message box is attached; pasted words go into the box as before', async () => {
    open('/support?view=new')
    const e = fire(messageBox(), 'paste', { clipboardData: clip({ files: [png('chart.png')] }) })
    expect(e.defaultPrevented).toBe(true)
    expect(await screen.findByText('chart.png')).toBeInTheDocument()
    const words = fire(messageBox(), 'paste', { clipboardData: clip({ text: 'It froze at the open.' }) })
    expect(words.defaultPrevented).toBe(false)
  })

  it('⛔ a file dropped anywhere on the form is attached and never opens in the tab; the drop area lights up while it is over the form', async () => {
    open('/support?view=new')
    const dt = carried([png('one.png')])
    fire(subjectBox(), 'dragenter', { dataTransfer: dt })
    expect(dropZone('Choose pictures for this message').className).toMatch(/attachDropActive/)
    const e = fire(subjectBox(), 'drop', { dataTransfer: dt })
    expect(e.defaultPrevented).toBe(true)
    expect(await screen.findByText('one.png')).toBeInTheDocument()
    expect(dropZone('Choose pictures for this message').className).not.toMatch(/attachDropActive/)
  })

  it('a picture of a kind the server does not store (a phone HEIC) is said in words, and is not attached', async () => {
    open('/support?view=new')
    fire(messageBox(), 'drop', { dataTransfer: carried([heic(), png('fine.png')]) })
    expect(await screen.findByText('fine.png')).toBeInTheDocument()
    expect(screen.queryByText('phone.heic')).toBeNull()
    expect(screen.getByText(REFUSED)).toBeInTheDocument()
  })

  it('the picker itself refuses the same kind (a browser that ignores the picker\'s list)', async () => {
    open('/support?view=new')
    fireEvent.change(screen.getByLabelText('Choose pictures for this message'), { target: { files: [heic()] } })
    expect(await screen.findByText(REFUSED)).toBeInTheDocument()
    expect(screen.queryByText('phone.heic')).toBeNull()
  })

  it('words or a link dragged over the form are left to the page', async () => {
    open('/support?view=new')
    const e = fire(messageBox(), 'drop', { dataTransfer: carried([], ['text/plain']) })
    expect(e.defaultPrevented).toBe(false)
  })
})

describe('a reply', () => {
  it('a picture pasted in the reply box goes with the reply; dropped on the messages, too', async () => {
    open('/support?t=t1')
    const box = await replyBox()
    expect(fire(box, 'paste', { clipboardData: clip({ files: [png('pasted.png')] }) }).defaultPrevented).toBe(true)
    expect(await screen.findByText('pasted.png')).toBeInTheDocument()
    const list = screen.getByRole('list', { name: 'Messages' })
    expect(fire(list, 'drop', { dataTransfer: carried([png('dropped.png')]) }).defaultPrevented).toBe(true)
    expect(await screen.findByText('dropped.png')).toBeInTheDocument()
  })

  it('it listens on the conversation alone: no paste or drag listener is put on the document or the window', async () => {
    const onDoc = vi.spyOn(document, 'addEventListener')
    const onWin = vi.spyOn(window, 'addEventListener')
    open('/support?t=t1')
    await replyBox()
    const kinds = [...onDoc.mock.calls, ...onWin.mock.calls].map(([type]) => type)
    expect(kinds.filter((k) => /^(paste|drop|drag)/.test(k))).toEqual([])
  })
})
