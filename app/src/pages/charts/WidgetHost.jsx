import { WidgetIdContext } from './density/widgetDock'
import { widgetDensityAttrs } from './density/boardDensity'
import { useFrameHold } from './density/frameHold'
import { lazy, memo, Suspense, useCallback, useMemo, useRef, useState, useLayoutEffect, cloneElement, Activity, createContext, useContext, startTransition } from 'react'
import { sameStructure } from '../../components/chart/pane/samePaneProps'
import { WidgetDoorContext } from './widgetDoors'
import { lazyDoor, DoorBoundary, DoorBody } from '../../components/lazyDoor'
import { PanelSlotContext } from './panelSlot'
import ChartWidget from './widgets/ChartWidget'
import WatchlistWidget from './widgets/WatchlistWidget'
import ThemesWidget from './widgets/ThemesWidget'
import ScannerWidget from './widgets/ScannerWidget'
import FundamentalsWidget from './widgets/FundamentalsWidget'
import BreadthWidget from './widgets/BreadthWidget'
import IndexesWidget from './widgets/IndexesWidget'
import MarketContextWidget from './widgets/MarketContextWidget'
import AiSearchWidget from './widgets/AiSearchWidget'
import NewsWidget from './widgets/NewsWidget'
// Lazy — the Notebook pulls the TipTap bundle; keep it OUT of the base charts chunk
// so it only loads when a Notebook widget is actually mounted.
const NotebookWidget = lazy(() => import('./widgets/NotebookWidget'))
import ProfileWidget from './widgets/ProfileWidget'
import AlertsWidget from './widgets/AlertsWidget'
import CalendarWidget from './widgets/CalendarWidget'
import OptionsFlowWidget from './widgets/OptionsFlowWidget'
import PeriodSortWidget from './widgets/PeriodSortWidget'
import NewHighsLowsWidget from './widgets/NewHighsLowsWidget'
import VolumeScanWidget from './widgets/VolumeScanWidget'
import TradeExchangeNewsWidget from './widgets/TradeExchangeNewsWidget'
import IndicatorsWidget from './widgets/IndicatorsWidget'
// ⭐ (2026-11-29, the cold first open) THE NH/NL PULSE AND THE SCATTER ARE THEIR OWN CHUNKS: they draw with echarts (echarts-for-react), and their
// static imports put echarts + zrender into the /charts first-open graph of every board. `lazyDoor` (#3180): synchronous
// once loaded, the neutral "Loading…" placeholder until then, a failed load is a retry (lazyDoor's DoorBoundary), never a
// reload. Rail: chartsGraphNoEcharts.test.js.
// (one declaration carries the import: the registry census reads WORKSPACE_WIDGETS' bindings by the import in the init)
let nhnlPulseDoor = null
const NhnlPulseWidget = (nhnlPulseDoor = lazyDoor(() => import('./widgets/NhnlPulseWidget'))).Component
let scatterDoor = null
const ScatterWidget = (scatterDoor = lazyDoor(() => import('./widgets/ScatterWidget'))).Component
// The Portfolio widget brings the Journal's forms with it: loaded only on a board that has one.
let portfolioDoor = null
const PortfolioWidget = (portfolioDoor = lazyDoor(() => import('./widgets/portfolio/PortfolioWidget'))).Component
/** Tests only: the two widget doors (a load elsewhere is `door.preload()`). */
export const __widgetDoorsForTests = { nhnlPulse: nhnlPulseDoor, scatter: scatterDoor, portfolio: portfolioDoor }
import WidgetHeader from './WidgetHeader'
import { profWrap } from '../../lib/ReactProfBoundary'
import { useBodySurface } from './uctSurface'
import { UctHeaderSlotContext, UCT_ONE_ROW_MIN_W, UCT_ICON_ONLY_TITLE } from './uctHeaderSlot'
import { WidgetChromeContext } from './widgetChromeContext'
import { chromeStyleVars } from './widgetChrome'
import { holdsCanvas } from './widgets/nhnlSettings'
import { SITE_HEADER_INK, isDarkCanvas, lightHeadVars } from '../../components/chart/pane/headerChrome'
import { WidgetLookContext } from './widgetLookContext'
import { editsOwnLook } from './matchChartLook'
import { effectiveGroup } from './colorGroups'
import useExtraGroupsEnabled from './useExtraGroupsEnabled'
import ErrorBoundary from '../../components/ErrorBoundary'
import { WidgetShotContext } from './share/widgetShotContext'
import WidgetShotPopover from './share/WidgetShotPopover'
import ReportThis from '../../components/ReportThis'
import { noteChartFault } from './chartFaults'
import { useWorkspace } from './WorkspaceContext'
import usePlacedTheme, { PlacedThemeContext } from '../../hooks/usePlacedTheme'
import {
  resolveActiveTab, resolveWidgetTab, orderedWidgetTabList, moveWidgetTab,
  addWidgetTab, closeWidgetTab, setActiveWidgetTab, renameWidgetTab,
  patchActiveTabColor, patchActiveTabOpts,
} from './widgetTabs'
import { labelMap, THEME_FOLLOW_TYPES, catalogMeta } from '../../widgets/registry'
import { HostWidgetsContext } from './hostWidgets'
import { menuVarsForCanvas, luminance, parseColor } from '../../utils/dividerColor'
import styles from './ChartsWorkspace.module.css'

const TYPE_LABEL = labelMap('header')
/** (keep-alive of visited tabs) how many tabs of one slot stay mounted, hidden */
export const TAB_KEEP_MAX = 4
/** a hidden kept tab's header slots: none (only the shown tab portals into the header row) */
/** (review of #3845) The first child of `el` that is displayed (a kept hidden tab's header row may sit first: display:none). */
export function firstShownChild(el) {
  const view = el?.ownerDocument?.defaultView
  let row = el?.firstElementChild || null
  while (row && view && view.getComputedStyle(row).display === 'none') row = row.nextElementSibling
  return row
}
/** (review of #3845) is this kept tab the one shown (true) or hidden (false): its body's error boundary resets when it is
 *  shown again (a switch away and back used to remount it and so cleared a tripped one) */
