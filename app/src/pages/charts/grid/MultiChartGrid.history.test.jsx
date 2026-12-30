// One look, one Undo list, in a Multi Chart grid (MultiChartGrid.jsx; indicatorHistoryStore.js). The real grid, cells and
// history store; a stand-in chart, and a stand-in window that hands its props out.
// ⚰️ The grid's window recorded nothing and was handed no list: an indicator removed there could not be put back.
//   HL1 charts wearing the main chart's look share its list, and the window writes to that list
//   HL2 with chart-settings sync off each chart has its own, and a change stays on the one that was pressed
//   HL3 Undo puts the settings back through the same writer
//   HL4 the window is told the timeframe of the chart it was opened from, and can delete a saved colour
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useEffect } from 'react'
import { render, screen, act, cleanup, fireEvent } from '@testing-library/react'

const H = vi.hoisted(() => ({ prefs: {}, apis: {}, win: null, keys: {} }))
vi.mock('../../../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../../hooks/useSymbolHandoff', () => ({ default: (s) => s }))
vi.mock('../../../components/StockChart', () => ({ default: function Chart(p) {
  const { toolbarApiRef: ref, chartId, sym } = p
  useEffect(() => {
    if (!ref) return undefined
    const api = { openFormulaEditor: vi.fn(() => true), openCreateIndicator: vi.fn(() => true), openAlertsOnDefinition: vi.fn(() => true) }
    H.apis[sym] = api
    ref.current = api
    return () => { ref.current = null }
  }, [ref, sym])
  useEffect(() => { p.onBarsReady?.() })
  H.keys[chartId] = p.indicatorHistoryKey
  return <button type="button" data-testid={`gear-${sym}`} data-cell={chartId} onClick={() => p.onOpenSettings?.()}>{sym}</button>
} }))
vi.mock('../../../components/chart/ChartSettingsModal', () => ({ default: (p) => { H.win = p; return p.open ? <div data-testid="window" /> : null } }))
vi.mock('../../../components/chart/SymbolSearch', async () => { const { forwardRef } = await import('react'); return { default: forwardRef(() => null) } })
vi.mock('../widgets/ChartDayGain', () => ({ default: () => null }))
vi.mock('../widgets/ChartMarketClock', () => ({ default: () => null }))
vi.mock('../../../components/chart/pane/useHeaderStatItems', () => ({ default: () => ({ metaItems: [], shownCustomStats: null, onHeaderCustomStats: () => {} }) }))
vi.mock('../../../hooks/useEtfSymbols', () => ({ default: () => ({ isEtf: () => false }) }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useWatchlistAlerts', () => ({ default: () => ({ createAlert: () => {} }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false }) }))
vi.mock('../../../hooks/useLivePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../../../utils/barsWarm', async (orig) => ({ ...(await orig()), prefetchGridWarm: () => {} }))
vi.mock('../../../hooks/usePreferences', async (orig) => ({ ...(await orig()), default: () => ({ prefs: H.prefs, setPref: () => {}, loading: false }) }))
vi.mock('../../../context/AuthContext', () => ({ useAuth: () => ({ user: null }), AuthContext: { Provider: ({ children }) => children } }))
vi.mock('react-router-dom', async (orig) => ({ ...(await orig()), useSearchParams: () => [new URLSearchParams()] }))
vi.mock('../WorkspaceContext', () => ({ useWorkspace: () => ({ chartsTheme: null }) }))

import useMultiChartState from './useMultiChartState'
import MultiChartGrid from './MultiChartGrid'
import * as registry from '../../../components/chart/engine/nativeRegistry'
import { setIndicatorEnabled } from '../../../components/chart/engine/instanceControls'
import { peekIndicatorHistory, undoIndicatorChange, _resetIndicatorHistoryForTests } from '../../../components/chart/indicatorHistoryStore'

const written = vi.fn()
function Host() { const mc = useMultiChartState(); return <MultiChartGrid mc={mc} writeMainChart={written} mainChartId="w1" /> }
const settle = () => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve() })
const start = async (more = {}) => {
  H.prefs = { multichart_state: JSON.stringify({ mode: 'grid', layout: '1x2',
    cells: [{ id: 'c0', sym: 'AAPL', tf: 'D' }, { id: 'c1', sym: 'NVDA', tf: 'W' }], ...more }) }
  render(<Host />)
  await settle()
}
const gear = (sym) => { const g = screen.getByTestId(`gear-${sym}`); fireEvent.pointerDown(g); fireEvent.click(g) }
const listOf = (key) => peekIndicatorHistory(key, { userId: null }).past
const addRsi = () => { const before = H.win.settings; const next = setIndicatorEnabled(before, 'rsi', true, registry); act(() => H.win.onChange(next)); return { before, next } }

