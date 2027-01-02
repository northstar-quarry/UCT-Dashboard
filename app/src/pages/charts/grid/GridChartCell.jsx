// app/src/pages/charts/grid/GridChartCell.jsx
//
// One cell of the Multi-Chart grid: a controlled {sym, tf} chart composed on
// StockChart directly (NOT ChartWidget — the workspace widget's symbol comes
// from the 4-color-group model, which caps independent tickers at 4). The
// header mirrors the workspace ChartWidget header 1:1 so grid cells look
// UNIFORM with the primary chart (owner request): logo + full company name +
// day gain + gear (top row); the 8-button timeframe bar +
// Market Cap / Next Earnings / UCT Rating + session toggle + live clock
// (second row). The meta + session block collapse via container query in
// dense/narrow cells (see MultiChartGrid.module.css). Exported as React.memo —
// the container hands every prop with a stable identity so a mouse sweep across
// the grid re-renders zero charts.
//
// ⭐ OWNER 2026-12-05 (1a): a cell draws the member's MAIN chart, sized for the cell. Its look is
// paneLookProps (ChartPane's own authority), its settings are the main chart's blob, and every settings
// edit made here is written TO the main chart (`writeMainChart`). A per-cell fork stored before
// (`cell.settings`, `cell.chartType`) is not read: it stays in the member's grid state, untouched.

import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import StockChart from '../../../components/StockChart'
import ErrorBoundary from '../../../components/ErrorBoundary'
import { noteChartFault } from '../chartFaults'
import { useFlagged } from '../../../hooks/useFlagged'
import useWatchlistAlerts from '../../../hooks/useWatchlistAlerts'
import { alertRefusal, REFUSAL_MS } from '../../../lib/priceAlert'
import { alertPriceText } from '../../../lib/alertPrice'
import CellChartHeader from '../../../components/chart/pane/CellChartHeader'
import { useCellSession, useCellStats } from '../../../components/chart/pane/useCellChart'
import useTickerMeta from '../../../hooks/useTickerMeta'
import usePreferences from '../../../hooks/usePreferences'
import useKeepOnScreen from '../../../hooks/useKeepOnScreen'
// (2026-12-02) a keyed reader (hooks/usePreferences `keys`): this renders again only when one of these changes, not on
// every save of any preference (the board saves its layout and linked tickers while the member works)
const PREF_KEYS = ['chart_settings', 'charts_vol_pane_pct']
import useChartSurfaceSettings from '../../../components/chart/pane/useChartSurfaceSettings'
import { mergeChartSettings, mergeSettingsOverride } from '../../../components/chart/chartDefaults'
import { paneLookProps, paneVolumePct } from '../../../components/chart/pane/paneLook'
import { cellPatch, gridCellKey } from './gridAgentAdapter'
import UIcon from '../../../components/ui/UIcon'
import wsStyles from '../ChartsWorkspace.module.css'
import styles from './MultiChartGrid.module.css'
import { shortcutClaimsKey } from '../../../components/chart/keyboardShortcuts'
import { chordById, matchesChord } from '../../command/chords.js'
import { resolveShowExtended } from '../../../utils/viewSession'
import useSoloSwitch from '../../../components/chart/useSoloSwitch'
import { PaintMemberContext } from '../../../components/chart/paintLog'
import OlderBarsNote from '../../../components/chart/pane/OlderBarsNote'
import PendingSwitchCue, { usePendingCue } from '../../../components/chart/PendingSwitchCue'
import { followRange } from './rangeSyncBus'
import CellChartLayers from './CellChartLayers'
import { createCellTyping } from './gridTypedLayer'
import { gridAxisKeepOn } from '../../../components/chart/pressSwitch'
import { refocusAfterPaint } from './refocusAfterPaint'
import { keysToChart } from '../../../components/chart/keysToChart'

// ⛔ Resolved ONCE at module scope: a lookup inside the handler would re-scan the
// table on every keystroke, and a miss would silently disable the binding.
const SHIFT_F = chordById('SHIFT_F')

// Dense grids (9+ cells) cap the volume pane so the price pane keeps its room.
const DENSE_VOLUME_PCT_MAX = 9

// Letters only, no modifier combos. Period allowed for class-share tickers
// (BRK.B). Digits are deliberately EXCLUDED — they are timeframe shortcuts,
// and no US ticker starts with a digit. Once the search box has focus it
// accepts digits normally; this regex only decides what OPENS it.
const TICKER_KEY_RE = /^[A-Za-z.]$/

