// ⭐⭐ THE DOUBLE-BUFFERED NEXT ROW AT THE WIDGET (2026-11-27; components/chart/useDoubleBuffer.js). A list-linked chart
// widget on a deciding board keeps a second pane, hidden under the shown one, set to the row ahead.
//   W1 the slot: one FRONT layer (shown, not inert) and, after idle time, a SHADOW layer on the row ahead (inert,
//      aria-hidden, the hidden class); a widget with no board scope keeps its one pane (no slot)
//   W2 THE FLIP and the chrome: a press to the shadow's row shows the SAME DOM layer that already held it (its header,
//      its chart), every identity surface agrees (pane, chart, dock), and neither layer's chart rendered for it
//   W3 STALE REFUSED: the store's bars for the row moved on after the shadow's chart reported: the front pane switches
//   W4 FALLBACK: a press to another row switches the front pane, exactly as before
//   W5 (delta review N1) A BOARD SWITCH'S CLICK COMMITS NOTHING OF THE WIDGET: hiding and showing its board (the
//      workspace does it in its click handler) renders no pane and unmounts no chart in that commit; the shadow goes
//      later, in idle time, and comes back after the show
//   W6 the two layers' charts are mounted once for the widget's life
//   W7 (review of #2932) a typed Enter that flips leaves the focus in the front layer, as a typed switch does
//   W8 (owner, 2026-11-27) change-date mode at a 2006 date (the workspace's replay cutoff): a press to the row ahead flips
//   W9 (owner, 2026-11-27) zoomed out 2014-2026 (a view lock both layers hold, at the frame it gives): a press flips
//   W10 (owner, 2026-11-27) the date box: go to 1/3/2006, arrow through 10 symbols: every chart opens at that date with
//      the same span (both layers carry the anchor), presses flip where the hidden chart is ready; "Latest" clears it
//   W11 Enter on an empty date field clears it; entering replay clears it
//   W13 (review of #2947, H2) at the date the widget asks for the next rows' windows (useDateWindowWarm: its day and tf);
//      at the present, none
//   W12 (the cold-ticker measurement, 2026-11-28: every arrow dropped the date and the zoom; 16 of 16 refused for a view
//      lock) at the date the member zooms and pans the front: the date and the span follow its view, both layers carry
//      them, the next press flips and opens there; a pan or zoom with no date set never sets one
//   W14 (lane C, PR 2.1) no list: the hidden layer's CHART is the front's symbol at the habitual next timeframe, and a
//      press of that timeframe on the widget shows that very layer, its chart not rendered for it
//   W19 (2026-12-11) with the workspace's replay doors: a flip outside a replay renders neither layer's chart (the two layers
//      hold the same controls); while a replay runs only the front chart holds them, and they move with a flip at once;
//      a replay that starts or ends mid-way moves them at once; a chart that is not linked holds them as before; a custom
//      timeframe (2h, 4h) the same
//   W16 (2026-12-11) a board of four linked charts gives each its own hidden layer (the workspace's chart count); without
//      the count, or on a device reporting 4 GB of memory or less, two of them, as before
//   W17 (review of #4747, M1) two kept boards of 4 and 2 charts, switched A, B, A: each holds its own count's hidden charts
//   W18 (review of #4747, M2) a board that grows from 4 charts to 5 gives two back; shrunk to 4 again, it takes them again
//   W20 (2026-12-11) THE DEVICE'S COPY JOINS THE ROW AHEAD WHILE IT IS HIDDEN (bar store: a hidden layer is seen by nobody,
//      persist `_seen`), after the layer drew the row and redrew it once (a gap started): the layer draws the joined copy at
//      the next quiet moment (`promptChange`), and the arrow that follows flips to it, on the store's bars
//   W21 (2026-12-11) a typed ticker named before Enter (the typed lanes: its held copy paints) moves the hidden layer off the
//      row ahead, and Enter on it flips to that very layer
//   W22 (2026-12-14, the flip floor) on the /charts header (the widget chrome), with funds that have a leveraged family:
//      a flip renders NEITHER layer's pane (each layer carries its own symbol's menu rows, ChartWidget `layerActions`) and
//      mounts or unmounts none of their controls; a leverage pick from the front's menu switches the front pane
//   W22b a holdings panel open on the front closes in the commit of the flip that hides it; the Agent's door is the
//      front layer's control, before and after
//   W23 (2026-12-19, THE IMPERATIVE SWAP: useDoubleBuffer setFlipSwap, handoffGroups decideGroupShow `swap`, groupSymsStore
//      createAheadWrites) a board press whose every chart proved a flip SWAPS the layers in the press: no write, no render
//      before the frame; the write after it; React's catch-up never shows the old layer again, even for one DOM write
//      (a render in between included); a second press before the catch-up works from the layers as shown (latest wins, a
//      press back included); a press with no prepared layer writes at once; a widget showing its symbol outside its layers
//      is never swapped; the focus moves; live changes reach the layer shown at once; aria and inert as after a flip
//   W15 (2026-12-09, GO TO A DATE: 50-64 ms of script inside the Enter) the Enter's own commit renders the FRONT chart at the
//      date and not the hidden one; the hidden layer takes the date after the paint, and the next press flips there
//   W24 (2026-12-28, the press profile, design A: FRESHEN, THEN SWAP, behind chart/pressSwitch) a board press to a row whose
//      hidden layer drew it and is only behind the store renders that hidden chart once in the press, no widget and no
//      pane, and swaps; with the switch off, without the swap, from an effect, with nothing waiting or the view apart:
//      today's press; a linked pair freshens all or none (the list is at the tests)
//   W25 (2026-12-29, the toolbar that came back on every second ticker) WHAT THE MEMBER SET IS THE WIDGET'S
//      (components/chart/widgetChoices.js): set on the chart shown, it is on the next ticker's at the first frame, by the
//      React flip and by the swap in the press, for a ticker and a timeframe, and back again; the click that sets it renders
//      the chart shown and no other; a press before the hidden chart has drawn it is refused 'view-choice' and the chart
//      that has it draws the row; a tool in hand never crosses and is put down on the layer a swap hides; a box the member
//      types in keeps the widget on that layer, under its own reason
//   W26 (the orchestrator, 2026-12-29) A MEMBER WITH CHART IQ ON KEEPS EVERY FAST PRESS: the real Chart IQ line and plan card on
//      both layers, the card folded, the card open, the Chart IQ switches open too: a list press by the swap in the press, by
//      the React flip, a typed ticker and a timeframe each swap, and the next chart shows them as the member left them
import { render, screen, act, fireEvent, within } from '@testing-library/react'
import { Profiler, useMemo, useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { flushSync } from 'react-dom'
import { vi, beforeEach, afterEach, test, expect } from 'vitest'
import { WorkspaceContext } from '../WorkspaceContext'

// The cache the handoff consults. Driven per-test so a symbol can be made
// current, hours-stale, or absent.
const memState = new Map()
vi.mock('../../../utils/barsMemCache', () => ({
  memPeek: (sym, tf) => memState.get(`${sym}_${tf}`) ?? null,
  memHas: (sym, tf) => memState.has(`${sym}_${tf}`),
  memPut: () => {},
}))
vi.mock('../../../utils/barsIDB', () => ({ idbGet: vi.fn(async () => undefined) }))
const prefetchMock = vi.fn()
// `prepareForDisplay` resolves with the OUTCOME; tests drive it per case so a
// degraded commit ('nodata'/'error') can be told apart from a successful one.
const prepareMock = vi.fn(async () => new Promise(() => {}))   // pending by default
vi.mock('../../../utils/prefetchBars', () => ({
  prefetchBarsToIDB: (...a) => prefetchMock(...a),
  prepareForDisplay: (...a) => prepareMock(...a),
  prepareDailyForDisplay: async () => 'current',
  prefetchReplayTimeframes: () => {},
}))

// Every identity-bearing child reports the symbol IT was given, so a mixed
// state is directly observable rather than inferred.
// (W24) `feedOf`: each feed callback's chart, by the props it holds now; `widget` / `pane`: renders of ChartWidget and of each
// ChartPane (counted in a hook each calls once a render: useWatchlistAlerts, useThemeIndexBars)
const renders = vi.hoisted(() => ({ bySym: {}, props: {}, storeBars: {}, unmounts: 0, mounts: 0, meta: null, feed: new Set(), feedOf: new Map(), reports: [], joined: new Set(), widget: 0, pane: {}, knobs: {}, iq: null, bar: false }))
// The chart: shows its symbol, and like StockChart REPORTS each committed pass to its layer (chart/layerPaint.js) with the
// bars the store gives its key at that commit, and publishes a date-nav API (a frame at the right edge, default zoom)
vi.mock('../../../components/StockChart', async () => {
  const { useContext, useLayoutEffect, useEffect, useRef, useReducer, useState: useLocal } = await import('react')
  const { LayerPaintContext } = await import('../../../components/chart/layerPaint')
  const { useWidgetChoice, useLayerHand, useLayerOpen } = await import('../../../components/chart/widgetChoices')
  const { default: ChartIqPanel } = await import('../../../components/chart/chartIq/ChartIqPanel')
  const { ChartIqPlanCard } = await import('../../../components/chart/chartIq/ChartIqPlanCard')
  const { BoardVisibilityContext: BVC, forwardWhileCurrent } = await import('../../../components/chart/boardVisibility')
  const { default: ReplayStepBar } = await import('../../../components/chart/ReplayStepBar')
  return {
    default: (props) => {
      const { sym, tf, onDateNavApi, replayCutoff, replayViewCutoff, anchorDate, anchorWidth } = props
      renders.bySym[sym] = (renders.bySym[sym] || 0) + 1
      ;(renders.props[sym] = renders.props[sym] || []).push(props)
      const report = useContext(LayerPaintContext)
      // (W25) a choice of the widget's, a tool in hand, a panel open inside this layer: as StockChart holds them
      const [pick, setPick] = useWidgetChoice('test.pick', 'start')
      const [hand, setHand] = useLocal(null)
      useLayerHand(!!hand, () => setHand(null))
      const [panel, setPanel] = useLocal(false)
      useLayerOpen(panel)
      useLayoutEffect(() => { renders.knobs[`${sym}@${tf}`] = { setPick, setHand, setPanel } })
      const latest = useRef(props)
      latest.current = props
      // like StockChart's base feed (useBarSnapshot on a CURRENT layer): the store's change re-renders the chart, in idle
      // time while its layer is hidden (forwardWhileCurrent)
      const vis = useContext(BVC)
      const [, bump] = useReducer((x) => x + 1, 0)
      // (as useBarSnapshot's `promptChange`) the store's copy of the row turned the device's since this chart drew it
      const drawn = useRef(null)
      useEffect(() => {
        const barsNow = () => renders.storeBars[`${latest.current.sym}@${latest.current.tf}`] ?? renders.storeBars[latest.current.sym]
        const f = forwardWhileCurrent(vis, () => bump(), undefined, { promptChange: () => renders.joined.has(latest.current.sym) && drawn.current !== barsNow() })
        renders.feed.add(f.cb)
        renders.feedOf.set(f.cb, () => latest.current)
        return () => { renders.feed.delete(f.cb); renders.feedOf.delete(f.cb); f.stop() }
      }, [vis])
      useLayoutEffect(() => {
        const bars = renders.storeBars[`${sym}@${tf}`] ?? renders.storeBars[sym]
        renders.reports.push({ sym, bars })
        drawn.current = bars
        report?.({ sym, tf, ext: false, bars, cutoff: replayCutoff || null, shown: replayCutoff ? replayViewCutoff || replayCutoff : null, anchor: anchorWidth ? `${anchorDate}|${anchorWidth}` : null })
      })
      useLayoutEffect(() => { renders.mounts += 1; return () => { renders.unmounts += 1 } }, [])
      useEffect(() => {
        if (typeof onDateNavApi !== 'function') return undefined
        const m = { frame: { fromRight: 160, toRight: -5, locked: false }, activeRange: null, priceAuto: true, replay: { on: false } }
        onDateNavApi({ getDateMeta: () => (typeof renders.meta === 'function' ? renders.meta(latest.current) : renders.meta) || m, restoreView: () => {}, stepBar: () => {}, goToDate: () => {}, goToYear: () => {} })
        return () => onDateNavApi(null)
      }, [onDateNavApi])
      return (
        <>
          <span data-testid="chart-sym" data-pick={pick} data-hand={hand || ''}>{sym}</span>
          {/* (W26) where the chart draws them, with the read of this layer's own ticker */}
          {/* (W19g) the real step bar, where StockChart draws it: with a day and with controls that are on (the shown chart's alone) */}
          {renders.bar && replayCutoff && props.replayControls?.active ? <ReplayStepBar label="day" speed={1} seat={props.replaySeat} onBack={() => {}} onForward={() => {}} onPlayPause={() => {}} onSpeed={() => {}} onExit={() => {}} /> : null}
          {renders.iq ? <><ChartIqPanel data={{ ...renders.iq, ticker: sym }} layers={{}} onLayer={() => {}} weekly={tf === 'W'} /><ChartIqPlanCard plan={renders.iq.plan} /></> : null}
        </>
      )
    },
  }
})
/** The props that changed between a symbol's chart renders (what made the memo render it). */
const changedProps = (sym) => {
  const list = renders.props[sym] || []
  const out = []
  for (let i = 1; i < list.length; i++) {
    const a = list[i - 1], b = list[i]
    const keys = new Set([...Object.keys(a), ...Object.keys(b)])
    out.push([...keys].filter((k) => !Object.is(a[k], b[k])))
  }
  return JSON.stringify(out)
}
vi.mock('./ChartDetailDock', () => ({
  default: ({ sym, children }) => (<><span data-testid="dock-sym">{sym}</span>{children}</>),
}))
// The header's search: like SymbolSearch, its input sits in a PORTAL (outside the layer), and a submit hides that portal
// root before it calls onSymbolChange (SymbolSearch.submit)
vi.mock('../../../components/chart/SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle, useRef } = await import('react')
  const { createPortal } = await import('react-dom')
  return {
    default: forwardRef((p, ref) => {
      useImperativeHandle(ref, () => ({ openWith: () => {} }))
      const root = useRef(null)
      const submit = (e) => {
        e.preventDefault()
        if (root.current) root.current.style.display = 'none'
        p.onSymbolChange?.(e.currentTarget.elements.q.value.toUpperCase())
      }
      return (
        <>
          <span>search</span>
          {createPortal(<div ref={root}><form data-testid={`search-${p.sym}`} onSubmit={submit}><input name="q" aria-label={`search ${p.sym}`} /></form></div>, document.body)}
        </>
      )
    }),
  }
})
vi.mock('../../../components/community/ShareToFloor', () => ({ default: () => <span>share</span> }))
vi.mock('../../../components/chart/ChartSettingsModal', () => ({ default: () => null }))
vi.mock('./ChartMarketClock', () => ({ default: () => <span>clock</span> }))
vi.mock('./ChartDayGain', () => ({ default: () => <span>gain</span> }))
vi.mock('./AiSearchWidget', () => ({ default: () => null }))
vi.mock('./TimeframeMenu', () => ({ default: () => null }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useWatchlistAlerts', () => ({ default: () => { renders.widget += 1; return { alerts: [], createAlert: () => {}, deleteAlert: () => {} } } }))
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {}, loading: false }) }))
vi.mock('../../../hooks/useThemeIndexBars', () => ({ default: (sym) => { renders.pane[sym] = (renders.pane[sym] || 0) + 1; return { isIndex: false, bars: null, name: null, sector: null, loading: false } } }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))
// (review of #2947, H2) the date's window warm the widget asks for (components/chart/useDateWindowWarm.js has its rails)
const dateWarms = vi.hoisted(() => [])
vi.mock('../../../components/chart/useDateWindowWarm', () => ({ useDateWindowWarm: (a) => { dateWarms.push(a) } }))
// (W22) every pane memo answer while `on`, with the props that made it render; the funds and families the test names; the
// symbol menu's two controls, counted and addressable by symbol
const paneMemo = vi.hoisted(() => ({ on: false, calls: [] }))
vi.mock('../../../components/chart/pane/samePaneProps', async (orig) => {
  const m = await orig()
  const changed = (a, b) => Object.keys(b).filter((k) => !Object.is(a[k], b[k]) && !((k === 'stockChartProps' || k === 'slots') && m.sameStructure(a[k], b[k], 1)))
  return { ...m, samePaneProps: (a, b) => { const r = m.samePaneProps(a, b); if (paneMemo.on) paneMemo.calls.push({ r, sym: b.sym, changed: r ? [] : changed(a, b) }); return r } }
})
const acts = vi.hoisted(() => ({ funds: new Set(), lev: new Set(), mounts: 0, unmounts: 0, doors: {} }))
vi.mock('../../../hooks/useEtfSymbols', async (orig) => ({ ...(await orig()), default: () => ({ isEtf: (s) => acts.funds.has(String(s)) }) }))
vi.mock('../../../components/chart/restedReaders', async (orig) => ({ ...(await orig()), useChartSingleStockEtfs: (s) => ({ family: null, hasFamily: !!s && acts.lev.has(String(s)) }) }))
vi.mock('../../../lib/symbolResourceWarm', async (orig) => ({ ...(await orig()), useSymbolResource: () => {} }))
vi.mock('./LeverageInverseControl', async () => {
  const { useLayoutEffect } = await import('react')
  return { default: ({ sym, onSelect }) => {
    useLayoutEffect(() => { acts.mounts += 1; return () => { acts.unmounts += 1 } }, [])
    if (!acts.lev.has(String(sym))) return null   // (as the control: nothing without a family)
    return <button type="button" data-testid={`lev-${sym}`} onClick={() => onSelect?.('CCC')}>lev {sym}</button>
  } }
})
vi.mock('./ViewHoldingsControl', async () => {
  const { useLayoutEffect } = await import('react')
  return { default: ({ sym, open, onToggle }) => {
    acts.doors[sym] = { set: (v) => { if (!!v !== !!open) onToggle(sym) } }
    useLayoutEffect(() => { acts.mounts += 1; return () => { acts.unmounts += 1 } }, [])
    if (!acts.funds.has(String(sym))) return null   // (as the control: nothing for a stock)
    return <span data-testid={`holdings-${sym}`}>holdings {sym}</span>
  } }
})
vi.mock('./EtfHoldingsPanel', () => ({ default: ({ sym, link }) => <div data-testid="holdings-window" data-group={link?.group}>{sym}</div> }))


