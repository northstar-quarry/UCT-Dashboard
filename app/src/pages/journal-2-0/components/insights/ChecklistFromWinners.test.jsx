import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, within, waitFor, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'

import ChecklistFromWinners from './ChecklistFromWinners'
import {
  ADDED_TEXT, CREATE_FAILED_TEXT, MARK_FAILED_TEXT, MARK_GONE_PREFIX, NO_ACCOUNT_TEXT, NO_REST_TEXT, NONE_TEXT,
  PENDING_MARK_TEXT, TOO_FEW_REST_TEXT, TOO_FEW_TEXT, shareLine,
} from './winnersWords'
import { DISMISSED_SENTENCE } from '../../lib/blocks/rulesApi'
import { WORDING } from '../../lib/sampleSize'

// The running year is left out of a date in words, and the dates here are of 2026.
beforeEach(() => { vi.setSystemTime(new Date('2026-12-28T17:00:00Z')) })
afterEach(() => { vi.useRealTimers() })

// The payload shape checklist_suggestions.suggest builds (tests/test_checklist_suggestions.py).
const ev = (i, r) => ({ tradeRef: `id:t${i}`, tradeId: `t${i}`, symbol: `SYM${i}`, exitDate: `2026-10-${String(10 + i).padStart(2, '0')}`, r })
const PATIENT = {
  tag: 'patient', label: 'Before entry: am I patient?', sourceId: 'winners:patient', pendingMark: null,
  shareBest: 0.45, shareOthers: 0.12, othersTagged: 4,
  evidence: [ev(1, 3.2), ev(2, 2.75), ev(3, 2.5), ev(4, 2.1), ev(5, 1.9), ev(6, 1.6), ev(7, 1.4), ev(8, 1.2), ev(9, 1.0)],
}
const CALM = {
  tag: 'calm', label: 'Before entry: am I calm?', sourceId: 'winners:calm', pendingMark: null,
  shareBest: 0.4, shareOthers: 0.0, othersTagged: 0,
  evidence: [ev(11, 4.0), ev(12, 3.0), ev(13, 2.0), ev(14, 1.8), ev(15, 1.7), ev(16, 1.5), ev(17, 1.3), ev(18, 1.1)],
}
const OK = { status: 'ok', winnerCount: 26, bestCount: 20, restCount: 31, restSample: 'normal', suggestions: [PATIENT, CALM] }
const TOO_FEW = { status: 'too_few', winnerCount: 7, bestCount: 0, restCount: 0, restSample: 'too_few', suggestions: [] }

const SUGG = '/api/j2/insights/checklist-suggestions'
const RULES_POST = '/api/j2/accounts/acc1/rules'
const RULE_PUT = '/api/j2/trader-blocks/rules/r-new'
const RULES_RE = /^\/api\/j2\/accounts\/[^/]+\/rules/
const PUT_RE = /^\/api\/j2\/trader-blocks\/rules\/[^/]+$/

/**
 * A fetch that answers the reads and the two rule writes; every other request rejects loudly.
 * `suggestions` is a payload, or a function of how many times the suggestions were read (so a test
 * can show the server's list after a write). A put result is true, false (a 500) or 'gone' (a 404).
 */
function fakeFetch({ suggestions = OK, createOk = true, putResults = [true] } = {}) {
  const puts = [...putResults]
  let reads = 0
  return vi.fn(async (url, opts = {}) => {
    const method = (opts.method || 'GET').toUpperCase()
    const json = (status, body) => ({ ok: status < 400, status, json: async () => body })
    if (method === 'GET' && url.startsWith(SUGG)) {
      reads += 1
      return json(200, typeof suggestions === 'function' ? suggestions(reads) : suggestions)
    }
    if (method === 'GET' && RULES_RE.test(url)) return json(200, [])
    if (method === 'POST' && RULES_RE.test(url)) {
      return createOk ? json(200, { id: 'r-new', label: JSON.parse(opts.body).label, beforeEntry: false }) : json(500, {})
    }
    if (method === 'PUT' && PUT_RE.test(url)) {
      const r = puts.length ? puts.shift() : true
      if (r === 'gone') return json(404, { detail: 'rule_dismissed' })
      return r ? json(200, { id: 'r-new', beforeEntry: true }) : json(500, { detail: 'boom' })
    }
    throw new Error(`unexpected request ${method} ${url}`)
  })
}

const suggestionReads = (fetchMock) => fetchMock.mock.calls.filter(([u, o = {}]) => u.startsWith(SUGG) && !o.method).length

