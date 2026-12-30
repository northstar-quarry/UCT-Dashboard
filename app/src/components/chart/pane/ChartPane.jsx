import {
  forwardRef, lazy, memo, Suspense, useCallback, useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState,
} from 'react'
import { LayerFrontFocusContext } from '../layerPaint'
import { useLayerOpen } from '../widgetChoices'
import { samePaneProps } from './samePaneProps'
import { HIDDEN_LAYER_SELECTOR } from '../boardLayer'
import { useLayerBoard, boardHiddenNow } from '../boardVisibility'
import useHistoryUserId from '../useHistoryUserId'
import { recordIndicatorChange } from '../indicatorHistoryStore'
import { anyLabelFor as indicatorLabelFor } from '../indicatorCatalog'
// The pane's StockChart, memoised: a parent render that only re-creates callbacks skips it (StableStockChart.jsx).
import StableStockChart from './StableStockChart'
import { sendSeedFrom, agentOpenOpts } from '../builder/agentSeams'
import isModalOpen from '../../../utils/modalOpen'
import ChartMetaRow from './ChartMetaRow'
import useRowLadder from './useRowLadder'
import { earlyFitNow } from './earlyFit'
import { rowFitSig } from './rowFitSig'
import ChartIdentityRow from './ChartIdentityRow'
// ⛔ (#2641, first-open bytes) The switch-speed instrument (lib/switchSpeed.js) is told a picked search result is TYPED
// through its global, never imported: a static import here made the entry chunk 3 B heavier, and the Notebook's first
// open is a budget (tools/notebook_perf_budgets.py). ChartPane.switchSpeedDoor.test pins both literals to the instrument's.
// No instrument on the page (no handoff loaded it): nothing to tell, nothing is timed.
const SWITCH_SPEED_GLOBAL = '__uctSwitchSpeed'
const TRIGGER_TYPED = 2
function hintSwitchTrigger(code) {
  try { if (typeof window !== 'undefined') window[SWITCH_SPEED_GLOBAL]?.hint?.(code) } catch { /* a measurement only */ }
}
/** (2026-12-09) A timeframe press on this pane's chart, timed to its first paint of that timeframe (switchSpeed chartPress). */
function noteTfPress(member, code) {
  try { if (typeof window !== 'undefined') window[SWITCH_SPEED_GLOBAL]?.chart?.('tf', member, code) } catch { /* a measurement only */ }
}
import SymbolActionsMenu from './SymbolActionsMenu'
// /charts integrated header: at or above this pane width the timeframe row joins the
// title row (one header row); below it, two rows. Measured pane width, px.
const ONE_ROW_HEADER_MIN_W = 1180
import ChartTfBar from './ChartTfBar'
import { trimTimeframes } from './headerFit'
import useChartSurfaceSettings from './useChartSurfaceSettings'
import { paneLookProps } from './paneLook'
import { headerColors } from './headerDefaultColors'
import { chartTypeCanvasEntry, chartHeaderStyleVars, isDarkCanvas } from './headerChrome'
import ChartSettingsModal from '../ChartSettingsModal'
import AttachedPineDisclosures from './AttachedPineDisclosures'
// W9-T13b: the strategy report panel, DARK behind VITE_PINE_STRATEGY_BROKER_ENABLED (read inside)
import AttachedStrategyReports from './AttachedStrategyReports'
import UIcon from '../../ui/UIcon'
import ChartTypeMenu from './ChartTypeMenu'
import { VOLUME_PANE_SURFACE_FIXED } from '../indicatorRegistry'
import { tfLabel, tfSortKey, tfSpokenLabel } from '../timeframes'
import { TF_ORDER, shortcutClaimsKey } from '../keyboardShortcuts'
import useMarketOpen from '../../../hooks/useMarketOpen'
import { getExtSessionCached } from '../../../utils/extSession'
import { useFlagged } from '../../../hooks/useFlagged'
import useHeaderStatItems from './useHeaderStatItems'
import { SIGN_POS, SIGN_NEG } from '../headerFields'
import {
  HEADER_STAT_BY_KEY, withStatLabel, headerStatTogglePatch, statStylesFor, withHeaderStatStyle,
} from '../headerStatCatalog'
import { customStatFor, isCustomStatKey } from '../headerCustomStats'
// The header stat quick-edit menu (owner 11-17) loads on the first click of a stat.
const HeaderStatMenu = lazy(() => import('./HeaderStatMenu'))
// Lane A: the chart's spoken summary for VoiceOver / TalkBack (chart/ChartSpokenSummary.jsx), off every first open.
const ChartSpokenSummary = lazy(() => import('../ChartSpokenSummary'))
import usePreferences from '../../../hooks/usePreferences'
// every preference key ChartPane's render reads (chart_saved_colors; paneLookProps reads charts_vol_pane_pct)
const CHARTPANE_PREF_KEYS = ['chart_saved_colors', 'charts_vol_pane_pct']
import useThemeIndexBars from '../../../hooks/useThemeIndexBars'
import useBreadthSymbols, { canonicalBreadthSymbol } from '../../../hooks/useBreadthSymbols'
import useMarketIndicators from '../../../hooks/useMarketIndicators'
import { pairDayGain, pairNote, pairNoteText, pairQuoteView, pairSourceTitle, useCryptoPair, useCryptoQuote } from '../../../lib/cryptoPairs'
import useEtfSymbols from '../../../hooks/useEtfSymbols'
import { useChartTickerMeta as useTickerMeta, useChartDelisted as useDelisted } from '../restedReaders'
import { chordById, matchesChord } from '../../../pages/command/chords.js'
import { isEconomicId } from '../engine/econMark'
import useEconomicCatalog from '../engine/useEconomicCatalog'
import { prefetchBars } from '../../../utils/barsWarm'
import { warmTypedSymbol as legacyWarmTypedSymbol } from '../../../utils/prefetchBars'
import { warmOvernight } from '../useOvernightBars'
import { warmTypedSymbol as storeWarmTypedSymbol, warmTypedCandidates as storeWarmTypedCandidates, lakeJoined as storeLakeJoined, heldRows as storeHeldRows, deepJoinedFor as storeDeepJoined, deepPending as storeDeepPending, prepareTypedDaily as storePrepareTypedDaily } from '../../../data/barStore/prefetch'
import { PaintMemberContext, viewNeed } from '../paintLog'
import { shadowWhole } from '../shadowWhole'
import { memberViewDate } from '../viewDate'
import { viewWindowOfMemberDate } from '../viewWindow'
import { BARSTORE } from '../barStoreSwitch'
import { prepareRatioLegs } from '../ratioSource'
import { publishTypedNext, typedNextFor, typedNextDecided } from '../neighborFrames'
import { createTypedLocal, publishTypedLocal, typedLikely, typedNameable, TYPED_LOCAL_SETTLE_MS, TYPED_LINKED_WAIT_MS } from '../typedLocal'
import { typedGateMs, typedPaceStretched, msSinceTypedText } from '../typedPace'
import { deviceWarm as storeDeviceWarm, devicePaints as storeDevicePaints, heldPaints as storeHeldPaints, tailAhead as storeTailAhead, deviceAhead as storeDeviceAhead } from '../../../data/barStore/prefetch'
import { deviceStoreEnabled } from '../../../data/deviceStore/switch'
import { noteOpened, SHOWN_WEIGHT } from '../../../lib/typedHistory'
import { typedOthers } from '../typedLocal'
import { typedBeside as storeTypedBeside } from '../../../data/barStore/prefetch'
import { tfsAhead as storeTfsAhead } from '../../../data/barStore/prefetch'
import { isPairShaped } from '../../../lib/cryptoPairs'
/** (2026-11-28, plan 1.4) A text told again this soon on the same chart is the same intent (handleTypedIntent). */
const TYPED_INTENT_SAME_MS = 10_000
// Phase-A carried debt (see the design doc): the pane still reads the charts
// workspace's CSS module rather than owning its own. Moving the rules would
// change every hashed class name in the same commit as the extraction and make
// the diff unreviewable — it moves in Phase C.
import styles from '../../../pages/charts/ChartsWorkspace.module.css'

import { STUDIO_DOCK_W_MAX, STUDIO_DOCK_W_MIN, STUDIO_DOCK_MIN_CHART_W, studioDockWidth } from './studioDock'
import { resolveShowExtended, resolveShowOvernight, sessionToggleWrite } from '../../../utils/viewSession'
import { flipRatio, parseRatio } from '../../../lib/ratioSymbol'
import { ratioRoundTheClock } from '../../../lib/cryptoPairs'
import { sessionClampApplies } from '../../../data/barStore/extendedSession'
import { clampHeaderScale, uctHeaderZoom } from '../../../pages/charts/uctHeaderSlot'
import { modifyDefinition } from './modifyDoor'

// Letters only, no modifier combos. Period allowed for class-share tickers
// (BRK.B). Digits are deliberately EXCLUDED — they are timeframe shortcuts,
// and no US ticker starts with a digit. Once the search box has focus it
// accepts digits normally; this regex only decides what OPENS it.
const TICKER_KEY_RE = /^[A-Za-z.]$/

const DWM = ['D', 'W', 'M']
// The breadth universes whose live readings are provisional (server: `breadth_minute_bars.PROVISIONAL`).
const PROVISIONAL_BREADTH_UNIVERSES = new Set(['us', 'nyse', 'nasdaq'])
const BREADTH_PROVISIONAL_NOTE = {
  text: 'Provisional until tonight',
  title: "Today's readings for this universe are live estimates and are replaced by tonight's final count. Earlier sessions are final.",
}

/** What can change a header row's width WITHOUT asking for a layout: its text, how many elements it holds and their
 *  classes (an abbreviated label, a shed button, a bolded active timeframe). The fit checks below read layout
 *  (`scrollWidth`) only when this, the pane width or their own steps moved (2026-11-21, the switch-task trace). */
/** ⚡ (2026-11-26, the board switch) The level each chart's header last FITTED at, and at which pane width: a board switch
 *  remounts every pane, and one that has fitted at this width before starts its ladder there (useRowLadder
 *  `startLevelFor`: checked one step down, so it lands where the climb from the full row lands). Per chart id, the
 *  newest LADDER_FITS_MAX charts. */
const LADDER_FITS_MAX = 128
const _ladderFits = new Map()
// ⭐ (2026-11-29, the zero-shift trace) WIDTHS ARE BUCKETED (2 px) and fits are kept per (chart, symbol, title mode) as
// well as per chart: the two double-buffer layers of one chart sit at 465 and 466 px and shared this one-entry memory,
// so each one's width missed the other's entry and its ladder started over from the full row (trace 46325511210: a
// 1 -> 14 climb on every open), and a layer re-targeted to a symbol it fitted before climbed again.
export const LADDER_WIDTH_BUCKET_PX = 2
export function ladderWidthBucket(w) { return Number.isFinite(w) ? Math.round(w / LADDER_WIDTH_BUCKET_PX) * LADDER_WIDTH_BUCKET_PX : w }
const _ladderFitKey = (chartId, sym, mode) => `${chartId}|${sym ?? ''}|${mode ?? ''}`
// (review of #3350, M1) `proved`: the climb read the level below it clipped (useRowLadder onSettled). A symbol switch to a
// key whose low level (1, 2) is proved at this width checks that level once instead of re-climbing from the full row.
// (review of #3350) the proof is for the CONTENT it was read on (the ladder content: symbol, mode, label key, info fields,
// timeframe count): a shorter info row later is not proved at that level (it may fit lower, and its rested re-fit would
// tighten after the paint). An unproved settle never inherits a proof.
function rememberLadderFit(chartId, width, level, sym = null, mode = null, proved = false, content = null) {
  if (!chartId || !Number.isFinite(width)) return
  const w = ladderWidthBucket(width)
  for (const k of [chartId, ...(sym ? [_ladderFitKey(chartId, sym, mode)] : [])]) {
    _ladderFits.delete(k)
    _ladderFits.set(k, { width: w, level, proved: !!proved, content })
  }
  while (_ladderFits.size > LADDER_FITS_MAX) _ladderFits.delete(_ladderFits.keys().next().value)
}
function ladderFitAt(chartId, width, sym = null, mode = null) {
  if (!chartId) return 0
  const w = ladderWidthBucket(width)
  const own = sym ? _ladderFits.get(_ladderFitKey(chartId, sym, mode)) : null
  if (own && own.width === w) return own.level
  const f = _ladderFits.get(chartId)
  return f && f.width === w ? f.level : 0
}
function ladderFitProvedAt(chartId, width, sym, mode, content = null) {
  if (!chartId || !sym) return false
  const own = _ladderFits.get(_ladderFitKey(chartId, sym, mode))
  return !!own && own.width === ladderWidthBucket(width) && !!own.proved && own.content === content
}
const _futileRefits = new Map()   // `${chartId}|${content}|${bucket}` -> the level a step down from it clipped back to
function rememberFutileRefit(chartId, content, width, level) {
  if (!chartId) return
  const k = `${chartId}|${content}|${ladderWidthBucket(width)}`
  _futileRefits.delete(k)
  _futileRefits.set(k, level)
  while (_futileRefits.size > 512) _futileRefits.delete(_futileRefits.keys().next().value)
}
function futileRefitAt(chartId, content, width) {
  return chartId ? _futileRefits.get(`${chartId}|${content}|${ladderWidthBucket(width)}`) : undefined
}
/** The one-row ladder's clip-answer signature: the EXACT pane width (review of #3350, A1: a fit cached at 466 px must
 *  never answer for 465), the level, the symbol, the label on screen and the row's and strip's content signatures. */
export function ladderClipSig(width, level, sym, label, rowSig, tfSig) { return `${width}|${level}|${sym}|${label}|${rowSig}|${tfSig}` }
/** The label part of the ladder's content key (review of #3350, A2): the label where the mode shows a name and its room
 *  is not reserved (a rename re-fits); nothing where the room is reserved (fixed width) or the mode shows the ticker. */
export function ladderLabelKeyOf(titleMode, reserved, label) { return (titleMode !== 'ticker' && !reserved) ? label : '' }
/** (review of #3350, B1) the name room is reserved only where the label SHOWS the name: at the ticker-only levels (2+)
 *  and under the title collapse there is no name, and a room there would cost the width the ticker step saves. */
export function reserveNameFor(reserved, rowTicker, titleCollapsed, titleMode) {
  if (!reserved || rowTicker || titleCollapsed) return false
  return titleMode === 'both' ? 'both' : 'whole'
}
/** Tests only. */
export function __ladderFitsForTests() { return { remember: rememberLadderFit, at: ladderFitAt, provedAt: ladderFitProvedAt, clipKeys: () => [..._ladderClips.keys()], futile: rememberFutileRefit, futileAt: futileRefitAt, clear: () => { _ladderFits.clear(); _ladderClips.clear(); _futileRefits.clear() } } }
/** ⚡ (2026-11-27, chart 2's paced mount) The one-row ladder's clip ANSWER per chart and row signature. `isClipped`
 *  reads layout only when the signature moved since its last read, but that memory was the pane instance's: every
 *  remount (a board return, a paced chart) forced a layout on a row identical in every part of the signature, about
 *  6 ms of each pane mount (profiled on the owner's board). The same signature on the same chart gives the same answer,
 *  as within one pane (the signature is the row's content and the page's layout generation: `rowFitSig`). The newest
 *  LADDER_CLIPS_MAX. */
const LADDER_CLIPS_MAX = 512
const _ladderClips = new Map()
const _ladderClipKey = (chartId, sig) => `${chartId}|${sig}`
function ladderClipAt(chartId, sig) {
  return chartId ? _ladderClips.get(_ladderClipKey(chartId, sig)) : undefined
}
function rememberLadderClip(chartId, sig, clipped) {
  if (!chartId) return
  const k = _ladderClipKey(chartId, sig)
  _ladderClips.delete(k)
  _ladderClips.set(k, clipped)
  if (_ladderClips.size > LADDER_CLIPS_MAX) _ladderClips.delete(_ladderClips.keys().next().value)
}

// (2026-12-11) the row signature and the page's layout generation live in ./rowFitSig (one per DOM change of the row)
export { rowFitSig }

// S2 CP3 — this pane is the ORIGINAL Shift+F flag-ticker implementation; Watchlists.jsx,
// ThemeTrackerPage.jsx and TickerPopup.jsx each say in their own comments "ChartPane.jsx
// is the shape copied." Reading the declared chord table here (rather than the fourth
// surface) collapses the duplication at its source. Resolved ONCE at module scope: a
// lookup inside the handler would re-scan the table on every keystroke, and a miss
// would silently disable the binding.
const SHIFT_F = chordById('SHIFT_F')

/**
 * ChartPane — the chart shell every surface mounts.
 *
 * It owns everything that is true of a chart no matter where it lives: the
 * identity row, the timeframe bar, the meta strip, the settings resolution +
 * modal, the focus surface with click-to-focus / type-to-search, and the
 * StockChart itself with the reference (`/charts`) look.
 *
 * Props
 *   sym, tf                required; the host owns both
 *   onSymbolChange         omit to LOCK the symbol — the identity row then
 *                          renders a static label (trade drawer, drill modal)
 *   onTypedIntent          (sym) => void, optional: told the settled typed text beside the
 *                          chart's own typed warm (ChartWidget: the linked group's device reads)
 *   onTypedTail            (sym) => void, optional: told a typed text that IS a ticker, at once
 *                          (ChartWidget: the linked group's switch tails, prefetch.tailAhead)
 *   typedIntentTfs         string[], optional: the linked charts' timeframes; the typed warm tells
 *                          the server-columns warmers about them too, once the text is a ticker
 *   onTfChange             (code) => void
 *   onTfIntent             (code) => void   a left mouse press on a timeframe button, before its click (ChartTfBar)
 *   density                "full" | "compact" | "mini"; compact drops the meta
 *                          row, the session toggle and the clock (keeps
 *                          identity + TFs + the settings gear). mini drops all
 *                          of that PLUS the identity row and the settings gear
 *                          — only the timeframe bar and the chart render. Both
 *                          compact and mini skip the fundamentals fetch.
 *   stored / onStore       settings routing, straight through to
 *                          useChartSurfaceSettings: stored=null with no onStore
 *                          means this surface IS the user's one chart — it reads
 *                          the first /charts chart widget's settings (falling
 *                          back to the chart_settings seed) and WRITES there
 *                          too (mainChartWriter.js): an edit on any surface is
 *                          the main chart's edit; passing onStore isolates this surface
 *   chartsTheme            'default' | 'sunrise'
 *   stockChartProps        per-surface StockChart passthrough (crosshair bus,
 *                          hotkey arbitration, priceLines, markers, …)
 *   slots                  host chrome: {top, headerRight, tfBarRight, tfBarEnd,
 *                          overlay}
 *   onActivate             fired on pointer-enter / focus-capture of the pane
 *                          root (the workspace uses it to arbitrate hotkeys)
 *   showTfBar              default true; false OMITS the timeframe bar (and the
 *                          meta row / settings gear / tfBarRight-tfBarEnd slots
 *                          riding inside it) entirely — a surface that locks the
 *                          timeframe (Journal Daily/Weekly-only, a small popup)
 *                          renders none of that row rather than a row of dead
 *                          buttons
 *   identityLabel          default null; a host whose `sym` is NOT a ticker (a Study
 *                          item id: the chart shows an exhibit, round 18) hands the
 *                          identity row its own label (a string or a node) and the
 *                          pane looks nothing up on `sym`: no ticker meta, no
 *                          delisting, no day change, no logo, and Shift+F flags
 *                          nothing. null (every other surface) is byte-identical.
 *   tfCodes                default null; when an array is supplied it REPLACES
 *                          the user's favorited timeframes as the only codes
 *                          the bar offers (no auto-add of the current `tf`) —
 *                          the host is choosing the timeframe set, not the user
 *
 * ref → { openSettings(), focus(), changeSymbol(sym) }
 */