import ChartWidget from './ChartWidget'
import { BoardChartsContext } from '../boardCharts'
import { WidgetChromeContext } from '../widgetChromeContext'
import { beginGroupSwitch, chartGroupKey } from '../../../hooks/handoffGroups'
import { createAheadWrites, createGroupSymsStore } from '../groupSymsStore'
import * as nf from '../../../components/chart/neighborFrames'
import * as dbm from '../../../components/chart/doubleBuffer'
import { __setDoubleBufferBarsSourceForTests, __setDoubleBufferStoreForTests, __setDoubleBufferRevForTests, __resetFreshenForTests } from '../../../components/chart/useDoubleBuffer'
import { __setPressFreshenForTests } from '../../../components/chart/pressSwitch'
import { chartKeyFor } from '../../../components/chart/useBarSnapshotBars'
import { BoardVisibilityContext, createBoardVisibility, __resetKeptCatchUpForTests, noteBoardInput, HIDDEN_QUIET_MS } from '../../../components/chart/boardVisibility'
import { HIDDEN_LAYER_SELECTOR, LAYER_REST_ATTR } from '../../../components/chart/boardLayer'
import { onChartPaint } from '../../../components/chart/paintLog'
import { chartPainted } from '../../../lib/switchSpeed'

const NOW = new Date('2026-09-16T15:55:00-04:00').getTime()

let setGroup = null
// the workspace's replay doors (ChartsWorkspace), one set for the file: ChartWidget builds its replay controls from them
const DOORS = Object.freeze({ stepReplayTo: () => {}, setReplayPlayId: () => {}, setReplaySpeed: () => {}, exitReplay: () => {}, startReplayAt: () => {},
  replayPlayId: null, replaySpeed: 1 })
let wrapStore = null
let wrapAhead = null
const CHROME = Object.freeze({ left: <span>dot</span>, right: <span>controls</span>, dragHandleClass: 'charts-widget-drag-handle' })
function Wrap({ initial = 'AAA', scoped = true, board = null, log = null, cutoff = null, load = null, second = false, doors = false, tf = 'D', many = 0, counted = true, count = null, chrome = false }) {
  const [store] = useState(() => createGroupSymsStore({ A: initial, B: null, C: null, D: null }))
  wrapStore = store
  const [ahead] = useState(() => createAheadWrites(store))
  wrapAhead = ahead
  const [groupSyms, setGroupSyms] = useState({ A: initial, B: null, C: null, D: null })
  setGroup = scoped ? (s) => store.set((p) => ({ ...p, A: s })) : (s) => setGroupSyms((p) => ({ ...p, A: s }))
  const value = useMemo(() => ({
    groupSyms: scoped ? store.get() : groupSyms,
    groupSymsStore: scoped ? store : undefined,
    setGroupSym: scoped ? (c, s) => store.set((p) => ({ ...p, [c]: s })) : (c, s) => setGroupSyms((p) => ({ ...p, [c]: s })),
    chartsTheme: 'default',
    crosshairBus: { emit: () => {}, subscribe: () => () => {} },
    aiSearchBus: { subscribe: () => () => {}, request: () => false },
    activeChartRef: { current: null },
    replayCutoff: cutoff,
    replayLoadCutoff: load,
    ...(doors ? DOORS : {}),
  }), [scoped, store, groupSyms, cutoff, load, doors])
  return (
    <MemoryRouter>
      <WorkspaceContext.Provider value={value}>
        {board && many ? (
          <BoardVisibilityContext.Provider value={board}>
            <BoardChartsContext.Provider value={counted ? (count ?? many) : null}>
              {Array.from({ length: many }, (_, i) => <ChartWidget key={i} color="A" opts={{ tf: 'D' }} />)}
            </BoardChartsContext.Provider>
          </BoardVisibilityContext.Provider>
        ) : board ? (
          <BoardVisibilityContext.Provider value={board}>
            <Profiler id="widget" onRender={() => { log?.push('widget') }}>
              <ChartWidget color="A" opts={{ tf }} />
            </Profiler>
          </BoardVisibilityContext.Provider>
        ) : many ? (<BoardChartsContext.Provider value={counted ? (count ?? many) : null}>{Array.from({ length: many }, (_, i) => <ChartWidget key={i} color="A" opts={{ tf: 'D' }} />)}</BoardChartsContext.Provider>)
          : chrome ? (<WidgetChromeContext.Provider value={CHROME}><ChartWidget color="A" opts={{ tf }} /></WidgetChromeContext.Provider>)
          : (<><ChartWidget color="A" opts={{ tf }} />{second ? <ChartWidget color="A" opts={{ tf: 'W' }} /> : null}</>)}
      </WorkspaceContext.Provider>
    </MemoryRouter>
  )
}

const settle = async (ms = 400) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const layer = (role) => document.querySelector(`[data-db-layer="${role}"]`)
const symIn = (el) => el?.querySelector('[data-testid="chart-sym"]')?.textContent ?? null

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(NOW)
  __resetKeptCatchUpForTests()   // (a press noted by an earlier test is no press of this one: boardVisibility.whenInputQuiet)
  vi.stubGlobal('requestIdleCallback', undefined)
  for (const s of ['AAA', 'BBB', 'CCC']) { renders.storeBars[s] = Object.freeze([s, 1]); renders.storeBars[`${s}@W`] = Object.freeze([s, 'W', 1]) }
  dbm.__setDoubleBufferForTests(true)
  __setDoubleBufferStoreForTests(true)
  dbm.__resetDoubleBufferStatsForTests()
  __setDoubleBufferBarsSourceForTests((key) => {
    for (const sym of ['AAA', 'BBB', 'CCC']) {
      for (const ext of [false, true]) {
        if (chartKeyFor({ sym, resolvedTf: 'D', showExtended: ext, replayCutoff: null, hasOverride: false }) === key) return renders.storeBars[sym]
        if (chartKeyFor({ sym, resolvedTf: 'W', showExtended: ext, replayCutoff: null, hasOverride: false }) === key) return renders.storeBars[`${sym}@W`]
      }
    }
    return null
  })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  nf.publishScanNeighbors('AAA', ['BBB', 'CCC'], [])
  nf.publishScanNeighbors('BBB', ['CCC'], ['AAA'])
  for (const k of Object.keys(renders.bySym)) delete renders.bySym[k]
  for (const k of Object.keys(renders.props)) delete renders.props[k]
  renders.meta = null
  renders.reports.length = 0
  renders.joined.clear()
  renders.iq = null
  renders.bar = false
  paneMemo.on = false; paneMemo.calls.length = 0
  acts.funds = new Set(); acts.lev = new Set(); acts.mounts = 0; acts.unmounts = 0; acts.doors = {}
})
afterEach(() => {
  vi.useRealTimers(); vi.unstubAllGlobals()
  dbm.__setDoubleBufferForTests(null); nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null); __setDoubleBufferStoreForTests(null)
  __setDoubleBufferRevForTests(null)
})

const latestProps = (sym) => (renders.props[sym] || []).at(-1) || null
const ctlOf = (sym) => latestProps(sym)?.replayControls ?? null
test('W19 a flip outside a replay renders neither chart: both layers hold the same replay controls', async () => {
  render(<Wrap doors />)
  await settle()
  expect(symIn(layer('shadow'))).toBe('BBB')
  expect(ctlOf('AAA'), 'NON-VACUITY: the workspace offers replay').not.toBe(null)
  expect(ctlOf('BBB')).toBe(ctlOf('AAA'))
  const before = { ...renders.bySym }
  act(() => { setGroup('BBB') })
  await settle(200)
  expect(dbm.doubleBufferStats().flips).toBe(1)
  expect(renders.bySym.BBB, `the flip rendered the chart shown: ${changedProps('BBB')}`).toBe(before.BBB)
  expect(renders.bySym.AAA, `the flip rendered the chart hidden: ${changedProps('AAA')}`).toBe(before.AAA)
})

