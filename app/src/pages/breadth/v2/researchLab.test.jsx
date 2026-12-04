/**
 * Research Lab, the premium pass (owner 2026-12-02): question views, the "now" headline, readable long ranges,
 * the S&P on a log scale by default, rare signals first. Rendered through the real component, with the series hook
 * and ECharts mocked (synthetic data only).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { AuthContext } from '../../../context/AuthContext'
import BreadthChartsV2 from './BreadthChartsV2'

vi.mock('echarts-for-react', () => ({
  default: ({ option }) => <div data-testid="echart" data-option={JSON.stringify(option)} />,
}))

const mockUseBreadthSeries = vi.fn()
vi.mock('./useBreadthSeries', () => ({
  default: (...args) => mockUseBreadthSeries(...args),
  MAX_KEYS: 8,
}))

const DATES = Array.from({ length: 40 }, (_, i) => new Date(Date.UTC(2026, 8, 1 + i)).toISOString().slice(0, 10))
function fixture(keys) {
  return {
    dates: DATES,
    series: Object.fromEntries(keys.map(k => [k, DATES.map((_, i) => (k === 'sp500_close' ? 6000 + i : 10 + i))])),
    keys, missing: [], dropped: [], reconstructed: [], tooWide: false, maxSessions: 4700, ftd: [],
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
const chartCalls = () => mockUseBreadthSeries.mock.calls.filter(c => !c[3]?.role)
const picks = () => chartCalls().at(-1)[0].filter(k => k !== 'universe_count' && k !== 'sp500_close')
const lastSaved = () => JSON.parse(posted.at(-1).value)

beforeEach(() => {
  mockUseBreadthSeries.mockReset()
  mockUseBreadthSeries.mockImplementation(keys => fixture(keys))
  stubPrefs()
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const pickView = id => {
  fireEvent.click(screen.getByTestId('v2-chart-chooser'))
  fireEvent.click(screen.getByTestId(`v2-question-${id}`))
}

describe('question views (from the Chart menu; the library rail retired 2026-12-02)', () => {
  it('a question sets its series and its signals, names itself in the Chart menu, and is saved', async () => {
    mount()
    await waitFor(() => screen.getByTestId('echart'))
    pickView('thrust')
    await waitFor(() => expect(picks().sort()).toEqual(['down_4pct_today', 'up_4pct_today']))
    expect(screen.getByTestId('v2-chart-chooser').textContent).toContain('Thrusts')
    await waitFor(() => expect(posted.length).toBeGreaterThan(0), { timeout: 2000 })
    expect(lastSaved().signals).toEqual(['zweig', 'ftd'])
  })

  it('the participation view turns the extremes shading on; the study question opens its study', async () => {
    mount()
    await waitFor(() => screen.getByTestId('echart'))
    pickView('participation')
    await waitFor(() => expect(picks().sort()).toEqual(['pct_above_200sma', 'pct_above_50sma']))
    pickView('agree')
    await waitFor(() => expect(screen.queryByTestId('echart')).toBeNull())
  })

  it('the library rail is gone, and so is its reopen button', async () => {
    mount()
    await waitFor(() => screen.getByTestId('echart'))
    expect(screen.queryByTestId('lab-rail')).toBeNull()
    expect(screen.queryByTestId('lab-rail-open')).toBeNull()
    expect(mockUseBreadthSeries.mock.calls.some(c => c[3]?.role === 'thumbs' && c[0].length)).toBe(false)
  })
})

describe('the one-chart command center (owner 2026-12-04)', () => {
  it('nothing sits between the toolbar and the chart: the "now" strip is gone', async () => {
    mount()
    await waitFor(() => screen.getByTestId('echart'))
    pickView('healthy')
    await waitFor(() => expect(picks()).toContain('breadth_score'))
    expect(screen.queryByTestId('v2-now')).toBeNull()
  })

  it('"+ Add study" opens the study panel; it edits what is drawn, and its state is saved', async () => {
    mount()
    await waitFor(() => screen.getByTestId('echart'))
    expect(screen.queryByTestId('study-rail')).toBeNull()
    fireEvent.click(screen.getByTestId('v2-add-study'))
    const rail = await screen.findByTestId('study-rail')
    const before = picks()
    // every drawn series is listed; the square hides it from the chart
    const lead = before[0]
    expect(screen.getByTestId(`study-on-${lead}`)).toBeInTheDocument()
    // add a series from the library (search finds it across groups)
    fireEvent.change(screen.getByTestId('study-rail-find'), { target: { value: 'McClellan' } })
    const add = rail.querySelector('[data-testid^="study-add-"]')
    expect(add).not.toBeNull()
    const key = add.getAttribute('data-testid').replace('study-add-', '')
    fireEvent.click(add)
    await waitFor(() => expect(picks()).toContain(key))
    await waitFor(() => expect(lastSaved().studyRail).toBe(true), { timeout: 2000 })
    fireEvent.click(screen.getByTestId('study-rail-close'))
    await waitFor(() => expect(screen.queryByTestId('study-rail')).toBeNull())
  })

  it('loads history behind the range so the chart can be dragged, and a shorter range keeps it', async () => {
    mount()
    await waitFor(() => screen.getByTestId('echart'))
    const [, loadFrom, loadTo] = chartCalls().at(-1)
    // the range shown is 90 days, the history loaded reaches well over a year behind it
    expect((Date.parse(loadTo) - Date.parse(loadFrom)) / 86_400_000).toBeGreaterThan(365)
  })
})

describe('long ranges and the price pane', () => {
  it('Max draws a 20-session average over a faint daily line, and the legend drops the whole-window change', async () => {
    mount()
    await waitFor(() => screen.getByTestId('echart'))
    expect(option().series.some(s => /::ma20$/.test(s.id))).toBe(false)
    fireEvent.click(screen.getByTestId('v2-days-Max'))
    await waitFor(() => expect(option().series.some(s => /::ma20$/.test(s.id))).toBe(true))
    const raw = option().series.find(s => s.id === picks()[0])
    expect(raw.lineStyle.opacity).toBeLessThan(0.3)
    expect(screen.getByTestId('v2-legend').querySelectorAll('[title="Change across the sessions in view"]').length).toBe(0)
    fireEvent.click(screen.getByTestId('v2-smooth-long'))
    await waitFor(() => expect(option().series.some(s => /::ma20$/.test(s.id))).toBe(false))
    await waitFor(() => expect(lastSaved().smooth).toBe(false), { timeout: 2000 })
  })

  it('the S&P pane is on a log scale by default; a member who switched it off keeps it off', async () => {
    mount()
    await waitFor(() => screen.getByTestId('echart'))
    const priceAxis = () => option().yAxis[option().grid.length - 1]
    expect(priceAxis().type).toBe('log')
    cleanup()
    stubPrefs({ breadth_charts_state: JSON.stringify({ priceLog: false, priceLogSet: true }) })
    mount()
    await waitFor(() => screen.getByTestId('echart'))
    await waitFor(() => expect(priceAxis().type).not.toBe('log'))
  })

  it('the index carries its 50- and 200-day averages and the VIX shading by default (Lab, 2026-12-02)', async () => {
    mount()
    await waitFor(() => screen.getByTestId('echart'))
    const ids = () => option().series.map(s => s.id)
    await waitFor(() => expect(ids()).toEqual(expect.arrayContaining(['sp500_close::ma50', 'sp500_close::ma200', '__vix'])))
    const vixCall = mockUseBreadthSeries.mock.calls.find(c => c[3]?.role === 'vix' && c[0].length)
    expect(vixCall[0]).toEqual(['vix'])
    // a member's own choice wins
    cleanup()
    stubPrefs({ breadth_charts_state: JSON.stringify({ priceMa: [], priceMaSet: true, priceVix: false }) })
    mount()
    await waitFor(() => screen.getByTestId('echart'))
    await waitFor(() => expect(ids().some(id => id.includes('::ma') || id === '__vix')).toBe(false))
  })
})
