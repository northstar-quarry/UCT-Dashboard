/**
 * Charts redesign rails: on a long range (> ~2 years) each selected series gets its own
 * pane on one shared time axis; short ranges keep the family overlay; and a slim S&P 500
 * context pane sits under the chart by default, toggleable. Synthetic data only.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { AuthContext } from '../../../context/AuthContext'
import BreadthChartsV2, { PRICE_PANE_KEY } from './BreadthChartsV2'
import { buildOption } from './chartOption'
import { layoutPanels, PRICE_PANE_WEIGHT } from './panels'

vi.mock('echarts-for-react', () => ({
  default: ({ option }) => <div data-testid="echart" data-option={JSON.stringify(option)} />,
}))

const mockUseBreadthSeries = vi.fn()
vi.mock('./useBreadthSeries', () => ({
  default: (...args) => mockUseBreadthSeries(...args),
  MAX_KEYS: 8,
}))

function fixture(keys) {
  const dates = ['2026-09-14', '2026-09-15', '2026-09-16']
  return {
    dates,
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
// the chart's own requests; the signal detectors' (role 'signals') ride alongside (Research Lab, 2026-12-01)
const chartCalls = () => mockUseBreadthSeries.mock.calls.filter(c => !c[3]?.role)
const lastKeys = () => chartCalls().at(-1)[0]
const lastFromIsMax = () => chartCalls().at(-1)[1] <= '2008-12-31'
// The member's picks (the default selection), without the injected helpers.
const picks = () => lastKeys().filter(k => k !== 'universe_count' && k !== PRICE_PANE_KEY)

beforeEach(() => {
  mockUseBreadthSeries.mockReset()
  mockUseBreadthSeries.mockImplementation(keys => fixture(keys))
  stubPrefs()
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

// (owner 2026-12-01: "I really preferred it when it was one chart") ONE CHART ON EVERY RANGE — the series of a unit
// overlaid in one pane, the S&P under it; the toolbar's "Separate" gives each series its own pane, on demand.
describe('one chart on every range; Separate splits on demand', () => {
  it('Max keeps the overlay: fewer panes than series, the S&P pane under it', async () => {
    mount()
    await waitFor(() => screen.getByTestId('echart'))
    const at90 = option().grid.length
    fireEvent.click(screen.getByTestId('v2-days-Max'))
    await waitFor(() => expect(lastFromIsMax()).toBe(true))
    expect(option().grid.length).toBe(at90)
    expect(option().grid.length).toBeLessThan(picks().length + 1)
    expect(screen.getByTestId('v2-layout-one').getAttribute('aria-pressed')).toBe('true')
  })

  it('Separate: every selected series on its own grid, plus the S&P pane, one shared x — and it is saved', async () => {
    mount()
    await waitFor(() => screen.getByTestId('echart'))
    fireEvent.click(screen.getByTestId('v2-layout-split'))
    await waitFor(() => expect(option().grid.length).toBe(picks().length + 1))
    const opt = option()
    const byAxis = new Map()
    // the index pane's own 50/200-day and the VIX shading (Lab, 2026-12-02) ride with the index
    for (const x of opt.series) if (x.id !== '__events' && x.id !== '__vix' && !String(x.id).includes('::ma')) byAxis.set(x.xAxisIndex, [...(byAxis.get(x.xAxisIndex) ?? []), x.id])
    expect([...byAxis.values()].every(ids => ids.length === 1)).toBe(true)
    expect(new Set(opt.xAxis.map(x => JSON.stringify(x.data))).size).toBe(1)
    expect(opt.dataZoom[0].xAxisIndex).toBe('all')
    await waitFor(() => expect(posted.length).toBeGreaterThan(0), { timeout: 2000 })
    expect(JSON.parse(posted.at(-1).value).layout).toBe('split')
    // and back to one chart
    fireEvent.click(screen.getByTestId('v2-layout-one'))
    await waitFor(() => expect(option().grid.length).toBeLessThan(picks().length + 1))
  })

  it('a stored "auto" (the old default) opens as one chart, even on a long saved range', async () => {
    stubPrefs({ breadth_charts_state: JSON.stringify({ layout: 'auto', range: 'max' }) })
    mount()
    await waitFor(() => screen.getByTestId('echart'))
    await waitFor(() => expect(option().grid.length).toBeLessThan(picks().length + 1))
  })
})

describe('the S&P 500 context pane', () => {
  it('is requested and drawn by default, as the last (slim) pane', async () => {
    mount()
    await waitFor(() => screen.getByTestId('echart'))
    expect(lastKeys()).toContain(PRICE_PANE_KEY)
    const opt = option()
    const price = opt.series.find(s => s.id === PRICE_PANE_KEY)
    expect(price).toBeTruthy()
    expect(price.xAxisIndex).toBe(opt.grid.length - 1)
    expect(opt.yAxis[opt.grid.length - 1].name).toBe('S&P 500')
    expect(screen.getByTestId('v2-price-toggle').getAttribute('aria-pressed')).toBe('true')
  })

  it('toggles off (and is saved), then back on', async () => {
    mount()
    await waitFor(() => screen.getByTestId('echart'))
    const before = option().grid.length
    fireEvent.click(screen.getByTestId('v2-price-toggle'))
    await waitFor(() => expect(option().series.some(s => s.id === PRICE_PANE_KEY)).toBe(false))
    expect(option().grid.length).toBe(before - 1)
    // (2026-12-04) taking a series off never refetches: the held request still carries it, the chart stops drawing it
    expect(lastKeys()).toContain(PRICE_PANE_KEY)
    await waitFor(() => expect(posted.length).toBeGreaterThan(0), { timeout: 2000 })
    expect(JSON.parse(posted.at(-1).value).price).toBe(false)
    fireEvent.click(screen.getByTestId('v2-price-toggle'))
    await waitFor(() => expect(option().series.some(s => s.id === PRICE_PANE_KEY)).toBe(true))
  })

  it('a saved "off" opens off', async () => {
    stubPrefs({ breadth_charts_state: JSON.stringify({ price: false }) })
    mount()
    await waitFor(() => screen.getByTestId('echart'))
    await waitFor(() => expect(screen.getByTestId('v2-price-toggle').getAttribute('aria-pressed')).toBe('false'))
    expect(option().series.some(s => s.id === PRICE_PANE_KEY)).toBe(false)
  })
})

describe('pure layout', () => {
  it('layoutPanels: overlay by family, split per series, price pane appended once', () => {
    const sel = ['pct_above_50sma', 'pct_above_200sma', 'new_52w_highs']
    expect(layoutPanels(sel).length).toBe(2)
    expect(layoutPanels(sel, { split: true }).map(p => p.keys)).toEqual(
      [['pct_above_50sma'], ['pct_above_200sma'], ['new_52w_highs']])
    const withPrice = layoutPanels(sel, { split: true, priceKey: 'sp500_close' })
    expect(withPrice.at(-1)).toMatchObject({ keys: ['sp500_close'], context: true, weight: PRICE_PANE_WEIGHT })
    // Already a pick → no second copy.
    expect(layoutPanels([...sel, 'sp500_close'], { priceKey: 'sp500_close' })
      .filter(p => p.keys.includes('sp500_close')).length).toBe(1)
  })

  it('buildOption: split gives one grid per series; the step line no longer shares a pane', () => {
    const dates = ['2026-01-02', '2026-01-05', '2026-01-06']
    const v = { uct_exposure: [20, 60, 60], pct_above_50sma: [40, 50, 55], sp500_close: [1, 2, 3] }
    const overlay = buildOption(dates, v, ['uct_exposure', 'pct_above_50sma'])
    const split = buildOption(dates, v, ['uct_exposure', 'pct_above_50sma'], { split: true, priceKey: 'sp500_close' })
    expect(overlay.grid.length).toBe(1)
    expect(split.grid.length).toBe(3)
    const axisOf = id => split.series.find(s => s.id === id).yAxisIndex
    expect(axisOf('uct_exposure')).not.toBe(axisOf('pct_above_50sma'))
    expect(axisOf('sp500_close')).toBe(2)
  })
})
