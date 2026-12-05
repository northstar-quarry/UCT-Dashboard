/* AUDIT-2 L1 (licensing, 12-01): a chart the Agent opened from a model-isolated STUDY stays out of the model's context on
 * ANOTHER DEVICE — through the REAL save / load path.
 *
 * Device A: the REAL ChartsWorkspace (its autosave: serializeLayout → usePreferences' POST /api/auth/preferences), the REAL
 * Agent panel / runtime / host (buildWorkspaceHost over the real ChartWidget adapters), the REAL usePreferences module. Only
 * the network is a stand-in, at the fetch layer: a preferences server that stores what is POSTed and answers it on GET.
 * The Agent runs a (synthetic) study and opens charts at its dates.
 * Device B: every in-memory trace gone (provenance, ledger, kept results, the preferences module's state, a NEW SWR cache);
 * the REAL ChartsWorkspace loads the board from that server (GET → parseLayout). The Agent's next model request carries
 * no study symbol and no study date; the non-study chart's symbol does (the control).
 *   D1 the round trip as saved (flag on the widget + the ledger)
 *   D2 FAIL CLOSED: the server copy LOST the widgets' flags (a writer that kept the ledger only) — still redacted
 *   D3 the ledger stamp: the server copy holds a flagged widget for every chart the study made
 */
