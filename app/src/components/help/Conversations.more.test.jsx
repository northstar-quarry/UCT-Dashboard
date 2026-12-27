// The member's conversations inside the report panel, second sitting (2026-12-26): the newest twenty and "Show more",
// one way of saying a time, a reply that arrives while a conversation is open, one word for a picture, a send while
// signed out, a picture that did not upload, and pictures pasted or dropped. Conversations.test.jsx holds the rest.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Conversations from './Conversations'
import { replyDraft, resetDrafts } from './reportDraft'
import { pointer, restorePointer, supportServer } from './testing/supportServer'

const SIGNED_OUT = 'You are signed out. Sign in again, then press Send. Your words are kept.'
const NEW_REPLY_SAID = 'New reply from support'
const STUCK = 'Pictures that didn’t upload'

const T1 = () => ({
  id: 't1', kind: 'problem', public_no: 1042, subject: 'Chart is blank', status: 'open', status_word: 'We replied',
  unread: 0, last_sender: 'admin', created_at: '2026-12-25 10:00:00', updated_at: '2026-12-25 11:00:00',
  admin_seen_at: '2026-12-25 10:30:00', rating: null,
})
const THREAD1 = (ticket = {}) => ({
  ticket: { ...T1(), ...ticket },
  messages: [
    { id: 'm1', sender_role: 'member', message: 'It froze.\n\n```diagnostics\npage: /charts\n```', created_at: '2026-12-25 10:00:00' },
    { id: 'm2', sender_role: 'admin', display_name: 'Ana', message: 'Try it now.', created_at: '2026-12-25 11:00:00' },
  ],
})
const fromUs = (id, message) => ({ id, sender_role: 'admin', display_name: 'Ana', message, created_at: '2026-12-25 12:30:00' })
/** `n` reports, newest first, as the server lists them. */
const MANY = (n) => Array.from({ length: n }, (_, i) => ({ ...T1(), id: `t${i + 1}`, public_no: 2000 - i, subject: `Report number ${i + 1}`, unread: 0 }))

function Harness(props) {
  const [head, setHead] = useState({ title: '', onBack: null })
  return (
    <div role="dialog" aria-label={head.title || 'untitled'}>
      {head.onBack ? <button type="button" onClick={head.onBack}>Back to your reports</button> : null}
      <Conversations layout="card" onHead={setHead} {...props} />
    </div>
  )
}
const dialog = () => screen.getByRole('dialog')
const row = (id) => document.querySelector(`[data-ticket="${id}"]`)
const rowIds = () => [...document.querySelectorAll('[data-ticket]')].map((el) => el.getAttribute('data-ticket'))
const more = () => document.querySelector('[data-report-more]')
const replyBox = () => screen.getByRole('textbox', { name: 'Your reply' })
const sendReply = () => document.querySelector('[data-thread-send]')
const messages = () => screen.getByRole('region', { name: 'Report 1042' })
const jump = () => document.querySelector('[data-thread-jump]')
const newSaid = () => document.querySelector('[data-thread-new]').textContent
const stuck = () => screen.queryByRole('group', { name: STUCK })
const fileInput = () => document.querySelector('[data-report-page="thread"] input[type="file"]')
const choose = (...files) => fireEvent.change(fileInput(), { target: { files } })
const thumbs = () => [...document.querySelectorAll('button[aria-label^="Remove "]')].map((b) => b.getAttribute('aria-label'))
const png = (name = 'mine.png') => new File(['raw'], name, { type: 'image/png' })
const realTimeout = globalThis.setTimeout     // the real one, for the one test that turns every clock by hand
async function openThread(id = 't1') {
  await waitFor(() => expect(row(id)).toBeTruthy())
  fireEvent.click(row(id))
  await screen.findByRole('list', { name: 'Messages' })
}
/** The scroll region as a browser would measure it (jsdom lays nothing out). */
function measured(el, box) {
  let top = 0
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => box.content })
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => box.window })
  Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => top, set: (v) => { top = v } })
}
const scrollTo = (el, top) => { el.scrollTop = top; fireEvent.scroll(el) }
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
let urls

