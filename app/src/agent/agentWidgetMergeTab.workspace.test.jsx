/* ⭐ widget.mergeAsTab (owner 2026-11-30, "Float merge: YES … Preserve Undo") and widget.addTab, against the REAL
 * ChartsWorkspace: its applyBoard writer, its mergeWidgetIntoTab seam, its autosave; the REAL Agent panel, host and runtime.
 * Only the canvas chart and a few heavy widgets are stand-ins (the same mocks as agentBoardKeepAliveWrite.test.jsx). The model
 * is scripted: it answers with the op once the request carries it, and asks for the op's group otherwise (the reroute).
 *   W1 merge a widget into another's tabs, then Undo: the saved board is the board before, KEY FOR KEY — no wtabs / activeWtab /
 *      wtabOrder / mainTabName left behind as null (ChartsWorkspace applyBoard drops a null tab key: AUDIT-2 G1)
 *   W2 the same for widget.addTab then Undo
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


const BOARD = { widgets: [
  { id: 'c-left', type: 'chart', color: 'A', x: 0, y: 0, w: 12, h: 20, opts: { tf: 'D' } },
  { id: 'ai1', type: 'aisearch', color: 'A', x: 12, y: 0, w: 12, h: 10, opts: {} },
  { id: 'ai2', type: 'aisearch', color: 'B', x: 12, y: 10, w: 12, h: 10, opts: { note: 'kept' } },
], cols: 24 }
const MAIN = { id: 1, name: 'Desk One', scope: 'user', groups: null, layout: BOARD }
vi.mock('../hooks/useChartLayouts', () => ({
  default: () => ({ global: [], mine: [MAIN], isLoading: false, saveLayout: async () => ({}), deleteLayout: async () => {}, refresh: () => {} }),
}))

import ChartsWorkspace, { parseLayout, serializeLayout } from '../pages/charts/ChartsWorkspace'
import { AGENT_FLAG_KEY, AGENT_OPEN_KEY } from './agentFlag'
import * as dbm from '../components/chart/doubleBuffer'
import { groupOfAction } from './routing'
import { WIDGET_TAB_TYPES } from '../pages/charts/widgetTabs'

let plan
beforeEach(() => {
  plan = null
  try { localStorage.clear() } catch { /* jsdom's own storage, this file only */ }
  localStorage.setItem(AGENT_FLAG_KEY, '1')
  localStorage.setItem(AGENT_OPEN_KEY, '1')
  dbm.__setDoubleBufferForTests(false)
  globalThis.fetch = vi.fn(async (url, init) => {
    const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
    if (String(url).startsWith('/api/agent/turn')) {
      const body = JSON.parse(init.body)
      const env = (disposition, ops) => ({ disposition, reply: '', question: null, ops, unsupported_category: null })
      const have = new Set((body.capabilities || []).map(c => c.name))
      const ref = (body.context?.board || [])[0]?.ref || 'board'
      if (plan && have.has(plan.action)) return json({ conversationId: 'ac_1', envelope: env('apply', [{ action: plan.action, target: ref, args: plan.args }]), usage: {} })
      if (plan && !body.reroute) return json({ conversationId: 'ac_1', envelope: { ...env('answer', []), need_groups: [groupOfAction(plan.action)] }, usage: {} })
      return json({ conversationId: 'ac_1', envelope: env('answer', []), usage: {} })
    }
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

function mount() {
  prefStore.set({
    charts_workspace_layout: JSON.stringify(MAIN.layout),
    charts_workspace_groups: JSON.stringify({ A: 'NVDA', B: 'AMD' }),
    charts_active_template: JSON.stringify({ id: MAIN.id, name: MAIN.name, scope: MAIN.scope }),
  })
  return render(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
}
const savedBoard = () => JSON.parse(prefStore.get().charts_workspace_layout || 'null')
// every widget, key for key (its own key order included), whatever its place in the array
const keyForKey = (ws) => [...ws].sort((a, b) => (a.id < b.id ? -1 : 1)).map(w => JSON.stringify(w))
const BEFORE = keyForKey(JSON.parse(serializeLayout(parseLayout(JSON.stringify(BOARD)))).widgets)
const TAB_KEYS = ['wtabs', 'activeWtab', 'wtabOrder', 'mainTabName']
async function say(text) {
  const box = await screen.findByLabelText('Message UCT Agent', {}, { timeout: 15000 })
  fireEvent.change(box, { target: { value: text } })
  await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
}
async function changeThenUndo(text, changed) {
  mount()
  await screen.findByLabelText('Message UCT Agent', {}, { timeout: 15000 })
  await say(text)
  await waitFor(() => expect(changed(savedBoard())).toBe(true), { timeout: 15000 })
  plan = null
  await say('undo')
  await waitFor(() => expect(keyForKey(savedBoard().widgets)).toEqual(BEFORE), { timeout: 15000 })
  for (const w of savedBoard().widgets) for (const k of TAB_KEYS) expect(k in w, `${w.id}.${k}`).toBe(false)
}

test('(setup) the stand-in widget can be a tab, and the parsed board is the one written', () => {
  expect(WIDGET_TAB_TYPES).toContain('aisearch')
  expect(BEFORE).toHaveLength(3)
})

test('W1 merge ai2 into ai1 as a tab, then Undo: the saved board is the board before, key for key (no null tab keys)', async () => {
  plan = { action: 'widget.mergeAsTab', args: { widget: 'ai2', into: 'ai1' } }
  await changeThenUndo('merge the lower AI search widget into the upper one as a tab', (b) => !b.widgets.some(w => w.id === 'ai2') && (b.widgets.find(w => w.id === 'ai1')?.wtabs || []).length === 1)
}, 60000)

test('W2 widget.addTab on ai1, then Undo: the saved board is the board before, key for key (no null tab keys)', async () => {
  plan = { action: 'widget.addTab', args: { widget: 'ai1', type: 'aisearch' } }
  await changeThenUndo('add an AI search tab to the upper AI search widget', (b) => (b.widgets.find(w => w.id === 'ai1')?.wtabs || []).length === 1)
}, 60000)
