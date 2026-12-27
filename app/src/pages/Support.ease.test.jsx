// The Support page's share of the ease-of-use work (2026-12-26): "Is it fixed for you?" on a report we closed as
// fixed, and the line at the top that says what is known to be wrong. The same rules and words as the report panel's
// conversations (lib/supportThread.js, components/help/knownIssue.js).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { SWRConfig } from 'swr'
import Support from './Support'
import { AuthContext } from '../context/AuthContext'
import { __resetNotebookFlags } from './journal-2-0/lib/offline/notebookFlags'

let ticket
let messages
let posts
let status
let refuse          // a POST whose address ends with this is answered 500
let wait            // a POST whose address ends with this waits for `letGo()`
let letGo

beforeEach(() => {
  __resetNotebookFlags()
  window.localStorage.clear()
  posts = []
  refuse = ''
  wait = ''
  letGo = () => {}
  status = { status: 'operational', components: [], notice: null }
  ticket = { id: 't1', public_no: 1042, kind: 'problem', subject: 'Chart froze', status: 'resolved', status_word: 'Fixed',
    resolved_by: 'admin', fix_confirmed: false, category: 'bug', created_at: '2026-12-10 10:00:00',
    updated_at: '2026-12-10 11:00:00', admin_seen_at: null, rating: null }
  messages = [
    { id: 'm1', sender_role: 'user', message: 'It froze', created_at: '2026-12-10 10:00:00' },
    { id: 'm2', sender_role: 'admin', message: 'Fixed, try now', created_at: '2026-12-10 11:00:00' },
  ]
  globalThis.fetch = vi.fn(async (url, init) => {
    const u = String(url)
    if (init?.method === 'POST') {
      posts.push({ url: u, body: init.body ? JSON.parse(init.body) : null })
      if (wait && u.endsWith(wait)) await new Promise((resolve) => { letGo = resolve })
      if (refuse && u.endsWith(refuse)) return { ok: false, status: 500, json: async () => ({}) }
      if (u.endsWith('/fix-confirmed')) ticket = { ...ticket, fix_confirmed: true }
      if (u.endsWith('/messages')) {
        // a reply to a closed report reopens it
        messages = [...messages, { id: `m${messages.length + 1}`, sender_role: 'user', message: JSON.parse(init.body).message, created_at: '2026-12-10 12:00:00' }]
        ticket = { ...ticket, status: 'open', status_word: 'Reopened', resolved_by: null }
        return { ok: true, status: 200, json: async () => ({ id: `m${messages.length}` }) }
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }
    if (u === '/api/auth/support/response-time') return { ok: true, json: async () => ({ median_minutes: null, sample: 0 }) }
    if (u === '/api/auth/tickets/t1') return { ok: true, status: 200, json: async () => ({ ticket, messages }) }
    if (u === '/api/auth/tickets/t1/attachments') return { ok: true, json: async () => ({ attachments: [] }) }
    if (u === '/api/auth/tickets') return { ok: true, json: async () => [] }
    if (u === '/api/auth/faq-votes') return { ok: true, json: async () => ({ votes: [] }) }
    if (u === '/api/support/status') return { ok: true, json: async () => status }
    return { ok: true, json: async () => ({}) }
  })
})
afterEach(() => { __resetNotebookFlags(); vi.restoreAllMocks() })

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
const ask = () => document.querySelector('[data-fix-ask]')

describe('"Is it fixed for you?" on the Support page', () => {
  it('a report we closed as fixed asks, with two buttons, in place of the closed line', async () => {
    open()
    await screen.findByText('Fixed, try now')
    expect(within(ask()).getByText('Is it fixed for you?')).toBeInTheDocument()
    expect(within(ask()).getAllByRole('button').map((b) => b.textContent)).toEqual(['Yes, it’s fixed', 'Still wrong'])
    expect(screen.queryByRole('button', { name: 'Reopen' })).toBeNull()
    expect(screen.queryByText(/^Fixed\. Still wrong\?/)).toBeNull()
  })

  it('"Yes, it’s fixed" is kept by the server; the question gives way to the line that says so', async () => {
    open()
    await screen.findByText('Fixed, try now')
    fireEvent.click(within(ask()).getByRole('button', { name: 'Yes, it’s fixed' }))
    expect(await screen.findByText('Fixed, and you confirmed it. Wrong again? Reply here.')).toBeInTheDocument()
    expect(posts.map((p) => p.url)).toEqual(['/api/auth/tickets/t1/fix-confirmed'])
    expect(ask()).toBeNull()
    expect(screen.getByRole('button', { name: 'Reopen' })).toBeInTheDocument()
    // the two buttons left with the answer: the page says it was heard, and focus goes to the line that took their
    // place (never to the page's body)
    expect(screen.getByText('Thanks for confirming.')).toBeInTheDocument()
    const line = screen.getByText('Fixed, and you confirmed it. Wrong again? Reply here.').closest('[tabindex="-1"]')
    await waitFor(() => expect(document.activeElement).toBe(line))
  })

  it('while "Yes" is on its way the two buttons dim but keep the focus they hold', async () => {
    wait = '/fix-confirmed'
    open()
    await screen.findByText('Fixed, try now')
    const yes = within(ask()).getByRole('button', { name: 'Yes, it’s fixed' })
    yes.focus()
    fireEvent.click(yes)
    await waitFor(() => expect(yes.getAttribute('aria-disabled')).toBe('true'))
    expect(yes.disabled).toBe(false)
    expect(document.activeElement).toBe(yes)
    fireEvent.click(yes)                                   // pressed again meanwhile: still one answer
    letGo()
    expect(await screen.findByText('Fixed, and you confirmed it. Wrong again? Reply here.')).toBeInTheDocument()
    expect(posts.map((p) => p.url)).toEqual(['/api/auth/tickets/t1/fix-confirmed'])
  })

  it('"Still wrong" is a reply: it reopens the report and asks what the member still sees', async () => {
    open()
    await screen.findByText('Fixed, try now')
    fireEvent.click(within(ask()).getByRole('button', { name: 'Still wrong' }))
    expect(await screen.findByText('Reopened. Tell us what you still see.')).toBeInTheDocument()
    expect(posts).toEqual([{ url: '/api/auth/tickets/t1/messages', body: { message: 'It is still wrong.' } }])
    await waitFor(() => expect(ask()).toBeNull())
    expect(screen.getByText('It is still wrong.')).toBeInTheDocument()
  })

  it('a "Yes" the server did not keep says so, and the question stays', async () => {
    refuse = '/fix-confirmed'
    open()
    await screen.findByText('Fixed, try now')
    fireEvent.click(within(ask()).getByRole('button', { name: 'Yes, it’s fixed' }))
    expect(await screen.findByText('We couldn’t save that. Try again.')).toBeInTheDocument()
    expect(ask()).not.toBeNull()
  })

  it('one question at a time: "How did we do?" waits for the answer, then shows', async () => {
    open()
    await screen.findByText('Fixed, try now')
    expect(screen.queryByText('How did we do?')).toBeNull()
    fireEvent.click(within(ask()).getByRole('button', { name: 'Yes, it’s fixed' }))
    expect(await screen.findByText('How did we do?')).toBeInTheDocument()
  })

  it('is not asked once the member has said yes, nor of a report closed another way', async () => {
    ticket = { ...ticket, fix_confirmed: true }
    const first = open()
    await screen.findByText('Fixed, and you confirmed it. Wrong again? Reply here.')
    expect(ask()).toBeNull()
    first.unmount()
    ticket = { ...ticket, fix_confirmed: false, status_word: 'Planned' }
    const second = open()
    await screen.findByText('Planned. More to add? Reply here.')
    expect(ask()).toBeNull()
    second.unmount()
    // a server from before the question existed says nothing about it: "Yes" would have nowhere to go
    const { fix_confirmed: _gone, ...older } = ticket
    ticket = { ...older, status_word: 'Fixed' }
    open()
    await screen.findByText('Fixed, try now')
    expect(ask()).toBeNull()
    expect(screen.getByRole('button', { name: 'Reopen' })).toBeInTheDocument()
  })

  it('a rating given before the question was asked stays on the page, beside the question', async () => {
    ticket = { ...ticket, rating: 3 }
    open()
    await screen.findByText('Fixed, try now')
    expect(ask()).not.toBeNull()
    expect(screen.getByText(/You rated this conversation/)).toBeInTheDocument()
  })
})

describe('the reply box on the Support page', () => {
  beforeEach(() => { ticket = { ...ticket, status: 'open', status_word: 'We replied', resolved_by: null } })

  it('what is typed while a reply is on its way stays in the box: it is the next reply', async () => {
    wait = '/messages'
    open()
    const box = await screen.findByLabelText('Your reply')
    fireEvent.change(box, { target: { value: 'Still frozen' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    fireEvent.change(box, { target: { value: 'Still frozen\nOn the weekly chart too' } })
    letGo()
    expect(await screen.findByText('Still frozen')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send reply' })).toBeInTheDocument())
    expect(box.value).toBe('On the weekly chart too')
    expect(posts.map((p) => p.body.message)).toEqual(['Still frozen'])
  })

  it('a reply sent with nothing typed after it leaves the box empty', async () => {
    open()
    const box = await screen.findByLabelText('Your reply')
    fireEvent.change(box, { target: { value: 'Still frozen' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }))
    expect(await screen.findByText('Still frozen')).toBeInTheDocument()
    await waitFor(() => expect(box.value).toBe(''))
  })

  it('Enter that belongs to an input method does not send', async () => {
    const real = window.matchMedia
    window.matchMedia = (q) => ({ matches: q === '(pointer: fine)', media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
    try {
      open()
      const box = await screen.findByLabelText('Your reply')
      fireEvent.change(box, { target: { value: 'A line' } })
      expect(fireEvent.keyDown(box, { key: 'Enter', keyCode: 229 })).toBe(true)
      expect(posts).toHaveLength(0)
      // CONTROL: a plain Enter does send here
      expect(fireEvent.keyDown(box, { key: 'Enter' })).toBe(false)
      await waitFor(() => expect(posts).toHaveLength(1))
    } finally {
      window.matchMedia = real
    }
  })
})

describe('what is known to be wrong, at the top of the Support page', () => {
  const known = () => document.querySelector('[data-support-known]')

  it('the owner’s notice is said under the heading', async () => {
    status = { status: 'operational', components: [], notice: { text: 'Charts are slow right now. We are on it.' } }
    open('/support')
    await waitFor(() => expect(known()?.textContent).toBe('Charts are slow right now. We are on it.'))
    expect(known().getAttribute('role')).toBe('status')
  })

  it('with no notice, the first part of the service that is not working', async () => {
    status = { status: 'degraded', components: [{ name: 'Charts', status: 'operational' }, { name: 'Alerts', status: 'degraded', detail: 'Delayed' }], notice: null }
    open('/support')
    await waitFor(() => expect(known()?.textContent).toBe('Alerts: Delayed'))
  })

  it('it is there beside an open conversation too', async () => {
    status = { status: 'operational', components: [], notice: { text: 'Alerts are delayed.' } }
    open()
    await screen.findByText('Fixed, try now')
    await waitFor(() => expect(known()?.textContent).toBe('Alerts are delayed.'))
  })

  it('with nothing known there is no line', async () => {
    open('/support')
    await screen.findByRole('heading', { level: 1, name: 'Support' })
    await new Promise((r) => setTimeout(r, 50))
    expect(known()).toBeNull()
  })
})