const writes = (fetchMock) => fetchMock.mock.calls
  .map(([url, opts = {}]) => ({ url, method: (opts.method || 'GET').toUpperCase(), body: opts.body }))
  .filter((c) => c.method !== 'GET')

function renderPanel(props = { accountId: 'acc1' }) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <MemoryRouter><ChecklistFromWinners {...props} /></MemoryRouter>
    </SWRConfig>,
  )
}

// A tag is shown in words: "patient" is "Patient".
const card = (tag) => screen.getByText(tag, { selector: 'span' }).closest('li')
// M5: a rule is worded in a real window: modal, with the focus kept in it and given back when it closes.
const pop = () => screen.getByRole('dialog', { name: 'Make a rule' })

beforeEach(() => { localStorage.clear() })

describe('ChecklistFromWinners — reading', () => {
  it('renders the too_few sentence', async () => {
    globalThis.fetch = fakeFetch({ suggestions: TOO_FEW })
    renderPanel()
    expect(await screen.findByText(TOO_FEW_TEXT)).toBeInTheDocument()
    expect(TOO_FEW_TEXT).toBe('Log at least 10 winning share trades, and this suggests checklist items from the feelings you tag on them.')
    expect(screen.queryByRole('button', { name: /add to my checklist/i })).not.toBeInTheDocument()
  })

  it('renders a suggestion with its share line and evidence links to each trade page', async () => {
    globalThis.fetch = fakeFetch()
    renderPanel()
    const patient = within(await screen.findByText('Patient', { selector: 'span' }).then((n) => n.closest('li')))
    expect(patient.getByText('On 9 of your 20 best trades, on 4 of 31 others')).toBeInTheDocument()
    expect(patient.queryByRole('link')).not.toBeInTheDocument()                 // the trades wait until they are asked for
    const opener = patient.getByRole('button', { name: 'Show the best trades tagged Patient' })
    expect(opener).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(opener)
    const links = within(patient.getByRole('list', { name: 'Best trades tagged Patient' })).getAllByRole('link')
    expect(links).toHaveLength(9)
    expect(links[0]).toHaveAttribute('href', '/journal-2-0/trade/t1')
    expect(links[0]).toHaveTextContent('SYM1 Oct 11 +3.20R')
    expect(patient.getByRole('button', { name: /add to my checklist/i })).toBeInTheDocument()
    expect(shareLine(CALM, 20, 31)).toBe('On 8 of your 20 best trades, on 0 of 31 others')   // I3: both counts
    // The request carries the account.
    expect(globalThis.fetch.mock.calls.some(([u]) => u === `${SUGG}?account_id=acc1`)).toBe(true)
  })

  it('an ok book with no suggestions says so, and All accounts lists them without an add door', async () => {
    globalThis.fetch = fakeFetch({ suggestions: { ...OK, suggestions: [] } })
    const { unmount } = renderPanel()
    expect(await screen.findByText(NONE_TEXT)).toBeInTheDocument()
    unmount()
    globalThis.fetch = fakeFetch()
    renderPanel({ accountId: null })
    expect(await screen.findByText(NO_ACCOUNT_TEXT)).toBeInTheDocument()
    expect(screen.getByText('Patient', { selector: 'span' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /add to my checklist/i })).not.toBeInTheDocument()
    expect(globalThis.fetch.mock.calls.every(([u]) => !u.includes('/accounts/'))).toBe(true)
    expect(globalThis.fetch.mock.calls.some(([u]) => u === SUGG)).toBe(true)
  })
})

