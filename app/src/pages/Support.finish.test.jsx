// The Support page, finished (2026-12-26): a picture opens above the phone's top bar; times are said one way; one
// word, "picture"; a send that finds the member signed out says so and keeps the words; a picture that did not upload
// is kept with Try again and Remove; and the status pill draws whatever list the server sends.
// Every name and address is made up.
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { SWRConfig } from 'swr'
import Support from './Support'
import { AuthContext } from '../context/AuthContext'
import { __resetNotebookFlags } from './journal-2-0/lib/offline/notebookFlags'
import { SIGNED_OUT_SEND } from '../lib/supportWords'
import { formDraft, replyDraft } from './support/supportDrafts'
import {
  PICTURE_DELETE, PICTURE_DELETED, PICTURE_DELETE_ASK, PICTURE_DELETE_FAILED, PICTURE_DELETE_NO, PICTURE_DELETE_YES, PICTURE_DONE,
} from './support/PictureSheet'

const HERE = fileURLToPath(import.meta.url)
const SOURCE = fs.readFileSync(HERE.replace(/Support\.finish\.test\.jsx$/, 'Support.jsx'), 'utf8')
const CSS = fs.readFileSync(HERE.replace(/Support\.finish\.test\.jsx$/, 'Support.module.css'), 'utf8')

const SENT_BLOCK = 'It froze\n\n```diagnostics\nPage: /charts\nScreen: 390 x 844\n```'
const rowOf = (id, subject) => ({
  id, public_no: 1040, kind: 'problem', status: 'in_progress', status_word: 'We replied', subject, category: 'bug',
  message_count: 2, last_message: 'On it', last_sender: 'admin', unread: 0,
  created_at: '2026-12-10 10:00:00', updated_at: '2026-12-10 11:00:00',
})

let threads         // id -> { ticket, messages }
let attachments     // id -> [{ id, message_id, url, filename }]
let posts           // { url, body } (a picture's body is { file: its name })
let failing         // names of pictures the server will not take
let refuse          // { match(u), answer() }: a POST answered some other way
let hold            // a POST whose address ends with this waits for letGo()
let letGo
let status
let deletes         // addresses asked to DELETE
let deleteFails     // the server refuses a delete

