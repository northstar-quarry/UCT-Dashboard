/**
 * A TICKER TYPED INTO A CELL, AND THE NEXT ONE RIGHT AFTER IT (2026-12-30, GOAL1230R; refocusAfterPaint.js). The real grid, cells and
 * ticker search; the chart is a stand-in. Keys go where the page's keyboard is, as a browser sends them.
 *   F1 the chart takes the keyboard back after the frame that shows the new ticker, not in it; switch off: in it (control)
 *   F2 AAPL Enter MSFT Enter, the second begun at once, in the frame, after the paint, or later: both arrive, and no letter reaches the
 *      page's shortcuts
 *   F3 somebody else took the keyboard in between: it is not taken back
 *   F4 the keyboard back on the cell that is active already renders nothing, and leaves the chart's own second render for after the paint;
 *      switch off: React does both at once, in the frame (control)
 *   F5 (2027-01-02) a timeframe pressed with the mouse: the cell's chart has the keyboard after the paint, and the ticker typed next goes into
 *      that cell (chart/keysToChart.js); pressed with the keyboard, the button keeps it (control)
 *   F6 (2027-01-02) the same for any other button of the cell's header
 *   F7 (2027-01-02) and beside the report window, a card that leaves the page live (components/help/ReportFrame.jsx)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

const H = vi.hoisted(() => ({ prefs: {}, charts: 0, grid: 0, late: null }))
vi.mock('../../../components/chart/barStoreSwitch', () => ({ BARSTORE: false }))
vi.mock('../../../hooks/useSymbolHandoff', () => ({ default: (s) => s }))
vi.mock('../../../components/StockChart', async () => {
  const { useEffect, useState } = await import('react')
  return { default: (p) => {
    // as the real one: an effect of the new ticker's first render asks for a second
    const [late, setLate] = useState(null)
    useEffect(() => { setLate(p.sym) }, [p.sym])
    H.charts += 1; H.late = late
    return <div data-testid="chart">{p.sym}</div>
  } }
})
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
const micro = async () => { for (let i = 0; i < 50; i++) await Promise.resolve() }   // (microtasks alone: no timer, no task, no frame)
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

  it('F7 a timeframe pressed with the mouse beside the report window, then a ticker', async () => {
    const card = document.body.appendChild(document.createElement('div'))
    card.setAttribute('role', 'dialog'); card.setAttribute('aria-modal', 'false'); card.setAttribute('aria-label', 'Report a problem')
    try {
      await open()
      const btn = [...document.querySelectorAll('[data-grid-cell-id="c2"] [data-guide="chart.timeframe"] button')].find((b) => b.textContent === '5m')
      act(() => { btn.focus() })
      act(() => { fireEvent.click(btn, { detail: 1 }) })
      await wait(300)
      expect(document.activeElement).toBe(region(2))
      type('msft')
      key('Enter')
      expect(shown()).toEqual(['A0', 'A1', 'MSFT', 'A3'])
    } finally { card.remove() }
  })

  it.each([['the mouse', 1], ['the keyboard', 0]])('F5 a timeframe pressed with %s, then a ticker', async (_, detail) => {
    await open()
    const btn = [...document.querySelectorAll('[data-grid-cell-id="c2"] [data-guide="chart.timeframe"] button')].find((b) => b.textContent === '5m')
    expect(btn, 'NON-VACUITY: the cell has a 5m button').toBeTruthy()
    act(() => { btn.focus() })
    act(() => { fireEvent.click(btn, { detail }) })
    expect(document.activeElement, 'nothing of it in the press').toBe(btn)
    await wait(300)
    if (!detail) { expect(document.activeElement).toBe(btn); return }
    expect(document.activeElement).toBe(region(2))
    type('msft')
    key('Enter')
    expect(shown()).toEqual(['A0', 'A1', 'MSFT', 'A3'])
    expect(lost).toEqual([])
  })

  it('F6 (red first) another button of the cell\'s header pressed with the mouse, then a ticker', async () => {
    await open()
    const cell = document.querySelector('[data-grid-cell-id="c2"]')
    const btn = [...cell.querySelectorAll('button')].find((b) => !b.closest('[data-guide="chart.timeframe"]') && !region(2).contains(b) && !b.hasAttribute('aria-expanded') && !b.disabled
      && (region(2).compareDocumentPosition(b) & Node.DOCUMENT_POSITION_PRECEDING) && !/remove|close|maxim|settings|ticker|symbol/i.test(`${b.getAttribute('aria-label')} ${b.title}`))
    expect(btn, `NON-VACUITY: ${[...cell.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') || b.title || b.textContent).join(' | ')}`).toBeTruthy()
    act(() => { btn.focus() })
    act(() => { fireEvent.click(btn, { detail: 1 }) })
    await wait(300)
    expect(document.activeElement).toBe(region(2))
    type('msft')
    key('Enter')
    expect(shown()).toEqual(['A0', 'A1', 'MSFT', 'A3'])
    expect(lost).toEqual([])
  })

  it.each([[true], [false]])('F4 the keyboard back on the cell that is active already: what the chart left for later stays there (switch %s)', async (on) => {
    __setGridAxisKeepForTests(on)
    await open()
    type('aapl')
    globalThis.IS_REACT_ACT_ENVIRONMENT = false   // (React in its own time from here: urgent work in microtasks, the rest in a task)
    try {
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      await micro()
      expect(shown()[1]).toBe('AAPL')
      const was = [H.grid, H.charts]
      region(1).focus()
      await micro()
      const now = [H.grid - was[0], H.charts - was[1]]   // (the grid, the charts)
      if (on) expect(now).toEqual([0, 0]); else expect(Math.min(...now), `CONTROL ${now}`).toBeGreaterThan(0)
      await new Promise((r) => setTimeout(r, 200))
      expect(H.late, 'NON-VACUITY: the chart had more to render').toBe('AAPL')
      expect(H.charts - was[1]).toBeGreaterThan(0)
    } finally { globalThis.IS_REACT_ACT_ENVIRONMENT = true }
  })
})
