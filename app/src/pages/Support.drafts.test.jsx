// Half-written words on the Support page are not lost (2026-12-26): the reply being written to each conversation,
// and a new message's topic, subject and words, come back after All reports, Back, a refresh and a closed tab. They
// go when sent, when the member signs out, and when another member signs in. Words only, never a picture.
// (The store's own rules: pages/support/supportDrafts.test.js.) Every name and address is made up.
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

describe('a reply being written', () => {
  it('is still in the box after All reports and back into the conversation', async () => {
    open('/support?t=t1')
    await typeReply('Still frozen on the 5 minute chart')
    await allReports()
    await openRow('t1')
    expect((await replyBox()).value).toBe('Still frozen on the 5 minute chart')
  })

  it('is still there after the browser\'s Back and Forward', async () => {
    open('/support')
    await openRow('t1')
    await typeReply('Still frozen')
    fireEvent.click(screen.getByTestId('browser-back'))
    await waitFor(() => expect(where()).toBe('/support'))
    await openRow('t1')
    expect((await replyBox()).value).toBe('Still frozen')
  })

  it('⛔ is still there after a refresh, and after the tab was closed and the app opened again', async () => {
    const first = open('/support?t=t1')
    await typeReply('Still frozen on the 5 minute chart')
    first.unmount()
    open('/support?t=t1')                                  // a refresh lands on the same address
    expect((await replyBox()).value).toBe('Still frozen on the 5 minute chart')
  })

  it('is kept for ITS conversation: each one has its own, and one with none starts empty', async () => {
    open('/support?t=t1')
    await typeReply('About the chart')
    await allReports()
    await openRow('t2')
    expect((await replyBox()).value).toBe('')              // never the last conversation's words
    await typeReply('About the alerts')
    await allReports()
    await openRow('t1')
    expect((await replyBox()).value).toBe('About the chart')
    await allReports()
    await openRow('t2')
    expect((await replyBox()).value).toBe('About the alerts')
    await allReports()
    await openRow('t3')
    expect((await replyBox()).value).toBe('')
    expect(Object.keys(stored().replies).sort()).toEqual(['t1', 't2'])
  })

  it('emptying the box forgets it', async () => {
    open('/support?t=t1')
    const box = await typeReply('Still frozen')
    expect(replyDraft('u1', 't1')).toBe('Still frozen')
    fireEvent.change(box, { target: { value: '' } })
    expect(window.localStorage.getItem(SUPPORT_DRAFTS_STORE_NAME)).toBeNull()
  })

  it('is forgotten once it is sent', async () => {
    const first = open('/support?t=t1')
    await typeReply('Still frozen')
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    await waitFor(() => expect(posts.map((p) => p.url)).toEqual(['/api/auth/tickets/t1/messages']))
    await waitFor(async () => expect((await replyBox()).value).toBe(''))
    expect(replyDraft('u1', 't1')).toBe('')
    first.unmount()
    open('/support?t=t1')
    expect((await replyBox()).value).toBe('')
  })

  it('what is typed while a reply is on its way is the next reply, and that is what is kept', async () => {
    hold = true
    open('/support?t=t1')
    const box = await typeReply('First thing.')
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    fireEvent.change(box, { target: { value: 'First thing. And a second.' } })
    await act(async () => { letGo() })
    await waitFor(() => expect(box.value).toBe('And a second.'))
    expect(replyDraft('u1', 't1')).toBe('And a second.')
  })

  it('⛔ sent while the member had gone back to the list: it is not kept, and the box is empty when they come back', async () => {
    hold = true
    open('/support?t=t1')
    await typeReply('Still frozen')
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    await allReports()
    expect(replyDraft('u1', 't1')).toBe('Still frozen')      // still kept while nobody knows how it ended
    await act(async () => { letGo() })
    await waitFor(() => expect(replyDraft('u1', 't1')).toBe(''))
    expect(replySending('u1', 't1')).toBeNull()
    await openRow('t1')
    expect((await replyBox()).value).toBe('')
    expect(posts).toHaveLength(1)
  })

  it('⛔ a refresh while a reply is on its way loses nothing; once the conversation shows it arrived, it leaves the box and is never sent twice', async () => {
    hold = true
    const first = open('/support?t=t1')
    await typeReply('Still frozen')
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(replySending('u1', 't1')).toMatchObject({ words: 'Still frozen', after: 't1-m2' })
    first.unmount()                                           // the refresh: the answer is never heard
    hold = false
    expect(replyDraft('u1', 't1')).toBe('Still frozen')
    later.t1 = [{ id: 't1-m3', sender_role: 'user', message: 'Still frozen', created_at: '2026-12-20 12:00:00' }]
    open('/support?t=t1')
    await waitFor(async () => expect((await replyBox()).value).toBe(''))
    expect(replyDraft('u1', 't1')).toBe('')
    expect(replySending('u1', 't1')).toBeNull()
  })

  it('... and when it did not arrive, the words are still in the box to send', async () => {
    hold = true
    const first = open('/support?t=t1')
    await typeReply('Still frozen')
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    first.unmount()
    hold = false
    open('/support?t=t1')
    await screen.findByText('We are on Chart froze')
    expect((await replyBox()).value).toBe('Still frozen')
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    await waitFor(() => expect(posts).toHaveLength(2))
    await waitFor(async () => expect((await replyBox()).value).toBe(''))
  })

  it('the same words in an OLDER message are not taken for the reply arriving', async () => {
    // "It happened again" is the member's first message; the reply on its way repeats it, after the team's answer
    keepReplyDraft('u1', 't1', 'It happened again')
    markReplySending('u1', 't1', 'It happened again', 't1-m2')
    open('/support?t=t1')
    await screen.findByText('We are on Chart froze')
    expect((await replyBox()).value).toBe('It happened again')
    expect(replyDraft('u1', 't1')).toBe('It happened again')
  })

  it('a mark that is over a minute old with no such message in the conversation goes, and the words stay', async () => {
    keepReplyDraft('u1', 't1', 'Still frozen')
    markReplySending('u1', 't1', 'Still frozen', 't1-m2', Date.now() - 61000)
    open('/support?t=t1')
    await screen.findByText('We are on Chart froze')
    await waitFor(() => expect(replySending('u1', 't1')).toBeNull())
    expect((await replyBox()).value).toBe('Still frozen')
  })

  it('⛔ a reply the server refuses after the member moved to another conversation stays kept for ITS conversation, and nothing is said over the other one', async () => {
    hold = true
    postAnswer = () => ({ ok: false, status: 500, json: async () => ({}) })
    open('/support?t=t1')
    await typeReply('Still frozen')
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    await allReports()
    await openRow('t2')
    await screen.findByText('We are on Alerts are late')
    await act(async () => { letGo() })
    await waitFor(() => expect(replySending('u1', 't1')).toBeNull())
    expect(replyDraft('u1', 't1')).toBe('Still frozen')
    expect((await replyBox()).value).toBe('')                 // the other conversation's box is its own
    expect(screen.queryByText(/didn’t send/)).toBeNull()
    await allReports()
    await openRow('t1')
    expect((await replyBox()).value).toBe('Still frozen')
  })

  it('⛔ a reply that lands after the member moved on draws nothing of its conversation under the other one', async () => {
    hold = true
    open('/support?t=t1')
    await typeReply('Still frozen')
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    await allReports()
    await openRow('t2')
    await screen.findByText('We are on Alerts are late')
    const box = await typeReply('About the alerts')
    await act(async () => { letGo() })
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 20) }) })
    expect(screen.getByText('We are on Alerts are late')).toBeInTheDocument()
    expect(screen.queryByText('We are on Chart froze')).toBeNull()
    expect(box.value).toBe('About the alerts')                // and its box was not emptied by the other one's send
    expect(replyDraft('u1', 't1')).toBe('')
    expect(replyDraft('u1', 't2')).toBe('About the alerts')
  })

  it('a send that failed keeps it, through a refresh too', async () => {
    postAnswer = () => { throw new TypeError('Failed to fetch') }
    const first = open('/support?t=t1')
    await typeReply('Still frozen')
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    expect(await screen.findByText('Your reply didn’t send. Try again; it is still in the box.')).toBeInTheDocument()
    first.unmount()
    open('/support?t=t1')
    expect((await replyBox()).value).toBe('Still frozen')
  })
})