beforeEach(() => {
  resetDrafts()
  localStorage.clear()
  pointer(true)
  urls = { made: 0, gone: [] }
  URL.createObjectURL = vi.fn(() => { urls.made += 1; return `blob:reply-${urls.made}` })
  URL.revokeObjectURL = vi.fn((u) => { urls.gone.push(u) })
})
afterEach(() => {
  cleanup()
  restorePointer()
  delete URL.createObjectURL
  delete URL.revokeObjectURL
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('the list: the newest twenty, then more', () => {
  it('shows twenty; "Show more" brings twenty more each press, and the first of them takes focus', async () => {
    supportServer({ tickets: MANY(45) })
    render(<Harness />)
    await waitFor(() => expect(rowIds()).toHaveLength(20))
    expect(rowIds()[0]).toBe('t1')
    expect(rowIds()[19]).toBe('t20')
    expect(more().textContent).toBe('Show more')
    fireEvent.click(more())
    expect(rowIds()).toHaveLength(40)
    expect(document.activeElement).toBe(row('t21'))          // where the new ones start, not the button that moved away
    fireEvent.click(more())
    expect(rowIds()).toHaveLength(45)
    expect(document.activeElement).toBe(row('t41'))
    expect(more()).toBeNull()                                // nothing more to show: the button has gone
  })

  it('twenty or fewer: no button, and the link in the foot reads as it always did', async () => {
    supportServer({ tickets: MANY(20) })
    render(<Harness />)
    await waitFor(() => expect(rowIds()).toHaveLength(20))
    expect(more()).toBeNull()
    expect(screen.getByRole('link', { name: 'Open the Support page' }).getAttribute('href')).toBe('/support')
    expect(screen.queryByRole('link', { name: 'See all on the Support page' })).toBeNull()
  })

  it('more than twenty: the link reads "See all on the Support page", and goes there through the app', async () => {
    supportServer({ tickets: MANY(21) })
    const onNavigate = vi.fn()
    const onClose = vi.fn()
    render(<Harness onNavigate={onNavigate} onClose={onClose} />)
    await waitFor(() => expect(rowIds()).toHaveLength(20))
    const link = screen.getByRole('link', { name: 'See all on the Support page' })
    expect(link.getAttribute('href')).toBe('/support')
    expect(screen.getAllByRole('link')).toHaveLength(1)      // one link, whose words change: not two that go to one place
    link.addEventListener('click', (e) => e.preventDefault())
    fireEvent.click(link)
    expect(onNavigate).toHaveBeenCalledWith('/support')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('the list is as long as it was when the member comes back from a conversation', async () => {
    supportServer({ tickets: MANY(45), threads: { t25: { ...THREAD1(), ticket: { ...T1(), id: 't25', public_no: 1976 } } } })
    render(<Harness />)
    await waitFor(() => expect(rowIds()).toHaveLength(20))
    fireEvent.click(more())
    fireEvent.click(row('t25'))
    await screen.findByRole('list', { name: 'Messages' })
    fireEvent.click(screen.getByRole('button', { name: 'Back to your reports' }))
    await waitFor(() => expect(rowIds()).toHaveLength(40))
    expect(document.activeElement).toBe(row('t25'))
  })

  it('the button in the foot reads "New report" and opens the form', async () => {
    supportServer({ tickets: [] })
    const onWrite = vi.fn()
    render(<Harness onWrite={onWrite} />)
    fireEvent.click(await screen.findByRole('button', { name: 'New report' }))
    expect(onWrite).toHaveBeenCalledWith('problem')
    expect(screen.queryByRole('button', { name: 'Report a problem' })).toBeNull()
  })

  it('a file dropped on the list is refused, and never opens in the tab', async () => {
    supportServer({ tickets: MANY(2) })
    render(<Harness />)
    await waitFor(() => expect(rowIds()).toHaveLength(2))
    const dt = carried()
    fire(row('t1'), 'dragenter', { dataTransfer: dt })
    fire(row('t1'), 'dragover', { dataTransfer: dt })
    expect(dt.dropEffect).toBe('none')
    expect(dialog().hasAttribute('data-report-drop')).toBe(false)
    expect(fire(row('t1'), 'drop', { dataTransfer: dt }).defaultPrevented).toBe(true)
  })
})

describe('times are said one way', () => {
  it('a row, a message and "Opened": the short word, with the exact date and time behind it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-25T12:00:00Z'))
    supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    render(<Harness />)
    await waitFor(() => expect(row('t1')).toBeTruthy())
    const when = row('t1').querySelector('time[data-support-time]')
    expect(when.textContent).toBe('1h ago')
    expect(when.getAttribute('datetime')).toBe('2026-12-25T11:00:00.000Z')
    expect(when.getAttribute('title')).toMatch(/Dec 25, 2026/)
    fireEvent.click(row('t1'))
    const list = await screen.findByRole('list', { name: 'Messages' })
    const opened = messages().querySelector('time[data-support-time]')
    expect(opened.textContent).toBe('Opened 2h ago')
    const [mine, ours] = within(list).getAllByRole('listitem')
    expect(mine.querySelector('time[data-support-time]').textContent).toBe('2h ago')
    expect(ours.querySelector('time[data-support-time]').textContent).toBe('1h ago')
  })

  it('a week on it is a date, and a stamp that cannot be read draws no time at all', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-25T12:00:00Z'))
    supportServer({ tickets: [{ ...T1(), updated_at: '2026-12-10 09:00:00' }, { ...T1(), id: 't2', updated_at: 'soon' }] })
    render(<Harness />)
    await waitFor(() => expect(row('t2')).toBeTruthy())
    expect(row('t1').querySelector('time').textContent).toBe('Dec 10')
    expect(row('t2').querySelector('time')).toBeNull()
    expect(row('t2').textContent).not.toMatch(/—|Invalid|NaN/)
  })
})

