import { saveFileOrSay } from '../../../lib/saveFile'
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import useHistoryUserId from '../../../components/chart/useHistoryUserId'
import { recordIndicatorChange } from '../../../components/chart/indicatorHistoryStore'
import { anyLabelFor as indicatorLabelFor } from '../../../components/chart/indicatorCatalog'
import ChartPane from '../../../components/chart/pane/ChartPane'
import { ChartHostOverlayContext } from '../widgets/chartHostOverlay'
import useChartSurfaceSettings from '../../../components/chart/pane/useChartSurfaceSettings'
import { locateOwnChartSettings, resolveOwnChartSettingsSource } from '../../../components/chart/pane/ownChartSettings'
import { writeMainChartSettings } from '../../../components/chart/pane/mainChartWriter'
import usePreferences from '../../../hooks/usePreferences'
import WidgetHost from '../WidgetHost'
import { useWorkspace } from '../WorkspaceContext'
import UIcon from '../../../components/ui/UIcon'
import useSheetHistory from '../../../components/mobile/useSheetHistory'
import { labelMap } from '../../../widgets/registry'
import MobileSymbolStrip from './MobileSymbolStrip'
import ReviewNavControl, { VARIANTS as NAV_VARIANTS } from '../review/ReviewNavControl'
import useReviewSession from '../review/useReviewSession'
import ReviewFeed from '../review/ReviewFeed'
import MobileChartToolbar from './MobileChartToolbar'
import { AuthContext } from '../../../context/AuthContext'
import { useCreateIndicatorAccess } from '../../../components/chart/builder/studio/createIndicatorFlag'
import MobileSymbolSheet from './MobileSymbolSheet'
import MobileTfSheet from './MobileTfSheet'
import useChartHubSection from '../../../hub/sections/chartSection'
import MobileChartTypeSheet, { selectedTypeKey, chartTypePatch } from './MobileChartTypeSheet'
import MobileIndicatorSheet from './MobileIndicatorSheet'
import { isMadeIndicator } from './madeIndicator'
import MobileAlertSheet from './MobileAlertSheet'
import MobileMoreSheet from './MobileMoreSheet'
import MobileCompanySheet from './MobileCompanySheet'
import { chartJournalCapture } from '../widgets/chartJournalCapture'
import { sendCaptureToJournal } from '../../journal-2-0/lib/sendToJournal'
import MobileLayoutsSheet from './MobileLayoutsSheet'
import MobileBoardsSheet from './MobileBoardsSheet'
import MobileReplaySheet from './MobileReplaySheet'
import usePhoneReplay from './usePhoneReplay'
import CompareSymbolsPanel from '../CompareSymbolsPanel'
import { useVersionHistoryAvailable } from '../VersionHistory'
// The ACTIVE board's name for the Tools row's subtitle. Read here rather than
// inside the row so the sheet stays the only thing that mounts the manager.
import useTracings from '../../../components/chart/useTracings'
import { tracingLabel } from '../../../components/chart/drawingsStore'
import { listRecents, pushRecent } from './mobileRecents'
import { setQuickActionSymbols, haptic, hasNativeCapability, lockLandscape, unlockOrientation, systemSearch } from '../../../lib/nativeBridge'
import { registerOfflineChart } from '../../../lib/offlineSnapshot'
import { watchlistOrder, stepThrough } from '../../../lib/watchlistOrder'
import { useFlagged } from '../../../hooks/useFlagged'
import { isInstanceTombstone } from '../../../components/chart/instanceShape'
import { CARVED_OUT_ROWS } from '../../../components/chart/indicatorCatalog'
import { liveOverlayList } from '../../../components/chart/chartDefaults'
import { MA_DEF_ID } from '../../../components/chart/maAdoption'
import useChartTouchTuck from '../../../hooks/useChartTouchTuck'
import MobileRangeTabs from './MobileRangeTabs'
import { activeRange, loadRange, planRange, saveRange } from '../../../components/chart/rangeTabs'
import { createScrubStore } from './scrubReadout'
import wsStyles from '../ChartsWorkspace.module.css'
import styles from './MobileCharts.module.css'

const MENU_LABEL = labelMap('menu')

/** Index of the chart this shell binds: the FIRST chart widget of the saved
 *  layout, or -1 when the layout has none. Exported so the landing rail can
 *  test the rule itself (ported from MobileWorkspace's defaultActiveIndex —
 *  same hydration discipline: DERIVED every render, never a state initializer,
 *  because `widgets` arrives EMPTY on first render and only lands once
 *  usePreferences resolves). */
// (owner 2026-12-19: every chart is the member's MAIN chart) The phone binds the SAME chart widget every
// own-chart surface reads and writes (locateOwnChartSettings: the member's default chart widget, else the first
// chart widget holding settings), so the phone and the desktop main chart never draw two different charts.
// With no such widget, the first chart widget.
export function chartWidgetIndex(widgets, defaultWidgetRaw = null) {
  const list = widgets || []
  const own = locateOwnChartSettings({ widgets: list }, defaultWidgetRaw)
  const i = own ? list.findIndex((w) => w?.type === 'chart' && w.id === own.widgetId) : -1
  return i >= 0 ? i : list.findIndex((w) => w?.type === 'chart')
}

const DEFAULT_WIDGET_KEYS = ['charts_default_chart_widget']

/* MobileChartsApp — the phone /charts experience (≤640px).
 *
 * TradingView-mobile shape: a full-bleed chart between a tappable symbol strip
 * and a thumb-zone toolbar, with every picker a bottom sheet. It is a VIEW over
 * the same saved workspace the desktop grid edits: the first chart widget's
 * tf/settings are read and written through the same onOptsChange, tickers ride
 * the widget's color group, and chartId = widget.id (WidgetHost's main-tab
 * groupId) so alert scoping agrees across devices. Non-chart widgets open as
 * full-screen pages OVER the chart (it never unmounts — returning is free).
 *
 * The chart is ChartPane composed DIRECTLY (density="mini" + showTfBar={false}
 * = candles only) — the GridChartCell precedent: never ChartWidget, which is
 * desktop workspace chrome.
 */
/* `tablet` (ChartsWorkspace's coarse-pointer 641–1024px branch): the same
 * shell in TWO PANES — chart column + a DOCKED companion panel where the
 * phone shows a full-screen page. Same state, same handlers; only the
 * presentation and the tap-to-chart rule change (a docked panel never covers
 * the chart, so it stays open while the chart retargets beside it). */
// The chart a chartless board shows on the phone (D4). Never written to the board until the member changes it.
export const PHONE_DEFAULT_CHART = Object.freeze({ id: 'phone-default-chart', type: 'chart', color: 'A', opts: Object.freeze({ tf: 'D' }) })

