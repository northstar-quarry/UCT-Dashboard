// The owner's Support inbox, four things found by using the live site (2026-12-27), one block each:
//   2 pictures with a reply   3 a row counts its pictures   4 the first-run stage   5 the email line, at once
// (1, the "Typical first reply" figure, is the server's alone: tests/test_support_elite.py.)
// Every address and name below is made up.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import SupportInbox, {
  CHOOSE_PICTURES, DROP_PICTURES, EMAIL_LOOK_AGAIN_MS, PICTURES_ADDED, PICTURES_FOR_REPLY, PICTURES_GOING, PICTURES_LEFT,
  REPLY_WENT, STUCK_PICTURES, pictureCount,
} from './SupportInbox'
import { EMAILED, EMAIL_PENDING } from './ReplyEmailLine'
import { tabStops } from './inboxKeys'
import { DRAFTS_KEY } from './supportDrafts'
import { AuthContext } from '../../context/AuthContext'
import { isFirstRunStageHeld } from '../firstRun/firstRunStage'
import { __resetDeskVisibility } from '../../lib/deskVisibility'
import { ACCEPTED_IMAGE_TYPES, MAX_ATTACHMENT_BYTES, TOO_MANY_UPLOADS, pictureRefusal } from '../../lib/supportThread'
import { ADD_PICTURES, ADD_PICTURES_NAME, PICTURE_KIND_REFUSED, PICTURE_ONLY_WORDS } from '../../lib/supportWords'

/** A server-style stamp (UTC, no zone) this many hours ago. */
const hoursAgo = (h) => new Date(Date.now() - h * 3.6e6).toISOString().slice(0, 19).replace('T', ' ')
const ok = (body) => ({ ok: true, status: 200, json: async () => body })
const fail = (status, detail) => ({ ok: false, status, json: async () => ({ detail }) })
const REPLY = '/api/auth/admin/tickets/t1/reply'
const UNDER_M9 = '/api/auth/tickets/t1/messages/m9/attachments'

let tickets
let threads
let shots           // the pictures the server holds for the conversation
let calls           // every write, in the order it was made: 'reply' | 'upload <name>'
let posts           // the JSON posts
let uploads         // the picture uploads: { url, name }
let gets
let replyAnswer     // how the server answers a reply
let uploadAnswer    // ... a picture
let emailOf         // what a new reply's email reads on the first read after it is stored

const threadOf = () => ({
  ticket: { id: 't1', subject: 'Chart froze', status: 'open', priority: 'normal', kind: 'problem', email: 'sam@local.dev',
    user_display_name: 'Sam Member', created_at: hoursAgo(5), user_id: 'u1' },
  messages: [
    { id: 'm1', sender_role: 'user', message: 'It froze', created_at: hoursAgo(5), email: 'sam@local.dev' },
    { id: 'm3', sender_role: 'admin', message: 'Try now', created_at: hoursAgo(3) },
  ],
  member: { plan: 'pro', plan_status: 'active', joined_at: '2026-01-01 00:00:00', other_tickets: [] },
})
const oneRow = (patch = {}) => ({ id: 't1', subject: 'Chart froze', status: 'open', kind: 'problem', updated_at: hoursAgo(3), waiting_since: null, message_count: 2, email: 'sam@local.dev', ...patch })