describe('a reply that arrives while the conversation is open', () => {
  /** A conversation open with its poll on a clock the test turns. */
  async function openOnClock(box) {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const s = supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    render(<Harness />)
    await openThread()
    measured(messages(), box)
    return s
  }
  const arrives = async (s, id, words) => {
    s.threads.t1.messages.push(fromUs(id, words))
    await act(async () => { vi.advanceTimersByTime(5000) })
    await screen.findByText(words)
  }

  // 2026-12-27: we can attach a picture to a reply. It goes up a moment after the reply, so it arrives with no new
  // message and no change of status: the conversation says how many pictures it holds, and that is what is watched.
  it('a picture that arrives after its reply is there at the next look, and nothing is announced', async () => {
    const s = await openOnClock({ content: 1000, window: 300 })
    const shots = () => messages().querySelectorAll('button[aria-expanded] img').length
    const reads = () => s.calls.filter((c) => c.url === '/api/auth/tickets/t1/attachments').length
    expect(shots()).toBe(0)
    const before = reads()
    await act(async () => { vi.advanceTimersByTime(5000) })
    expect(reads()).toBe(before)                       // CONTROL: nothing changed, the pictures are not read again
    s.atts.t1 = [{ id: 'a9', message_id: 'm2', url: '/api/auth/tickets/t1/attachments/a9', filename: 'where-to-press.png' }]
    s.threads.t1.ticket.attachment_count = 1
    await act(async () => { vi.advanceTimersByTime(5000) })
    await waitFor(() => expect(shots()).toBe(1))
    expect(newSaid()).toBe('')
    expect(jump()).toBeNull()
  })

  it('is said to a screen reader, politely, in a line that was already there', async () => {
    const s = await openOnClock({ content: 1000, window: 300 })
    const line = document.querySelector('[data-thread-new]')
    expect(line.getAttribute('role')).toBe('status')
    expect(line.textContent).toBe('')
    await arrives(s, 'm3', 'Any better?')
    expect(document.querySelector('[data-thread-new]')).toBe(line)
    expect(line.textContent).toBe(NEW_REPLY_SAID)
  })

  it('at the newest message (within about 80 px of it): the conversation follows the reply down, and no button shows', async () => {
    const box = { content: 1000, window: 300 }
    const s = await openOnClock(box)
    scrollTo(messages(), 630)                       // 70 px short of the end
    box.content = 1100
    await arrives(s, 'm3', 'Any better?')
    expect(messages().scrollTop).toBe(1100)
    expect(jump()).toBeNull()
  })

  it('⛔ reading further up: nothing moves; a "New reply" button takes the member there, and goes', async () => {
    const box = { content: 1000, window: 300 }
    const s = await openOnClock(box)
    scrollTo(messages(), 100)
    box.content = 1100
    await arrives(s, 'm3', 'Any better?')
    expect(messages().scrollTop).toBe(100)          // what they were reading is still under their eyes
    expect(newSaid()).toBe(NEW_REPLY_SAID)
    expect(jump().textContent).toBe('New reply')
    expect(jump().tagName).toBe('BUTTON')
    fireEvent.click(jump())
    expect(messages().scrollTop).toBe(1100)
    expect(jump()).toBeNull()
    expect(document.activeElement).toBe(replyBox()) // the button went: focus is not left on the page behind
  })

  it('on a touch screen the button leaves focus on the messages (no keyboard comes up)', async () => {
    pointer(false)
    const box = { content: 1000, window: 300 }
    const s = await openOnClock(box)
    scrollTo(messages(), 100)
    await arrives(s, 'm3', 'Any better?')
    fireEvent.click(jump())
    expect(document.activeElement).toBe(messages())
    expect(jump()).toBeNull()
  })

  it('a member who scrolls down to it themselves no longer needs the button', async () => {
    const box = { content: 1000, window: 300 }
    const s = await openOnClock(box)
    scrollTo(messages(), 100)
    await arrives(s, 'm3', 'Any better?')
    expect(jump()).toBeTruthy()
    scrollTo(messages(), 400)                       // still 300 px short
    expect(jump()).toBeTruthy()
    scrollTo(messages(), 660)
    expect(jump()).toBeNull()
  })

  it('⛔ ... and when the button held focus as it went, focus is on the messages, never on the page under the panel', async () => {
    const box = { content: 1000, window: 300 }
    const s = await openOnClock(box)
    scrollTo(messages(), 100)
    await arrives(s, 'm3', 'Any better?')
    jump().focus()
    scrollTo(messages(), 700)
    expect(jump()).toBeNull()
    expect(document.activeElement).toBe(messages())
  })

  it('a second reply while the button shows keeps one button, and keeps the member\'s place', async () => {
    const box = { content: 1000, window: 300 }
    const s = await openOnClock(box)
    scrollTo(messages(), 100)
    await arrives(s, 'm3', 'Any better?')
    await arrives(s, 'm4', 'Try a reload.')
    expect(document.querySelectorAll('[data-thread-jump]')).toHaveLength(1)
    expect(messages().scrollTop).toBe(100)
  })

  it('the member\'s own reply always goes to the newest message, and is not announced as ours', async () => {
    const box = { content: 1000, window: 300 }
    await openOnClock(box)
    scrollTo(messages(), 100)
    box.content = 1100
    fireEvent.change(replyBox(), { target: { value: 'Still blank' } })
    fireEvent.click(sendReply())
    await screen.findByText('Still blank')
    expect(messages().scrollTop).toBe(1100)
    expect(newSaid()).toBe('')
    expect(jump()).toBeNull()
  })

  it('opening a conversation says nothing and shows no button: every message in it is already there', async () => {
    await openOnClock({ content: 1000, window: 300 })
    expect(newSaid()).toBe('')
    expect(jump()).toBeNull()
  })

  it('the line is taken back after a moment, so the next reply is a change a screen reader says again', async () => {
    // every clock is the test's here, so nothing below may wait the Testing Library way (it waits on a real timer)
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
    const turn = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    const until = async (check) => {
      for (let i = 0; i < 50; i += 1) {
        try { return check() } catch { await act(async () => { await new Promise((r) => { realTimeout(r, 10) }) }) }
      }
      return check()
    }
    const s = supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    render(<Harness />)
    await until(() => expect(row('t1')).toBeTruthy())
    fireEvent.click(row('t1'))
    await until(() => screen.getByRole('list', { name: 'Messages' }))
    s.threads.t1.messages.push(fromUs('m3', 'Any better?'))
    await turn(5000)
    await until(() => screen.getByText('Any better?'))
    expect(newSaid()).toBe(NEW_REPLY_SAID)
    await turn(4500)
    expect(newSaid()).toBe('')
    s.threads.t1.messages.push(fromUs('m4', 'Try a reload.'))
    await turn(5000)
    await until(() => screen.getByText('Try a reload.'))
    expect(newSaid()).toBe(NEW_REPLY_SAID)
  })
})