function GridChartCell({
  cell,               // {id, sym|null, tf} — controlled; sym null = empty slot
  badge,              // {changePct, tier, rationale, engine} | null — Groups mode scanner badge (Task 15; engine = provenance dot, T8)
  rationale,          // static rationale string, mirrors badge.rationale — used as the badge's title tooltip
  scanning,           // bool — Groups Mode toggle is ON; empty cells show the scan-prompt copy
  onChange,           // (nextCell, {show}?) => void — container merges + debounce-persists; `show()` puts a new ticker's hidden chart on screen at once, called right before the write
  crosshairBus,       // {emit(sourceId,payload), subscribe(fn)} | null (null = sync off)
  rangeBus,           // {emit(sourceId,payload), subscribe(fn)} | null (null = sync off) — mirrors crosshairBus for visible time-range
  axisTextMax = null, // px cap on the axes' text (MultiChartGrid's density)
  ownSettings = false, // owner 2026-12-23: chart-settings sync OFF — this chart draws and keeps its own settings
  dense,              // bool — the grid has 9+ cells: the volume pane is capped at DENSE_VOLUME_PCT_MAX
  writeMainChart,     // (nextFullSettings) => void | null — where this cell's settings edits land: the MAIN chart. null (screener) = edits are not saved
  mainChartSource,    // the main chart's raw settings blob from the board IN MEMORY (ChartsWorkspace); undefined = read it from the saved preferences
  isActive,           // () => boolean — active-cell gate for StockChart hotkeys
  dailyDefaultBars,   // container passes 90 on dense grids (>9 cells), else 126
  canvasTheme,        // 'sunrise' | null — threaded from WorkspaceContext
  historyKey = null,  // whose Undo list this chart's indicator changes go on (MultiChartGrid); null = this mount's own
  toolbarApiRef = null, // the grid's holder for this chart's toolbar API: its settings window's doors (MultiChartGrid)
  onOpenSettings,     // opens the grid's Chart settings dialog (the main chart's); null = no gear
  onBarsReady,        // (shownSym | null) => void — the symbol this cell shows with its bars in, told when it changes: the grid frees its mount-queue slot
  isMaximized,        // this cell is expanded to fill the whole grid body
  hiddenBehindMax = false, // another cell is maximized over this one: sync views are held until it shows again
  onToggleMaximize,   // () => void — expand/restore this cell
  chartApiById,       // the workspace's chart registry (ref) — this cell's UCT Agent adapter lives in it (gridAgentAdapter.js)
  onAgentChange,      // (write) => void — runs the Agent's write to this cell, so it counts as the Agent's ("the one you just changed")
  typedLayer = null,  // the grid's one hidden chart (gridTypedLayer): the cell typed into draws the ticker there before Enter | null = none
  viewExtRef,         // ref — the extended-hours setting this cell draws with, told to the grid (useWorkedCellWarm)
  groupsActive,       // () => boolean — Groups mode: a new ticker here refills the whole grid
  pageTag = null,     // Scan (owner 2026-12-23): {rank, total, metric, isNew} — this chart's place in the list | {pinned} | null
  pinned = false,     // Scan: this chart stays put while the rest of the grid flips
  onTogglePin = null, // Scan: () => void — pin / unpin this chart; null = not scanning (no pin button)
  deepWarm,           // bool — this cell is MAXIMIZED; pre-load full history for instant scroll-back (StockChart deepWarm). Gated on maxId (not hover) so the React.memo "hover sweep re-renders zero charts" contract holds.
}) {
  // ⭐ (2026-12-09) THE BOARD'S OWN SWITCH (chart/useSoloSwitch): `sym` is what this cell DRAWS, held on the old symbol
  // until the new one can paint whole (hooks/useSymbolHandoff), and every identity reader below reads it (ChartWidget's
  // rule: never a new name over old candles). `cell.sym` stays the request and the only symbol anything writes.
  const extRef = useRef(true)   // this cell's extended-hours setting (resolved below), read when a switch starts
  const { sym, member, search, primeTf, nearTfs, showNow } = useSoloSwitch(cell.sym || null, cell.tf, extRef)
  const pendingCueSym = usePendingCue(cell.sym || null, sym)
  // ⚡ (2026-12-30) ...and named for this chart's hidden layer while it has the grid's (gridTypedLayer), as a /charts chart's search does
  const typingRef = useRef(null)
  const [typing] = useState(() => (typedLayer ? createCellTyping(() => (typedLayer.holds(cell.id) ? typingRef.current : null)) : null))
  typingRef.current = { sym, tf: cell.tf, ext: extRef.current, member }
  const typed = useMemo(() => (typing ? typing.search(search) : search), [typing, search])

  // ── Header data (mirrors ChartWidget so grid cells match the primary chart) ──
  const { prefs } = usePreferences(true, { keys: PREF_KEYS })
  const meta = useTickerMeta(sym)
  const headerLabel = meta?.name || sym || ''

  // ⭐ (2026-12-10) WHAT THIS CELL SHOWS, told to the grid's mount queue (MultiChartGrid): the chart's own ready signal for
  // its first symbol (it fires once per mount), and from then on each symbol the switch shows, which it does only once
  // that symbol's bars can paint or cannot be had (hooks/useSymbolHandoff). Nothing shown: null.
  const chartReadyRef = useRef(false)
  const shownRef = useRef(sym)
  shownRef.current = sym
  const handleBarsReady = useCallback(() => { chartReadyRef.current = true; onBarsReady?.(shownRef.current) }, [onBarsReady])
  useEffect(() => {
    if (!sym) { chartReadyRef.current = false; onBarsReady?.(null) } else if (chartReadyRef.current) onBarsReady?.(sym)
  }, [sym, onBarsReady])

  const { isFlagged, toggle: toggleFlag } = useFlagged()
  const [flagToast, setFlagToast] = useState(null)
  useEffect(() => {
    if (!flagToast) return
    const t = setTimeout(() => setFlagToast(null), 1400)
    return () => clearTimeout(t)
  }, [flagToast])

  const searchRef = useRef(null)
  const focusableRef = useRef(null)

  // ── Crosshair sync (ref-bus pattern, ChartWidget parity) ──
  const cellIdRef = useRef(null)
  if (!cellIdRef.current) cellIdRef.current = `g${Math.random().toString(36).slice(2, 9)}`
  const reportCrosshair = useCallback((payload) => {
    crosshairBus?.emit(cellIdRef.current, payload)
  }, [crosshairBus])
  // Imperative bus hand-off (ChartWidget parity): StockChart applies each
  // payload directly, so a 16-cell board costs ZERO re-renders per mouse move
  // instead of one per cell — that render storm is what made synced crosshairs
  // step and skip. Returning a no-op unsubscribe when the Sync toggle is off
  // also means StockChart's applier is simply never called, so nothing can be
  // left frozen on screen.
  const subscribeCrosshair = useCallback((cb) => {
    if (!crosshairBus || !sym) return () => {}
    return crosshairBus.subscribe(({ sourceId, payload }) => {
      if (sourceId !== cellIdRef.current) cb(payload)
    })
  }, [crosshairBus, sym])

  // ── Time-range sync (mirrors the crosshair ref-bus; echo-guarded in StockChart) ──
  // Only a move the member made is sent. A chart framing its own new ticker or
  // timeframe must not pull every other cell out of the place they were left.
  const reportRange = useCallback((payload, { memberMoved } = {}) => {
    if (memberMoved) rangeBus?.emit(cellIdRef.current, payload)
  }, [rangeBus])
  // Followed once a frame with the newest view, and held while this cell sits hidden behind a maximized chart; it lands
  // when the grid is shown again (rangeSyncBus.followRange, owner 12-27: a synced drag / zoom must stay smooth).
  const hiddenRef = useRef(!!hiddenBehindMax)
  hiddenRef.current = !!hiddenBehindMax
  const rangeFlushRef = useRef(null)
  const subscribeTimeRange = useCallback((cb) => {
    if (!rangeBus || !sym) return () => {}
    const f = followRange(rangeBus, () => cellIdRef.current, cb, { isHidden: () => hiddenRef.current })
    rangeFlushRef.current = f.flush
    return () => { f.off(); if (rangeFlushRef.current === f.flush) rangeFlushRef.current = null }
  }, [rangeBus, sym])
  useEffect(() => { if (!hiddenBehindMax) rangeFlushRef.current?.() }, [hiddenBehindMax])
  // The member's hand on this chart makes it the one that drives the others (a follower's echo can't pull it back).
  const claimRange = useCallback(() => { rangeBus?.claim?.(cellIdRef.current) }, [rangeBus])

  const cellKeyRef = useRef(null)   // the region's own key handler, for a key pressed before the refocus (refocusAfterPaint)
  const handleSymbolChange = useCallback((s) => {
    if (!s) return
    const next = String(s).toUpperCase()
    onChange({ ...cell, sym: next }, { show: () => showNow(next) })
    // Refocus the chart region so pick-ticker → type-next-ticker flows without
    // re-clicking (ChartWidget parity).
    if (gridAxisKeepOn()) refocusAfterPaint(() => focusableRef.current, (e) => cellKeyRef.current?.(e))
    else requestAnimationFrame(() => focusableRef.current?.focus({ preventScroll: true }))
  }, [cell, onChange, showNow])

  const handleTfChange = useCallback((tf) => {
    if (tf === cell.tf) return
    onChange({ ...cell, tf })
  }, [cell, onChange])
  // (2027-01-02) a timeframe chosen with the mouse or in the menu gives the keyboard back to the cell's chart too
  const handleTfChosen = useCallback((from) => { keysToChart(focusableRef.current, from) }, [])

  // The member's MAIN chart settings — what every cell draws (owner 2026-12-05, 1a). On /charts the board
  // hands the blob from its IN-MEMORY layout (`mainChartSource`): the saved pref lags the board's autosave,
  // and an in-cell edit read back from it would snap back. Elsewhere (the screener) the prefs resolution,
  // the same one ChartPane uses. Identity-stable either way (StockChart memo dep).
  const { ownChartSource, write: ownChartWrite } = useChartSurfaceSettings({ stored: null })
  // Owner 2026-12-23: with chart-settings sync OFF a chart that has its own look (`cell.settings`, written by its first
  // edit) draws it; one never edited still draws the main chart's until it is.
  const settingsOverride = ownSettings && cell?.settings
    ? cell.settings
    : (mainChartSource !== undefined ? mainChartSource : ownChartSource)

  // ⛔⛔ THE CELL'S WRITE SINK. Without it StockChart writes every edit that is not an overridden key
  // (and `indicatorInstances` is a NEW array after any add, hide or remove) into the member's GLOBAL
  // chart_settings seed. Every edit goes to the main chart instead; with no writer (the screener) it is
  // dropped. Identity-stable (StockChart keys effects off it): live values come via refs.
  const liveRef = useRef(null)
  // (2026-12-19) no board writer (the screener's grid): the own-chart write, which reaches the main chart too
  liveRef.current = { writeMainChart: writeMainChart || ownChartWrite, ownSettings, cell, onChange }
  const persistMainChart = useCallback((next) => {
    if (!next || typeof next !== 'object') return
    const live = liveRef.current
    // sync OFF: the edit is this chart's alone (its whole settings blob, onto the cell)
    if (live?.ownSettings && live.onChange && live.cell) { live.onChange({ ...live.cell, settings: next }); return }
    live?.writeMainChart?.(next)
  }, [])

  // What the canvas draws with: the main chart's blob over the member's seed (StockChart's own merge).
  // ⭐ this cell's own name for its chart's notes (`OlderBarsNote`): one script id is drawn by many cells
  const noticeScope = useId()
  const effectiveCs = useMemo(() => {
    const base = mergeChartSettings(prefs.chart_settings)
    return settingsOverride ? mergeSettingsOverride(base, settingsOverride) : base
  }, [prefs.chart_settings, settingsOverride])
  // Header stats read the main blob over the DEFAULTS, as ChartPane's `cs` does (the canvas above merges over the seed).
  const headerCs = useMemo(() => mergeChartSettings(settingsOverride || prefs.chart_settings), [settingsOverride, prefs.chart_settings])
  // The header's stats and session switch, and the header itself (CellChartHeader), are shared with every other sheet of
  // charts (the breadth drill's Grid), so a cell's header looks and works the same wherever it is.
  const { metaItems, shownCustomStats, onHeaderCustomStats, nextEarningsHintDate, isEcon } = useCellStats({
    sym, headerCs, enabled: !!sym, companyName: headerLabel || null,
  })
  const extHoursOn = resolveShowExtended(effectiveCs)
  extRef.current = extHoursOn
  if (viewExtRef) viewExtRef.current = extHoursOn
  const { isDWMtf, sessionView, setSessionView, session: sessionCfg } = useCellSession({
    sym, tf: cell.tf, effectiveCs, persist: persistMainChart, isEcon,
  })
  const badgeSig = badge ? `${badge.tier || ''}${Number.isFinite(badge.changePct) ? badge.changePct.toFixed(1) : ''}` : ''

  // ⭐ UCT AGENT ADAPTER (agent/host.js, gridAgentAdapter.js). The same read + commit a ChartWidget registers. A ticker
  // or timeframe goes through this cell's `onChange` (what its timeframe bar and ticker search call); SETTINGS go to the
  // MAIN chart (owner 2026-12-05, 1a), like every other settings edit on a cell. `cs` is what this cell draws with (plus
  // the D/W/M session, which a cell keeps in local state); `stored` is the main chart's raw blob, so an exact Undo
  // writes back what was there. No writer (the screener): a settings change is refused.
  const dateNavRef = useRef(null)
  const handleDateNavApi = useCallback((api) => { dateNavRef.current = api }, [])
  const agentCs = useMemo(() => (
    isDWMtf && sessionView === 'extended' ? { ...effectiveCs, sessionView } : effectiveCs
  ), [effectiveCs, isDWMtf, sessionView])
  const agentRef = useRef(null)
  agentRef.current = { cell, onChange, onAgentChange, groupsActive, cs: agentCs, stored: settingsOverride || null, seed: prefs.chart_settings, writeMainChart, isDWMtf, sessionView }
  useEffect(() => {
    if (!chartApiById) return undefined
    const key = gridCellKey(cell.id)
    const map = chartApiById.current
    map.set(key, {
      agent: {
        read: () => {
          const r = agentRef.current
          return { chartId: r.cell.id, tabId: null, groupKey: null, symbol: r.cell.sym || null, tf: r.cell.tf, cs: r.cs, stored: r.stored }
        },
        drawSym: () => agentRef.current.cell.sym || null,
        view: () => dateNavRef.current?.getDateMeta?.() || null,
        goToDate: (ms) => dateNavRef.current?.goToDate?.(ms),
        canManageIndicators: () => !!agentRef.current.cell.sym,
        commit: (patch) => {
          const r = agentRef.current
          // Groups mode: a new ticker refills every cell with its group (MultiChartGrid's peer fill), not this one
          if (patch.symbol && r.groupsActive?.()) return false
          const hasSettings = 'settings' in patch
          if (hasSettings && !r.writeMainChart) return false
          if (hasSettings && r.isDWMtf) {
            const want = patch.settings?.sessionView === 'extended' ? 'extended' : 'regular'
            if (want !== r.sessionView) setSessionView(want)
          }
          const { settings, ...cellPart } = patch
          const write = () => {
            // null = the main chart had no blob of its own (the seed drew): write the seed's look back. The blob goes as
            // written (its `sessionView` is a saved main-chart setting too), so the read-back matches it exactly.
            if (hasSettings) r.writeMainChart(settings == null ? mergeChartSettings(r.seed) : settings)
            if (Object.keys(cellPart).length) r.onChange(cellPatch(r.cell, cellPart))
          }
          if (r.onAgentChange) r.onAgentChange(write)
          else write()
          return true
        },
      },
    })
    return () => { map.delete(key) }
  }, [chartApiById, cell.id, setSessionView])

  const handleChartClick = useCallback(() => {
    const ae = document.activeElement
    if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable)) return
    focusableRef.current?.focus({ preventScroll: true })
  }, [])

  const handleCellKeyDown = useCallback((e) => {
    const tgt = e.target
    // SELECT included (unlike ChartWidget): the TF <select> lives near the
    // focus wrapper — typing while it has focus must jump options natively,
    // never hijack into type-to-search.
    if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.tagName === 'SELECT' || tgt.isContentEditable)) return
    // ⛔ `!e.repeat`: a held chord auto-repeats ~30x/sec and this is a TOGGLE.
    // S2 CP2 - this surface reads the DECLARED chord table instead of spelling the
    // modifier set out inline. Behaviour is identical by construction and proved so
    // over the whole modifier matrix in chords.identity.test.js.
    // ⛔ `!e.repeat` stays HERE, not in the table: a held chord auto-repeats ~30x/sec
    // and this binding is a TOGGLE. That is a property of the binding, not the chord.
    if (matchesChord(e, SHIFT_F) && !e.repeat) {
      if (!sym) return   // empty cell: flagging null would poison the Flagged list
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
    if (!TICKER_KEY_RE.test(e.key)) return
    e.preventDefault()
    e.stopPropagation()   // typed ticker chars must never reach tool/TF hotkeys
    searchRef.current?.openWith(e.key)
  }, [sym, isFlagged, toggleFlag])
  cellKeyRef.current = handleCellKeyDown

  // ── Right-click menu (clean grid menu — Option B from the design review) ──
  // The default app-root menu's "Chart settings" is unreachable in lite cells
  // (it routes through the drawing toolbar, which never mounts here), and the
  // J2 Add-to-Portfolio menu carries a GLOBAL chart-type submenu that would
  // silently restyle every chart in the app. So cells own a minimal menu:
  // alert · reset view · chart settings (→ the main chart's dialog, when this host has one).
  const { createAlert } = useWatchlistAlerts()
  const [ctxMenu, setCtxMenu] = useState(null)
  const ctxMenuRef = useRef(null)
  useKeepOnScreen(ctxMenuRef, !!ctxMenu)   // by its measured size: it grows with the bar-report and alert rows
  const [ctxToast, setCtxToast] = useState(null)
  const closeCtx = useCallback(() => setCtxMenu(null), [])
  // the menu holds one ticker's price: it closes with that ticker (ChartWidget's rule, 2026-12-29), also when the cell is emptied
  if (ctxMenu && ctxMenu.sym !== sym) closeCtx()
  useEffect(() => {
    if (!ctxToast) return undefined
    const t = setTimeout(() => setCtxToast(null), ctxToast.length > 60 ? REFUSAL_MS : 1800)
    return () => clearTimeout(t)
  }, [ctxToast])
  const handleBarContextMenu = useCallback((p) => {
    try { p.event?.preventDefault?.() } catch { /* noop */ }
    setCtxMenu({
      sym: shownRef.current,
      x: Math.max(6, p.clientX), y: Math.max(6, p.clientY),
      price: p.clickPrice, currentPrice: p.currentPrice, resetView: p.resetView,
      reportItem: p.reportItem || null,
    })
  }, [])
  const handleSetAlert = useCallback(() => {
    const price = ctxMenu?.price
    if (!Number.isFinite(price) || !sym) { closeCtx(); return }
    const dir = (Number.isFinite(ctxMenu?.currentPrice) && price < ctxMenu.currentPrice) ? 'below' : 'above'
    closeCtx()
    // "Set" is the server's answer, never ours: it refuses a symbol it cannot check, and says why.
    Promise.resolve(createAlert(sym, price, dir))
      .then((r) => setCtxToast(alertRefusal(r) || `Alert set: ${sym} ${dir} ${alertPriceText(sym, price)}`))
      .catch(() => setCtxToast('Could not set alert'))
  }, [ctxMenu, sym, createAlert, closeCtx])

  // the hidden chart goes to the cell the keyboard is in, never to one the mouse only crosses (a hover sweep renders no chart)
  const takeLayer = typedLayer ? () => typedLayer.take(cell.id) : undefined
  const chartError = <div className={styles.cellError} role="alert">This chart hit an error. Change its ticker or timeframe to try again.</div>
  const asLayers = (chart) => (typedLayer ? (
    <CellChartLayers layer={typedLayer} typing={typing} cellId={cell.id} member={member} headerCs={headerCs} effectiveCs={effectiveCs}
      crosshairBus={crosshairBus} rangeBus={rangeBus} sourceId={cellIdRef.current} hiddenRef={hiddenRef} rangeFlushRef={rangeFlushRef} fallback={chartError}>
      {chart}
    </CellChartLayers>
  ) : chart)

  return (
    <div className={styles.cell} data-grid-cell-id={cell.id} data-widget-id={cell.id} onPointerDownCapture={claimRange} onWheelCapture={claimRange} onFocusCapture={takeLayer}>
      {/* ⭐⭐ The main chart's header (owner 2026-12-19): ONE row, the one component every sheet of charts wears */}
      <CellChartHeader
        className={styles.cellHead}
        sym={sym}
        tf={cell.tf}
        headerCs={headerCs}
        effectiveCs={effectiveCs}
        canvasTheme={canvasTheme}
        companyName={meta?.name || null}
        metaItems={metaItems}
        isEcon={isEcon}
        onTf={handleTfChange}
        onTfChosen={handleTfChosen}
        onTfIntent={primeTf}
        onTfsNear={nearTfs}
        persist={persistMainChart}
        session={sessionCfg}
        dateNavRef={dateNavRef}
        tailSig={`${badgeSig}|${pageTag?.rank || ''}${pageTag?.metric || ''}${pageTag?.isNew ? 'n' : ''}`}
        tail={(sym && (badge || pageTag?.rank)) ? (<>{sym && badge && (
            <span
              className={styles.cellBadge}
              title={rationale || undefined}
              aria-label={`today ${badge.changePct ?? '—'}%, ${badge.tier || 'holding'}`}
            >
              {badge.tier && <span className={styles.cellBadgeTier}>{badge.tier[0].toUpperCase()}</span>}
              {badge.engine && <span title="Added by the theme engine" style={{ width: 5, height: 5, borderRadius: '50%', background: 'var(--text-muted, #6b7280)', display: 'inline-block', opacity: 0.7, flex: '0 0 auto' }} />}
              {Number.isFinite(badge.changePct) && (
                <span style={{ color: badge.changePct >= 0 ? '#22c55e' : '#f87171' }}>
                  {badge.changePct >= 0 ? '+' : ''}{badge.changePct.toFixed(1)}%
                </span>
              )}
            </span>
          )}
          {sym && pageTag && pageTag.rank && (
            <span className={styles.pageTag} title={`Number ${pageTag.rank} of ${pageTag.total} in the list${pageTag.isNew ? ', new since you last opened it' : ''}`} data-testid="cell-page-tag">
              {pageTag.isNew && <span className={styles.pageNew} aria-label="new" />}
              {pageTag.metric && <span className={styles.pageMetric}>{pageTag.metric}</span>}
              <span className={styles.pageRank}>#{pageTag.rank}</span>
            </span>
          )}</>) : null}
        identity={{
          searchRef,
          boundsRef: focusableRef,
          onSymbolChange: handleSymbolChange,
          onTypedIntent: typed.onTypedIntent,
          onTypedCandidates: typed.onTypedCandidates,
          onTypedLocal: typed.onTypedLocal,
        }}
        rightSlot={(
          <>
            {onTogglePin && (
              <button
                type="button"
                className={`${styles.cellIconBtn} ${styles.pinBtn}${pinned ? ' ' + styles.pinOn : ''}`}
                data-guide="chart.cellPin"
                aria-pressed={pinned}
                aria-label={pinned ? 'Unpin this chart' : 'Pin this chart while the grid flips'}
                title={pinned ? 'Pinned: stays put while the grid flips. Click to unpin' : 'Pin: keep this chart while the rest of the grid flips'}
                onClick={() => onTogglePin()}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill={pinned ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><path d="M9 4h6l-1 6 4 3v2H6v-2l4-3zM12 15v6" /></svg>
              </button>
            )}
            {onOpenSettings && (
              <button
                type="button"
                className={wsStyles.chartSettingsBtn}
                onClick={() => onOpenSettings()}
                title="Chart settings: your main chart, which every chart here follows"
                aria-label="Chart settings"
                data-guide="chart.cellSettings"
              >
                <UIcon name="gear" size={15} gold={false} />
              </button>
            )}
            <button
              type="button"
              className={styles.cellIconBtn}
              data-guide="chart.cellMaximize"
              onClick={() => onToggleMaximize?.()}
              title={isMaximized ? 'Restore grid' : 'Maximize this chart'}
              aria-label={isMaximized ? 'Restore grid' : 'Maximize this chart'}
            >
              <UIcon name={isMaximized ? 'collapse' : 'expand'} size={14} />
            </button>
          </>
        )}
      />
      <div
        ref={focusableRef}
        className={styles.cellChart}
        tabIndex={0}
        onClick={handleChartClick}
        onKeyDown={handleCellKeyDown}
      >
        {sym ? (
          <ErrorBoundary key={cell.id} resetKey={`${sym}|${cell.tf}`} onError={() => noteChartFault(cell.id)} fallback={chartError}>
          <PaintMemberContext.Provider value={member}>
          {asLayers(<StockChart
            sym={sym}
            tf={cell.tf}
            viewLockKey={null}
            /* ⭐ PHASE C TASK 12 — WHICH CHART. `cell.id` is minted by
               `gridLayouts.genId()` and PERSISTED in `multichart_state`, so it
               survives a reload; that is the whole requirement for scoping an
               alert to a cell.

               ⚠️ INERT UNTIL THIS CELL HAS A TOOLBAR. The alert bell lives in
               `ChartToolbar`, which `StockChart` mounts only under
               `showDrawingTools` — and this cell passes `false` (see below). So
               today this supplies the id and nothing consumes it; it is here so
               that whenever the grid gains the toolbar the id is the PERSISTED
               one rather than a fresh per-mount guess, which is the failure the
               `chartId` prop's own comment names. */
            chartId={cell.id}
            noticeScope={noticeScope}
            onSymbolChange={handleSymbolChange}
            onTfChange={handleTfChange}
            onOpenSettings={onOpenSettings}
            toolbarApiRef={toolbarApiRef}
            indicatorHistoryKey={historyKey}
            onDateNavApi={handleDateNavApi}
            onBarContextMenu={handleBarContextMenu}
            onCrosshairMove={crosshairBus ? reportCrosshair : null}
            subscribeCrosshair={subscribeCrosshair}
            onTimeRangeChange={rangeBus ? reportRange : null}
            subscribeTimeRange={subscribeTimeRange}
            /* Grid lite profile — the workspace chart look without the
               speculative warms, patterns, or per-instance hotkey ownership.
               ⭐ Owner 2026-12-27: a /charts Multi Chart cell has the drawing toolbar, as the main chart does. Without
               it the legend sat under an EMPTY toolbar band (the big gap under the header) and nothing could be drawn.
               hideReplay/hidePatterns/hideCompare trim that toolbar to the grid profile. The screener's results grid
               (no `writeMainChart`) stays read-only: it has no settings gear and no tools. */
            showDrawingTools={writeMainChart != null}
            legendFlush={writeMainChart == null}
            /* Owner 2026-12-23: the arrow before the date folds the indicator rows away, as on a workspace chart. */
            studyFold
            showSavedDrawings
            hideReplay
            hidePatterns
            hideCompare
            hideCountdown
            disablePatterns
            backgroundWarm={false}
            deepWarm={deepWarm}
            onBarsReady={handleBarsReady}
            hotkeysActive={isActive}
            {...paneLookProps({ cs: effectiveCs, theme: canvasTheme, prefs })}
            volumePaneHeightPct={dense ? Math.min(paneVolumePct(prefs), DENSE_VOLUME_PCT_MAX) : paneVolumePct(prefs)}
            /* Sized for a cell (owner's mini-chart declutter): the header already shows the logo and the
               full company name, so the big canvas watermark is off in the grid. */
            hideWatermark
            carryDragPlacement={false}
            keepPresentOnSymbolChange
            dragMeasure
            lockWatermark
            dailyDefaultBars={dailyDefaultBars || 126}
            settingsOverride={settingsOverride}
            nextEarningsHint={nextEarningsHintDate}
            headerCustomStats={shownCustomStats}
            onHeaderCustomStats={shownCustomStats ? onHeaderCustomStats : null}
            onSettingsPersist={persistMainChart}
            sessionView={sessionView}
            hideExtHoursToolbarToggle
            axisTextMax={axisTextMax}
          />)}
          </PaintMemberContext.Provider>
          {typedLayer ? null : <OlderBarsNote settings={effectiveCs} noticeScope={noticeScope} />}
          {pendingCueSym ? <PendingSwitchCue sym={pendingCueSym} /> : null}
          </ErrorBoundary>
        ) : (
          <button
            type="button"
            className={styles.cellEmpty}
            onClick={() => searchRef.current?.openWith('')}
          >
            <span className={styles.cellEmptyPlus}>+</span>
            {scanning ? 'Type a ticker → fill its group' : 'Add ticker'}
          </button>
        )}
        {flagToast && (
          <div className={wsStyles.flagToast}>
            {flagToast === 'flagged' ? `⚑ ${sym} added to Flagged` : `${sym} removed from Flagged`}
          </div>
        )}
        {ctxToast && <div className={wsStyles.flagToast}>{ctxToast}</div>}
      </div>

      {ctxMenu && (
        <>
          <div
            className={wsStyles.chartCtxBackdrop}
            onClick={closeCtx}
            // touch-menu: the backdrop only CLOSES the chart menu
            onContextMenu={(e) => { e.preventDefault(); closeCtx() }}
          />
          <div ref={ctxMenuRef} className={wsStyles.chartCtxMenu} style={{ left: ctxMenu.x, top: ctxMenu.y }} role="menu" data-guide="chart.contextMenu">
            {Number.isFinite(ctxMenu.price) && (
              <button type="button" className={wsStyles.chartCtxItem} data-menu-id="set-alert" onClick={handleSetAlert}>
                <UIcon name="bell" size={14} className={wsStyles.chartCtxIcon} />
                Set alert @ {alertPriceText(sym, ctxMenu.price)}
              </button>
            )}
            <button type="button" className={wsStyles.chartCtxItem} onClick={() => { ctxMenu.resetView?.(); closeCtx() }}>
              <UIcon name="refresh" size={14} className={wsStyles.chartCtxIcon} />Reset view
            </button>
            {onOpenSettings && (
              <button type="button" className={wsStyles.chartCtxItem} onClick={() => { onOpenSettings(); closeCtx() }}>
                <UIcon name="gear" size={14} className={wsStyles.chartCtxIcon} />Chart settings
              </button>
            )}
            {ctxMenu.reportItem && (
              <button type="button" className={wsStyles.chartCtxItem} data-menu-id="report-bar" onClick={() => { const it = ctxMenu.reportItem; closeCtx(); it.onSelect() }}>
                <UIcon name="flag" size={14} className={wsStyles.chartCtxIcon} />{ctxMenu.reportItem.label}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  )
}

export default memo(GridChartCell)
