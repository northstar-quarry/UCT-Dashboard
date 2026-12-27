// The member's own conversations inside the report panel (2026-12-26): the list, one conversation, the reply box,
// and the answers that take one press ("Yes, it's fixed", "Yes, it's solved", a rating). The same routes and the
// same rules as the Support page (lib/supportThread.js).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Conversations from './Conversations'
import { replyDraft, resetDrafts } from './reportDraft'
import { REPORTS_URL, clearOutbox, deliver } from './reportOutbox'
import { pointer, restorePointer, supportServer } from './testing/supportServer'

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
const LIST = () => [
  { ...T1(), status: 'resolved', status_word: 'Fixed' },
  { id: 't2', kind: 'question', public_no: 1043, subject: '[URGENT] Billing question', status: 'open', status_word: 'We replied', unread: 1, updated_at: '2026-12-25 09:00:00' },
  { id: 't3', kind: 'idea', public_no: null, subject: 'A dark print view', status: 'resolved', status_word: 'Planned', status_note: 'In the January release', unread: 0, updated_at: '2026-12-24 09:00:00' },
]

function Harness(props) {
  const [head, setHead] = useState({ title: '', onBack: null })
  return (
    <div role="dialog" aria-label={head.title || 'untitled'}>
      {head.onBack ? <button type="button" onClick={head.onBack}>Back to your reports</button> : null}
      <Conversations layout="card" onHead={setHead} {...props} />
    </div>
  )
}
const region = () => screen.getByRole('region', { name: 'Your reports' })
const row = (id) => document.querySelector(`[data-ticket="${id}"]`)
const rowIds = () => [...document.querySelectorAll('[data-ticket]')].map((el) => el.getAttribute('data-ticket'))
const replyBox = () => screen.getByRole('textbox', { name: 'Your reply' })
const sendReply = () => document.querySelector('[data-thread-send]')
const isOff = (el) => el.getAttribute('aria-disabled') === 'true'
async function openThread(id = 't1') {
  await waitFor(() => expect(row(id)).toBeTruthy())
  fireEvent.click(row(id))
  await screen.findByRole('list', { name: 'Messages' })
}

beforeEach(() => { resetDrafts(); localStorage.clear(); pointer(true) })
afterEach(() => { cleanup(); restorePointer(); vi.restoreAllMocks() })