describe('ChecklistFromWinners — accepting', () => {
  async function openAndSave(tag, label) {
    const item = within(card(tag))
    fireEvent.click(item.getByRole('button', { name: /add to my checklist/i }))
    const dialog = within(pop())
    const input = dialog.getByLabelText('Your rule')
    expect(input).toHaveValue(`Before entry: am I ${tag.toLowerCase()}?`)        // pre-filled
    // The evidence line is read-only text, not a field.
    expect(dialog.getByText(shareLine(tag === 'Patient' ? PATIENT : CALM, 20, 31))).toBeInTheDocument()
    expect(dialog.getAllByRole('textbox')).toHaveLength(1)
    if (label !== undefined) fireEvent.change(input, { target: { value: label } })
    fireEvent.click(dialog.getByRole('button', { name: 'Save rule' }))
  }

  it('accepting POSTs the edited label once, then PUTs before entry true; the suggestion leaves', async () => {
    globalThis.fetch = fakeFetch()
    renderPanel()
    await screen.findByText('Patient', { selector: 'span' })
    await openAndSave('Patient', 'Before entry: am I being patient with this one?')
    expect(await screen.findByText(ADDED_TEXT)).toBeInTheDocument()
    expect(ADDED_TEXT).toBe('Added. It will show in your pre-entry checklist.')
    const w = writes(globalThis.fetch)
    expect(w.map((c) => `${c.method} ${c.url}`)).toEqual([`POST ${RULES_POST}`, `PUT ${RULE_PUT}`])
    const posted = JSON.parse(w[0].body)
    expect(posted.label).toBe('Before entry: am I being patient with this one?')
    expect(posted.evidence).toBe(shareLine(PATIENT, 20, 31))
    expect(posted.sourceId).toBe('winners:patient')                // the server's provenance, echoed
    expect(JSON.parse(w[1].body)).toEqual({ beforeEntry: true })
    expect(screen.queryByText('Patient', { selector: 'span' })).not.toBeInTheDocument()
    expect(screen.getByText('Calm', { selector: 'span' })).toBeInTheDocument()
    // M3: the suggestions are re-read after the success, so a remount cannot serve the old list.
    await waitFor(() => expect(suggestionReads(globalThis.fetch)).toBeGreaterThanOrEqual(2))
  })

  it('a failed create shows the failure sentence, keeps the suggestion and writes nothing else', async () => {
    globalThis.fetch = fakeFetch({ createOk: false })
    renderPanel()
    await screen.findByText('Patient', { selector: 'span' })
    await openAndSave('Patient')
    expect(await screen.findByText(CREATE_FAILED_TEXT)).toBeInTheDocument()
    expect(CREATE_FAILED_TEXT).toBe('The rule could not be saved. Your words are still here: try again.')
    expect(within(pop()).getByLabelText('Your rule')).toHaveValue('Before entry: am I patient?')   // and they are
    expect(screen.getByText('Patient', { selector: 'span' })).toBeInTheDocument()
    expect(writes(globalThis.fetch).map((c) => c.method)).toEqual(['POST'])
    expect(screen.queryByText(ADDED_TEXT)).not.toBeInTheDocument()
  })

  it('no other write happens: only GETs plus the one rules POST and the one before-entry PUT', async () => {
    globalThis.fetch = fakeFetch()
    renderPanel()
    await screen.findByText('Patient', { selector: 'span' })
    await openAndSave('Calm')
    await screen.findByText(ADDED_TEXT)
    await waitFor(() => expect(globalThis.fetch.mock.calls.length).toBeGreaterThan(2))
    const all = globalThis.fetch.mock.calls.map(([url, opts = {}]) => `${(opts.method || 'GET').toUpperCase()} ${url}`)
    const nonGet = all.filter((c) => !c.startsWith('GET '))
    expect(nonGet).toEqual([`POST ${RULES_POST}`, `PUT ${RULE_PUT}`])
    // Every GET is one of the two reads.
    for (const c of all.filter((x) => x.startsWith('GET '))) {
      expect(c.startsWith(`GET ${SUGG}`) || c.startsWith('GET /api/j2/accounts/acc1/rules')).toBe(true)
    }
  })

  it('a failed PUT says so, and Try again sends one more PUT and never a second POST', async () => {
    globalThis.fetch = fakeFetch({ putResults: [false, true] })
    renderPanel()
    await screen.findByText('Patient', { selector: 'span' })
    await openAndSave('Patient')
    expect(await screen.findByText(MARK_FAILED_TEXT)).toBeInTheDocument()
    expect(MARK_FAILED_TEXT).toBe("Added the rule, but couldn't mark it for before entry.")
    expect(screen.getByText(MARK_FAILED_TEXT).closest('[role="alert"]')).toBeTruthy()
    // The rule exists, so the suggestion has left (it is never offered twice) and no success claimed.
    expect(screen.queryByText('Patient', { selector: 'span' })).not.toBeInTheDocument()
    expect(screen.queryByText(ADDED_TEXT)).not.toBeInTheDocument()
    expect(writes(globalThis.fetch).map((c) => c.method)).toEqual(['POST', 'PUT'])

    fireEvent.click(screen.getByRole('button', { name: /try again/i }))
    expect(await screen.findByText(ADDED_TEXT)).toBeInTheDocument()
    expect(screen.queryByText(MARK_FAILED_TEXT)).not.toBeInTheDocument()
    const w = writes(globalThis.fetch)
    expect(w.map((c) => `${c.method} ${c.url}`)).toEqual([`POST ${RULES_POST}`, `PUT ${RULE_PUT}`, `PUT ${RULE_PUT}`])
    expect(JSON.parse(w[2].body)).toEqual({ beforeEntry: true })
  })

  it('a retry that fails again keeps the sentence and its Try again', async () => {
    globalThis.fetch = fakeFetch({ putResults: [false, false] })
    renderPanel()
    await screen.findByText('Patient', { selector: 'span' })
    await openAndSave('Patient')
    await screen.findByText(MARK_FAILED_TEXT)
    fireEvent.click(screen.getByRole('button', { name: /try again/i }))
    await waitFor(() => expect(writes(globalThis.fetch)).toHaveLength(3))
    expect(await screen.findByRole('button', { name: /try again/i })).not.toBeDisabled()
    expect(screen.getByText(MARK_FAILED_TEXT)).toBeInTheDocument()
    expect(writes(globalThis.fetch).filter((c) => c.method === 'POST')).toHaveLength(1)
  })

  it('renders no emoji', async () => {
    globalThis.fetch = fakeFetch()
    const { container } = renderPanel()
    await screen.findByText('Patient', { selector: 'span' })
    expect(container.textContent).not.toMatch(/\p{Extended_Pictographic}/u)
  })
})

