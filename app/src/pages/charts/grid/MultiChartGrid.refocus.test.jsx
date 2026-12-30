/**
 * A TICKER TYPED INTO A CELL, AND THE NEXT ONE RIGHT AFTER IT (2026-12-30, GOAL1230R; refocusAfterPaint.js). The real grid, cells and
 * ticker search; the chart is a stand-in. Keys go where the page's keyboard is, as a browser sends them.
 *   F1 the chart takes the keyboard back after the frame that shows the new ticker, not in it; switch off: in it (control)
 *   F2 AAPL Enter MSFT Enter, the second begun at once, in the frame, after the paint, or later: both arrive, and no letter reaches the
 *      page's shortcuts
 *   F3 somebody else took the keyboard in between: it is not taken back
 *   F4 the refocus renders neither the grid nor a chart; another cell taking the keyboard renders the grid once (control)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

const H = vi.hoisted(() => ({ prefs: {}, charts: 0, grid: 0 }))
vi.mock('../../../components/chart/barStoreSwitch', () => ({ BARSTORE: false }))
vi.mock('../../../hooks/useSymbolHandoff', () => ({ default: (s) => s }))
vi.mock('../../../components/StockChart', () => ({ default: (p) => { H.charts += 1; return <div data-testid="chart">{p.sym}</div> } }))
vi.mock('./useWorkedCellWarm', () => ({ default: () => { H.grid += 1 } }))   // (once a run of the grid's own function)
vi.mock('../widgets/ChartDayGain', () => ({ default: () => null }))
vi.mock('../widgets/ChartMarketClock', () => ({ default: () => null }))
vi.mock('../../../components/chart/pane/useHeaderStatItems', () => ({ default: () => ({ metaItems: [], shownCustomStats: null, onHeaderCustomStats: () => {}, nextEarningsHintDate: null }) }))
vi.mock('../../../hooks/useEtfSymbols', () => ({ default: () => ({ isEtf: () => false }) }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useWatchlistAlerts', () => ({ default: () => ({ createAlert: () => {} }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../hooks/useMarketOpen', () => { const s = { isOpen: false }; return { default: () => s } })
vi.mock('../../../hooks/useMarketIndicators', () => { const m = new Map(); return { default: () => m } })
vi.mock('../../../hooks/useLivePrices', () => { const none = { prices: {} }; return { default: () => none } })
vi.mock('../../../utils/barsWarm', async (orig) => ({ ...(await orig()), prefetchGridWarm: () => {} }))
vi.mock('../../../components/chart/ChartSettingsModal', () => ({ default: () => null }))
vi.mock('../../../hooks/usePreferences', async (orig) => {
  const setPref = () => {}
  return { ...(await orig()), default: () => ({ prefs: H.prefs, setPref, loading: false }) }
})
vi.mock('../../../context/AuthContext', () => ({ useAuth: () => ({ user: null }), AuthContext: { Provider: ({ children }) => children } }))
vi.mock('react-router-dom', async (orig) => ({ ...(await orig()), useSearchParams: () => [new URLSearchParams()] }))
vi.mock('../WorkspaceContext', () => ({ useWorkspace: () => ({ chartsTheme: null }) }))
vi.mock('./groupsApi', () => ({ fetchPeers: async () => ({}), fetchGroups: async () => [], fetchGroupTop: async () => ({ rows: [], total: 8 }) }))

import useMultiChartState from './useMultiChartState'
import MultiChartGrid from './MultiChartGrid'
import { __setGridAxisKeepForTests } from '../../../components/chart/pressSwitch'

const A = ['A0', 'A1', 'A2', 'A3']
function Host() { return <MultiChartGrid mc={useMultiChartState()} /> }
const shown = () => screen.getAllByTestId('chart').map((e) => e.textContent)
const wait = (ms) => act(() => new Promise((r) => setTimeout(r, ms)))
const frame = () => new Promise((r) => requestAnimationFrame(r))   // (inside the frame: its callbacks so far have run)
const region = (i) => document.querySelector(`[data-grid-cell-id="c${i}"] [tabindex="0"][class*="cellChart"]`)
const search = () => screen.queryByRole('textbox', { name: 'Search symbol or company' })
let lost, realFetch
const shortcut = (e) => { if (/^[a-z]$/i.test(e.key) && e.target === document.body) lost.push(e.key) }
/** One key, where the keyboard is: a letter in a field is written unless somebody took the key. */
const key = (k) => {
  const at = document.activeElement || document.body
  const free = fireEvent.keyDown(at, { key: k })
  if (free && k.length === 1 && at.tagName === 'INPUT') fireEvent.change(at, { target: { value: at.value + k } })
}
const type = (text) => { for (const k of text) key(k) }
const open = async () => {
  H.prefs = { multichart_state: JSON.stringify({ mode: 'grid', layout: '2x2', cells: A.map((sym, i) => ({ id: `c${i}`, sym, tf: 'D' })) }) }
  render(<Host />)
  for (let i = 0; i < 60 && screen.queryAllByTestId('chart').length < 4; i++) await wait(100)
  await wait(400)
  expect(shown(), 'NON-VACUITY: every chart is up').toEqual(A)
  act(() => { region(1).focus() })
}

