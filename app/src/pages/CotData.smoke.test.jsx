import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Chart.js cannot draw on jsdom's stub canvas. The panes' options are the
// contract under test, so the mock renders them as data attributes instead.
vi.mock('react-chartjs-2', () => ({
  Chart: ({ type, data, options }) => (
    <div
      data-testid="chart"
      data-type={type}
      data-points={data?.labels?.length ?? 0}
      data-has-external-tip={typeof options?.plugins?.tooltip?.external === 'function' && options?.plugins?.tooltip?.enabled === false ? '1' : '0'}
    />
  ),
}))

vi.mock('../hooks/useBreakpoint', () => ({ useIsTouch: () => false, useIsPhone: () => false }))

import CotData from './CotData'
import { clearCotCache } from './cot/cotCache'

function mkRows(n) {
  const out = []
  for (let i = 0; i < n; i++) {
    const d = new Date(Date.UTC(2016, 0, 5 + i * 7))
    out.push({
      date: d.toISOString().slice(0, 10),
      commercial_net: -100_000 + i * 100,
      large_spec_net:  50_000 - i * 50,
      small_spec_net:  10_000,
      open_interest:   1_500_000 + i * 500,
    })
  }
  return out
}

// Weekly proxy bars: one Friday close per report week, a gentle uptrend.
function mkBars(n) {
  const out = []
  for (let i = 0; i < n; i++) {
    const d = new Date(Date.UTC(2016, 0, 8 + i * 7))   // Fridays, 3 days after each Tuesday report
    out.push({ t: d.toISOString().slice(0, 10), o: 100 + i, h: 101 + i, l: 99 + i, c: 100 + i * 0.5, v: 1000 })
  }
  return out
}

function routeFetch(url) {
  if (url.startsWith('/api/cot/') && url.includes('/narratives')) {
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ rows: [] }) })
  }
  if (url.startsWith('/api/cot/') && url.includes('/narrative')) {
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ status: 'disabled', text: null }) })
  }
  if (url.startsWith('/api/cot/')) return Promise.resolve({ ok: true, json: () => Promise.resolve(mkRows(520)) })
  if (url.startsWith('/api/bars/')) return Promise.resolve({ ok: true, json: () => Promise.resolve({ bars: mkBars(600) }) })
  return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) })
}

describe('CotData — one fetch per symbol, lookback slices client-side', () => {
  let fetchMock
  beforeEach(() => {
    clearCotCache()
    fetchMock = vi.fn(url => routeFetch(String(url)))
    globalThis.fetch = fetchMock
  })
  afterEach(() => { vi.restoreAllMocks() })

  // ⚰️ THIS COUNTED EVERY `/api/cot/*` CALL, which is not what this file claims.
  // The claim is ONE FETCH PER SYMBOL; `/api/cot/status` and `/api/cot/symbols`
  // are page bootstrap, one each, and `status` is the documented self-heal the
  // COT tab fires on every visit. Counting them made a correct page read as
  // "expected 1, got 3".
  //
  // ⭐ MEASURED BEFORE NARROWING, because the alternative explanation was a real
  // double-fetch: per-URL counts on a mount are status 1, symbols 1,
  // `ES?weeks=520` 1, `bars/SPY` 1. Nothing is fetched twice.
  //
  // ⛔ SO THE FILTER NAMES THE SHAPE IT MEANS: a symbol history read, which is
  // the only call a lookback change could wrongly re-issue. A broader filter
  // cannot tell "the lookback refetched" from "the page booted".
  const cotCalls  = () => fetchMock.mock.calls.filter(c => /^\/api\/cot\/[A-Z0-9]+\?weeks=/.test(String(c[0])))
  const barsCalls = () => fetchMock.mock.calls.filter(c => String(c[0]).startsWith('/api/bars/'))

  it('fetches the full history once, the SPY proxy once, and shows the 1Y slice with the rail', async () => {
    render(<CotData />)
    // 3 group panes + OI + the price pane (ES → SPY)
    await waitFor(() => expect(screen.getAllByTestId('chart')).toHaveLength(5))

    expect(cotCalls()).toHaveLength(1)
    expect(cotCalls()[0][0]).toBe('/api/cot/ES?weeks=520')
    expect(barsCalls()).toHaveLength(1)
    expect(barsCalls()[0][0]).toBe('/api/bars/SPY?tf=W&bars=600')

    // Every pane shows the 1Y slice, not the full fetch.
    for (const el of screen.getAllByTestId('chart')) {
      expect(el.dataset.points).toBe('52')
      expect(el.dataset.hasExternalTip).toBe('1')
    }
    // The rail is on the page with its read.
    expect(screen.getByText('Positioning')).toBeInTheDocument()
    // The narrative mock answers 'disabled' → the templated read takes over.
    await waitFor(() => expect(screen.getByText('What this means')).toBeInTheDocument())
    expect(screen.getByText(/Price · SPY/)).toBeInTheDocument()
  })

  it('switching lookback re-slices without another request', async () => {
    render(<CotData />)
    await waitFor(() => expect(screen.getAllByTestId('chart')).toHaveLength(5))

    fireEvent.click(screen.getByRole('button', { name: '3Y' }))
    await waitFor(() => {
      for (const el of screen.getAllByTestId('chart')) expect(el.dataset.points).toBe('156')
    })
    expect(cotCalls()).toHaveLength(1)
    expect(barsCalls()).toHaveLength(1)
  })
})

