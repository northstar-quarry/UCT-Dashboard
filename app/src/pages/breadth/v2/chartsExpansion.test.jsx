/**
 * Charts expansion rails (owner 2026-12-01): the price pane is the reader's pick and is
 * saved; "Breadth vs Price"-style presets put their index in that pane; a SHORTER range
 * is a zoom on data already loaded (no refetch), a WIDER one widens the request; the
 * range readout replaces the run-on meta line. Synthetic data only.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { AuthContext } from '../../../context/AuthContext'
import BreadthChartsV2 from './BreadthChartsV2'

// Research Lab (2026-12-01): the chart's own series requests — the signal detectors' (role 'signals') ride alongside
const chartCalls = () => mockUseBreadthSeries.mock.calls.filter(c => !c[3]?.role)


vi.mock('echarts-for-react', () => ({
  default: ({ option }) => <div data-testid="echart" data-option={JSON.stringify(option)} />,
}))

const mockUseBreadthSeries = vi.fn()
vi.mock('./useBreadthSeries', () => ({
  default: (...args) => mockUseBreadthSeries(...args),
  MAX_KEYS: 8,
}))

const DATES = ['2026-09-14', '2026-09-15', '2026-09-16']
function fixture(keys) {
  return {
    dates: DATES,
    series: Object.fromEntries(keys.map(k => [k, [1, 2, 3]])),
    keys, missing: [], dropped: [], reconstructed: [], tooWide: false, maxSessions: 4700,
    isLoading: false, error: null,
  }
}

let posted
function stubPrefs(saved) {
  posted = []
  vi.stubGlobal('fetch', vi.fn((url, opts) => {
    const u = String(url)
    if (u.includes('/api/auth/preferences')) {
      if (opts?.method === 'POST') {
        posted.push(JSON.parse(opts.body))
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) })
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve(saved ?? {}) })
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({}) })
  }))
}

function mount() {
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <AuthContext.Provider value={{ user: { id: 'u' }, plan: 'pro', loading: false,
        breadthDcV22Enabled: true, breadthDcV23Enabled: true }}>
        <BreadthChartsV2 />
      </AuthContext.Provider>
    </SWRConfig>,
  )
}

const option = () => JSON.parse(screen.getByTestId('echart').getAttribute('data-option'))
const lastCall = () => chartCalls().at(-1)
const priceSeries = () => option().series.find(s => option().grid.length - 1 === s.xAxisIndex && !s.id.includes('::'))

beforeEach(() => {
  mockUseBreadthSeries.mockReset()
  mockUseBreadthSeries.mockImplementation(keys => fixture(keys))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('the price pane picker', () => {
  it('swaps the index under the chart, requests it, names it, and saves the choice', async () => {
    stubPrefs()
    mount()
    await waitFor(() => screen.getByTestId('echart'))
    fireEvent.click(screen.getByTestId('v2-price-qqq_close'))
    await waitFor(() => expect(lastCall()[0]).toContain('qqq_close'))
    expect(lastCall()[0]).not.toContain('sp500_close')
    await waitFor(() => expect(priceSeries().name).toBe('Nasdaq 100'))
    expect(option().yAxis[option().grid.length - 1].name).toBe('Nasdaq 100')
    await waitFor(() => expect(posted.length).toBeGreaterThan(0), { timeout: 2000 })
    const doc = JSON.parse(posted.at(-1).value)
    expect(doc.priceKey).toBe('qqq_close')
    expect(doc.price).toBe(true)
  })

  it('a saved Russell 2000 pane opens as the Russell 2000', async () => {
    stubPrefs({ breadth_charts_state: JSON.stringify({ selected: ['pct_above_50sma'], priceKey: 'iwm_close' }) })
    mount()
    await waitFor(() => expect(lastCall()[0]).toContain('iwm_close'))
    expect(screen.getByTestId('v2-price-iwm_close')).toHaveAttribute('aria-pressed', 'true')
  })

  it('an older saved "Breadth vs Price" moves its S&P into the price pane (drawn once)', async () => {
    stubPrefs({ breadth_charts_state: JSON.stringify({ selected: ['pct_above_50sma', 'pct_above_200sma', 'sp500_close'] }) })
    mount()
    await waitFor(() => expect(screen.getByTestId('v2-chart-chooser').textContent).toContain('Breadth vs Price'))
    const sp = option().series.filter(s => s.id === 'sp500_close')
    expect(sp).toHaveLength(1)
    expect(sp[0].xAxisIndex).toBe(option().grid.length - 1)
  })
})

describe('the loaded window only widens', () => {
  it('a wider range widens the request; going back to a shorter one does NOT refetch', async () => {
    stubPrefs()
    mount()
    await waitFor(() => screen.getByTestId('echart'))
    const first = lastCall()[1]
    fireEvent.click(screen.getByTestId('v2-days-1y'))
    await waitFor(() => expect(lastCall()[1] < first).toBe(true))
    const wide = lastCall()[1]
    fireEvent.click(screen.getByTestId('v2-days-90d'))
    expect(screen.getByTestId('v2-days-90d')).toHaveAttribute('aria-pressed', 'true')
    await new Promise(r => setTimeout(r, 50))
    expect(lastCall()[1]).toBe(wide)
  })
})

describe('the range readout', () => {
  // ⛔ (2026-12-15) the default range (90d) is counted back from todayET(): unpinned, this test read the wall clock and
  // went red on 2026-12-14, the first day 90 days back passed the fixture's first session (Sep 14). Pin "today" just
  // after the fixture so the 90d window holds all three sessions on any day the suite runs.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true }); vi.setSystemTime(new Date('2026-09-17T17:00:00Z')) })
  afterEach(() => { vi.useRealTimers() })
  it('reads the visible range, with no "one pane per series · points combined" jargon', async () => {
    stubPrefs()
    mount()
    const ro = await screen.findByTestId('v2-range-readout')
    expect(ro.textContent).toContain('Sep 14, 2026 → Sep 16, 2026')
    expect(ro.textContent).toContain('3 sessions')
    expect(ro.textContent).not.toMatch(/one pane per series|points combined/)
  })
})
