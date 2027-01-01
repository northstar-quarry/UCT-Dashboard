// The Charts board's own chart, on a Journal board: the same widget under the same host (pages/charts/WidgetHost), so
// every timeframe, drawing, indicator, theme and hotkey is the one the member has on Charts, and a change to either is
// a change to both (components/chart/pane/useFollowMainChart.js). Built the way the Screener's is.
//
// It follows the trade that is clicked on the board (lib/boardChart.js) and draws what the Journal knows about the
// symbol: where the open position was bought, its stop, and where a closed trade went in and out. A chart that is
// pinned keeps its own symbol.
import { Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import usePreferences from '../../../hooks/usePreferences'
import useFollowMainChart from '../../../components/chart/pane/useFollowMainChart'
import BoardRowsLane from '../../../components/chart/BoardRowsLane'
import { boardRowsOf } from '../../../components/chart/boardRows'
import { listPressOn } from '../../../components/chart/listPressSwitch'
import { WorkspaceContext } from '../../charts/WorkspaceContext'
import { widgetOwnChrome, chartTypeCanvasEntry } from '../../charts/widgetChrome'
import WidgetHost from '../../charts/WidgetHost'
import { ChartHostOverlayContext } from '../../charts/widgets/chartHostOverlay'
import useDrillWorkspace from '../../breadth/drill/drillWorkspace'
import useJ2Positions from '../hooks/useJ2Positions'
import lazyChunk from '../lib/lazyChunk'
import { BoardChartContext, asPick, inked, positionLines } from '../lib/boardChart'
import useTradeInk from '../lib/useTradeInk'
import { keepChart, largestHolding, readChart } from './chartPrefs'
import Waiting from './Waiting'
import s from './Board.module.css'

const MobileChartsApp = lazyChunk(() => import('../../charts/mobile/MobileChartsApp'))
const GROUP = 'A'
const START = 'SPY'               // nothing held and nothing clicked yet
const SAVE_MS = 500
const noop = () => {}
const EMPTY = { get: () => null, subscribe: () => () => {} }

/** `chrome`: `{ left, right, dragHandleClass, onUp }`, the board widget's own controls, drawn in the chart's title row.
 *  `onUp(true)` once the chart is on screen, `onUp(false)` when it goes: until then the board draws a plain title bar. */
export default function JournalChart({ id, pinned = false, chrome = null, phone = false }) {
  const { prefs, setPrefMerged, loading } = usePreferences()
  const chartsTheme = prefs?.charts_theme || 'default'
  const { withMain, splitOpts } = useFollowMainChart()
  const { positions, isLoading } = useJ2Positions()
  const store = useContext(BoardChartContext)?.store || EMPTY
  const picked = useSyncExternalStore(store.subscribe, store.get)

  const stored = useMemo(() => readChart(prefs?.journal_chart_widgets, id), [prefs?.journal_chart_widgets, id])
  const [own, setOwn] = useState(null)              // this chart's options once the member has changed one this visit
  const widget = useMemo(() => withMain({ id: `journal-${id}`, type: 'chart', color: GROUP, opts: own || stored.opts }), [withMain, id, own, stored.opts])

  const widgetCanvasById = useMemo(() => {
    const entry = widgetOwnChrome(widget, chartsTheme)
    return entry ? { [widget.id]: entry } : {}
  }, [widget, chartsTheme])
  const widgetCanvasByType = useMemo(() => ({ chart: chartTypeCanvasEntry(prefs?.chart_settings, chartsTheme) }), [prefs?.chart_settings, chartsTheme])

  // What it opens on: its own symbol when pinned, the trade last clicked, else the largest holding.
  const held = useMemo(() => largestHolding(positions), [positions])
  const ready = !isLoading && !loading
  const first = (pinned ? stored.sym : picked?.sym) || (ready ? held || START : null)
  const workspace = useDrillWorkspace({ initialSym: first, chartsTheme, widgetCanvasByType, widgetCanvasById })
  const { setGroupSym, groupSymsStore } = workspace
  const shown = useSyncExternalStore(groupSymsStore.subscribe, () => groupSymsStore.get()[GROUP])
  useEffect(() => { if (first && !groupSymsStore.get()[GROUP]) setGroupSym(GROUP, first) }, [first, groupSymsStore, setGroupSym])
  const pick = pinned ? null : picked
  useEffect(() => { if (pick) setGroupSym(GROUP, pick.sym) }, [pick, setGroupSym])
  // The row a mouse rests on is drawn ahead of its click, with that trade's lines (components/chart/boardRows.js; its switch at '0' turns it off). A chart
  // that is pinned, and a phone's, is named nothing.
  const [named] = useState(() => listPressOn('journal'))
  const rows = named && !phone && !pinned && store !== EMPTY ? boardRowsOf(store) : null
  const marked = useSyncExternalStore(rows ? rows.subscribe : EMPTY.subscribe, rows ? rows.version : EMPTY.get)
  useEffect(() => rows?.follow(store, () => groupSymsStore.get()[GROUP], (sym) => setGroupSym(GROUP, sym)), [rows, store, groupSymsStore, setGroupSym])

  // Saved: this chart's own options (timeframe, tabs), and the symbol of a pinned one. Nothing is written until the
  // member changes something; the last change is flushed when the chart goes.
  const next = useRef(null)
  const timer = useRef(null)
  const flush = useCallback(() => {
    clearTimeout(timer.current)
    const entry = next.current
    next.current = null
    if (entry) setPrefMerged('journal_chart_widgets', raw => keepChart(raw, id, entry))
  }, [setPrefMerged, id])
  const save = useCallback((patch) => {
    next.current = { ...stored, ...(next.current || {}), ...patch }
    clearTimeout(timer.current)
    timer.current = setTimeout(flush, SAVE_MS)
  }, [stored, flush])
  useEffect(() => flush, [flush])
  useEffect(() => { if (ready && pinned && shown && shown !== stored.sym) save({ sym: shown }) }, [ready, pinned, shown, stored.sym, save])

  const onOptsChange = useCallback((opts) => { const mine = splitOpts(opts); setOwn(mine); save({ opts: mine }) }, [splitOpts, save])
  const onReplaceWidget = useCallback((_id, w) => { if (w?.type === 'chart' && w.opts) onOptsChange(w.opts) }, [onOptsChange])

  const mark = pick && pick.sym === shown ? pick : null
  const ink = useTradeInk((widgetCanvasById[widget.id] || widgetCanvasByType.chart)?.canvas)
  const front = rows ? shown : null
  const overlay = useMemo(() => {
    // (`marked`: what the rows' marks read says has changed) any stock but the one shown is the hidden chart's: what a click would hand it
    const markOf = (sym) => (rows && sym !== front ? rows.marksOf(sym, marked) : mark && sym === mark.sym ? mark : null)
    return {
      priceLinesFor: (sym) => {
        const lines = markOf(sym)?.lines || (positions || []).filter(p => p.symbol === sym && !p.isOption).flatMap(positionLines)
        return lines.length ? inked(lines, ink) : null
      },
      ...(rows ? { markDayFor: (sym) => markOf(sym)?.day || null } : null),
      symbolDebounceMs: 0,
      newsPeek: true,
    }
  }, [mark, positions, ink, rows, front, marked])
  const value = useMemo(() => ({ ...workspace, markDay: mark?.day || null, markDayColor: ink.entry }), [workspace, mark, ink])

  const onUp = chrome?.onUp
  useEffect(() => { onUp?.(true); return () => onUp?.(false) }, [onUp])
  return (
    <WorkspaceContext.Provider value={value}>
      <ChartHostOverlayContext.Provider value={overlay}>
        {/* data-charts-theme: in a light theme the chart's title rows are the page's, not the dark canvas's (ChartsWorkspace.module.css) */}
        <div className={s.chartHost} data-charts-theme={chartsTheme} data-testid="journal-chart" data-sym={shown || ''} data-phone={phone ? '' : undefined}
          style={{ '--chart-down': ink.loss, '--chart-quiet': ink.flat }}>
          {phone
            ? <Suspense fallback={<Waiting kind="chart" />}><MobileChartsApp embedded widgets={[widget]} onOptsChange={(_id, opts) => onOptsChange(opts)} onColorChange={noop} onRemove={noop} onAddWidget={noop} /></Suspense>
            : <WidgetHost widget={widget} onOptsChange={onOptsChange} onReplaceWidget={onReplaceWidget} onColorChange={noop} noTabs uctFrame integratedChartHeader hostChrome={chrome} />}
          {rows && <BoardRowsLane rows={rows} workspace={workspace} group={GROUP} shown={shown} read={asPick} />}
        </div>
      </ChartHostOverlayContext.Provider>
    </WorkspaceContext.Provider>
  )
}
