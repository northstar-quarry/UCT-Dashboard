/**
 * The Admin console (2026-12-09): one section at a time, chosen by ?section=, each loading only its own data; every
 * account-changing action asks first; and the audit log's list of admin actions is the server's own list.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import Admin, { ADMIN_ACTIONS, ADMIN_SECTIONS, ADMIN_TOOLS, actionLabel } from './Admin'

const MEMBER = { id: 'u1', email: 'pat@example.com', display_name: 'Pat', sub_status: null, plan: 'free', email_verified: 1, created_at: '2026-12-01 10:00:00', tags: [] }

function answer(url, init = {}) {
  const u = String(url)
  if (u.includes('/admin/users?') || u.endsWith('/admin/users')) return [MEMBER]
  if (u.includes('/admin/stats')) return { total_users: 3, pro_subscribers: 1, mrr: 200, new_signups_7d: 1, signups_by_day: [] }
  if (u.includes('/admin/tickets/stats')) return { open: 2, in_progress: 0, resolved: 1 }
  if (u.includes('/admin/active-now')) return { count: 0, users: [] }
  if (u.includes('/api/maintenance')) return { maintenance: false }
  if (u.includes('/admin/comp-access') && init.method === 'POST') return { ok: true }
  if (u.includes('/admin/activity')) return [
    { action: 'comp_granted', email: 'pat@example.com', details: 'by admin a@x', created_at: '2026-12-09 10:00:00' },
    { action: 'login', email: 'pat@example.com', created_at: '2026-12-09 09:00:00' },
  ]
  if (u.includes('/admin/todos') || u.includes('mrr-history') || u.includes('/admin/tickets')) return []
  return {}
}

let calls
beforeEach(() => {
  calls = []
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET' })
    return { ok: true, status: 200, json: async () => answer(url, init) }
  }))
})
afterEach(() => { vi.unstubAllGlobals() })

function open(path = '/admin') {
  return render(<MemoryRouter initialEntries={[path]}><Admin /></MemoryRouter>)
}
const asked = (frag) => calls.some(c => c.url.includes(frag))

describe('Admin console sections', () => {
  it('opens on Overview, marked current in the rail, and loads only what Overview shows', async () => {
    open('/admin')
    const nav = screen.getByRole('navigation', { name: 'Admin sections' })
    expect(within(nav).getByRole('link', { name: /Overview/ })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('heading', { level: 2, name: 'Overview' })).toBeInTheDocument()
    await waitFor(() => expect(asked('/admin/stats')).toBe(true))
    await new Promise(r => setTimeout(r, 450)) // past the member search's 300 ms debounce, or this cannot see it
    expect(asked('/admin/users?')).toBe(false)
    expect(asked('/admin/activity')).toBe(false)
    expect(asked('/admin/feedback')).toBe(false)
  })

  it('the Members section loads the member list and not the overview numbers', async () => {
    open('/admin?section=members')
    expect(await screen.findByRole('button', { name: 'pat@example.com' })).toBeInTheDocument()
    expect(asked('/admin/stats')).toBe(false)
    expect(asked('mrr-history')).toBe(false)
  })

  it('an unknown ?section= falls back to Overview instead of an empty page', () => {
    open('/admin?section=nope')
    expect(screen.getByRole('heading', { level: 2, name: 'Overview' })).toBeInTheDocument()
  })

  it('Overview leads with tickets waiting on us and how long the oldest has waited, late after a day', async () => {
    const stamp = new Date(Date.now() - 30 * 3.6e6).toISOString().slice(0, 19).replace('T', ' ') // 30 h ago, server style
    const base = answer
    vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
      const body = String(url).includes('/admin/tickets/stats')
        ? { open: 3, in_progress: 0, resolved: 1, waiting: 1, oldest_waiting_at: stamp } : base(url, init)
      return { ok: true, status: 200, json: async () => body }
    }))
    open('/admin')
    const row = await screen.findByRole('button', { name: /1 conversation waiting for a reply/ })
    expect(row).toHaveTextContent('oldest has waited 30h')
    expect(row.className).toMatch(/attentionLate/)
  })

  it('an open ticket we already answered is not counted as waiting', async () => {
    const base = answer
    vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
      const body = String(url).includes('/admin/tickets/stats')
        ? { open: 2, in_progress: 0, resolved: 0, waiting: 0, oldest_waiting_at: null } : base(url, init)
      return { ok: true, status: 200, json: async () => body }
    }))
    open('/admin')
    await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: 'Overview' })).toBeInTheDocument())
    await new Promise(r => setTimeout(r, 50))
    expect(screen.queryByText(/waiting for a reply/)).toBeNull()
  })

  // What the badge counts is who is WAITING ON US, never what is merely open (2026-12-23): five open tickets we
  // already answered are nobody's wait.
  function withTicketStats(stats, extra) {
    const base = answer
    vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
      const u = String(url)
      calls.push({ url: u, method: init.method || 'GET' })
      const own = extra?.(u, init)
      if (own) return own
      return { ok: true, status: 200, json: async () => (u.includes('/admin/tickets/stats') ? stats : base(url, init)) }
    }))
  }

  it('the Support rail badge counts who is waiting on us, not what is open', async () => {
    withTicketStats({ open: 5, in_progress: 1, resolved: 1, waiting: 2, oldest_waiting_at: '2026-12-09 10:00:00' })
    open('/admin')
    const nav = screen.getByRole('navigation', { name: 'Admin sections' })
    const badge = await within(nav).findByLabelText('2 waiting on us')
    expect(badge).toHaveTextContent(/^2$/)
    expect(within(nav).queryByLabelText(/open/)).toBeNull()
    expect(within(nav).queryByText('5')).toBeNull()
  })

  it('no badge when nobody waits, however many tickets are open', async () => {
    withTicketStats({ open: 5, in_progress: 0, resolved: 0, waiting: 0, oldest_waiting_at: null })
    open('/admin')
    const nav = screen.getByRole('navigation', { name: 'Admin sections' })
    await waitFor(() => expect(asked('/admin/tickets/stats')).toBe(true))
    await new Promise(r => setTimeout(r, 50))
    expect(within(nav).queryByLabelText(/waiting on us/)).toBeNull()
    expect(within(nav).queryByLabelText(/open/)).toBeNull()
    expect(within(nav).getByRole('link', { name: 'Support inbox' })).toBeInTheDocument()
  })

  it('the phone section menu says the same count in words, and nothing at zero', async () => {
    withTicketStats({ open: 5, in_progress: 0, resolved: 0, waiting: 2, oldest_waiting_at: '2026-12-09 10:00:00' })
    const first = open('/admin')
    await within(screen.getByRole('navigation', { name: 'Admin sections' })).findByLabelText('2 waiting on us')
    fireEvent.click(screen.getByRole('button', { name: 'Admin section: Overview' }))
    expect(screen.getByRole('option', { name: 'Support inbox (2 waiting on us)' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /open\)/ })).toBeNull()
    first.unmount()

    withTicketStats({ open: 5, in_progress: 0, resolved: 0, waiting: 0, oldest_waiting_at: null })
    open('/admin')
    await waitFor(() => expect(asked('/admin/tickets/stats')).toBe(true))
    await new Promise(r => setTimeout(r, 50))
    fireEvent.click(screen.getByRole('button', { name: 'Admin section: Overview' }))
    expect(screen.getByRole('option', { name: 'Support inbox' })).toBeInTheDocument()
  })

  // The count was read once, when the page opened, and then sat still (2026-12-26). It is read again every minute
  // while the page is looked at, and at once when the tab is looked at again.
  describe('the Support badge keeps itself current', () => {
    const statsReads = () => calls.filter(c => c.url.includes('/admin/tickets/stats')).length
    afterEach(() => {
      vi.useRealTimers()
      vi.restoreAllMocks()
      delete document.visibilityState
    })

    it('reads the count again every minute', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      const stats = { open: 5, in_progress: 0, resolved: 0, waiting: 2, oldest_waiting_at: '2026-12-09 10:00:00' }
      withTicketStats(stats)
      open('/admin')
      const nav = screen.getByRole('navigation', { name: 'Admin sections' })
      await within(nav).findByLabelText('2 waiting on us')
      const before = statsReads()
      stats.waiting = 3                                         // a member wrote while the page sat open
      await act(async () => { vi.advanceTimersByTime(60000) })
      expect(statsReads()).toBe(before + 1)
      expect(await within(nav).findByLabelText('3 waiting on us')).toHaveTextContent(/^3$/)
    })

    it('reads it at once when the tab is looked at again, and not while it is hidden', async () => {
      const real = Date.now.bind(Date)
      let skew = 0
      let tab = 'visible'
      vi.spyOn(Date, 'now').mockImplementation(() => real() + skew)
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => tab })
      const show = (state) => { tab = state; act(() => { document.dispatchEvent(new Event('visibilitychange')) }) }
      const stats = { open: 5, in_progress: 0, resolved: 0, waiting: 2, oldest_waiting_at: '2026-12-09 10:00:00' }
      withTicketStats(stats)
      open('/admin')
      const nav = screen.getByRole('navigation', { name: 'Admin sections' })
      await within(nav).findByLabelText('2 waiting on us')
      const before = statsReads()
      show('hidden')
      skew += 10 * 60000
      stats.waiting = 0
      expect(statsReads()).toBe(before)
      show('visible')
      await waitFor(() => expect(statsReads()).toBe(before + 1))
      await waitFor(() => expect(within(nav).queryByLabelText(/waiting on us/)).toBeNull())
    })

    it('on the Support section the inbox asks for the count as it reads its list: one read a minute, not two', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      withTicketStats({ open: 1, in_progress: 0, resolved: 0, waiting: 1, oldest_waiting_at: '2026-12-10 10:00:00' })
      open('/admin?section=support')
      await waitFor(() => expect(statsReads()).toBeGreaterThan(0))
      await act(async () => { vi.advanceTimersByTime(1000) })
      const before = statsReads()
      await act(async () => { vi.advanceTimersByTime(60000) })
      expect(statsReads()).toBe(before + 1)
    })
  })

  // /admin?section=support&t=<id> is the link the digest and the Discord notices carry.
  const THREAD = {
    ticket: { id: 't1', subject: 'Chart froze', status: 'open', priority: 'normal', user_display_name: 'Pat Member', created_at: '2026-12-10 10:00:00', user_id: 'u1' },
    messages: [{ id: 'm1', sender_role: 'user', message: 'It froze', created_at: '2026-12-10 10:00:00' }],
    member: null,
  }
  const oneThread = (u) => {
    if (u.endsWith('/admin/tickets/t1')) return { ok: true, status: 200, json: async () => THREAD }
    if (u.endsWith('/tickets/t1/attachments')) return { ok: true, status: 200, json: async () => ({ attachments: [] }) }
    return null
  }

  it('a link to a conversation opens the Support inbox with that conversation', async () => {
    withTicketStats({ open: 1, in_progress: 0, resolved: 0, waiting: 1, oldest_waiting_at: '2026-12-10 10:00:00' }, oneThread)
    open('/admin?section=support&t=t1')
    expect(screen.getByRole('heading', { level: 2, name: 'Support inbox' })).toBeInTheDocument()
    const d = await screen.findByRole('dialog', { name: 'Conversation' })
    expect(await within(d).findByRole('heading', { name: 'Chart froze' })).toBeInTheDocument()
    expect(within(d).getByText('It froze')).toBeInTheDocument()
  })

  it('leaving the Support section drops the open conversation: coming back does not reopen it', async () => {
    withTicketStats({ open: 1, in_progress: 0, resolved: 0, waiting: 1, oldest_waiting_at: '2026-12-10 10:00:00' }, oneThread)
    open('/admin?section=support&t=t1')
    await screen.findByRole('dialog', { name: 'Conversation' })
    fireEvent.click(screen.getByRole('button', { name: /^Admin section: Support inbox/ }))
    fireEvent.click(screen.getByRole('option', { name: 'Audit log' }))
    expect(await screen.findByRole('heading', { level: 2, name: 'Audit log' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Conversation' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Admin section: Audit log' }))
    fireEvent.click(screen.getByRole('option', { name: /^Support inbox/ }))
    expect(await screen.findByRole('heading', { level: 2, name: 'Support inbox' })).toBeInTheDocument()
    await new Promise(r => setTimeout(r, 50))
    expect(screen.queryByRole('dialog', { name: 'Conversation' })).toBeNull()
  })

  it('Review tools links every dedicated admin page, including the two that were linked from nowhere', () => {
    open('/admin?section=tools')
    for (const t of ADMIN_TOOLS) expect(screen.getByRole('link', { name: new RegExp(t.label) })).toHaveAttribute('href', t.to)
    const hrefs = ADMIN_TOOLS.map(t => t.to)
    expect(hrefs).toContain('/admin/rare-preview')
    expect(hrefs).toContain('/admin/landing-analytics')
  })

  it('every section has a label, an icon and a one-line description', () => {
    expect(ADMIN_SECTIONS.length).toBeGreaterThanOrEqual(8)
    for (const s of ADMIN_SECTIONS) { expect(s.label).toBeTruthy(); expect(s.icon).toBeTruthy(); expect(s.lede.length).toBeGreaterThan(20) }
  })
})

describe('account changes ask first', () => {
  it('Comp opens a confirm; Cancel sends nothing; Comp sends one request', async () => {
    open('/admin?section=members')
    fireEvent.click(await screen.findByRole('button', { name: 'Comp' }))
    let dialog = screen.getByRole('alertdialog', { name: 'Comp this member?' })
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(calls.filter(c => c.url.includes('comp-access')).length).toBe(0)

    fireEvent.click(screen.getByRole('button', { name: 'Comp' }))
    dialog = screen.getByRole('alertdialog', { name: 'Comp this member?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Comp' }))
    await waitFor(() => expect(calls.filter(c => c.url.includes('comp-access') && c.method === 'POST').length).toBe(1))
    expect(await screen.findByRole('status')).toHaveTextContent('Comped pat@example.com.')
  })

  it('Escape cancels the confirm', async () => {
    open('/admin?section=members')
    fireEvent.click(await screen.findByRole('button', { name: 'Comp' }))
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' })
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('Delete needs the email typed before it can be confirmed', async () => {
    open('/admin?section=members')
    fireEvent.click(await screen.findByRole('button', { name: 'Delete pat@example.com' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Delete this account?' })
    const go = within(dialog).getByRole('button', { name: 'Delete account' })
    expect(go).toBeDisabled()
    fireEvent.change(within(dialog).getByLabelText('Type pat@example.com to confirm'), { target: { value: 'pat@example' } })
    expect(go).toBeDisabled()
    fireEvent.change(within(dialog).getByLabelText('Type pat@example.com to confirm'), { target: { value: 'pat@example.com' } })
    expect(go).toBeEnabled()
    expect(calls.some(c => c.method === 'DELETE')).toBe(false)
  })

  it('a failed comp says so instead of failing silently', async () => {
    fetch.mockImplementation(async (url, init = {}) => {
      calls.push({ url: String(url), method: init.method || 'GET' })
      if (String(url).includes('comp-access')) return { ok: false, status: 500, json: async () => ({ detail: 'Stripe said no' }) }
      return { ok: true, status: 200, json: async () => answer(url, init) }
    })
    open('/admin?section=members')
    fireEvent.click(await screen.findByRole('button', { name: 'Comp' }))
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Comp' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Stripe said no')
  })
})

describe('the audit log', () => {
  it('shows admin actions by default, in words, and every activity on request', async () => {
    open('/admin?section=audit')
    expect(await screen.findByText('Comped')).toBeInTheDocument()
    expect(screen.getByText('Admin actions')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show all activity' }))
    expect(screen.getByText('All account activity')).toBeInTheDocument()
  })

  it('reads a stored action in sentence case, whatever its case', () => {
    expect(actionLabel('comp_granted')).toBe('Comped')
    expect(actionLabel('COMP_GRANTED')).toBe('Comped')
    expect(actionLabel('some_new_thing')).toBe('Some new thing')
  })

  // The list was hand-typed and wrong twice over (names the server never logged, and maintenance_toggled missing).
  // This reads the server's admin routes and requires every name they log to be in ADMIN_ACTIONS.
  function adminLoggedActions(source) {
    const names = new Set()
    const blocks = source.split(/\n@router\./)
    for (const b of blocks) {
      const path = /^\w+\("([^"]+)"/.exec(b)?.[1]
      if (!path || !path.startsWith('/admin')) continue
      for (const m of b.matchAll(/log_activity\([^,]+,\s*"([a-z_]+)"/g)) names.add(m[1])
    }
    return names
  }

  it('every action an admin route logs is in ADMIN_ACTIONS', () => {
    const src = readFileSync(resolve(__dirname, '../../../api/routers/auth.py'), 'utf8')
    const logged = adminLoggedActions(src)
    expect(logged.size, 'non-vacuity: the admin routes log at least eight kinds of action').toBeGreaterThanOrEqual(8)
    const missing = [...logged].filter(n => !ADMIN_ACTIONS.has(n))
    expect(missing).toEqual([])
  })

  it('CONTROL: the reader finds an admin route\'s action and ignores a member route\'s', () => {
    const fake = 'x\n@router.post("/admin/thing")\ndef a():\n    log_activity(u, "zz_admin_did")\n@router.post("/me")\ndef b():\n    log_activity(u, "zz_member_did")\n'
    expect([...adminLoggedActions(fake)]).toEqual(['zz_admin_did'])
  })
})