const TabShownContext = createContext(true)
const PARKED_HEADER_SLOTS = Object.freeze({ row: null, rowAlways: null, rowIsSub: false, controls: null, claim: null, setScale: null })

// THE /charts host binding: registry id → { component, props }. The metadata
// registry (src/widgets/registry.js) deliberately carries no component refs, so
// each host owns its binding map; registry.test.js pins that every registered
// id has an entry here AND that each props builder keeps the EXACT prop shape
// the old WidgetBody switch passed — those shapes are load-bearing (breadth
// takes no `color`, themes no `onOptsChange`, aisearch only `color`, and only
// chart gets `chartId`).
const standardProps = ({ colorKey, opts, onOptsChange }) => ({ color: colorKey, opts, onOptsChange })
export const WORKSPACE_WIDGETS = {
  // ⭐ `chartId` (Phase C Task 12): the slot's own PERSISTED id, which is what
  // makes a chart's alerts scopable to it. `groupId` is already per-tab and
  // already stable across reloads — see its declaration in `WidgetHost`.
  chart: {
    component: ChartWidget,
    props: ({ colorKey, opts, onOptsChange, groupId }) => ({ color: colorKey, opts, onOptsChange, chartId: groupId }),
  },
  watchlist: { component: WatchlistWidget, props: standardProps },
  themes: { component: ThemesWidget, props: ({ colorKey, opts, onOptsChange }) => ({ color: colorKey, opts, onOptsChange }) },
  scanner: { component: ScannerWidget, props: standardProps },
  fundamentals: { component: FundamentalsWidget, props: standardProps },
  breadth: { component: BreadthWidget, props: ({ opts, onOptsChange }) => ({ opts, onOptsChange }) },
  // Market-wide readings: no symbol, so no `color` — the breadth prop shape.
  indexes: { component: IndexesWidget, props: ({ opts, onOptsChange }) => ({ opts, onOptsChange }) },
  // …and market context has no per-widget options either, so it receives NONE
  // (the aisearch idiom: a widget takes what it uses). Growing one is a
  // decision the registry rail makes visible.
  marketcontext: { component: MarketContextWidget, props: ({ opts, onOptsChange }) => ({ opts, onOptsChange }) },
  aisearch: { component: AiSearchWidget, props: ({ colorKey }) => ({ color: colorKey }) },
  news: { component: NewsWidget, props: standardProps },
  notebook: { component: NotebookWidget, props: standardProps },
  profile: { component: ProfileWidget, props: standardProps },
  alerts: { component: AlertsWidget, props: standardProps },
  calendar: { component: CalendarWidget, props: standardProps },
  optionsflow: { component: OptionsFlowWidget, props: standardProps },
  periodsort: { component: PeriodSortWidget, props: standardProps },
  nhnl: { component: NewHighsLowsWidget, props: standardProps },
  nhnlPulse: { component: NhnlPulseWidget, props: standardProps },
  volumescan: { component: VolumeScanWidget, props: standardProps },
  scatter: { component: ScatterWidget, props: standardProps },
  tradeExchangeNews: { component: TradeExchangeNewsWidget, props: standardProps },
  indicators: { component: IndicatorsWidget, props: standardProps },
  portfolio: { component: PortfolioWidget, props: standardProps },
  // RETIRED (UCT News V2): a Research Library already in a saved layout opens as UCT News
  // on its Saved Headlines view, with the same filters (collection / ticker / sort opts).
  // The layout is never rewritten and the instance is never dropped.
  researchLibrary: { component: TradeExchangeNewsWidget, props: (p) => ({ ...standardProps(p), defaultView: 'saved' }) },
}

// TD-02 (S1 CP3, gate fc609961a): a widget that throws during render used to take
// the whole /charts board down to App.jsx's RouteErrorBoundary — one bad ticker or
// a bad opts shape in ONE panel cost every other open widget. `WidgetBody` is the
// single render path every widget type goes through (see WORKSPACE_WIDGETS above),
// so one boundary here isolates every widget kind without a per-type wrapper.
// TERM-027: `withHeader` is the PANEL-level fallback (see WidgetHost's render), used
// when the header itself threw. It cannot re-render WidgetHeader — that is what
// failed — so it draws a bare bar: still a drag handle, still a way to remove the
// panel. A panel that loses its header on error is a worse failure than the error.
function WidgetErrorFallback({ type, onRemove, withHeader = false }) {
  const host = useContext(HostWidgetsContext)
  const label = TYPE_LABEL[type] || host?.types[type]?.label || type || 'widget'
  const said = `This ${label} hit an error. Remove and re-add it, or reload the page.`
  const message = (
    <div className={styles.unknownWidget} role="alert" data-widget-error-type={type || ''}>
      {said} <ReportThis said={said} />
    </div>
  )
  if (!withHeader) return message
  return (
    <>
      <div className={`${styles.widgetHeader} charts-widget-drag-handle`} style={{ cursor: 'grab' }}>
        <span className={styles.widgetLabel}>{label}</span>
        <span className={styles.headerSpacer} />
        {onRemove && (
          <button type="button" className={styles.closeBtn} onClick={onRemove} aria-label="Close widget" title="Remove this widget">×</button>
        )}
      </div>
      <div className={styles.widgetBody}>{message}</div>
    </>
  )
}

