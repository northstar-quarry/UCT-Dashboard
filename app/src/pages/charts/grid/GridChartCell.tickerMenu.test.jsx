// A CELL'S RIGHT-CLICK MENU IS ABOUT ONE TICKER (2026-12-29; ChartWidget.tickerMenu.test.jsx, the same fault on /charts): it stayed
// open while the grid moved on, and "Set alert @ 187.42" set the last ticker's price on the new one. All prices are synthetic.
//   G1  CONTROL no ticker change: SPY at the clicked price
//   G2  opened on SPY, on to NVDA (by an arrow key, by a click on a row): the menu is gone, nothing is sent
//   G3  a ticker still being fetched: the cell draws SPY until it is there, and the menu stays SPY's until then
//   G4  ...and back to SPY, or an emptied cell and SPY again: it does not come back by itself
// Broken copies: gm1 no close (G2 G3 G4) · gm2 it is hidden and not closed (G4) · gm3 it closes on the request, not on what is drawn (G3)
import { useEffect, useState } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act, cleanup, fireEvent } from '@testing-library/react'

const st = vi.hoisted(() => ({ held: new Set(), land: null, onBar: null, made: [] }))
vi.mock('../../../components/chart/barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../../data/deviceStore/switch', async (orig) => ({ ...(await orig()), deviceStoreEnabled: () => true }))
vi.mock('../../../data/barStore/prefetch', () => ({
  peekDisplayable: (s) => st.held.has(s), holdsBars: (s) => st.held.has(s), peekBars: () => null,
  heldRows: (s) => (st.held.has(s) ? 900 : 0), deepPending: () => false, lakePending: () => false,
  devicePaints: () => false, deviceVerdict: () => ({ paints: false, reason: 'none', held: 'none' }),
  prepareForDisplay: () => new Promise(() => {}), prefetchBarsToIDB: () => {}, watch: () => () => {},
  prepareDailyForDisplay: (s) => new Promise((r) => { st.land = () => { st.held.add(s); r('current') } }),
  deviceWarm: () => Promise.resolve(false), warmTypedSymbol: () => Promise.resolve('cache'), warmTypedCandidates: () => {}, prepareTypedDaily: () => null,
}))
vi.mock('../../../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: () => new Promise(() => {}), prepareDailyForDisplay: () => new Promise(() => {}) }))
vi.mock('../../../components/chart/engine/serverCompute', () => ({ columnsReadyFor: () => true, whenColumnsReady: () => Promise.resolve(true), warmColumnsFor: () => {} }))
vi.mock('../../../components/StockChart', () => ({ default: (p) => { st.onBar = p.onBarContextMenu; return <div data-testid="chart">{p.sym}</div> } }))
vi.mock('../../../components/chart/SymbolSearch', async () => {
  const { forwardRef } = await import('react')
  return { default: forwardRef((p, _r) => <span>search</span>) }
})
vi.mock('../widgets/ChartDayGain', () => ({ default: () => null }))
vi.mock('../widgets/ChartMarketClock', () => ({ default: () => null }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useWatchlistAlerts', () => ({ default: () => ({ createAlert: (...a) => { st.made.push(a); return Promise.resolve({ ok: true }) } }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../components/chart/pane/useHeaderStatItems', () => ({ default: () => ({ metaItems: [], shownCustomStats: null, onHeaderCustomStats: () => {}, nextEarningsHintDate: null }) }))
vi.mock('../../../hooks/useEtfSymbols', () => ({ default: () => ({ isEtf: () => false }) }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {}, loading: false }) }))

import GridChartCell from './GridChartCell'

const LIST = ['SPY', 'NVDA', 'AMD']
let clear = null
/** One cell and the list that moves it: ArrowDown / ArrowUp step it, a press on a row picks it. */
function Grid() {
  const [sym, setSym] = useState('SPY')
  clear = () => setSym(null)
  useEffect(() => {
    const onKey = (e) => { const by = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0; if (by) setSym((s) => LIST[LIST.indexOf(s) + by] || s) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return (
    <>
      {LIST.map((s) => <button key={s} type="button" data-testid={`row-${s}`} onClick={() => setSym(s)}>row</button>)}
      <GridChartCell cell={{ id: 'c1', sym, tf: 'D' }} badge={null} rationale={null} scanning={false} onChange={() => {}} crosshairBus={null}
        rangeBus={null} isActive={() => true} dailyDefaultBars={126} canvasTheme={null} onOpenSettings={() => {}} onBarsReady={() => {}}
        isMaximized={false} onToggleMaximize={() => {}} deepWarm={false} />
    </>
  )
}
const onScreen = () => screen.queryByTestId('chart')?.textContent ?? null
const menuNow = () => document.body.querySelector('[data-guide="chart.contextMenu"]')
const alertRow = () => menuNow()?.querySelector('[data-menu-id="set-alert"]')
const rightClick = () => act(() => { st.onBar({ clientX: 200, clientY: 150, event: null, bar: null, clickPrice: 187.42, currentPrice: 190, resetView: () => {} }) })
const BY = {
  'an arrow key': (s, key = 'ArrowDown') => act(async () => { fireEvent.keyDown(document.body, { key }) }),
  'a click on a row': (s) => act(async () => { fireEvent.click(screen.getByTestId(`row-${s}`)) }),
}

beforeEach(() => { st.held = new Set(LIST); st.land = null; st.onBar = null; st.made.length = 0 })
afterEach(cleanup)

describe('a cell\'s menu closes with the ticker it was opened on', () => {
  it('G1 CONTROL no ticker change: the alert is SPY at the clicked price', async () => {
    render(<Grid />)
    rightClick()
    await act(async () => { alertRow().click() })
    expect(st.made).toEqual([['SPY', 187.42, 'below']])
  })

  it.each(Object.keys(BY))('G2 on to NVDA by %s: the menu is gone and nothing is sent', async (by) => {
    render(<Grid />)
    rightClick()
    expect(alertRow().textContent, 'NON-VACUITY: the row was there').toContain('187.42')
    await BY[by]('NVDA')
    expect(onScreen()).toBe('NVDA')
    if (alertRow()) await act(async () => { alertRow().click() })
    expect(st.made).toEqual([])
    expect(menuNow()).toBeNull()
  })

  it('G3 a ticker still being fetched: the menu is SPY\'s while SPY is drawn, and goes with it', async () => {
    st.held = new Set(['SPY'])
    render(<Grid />)
    rightClick()
    await BY['a click on a row']('NVDA')
    expect(onScreen(), 'the old candles stay until the new ones are there').toBe('SPY')
    expect(alertRow()).toBeTruthy()
    await act(async () => { st.land(); await Promise.resolve() })
    expect(onScreen()).toBe('NVDA')
    expect(menuNow()).toBeNull()
  })

  it('G4 back to SPY, or emptied and SPY again: it does not come back by itself', async () => {
    render(<Grid />)
    rightClick()
    await BY['an arrow key']('NVDA')
    await BY['an arrow key']('SPY', 'ArrowUp')
    expect(onScreen()).toBe('SPY')
    expect(menuNow()).toBeNull()
    rightClick()
    expect(menuNow()).toBeTruthy()
    await act(async () => { clear() })
    expect(menuNow()).toBeNull()
    await BY['a click on a row']('SPY')
    expect(onScreen()).toBe('SPY')
    expect(menuNow()).toBeNull()
  })
})