beforeEach(() => {
  __setGridAxisKeepForTests(true)
  realFetch = globalThis.fetch
  globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ results: [], symbols: [] }), text: async () => '{}' }))
  lost = []
  document.addEventListener('keydown', shortcut)
})
afterEach(async () => { await wait(50); cleanup(); document.removeEventListener('keydown', shortcut); __setGridAxisKeepForTests(null); globalThis.fetch = realFetch })

describe('the keyboard after a typed ticker', () => {
  it.each([[true, false], [false, true]])('F1 the refocus waits for the paint (switch %s)', async (on, inFrame) => {
    __setGridAxisKeepForTests(on)
    await open()
    type('aapl')
    key('Enter')
    expect([shown()[1], document.activeElement === region(1)], 'after Enter').toEqual(['AAPL', false])
    await frame()
    expect(document.activeElement === region(1), 'in the frame').toBe(inFrame)
    await wait(100)
    expect(document.activeElement).toBe(region(1))
    expect(search()).toBe(null)
  })

  it.each([
    ['at once', async () => {}],
    ['in the frame', frame],
    ['right after the paint', async () => { await frame(); await new Promise((r) => setTimeout(r, 0)) }],
    ['a while later', () => wait(150)],
  ])('F2 AAPL Enter MSFT Enter, %s', async (_, gap) => {
    await open()
    type('aapl')
    key('Enter')
    expect(shown()).toEqual(['A0', 'AAPL', 'A2', 'A3'])
    await gap()
    type('msft')
    expect(search()?.value).toBe('MSFT')
    key('Enter')
    expect(shown()).toEqual(['A0', 'MSFT', 'A2', 'A3'])
    await wait(150)
    expect([search(), document.activeElement === region(1), lost]).toEqual([null, true, []])
  }, 30_000)

  it('F3 the keyboard went elsewhere in between', async () => {
    await open()
    type('aapl')
    key('Enter')
    act(() => { region(3).focus() })
    await wait(150)
    expect(document.activeElement).toBe(region(3))
    type('msft')
    key('Enter')
    expect(shown()).toEqual(['A0', 'AAPL', 'A2', 'MSFT'])
  })

  it('F4 the refocus renders nothing', async () => {
    await open()
    type('aapl')
    key('Enter')
    await frame()
    H.grid = 0; H.charts = 0
    act(() => { region(1).focus() })
    expect([H.grid, H.charts]).toEqual([0, 0])
    act(() => { region(2).focus() })
    expect(H.grid, 'CONTROL: another cell').toBeGreaterThan(0)
  })
})
