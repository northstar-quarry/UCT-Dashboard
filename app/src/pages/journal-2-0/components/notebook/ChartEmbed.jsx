import { forwardRef, useCallback, useImperativeHandle, useLayoutEffect, useMemo, useRef } from 'react'
import { isNativeTf } from '../../../../components/chart/timeframes'
import ChartPane from '../../../../components/chart/pane/ChartPane'
import useChartSurfaceSettings from '../../../../components/chart/pane/useChartSurfaceSettings'
import { embedAutoCaption, etTodayIso } from '../../lib/widgetEmbedCore'
import { etDayOf } from '../../lib/calendar'
import { colorPlanAnnotations } from '../../lib/planColors'
import { canvasOf } from '../../lib/useChartCanvas'
import { canvasEntry } from '../../../../components/chart/pane/headerChrome'
import { useThemeVersion } from '../../../../lib/theme'

// A ts param (epoch seconds or 'YYYY-MM-DD') → the ET SESSION day the cutoff
// speaks. ⛔ Never toISOString(): UTC flips to the next calendar day at
// 8:00 PM ET, so an evening capture would stamp TOMORROW as the cutoff and
// the "frozen" snapshot would include a full session that printed after the
// user wrote the entry (review finding). en-CA locale renders YYYY-MM-DD.
// One authority: lib/calendar.js `etDayOf` (the plan panel's as-of day reads the same one).
export const tsToAnchorDay = etDayOf

/**
 * The chart's journal-embed renderer: ChartPane with a FROZEN WINDOW and the member's LIVE look.
 *
 * ⭐⭐ THE LOOK IS THE MAIN CHART'S, ALWAYS (owner 2026-12-19: every chart location has the header, settings and
 * indicators of the main chart widget, always in sync; 2026-12-22: `/chart` had been missed). Until 12-22 a note
 * chart drew `params.settings`, a COPY stamped at insert, which drifted the day the member next edited their chart,
 * and wore no header. The stamp is still stored on old and new nodes; NOTHING HERE READS IT. An edit made on a note
 * chart is the main chart's edit, as on every other surface.
 * What stays frozen is the EVIDENCE: symbol, timeframe, date window and drawings live on the node.
 *
 * - Ticker and timeframe change from the header only when the host passes `onSymbolChange` / `onTfChange`
 *   (an editable note); otherwise the header names them and offers no switch.
 * - Public pages never mount this: they show the archived image (WidgetEmbedView `shareView`).
 * - liveUpdates only in mode:'live' (badged, capped); snapshots never
 *   subscribe to anything.
 */
