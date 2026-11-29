/* ⭐ (AUDIT of #2881, board keep-alive) AN AGENT WRITE LANDS ON THE BOARD IN FRONT, NEVER ON A KEPT ONE.
 *
 * The keep-alive keeps the board a member leaves mounted, hidden, and a switch back SHOWS it. Two boards saved from one
 * another share widget ids, and the Agent's write map (the workspace's chartApiById, keyed by widget id) is filled by each
 * ChartWidget's own registration effect, so with a same-id chart on both boards which adapter the map holds depended on the
 * order the two boards' effects ran in. This suite drives the REAL ChartsWorkspace, the REAL WidgetHost and ChartWidget (its
 * own adapter and its own registration), the REAL Agent panel, host and runtime; only the canvas chart (StockChart) is a
 * stand-in that shows the timeframe it is given. The two boards hold the SAME widget ids at DIFFERENT timeframes (Desk One
 * daily, Alt Board hourly), so which board a write reached is read off the screen.
 *   B1 layer mode ('2', production's default): Desk One -> Alt Board -> Desk One; "switch the left chart to weekly" changes
 *      the left chart IN FRONT (Desk One's), the kept Alt Board's charts are untouched, and the saved board is Desk One's
 *   B2 the same in the <Activity> mode ('1')
 *   B3 the same after a second round trip (Alt Board shown again from kept, then Desk One again)
 *   B4 CONTROL, keep-alive OFF ('0'): the same switches and the same write, the same outcome (nothing is kept)
 */
import { render, screen, act, fireEvent, waitFor, cleanup, within } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { vi, test, expect, beforeEach, afterEach } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

// the canvas chart: shows the symbol and timeframe it is given, and publishes a date-nav API (a frame at the right edge)
vi.mock('../components/StockChart', async () => {
  const { useEffect } = await import('react')
  return {
    default: (props) => {
      const { sym, tf, onDateNavApi } = props
      useEffect(() => {
        if (typeof onDateNavApi !== 'function') return undefined
        const m = { frame: { fromRight: 160, toRight: -5, locked: false }, activeRange: null, priceAuto: true, replay: { on: false } }
        onDateNavApi({ getDateMeta: () => m, restoreView: () => {}, stepBar: () => {}, goToDate: () => {}, goToYear: () => {} })
        return () => onDateNavApi(null)
      }, [onDateNavApi])
      return <span data-testid="stock-chart" data-tf={tf}>{sym}</span>
    },
  }
})
vi.mock('../components/chart/SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return { default: forwardRef((p, ref) => { useImperativeHandle(ref, () => ({ openWith: () => {} })); return <span>search</span> }) }
})
vi.mock('../components/community/ShareToFloor', () => ({ default: () => null }))
vi.mock('../components/chart/ChartSettingsModal', () => ({ default: () => null }))
vi.mock('../pages/charts/widgets/ChartMarketClock', () => ({ default: () => null }))
vi.mock('../pages/charts/widgets/ChartDayGain', () => ({ default: () => null }))
vi.mock('../pages/charts/widgets/AiSearchWidget', () => ({ default: () => null }))
vi.mock('../pages/charts/widgets/TimeframeMenu', () => ({ default: () => null }))
vi.mock('../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../hooks/useWatchlistAlerts', () => ({ default: () => ({ alerts: [], createAlert: () => {}, deleteAlert: () => {} }) }))
vi.mock('../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
vi.mock('../hooks/useThemeIndexBars', () => ({ default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }) }))
vi.mock('../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))
vi.mock('../components/chart/useDateWindowWarm', () => ({ useDateWindowWarm: () => {} }))
vi.mock('../utils/barsMemCache', () => ({ memPeek: () => null, memHas: () => false, memPut: () => {} }))
vi.mock('../utils/barsIDB', () => ({ idbGet: vi.fn(async () => undefined) }))
vi.mock('../utils/prefetchBars', () => ({
  prefetchBarsToIDB: () => {}, prepareForDisplay: async () => new Promise(() => {}), prepareDailyForDisplay: async () => 'current', prefetchReplayTimeframes: () => {},
}))
vi.mock('../pages/charts/mobile/MobileChartsApp', () => ({ default: () => <div data-testid="mobile-charts-app">MOBILE</div> }))
vi.mock('../pages/charts/grid/MultiChartGrid', () => ({ default: () => <div data-testid="multichart-grid">GRID</div> }))
vi.mock('../pages/charts/grid/MultiChartMenu', () => ({ default: () => <div data-testid="multichart-menu">MC MENU</div> }))
vi.mock('react-grid-layout', () => ({
  Responsive: ({ children }) => <div className="react-grid-layout" data-testid="rgl-responsive">{children}</div>,
  WidthProvider: (C) => C,
}))
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))

