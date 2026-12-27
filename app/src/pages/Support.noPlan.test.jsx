// Support for a signed-in member WITHOUT a paid plan (AuthGuard lets them in since 2026-12-23, provisional): the line to
// the team and their own conversations, and nothing that describes or links to a paid page or sells a plan.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { SWRConfig } from 'swr'
import Support, { REPORT_FROM_PAGE } from './Support'
import { AuthContext } from '../context/AuthContext'
import { __resetNotebookFlags, latchNotebookFlags } from './journal-2-0/lib/offline/notebookFlags'

let tickets

beforeEach(() => {
  __resetNotebookFlags()
  window.localStorage.clear()   // the form keeps half-written words on this device: one test's are not the next one's
  // The Notebook tours are armed, so a paid member's side column lists Walkthroughs (links into the Notebook).
  latchNotebookFlags({ notebook_onboarding_enabled: true, notebook_getting_started_enabled: true })
  tickets = [{ id: 't1', subject: 'Card was declined', status: 'open', category: 'account', message_count: 2,
    last_message: 'We are looking at it', last_sender: 'admin', created_at: '2026-12-20 10:00:00', updated_at: '2026-12-20 11:00:00' }]
  global.fetch = vi.fn(async (url) => {
    const u = String(url)
    if (u === '/api/auth/support/response-time') return { ok: true, json: async () => ({ median_minutes: null, sample: 0 }) }
    if (u === '/api/auth/tickets') return { ok: true, json: async () => tickets }
    if (u === '/api/auth/faq-votes') return { ok: true, json: async () => ({ votes: [] }) }
    if (u === '/api/support/status') return { ok: true, json: async () => ({ status: 'operational', components: [] }) }
    return { ok: true, json: async () => ({}) }
  })
})
afterEach(() => { __resetNotebookFlags(); vi.restoreAllMocks() })

function open({ isPaid, entry = '/support' }) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <AuthContext.Provider value={{ user: { id: 'u1', email: 'm@local.dev' }, plan: isPaid ? 'pro' : 'free', isPaid }}>
        <MemoryRouter initialEntries={[entry]}>
          <Routes><Route path="/support" element={<Support />} /></Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    </SWRConfig>,
  )
}

// Where a link on this page may lead for a member with no plan: this page, mail, or a public page.
const OPEN_TO_THEM = /^(\/support(\?|#|$)|mailto:|\/help$|\/terms$|\/privacy$)/
// Words that sell. "plan" alone is not one (a diagnostic line says "your plan"); a price, an upgrade or a lock is.
const SELLS = /upgrade|unlock|subscribe|pricing|free trial|\$\d|\bpro\b|\bpremium\b/i

describe('the list, with no plan', () => {
  it('is the line to the team and their own conversations', async () => {
    open({ isPaid: false })
    expect(screen.getByRole('heading', { level: 1, name: 'Support' })).toBeInTheDocument()
    expect(screen.getByText('A direct line to the team.')).toBeInTheDocument()
    expect(await screen.findByText('Card was declined')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Your reports' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Talk to us' })).toBeInTheDocument()
    // the page's own button and the "Talk to us" card's: both open the form
    expect(screen.getAllByRole('button', { name: 'Write to us' })).toHaveLength(2)
    expect(screen.queryByRole('button', { name: /Report a problem/ })).toBeNull()
    // "report it from that page" is for a member who has other pages: with no plan this is the only one
    expect(screen.queryByText(REPORT_FROM_PAGE)).toBeNull()
    expect(screen.getByText('We reply within one business day.')).toBeInTheDocument()
  })

  it('shows no answers, tours, feature lists or Floor line, and no link to a page they cannot open', async () => {
    const { container } = open({ isPaid: false })
    await screen.findByText('Card was declined')
    expect(screen.queryByRole('heading', { name: 'Quick answers' })).toBeNull()
    expect(screen.queryByLabelText('Search help')).toBeNull()
    expect(screen.queryByText(/walkthrough/i)).toBeNull()
    expect(screen.queryByRole('heading', { name: 'What is here' })).toBeNull()
    expect(screen.queryByText(/The Floor/)).toBeNull()
    const hrefs = [...container.querySelectorAll('a[href]')].map(a => a.getAttribute('href'))
    expect(hrefs.length, 'non-vacuity: the page has at least the mail link').toBeGreaterThan(0)
    expect(hrefs.filter(h => !OPEN_TO_THEM.test(h))).toEqual([])
  })

  it('says nothing that sells', async () => {
    const { container } = open({ isPaid: false })
    await screen.findByText('Card was declined')
    expect(container.textContent).not.toMatch(SELLS)
  })

  it('CONTROL: a paid member still gets the answers, the search and the Floor line', async () => {
    const { container } = open({ isPaid: true })
    await screen.findByText('Card was declined')
    expect(screen.getByRole('heading', { name: 'Quick answers' })).toBeInTheDocument()
    expect(screen.getByLabelText('Search help')).toBeInTheDocument()
    expect(screen.getByText(/Something wrong on The Floor/)).toBeInTheDocument()
    expect(screen.getByText(REPORT_FROM_PAGE)).toBeInTheDocument()
    expect(screen.getByText('Answers, walkthroughs and a direct line to the team.')).toBeInTheDocument()
    expect(await screen.findByText('Walkthroughs')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'What is here' })).toBeInTheDocument()
    // and the link reader above can see what it looks for: an answer links into Settings, which needs a plan
    fireEvent.click(screen.getByRole('button', { name: 'How do I change my password or profile details?' }))
    const hrefs = [...container.querySelectorAll('a[href]')].map(a => a.getAttribute('href'))
    expect(hrefs).toContain('/settings?section=account')
    expect(OPEN_TO_THEM.test('/settings?section=account')).toBe(false)
  })
})

describe('writing to us, with no plan', () => {
  const typeSubject = (value) => fireEvent.change(screen.getByLabelText('Subject'), { target: { value } })

  it('the form is there and does not suggest answers', async () => {
    open({ isPaid: false, entry: '/support?view=new' })
    expect(screen.getByRole('heading', { name: 'Write to us' })).toBeInTheDocument()
    typeSubject('reset my password')
    expect(screen.queryByText('This might answer it')).toBeNull()
    expect(screen.getByRole('button', { name: 'Send to support' })).toBeInTheDocument()
    expect(within(screen.getByRole('heading', { level: 1, name: 'Support' }).parentElement).getByText('A direct line to the team.')).toBeInTheDocument()
  })

  it('CONTROL: for a paid member the same subject does suggest an answer', async () => {
    open({ isPaid: true, entry: '/support?view=new' })
    typeSubject('reset my password')
    expect(await screen.findByText('This might answer it')).toBeInTheDocument()
  })
})
