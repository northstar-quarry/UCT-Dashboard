/**
 * Charts → Studies, as a member drives it: the chips swap the metric chart for a lens and
 * back, a preset returns to metrics, and `?study=` opens (and is kept in step with) the
 * study. Synthetic rows only.
 *
 * The lenses are stubbed: their own rails live beside them in `views/`. What is pinned
 * here is the WIRING — which lens mounts, with what rows and cursor, and what the URL says.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { AuthContext } from '../../../context/AuthContext'
import BreadthChartsV2 from '../v2/BreadthChartsV2'
import { CHART_PRESETS } from '../chartMetrics'

vi.mock('echarts-for-react', () => ({
  default: ({ option }) => <div data-testid="echart" data-option={JSON.stringify(option)} />,
}))

const mockUseBreadthSeries = vi.fn()
vi.mock('../v2/useBreadthSeries', () => ({
  default: (...args) => mockUseBreadthSeries(...args),
  MAX_KEYS: 8,
}))

const lensProps = {}
vi.mock('../views/viewRegistry', () => {
  const stub = id => function StubLens(props) {
    lensProps[id] = props
    return <div data-testid={`lens-${id}`}>{props.rows.length} rows · idx {props.rowIdx}</div>
  }
  return {
    VIEW_COMPONENTS: {
      clock: stub('clock'), divergence: stub('divergence'),
      rotation: stub('rotation'), ribbon: stub('ribbon'),
    },
  }
})

function seriesFixture(keys) {
  const dates = ['2026-09-14', '2026-09-15', '2026-09-16']
  return {
    dates,
    series: Object.fromEntries(keys.map(k => [k, [1, 2, 3]])),
    keys, missing: [], dropped: [], reconstructed: [], tooWide: false, maxSessions: 4700,
    isLoading: false, error: null,
  }
}

// Synthetic monitor rows, OLDEST-first on purpose: the panel must sort them newest-first.
const MONITOR_ROWS = [
  { date: '2026-09-10', pct_above_50sma: 40, naaim: 50 },
  { date: '2026-09-11', pct_above_50sma: 45, naaim: null },
  { date: '2026-09-14', pct_above_50sma: 50, naaim: null },
]

let monitorUrls
function stubFetch() {
  monitorUrls = []
  vi.stubGlobal('fetch', vi.fn((url) => {
    const u = String(url)
    if (u.includes('/api/breadth-monitor?')) {
      monitorUrls.push(u)
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ rows: MONITOR_ROWS }) })
    }
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) })
  }))
}

function LocationProbe() {
  const loc = useLocation()
  return <div data-testid="location">{loc.search}</div>
}

function mount(initial = '/breadth?tab=charts') {
  render(
    <MemoryRouter initialEntries={[initial]}>
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <AuthContext.Provider value={{ user: { id: 'u' }, plan: 'pro', loading: false,
          breadthDcV22Enabled: true, breadthDcV23Enabled: true }}>
          <BreadthChartsV2 />
          <LocationProbe />
        </AuthContext.Provider>
      </SWRConfig>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  mockUseBreadthSeries.mockReset()
  mockUseBreadthSeries.mockImplementation(keys => seriesFixture(keys))
  for (const k of Object.keys(lensProps)) delete lensProps[k]
  stubFetch()
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('Studies chips', () => {
  it('render all four under the presets, none pressed, with the chart on screen', async () => {
    mount()
    await waitFor(() => screen.getByTestId('echart'))
    for (const id of ['clock', 'divergence', 'rotation', 'ribbon']) {
      expect(screen.getByTestId(`study-chip-${id}`).getAttribute('aria-pressed')).toBe('false')
    }
    expect(screen.getByTestId('study-chip-clock').textContent).toBe('Regime clock')
    expect(screen.getByTestId('study-chip-ribbon').textContent).toBe('Heat ribbon')
  })

  it('picking a study replaces the chart; picking it again returns to metrics', async () => {
    mount()
    await waitFor(() => screen.getByTestId('echart'))
    fireEvent.click(screen.getByTestId('study-chip-divergence'))
    await waitFor(() => screen.getByTestId('lens-divergence'))
    expect(screen.queryByTestId('echart')).toBeNull()
    expect(screen.getByTestId('study-chip-divergence').getAttribute('aria-pressed')).toBe('true')
    // The view chips act on the chart, so they leave with it.
    expect(screen.queryByTestId('v2-table-toggle')).toBeNull()

    fireEvent.click(screen.getByTestId('study-chip-divergence'))
    await waitFor(() => screen.getByTestId('echart'))
    expect(screen.queryByTestId('lens-divergence')).toBeNull()
  })

  it('switching chips swaps the lens', async () => {
    mount()
    fireEvent.click(screen.getByTestId('study-chip-clock'))
    await waitFor(() => screen.getByTestId('lens-clock'))
    fireEvent.click(screen.getByTestId('study-chip-rotation'))
    await waitFor(() => screen.getByTestId('lens-rotation'))
    expect(screen.queryByTestId('lens-clock')).toBeNull()
  })

  it('a preset returns to the metric chart', async () => {
    mount()
    fireEvent.click(screen.getByTestId('study-chip-rotation'))
    await waitFor(() => screen.getByTestId('lens-rotation'))
    const preset = CHART_PRESETS.find(p => !p.group)
    // Presets and studies share the Chart ▾ menu (UCT Signature toolbar).
    fireEvent.click(screen.getByTestId('v2-chart-chooser'))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${preset.label}`) }))
    await waitFor(() => screen.getByTestId('echart'))
    expect(screen.queryByTestId('lens-rotation')).toBeNull()
  })

  it('the lens gets newest-first, forward-filled rows and a cursor at the newest session', async () => {
    mount()
    fireEvent.click(screen.getByTestId('study-chip-clock'))
    await waitFor(() => expect(lensProps.clock?.rows.length).toBe(3))
    const p = lensProps.clock
    expect(p.rows.map(r => r.date)).toEqual(['2026-09-14', '2026-09-11', '2026-09-10'])
    expect(p.rowIdx).toBe(0)
    expect(p.rows[0].naaim).toBe(50)               // weekly survey carried forward
    expect(typeof p.onSeek).toBe('function')
    expect(p.canSeek('2026-09-11')).toBe(true)
    expect(p.canSeek('2020-01-01')).toBe(false)
    expect(p.options).toBeTruthy()
  })

  it('the study reads /api/breadth-monitor sized from the Charts range', async () => {
    mount()
    fireEvent.click(screen.getByTestId('study-chip-divergence'))
    await waitFor(() => expect(monitorUrls.length).toBeGreaterThan(0))
    // Default range 90D → ~63 sessions.
    expect(monitorUrls.at(-1)).toContain('days=63')
    fireEvent.click(screen.getByTestId('v2-days-Max'))
    await waitFor(() => expect(monitorUrls.at(-1)).toContain('days=8000'))
  })

  it('the heat ribbon gets its metric board', async () => {
    mount()
    fireEvent.click(screen.getByTestId('study-chip-ribbon'))
    await waitFor(() => screen.getByTestId('lens-ribbon'))
    expect(lensProps.ribbon.metrics.length).toBeGreaterThan(0)
  })
})

describe('?study= URL state', () => {
  it('opens the named study', async () => {
    mount('/breadth?tab=charts&study=rotation')
    await waitFor(() => screen.getByTestId('lens-rotation'))
    expect(screen.getByTestId('study-chip-rotation').getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByTestId('echart')).toBeNull()
  })

  it('accepts readable aliases (an old Views link redirected here)', async () => {
    mount('/breadth?tab=charts&study=heat-ribbon')
    await waitFor(() => screen.getByTestId('lens-ribbon'))
    // The alias is accepted on the way in; the canonical id is what the query keeps.
    await waitFor(() => expect(screen.getByTestId('location').textContent).toContain('study=ribbon'))
  })

  it('ignores an unknown study and shows the chart', async () => {
    mount('/breadth?tab=charts&study=nope')
    await waitFor(() => screen.getByTestId('echart'))
    expect(screen.queryByTestId('lens-clock')).toBeNull()
  })

  it('writes the study into the query (merged), and removes it on return', async () => {
    mount('/breadth?tab=charts')
    fireEvent.click(screen.getByTestId('study-chip-clock'))
    await waitFor(() => expect(screen.getByTestId('location').textContent).toContain('study=clock'))
    expect(screen.getByTestId('location').textContent).toContain('tab=charts')
    fireEvent.click(screen.getByTestId('study-chip-clock'))
    await waitFor(() => expect(screen.getByTestId('location').textContent).not.toContain('study='))
    expect(screen.getByTestId('location').textContent).toContain('tab=charts')
  })
})

describe('outside a router', () => {
  it('the chips still work (no URL sync, no crash)', async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <AuthContext.Provider value={{ user: { id: 'u' }, plan: 'pro', loading: false,
          breadthDcV22Enabled: true, breadthDcV23Enabled: true }}>
          <BreadthChartsV2 />
        </AuthContext.Provider>
      </SWRConfig>,
    )
    fireEvent.click(screen.getByTestId('study-chip-clock'))
    await waitFor(() => screen.getByTestId('lens-clock'))
  })
})