export default function MobileChartsApp({
  widgets, onRemove, onColorChange, onOptsChange: onOptsChangeProp, onAddWidget, tablet = false, openOnLand = null,
  layoutReady = false, // ChartsWorkspace: the member's saved board (and the layout templates) have loaded
  /* MOB-01 — passed straight through to MobileLayoutsSheet. These are ChartsWorkspace's
     OWN handlers; this component never touches /api/charts/layouts itself. */
  layoutsMine = [], layoutsPrebuilt = [], layoutsActive = null, layoutsLoading = false,
  layoutsSavedFlash = false, isAdmin = false,
  onApplyLayout, onApplyUctDefault, onSaveLayout, onSaveLayoutAs, onDeleteLayout,
  onLayoutRestored,   // COV-06: ChartsWorkspace's handleDockRestored (version history / undelete)
  onEnterMultiChart,  // P14b: ChartsWorkspace's `() => mc.enterGrid()` — row hidden when absent
  onOpenVersionHistory, // P14b: ChartsWorkspace's openVersionHistory (TERM-051 board versions)
  embedded = false, // one card on a page that scrolls (a Journal board): the page keeps its header and tab bar
}) {
  const { groupSyms, setGroupSym, chartsTheme, chartApiById, activeChartRef, chooseMainChart } = useWorkspace()
  // P14b: the Compare Symbols panel, opened from the Tools sheet (see the chart-API
  // registration below for how it reaches this chart).
  const [compareOpen, setCompareOpen] = useState(false)

  // null | 'symbol' | 'tf' | 'type' | 'indicators' | 'alert' | 'more' | 'layouts' | 'replay' | …
  const [sheet, setSheet] = useState(null)
  // Wave 10: a legend-chip tap opens the indicator sheet ALREADY INSIDE that
  // study's editor — {kind:'study', defId, instanceId}. Cleared with the sheet
  // so the next plain ƒx open starts at the list, not a stale editor.
  const [sheetEditing, setSheetEditing] = useState(null)
  const closeSheet = useCallback(() => { setSheet(null); setSheetEditing(null) }, [])
  // P14b: the board version-history row is offered only while the store answers (the same
  // probe the desktop VersionHistoryMenuItem runs), asked when the Tools sheet opens.
  const versionHistoryAvailable = useVersionHistoryAvailable(sheet === 'more' && !!onOpenVersionHistory)
  // The toolbar door that opened the current sheet. A sheet row that opens the
  // Chart Settings modal ("All chart settings…" in Indicators and in Tools) closes
  // its own sheet in the same tap, so the row the modal would hand focus back to
  // is gone by the time it closes and focus fell to <body> (WebKit + axe,
  // 390/834, 2026-10-28). The door that opened the sheet is still on screen, so
  // it is the modal's opener. Recorded from the click because WebKit does not
  // focus a tapped <button>.
  const sheetOpenerRef = useRef(null)
  const openSheetFrom = useCallback((name, e) => {
    const el = e && e.currentTarget
    sheetOpenerRef.current = el && typeof el.focus === 'function' ? el : null
    setSheet(name)
  }, [])
  const paneRef = useRef(null)
  // ⭐ (2026-12-12) AN INDICATOR A MEMBER MADE HAS ONE SETTINGS PANEL, the chart's own (one row per thing it draws, its
  // formula's numbers, its colours), on a phone too: this sheet's study editor knows declared inputs only, so it showed
  // such an indicator with almost nothing to change. A built-in keeps the sheet.
  const editMadeIndicator = useCallback((instanceId) => {
    const door = sheetOpenerRef.current
    paneRef.current?.openSettings(`ind:${instanceId}`, door && door.isConnected ? door : null)
  }, [])
  const legendStudyTap = useCallback((target) => {
    sheetOpenerRef.current = null
    if (target && target.kind === 'study' && target.instanceId && isMadeIndicator(target.defId) && paneRef.current) {
      editMadeIndicator(target.instanceId)
      return
    }
    setSheetEditing(target)
    setSheet('indicators')
  }, [editMadeIndicator])
  // A non-chart widget opened as a full-screen page. Stored WITH the chart's
  // symbol at open time ({id, symAtOpen}) so the tap-to-chart loop below can
  // tell "this page retargeted the chart" from "nothing happened". Keyed by id,
  // so a layout change can never re-point the page at a different widget.
  const [screen, setScreen] = useState(null)
  // The toolbar's ★ tapped with no watchlist widget in the layout: one is
  // added, and this flag opens it the moment it lands in `widgets` (the add is
  // async through the layout save path, so the id isn't knowable at tap time).
  const [pendingWatchlistOpen, setPendingWatchlistOpen] = useState(false)
  // QA pass 3 follow-up (O7): a door that names a widget (/watchlists -> /charts?ensure=watchlist) opens it as the
  // page, once, the moment it is in `widgets` (ChartsWorkspace seeds a missing one). The phone showed the chart alone,
  // so "Watchlists" from the More sheet landed on a chart with no list. Read once at mount: the shell remounts per visit.
  const [landType, setLandType] = useState(() => (typeof openOnLand === 'string' && openOnLand && openOnLand !== 'chart' ? openOnLand : null))

  // ⭐ Decision B3 — the floating buttons (voice orb, the joystick
  // hub and its pill) tuck away while a finger is on the CHART and come back a
  // short idle after it lifts. The listener sits on the chart's own wrapper, not
  // on the chart area, so a touch on a widget page opened over the chart (a
  // watchlist) never tucks anything. See `hooks/useChartTouchTuck.js`.
  const chartTouchRef = useRef(null)
  // Filled by StockChart with the mounted ChartToolbar's imperative API — the
  // door the ƒx sheet uses to open the real IndicatorLibraryDialog.
  const toolbarApiRef = useRef(null)
  const { tracings: _boards, activeId: _activeBoardId } = useTracings()
  const _activeBoard = _boards.find((t) => t.id === _activeBoardId)

  // The global FAB (the voice orb, bottom-right) anchors just above the bottom
  // edge — exactly where the chart toolbar now lives. Stamp the root while this
  // shell is mounted so its CSS steps it up over the toolbar
  // (FloatingOrb.module.css reads this attribute, with the shell's own sheets).
  // ⛔ The mark also hides the app's own header and tab bar. A chart that is one card on a page never sets it (a phone's
  // Journal boards lost both, 2026-12-23) except while it is full screen; it wears `data-chart-embedded` for its look.
  const [fullscreen, setFullscreen] = useState(false)
  const ownsScreen = !embedded || fullscreen
  useEffect(() => {
    if (!ownsScreen) return undefined
    document.documentElement.setAttribute('data-mobile-chart-shell', '1')
    return () => document.documentElement.removeAttribute('data-mobile-chart-shell')
  }, [ownsScreen])

  // The pickers portal to <body>, OUTSIDE the shell's [data-charts-theme]
  // token subtree — on Sunrise that left hard-dark sheets over a light chart.
  // `.uctSunSheet` (a GLOBAL class — Sheet's className lands on the panel) is
  // a second selector on the workspace's own sunrise token block, so the
  // sheets flip with the exact palette the strip/toolbar use.
  const sheetTheme = chartsTheme === 'sunrise' ? 'uctSunSheet' : ''

  const { prefs: defaultWidgetPrefs, setPref, setPrefMerged } = usePreferences(true, { keys: DEFAULT_WIDGET_KEYS })
  const chartIdx = chartWidgetIndex(widgets, defaultWidgetPrefs.charts_default_chart_widget)
  // App defect D4 (2026-12-19): a saved board with no chart (removed on desktop) opened the Charts tab on "No chart in
  // this layout yet." The Charts tab IS a chart, so once the member's board has loaded (`layoutReady`) a board with no
  // chart shows a DEFAULT one (colour A's ticker, SPY when none, daily). ⛔ It is not written to the board: opening a
  // tab is not a choice to change the layout, and the desktop must keep the board the member left. The first change
  // the member makes to it (a timeframe, a setting) is that choice, and only then is a real chart widget added, with
  // that change in it (`onOptsChange` below).
  const savedChart = chartIdx >= 0 ? widgets[chartIdx] : null
  const chartWidget = savedChart || (layoutReady ? PHONE_DEFAULT_CHART : null)
  const onOptsChange = useCallback((id, opts) => {
    if (id === PHONE_DEFAULT_CHART.id) { onAddWidget?.('chart', opts); return }
    onOptsChangeProp(id, opts)
  }, [onAddWidget, onOptsChangeProp])
  // Armed only once the chart wrapper exists: the layout hydrates AFTER the first
  // render, so the wrapper (and the ref) arrive later than the hook's first run.
  useChartTouchTuck(chartTouchRef, { enabled: !!chartWidget })
  const otherWidgets = useMemo(() => (widgets || []).filter((w) => w.type !== 'chart'), [widgets])
  const screenWidget = screen ? (widgets || []).find((w) => w.id === screen.id) : null
  // Lane M (top-tier audit round 2): the phone's widget page is a screen PUSHED over the chart, so it holds one
  // history entry (the same mechanism that makes Back close a sheet, useSheetHistory.js): Android back, the iOS
  // edge-swipe and the browser's Back return to the chart instead of leaving the Charts tab. The tablet's docked
  // panel sits beside the chart and is not a screen, so Back leaves it alone.
  const closeScreen = useCallback(() => setScreen(null), [])
  useSheetHistory(!tablet && !!screenWidget && !screen?.landed, closeScreen)
  // only once the member's own layout is in (a default board's widget id would not survive its arrival)
  const landWidget = landType && layoutReady ? (widgets || []).find((w) => w.type === landType) : null

  const color = chartWidget?.color || 'A'
  const sym = groupSyms[color] || 'SPY'

  if (landWidget) {
    setLandType(null)
    // `landed`: the door opened this page as the tab's first screen, so there is nothing in the tab to go Back to.
    setScreen({ id: landWidget.id, symAtOpen: sym, landed: true })
  }

  // Every page-open records the chart's symbol at that moment.
  const openWidgetScreen = useCallback((id) => {
    setScreen({ id, symAtOpen: groupSyms[chartWidget?.color || 'A'] || 'SPY' })
  }, [groupSyms, chartWidget?.color])

  // ⭐ THE TAP-TO-CHART LOOP (TradingView's watchlist behavior). A page that
  // shares the chart's color group retargets the chart when a row is tapped —
  // so the moment the chart's symbol moves while a page is open, return to the
  // chart to show it. A page on a DIFFERENT color group never moves the
  // chart's symbol, so it stays open — correct by construction, no widget-type
  // list to maintain. (Render-time state adjustment, same pattern as the
  // pending-watchlist open below.)
  if (!tablet && screen && sym !== screen.symAtOpen) {
    setScreen(null)
  }

  // Tablet lands with the companion panel already useful: the first watchlist
  // widget docks itself once the layout hydrates (once — closing it sticks).
  // Same render-time adjustment pattern as the rules above.
  const [panelAutoOpened, setPanelAutoOpened] = useState(false)
  const firstWatchlist = (widgets || []).find((w) => w.type === 'watchlist')
  if (tablet && !panelAutoOpened && firstWatchlist && screen === null) {
    setPanelAutoOpened(true)
    setScreen({ id: firstWatchlist.id, symAtOpen: sym })
  }
  const tf = chartWidget?.opts?.tf || 'D'

  /* MOB-REVIEW · the transport control for an in-progress review.
   *
   * ⛔ It renders ONLY when a review session exists. A chart opened from search
   * or a deep link has no ordered set behind it, and a "1 / 1" chip there would
   * be furniture pretending to be context. */
  const review = useReviewSession(groupSyms?.[color] || null, { tf })
  const [feedOpen, setFeedOpen] = useState(false)
  // Placement probe: `?navprobe=rail|pill|edge` forces a variant with a synthetic
  // position so the three candidates can be MEASURED on hardware against the real
  // chart. Never reachable without the param.
  const navProbe = (() => {
    try {
      const v = new URLSearchParams(window.location.search).get('navprobe')
      return NAV_VARIANTS.includes(v) ? v : null
    } catch { return null }
  })()
  const opts = chartWidget?.opts || null

  // Settings ride the SAME per-widget blob the desktop main tab edits.
  // ⛔ Unless the member's MAIN chart is one of that widget's tabs, or sits in another widget's tab ("Use as my main
  // chart"): then its settings live there, and are read and written there, as every other surface does. Only on the
  // /charts board (it alone hands `chooseMainChart`): the scanner's phone chart is handed the main chart by its host.
  const mainRaw = defaultWidgetPrefs.charts_default_chart_widget
  const mainInTab = useMemo(() => {
    if (!chooseMainChart) return false
    const at = locateOwnChartSettings({ widgets: widgets || [] }, mainRaw)
    return !!at && (at.tabIndex != null || !!at.wtabId)
  }, [widgets, mainRaw, chooseMainChart])
  const stored = (mainInTab ? resolveOwnChartSettingsSource({ widgets }, mainRaw) : opts?.settings) || null
  const handleStore = useCallback((next) => {
    if (mainInTab) { writeMainChartSettings(next, { keyed: defaultWidgetPrefs, setPref, setPrefMerged }); return }
    if (!chartWidget) return
    onOptsChange(chartWidget.id, { ...(chartWidget.opts || {}), settings: next })
  }, [chartWidget, onOptsChange, mainInTab, defaultWidgetPrefs, setPref, setPrefMerged])
  // Resolved settings for the sheets (chart type, MA slots). Same memoized
  // resolution ChartPane runs internally — the duplicate call costs nothing.
  const { cs, write } = useChartSurfaceSettings({ stored, onStore: handleStore, chartsTheme, sym })

  // ── P14b: the compare door's chart API ───────────────────────────────────
  // CompareSymbolsPanel finds its chart through the workspace's `chartApiById`, which on
  // desktop is filled by each ChartWidget. The phone composes ChartPane directly (never
  // ChartWidget), so nothing registered and the panel could never reach a phone chart. This
  // registers the SAME compare surface ChartWidget does (get/set comparison, percent scale,
  // group-only), written through this shell's own settings sink, so the panel works unchanged.
  // No `agent` field: the AI host skips entries without one, exactly as before.
  const csRef = useRef(cs)
  csRef.current = cs
  const writeRef = useRef(write)
  writeRef.current = write
  // ⭐ A1.2 — the ƒx sheet's hide / show / remove land on the SAME Undo stack the chart's
  // StockChart toasts from (`chart:<widgetId>`, ChartPane's key), so the phone gets the
  // "RSI hidden · Undo" toast too.
  const historyUserId = useHistoryUserId()
  const writeFromIndicatorSheet = useCallback((next) => {
    if (chartWidget?.id) {
      try {
        recordIndicatorChange(`chart:${chartWidget.id}`, cs, next, { userId: historyUserId, sym, labelOf: indicatorLabelFor, origin: chartWidget.id })
      } catch { /* recording never blocks a write */ }
    }
    write(next)
  }, [chartWidget?.id, cs, historyUserId, sym, write])
  const chartWidgetId = chartWidget?.id || null
  useEffect(() => {
    if (!chartApiById || !chartWidgetId) return undefined
    const persist = (patch) => writeRef.current({ ...csRef.current, ...patch, preset: 'custom' })
    chartApiById.current.set(chartWidgetId, {
      getComparison: () => (Array.isArray(csRef.current?.comparisonSymbols) ? csRef.current.comparisonSymbols : []),
      setComparison: (arr) => persist({ comparisonSymbols: arr }),
      getPercentScale: () => !!csRef.current?.percentScale,
      setPercentScale: (on) => persist({ percentScale: !!on, logScale: false }),
      getHideBase: () => !!csRef.current?.compareHideBase,
      setHideBase: (on) => persist({ compareHideBase: !!on }),
    })
    return () => { chartApiById.current.delete(chartWidgetId) }
  }, [chartApiById, chartWidgetId])

  const handleTf = useCallback((code) => {
    if (!chartWidget || code === tf) return
    onOptsChange(chartWidget.id, { ...(chartWidget.opts || {}), tf: code })
  }, [chartWidget, tf, onOptsChange])
  // The timeframe sheet's "+ Custom interval": the desktop's ChartPane.addCustomTf on the phone (save the code into
  // header.customTimeframes, then switch to it), so a phone-built interval joins the list every surface reads.
  // ⛔ ONE write when the settings live on this widget: settings and timeframe both ride `chartWidget.opts`, and two
  // back-to-back onOptsChange calls built from the same opts would let the second drop the first's new list.
  const customTfs = useMemo(() => (Array.isArray(cs?.header?.customTimeframes) ? cs.header.customTimeframes : []), [cs])
  const addCustomTf = useCallback((code) => {
    if (!chartWidget || !code) return
    const next = customTfs.includes(code) ? null
      : { ...cs, header: { ...(cs?.header || {}), customTimeframes: [...customTfs, code] }, preset: 'custom' }
    if (next && !mainInTab) {
      onOptsChange(chartWidget.id, { ...(chartWidget.opts || {}), settings: next, ...(code !== tf ? { tf: code } : {}) })
      return
    }
    if (next) write(next)
    handleTf(code)
  }, [chartWidget, customTfs, cs, mainInTab, onOptsChange, tf, write, handleTf])

  // ── Range tabs (top-tier audit #7): 1D 1W 1M 3M YTD 1Y 5Y All ─────────────
  // A range is an interval plus a window (components/chart/rangeTabs.js). On the interval already drawn the loaded
  // rows are reframed at once (StockChart's date-nav `frameRange`: no fetch, one paint); otherwise the interval
  // switches and the chart frames the range's window on the switch itself (`rangeFrameRef`, read by the same settling
  // guard every timeframe switch uses), so the new interval's first paint is already the range: never a default frame
  // first and the range after it. The last range picked is remembered on this device.
  const dateNavRef = useRef(null)
  const barsApiRef = useRef(null) // the last chart api, kept past the chart's own unmount for the offline copy below
  const onDateNavApi = useCallback((api) => { dateNavRef.current = api; if (api) barsApiRef.current = api }, [])
  // The phone app's offline copy of this chart (lib/offlineSnapshot.js; a no-op without `offline-snapshot`).
  // Registered once and read through refs: the copy kept on leaving the chart is taken at unmount, never mid-switch
  // (a symbol switch's commit can still hold the last symbol's candles).
  const offlineChartRef = useRef(null)
  offlineChartRef.current = { symbol: sym, tf }
  useEffect(() => registerOfflineChart(() => ({ ...offlineChartRef.current, bars: barsApiRef.current?.barsTail?.(300) || [] })), [])
  const rangeFrameRef = useRef(null)
  const [rangeKey, setRangeKey] = useState(() => loadRange())
  const shownRange = activeRange(rangeKey, tf)
  const shownRangeRef = useRef(shownRange)
  useEffect(() => { shownRangeRef.current = shownRange }, [shownRange])
  const pickRange = useCallback((key) => {
    const plan = planRange(key, tf)
    if (!plan) return
    saveRange(plan.key)
    setRangeKey(plan.key)
    if (!plan.switchTf) {
      dateNavRef.current?.frameRange?.(plan.key)
      return
    }
    rangeFrameRef.current = { key: plan.key, tf: plan.tf, at: performance.now() }
    handleTf(plan.tf)
  }, [tf, handleTf])

  // ── Touch scrub + double-tap fit (top-tier audit #6) ─────────────────────
  // The bar under a scrubbing finger rides a store only the symbol strip reads (scrubReadout.js), so a scrub never
  // re-renders this shell. A double-tap on the plot fits the view: the range's window when a range is shown, else the
  // timeframe's default (Reset view).
  const [scrubStore] = useState(createScrubStore)
  const onTouchScrub = useCallback((bar) => { scrubStore.set(bar) }, [scrubStore])
  useEffect(() => { scrubStore.set(null) }, [sym, tf, scrubStore])
  const onPlotDoubleTap = useCallback(() => {
    const api = dateNavRef.current
    if (!api) return
    api.resetView?.()
    if (shownRangeRef.current) api.frameRange?.(shownRangeRef.current)
    haptic('light')
  }, [])

  // Full screen: the chart takes the whole screen (CSS, every device). Where the browser can (Android Chrome), the
  // page also goes full screen and asks for landscape; leaving the browser's full screen (back, a swipe) leaves ours.
  // In the phone app (uct-ios v11 `orientation`) the app turns the screen to landscape itself (a WebView refuses the
  // Fullscreen API and the orientation lock), and lets go on exit, on leaving the chart and when the app is put away.
  const toggleFullscreen = useCallback(() => {
    const d = typeof document !== 'undefined' ? document : null
    if (fullscreen) { setFullscreen(false); return }
    setFullscreen(true)
    if (hasNativeCapability('orientation')) { lockLandscape(); return }
    try {
      const el = d?.documentElement
      if (d?.fullscreenEnabled && !d.fullscreenElement && typeof el?.requestFullscreen === 'function') {
        Promise.resolve(el.requestFullscreen({ navigationUI: 'hide' }))
          .then(() => { try { return window.screen?.orientation?.lock?.('landscape')?.catch?.(() => {}) } catch { return null } })
          .catch(() => { /* refused: the CSS full screen stands alone */ })
      }
    } catch { /* no Fullscreen API (iOS): the CSS full screen stands alone */ }
  }, [fullscreen])
  useEffect(() => {
    if (!fullscreen) return undefined
    const d = document
    const onFs = () => { if (!d.fullscreenElement) setFullscreen(false) }
    d.addEventListener('fullscreenchange', onFs)
    const inApp = hasNativeCapability('orientation')
    const onHidden = () => { if (d.visibilityState === 'hidden') setFullscreen(false) }
    if (inApp) d.addEventListener('visibilitychange', onHidden)
    return () => {
      d.removeEventListener('fullscreenchange', onFs)
      if (inApp) { d.removeEventListener('visibilitychange', onHidden); unlockOrientation() }
      try { window.screen?.orientation?.unlock?.() } catch { /* not locked */ }
      try { if (d.fullscreenElement) Promise.resolve(d.exitFullscreen?.()).catch(() => {}) } catch { /* already out */ }
    }
  }, [fullscreen])

  // ── The joystick hub's Chart controller (§3.5) ───────────────────────────
  // Mounted HERE, right after `handleTf`, because that is the setter it drives: the hub's tap,
  // double-tap and timeframe scrub all resolve through the page's own writer rather than a second
  // path into `opts.tf`. `customTfs` is the SAME expression MobileTfSheet is given below, so the
  // gesture and the picker step the same ladder. Everything it mounts is gated on
  // `useHubEligible` inside `hubMount`, so on a desktop or in a bare test render it is nothing.
  // ⭐ D-01 — the hub's Draw bubble, through `StockChart`'s own toolbar API.
  //
  // ⛔ NOT `expandDrawToolbar()`. That door (the Tools sheet's "Draw on chart", below) REVEALS the
  // drawbar and arms nothing, which is the whole reason D-01 was deferred: on a fan, a bubble that
  // opens a toolbar is not the action "Draw". `selectTool` is the same door with the arm attached
  // and it RETURNS FALSE rather than no-opping (unknown tool id, or a read-only mount), so the
  // seam can say it did nothing instead of appearing to work.
  //
  // ⛔ TRENDLINE IS THE TOOL THE ROW NAMES — deferred.md D-01 is titled "Draw (trendline tool)"
  // and master-spec v1.1 §241 reads "Draw (trendline tool active)". It is not a default chosen
  // here.
  const drawTrendline = useCallback(() => (
    toolbarApiRef.current?.selectTool?.('trendline') === true
  ), [])

  const chartHub = useChartHubSection({
    tf,
    symbol: sym,
    customTfs: Array.isArray(cs?.header?.customTimeframes) ? cs.header.customTimeframes : [],
    onTf: handleTf,
    onDraw: drawTrendline,
    guest: embedded, // one card on another page: that page's own joystick actions come first
  })

  const handleSymbolPick = useCallback((s) => {
    const raw = String(s || '').trim()
    if (!raw) return
    // Theme-index pseudo-tickers ("$IDX:<slug>") carry a lowercase slug —
    // uppercase only real symbols. (pushRecent refuses synthetics itself.)
    const t = raw.startsWith('$') ? raw : raw.toUpperCase()
    setGroupSym(color, t)
    // The phone app's long-press icon menu shows the last 2 viewed symbols (owner decision D4; the shell keeps real
    // tickers only, at most 2). A no-op in a browser.
    setQuickActionSymbols(pushRecent(t))
    systemSearch('viewed', t) // uct-ios v13: it joins the phone's search (Spotlight / launcher shortcuts); a no-op elsewhere
    setSheet(null)
  }, [color, setGroupSym])
  // Swipe the symbol strip (Lane Y5 / X9): a review walks its own set; otherwise the watchlist the member last had
  // on screen (lib/watchlistOrder.js), else Flagged. Same door as a search pick, so recents and the app menu follow.
  const { flagged: flaggedSyms } = useFlagged()
  const onStripSwipe = useCallback((step) => {
    if (review.position.total > 0) {
      const t = step > 0 ? review.next() : review.prev()
      if (t) { setGroupSym(color, t); haptic('selection') }
      return
    }
    const order = watchlistOrder().length ? watchlistOrder() : Array.from(flaggedSyms || [])
    const t = stepThrough(order, groupSyms?.[color], step)
    if (t) { handleSymbolPick(t); haptic('selection') }
  }, [review, setGroupSym, color, flaggedSyms, groupSyms, handleSymbolPick])
  // ...and on arrival, so an app whose menu was emptied (a sign-out) gets this member's recents back.
  useEffect(() => { setQuickActionSymbols(listRecents()) }, [])

  // ChartPane's openSettings reads its opener off an event's `currentTarget`
  // (the gear hands it the click); give it the sheet's toolbar door the same way.
  const openSettings = useCallback(() => {
    const door = sheetOpenerRef.current
    paneRef.current?.openSettings(door && door.isConnected ? { currentTarget: door } : undefined)
  }, [])
  const browseLibrary = useCallback(() => { toolbarApiRef.current?.openIndicatorLibrary?.() }, [])
  // ⭐ 2026-11-17 — the sheet's first row. The chart's own Create Indicator door (the dock, as a bottom
  // sheet here); where that door does not open (a chart that cannot be edited), the library, which
  // says why.
  // ⭐ 2026-12-02 — the search palette, the phone's door to it (a keyboard's is Ctrl/Cmd+K)
  const openSearch = useCallback(() => { try { toolbarApiRef.current?.openIndicatorPalette?.() } catch { /* read-only chart */ } }, [])
  const createIndicator = useCallback(() => {
    let opened = false
    try { opened = toolbarApiRef.current?.openCreateIndicator?.() === true } catch { opened = false }
    if (!opened) toolbarApiRef.current?.openIndicatorLibrary?.()
  }, [])
  // ⭐ 2026-12-09 — the same door, one tap, on the thumb-zone toolbar, for an account that may use it
  const createIndicatorAllowed = useCreateIndicatorAccess(useContext(AuthContext))
  // Tools → "Draw on chart": the discoverable door onto the drawing toolbar,
  // which starts collapsed on phone (clean canvas, a chevron nobody new would
  // find). Expands through the toolbar's own persisting setter.
  const drawOnChart = useCallback(() => { toolbarApiRef.current?.expandDrawToolbar?.() }, [])

  // Toolbar ƒx badge: live MA overlay slots (the `enabled` flag
  // MobileIndicatorSheet toggles) PLUS library indicators — an engine
  // instance's EXISTENCE is what "enabled" means there (chartDefaults's
  // instance model). Wave-3 crawl found the badge undercounting a chart
  // running RSI/MACD sub-panes. Wave 4: TOMBSTONES are not instances — a
  // toggled-off study leaves its off-marker in the array, and counting it
  // would show a badge for a study drawing nothing — and the carved-out
  // rows (Volume Profile) draw with no instance at all, so they count off
  // their settings slice.
  const indicatorCount = useMemo(() => {
    // ⛔ THROUGH `liveOverlayList`, so the badge counts what the CHART draws. A
    // moving average the member removed keeps its slot (the merge is positional —
    // see `chartDefaults`'s tombstone header) and would otherwise still be counted
    // here, which is the badge-counting-ghosts defect this block already guards
    // against for tombstoned instances two lines down.
    const mas = liveOverlayList(cs?.overlays).filter((o) => o?.enabled).length
    // ⭐ 2026-09-28 — the four default averages are `movingAverage` INSTANCES now
    // (`maAdoption.js`). A switched-off slot never badged, and a hidden average
    // still does not: an average counts while it draws; every other study keeps
    // counting by existence (hidden is declutter, not off).
    const studies = Array.isArray(cs?.indicatorInstances)
      ? cs.indicatorInstances.filter((i) => i && typeof i === 'object' && !isInstanceTombstone(i)
        && !(i.defId === MA_DEF_ID && i.hidden === true)).length
      : 0
    const carved = CARVED_OUT_ROWS.filter((r) => cs?.indicators?.[r.id]?.enabled === true).length
    return mas + studies + carved
  }, [cs])

  // Share chart image — TradingView's camera button, through the native iOS
  // share sheet (navigator.share with a file). The PNG comes from the SAME
  // takeScreenshot() recipe the desktop "Save to Notebook" uses, via the
  // toolbarApi bridge. Fallback where file-share is unsupported: a plain
  // download. A cancelled share sheet rejects with AbortError — swallowed.
  const handleShareSnapshot = useCallback(async () => {
    try {
      const blob = await toolbarApiRef.current?.getSnapshotBlob?.()
      if (!blob) return
      const file = new File([blob], `${sym}-${tf}.png`, { type: 'image/png' })
      if (typeof navigator !== 'undefined' && navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file] })
        return
      }
      await saveFileOrSay(blob, file.name)
    } catch { /* share cancelled / chart not ready — nothing to clean up */ }
  }, [sym, tf])

  // Tools → "Send to Journal" (O1): the desktop right-click menu's one-click action. Same
  // capture builder (chartJournalCapture) and the same shared send (last-active note,
  // else the inbox) as ChartWidget's handler; the line it returns is shown on the chart.
  const [journalToast, setJournalToast] = useState(null)
  useEffect(() => {
    if (!journalToast) return undefined
    const t = setTimeout(() => setJournalToast(null), 2400)
    return () => clearTimeout(t)
  }, [journalToast])
  const handleSendToJournal = useCallback(async () => {
    const capture = chartJournalCapture({ pane: paneRef.current, symbol: sym, tf, settings: csRef.current })
    setJournalToast(await sendCaptureToJournal('chart', capture))
  }, [sym, tf])

  // ★ Watchlist — the scan→tap→chart loop, one tap from the chart. Opens the
  // layout's first watchlist widget; with none saved, adds one and opens it as
  // soon as it hydrates into `widgets`.
  const watchlistWidget = useMemo(() => (widgets || []).find((w) => w.type === 'watchlist'), [widgets])
  const handleOpenWatchlist = useCallback(() => {
    if (watchlistWidget) { openWidgetScreen(watchlistWidget.id); return }
    setPendingWatchlistOpen(true)
    onAddWidget('watchlist')
  }, [watchlistWidget, onAddWidget, openWidgetScreen])

  /* THE LIST — the review's OWN set, as charts.
   *
   * ⚰️ THIS USED TO OPEN THE WATCHLIST WIDGET, and that was only ever right for
   * one of the five sources a review can have. A review entered from a scan or
   * a screener has no list surface on the phone at all, so the gesture showed an
   * UNRELATED watchlist when one happened to be in the layout and fell through
   * to the More sheet when one did not — a control labelled with the review's
   * position, opening something that is not the review.
   *
   * ⛔ ONE GESTURE, ONE ANSWER, WHATEVER THE SOURCE: `ReviewFeed` shows the
   * ordered set the review is actually walking. The watchlist page is unchanged
   * and still one tap away through its own widget — going BACK to it is a
   * different intent (leaving the review) from looking ACROSS the set. */
  const openReviewList = useCallback(() => { setFeedOpen(true) }, [])

  /* ⛔ THROUGH THE SESSION, never straight to the symbol. Tapping a card MOVES
   * THE REVIEW to that index, so the transport control's "12 / 47" and the chart
   * are the same fact; setting the symbol alone would leave the position chip
   * describing where the member used to be. */
  const goToReview = review.goTo
  const pickFromFeed = useCallback((index) => {
    const t = goToReview(index)
    if (t) setGroupSym(color, t)
    setFeedOpen(false)
  }, [goToReview, color, setGroupSym])
  // Render-time state adjustment (the you-might-not-need-an-effect pattern):
  // the moment the added watchlist hydrates into `widgets`, consume the pending
  // flag and open it — React re-renders before committing, no effect pass.
  if (pendingWatchlistOpen && watchlistWidget) {
    setPendingWatchlistOpen(false)
    setScreen({ id: watchlistWidget.id, symAtOpen: sym })
  }

  // Add-widget from the Tools sheet opens what you just added — the same
  // pending pattern, generalized: remember how many of that type existed at
  // tap time, and when a NEW one hydrates, open it as a page. (Adding a chart
  // is exempt: the shell binds the first chart; a page would be a mirror.)
  const [pendingAdd, setPendingAdd] = useState(null) // {type, count} at tap time
  const handleAddFromSheet = useCallback((t) => {
    if (t !== 'chart') {
      setPendingAdd({ type: t, count: (widgets || []).filter((w) => w.type === t).length })
    }
    onAddWidget(t)
  }, [widgets, onAddWidget])
  if (pendingAdd) {
    const ofType = (widgets || []).filter((w) => w.type === pendingAdd.type)
    if (ofType.length > pendingAdd.count) {
      setPendingAdd(null)
      setScreen({ id: ofType[ofType.length - 1].id, symAtOpen: sym })
    }
  }

  // A host outside /charts may add price lines for the symbol on show (chartHostOverlay.js):
  // the screener's phone sheet hosts this shell and adds the row's setup pivot.
  const hostOverlay = useContext(ChartHostOverlayContext)
  const hostPriceLines = hostOverlay?.priceLinesFor?.(sym) || null
  // ROUND-3 #7 (lane CH): bar replay on the phone chart. The same replay props ChartWidget hands StockChart, from the
  // workspace's one shared replay (usePhoneReplay.js); `props` changes only when the replay does.
  const phoneReplay = usePhoneReplay(chartWidget?.id || null)
  const stockChartProps = useMemo(() => ({
    ...(hostPriceLines?.length ? { priceLines: hostPriceLines } : {}),
    chartId: chartWidget?.id || null,
    toolbarApiRef,
    // Clean canvas by default on phone: the drawing toolbar starts collapsed
    // (chevron to expand) unless this browser has explicitly chosen otherwise.
    toolbarDefaultCollapsed: true,
    // The » back-to-live chip when panned into history (phone/tablet only).
    showGoLive: true,
    // Wave 8: drawing tools present as MobileDrawBar (labeled bottom strip);
    // the desktop ChartToolbar hides entirely on this shell.
    mobileDrawBar: true,
    // Phase 10 — the clean canvas. ChartPane force-enables these for the
    // desktop workspace; the spread order lets the shell take them back:
    // the symbol strip already shows the live price, so the legend becomes
    // what it is on TradingView mobile — a crosshair INSPECTION tool, not
    // permanent furniture — and the TC2000 range bar stays desktop (the TF
    // sheet owns timeframes here).
    verticalLegend: false,
    alwaysShowLegend: false,
    showRangeSelector: false,
    // Lane Y5 (plan P0): the watermark is the symbol and timeframe only, small and at most 6% opacity, in the
    // top-left corner of the price scale's top margin, never over the candles (COMPACT_WATERMARK). Phone and iPad
    // shell alike: the touch tier's acceptance is opacity ≤ 0.08.
    watermarkCompact: true,
    // Wave 10: tap a study's legend chip → its mobile editor (TradingView's
    // tap-the-legend-name). Stable callback, so the memo key stays the widget.
    onLegendStudyTap: legendStudyTap,
    // Top-tier audit #6 / #7: a hold scrubs (the menu is the chart's ⋯ door), a double-tap fits, range tabs frame.
    touchScrub: true,
    onTouchScrub,
    onPlotDoubleTap,
    rangeFrameRef,
    onDateNavApi,
    ...(phoneReplay.props || {}),
  }), [chartWidget?.id, legendStudyTap, hostPriceLines, onTouchScrub, onPlotDoubleTap, onDateNavApi, phoneReplay.props])

  // The widget page's shared pieces (used by BOTH presentations):
  // phone = full-screen overlay with a back button; tablet = docked panel with
  // a close ✕. Same WidgetHost mount either way — `merged` keeps the desktop
  // drag/close bar (with its accidental-remove ✕) off touch; removal is the
  // deliberate trash button in the header.
  const pageBody = screenWidget && (
    <div className={styles.screenBody}>
      <WidgetHost
        key={screenWidget.id}
        widget={screenWidget}
        merged
        onRemove={() => { onRemove(screenWidget.id); setScreen(null) }}
        onColorChange={(c) => onColorChange(screenWidget.id, c)}
        onOptsChange={(o) => onOptsChange(screenWidget.id, o)}
      />
    </div>
  )
  const pageTrash = screenWidget && (
    <button
      type="button"
      className={styles.screenAction}
      aria-label={`Remove ${MENU_LABEL[screenWidget.type] || screenWidget.type} from layout`}
      onClick={() => { onRemove(screenWidget.id); setScreen(null) }}
    >
      <UIcon name="trash" size={16} gold={false} />
    </button>
  )

  return (
    <div
      className={`${wsStyles.mobileWorkspace} ${styles.shell} ${tablet ? styles.tabletShell : ''} ${fullscreen ? styles.fullscreen : ''}`}
      data-testid="mobile-charts-app"
      data-shell-mode={tablet ? 'tablet' : 'phone'}
      data-chart-fullscreen={fullscreen ? '' : undefined}
      data-chart-embedded={embedded ? '' : undefined}
      data-charts-theme={chartsTheme}
    >
      {chartHub.hubMount}
      {chartWidget ? (
        <>
          <div className={styles.chartCol}>
          <MobileSymbolStrip sym={sym} onOpenSearch={() => setSheet('symbol')} tf={tf} onOpenTf={() => setSheet('tf')} onSwipe={onStripSwipe} scrubStore={scrubStore} appMenu={!embedded} />
          <div className={styles.chartArea}>
            {(review.position.total > 0 || navProbe) && (
              <ReviewNavControl
                variant={navProbe || 'pill'}
                label={navProbe ? '12 / 47' : review.position.label}
                sourceLabel={review.session?.label || ''}
                canPrev={navProbe ? true : review.position.canPrev}
                canNext={navProbe ? true : review.position.canNext}
                onPrev={() => { const t = review.prev(); if (t) setGroupSym(color, t) }}
                onNext={() => { const t = review.next(); if (t) setGroupSym(color, t) }}
                onOpenList={openReviewList}
              />
            )}
            <div className={styles.paneWrap} ref={chartTouchRef} data-chart-touch-area="">
              <ChartPane
                ref={paneRef}
                sym={sym}
                tf={tf}
                onSymbolChange={handleSymbolPick}
                onTfChange={handleTf}
                density="mini"
                showTfBar={false}
                stored={stored}
                onStore={handleStore}
                chartId={chartWidget.id}
                chartsTheme={chartsTheme}
                stockChartProps={stockChartProps}
              />
            </div>
            {/* The live region stays mounted and only its text changes: a region inserted already
                holding its words is not announced by many screen readers. The pill inside it is the
                visible toast. */}
            <div role="status" data-testid="journal-send-status">
              {journalToast && <span className={wsStyles.flagToast}>{journalToast}</span>}
            </div>

            {/* Phone: the widget page is a full-screen overlay OVER the chart
                (it never unmounts — returning is instant). */}
            {!tablet && screenWidget && (
              <div className={`${styles.widgetScreen}${screen.landed ? '' : ` ${styles.widgetScreenPushed}`}`} data-widget-screen="">
                <div className={styles.screenHeader}>
                  <button type="button" className={styles.screenBack} onClick={() => setScreen(null)}>
                    <UIcon name="chevronRight" size={15} gold={false} style={{ transform: 'rotate(180deg)' }} />
                    Chart
                  </button>
                  <span className={styles.screenTitle}>{MENU_LABEL[screenWidget.type] || screenWidget.type}</span>
                  {pageTrash}
                </div>
                {pageBody}
              </div>
            )}
          </div>
          <MobileRangeTabs active={shownRange} onPick={pickRange} />
          <MobileChartToolbar
            onOpenType={() => setSheet('type')}
            onOpenIndicators={(e) => openSheetFrom('indicators', e)}
            onOpenWatchlist={embedded ? null : handleOpenWatchlist}
            onOpenMore={(e) => openSheetFrom('more', e)}
            indicatorCount={indicatorCount}
            onCreateIndicator={createIndicatorAllowed ? createIndicator : null}
            fullscreen={fullscreen}
            onToggleFullscreen={toggleFullscreen}
          />
          </div>

          {/* Tablet: the same page DOCKS beside the chart — TradingView-iPad
              style. Tapping a watchlist row retargets the chart NEXT TO it
              (the tap-to-chart bounce is phone-only; nothing here covers the
              chart). ✕ closes the panel; ★ or the Tools sheet reopens it. */}
          {tablet && screenWidget && (
            <aside className={styles.sidePanel} aria-label={MENU_LABEL[screenWidget.type] || screenWidget.type}>
              <div className={styles.screenHeader}>
                <span className={styles.panelTitle}>{MENU_LABEL[screenWidget.type] || screenWidget.type}</span>
                {pageTrash}
                <button
                  type="button"
                  className={styles.screenAction}
                  aria-label="Close panel"
                  onClick={() => setScreen(null)}
                >
                  <UIcon name="x" size={15} gold={false} />
                </button>
              </div>
              {pageBody}
            </aside>
          )}
        </>
      ) : (
        /* Only while the member's board is still loading (D4: a loaded board without a chart shows the default one). */
        <div className={styles.empty} aria-busy="true" />
      )}

      {/* ⛔ MOUNTED ONLY WHILE OPEN, and only with a session behind it. Each card
          can hold a live chart; a feed rendered closed would be N charts nobody
          asked for, which is the exact budget this surface exists to respect. */}
      {feedOpen && review.session && (
        <ReviewFeed
          session={review.session}
          tf={tf}
          onOpen={pickFromFeed}
          onClose={() => setFeedOpen(false)}
        />
      )}

      <MobileSymbolSheet open={sheet === 'symbol'} onClose={closeSheet} onPick={handleSymbolPick} className={sheetTheme} economic />
      <MobileTfSheet
        open={sheet === 'tf'}
        onClose={closeSheet}
        tf={tf}
        onTf={handleTf}
        customTfs={customTfs}
        onAddCustom={addCustomTf}
        className={sheetTheme}
      />
      <MobileChartTypeSheet
        open={sheet === 'type'}
        onClose={closeSheet}
        chartType={selectedTypeKey(cs)}
        onPick={(t) => write({ ...cs, ...chartTypePatch(t), preset: 'custom' })}
        className={sheetTheme}
      />
      <MobileIndicatorSheet
        open={sheet === 'indicators'}
        onClose={closeSheet}
        cs={cs}
        onWrite={writeFromIndicatorSheet}
        historyKey={chartWidget?.id ? `chart:${chartWidget.id}` : null}
        historyUserId={historyUserId}
        onBrowseLibrary={browseLibrary}
        onCreateIndicator={createIndicator}
        onOpenSearch={openSearch}
        onOpenSettings={openSettings}
        onEditMadeIndicator={editMadeIndicator}
        className={sheetTheme}
        initialEditing={sheetEditing}
      />
      <MobileAlertSheet open={sheet === 'alert'} onClose={closeSheet} sym={sym} className={sheetTheme} />
      <MobileLayoutsSheet
        open={sheet === 'layouts'}
        onClose={closeSheet}
        mine={layoutsMine}
        prebuilt={layoutsPrebuilt}
        active={layoutsActive}
        isAdmin={isAdmin}
        loading={layoutsLoading}
        savedFlash={layoutsSavedFlash}
        onApply={onApplyLayout}
        onApplyUctDefault={onApplyUctDefault}
        onSaveCurrent={onSaveLayout}
        onSaveAs={onSaveLayoutAs}
        onDelete={onDeleteLayout}
        onRestored={onLayoutRestored}
        className={sheetTheme}
      />
      <MobileMoreSheet
        open={sheet === 'more'}
        onClose={closeSheet}
        sym={sym}
        widgets={otherWidgets}
        onOpenWidget={openWidgetScreen}
        onAddWidget={embedded ? undefined : handleAddFromSheet}
        onOpenLayouts={embedded ? undefined : () => setSheet('layouts')}
        activeLayoutName={layoutsActive?.name || null}
        onOpenBoards={() => setSheet('boards')}
        activeBoardName={_activeBoard ? tracingLabel(_activeBoard) : null}
        onOpenSettings={openSettings}
        onSetAlert={() => setSheet('alert')}
        onShareSnapshot={handleShareSnapshot}
        onSendToJournal={chartWidget ? handleSendToJournal : undefined}
        onDrawOnChart={drawOnChart}
        onEnterMultiChart={onEnterMultiChart}
        onOpenCompare={chartWidget && chartApiById ? () => setCompareOpen(true) : undefined}
        onOpenVersionHistory={versionHistoryAvailable ? onOpenVersionHistory : undefined}
        onOpenCompany={() => setSheet('company')}
        onOpenReplay={chartWidget && phoneReplay.start ? () => setSheet('replay') : undefined}
        replayActive={phoneReplay.active}
        className={sheetTheme}
      />
      <MobileReplaySheet
        open={sheet === 'replay'}
        onClose={closeSheet}
        active={phoneReplay.active}
        cutoff={phoneReplay.cutoff}
        onStart={phoneReplay.start}
        onExit={phoneReplay.exit}
        className={sheetTheme}
      />
      <MobileCompanySheet
        open={sheet === 'company'}
        onClose={closeSheet}
        sym={sym}
        onPickSymbol={(t) => { setGroupSym(color, t) }}
        className={sheetTheme}
      />
      {compareOpen && (
        <CompareSymbolsPanel
          chartApiById={chartApiById}
          activeChartRef={activeChartRef}
          onClose={() => setCompareOpen(false)}
        />
      )}
      <MobileBoardsSheet
        open={sheet === 'boards'}
        onClose={closeSheet}
        sym={sym}
        className={sheetTheme}
      />
    </div>
  )
}