/** How long the header may keep the last DRAWN symbol after a new one is committed and not yet drawn (ChartPane). */
export const SHOWN_FALLBACK_MS = 1500

// ⭐⭐ (owner 2026-12-19) A chart pane off /charts draws its header in the board chart's own header scope: the
// `.widgetIntegrated` rules (ChartsWorkspace.module.css) for the inks, sizes and zoom, without the board widget's frame
// (`.paneHeadScope`). On the board the widget's frame is that scope already, so no wrapper.
// `onLight`: the canvas it is painted with is a light one (the inks of that row on a dark page: `[data-light-canvas]` there).
function OwnHeadScope({ on, onLight, className, style, children }) {
  return on ? <div className={className} style={style} data-chart-head-scope="" data-light-canvas={onLight ? '' : undefined}>{children}</div> : children
}

function ChartPane({
  sym: hostSym,
  tf,
  onSymbolChange = null,
  onTypedIntent = null,
  onTypedTail = null,
  typedIntentTfs = null,
  onTfChange = null,
  onTfIntent = null,
  density = 'full',
  // Host features for the settings modal's Indicators tab (a ChartWidget's
  // Earnings Strip / Company Info). Passed straight through; null elsewhere.
  chartFeatures = null,
  stored = null,
  onStore = null,
  chartId = null,
  chartsTheme = null,
  stockChartProps = null,
  slots = null,
  onActivate = undefined,
  showTfBar = true,
  // false: this pane shows a PAST day (a note's chart frozen earlier). The header then drops what is only true today
  // (the day change, the member's stats): beside an old candle they would be wrong facts. The look is unchanged.
  liveFacts = true,
  tfCodes = null,
  identityLabel = null,
  // ⭐ May the symbol search offer ECONOMIC series (`ECON:USCPI`)? Only a surface
  // whose chart is the member's own charting chart opts in (the /charts ChartWidget);
  // a trade drawer or a popup keeps a ticker-only search. Even then the category
  // appears only for a member `/api/econ/catalog` answers 200 (dark by construction).
  allowEconomic = false,
  // Workspace-supplied: apply a UCT theme to EVERY chart in the layout at once.
  // Passed through to the settings modal's themes gallery ("All charts" scope).
  onApplyThemeAll = null,
  // Workspace-supplied: apply a theme to EVERY widget in the layout ("All widgets").
  onApplyThemeAllWidgets = null,
  // Workspace-supplied: Chart Settings' "Apply to all charts" door, `{ count(), apply() }` (ChartWidget builds it;
  // chartAppearance.js says what is copied). Absent ⇒ the settings modal shows no such control.
  applyToAllCharts = null,
  // Adjustable watermark: the settings modal's "Move watermark" / "Reset to center"
  // shortcuts (the per-chart position itself lives in the widget's opts).
  onAdjustWatermark = null,
  onResetWatermark = null,
  watermarkCustomized = false,
}, ref) {
  // ⭐⭐ (owner 2026-12-19: every chart location has the main chart's header) "compact" no longer sheds by itself: the
  // pane draws the main chart's ONE-ROW header and the row's fit ladder sheds what does not fit, as on /charts. The prop
  // is kept for its hosts (it names their intent: a small pane), and `compact` stays false so every gate below reads as
  // the full pane's.
  const compact = false
  // mini renders ONLY the timeframe bar + the chart — no identity row, no meta
  // row, no session toggle, no market clock, no settings gear. For ~320px-tall
  // popups where the full shell leaves no room for candles.
  const mini = density === 'mini'

  // ⛔⛔ (2026-12-06) A BREADTH ALIAS IS FETCHED BY ITS CANONICAL ID. A host may hold a conventional A/D ticker (`USAD`,
  // `NSAD`, a saved layout, a quick Enter in search): a bare word the edge sends to the stock-bars tier, which answers
  // `bars: []`, and the chart painted blank (production, owner). From here on the pane, its chart and its header all key
  // on `US:NA`; the header still READS `USAD` (`display_symbol`). See `canonicalBreadthSymbol`.
  const breadth = useBreadthSymbols()
  const chartSym = canonicalBreadthSymbol(hostSym, breadth.get(hostSym))

  // ⭐⭐ THE HEADER FOLLOWS THE CANDLES (2026-11-27, owner on production: typing BL over REZI, the first frame showed the
  // header "BL" over REZI's chart and watermark). Everything this pane DISPLAYS about the symbol (the identity row, its
  // logo, company, day change, flags, the region's name) reads `sym`, the symbol the chart last DREW (StockChart
  // `onSymbolPainted`, called inside the paint pass, so the header's re-render lands in the same frame as the candles).
  // The chart itself, its search and every action read `chartSym`, the symbol committed to it. A plain ticker only: a
  // series that never paints through a pass (economic, pair, theme index) shows `chartSym` at once; and a chart that has
  // not drawn the committed symbol within SHOWN_FALLBACK_MS (an error, an empty answer) shows it anyway, with its own state.
  const [paintedSym, setPaintedSym] = useState(chartSym)
  const onSymbolPainted = useCallback((s) => {
    const u = String(s || '')
    setPaintedSym((prev) => (String(prev || '').toUpperCase() === u.toUpperCase() ? prev : u))
  }, [])
  const _plain = (x) => /^[A-Z0-9.^-]{1,12}$/i.test(String(x || ''))
  const _sameSym = String(paintedSym || '').toUpperCase() === String(chartSym || '').toUpperCase()
  useEffect(() => {
    if (_sameSym) return undefined
    const t = setTimeout(() => setPaintedSym(chartSym), SHOWN_FALLBACK_MS)
    return () => clearTimeout(t)
  }, [_sameSym, chartSym])
  const sym = (_sameSym || !_plain(chartSym) || !_plain(paintedSym)) ? chartSym : paintedSym

  const { isFlagged, toggle: toggleFlag } = useFlagged()
  // ⭐ ECONOMIC SERIES (`ECON:USCPI`) — a registry-backed NON-INSTRUMENT identity:
  // no ticker meta, no delisted lookup, no snapshot, no logo, no quote, no session.
  const isEcon = isEconomicId(sym)
  const econSym = isEcon ? String(sym).trim().slice(5).toUpperCase() : null
  const econCat = useEconomicCatalog(isEcon)
  const econRow = isEcon ? (econCat.list.find((r) => r && String(r.symbol).toUpperCase() === econSym) || null) : null
  const econName = econRow ? (econRow.name || econRow.short_name || econSym) : econSym
  const [flagToast, setFlagToast] = useState(null)
  useEffect(() => {
    if (!flagToast) return
    const t = setTimeout(() => setFlagToast(null), 1400)
    return () => clearTimeout(t)
  }, [flagToast])

  // Thematic-ETF pseudo-ticker ("$IDX:<slug>"): render the theme's equal-weight
  // index via barsOverride (D/W/M only). Normal tickers: themeIdx.isIndex=false.
  const themeIdx = useThemeIndexBars(sym, tf)
  const indexTf = DWM.includes(tf) ? tf : 'D'
  // UCT BREADTH pseudo-ticker (UCTA50 = % above 50-day MA, etc.): daily-basis
  // synthetic candles served by /api/bars — like a theme index it has no live quote
  // and no intraday, uses a curated-name watermark, and locks the TF bar to D/W/M. (`breadth`: read above, with chartSym.)
  const breadthRec = breadth.get(sym)
  const isBreadth = !!breadthRec
  // (owner 2026-12-04) US / NYSE / Nasdaq readings are counted live on a provisional basis and replaced by tonight's
  // final count, so today's candles (intraday and the daily one) say so; UCT is final in real time.
  const breadthProvisional = isBreadth && PROVISIONAL_BREADTH_UNIVERSES.has(String(breadthRec.universe || '').toLowerCase())
  // ⭐ A MARKET-INDICATOR SERIES IS BREADTH-LIKE TOO (finishing pass, 2026-10-07). NYSE:MCO,
  // NASDAQ:AD, US:ZBT, the A/D ratios, NAAIM… are daily values with no live quote, no volume
  // and no company — they were falling through to the STOCK treatment (candles, a market-cap
  // header, a "Volume 0" pane). The registry row says what they are; a Cboe volatility index
  // (real OHLC, a published instrument) and a multi-series product are excluded.
  const marketIndicators = useMarketIndicators()
  const miRec = isBreadth ? null : marketIndicators.get(sym)
  const isIndicatorSeries = !!miRec && miRec.source_type !== 'volatility' && miRec.kind !== 'product'
  const isBreadthLike = isBreadth || isIndicatorSeries
  // The metric half of the registry's `Universe · Metric` display — the header already shows
  // the symbol, which carries the universe.
  const _miDisplay = miRec ? String(miRec.display || sym) : ''
  const _miPrefix = miRec && miRec.universe_label ? `${miRec.universe_label} · ` : ''
  // ⭐ THE TICKER A MEMBER READS (2026-10-07): `UCT:A50` for the canonical `UCTA50`, and the
  // conventional `NYMO` for the canonical id `NYSE:MCO` (registry `display_symbol`). Presentation only —
  // `sym` (what the chart is keyed, fetched and persisted by) is unchanged.
  const breadthLikeSym = isBreadth ? (breadthRec.display_symbol || sym)
    : (isIndicatorSeries && (miRec.display_symbol || miRec.symbol)
      ? String(miRec.display_symbol || miRec.symbol) : sym)
  const breadthLikeName = isBreadth ? breadthRec.name
    : (_miPrefix && _miDisplay.startsWith(_miPrefix) ? _miDisplay.slice(_miPrefix.length) : _miDisplay)
  // A CURRENCY PAIR (BTCUSD, ETHUSD ... every USD pair FMP lists; dark behind the server switch
  // CRYPTO_BARS_ENABLED). `pair` is null for every other symbol (no request is sent for one), while
  // the switch is off, and for a member it does not admit: then nothing below changes. For an
  // admitted pair the chart takes every timeframe (since 2026-12-04 the server serves 1-60 minute
  // bars around the clock), shows every hour (no regular-session clip, no extended-hours shading:
  // a pair has no session), takes no live ticks (the price stream carries stocks; its bars refresh
  // by the bars poll), shows no stock-session switch, and the header carries the pair's price with
  // its source and that source's own time for it.
  const pair = useCryptoPair(sym)
  const isPair = !!pair
  // ⛔ (2026-12-24) THE CHART IS HANDED THE PAIR OF THE SYMBOL IT IS ASKED FOR (`chartSym`), never the header's: the header
  // stays on the candles last drawn, so a switch gave the new symbol the last coin's name ("NVDA, 5m / Bitcoin") and its
  // round-the-clock session until the first paint. One key, one request: usually the same symbol.
  const chartPair = useCryptoPair(chartSym)
  const pairQuote = useCryptoQuote(sym, isPair && !compact && !mini)
  const pairView = isPair ? pairQuoteView(pairQuote.quote) : null
  const pairGain = isPair ? pairDayGain(pairQuote.quote) : null
  const { isEtf } = useEtfSymbols()
  // Funds/indexes/breadth have no meaningful "market cap" — the info row shows a
  // dash for them (like Next Earnings), only real stocks get a value.
  // ⭐ A RATIO (`QQQ/SPY`): two or more symbols as one series. StockChart owns its candles (`useRatioPrimary`), every
  // timeframe, live; it has no company, so every company-only part of this pane is off. A price, a day change and a
  // session it does have (lib/ratioQuote).
  const ratio = parseRatio(sym)
  const isRatio = !!ratio
  const isFundLike = isRatio || isEtf(sym) || themeIdx.isIndex || isBreadthLike || isEcon || String(sym || '').startsWith('^')
  // ⭐ (2026-12-04, owner) A BREADTH SERIES TAKES EVERY TIMEFRAME: 1-60 minute candles from the live minute record
  // (server: breadth_minute_bars, going forward only) beside its D/W/M history. A market-indicator series and an
  // economic series stay daily-only (no intraday record exists for them).
  const breadthTfSet = isBreadth ? TF_ORDER : DWM
  const breadthTf = breadthTfSet.includes(tf) ? tf : 'D'
  // The timeframe the CHART actually draws -- one value for StockChart, the drawing/period
  // tools and the region's accessible name, so the name can never drift from the chart.
  const effectiveTf = (isBreadthLike || isEcon) ? breadthTf : (themeIdx.isIndex ? indexTf : tf)
  const synthDailyOnly = themeIdx.isIndex || isBreadthLike || isEcon   // no live feed, D/W/M only
  // A theme index has no live-price feed (it's a synthetic pseudo-ticker), so
  // its header $/% change is the last bar's close vs the prior bar's close.
  const idxGain = useMemo(() => {
    const bars = themeIdx.bars
    if (!themeIdx.isIndex || !Array.isArray(bars) || bars.length < 2) return null
    const last = bars[bars.length - 1], prev = bars[bars.length - 2]
    const c = last?.c ?? last?.close, pc = prev?.c ?? prev?.close
    if (!Number.isFinite(c) || !Number.isFinite(pc) || pc === 0) return null
    const abs = c - pc
    return { abs, pct: (abs / pc) * 100, up: abs >= 0 }
  }, [themeIdx.isIndex, themeIdx.bars])
  // Header shows the COMPANY NAME + logo (not the ticker). For a theme index it's
  // the theme name + the Uncharted Territory brand mark (it has no company ticker,
  // so no logo.dev logo). meta.name comes from the shared ticker-meta cache.
  const exhibit = identityLabel != null   // the host names the chart; `sym` is not a ticker to look up
  const meta = useTickerMeta((synthDailyOnly || exhibit || isPair || isRatio) ? null : sym)
  // DELISTED (dead company — Yahoo, Twitter, Lehman): freeze every live path. Its bars
  // still flow through /api/bars (Massive retains delisted history to ~2003), but there is
  // no live quote/stream to chase — so liveUpdates goes false, the header quote/change is
  // suppressed, the watermark uses the curated name/sector (a reused symbol's live meta is
  // the WRONG company), and the identity row shows a "Delisted <date>" badge. null = live.
  const delistedInfo = useDelisted((synthDailyOnly || exhibit || isPair || isRatio) ? null : sym)
  const isDelisted = !!delistedInfo
  const companyName = (isPair && pair.name) || (isDelisted && delistedInfo.name) || meta?.name || sym
  const indexLabel = themeIdx.isIndex
    ? (themeIdx.name || sym.replace(/^\$IDX:/, '').replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase()))
    : null

  // ── Extended-hours session view ("Regular Hours" / "Include pre/post-market") ──
  // Only meaningful on D/W/M; the toggle is hidden on intraday. PERSISTED per-surface
  // via chart settings (see sessionView below) so the user's choice STICKS across
  // refreshes + market open/close until they switch back to Regular Hours — it no
  // longer resets to Regular on refresh or at the 9:30 bell (owner ask). useMarketOpen
  // is still called for its 60s re-render, which refreshes the ext-session window
  // (extEnabled/extLabel) used by the toggle below.
  useMarketOpen()
  const isDWMtf = DWM.includes(tf)
  // Extended session stays "post-market" from 4pm ET through 4am (post window +
  // overnight), then flips to "pre-market" at 4am. Re-evaluated on the 60s
  // useMarketOpen re-render. `mkt` still drives the 9:30 auto-revert above.
  const _extSess = getExtSessionCached()
  const extEnabled = _extSess.session === 'pre' || _extSess.session === 'post'
  const extLabel = _extSess.session === 'pre' ? 'Include pre-market' : 'Include post-market'

  // (2026-11-28) a KEYED preferences reader: it re-renders only when one of these keys changes (usePreferences.js)
  const { prefs, setPref } = usePreferences(true, { keys: CHARTPANE_PREF_KEYS })
  // Per-surface settings resolution + the single write sink. `stored`/`onStore`
  // come straight from the host: a workspace widget/tab passes both (writes stay
  // on its own blob), a popup passes neither (reads AND writes the user's global
  // chart_settings — "your chart, everywhere").
  const {
    cs: chartCs, canvasCs, menuVars, write: writeActiveSettings, patchHeader, ownChartSource, theme: resolvedTheme } = useChartSurfaceSettings({
    stored,
    onStore,
    chartsTheme,
  })
  // the canvas's own rule on the canvas's own settings (useChartSurfaceSettings `canvasCs`)
  const extHoursOn = resolveShowExtended(canvasCs)
  const extOnRef = useRef(false)   // the typed warm's cover check reads the session the chart shows
  extOnRef.current = !!extHoursOn

  // ⭐⭐ T5b — THE BAR COUNT THE `window_dependent` BADGE NAMES.
  //
  // `_requirement_tags.window_dependent.why_the_pane_may` makes the badge the
  // CONDITION on a pane serving `ta.cum` at all, and the sentence names a number
  // only the chart that just drew can know. `AttachedPineDisclosures` finishes it
  // with `parse.js::requirementNote`; this is where the number comes from.
  //
  // ⛔ IT IS RECORDED UNCONDITIONALLY, AND THAT IS A CORRECTION OF THE OBVIOUS
  // DESIGN. ⚰️ MEASURED IN THE BROWSER 2026-09-13: gating this on "does anything
  // attached need it" put **"an unknown number of bars here"** on a real /charts
  // widget holding 8,462 of them. `StockChart` fires `onDrawnBarCount` from an
  // effect keyed on `ohlcData` and reads the handler through a REF, so the count
  // is reported once when the bars land and never again — which is BEFORE the
  // member adds the indicator. A gate that is false at that moment is false
  // forever, and the badge is then permanently vague on the one surface it exists
  // for. There is no offline test that could have said so: jsdom has no chart, so
  // the callback never fires at all.
  //
  // ⛔ THE COST IS A COMPARISON, NOT A RENDER. The updater returns `prev`
  // unchanged whenever the count has not moved, so React bails out; on the
  // twenty-odd surfaces that mount this shell and have nothing attached, a live
  // tick costs one function call and no re-render.
  //
  // ⛔ `onDrawnBarCount`, NOT `onBarsReady` — the same distinction `MemberPane`
  // draws. Ready fires on a fatal error too, and a badge reading "0 bars" on a
  // dead ticker is a disclosure about nothing.
  const [drawnBars, setDrawnBars] = useState(null)
  // ⭐⭐ ONE ID FOR THIS PANE'S BINDER AND THIS PANE'S STRIP. The binder publishes its
  // bind-time notes under it (`StockChart` → `createBinder({scope})`) and the strip
  // reads only it, so an instance id drawn by another chart (a grid cell, a seeded
  // widget on another symbol or timeframe) never puts that chart's notes here.
  // `useId` is stable for the pane's life: no render ever sees a new scope.
  const noticeScope = useId()
  const noteDrawnBars = useCallback((n) => {
    setDrawnBars((prev) => (Number.isFinite(n) && n !== prev ? n : prev))
  }, [])

  // D/W/M "Include pre/post-market" view. Local state for an instant toggle, SEEDED
  // and re-hydrated from the persisted chart setting, and persisted on change — so it
  // responds immediately AND survives refreshes + market open/close (it no longer
  // resets to Regular). Writing rides the same settings sink as every other chart pref.
  const [sessionView, setSessionViewState] = useState(() => (chartCs.sessionView === 'extended' ? 'extended' : 'regular'))
  useEffect(() => {
    setSessionViewState(chartCs.sessionView === 'extended' ? 'extended' : 'regular')
  }, [chartCs.sessionView])
  const setSessionView = useCallback((v) => {
    const nv = v === 'extended' ? 'extended' : 'regular'
    setSessionViewState(nv)
    writeActiveSettings({ ...chartCs, sessionView: nv, preset: 'custom' })
  }, [chartCs, writeActiveSettings])

  // ── Intraday extended-hours toggle ("Regular Hours" / "Extended Hours") ──
  // On intraday timeframes the D/W/M session toggle above is hidden; this pair
  // replaces the old chart-toolbar EXT/RTH button, moved up here beside the clock.
  // Backed by the shared `extendedHoursShading` chart setting (StockChart reads
  // the same pref, so they stay in lockstep). ON = pre/post bars show; OFF =
  // regular session only (9:30–4:00 ET) with overnight gaps.
  // Written over what the canvas SHOWS (canvasCs), so flipping EXT changes nothing else the member sees
  // (a partial blob would otherwise take the defaults for every key it lacked).
  const setExtHours = useCallback((on) => {
    writeActiveSettings(sessionToggleWrite(canvasCs, on))
  }, [canvasCs, writeActiveSettings])
  // The toggle's third state, 24H: extended hours plus the overnight session (a US stock only; the chart decides
  // whether it can draw it). RTH and EXT both clear it (`sessionToggleWrite`).
  const overnightOn = resolveShowOvernight(canvasCs)
  // (2026-12-13) the typed warm also reads a 24-hour chart's overnight rows before Enter (useOvernightBars warmOvernight)
  const overnightOnRef = useRef(false)
  overnightOnRef.current = !!overnightOn
  const setOvernight = useCallback(() => {
    writeActiveSettings(sessionToggleWrite(canvasCs, true, true))
  }, [canvasCs, writeActiveSettings])

  // ── UCT breadth line-chart quick-toggle ──
  // Breadth pseudo-tickers (UCTA50 = % above 50-day MA, etc.) often read better as a
  // clean line than as candles. A one-click Line/Candles button flips JUST the breadth
  // view, WITHOUT touching the user's saved chart type — so switching back to a regular
  // ticker (NVDA) instantly restores their real candlestick settings. The choice is
  // remembered globally (localStorage) and sticks across breadth tickers + refreshes,
  // but only ever takes effect while a breadth symbol is charted.
  // ⭐ (2026-10-10) THE BREADTH CHART TYPE IS A SURFACE SETTING (`breadthChartType`), not a
  // device-global line flag: Candles / Hollow / HLC / OHLC / Line / Area, chosen with the header
  // button or Settings → Type while a breadth/indicator series is charted, remembered with the
  // workspace, and never touching the surface's stock `chartType`. New surfaces: candles. A
  // surface saved before this inherits the old device line flag once (line if it was on).
  const _rawSurface = stored || ownChartSource || null
  const _savedBreadthType = _rawSurface && _rawSurface.breadthChartType
  const breadthChartType = _savedBreadthType
    ? (chartCs.breadthChartType || 'candles')
    : ((() => { try { return localStorage.getItem('uct.charts.breadthLine') === '1' } catch { return false } })()
        ? 'line' : (chartCs.breadthChartType || 'candles'))
  const breadthIsLine = breadthChartType === 'line' || breadthChartType === 'area'
  const setBreadthChartType = useCallback((type) => {
    writeActiveSettings({ ...chartCs, breadthChartType: type, preset: 'custom' })
    try { localStorage.setItem('uct.charts.breadthLine', type === 'line' ? '1' : '0') } catch { /* private mode */ }
  }, [chartCs, writeActiveSettings])
  const toggleBreadthLine = useCallback(() => {
    setBreadthChartType(breadthIsLine ? 'candles' : 'line')
  }, [breadthIsLine, setBreadthChartType])
  // The line ink (one canvas-contrasting colour) only while a breadth series draws as a line.
  const breadthLineActive = isBreadthLike && breadthChartType === 'line'
  // The breadth TYPE rides the surface's own override blob (never a second settingsOverride —
  // ChartPane already passes one). Identity-stable so StockChart's memo dep doesn't churn.
  const baseSettingsOverride = _rawSurface
  const effSettingsOverride = useMemo(
    () => (isBreadthLike ? { ...(baseSettingsOverride || {}), chartType: breadthChartType } : baseSettingsOverride),
    [baseSettingsOverride, isBreadthLike, breadthChartType],
  )
  // Reconcile the breadth line-toggle with the settings gear so NEITHER control is ever
  // silently disabled. Every StockChart write spreads the overridden `cs` (chartType=
  // 'line' while the toggle forces it) and routes through onSettingsPersist, which stores
  // the surface blob verbatim. Two things to get right:
  //  1. THE GEAR STAYS FULLY LIVE. A deliberate chart-type pick in the gear arrives with
  //     next.chartType !== 'line' (a non-type edit — background/MAs — instead spreads the
  //     forced 'line', so it can't reach this branch). The gear wins: release the toggle
  //     and persist their pick verbatim, so it takes immediate visible effect on breadth
  //     AND sticks. (Picking 'line' itself is handled by case 2 — it's already line.)
  //  2. THE FORCED 'line' NEVER LEAKS. An incidental spread (or a redundant 'line' pick)
  //     carries chartType='line'; strip it back to the surface's REAL type (chartCs,
  //     computed WITHOUT this override) so a later regular ticker on this surface — NVDA —
  //     never loads as a line. The toggle stays on; the chart keeps showing line.
  // No-op entirely when the toggle isn't active.
  // ⭐ (2026-10-10) While a breadth/indicator series is charted, a write's `chartType` IS the
  // breadth type (StockChart spreads the overridden cs; its right-click "Chart type" sets it):
  // route it into `breadthChartType` and keep the surface's real stock `chartType`.
  const persistActiveSettings = useCallback((next) => {
    if (isBreadthLike && next && next.chartType) {
      writeActiveSettings({ ...next, breadthChartType: next.chartType,
                            chartType: chartCs.chartType || 'candles' })
      return
    }
    writeActiveSettings(next)
  }, [isBreadthLike, writeActiveSettings, chartCs.chartType])

  // ── Responsive header fit ──────────────────────────────────────────────────
  // Measure the pane's own width so the header degrades gracefully as the widget
  // narrows (see headerFit.js): collapse the title → ticker, abbreviate the
  // session buttons (RTH / PRE|PM) + info labels (MC/NE/…), and thin the timeframe
  // bar to just the active TF + ▾. null until measured ⇒ the ladder reports "full",
  // so a chart never flashes a collapsed header on first paint. (The ResizeObserver
  // that keeps paneWidth current is wired in an effect further down.)
  const paneRef = useRef(null)
  const [paneWidth, setPaneWidth] = useState(null)
  // ⭐ P2 Track B — Create Indicator's RIGHT WORKSPACE DOCK (owner review
  // 2026-10-06). THIS pane is the seam: it owns the whole chart section — identity
  // row, timeframe/meta bar, drawing toolbar, canvas, both scales, the range bar —
  // so making room HERE moves all of it together, and nothing above it (the
  // widget header, the app rail) moves at all. The primary toolbar portals the
  // panel into `studioDockHost`; the panel reports open/closed (`studioOpen`) from
  // a layout effect, so the reflow lands in the same paint as the dock.
  // ⚠️ `paneOuterWidth` is the BORDER box: `paneWidth` is the content box and
  // shrinks by the dock's width once docked, so judging "room to dock" by it would
  // dock → shrink → undock → grow, forever.
  const [paneOuterWidth, setPaneOuterWidth] = useState(null)
  const [studioDockHost, setStudioDockHost] = useState(null)
  const [studioOpen, setStudioOpen] = useState(false)
  useLayerOpen(studioOpen)   // (../widgetChoices) the conversation stays: a swap would clip it away and bring it back a ticker later
  // ⭐ (2026-12-01, ruling C) the room the studio asks for besides its column: the rule row above the chart
  // (`strip`) and, where the pane is too narrow for a column, the conversation sheet below the chart (`sheet`)
  const [studioRoom, setStudioRoom] = useState(null)
  const onStudioDockChange = useCallback((openNow, room) => {
    setStudioOpen(!!openNow)
    if (!openNow) setStudioRoom(null)
    else if (room && typeof room === 'object') {
      // ⭐ (2026-12-02) `column`: the width the member dragged the conversation to (remembered per member by the studio)
      const column = Number.isFinite(room.column) && room.column > 0 ? Math.round(room.column) : null
      setStudioRoom((prev) => (prev && prev.strip === room.strip && prev.sheet === room.sheet && prev.column === column
        ? prev : { strip: room.strip | 0, sheet: room.sheet | 0, column }))
    }
  }, [])
  // Timeframe/info collision measurement. The TF bar and the info row share one
  // flex-wrap row; when they don't fit on one line it WRAPS (info + holdings drop
  // to their own lines, stealing chart height). A width threshold can't see the
  // info row's real width, so we MEASURE the wrap and shrink to fit: first drop
  // timeframe buttons (furthest-from-active, into the ▾ menu) down to just the
  // active TF + ▾, then — only if it still wraps — abbreviate the info labels.
  // Both are monotonic within a given width/content and reset together when the
  // width or info content changes, so the loop converges and never oscillates.
  const tfBarRef = useRef(null)
  const shownTfCountRef = useRef(0)
  const [tfCap, setTfCap] = useState(99)
  const [infoForceAbbrev, setInfoForceAbbrev] = useState(false)
  // Identity-row (title · % change · session toggle · clock) collision. That row
  // is a fixed-height overflow:hidden nowrap flex, so it doesn't wrap — it CLIPS,
  // and the session buttons visually overlap the live % change. Its overflow point
  // depends on the live change width (a fixed px can't know it), so we measure
  // scrollWidth>clientWidth and shed in the owner's order: FIRST abbreviate the
  // session buttons (RTH / PRE|PM), THEN collapse the title to the ticker.
  const identityRef = useRef(null)
  const [sessionForceAbbrev, setSessionForceAbbrev] = useState(false)
  const [titleForceCollapse, setTitleForceCollapse] = useState(false)
  // ── One-row header ladder (owner 11-14) ── the /charts chart header stays ONE row at every
  // width and sheds in steps as the pane narrows: 1 the clock, 2 the company name → the ticker,
  // 3 the info labels → their abbreviations (Market Cap → MC), 4+ the timeframes fold one at a
  // time into the ▾ menu (the active one always stays), then the info fields, the date
  // navigator, the day change, RTH/PM and the symbol ▾. The window controls (⚙ · + · pop out ·
  // ✕) are NEVER shed — the right cluster does not shrink; the ticker ellipsizes last.
  const [rowLevel, setRowLevel] = useState(0)

  // Header customization (Chart Settings → Header). Title mode, visible timeframe
  // buttons, day-change, info stats, and the on-chart legend are all user-toggled.
  const hdr = chartCs.header
  // "Group only" theme view: the base ticker is hidden and the canvas shows a whole
  // theme/sector/industry, so the header stops naming the (invisible) ticker and names
  // the GROUP instead ("Memory & HBM"). One group → its name; several → a count.
  const _cmpGroups = [...new Set((chartCs.comparisonSymbols || []).filter(x => x && x.enabled && x.group).map(x => x.group))]
  const _themeViewLabel = (chartCs.compareHideBase && _cmpGroups.length)
    ? (_cmpGroups.length === 1 ? _cmpGroups[0] : `${_cmpGroups.length} groups`)
    : null
  // ⭐ (2026-11-29, zero shifts item 2) THE COMPANY NAME'S ROOM. A symbol whose name was not known at its first render here
  // (a first-ever symbol on this device: the `tmeta:` seed covers every repeat) keeps a fixed room for the name, empty
  // until it lands, for as long as it is shown: the row's fit (the ladder) is decided before the paint with that room in
  // it, and the name landing changes nothing. Only where the name is shown (titleMode both / name), never for a pair,
  // a breadth series, an economic series or a theme index view.
  // (review of #3350, A2) both ('TICKER (Name)') and the default company mode (the name IS the whole label)
  const nameShownMode = hdr.titleMode !== 'ticker'
  // (review of #3350, M3) decided per symbol AND title mode: a mode turned to both/company while the name is still missing
  // reserves its room then (not only at the next symbol)
  const nameReserveRef = useRef({ key: null, on: false })
  const nameReserveKey = `${sym}|${hdr.titleMode}`
  if (nameReserveRef.current.key !== nameReserveKey) nameReserveRef.current = { key: nameReserveKey, on: nameShownMode && !meta?.name && !isPair && !isRatio && !isDelisted }
  const nameReserved = nameReserveRef.current.on && nameShownMode && !isBreadthLike && !isEcon && !themeIdx.isIndex && !_themeViewLabel
  const headerLabel = _themeViewLabel
    ? _themeViewLabel
    : isBreadthLike
    ? `${breadthLikeSym} · ${breadthLikeName}`
    : isEcon
    ? (econName && econName !== econSym ? `${econName} · ${econSym}` : econSym)
    : themeIdx.isIndex
    ? indexLabel
    : hdr.titleMode === 'ticker'
      ? sym
      : hdr.titleMode === 'both'
        ? (companyName && companyName !== sym ? `${sym} (${companyName})` : sym)
        : companyName
  // Favorites row: any code (native or custom) rendered via tfLabel; the active TF
  // is always shown even if it isn't favorited (so a just-picked custom interval
  // stays visible). Falls back to the native set when the user has no favorites.
  // A host that passes `tfCodes` (Journal locking Daily/Weekly, etc.) REPLACES the
  // user's favorites outright — exactly those codes, no auto-add of the active tf,
  // no fallback to TF_ORDER. The host is choosing the set, not the user.
  // A breadth symbol has no intraday basis, so lock its TF bar to D/W/M (no overflow
  // escape to intraday) exactly like a host-supplied tfCodes lock. An explicit host
  // tfCodes still wins.
  const effTfCodes = Array.isArray(tfCodes) ? tfCodes : ((isBreadthLike || isEcon) ? breadthTfSet : null)
  // The /charts integrated header is ONE row at every width (owner 11-14).
  // ⭐⭐ (owner 2026-12-19) AND SO IS EVERY OTHER CHART PANE'S (a ticker popup, Options Flow, Dark Pool, the Journal, the
  // hub ...): the same row, in its own `.widgetIntegrated` header scope (`ownHeadScope`, below), at the same zoom.
  // mini keeps only its timeframe bar.
  // (a pane without a timeframe bar, e.g. the Terminal's description chart, still draws the same title row and look)
  const ownHeadScope = !slots?.identityDragClass && !mini
  const oneRowMode = !mini && showTfBar
  // Header size (owner 12-01): on the board the header is drawn zoomed by the chart's scale text size
  // (ChartsWorkspace.module.css --uhd-z), so every header fit below is keyed on the width in HEADER units: a bigger
  // header at the same pane width is a narrower row and re-fits (sheds timeframes / abbreviates) instead of overlapping.
  const headScale = clampHeaderScale((canvasCs?.textSize ?? 11) / 11)
  const fitWidth = paneWidth == null ? null
    : oneRowMode ? Math.round(paneWidth / uctHeaderZoom(headScale)) : paneWidth
  // The header scope's paint off /charts: the chart canvas's chrome (WidgetHost sets these on a board widget's frame) and
  // the header scale, so the row is drawn exactly as the board's chart header is.
  // (the canvas the chart DRAWS: canvasCs, the blob over the seed)
  const ownHeadCanvas = useMemo(() => (ownHeadScope ? chartTypeCanvasEntry(canvasCs, resolvedTheme) : null), [ownHeadScope, canvasCs, resolvedTheme])
  const ownHeadStyle = useMemo(() => (ownHeadScope ? { ...(chartHeaderStyleVars(ownHeadCanvas) || {}), '--uhd-s': String(headScale) } : null),
    [ownHeadScope, ownHeadCanvas, headScale])
  const visibleTfs = (() => {
    if (Array.isArray(effTfCodes)) return effTfCodes.map(c => [c, tfLabel(c)])
    const fav = Array.isArray(hdr.timeframes) ? hdr.timeframes : []
    const codes = fav.length ? [...fav] : [...TF_ORDER]
    if (tf && !codes.includes(tf)) codes.push(tf)
    // Always lowest→highest duration, so a newly-favorited 1m lands at the front,
    // not wherever it was added (1m before … before 1D before 1M).
    codes.sort((a, b) => tfSortKey(a) - tfSortKey(b))
    return codes.map(c => [c, tfLabel(c)])
  })()
  // Responsive header fit (drives the degradation ladder). The active code is
  // always kept when the TF bar thins; a host-locked `tfCodes` set is never
  // trimmed (the host chose exactly those). The title-collapse override applies
  // only to a real ticker label — a theme/breadth/group label is already compact.
  // All header degradation is measurement-driven (see the collision effects below):
  // tfCap thins the timeframe bar, infoForceAbbrev shortens the info labels, and the
  // identity-row states collapse the title / abbreviate the session buttons. A
  // host-locked tfCodes set is never trimmed.
  // One-row ladder steps (see rowLevel).
  const tfFoldable = Array.isArray(effTfCodes) ? 0 : Math.max(0, visibleTfs.length - 1)
  const L_TF = 4                                   // first timeframe fold
  const L_META = L_TF + tfFoldable                 // after the last fold
  const rowHideClock = oneRowMode && rowLevel >= 1
  const rowTicker = oneRowMode && rowLevel >= 2
  const rowAbbrev = oneRowMode && rowLevel >= 3
  const rowCap = oneRowMode && rowLevel >= L_TF ? Math.max(1, visibleTfs.length - (rowLevel - L_TF + 1)) : 99
  const rowHideMeta = oneRowMode && rowLevel >= L_META
  const rowHideChartType = oneRowMode && rowLevel >= L_META + 1   // the chart-type button (owner 11-15)
  const rowHideDateNav = oneRowMode && rowLevel >= L_META + 2
  const rowHideChange = oneRowMode && rowLevel >= L_META + 3
  const rowHideSession = oneRowMode && rowLevel >= L_META + 4
  const rowHideSymMenu = oneRowMode && rowLevel >= L_META + 5
  const ROW_LEVEL_MAX = L_META + 5
  const responsiveTfs = Array.isArray(effTfCodes)
    ? visibleTfs
    : trimTimeframes(visibleTfs, (isBreadthLike || isEcon) ? breadthTf : tf, oneRowMode ? rowCap : tfCap)
  shownTfCountRef.current = responsiveTfs.length
  const infoAbbrev = infoForceAbbrev || rowAbbrev
  const effHeaderLabel = exhibit ? identityLabel : (((titleForceCollapse || rowTicker) && !_themeViewLabel && !isBreadthLike && !isEcon && !themeIdx.isIndex)
    ? sym
    : headerLabel)
  const customTfs = Array.isArray(hdr.customTimeframes) ? hdr.customTimeframes : []
  const toggleTfFav = useCallback((code) => {
    const fav = Array.isArray(hdr.timeframes) ? hdr.timeframes : []
    patchHeader({ timeframes: fav.includes(code) ? fav.filter(c => c !== code) : [...fav, code] })
  }, [hdr.timeframes, patchHeader])
  const addCustomTf = useCallback((code) => {
    if (!customTfs.includes(code)) patchHeader({ customTimeframes: [...customTfs, code] })
    onTfChange?.(code)
  }, [customTfs, patchHeader, onTfChange])
  const removeCustomTf = useCallback((code) => {
    const fav = Array.isArray(hdr.timeframes) ? hdr.timeframes : []
    patchHeader({ customTimeframes: customTfs.filter(c => c !== code), timeframes: fav.filter(c => c !== code) })
  }, [customTfs, hdr.timeframes, patchHeader])
  // Per-item header color overrides (Chart Settings → Header → Show). Absent = the
  // item keeps its built-in color (see chartDefaults header.colors).
  const hdrColors = hdr.colors || {}
  // Built-in header inks when nothing is saved (owner 11-16): white title, the chart's own candle up / down colours
  // for the day change (headerDefaultColors.js; the Chart Settings swatches read the same authority).
  const _hdrInk = headerColors(chartCs, resolvedTheme)

  // Info Row (the member's header stats): the fields, their data and the items, in ONE hook that Multi chart cells share
  // (useHeaderStatItems.js). Each extra data source is fetched for THIS one symbol only when a field that needs it shows.
  const infoGate = !compact && !mini && showTfBar && liveFacts
  const { metaItems, shownCustomStats, onHeaderCustomStats, nextEarningsHintDate, customValues, statLabels } = useHeaderStatItems({
    sym, cs: chartCs, enabled: infoGate, isEcon: isEcon || isRatio, isFundLike, isDelisted, companyName,
    warmDelisted: infoGate && !(synthDailyOnly || exhibit),
  })

  // ── Wrap-fit measurement (drives tfCap / infoForceAbbrev declared above) ──
  // A signature of what occupies the row besides the timeframe buttons: the info
  // items by label+value LENGTH (never the values themselves, so a same-width live
  // tick doesn't reset the fit). A change here — or a pane resize — resets the
  // shrink so the row re-measures from the full timeframe set. Deliberately does
  // NOT depend on infoAbbrev/tfCap: those are OUR outputs, and keying the reset on
  // them would oscillate (abbreviate → narrower → reset → un-abbreviate → …).
  const infoSig = useMemo(
    // a stat's size / box changes its width too (headerStatStyle.js), so it is part of the fit signature
    () => metaItems.map((i) => `${i.label.length}:${String(i.value ?? '').length}${i.style ? `:${i.style.size || ''}${i.style.box ? 'b' : ''}` : ''}`).join(','),
    [metaItems],
  )
  useLayoutEffect(() => { setTfCap(99); setInfoForceAbbrev(false) }, [fitWidth, infoSig])
  useLayoutEffect(() => {
    if (oneRowMode || compact || mini || !showTfBar || Array.isArray(effTfCodes)) return
    const el = tfBarRef.current
    if (!el) return
    // The row is nowrap + overflow:hidden, so it stays ONE line and overflows instead
    // of wrapping. scrollWidth>clientWidth = content clipped → shed a timeframe (then
    // abbreviate info). Cascades synchronously before paint until it fits, so buttons
    // vanish with no reflow/jump. jsdom lays nothing out (both 0) ⇒ inert in tests.
    if (el.scrollWidth <= el.clientWidth + 1) return
    if (shownTfCountRef.current > 1) {
      setTfCap((c) => Math.max(1, Math.min(c, shownTfCountRef.current) - 1))
    } else if (!infoForceAbbrev && metaItems.length) {
      setInfoForceAbbrev(true)
    }
  }, [tfCap, infoForceAbbrev, fitWidth, infoSig, compact, mini, showTfBar, effTfCodes, metaItems.length])

  // Identity-row collision. Measured EVERY render (no dep array) so it also catches
  // the live %-change growing wide enough to touch the session buttons, not just
  // resizes. Sheds monotonically: session buttons first, then the title. The reset
  // below restores both when the pane widens or the symbol changes.
  // ⭐ (2026-11-21, the switch-task trace) still every render, but the layout read only when the row's TEXT, the
  // pane width or the shed steps moved since the last read (`rowFitSig`, no layout to compute); the same row at the
  // same width gives the same answer. Every ChartPane commit inside a switch forced a layout here.
  // ⛔ (2026-11-29, found by ChartPane.nameReserve N3) THE RESET RUNS FIRST, IN THIS SAME EFFECT. It was a separate effect
  // declared after this one, so on a mount (and on every width / label / symbol change) this read queued the first shed
  // step and the reset, in the same commit, queued "off" after it: the net state was unchanged, React rendered nothing,
  // and the read's signature was already taken, so a clipped row stayed clipped (until an unrelated change). Now a reset
  // that turns a step off returns, and the read runs on the render that shows the row unshed.
  const identityFitRef = useRef(null)
  const identityResetRef = useRef(null)
  useLayoutEffect(() => {
    const resetKey = `${fitWidth}|${headerLabel}|${sym}`
    if (identityResetRef.current !== resetKey) {
      identityResetRef.current = resetKey
      if (sessionForceAbbrev || titleForceCollapse) {
        setSessionForceAbbrev(false)
        setTitleForceCollapse(false)
        return
      }
    }
    if (mini || oneRowMode) return
    const el = identityRef.current
    if (!el) return
    const sig = `${fitWidth}|${sessionForceAbbrev ? 1 : 0}${titleForceCollapse ? 1 : 0}|${sym}|${effHeaderLabel}|${rowFitSig(el)}`
    if (identityFitRef.current === sig) return
    identityFitRef.current = sig
    if (el.scrollWidth <= el.clientWidth + 1) return
    if (!sessionForceAbbrev) setSessionForceAbbrev(true)
    else if (!titleForceCollapse) setTitleForceCollapse(true)
  })
  const ladderFitRef = useRef(null)
  // One-row ladder: when anything in the row is clipped (the row itself, or the timeframe
  // strip squeezed inside it), take one more step — synchronously, before paint, until it
  // fits. Narrowing keeps the steps already taken (it can only need more); widening resets to
  // the full row at once; a new symbol or different info re-fits from the full row only once
  // it has RESTED (useRowLadder: a scan never pays the climb). jsdom lays nothing out (every
  // width 0), so this is inert in tests.
  // (review of #3350, A2) where the name is SHOWN by the mode and its room is not reserved, a label change re-fits (a
  // rename); a reserved room is fixed-width, so the name landing in it needs none
  const ladderLabelKey = ladderLabelKeyOf(hdr.titleMode, nameReserved, headerLabel)
  const ladderContent = `${sym}|${hdr.titleMode}|${ladderLabelKey}|${infoSig}|${visibleTfs.length}`
  // ⚡ (2026-12-01, the owner's session: 3.9 s of forced layout in the ladder's frame callback, 7.4 s more in commits) the
  // layer this pane sits on (a double-buffer layer, a kept board): hidden, its header fit reads layout only in idle time,
  // or on the show, before the paint (useRowLadder `hiddenNow`)
  const ladderBoard = useLayerBoard()
  const [ladderHidden] = useState(() => () => boardHiddenNow(ladderBoard))
  // (2026-12-17) ...unless a decided typed name aims that layer (useDoubleBuffer `typedAimUntil`): read right after a frame
  const [ladderAimed] = useState(() => () => {
    const until = ladderBoard ? ladderBoard.typedAimUntil : null
    return Number.isFinite(until) && (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()) < until
  })
  // ⚡⚡ (2026-12-28, the press profile, design A, part 3) ...and a layer a list ROW aimed (a resting mouse, a press): its owed
  // fit is read in the task its chart drew the row in, so the click that shows it pays for no layout read (./earlyFit)
  const [ladderEarly] = useState(() => () => earlyFitNow(ladderBoard))
  // (review of #3350, A1) the EXACT width: a fit cached at 466 px must never answer for 465 (a 1 px clip); only the
  // start-level memory is bucketed
  const ladderSigNow = () => ladderClipSig(fitWidth, rowLevel, sym, effHeaderLabel, rowFitSig(identityRef.current), rowFitSig(tfBarRef.current))
  useRowLadder({
    hiddenNow: ladderHidden,
    aimedNow: ladderAimed,
    earlyNow: ladderEarly,
    subscribeVisibility: ladderBoard ? ladderBoard.subscribe : null,
    // (2026-11-29) not before the pane's width is read (the mount's own layout effect, below): a fit at an unknown width was
    // a whole climb of forced layouts thrown away by the measured one
    on: oneRowMode && fitWidth != null,
    width: fitWidth,
    // (2026-11-29, item 2) the SYMBOL and title mode, not the full label: a company name landing later is not new content
    // (its room is reserved, and at the ticker-only levels it is not even shown); a re-fit for it moved the row after paint
    content: ladderContent,
    level: rowLevel,
    setLevel: setRowLevel,
    max: ROW_LEVEL_MAX,
    startLevelFor: (w) => ladderFitAt(chartId, w, sym, hdr.titleMode),
    onSettled: (l, proved) => rememberLadderFit(chartId, fitWidth, l, sym, hdr.titleMode, proved, ladderContent),
    startProvedFor: (w) => ladderFitProvedAt(chartId, w, sym, hdr.titleMode, ladderContent),
    // ⚡ (2026-11-29) a new symbol's fit is read in the next frame, before paint, not inside the commit (useRowLadder)
    deferMeasure: true,
    // ...a SWITCH only (review of #3175): a live field's change reads at once, whatever task it commits in
    deferKey: `${sym}|${hdr.titleMode}`,
    // ⚡ (2026-12-02) ...and a timeframe press, for the read only: the strip's active button moves the row's signature, and
    // that read was a forced layout of the board inside the press's commit (useRowLadder `measureKey`)
    measureKey: `${sym}|${hdr.titleMode}|${tf}`,
    // (b) a symbol switch starts from the level this chart last fitted that symbol at (no climb from where it was)
    startOnKeyChange: true,
    // (b) the rested re-fit's futile step down (14 -> 13 clipped -> 14), 2-4 forced layouts ~1.8 s after every press (diag
    // 46329845263): remembered per (chart, content, width bucket), so the same row at the same width never re-tries it
    onDescentFailed: (l) => rememberFutileRefit(chartId, ladderContent, fitWidth, l),
    skipRefit: () => futileRefitAt(chartId, ladderContent, fitWidth) === rowLevel,
    // ⚡ (2026-12-23, R2a) the row the fit reads: a read deferred to the frame is also taken on its ResizeObserver delivery
    // when the commit was made inside a frame (useRowLadder's frame-phase safety net)
    fitEl: () => identityRef.current,
    // ...and a read whose answer is already known for this very row (the signature below) reads no layout: it is taken at
    // once, in the commit, as before
    clipKnown: () => {
      const sig = ladderSigNow()
      const last = ladderFitRef.current
      return (!!last && last.sig === sig) || ladderClipAt(chartId, sig) !== undefined
    },
    // ⛔ (2026-12-29) ...and whether the row is still the row the last read was taken on. The row holds leaves that render
    // by themselves and never commit this pane (ChartDayGain and its extended-hours box, ChartMarketClock): a quote
    // landing after a hidden pane's EARLY fit changed the row and owed no fit. The signature is the row's markup, no
    // layout; asked at the show of a pane fitted early (useRowLadder `rowMoved`), which then fits it again.
    rowMoved: () => { const last = ladderFitRef.current; return !!last && last.sig !== ladderSigNow() },
    isClipped: () => {
      // ⭐ (2026-11-21, the switch-task trace) the layout read only when the row's text, the timeframe strip's,
      // the width or the level moved since the last read; otherwise the last answer stands (it was taken on this
      // very row). This ran on every ChartPane render: 62-78 forced layouts over 8 switches on the owner's board.
      const row = identityRef.current
      const tf = tfBarRef.current
      const sig = ladderSigNow()
      const last = ladderFitRef.current
      if (last && last.sig === sig) return last.clipped
      // the same row on this chart before this pane mounted (`_ladderClips`): the answer it read stands
      const known = ladderClipAt(chartId, sig)
      if (known !== undefined) { ladderFitRef.current = { sig, clipped: known }; return known }
      const clipped = (el) => !!el && el.scrollWidth > el.clientWidth + 1
      const out = clipped(row) || (!!row && [...row.children].some(clipped)) || clipped(tf)
      // ⛔ (review of #6253, LOW-2) a row that is not laid out (its board went `display:none` before a deferred read's frame)
      // reads 0 > 0 + 1: "fits". Remembered, that answer outlived the board's return at the same width and left the header
      // clipped. It is never kept: the next read, on the row laid out again, measures it. (`checkVisibility`: false when the
      // row or an ancestor renders no box. Not `clientWidth === 0`: jsdom lays nothing out, so every rail's row is 0 wide,
      // and that read would add a layout read the rails count; jsdom has no `checkVisibility`, so its rows keep the memory.)
      if (row && typeof row.checkVisibility === 'function' && !row.checkVisibility()) return out
      ladderFitRef.current = { sig, clipped: out }
      rememberLadderClip(chartId, sig, out)
      return out
    },
  })

  // Chart-settings modal (opened by the gear, by StockChart's own settings entry
  // point, or imperatively by the host through the ref).
  const [settingsOpen, setSettingsOpen] = useState(false)
  // Optional section to reveal on open (e.g. 'watermark' from the right-click
  // "Adjust watermark"). Callers like onClick pass an event — ignore non-strings.
  const [settingsTarget, setSettingsTarget] = useState(null)
  // The control that opened the modal, so closing it puts focus BACK there. A
  // click hands us its event; WebKit does not focus a button on click, so the
  // modal cannot learn the gear from `document.activeElement` alone.
  const settingsOpenerRef = useRef(null)
  // (a door that opens on one row names its button beside it: focus goes back there when the window closes)
  const openSettings = useCallback((target = null, door = null) => {
    const opener = typeof target === 'string' ? door : target && typeof target === 'object' && target.currentTarget
    settingsOpenerRef.current = opener && typeof opener.focus === 'function' ? opener : null
    setSettingsTarget(typeof target === 'string' ? target : null)
    setSettingsOpen(true)
  }, [])

  // ── Clickable header stats (owner 11-17) ─────────────────────────────────────────────────────────────────────────
  // A click on a stat opens HeaderStatMenu: rename, value / label color, shaded box, size, remove, "+ Add a stat…",
  // "Header settings…". Every write goes through `patchHeader` into the SAME keys Chart Settings → Header & legend
  // edits (statLabels, colors, statStyle, fields). Only where this pane's settings are editable (the gear's rule).
  const statsEditable = !mini && !compact && !isEcon
  const [statMenu, setStatMenu] = useState(null)   // { key, el }
  const closeStatMenu = useCallback(() => setStatMenu(null), [])
  const onStatClick = useCallback((key, el) => setStatMenu((m) => (m && m.key === key ? null : { key, el })), [])
  const statMenuStat = useMemo(() => {
    if (!statMenu) return null
    const it = metaItems.find((i) => i.key === statMenu.key)
    if (!it) return null
    const cat = HEADER_STAT_BY_KEY[statMenu.key]
    const custom = isCustomStatKey(statMenu.key)
    const own = custom ? ((customValues && customValues[statMenu.key]?.label) || customStatFor(hdr, statMenu.key)?.name || 'Custom stat') : cat?.label
    const signed = custom ? !!customValues?.[statMenu.key]?.signed : !!cat?.signed
    const colorKey = custom ? statMenu.key : (cat?.colorKey || statMenu.key)
    const colors = hdr.colors || {}
    return {
      key: statMenu.key, label: own || it.label, rename: statLabels[statMenu.key] || null, value: it.value,
      signed, colorKey,
      valueColor: colors[colorKey] || null, defaultColor: (cat && cat.dflt) || it.color || null,
      valueColors: { pos: colors[`${colorKey}:pos`] || null, neg: colors[`${colorKey}:neg`] || null },
      defaultColors: { pos: SIGN_POS, neg: SIGN_NEG },
    }
  }, [statMenu, metaItems, customValues, hdr, statLabels])
  const statMenuLook = useMemo(() => (statMenu ? (statStylesFor(hdr)[statMenu.key] || {}) : {}), [statMenu, hdr])
  const statMenuKey = statMenu?.key
  const renameStat = useCallback((label) => {
    if (!statMenuKey) return
    patchHeader({ statLabels: withStatLabel(hdr, statMenuKey, label) })
  }, [statMenuKey, hdr, patchHeader])
  const colorStat = useCallback((colorKey, hex) => {
    const next = { ...(hdr.colors || {}) }
    if (hex) next[colorKey] = hex
    else delete next[colorKey]
    patchHeader({ colors: next })
  }, [hdr, patchHeader])
  const styleStat = useCallback((patch) => {
    if (!statMenuKey) return
    patchHeader({ statStyle: withHeaderStatStyle(hdr, statMenuKey, patch) })
  }, [statMenuKey, hdr, patchHeader])
  const removeStat = useCallback(() => {
    if (!statMenuKey) return
    const patch = headerStatTogglePatch(hdr, statMenuKey)
    if (Object.keys(patch).length) patchHeader(patch)
  }, [statMenuKey, hdr, patchHeader])
  // ⭐ UCT Agent (C1-127): read through refs by the imperative handle, so the Agent's door never goes stale:
  // is the dialog open NOW (the read-back), and does this pane show the gear at all (not mini)
  const settingsOpenRef = useRef(false)
  settingsOpenRef.current = settingsOpen
  const settingsDoorRef = useRef(false)
  settingsDoorRef.current = !mini
  // ⭐ A1.2 — the indicator Undo stack this pane's chart shares (StockChart toasts from it).
  // ONLY the Chart Settings modal's own edits are recorded here (and template applies, via
  // `applySettingsRecorded`); `applySettings` stays unrecorded. The Agent writes through
  // ChartWidget `api.agent.commit` → onOptsChange, never through this pane, and keeps its
  // own exact Undo.
  const historyUserId = useHistoryUserId()
  const indicatorHistoryKey = chartId ? `chart:${chartId}` : null
  const updateChartSettingsRef = useRef(null)
  const updateFromSettingsModal = useCallback((next) => {
    if (indicatorHistoryKey) {
      try {
        recordIndicatorChange(indicatorHistoryKey, chartCs, next, { userId: historyUserId, labelOf: indicatorLabelFor, origin: chartId })
      } catch { /* recording never blocks a write */ }
    }
    updateChartSettingsRef.current?.(next)
  }, [indicatorHistoryKey, chartCs, historyUserId, chartId])
  const updateChartSettings = useCallback((next) => {
    // Settings → Type on a breadth chart sets the BREADTH type (see persistActiveSettings).
    if (isBreadthLike && next && next.chartType) {
      writeActiveSettings({ ...next, breadthChartType: next.chartType,
                            chartType: chartCs.chartType || 'candles' })
      return
    }
    writeActiveSettings(next)
  }, [isBreadthLike, writeActiveSettings, chartCs.chartType])
  updateChartSettingsRef.current = updateChartSettings

  // ─── THE TOOLBAR'S IMPERATIVE API, HELD BY THE PANE ───────────────────────
  //
  // The settings modal below is a SIBLING of `<StockChart>`, not a child of its
  // toolbar — so "New Formula" in the Indicators tab has no way to reach the one
  // mounted `BuilderSheet` except through the API `StockChart` publishes into a
  // host-supplied ref.
  //
  // ⛔ AND IT MUST NOT STEAL A HOST'S REF. `MobileChartsApp` passes its OWN
  // `toolbarApiRef` through `stockChartProps` and drives the phone ƒx sheet, the
  // draw bar and the share-snapshot button off it. `StockChart` publishes by
  // plain assignment (`toolbarApiRef.current = {…}`) into whichever single ref it
  // is handed, so passing ours in its place would leave all three of those dead.
  // This object fans that ONE assignment out to both.
  const paneToolbarApi = useRef(null)
  const hostToolbarApiRef = stockChartProps?.toolbarApiRef || null
  const toolbarApiRef = useMemo(() => ({
    get current() { return paneToolbarApi.current },
    set current(v) {
      paneToolbarApi.current = v
      if (hostToolbarApiRef) hostToolbarApiRef.current = v
    },
  }), [hostToolbarApiRef])

  /** Chart Settings → Indicators → "New Formula".
   *
   *  ⛔ IT CLOSES THE MODAL FIRST, DELIBERATELY. `BuilderSheet` is a `Sheet`, and
   *  `Sheet` installs a body-scroll lock plus an Escape handler that calls
   *  `stopPropagation()`, while the settings modal installs its own Escape
   *  handler on `window`. Two open at once means one Escape closes the wrong
   *  surface and the scroll lock is restored by whichever unmounts last — the
   *  same hazard, and the same answer, as the library dialog closing itself
   *  before it opens the builder. The builder is a full authoring surface with
   *  seven tabs; it wants the room anyway. */
  // ⭐ UCT SIGNATURE R2 — `opts.description` (Indicators → "Build “…” with the UCT Agent") is
  // pre-filled into the builder's start view, never sent.
  const openFormulaBuilder = useCallback((opts = null) => {
    setSettingsOpen(false)
    try { paneToolbarApi.current?.openFormulaBuilder?.(opts && typeof opts.description === 'string' ? { description: opts.description } : undefined) } catch { /* noop */ }
  }, [])
  /** Chart Settings → Indicators → "Or  Paste a TradingView script · Start from a picture · Write a
   *  formula": the builder opened on that door ('pine' | 'image' | 'formula'). The modal closes first. */
  const openBuilderDoor = useCallback((door) => {
    setSettingsOpen(false)
    try { paneToolbarApi.current?.openIndicatorDoor?.(door) } catch { /* noop */ }
  }, [])
  /** Chart Settings → Indicators → "+ Create Indicator" (P2 Track B). The modal
   *  closes first — the studio docks beside the chart, and two surfaces holding
   *  Escape would be the same hazard `openFormulaBuilder` describes. */
  const openCreateIndicator = useCallback((opts = null) => {
    setSettingsOpen(false)
    // The Indicators window's plain-words box hands over what was typed: it opens the studio
    // with the request PREFILLED. ⭐ 2026-11-16: when the member submitted the box itself (Enter,
    // or one of its examples) the words are SENT as the first turn; a search's words handed over
    // by "Describe it instead" are only placed in the box.
    const seed = opts && typeof opts.seed === 'string' ? opts.seed : ''
    try {
      if (seed) paneToolbarApi.current?.openCreateIndicatorFor?.(sendSeedFrom(opts) ? { seed, send: true } : { seed })
      else paneToolbarApi.current?.openCreateIndicator?.()
    } catch { /* noop */ }
  }, [])
  /** ⭐ PHASE 4 — THE DEFINITION'S OWN DOORS for Chart Settings → Indicators: the
   *  same toolbar calls the legend menu makes. The modal closes first (one surface
   *  holding Escape at a time — the hazard `openFormulaBuilder` describes). */
  /** ⭐ UCT RS Phase 4 (4-11) — Chart Settings → Indicators' FIRST add of a toured
   *  definition (the indicator's first-add tour, unit 4-05).
   *
   *  ⛔ HELD UNTIL THE MODAL CLOSES, NOT OPENED UNDER IT, AND THE MODAL IS NOT
   *  CLOSED FOR IT. This door's own flow is "search → add → see it land → edit it":
   *  the new row's Inspector takes the right column so the member configures what
   *  they just added, and closing the modal on the add would take that step away.
   *  The tour describes the PANE on the chart, which the modal covers, so it waits:
   *  the moment the member closes Chart Settings, the chart's own handler gets the
   *  definition and applies its own rules (seen, claimed, nothing open over the
   *  chart; a removed instance never derives a chip, so no tour). The newest add
   *  wins; one tour per close. */
  const pendingTourRef = useRef(null)
  const onSettingsFirstAdd = useCallback((defId) => { pendingTourRef.current = defId || null }, [])
  useEffect(() => {
    if (settingsOpen || !pendingTourRef.current) return
    const defId = pendingTourRef.current
    pendingTourRef.current = null
    try { paneToolbarApi.current?.indicatorFirstAdd?.(defId) } catch { /* noop */ }
  }, [settingsOpen])
  const definitionDoors = useMemo(() => ({
    canModify: () => { try { return !!paneToolbarApi.current?.canModifyWithIntelligence?.() } catch { return false } },
    // ⭐⭐ (2026-12-02) `seed`: the inspector's plain-words bar — the studio opens on this definition and SENDS the words;
    // Chart Settings closes only when they were placed (`modifyDoor.js`)
    modify: (defId, opts = null) => modifyDefinition(paneToolbarApi.current, defId, opts, () => setSettingsOpen(false)),
    editFormula: (defId) => { setSettingsOpen(false); try { return paneToolbarApi.current?.openFormulaEditor?.({ defId }) ?? false } catch { return false } },
    customCopy: async (def, inputs) => {
      setSettingsOpen(false)
      try { return (await paneToolbarApi.current?.createCustomCopy?.({ def, inputs })) ?? { ok: false } } catch { return { ok: false } }
    },
    // ⭐ (2026-12-29) the chart's own alert form on this saved indicator (the receipt's "Set an alert", for one saved
    // any time ago). The window closes only when the form opened: false means it is not on this chart, and the row
    // says so where the member is looking.
    setAlert: (defId) => {
      let opened = false
      try { opened = !!paneToolbarApi.current?.openAlertsOnDefinition?.(defId) } catch { opened = false }
      if (opened) setSettingsOpen(false)
      return opened
    },
  }), [])
  // User-saved custom colors, shared across every picker in the settings modal.
  const savedColors = useMemo(() => {
    try {
      const raw = prefs.chart_saved_colors
      const arr = typeof raw === 'string' ? JSON.parse(raw) : raw
      return Array.isArray(arr) ? arr : []
    } catch { return [] }
  }, [prefs.chart_saved_colors])
  const saveColor = useCallback((hex) => {
    if (!hex) return
    const h = String(hex).toLowerCase()
    const next = [h, ...savedColors.filter(c => String(c).toLowerCase() !== h)].slice(0, 24)
    setPref('chart_saved_colors', JSON.stringify(next))
  }, [savedColors, setPref])
  const deleteColor = useCallback((hex) => {
    const h = String(hex).toLowerCase()
    setPref('chart_saved_colors', JSON.stringify(savedColors.filter(c => String(c).toLowerCase() !== h)))
  }, [savedColors, setPref])

  // Volume-pane height persists per-user across every chart surface (paneLook.js reads
  // it, default 12%), so dragging the price/volume separator sticks across ticker
  // changes + refresh.
  const volSaveTimerRef = useRef(null)
  const handleVolPaneResize = useCallback((pct) => {
    if (volSaveTimerRef.current) clearTimeout(volSaveTimerRef.current)
    volSaveTimerRef.current = setTimeout(() => setPref('charts_vol_pane_pct', String(pct)), 400)
  }, [setPref])

  const searchRef = useRef(null)
  const focusableRef = useRef(null)
  const focusFront = useContext(LayerFrontFocusContext)
  // ⭐ 2026-11-18 — WHEN THE STAT MENU CLOSES, FOCUS RETURNS TO THE CHART, the rule this pane keeps for
  // every chart menu ("so type-to-search works immediately — else the first keypress hits a global
  // drawing-tool hotkey, not the search"). A stat is a focusable button since 11-17, and the menu
  // hands focus back to its stat on Escape. Measured on production: with focus left there, `t` armed
  // the trendline tool and `a` the arrow tool (a crosshair on the chart), where the same key on the
  // chart opens ticker search. So a member who restyled a stat and then typed a ticker got drawing
  // tools. Runs AFTER the menu's own focus return (this effect commits later than its handler).
  // ⛔ Only when focus was left on the stat, inside the menu that just went away, or nowhere: a
  // control the member pressed elsewhere keeps it, and so does Chart Settings when "Add a stat…" or
  // "Header settings…" opened it in the same step (it holds the focus by then; the rail checks the
  // chart is never even asked).
  const statMenuAnchorRef = useRef(null)
  useEffect(() => {
    if (statMenu) { statMenuAnchorRef.current = statMenu.el; return }
    const stat = statMenuAnchorRef.current
    statMenuAnchorRef.current = null
    if (!stat) return
    const doc = stat.ownerDocument || document
    const at = doc.activeElement
    if (!at || at === doc.body || !at.isConnected || at === stat || stat.contains(at)) {
      focusableRef.current?.focus({ preventScroll: true })
    }
  }, [statMenu])
  // ResizeObserver wiring for the responsive header fit (paneRef/paneWidth are
  // declared higher up — before the header computation that reads paneWidth).
  // ⚡ (2026-11-29, the cold first open: lane diag 46332266956) THE FIRST WIDTH IS READ IN THE MOUNT COMMIT, a layout
  // effect. It was a passive effect: the pane painted its header at the unmeasured full row, then the width landed in a
  // later task and the ladder climbed (up to ~14 renders, each with a 13-20 ms forced layout) AFTER that paint: the header
  // jumped on every cold open. A state set in a layout effect renders synchronously, before the paint, so the ladder's
  // start and its whole fit run in the mount's own commit chain and the first painted level is the final one (rail:
  // ChartPane.widthBeforePaint.test.jsx). The read is the CONTENT box, as the observer's `contentRect` (the first callback
  // then changes nothing): the border box minus borders and padding.
  useLayoutEffect(() => {
    const el = paneRef.current
    if (!el) return undefined
    const apply = (w) => setPaneWidth((prev) => (prev != null && Math.abs(prev - w) < 2 ? prev : Math.round(w)))
    const applyOuter = () => {
      const w = Math.round(el.getBoundingClientRect().width)
      setPaneOuterWidth((prev) => (prev != null && Math.abs(prev - w) < 2 ? prev : w))
    }
    const contentWidth = () => {
      const r = el.getBoundingClientRect().width
      let edge = 0
      try {
        const cs = getComputedStyle(el)
        for (const k of ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth']) edge += parseFloat(cs[k]) || 0
      } catch { /* the border box, as before */ }
      return Math.max(0, r - edge)
    }
    apply(contentWidth())
    applyOuter()
    if (typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver((entries) => {
      const cr = entries[0]?.contentRect
      if (cr) apply(cr.width)
      applyOuter()
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // Last visible time-range StockChart reported (time-space {from,to}; LWC
  // time values — unix seconds intraday, business-day objects/strings on
  // D/W/M). Read on demand by ref.getViewState() so a capture ("send this
  // chart to the journal exactly as shown") can freeze the window the user
  // was actually looking at.
  const viewRangeRef = useRef(null)
  const spokenRef = useRef(null)   // ChartSpokenSummary's poke: a range report or a new bar count re-reads the summary
  // StockChart publishes its imperative date-nav API here (Time Navigator box).
  const dateNavApiRef = useRef(null)

  // Null-safe for the TF BAR only. StockChart keeps the raw prop: several of its
  // behaviors key off whether an onTfChange exists at all, and a surface that
  // omits it is saying "this chart's timeframe is not the user's to change".
  // (2026-12-09) the press is timed to the chart's first paint of `code` (the switch-speed report's `tf` trigger); a press of
  // the timeframe already shown changes nothing and is not timed
  // (review of #4441) timed only where the chart draws the code pressed, verbatim: StockChart records its paints under
  // `effectiveTf`, which is `tf` itself, custom codes ('120', '240', '45') included. A breadth, indicator-series, economic
  // or theme-index pane draws another series' timeframe (synthDailyOnly): not timed.
  const tfTimedRef = useRef(null)
  tfTimedRef.current = synthDailyOnly ? null : tf
  const handleTf = useCallback((code) => {
    if (onTfChange && tfTimedRef.current != null && String(code) !== String(tfTimedRef.current)) noteTfPress(paintMemberRef.current, code)
    onTfChange?.(code)
  }, [onTfChange])
  // (follow-up of #3033) the chart holds the previous frame after a press: the pressed button shows it is pending
  const [tfPending, setTfPending] = useState(false)

  // Single ticker-change handler — every path (search dropdown pick, typed
  // submit, StockChart's own onSymbolChange, a host control routed through
  // ref.changeSymbol) goes through this. After the sym updates we refocus the
  // chart container so the user can immediately start typing again for the next
  // ticker without re-clicking the chart.
  // ⭐ (review of #2932) IN A DOUBLE-BUFFERED WIDGET THE CHANGE CAN FLIP THE LAYERS: this pane is then the hidden,
  // INERT old front by the time the frame runs, its focus() a no-op, and the keys would reach nothing until a click.
  // The pane shown now takes the focus instead (chart/useDoubleBuffer.js focusFront, through chart/layerPaint.js).
  const handleSymbolChange = useCallback((s) => {
    if (!s) return
    onSymbolChange?.(s)
    requestAnimationFrame(() => {
      const el = focusableRef.current
      if (focusFront && el?.closest?.(HIDDEN_LAYER_SELECTOR)) focusFront()
      else el?.focus({ preventScroll: true })
    })
  }, [onSymbolChange, focusFront])
  // The header's search (a ticker typed and entered, or one of its results picked): the same handler, with the
  // switch-speed instrument told the switch was TYPED (lib/switchSpeed.js: a picked result is a pointer event, and
  // the event alone would file it under `click`). Set, switch, cleared: one task.
  // (review of #3723, B; one mechanism since #3719) a search closing BECAUSE a ticker was chosen keeps the typed next
  // symbol: the SEARCH says so on its close (`selected`, to handleTypedCandidates and handleTypedLocal alike).
  const handleSearchedSymbol = useCallback((s) => {
    try { noteOpened(s) } catch { /* the member's history is a ranking aid only */ }
    hintSwitchTrigger(TRIGGER_TYPED)
    try { handleSymbolChange(s) } finally { hintSwitchTrigger(-1) }
  }, [handleSymbolChange])
  // Type-to-search: start fetching the typed D/W/M symbol before Enter (warmTypedSymbol).
  // P3-S1: the chart's own source warms (chart/barStoreSwitch.js). The store's typed warm never
  // answers 'stale-answer' (a late answer is merged by the reducer) — and nothing here reads it.
  // ⭐ (2026-11-23, the typed ticker) ...and its HOST is told the same settled text: on /charts, ChartWidget starts the
  // linked group's device reads then (pages/charts/widgets/typedIntentPrime.js), so Enter finds the copies in and can
  // show the ticker in its own task, as a list pick does. A host that throws never breaks this chart's warm.
  const hostTypedIntentRef = useRef(onTypedIntent)
  hostTypedIntentRef.current = onTypedIntent
  // (review of #2624, 2d) ...and the linked charts' timeframes: the warm tells the server-columns warmers about each of
  // them too, at the moment it knows the text is a ticker (data/barStore/prefetch _tellTyped)
  const typedTfsRef = useRef(typedIntentTfs)
  typedTfsRef.current = typedIntentTfs
  // ⭐ (2026-11-26, typed vs arrow) ...and once that warm has settled (the ticker's bars are in the store, or were already),
  // the typed ticker is named the NEXT symbol of the one this chart shows (neighborFrames.publishTypedNext): the charts on
  // it prepare its frame in idle time, as they prepare a list's next row, and Enter finds it instead of deriving it in the
  // key task. Only the newest text names anything; a prefix ('unknown') clears it. Store charts only (the preparer reads it).
  // (review of #2868) ...and only once the warm's LAKE JOIN has landed (storeLakeJoined): the join replaces the key's rows
  // with a new array 30-400 ms after the warm settles, and a frame prepared on the rows before it is filed under an array
  // Enter no longer reads. Nothing is named for a chart that has moved to another symbol meanwhile.
  const symRef = useRef(chartSym)
  symRef.current = chartSym
  const typedNextRef = useRef(null)   // { s, center, at }: the newest typed intent
  const typedSettleRef = useRef(0)     // (review of #4769) the newest intent's settled name (handleTypedIntent)
  useEffect(() => () => { clearTimeout(typedSettleRef.current) }, [])
  // ⭐⭐ (2026-11-27, owner: "close to 30MS for everything always") ...OR AT ONCE, when the warm's rows already COVER the
  // view (paintLog viewNeed, the switch's own rule). The double buffer's shadow takes the typed next symbol from here
  // (useDoubleBuffer retargets on publishTypedNext) and Enter flips to it in the key's task; waiting for the lake join
  // (30-400 ms more) left Enter before the shadow had even mounted. A short copy still waits for the join; the join that
  // lands later behind the left edge re-renders the shadow in idle time, and the flip proves its bars are the store's NOW.
  const paintMember = useContext(PaintMemberContext)
  const paintMemberRef = useRef(paintMember)
  paintMemberRef.current = paintMember
  // ⭐ (2026-12-02, zero-network item 1) THE DEVICE LANE OF THE TYPED TEXT (../typedLocal): on every text change, with no
  // pause, the top three completions are read from the device store (no network), and the top one is named this chart's
  // typed next symbol as soon as its device copy paints and covers the view: its hidden pane starts a keystroke before
  // the candidate pool's 70 ms pause and its fetches would have named it. Only where the device store is on; never at a
  // member date on an intraday chart (that view reads a window key the device does not hold).
  const typedLocalRef = useRef(null)
  if (!typedLocalRef.current) {
    typedLocalRef.current = createTypedLocal({
      deviceWarm: storeDeviceWarm, devicePaints: storeDevicePaints,
      // (2026-12-11) ...or the copy the store holds is one the switch paints (a saved copy, an answer: prefetch.heldPaints)
      heldPaints: storeHeldPaints,
      // the second and third names: the device client's BACKGROUND lane. Through prefetch.deviceWarm, which hydrates a
      // key the registry does not hold BEFORE the device read makes its entry (review of #3723, A: going to
      // persist.refreshDevice directly made an empty entry that hid a deep memory copy from Enter's decision)
      deviceWarmBackground: (s, tf, o) => storeDeviceWarm(s, tf, { ...o, background: true }),
      // one name, never one that is already the typed next symbol (the pool lane names the pair: typedLocal.js)
      // (2026-12-17, ../typedLocal typedDecided) a decided name says so (useDoubleBuffer: its layers draw on a busy page too)
      publish: (c, typed, o) => publishTypedLocal(c, typed, { publish: publishTypedNext, topOf: typedNextFor, decided: o?.decided === true, decidedOf: (x) => typedNextDecided(x) }),
      // (2026-12-17, ../typedLocal typedPredicted) the name the member is most likely still typing: the device client's cache only
      deviceAhead: storeDeviceAhead,
    })
  }
  const tellHostRef = useRef(null)     // (tellHost, below) the decided device-lane name's linked reads
  const tailExactRef = useRef(null)    // (tailExact, below) ...and the likeliest name's switch tails and live stream
  // ⛔ THE NEWEST TYPED TEXT'S TOP NAME, WHICHEVER LANE TOLD IT (review of #3723, F3): the device lane and the settled-text
  // lane both stamp it, and both drop a publish whose name is not the newest. Without it an OLDER settled-text warm
  // resolving after the device lane named the newer text published the older name again (a wasted urgent draw).
  const typedTextRef = useRef(null)   // { top, at }
  const handleTypedLocal = useCallback((list, opts) => {
    // the search closed or unmounted: nothing pending names anything, and this lane's name is withdrawn (F1)...
    // ⛔ ...UNLESS IT CLOSED ON A CHOICE (review of #3723, B; `selected`, told by the search): the name stays for the
    // switch that is under way.
    if (list == null) {
      typedLocalRef.current.end(opts?.selected ? {} : { withdraw: true, standing: typedNextFor })
      return
    }
    let dated = null
    try { dated = viewWindowOfMemberDate(memberViewDate(paintMemberRef.current), effectiveTf) } catch { dated = null }
    if (dated) return
    const center = symRef.current
    const tf = effectiveTf
    const ext = extOnRef.current
    const topU = String((Array.isArray(list) ? list : []).find((x) => x && String(x).toUpperCase() !== String(center || '').toUpperCase()) || '').toUpperCase()
    // (2026-12-11) ...and a text with no completions (`[]`: emptied) is the newest text too: nothing older is named after it
    if (topU || (Array.isArray(list) && !list.length)) typedTextRef.current = { top: topU, at: Date.now() }
    // ⭐ (2026-12-17, ../typedLocal typedDecided) A DECIDED TOP's linked charts read their own keys NOW (the host's device reads,
    // tellHost: told once per name), so every layer the name re-targets holds its rows when it is named, not after Enter
    const decided = opts?.decided === true && !!topU
    // ⭐ (2026-12-17, the slow-PC typed sweeps: the decided name was told when ITS chart's copy landed, its layers re-targeted in
    // that task, and the linked 60m chart's copy, read a keystroke later, landed 250-450 ms after it, past Enter) ...AND THE NAME
    // WAITS FOR THOSE READS (`linkedRead`, bounded: ../typedLocal TYPED_LINKED_WAIT_MS), so every layer it re-targets draws
    // the name in that one task
    let linkedRead
    if (decided) { try { linkedRead = tellHostRef.current?.(topU) } catch { linkedRead = undefined } }
    // (../typedLocal typedPredicted) the guess is read at this chart's timeframe and the linked charts' (their reads at Enter)
    const ahead = !decided && typeof opts?.ahead === 'string' ? opts.ahead : null
    // (2026-12-17) the linked charts' timeframes go with every text: an undecided top is read there too, into the device's
    // cache only, so the name decided at a later key finds the linked copies held (../typedLocal report)
    typedLocalRef.current.report(list, {
      center, tf, showExtended: ext, decided, ahead, alsoTfs: typedTfsRef.current, linkedRead,
      covers: (s) => {
        const need = viewNeed(paintMemberRef.current, tf)
        const rows = storeHeldRows(s, tf, { showExtended: ext, upTo: need }) || 0
        // ⭐ (2026-12-21, the mixed-load diag pass: 8 of 47 typed names refused 'covers' with a device copy that painted, every
        // one a W / M pane, MRVL JPM ARM VZ: a monthly series of a 1990s listing is shorter than any view) ...OR NOTHING MORE IS
        // COMING for it: the flip's own exemption (../shadowWhole, useDoubleBuffer 'shadow-short'), never a looser one. A
        // short set whose deep history is still due, failed or was shed is not named.
        return rows >= need || (rows > 0 && shadowWhole({ sym: s, tf, ext }))
      },
      // the same chart symbol, and this is still the newest typed text's top name on either lane
      live: (top) => symRef.current === center && typedTextRef.current?.top === String(top).toUpperCase(),
      standing: typedNextFor,
    })
    // ⭐⭐ (2026-12-29) ...and the name the text is most likely on its way to asks its switch tails and goes on the live stream with
    // the key, a letter or two before Enter (../typedLocal typedLikely)
    const likely = typedLikely(list, opts, center)
    // (2026-12-30) the other tickers the text may be share its live connection (../typedLocal typedOthers)
    if (likely) tailExactRef.current?.(likely, true, typedOthers(list, likely, center))
  }, [effectiveTf])
  // ⭐ (2026-12-30, live, a browser without the device store: a touch screen, a narrow window) THERE THE GUESS IS ALL THIS LANE CARRIES.
  // Without it A, AA and AAP each took one of the three connections two seconds give (lib/streamRebuildDelay), and AAPL's own
  // left 60 ms before Enter. ⛔ No copy of the device is read, no linked read asked, no name given.
  const handleTypedGuess = useCallback((list, opts) => {
    let dated = null
    try { dated = viewWindowOfMemberDate(memberViewDate(paintMemberRef.current), effectiveTf) } catch { dated = null }
    const likely = dated ? null : typedLikely(list, opts, symRef.current)
    if (likely) tailExactRef.current?.(likely, true, typedOthers(list, likely, symRef.current))
  }, [effectiveTf])
  useEffect(() => { typedLocalRef.current?.end() }, [chartSym, effectiveTf])
  useEffect(() => () => { typedLocalRef.current?.end({ withdraw: true, standing: typedNextFor }) }, [])
  // ⭐ (2026-12-10, linked charts) THE HOST'S READS START WHEN THE TEXT IS A TICKER (SymbolSearch onTypedExact, 40 ms), not at
  // the fetch lane's pause (70 ms): the host reads the DEVICE only (primeTypedIntent), one read per linked chart. Whichever
  // lane tells it first, a name is told ONCE: the same reads are not asked again.
  // (2026-12-17) ...and hands back the host's reads (a promise settled once every linked chart's read has: typedIntentPrime),
  // the same one for a name told again: the device lane's decided name waits for them (../typedLocal `linkedRead`)
  const hostToldRef = useRef(null)   // { s, center, at, reads }
  const tellHost = useCallback((s) => {
    const u = String(s || '').toUpperCase()
    const p = hostToldRef.current
    if (p && p.s === u && p.center === symRef.current && Date.now() - p.at < TYPED_INTENT_SAME_MS) return p.reads
    const told = { s: u, center: symRef.current, at: Date.now(), reads: undefined }
    hostToldRef.current = told
    try { told.reads = hostTypedIntentRef.current?.(s) } catch { /* a warm never breaks search */ }
    return told.reads
  }, [])
  tellHostRef.current = tellHost
  // ⭐⭐ (2026-12-14, the live pre-market sweep 08:05-08:30 ET: 81 of 89 typed switches over 60 ms, each racing its own
  // `since=` tail) THE SWITCH TAILS LEAVE WHEN THE TEXT IS A TICKER: this chart's key and, through the host (ChartWidget
  // onTypedTail), every linked chart's, without waiting for the origin gate (prefetch.tailAhead: a copy behind the clock
  // only, in a running session; the prepare at Enter joins the request or finds its answer held). Told by the exact lanes
  // only (SymbolSearch `meta.exact`, onTypedExact); a newer text abandons
  // the older one's tails. Nothing at a member date (a window key), nothing for the legacy source.
  // ⭐⭐ (2026-12-29, live: a typed ticker's current candle came 67-500 ms after Enter) `guess`: the ticker the text is most likely on
  // its way to (handleTypedLocal), on a lane of its own, so the tickers typed through on the way (AA, AAP) leave it be.
  const hostTypedTailRef = useRef(onTypedTail)
  hostTypedTailRef.current = onTypedTail
  const tailTfRef = useRef(effectiveTf)
  tailTfRef.current = effectiveTf
  // `others`: the names told with the likeliest one, right before its own asks (prefetch typedBeside)
  const tailExact = useCallback((s, guess = false, others = null) => {
    if (!BARSTORE || !s) return
    const tf = tailTfRef.current
    try {
      if (others) storeTypedBeside(s, others)
      if (!_typedViewWindow(paintMemberRef.current, tf)) {
        Promise.resolve(storeTailAhead(s, tf, { showExtended: extOnRef.current, lane: guess ? 'guess' : 'typed' })).catch(() => {})
      }
    } catch { /* a warm never breaks search */ }
    try { hostTypedTailRef.current?.(s, guess) } catch { /* a warm never breaks search */ }
  }, [])
  tailExactRef.current = tailExact
  // ⚡⚡ (2026-12-30, a member: "every time i switch to new chart on intraday timeframe there is a little lag in loading the current
  // price") THE MOUSE IS ON THE TIMEFRAME BUTTONS (ChartTfBar `onTfsNear`): the ticker on show goes on the live stream at each of them,
  // so the one pressed opens with its current candle (prefetch tfsAhead). Nothing in a replay, at a past date, or for what has no live
  // stream of its own (a ratio, a theme index, breadth and economic series).
  const nearRef = useRef(null)
  nearRef.current = (isRatio || synthDailyOnly || stockChartProps?.replayCutoff) ? null
    : { sym, ext: isPairShaped(sym) || stockChartProps?.forceExtendedHours === true || !!extHoursOn }   // (as StockChart draws it)
  const tfsNear = useCallback((codes) => {
    const on = nearRef.current
    if (!BARSTORE || !on?.sym) return
    try {
      storeTfsAhead(on.sym, codes.filter((c) => !_typedViewWindow(paintMemberRef.current, c)), { showExtended: on.ext })
    } catch { /* a warm never breaks the chart */ }
  }, [])
  const handleTypedExact = useCallback((s) => { tellHost(s); tailExact(s) }, [tellHost, tailExact])
  // `meta.originGate` (2026-12-11, SymbolSearch): the text having held; the warm's origin asks wait for it (prefetch warmTypedSymbol)
  // `meta.exact` (2026-12-14, SymbolSearch): the text IS this ticker (not a completion): its switch tails leave now (tailExact)
  const handleTypedIntent = useCallback((s, meta) => {
    const originGate = meta && meta.originGate ? meta.originGate : null
    const exact = !!meta && meta.exact === true
    // (2026-12-17, ../typedLocal typedDecided) nothing the member can still type makes another ticker of this text: no hold
    const decided = !!meta && meta.decided === true
    // (2026-11-28, plan 1.4) the same text told twice (the candidate pool's top one, then the search's own exact or unique
    // match) is ONE intent: the second call would replace the first's pending hidden-pane decision with a slower one
    const cur = typedNextRef.current
    const typedU = String(s || '').toUpperCase()
    if (typedU) typedTextRef.current = { top: typedU, at: Date.now() }
    // (review of #2979) ...on the same timeframe: a re-type after a timeframe change is a new key, warmed again
    // (2026-12-11) ...for the same text: a text typed through and back carries a new origin gate
    // (2026-12-14) ...the intent told first (the candidate pool's top, the same text and gate) was not marked exact: the tails
    // still leave now
    if (cur && cur.s === typedU && cur.tf === effectiveTf && cur.center === symRef.current && cur.gate === originGate && Date.now() - cur.at < TYPED_INTENT_SAME_MS) { if (exact) tailExact(s); return }
    // (review of #2934, B1) the typed key and its linked keys ask the rows this chart's view will draw (D/W/M: a cover page)
    let cover = 0
    // (date-flip item 3) at a member date a D/W/M view needs the rows back through the date (paintLog viewNeed with the
    // timeframe): the typed warm asks that depth, so the deep history is joining while the member still types
    try { cover = viewNeed(paintMemberRef.current, effectiveTf) } catch { cover = 0 }
    const warm = BARSTORE
      ? storeWarmTypedSymbol(s, effectiveTf, { alsoTfs: typedTfsRef.current, cover, viewWindow: _typedViewWindow(paintMemberRef.current, effectiveTf), showExtended: extOnRef.current, originGate })
      : legacyWarmTypedSymbol(s, effectiveTf, { alsoTfs: typedTfsRef.current })
    if (BARSTORE && overnightOnRef.current) warmOvernight(s, effectiveTf)
    const hostReads = tellHost(s)
    // (after the chart's own warm and the host's device reads: their reads of the keys are the ones the tails wait for)
    if (exact) tailExact(s)
    if (!BARSTORE) return
    // ⭐ (2026-12-09, members' field data: `daily-hold` 2 of 24 within 60 ms) A D/W/M CHART RUNS ENTER'S OWN PREPARE NOW, for
    // the same text, at the view's cover and on Enter's key (the handoff names no session for D/W/M): Enter then finds answered rows covering the view and the deep join settled, and
    // shows it at once instead of holding on that prepare (prefetch prepareTypedDaily: one per symbol, the newest name
    // aborts the older one's; a text no authority calls a ticker asks nothing)
    if (effectiveTf === 'D' || effectiveTf === 'W' || effectiveTf === 'M') {
      try { Promise.resolve(storePrepareTypedDaily(s, effectiveTf, { cover, originGate })).catch(() => {}) } catch { /* a warm never breaks search */ }
    }
    const center = symRef.current
    const mine = { s: typedU, tf: effectiveTf, center, at: Date.now(), gate: originGate }
    typedNextRef.current = mine
    // no newer text (on this lane or the device lane: typedTextRef); same chart symbol
    const live = () => typedNextRef.current === mine && symRef.current === center && typedTextRef.current?.top === typedU
    // (item 3) the hidden pane is told only on rows that cover the view's need (dated at a member date)
    const covers = () => {
      try {
        const need = viewNeed(paintMemberRef.current, effectiveTf)
        return (storeHeldRows(s, effectiveTf, { showExtended: extOnRef.current, upTo: need }) || 0) >= need
      } catch { return false }
    }
    const dateTf = effectiveTf === 'D' || effectiveTf === 'W' || effectiveTf === 'M'
    // (a decided name says so: the hidden layers it aims draw it on a busy page too, useDoubleBuffer typedNow)
    // (../typedLocal typedNameable: never an undecided one-letter name; its reads above still go)
    // ⭐ (2026-12-17, ../typedLocal TYPED_LINKED_WAIT_MS) a decided name waits for its linked charts' reads (the host's), that
    // long at most: told before them, a linked layer whose copy lands a task later draws the name only after Enter
    let linkedWait = decided && hostReads != null && typeof hostReads.then === 'function' ? 'wait' : 'done'
    if (linkedWait === 'wait') { const fin = () => { if (linkedWait === 'wait') linkedWait = 'done' }; hostReads.then(fin, fin) }
    const nameNow = () => {
      if (!typedNameable(typedU, decided)) return
      if (linkedWait !== 'done') {
        if (linkedWait === 'wait') {
          linkedWait = 'held'
          let gone = false
          const go = () => { if (gone) return; gone = true; linkedWait = 'done'; if (live()) nameNow() }
          hostReads.then(go, go)
          setTimeout(go, TYPED_LINKED_WAIT_MS)
        }
        return
      }
      // (the rig, doubleBuffer noteTypedRead) the lane that names it, on the re-targets it issues
      try { if (typeof window !== 'undefined') window.__uctDoubleBuffer?.noteTypedRead?.({ sym: typedU, lane: decided ? 'intent-decided' : 'intent' }) } catch { /* a measurement only */ }
      if (decided) publishTypedNext(center, s, { decided: true }); else publishTypedNext(center, s)
    }
    // ⭐ (2026-12-11, the typed-ticker render probe on four linked charts: 31 of 198 typed Enters found the hidden layers on
    // another row, all over 60 ms; 22 a ticker whose chart held a copy SAVED this session, so the warm below had not settled
    // by Enter and nothing was named) NAMED AT ONCE WHEN WHAT THE STORE HOLDS PAINTS: an intraday copy the switch paints
    // as it is (prefetch.heldPaints: a saved copy, an answer, a device copy; never one the flip's own rules hold back) and
    // covering the view. The warm's later name is the same name (the layer holds it: no restart).
    // ...and WHAT IS TYPED NOW: a name standing for another text is taken back, whatever lane gave it.
    // ⛔ (review of #4769) BOTH ONCE THE TEXT HELD (TYPED_LOCAL_SETTLE_MS, the device lane's own gate): a name is the hidden
    // layers' re-target (a chart draw each, eight on an eight-chart board), and a withdrawal sends them back to the list's
    // row; at a typist's pace every prefix's top would be named and taken back between the keys. The newest text only.
    // ⭐ (2026-12-14, ../typedPace) ...AND ON A BUSY PAGE WITH A SLOW TYPIST, "HELD" IS THE TYPIST'S OWN GAP, counted from the
    // TEXT's last change: this intent was itself told only once the text outlasted that gap (SymbolSearch), so the hold is
    // what is left of it, not a second one. And the warm's own names below wait for it too: at ~4x a prefix's warm that
    // landed between two keys named the prefix (a hidden draw per linked chart in front of the next key and of Enter).
    // Not stretched (a fast typist, a quiet page): exactly as before, TYPED_LOCAL_SETTLE_MS from here and every name at once.
    const paced = !decided && typedPaceStretched()
    const heldIn = () => (paced ? Math.max(0, typedGateMs(TYPED_LOCAL_SETTLE_MS) - msSinceTypedText()) : 0)
    const nameHeld = (fn) => {
      const left = heldIn()
      if (left <= 0) { fn(); return }
      setTimeout(() => { if (live()) fn() }, left)
    }
    clearTimeout(typedSettleRef.current)
    typedSettleRef.current = setTimeout(() => {
      typedSettleRef.current = 0
      if (!live()) return
      let early = false
      if (!dateTf) {
        try { early = !_typedViewWindow(paintMemberRef.current, effectiveTf) && covers() && storeHeldPaints(s, effectiveTf, { showExtended: extOnRef.current }) === true } catch { early = false }
      }
      let was = null
      try { was = typedNextFor(center) } catch { was = null }
      if (early) nameNow()
      else if (was && was !== typedU) publishTypedNext(center, null)
    }, paced ? heldIn() : decided ? 0 : TYPED_LOCAL_SETTLE_MS)
    Promise.resolve(warm).then((r) => {
      if (!live()) return
      // (2026-12-11) 'held': the text moved on before it held; the next text's own lanes name what stands
      if (r === 'held') return
      if (r === 'unknown' || r === 'superseded') { publishTypedNext(center, null); return }
      if (r && covers()) { nameHeld(() => nameNow()); return }
      // ⛔ (review of #3093) D/W/M: THE LAKE CARRIES INTRADAY ONLY, so its join resolves at once there. The deep sealed
      // history's join is what brings a D/W/M view's rows: the pane is told once it landed and the rows cover the view, or
      // nothing more is coming (a young listing's whole history); a join that timed out still short tells nothing
      if (dateTf) {
        return storeDeepJoined(s, effectiveTf, { showExtended: extOnRef.current }).then(() => {
          if (!live()) return
          let more = true
          try { more = !!storeDeepPending(s, effectiveTf, { showExtended: extOnRef.current }) } catch { more = true }
          if (covers() || !more) nameHeld(() => nameNow())
        })
      }
      return storeLakeJoined(s, effectiveTf).then(() => { if (live()) nameHeld(() => nameNow()) })
    }).catch(() => {})
  }, [effectiveTf, tellHost, tailExact])
  // ⭐⭐ (2026-11-28, zero-network plan 1.4) THE TYPED CANDIDATE POOL. The search reports, on every keystroke and on a
  // paste, the text's likeliest completions (SymbolSearch onTypedCandidates, lib/tickerUniverse rankedCompletions). All
  // of them are warmed (data/barStore/prefetch warmTypedCandidates: each its own abort; a list that drops one aborts it),
  // and the TOP one is the typed text (handleTypedIntent): its linked charts, its deep join and the hidden pane
  // (publishTypedNext), so Enter on the ticker the member stops on flips to a frame already drawn. The pool goes FIRST:
  // its entry for the top candidate keeps that fetch alive when the typed slot moves on to the next text.
  const lastTopRef = useRef(null)
  const lastTopGateRef = useRef(null)
  // what this member's charts show counts toward their typed ranking too (lib/typedHistory, a quarter of a typed open)
  useEffect(() => { if (chartSym) { try { noteOpened(chartSym, { weight: SHOWN_WEIGHT }) } catch { /* */ } } }, [chartSym])
  // (review of #3719, F3) the names are withdrawn for the centre they were PUBLISHED under: a result picked in the search
  // changes the chart's symbol before the close is handled, and the old centre's pair would stand for TYPED_NEXT_MS
  const withdrawTyped = useCallback(() => {
    clearTimeout(typedSettleRef.current); typedSettleRef.current = 0
    const centers = [typedNextRef.current?.center, symRef.current].filter((c, i, a) => c && a.indexOf(c) === i)
    typedNextRef.current = null
    lastTopRef.current = null
    for (const c of centers) if (typedNextFor(c)) publishTypedNext(c, null)
  }, [])
  // ...and when the pane goes away with a search open: nothing pending tells late (the refs are cleared)
  useEffect(() => () => { if (typedNextRef.current) withdrawTyped() }, [withdrawTyped])
  const handleTypedCandidates = useCallback((list, opts) => {
    // ⭐ (2026-12-02) `null`: THE SEARCH CLOSED (SymbolSearch). The typed name is withdrawn at once, so the hidden layer
    // goes back to the list's row instead of holding the typed name for TYPED_NEXT_MS. Nothing is aborted:
    // a warm in flight (the symbol Enter just chose) lands as before.
    // ⛔ (re-check of #3723) ...UNLESS THE CLOSE IS A SELECTION (`selected`): Enter chooses X and closes in one handler,
    // and the hand-off may release X up to COLUMNS_WAIT_MS later. Withdrawn here, the hook would re-plan after the
    // paint, move X's layer to the row ahead and clear its report: X then lands on no layer, a normal switch where a
    // name left standing flips. So a selection only ENDS THE LANE; the name stands until the new centre's plan replaces it
    // or it expires (TYPED_NEXT_MS).
    if (list === null) {
      if (opts?.selected) { lastTopRef.current = null } else withdrawTyped()
      return
    }
    const syms = Array.isArray(list) ? list.filter(Boolean) : []
    // (2026-12-11) the text was emptied, or no ticker starts with it (the search tells `[]`): the names it gave are taken back
    if (!syms.length) { withdrawTyped(); return }
    // (after #2947: charts at any date) at a date, an intraday chart reads the window ending there: the pool warms THAT key
    let viewWindow = null
    try { viewWindow = viewWindowOfMemberDate(memberViewDate(paintMemberRef.current), effectiveTf) } catch { viewWindow = null }
    try { storeWarmTypedCandidates(syms, effectiveTf, { viewWindow, showExtended: extOnRef.current }) } catch { /* a warm never breaks search */ }
    if (BARSTORE && overnightOnRef.current) for (const c of syms) warmOvernight(c, effectiveTf)
    const top = syms[0] ? String(syms[0]).toUpperCase() : null
    // (2026-12-11) the top one's origin asks wait for the text to hold (`opts.originGate`, SymbolSearch)
    const gate = opts && opts.originGate ? opts.originGate : null
    if (top && (top !== lastTopRef.current || gate !== lastTopGateRef.current)) { lastTopRef.current = top; lastTopGateRef.current = gate; handleTypedIntent(top, { originGate: gate }) }
  }, [effectiveTf, handleTypedIntent, withdrawTyped])
  useEffect(() => { lastTopRef.current = null }, [chartSym, effectiveTf])

  // a ratio being typed: its symbols' bars on this chart's timeframe, and the linked charts', before Enter
  // ...and, once the text IS a ratio, every symbol's own switch prepare: when the last one is in, the hidden chart is told
  // to draw the ratio (publishTypedNext), so Enter flips to it exactly as it does for a typed ticker
  const typedRatioRef = useRef(null)   // { sym, ctl }
  const handleTypedLegs = useCallback((legs, whole = null) => {
    const tfs = new Set([effectiveTf, ...(Array.isArray(typedTfsRef.current) ? typedTfsRef.current : [])])
    if (legs.length) for (const t of tfs) prefetchBars(legs, t, { urgent: t === effectiveTf })
    typedRatioRef.current?.ctl.abort()
    typedRatioRef.current = null
    if (!whole || !BARSTORE || _typedViewWindow(paintMemberRef.current, effectiveTf)) return
    const mine = { sym: whole, ctl: new AbortController() }
    const center = symRef.current
    typedRatioRef.current = mine
    prepareRatioLegs(legs, effectiveTf, { signal: mine.ctl.signal, showExtended: extOnRef.current, need: viewNeed(paintMemberRef.current, effectiveTf) })
      .then(() => { if (typedRatioRef.current === mine && symRef.current === center) publishTypedNext(center, whole) }, () => {})
  }, [effectiveTf])
  useEffect(() => () => typedRatioRef.current?.ctl.abort(), [])

  const handleChartClick = useCallback((e) => {
    // ⛔ A PORTAL CLICK IS NOT A CHART CLICK (a11y gate §12.2, 2026-11-08). React
    // bubbles a click inside a portalled popover (the chip menu, its cards, the
    // RS tour, a sheet) through its React parent, so it reached this handler and
    // threw keyboard focus out of the popover onto the chart region. Only a click
    // whose target is inside the region's own DOM focuses the chart.
    if (e && e.currentTarget && e.target && !e.currentTarget.contains(e.target)) return
    // Don't steal focus from a child input (e.g., the open search dropdown).
    const ae = document.activeElement
    if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable)) return
    focusableRef.current?.focus({ preventScroll: true })
  }, [])

  const handleChartKeyDown = useCallback((e) => {
    // ⛔⛔ A MODAL IS OPEN => THE PANE DOES NOT CLAIM THE KEY. `SymbolSearch`
    // deliberately returns focus to this pane when its dropdown closes, so the
    // pane can still be the focused element while the indicator builder is open
    // over the chart — and then every character a member types into the builder
    // opens the ticker search instead. Measured in production 2026-08-10.
    // Bail if the event is bubbling up from an input (search box, etc.).
    // ⚡ (2026-12-17) ...asked FIRST: both leave without acting, and the modal question is a query over the whole page when
    // its kept answer was just forgotten (the search's Enter takes its dialog's role away: StockChart's key listener)
    const tgt = e.target
    if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.isContentEditable)) return
    if (isModalOpen(e.target)) return
    // Shift+F flags the chart's current ticker — works even while interacting with
    // the chart. stopPropagation so it doesn't also fire the theme widget's Shift+F.
    // S2 CP3 — this surface reads the DECLARED chord table instead of spelling the
    // modifier set out inline. Behaviour is identical by construction and proved so
    // in ChartPane.chordAdoption.test.jsx.
    // ⛔ `!e.repeat` stays HERE, not in the table: a held chord auto-repeats ~30x/sec
    // and this binding is a TOGGLE. That is a property of the binding, not the chord.
    if (matchesChord(e, SHIFT_F) && !e.repeat && !exhibit) {
      e.preventDefault(); e.stopPropagation()
      const willFlag = !isFlagged(sym)
      toggleFlag(sym)
      setFlagToast(willFlag ? 'flagged' : 'unflagged')
      return
    }
    // A bound chart shortcut beats ticker search — EXCEPT a letter, which is a
    // ticker character first (uppercase included). See shortcutClaimsKey.
    if (shortcutClaimsKey(e)) return
    if (e.ctrlKey || e.altKey || e.metaKey) return
    // A locked pane (no onSymbolChange) has nowhere to send a ticker character —
    // there is no search box to open. Let the key through UNTOUCHED (no
    // preventDefault/stopPropagation) instead of swallowing it, so the host page's
    // own letter hotkeys still fire.
    if (!onSymbolChange) return
    if (!TICKER_KEY_RE.test(e.key)) return
    e.preventDefault()
    // Swallow the key so it never reaches the drawing-tool (window) or timeframe
    // (document) hotkey handlers — typing a ticker must never trigger a tool or TF.
    e.stopPropagation()
    searchRef.current?.openWith(e.key)
  }, [sym, isFlagged, toggleFlag, onSymbolChange, exhibit])

  useImperativeHandle(ref, () => ({
    openSettings,
    // a key typed at the host's frame (a selected note chart) opens this header's own ticker search with it
    openSymbolSearch: (text) => { if (!searchRef.current?.openWith) return false; searchRef.current.openWith(text); return true },
    // ⭐ UCT Agent (C1-127): the gear's own predicate, and the dialog's open state (ChartWidget's adapter)
    canOpenSettings: () => settingsDoorRef.current,
    isSettingsOpen: () => settingsOpenRef.current,
    // Apply a whole settings blob to THIS chart — same path the settings modal's
    // onChange uses. Lets the right-click "Chart template" menu drop a saved
    // template straight onto the chart without opening the modal.
    applySettings: updateChartSettings,
    // ⭐ A1.3 — the same apply, RECORDED on this chart's indicator Undo stack under `label`
    // (the right-click "Chart template" menu). `applySettings` itself stays unrecorded: it
    // is also the Agent's door, and the Agent keeps its own Undo.
    applySettingsRecorded: (next, { label, kind } = {}) => {
      if (indicatorHistoryKey && label) {
        try { recordIndicatorChange(indicatorHistoryKey, chartCs, next, { userId: historyUserId, label, kind: kind || 'bulk', origin: chartId }) } catch { /* never blocks */ }
      }
      updateChartSettings(next)
    },
    focus: () => focusableRef.current?.focus({ preventScroll: true }),
    changeSymbol: handleSymbolChange,
    // The chart-fill rect (viewport coords) — lets a workspace tool (Compare
    // Symbols) centre its panel on this chart.
    getRect: () => (focusableRef.current ? focusableRef.current.getBoundingClientRect() : null),
    // The visible time-range at this instant (null before the first report) —
    // the journal-capture read-out.
    getViewState: () => ({ range: viewRangeRef.current }),
    // Time Navigator (top-bar date box) — delegate to StockChart's published API.
    goToDate: (ms) => dateNavApiRef.current?.goToDate?.(ms),
    goToYear: (y) => dateNavApiRef.current?.goToYear?.(y),
    stepBar: (dir) => dateNavApiRef.current?.stepBar?.(dir),
    ensureFullHistory: () => dateNavApiRef.current?.ensureFullHistory?.(),
    getDateMeta: (opts) => (dateNavApiRef.current?.getDateMeta?.(opts) || null),
    // (2026-12-06) the rest of a hidden pass's split, applied in the caller's task (StockChart finishSplit); true when there was one
    finishSplit: () => dateNavApiRef.current?.finishSplit?.() === true,
    // ⭐ UCT Agent: the range bar (and its Undo), Reset view, hide-all-indicators, the ◀ / ▶ step, Auto-scale and the + / - zoom, read back through getDateMeta. A VIEW; nothing saved here.
    viewDo: (op, arg) => {
      const fn = ['applyRange', 'restoreView', 'resetView', 'setIndicatorsHidden', 'stepBar', 'autoScale', 'zoom', 'positionCalc'].includes(op) ? dateNavApiRef.current?.[op]
        // chartReplay.playback: the Replay / Time Machine bar's own handlers (StockChart replayDo), read back via getDateMeta().replay
        : op === 'replay' ? dateNavApiRef.current?.replay : null
      if (!fn) return false
      if (op === 'stepBar') fn(arg, { exact: true })   // the Agent reads back exactly the bars it asked for; the buttons step by date
      else fn(arg)
      return true
    },
    // ⭐ AGENT M1 — Create Indicator for UCT Agent (`ChartToolbar.openCreateIndicatorFor`):
    // the settings modal closes when it opens (one surface holding Escape), the studio opens with
    // the request PREFILLED (never sent). `canCreateIndicator` is the button's own answer.
    openCreateIndicatorFor: (opts = null) => {
      const no = { ok: false, reason: 'unavailable', prefilled: false, draft: false, editing: false }
      let res = no
      // ⛔ UCT Agent's seed is never sent: `send` cannot pass this door (`agentOpenOpts`)
      try { res = paneToolbarApi.current?.openCreateIndicatorFor?.(agentOpenOpts(opts)) ?? no } catch { res = no }
      // ⭐ only an open that HAPPENED closes Chart Settings (Agent team finding, 10-09):
      // a refused one ('access' / 'readonly' / 'unknown-definition') leaves the screen as it was
      if (res && res.ok) setSettingsOpen(false)
      return res
    },
    canCreateIndicator: () => { try { return !!paneToolbarApi.current?.canModifyWithIntelligence?.() } catch { return false } },
    // ⭐ INDICATORS ⇄ AGENT — the existing builder's doors, opened for the Agent (the settings modal closes)
    openIndicatorDoor: (door) => {
      let ok = false
      try { ok = !!paneToolbarApi.current?.openIndicatorDoor?.(door) } catch { ok = false }
      if (ok && door !== 'library') setSettingsOpen(false)   // Library IS the settings modal's Indicators tab
      return ok
    },
    // ⭐ AGENT M2 — THE authoritative "may this chart's indicators be added / removed /
    // shown / hidden?" (the Indicators button's own predicate). Agent passes it as
    // `ctx.canManage` to `builder/agentMutations.js` at plan, at apply and at every Undo.
    canManageIndicators: () => { try { return !!paneToolbarApi.current?.canManageIndicators?.() } catch { return false } },
    // UCT Agent (uctIntelligence.set): the UCT Intelligence row/panel gates StockChart computes (null = not published yet)
    uctIntelligence: () => { try { return paneToolbarApi.current?.uctIntelligence?.() ?? null } catch { return null } },
    // ⭐ AGENT M3 (S3) — the tab's ONE live authoring preview on this chart (`previewChannel`):
    // `{ok, movedFrom}` | `{ok:false, reason:'readonly'|'busy'|'invalid'}`; never persisted.
    showAuthoringPreview: (definition, opts = {}) => { try { return paneToolbarApi.current?.showAuthoringPreview?.(definition, opts) ?? { ok: false, reason: 'readonly' } } catch { return { ok: false, reason: 'readonly' } } },
    clearAuthoringPreview: () => { try { return !!paneToolbarApi.current?.clearAuthoringPreview?.() } catch { return false } },
  }), [openSettings, updateChartSettings, handleSymbolChange, indicatorHistoryKey, chartCs, historyUserId, chartId])

  // Docked = the chart section gives up `studioDockW` on the right. Below
  // STUDIO_DOCK_W_MIN + STUDIO_DOCK_MIN_CHART_W the chart would be a sliver, so the
  // dock OVERLAYS the right edge instead (the narrow fallback) — still no backdrop.
  const studioDockW = studioDockWidth(paneOuterWidth, studioRoom && studioRoom.column)
  const studioDocked = studioOpen && (paneOuterWidth == null || paneOuterWidth >= STUDIO_DOCK_W_MIN + STUDIO_DOCK_MIN_CHART_W)
  // ── /charts integrated header (WidgetHost → ChartWidget slots.identityDragClass) ──
  // The session switch is always the short RTH|EXT form (left of the clock), the settings
  // gear sits with the window buttons on the right, and when the pane is wide
  // enough the whole timeframe row moves INTO the title row (one header row). Narrow
  // panes keep two rows. Every other surface: unchanged (session in the identity row).
  const integratedHeader = !!slots?.identityDragClass
  // Owner 11-14: ONE row at every width (the ladder above fits it), never a second row.
  const oneRowHeader = oneRowMode
  // A host that forces every hour on (an after-hours trade's replay) leaves the switch nothing to do: not shown.
  // (a ratio of two coins trades around the clock like a coin: no session to switch)
  const sessionCfg = (compact || isEcon || isPair || (isRatio && ratioRoundTheClock(ratio)) || stockChartProps?.forceExtendedHours === true) ? null : (isDWMtf
    ? { mode: 'dwm', view: sessionView, onView: setSessionView, extEnabled, extLabel, abbrev: oneRowMode || ownHeadScope || sessionForceAbbrev }
    : { mode: 'intraday', extHoursOn, onExtHours: setExtHours, abbrev: oneRowMode || ownHeadScope || sessionForceAbbrev,
        ...(sessionClampApplies(sym) ? { overnightOn, onOvernight: setOvernight } : {}) })
  // The chart widget's symbol menu (▾ after the company name): leverage + holdings.
  // (2026-11-30, zero shifts) `symbolActionsSlot`: the host reserves the ▾'s place whether or not the symbol has actions
  // (an inert, invisible caret of the same box until it has): actions arriving after the paint move nothing
  const symbolMenuEl = (integratedHeader && (slots?.symbolActions || slots?.symbolActionsSlot) && !rowHideSymMenu) ? (
    <SymbolActionsMenu styles={styles} themeVars={menuVars} inert={!slots?.symbolActions}>{slots?.symbolActions || null}</SymbolActionsMenu>
  ) : null
  // QQQ/SPY → SPY/QQQ
  const flipped = isRatio && onSymbolChange ? flipRatio(sym) : null
  const ratioFlipEl = flipped ? (
    <button type="button" className={`${styles.chartSettingsBtn} charts-no-drag`} onClick={() => onSymbolChange(flipped)}
      title={`Flip to ${flipped}`} aria-label={`Flip to ${flipped}`} data-testid="ratio-flip">
      <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M2.5 5.5h10M9.8 2.8l2.7 2.7-2.7 2.7M13.5 10.5h-10M6.2 7.8l-2.7 2.7 2.7 2.7" />
      </svg>
    </button>
  ) : null
  const tfBarEl = showTfBar ? (
    <ChartTfBar
      rootRef={tfBarRef}
      tf={(isBreadthLike || isEcon) ? breadthTf : tf}
      visibleTfs={responsiveTfs}
      onTf={handleTf}
      onTfIntent={onTfChange ? onTfIntent : null}
      onTfsNear={onTfChange ? tfsNear : null}
      pending={tfPending}
      /* An explicit tfCodes set is a LOCK, so the overflow menu goes away
         with it — otherwise the host restricts the row and the user reaches
         right past it into the full TF_MENU. */
      showMenu={!Array.isArray(effTfCodes)}
      menu={{
        favorites: Array.isArray(hdr.timeframes) ? hdr.timeframes : [],
        customCodes: customTfs,
        onToggleFav: toggleTfFav,
        onAddCustom: addCustomTf,
        onRemoveCustom: removeCustomTf,
        themeVars: menuVars,
      }}
      styles={styles}
    >
      {/* Host slot injected AFTER the timeframe buttons and BEFORE the meta
          fields (MARKET CAP / NEXT EARNINGS / …) — the Time Navigator seat. */}
      {/* Chart type (owner 11-15): the current type's icon after the timeframes; its menu is
          Chart Settings → Price style's list, written through the same settings writer. */}
      {!compact && !mini && !isBreadthLike && !isEcon && !rowHideChartType && (
        <ChartTypeMenu value={chartCs.chartType || 'candles'}
          onPick={(t) => updateFromSettingsModal({ ...chartCs, chartType: t, preset: 'custom' })} />
      )}
      {!rowHideDateNav && slots?.tfBarAfterTf}
      {!compact && !mini && !rowHideMeta && liveFacts && (
        /* tight: when the Time Navigator sits before the fields, drop the wide
           left margin so MARKET CAP hugs the box's divider (matches its left gap). */
        <ChartMetaRow items={metaItems} abbrev={infoAbbrev} tight={!!slots?.tfBarAfterTf} styles={styles}
          onItemClick={statsEditable ? onStatClick : null} openKey={statMenu?.key || null} />
      )}
      <div className={styles.tfBarRight}>
        {/* Breadth-only Line/Candles quick-toggle. Flips JUST the breadth view
            to a clean canvas-contrasting line and back; a regular ticker on this
            surface is unaffected and keeps the user's saved chart type. The
            button shows the view you'll GET (Line when on candles, and vice-versa).
            Placed FIRST — before the shared right-cluster slots — so on a breadth
            chart (where the leverage pill is absent) it inherits the leverage
            pill's exact seat: the same margin-right + the same trailing
            [+ / gear / share], so its right edge lands on the leverage pill's
            right edge, and the + (new chart tab) sits after it next to the gear. */}
        {isBreadthLike && !mini && (
          <button
            type="button"
            className={styles.breadthLineBtn}
            onClick={toggleBreadthLine}
            title={breadthIsLine ? 'Switch to candlesticks' : 'Switch to line chart'}
            aria-pressed={breadthIsLine}
          >
            <UIcon name={breadthIsLine ? 'chart' : 'wave'} size={12} gold={false} />
            {breadthIsLine ? 'Candles' : 'Line'}
          </button>
        )}
        {slots?.tfBarRight}
        {/* Chart settings gear — omitted for mini (no room, no chrome). On a
            surface that IS the member's one chart (stored=null, no onStore) an
            edit writes the MAIN /charts chart (mainChartWriter.js), so the gear
            is the same door as on /charts (owner 2026-12-19). */}
        {!mini && !oneRowMode && (
          <button
            type="button"
            className={styles.chartSettingsBtn}
            data-guide="chart.settings"
            onClick={openSettings}
            title="Chart settings"
            aria-label="Chart settings"
          >
            <UIcon name="gear" size={15} />
          </button>
        )}
        {slots?.tfBarEnd}
      </div>
    </ChartTfBar>
  ) : null

  const paneClass = styles.chartWidget
    + (studioOpen ? ` ${styles.studioOpen}` : '')
    + (studioDocked ? ` ${styles.studioDocked}` : '')
    + (studioOpen && !studioDocked && studioRoom ? ` ${styles.studioStacked}` : '')

  return (
    <div ref={paneRef} className={paneClass} onPointerEnter={onActivate} onFocusCapture={onActivate}
      style={studioOpen ? {
        '--studio-dock-w': `${studioDocked ? studioDockW : STUDIO_DOCK_W_MAX}px`,
        ...(studioRoom ? { '--studio-strip-h': `${studioRoom.strip}px`, '--studio-sheet-h': `${studioRoom.sheet}px` } : {}),
      } : undefined}>
      {slots?.top}
      {/* Top border row: logo + company name + day $/% change — sits above the
          timeframe/meta row so a long company name never pushes the session
          toggle + clock onto a second line. mini omits it entirely — there is
          no room for it in a ~320px-tall pane. */}
      {!mini && (
        <OwnHeadScope on={ownHeadScope} onLight={!isDarkCanvas(ownHeadCanvas?.canvas)} className={`${styles.widgetIntegrated} ${styles.paneHeadScope}`} style={ownHeadStyle}>
        <ChartIdentityRow
          rootRef={identityRef}
          searchRef={searchRef}
          sym={sym}
          displayLabel={effHeaderLabel}
          reserveName={reserveNameFor(nameReserved, rowTicker, titleForceCollapse, hdr.titleMode)}
          labelColor={hdrColors.title || null}
          defaultLabelColor={_hdrInk.title}
          logoSym={(_themeViewLabel || synthDailyOnly || exhibit) ? null : sym}
          brandLogo={themeIdx.isIndex || isBreadthLike}
          boundsRef={focusableRef}
          themeVars={menuVars}
          onSymbolChange={onSymbolChange ? handleSearchedSymbol : null}
          onTypedIntent={onSymbolChange ? handleTypedIntent : null}
          onTypedCandidates={onSymbolChange && BARSTORE ? handleTypedCandidates : null}
          onTypedLocal={onSymbolChange && BARSTORE ? (deviceStoreEnabled() ? handleTypedLocal : handleTypedGuess) : null}
          onTypedExact={onSymbolChange && onTypedIntent && BARSTORE && deviceStoreEnabled() ? handleTypedExact : null}
          onTypedLegs={onSymbolChange ? handleTypedLegs : null}
          economic={allowEconomic}
          showChange={liveFacts && !rowHideChange && !exhibit && !_themeViewLabel && hdr.showChange && !isDelisted && !isBreadthLike && !isEcon && !(themeIdx.isIndex && !idxGain) && !(isPair && !pairGain && !pairQuote.loading && pairView.kind !== 'waiting')}
          dayGain={themeIdx.isIndex ? idxGain : isPair ? (pairGain ? { ...pairGain, title: pairSourceTitle(pairView) } : { pending: true }) : null}
          delistedDate={isDelisted ? delistedInfo.delisted_date : null}
          // (2026-12-24) A coin's header reads as a stock's does: the day change, in the same inks, and after it the price with
          // its source. The source is the FIRST thing a narrow row sheds (the change's hover text still names it): held on
          // to, it cut BTCUSD to "BTCU" and clipped the buttons. CoinGecko's price keeps its credit, which their plan requires.
          // (2026-12-27) Nor does it shed the age of a price nobody has traded at for an hour or more.
          sourceNote={isPair ? (rowLevel >= 1 && oneRowMode && !pairNoteText(pairView, true) ? null
            // whose price it is, and that the newest candle follows it (`cryptoPairs.pairSourceTitle`)
            : pairNote(pairView, pairNoteText(pairView, rowLevel >= 1 && oneRowMode) || `${pair.source || 'FMP'} bars`)) : breadthProvisional ? BREADTH_PROVISIONAL_NOTE : null}
          dayGainColors={{
            up: _hdrInk.dayChangeUp,
            down: _hdrInk.dayChangeDown,
          }}
          session={rowHideSession ? null : sessionCfg}
          middleSlot={oneRowHeader ? tfBarEl : null}
          afterNameSlot={ratioFlipEl ? <>{ratioFlipEl}{symbolMenuEl}</> : symbolMenuEl}
          showClock={!compact && !rowHideClock && !isPair}
          rightSlot={oneRowMode
            ? (
              <>
                {/* Integrated /charts header: the settings gear sits with the window buttons. */}
                {!mini && (
                  <button
                    type="button"
                    className={styles.chartSettingsBtn}
                    data-guide="chart.settings"
                    onClick={openSettings}
                    title="Chart settings"
                    aria-label="Chart settings"
                  >
                    <UIcon name="gear" size={15} gold={false} />
                  </button>
                )}
                {slots?.headerRight}
              </>
            )
            : slots?.headerRight}
          leftSlot={slots?.headerLeft ?? null}
          dragHandleClass={slots?.identityDragClass ?? null}
          integratedHeaderLook={ownHeadScope}
          styles={styles}
        />
        </OwnHeadScope>
      )}
      {!oneRowHeader && tfBarEl}
      <div
        ref={focusableRef}
        className={styles.chartFill}
        tabIndex={0}
        // A tab stop on purpose: focus here is what arms type-to-search, Shift+F and the
        // chart's own key handling. Unnamed, VoiceOver read it as a run-on of every
        // control inside it, so it is a named region (its controls stay reachable).
        // The timeframe is in the name: a /charts layout holds several panes of ONE
        // symbol, and same-named regions are indistinguishable landmarks (landmark-unique).
        role="region"
        aria-label={[sym, tfSpokenLabel(effectiveTf), 'price chart'].filter(Boolean).join(' ')}
        onClick={handleChartClick}
        onKeyDown={handleChartKeyDown}
      >
        <Suspense fallback={null}><ChartSpokenSummary apiRef={spokenRef} rangeRef={viewRangeRef} extRef={extOnRef} sym={sym} tf={effectiveTf} /></Suspense>
        <StableStockChart
          sym={chartSym}
          onSymbolPainted={onSymbolPainted}
          nextEarningsHint={nextEarningsHintDate}
          headerCustomStats={shownCustomStats}
          onHeaderCustomStats={shownCustomStats ? onHeaderCustomStats : null}
          studioDockHost={studioDockHost}
          onStudioDockChange={onStudioDockChange}
          tf={effectiveTf}
          /* The old drawing-toolbar compare entry is retired — comparisons are
             managed by the /charts Tools → Compare Symbols panel now (rendering via
             cs.comparisonSymbols is unchanged). */
          hideCompare
          /* (2026-12-02) no tighter price-axis floor for the /charts widget: a 60 px column was out-grown by any 4-digit
             price and re-measured per symbol, a follow-up frame per press (chart/axisWidth.js). Every chart takes the pin. */
          {...(isBreadthLike ? {
            // UCT BREADTH: /api/bars serves the synthetic candles, so NO barsOverride —
            // just freeze the live paths. Watermark = the SYMBOL on top (e.g. UCTA50)
            // with the indicator's full name beneath it, mirroring a stock's ticker +
            // company name.
            liveUpdates: false,
            // a breadth / indicator series: no stock feed (StockChart paints its cached history at once and skips
            // intraday prefetches). A breadth series' intraday candles tick through the bars poll at the server's
            // live cadence (`live_poll_ms`), not a price stream.
            breadthSeries: true,
            watermark: breadthLikeSym,
            watermarkName: breadthLikeName,
            // UCT pseudo-ticker — its watermark logo is the UCT compass brand mark,
            // not a (wrong) company-logo lookup on the synthetic symbol.
            watermarkBrandMark: true,
            // Breadth indicators have no volume — the synthetic bars carry vol=0, which
            // otherwise paints a flat line pinned at 0 (plus a "0" axis tag and a
            // "$ Vol $0" legend) in the volume pane. Render the volume pane EMPTY: it
            // still occupies its space + keeps a "Volume" label (TC2000-style), but no
            // line, no bars, no axis values.
            blankVolume: true,
          } : {})}
          {...(themeIdx.isIndex ? {
            barsOverride: themeIdx.bars,
            barsOverridePending: themeIdx.loading,
            // Watermark: theme name on top, "<theme> Index" below — not the raw $IDX symbol.
            watermark: themeIdx.name || sym.replace(/^\$IDX:/, '').replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase()),
            watermarkName: `${themeIdx.name || sym.replace(/^\$IDX:/, '').replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase())} Index`,
            liveUpdates: false,
            watermarkBrandMark: true,   // UCT compass mark, not a company-logo lookup
          } : {})}
          {...(chartPair ? {
            // CURRENCY PAIR: /api/bars serves its bars on every timeframe (one daily bar for every
            // day of the week; intraday around the clock), so no barsOverride. No live ticks and
            // no today-seed (both follow the stock session), only the D/W/M warm-up
            // (`breadthSeries`), every hour shown (`forceExtendedHours`) and no pre/post-market
            // shading (`roundTheClock`): a pair has no session.
            liveUpdates: false,
            breadthSeries: true,
            forceExtendedHours: true,
            roundTheClock: true,
            watermarkName: chartPair.name,
          } : {})}
          {...(isRatio ? {
            // its legs' feeds draw the live candle; the "first symbol's volume" is named as such
            watermark: ratio.symbol,
            watermarkName: undefined,
            ...(ratioRoundTheClock(ratio) ? { forceExtendedHours: true, roundTheClock: true } : {}),
          } : {})}
          {...(isEcon ? {
            // ECONOMIC SERIES: StockChart owns the data path (`useEconomicPrimary`
            // — /api/econ, never /api/bars); the pane only names it. Watermark =
            // the display symbol with the series' name beneath, no logo lookup.
            liveUpdates: false,
            watermark: econSym,
            watermarkName: econName && econName !== econSym ? econName : undefined,
          } : {})}
          {...(!themeIdx.isIndex && isDelisted ? {
            // DELISTED (never a theme index): freeze live updates + curated watermark
            // name/sector so a reused symbol's live meta can't mislabel the dead company.
            liveUpdates: false,
            watermarkName: delistedInfo.name || undefined,
            watermarkSector: delistedInfo.sector || undefined,
            watermarkIndustry: delistedInfo.industry || undefined,
          } : {})}
          /* Per-surface settings isolation: this surface's own full settings
             blob (null = inherit the global default). onSettingsPersist routes
             ALL of StockChart's internal settings writes to the same sink the
             pane writes through, so a workspace widget never touches the shared
             global pref → editing one chart never changes another.
             A /charts widget/tab wins with its own `stored` blob; otherwise, on
             an own-chart surface (stored=null, no onStore — every popup), the
             resolved `ownChartSource` from useChartSurfaceSettings hands the
             SAME widget/tab blob the chrome above already reads down to
             StockChart too — without this the chrome (identity/meta colors)
             would show the owner's settings while the actual chart (candles,
             MAs, background, watermark) kept rendering the untouched seed.
             `ownChartSource` is null when nothing distinctive was found (already
             fell back to the seed), so StockChart's own base — which reads that
             same seed — is already correct and gets no override. Both operands
             are memoized upstream, so this stays identity-stable. */
          settingsOverride={effSettingsOverride}
          onSettingsPersist={persistActiveSettings}
          indicatorHistoryKey={indicatorHistoryKey}
          /* UCT breadth line mode: single canvas-contrasting ink for the price line
             (the 'line' TYPE is forced above via effSettingsOverride). */
          breadthLine={breadthLineActive}
          onSymbolChange={onSymbolChange ? handleSymbolChange : undefined}
          onTfChange={onTfChange}
          onTfHold={setTfPending}
          /* Share the same saved-color swatches with the drawing color picker. */
          savedColors={savedColors}
          onSaveColor={saveColor}
          onDeleteColor={deleteColor}
          onOpenSettings={openSettings}
          /* The intraday EXT/RTH toggle lives in the pane header (beside the
             clock), so suppress the duplicate button in the chart toolbar. */
          hideExtHoursToolbarToggle
          /* THE MEMBER'S CHART LOOK (candles, canvas, volume, watermark, legend,
             framing and the /charts theme) is ONE shared list, paneLook.js, so a
             surface that draws "your chart" without this pane (the Screener Focus
             layout) can never drift from it. A host that wants something else
             overrides it through stockChartProps. */
          {...paneLookProps({ cs: chartCs, theme: resolvedTheme, prefs })}
          /* Carry the user's manual price-scale placement (a price-axis drag that
             compresses/repositions the candles) across ticker switches — the
             captured margins are PROPORTIONAL (scaleMargins + autoScale), so each
             new ticker auto-fits into the same vertical band scaled to its own
             range. Cleared only by right-click → "Reset view" (vertMarginsRef). */
          carryDragPlacement
          /* Persist that manual view (pan/zoom + price-scale) PER CHART (keyed by the
             slot's persisted id) so it survives a refresh + ticker switches — but a
             NEW chart widget (fresh id) opens at the default view instead of inheriting
             the last chart's scroll position. Falls back to the shared key if a chart
             has no persisted id (non-workspace surfaces). Cleared by "Reset view". */
          viewLockKey={chartId ? `uct.charts.viewLock.${chartId}` : 'uct.charts.viewLock'}
          keepPresentOnSymbolChange
          dragMeasure
          lockWatermark
          /* ⚰️ `hideLegend={!hdr.showLegend}` STOOD HERE, and it is DELETED rather
             than translated to the new key. `hideLegend` is the HOST's veto — "my
             canvas is too small for chrome" — and this pane's canvas is not. It was
             standing in for the USER's preference, which meant the pane resolved
             that preference from its own `hdr` while StockChart resolved the very
             same blob independently: two readers, one fact, drifting the moment
             either side learned about a mode the other didn't.
             StockChart reads `legendModeOf(cs)` off the settings this pane already
             hands it via `settingsOverride`, so the answer is computed once. */
          showRangeSelector
          onVolumePaneResize={handleVolPaneResize}
          sessionView={sessionView}
          {...(stockChartProps || {})}
          /* AFTER the host spread on purpose (the last prop wins): record the
             visible time-range for journal capture, CHAINING any host-supplied
             handler so the multi-chart sync path keeps firing. ⭐ (2026-11-20) Its
             per-render identity no longer reaches StockChart (StableStockChart hands
             it one stable function, so a pane render does not re-render the chart);
             a re-created chart instance re-subscribes through StockChart's own
             `chartGen` instead of through this arrow's churn. */
          onTimeRangeChange={(r, info) => { viewRangeRef.current = r; spokenRef.current?.poke(); stockChartProps?.onTimeRangeChange?.(r, info) }}
          onDateNavApi={(api) => { dateNavApiRef.current = api; stockChartProps?.onDateNavApi?.(api) }}
          onDrawnBarCount={(n) => { noteDrawnBars(n); spokenRef.current?.poke(); stockChartProps?.onDrawnBarCount?.(n) }}
          /* AFTER the host spread: the strip below reads this scope, so a host
             cannot point the binder anywhere else. */
          noticeScope={noticeScope}
          /* AFTER the host spread for the same reason as the two above — and this
             one does not DROP the host's ref, it fans out to it. See
             `toolbarApiRef`'s declaration. */
          toolbarApiRef={toolbarApiRef}
        />
        {flagToast && (
          <div className={styles.flagToast}>
            {flagToast === 'flagged' ? `⚑ ${sym} added to Flagged` : `${sym} removed from Flagged`}
          </div>
        )}
        {slots?.overlay}
      </div>
      {/* ⭐⭐ T5b — THE THREE DISCLOSURES, ON THE MEMBER'S OWN CHART.
          Reads `indicatorInstances` — the route a member actually walks — and
          renders `meta.disclosures` verbatim off each attached definition. Flag
          gated INSIDE the component (one authority, the one the rails measure),
          and `null` when nothing attached raises anything, which is every chart
          in the app today. */}
      <AttachedPineDisclosures settings={chartCs} barsLoaded={drawnBars} noticeScope={noticeScope} />
      {/* ⭐ W9-T13b — a drawn strategy's report. null unless the broker gate is on AND a run
          published a record; the gate is read INSIDE (one reader, strategyBrokerGate.js). */}
      <AttachedStrategyReports settings={chartCs} noticeScope={noticeScope} />
      {statsEditable && statMenu && statMenuStat && (
        <Suspense fallback={null}>
          <HeaderStatMenu
            anchor={statMenu.el}
            stat={statMenuStat}
            look={statMenuLook}
            onRename={renameStat}
            onValueColor={colorStat}
            onStyle={styleStat}
            onRemove={removeStat}
            onAddStat={(what) => openSettings(what === 'custom' ? 'header:custom' : 'header:add')}
            onOpenSettings={() => openSettings('header')}
            onClose={closeStatMenu}
            savedColors={savedColors}
            onSaveColor={saveColor}
            onDeleteColor={deleteColor}
          />
        </Suspense>
      )}
      <ChartSettingsModal
        open={settingsOpen}
        chartTf={effectiveTf}
        onClose={() => setSettingsOpen(false)}
        returnFocusRef={settingsOpenerRef}
        scrollTo={settingsOpen ? settingsTarget : null}
        settings={isBreadthLike ? { ...chartCs, chartType: breadthChartType } : chartCs}
        /* ⭐ THE SAME VOLUME TRUTH THE CHART GETS. This pane passes
           `volumePaneByDefault` to `StockChart` (paneLook.js): Volume is in its own
           pane unless the member chose Overlay on price (`cs.volume.displayIn`).
           Without these inputs Chart Data asked the settings-only question, which
           reads the long-inert `separatePane: false`, answered BAND, and listed
           Volume inside PRICE while the chart drew it below. */
        volumeOpts={{ volumeSeparatePane: stockChartProps?.volumeSeparatePane === true, volumePaneByDefault: true, blankVolume: false }}
        onChange={updateFromSettingsModal}
        historyKey={indicatorHistoryKey}
        historyUserId={historyUserId}
        onApplyThemeAll={onApplyThemeAll}
        onApplyThemeAllWidgets={onApplyThemeAllWidgets}
        applyToAllCharts={applyToAllCharts}
        onAdjustWatermark={onAdjustWatermark ? () => { onAdjustWatermark(); setSettingsOpen(false) } : null}
        onResetWatermark={onResetWatermark}
        watermarkCustomized={watermarkCustomized}
        savedColors={savedColors}
        onSaveColor={saveColor}
        onDeleteColor={deleteColor}
        themeVars={menuVars}
        /* Volume's placement is the MEMBER'S choice here (owner 11-16 — Display in:
           Own pane / Overlay on price), so the Separate pane toggle is live. Only a
           host that forces the pane through stockChartProps fixes it. */
        volumePaneFixed={stockChartProps?.volumeSeparatePane === true ? VOLUME_PANE_SURFACE_FIXED : null}
        /* ⭐ THE AUTHORING DOOR, ON THE ONE SURFACE A CHARTING MEMBER LIVES ON.
           The Indicators tab renders "+ New Formula" only when it is handed one
           (absent prop ⇒ absent door), and this is the handler that reaches the
           single mounted `BuilderSheet`. */
        onCreateFormula={openFormulaBuilder}
        onCreateIndicator={openCreateIndicator}
        onOpenBuilderDoor={openBuilderDoor}
        definitionDoors={definitionDoors}
        chartFeatures={chartFeatures}
        onIndicatorFirstAdd={onSettingsFirstAdd}
      />
      {/* The Create Indicator dock host. Always mounted (so the panel can portal
          into it the moment it opens) and `display: none` while empty, so a closed
          pane is exactly what it was. */}
      <div ref={setStudioDockHost} className={styles.studioDock}
        data-studio-dock={studioDocked ? 'dock' : (studioOpen ? 'overlay' : 'closed')} />
    </div>
  )
}

/** (review of #2947, speed follow-up) The window a typed ticker's chart will read at the member's date (chart/viewWindow),
 *  null at the present or on D/W/M: the typed warm then warms THAT key, never the plain one. */
function _typedViewWindow(member, tf) {
  try { return viewWindowOfMemberDate(memberViewDate(member), tf) } catch { return null }
}

// ⚡ (2026-11-30, the 40 ms flip program) A PANE RENDERS WHEN WHAT IT IS ASKED FOR CHANGES (samePaneProps.js): its host's
// fresh `stockChartProps` / `slots` literals of equal structure no longer re-render every double-buffer layer's pane on
// every widget render (13 ChartPane renders a flip, profiled). Its own state, context and a changed prop render it as
// before.
export default memo(forwardRef(ChartPane), samePaneProps)
