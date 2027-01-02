import { Activity, lazy, startTransition, Suspense, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { AxisFitContext } from '../../components/chart/axisFitContext'
import { BoardVisibilityContext, boardHiddenNow, createBoardVisibility } from '../../components/chart/boardVisibility'
import { boardLayerProps } from '../../components/chart/boardLayer'
import { boardKeepAliveMode, keptBoardLimit, sameBoard, KEPT_BOARD_HIDDEN_DISPOSE_MS, KEPT_BOARD_MAX_HIDDEN_MS } from './boardKeepAlive'
import { boardPremountEnabled, createPremountScheduler, premountOrder, premountChartKeys, premountWarmOk, PREMOUNT_JITTER_MS, PREMOUNT_WARM_DEADLINE_MS } from './boardPremount'
import { prefetch as storePrefetch } from '../../data/barStore/prefetch'
import { registerShortcuts } from '../command/shortcutRegistry'
import { readDockPref, DOCK_PREF } from './layoutDockPins'
import { msSincePressure } from '../../data/barStore/serverPressure'
import { createGroupTfRegistry } from './groupTfRegistry'
import { dropAverages } from '../../components/chart/maAdoption'
import { Responsive } from 'react-grid-layout'
import syncWidthProvider from './grid/syncWidthProvider'
import 'react-grid-layout/css/styles.css'
import usePreferences, { parsePref, refreshPreferences, mergeIntoPreferenceCache, settlePreferenceWrites } from '../../hooks/usePreferences'
import { beginPrefsOp, onPrefsUserChange, prefsUser } from '../../lib/prefsSession'
import { onWorkspaceConflict, hasWorkspaceConflict, onWorkspaceAdopt, noteBoardCommitted, onPreferenceSaveFailed, noteBoardSeeded, releaseBoardSeeds } from '../../lib/workspaceConflict'
import { registerMainChartWriter } from '../../components/chart/pane/mainChartWriter'
import { markDeskHidden } from './deskKeyGate'
import { whenWritesSettle } from '../../hooks/usePreferences'
import useMediaQuery from '../../hooks/useMediaQuery'
import useChartLayouts from '../../hooks/useChartLayouts'
import { useAuth } from '../../context/AuthContext'
import UIcon from '../../components/ui/UIcon'
import { REMOTE_FOCUS_EVENT, remoteFocusLabel } from '../../lib/remoteFocus'
import useIndicatorDoors from '../../components/indicatorKit/useIndicatorDoors'
import { WorkspaceContext } from './WorkspaceContext'
import { flushSync } from 'react-dom'
import { GROUP_SAVE_MS, GROUP_SCAN_GAP_MS, GROUP_SCAN_SAVE_MS, armQuietSave } from './groupSymSavePace'
import { lastPress, PRESS, PRESS_OR_TYPE } from '../../lib/pressClock'
// UCT Agent (admin-dark): lazy, so nothing of the Agent reaches the board's chunk
// for anyone who never opens it. The host only READS the chart registry below.
import useSWR, { SWRConfig, unstable_serialize, useSWRConfig } from 'swr'
import { isAppVisible } from '../../lib/deskVisibility'
import { useAgentAccess, AGENT_OPEN_EVENT, AGENT_OPEN_KEY, readLocal, writeLocal } from '../../agent/agentFlag'
import AgentDock from '../../agent/AgentDock'
import { buildWorkspaceHost } from '../../agent/host'
import { useInRouterContext, useLocation } from 'react-router-dom'
import AgentNavBridge from '../../agent/AgentNavBridge'
import { useAgentPageHost } from '../../agent/agentApp'
import { setIndicatorAgentRoute, resolveAgentChart } from '../../agent/indicatorEntry'
const loadAgentPanel = () => import('../../agent/AgentPanel')
const AgentPanel = lazy(loadAgentPanel)
// (2026-12-28, first-load bytes) Widget settings opens on a press, so its window comes after the board: once the page has settled, or
// at the press if that is sooner (openWidgetSettings). chartsFirstLoad.lazy.test.js keeps it out of the first load.
// ⛔ Held here once it lands, never React's `lazy`: that shows its stand-in for 300 ms however fast the file comes, and the app's own (lazyWithRetry)
// answers a file it cannot fetch by reloading the page, board and all, offline too.
let WidgetSettingsWindow = null
let widgetSettingsCode = null   // (one fetch, however many presses wait on it; a failed one may be asked for again)
const loadWidgetSettings = () => (widgetSettingsCode ??= import('./density/WidgetSettingsWindow')
  .then((m) => { WidgetSettingsWindow = m.default }, (e) => { widgetSettingsCode = null; throw e }))
const headStartWidgetSettings = () => { loadWidgetSettings().catch(() => {}) }   // (a failure is the press's to meet)
const SETTLED_MS = 4000
const offlineNow = () => typeof navigator !== 'undefined' && navigator.onLine === false
// TERM-079 — the board's typed context channels (list-ref, symbol-set, range, …).
// A SEPARATE, never-changing context beside WorkspaceContext: its value is one store
// created once per mount, so mounting it cannot re-render anything (H14 / PERF-4).
import { ContextChannelsProvider } from '../../lib/context/contextChannels'
import LayoutDock from './LayoutDock'
import WorkspaceShotButton from './WorkspaceShotButton'
import WorkspaceBell from '../../alerts2/WorkspaceBell'
import { UCT_DEFAULT_ID, UCT_DEFAULT_OFFERED, arrangementSig, layoutAutoSaves } from './layoutDockPins'
import { observeActive, recentLayouts } from './layoutTrail'
import { WATCHLIST_DEFAULTS, watchlistDefaultsForTheme } from '../watchlist/watchlistSettings'
import { THEME_TRACKER_DEFAULTS, mergeThemeTrackerSettings, themeTrackerDefaultsForTheme } from '../theme-tracker/themeTrackerSettings'
import { FUNDAMENTALS_DEFAULTS, mergeFundamentalsSettings, fundamentalsDefaultsForTheme } from './widgets/fundamentalsSettings'
import { BREADTH_WIDGET_DEFAULTS, mergeBreadthWidgetSettings, breadthDefaultsForTheme } from './widgets/breadthWidgetSettings'
import { BASIC_WIDGET_DEFAULTS, mergeBasicWidgetSettings, basicDefaultsForTheme } from './widgets/basicWidgetSettings'
import { mergeChartSettings, CHART_DEFAULTS, chartDefaultsForTheme } from '../../components/chart/chartDefaults'
import { applyAppearanceToOtherCharts, countOtherCharts } from './chartAppearanceAll'
import { BoardChartsContext, boardChartCount } from './boardCharts'
import { onAppSurface, patchOptsWithTheme, themeAllChartWidgets, patchWidgetOptsWithTheme, mapThemeToWidgetSettings, WIDGET_GLOBAL_PREF_KEYS, CHART_THEME_BY_ID, appThemeToChartTheme, appThemeSurface, tagAppTheme, resolveGlobalPrefSettings, themeWithAppSurface } from '../../components/chart/chartThemes'
import { dividerFor, chromeFor, panelFor, toolbarFor } from '../../utils/dividerColor'
import { widgetOwnChrome, chartTypeCanvasEntry } from './widgetChrome'
import useToolbarMenuDismiss from './useToolbarMenuDismiss'
import { matchChartOn, leadChartLook, leadChartId, applyLookToWidgets, globalPrefWrites, pickLook, placeGlobalPrefWidgets, followsChart } from './matchChartLook'
import MergedSeamOverlay from './MergedSeamOverlay'
import { computeSeams, freeEdges } from './mergedSeams'
import WidgetHost from './WidgetHost'
import useStaggeredMount from './grid/useStaggeredMount'
import { createBoardSwitchMark } from './boardSwitchMark'
import { popoutAddWidgetId, popoutRemoveWidgetId } from './popout/popoutState'
import MobileChartsApp from './mobile/MobileChartsApp'
import { findPlacement } from './findOpenSlot'
import { planPlacement, nudgePlan } from './placement/place'
import GhostPreview from './placement/GhostPreview'
import MultiChartGrid from './grid/MultiChartGrid'
import MultiChartMenu from './grid/MultiChartMenu'
import GridGlyph from './grid/GridGlyph'
import { parseLayoutId } from './grid/gridLayouts'
import { chooseMainChart, locateOwnChartSettings, mainChartIdOf, mainChartKeyOf, resolveOwnChartSettingsSource, withOwnChartSettings } from '../../components/chart/pane/ownChartSettings'
import useMultiChartState from './grid/useMultiChartState'
import { storedAsShown } from './storedAsShown'
import useGridAgentControl from './grid/useGridAgentControl'
import { deviceClassOf } from './presentation/devicePresentation'
import PopoutWindow from './popout/PopoutWindow'
import PopoutShell from './popout/PopoutShell'
import { useJournalToast, JournalToast } from '../journal-2-0/lib/useJournalToast'
import CreateIndicatorTopBarButton from './CreateIndicatorTopBarButton'
import ModeMenu from './ModeMenu'
import GridTabs from './grid/GridTabs'
import { chartForCreateIndicator, openCreateIndicatorOn } from './createIndicatorEntry'
import { readChartsLink, stripChartsLink } from '../../lib/chartDeepLink'
import { setAlertSpotlight } from '../../lib/alertSpotlight'
import { setActiveTracing } from '../../components/chart/drawingsStore'
import AlertSpotlightCard from './AlertSpotlightCard'
import { freshenForWrite } from './freshenPress'
import useDoorParam from '../../hooks/useDoorParam'
import PoppedLayout from './popout/PoppedLayout'
import { saveRecord, listOrphans, confirmRestored, holdOwnerLock, boardWindowName, widgetWindowName, planDeskRepop } from './popout/deskStore'
import { hasDesktopFeature, reportDesktopEvent } from '../../lib/desktopBridge'
import { announceDeskLaunchBlocked, finishDeskLaunch } from '../../lib/popoutRegistry'
import PeriodSortPanel from './PeriodSortPanel'
import FloatingWidgetPanel from './FloatingWidgetPanel'
import CompareSymbolsPanel from './CompareSymbolsPanel'
import { COMPARE_OPEN_EVENT, compareChartApi } from './compareGroups'
import { compareAgentSource } from './compareAgent'
import PeriodSortConfig from './PeriodSortConfig'
import ReplayPanel from './ReplayPanel'
import VersionHistoryPanel, { VersionHistoryMenuItem, useVersionHistoryAvailable, keyLabel } from './VersionHistory'
import vhStyles from './VersionHistory.module.css'
import { recordBoardWrites, replayBoardWrites, applyColumnsSteps, boardDocumentPatch, commitBoardDocument, planColumnsFold } from './boardDocument'
import { isWorkspaceDocArmed, workspaceDocVersion } from '../../lib/workspaceDoc'
import { armBoardSnapshot, boardSnapshotEnabled, refusesWhileProvisional, boardSnapshotRev, disarmBoardSnapshot, writeBoardSnapshot, BOARD_SNAPSHOT_PREF_KEYS } from '../../lib/boardSnapshot'
import { jsonEqual } from '../../lib/jsonMerge3'
import { addWidgetTab, patchWidgetTabOpts, resolveActiveTab, setActiveWidgetTab } from './widgetTabs'
import { planBoardPin, BASE_TAB, PIN_ADDED, PIN_NEW, PIN_CONFIRM, PIN_REFUSED, PIN_BAD } from './widgets/indicatorsWidgetModel'
import { createEmptyNamedLayout } from './dockCreate'
import { computeRowHeight as rowHeightFor, FIXED_ROWS as _FIXED_ROWS, BODY_PAD as _BODY_PAD } from './rowHeight'
import { WIDGET_REGISTRY, WORKSPACE_PICKER_TYPES, labelMap, menuGroups, catalogMeta } from '../../widgets/registry'
import { GRID_COLS, repackAroundMoved, healOverlaps } from './repackAroundMoved'
import useTracingsSync from '../../components/chart/useTracingsSync'
import styles from './ChartsWorkspace.module.css'
import { boardWidgetCount, boardCanGrow, boardMayBecome, boardRefusalSentence, boardLayoutRefusalSentence, boardOverBoundSentence } from './boardBound'
import Checkbox from '../../components/ui/Checkbox'
import Input from '../../components/ui/Input'
import { isSuspendedGroup } from './colorGroups'
import useExtraGroupsEnabled from './useExtraGroupsEnabled'
import { planLayoutUndo, layoutUndoDecision } from './layoutUndo'
import { CUSTOM_RESIZE_HANDLES, clampWidgetsToRows, resolveResize, useBoardResize } from './boardResize'
import { createAheadWrites, createBoardGroupSymsView, createGroupSymsStore } from './groupSymsStore'
import ChartsTitleSync from './ChartsTitleSync'
import ChartsReportContext from './ChartsReportContext'
import { createGroupTfStore } from './groupTfStore'
import { applyTfPresses, createTfPressQueue } from './tfPressQueue'
import { afterPaint } from '../../utils/afterPaint'
import { sameStructure } from '../../components/chart/pane/samePaneProps'
import { pressGroup } from '../../components/chart/pressGroup'
import { resolveDensity, mergeDensity, densityAttrs, gapFor, savedLooksOf, saveLook, deleteLook, boardThemeOf, setBoardTheme } from './density/boardDensity'
import { WidgetLookContext } from './density/WidgetSettingsSection'
import useIdleWhen from '../../hooks/useIdleWhen'
import { WidgetDockContext } from './density/widgetDock'
import './density/boardDensity.css'
import { NO_REPLAY, replayStartedAt, replayStepped } from '../../components/chart/replayStepper'
import { addReloadCheck } from '../../lib/reloadHolds'
import { useReloadHold } from '../../lib/useReloadHold'
import { initEarningsPack } from '../../lib/earningsPack'
// ⭐ (2026-12-01, zero-network C1) the real-user interaction instrument (lib/interactionSpeed.js) through its globals,
// never an import (it lives in the after-load beacon chunk); interactionSpeed.test pins the literals and the code.
const RUM_BOARD_GLOBAL = '__uctRumBoard'
const RUM_MENU = 5
const markRum = (type) => { try { window.__uctInteractionSpeed?.mark?.(type) } catch { /* a measurement only */ } }
// Owner 11-16: the "Switched to “X” · Undo" banner on a member's layout switch is OFF.
const LAYOUT_SWITCH_BANNER = false
// (review of #3309) the longest the toolbar's tabs and left cluster stay hidden waiting for the layout list
export const LAYOUTS_PENDING_MAX_MS = 2000

// ⭐ (2026-11-29, zero shifts) not react-grid-layout's WidthProvider: it painted the board at 1280 px and moved every widget
// to the real width a throttled polyfill reported after the paint (rig 46308953737). ./grid/syncWidthProvider.jsx reads
// the width before the first paint.
const ResponsiveGridLayout = syncWidthProvider(Responsive)


// 24-col grid (doubled from the original 12) so widgets can size in half-of-the-
// old-column steps — e.g. the Theme widget now has a width between the old "1 col
// (too thin)" and "2 cols". Every breakpoint is doubled in lockstep so relative
// sizing is unchanged; legacy 12-col saved layouts are migrated in parseLayout().
// (the number itself lives beside the drop rule: ./repackAroundMoved.js)
// EVERY breakpoint uses the SAME column count on purpose — do not re-introduce a
// narrowing ladder (md:20, sm:12, …). We persist ONE arrangement (layout.widgets),
// so a breakpoint whose col count differs made RGL re-map x/w to fit the narrower
// grid, fire onLayoutChange with those squeezed coords, and handleLayoutChange
// persisted them over the only layout we keep — permanently destroying it. Widening
// the window back could never restore it (the original x/w were gone), which is why
// widgets stayed bunched in the left of a maximized window after a shrink.
// With cols constant, a resize only changes colWidth (containerWidth / 24), so widgets
// scale proportionally and land back exactly where they were. This mirrors how
// rowHeight already scales vertically via the ResizeObserver below.
const COLS = { lg: GRID_COLS, md: GRID_COLS, sm: GRID_COLS, xs: GRID_COLS, xxs: GRID_COLS }
const BREAKPOINTS = { lg: 1200, md: 996, sm: 768, xs: 480, xxs: 0 }
const FIXED_ROWS = _FIXED_ROWS   // viewport-locked row count (see ./rowHeight.js)
const BOARD_NO_ROOM = 'There is no room left on this board for that widget. Close or shrink one first.'
// A12 CP2 (2026-09-25): the watchKey forms a Watchlist widget accepts (registry.js
// paramsSchema: 'flagged' | user:<id> | community:<id> | tag:<color>). The ?openWatchlist=
// door validates against this before touching the board; anything else degrades to a no-op.
const WATCH_KEY_RE = /^(flagged|user:[A-Za-z0-9_-]+|community:[A-Za-z0-9_-]+|tag:[a-z]+)$/

// S1 CP3 (gate fc609961a): the single board had no mount-count cap at all
// (capability-ledger.md row C1 — "geometry is the implicit bound"), so opening a
// layout with many widgets, or switching layouts, fired every widget's initial
// data fetch at once. `useStaggeredMount` already bounds this for the Multi-Chart
// Grid; this ports the same idiom here rather than inventing a second mount-queue.
// No production telemetry on concurrent-widget counts exists yet (an owner-bound
// question, GATE-S1-CP3 §6), so this starts at the Multi-Chart Grid's own proven
// default and is tunable in one place without a schema change.
export const PANEL_MOUNT_CAP = 3
// A chart panel holds its slot until it reports bars (the 5 s default is its dead-symbol safety);
// any other panel has no ready signal, so it frees its slot after this short pause instead of
// that 5 s timer -- the cap still paces them, at this rate, rather than blanking them for 5 s.
const NON_CHART_SLOT_MS = 300
// Every panel type joins the board at most this often, whatever released its slot: a chart reports
// ready when IndexedDB answers, with its fetches still pending, so readiness alone would let a
// warm board mount all at once.
const PANEL_ADMIT_INTERVAL_MS = 300
// Smart adaptive placement (docs/superpowers/plans/2026-08-23-smart-adaptive-
// widget-placement.md). When true, a newly ADDED widget is positioned/sized by
// planPlacement (region + type affinity, fill-empty-then-resize) instead of the
// legacy first-fit + full-width bottom strip. Flip to false for an instant rollback
// to the old behavior. Phase 1 = instant-place (no ghost preview yet).
const SMART_PLACEMENT = true
const BODY_PAD = _BODY_PAD       // px padding around the grid (matches .workspaceBody)

// New users (and Reset) land on an EMPTY workspace + the "get started" panel.
// Their most recent arrangement is persisted and restored on every later visit.
// ⭐ THE WORKSPACE DOCUMENT'S SCHEMA VERSION. Stamped on every save; read on every
// load to decide whether the legacy SHAPE-INFERENCE migrations below may run.
//
// ⚰️ WHY THIS EXISTS (C5-03, `docs/terminal-research/06-ux-and-information-architecture/
// fixed-modular-hybrid.md` §5). Until now this blob carried no version and both
// migrations guessed from geometry. The `maxBottom` guess is the dangerous one:
// D-06 §1.4 recorded that it "will misfire on any *legitimate* future layout whose
// widgets all sit in the top half" — i.e. a member who deliberately parks everything
// in the upper half of a 20-row grid gets their heights silently multiplied on the
// next load. Measured 2026-09-25 on production: 17 of 29 accounts hold a board and
// **0 of 17 carried a version field**, so every one of them was exposed to that guess.
//
// A version field replaces guessing with knowing, and that is the whole point:
// - absent  → a pre-versioning blob. Run the legacy shape inference (it is the only
//             way to read those), then the next save stamps it.
// - >= 1    → the writer told us the shape. ⛔ NEVER shape-infer. This is what makes
//             a top-half layout safe, and it is why the stamp had to land before
//             TERMINAL-NEXT touches this key.
// ⛔ Bumping this is a data migration, not a refactor: add a branch below, never
// change what an existing number means.
export const LAYOUT_SCHEMA_VERSION = 1

const DEFAULT_LAYOUT = {
  widgets: [],
  cols: GRID_COLS,
  // Born stamped: a new board must not look like a pre-versioning blob (§5, C5-03).
  version: LAYOUT_SCHEMA_VERSION,
}

// The classic watchlist + chart + themes arrangement, offered as a one-click
// "Starter layout" on the get-started panel.
// Owner 11-14: the widget Float button (⧉, float a widget on top of another) is switched
// off for now. The feature itself stays (handleFloatWidget, FloatingWidget, the header's
// button): flip this back to true to offer it again.
const FLOAT_BUTTON_ON = false

const STARTER_LAYOUT = {
  widgets: [
    { id: 'w-watchlist', type: 'watchlist', color: 'A', x: 0, y: 0, w: 4,  h: 7,  opts: {} },
    { id: 'w-chart',     type: 'chart',     color: 'A', x: 4, y: 0, w: 20, h: 20, opts: { tf: 'D' } },
    { id: 'w-themes',    type: 'themes',    color: 'B', x: 0, y: 7, w: 4,  h: 13, opts: {} },
  ],
  cols: GRID_COLS,
}

// ── LOCKED "UCT Default" template ──────────────────────────────────────────
// The canonical starting workspace, FROZEN in code. Clicking "UCT Default" under
// Open Layout loads these constants into the working board; applying never writes
// back to them, so nothing a user does in the app can mutate the default — only a
// code edit here can. To officially update the default, re-capture the owner's
// live layout + chart_settings and replace the two constants below.
//
// Option A (owner decision 2026-07-19): the layout SHELL (widget positions/sizes/
// types) + ALL chart settings are baked in; tickers/theme CONTENT load live/
// personal each time (color groups are left untouched on apply).
const UCT_DEFAULT_LAYOUT = {
  widgets: [
    { id: 'uctd-themes',       type: 'themes',       color: 'A', x: 0,  y: 0,  w: 3,  h: 20, opts: {} },
    // Owner 2026-11-13: Fundamentals + AI Search are hidden widgets (registry HIDDEN_WIDGETS),
    // so the default drops them — the chart takes the full height, the watchlist the full column.
    { id: 'uctd-chart',        type: 'chart',        color: 'A', x: 3,  y: 0,  w: 17, h: 20, opts: {} },
    { id: 'uctd-watchlist',    type: 'watchlist',    color: 'A', x: 20, y: 0,  w: 4,  h: 20, opts: {} },
  ],
  cols: GRID_COLS,
}

// The exact chart_settings that are PART of the frozen default (captured from the
// owner's live workspace). JSON.parse keeps it byte-faithful; it's the full blob
// so applying it fully defines the chart look (header shows ticker + company via
// titleMode 'both'). Parsed fresh so the frozen source is never mutated in place.
//
// ⭐⭐ B5 TASK 9 RETIRED ENUMERATION SITE #22 (ledger row 14). This literal used
// to hand-list all FIFTEEN indicator sections — a third copy of ledger sites #1
// and #2, in a page component, and the one no chart-module walk had opened. All
// fourteen legacy sections are DELETED from it; `volumeProfile` alone survives,
// because it is the one key `mergeChartSettings` still emits.
//
// ⛔ THE DELETION IS BEHAVIOUR-NEUTRAL AND THAT WAS MEASURED, NOT ASSUMED: every
// one of the fourteen said `"enabled":false` in this capture, so the v1→v2 fold
// produced zero instances from them before the deletion and produces zero after.
// What changes is that the blob this writes stops being a fifteen-section list
// somebody has to remember to edit.
//
// Never write this to `chart_settings` directly: go through
// `uctDefaultChartSettings()` below, which stamps the engine keys the capture
// predates. See the comment there for why that is a ship-blocker and not a
// tidy-up.
const UCT_DEFAULT_CHART_SETTINGS_JSON = '{"chartType":"candles","candles":{"upColor":"#1ae51a","downColor":"#c41f2d","upBorder":"#1ae51a","downBorder":"#c41f2d","upWick":"#1ae51a","downWick":"#c41f2d","oneColor":"#1ae51a"},"candleColorMode":"netchange","background":"#0f0f0f","bgMode":"solid","bgGradient":{"top":"#001e5a","bottom":"#ffffff"},"textColor":"#cfcfcf","textSize":11,"grid":{"color":"#ffffff08","visible":true},"crosshair":{"color":"#9a9a9a","style":1,"width":1,"magnet":false},"header":{"titleMode":"both","showChange":true,"timeframes":["5","15","30","D","W","1","M","60"],"customTimeframes":[],"showMarketCap":true,"showNextEarnings":true,"showUctRating":true,"showLegend":true,"colors":{"dayChange":"#1ae51a","legend":"#cfcfcf","dayChangeUp":"#1ae51a","dayChangeDown":"#c41f2d","marketCap":"#6ba3be","nextEarnings":"#6ba3be","uctRating":"#dcbb5e"}},"overlays":[{"enabled":true,"type":"EMA","period":9,"color":"#4ade80"},{"enabled":true,"type":"EMA","period":20,"color":"#f472b6"},{"enabled":true,"type":"SMA","period":50,"color":"#60a5fa"},{"enabled":true,"type":"SMA","period":200,"color":"#fb923c"}],"volume":{"visible":true,"upColor":"#1ae51a","downColor":"#c41f2d","hvcEnabled":true,"separatePane":false,"paneHeightPct":22},"watermark":{"visible":true,"opacity":0.5176470588235295,"color":"#ffffff","sizeScale":1.25,"lines":{"ticker":true,"company":true,"sector":true,"industry":true,"theme":true},"x":0.5,"y":0.5},"drawingDefaults":{"color":"#c9a84c","width":1},"indicators":{"volumeProfile":{"enabled":false,"bins":24,"color":"rgba(120,160,100,0.25)","pocColor":"rgba(200,160,40,0.65)"}},"swingLabels":{"enabled":false,"sensitivity":"low","color":"#000000","tintByType":true,"upColor":"#cfcfcf","downColor":"#cfcfcf","bgEnabled":false,"bg":"#ffffff"},"heikinAshi":false,"logScale":false,"percentScale":false,"comparisonSymbols":[],"markers":{"earnings":true,"splits":false,"dividends":false,"news":false,"earningsBeat":"#1ae51a","earningsMiss":"#c41f2d"},"countdown":false,"showPatterns":false,"hideDrawings":false,"extendedHoursShading":false,"volumeOverlayIndicators":[],"theme":"dark","positionCalc":{"accountSize":50000,"riskPct":1},"preset":"custom"}'

// A new widget inherits the last UCT chart theme the user applied at "all charts" /
// "all widgets" scope (persisted as { id, scope }). `charts` scope only skins new
// CHART widgets; `widgets` scope skins every new widget. Global-pref widgets (theme
// tracker / fundamentals / breadth / AI search) inherit via their already-themed pref,
// so patching their opts is a no-op — that's expected.
// FORCED new-chart defaults (owner 2026-08-27). A new chart's base is the user's
// SAVED global chart_settings, which would otherwise carry the old look — so these
// specific fields are stamped onto EVERY newly placed chart regardless of that base
// (still fully editable per-chart afterwards). Color-only theme choices (MA 75%
// opacity, volume MA = SMA50) already ride applyThemeToSettings; this handles the
// structural/value defaults the theme layer doesn't touch.
function forceNewChartDefaults(settings) {
  if (!settings || typeof settings !== 'object') return settings
  const s = { ...settings }
  // SMA5 off the chart AND its legend (the legend derives from enabled overlays).
  // ⭐ An adopted SMA 5 is an INSTANCE (`maAdoption.js`): `dropAverages` removes the
  // legacy slot as before AND tombstones the instance, so it leaves the chart too.
  Object.assign(s, dropAverages(s, (v) => v.type === 'SMA' && Number(v.period) === 5))
  s.watermark = { ...(s.watermark || {}), sizeScale: 1.25, weight: 500 }   // 125% + medium
  s.swingLabels = { ...(s.swingLabels || {}), enabled: false }             // swing prices off
  const h = s.header || {}
  s.header = { ...h, colors: { ...(h.colors || {}), marketCap: '#6ba3be', nextEarnings: '#6ba3be', uctRating: '#dcbb5e' } }
  return s
}
function applyChartDefaultsToOpts(o) {
  if (!o || typeof o !== 'object') return o
  const next = { ...o }
  if (o.settings) next.settings = forceNewChartDefaults(o.settings)
  if (Array.isArray(o.chartTabs)) next.chartTabs = o.chartTabs.map(t => (t && t.settings ? { ...t, settings: forceNewChartDefaults(t.settings) } : t))
  return next
}

function themeNewWidgetOpts(type, opts, stored, seed) {
  const force = (o) => (type === 'chart' ? applyChartDefaultsToOpts(o) : o)
  if (!stored || !stored.id) return force(opts)
  let theme = CHART_THEME_BY_ID[stored.id]
  if (!theme) return force(opts)
  // Canvas = the app theme's SURFACE tone (sidebar/header color) so EVERY widget —
  // charts included — stands off the page background instead of blending in.
  if (stored.appSurface) {
    // Seed derived from the CURRENT app theme → use that app theme's surface.
    const surf = appThemeSurface(stored.appSurface)
    theme = onAppSurface(theme, surf)
  } else {
    // Seed from a layout theme set via the gallery → if it mirrors an app theme
    // (Graphite/Slate/Carbon/Navy…, Electric/Ember…), still use the app surface as the canvas,
    // the same rule the board apply uses (themeWithAppSurface).
    theme = themeWithAppSurface(theme)
  }
  if (stored.scope === 'widgets') return force(patchWidgetOptsWithTheme(type, opts, theme, seed))
  if (stored.scope === 'charts' && type === 'chart') return force(patchOptsWithTheme(opts, theme, seed))
  return force(opts)
}

// A remembered {id, scope} theme (from a layout's "Apply to All widgets/charts") only
// seeds a NEW widget when it actually covers that widget's type: scope 'widgets' covers
// everything; scope 'charts' covers only chart widgets. Returns the theme or null so the
// caller can fall through to the app-theme match.
function pickSeedTheme(lt, type) {
  return (lt && lt.id && (lt.scope === 'widgets' || type === 'chart')) ? lt : null
}

// ── THE FROZEN CAPTURE MUST NOT FREEZE AN ENGINE KEY ────────────────────────
//
// `UCT_DEFAULT_CHART_SETTINGS_JSON` was captured from the owner's live workspace
// in July, so it contains no engine keys at all — the engine did not exist yet.
// Three first-class actions write this blob verbatim into the `chart_settings`
// preference: **Open Layout → UCT Default**, **New Layout**, and `applyTemplate`'s
// prebuilt fallback. So whatever this function does NOT stamp from the live
// default is pinned, forever, for everyone who clicks a menu item.
//
// `indicatorInstances` is therefore stamped from `CHART_DEFAULTS` at write time
// rather than frozen alongside the palette. It resets to the default empty list on
// purpose — this IS the immutable restore point, and a restore that left the
// previous board's instances behind would not be one.
//
// ⭐ B5 TASK 4 — THE SECOND STAMP IS GONE, AND SO IS THE SHIP-BLOCKER IT ANSWERED.
//
// A line `parsed.engineEnabled = CHART_DEFAULTS.engineEnabled` stood beside this
// one, and the paragraph above it explained a real Flip-B hazard: because
// `mergeChartSettings` read the flag from the PARSED BLOB and not from the
// default, an absent key and an explicit `false` were the same answer, so a user
// who clicked **UCT Default** landed on a workspace where the flag was pinned off,
// no legacy block drew, and RSI / MACD / BB / VWAP were undrawable.
//
// The flag is DELETED (`docs/decisions/2026-08-04-engine-enabled-deleted.md`), so
// there is nothing to stamp and nothing to pin. ⚠️ THE DELETION HAD TO BE THIS —
// removing the line, not assigning `undefined` to it. `JSON.stringify` DROPS an
// `undefined` value, so `parsed.engineEnabled = CHART_DEFAULTS.engineEnabled` with
// the key gone would have produced a byte-identical string and passed every test
// that reads the OUTPUT. Only a source scan can see the difference, which is why
// `engineEnabledMigration.test.js` runs one.
//
// ⭐⭐ B5 TASK 9 — `settingsVersion` IS STAMPED FOR THE SAME REASON, and it is the
// reason the fourteen sections could be deleted from the capture rather than
// merely ignored. The capture is v1 shaped (it predates versioning), so without
// a stamp every click of **UCT Default** would write a blob the read-time fold
// re-runs on — harmless while the capture's indicators are all off, and a
// resurrection machine the moment anybody edits the literal. Stamping the
// CURRENT version says "this blob is already in the new shape", which is true:
// it carries `indicators: {volumeProfile}` and an empty instance list, which is
// exactly what `mergeChartSettings` emits.
export function uctDefaultChartSettings() {
  const parsed = JSON.parse(UCT_DEFAULT_CHART_SETTINGS_JSON)
  parsed.indicatorInstances = Array.isArray(CHART_DEFAULTS.indicatorInstances)
    ? [...CHART_DEFAULTS.indicatorInstances]
    : []
  parsed.settingsVersion = CHART_DEFAULTS.settingsVersion
  return JSON.stringify(parsed)
}

// Widths/minW are in 24-col units (2 units = one old column). The values live
// on the widget registry (src/widgets/registry.js, pinned by registry.test.js);
// this is the id→defaults view the grid math below reads.
export { resolveResize }   // (its home is boardResize.js; UCT Agent imports it from here)
const WIDGET_DEFAULTS = Object.fromEntries(
  Object.entries(WIDGET_REGISTRY).map(([id, w]) => [id, w.defaults]),
)

// A blocked window.open returns null with no error, so this is the only way the
// user learns why their board didn't appear on the other monitor.
const POPUP_BLOCKED_MSG = 'Your browser blocked the pop-out window. Allow pop-ups for this site, then try again.'
// A lock the browser never grants must not strand the desk behind it.
const DESK_LOCK_WAIT_MS = 3000
// Restoring the desk needs a quit that keeps its records, so a bridge without it behaves as a browser.
const deskRestoresItself = () => hasDesktopFeature('before-quit')
// A widget's own desk record, kept in the desktop app so its window comes back at launch.
const widgetRecordId = (widgetId) => `pw-${widgetId}`
const POPOUT_NOT_CRASH_SAFE_MSG = 'This pop-out is not crash-safe: it could not be recorded on this device, so a reload or crash would lose it. Close the window to bring the board back here.'
const DESK_RECORD_SAVE_MS = 500

// Docking makes room by SPLITTING an existing widget in two: `candidate` keeps the top
// half, the docked widget takes the bottom half (same column). Returns the adjusted
// widget list + the placement, or null if the candidate can't shrink below its min.
function splitToFit(widgets, defaults, candidate) {
  if (!candidate) return null
  const candMin = (WIDGET_DEFAULTS[candidate.type]?.minH) || 2
  const newH = Math.max(defaults.minH, Math.min(defaults.h, Math.floor(candidate.h / 2)))
  const shrunkH = candidate.h - newH
  if (shrunkH < candMin) return null
  const w = Math.max(defaults.minW, Math.min(defaults.w, candidate.w))
  return {
    widgets: widgets.map(x => (x.id === candidate.id ? { ...x, h: shrunkH } : x)),
    place: { x: candidate.x, y: candidate.y + shrunkH, w, h: newH },
  }
}

// Horizontal split: place the new widget to the LEFT of `candidate`, at its FULL height,
// shrinking the candidate to the right. Docking the Custom-Period Sort beside a full-screen
// chart should sit it on the LEFT with the chart on the right (owner preference), not stack
// it below. Returns null if the candidate can't spare the width.
function splitToSide(widgets, defaults, candidate) {
  if (!candidate) return null
  const candMinW = (WIDGET_DEFAULTS[candidate.type]?.minW) || 2
  const newW = Math.max(defaults.minW, Math.min(defaults.w, Math.floor(candidate.w / 2)))
  const shrunkW = candidate.w - newW
  if (shrunkW < candMinW) return null
  return {
    widgets: widgets.map(x => (x.id === candidate.id ? { ...x, x: candidate.x + newW, w: shrunkW } : x)),
    place: { x: candidate.x, y: candidate.y, w: newW, h: candidate.h },
  }
}

// NOTE: 'periodsort' is intentionally NOT in the Add Widget menu — it's reachable
// only from Tools → Custom-Period Sort (dock / add-as-tab). Membership + labels
// derive from the widget registry (menus.workspace: false keeps it out of the
// menu; it stays registered so docked instances render).
const WIDGET_TYPES = WORKSPACE_PICKER_TYPES
const WIDGET_LABELS = labelMap('menu')
const WIDGET_MENU_GROUPS = menuGroups('workspace')   // add-menu, grouped by category
const HEADER_LABELS = labelMap('header')   // shown on the smart-placement ghost

// ⛔ THE ONE PLACE A WORKSPACE LAYOUT IS SERIALIZED. Six call sites write this key
// (autosave, the unmount flush, template apply, normalize, blank, and restore), so a
// version stamp added at each of them would be six copies of one rule — the shape
// `lesson_a_guard_repeated_is_a_guard_unproved` names, and unprovable by mutation
// because killing one copy leaves five. One function, and a rail asserting no site
// bypasses it, is the whole guard.
export function serializeLayout(layout) {
  return JSON.stringify({ ...(layout || {}), version: LAYOUT_SCHEMA_VERSION })
}

export function parseLayout(raw) {
  if (!raw) return null
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (parsed?.widgets && Array.isArray(parsed.widgets)) {
      let widgets = parsed.widgets
      let cols = parsed.cols
      // A blob written by a versioned client states its own shape. Trust it, and
      // skip BOTH heuristics — the cols marker included, since a versioned writer
      // always persists `cols`.
      const version = Number.isInteger(parsed.version) ? parsed.version : 0
      if (version < 1) {
        // Migrate legacy 12-col layouts to the 24-col grid. Detected by the
        // absence of the cols:GRID_COLS marker (old saves have cols:12 or none).
        // Double x AND w so every widget keeps its exact on-screen position + size,
        // then stamp the new marker so this runs exactly once per user.
        if (cols !== GRID_COLS) {
          widgets = widgets.map(w => ({
            ...w,
            x: (w.x || 0) * 2,
            w: Math.max(2, (w.w || 2) * 2),
          }))
          cols = GRID_COLS
        }
        // Auto-fit legacy layouts (h values < ~5) saved before the viewport-lock
        // change so they don't appear tiny on resume. Detect by checking if max
        // y+h is well below FIXED_ROWS — scale all h values up uniformly.
        // ⛔ GUESSWORK, and retired for versioned blobs by the gate above.
        const maxBottom = widgets.reduce((m, w) => Math.max(m, (w.y || 0) + (w.h || 0)), 0)
        if (maxBottom > 0 && maxBottom <= FIXED_ROWS / 2) {
          const scale = Math.floor(FIXED_ROWS / maxBottom)
          if (scale > 1) {
            widgets = widgets.map(w => ({
              ...w,
              y: (w.y || 0) * scale,
              h: Math.max(4, (w.h || 4) * scale),
            }))
          }
        }
      } else if (cols !== GRID_COLS) {
        // A versioned blob whose cols disagree with the current grid is not a
        // legacy 12-col save — it is a newer or corrupted writer. Do NOT rescale
        // coordinates on a guess; keep them and let clampWidgetsToRows bound them.
        cols = GRID_COLS
      }
      // healOverlaps: a saved board with widgets on top of each other (the 12-09 placement bug) is re-tiled once.
      return { ...parsed, widgets: healOverlaps(clampWidgetsToRows(widgets)), cols, version: LAYOUT_SCHEMA_VERSION }
    }
  } catch {}
  return null
}

// STATE-2 (ledger C7): is the STORED board a value that exists but cannot be read?
//
// parseLayout answers null for "nothing stored" AND for "something stored that is
// not a layout" (a truncated write, a hand-edited row, a blob from a writer that
// no longer exists). The board renders a default in both cases: correct for a
// new member, and member-data loss for the second, because the autosave used to
// write that default over the original within 500 ms and nothing could bring it
// back.
//
// Only the second case is this. An absent value, an empty string and the JSON
// literal `null` hold no member data, so writing over them loses nothing.
export function isUnreadableStoredLayout(raw) {
  if (raw == null) return false
  if (typeof raw === 'string') {
    const t = raw.trim()
    if (t === '' || t === 'null') return false
  }
  return parseLayout(raw) === null
}

// A board coming back from a pop-out. Straight onto an empty board; otherwise each widget keeps its
// own size and is given a free slot, so it does not land on top of what was built meanwhile.
function placeReturningWidgets(boardWidgets, returning) {
  if (!boardWidgets.length) return returning
  const widgets = [...boardWidgets]
  for (const w of returning) {
    // minW/minH come from the type defaults, but w/h must be the widget's
    // OWN size — spreading the defaults last would resize every docking
    // widget back to its type's default dimensions.
    const spec = { ...(WIDGET_DEFAULTS[w.type] || {}), w: w.w, h: w.h }
    widgets.push({ ...w, ...findPlacement(widgets, spec, COLS.lg, FIXED_ROWS) })
  }
  return widgets
}

// The on-drop re-pack (the moved widget keeps its slot, every other widget re-tiles around it,
// biggest first, strictly inside the grid) lives in ./repackAroundMoved.js so a board can use it
// without loading this module. Re-exported here: existing imports of it from this file hold.
export { repackAroundMoved }

// tallest / widest widget in a list — used to pick which one yields space when a
// new widget can't find a free slot (make-room strategies below).
const tallestOf = (arr) => (arr || []).reduce((a, b) => (!a || b.h > a.h ? b : a), null)
const widestOf  = (arr) => (arr || []).reduce((a, b) => (!a || b.w > a.w ? b : a), null)

// Reserve a full-width strip across the BOTTOM of the grid for a newcomer of
// height `needH`, shrinking every widget that crosses into the strip up so its
// bottom rests at the cut line. This is the "add a fundamentals widget when the
// grid is full" case: instead of the newcomer landing off the bottom, the chart
// (and anything else reaching the bottom) shrinks up to open a full-width slot.
// Returns { widgets, place } or null when it can't be done cleanly (a widget
// would fall below its min, or one already sits inside the strip) — caller then
// falls back to a single-widget split.
function reserveBottomStrip(widgets, needH, cols) {
  const stripH = Math.max(1, Math.min(needH, FIXED_ROWS - 1))
  const cutY = FIXED_ROWS - stripH
  const adjusted = []
  for (const w of widgets) {
    const minH = WIDGET_DEFAULTS[w.type]?.minH || 3
    if ((w.y || 0) >= cutY) return null            // already occupies the strip
    let h = w.h || minH
    if ((w.y || 0) + h > cutY) h = cutY - (w.y || 0)
    if (h < minH) return null                       // can't shrink this one enough
    adjusted.push({ ...w, h })
  }
  return { widgets: adjusted, place: { x: 0, y: cutY, w: cols, h: stripH } }
}


// The watchlist column config (added columns / widths / order) lives in
// localStorage (WL_COLS_LS in Watchlists.jsx), not a pref — read it for
// template capture. null when unset/unreadable (JSON drops the key).
function readWatchlistColumns() {
  try {
    const v = JSON.parse(localStorage.getItem('uct.watchlist.cols'))
    return (v && typeof v === 'object') ? v : null
  } catch { return null }
}

// Color to assign a NEWLY added widget. Prefer the group of an existing chart
// that already has a symbol (so the new widget lands on the ticker you're
// looking at — not an empty group showing a blank Fundamentals panel or a chart
// stuck on the SPY fallback). Fall back to the first populated group, then to
// the next free color for a genuinely empty board.
function pickWidgetColor(widgets, groupSyms, extraGroupsOn = false) {
  // Owner request: every NEW widget defaults to the YELLOW color group (A) no matter
  // what — a consistent dot instead of the A→B→C→D cycle. A tickered chart still wins
  // so a new widget lands on the ticker you're looking at (that chart is normally
  // group A too); otherwise 'A', never the next free colour.
  // COV-10 remainder: a widget stored on E-H while extra groups are off is not linked,
  // so it is never the group a new widget inherits.
  const g = groupSyms || {}
  const live = (w) => g[w.color] && !isSuspendedGroup(w.color, extraGroupsOn)
  const chartW = widgets.find((w) => w.type === 'chart' && live(w))
  if (chartW) return chartW.color
  const anyW = widgets.find((w) => live(w))
  if (anyW) return anyW.color
  return 'A'
}

// A kept board's grid (board keep-alive): nothing it does writes a board (it is hidden; this is the guard that holds if
// it were not). One module object, so the kept board's widget hosts see the same handlers at every render.
const NO_GRID_OP = () => {}
const NO_KEPT_BOARDS = []
/**
 * ⭐ (2026-11-28, the cloud A/B 46185601354 + the tab-click CPU profile 46192868190: every return to a kept board was a
 * fresh MOUNT, about 100 ms of chart creation, the legend colour probe and its forced style recalcs) THE KEPT BOARD A
 * RETURN SHOWS. A board is reused when the layout the member opens is still the one the kept board was OPENED from
 * (`openedAs`, the serialized layout the switch to it was given): what the board did on screen since (a widget's own
 * opts, a geometry pass, a normalisation) is the board's, and the return shows it as it was left. The old rule (the
 * kept board's CURRENT layout deep-equal to the layout opened) refused every board that had changed on screen at all.
 * A layout saved elsewhere meanwhile (another tab or window: the opened layout differs from `openedAs`) still mounts
 * fresh, unless it equals what the board shows (the deep-equal rule, kept as the second way in).
 */
/** The board a dock open of `tpl` shows (applyTemplate's parse): the layout without the template's settings blobs. */
export function templateBoardLayout(tpl) {
  if (!tpl?.layout) return null
  const { chartSettings: _cs, watchlistSettings: _ws, themeTrackerSettings: _tt, fundamentalsSettings: _fs, breadthSettings: _bs, watchlistColumns: _wc, ...board } = parseLayout(tpl.layout) || tpl.layout
  return board
}
export function keptBoardFor(kept, key, next) {
  const k = (kept || []).find((b) => String(b.key) === String(key)) || null
  if (!k) return null
  if (k.openedAs != null && k.openedAs === serializeLayout(next)) return k
  return sameBoard(k.layout, next, serializeLayout) ? k : null
}
// the ids of the board in front that the staggered mount must admit (popped and floating widgets live elsewhere)
function visibleWidgetIdsForPremount(layout, popped, floating) {
  return (layout?.widgets || []).filter((w) => !popped.includes(w.id) && !floating.includes(w.id)).map((w) => w.id)
}
// ⭐ (2026-11-28, Lane G) THE LAYER MODE'S FLIP: a board's grid ELEMENT is made once per slot and kept while nothing it
// reads changed (`slotGridSig`), in front and hidden alike, so a hide and a show give React the very same element and
// it re-renders nothing under the slot: the click's commit changes the slots' classes and attributes, and the catch-ups
// the visibility handle runs (boardVisibility.js). What would differ between a hidden and a shown board's element is
// not in it: the grid handlers are the slot's GATE (they act only while the slot is the board in front, reading the
// workspace's handlers at call time, so a kept element never calls a stale closure), and `data-widget-id` /
// `data-widget-type` are set and taken away on the DOM by the switch (from `data-slot-widget-id` / `-type`, always
// rendered), as the hide already took them away (D7).
const GRID_HANDLER_KEYS = ['onLayoutChange', 'onDragStart', 'onDragStop', 'onStartResize', 'onRemove', 'onColorChange',
  'onOptsChange', 'onReplaceWidget', 'onPopOut', 'onFloat']
function slotGridGate(isFront, handlersRef) {
  const gate = {}
  for (const k of GRID_HANDLER_KEYS) gate[k] = (...a) => (isFront() ? handlersRef.current?.[k]?.(...a) : undefined)
  return gate
}
// ⚡ (2026-12-02, speed rig 46922771273 at 4x CPU: the board save and the deferred timeframe notification each re-rendered
// every widget host, 160 ms and 132 ms a press) A CELL'S HANDLERS KEEP THEIR IDENTITY. The grid handed every host fresh
// closures each time it was built, so a layout change for ONE widget (a timeframe press writes that chart's opts)
// re-rendered every host on the board. One set of closures per handler object and widget id: with a slot's gate (the
// slot's for life) a host's props change only when its own widget object does, and WidgetHost is memoized on them.
// Each closure reads `h` when it fires, so it calls what the gate (or the handler object) holds then.
const cellHandlerSets = new WeakMap()
export function cellHandlersFor(h, id) {
  let byId = cellHandlerSets.get(h)
  if (!byId) { byId = new Map(); cellHandlerSets.set(h, byId) }
  let set = byId.get(id)
  if (!set) {
    set = {
      onRemove: () => h.onRemove(id),
      onColorChange: (c) => h.onColorChange(id, c),
      onOptsChange: (opts) => h.onOptsChange(id, opts),
      onPopOut: () => h.onPopOut(id),
      onFloat: () => h.onFloat(id),
    }
    byId.set(id, set)
  }
  return set
}
const layoutIds = new WeakMap()
let layoutIdSeq = 0
function layoutIdentity(l) {
  if (!l || typeof l !== 'object') return 0
  let id = layoutIds.get(l)
  if (!id) { id = ++layoutIdSeq; layoutIds.set(l, id) }
  return id
}
/** The workspace attributes of a slot's widget cells, put on (`on`) or taken off the DOM: the board in front alone
 *  carries them (agent/guide/targets.js, MergedSeamOverlay, useWidgetMenuPlacement find a widget by them). */
export function setSlotWidgetAttrs(slotEl, on) {
  if (!slotEl) return
  try {
    for (const el of slotEl.querySelectorAll('[data-slot-widget-id]')) {
      if (on) {
        el.setAttribute('data-widget-id', el.getAttribute('data-slot-widget-id'))
        const t = el.getAttribute('data-slot-widget-type')
        if (t != null) el.setAttribute('data-widget-type', t)
      } else {
        el.removeAttribute('data-widget-id')
        el.removeAttribute('data-widget-type')
      }
    }
  } catch { /* no DOM */ }
}
const HIDDEN_GRID_HANDLERS = {
  onLayoutChange: NO_GRID_OP, onDragStart: NO_GRID_OP, onRemove: NO_GRID_OP, onColorChange: NO_GRID_OP,
  onOptsChange: NO_GRID_OP, onReplaceWidget: NO_GRID_OP,
}

// The layer keep-alive's per-board workspace (boardKeepAlive.js '2'): the workspace's value with the groups' symbols
// read through the board's own view (groupSymsStore.js `createBoardGroupSymsView`), which holds them while the board
// is hidden. The view is the slot's for life, so a hide or a show changes nothing a reader keys on.
// (2026-12-02) ...and the groups' timeframes through `tfView`, the board's own view of groupTfStore.js, the same way.
const SLOT_STORE_FIELDS = new Set(['groupSyms', 'groupSymsStore', 'groupTfs', 'groupTfSets', 'groupTfStore'])
const SLOT_PRESS_DOORS = new WeakMap()   // the slot's tf view (its for life) -> { door, press, vis }
function slotPressDoor(tfView, press, vis) {
  let rec = SLOT_PRESS_DOORS.get(tfView)
  if (!rec) {
    rec = { press, vis, door: (...a) => (!boardHiddenNow(rec.vis) && typeof rec.press === 'function' ? rec.press(...a) : false) }
    SLOT_PRESS_DOORS.set(tfView, rec)
  }
  rec.press = press
  rec.vis = vis
  return rec.door
}
function withGroupSymsView(base, view, tfView, vis) {
  const out = {}
  for (const k of Object.keys(base)) if (!SLOT_STORE_FIELDS.has(k)) out[k] = base[k]
  // (review of #3669) a press reaches the board's queue only from the board in FRONT: the queue patches the layout in
  // front by chart id, and a kept board's chart of the same id is another layout's
  out.pressChartTf = slotPressDoor(tfView, base.pressChartTf, vis)
  Object.defineProperty(out, 'groupSyms', { enumerable: true, configurable: true, get: () => view.get() })
  out.groupSymsStore = view
  Object.defineProperty(out, 'groupTfs', { enumerable: true, configurable: true, get: () => tfView.get().tfs })
  Object.defineProperty(out, 'groupTfSets', { enumerable: true, configurable: true, get: () => tfView.get().sets })
  out.groupTfStore = tfView
  return out
}
// Two slot values carry the same content: every field the same, or (plain data, e.g. `widgetCanvasById` recomputed
// for the other board's layout) equal by value. A board's readers then keep the value they had (no re-render).
function plainData(v) {
  if (v == null || typeof v !== 'object') return false
  const p = Object.getPrototypeOf(v)
  return Array.isArray(v) || p === Object.prototype || p === null
}
// (review of #2901, D8) only these fields are compared by value: each is arrays / objects of primitives. Every other
// field must be the same object, so a future field holding functions or a Map can never compare equal while it differs.
// (Lane G) `matchChart` too: { on, chartId }, remade whenever the board in front changes, the same content for a slot's own board
const SLOT_VALUE_DATA_FIELDS = new Set(['widgetCanvasById', 'widgetCanvasByType', 'matchChart'])
function sameSlotValue(a, b) {
  for (const k of Object.keys(b)) {
    if (k === 'groupSyms' || k === 'groupTfs' || k === 'groupTfSets') continue   // read through the slot's views, the same objects in both
    const x = a[k], y = b[k]
    if (x === y) continue
    if (!SLOT_VALUE_DATA_FIELDS.has(k) || !plainData(x) || !plainData(y)) return false
    try { if (JSON.stringify(x) !== JSON.stringify(y)) return false } catch { return false }
  }
  return Object.keys(a).length === Object.keys(b).length
}
// ⭐ (review of #2901, M4) while its board is hidden a slot HOLDS the workspace value it last showed: a group
// timeframe, the theme or anything else that changes on the board in front reaches the hidden board's widgets only at
// its show (as the group symbols do, through the view). A shown slot keeps its value object whenever the content is
// the same, so a switch between two boards re-renders neither board's workspace readers.
function BoardSlotWorkspace({ base, view, tfView, vis, children }) {
  const live = useMemo(() => withGroupSymsView(base, view, tfView, vis), [base, view, tfView, vis])
  const lastRef = useRef(null)
  let value
  if (boardHiddenNow(vis) && lastRef.current) value = lastRef.current
  else {
    value = lastRef.current && sameSlotValue(lastRef.current, live) ? lastRef.current : live
    lastRef.current = value
  }
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>
}

// ⭐ The slot's board, rendered: in front, at once; hidden, the re-render that takes its writes and attributes away
// (HIDDEN_GRID_HANDLERS, no data-widget-id) is DEFERRED (useDeferredValue: a background render after the click's task),
// as an <Activity> hide defers its subtree. The slot itself is already inert and invisible in the click's commit.
function SlotBoard({ el, hidden }) {
  const deferred = useDeferredValue(el)
  return hidden ? deferred : el
}

// ⭐ (review of #2901, M3 + D2) the slot's SWR hooks, recorded so a show can catch up the reads its hidden board
// missed (a hidden board's polls are off: SWRConfig isVisible). Each entry: the hook's serialized key, its refresh
// interval, its bound mutate (read through a ref) and when its key last fetched (the slot's fetcher wrapper).
// ⛔ mutate() is one FORCED, undeduped request (SWR drops the key's in-flight fetch first), so the show revalidates
// each distinct POLLED key once, and only when its own interval ran out while hidden; a key with no refresh interval
// (static data: profiles, statements, meta) is never re-read by a show.
function slotSwrMiddleware(hooks, fetchedAt) {
  return (useSWRNext) => (key, fetcher, config) => {
    let sk = null
    try { sk = key == null ? null : unstable_serialize(key) } catch { sk = null }
    const timed = fetcher && sk
      ? (...args) => { const p = fetcher(...args); fetchedAt.set(sk, Date.now()); return p }
      : fetcher
    const swr = useSWRNext(key, timed, config)
    const mutateRef = useRef(swr.mutate)
    mutateRef.current = swr.mutate
    const entryRef = useRef(null)
    if (!entryRef.current) entryRef.current = { key: null, interval: 0, revalidate: () => mutateRef.current() }
    entryRef.current.key = sk
    entryRef.current.interval = typeof config?.refreshInterval === 'number' ? config.refreshInterval : 0
    useEffect(() => {
      const entry = entryRef.current
      hooks.add(entry)
      return () => { hooks.delete(entry) }
    }, [])
    return swr
  }
}
/** The show of a slot: one revalidation per distinct polled key whose interval ran out (D2). Returns the count. */
export function revalidateSlotReads(hooks, fetchedAt, now = Date.now()) {
  const seen = new Set()
  let n = 0
  for (const h of hooks) {
    if (!h.key || seen.has(h.key) || !(h.interval > 0)) continue
    seen.add(h.key)
    const at = fetchedAt.get(h.key)
    if (at != null && now - at < h.interval) continue
    try { h.revalidate(); n++ } catch { /* one read */ }
  }
  return n
}
// A board hidden at least this long revalidates its polled SWR reads after its show's first paint.
const SLOT_REVALIDATE_AFTER_MS = 2000
// ⭐ (2026-11-28, profile 46213931264: a kept show's frame was ONE 33-43 ms React task, every chart on every board
// re-rendering) a board switch's preference writes land in the SWR preferences cache, and every usePreferences reader
// (each StockChart) re-renders for ANY change of it. A return to a KEPT board shows widgets that already hold their
// state, so when nothing it writes is read by a widget's render (the keys below are the board's identity: the workspace
// and the dock read them) and every other key it writes is unchanged, its preference and document writes wait for the
// show's first paint (flushed earlier by the next switch, a hidden page or a page leaving: never lost, never reordered)
/** The page's last key, pointer press, wheel turn or typed character (lib/pressClock). */
const lastBoardInput = () => Math.max(lastPress(PRESS), lastPress(PRESS_OR_TYPE))
export const BOARD_IDENTITY_PREF_KEYS = new Set(['charts_workspace_layout', 'charts_active_template', 'charts_workspace_groups'])
/** May a kept show's preference steps wait for its first paint? Only the board's identity keys may differ from `prefs`. */
export function keptShowMayDeferPrefs(steps, prefs) {
  for (const s of steps || []) {
    if (s.kind !== 'pref' || BOARD_IDENTITY_PREF_KEYS.has(s.key)) continue
    const cur = prefs?.[s.key]
    const now = cur == null ? null : (typeof cur === 'string' ? cur : JSON.stringify(cur))
    if (now !== s.serialized) return false
  }
  return true
}
function afterFirstPaint(fn) {
  if (typeof requestAnimationFrame !== 'function') { setTimeout(fn, 0); return }
  requestAnimationFrame(() => { setTimeout(fn, 0) })
}

// Inline "Delete?" confirm shown in place of a layout's ✕ so an accidental click
// can't wipe a saved layout. Yes deletes; Go back cancels.
function DeleteConfirm({ onYes, onCancel }) {
  return (
    <span className={styles.delConfirm} role="group" aria-label="Confirm delete layout">
      <span className={styles.delConfirmMsg}>Delete?</span>
      <button type="button" className={styles.delConfirmYes} onClick={onYes}>Yes</button>
      <button type="button" className={styles.delConfirmNo} onClick={onCancel}>Go back</button>
    </span>
  )
}

// ⛔⛔ ONE BOARD PER MEMBER. Another tab signing in as B (AuthContext's cross-tab re-check), or a
// sign-out and sign-in without a reload, moves the preferences member under an open workspace. The
// board below is LOCAL STATE seeded from A's preferences and latched (`loadedFromPrefsRef`), so it
// kept showing A's board, and the next drag or edit saved A's board into B's ACCOUNT (setPref begins
// its op at call time, under B). The workspace is keyed by the preferences session generation
// (lib/prefsSession), so a change of member mounts a fresh board that loads the new member's own
// preferences through the boot path (the hydration gate and all). The first answer of /me is not a
// change of member and does not remount. The unmounting board's pending save is dropped by its op.
const prefsGeneration = () => beginPrefsOp().gen
// how long the stored board keys stay still before the device's copy is rewritten (board snapshot)
export const BOARD_SNAPSHOT_WRITE_MS = 1500

// ⭐ (2026-11-29, board snapshot) may the board the first frame showed from the device's copy stand as the server's?
// Only for the same revision (the document version and the active template: lib/boardSnapshot `boardSnapshotRev`) AND
// the same board and groups. Anything else is replaced by the server's board in one switch.
export function snapshotSeedMatches(seed, prefs, parsed, docVersion = workspaceDocVersion()) {
  if (!seed || !parsed) return false
  if (seed.rev == null || seed.rev !== boardSnapshotRev(docVersion, prefs?.charts_active_template)) return false
  if (!sameBoard(parseLayout(seed.layout), parsed, serializeLayout)) return false
  const g = (raw) => { const v = parsePref(raw ?? null, null); return v && typeof v === 'object' ? { A: null, B: null, C: null, D: null, ...v } : null }
  return jsonEqual(g(seed.groups), g(prefs?.charts_workspace_groups))
}
// `hidden`: ChartsDeskHost is keeping this workspace alive behind another page because a board or
// widget is popped out. A hidden board keeps its pop-outs and its state and does nothing in the main
// window: no grid, no toolbar, no main-window widgets, no shortcuts (see `boardHidden` below).
// A top-bar menu row's content (owner 11-14): gold glyph · label · ✓ (active) or › (submenu).
// The glyphs are decorative (aria-hidden), so each button's accessible name is its label.
function TbItem({ icon, label, hint = null, on = false, sub = false }) {
  return (
    <>
      <span className={styles.tbGlyph} aria-hidden="true">{icon && <UIcon name={icon} size={15} gold={false} />}</span>
      <span className={styles.tbLbl}>{label}{hint && <span className={styles.tbHint}>{hint}</span>}</span>
      {on && <span className={styles.tbCheck} aria-hidden="true"><UIcon name="check" size={13} gold={false} /></span>}
      {sub && <span className={styles.tbChev} aria-hidden="true"><UIcon name="chevronRight" size={12} gold={false} /></span>}
    </>
  )
}

export default function ChartsWorkspace({ hidden = false, routeHidden = false, routeLayer = false, disposeRef = null }) {
  const generation = useSyncExternalStore(onPrefsUserChange, prefsGeneration, prefsGeneration)
  // Lane Y5 / X9: the hardware-keyboard detector (lib/hardwareKeyboard.js), so an iPad with a keyboard gets the key
  // hints the touch tier hides. A DYNAMIC import on purpose: a static one makes it a shared chunk whose name lands in
  // the entry chunk's preload lists, and first-open bytes are a budget.
  useEffect(() => { import('../../lib/hardwareKeyboard').then((m) => m.installHardwareKeyboardDetect()).catch(() => {}) }, [])
  return <ChartsWorkspaceBoard key={generation} boardHidden={hidden === true} routeHidden={routeHidden === true} routeLayer={routeLayer === true} disposeRef={disposeRef} />
}

// ⛔ Kept out of the hook call's default so the empty list is one stable identity.
const NO_MAIN_BOARD_WIDGETS = []
const BOARD_HIDDEN_STYLE = { display: 'none' }
// Board chrome the workspace screenshot leaves out (resize handles, the resize placeholder): CSS-module
// names, handed to the lazy capture so it imports no stylesheet.
const SHOT_EXCLUDE_CLASSES = [styles.rzHandle, styles.rzPlaceholder]
// The save dot's tooltip (owner 11-16: the resting words left the row; the dot says them on hover).
const SAVE_STATE_TIPS = {
  auto: 'Saves automatically',
  saved: 'Saved',
  saving: 'Saving…',
  dirty: 'Unsaved changes — this layout doesn’t save automatically',
  failed: 'Couldn’t save the latest changes. Click retry.',
}

/** X1: reports the router's location key while the board is shown, so a link followed WHILE ALREADY ON /charts (a bell
 *  row, a push tap) is read too — the deep-link door otherwise reads once per show. Rendered only inside a router and
 *  only while shown (never re-renders a board that is away). */
function LocationKeyReporter({ onKey }) {
  const { key } = useLocation()
  useEffect(() => { onKey(key) }, [key, onKey])
  return null
}

function ChartsWorkspaceBoard({ boardHidden = false, routeHidden = false, routeLayer = false, disposeRef = null }) {
  // ⚡ (2026-11-30) THE LAYER ROUTE KEEP (ChartsDeskHost): hidden behind another page, this workspace stays mounted and
  // connected; `awayLive` is true while it is so hidden, and everything of its own that would run (a measure, the pre-mount,
  // the snapshot, the agent, a key handler, the desk's owner lock) stands down on it. Its board's handle is set 'hidden'
  // (the layout effect by `setRouteHidden`), which pauses every feed, poll, loop and shortcut of the board itself.
  const awayLive = routeLayer && routeHidden
  const isPhonePortrait = useMediaQuery('(max-width: 640px)')
  // A rotated phone (coarse pointer, short landscape viewport) also gets the
  // chart-first shell — TradingView's rotate-to-fullscreen. Without this the
  // 700–930px landscape width fell into the desktop RGL branch, which is
  // unusable on a phone. The shell + the fixed bars go immersive via CSS
  // scoped to html[data-mobile-chart-shell] (see MobileCharts.module.css).
  const isPhoneLandscape = useMediaQuery('(pointer: coarse) and (orientation: landscape) and (max-height: 500px)')
  // iPad-class: a COARSE-pointer tablet viewport gets the chart-first shell in
  // its two-pane tablet mode (chart + docked companion panel) — the RGL grid's
  // drag/resize is mouse-only and unusable on touch. A narrow DESKTOP window
  // (fine pointer) at these widths keeps the RGL workspace unchanged. The
  // phone branches above win first, so a rotated phone stays immersive.
  const isTabletTouch = useMediaQuery('(pointer: coarse) and (min-width: 641px) and (max-width: 1024px) and (min-height: 501px)')
  // ⚠️ ONE media query (comma list = OR inside a single MediaQueryList), NOT
  // `isPhonePortrait || isPhoneLandscape || isTabletTouch`: those are three
  // separate MQLs whose change events fire one at a time during a rotation, so
  // React saw an intermediate render where ALL were false — the desktop branch
  // mounted for a frame and REMOUNTED the shell, wiping every bit of its state
  // (open sheet, open widget page, pending opens). Discovery journey
  // `rotate-midsheet` caught the sheet vanishing; one MQL cannot have a gap.
  const isMobileViewport = useMediaQuery(
    '(max-width: 640px), '
    + '(pointer: coarse) and (orientation: landscape) and (max-height: 500px), '
    + '(pointer: coarse) and (min-width: 641px) and (max-width: 1024px) and (min-height: 501px)',
  )
  // Hidden behind another page the phone shell must not mount (it would paint over that page and
  // set html[data-mobile-chart-shell]); the pop-outs keep running from the desktop branch below.
  const isMobile = isMobileViewport && !boardHidden
  const shellTablet = isTabletTouch && !isPhonePortrait && !isPhoneLandscape
  // ⭐ (2026-11-29, REPEAT-VISIT INSTANT OPEN, step 1: lib/boardSnapshot.js) THE BOARD THIS DEVICE LAST SAW STORED, for
  // the member the page holds, armed BEFORE the preferences are read: while the preferences cache is empty the hook
  // serves it (`provisional`), so this board's first frame (its layout and groups seeds below) and its charts are the
  // member's own board, not an empty grid. Read once per board (the board is keyed by the member's generation).
  const [bootSnapshot] = useState(() => { try { return armBoardSnapshot() } catch { return null } })
  const prefsApi = usePreferences()
  const { prefs, loading: prefsLoadingRaw, readFailed: prefsReadFailed, provisional: prefsProvisional = false } = prefsApi
  // (the hook's own writers, under names that are not a writer's: every write is still made, and counted by the
  // persistence census, at a `setPref(...)` / `setPrefMerged(...)` call below, through the provisional refusal)
  const hookPrefWriter = prefsApi.setPref
  const hookMergeWriter = prefsApi.setPrefMerged
  // ⛔ A BOARD SEEDED FROM THE DEVICE'S COPY IS PROVISIONAL UNTIL THE SERVER'S ANSWER IS ADOPTED (the layout effect
  // below): every gate that waits for the preferences (`prefsLoading`: the auto-save, the deep link, ?ensure=, the
  // default resolve, the look fold) keeps waiting, and the writers refuse (`setPref` below). Nothing is ever written
  // from it. `seed`: what the first frame showed, for the adopt-or-replace decision.
  const [snapshotSeed] = useState(() => (prefsProvisional && parseLayout(prefs?.charts_workspace_layout)
    ? { rev: bootSnapshot?.rev ?? null, layout: prefs.charts_workspace_layout, groups: prefs.charts_workspace_groups ?? null, settled: false, adopted: false }
    : null))
  const [boardProvisional, setBoardProvisional] = useState(() => !!snapshotSeed)
  const boardProvisionalRef = useRef(boardProvisional)
  boardProvisionalRef.current = boardProvisional
  const prefsLoading = prefsLoadingRaw || boardProvisional
  // the record has done its job once the board is the server's (or was never seeded from it)
  useEffect(() => { if (!boardProvisional) disarmBoardSnapshot() }, [boardProvisional])
  // Every company's earnings into memory, after the first chart has drawn. Started here and not in the
  // app shell: every page pays for what the shell loads, and the earnings tables live on this one.
  useEffect(() => { initEarningsPack() }, [])
  const setPrefRaw = useCallback((key, value, ...rest) => (refusesWhileProvisional(boardProvisionalRef.current, key)
    ? Promise.resolve(false) : hookPrefWriter(key, value, ...rest)), [hookPrefWriter])
  const setPrefMerged = useMemo(() => (typeof hookMergeWriter === 'function'
    ? (key, updater, ...rest) => (refusesWhileProvisional(boardProvisionalRef.current, key)
      ? Promise.resolve(false) : hookMergeWriter(key, updater, ...rest))
    : hookMergeWriter), [hookMergeWriter])
  // ⛔ (2026-11-29, NO7 on #3309) THE BOARDS THIS PAGE WROTE ITSELF (the stored strings, the last few): the "preferences
  // arrived after the first render" adoption below must never take one of them for a load. It did: a first visit's
  // default board was auto-saved, the adoption read that OWN write as a late stored board and re-read the origin from
  // the pointer AS IT WAS THEN (a stale one: MAIN -> TWO), and the next save wrote the default board into TWO's row.
  // ⛔ Not "after a default, adopt nothing": a FAILED first read looks like "nothing stored" too, and the member's real
  // board arriving on a later read must still be adopted.
  const ownBoardWritesRef = useRef([])
  const setPref = useCallback((key, value, ...rest) => {
    if (key === 'charts_workspace_layout' && typeof value === 'string') {
      const own = ownBoardWritesRef.current
      own.push(value)
      if (own.length > 8) own.shift()
    }
    return setPrefRaw(key, value, ...rest)
  }, [setPrefRaw])
  // Read at WRITE time by the Watchlist-columns fold below (it runs from the autosave, 500 ms
  // after the render that scheduled it), so it must be the latest prefs, not a closure's.
  const prefsRef = useRef(prefs)
  prefsRef.current = prefs
  // Cross-device sync for chart Tracings (overlay drawing sheets). Self-contained;
  // newer-wins against the server via the preferences store. Renders nothing.
  useTracingsSync()
  // Current app theme, read live by handleAddWidget to STAMP a new widget with the
  // theme it was placed under (persists in opts so a theme-following widget keeps its
  // placement color across reloads; only NEW widgets pick up the current theme).
  const themeRef = useRef(prefs?.theme)
  themeRef.current = prefs?.theme

  // "Merge widgets": lock the board in place (no move / resize / delete / color
  // edits), drop every widget border + header bar, and tighten the inter-widget gap
  // to a thin 1px seam so the widgets blend together TC2000-style. Persisted so the
  // merged view survives reloads until the user unmerges.
  const merged = parsePref(prefs?.charts_merged, false) === true
  // Merged: zero gap so adjacent widget borders TOUCH into one continuous thin grey
  // line (no dark seam showing between them).
  // Board density (Chart settings → Widgets, via WidgetLookContext): how much room widget chrome takes. Its gutter is the grid's
  // margin AND the row-height math's gap (one number, `gapFor`), so the viewport-lock fit stays exact.
  const density = useMemo(() => resolveDensity(prefs?.charts_density), [prefs?.charts_density])
  const densityDom = useMemo(() => densityAttrs(density), [density])
  // A merge, never a whole write: a preset sends every setting, a single pick sends only its own.
  const setDensity = useCallback((change) => { if (typeof setPrefMerged === 'function') setPrefMerged('charts_density', mergeDensity(change)) }, [setPrefMerged])
  const gridGap = gapFor(density, merged)
  // Your looks: the member's own named mixes, kept in the same preference (boardDensity savedLooksOf).
  const savedLooks = useMemo(() => savedLooksOf(prefs?.charts_density), [prefs?.charts_density])
  const looksWriter = useCallback((updater) => { if (typeof setPrefMerged === 'function') setPrefMerged('charts_density', updater) }, [setPrefMerged])
  // The UCT theme last put on every widget (Board → Colors), so the dropdown can name it.
  const boardTheme = useMemo(() => boardThemeOf(prefs?.charts_density), [prefs?.charts_density])
  const widgetLook = useMemo(() => ({
    density, setDensity, savedLooks, boardTheme,
    setBoardTheme: (t) => looksWriter(setBoardTheme(t)),
    saveLook: (name) => looksWriter(saveLook(name, density)),
    deleteLook: (id) => looksWriter(deleteLook(id)),
  }), [density, setDensity, savedLooks, boardTheme, looksWriter])
  // Widget Settings window (spike): null = closed; 'looks' | a board group id | 'w:<widget id>'.
  const [wsPage, setWsPage] = useState(null)
  useIdleWhen(!isMobile && !awayLive, headStartWidgetSettings, { afterMs: SETTLED_MS })   // (the phone shell has no such window)
  // ⭐ THE PAGE IS SET ONCE THE WINDOW CAN BE DRAWN. Its code here (every press but one in the page's first seconds): in the press. Else the press
  // fetches it, the button it came from reads as held down at once, and the window opens when the code lands. A widget reads as docked from the
  // page (widgetDock), so set any sooner its panel would open beside it and then jump into the window. Of two presses the last one's page opens
  // (one fetch, answered in the order they were made).
  const openWidgetSettings = useCallback((page) => {
    if (WidgetSettingsWindow) { setWsPage(page); return }
    const button = window.event?.target?.closest?.('button') || null
    const held = (on) => { button?.toggleAttribute('data-opening', on); if (on) button?.setAttribute('aria-busy', 'true'); else button?.removeAttribute('aria-busy') }
    held(true)
    // (the window is drawn over the whole page: never when the member has gone on to another one, with this board kept behind it)
    loadWidgetSettings().then(() => { if (!routeHiddenRef.current) setWsPage(page) }, () => {
      workspaceNoticeRef.current?.(offlineNow()
        ? 'You are offline, so Widget settings could not load. Your board is as you left it. Press it again once you are back online.'
        : 'Widget settings could not load. Press it again. If it still does not open, a newer version of the site may be out: reload the page when it suits you.')
    }).finally(() => held(false))
  }, [])
  const [wsSlotEl, setWsSlotEl] = useState(null)
  // The docked panel's own reset, handed over (useDockedPanel) so the window's ONE Reset row can run it.
  const wsPanelResetRef = useRef(null)
  const setWsPanelReset = useCallback((fn) => { wsPanelResetRef.current = fn }, [])
  const widgetDock = useMemo(() => ({
    open: (id) => openWidgetSettings(id ? `w:${id}` : 'looks'),
    dockedId: wsPage?.startsWith('w:') ? wsPage.slice(2).split('~')[0] : null,   // a tab's page docks its slot
    slotEl: wsSlotEl,
    setPanelReset: setWsPanelReset,
  }), [wsPage, wsSlotEl, setWsPanelReset, openWidgetSettings])
  const toggleMerged = useCallback(() => setPref('charts_merged', JSON.stringify(!merged)), [merged, setPref])
  // Maximize a chart widget (owner 2026-12-21): it fills the whole board, the others stay mounted but hidden, and the
  // same button puts the board back — Multi Chart's cell maximize, on the workspace. One per board, not saved.
  const [maxWidgetId, setMaxWidgetId] = useState(null)
  const maxFnsRef = useRef(new Map())
  const maximizeFor = useCallback((id) => {
    let fn = maxFnsRef.current.get(id)
    if (!fn) { fn = () => setMaxWidgetId(cur => (cur === id ? null : id)); maxFnsRef.current.set(id, fn) }
    return fn
  }, [])

  // Smart-placement suggest-then-confirm. The ghost preview shows ONLY when placing a
  // widget requires resizing/moving an existing one (plan.mutations non-empty); when it
  // fits in empty space it's placed immediately with no confirm step.
  // The pending add awaiting confirmation: { type, seedOpts, newId, place, mutations }.
  const [pendingAdd, setPendingAdd] = useState(null)
  const pendingAddRef = useRef(null)
  pendingAddRef.current = pendingAdd
  // TERM-001: the sentence the last refused add produced (board at MAX_BOARD_WIDGETS), or null.
  const [boardRefusal, setBoardRefusal] = useState(null)

  // Viewport-locked sizing: measure the workspace body and divide its height
  // by FIXED_ROWS so the grid always fills the visible area exactly. The page
  // itself never scrolls — widget max size = visible chart area.
  const bodyRef = useRef(null)
  const [rowHeight, setRowHeight] = useState(34)
  // Grid content width (px) — needed to convert a merged-mode seam-drag from
  // pixels to whole grid columns. Merged has no body padding, so the grid inner
  // width IS the body width; unmerged we still track it (harmless, unused there).
  const [gridWidth, setGridWidth] = useState(0)

  // The viewport-lock row-height math, extracted so a popped-out board can run
  // it against ITS OWN window. Sharing the main tab's rowHeight would size a
  // board on a second monitor to the main window's height — the 20 rows would
  // either overflow it or leave dead space.
  // The formula lives in ./rowHeight.js so the popped board runs the identical math
  // and so the "grid always fits inside the measured body" invariant is testable.
  const computeRowHeight = useCallback(
    (clientHeight) => rowHeightFor(clientHeight, merged, gridGap),
    [merged, gridGap],
  )

  // ⭐ (2026-11-29, zero shifts) a LAYOUT effect: the row height is the measured one at the board's first paint (as an
  // effect, the board painted at 34 px rows and every widget then moved and grew vertically: rig 46308953737)
  // ⭐ (owner 2026-12-27) The board's layer (`.boardSlotPinned`) covers the body edge to edge with NO padding, so the
  // rows fill the body's whole height. Subtracting the body's 6px padding here left 12px of dead space under the bottom
  // row (above the taskbar) while the top sat tight: the bottom margin must equal the top one (just the gutter).
  useLayoutEffect(() => {
    const el = bodyRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const measure = () => {
      setRowHeight(rowHeightFor(el.clientHeight, merged, gridGap, 0))
      setGridWidth(el.clientWidth)
    }
    if (awayLive) return
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
    // boardHidden: the body is not rendered while hidden, so returning has to measure it again.
    // (2026-11-30) kept behind another page (the layer route keep): not observed; the return measures again
  }, [gridGap, merged, boardHidden, awayLive])

  // While hidden, keys typed on the page in the main window are not the desk's (deskKeyGate.js).
  // (2026-11-30) so are keys typed on another page while the layer route keep holds this workspace behind it
  useEffect(() => {
    if (!boardHidden && !awayLive) return undefined
    markDeskHidden(true)
    return () => markDeskHidden(false)
  }, [boardHidden, awayLive])

  // Layout state — seed from prefs or default.
  const [layout, setLayout] = useState(() => parseLayout(prefs?.charts_workspace_layout) || DEFAULT_LAYOUT)
  const layoutRef = useRef(layout)
  layoutRef.current = layout
  // the layout this render shows: `layoutRef` can be AHEAD of it (a timeframe press written and not yet rendered)
  const renderedLayoutRef = useRef(layout)
  renderedLayoutRef.current = layout
  // ⚡ (2026-11-26, the board switch; owner: "jumpy") A LAYOUT SWITCH NEVER ANIMATES THE WIDGETS. react-grid-layout's item
  // transition (`all 200ms`) belongs to drag and resize gestures. A switch to a layout that keeps a widget's id (a layout
  // saved from another keeps them) kept its grid item and ANIMATED the new size and place over 200 ms: the chart resized
  // and its header re-fitted at every step (bench: 463 -> 529 -> 670 -> 846 -> 1124 -> ... -> 1400 px over ~230 ms).
  // `switchLayout` marks the grid `charts-switching` (transition none, ChartsWorkspace.module.css, as `.charts-resizing`
  // does during a resize) BEFORE the commit that shows the new board, and clears it once the next frame has drawn, so a
  // later drag or resize animates exactly as before. Every whole-board replacement goes through it.
  // ⛔ ON THE GRID'S DOM NODE, NOT IN STATE: a state flag would re-render the whole board once more two frames after every
  // switch just to drop a class. React leaves the node's class alone while the grid's className prop is unchanged.
  // ⛔ THE TWO FRAMES COUNT FROM THE COMMIT, NOT THE CALL (review of #2860): a switch made after an await or from an
  // effect (the first prefs load, the default resolve, a version restore, a revert) commits in a later task, and frames
  // counted from the call could be spent on the OLD board. The call marks the node; the layout effect of the commit that
  // shows the new board arms the two frames (boardSwitchMark.js).
  const switchMarkRef = useRef(null)
  if (!switchMarkRef.current) switchMarkRef.current = createBoardSwitchMark()
  // (review of #2911, F2) a layer switch to a board that is NOT kept: its fresh grid is marked in the commit that shows it
  const markShownGridRef = useRef(false)
  // ⭐ BOARD KEEP-ALIVE (2026-11-27, flag off by default; boardKeepAlive.js). The board a member's switch leaves stays
  // mounted, hidden (<Activity mode="hidden">, every effect of it disconnected), and a switch back to the very same
  // layout SHOWS it. Each board is a SLOT (its React key, stable across the prefs load and every non-member switch) with
  // ONE visibility handle its charts read (boardVisibility.js); the handle's state is written HERE, before the commit
  // that hides, shows or disposes the board. `key` is the board's dock id: what a switch back is matched on.
  // '2' is the LAYER mode (boardKeepAlive.js): the kept board stays laid out under the board in front, its effects alive
  // and its work paused through its handle; each slot also reads the groups' symbols and SWR through its own view.
  const keepAliveMode = useMemo(() => boardKeepAliveMode(), [])
  const keepAliveOn = keepAliveMode !== 'off'
  const layerMode = keepAliveMode === 'layer'
  const keepAliveOnRef = useRef(keepAliveOn)
  // ⭐ (2026-11-28, Lane G) how many boards are kept behind the one in front: K by device memory in the layer mode
  // (boardKeepAlive.js keptBoardLimit), one in the <Activity> mode. Read once per workspace.
  const keepLimit = useMemo(() => (keepAliveMode === 'layer' ? keptBoardLimit() : 1), [keepAliveMode])
  const keepLimitRef = useRef(keepLimit)
  keepLimitRef.current = keepLimit
  // (review of #3055, F1) boards the pre-mount leaves alone until the member moves: let go for their age or a hidden page
  const premountBlockedRef = useRef(new Set())
  // the layer flip: the workspace's grid handlers as of its last render (a slot's gate calls them)
  const mainGridHandlersRef = useRef(null)
  // what a layer hide resets that lives further down this component (set there: the active chart / watchlist refs)
  const onLayerHideRef = useRef(null)
  const tfPressQueueRef = useRef(null)   // tfPressQueue.js, made below (it needs scheduleSave)
  // ⛔ (review of #3669, N1) only a chart that is IN this board's layout: the queue patches this layout by chart id, so
  // a press from anywhere else (a popped-out board owns its own widgets) is refused and written by its own host
  const pressChartTf = useCallback((chartId, key, base, tf) => {
    const id = String(chartId)
    const onBoard = !!layoutRef.current?.widgets?.some((w) => { const wid = String(w?.id); return wid === id || id.startsWith(`${wid}:`) })
    return onBoard ? (tfPressQueueRef.current?.press(chartId, key, base, tf) ?? false) : false
  }, [])
  // ⛔ (review of #3669, N2) BEFORE the board is saved, swapped or split: a press still waiting is written into the
  // layout AND rendered, synchronously, so everything after reads the board exactly as a press that wrote at once left
  // it (the named save of the leaving layout, its dirty check, a pop-out's widget list). It schedules NO save of its
  // own: the caller is about to save or replace the board, and a timer armed here would write the board being left
  // over the one arriving.
  // ⛔ (third review, R1) ...and a press already written after its frame whose render has NOT committed yet (the write
  // runs in a timer; a click can land before React renders it): the same synchronous render, and the save its updater
  // then arms is dropped here, as the caller owns the save. ANY save timer is dropped: it is the leaving board's (React
  // usually runs a press's updater at once, so its timer is armed before the member's next click), and every caller
  // saves, replaces or re-arms the board itself.
  // (flushSync does not throw where React cannot render at once, an effect or a render: it logs and the render follows;
  // `layoutRef` holds the press either way. No catch: a render error is not this function's to swallow.)
  const settleTfPresses = useCallback(() => {
    const q = tfPressQueueRef.current
    const unrendered = layoutRef.current !== renderedLayoutRef.current
    if (!q?.pending() && !unrendered) return false
    let wrote = false
    flushSync(() => { wrote = q.flush({ now: true }) })
    if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null }
    return wrote || unrendered
  }, [])
  const boardSlotSeqRef = useRef(0)
  const currentBoardRef = useRef(null)   // { slot, key, vis } of the board in front
  // (Lane G) a LAYER board's handle is CURRENT: kept, its base bars stay forwarded and its opted-in feeds are caught up
  // in idle time (boardVisibility.js keptCurrentNow), so a show has (almost) nothing left to catch up
  if (!currentBoardRef.current) currentBoardRef.current = { slot: 0, key: null, vis: createBoardVisibility({ layer: layerMode, current: layerMode, kept: layerMode }) }
  // ⭐ (2026-11-30, page switches) THE ROUTE KEEP (ChartsDeskHost): the whole workspace hidden behind another page, in an
  // <Activity>. The board in front's handle must say 'hidden' BEFORE the commit that hides it (its charts' cleanups read it
  // to keep their instances): an <Activity> hide tears the subtree's effects down before it renders it with new props, so
  // the HOST writes it, in its own render, through `setRouteHidden` (registered below, on `disposeRef`). Directly: no
  // effect of the board is connected to tell. 'visible' again before the commit that shows it. The kept boards' handles
  // already say hidden.
  const routeHiddenRef = useRef(false)
  // ⚡ (2026-11-30, integration A/B 46487616057: a ~275 ms task at the return) THE RETURN RECONNECTS ONLY THE BOARD IN
  // FRONT. The route keep's <Activity> reveal reconnects every effect under it, the kept (pre-mounted) layer boards' too.
  // A route hide marks the kept boards' slots DEFERRED: each sits in its own <Activity>, hidden while deferred, so the
  // return reconnects the board in front alone; the deferred ones are revealed one per idle task after it (and at once
  // when one is brought to the front). Outside a route keep the inner <Activity> is 'visible' and changes nothing.
  const deferredSlotsRef = useRef(null)   // Set of kept board slots still waiting for their reveal
  const [, setDeferTick] = useState(0)
  const setRouteHidden = (h) => {
    routeHiddenRef.current = !!h
    // the LAYER route keep: nothing is torn down, so nothing must be written before the commit; the handle is SET (its
    // listeners told: feeds muted, loops parked) in the commit that hides or shows the workspace (the layout effect below)
    if (routeLayer) return
    if (h && layerMode) {
      const front = currentBoardRef.current?.slot
      deferredSlotsRef.current = new Set(keptBoardsRef.current.map((k) => k.slot).filter((sl) => sl !== front))
    }
    const v = currentBoardRef.current?.vis
    if (keepAliveOn && v && v.ownState !== 'disposed') v.state = h ? 'hidden' : 'visible'
  }
  // { slot, key, vis, layout, hiddenAt } of each hidden board, the most recently shown first (an LRU of keepLimit)
  const [keptBoards, setKeptBoards] = useState(NO_KEPT_BOARDS)
  const keptBoardsRef = useRef(NO_KEPT_BOARDS)
  keptBoardsRef.current = keptBoards
  if (routeHidden !== routeHiddenRef.current) setRouteHidden(routeHidden)
  // every kept board goes: its handle disposed (its charts' teardowns run), then the unmount
  const dropKeptBoards = useCallback((which = () => true) => {
    const all = keptBoardsRef.current
    const going = all.filter(which)
    if (!going.length) return
    for (const k of going) k.vis.dispose()
    const left = all.filter((k) => !going.includes(k))
    keptBoardsRef.current = left.length ? left : NO_KEPT_BOARDS
    setKeptBoards(keptBoardsRef.current)
  }, [])
  // `user`: a member's switch to the board `key` names (a dock tab, Open Layout, the UCT Default, a failed switch put
  // back). Every other switch (the prefs load, a version restore, the agent) replaces the board in front, in its slot.
  // (review of #2926, F-D) every board replacement, counted: a Save As that awaited the server adopts the copy it made
  // only when the board it saved is still the one on screen
  const boardSwitchSeqRef = useRef(0)
  // `fresh` (review of #3117): an explicit open of a PREBUILT layout (menu, reset) shows it pristine: no kept board of it is
  // reused; the kept one is disposed and the board mounts fresh
  // (2026-11-28) the dock's templates as of the last render, and the board the page LOADED with as its tab opened it AS OF
  // THE LOAD: { key, openedAs } once its template is first known, false once settled without one (below)
  const templatesRef = useRef([])
  const loadedOpenedRef = useRef(null)
  const switchLayout = useCallback((next, { user = false, key, fresh = false } = {}) => {
    // ⛔ (review of #3669, F2 + F3) a timeframe press whose layout write is still to come belongs to the layout being
    // LEFT: written now, synchronously, so the leaving board keeps it (and its save carries it) and no late write by
    // chart id can land in the layout coming in
    tfPressQueueRef.current?.flush({ now: true })
    boardSwitchSeqRef.current += 1
    const body = bodyRef.current
    const grid = body?.querySelector?.('[data-board-current] .react-grid-layout') || body?.querySelector?.('.react-grid-layout')
    let shown = next
    let layerSwitch = false
    if (user) premountBlockedRef.current.clear()   // (review of #3055, F1) the member moved: pre-mount may look again
    if (keepAliveOnRef.current && user && key != null) {
      const cur = currentBoardRef.current
      const prevKey = cur.key ?? dockActiveIdRef.current
      if (prevKey != null && String(prevKey) !== String(key)) {
        const all = keptBoardsRef.current
        const kept = fresh ? null : keptBoardFor(all, key, next)
        const reuse = !!kept
        // a slot's record carries what is its for life (the handle; in the layer mode its views, made at its first render)
        const leaving = { ...cur, key: prevKey, layout: layoutRef.current }
        // ⭐ (2026-11-28, A/B 46199740407: the FIRST return to the board the page loaded with was still a fresh mount, 231-329
        // ms) the board the page loads with comes from the stored board, never from a switch, so it has no `openedAs`: it is
        // the board of its dock tab as that tab's layout stood WHEN THE PAGE LOADED. ⛔ (review of #3128) never the template
        // as of the leave: a save on another device adopted meanwhile would name the OLD board as opened from the NEW layout,
        // and the return would show the stale board
        const loaded = loadedOpenedRef.current
        if (leaving.openedAs == null && loaded && loaded.key === String(prevKey)) leaving.openedAs = loaded.openedAs
        if (loadedOpenedRef.current == null) loadedOpenedRef.current = false   // the loaded board is left: settled
        layerSwitch = !!leaving.vis.layer
        leaving.vis.set('hidden')
        leaving.hiddenAt = Date.now()
        if (leaving.vis.layer) onLayerHideRef.current?.()
        if (reuse) {
          kept.vis.set('visible')
          // M3: a kept layer board hidden long enough revalidates its SWR reads after the show's first paint
          if (kept.vis.layer && kept.swrHooks && Date.now() - (kept.hiddenAt || 0) >= SLOT_REVALIDATE_AFTER_MS) {
            const { swrHooks, swrFetchedAt } = kept
            afterFirstPaint(() => { revalidateSlotReads(swrHooks, swrFetchedAt) })
          }
          const { layout: shownLayout, ...slotRec } = kept   // its grid element, gate and views come with it
          currentBoardRef.current = { ...slotRec, key, openedAs: serializeLayout(next) }
          shown = shownLayout
          if (kept.vis.layer) setSlotWidgetAttrs(bodyRef.current?.querySelector?.(`[data-board-slot="${kept.slot}"]`), true)
        } else {
          // a kept board of this key that is not reused (its layout was saved elsewhere meanwhile) goes too
          const stale = all.find((k) => String(k.key) === String(key)) || null
          if (stale) stale.vis.dispose()   // its charts' teardowns run (a hidden board runs no cleanup when deleted)
          markShownGridRef.current = !!leaving.vis.layer
          currentBoardRef.current = { slot: ++boardSlotSeqRef.current, key, openedAs: serializeLayout(next), vis: createBoardVisibility({ layer: cur.vis.layer, current: cur.vis.layer, kept: cur.vis.layer }) }
        }
        // the LRU: the board just left first; the shown (or replaced) one out; past keepLimit the least recently shown go
        const shownKey = String(key)
        const rest = all.filter((k) => String(k.key) !== shownKey)
        const list = [leaving, ...rest]
        for (const old of list.splice(Math.max(1, keepLimitRef.current))) old.vis.dispose()
        keptBoardsRef.current = list
        setKeptBoards(list)
      } else {
        cur.key = key
        cur.openedAs = serializeLayout(next)
      }
    }
    // the switch mark is for a grid that stays and takes the new layout (the remount path); a layer keep-alive switch
    // shows a kept grid as it was or mounts a fresh one, and the grid it would mark is the one now hidden
    if (grid && shown !== layoutRef.current && !layerSwitch) switchMarkRef.current.mark(grid)
    setLayout(shown)
  }, [])
  useLayoutEffect(() => {
    if (markShownGridRef.current) {
      markShownGridRef.current = false
      const grid = bodyRef.current?.querySelector?.('[data-board-current] .react-grid-layout')
      if (grid) switchMarkRef.current.mark(grid)
    }
    switchMarkRef.current.committed()
  }, [layout])

  // TERM-001 — THE ONE GROWTH GATE. Every path that puts a NEW widget on the board (the
  // WIDGETS menu, the float-on-create submenu, ?ensure= seeding, a confirmed ghost) asks this
  // first. A board at or over MAX_BOARD_WIDGETS is refused with the bound's own sentence and is
  // otherwise left exactly as it is: nothing here removes, truncates or re-saves a widget.
  // The server applies the same rule at save time (api/services/board_bound.py).
  const refuseIfBoardFull = useCallback(() => {
    const count = boardWidgetCount(layoutRef.current) ?? 0
    if (boardCanGrow(count)) return false
    setBoardRefusal(boardRefusalSentence(count + 1))
    return true
  }, [])
  const boardCount = boardWidgetCount(layout) ?? 0
  const boardHasRoom = boardCanGrow(boardCount)
  const boardOverBound = boardOverBoundSentence(boardCount)
  // A refusal describes a full board; once a widget is closed it is no longer true.
  useEffect(() => { if (boardHasRoom) setBoardRefusal(null) }, [boardHasRoom, boardCount])

  // ⛔ (2026-11-27, the live sweep's S3b) THE LAYOUT THE BOARD ON SCREEN WAS OPENED FROM, as THIS tab set it, and the
  // only layout the named save may write the board into. A board taken from the stored preferences (the first load, a
  // version restore, a re-read after a conflict) takes the pointer of THE SAME preferences (review of #2926, F-C);
  // `undefined` only before the board is seeded.
  // Measured on production: a preferences read that began before a dock switch answered after it and put the OLD
  // `charts_active_template` back into the cache, under the NEW board. The auto-save 400 ms later wrote the new board
  // into the old layout's row by name (flip-tab-B's row took flip-tab-A's three widgets), and every later switch
  // between the two opened the same board. The pointer in the cache can be stale; the board's own origin cannot.
  const boardOriginRef = useRef(undefined)
  // If prefs arrive AFTER initial render (async fetch), pick them up.
  const loadedFromPrefsRef = useRef(false)
  // (2026-11-28, review of #3128) the board as the page ADOPTED it from the stored board, before any edit on screen
  const loadedLayoutRef = useRef(null)
  // (review of #3128) the adoption as a render input: the record below may first run before prefs land (the library
  // answered first), and nothing else it reads need change when they do
  const [loadedBoardSeq, setLoadedBoardSeq] = useState(0)
  // (review-6522 R3-3) this board seeds its layout, origin and linked symbols ONCE and holds its own copy: it says so to
  // the preferences hook, so a refresh that does not re-seed it (UCT Agent's digest, the journal layout editor while
  // this board is kept alive) leaves their base as this screen was built from it (usePreferences `_seedHolders`)
  // Every RE-seed from a re-read says so too, with exactly the values it drew (review-6531 F1): only those keys take the
  // re-read's answer as their base; a key the re-seed did not draw (the refused apply's linked symbols) keeps its own.
  // (review-6531 R2-1) `isAlive`: the board's root element is still in the document. An <Activity> hide keeps it there
  // (hidden, state kept); a real unmount — shown or hidden, a route-keep drop, a sign-out, a member change — removes it,
  // so a hold this board left behind can never freeze a base (usePreferences drops a holder that is not alive).
  const seedHolderRef = useRef(null)
  if (seedHolderRef.current === null) {
    const h = { node: null, connected: false }
    h.isAlive = () => h.node == null || h.node.isConnected !== false
    seedHolderRef.current = h
  }
  const noteBoardNode = useCallback((n) => { if (n) seedHolderRef.current.node = n }, [])
  const seedBoard = useCallback((values) => { noteBoardSeeded(seedHolderRef.current, values) }, [])
  // Held for as long as this board lives, and only then released. HIDE OR UNMOUNT is told by the LIFECYCLE, not by a
  // flag (review-6531 F2, R2-1): this cleanup runs for an <Activity> hide, StrictMode's simulated unmount and a real
  // unmount alike, but only a real unmount has removed the board's root element from the document by the time passive
  // cleanups run, and only it never connects the effect again. The check waits one task, so the unmount flush of an
  // unsaved board (a later cleanup) is already queued and names the old revision; the hold's deferred answer then waits
  // for that write (`settleUnheld`). A board that renders no root element (the phone layout) falls back to the route
  // keep's word. A board dropped or unmounted WHILE hidden runs no cleanup at all (its hide ran it): the route keep's
  // `dispose` below releases it, and `isAlive` covers any other path. (So a living board is never released, and needs
  // no re-hold when its effects reconnect.)
  useEffect(() => {
    const h = seedHolderRef.current
    h.connected = true
    return () => {
      h.connected = false
      const hiddenNow = routeHiddenRef.current
      setTimeout(() => {
        if (h.connected) return                                  // reconnected: a StrictMode cycle, an <Activity> reveal
        if (h.node == null ? !hiddenNow : !h.isAlive()) releaseBoardSeeds(h)
      }, 0)
    }
  }, [])
  useEffect(() => {
    if (loadedFromPrefsRef.current) return
    // ⛔ (board snapshot) the device's copy standing in for the preferences is never a load: only the server's answer is
    if (prefsProvisional) return
    // this page's own write coming back is not a load (above): the board on screen and its origin stand
    if (typeof prefs?.charts_workspace_layout === 'string' && ownBoardWritesRef.current.includes(prefs.charts_workspace_layout)) {
      loadedFromPrefsRef.current = true
      seedBoard({ charts_workspace_layout: prefs?.charts_workspace_layout, charts_active_template: prefs?.charts_active_template })
      return
    }
    const parsed = parseLayout(prefs?.charts_workspace_layout)
    // ⭐ (board snapshot) THE FIRST FRAME WAS THE DEVICE'S COPY: adopt it in place, or replace it in ONE switch
    const seed = snapshotSeed
    if (seed && !seed.settled) {
      seed.settled = true
      if (parsed && snapshotSeedMatches(seed, prefs, parsed)) {
        // the same revision and the same board: nothing on screen changes (no switch, no new layout object)
        seed.adopted = true
        if (loadedLayoutRef.current == null) { loadedLayoutRef.current = layoutRef.current; setLoadedBoardSeq((n) => n + 1) }
        boardOriginRef.current = parsePref(prefs?.charts_active_template, null)?.id ?? null
        loadedFromPrefsRef.current = true
        seedBoard({ charts_workspace_layout: prefs?.charts_workspace_layout, charts_active_template: prefs?.charts_active_template })
        setBoardProvisional(false)
        return
      }
      if (!parsed) {
        // the server holds no readable board: the device's copy does not stand; the board is what a page with nothing
        // stored shows (the default resolve below takes it from here, exactly as on a first visit)
        switchLayout(DEFAULT_LAYOUT)
        setBoardProvisional(false)
        return
      }
      // a different revision or board: the server's board, through the normal switch (below), once
    }
    if (parsed) {
      if (loadedLayoutRef.current == null) { loadedLayoutRef.current = parsed; setLoadedBoardSeq((n) => n + 1) }
      boardOriginRef.current = parsePref(prefs?.charts_active_template, null)?.id ?? null
      switchLayout(parsed)
      loadedFromPrefsRef.current = true
      seedBoard({ charts_workspace_layout: prefs?.charts_workspace_layout, charts_active_template: prefs?.charts_active_template })
      if (seed) setBoardProvisional(false)
    }
  }, [prefs?.charts_workspace_layout, prefs?.charts_active_template, switchLayout, prefsProvisional])   // eslint-disable-line react-hooks/exhaustive-deps

  // Hydration gate: don't persist until server prefs have settled, so RGL's
  // on-mount onLayoutChange can't clobber a returning user's saved layout with the
  // default before it loads (the "resets to default" bug).
  // Set only by the handlers a person actually drives (close a widget, close a
  // popped/floating one). It is what tells the auto-save that a board with FEWER
  // widgets is intentional rather than a bad load — see the shrink guard. Declared
  // up here with the other hydration refs because handleRemoveWidget, far above
  // the dock code that reads it, is what sets it.
  const userRemovedRef = useRef(false)

  const hydratedRef = useRef(false)
  useEffect(() => {
    if (!prefsLoading) hydratedRef.current = true
  }, [prefsLoading])

  // ⛔ STATE-2 GUARD: the automatic save never writes over a stored board it
  // could not read. While the stored `charts_workspace_layout` is unreadable the
  // board shows a default (there is nothing else to show), the member is told,
  // and the debounced save + the unmount flush both refuse. The stored value is
  // only replaced by something the member does on purpose: open a layout, New
  // Layout, Save current arrangement, or a version restore. Each of those writes
  // directly and, by making the stored value readable, lifts this guard on the
  // next render. Read through a ref at WRITE time, because the save fires 500 ms
  // after the render that scheduled it. Railed in VersionHistory.workspace.test.jsx.
  const storedLayoutUnreadable = isUnreadableStoredLayout(prefs?.charts_workspace_layout)
  const storedLayoutUnreadableRef = useRef(storedLayoutUnreadable)
  storedLayoutUnreadableRef.current = storedLayoutUnreadable

  // COV-10 remainder: colour groups E-H (CHARTS_EXTRA_GROUPS_ENABLED). Held in a ref for
  // pickWidgetColor so the add-widget callbacks keep their dependency lists.
  const extraGroupsOn = useExtraGroupsEnabled()
  const extraGroupsOnRef = useRef(extraGroupsOn)
  extraGroupsOnRef.current = extraGroupsOn

  // Color-group state — seed from prefs or empty.
  // ⭐ (switch render cuts, 2026-11-20) A STORE, NOT THIS BOARD'S STATE: a symbol switch re-renders the
  // components that read the workspace (`useWorkspace()` subscribes), never this board, its grid or the
  // widget hosts (groupSymsStore.js). `groupSyms` is deliberately not a name in this scope: a reader here
  // takes `groupSymsStore.get()` when it runs.
  const [groupSymsStore] = useState(() => createGroupSymsStore((() => {
    try {
      const raw = prefs?.charts_workspace_groups
      if (raw) {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
        if (parsed && typeof parsed === 'object') {
          return { A: null, B: null, C: null, D: null, ...parsed }
        }
      }
    } catch {}
    return { A: null, B: null, C: null, D: null }
  })()))
  const setGroupSymsState = groupSymsStore.set

  // The linked ticker updates INSTANTLY (state), but persisting it is debounced —
  // otherwise fast arrow-scanning fires a POST /api/auth/preferences per keypress
  // (+ an optimistic SWR mutate that re-renders every prefs consumer). 400ms trailing.
  // ⛔ The pending write carries the member it was made for (`beginPrefsOp`, captured when the
  // timer is scheduled): a ticker change in the last 400 ms before another tab signs in as B is
  // dropped, never written into B's account. Leaving the board flushes it, for that member only.
  const groupsSaveTimerRef = useRef(null)
  const groupsPendingRef = useRef(null)
  const writeGroups = useCallback((pending) => {
    if (!pending || pending.op.stale()) return
    setPref('charts_workspace_groups', JSON.stringify(pending.next))
  }, [setPref])
  // ⭐ (2026-11-14) A SCAN IS SAVED ONCE, WHERE IT STOPS (groupSymSavePace.js). A change that
  // follows another within GROUP_SCAN_GAP_MS is a scan: its save waits GROUP_SCAN_SAVE_MS after
  // the LAST change instead of 400 ms after each. A pick on its own is saved as before. The
  // same symbol announced again for one move (a list and its chart both report it) is not a
  // second change.
  // ⛔ (2026-12-02, review of #3717) A WRITE OF THE LINKED TICKERS DROPS A SAVE OF OLDER ONES THAT HAS NOT STARTED. The
  // pending save is held past inputs now (armQuietSave), and the click that makes a new layout is an input: left armed,
  // it wrote the tickers of the board that was left over the new board's, after the new board's own write. Called by
  // every path that writes `charts_workspace_groups` itself (a board commit whose writes name it, Save layout). A commit
  // that keeps the tickers on screen (opening a layout) leaves it armed: it is still the save of what is on screen.
  // Returns what it dropped (or null): the commit that dropped it hands it to `restoreDroppedGroupsSave` when it fails.
  const dropPendingGroupsSave = useCallback(() => {
    if (groupsSaveTimerRef.current) { clearTimeout(groupsSaveTimerRef.current); groupsSaveTimerRef.current = null }
    const dropped = groupsPendingRef.current
    groupsPendingRef.current = null
    return dropped
  }, [])
  // ⛔ (2026-12-02) A BOARD COMMIT THAT FAILED PUTS THE OLD BOARD BACK, AND THE TICKER SAVE IT DROPPED WITH IT. The drop
  // above is right while the new board's write stands; when that write fails the board that was left is on screen
  // again and the dropped save was the only write of the member's last pick on it: without this the pick was gone
  // from the account AND from the screen (the put-back restores the tickers last SAVED). Written at once (the commit's
  // answer is no press), for the member it was made for; not when a newer pick is already waiting (that one decides).
  const restoreDroppedGroupsSave = useCallback((dropped) => {
    if (!dropped || groupsPendingRef.current) return
    writeGroups(dropped)
  }, [writeGroups])
  const groupsScanTimerRef = useRef(null)     // armed by each change; a change while armed is a scan
  const groupsScanningRef = useRef(false)     // how the pending save was scheduled
  const groupsLastSetRef = useRef({})         // color -> the symbol last announced for it
  // ⚡⚡ (2026-12-19) the groups SWAPPED in a press, their writes waiting for the frame (groupSymsStore createAheadWrites)
  const [groupsAhead] = useState(() => createAheadWrites(groupSymsStore))
  // `fromEffect` (review of #3082; back 2026-12-28 with the freshener): a write made from an effect (a deep link), not a
  // press: no stale hidden layer is brought current for it (handoffGroups decideGroupShow `freshen`: React refuses a
  // synchronous render inside an effect, so the freshen would cost and prove nothing). (the review of #6671, finding 6)
  // ...and no write freshens unless the member pressed just now (freshenPress.js): a caller that forgets to say it
  // writes from an effect is covered at every quiet moment. `opts` may be anything a caller passes (null included).
  const setGroupSym = useCallback((color, sym, opts) => {
    const fromEffect = opts?.fromEffect === true
    const repeat = groupsLastSetRef.current[color] === sym
    groupsLastSetRef.current[color] = sym
    // ⭐⭐ ONE SYNCHRONOUS PASS FROM THE KEYDOWN (2026-11-21): before the symbol is written, the group's charts are
    // asked whether every one of them can show it in this task (hooks/handoffGroups.js). When they all can, the
    // decision goes out with the symbol and the charts take it in the ONE render the symbol arrives in: one
    // commit, one frame. Otherwise each chart takes today's path (its handoff, then the group round).
    // ⭐ (2026-11-21, the cold switch) and first, every chart's device read starts here, in the press
    // (beginGroupSwitch: primeGroup, then decideGroupShow)
    // ⚡⚡ (2026-12-19, THE IMPERATIVE SWAP) ...and when every chart of the group proved a FLIP, each one swapped its layers
    // in this task ('applied'): the frame shows the new symbol with no React render before it, and the write below waits
    // until after that frame (a frame, then a task). The press itself: components/chart/pressGroup.js, the same call for every screen.
    let wait = GROUP_SAVE_MS
    const onDecided = () => {
      if (!repeat) {
        groupsScanningRef.current = groupsScanTimerRef.current != null
        if (groupsScanTimerRef.current) clearTimeout(groupsScanTimerRef.current)
        groupsScanTimerRef.current = setTimeout(() => { groupsScanTimerRef.current = null }, GROUP_SCAN_GAP_MS)
      }
      wait = groupsScanningRef.current ? GROUP_SCAN_SAVE_MS : GROUP_SAVE_MS
    }
    const write = () => setGroupSymsState(prev => {
      const next = { ...prev, [color]: sym }
      if (groupsSaveTimerRef.current) clearTimeout(groupsSaveTimerRef.current)
      const pending = { next, op: beginPrefsOp() }
      groupsPendingRef.current = pending
      // (never inside a press: groupSymSavePace.js armQuietSave)
      armQuietSave(groupsSaveTimerRef, () => {
        groupsSaveTimerRef.current = null
        groupsPendingRef.current = null
        writeGroups(pending)
      }, wait, lastBoardInput)
      return next
    })
    // (whether a stale hidden layer may be brought current for this write: freshenPress.js)
    pressGroup(groupsAhead, groupSymsStore, color, sym, write, { repeat, onDecided, freshen: freshenForWrite({ fromEffect, lastInput: lastBoardInput(), now: Date.now() }) })
  }, [writeGroups, setGroupSymsState, groupSymsStore, groupsAhead])
  // (unmount) a swap's write still waiting goes out now: the store outlives the board's render
  useEffect(() => () => groupsAhead.flushAll(), [groupsAhead])
  useEffect(() => {
    // Leaving the board, or the page going away, saves a pending symbol now (a scan's save
    // can be 1.5 s out; a refresh inside that must still open on the symbol left).
    const flush = () => {
      if (!groupsSaveTimerRef.current) return
      clearTimeout(groupsSaveTimerRef.current)
      groupsSaveTimerRef.current = null
      const pending = groupsPendingRef.current
      groupsPendingRef.current = null
      writeGroups(pending)
    }
    // ⛔ (Lane M1, 2026-12-20) AND THE PAGE GOING HIDDEN. The iOS app (WKWebView) and mobile Safari fire
    // `visibilitychange`, not `pagehide`, when the member switches apps, and the process can be killed later without
    // `pagehide` ever firing: a symbol picked within the save's wait (400 ms, 1.5 s in a scan, longer while input
    // continues) never left the device, and the next session opened on the symbol before it (NVDA picked, SLGL back).
    // A swap's write still waiting for its frame goes first: a hidden page paints no frame to release it.
    const onHidden = () => {
      if (document.visibilityState !== 'hidden') return
      groupsAhead.flushAll()
      flush()
    }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onHidden)
    return () => {
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onHidden)
      if (groupsScanTimerRef.current) { clearTimeout(groupsScanTimerRef.current); groupsScanTimerRef.current = null }
      flush()
    }
  }, [writeGroups, groupsAhead])

  // Which timeframe each color group's chart is showing right now. Broadcast by
  // ChartWidget, read by list widgets (Theme Tracker) so their bar warming lands
  // on the key the LINKED chart reads — before this, an embedded Theme Tracker
  // warmed its own hidden `chartPeriod` default ('D') while the chart it drives
  // was on 5m, so every intraday scan flip was a 100% cache miss (~287ms of
  // blank canvas vs ~12ms warm).
  //
  // ⚠️ EPHEMERAL ONLY — deliberately NOT written to prefs. `opts.tf` on the
  // chart widget already persists the timeframe; a second stored copy would be
  // a competing authority on layout restore.
  // ⭐ (the timeframe press, 2026-12-02) in a STORE the board owns, not board state (groupTfStore.js): a chart
  // publishes from an effect of the press's own render, and as state that re-rendered the whole board and every
  // workspace reader inside the key's task. Neither name is in this scope: a reader takes `groupTfStore.get()`.
  const [groupTfStore] = useState(() => createGroupTfStore())
  const setGroupTf = groupTfStore.setTf
  // ⭐ EVERY CHART'S TIMEFRAME, PER COLOUR GROUP (2026-11-19): a linked list warms each chart's
  // timeframe, not only the last one published (groupTfRegistry.js). Ephemeral, like groupTfs.
  const tfRegistryRef = useRef(null)
  if (!tfRegistryRef.current) tfRegistryRef.current = createGroupTfRegistry(groupTfStore.setSets)
  const registerGroupTf = useCallback((color, id, tf) => tfRegistryRef.current.register(color, id, tf), [])

  // If prefs arrive AFTER initial render (the SWR fetch usually resolves a beat after
  // mount), pick up the saved group syms — otherwise the useState seed above ran while
  // prefs was still undefined, left every group null, and the chart widget fell back to
  // SPY on every refresh (owner report: "charts revert to SPY"). Mirrors the layout
  // re-hydration above; one-shot so it never clobbers a live in-session ticker change.
  const groupsLoadedFromPrefsRef = useRef(false)
  useEffect(() => {
    if (groupsLoadedFromPrefsRef.current) return
    if (prefsProvisional) return   // (board snapshot) the device's copy seeded the store; only the server's answer loads it
    const raw = prefs?.charts_workspace_groups
    if (raw == null) {
      // (board snapshot) a first frame seeded with the device's groups, and the server holds none: the groups go back
      if (snapshotSeed && snapshotSeed.groups != null && !prefsLoadingRaw) {
        groupsLoadedFromPrefsRef.current = true
        seedBoard({ charts_workspace_groups: raw })
        setGroupSymsState({ A: null, B: null, C: null, D: null })
      }
      return
    }
    try {
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
      if (parsed && typeof parsed === 'object') {
        const next = { A: null, B: null, C: null, D: null, ...parsed }
        // (board snapshot) the same groups already on screen are not set again: an adoption changes nothing
        if (!jsonEqual(groupSymsStore.get(), next)) setGroupSymsState(next)
        groupsLoadedFromPrefsRef.current = true
        seedBoard({ charts_workspace_groups: raw })
      }
    } catch { /* malformed pref → keep current */ }
  }, [prefs?.charts_workspace_groups, setGroupSymsState, prefsProvisional, prefsLoadingRaw])   // eslint-disable-line react-hooks/exhaustive-deps

  // Crosshair sync bus: a stable pub/sub so a hovered chart can broadcast its
  // crosshair to same-color-group siblings WITHOUT re-rendering the grid at
  // mouse-move rate (only the receiving widgets re-render via local state).
  const crosshairBusRef = useRef(null)
  if (!crosshairBusRef.current) {
    const listeners = new Set()
    crosshairBusRef.current = {
      emit: (color, sourceId, payload) => listeners.forEach((fn) => fn({ color, sourceId, payload })),
      subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
    }
  }

  // Active chart widget (hotkey dedupe): the last-hovered ChartWidget's id.
  // Ref (not state) so hover crossings never re-render anything; each widget's
  // StockChart reads it through a hotkeysActive callback at keydown time.
  const activeChartRef = useRef(null)
  // UCT Agent "this chart": the main board's chart the member last CLICKED (pointer-down anywhere in
  // its cell — header, toolbar or canvas). Hover never sets it. { widgetId, layoutId } — persisted
  // widget id (the Agent's chart identity); cleared on any layout switch (below).
  const selectedChartRef = useRef(null)
  // widgetId → imperative chart API ({getComparison,setComparison,getPercentScale,
  // setPercentScale}). Each ChartWidget registers here on mount; the Compare
  // Symbols tool reads/writes the active chart's comparison overlays through it.
  const chartApiByIdRef = useRef(new Map())
  // A door asked for from outside the chart (the command palette) opens on the active chart.
  useIndicatorDoors(chartApiByIdRef, activeChartRef)
  // Same idea for watchlists: the last hovered/focused Watchlist widget owns the
  // arrow keys + its own scroll-into-view, so 4 watchlists don't all fight over one
  // keypress (first-mounted-wins race) or all force a reflow on every selection.
  const activeWatchlistRef = useRef(null)
  // (review of #2901, H1) a layer hide leaves no chart or watchlist of the hidden board "active": the key handlers that
  // follow these refs answer the board in front only (an unmount does the same through the widgets' own cleanups)
  // ...and (M5) a menu or popover the hidden board opened into document.body (a portal: outside the inert, invisible
  // layer) is told the press went elsewhere, as a pointer press on the dock would have told it, so it closes
  onLayerHideRef.current = () => {
    activeChartRef.current = null
    activeWatchlistRef.current = null
    // (D7) the leaving board's widget attributes go NOW: its re-render without them is deferred, and a lookup by
    // [data-widget-id] in between must find the board in front only
    try {
      const leaving = bodyRef.current?.querySelector?.('[data-board-current]')
      if (leaving) {
        for (const el of leaving.querySelectorAll('[data-widget-id],[data-widget-type]')) {
          el.removeAttribute('data-widget-id')
          el.removeAttribute('data-widget-type')
        }
      }
    } catch { /* no DOM */ }
    // (D4) a MOUSE press, off-screen: a handler with a touch branch (pointerType '') or one measuring the press never
    // takes it for a gesture
    try {
      const body = document.body
      const at = { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: -1, clientY: -1 }
      if (typeof PointerEvent === 'function') body.dispatchEvent(new PointerEvent('pointerdown', { ...at, pointerType: 'mouse', isPrimary: true, pointerId: 1 }))
      body.dispatchEvent(new MouseEvent('mousedown', at))
    } catch { /* no DOM */ }
  }

  // AI-search bus: a chart's "AI search" context action routes a query to any
  // mounted AI Search widget; request() returns false when none exist so the
  // caller can fall back to a temporary popup.
  const aiSearchBusRef = useRef(null)
  if (!aiSearchBusRef.current) {
    const subs = new Set()
    aiSearchBusRef.current = {
      subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn) },
      request: (query) => { if (subs.size === 0) return false; subs.forEach((fn) => fn(query)); return true },
    }
  }

  // Workspace-wide chart theme ('default' | 'sunrise'), persisted like the layout. Its
  // only writers are the three board changes below (commitBoard), which reset it to
  // 'default' — each as a literal setPref('charts_theme', …) inside its build.
  const chartsTheme = prefs.charts_theme || 'default'

  // Each widget's chrome (panel + border, header row, and its own top rows) paints
  // the canvas color of THAT widget's settings, published to the widget subtree as
  // --widget-canvas by WidgetHost. Keyed by widget type — a type absent here gets no
  // variable and keeps the default tokens (AI Search / Scanner have no canvas setting
  // of their own yet). (This was briefly set on the WORKSPACE root, which cascaded the
  // chart's color into every widget — do NOT hoist it back up.)
  // Resolution mirrors each surface's own: a gradient contributes its TOP stop, since
  // that's the edge the header actually meets; otherwise the solid color.
  // ── Pop-out state (declared up here so the per-widget chrome map below can
  // include popped widgets — a popped-out layout's widgets are removed from
  // layout.widgets, so without this their canvas-colored borders reverted to the
  // default when popped). Both kinds are React portals owned by this tab.
  const [poppedWidgetIds, setPoppedWidgetIds] = useState([])
  const [poppedLayouts, setPoppedLayouts] = useState([])
  // In-canvas floating widgets: same idiom as poppedWidgetIds — the widget stays in
  // layout.widgets (its grid geometry is preserved for docking) and is merely hidden
  // from the grid, then rendered in a FloatingWidgetPanel on top of the canvas.
  const [floatingWidgetIds, setFloatingWidgetIds] = useState([])
  // Per-float spawn box {w,h,x,y} for widgets created via a chart's "Add widget"
  // menu — opens SMALL under the cursor. Absent = a grid-popped float (sized from
  // the slot it left). Cleared on dock/remove so a later re-float uses grid geom.
  const [floatSpawns, setFloatSpawns] = useState({})

  // MAIN-BOARD mount cap (S1 CP3) — computed here, ahead of the isMobile early
  // return below, so this hook's position in the call order never changes.
  // Deliberately scoped to the desktop main board only, per the signed scope:
  // popped-out boards (another monitor) and the phone app (MobileChartsApp, a
  // different render tree entirely) are unaffected and stay eagerly mounted.
  // `mainBoardWidgetIds` mirrors visibleWidgets' filter (defined again, further
  // down, once poppedWidgetIds/floatingWidgetIds are in scope either way) —
  // computed from the same two state values so the two can never disagree.
  const mainBoardWidgetIds = useMemo(() => {
    const cur = layout.widgets
      .filter(w => !poppedWidgetIds.includes(w.id) && !floatingWidgetIds.includes(w.id))
      .map(w => w.id)
    // the kept (hidden) board's widgets stay admitted: they are mounted, and its show must not gate them again
    const extra = []
    for (const kb of keptBoards) {
      for (const w of kb.layout.widgets) {
        const id = w.id
        if (!cur.includes(id) && !extra.includes(id) && !poppedWidgetIds.includes(id) && !floatingWidgetIds.includes(id)) extra.push(id)
      }
    }
    return extra.length ? [...cur, ...extra] : cur
  }, [layout.widgets, poppedWidgetIds, floatingWidgetIds, keptBoards])
  // Hidden, nothing is on the main board: an empty list purges the mounted set, so the return staggers
  // the widgets back in through the same cap instead of mounting them all at once.
  const releaseMainBoardSlotRef = useRef(null)
  const { mountedIds: mainBoardMountedIds, release: releaseMainBoardSlot } = useStaggeredMount(boardHidden ? NO_MAIN_BOARD_WIDGETS : mainBoardWidgetIds, {
    limit: PANEL_MOUNT_CAP,
    minAdmitIntervalMs: PANEL_ADMIT_INTERVAL_MS,
    slotTimeoutFor: (id) => {
      const w = layout.widgets.find(x => x.id === id)
      return w && resolveActiveTab(w).type !== 'chart' ? NON_CHART_SLOT_MS : undefined
    },
  })
  releaseMainBoardSlotRef.current = releaseMainBoardSlot

  const widgetCanvasByType = useMemo(() => {
    // Resolve like the widgets themselves (resolveGlobalPrefSettings) so the FRAME
    // (--widget-canvas) follows the current app theme instead of a stale-themed pref —
    // otherwise a widget whose body follows graphite gets a white header/border.
    const tt = mergeThemeTrackerSettings(resolveGlobalPrefSettings(parsePref(prefs.theme_tracker_settings, null), prefs.theme, themeTrackerDefaultsForTheme))
    const themes = tt.bgMode === 'gradient' ? (tt.bgGradient?.top || tt.bg) : tt.bg
    const fw = mergeFundamentalsSettings(resolveGlobalPrefSettings(parsePref(prefs.fundamentals_settings, null), prefs.theme, fundamentalsDefaultsForTheme))
    const fundamentals = fw.bgMode === 'gradient' ? (fw.bgGradient?.top || fw.bg) : fw.bg
    const bw = mergeBreadthWidgetSettings(resolveGlobalPrefSettings(parsePref(prefs.breadth_widget_settings, null), prefs.theme, breadthDefaultsForTheme))
    const breadth = bw.bgMode === 'gradient' ? (bw.bgGradient?.top || bw.bg) : bw.bg
    const ais = mergeBasicWidgetSettings(resolveGlobalPrefSettings(parsePref(prefs.aisearch_settings, null), prefs.theme, basicDefaultsForTheme))
    const aisearch = ais.bgMode === 'gradient' ? (ais.bgGradient?.top || ais.bg) : ais.bg
    // News / Profile / WATCHLIST are NOT here: their appearance is fully per-widget
    // (opts.settings, resolved via widgetCanvasById); an uncustomized one has no
    // type-level canvas so it falls through to the app-theme --bg (OLED-black /
    // light), which is the whole point. Theme Tracker / Fundamentals / Breadth
    // publish ONLY when the user actually customized their canvas.
    const ttCustom = tt.bgMode === 'gradient' || String(tt.bg).toLowerCase() !== THEME_TRACKER_DEFAULTS.bg
    const fwCustom = fw.bgMode === 'gradient' || String(fw.bg).toLowerCase() !== FUNDAMENTALS_DEFAULTS.bg
    const bwCustom = bw.bgMode === 'gradient' || String(bw.bg).toLowerCase() !== BREADTH_WIDGET_DEFAULTS.bg
    const aisCustom = ais.bgMode === 'gradient' || String(ais.bg).toLowerCase() !== BASIC_WIDGET_DEFAULTS.bg
    const entry = (canvas) => ({
      canvas, divider: dividerFor(canvas), dividerStrong: dividerFor(canvas, { strong: true }),
      chrome: chromeFor(canvas), panel: panelFor(canvas), rowHover: toolbarFor(canvas)?.bg,
    })
    return {
      // Shared with the breadth drill board via widgetChrome.chartTypeCanvasEntry
      // so the two hosts cannot disagree about a default chart's frame.
      chart: chartTypeCanvasEntry(prefs.chart_settings, chartsTheme),
      ...(ttCustom ? { themes: entry(themes) } : {}),
      ...(fwCustom ? { fundamentals: entry(fundamentals) } : {}),
      ...(bwCustom ? { breadth: entry(breadth) } : {}),
      ...(aisCustom ? { aisearch: entry(aisearch) } : {}),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chartsTheme, prefs.theme, prefs.chart_settings, prefs.watchlist_settings, prefs.theme_tracker_settings, prefs.fundamentals_settings, prefs.breadth_widget_settings, prefs.aisearch_settings])

  // Per-WIDGET chrome canvas (keyed by widget id). Every chart/watchlist widget
  // now owns its settings, so its border/header/dividers must follow ITS canvas,
  // not the one-per-type global. Only diverged widgets get an entry; the rest
  // fall back to widgetCanvasByType (the global default) in WidgetHost. This is
  // what makes "changing one widget's canvas never touches another" true for the
  // chrome, matching the isolated list/chart surfaces.
  // ⚡ (2026-12-02, the timeframe press) HELD BY CONTENT. This map is on the workspace value, so a new map is a new value
  // and EVERY workspace reader on the board renders again (the news tape, Options Flow, the theme tracker, the lists).
  // It was rebuilt for every layout write, and a timeframe press's layout write (tfPressQueue.js, after the frame) changes
  // no widget's chrome: cloud rig 46967344880 measured ~130 ms of board-wide render a press at 4x CPU in that task. Each
  // widget's entry is now worked out once per widget object (a write replaces only the written widget), and a map whose
  // entries are all equal to the last one's IS the last one.
  const canvasByIdMemoRef = useRef({ theme: undefined, byWidget: new WeakMap(), out: null })
  const widgetCanvasById = useMemo(() => {
    const memo = canvasByIdMemoRef.current
    if (memo.theme !== chartsTheme) { memo.theme = chartsTheme; memo.byWidget = new WeakMap(); memo.out = null }
    const out = {}
    // Include popped-out layout widgets too — they're removed from layout.widgets
    // while popped, but their per-widget chrome (canvas-colored border) must still
    // resolve in the popped window's WidgetHost.
    const all = [...(layout.widgets || []), ...poppedLayouts.flatMap(pl => pl.widgets || [])]
    for (const w of all) {
      const keyed = !!w && typeof w === 'object'
      let entry
      if (keyed && memo.byWidget.has(w)) entry = memo.byWidget.get(w)
      else {
        entry = widgetOwnChrome(w, chartsTheme)
        if (keyed) memo.byWidget.set(w, entry)
      }
      if (entry) out[w.id] = entry
    }
    if (memo.out && sameStructure(memo.out, out)) return memo.out
    memo.out = out
    return out
  }, [layout.widgets, poppedLayouts, chartsTheme])

  // ── Custom-Period Sort ────────────────────────────────────────────────────
  // Tools → Custom-Period Sort arms drag-to-highlight on every chart (periodSortMode).
  // A completed drag opens the config popover (periodSortSel); "Sort" opens the results
  // panel (periodSortPanel) ranking every US common stock over that span.
  const [periodSortMode, setPeriodSortMode] = useState(false)
  const [periodSortSel, setPeriodSortSel] = useState(null)     // { sym, start, end, pct } | null
  const [periodSortPanel, setPeriodSortPanel] = useState(null) // { start, end, group } | null
  const [periodSortChart, setPeriodSortChart] = useState(null) // the chart the period was picked on (chartLink.js)
  // Tools → Compare Symbols: the floating panel that overlays other tickers' % on
  // the active chart (auto-opens a chart widget if none exists).
  const [compareOpen, setCompareOpen] = useState(false)
  // The `uct:compare-open` detail that opened it ({tab: 'rotation', sym, group}, unit 3-09), or null.
  const [compareIntent, setCompareIntent] = useState(null)
  // The tab the open panel shows ('overlay' | 'rotation'), as the panel reports it (onTabChange); null while it is closed.
  const [compareTab, setCompareTab] = useState(null)
  // Replay mode: an ISO 'YYYY-MM-DD' cutoff — linked charts hide every bar after it.
  // ⭐ (owner 12-08, the replay step bar) ONE replay, three days:
  //   cutoff — the day the charts show now (what every reader means by "the replay date"; ‹ › ← → and ▶ move it)
  //   load   — the day the charts' windows were fetched to (an intraday `to=`): a step back never moves it, so a step
  //            back is a re-filter of bars already held, never a fetch; it moves only past the loaded window
  //   origin — the day the replay was started at (the Scanner's "Replaying" chip stays on its own day while it steps)
  // Every writer that STARTS (or clears) a replay goes through setReplayCutoff (all three to one day, playback stopped);
  // only stepReplayTo moves `cutoff` (and `load`) alone.
  const [replay, setReplay] = useState(NO_REPLAY)
  const replayCutoff = replay.cutoff
  useReloadHold(!!replayCutoff, 'a bar replay')                          // lib/quietReload.js: where it stands is kept nowhere else
  // Playback: the chart widget id whose chart drives ▶ (one chart steps; every linked chart follows the cutoff), or null.
  const [replayPlayId, setReplayPlayId] = useState(null)
  const [replaySpeed, setReplaySpeed] = useState(1)
  const setReplayCutoff = useCallback((iso) => { setReplay(replayStartedAt(iso)); setReplayPlayId(null) }, [])
  const stepReplayTo = useCallback((view, load = null) => {
    if (!view) return
    setReplay((r) => replayStepped(r, view, load))
  }, [])
  // Tools → Replay Mode: the dedicated replay dialog (separate from Custom-Period Sort;
  // it writes the SAME shared `replayCutoff` chart prop but edits no CPS file).
  const [replayOpen, setReplayOpen] = useState(false)
  // "Pick on chart": arm click/drag on the active chart to choose the replay cutoff.
  const [replayArmPick, setReplayArmPick] = useState(false)
  // "Mark start date": an ISO 'YYYY-MM-DD' + style ('line' gold vertical line | 'candle'
  // gold start-date candle) — linked charts mark the sort's start date.
  const [startMarker, setStartMarker] = useState(null)
  const [startMarkerStyle, setStartMarkerStyle] = useState('line')
  const handlePeriodSelected = useCallback((sym, start, end, pct, chartId = null) => {
    setPeriodSortMode(false)
    setPeriodSortChart(chartId)
    setPeriodSortSel({ sym, start, end, pct })
  }, [])
  const handlePeriodCancel = useCallback(() => setPeriodSortMode(false), [])
  const exitReplay = useCallback(() => { setReplayCutoff(null); setStartMarker(null) }, [setReplayCutoff])
  // Replay Mode "Pick on chart" — defined here (before workspaceValue) since the memo
  // exposes them to the charts. A picked cutoff sets the shared cutoff, disarms the pick,
  // and reopens the dialog (now showing the picked date) so the timeframe can be adjusted.
  const handleReplayCutoffPicked = useCallback((iso) => { setReplayCutoff(iso || null); setReplayArmPick(false); setReplayOpen(true) }, [setReplayCutoff])
  const cancelReplayPick = useCallback(() => { setReplayArmPick(false); setReplayOpen(true) }, [])

  // Stable indirection to handleAddWidget's float path (defined far below, after
  // this memo — a ref avoids the TDZ and keeps workspaceValue identity stable).
  const floatNewWidgetRef = useRef(null)
  const showIndicatorOnBoardRef = useRef(null)
  const applyThemeAllRef = useRef(null)
  const applyThemeAllWidgetsRef = useRef(null)
  const applyAppearanceAllRef = useRef(null)
  const setMatchChartRef = useRef(null)
  // Scanner "As of" → "Replay this day" (owner 12-03): the replay cutoff set from a widget (startReplay, below)
  const startReplayAtRef = useRef(null)
  // The chart toolbar's Replay button: Tools → Replay's own dialog (openReplay, below)
  const openReplayRef = useRef(null)
  // The link as the controls read it: on (default) / off, and which chart leads right now.
  const matchChartOnNow = matchChartOn(layout)
  const matchChartLeadId = matchChartOnNow ? leadChartId(layout, prefs?.charts_default_chart_widget ?? null) : null
  const matchChartState = useMemo(
    () => ({ on: matchChartOnNow, chartId: matchChartLeadId != null ? String(matchChartLeadId) : null }),
    [matchChartOnNow, matchChartLeadId],
  )
  // ⭐ `canOpenCompare` (UCT RS 3-09): this workspace mounts the Compare Symbols
  // panel and opens it on a `uct:compare-open` event, on desktop only (the phone
  // shell mounts no panel and ignores the event). A chart widget reads it and
  // offers a readout row's "Open the rotation map" only where it is true.
  // `groupSyms` reads the store when it is read; `useWorkspace()` replaces it with a subscribed snapshot.
  // (Lane G) the workspace's ref-delegating doors, made ONCE: a recompute of the value below keeps their identity, so a
  // kept board's slot value compares equal at its show (sameSlotValue) and its widgets are not re-rendered by it
  const chooseMainChartRef = useRef(null)
  // which chart every other chart follows (null with a single chart: nothing to mark). A string: a layout edit that does
  // not move it re-renders no widget.
  const mainChartKey = useMemo(() => mainChartKeyOf(layout, prefs?.charts_default_chart_widget ?? null),
    [layout, prefs?.charts_default_chart_widget])
  const stableWorkspaceDoors = useMemo(() => ({
    floatNewWidget: (type, at, seed) => floatNewWidgetRef.current?.(type, at, seed),
    showIndicatorOnBoard: (key) => showIndicatorOnBoardRef.current?.(key) ?? PIN_BAD,
    applyThemeToAllCharts: (theme) => applyThemeAllRef.current?.(theme),
    applyThemeToAllWidgets: (theme) => applyThemeAllWidgetsRef.current?.(theme),
    countOtherCharts: (source) => countOtherCharts(layoutRef.current?.widgets, source),
    applyAppearanceToOtherCharts: (source, settings) => applyAppearanceAllRef.current?.(source, settings) ?? 0,
    setMatchChart: (on, chartId) => setMatchChartRef.current?.(on, chartId),
    startReplayAt: (iso) => startReplayAtRef.current?.(iso),
    openReplay: () => openReplayRef.current?.(),
    chooseMainChart: (key) => chooseMainChartRef.current?.(key) ?? false,
    stepReplayTo,
    setReplayPlayId,
    setReplaySpeed,
  }), [])   // eslint-disable-line react-hooks/exhaustive-deps
  const workspaceValue = useMemo(
    () => ({ groupSymsStore, get groupSyms() { return groupSymsStore.get() }, setGroupSym, groupTfStore, pressChartTf, get groupTfs() { return groupTfStore.get().tfs }, setGroupTf, get groupTfSets() { return groupTfStore.get().sets }, registerGroupTf, chartsTheme, widgetCanvasByType, widgetCanvasById, crosshairBus: crosshairBusRef.current, aiSearchBus: aiSearchBusRef.current, activeChartRef, chartApiById: chartApiByIdRef, activeWatchlistRef, periodSortMode, onPeriodSelected: handlePeriodSelected, onPeriodCancel: handlePeriodCancel, replayCutoff, replayLoadCutoff: replay.load, replayOrigin: replay.origin, replayPlayId, replaySpeed, exitReplay, startMarker, startMarkerStyle, replayArmPick, onReplayCutoffPicked: handleReplayCutoffPicked, onReplayPickCancel: cancelReplayPick, ...stableWorkspaceDoors, canOpenCompare: !isMobile, showIndicatorOnBoard: isMobile ? null : stableWorkspaceDoors.showIndicatorOnBoard, matchChart: matchChartState, mainChartKey }),
    [mainChartKey, matchChartState, groupSymsStore, setGroupSym, groupTfStore, pressChartTf, setGroupTf, registerGroupTf, chartsTheme, widgetCanvasByType, widgetCanvasById, periodSortMode, handlePeriodSelected, handlePeriodCancel, replayCutoff, replay.load, replay.origin, replayPlayId, replaySpeed, exitReplay, startMarker, startMarkerStyle, replayArmPick, handleReplayCutoffPicked, cancelReplayPick, isMobile],
  )

  // ── TERM-021 read-new: the Watchlist column layout rides the board document ──
  //
  // `localStorage['uct.watchlist.cols']` is the Watchlist widget's own live copy, and it
  // stays that. While the versioned workspace document is ARMED, the board also keeps a
  // copy under `watchlist_columns`, so a column layout is versioned with the board it
  // belongs to and follows the account to a new device. Dark, this does nothing at all.
  //
  //   * localStorage holds a column layout the document does not → copy it IN. The first
  //     run is the one-time migration READ; every board save after it keeps the copy
  //     current. ⛔ The localStorage value is never removed or rewritten by this.
  //   * localStorage holds nothing and the document does (a new device) → fill it in.
  //     The widget reads it on its next mount.
  const foldWatchlistColumns = useCallback(() => {
    if (!isWorkspaceDocArmed()) return
    let local
    try { local = localStorage.getItem('uct.watchlist.cols') } catch { return }
    const { write, fill } = planColumnsFold(prefsRef.current?.watchlist_columns, local)
    if (write != null && typeof setPrefMerged === 'function') {
      setPrefMerged('watchlist_columns', () => write)
    }
    if (fill != null) {
      try { localStorage.setItem('uct.watchlist.cols', fill) } catch { /* ignore quota / disabled storage */ }
    }
  }, [setPrefMerged])
  const columnsFoldedRef = useRef(false)
  useEffect(() => {
    if (columnsFoldedRef.current || prefsLoading) return
    columnsFoldedRef.current = true
    foldWatchlistColumns()
  }, [prefsLoading, foldWatchlistColumns])

  // An armed one-write board change (commitBoard, below) is in flight: the automatic
  // save waits. A save landing between the head read and the apply would move the head
  // and make the member's own board change answer 409.
  const boardCommitInFlightRef = useRef(false)
  const boardCommitSeqRef = useRef(0)                      // the newest board change
  const boardCommitChainRef = useRef(Promise.resolve())   // board writes land one at a time

  // Debounced layout persist (500ms).
  const saveTimerRef = useRef(null)
  // The ONE automatic writer of the board. Both the debounce below and the
  // unmount flush go through it, so the STATE-2 guard has a single place to hold.
  // `op` is the member the change was made for (captured by scheduleSave): a save that outlived a
  // change of member is dropped, never written into the next member's account.
  const saveOpRef = useRef(null)
  // ⛔ DESK RECORDS: a popped board's record is the only copy of its widgets, so a docked board's
  // record goes only with a confirmed save that HOLDS those widgets. A refused save leaves the entry
  // here, and the next save may be a different board (a layout opened, a version restored): one that
  // does not hold them leaves the record for the next load to offer.
  const deskUidRef = useRef(null)
  const deskOwnerRef = useRef(null)
  const dockedRecordsRef = useRef(new Map())   // popId -> ids of the widgets that came back
  const settleDockedRecords = useCallback((saved, savedLayout) => {
    const onBoard = new Set((savedLayout?.widgets || []).map(w => w.id))
    const ids = [...dockedRecordsRef.current]
      .filter(([, widgetIds]) => widgetIds.every(id => onBoard.has(id)))
      .map(([id]) => id)
    if (!ids.length) return
    const uid = deskUidRef.current
    Promise.resolve(saved).then((result) => {
      if (result === false) return
      for (const id of ids) {
        confirmRestored(uid, id, deskOwnerRef.current)
        dockedRecordsRef.current.delete(id)
      }
    }).catch(() => { /* not confirmed: the record stays */ })
  }, [])
  const autosaveLayout = useCallback((nextLayout, op = null) => {
    if (op && op.stale()) return false
    if (storedLayoutUnreadableRef.current) return false
    if (boardCommitInFlightRef.current) return false
    const saved = setPref('charts_workspace_layout', serializeLayout(nextLayout))
    foldWatchlistColumns()
    settleDockedRecords(saved, nextLayout)
    return saved
  }, [setPref, foldWatchlistColumns, settleDockedRecords])
  const scheduleSave = useCallback((nextLayout) => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    const op = beginPrefsOp()
    saveOpRef.current = op
    // (never inside a press: groupSymSavePace.js armQuietSave)
    armQuietSave(saveTimerRef, () => {
      autosaveLayout(nextLayout, op)
    }, 500, lastBoardInput)
  }, [autosaveLayout])

  // ⭐ (2026-12-02) THE TIMEFRAME PRESSES WHOSE LAYOUT WRITE IS STILL TO COME (tfPressQueue.js). After the paint the
  // write is a functional patch of `tf` alone against the layout as it then stands; `now` (the layout is about to be
  // swapped, saved or left) it also lands in `layoutRef` at once, so whoever reads the layout next reads the press.
  const tfPressWriteRef = useRef(null)
  if (!tfPressQueueRef.current) {
    tfPressQueueRef.current = createTfPressQueue({
      defer: afterPaint,
      write: (presses, { now }) => tfPressWriteRef.current(presses, now),
    })
  }
  tfPressWriteRef.current = (presses, now) => {
    if (now) {
      // (the caller owns the save: a switch saves the leaving layout itself and must arm no timer, N2)
      const next = applyTfPresses(layoutRef.current, presses)
      if (next === layoutRef.current) return false
      layoutRef.current = next
      setLayout(prev => applyTfPresses(prev, presses))
      return true
    }
    // ⛔ (third review, R1) `layoutRef` takes the press here too: this runs in a timer and its render comes in a later
    // task, and a board switch or a page going away in between reads the layout from the ref
    layoutRef.current = applyTfPresses(layoutRef.current, presses)
    setLayout(prev => {
      const next = applyTfPresses(prev, presses)
      if (next !== prev && hydratedRef.current) scheduleSave(next)
      return next
    })
    return true
  }

  // Flush any pending debounced save when leaving the page (SPA nav / unmount) so
  // the last arrangement is always what loads next time — no dependence on the
  // 500ms window having elapsed before the user navigates away.
  const flushLayoutSaveRef = useRef(null)
  flushLayoutSaveRef.current = () => {
    // (a press made in the last frame is part of the arrangement: it is written, and saved here with or without a timer)
    // (...or was written after its frame and is not rendered yet: its updater has armed no save so far, R1)
    const pressed = tfPressQueueRef.current?.flush({ now: true }) === true || layoutRef.current !== renderedLayoutRef.current
    const timed = !!saveTimerRef.current
    if ((timed || pressed) && hydratedRef.current) {
      if (timed) clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
      autosaveLayout(layoutRef.current, timed ? saveOpRef.current : beginPrefsOp())
    }
  }
  useEffect(() => () => { flushLayoutSaveRef.current() }, [])
  // ⛔ (review of #3669, F4) ...and when the PAGE is hidden or closed: a reload, a closed tab or a switched app inside
  // the 500 ms window sent nothing before (the unmount above never runs for a page that goes away), so the last change
  // (a timeframe press included) was lost. The save leaves at once; nothing is sent when nothing is pending.
  useEffect(() => {
    const onPageHide = () => flushLayoutSaveRef.current()
    const onVisibility = () => { if (document.visibilityState === 'hidden') flushLayoutSaveRef.current() }
    window.addEventListener('pagehide', onPageHide)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])

  // react-grid-layout fires onLayoutChange with the new x/y/w/h array.
  // Merge it back into our widget objects.
  // Drag-move. The grid runs with allowOverlap, so while the user drags NOTHING else
  // moves — the board rearranges ONCE, on drop, via repackAroundMoved. We snapshot the
  // layout at drag start (the pre-drag geometry is the authority — RGL's own overlapped
  // end-state is discarded) and swallow the follow-up onLayoutChange with a one-shot
  // guard so it can't re-introduce the overlap.
  const dragSnapshotRef = useRef(null)
  const skipLayoutChangeRef = useRef(false)
  const handleDragStart = useCallback(() => {
    const ws = layoutRef.current?.widgets
    dragSnapshotRef.current = Array.isArray(ws) ? ws.map(w => ({ ...w })) : null
  }, [])
  const handleDragStop = useCallback((_layout, _oldItem, newItem) => {
    const snap = dragSnapshotRef.current
    dragSnapshotRef.current = null
    if (!newItem) return
    const base = snap || layoutRef.current?.widgets || []
    const resolved = repackAroundMoved(base, newItem.i, { x: newItem.x, y: newItem.y, w: newItem.w, h: newItem.h })
    skipLayoutChangeRef.current = true
    setLayout(prev => {
      const next = { ...prev, widgets: resolved }
      if (hydratedRef.current) scheduleSave(next)
      return next
    })
  }, [scheduleSave])

  const handleLayoutChange = useCallback((newGridLayout) => {
    if (skipLayoutChangeRef.current) { skipLayoutChangeRef.current = false; return }
    setLayout(prev => {
      const byId = Object.fromEntries(newGridLayout.map(l => [l.i, l]))
      const widgets = prev.widgets.map(w => {
        const l = byId[w.id]
        if (!l) return w
        return { ...w, x: l.x, y: l.y, w: l.w, h: l.h }
      })
      const next = { ...prev, widgets: clampWidgetsToRows(widgets) }
      // Don't persist until prefs have hydrated — RGL fires onLayoutChange on
      // mount with the (empty) default, which would otherwise clobber a returning
      // user's saved layout before it loads.
      if (hydratedRef.current) scheduleSave(next)
      return next
    })
  }, [scheduleSave])

  // ── Custom resize (replaces RGL's): boardResize.js ─────────────────────────
  // Floated/popped widgets are lifted OFF the board — the resize must not treat their (reserved) slots as occupied, or
  // a neighbour can't grow into the freed space (it "rejects"). They are kept UNCHANGED on each commit.
  const resizeWidgets = useCallback(() => (layoutRef.current?.widgets || [])
    .filter(w => !floatingWidgetIds.includes(w.id) && !poppedWidgetIds.includes(w.id)), [floatingWidgetIds, poppedWidgetIds])
  const commitResize = useCallback((resolved) => setLayout(prev => {
    const ids = new Set(resolved.map(w => w.id))
    const preserved = prev.widgets.filter(w => !ids.has(w.id))  // floated/popped stay put
    const next = { ...prev, widgets: [...resolved, ...preserved] }
    if (hydratedRef.current) scheduleSave(next)
    return next
  }), [scheduleSave])
  const { startResize, resizingId } = useBoardResize({ getWidgets: resizeWidgets, onCommit: commitResize, gap: gridGap })

  const handleRemoveWidget = useCallback((id) => {
    // Tell the auto-save this shrink is YOURS, so it is allowed to persist a
    // board with fewer widgets. Everything else that reduces the widget count is
    // treated as a bad load and refused — see the shrink guard.
    userRemovedRef.current = true
    setLayout(prev => {
      // Delete removes ONLY the closed widget — no reflow. Every other widget keeps
      // its exact position/size (owner decision); the freed space is simply left blank.
      const next = { ...prev, widgets: prev.widgets.filter(w => w.id !== id) }
      scheduleSave(next)
      return next
    })
  }, [scheduleSave])

  // Merged-mode seam drag: MergedSeamOverlay hands back the whole widgets array
  // with the two sides of the dragged seam resized. Preview on every move
  // (commit=false → no persist thrash); persist once on release (commit=true).
  const minWFor = useCallback((w) => WIDGET_DEFAULTS[w.type]?.minW || 2, [])
  const minHFor = useCallback((w) => WIDGET_DEFAULTS[w.type]?.minH || 3, [])
  const handleSeamResize = useCallback((nextWidgets, commit) => {
    setLayout(prev => {
      // `nextWidgets` is derived from the merged board's VISIBLE widgets only —
      // floated + popped widgets were filtered out of that set. Re-append any
      // widget not present in `nextWidgets` UNCHANGED, or a seam drag would drop
      // them from layout.widgets and the floating/popped panel would vanish.
      const seamIds = new Set(nextWidgets.map(w => w.id))
      const preserved = prev.widgets.filter(w => !seamIds.has(w.id))
      const next = { ...prev, widgets: clampWidgetsToRows([...nextWidgets, ...preserved]) }
      if (commit) scheduleSave(next)
      return next
    })
  }, [scheduleSave])

  const handleColorChange = useCallback((id, color) => {
    setLayout(prev => {
      const next = { ...prev, widgets: prev.widgets.map(w => w.id === id ? { ...w, color } : w) }
      scheduleSave(next)
      return next
    })
  }, [scheduleSave])

  const handleOptsChange = useCallback((id, opts) => {
    setLayout(prev => {
      const next = { ...prev, widgets: prev.widgets.map(w => w.id === id ? { ...w, opts } : w) }
      scheduleSave(next)
      return next
    })
  }, [scheduleSave])
  // Widget settings window writes: a tab's page (`<slot>~<tab>`) writes THAT tab, whichever one is in front.
  const wsOptsFor = useCallback((key, opts) => {
    const [id, tabId] = String(key).split('~')
    if (!tabId) return handleOptsChange(id, opts)
    setLayout(prev => {
      const next = { ...prev, widgets: prev.widgets.map(w => (w.id === id ? patchWidgetTabOpts(w, tabId, opts) : w)) }
      scheduleSave(next)
      return next
    })
  }, [handleOptsChange, scheduleSave])
  const wsShowTab = useCallback((id, index) => {
    setLayout(prev => {
      const next = { ...prev, widgets: prev.widgets.map(w => (w.id === id ? setActiveWidgetTab(w, index) : w)) }
      scheduleSave(next)
      return next
    })
  }, [scheduleSave])

  // Multi chart cells draw the member's MAIN chart (owner 2026-12-05, 1a), so a settings edit made from
  // the grid is written WHERE the main chart keeps its settings (ownChartSettings.locateOwnChartSettings:
  // the same resolution the cells read) and saved with the board like any widget edit. A board with no
  // chart widget has no main chart: the chart_settings seed is what the cells draw, so it is written there.
  const defaultChartWidgetRef = useRef(null)
  defaultChartWidgetRef.current = prefs?.charts_default_chart_widget ?? null
  const writeMainChartSettings = useCallback((next) => {
    if (!locateOwnChartSettings(layoutRef.current, defaultChartWidgetRef.current)) {
      setPref('chart_settings', next)
      return
    }
    setLayout(prev => {
      const out = withOwnChartSettings(prev, defaultChartWidgetRef.current, next)
      if (!out) return prev
      scheduleSave(out)
      return out
    })
  }, [scheduleSave, setPref])
  // "Use as my main chart" (a chart's right-click menu): from here every other chart in the app follows that one.
  chooseMainChartRef.current = (key) => {
    const board = layoutRef.current
    if (!chooseMainChart(board, defaultChartWidgetRef.current, key) || typeof setPrefMerged !== 'function') return false
    // merged onto the list as it stands when the write lands: another tab may have chosen for another layout
    setPrefMerged('charts_default_chart_widget', (current) => chooseMainChart(board, current, key))
    // the board's widgets follow the chart just chosen, not one the board was pinned to before ("Match the chart")
    setLayout(prev => {
      if (!matchChartOn(prev) || prev.matchChart?.chartId == null) return prev
      const next = { ...prev, matchChart: { on: true, chartId: null } }
      scheduleSave(next)
      return next
    })
    return true
  }
  // ⭐ (owner 2026-12-19) every surface that draws "my chart" (a popup over this page included) writes
  // the main chart through THIS writer while the workspace is mounted: the board lives in memory here
  // and is autosaved, so a write to the layout pref behind its back would be overwritten (mainChartWriter.js).
  useEffect(() => registerMainChartWriter(writeMainChartSettings), [writeMainChartSettings])
  // What the cells draw, from the board IN MEMORY: the saved pref lags the autosave, and a cell edit read
  // back from it would snap back. The same object the widget holds (identity-stable for StockChart).
  // Lane Y4: the timeframe of the board's main chart (group A's, else the first chart's; the phone's default chart is
  // daily), for the member's place on their other devices ("NVDA 1D chart", lib/places.js via ChartsTitleSync).
  const placeTf = useMemo(() => {
    const charts = (layout?.widgets || []).filter((w) => w && w.type === 'chart')
    const main = charts.find((w) => (w.color || 'A') === 'A') || charts[0]
    return main?.opts?.tf || 'D'
  }, [layout?.widgets])
  const mainChartSource = useMemo(
    () => resolveOwnChartSettingsSource(layout, prefs?.charts_default_chart_widget ?? null),
    [layout, prefs?.charts_default_chart_widget],
  )
  // Whose changes the grid's are: the main chart's own Undo list, so one look has one list wherever it was edited.
  const mainChartId = useMemo(() => mainChartIdOf(layout, prefs?.charts_default_chart_widget ?? null),
    [layout, prefs?.charts_default_chart_widget])

  // Custom-Period Sort → Timeframe selector: force EVERY chart (base widget + any
  // chart wtab) to the chosen TF (D/W/M). ChartWidget derives its tf from opts.tf,
  // so writing opts.tf re-renders the chart at that timeframe; the user can still
  // switch it manually afterward. Composes with replay (cutoff is by date, TF-agnostic).
  const applyTfToCharts = useCallback((tf) => {
    if (!tf) return
    setLayout(prev => {
      let changed = false
      const withTf = (o) => ({ ...(o || {}), tf })
      const widgets = prev.widgets.map(w => {
        let nw = w
        if (w.type === 'chart') { nw = { ...nw, opts: withTf(nw.opts) }; changed = true }
        if (Array.isArray(w.wtabs) && w.wtabs.some(t => t?.type === 'chart')) {
          nw = { ...nw, wtabs: nw.wtabs.map(t => (t?.type === 'chart' ? { ...t, opts: withTf(t.opts) } : t)) }
          changed = true
        }
        return nw
      })
      if (!changed) return prev
      const next = { ...prev, widgets }
      scheduleSave(next)
      return next
    })
  }, [scheduleSave])

  // UCT Chart Themes → "All charts": reskin EVERY chart in the layout with a
  // theme's visual layer at once. Patches each chart widget's own settings blob
  // AND its extra chart tabs AND any chart widget-tabs (wtabs). The global
  // chart_settings blob is the SEED an un-customized surface inherits, so an
  // unedited widget keeps the user's indicators/timeframes/layout — only its look
  // changes. Same one-writer discipline as applyTfToCharts (goes through layout).
  const applyThemeToAllCharts = useCallback((rawTheme) => {
    if (!rawTheme) return
    // An app-mirrored chart theme (Graphite/Slate/Carbon/Navy…) uses the app SURFACE
    // as the chart canvas; other chart themes keep their own designed background.
    // ONE pure function (chartThemes.themeAllChartWidgets): UCT Agent's chart.applyThemeAll
    // computes exactly this result.
    const seed = mergeChartSettings(prefs.chart_settings)
    setLayout(prev => {
      const { widgets, layoutTheme } = themeAllChartWidgets(prev.widgets, rawTheme, seed)
      // Remember this as the default look for NEW chart widgets — stored ON THE LAYOUT
      // (not a global pref) so a theme picked here never leaks to another board. Set
      // even when no chart changed, so an empty layout remembers the pick for its first.
      const next = { ...prev, widgets, layoutTheme }
      scheduleSave(next)
      return next
    })
  }, [scheduleSave, prefs.chart_settings])
  applyThemeAllRef.current = applyThemeToAllCharts

  // Chart Settings → "Apply to all charts" (owner 11-16): THIS chart's look onto every other chart surface in the open
  // layout (base widgets, their chart tabs, chart widget-tabs) — never another layout, never the global chart_settings.
  // What "look" means is chartAppearance.js (symbol, timeframe, indicators, drawings, panes, compare symbols stay each
  // chart's own). ONE setLayout + the normal scheduleSave, so the board is dirty / saved exactly like a manual change.
  // Returns how many charts changed (the dialog says "Applied to N charts").
  const applyAppearanceAll = useCallback((source, settings) => {
    if (!source || !settings) return 0
    const seed = mergeChartSettings(prefs.chart_settings)
    const cur = layoutRef.current || layout
    const { count } = applyAppearanceToOtherCharts(cur.widgets, source, settings, seed)
    if (!count) return 0
    setLayout(prev => {
      const r = applyAppearanceToOtherCharts(prev.widgets, source, settings, seed)
      if (!r.count) return prev
      const next = { ...prev, widgets: r.widgets }
      scheduleSave(next)
      return next
    })
    return count
  }, [scheduleSave, prefs.chart_settings, layout])
  applyAppearanceAllRef.current = applyAppearanceAll

  // "All widgets": every widget in the layout — chart or not — adopts the theme.
  // Charts get the full chart skin; watchlist/scanner/theme-tracker/fundamentals/
  // breadth get their canvas + text + up/down + grid/tint; news/profile/alerts/
  // calendar/optionsflow/aisearch get canvas + text. Walks base widgets, their
  // chart tabs (inside patchWidgetOptsWithTheme), and widget-tabs (wtabs).
  const applyThemeToAllWidgets = useCallback((rawTheme) => {
    if (!rawTheme) return
    // A theme with an app twin uses that app theme's SURFACE as each widget's canvas, so the
    // widget's frame matches the site's, charts included, for every twin like Slate (themeWithAppSurface).
    // No twin = the designed background.
    const seed = mergeChartSettings(prefs.chart_settings)
    // The pref stamp below is the CURRENT app theme; a global-pref widget (Theme Tracker…) honors its
    // pref only when the stamp is the theme it was PLACED under, so re-place those widgets under it.
    const stamp = themeRef.current
    setLayout(prev => {
      const widgets = placeGlobalPrefWidgets(prev.widgets.map(w => {
        let nw = { ...w, opts: patchWidgetOptsWithTheme(w.type, w.opts, themeWithAppSurface(rawTheme), seed) }
        if (Array.isArray(w.wtabs)) {
          nw.wtabs = w.wtabs.map(t => (t && t.type ? { ...t, opts: patchWidgetOptsWithTheme(t.type, t.opts, themeWithAppSurface(rawTheme), seed) } : t))
        }
        return nw
      }), stamp)
      // Remember this as the layout's default look for EVERY new widget — stored ON THE
      // LAYOUT so it stays scoped to this board and never leaks to another.
      const next = { ...prev, widgets, layoutTheme: { id: rawTheme.id, scope: 'widgets' } }
      scheduleSave(next)
      return next
    })
    // GLOBAL-pref widgets (theme tracker / fundamentals / breadth / AI search) read a
    // single pref, not opts.settings — so per-widget patching can't reach them. Write
    // each present type's pref, mapping the theme over its current stored blob so the
    // widget's non-color prefs survive. Only touch a pref whose widget is on-screen —
    // computed from the live layout (NOT inside the setLayout updater, which runs
    // async, so the set would still be empty when this loop reads it).
    const cur = layoutRef.current || layout
    const presentTypes = new Set()
    for (const w of (cur.widgets || [])) {
      presentTypes.add(w.type)
      if (Array.isArray(w.wtabs)) for (const t of w.wtabs) if (t?.type) presentTypes.add(t.type)
    }
    for (const [type, key] of Object.entries(WIDGET_GLOBAL_PREF_KEYS)) {
      if (!presentTypes.has(type)) continue
      const base = parsePref(prefs?.[key], null) || {}
      // Stamp the app theme this apply was made under so it's honored on same-theme
      // widgets but a differently-themed new widget still follows its own app theme.
      setPref(key, JSON.stringify(tagAppTheme(mapThemeToWidgetSettings(base, themeWithAppSurface(rawTheme), type), stamp)))
    }
  }, [scheduleSave, prefs, setPref, layout])
  applyThemeAllWidgetsRef.current = applyThemeToAllWidgets

  // ── "Widgets match the chart" (owner 11-27) ───────────────────────────────
  // A LIVE link, where "All widgets" above is a one-time copy: while layout.matchChart
  // is on, every following widget is re-skinned whenever the lead chart's look changes
  // (or a widget is added, or one opts back in). matchChartLook.js decides who follows
  // and what changes; this effect only writes. Both writes are no-ops when nothing
  // differs, so the save this triggers cannot re-trigger it.
  const setMatchChart = useCallback((on, chartId = null) => {
    setLayout(prev => {
      const cur = prev.matchChart || null
      // No chart named (the switch was flipped from a widget's ⚙): keep the one already followed,
      // else pin today's top-left chart so the board doesn't change leads when charts move.
      const pinned = chartId != null ? String(chartId) : (cur?.chartId ?? leadChartId(prev, defaultChartWidgetRef.current))
      // Off is RECORDED ({ on: false }): with the link on by default, a missing record means on.
      const nextMc = on ? { on: true, chartId: pinned != null ? String(pinned) : null } : { on: false }
      if (JSON.stringify(cur) === JSON.stringify(nextMc)) return prev
      const next = { ...prev, matchChart: nextMc }
      scheduleSave(next)
      return next
    })
  }, [scheduleSave])
  setMatchChartRef.current = setMatchChart
  const matchChartLookTheme = useMemo(
    () => (matchChartOn(layout) ? leadChartLook(layout, mergeChartSettings(prefs.chart_settings), prefs.charts_default_chart_widget ?? null) : null),
    [layout, prefs.chart_settings, prefs.charts_default_chart_widget],
  )
  const matchChartSig = matchChartLookTheme ? JSON.stringify(matchChartLookTheme) : ''
  // Each global look pref is MERGED (setPrefMerged): only the look keys + the app-theme stamp
  // change, onto the freshest stored blob, so the widget's other settings (columns, fonts,
  // periods) can never be lost to a stale snapshot. One literal key per call site.
  const writeMatchedPref = (key, blob) => {
    if (typeof setPrefMerged !== 'function') return
    const look = (cur) => ({ ...(cur && typeof cur === 'object' ? cur : {}), ...pickLook(blob) })
    if (key === 'theme_tracker_settings') setPrefMerged('theme_tracker_settings', look)
    else if (key === 'fundamentals_settings') setPrefMerged('fundamentals_settings', look)
    else if (key === 'breadth_widget_settings') setPrefMerged('breadth_widget_settings', look)
    else if (key === 'aisearch_settings') setPrefMerged('aisearch_settings', look)
  }
  const matchPrefWrittenRef = useRef({})   // { prefKey: { sig, look, before } } — what the sync last wrote (look keys only)
  useEffect(() => {
    if (!matchChartLookTheme || prefsLoading || !hydratedRef.current) return
    const theme = matchChartLookTheme
    setLayout(prev => {
      if (!matchChartOn(prev)) return prev
      // globalPrefWrites stamps the current app theme: re-place the following global-pref widgets under it
      const widgets = placeGlobalPrefWidgets(applyLookToWidgets(prev.widgets, theme), themeRef.current, followsChart)
      if (widgets === prev.widgets) return prev
      const next = { ...prev, widgets }
      scheduleSave(next)
      return next
    })
    // Theme Tracker / Fundamentals / Breadth / AI Search keep their look in ONE pref, written
    // by their own ⚙ panels — so WidgetHost cannot see a member's colour edit there. Read it
    // here instead: a pref that moved away from what this sync last wrote (same chart look)
    // is the member's own pick, so that type steps out of the link rather than being reset.
    const writes = globalPrefWrites(layout.widgets, theme, (key) => parsePref(prefs?.[key], null), themeRef.current)
    const ownTypes = []
    for (const [type, key] of Object.entries(WIDGET_GLOBAL_PREF_KEYS)) {
      const last = matchPrefWrittenRef.current[key]
      // (`before` = the value our write replaced: still seeing it means the write has not landed yet)
      const nowLook = JSON.stringify(pickLook(parsePref(prefs?.[key], null)))
      if (writes[key] && last && last.sig === matchChartSig && last.look !== nowLook && last.before !== nowLook) ownTypes.push(type)
    }
    if (ownTypes.length) {
      setLayout(prev => {
        const mark = (t) => (t && ownTypes.includes(t.type) && !t.opts?.ownLook ? { ...t, opts: { ...(t.opts || {}), ownLook: true } } : t)
        const widgets = prev.widgets.map(w => {
          const nw = mark(w)
          return Array.isArray(nw.wtabs) ? { ...nw, wtabs: nw.wtabs.map(mark) } : nw
        })
        const next = { ...prev, widgets }
        scheduleSave(next)
        return next
      })
    }
    for (const [type, key] of Object.entries(WIDGET_GLOBAL_PREF_KEYS)) {
      if (!writes[key] || ownTypes.includes(type)) continue
      matchPrefWrittenRef.current[key] = {
        sig: matchChartSig,
        look: JSON.stringify(pickLook(writes[key])),
        before: JSON.stringify(pickLook(parsePref(prefs?.[key], null))),
      }
      writeMatchedPref(key, writes[key])
    }
    // The look signature + the board's shape are the triggers; `layout` itself changes on every drag.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchChartSig, prefsLoading, layout.widgets, prefs.theme_tracker_settings, prefs.fundamentals_settings, prefs.breadth_widget_settings, prefs.aisearch_settings])

  // ── "Open on Charts" deep link (/charts?sym=AMD&tf=15) ───────────────────
  // The reverse direction of the capture flow: a journal embed (or any other
  // surface) can point the workspace at what it is showing. Applied through
  // the authorities that already own these values — setGroupSym for the
  // ticker, applyTfToCharts for the timeframe — never by writing layout here,
  // so there stays ONE writer per value.
  // ⏳ Waits for hydration: prefs land a beat after mount and would otherwise
  // overwrite the applied symbol with the saved one (the same race the
  // groups-from-prefs one-shot exists for).
  // 🧹 Strips the params after applying, so a refresh is not a second
  // instruction fighting whatever the user changed since.
  // ⛔ Declared AFTER applyTfToCharts on purpose (it reads it).
  const deepLinkAppliedRef = useRef(false)
  // ⭐ X1: a link followed while ALREADY on /charts (a bell row, a push tap) is a new navigation: read the door again.
  const [linkNavKey, setLinkNavKey] = useState(null)
  const linkNavKeyRef = useRef(null)
  useEffect(() => {
    if (boardHidden || awayLive) { deepLinkAppliedRef.current = false; return }
    if (linkNavKey !== linkNavKeyRef.current) { linkNavKeyRef.current = linkNavKey; deepLinkAppliedRef.current = false }
    if (deepLinkAppliedRef.current || prefsLoading) return
    const link = readChartsLink(typeof window !== 'undefined' ? window.location.search : '')
    deepLinkAppliedRef.current = true
    if (!link) return
    if (link.symbol) setGroupSym('A', link.symbol, { fromEffect: true })
    if (link.tf) applyTfToCharts(link.tf)
    // ⭐ X1 / D3 (owner, 2026-12-20): a price-alert notification — highlight that alert's line and open its card.
    if (link.alert) setAlertSpotlight({ id: link.alert, sym: link.symbol })
    // X7: `sheet=<tracingId>` — that tracing sheet, through the Tracings panel's own switch (unknown id: ignored).
    if (link.sheet) { try { setActiveTracing(link.sheet) } catch { /* the sheet store refused: the chart as kept */ } }
    try {
      const rest = stripChartsLink(window.location.search)
      // ⭐ A1.3 (R4): keep `history.state` (the router's key/index) — `{}` wiped it.
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${rest}`)
    } catch { /* history unavailable — lingering params are harmless */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefsLoading, boardHidden, awayLive, linkNavKey])

  // Replace a whole widget object in place — used by the widget-level tab system,
  // which routes every tab add/close/select and per-active-tab color/opts edit
  // through one atomic swap (the reducer already computed the next widget). Keeps
  // the widget's grid position (x/y/w/h) since those live on the same object.
  const handleReplaceWidget = useCallback((id, nextWidget) => {
    setLayout(prev => {
      // Take the reducer's widget WHOLESALE (so closing the last tab, which drops
      // the wtabs/activeWtab keys entirely, actually clears them) but keep the LIVE
      // grid geometry from `prev` — the reducer computed from a render-time snapshot
      // that could be stale if a drag/resize landed in between.
      const widgets = prev.widgets.map(w => (
        w.id === id ? { ...nextWidget, x: w.x, y: w.y, w: w.w, h: w.h } : w
      ))
      const next = { ...prev, widgets: clampWidgetsToRows(widgets) }
      scheduleSave(next)
      return next
    })
  }, [scheduleSave])

  // Returns what became of the ask: 'refused' (the board said why), 'pending' (the placement preview is up, the member
  // decides) or 'placed'. (2026-12-28: `showIndicatorOnBoard` tells the member which.)
  const handleAddWidget = useCallback((type, seedOpts, { float = false, at = null, instant = false, place: slot = null, unlinkedSymbol = null } = {}) => {
    if (refuseIfBoardFull()) return 'refused'
    // `place` = an exact slot a caller already planned in EMPTY space (e.g. one cell of
    // planGroupPlacement, so a group of new widgets comes out equal). Honoured only if it
    // is inside the board and overlaps nothing right now; otherwise ignored, and the
    // normal placement below decides — a stale slot can never overlap or move anything.
    const freeSlot = (board) => {
      if (!slot || float || ![slot.x, slot.y, slot.w, slot.h].every(Number.isInteger)) return null
      if (slot.x < 0 || slot.y < 0 || slot.w < 1 || slot.h < 1 || slot.x + slot.w > COLS.lg || slot.y + slot.h > FIXED_ROWS) return null
      const hit = (board || []).some(w => w.x < slot.x + slot.w && slot.x < w.x + w.w && w.y < slot.y + slot.h && slot.y < w.y + w.h)
      return hit ? null : { x: slot.x, y: slot.y, w: slot.w, h: slot.h }
    }
    // Generate the id OUTSIDE the setLayout updater: StrictMode double-invokes the
    // updater, and floating needs the same id the layout committed — hoisting it
    // keeps both in lockstep (same reasoning as handlePopOutLayout below).
    const newId = `w-${type}-${Date.now()}`
    // `unlinkedSymbol` (a caller that already knows the ticker, e.g. the UCT Agent
    // building charts from a screen): the widget is born NOT LINKED ('N') on that
    // ticker — exactly the state a member reaches by picking N then searching — so
    // its first render loads that ticker, never the yellow group's or SPY's.
    // Seeded BEFORE the layout update so the widget never renders without it.
    const bornUnlinked = !!(unlinkedSymbol && !float)
    // Smart-placement: the ghost preview appears ONLY when placing the widget requires
    // resizing/moving an existing one (plan.mutations non-empty). When it fits in empty
    // space, fall through and place it immediately — no confirm step. (Float-on-create
    // and the instant/legacy paths below are unaffected; `instant` also skips the ghost
    // for programmatic prerequisite adds, e.g. Compare/Replay auto-opening a chart.)
    const plan = !float && SMART_PLACEMENT && !freeSlot(layoutRef.current?.widgets)
      ? planPlacement(layoutRef.current?.widgets || [], type, COLS.lg, FIXED_ROWS) : null
    // No widget can give up room: refused, the board stays as it is (a widget placed on top
    // of it would shove one off the bottom, out of reach). Before the symbol is saved below,
    // so a refused add leaves no N:<id> ticker behind.
    if (plan && !plan.place) { setBoardRefusal(BOARD_NO_ROOM); return 'refused' }
    if (bornUnlinked) setGroupSym(`N:${newId}`, String(unlinkedSymbol).toUpperCase())
    if (plan && !instant && plan.mutations && plan.mutations.length > 0) {
      setPendingAdd({ type, seedOpts: seedOpts ?? null, newId, place: plan.place, mutations: plan.mutations })
      return 'pending'
    }
    // else: fits in empty space → place immediately via the setLayout path below.
    setLayout(prev => {
      const color = bornUnlinked ? 'N' : pickWidgetColor(prev.widgets, groupSymsStore.get(), extraGroupsOnRef.current)
      const defaults = WIDGET_DEFAULTS[type]
      let widgets = prev.widgets
      let place
      const planned = freeSlot(prev.widgets)
      if (planned) {
        place = planned
      } else if (float) {
        // Float-on-create: it renders on TOP of the board, so it must NOT reshuffle
        // the grid (no findPlacement / reserveBottomStrip — those shrink the existing
        // charts to make room, which a floating overlay must never do). Its grid slot
        // is just a compact parking spot for when it's docked; the visible float size
        // comes from `at`, not this geometry.
        place = { x: 0, y: 0, w: defaults.w, h: defaults.h }
      } else if (SMART_PLACEMENT) {
        // Smart adaptive placement: drop the newcomer into the region whose family
        // it matches (chart→chart region, panel→sidebar rail), filling empty space
        // first and only resizing an existing widget as a fallback (50/50 split).
        // `mutations` are geometry changes to existing widgets (e.g. the chart that
        // shrinks to its top half so the new chart takes the bottom) — apply them
        // before adding the newcomer at `place`.
        const plan = planPlacement(prev.widgets, type, COLS.lg, FIXED_ROWS)
        if (!plan.place) return prev              // the board filled since the check above
        place = plan.place
        if (plan.mutations.length) {
          const byId = Object.fromEntries(plan.mutations.map(m => [m.id, m]))
          widgets = prev.widgets.map(w => (byId[w.id] ? { ...w, ...byId[w.id] } : w))
        }
      } else {
        // Legacy: first logical open spot (row-major scan), not column 0:
        // RGL vertical compaction preserves x, so a hardcoded x:0 stacks new
        // widgets below the left column and overflows. findPlacement shrinks the
        // widget toward its min size to squeeze into a smaller gap rather than
        // falling off-screen; it bottom-packs only when the grid is genuinely full.
        const fit = findPlacement(prev.widgets, defaults, COLS.lg, FIXED_ROWS)
        place = fit
        // Grid full → findPlacement returns y:Infinity (would land off the bottom).
        // Make room instead: reserve a full-width bottom strip (shrinks the chart /
        // whatever reaches the bottom UP so the newcomer sits below it, on-screen —
        // the "add fundamentals under the chart" case). Fall back to shrinking a
        // single widget (below-split of the tallest, then side-split of the widest).
        if (!Number.isFinite(fit.y) || fit.y + fit.h > FIXED_ROWS) {
          const needH = Math.max(defaults.minH || 3, Math.min(defaults.h, Math.floor(FIXED_ROWS / 2)))
          const room = reserveBottomStrip(prev.widgets, needH, COLS.lg)
            || splitToFit(prev.widgets, defaults, tallestOf(prev.widgets))
            || splitToSide(prev.widgets, defaults, widestOf(prev.widgets))
          if (room) { widgets = room.widgets; place = room.place }
          else { place = { x: 0, y: 0, w: defaults.w, h: defaults.h } }  // last resort (clamped below)
        }
      }
      // Stamp the app theme at placement so a theme-following widget freezes its
      // look here (WidgetHost/usePlacedTheme read opts.placedTheme). seedOpts wins
      // if it already carries a value.
      const newOpts = { placedTheme: themeRef.current, ...(seedOpts && typeof seedOpts === 'object' ? seedOpts : {}) }
      // A CHART widget placed on the LIGHT theme freezes into the light-canvas chart
      // default (the chart has its own settings system, not the themeFollow class path).
      // Dark placement keeps the current default (no stamp → the theme-invariant seed).
      if (type === 'chart' && themeRef.current === 'light' && !newOpts.settings) {
        newOpts.settings = chartDefaultsForTheme('light')
      }
      // Theme a new widget. Precedence: (1) THIS LAYOUT's own theme (from "Apply to All
      // widgets/charts" on this board) — the per-layout override; else (2) the chart
      // theme that MATCHES the CURRENT app theme, so a new widget always adopts whatever
      // app theme is active (light → light, graphite → graphite) unless this layout was
      // explicitly re-themed. themeNewWidgetOpts routes each type (chart -> full skin;
      // per-widget -> themed settings; global-pref -> its own default fn, tokens).
      let storedTheme = pickSeedTheme(prev.layoutTheme, type)
      if (!storedTheme) {
        let cid = appThemeToChartTheme(themeRef.current)
        const surf = appThemeSurface(themeRef.current)
        // Every widget themes under any app theme, incl. one with NO matching chart
        // theme (e.g. Carbon) or the default (null): a family default drives the
        // ink/up-down mapping; the canvas is overridden to the app surface below.
        if (!cid && surf) cid = surf.family === 'light' ? 'light' : 'graphite'
        // `appSurface` tells themeNewWidgetOpts this seed came from the app theme
        // (not an explicit gallery apply), so the widget uses the surface tone.
        if (cid) storedTheme = { id: cid, scope: 'widgets', appSurface: themeRef.current }
      }
      const newWidget = {
        id: newId,
        type, color,
        x: place.x, y: place.y, w: place.w, h: place.h,
        opts: themeNewWidgetOpts(type, newOpts, storedTheme, mergeChartSettings(prefs.chart_settings)),
      }
      const next = { ...prev, widgets: clampWidgetsToRows([...widgets, newWidget]) }
      scheduleSave(next)
      return next
    })
    // Float-on-create: the widget keeps its real grid slot (so Dock snaps it back)
    // but renders as a floating panel until docked. `at` (the right-click point)
    // seeds a small panel that lands under the cursor — clamped on-screen.
    if (float) {
      setFloatingWidgetIds(prev => (prev.includes(newId) ? prev : [...prev, newId]))
      const SPAWN_W = 360, SPAWN_H = 420
      const x = at ? Math.max(8, Math.min(at.x, window.innerWidth - SPAWN_W - 8)) : null
      const y = at ? Math.max(56, Math.min(at.y, window.innerHeight - SPAWN_H - 8)) : null
      setFloatSpawns(prev => ({ ...prev, [newId]: { w: SPAWN_W, h: SPAWN_H, x, y } }))
    }
    return 'placed'
  }, [scheduleSave, groupSymsStore, refuseIfBoardFull, setGroupSym])
  // Expose the float-on-create path to the workspace context (a chart's right-click
  // "Add widget" submenu). Assigned here now that handleAddWidget exists.
  floatNewWidgetRef.current = (type, at, seed) => handleAddWidget(type, seed, { float: true, at })
  // (2026-12-28) "Show on my board": one indicator output into a My Indicators widget (`planBoardPin` decides where),
  // adding the widget when the board has none with room. Answers the outcome, for the caller to say.
  showIndicatorOnBoardRef.current = (key) => {
    const plan = planBoardPin(layoutRef.current?.widgets, key)
    if (plan.how === PIN_ADDED) {
      wsOptsFor(plan.tabId === BASE_TAB ? plan.id : `${plan.id}~${plan.tabId}`, plan.opts)
      return PIN_ADDED
    }
    if (plan.how !== PIN_NEW) return plan.how
    const got = handleAddWidget('indicators', plan.seed)
    return got === 'placed' ? PIN_NEW : (got === 'pending' ? PIN_CONFIRM : PIN_REFUSED)
  }

  // Legacy-door widget seeding: /theme-tracker and /watchlists redirect here
  // with ?ensure=<type> (LegacyRedirect.jsx) because Theme Tracker / Watchlists
  // are reachable ONLY as a widget inside /charts. Without this, a member whose
  // saved workspace lacks that widget would land on a board missing the very
  // thing the door promised.
  // ⏳ Waits for hydration — same race the deep-link effect above guards
  // against: prefs land a beat after mount, and seeding onto DEFAULT_LAYOUT
  // before the real saved layout arrives would just get overwritten.
  // ✅ Idempotent: runs once per mount (`ensureWidgetAppliedRef`) and checks
  // the CURRENT layout for the widget type before adding — a re-render or a
  // repeat visit through the same door never adds a second one.
  //
  // ⛔⛔ THIS SEED IS STILL CLOBBERED FOR A BRAND-NEW USER, AND THE GATE BELOW
  // CANNOT FIX IT. A `|| templatesLoading` was added here and then REVERTED
  // after it was disproved by experiment: with `?ensure=news` (a real registry
  // type deliberately absent from UCT_DEFAULT_LAYOUT, so unlike the shipped
  // `?ensure=themes` test it can actually discriminate) the seeded widget is
  // GONE both with and without it — byte-identical behaviour, a pure no-op that
  // bought only an extra dependency. Waiting for templates makes BOTH effects
  // fire on the same commit, and the LATER one wins, so sitting above the
  // wholesale default-layout effect means being overwritten BY it, not before
  // it. ⛔ Today the seed survives only because UCT_DEFAULT_LAYOUT happens to
  // contain the two widget types the live doors ask for. THE REAL FIX belongs
  // in that default-layout effect — it must not overwrite a layout an ensure
  // has already seeded. Deferred, with the reasoning, in
  // docs/superpowers/specs/2026-08-30-dashboard-session-cockpit-design.md.
  const ensureWidgetAppliedRef = useRef(false)
  useEffect(() => {
    // A workspace kept alive behind another page comes back through this door too, so a URL that
    // arrives on the return is read the same way a fresh mount reads it.
    if (boardHidden || awayLive) { ensureWidgetAppliedRef.current = false; return }
    if (ensureWidgetAppliedRef.current || prefsLoading) return
    ensureWidgetAppliedRef.current = true
    const want = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '').get('ensure')
    if (!want) return
    if (layoutRef.current?.widgets?.some(w => w.type === want)) return
    handleAddWidget(want, undefined, { instant: true })
  }, [prefsLoading, handleAddWidget, boardHidden, awayLive])


  // Commit a pending smart-placement add (Place / Enter / click the ghost). Mirrors
  // the immediate add path: apply the previewed resizes to existing widgets, then add
  // the newcomer at the previewed slot. Reads the pending add from a ref so the
  // setLayout updater stays pure (StrictMode-safe; the id was fixed at preview time).
  const commitPendingAdd = useCallback(() => {
    const cur = pendingAddRef.current
    if (!cur) return
    // The ghost was offered while the board had room; something else may have filled it since.
    if (refuseIfBoardFull()) { setPendingAdd(null); return }
    setLayout(prev => {
      const color = pickWidgetColor(prev.widgets, groupSymsStore.get(), extraGroupsOnRef.current)
      let widgets = prev.widgets
      if (cur.mutations && cur.mutations.length) {
        const byId = Object.fromEntries(cur.mutations.map(m => [m.id, m]))
        widgets = prev.widgets.map(w => (byId[w.id] ? { ...w, ...byId[w.id] } : w))
      }
      const newOpts = { placedTheme: themeRef.current, ...(cur.seedOpts && typeof cur.seedOpts === 'object' ? cur.seedOpts : {}) }
      if (cur.type === 'chart' && themeRef.current === 'light' && !newOpts.settings) {
        newOpts.settings = chartDefaultsForTheme('light')
      }
      // Same precedence as handleAddWidget: layout theme -> legacy global -> app-theme match.
      let storedTheme = pickSeedTheme(prev.layoutTheme, cur.type)
      if (!storedTheme) {
        let cid = appThemeToChartTheme(themeRef.current)
        const surf = appThemeSurface(themeRef.current)
        // Every widget themes under any app theme, incl. one with NO matching chart
        // theme (e.g. Carbon) or the default (null): a family default drives the
        // ink/up-down mapping; the canvas is overridden to the app surface below.
        if (!cid && surf) cid = surf.family === 'light' ? 'light' : 'graphite'
        // `appSurface` tells themeNewWidgetOpts this seed came from the app theme
        // (not an explicit gallery apply), so the widget uses the surface tone.
        if (cid) storedTheme = { id: cid, scope: 'widgets', appSurface: themeRef.current }
      }
      const newWidget = {
        id: cur.newId,
        type: cur.type, color,
        x: cur.place.x, y: cur.place.y, w: cur.place.w, h: cur.place.h,
        opts: themeNewWidgetOpts(cur.type, newOpts, storedTheme, mergeChartSettings(prefs.chart_settings)),
      }
      const next = { ...prev, widgets: clampWidgetsToRows([...widgets, newWidget]) }
      scheduleSave(next)
      return next
    })
    setPendingAdd(null)
  }, [groupSymsStore, scheduleSave, refuseIfBoardFull])
  const cancelPendingAdd = useCallback(() => setPendingAdd(null), [])
  // Ghost-mode arrows: move the pending widget one slot in a direction (recomputing
  // its place + the widgets it displaces) before the user commits with Place.
  const handleNudge = useCallback((dir) => {
    setPendingAdd(cur => {
      if (!cur) return cur
      const next = nudgePlan(layoutRef.current?.widgets || [], cur, dir, COLS.lg, FIXED_ROWS)
      return next ? { ...cur, place: next.place, mutations: next.mutations, anchor: next.anchor } : cur
    })
  }, [])

  // Tools → Compare Symbols: overlay other tickers' % on the active chart. If no
  // chart widget is open, auto-open one first (it registers its API on mount and
  // the panel picks it up). Then open the floating panel.
  const openCompare = useCallback(() => {
    if (!layout.widgets.some(w => w.type === 'chart')) handleAddWidget('chart', undefined, { instant: true })
    setCompareOpen(true)
  }, [layout, handleAddWidget])
  // The panel's own close (its ×, Escape) — UCT Agent's compare.openView Undo closes it the same way.
  const closeCompare = useCallback(() => { setCompareOpen(false); setCompareIntent(null); setCompareTab(null) }, [])

  // UCT RS Phase 3, unit 3-12: a `uct:compare-open` window event (unit 3-09's "see the rotation"
  // link) opens the panel, on the tab it names. The panel listens too, for an open while it is up.
  // Desktop only: the phone shell mounts no Compare panel, so the event is ignored there.
  const openCompareRef = useRef(openCompare)
  openCompareRef.current = openCompare
  const isMobileRef = useRef(isMobile)
  isMobileRef.current = isMobile
  useEffect(() => {
    const onOpen = (e) => {
      if (routeHiddenRef.current) return   // (2026-11-30) kept behind another page: the compare door answers nothing
      if (isMobileRef.current) return
      setCompareIntent(e?.detail || null)
      openCompareRef.current()
    }
    window.addEventListener(COMPARE_OPEN_EVENT, onOpen)
    return () => window.removeEventListener(COMPARE_OPEN_EVENT, onOpen)
  }, [])

  // Tools → Replay Mode. Auto-adds a chart if none exists (like openCompare), then opens
  // the dialog. `startReplay` sets the shared cutoff + switches every chart to the chosen
  // timeframe (deep intraday is fetched date-anchored via the chart's ?to= path).
  const openReplay = useCallback(() => {
    if (!layout.widgets.some(w => w.type === 'chart')) handleAddWidget('chart', undefined, { instant: true })
    setReplayOpen(true)
  }, [layout, handleAddWidget])
  const startReplay = useCallback((cutoffIso, tf) => {
    setReplayCutoff(cutoffIso || null)
    if (tf) applyTfToCharts(tf)
    setReplayOpen(false)
  }, [applyTfToCharts, setReplayCutoff])
  const exitReplayMode = useCallback(() => { setReplayCutoff(null); setStartMarker(null); setReplayOpen(false); setReplayArmPick(false) }, [setReplayCutoff])
  startReplayAtRef.current = (iso) => startReplay(iso || null)
  openReplayRef.current = openReplay
  // "Pick on chart": close the dialog + arm the drag so the chart is visible to click on.
  const armReplayPick = useCallback(() => { setReplayOpen(false); setReplayArmPick(true) }, [])

  // Custom-Period Sort → Sort: the config popover's own write, ONE function shared with UCT Agent (periodSort.run). Opens
  // the floating results panel for [start, end] (YYYYMMDD) and `group`; sets or CLEARS the shared Replay cutoff (End date)
  // and the start marker exactly as the popover always has; switches every chart to `tf` only when one is given (the
  // popover always gives one; the Agent never does).
  const runPeriodSort = useCallback((start, end, replay, group, tf, markStart) => {
    setPeriodSortPanel({ start, end, group: group || null })
    // Replay: cut every linked chart off at the End date (ISO). Off = clear it.
    const s = String(end)
    setReplayCutoff(replay ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : null)
    // Mark start date on every chart: gold vertical line ('line') or gold start
    // candle ('candle'). 'off' → no marker.
    const st = String(start)
    setStartMarker(markStart && markStart !== 'off' ? `${st.slice(0, 4)}-${st.slice(4, 6)}-${st.slice(6, 8)}` : null)
    if (markStart === 'line' || markStart === 'candle') setStartMarkerStyle(markStart)
    // Timeframe: switch every chart to the chosen D/W/M (composes with replay).
    applyTfToCharts(tf)
  }, [applyTfToCharts, setReplayCutoff])
  // Custom-Period Sort → dock the floating results as a real grid widget (carrying the
  // highlighted range), or fold it into an existing widget as a Period-Sort tab.
  // Returns the new widget's id (UCT Agent's periodSort.dock reads it back and its Undo removes exactly it).
  const handleDockPeriodSort = useCallback((start, end, group = null, linkColor = null, look = null) => {
    setPeriodSortPanel(null)
    const id = `w-periodsort-${Date.now()}`
    setLayout(prev => {
      const defaults = WIDGET_DEFAULTS.periodsort
      const fit = findPlacement(prev.widgets, defaults, COLS.lg, FIXED_ROWS)
      let widgets = prev.widgets
      let place = fit
      // If the normal placement would land off-screen (grid full), open room by splitting
      // an existing widget. Prefer putting the sort to the LEFT of the WIDEST widget (a
      // full-screen chart) so it sits beside the chart at full height; then fall back to a
      // below-split of a non-chart widget, then any widget.
      if (fit.y + fit.h > FIXED_ROWS) {
        const tallestOf = (arr) => arr.reduce((a, b) => (!a || b.h > a.h ? b : a), null)
        const widestOf = (arr) => arr.reduce((a, b) => (!a || b.w > a.w ? b : a), null)
        const nonChart = prev.widgets.filter(w => w.type !== 'chart')
        const split = splitToSide(prev.widgets, defaults, widestOf(prev.widgets))
          || splitToFit(prev.widgets, defaults, tallestOf(nonChart))
          || splitToFit(prev.widgets, defaults, tallestOf(prev.widgets))
        if (split) { widgets = split.widgets; place = split.place }
      }
      const color = linkColor || pickWidgetColor(widgets, groupSymsStore.get(), extraGroupsOnRef.current)
      const newWidget = {
        id,
        type: 'periodsort', color,
        x: place.x, y: place.y, w: place.w, h: place.h,
        opts: { start, end, group: group || null, ...look },
      }
      const next = { ...prev, widgets: clampWidgetsToRows([...widgets, newWidget]) }
      scheduleSave(next)
      return next
    })
    return id
  }, [scheduleSave, groupSymsStore])
  const handlePeriodSortToTab = useCallback((widgetId, start, end, group = null, look = null) => {
    setPeriodSortPanel(null)
    setLayout(prev => {
      const target = prev.widgets.find(w => w.id === widgetId)
      if (!target) return prev
      const nextWidget = addWidgetTab(target, { type: 'periodsort', color: 'N', opts: { start, end, group: group || null, ...look } })
      const next = { ...prev, widgets: prev.widgets.map(w => w.id === widgetId ? { ...nextWidget, x: w.x, y: w.y, w: w.w, h: w.h } : w) }
      scheduleSave(next)
      return next
    })
  }, [scheduleSave])

  const [savedFlash, setSavedFlash] = useState(false)
  const savedFlashTimerRef = useRef(null)
  const flashSaved = useCallback(() => {
    setSavedFlash(true)
    if (savedFlashTimerRef.current) clearTimeout(savedFlashTimerRef.current)
    savedFlashTimerRef.current = setTimeout(() => setSavedFlash(false), 1600)
  }, [])

  // ── Named layout templates (prebuilt + personal) ──
  const auth = useAuth()
  const { user, addressSpaceEnabled } = auth
  const isAdmin = user?.role === 'admin'
  const { global: globalLayouts, mine: myLayouts, saveLayout, renameLayout, deleteLayout, adoptRow: adoptLayoutRow, refresh: refreshLayouts, isLoading: templatesLoading } = useChartLayouts()
  templatesRef.current = [...(globalLayouts || []), ...(myLayouts || [])]

  const [, setOpenMenuOpen] = useState(false)  // menu now nested under Layouts ▾
  const [, setSaveMenuOpen] = useState(false)  // nested under Layouts ▾
  // Which template's ✕ is awaiting delete confirmation (id), or null.
  const [confirmDeleteId, setConfirmDeleteId] = useState(null)
  // Auto-save must not fire while a layout is being SWITCHED. applyTemplate
  // replaces the board and the active-template pref in the same tick, but they
  // reach this component through different paths (React state vs the SWR prefs
  // cache); if the board landed first, the auto-save would see "active = the OLD
  // layout, board = the NEW one" and write the new arrangement into the old row.
  // A short suppression window makes that ordering irrelevant.
  const suppressAutoSaveUntilRef = useRef(0)
  const suppressAutoSave = useCallback(() => { suppressAutoSaveUntilRef.current = Date.now() + 1500 }, [])

  // Assigned during render, far below, once handleSaveLayout and the dirty flag
  // exist. Every path that REPLACES the board calls this first: a debounced save
  // that has not fired yet must be completed before the board it belongs to is
  // gone, or the edit is lost. That is exactly what "added a widget, switched two
  // seconds later, came back and it was missing" was.
  const flushNamedSaveRef = useRef(null)

  const [saveAsName, setSaveAsName] = useState('')
  const [saveAsScope, setSaveAsScope] = useState('user')  // 'user' | 'global' (admin)
  const [saveErr, setSaveErr] = useState('')

  // ── TERM-021 read-new: a board change is ONE write while the document is armed ──
  //
  // A template apply, New Layout and UCT Default each replace the whole board: six to
  // ten preference writes plus the Watchlist columns in localStorage, with no
  // transaction. `build(setPref, setWatchlistColumns)` DESCRIBES that change by making
  // those writes against a recorder (boardDocument.js); `commitBoard` then runs it
  //   * DARK: `applyLocal()` and the recorded writes replayed through the real setPref
  //     and localStorage, in the same order with the same values — synchronously,
  //     exactly as the board did before this existed;
  //   * ARMED: as ONE compare-and-set document write. The board switches only once the
  //     server has it, so what the member sees is what is stored. A 409 re-reads and
  //     says so; it never retries and never falls back to the per-key writes (that
  //     would be the silent overwrite the compare-and-set refuses). A 404 means the
  //     store went dark mid-session: the per-key path, which is correct dark.
  // ⛔ The build callbacks name their parameter `setPref` ON PURPOSE: every write stays
  // a literal-key setPref call, which is what the key-set rails
  // (`test_the_key_set_is_exactly_what_the_workspace_writes`, the persistence census,
  // `serializeLayout`'s bypass rail) read.
  const workspaceNoticeRef = useRef(null)   // assigned where showWorkspaceNotice is declared
  // (2026-11-28) a kept show's preference + document writes, waiting for its first paint: flushed by that paint, the next
  // board switch, a hidden or leaving page, or an unmount (each flush runs once)
  const deferredCommitRef = useRef(null)
  const flushDeferredCommit = useCallback(() => { const f = deferredCommitRef.current; if (f) f() }, [])
  // the dock's active tab while a kept show's pointer write waits (the dock lights the new tab in the click's commit)
  const [dockActiveOverride, setDockActiveOverride] = useState(null)
  // ⭐ a layout change not yet written holds the quiet reload (lib/quietReload.js): the reload must come back to the layout
  // the member left. Here: the linked symbols' save (up to 1.5 s out during a scan), a kept show's commit, a board write in
  // flight. (The layout's own debounce, 0.5 + 3 s at most, is covered by the reload's 30 s input settle, and its POST by
  // the preference writes it counts: `saveTimerRef` keeps the id of a timer that already fired, so it cannot say.)
  useEffect(() => addReloadCheck(() => ((groupsSaveTimerRef.current || deferredCommitRef.current
    || boardCommitInFlightRef.current) ? 'a layout being saved' : null)), [])
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') flushDeferredCommit() }
    window.addEventListener('pagehide', flushDeferredCommit)
    document.addEventListener('visibilitychange', onHide)
    return () => {
      window.removeEventListener('pagehide', flushDeferredCommit)
      document.removeEventListener('visibilitychange', onHide)
      flushDeferredCommit()
    }
  }, [flushDeferredCommit])
  const commitBoard = useCallback(async ({ build, applyLocal, onCommitted, keptShow = false, pressSettled = false }) => {
    // (2026-11-28) a switch inside an earlier kept show's wait applies that commit first: board writes stay in order
    flushDeferredCommit()
    // the member this commit is for, begun before the document write's await: every branch after
    // it (the per-key fallback after a 'dark' answer above all) exits when another member signed in
    // meanwhile. The fallback replays synchronously right after that check, so each setPref begins
    // its own operation for the same member.
    const op = beginPrefsOp()
    const steps = recordBoardWrites(build)
    // (review of #3717) this commit writes the linked tickers: a held save of the board's older ones must not land after it
    const droppedGroupsSave = steps.some((s) => s.kind === 'pref' && s.key === 'charts_workspace_groups') ? dropPendingGroupsSave() : null
    const defer = !!keptShow && keptShowMayDeferPrefs(steps, prefsRef.current)
    const pointerStep = steps.find((s) => s.kind === 'pref' && s.key === 'charts_active_template')
    const showPointer = () => { if (pointerStep) setDockActiveOverride(parsePref(pointerStep.serialized, null)) }
    // run `fn` after the show's first paint, or at the first flush before it
    const afterShow = (fn) => {
      let done = false
      const flush = () => {
        if (done) return
        done = true
        if (deferredCommitRef.current === flush) deferredCommitRef.current = null
        fn()
      }
      deferredCommitRef.current = flush
      afterFirstPaint(flush)
    }
    const legacy = () => {
      applyLocal()
      replayBoardWrites(steps, setPref)
      onCommitted?.()
    }
    if (!isWorkspaceDocArmed()) {
      if (defer) {
        showPointer()
        applyLocal()
        afterShow(() => { replayBoardWrites(steps, setPref); setDockActiveOverride(null); onCommitted?.() })
        return 'legacy'
      }
      legacy(); return 'legacy'
    }
    // A pending autosave belongs to the board being replaced, and landing now would
    // move the head under this write.
    if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null }
    // ⭐ OWNER 11-17 — A LAYOUT SWITCH IS INSTANT. It used to wait for three round trips (head read,
    // write, preferences re-read) before the board changed. Now the board and the preference cache
    // the new widgets read switch AT ONCE (the cache only: nothing is posted from here), and the
    // one document write follows. A write that fails puts back exactly what was on screen.
    const keys = [...new Set(steps.filter(s => s.kind === 'pref').map(s => s.key))]
    const beforePrefs = Object.fromEntries(keys.map(k => [k, prefsRef.current?.[k]]))
    const beforeLayout = layoutRef.current
    const beforeOrigin = boardOriginRef.current
    // the board in front before this switch: a put-back is a switch back to it (the kept board, keep-alive on)
    const back = { user: true, key: currentBoardRef.current.key ?? dockActiveIdRef.current }
    let beforeCols = null
    try { beforeCols = localStorage.getItem('uct.watchlist.cols') } catch { /* storage off */ }
    const putColsBack = () => { try { if (beforeCols == null) localStorage.removeItem('uct.watchlist.cols'); else localStorage.setItem('uct.watchlist.cols', beforeCols) } catch { /* storage off */ } }
    const seq = ++boardCommitSeqRef.current
    boardCommitInFlightRef.current = true
    // pending: the document write below carries them; until it answers no read may put the old values back
    const mergeSteps = () => { for (const s of steps) if (s.kind === 'pref') mergeIntoPreferenceCache(s.key, s.serialized, op, { pending: true }) }
    // a kept show: the board first; its cache merges and document write after its first paint (the gate below)
    let openGate = null
    const gate = defer ? new Promise((res) => { openGate = res }) : null
    if (!defer) mergeSteps()
    applyColumnsSteps(steps)
    if (defer) showPointer()
    applyLocal()
    if (defer) afterShow(() => { mergeSteps(); setDockActiveOverride(null); openGate() })
    loadedFromPrefsRef.current = true
    // ⛔ ONE WRITE AT A TIME. Clicking through tabs queues writes; each reads the head only after
    // the previous one landed, so quick switching can never answer 409 against itself.
    const prior = boardCommitChainRef.current
    let r
    const patch = boardDocumentPatch(steps)
    const run = prior.then(() => gate).then(() => commitBoardDocument(patch)).then((x) => { r = x }, () => { r = { status: 'failed' } })
    boardCommitChainRef.current = run
    await run
    settlePreferenceWrites(keys)   // answered (any outcome): a read that begins now holds the server's values
    const latest = seq === boardCommitSeqRef.current
    if (latest) boardCommitInFlightRef.current = false
    // another member signed in meanwhile: nothing of this write is theirs, so the board goes back
    if (op.stale()) { if (latest) { putColsBack(); boardOriginRef.current = beforeOrigin; switchLayout(beforeLayout, back) } return 'stale' }
    if (r.status === 'dark') { legacy(); return 'legacy' }
    if (r.status === 'applied') {
      // (review-6508 #1) the applied values are this window's base at once: its next save names the apply's version, and
      // a refusal re-read never reads this window's own board as replaced elsewhere (whether or not the re-read lands)
      if (!op.stale()) noteBoardCommitted(patch, r.body?.version)
      onCommitted?.()
      // the board is already on screen; this re-read only adopts the server's revision
      if (latest) refreshPreferences()
      return 'applied'
    }
    // A later switch already replaced this board: its own write decides what stays.
    if (!latest) return r.status === 'conflict' ? 'conflict' : 'failed'
    if (r.status === 'conflict') {
      const fresh = await refreshPreferences()
      const current = fresh ? parseLayout(fresh.charts_workspace_layout) : null
      putColsBack()
      // the board is re-seeded from the preferences just read: their pointer is its origin (or the one before)
      boardOriginRef.current = current ? (parsePref(fresh?.charts_active_template, null)?.id ?? null) : beforeOrigin
      switchLayout(current || beforeLayout, back)
      // (review-6531 F1) what was redrawn from the answer: the layout and its pointer, never the linked symbols
      if (current) seedBoard({ charts_workspace_layout: fresh.charts_workspace_layout, charts_active_template: fresh.charts_active_template })
      workspaceNoticeRef.current?.('Your board changed in another tab or window before this could be applied, so nothing was changed. Try again.')
      return 'conflict'
    }
    // failed: put back exactly what was on screen before the switch
    for (const k of keys) mergeIntoPreferenceCache(k, beforePrefs[k] === undefined ? undefined : (typeof beforePrefs[k] === 'string' ? beforePrefs[k] : JSON.stringify(beforePrefs[k])), op)
    putColsBack()
    boardOriginRef.current = beforeOrigin
    switchLayout(beforeLayout, back)
    // ⛔ (third review, R3) the caller settled a timeframe press into the board before this switch and armed no save
    // (the switch owned it). The board is back on screen with the press: its save is armed now. Only here: after a
    // conflict or another member's sign-in the board on screen is not what the server holds, and a save would write
    // the old board over it.
    if (pressSettled && hydratedRef.current) scheduleSave(beforeLayout)
    // ...and the ticker save this commit dropped is the old board's again (only here, for the same reason)
    restoreDroppedGroupsSave(droppedGroupsSave)
    workspaceNoticeRef.current?.('That did not go through, and your board was not changed. Try again in a moment.')
    return 'failed'
  }, [setPref, switchLayout, flushDeferredCommit, scheduleSave, dropPendingGroupsSave, restoreDroppedGroupsSave, seedBoard])

  // Apply a saved/prebuilt layout: restore the arrangement (+ its color-group
  // tickers) and persist so it sticks across refreshes. Runs through parseLayout
  // so any older-shaped template is normalized to the current grid.
  const applyTemplate = useCallback((tpl, { skipFlush = false, fromTab = false } = {}) => {
    if (!tpl?.layout?.widgets) return
    // TERM-001: a saved layout larger than the bound may not replace a smaller board (the
    // server refuses the same write). The saved layout itself is untouched in its store.
    const tplCount = boardWidgetCount(tpl.layout)
    if (!boardMayBecome(tplCount, boardWidgetCount(layoutRef.current))) {
      setBoardRefusal(boardLayoutRefusalSentence(tplCount))
      return
    }
    // COV-06: a version-history restore of the OPEN layout must not flush the
    // board on screen into it first — that would save the replaced board over
    // the restore it is about to show.
    const pressSettled = settleTfPresses()   // (N2) before the leaving layout is saved
    if (!skipFlush) flushNamedSaveRef.current?.()
    userRemovedRef.current = false
    suppressAutoSave()
    // PREBUILT (global-scope) templates are LOCKED: opening one must reset EVERY
    // per-user override so nothing from the previously-open layout — theme, chart
    // styling, watchlist columns, volume-pane height — carries over. Personal
    // templates keep the current styling (they don't force a reset).
    const isPrebuilt = (tpl.scope || 'user') === 'global'
    // Switch the ARRANGEMENT only — keep whatever tickers are currently loaded in
    // each color group. A template must not swap the stock you're looking at.
    // parseLayout keeps extra fields (`...parsed`), so pull chartSettings OUT of
    // the board layout — it belongs in the chart_settings pref, not the
    // charts_workspace_layout arrangement blob.
    const { chartSettings, watchlistSettings, themeTrackerSettings, fundamentalsSettings, breadthSettings, watchlistColumns, ...boardLayout } = parseLayout(tpl.layout) || tpl.layout
    commitBoard({
      pressSettled,
      // (review of #3117) a dock TAB return shows a board as it was left; an explicit open of a PREBUILT (locked, scope
      // 'global') layout from the menu shows it PRISTINE (a fresh mount of the template)
      // (2026-11-28) the test switchLayout makes for a kept show: a member switch to a kept board of this key
      keptShow: keepAliveOnRef.current && !(isPrebuilt && !fromTab) && (currentBoardRef.current?.key ?? dockActiveIdRef.current) != null
        && String(currentBoardRef.current?.key ?? dockActiveIdRef.current) !== String(tpl.id) && !!keptBoardFor(keptBoardsRef.current, tpl.id, boardLayout),
      applyLocal: () => { boardOriginRef.current = tpl.id; switchLayout(boardLayout, { user: true, key: tpl.id, fresh: isPrebuilt && !fromTab }); setOpenMenuOpen(false) },
      onCommitted: () => { setOpenMenuOpen(false); flashSaved() },
      build: (setPref, setWatchlistColumns) => {
        // (2026-11-28) a return to a kept board shows the board as it was left: the stored board is that one
        const reused = keepAliveOnRef.current && !(isPrebuilt && !fromTab) ? keptBoardFor(keptBoardsRef.current, tpl.id, boardLayout) : null
        setPref('charts_workspace_layout', serializeLayout(reused ? reused.layout : boardLayout))
        // Restore the template's WIDGET appearance blobs (or defaults for a prebuilt/older
        // template that carries none) so a locked/prebuilt template never inherits the
        // user's personal widget styling. Watchlist / Theme Tracker / Fundamentals all
        // follow the same rule.
        // Defaults are the APP-THEME-MATCHED look (graphite → graphite), not the raw
        // theme-blind blob — otherwise a template with no styling stamps #0e0f0d and the
        // widget stops matching the app theme.
        setPref('watchlist_settings', JSON.stringify(watchlistSettings || WATCHLIST_DEFAULTS))
        setPref('theme_tracker_settings', JSON.stringify(themeTrackerSettings || themeTrackerDefaultsForTheme(themeRef.current)))
        setPref('fundamentals_settings', JSON.stringify(fundamentalsSettings || fundamentalsDefaultsForTheme(themeRef.current)))
        setPref('breadth_widget_settings', JSON.stringify(breadthSettings || breadthDefaultsForTheme(themeRef.current)))
        // Watchlist COLUMN config (added columns / widths / order — localStorage, not a
        // pref) rides the template too: owner-reported bug — added columns vanished after
        // switching layouts and back, because Save captured them nowhere and opening a
        // prebuilt wiped the localStorage key. Widgets remount on layout switch (new
        // widget ids), so they re-read this key on mount.
        if (watchlistColumns && typeof watchlistColumns === 'object') {
          setWatchlistColumns(watchlistColumns)
        } else if (isPrebuilt) {
          setWatchlistColumns(null)
        }
        // Restore the chart settings the template was saved with, if it has them. A
        // PREBUILT template that carries none resets to the frozen default (never inherit
        // the previous layout's chart styling); a personal arrangement-only template
        // leaves the current settings untouched.
        if (chartSettings) {
          setPref('chart_settings', chartSettings)
        } else if (isPrebuilt) {
          setPref('chart_settings', uctDefaultChartSettings())
        }
        if (isPrebuilt) {
          // Wipe the standalone per-user overrides so a prebuilt layout always opens
          // clean: theme (e.g. TSDR Sunset), volume-pane height. (Watchlist columns
          // are handled by the watchlistColumns conditional above — restore when the
          // template carries them, wipe when a prebuilt carries none.)
          setPref('charts_theme', 'default')
          setPref('charts_vol_pane_pct', '')
        }
        // Remember which named template is now open, so "Save current arrangement"
        // can update THIS template in place with later edits. Persisted so the link
        // survives a refresh.
        setPref('charts_active_template', JSON.stringify({ id: tpl.id, name: tpl.name, scope: tpl.scope || 'user' }))
      },
    })
  }, [commitBoard, flashSaved, suppressAutoSave, switchLayout])

  // Terminal-grade property 3, "saved things become names, and names are
  // addresses" — opens a specific saved board directly from a URL, the same
  // one-shot-then-strip shape as the sym/tf deep link above (chartDeepLink.js),
  // kept separate from that module since it's a different concern (opening a
  // saved BOARD, not applying a symbol/timeframe instruction to whatever board
  // is already open).
  //
  // Two forms:
  //   ?openLayout=<id>  — one of MY OWN or a GLOBAL (prebuilt) layout, looked
  //                       up in the lists already loaded by useChartLayouts.
  //   ?openShared=<tok> — someone else's layout, fetched by share token via
  //                       GET /api/charts/layouts/shared/{token}.
  // Waits on templatesLoading the same way the deep-link effect waits on
  // prefsLoading — applying against an empty myLayouts/globalLayouts list
  // would silently no-op the very first time this ever runs.
  // TERM-038 in-page: through useDoorParam, so a pick from the palette while the board is
  // ALREADY mounted opens the layout too (it used to apply once per mount only).
  useDoorParam('openLayout', (raw) => {
    const id = Number(raw)
    const tpl = globalLayouts.find(t => t.id === id) || myLayouts.find(t => t.id === id)
    // A missing id (deleted, or belongs to someone else and isn't shared)
    // falls through to whatever the workspace would otherwise open on —
    // never a crash, matching this repo's own "an invalid deep link degrades,
    // it doesn't break the page" convention.
    if (tpl) applyTemplate(tpl)
  }, { ready: !templatesLoading })
  // Share token: not in the preloaded lists by construction (it may belong
  // to a different user), so this is a live fetch.
  useDoorParam('openShared', (token) => {
    fetch(`/api/charts/layouts/shared/${encodeURIComponent(token)}`, { credentials: 'include' })
      .then(r => (r.ok ? r.json() : null))
      .then(tpl => { if (tpl) applyTemplate(tpl) })
      .catch(() => {})
  }, { ready: !templatesLoading })

  // ── A12 CP2 (2026-09-25): a WATCHLIST is a name, and a name is an address ──────
  //
  //   ?openWatchlist=<watchKey>   'flagged' | user:<id> | community:<id> | tag:<color>
  //
  // Terminal-grade property 3 applied to the Watchlists surface, in the same shape as
  // the ?openLayout=/?openShared= doors above. The board's first Watchlist widget is
  // pointed at the list through its own opts path (so the change persists exactly like
  // a pick from the widget's menu); with no Watchlist widget on the board, one is added
  // carrying the key. Runs after prefs AND templates load (so it lands
  // after the default-layout and named-address effects rather than under them), strips
  // its own param, and an unrecognised key degrades to a no-op — never a crash. Runs on
  // every router location that carries the param (useDoorParam), not only at mount.
  useDoorParam('openWatchlist', (key) => {
    if (!WATCH_KEY_RE.test(key)) return
    const existing = layoutRef.current?.widgets?.find(w => w.type === 'watchlist')
    if (existing) {
      handleOptsChange(existing.id, { ...(existing.opts || {}), watchKey: key, watchName: null, watchTab: null })
    } else {
      handleAddWidget('watchlist', { watchKey: key, watchName: null, watchTab: null }, { instant: true })
    }
  }, { ready: !prefsLoading && !templatesLoading })

  // ── TERM-038 slice 2 (2026-10-01): a THEME SET is a name, and a name is an address ──
  //
  //   ?openThemeSet=<id>   the T:<id> address door
  //
  // The ?openWatchlist= shape exactly: the board's first Themes widget is pointed at the
  // set through its own opts path (ThemeTrackerPage follows opts.themeSetId), and with no
  // Themes widget on the board one is added carrying the id. Honoured ONLY while the
  // address space rides the auth payload (unset = the param is ignored and left alone, so
  // the page is byte-identical). An id the member does not own falls back to the shared
  // default inside ThemeTrackerPage, the same as a set deleted elsewhere.
  useDoorParam('openThemeSet', (id) => {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) return
    const existing = layoutRef.current?.widgets?.find(w => w.type === 'themes')
    if (existing) {
      handleOptsChange(existing.id, { ...(existing.opts || {}), themeSetId: id })
    } else {
      handleAddWidget('themes', { themeSetId: id }, { instant: true })
    }
  }, { ready: addressSpaceEnabled && !prefsLoading && !templatesLoading })

  // Apply the LOCKED "UCT Default" template: the frozen layout shell + the frozen
  // chart_settings + the default theme. Everything is loaded FROM the in-code
  // constants and written to the working prefs; the constants are never written
  // back, so this is the immutable restore point — any edits the user made are
  // wiped by re-opening it. Color-group tickers are left as-is (Option A: content
  // loads live/personal, only the shell + settings are frozen).
  // `quiet` (TERM-010 first run): the same apply, without closing a menu nobody opened or
  // flashing "Saved" at a member who has not done anything yet. A click passes the
  // event, whose `quiet` is undefined, so the menu path is unchanged.
  // `keepBoard` (first visit while UCT Default is hidden): write the starting LOOK only and leave
  // the board as it is — it is already the blank DEFAULT_LAYOUT, or holds the one widget a
  // legacy ?ensure= door just seeded, which a blank replace would wipe (the clobber the ensure
  // effect's ⛔ note describes; UCT_DEFAULT_LAYOUT only hid it by containing those types).
  const applyUctDefault = useCallback(({ quiet = false, keepBoard = false, fromTab = false } = {}) => {
    flushNamedSaveRef.current?.()
    userRemovedRef.current = false
    suppressAutoSave()
    // UCT Default HIDDEN (UCT_DEFAULT_OFFERED, owner 11-16): every path into it — first visit,
    // a stored 'uct-default' pointer, deleting the open layout — opens a BLANK board instead,
    // with the same styling reset, and names no layout (the 'null' New Layout writes).
    const normalized = UCT_DEFAULT_OFFERED
      ? (parseLayout(UCT_DEFAULT_LAYOUT) || UCT_DEFAULT_LAYOUT)
      : { widgets: [], cols: GRID_COLS }
    // On the LIGHT app theme, UCT Default paints a WHITE chart (chartDefaultsForTheme
    // 'light') and light-theme widget appearances; on dark it keeps the frozen owner
    // capture + the dark defaults. Parsed fresh each apply so the constants are never
    // mutated.
    const appTheme = prefs.theme === 'light' ? 'light' : 'dark'
    commitBoard({
      applyLocal: () => {
        // the pointer this apply writes (below): the default's sentinel, or none
        boardOriginRef.current = UCT_DEFAULT_OFFERED ? UCT_DEFAULT_ID : null
        if (!keepBoard) switchLayout(normalized, { user: !quiet, key: UCT_DEFAULT_ID, fresh: !fromTab })   // the default is prebuilt: a reset is pristine
      },
      onCommitted: () => { if (!quiet) { setOpenMenuOpen(false); flashSaved() } },
      build: (setPref, setWatchlistColumns) => {
        if (!keepBoard) setPref('charts_workspace_layout', serializeLayout(normalized))
        setPref('chart_settings', appTheme === 'light' ? JSON.stringify(chartDefaultsForTheme('light')) : uctDefaultChartSettings())
        // Watchlist / Theme Tracker / Fundamentals / Breadth appearance are part of the
        // default too → reset them to the theme-appropriate defaults (light = white canvas
        // + #17a917/#db000b up/down), so no personal widget styling leaks onto UCT Default.
        setPref('watchlist_settings', JSON.stringify(watchlistDefaultsForTheme(appTheme)))
        setPref('theme_tracker_settings', JSON.stringify(themeTrackerDefaultsForTheme(appTheme)))
        setPref('fundamentals_settings', JSON.stringify(fundamentalsDefaultsForTheme(appTheme)))
        setPref('breadth_widget_settings', JSON.stringify(breadthDefaultsForTheme(appTheme)))
        setPref('charts_theme', 'default')
        setWatchlistColumns(null)  // reset columns too (mirrors WL_COLS_LS)
        // Volume-pane height is a SEPARATE global per-user override (charts_vol_pane_pct)
        // that otherwise survives — reset it so a dragged pane snaps back to the default.
        setPref('charts_vol_pane_pct', '')
        // UCT Default is the frozen default, not a saved template — but the Layout
        // Dock still has to light it up as the open layout, and 'null' is what a BLANK
        // board (New Layout) writes, so the two would be indistinguishable. A sentinel
        // id names it without inventing a row. Safe for every existing reader:
        // handleSaveLayout's `list.some(t => t.id === active.id)` can never match it,
        // and handleDeleteTemplate compares against numeric row ids.
        setPref('charts_active_template', UCT_DEFAULT_OFFERED
          ? JSON.stringify({ id: UCT_DEFAULT_ID, name: 'UCT Default', scope: 'global' })
          : 'null')
      },
    })
  }, [commitBoard, flashSaved, prefs.theme, suppressAutoSave, switchLayout])

  // The "default" layout (new users / no saved layout) = the frozen UCT Default
  // arrangement. (A DB "chart" prebuilt template, if one is ever added, still wins.)
  const resolveDefaultLayout = useCallback(() => {
    const byName = (arr) => arr.find(t => (t.name || '').trim().toLowerCase() === 'chart')
    const tpl = byName(globalLayouts) || byName(myLayouts)
    if (tpl?.layout?.widgets?.length) {
      return { layout: parseLayout(tpl.layout) || tpl.layout, groups: tpl.groups || null, fromTemplate: true }
    }
    if (!UCT_DEFAULT_OFFERED) return { layout: DEFAULT_LAYOUT, groups: null, fromTemplate: false }
    return { layout: parseLayout(UCT_DEFAULT_LAYOUT) || UCT_DEFAULT_LAYOUT, groups: null, fromTemplate: false }
  }, [globalLayouts, myLayouts])

  // New users (no saved layout) open on the default; returning users keep their
  // most recent layout. Runs once, after prefs + templates settle.
  const appliedDefaultRef = useRef(false)
  useEffect(() => {
    if (appliedDefaultRef.current) return
    if (prefsLoading || templatesLoading) return
    if (parseLayout(prefs?.charts_workspace_layout)) {
      appliedDefaultRef.current = true
      // UCT Default HIDDEN: a member whose open layout is still the 'uct-default' sentinel is
      // moved ONCE to the blank board (applyUctDefault now writes a blank board + a 'null'
      // pointer, so this cannot re-fire on the next load). Their stored board WAS the UCT
      // Default arrangement — a frozen layout that never auto-saved into anything.
      if (!UCT_DEFAULT_OFFERED && parsePref(prefs?.charts_active_template, null)?.id === UCT_DEFAULT_ID) {
        applyUctDefault({ quiet: true })
      }
      return
    }
    appliedDefaultRef.current = true
    const d = resolveDefaultLayout()
    // TERM-010 (owner ruling 2026-09-29: "UCT Default layout"): a member with NO board and NO
    // chart settings is new, and starts on the WHOLE UCT Default -- the frozen look as well as
    // the arrangement -- through the same apply the Open Layout menu runs, so the two cannot
    // drift. A member who already has chart settings keeps them; a DB "chart" template wins.
    // ⛔ STATE-2: "no board" here means NOTHING STORED. A stored board that cannot be read
    // also fails parseLayout above, and applyUctDefault WRITES the board directly (it is a
    // deliberate-action writer, so the autosave guard does not cover it). Treating that
    // member as new replaced their unreadable board on mount, with nobody having asked
    // (live 2026-09-29 to 09-30). They get the default on screen and no write, below.
    const storedUnreadable = isUnreadableStoredLayout(prefs?.charts_workspace_layout)
    if (!d.fromTemplate && !prefs?.chart_settings && !storedUnreadable) {
      applyUctDefault({ quiet: true, keepBoard: !UCT_DEFAULT_OFFERED })
      return
    }
    // UCT Default hidden: the board is already blank (or holds an ?ensure= seed) — leave it.
    if (UCT_DEFAULT_OFFERED || d.fromTemplate) {
      // (review of #2928, L4) its origin is the pointer of the same preferences, as a loaded board's (F-C)
      boardOriginRef.current = parsePref(prefs?.charts_active_template, null)?.id ?? null
      switchLayout(d.layout)
    }
    if (d.groups) setGroupSymsState({ A: null, B: null, C: null, D: null, ...d.groups })
  }, [prefsLoading, templatesLoading, prefs?.charts_workspace_layout, prefs?.chart_settings, prefs?.charts_active_template, resolveDefaultLayout, applyUctDefault, setGroupSymsState, switchLayout])

  // New layout → wipe to a blank workspace (no widgets) so the user can build a
  // fresh board from scratch. Clears the color groups too. Persisted like any edit,
  // so a returning user stays on the blank board until they add a widget or open a
  // saved layout. (Named/saved layouts are untouched — only the working board is.)
  // `opts.activeTemplate` (the Dock's ＋ New layout): the just-created layout row becomes the
  // open one IN THE SAME board commit — a separate setPref afterwards could land before the
  // (async, armed) document write and be overwritten by its 'null'. Called bare (or as an
  // onClick with a MouseEvent) it opens nothing, as before.
  const handleNewLayout = useCallback((opts) => {
    const activeTemplate = opts && typeof opts === 'object' && opts.activeTemplate ? opts.activeTemplate : null
    settleTfPresses()   // (N2) before the leaving layout is saved
    flushNamedSaveRef.current?.()
    suppressAutoSave()
    const blank = { widgets: [], cols: GRID_COLS }
    const g = { A: null, B: null, C: null, D: null }
    commitBoard({
      applyLocal: () => { boardOriginRef.current = activeTemplate?.id ?? null; switchLayout(blank); setGroupSymsState(g) },
      build: (setPref, setWatchlistColumns) => {
        setPref('charts_workspace_layout', serializeLayout(blank))
        setPref('charts_workspace_groups', JSON.stringify(g))
        // Reset the shared styling to the UCT DEFAULT so every widget you add to the new
        // board matches the default look instead of inheriting the previous layout's
        // personal styling (chart colors/volume, watchlist appearance + columns, theme).
        // Layout stays blank; a freshly-added watchlist widget mounts and re-reads the
        // reset column config from localStorage.
        setPref('chart_settings', uctDefaultChartSettings())
        setPref('watchlist_settings', JSON.stringify(WATCHLIST_DEFAULTS))
        setPref('theme_tracker_settings', JSON.stringify(themeTrackerDefaultsForTheme(themeRef.current)))
        setPref('fundamentals_settings', JSON.stringify(fundamentalsDefaultsForTheme(themeRef.current)))
        setPref('breadth_widget_settings', JSON.stringify(breadthDefaultsForTheme(themeRef.current)))
        setPref('charts_theme', 'default')
        setWatchlistColumns(null)  // mirrors WL_COLS_LS in Watchlists.jsx
        // Blank board is not a named template — unless the Dock just created one for it.
        setPref('charts_active_template', activeTemplate ? JSON.stringify(activeTemplate) : 'null')
      },
    })
  }, [commitBoard, suppressAutoSave, setGroupSymsState, switchLayout])

  /* `nameArg`/`scopeArg` are OPTIONAL. The desktop menu calls this bare (and as an
     onClick, so arg 0 can be a MouseEvent — hence the typeof guard); the phone's
     Layouts sheet owns its own input and passes the name explicitly. One handler,
     two callers: the alternative was a second save path that would drift. */
  // Save the board on screen as the named layout `nm` and make it the open one.
  // Returns the saved row; throws the server's sentence on failure. `createOnly`
  // refuses (409) instead of replacing an existing layout of that name.
  const saveCurrentAs = useCallback(async (nm, scope, { createOnly = false } = {}) => {
    // Templates store the arrangement + the current CHART SETTINGS (so opening
    // one restores the exact chart look you saved) — but NEVER the tickers, so
    // opening a template never swaps the stock you're viewing. chartSettings is
    // nested in the layout blob (backend persists it as layout_json);
    // applyTemplate restores it. The frozen default settings are applied ONLY by
    // "UCT Default".
    const chartSettings = parsePref(prefs?.chart_settings, null)
    const watchlistSettings = parsePref(prefs?.watchlist_settings, null)
    const themeTrackerSettings = parsePref(prefs?.theme_tracker_settings, null)
    const fundamentalsSettings = parsePref(prefs?.fundamentals_settings, null)
    const breadthSettings = parsePref(prefs?.breadth_widget_settings, null)
    const watchlistColumns = readWatchlistColumns()
    // the member this save is for, begun before the save's await (usePreferences `beginPrefsOp`):
    // the active-template pointer below is never written into a member who signed in meanwhile
    const op = beginPrefsOp()
    const switchAt = boardSwitchSeqRef.current
    const saved = await saveLayout({
      name: nm,
      layout: { ...layout, chartSettings, watchlistSettings, themeTrackerSettings, fundamentalsSettings, breadthSettings, watchlistColumns },
      groups: null,
      scope,
      createOnly,
    })
    // The just-saved template becomes the active one, so "Save current
    // arrangement" updates it going forward.
    // (review of #2926, F-D) the copy is adopted (origin and pointer) only when the board it was made from is still the
    // one on screen: a switch while the save awaited keeps the board that is on screen now pointed where it is
    if (saved?.id != null && boardSwitchSeqRef.current === switchAt) {
      if (!op.stale()) boardOriginRef.current = saved.id   // the board on screen now belongs to the copy just saved
      setPref('charts_active_template', JSON.stringify({ id: saved.id, name: saved.name || nm, scope: saved.scope || scope }), op)
    }
    return saved
  }, [layout, prefs?.chart_settings, prefs?.watchlist_settings, prefs?.theme_tracker_settings, prefs?.fundamentals_settings, prefs?.breadth_widget_settings, saveLayout, setPref])

  const handleSaveAsTemplate = useCallback(async (nameArg, scopeArg) => {
    const nm = (typeof nameArg === 'string' ? nameArg : saveAsName).trim()
    if (!nm) { setSaveErr('Name required'); return }
    try {
      const scope = isAdmin ? ((typeof scopeArg === 'string' && scopeArg) || saveAsScope) : 'user'
      await saveCurrentAs(nm, scope)
      setSaveAsName(''); setSaveErr(''); setSaveMenuOpen(false)
      flashSaved()
    } catch (e) {
      setSaveErr(e.message || 'Save failed')
    }
  }, [saveAsName, isAdmin, saveAsScope, saveCurrentAs, flashSaved])

  // Explicit "Save current arrangement" — flush the debounced auto-save + persist
  // the working board immediately (the auto-save is debounced 500ms, so a refresh
  // within that window could otherwise lose the last change). If a NAMED template
  // is currently open, ALSO update that template in place with the current widgets
  // + chart settings, so reopening it reflects the edits. Only updates a template
  // the user can write (their own, or a global one when admin); a stale/deleted
  // active ref is ignored (just saves the working board).
  const crossWriteWarnedRef = useRef(false)
  // `{ auto: true }`: the dock's auto-save (silent when it saves nothing); anything else is a member's Save (the
  // button, the menu row, UCT Agent's layout.saveCurrent), which is told when the named layout was not written
  const handleSaveLayout = useCallback(async ({ auto = false } = {}) => {
    // the origin of THIS render's board, read before the first await: the flush a switch runs (applyTemplate) calls
    // this before the switch replaces the board and its origin, and its `layout` and pointer are the leaving board's
    const origin = boardOriginRef.current
    if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null }
    dropPendingGroupsSave()   // (review of #3717) the linked tickers are written just below, as they are now
    // ⛔ REVISION SAFETY: the named layout is written ONLY after the board itself was accepted.
    // A board the server refused as stale (another tab or device changed it) must never be
    // copied into the open layout's saved row — that is how a stale tab contaminated a layout.
    const [boardOk, groupsOk] = await Promise.all([
      setPref('charts_workspace_layout', serializeLayout(layout)),
      setPref('charts_workspace_groups', JSON.stringify(groupSymsStore.get())),
    ])
    // `false` is setPref's "refused / not saved"; anything else (a confirmed write) goes on.
    // The RESULT is returned for UCT Agent's layout.saveCurrent receipt; the button ignores it.
    if (boardOk === false || groupsOk === false) return { ok: false, named: 'none' }
    let named = 'none'
    const active = parsePref(prefs?.charts_active_template, null)
    // ⛔ the board on screen is written only into the layout it was opened from (boardOriginRef): a pointer that
    // names another layout (a stale read put it back) gets nothing, and the next save, once they agree, writes it
    if (active?.id != null && origin !== undefined && String(origin) !== String(active.id)) {
      if (!crossWriteWarnedRef.current) {
        crossWriteWarnedRef.current = true
        console.warn('[layout-dock] named save skipped: the open-layout pointer names a different layout than the board on screen was opened from. Neither layout was written.')
      }
      // (review of #2926, F-B) the auto-save stays silent; a member's Save is told, and nothing says "Saved"
      if (auto) return { ok: true, named: 'none' }
      workspaceNoticeRef.current?.('Your layout was not saved: the board changed while it was being saved. Try Save again.')
      return { ok: false, named: 'skipped' }
    }
    if (active?.id != null && (active.scope !== 'global' || isAdmin)) {
      const list = active.scope === 'global' ? globalLayouts : myLayouts
      // (review of #2926, F-A) the row is found BY ID and written under ITS name: the pointer's name can be stale (a
      // rename elsewhere), and the save upserts by name, so another layout that now has the old name would take it
      const row = list.find(t => t.id === active.id)
      if (row) {
        const chartSettings = parsePref(prefs?.chart_settings, null)
        const watchlistSettings = parsePref(prefs?.watchlist_settings, null)
        const themeTrackerSettings = parsePref(prefs?.theme_tracker_settings, null)
        const fundamentalsSettings = parsePref(prefs?.fundamentals_settings, null)
        const breadthSettings = parsePref(prefs?.breadth_widget_settings, null)
        const watchlistColumns = readWatchlistColumns()
        try {
          await saveLayout({ name: row.name, layout: { ...layout, chartSettings, watchlistSettings, themeTrackerSettings, fundamentalsSettings, breadthSettings, watchlistColumns }, groups: null, scope: active.scope })
          named = 'saved'
        } catch { named = 'failed' /* surfaced by SWR revalidate */ }
      }
    }
    flashSaved()
    return { ok: named !== 'failed', named }
  }, [layout, groupSymsStore, setPref, flashSaved, prefs?.charts_active_template, prefs?.chart_settings, prefs?.watchlist_settings, prefs?.theme_tracker_settings, prefs?.fundamentals_settings, isAdmin, globalLayouts, myLayouts, saveLayout, dropPendingGroupsSave])

  // The keep-alive keeps no board of a layout that no longer exists (nothing can switch back to it): every door that
  // deletes a layout (the menu's delete, the Agent's remove) drops a kept board of it.
  const dropKeptBoardOf = useCallback((id) => {
    dropKeptBoards((k) => String(k.key) === String(id))
  }, [dropKeptBoards])

  const handleDeleteTemplate = useCallback(async (id) => {
    // Fall back BEFORE awaiting the delete: if the layout you just deleted was
    // the one open on screen, waiting for the round-trip left you staring at a
    // board that no longer has a layout for a beat. deleteLayout removes it from
    // the bar optimistically, so both halves of the click land together.
    const active = parsePref(prefs?.charts_active_template, null)
    if (active?.id === id) applyUctDefault()
    // the switch above kept the open one; a layout deleted from the list may be the kept one
    dropKeptBoardOf(id)
    try { await deleteLayout(id) } catch { /* restored by the optimistic rollback */ }
  }, [deleteLayout, prefs?.charts_active_template, applyUctDefault, dropKeptBoardOf])

  const [, setAddMenuOpen] = useState(false)  // nested under Widgets ▾

  const [popoutNotice, setPopoutNotice] = useState(null)

  // A popped widget stays in layout.widgets — it's only hidden from the grid — so
  // its position survives the trip and it docks straight back where it was.
  // S1 CP3 SHOULD: the actual list transition is `popoutAddWidgetId`/
  // `popoutRemoveWidgetId` (./popout/popoutState.js) — named and tested so a
  // future caller has a stable shape to call rather than re-deriving these two
  // one-liners. Byte-identical to the inline callbacks these replaced.
  const saveWidgetRecord = useCallback((id) => {
    saveRecord(deskUidRef.current, { kind: 'widget', id: widgetRecordId(id), widgetId: id, windowName: widgetWindowName(id) }, deskOwnerRef.current)
  }, [])
  const dropWidgetRecord = useCallback((id) => {
    if (deskRestoresItself()) confirmRestored(deskUidRef.current, widgetRecordId(id), deskOwnerRef.current)
  }, [])
  const handlePopOutWidget = useCallback((id) => {
    setPoppedWidgetIds(prev => popoutAddWidgetId(prev, id))
    if (deskRestoresItself()) saveWidgetRecord(id)
  }, [saveWidgetRecord])
  const handleDockWidget = useCallback((id) => {
    setPoppedWidgetIds(prev => popoutRemoveWidgetId(prev, id))
    dropWidgetRecord(id)
  }, [dropWidgetRecord])
  // Closing a widget from inside its own window should delete it, not dock it.
  const handleRemovePoppedWidget = useCallback((id) => {
    setPoppedWidgetIds(prev => popoutRemoveWidgetId(prev, id))
    dropWidgetRecord(id)
    handleRemoveWidget(id)
  }, [handleRemoveWidget, dropWidgetRecord])

  // ── In-canvas float: pop a widget onto another widget, dock it back, move it
  //    into another widget's tabs, or close it. Mirrors the pop-out handlers. ──
  const handleFloatWidget = useCallback((id) => {
    setFloatingWidgetIds(prev => (prev.includes(id) ? prev : [...prev, id]))
  }, [])
  const clearFloatSpawn = useCallback((id) => {
    setFloatSpawns(prev => { if (!(id in prev)) return prev; const n = { ...prev }; delete n[id]; return n })
  }, [])
  const handleDockFloatWidget = useCallback((id) => {
    // Drop the float flag → the widget snaps back to its saved grid slot (its
    // geometry never left layout.widgets).
    setFloatingWidgetIds(prev => prev.filter(x => x !== id))
    clearFloatSpawn(id)
  }, [clearFloatSpawn])
  const handleRemoveFloatWidget = useCallback((id) => {
    setFloatingWidgetIds(prev => prev.filter(x => x !== id))
    clearFloatSpawn(id)
    handleRemoveWidget(id)
  }, [handleRemoveWidget, clearFloatSpawn])
  const handleFloatWidgetToTab = useCallback((floatId, targetId) => {
    if (floatId === targetId) return
    setFloatingWidgetIds(prev => prev.filter(x => x !== floatId))
    setLayout(prev => {
      const src = prev.widgets.find(w => w.id === floatId)
      const target = prev.widgets.find(w => w.id === targetId)
      if (!src || !target) return prev
      // Move the source widget's base definition in as a new tab of the target,
      // then delete the source (it now lives inside the target's tab group).
      const nextTarget = addWidgetTab(target, { type: src.type, color: src.color, opts: src.opts })
      const widgets = prev.widgets
        .filter(w => w.id !== floatId)
        .map(w => (w.id === targetId ? { ...nextTarget, x: w.x, y: w.y, w: w.w, h: w.h } : w))
      const next = { ...prev, widgets: clampWidgetsToRows(widgets) }
      scheduleSave(next)
      return next
    })
  }, [scheduleSave])

  // ── Desk records: what keeps a popped board alive across a reload, crash or route change. ──
  // The id stays the one this mount started with: the workspace is keyed by member, so an instance
  // only ever moves from "not known yet" to one member, and at unmount prefsUser() may already be
  // the NEXT member. Reading the ref, never prefsUser(), is what files A's board under A.
  const deskUid = useSyncExternalStore(onPrefsUserChange, prefsUser, prefsUser) ?? null
  deskUidRef.current = deskUid
  // Owner identity is per MOUNT, not per page: a route change frees this mount's lock, and the
  // next mount of /charts in this same tab has to see that record as orphaned.
  if (!deskOwnerRef.current) {
    deskOwnerRef.current = { tabId: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`, granted: new Set() }
  }
  const poppedBoardsRef = useRef(new Map())   // popId -> the widgets as they stand now
  const deskSaveTimerRef = useRef(null)
  const flushDeskRecordsRef = useRef(null)
  const notCrashSafeRef = useRef(new Set())   // boards the member has already been told about
  const deskLockRef = useRef(null)            // resolves once this mount holds its owner lock
  const saveBoardRecord = useCallback((id, widgets) => {
    const ok = saveRecord(deskUidRef.current, { kind: 'board', id, widgets, windowName: boardWindowName(id) }, deskOwnerRef.current)
    if (ok) notCrashSafeRef.current.delete(id)
    else if (!notCrashSafeRef.current.has(id)) {
      notCrashSafeRef.current.add(id)
      setPopoutNotice(POPOUT_NOT_CRASH_SAFE_MSG)
    }
    return ok
  }, [])
  flushDeskRecordsRef.current = () => {
    if (deskSaveTimerRef.current) { clearTimeout(deskSaveTimerRef.current); deskSaveTimerRef.current = null }
    for (const [id, widgets] of poppedBoardsRef.current) saveBoardRecord(id, widgets)
  }
  // The owner lock lives as long as this workspace does. Its release is what makes a record
  // recoverable, so a route change frees it at once; a page that dies frees it with the page.
  // (2026-11-30) kept behind another page by the layer route keep, it lets the lock go as a route change did before
  useEffect(() => {
    if (!deskUid || awayLive) return undefined
    let gone = false
    let release = null
    const lock = holdOwnerLock(deskUid, deskOwnerRef.current)
    deskLockRef.current = lock
    lock.then((r) => { if (gone) r(); else release = r })
    const flush = () => flushDeskRecordsRef.current?.()
    window.addEventListener('beforeunload', flush)
    return () => {
      window.removeEventListener('beforeunload', flush)
      flush()                 // the record, not the unmount, carries the board from here
      gone = true
      release?.()
    }
  }, [deskUid, awayLive])

  // Deliberately NOT done inside a setLayout updater: React invokes updaters
  // twice under StrictMode, which would queue a second popped board and open a
  // duplicate window.
  const handlePopOutLayout = useCallback(() => {
    // (review of #3669) a press still waiting goes with its chart: written first, and the board read as it then stands
    if (!layoutRef.current.widgets.some(w => !poppedWidgetIds.includes(w.id))) return
    settleTfPresses()
    const layout = layoutRef.current
    const live = layout.widgets.filter(w => !poppedWidgetIds.includes(w.id))
    const id = `pl-${Date.now()}`
    // ⛔ BEFORE the save below: the moment that lands, this record is the only copy of these widgets.
    poppedBoardsRef.current.set(id, live)
    saveBoardRecord(id, live)
    setPoppedLayouts(ls => [...ls, { id, widgets: live }])
    // Main goes back to a blank board so another layout can be built and popped
    // onto the next monitor.
    const next = { ...layout, widgets: layout.widgets.filter(w => poppedWidgetIds.includes(w.id)) }
    setLayout(next)
    scheduleSave(next)
  }, [poppedWidgetIds, scheduleSave, saveBoardRecord, settleTfPresses])

  const handleDockLayout = useCallback((popId, returning) => {
    setPoppedLayouts(ls => ls.filter(l => l.id !== popId))
    // Off the tracked list so nothing writes the record back, and queued for deletion by the save
    // the updater below schedules. Outside the updater: React runs updaters twice under StrictMode.
    poppedBoardsRef.current.delete(popId)
    dockedRecordsRef.current.set(popId, returning.map(w => w.id))
    setLayout(prev => {
      const next = { ...prev, widgets: clampWidgetsToRows(placeReturningWidgets(prev.widgets, returning)) }
      scheduleSave(next)
      return next
    })
  }, [scheduleSave])

  // Every edit made inside a popped window follows it into the record, debounced like the board's
  // own save and flushed at the two moments a debounce would lose it (unload and unmount, above).
  const trackPoppedBoard = useCallback((popId, widgets) => {
    const tracked = poppedBoardsRef.current
    if (!tracked.has(popId) || tracked.get(popId) === widgets) return
    tracked.set(popId, widgets)
    if (deskSaveTimerRef.current) return
    deskSaveTimerRef.current = setTimeout(() => {
      deskSaveTimerRef.current = null
      flushDeskRecordsRef.current?.()
    }, DESK_RECORD_SAVE_MS)
  }, [])

  // ── Multi-Chart grid mode (fixed N×M grid of independent chart cells) ──
  // MOB-08 — the grid's `mode` is DEVICE-SCOPED. `isMobile` is already the one
  // authority for which shell renders (a single MQL, deliberately), so the
  // device class is derived from it rather than from a second opinion.
  const mc = useMultiChartState(deviceClassOf(isMobile), auth?.user?.id ?? null)
  // ⭐ UCT Agent: the grid's own writers, for the Agent host below (useGridAgentControl — stable, read live)
  const gridAgentControl = useGridAgentControl(mc)
  // the grid-size popover (owner 12-04: Multi chart is a permanent dock tab; in the grid, "▦ 3×3 ⌄" opens the size matrix + Groups mode)
  const [mcMenuOpen, setMcMenuOpen] = useState(false)
  const gridSizeBtnRef = useRef(null)
  // Consolidated top-level toolbar dropdowns: "Widgets" and "Layouts". Each shows a small
  // action list; `*Sub` picks a nested panel (e.g. the widget-type list or the save form).
  const [widgetsMenuOpen, setWidgetsMenuOpen] = useState(false)
  const [widgetsSub, setWidgetsSub] = useState(null)   // null | 'add'
  // UCT Signature top row (owner 11-15): the Add-widget picker's hovered widget (its blurb shows at the foot).
  // No search box: eleven widgets read at a glance (owner 11-15).
  const [wHover, setWHover] = useState(null)
  const [layoutsMenuOpen, setLayoutsMenuOpen] = useState(false)
  const [layoutsSub, setLayoutsSub] = useState(null)   // null | 'open' | 'save'
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false)
  // Top-bar option E (owner 12-21): Multi Chart's Sync menu (crosshair / date range, the member's existing sync state).
  const [syncMenuOpen, setSyncMenuOpen] = useState(false)
  // Peer group option 1 (owner 2026-12-21): the bar's slot the grid portals the group chip into (a state, so the grid
  // re-renders once the slot exists).
  const [groupSlot, setGroupSlot] = useState(null)
  // The open saved grid (its tab reads active). This browser remembers it (one exact key), so a reload reopens the same tab.
  const [activeGridId, setActiveGridIdState] = useState(() => { try { return localStorage.getItem('uct.charts.activeGridId') } catch { return null } })
  const setActiveGridId = useCallback((id) => {
    setActiveGridIdState(id == null ? null : String(id))
    try { if (id == null) localStorage.removeItem('uct.charts.activeGridId'); else localStorage.setItem('uct.charts.activeGridId', String(id)) } catch { /* private mode */ }
  }, [])
  const closeToolbarMenus = useCallback(() => {
    setWidgetsMenuOpen(false); setWidgetsSub(null); setSyncMenuOpen(false)
    setLayoutsMenuOpen(false); setLayoutsSub(null); setToolsMenuOpen(false)
    setAddMenuOpen(false); setOpenMenuOpen(false); setSaveMenuOpen(false); setMcMenuOpen(false)
  }, [])
  // Escape, or a press anywhere else, closes whichever of the four toolbar menus is open (useToolbarMenuDismiss.js)
  const dismissToolbarMenus = useCallback(() => { closeToolbarMenus(); setWHover(null); setConfirmDeleteId(null) }, [closeToolbarMenus])
  useToolbarMenuDismiss(widgetsMenuOpen || layoutsMenuOpen || toolsMenuOpen || syncMenuOpen, dismissToolbarMenus, styles.tbMenu)

  // ── TERM-051: version history (a member restore) ──────────────────────────
  // The panel lives HERE, not inside the Layouts menu, and its outcome is told
  // through `workspaceNotice`, which the workspace renders: the message must
  // outlive both the menu that opened the panel and the panel itself.
  // An autosave landing while the panel is open moves the head; the restore's
  // compare-and-set then answers 409 and the panel re-reads. Never a blind retry.
  const [historyOpen, setHistoryOpen] = useState(false)
  const [workspaceNotice, setWorkspaceNotice] = useState(null)  // { text } | null
  const [layoutHeldDismissed, setLayoutHeldDismissed] = useState(false)
  const noticeTimerRef = useRef(null)
  const showWorkspaceNotice = useCallback((text, { persistent = false, action = null } = {}) => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    setWorkspaceNotice({ text, action })
    if (!persistent) noticeTimerRef.current = setTimeout(() => setWorkspaceNotice(null), 12000)
  }, [])
  workspaceNoticeRef.current = showWorkspaceNotice
  // ⭐ (Lane X2, owner decision D1, 2026-12-20) THE MAIN CHART NEVER MOVES BY ITSELF. When another device changes the
  // linked symbol while this board is open, lib/memberSync.js lands it in the preferences cache (the board on screen
  // hydrated once and does not follow the cache) and tells us here; the board offers it as a chip, "On your iPhone:
  // AAPL · Switch". Switch is the same press as picking the symbol here (setGroupSym: the swap, then the save). The
  // chip goes when the board shows that symbol by any route, on dismiss, or when a newer remote symbol replaces it.
  const [remoteFocus, setRemoteFocus] = useState(null)   // { sym, src } | null
  useEffect(() => {
    const on = (e) => {
      const sym = typeof e?.detail?.sym === 'string' ? e.detail.sym.toUpperCase() : ''
      if (!sym) return
      const showing = String(groupSymsStore.get()?.A || '').toUpperCase()
      setRemoteFocus(sym === showing ? null : { sym, src: e.detail.src || null })
    }
    window.addEventListener(REMOTE_FOCUS_EVENT, on)
    return () => window.removeEventListener(REMOTE_FOCUS_EVENT, on)
  }, [groupSymsStore])
  useEffect(() => {
    if (!remoteFocus) return undefined
    return groupSymsStore.subscribe(() => {
      if (String(groupSymsStore.get()?.A || '').toUpperCase() === remoteFocus.sym) setRemoteFocus(null)
    })
  }, [remoteFocus, groupSymsStore])
  const switchToRemoteFocus = useCallback(() => {
    if (!remoteFocus) return
    setRemoteFocus(null)
    setGroupSym('A', remoteFocus.sym)
  }, [remoteFocus, setGroupSym])
  // ⛔ REVISION SAFETY: a save refused because the workspace changed in another window or
  // device. Nothing here was saved (the server refused it whole), what is on screen is KEPT, and
  // nothing reloads by itself — the member decides. It stays up until dismissed.
  useEffect(() => onWorkspaceConflict(({ code }) => {
    const text = code === 'workspace_revision_required'
      ? 'This page is out of date, so your latest workspace changes here have not been saved. Reload to get the current version (reloading discards the unsaved changes in this tab).'
      : 'Your workspace was changed in another window or device, so your latest changes here have not been saved. Reload to see the current workspace (reloading discards the unsaved changes in this tab).'
    showWorkspaceNotice(text, { persistent: true, action: { label: 'Reload', run: () => window.location.reload() } })
  }), [showWorkspaceNotice])
  // (review-6508 follow-up) a save usePreferences has stopped resending: what is on screen is KEPT and still counts as not
  // saved; the member is told, and told again when a later save lands.
  const saveFailedShownRef = useRef(false)
  useEffect(() => onPreferenceSaveFailed(({ phase, retryable, superseded }) => {
    if (phase === 'saved') {
      if (!saveFailedShownRef.current) return
      saveFailedShownRef.current = false
      showWorkspaceNotice('Your workspace changes here are saved now.')
      return
    }
    saveFailedShownRef.current = true
    const text = superseded
      ? 'An earlier workspace change here could not be saved before the board changed, so it was not applied over the board you see now.'
      : retryable
      ? 'Your latest workspace changes here could not be saved: the server did not answer after several tries. They are still on screen and are saved with your next change (reloading discards them).'
      : 'Your latest workspace changes here could not be saved: the server refused them. They are still on screen (reloading discards them).'
    showWorkspaceNotice(text, { persistent: true })
  }), [showWorkspaceNotice])
  useEffect(() => () => { if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current) }, [])
  const openVersionHistory = useCallback(() => {
    closeToolbarMenus()
    setHistoryOpen(true)
  }, [closeToolbarMenus])
  const closeVersionHistory = useCallback(() => setHistoryOpen(false), [])
  // The restore route writes the restored values back into user_preferences
  // itself (api/routers/workspace_doc.py). The board still holds its own copy of
  // the layout and the linked symbols (both are one-shot seeds from prefs), so
  // after a 200 it RE-READS the preferences and re-seeds from what came back.
  const handleVersionRestored = useCallback(async (res) => {
    setHistoryOpen(false)
    settleTfPresses()   // (N2) a waiting press is the replaced board's: written now, so no late write arms a save of it
    // A pending autosave belongs to the board being replaced; firing it now
    // would write the old arrangement over the one just restored.
    if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null }
    // (review of #3741) the PENDING pick with its timer: left in the ref, a later commit that failed wrote it back
    dropPendingGroupsSave()
    userRemovedRef.current = false
    suppressAutoSave()
    const v = res?.restored_from
    const fresh = await refreshPreferences()   // the board re-seeds from it (below), and says which keys it drew
    if (!fresh) {
      showWorkspaceNotice(`Version ${v} was restored, but the board could not be reloaded. Reload the page to see it.`)
      return
    }
    const restoredLayout = parseLayout(fresh.charts_workspace_layout)
    if (restoredLayout) {
      boardOriginRef.current = parsePref(fresh.charts_active_template, null)?.id ?? null
      switchLayout(restoredLayout)
      loadedFromPrefsRef.current = true
      seedBoard({ charts_workspace_layout: fresh.charts_workspace_layout, charts_active_template: fresh.charts_active_template })
    }
    const g = parsePref(fresh.charts_workspace_groups, null)
    if (g && typeof g === 'object') {
      setGroupSymsState({ A: null, B: null, C: null, D: null, ...g })
      groupsLoadedFromPrefsRef.current = true
      seedBoard({ charts_workspace_groups: fresh.charts_workspace_groups })
    }
    // TERM-021: a version that carries a Watchlist column layout puts it back where the
    // widget reads it. A version without one leaves localStorage as it is — never a removal.
    const restoredCols = parsePref(fresh.watchlist_columns, null)
    if (restoredCols && typeof restoredCols === 'object' && !Array.isArray(restoredCols)) {
      try { localStorage.setItem('uct.watchlist.cols', JSON.stringify(restoredCols)) } catch { /* ignore */ }
    }
    setLayoutHeldDismissed(false)
    const failed = Array.isArray(res?.prefs_failed) ? res.prefs_failed : []
    const written = Array.isArray(res?.prefs_written) ? res.prefs_written : []
    if (failed.length) {
      showWorkspaceNotice(`Version ${v} was restored except ${failed.map(keyLabel).join(', ')}, which kept the current value. Try the restore again.`)
    } else if (!res?.appended && written.length === 0) {
      showWorkspaceNotice(`Version ${v} already matched your board, so nothing changed.`)
    } else {
      showWorkspaceNotice(`Restored version ${v}. Your board now matches it.`)
    }
  }, [showWorkspaceNotice, suppressAutoSave, setGroupSymsState, switchLayout, dropPendingGroupsSave, seedBoard])
  // ⛔ (review-6504 #10, review-6508) THE BOARD WAS REPLACED IN ANOTHER WINDOW OR DEVICE (a template applied, a layout
  // opened there) while a save of this window's board was pending. That save was refused and NOT merged onto the new
  // board (usePreferences `adoptReplacedBoard`, lib/boardRebase.js). Three phases, from usePreferences:
  //   pending — nothing of the board is being saved until the server's copy has loaded: no timer may fire the old board,
  //             and the member is told (persistently) that changes here are not saved yet;
  //   loaded  — the server's copy (`fresh`), re-seeded exactly as a version restore re-seeds the board, watchlist columns
  //             included (review-6508 #5);
  //   kept    — whether the refused board reached Version History.
  const adoptRef = useRef({ loaded: false, kept: null })
  const adoptNotice = useCallback(() => {
    const { kept } = adoptRef.current
    const tail = kept === true ? ' Your last change here is kept in Version History.'
      : kept === false ? ' Your last change here could not be kept in Version History.'
        : ' Your last change here is being kept in Version History.'
    showWorkspaceNotice(`Your board was changed in another window or device, so this window now shows that board.${tail}`)
  }, [showWorkspaceNotice])
  const adoptServerBoard = useCallback((e) => {
    if (!e || e.key !== 'charts_workspace_layout') return
    if (e.phase === 'pending') {
      adoptRef.current = { loaded: false, kept: null }
      settleTfPresses()   // (N2) a waiting press belongs to the replaced board: written now (and held), so no late write arms a save
      if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null }
      dropPendingGroupsSave()
      userRemovedRef.current = false
      suppressAutoSave()
      showWorkspaceNotice('Your board was changed in another window or device. This window is loading it, and changes made here are not saved until it has loaded.',
        { persistent: true, action: { label: 'Reload', run: () => window.location.reload() } })
      return
    }
    if (e.phase === 'kept') {
      // (R2-3) several boards can be queued for history: one that could not be kept stays said until the next adopt
      adoptRef.current = { ...adoptRef.current, kept: adoptRef.current.kept === false ? false : !!e.kept }
      if (adoptRef.current.loaded) adoptNotice()
      return
    }
    if (e.phase !== 'loaded' || !e.fresh) return
    const fresh = e.fresh
    if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null }
    suppressAutoSave()
    const current = parseLayout(fresh.charts_workspace_layout)
    if (current) {
      boardOriginRef.current = parsePref(fresh.charts_active_template, null)?.id ?? null
      switchLayout(current)
      loadedFromPrefsRef.current = true
      seedBoard({ charts_workspace_layout: fresh.charts_workspace_layout, charts_active_template: fresh.charts_active_template })
    }
    const g = parsePref(fresh.charts_workspace_groups, null)
    if (g && typeof g === 'object') {
      setGroupSymsState({ A: null, B: null, C: null, D: null, ...g })
      groupsLoadedFromPrefsRef.current = true
      seedBoard({ charts_workspace_groups: fresh.charts_workspace_groups })
    }
    // (review-6508 #5) the board's Watchlist columns come with it, as a restore puts them back: left as they were, the next
    // autosave's column fold would write this window's OLD columns over the other window's
    const cols = parsePref(fresh.watchlist_columns, null)
    if (cols && typeof cols === 'object' && !Array.isArray(cols)) {
      try { localStorage.setItem('uct.watchlist.cols', JSON.stringify(cols)) } catch { /* ignore */ }
    }
    adoptRef.current = { ...adoptRef.current, loaded: true }
    adoptNotice()
  }, [showWorkspaceNotice, adoptNotice, suppressAutoSave, setGroupSymsState, switchLayout, dropPendingGroupsSave, settleTfPresses, seedBoard])
  useEffect(() => onWorkspaceAdopt(adoptServerBoard), [adoptServerBoard])
  const historyAvailableForNotice = useVersionHistoryAvailable(storedLayoutUnreadable && !isMobile)
  // (Flyout grace-timer machinery removed: Multi Chart is now its own header
  // button with a plain click-toggled dropdown — the hover flyout it guarded
  // no longer exists, which structurally fixes mega-review #10/#16.)
  // ?gridspike=N (admin-only) forces grid mode for the perf harness.
  const gridSpikeRequested = isAdmin && typeof window !== 'undefined'
    && new URLSearchParams(window.location.search).has('gridspike')
  const gridMode = mc.state.mode === 'grid' || gridSpikeRequested
  // (2027-01-01) before this page reloads itself (lib/quietReload.js): would the stored board come back as it is on the screen? Only the
  // board in front answers, and only while it shows nothing that is kept nowhere: a maximized chart, the phone's open page. A grid that flips
  // through a list does not either: the page that comes back asks for the list and its order anew, and may fill it with other charts.
  const allStored = !(boardHidden || awayLive || isMobile || maxWidgetId != null || mc.maxId != null || (gridMode && mc.state.page))
  useEffect(() => {
    const h = seedHolderRef.current
    if (!allStored) return undefined
    h.asShown = (stored, saved) => storedAsShown(stored, { grid: gridMode ? mc.state : null, tickers: groupSymsStore.get(), saved })
    return () => { h.asShown = null }
  }, [allStored, gridMode, mc.state, groupSymsStore])
  // ⭐ SEAMLESS MODE SWITCH (owner 2026-12-23: "the transition from multi-chart to workspace … slow and clunky").
  // Under the layer keep both modes stay mounted once shown: the one behind is hidden IN PLACE (its boxes kept, so no
  // chart resizes) and paused through its board handle — the workspace's board in front exactly as a route keep pauses
  // it, the grid through its own layer handle (feeds muted, loops parked, keys answered by no hidden chart). A switch
  // flips visibility; nothing mounts, fetches or re-lays out. The mode not on screen is pre-mounted once the page is idle.
  const modeKeep = keepAliveOn && layerMode
  const [modesSeen, setModesSeen] = useState(() => (gridMode ? { grid: true, ws: false } : { grid: false, ws: true }))
  if (gridMode ? !modesSeen.grid : !modesSeen.ws) setModesSeen(m => ({ ...m, [gridMode ? 'grid' : 'ws']: true }))
  const [gridModeVis] = useState(() => createBoardVisibility({ layer: true, current: true }))
  useEffect(() => {
    // never while /charts is behind another page: an away workspace runs nothing (ChartsWorkspace.routeLayer RL2)
    if (!modeKeep || routeHidden || (modesSeen.grid && modesSeen.ws)) return undefined
    // the other mode, once the page has settled: the first switch is then as quick as every later one
    const t = setTimeout(() => {
      const go = () => setModesSeen({ grid: true, ws: true })
      if (typeof requestIdleCallback === 'function') requestIdleCallback(go, { timeout: 4000 })
      else go()
    }, 4000)
    return () => clearTimeout(t)
  }, [modeKeep, routeHidden, modesSeen.grid, modesSeen.ws])
  useLayoutEffect(() => {
    if (!modeKeep) return
    gridModeVis.set(gridMode && !routeHidden ? 'visible' : 'hidden')
    if (routeHidden) return   // the route keep owns the workspace board's handle while /charts is behind another page
    const v = currentBoardRef.current?.vis
    if (!v || v.ownState === 'disposed') return
    if (gridMode) {
      if (v.ownState === 'hidden') return
      onLayerHideRef.current?.()
      v.away = true
      v.set('hidden')
    } else if (v.ownState === 'hidden') {
      v.set('visible'); v.away = false
      setSlotWidgetAttrs(bodyRef.current?.querySelector?.('[data-board-current]'), true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gridMode, modeKeep, routeHidden])
  // Grid mode and a hidden workspace render no board: the kept one goes (its charts are destroyed with it).
  useEffect(() => {
    if (!(gridMode || boardHidden)) return
    dropKeptBoards()
  }, [gridMode, boardHidden, dropKeptBoards])
  // A board kept for KEPT_BOARD_MAX_HIDDEN_MS without a show lets go too, page visible or not (its feeds stay live while
  // it is kept: review of #2901, D3). The timer belongs to the kept board it was started for.
  // Each kept board's own clock, from its hide: a board that stays kept keeps its timer through later switches.
  useEffect(() => {
    if (!keptBoards.length) return undefined
    const now = Date.now()
    const timers = keptBoards.map((kb) => setTimeout(() => {
      // (review of #3055, F1) a board let go for its age is not pre-mounted again until the member moves (a visit, a dock edit)
      premountBlockedRef.current.add(String(kb.key))
      dropKeptBoards((k) => k === kb)
    }, Math.max(0, (kb.hiddenAt || now) + KEPT_BOARD_MAX_HIDDEN_MS - now)))
    return () => { for (const t of timers) clearTimeout(t) }
  }, [keptBoards, dropKeptBoards])
  // A page hidden for KEPT_BOARD_HIDDEN_DISPOSE_MS lets the kept board go (memory); the workspace leaving disposes it.
  useEffect(() => {
    if (!keepAliveOn) return undefined
    let t = null
    const drop = () => {
      t = null
      // (review of #3055, F1) nor a board let go while the page was hidden
      for (const k of keptBoardsRef.current) premountBlockedRef.current.add(String(k.key))
      dropKeptBoards()
    }
    const onVisibility = () => {
      if (document.hidden) { if (t == null) t = setTimeout(drop, KEPT_BOARD_HIDDEN_DISPOSE_MS) }
      else if (t != null) { clearTimeout(t); t = null }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      if (t != null) clearTimeout(t)
      // (2026-11-30) a route keep's hide is not the workspace leaving: its kept boards stay (the host disposes them
      // through `disposeRef` if it lets the workspace go)
      if (routeHiddenRef.current) return
      for (const k of keptBoardsRef.current) k.vis.dispose()
    }
  }, [keepAliveOn, dropKeptBoards])
  // ⚡ (2026-11-30) THE LAYER ROUTE KEEP'S HIDE AND SHOW, in the commit that applies it (before its paint). The hide pauses
  // the board in front through its handle (every feed muted, loop parked, shortcut and poll stood down) and closes the
  // workspace's menus; the show sets it 'visible': the feeds' catch-ups run in THIS task, so the first frame on the return
  // shows the current bars, never the ones from when the member left (#3457's rule). No effect re-runs.
  useLayoutEffect(() => {
    if (!routeLayer || !keepAliveOn) return
    const v = currentBoardRef.current?.vis
    if (!v || v.ownState === 'disposed') return
    if (routeHidden) {
      try { closeToolbarMenus() } catch { /* a menu already gone */ }
      onLayerHideRef.current?.()
      // `away` BEFORE the hide is told: what a board gives up for another board (its double buffer's shadow) it keeps
      v.away = true
      v.set('hidden')
    } else {
      v.set('visible'); v.away = false
      // ⛔ (2026-12-01, ACT-score-m9: after a page round trip no widget of /charts carried data-widget-id) the hide took the
      // widgets' attributes off the board in front (onLayerHide, D7) and the slot does not re-render on a route show: put
      // them back here, in the commit that shows it (agent/guide targets, MergedSeamOverlay, the widget menus find by them)
      setSlotWidgetAttrs(bodyRef.current?.querySelector?.('[data-board-current]'), true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeHidden, routeLayer])
  // (2026-11-30) a shown workspace's board in front is never left 'hidden' by a route hide whose render was abandoned (a
  // navigation that did not commit): effects run only while shown, so this corrects it in the first commit it can
  useLayoutEffect(() => {
    if (!keepAliveOn || routeHidden || (modeKeep && gridMode)) return   // (12-23) Multi Chart in front: the board stays paused
    const v = currentBoardRef.current?.vis
    if (v && v.ownState === 'hidden') { v.set('visible'); v.away = false }
  })
  // (2026-11-30) the deferred kept boards, revealed one per idle task once the board in front is back
  useEffect(() => {
    const set = deferredSlotsRef.current
    if (routeHidden || !set || !set.size) return undefined
    let cancel
    const reveal = () => {
      const first = set.values().next().value
      set.delete(first)
      setDeferTick((n) => n + 1)
    }
    if (typeof requestIdleCallback === 'function') {
      const id = requestIdleCallback(reveal, { timeout: 2000 })
      cancel = () => { try { cancelIdleCallback(id) } catch { /* gone */ } }
    } else {
      const t = setTimeout(reveal, 50)
      cancel = () => clearTimeout(t)
    }
    return cancel
  })
  // (2026-11-30) the route keep's teardown, for the host: every board's handle disposed (the kept charts' teardowns run)
  useLayoutEffect(() => {
    if (!disposeRef) return undefined
    const dispose = () => {
      for (const k of keptBoardsRef.current) k.vis.dispose()
      const v = currentBoardRef.current?.vis
      if (v && v.ownState !== 'disposed') v.dispose()
      // (review-6531 R2-1) the host lets this workspace go (an age-out drop, the host's own unmount while hidden): its
      // hide already ran the hold effect's cleanup, which kept the hold, so the hold ends here
      releaseBoardSeeds(seedHolderRef.current)
    }
    // the host's hide / show of the route keep (above), before the commit that applies it
    dispose.setRouteHidden = setRouteHidden
    disposeRef.current = dispose
    return undefined
  })

  // ⭐ BOARD PRE-MOUNT (2026-11-28, boardPremount.js): once the board in front is quiet, the member's other dock boards are
  // mounted HIDDEN as kept boards, nearest tab first, one per step, into the FREE kept slots only (a visited board is never
  // evicted for one), so a first show is a kept show (a flip) instead of a mount. Never during a press, never while the
  // board in front still has bars requests out, never while the server sheds (a 429 / 503 in the last minute backs off).
  const premountOn = useMemo(() => layerMode && boardPremountEnabled(), [layerMode])
  // ⭐ (2026-12-01, zero-network C1) THE BOARD'S SHAPE for the real-user interaction instrument (lib/interactionSpeed.js,
  // through its global: never an import). Plain data only: each widget's type, its color group and a chart's timeframe;
  // never a symbol. The instrument turns it into counts (charts, widget types, linked groups, finest timeframe) when it
  // folds a sample in, at idle. A board out of sight (hidden behind another page) publishes none.
  const rumWidgets = layout.widgets
  useEffect(() => {
    const away = boardHidden || routeHidden
    try {
      window[RUM_BOARD_GLOBAL] = away ? null : {
        widgets: (rumWidgets || []).map((w) => [w.type, w.color || '', w.type === 'chart' ? String(w.opts?.tf ?? 'D') : '']),
        cohort: { 'board-keepalive': keepAliveOn, 'board-premount': !!premountOn },
      }
    } catch { /* a measurement only */ }
  }, [rumWidgets, boardHidden, routeHidden, keepAliveOn, premountOn])
  useEffect(() => () => { try { window[RUM_BOARD_GLOBAL] = null } catch { /* a measurement only */ } }, [])
  const premountSrcRef = useRef(null)
  premountSrcRef.current = { prefs, myLayouts, globalLayouts, frontIds: visibleWidgetIdsForPremount(layout, poppedWidgetIds, floatingWidgetIds), mounted: mainBoardMountedIds }
  const premountRef = useRef(null)
  const warmsRef = useRef(new Map())   // (F2) dock id -> { state: 'warming' | 'ready' | 'failed' }
  useEffect(() => {
    if (!premountOn || gridMode || boardHidden || awayLive) return undefined
    const keyOf = (tpl) => String(tpl.id)
    const step = () => {
      const src = premountSrcRef.current
      if (!src) return false
      const kept = keptBoardsRef.current
      if (kept.length >= keepLimitRef.current) return false
      const cur = currentBoardRef.current
      const activeKey = cur.key ?? dockActiveIdRef.current
      const keptKeys = new Set(kept.map((k) => String(k.key)))
      const byId = new Map()
      for (const t of [...(src.globalLayouts || []), ...(src.myLayouts || [])]) if (t && t.id != null && t.layout?.widgets) byId.set(String(t.id), t)
      const pins = readDockPref(src.prefs?.[DOCK_PREF])?.pins || []
      const blocked = premountBlockedRef.current
      const order = premountOrder(pins, activeKey, (id) => keptKeys.has(id) || id === UCT_DEFAULT_ID || !byId.has(id) || blocked.has(id))
      for (const id of order) {
        const tpl = byId.get(id)
        // the arrangement a dock open would show (applyTemplate's parse): what switchLayout's sameBoard compares
        const { chartSettings: _cs, watchlistSettings: _ws, themeTrackerSettings: _tt, fundamentalsSettings: _fs, breadthSettings: _bs, watchlistColumns: _wc, ...boardLayout } = parseLayout(tpl.layout) || tpl.layout
        if (!boardLayout?.widgets?.length) continue
        if (!boardMayBecome(boardWidgetCount(boardLayout), boardWidgetCount(layoutRef.current))) continue
        // ⭐ (review of #3055, F2) ITS FIRST READS ARE A SHEDDABLE WARM: the board's chart keys are warmed first as a
        // background `&warm=1` ask (the server may skip or shed it under load, and it is not the member's visible
        // budget); the board mounts on a LATER step, once every key answered. A shed or failed warm: the board is left
        // alone (its first show is a normal mount and fetches as one).
        let w = warmsRef.current.get(id)
        // (follow-up of #3055) a failed warm (its own deadline timer, below, or a shed answer): that board alone is left alone
        if (w && w.state === 'failed') { warmsRef.current.delete(id); blocked.add(id); continue }
        // (follow-up of #3055) a board still warming is passed over, never waited on: the next board may go meanwhile
        if (w && w.state === 'warming') continue
        if (!w) {
          const { keys, unknown } = premountChartKeys(boardLayout, groupSymsStore.get(), src.prefs?.chart_settings ?? null)
          // (follow-up of #3055) a board whose charts' keys do not all resolve is never warmed blind nor mounted with
          // visible reads: left alone (its first show mounts normally)
          if (unknown || !keys.length) { blocked.add(id); continue }
          // (review of #3089, F-A) a REAL deadline: its own timer aborts the asks (so a hung request leaves the network's
          // in-flight count, which holds every pre-mount step) and fails the board; cleared when the warm settles
          const ac = typeof AbortController !== 'undefined' ? new AbortController() : null
          const rec = { state: 'warming', at: Date.now(), ac, timer: null }
          rec.timer = setTimeout(() => {
            rec.timer = null
            if (rec.state !== 'warming') return
            rec.state = 'failed'
            try { ac?.abort() } catch { /* gone */ }
            premountRef.current?.poke()
          }, PREMOUNT_WARM_DEADLINE_MS)
          warmsRef.current.set(id, rec)
          const settle = (state) => {
            if (rec.timer != null) { clearTimeout(rec.timer); rec.timer = null }
            if (rec.state === 'warming') rec.state = state
          }
          // one warm per session the board's charts draw in (the key names the timeframe; the session rides the ask)
          const bySession = new Map()
          for (const { key, session } of keys) { if (!bySession.has(session)) bySession.set(session, []); bySession.get(session).push(key) }
          Promise.all([...bySession].map(([session, ks]) => Promise.resolve(storePrefetch(ks, { priority: 'background', warm: true, session, signal: ac?.signal ?? null }))
            .then((res) => (res || []).length === ks.length && (res || []).every(premountWarmOk))))
            .then((oks) => settle(oks.every(Boolean) ? 'ready' : 'failed'))
            .catch(() => settle('failed'))
          return true   // a step spent: the mount waits for a later quiet spell
        }
        warmsRef.current.delete(id)
        const vis = createBoardVisibility({ layer: true, current: true, kept: true })
        vis.set('hidden')
        const rec = { slot: ++boardSlotSeqRef.current, key: keyOf(tpl), vis, layout: boardLayout, openedAs: serializeLayout(boardLayout), hiddenAt: Date.now(), premounted: true }
        const list = [...keptBoardsRef.current, rec]   // the LRU's oldest end: any visited board outranks it
        keptBoardsRef.current = list
        startTransition(() => { setKeptBoards(list) })
        return true
      }
      return false
    }
    const sch = createPremountScheduler({
      step,
      // the board in front first: every widget of it admitted by the staggered mount
      ready: () => { const src = premountSrcRef.current; return !!src && src.frontIds.every((id) => src.mounted.has(id)) },
      pressureAge: () => msSincePressure(),
      pageHidden: () => (typeof document !== 'undefined' && document.hidden),
      // (review of #3055, F2) 500 members opening at once do not pre-mount in the same second
      firstJitterMs: Math.random() * PREMOUNT_JITTER_MS,
    })
    premountRef.current = sch
    // (2026-11-28) what the pre-mount did, for the speed rig's record (it could not tell a pre-mounted board from one never
    // mounted: a hidden slot's widgets carry no data-widget-id): read-only, counts and states only
    const readout = () => ({
      ...sch.state(),
      warms: [...warmsRef.current].map(([wid, w]) => [String(wid), w.state]),
      kept: (keptBoardsRef.current || []).map((b) => ({ key: String(b.key), premounted: !!b.premounted })),
    })
    try { window.__uctBoardPremount = readout } catch { /* a read-only window */ }
    const onInput = () => sch.noteInput()
    const opts = { capture: true, passive: true }
    // keys through the shortcut registry (a declared every-key observer: TERM-063 counts raw key listeners)
    let unKeys = null
    try { unKeys = registerShortcuts({ 'board.premountQuietClock': onInput }) } catch { unKeys = null }
    window.addEventListener('pointerdown', onInput, opts)
    window.addEventListener('wheel', onInput, opts)
    return () => {
      sch.stop()
      premountRef.current = null
      try { if (window.__uctBoardPremount === readout) delete window.__uctBoardPremount } catch { /* gone */ }
      // (review of #3089) a warm the effect leaves behind is aborted and forgotten (its timer with it)
      for (const [wid, w] of warmsRef.current) {
        if (w.timer != null) clearTimeout(w.timer)
        if (w.state === 'warming') { try { w.ac?.abort() } catch { /* gone */ } warmsRef.current.delete(wid) }
      }
      if (unKeys) unKeys()
      window.removeEventListener('pointerdown', onInput, opts)
      window.removeEventListener('wheel', onInput, opts)
    }
  }, [premountOn, gridMode, boardHidden, awayLive])
  // a switch, a closed tab or a new pin may leave room or a new nearest board: look again after the next quiet spell
  // (the active tab moves with `keptBoards`: every member switch rewrites the kept list)
  useEffect(() => { premountRef.current?.poke() }, [keptBoards, prefs?.[DOCK_PREF], myLayouts])
  // (review of #3055, F1) a dock edit is the member moving too: pre-mount may look again at every board
  useEffect(() => { premountBlockedRef.current.clear() }, [prefs?.[DOCK_PREF]])

  // Ctrl+Alt+J with NO hovered chart: every ChartWidget declines (capture
  // demands an explicit owner — see the widget's own listener) and the press
  // died silently (panel finding: a no-op hotkey teaches "it's broken"). One
  // workspace-level listener names the gesture. Grid cells don't implement
  // capture, so the hint would mislead there.
  const [jwHotkeyMsg, setJwHotkeyMsg] = useJournalToast()
  const jwHotkeyCtx = useRef({ gridMode, boardHidden })
  jwHotkeyCtx.current = { gridMode, boardHidden }
  useEffect(() => {
    const onKey = (e) => {
      if (!(e.ctrlKey && e.altKey && (e.key === 'j' || e.key === 'J'))) return
      if (jwHotkeyCtx.current.boardHidden || routeHiddenRef.current) return
      if (jwHotkeyCtx.current.gridMode) return
      if (activeChartRef.current != null) return
      e.preventDefault()
      setJwHotkeyMsg('Hover a chart first — Ctrl+Alt+J captures the hovered chart')
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Grid-kind templates live in the same /api/charts/layouts store; keep them
  // out of the workspace Open-layout menu (their {widgets:[]} shape would
  // apply as a blank board) — the Multi Charts dropdown lists them instead.
  // ⭐ COMPUTED ABOVE THE MOBILE RETURN ON PURPOSE: the phone's Layouts sheet reads the
  // same two lists as the desktop menu. They sat below it until 2026-09-08, which is
  // the entire reason the phone had no layout door.
  const wsGlobalLayouts = globalLayouts.filter(t => t.layout?.kind !== 'multichart')
  const wsMyLayouts = myLayouts.filter(t => t.layout?.kind !== 'multichart')

  // ── Layout Dock ────────────────────────────────────────────────────────
  // The fast path between saved layouts, rendered at the bottom of the frame.
  // Entries are the frozen UCT Default plus every workspace-kind layout in the
  // same order the Open Layout menu lists them — multichart rows stay out for
  // the same reason they do there (their {widgets:[]} shape applies as a blank
  // board). Defined here, above the mobile return, only because wsGlobal/wsMy
  // are; the dock itself renders in the desktop branch alone.
  // ⛔ (review of #3309) THE HIDDEN TOOLBAR IS CAPPED: a hung or slow layout list never keeps the tabs and Add widget /
  // Tools hidden for more than LAYOUTS_PENDING_MAX_MS from the workspace's mount; after it they show whatever the list's state
  const [layoutsPendingExpired, setLayoutsPendingExpired] = useState(false)
  useEffect(() => {
    if (!templatesLoading || layoutsPendingExpired) return undefined
    const t = setTimeout(() => setLayoutsPendingExpired(true), LAYOUTS_PENDING_MAX_MS)
    return () => clearTimeout(t)
  }, [templatesLoading, layoutsPendingExpired])
  const layoutsPending = templatesLoading && !layoutsPendingExpired
  const dockEntries = useMemo(() => ([
    ...(UCT_DEFAULT_OFFERED ? [{ id: UCT_DEFAULT_ID, name: 'UCT Default', scope: 'global' }] : []),
    ...wsGlobalLayouts.map(t => ({ id: t.id, name: t.name, scope: 'global' })),
    ...wsMyLayouts.map(t => ({ id: t.id, name: t.name, scope: 'user' })),
  ]), [wsGlobalLayouts, wsMyLayouts])

  const dockActiveTplStored = useMemo(
    () => parsePref(prefs?.charts_active_template, null),
    [prefs?.charts_active_template],
  )
  const dockActiveTpl = dockActiveOverride ?? dockActiveTplStored
  const dockActiveId = dockActiveTpl?.id ?? null
  const dockActiveIdRef = useRef(null)
  dockActiveIdRef.current = dockActiveId
  // A maximized chart belongs to the board it was maximized on: switching layout or mode shows the next board whole.
  useEffect(() => { setMaxWidgetId(null) }, [dockActiveId, gridMode])
  // (2026-11-28, #3128) the loaded board's tab layout AS OF THE LOAD: decided once, the first render its template is known
  // and before any switch (a later adoption of a save elsewhere never rewrites it). ⛔ (re-review of #3128) the loaded board
  // is named as opened from its tab ONLY when it IS that tab's board: the template as first known must be the same board
  // as the one the page adopted from the stored board (never layoutRef: an edit before the library answered must not
  // block it). A stored board that differs (a save elsewhere since, an edit kept in the stored board only) is settled
  // `false`: its first return mounts the tab's layout fresh
  useEffect(() => {
    if (loadedOpenedRef.current != null || dockActiveId == null) return
    const loadedLayout = loadedLayoutRef.current
    if (!loadedLayout) return
    const tpl = (templatesRef.current || []).find((t) => t && String(t.id) === String(dockActiveId))
    const opened = tpl ? templateBoardLayout(tpl) : null
    if (!opened) return
    loadedOpenedRef.current = sameBoard(opened, loadedLayout, serializeLayout)
      ? { key: String(dockActiveId), openedAs: serializeLayout(opened) }
      : false
  }, [globalLayouts, myLayouts, dockActiveId, loadedBoardSeq])

  // Does the board differ from what is STORED for the open layout?
  //
  // ⭐ ARRANGEMENT ONLY (id/type/x/y/w/h + cols). The appearance blobs that ride
  // along in a template — chart settings, watchlist columns, per-widget opts —
  // are rewritten by normal use and by theme resolution, so comparing them would
  // light the dot on a board nobody touched. A false dirty is the one failure
  // that would make people hate this: it fires the switch-away confirm on every
  // switch, and the confirm is the thing protecting the board.
  const dockCompare = useMemo(() => {
    if (!dockActiveId || dockActiveId === UCT_DEFAULT_ID) return null
    const tpl = globalLayouts.find(t => t.id === dockActiveId) || myLayouts.find(t => t.id === dockActiveId)
    if (!tpl?.layout?.widgets) return null
    const stored = parseLayout(tpl.layout) || tpl.layout
    return {
      dirty: arrangementSig(layout) !== arrangementSig(stored),
      // Fewer widgets on screen than the layout is stored with. Either you just
      // closed one — or the board was not fully there when we looked.
      shrunk: (layout.widgets?.length || 0) < (stored.widgets?.length || 0),
    }
  }, [dockActiveId, globalLayouts, myLayouts, layout])
  const dockDirty = !!dockCompare?.dirty

  // ── UCT Signature top row (owner 11-15): the open layout's name + its save state ──
  const dockActiveEntry = dockEntries.find(e => e.id === dockActiveId) || null
  const layoutTitle = gridMode ? 'Multi Chart' : (dockActiveEntry?.name || dockActiveTpl?.name || 'My board')
  const canSaveActive = !!dockActiveEntry && dockActiveId !== UCT_DEFAULT_ID && (dockActiveEntry.scope === 'user' || isAdmin)

  // ⭐ AUTO-SAVE — only ever into YOUR OWN layouts. The rule is
  // `layoutAutoSaves` (layoutDockPins.js), not restated here: Settings publishes
  // which layouts save themselves by calling the same function (TERM-052).
  const dockAutoSaves = layoutAutoSaves(dockActiveTpl)
  // The auto-save's own progress, for the save dot beside the layout name (owner 11-16):
  // in flight, and the arrangement whose save was refused (cleared by the next good save).
  const [autoSaveInFlight, setAutoSaveInFlight] = useState(false)
  const [autoSaveFailSig, setAutoSaveFailSig] = useState(null)

  // Refs assigned during render (the idiom this file already uses for layoutRef):
  // they let the switch paths above — defined earlier — reach the save without a
  // circular dependency, and let the debounce below depend on the ARRANGEMENT
  // rather than on a callback's identity.
  const namedSaveRef = useRef(null)
  namedSaveRef.current = handleSaveLayout

  // ⛔ TWO GATES, both learned the hard way — a layout lost its widget because
  // auto-save faithfully persisted a board that was not yet real.
  //
  // 1. HYDRATION. `layout` is seeded from React state that starts at
  //    DEFAULT_LAYOUT — an EMPTY board — and is only replaced once the prefs
  //    fetch resolves. charts_active_template can therefore name a layout while
  //    the board is still empty. Auto-saving in that window overwrites a real
  //    layout with nothing, and the unmount flush made it worse: navigate away
  //    from /charts before it hydrates and the empty board was written out.
  //    Nothing may be written until prefs AND the layout list have settled and
  //    the board has actually been taken from prefs.
  //
  // 2. SHRINK. Auto-save turns any transient bad board into permanent loss, so
  //    losing widgets is never assumed to be intentional: a board with fewer
  //    widgets than the stored layout is written ONLY when the user actually
  //    closed one. Worst case is now "we did not save", never "we saved the
  //    damage". The flag is cleared after each save, so every shrink needs its
  //    own deliberate removal.
  const boardSeeded = loadedFromPrefsRef.current || !prefs?.charts_workspace_layout
  const autoSaveReady = !prefsLoading && !templatesLoading && boardSeeded
  const shrinkBlocked = !!dockCompare?.shrunk && !userRemovedRef.current
  const autoSaveOk = autoSaveReady && dockAutoSaves && dockDirty && !shrinkBlocked

  // ⭐ (2026-11-29, board snapshot: lib/boardSnapshot.js) THE DEVICE'S COPY, REWRITTEN WHEN THE BOARD SETTLES: a beat after
  // the stored board keys last changed, and after this tab's writes of them have answered (the record carries the
  // document version they answered with), from the PREFERENCES CACHE (the server's copy plus this tab's own writes),
  // never from the board on screen and never while the board is still provisional. Off unless armed (the flag).
  const snapshotOn = useMemo(() => { try { return boardSnapshotEnabled() } catch { return false } }, [])
  useEffect(() => {
    if (!snapshotOn || boardHidden || awayLive) return undefined
    if (prefsLoading || prefsProvisional || prefsReadFailed || !loadedFromPrefsRef.current) return undefined
    const op = beginPrefsOp()
    let gone = false
    const t = setTimeout(() => {
      if (gone || op.stale()) return
      let settle
      try { settle = whenWritesSettle([...BOARD_SNAPSHOT_PREF_KEYS]) } catch { settle = undefined }
      Promise.resolve(settle).then(() => {
        if (gone || op.stale() || boardProvisionalRef.current) return
        try { writeBoardSnapshot({ user: op.user, prefs: prefsRef.current, docVersion: workspaceDocVersion() }) } catch { /* a cache only */ }
      }, () => {})
    }, BOARD_SNAPSHOT_WRITE_MS)
    return () => { gone = true; clearTimeout(t) }
  }, [snapshotOn, boardHidden, awayLive, prefsLoading, prefsProvisional, prefsReadFailed, loadedBoardSeq,   // eslint-disable-line react-hooks/exhaustive-deps
    prefs?.charts_workspace_layout, prefs?.charts_workspace_groups, prefs?.charts_active_template, prefs?.chart_settings,
    prefs?.charts_merged, prefs?.charts_theme, prefs?.charts_default_chart_widget, prefs?.theme])

  // The save dot beside the layout name (owner 11-16). null = say nothing (UCT Default is frozen;
  // a board with no named layout has nothing to save into). Words show only for 'saving' and
  // 'failed' (and a "Save" link on an unsaved layout that does not save itself); the resting
  // states are the dot and its tooltip. A refused save stays 'failed' until the board moves
  // (which schedules a fresh attempt) or a retry lands.
  const autoSaveFailed = !!autoSaveFailSig && dockDirty && autoSaveFailSig === arrangementSig(layout)
  const saveState = gridMode ? null
    : autoSaveFailed ? 'failed'
    : (autoSaveInFlight || autoSaveOk) ? 'saving'
    : savedFlash ? 'saved'
    : dockDirty ? 'dirty'
    : (dockActiveEntry && dockActiveId !== UCT_DEFAULT_ID) ? (dockAutoSaves ? 'auto' : 'saved')
    : null

  // ── Restoring a board a closed page left behind. ──
  // Offered, never docked by itself, and only once the board has loaded: a dock onto the default
  // board would be overwritten by the prefs answer, and its save would replace the real board.
  // Records are read here and deleted only after the save that holds their widgets is confirmed.
  // ⛔ A failed read is not a loaded board: between SWR's retries nothing is loading and no stored
  // board is present, so autoSaveReady reads true over the default board. A restore then would
  // save the default plus the orphan over the member's real board.
  const deskRestoreReady = autoSaveReady && !prefsReadFailed
  const offerDeskRestoreRef = useRef(null)
  const restoringRef = useRef(false)
  const restoreDeskRecord = useCallback(async (recordId) => {
    if (restoringRef.current) return
    restoringRef.current = true
    try {
      const uid = deskUidRef.current
      const owner = deskOwnerRef.current
      const op = beginPrefsOp()            // the member this restore is for, before its await
      const rec = (await listOrphans(uid, owner)).find(r => r.id === recordId)
      if (op.stale()) return               // signed out or switched while reading: not their board
      if (!rec || !Array.isArray(rec.widgets)) {       // another tab got there first
        setWorkspaceNotice(null)
        offerDeskRestoreRef.current?.()
        return
      }
      const current = layoutRef.current
      const taken = new Set([
        ...current.widgets.map(w => w.id),
        ...[...poppedBoardsRef.current.values()].flat().map(w => w.id),
      ])
      const adding = rec.widgets.filter(w => {
        if (!w?.id || taken.has(w.id)) return false
        taken.add(w.id)
        return true
      })
      const nextCount = current.widgets.length + adding.length
      if (!boardMayBecome(nextCount, current.widgets.length)) {
        showWorkspaceNotice(`This popped board could not be restored. ${boardRefusalSentence(nextCount)} It is still kept: close enough widgets, then restore it.`, {
          persistent: true,
          action: { label: 'Restore', run: () => restoreDeskRecord(recordId) },
        })
        return
      }
      if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null }
      const next = { ...current, widgets: clampWidgetsToRows(placeReturningWidgets(current.widgets, adding)) }
      layoutRef.current = next
      setLayout(next)
      let result = false
      try { result = await autosaveLayout(next, op) } catch { result = false }
      if (result === false) {
        // Not saved, so not restored: a board on screen that is not saved would read as done.
        const addedIds = new Set(adding.map(w => w.id))
        setLayout(prev => ({ ...prev, widgets: prev.widgets.filter(w => !addedIds.has(w.id)) }))
        showWorkspaceNotice('The popped board was not restored because your board could not be saved. It is still kept: reload to try again.', {
          persistent: true,
          action: { label: 'Reload', run: () => window.location.reload() },
        })
        return
      }
      confirmRestored(uid, recordId, owner)
      showWorkspaceNotice(adding.length
        ? `Restored ${adding.length} widget${adding.length === 1 ? '' : 's'} to this board.`
        : 'Those widgets are already on this board.')
      offerDeskRestoreRef.current?.()
    } finally {
      restoringRef.current = false
    }
  }, [autosaveLayout, showWorkspaceNotice])
  offerDeskRestoreRef.current = async () => {
    const uid = deskUidRef.current
    const owner = deskOwnerRef.current
    const all = await listOrphans(uid, owner)
    // A widget's record means nothing here: the widget never left the layout.
    for (const r of all) if (r.kind === 'widget') confirmRestored(uid, r.id, owner)
    const orphans = all.filter(r => r.kind === 'board' && Array.isArray(r.widgets))
    for (const r of orphans) if (!r.widgets.length) confirmRestored(uid, r.id, owner)   // nothing to bring back
    const rec = orphans.find(r => r.widgets.length)
    if (!rec) return
    const n = rec.widgets.length
    showWorkspaceNotice(`A popped board (${n} widget${n === 1 ? '' : 's'}) was closed. Restore it to this board?`, {
      persistent: true,
      action: { label: 'Restore', run: () => restoreDeskRecord(rec.id) },
    })
  }
  // ── The desktop app brings the desk back by itself. ──
  // Boards return to their named windows, placed by the shell, and no widget touches the main
  // board, so nothing is written. A window the shell refuses comes back through onBlocked and
  // docks, which keeps its record until that save lands.
  const deskRepopStartedRef = useRef(false)
  const [deskRepopSettled, setDeskRepopSettled] = useState(false)
  const repopDeskRef = useRef(null)
  repopDeskRef.current = async () => {
    if (deskRepopStartedRef.current) return
    deskRepopStartedRef.current = true
    try {
      // A re-popped board writes its record, which needs this page's lock granted first.
      await Promise.race([deskLockRef.current, new Promise(resolve => setTimeout(resolve, DESK_LOCK_WAIT_MS))])
      const uid = deskUidRef.current
      const owner = deskOwnerRef.current
      const op = beginPrefsOp()
      const orphans = await listOrphans(uid, owner)
      if (op.stale()) return
      const plan = planDeskRepop(orphans, layoutRef.current.widgets.map(w => w.id))
      for (const id of plan.drop) confirmRestored(uid, id, owner)
      for (const { id, widgets } of plan.boards) {
        poppedBoardsRef.current.set(id, widgets)
        saveBoardRecord(id, widgets)                // re-owned by this page: no longer an orphan
      }
      if (plan.boards.length) setPoppedLayouts(ls => [...ls, ...plan.boards])
      if (plan.widgetIds.length) {
        plan.widgetIds.forEach(saveWidgetRecord)
        setPoppedWidgetIds(prev => plan.widgetIds.reduce(popoutAddWidgetId, prev))
      }
      // Telemetry (plan 5.1): a saved desk came back at launch.
      if (plan.boards.length || plan.widgetIds.length) reportDesktopEvent('desk_restored')
    } finally {
      setDeskRepopSettled(true)
    }
  }
  useEffect(() => {
    if (!deskRestoreReady || !deskUid || isMobile) return
    if (deskRestoresItself()) repopDeskRef.current?.()
    else offerDeskRestoreRef.current?.()
  }, [deskRestoreReady, deskUid, isMobile])
  // ⛔ An effect, not the finally above: this runs after the commit that mounts the windows, and a
  // child's effect (registerPopout) runs before its parent's. Clearing the signal sooner lets
  // ChartsDeskHost see no signal and no window, and unmount the desk it was asked to hold.
  useEffect(() => {
    if (deskRepopSettled || isMobile || storedLayoutUnreadable) finishDeskLaunch()
  }, [deskRepopSettled, isMobile, storedLayoutUnreadable])

  const runNamedSave = useCallback(() => {
    const sig = arrangementSig(layoutRef.current)
    setAutoSaveInFlight(true)
    Promise.resolve(namedSaveRef.current?.({ auto: true }))
      .then((r) => setAutoSaveFailSig(r && r.ok === false ? sig : null), () => setAutoSaveFailSig(sig))
      .finally(() => setAutoSaveInFlight(false))
    userRemovedRef.current = false
  }, [])

  flushNamedSaveRef.current = () => { if (autoSaveOk) runNamedSave() }

  // Persist the arrangement into the open layout shortly after it settles.
  //
  // ⛔ Keyed on the arrangement SIGNATURE, not on handleSaveLayout. That callback
  // is rebuilt whenever any of half a dozen prefs change, and every rebuild
  // restarted the timer — so on a busy board the write could be pushed back
  // indefinitely and a "debounced" save might never land at all. The signature
  // only moves when the board actually moves, so the timer means what it says.
  // dockDirty is the trigger AND the stop condition (the save clears it), so
  // this cannot loop. Switching away no longer depends on this at all — the
  // flush above covers it.
  // The guard is silent by design, which makes it invisible when it fires. Say so
  // once per transition: if a layout ever "loses" a widget again, this line in the
  // console is the evidence that the board came back short — and the proof that
  // the short board was NOT written to the library.
  useEffect(() => {
    if (!shrinkBlocked) return
    console.warn('[layout-dock] auto-save skipped — the board has fewer widgets than the layout stored, and nothing was closed by hand. The stored layout was left intact.')
  }, [shrinkBlocked])

  const dirtySig = autoSaveOk ? arrangementSig(layout) : null
  const runNamedSaveRef = useRef(null)
  runNamedSaveRef.current = runNamedSave
  useEffect(() => {
    if (!dirtySig) return
    const t = setTimeout(() => { runNamedSaveRef.current?.() }, 400)
    return () => clearTimeout(t)
  }, [dirtySig])

  // Leaving /charts entirely (SPA nav, tab close) is a switch too.
  useEffect(() => () => { flushNamedSaveRef.current?.() }, [])

  // Duplicate — the COPY is made from what is STORED for that layout, not from
  // the board on screen, so duplicating a layout you are not in does what it
  // says. A prebuilt duplicates into a personal copy you can actually edit.
  const handleDockDuplicate = useCallback(async (entry) => {
    const src = entry.id === UCT_DEFAULT_ID
      ? { layout: parseLayout(UCT_DEFAULT_LAYOUT) || UCT_DEFAULT_LAYOUT }
      : (globalLayouts.find(t => t.id === entry.id) || myLayouts.find(t => t.id === entry.id))
    if (!src?.layout) return
    const taken = new Set([...globalLayouts, ...myLayouts].map(t => t.name))
    let name = `${entry.name} copy`
    for (let n = 2; taken.has(name); n += 1) name = `${entry.name} copy ${n}`
    try {
      await saveLayout({ name, layout: src.layout, groups: null, scope: 'user' })
    } catch { /* surfaced by SWR revalidate */ }
  }, [globalLayouts, myLayouts, saveLayout])

  // Rename — PATCHes the row in place. The name also lives in
  // charts_active_template, and handleSaveLayout UPSERTS BY THAT NAME, so a
  // stale copy there would make the very next auto-save recreate the layout
  // under its old name — a duplicate, from a rename. Keep the two in step.
  const handleDockRename = useCallback(async (id, name) => {
    suppressAutoSave()
    const op = beginPrefsOp()            // the member this rename is for, before its await
    try {
      const saved = await renameLayout(id, name)
      const active = parsePref(prefs?.charts_active_template, null)
      if (active?.id === id) {
        setPref('charts_active_template', JSON.stringify({ ...active, name: saved?.name || name }), op)
      }
    } catch { /* rolled back in the hook */ }
  }, [renameLayout, prefs?.charts_active_template, setPref, suppressAutoSave])

  // Delete — reuses the workspace's own handler, so deleting the layout you are
  // IN still falls back to UCT Default rather than leaving you on a ghost.
  const handleDockDelete = useCallback((entry) => {
    if (!entry || entry.id === UCT_DEFAULT_ID) return undefined
    // Returned so the dock can re-read Recently deleted once the delete landed.
    return handleDeleteTemplate(entry.id)
  }, [handleDeleteTemplate])

  // COV-06 — a named layout was restored from its version history. The library
  // row is adopted from the route's answer; if it is the layout you are IN, the
  // board takes the restored arrangement WITHOUT the switch flush, otherwise the
  // next auto-save would write the replaced board straight back over it.
  const handleDockRestored = useCallback((row) => {
    if (!row || row.id == null) return
    adoptLayoutRow(row)
    if (row.id === dockActiveId) applyTemplate(row, { skipFlush: true })
  }, [adoptLayoutRow, applyTemplate, dockActiveId])

  // Same contract as Open Layout: opening a workspace layout leaves grid mode.
  const handleDockOpen = useCallback((entry) => {
    if (gridMode) mc.exitGrid()
    // (review of #3117) a dock tab: a return shows the board as it was left (prebuilt ones too)
    if (entry.id === UCT_DEFAULT_ID) { applyUctDefault({ fromTab: true }); return }
    const tpl = globalLayouts.find(t => t.id === entry.id) || myLayouts.find(t => t.id === entry.id)
    if (tpl) applyTemplate(tpl, { fromTab: true })
  }, [gridMode, mc, applyUctDefault, applyTemplate, globalLayouts, myLayouts])

  // ⭐ A1.3b (owner Q7) — "Switched to “Day” · Undo" for a MEMBER's layout open (the Dock and the
  // Layouts menu; never the Agent's, which keeps its own Undo with the same rules —
  // `layoutUndo.js`). The board snapshot is taken BEFORE the switch.
  // ⛔ A remembered open is SHOWN only once the board has actually switched to it — an open
  // can be a no-op (a layout with no widgets, a refused board size, an unknown entry), and the
  // toast must never say "Switched to “X”" when nothing switched (Agent review, 2026-10-13).
  const [layoutUndo, setLayoutUndo] = useState(null)   // { plan, note, shown, at }
  // Owner 11-16: no "Switched to …" banner. The state above still runs (cheap, and the switch can come back).
  const rememberLayoutOpen = useCallback((to) => {
    if (!to || to.id == null || String(to.id) === String(dockActiveId)) return
    setLayoutUndo({ plan: planLayoutUndo(agentLayoutsRef.current, to), note: null, shown: false, at: Date.now() })
  }, [dockActiveId])
  useEffect(() => {
    if (layoutUndo && !layoutUndo.shown && layoutUndo.plan.to && dockActiveId != null && String(dockActiveId) === String(layoutUndo.plan.to.id)) {
      setLayoutUndo({ ...layoutUndo, shown: true })
    }
    // ⛔ …and it goes the moment the board moves on to another layout (an Agent open, another
    // Dock click). "Switched to “Swing”" beside the Agent's "Opened “Macro”" is two messages
    // disagreeing about the board (Agent integration test, 2026-10-13).
    if (layoutUndo && layoutUndo.shown && layoutUndo.plan.to && dockActiveId != null && String(dockActiveId) !== String(layoutUndo.plan.to.id)) {
      setLayoutUndo(null)
    }
  }, [dockActiveId, layoutUndo])
  const memberDockOpen = useCallback((entry) => {
    closeToolbarMenus()   // option E: picking a tab closes any open top-bar menu
    rememberLayoutOpen(entry)
    handleDockOpen(entry)
  }, [rememberLayoutOpen, handleDockOpen, closeToolbarMenus])
  // The Layout Dock's permanent "Multi chart" tab (owner 12-04): opens the grid at its last size. Leaving it is any
  // layout tab (handleDockOpen exits grid mode) or the Workspace button.
  const openGridTab = useCallback(() => { closeToolbarMenus(); mc.enterGrid() }, [closeToolbarMenus, mc])
  const closeGridSizeMenu = useCallback(() => setMcMenuOpen(false), [])
  const gridSizeLabel = useMemo(() => { const l = parseLayoutId(mc.state.layout); return `${l.rows}×${l.cols}` }, [mc.state.layout])
  const undoLayoutOpen = useCallback(() => {
    if (!layoutUndo) return
    const d = layoutUndoDecision(layoutUndo.plan, agentLayoutsRef.current)
    if (!d.ok) { setLayoutUndo({ ...layoutUndo, note: d.sentence }); return }
    setLayoutUndo(null)
    handleDockOpen({ id: d.open.id, name: d.open.name })
  }, [layoutUndo, handleDockOpen])
  useEffect(() => {
    if (!layoutUndo) return undefined
    // an open that never landed is forgotten quickly; a shown toast stays 10 s (6 s for a refusal)
    const t = setTimeout(() => setLayoutUndo(null), !layoutUndo.shown ? 4000 : layoutUndo.note ? 6000 : 10000)
    return () => clearTimeout(t)
  }, [layoutUndo])

  // ＋ — create the empty layout under the typed name (CREATE-ONLY: an existing name is
  // refused, never replaced — dockCreate.js), THEN blank the board and make it active.
  // You build it from there and save again through Layouts ▾.
  const handleDockCreate = useCallback(async (name) => {
    const res = await createEmptyNamedLayout(name, { saveLayout, cols: GRID_COLS })
    if (!res.ok) { showWorkspaceNotice(res.reason); return }
    handleNewLayout({ activeTemplate: { id: res.saved.id, name: res.saved.name || name, scope: res.saved.scope || 'user' } })
  }, [handleNewLayout, saveLayout, showWorkspaceNotice])

  // The workspace's feedback host. It sits outside every menu and panel so a
  // message survives the control that produced it.
  const noticeHost = (
    <div className={vhStyles.noticeHost} role="status" aria-live="polite" data-testid="workspace-notice-host">
      {storedLayoutUnreadable && !layoutHeldDismissed && (
        <div className={`${vhStyles.notice} ${vhStyles.noticeWarn}`} data-testid="layout-held-notice">
          <UIcon name="warning" size={16} gold={false} />
          <span className={vhStyles.noticeText}>
            <strong>Your saved board could not be read.</strong>{' '}
            A default board is showing instead. Your saved board has been kept as it was, and
            changes made here are not saved automatically until you open a layout or save this one.
            {historyAvailableForNotice && ' You can also restore an earlier version from Layouts, Version history.'}
          </span>
          <button type="button" className={vhStyles.noticeDismiss} aria-label="Dismiss" onClick={() => setLayoutHeldDismissed(true)}>
            <UIcon name="x" size={14} gold={false} />
          </button>
        </div>
      )}
      {remoteFocus && (
        <div className={vhStyles.notice} data-testid="remote-focus-chip">
          <UIcon name="info" size={16} gold={false} />
          <span className={vhStyles.noticeText}>{remoteFocusLabel(remoteFocus.src)}: <strong>{remoteFocus.sym}</strong></span>
          <button type="button" className={vhStyles.noticeDismiss} data-testid="remote-focus-switch" onClick={switchToRemoteFocus}>
            Switch
          </button>
          <button type="button" className={vhStyles.noticeDismiss} aria-label="Dismiss" onClick={() => setRemoteFocus(null)}>
            <UIcon name="x" size={14} gold={false} />
          </button>
        </div>
      )}
      {workspaceNotice && (
        <div className={vhStyles.notice} data-testid="workspace-notice">
          <UIcon name="info" size={16} gold={false} />
          <span className={vhStyles.noticeText}>{workspaceNotice.text}</span>
          {workspaceNotice.action && (
            <button type="button" className={vhStyles.noticeDismiss} data-testid="workspace-notice-action" onClick={workspaceNotice.action.run}>
              {workspaceNotice.action.label}
            </button>
          )}
          <button type="button" className={vhStyles.noticeDismiss} aria-label="Dismiss" onClick={() => setWorkspaceNotice(null)}>
            <UIcon name="x" size={14} gold={false} />
          </button>
        </div>
      )}
    </div>
  )

  // ── UCT Agent ── the far-right workspace column. The shared gate (agentFlag.useAgentAccess): an
  // admin with the per-browser switch, or, while the member door is open (UCT_AGENT_MEMBERS_ENABLED=1),
  // a paid member whose switch is not off; the server routes hold the same door.
  // The host reads the charts through chartApiById (each ChartWidget's own agent
  // adapter) and the visible board below — it never writes prefs itself.
  const agentAccessOn = useAgentAccess(auth)
  // A hidden board is not the page showing: it offers no Agent and registers no page host for it.
  const agentAllowed = agentAccessOn && !boardHidden && !awayLive
  // The panel's code is fetched in the background before the first open, so that open slides
  // in on the first click instead of waiting on the download.
  useEffect(() => {
    if (!agentAllowed) return undefined
    const idle = window.requestIdleCallback || ((f) => setTimeout(f, 1500))
    const cancel = window.cancelIdleCallback || clearTimeout
    const id = idle(() => { loadAgentPanel().catch(() => {}) })
    return () => cancel(id)
  }, [agentAllowed])
  const [agentOpen, setAgentOpenState] = useState(() => readLocal(AGENT_OPEN_KEY) === '1')
  const setAgentOpen = useCallback((v) => { setAgentOpenState(v); writeLocal(AGENT_OPEN_KEY, v ? '1' : '0') }, [])
  // Saved watchlists (the DATA, not the widget) for the Agent: the member's OWN lists,
  // the same rows the Watchlists page reads, fetched only while the Agent is open.
  // Writes go through the page's own REST routes (agent/host.js); afterwards every
  // /api/watchlists* key re-reads, so each open list — widget or page — updates.
  const { data: agentWatchlists } = useSWR(agentAllowed && agentOpen ? '/api/watchlists?include_prebuilt=0' : null,
    (u) => fetch(u, { credentials: 'include' }).then(r => (r.ok ? r.json() : [])), { revalidateOnFocus: false })
  const { mutate: swrMutate } = useSWRConfig()
  const agentWatchlistsRef = useRef(null)
  agentWatchlistsRef.current = {
    lists: agentWatchlists,
    revalidate: () => swrMutate(k => typeof k === 'string' && k.startsWith('/api/watchlists')),
  }
  // ⚠️ Hooks live ABOVE the phone early-return; the ref is filled below it.
  const agentWidgetsRef = useRef([])
  // widget.add / its undo go through the SAME handlers the Widgets menu and a
  // widget's ✕ use — read through a ref so the host never holds a stale closure.
  const agentWidgetOpsRef = useRef(null)
  // The link-group tickers (what a chart's symbol IS, mounted or not) are read from `groupSymsStore` when asked.
  agentWidgetOpsRef.current = {
    // `init` (optional): { tf, symbol } a new chart is BORN with (unlinked, on that
    // ticker and timeframe) instead of being created on a default and then changed;
    // { opts } a widget is born with (a Watchlist widget carrying its list — the
    // ?openWatchlist= door's own seed shape).
    add: (t, place, init) => handleAddWidget(t, init?.opts ? { ...init.opts } : init?.tf ? { tf: init.tf } : undefined, { place, unlinkedSymbol: init?.symbol || null }),
    // PERSISTENCE ACK for the Agent's receipt: write the board and the link-group tickers NOW
    // (instead of after their debounce) through the SAME writer the autosave uses, and answer
    // only once the server has. `{ ok, conflict, reason }` — `ok` means the server accepted
    // this tab's current board; anything else means it is on screen but NOT saved. The
    // autosave's own guards apply: an unreadable stored board or a board commit in flight is
    // never written over, and is reported as not confirmed rather than bypassed.
    // `settle` (W2 audit, live 2026-11-04: a 2×2 grid's receipt waited ~20 s behind the NEW charts' own chart_settings
    // writes as they loaded): the other preference writes to wait for. A change that is only the board's widgets
    // (arrangement, adds, removals, tickers / timeframes of its charts) passes [] — its own writes are the layout and
    // the link-group tickers, and their conflicts are still checked; everything else waits exactly as before.
    persist: async ({ settle = ['charts_active_template', 'chart_settings'] } = {}) => {
      if (storedLayoutUnreadableRef.current || boardCommitInFlightRef.current) return { ok: false, conflict: false, reason: 'not-saved' }
      if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null }
      dropPendingGroupsSave()   // (review of #3741) the pending pick too: the tickers are written just below, as they are now
      const [board, groups] = await Promise.all([
        setPref('charts_workspace_layout', serializeLayout(layoutRef.current)),
        setPref('charts_workspace_groups', JSON.stringify(groupSymsStore.get())),
      ])
      if (settle.length) await whenWritesSettle(settle)
      const conflict = hasWorkspaceConflict(['charts_workspace_layout', 'charts_workspace_groups', 'charts_active_template', 'chart_settings'])
      return { ok: board !== false && groups !== false && !conflict, conflict, reason: conflict ? 'conflict' : (board === false || groups === false ? 'not-saved' : null) }
    },
    remove: handleRemoveWidget, color: handleColorChange, cancelPending: cancelPendingAdd,
    // ── arrangement (UCT Agent, Batch 5): the board's OWN geometry rules and writer ──
    grid: () => ({ cols: GRID_COLS, rows: FIXED_ROWS }),
    minOf: (w) => ({ minW: WIDGET_DEFAULTS[w?.type]?.minW || 2, minH: WIDGET_DEFAULTS[w?.type]?.minH || 3 }),
    // A DROP, computed (pure): the moved widget lands at `rect` and every other widget
    // re-tiles around it — exactly handleDragStop's repackAroundMoved.
    repack: (widgets, id, rect) => repackAroundMoved(widgets, id, rect),
    // A RESIZE, computed (pure): the custom resize handles' own resolveResize — the edge moves,
    // the neighbour it moves into shrinks (never below its minimum), everything stays on the grid.
    resize: (widgets, id, rect, handle) => resolveResize(widgets, { i: id, ...rect }, handle),
    // The "all charts" theme result (pure) — applyThemeToAllCharts' own computation.
    themeAll: (widgets, themeId) => {
      const t = CHART_THEME_BY_ID[themeId]
      return t ? themeAllChartWidgets(widgets, t, mergeChartSettings(prefs.chart_settings)) : null
    },
    // ONE board write for an arrangement: remove widgets, set fields on widgets, re-insert
    // exact widgets (Undo of a removal), and the layout's theme — clamped into the grid and
    // auto-saved like every manual change. A removal is marked as the member's own (the
    // shrink guard lets it persist, as for the ✕ button).
    applyBoard: (p) => {
      if (p.remove?.length) userRemovedRef.current = true
      setLayout(prev => {
        const widgets = prev.widgets.filter(w => !(p.remove || []).includes(w.id))
          .map(w => (p.set?.[w.id] ? { ...w, ...p.set[w.id] } : w))
        for (const r of p.restore || []) if (!widgets.some(w => w.id === r.id)) widgets.push(r)
        const next = { ...prev, widgets: clampWidgetsToRows(widgets) }
        if ('layoutTheme' in p) { if (p.layoutTheme == null) delete next.layoutTheme; else next.layoutTheme = p.layoutTheme }
        scheduleSave(next)
        return next
      })
    },
  }
  // Named layouts, read EXACTLY as the Layout Dock reads them (dockEntries + the
  // charts_active_template pointer) and changed ONLY through the dock's own handlers:
  // open = the dock's open (a no-op for the layout already open), rename =
  // handleDockRename (keeps the active pointer in step), save-as = saveCurrentAs with
  // createOnly (never replaces an existing layout of that name).
  // `unsaved`: would switching away DISCARD edits? Only your own layouts auto-save
  // (and are flushed on switch); edits on UCT Default, a prebuilt or a blank board
  // are dropped by a switch — the manual product does the same, silently.
  const agentLayoutsRef = useRef(null)
  // C3-037..039: the Layout Dock's own door to its RAIL (pin, move, take off the bar) — set by
  // LayoutDock itself on every render (LayoutDock.jsx agentRef), read through host.layoutDock.
  const agentDockRef = useRef(null)
  // { openLibrary } — the Layouts menu's "Layout library…" row (LayoutDock.jsx controlRef).
  const dockCtlRef = useRef(null)
  // This tab's layout trail (layoutTrail.js): every change of the open-layout pointer, from the
  // Dock or the Agent alike, so "switch back to the previous layout" has an answer.
  const layoutTrailRef = useRef({ last: null, trail: [] })
  const layoutTrail = observeActive(layoutTrailRef.current, dockActiveTpl)
  // A chart selected on another layout is never "this chart" here (A → B → A included).
  if (selectedChartRef.current && selectedChartRef.current.layoutId !== dockActiveId) selectedChartRef.current = null
  // Every opening of a layout is a new visit (A → B → A included): the Agent drops the chart refs its
  // session memory holds for the board when this moves (agent/host.js `boardVisit`, GATE-C.md §1).
  const boardVisitRef = useRef({ id: undefined, n: 0 })
  if (boardVisitRef.current.id !== dockActiveId) boardVisitRef.current = { id: dockActiveId, n: boardVisitRef.current.n + 1 }
  {
    const active = dockActiveTpl
    const known = active?.id != null && dockEntries.some(e => e.id === active.id)
    let unsaved
    if (dockAutoSaves && known) unsaved = false
    else if (UCT_DEFAULT_OFFERED && active?.id === UCT_DEFAULT_ID) unsaved = arrangementSig(layout) !== arrangementSig(parseLayout(UCT_DEFAULT_LAYOUT) || UCT_DEFAULT_LAYOUT)
    else if (known) unsaved = dockDirty
    else unsaved = (layout.widgets?.length || 0) > 0
    agentLayoutsRef.current = {
      entries: dockEntries,
      active: known ? { id: active.id, name: active.name, scope: active.scope || 'user' } : null,
      // An open layout the list has not confirmed yet (the list is still loading): the Agent's
      // protected-layout guard must FAIL CLOSED here, not read it as an unsaved board.
      pendingActive: !known && active?.id != null ? { id: active.id, name: active.name || null } : null,
      unsaved,
      arrangement: arrangementSig(layout),
      // The layouts this tab had open before, most recent first (never the open one).
      recent: recentLayouts(layoutTrail, active?.id),
      open: (entry) => { if (entry && entry.id !== dockActiveId) handleDockOpen(entry) },
      rename: (id, name) => handleDockRename(id, name),
      saveAs: (name) => saveCurrentAs(name, 'user', { createOnly: true }),
      refresh: () => refreshLayouts(),
      // A NEW empty layout — the dock's own blank shape ({ widgets: [], cols }) — saved
      // create-only and WITHOUT touching the board (the dock's "New layout" blanks the board
      // first, then upserts by name). Switching to it stays a separate, ordinary open.
      create: (name) => saveLayout({ name, layout: { widgets: [], cols: GRID_COLS }, groups: null, scope: 'user', createOnly: true }),
      // The dock's own delete (DELETE by id; throws if the server refuses). The Agent never
      // deletes the OPEN layout (the dock would first switch the board to UCT Default).
      remove: (id) => { dropKeptBoardOf(id); return deleteLayout(id) },
      // "Save current arrangement" — the Layouts ▾ menu's own handler (board first, then the
      // open layout's row, only after the board was accepted). {ok, named: saved|none|failed}.
      saveCurrent: () => handleSaveLayout(),
      // The dock's duplicate (a copy of the STORED layout), but create-only: a name that
      // already exists is refused by the server instead of overwritten.
      duplicate: (id, name) => {
        const src = id === UCT_DEFAULT_ID
          ? { layout: parseLayout(UCT_DEFAULT_LAYOUT) || UCT_DEFAULT_LAYOUT }
          : (globalLayouts.find(t => t.id === id) || myLayouts.find(t => t.id === id))
        if (!src?.layout) return Promise.reject(new Error('that layout has no stored content to copy'))
        return saveLayout({ name, layout: src.layout, groups: null, scope: 'user', createOnly: true })
      },
    }
  }
  // UCT Agent's settings + navigation reach: the SAME preference writer the Settings page
  // uses (resolves true only once the server accepted it) and the router's navigate().
  const agentPrefsRef = useRef(null)
  agentPrefsRef.current = { prefs, setPref, setPrefMerged }
  const agentNavRef = useRef(null)
  // ⭐ W1-B B-06: Replay Mode for UCT Agent — the SAME handlers the Replay dialog uses (startReplay with no timeframe
  // change / exitReplayMode) and the shared cutoff, read through a ref so the host memo stays dependency-free.
  const agentReplayRef = useRef(null)
  agentReplayRef.current = { cutoff: replayCutoff, start: startReplay, exit: exitReplayMode }
  // Tools → Compare Symbols for UCT Agent (compare.openView, pages/charts/compareAgent.js): the panel's open state, the tab
  // it reports, the last `uct:compare-open` detail, and the panel's own close — through a ref (the host memo stays
  // dependency-free). `hasChart` is openCompare's own test; `percentOn` reads the chart the panel will resolve.
  const agentCompareRef = useRef(null)
  agentCompareRef.current = {
    mobile: isMobile, grid: gridMode, open: compareOpen, tab: compareTab, intent: compareIntent,
    hasChart: () => (layoutRef.current?.widgets || []).some(w => w.type === 'chart'),
    percentOn: () => { try { return !!compareChartApi(chartApiByIdRef.current, activeChartRef.current)?.getPercentScale?.() } catch { return false } },
    close: closeCompare,
  }
  // Custom-Period Sort for UCT Agent (periodSort.run / periodSort.dock): the popover's own runPeriodSort, the panel's own
  // Dock (handleDockPeriodSort), and the state they write, read through a ref (the host memo stays dependency-free).
  const agentPeriodSortRef = useRef(null)
  agentPeriodSortRef.current = {
    panel: periodSortPanel, cutoff: replayCutoff, marker: startMarker, markerStyle: startMarkerStyle,
    run: runPeriodSort, dock: handleDockPeriodSort, widgets: () => layoutRef.current?.widgets || [],
    // Undo of a run: the panel, cutoff and marker exactly as they were (the same setters the popover and Exit replay use)
    restore: (was) => {
      setPeriodSortPanel(was.panel ? { ...was.panel } : null)
      setReplayCutoff(was.cutoff ?? null)
      setStartMarker(was.marker ?? null)
      if (was.markerStyle) setStartMarkerStyle(was.markerStyle)
    },
    // Undo of a Dock: the board writer the Agent's widget changes use (remove the docked widget, put back any widget the
    // dock's split resized), then the floating panel it came from
    undock: ({ remove, set, panel }) => {
      agentWidgetOpsRef.current.applyBoard({ remove: [remove], set: set || {} })
      setPeriodSortPanel(panel ? { ...panel } : null)
    },
  }
  // ⭐ THE TOP BAR'S "CREATE INDICATOR" (`createIndicatorEntry.js`). The chart is found AT THE PRESS, from
  // what the refs hold then: the chart last clicked on this board, else the one the member is on, else the
  // first in reading order. ⛔ Nothing here is state the board renders from on a chart switch.
  const [createIndicatorMsg, setCreateIndicatorMsg] = useJournalToast()
  const openCreateIndicatorFromTopBar = useCallback(() => {
    closeToolbarMenus()
    const clicked = selectedChartRef.current
    const answer = openCreateIndicatorOn(chartForCreateIndicator({
      apiById: chartApiByIdRef.current,
      widgets: agentWidgetsRef.current,
      selectedWidgetId: clicked && clicked.layoutId === dockActiveIdRef.current ? clicked.widgetId : null,
      activeId: activeChartRef.current,
    }))
    if (!answer.ok) setCreateIndicatorMsg(answer.message)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refs and a state setter: all stable
  }, [closeToolbarMenus])
  const inRouter = useInRouterContext()
  const agentHost = useMemo(() => buildWorkspaceHost({
    chartApiById: chartApiByIdRef,
    getWidgets: () => agentWidgetsRef.current,
    // the chart the member last clicked on THIS layout (its widget id), else null
    selectedChart: () => {
      const s = selectedChartRef.current
      return s && s.layoutId === dockActiveIdRef.current ? s.widgetId : null
    },
    boardVisit: () => boardVisitRef.current.n,
    widgetLabel: (t) => WIDGET_LABELS[t] || t,
    widgetOps: {
      layout: () => layoutRef.current,
      add: (t, place, init) => agentWidgetOpsRef.current.add(t, place, init),
      remove: (id) => agentWidgetOpsRef.current.remove(id),
      color: (id, c) => agentWidgetOpsRef.current.color(id, c),
      cancelPending: () => agentWidgetOpsRef.current.cancelPending(),
      raiseBound: (sentence) => setBoardRefusal(sentence),
      groupSyms: () => groupSymsStore.get(),
      persist: (opts) => agentWidgetOpsRef.current.persist(opts),
      // a board autosave is armed (e.g. a grid cell's settings edit wrote the main chart) and not yet sent
      savePending: () => !!saveTimerRef.current,
      grid: () => agentWidgetOpsRef.current.grid(),
      minOf: (w) => agentWidgetOpsRef.current.minOf(w),
      repack: (ws, id, rect) => agentWidgetOpsRef.current.repack(ws, id, rect),
      resize: (ws, id, rect, handle) => agentWidgetOpsRef.current.resize(ws, id, rect, handle),
      themeAll: (ws, themeId) => agentWidgetOpsRef.current.themeAll(ws, themeId),
      applyBoard: (p) => agentWidgetOpsRef.current.applyBoard(p),
      // link groups E-H are offered only while CHARTS_EXTRA_GROUPS_ENABLED is on (the colour dot's own rule)
      extraGroups: () => extraGroupsOnRef.current === true,
    },
    layouts: () => agentLayoutsRef.current,
    layoutDock: () => agentDockRef.current,
    watchlists: {
      getLists: () => agentWatchlistsRef.current.lists,
      revalidate: () => agentWatchlistsRef.current.revalidate(),
    },
    // ONE writer per setting the Agent may change (literal keys — the preference rails
    // check every write site); any other key is refused here, whatever is asked.
    prefs: {
      read: () => agentPrefsRef.current.prefs,
      write: (k, v) => {
        const sp = agentPrefsRef.current.setPref
        const w = {
          theme: (x) => sp('theme', x),
          default_chart_tf: (x) => sp('default_chart_tf', x),
          alert_sound: (x) => sp('alert_sound', x),
          alert_sound_type: (x) => sp('alert_sound_type', x),
          // the member's saved chart templates (a JSON list) — the key Chart Settings → Templates writes
          chart_templates: (x) => sp('chart_templates', x),
          // the Volume pane's height on every chart — the key dragging its separator writes (ChartPane.handleVolPaneResize)
          charts_vol_pane_pct: (x) => sp('charts_vol_pane_pct', x),
        }[k]
        return w ? w(v) : Promise.resolve(false)
      },
      // the member's saved indicator templates: a list another tab may be writing, so merged, as the Indicator templates bar writes it
      merge: (k, updater) => (k === 'indicator_templates'
        ? agentPrefsRef.current.setPrefMerged('indicator_templates', updater)
        : Promise.resolve(false)),
    },
    navigate: (to) => agentNavRef.current?.(to),
    compare: compareAgentSource(() => agentCompareRef.current),
    periodSort: {
      read: () => {
        const r = agentPeriodSortRef.current
        if (!r) return null
        return { panel: r.panel ? { ...r.panel } : null, cutoff: r.cutoff ?? null, marker: r.marker ?? null, markerStyle: r.markerStyle || 'line' }
      },
      run: (a) => { const r = agentPeriodSortRef.current; if (!r) return false; setPeriodSortChart(activeChartRef.current); r.run(a.start, a.end, !!a.replay, a.group || null, null, a.markStart || 'off'); return true },
      restore: (was) => { const r = agentPeriodSortRef.current; if (!r) return false; r.restore(was); return true },
      // the panel's own Dock, on the panel that is open now; the new widget's id (null when no panel is open)
      dock: () => { const r = agentPeriodSortRef.current; const p = r?.panel; return p ? r.dock(p.start, p.end, p.group) : null },
      widgets: () => agentPeriodSortRef.current?.widgets?.() || [],
      undock: (u) => { const r = agentPeriodSortRef.current; if (!r) return false; r.undock(u); return true },
    },
    replay: {
      read: () => agentReplayRef.current?.cutoff ?? null,
      set: (iso) => { const r = agentReplayRef.current; if (!r) return; if (iso) r.start(iso, null); else r.exit() },
    },
    gridControl: gridAgentControl,
  }), [])   // eslint-disable-line react-hooks/exhaustive-deps
  // ⭐ W2-C1: the app-level Agent host knows this page's host; /charts keeps its own dock + panel below (`owned`).
  useAgentPageHost(boardHidden || awayLive ? null : 'charts', agentHost, { owned: true })
  // ⭐ INDICATORS ⇄ AGENT (2026-10-12) — while the Agent is available here, a chart's Create Indicator /
  // Modify door opens the Agent on THAT chart (it asks what to build) instead of the chart-side dock.
  // The toolbar names its chart `chartId` or `chartId:tabId`; the host names it `chartId~tabId`. A
  // chart the host can't see (a pop-out, a float), the phone app and Multi Chart are declined ⇒ the dock.
  // `agent/indicatorEntry.js`.
  const [agentRequest, setAgentRequest] = useState(null)
  const agentRequestSeq = useRef(0)
  const agentWhereRef = useRef({ mobile: false, gridMode: false })
  agentWhereRef.current = { mobile: isMobile, gridMode }
  useEffect(() => {
    if (!agentAllowed) return undefined
    return setIndicatorAgentRoute(({ chartId, defId = null, name = null }) => {
      const ref = resolveAgentChart({ chartId, host: agentHost, ...agentWhereRef.current })
      if (!ref) return false
      setAgentOpen(true)
      setAgentRequest({ id: ++agentRequestSeq.current, chartRef: ref, defId, name })
      return true
    })
  }, [agentAllowed, agentHost, setAgentOpen])
  // UCT News "Continue in UCT Agent" (agent/newsAsk.openAgent): the panel opens on that conversation.
  useEffect(() => {
    if (!agentAllowed) return undefined
    const onOpen = (e) => {
      const conversationId = e?.detail?.conversationId
      if (typeof conversationId !== 'string' || !conversationId) return
      setAgentOpen(true)
      setAgentRequest({ id: ++agentRequestSeq.current, kind: 'conversation', conversationId })
    }
    window.addEventListener(AGENT_OPEN_EVENT, onOpen)
    return () => window.removeEventListener(AGENT_OPEN_EVENT, onOpen)
  }, [agentAllowed, setAgentOpen])

  if (isMobile) {
    // Phone: the chart-first mobile app (full-bleed chart + bottom-sheet
    // pickers; non-chart widgets open as full-screen pages). Rendered inside
    // the provider so widgets keep color-group ticker linking. Grid mode
    // renders as a vertically stacked cell list (its own @media CSS).
    return (
      <ContextChannelsProvider>
      <WorkspaceContext.Provider value={workspaceValue}>
        {/* QA pass 3 follow-up (O3): the phone and tablet shell names its symbol too. It returned before the desktop
            board's ChartsTitleSync, so "Pick up where you left off" on the member's other devices read "Charts", never
            "NVDA 1D chart" (lib/places.js reads the detail this publishes). Renders nothing. */}
        <ChartsTitleSync store={groupSymsStore} active={!boardHidden} tf={placeTf} />
        <ChartsReportContext active={!boardHidden} board={layoutTitle} />
        {gridMode ? (
          <div className={styles.workspace} data-charts-theme={chartsTheme} style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
            {/* Phone toolbar: an exit control, kept as a safety net.
                ⚰️ It used to read "grid mode persists from desktop… a phone user
                is TRAPPED in it" — that inheritance was the MOB-08 defect and is
                fixed at the source: `mode` is device-scoped, so a phone no longer
                inherits the desktop's grid at all. The button stays because a
                phone that reaches grid mode by any future path still needs a way
                out, and exiting now writes only the MOBILE branch. */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 8px', borderBottom: '1px solid var(--border, #2a3340)', flex: '0 0 auto' }}>
              <span style={{ fontSize: 12, color: 'var(--ut-gold, #c9a84c)', fontWeight: 600 }}>▦ Multi Chart</span>
              <button
                type="button"
                className={styles.toolbarBtn}
                style={{ marginLeft: 'auto' }}
                onClick={() => mc.exitGrid()}
              >Exit Multi Chart</button>
            </div>
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
              <MultiChartGrid mc={mc} writeMainChart={writeMainChartSettings} mainChartSource={mainChartSource} mainChartId={mainChartId} /* phone: no top bar, the group stays a strip */ />
            </div>
          </div>
        ) : (
          <MobileChartsApp
            widgets={layout.widgets}
            onRemove={handleRemoveWidget}
            onColorChange={handleColorChange}
            onOptsChange={handleOptsChange}
            onAddWidget={handleAddWidget}
            layoutReady={!prefsLoading && !templatesLoading}
            tablet={shellTablet}
            /* QA pass 3 follow-up (O7): the legacy doors' ?ensure=<type> opens that widget as the page */
            openOnLand={typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('ensure') : null}
            /* MOB-01 — the phone's door to the EXISTING layout system. Every one of
               these is the same callback the desktop menu uses; the sheet adds no
               persistence of its own. */
            layoutsMine={wsMyLayouts}
            layoutsPrebuilt={wsGlobalLayouts}
            layoutsActive={parsePref(prefs?.charts_active_template, null)}
            layoutsLoading={templatesLoading}
            layoutsSavedFlash={savedFlash}
            isAdmin={isAdmin}
            onApplyLayout={applyTemplate}
            onApplyUctDefault={applyUctDefault}
            onSaveLayout={handleSaveLayout}
            onSaveLayoutAs={handleSaveAsTemplate}
            onDeleteLayout={handleDeleteTemplate}
            /* COV-06 — the same restore handler the desktop Layout Dock uses. */
            onLayoutRestored={handleDockRestored}
            /* P14b — the phone's door into Multi-Chart grid mode. The SAME action
               the desktop "Open Layout ▾ → ▦ Multi Chart ▸" menu uses to enter the
               grid (`mc.enterGrid(id)`, MultiChartMenu.jsx's pickPreset) — a phone
               tap enters the default preset; the grid itself (and its own Exit
               button) is the `gridMode` branch just above this one. */
            onEnterMultiChart={() => mc.enterGrid()}
            /* P14b — the phone's door to the board's version history (TERM-051): the SAME
               open handler and panel the desktop Layouts menu uses. The panel's own CSS
               already lays it out as a bottom sheet at <=640px. */
            onOpenVersionHistory={openVersionHistory}
          />
        )}
        {historyOpen && (
          <VersionHistoryPanel
            onClose={closeVersionHistory}
            onRestored={handleVersionRestored}
            onUnavailable={closeVersionHistory}
          />
        )}
        {noticeHost}
        {!boardHidden && !awayLive && <AlertSpotlightCard setGroupSym={setGroupSym} />}
        {!boardHidden && !awayLive && inRouter && <LocationKeyReporter onKey={setLinkNavKey} />}
      </WorkspaceContext.Provider>
      </ContextChannelsProvider>
    )
  }

  // A popped-out widget is hidden from the board but KEPT in layout.widgets: its
  // slot frees up and the grid recompacts while it's away, and its stored
  // position is still there to dock back into.
  const visibleWidgets = layout.widgets.filter(w => !poppedWidgetIds.includes(w.id) && !floatingWidgetIds.includes(w.id))
  // How many of each widget type are on this board — the Add-widget menu marks them with the gold dot
  // ("current", UCT Signature gold mix, owner 11-15).
  const onBoardCount = visibleWidgets.reduce((m, w) => { m[w.type] = (m[w.type] || 0) + 1; return m }, {})

  agentWidgetsRef.current = visibleWidgets
  const poppedWidgets = layout.widgets.filter(w => poppedWidgetIds.includes(w.id))
  // Floating widgets stay in layout.widgets (geometry preserved for docking) but are
  // hidden from the grid and rendered in FloatingWidgetPanels over the canvas.
  const floatingWidgets = layout.widgets.filter(w => floatingWidgetIds.includes(w.id) && !poppedWidgetIds.includes(w.id))

  // ONE grid renderer, shared by the main board and every popped-out board. The
  // RGL configuration (viewport lock, 24 columns, computed row height) is
  // defined once here so a board on another monitor can't drift out of sync with
  // the workspace it came from.
  // `slot`: a layer board slot's grid (the flip, above `slotGridGate`): its cells always carry `data-slot-widget-*`, and
  // the UCT Agent's "this chart" press is read only while the slot is in front (`slot.isFront()`)
  const renderGrid = (widgets, h, rowHeightOverride, widthOverride, { hidden = false, slot = null } = {}) => {
    // A popped-out board passes an explicit width (measured against its OWN
    // window); the main board leaves it undefined and uses WidthProvider's
    // auto-measurement.
    const GridComp = widthOverride > 0 ? Responsive : ResponsiveGridLayout
    const widthProps = widthOverride > 0 ? { width: widthOverride } : {}
    // In MERGED mode the board is locked EXCEPT the seam drags. But a widget EDGE that
    // touches no other widget (a free edge — empty space or the grid boundary) is safe
    // to resize: it has no seam, so it can't clash with the seam feature (which only
    // ever moves a SHARED edge). So resize is allowed PER-EDGE — the free edges get
    // handles, the shared (seam) edge keeps the seam drag. `freeEdgesFor` marks which
    // of a widget's four edges are free; a handle renders only if EVERY edge it moves
    // is free. A fully-free widget (all four) is also draggable (isStandalone).
    const seamData = merged ? computeSeams(widgets, GRID_COLS, FIXED_ROWS) : null
    const freeEdgesFor = (w) => freeEdges(seamData, w)
    const isStandalone = (w) => merged && (() => { const f = freeEdgesFor(w); return f.n && f.e && f.s && f.w })()
    // Maximize (owner 2026-12-21): the main board in front only; a widget that left the board ends it.
    const maxOn = !!h.onPopOut && !hidden && maxWidgetId != null && widgets.some(w => w.id === maxWidgetId)
    return (
    <BoardChartsContext.Provider value={boardChartCount(widgets)}>
    <GridComp
      className={`layout${resizingId ? ' charts-resizing' : ''}${maxOn ? ' charts-has-max' : ''}`}
      {...widthProps}
      layouts={{
        lg: widgets.map(w => {
          const defaults = WIDGET_DEFAULTS[w.type] || {}
          return {
            i: w.id, x: w.x, y: w.y, w: w.w, h: w.h,
            minW: defaults.minW || 4, minH: defaults.minH || 3,
            // Per-item override: a fully-free widget stays draggable in merged mode
            // (by its own header row: see the note under WidgetHost below); everything else inherits the grid default.
            ...(isStandalone(w) ? { isDraggable: true } : {}),
          }
        }),
      }}
      breakpoints={BREAKPOINTS}
      cols={COLS}
      rowHeight={rowHeightOverride ?? rowHeight}
      maxRows={FIXED_ROWS}
      /* NOT bounded: a bounded drag caps a widget's top at (rows - its height), so a
         tall widget can't be dragged down UNDER another one on the height-locked board
         (it gets stuck). Unbounded lets the top go low; handleDragStop → repackAroundMoved
         then clamps it on-grid and auto-shrinks it to the rows left beneath the drop. */
      isBounded={false}
      onLayoutChange={h.onLayoutChange}
      onDragStart={h.onDragStart}
      onDragStop={h.onDragStop}
      draggableHandle=".charts-widget-drag-handle"
      /* The whole widget header is the drag handle now, so exempt every interactive
         control in it (color dot, +add, float/pop-out/close, tab chips) from starting
         a drag — a click on those must act, not move the widget. */
      draggableCancel="button, input, textarea, a, select, [role=tab], .charts-no-drag"
      isDraggable={!merged}
      /* RGL's own resize is OFF when we supply custom handles (main board) — see
         the "Custom resize" comment on startResize for why. Popped-out boards
         (no onStartResize) keep RGL's built-in resize. */
      isResizable={!merged && !h.onStartResize}
      /* Free placement (no vertical compaction): a widget stays exactly where the
         user drops or sizes it. Under the old "vertical" compaction, shrinking a
         widget from its top edge made it float back up to fill the space above —
         it wouldn't stay on the bottom half where the user put it. */
      compactType={null}
      /* DRAG-move: while dragging, NOTHING else moves (allowOverlap lets the dragged
         widget float freely over the others). The board rearranges exactly ONCE, on
         drop, in handleDragStop → repackAroundMoved: the dropped widget keeps its slot
         and every other widget re-tiles around it strictly inside the grid, so nothing
         can be shoved off the bottom. allowOverlap is gated on onDragStop so ONLY the
         main board (which has the repack) gets it; pop-out boards keep the default
         push. Resize yield is still our custom overlay; make-room-on-ADD is still
         handleAddWidget/planPlacement. */
      preventCollision={false}
      allowOverlap={!!h.onDragStop}
      margin={[gridGap, gridGap]}
      resizeHandles={['nw', 'ne', 'sw', 'se']}
      /* Position grid items with top/left, NOT transform: translate().
         RGL's default CSS-transform positioning composites each widget's
         chart <canvas> onto a GPU layer that, under fractional Windows
         display scaling, gets resampled at a non-integer device-pixel
         offset — blurring + desaturating the candles. top/left keeps the
         canvas on the root layer so it paints crisp (matches Setup Library). */
      useCSSTransforms={false}
    >
      {widgets.map(w => {
        // The widget header (drag bar + color-link dot + window controls) ALWAYS
        // sits at the TOP, regardless of what is placed above it. (The previous
        // "dock the header to the bottom when another widget sits directly above"
        // seam-blend behavior was reverted at owner request 2026-08-20.)
        return (
          <div
            key={w.id}
            // a kept (hidden) board carries neither: the board in front may hold a widget of the same id
            data-widget-id={hidden ? undefined : w.id}
            // UCT Agent's product guide finds a board's watchlist / chart by its type (agent/guide/targets.js)
            data-widget-type={hidden ? undefined : w.type}
            data-slot-widget-id={slot ? w.id : undefined}
            data-slot-widget-type={slot ? w.type : undefined}
            data-maximized={maxOn && w.id === maxWidgetId ? '' : undefined}
            // main board charts only (a popped-out board's renderGrid passes no onPopOut): the
            // UCT Agent's "this chart". Capture phase, so a chart that stops propagation still counts.
            onPointerDownCapture={(slot || !hidden) && w.type === 'chart' && h.onPopOut ? () => { if (!slot || slot.isFront()) selectedChartRef.current = { widgetId: w.id, layoutId: dockActiveIdRef.current } } : undefined}
          >
            <WidgetHost
              widget={w}
              headerAtBottom={false}
              merged={merged}
              integratedChartHeader
              uctFrame
              // Only the main board passes `h.onPopOut`/`h.onFloat` from
              // `mainGridHandlers` — a popped-out board's `renderGrid` call omits
              // both, so `isMainBoard` never mis-caps a secondary monitor's board.
              mounted={h.onPopOut ? mainBoardMountedIds.has(w.id) : true}
              onPanelReady={h.onPopOut ? (slot ? slot.onPanelReady : releaseMainBoardSlot) : undefined}
              // (2026-12-02) the same closures every time the grid is built: cellHandlersFor
              onRemove={cellHandlersFor(h, w.id).onRemove}
              onColorChange={cellHandlersFor(h, w.id).onColorChange}
              onOptsChange={cellHandlersFor(h, w.id).onOptsChange}
              onReplaceWidget={h.onReplaceWidget}
              onPopOut={h.onPopOut ? cellHandlersFor(h, w.id).onPopOut : undefined}
              onFloat={FLOAT_BUTTON_ON && h.onFloat ? cellHandlersFor(h, w.id).onFloat : undefined}
              onMaximize={h.onPopOut && !hidden && w.type === 'chart' ? maximizeFor(w.id) : undefined}
              maximized={maxOn && w.id === maxWidgetId}
            />
            {/* Merged mode: a FULLY-FREE widget (no shared edge) moves by its OWN header row, like an unmerged one:
                per-item isDraggable (above) re-enables the drag, and the row the widget wears on this board (a chart's
                integrated toolbar row, ChartIdentityRow; any other widget's UCT header, WidgetHeader) carries the
                RGL draggableHandle class with its controls exempt (draggableCancel). ⛔ (2026-12-22) NO overlay grip:
                the old `.mergedGrip` (absolute, top-centre, invisible until hover but hit-testable) sat ON the chart
                toolbar, so wherever the ticker name's width laid out the go-to-date box, its calendar caret, ▶ or a
                timeframe under the widget's centre, a member's click there started a widget drag instead (the
                chart-switch rig: 16 of 29 covered date boxes in one night). Board chrome holds no drag handle of
                its own (ChartsWorkspace.mergedGrip.test.jsx). */}
            {/* Custom resize handles. Unmerged: all 8. Merged: only the handles whose
                edges are FREE (not a seam) — so a widget can still be resized from an
                edge/corner that touches empty space or the grid boundary, while a shared
                edge keeps the seam drag. */}
            {h.onStartResize && (() => {
              const free = merged ? freeEdgesFor(w) : null
              return CUSTOM_RESIZE_HANDLES
                .filter(({ dir }) => !free || dir.split('').every(ch => free[ch]))
                .map(({ dir, style, cursor, corner }) => (
                  <div
                    key={dir}
                    onPointerDown={(e) => h.onStartResize(e, w, dir)}
                    data-guide={`widget.resize.${dir}`}
                    className={corner ? `${styles.rzHandle} ${styles.rzCorner} ${styles['rz_' + dir]}${merged ? ' ' + styles.rzNoMark : ''}` : styles.rzHandle}
                    style={{ ...style, cursor }}
                  />
                ))
            })()}
            {/* Gold placeholder highlight while THIS widget is being resized. */}
            {resizingId === w.id && <div className={styles.rzPlaceholder} />}
          </div>
        )
      })}
    </GridComp>
    </BoardChartsContext.Provider>
    )
  }

  // The board's notice shows only with the board, so a refusal behind another page goes to the
  // app-level toast. The workspace itself may unmount right after, taking the notice with it.
  const showPopupBlocked = () => {
    setPopoutNotice(POPUP_BLOCKED_MSG)
    if (boardHidden) announceDeskLaunchBlocked()
  }

  // The board in front and, keep-alive on, the kept one: each in its SLOT (a stable React key, ordered by slot so a
  // switch back moves no DOM node), under its visibility handle, in an <Activity>. Keep-alive off: the board alone.
  const renderMainBoards = () => {
    if (!keepAliveOn) return renderGrid(visibleWidgets, mainGridHandlers)
    const cur = currentBoardRef.current
    const keptGrid = (kb) => renderGrid(
      // a popped or floating widget exists once: never again on the kept board
      kb.layout.widgets.filter(w => !poppedWidgetIds.includes(w.id) && !floatingWidgetIds.includes(w.id)),
      HIDDEN_GRID_HANDLERS, undefined, undefined, { hidden: true },
    )
    if (layerMode) {
      // ⭐ LAYER: no <Activity>. The kept board is laid out under the one in front (`.boardSlotLayer`), inert; its slot's
      // views hold the groups' symbols and pause its SWR polls while its handle says hidden. A switch back changes
      // classes and attributes only.
      const recs = [{ rec: cur, front: true }]
      for (const kb of keptBoards) if (kb.slot !== cur.slot) recs.push({ rec: kb, front: false })
      recs.sort((a, z) => a.rec.slot - z.rec.slot)
      return recs.map(({ rec, front: isFront }) => {
        // (2026-11-30) a deferred slot brought to the front is revealed in this render
        if (isFront) deferredSlotsRef.current?.delete(rec.slot)
        const deferred = !isFront && !!deferredSlotsRef.current?.has(rec.slot)
        if (!rec.groupView) rec.groupView = createBoardGroupSymsView(groupSymsStore, rec.vis)
        if (!rec.tfView) rec.tfView = createBoardGroupSymsView(groupTfStore, rec.vis)
        if (!rec.gridSlot) {
          const { slot, vis } = rec
          const isSlotFront = () => currentBoardRef.current?.slot === slot && !boardHiddenNow(vis)
          rec.gridSlot = {
            isFront: isSlotFront,
            gate: slotGridGate(isSlotFront, mainGridHandlersRef),
            onPanelReady: (...a) => releaseMainBoardSlotRef.current?.(...a),
          }
        }
        if (!rec.swr) {
          // ⛔ (review of #2901, H2) NOT isPaused: SWR hands a key's mutate() and its error retry to the FIRST hook
          // mounted for it, which after a switch is often the kept board's; a paused hook drops them for the board in
          // front. isVisible gates only the hidden hook's own interval and focus revalidation.
          const vis = rec.vis
          rec.swrHooks = new Set()
          rec.swrFetchedAt = new Map()
          rec.swr = { isVisible: () => !boardHiddenNow(vis) && isAppVisible(), use: [slotSwrMiddleware(rec.swrHooks, rec.swrFetchedAt)] }
        }
        // ⭐ THE FLIP (Lane G): the slot's grid element is kept while nothing it reads changed (`sig`), in front and
        // hidden alike: a hide and a show re-render nothing under the slot (its attributes move on the DOM), and neither
        // does a later render of the workspace (the effects a switch sets off). Everything else the element holds is the
        // slot's for life (its gate, its panel release) or read through a ref when it fires.
        const slotLayout = isFront ? layout : rec.layout
        const slotWidgets = (slotLayout?.widgets || []).filter(w => !poppedWidgetIds.includes(w.id) && !floatingWidgetIds.includes(w.id))
        const sig = `${layoutIdentity(slotLayout)}|${poppedWidgetIds.join(',')}|${floatingWidgetIds.join(',')}|${merged ? 1 : 0}|${maxWidgetId ?? ''}|${rowHeight}|${gridGap}|${resizingId ?? ''}|${slotWidgets.map(w => (mainBoardMountedIds.has(w.id) ? 1 : 0)).join('')}`
        const reuse = !!rec.gridEl && rec.gridSig === sig
        if (!reuse) {
          rec.gridEl = renderGrid(slotWidgets, rec.gridSlot.gate, undefined, undefined, { hidden: !isFront, slot: rec.gridSlot })
          rec.gridSig = sig
        }
        const content = rec.gridEl
        return (
          <BoardVisibilityContext.Provider key={`board-slot-${rec.slot}`} value={rec.vis}>
            <Activity mode={deferred ? 'hidden' : 'visible'}>
              <BoardSlotWorkspace base={workspaceValue} view={rec.groupView} tfView={rec.tfView} vis={rec.vis}>
                <SWRConfig value={rec.swr}>
                  <div
                    {...boardLayerProps(!isFront, styles.boardSlotPinned)}
                    data-board-current={isFront ? '' : undefined}
                    data-board-slot={rec.slot}
                    data-board-deferred={deferred ? '' : undefined}
                  >
                    {/* A board kept alive behind the front one shares widget ids with it (a copied board): its
                        widgets must never dock into the Widget settings window. */}
                    <WidgetDockContext.Provider value={isFront ? widgetDock : null}>
                      <SlotBoard el={content} hidden={!isFront} />
                    </WidgetDockContext.Provider>
                  </div>
                </SWRConfig>
              </BoardSlotWorkspace>
            </Activity>
          </BoardVisibilityContext.Provider>
        )
      })
    }
    const boards = [{ slot: cur.slot, vis: cur.vis, front: true }]
    for (const kb of keptBoards) if (kb.slot !== cur.slot) boards.push({ slot: kb.slot, vis: kb.vis, front: false, kb })
    boards.sort((a, z) => a.slot - z.slot)
    return boards.map((bd) => (
      <BoardVisibilityContext.Provider key={`board-slot-${bd.slot}`} value={bd.vis}>
        <Activity mode={bd.front ? 'visible' : 'hidden'}>
          <div className={styles.boardSlot} data-board-current={bd.front ? '' : undefined}>
            {/* ONE wrapper whether front or kept (only its value changes): swapping the element type here would
                remount the board on every switch and undo the keep-alive. A kept board never docks. */}
            <WidgetDockContext.Provider value={bd.front ? widgetDock : null}>
              {bd.front ? renderGrid(visibleWidgets, mainGridHandlers) : keptGrid(bd.kb)}
            </WidgetDockContext.Provider>
          </div>
        </Activity>
      </BoardVisibilityContext.Provider>
    ))
  }

  const mainGridHandlers = mainGridHandlersRef.current = {
    onLayoutChange: handleLayoutChange,
    onDragStart: handleDragStart,
    onDragStop: handleDragStop,
    onStartResize: startResize,
    onRemove: handleRemoveWidget,
    onColorChange: handleColorChange,
    onOptsChange: handleOptsChange,
    onReplaceWidget: handleReplaceWidget,
    onPopOut: handlePopOutWidget,
    onFloat: handleFloatWidget,
  }

  // ⭐ Hidden, everything that belongs to the MAIN window is left out, and the pop-outs below stay
  // where they are: the two conditional blocks keep the pop-outs at the same place in the tree, so
  // React never remounts them and never closes a window. The main-window widgets unmount, which is
  // what stops their charts, streams and key listeners while another page is showing.
  return (
    <ContextChannelsProvider>
    <WorkspaceContext.Provider value={workspaceValue}>
    <WidgetLookContext.Provider value={widgetLook}>
    <WidgetDockContext.Provider value={widgetDock}>
      {/* the page title names the linked symbol: "Charts · QQQ" (renders nothing) */}
      <ChartsTitleSync store={groupSymsStore} active={!boardHidden} tf={placeTf} />
      <ChartsReportContext active={!boardHidden} board={layoutTitle} />
      <div ref={noteBoardNode} className={styles.workspace} data-charts-theme={chartsTheme} {...densityDom} style={boardHidden ? BOARD_HIDDEN_STYLE : undefined}>
        {!boardHidden && (<>
        {/* Workspace-level capture-hotkey hint (fixed: it answers a keypress
            that has no widget anchor). Below the popup band (8500+). */}
        <JournalToast msg={jwHotkeyMsg} style={{ position: 'fixed', top: 58, right: 16, zIndex: 8400 }} />
        <JournalToast msg={createIndicatorMsg} style={{ position: 'fixed', top: 58, right: 16, zIndex: 8400 }} />
        {/* TERM-001: a refused add, or a board already over the bound, is stated in words.
            Nothing is removed from an over-bound board; it simply cannot grow. */}
        {/* ⭐ A1.3b — a member's layout open, undoable under the Agent's rules. When the
            switch discarded unsaved board state, it says so and offers NO Undo. */}
        {/* Owner 11-16: "We don't need anything saying you switched" — the banner is off
            (LAYOUT_SWITCH_BANNER). Going back = click the previous tab, or ask the UCT Agent. */}
        {LAYOUT_SWITCH_BANNER && layoutUndo && layoutUndo.shown && layoutUndo.plan.to && (
          <div className={styles.boardBoundStatus} role="status" data-testid="layout-undo-toast">
            <span>
              {layoutUndo.note || (layoutUndo.plan.discarded
                ? `Switched to “${layoutUndo.plan.to.name || 'layout'}” — the previous board's unsaved changes weren't kept.`
                : `Switched to “${layoutUndo.plan.to.name || 'layout'}”.`)}
            </span>
            {!layoutUndo.note && !layoutUndo.plan.discarded && layoutUndo.plan.from && (
              <button type="button" data-guide="workspace.layoutUndo" onClick={undoLayoutOpen}>Undo</button>
            )}
            <button type="button" aria-label="Dismiss" onClick={() => setLayoutUndo(null)}>×</button>
          </div>
        )}
        {(boardRefusal || boardOverBound) && (
          <div className={styles.boardBoundStatus} role="status" data-testid="board-bound-status">
            <span>{boardRefusal || boardOverBound}</span>
            {boardRefusal && (
              <button type="button" onClick={() => setBoardRefusal(null)}>Dismiss</button>
            )}
          </div>
        )}
        {/* Top-bar menu rows (owner 11-14): the widgets' menu look — a gold glyph, the label,
            and on the right a ✓ for an active mode or a › for a submenu. */}
        {/* ⭐ (2026-11-29, the toolbar jump) `data-layouts-pending`: until the layout list is known, the tabs and the left
            cluster after them are laid out but not shown (CSS), so the tabs' arrival can never move a visible button. The
            boot asks the list early (lib/bootChartLayouts.js), so a member normally never sees this state. */}
        <header className={styles.workspaceHeader} data-layouts-pending={layoutsPending ? '' : undefined} data-grid={gridMode ? '' : undefined}>
          {/* Top-bar option E (owner 12-21): the open MODE is the bar's title; its menu switches Workspace / Multi Chart.
              It replaces the dock's permanent "Multi chart" tab, and in Multi Chart the layout tabs step aside (CSS). */}
          <ModeMenu gridMode={gridMode} onWorkspace={mc.exitGrid} onMultiChart={openGridTab} onOpenMenu={closeToolbarMenus} />
          <span className={styles.tbSep} aria-hidden="true" />
          {gridMode && (
            <GridTabs mc={mc} myLayouts={myLayouts} globalLayouts={globalLayouts} saveLayout={saveLayout} deleteLayout={deleteLayout}
              activeId={activeGridId} setActiveId={setActiveGridId} onBeforeMenu={closeToolbarMenus} />
          )}
          {/* PINNED LAYOUT TABS (owner 11-16): the Layout Dock moved up here from its rail under the
              board — same tabs, ＋, ⋯ overflow, right-click menu and library. */}
          <LayoutDock
            entries={dockEntries}
            activeId={dockActiveId}
            loading={templatesLoading}
            memberId={user?.id ?? null}
            merged={merged}
            isAdmin={isAdmin}
            dirty={saveState === 'dirty' || saveState === 'failed'}
            onOpen={memberDockOpen}
            onCreate={handleDockCreate}
            onSave={handleSaveLayout}
            onDuplicate={handleDockDuplicate}
            onDelete={handleDockDelete}
            onRename={handleDockRename}
            onRestored={handleDockRestored}
            agentRef={agentDockRef}
            controlRef={dockCtlRef}
            gridTab={null}
          />
          {/* LAYOUTS — the open layout's NAME is the button (owner 11-15, UCT Signature): it says
              where you are and opens new / open / save / Multi Chart / pop out. Shown in BOTH modes;
              grid mode surfaces only the layout-relevant actions (Open + Multi Chart). */}
          {!gridMode && <div className={styles.toolbarBtnGroup} style={{ position: 'relative' }}>
            <button
              type="button"
              className={gridMode ? styles.tbName : styles.tbTabList}
              data-guide="workspace.layoutsMenuBtn"
              data-grid={gridMode ? '' : undefined}
              aria-haspopup="menu"
              aria-expanded={layoutsMenuOpen}
              aria-label={`Layouts — ${layoutTitle}`}
              title="Layouts: switch, save, Multi Chart, pop out"
              onClick={() => { const n = !layoutsMenuOpen; closeToolbarMenus(); setLayoutsMenuOpen(n) }}
            >{/* Owner 11-16 (top-bar option A): a small ▾ after the browser-style tabs, like a browser's
                 tab list — the open layout's name lives ONLY on its tab. Multi Chart keeps its name here. */}{gridMode && <span className={styles.tbNameText}>{layoutTitle}</span>}<UIcon name="chevronDown" size={15} gold={false} /></button>
            {layoutsMenuOpen && (
              <div className={`${styles.addMenu} ${styles.tbMenu}`} style={{ minWidth: 240 }} data-guide="workspace.layoutsMenu" onMouseLeave={() => { setLayoutsMenuOpen(false); setLayoutsSub(null); setConfirmDeleteId(null) }}>
                {layoutsSub === 'open' ? (<>
                  <button type="button" className={`${styles.addMenuItem} ${styles.tbBack}`} onClick={() => setLayoutsSub(null)}><UIcon name="chevronLeft" size={12} gold={false} aria-hidden="true" /><span>Back</span></button>
                  <div className={styles.menuDivider} />
                  {(UCT_DEFAULT_OFFERED || wsGlobalLayouts.length > 0) && <div className={styles.menuSection}>Prebuilt</div>}
                  {UCT_DEFAULT_OFFERED && (
                  <div className={styles.menuRow}>
                    <button type="button" className={styles.addMenuItem} style={{ flex: 1 }} onClick={() => { rememberLayoutOpen({ id: UCT_DEFAULT_ID, name: 'UCT Default' }); applyUctDefault(); closeToolbarMenus() }}><span className={styles.tbLbl}>UCT Default</span>{dockActiveId === UCT_DEFAULT_ID && <span className={styles.tbCheck} aria-label="open now"><UIcon name="check" size={13} gold={false} /></span>}</button>
                  </div>
                  )}
                  {wsGlobalLayouts.map(t => (
                    <div key={`g${t.id}`} className={styles.menuRow}>
                      <button type="button" className={styles.addMenuItem} style={{ flex: 1 }} onClick={() => { rememberLayoutOpen(t); applyTemplate(t); if (gridMode) mc.exitGrid(); closeToolbarMenus() }}><span className={styles.tbLbl}>{t.name}</span>{t.id === dockActiveId && <span className={styles.tbCheck} aria-label="open now"><UIcon name="check" size={13} gold={false} /></span>}</button>
                      {isAdmin && (confirmDeleteId === t.id ? (
                        <DeleteConfirm onYes={() => { handleDeleteTemplate(t.id); setConfirmDeleteId(null) }} onCancel={() => setConfirmDeleteId(null)} />
                      ) : (
                        <button type="button" className={styles.menuDel} title="Delete prebuilt template" onClick={() => setConfirmDeleteId(t.id)}>✕</button>
                      ))}
                    </div>
                  ))}
                  {wsMyLayouts.length > 0 && <div className={styles.menuSection}>My layouts</div>}
                  {wsMyLayouts.map(t => (
                    <div key={`m${t.id}`} className={styles.menuRow}>
                      <button type="button" className={styles.addMenuItem} style={{ flex: 1 }} onClick={() => { rememberLayoutOpen(t); applyTemplate(t); if (gridMode) mc.exitGrid(); closeToolbarMenus() }}><span className={styles.tbLbl}>{t.name}</span>{t.id === dockActiveId && <span className={styles.tbCheck} aria-label="open now"><UIcon name="check" size={13} gold={false} /></span>}</button>
                      {confirmDeleteId === t.id ? (
                        <DeleteConfirm onYes={() => { handleDeleteTemplate(t.id); setConfirmDeleteId(null) }} onCancel={() => setConfirmDeleteId(null)} />
                      ) : (
                        <button type="button" className={styles.menuDel} title="Delete" onClick={() => setConfirmDeleteId(t.id)}>✕</button>
                      )}
                    </div>
                  ))}
                </>) : layoutsSub === 'save' ? (<>
                  <button type="button" className={`${styles.addMenuItem} ${styles.tbBack}`} onClick={() => setLayoutsSub(null)}><UIcon name="chevronLeft" size={12} gold={false} aria-hidden="true" /><span>Back</span></button>
                  <div className={styles.menuDivider} />
                  <button type="button" className={styles.addMenuItem} data-guide="workspace.saveCurrent" onClick={() => { handleSaveLayout(); closeToolbarMenus() }}><TbItem icon="save" label="Save current arrangement" /></button>
                  <div className={styles.menuDivider} />
                  <div className={styles.menuForm}>
                    <div className={styles.menuSection} style={{ padding: 0 }}>Save as template</div>
                    <Input aria-label="Template name"
                      className={styles.menuInput}
                      placeholder="Template name"
                      value={saveAsName}
                      maxLength={60}
                      onChange={e => { setSaveAsName(e.target.value); setSaveErr('') }}
                      onKeyDown={e => { if (e.key === 'Enter') handleSaveAsTemplate() }}
                    />
                    {isAdmin && (
                      <label className={styles.menuCheck}>
                        <Checkbox checked={saveAsScope === 'global'} onChange={e => setSaveAsScope(e.target.checked ? 'global' : 'user')} />
                        Prebuilt (available to all users)
                      </label>
                    )}
                    <button type="button" className={styles.toolbarBtn} data-guide="workspace.saveTemplate" style={{ alignSelf: 'flex-start' }} onClick={handleSaveAsTemplate}>Save template</button>
                    {saveErr && <div className={styles.menuErr}>{saveErr}</div>}
                  </div>
                </>) : (<>
                  {!gridMode && <button type="button" className={styles.addMenuItem} data-guide="workspace.newLayout" onClick={() => { handleNewLayout(); closeToolbarMenus() }}><TbItem icon="plus" label="New layout" /></button>}
                  <button type="button" className={styles.addMenuItem} data-guide="workspace.openLayout" onClick={() => setLayoutsSub('open')}><TbItem icon="board" label="Open layout" sub /></button>
                  {/* The layout library (owner 11-16: its button left with the bottom rail). Opens the
                      Layout Dock's own library popover, under the tabs. */}
                  <button type="button" className={styles.addMenuItem} data-guide="workspace.layoutLibrary" onClick={() => { closeToolbarMenus(); dockCtlRef.current?.openLibrary() }}><TbItem icon="library" label="Manage layouts…" hint="Show, hide and delete tabs" /></button>
                  {!gridMode && <button type="button" className={styles.addMenuItem} data-guide="workspace.saveLayout" onClick={() => setLayoutsSub('save')}><TbItem icon="save" label={savedFlash ? 'Saved' : 'Save layout'} on={savedFlash} sub={!savedFlash} /></button>}
                  {!gridMode && <VersionHistoryMenuItem className={styles.addMenuItem} glyphClass={styles.tbGlyph} labelClass={styles.tbLbl} onOpen={openVersionHistory} />}
                  {!gridMode && (
                    <button type="button" className={styles.addMenuItem} data-guide="workspace.popOutLayout" disabled={!visibleWidgets.length} onClick={() => { handlePopOutLayout(); closeToolbarMenus() }}><TbItem icon="popOut" label="Pop out layout" /></button>
                  )}
                </>)}
              </div>
            )}
          </div>}
          {/* Owner 11-16: Add widget + Tools sit on the LEFT, right after the tabs' ▾. */}
          <span className={styles.tbSep} aria-hidden="true" />
          {/* WIDGETS — add a widget (opens the widget-type menu) or merge the board. */}
          {!gridMode && (
          <div className={styles.toolbarBtnGroup} style={{ position: 'relative' }}>
            <button
              type="button"
              className={styles.tbPrim}
              data-guide="workspace.widgets"
              aria-haspopup="menu"
              aria-expanded={widgetsMenuOpen}
              onClick={() => { markRum(RUM_MENU); const n = !widgetsMenuOpen; closeToolbarMenus(); setWHover(null); setWidgetsMenuOpen(n) }}
            ><UIcon name="plus" size={13} gold />Add widget</button>
            {widgetsMenuOpen && (
              <div className={`${styles.addMenu} ${styles.wAddMenu} ${styles.tbMenu}`} data-guide="workspace.widgetsMenu" onMouseLeave={() => { setWidgetsMenuOpen(false); setWidgetsSub(null) }}>
                {/* Grouped, iconified quick-add — a compact anchored menu (no modal), one
                    click to drop a widget onto the board via smart placement. */}
                {/* TERM-001: a full board says why in words and offers nothing to add. */}
                {!boardHasRoom && (
                  <div className={styles.boardBoundNote} role="note" data-testid="board-bound-note">
                    {boardOverBound || boardRefusalSentence(boardCount + 1)}
                  </div>
                )}
                <div className={styles.wPickScroll}>
                {WIDGET_MENU_GROUPS.map(group => {
                  const items = group.items
                  if (!items.length) return null
                  return (
                  <div key={group.key} className={styles.wAddGroup}>
                    <div className={styles.addMenuGroupLabel}>{group.label}</div>
                    <div className={styles.wAddGrid}>
                      {items.map(t => {
                        const meta = catalogMeta(t)
                        return (
                          <button
                            key={t}
                            type="button"
                            className={styles.wAddChip}
                            data-guide={`workspace.widgets.${t}`}
                            disabled={!boardHasRoom}
                            title={meta.blurb || WIDGET_LABELS[t]}
                            onMouseEnter={() => setWHover(t)}
                            onFocus={() => setWHover(t)}
                            onClick={() => { handleAddWidget(t); setWidgetsMenuOpen(false) }}
                          >
                            <UIcon name={meta.icon} size={15} gold={false} />
                            <span className={styles.wAddChipLbl}>{WIDGET_LABELS[t]}</span>
                            {onBoardCount[t] > 0 && (
                              <span className={styles.wOnBoard} title={onBoardCount[t] > 1 ? `${onBoardCount[t]} on this board` : 'On this board'}>
                                {onBoardCount[t] > 1 && <span className={styles.wOnBoardN}>{onBoardCount[t]}</span>}
                                <span className={styles.wOnBoardDot} aria-hidden="true" />
                                <span className="sr-only">{onBoardCount[t] > 1 ? `${onBoardCount[t]} on this board` : 'on this board'}</span>
                              </span>
                            )}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                  )
                })}
                </div>
                <div className={styles.wPickDesc} aria-live="polite">
                  {wHover ? <><b>{WIDGET_LABELS[wHover] || wHover}</b><br />{catalogMeta(wHover).blurb || ''}</>
                    : boardHasRoom ? 'Hover a widget to see what it shows.' : 'Close a widget, or open another tab, to add one.'}
                </div>
              </div>
            )}
          </div>
          )}

          {/* WIDGET SETTINGS — its own window, always here (a board with no chart still finds it). */}
          {!gridMode && (
          <div className={styles.toolbarBtnGroup}>
            <button type="button" className={styles.tbSoft} data-testid="open-widget-settings" data-guide="workspace.widgetSettings"
              aria-haspopup="dialog" aria-expanded={!!wsPage}
              onClick={() => { closeToolbarMenus(); if (wsPage) setWsPage(null); else openWidgetSettings('looks') }}
            ><UIcon name="sliders" size={13} gold={false} />Widget settings</button>
          </div>
          )}
          {/* TOOLS — chart-analysis utilities. Custom-Period Sort ranks the whole US
              market by % change over a time period you highlight on the chart. */}
          {!gridMode && (
          <div className={styles.toolbarBtnGroup} style={{ position: 'relative' }}>
            <button
              type="button"
              className={`${styles.tbSoft}${(periodSortMode || compareOpen || replayCutoff) ? ' ' + styles.tbModeOn : ''}`}
              data-guide="workspace.tools"
              aria-haspopup="menu"
              aria-expanded={toolsMenuOpen}
              onClick={() => { const n = !toolsMenuOpen; closeToolbarMenus(); setToolsMenuOpen(n) }}
            >Tools<UIcon name="chevronDown" size={12} gold={false} /></button>
            {toolsMenuOpen && (
              <div className={`${styles.addMenu} ${styles.tbMenu}`} style={{ minWidth: 220 }} data-guide="workspace.toolsMenu" onMouseLeave={() => setToolsMenuOpen(false)}>
                <button
                  type="button"
                  className={styles.addMenuItem}
                  aria-pressed={periodSortMode}
                  aria-label="Custom-Period Sort"
                  data-guide="workspace.tools.periodSort"
                  onClick={() => { setPeriodSortSel(null); setPeriodSortMode(true); closeToolbarMenus() }}
                ><TbItem icon="sliders" label="Custom-Period Sort" on={periodSortMode} /></button>
                <button
                  type="button"
                  className={styles.addMenuItem}
                  aria-pressed={compareOpen}
                  aria-label="Compare Symbols"
                  data-guide="workspace.tools.compare"
                  onClick={() => { openCompare(); closeToolbarMenus() }}
                ><TbItem icon="graph" label="Compare Symbols" on={compareOpen} /></button>
                <button
                  type="button"
                  className={styles.addMenuItem}
                  aria-pressed={!!replayCutoff}
                  aria-label="Replay Mode"
                  data-guide="workspace.tools.replay"
                  onClick={() => { openReplay(); closeToolbarMenus() }}
                ><TbItem icon="play" label="Replay Mode" on={!!replayCutoff} /></button>
                {/* Top-bar option E (owner 12-21): Create indicator left the bar for the Tools menu. */}
                <CreateIndicatorTopBarButton className={styles.addMenuItem} glyphClass={styles.tbGlyph} labelClass={styles.tbLbl} onOpen={openCreateIndicatorFromTopBar} />
              </div>
            )}
          </div>
          )}

          {/* CREATE INDICATOR: the page's one visible door to the builder (`createIndicatorEntry.js`).
              A direct child of the header and never inside a `toolbarBtnGroup`: it opens no menu. */}

          {gridMode && (
            <div className={styles.toolbarBtnGroup} style={{ position: 'relative' }}>
              <button
                ref={gridSizeBtnRef}
                type="button"
                className={styles.tbSoft}
                data-guide="workspace.gridSize"
                aria-haspopup="dialog"
                aria-expanded={mcMenuOpen}
                aria-label={`Grid size: ${gridSizeLabel}`}
                title="Grid size and Groups mode"
                onClick={() => { const n = !mcMenuOpen; closeToolbarMenus(); setMcMenuOpen(n) }}
              ><GridGlyph size={14} />{gridSizeLabel}<UIcon name="chevronDown" size={13} gold={false} /></button>
              {mcMenuOpen && <MultiChartMenu mc={mc} onClose={closeGridSizeMenu} anchorRef={gridSizeBtnRef} alignRight features={{ groups: false }} /* Peer fill lives on the bar (owner 12-21) */ />}
            </div>
          )}
          {gridMode && (
            <button
              type="button"
              className={`${styles.tbSoft}${mc.state.groupsMode ? ' ' + styles.tbModeOn : ''}`}
              data-guide="workspace.groupsMode"
              aria-pressed={!!mc.state.groupsMode}
              title="Peer fill: type a ticker on any chart and the other charts fill with its peers"
              onClick={() => { closeToolbarMenus(); mc.setGroupsMode(!mc.state.groupsMode) }}
            ><UIcon name="link" size={13} gold={false} />Peer fill</button>
          )}
          {/* Owner 2026-12-23: Sync sits right after Peer fill; the Scan group (portal below) follows. */}
          {gridMode && (
            <div className={styles.toolbarBtnGroup} style={{ position: 'relative' }}>
              <button
                type="button"
                className={styles.tbSoft}
                data-guide="workspace.gridSync"
                aria-haspopup="menu"
                aria-expanded={syncMenuOpen}
                title="Sync: change one chart, change all"
                onClick={() => { const n = !syncMenuOpen; closeToolbarMenus(); setSyncMenuOpen(n) }}
              >Sync{(mc.state.syncCrosshair || mc.state.syncTimeRange || mc.state.syncInterval) && <span className={styles.tbCount} aria-label="settings on">{(mc.state.syncCrosshair ? 1 : 0) + (mc.state.syncTimeRange ? 1 : 0) + (mc.state.syncInterval ? 1 : 0)}</span>}<UIcon name="chevronDown" size={12} gold={false} /></button>
              {syncMenuOpen && (
                <div className={`${styles.addMenu} ${styles.tbMenu}`} style={{ minWidth: 260 }} data-guide="workspace.gridSyncMenu" onMouseLeave={() => setSyncMenuOpen(false)}>
                  <div className={styles.menuSection}>Change one chart, change all</div>
                  <button type="button" className={styles.addMenuItem} aria-pressed={!!mc.state.syncInterval} aria-label="Sync timeframe"
                    onClick={() => mc.setSyncInterval(!mc.state.syncInterval)}
                  ><TbItem icon="clock" label="Timeframe" hint="Switch one chart to 5m, every chart goes to 5m" on={!!mc.state.syncInterval} /></button>
                  <button type="button" className={styles.addMenuItem} aria-pressed={!!mc.state.syncCrosshair} aria-label="Sync crosshair"
                    onClick={() => mc.setSyncCrosshair(!mc.state.syncCrosshair)}
                  ><TbItem icon="compass" label="Crosshair" hint="Hover a bar, see the same time on every chart" on={!!mc.state.syncCrosshair} /></button>
                  <button type="button" className={styles.addMenuItem} aria-pressed={!!mc.state.syncTimeRange} aria-label="Sync date range"
                    onClick={() => mc.setSyncTimeRange(!mc.state.syncTimeRange)}
                  ><TbItem icon="calendar" label="Date range" hint="Scroll or zoom every chart together" on={!!mc.state.syncTimeRange} /></button>
                  {/* Owner 2026-12-23: ON = change a setting on one chart, every chart changes; OFF = each chart keeps its own. */}
                  <button type="button" className={styles.addMenuItem} aria-pressed={mc.state.syncSettings !== false} aria-label="Sync chart settings"
                    onClick={() => mc.setSyncSettings(mc.state.syncSettings === false)}
                  ><TbItem icon="sliders" label="Chart settings" hint={mc.state.syncSettings === false ? 'Each chart keeps its own. Turn on: the chart you are on sets the look for all' : 'Change a setting on one chart, every chart changes'} on={mc.state.syncSettings !== false} /></button>
                </div>
              )}
            </div>
          )}
          {/* Peer group option 1 (owner 2026-12-21): the grid puts the loaded group's chip here (a portal). */}
          {/* (12-23) always mounted: the kept grid portals its group chip here in either mode; shown in Multi Chart only */}
          <span ref={setGroupSlot} className={styles.groupSlot} hidden={!gridMode} data-guide="workspace.gridGroupSlot" />
          {/* ⭐ (2026-11-29, the toolbar jump: rig 46308953737 saw Add widget / Tools move +40 px and back on a save) the save
              state's words sit IN the free space, out of the flow (`.tbStateSeat`, absolute): showing or hiding them never
              moves a button. Owner 11-16's rule kept: words only while saving or after a failed save. */}
          {/* (2026-11-29, rig 46316744763) the seat EXISTS only while it holds words: an empty seat's box tracked the spacer's
              left edge and was the one thing that moved (336 px) when the hidden tabs arrived */}
          {/* (review of #3309, R2) a FAILED save is never hidden: its retry gets a floor in the row (one shift on failure) */}
          <span className={styles.tbSpacer} data-save-failed={saveState === 'failed' ? '' : undefined}>
            {saveState && saveState !== 'saved' && saveState !== 'auto' && (
            <span className={styles.tbStateSeat}>
            {/* SAVE STATE (owner 11-16): after the tabs; at rest the open tab's own dot says it (option 2). Words only while saving or after a
                failed save, so the row never shifts at rest; the dot's tooltip says the rest. */}
            {(
              <span
                className={`${styles.tbState}${saveState === 'dirty' ? ' ' + styles.tbStateDirty : ''}${saveState === 'failed' ? ' ' + styles.tbStateFailed : ''}`}
                data-testid="layout-save-state"
                data-state={saveState}
                title={SAVE_STATE_TIPS[saveState]}
              >
                <span className={styles.tbStateDot} aria-hidden="true" />
                {saveState === 'saving' ? 'Saving…'
                  : saveState === 'failed' ? <button type="button" className={styles.tbStateSave} onClick={runNamedSave}>Couldn’t save — retry</button>
                  : (saveState === 'dirty' && canSaveActive) ? <button type="button" className={styles.tbStateSave} onClick={() => handleSaveLayout()}>Save</button>
                  : <span className="sr-only">{SAVE_STATE_TIPS[saveState]}</span>}
              </span>
            )}
            </span>
            )}
          </span>
          {/* Screenshot workspace (owner 11-16): captures ONLY <main> (bodyRef) — never the site rail,
              or this top row (with its layout tabs). Capture code is loaded on the click (workspaceShot.js). */}
          <WorkspaceShotButton getBoard={() => bodyRef.current} layoutName={layoutTitle} excludeClasses={SHOT_EXCLUDE_CLASSES} onBeforeCapture={closeToolbarMenus} />
          {/* Merge Widgets is a mode you switch, so it is a toggle here, not a buried menu row
              (owner 11-15). Owner 2026-12-21: ONE setting for both modes — Multi Chart's charts are merged or separate
              cards exactly as the workspace's widgets are, and this toggle is on the bar in both. */}
          {(
            <button
              type="button"
              className={styles.tbIcon}
              aria-pressed={merged}
              aria-label={merged ? 'Unmerge Widgets' : 'Merge Widgets'}
              data-guide="workspace.merge"
              title={merged
                ? 'Unmerge widgets: unlock the board and restore widget borders'
                : 'Merge widgets: lock the board in place, remove all borders, and blend every widget together'}
              onClick={toggleMerged}
            ><UIcon name="columns" size={16} gold={false} /></button>
          )}
          {/* Alerts v2 (build flag): the bell beside the camera and Merge, its inbox, and the Test alert button. */}
          <WorkspaceBell className={styles.tbIcon} />
          {agentAllowed && (
            <button
              type="button"
              className={`${styles.tbSoft}${agentOpen ? ' ' + styles.tbModeOn : ''}`}
              aria-pressed={agentOpen}
              data-testid="agent-launch"
              onClick={() => setAgentOpen(!agentOpen)}
            ><UIcon name="sparkle" size={13} gold={false} className={styles.tbSpark} />UCT Agent</button>
          )}
        </header>
        {/* UCT Agent: <main> sits in one column so the Agent can sit at the FAR RIGHT of
            the whole workspace; the ResizeObserver on .workspaceBody re-tiles the grid into
            the narrower column on its own. (The Layout Dock moved into the top row 11-16.) */}
        <div className={styles.workspaceRow}>
        <div className={styles.workspaceMainCol}>
        <main className={`${styles.workspaceBody} ${gridMode ? (merged ? styles.workspaceBodyGrid : '') : (merged ? styles.workspaceBodyMerged : '')}`} ref={bodyRef}>
        <AxisFitContext.Provider value>
          {modeKeep ? (
            <>
              {modesSeen.ws && (
                <div className={`${styles.modePaneWs}${gridMode ? ' ' + styles.modePaneHidden : ''}`} inert={gridMode} aria-hidden={gridMode || undefined} data-mode-pane="workspace">
                  {renderMainBoards()}
                </div>
              )}
              {modesSeen.grid && (
                <BoardVisibilityContext.Provider value={gridModeVis}>
                  <div className={`${styles.modePaneGrid}${gridMode ? '' : ' ' + styles.modePaneHidden}`} inert={!gridMode} aria-hidden={!gridMode || undefined} data-mode-pane="grid">
                    <MultiChartGrid mc={mc} writeMainChart={writeMainChartSettings} mainChartSource={mainChartSource} mainChartId={mainChartId} groupSlot={groupSlot} merged={merged} gap={gridGap} />
                  </div>
                </BoardVisibilityContext.Provider>
              )}
            </>
          ) : gridMode ? (
            <MultiChartGrid mc={mc} writeMainChart={writeMainChartSettings} mainChartSource={mainChartSource} mainChartId={mainChartId} groupSlot={groupSlot} merged={merged} gap={gridGap} />
          ) : renderMainBoards()}
          {/* Owner 11-16: a blank workspace (new members start here) says what to do. */}
          {!gridMode && layout.widgets.length === 0 && !pendingAdd && (
            <div className={styles.emptyBoard} data-testid="empty-board">
              <div className={styles.emptyBoardTitle}>This workspace is empty</div>
              <button
                type="button"
                className={styles.emptyBoardBtn}
                onClick={() => { closeToolbarMenus(); setWHover(null); setWidgetsMenuOpen(true) }}
              ><UIcon name="plus" size={14} gold />Add widget</button>
              <div className={styles.emptyBoardHint}>Start with a chart, a watchlist or a scanner.</div>
            </div>
          )}
          {/* Smart-placement ghost: preview where a newly added widget will land
              (and which existing widgets shrink) before committing. */}
          {!gridMode && pendingAdd && (
            <GhostPreview
              bodyRef={bodyRef}
              widgets={visibleWidgets}
              plan={pendingAdd}
              rowHeight={rowHeight}
              gap={gridGap}
              cols={GRID_COLS}
              light={prefs?.theme === 'light'}
              label={HEADER_LABELS[pendingAdd.type] || 'Widget'}
              onConfirm={commitPendingAdd}
              onCancel={cancelPendingAdd}
              onNudge={handleNudge}
              arrows={{
                up: !!nudgePlan(layoutRef.current?.widgets || [], pendingAdd, 'up', COLS.lg, FIXED_ROWS),
                down: !!nudgePlan(layoutRef.current?.widgets || [], pendingAdd, 'down', COLS.lg, FIXED_ROWS),
                left: !!nudgePlan(layoutRef.current?.widgets || [], pendingAdd, 'left', COLS.lg, FIXED_ROWS),
                right: !!nudgePlan(layoutRef.current?.widgets || [], pendingAdd, 'right', COLS.lg, FIXED_ROWS),
              }}
            />
          )}
          {/* Merged mode: draggable seams between adjacent widgets (TC2000-style
              split-pane resize). RGL's own drag/resize is off while merged, so
              these bars are the only way to resize — grow one widget, shrink its
              neighbor, board stays gapless. */}
          {merged && !gridMode && gridWidth > 0 && (
            <MergedSeamOverlay
              widgets={visibleWidgets}
              cols={GRID_COLS}
              rows={FIXED_ROWS}
              colWidth={gridWidth / GRID_COLS}
              rowHeight={rowHeight}
              minWFor={minWFor}
              minHFor={minHFor}
              onResize={handleSeamResize}
            />
          )}
        </AxisFitContext.Provider>
        </main>
        </div>
        {agentAllowed && (
          <AgentDock open={agentOpen}>
            <Suspense fallback={null}>
              <AgentPanel host={agentHost} gridMode={gridMode} request={agentRequest} onClose={() => setAgentOpen(false)} />
            </Suspense>
          </AgentDock>
        )}
        {agentAllowed && agentOpen && inRouter && <AgentNavBridge navRef={agentNavRef} />}
        {!boardHidden && !awayLive && <AlertSpotlightCard setGroupSym={setGroupSym} />}
        {!boardHidden && !awayLive && inRouter && <LocationKeyReporter onKey={setLinkNavKey} />}
        </div>
        </>)}

        {/* Pop-outs live OUTSIDE <main> but INSIDE the provider: each renders
            through a portal into its own OS window, while its state, hooks and
            data subscriptions stay in this tab. That's what lets every monitor
            share this tab's single live-price/bars stream pool. */}
        {poppedWidgets.map(w => (
          <PopoutWindow
            key={w.id}
            title={`UCT — ${WIDGET_LABELS[w.type] || w.type}`}
            windowName={widgetWindowName(w.id)}
            width={900}
            height={700}
            onClose={() => handleDockWidget(w.id)}
            onBlocked={() => { handleDockWidget(w.id); showPopupBlocked() }}
          >
            <PopoutShell theme={chartsTheme}>
              <WidgetHost
                widget={w}
                merged={false}
                uctFrame
                onRemove={() => handleRemovePoppedWidget(w.id)}
                onColorChange={(c) => handleColorChange(w.id, c)}
                onOptsChange={(opts) => handleOptsChange(w.id, opts)}
                onReplaceWidget={handleReplaceWidget}
              />
            </PopoutShell>
          </PopoutWindow>
        ))}

        {poppedLayouts.map(pl => (
          <PoppedLayout
            key={pl.id}
            title="UCT — Layout"
            windowName={boardWindowName(pl.id)}
            theme={chartsTheme}
            initialWidgets={pl.widgets}
            renderGrid={renderGrid}
            computeRowHeight={computeRowHeight}
            initialRowHeight={rowHeight}
            merged={merged}
            onClose={(widgets) => handleDockLayout(pl.id, widgets)}
            onBlocked={(widgets) => { handleDockLayout(pl.id, widgets); showPopupBlocked() }}
            onWidgetsChange={(widgets) => trackPoppedBoard(pl.id, widgets)}
          />
        ))}

        {!boardHidden && (<>
        {popoutNotice && (
          <div className={styles.popoutNotice} role="alert">
            {popoutNotice}
            <button type="button" onClick={() => setPopoutNotice(null)} aria-label="Dismiss">✕</button>
          </div>
        )}

        {/* Custom-Period Sort: config popover (after a drag) → results panel. */}
        {periodSortSel && (
          <PeriodSortConfig
            sel={periodSortSel}
            onCancel={() => setPeriodSortSel(null)}
            onSort={(start, end, replay, group, tf, markStart) => {
              setPeriodSortSel(null)
              runPeriodSort(start, end, replay, group, tf, markStart)
            }}
          />
        )}
        {periodSortPanel && (
          <PeriodSortPanel
            start={periodSortPanel.start}
            end={periodSortPanel.end}
            group={periodSortPanel.group}
            onClose={() => setPeriodSortPanel(null)}
            chartId={periodSortChart}
            onDock={(color, look) => handleDockPeriodSort(periodSortPanel.start, periodSortPanel.end, periodSortPanel.group, color, look)}
            tabTargets={visibleWidgets.map(w => ({ id: w.id, label: WIDGET_LABELS[w.type] || w.type }))}
            onAddAsTab={(widgetId, look) => handlePeriodSortToTab(widgetId, periodSortPanel.start, periodSortPanel.end, periodSortPanel.group, look)}
          />
        )}
        {/* In-canvas floating widgets — popped off the grid to sit on top of another
            widget (e.g. a Watchlist over a Chart). Each opens near the size of the
            grid slot it left. Its header carries dock / move-to-tab / close. */}
        {floatingWidgets.map((w, i) => {
          // Created via "Add widget" → open small at the cursor (spawn). Popped
          // from the grid → open at the slot's size, centered (offset-cascaded).
          const spawn = floatSpawns[w.id]
          return (
          <FloatingWidgetPanel
            key={w.id}
            offset={spawn ? 0 : i * 28}
            initialW={spawn ? spawn.w : Math.max(260, Math.round((w.w || 6) * (gridWidth / GRID_COLS)))}
            initialH={spawn ? spawn.h : Math.max(200, Math.round((w.h || 8) * rowHeight))}
            initialX={spawn ? spawn.x : null}
            initialY={spawn ? spawn.y : null}
          >
            {({ onDragPointerDown }) => (
              <WidgetHost
                widget={w}
                merged={false}
                floating
                uctFrame
                onHeaderDragStart={onDragPointerDown}
                onDock={() => handleDockFloatWidget(w.id)}
                onRemove={() => handleRemoveFloatWidget(w.id)}
                floatTabTargets={visibleWidgets.map(t => ({ id: t.id, label: WIDGET_LABELS[t.type] || t.type }))}
                onFloatToTab={(targetId) => handleFloatWidgetToTab(w.id, targetId)}
                onColorChange={(c) => handleColorChange(w.id, c)}
                onOptsChange={(opts) => handleOptsChange(w.id, opts)}
                onReplaceWidget={handleReplaceWidget}
              />
            )}
          </FloatingWidgetPanel>
          )
        })}
        {compareOpen && (
          <CompareSymbolsPanel
            chartApiById={chartApiByIdRef}
            activeChartRef={activeChartRef}
            initialIntent={compareIntent}
            onClose={closeCompare}
            onTabChange={setCompareTab}
          />
        )}
        {replayOpen && (
          <ReplayPanel
            active={!!replayCutoff}
            cutoff={replayCutoff}
            onStart={startReplay}
            onArmPick={armReplayPick}
            onExit={exitReplayMode}
            onClose={() => setReplayOpen(false)}
          />
        )}
        {historyOpen && (
          <VersionHistoryPanel
            onClose={closeVersionHistory}
            onRestored={handleVersionRestored}
            onUnavailable={closeVersionHistory}
          />
        )}
        {noticeHost}
        </>)}
      </div>
      {wsPage && WidgetSettingsWindow && (
        <WidgetSettingsWindow
          page={wsPage}
          setPage={setWsPage}
          onClose={() => setWsPage(null)}
          widgets={visibleWidgets}
          labelOf={(t) => WIDGET_LABELS[t] || t}
          iconOf={(t) => catalogMeta(t)?.icon || 'board'}
          density={density}
          setDensity={setDensity}
          densityDom={densityDom}
          theme={chartsTheme}
          setSlotEl={setWsSlotEl}
          onOptsFor={wsOptsFor}
          onShowTab={wsShowTab}
          onPanelReset={() => wsPanelResetRef.current?.()}
          renderPreview={(w) => (
            <WidgetHost widget={w} merged={false} uctFrame preview
              onRemove={() => {}} onColorChange={() => {}} onReplaceWidget={() => {}}
              onOptsChange={(opts) => handleOptsChange(w.id, opts)} />
          )}
        />
      )}
    </WidgetDockContext.Provider>
    </WidgetLookContext.Provider>
    </WorkspaceContext.Provider>
    </ContextChannelsProvider>
  )
}
