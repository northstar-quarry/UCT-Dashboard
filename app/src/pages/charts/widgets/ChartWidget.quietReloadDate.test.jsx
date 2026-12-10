import { render, cleanup } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { vi, afterEach } from 'vitest'
import { WorkspaceContext } from '../WorkspaceContext'

// ⭐ A QUIET reload (lib/quietReload.js) puts a chart's COMMITTED view date back (lib/restoredView.js): the REAL ChartWidget
// mounts at the date the reload's note carried, and is captured again for the next one. A member's own reload (no note)
// still starts at the present: the 8/19 back-in-time guard stands.
const seen = []
vi.mock('../../../components/StockChart', () => ({
  default: function StandInChart(props) { seen.push({ anchorDate: props.anchorDate ?? null, anchorWidth: props.anchorWidth ?? null }); return <div data-testid="chart" /> },
}))
vi.mock('../../../components/chart/SymbolSearch', () => ({ default: () => <span>search</span> }))
vi.mock('../../../components/community/ShareToFloor', () => ({ default: () => <span>share</span> }))
vi.mock('../../../components/chart/ChartSettingsModal', () => ({ default: () => null }))
vi.mock('./ChartMarketClock', () => ({ default: () => <span>clock</span> }))
vi.mock('./ChartDayGain', () => ({ default: () => <span>gain</span> }))
vi.mock('./AiSearchWidget', () => ({ default: () => null }))
vi.mock('./TimeframeMenu', () => ({ default: () => null }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useWatchlistAlerts', () => ({ default: () => ({ alerts: [], createAlert: () => {}, deleteAlert: () => {} }) }))
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {}, setPrefMerged: () => {}, loading: false }) }))
vi.mock('../../../hooks/useThemeIndexBars', () => ({ default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))

import ChartWidget from './ChartWidget'
import { captureViewDates, __resetRestoredViewForTests } from '../../../lib/restoredView'

const RESTORE_KEY = 'uct.quietReload.restore'
function Wrap() {
  const [opts, setOpts] = useState({ tf: 'D' })
  const value = {
    groupSyms: { A: 'NVDA', B: null, C: null, D: null }, setGroupSym: () => {}, chartsTheme: 'default',
    crosshairBus: { emit: () => {}, subscribe: () => () => {} }, aiSearchBus: { subscribe: () => () => {}, request: () => false },
    activeChartRef: { current: null }, chartApiById: { current: new Map() },
  }
  return (
    <MemoryRouter>
      <WorkspaceContext.Provider value={value}>
        <ChartWidget color="A" chartId="w1" opts={opts} onOptsChange={setOpts} />
      </WorkspaceContext.Provider>
    </MemoryRouter>
  )
}

afterEach(() => { cleanup(); seen.length = 0; sessionStorage.clear(); __resetRestoredViewForTests() })

test('Q1 after a quiet reload the chart opens at its committed view date, and that date is captured for the next one', () => {
  sessionStorage.setItem(RESTORE_KEY, JSON.stringify({ at: Date.now(), url: '/charts', target: 'x', scroll: null, warm: [], views: { w1: { date: '2026-03-02', width: 120 } } }))
  render(<Wrap />)
  expect(seen.at(-1)).toEqual({ anchorDate: '2026-03-02', anchorWidth: 120 })
  expect(captureViewDates()).toEqual({ w1: { date: '2026-03-02', width: 120 } })
})

test('Q2 no note (the member\'s own reload): the chart opens at the present and nothing is captured', () => {
  render(<Wrap />)
  expect(seen.length).toBeGreaterThan(0)
  expect(seen.at(-1)).toEqual({ anchorDate: null, anchorWidth: null })
  expect(captureViewDates()).toEqual({})
})
