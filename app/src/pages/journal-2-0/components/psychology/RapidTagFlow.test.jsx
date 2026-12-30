import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'

// Settings supply the tag vocab; mock the hook so the pickers are deterministic
// (and so we don't drag in the account/settings SWR fetch chain).
vi.mock('../../hooks/useJ2Settings', () => ({
  default: () => ({
    settings: { mistakeTags: ['FOMO', 'chasing', 'no_stop'], emotionTags: ['greedy', 'calm'] },   // the tags as they are kept
    accountId: 'acc1',
  }),
}))

vi.mock('../../lib/invalidateJournal', () => ({ invalidateJournal: vi.fn() }))
import { invalidateJournal } from '../../lib/invalidateJournal'
import RapidTagFlow from './RapidTagFlow'

// The running year is left out of a date in words, and the dates here are of 2026.
beforeEach(() => { vi.setSystemTime(new Date('2026-12-28T17:00:00Z')) })
afterEach(() => { vi.useRealTimers() })

const TRADES = [
  { id: 't1', symbol: 'NVDA', side: 'Long', pnlDollar: 120.5, exitDate: '2026-07-01', mistakeTags: [], emotionTags: [] },
  { id: 't2', symbol: 'TSLA', side: 'Short', pnlDollar: -80, exitDate: '2026-07-02', mistakeTags: [], emotionTags: [] },
]

let patchCalls
let patchOk

// Fetch stub: GET /api/j2/trades → the list envelope; PATCH → echo the body back
// as the updated trade (and record the call for assertions).
function makeFetch(list) {
  return vi.fn((url, opts = {}) => {
    const method = opts.method || 'GET'
    const u = String(url)
    if (method === 'GET' && u.includes('/api/j2/trades')) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ trades: list, total: list.length }) })
    }
    if (method === 'PATCH') {
      const body = JSON.parse(opts.body)
      patchCalls.push({ url: u, body })
      if (!patchOk) return Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({ detail: 'boom' }) })
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ id: 'x', ...body }) })
    }
    return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) })
  })
}

beforeEach(() => {
  patchCalls = []
  patchOk = true
  invalidateJournal.mockClear()
})

// Wait for the flow to be INTERACTIVE, not merely painted.
//
// `findBy*` resolves out of a MutationObserver callback — a microtask — and RTL
// deliberately turns the act environment OFF for the duration of a `waitFor`.
// So when it returns, React has committed the render that put the symbol on
// screen but its PASSIVE effects are still sitting on the scheduler queue. The
// empty act scope drains them first, so every interaction below starts from the
// settled state a user would actually see. Do NOT replace this with a bare
// `findBy*`: a click in between was lost about once in 27 runs under CPU load.
async function openedOn(symbol) {
  const el = await screen.findByText(symbol)
  await act(async () => {})
  return el
}

