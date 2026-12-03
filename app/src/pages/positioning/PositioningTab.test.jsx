import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { useEffect } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { vi, test, expect, beforeEach } from 'vitest'

vi.mock('react-chartjs-2', () => ({
  Chart: ({ data }) => <div data-testid="chart" data-points={data?.labels?.length ?? 0} data-sets={data?.datasets?.length ?? 0} />,
}))
vi.mock('../CotData', () => ({ default: () => <div data-testid="cot-view">COT view</div> }))

import PositioningTab from './PositioningTab'
import { clearCotCache } from '../cot/cotCache'

const OVERVIEW = {
  window_years: 3,
  thresholds: { hi: 90, lo: 10 },
  gauges: [
    { key: 'aaii_spread', label: 'AAII bull−bear spread', note: 'Weekly survey', kind: 'percentile',
      direction: 1, value: 12.5, date: '2026-11-26', percentile: 81, position: 81, lean: 'greed' },
    { key: 'es_large_specs', label: 'ES large specs', note: 'COT 3-year index', kind: 'cot_index',
      direction: 1, value: -12000, date: '2026-11-24', percentile: 4, position: 4, lean: 'extreme fear' },
  ],
  missing: [{ key: 'naaim', label: 'NAAIM exposure' }],
  cot_extremes: [
    { symbol: 'GC', name: 'Gold', date: '2026-11-24', top: 'large_specs', side: 'long', extremeness: 48,
      groups: [{ key: 'commercials', label: 'Commercials', index: 3, extreme: true },
               { key: 'large_specs', label: 'Large specs', index: 98, extreme: true },
               { key: 'small_specs', label: 'Small specs', index: 60, extreme: false }] },
  ],
}

const pts = n => Array.from({ length: n }, (_, i) => ({ t: `2026-0${1 + (i % 9)}-1${i % 10}`, v: i }))
  .sort((a, b) => (a.t < b.t ? -1 : 1))

function routeFetch(url) {
  const u = String(url)
  if (u.startsWith('/api/positioning/overview')) return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(OVERVIEW) })
  if (u.startsWith('/api/positioning/series')) {
    const keys = new URL(u, 'http://x').searchParams.get('keys').split(',')
    const series = Object.fromEntries(keys.map(k => {
      const p = pts(20)
      return [k, { label: k, points: p, first: p[0].t, last: p[p.length - 1].t }]
    }))
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ series }) })
  }
  if (u.startsWith('/api/bars/')) return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ bars: [{ t: '2025-12-31', c: 600 }] }) })
  if (u.startsWith('/api/cot/')) return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([]) })
  return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) })
}

let fetchMock
const seen = { search: '' }
function Loc() {
  const { search } = useLocation()
  useEffect(() => { seen.search = search }, [search])
  return null
}

// A fresh SWR cache per test: the overview answer differs between tests.
function mount(initial = '/breadth?tab=cot') {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <MemoryRouter initialEntries={[initial]}>
        <PositioningTab />
        <Loc />
      </MemoryRouter>
    </SWRConfig>,
  )
}

beforeEach(() => {
  clearCotCache()
  fetchMock = vi.fn(routeFetch)
  globalThis.fetch = fetchMock
})

test('defaults to the overview and renders gauges, missing note and COT extremes', async () => {
  mount()
  expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true')
  await waitFor(() => expect(screen.getByTestId('gauge-aaii_spread')).toBeInTheDocument())
  expect(screen.getByText('+12.5 pts')).toBeInTheDocument()
  expect(screen.getByText('81st percentile')).toBeInTheDocument()
  expect(screen.getByText('COT index 4')).toBeInTheDocument()
  expect(screen.getByText(/Not available: NAAIM exposure/)).toBeInTheDocument()
  expect(screen.getByTestId('cot-market-GC')).toBeInTheDocument()
  // gauges' track order: the composite (mean of 81 and 4) leads, then each reading
  const meters = screen.getAllByRole('meter')
  expect(meters[0]).toHaveAttribute('aria-valuenow', '43')
  expect(meters[1]).toHaveAttribute('aria-valuenow', '81')
  expect(screen.getByTestId('positioning-headline')).toHaveTextContent('Balanced')
  expect(screen.getByText('1 of 2 readings in the fear zone · 1 in greed')).toBeInTheDocument()
  expect(screen.getByRole('region', { name: 'Sentiment composite vs S&P 500' })).toBeInTheDocument()
})