const prefStore = (() => {
  let prefs = {}
  const subs = new Set()
  return {
    get: () => prefs,
    set: (p) => { prefs = p; subs.forEach(f => f()) },
    write: (k, v) => { prefs = { ...prefs, [k]: v }; subs.forEach(f => f()) },
    subscribe: (f) => { subs.add(f); return () => subs.delete(f) },
  }
})()
const setPref = vi.fn((k, v) => { prefStore.write(k, v); return Promise.resolve(true) })
vi.mock('../hooks/usePreferences', () => ({
  default: function usePreferences() { return { prefs: useSyncExternalStore(prefStore.subscribe, prefStore.get), setPref, loading: false } },
  parsePref: (raw, fallback) => {
    if (raw == null) return fallback
    if (typeof raw !== 'string') return raw
    try { return JSON.parse(raw) } catch { return fallback }
  },
}))
vi.mock('../hooks/useMediaQuery', () => ({ default: () => false }))
vi.mock('../context/AuthContext', async () => {
  const { createContext } = await import('react')
  const value = { user: { id: 1, role: 'admin', plan: 'pro' }, addressSpaceEnabled: false }
  return { AuthContext: createContext(value), useAuth: () => value }
})

// the SAME widget ids on both boards (a board saved from another), at different timeframes
const board = (tf) => ({ widgets: [
  { id: 'c-left', type: 'chart', color: 'A', x: 0, y: 0, w: 12, h: 20, opts: { tf } },
  { id: 'c-right', type: 'chart', color: 'B', x: 12, y: 0, w: 12, h: 20, opts: { tf } },
], cols: 24 })
const MAIN = { id: 1, name: 'Desk One', scope: 'user', groups: null, layout: board('D') }
const ALT = { id: 2, name: 'Alt Board', scope: 'user', groups: null, layout: board('60') }
vi.mock('../hooks/useChartLayouts', () => ({
  default: () => ({ global: [], mine: [MAIN, ALT], isLoading: false, saveLayout: async () => ({}), deleteLayout: async () => {}, refresh: () => {} }),
}))

import ChartsWorkspace from '../pages/charts/ChartsWorkspace'
import { AGENT_FLAG_KEY, AGENT_OPEN_KEY } from './agentFlag'
import * as dbm from '../components/chart/doubleBuffer'
import { BOARD_KEEPALIVE_KEY } from '../pages/charts/boardKeepAlive'

let turns
beforeEach(() => {
  turns = []
  try { localStorage.clear() } catch { /* jsdom's own storage, this file only */ }
  localStorage.setItem(AGENT_FLAG_KEY, '1')
  localStorage.setItem(AGENT_OPEN_KEY, '1')
  // one pane per chart widget: the double buffer's hidden row panes are another suite's (ChartWidget.doubleBuffer)
  dbm.__setDoubleBufferForTests(false)
  globalThis.fetch = vi.fn(async (url, init) => {
    const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
    if (String(url).startsWith('/api/agent/turn')) { turns.push(JSON.parse(init.body)); return json({ conversationId: 'ac_1', envelope: { disposition: 'answer', reply: 'no', ops: [] }, usage: {} }) }
    if (String(url).startsWith('/api/agent/record')) return json({ conversationId: 'ac_1' })
    if (String(url).startsWith('/api/watchlists')) return json([])
    if (String(url).startsWith('/api/auth/preferences')) return new Response('', { status: 503 })
    return json({ conversations: [] })
  })
})
afterEach(() => {
  cleanup()
  dbm.__setDoubleBufferForTests(null)
  localStorage.clear()
  delete globalThis.fetch
})