/** The server stores a reply (or a note) and answers with it, as the route does. */
const storesIt = (u, body) => {
  const stored = { id: 'm9', sender_role: body.note ? 'note' : 'admin', message: body.message, created_at: hoursAgo(0), email: body.note ? null : emailOf }
  threads = { ...threads, t1: { ...threads.t1, messages: [...threads.t1.messages, stored] } }
  return ok({ id: 'm9', message: body.message, sender_role: stored.sender_role })
}
/** The server stores a picture under the message the address names. */
const storesPicture = (u, file) => {
  const id = `a${shots.length + 1}`
  shots = [...shots, { id, message_id: /messages\/([^/]+)\//.exec(u)[1], filename: `${id}.webp`, url: `/api/auth/tickets/t1/attachments/${id}.webp`, name: file.name }]
  return ok({ id, created: true })
}

beforeEach(() => {
  localStorage.clear()
  __resetDeskVisibility()
  tickets = [oneRow()]
  threads = { t1: threadOf() }
  shots = []
  calls = []
  posts = []
  uploads = []
  gets = []
  emailOf = 'sent'
  replyAnswer = storesIt
  uploadAnswer = storesPicture
  // jsdom has no object URLs; the drawer makes one for each picture it shows
  URL.createObjectURL = vi.fn((file) => `blob:${file.name}`)
  URL.revokeObjectURL = vi.fn()
  global.fetch = vi.fn(async (url, init) => {
    const u = String(url)
    if (init?.method === 'POST') {
      if (init.body instanceof FormData) {
        const file = init.body.get('file')
        calls.push(`upload ${file.name}`)
        uploads.push({ url: u, name: file.name })
        return uploadAnswer(u, file)
      }
      const body = init.body ? JSON.parse(init.body) : null
      posts.push({ url: u, body })
      if (u.endsWith('/reply')) { calls.push('reply'); return replyAnswer(u, body) }
      return ok({ ok: true })
    }
    // the cards the inbox only places read their own data
    if (u.startsWith('/api/auth/admin/discord-reports')) return ok({ new: 0, reports: [] })
    if (u === '/api/auth/admin/whats-new') return ok({ this_week: '2026-12-21', discord_ready: false, weeks: [] })
    if (u === '/api/auth/admin/support/notice') return ok({ notice: null, hours: 24, max: 160 })
    gets.push(u)
    if (u.startsWith('/api/auth/admin/tickets?')) return ok(tickets)
    if (u.startsWith('/api/auth/admin/feedback')) return ok([])
    if (u === '/api/auth/admin/support/saved-replies') return ok({ replies: [] })
    const one = /^\/api\/auth\/admin\/tickets\/([^/?]+)$/.exec(u)
    if (one) return threads[one[1]] ? ok(threads[one[1]]) : fail(404, 'Ticket not found')
    if (/^\/api\/auth\/tickets\/[^/]+\/attachments$/.test(u)) return ok({ attachments: shots })
    return ok({})
  })
})
afterEach(() => {
  // The spies first (one of them wraps the fake clock's setTimeout), then the real clock back.
  vi.restoreAllMocks()
  vi.useRealTimers()
  delete document.visibilityState
  __resetDeskVisibility()
})

function renderInbox() {
  return render(
    <AuthContext.Provider value={{ user: { id: 'owner-1', role: 'admin' } }}>
      <MemoryRouter initialEntries={['/admin?section=support']}>
        <SupportInbox stats={{}} />
      </MemoryRouter>
    </AuthContext.Provider>,
  )
}
async function openRow(name = /^Open: Chart froze/) {
  fireEvent.click(await screen.findByRole('button', { name }))
  const d = await screen.findByRole('dialog', { name: 'Conversation' })
  await within(d).findByText('Try now')
  return d
}
async function openOne() {
  renderInbox()
  return openRow()
}
const threadReads = () => gets.filter(u => u === '/api/auth/admin/tickets/t1').length
const replyBox = (d) => within(d).getByLabelText('Reply to member')
const closeX = (d) => within(d).getByRole('button', { name: 'Close' })
const gone = () => waitFor(() => expect(screen.queryByRole('dialog', { name: 'Conversation' })).toBeNull())
const emailLine = (d) => d.querySelector('[data-email-line]').textContent
const write = (d, words) => fireEvent.change(replyBox(d), { target: { value: words } })
const sendButton = (d, name = 'Send reply') => within(d).getByRole('button', { name })
const modeTab = (d, name) => fireEvent.click(within(d).getByRole('tab', { name }))

const png = (name = 'chart.png', size) => {
  const file = new File(['png'], name, { type: 'image/png' })
  if (size != null) Object.defineProperty(file, 'size', { value: size })
  return file
}
const heic = () => new File(['heic'], 'phone.heic', { type: 'image/heic' })
const clip = ({ text = '', files = [] } = {}) => ({
  getData: (kind) => (kind === 'text/plain' ? text : ''),
  items: files.map((f) => ({ kind: 'file', type: f.type, getAsFile: () => f })),
  files,
})
const carried = (files = [png()]) => ({ types: ['Files'], files, dropEffect: 'none' })
function fire(el, type, extra = {}) {
  const e = new Event(type, { bubbles: true, cancelable: true })
  Object.assign(e, extra)
  act(() => { el.dispatchEvent(e) })
  return e
}
const addButton = (d) => within(d).queryByRole('button', { name: ADD_PICTURES_NAME })
const chooser = (d) => within(d).getByLabelText(CHOOSE_PICTURES)
const choose = (d, ...files) => fireEvent.change(chooser(d), { target: { files } })
/** The pictures under the reply box, by name. */
const chosen = (d) => [...d.querySelectorAll('[data-reply-pictures] li')].map(li => li.textContent)
const refusal = (d) => d.querySelector('[data-pictures-error]')?.textContent
const stuckBlock = (d) => d.querySelector('[data-stuck-pictures]')
/** The pictures drawn under a message of the conversation. */
const under = (d, words) => [...within(d).getByText(words).closest('li').querySelectorAll('a img')]
const replies = () => posts.filter(p => p.url === REPLY)

// ── 2 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe('2. the owner attaches pictures to a reply', () => {
  it('"Add pictures" opens the file box; each picture shows small with its name and a Remove; Send stays the last stop', async () => {
    const d = await openOne()
    const add = addButton(d)
    expect(add.textContent).toBe(ADD_PICTURES)
    expect([chooser(d).accept, chooser(d).multiple, chooser(d).hidden]).toEqual([ACCEPTED_IMAGE_TYPES, true, true])
    const opened = vi.spyOn(chooser(d), 'click').mockImplementation(() => {})
    fireEvent.click(add)
    expect(opened).toHaveBeenCalledTimes(1)

    choose(d, png('one.png'), png('two.png'))
    expect(within(d).getByRole('list', { name: PICTURES_FOR_REPLY })).toBe(d.querySelector('[data-reply-pictures]'))
    expect(chosen(d)).toEqual(['one.png', 'two.png'])
    expect(refusal(d)).toBeUndefined()
    // The file box is never a Tab stop, and the button that sends is still the last one.
    const stops = tabStops(d)
    expect(stops).not.toContain(chooser(d))
    expect(stops.indexOf(add)).toBeGreaterThan(-1)
    expect(stops[stops.length - 1]).toBe(sendButton(d))

    const remove = within(d).getByRole('button', { name: 'Remove one.png' })
    remove.focus()
    fireEvent.click(remove)
    expect(chosen(d)).toEqual(['two.png'])
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:one.png')
    expect(document.activeElement).toBe(add)                    // never the page behind the drawer
    expect(calls).toEqual([])                                   // choosing sends nothing
  })

  it('a picture pasted while he types, or dropped anywhere on the drawer, is taken; pasted words stay the box’s own', async () => {
    const d = await openOne()
    const pasted = fire(replyBox(d), 'paste', { clipboardData: clip({ files: [png('pasted.png')] }) })
    expect(pasted.defaultPrevented).toBe(true)
    expect(chosen(d)).toEqual(['pasted.png'])
    const words = fire(replyBox(d), 'paste', { clipboardData: clip({ text: 'Try a hard refresh.' }) })
    expect(words.defaultPrevented).toBe(false)
    expect(chosen(d)).toEqual(['pasted.png'])

    const subject = within(d).getByRole('heading', { name: /Chart froze/ })   // not the box: anywhere on the drawer
    const dt = carried([png('dropped.png')])
    expect(d.querySelector('[data-picture-drop]')).toBeNull()
    fire(subject, 'dragenter', { dataTransfer: dt })
    expect(d.querySelector('[data-picture-drop]').textContent).toBe(DROP_PICTURES)
    expect(fire(subject, 'dragover', { dataTransfer: dt }).defaultPrevented).toBe(true)
    expect(dt.dropEffect).toBe('copy')
    const drop = fire(subject, 'drop', { dataTransfer: dt })
    expect(drop.defaultPrevented).toBe(true)                    // ⛔ a dropped file never opens in the tab
    expect(d.querySelector('[data-picture-drop]')).toBeNull()
    expect(chosen(d)).toEqual(['pasted.png', 'dropped.png'])
  })

  it('says why a file is not taken, in the member side’s words, and keeps to five', async () => {
    const d = await openOne()
    choose(d, heic())
    expect(refusal(d)).toBe(PICTURE_KIND_REFUSED)
    choose(d, new File(['%PDF'], 'bill.pdf', { type: 'application/pdf' }))
    expect(refusal(d)).toBe('Only images can be attached.')
    choose(d, png('huge.png', MAX_ATTACHMENT_BYTES + 1))
    expect(refusal(d)).toBe('"huge.png" is over 5 MB.')
    expect(chosen(d)).toEqual([])
    expect(sendButton(d)).toBeDisabled()                        // nothing was taken: there is nothing to send

    choose(d, png('whole.png', MAX_ATTACHMENT_BYTES))           // five megabytes exactly is taken
    expect(refusal(d)).toBeUndefined()
    choose(d, ...[2, 3, 4, 5, 6, 7].map(n => png(`p${n}.png`)))
    expect(chosen(d)).toEqual(['whole.png', 'p2.png', 'p3.png', 'p4.png', 'p5.png'])
    expect(refusal(d)).toBe('Up to 5 pictures.')
    expect(URL.createObjectURL).toHaveBeenCalledTimes(5)        // no preview is made for a file that is not taken
    fire(replyBox(d), 'paste', { clipboardData: clip({ files: [png('sixth.png')] }) })
    expect(chosen(d)).toHaveLength(5)
    // One taken away makes room for one.
    fireEvent.click(within(d).getByRole('button', { name: 'Remove p3.png' }))
    expect(refusal(d)).toBeUndefined()
    choose(d, png('late.png'))
    expect(chosen(d)).toEqual(['whole.png', 'p2.png', 'p4.png', 'p5.png', 'late.png'])
  })

  it('sends the words once, then each picture under that reply, then reads the conversation again', async () => {
    const d = await openOne()
    write(d, 'Press this button.')
    choose(d, png('one.png'), png('two.png'))
    const reads = threadReads()
    fireEvent.click(sendButton(d))
    await waitFor(() => expect(under(d, 'Press this button.')).toHaveLength(2))
    expect(calls).toEqual(['reply', 'upload one.png', 'upload two.png'])
    expect(replies()).toEqual([{ url: REPLY, body: { message: 'Press this button.', note: false, resolve: false, seen_message_id: 'm3' } }])
    expect(uploads).toEqual([{ url: UNDER_M9, name: 'one.png' }, { url: UNDER_M9, name: 'two.png' }])
    expect(threadReads()).toBeGreaterThan(reads)
    // The box is empty, nothing is kept for it, and the previews are let go.
    await waitFor(() => expect(sendButton(d)).toBeDisabled())
    expect([replyBox(d).value, chosen(d), stuckBlock(d), refusal(d)]).toEqual(['', [], null, undefined])
    expect(localStorage.getItem(DRAFTS_KEY)).toBeNull()
    expect(URL.revokeObjectURL.mock.calls.map(c => c[0])).toEqual(['blob:one.png', 'blob:two.png'])
  })

  it('pictures with no words are a reply, in the words a member’s own picture goes with', async () => {
    const d = await openOne()
    expect(sendButton(d)).toBeDisabled()
    choose(d, png('only.png'))
    expect(sendButton(d)).toBeEnabled()
    expect(emailLine(d)).toBe('They get an email with a link.')
    fireEvent.click(sendButton(d))
    await waitFor(() => expect(under(d, PICTURE_ONLY_WORDS)).toHaveLength(1))
    expect(replies().map(p => p.body.message)).toEqual([PICTURE_ONLY_WORDS])
    expect(PICTURE_ONLY_WORDS).toBe('(picture attached)')
    expect(uploads).toEqual([{ url: UNDER_M9, name: 'only.png' }])
  })

  it('with "Close as": pictures alone send and close (never a bare Close); an idea’s Planned still needs its line', async () => {
    threads = { t1: { ...threads.t1, ticket: { ...threads.t1.ticket, kind: 'idea' } } }
    const d = await openOne()
    choose(d, png('shot.png'))
    fireEvent.change(within(d).getByLabelText('Close as'), { target: { value: 'planned' } })
    expect(sendButton(d, 'Send and close')).toBeDisabled()      // Planned is answered in words
    fireEvent.change(within(d).getByLabelText('Close as'), { target: { value: 'fixed' } })
    expect(within(d).queryByRole('button', { name: /^Close as Fixed$/ })).toBeNull()
    expect(emailLine(d)).not.toBe('Closing without a reply sends no email.')
    fireEvent.click(sendButton(d, 'Send and close'))
    await waitFor(() => expect(uploads).toHaveLength(1))
    expect(replies()[0].body).toMatchObject({ message: PICTURE_ONLY_WORDS, outcome: 'fixed', note: false })
    expect(calls).toEqual(['reply', 'upload shot.png'])
  })

  it('⛔ the words went and a picture did not: said beside the box, and "Try again" never sends the words twice', async () => {
    uploadAnswer = (u, file) => (file.name === 'two.png' ? fail(500) : storesPicture(u, file))
    const d = await openOne()
    write(d, 'Press this button.')
    choose(d, png('one.png'), png('two.png'))
    fireEvent.click(sendButton(d))
    const block = await within(d).findByRole('group', { name: STUCK_PICTURES })
    const line = () => within(block).getByRole('alert').textContent
    expect(line()).toBe(`${REPLY_WENT} One picture didn’t upload.`)
    expect(within(block).getAllByRole('listitem').map(li => li.textContent)).toEqual(['two.png'])
    // The reply is in the conversation with the one that arrived, and is not waiting in the box to be sent again.
    await waitFor(() => expect(under(d, 'Press this button.')).toHaveLength(1))
    expect([replyBox(d).value, chosen(d)]).toEqual(['', []])
    await waitFor(() => expect(sendButton(d)).toBeDisabled())
    expect(block.closest('[class*="composer"]') || block.parentElement).toContainElement(replyBox(d))   // beside the box

    // It fails again: the same block says so.
    const again = within(block).getByRole('button', { name: 'Try again' })
    again.focus()
    fireEvent.click(again)
    await waitFor(() => expect(line()).toBe(`${REPLY_WENT} One picture didn’t upload. It didn’t work this time either.`))
    expect(document.activeElement).toBe(again)                  // the button keeps the focus it holds while it works
    // Now it goes: under the SAME reply, and nothing new is written to the member.
    uploadAnswer = storesPicture
    fireEvent.click(again)
    await waitFor(() => expect(stuckBlock(d)).toBeNull())
    expect(d.querySelector('[data-pictures-said]').textContent).toBe(PICTURES_ADDED)
    expect(document.activeElement).toBe(replyBox(d))            // not the page behind the drawer
    await waitFor(() => expect(under(d, 'Press this button.')).toHaveLength(2))
    expect(replies()).toHaveLength(1)
    expect(calls).toEqual(['reply', 'upload one.png', 'upload two.png', 'upload two.png', 'upload two.png'])
    expect(new Set(uploads.map(x => x.url))).toEqual(new Set([UNDER_M9]))
  })

  it('a picture that will not go can be taken out of the block, and the block goes with the last one', async () => {
    uploadAnswer = () => fail(400, 'That image could not be read. Send a PNG, JPEG, WebP or GIF.')
    const d = await openOne()
    choose(d, png('one.png'), png('two.png'))
    fireEvent.click(sendButton(d))
    const block = await within(d).findByRole('group', { name: STUCK_PICTURES })
    expect(within(block).getByRole('alert').textContent).toBe(`${REPLY_WENT} 2 pictures didn’t upload.`)
    fireEvent.click(within(block).getByRole('button', { name: 'Remove one.png' }))
    expect(within(block).getByRole('alert').textContent).toBe(`${REPLY_WENT} One picture didn’t upload.`)
    expect(document.activeElement).toBe(within(block).getByRole('button', { name: 'Try again' }))
    fireEvent.click(within(block).getByRole('button', { name: 'Remove two.png' }))
    expect(stuckBlock(d)).toBeNull()
    expect(document.activeElement).toBe(replyBox(d))
    expect(URL.revokeObjectURL.mock.calls.map(c => c[0])).toEqual(['blob:one.png', 'blob:two.png'])
    expect(replies()).toHaveLength(1)
  })

  it('a reply that did not send keeps its pictures under the box and uploads nothing', async () => {
    replyAnswer = () => fail(500)
    const d = await openOne()
    choose(d, png('one.png'))
    fireEvent.click(sendButton(d))
    expect(await within(d).findByText('The reply didn’t send. It is still in the box.')).toBeInTheDocument()
    expect([uploads, chosen(d), stuckBlock(d)]).toEqual([[], ['one.png'], null])
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
    // He presses again and it goes, pictures and all: one reply is stored.
    replyAnswer = storesIt
    fireEvent.click(sendButton(d))
    await waitFor(() => expect(under(d, PICTURE_ONLY_WORDS)).toHaveLength(1))
    expect(calls).toEqual(['reply', 'reply', 'upload one.png'])
  })

  it('an answer that names no reply leaves the pictures in the box, and says so', async () => {
    replyAnswer = () => ok({ ok: true })
    const d = await openOne()
    write(d, 'Press this button.')
    choose(d, png('one.png'))
    fireEvent.click(sendButton(d))
    await waitFor(() => expect(refusal(d)).toBe(PICTURES_LEFT))
    expect([uploads, chosen(d), replyBox(d).value]).toEqual([[], ['one.png'], ''])
  })

  it('a note takes no picture: none is offered, pasted or dropped there, and the ones chosen for a reply wait', async () => {
    const d = await openOne()
    choose(d, png('for-them.png'))
    modeTab(d, 'Internal note')
    expect(addButton(d)).toBeNull()
    expect(within(d).queryByLabelText(CHOOSE_PICTURES)).toBeNull()
    expect(chosen(d)).toEqual([])
    const note = within(d).getByLabelText('Internal note')
    expect(fire(note, 'paste', { clipboardData: clip({ files: [png('pasted.png')] }) }).defaultPrevented).toBe(false)
    const dt = carried([png('dropped.png')])
    fire(note, 'dragenter', { dataTransfer: dt })
    expect(d.querySelector('[data-picture-drop]')).toBeNull()
    fire(note, 'dragover', { dataTransfer: dt })
    expect(dt.dropEffect).toBe('none')                          // the "no" cursor
    expect(fire(note, 'drop', { dataTransfer: dt }).defaultPrevented).toBe(true)   // refused, and it still never opens in the tab
    expect(within(d).getByRole('button', { name: 'Add note' })).toBeDisabled()     // pictures do not make a note sendable

    fireEvent.change(note, { target: { value: 'Safari again' } })
    fireEvent.click(within(d).getByRole('button', { name: 'Add note' }))
    await within(d).findByText('Safari again')
    expect(replies().map(p => p.body)).toEqual([{ message: 'Safari again', note: true, resolve: false, seen_message_id: 'm3' }])
    expect(uploads).toEqual([])                                 // ⛔ a member lists every picture of their conversation
    modeTab(d, 'Reply to member')
    expect(chosen(d)).toEqual(['for-them.png'])
  })

  it('the kept draft stays words only, and closing the drawer lets the previews go', async () => {
    const d = await openOne()
    choose(d, png('one.png'))
    expect(localStorage.getItem(DRAFTS_KEY)).toBeNull()         // pictures alone are no draft
    write(d, 'Half a reply')
    await waitFor(() => expect(JSON.parse(localStorage.getItem(DRAFTS_KEY)).drafts.t1.text).toBe('Half a reply'))
    expect(localStorage.getItem(DRAFTS_KEY)).not.toMatch(/one\.png|blob:/)
    fireEvent.click(closeX(d))
    await gone()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:one.png')
    // Opened again: the words are back, the picture is not (a file is not kept on the device).
    const again = await openRow()
    expect([replyBox(again).value, chosen(again)]).toEqual(['Half a reply', []])
  })
})

