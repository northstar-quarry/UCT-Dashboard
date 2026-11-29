/* ⭐ (AUDIT of #2947, date-carrying switch) THE AGENT'S DATE JUMP AND ITS UNDO GIVE THE MEMBER'S DATE BACK.
 *
 * The date box anchors a chart widget at a date (ChartWidget `viewDate`) and every next ticker opens there. The Agent's
 * chart.goToDate goes through the pane's goToDate (ChartWidget adapter -> paneRef.goToDate), and StockChart reports a date
 * jump as the member moving the view (memberMoved: true, pinned in StockChart.timeRangeSync.test.jsx "a date jump is the
 * member"), so while a date is set the Agent's jump MOVES the widget's in-memory anchor (dateNav.fromView). The acceptance:
 * anchored at a past date -> the Agent's goToDate -> Undo -> a ticker change opens at the ORIGINAL anchor.
 *
 * The REAL ChartWidget (its adapter, its date box, its anchor), the REAL Agent panel / runtime / Undo and the REAL host chart
 * source (agent/host.js buildChartSource over the widget's own chartApiById registration). Only the canvas chart is a
 * stand-in that keeps StockChart's contract: it frames an anchored chart with the anchor day's bar at the right edge, a
 * goToDate puts the bar on or before the date at the right edge, and the range change it fires says memberMoved: true.
 *   G1 anchored at 1/3/2006 -> "go to 2010-03-15" (the Agent) -> undo -> the next ticker opens at 2006-01-03, same span
 *   G2 CONTROL: with no Agent jump, the next ticker opens at the anchor (the date box's own carry)
 *   G3 the jump alone (no Undo) does move the anchor: the next ticker opens at the Agent's date (why Undo must restore it)
 */