beforeEach(() => {
  __resetNotebookFlags()
  window.localStorage.clear()
  posts = []
  deletes = []
  deleteFails = false
  failing = new Set()
  refuse = null
  hold = ''
  letGo = () => {}
  status = { status: 'operational', components: [] }
  threads = {
    t1: {
      ticket: { ...rowOf('t1', 'Chart froze'), admin_seen_at: null, rating: null },
      messages: [
        { id: 'm1', sender_role: 'user', message: SENT_BLOCK, created_at: '2026-12-10 10:00:00' },
        { id: 'm2', sender_role: 'admin', message: 'Looking at it now', created_at: '2026-12-10 11:00:00' },
      ],
    },
    t2: {
      ticket: { ...rowOf('t2', 'Alerts are late'), admin_seen_at: null, rating: null },
      messages: [{ id: 'n1', sender_role: 'user', message: 'A minute late', created_at: '2026-12-11 10:00:00' }],
    },
  }
  attachments = { t1: [{ id: 'a1', message_id: 'm1', url: '/api/auth/tickets/t1/attachments/a1', filename: 'chart.png', width: 800, height: 600 }] }
  URL.createObjectURL = vi.fn((file) => `blob:${file.name}`)
  URL.revokeObjectURL = vi.fn()
  globalThis.fetch = vi.fn(async (url, init) => {
    const u = String(url)
    if (init?.method === 'DELETE') {
      deletes.push(u)
      if (deleteFails) return { ok: false, status: 500, json: async () => ({}) }
      const gone = /attachments\/([^/]+)$/.exec(u)[1]
      for (const id of Object.keys(attachments)) attachments[id] = attachments[id].filter((a) => a.id !== gone)
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }
    if (init?.method === 'POST') {
      const upload = /\/attachments$/.test(u)
      const body = upload ? { file: init.body.get('file').name } : (typeof init.body === 'string' ? JSON.parse(init.body) : null)
      posts.push({ url: u, body })
      if (hold && u.endsWith(hold)) await new Promise((resolve) => { letGo = resolve })
      if (refuse?.match(u)) return refuse.answer()
      if (upload) {
        if (failing.has(body.file)) return { ok: false, status: 500, json: async () => ({}) }
        const [, id, messageId] = /tickets\/([^/]+)\/messages\/([^/]+)\/attachments$/.exec(u)
        attachments[id] = [...(attachments[id] || []), { id: `up-${body.file}`, message_id: messageId, url: `/pictures/${body.file}`, filename: body.file }]
        return { ok: true, status: 200, json: async () => ({ ok: true }) }
      }
      const reply = /tickets\/([^/]+)\/messages$/.exec(u)
      if (reply) {
        const t = threads[reply[1]]
        const id = `r${t.messages.length + 1}`
        t.messages = [...t.messages, { id, sender_role: 'user', message: body.message, created_at: '2026-12-10 12:00:00' }]
        return { ok: true, status: 200, json: async () => ({ id }) }
      }
      if (u === '/api/auth/tickets') {
        threads.new1 = {
          ticket: { ...rowOf('new1', body.subject), status: 'open', status_word: 'Sent', admin_seen_at: null, rating: null },
          messages: [{ id: 'nm1', sender_role: 'user', message: body.message, created_at: '2026-12-12 10:00:00' }],
        }
        return { ok: true, status: 200, json: async () => ({ id: 'new1', message_id: 'nm1' }) }
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }
    if (u === '/api/auth/tickets') return { ok: true, json: async () => Object.values(threads).map((t) => t.ticket) }
    const one = /^\/api\/auth\/tickets\/([^/]+)$/.exec(u)
    if (one) return threads[one[1]] ? { ok: true, status: 200, json: async () => threads[one[1]] } : { ok: false, status: 404, json: async () => ({}) }
    const atts = /^\/api\/auth\/tickets\/([^/]+)\/attachments$/.exec(u)
    if (atts) return { ok: true, json: async () => ({ attachments: attachments[atts[1]] || [] }) }
    if (/\/recording$/.test(u)) return { ok: true, json: async () => ({ recording: null }) }
    if (u === '/api/auth/support/response-time') return { ok: true, json: async () => ({ median_minutes: null, sample: 0 }) }
    if (u === '/api/auth/faq-votes') return { ok: true, json: async () => ({ votes: [] }) }
    if (u === '/api/support/status') return { ok: true, json: async () => status }
    return { ok: true, json: async () => ({}) }
  })
})
afterEach(() => { __resetNotebookFlags(); vi.restoreAllMocks() })

function Where() {
  const loc = useLocation()
  return <output data-testid="where">{loc.pathname + loc.search}</output>
}
function open(entry = '/support?t=t1') {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <AuthContext.Provider value={{ user: { id: 'u1', email: 'm@local.dev' }, plan: 'pro', isPaid: true }}>
        <MemoryRouter initialEntries={[entry]}>
          <Routes><Route path="/support" element={<><Support /><Where /></>} /></Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    </SWRConfig>,
  )
}
const where = () => screen.getByTestId('where').textContent
const page = () => document.querySelector('.uct-sig')
const messagesList = () => screen.getByRole('list', { name: 'Messages' })
const replyBox = () => screen.findByLabelText('Your reply')
const picture = (name) => new File(['x'], name, { type: 'image/png' })
const pickFor = (label, ...names) => fireEvent.change(screen.getByLabelText(label), { target: { files: names.map(picture) } })
const uploads = () => posts.filter((p) => /\/attachments$/.test(p.url))
const sends = () => posts.filter((p) => !/\/attachments$/.test(p.url))
const stuck = () => document.querySelector('[data-stuck-pictures]')