// ── 3 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe('3. a row says how many pictures its conversation holds', () => {
  it('a paperclip and the count in the grey line, named for a screen reader; nothing for none', async () => {
    tickets = [
      oneRow({ id: 't1', subject: 'Two here', picture_count: 2 }), oneRow({ id: 't2', subject: 'One here', picture_count: 1 }),
      oneRow({ id: 't3', subject: 'None here', picture_count: 0 }), oneRow({ id: 't4', subject: 'An older server' }),
    ]
    renderInbox()
    const two = await screen.findByRole('button', { name: 'Open: Two here, 2 pictures' })
    const mark = within(two).getByRole('img', { name: '2 pictures' })
    expect([mark.textContent, mark.title]).toEqual(['2', '2 pictures'])
    expect(mark.querySelector('svg')).not.toBeNull()
    // In the small grey line, after the count of messages.
    expect(mark.parentElement.textContent).toBe('sam@local.dev2 messages2')
    const one = screen.getByRole('button', { name: 'Open: One here, 1 picture' })
    expect(within(one).getByRole('img', { name: '1 picture' }).textContent).toBe('1')
    for (const name of ['Open: None here', 'Open: An older server']) {
      expect(screen.getByRole('button', { name }).querySelector('[data-pictures]')).toBeNull()
    }
    expect([pictureCount(1), pictureCount(2), pictureCount(12)]).toEqual(['1 picture', '2 pictures', '12 pictures'])
  })
})