describe('one word for a picture', () => {
  it('what the report carried about the page folds away under "What we sent"', async () => {
    supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    render(<Harness />)
    await openThread()
    expect(screen.queryByRole('button', { name: 'Diagnostic info' })).toBeNull()
    const fold = screen.getByRole('button', { name: 'What we sent' })
    fireEvent.click(fold)
    expect(fold.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('page: /charts')).toBeTruthy()
  })

  it('the paperclip is named for what it takes and how; the picker behind it is named too', async () => {
    supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    render(<Harness />)
    await openThread()
    const attach = screen.getByRole('button', { name: 'Add pictures: choose, drop or paste images' })
    expect(attach.getAttribute('title')).toBe('Add pictures')
    expect(fileInput().getAttribute('aria-label')).toBe('Add pictures')
    const open = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
    fireEvent.click(attach)
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('too many says "Up to 5 pictures."; a reply that is only a picture is stored as "(picture attached)"', async () => {
    const s = supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    render(<Harness />)
    await openThread()
    choose(png('1.png'), png('2.png'), png('3.png'), png('4.png'), png('5.png'), png('6.png'))
    expect(screen.getByRole('alert').textContent).toBe('Up to 5 pictures.')
    expect(thumbs()).toHaveLength(5)
    fireEvent.click(sendReply())
    await screen.findByText('(picture attached)')
    expect(s.posts(/messages$/).map((c) => c.body.message)).toEqual(['(picture attached)'])
    await waitFor(() => expect(s.uploads).toHaveLength(5))
  })

  it('⛔ a conversation never says "screenshot": not in its words, its names or its hover lines', async () => {
    supportServer({
      tickets: [T1()], threads: { t1: THREAD1() },
      atts: { t1: [{ id: 'a1', message_id: 'm1', url: '/api/auth/attachments/a1', filename: 'shot.png' }] },
    })
    render(<Harness />)
    await openThread()
    await screen.findByRole('button', { name: 'Picture shot.png' })
    choose(png('1.png'), png('2.png'), png('3.png'), png('4.png'), png('5.png'), png('6.png'))
    const page = document.querySelector('[data-report-page="thread"]')
    const said = [page.textContent, ...[...page.querySelectorAll('*')].flatMap((el) => [el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('placeholder')])]
      .filter(Boolean).join(' | ').replace(/shot\.png/g, '')
    expect(said).not.toMatch(/screenshot/i)
    expect(said).toMatch(/pictures/)
  })
})

describe('each box says which key sends', () => {
  it('with a keyboard the reply box says "Enter sends"; on a touch screen, where Enter is a new line, it says nothing', async () => {
    supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    const first = render(<Harness />)
    await openThread()
    expect(screen.getByText('Enter sends')).toBeTruthy()
    first.unmount()
    pointer(false)
    render(<Harness />)
    await openThread()
    expect(screen.queryByText('Enter sends')).toBeNull()
  })
})

describe('sending while signed out (401)', () => {
  it('a reply: it says so, instead of "didn’t send, try again", and the words stay in the box and as a draft', async () => {
    const s = supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    s.fail['POST /api/auth/tickets/t1/messages'] = { status: 401, body: { detail: 'Not authenticated' } }
    render(<Harness />)
    await openThread()
    fireEvent.change(replyBox(), { target: { value: 'Still blank' } })
    fireEvent.click(sendReply())
    expect((await screen.findByRole('alert')).textContent).toBe(SIGNED_OUT)
    expect(replyBox().value).toBe('Still blank')
    expect(replyDraft('t1')).toBe('Still blank')
    // signed in again (in another tab): the same press sends it
    delete s.fail['POST /api/auth/tickets/t1/messages']
    fireEvent.click(sendReply())
    expect(await screen.findByText('Still blank')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(replyBox().value).toBe('')
  })

  it('any other refusal keeps its own words', async () => {
    const s = supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    s.fail['POST /api/auth/tickets/t1/messages'] = { status: 500 }
    render(<Harness />)
    await openThread()
    fireEvent.change(replyBox(), { target: { value: 'Still blank' } })
    fireEvent.click(sendReply())
    expect((await screen.findByRole('alert')).textContent).toBe('Your reply didn’t send. Try again; it is still in the box.')
  })

  it('"Reopen" is a reply too: it says the same', async () => {
    const s = supportServer({ tickets: [T1()], threads: { t1: THREAD1({ status: 'resolved', status_word: 'Closed', resolved_by: 'member' }) } })
    s.fail['POST /api/auth/tickets/t1/messages'] = { status: 401 }
    render(<Harness />)
    await openThread()
    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }))
    expect((await screen.findByRole('alert')).textContent).toBe(SIGNED_OUT)
  })
})