function ChartEmbed({
  // `height` is intentionally NOT read here: the wrapper fills its parent
  // (height:100%) so the chart tracks the embed's live size during a resize
  // drag; the parent (WidgetEmbedView body) owns the pixel height.
  attrs, annotate = false, onAnnotationsChange = null, onBarsReady = null,
  // Wave 13 lane 13H-4: on a coarse pointer, present Draw mode's toolbar as
  // StockChart's MobileDrawBar instead of the desktop ChartToolbar it would
  // otherwise wrap into three rows over most of the embed's canvas (the
  // 13H-3 bug). The caller (WidgetEmbedView) already knows annotate + pointer
  // coarseness; this is a straight pass-through, gated a second time below so
  // the prop can never reach StockChart true while annotate is false.
  mobileDrawBar = false,
  // Linked crosshair (spec Phase 6 #6): the per-note bus every chart embed
  // shares. StockChart owns both halves already — onCrosshairMove publishes,
  // subscribeCrosshair applies payloads imperatively with echo suppression
  // and ET-day mapping across timeframes (the exact /charts wire).
  crosshairBus = null,
  // "What happened next" (spec Phase 6 #2): VIEW-ONLY — swap the frozen
  // cutoff for anchorDate framing, so the window shows the anchor day plus
  // everything since. Never persisted; the toolbar toggle owns it.
  peekToNow = false,
  // Told after a settings edit made HERE (it was written to the main chart): the host re-freezes the archived image.
  onLookEdited = null,
  onSymbolChange = null,
  onTfChange = null,
  // Wave 11 lane 11D: a trade-plan canvas can hold many chart cards at once, so it
  // passes `false` -- StockChart's speculative all-timeframe warm chain is the
  // fetch-herd class the multi-chart grid already turns off. Default TRUE: every
  // other caller is byte-identical to before.
  backgroundWarm = true,
  // S12 (audit M9 point 2): phone chart mode, decided by WidgetEmbedView at phone width. The chart drops its
  // auto-labels (the company watermark, Chart IQ and the pattern layer) until the header's Insights toggle asks
  // for them. VIEW-ONLY: `disablePatterns` and `hideWatermark` are StockChart props, never settings, so nothing
  // is written to the note or to the member's chart settings. Absent (false) everywhere else: byte-identical.
  phoneMode = false,
  insights = false,
  // On touch the card's own row is the chart's head (ticker, timeframe, tools), so the pane draws none.
  ownHead = false,
}, ref) {
  const params = attrs?.params || {}
  const paneRef = useRef(null)
  useImperativeHandle(ref, () => ({
    openSettings: () => paneRef.current?.openSettings?.(),
    openSymbolSearch: (text) => paneRef.current?.openSymbolSearch?.(text) === true,
  }), [])
  const { ownChartSource, write, canvasCs } = useChartSurfaceSettings()
  // One identity each: ChartPane is memoized on its props, and the host rebuilds these every render.
  const doors = useRef(null)
  doors.current = { onLookEdited, onSymbolChange, onTfChange }
  const storeLook = useCallback((next) => { write(next); doors.current.onLookEdited?.() }, [write])
  const changeSymbol = useCallback((sym) => doors.current.onSymbolChange?.(sym), [])
  // a note keeps the native timeframes only; a custom favourite is told to the host as null, which says so
  const changeTf = useCallback((tf) => doors.current.onTfChange?.(isNativeTf(String(tf)) ? tf : null), [])
  const anchorDay = tsToAnchorDay(params.to)
  const live = attrs?.mode === 'live'
  const tf = params.tf || 'D'
  // no timeframe door: the header shows the one timeframe this chart is on, and no menu
  const lockedTfs = useMemo(() => [tf], [tf])
  // Today's change, market cap or next earnings beside a chart frozen on an earlier day would be wrong facts.
  const liveFacts = live || peekToNow || !anchorDay || anchorDay >= etTodayIso()
  // The frame's own toolbar and LIVE badge sit just under this header, whatever its height (it scales with the chart's
  // text size): the measured height is handed to the frame as a CSS variable.
  const figureRef = useRef(null)
  useLayoutEffect(() => {
    const frame = figureRef.current?.closest('[data-widget-embed-view]')
    const head = figureRef.current?.querySelector('[data-chrome="chart-head"]')
    if (!frame) return undefined
    const put = () => frame.style.setProperty('--embed-head-h', `${head ? Math.ceil(head.getBoundingClientRect().height) : 0}px`)
    put()
    if (!head || typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(put)
    ro.observe(head)
    return () => ro.disconnect()
  }, [phoneMode, ownHead])
  // VIS-5 (issue 20): a line with a plan role is drawn in its role's colour (entry gold, stop --loss, target
  // --gain), the same language as the board and the plan panel; it was always the drawing's own gold.
  const rawAnnotations = attrs?.annotations
  const theme = useThemeVersion(), canvas = canvasOf(canvasCs)
  // What the card lays on the plot (its tools, the word Live) is drawn in the chart's own colours, which do not follow
  // the page: the frame's stylesheet reads them from these.
  useLayoutEffect(() => {
    const frame = figureRef.current?.closest('[data-widget-embed-view]')
    if (!frame) return
    const on = canvas ? canvasEntry(canvas) : null
    const colours = { '--note-chart-ground': on?.canvas, '--note-chart-ink': on?.chrome?.textStrong, '--note-chart-quiet': on?.chrome?.text, '--note-chart-hover': on?.rowHover }
    for (const [name, value] of Object.entries(colours)) {
      if (value) frame.style.setProperty(name, value)
      else frame.style.removeProperty(name)
    }
  }, [canvas])
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `theme`: the colours are read off the page
  const annotations = useMemo(() => colorPlanAnnotations(Array.isArray(rawAnnotations) ? rawAnnotations : [], canvas), [rawAnnotations, canvas, theme])
  // Stable per-embed id so an embed ignores its own broadcasts (the
  // ChartWidget idiom — the bus is deliberately NOT React state).
  const embedIdRef = useRef(null)
  if (!embedIdRef.current) embedIdRef.current = `je${Math.random().toString(36).slice(2, 9)}`
  const reportCrosshair = useCallback((payload) => {
    crosshairBus?.emit(embedIdRef.current, payload)
  }, [crosshairBus])
  const subscribeCrosshair = useCallback((cb) => {
    if (!crosshairBus) return () => {}
    return crosshairBus.subscribe(({ sourceId, payload }) => {
      if (sourceId !== embedIdRef.current) cb(payload)
    })
  }, [crosshairBus])
  const stockChartProps = useMemo(() => ({
    height: '100%',
    liveUpdates: live,
    showDrawingTools: false,
    // The 3M/6M/YTD range-selector pills float mid-frame at embed sizes and
    // collide with the legend (owner feedback with screenshots) — an embed's
    // window is its FROZEN range anyway, so the selector has no job here.
    showRangeSelector: false,
    // ⭐ SNAPSHOTS USE replayCutoff, NOT anchorDate. anchorDate is view-only
    // framing — it never changes WHAT is fetched, so an old snapshot would
    // fetch a today-ending window, the anchor bar wouldn't be in it, and the
    // embed would silently show today's chart. replayCutoff is the prop that
    // sends `?to=` (reaching the server's cold-miss deep-fetch) AND hides
    // post-cutoff bars — actual frozen-evidence semantics. Live embeds track
    // now and take no cutoff. ("What happened next" later = swap this for
    // anchorDate on demand.)
    // onBarsReady is a ZERO-ARG ready signal (contract '() => void') — the
    // self-archive uses it to avoid rasterizing a still-painting chart.
    // ⛔ It carries NO data: an arg-inspecting callback fires unconditionally
    // and permanently pins archived embeds to their PNG (review finding on
    // the first cut). An empty cutoff window rendering an empty chart is the
    // accepted residual until a real emptiness signal exists.
    ...(onBarsReady ? { onBarsReady } : {}),
    // peekToNow swaps the cutoff for anchorDate: same anchor day FRAMED, but
    // the fetch runs to now — the aftermath, exactly as the design note below
    // promised ("swap this for anchorDate on demand").
    ...(!live && anchorDay
      ? (peekToNow ? { anchorDate: anchorDay } : { replayCutoff: anchorDay })
      : {}),
    ...(crosshairBus ? { onCrosshairMove: reportCrosshair, subscribeCrosshair } : {}),
    // ── Per-embed annotations (owner spec Phase 6 #1) ─────────────────────
    // StockChart's CONTROLLED annotation layer (the Model Book authoring
    // system): drawings render from the embed node's own attrs and edits
    // bubble back via onAnnotationsChange — no localStorage, no global
    // per-symbol drawing store, so marks on a journal snapshot can never
    // bleed onto /charts (or vice versa). annotate=true adds the full
    // drawing toolbar (lines, text, color/width, clear).
    annotations,
    annotationsVisible: true,
    // ⛔ Without this, TEXT marks render at opacity 0 on every fresh mount:
    // the overlay's textFadeRef starts at 0 and is normally driven by the
    // Model Book focus-zoom. annotationsTextVisible=true is the designed
    // no-zoom door (Setup Library uses it): snaps the fade to 1 on mount.
    // (Authoring masked this — editing paths bypass the fade — so drawn text
    // vanished only on the NEXT open. Live-audit finding.)
    annotationsTextVisible: true,
    annotationsEditable: !!annotate,
    ...(onAnnotationsChange ? { onAnnotationsChange } : {}),
    ...(backgroundWarm ? {} : { backgroundWarm: false }),
    // Second gate on `annotate`: a stale `true` arriving the same render Draw
    // mode exits must never light up StockChart's MobileDrawBar swap over a
    // read-only chart.
    mobileDrawBar: !!annotate && !!mobileDrawBar,
    ...(phoneMode ? { hideWatermark: true, ...(insights ? {} : { disablePatterns: true }) } : {}),
  }), [phoneMode, insights, live, anchorDay, annotations, annotate, onAnnotationsChange, onBarsReady,
    peekToNow, crosshairBus, reportCrosshair, subscribeCrosshair, backgroundWarm, mobileDrawBar])

  return (
    // Wave 8 (8A): a figure named by the embed's own caption (the same words
    // its archived image uses for alt), so a screen reader hears what the
    // chart IS before it meets the chart's own controls.
    // `data-notebook-chart-embed` scopes the touch-tier tap floor for StockChart's mini
    // chrome (StockChart.module.css + IndicatorChip.module.css; wave 14 playbook fixes).
    <div ref={figureRef} style={{ height: '100%' }} role="figure" aria-label={embedAutoCaption(attrs)} data-notebook-chart-embed="">
      <ChartPane
        ref={paneRef}
        sym={params.symbol}
        tf={tf}
        // a phone's compact header is the frame's own (WidgetEmbedView, S12)
        density={phoneMode || ownHead ? 'mini' : 'full'}
        showTfBar={!phoneMode && !ownHead}
        liveFacts={liveFacts}
        onSymbolChange={onSymbolChange ? changeSymbol : undefined}
        onTfChange={onTfChange ? changeTf : undefined}
        tfCodes={onTfChange ? null : lockedTfs}
        stored={ownChartSource}
        onStore={storeLook}
        stockChartProps={stockChartProps}
      />
    </div>
  )
}

export default forwardRef(ChartEmbed)