// ── 4 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe('4. the open drawer holds the first-run stage, so the one-time "Meet Compass" card waits', () => {
  it('held from the moment a conversation opens, and let go when it closes', async () => {
    renderInbox()
    const row = await screen.findByRole('button', { name: /^Open: Chart froze/ })
    expect(isFirstRunStageHeld()).toBe(false)                   // the list alone holds nothing
    fireEvent.click(row)
    await screen.findByRole('dialog', { name: 'Conversation' })
    expect(isFirstRunStageHeld()).toBe(true)                    // before the conversation has even loaded
    const d = await openRow()
    expect(isFirstRunStageHeld()).toBe(true)
    fireEvent.click(closeX(d))
    await gone()
    expect(isFirstRunStageHeld()).toBe(false)
  })

  it('let go by Escape, and when the page goes away with a conversation still open', async () => {
    const view = renderInbox()
    const d = await openRow()
    fireEvent.keyDown(d, { key: 'Escape' })
    await gone()
    expect(isFirstRunStageHeld()).toBe(false)
    await openRow()
    expect(isFirstRunStageHeld()).toBe(true)
    view.unmount()
    expect(isFirstRunStageHeld()).toBe(false)
  })
})

// ── 5 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe('5. the line about a reply’s email is there as soon as the reply is', () => {
  const lineUnder = (d, words) => within(d).getByText(words).closest('li').querySelector('[data-reply-email]')
  const looks = (timers) => timers.mock.calls.filter(c => c[1] === EMAIL_LOOK_AGAIN_MS).length
  const sendEnds = (email) => {
    threads = { ...threads, t1: { ...threads.t1, messages: threads.t1.messages.map(m => (m.id === 'm9' ? { ...m, email } : m)) } }
  }

  it('"on its way" on the first read after sending, then "Emailed" after one more look a moment later', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const timers = vi.spyOn(globalThis, 'setTimeout')
    emailOf = 'pending'                                         // the send has not ended when the drawer reads the reply
    const d = await openOne()
    expect(looks(timers)).toBe(0)
    write(d, 'Try it now, please.')
    fireEvent.click(sendButton(d))
    await within(d).findByText('Try it now, please.')
    expect(lineUnder(d, 'Try it now, please.').textContent).toBe(EMAIL_PENDING)
    await waitFor(() => expect(looks(timers)).toBe(1))          // one look is set, sooner than the one every four seconds
    expect(EMAIL_LOOK_AGAIN_MS).toBeLessThan(4000)

    sendEnds('sent')
    const reads = threadReads()
    await act(async () => { vi.advanceTimersByTime(EMAIL_LOOK_AGAIN_MS) })
    await waitFor(() => expect(lineUnder(d, 'Try it now, please.').textContent).toBe(EMAILED))
    expect(threadReads()).toBeGreaterThan(reads)
    expect(looks(timers)).toBe(1)                               // it is known now: no further look is set
  })

  it('a send that is still going after that look is not asked about again and again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const timers = vi.spyOn(globalThis, 'setTimeout')
    emailOf = 'pending'
    const d = await openOne()
    write(d, 'Try it now, please.')
    fireEvent.click(sendButton(d))
    await within(d).findByText('Try it now, please.')
    await waitFor(() => expect(looks(timers)).toBe(1))
    const reads = threadReads()
    await act(async () => { vi.advanceTimersByTime(EMAIL_LOOK_AGAIN_MS) })
    await waitFor(() => expect(threadReads()).toBeGreaterThan(reads))
    expect(lineUnder(d, 'Try it now, please.').textContent).toBe(EMAIL_PENDING)
    await act(async () => { vi.advanceTimersByTime(EMAIL_LOOK_AGAIN_MS) })
    expect(looks(timers)).toBe(1)                               // the look every four seconds finds how it ended
  })

  it('no look while the tab is hidden, and none for a reply whose email had gone by the first read', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const timers = vi.spyOn(globalThis, 'setTimeout')
    const d = await openOne()
    write(d, 'It is fixed now.')
    fireEvent.click(sendButton(d))                              // emailOf is 'sent'
    await within(d).findByText('It is fixed now.')
    expect(lineUnder(d, 'It is fixed now.').textContent).toBe(EMAILED)
    expect(looks(timers)).toBe(0)

    // A reply read while its email is on its way, in a tab nobody is looking at.
    sendEnds('pending')
    await act(async () => { vi.advanceTimersByTime(4000) })      // the look every four seconds brings it
    await waitFor(() => expect(lineUnder(d, 'It is fixed now.').textContent).toBe(EMAIL_PENDING))
    await waitFor(() => expect(looks(timers)).toBe(1))
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    const reads = threadReads()
    await act(async () => { vi.advanceTimersByTime(EMAIL_LOOK_AGAIN_MS) })
    expect(threadReads()).toBe(reads)
  })
})