describe('RapidTagFlow', () => {
  it('opens on the first closed trade with its result and both kinds of tag, in words', async () => {
    globalThis.fetch = makeFetch(TRADES)
    render(<RapidTagFlow open onClose={vi.fn()} onComplete={vi.fn()} />)

    expect(await screen.findByText('NVDA')).toBeInTheDocument()
    expect(screen.getByText('1 of 2')).toBeInTheDocument()
    expect(screen.getByText('+$120.50')).toHaveAttribute('data-private')
    expect(screen.getByText('Long, closed Jul 1')).toBeInTheDocument()
    // the account's own mistakes AND feelings, the codes in words
    for (const name of ['FOMO', 'Chasing', 'No stop', 'Greedy', 'Calm']) expect(screen.getByRole('button', { name })).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('no_stop')
  })

  it('selecting a mistake + Save PATCHes /api/j2/trades/{id} with the tag and advances', async () => {
    globalThis.fetch = makeFetch(TRADES)
    render(<RapidTagFlow open onClose={vi.fn()} onComplete={vi.fn()} />)
    await openedOn('NVDA')

    fireEvent.click(screen.getByRole('button', { name: 'FOMO' }))
    fireEvent.click(screen.getByRole('button', { name: 'No stop' }))
    fireEvent.click(screen.getByRole('button', { name: 'Calm' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save and next' }))

    // Advances to trade 2, with nothing picked on it yet.
    expect(await screen.findByText('TSLA')).toBeInTheDocument()
    expect(screen.getByText('2 of 2')).toBeInTheDocument()
    for (const name of ['FOMO', 'No stop', 'Calm']) expect(screen.getByRole('button', { name })).not.toHaveAttribute('aria-pressed', 'true')

    // Exactly one PATCH, to t1, with the tags as they are kept, not as they are shown.
    expect(patchCalls).toHaveLength(1)
    expect(patchCalls[0].url).toBe('/api/j2/trades/t1')
    expect(patchCalls[0].body).toEqual({ mistakeTags: ['FOMO', 'no_stop'], emotionTags: ['calm'] })
  })

  it('a trade whose tags did not save stays, with what was picked, and says so', async () => {
    globalThis.fetch = makeFetch(TRADES)
    patchOk = false
    render(<RapidTagFlow open onClose={vi.fn()} onComplete={vi.fn()} />)
    await openedOn('NVDA')
    fireEvent.click(screen.getByRole('button', { name: 'Chasing' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save and next' }))
    expect(await screen.findByText('These tags could not be saved. They are still picked here: try again.')).toBeInTheDocument()
    expect(screen.getByText('NVDA')).toBeInTheDocument()
    patchOk = true
    fireEvent.click(screen.getByRole('button', { name: 'Save and next' }))
    expect(await screen.findByText('TSLA')).toBeInTheDocument()
    expect(patchCalls[1].body.mistakeTags).toEqual(['chasing'])
    expect(screen.queryByText(/could not be saved/)).toBeNull()
  })

  it('trades that could not be read are said so, with Try again, never "no closed trades"', async () => {
    let fail = true
    globalThis.fetch = vi.fn((url, opts) => (fail ? Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) }) : makeFetch(TRADES)(url, opts)))
    render(<RapidTagFlow open onClose={vi.fn()} onComplete={vi.fn()} />)
    expect(await screen.findByText("Couldn't load your trades.")).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/500|No closed trades/)
    fail = false
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('NVDA')).toBeInTheDocument()
  })

  it('finishing the last trade calls onComplete', async () => {
    const onComplete = vi.fn()
    globalThis.fetch = makeFetch(TRADES)
    render(<RapidTagFlow open onClose={vi.fn()} onComplete={onComplete} />)
    await openedOn('NVDA')

    fireEvent.click(screen.getByRole('button', { name: 'Save and next' }))     // t1 → advance
    await openedOn('TSLA')
    fireEvent.click(screen.getByRole('button', { name: 'Save and finish' }))   // t2 (last) → finish

    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1))
    expect(patchCalls).toHaveLength(2)
  })

  it('closed halfway, the Journal reads its numbers again when something was saved, and only then', async () => {
    globalThis.fetch = makeFetch(TRADES)
    const onClose = vi.fn()
    const { unmount } = render(<RapidTagFlow open onClose={onClose} onComplete={vi.fn()} />)
    await openedOn('NVDA')
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(invalidateJournal).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Save and next' }))
    await openedOn('TSLA')
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledTimes(2)
    expect(invalidateJournal).toHaveBeenCalledTimes(1)
    unmount()
  })

  it('Skip advances without a PATCH', async () => {
    globalThis.fetch = makeFetch(TRADES)
    render(<RapidTagFlow open onClose={vi.fn()} onComplete={vi.fn()} />)
    await openedOn('NVDA')

    fireEvent.click(screen.getByRole('button', { name: 'Skip' }))
    expect(await screen.findByText('TSLA')).toBeInTheDocument()
    expect(patchCalls).toHaveLength(0)
  })

  it('on the last trade there is nothing to skip to: the button finishes, without a PATCH', async () => {
    const onComplete = vi.fn()
    globalThis.fetch = makeFetch(TRADES.slice(0, 1))
    render(<RapidTagFlow open onClose={vi.fn()} onComplete={onComplete} />)
    await openedOn('NVDA')
    expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }))
    expect(onComplete).toHaveBeenCalledTimes(1)
    expect(patchCalls).toHaveLength(0)
  })

  it('empty closed-trade list → the friendly empty message', async () => {
    globalThis.fetch = makeFetch([])
    render(<RapidTagFlow open onClose={vi.fn()} onComplete={vi.fn()} />)
    expect(await screen.findByText('No closed trades to tag yet.')).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Tag recent trades' })).toBeInTheDocument()
  })
})