test('every market from cot_markets lands in the heatmap, grouped by sector', async () => {
  const withAll = {
    ...OVERVIEW,
    cot_markets: [
      { symbol: 'GC', name: 'Gold', date: '2026-11-24', groups: [
        { key: 'commercials', label: 'Commercials', index: 3, prev: 9 },
        { key: 'large_specs', label: 'Large specs', index: 98, prev: 90 },
        { key: 'small_specs', label: 'Small specs', index: 60, prev: 61 }] },
      { symbol: 'ZC', name: 'Corn', date: '2026-11-24', groups: [
        { key: 'commercials', label: 'Commercials', index: 50, prev: 50 },
        { key: 'large_specs', label: 'Large specs', index: 45, prev: 70 },
        { key: 'small_specs', label: 'Small specs', index: 55, prev: 55 }] },
    ],
  }
  fetchMock = vi.fn(url => (String(url).startsWith('/api/positioning/overview')
    ? Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(withAll) })
    : String(url).startsWith('/api/cot/symbols')
      ? Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ groups: {
        'MOST WATCHED': [{ symbol: 'GC' }], METALS: [{ symbol: 'GC' }], GRAINS: [{ symbol: 'ZC' }] } }) })
      : routeFetch(url)))
  globalThis.fetch = fetchMock
  mount()
  // rows land under "Other" first, then move into the picker's sectors once /api/cot/symbols answers
  expect(await screen.findByRole('group', { name: 'Metals' })).toBeInTheDocument()
  expect(screen.getByTestId('cot-market-ZC')).toBeInTheDocument()
  expect(screen.getByRole('group', { name: 'Grains' })).toBeInTheDocument()
  expect(screen.getByText('1 of 2 markets at or beyond 10 / 90')).toBeInTheDocument()
  // Biggest moves: Corn's large specs fell 25 points since the last report
  fireEvent.click(screen.getByRole('button', { name: 'Biggest moves' }))
  expect(screen.getByText('Large −25')).toBeInTheDocument()
})

test('clicking a sentiment reading opens the Sentiment view', async () => {
  mount()
  fireEvent.click(await screen.findByTestId('gauge-aaii_spread'))
  await waitFor(() => expect(seen.search).toContain('pos=sentiment'))
})

test('?pos= picks the sub-tab and an unknown value falls back to overview', async () => {
  mount('/breadth?tab=cot&pos=volatility')
  expect(screen.getByRole('tab', { name: 'Volatility' })).toHaveAttribute('aria-selected', 'true')
  await waitFor(() => expect(screen.getByLabelText('VIX term structure')).toBeInTheDocument())
  const call = fetchMock.mock.calls.map(c => String(c[0])).find(u => u.startsWith('/api/positioning/series'))
  expect(call).toContain('vix_term')
  expect(call).toContain('range=5y')
})

test('an unknown ?pos= value shows the overview', () => {
  mount('/breadth?pos=bogus')
  expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true')
})

test('clicking sub-tabs switches the view and writes ?pos= (keeping other params)', async () => {
  mount()
  fireEvent.click(screen.getByRole('tab', { name: 'COT' }))
  expect(await screen.findByTestId('cot-view')).toBeInTheDocument()
  expect(seen.search).toContain('pos=cot')
  expect(seen.search).toContain('tab=cot')

  fireEvent.click(screen.getByRole('tab', { name: 'Sentiment' }))
  await waitFor(() => expect(screen.getByLabelText('AAII bull−bear spread')).toBeInTheDocument())
  expect(seen.search).toContain('pos=sentiment')

  fireEvent.click(screen.getByRole('tab', { name: 'Overview' }))
  expect(seen.search).not.toContain('pos=')
})

test('sentiment range chips refetch the series for the new range; SPY follows the series', async () => {
  mount('/breadth?pos=sentiment')
  await waitFor(() => expect(screen.getAllByTestId('chart').length).toBeGreaterThan(0))
  const order = fetchMock.mock.calls.map(c => String(c[0]))
  const iSeries = order.findIndex(u => u.startsWith('/api/positioning/series'))
  const iBars = order.findIndex(u => u.startsWith('/api/bars/SPY'))
  expect(iSeries).toBeGreaterThanOrEqual(0)
  expect(iBars).toBeGreaterThan(iSeries)

  fireEvent.click(screen.getByRole('button', { name: '1Y' }))
  await waitFor(() => expect(fetchMock.mock.calls.some(c => String(c[0]).includes('range=1y'))).toBe(true))
  expect(screen.getByRole('button', { name: '1Y' })).toHaveAttribute('aria-pressed', 'true')
})

test('clicking a COT extreme opens the COT view on that market', async () => {
  mount()
  const row = await screen.findByTestId('cot-market-GC')
  fireEvent.click(row)
  expect(await screen.findByTestId('cot-view')).toBeInTheDocument()
  expect(seen.search).toContain('cot=GC')
  expect(seen.search).toContain('pos=cot')
})
