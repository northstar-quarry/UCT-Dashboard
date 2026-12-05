// C3 (charts NL sweep 2026-12-05) on the REAL ChartWidget door (chartApiById → agent.read / agent.commit): the read names the
// keys the main tab never stored (`absent`), and a commit's `drop` deletes exactly those keys (tf / settings, main tab only)
// in the same single onOptsChange. In the Agent gate (src/agent): the product half of agentUndoAbsentKeys.test.jsx.
import { render, act } from '@testing-library/react'
import { useRef, useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { vi, test, expect, beforeEach } from 'vitest'
import { WorkspaceContext } from '../pages/charts/WorkspaceContext'

vi.mock('../components/StockChart', () => ({ default: () => <div data-testid="chart" /> }))
vi.mock('../components/chart/SymbolSearch', () => ({ default: () => <span>search</span> }))
vi.mock('../components/community/ShareToFloor', () => ({ default: () => <span>share</span> }))
vi.mock('../components/chart/ChartSettingsModal', () => ({ default: () => null }))
vi.mock('../pages/charts/widgets/ChartMarketClock', () => ({ default: () => <span>clock</span> }))
vi.mock('../pages/charts/widgets/ChartDayGain', () => ({ default: () => <span>gain</span> }))
vi.mock('../pages/charts/widgets/AiSearchWidget', () => ({ default: () => null }))
vi.mock('../pages/charts/widgets/TimeframeMenu', () => ({ default: () => null }))
vi.mock('../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../hooks/useWatchlistAlerts', () => ({ default: () => ({ alerts: [], createAlert: () => {}, deleteAlert: () => {} }) }))
vi.mock('../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
vi.mock('../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {}, setPrefMerged: () => {}, loading: false }) }))
vi.mock('../hooks/useThemeIndexBars', () => ({ default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }) }))
vi.mock('../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))

import ChartWidget from '../pages/charts/widgets/ChartWidget'

let api
let optsLog
function Wrap({ initialOpts }) {
  const [opts, setOpts] = useState(initialOpts)
  const [groupSyms, setGroupSyms] = useState({ A: 'NVDA', B: 'AMD', C: null, D: null })
  const chartApiById = useRef(new Map())
  api = { chartApiById, get opts() { return opts } }
  const value = {
    groupSyms,
    setGroupSym: (c, s) => setGroupSyms(prev => ({ ...prev, [c]: s })),
    chartsTheme: 'default',
    crosshairBus: { emit: () => {}, subscribe: () => () => {} },
    aiSearchBus: { subscribe: () => () => {}, request: () => false },
    activeChartRef: { current: null },
    chartApiById,
  }
  return (
    <MemoryRouter>
      <WorkspaceContext.Provider value={value}>
        <ChartWidget color="A" chartId="w1" opts={opts} onOptsChange={(o) => { optsLog.push(o); setOpts(o) }} />
      </WorkspaceContext.Provider>
    </MemoryRouter>
  )
}
const adapter = () => [...api.chartApiById.current.values()][0].agent
beforeEach(() => { optsLog = []; try { sessionStorage.clear() } catch { /* */ } })

test('the read names the keys the main tab never stored', () => {
  render(<Wrap initialOpts={{}} />)
  expect(adapter().read().absent).toEqual(['tf', 'settings'])
  act(() => { expect(adapter().commit({ tf: 'W' })).toBe(true) })
  expect(adapter().read().absent).toEqual(['settings'])
  act(() => { expect(adapter().commit({ settings: { textSize: 14 } })).toBe(true) })
  expect(adapter().read().absent).toEqual([])
})

test('an Undo commit with `drop` deletes the key (never "D", null or {}), in ONE write', () => {
  render(<Wrap initialOpts={{ dock: { keep: 1 } }} />)
  act(() => { adapter().commit({ tf: 'W', settings: { textSize: 14 } }) })
  expect(api.opts).toEqual({ dock: { keep: 1 }, tf: 'W', settings: { textSize: 14 } })
  optsLog.length = 0
  act(() => { expect(adapter().commit({ tf: 'D', settings: null, drop: ['tf', 'settings'] })).toBe(true) })
  expect(optsLog).toHaveLength(1)
  expect(api.opts).toEqual({ dock: { keep: 1 } })                // the other keys untouched
})

test('without `drop` a commit stores exactly what it is given (a null blob stays a stored null), and only tf / settings drop', () => {
  render(<Wrap initialOpts={{ tf: 'W', watermarkPos: { x: 1 } }} />)
  act(() => { adapter().commit({ settings: null }) })
  expect('settings' in api.opts).toBe(true)
  expect(api.opts.settings).toBe(null)
  act(() => { adapter().commit({ tf: 'D', drop: ['tf', 'watermarkPos', 'dock'] }) })
  expect('tf' in api.opts).toBe(false)
  expect(api.opts.watermarkPos).toEqual({ x: 1 })               // `drop` never reaches any other key
})
