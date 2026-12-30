/**
 * Lane SR (2026-12-23): the one search box, phone and desktop. What a member sees before typing (Recent, their
 * lists, Popular, with quotes), instant local rows while typing, "Go to" pages, no false "No matches", the ☆ / 🔔
 * actions on a result, and the touch wording. Time to first result is measured here and printed for the PR.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import CommandPalette, { PALETTE_DEBOUNCE_MS } from './CommandPalette'
import { AuthContext } from '../context/AuthContext'

function RouteSpy() {
  const location = useLocation()
  return <div data-testid="route-spy">{location.pathname}{location.search}</div>
}

function renderPalette() {
  return render(
    <AuthContext.Provider value={{ user: null }}>
      <MemoryRouter initialEntries={['/dashboard']}>
        <CommandPalette />
        <RouteSpy />
      </MemoryRouter>
    </AuthContext.Provider>,
  )
}

const openPalette = async () => {
  act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true })) })
  const input = await screen.findByRole('combobox')
  // The search extras are their own chunk, loaded on the first open (paletteSearchKit.js); Popular is drawn once it lands.
  await screen.findByText('Popular')
  return input
}

let tickerAnswer
let gate
const tickerCalls = () => global.fetch.mock.calls.map((c) => String(c[0])).filter((u) => u.startsWith('/api/ticker-search'))

beforeEach(() => {
  localStorage.clear()
  tickerAnswer = () => []
  gate = null
  global.fetch = vi.fn((url, opts) => {
    const u = String(url)
    if (u.startsWith('/api/ticker-search')) {
      const q = new URL(u, 'http://x').searchParams.get('q')
      const answer = () => ({ ok: true, json: () => Promise.resolve({ results: tickerAnswer(q) }) })
      if (gate) {
        return new Promise((resolve, reject) => {
          opts?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
          gate.then(() => resolve(answer()))
        })
      }
      return Promise.resolve(answer())
    }
    if (u.startsWith('/api/j2/notes/switcher')) return Promise.resolve({ ok: true, json: () => Promise.resolve({ notes: [], hasMore: false }) })
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) })
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  delete window.matchMedia
})

describe('before anything is typed', () => {
  it('opens on Recent, the member\'s lists and Popular, not a line of text', async () => {
    localStorage.setItem('uct.charts.mobileRecents', JSON.stringify(['TSLA', 'PLTR']))
    localStorage.setItem('uct_flagged', JSON.stringify(['AMD']))
    renderPalette()
    await openPalette()
    expect(screen.getByText('Recent')).toBeInTheDocument()
    expect(await screen.findByText('Your lists')).toBeInTheDocument()
    expect(screen.getByText('Popular')).toBeInTheDocument()
    const opts = screen.getAllByRole('option').map((o) => o.id && o.getAttribute('aria-label'))
    expect(opts[0]).toMatch(/^TSLA/)
    expect(opts[1]).toMatch(/^PLTR/)
    expect(opts[2]).toMatch(/^AMD/)
    expect(opts.some((l) => /^SPY/.test(l))).toBe(true)
    // every symbol row has its quote slot (filled when the quote store answers)
    expect(document.querySelectorAll('[data-row-quote]').length).toBe(opts.length)
  })

  it('Enter on the empty box opens the highlighted recent', async () => {
    localStorage.setItem('uct.charts.mobileRecents', JSON.stringify(['TSLA']))
    renderPalette()
    const input = await openPalette()
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(screen.getByTestId('route-spy')).toHaveTextContent('/research/TSLA'))
  })

  it('Clear empties Recent, and a pick goes to the top of it', async () => {
    localStorage.setItem('uct.charts.mobileRecents', JSON.stringify(['TSLA']))
    renderPalette()
    await openPalette()
    fireEvent.click(screen.getByTestId('palette-clear-recents'))
    expect(screen.queryByText('Recent')).toBeNull()
    expect(JSON.parse(localStorage.getItem('uct.charts.mobileRecents'))).toEqual([])
    fireEvent.click(screen.getAllByRole('option')[0])   // a Popular row
    const picked = JSON.parse(localStorage.getItem('uct.charts.mobileRecents'))
    expect(picked).toHaveLength(1)
    expect(screen.getByTestId('route-spy')).toHaveTextContent(`/research/${picked[0]}`)
  })

  it('a touch screen is not told to type "?" (it opens a list of keyboard shortcuts)', async () => {
    window.matchMedia = (q) => ({ matches: q.includes('hover: none'), media: q, addEventListener() {}, removeEventListener() {} })
    renderPalette()
    await openPalette()
    expect(screen.getByText(/type a ticker or company name/i).textContent).not.toMatch(/\?/)
  })

  it('a desktop still is', async () => {
    renderPalette()
    await openPalette()
    expect(screen.getByText(/type a ticker or company name/i).textContent).toMatch(/Type \? for help/)
  })
})

describe('while typing', () => {
  it('time to first result: a Popular symbol shows on the keystroke, before the debounce and the round trip', async () => {
    gate = new Promise(() => {})        // the server never answers in this test
    renderPalette()
    const input = await openPalette()
    const t0 = performance.now()
    fireEvent.change(input, { target: { value: 'nv' } })
    const first = screen.queryAllByRole('option').find((o) => /^NVDA/.test(o.getAttribute('aria-label') || ''))
    const ms = performance.now() - t0
    expect(first).toBeTruthy()
    expect(tickerCalls()).toEqual([])   // nothing has been asked yet: the row is local
    // before this change the first row could only come from the answer: debounce + a round trip (110-310 ms measured)
    console.log(`[search ttfr] local first row ${ms.toFixed(1)} ms; before: >= ${PALETTE_DEBOUNCE_MS} ms debounce + round trip`)
    expect(ms).toBeLessThan(PALETTE_DEBOUNCE_MS)
  })

  it('the server answer joins under the local rows without moving them', async () => {
    tickerAnswer = () => [{ ticker: 'NVDA', name: 'Nvidia Corp' }, { ticker: 'NVO', name: 'Novo-Nordisk' }]
    renderPalette()
    const input = await openPalette()
    fireEvent.change(input, { target: { value: 'nv' } })
    const before = screen.getAllByRole('option')[0].getAttribute('aria-label')
    await screen.findByText('Novo-Nordisk')
    const after = screen.getAllByRole('option').map((o) => o.getAttribute('aria-label'))
    expect(before).toMatch(/^NVDA/)
    expect(after[0]).toMatch(/^NVDA — Nvidia Corp/)   // the same row, now with the server's name
    expect(after[1]).toMatch(/^NVO/)
  })

  it('a superseded request is cancelled, and only the final text is asked once the typing settles', async () => {
    gate = new Promise(() => {})
    const signals = []
    const real = global.fetch
    global.fetch = vi.fn((url, opts) => { if (String(url).startsWith('/api/ticker-search')) signals.push(opts?.signal); return real(url, opts) })
    renderPalette()
    const input = await openPalette()
    fireEvent.change(input, { target: { value: 'a' } })
    await waitFor(() => expect(signals).toHaveLength(1))
    fireEvent.change(input, { target: { value: 'ap' } })
    fireEvent.change(input, { target: { value: 'app' } })
    await waitFor(() => expect(signals).toHaveLength(2))
    expect(signals[0].aborted).toBe(true)
    expect(signals[1].aborted).toBe(false)
    expect(global.fetch.mock.calls.map((c) => String(c[0])).filter((u) => u.startsWith('/api/ticker-search')).pop()).toContain('q=app')
  })

  it('never says "No matches" while the answers are on their way', async () => {
    let release
    gate = new Promise((r) => { release = r })
    renderPalette()
    const input = await openPalette()
    fireEvent.change(input, { target: { value: '###' } })
    expect(screen.getByTestId('palette-searching')).toBeInTheDocument()
    expect(screen.queryByText(/no matches for/i)).toBeNull()
    await waitFor(() => expect(tickerCalls()).toHaveLength(1))
    expect(screen.queryByText(/no matches for/i)).toBeNull()
    await act(async () => { release() })
    await screen.findByText(/no matches for/i)
    expect(screen.queryByTestId('palette-searching')).toBeNull()
    expect(screen.getByTestId('palette-result-count')).toHaveTextContent('0 results')
  })

  it('a failed search keeps Enter on the typed symbol, ahead of the local rows', async () => {
    global.fetch = vi.fn((url) => (String(url).startsWith('/api/ticker-search')
      ? Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) })
      : Promise.resolve({ ok: true, json: () => Promise.resolve({ notes: [] }) })))
    renderPalette()
    const input = await openPalette()
    fireEvent.change(input, { target: { value: 'tsl' } })
    await screen.findByText(/Search is briefly unavailable/)
    expect(screen.getAllByRole('option')[0]).toHaveTextContent('Go to TSL')
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(screen.getByTestId('route-spy')).toHaveTextContent('/research/TSL'), { timeout: 1500 })
    expect(screen.getByTestId('route-spy').textContent).toBe('/research/TSL')
  })
})

describe('"Go to" pages', () => {
  it.each([['alerts', '/alerts'], ['morning wire', '/morning-wire'], ['settings', '/settings']])(
    '"%s" + Enter opens the page', async (q, to) => {
      renderPalette()
      const input = await openPalette()
      fireEvent.change(input, { target: { value: q } })
      expect(screen.getAllByRole('option')[0].getAttribute('aria-label')).toMatch(/^Go to /)
      fireEvent.keyDown(input, { key: 'Enter' })
      await waitFor(() => expect(screen.getByTestId('route-spy')).toHaveTextContent(to))
    })

  it('a short match sits under the tickers: Enter on "wire" is not taken by the page', async () => {
    tickerAnswer = (q) => (q === 'wire' ? [{ ticker: 'WIRE', name: 'Encore Wire' }] : [])
    renderPalette()
    const input = await openPalette()
    fireEvent.change(input, { target: { value: 'wire' } })
    await screen.findByText('Encore Wire')
    const labels = screen.getAllByRole('option').map((o) => o.getAttribute('aria-label'))
    expect(labels[0]).toMatch(/^WIRE/)
    expect(labels).toContain('Go to Morning Wire')
  })
})

describe('result actions', () => {
  it('☆ puts the symbol on Flagged (and off again) without opening it', async () => {
    tickerAnswer = () => [{ ticker: 'NVDA', name: 'Nvidia Corp' }]
    renderPalette()
    const input = await openPalette()
    fireEvent.change(input, { target: { value: 'nvda' } })
    const star = await screen.findByTestId('search-star-NVDA')
    fireEvent.click(star)
    expect(JSON.parse(localStorage.getItem('uct_flagged') || '[]')).toContain('NVDA')
    expect(screen.getByTestId('search-star-NVDA')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('route-spy').textContent).toBe('/dashboard')
    fireEvent.click(screen.getByTestId('search-star-NVDA'))
    expect(JSON.parse(localStorage.getItem('uct_flagged') || '[]')).not.toContain('NVDA')
  })

  it('🔔 opens the price-alert form under the row, and again closes it', async () => {
    tickerAnswer = () => [{ ticker: 'NVDA', name: 'Nvidia Corp' }]
    renderPalette()
    const input = await openPalette()
    fireEvent.change(input, { target: { value: 'nvda' } })
    const bell = await screen.findByTestId('search-bell-NVDA')
    expect(screen.queryByTestId('search-alert-form-NVDA')).toBeNull()
    fireEvent.click(bell)
    expect(screen.getByTestId('search-alert-form-NVDA')).toBeInTheDocument()
    expect(screen.getByTestId('route-spy').textContent).toBe('/dashboard')
    fireEvent.click(screen.getByTestId('search-bell-NVDA'))
    expect(screen.queryByTestId('search-alert-form-NVDA')).toBeNull()
  })
})

// (2026-12-30) CoinGecko's plan wants its credit visible beside its price. A result row shows a coin's price, and a
// finger has no hover: the palette shows the credit under its results while a row on screen is a CoinGecko price.
describe('the CoinGecko credit under the results', () => {
  const withQuotes = (rows) => {
    const base = global.fetch
    global.fetch = vi.fn((url, opts) => (String(url).startsWith('/api/live-prices')
      ? Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(rows) })
      : base(url, opts)))
  }
  const quoteText = (sym) => [...document.querySelectorAll('[role="option"]')]
    .find((o) => (o.getAttribute('aria-label') || '').startsWith(sym))?.querySelector('[data-row-quote]')?.textContent || ''

  it('a recent coin priced by CoinGecko: the credit is on the page, linked, outside the list of options', async () => {
    localStorage.setItem('uct.charts.mobileRecents', JSON.stringify(['ZZZUSD', 'TSLA']))
    withQuotes({ ZZZUSD: { price: 2.5, change_pct: 1, source: 'CoinGecko', asset_class: 'crypto' }, TSLA: { price: 400, change_pct: 2 } })
    renderPalette()
    await openPalette()
    const credit = await screen.findByTestId('coingecko-credit', {}, { timeout: 4000 })
    expect(credit.textContent).toBe('Data provided by CoinGecko')
    expect(credit.getAttribute('href')).toBe('https://www.coingecko.com')
    expect(screen.getByRole('listbox').contains(credit)).toBe(false)
    expect(quoteText('ZZZUSD')).toMatch(/2\.5/)
  })

  it('CONTROL: a coin another source prices shows its price and no credit', async () => {
    localStorage.setItem('uct.charts.mobileRecents', JSON.stringify(['YYYUSD', 'TSLA']))
    withQuotes({ YYYUSD: { price: 3.5, change_pct: 1, source: 'FMP', asset_class: 'crypto' }, TSLA: { price: 400, change_pct: 2 } })
    renderPalette()
    await openPalette()
    await waitFor(() => expect(quoteText('YYYUSD')).toMatch(/3\.5/), { timeout: 4000 })
    expect(screen.queryByTestId('coingecko-credit')).toBeNull()
  })
})