describe('ChecklistFromWinners — fix round 1', () => {
  async function openAndSave(tag) {
    fireEvent.click(within(card(tag)).getByRole('button', { name: /add to my checklist/i }))
    fireEvent.click(within(pop()).getByRole('button', { name: 'Save rule' }))
  }

  it('M2: a tag accepted in one account is offered again in another', async () => {
    globalThis.fetch = fakeFetch()
    const ui = (accountId) => (
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <MemoryRouter><ChecklistFromWinners accountId={accountId} /></MemoryRouter>
      </SWRConfig>
    )
    const { rerender } = render(ui('acc1'))
    await screen.findByText('Patient', { selector: 'span' })
    await openAndSave('Patient')
    await screen.findByText(ADDED_TEXT)
    expect(screen.queryByText('Patient', { selector: 'span' })).not.toBeInTheDocument()
    rerender(ui('acc2'))                     // the same instance, a different account (no key here)
    expect(await screen.findByText('Patient', { selector: 'span' })).toBeInTheDocument()
    expect(globalThis.fetch.mock.calls.some(([u]) => u === `${SUGG}?account_id=acc2`)).toBe(true)
  })

  it('M3: a suggestion the server reports as made-but-unmarked offers the PUT only, never a create', async () => {
    globalThis.fetch = fakeFetch({ suggestions: { ...OK, suggestions: [{ ...PATIENT, pendingMark: 'r-old' }, CALM] } })
    renderPanel()
    const item = within(card(await screen.findByText('Patient', { selector: 'span' }).then(() => 'Patient')))
    expect(item.getByText(PENDING_MARK_TEXT)).toBeInTheDocument()
    expect(item.queryByRole('button', { name: /add to my checklist/i })).not.toBeInTheDocument()
    fireEvent.click(item.getByRole('button', { name: /mark it for before entry/i }))
    expect(await screen.findByText(ADDED_TEXT)).toBeInTheDocument()
    const w = writes(globalThis.fetch)
    expect(w.map((c) => `${c.method} ${c.url}`)).toEqual(['PUT /api/j2/trader-blocks/rules/r-old'])
    expect(JSON.parse(w[0].body)).toEqual({ beforeEntry: true })
  })

  it('M3: a double click on Save makes one rule', async () => {
    globalThis.fetch = fakeFetch()
    renderPanel()
    await screen.findByText('Patient', { selector: 'span' })
    fireEvent.click(within(card('Patient')).getByRole('button', { name: /add to my checklist/i }))
    const save = within(pop()).getByRole('button', { name: 'Save rule' })
    // Both clicks inside one act: React has not re-rendered the disabled button between them, so only
    // the in-flight guard can stop the second.
    act(() => { save.click(); save.click() })
    await screen.findByText(ADDED_TEXT)
    expect(writes(globalThis.fetch).filter((c) => c.method === 'POST')).toHaveLength(1)
  })

  it('M4: a PUT the server will never take ends the retry with a plain sentence and no Try again', async () => {
    globalThis.fetch = fakeFetch({ putResults: ['gone'] })
    renderPanel()
    await screen.findByText('Patient', { selector: 'span' })
    await openAndSave('Patient')
    expect(await screen.findByText(`${MARK_GONE_PREFIX} ${DISMISSED_SENTENCE}`)).toBeInTheDocument()
    expect(screen.queryByText(MARK_FAILED_TEXT)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /try again/i })).not.toBeInTheDocument()
    expect(writes(globalThis.fetch).map((c) => c.method)).toEqual(['POST', 'PUT'])
  })

  it('M4: a retry that comes back gone ends the retry the same way', async () => {
    globalThis.fetch = fakeFetch({ putResults: [false, 'gone'] })
    renderPanel()
    await screen.findByText('Patient', { selector: 'span' })
    await openAndSave('Patient')
    fireEvent.click(await screen.findByRole('button', { name: /try again/i }))
    expect(await screen.findByText(`${MARK_GONE_PREFIX} ${DISMISSED_SENTENCE}`)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /try again/i })).not.toBeInTheDocument()
    expect(writes(globalThis.fetch).filter((c) => c.method === 'POST')).toHaveLength(1)
  })

  it('M5: accepting the last suggestion shows the success sentence and no empty state', async () => {
    const one = { ...OK, suggestions: [PATIENT] }
    // The server's list after the write no longer holds the tag (it is on the checklist).
    globalThis.fetch = fakeFetch({ suggestions: (n) => (n === 1 ? one : { ...OK, suggestions: [] }) })
    renderPanel()
    await screen.findByText('Patient', { selector: 'span' })
    await openAndSave('Patient')
    expect(await screen.findByText(ADDED_TEXT)).toBeInTheDocument()
    await waitFor(() => expect(suggestionReads(globalThis.fetch)).toBeGreaterThanOrEqual(2))
    expect(screen.queryByText(NONE_TEXT)).not.toBeInTheDocument()
    expect(screen.getByText(ADDED_TEXT)).toBeInTheDocument()
  })

  it('an ok book with no rest says there is nothing to compare with', async () => {
    globalThis.fetch = fakeFetch({ suggestions: { ...OK, restCount: 0, suggestions: [] } })
    renderPanel()
    expect(await screen.findByText(NO_REST_TEXT)).toBeInTheDocument()
    expect(screen.queryByText(NONE_TEXT)).not.toBeInTheDocument()
  })

  it('I3: too few other trades to compare: nothing is suggested and the panel says so', async () => {
    globalThis.fetch = fakeFetch({ suggestions: { ...OK, restCount: 6, restSample: 'too_few', suggestions: [] } })
    renderPanel()
    expect(await screen.findByText(TOO_FEW_REST_TEXT)).toBeInTheDocument()
    expect(TOO_FEW_REST_TEXT).toBe('There are too few other trades to compare your best trades with yet.')
    expect(screen.queryByText(NONE_TEXT)).not.toBeInTheDocument()
    expect(screen.queryByText(NO_REST_TEXT)).not.toBeInTheDocument()
  })
})