test('W19b while a replay runs only the front chart holds the controls; they move with the flip, at once', async () => {
  render(<Wrap doors cutoff="2006-03-15" />)
  await settle()
  expect(symIn(layer('shadow'))).toBe('BBB')
  expect([ctlOf('AAA') !== null, ctlOf('BBB')]).toEqual([true, null])
  act(() => { setGroup('BBB') })
  expect(dbm.doubleBufferStats().flips).toBe(1)
  expect([ctlOf('BBB') !== null, ctlOf('AAA')], 'in the flip itself').toEqual([true, null])
})

// (2027-01-02, `uct.press.replayDay`) W19b's stand-in never said what the real chart says of itself since the step bar (StockChart replayMeta): every
// press in a replay was the full redraw, and that test stayed green
const inReplay = (p) => ({ frame: { fromRight: 160, toRight: -5, locked: false }, activeRange: null, priceAuto: true,
  replay: { can: !!p.replayControls, mode: !!(p.replayCutoff && p.replayControls?.active), playing: false } })
test('W19f the front says that a replay is on: the press flips, at the day the step bar shows, before and after a step', async () => {
  renders.meta = inReplay
  const { rerender } = render(<Wrap doors cutoff="2006-03-15" load="2006-03-20" />)
  await settle()
  expect(symIn(layer('shadow'))).toBe('BBB')
  expect([latestProps('AAA').replayCutoff, latestProps('AAA').replayViewCutoff], 'NON-VACUITY: two days').toEqual(['2006-03-20', '2006-03-15'])
  expect([inReplay(latestProps('AAA')).replay.mode, inReplay(latestProps('BBB')).replay.mode], 'NON-VACUITY: the front alone says it').toEqual([true, false])
  // one seat for the step bar, for both charts
  expect(latestProps('AAA').replaySeat).not.toBe(null)
  expect(latestProps('BBB').replaySeat).toBe(latestProps('AAA').replaySeat)
  rerender(<Wrap doors cutoff="2006-03-16" load="2006-03-20" />)   // ›: one candle on
  await settle(200)
  act(() => { setGroup('BBB') })
  expect(dbm.doubleBufferStats().flips, JSON.stringify(dbm.doubleBufferStats().why)).toBe(1)
  expect(symIn(layer('front'))).toBe('BBB')
  expect([ctlOf('BBB') !== null, ctlOf('AAA')]).toEqual([true, null])
  rerender(<Wrap doors />)
  expect([latestProps('AAA').replaySeat, latestProps('BBB').replaySeat], 'the replay ended').toEqual([null, null])
})

test('W19g the keyboard in the step bar (reached with Tab): the press that takes the bar to the other chart takes the keyboard to that chart', async () => {
  renders.meta = inReplay
  renders.bar = true
  render(<Wrap doors cutoff="2006-03-15" load="2006-03-20" />)
  await settle()
  expect(symIn(layer('shadow')), 'NON-VACUITY: the next row is prepared').toBe('BBB')
  const forward = within(layer('front')).getByRole('button', { name: 'Forward one candle' })
  act(() => { forward.focus() })
  expect(document.activeElement, 'NON-VACUITY: the keyboard is in the bar').toBe(forward)
  act(() => { setGroup('BBB') })
  await settle(200)
  expect(dbm.doubleBufferStats().flips, JSON.stringify(dbm.doubleBufferStats().why)).toBe(1)
  expect(symIn(layer('front'))).toBe('BBB')
  expect(forward.isConnected, 'NON-VACUITY: that bar is gone').toBe(false)
  expect(within(layer('front')).getByRole('toolbar', { name: 'Replay controls' }), 'NON-VACUITY: it is on the chart shown').toBeTruthy()
  expect(layer('front').contains(document.activeElement), `the keyboard is on ${document.activeElement?.tagName}`).toBe(true)
})

test('W19c a replay that starts, then ends, with a hidden layer set: the controls move at once', async () => {
  const { rerender } = render(<Wrap doors />)
  await settle()
  expect(symIn(layer('shadow'))).toBe('BBB')
  rerender(<Wrap doors cutoff="2006-03-15" />)
  expect([ctlOf('AAA') !== null, ctlOf('BBB')], 'the replay started: the hidden one lets go').toEqual([true, null])
  rerender(<Wrap doors />)
  expect(ctlOf('AAA') !== null && ctlOf('BBB') === ctlOf('AAA'), 'the replay ended: both hold them').toBe(true)
})

test('W19d a chart that is not linked holds the controls, in a replay and out of one', async () => {
  const { rerender } = render(<Wrap doors scoped={false} />)
  await settle()
  expect(document.querySelector('[data-double-buffer]')).toBe(null)
  expect(ctlOf('AAA')).not.toBe(null)
  rerender(<Wrap doors scoped={false} cutoff="2006-03-15" />)
  expect(ctlOf('AAA')).not.toBe(null)
})

test('W19e a custom timeframe (2h, 4h): the two layers hold the same controls outside a replay, the front alone in one', async () => {
  for (const tf of ['120', '240']) {
    const { rerender, unmount } = render(<Wrap doors tf={tf} />)
    await settle()
    expect(String(latestProps('AAA')?.tf), 'NON-VACUITY: the chart is on the custom timeframe').toBe(tf)
    expect(latestProps('BBB'), 'NON-VACUITY: a hidden layer').not.toBe(null)
    expect(ctlOf('BBB')).toBe(ctlOf('AAA'))
    rerender(<Wrap doors tf={tf} cutoff="2006-03-15" />)
    expect([ctlOf('AAA') !== null, ctlOf('BBB')]).toEqual([true, null])
    unmount()
    for (const k of Object.keys(renders.props)) delete renders.props[k]
  }
})

const shadowsShown = () => document.querySelectorAll('[data-db-layer="shadow"]').length
test("W16 four linked charts: four hidden layers; without the board's count, or on a 4 GB device, two", async () => {
  const one = async (props, expected, why) => {
    const { unmount } = render(<Wrap many={4} {...props} />)
    for (let k = 0; k < 10; k++) await settle(500)   // (each hidden layer is set to its row in a lane of its own, one after another)
    expect(document.querySelectorAll('[data-db-layer="front"]').length, 'NON-VACUITY: four charts').toBe(4)
    expect(dbm.shadowsHeld(wrapStore), why).toBe(expected)
    expect(shadowsShown(), `${why} (hidden layers on the page)`).toBe(expected)
    unmount()
  }
  await one({}, 4, 'a board of four charts: each its own hidden layer')
  await one({ counted: false }, 2, 'CONTROL no count from the workspace: the old two')
  vi.stubGlobal('navigator', { ...globalThis.navigator, deviceMemory: 4 })
  try { await one({}, 2, 'a device reporting 4 GB: the old two') } finally { vi.unstubAllGlobals(); vi.stubGlobal('requestIdleCallback', undefined) }
})

const held = (board) => dbm.shadowsHeld(board)
test('W17 (review of #4747, M1) boards of 4 and 2 charts switched A, B, A: each holds its own count, the return included', async () => {
  const A = createBoardVisibility({ layer: true }), B = createBoardVisibility({ layer: true })
  B.set('hidden')
  render(<><Wrap board={A} many={4} /><Wrap board={B} many={2} initial="BBB" /></>)
  await settle()
  expect([held(A), held(B)]).toEqual([4, 0])
  act(() => { A.set('hidden'); B.set('visible') })        // the switch, as the workspace makes it (in the click)
  expect([held(A), held(B)]).toEqual([0, 2])
  act(() => { B.set('hidden'); A.set('visible') })        // ...and back: A takes four again, never B's two
  expect([held(A), held(B)]).toEqual([4, 0])
  await settle()
})

test('W18 (review of #4747, M2) a board grown from 4 charts to 5 gives two back; shrunk to 4 again, takes them again', async () => {
  const A = createBoardVisibility({ layer: true })
  const { rerender } = render(<Wrap board={A} many={4} />)
  await settle()
  expect(held(A), 'NON-VACUITY: four held').toBe(4)
  rerender(<Wrap board={A} many={5} />)
  await settle()
  expect(held(A), 'five charts: the old two').toBe(2)
  rerender(<Wrap board={A} many={4} />)
  await settle()
  expect(held(A), 'four again: four').toBe(4)
})

test('W1 the slot: a front layer and, after idle time, a shadow on the row ahead (hidden, inert); no scope, no slot', async () => {
  const { unmount } = render(<Wrap />)
  await settle()
  expect(document.querySelector('[data-double-buffer]')).not.toBe(null)
  expect(symIn(layer('front'))).toBe('AAA')
  expect(layer('front').hasAttribute('inert')).toBe(false)
  const sh = layer('shadow')
  expect(symIn(sh)).toBe('BBB')
  // (2026-11-29) hidden by the layer class (visibility hidden) and aria-hidden, NEVER inert: a flip that toggles inert
  // restyles both layers' whole subtrees (components/chart/boardLayer.noInert.test.jsx)
  expect(sh.hasAttribute('inert')).toBe(false)
  expect(sh.closest(HIDDEN_LAYER_SELECTOR)).toBe(sh)
  expect(sh.getAttribute('aria-hidden')).toBe('true')
  expect(sh.className).not.toBe(layer('front').className)
  unmount()
  render(<Wrap scoped={false} />)
  await settle()
  expect(document.querySelector('[data-double-buffer]')).toBe(null)
  expect(screen.getByTestId('chart-sym').textContent).toBe('AAA')
})

// (2026-11-28, the zoomed-out flip's ~50 ms frame) a flip changes a layer's visibility, never its layout: the hidden
// layer carries every class of the shown one (so the same `display`) plus the hidden-layer class. A hidden layer that
// dropped the shown layer's class was `display: block` against the front's `display: flex`, and every flip rebuilt
// the layout tree of both panes.
// (review of #3671, F3) THE REAL WIDGET RESTS ITS HIDDEN LAYER. boardLayer.flipOnly.test.jsx proves the hook on a test
// slot; this proves ChartWidget calls it (its one call site): without it a hidden chart's text stays in find-in-page
// and its controls in the Tab order. (2026-12-29) Only for those keys, until the member is back on the page.
const findKey = () => act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true })) })
const backOnPage = () => act(() => { window.dispatchEvent(new Event('focus')) })
test('W1a the real widget puts its hidden layer to rest for the find key alone, never the front; the member back, it wakes', async () => {
  render(<Wrap />)
  await settle()
  const sh = layer('shadow'), fr = layer('front')
  act(() => { window.dispatchEvent(new Event('blur')) })
  await settle(400)
  expect([symIn(sh), sh.hasAttribute(LAYER_REST_ATTR)], 'at rest with no key').toEqual(['BBB', false])
  findKey()
  expect([sh, fr].map((el) => el.hasAttribute(LAYER_REST_ATTR))).toEqual([true, false])
  backOnPage()
  await settle(400)
  expect([sh, fr].map((el) => el.hasAttribute(LAYER_REST_ATTR))).toEqual([false, false])
})

// (2026-12-29) the members' speed line counts presses that showed a chart at rest (lib/switchSpeed SWITCH_REST): both flips,
// the imperative swap (W23) and the React one, say it, and say it before the commit takes the mark off
test.each([[true, true], [true, false], [false, true], [false, false]])('W25 a flip says whether the layer it showed was at rest (the board swap %s, at rest %s)', async (swap, rested) => {
  render(<Wrap />)
  await settle()
  if (rested) findKey()
  const sh = layer('shadow')
  expect([symIn(sh), sh.hasAttribute(LAYER_REST_ATTR)], 'NON-VACUITY').toEqual(['BBB', rested])
  if (swap) holdFrames()
  const heard = []
  onChartPaint((member, sym, bars, mode, tf, r) => { if (mode === 'flip') heard.push([sym, r]) })
  try {
    if (swap) act(() => { expect(pressBoard('BBB')).toBe('applied') })
    else await act(async () => { setGroup('BBB') })
  } finally { onChartPaint(chartPainted) }
  expect(layer('front'), 'NON-VACUITY: flipped').toBe(sh)
  expect(heard).toEqual([['BBB', rested]])
  expect(sh.hasAttribute(LAYER_REST_ATTR)).toBe(false)
  backOnPage()
})

const classesOf = (el) => new Set(String(el.className).split(/\s+/).filter(Boolean))
test('W1b the hidden layer keeps the layout class of the shown one, before and after a flip', async () => {
  render(<Wrap />)
  await settle()
  const check = (when) => {
    const front = classesOf(layer('front')), shadow = classesOf(layer('shadow'))
    expect(front.size, when).toBeGreaterThan(0)
    for (const c of front) expect(shadow.has(c), `${when}: the hidden layer dropped the shown layer's class ${c}`).toBe(true)
    expect(shadow.size, `${when}: the hidden layer carries the hidden-layer class too`).toBe(front.size + 1)
  }
  check('before the flip')
  act(() => { setGroup('BBB') })
  await settle(200)
  expect(dbm.doubleBufferStats().flips).toBe(1)
  await settle()
  check('after the flip')
})

