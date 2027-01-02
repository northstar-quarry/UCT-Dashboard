import { WidgetDockContext } from '../density/widgetDock'
import { lazy, Suspense, useCallback, useContext, useEffect, useId, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { BoardVisibilityContext, boardHiddenNow, useLayerBoard, whileBoardShown } from '../../../components/chart/boardVisibility'
import { useNavigate } from 'react-router-dom'
import { isHiddenDeskKey } from '../deskKeyGate'
import ChartPane from '../../../components/chart/pane/ChartPane'
import useChartSurfaceSettings from '../../../components/chart/pane/useChartSurfaceSettings'
import { useWorkspace } from '../WorkspaceContext'
import { HostWidgetsContext } from '../hostWidgets'
import { BoardChartsContext } from '../boardCharts'
import { ChartHostOverlayContext } from './chartHostOverlay'
import useWatchlistAlerts from '../../../hooks/useWatchlistAlerts'
import { alertRefusal, REFUSAL_MS } from '../../../lib/priceAlert'
import usePreferences from '../../../hooks/usePreferences'
const CHART_WIDGET_PREF_KEYS = ['chart_templates']
import { chartTemplateSettings } from '../../../components/chart/chartTemplateApply'
import UIcon from '../../../components/ui/UIcon'
import { useWidgetLook } from '../density/WidgetSettingsSection'
import LeverageInverseControl from './LeverageInverseControl'
import ViewHoldingsControl from './ViewHoldingsControl'
import { chartLookTheme } from '../matchChartLook'
import { publishChartLink } from '../chartLink'
import ChartDateNav from './ChartDateNav'
import { WidgetChromeContext } from '../widgetChromeContext'
import { useChartSingleStockEtfs as useSingleStockEtfs } from '../../../components/chart/restedReaders'
import { sideAfterDraw } from '../../../components/chart/sideAfterDraw'
import { singleStockEtfsKey, singleStockEtfsFetcher } from '../../../hooks/singleStockEtfsKey'
import { useSymbolResource } from '../../../lib/symbolResourceWarm'
import useEtfSymbols from '../../../hooks/useEtfSymbols'
import ChartDetailDock from './ChartDetailDock'
import { normalizeDock } from './chartDock'
import { chartFeaturesOf, addFeature, removeFeature, setFeatureOpen } from './chartFeatures'
import styles from '../ChartsWorkspace.module.css'
import { useWidgetShotSource } from '../share/widgetShotContext'
import { tfWords } from '../share/tfWords'
import ChartTabStrip from './ChartTabStrip'
import { prefetchReplayTimeframes, prefetchAllTimeframes, keepTails } from '../../../utils/barsWarm'
import { whenFirstChartPainted } from '../../../lib/firstChartPaint'
import { noteTfPress, habitualTfs } from '../../../components/chart/tfHabit'
import { usePressedTf } from './usePressedTf'
import { useLatestCallback } from '../../../components/chart/latestCallback'
import { menusOfPage } from '../../../components/chart/menusOf'
import { createReplaySeat } from '../../../components/chart/replaySeat'
import { isTopmostLayer } from '../../../lib/topLayer'
import { registerShortcuts } from '../../command/shortcutRegistry'
import { chartCanvasColor } from '../../../components/chart/pane/headerChrome'
import { useGroupTfSet } from '../groupTfStore'
import { TF_ORDER } from '../../../components/chart/keyboardShortcuts'
import { viewCacheTf, resolveShowExtended } from '../../../utils/viewSession'
import { fetchTf } from '../../../components/chart/timeframes'
import { getBarStore } from '../../../data/barStore/index'
import { chartKeyFor } from '../../../components/chart/useBarSnapshotBars'
import { pressLeftWorkOn, pressDateSwapOn } from '../../../components/chart/pressSwitch'
import { stayOn } from '../../../lib/leftWork'
import { BARSTORE } from '../../../components/chart/barStoreSwitch'
import { isAppVisible, onDeskHiddenChange } from '../../../lib/deskVisibility'
/** (P2) the native intraday keys a habitual timeframe's keep may hold (D / W / M are not lake-joined here) */
const KEEP_INTRADAY = new Set(['1', '5', '15', '30', '60'])
import useSymbolHandoff from '../../../hooks/useSymbolHandoff'
// lazy: the window is a WidgetHost, which imports this file
const EtfHoldingsPanel = lazy(() => import('./EtfHoldingsPanel'))
import PendingSwitchCue, { usePendingCue } from '../../../components/chart/PendingSwitchCue'
import { chartGroupKey } from '../../../hooks/handoffGroups'
import { PaintMemberContext, rowsLeftOfDate } from '../../../components/chart/paintLog'
import { windowReadRows, windowDrawnRows } from '../../../data/barStore/coverRows'
import { drawnWithLookback, pageWindowLookback } from '../../../data/barStore/windowLookback'
import { noteMemberDate } from '../../../components/chart/viewDate'
import { registerViewDate, takeRestoredViewDate } from '../../../lib/restoredView'
import { groupChartEntry, noteGroupChartWhileShown } from '../../../components/chart/groupViewDate'
import { createDateBoxNav, anchorFromViewFor } from './dateBoxNav'
import { afterPaint } from '../../../utils/afterPaint'
import { useDateWindowWarm } from '../../../components/chart/useDateWindowWarm'
import { createDateWarm, DATE_AHEAD_SPAN_AT } from '../../../components/chart/dateWarm'
import { restWarm } from './dateRest'
import { scanNeighborsFor } from '../../../components/chart/neighborFrames'
import { useDoubleBuffer, doubleBufferEligible, anchorOfKey } from '../../../components/chart/useDoubleBuffer'
import { ANCHOR_PRESENT, reportsBigMemory } from '../../../components/chart/doubleBuffer'
import { whenDateBarsIn } from '../../../components/chart/dateSwap'
import dbStyles from '../../../components/chart/doubleBuffer.module.css'
import { boardLayerProps, useLayerFocusFixup, useLayerRest } from '../../../components/chart/boardLayer'
import { LayerFrontFocusContext, LayerPaintContext } from '../../../components/chart/layerPaint'
import { LayerChoicesContext, createWidgetChoices } from '../../../components/chart/widgetChoices'
import { SWRConfig } from 'swr'
import { primeTypedIntent, tailTypedIntent } from './typedIntentPrime'
import { memHas } from '../../../utils/barsMemCache'
import {
  sanitizeChartTabs, chartTabList, addChartTab, closeChartTab,
  setActiveChartTab, renameChartTab, patchChartTab,
} from '../chartTabs'
import { buildWidgetEmbedAttrs } from '../../journal-2-0/lib/widgetEmbedCore'
import { kickSnapshotWarm } from '../../journal-2-0/lib/embedArchive'
import { sendCaptureToJournal } from '../../journal-2-0/lib/sendToJournal'
import { useWidgetDoor } from '../widgetDoors'
import { PanelSlotContext } from '../panelSlot'
import { chartJournalCapture } from './chartJournalCapture'
import CaptureMenu from '../../journal-2-0/components/CaptureMenu'
import { WORKSPACE_PICKER_TYPES, labelMap, catalogMeta } from '../../../widgets/registry'
import { nextGroup, isSuspendedGroup } from '../colorGroups'
import { resolveThemeColor } from '../../../lib/theme'
import { alertPriceText } from '../../../lib/alertPrice'
import useExtraGroupsEnabled from '../useExtraGroupsEnabled'
import { useUctHeaderScale, headerScaleFor } from '../uctHeaderSlot'

// Same widget roster + labels the workspace "Widgets ▾ → Add" menu uses, so the
// chart's right-click "Add widget" submenu never drifts from it.
/** (lane C, PR 1.5) How long a chart rests on a symbol and timeframe before its bar's other timeframes are warmed. */
export const TF_DWELL_MS = 300
/** ⭐ (2026-12-05) How long the chart rests on a symbol before the OTHER INTRADAY timeframes' whole histories are primed.
 *  Measured on production (random rows clicked 120-320 ms apart, and a harness count): the primes at TF_DWELL_MS were
 *  33-61 /api/hist requests for every symbol the member rested on for 300 ms, most of them for symbols already left,
 *  on the connection the next click's own bars need. D / W / M and the intraday TAIL pages (what a timeframe press's
 *  first frame reads) still go at TF_DWELL_MS; only the intraday DEPTH waits for a member who stays. */
export const TF_DEPTH_DWELL_MS = 1000
/** ⭐ (2026-12-01, the 40 ms scoreboard: a first 1m press from D waited 437 ms on the network) once the chart has settled, in
 *  idle time, the SHOWN symbol's intraday timeframes on its bar get their TAIL page (a few KB, the edge's tail cache), so a
 *  first press of any of them paints from the device; at most this many symbols a page load (each once). */
export const TAIL_WARM_SYMS_MAX = 40
const _tailWarmed = new Set()
/** Tests: forget the symbols warmed this page load. */
export function __resetTailWarmForTests() { _tailWarmed.clear() }
/** Tests: as if `n` other symbols had been tail-warmed this page load. */
export function __fillTailWarmForTests(n) { for (let i = 0; i < n; i++) _tailWarmed.add(`__T${i}`) }
const ADD_WIDGET_TYPES = WORKSPACE_PICKER_TYPES
const ADD_WIDGET_LABELS = labelMap('menu')
/** (owner, 2026-11-27) a pan or zoom of the front chart at a date moves the date once it has rested this long. */
const MEMBER_VIEW_REST_MS = 150
// the double buffer's layer slots: the front and one hidden layer
const DB_SLOTS = [0, 1]

// ⚡ (2026-12-14, the flip floor) THE WARMS A SYMBOL CHANGE ENDS ARE ABORTED AFTER THE PAINT, NOT IN THE PRESS.
// A symbol press's passive effects run inside the key's task (a discrete update flushes them in its commit), and an
// abort is not free: its listeners drop queued asks (barStore historyFeed), and an aborted in-flight ask settles, which
// frees its history-lake lane, which STARTS THE NEXT QUEUED REQUEST (lane _pump -> fetch) in the same task. Measured in
// the slow-PC CPU profiles (run v2p-20261214T0333Z, arrow flips at ~4x CPU): the tail warm's abort 1.9 ms in the key
// task, the lane's settle-and-start after it 2.2 ms, between the key and the pixels, drawing nothing.
// Nothing is asked under these signals any more once the effect is gone (`alive` false, timers cleared at once), so the
// abort only takes back what is queued or in flight: a frame later (utils/afterPaint: at once on a hidden page, never
// later than its backstop), and nothing on screen differs. `now`: the widget went (no press is waiting on a paint).
function abortAfterPaint(ctl, now = false) {
  if (!ctl || ctl.signal?.aborted) return
  const abort = () => { try { ctl.abort() } catch { /* gone */ } }
  if (now) abort()
  else afterPaint(abort)
}

// The chart capture (symbol, tf, visible range, merged settings) is built by ONE
// shared builder, also used by the touch shell's Tools sheet (MobileChartsApp).

// The whole chart shell — identity row, timeframe bar, meta strip, settings
// modal, focus surface, StockChart — is ChartPane. What is left here is the
// WORKSPACE: color groups, chart tabs, the crosshair bus, hotkey arbitration,
// the right-click menu and the workspace-only chrome (leverage picker, add-tab,
// Share to the Floor).


// A double-buffer layer's SWR config: a hidden layer's own polls and focus revalidation wait (isVisible, never
// isPaused: review of #2901, H2), as a hidden layer board's do. ⛔ NO provider (nor cache): the layer shares App.jsx's
// in-memory cache (journal-2-0/lib/formula/offlineNeverStoresComputed.test.js reads this mount's value).
function LayerSwrConfig({ vis, children }) {
  const value = useMemo(() => ({
    isVisible: () => !boardHiddenNow(vis) && (typeof document === 'undefined' || document.visibilityState !== 'hidden'),
    use: sideAfterDraw(vis),   // (2026-12-30) while hidden, the header's small reads leave after the drawing (chart/sideAfterDraw.js)
  }), [vis])
  return <SWRConfig value={value}>{children}</SWRConfig>
}

// A double-buffer layer's crosshair subscription (ChartWidget's own rule, on the LAYER's handle): skip the widget's own
// broadcasts, take nothing while the layer is hidden, clear a drawn one at its hide. Re-made only when that layer's
// symbol changes, so a flip (which changes neither layer's symbol) re-subscribes no chart.
function useLayerCrosshair(crosshairBus, widgetIdRef, vis, layerSym) {
  return useCallback((cb) => {
    if (!crosshairBus) return () => {}
    let drawn = false
    const off = crosshairBus.subscribe(({ sourceId, payload }) => {
      if (sourceId === widgetIdRef.current) return
      if (boardHiddenNow(vis)) return
      drawn = payload != null
      cb(payload)
    })
    const offVis = vis.subscribe(() => { if (drawn && boardHiddenNow(vis)) { drawn = false; cb(null) } })
    return () => { offVis(); off() }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- layerSym: a symbol switch re-subscribes (StockChart clears)
  }, [crosshairBus, widgetIdRef, vis, layerSym])
}

export default function ChartWidget({ color, opts, onOptsChange, chartId = null }) {
  const ws = useWorkspace()
  const { groupSyms, groupSymsStore, setGroupSym, setGroupTf, registerGroupTf, pressChartTf, crosshairBus, chartsTheme, activeChartRef, chartApiById, periodSortMode, onPeriodSelected: wsOnPeriodSelected, onPeriodCancel: wsOnPeriodCancel, replayCutoff, exitReplay, startMarker, startMarkerStyle, replayArmPick, onReplayCutoffPicked: wsOnReplayCutoffPicked, onReplayPickCancel: wsOnReplayPickCancel, floatNewWidget, applyThemeToAllCharts, applyThemeToAllWidgets, countOtherCharts, applyAppearanceToOtherCharts, canOpenCompare, matchChart, setMatchChart, markDay, markDayColor, replayWarmIntraday, showReplayExit } = ws
  // ⭐ (owner 12-08) the replay step bar: the day shown (`replayCutoff`) moves per step; the day the windows were fetched
  // to (`replayLoad`) moves only past an intraday window, and the day the replay started at (`replayOrigin`) never.
  // Everything that LOADS, warms or re-frames keys on the load / origin day, so a step is a re-filter of held bars.
  const { replayLoadCutoff, replayOrigin, replayPlayId, replaySpeed, stepReplayTo, setReplayPlayId, setReplaySpeed, openReplay, startReplayAt } = ws
  const replayLoad = replayCutoff ? (replayLoadCutoff || replayCutoff) : null
  const replayWarmDay = replayCutoff ? (replayOrigin || replayLoad) : null
  const navigate = useNavigate()
  // T3 integrated header: non-null only for a single chart on the /charts board grid.
  const widgetChrome = useContext(WidgetChromeContext)
  const host = useContext(HostWidgetsContext)   // a page's own widget types, in "Add widget" too; null on /charts
  const { createAlert } = useWatchlistAlerts()
  // Imperative handle on the pane: the right-click menu opens its settings
  // modal, and the leverage picker routes its symbol change through it so the
  // chart refocuses exactly as a search pick does.
  const paneRef = useRef(null)
  // The earnings panel's "Show on chart": the Time Navigator's own jump, one stable function (no re-render).
  const goToDateRef = useRef((ms) => paneRef.current?.goToDate?.(ms))

  // ── Multi-tab context ───────────────────────────────────────────────────────
  // A Chart widget can hold multiple INDEPENDENT chart profiles as tabs. Tab 0
  // ("main") uses the global chart_settings exactly like a tab-less widget always
  // has; extra tabs each carry their own settings/tf/color-group, fully isolated.
  // `activeColor`/`activeTf`/the active settings blob below drive everything the
  // rendered chart reads, and every settings write is routed to the active tab.
  const { tabs: extraTabs, active: activeTabIdx } = sanitizeChartTabs(opts)
  const isMainTab = activeTabIdx === 0
  const activeExtra = isMainTab ? null : (extraTabs[activeTabIdx - 1] || null)
  // COV-10 remainder: an extra tab stored on group E-H while extra groups are off is
  // NOT LINKED (its own key, like the widget-level N), never a silent unnamed group.
  // The stored tab colour is untouched (colorGroups.effectiveGroup).
  const extraGroupsOn = useExtraGroupsEnabled()
  const activeColor = isMainTab
    ? color
    : (activeExtra?.color && isSuspendedGroup(activeExtra.color, extraGroupsOn)
      ? `N:tab:${chartId || ''}:${activeExtra.id}`
      : (activeExtra?.color || color))
  // Declared HERE, beside the other tab-derived values, because the symbol
  // handoff below needs it and `sym` is read only a few lines further down.
  // (review of #3669, F6) this chart's OWN group's timeframe set: another group's press never re-renders it
  const groupTfSet = useGroupTfSet(ws, activeColor)
  // ⭐ (2026-12-02) `opts.tf` (an extra tab: its `tf`) stays the one stored timeframe; a PRESS is this chart's own state
  // until its layout write lands a frame later, so the press re-renders this chart and not the board (usePressedTf.js).
  const { tf, setTf: pressTf } = usePressedTf({ opts, tfKey: isMainTab ? 'main' : (activeExtra?.id ?? null), chartId, onOptsChange, pressChartTf })

  // ⭐ PHASE C TASK 12 — THE CHART ID THIS SURFACE PUBLISHES.
  //
  // `WidgetHost` supplies the slot's persisted id; a chart TAB is an
  // independent chart profile with its own settings blob, so it gets its own
  // identity rather than sharing the slot's — otherwise two tabs in one widget
  // would share an alert set while showing different charts.
  //
  // ⛔ NOT `widgetIdRef` BELOW. That one is `w${Math.random()}`, minted per
  // MOUNT: scoping an alert to it would bind the alert to a chart that ceases
  // to exist on the next refresh. Both ids the producers hand down here are
  // persisted (`charts_workspace_layout`, and the tab's own `id`).
  //
  // ⚠️ A HOST THAT PASSES NONE STAYS GLOBAL, which is what every alert created
  // before this producer existed already is.
  const paneChartId = !chartId
    ? null
    : (isMainTab || !activeExtra ? chartId : `${chartId}:${activeExtra.id}`)

  // The board's MAIN chart (the one every other chart in the app follows) is marked, and any other can be made it.
  // `mainChartKey` is null on a board with one chart, and on hosts that are not the /charts board.
  const isMainChart = !!paneChartId && ws.mainChartKey === paneChartId
  const canBecomeMain = !!paneChartId && !!ws.mainChartKey && !isMainChart

  // The settled request: which symbol the member has landed on. A single switch
  // applies in the same commit; a burst of arrow keys resolves to the last one
  // (useSymbolSettle). This is still a derived view of the colour group, the one
  // writable symbol authority.
  const groupSym = groupSyms[activeColor] || 'SPY'
  // A host may turn the wait off (chartHostOverlay.js): the screener sets 0, because it
  // already warms the rows on screen into memory and a pause there is only latency.
  const hostOverlay = useContext(ChartHostOverlayContext)
  const panelSlotReady = useContext(PanelSlotContext)
  const symDebounceMs = Number.isFinite(hostOverlay?.symbolDebounceMs) ? hostOverlay.symbolDebounceMs : 90
  const symIsWarm = useCallback((s) => memHas(s, viewCacheTf(fetchTf(tf))), [tf])
  // ⭐ (2026-11-20) the settle rule is the handoff's own now (one pass of this widget per switch, not two)
  const requestedSym = groupSym

  // ⭐⭐ ATOMIC SYMBOL HANDOFF. `sym` is what the chart DISPLAYS, and it only
  // advances to the request once current-enough data for it exists — so the
  // member never sees B's identity over a blank canvas, over A's candles, or
  // over hours-stale B candles. Everything below this line (ChartPane, the
  // dock, the leverage/holdings controls, the capture read-out) reads `sym`,
  // which is exactly why the lag is applied HERE: above every identity
  // consumer, in one place, instead of inside the chart where half of them do
  // not live.
  //
  // ⛔ NOT A SECOND SYMBOL AUTHORITY. Nothing writes to it, nothing persists it,
  // and no fetch or save decision reads it; `handleSymbolChange` still writes
  // the colour group, which still drives `requestedSym`. It is a render lag
  // that always converges on the request (and commits at a deadline even if the
  // data never arrives, so a dead ticker cannot pin the old chart on screen).
  //
  // ⚠️ `tf` IS DECLARED UP WITH THE TAB VALUES SO THIS CAN SIT HERE, ABOVE THE
  // FIRST READER OF `sym` (isThemeIndex, a few lines down). An earlier attempt
  // put this after `tf`'s original position and threw
  // `ReferenceError: Cannot access 'sym' before initialization` — the third
  // temporal-dead-zone crash in this project, and the awk word-boundary check
  // that was supposed to catch it matched NOTHING, because POSIX awk has no
  // word-boundary escape at all -- the pattern silently matches nothing and
  // reads like a clean result. Verify a TDZ window with grep.
  // The pane's extended-hours setting (its 60m key is `_60` or `_60e`): resolved below with the
  // surface settings (`chartCs`), read by the handoff when a switch starts — so it prepares the
  // key THIS pane reads, never the process-global view session.
  const paneExtRef = useRef(true)
  // ⭐ (2026-11-23) the identity this widget's chart PAINTS under: the handoff registers it with the group, and
  // the chart below reads it from PaintMemberContext, so the switch-speed instrument (lib/switchSpeed.js) can
  // tell when every chart of the group has drawn a new symbol. One opaque token per mounted widget; nothing
  // is stored in it and no rendering decision reads it.
  const [switchMember] = useState(() => ({}))
  // The board whose setGroupSym DECIDES a group switch: its store (a layer keep-alive slot reads the groups through a
  // view whose `scope` is that store, groupSymsStore.js). A hidden layer board's chart leaves the decisions through
  // its board handle inside useSymbolHandoff (no re-render here: review of #2901, M1).
  const groupScope = groupSymsStore?.scope ?? groupSymsStore ?? null
  // the layer keep-alive's handle of this widget's board, or null (boardVisibility.js); stable for the widget's life
  const layerBoard = useLayerBoard()
  // `group`: the linked colour group shows a new symbol in ONE frame, every chart of it together
  // (useSymbolHandoff GROUP_SYNC_MS; owner's hard rule, 2026-11-20).
  const sym = useSymbolHandoff(requestedSym, tf, {
    // ⭐ scope: the board whose setGroupSym decides the group's switch in the key handler (/charts only;
    // a host without a store, the drill or the screener, takes the round as before)
    showExtended: paneExtRef, group: chartGroupKey(activeColor), scope: groupScope,
    settle: { debounceMs: symDebounceMs, isWarm: symIsWarm },
    member: switchMember,
  })
  // the share picture's title: what this chart is of (charts/share)
  useWidgetShotSource(() => ({ kind: 'chart', title: sym, note: tfWords(tf), up: chartCs?.candles?.upColor, down: chartCs?.candles?.downColor }))
  // (review of #2934, U1) a switch still held after PENDING_CUE_MS shows a small cue over the outgoing chart
  const pendingCueSym = usePendingCue(requestedSym, sym)
  // A host outside /charts may add price lines for the symbol on show (chartHostOverlay.js).
  const hostPriceLines = hostOverlay?.priceLinesFor?.(sym) || null

  // Thematic-ETF pseudo-ticker ("$IDX:<slug>" — see useThemeIndexBars, which the
  // pane owns): a synthetic index has no leveraged/inverse family, so that
  // control is hidden for one.
  const isThemeIndex = typeof sym === 'string' && sym.startsWith('$IDX:')
  // Which context actions this symbol has — the chart widget's symbol menu (▾) rows: read PER LAYER, for the layer's own
  // symbol (`layerActions`, below the double buffer). SWR / the module cache dedupe these with the controls' own lookups.
  // ...and the rows a member is about to reach have theirs asked for ahead (the control
  // appeared 0.85 s after the candles at the median on production, 2026-11-13).
  useSymbolResource(widgetChrome && !isThemeIndex ? singleStockEtfsKey : null, singleStockEtfsFetcher)
  const { isEtf } = useEtfSymbols()

  // Replay Mode: the moment a cutoff is set, warm every intraday timeframe for THIS chart's
  // symbol at that date in the background, so switching to 5m/1m is instant (the backend
  // fetches + persists the pre-cutoff window once). Bounded/priority-queued in prefetchBars.
  // (The breadth drill switches symbols every second while scanning, so it opts out:
  // `replayWarmIntraday: false` — its daily chart needs no intraday warm per ticker.)
  useEffect(() => {
    if (replayWarmDay && sym && replayWarmIntraday !== false) prefetchReplayTimeframes(sym, replayWarmDay)
  }, [sym, replayWarmDay, replayWarmIntraday])

  // ⭐⭐ (owner, 2026-11-27: "on the change date tab and jumping through charts in 2006") THE DATE THE MEMBER WENT TO.
  // The date box's jumps (Go to date, a year, the step buttons) anchor THIS widget at a date: both layers' charts get it
  // (StockChart anchorDate + anchorWidth: the day's last bar at the right edge, the member's span), so every next symbol
  // (an arrow, a typed ticker, a list click) opens there instead of snapping to the present, and the double buffer's
  // hidden pane is framed there too. Cleared by the box's "Latest" (or Enter on an empty field), a range button or Reset
  // view (onAnchorRelease), and entering replay; kept across a timeframe change. In memory only (the 8/19 incident was a
  // STORED view that sent every search back in time). A plain pan or zoom never SETS it (the back-in-time guard stands),
  // but WHILE it is set the member's own pan or zoom of the front chart MOVES it (`fromView`, below): the date and the
  // zoom both carry to the next symbol (the cold-ticker measurement, 2026-11-28: every arrow dropped the date and zoom).
  // ...except across a QUIET reload (lib/quietReload.js): the page reloading itself puts the committed date back, once,
  // from that reload's one-shot note (lib/restoredView.js); a member's own reload still starts at the present.
  const [viewDate, setViewDate] = useState(() => takeRestoredViewDate(chartId))   // { date: 'YYYY-MM-DD', width: bars, fromView?: true } | null
  const viewDateRef = useRef(viewDate)
  viewDateRef.current = viewDate
  useEffect(() => registerViewDate(chartId, () => viewDateRef.current), [chartId])
  // ⚡⚡ (2027-01-01, `uct.press.dateSwap`) THE DATE TYPED AND NOT GONE TO YET, once its candles are on the page ({ sym, tf, key:
  // `date|width`, what Enter will set }), or null: always null while the date box is empty. The hidden chart draws it, and Enter
  // shows that chart (components/chart/useDoubleBuffer `dateDraft`). It ends with the draft, and with every move of the date.
  const [dateSwap, setDateSwap] = useState(null)
  const dateSwapOffRef = useRef(null)
  const endDateSwap = useCallback(() => { dateSwapOffRef.current?.(); dateSwapOffRef.current = null; setDateSwap(null) }, [])
  useEffect(() => () => dateSwapOffRef.current?.(), [])
  const clearViewDate = useCallback(() => { setViewDate(null) }, [])
  useEffect(() => { if (replayLoad) setViewDate(null) }, [replayLoad])
  useEffect(() => {
    // rightMs: NOON UTC of the date, which is that ET date (the window formula: etDate(rightMs))
    noteMemberDate(switchMember, viewDate && !replayLoad ? { rightMs: Date.parse(`${viewDate.date}T12:00:00Z`), offset: 0.5, width: viewDate.width, tf } : null)
  }, [switchMember, viewDate, tf, replayLoad])
  // the newest bar the front chart showed while NOT anchored: the present (dateBoxNav; review of #2947, H1)
  const presentRef = useRef(null)
  const dateNav = useMemo(() => createDateBoxNav({
    meta: () => paneRef.current?.getDateMeta?.() || null,
    stepPane: (dir) => paneRef.current?.stepBar?.(dir),
    setDate: (v) => { setViewDate(v); endDateSwap() },
    getDate: () => viewDateRef.current,
    tf,
    presentRef,
  }), [tf])   // eslint-disable-line react-hooks/exhaustive-deps -- paneRef is a ref
  const dateNavRef = useRef(dateNav)
  dateNavRef.current = dateNav
  const anchorKey = viewDate && !replayLoad ? `${viewDate.date}|${viewDate.width}` : null
  // ⚡ (2026-12-09, GO TO A DATE: 50-64 ms of script inside the date box's Enter) THE HIDDEN LAYER TAKES A NEW DATE AFTER THE
  // PAINT (utils/afterPaint). Both layers were handed the date in the Enter's own commit, so the hidden one (the row ahead)
  // rendered its chart at the date there too, before the front's chart at the date was painted: work for a layer nobody
  // sees, and a whole draw when its row's window was held. It follows a frame later; until it does it reports at the old
  // date, and the flip proof refuses a layer whose report names another date (useDoubleBuffer reportNamesRow), so a press
  // in between switches the front as any unprepared press does. Never staged: the front draws the date whole, as before.
  const [layerDate, setLayerDate] = useState(viewDate)
  useEffect(() => {
    if (layerDate === viewDate) return undefined
    return afterPaint(() => setLayerDate(viewDate))
  }, [viewDate])   // eslint-disable-line react-hooks/exhaustive-deps -- layerDate is read to skip a no-op only
  // ⭐ (review of #2947, H2) at a date on intraday the next rows' WINDOWS are warmed (the key each chart reads there)
  useDateWindowWarm({ sym, tf, day: anchorKey ? viewDate.date : null, showExtendedRef: paneExtRef })
  // ⭐ (PR 1.2) the date box's draft warms its date before Enter: this symbol and the list's next row each side, on every
  // intraday timeframe the colour group shows (chart/dateWarm.js; a newer text aborts the older)
  const [dateWarm] = useState(() => createDateWarm())
  useEffect(() => () => dateWarm.cancel(), [dateWarm])
  // ⭐ (2026-12-02, never-seen paths row 7) a calendar day or year RESTED ON in the date popover: primed like a typed
  // date, from the EDGE ONLY (dateRest.js: no pane timeframe is named, so nothing is read through the store)
  const onDateRest = useCallback((ms) => {
    restWarm(dateWarm, dateWarmCtx.current, ms, { neighbors: scanNeighborsFor, showExtended: !!paneExtRef.current })
  }, [dateWarm])
  const dateWarmCtx = useRef(null)
  dateWarmCtx.current = { sym, tf, tfs: groupTfSet }
  const dbOnRef = useRef(false)   // (the double buffer, below)
  const swapAhead = useCallback((ms, c) => {
    // (only on a device that reports 8 GB or more: in the slow PC's count, which reports 4, timeframe presses were 2 ms later with it)
    if (!reportsBigMemory()) return
    endDateSwap()
    // (only a chart with a hidden layer has one to draw it on; a date at or past the present is no date: dateBoxNav anchorFor)
    const a = pressDateSwapOn() && dbOnRef.current && Number.isFinite(ms) ? dateNavRef.current?.anchorFor?.(ms) : null
    if (a) dateSwapOffRef.current = whenDateBarsIn({ sym: c.sym, tf: c.tf, ext: !!paneExtRef.current, key: `${a.date}|${a.width}` }, setDateSwap)
  }, [endDateSwap])
  const onDateDraft = useCallback((text, ms) => {
    const c = dateWarmCtx.current
    if (!c?.sym) return
    const tfs = [c.tf, ...Array.from(c.tfs || [])]
    // (`depth`: the rows the view Go gives draws, its width and the lookback: chart/dateWarm)
    const width = Number.isFinite(ms) ? dateNavRef.current?.anchorFor?.(ms)?.width : null
    // (`drawn`, 2026-12-26: the drawn rows of that view, all the read-ahead lands: network `_trimWindow`; raised by the
    // page's charts' studies' lookback, review of #6571 F1: windowLookback)
    dateWarm.draft(Number.isFinite(ms) ? ms : null, { sym: c.sym, neighbors: scanNeighborsFor(c.sym), tfs, showExtended: !!paneExtRef.current, tf: c.tf,
      depth: width > 0 ? windowReadRows(rowsLeftOfDate(width), !!paneExtRef.current) : 0, drawn: width > 0 ? drawnWithLookback(windowDrawnRows(rowsLeftOfDate(width), !!paneExtRef.current), pageWindowLookback(c.tf, !!paneExtRef.current)) : 0 })
    // ⚡ (2026-12-22) ...and while it is still typed: the edge is asked to hold the pieces of every date the draft can
    // still become (chart/dateWarm `ahead`: HEADs, no body), so the read-ahead above, which starts with the whole year,
    // reads a warm edge. The same rows as Go's view (the member's span does not depend on the date: dateBoxNav anchorFor).
    const span = dateNavRef.current?.anchorFor?.(DATE_AHEAD_SPAN_AT)?.width
    swapAhead(ms, c)
    dateWarm.ahead(text, { sym: c.sym, tf: c.tf, showExtended: !!paneExtRef.current, depth: span > 0 ? windowReadRows(rowsLeftOfDate(span), !!paneExtRef.current) : 0 })
  }, [dateWarm, swapAhead])
  // ⭐ (PR 1.3) the lists on this colour warm their next rows on the window this chart reads at the date (groupViewDate)
  // (review of #3020) per timeframe: the key family THIS chart reads (its fetch tf; the date only when that read is a
  // window), noted only while its board is shown (R1: a board kept alive in the background drives no list)
  const groupDateOwner = useId()
  const groupDateDay = anchorKey ? viewDate.date : null
  const groupEntryTf = groupChartEntry(tf, groupDateDay)?.tf ?? null
  const groupEntryDay = groupChartEntry(tf, groupDateDay)?.day ?? null
  useEffect(() => {
    if (!groupEntryTf) return undefined
    return noteGroupChartWhileShown(layerBoard, activeColor, groupDateOwner, { tf: groupEntryTf, day: groupEntryDay })
  }, [layerBoard, activeColor, groupDateOwner, groupEntryTf, groupEntryDay])

  // ── Crosshair sync across EVERY chart widget ──
  // Stable per-widget id so we ignore our own broadcasts. Deliberately NOT
  // scoped by color group or symbol (owner request 2026-07-29): two charts need
  // no link at all to mirror each other's crosshair. The vertical line maps by
  // ET calendar day so it works across timeframes, and the horizontal one tracks
  // the source cursor's price level (see chart/crosshairSync.js). The bus still
  // carries the emitter's color — kept for any future opt-in scoping — it just
  // isn't filtered on. Matches the multi-chart grid, which was already global.
  const widgetIdRef = useRef(null)
  if (!widgetIdRef.current) widgetIdRef.current = `w${Math.random().toString(36).slice(2, 9)}`

  const reportCrosshair = useCallback((payload) => {
    crosshairBus?.emit(activeColor, widgetIdRef.current, payload)
  }, [crosshairBus, activeColor])

  // Hand the bus straight to StockChart, which applies each payload
  // imperatively. Deliberately NOT React state: a setState per mouse move
  // re-rendered this widget and the whole StockChart subtree just to move one
  // line, and that render cost is what made the linked crosshair step/skip.
  // Identity is stable per bus, so the subscription isn't torn down on renders.
  // `sym` is in the deps purely so a ticker switch re-subscribes, which makes
  // StockChart's teardown clear any crosshair still drawn for the old symbol
  // (the state-based path did that with a null push on [sym]).
  // ⭐ (review of #2901, H3) a hidden layer board's chart takes no crosshair: the bus is workspace-wide, and every
  // pointer move over a chart in front would move and redraw it. The hide clears the one it may still draw.
  const subscribeCrosshair = useCallback((cb) => {
    if (!crosshairBus) return () => {}
    let drawn = false   // (D5) a crosshair was applied since the last clear: only then does the hide clear one
    const off = crosshairBus.subscribe(({ sourceId, payload }) => {
      if (sourceId === widgetIdRef.current) return
      if (boardHiddenNow(layerBoard)) return
      drawn = payload != null
      cb(payload)
    })
    const offVis = layerBoard ? layerBoard.subscribe(() => { if (drawn && boardHiddenNow(layerBoard)) { drawn = false; cb(null) } }) : null
    return () => { offVis?.(); off() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [crosshairBus, sym, layerBoard])

  // ── Hotkey dedupe: only the last-hovered chart widget handles keydowns ──
  // null-means-all preserves the legacy behavior until the first hover; after
  // that, one TF keypress retimes exactly one chart (and settings toggles fire
  // ONE pref POST instead of one per mounted widget). Callback + ref = zero
  // re-renders on hover crossings.
  const markActive = useCallback(() => {
    if (activeChartRef) activeChartRef.current = widgetIdRef.current
  }, [activeChartRef])
  const hotkeysIsActive = useCallback((e) => {
    // ⛔ A chart on a popped desk does not answer keys typed on the page in the main window.
    if (isHiddenDeskKey(e)) return false
    const a = activeChartRef?.current
    return a == null || a === widgetIdRef.current
  }, [activeChartRef])
  // If THIS widget is active when it unmounts (closed via ✕ / New Layout /
  // mode switch), revert to null-means-all — otherwise every surviving
  // widget's hotkeys go dead until the pointer crosses another chart.
  useEffect(() => () => {
    if (activeChartRef && activeChartRef.current === widgetIdRef.current) {
      activeChartRef.current = null
    }
  }, [activeChartRef])


  // Ref mirrors for the capture read-out below — it lives in an effect keyed
  // on other deps, so it must read the CURRENT symbol/tf, not a stale closure.
  const symRef = useRef(sym)
  symRef.current = sym
  const tfRef = useRef(tf)
  tfRef.current = tf
  // Broadcast the timeframe this group is on so list widgets sharing the color
  // (Theme Tracker, Watchlists) warm bars under the key this chart will read.
  // Publish-only: `opts.tf` above stays the authority, this is a derived mirror.
  //
  // ⛔ PUBLISH THE NATIVE FETCH BASE, NOT THE DISPLAY CODE. A CUSTOM timeframe
  // (2m, 45m, 4h, 2D …) is client-resampled from a native one, so the bars cache
  // is keyed by the BASE — warming `SYM_2` for a 2m chart is as useless as
  // warming `SYM_D` was, and the harness measured exactly that (2m "warm" p50
  // 409ms, i.e. no better than cold, while every native tf warmed to ~10ms).
  //
  // Optional-call: hosts outside ChartsWorkspace (tests, /r/chart, pop-outs)
  // hand-build a partial workspace value, and a missing broadcast channel must
  // never break the chart — the list just keeps its own timeframe.
  const barsTf = fetchTf(tf)
  useEffect(() => { setGroupTf?.(activeColor, barsTf) }, [activeColor, barsTf, setGroupTf])
  // ...and registered with every other chart's on this colour, so a linked list warms each chart's
  // timeframe, not only the last one published (ChartsWorkspace registerGroupTf).
  const tfRegId = useId()
  useEffect(() => registerGroupTf?.(activeColor, tfRegId, barsTf), [activeColor, tfRegId, barsTf, registerGroupTf])

  const setTf = useLatestCallback((nextTf) => {
    if (nextTf === tf) return
    noteTfPress(tf, nextTf)   // (lane C, PR 1.5) the member's habits: what the dwell below and the hidden layer prepare
    pressTf(nextTf)
  })

  // EVERY chart surface in the workspace owns its OWN settings, so editing one
  // widget (or tab) never touches another or the dashboard. The global blob is
  // only the SEED/default: a widget/tab that hasn't been edited yet inherits it
  // (so existing layouts look identical), and NEW widgets start from it; the
  // moment you change a setting it's stored on that surface's own blob in `opts`
  // and diverges. Main tab → opts.settings; extra tab → its chartTabs[i].settings.
  const activeStoredSettings = isMainTab ? (opts?.settings || null) : (activeExtra?.settings || null)
  // ⭐ (lane C, zero-network PR 1.5, goal A4) THE CHART'S OWN TIMEFRAME DWELL: once the chart has rested TF_DWELL_MS on a
  // symbol and timeframe, the data of every timeframe on its bar is asked for (custom codes as their native base), the
  // member's habitual next timeframes first (tfHabit.js). A list beside the chart warms its selection's timeframes too
  // (Watchlists SCAN_DWELL_MS); this covers a chart with no list (a typed ticker) and the bar's own codes. Never before
  // the page's first chart paint; never in replay (its own warm above); the keys' own path (device -> edge -> origin),
  // the queue's cancellation and single-flight (data/barStore/prefetch.js prefetchAllTimeframes). Owner ruling
  // 2026-11-28: full data, no caps.
  // ONE identity per set of codes (not per press, not per settings write): it reaches both layers' charts (tfBarCodes),
  // and a new array at every timeframe press re-rendered a hidden chart the flip must not touch
  const tfBarKey = (() => {
    const fav = Array.isArray(activeStoredSettings?.header?.timeframes) ? activeStoredSettings.header.timeframes : []
    return [...new Set([...(fav.length ? fav : TF_ORDER), tf].map(String))].join(',')
  })()
  const tfBarCodes = useMemo(() => tfBarKey.split(','), [tfBarKey])
  const dated = !!anchorKey
  // the intraday tails' warm, per symbol (below): aborted when the symbol changes or the widget unmounts, never by a press
  const tailCtlRef = useRef({ sym: null, ctl: null })
  // (declared first: on unmount its cleanup runs before the two below) a widget that GOES aborts at once (abortAfterPaint)
  const goneRef = useRef(false)
  useEffect(() => { goneRef.current = false; return () => { goneRef.current = true } }, [])
  useEffect(() => () => {
    const tc = tailCtlRef.current
    abortAfterPaint(tc.ctl, goneRef.current)
    tc.sym = null; tc.ctl = null
  }, [sym])
  useEffect(() => {
    if (!sym || replayLoad) return undefined
    let alive = true
    // (review of #2996, F1) leaving the symbol or timeframe aborts what the dwell has not asked yet
    const ctl = typeof AbortController === 'function' ? new AbortController() : null
    let cancelPaintWait = null
    let idleH = null
    // the SYMBOL's controller (tailCtlRef): one per symbol, aborted when the symbol changes or the widget goes
    const symCtl = () => {
      const tc = tailCtlRef.current
      if (tc.sym !== sym || !tc.ctl) { try { tc.ctl?.abort() } catch { /* gone */ } tc.sym = sym; tc.ctl = typeof AbortController === 'function' ? new AbortController() : null }
      return tc.ctl
    }
    // (review of #3709) a HIDDEN board's chart asks nothing: nothing aborts the symbol's signal at a hide (the layer is
    // kept), so its histories would go out at the shown charts' rank. Its dwell runs once the board is shown.
    let offShown = null
    let timer = null
    let depthTimer = null
    const dwell = () => {
      timer = null
      if (boardHiddenNow(layerBoard)) {
        if (!offShown) offShown = layerBoard.subscribe(() => {
          if (!alive || boardHiddenNow(layerBoard)) return
          offShown?.(); offShown = null
          if (timer == null) timer = setTimeout(dwell, TF_DWELL_MS)
        })
        return
      }
      cancelPaintWait = whenFirstChartPainted(() => {
        if (!alive || boardHiddenNow(layerBoard)) return
        const codes = tfBarKey.split(',')
        const first = habitualTfs(tf, { k: 2, available: codes })
        const order = [...first, ...codes.filter((c) => c !== tf && !first.includes(c))]
        // (after #2947) at a date the member went to, an intraday timeframe reads the WINDOW there (useDateWindowWarm's
        // job, the lake-window lane): only D / W / M, whose plain keys serve a date too, are warmed here
        const bases = [...new Set(order.map((c) => fetchTf(c)))].filter((b) => b && b !== fetchTf(tf) && (!dated || ['D', 'W', 'M'].includes(b)))
        try {
          // device + edge only, never an origin warm (F1)
          // ⭐ (2026-12-02) ...and this symbol's D / W / M on the SYMBOL's signal (`ownSignal`): asked ahead of the list's
          // neighbour rows, and a timeframe press no longer aborts the history the press itself is about to need
          // ⚡ (2026-12-02, rig 46990435020) ...and its intraday histories on the same signal (prefetch.js `keep`), at the
          // normal lane: a 5m -> 15m -> 30m -> 1h walk no longer drops 1h's lake prime at each press
          const warm = (tfs) => { if (tfs.length) prefetchAllTimeframes(sym, { tfs, showExtended: !!paneExtRef.current, edge: true, signal: ctl?.signal, ownSignal: symCtl()?.signal }) }
          const isDwm = (b) => ['D', 'W', 'M'].includes(b)
          warm(bases.filter(isDwm))
          // the intraday histories (their whole depth) only for a member who stays: TF_DEPTH_DWELL_MS
          const deep = bases.filter((b) => !isDwm(b))
          // ⭐ (2026-12-14) ...and, for the same member who stays, in a running session, those intraday timeframes' `since=`
          // TAILS, asked then and once per bucket roll (prefetch keepTails): a timeframe press finds its copy current
          // instead of holding the frame for its own read. Released when the symbol or timeframe changes (`ctl`).
          const stay = () => {
            warm(deep)
            keepTails(sym, deep, { showExtended: !!paneExtRef.current, signal: ctl?.signal })
          }
          if (deep.length) depthTimer = setTimeout(() => { depthTimer = null; if (alive && !ctl?.signal?.aborted && !boardHiddenNow(layerBoard)) { try { stay() } catch { /* a warm only */ } } }, Math.max(0, TF_DEPTH_DWELL_MS - TF_DWELL_MS))
        } catch { /* a warm never breaks the chart */ }
        // ⭐ (2026-12-01) ...and, in idle time, the intraday timeframes' TAILS (the edge's lake prime above gives their depth,
        // not today's rows): a first press of 1m from D finds its rows on the device. Never at a date; each symbol once a
        // page load, TAIL_WARM_SYMS_MAX symbols at most.
        const intra = dated ? [] : bases.filter((b) => !['D', 'W', 'M'].includes(b))
        if (!intra.length || _tailWarmed.has(sym) || _tailWarmed.size >= TAIL_WARM_SYMS_MAX) return
        const go = () => {
          idleH = null
          if (!alive || ctl?.signal?.aborted || _tailWarmed.has(sym) || _tailWarmed.size >= TAIL_WARM_SYMS_MAX) return
          _tailWarmed.add(sym)
          // ⚡ (2026-12-01, the owner board's scoreboard 46714318726: the FIRST 1m press of every walk 385-556 ms, the second
          // 74-91) THE TAILS' WARM OUTLIVES A TIMEFRAME PRESS. It ran on this effect's signal, which every timeframe press
          // aborts: the walk presses ~1.5 s apart, the warm's queued pages (1m last) were dropped at the next press, and the
          // symbol stayed marked warmed. It runs on the SYMBOL's signal now (tailCtlRef), aborted only when the symbol
          // changes or the widget goes.
          try { prefetchAllTimeframes(sym, { tfs: intra, showExtended: !!paneExtRef.current, edge: 'tail', signal: symCtl()?.signal }) } catch { /* a warm only */ }
        }
        idleH = typeof requestIdleCallback === 'function' ? { i: requestIdleCallback(go, { timeout: 3000 }) } : { t: setTimeout(go, 500) }
      })
    }
    timer = setTimeout(dwell, TF_DWELL_MS)
    return () => {
      alive = false; clearTimeout(timer); clearTimeout(depthTimer); cancelPaintWait?.(); abortAfterPaint(ctl, goneRef.current)
      try { offShown?.() } catch { /* gone */ } offShown = null
      if (idleH) { try { if (idleH.i != null) cancelIdleCallback(idleH.i); else clearTimeout(idleH.t) } catch { /* gone */ } idleH = null }
    }
  }, [sym, tf, tfBarKey, replayLoad, dated, layerBoard])
  // Identity-stable write sink for the active surface. MUST be useCallback, not
  // an inline arrow at the ChartPane call site: it flows through
  // useChartSurfaceSettings' `write` into StockChart as onSettingsPersist, which
  // several of StockChart's useEffects/useMemo key off — an inline literal would
  // be a new identity every render (including on every live-price tick and 60s
  // clock re-render), tearing down and re-attaching StockChart's keydown/pointer
  // listeners for no reason.
  const persistActiveSettings = useCallback((next) => {
    if (isMainTab) onOptsChange?.({ ...(opts || {}), settings: next })
    else if (activeExtra) onOptsChange?.(patchChartTab(opts, activeExtra.id, { settings: next }))
  }, [isMainTab, activeExtra, opts, onOptsChange])
  // The pane resolves these same inputs for itself; this call is here only for
  // menuVars, which the workspace's OWN chrome needs (the right-click menu and
  // the leverage picker are rendered outside the pane and must match the chart
  // canvas). Both calls memoize off the same identities, so the duplicate costs
  // nothing per render.
  // `cs` is pulled out alongside menuVars for the leverage menu's candle colors
  // (master fec7c5e4). ChartWidget lost its own `chartCs` when settings
  // resolution moved into ChartPane, so it reads them back through the same hook
  // rather than reaching into the pane.
  const { menuVars, cs: chartCs, canvasCs } = useChartSurfaceSettings({
    stored: activeStoredSettings,
    onStore: persistActiveSettings,
    chartsTheme,
    sym: groupSym,
  })
  // StockChart's own rule (utils/viewSession.resolveShowExtended — the one derivation) on the settings the
  // canvas itself draws with (`canvasCs`: the widget's blob over the ACCOUNT's settings, not the defaults).
  paneExtRef.current = resolveShowExtended(canvasCs)
  // The board header follows Chart Settings → Canvas → Scale text size (owner 12-01): 11 = the default header.
  useUctHeaderScale(headerScaleFor(canvasCs?.textSize ?? 11, 11))
  const paneExt = paneExtRef.current
  // ⭐ (P2, the tf-press tail: 23 of 45 slow presses waited on the FIRST visit's lake join + decode, 87-125 ms, the pieces
  // already cached) THE TWO HABITUAL TIMEFRAMES' LAKE DEPTH IS JOINED BEFORE THE PRESS: after the same dwell as the warm
  // above, their intraday keys are KEPT (store.keepKey: pinned, no stream, no request) and their lake load runs then, one
  // piece per task (not awaited: it yields to frames). The press finds the whole depth (lakePending false); a kept copy
  // whose tail aged still holds for its own answer (store.keepKey). Never at a date, never in replay, never on a hidden
  // page; the session toggle (`paneExt`) keeps the other session's keys.
  // (2026-12-30, lib/leftWork.js) ...and their loads end 5 s after the last chart has left the TICKER, never at a timeframe press: the
  // load of the timeframe just pressed is the one the chart is about to need.
  const stayRef = useRef(null)
  useEffect(() => () => { stayRef.current?.leave(); stayRef.current = null }, [sym])
  useEffect(() => {
    if (!sym || replayLoad || dated || !BARSTORE) return undefined
    let alive = true
    let cancelPaintWait = null
    const keeps = []
    const release = () => { for (const off of keeps.splice(0)) { try { off() } catch { /* gone */ } } }
    const keepNow = () => {
      if (!alive || !isAppVisible() || keeps.length) return
      {
        try {
          const store = getBarStore()
          const first = habitualTfs(tf, { k: 2, available: tfBarKey.split(',') })
          for (const c of first) {
            const base = fetchTf(c)
            if (!KEEP_INTRADAY.has(String(base)) || String(base) === String(fetchTf(tf))) continue
            const key = chartKeyFor({ sym, resolvedTf: String(base), showExtended: !!paneExt, replayCutoff: null, hasOverride: false })
            if (!key) continue
            const off = store.keepKey(key)
            keeps.push(off)
            // (review of #3063) a refused keep pins nothing: its join would be read into a key the LRU may drop
            if (off.refused) continue
            if (pressLeftWorkOn() && !stayRef.current) stayRef.current = stayOn(sym)
            const signal = stayRef.current?.signal
            try { if (signal) store.lakeSeed?.(key, { signal, own: true }); else store.lakeSeed?.(key) } catch { /* a warm never breaks the chart */ }
          }
        } catch { /* a keep never breaks the chart */ }
      }
    }
    let dwelled = false
    const timer = setTimeout(() => {
      cancelPaintWait = whenFirstChartPainted(() => { dwelled = true; keepNow() })
    }, TF_DWELL_MS)
    // a hidden page keeps nothing; (review of #3063) shown again after the dwell, it keeps them again
    const offHidden = onDeskHiddenChange((hidden) => { if (hidden) release(); else if (dwelled) keepNow() })
    const onVis = () => {
      if (typeof document === 'undefined') return
      if (document.visibilityState === 'hidden') release()
      else if (dwelled) keepNow()
    }
    try { document.addEventListener('visibilitychange', onVis) } catch { /* no document */ }
    return () => {
      alive = false; clearTimeout(timer); cancelPaintWait?.(); release()
      try { offHidden() } catch { /* gone */ }
      try { document.removeEventListener('visibilitychange', onVis) } catch { /* no document */ }
    }
  }, [sym, tf, tfBarKey, replayLoad, dated, paneExt])

  // Expose an imperative chart API for the Compare Symbols tool (read/write the
  // active chart's comparison overlays + the % price scale). Reads live settings
  // through a ref so the registered fns never go stale.
  const chartCsRef = useRef(chartCs)
  const matchChartRef = useRef(matchChart)
  matchChartRef.current = matchChart
  chartCsRef.current = chartCs

  // Chart Settings → "Apply to all charts" (owner 11-16): this surface's address in the layout (the slot's group id +
  // the open chart tab) and the workspace's two calls. The look copied is what THIS chart shows (`chartCs`, read at
  // click time); the workspace writes the other charts in one layout change. null off the workspace ⇒ no door.
  const appearanceTabId = isMainTab ? null : (activeExtra?.id || null)
  const applyToAllCharts = useMemo(() => {
    if (chartId == null || typeof countOtherCharts !== 'function' || typeof applyAppearanceToOtherCharts !== 'function') return null
    const source = { chartId: String(chartId), tabId: appearanceTabId }
    return {
      count: () => countOtherCharts(source),
      apply: () => applyAppearanceToOtherCharts(source, chartCsRef.current),
      // "Widgets match this chart" (owner 11-27): on = the board's widgets follow THIS chart.
      matchWidgets: typeof setMatchChart === 'function'
        ? { isOn: () => !!matchChartRef.current?.on && String(matchChartRef.current?.chartId ?? '') === String(chartId), set: (on) => setMatchChart(on, on ? chartId : null) }
        : null,
    }
  }, [chartId, appearanceTabId, countOtherCharts, applyAppearanceToOtherCharts, setMatchChart, matchChart])

  // ⭐ UCT AGENT ADAPTER (agent/host.js). The Agent never resolves a chart's
  // settings, tab or colour group itself — it reads them from HERE, as this
  // widget last rendered them, and writes through this widget's own sinks
  // (`onOptsChange` for settings + tf in ONE call, `setGroupSym` for the ticker,
  // exactly what a search pick does). The Agent writes no indicator state.
  const agentRef = useRef(null)
  // the right-click "Ask AI about {sym}" opener (openAskAi, below), for the Agent adapter
  const askAiRef = useRef(null)
  agentRef.current = {
    chartId, tabId: isMainTab ? null : (activeExtra?.id || null),
    opts, isMainTab, activeExtra, onOptsChange, setGroupSym, activeColor,
    symbol: groupSym, tf, cs: chartCs, stored: activeStoredSettings, chartsTheme,
  }
  // (review of #2901, H1) a hidden layer board's chart is not in the registry the agent's and indicator doors read
  useEffect(() => {
    if (!chartApiById) return undefined
    const id = widgetIdRef.current
    return whileBoardShown(layerBoard, () => {
    chartApiById.current.set(id, {
      getComparison: () => (Array.isArray(chartCsRef.current?.comparisonSymbols) ? chartCsRef.current.comparisonSymbols : []),
      setComparison: (arr) => persistActiveSettings({ ...chartCsRef.current, comparisonSymbols: arr, preset: 'custom' }),
      getPercentScale: () => !!chartCsRef.current?.percentScale,
      setPercentScale: (on) => persistActiveSettings({ ...chartCsRef.current, percentScale: !!on, logScale: false, preset: 'custom' }),
      // "Group only" — hide the base candles/MAs/volume so just the comparisons show.
      getHideBase: () => !!chartCsRef.current?.compareHideBase,
      setHideBase: (on) => persistActiveSettings({ ...chartCsRef.current, compareHideBase: !!on, preset: 'custom' }),
      getRect: () => paneRef.current?.getRect?.() || null,
      // Journal Widgets capture: the live "what am I looking at" read-out.
      // registry normalizeParams('chart', …) turns this into frozen embed
      // params. Symbol is the RESOLVED ticker (never the color-group letter);
      // settings is the fully-MERGED blob (never a null opts.settings that
      // would re-resolve from the global seed later). All reads go through
      // refs so the entry never goes stale between effect runs.
      getCaptureState: () => chartJournalCapture({
        pane: paneRef.current, symbol: symRef.current, tf: tfRef.current, settings: chartCsRef.current,
      }),
      agent: {
        read: () => {
          const r = agentRef.current
          return {
            chartId: r.chartId, tabId: r.tabId, groupKey: r.activeColor,
            symbol: r.symbol, tf: r.tf, cs: r.cs, stored: r.stored ?? null,
            // T-001: the keys this chart's STORED opts do not have, so an Agent Undo puts them back absent (never as the value
            // they show). The main tab's tf / settings live in the widget's opts; an added chart tab's live in its own tab
            // entry (addChartTab always writes both), so it reports only the widget's watermarkPos.
            absent: (r.isMainTab ? ['tf', 'settings', 'watermarkPos'] : ['watermarkPos']).filter(k => !(k in (r.opts || {}))),
            watermarkPos: r.opts?.watermarkPos ?? null, canvasTheme: r.chartsTheme ?? null,
            // chartFeatures.companyPanel / earningsStrip: the widget's RAW opts.dock (null = never written). The dock is per
            // WIDGET, shared by every chart tab, so `dockTabs` says how many tabs show it.
            dock: r.opts?.dock ?? null, dockTabs: chartTabList(r.opts).length,
          }
        },
        // chartFeatures.companyPanel / earningsStrip: this widget renders ChartDetailDock and persists opts.dock
        // (Indicators → Add to Chart's own host features, chartFeatures.js)
        canDock: () => typeof agentRef.current?.onOptsChange === 'function',
        // The Time Navigator's own read-out and jump (ChartPane → StockChart date-nav API):
        // a VIEW, not a setting — nothing is persisted beyond the view lock the jump itself sets.
        view: () => paneRef.current?.getDateMeta?.() || null,
        // the symbol StockChart keys its drawings by (the handed-off `sym` it is rendered with)
        drawSym: () => symRef.current,
        goToDate: (ms) => paneRef.current?.goToDate?.(ms),
        viewDo: (op, arg) => !!paneRef.current?.viewDo?.(op, arg),
        // ⭐ C1-127: the chart's OWN Chart Settings dialog — the very openSettings the gear, the right-click
        // "Chart settings" item and Alt+, call (ChartPane). Opening it writes nothing; `settingsOpen` is the read-back.
        canOpenSettings: () => !!paneRef.current?.canOpenSettings?.(),
        settingsOpen: () => !!paneRef.current?.isSettingsOpen?.(),
        openSettings: () => {
          const pane = paneRef.current
          if (!pane?.canOpenSettings?.() || typeof pane.openSettings !== 'function') return false
          pane.openSettings()
          return true
        },
        // INDICATORS M1 (AGENT-INTEGRATION-HANDOFF §11): the chart's own Create Indicator door.
        openCreateIndicator: (o) => paneRef.current?.openCreateIndicatorFor?.(o) ?? { ok: false, reason: 'unavailable', prefilled: false, draft: false, editing: false },
        canCreateIndicator: () => !!paneRef.current?.canCreateIndicator?.(),
        // INDICATORS ⇄ AGENT: the existing builder's doors on this chart (Formula / Import / Library / Screenshot)
        openIndicatorDoor: (door) => !!paneRef.current?.openIndicatorDoor?.(door),
        // INDICATORS M2 (AGENT-INTEGRATION-HANDOFF §15.6): the Indicators button's own predicate.
        canManageIndicators: () => !!paneRef.current?.canManageIndicators?.(),
        // UCT Agent (uctIntelligence.set): the UCT Intelligence library row / panel gates of THIS chart, as StockChart
        // computes them (ChartPane → StockChart); its settings are this chart's own blob, written by `commit` below
        uctIntelligence: () => paneRef.current?.uctIntelligence?.() ?? null,
        // INDICATORS M3 (AGENT-M3-CONTRACT §3.3): the tab's one authoring preview on THIS chart.
        showAuthoringPreview: (def, o) => paneRef.current?.showAuthoringPreview?.(def, o) ?? { ok: false, reason: 'readonly' },
        clearAuthoringPreview: () => !!paneRef.current?.clearAuthoringPreview?.(),
        // C1-178: right-click → "Ask AI about {sym}": the menu's own opener (openAskAi below), never a second route
        canAskAi: () => !!askAiRef.current?.can?.(),
        askAi: () => !!askAiRef.current?.open?.(),
        // ONE onOptsChange for settings + tf; the ticker through the colour group.
        // `settings` present (even null) means "store exactly this blob".
        // `watermarkPos` is the widget's own (every tab shows it), in the shape endWatermarkAdjust / resetWatermark write.
        commit: (patch) => {
          const r = agentRef.current
          const tabPatch = {}
          if ('settings' in patch) tabPatch.settings = patch.settings
          if ('tf' in patch) tabPatch.tf = patch.tf
          const widgetPatch = 'watermarkPos' in patch ? { watermarkPos: patch.watermarkPos } : {}
          // chartFeatures.*: the dock the product's own transforms produced (addFeature / removeFeature / setFeatureOpen /
          // normalizeDock), written the way setDock writes it; null = the Undo of a dock never written (the key is dropped)
          const hasDock = 'dock' in patch
          if (hasDock && patch.dock != null) widgetPatch.dock = patch.dock
          const widgetOnly = !Object.keys(tabPatch).length
          if (!widgetOnly || 'watermarkPos' in patch || hasDock) {
            const o = r.opts || {}
            let next
            if (r.isMainTab || widgetOnly) next = { ...o, ...(r.isMainTab ? tabPatch : {}), ...widgetPatch }
            else if (r.activeExtra) next = { ...patchChartTab(o, r.activeExtra.id, tabPatch), ...widgetPatch }
            else return false
            if (hasDock && patch.dock == null) delete next.dock
            // T-001: an Undo puts never-stored keys back absent (a tab's tf / settings only on the main tab: an added tab reports
            // only watermarkPos absent, so it is never asked to drop them)
            for (const k of patch.unset || []) if (k === 'watermarkPos' || r.isMainTab) delete next[k]
            r.onOptsChange?.(next)            // ONE write for everything asked of this widget
          }
          if (patch.symbol) r.setGroupSym?.(r.activeColor, patch.symbol)
          return true
        },
      },
    })
    return () => { chartApiById.current.delete(id) }
    })
  }, [chartApiById, persistActiveSettings, layerBoard])

  // Every ticker change routes through here; the pane adds the refocus so the
  // user can type the next ticker without re-clicking the chart.
  const handleSymbolChange = useLatestCallback((s) => {
    if (!s) return
    // Searching a ticker ABANDONS "Group only" theme view: restore a normal chart of
    // the new ticker by clearing the hide-base flag + the group overlays.
    if (chartCsRef.current?.compareHideBase) {
      persistActiveSettings({ ...chartCsRef.current, compareHideBase: false, comparisonSymbols: [], preset: 'custom' })
    }
    setGroupSym(activeColor, s)
  })
  // ⭐ (2026-11-23, the typed ticker) the settled typed text starts the linked group's device reads (the same ones the
  // Enter's setGroupSym starts: handoffGroups.primeGroup), so Enter can show it in its own task (typedIntentPrime.js)
  // (2026-12-17) ...and hands back when every one of them has landed (typedIntentPrime.js: the pane's decided name waits for it)
  const handleTypedIntent = useCallback((s) => primeTypedIntent(groupScope, activeColor, s), [groupScope, activeColor])
  // ⭐ (2026-12-14) ...and a typed text that IS a ticker asks the linked group's switch tails now (typedIntentPrime.js
  // tailTypedIntent: a copy behind the clock only, in a running session), so Enter does not race them
  const handleTypedTail = useCallback((s, guess) => { tailTypedIntent(groupScope, activeColor, s, guess) }, [groupScope, activeColor])

  // ── Detail Dock (Profile / News / Fundamentals as inline chart panels) ──────
  // The three stock-specific widgets, docked into THIS chart instead of floating
  // as their own always-linked widgets. State rides opts.dock (persisted like
  // opts.tf); the panels are fed the chart's resolved `sym` directly, so they
  // mirror the chart exactly. `setDock` accepts a value or an updater fn.
  const dock = useMemo(() => normalizeDock(opts?.dock), [opts?.dock])
  const dockRef = useRef(dock)
  dockRef.current = dock
  const setDock = useLatestCallback((updater) => {
    const next = typeof updater === 'function' ? updater(dockRef.current) : updater
    // A refused transform (a duplicate add, a no-op collapse) hands back the SAME
    // dock — nothing to persist.
    if (next === dockRef.current) return
    onOptsChange?.({ ...(opts || {}), dock: next })
  })

  // ⭐ THE HOST FEATURES THIS WIDGET OFFERS TO Indicators → Add to Chart. The
  // dock stays the one owner of their state (per WIDGET, shared by every chart
  // tab, exactly as before); this only describes it and routes the three verbs
  // through `setDock`. ⛔ Never chart settings — see chartFeatures.js.
  const chartFeatures = useMemo(() => ({
    items: chartFeaturesOf(dock),
    add: (id) => setDock(d => addFeature(d, id)),
    remove: (id) => setDock(d => removeFeature(d, id)),
    setOpen: (id, open) => setDock(d => setFeatureOpen(d, id, open)),
  }), [dock, setDock])

  // ── Tab handlers (all go through the pure chartTabs reducer) ──
  const tabList = useMemo(() => chartTabList(opts), [opts])
  const tabColors = useMemo(
    () => Object.fromEntries(extraTabs.map(t => [t.id, t.color])),
    [extraTabs],
  )
  const handleAddTab = useLatestCallback(() => {
    onOptsChange?.(addChartTab(opts, { color: activeColor, tf: 'D' }))
  })
  const handleSelectTab = useLatestCallback((idx) => {
    onOptsChange?.(setActiveChartTab(opts, idx))
  })
  const handleCloseTab = useLatestCallback((id) => {
    onOptsChange?.(closeChartTab(opts, id))
  })
  const handleRenameTab = useLatestCallback((id, name) => {
    onOptsChange?.(renameChartTab(opts, id, name))
  })
  const handleCycleTabColor = useLatestCallback((id) => {
    const t = extraTabs.find(x => x.id === id)
    if (!t) return
    // Tab colours cycle the linkable groups only (no N), A-D or A-H by the flag.
    const next = nextGroup(t.color, extraGroupsOn, { includeNone: false })
    onOptsChange?.(patchChartTab(opts, id, { color: next }))
  })

  // ── Right-click context menu (charts-workspace only) ──
  // Providing onBarContextMenu makes StockChart route the right-click HERE instead
  // of the app-wide GlobalAddPositionProvider menu, so the workspace gets its own
  // clean menu: Set alert · Reset view · Chart settings · AI search (on a bar).
  const [ctxMenu, setCtxMenu] = useState(null)   // {sym,at,x,y,price,bar,currentPrice,resetView,openSettings}
  const [ctxToast, setCtxToast] = useState(null)
  const [ctxSub, setCtxSub] = useState(null)     // 'add' when the Add-widget submenu is open
  const [tplFlyout, setTplFlyout] = useState(false)  // "Chart template" side flyout open
  const [presetFlyout, setPresetFlyout] = useState(false)  // pane indicator's "Preset" side flyout open
  const [wmAdjusting, setWmAdjusting] = useState(false)  // watermark "adjust position" mode active
  const closeCtx = useCallback(() => { setCtxMenu(null); setCtxSub(null); setTplFlyout(false); setPresetFlyout(false) }, [])
  // ⛔⛔ (2026-12-29) THE MENU IS ABOUT ONE TICKER: its price, its bar, its drawings. It stayed open when an arrow key moved the
  // chart, and "Set alert @ 187.42" then set the last ticker's price on the new one. It closes with the ticker it was opened
  // on, in the render that brings the next one (no frame shows the old price under the new name).
  // `sym` = whose chart the price was read from; `at` = what this widget was on then. They differ only in the moment after a
  // swap (useDoubleBuffer), when the chart shows the next ticker before this widget has rendered it: the menu is the next one's.
  if (ctxMenu && sym !== ctxMenu.at) {
    if (sym === ctxMenu.sym) setCtxMenu({ ...ctxMenu, at: sym })
    else closeCtx()
  }
  const ctxMenuRef = useRef(null)
  // Location-aware in Y too: after the menu renders, measure it and nudge it fully
  // on-screen so a right-click near the bottom (or right) never clips off. Runs in a
  // layout effect so the correction lands BEFORE paint (no visible jump). Converges:
  // once in-bounds the guard is false, so it doesn't loop.
  useLayoutEffect(() => {
    const el = ctxMenuRef.current
    if (!ctxMenu || !el) return
    const r = el.getBoundingClientRect()
    const { innerWidth, innerHeight } = el.ownerDocument.defaultView || window   // a chart can stand in a window of its own
    const M = 8
    let nx = ctxMenu.x, ny = ctxMenu.y
    if (r.height && ctxMenu.y + r.height > innerHeight - M) ny = Math.max(M, innerHeight - M - r.height)
    if (r.width && ctxMenu.x + r.width > innerWidth - M) nx = Math.max(M, innerWidth - M - r.width)
    if (nx !== ctxMenu.x || ny !== ctxMenu.y) setCtxMenu(m => (m ? { ...m, x: nx, y: ny } : m))
  }, [ctxMenu, ctxSub])
  // Escape closes it, as it does every menu. The keyboard stays on the chart while it is open, so the key is heard on the page.
  const ctxOpen = ctxMenu !== null
  useEffect(() => {
    if (!ctxOpen) return undefined
    const onEscape = (e) => {
      if (!isTopmostLayer(ctxMenuRef.current)) return
      e.stopPropagation()
      closeCtx()
    }
    try { return registerShortcuts({ 'chartWidget.menuEscape': onEscape }) } catch { return undefined }   // one is open in another window
  }, [ctxOpen, closeCtx])

  // Saved chart-settings templates (the same `chart_templates` pref the settings
  // modal writes) — listed in the right-click "Chart template" flyout so a saved
  // look can be applied to this chart in one click.
  // (2026-11-28) a KEYED preferences reader: it re-renders only when one of these keys changes (usePreferences.js)
  const { prefs: uctPrefs } = usePreferences(true, { keys: CHART_WIDGET_PREF_KEYS })
  const chartTemplates = useMemo(() => {
    const raw = uctPrefs?.chart_templates
    try {
      const a = typeof raw === 'string' ? JSON.parse(raw) : raw
      return Array.isArray(a) ? a : []
    } catch { return [] }
  }, [uctPrefs])
  const applyChartTemplate = useCallback((t) => {
    const next = chartTemplateSettings(t)
    // ⭐ A1.3 — replace (unchanged), now undoable: "Applied template “Swing” · Undo".
    const label = `Applied template “${t?.name || 'Untitled'}”`
    if (next) {
      if (paneRef.current?.applySettingsRecorded) paneRef.current.applySettingsRecorded(next, { label, kind: 'template' })
      else paneRef.current?.applySettings?.(next)
    }
    closeCtx()
  }, [closeCtx])

  // ── Adjustable watermark (per-chart position, opts.watermarkPos) ────────────
  // Position is per-widget: a new chart widget / new layout has no opts.watermarkPos
  // so its watermark starts centered. Persisted via onOptsChange like tf.
  const wmPos = opts?.watermarkPos ?? null
  const startWatermarkAdjust = useCallback(() => { setWmAdjusting(true); closeCtx() }, [closeCtx])
  const endWatermarkAdjust = useLatestCallback((pos) => {
    // `anchor` = the spot in PIXELS from the pane's nearest edges. It's what keeps
    // the mark where it was put when the chart later changes size (company panel
    // opening, widget resize) — the x/y fraction alone re-resolves against the new
    // pane and slides the fixed-width box off the edge. Kept alongside x/y so an
    // older build (or a surface that ignores anchors) still reads the position.
    if (pos) onOptsChange?.({ ...(opts || {}), watermarkPos: { x: pos.x, y: pos.y, anchor: pos.anchor ?? null } })
    setWmAdjusting(false)
  })
  // A position saved before anchors existed gets one derived + stored on first draw.
  const adoptWatermarkAnchor = useLatestCallback((anchor) => {
    if (!anchor) return
    const cur = opts?.watermarkPos
    if (!cur || cur.anchor) return
    onOptsChange?.({ ...(opts || {}), watermarkPos: { ...cur, anchor } })
  })
  const resetWatermark = useLatestCallback(() => {
    onOptsChange?.({ ...(opts || {}), watermarkPos: null })
  })

  // Location-aware right-click item — one row keyed to WHERE the click landed,
  // opening Chart settings at the matching section. Order = priority (watermark
  // sits on top of the plot). Future self-learning items extend this.
  const widgetLook = useWidgetLook()   // on the /charts board: the right-click menu offers Widget settings
  const widgetDock = useContext(WidgetDockContext)   // → the Widget Settings window
  const ctxLocItem = ctxMenu ? (() => {
    if (ctxMenu.onWatermark) return { icon: 'pin', label: 'Watermark settings', target: 'watermark' }
    const rt = ctxMenu.region?.type
    if (rt === 'priceAxis' || rt === 'timeAxis') return { icon: 'ruler', label: 'Axis settings', target: 'axis' }
    if (rt === 'overlay') return { icon: 'sliders', label: 'MA settings', target: 'ma' }
    if (rt === 'volume') return { icon: 'chart', label: 'Volume settings', target: 'volume' }
    if (rt === 'price') {
      return ctxMenu.onCandle
        ? { icon: 'chart', label: 'Candle settings', target: 'candles' }
        : { icon: 'gear', label: 'Canvas settings', target: 'canvas' }
    }
    return null
  })() : null

  const handleBarContextMenu = useCallback((p) => {
    try { p.event?.preventDefault?.() } catch { /* noop */ }
    // Open at the click; the layout effect measures the real menu and nudges it fully
    // on-screen (so a fixed height estimate can't leave it clipped at the bottom).
    setCtxMenu({ sym: p.sym || symRef.current, at: symRef.current,
      x: Math.max(6, p.clientX), y: Math.max(6, p.clientY), rawX: p.clientX, rawY: p.clientY,
      price: p.clickPrice, bar: p.bar, currentPrice: p.currentPrice,
      resetView: p.resetView, openSettings: p.openSettings,
      clearDrawings: p.clearDrawings, hasDrawings: p.hasDrawings,
      onWatermark: p.onWatermark, region: p.region, onCandle: p.onCandle,
      reportItem: p.reportItem || null,
      // B9: the pane owner's chip rows when the click landed in an indicator pane.
      paneIndicator: p.paneIndicator && Array.isArray(p.paneIndicator.items) && p.paneIndicator.items.length
        ? p.paneIndicator : null })
  }, [])

  useEffect(() => {
    if (!ctxToast) return undefined
    const t = setTimeout(() => setCtxToast(null), ctxToast.length > 60 ? REFUSAL_MS : 1800)
    return () => clearTimeout(t)
  }, [ctxToast])

  const handleSetAlert = useCallback(() => {
    const price = ctxMenu?.price
    if (!Number.isFinite(price)) { closeCtx(); return }
    const dir = (Number.isFinite(ctxMenu?.currentPrice) && price < ctxMenu.currentPrice) ? 'below' : 'above'
    const of = ctxMenu.sym   // the ticker the price was read from, never whatever the widget is on by now
    closeCtx()
    // "Set" is the server's answer, never ours: it refuses a symbol it cannot check, and says why.
    Promise.resolve(createAlert(of, price, dir))
      .then((r) => setCtxToast(alertRefusal(r) || `Alert set: ${of} ${dir} ${alertPriceText(of, price)}`))
      .catch(() => setCtxToast('Could not set alert'))
  }, [ctxMenu, createAlert, closeCtx])

  // ── Send to Journal (Journal Widgets P5) ──────────────────────────────────
  // One action, no modal: freeze exactly what this chart shows (resolved
  // symbol, tf, merged settings, visible range) and land it as a widgetEmbed
  // — in the LAST-ACTIVE notebook note when one exists, else the capture
  // inbox. Fire the bars warm either way so the history outlives the session.
  const buildJournalCapture = useCallback(() => chartJournalCapture({
    pane: paneRef.current, symbol: symRef.current, tf: tfRef.current, settings: chartCsRef.current,
  }), [])

  // ── View holdings ──────────────────────────────────────────────────────────
  // The WIDGET owns the window (never a layer's menu, which unmounts when the chart moves to a stock): it stays up while
  // the member walks the chart through the holdings, follows the chart to another fund or index, and only its × (or the
  // button) closes it. `holdings`: the fund it lists, or null.
  const [holdings, setHoldings] = useState(null)
  const isFund = (s) => typeof s === 'string' && (s.startsWith('$IDX:') || isEtf(s))
  const symIsFund = isFund(sym)
  const [holdingsSym, setHoldingsSym] = useState(sym)
  if (holdingsSym !== sym) {   // state adjusted in render: the list and the chart change together
    setHoldingsSym(sym)
    if (holdings && symIsFund) setHoldings(sym)
  }
  const [toggleHoldings] = useState(() => (s) => setHoldings((h) => (h ? null : s)))
  const [closeHoldings] = useState(() => () => setHoldings(null))
  // a board that goes behind another board closes its window (the whole workspace behind another page keeps it)
  const holdingsUp = !!holdings   // subscribed only while a window is open: a board switch renders nothing here otherwise
  useEffect(() => (holdingsUp ? layerBoard?.subscribe?.(() => { if (layerBoard.state !== 'visible' && !layerBoard.away) setHoldings(null) }) : undefined), [layerBoard, holdingsUp])
  // what a list window opened on this chart follows (chartLink.js): its group, its look, its place
  const boxRef = useRef(null)
  const lookKey = useMemo(() => JSON.stringify(chartLookTheme(chartCs)), [chartCs])
  const chartLink = useMemo(() => ({
    group: activeColor, look: JSON.parse(lookKey), rect: () => boxRef.current?.parentElement?.getBoundingClientRect() || null,
  }), [activeColor, lookKey])
  useEffect(() => publishChartLink(widgetIdRef.current, chartLink), [chartLink])
  useWidgetDoor(() => ({
    capture: () => ({ kind: 'chart', capture: buildJournalCapture() }),
    read: () => (symIsFund || holdings ? { holdingsOpen: !!holdings } : {}),
    write: (key, v) => { if (key === 'holdingsOpen') { if (!v) setHoldings(null); else if (symIsFund) setHoldings(sym) } },
  }))

  const handleSendToJournal = useCallback(async () => {
    closeCtx()
    // Shared wire (sendToJournal.js): last-active note → inbox fallback. The
    // calendar widget's day-capture door rides the same helper — one flow,
    // every widget type.
    setCtxToast(await sendCaptureToJournal('chart', buildJournalCapture()))
  }, [buildJournalCapture, closeCtx])

  // Wave 1 (P1-1): the optional destination + comment picker, a SEPARATE
  // secondary trigger next to the one-click default above — that default
  // stays byte-identical. Captures ONCE, at the moment this menu opens, so a
  // range dragged while the member is still typing a comment can never
  // freeze a different window than what they saw when they opened it.
  const [captureMenu, setCaptureMenu] = useState(null) // {anchor, capture, label}: the label is the captured ticker's too
  const handleSendToJournalChoose = useCallback(() => {
    const anchor = { x: ctxMenu?.rawX ?? ctxMenu?.x ?? 0, y: ctxMenu?.rawY ?? ctxMenu?.y ?? 0 }
    setCaptureMenu({ anchor, capture: buildJournalCapture(), label: symRef.current })
    closeCtx()
  }, [buildJournalCapture, ctxMenu, closeCtx])

  // One-keystroke capture (Ctrl+Alt+J) — rides the exact hotkey arbitration
  // every other chart key uses: only the last-hovered chart answers, so one
  // press banks ONE chart into the inbox even with six on the board.
  // a hidden layer board (board keep-alive) captures nothing: the board in front may hold a chart of the same id
  const boardVisibility = useContext(BoardVisibilityContext)
  const boardVisibilityRef = useRef(boardVisibility)
  boardVisibilityRef.current = boardVisibility
  useEffect(() => {
    const onKey = (e) => {
      if (!(e.ctrlKey && e.altKey && (e.key === 'j' || e.key === 'J'))) return
      if (isHiddenDeskKey(e)) return
      if (boardHiddenNow(boardVisibilityRef.current)) return
      // ⛔ NOT hotkeysIsActive(): its null-means-all baseline is right for TF
      // keys (legacy behavior) but a CAPTURE with no hovered chart would fire
      // on EVERY mounted chart — N inbox rows per press. Capture demands an
      // explicit owner.
      if (activeChartRef?.current !== widgetIdRef.current) return
      e.preventDefault()
      const attrs = buildWidgetEmbedAttrs('chart', buildJournalCapture())
      kickSnapshotWarm(attrs.params)
      fetch('/api/j2/inbox', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          widgetId: 'chart', params: attrs.params,
          searchText: attrs.searchText, capturedAt: attrs.capturedAt,
        }),
      }).then((r) => setCtxToast(r.ok
        ? `${attrs.params.symbol} captured → Notebook inbox`
        : 'Capture failed — try again'))
        .catch(() => setCtxToast('Capture failed — try again'))
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [activeChartRef, buildJournalCapture])

  // Canonical, grounded Ask AI for this symbol — the same /research/:sym?section=ai
  // route TickerActions.jsx's "Ask AI about {sym}" already uses (entry-point
  // convergence). This used to post the bar's date into the general,
  // non-grounded AI Search widget/popup via aiSearchBus — a security-scoped
  // "AI search this bar" action must mean the same canonical Ask AI everywhere
  // in the app, exactly like the earlier TickerActions.jsx fix. No context
  // beyond the symbol is threaded through: canonical Ask AI has no query
  // pre-fill mechanism today, and inventing one is out of scope here.
  // C1-178: ONE opener: the menu item below and the Agent adapter's askAi both call it
  const openAskAi = useCallback(() => {
    if (!sym) return false
    navigate(`/research/${sym}?section=ai`)
    return true
  }, [sym, navigate])
  askAiRef.current = { can: () => !!sym, open: openAskAi }
  const handleAiSearch = useCallback(() => {
    closeCtx()
    openAskAi()
  }, [openAskAi, closeCtx])

  // Leverage (Stock / 2x up / 2x down) + ETF holdings, at the right of the timeframe row, for layer `ai`'s own symbol
  // (`layerActions` below). The /charts integrated header shows only the holdings button (see tfBarRight).
  // (a pick switches the FRONT pane: paneRef is the front's; one function for the widget's life, so a render hands the
  // pane no new prop for it)
  const [pickLeverage] = useState(() => (s) => paneRef.current?.changeSymbol(s))
  const symbolActionsElFor = (ai) => (
    <>
    {!layerActions[ai].idx && (
      <LeverageInverseControl
        sym={layerActions[ai].sym}
        onSelect={pickLeverage}
        themeVars={menuVars}
        /* From master fec7c5e4: the LONG/SHORT headers + factor badges
           follow the chart's candle up/down colors. Carried across the
           ChartPane extraction by hand — the merge could not do it, since
           master added this prop to the pre-extraction inline render. */
        candleColors={{ up: chartCs.candles?.upColor, down: chartCs.candles?.downColor }}
      />
    )}
    {/* ETF or UCT thematic index ($IDX:): opens a floating live watchlist of
        the fund/index constituents (a thematic index lists the theme's merged
        basket, which tracks the Theme Tracker). ViewHoldingsControl decides
        whether to render based on the symbol. */}
    <ViewHoldingsControl sym={layerActions[ai].sym} open={!!holdings} onToggle={toggleHoldings} />
    </>
  )

  // ⭐⭐ THE DOUBLE-BUFFERED NEXT ROW (2026-11-27; components/chart/useDoubleBuffer.js, doubleBuffer.js). A list-linked
  // chart keeps a second pane, hidden under this one, set to the row ahead; a press to that row shows it (a flip)
  // instead of switching this one. Decided once per widget: a board with no group scope (the drill, the screener), the
  // <Activity> keep-alive, the touch tier, the store off, or the board's shadows all taken -> one pane, as before.
  const boardVisAny = useContext(BoardVisibilityContext)   // any board handle (the <Activity> one too): it must be a layer
  const boardCharts = useContext(BoardChartsContext)       // the charts THIS board shows (pages/charts/boardCharts.js): the budget
  const [dbEligible] = useState(() => isMainTab && doubleBufferEligible({ scope: groupScope, color: activeColor, parentVis: boardVisAny }))
  const layerInstRef = useRef(DB_SLOTS.map(() => null))
  const layerElRef = useRef(DB_SLOTS.map(() => null))
  // ⚡⚡ (2026-12-19, useDoubleBuffer's imperative swap) what this widget shows OUTSIDE its layers for its symbol, which a swap
  // would leave on the old symbol until React's catch-up: the company dock or earnings strip (`sym`), the chart
  // menu; and a replay (its controls are the front layer's alone). With any of them the
  // widget is never swapped (its group takes the React flip).
  const swapOkRef = useRef(null)
  swapOkRef.current = () => !replayCutoff && !dock.company && !dock.strip && !ctxMenu
  // what the member set on this chart is the widget's: both layers read it here (components/chart/widgetChoices.js)
  const [choices] = useState(() => createWidgetChoices(DB_SLOTS.length))
  const db = useDoubleBuffer({
    eligible: dbEligible, sym, tf, tfBar: tfBarCodes, settings: activeStoredSettings, cutoff: replayLoad || null, shown: replayCutoff || null, anchor: anchorKey,
    dateDraft: dateSwap && dateSwap.sym === sym && dateSwap.tf === tf ? dateSwap.key : null,
    scope: groupScope, member: switchMember, parentVis: layerBoard,
    boardCharts,
    panes: () => layerInstRef.current, layerEls: () => layerElRef.current,
    swapOk: () => swapOkRef.current(),
    choices,
  })
  dbOnRef.current = db.on
  // each layer's pane instance; `paneRef` (the agent's, the symbol menu's door) is the FRONT one, and each layer's own
  // Time Navigator is bound to ITS pane (review of #2922, F7b)
  const [layerPaneRefs] = useState(() => DB_SLOTS.map(() => ({ current: null })))
  const [layerElFns] = useState(() => DB_SLOTS.map((i) => (el) => { layerElRef.current[i] = el }))
  // the slot's layers carry no `inert` (boardLayer.js): focus in the layer a flip hid moves to the one shown
  const [layerElsNow] = useState(() => () => layerElRef.current)
  useLayerFocusFixup(db.on ? db.front : -1, layerElsNow, db.focusFront)
  // ...and a hidden layer is only CLIPPED; it takes `visibility: hidden` for the find key, select-all and Tab alone
  useLayerRest(db.on ? db.front : -1, layerElsNow)
  // each layer's time range: the front's moves the shadow's zoom (useDoubleBuffer, F1)
  // (owner, 2026-11-27) ...and, while a date is set, the member's own move of the FRONT chart moves the date (dateNav
  // fromView), once the gesture rests (a drag or a wheel fires a range per frame)
  const memberViewTimerRef = useRef(0)
  const memberViewRef = useRef(null)
  memberViewRef.current = (i, info) => {
    if (!info?.memberMoved || !viewDateRef.current) return
    if (i != null && i !== dbFrontRef.current) return
    clearTimeout(memberViewTimerRef.current)
    memberViewTimerRef.current = setTimeout(() => { memberViewTimerRef.current = 0; dateNav.fromView() }, MEMBER_VIEW_REST_MS)
  }
  useEffect(() => () => clearTimeout(memberViewTimerRef.current), [])
  const [layerTimeRange] = useState(() => DB_SLOTS.map((i) => (r, info) => { dbViewChangedRef.current?.(i); memberViewRef.current?.(i, info) }))
  const [paneTimeRange] = useState(() => (r, info) => { memberViewRef.current?.(null, info) })
  const dbViewChangedRef = useRef(null)
  dbViewChangedRef.current = db.viewChanged
  // the workspace's mount queue is released ONCE per widget, whichever layer's chart is ready first (F7)
  const [barsReadyOnce] = useState(() => { let done = false; return () => { if (!done) { done = true; panelSlotReadyRef.current?.() } } })
  const panelSlotReadyRef = useRef(panelSlotReady)
  panelSlotReadyRef.current = panelSlotReady
  const dbFrontRef = useRef(0)
  dbFrontRef.current = db.front
  const [layerRefFns] = useState(() => DB_SLOTS.map((i) => (inst) => {
    layerInstRef.current[i] = inst
    layerPaneRefs[i].current = inst
    if (i === dbFrontRef.current) paneRef.current = inst
  }))
  useLayoutEffect(() => {
    if (db.on) paneRef.current = layerInstRef.current[db.front] || null
  }, [db.on, db.front])
  // ⚡⚡ (2026-12-14, the flip floor) EACH LAYER CARRIES ITS OWN SYMBOL'S ACTIONS (the symbol menu's rows: the leveraged
  // family, the holdings). They were the WIDGET symbol's, carried only by the pane showing it, so a flip to or from a fund
  // or a stock with a leveraged family (most of a popular list) changed BOTH layers' `slots`: both panes rendered, the
  // old front's controls unmounted and the new front's mounted, inside the press's task (the slow-PC CPU profiles, run
  // v2p-20261214T0333Z: ChartPane 5.0 ms of the arrow flip's key task at ~4x CPU, four of its five switches funds).
  // A layer's actions now follow its own symbol: made when the layer takes its row (in idle time, for the hidden one) and
  // untouched by a flip, whose layers keep their symbols. What stays the FRONT's: the leverage pick (paneRef), the Agent's
  // holdings door and the holdings window, which are the widget's.
  const actionSyms = db.on ? DB_SLOTS.map((i) => db.syms[i] || null) : [sym, null]
  const famKey = (s) => (widgetChrome && s && !String(s).startsWith('$IDX:') ? s : null)
  const actionVis = (i) => (db.on ? db.handles[i] : null)   // (the hidden layer's read leaves after its drawing, as the reads inside it do)
  const actionLev = [useSingleStockEtfs(famKey(actionSyms[0]), actionVis(0)).hasFamily, useSingleStockEtfs(famKey(actionSyms[1]), actionVis(1)).hasFamily]
  const layerActions = DB_SLOTS.map((i) => {
    const s = actionSyms[i]
    const idx = typeof s === 'string' && s.startsWith('$IDX:')
    return { sym: s, idx, lev: !!actionLev[i] && !idx, fund: !!s && (idx || isEtf(s)) }
  })
  // each layer's crosshair: the board's rule (skip our own, nothing while hidden, clear at a hide) on the LAYER's handle,
  // re-made only when that layer's symbol changes (a flip changes neither layer's symbol: no chart re-subscribes)
  const layerSubscribeCrosshair = [
    useLayerCrosshair(crosshairBus, widgetIdRef, db.handles[0], db.syms[0]),
    useLayerCrosshair(crosshairBus, widgetIdRef, db.handles[1], db.syms[1]),
  ]

  const persistRef = useRef(persistActiveSettings)
  persistRef.current = persistActiveSettings
  // ⚡ (2026-11-30, the 40 ms flip program) ONE write sink per widget for the pane's life, calling the newest one: the pane is
  // memo'd on its props (ChartPane samePaneProps), and `persistActiveSettings` changes identity with the settings it
  // writes, which re-rendered every layer's pane (the React profile: `props:onStore` on a third of a flip's pane renders).
  // The pane only calls it on a write (useChartSurfaceSettings), so the newest one is always the one called.
  // (every layer writes through this one sink: a flip hands no pane a new function)
  const [persistStable] = useState(() => (next) => persistRef.current(next))

  // ⭐ THE PANE, rendered once (one pane) or per layer (the double buffer, chart/useDoubleBuffer.js): every prop the
  // same for both layers except the symbol, the ref and the crosshair subscription (each layer's own handle gates it).
  // (lane C, PR 2.1) and the TIMEFRAME: each layer's own (the hidden one may hold the front's symbol at the member's
  // habitual next timeframe, so a timeframe press flips); the front's is always the widget's
  // (review of #3722, F4) the date the member's own pan or zoom last set (dateBoxNav.anchorFromViewFor)
  const viewKeyRef = useRef(null)
  if (anchorKey && viewDate?.fromView) viewKeyRef.current = anchorKey
  // `hidden`: a double-buffer layer behind the front (its date follows the widget's after the paint, `layerDate` above)
  // (2027-01-01) `held`: the layer's own date (useDoubleBuffer `anchs`): the date typed, or the one the front had when Enter hid it
  const layerAnchorProps = (hidden = false, held = null) => {
    const vd = held != null ? anchorOfKey(held) : hidden ? layerDate : viewDate
    const key = vd && !replayLoad ? `${vd.date}|${vd.width}` : null
    const a = key ? vd : null
    return {
      anchorDate: a ? a.date : null,
      anchorWidth: a ? a.width : null,
      hideAnchorMarker: a ? true : undefined,
      onAnchorRelease: a ? clearViewDate : undefined,
      anchorFromView: anchorFromViewFor(held, key, vd, viewKeyRef.current),
    }
  }
  // ⭐ (owner 12-08) the replay step bar's doors (StockChart renders the bar while replay is on, and the toolbar's Replay
  // button opens the workspace's Replay dialog). Present only where the workspace offers them (/charts): the Breadth drill,
  // the Notebook's frozen board and Model Book charts get none, so they show no bar and no toolbar Replay button.
  // Playback is driven by ONE chart (the one whose ▶ was pressed); every linked chart follows the shared cutoff.
  const replayOn = !!replayCutoff
  // (2027-01-02) where the step bar stands, for both charts of this widget (chart/replaySeat.js); a new one for each replay
  const replaySeat = useMemo(() => (replayOn ? createReplaySeat() : null), [replayOn])
  const replayControls = useMemo(() => (stepReplayTo ? {
    active: replayOn,
    playing: replayPlayId != null,
    driving: replayPlayId != null && replayPlayId === widgetIdRef.current,
    speed: replaySpeed ?? 1,
    step: stepReplayTo,
    play: (on) => setReplayPlayId?.(on ? widgetIdRef.current : null),
    setSpeed: (s) => setReplaySpeed?.(s),
    exit: () => exitReplay?.(),
    start: (iso) => startReplayAt?.(iso),
  } : null), [stepReplayTo, replayOn, replayPlayId, replaySpeed, setReplayPlayId, setReplaySpeed, exitReplay, startReplayAt])
  // a chart that drove playback and goes away (closed, a new layout) stops it: no ⏸ is left with nothing playing
  const replayPlayIdRef = useRef(replayPlayId)
  replayPlayIdRef.current = replayPlayId
  useEffect(() => () => {
    if (replayPlayIdRef.current != null && replayPlayIdRef.current === widgetIdRef.current) setReplayPlayId?.(null)
  }, [setReplayPlayId])
  const heldDateOf = (i) => (i != null ? db.anchs?.[i] ?? null : null)
  const markDayOf = (s) => (hostOverlay?.markDayFor ? hostOverlay.markDayFor(s) : markDay)   // (F4) this pane's symbol's
  const renderPane = (paneSym, paneRefArg, paneSubscribeCrosshair, layerIdx = null, ai = layerIdx ?? 0, acts = layerActions[ai]) => (
        <ChartPane
          ref={paneRefArg}
          sym={paneSym}
          tf={layerIdx != null && layerIdx !== db.front && db.tfs?.[layerIdx] ? db.tfs[layerIdx] : tf}
          onSymbolChange={handleSymbolChange}
          onTypedIntent={handleTypedIntent}
          onTypedTail={handleTypedTail}
          typedIntentTfs={groupTfSet}
          onTfChange={setTf}
          onTfIntent={db.on ? db.prepareTf : null}
          allowEconomic
          chartFeatures={chartFeatures}
          stored={activeStoredSettings}
          onStore={persistStable}
          chartId={paneChartId}
          chartsTheme={chartsTheme}
          onApplyThemeAll={applyThemeToAllCharts}
          onApplyThemeAllWidgets={applyThemeToAllWidgets}
          applyToAllCharts={applyToAllCharts}
          onActivate={markActive}
          onAdjustWatermark={startWatermarkAdjust}
          onResetWatermark={resetWatermark}
          watermarkCustomized={!!wmPos}
          stockChartProps={{
            // (F4) a host's price lines for THIS pane's symbol
            ...((paneSym === sym ? hostPriceLines : (hostOverlay?.priceLinesFor?.(paneSym) || null))?.length
              ? { priceLines: paneSym === sym ? hostPriceLines : hostOverlay.priceLinesFor(paneSym) } : {}),
            onTimeRangeChange: layerIdx != null ? layerTimeRange[layerIdx] : paneTimeRange,
            // (the abandoned re-target) a new value renders this layer's pane and chart again (useDoubleBuffer `nonces`)
            ...(layerIdx != null && db.renderNonces?.[layerIdx] ? { layerRenderNonce: db.renderNonces[layerIdx] } : {}),
            onCrosshairMove: reportCrosshair,
            tfBarCodes,   // (lane C, #2996 F2) the habitual timeframes the chart prepares are the bar's (custom codes too)
            subscribeCrosshair: paneSubscribeCrosshair,
            hotkeysActive: hotkeysIsActive,
            onBarContextMenu: handleBarContextMenu,
            // Adjustable watermark: per-chart position + explicit adjust mode.
            // lockWatermark stays the pane's default (true); StockChart unlocks the
            // drag itself while watermarkAdjusting is set.
            watermarkX: wmPos?.x ?? null,
            watermarkY: wmPos?.y ?? null,
            watermarkAnchor: wmPos?.anchor ?? null,
            watermarkAdjusting: wmAdjusting,
            onWatermarkAdjustEnd: endWatermarkAdjust,
            onWatermarkAnchor: adoptWatermarkAnchor,
            // ⭐ UCT RS 3-09 — the workspace mounts a Compare Symbols panel (desktop
            // only), so a readout row may offer "Open the rotation map". Any other
            // host of this widget (breadth drill, screener focus) leaves it off.
            canOpenCompare: canOpenCompare === true,
            // ⭐ WHICH CHART (Phase C Task 12). `ChartPane` spreads
            // `stockChartProps` onto `StockChart`, which forwards it to
            // `ChartToolbar` → `IndicatorAlertPopover` → the `?scope=` request.
            chartId: paneChartId,
            // The workspace's mount queue: this panel's bars are up, so the next queued one may
            // start. Once per mount (StockChart's latch); null outside the main board.
            onBarsReady: panelSlotReady ? (layerIdx != null ? barsReadyOnce : panelSlotReady) : undefined,
            // Custom-Period Sort: drag-to-highlight mode + the completed selection,
            // tagged with THIS chart's symbol for the config popover's % readout.
            periodSelect: !!periodSortMode,
            onPeriodSelected: periodSortMode
              ? (start, end, pct) => wsOnPeriodSelected?.(sym, start, end, pct, widgetIdRef.current)
              : undefined,
            onPeriodCancel: periodSortMode ? wsOnPeriodCancel : undefined,
            // Replay Mode "Pick on chart": click/drag to choose the cutoff. Only the active
            // chart is armed (replayArmPick is a single workspace flag; the active chart is
            // the one the user is looking at when they hit "Pick on chart").
            replayPick: !!replayArmPick,
            onReplayCutoffPicked: replayArmPick ? wsOnReplayCutoffPicked : undefined,
            onReplayPickCancel: replayArmPick ? wsOnReplayPickCancel : undefined,
            // Replay mode: hide every bar after this ISO date (null = normal chart) + show
            // the "Exit Replay Mode" pill centered in this chart's clear top area.
            replayCutoff: replayLoad || null,
            // (owner 12-08) the day shown under the step bar: StockChart filters to it; the load day above stays put
            replayViewCutoff: replayCutoff || null,
            // the step bar (and its playback, its keys, the Agent's door) on the FRONT layer only WHILE A REPLAY RUNS: a hidden
            // double-buffer layer holds another symbol, and a second driver would step the shared day from that symbol's bars.
            // ⚡ (2026-12-11, a render probe on four linked charts: every flip rendered BOTH layers' StockChart of every widget,
            // for this prop alone, null on one and the object on the other, swapped by the flip) with no replay running the
            // two layers hold the same object, so a flip changes no prop. Outside a replay the controls only start one, from
            // the toolbar's button (on the hidden layer: not on screen) or the Agent, which addresses the front pane.
            replayControls: !replayOn || layerIdx == null || layerIdx === db.front ? replayControls : null,
            replaySeat,
            onOpenReplay: openReplay || null,
            // (owner, 2026-11-27) the date the member went to (the date box): every symbol opens framed there
            ...layerAnchorProps(layerIdx != null && layerIdx !== db.front, heldDateOf(layerIdx)),
            // FULLY freeze live in replay: replay is static historical data, so kill the SSE
            // subscription + the per-tick live-price re-render (was left on, which churned the
            // chart every ~100ms — candles flickering off/on + a laggy crosshair). Same as Model
            // Book's static charts. null cutoff → undefined → StockChart's live default (true).
            liveUpdates: replayCutoff ? false : undefined,
            // A host whose own control turns replay off (the Breadth drill's header chip) sets
            // `showReplayExit: false`: the chart then shows no pill. Absent = shown (/charts).
            // (owner 12-08) with the step bar up its ✕ is the exit: no pill on any layer (a hidden layer has no bar of its own)
            onExitReplay: ((replayCutoff || startMarker) && showReplayExit !== false && !(replayCutoff && replayControls)) ? exitReplay : undefined,
            // Custom-Period Sort "Mark start date": either a thin gold vertical LINE (overlay)
            // or paint the start-date CANDLE gold (highlightBarTime). Only one is active.
            startMarker: startMarker && startMarkerStyle === 'line' ? startMarker : null,
            // …else the breadth drill's "Mark day" (workspace `markDay`): the scan day's candle
            // (or session, intraday) in one high-contrast color, body + border + wick.
            highlightBarTime: startMarker && startMarkerStyle === 'candle' ? startMarker : (markDayOf(paneSym) || undefined),
            highlightColor: startMarker && startMarkerStyle === 'candle' ? resolveThemeColor('--ut-gold', '#c9a84c') : (markDayOf(paneSym) ? markDayColor : undefined),
            // Gold BODY only — keep the chart's own border + wick colors on the marker candle.
            highlightBodyOnly: startMarker && startMarkerStyle === 'candle' ? true : undefined,
          }}
          slots={{
            // T3 integrated header (/charts board only): the identity row becomes this
            // widget's title bar — link dot left, window controls right, drag handle.
            headerLeft: widgetChrome?.left ?? null,
            headerRight: widgetChrome?.right ?? null,
            // (F4) the symbol menu's actions are the LAYER's own symbol's (`layerActions`, 2026-12-14): a flip changes none
            symbolActions: widgetChrome && (acts.lev || acts.fund) ? (
              <>
                {acts.lev && (
                  <div className={styles.symActRow}>
                    <span className={styles.symActLabel}>Leveraged ETFs</span>
                    <LeverageInverseControl
                      variant="tabs"
                      sym={acts.sym}
                      onSelect={pickLeverage}
                      themeVars={menuVars}
                      candleColors={{ up: chartCs.candles?.upColor, down: chartCs.candles?.downColor }}
                    />
                  </div>
                )}
                {acts.fund && (
                  <div className={styles.symActRow}>
                    <span className={styles.symActLabel}>Top holdings</span>
                    <ViewHoldingsControl row sym={acts.sym} open={!!holdings} onToggle={toggleHoldings} />
                  </div>
                )}
              </>
            ) : null,
            // (2026-11-30, zero shifts) the ▾'s place is the chart widget's whether this symbol has actions or not
            symbolActionsSlot: !!widgetChrome,
            identityDragClass: widgetChrome?.dragHandleClass ?? null,
            /* Chart tab strip — renders only once ≥1 extra tab exists, so a
               single-chart widget is visually unchanged. Each tab is an
               independent chart profile. */
            top: extraTabs.length > 0 ? (
              <ChartTabStrip
                tabs={tabList}
                activeIndex={activeTabIdx}
                tabColors={tabColors}
                onSelect={handleSelectTab}
                onAdd={handleAddTab}
                onClose={handleCloseTab}
                onRename={handleRenameTab}
                onCycleColor={handleCycleTabColor}
              />
            ) : null,
            // Time Navigator — seated right after the timeframe buttons, before the
            // MARKET CAP / NEXT EARNINGS / UCT RATING info fields.
            tfBarAfterTf: <ChartDateNav paneRef={layerIdx != null ? layerPaneRefs[layerIdx] : paneRef} themeVars={menuVars}
              nav={dateNav} anchored={heldDateOf(layerIdx) != null ? heldDateOf(layerIdx) !== ANCHOR_PRESENT : !!anchorKey} onLatest={clearViewDate} onDraft={onDateDraft} onRest={onDateRest} />,
            tfBarRight: (
              <>
                {isMainChart && (
                  <span className={styles.mainChartMark} data-testid="main-chart-mark"
                    title="Your main chart. Every other chart in the app uses its settings, indicators and header. To change it, right-click another chart and pick Use as my main chart.">
                    Main
                  </span>
                )}
                {/* TERM-055 split-adjustment label + "As traded" toggle: removed from the chart
                    header (owner 2026-11-13). components/chart/AdjustmentLabel.jsx is kept
                    intact so it can be re-seated here later. */}
                {/* /charts integrated header (owner 11-11): no leveraged-ETF switcher; the
                    ETF holdings button keeps its seat. Elsewhere: both, unchanged. */}
                {/* /charts chart widget: leverage + holdings live in the symbol menu (▾). */}
                {!widgetChrome && symbolActionsElFor(ai)}
                {/* Add-tab entry point — only when the strip isn't showing yet (0
                    extra tabs). Once a tab exists, the strip's own + button takes over. */}
                {/* Integrated /charts header (owner 11-11): no New-chart-tab button here. */}
                {extraTabs.length === 0 && !widgetChrome && (
                  <button
                    type="button"
                    className={styles.chartSettingsBtn}
                    onClick={handleAddTab}
                    title="New chart tab (independent settings, loads as UCT Default)"
                    data-guide="chart.addTab"
                    aria-label="New chart tab"
                  >
                    <UIcon name="plus" size={15} />
                  </button>
                )}
              </>
            ),
            /* The slot after the gear (Share-to-Floor's, then the Company and
               Earnings toggles'). It holds the one Add to Chart door now. */
            // Integrated /charts header (owner 11-11): no Add-to-chart button — the same
            // surface stays one click away through the settings gear.
            tfBarEnd: widgetChrome ? null : (
              <>
                {/* ⭐ ADD TO CHART — the ONE door to everything a chart can carry
                    (indicators, symbols, breadth, fundamentals, Research). Opens
                    Chart settings straight into Indicators' add surface. Beside
                    the gear because it opens the gear's own modal; deliberately
                    NOT the `+` above, which is New chart tab. */}
                <button
                  type="button"
                  className={styles.chartSettingsBtn}
                  onClick={() => paneRef.current?.openSettings('add')}
                  title="Add to Chart"
                  aria-label="Add to Chart"
                  data-testid="add-to-chart"
                >
                  <UIcon name="ind-series" size={15} />
                </button>
                {/* ⚰️ THE EARNINGS-STRIP AND COMPANY-INFO TOGGLES STOOD HERE —
                    two permanent header icons for two features. Both are
                    Indicators → Add to Chart → Research rows now; Company Info's
                    temporary collapse lives on the panel itself (chevron + edge
                    rail), so nothing about either needed header space. */}
              </>
            ),
            overlay: (ctxToast || pendingCueSym) ? (
              <>
                {ctxToast ? <div className={styles.flagToast}>{ctxToast}</div> : null}
                {pendingCueSym && (layerIdx == null || layerIdx === db.front) ? <PendingSwitchCue sym={pendingCueSym} /> : null}
              </>
            ) : null,
          }}
        />
  )

  return (
    <PaintMemberContext.Provider value={switchMember}>
      <ChartDetailDock sym={sym} dock={dock} setDock={setDock} onPickSymbol={handleSymbolChange} chartSettings={activeStoredSettings} canvas={chartCanvasColor(chartCs, chartsTheme)} onGoToDate={goToDateRef.current}>
      {db.on ? (
        <div className={dbStyles.slot} data-double-buffer="">
          {/* (review of #2932) a pane's refocus after a typed Enter that flipped lands in the pane shown now (ChartPane) */}
          <LayerFrontFocusContext.Provider value={db.focusFront}>
          {db.handles.map((_, i) => (db.syms[i] ? (
            <div key={i} ref={layerElFns[i]} {...boardLayerProps(i !== db.front, dbStyles.layer, { keepLayout: true })} data-db-layer={i === db.front ? 'front' : 'shadow'}>
              <BoardVisibilityContext.Provider value={db.handles[i]}>
                <LayerSwrConfig vis={db.handles[i]}>
                  <LayerPaintContext.Provider value={db.reporters[i]}>
                    <LayerChoicesContext.Provider value={choices.layers[i]}>
                      {renderPane(db.syms[i], layerRefFns[i], layerSubscribeCrosshair[i], i)}
                    </LayerChoicesContext.Provider>
                  </LayerPaintContext.Provider>
                </LayerSwrConfig>
              </BoardVisibilityContext.Provider>
            </div>
          ) : null))}
          </LayerFrontFocusContext.Provider>
        </div>
      ) : renderPane(sym, paneRef, subscribeCrosshair)}
      </ChartDetailDock>
      <span ref={boxRef} hidden />
      {holdings && (
        <Suspense fallback={null}>
          <EtfHoldingsPanel sym={holdings} link={chartLink} host={boxRef.current?.closest('[data-charts-theme]') || null} onClose={closeHoldings} />
        </Suspense>
      )}
      {/* ── Chart right-click menu ── */}
      {ctxMenu && (
        <>
          <div
            className={styles.chartCtxBackdrop}
            onClick={closeCtx}
            // touch-menu: the backdrop only CLOSES the chart menu
            onContextMenu={(e) => { e.preventDefault(); closeCtx() }}
          />
          <div ref={ctxMenuRef} className={styles.chartCtxMenu} data-escape-layer="" data-menus={menusOfPage()} style={{ left: ctxMenu.x, top: ctxMenu.y, ...(menusOfPage() ? null : menuVars) }} role="menu" data-guide="chart.contextMenu">
            {ctxSub === 'add' ? (
              /* Add-widget picker — same roster the workspace Widgets menu shows.
                 Selecting one drops it onto the canvas as a floating widget. */
              <>
                <button type="button" className={styles.chartCtxItem} onClick={() => setCtxSub(null)}>‹ Back</button>
                <div className={styles.menuDivider} />
                {/* the window less the "Back" row, its line and 8 px at each end: the menu itself is moved up until it fits */}
                <div style={{ maxHeight: Math.max(160, window.innerHeight - 66), overflowY: 'auto' }}>
                  {(host?.tabTypes || ADD_WIDGET_TYPES).map(t => (
                    <button
                      key={t}
                      type="button"
                      className={styles.chartCtxItem}
                      onClick={() => { floatNewWidget?.(t, { x: ctxMenu.rawX, y: ctxMenu.rawY }); closeCtx() }}
                    >
                      <UIcon name={host?.types[t]?.icon || catalogMeta(t).icon} size={14} className={styles.chartCtxIcon} />{ADD_WIDGET_LABELS[t] || host?.types[t]?.label || t}
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <>
                {/* Reset view leads the menu (owner 11-15): the one action reached for most. */}
                <button type="button" className={styles.chartCtxItem} data-menu-id="reset" onClick={() => {
                  ctxMenu.resetView?.(); closeCtx()
                  // Return focus to the chart so type-to-search works immediately (else
                  // the first keypress hits a global drawing-tool hotkey, not the search).
                  requestAnimationFrame(() => { try { paneRef.current?.focus?.() } catch { /* noop */ } })
                }}>
                  <UIcon name="refresh" size={14} className={styles.chartCtxIcon} />Reset view
                </button>
                {/* ── B9 · The indicator pane under the pointer ──
                    A right-click inside an indicator's own pane leads with that
                    indicator's rows: the legend chip's rows and handlers, built
                    by StockChart (`paneMenuItems`), so this menu and the chip
                    cannot drift. The chart menu continues below the rule. */}
                {ctxMenu.paneIndicator && (
                  <>
                    {ctxMenu.paneIndicator.items.map((row) => {
                      if (row.key === 'preset' && Array.isArray(row.submenu)) {
                        return (
                          <div key={row.key} className={styles.chartCtxSubWrap}>
                            <button
                              type="button"
                              className={`${styles.chartCtxItem} ${presetFlyout ? styles.chartCtxItemOpen : ''}`}
                              data-menu-id="pane-preset"
                              aria-haspopup="true"
                              aria-expanded={presetFlyout}
                              onClick={() => { setTplFlyout(false); setPresetFlyout(v => !v) }}
                            >
                              <UIcon name={row.icon} size={14} className={styles.chartCtxIcon} />{row.label}
                              <span className={styles.chartCtxTrail} data-preset-current="">{row.trailing}</span>
                              <span className={styles.chartCtxCaret} aria-hidden="true">▸</span>
                            </button>
                            {presetFlyout && (
                              <div className={styles.chartCtxFlyout} role="menu" aria-label="Preset">
                                {row.submenu.map(s => (
                                  <button
                                    key={s.key}
                                    type="button"
                                    role="menuitemradio"
                                    aria-checked={!!s.checked}
                                    className={styles.chartCtxItem}
                                    data-menu-id={`pane-${s.key}`}
                                    // Custom is a state, not a choice: shown, ticked when
                                    // nothing matches, never pressable (chipMenu.presetSubmenu).
                                    disabled={!s.onClick}
                                    title={s.origin || undefined}
                                    onClick={() => { s.onClick?.(); closeCtx() }}
                                  >
                                    <span className={styles.chartCtxCheck} aria-hidden="true">
                                      {s.checked ? <UIcon name="check" size={13} gold={false} /> : null}
                                    </span>
                                    <span className={styles.chartCtxTplName}>{s.label}</span>
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        )
                      }
                      // A refused row (a read-only alert form) is shown with its
                      // reason, never hidden and never live.
                      const refused = typeof row.disabled === 'string' && row.disabled ? row.disabled : null
                      return (
                        <button
                          key={row.key}
                          type="button"
                          className={styles.chartCtxItem}
                          data-menu-id={`pane-${row.key}`}
                          disabled={!!refused || !row.onClick}
                          title={refused ? `Unavailable: ${refused}` : undefined}
                          onClick={() => { closeCtx(); row.onClick?.() }}
                        >
                          <UIcon name={row.icon} size={14} className={styles.chartCtxIcon} />{row.label}
                        </button>
                      )
                    })}
                    <div className={styles.menuDivider} />
                  </>
                )}
                {/* ── Price action (at the clicked bar) ── */}
                {Number.isFinite(ctxMenu.price) && (
                  <>
                    <div className={styles.chartCtxLabel} aria-hidden="true">At this price</div>
                    <button type="button" className={styles.chartCtxItem} data-menu-id="set-alert" onClick={handleSetAlert}>
                      <UIcon name="bell" size={14} className={styles.chartCtxIcon} />
                      Set alert @ {alertPriceText(ctxMenu.sym, ctxMenu.price)}
                    </button>
                  </>
                )}
                {/* ── Chart actions ── */}
                <div className={styles.chartCtxLabel} aria-hidden="true">This chart</div>
                <button type="button" className={styles.chartCtxItem} data-menu-id="journal" onClick={handleSendToJournal}>
                  <UIcon name="journal" size={14} className={styles.chartCtxIcon} />Send to Journal
                </button>
                <button type="button" className={styles.chartCtxItem} data-menu-id="journal-choose" onClick={handleSendToJournalChoose}>
                  <UIcon name="journal" size={14} className={styles.chartCtxIcon} />Send to Journal (choose where)…
                </button>
                {/* ── Location-aware section — ONE item keyed to WHERE the user
                    right-clicked (watermark / price axis / moving average / candle /
                    blank canvas), opening Chart settings at the matching section. ── */}
                <div className={styles.chartCtxLabel} aria-hidden="true">Settings</div>
                {ctxLocItem && (
                  <>
                    <button type="button" className={styles.chartCtxItem} data-menu-id={`settings-${ctxLocItem.target}`} onClick={() => { paneRef.current?.openSettings(ctxLocItem.target); closeCtx() }}>
                      <UIcon name={ctxLocItem.icon} size={14} className={styles.chartCtxIcon} />{ctxLocItem.label}
                    </button>
                  </>
                )}
                {/* ── Chart configuration ── */}
                <button type="button" className={styles.chartCtxItem} data-menu-id="settings" onClick={() => { paneRef.current?.openSettings(); closeCtx() }}>
                  <UIcon name="gear" size={14} className={styles.chartCtxIcon} />Chart settings
                </button>
                {canBecomeMain && (
                  <button type="button" className={styles.chartCtxItem} data-menu-id="main-chart" onClick={() => {
                    const ok = ws.chooseMainChart?.(paneChartId)
                    setCtxToast(ok ? 'This is now your main chart. Every other chart follows it.' : 'Your main chart was not changed. Try again from the Charts page.')
                    closeCtx()
                  }}>
                    <UIcon name="pin" size={14} className={styles.chartCtxIcon} />Use as my main chart
                  </button>
                )}
                {widgetLook && (
                  <button type="button" className={styles.chartCtxItem} data-menu-id="settings-widgets" onClick={() => { if (widgetDock) widgetDock.open(null); else paneRef.current?.openSettings('widgets'); closeCtx() }}>
                    <UIcon name="columns" size={14} className={styles.chartCtxIcon} />Widget settings
                  </button>
                )}
                <div className={styles.chartCtxSubWrap}>
                  <button
                    type="button"
                    className={`${styles.chartCtxItem} ${tplFlyout ? styles.chartCtxItemOpen : ''}`}
                    data-menu-id="template"
                    aria-haspopup="true"
                    aria-expanded={tplFlyout}
                    onClick={() => { setPresetFlyout(false); setTplFlyout(v => !v) }}
                  >
                    <UIcon name="copy" size={14} className={styles.chartCtxIcon} />Chart template
                    <span className={styles.chartCtxCaret} aria-hidden="true">▸</span>
                  </button>
                  {tplFlyout && (
                    <div className={styles.chartCtxFlyout} role="menu">
                      {chartTemplates.length === 0 ? (
                        <div className={styles.chartCtxFlyoutEmpty}>
                          No saved templates yet. Save one from Chart settings → Templates.
                        </div>
                      ) : (
                        chartTemplates.map(t => (
                          <button
                            key={t.id}
                            type="button"
                            className={styles.chartCtxItem}
                            title={`Apply "${t.name || 'Untitled'}" to this chart`}
                            onClick={() => applyChartTemplate(t)}
                          >
                            <UIcon name="sliders" size={14} className={styles.chartCtxIcon} />
                            <span className={styles.chartCtxTplName}>{t.name || 'Untitled'}</span>
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>
                <div className={styles.chartCtxLabel} aria-hidden="true">Add</div>
                {/* a page with a fixed set of widgets (the breadth drill) has no board to add to: no row there */}
                {floatNewWidget !== null && (
                  <button type="button" className={styles.chartCtxItem} data-menu-id="add-widget" onClick={() => setCtxSub('add')}>
                    <UIcon name="plus" size={14} className={styles.chartCtxIcon} />Add widget<span className={styles.chartCtxCaret} aria-hidden="true">▸</span>
                  </button>
                )}
                {/* /charts integrated header has no New-chart-tab button (owner 11-11) — the
                    door lives here instead, so chart tabs stay creatable. Once a tab exists
                    the tab strip's own + takes over, exactly as before. */}
                {widgetChrome && extraTabs.length === 0 && (
                  <button type="button" className={styles.chartCtxItem} data-menu-id="new-chart-tab" onClick={() => { handleAddTab(); closeCtx() }}>
                    <UIcon name="plus" size={14} className={styles.chartCtxIcon} />New chart tab
                  </button>
                )}
                {/* ── Drawings ── */}
                {ctxMenu.hasDrawings && (
                  <>
                    <div className={styles.chartCtxLabel} aria-hidden="true">Drawings</div>
                    <button type="button" className={styles.chartCtxItem} data-menu-id="clear-draw" onClick={() => { ctxMenu.clearDrawings?.(); setCtxToast('Drawings cleared'); closeCtx() }}>
                      <UIcon name="trash" size={14} className={styles.chartCtxIcon} />Clear all drawings
                    </button>
                  </>
                )}
                {ctxMenu.bar && (
                  <button type="button" className={`${styles.chartCtxItem} ${styles.chartCtxAi}`} data-menu-id="ask-ai" onClick={handleAiSearch}>
                    <UIcon name="compass" size={14} className={styles.chartCtxIcon} />Ask the UCT Agent about {sym}
                  </button>
                )}
                {ctxMenu.reportItem && (
                  <button type="button" className={styles.chartCtxItem} data-menu-id="report-bar" onClick={() => { const it = ctxMenu.reportItem; closeCtx(); it.onSelect() }}>
                    <UIcon name="flag" size={14} className={styles.chartCtxIcon} />{ctxMenu.reportItem.label}
                  </button>
                )}
              </>
            )}
          </div>
        </>
      )}

      {captureMenu && (
        <CaptureMenu
          open
          onClose={() => setCaptureMenu(null)}
          anchor={captureMenu.anchor}
          widgetId="chart"
          capture={captureMenu.capture}
          label={captureMenu.label}
          onSent={(msg) => setCtxToast(msg)}
        />
      )}
    </PaintMemberContext.Provider>
  )
}
