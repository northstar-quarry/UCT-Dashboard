// T-001 — the REAL ChartWidget's Agent door reports the main tab's STORED timeframe (`tfStored`, null = unset) and an Undo's
// `tfUnset` drops the key again, so an Agent Undo / take-back leaves the layout's opts exactly as the member left them.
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

test('an unset timeframe reads as unset, and an unsetting Undo drops the key again', () => {
  render(<Wrap initialOpts={{ settings: {} }} />)
  expect(adapter().read()).toMatchObject({ tf: 'D', tfStored: null })
  commit({ tf: '60' })
  expect(api.opts.tf).toBe('60')
  expect(adapter().read()).toMatchObject({ tf: '60', tfStored: '60' })
  commit({ tf: 'D', tfUnset: true })
  expect('tf' in api.opts).toBe(false)
  expect(api.opts).toEqual({ settings: {} })
  expect(adapter().read()).toMatchObject({ tf: 'D', tfStored: null })
})

test('a stored timeframe reads as stored, and a plain write keeps it explicit (the default included)', () => {
  render(<Wrap initialOpts={{ tf: 'W', settings: {} }} />)
  expect(adapter().read()).toMatchObject({ tf: 'W', tfStored: 'W' })
  commit({ tf: 'D' })
  expect(api.opts).toEqual({ tf: 'D', settings: {} })
  expect(adapter().read()).toMatchObject({ tf: 'D', tfStored: 'D' })
})