test('W2 THE FLIP: the layer that held the row is shown, every surface agrees, no chart rendered for it', async () => {
  render(<Wrap />)
  await settle()
  const shadowEl = layer('shadow')
  const before = renders.bySym.BBB
  act(() => { setGroup('BBB') })
  await settle(200)
  expect(layer('front')).toBe(shadowEl)                     // the very layer, now shown
  expect(symIn(layer('front'))).toBe('BBB')
  expect(screen.getByTestId('dock-sym').textContent).toBe('BBB')
  expect(layer('front').hasAttribute('inert')).toBe(false)
  expect(layer('shadow').hasAttribute('inert')).toBe(false)
  expect(layer('shadow').getAttribute('aria-hidden')).toBe('true')
  expect(layer('front').closest(HIDDEN_LAYER_SELECTOR)).toBe(null)
  expect(renders.bySym.BBB, `the flip rendered the chart: props changed ${changedProps('BBB')}`).toBe(before)   // no chart render
  expect(dbm.doubleBufferStats().flips).toBe(1)
})

// ⭐ (2026-11-29, cloud profile 46219051597) the hidden layer's first pass of the row ahead (one long task) never starts in
// front of a press: after a flip the retarget waits until the page is input-quiet (boardVisibility.whenInputQuiet)
test('W2q after a flip the next retarget waits HIDDEN_QUIET_MS after the press, then takes the row ahead', async () => {
  render(<Wrap />)
  await settle()
  const front0 = layer('front')
  act(() => { setGroup('BBB') })
  noteBoardInput()                                          // the press (the keyboard clock notes it the same way)
  await settle(HIDDEN_QUIET_MS - 60)
  expect(layer('front')).not.toBe(front0)                   // flipped
  expect(symIn(front0), 'the retarget started in front of a press').toBe('AAA')
  await settle(200)
  expect(symIn(front0)).toBe('CCC')                         // then the row ahead
})

test('W3 STALE: the row moved on after the shadow was set -> the front pane switches', async () => {
  render(<Wrap />)
  await settle()
  const frontEl = layer('front')
  renders.storeBars.BBB = Object.freeze(['BBB', 2])   // the store moved on for the row after the shadow's chart reported
  act(() => { setGroup('BBB') })
  await settle(200)
  expect(layer('front')).toBe(frontEl)
  expect(symIn(frontEl)).toBe('BBB')
  expect(dbm.doubleBufferStats().flips).toBe(0)
  expect(dbm.doubleBufferStats().why.stale).toBe(1)
})

//   W3b (2026-12-03, the press freshener deleted) STALE WITH ITS HIDDEN RE-RENDER WAITING: a press that asks for no swap
//       (beginGroupSwitch, then the symbol at once) runs nothing in the press; it is refused 'stale' and the front pane
//       draws the row on the store's CURRENT bars (never the shadow's older pass)
//       (2026-12-28, design A) ...and so does the board's own press (`swap`) while chart/pressSwitch `pressFreshenOn` is off
//       (W24b). With it on, the board's press runs that waiting re-render and swaps (W24); a press that asks for no swap
//       still runs nothing (W24c): this test's press is that one, unchanged.
//   W3c a stale shadow with NO waiting re-render (nothing re-renders it) keeps the normal switch
test('W3b stale, its re-render waiting: the press runs nothing, refuses, and the front pane draws the current bars', async () => {
  render(<Wrap />)
  await settle()
  const frontEl = layer('front')
  const shadowEl = layer('shadow')
  expect(symIn(shadowEl), 'NON-VACUITY: the shadow holds the row ahead').toBe('BBB')
  const older = [...renders.reports].reverse().find((r) => r.sym === 'BBB')?.bars ?? null
  renders.storeBars.BBB = Object.freeze(['BBB', 2])   // the store moved on (a tick, a history page)...
  for (const cb of [...renders.feed]) cb()          // ...and told its readers: the hidden chart's re-render waits for idle
  let reportedInPress = null
  act(() => {
    beginGroupSwitch(wrapStore, chartGroupKey('A'), 'BBB')
    reportedInPress = [...renders.reports].reverse().find((r) => r.sym === 'BBB')?.bars ?? null
    setGroup('BBB')
  })
  expect(older, 'NON-VACUITY: the shadow reported a pass of the row').toBeTruthy()
  expect(reportedInPress, 'a hidden re-render ran inside the press').toBe(older)
  await settle(200)
  expect(dbm.doubleBufferStats().why.stale, 'the stale shadow was not refused').toBe(1)
  expect(dbm.doubleBufferStats().flips).toBe(0)
  expect(layer('front')).toBe(frontEl)
  expect(symIn(frontEl)).toBe('BBB')
  const lastBBB = [...renders.reports].reverse().find((r) => r.sym === 'BBB')
  expect(lastBBB?.bars, 'the front pane drew other bars than the store gives the row now').toBe(renders.storeBars.BBB)
})

test('W20 the device copy joins the hidden row ahead: the layer draws it at once and the arrow still flips', async () => {
  render(<Wrap />)
  await settle()
  const shadowEl = layer('shadow')
  expect(symIn(shadowEl), 'NON-VACUITY: the shadow holds the row ahead').toBe('BBB')
  const lastBBB = () => [...renders.reports].reverse().find((r) => r.sym === 'BBB')?.bars ?? null
  // a change it drew (the lake's rows, the hydrate's): that re-render started the gap
  renders.storeBars.BBB = Object.freeze(['BBB', 2])
  for (const cb of [...renders.feed]) cb()
  await settle(50)
  expect(lastBBB(), 'NON-VACUITY: the shadow redrew the change (a gap runs)').toBe(renders.storeBars.BBB)
  // the device's copy joins the saved one
  renders.storeBars.BBB = Object.freeze(['BBB', 'device'])
  renders.joined.add('BBB')
  for (const cb of [...renders.feed]) cb()
  await settle(30)
  expect(lastBBB(), 'the joined copy is drawn at the next quiet moment, not after the gap').toBe(renders.storeBars.BBB)
  act(() => { beginGroupSwitch(wrapStore, chartGroupKey('A'), 'BBB'); setGroup('BBB') })
  await settle(200)
  expect(dbm.doubleBufferStats().flips, 'the arrow flipped').toBe(1)
  expect(dbm.doubleBufferStats().why.stale ?? 0).toBe(0)
  expect(layer('front')).toBe(shadowEl)
  expect(symIn(shadowEl)).toBe('BBB')
  expect(lastBBB(), "on the store's bars: the device's copy").toBe(renders.storeBars.BBB)
})

test('W21 a typed ticker named before Enter takes the hidden layer, and Enter flips to it', async () => {
  render(<Wrap />)
  await settle()
  expect(symIn(layer('shadow')), 'NON-VACUITY: the shadow holds the row ahead').toBe('BBB')
  act(() => { nf.publishTypedNext('AAA', 'CCC') })     // the typed lane names CCC (ChartPane: its held copy paints)
  await settle()
  const shadowEl = layer('shadow')
  expect(symIn(shadowEl), 'the typed name did not take the hidden layer').toBe('CCC')
  act(() => { beginGroupSwitch(wrapStore, chartGroupKey('A'), 'CCC'); setGroup('CCC') })
  await settle(200)
  expect(dbm.doubleBufferStats().flips, 'Enter did not flip').toBe(1)
  expect(layer('front')).toBe(shadowEl)
  expect(symIn(layer('front'))).toBe('CCC')
})

test('W3c a stale shadow with no waiting re-render keeps the normal switch', async () => {
  render(<Wrap />)
  await settle()
  const frontEl = layer('front')
  renders.storeBars.BBB = Object.freeze(['BBB', 3])   // moved on, but nothing told the hidden chart
  act(() => {
    beginGroupSwitch(wrapStore, chartGroupKey('A'), 'BBB')
    setGroup('BBB')
  })
  await settle(200)
  expect(layer('front')).toBe(frontEl)
  expect(dbm.doubleBufferStats().why.stale).toBe(1)
  expect(dbm.doubleBufferStats().flips).toBe(0)
})

test('W4 FALLBACK: a press to another row switches the front pane', async () => {
  render(<Wrap />)
  await settle()
  const frontEl = layer('front')
  act(() => { setGroup('CCC') })
  await settle(200)
  expect(layer('front')).toBe(frontEl)
  expect(symIn(frontEl)).toBe('CCC')
  expect(screen.getByTestId('dock-sym').textContent).toBe('CCC')
  expect(dbm.doubleBufferStats().flips).toBe(0)
})

/** The workspace's board switch: a click that hides (or shows) the board in its own handler, beside a sync update. */
function Switcher({ board }) {
  const [n, setN] = useState(0)
  return <button type="button" data-testid="board-switch" onClick={() => { setN((x) => x + 1); board.set(board.state === 'visible' ? 'hidden' : 'visible') }}>{n}</button>
}
// the switch's own update re-renders only the switch (a sibling of the board, as in the workspace's chrome)
function SwitchBoard({ board, log }) {
  return (
    <Profiler id="root" onRender={() => { log.push('root') }}>
      <Switcher board={board} />
      <Wrap board={board} log={log} />
    </Profiler>
  )
}

test("W5 (N1) a board switch's click commits nothing of the widget; the shadow goes in idle time and returns after the show", async () => {
  const board = createBoardVisibility({ layer: true })
  const log = []
  render(<SwitchBoard board={board} log={log} />)
  await settle()
  expect(symIn(layer('shadow'))).toBe('BBB')
  const renderedBefore = { ...renders.bySym }
  const unmounted = renders.unmounts
  log.length = 0
  fireEvent.click(screen.getByTestId('board-switch'))     // hide the board
  expect(log[0], `the click's commit rendered the widget: ${JSON.stringify(log)}`).toBe('root')
  expect(renders.unmounts - unmounted, 'the click unmounted a chart').toBe(0)
  expect(renders.bySym).toEqual(renderedBefore)          // no chart rendered at all
  expect(dbm.shadowsHeld(board)).toBe(0)                  // the budget moved at once
  await settle()                                          // idle time: the hidden pane goes
  expect(renders.unmounts - unmounted).toBe(1)
  expect(layer('shadow')).toBe(null)
  log.length = 0
  fireEvent.click(screen.getByTestId('board-switch'))     // show it again
  expect(log[0], `the show's commit rendered the widget: ${JSON.stringify(log)}`).toBe('root')
  expect(dbm.shadowsHeld(board)).toBe(1)
  await settle()
  expect(symIn(layer('shadow'))).toBe('BBB')
})

// (2026-11-27, the live dry run's canvas count) a hidden pane is RE-USED for each next row, never re-created: the widget
// holds two charts for its life, whatever the presses
test('W6 the two layers are mounted once: flips and retargets re-use the same two charts (no canvas growth)', async () => {
  const m0 = renders.mounts, u0 = renders.unmounts
  render(<Wrap />)
  await settle()
  expect(renders.mounts - m0).toBe(2)
  act(() => { setGroup('BBB') })
  await settle(400)
  act(() => { setGroup('CCC') })
  await settle(400)
  act(() => { setGroup('AAA') })
  await settle(400)
  expect(dbm.doubleBufferStats().flips).toBeGreaterThanOrEqual(1)
  expect(renders.mounts - m0, 'a press or a retarget mounted another chart').toBe(2)
  expect(renders.unmounts - u0).toBe(0)
})

// (review of #2932) a typed Enter refocuses the chart (ChartPane handleSymbolChange, in the next frame) so the next keys
// reach it. On a FLIP the pane that ran the search is the OLD front, hidden by the time that frame runs: the focus must land
// in the pane now shown. The frames the Enter asks for are held until its switch has committed: the order when the handoff
// shows a warm row at once (here the handoff's own wait would otherwise let the frame run first, and F5 carry the focus).
const typeEnter = async (paneSym, text) => {
  const input = screen.getByLabelText(`search ${paneSym}`)
  act(() => { input.focus() })
  fireEvent.change(input, { target: { value: text } })
  const frames = []
  const raf = globalThis.requestAnimationFrame
  globalThis.requestAnimationFrame = (cb) => { frames.push(cb); return frames.length }
  try { fireEvent.submit(screen.getByTestId(`search-${paneSym}`)) } finally { globalThis.requestAnimationFrame = raf }
  await settle(200)                                         // the switch commits
  act(() => { for (const cb of frames.splice(0)) cb(performance.now()) })   // then the Enter's frame
  await settle(50)
}
test('W7 (review of #2932) a typed Enter that flips leaves the focus in the front layer, as a typed switch does', async () => {
  render(<Wrap />)
  await settle()
  expect(symIn(layer('shadow'))).toBe('BBB')
  await typeEnter('AAA', 'bbb')
  expect(dbm.doubleBufferStats().flips).toBe(1)
  expect(symIn(layer('front'))).toBe('BBB')
  expect(layer('front').contains(document.activeElement), `focus is on ${document.activeElement?.tagName} ${document.activeElement?.getAttribute?.('aria-label') ?? ''}`).toBe(true)
  await settle()
  expect(symIn(layer('shadow'))).toBe('CCC')
  await typeEnter('BBB', 'aaa')                             // not the hidden pane's row: the normal switch (the control)
  expect(dbm.doubleBufferStats().flips).toBe(1)
  expect(symIn(layer('front'))).toBe('AAA')
  expect(layer('front').contains(document.activeElement)).toBe(true)
})

