// Dark Pool by Sector: the fixed-period modes read the SERVER rollup — the same
// source the Discord Sector Rotation card posts from — so the page and the card
// cannot drift. "Window" keeps the original client-side rollup over allItems,
// which respects the page's own date and cap filters.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

vi.mock('../components/TickerPopup', () => ({ default: ({ sym, children }) => <span>{children || sym}</span> }))
vi.mock('../components/chart/pane/ChartPane', () => ({ default: () => <div data-testid="chart-pane" /> }))

import { SectorDarkPoolPanel } from './DarkPool'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const item = (t, sector, n) => ({
  t, cat: 'Large Cap', sector, last: 100, lo: 95, hi: 105, bigPrint: 98,
  bigPrintN: 1e7, n, c: 5, days: 2, top5: [], prices: [], w: [],
})

const FLOWS = {
  period: '1M',
  sectors: [
    {
      sector: 'Technology', notional: 3.2e9, prints: 400, tickers: 12,
      priorNotional: 2.6e9, change: 23.1, share: 43.0,
      topTickers: [{ t: 'NVDA', n: 1e9 }, { t: 'MSFT', n: 8e8 }],
      subsectors: [
        { industry: 'Semiconductors', notional: 2.1e9, prints: 200, tickers: 5,
          priorNotional: 1.5e9, change: 34.0, share: 67.0, topTickers: [{ t: 'NVDA', n: 1e9 }] },
        { industry: 'Software - Infrastructure', notional: 8.9e8, prints: 120, tickers: 4,
          priorNotional: 8.2e8, change: 8.0, share: 28.0, topTickers: [{ t: 'MSFT', n: 8e8 }] },
      ],
    },
    {
      sector: 'Financial Services', notional: 1.0e9, prints: 150, tickers: 7,
      priorNotional: 1.03e9, change: -3.0, share: 14.0,
      topTickers: [{ t: 'JPM', n: 4e8 }], subsectors: [],
    },
  ],
  funds: { notional: 1.2e10, prints: 900, tickers: 20, priorNotional: 1.2e10, change: 0.1, topTickers: [] },
  unclassified: { notional: 1.26e8, prints: 30, tickers: 4, priorNotional: 1e8, change: 26.0, topTickers: [] },
}

function mockFlows(payload = FLOWS) {
  const calls = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    calls.push(String(url))
    return { ok: true, status: 200, json: async () => payload }
  })
  return calls
}

const ITEMS = [
  item('NVDA', 'Technology', 5e9), item('AMD', 'Technology', 2e9),
  item('JPM', 'Financial Services', 1e9), item('BAC', 'Financial Services', 9e8),
]

describe('Dark Pool by Sector — period toggle', () => {
  it('defaults to Window and fetches nothing', () => {
    const calls = mockFlows()
    render(<SectorDarkPoolPanel allItems={ITEMS} mktcapData={{}} />)
    expect(screen.getByText('Technology')).toBeTruthy()
    expect(calls.filter(u => u.includes('sector-flows'))).toHaveLength(0)
  })

  it('asks the server for the selected period', async () => {
    const calls = mockFlows()
    render(<SectorDarkPoolPanel allItems={ITEMS} mktcapData={{}} />)
    fireEvent.click(screen.getByText('1M'))
    await waitFor(() => expect(calls.some(u => u.includes('sector-flows'))).toBe(true))
    expect(calls.find(u => u.includes('sector-flows'))).toContain('period=1M')
  })

  it('refetches when the period changes', async () => {
    const calls = mockFlows()
    render(<SectorDarkPoolPanel allItems={ITEMS} mktcapData={{}} />)
    fireEvent.click(screen.getByText('1W'))
    await waitFor(() => expect(calls.some(u => u.includes('period=1W'))).toBe(true))
    fireEvent.click(screen.getByText('3M'))
    await waitFor(() => expect(calls.some(u => u.includes('period=3M'))).toBe(true))
  })

  it('shows the prior-window change, not an unlabelled percentage', async () => {
    mockFlows()
    render(<SectorDarkPoolPanel allItems={ITEMS} mktcapData={{}} />)
    fireEvent.click(screen.getByText('1M'))
    await waitFor(() => expect(screen.getByText('+23%')).toBeTruthy())
    expect(screen.getByText('-3%')).toBeTruthy()
  })

  it('reports funds on their own line, outside the sector ranking', async () => {
    mockFlows()
    render(<SectorDarkPoolPanel allItems={ITEMS} mktcapData={{}} />)
    fireEvent.click(screen.getByText('1M'))
    await waitFor(() => expect(screen.getByText(/Funds & Index/)).toBeTruthy())
    // A change that rounds to nothing reads "flat", never a green "+0%".
    expect(screen.getByText('(flat)')).toBeTruthy()
    expect(screen.getByText(/Unclassified/)).toBeTruthy()
  })

  it('expands a sector into its subsectors', async () => {
    mockFlows()
    render(<SectorDarkPoolPanel allItems={ITEMS} mktcapData={{}} />)
    fireEvent.click(screen.getByText('1M'))
    await waitFor(() => expect(screen.getByText('Technology')).toBeTruthy())
    expect(screen.queryByText('Semiconductors')).toBeNull()
    fireEvent.click(screen.getByTitle('Click to expand subsectors in Technology'))
    await waitFor(() => expect(screen.getByText('Semiconductors')).toBeTruthy())
    expect(screen.getByText('Software - Infrastructure')).toBeTruthy()
    expect(screen.getByText('+34%')).toBeTruthy()
  })

  it('says the number is traded notional, not an inflow', async () => {
    mockFlows()
    render(<SectorDarkPoolPanel allItems={ITEMS} mktcapData={{}} />)
    fireEvent.click(screen.getByText('1M'))
    await waitFor(() => expect(screen.getByText(/cross, not a buy or a sell/)).toBeTruthy())
  })

  it('surfaces a failed read instead of rendering an empty panel', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: false, status: 503 })
    render(<SectorDarkPoolPanel allItems={ITEMS} mktcapData={{}} />)
    fireEvent.click(screen.getByText('1M'))
    await waitFor(() => expect(screen.getByText(/Couldn't load sector flows/)).toBeTruthy())
  })

  it('reports an empty window rather than looking broken', async () => {
    mockFlows({ period: '1W', sectors: [], funds: null, unclassified: null })
    render(<SectorDarkPoolPanel allItems={ITEMS} mktcapData={{}} />)
    fireEvent.click(screen.getByText('1W'))
    await waitFor(() => expect(screen.getByText(/No classified sector flow/)).toBeTruthy())
  })

  it('returns to the client-side Window rollup without a refetch', async () => {
    const calls = mockFlows()
    render(<SectorDarkPoolPanel allItems={ITEMS} mktcapData={{}} />)
    fireEvent.click(screen.getByText('1M'))
    await waitFor(() => expect(screen.getByText(/Funds & Index/)).toBeTruthy())
    const n = calls.length
    fireEvent.click(screen.getByText('Window'))
    await waitFor(() => expect(screen.queryByText(/Funds & Index/)).toBeNull())
    expect(calls).toHaveLength(n)
  })
})