// ── 6 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe('6. while a reply and its pictures are going (found by a second reader of the code, 2026-12-27)', () => {
  /** An answer the test lets go of: the server holds it until then. */
  const held = () => { let go; const wait = new Promise((resolve) => { go = resolve }); return { wait, go } }
  const said = (d) => d.querySelector('[data-pictures-said]')?.textContent ?? null

  it('⛔ a picture taken out while the reply is being sent is not sent behind his back: Remove waits', async () => {
    const d = await openOne()
    write(d, 'Here is where')
    choose(d, png('a.png'), png('b.png'))
    // CONTROL: before the press, Remove takes one out
    choose(d, png('c.png'))
    fireEvent.click(within(d).getByRole('button', { name: 'Remove c.png' }))
    expect(chosen(d)).toEqual(['a.png', 'b.png'])
    const gate = held()
    replyAnswer = async (u, body) => { await gate.wait; return storesIt(u, body) }
    fireEvent.click(sendButton(d))
    const remove = within(d).getByRole('button', { name: 'Remove b.png' })
    await waitFor(() => expect(remove).toHaveAttribute('aria-disabled', 'true'))
    fireEvent.click(remove)
    expect(chosen(d)).toEqual(['a.png', 'b.png'])          // what the strip shows is what goes
    await act(async () => { gate.go() })
    await waitFor(() => expect(uploads.map(u => u.name)).toEqual(['a.png', 'b.png']))
    await waitFor(() => expect(chosen(d)).toEqual([]))
    expect(under(d, 'Here is where')).toHaveLength(2)
  })

  it('⛔ the drawer stays while pictures go up: Escape, the X and the dimmed page wait, and a line says why', async () => {
    const d = await openOne()
    write(d, 'Here is where')
    choose(d, png('a.png'))
    const gate = held()
    uploadAnswer = async (u, file) => { await gate.wait; return storesPicture(u, file) }
    fireEvent.click(sendButton(d))
    await waitFor(() => expect(uploads).toHaveLength(1))
    expect(within(d).getByRole('button', { name: 'Sending pictures…' })).toBeInTheDocument()
    fireEvent.keyDown(d, { key: 'Escape' })
    expect(screen.getByRole('dialog', { name: 'Conversation' })).toBe(d)
    expect(said(d)).toBe(PICTURES_GOING)
    fireEvent.click(closeX(d))
    fireEvent.click(d.previousElementSibling)             // the dimmed page behind the drawer
    expect(screen.getByRole('dialog', { name: 'Conversation' })).toBe(d)
    await act(async () => { gate.go() })
    await waitFor(() => expect(under(d, 'Here is where')).toHaveLength(1))
    expect(said(d)).toBeNull()                             // the line leaves with the wait
    fireEvent.click(closeX(d))
    await gone()
  })

  it('CONTROL: with no picture going, Escape closes the drawer at once, also while the words are being sent', async () => {
    const d = await openOne()
    write(d, 'Here is where')
    const gate = held()
    replyAnswer = async (u, body) => { await gate.wait; return storesIt(u, body) }
    fireEvent.click(sendButton(d))
    fireEvent.keyDown(d, { key: 'Escape' })
    await gone()
    await act(async () => { gate.go() })
  })

  it('a picture the server will not take says why beside its name, in the server’s words', async () => {
    const d = await openOne()
    write(d, 'Here is where')
    choose(d, png('big.png'), png('fine.png'))
    uploadAnswer = (u, file) => (file.name === 'big.png' ? fail(400, 'Image must be under 5 MB') : storesPicture(u, file))
    fireEvent.click(sendButton(d))
    await waitFor(() => expect(stuckBlock(d)).toBeTruthy())
    const why = () => stuckBlock(d)?.querySelector('[data-picture-why]')?.textContent ?? null
    expect(why()).toBe('Image must be under 5 MB')
    expect(within(stuckBlock(d)).getByText('big.png')).toBeInTheDocument()
    expect(under(d, 'Here is where')).toHaveLength(1)      // the other one went
    // the hourly limit, in our words (the server's own are a rate, not a sentence)
    uploadAnswer = () => fail(429, 'Rate limit exceeded: 60 per 1 hour')
    fireEvent.click(within(stuckBlock(d)).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(why()).toBe(TOO_MANY_UPLOADS))
    // a try the connection lost has no reason to give: the line goes, the picture stays
    uploadAnswer = () => { throw new TypeError('Failed to fetch') }
    fireEvent.click(within(stuckBlock(d)).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(why()).toBeNull())
    expect(within(stuckBlock(d)).getByText('big.png')).toBeInTheDocument()
  })

  it('which refusals are said: the server’s sentence for a 400 or 413, ours for the limit, nothing for the rest', () => {
    expect(pictureRefusal({ status: 400, detail: 'Image must be under 5 MB' })).toBe('Image must be under 5 MB')
    expect(pictureRefusal({ status: 413, detail: ' Too large ' })).toBe('Too large')
    expect(pictureRefusal({ status: 429, detail: 'Rate limit exceeded: 60 per 1 hour' })).toBe(TOO_MANY_UPLOADS)
    expect(pictureRefusal({ status: 400, detail: [{ msg: 'field required' }] })).toBe('')
    expect(pictureRefusal({ status: 401, detail: 'Not authenticated' })).toBe('')
    expect(pictureRefusal({ status: 500, detail: 'Internal Server Error' })).toBe('')
    expect(pictureRefusal()).toBe('')
  })

  it('a picture stuck beside the box cannot be taken out while it is being tried again', async () => {
    const d = await openOne()
    write(d, 'Here is where')
    choose(d, png('a.png'))
    uploadAnswer = () => fail(500, 'boom')
    fireEvent.click(sendButton(d))
    await waitFor(() => expect(stuckBlock(d)).toBeTruthy())
    const gate = held()
    uploadAnswer = async (u, file) => { await gate.wait; return storesPicture(u, file) }
    fireEvent.click(within(stuckBlock(d)).getByRole('button', { name: 'Try again' }))
    const remove = within(stuckBlock(d)).getByRole('button', { name: 'Remove a.png' })
    await waitFor(() => expect(remove).toHaveAttribute('aria-disabled', 'true'))
    fireEvent.click(remove)
    expect(within(stuckBlock(d)).getByText('a.png')).toBeInTheDocument()
    fireEvent.keyDown(d, { key: 'Escape' })                // ...and the drawer waits for it here too
    expect(said(d)).toBe(PICTURES_GOING)
    await act(async () => { gate.go() })
    await waitFor(() => expect(stuckBlock(d)).toBeNull())
    expect(said(d)).toBe(PICTURES_ADDED)
    expect(under(d, 'Here is where')).toHaveLength(1)
  })

  it('a picture the member deleted, or one that came late, is read again at the next look (the count is the server’s)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    threads = { t1: { ...threadOf(), ticket: { ...threadOf().ticket, attachment_count: 1 } } }
    shots = [{ id: 'a1', message_id: 'm1', filename: 'a1.webp', url: '/api/auth/tickets/t1/attachments/a1.webp' }]
    const d = await openOne()
    await waitFor(() => expect(under(d, 'It froze')).toHaveLength(1))
    const reads = () => gets.filter(u => u === '/api/auth/tickets/t1/attachments').length
    const before = reads()
    await act(async () => { vi.advanceTimersByTime(4000) })
    expect(reads()).toBe(before)                           // CONTROL: the same count, nothing is read again
    shots = []
    threads = { t1: { ...threads.t1, ticket: { ...threads.t1.ticket, attachment_count: 0 } } }
    await act(async () => { vi.advanceTimersByTime(4000) })
    await waitFor(() => expect(under(d, 'It froze')).toHaveLength(0))
    expect(reads()).toBe(before + 1)
  })
})