// A lazy widget whose chunk failed to load (offline, a deploy in between) is not an error in the widget: lazyDoor's
// DoorBoundary (#3180) draws this retry, renders the widget once the module has loaded (a retry, or a load elsewhere), and
// re-throws any other error to the widget's ErrorBoundary. The widget itself is read at render time (DoorBody), so a retry
// never re-renders the rejected lazy.
function WidgetLoadRetry({ type, retry }) {
  const host = useContext(HostWidgetsContext)
  const label = TYPE_LABEL[type] || host?.types[type]?.label || type || 'widget'
  return (
    <div className={styles.unknownWidget} role="alert" data-widget-load-failed={type || ''}>
      This {label} could not load. <button type="button" onClick={retry}>Try again</button>
    </div>
  )
}

// ⚡ (2026-12-02, the timeframe press) ONE stable function per name for the host's life, each calling the newest render's
// handler of that name (an absent handler stays absent). The integrated chart header's chrome (WidgetChromeContext) is
// cloned from this host's header, whose handlers were fresh closures every render, so every board render (a timeframe
// press's after-paint layout write included) handed every chart on the board a new chrome value and re-rendered its
// widget and its pane(s) (cloud rig 46967344880: part of ~130 ms of board-wide render a press at 4x CPU). Event-style
// handlers only: their identity never changes.
function makeLatestFns() {
  const fns = {}
  const calls = {}
  return (name, fn) => {
    if (typeof fn !== 'function') return fn
    fns[name] = fn
    if (!calls[name]) calls[name] = (...args) => fns[name](...args)
    return calls[name]
  }
}

// ⚡ (2026-12-01, the owner board's scoreboard 46714318726: Options Flow re-rendered its whole tape, ~70 ms of Intl time
// formatting, inside EVERY timeframe press, and every other widget with it) THE BODY RE-RENDERS FOR ITS OWN PROPS ONLY.
// A timeframe press writes the chart widget's opts, a new board layout renders every host, and each host handed its body
// fresh closures; the body is memoized on its props (the host passes a stable `onOptsChange`), so a widget re-renders
// for its own opts, its colour, or what it reads from context, never for a sibling's edit.
const WidgetBody = memo(function WidgetBody({ groupId, type, color, opts, onOptsChange, slotReady, linkKey = null }) {
  // Color 'N' = "not linked": give the surface a UNIQUE group key so it reads/writes
  // its own ticker instead of sharing a color group with anything else (every widget
  // links purely off this `color` prop via groupSyms[color]). `groupId` is per-TAB,
  // so two "not linked" tabs in the same slot stay independent.
  // COV-10 remainder: a stored E-H while CHARTS_EXTRA_GROUPS_ENABLED is off reads as
  // not linked too (colorGroups.effectiveGroup) — the layout keeps the colour, the
  // widget stops sharing an unnamed fifth group.
  const extraGroupsOn = useExtraGroupsEnabled()
  // `linkKey`: a window opened on a chart that is itself not linked shares THAT chart's own key (FloatingListWindow).
  const key = effectiveGroup(color, extraGroupsOn) === 'N' ? (linkKey || `N:${groupId}`) : color
  const host = useContext(HostWidgetsContext)
  const binding = WORKSPACE_WIDGETS[type] || host?.types[type]
  // (review of #3845) a kept tab shown again resets a tripped boundary (resetKey); its widget elements are the same
  // objects across that render (memoized below), so showing a tab re-renders nothing of the widget
  const shown = useContext(TabShownContext)
  const door = binding ? (binding.component === NhnlPulseWidget ? nhnlPulseDoor : binding.component === ScatterWidget ? scatterDoor : null) : null
  const inner = useMemo(() => {
    if (!binding) return null
    const Widget = binding.component
    return door ? (
      <DoorBoundary door={door} fallback={(retry) => <WidgetLoadRetry type={type} retry={retry} />}>
        <DoorBody door={door} {...binding.props({ colorKey: key, opts, onOptsChange, groupId })} />
      </DoorBoundary>
    ) : <Widget {...binding.props({ colorKey: key, opts, onOptsChange, groupId })} />
  }, [binding, door, type, key, opts, onOptsChange, groupId])
  if (!binding) return <div className={styles.unknownWidget}>Unknown widget type: {type}</div>
  // Suspense boundary for the lazy Notebook (a no-op passthrough for the eagerly
  // imported widgets, which never suspend). `key={groupId}` on the boundary itself
  // resets a tripped boundary if the widget's identity changes under it (a tab
  // swap reusing the same DOM slot), so a stale error state can't outlive its cause.
  return (
    <ErrorBoundary key={groupId} resetKey={shown} fallback={<WidgetErrorFallback type={type} />} onError={type === 'chart' ? () => noteChartFault(String(groupId).replace(':', '~')) : undefined}>
      <Suspense fallback={<div style={{ padding: 14, fontSize: 12, color: 'var(--text-muted, #8b8674)' }}>Loading…</div>}>
        <WidgetDoorContext.Provider value={groupId}>
          <PanelSlotContext.Provider value={slotReady}>
            {inner}
          </PanelSlotContext.Provider>
        </WidgetDoorContext.Provider>
      </Suspense>
    </ErrorBoundary>
  )
})