describe('a picture that did not upload', () => {
  const UPLOAD = 'POST /api/auth/tickets/t1/messages/m3/attachments'
  /** A reply with pictures whose upload fails: the reply is m3. */
  async function sendWithFailingPictures(...files) {
    const s = supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    s.fail[UPLOAD] = { status: 500 }
    render(<Harness />)
    await openThread()
    choose(...files)
    fireEvent.change(replyBox(), { target: { value: 'Here it is' } })
    fireEvent.click(sendReply())
    await screen.findByText('Here it is')
    await waitFor(() => expect(stuck()).toBeTruthy())
    return s
  }

  it('⛔ is not thrown away: it waits with the reply box, with "Try again" and "Remove", and the reply itself went once', async () => {
    const s = await sendWithFailingPictures(png())
    expect(within(stuck()).getByRole('alert').textContent).toBe('One picture didn’t upload.')
    expect(within(stuck()).getByRole('button', { name: 'Try again' })).toBeTruthy()
    expect(within(stuck()).getByRole('button', { name: 'Remove' })).toBeTruthy()
    expect(stuck().querySelectorAll('img')).toHaveLength(1)
    expect(urls.gone).toEqual([])                         // still held: it is what "Try again" sends
    expect(thumbs()).toEqual([])                          // and it is no longer part of the next reply
    expect(replyBox().value).toBe('')
    expect(s.posts(/messages$/)).toHaveLength(1)
  })

  it('"Try again" puts it under the reply that was already sent: no new message', async () => {
    const s = await sendWithFailingPictures(png())
    delete s.fail[UPLOAD]
    fireEvent.click(within(stuck()).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(stuck()).toBeNull())
    expect(s.uploads).toEqual([{ ticket: 't1', message: 'm3', name: 'mine.png' }])
    expect(s.posts(/messages$/)).toHaveLength(1)
    expect(document.querySelector('[data-thread-heard]').textContent).toBe('Your picture was added to your reply.')
    // it shows under that reply, and the copy held for the retry is let go
    const mine = (await screen.findByRole('button', { name: 'Picture mine.png' })).closest('li')
    expect(within(mine).getByText('Here it is')).toBeTruthy()
    expect(urls.gone).toEqual(['blob:reply-1'])
    // the buttons that were pressed have gone: focus is still in the conversation
    expect(document.activeElement.closest('[data-report-page="thread"]')).toBeTruthy()
  })

  it('a try that fails again keeps it, and says so again', async () => {
    await sendWithFailingPictures(png())
    const before = within(stuck()).getByRole('alert')
    fireEvent.click(within(stuck()).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(within(stuck()).getByRole('alert')).not.toBe(before))   // a new line: it is read out again
    expect(within(stuck()).getByRole('alert').textContent).toBe('One picture didn’t upload.')
    expect(within(stuck()).getByRole('button', { name: 'Try again' })).toBeTruthy()
    expect(urls.gone).toEqual([])
  })

  it('of several, the ones that went are let go and the count is of the ones still waiting', async () => {
    const s = await sendWithFailingPictures(png('one.png'), png('two.png'))
    expect(within(stuck()).getByRole('alert').textContent).toBe('2 pictures didn’t upload.')
    // the next try: the first goes, the second does not
    const real = globalThis.fetch
    let tries = 0
    globalThis.fetch = vi.fn((url, init) => {
      if (init?.method === 'POST' && /\/attachments$/.test(url)) {
        tries += 1
        if (tries === 2) return Promise.resolve(new Response('{}', { status: 500 }))
      }
      return real(url, init)
    })
    delete s.fail[UPLOAD]
    fireEvent.click(within(stuck()).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(within(stuck()).getByRole('alert').textContent).toBe('One picture didn’t upload.'))
    expect(stuck().querySelectorAll('img')).toHaveLength(1)
    expect(s.uploads).toEqual([{ ticket: 't1', message: 'm3', name: 'one.png' }])
    expect(urls.gone).toEqual(['blob:reply-1'])
    await screen.findByRole('button', { name: 'Picture one.png' })
  })

  it('"Remove" lets it go: nothing more is sent, and focus stays in the conversation', async () => {
    const s = await sendWithFailingPictures(png())
    fireEvent.click(within(stuck()).getByRole('button', { name: 'Remove' }))
    expect(stuck()).toBeNull()
    expect(urls.gone).toEqual(['blob:reply-1'])
    expect(s.uploads).toEqual([])
    expect(s.posts(/messages$/)).toHaveLength(1)
    expect(document.activeElement.closest('[data-report-page="thread"]')).toBeTruthy()
  })

  it('the reply box stays the member\'s: the next reply goes by itself, and the waiting picture still belongs to the first', async () => {
    const s = await sendWithFailingPictures(png())
    fireEvent.change(replyBox(), { target: { value: 'And one more thing' } })
    fireEvent.click(sendReply())
    await screen.findByText('And one more thing')
    expect(stuck()).toBeTruthy()
    expect(s.uploads).toEqual([])                          // the new reply took no picture with it
    delete s.fail[UPLOAD]
    fireEvent.click(within(stuck()).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(stuck()).toBeNull())
    expect(s.uploads).toEqual([{ ticket: 't1', message: 'm3', name: 'mine.png' }])
    expect(s.posts(/messages$/)).toHaveLength(2)
  })

  it('while it tries, the buttons are off and still there', async () => {
    const s = await sendWithFailingPictures(png())
    const go = s.hold(UPLOAD)
    const again = within(stuck()).getByRole('button', { name: 'Try again' })
    fireEvent.click(again)
    await waitFor(() => expect(again.textContent).toBe('Trying again…'))
    expect(again.getAttribute('aria-disabled')).toBe('true')
    const remove = within(stuck()).getByRole('button', { name: 'Remove' })
    expect(remove.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(remove)
    expect(stuck()).toBeTruthy()                           // not while a try is on its way
    fireEvent.click(again)
    await act(async () => { go() })
    await waitFor(() => expect(again.textContent).toBe('Try again'))
    expect(s.posts(/attachments$/)).toHaveLength(2)        // the send, and one try: the second press sent nothing
  })

  it('leaving the conversation lets go of what was waiting', async () => {
    await sendWithFailingPictures(png())
    fireEvent.click(screen.getByRole('button', { name: 'Back to your reports' }))
    await waitFor(() => expect(row('t1')).toBeTruthy())
    expect(urls.gone).toEqual(['blob:reply-1'])
  })

  it('a server that gave the reply no id: the pictures stay in the box, for the next reply', async () => {
    const s = supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    const real = globalThis.fetch
    globalThis.fetch = vi.fn(async (url, init) => {
      const res = await real(url, init)
      return init?.method === 'POST' && /\/messages$/.test(url) ? new Response('{}', { status: 200 }) : res
    })
    render(<Harness />)
    await openThread()
    choose(png())
    fireEvent.change(replyBox(), { target: { value: 'Here it is' } })
    fireEvent.click(sendReply())
    expect((await screen.findByRole('alert')).textContent).toBe('One picture didn’t upload. It is still here for your next reply.')
    expect(thumbs()).toEqual(['Remove mine.png'])
    expect(stuck()).toBeNull()
    expect(s.uploads).toEqual([])
  })
})

describe('pictures pasted or dropped in a conversation', () => {
  async function opened() {
    const s = supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    render(<Harness />)
    await openThread()
    return s
  }

  it('a pasted picture goes to the reply box; pasted words are the box\'s own', async () => {
    await opened()
    const e = fire(replyBox(), 'paste', { clipboardData: clip({ files: [png()] }) })
    expect(e.defaultPrevented).toBe(true)
    expect(thumbs()).toEqual(['Remove mine.png'])
    const words = fire(replyBox(), 'paste', { clipboardData: clip({ text: 'Still blank' }) })
    expect(words.defaultPrevented).toBe(false)
    expect(thumbs()).toEqual(['Remove mine.png'])
  })

  it('dropped anywhere on the conversation, several at once; a file that is not an image says so', async () => {
    await opened()
    const list = screen.getByRole('list', { name: 'Messages' })
    const dt = carried([png('one.png'), png('two.png'), new File(['%PDF'], 'statement.pdf', { type: 'application/pdf' })])
    expect(fire(list, 'drop', { dataTransfer: dt }).defaultPrevented).toBe(true)
    expect(thumbs()).toEqual(['Remove one.png', 'Remove two.png'])
    expect(screen.getByRole('alert').textContent).toBe('Only images can be attached.')
  })

  it('a picture of a kind the server does not store (a phone HEIC) says so, and is not put in the reply', async () => {
    await opened()
    const dt = carried([new File(['heic'], 'phone.heic', { type: 'image/heic' }), png('fine.png')])
    fire(screen.getByRole('list', { name: 'Messages' }), 'drop', { dataTransfer: dt })
    expect(thumbs()).toEqual(['Remove fine.png'])
    expect(screen.getByRole('alert').textContent).toBe('That kind of picture can’t be attached. Use a PNG, JPEG, WebP or GIF.')
  })

  it('while files are over it the panel wears the outline and the reply box says "Drop the pictures here"', async () => {
    await opened()
    const line = () => document.querySelector('[data-thread-drop-line]')
    const dt = carried()
    fire(messages(), 'dragenter', { dataTransfer: dt })
    expect(dialog().hasAttribute('data-report-drop')).toBe(true)
    expect(line().textContent).toBe('Drop the pictures here')
    fire(messages(), 'dragover', { dataTransfer: dt })
    expect(dt.dropEffect).toBe('copy')
    fire(messages(), 'dragleave', { dataTransfer: dt })
    expect(dialog().hasAttribute('data-report-drop')).toBe(false)
    expect(line()).toBeNull()
  })

  it('a conversation that is still loading takes none, and the file still never opens in the tab', async () => {
    const s = supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    const go = s.hold('GET /api/auth/tickets/t1')
    render(<Harness />)
    await waitFor(() => expect(row('t1')).toBeTruthy())
    fireEvent.click(row('t1'))
    const page = await waitFor(() => { const el = document.querySelector('[data-report-page="thread"]'); expect(el).toBeTruthy(); return el })
    const dt = carried()
    fire(page, 'dragenter', { dataTransfer: dt })
    fire(page, 'dragover', { dataTransfer: dt })
    expect(dt.dropEffect).toBe('none')
    expect(dialog().hasAttribute('data-report-drop')).toBe(false)
    expect(fire(page, 'drop', { dataTransfer: dt }).defaultPrevented).toBe(true)
    await act(async () => { go() })
    await screen.findByRole('list', { name: 'Messages' })
    expect(thumbs()).toEqual([])
  })

  it('leaving the conversation takes its outline with it', async () => {
    await opened()
    fire(messages(), 'dragenter', { dataTransfer: carried() })
    expect(dialog().hasAttribute('data-report-drop')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Back to your reports' }))
    await waitFor(() => expect(row('t1')).toBeTruthy())
    expect(dialog().hasAttribute('data-report-drop')).toBe(false)
  })
})

describe('the stylesheet', () => {
  const HERE = path.dirname(fileURLToPath(import.meta.url))
  const CSS = fs.readFileSync(path.join(HERE, 'Conversations.module.css'), 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')
  const block = (head) => {
    const from = CSS.indexOf(head)
    if (from === -1) return ''
    let depth = 0
    for (let i = CSS.indexOf('{', from); i < CSS.length; i += 1) {
      if (CSS[i] === '{') depth += 1
      if (CSS[i] === '}') { depth -= 1; if (depth === 0) return CSS.slice(from, i + 1) }
    }
    return ''
  }

  it('a press is answered on the fold, the quiet words and the link, where nothing hovers', () => {
    expect(CSS).toMatch(/\.diagToggle:active \{ background: var\(--signature-sel\); color: var\(--signature-bright\); \}/)
    expect(CSS).toMatch(/\.quiet:active:not\(\[aria-disabled="true"\]\) \{/)
    expect(CSS).toMatch(/\.link:active \{ color: var\(--signature-bright\);/)
    expect(CSS).toMatch(/\.jump:hover, \.jump:active \{/)
    // and for a member who asked for less motion the colours change at once
    expect(block('@media (prefers-reduced-motion: reduce)')).toMatch(/\.row, \.link, \.quiet, \.attach, \.diagToggle \{ transition: none; \}/)
  })

  it('⛔ the remove control on a picture is a finger wide on a touch screen (it was 28 px)', () => {
    for (const head of ['@media (pointer: coarse)', '@media (max-width: 1024px)']) {
      const rule = block(head).match(/\.thumbOff \{[^}]*\}/)?.[0] || ''
      expect(rule, head).toMatch(/width: var\(--tap-min\);/)
      expect(rule, head).toMatch(/height: var\(--tap-min\);/)
      expect(rule, head).toMatch(/min-width: var\(--tap-min\);/)
      expect(rule, head).toMatch(/min-height: var\(--tap-min\);/)
      expect(block(head), head).not.toMatch(/\.thumbOff \{[^}]*28px/)
    }
    // what is seen stays a small dark square in the corner: the target is the button around it
    expect(CSS).toMatch(/\.thumbX \{[^}]*width: 22px;[^}]*height: 22px;[^}]*background: rgba\(17, 18, 20, 0\.82\);/)
    expect(CSS.match(/\.thumbOff \{[^}]*\}/)[0]).toMatch(/background: none;/)
    expect(CSS).toMatch(/\.thumbOff:focus-visible/)
  })

  it('"New reply" takes no room and never moves by itself; it is a finger high on a touch screen', () => {
    expect(CSS).toMatch(/\.jumpWrap \{ position: relative; flex: none; height: 0; \}/)
    const jumpRule = CSS.match(/\.jump \{[^}]*\}/)[0]
    expect(jumpRule).toMatch(/position: absolute;/)
    expect(jumpRule).not.toMatch(/animation|transition/)
    expect(CSS).not.toMatch(/infinite|@keyframes/)
    expect(block('@media (pointer: coarse)')).toMatch(/\.quiet, \.attach, \.jump \{ min-height: var\(--tap-min\); \}/)
    expect(block('@media (max-width: 1024px)')).toMatch(/\.quiet, \.attach, \.diagToggle, \.jump \{ min-height: var\(--tap-min\); \}/)
    expect(CSS).toMatch(/\.jump:focus-visible/)
  })

  it('what is drawn over the reply box takes no room, so nothing moves when a file comes over the panel', () => {
    expect(CSS).toMatch(/\.replyNotes \{ position: relative; flex: none; height: 0; margin-top: -8px; pointer-events: none; \}/)
    expect(CSS).toMatch(/\.composer \{[^}]*gap: 8px;/)
  })
})
