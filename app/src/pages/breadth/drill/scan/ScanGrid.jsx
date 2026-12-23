import { lazy, memo, Suspense, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { WorkspaceContext } from '../../../charts/WorkspaceContext'
import StockChart from '../../../../components/StockChart'
import ErrorBoundary from '../../../../components/ErrorBoundary'
import Select from '../../../../components/ui/Select'
import { PANE_LOOK } from '../../../../components/chart/pane/paneLook'
import { mergeChartSettings, mergeSettingsOverride } from '../../../../components/chart/chartDefaults'
import usePreferences from '../../../../hooks/usePreferences'
import { prefetchListDeep } from '../../../../utils/barsWarm'
import { GRID_SORTS, sortGridRows } from './gridSort'
import { DRILL_POPOVER_ATTR } from './scanFacets'
import { claimMount, releaseMount, noteScroll } from './gridMountQueue'
import CellChartHeader from '../../../../components/chart/pane/CellChartHeader'
import { useCellSession, useCellStats } from '../../../../components/chart/pane/useCellChart'
import { headerMenuOwnsEscape, watchHeaderMenuEscape } from '../drillEscape'
import UIcon from '../../../../components/ui/UIcon'
import wsStyles from '../../../charts/ChartsWorkspace.module.css'
import styles from './ScanDeck.module.css'

// GRID — the whole list as a sheet of real UCT charts (StockChart with the
// member's /charts look), so a glance down the sheet shows which setups are worth
// a closer look.
//
// ⭐ OWNER RULES (2026-11-09, round 2 the same evening):
//  • The scroll wheel SCROLLS THE SHEET, wherever the mouse is. A chart only takes
//    the wheel (zoom) and a press-and-drag (pan) once the member CLICKS it; that
//    card goes gold. The selecting click itself never reaches the chart, so
//    letting go and moving the mouse does NOT pan (only a held drag does).
//  • The mouse leaving the card lets the chart go (gold off): the wheel scrolls
//    the sheet again.
//  • The corner button ENLARGES the chart in place (the classic UCT chart); a card
//    click no longer jumps to Focus.
//  • (2026-12-22) A card's header is the Multi Chart board's (CellChartHeader): timeframe, chart type, date, the member's
//    stats, session and settings all work on the card. A card's timeframe is its own until the toolbar's Daily / Weekly.
//  • Smooth with 900+ names: only the rows on or near the screen exist at all
//    (logos and charts included), charts are created one at a time nearest-first
//    (gridMountQueue), and the bars for the rows just ahead are warmed.

const SIZES = [['l', 'Large'], ['m', 'Medium'], ['s', 'Small']]
const TFS = [['D', 'Daily'], ['W', 'Weekly']]
// Card geometry per size: the narrowest a column may be, and the row height.
// The column count is computed from these (not CSS auto-fill) so the windowing
// below knows exactly which cards sit on which row.
const GEOM = { l: { min: 560, h: 400 }, m: { min: 400, h: 300 }, s: { min: 290, h: 230 } }
const GAP = 10
const PAD = 10
const OVERSCAN_ROWS = 2   // rows kept alive above and below the screen
const NO_CARD_TFS = Object.freeze({})
const WARM_AHEAD_ROWS = 3 // rows whose bars are warmed past the bottom of the screen

// ⛔ Breadth scan cells FIX volume to its own pane (the volumeOpts below say so):
// the member's /charts Display in choice is not theirs to follow.
const chartLook = { ...PANE_LOOK, volumeSeparatePane: true }

// The full Chart Settings window, for the cards' and the enlarged chart's gear. Loaded on first
// open only.
const ChartSettingsModal = lazy(() => import('../../../../components/chart/ChartSettingsModal'))

const MiniChart = memo(function MiniChart({ sym, tf, settings, big = false, onPersist, sessionView = null, onDateNavApi = null,
  onTfChange = null, onOpenSettings = null, nextEarningsHint = null, customStats = null, onCustomStats = null }) {
  // The scan day (Mark day / Replay), from the drill's workspace, as the Focus chart reads it.
  const ws = useContext(WorkspaceContext)
  const markDay = ws?.markDay || null
  const replayCutoff = ws?.replayCutoff || null
  return (
    <ErrorBoundary fallback={<div className={styles.cardEmpty}>Chart unavailable</div>}>
      <StockChart
        sym={sym}
        tf={tf}
        chartId={big ? `breadth-grid-big-${sym}` : `breadth-grid-${sym}`}
        showDrawingTools={false}
        hideReplay hidePatterns hideCompare hideCountdown disablePatterns
        backgroundWarm={false}
        hotkeysActive={() => false}
        // The member's /charts look, from the ONE authority every chart surface
        // reads: bold candles on the THEME's canvas (userCanvas), not the fixed
        // Model Book navy a hand-copied prop list fell back to.
        {...chartLook}
        // A grid card keeps no saved pan/zoom on the device. Said outright (after the
        // spread) so the settings census can read it: persistenceManifest.test.js.
        viewLockKey={null}
        // A card's header already names the stock: its OHLC/MA legend shows on
        // hover only, flush with the top edge. The enlarged chart keeps the
        // classic always-on legend.
        alwaysShowLegend={big}
        legendFlush
        compactAxes
        hideWatermark={!big}
        carryDragPlacement={false}
        lockWatermark
        rightPadBars={big ? 6 : 4}
        dailyDefaultBars={tf === 'W' ? 104 : big ? 189 : 126}
        volumePaneHeightPct={big ? 16 : 14}
        priceScaleTopMargin={0.1} priceScaleBottomMargin={0.08}
        hideExtHoursToolbarToggle
        // The Focus chart's look (its template), so a card and the big chart match.
        settingsOverride={settings || undefined}
        // An edit on any card (legend chip, right-click, its header) is the member's main chart's edit, as on the Multi
        // Chart board: every card draws that one look, so an edit kept on one card would only drift from it.
        onSettingsPersist={onPersist}
        sessionView={replayCutoff ? null : sessionView}
        onDateNavApi={onDateNavApi}
        onTfChange={onTfChange}
        onOpenSettings={onOpenSettings}
        nextEarningsHint={nextEarningsHint}
        headerCustomStats={customStats}
        onHeaderCustomStats={customStats ? onCustomStats : null}
        highlightBarTime={markDay || undefined}
        highlightColor={markDay ? ws.markDayColor : undefined}
        replayCutoff={replayCutoff}
        liveUpdates={replayCutoff ? false : undefined}
      />
    </ErrorBoundary>
  )
})

// "Sector · Industry" after the % change (a name repeated is shown once).
const metaText = (row) => {
  const parts = []
  for (const v of [row.sector, row.industry]) {
    const t = typeof v === 'string' ? v.trim() : ''
    if (t && !parts.some(p => p.toLowerCase() === t.toLowerCase())) parts.push(t)
  }
  return parts.join(' · ')
}

// ⭐ (owner 2026-12-20, 2026-12-22) A CARD'S HEADER IS THE MULTI CHART BOARD'S HEADER, look AND controls (CellChartHeader),
// on the settings the cards draw. What stays the scan's: the move is the DRILL DAY's (the row's % change, shown as the header
// shows a day change), sector · industry where the row has room for it (else on hover), and the Enlarge button.
function useScanHead(settings) {
  const { prefs } = usePreferences()
  const ws = useContext(WorkspaceContext)
  const canvasTheme = ws?.canvasTheme || null
  const replaying = !!ws?.replayCutoff
  return useMemo(() => ({
    // what the cards DRAW (the grid's look over the member's chart settings); the header's own fields read the look over
    // the defaults, as the main chart's header does (GridChartCell)
    effectiveCs: mergeSettingsOverride(mergeChartSettings(prefs.chart_settings), settings || null),
    headerCs: mergeChartSettings(settings || prefs.chart_settings),
    canvasTheme,
    replaying,
  }), [settings, prefs.chart_settings, canvasTheme, replaying])
}
// The drill day's move in the header's day-change form, "+1.27 (+50.60%)", from the row's price and % change.
function drillDayGain(row) {
  const pct = row.pct, px = row.price
  if (!Number.isFinite(pct) || !Number.isFinite(px) || pct <= -100) return null
  return { up: pct >= 0, pct, abs: px - px / (1 + pct / 100) }
}
// One card's chart and header, wired as a Multi Chart cell's are: the header's stats, session switch and date navigator
// act on this card's own chart; settings edits go to the member's main chart (`onPersist`).
function useScanCard({ row, tf, head, onTf, onPersist, onSettings, statsOn }) {
  const sym = row.sym
  const name = typeof row.name === 'string' && row.name.trim() ? row.name.trim() : null
  const { metaItems, shownCustomStats, onHeaderCustomStats, nextEarningsHintDate, isEcon } = useCellStats({
    sym, headerCs: head.headerCs, enabled: statsOn, companyName: name || sym,
  })
  const { sessionView, session } = useCellSession({ sym, tf, effectiveCs: head.effectiveCs, persist: onPersist, isEcon })
  const dateNavRef = useRef(null)
  const onDateNavApi = useCallback((api) => { dateNavRef.current = api }, [])
  const setTf = useCallback((next) => onTf(sym, next), [onTf, sym])
  const openSettings = useCallback(() => onSettings(sym), [onSettings, sym])
  return {
    // Replay hides what came after the day, extended hours included: no session to switch then.
    header: { row, name, tf, head, metaItems, isEcon, session: head.replaying ? null : session, dateNavRef, onTf: setTf, onPersist, openSettings },
    chart: {
      sym, tf, onPersist, sessionView, onDateNavApi, onTfChange: setTf, onOpenSettings: openSettings,
      nextEarningsHint: nextEarningsHintDate, customStats: shownCustomStats, onCustomStats: onHeaderCustomStats,
    },
  }
}

function ScanHead({ row, name, tf, head, metaItems, isEcon, session, dateNavRef, onTf, onPersist, openSettings, onActivate = null, active = false, right }) {
  const meta = metaText(row)
  const dayGain = drillDayGain(row)
  // A press on the header (not on one of its controls, nor in a menu it opened) selects the card.
  const onClick = onActivate
    ? (e) => { if (e.currentTarget.contains(e.target) && !e.target.closest('button, input')) onActivate() }
    : undefined
  return (
    <CellChartHeader
      className={styles.scanHead}
      fitKey="breadth-grid"
      keepChange
      rootProps={{ onClick, title: meta || undefined, 'data-scan-head': '', 'data-selected-head': active || undefined }}
      sym={row.sym}
      tf={tf}
      headerCs={head.headerCs}
      effectiveCs={head.effectiveCs}
      canvasTheme={head.canvasTheme}
      companyName={name}
      metaItems={metaItems}
      isEcon={isEcon}
      onTf={onTf}
      persist={onPersist}
      session={session}
      dateNavRef={dateNavRef}
      note={meta || null}
      // no day move for this row: the readout stays empty, never today's live change in its place
      identity={dayGain ? { dayGain } : { showChange: false }}
      rightSlot={(
        <>
          <button type="button" className={wsStyles.chartSettingsBtn} onClick={openSettings}
            title="Chart settings: your main chart, which these charts follow" aria-label="Chart settings" aria-haspopup="dialog">
            <UIcon name="gear" size={15} gold={false} />
          </button>
          {right}
        </>
      )}
    />
  )
}

// Events a chart must NOT see until its card is active. The wheel passes on to
// the sheet (it scrolls); a press activates the card instead of panning.
const PRESS_EVENTS = ['pointerdown', 'mousedown', 'touchstart']
const AFTER_PRESS_EVENTS = ['pointerup', 'mouseup', 'touchend', 'click', 'dblclick', 'contextmenu']
const END_EVENTS = ['pointerup', 'mouseup', 'touchend', 'pointercancel', 'touchcancel']

function useChartGate(active, onActivate) {
  const ref = useRef(null)
  const activeRef = useRef(active)
  const activateRef = useRef(onActivate)
  useLayoutEffect(() => {
    activeRef.current = active
    activateRef.current = onActivate
  }, [active, onActivate])
  useEffect(() => {
    const el = ref.current
    if (!el) return undefined
    // While the SELECTING press is in progress, EVERY event of it is kept from
    // the chart, until the button is let go. ⛔ It used to check "is the card
    // active?" per event: the press's pointerdown activated the card, React
    // re-rendered in the microtask before the mousedown, so the mousedown went
    // through to the chart (start of a drag) while the mouseup was still
    // swallowed. The chart never saw the release and panned with the mouse
    // afterwards (owner, 2026-11-09).
    let swallowing = false
    let endTimer = 0
    const endPress = () => {
      if (!swallowing || endTimer) return
      // After this tick: the press's own mouseup / click are dispatched first.
      endTimer = setTimeout(() => { endTimer = 0; swallowing = false }, 0)
    }
    // Capture phase on the card, so the chart's own listeners never fire. The
    // wheel is NOT prevented: the browser scrolls the sheet as if the chart
    // were not there.
    const onWheel = (e) => { if (!activeRef.current) e.stopPropagation() }
    const onPress = (e) => {
      if (swallowing) { e.stopPropagation(); return }
      if (activeRef.current) return
      e.stopPropagation()
      swallowing = true
      // The release can land outside the card; the window always sees it.
      for (const t of END_EVENTS) window.addEventListener(t, endPress, { capture: true, once: true })
      activateRef.current?.()
    }
    const onAfter = (e) => {
      if (!swallowing) return
      e.stopPropagation()
      if (e.type === 'click' || e.type === 'contextmenu') endPress()
    }
    el.addEventListener('wheel', onWheel, { capture: true, passive: true })
    for (const t of PRESS_EVENTS) el.addEventListener(t, onPress, { capture: true })
    for (const t of AFTER_PRESS_EVENTS) el.addEventListener(t, onAfter, { capture: true })
    return () => {
      el.removeEventListener('wheel', onWheel, { capture: true })
      for (const t of PRESS_EVENTS) el.removeEventListener(t, onPress, { capture: true })
      for (const t of AFTER_PRESS_EVENTS) el.removeEventListener(t, onAfter, { capture: true })
      for (const t of END_EVENTS) window.removeEventListener(t, endPress, { capture: true })
      if (endTimer) clearTimeout(endTimer)
    }
  }, [])
  return ref
}

// A card waits its turn before creating its chart (one chart per frame,
// nearest the middle of the screen first). Leaving the window cancels the wait.
function useMountTicket(cardRef, scrollRef) {
  const [granted, setGranted] = useState(false)
  useEffect(() => {
    const entry = {
      priority: () => {
        const el = cardRef.current
        const sc = scrollRef.current
        if (!el || !sc) return 1e9
        const r = el.getBoundingClientRect()
        const s = sc.getBoundingClientRect()
        const mid = s.top + s.height / 2
        // On screen first, then by distance from the screen's middle.
        const onScreen = r.bottom > s.top && r.top < s.bottom
        return (onScreen ? 0 : 1e6) + Math.abs(r.top + r.height / 2 - mid)
      },
      grant: () => setGranted(true),
    }
    claimMount(entry)
    return () => releaseMount(entry)
  }, [cardRef, scrollRef])
  return granted
}

const GridCard = memo(function GridCard({ row, tf, active, onActivate, onRelease, onExpand, settings, head, scrollRef, onTf, onPersist, onSettings, statsFit }) {
  const cardRef = useRef(null)
  const activate = useCallback(() => onActivate(row.sym), [onActivate, row.sym])
  // Leaving the card lets the chart go. Mid-drag (a button held), wait for the
  // release so the drag is not cut off.
  const onPointerLeave = useCallback((e) => {
    if (!active) return
    if (!e.buttons) { onRelease(row.sym); return }
    window.addEventListener('pointerup', () => {
      if (!cardRef.current?.matches(':hover')) onRelease(row.sym)
    }, { once: true })
  }, [active, onRelease, row.sym])
  const chartRef = useChartGate(active, activate)
  const granted = useMountTicket(cardRef, scrollRef)
  // The stats are asked for once the card gets its chart, so a fast scroll past 900 names asks for none of them.
  const { header, chart } = useScanCard({ row, tf, head, onTf, onPersist, onSettings, statsOn: granted && statsFit })
  return (
    <div ref={cardRef} className={`${styles.card} ${styles.cardFloat}`} data-selected={active || undefined}
      onPointerLeave={onPointerLeave}>
      <ScanHead {...header} onActivate={activate} active={active} right={(
        <button type="button" className={styles.cellIconBtn} onClick={() => onExpand(row.sym)}
          title={`Enlarge ${row.sym}`} aria-label={`Enlarge ${row.sym} chart`}>
          <UIcon name="expand" size={14} />
        </button>
      )} />
      <div ref={chartRef} className={styles.cardChart} data-active={active || undefined}>
        {granted ? <MiniChart {...chart} settings={settings} /> : <div className={styles.cardEmpty} />}
      </div>
    </div>
  )
})

function ExpandedChart({ row, tf, settings, head, onTf, onPersist, onSettings, onClose }) {
  const { header, chart } = useScanCard({ row, tf, head, onTf, onPersist, onSettings, statsOn: true })
  useEffect(() => {
    const unwatch = watchHeaderMenuEscape()
    const onKey = (e) => {
      // The settings window and the header's menus own Escape while they are open.
      if (e.key !== 'Escape' || headerMenuOwnsEscape()) return
      e.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => { unwatch(); window.removeEventListener('keydown', onKey) }
  }, [onClose])
  return (
    // The drill window ignores Escape while this attribute is on screen, so
    // Escape closes the enlarged chart, not the whole window.
    <div className={styles.expanded} role="dialog" aria-label={`${row.sym} chart`} {...{ [DRILL_POPOVER_ATTR]: '' }}>
      <ScanHead {...header} right={(
        <button type="button" className={styles.cellIconBtn} onClick={onClose} title="Back to the grid (Esc)" aria-label="Close enlarged chart">
          <UIcon name="collapse" size={14} />
        </button>
      )} />
      <div className={styles.expandedChart}>
        <MiniChart {...chart} settings={settings} big />
      </div>
    </div>
  )
}

// The full Chart Settings window, one for the sheet: it edits the look every card draws, the member's main chart's.
function GridSettings({ tf, head, onChange, onClose }) {
  const { prefs, setPref } = usePreferences()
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
    setPref('chart_saved_colors', JSON.stringify([h, ...savedColors.filter(c => String(c).toLowerCase() !== h)].slice(0, 24)))
  }, [savedColors, setPref])
  const deleteColor = useCallback((hex) => {
    const h = String(hex).toLowerCase()
    setPref('chart_saved_colors', JSON.stringify(savedColors.filter(c => String(c).toLowerCase() !== h)))
  }, [savedColors, setPref])
  return (
    <Suspense fallback={null}>
      <ChartSettingsModal
        open
        onClose={onClose}
        chartTf={tf}
        settings={head.effectiveCs}
        onChange={onChange}
        savedColors={savedColors}
        onSaveColor={saveColor}
        onDeleteColor={deleteColor}
        volumeOpts={{ volumeSeparatePane: true, blankVolume: false }}
      />
    </Suspense>
  )
}

