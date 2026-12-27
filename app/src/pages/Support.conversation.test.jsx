// The member's side of a support conversation (2026-12-10): where it stands, "Seen by support", "Yes, it's solved",
// "How did we do?", unread kept on the server, and the reply time promised being the measured one.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { SWRConfig } from 'swr'
import Support, { hasNewReply, replyPromise } from './Support'
import { AuthContext } from '../context/AuthContext'
import { __resetNotebookFlags } from './journal-2-0/lib/offline/notebookFlags'

// The outbox says when a report's recording has arrived at the server; here the test says it.
const arrivals = vi.hoisted(() => new Set())
vi.mock('../components/help/reportOutbox', async (original) => ({
  ...(await original()),
  onRecordingArrived: (fn) => { arrivals.add(fn); return () => { arrivals.delete(fn) } },
}))

let ticket
let messages
let posts
let responseTime
let recording

beforeEach(() => {
  __resetNotebookFlags()
  window.localStorage.clear()   // a reply and a new message are kept on this device as they are typed
  posts = []
  responseTime = { median_minutes: null, sample: 0 }
  recording = null
  ticket = { id: 't1', subject: 'Chart froze', status: 'in_progress', category: 'bug', created_at: '2026-12-10 10:00:00',
    updated_at: '2026-12-10 11:00:00', admin_seen_at: null, rating: null }
  messages = [
    { id: 'm1', sender_role: 'user', message: 'It froze', created_at: '2026-12-10 10:00:00' },
    { id: 'm2', sender_role: 'admin', message: 'Fixed, try now', created_at: '2026-12-10 11:00:00' },
  ]
  global.fetch = vi.fn(async (url, init) => {
    const u = String(url)
    if (init?.method === 'POST') {
      posts.push({ url: u, body: init.body ? JSON.parse(init.body) : null })
      if (u.endsWith('/resolve')) { ticket = { ...ticket, status: 'resolved', resolved_by: 'member' } }
      if (u.endsWith('/rating')) { ticket = { ...ticket, rating: JSON.parse(init.body).rating } }
      return { ok: true, json: async () => ({ ok: true }) }
    }
    if (u === '/api/auth/support/response-time') return { ok: true, json: async () => responseTime }
    if (u === '/api/auth/tickets/t1') return { ok: true, status: 200, json: async () => ({ ticket, messages }) }
    if (u === '/api/auth/tickets/t1/attachments') return { ok: true, json: async () => ({ attachments: [] }) }
    if (u === '/api/auth/tickets/t1/recording') return { ok: true, json: async () => ({ recording }) }
    if (u === '/api/auth/tickets') return { ok: true, json: async () => [] }
    if (u === '/api/auth/faq-votes') return { ok: true, json: async () => ({ votes: [] }) }
    if (u === '/api/support/status') return { ok: true, json: async () => ({ status: 'operational', components: [] }) }
    return { ok: true, json: async () => ({}) }
  })
})
afterEach(() => { vi.restoreAllMocks() })

function open(entry = '/support?t=t1') {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <AuthContext.Provider value={{ user: { id: 'u1', email: 'm@local.dev' }, plan: 'pro', isPaid: true }}>
        <MemoryRouter initialEntries={[entry]}>
          <Routes><Route path="/support" element={<Support />} /></Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    </SWRConfig>,
  )
}

describe('a conversation shows where it stands', () => {
  it('its number and the server\'s word lead the head (Release 2: the three-step strip is gone)', async () => {
    ticket = { ...ticket, public_no: 1042, kind: 'problem', status_word: 'We replied' }
    open()
    const subject = await screen.findByRole('heading', { level: 2, name: 'Chart froze' })
    const lead = subject.previousElementSibling
    expect(lead.textContent).toBe('Report 1042We replied')
    expect(screen.queryByRole('list', { name: 'Where this conversation is' })).toBeNull()
  })

  it('"Seen by support" sits under the member\'s latest message once the team has opened it after that', async () => {
    messages = [{ id: 'm1', sender_role: 'user', message: 'It froze', created_at: '2026-12-10 10:00:00' }]
    ticket.admin_seen_at = '2026-12-10 10:05:00'
    open()
    expect(await screen.findByText('Seen by support')).toBeInTheDocument()
  })

  it('no receipt while the team has not opened it since the member wrote', async () => {
    messages = [{ id: 'm1', sender_role: 'user', message: 'It froze', created_at: '2026-12-10 10:00:00' }]
    ticket.admin_seen_at = '2026-12-10 09:00:00'
    open()
    await screen.findByText('It froze')
    expect(screen.queryByText('Seen by support')).toBeNull()
  })
})