describe('a new message being written', () => {
  it('keeps its topic, subject and words through All reports and "Write to us"', async () => {
    open('/support?view=new')
    pickTopic('Something is broken')
    writeForm('Chart froze', 'It froze at the open.')
    await allReports()
    fireEvent.click(screen.getAllByRole('button', { name: 'Write to us' })[0])
    expect(subjectBox().value).toBe('Chart froze')
    expect(messageBox().value).toBe('It froze at the open.')
    expect(topic().textContent).toContain('Something is broken')
  })

  it('⛔ keeps them through a refresh, and through a closed tab opened again on the list', async () => {
    const first = open('/support?view=new')
    pickTopic('Account or billing')
    writeForm('Card was declined', 'Twice this morning.')
    first.unmount()
    const second = open('/support?view=new')
    expect([subjectBox().value, messageBox().value]).toEqual(['Card was declined', 'Twice this morning.'])
    expect(topic().textContent).toContain('Account or billing')
    second.unmount()
    open('/support')                                        // the app opened again, on the list
    fireEvent.click((await screen.findAllByRole('button', { name: 'Write to us' }))[0])
    expect([subjectBox().value, messageBox().value]).toEqual(['Card was declined', 'Twice this morning.'])
  })

  it('a subject alone is kept; a topic alone is not a draft', async () => {
    const first = open('/support?view=new')
    pickTopic('Feature idea')
    expect(window.localStorage.getItem(SUPPORT_DRAFTS_STORE_NAME)).toBeNull()
    fireEvent.change(subjectBox(), { target: { value: 'A weekly RS line' } })
    expect(formDraft('u1')).toEqual({ category: 'feature', subject: 'A weekly RS line', message: '' })
    first.unmount()
    open('/support?view=new')
    expect(subjectBox().value).toBe('A weekly RS line')
    expect(topic().textContent).toContain('Feature idea')
  })

  it('is forgotten once it is sent: the next one starts empty', async () => {
    const first = open('/support?view=new')
    pickTopic('Something is broken')
    writeForm('Chart froze', 'It froze at the open.')
    fireEvent.click(screen.getByRole('button', { name: 'Send to support' }))
    await waitFor(() => expect(where()).toBe('/support?t=t3'))
    expect(posts[0].body).toMatchObject({ subject: 'Chart froze', message: 'It froze at the open.', category: 'bug' })
    expect(formDraft('u1')).toBeNull()
    first.unmount()
    open('/support?view=new')
    expect([subjectBox().value, messageBox().value]).toEqual(['', ''])
    expect(topic().textContent).toContain('Question')
  })

  it('⛔ a refresh while a new message is on its way: the same words go out again under the SAME id, so the server stores them once', async () => {
    hold = true
    const first = open('/support?view=new')
    writeForm('Chart froze', 'It froze at the open.')
    fireEvent.click(screen.getByRole('button', { name: 'Send to support' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    first.unmount()                                           // the refresh: the answer is never heard
    hold = false
    open('/support?view=new')
    expect([subjectBox().value, messageBox().value]).toEqual(['Chart froze', 'It froze at the open.'])   // nothing lost
    fireEvent.click(screen.getByRole('button', { name: 'Send to support' }))
    await waitFor(() => expect(posts).toHaveLength(2))
    expect(posts[1].body.token).toBe(posts[0].body.token)
    expect(posts[0].body.token).toMatch(/^[A-Za-z0-9_-]{16,64}$/)
  })

  it('... and other words after the refresh are another message, with its own id', async () => {
    hold = true
    const first = open('/support?view=new')
    writeForm('Chart froze', 'It froze at the open.')
    fireEvent.click(screen.getByRole('button', { name: 'Send to support' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    first.unmount()
    hold = false
    open('/support?view=new')
    fireEvent.change(messageBox(), { target: { value: 'It froze at the open, twice.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send to support' }))
    await waitFor(() => expect(posts).toHaveLength(2))
    expect(posts[1].body.token).not.toBe(posts[0].body.token)
  })

  it('a send that failed keeps them, through a refresh too', async () => {
    postAnswer = () => { throw new TypeError('Failed to fetch') }
    const first = open('/support?view=new')
    writeForm('Chart froze', 'It froze at the open.')
    fireEvent.click(screen.getByRole('button', { name: 'Send to support' }))
    await screen.findByRole('alert')
    first.unmount()
    open('/support?view=new')
    expect([subjectBox().value, messageBox().value]).toEqual(['Chart froze', 'It froze at the open.'])
  })

  it('a link\'s own ?prefill= is not something the member wrote: it is not kept, and kept words win over it', async () => {
    const first = open('/support?view=new&prefill=' + encodeURIComponent('[joystick preview] '))
    expect(subjectBox().value).toBe('[joystick preview] ')
    expect(window.localStorage.getItem(SUPPORT_DRAFTS_STORE_NAME)).toBeNull()
    fireEvent.change(subjectBox(), { target: { value: '[joystick preview] The stick drifts' } })
    expect(formDraft('u1').subject).toBe('[joystick preview] The stick drifts')
    first.unmount()
    open('/support?view=new&prefill=' + encodeURIComponent('[joystick preview] '))
    expect(subjectBox().value).toBe('[joystick preview] The stick drifts')
  })

  it('sits beside a reply being written without either disturbing the other', async () => {
    open('/support?t=t1')
    await typeReply('Still frozen')
    await allReports()
    fireEvent.click(screen.getAllByRole('button', { name: 'Write to us' })[0])
    writeForm('Another thing', 'Unrelated.')
    await allReports()
    await openRow('t1')
    expect((await replyBox()).value).toBe('Still frozen')
    expect(formDraft('u1')).toMatchObject({ subject: 'Another thing', message: 'Unrelated.' })
  })
})

describe('whose words they are', () => {
  it('⛔ words only: never a picture, its name, the page details or the urgent mark', async () => {
    open('/support?view=new')
    writeForm('Chart froze', 'It froze at the open.')
    fireEvent.change(screen.getByLabelText('Choose pictures for this message'), {
      target: { files: [new File(['x'], 'my-account-screen.png', { type: 'image/png' })] },
    })
    expect(await screen.findByText('my-account-screen.png')).toBeInTheDocument()     // non-vacuity: the picture is on the form
    fireEvent.click(screen.getByRole('checkbox', { name: /Mark as urgent/ }))
    const raw = window.localStorage.getItem(SUPPORT_DRAFTS_STORE_NAME)
    expect(raw).not.toMatch(/my-account-screen|blob:|png|urgent|URGENT|screen|browser/i)
    expect(Object.keys(stored()).sort()).toEqual(['form', 'owner', 'replies', 'v'])
    expect(Object.keys(stored().form).sort()).toEqual(['at', 'category', 'message', 'subject'])
    // and nothing else on this device holds the words
    const others = Object.keys(window.localStorage).filter((name) => name !== SUPPORT_DRAFTS_STORE_NAME)
    expect(others.filter((name) => /It froze at the open/.test(window.localStorage.getItem(name)))).toEqual([])
  })

  it('a sign-out (the window event the app fires) forgets them', async () => {
    const first = open('/support?t=t1')
    await typeReply('Still frozen')
    keepFormDraft('u1', { category: 'bug', subject: 'Chart froze', message: 'It froze.' })
    act(() => { window.dispatchEvent(new Event('uct:signed-out')) })
    expect(window.localStorage.getItem(SUPPORT_DRAFTS_STORE_NAME)).toBeNull()
    first.unmount()
    open('/support?t=t1')
    expect((await replyBox()).value).toBe('')
  })

  it('⛔ another member on this browser sees none of them, and their arrival deletes them', async () => {
    const first = open('/support?t=t1')
    await typeReply('My account number is in here')
    keepFormDraft('u1', { category: 'account', subject: 'Private', message: 'Private words.' })
    first.unmount()
    const second = open('/support?t=t1', U2)
    expect((await replyBox()).value).toBe('')
    expect(window.localStorage.getItem(SUPPORT_DRAFTS_STORE_NAME)).toBeNull()
    second.unmount()
    open('/support?view=new', U2)
    expect([subjectBox().value, messageBox().value]).toEqual(['', ''])
  })

  it('with nobody signed in nothing is kept', async () => {
    open('/support?view=new', null)
    writeForm('Chart froze', 'It froze at the open.')
    expect(window.localStorage.getItem(SUPPORT_DRAFTS_STORE_NAME)).toBeNull()
  })

  it('a member who is known only after the page first drew gets their words, and the empty boxes never erase them', async () => {
    keepFormDraft('u1', { category: 'bug', subject: 'Chart froze', message: 'It froze at the open.' })
    keepReplyDraft('u1', 't1', 'Still frozen')
    const view = open('/support?view=new', null)
    expect([subjectBox().value, messageBox().value]).toEqual(['', ''])
    expect(formDraft('u1')).toMatchObject({ subject: 'Chart froze' })               // untouched while nobody is known
    view.rerender(tree('/support?view=new', U1))
    expect([subjectBox().value, messageBox().value]).toEqual(['Chart froze', 'It froze at the open.'])
    expect(topic().textContent).toContain('Something is broken')
    expect(formDraft('u1')).toEqual({ category: 'bug', subject: 'Chart froze', message: 'It froze at the open.' })
    expect(replyDraft('u1', 't1')).toBe('Still frozen')
  })

  it('words typed before the member was known are not replaced by older kept ones', async () => {
    keepFormDraft('u1', { category: 'bug', subject: 'Old subject', message: 'Old words.' })
    const view = open('/support?view=new', null)
    writeForm('New subject', 'New words.')
    view.rerender(tree('/support?view=new', U1))
    expect([subjectBox().value, messageBox().value]).toEqual(['New subject', 'New words.'])
    expect(formDraft('u1')).toMatchObject({ subject: 'New subject', message: 'New words.' })
  })
})

describe('pictures picked for a reply', () => {
  const pick = (name) => fireEvent.change(screen.getByLabelText('Choose pictures for this reply'), {
    target: { files: [new File(['x'], name, { type: 'image/png' })] },
  })

  it('stay with their conversation through the list and back, and never ride into another one\'s reply', async () => {
    open('/support?t=t1')
    await replyBox()
    pick('chart.png')
    expect(await screen.findByText('chart.png')).toBeInTheDocument()
    await allReports()
    await openRow('t1')
    await replyBox()
    expect(screen.getByText('chart.png')).toBeInTheDocument()
    await allReports()
    await openRow('t2')
    await replyBox()
    await waitFor(() => expect(screen.queryByText('chart.png')).toBeNull())
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:picture')
  })
})