// (owner, 2026-11-27) instant scanning in change-date mode and zoomed out: the hidden pane is prepared in the front's mode
test('W8 (owner) change-date mode at a 2006 date: both layers hold the cutoff; a press to the row ahead flips', async () => {
  render(<Wrap cutoff="2006-03-15" />)
  await settle()
  expect(symIn(layer('shadow'))).toBe('BBB')
  act(() => { setGroup('BBB') })
  await settle(200)
  expect(dbm.doubleBufferStats().flips).toBe(1)
  expect(symIn(layer('front'))).toBe('BBB')
})
test('W9 (owner) zoomed out 2014-2026: a view lock both layers hold, at the frame it gives them; a press flips', async () => {
  renders.meta = { frame: { fromRight: 2850, toRight: -150, locked: true, lock: { anchorFrac: 0.95, width: 3000, tf: 'D', top: null, bottom: null } },
    activeRange: '12Y', priceAuto: true, replay: { mode: false }, rows: 6000, replayLock: null }
  render(<Wrap />)
  await settle()
  act(() => { setGroup('BBB') })
  await settle(200)
  expect(dbm.doubleBufferStats().flips, JSON.stringify(dbm.doubleBufferStats().why)).toBe(1)
})

// (owner, 2026-11-27) scanning charts AT a past date: the date box's anchor rides both layers' props
const SYMS = ['S0', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9']
// the list names the rows around the one it is centred on, as the member moves (neighborFrames keeps a few centres)
const listAt = (c) => { const i = SYMS.indexOf(c); nf.publishScanNeighbors(c, SYMS.slice(i + 1, i + 2), i ? [SYMS[i - 1]] : []) }
const anchoredMeta = (p) => (p.anchorWidth
  ? { frame: { fromRight: 4700, toRight: 4700 - p.anchorWidth, locked: false }, activeRange: null, priceAuto: true, replay: { mode: false },
    rows: 6000, anchor: { date: p.anchorDate, width: p.anchorWidth }, anchorFrame: { fromRight: 4700, toRight: 4700 - p.anchorWidth }, anchorEarliest: false }
  : { frame: { fromRight: 160, toRight: -5, locked: false }, activeRange: null, priceAuto: true, replay: { on: false } })
function scanList() {
  for (const s of SYMS) renders.storeBars[s] = Object.freeze([s, 1])
  listAt('S0')
  __setDoubleBufferBarsSourceForTests((key) => {
    for (const sym of SYMS) if (chartKeyFor({ sym, resolvedTf: 'D', showExtended: false, replayCutoff: null, hasOverride: false }) === key) return renders.storeBars[sym]
    return null
  })
  renders.meta = anchoredMeta
}
const lastProps = (sym) => { const l = renders.props[sym] || []; return l[l.length - 1] }
const dateField = () => layer('front').querySelector('input[placeholder="M/D/YYYY"]')
const goTo = (text) => {
  const f = dateField()
  act(() => { f.focus() })
  fireEvent.change(f, { target: { value: text } })
  fireEvent.keyDown(f, { key: 'Enter' })
}
test('W10 (owner) go to 1/3/2006, arrow through 10 symbols: each opens at that date with the same span, flips where ready; Latest clears', async () => {
  scanList()
  render(<Wrap initial="S0" />)
  await settle()
  goTo('01032006')
  await settle()
  const w = lastProps('S0').anchorWidth
  expect(lastProps('S0').anchorDate).toBe('2006-01-03')
  expect(w).toBe(165)                                         // the member's span (the front's frame: 160 - -5)
  // ⚠️ Under act() the handoff's show lands when the settle's act scope ends (its last tick), so the hidden pane's
  // retarget, scheduled from that commit (afterPaint), runs only once time moves again: a press straight after the
  // settle would race its own retarget (the member had zero time on the chart). `listAt` then a short look (100 ms of
  // fake time) is the member's cadence: the list centres on the new row, the hidden pane takes the next one
  for (const s of SYMS.slice(1)) {
    act(() => { setGroup(s) })
    await settle(400)
    expect(symIn(layer('front'))).toBe(s)
    expect(lastProps(s).anchorDate, `${s} opened at another date`).toBe('2006-01-03')
    expect(lastProps(s).anchorWidth, `${s} opened at another span`).toBe(w)
    expect(dbm.doubleBufferStats().last.at(-1), `${s} did not flip`).toBe(`${s}:flip`)   // every press at the date flips
    act(() => { listAt(s) })
    await settle(100)
  }
  expect(dbm.doubleBufferStats().flips, JSON.stringify(dbm.doubleBufferStats().why)).toBe(9)
  const latest = within(layer('front')).getByRole('button', { name: 'Back to the latest bar' })
  fireEvent.click(latest)
  await settle()
  expect(lastProps('S9').anchorDate ?? null).toBe(null)
  expect(within(layer('front')).queryByRole('button', { name: 'Back to the latest bar' })).toBe(null)
  act(() => { setGroup('S8') })
  await settle(400)
  expect(lastProps('S8').anchorDate ?? null).toBe(null)       // back to the present
})
test('W12 at the date the member zooms and pans: the date and the zoom carry to the next symbol, and the press flips', async () => {
  scanList()
  render(<Wrap initial="S0" />)
  await settle()
  act(() => { lastProps('S0').onTimeRangeChange({ from: 1, to: 2 }, { memberMoved: true }) })   // no date set: a plain pan
  await settle()
  expect(lastProps('S0').anchorDate ?? null, 'a pan with no date set sent the chart back in time').toBe(null)
  goTo('01032006')
  await settle()
  expect(lastProps('S0').anchorWidth).toBe(165)
  // the member zooms the front out to 400 bars and pans its right edge to 2/15/2006; the gesture writes it a view lock
  renders.meta = (p) => (p.sym === 'S0'
    ? { ...anchoredMeta(p), rightMs: Date.parse('2006-02-15T21:00:00Z'),
      frame: { fromRight: 4900, toRight: 4500, locked: true, lock: { anchorFrac: 12.25, width: 400, tf: 'D', top: null, bottom: null } } }
    : anchoredMeta(p))
  act(() => { lastProps('S0').onTimeRangeChange({ from: 1, to: 2 }, { memberMoved: true }) })
  act(() => { lastProps('S0').onTimeRangeChange({ from: 1, to: 3 }, { memberMoved: true }) })     // one gesture, many ranges
  await settle()
  expect(lastProps('S0').anchorDate).toBe('2006-02-15')
  expect(lastProps('S0').anchorWidth).toBe(400)
  expect(lastProps('S0').anchorFromView).toBe(true)                // the front keeps the member's own view
  expect(symIn(layer('shadow'))).toBe('S1')
  await settle()   // (W15) the hidden layer takes a new date after the paint; the gesture's rest landed late in the settle
  expect(lastProps('S1').anchorDate).toBe('2006-02-15')           // the hidden pane is framed there too
  expect(lastProps('S1').anchorWidth).toBe(400)
  act(() => { setGroup('S1') })
  await settle()
  expect(symIn(layer('front'))).toBe('S1')
  expect(dbm.doubleBufferStats().last.at(-1), JSON.stringify(dbm.doubleBufferStats().why)).toBe('S1:flip')
})
test('W15 the Enter renders the front chart at the date, not the hidden one; the hidden follows after the paint and flips', async () => {
  scanList()
  render(<Wrap initial="S0" />)
  await settle()
  expect(symIn(layer('shadow')), 'NON-VACUITY: a hidden layer holds the row ahead').toBe('S1')
  const front0 = renders.bySym.S0 || 0
  const hidden0 = renders.bySym.S1 || 0
  goTo('01032006')   // the field's Enter: its commit, nothing after it yet (afterPaint has not run)
  expect(lastProps('S0').anchorDate, 'the front chart is at the date in the Enter\'s own commit').toBe('2006-01-03')
  expect(renders.bySym.S0, 'NON-VACUITY: the Enter rendered the front chart').toBeGreaterThan(front0)
  expect(renders.bySym.S1 || 0, `the Enter rendered the hidden chart (${changedProps('S1')})`).toBe(hidden0)
  expect(lastProps('S1').anchorDate ?? null).toBe(null)
  await settle()
  expect(lastProps('S1').anchorDate, 'the hidden layer follows after the paint').toBe('2006-01-03')
  expect(lastProps('S1').anchorWidth).toBe(lastProps('S0').anchorWidth)
  act(() => { setGroup('S1') })
  await settle()
  expect(symIn(layer('front'))).toBe('S1')
  expect(lastProps('S1').anchorDate).toBe('2006-01-03')
  expect(dbm.doubleBufferStats().last.at(-1), JSON.stringify(dbm.doubleBufferStats().why)).toBe('S1:flip')
})
test('W13 at the date the widget warms the next rows at that date; at the present it names no date', async () => {
  scanList()
  render(<Wrap initial="S0" />)
  await settle()
  expect(dateWarms.at(-1)).toMatchObject({ sym: 'S0', day: null })
  goTo('01032006')
  await settle()
  expect(dateWarms.at(-1)).toMatchObject({ sym: 'S0', tf: 'D', day: '2006-01-03' })
  fireEvent.click(within(layer('front')).getByRole('button', { name: 'Back to the latest bar' }))
  await settle()
  expect(dateWarms.at(-1)).toMatchObject({ day: null })
})
test('W11 (owner) Enter on an empty date field clears the date; entering replay clears it', async () => {
  scanList()
  const view = render(<Wrap initial="S0" />)
  await settle()
  goTo('01032006')
  await settle()
  expect(lastProps('S0').anchorDate).toBe('2006-01-03')
  goTo('')
  await settle()
  expect(lastProps('S0').anchorDate ?? null).toBe(null)
  goTo('01032006')
  await settle()
  expect(lastProps('S0').anchorDate).toBe('2006-01-03')
  view.rerender(<Wrap initial="S0" cutoff="2006-06-30" />)
  await settle()
  expect(lastProps('S0').anchorDate ?? null).toBe(null)
})

// (lane C, PR 2.1) a widget whose timeframe the test can press (the bar's setTf writes opts.tf as this does)
let setWidgetTf = null
function WrapTf() {
  const [store] = useState(() => createGroupSymsStore({ A: 'AAA', B: null, C: null, D: null }))
  const [opts, setOpts] = useState({ tf: 'D', settings: { header: { timeframes: ['60', 'D', 'W'] } } })
  setWidgetTf = (tf) => setOpts((o) => ({ ...o, tf }))
  const value = useMemo(() => ({
    groupSyms: store.get(), groupSymsStore: store, setGroupSym: (c, sv) => store.set((p) => ({ ...p, [c]: sv })),
    chartsTheme: 'default', crosshairBus: { emit: () => {}, subscribe: () => () => {} },
    aiSearchBus: { subscribe: () => () => {}, request: () => false }, activeChartRef: { current: null }, replayCutoff: null,
  }), [store])
  return (
    <MemoryRouter>
      <WorkspaceContext.Provider value={value}>
        <ChartWidget color="A" opts={opts} onOptsChange={(o) => setOpts(o)} />
      </WorkspaceContext.Provider>
    </MemoryRouter>
  )
}

test('W14 (lane C, PR 2.1) no list: the hidden layer is AAA at W; pressing W shows that very layer, no chart rendered for it', async () => {
  nf.__resetScanForTests()   // no list publishes rows around AAA
  render(<WrapTf />)
  await settle()
  const shadowEl = layer('shadow')
  expect(symIn(shadowEl)).toBe('AAA')
  const tfsOf = () => (renders.props.AAA || []).map((p) => p.tf)
  expect(tfsOf()).toContain('W')                            // the hidden layer's chart was given W
  const wRenders = tfsOf().filter((t) => t === 'W').length
  act(() => { setWidgetTf('W') })
  await settle(200)
  expect(layer('front')).toBe(shadowEl)                     // the very layer, now shown
  expect(dbm.doubleBufferStats().flips, JSON.stringify(dbm.doubleBufferStats().why)).toBe(1)
  expect(tfsOf().filter((t) => t === 'W').length, 'the flip rendered the W chart again').toBe(wRenders)
})

// ⚡⚡ (2026-12-14, the flip floor; slow-PC CPU profiles run v2p-20261214T0333Z: ChartPane 5.0 ms of the arrow flip's key
// task at ~4x CPU, four of its five switches funds) the symbol menu's rows were the WIDGET symbol's, on the pane showing it
test("W22 a flip between funds with leveraged families renders neither layer's pane and mounts none of their controls", async () => {
  acts.funds = new Set(['AAA', 'BBB', 'CCC']); acts.lev = new Set(['AAA', 'BBB', 'CCC'])
  render(<Wrap chrome />)
  await settle()
  const shadowEl = layer('shadow')
  expect(symIn(shadowEl)).toBe('BBB')
  expect(acts.mounts, 'NON-VACUITY: the front layer carries its menu rows').toBeGreaterThan(0)
  const mounts = acts.mounts, unmounts = acts.unmounts
  paneMemo.calls.length = 0
  paneMemo.on = true
  act(() => { setGroup('BBB') })
  paneMemo.on = false
  await settle(200)
  expect(dbm.doubleBufferStats().flips).toBe(1)
  expect(layer('front')).toBe(shadowEl)
  expect(paneMemo.calls.length, 'NON-VACUITY: the press rendered the widget (its panes were asked)').toBeGreaterThan(0)
  expect(paneMemo.calls.filter((c) => !c.r).map((c) => `${c.sym}: ${c.changed.join(',')}`), 'the flip rendered a pane').toEqual([])
  expect([acts.mounts - mounts, acts.unmounts - unmounts], 'the flip mounted or unmounted menu controls').toEqual([0, 0])
  // each layer's menu rows are its own symbol's, and a pick from the front's asks the group for the picked symbol
  expect(document.querySelector('[data-testid="lev-BBB"]'), "the front's menu holds its symbol's rows").not.toBe(null)
  act(() => { fireEvent.click(document.querySelector('[data-testid="lev-BBB"]')) })
  expect(wrapStore.get().A).toBe('CCC')
})

test('W22b the holdings window is the widget\'s: a flip keeps it, it follows the chart to another fund and stays on a stock', async () => {
  await import('./EtfHoldingsPanel')   // a lazy import: loaded first, so a slow runner cannot decide the test
  acts.funds = new Set(['AAA', 'BBB'])
  const win = () => document.querySelectorAll('[data-testid="holdings-window"]')
  render(<Wrap chrome />)
  await settle()
  expect(symIn(layer('shadow'))).toBe('BBB')
  await act(async () => { acts.doors.AAA.set(true); await vi.dynamicImportSettled() })
  for (let i = 0; i < 5 && !win().length; i += 1) await settle()
  expect([...win()].map((w) => [w.textContent, w.dataset.group]), 'NON-VACUITY: open, on the chart\'s own group').toEqual([['AAA', 'A']])
  act(() => { setGroup('BBB') })
  expect(dbm.doubleBufferStats().flips).toBe(1)
  expect([...win()].map((w) => w.textContent)).toEqual(['BBB'])
  await settle()
  act(() => { setGroup('CCC') })   // a stock: the list it was picked from stays
  await settle()
  expect([...win()].map((w) => w.textContent)).toEqual(['BBB'])
})

// ── W23 the imperative swap ─────────────────────────────────────────────────────────────────────────────────────────────
// the board's setGroupSym (ChartsWorkspace), as it presses: the group decides with `swap`, the write follows (createAheadWrites)
const pressBoard = (sym) => {
  wrapAhead.settleBefore('A', sym, flushSync)
  const decided = wrapAhead.showing('A') !== sym ? beginGroupSwitch(wrapStore, chartGroupKey('A'), sym, { swap: true }) : false
  wrapAhead.commit('A', sym, decided, () => setGroup(sym))
  return decided
}
// the page's frames, held until the test runs them
const frameQ = new Map()
let frameId = 0
// the bar store's revision (a swap carries the press's proof only on a store that names one: useDoubleBuffer `_storeRev`)
let storeRev = 1
const holdFrames = () => {
  __setDoubleBufferRevForTests(() => storeRev)
  frameQ.clear()
  vi.stubGlobal('requestAnimationFrame', (cb) => { frameId += 1; frameQ.set(frameId, cb); return frameId })
  vi.stubGlobal('cancelAnimationFrame', (id) => { frameQ.delete(id) })
}
const runFrame = async () => {
  act(() => { const fs = [...frameQ.values()]; frameQ.clear(); for (const cb of fs) cb(performance.now()) })
  await settle(0)
}
const hiddenClassOf = () => [...document.querySelector(HIDDEN_LAYER_SELECTOR).classList].find((c) => !layer('front').classList.contains(c))
const shownState = (el, hid) => (el.classList.contains(hid) ? 'hidden' : 'shown')

test('W23 THE SWAP: the press shows the layer that held the row, before any write or render; the write follows the frame', async () => {
  render(<Wrap />)
  await settle()
  holdFrames()
  const frontEl = layer('front'), shadowEl = layer('shadow')
  expect(symIn(shadowEl), 'NON-VACUITY: the shadow holds the row ahead').toBe('BBB')
  const hid = hiddenClassOf()
  const chartRenders = { ...renders.bySym }
  let decided = null
  act(() => { decided = pressBoard('BBB') })
  expect(decided, 'the group did not swap').toBe('applied')
  // the frame after the press: the layers swapped, nothing written, no chart rendered
  expect(shownState(shadowEl, hid)).toBe('shown')
  expect(shownState(frontEl, hid)).toBe('hidden')
  expect(shadowEl.getAttribute('data-db-layer')).toBe('front')
  expect(shadowEl.hasAttribute('aria-hidden')).toBe(false)
  expect(frontEl.getAttribute('aria-hidden')).toBe('true')
  expect(wrapStore.get().A, 'the write went out in the press').toBe('AAA')
  expect(wrapStore.shown().A, 'the board does not say what it shows').toBe('BBB')
  expect(renders.bySym, 'a chart rendered in the press').toEqual(chartRenders)
  expect(dbm.doubleBufferStats().flips).toBe(1)
  await runFrame()
  await settle(0)
  expect(wrapStore.get().A, 'the write did not follow the frame').toBe('BBB')
  expect(wrapStore.shown().A).toBe('BBB')
  // the write's own render catches the widget up (its handoff adopts the group's decision: no round, no second render)
  expect(screen.getByTestId('dock-sym').textContent, 'the catch-up waited for the round').toBe('BBB')
  await settle(200)
  expect(layer('front')).toBe(shadowEl)
  expect(symIn(layer('front'))).toBe('BBB')
  expect(screen.getByTestId('dock-sym').textContent).toBe('BBB')
  expect(dbm.doubleBufferStats().flips, 'the catch-up flipped again').toBe(1)
  // a11y as after a flip: the front not hidden, the shadow aria-hidden, neither inert
  expect(layer('front').hasAttribute('aria-hidden')).toBe(false)
  expect(layer('shadow')).toBe(frontEl)
  expect(frontEl.getAttribute('aria-hidden')).toBe('true')
  expect(frontEl.hasAttribute('inert') || shadowEl.hasAttribute('inert')).toBe(false)
})

test('W23b no DOM write of the catch-up shows the old layer again, a render before it included', async () => {
  const { rerender } = render(<Wrap />)
  await settle()
  holdFrames()
  const frontEl = layer('front'), shadowEl = layer('shadow')
  const hid = hiddenClassOf()
  act(() => { pressBoard('BBB') })
  expect(shownState(shadowEl, hid), 'NON-VACUITY: swapped').toBe('shown')
  const seen = []
  const mo = new MutationObserver((recs) => { for (const r of recs) seen.push({ el: r.target, attr: r.attributeName, old: r.oldValue }) })
  for (const el of [frontEl, shadowEl]) mo.observe(el, { attributes: true, attributeOldValue: true, attributeFilter: ['class', 'aria-hidden', 'data-db-layer'] })
  const renders0 = renders.bySym.AAA
  rerender(<Wrap />)                                 // a render of the widget before the board's write (a live update)
  await settle(0)
  expect(renders.bySym.AAA, 'NON-VACUITY: the widget rendered before the write').toBeGreaterThanOrEqual(renders0)
  await runFrame()
  await settle(200)
  mo.disconnect()
  // every state each layer passed through after the swap: the old values of its records, then its value now
  const states = (el, attr) => [...seen.filter((r) => r.el === el && r.attr === attr).map((r) => r.old).slice(1), el.getAttribute(attr)]
  for (const c of states(shadowEl, 'class')) expect(String(c).split(/\s+/).includes(hid), 'the shown layer was hidden again').toBe(false)
  for (const c of states(frontEl, 'class')) expect(String(c).split(/\s+/).includes(hid), 'the old layer was shown again').toBe(true)
  for (const v of states(frontEl, 'data-db-layer')) expect(v).toBe('shadow')
  expect(layer('front')).toBe(shadowEl)
  expect(wrapStore.get().A).toBe('BBB')
  expect(dbm.doubleBufferStats().flips).toBe(1)
})

test('W23c a press during the catch-up works from the layers as shown: the latest wins, its own write at once', async () => {
  render(<Wrap />)
  await settle()
  holdFrames()
  const frontEl = layer('front'), shadowEl = layer('shadow')
  const hid = hiddenClassOf()
  act(() => { expect(pressBoard('BBB')).toBe('applied') })
  let second = null
  act(() => { second = pressBoard('CCC') })        // no layer holds CCC: the normal switch, of the layer SHOWN
  expect(second).not.toBe('applied')
  expect(wrapStore.get().A, 'the second press did not write at once').toBe('CCC')
  await settle(200)
  expect(layer('front'), 'the switch went to the layer React last committed, not the one shown').toBe(shadowEl)
  expect(symIn(shadowEl)).toBe('CCC')
  expect(shownState(frontEl, hid)).toBe('hidden')
  await runFrame()
  await settle(300)
  expect(wrapStore.get().A, "the first press's write landed after the second").toBe('CCC')
  expect(symIn(layer('front'))).toBe('CCC')
})

test('W23d a press back before the catch-up: the swap is caught up first, then the press switches back to the old row', async () => {
  render(<Wrap />)
  await settle()
  holdFrames()
  const frontEl = layer('front'), shadowEl = layer('shadow')
  const hid = hiddenClassOf()
  act(() => { expect(pressBoard('BBB')).toBe('applied') })
  const bbbRenders = renders.bySym.BBB
  act(() => { pressBoard('AAA') })
  // the swap's write went out first: the store and the screen moved through BBB, never left the screen naming BBB under AAA
  expect(wrapStore.shown().A).toBe('AAA')
  await runFrame()
  await settle(400)
  expect(wrapStore.get().A).toBe('AAA')
  expect(symIn(layer('front')), 'the screen kept the swapped row under a store that names the old one').toBe('AAA')
  expect(shownState(layer('front'), hid)).toBe('shown')
  expect(renders.bySym.BBB, 'the press back redrew the BBB layer').toBe(bbbRenders)
  expect([frontEl, shadowEl]).toContain(layer('front'))
})

test('W23e a press with no layer prepared for it writes at once (the React path), as before', async () => {
  render(<Wrap />)
  await settle()
  holdFrames()
  expect(symIn(layer('shadow')), 'NON-VACUITY: the shadow holds another row').toBe('BBB')
  let decided = null
  act(() => { decided = pressBoard('CCC') })
  expect(decided).not.toBe('applied')
  expect(wrapStore.get().A, 'the write waited for a frame no swap showed').toBe('CCC')
})

test('W23f an open holdings window does not slow a press: the chart is swapped under it, and the window stays', async () => {
  acts.funds = new Set(['AAA'])
  render(<Wrap chrome />)
  await settle()
  await act(async () => { acts.doors.AAA.set(true); await vi.dynamicImportSettled() })
  await settle()
  holdFrames()
  expect(symIn(layer('shadow'))).toBe('BBB')
  let decided = null
  act(() => { decided = pressBoard('BBB') })
  expect(decided).toBe('applied')
  await settle(200)
  expect([...document.querySelectorAll('[data-testid="holdings-window"]')].map((w) => w.textContent)).toEqual(['AAA'])
})

test('W23g the focus moves to the layer the swap shows; a live change reaches that layer at once', async () => {
  render(<Wrap />)
  await settle()
  holdFrames()
  const frontEl = layer('front'), shadowEl = layer('shadow')
  const input = frontEl.querySelector('input[placeholder="M/D/YYYY"]')
  act(() => { input.focus() })
  expect(frontEl.contains(document.activeElement), 'NON-VACUITY: the focus is in the front').toBe(true)
  act(() => { pressBoard('BBB') })
  await act(async () => { await Promise.resolve() })
  expect(shadowEl.contains(document.activeElement), `focus is on ${document.activeElement?.tagName}`).toBe(true)
  const before = renders.bySym.BBB
  renders.storeBars.BBB = Object.freeze(['BBB', 2]); storeRev += 1
  act(() => { for (const cb of [...renders.feed]) cb() })
  expect(renders.bySym.BBB, 'the layer shown did not take the change at once').toBeGreaterThan(before)
  expect([...renders.reports].reverse().find((r) => r.sym === 'BBB')?.bars).toBe(renders.storeBars.BBB)
  await runFrame()
  await settle(200)
  expect(shadowEl.contains(document.activeElement)).toBe(true)
})

test('W23h a store that names no revision is never swapped (the press proof cannot be carried): the React path', async () => {
  render(<Wrap />)
  await settle()
  holdFrames()
  __setDoubleBufferRevForTests(() => null)
  expect(symIn(layer('shadow'))).toBe('BBB')
  let decided = null
  act(() => { decided = pressBoard('BBB') })
  expect(decided).not.toBe('applied')
  expect(wrapStore.get().A).toBe('BBB')
})

// ── W24 (2026-12-28, the press profile, design A) FRESHEN, THEN SWAP ───────────────────────────────────────────────────────
// A press to a row whose hidden layer DREW the row and is only behind the store (refused 'stale', its re-render waiting) runs
// that re-render in the press and swaps, behind chart/pressSwitch `pressFreshenOn` (off unless asked for).
//   W24  THE UNIT RAIL: a stale hidden layer and a board press: ONE render of the hidden chart, ZERO renders of ChartWidget
//        and of any ChartPane, the swap applied on the store's bars of now, the write after the frame; nothing of it is
//        drawn a second time after the frame. (The profiler's commit count is a bound only: with the charts mocked a
//        React switch is one profiler commit too; the browser's second and third commits are the real chart's effects.)
//   W24b the switch off: the same press is today's (the React render, refused 'stale', nothing run before the decision)
//   W24c a press that does not ask for the swap (a host that writes at once), or one made from an effect (`freshen` false),
//        never freshens (W3b's press, with the switch on)
//   W24d nothing waiting, a view difference, another row: no freshen, the React render
//   W24e ALL OR NOTHING on a linked pair: one chart stale with its re-render waiting and its sibling stale with nothing
//        waiting: neither is rendered in the press; both waiting: both freshen, each rendered once, and the pair swaps
//   W24f (the review of #6671, finding 5) THE PRESS AS THE PAGE MAKES IT: from a real React event handler (a DOM click),
//        the handler's own update queued first (the list's selection). The freshen runs inside the handler without a
//        warning, the swap is applied, and the list's update is committed by the freshen's flushSync, before the swap
const paneRenders = () => Object.values(renders.pane).reduce((a, b) => a + b, 0)
// (a weekly chart's bars are [sym, 'W', n], a daily chart's [sym, n])
const lastBarsOf = (sym, tf = 'D') => [...renders.reports].reverse().find((r) => r.sym === sym && (r.bars?.[1] === 'W') === (tf === 'W'))?.bars ?? null
/** The store takes other bars for `sym` than its charts drew; the charts on screen take them at once, a hidden chart's
 *  re-render WAITS (`tell`: which charts are told at all, by the props each holds). */
const storeMoves = (sym, n, tell = () => true) => {
  renders.storeBars[sym] = Object.freeze([sym, n])
  renders.storeBars[`${sym}@W`] = Object.freeze([sym, 'W', n])
  storeRev += 1
  act(() => { for (const cb of [...renders.feed]) { const q = renders.feedOf.get(cb)?.(); if (q && tell(q)) cb() } })
}
const commitLog = []
/** A board press: its answer, and what rendered and committed inside it. */
const pressCounted = (sym) => {
  const was = { charts: { ...renders.bySym }, widget: renders.widget, panes: paneRenders(), commits: commitLog.length }
  let decided = null
  act(() => { decided = pressBoard(sym) })
  const chart = (s) => (renders.bySym[s] || 0) - (was.charts[s] || 0)
  return { decided, chart, widget: renders.widget - was.widget, panes: paneRenders() - was.panes, commits: commitLog.length - was.commits }
}
const Counted = (p) => (<Profiler id="w24" onRender={() => { commitLog.push(1) }}><Wrap {...p} /></Profiler>)
/** The frames run and the page at rest: the hidden layers take, draw and report their next row (each widget's in a lane
 *  of its own, one after another: doubleBuffer requestRetarget). */
const rest = async () => { for (let k = 0; k < 8; k++) { await runFrame(); await settle(500) } }
const w24 = async (props = {}, Root = Counted) => {
  commitLog.length = 0
  __setPressFreshenForTests(true)
  // every row's daily and weekly set is held: the switch itself can show it in the press (useSymbolHandoff canShowNow)
  for (const s of ['AAA', 'BBB', 'CCC']) for (const tf of ['D', 'W']) memState.set(`${s}_${tf}`, [{ t: 1 }])
  render(<Root {...props} />)
  for (let k = 0; k < (props.second ? 10 : 1); k++) await settle(props.second ? 500 : 400)
  holdFrames()
  expect(symIn(layer('shadow')), 'NON-VACUITY: the shadow holds the row ahead').toBe('BBB')
}
afterEach(() => { __setPressFreshenForTests(null); __resetFreshenForTests(); memState.clear() })

test('W24 FRESHEN, THEN SWAP: a stale hidden layer and a press render the hidden chart once, no widget and no pane; the swap is applied', async () => {
  await w24()
  const frontEl = layer('front'), shadowEl = layer('shadow')
  const hid = hiddenClassOf()
  const drew = lastBarsOf('BBB')
  storeMoves('BBB', 2)
  expect(lastBarsOf('BBB'), 'NON-VACUITY: the hidden chart has not drawn the new bars (its re-render waits)').toBe(drew)
  const p = pressCounted('BBB')
  expect(p.decided, `the group did not swap (commits in the press: ${p.commits}, ChartWidget renders: ${p.widget}, pane renders: ${p.panes})`).toBe('applied')
  expect(p.chart('BBB'), 'the hidden chart was not rendered exactly once').toBe(1)
  expect(p.chart('AAA'), 'the front chart rendered in the press').toBe(0)
  expect(p.widget, 'ChartWidget rendered in the press').toBe(0)
  expect(p.panes, 'a ChartPane rendered in the press').toBe(0)
  // (a BOUND, not the claim. With the charts mocked a React switch is ONE profiler commit as well: the browser's second and
  // third commits come from the real chart's effects. What tells the swap from a React switch is above: the swap applied,
  // no ChartWidget render, no ChartPane render, the hidden chart rendered once. A freshen that started a commit of its
  // own beside the hidden chart's would show here.)
  expect(p.commits, 'the freshen committed more than the hidden chart render').toBe(1)
  // the layer shown drew the store's bars of now, in the press, before it was shown
  expect(lastBarsOf('BBB'), 'the chart shown drew other bars than the store gives the row now').toBe(renders.storeBars.BBB)
  expect(shownState(shadowEl, hid)).toBe('shown')
  expect(shownState(frontEl, hid)).toBe('hidden')
  expect(wrapStore.get().A, 'the write went out in the press').toBe('AAA')
  expect(wrapStore.shown().A).toBe('BBB')
  const s = dbm.doubleBufferStats()
  expect(s.flips).toBe(1)
  expect(s.why.stale ?? 0, 'the press was refused stale').toBe(0)
  expect([s.freshened, s.freshenSwapped, s.freshenLost, s.freshenRefused]).toEqual([1, 1, 0, 0])
  expect(s.log.at(-1)).toMatchObject({ sym: 'BBB', why: 'flip', fresh: true, swap: true })
  // ONE PAINT: after the frame the write catches React up, and the chart shown is not drawn again
  const bbb = renders.bySym.BBB
  await runFrame()
  await settle(200)
  expect(wrapStore.get().A, 'the write did not follow the frame').toBe('BBB')
  expect(layer('front')).toBe(shadowEl)
  expect(symIn(layer('front'))).toBe('BBB')
  expect(screen.getByTestId('dock-sym').textContent).toBe('BBB')
  expect(renders.bySym.BBB, 'the chart shown was drawn again after the frame').toBe(bbb)
  expect(dbm.doubleBufferStats().flips, 'the catch-up flipped again').toBe(1)
})

test('W24b the switch off: the same press is the React render, refused stale, with nothing run before the decision', async () => {
  await w24()
  __setPressFreshenForTests(false)
  const frontEl = layer('front')
  const drew = lastBarsOf('BBB')
  storeMoves('BBB', 2)
  let decided = null, inPress = null
  const widget0 = renders.widget
  act(() => {
    decided = beginGroupSwitch(wrapStore, chartGroupKey('A'), 'BBB', { swap: true })
    inPress = lastBarsOf('BBB')
    wrapAhead.commit('A', 'BBB', decided, () => setGroup('BBB'))
  })
  expect(decided, 'NON-VACUITY: the switch itself can show the row in the press (the decision)').toBe(true)
  expect(inPress, 'a hidden re-render ran inside the press with the switch off').toBe(drew)
  expect(wrapStore.get().A, 'the write waited for a frame no swap showed').toBe('BBB')
  expect(renders.widget, 'NON-VACUITY: the React render renders the widget').toBeGreaterThan(widget0)
  await settle(200)
  expect(dbm.doubleBufferStats().why.stale).toBe(1)
  expect(dbm.doubleBufferStats().flips).toBe(0)
  expect(dbm.doubleBufferStats().freshened).toBe(0)
  expect(layer('front')).toBe(frontEl)
  expect(lastBarsOf('BBB'), 'the front pane drew other bars than the store gives the row now').toBe(renders.storeBars.BBB)
})

test('W24c a press that asks for no swap, or is made from an effect, never freshens', async () => {
  await w24()
  const drew = lastBarsOf('BBB')
  storeMoves('BBB', 2)
  let seen = null
  act(() => {
    expect(beginGroupSwitch(wrapStore, chartGroupKey('A'), 'BBB')).toBe(true)          // W3b's press: no swap asked
    seen = lastBarsOf('BBB')
  })
  expect(seen, 'a host that writes at once freshened the layer (a freshen followed by a React render)').toBe(drew)
  act(() => {
    expect(beginGroupSwitch(wrapStore, chartGroupKey('A'), 'BBB', { swap: true, freshen: false })).toBe(true)   // a deep link's write
    seen = lastBarsOf('BBB')
  })
  expect(seen, 'a write made from an effect freshened the layer').toBe(drew)
  expect(dbm.doubleBufferStats().freshened).toBe(0)
  const p = pressCounted('BBB')
  expect(p.decided, 'CONTROL: the board press freshens and swaps').toBe('applied')
  expect(lastBarsOf('BBB')).toBe(renders.storeBars.BBB)
})

test('W24d nothing waiting, a view difference, another row: no freshen, the React render', async () => {
  await w24()
  // nothing waiting: the store moved and nothing told the hidden chart (W3c's press, through the board)
  renders.storeBars.BBB = Object.freeze(['BBB', 3]); storeRev += 1
  let p = pressCounted('BBB')
  expect(p.decided, 'NON-VACUITY: decided in the press').toBe(true)
  expect(dbm.doubleBufferStats().freshened + dbm.doubleBufferStats().freshenMissed).toBe(0)
  await rest()
  expect(symIn(layer('front'))).toBe('BBB')
  expect(symIn(layer('shadow')), 'NON-VACUITY: the hidden layer took the next row').toBe('CCC')
  // a view difference: the hidden chart at another zoom than the front
  renders.meta = (q) => (q.sym === 'CCC' ? { frame: { fromRight: 300, toRight: -5, locked: false }, activeRange: null, priceAuto: true, replay: { on: false } } : null)
  storeMoves('CCC', 2)
  p = pressCounted('CCC')
  expect(p.decided, 'swapped across a view difference').toBe(true)
  expect(dbm.doubleBufferStats().freshened, 'a layer was freshened for a press the view refuses').toBe(0)
  renders.meta = null
  await rest()
  // another row: no layer holds it
  p = pressCounted('AAA')
  expect(p.decided).not.toBe('applied')
  expect(dbm.doubleBufferStats().freshened).toBe(0)
})

// the list beside the board: its row's click handler queues the list's own update, then presses the board (Watchlists
// onRowSelect: the selection state, then WorkspaceContext setGroupSym)
const listPress = { decided: null, seen: null }
// (the list's state is its OWN, as on the page: Watchlists is a sibling of the chart widgets, never their ancestor, so its
// update re-renders no chart)
function ListRow() {
  const [sel, setSel] = useState('AAA')
  return (
    <button data-testid="list-row-BBB" data-selected={sel} onClick={() => {
      setSel('BBB')
      const widget0 = renders.widget
      listPress.decided = pressBoard('BBB')
      // read INSIDE the handler, right after the press returns
      listPress.seen = { bars: lastBarsOf('BBB'), widget: renders.widget - widget0, selected: document.querySelector('[data-testid="list-row-BBB"]')?.getAttribute('data-selected') ?? null }
    }}>BBB</button>
  )
}
const ListAndBoard = (props) => (<><ListRow /><Counted {...props} /></>)

test('W24f the press from a real event handler with its own update queued: the freshen runs inside it, no warning, the swap applied', async () => {
  await w24({}, ListAndBoard)
  const shadowEl = layer('shadow')
  const hid = hiddenClassOf()
  const drew = lastBarsOf('BBB')
  storeMoves('BBB', 2)
  expect(lastBarsOf('BBB'), 'NON-VACUITY: the hidden chart has not drawn the new bars (its re-render waits)').toBe(drew)
  listPress.decided = null; listPress.seen = null
  const chart0 = renders.bySym.BBB || 0
  const err = vi.spyOn(console, 'error').mockImplementation(() => {})
  let said = []
  try {
    fireEvent.click(screen.getByTestId('list-row-BBB'))
    said = err.mock.calls.map((c) => String(c[0]))
  } finally { err.mockRestore() }
  expect(said.filter((m) => m.includes('flushSync') || m.includes('Cannot update a component') || m.includes('Maximum update depth')), 'React warned about the freshen inside the handler').toEqual([])
  expect(listPress.decided, 'the press made from a handler did not swap').toBe('applied')
  expect(listPress.seen.bars, 'the hidden chart had not drawn the store bars of now when the press returned').toBe(renders.storeBars.BBB)
  expect(listPress.seen.widget, 'ChartWidget rendered inside the handler').toBe(0)
  // (finding 7 of the review) flushSync commits every pending synchronous update of the root: the list's selection is
  // committed inside the freshen, BEFORE the swap, where on master it commits after the handler. Nothing shown changes
  // (no paint falls between). Pinned, so a change of that order is seen.
  expect(listPress.seen.selected, 'the list own update was not committed by the freshen: the order the review describes has changed').toBe('BBB')
  expect((renders.bySym.BBB || 0) - chart0, 'the hidden chart was not rendered exactly once').toBe(1)
  expect(shownState(shadowEl, hid)).toBe('shown')
  const s = dbm.doubleBufferStats()
  expect([s.freshened, s.freshenSwapped, s.freshenLost, s.freshenRefused]).toEqual([1, 1, 0, 0])
  await runFrame()
  await settle(200)
  expect(symIn(layer('front'))).toBe('BBB')
  expect(screen.getByTestId('list-row-BBB').getAttribute('data-selected')).toBe('BBB')
  expect(dbm.doubleBufferStats().flips, 'the catch-up flipped again').toBe(1)
})

test('W24e ALL OR NOTHING on a linked pair: one waiting and one not, nobody is rendered; both waiting, both freshen and the pair swaps', async () => {
  await w24({ second: true })
  const layers = (role) => [...document.querySelectorAll(`[data-db-layer="${role}"]`)]
  expect(layers('shadow').map(symIn), 'NON-VACUITY: two charts, each with the row ahead on its hidden layer').toEqual(['BBB', 'BBB'])
  // the daily chart's hidden layer is told (its re-render waits); the weekly one is behind with nothing waiting
  storeMoves('BBB', 2, (q) => q.sym !== 'BBB' || q.tf === 'D')
  let p = pressCounted('BBB')
  expect(p.decided, 'a pair swapped with one chart behind').not.toBe('applied')
  expect(dbm.doubleBufferStats().freshened, 'one chart was freshened while its sibling could not swap').toBe(0)
  await rest()
  expect(layers('front').map(symIn)).toEqual(['BBB', 'BBB'])
  expect(layers('shadow').map(symIn), 'NON-VACUITY: both hidden layers took the next row').toEqual(['CCC', 'CCC'])
  // both charts' hidden layers behind, both re-renders waiting
  dbm.__resetDoubleBufferStatsForTests()
  storeMoves('CCC', 2)
  p = pressCounted('CCC')
  expect(p.decided, `the pair did not swap (freshened ${dbm.doubleBufferStats().freshened}, refused ${dbm.doubleBufferStats().freshenRefused})`).toBe('applied')
  expect(p.chart('CCC'), 'each hidden chart once').toBe(2)
  expect(p.widget, 'a ChartWidget rendered in the press').toBe(0)
  expect(p.panes).toBe(0)
  const s = dbm.doubleBufferStats()
  expect([s.freshened, s.freshenSwapped, s.freshenLost]).toEqual([2, 2, 0])
  expect(s.flips).toBe(2)
})

// ── W25 what the member set is the widget's ─────────────────────────────────────────────────────────────────────────
const shownChart = () => { const e = layer('front').querySelector('[data-testid="chart-sym"]'); return [e.textContent, e.getAttribute('data-pick'), e.getAttribute('data-hand')] }
const quietly = () => settle(HIDDEN_QUIET_MS + 400)

test('W25 set on the chart shown, on the next ticker at its first frame; changed there, on the one after; the click renders no other chart', async () => {
  render(<Wrap />)
  await settle()
  expect(symIn(layer('shadow')), 'NON-VACUITY: a hidden layer on the row ahead').toBe('BBB')
  const hiddenRenders = renders.bySym.BBB
  act(() => { noteBoardInput(); renders.knobs['AAA@D'].setPick('hidden') })
  expect(shownChart()).toEqual(['AAA', 'hidden', ''])
  expect(renders.bySym.BBB, 'the hidden chart rendered in the click').toBe(hiddenRenders)
  await quietly()
  expect(renders.bySym.BBB - hiddenRenders, 'handed over once').toBe(1)
  act(() => { setGroup('BBB') })
  expect(shownChart(), 'the first frame of the next ticker').toEqual(['BBB', 'hidden', ''])
  expect(dbm.doubleBufferStats().flips, JSON.stringify(dbm.doubleBufferStats().why)).toBe(1)
  await quietly()
  expect(symIn(layer('shadow')), 'NON-VACUITY: the other layer took the row ahead').toBe('CCC')
  act(() => { renders.knobs['BBB@D'].setPick('shown again') })
  await quietly()
  act(() => { setGroup('CCC') })
  expect(shownChart()).toEqual(['CCC', 'shown again', ''])
  expect(dbm.doubleBufferStats().flips).toBe(2)
})

test('W25b the same through the swap in the press, and nothing renders in it', async () => {
  render(<Wrap />)
  await settle()
  holdFrames()
  act(() => { renders.knobs['AAA@D'].setPick('hidden') })
  await quietly()
  const chartRenders = { ...renders.bySym }
  let decided = null
  act(() => { decided = pressBoard('BBB') })
  expect(decided).toBe('applied')
  expect(shownChart()).toEqual(['BBB', 'hidden', ''])
  expect(renders.bySym, 'a chart rendered in the press').toEqual(chartRenders)
  await runFrame()
  await settle(200)
  expect(shownChart()).toEqual(['BBB', 'hidden', ''])
})

test('W25c a press before the hidden chart has drawn the choice: refused and counted, the chart that has it draws the row', async () => {
  for (const press of [(s) => setGroup(s), (s) => pressBoard(s)]) {
    dbm.__resetDoubleBufferStatsForTests()
    const { unmount } = render(<Wrap />)
    await settle()
    const frontEl = layer('front')
    expect(symIn(layer('shadow'))).toBe('BBB')
    act(() => { noteBoardInput(); renders.knobs['AAA@D'].setPick('hidden') })
    act(() => { press('BBB') })
    await settle(20)
    expect(layer('front')).toBe(frontEl)
    expect(shownChart(), 'never the old choice').toEqual(['BBB', 'hidden', ''])
    expect(dbm.doubleBufferStats().flips).toBe(0)
    expect(dbm.doubleBufferStats().why['view-choice'], JSON.stringify(dbm.doubleBufferStats().why)).toBeGreaterThan(0)
    unmount()
  }
})

test('W25d a tool in hand never crosses; the layer a swap hides puts it down, and the tool of the chart shown stays', async () => {
  render(<Wrap />)
  await settle()
  act(() => { renders.knobs['AAA@D'].setHand('trendline') })
  await quietly()
  const was = layer('front')
  act(() => { setGroup('BBB') })
  expect(dbm.doubleBufferStats().flips, 'a tool in hand does not cost the press its swap').toBe(1)
  expect(shownChart()).toEqual(['BBB', 'start', ''])
  act(() => { renders.knobs['BBB@D'].setHand('rect') })
  await quietly()
  expect(was.querySelector('[data-testid="chart-sym"]').getAttribute('data-hand'), 'put down on the hidden layer').toBe('')
  expect(shownChart(), 'the hidden layer moved to its next row: the tool of the chart shown stays').toEqual(['BBB', 'start', 'rect'])
})

test('W25e a box the member types in keeps the widget on that layer, counted under its own name; closed, the next press swaps', async () => {
  render(<Wrap />)
  await settle()
  const el = layer('front')
  act(() => { renders.knobs['AAA@D'].setPanel(true) })
  act(() => { setGroup('BBB') })
  await settle(200)
  expect(layer('front')).toBe(el)
  expect(symIn(el)).toBe('BBB')
  expect(dbm.doubleBufferStats().why).toEqual({ 'open-panel': 1 })
  act(() => { renders.knobs['BBB@D'].setPanel(false) })
  await quietly()
  expect(symIn(layer('shadow'))).toBe('CCC')
  act(() => { setGroup('CCC') })
  expect(layer('front')).not.toBe(el)
  expect(symIn(layer('front'))).toBe('CCC')
})

test('W25f a timeframe press shows it too, and back', async () => {
  nf.__resetScanForTests()
  render(<WrapTf />)
  await settle()
  const [dEl, wEl] = [layer('front'), layer('shadow')]
  act(() => { renders.knobs['AAA@D'].setPick('hidden') })
  await quietly()
  act(() => { setWidgetTf('W') })
  expect(layer('front'), JSON.stringify(dbm.doubleBufferStats().why)).toBe(wEl)
  expect(shownChart()).toEqual(['AAA', 'hidden', ''])
  act(() => { renders.knobs['AAA@W'].setPick('shown again') })
  await quietly()
  act(() => { setWidgetTf('D') })
  await settle(200)
  expect(layer('front'), JSON.stringify(dbm.doubleBufferStats().why)).toBe(dEl)
  expect(shownChart()).toEqual(['AAA', 'shown again', ''])
})

// ── W26 Chart IQ on, all day ────────────────────────────────────────────────────────────────────────────────────────
const IQ = { engine: 'v6', asof: '2026-09-15', areas: { sr: [], trend: [], pattern: [], candle: [], cycle: [], gap: [] }, read_line: 'Uptrend, base forming', bars: [], notes: [], card: {},
  plan: { side: 'long', status: 'trigger', note: null, risk_pct: 1, max_risk_pct: 2, max_position_pct: 25, close: 107.7, atr: 2, atr_pct: 1.9, adr_pct: 2.1, education: 'Education only, not advice.',
    trigger: { price: 110, source: 'pivot', label: 'Flat base pivot', state: 'waiting', d: '2026-09-15' }, fails_below: { price: 101.2, why: 'the base fails on a close under it' },
    stops: [{ kind: 'structure', price: 98, why: 'under support', pct: 10.9, atr: 6, over_atr: true, position_pct: 9.2, capped: false }], structure_note: null, room: null, room_note: null, anatomy: null } }
const iqIn = (el) => ({
  card: within(el).getByTestId('chart-iq-plan-toggle').getAttribute('aria-expanded') === 'true',
  switches: !!within(el).queryByTestId('chart-iq-switches'),
})
const PRESSES = {
  'a list press, the swap in the press': async () => { holdFrames(); act(() => { pressBoard('BBB') }); await runFrame() },
  'a list press, the React flip': async () => { act(() => { setGroup('BBB') }) },
  'a typed ticker': async () => { await typeEnter('AAA', 'bbb') },
  'a timeframe': async () => { act(() => { setWidgetTf('W') }) },
}
for (const [state, want] of Object.entries({
  'the card folded, as a new member has it': { card: false, switches: false },
  'the card open': { card: true, switches: false },
  'the card and the Chart IQ switches open': { card: true, switches: true },
})) {
  for (const [press, make] of Object.entries(PRESSES)) {
    test(`W26 Chart IQ on, ${state}: ${press} swaps`, async () => {
      window.localStorage.removeItem('uct.chartIq.planCardOpen')
      renders.iq = IQ
      const tfPress = press === 'a timeframe'
      if (tfPress) nf.__resetScanForTests()
      render(tfPress ? <WrapTf /> : <Wrap />)
      await settle()
      const [was, next] = [layer('front'), layer('shadow')]
      expect([iqIn(was), iqIn(next)], 'NON-VACUITY: a new member, both charts').toEqual([{ card: false, switches: false }, { card: false, switches: false }])
      if (want.card) fireEvent.click(within(was).getByTestId('chart-iq-plan-toggle'))
      if (want.switches) fireEvent.click(within(was).getByTestId('chart-iq-strip'))
      await quietly()
      expect([iqIn(was), iqIn(next)], 'both layers have it before the press').toEqual([want, want])
      await make()
      await settle(200)
      const s = dbm.doubleBufferStats()
      expect([s.flips, s.why], 'the press took the slow path').toEqual([1, { flip: 1 }])
      expect(layer('front')).toBe(next)
      expect(iqIn(layer('front')), 'as the member left it').toEqual(want)
      window.localStorage.removeItem('uct.chartIq.planCardOpen')
    })
  }
}