describe('ChecklistFromWinners — a thin rest is worded (R-T3-FIN-5)', () => {
  it('a thin rest carries the shared wording ("thin sample") beside each share line; a normal one does not', async () => {
    globalThis.fetch = fakeFetch({ suggestions: { ...OK, restCount: 12, restSample: 'thin' } })
    const { unmount } = renderPanel()
    const patient = within(await screen.findByText('Patient', { selector: 'span' }).then((n) => n.closest('li')))
    expect(patient.getByText('On 9 of your 20 best trades, on 4 of 12 others', { exact: false })).toBeInTheDocument()
    expect(patient.getByText('Thin sample')).toBeInTheDocument()
    expect(WORDING.thin).toBe('thin sample')
    unmount()
    globalThis.fetch = fakeFetch()                                    // control: OK's rest is normal (31)
    renderPanel()
    const normal = within(await screen.findByText('Patient', { selector: 'span' }).then((n) => n.closest('li')))
    expect(normal.queryByText(/thin sample/i)).not.toBeInTheDocument()
  })
})

describe('ChecklistFromWinners — the accept form (final fix M5)', () => {
  it('is a modal window with the focus in it; Escape closes it and returns focus to its opener', async () => {
    globalThis.fetch = fakeFetch()
    renderPanel()
    await screen.findByText('Patient', { selector: 'span' })
    const opener = within(card('Patient')).getByRole('button', { name: /add to my checklist/i })
    opener.focus()
    fireEvent.click(opener)
    const form = pop()
    expect(form).toHaveAttribute('aria-modal', 'true')
    expect(form.contains(document.activeElement)).toBe(true)          // focus moves in on open
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(document.activeElement).toBe(opener))
    expect(writes(globalThis.fetch)).toEqual([])                     // Escape writes nothing
  })

  it('Cancel returns focus to the opener too', async () => {
    globalThis.fetch = fakeFetch()
    renderPanel()
    await screen.findByText('Patient', { selector: 'span' })
    const opener = within(card('Patient')).getByRole('button', { name: /add to my checklist/i })
    opener.focus()
    fireEvent.click(opener)
    fireEvent.click(within(pop()).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(document.activeElement).toBe(opener))
  })
})