function mount(mode) {
  localStorage.setItem(BOARD_KEEPALIVE_KEY, mode)
  prefStore.set({
    charts_workspace_layout: JSON.stringify(MAIN.layout),
    charts_workspace_groups: JSON.stringify({ A: 'NVDA', B: 'AMD' }),
    charts_active_template: JSON.stringify({ id: MAIN.id, name: MAIN.name, scope: MAIN.scope }),
  })
  return render(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
}
// the board in front; with the keep-alive off there is one board and no slot mark
const front = () => document.querySelector('[data-board-current]') || document.body
const cellTf = (root, id) => root.querySelector(`[data-widget-id="${id}"] [data-testid="stock-chart"]`)?.getAttribute('data-tf') ?? null
const frontTfs = () => ['c-left', 'c-right'].map(id => cellTf(front(), id))
// every chart that is NOT on the board in front (a kept board's: its cells carry no data-widget-id)
const keptTfs = () => [...document.querySelectorAll('[data-testid="stock-chart"]')].filter(n => !front().contains(n) || !n.closest('[data-widget-id]')).map(n => n.getAttribute('data-tf'))
const dockButton = (name) => [...document.querySelectorAll('[role="toolbar"][aria-label="Saved layouts"] button')].find(b => b.textContent.trim() === name) || null
const activeId = () => JSON.parse(prefStore.get().charts_active_template || 'null')?.id ?? null
const savedBoard = () => JSON.parse(prefStore.get().charts_workspace_layout || 'null')
async function go(name, id) {
  await act(async () => { dockButton(name).click() })
  await waitFor(() => expect(activeId()).toBe(id))
  await waitFor(() => expect(frontTfs()).toEqual(id === MAIN.id ? ['D', 'D'] : ['60', '60']), { timeout: 10000 })
  await act(async () => { await new Promise(r => setTimeout(r, 50)) })
}
async function say(text) {
  const box = await screen.findByLabelText('Message UCT Agent', {}, { timeout: 15000 })
  fireEvent.change(box, { target: { value: text } })
  await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
}

async function leaveAndReturn(mode, { rounds = 1 } = {}) {
  mount(mode)
  await waitFor(() => expect(frontTfs()).toEqual(['D', 'D']), { timeout: 15000 })
  for (let i = 0; i < rounds; i++) {
    await go('Alt Board', ALT.id)
    await go('Desk One', MAIN.id)
  }
}
async function writeLandsInFront({ kept }) {
  await say('switch the left chart to weekly')
  await waitFor(() => expect(frontTfs()).toEqual(['W', 'D']), { timeout: 15000 })
  expect(await screen.findByText(/Switched timeframe to Weekly/, {}, { timeout: 15000 })).toBeTruthy()
  // the kept board is untouched: its two charts still hourly (none at all with the keep-alive off)
  expect(keptTfs()).toEqual(kept ? ['60', '60'] : [])
  // the saved board is Desk One's with the left chart weekly, never Alt Board's
  expect(savedBoard().widgets.map(w => [w.id, w.opts?.tf])).toEqual([['c-left', 'W'], ['c-right', 'D']])
  expect(activeId()).toBe(MAIN.id)
  expect(turns).toHaveLength(0)
}

test('B1 layer mode: leave Desk One and return; the Agent\'s write lands on Desk One\'s left chart in front, never the kept board', async () => {
  await leaveAndReturn('2')
  expect(keptTfs()).toEqual(['60', '60'])            // Alt Board is kept, hidden
  await writeLandsInFront({ kept: true })
}, 60000)

test('B2 <Activity> mode: the same', async () => {
  await leaveAndReturn('1')
  expect(keptTfs()).toEqual(['60', '60'])
  await writeLandsInFront({ kept: true })
}, 60000)

test('B3 layer mode, two round trips (each board shown again from kept): the write still lands in front', async () => {
  await leaveAndReturn('2', { rounds: 2 })
  await writeLandsInFront({ kept: true })
}, 60000)

test('B4 CONTROL keep-alive OFF: the same switches and the same write land the same way (no board is kept)', async () => {
  await leaveAndReturn('0')
  expect(keptTfs()).toEqual([])
  await writeLandsInFront({ kept: false })
}, 60000)