describe('CotData — Detailed trader groups', () => {
  let fetchMock
  const FINER = {
    state: 'ok', report: 'tff', report_name: 'Traders in Financial Futures',
    classes: ['dealer', 'asset_manager', 'leveraged_funds', 'other_reportable', 'nonreportable'].map(k => ({ key: k, cftc: k })),
    rows: mkRows(520).map(r => ({ date: r.date, classes: { dealer: { long: 5, short: 2 } } })),
  }
  beforeEach(() => {
    clearCotCache()
    fetchMock = vi.fn(url => (String(url).includes('/breakdown')
      ? Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(FINER) })
      : routeFetch(String(url))))
    globalThis.fetch = fetchMock
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('the COT rows are read before the price proxy is asked for', async () => {
    render(<CotData />)
    await waitFor(() => expect(screen.getAllByTestId('chart')).toHaveLength(5))
    const urls = fetchMock.mock.calls.map(c => String(c[0]))
    expect(urls.findIndex(u => u.startsWith('/api/bars/'))).toBeGreaterThan(urls.indexOf('/api/cot/ES?weeks=520'))
  })

  it('Detailed swaps the three legacy panes for the finer classes', async () => {
    render(<CotData />)
    await waitFor(() => expect(screen.getAllByTestId('chart')).toHaveLength(5))
    expect(screen.getByRole('button', { name: 'Legacy' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Detailed' }))
    // price + 5 classes + OI
    await waitFor(() => expect(screen.getAllByTestId('chart')).toHaveLength(7))
    expect(fetchMock.mock.calls.some(c => String(c[0]) === '/api/cot/ES/breakdown?weeks=520')).toBe(true)
    expect(screen.getByText('Leveraged funds')).toBeInTheDocument()
    expect(screen.getByText(/by trader type \(Traders in Financial Futures\)/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Legacy' }))
    await waitFor(() => expect(screen.getAllByTestId('chart')).toHaveLength(5))
  })

  it('Detailed with no finer report says so and keeps the legacy panes', async () => {
    fetchMock.mockImplementation(url => (String(url).includes('/breakdown')
      ? Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ state: 'no_record' }) })
      : routeFetch(String(url))))
    render(<CotData />)
    await waitFor(() => expect(screen.getAllByTestId('chart')).toHaveLength(5))
    fireEvent.click(screen.getByRole('button', { name: 'Detailed' }))
    expect(await screen.findByTestId('finer-unavailable')).toHaveTextContent('No detailed report for ES')
    expect(screen.getAllByTestId('chart')).toHaveLength(5)
  })
})