import { render, screen, act, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { vi, test, expect, beforeEach, afterEach } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'

const DAY = 86_400_000
const LAST_MS = Date.UTC(2026, 10, 27)
vi.mock('../components/StockChart', async () => {
  const { useEffect, useRef } = await import('react')
  return {
    default: (props) => {
      const { sym, tf, onDateNavApi } = props
      const view = useRef({ rightMs: LAST_MS })
      useEffect(() => {
        if (typeof onDateNavApi !== 'function') return undefined
        const meta = () => ({ rightMs: view.current.rightMs, lastMs: LAST_MS, firstMs: Date.UTC(1995, 0, 3), fullyLoaded: true, loading: false,
          frame: { fromRight: 160, toRight: -5, locked: false }, activeRange: null, priceAuto: true, replay: { on: false } })
        onDateNavApi({ getDateMeta: meta, restoreView: () => {}, stepBar: () => {}, goToDate: (ms) => { view.current = { rightMs: Math.floor(ms / DAY) * DAY } }, goToYear: () => {} })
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
vi.mock('../hooks/useMediaQuery', () => ({ default: () => false }))
vi.mock('../context/AuthContext', async () => {
  const { createContext } = await import('react')
  const value = { user: { id: 1, role: 'admin', plan: 'pro' }, addressSpaceEnabled: false }
  return { AuthContext: createContext(value), useAuth: () => value }
})
vi.mock('../hooks/useChartLayouts', () => ({ default: () => ({ global: [], mine: [], isLoading: false, saveLayout: async () => ({}), deleteLayout: async () => {}, refresh: () => {} }) }))

import ChartsWorkspace from '../pages/charts/ChartsWorkspace'
import { resetPreferencesState } from '../hooks/usePreferences'
import { AGENT_FLAG_KEY, AGENT_OPEN_KEY } from './agentFlag'
import * as dbm from '../components/chart/doubleBuffer'
import { _resetAgentConfig } from './agentClient'
import { _unregisterStudyForTest } from './capabilities/study'
import { _clearStudyResultsForTest } from './capabilities/studyResults'
import { _resetStudyProvenanceForTest } from './studyProvenance'
import { _resetStudyLedgerForTest } from './studyLedger'

// study.openCharts: research-to-execution's OWN server gate (study.js EXEC_KIND, default off), armed here with the study kinds
const KINDS = ['catalog.describe', 'study.run', 'instrument.resolve', 'study.openCharts']
const CFG = { stream: false, data: true, data_kinds: KINDS, planner: 'v1', study: true }
const iso = (o) => ({ ...o, isolated: true })
const DROPS = ['2004-05-10', '2006-06-13']
const STUDY_VALUES = /ZQX|2004-05-10|2006-06-13|1084147200|1150156800/

// the preferences SERVER (what POST stores, GET answers), the Agent's scripted model, and the study's synthetic answer
let server, envelopes, turns
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
beforeEach(() => {
  server = { prefs: {
    charts_workspace_layout: JSON.stringify({ widgets: [{ id: 'c1', type: 'chart', color: 'N', x: 0, y: 0, w: 12, h: 20, opts: { tf: 'D' } }], cols: 24, version: 1 }),
    charts_workspace_groups: JSON.stringify({ 'N:c1': 'ZQZ' }),
  } }
  envelopes = []; turns = []
  try { localStorage.clear() } catch { /* */ }
  localStorage.setItem(AGENT_FLAG_KEY, '1')
  localStorage.setItem(AGENT_OPEN_KEY, '1')
  dbm.__setDoubleBufferForTests(false)
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const u = String(url)
    const body = init.body ? JSON.parse(init.body) : null
    if (u === '/api/auth/preferences') {
      if ((init.method || 'GET') === 'POST') { server.prefs = { ...server.prefs, [body.key]: body.value }; return json({ ok: true }) }
      return json(server.prefs)
    }
    if (u === '/api/agent/config') return json(CFG)
    if (u.startsWith('/api/agent/turn')) {
      turns.push(init.body)
      const next = envelopes.shift() || (() => ({ disposition: 'answer', reply: 'ok', ops: [] }))
      return json({ conversationId: 'c1', envelope: { question: null, unsupported_category: null, reply: '', ...next(body) }, usage: {} })
    }
    if (u.startsWith('/api/agent/record')) return json({ conversationId: 'c1' })
    if (u === '/api/agent/data' && body?.kind === 'study.run') {
      return json({ contract: 'MD-1.0', kind: body.kind, status: 'ok', notes: [], isolated: true,
        data: iso({ nodes: [iso({ id: 'drops', status: 'ok', handle: iso({ type: 'table', ref: 'rs:t1:drops' }) })],
          answer: iso({ header: 'Synthetic study (fixture).', text: 'Study drops: 2 rows.', notes: [],
            tables: [iso({ columns: [{ key: 'date' }, { key: 'chg' }], rows: DROPS.map(date => iso({ date, chg: 'x' })), model: 'none', lineage: ['massive/bars'] })] }) }) })
    }
    if (u.startsWith('/api/watchlists')) return json([])
    return json({ conversations: [] })
  })
})
afterEach(() => {
  cleanup()
  dbm.__setDoubleBufferForTests(null)
  _unregisterStudyForTest(); _clearStudyResultsForTest(); _resetStudyProvenanceForTest(); _resetStudyLedgerForTest(); _resetAgentConfig()
  localStorage.clear()
  delete globalThis.fetch
})

/** One DEVICE: a fresh preferences module state and a fresh SWR cache, the real workspace on top. `close()` unmounts the
 *  workspace FIRST (its unmount flushes the last save through the cache) and only then the cache. */
function device() {
  resetPreferencesState()
  const cache = new Map()
  const Device = ({ on }) => <SWRConfig value={{ provider: () => cache }}>{on ? <MemoryRouter><ChartsWorkspace /></MemoryRouter> : null}</SWRConfig>
  const r = render(<Device on />)
  return { close: async () => { r.rerender(<Device on={false} />); await act(async () => { await new Promise(res => setTimeout(res, 50)) }); cleanup() } }
}
async function say(text) {
  const box = await screen.findByLabelText('Message UCT Agent', {}, { timeout: 15000 })
  await waitFor(() => expect(box.disabled).toBe(false), { timeout: 15000 })
  fireEvent.change(box, { target: { value: text } })
  await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
}
const chartsOnScreen = () => [...document.querySelectorAll('[data-testid="stock-chart"]')].map(n => n.textContent)
const savedBoard = () => JSON.parse(server.prefs.charts_workspace_layout || 'null')

/** Device A: the Agent opens ZQX charts at the study's dates; the board is saved to the server. */
async function deviceA() {
  const d = device()
  await waitFor(() => expect(chartsOnScreen()).toEqual(['ZQZ']), { timeout: 15000 })
  envelopes.push((b) => ({ disposition: 'apply', ops: [
    { action: 'study.run', target: b.context.stockData[0].ref, args: { plan: JSON.stringify({ v: 1, nodes: [{ id: 'drops', op: 'find', in: {}, args: { symbol: 'ZQX' } }], show: { tables: ['$drops'] } }), as: 'drops' } },
    { action: 'study.openCharts', target: b.context.workspace[0].ref, args: { rows: { from: 'drops', top: 2 }, symbol: null, timeframe: null } },
  ] }))
  await say('find the last times it fell hard and open charts at those dates')
  await screen.findByTestId('agent-proposal', {}, { timeout: 15000 })
  await say('do it')
  await waitFor(() => expect(chartsOnScreen().filter(s => s === 'ZQX')).toHaveLength(2), { timeout: 15000 })
  await screen.findByTestId('agent-receipt', {}, { timeout: 15000 })
  // the SERVER copy (what another device loads) holds the two study charts, flagged
  await waitFor(() => expect((savedBoard()?.widgets || []).filter(w => w.opts?.studyTag?.symbol === 'ZQX')).toHaveLength(2), { timeout: 15000 })
  await d.close()
  // nothing of device A's memory survives
  _clearStudyResultsForTest(); _resetStudyProvenanceForTest(); _resetStudyLedgerForTest(); _unregisterStudyForTest(); _resetAgentConfig()
}
/** Device B: the board from the server; the next model request. */
async function deviceB() {
  device()
  await waitFor(() => expect(chartsOnScreen().sort()).toEqual(['ZQX', 'ZQX', 'ZQZ']), { timeout: 15000 })
  const n = turns.length
  await say('what is on my board')
  await waitFor(() => expect(turns.length).toBeGreaterThan(n), { timeout: 15000 })
  return turns.slice(n).join('\n')
}

test('D1 another device, the board as saved: no study symbol or date reaches the model; the non-study chart does', async () => {
  await deviceA()
  expect(Object.keys(savedBoard().studyCharts || {})).toHaveLength(2)
  const sent = await deviceB()
  expect(sent).not.toMatch(STUDY_VALUES)
  expect(sent).toContain('"ZQZ"')
  expect(sent).toContain('(from a study result)')
}, 90000)

test('D2 FAIL CLOSED: the server copy lost the widgets\' flags (ledger kept) — another device still keeps them out', async () => {
  await deviceA()
  const b = savedBoard()
  server.prefs.charts_workspace_layout = JSON.stringify({ ...b, widgets: b.widgets.map(w => { const { studyTag: _x, ...opts } = w.opts || {}; return { ...w, opts } }) })
  expect(savedBoard().widgets.some(w => w.opts?.studyTag)).toBe(false)
  const sent = await deviceB()
  expect(sent).not.toMatch(STUDY_VALUES)
  expect(sent).toContain('"ZQZ"')
}, 90000)

test('D3 the ledger alone lost (flags kept) — another device still keeps them out', async () => {
  await deviceA()
  const b = savedBoard()
  delete b.studyCharts
  server.prefs.charts_workspace_layout = JSON.stringify(b)
  const sent = await deviceB()
  expect(sent).not.toMatch(STUDY_VALUES)
  expect(sent).toContain('"ZQZ"')
}, 90000)
