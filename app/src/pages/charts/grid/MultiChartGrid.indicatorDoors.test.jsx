// The Multi Chart grid's Indicators window reaches the chart it was opened from (`indicatorDoors.js`).
// ⚰️ It was mounted with none of its doors: on a grid nobody could create an indicator from it, and a saved indicator's
// row had no button. The real grid and cells; a stand-in chart that publishes a toolbar as the real one does, and a
// stand-in window that hands its props out.
//   MD1 every door the single chart's window is given, this one is given
//   MD2 a door reaches the chart whose gear was pressed, and the window closes
//   MD3 pressed on nothing with a chart: the first chart that can answer
//   MD4 a host that cannot write settings (the Screener) mounts no window
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useEffect } from 'react'
import { render, screen, act, cleanup, fireEvent } from '@testing-library/react'

const H = vi.hoisted(() => ({ prefs: {}, apis: {}, win: null }))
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
import { makeIndicatorDoors } from '../../../components/chart/pane/indicatorDoors'

const WRITE = () => {}
function Host({ write = WRITE }) { const mc = useMultiChartState(); return <MultiChartGrid mc={mc} writeMainChart={write} /> }
const settle = () => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve() })
const start = async (syms, props) => {
  H.prefs = { multichart_state: JSON.stringify({ mode: 'grid', layout: '1x3', cells: syms.map((sym, i) => ({ id: `c${i}`, sym, tf: 'D' })) }) }
  render(<Host {...props} />)
  await settle()
}
const gear = (sym) => { const g = screen.getByTestId(`gear-${sym}`); fireEvent.pointerDown(g); fireEvent.click(g) }

beforeEach(() => { H.apis = {}; H.win = null })
afterEach(cleanup)

describe('the grid\'s Indicators window', () => {
  it('MD1 is given every door', async () => {
    await start(['AAA', 'BBB', 'CCC'])
    const all = makeIndicatorDoors(() => null, () => {})
    for (const k of Object.keys(all)) expect(H.win[k], k).toBeTruthy()
    expect(Object.keys(H.win.definitionDoors).sort()).toEqual(Object.keys(all.definitionDoors).sort())
  })

  it('MD2 a door reaches the chart whose gear was pressed, and the window closes', async () => {
    await start(['AAA', 'BBB', 'CCC'])
    gear('BBB')
    await settle()
    expect(screen.getByTestId('window')).toBeTruthy()
    act(() => { expect(H.win.definitionDoors.editFormula('u_1')).toBe(true) })
    expect(H.apis.BBB.openFormulaEditor).toHaveBeenCalledWith({ defId: 'u_1' })
    expect(H.apis.AAA.openFormulaEditor).not.toHaveBeenCalled()
    expect(H.apis.CCC.openFormulaEditor).not.toHaveBeenCalled()
    await settle()
    expect(screen.queryByTestId('window')).toBeNull()
  })

  it('MD3 with no chart pressed, the first chart that can answer', async () => {
    await start([null, 'BBB', 'CCC'])
    act(() => { H.win.onCreateIndicator() })
    expect(H.apis.BBB.openCreateIndicator).toHaveBeenCalledTimes(1)
    expect(H.apis.CCC.openCreateIndicator).not.toHaveBeenCalled()
  })

  it('MD4 a host that cannot write settings mounts no window', async () => {
    await start(['AAA', 'BBB', 'CCC'], { write: null })
    expect(H.win).toBeNull()
  })
})