describe('a picture in a conversation, full size', () => {
  const thumb = () => screen.findByRole('button', { name: 'Open picture chart.png' })

  it('its thumbnail is named "Open picture <file>"', async () => {
    open()
    expect(await thumb()).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /screenshot/i })).toBeNull()
  })

  it('⛔ opens in the app\'s sheet, outside the page: on a phone the page\'s fixed top bar cannot sit over its Close', async () => {
    open()
    const button = await thumb()
    button.focus()
    fireEvent.click(button)
    const dialog = screen.getByRole('dialog', { name: 'Picture' })
    expect(within(dialog).getByRole('img', { name: 'chart.png' }).getAttribute('src')).toBe('/api/auth/tickets/t1/attachments/a1')
    expect(page().contains(dialog)).toBe(false)
    expect(dialog.hasAttribute('data-sheet-panel')).toBe(true)
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(button))
  })

  it('Escape closes it and focus comes back to the thumbnail', async () => {
    open()
    const button = await thumb()
    button.focus()
    fireEvent.click(button)
    const dialog = screen.getByRole('dialog', { name: 'Picture' })
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(button))
  })

  it('the old in-page box is gone from the page and its stylesheet', () => {
    expect(SOURCE).not.toMatch(/Lightbox|lightbox/)
    expect(CSS).not.toMatch(/lightbox/i)
    expect(SOURCE).toMatch(/import PictureSheet, \{ PICTURE_DELETED \} from '\.\/support\/PictureSheet'/)
  })
})

