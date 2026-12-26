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

beforeEach(() => {
  __resetNotebookFlags()
  window.localStorage.clear()
  posts = []
  refuse = ''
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
    open()
    await screen.findByText('Planned. More to add? Reply here.')
    expect(ask()).toBeNull()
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