describe('the report’s recording (2026-12-26)', () => {
  it('sits under the report’s first message, as in the report box, and plays in place', async () => {
    recording = { id: 'v1', url: '/api/auth/tickets/t1/recordings/one.webm', seconds: 7, amounts_hidden: false, message_id: 'm1' }
    open()
    const chip = await screen.findByRole('button', { name: 'Watch the recording, 0:07, amounts showing' })
    expect(chip.closest('li')).toBe(screen.getByText('It froze').closest('li'))
    fireEvent.click(chip)
    expect(screen.getByRole('dialog', { name: 'Your recording' }).querySelector('video').getAttribute('src'))
      .toBe('/api/auth/tickets/t1/recordings/one.webm')
  })

  it('⛔ one that arrives after the conversation was opened (it goes up after the words) shows then, with no reload', async () => {
    open()
    await screen.findByText('Fixed, try now')
    expect(document.querySelector('[data-recording-chip]')).toBeNull()
    expect(arrivals.size).toBe(1)
    recording = { id: 'v1', url: '/api/auth/tickets/t1/recordings/one.webm', seconds: 9, amounts_hidden: true, message_id: 'm1' }
    // another report's recording changes nothing here
    await act(async () => { for (const fn of [...arrivals]) fn('t2') })
    expect(document.querySelector('[data-recording-chip]')).toBeNull()
    await act(async () => { for (const fn of [...arrivals]) fn('t1') })
    const chip = await screen.findByRole('button', { name: /Watch the recording, 0:09/ })
    expect(chip.closest('li')).toBe(screen.getByText('It froze').closest('li'))
  })

  it('a report without one shows none', async () => {
    open()
    await screen.findByText('Fixed, try now')
    expect(document.querySelector('[data-recording-chip]')).toBeNull()
  })
})

describe('closing the loop', () => {
  it('after our reply: "Yes, it\'s solved" resolves it, then "How did we do?" takes a rating', async () => {
    open()
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, it’s solved' }))
    await waitFor(() => expect(posts.map(p => p.url)).toContain('/api/auth/tickets/t1/resolve'))
    expect(await screen.findByText(/You marked this solved/)).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: 'Not good' }))
    fireEvent.change(screen.getByPlaceholderText('What should we have done better?'), { target: { value: 'too slow' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send rating' }))
    await waitFor(() => expect(posts.find(p => p.url.endsWith('/rating'))?.body).toEqual({ rating: 1, comment: 'too slow' }))
    expect(await screen.findByText(/You rated this conversation/)).toBeInTheDocument()
  })

  it('no "solved?" question while the member spoke last (it is waiting on us)', async () => {
    messages = [...messages, { id: 'm3', sender_role: 'user', message: 'still broken', created_at: '2026-12-10 12:00:00' }]
    open()
    await screen.findByText('still broken')
    expect(screen.queryByRole('button', { name: 'Yes, it’s solved' })).toBeNull()
  })
})

