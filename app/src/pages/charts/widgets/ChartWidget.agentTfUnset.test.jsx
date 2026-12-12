// T-001 — the REAL ChartWidget's Agent door reports which stored opts keys the chart lacks (`absent`) and an Undo's `unset`
// drops them again, so an Agent Undo / take-back leaves the layout's opts exactly as the member left them.
import { render, act } from '@testing-library/react'
import { useRef, useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { vi, test, expect, beforeEach } from 'vitest'
import { WorkspaceContext } from '../WorkspaceContext'

vi.mock('../../../components/StockChart', () => ({ default: () => <div data-testid="chart" /> }))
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


let api
let optsLog
function Wrap({ initialOpts }) {
  const [opts, setOpts] = useState(initialOpts)
  const [groupSyms, setGroupSyms] = useState({ A: 'NVDA', B: 'AMD', C: null, D: null })
  const chartApiById = useRef(new Map())
  api = { chartApiById, get opts() { return opts }, groupSyms }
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

const commit = (patch) => act(() => { expect(adapter().commit(patch)).toBe(true) })

test('absent keys read as absent, and an Undo\'s unset drops them again (tf / settings / watermarkPos)', () => {
  render(<Wrap initialOpts={{}} />)
  expect(adapter().read()).toMatchObject({ tf: 'D', stored: null, watermarkPos: null, absent: ['tf', 'settings', 'watermarkPos'] })
  commit({ tf: '60', settings: { logScale: true }, watermarkPos: { x: 0.2, y: 0.3, anchor: null } })
  expect(api.opts).toEqual({ tf: '60', settings: { logScale: true }, watermarkPos: { x: 0.2, y: 0.3, anchor: null } })
  expect(adapter().read().absent).toEqual([])
  commit({ tf: 'D', settings: null, watermarkPos: null, unset: ['tf', 'settings', 'watermarkPos'] })
  expect(api.opts).toEqual({})
  expect(adapter().read()).toMatchObject({ tf: 'D', stored: null, absent: ['tf', 'settings', 'watermarkPos'] })
})

test('stored keys read as stored, and a write without unset keeps them explicit (the default and null included)', () => {
  render(<Wrap initialOpts={{ tf: 'W', settings: null, watermarkPos: null }} />)
  expect(adapter().read().absent).toEqual([])
  commit({ tf: 'D', settings: null, watermarkPos: null })
  expect(api.opts).toEqual({ tf: 'D', settings: null, watermarkPos: null })
})

test('an added chart tab reports only the widget\'s watermarkPos, and never drops the main tab\'s keys', () => {
  render(<Wrap initialOpts={{ tf: 'W', settings: { logScale: true }, chartTabs: [{ id: 't1', name: null, tf: 'D', color: 'B', settings: {} }], activeChartTab: 1 }} />)
  const r = adapter().read()
  expect(r.tabId).toBe('t1')
  expect(r.absent).toEqual(['watermarkPos'])
  commit({ tf: '60', unset: ['tf', 'settings'] })
  expect(api.opts.tf).toBe('W')
  expect(api.opts.settings).toEqual({ logScale: true })
})

test('an added chart tab over a main tab that stores nothing still reports only watermarkPos (the main tab\'s keys are not its own)', () => {
  render(<Wrap initialOpts={{ chartTabs: [{ id: 't1', name: null, tf: 'D', color: 'B', settings: {} }], activeChartTab: 1 }} />)
  const r = adapter().read()
  expect(r.tabId).toBe('t1')
  expect(r.absent).toEqual(['watermarkPos'])
})