// 2026-12-27: a member can take back a picture they sent. The server already had the door (DELETE
// /api/auth/attachments/{id}, the sender only); the page had no way to reach it.
describe('the member deletes a picture they sent', () => {
  const thumb = () => screen.findByRole('button', { name: 'Open picture chart.png' })
  const openSheet = async () => {
    const button = await thumb()
    button.focus()
    fireEvent.click(button)
    return screen.getByRole('dialog', { name: 'Picture' })
  }

  it('their own picture has "Delete picture"; one of ours does not', async () => {
    attachments.t1 = [...attachments.t1, { id: 'a2', message_id: 'm2', url: '/api/auth/tickets/t1/attachments/a2', filename: 'fix.png' }]
    open()
    const mine = await openSheet()
    expect(within(mine).getByRole('button', { name: PICTURE_DELETE })).toBeInTheDocument()
    fireEvent.click(within(mine).getByRole('button', { name: PICTURE_DONE }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Open picture fix.png' }))
    const ours = screen.getByRole('dialog', { name: 'Picture' })
    expect(within(ours).queryByRole('button', { name: PICTURE_DELETE })).toBeNull()
    expect(within(ours).getByRole('button', { name: PICTURE_DONE })).toBeInTheDocument()
  })

  it('⛔ it asks first, with "Keep it" in focus; keeping it deletes nothing and gives the button back', async () => {
    open()
    const dialog = await openSheet()
    fireEvent.click(within(dialog).getByRole('button', { name: PICTURE_DELETE }))
    expect(within(dialog).getByText(PICTURE_DELETE_ASK)).toBeInTheDocument()
    const keep = within(dialog).getByRole('button', { name: PICTURE_DELETE_NO })
    await waitFor(() => expect(document.activeElement).toBe(keep))
    expect(deletes).toEqual([])
    fireEvent.click(keep)
    const again = within(dialog).getByRole('button', { name: PICTURE_DELETE })
    await waitFor(() => expect(document.activeElement).toBe(again))
    expect(within(dialog).queryByText(PICTURE_DELETE_ASK)).toBeNull()
    expect(deletes).toEqual([])
  })

  it('"Delete it" takes it off the server and the page, says so under the message, and focus lands on that message', async () => {
    open()
    const dialog = await openSheet()
    fireEvent.click(within(dialog).getByRole('button', { name: PICTURE_DELETE }))
    fireEvent.click(within(dialog).getByRole('button', { name: PICTURE_DELETE_YES }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(deletes).toEqual(['/api/auth/attachments/a1'])
    expect(screen.queryByRole('button', { name: 'Open picture chart.png' })).toBeNull()
    const message = messagesList().querySelector('[data-message-id="m1"]')
    const said = message.querySelector('[data-picture-deleted]')
    expect(said.textContent).toBe(PICTURE_DELETED)
    expect(said.getAttribute('role')).toBe('status')
    await waitFor(() => expect(document.activeElement).toBe(message))
    // the words of the message are untouched
    expect(within(message).getByText('It froze')).toBeInTheDocument()
  })

  it('a delete the server refuses says so, keeps the picture, and can be tried again', async () => {
    deleteFails = true
    open()
    const dialog = await openSheet()
    fireEvent.click(within(dialog).getByRole('button', { name: PICTURE_DELETE }))
    fireEvent.click(within(dialog).getByRole('button', { name: PICTURE_DELETE_YES }))
    const alert = await within(dialog).findByRole('alert')
    expect(alert.textContent).toBe(PICTURE_DELETE_FAILED)
    expect(screen.getByRole('button', { name: 'Open picture chart.png' })).toBeInTheDocument()
    expect(document.querySelector('[data-picture-deleted]')).toBeNull()
    deleteFails = false
    fireEvent.click(within(dialog).getByRole('button', { name: PICTURE_DELETE_YES }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(deletes).toEqual(['/api/auth/attachments/a1', '/api/auth/attachments/a1'])
  })

  it('one that was already gone (a second tab) reads as deleted, not as a failure', async () => {
    open()
    const dialog = await openSheet()
    attachments.t1 = []
    const real = globalThis.fetch
    globalThis.fetch = vi.fn(async (url, init) => (init?.method === 'DELETE'
      ? { ok: false, status: 404, json: async () => ({}) }
      : real(url, init)))
    fireEvent.click(within(dialog).getByRole('button', { name: PICTURE_DELETE }))
    fireEvent.click(within(dialog).getByRole('button', { name: PICTURE_DELETE_YES }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByRole('button', { name: 'Open picture chart.png' })).toBeNull()
  })
})

describe('times are said one way', () => {
  it('each message carries the app\'s time: a short word, the exact moment as its title', async () => {
    open()
    await screen.findByText('Looking at it now')
    const times = [...messagesList().querySelectorAll('time[data-support-time]')]
    expect(times).toHaveLength(2)
    for (const t of times) {
      expect(t.getAttribute('datetime')).toMatch(/^2026-12-10T1[01]:00:00/)
      expect(t.getAttribute('title')).toMatch(/Dec 10, 2026/)
      expect(t.textContent).not.toMatch(/—|undefined|NaN/)
    }
  })

  it('"Opened" is that same time, after the topic', async () => {
    threads.t1.ticket = { ...threads.t1.ticket, kind: 'message', category: 'account' }
    open()
    await screen.findByText('Looking at it now')
    const opened = [...document.querySelectorAll('time[data-support-time]')].find((t) => /^Opened /.test(t.textContent))
    expect(opened.getAttribute('title')).toMatch(/Dec 10, 2026/)
    expect(opened.parentElement.textContent).toMatch(/^Account or billing·Opened /)
  })

  it('a conversation with no opening time shows its topic alone: no "Opened", no dangling dot, no dash', async () => {
    threads.t1.ticket = { ...threads.t1.ticket, kind: 'message', category: 'account', created_at: null }
    open()
    await screen.findByText('Looking at it now')
    const meta = screen.getByText('Account or billing').parentElement
    expect(meta.textContent).toBe('Account or billing')
  })

  it('the page no longer uses the app-wide "2mo ago" helper', () => {
    expect(SOURCE).not.toMatch(/timeAgo/)
    expect(SOURCE.match(/<SupportTime /g).length).toBe(3)        // a message, a row in the list, "Opened"
  })
})

describe('one word: picture', () => {
  it('what we sent with a message is "What we sent", with a Copy button named for it', async () => {
    open()
    const toggle = await screen.findByRole('button', { name: 'What we sent' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByText('It froze')).toBeInTheDocument()       // the member's words, without the block
    fireEvent.click(toggle)
    expect(screen.getByText(/Page: \/charts/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copy what we sent' }).textContent).toBe('Copy')
    expect(page().textContent).not.toMatch(/diagnostic/i)
  })

  it('the reply box and the form say "Add pictures", and too many says how many fit', async () => {
    open()
    await replyBox()
    const drop = screen.getByRole('button', { name: 'Add pictures: choose, drop or paste images' })
    expect(within(drop).getByText('Add pictures')).toBeInTheDocument()
    pickFor('Choose pictures for this reply', '1.png', '2.png', '3.png', '4.png', '5.png', '6.png')
    expect(await screen.findByText('Up to 5 pictures.')).toBeInTheDocument()
    expect(screen.queryByText('6.png')).toBeNull()
  })

  it('the form names its field "Pictures", and its option "Include page details"', () => {
    open('/support?view=new')
    const fieldNames = [...document.querySelectorAll('[class*="fieldLabel"]')].map((el) => el.textContent.replace(/\s+/g, ' ').trim())
    expect(fieldNames).toContain('Pictures optional')
    expect(screen.getByLabelText('Choose pictures for this message')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: /Include page details/ })).toBeInTheDocument()
    expect(screen.getByText(/^We reply within one business day\. Pictures and a line on what you expected/)).toBeInTheDocument()
  })

  it('a reply that is only a picture goes out as "(picture attached)"', async () => {
    open()
    await replyBox()
    pickFor('Choose pictures for this reply', 'one.png')
    await screen.findByText('one.png')
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    await waitFor(() => expect(sends()).toHaveLength(1))
    expect(sends()[0].body).toEqual({ message: '(picture attached)' })
  })

  it('no view of the page says "screenshot", and neither does its source', async () => {
    const list = open('/support')
    await screen.findByText('Alerts are late')
    expect(page().textContent).not.toMatch(/screenshot/i)
    list.unmount()
    const form = open('/support?view=new')
    expect(page().textContent).not.toMatch(/screenshot/i)
    form.unmount()
    open()
    await screen.findByText('Looking at it now')
    expect(page().textContent).not.toMatch(/screenshot/i)
    expect(SOURCE).not.toMatch(/screenshot/i)
  })
})

describe('sending while signed out', () => {
  const signedOut = (match) => { refuse = { match, answer: () => ({ ok: false, status: 401, json: async () => ({ detail: 'Not authenticated' }) }) } }

  it('⛔ a reply: it says so, keeps the words in the box and on this device, and offers the way back in', async () => {
    signedOut((u) => u.endsWith('/messages'))
    open()
    const box = await replyBox()
    fireEvent.change(box, { target: { value: 'Any news on this?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    const alert = await screen.findByRole('alert')
    expect(SIGNED_OUT_SEND).toBe('You are signed out. Sign in again, then press Send. Your words are kept.')
    expect(alert.textContent).toBe(`${SIGNED_OUT_SEND} Sign in`)
    expect(within(alert).getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/login?next=%2Fsupport%3Ft%3Dt1')
    expect(box.value).toBe('Any news on this?')
    expect(replyDraft('u1', 't1')).toBe('Any news on this?')       // still here after signing in again
    expect(screen.queryByText(/didn’t send/)).toBeNull()
  })

  it('⛔ a new message: the same line, the boxes keep what was written, and the link comes back to the form', async () => {
    signedOut((u) => u === '/api/auth/tickets')
    open('/support?view=new')
    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Chart froze' } })
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'It froze at the open.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send to support' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(`${SIGNED_OUT_SEND} Sign in`)
    expect(within(alert).getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/login?next=%2Fsupport%3Fview%3Dnew')
    expect([screen.getByLabelText('Subject').value, screen.getByLabelText('Message').value]).toEqual(['Chart froze', 'It froze at the open.'])
    expect(formDraft('u1')).toMatchObject({ subject: 'Chart froze', message: 'It froze at the open.' })
    expect(where()).toBe('/support?view=new')
    expect(screen.queryByText(/It didn’t send/)).toBeNull()
  })

  it('the same words go out once the member is signed in again (the send works on the next press)', async () => {
    signedOut((u) => u.endsWith('/messages'))
    open()
    const box = await replyBox()
    fireEvent.change(box, { target: { value: 'Any news on this?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    await screen.findByRole('alert')
    refuse = null
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    await waitFor(() => expect(box.value).toBe(''))
    expect(sends().map((p) => p.body.message)).toEqual(['Any news on this?', 'Any news on this?'])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('CONTROL: any other refusal keeps its own line and offers no sign-in', async () => {
    refuse = { match: (u) => u.endsWith('/messages'), answer: () => ({ ok: false, status: 500, json: async () => ({}) }) }
    open()
    fireEvent.change(await replyBox(), { target: { value: 'Any news on this?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Your reply didn’t send. Try again; it is still in the box.')
    expect(within(alert).queryByRole('link')).toBeNull()
  })
})

describe('a picture that did not upload after its message was sent', () => {
  const sendReplyWith = async (words, ...names) => {
    const box = await replyBox()
    pickFor('Choose pictures for this reply', ...names)
    await screen.findByText(names[0])
    fireEvent.change(box, { target: { value: words } })
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    await waitFor(() => expect(box.value).toBe(''))
    return box
  }

  it('⛔ is kept, by name, with Try again and Remove: the reply itself is sent once and is not an error', async () => {
    failing = new Set(['two.png'])
    open()
    await sendReplyWith('Here are two pictures', 'one.png', 'two.png')
    await waitFor(() => expect(stuck()).not.toBeNull())
    expect(sends().map((p) => p.url)).toEqual(['/api/auth/tickets/t1/messages'])
    expect(uploads().map((p) => [p.url, p.body.file])).toEqual([
      ['/api/auth/tickets/t1/messages/r3/attachments', 'one.png'],
      ['/api/auth/tickets/t1/messages/r3/attachments', 'two.png'],
    ])
    const line = within(stuck()).getByText('One picture didn’t upload.')
    expect(line.getAttribute('role')).toBe('alert')
    expect(within(stuck()).getByText('two.png')).toBeInTheDocument()
    expect(within(stuck()).queryByText('one.png')).toBeNull()        // the one that went up is in the conversation
    expect(within(stuck()).getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(within(stuck()).getByRole('button', { name: 'Remove two.png' })).toBeInTheDocument()
    expect(screen.queryByText(/didn’t send|Try adding/)).toBeNull()
    expect(await screen.findByRole('button', { name: 'Open picture one.png' })).toBeInTheDocument()
  })

  it('⛔ Try again attaches it to the message ALREADY sent: no second message', async () => {
    failing = new Set(['two.png'])
    open()
    await sendReplyWith('Here are two pictures', 'one.png', 'two.png')
    await waitFor(() => expect(stuck()).not.toBeNull())
    failing = new Set()
    const again = within(stuck()).getByRole('button', { name: 'Try again' })
    again.focus()
    fireEvent.click(again)
    await waitFor(() => expect(stuck()).toBeNull())
    expect(sends()).toHaveLength(1)                                   // still the one reply
    expect(uploads().map((p) => [p.url, p.body.file])[2]).toEqual(['/api/auth/tickets/t1/messages/r3/attachments', 'two.png'])
    expect(uploads()).toHaveLength(3)
    expect(await screen.findByRole('button', { name: 'Open picture two.png' })).toBeInTheDocument()
    expect(screen.getByText('Added to your message.')).toBeInTheDocument()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:two.png')
    // its button is gone: focus goes to the messages, never to the page's body
    await waitFor(() => expect(document.activeElement).toBe(messagesList()))
  })

  it('a try that fails again says so, and the button kept its focus while it worked', async () => {
    failing = new Set(['one.png', 'two.png'])
    open()
    await sendReplyWith('Here are two pictures', 'one.png', 'two.png')
    await waitFor(() => expect(stuck()).not.toBeNull())
    expect(within(stuck()).getByText('2 pictures didn’t upload.')).toBeInTheDocument()
    hold = '/attachments'
    const again = within(stuck()).getByRole('button', { name: 'Try again' })
    again.focus()
    fireEvent.click(again)
    await waitFor(() => expect(again.textContent).toBe('Trying…'))
    expect(again.getAttribute('aria-disabled')).toBe('true')
    expect(again.disabled).toBe(false)
    expect(document.activeElement).toBe(again)
    const before = uploads().length
    fireEvent.click(again)                                             // a second press while it works does nothing
    expect(uploads()).toHaveLength(before)
    hold = ''
    failing = new Set(['two.png'])                                     // one goes up this time, one does not
    await act(async () => { letGo() })
    expect(await within(stuck()).findByText('One picture didn’t upload. It didn’t work this time either.')).toBeInTheDocument()
    expect(within(stuck()).queryByText('one.png')).toBeNull()
    expect(within(stuck()).getByText('two.png')).toBeInTheDocument()
    expect(sends()).toHaveLength(1)
    expect(document.activeElement).toBe(again)
  })

  it('Remove takes it away without another try; focus stays with the block, then goes to the messages', async () => {
    failing = new Set(['one.png', 'two.png'])
    open()
    await sendReplyWith('Here are two pictures', 'one.png', 'two.png')
    await waitFor(() => expect(stuck()).not.toBeNull())
    const tried = uploads().length
    fireEvent.click(within(stuck()).getByRole('button', { name: 'Remove one.png' }))
    expect(within(stuck()).getByText('One picture didn’t upload.')).toBeInTheDocument()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:one.png')
    await waitFor(() => expect(document.activeElement).toBe(stuck()))
    fireEvent.click(within(stuck()).getByRole('button', { name: 'Remove two.png' }))
    await waitFor(() => expect(stuck()).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(messagesList()))
    expect(uploads()).toHaveLength(tried)
    expect(sends()).toHaveLength(1)
  })

  it('a NEW message: it is sent and says so, and the picture waits in its conversation with Try again', async () => {
    failing = new Set(['shot.png'])
    open('/support?view=new')
    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Export is empty' } })
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'The file has no rows.' } })
    pickFor('Choose pictures for this message', 'shot.png')
    await screen.findByText('shot.png')
    fireEvent.click(screen.getByRole('button', { name: 'Send to support' }))
    await waitFor(() => expect(where()).toBe('/support?t=new1'))
    expect(await screen.findByText('Sent. We reply within one business day, and we’ll email you when we do.')).toBeInTheDocument()
    expect(screen.getByText(/^Sent\./).closest('[role]').getAttribute('role')).toBe('status')    // good news, not an error
    await waitFor(() => expect(stuck()).not.toBeNull())
    expect(within(stuck()).getByText('One picture didn’t upload.')).toBeInTheDocument()
    failing = new Set()
    fireEvent.click(within(stuck()).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(stuck()).toBeNull())
    expect(sends().map((p) => p.url)).toEqual(['/api/auth/tickets'])             // one message, ever
    expect(uploads().map((p) => p.url)).toEqual([
      '/api/auth/tickets/new1/messages/nm1/attachments', '/api/auth/tickets/new1/messages/nm1/attachments',
    ])
  })

  it('waits in ITS conversation only', async () => {
    failing = new Set(['one.png'])
    open()
    await sendReplyWith('Here it is', 'one.png')
    await waitFor(() => expect(stuck()).not.toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'All reports' }))
    fireEvent.click((await screen.findByText('Alerts are late')).closest('button'))
    await screen.findByText('A minute late')
    expect(stuck()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'All reports' }))
    fireEvent.click((await screen.findByText('Chart froze')).closest('button'))
    await screen.findByText('Looking at it now')
    expect(within(stuck()).getByText('one.png')).toBeInTheDocument()
  })

  it('CONTROL: pictures that all upload leave no block', async () => {
    open()
    await sendReplyWith('Here are two pictures', 'one.png', 'two.png')
    await screen.findByRole('button', { name: 'Open picture two.png' })
    expect(stuck()).toBeNull()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:one.png')
  })
})

describe('the status pill draws whatever list the server sends', () => {
  const ok = (name) => ({ name, status: 'operational', detail: null })
  const pill = () => document.querySelector('[data-support-status]')
  const settled = async () => {
    await waitFor(() => expect(globalThis.fetch.mock.calls.some(([u]) => String(u) === '/api/support/status')).toBe(true))
    await act(async () => {})
  }
  const rows = () => [...screen.getByRole('list', { name: 'Service status by part' }).querySelectorAll('li')].map((li) => li.textContent)

  it('two parts, both working: it names them, and opened lists them with the state in words', async () => {
    status = { status: 'operational', label: 'Charts and company figures are working', components: [ok('Chart bars'), ok('Fundamentals')] }
    open('/support')
    await waitFor(() => expect(pill()).not.toBeNull())
    expect(pill().textContent).toBe('No problems with chart bars or fundamentals')
    expect(pill().getAttribute('aria-label')).toBe('Service status: No problems with chart bars or fundamentals')
    fireEvent.click(pill())
    expect(rows()).toEqual(['Chart barsWorking', 'FundamentalsWorking'])
  })

  it('⛔ a list this page has never seen, of any length: every part is drawn, none is named in the code', async () => {
    status = {
      status: 'degraded',
      components: [ok('Sign in'), ok('Charts'), { name: 'Alerts', status: 'degraded', detail: 'Arriving late' }, ok('Screener'), ok('Journal'), ok('Email')],
    }
    open('/support')
    await waitFor(() => expect(pill()).not.toBeNull())
    expect(pill().textContent).toBe('Trouble with alerts')
    fireEvent.click(pill())
    expect(rows()).toEqual(['Sign inWorking', 'ChartsWorking', 'AlertsNot working as it should. Arriving late', 'ScreenerWorking', 'JournalWorking', 'EmailWorking'])
    for (const name of ['Chart bars', 'Fundamentals', 'Sign in', 'Screener']) expect(SOURCE).not.toContain(`'${name}'`)
  })

  it('⛔ the line is only as strong as the list: the server\'s own label is not printed', async () => {
    status = { status: 'operational', label: 'All systems operational', components: [ok('Charts')] }
    open('/support')
    await waitFor(() => expect(pill()).not.toBeNull())
    expect(pill().textContent).toBe('No problems with charts')
    expect(document.body.textContent).not.toMatch(/All systems operational/)
  })

  it('two parts with one name are two rows', async () => {
    status = { status: 'operational', components: [ok('Charts'), ok('Charts')] }
    open('/support')
    await waitFor(() => expect(pill()).not.toBeNull())
    fireEvent.click(pill())
    expect(rows()).toEqual(['ChartsWorking', 'ChartsWorking'])
  })

  it('nothing listed and nothing wrong: no pill at all (it used to print "undefined")', async () => {
    status = { status: 'operational', components: [] }
    open('/support')
    await settled()
    expect(pill()).toBeNull()
    expect(document.body.textContent).not.toMatch(/undefined/)
  })

  it('nothing listed but something is wrong: one plain line, not a button (there is nothing to open)', async () => {
    status = { status: 'degraded', components: [] }
    open('/support')
    await waitFor(() => expect(pill()).not.toBeNull())
    expect(pill().textContent).toBe('We are looking into a problem')
    expect(pill().tagName).toBe('P')
    expect(screen.queryByRole('button', { name: /Service status/ })).toBeNull()
  })

  it('Escape closes the list and focus stays on the pill', async () => {
    status = { status: 'operational', components: [ok('Charts')] }
    open('/support')
    await waitFor(() => expect(pill()).not.toBeNull())
    pill().focus()
    fireEvent.click(pill())
    expect(pill().getAttribute('aria-expanded')).toBe('true')
    fireEvent.keyDown(pill(), { key: 'Escape' })
    expect(screen.queryByRole('list', { name: 'Service status by part' })).toBeNull()
    expect(document.activeElement).toBe(pill())
  })
})

describe('the look: a press shows, and it is quiet under less motion', () => {
  const css = CSS.replace(/\/\*[\s\S]*?\*\//g, '')
  const pressed = (cls) => new RegExp(`(^|[\\s,}])(button)?\\.${cls}:active[^{]*\\{[^}]*(background|border-color|color):`, 'm').test(css)

  it.each(['btn', 'btnPrimary', 'btnQuiet', 'iconBtn', 'statusPill', 'backLink', 'ticketRow', 'faqQ', 'voteBtn', 'rateBtn',
    'attachDrop', 'attachRemove', 'searchClear', 'diagToggle', 'msgAttachThumb', 'jumpBtn'])('.%s has a pressed state', (cls) => {
    expect(pressed(cls)).toBe(true)
  })

  it('a press never animates: the one settle (half a pixel) is dropped, and nothing eases, under less motion', () => {
    const calm = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(calm).toMatch(/\.btn, \.btnPrimary, \.btnQuiet[^{]*\{ transition: none; \}/)
    expect(calm).toMatch(/\.btnPrimary:active[^{]*\{ transform: none; \}/)
    expect(css).not.toMatch(/@keyframes|animation:/)
  })

  it('corner radii where the style guide gives one: buttons and inputs 7, a small card 9, an icon button 6', () => {
    const radius = (selector) => new RegExp(`${selector.replace(/[.\\[\\]]/g, '\\$&')} \\{[^}]*border-radius: (\\d+)px`).exec(css)?.[1]
    expect(radius('.btn, .btnPrimary')).toBe('7')
    expect(radius('.statusPill')).toBe('7')
    expect(radius('.rateBtn')).toBe('7')
    expect(radius('.input, .textarea')).toBe('7')
    expect(radius('.searchInput')).toBe('7')
    expect(radius('.rateCard')).toBe('9')
    expect(radius('.iconBtn')).toBe('6')
  })

  it('uses the two house widths only', () => {
    const widths = [...css.matchAll(/@media[^{]*?(?:max|min)-width:\s*(\d+)px/g)].map((m) => m[1])
    expect(widths.length).toBeGreaterThan(1)
    expect(widths.filter((w) => w !== '640' && w !== '1024')).toEqual([])
  })
})