describe('unread and the promised reply time', () => {
  it('the server\'s unread wins over this browser\'s marker', () => {
    expect(hasNewReply({ id: 'x', last_sender: 'admin', updated_at: '2026-12-10 11:00:00', unread: 0 })).toBe(false)
    expect(hasNewReply({ id: 'x', last_sender: 'user', updated_at: '2026-12-10 11:00:00', unread: 1 })).toBe(true)
  })

  it('the promise is the measured median once there are five answered conversations', () => {
    expect(replyPromise({ median_minutes: 30, sample: 4 })).toBe('We reply within one business day')
    expect(replyPromise({ median_minutes: 30, sample: 5 })).toBe('We usually reply in under an hour')
    expect(replyPromise({ median_minutes: 170, sample: 9 })).toBe('We usually reply in about 3 hours')
    expect(replyPromise({ median_minutes: 60 * 30, sample: 9 })).toBe('We usually reply in about 1 day')
    expect(replyPromise(null)).toBe('We reply within one business day')
  })

  it('the Support page says the measured time', async () => {
    responseTime = { median_minutes: 125, sample: 12 }
    open('/support')
    expect(await screen.findByText(/We usually reply in about 2 hours, and email you when we do/)).toBeInTheDocument()
  })
})

describe('when the server refuses what was sent', () => {
  // A limit is not a connection problem: saying it is one sends the member to check the wrong thing.
  const TOO_MANY = 'You’ve sent a lot in the last hour. Give it a little while, then try again.'
  function onPost(match, answer) {
    const real = globalThis.fetch
    globalThis.fetch = vi.fn(async (url, init) => {
      if (init?.method === 'POST' && match(String(url))) return answer()
      return real(url, init)
    })
  }

  it('a reply over the hourly limit says so, and the reply stays in the box', async () => {
    onPost(u => u.endsWith('/messages'), () => ({ ok: false, status: 429, json: async () => ({ error: 'Rate limit exceeded: 60 per 1 hour' }) }))
    open()
    const box = await screen.findByLabelText('Your reply')
    expect(box).toHaveAttribute('maxlength', '5000')
    fireEvent.change(box, { target: { value: 'Any news?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    expect(await screen.findByText(`${TOO_MANY} Your reply is still in the box.`)).toBeInTheDocument()
    expect(box.value).toBe('Any news?')
  })

  it('CONTROL: a reply that never reached the server still says it did not send', async () => {
    onPost(u => u.endsWith('/messages'), () => { throw new TypeError('Failed to fetch') })
    open()
    const box = await screen.findByLabelText('Your reply')
    fireEvent.change(box, { target: { value: 'Any news?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    expect(await screen.findByText('Your reply didn’t send. Try again; it is still in the box.')).toBeInTheDocument()
    expect(box.value).toBe('Any news?')
  })

  it('a new conversation the server refuses says the server’s sentence, not the "it didn’t send" line', async () => {
    onPost(u => u === '/api/auth/tickets', () => ({ ok: false, status: 400, json: async () => ({ detail: 'Message must be 1-5000 characters' }) }))
    open('/support?view=new')
    const subject = await screen.findByPlaceholderText('In a few words, what’s happening?')
    const message = screen.getByPlaceholderText('What did you do, what did you expect, and what happened instead?')
    expect([subject.getAttribute('maxlength'), message.getAttribute('maxlength')]).toEqual(['200', '5000'])
    fireEvent.change(subject, { target: { value: 'Chart froze' } })
    fireEvent.change(message, { target: { value: 'It froze at the open.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send to support' }))
    expect(await screen.findByText('Message must be 1-5000 characters. What you wrote is still here.')).toBeInTheDocument()
    expect(screen.queryByText(/It didn’t send/)).toBeNull()
    expect([subject.value, message.value]).toEqual(['Chart froze', 'It froze at the open.'])
  })

  it('CONTROL: a new conversation that never reached the server says it didn’t send and that the words are kept', async () => {
    onPost(u => u === '/api/auth/tickets', () => { throw new TypeError('Failed to fetch') })
    open('/support?view=new')
    fireEvent.change(await screen.findByPlaceholderText('In a few words, what’s happening?'), { target: { value: 'Chart froze' } })
    fireEvent.change(screen.getByPlaceholderText('What did you do, what did you expect, and what happened instead?'), { target: { value: 'It froze.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send to support' }))
    expect(await screen.findByText('It didn’t send. Your words are still here. Try again.')).toBeInTheDocument()
  })
})