// Which rows are on (or near) the screen. Re-renders only when that RANGE
// changes, never per scroll frame. (Keeping scrolled-off rows alive until the
// scroll paused was measured and was slower: more live charts cost more than
// the teardown it postponed.)

function rangeFor(top, height, stride, rowCount) {
  const base = Math.floor(Math.max(0, top - PAD) / stride)
  // Before the first measure (and in a test DOM with no layout) show a screenful.
  const visRows = height > 0 ? Math.ceil(height / stride) + 1 : 4
  const first = Math.max(0, base - OVERSCAN_ROWS)
  const last = Math.max(first, Math.min(rowCount - 1, base + visRows + OVERSCAN_ROWS))
  return { first, last }
}

function useRowWindow(scrollRef, rowCount, rowH) {
  const stride = rowH + GAP
  const [state, setState] = useState({ width: 0, first: 0, last: -1 })
  const geomRef = useRef({ stride, rowCount })
  useLayoutEffect(() => { geomRef.current = { stride, rowCount } }, [stride, rowCount])
  const measure = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const { stride: st, rowCount: n } = geomRef.current
    const r = rangeFor(el.scrollTop, el.clientHeight, st, n)
    const width = el.clientWidth
    setState(prev => (prev.width === width && prev.first === r.first && prev.last === r.last
      ? prev : { width, first: r.first, last: r.last }))
  }, [scrollRef])

  useLayoutEffect(() => {
    measure()
    const el = scrollRef.current
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(() => measure())
    ro.observe(el)
    return () => ro.disconnect()
  }, [measure, scrollRef, stride, rowCount])

  const frame = useRef(0)
  const onScroll = useCallback(() => {
    noteScroll()
    if (!frame.current) frame.current = requestAnimationFrame(() => { frame.current = 0; measure() })
  }, [measure])
  useEffect(() => () => { if (frame.current) cancelAnimationFrame(frame.current) }, [])
  const fallback = state.last < state.first ? rangeFor(0, 0, stride, rowCount) : state
  return { width: state.width, first: fallback.first, last: Math.min(fallback.last, rowCount - 1), onScroll, measure }
}

