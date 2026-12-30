// THE CHART'S RIGHT-CLICK MENU IS ABOUT ONE TICKER (2026-12-29). It stayed open when the ticker moved under it, and "Set alert @
// 187.42" then set SPY's price on NVDA. What is checked is what would be SENT. All prices are synthetic.
//   W1  CONTROL no ticker change: SPY at the clicked price
//   W2  opened on SPY, on to NVDA (by an arrow key, by a click on a row): the menu is gone in the frame that names NVDA, nothing sent
//   W3  ...and back to SPY: it does not come back by itself
//   W4  the moment after a swap: the chart shows NVDA, the widget still names SPY. The menu is NVDA's: that is the alert sent, and
//       it stays open when the widget catches up; the ticker after that closes it
//   W5  "Send to Journal (choose where)…" keeps the captured ticker's name with its capture
// Broken copies (a copy with that one line changed): cm1 no close (W2 W3 W4) · cm2 the alert is for the widget's ticker (W4)
//   · cm3 any change closes it (W4) · cm4 the chooser names the ticker on screen (W5)
import { render, screen, act, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceContext } from '../WorkspaceContext'
import { HostWidgetsContext } from '../hostWidgets'

const h = vi.hoisted(() => ({ onBarContextMenu: null, made: [], chooser: null }))
vi.mock('../../../components/StockChart', () => ({
  default: (props) => { h.onBarContextMenu = props.onBarContextMenu; return <span data-testid="chart-sym">{props.sym}</span> },
}))
vi.mock('../../journal-2-0/components/CaptureMenu', () => ({ default: (props) => { h.chooser = props; return <div data-testid="chooser">{props.label}</div> } }))
vi.mock('../../../components/chart/SymbolSearch', () => ({ default: () => <span>search</span> }))
vi.mock('../../../components/community/ShareToFloor', () => ({ default: () => <span>share</span> }))
vi.mock('../../../components/chart/ChartSettingsModal', () => ({ default: () => null }))
vi.mock('./ChartMarketClock', () => ({ default: () => <span>clock</span> }))
vi.mock('./ChartDayGain', () => ({ default: () => <span>gain</span> }))
vi.mock('./AiSearchWidget', () => ({ default: () => null }))
vi.mock('./TimeframeMenu', () => ({ default: () => null }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useWatchlistAlerts', () => ({
  default: () => ({ alerts: [], createAlert: (...a) => { h.made.push(a); return Promise.resolve({ ok: true }) }, deleteAlert: () => {} }),
}))
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
vi.mock('../../../hooks/usePreferences', () => ({
  default: () => ({ prefs: {}, setPref: () => {}, loading: false }),
  parsePref: (_raw, fallback) => fallback,
}))
vi.mock('../../../hooks/useThemeIndexBars', () => ({ default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))

import ChartWidget from './ChartWidget'

const LIST = ['SPY', 'NVDA', 'AMD']
/** The board: a list of three beside the chart, on one group. ArrowDown / ArrowUp step it, a press on a row picks it. */
function Board() {
  const [groupSyms, setGroupSyms] = useState({ A: 'SPY', B: null, C: null, D: null })
  const pick = (s) => setGroupSyms((p) => ({ ...p, A: s }))
  useEffect(() => {
    const onKey = (e) => {
      const by = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
      if (by) setGroupSyms((p) => ({ ...p, A: LIST[LIST.indexOf(p.A) + by] || p.A }))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const value = {
    groupSyms, setGroupSym: (c, s) => pick(s), chartsTheme: 'default',
    crosshairBus: { emit: () => {}, subscribe: () => () => {} },
    aiSearchBus: { subscribe: () => () => {}, request: () => false },
    activeChartRef: { current: null },
  }
  return (
    <MemoryRouter>
      {LIST.map((s) => <button key={s} type="button" data-testid={`row-${s}`} onClick={() => pick(s)}>row</button>)}
      <WorkspaceContext.Provider value={value}>
        <HostWidgetsContext.Provider value={null}><ChartWidget color="A" opts={{}} /></HostWidgetsContext.Provider>
      </WorkspaceContext.Provider>
    </MemoryRouter>
  )
}
const onScreen = () => screen.getByTestId('chart-sym').textContent
// a press within 220 ms of the one before waits 120 ms (hooks/useSymbolSettle)
const shown = (sym) => waitFor(() => expect(onScreen()).toBe(sym))
const menuNow = () => document.body.querySelector('[data-guide="chart.contextMenu"]')
const row = (id) => menuNow()?.querySelector(`[data-menu-id="${id}"]`)
const rightClick = (extra = {}) => act(() => {
  h.onBarContextMenu({
    clientX: 200, clientY: 150, event: null, bar: null, clickPrice: 187.42, currentPrice: 190, region: { type: 'price' },
    resetView: () => {}, openSettings: () => {}, clearDrawings: () => {}, hasDrawings: true, onWatermark: false, onCandle: false, ...extra,
  })
})
const press = (id) => act(async () => { row(id).click() })
const BY = {
  'an arrow key': (s, key = 'ArrowDown') => act(async () => { fireEvent.keyDown(document.body, { key }) }),
  'a click on a row': (s) => act(async () => { fireEvent.click(screen.getByTestId(`row-${s}`)) }),
}

beforeEach(() => { h.made.length = 0; h.onBarContextMenu = null; h.chooser = null })
afterEach(cleanup)

describe('the menu closes with the ticker it was opened on', () => {
  it('W1 CONTROL no ticker change: the alert is SPY at the clicked price', async () => {
    render(<Board />)
    expect(onScreen()).toBe('SPY')
    rightClick()
    expect(row('set-alert').textContent).toContain('187.42')
    await press('set-alert')
    expect(h.made).toEqual([['SPY', 187.42, 'below']])
  })

  it.each(Object.keys(BY))('W2 on to NVDA by %s: the menu is gone, and with it the alert row and "Clear all drawings"', async (by) => {
    const clearDrawings = vi.fn()
    render(<Board />)
    rightClick({ clearDrawings })
    expect(row('set-alert'), 'NON-VACUITY: the row was there').toBeTruthy()
    expect(row('clear-draw'), 'NON-VACUITY: so was the other').toBeTruthy()
    await BY[by]('NVDA')
    expect(onScreen()).toBe('NVDA')
    // what a member's next press would reach
    if (row('set-alert')) await press('set-alert')
    if (row('clear-draw')) await press('clear-draw')
    expect(h.made).toEqual([])
    expect(clearDrawings).not.toHaveBeenCalled()
    expect(menuNow()).toBeNull()
  })

  it('W3 and back to SPY: the menu does not come back by itself', async () => {
    render(<Board />)
    rightClick()
    await BY['an arrow key']('NVDA')
    await shown('NVDA')
    await BY['an arrow key']('SPY', 'ArrowUp')
    await shown('SPY')
    expect(menuNow()).toBeNull()
  })

  it('W4 right after a swap, the chart ahead of the widget: the alert is for the chart the price was read from', async () => {
    render(<Board />)
    rightClick({ sym: 'NVDA', clickPrice: 912.5, currentPrice: 900 })
    await BY['a click on a row']('NVDA')
    expect(menuNow(), 'the widget caught up with its chart: the same menu').toBeTruthy()
    await press('set-alert')
    expect(h.made).toEqual([['NVDA', 912.5, 'above']])
    // pressed before the widget caught up
    h.made.length = 0
    rightClick({ sym: 'AMD', clickPrice: 151.1, currentPrice: 150 })
    await press('set-alert')
    expect(h.made).toEqual([['AMD', 151.1, 'above']])
    // caught up, then on to another ticker: closed
    rightClick({ sym: 'AMD', clickPrice: 151.1, currentPrice: 150 })
    await BY['a click on a row']('AMD')
    await shown('AMD')
    expect(menuNow(), 'still the menu of the ticker on screen').toBeTruthy()
    await BY['a click on a row']('NVDA')
    await shown('NVDA')
    expect(menuNow()).toBeNull()
  })

  it('W5 the capture chooser keeps the name of the ticker it captured', async () => {
    render(<Board />)
    rightClick()
    await press('journal-choose')
    expect(screen.getByTestId('chooser').textContent).toBe('SPY')
    await BY['an arrow key']('NVDA')
    expect(onScreen()).toBe('NVDA')
    expect(h.chooser.capture.symbol ?? h.chooser.capture.sym, 'the capture is the one taken at the press').toBe('SPY')
    expect(screen.getByTestId('chooser').textContent).toBe('SPY')
  })
})