// ⚡ (2026-12-02, speed rig 46922771273) THE HOST RE-RENDERS FOR ITS OWN PROPS ONLY (memo, below the function). The board's
// grid hands each host the same closures every time it is built (ChartsWorkspace `cellHandlersFor`) and the same widget
// object while that widget is unchanged, so a sibling's edit, a save and a timeframe press of another chart re-render
// neither this host's chrome nor its body. Context (the workspace, the theme) and the host's own state still do.
function WidgetHost({ widget: widgetProp, onRemove, onColorChange, onOptsChange, onReplaceWidget, onPopOut, headerAtBottom = false, merged = false,
  // In-canvas float (pop the widget onto another widget). onFloat = grid mode;
  // floating + onDock/floatTabTargets/onFloatToTab/onHeaderDragStart = while floating.
  onFloat, floating = false, onDock, floatTabTargets = [], onFloatToTab, onHeaderDragStart,
  // T3 integrated chart header — opt-in, passed only by the /charts board grid. A single
  // chart (no widget-level tabs, not merged, not floating) then has NO header bar: its
  // identity row becomes the title bar, hosting the link dot + window controls and acting
  // as the drag handle (WidgetChromeContext). Every other host is unaffected.
  integratedChartHeader = false,
  // Maximize (owner 2026-12-21): the main board passes these for a chart widget; the header shows expand / restore.
  onMaximize = null, maximized = false,
  // A host outside /charts that has controls of its own (a Journal board): what its integrated chart header holds in
  // place of the link dot and window controls, `{ left, right, dragHandleClass }`. Unset on /charts.
  hostChrome = null,
  // UCT frame (owner 11-13) — opt-in, passed by the /charts board (grid, floating, pop-out
  // windows): every non-merged widget wears the chart widget's style — a titled one-surface
  // header (icon + link badge · name · quiet window controls), rounded corners, soft shadow.
  uctFrame = false,
  // No "+ Add a tab" (the breadth drill: its two panes are fixed, a tab there means nothing).
  noTabs = false,
  // S1 CP3 mount cap: defaults true so every caller that doesn't pass it (popped
  // boards, the single popout window, every existing test) is unaffected. Only
  // the main board's renderGrid call site passes false while this widget is
  // still queued behind PANEL_MOUNT_CAP concurrent mounts.
  mounted = true,
  // The main board's mount queue: called with this widget's id once its first content is up.
  onPanelReady,
  // Widget Settings window preview: a second, look-only render — its settings never dock.
  preview = false,
  // A window that is no board widget (FloatingListWindow): the group key it is linked to while its dot is grey, and the
  // chrome of its own settings (a board widget's comes from the workspace's per-widget map).
  linkKey = null, ownChrome = null }) {
  // ⚡ (2026-12-04, the owner's board: a widget tab press 40-112 ms; its click rendered and committed the WHOLE BOARD, the
  // tab index being board layout state) A TAB PRESS SHOWS ITS TAB AT ONCE FROM THIS HOST'S OWN STATE, and the board's
  // layout (and its save) follows in a transition, after the frame is painted. The pressed index stands only while the
  // board still hands this host the widget it pressed on: once the board's copy arrives (or anything else replaces the
  // widget) the board's own value is the truth again. Every edit made meanwhile is computed from the widget as shown.
  const [pressedTab, setPressedTab] = useState(null)   // { from: the board's widget pressed on, index }
  const widget = pressedTab && pressedTab.from === widgetProp ? setActiveWidgetTab(widgetProp, pressedTab.index) : widgetProp
  const slotReady = useCallback(() => onPanelReady?.(widget.id), [onPanelReady, widget.id])
  const ws = useWorkspace()
  const host = useContext(HostWidgetsContext)   // the page's own widget types (hostWidgets.js); null on /charts
  // The slot can hold several widgets of different types as tabs; resolve the one
  // currently showing. A tab-less slot resolves to the base widget unchanged.
  const active = resolveActiveTab(widget)
  // strip order (owner 11-14); each tab carries its storage index. A tab of the page's own type goes by that type's name.
  const tabList = orderedWidgetTabList(widget, host?.types)
  // ⚡ (2026-12-04, the owner's board: a widget tab click 64-112 ms, 21-78 ms of it mounting the tab's whole widget again)
  // A VISITED TAB STAYS MOUNTED, HIDDEN, IN AN <Activity> (the board keep-alive's idiom, ChartsWorkspace): its state and
  // DOM are kept and every effect of it is disconnected while hidden (no feed, poll or listener runs, and nothing it
  // could write reaches the active tab's settings), so going back reconnects it instead of building it again. Chart tabs
  // are not kept (a hidden chart's effects would tear its chart down anyway; they keep their own machinery). At most
  // TAB_KEEP_MAX tabs per slot; a closed tab goes.
  const [keptTabs, setKeptTabs] = useState(() => (active.type === 'chart' ? [] : [active.tabId]))
  const liveTabIds = tabList.map((t) => t.id)
  if (active.type !== 'chart' && !keptTabs.includes(active.tabId)) {
    setKeptTabs((k) => [...k.filter((id) => id !== active.tabId && liveTabIds.includes(id)), active.tabId].slice(-TAB_KEEP_MAX))
  }
  // Per-tab group id so two "not linked" tabs in one slot don't collide.
  const groupId = active.isMain ? widget.id : `${widget.id}:${active.tabId}`

  // All tab/color/opts mutations replace the whole widget object via onReplaceWidget
  // (the reducer routes each edit to the active tab). Fall back to the legacy
  // whole-widget callbacks for callers that don't supply it (base tab only).
  const replace = (nextWidget) => onReplaceWidget?.(widget.id, nextWidget)
  const handleActiveColorChange = (c) => (onReplaceWidget ? replace(patchActiveTabColor(widget, c)) : onColorChange?.(c))
  const writeActiveOpts = (opts) => (onReplaceWidget ? replace(patchActiveTabOpts(widget, opts)) : onOptsChange?.(opts))
  // "Widgets match the chart" (owner 11-27): while the board's link is on, a widget whose
  // member changes its OWN colours steps out of the link (opts.ownLook), so the next chart
  // change never paints over what they picked. Columns, fonts, sorting etc. don't count.
  const matchChartOnBoard = !!ws?.matchChart?.on
  const handleActiveOptsChange = (opts) => {
    if (matchChartOnBoard && active.type !== 'chart' && opts && !opts.ownLook && !active.opts?.ownLook
      && editsOwnLook(active.opts?.settings, opts.settings)) {
      return writeActiveOpts({ ...opts, ownLook: true })
    }
    return writeActiveOpts(opts)
  }
  // the body's opts writer, stable for the host's life: it calls the newest render's (the memoized body never re-renders
  // for a new closure)
  const optsChangeRef = useRef(handleActiveOptsChange)
  optsChangeRef.current = handleActiveOptsChange
  const stableOptsChange = useCallback((o) => optsChangeRef.current(o), [])
  const tabsFull = !!host?.maxTabs && (widget.wtabs?.length || 0) >= host.maxTabs // the page keeps no more than that
  const handleAddTab = onReplaceWidget && !noTabs && !tabsFull ? (type) => replace(addWidgetTab(widget, { type, color: active.color })) : undefined
  // Non-chart widgets follow the app theme when uncustomized: on the light theme
  // the workspace otherwise keeps this .widget dark (border + chrome). This flag
  // lets the CSS re-flip the light tokens (incl. the border) for the whole widget.
  // Membership lives on the registry (themeFollow — every type except chart).
  // A type the page adds (hostWidgets.js) reads the page's colours as they are now: its frame follows them live, and
  // is never held to the theme it was placed on (dark words in a dark frame, on the light theme).
  const pageOwn = !!host?.types?.[active.type] && !THEME_FOLLOW_TYPES.includes(active.type)
  const themeFollow = pageOwn ? !holdsCanvas(active.opts?.settings) : THEME_FOLLOW_TYPES.includes(active.type) && !active.opts?.settings
  const handleSelectTab = onReplaceWidget ? (i) => {
    setPressedTab({ from: widgetProp, index: i })
    const next = setActiveWidgetTab(widget, i)
    startTransition(() => { replace(next) })
  } : undefined
  const handleCloseTab = onReplaceWidget ? (tabId) => replace(closeWidgetTab(widget, tabId)) : undefined
  const handleRenameTab = onReplaceWidget ? (tabId, name) => replace(renameWidgetTab(widget, tabId, name)) : undefined
  const handleMoveTab = onReplaceWidget ? (tabId, dir) => replace(moveWidgetTab(widget, tabId, dir)) : undefined

  // Publish THIS widget's own canvas color to its own subtree, so its chrome (panel,
  // border, header bar, and its interior top rows) matches the surface it wraps.
  // Scoped per widget on purpose: only types with a user-facing canvas setting appear
  // in the map, so Fundamentals / Theme Tracker / AI Search / Scanner get no variable
  // and keep the default tokens until they gain settings of their own. Setting this on
  // the workspace root instead would leak the chart's color into every widget.
  const { widgetCanvasByType, widgetCanvasById, chartsTheme } = ws || {}
  // FREEZE a theme-following widget's app theme at placement. `frozenTheme` drives TWO
  // things that must agree: the JS body colors (published on PlacedThemeContext, read by
  // the widget's usePlacedTheme) and the chrome tokens (the .widgetFrozenLight class for
  // a light placement — a dark placement needs none, the workspace default is already
  // dark). This replaces the old reactive `.widgetThemeFollow`, which re-flipped live off
  // the *app* [data-theme] and recolored existing widgets on every theme switch. Only NEW
  // widgets (a fresh usePlacedTheme capture / a fresh opts.placedTheme stamp) pick up the
  // current theme. Skipped under Sunrise (its own [data-charts-theme] palette owns the
  // look) and until prefs load (null → the live fallback holds for that first tick).
  const placedTheme = usePlacedTheme(active.opts?.placedTheme)
  // Provided to the whole widget subtree ALWAYS — even once the widget is customized —
  // so surfaces that still resolve from the app theme (e.g. the picker's own chrome,
  // reset handlers) keep using the PLACEMENT theme rather than falling back to the live
  // one. (Only the chrome-token CLASS below is gated on themeFollow.)
  const ctxTheme = (!pageOwn && chartsTheme !== 'sunrise' && placedTheme) ? placedTheme : null
  // The .widgetFrozenLight chrome-token class is only for an UNCUSTOMIZED light-placed
  // widget; a customized widget carries its own canvas (opts.settings → widgetCanvasById
  // for the chrome + --wl-bg for the body).
  const frozenTheme = ctxTheme   // (name kept for the render below)
  const frozenLightOn = themeFollow && ctxTheme === 'light'
  // Per-widget chrome wins (each widget owns its settings now); fall back to the
  // per-type global default for a widget that hasn't diverged.
  const chrome = ownChrome || widgetCanvasById?.[widget.id] || widgetCanvasByType?.[active.type] || null
  // --widget-divider keeps the hairlines BETWEEN header rows visible at any canvas
  // color: they were fixed near-white and disappeared on a light canvas.
  const chromeStyle = chromeStyleVars(chrome)

  // When this widget's header docks at the BOTTOM (another widget sits directly
  // above it) and the canvas is a GRADIENT, override the header's canvas/divider to
  // the gradient's BOTTOM stop so the bar matches the bottom of the gradient it caps
  // — not the top color the rest of the widget chrome uses.
  const bottomChrome = headerAtBottom ? chrome?.bottom : null
  const headerStyle = chromeStyleVars(bottomChrome, { panel: false })

  // The add-tab ("+") menu wears THIS widget's canvas color instead of the fixed
  // dark menu palette (owner request) — derived from the same canvas its chrome uses.
  const addMenuTheme = chrome?.canvas ? menuVarsForCanvas(chrome.canvas) : null

  // Merged board (owner 11-14): widgets keep the UCT frame (header, controls and the
  // board-only interior styling); only the outer card (radius, shadow, gaps) goes flush.
  const uct = uctFrame
  // UCT frame: the header wears the colour the body actually paints (one surface).
  const bodyRef = useRef(null)
  const widgetRootRef = useRef(null)
  // One-row slot: the header's slot element, offered to the body only while the header is
  // wide enough (and the slot shows a single widget — tabs take that space otherwise).
  const [slotEl, setSlotEl] = useState(null)
  const [ctrlSlotEl, setCtrlSlotEl] = useState(null)
  // A tabbed slot (owner 11-14): the tab strip takes the title row, so a widget's own title-row
  // content (Calendar's week, a note's path, the Theme Tracker's periods) gets a row of its own
  // just under the header — and its buttons still go top-right, in the controls slot.
  const [subSlotEl, setSubSlotEl] = useState(null)
  const [wideHeader, setWideHeader] = useState(false)
  // Header size (owner 12-01): the widget's Text size as a scale (useUctHeaderScale). 1 = default.
  const [headScale, setHeadScale] = useState(1)
  // "Wide" = the widget's row actually FITS beside the icon and controls. While the row is up
  // there and overflows, the header width it would need is remembered, so the header drops
  // to two rows below that width and comes back above it (no flip-flop at the edge).
  // Remembered per row (rowKey, claimed by the widget's body), so the picker's long tab row
  // and an open list's short name row each get their own fit.
  const needWRef = useRef(new Map())
  const [rowKey, setRowKey] = useState(null)
  useLayoutEffect(() => {
    const head = slotEl?.parentElement
    const view = head?.ownerDocument?.defaultView
    if (!head || !view?.ResizeObserver) return undefined
    const needs = needWRef.current
    const check = () => {
      // (review of #3845) the first row SHOWN: a kept hidden tab's row may still sit first in the slot until React's
      // hidden-tree pass removes it (display:none, scrollWidth 0)
      const row = firstShownChild(slotEl)
      let need = needs.get(rowKey) ?? UCT_ONE_ROW_MIN_W
      if (row) {
        const over = row.scrollWidth - slotEl.clientWidth
        if (over > 1) { need = Math.max(need, head.clientWidth + over + 8); needs.set(rowKey, need) }
      }
      setWideHeader(head.clientWidth >= need)
    }
    // ⭐ (2026-11-29, zero shifts: rig 46313061437) the FIRST fit is read here, in the layout effect, so the row is in the
    // title row at the widget's first paint: left to the observer (its callback's update renders after the paint), the
    // row painted in the body and moved up into the header, and the body jumped 36 px (a watchlist on every open)
    check()
    const ro = new view.ResizeObserver(check)
    ro.observe(head)
    ro.observe(slotEl)
    const mo = view.MutationObserver ? new view.MutationObserver(check) : null
    mo?.observe(slotEl, { childList: true })
    return () => { ro.disconnect(); mo?.disconnect() }
  }, [slotEl, rowKey])
  const uctSurface = useBodySurface(bodyRef, uct && !(integratedChartHeader && !floating && active.type === 'chart' && !(Array.isArray(tabList) && tabList.length > 1)), `${active.type}|${mounted}`)
  const [latest] = useState(makeLatestFns)
  // ── "Share a picture of this widget" (owner 2026-12-30, share/): one camera per widget, this widget only ──
  const shotLabel = TYPE_LABEL[active.type] || host?.types[active.type]?.label || active.type
  const [shotAnchor, setShotAnchor] = useState(null)
  const shotSourceRef = useRef(null)
  const shotOn = !preview || !!ownChrome || floating   // (the settings window's preview is a look, not a widget)
  const shotCtx = useMemo(() => (shotOn ? {
    toggle: (el) => setShotAnchor((a) => (a ? null : el)),
    setSource: (fn) => { shotSourceRef.current = fn; return () => { if (shotSourceRef.current === fn) shotSourceRef.current = null } },
  } : null), [shotOn])
  const takeShot = async (user) => (await import('./share/widgetPicture')).takeWidgetPicture({
    root: widgetRootRef.current, body: bodyRef.current, source: shotSourceRef.current, label: shotLabel, type: active.type, user,
  })
  const header = (
    <WidgetHeader
      label={TYPE_LABEL[active.type] || host?.types[active.type]?.label || active.type}
      color={active.color}
      onColorChange={latest('onColorChange', handleActiveColorChange)}
      linkedToChart={!!linkKey}
      onRemove={latest('onRemove', onRemove)}
      onPopOut={latest('onPopOut', onPopOut)}
      onMaximize={latest('onMaximize', onMaximize)}
      maximized={maximized}
      atBottom={headerAtBottom}
      style={uct && uctSurface ? { ...(headerStyle || {}), '--uct-head-bg': uctSurface } : headerStyle}
      addMenuTheme={addMenuTheme}
      tabs={tabList}
      activeIndex={active.index}
      onSelectTab={latest('onSelectTab', handleSelectTab)}
      onCloseTab={latest('onCloseTab', handleCloseTab)}
      onRenameTab={latest('onRenameTab', handleRenameTab)}
      onMoveTab={latest('onMoveTab', handleMoveTab)}
      onAddTab={latest('onAddTab', handleAddTab)}
      onFloat={latest('onFloat', onFloat)}
      floating={floating}
      onDock={latest('onDock', onDock)}
      floatTabTargets={floatTabTargets}
      onFloatToTab={latest('onFloatToTab', onFloatToTab)}
      onHeaderDragStart={latest('onHeaderDragStart', onHeaderDragStart)}
      onShot={shotCtx?.toggle}
      look={uct ? 'uct' : null}
      slotRef={uct ? setSlotEl : null}
      ctrlSlotRef={uct ? setCtrlSlotEl : null}
      iconOnly={uct && UCT_ICON_ONLY_TITLE.includes(active.type)}
      icon={uct ? (WORKSPACE_WIDGETS[active.type] ? null : host?.types[active.type]?.icon) || catalogMeta(active.type).icon : null}
    />
  )
  const integrated = integratedChartHeader && (uct || !merged) && !floating
    && active.type === 'chart' && !(Array.isArray(tabList) && tabList.length > 1)
  // ⛔ (2026-11-29, typed press trace: a 246 ms forced style recalc) the board's resize chrome reads WHETHER this widget is
  // UCT-framed from an attribute on its grid item (ChartsWorkspace.module.css `.react-grid-item[data-uct-frame]`), never
  // from `:has(.widgetUct)`, which re-searched the widget's whole subtree on every restyle. Set on the grid item (this
  // root's parent: react-grid-layout's own element) in the commit; React never touches an attribute it did not set.
  const uctFramed = !!(uct && !integrated)
  const mergedOn = !!merged
  useLayoutEffect(() => {
    const item = widgetRootRef.current?.parentElement
    if (!item || !item.classList?.contains('react-grid-item')) return undefined
    const mark = (name, on) => { if (on) item.setAttribute(name, ''); else item.removeAttribute(name) }
    mark('data-uct-frame', uctFramed)
    mark('data-uct-merged', mergedOn)   // (`.widgetMerged` on this root: the merged board's square corners)
    return () => { try { item.removeAttribute('data-uct-frame'); item.removeAttribute('data-uct-merged') } catch { /* gone */ } }
  }, [uctFramed, mergedOn])
  useFrameHold(widgetRootRef, uctFramed)   // the hover bars' keep-open state (density/frameHold.js)
  const integratedChromeNow = integrated && hostChrome
    ? { left: hostChrome.left, right: hostChrome.right, dragHandleClass: hostChrome.dragHandleClass }
    : integrated
    ? {
        left: cloneElement(header, { part: 'dot' }),
        right: cloneElement(header, { part: 'controls' }),
        dragHandleClass: 'charts-widget-drag-handle',
      }
    : null
  // ⚡ (2026-12-02) a chrome that shows the same thing (its handlers are the stable ones above) IS the last one: the
  // integrated chart re-renders for its own widget, its colour, its tabs, never for a sibling's edit
  const chromeHeldRef = useRef(null)
  const integratedChrome = integratedChromeNow && chromeHeldRef.current && sameStructure(chromeHeldRef.current, integratedChromeNow)
    ? chromeHeldRef.current
    : integratedChromeNow
  chromeHeldRef.current = integratedChrome
  // Integrated chart header on a DARK canvas: chrome text in the site's own white /
  // light grey instead of the canvas-derived warm greys. (No canvas known = the dark default.)
  const darkCanvas = isDarkCanvas(chrome?.canvas)
  // UCT frame (owner 11-13): the same crisp site white / grey as the chart's header, on
  // every widget — judged on the surface the body actually paints when it is known.
  const surfaceRgb = uctSurface ? parseColor(uctSurface) : null
  const uctDark = surfaceRgb ? luminance(surfaceRgb) <= 0.5 : darkCanvas
  const widgetStyle0 = (integrated && darkCanvas) || (uct && !integrated && uctDark)
    ? { ...(chromeStyle || {}), ...SITE_HEADER_INK }
    : chromeStyle
  // Surface-aware accents (owner 11-14, light themes): a recessed "drawer" shade and the UCT
  // gold, chosen by the colour the body ACTUALLY paints — a light widget on a dark app theme
  // (or the reverse) still gets a faint drawer and a readable gold. Inner CSS reads these.
  const widgetStyle = uct && !integrated
    ? {
        ...(widgetStyle0 || {}),
        // the whole canvas for a screen that covers the body (the list and scan libraries): a gradient as it is, and its other end
        ...(chrome?.canvas ? { '--widget-fill': chrome.bottom?.canvas ? `linear-gradient(to bottom, ${chrome.canvas} 0%, ${chrome.bottom.canvas} 100%)` : chrome.canvas, '--widget-foot': chrome.bottom?.canvas || chrome.canvas } : {}),
        '--uct-recess': uctDark ? 'rgba(0, 0, 0, 0.28)' : 'rgba(0, 0, 0, 0.045)',
        '--uct-recess-shadow': uctDark ? 'inset 0 6px 8px -6px rgba(0, 0, 0, 0.7)' : 'inset 0 6px 8px -6px rgba(0, 0, 0, 0.16)',
        '--uct-gold': uctDark ? '#dcbb5e' : '#8a6a14',
      }
    : integrated || active.type === 'chart' ? { ...(widgetStyle0 || {}), ...lightHeadVars(chrome?.canvas) } : widgetStyle0
  // Merged mode keeps NO header chrome, but a multi-tab slot still needs its tab
  // strip or the tabs become unreachable. This renders ONLY the strip (returns null
  // for a single-tab slot, so the seamless look is untouched there).
  const mergedTabs = (
    <WidgetHeader
      tabsOnly
      tabs={tabList}
      activeIndex={active.index}
      color={active.color}
      onColorChange={handleActiveColorChange}
      onRemove={onRemove}
      onSelectTab={handleSelectTab}
      onCloseTab={handleCloseTab}
      onRenameTab={handleRenameTab}
      onMoveTab={handleMoveTab}
    />
  )
  const tabbedUct = uct && !integrated && Array.isArray(tabList) && tabList.length > 1
  const headerSlots = useMemo(() => ({
    row: uct && wideHeader ? slotEl : null,
    rowAlways: uct ? (slotEl || (tabbedUct ? subSlotEl : null)) : null,
    rowIsSub: !!(uct && !slotEl && tabbedUct && subSlotEl),
    controls: uct ? ctrlSlotEl : null,
    claim: uct ? setRowKey : null,
    setScale: setHeadScale,
  }), [uct, wideHeader, slotEl, ctrlSlotEl, tabbedUct, subSlotEl])
  const ownLook = !!active.opts?.ownLook
  const lookCtx = useMemo(() => (ws ? {
    type: active.type,
    ownLook,
    alone: !!ownChrome,
    setOwnLook: (own) => writeActiveOpts({ ...(active.opts || {}), ownLook: !!own }),
  } : null),
  // writeActiveOpts/active.opts are read at click time through the latest render's closure
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [!!ws, active.type, ownLook, active.opts, widget, !!ownChrome])
  const subRow = tabbedUct ? <div className={styles.uctSubRow} ref={setSubSlotEl} data-uct-subrow="" /> : null
  const body = (
    <div className={styles.widgetBody} ref={bodyRef} data-chrome="body" data-widget-type={active.type}>
      {mounted
        ? (
          <>
            {active.type === 'chart' && (
              <UctHeaderSlotContext.Provider value={headerSlots}>
                <WidgetLookContext.Provider value={lookCtx}>
                <WidgetBody
                  groupId={groupId}
                  type={active.type}
                  color={active.color}
                  opts={active.opts}
                  onOptsChange={stableOptsChange}
                  slotReady={onPanelReady ? slotReady : null}
                  linkKey={linkKey}
                />
                </WidgetLookContext.Provider>
              </UctHeaderSlotContext.Provider>
            )}
            {keptTabs.map((id) => {
              const t = id === active.tabId ? active : resolveWidgetTab(widget, id)
              if (!t || t.type === 'chart') return null
              const shown = id === active.tabId
              return (
                <Activity key={id} mode={shown ? 'visible' : 'hidden'}>
                  <TabShownContext.Provider value={shown}>
                  <WidgetIdContext.Provider value={shown && !preview ? widget.id : null}>
                  <UctHeaderSlotContext.Provider value={shown ? headerSlots : PARKED_HEADER_SLOTS}>
                    <WidgetLookContext.Provider value={shown ? lookCtx : null}>
                    <WidgetBody
                      groupId={t.isMain ? widget.id : `${widget.id}:${t.tabId}`}
                      type={t.type}
                      color={t.color}
                      opts={t.opts}
                      onOptsChange={stableOptsChange}
                      slotReady={onPanelReady ? slotReady : null}
                      linkKey={linkKey}
                    />
                    </WidgetLookContext.Provider>
                  </UctHeaderSlotContext.Provider>
                  </WidgetIdContext.Provider>
                  </TabShownContext.Provider>
                </Activity>
              )
            })}
          </>
        )
        // Header/chrome above still renders — RGL's geometry and the layout the
        // member sees never jump — only the widget's own data-fetching body waits.
        : <div style={{ padding: 14, fontSize: 12, color: 'var(--text-muted, #8b8674)' }}>Loading…</div>}
    </div>
  )
  // Merged view: no border, no header bar — the widgets blend into one seamless board
  // (except a multi-tab slot's minimal tab strip). Otherwise, when another widget sits
  // directly above this one, drop the drag/close bar to the BOTTOM so the two widgets
  // blend together at the seam (no header in the middle).
  return profWrap(`w:${active.type}:${widget.id}`,
    <PlacedThemeContext.Provider value={frozenTheme}>
    <WidgetShotContext.Provider value={shotCtx}>
      <div
        ref={widgetRootRef}
        data-shot-root=""
        data-dark-chart={active.type === 'chart' && chrome?.canvas && darkCanvas ? '' : undefined}
        className={`${styles.widget}${merged ? ' ' + styles.widgetMerged : ''}${integrated ? ' ' + styles.widgetIntegrated + ' uct-chart-frame' : ''}${uct && !integrated ? ' ' + styles.widgetUct + ' uct-frame' : ''}${mounted && active.type === 'chart' ? ' ' + styles.widgetHasChart : ''}${
          frozenLightOn
            ? ' ' + styles.widgetFrozenLight            /* UNCUSTOMIZED light placement → force light chrome regardless of app theme */
            : (themeFollow && !ctxTheme ? ' ' + styles.widgetThemeFollow : '')  /* loading/sunrise: live fallback */
        }`}
        style={uct || integrated ? { ...(widgetStyle || {}), '--uhd-s': String(headScale) } : widgetStyle}
        {...(uct && !integrated ? widgetDensityAttrs(widget.opts?.density) : null)}
      >
        {/* TERM-027: WidgetBody's boundary covers only the body, and the header used
            to render outside it — a header-side throw escaped to the route boundary
            and took the whole board. This panel-level boundary catches it for THIS
            panel only. A body throw is still caught first by WidgetBody's inner
            boundary, so it keeps the real header; only a header throw lands here. */}
        {/* ⚡ (2026-12-04) keyed on the SLOT, reset by the tab: `key={groupId}` remounted the whole panel (header and every
            body) on every tab switch, 21-78 ms of a tab click on the owner's board, and no kept tab could survive it. A tab
            switch still clears a tripped header boundary (`resetKey`: ErrorBoundary tries again when it changes). */}
        <ErrorBoundary key={widget.id} resetKey={groupId} fallback={<WidgetErrorFallback type={active.type} onRemove={onRemove} withHeader />}>
          {merged && !uct
            ? <>{mergedTabs}{body}</>
            : integrated
              ? <WidgetChromeContext.Provider value={integratedChrome}>{body}</WidgetChromeContext.Provider>
              : (headerAtBottom ? <>{subRow}{body}{header}</> : <>{header}{subRow}{body}</>)}
        </ErrorBoundary>
      </div>
      {shotAnchor && <WidgetShotPopover anchor={shotAnchor} take={takeShot} onClose={() => setShotAnchor(null)} />}
    </WidgetShotContext.Provider>
    </PlacedThemeContext.Provider>,
  )
}

export default memo(WidgetHost)