describe('the list', () => {
  it('says it is loading, and takes focus as it opens', async () => {
    const s = supportServer({ tickets: LIST() })
    const go = s.hold('GET /api/auth/tickets')
    render(<Harness />)
    expect(region().getAttribute('aria-busy')).toBe('true')
    expect(document.activeElement).toBe(region())
    expect(screen.getByRole('dialog', { name: 'Your reports' })).toBeTruthy()
    await act(async () => { go() })
    await waitFor(() => expect(rowIds()).toEqual(['t1', 't2', 't3']))
    expect(region().hasAttribute('aria-busy')).toBe(false)
  })

  it('each report: its number, where it stands in the server’s word, its subject and the quiet line under it', async () => {
    supportServer({ tickets: LIST() })
    render(<Harness />)
    await waitFor(() => expect(rowIds()).toHaveLength(3))
    const one = within(row('t1'))
    expect(one.getByText('Report 1042')).toBeTruthy()
    expect(row('t1').querySelector('[data-status-word]').textContent).toBe('Fixed')
    expect(one.getByText('Chart is blank')).toBeTruthy()
    expect(one.getByText('Tell us if it is still wrong.')).toBeTruthy()
    const two = within(row('t2'))
    expect(two.getByText('Question 1043')).toBeTruthy()
    expect(two.getByText('New reply')).toBeTruthy()
    expect(two.getByText('Urgent')).toBeTruthy()
    expect(two.getByText('Billing question')).toBeTruthy()          // the tag is not part of the subject
    expect(row('t2').hasAttribute('data-fresh')).toBe(true)
    const three = within(row('t3'))
    expect(three.getByText('Idea')).toBeTruthy()                    // no number yet: the noun alone
    expect(three.getByText('In the January release')).toBeTruthy()
    expect(within(row('t1')).queryByText('New reply')).toBeNull()
  })

  it('with nothing sent yet it says what will show up here', async () => {
    supportServer({ tickets: [] })
    render(<Harness />)
    expect(await screen.findByText('Nothing here yet. What you report, suggest or ask shows up here, with our reply.')).toBeTruthy()
  })

  it('a list that does not load says so, and "Try again" loads it', async () => {
    const s = supportServer({ tickets: LIST() })
    s.fail['GET /api/auth/tickets'] = { status: 500 }
    render(<Harness />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('We couldn’t load your reports.')
    delete s.fail['GET /api/auth/tickets']
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(rowIds()).toHaveLength(3))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('what is known to be wrong is said at the top', async () => {
    supportServer({ tickets: [] })
    render(<Harness status={{ notice: { text: 'Charts are slow right now. We are on it.' } }} />)
    expect(document.querySelector('[data-report-known]').textContent).toBe('Charts are slow right now. We are on it.')
  })

  it('the foot: a new report goes back to the form, and the link goes to the Support page through the app', async () => {
    supportServer({ tickets: [] })
    const onWrite = vi.fn()
    const onNavigate = vi.fn()
    const onClose = vi.fn()
    render(<Harness onWrite={onWrite} onNavigate={onNavigate} onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: 'Report a problem' }))
    expect(onWrite).toHaveBeenCalledWith('problem')
    const link = screen.getByRole('link', { name: 'Open the Support page' })
    expect(link.getAttribute('href')).toBe('/support')
    link.addEventListener('click', (e) => e.preventDefault())     // jsdom would try to navigate
    fireEvent.click(link, { ctrlKey: true })                      // a new tab is the member’s own
    expect(onNavigate).not.toHaveBeenCalled()
    fireEvent.click(link)
    expect(onNavigate).toHaveBeenCalledWith('/support')
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('one conversation', () => {
  it('opens in place: the panel is named after it, with the subject, who said what, and "Seen by support"', async () => {
    supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    render(<Harness />)
    await openThread()
    expect(screen.getByRole('dialog', { name: 'Report 1042' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Chart is blank' })).toBeTruthy()
    const [mine, ours] = within(screen.getByRole('list', { name: 'Messages' })).getAllByRole('listitem')
    expect(mine.getAttribute('data-from')).toBe('you')
    expect(within(mine).getByText('You')).toBeTruthy()
    expect(within(mine).getByText('It froze.')).toBeTruthy()
    expect(within(mine).getByText(/Seen by support/)).toBeTruthy()
    expect(ours.getAttribute('data-from')).toBe('us')
    expect(within(ours).getByText('Ana · UCT support')).toBeTruthy()
    expect(within(ours).getByText('Try it now.')).toBeTruthy()
    expect(within(ours).queryByText(/Seen by support/)).toBeNull()
  })

  it('what the report carried about the page folds away under "Diagnostic info"', async () => {
    supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    render(<Harness />)
    await openThread()
    expect(screen.queryByText('page: /charts')).toBeNull()
    const fold = screen.getByRole('button', { name: 'Diagnostic info' })
    fireEvent.click(fold)
    expect(fold.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('page: /charts')).toBeTruthy()
  })

  it('opening it is reading it: the reply is no longer new on this browser', async () => {
    supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    render(<Harness />)
    await openThread()
    expect(localStorage.getItem('uct.support.seen.t1')).toBe('2026-12-25 11:00:00')
  })

  it('a screenshot sent with a message opens larger in place', async () => {
    supportServer({
      tickets: [T1()], threads: { t1: THREAD1() },
      atts: { t1: [{ id: 'a1', message_id: 'm1', url: '/api/auth/attachments/a1', filename: 'shot.png' }] },
    })
    render(<Harness />)
    await openThread()
    const shot = await screen.findByRole('button', { name: 'Screenshot shot.png' })
    expect(shot.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(shot)
    expect(shot.getAttribute('aria-expanded')).toBe('true')
  })

  it('one that is not there (another account’s, or gone) says so', async () => {
    supportServer({ tickets: [T1()], threads: {} })
    render(<Harness />)
    await waitFor(() => expect(row('t1')).toBeTruthy())
    fireEvent.click(row('t1'))
    expect((await screen.findByRole('alert')).textContent).toBe('We couldn’t find that. It may belong to another account.')
  })

  it('one that is gone is not looked for again; one that is open is looked at every few seconds', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      const s = supportServer({ tickets: [T1(), { ...T1(), id: 't9', public_no: 1049 }], threads: { t1: THREAD1() } })
      const reads = (id) => s.calls.filter((c) => c.method === 'GET' && c.url === '/api/auth/tickets/' + id).length
      const first = render(<Harness />)
      await waitFor(() => expect(row('t9')).toBeTruthy())
      fireEvent.click(row('t9'))
      await screen.findByRole('alert')
      const gone = reads('t9')
      await act(async () => { vi.advanceTimersByTime(16000) })
      expect(reads('t9')).toBe(gone)
      first.unmount()
      // CONTROL: the same clock does look again at a conversation that is there
      render(<Harness />)
      await openThread()
      const open = reads('t1')
      await act(async () => { vi.advanceTimersByTime(16000) })
      expect(reads('t1')).toBeGreaterThan(open)
    } finally {
      vi.useRealTimers()
    }
  })

  it('one that does not load says so, and "Try again" loads it', async () => {
    const s = supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    s.fail['GET /api/auth/tickets/t1'] = { status: 500 }
    render(<Harness />)
    await waitFor(() => expect(row('t1')).toBeTruthy())
    fireEvent.click(row('t1'))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('We couldn’t load this conversation.')
    delete s.fail['GET /api/auth/tickets/t1']
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('list', { name: 'Messages' })).toBeTruthy()
  })

  it('Back returns to the list, read again, with focus on the report just read', async () => {
    const s = supportServer({ tickets: [T1(), LIST()[1]], threads: { t1: THREAD1() } })
    render(<Harness />)
    await openThread()
    fireEvent.click(screen.getByRole('button', { name: 'Back to your reports' }))
    await waitFor(() => expect(row('t1')).toBeTruthy())
    expect(document.activeElement).toBe(row('t1'))
    expect(screen.getByRole('dialog', { name: 'Your reports' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Back to your reports' })).toBeNull()
    expect(s.calls.filter((c) => c.method === 'GET' && c.url === '/api/auth/tickets')).toHaveLength(2)
  })
})

describe('replying', () => {
  it('with a keyboard the reply box takes focus once the conversation is there', async () => {
    supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    render(<Harness />)
    await openThread()
    await waitFor(() => expect(document.activeElement).toBe(replyBox()))
  })

  it('on a touch screen the messages keep focus: the keyboard does not come up over them', async () => {
    pointer(false)
    supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    render(<Harness />)
    await openThread()
    expect(document.activeElement).not.toBe(replyBox())
    expect(document.activeElement.closest('[data-report-page="thread"]')).toBeTruthy()
  })

  it('"Send reply" is off until there is something to send; sent, the words go to that conversation and show in it', async () => {
    const s = supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    render(<Harness />)
    await openThread()
    expect(isOff(sendReply())).toBe(true)
    fireEvent.click(sendReply())
    expect(s.posts(/messages$/)).toEqual([])
    fireEvent.change(replyBox(), { target: { value: '  Still blank on the 5 minute chart  ' } })
    expect(isOff(sendReply())).toBe(false)
    fireEvent.click(sendReply())
    expect(await screen.findByText('Still blank on the 5 minute chart')).toBeTruthy()
    expect(s.posts(/messages$/)).toEqual([{ method: 'POST', url: '/api/auth/tickets/t1/messages', body: { message: 'Still blank on the 5 minute chart' } }])
    expect(replyBox().value).toBe('')
    expect(replyDraft('t1')).toBe('')
  })

  it('what is typed while a reply is on its way stays in the box: it is the next reply', async () => {
    const s = supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    render(<Harness />)
    await openThread()
    const go = s.hold('POST /api/auth/tickets/t1/messages')
    fireEvent.change(replyBox(), { target: { value: 'Still blank' } })
    fireEvent.click(sendReply())
    await waitFor(() => expect(s.posts(/messages$/)).toHaveLength(1))
    // the box stays open while it sends
    fireEvent.change(replyBox(), { target: { value: 'Still blank\nAnd the volume pane too' } })
    expect(replyDraft('t1')).toBe('And the volume pane too')          // only what has not gone is a draft
    await act(async () => { go() })
    expect(await screen.findByText('Still blank')).toBeTruthy()
    await waitFor(() => expect(isOff(sendReply())).toBe(false))
    expect(replyBox().value).toBe('And the volume pane too')
    expect(replyDraft('t1')).toBe('And the volume pane too')
    expect(s.posts(/messages$/).map((c) => c.body.message)).toEqual(['Still blank'])
  })

  it('a member who closes the panel while a reply is on its way finds an empty box, not the reply to send again', async () => {
    const s = supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    const first = render(<Harness />)
    await openThread()
    const go = s.hold('POST /api/auth/tickets/t1/messages')
    fireEvent.change(replyBox(), { target: { value: 'Still blank' } })
    fireEvent.click(sendReply())
    await waitFor(() => expect(s.posts(/messages$/)).toHaveLength(1))
    expect(replyDraft('t1')).toBe('')
    first.unmount()
    await act(async () => { go() })
    render(<Harness />)
    await openThread()
    expect(await screen.findByText('Still blank')).toBeTruthy()         // it went, once
    expect(replyBox().value).toBe('')
    expect(s.posts(/messages$/)).toHaveLength(1)
  })

  it('a reply that did not go is a draft again, with what was typed after it', async () => {
    const s = supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    s.fail['POST /api/auth/tickets/t1/messages'] = { status: 500 }
    const go = s.hold('POST /api/auth/tickets/t1/messages')
    render(<Harness />)
    await openThread()
    fireEvent.change(replyBox(), { target: { value: 'Still blank' } })
    fireEvent.click(sendReply())
    await waitFor(() => expect(s.posts(/messages$/)).toHaveLength(1))
    fireEvent.change(replyBox(), { target: { value: 'Still blank, and slow' } })
    await act(async () => { go() })
    await screen.findByRole('alert')
    expect(replyBox().value).toBe('Still blank, and slow')
    expect(replyDraft('t1')).toBe('Still blank, and slow')
  })

  it('Enter that belongs to an input method (it is still composing a word) does not send', async () => {
    const s = supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    render(<Harness />)
    await openThread()
    fireEvent.change(replyBox(), { target: { value: 'A line' } })
    // Safari reports the Enter that picks a candidate with keyCode 229 and no isComposing
    expect(fireEvent.keyDown(replyBox(), { key: 'Enter', keyCode: 229 })).toBe(true)
    expect(fireEvent.keyDown(replyBox(), { key: 'Enter', isComposing: true })).toBe(true)
    expect(s.posts(/messages$/)).toHaveLength(0)
  })

  it('Enter sends where there is a keyboard; Shift+Enter is a new line', async () => {
    const s = supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    render(<Harness />)
    await openThread()
    expect(screen.getByText('Enter sends')).toBeTruthy()
    fireEvent.change(replyBox(), { target: { value: 'A line' } })
    expect(fireEvent.keyDown(replyBox(), { key: 'Enter', shiftKey: true })).toBe(true)
    expect(s.posts(/messages$/)).toHaveLength(0)
    expect(fireEvent.keyDown(replyBox(), { key: 'Enter' })).toBe(false)
    await waitFor(() => expect(s.posts(/messages$/)).toHaveLength(1))
  })

  it('on a touch screen Enter is a new line, and the hint is not shown', async () => {
    pointer(false)
    const s = supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    render(<Harness />)
    await openThread()
    expect(screen.queryByText('Enter sends')).toBeNull()
    fireEvent.change(replyBox(), { target: { value: 'A line' } })
    expect(fireEvent.keyDown(replyBox(), { key: 'Enter' })).toBe(true)
    expect(s.posts(/messages$/)).toHaveLength(0)
  })

  it('a reply that does not send says so, and the words stay in the box', async () => {
    const s = supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    s.fail['POST /api/auth/tickets/t1/messages'] = { status: 500 }
    render(<Harness />)
    await openThread()
    fireEvent.change(replyBox(), { target: { value: 'Still blank' } })
    fireEvent.click(sendReply())
    expect((await screen.findByRole('alert')).textContent).toBe('Your reply didn’t send. Try again; it is still in the box.')
    expect(replyBox().value).toBe('Still blank')
  })

  it('a limit is said as a limit, not as a connection problem', async () => {
    const s = supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    s.fail['POST /api/auth/tickets/t1/messages'] = { status: 429 }
    render(<Harness />)
    await openThread()
    fireEvent.change(replyBox(), { target: { value: 'Still blank' } })
    fireEvent.click(sendReply())
    expect((await screen.findByRole('alert')).textContent).toBe('You’ve sent a lot in the last hour. Give it a little while, then try again. Your reply is still in the box.')
  })

  it('a reply being written is still there when the panel is opened again', async () => {
    supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    const first = render(<Harness />)
    await openThread()
    fireEvent.change(replyBox(), { target: { value: 'Half a thought' } })
    first.unmount()
    render(<Harness />)
    await openThread()
    expect(replyBox().value).toBe('Half a thought')
  })
})

describe('"Is it fixed for you?"', () => {
  const fixedThread = () => THREAD1({ status: 'resolved', status_word: 'Fixed', fix_confirmed: false })

  it('a report we closed as fixed asks once, with two buttons', async () => {
    supportServer({ tickets: [T1()], threads: { t1: fixedThread() } })
    render(<Harness />)
    await openThread()
    const ask = document.querySelector('[data-thread-fix]')
    expect(within(ask).getByText('Is it fixed for you?')).toBeTruthy()
    expect(within(ask).getAllByRole('button').map((b) => b.textContent)).toEqual(['Yes, it’s fixed', 'Still wrong'])
    // the answer we hope for is marked as the lead (it stands a step above the other on the card)
    expect(within(ask).getAllByRole('button').map((b) => b.hasAttribute('data-lead'))).toEqual([true, false])
    // one question at a time: "How did we do?" waits for this answer
    expect(screen.queryByRole('group', { name: 'Rate this conversation' })).toBeNull()
    expect(document.querySelector('[data-thread-closed]')).toBeNull()
  })

  it('"Yes, it’s fixed" is kept by the server: the question goes, the line says so, and focus stays in the panel', async () => {
    const s = supportServer({ tickets: [T1()], threads: { t1: fixedThread() } })
    render(<Harness />)
    await openThread()
    const yes = screen.getByRole('button', { name: 'Yes, it’s fixed' })
    yes.focus()
    fireEvent.click(yes)
    expect(await screen.findByText('Fixed, and you confirmed it. Wrong again? Reply here.')).toBeTruthy()
    expect(s.posts(/fix-confirmed$/)).toHaveLength(1)
    expect(screen.getByRole('group', { name: 'Rate this conversation' })).toBeTruthy()      // and now the rating is asked
    expect(s.posts(/messages$/)).toHaveLength(0)
    expect(document.querySelector('[data-thread-fix]')).toBeNull()
    await waitFor(() => expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true))
    // the buttons left with the answer: a screen reader is told it was heard
    expect(document.querySelector('[data-thread-heard]').textContent).toBe('Thanks for confirming.')
    expect(document.querySelector('[data-thread-heard]').getAttribute('role')).toBe('status')
  })

  it('the messages are a named place: it is what takes focus on a touch screen, and a screen reader says where that is', async () => {
    pointer(false)
    supportServer({ tickets: [T1()], threads: { t1: fixedThread() } })
    render(<Harness />)
    await openThread()
    const place = screen.getByRole('region', { name: 'Report 1042' })
    expect(place.contains(screen.getByRole('list', { name: 'Messages' }))).toBe(true)
    expect(document.activeElement).toBe(place)
  })

  it('a server from before the question existed (it says nothing about it) is not asked on behalf of', async () => {
    // mid-release the page can be newer than the server: "Yes" would have nowhere to go
    supportServer({ tickets: [T1()], threads: { t1: THREAD1({ status: 'resolved', status_word: 'Fixed' }) } })
    render(<Harness />)
    await openThread()
    expect(document.querySelector('[data-thread-fix]')).toBeNull()
    expect(document.querySelector('[data-thread-closed]')).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Rate this conversation' })).toBeTruthy()
  })

  it('a rating given before the question was asked stays where it was, beside the question', async () => {
    supportServer({ tickets: [T1()], threads: { t1: THREAD1({ status: 'resolved', status_word: 'Fixed', fix_confirmed: false, rating: 3 }) } })
    render(<Harness />)
    await openThread()
    expect(document.querySelector('[data-thread-fix]')).toBeTruthy()
    expect(within(document.querySelector('[data-thread-rated]')).getByText('You rated this great. Thank you.')).toBeTruthy()
  })

  it('"Still wrong" is a reply: it reopens the report and asks what the member still sees', async () => {
    const s = supportServer({ tickets: [T1()], threads: { t1: fixedThread() } })
    render(<Harness />)
    await openThread()
    fireEvent.click(screen.getByRole('button', { name: 'Still wrong' }))
    expect(await screen.findByText('Reopened. Tell us what you still see.')).toBeTruthy()
    expect(s.posts(/messages$/).map((c) => c.body)).toEqual([{ message: 'It is still wrong.' }])
    expect(s.posts(/fix-confirmed$/)).toHaveLength(0)
    expect(document.querySelector('[data-thread-fix]')).toBeNull()
    expect(document.querySelector('[data-thread-closed]')).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(replyBox()))
  })

  it('a "Yes" the server did not keep says so, and the question stays', async () => {
    const s = supportServer({ tickets: [T1()], threads: { t1: fixedThread() } })
    s.fail['POST /api/auth/tickets/t1/fix-confirmed'] = { status: 500 }
    render(<Harness />)
    await openThread()
    fireEvent.click(screen.getByRole('button', { name: 'Yes, it’s fixed' }))
    expect((await screen.findByRole('alert')).textContent).toBe('We couldn’t save that. Try again.')
    expect(document.querySelector('[data-thread-fix]')).toBeTruthy()
  })

  it('is not asked again once the member has said yes', async () => {
    supportServer({ tickets: [T1()], threads: { t1: THREAD1({ status: 'resolved', status_word: 'Fixed', fix_confirmed: true }) } })
    render(<Harness />)
    await openThread()
    expect(document.querySelector('[data-thread-fix]')).toBeNull()
    expect(within(document.querySelector('[data-thread-closed]')).getByText('Fixed, and you confirmed it. Wrong again? Reply here.')).toBeTruthy()
  })
})

describe('"Did this answer it?"', () => {
  it('asked when the last word is ours: "Yes, it’s solved" closes it', async () => {
    const s = supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    render(<Harness />)
    await openThread()
    const ask = document.querySelector('[data-thread-solved]')
    expect(within(ask).getByText('Did this answer it?')).toBeTruthy()
    expect(within(ask).getAllByRole('button').map((b) => b.hasAttribute('data-lead'))).toEqual([true, false])
    fireEvent.click(within(ask).getByRole('button', { name: 'Yes, it’s solved' }))
    expect(await screen.findByText('You marked this solved. Still stuck? Reopen it, or just reply.')).toBeTruthy()
    expect(s.posts(/resolve$/)).toHaveLength(1)
  })

  it('"I still need help" puts the member in the reply box, and sends nothing', async () => {
    pointer(false)
    const s = supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    render(<Harness />)
    await openThread()
    fireEvent.click(screen.getByRole('button', { name: 'I still need help' }))
    expect(document.activeElement).toBe(replyBox())
    expect(s.calls.filter((c) => c.method === 'POST')).toEqual([])
  })

  it('is not asked while the last word is the member’s', async () => {
    const thread = THREAD1()
    thread.messages.push({ id: 'm3', sender_role: 'member', message: 'Still blank.', created_at: '2026-12-25 11:30:00' })
    supportServer({ tickets: [T1()], threads: { t1: thread } })
    render(<Harness />)
    await openThread()
    expect(document.querySelector('[data-thread-solved]')).toBeNull()
  })
})

describe('a closed conversation', () => {
  const closedThread = (more = {}) => THREAD1({ status: 'resolved', status_word: 'Closed', resolved_by: 'admin', ...more })

  it('says who closed it, and "Reopen" reopens it with what is in the box, or a plain line when it is empty', async () => {
    const s = supportServer({ tickets: [T1()], threads: { t1: closedThread() } })
    render(<Harness />)
    await openThread()
    const bar = document.querySelector('[data-thread-closed]')
    expect(within(bar).getByText('We closed this. Still stuck? Reopen it, or just reply.')).toBeTruthy()
    fireEvent.click(within(bar).getByRole('button', { name: 'Reopen' }))
    await waitFor(() => expect(document.querySelector('[data-thread-closed]')).toBeNull())
    expect(s.posts(/messages$/).map((c) => c.body)).toEqual([{ message: 'Reopening this.' }])
  })

  it('"How did we do?" takes one press, and says what was chosen with a way to change it', async () => {
    const s = supportServer({ tickets: [T1()], threads: { t1: closedThread() } })
    render(<Harness />)
    await openThread()
    const group = screen.getByRole('group', { name: 'Rate this conversation' })
    expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual(['Great', 'Okay', 'Not good'])
    fireEvent.click(within(group).getByRole('button', { name: 'Great' }))
    expect(await screen.findByText('You rated this great. Thank you.')).toBeTruthy()
    // no comment is offered here, so none is sent: one written on the Support page is the server's to keep
    expect(s.posts(/rating$/).map((c) => c.body)).toEqual([{ rating: 3 }])
    const change = screen.getByRole('button', { name: 'Change' })
    await waitFor(() => expect(document.activeElement).toBe(change))
    fireEvent.click(change)
    const again = screen.getByRole('group', { name: 'Rate this conversation' })
    expect(within(again).getByRole('button', { name: 'Great' }).getAttribute('aria-pressed')).toBe('true')
    await waitFor(() => expect(document.activeElement).toBe(within(again).getAllByRole('button')[0]))
  })

  it('a rating that does not send says so, and the three choices stay', async () => {
    const s = supportServer({ tickets: [T1()], threads: { t1: closedThread() } })
    s.fail['POST /api/auth/tickets/t1/rating'] = { status: 500 }
    render(<Harness />)
    await openThread()
    fireEvent.click(screen.getByRole('button', { name: 'Okay' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Your rating didn’t send. Try again.')
    expect(screen.getByRole('group', { name: 'Rate this conversation' })).toBeTruthy()
  })

  it('an older read that answers late does not cover what has happened since', async () => {
    const s = supportServer({ tickets: [T1()], threads: { t1: closedThread() } })
    render(<Harness />)
    await openThread()
    // the next read of this conversation answers late, with what was true when it was asked for
    const real = globalThis.fetch
    let late = null
    let reads = 0
    globalThis.fetch = vi.fn((url, init) => {
      if (url === '/api/auth/tickets/t1' && !init?.method) {
        reads += 1
        if (reads === 1) {
          const stale = JSON.stringify(s.threads.t1)
          return new Promise((resolve) => {
            late = () => resolve(new Response(stale, { status: 200, headers: { 'Content-Type': 'application/json' } }))
          })
        }
      }
      return real(url, init)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Great' }))        // rated: the conversation is read again (held)
    await waitFor(() => expect(late).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }))       // and meanwhile it is reopened
    expect(await screen.findByText('Reopening this.')).toBeTruthy()
    await waitFor(() => expect(document.querySelector('[data-thread-closed]')).toBeNull())
    await act(async () => { late(); await new Promise((r) => setTimeout(r, 0)) })
    expect(screen.getByText('Reopening this.')).toBeTruthy()
    expect(document.querySelector('[data-thread-closed]')).toBeNull()
  })

  it('an open conversation is not rated', async () => {
    supportServer({ tickets: [T1()], threads: { t1: THREAD1() } })
    render(<Harness />)
    await openThread()
    expect(screen.queryByRole('group', { name: 'Rate this conversation' })).toBeNull()
  })
})

describe('the report’s recording (2026-12-26)', () => {
  const CLIP = () => ({ id: 'v1', url: '/api/auth/tickets/t1/recordings/one.webm', bytes: 204800, seconds: 7, mime: 'video/webm', amounts_hidden: true, message_id: 'm1' })
  const chip = () => document.querySelector('[data-recording-chip]')

  it('sits under the report’s first message, and plays in place over the panel', async () => {
    supportServer({ tickets: LIST(), threads: { t1: THREAD1() }, recordings: { t1: CLIP() } })
    render(<Harness />)
    await openThread()
    await waitFor(() => expect(chip()).not.toBeNull())
    expect(chip().getAttribute('aria-label')).toBe('Watch the recording, 0:07, amounts hidden')
    const first = screen.getByRole('list', { name: 'Messages' }).querySelector('li')
    expect(first.contains(chip())).toBe(true)
    expect(document.querySelectorAll('[data-recording-chip]')).toHaveLength(1)
    fireEvent.click(chip())
    const player = screen.getByRole('dialog', { name: 'Your recording' })
    expect(player.querySelector('video').getAttribute('src')).toBe('/api/auth/tickets/t1/recordings/one.webm')
  })

  it('a report without one shows none, and the conversation reads as it always did', async () => {
    const s = supportServer({ tickets: LIST(), threads: { t1: THREAD1() } })
    render(<Harness />)
    await openThread()
    await waitFor(() => expect(s.calls.some((c) => c.url === '/api/auth/tickets/t1/recording')).toBe(true))
    expect(chip()).toBeNull()
    expect(screen.getByText('Try it now.')).toBeTruthy()
  })

  it('a recording that cannot be asked for never fails the conversation', async () => {
    const s = supportServer({ tickets: LIST(), threads: { t1: THREAD1() } })
    s.fail['GET /api/auth/tickets/t1/recording'] = { status: 500 }
    render(<Harness />)
    await openThread()
    expect(screen.getByText('Try it now.')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(chip()).toBeNull()
  })

  it('⛔ an address that is not the server’s own route for the file is not shown', async () => {
    supportServer({ tickets: LIST(), threads: { t1: THREAD1() }, recordings: { t1: { ...CLIP(), url: 'https://elsewhere.example/one.webm' } } })
    render(<Harness />)
    await openThread()
    await screen.findByText('Try it now.')
    expect(chip()).toBeNull()
    expect(document.querySelector('video')).toBeNull()
  })

  it('⛔ one conversation’s recording is never shown in another', async () => {
    const T2 = { ticket: { ...T1(), id: 't2', public_no: 1043, subject: 'Billing question' }, messages: [{ id: 'n1', sender_role: 'member', message: 'A question.', created_at: '2026-12-25 09:00:00' }] }
    supportServer({ tickets: LIST(), threads: { t1: THREAD1(), t2: T2 }, recordings: { t1: CLIP() } })
    render(<Harness />)
    await openThread('t1')
    await waitFor(() => expect(chip()).not.toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Back to your reports' }))
    await openThread('t2')
    await screen.findByText('A question.')
    expect(chip()).toBeNull()
  })

  it('one that is still on its way when the conversation opens shows the moment it has arrived', async () => {
    const s = supportServer({ tickets: LIST(), threads: { t1: THREAD1() } })
    const threadFetch = globalThis.fetch
    // the report's words answer as the report t1; its recording goes by XMLHttpRequest, answered by hand
    const xhrs = []
    globalThis.XMLHttpRequest = class { constructor() { this.upload = {}; xhrs.push(this) } open() {} send() {} abort() {} }
    globalThis.fetch = vi.fn(async (url, init) => (String(url) === REPORTS_URL
      ? new Response(JSON.stringify({ id: 't1', message_id: 'm1', public_no: 1042, kind: 'problem' }), { status: 200 })
      : threadFetch(url, init)))
    await deliver({
      kind: 'problem', message: 'It froze.', token: 'report-000000000000000000000009', context: { v: 1 }, picture: null,
      recording: { blob: new Blob(['clip'], { type: 'video/webm' }), seconds: 7, hidden: true },
    })
    expect(xhrs).toHaveLength(1)
    render(<Harness />)
    await openThread()
    await screen.findByText('Try it now.')
    expect(chip()).toBeNull()
    // it arrives: the server has it now, and the open conversation asks again
    s.recordings.t1 = CLIP()
    await act(async () => { xhrs[0].status = 200; xhrs[0].responseText = '{}'; xhrs[0].onload(); await Promise.resolve() })
    await waitFor(() => expect(chip()).not.toBeNull())
    clearOutbox()
  })
})

// The answers sit ON a card. The panel's quiet button is the card's own colour, so without these rules "Great",
// "Okay", "Not good" and "Reopen" were bare words (seen on a real screen, 2026-12-26).
describe('the stylesheet', () => {
  const HERE = path.dirname(fileURLToPath(import.meta.url))
  const CSS = fs.readFileSync(path.join(HERE, 'Conversations.module.css'), 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')
  const PANEL = fs.readFileSync(path.join(HERE, 'ReportPanel.module.css'), 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')
  const block = (css, head) => {
    const from = css.indexOf(head)
    if (from === -1) return ''
    let depth = 0
    for (let i = css.indexOf('{', from); i < css.length; i += 1) {
      if (css[i] === '{') depth += 1
      if (css[i] === '}') { depth -= 1; if (depth === 0) return css.slice(from, i + 1) }
    }
    return ''
  }

  it('an answer on a card is a step above the card, and the one we hope for a step above that', () => {
    // what the buttons would be without it: the card's own colour
    expect(/\.ask \{[^}]*background: var\(--signature-card\)/.test(CSS)).toBe(true)
    expect(/\.btn \{ background: var\(--signature-card\);/.test(PANEL)).toBe(true)
    expect(CSS).toMatch(/\.ask button:not\(\.quiet\) \{ background: var\(--signature-raised\); \}/)
    expect(CSS).toMatch(/\.ask button\[data-lead\] \{ background: var\(--signature-sel\); box-shadow: inset 0 0 0 1px var\(--signature-outline\); \}/)
    // "Change" (a rating already given) stays the quiet underlined word it is
    expect(CSS).not.toMatch(/\.ask \.quiet \{[^}]*background: var\(--signature-(raised|sel)\)/)
    // an answer that is off shows no hover
    expect(CSS).toMatch(/\.ask button:not\(\.quiet\):hover:not\(\[aria-disabled="true"\]\) \{/)
  })

  it('a press on a report row is answered, and nothing moves for a member who asked for less motion', () => {
    expect(CSS).toMatch(/\.row:active \{ background: var\(--signature-sel\); \}/)
    expect(CSS).toMatch(/\.attach:active \{/)
    expect(block(CSS, '@media (prefers-reduced-motion: reduce)')).toMatch(/\.row, \.link, \.quiet, \.attach, \.diagToggle \{ transition: none; \}/)
    expect(CSS).not.toMatch(/infinite|@keyframes/)
  })

  it('640 and 1024 are the only widths it asks about, and gold is nowhere in it', () => {
    const widths = [...CSS.matchAll(/(?:max|min)-width:\s*(\d+)px/g)].map((m) => Number(m[1]))
    expect(widths.every((w) => w === 640 || w === 1024)).toBe(true)
    expect(CSS).not.toMatch(/--ut-gold/)
  })
})