beforeEach(() => { H.apis = {}; H.win = null; H.keys = {}; written.mockClear(); sessionStorage.clear(); _resetIndicatorHistoryForTests() })
afterEach(cleanup)

describe('the grid\'s Undo list', () => {
  it('HL1 charts of one look share the main chart\'s list, and the window writes to it', async () => {
    await start()
    expect(H.keys).toEqual({ c0: 'chart:w1', c1: 'chart:w1' })
    gear('NVDA')
    expect(H.win.historyKey).toBe('chart:w1')
    const { next } = addRsi()
    expect(written).toHaveBeenCalledExactlyOnceWith(next)
    expect(listOf('chart:w1')).toHaveLength(1)
    expect(listOf('chart:w1')[0]).toMatchObject({ origin: 'c1', toast: true })
  })

  it('HL2 sync off: each chart has its own list, and the change is on the one pressed alone', async () => {
    await start({ syncSettings: false })
    expect(H.keys).toEqual({ c0: 'chart:c0', c1: 'chart:c1' })
    gear('NVDA')
    addRsi()
    await settle()
    expect(written).not.toHaveBeenCalled()
    expect(listOf('chart:c1')).toHaveLength(1)
    expect(listOf('chart:c0')).toHaveLength(0)
    expect(listOf('chart:w1')).toHaveLength(0)
  })

  it('HL3 Undo puts the indicators back as they were, and is no new change', async () => {
    await start()
    gear('AAPL')
    const { before, next } = addRsi()
    const r = undoIndicatorChange(H.win.historyKey, next, H.win.onChange, { userId: H.win.historyUserId })
    expect(r.ok).toBe(true)
    expect(written.mock.calls.at(-1)[0].indicatorInstances).toEqual(before.indicatorInstances)
    expect(listOf('chart:w1')).toHaveLength(0)
  })

  it('HL5 the window reads and saves the placed prices of the ticker whose gear was pressed', async () => {
    const copy = { instanceId: 'p', defId: 'u_a1b2c3d4e5f6', inputs: {}, hidden: false, prices: { AAPL: { entry: 7 }, NVDA: { entry: 180 } } }
    await start({ syncSettings: false, cells: [{ id: 'c0', sym: 'AAPL', tf: 'D' }, { id: 'c1', sym: 'NVDA', tf: 'W', settings: { indicatorInstances: [copy] } }] })
    gear('NVDA')
    const of = () => H.win.settings.indicatorInstances.find((i) => i.instanceId === 'p')
    expect(of().inputs).toEqual({ entry: 180 })
    act(() => H.win.onChange({ ...H.win.settings, indicatorInstances: H.win.settings.indicatorInstances.map((i) => (i === of() ? { ...i, inputs: { entry: 190 } } : i)) }))
    await settle()
    expect(of()).toMatchObject({ inputs: { entry: 190 }, prices: { AAPL: { entry: 7 }, NVDA: { entry: 190 } } })
    expect(listOf('chart:c1')).toHaveLength(1)
  })

  it('HL4 the pressed chart\'s timeframe, and a way to delete a saved colour', async () => {
    await start()
    gear('NVDA')
    expect(H.win.chartTf).toBe('W')
    expect(typeof H.win.onDeleteColor).toBe('function')
  })
})