export default function ScanGrid({ rows, dir = 1, onSelect, toolbarStart = null, chartSettings = null, onChartSettingsChange = null }) {
  const sortId = useId()
  const [sortKey, setSortKey] = useState('pct')
  const [size, setSize] = useState('m')
  const [tf, setSheetTf] = useState('D')
  // A card's own timeframe (its header), by symbol, over the sheet's; the toolbar's Daily / Weekly puts every card back.
  const [cardTfs, setCardTfs] = useState(NO_CARD_TFS)
  const setTf = (k) => { setSheetTf(k); setCardTfs(NO_CARD_TFS) }
  const setCardTf = useCallback((sym, next) => setCardTfs(m => (m[sym] === next ? m : { ...m, [sym]: next })), [])
  const [settingsSym, setSettingsSym] = useState(null)
  const closeSettings = useCallback(() => setSettingsSym(null), [])
  const [activeSym, setActiveSym] = useState(null)
  const [expandedSym, setExpandedSym] = useState(null)
  const scrollRef = useRef(null)
  // The grid's look: the host's (the Focus chart's template). With no host to
  // keep an edit (the harness), the edit stays here.
  const [localCs, setLocalCs] = useState(null)
  const gridCs = (!onChartSettingsChange && localCs) || chartSettings
  const head = useScanHead(gridCs)
  const onChartSettingsChangeRef = useRef(onChartSettingsChange)
  useLayoutEffect(() => { onChartSettingsChangeRef.current = onChartSettingsChange }, [onChartSettingsChange])
  const changeGridCs = useCallback((next) => {
    if (!next || typeof next !== 'object') return
    if (onChartSettingsChangeRef.current) onChartSettingsChangeRef.current(next)
    else setLocalCs(next)
  }, [])
  const sorted = useMemo(() => sortGridRows(rows, sortKey, dir), [rows, sortKey, dir])

  const g = GEOM[size] || GEOM.m
  const [cols, setCols] = useState(1)
  const rowCount = Math.ceil(sorted.length / cols)
  const win = useRowWindow(scrollRef, rowCount, g.h)
  // Columns from the measured width: as many as fit at the size's minimum.
  const nextCols = win.width > 0 ? Math.max(1, Math.floor((win.width - PAD * 2 + GAP) / (g.min + GAP))) : cols
  if (nextCols !== cols) setCols(nextCols)

  const stride = g.h + GAP
  const lastRow = Math.max(0, rowCount - 1)
  const firstIdx = win.first * cols
  const lastIdx = Math.min(sorted.length, (Math.min(win.last, lastRow) + 1) * cols)
  const shown = sorted.slice(firstIdx, lastIdx)
  const padTop = PAD + win.first * stride
  const padBottom = PAD + Math.max(0, lastRow - Math.min(win.last, lastRow)) * stride

  // Warm the bars of the rows on screen and just ahead, in the timeframe shown.
  const ahead = useMemo(() => sorted.slice(firstIdx, Math.min(sorted.length, lastIdx + WARM_AHEAD_ROWS * cols)).map(r => r.sym),
    [sorted, firstIdx, lastIdx, cols])
  const aheadKey = `${tf}|${ahead.join(',')}`
  useEffect(() => {
    if (!ahead.length) return undefined
    const t = setTimeout(() => prefetchListDeep(ahead, { tfs: [tf], cap: 60, priority: true }), 120)
    return () => clearTimeout(t)
    // aheadKey carries both inputs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aheadKey])

  // A new list, sort or size starts at the top with nothing selected.
  const listKey = `${sortKey}|${size}|${sorted.length}|${sorted[0]?.sym || ''}`
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0
    win.measure()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listKey])

  // The host's handler arrives as a fresh function each render; a ref keeps
  // these stable so the memoized cards are not all re-rendered with it.
  const onSelectRef = useRef(onSelect)
  useLayoutEffect(() => { onSelectRef.current = onSelect }, [onSelect])
  const onActivate = useCallback((sym) => {
    setActiveSym(sym)
    onSelectRef.current?.(sym)
  }, [])
  const onExpand = useCallback((sym) => {
    setActiveSym(sym)
    onSelectRef.current?.(sym)
    setExpandedSym(sym)
  }, [])
  const onRelease = useCallback((sym) => setActiveSym(prev => (prev === sym ? null : prev)), [])
  const closeExpanded = useCallback(() => setExpandedSym(null), [])
  // A press on the sheet's empty space (between or around cards) lets go of
  // the selected card, so nothing holds the wheel.
  const onSheetPress = useCallback((e) => {
    if (!e.target.closest?.('[data-grid-card]')) setActiveSym(null)
  }, [])

  const expandedRow = expandedSym ? sorted.find(r => r.sym === expandedSym) : null

  return (
    <div className={styles.gridView}>
      <div className={styles.bandRow}>
        {toolbarStart}
        <span className={styles.spacer} />
        <label className={styles.tbLabel} htmlFor={sortId}>Sort</label>
        <Select id={sortId} className={styles.select} value={sortKey} onChange={e => setSortKey(e.target.value)}
          options={GRID_SORTS.map(s => ({ value: s.key, label: s.label }))} />
        <span className={styles.tbSep} aria-hidden="true" />
        <div className={`${styles.seg} ${styles.segSm}`} role="group" aria-label="Timeframe">
          {TFS.map(([k, l]) => <button key={k} type="button" aria-pressed={tf === k} onClick={() => setTf(k)}>{l}</button>)}
        </div>
        <span className={styles.tbSep} aria-hidden="true" />
        <div className={`${styles.seg} ${styles.segSm}`} role="group" aria-label="Card size">
          {SIZES.map(([k, l]) => <button key={k} type="button" aria-pressed={size === k} onClick={() => setSize(k)}>{l}</button>)}
        </div>
      </div>
      <div className={styles.gridBody}>
        <div ref={scrollRef} className={styles.gridScroll} onScroll={win.onScroll} onPointerDown={onSheetPress}>
          {sorted.length
            ? (
              <div className={styles.gridSheet}
                style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridAutoRows: `${g.h}px`, paddingTop: padTop, paddingBottom: padBottom }}>
                {shown.map(r => (
                  <div key={r.sym} data-grid-card="" className={styles.cardSlot}>
                    <GridCard row={r} tf={cardTfs[r.sym] || tf} active={r.sym === activeSym}
                      onActivate={onActivate} onRelease={onRelease} onExpand={onExpand} settings={gridCs} head={head} scrollRef={scrollRef}
                      onTf={setCardTf} onPersist={changeGridCs} onSettings={setSettingsSym} statsFit={size !== 's'} />
                  </div>
                ))}
              </div>
            )
            : <div className={styles.gridEmpty}>No stocks matched this filter.</div>}
        </div>
        {expandedRow && (
          <ExpandedChart key={expandedRow.sym} row={expandedRow} tf={cardTfs[expandedRow.sym] || tf} settings={gridCs} head={head}
            onTf={setCardTf} onPersist={changeGridCs} onSettings={setSettingsSym} onClose={closeExpanded} />
        )}
        {settingsSym && <GridSettings tf={cardTfs[settingsSym] || tf} head={head} onChange={changeGridCs} onClose={closeSettings} />}
      </div>
    </div>
  )
}
