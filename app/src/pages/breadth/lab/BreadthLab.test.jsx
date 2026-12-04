// Breadth Lab (owner 2026-12-02): Charts + Analogues in one section. Mode switching, the
// precedent finder end to end on synthetic history, handing episodes to Compare, and
// "Like today" seeding today's bands.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import BreadthLab from './BreadthLab'

vi.mock('echarts-for-react', () => ({
  default: ({ option }) => <div data-testid="echart" data-series={(option?.series ?? []).length} />,
}))
vi.mock('../v2/BreadthChartsV2', () => ({
  default: () => <div data-testid="charts-v2" />,
  useChartChrome: () => ({ axis: '#888', grid: '#333', label: '#ccc', heading: '#fff', tooltipBg: '#000', tooltipBorder: '#333' }),
}))

// 300 synthetic sessions: % above 50-day swings on a 60-session cycle, the S&P drifts up.
const N = 300
const DATES = Array.from({ length: N }, (_, i) => {
  const d = new Date(Date.UTC(2010, 0, 4) + i * 86400000)
  return d.toISOString().slice(0, 10)
})
const COLS = {
  sp500_close: DATES.map((_, i) => 100 + i * 0.1 + 3 * Math.sin(i / 7)),
  pct_above_50sma: DATES.map((_, i) => 50 + 45 * Math.sin((i / 60) * 2 * Math.PI)),
  pct_above_20sma: DATES.map((_, i) => 50 + 40 * Math.sin((i / 30) * 2 * Math.PI)),
  pct_above_200sma: DATES.map((_, i) => 55 + 20 * Math.sin((i / 120) * 2 * Math.PI)),
  vix: DATES.map((_, i) => 18 + 6 * Math.cos((i / 45) * 2 * Math.PI)),
  hi_ratio: DATES.map(() => 3),
  lo_ratio: DATES.map(() => 1),
  ratio_10day: DATES.map(() => 1.1),
  cboe_putcall: DATES.map(() => 0.9),
}

function stub() {
  const f = vi.fn(async (url) => {
    const u = new URL(url, 'http://x')
    if (u.pathname === '/api/breadth-monitor/series') {
      const keys = u.searchParams.get('keys').split(',')
      const series = Object.fromEntries(keys.map(k => [k, COLS[k] ?? DATES.map(() => null)]))
      return { ok: true, status: 200, json: async () => ({ dates: DATES, series, missing: [] }) }
    }
    if (u.pathname === '/api/breadth-monitor/event-studies') {
      return { ok: true, status: 200, json: async () => ({
        history_start: DATES[0], sessions: N, cooldown: 10, base_rate: {},
        events: [{ key: 'zweig', label: 'Zweig Breadth Thrust', occurrences: 2, measurable_sessions: N,
          last_date: DATES[200], dates: [DATES[50], DATES[200]], forward: { fwd_20d: { n: 2, share_higher: 1, median: 2 } } }],
      }) }
    }
    if (u.pathname === '/api/breadth-monitor/analogues') {
      return { ok: true, status: 200, json: async () => ({ closest: [], analogues: [] }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  })
  vi.stubGlobal('fetch', f)
  return f
}

const mount = (path = '/breadth?tab=charts') => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <MemoryRouter initialEntries={[path]}><BreadthLab /></MemoryRouter>
  </SWRConfig>,
)

beforeEach(() => { localStorage.clear(); stub() })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('Breadth Lab modes', () => {
  it('opens on the chart alone at full width, and switches modes', async () => {
    mount()
    expect(screen.getByTestId('charts-v2')).toBeTruthy()
    // today's readings live on the Today tab, not beside the chart (owner 2026-12-02)
    expect(screen.queryByTestId('lab-fingerprint')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Find precedents' }))
    expect(screen.getByTestId('lab-precedents')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Regime map' }))
    expect(screen.getByTestId('lab-regimes')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Compare' }))
    expect(screen.getByTestId('lab-compare')).toBeTruthy()
  })

  it('?mode=regimes opens the regime map (where old Analogues links land)', async () => {
    mount('/breadth?tab=charts&mode=regimes')
    expect(screen.getByTestId('lab-regimes')).toBeTruthy()
    await waitFor(() => expect(screen.getByTestId('lab-regime-map')).toBeTruthy())
  })
})

describe('Find precedents', () => {
  it('a single condition finds one episode per cycle, spaced by the gap, with stats and a path', async () => {
    mount('/breadth?mode=precedents')
    fireEvent.click(screen.getByTestId('lab-preset-deepWashout'))   // % above 50-day below 10
    await waitFor(() => expect(screen.getByTestId('lab-episode-count').textContent).toMatch(/^\d+ episodes?$/))
    // the synthetic cycle dips below 10% once every 60 sessions → 5 runs in 300 sessions
    expect(screen.getByTestId('lab-episode-count').textContent).toBe('5 episodes')
    expect(screen.getByTestId('lab-small-sample')).toBeTruthy()
    expect(screen.getByTestId('lab-stats').textContent).toContain('Any day since 2008')
    expect(screen.getByTestId('lab-path')).toBeTruthy()
    expect(screen.getAllByRole('row').length).toBeGreaterThan(5)
  })

  it('a condition nothing meets says so', async () => {
    mount('/breadth?mode=precedents')
    fireEvent.click(screen.getByTestId('lab-preset-deepWashout'))
    await waitFor(() => screen.getByTestId('lab-episode-count'))
    fireEvent.change(screen.getByTestId('lab-cond-value-0'), { target: { value: '-5' } })
    await waitFor(() => expect(screen.getByTestId('lab-no-episodes')).toBeTruthy())
  })

  it('a ledger signal studies its firings; ticked episodes go to Compare', async () => {
    mount('/breadth?mode=precedents')
    await waitFor(() => screen.getByTestId('event-pick-zweig'))
    fireEvent.click(screen.getByTestId('event-pick-zweig'))
    await waitFor(() => expect(screen.getByTestId('lab-episode-count').textContent).toBe('2 episodes'))
    expect(screen.getByTestId('lab-signal-cond').textContent).toContain('Zweig Breadth Thrust')
    fireEvent.click(screen.getAllByRole('checkbox')[0])
    fireEvent.click(screen.getByTestId('lab-compare-episodes'))
    expect(screen.getByTestId('lab-compare')).toBeTruthy()
    await waitFor(() => expect(screen.getByTestId('lab-compare-table')).toBeTruthy())
    expect(JSON.parse(localStorage.getItem('uct.breadthLab.compare.v1'))).toHaveLength(1)
  })

  it('"Like today" in Start from fills today\'s bands', async () => {
    mount('/breadth?mode=precedents')
    await waitFor(() => expect(screen.getByTestId('lab-preset-likeToday').disabled).toBe(false))
    fireEvent.click(screen.getByTestId('lab-preset-likeToday'))
    expect(screen.getByTestId('lab-preset-likeToday').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByTestId('lab-cond-op-0').value).toBe('between')
  })
})

describe('Compare', () => {
  it('with no periods, says where they come from; a typed date is added on the next session', async () => {
    mount('/breadth?mode=compare')
    expect(screen.getByTestId('lab-compare').textContent).toContain('Find precedents')
    await waitFor(() => expect(fetch).toHaveBeenCalled())
    fireEvent.change(screen.getByTestId('lab-compare-date'), { target: { value: '2010-03-01' } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add' }).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(screen.getByTestId('lab-compare-chip-2010-03-01')).toBeTruthy())
    expect(screen.getByTestId('lab-compare-price')).toBeTruthy()
  })
})