import { render, act, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { useMemo, useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { vi, beforeEach, afterEach, test, expect } from 'vitest'

const DAY = 86_400_000
const LAST_MS = Date.UTC(2026, 10, 27)
const FIRST_MS = Date.UTC(1999, 0, 4)
const charts = vi.hoisted(() => ({ props: {}, jumps: [] }))
vi.mock('../components/StockChart', async () => {
  const { useEffect, useRef } = await import('react')
  return {
    default: (props) => {
      const { sym, onDateNavApi, anchorDate, anchorWidth } = props
      ;(charts.props[sym] = charts.props[sym] || []).push(props)
      const latest = useRef(props)
      latest.current = props
      // the view: an anchored chart shows the anchor day's bar at its right edge (D bars at UTC midnight), a jump the bar on
      // or before its date; a new anchor re-frames there
      const view = useRef({ anchor: null, rightMs: LAST_MS })
      const anchorKey = anchorWidth ? `${anchorDate}|${anchorWidth}` : null
      if (view.current.anchor !== anchorKey) view.current = { anchor: anchorKey, rightMs: anchorKey ? Date.parse(`${anchorDate}T00:00:00Z`) : LAST_MS }
      useEffect(() => {
        if (typeof onDateNavApi !== 'function') return undefined
        const meta = () => {
          const p = latest.current
          const width = p.anchorWidth || 165
          return { rightMs: view.current.rightMs, lastMs: LAST_MS, firstMs: FIRST_MS, fullyLoaded: true, loading: false,
            frame: { fromRight: 4700, toRight: 4700 - width, locked: false }, activeRange: null, priceAuto: true, replay: { mode: false },
            ...(p.anchorWidth ? { anchor: { date: p.anchorDate, width: p.anchorWidth } } : {}) }
        }
        const goToDate = (ms) => {
          charts.jumps.push(ms)
          view.current = { ...view.current, rightMs: Math.min(Math.floor(ms / DAY) * DAY, LAST_MS) }
          // StockChart: a date jump is the member moving the view
          latest.current.onTimeRangeChange?.({ from: 1, to: 2 }, { memberMoved: true })
        }
        onDateNavApi({ getDateMeta: meta, restoreView: () => {}, stepBar: () => {}, goToDate, goToYear: () => {} })
        return () => onDateNavApi(null)
      }, [onDateNavApi])
      return <span data-testid="chart-sym">{sym}</span>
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
vi.mock('../hooks/usePreferences', async (importOriginal) => ({ ...(await importOriginal()), default: () => ({ prefs: {}, setPref: () => {}, loading: false }) }))
vi.mock('../hooks/useThemeIndexBars', () => ({ default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }) }))
vi.mock('../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))
vi.mock('../components/chart/useDateWindowWarm', () => ({ useDateWindowWarm: () => {} }))
vi.mock('../utils/barsMemCache', () => ({ memPeek: () => null, memHas: () => false, memPut: () => {} }))
vi.mock('../utils/barsIDB', () => ({ idbGet: vi.fn(async () => undefined) }))
vi.mock('../utils/prefetchBars', () => ({
  prefetchBarsToIDB: () => {}, prepareForDisplay: async () => new Promise(() => {}), prepareDailyForDisplay: async () => 'current', prefetchReplayTimeframes: () => {},
}))
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))

const { registerBuiltins } = await import('./builtins')
const { setupPanel, ONE } = await import('./testing/panelHarness')
const { buildChartSource } = await import('./host')
const { WorkspaceContext } = await import('../pages/charts/WorkspaceContext')
const { default: ChartWidget } = await import('../pages/charts/widgets/ChartWidget')
const { createGroupSymsStore } = await import('../pages/charts/groupSymsStore')
const dbm = await import('../components/chart/doubleBuffer')
registerBuiltins()

const chartApiById = { current: new Map() }
let store = null
function Board() {
  const [s] = useState(() => createGroupSymsStore({ A: 'NVDA', B: null, C: null, D: null }))
  store = s
  const [opts, setOpts] = useState({ tf: 'D' })
  const value = useMemo(() => ({
    groupSyms: s.get(), groupSymsStore: s, setGroupSym: (c, sym) => s.set((p) => ({ ...p, [c]: sym })),
    chartsTheme: 'default', crosshairBus: { emit: () => {}, subscribe: () => () => {} }, aiSearchBus: { subscribe: () => () => {}, request: () => false },
    activeChartRef: { current: null }, chartApiById, replayCutoff: null,
  }), [s])
  return (
    <MemoryRouter>
      <WorkspaceContext.Provider value={value}>
        <ChartWidget color="A" chartId="c" opts={opts} onOptsChange={setOpts} />
      </WorkspaceContext.Provider>
    </MemoryRouter>
  )
}

let p
beforeEach(() => {
  charts.props = {}
  charts.jumps = []
  chartApiById.current = new Map()
  dbm.__setDoubleBufferForTests(false)   // one pane: the double buffer's hidden row is ChartWidget.doubleBuffer's suite
  p = setupPanel()
})
afterEach(() => { cleanup(); dbm.__setDoubleBufferForTests(null); vi.restoreAllMocks() })

const lastProps = (sym) => { const l = charts.props[sym] || []; return l[l.length - 1] }
const rest = () => act(async () => { await new Promise(r => setTimeout(r, 400)) })   // past the widget's MEMBER_VIEW_REST_MS
async function anchorAt(text) {
  const f = document.querySelector('input[placeholder="M/D/YYYY"]')
  expect(f, 'the date box').toBeTruthy()
  act(() => { f.focus() })
  fireEvent.change(f, { target: { value: text } })
  fireEvent.keyDown(f, { key: 'Enter' })
  await rest()
}
/** the real widget on the board, the panel's host reading it through the real chart source (as ChartsWorkspace builds it) */
async function setup() {
  render(<Board />)
  await waitFor(() => expect(chartApiById.current.size).toBe(1))
  const { say, h } = p.mount(...ONE('NVDA'))
  const widgets = [{ id: 'c', type: 'chart', x: 0, y: 0, w: 24, h: 20, color: 'A', opts: { tf: 'D' } }]
  const real = buildChartSource({ chartApiById, getWidgets: () => widgets })
  h.charts = { ...real, list: () => real.list().map(s => ({ ...s, label: `Chart (${s.symbol})` })), canManageIndicators: () => true, canCreateIndicator: () => true, previewHost: () => null, selected: () => null }
  await anchorAt('01032006')
  const anchor = { date: lastProps('NVDA').anchorDate, width: lastProps('NVDA').anchorWidth }
  expect(anchor.date).toBe('2006-01-03')
  expect(anchor.width).toBe(165)
  return { say, anchor }
}
const jump = (date) => p.st.envelopes.push(p.env('apply', [{ action: 'chart.goToDate', target: 'c', args: { date } }]))
async function nextTicker(sym) {
  act(() => { store.set((s) => ({ ...s, A: sym })) })
  await rest()
  await waitFor(() => expect(lastProps(sym)).toBeTruthy())
  return { date: lastProps(sym).anchorDate ?? null, width: lastProps(sym).anchorWidth ?? null }
}

test('G1 anchored at 1/3/2006 -> the Agent\'s goToDate -> undo -> the next ticker opens at the ORIGINAL anchor and span', async () => {
  const { say, anchor } = await setup()
  jump('2010-03-15')
  const out = await say('go to march 15 2010')
  expect(out).toMatch(/Moved the view to 2010-03-15/)
  expect(charts.jumps).toEqual([Date.UTC(2010, 2, 15)])
  await rest()
  const undone = await say('undo')
  expect(undone).not.toMatch(/couldn.t|can.t be undone|nothing to undo/i)
  expect(charts.jumps).toEqual([Date.UTC(2010, 2, 15), Date.UTC(2006, 0, 3)])   // Undo scrolled back to where the right edge was
  await rest()
  expect(await nextTicker('AMD')).toEqual(anchor)
}, 40000)

test('G2 CONTROL: no Agent jump, the next ticker opens at the anchor', async () => {
  const { anchor } = await setup()
  expect(await nextTicker('AMD')).toEqual(anchor)
}, 40000)

test('G3 the Agent\'s jump alone moves the anchor (the next ticker opens at the Agent\'s date): Undo is what gives it back', async () => {
  const { say, anchor } = await setup()
  jump('2010-03-15')
  await say('go to march 15 2010')
  await rest()
  expect(await nextTicker('AMD')).toEqual({ date: '2010-03-15', width: anchor.width })
}, 40000)
