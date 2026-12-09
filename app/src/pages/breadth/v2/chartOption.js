/**
 * V2-2 — the ECharts option for a stack of unit-family panels.
 *
 * ⭐ PURE ON PURPOSE. It takes data and returns an option object; it imports no React and
 * touches no DOM. Everything V2-2 is judged on — which series is in which panel, what
 * colour it is, whether a log axis was refused, where the end labels sit — is decidable
 * from the returned object, so the rails read the ANSWER rather than a screenshot. The
 * screenshots then check the things only a browser can (layout, collision, overflow),
 * which is the division of labour §3.2 exists for.
 *
 * ⛔ ONE X-AXIS SCALE ACROSS THE STACK, ONE ZOOM, ONE CROSSHAIR. Panels that scroll
 * independently are worse than a dual axis: the reader believes two panels are aligned
 * in time when they are not. `axisPointer.link` and `dataZoom.xAxisIndex: 'all'` are
 * what make the stack one chart rather than several.
 */
import { UNIT, UNIT_LABEL, shortOf, markOf, MARK } from '../chartMetrics'
import { layoutPanels, gridFor, panelIndexByKey } from './panels'
import { stickyColour } from './stickyColours'
import { shouldSample } from './lttb'
import { movingAverage, bandFor } from './seriesMath'
import { spanDays, tickBoundary, formatTooltipDate } from '../chartTicks'
import { CHART_FONT_FAMILY } from '../../../utils/chartFont'
import { withAlpha } from '../../../lib/theme/resolveThemeColor'
import { formatNumber } from '../../../lib/presentation/presentationPrimitives'
import { fmtAxis, fmtDay, PRICE_LINE, GRID, AXIS_TEXT, DOWN_INK } from '../signature/sigFormat'

/**
 * The chart's chrome inks. Canvas cannot read `var(--…)`, so the component resolves
 * the app's tokens at render (`BreadthChartsV2.jsx`, through `lib/theme`'s
 * `useThemeInk`, re-resolved on every theme switch) and hands them in;
 * these are the fallbacks for a caller that does not (tests, jsdom), and they are the
 * dark-theme values the chart shipped with.
 */
/** The VIX shading under the index (Lab, 2026-12-02): the app's loss red, faint. */
export const VIX_INK = '#e8665a'

export const DEFAULT_CHROME = Object.freeze({
  // UCT Signature graphite (2026-11-30): grey chrome, no gold anywhere on the canvas.
  axis: AXIS_TEXT,
  grid: GRID,
  label: '#c9c6be',
  heading: '#f8f7f3',
  tooltipBg: 'rgba(17, 18, 20, 0.97)',
  tooltipBorder: '#383b41',
  /** The live rule and the zoom handle: grey, never gold. */
  accent: AXIS_TEXT,
  /** The S&P 500 context line. */
  price: PRICE_LINE,
  /** Follow-through-day rule — V1's violet, so the mark is recognisable across both. */
  ftd: '#a78bfa',
  /** "Reconstructed from bars" coverage tint (the info blue). */
  info: '#60a5fa',
  /** Canvas type sizes (px); 11 is the floor. */
  xs: 11, sm: 11, base: 12,
  /** MA Breadth extreme-rule inks, index-aligned with MA_EXTREME_LINES; null = as declared. */
  extremeInks: null,
})

/** The same roles on the light theme (02-design §1 derived chrome: axis text that clears
 *  4.5:1 on the light surface, a gridline that barely separates from it). */
export const LIGHT_CHROME = Object.freeze({
  axis: '#687079',
  grid: 'rgba(31, 35, 40, 0.10)',
  label: '#3d444d',
  heading: '#161a1e',
  tooltipBg: 'rgba(255, 255, 255, 0.98)',
  tooltipBorder: 'rgba(31, 35, 40, 0.14)',
  accent: '#687079',
  price: 'rgba(31, 35, 40, 0.7)',
  ftd: '#6d4fd1',
  info: '#1f5d7a',
  xs: 11, sm: 11, base: 12,
  extremeInks: null,
})


/** Families offered a log axis: every family that is never below zero. (owner 2026-12-08: "need to be able to put
 *  the above metrics in log scale or arithmetic" — percentages and ratios included.) A signed net or an oscillator
 *  crosses zero, so it is never offered one; a range where a value is 0 is refused with its reason
 *  (`logEligibility`). */
export const LOG_UNITS = new Set([UNIT.COUNT, UNIT.INDEX, UNIT.CUM, UNIT.PCT, UNIT.RATIO, UNIT.VIX, UNIT.SPREAD])

//: V2-3's coverage ink: a span a series was never recorded over.
//: ⭐ Fill + a solid edge, not fill alone: at 0.10/0.07 opacity (the original
//: values) the band all but disappeared against the panel's own dark ground —
//: exactly the "nearly invisible" audit finding — and a reader cannot act on
//: a caveat they cannot see. The border gives the region a legible boundary
//: even at a fill opacity light enough not to obscure the series drawn over it.
//: ⚰️ The second ink, the info-blue "reconstructed from bars" band, is gone
//: (owner 2026-12-08: "get rid of that shaded box"); the count stays behind ⓘ.
//: ⭐ DERIVED from the chrome (the axis grey) at fixed alphas, so it follows the
//: member's theme; on the dark default it is exactly the rgba first tuned here.
const coverageInks = (chrome) => ({
  notRecordedFill: withAlpha(chrome.axis, 0.14),
  notRecordedBorder: withAlpha(chrome.axis, 0.55),
})

/**
 * Can this panel take a log axis?
 *
 * ⛔⛔ A LOG AXIS WITH A NON-POSITIVE VALUE IS A LIE, AND ECHARTS DRAWS IT ANYWAY —
 * it drops the offending points and renders a confident line through the survivors.
 * Signed families (net advancers, spreads, oscillators) are exactly the ones a reader
 * might reach for a log scale on, and exactly the ones where the result is silent data
 * loss. So the refusal is computed from the DATA, not from the unit: a count family that
 * happens to contain a zero is refused too.
 *
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
export function logEligibility(panel, valuesByKey) {
  const bad = []
  for (const key of panel.keys) {
    for (const v of valuesByKey[key] ?? []) {
      if (typeof v === 'number' && Number.isFinite(v) && v <= 0) { bad.push(key); break }
    }
  }
  if (bad.length) {
    return {
      ok: false,
      reason: `Log scale needs every value above zero. ${bad.map(shortOf).join(', ')} `
            + `${bad.length === 1 ? 'has' : 'have'} values at or below zero in this range.`,
    }
  }
  return { ok: true }
}

/** Numbers as a reader wants them: thousands separated, two decimals only below 1,000. */
export function formatValue(v) {
  if (v === null || v === undefined || typeof v !== 'number' || !Number.isFinite(v)) return '—'
  if (Math.abs(v) >= 1000) return formatNumber(v, { decimals: 0 })
  return Number.isInteger(v) ? String(v) : formatNumber(v, { decimals: 2, grouping: false })
}

const escapeHtml = s => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;')

/**
 * The tooltip body: ONE date header, then the rows grouped by panel, value first.
 *
 * ⚰️ ECharts' default formatter printed the date once PER PANEL ("2026-07-10" twice in
 * a two-panel stack), because the stack is several linked axes and the default groups
 * by axis. Built from escaped text — a series name is never interpolated as HTML.
 */
export function tooltipHtml(params, { panels, panelOf, chrome = DEFAULT_CHROME }) {
  const list = Array.isArray(params) ? params : [params]
  if (!list.length) return ''
  const date = list[0].axisValue ?? list[0].name
  const byPanel = new Map()
  for (const p of list) {
    const idx = panelOf(p.seriesId)
    if (idx < 0) continue
    if (!byPanel.has(idx)) byPanel.set(idx, [])
    byPanel.get(idx).push(p)
  }
  const head = `<div style="font-size:var(--text-sm, 11px);color:${chrome.axis};margin-bottom:6px">`
    + `${escapeHtml(formatTooltipDate(String(date)))}</div>`
  const groups = [...byPanel.keys()].sort((a, b) => a - b).map(idx => {
    // A single-series pane (split / context) is already named by its row.
    const title = panels.length > 1 && !(panels[idx]?.split || panels[idx]?.context)
      ? `<div style="font-size:11px;color:${chrome.axis};margin:4px 0 2px">${escapeHtml(panels[idx]?.label ?? '')}</div>`
      : ''
    const rows = byPanel.get(idx).map(p => {
      const raw = Array.isArray(p.value) ? p.value[1] : p.value
      const val = formatValue(raw)
      return '<div style="display:flex;align-items:center;gap:8px;line-height:1.6">'
        + `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${p.color}"></span>`
        + `<b style="color:${chrome.heading};font-variant-numeric:tabular-nums;min-width:52px">${escapeHtml(val)}</b>`
        + `<span>${escapeHtml(p.seriesName)}</span></div>`
    }).join('')
    return title + rows
  }).join('')
  return head + groups
}

/**
 * Build the option.
 *
 * @param dates        ISO strings, ascending — the shared x
 * @param valuesByKey  { key: (number|null)[] } aligned to `dates`
 * @param selected     the metric keys, in pick order
 * @param opts         see the destructuring below
 */
export function buildOption(dates, valuesByKey, selected, opts = {}) {
  // ⛔⛔ `allowSampling` DEFAULTS FALSE — FAIL CLOSED, same polarity as every enablement
  // gate in this programme. Caught by a rail, not by review: `shouldSample` alone knows
  // nothing about v22/v23, so a first version set `sampling` purely from point count and
  // a v22-only view with a long series (hypothetically) would have been silently
  // downsampled by a V2-3 capability nobody turned on. LTTB is v23's, so the CALLER
  // states that explicitly rather than this module inferring it from data shape.
  const {
    logPanels = new Set(), endLabels = true, coverage = null, allowSampling = false,
    chrome = DEFAULT_CHROME,
    hidden = null,          // Set of keys the reader hid from the readout
    refLines = [],          // [{unit, at, label}] — `chartMetrics.resolveLines`
    extremes = false,       // MA Breadth notable extremes on the percentage panel
    live = null,            // { index, clock } — the provisional intraday point
    slider = true,          // the zoom slider (phones drop it; inside zoom stays)
    heightPx = null,        // measured chart height, for pixel-true margins
    colours = null,         // { key: colour } — `stickyColours.assignColours`
    ftd = null,             // [{date, label}] — `ftdMarkers`, thinned for labelling
    split = false,          // one pane per series (long ranges) — `panels.layoutPanels`
    priceKey = null,        // a slim price context pane under the stack (e.g. sp500_close)
    // ── Charts expansion (owner 2026-12-01) ──
    priceLabel = null,      // the price pane's name ("Nasdaq 100") — `priceChoices`
    priceLog = false,       // log scale on the price pane (refused, and said, if it cannot)
    priceMa = null,         // [50, 200] — moving averages on the price pane
    ma = null,              // a moving average over every breadth series (sessions)
    bands = null,           // 'pctile' (10th–90th) | 'sigma' (mean ± 1σ) behind each series
    axisName = null,        // the breadth panes' axis name when shown as percentile / z-score
    unitFn = undefined,     // grouping override (a normalized view shares one pane)
    scaleOf = null,         // (2026-12-04) key → typical size: one unit, very different sizes → separate panes
    drawdowns = null,       // [{from, to, depth}] — price drawdowns ≥ 20%, shaded
    measure = null,         // {from, to} — the reader's measured span, shaded
    zoom = null,            // {start, end} percent — the visible window survives a rebuild
    tickSpan = null,        // calendar days the axis labels are formatted for (visible span)
    measureMode = false,    // dragging measures instead of panning
    // ── Research Lab (owner 2026-12-01) ──
    rawFade = false,        // (2026-12-02) the smoothing is automatic (a long range): the daily line steps far back
    priceVix = null,        // (2026-12-02 Lab) VIX values aligned to `dates`: shaded under the index on its own hidden axis
    lineStyles = null,      // (owner 2026-12-08) the reader's own look per line: { key: lineStyleOf() }
    paneSizes = null,       // (owner 2026-12-08) the reader's dragged pane sizes: { paneSignature(panes): [share per pane] }
    events = null,          // [{key, date, label}] — `signalMarkers.eventMarks`: thin rules on the panes BELOW the top one
    //   (the top pane's clickable rules are `eventsSeries`, merged in by the component: a focus never rebuilds the chart)
  } = opts
  const panels = layoutPanels(selected, { split, priceKey, priceLabel, unitFn, scaleOf })
  // The context pane's key draws like any series, after the member's own picks.
  const drawn = priceKey && !selected.includes(priceKey) ? [...selected, priceKey] : selected
  const contextKeys = new Set(panels.filter(p => p.context).flatMap(p => p.keys))
  // Margins are percentages of the chart box; with a measured height they are derived
  // from pixels, so the axis labels and the slider keep their room at any height.
  const pct = px => (heightPx ? Math.min(30, (px / heightPx) * 100) : null)
  const grids = gridFor(panels, {
    top: pct(30) ?? 6,
    bottom: pct(slider ? 70 : 30) ?? 14,
    gap: pct(40) ?? 4,
    endLabels,
    contextMin: pct(96) ?? 14,
    shares: paneSizes?.[paneSignature(panels)] ?? null,
  })
  const { indexOf } = panelIndexByKey(panels)

  // ⛔ A panel that ASKED for log and cannot have it is recorded, not silently linear:
  // the caller renders the reason, so a control that did nothing is never mysterious.
  const refusals = []
  const isLog = panels.map(p => {
    const asked = p.context ? priceLog : logPanels.has(p.unit)
    if (!asked) return false
    const e = logEligibility(p, valuesByKey)
    if (!e.ok) { refusals.push({ unit: p.context ? 'price' : p.unit, reason: e.reason }); return false }
    return true
  })

  // A-06: tick text follows the span, and the year is never dropped. ⭐ The VISIBLE span
  // when the caller knows it (a 90-day view of a loaded 18-year history reads "Nov 27",
  // not "2026"); the loaded span otherwise.
  const span = tickSpan ?? spanDays(dates[0], dates[dates.length - 1])
  const boundary = tickBoundary(dates, span)
  const tick = v => fmtAxis(String(v), span)

  const xAxis = panels.map((_p, i) => ({
    type: 'category',
    data: dates,
    gridIndex: i,
    boundaryGap: false,
    axisLine: { lineStyle: { color: chrome.grid } },
    axisTick: { show: false },
    // Only the LAST panel carries the date labels: repeating them between panels
    // wastes the vertical space the panels themselves need.
    axisLabel: i === panels.length - 1
      ? { color: chrome.axis, fontSize: chrome.sm ?? 11, hideOverlap: true, interval: boundary ?? 'auto', formatter: tick }
      : { show: false },
    axisPointer: {
      show: true,
      label: {
        show: i === panels.length - 1,
        formatter: ({ value }) => formatTooltipDate(String(value)),
        backgroundColor: chrome.tooltipBg,
        color: chrome.heading,
        borderColor: chrome.tooltipBorder,
        borderWidth: 1,
      },
    },
  }))

  const yAxis = panels.map((p, i) => ({
    type: isLog[i] ? 'log' : 'value',
    gridIndex: i,
    scale: p.context ? true : (axisName ? true : p.scaled),
    name: p.context ? p.label : (axisName ?? UNIT_LABEL[p.unit] ?? p.unit),
    nameLocation: 'end',
    nameGap: 10,
    nameTextStyle: { color: chrome.axis, fontSize: Math.max(11, chrome.xs ?? 11), align: 'right', padding: [0, 6, 0, 0] },
    axisLabel: { color: chrome.axis, fontSize: Math.max(11, chrome.sm ?? 11), formatter: v => formatValue(v) },
    // The slim price pane: two or three ticks, never a stack of overlapping labels.
    ...(p.context ? { splitNumber: 2 } : {}),
    // A log axis snaps to powers of ten (100–1,000 flattened a price line); frame it on the data.
    // (2026-12-02) the framed edges are not round numbers ("7,537", "654.00"): label only the axis' own ticks
    ...(isLog[i] ? { min: ({ min }) => min * 0.97, max: ({ max }) => max * 1.03,
      axisLabel: { color: chrome.axis, fontSize: Math.max(11, chrome.sm ?? 11), formatter: v => formatValue(v), showMinLabel: false, showMaxLabel: false } } : {}),
    splitLine: { lineStyle: { color: chrome.grid } },
    axisLine: { show: false },
    axisTick: { show: false },
  }))

  // The first drawn series of each panel carries that panel's markLines (reference
  // levels, extremes, the LIVE rule), so each sits on its own panel's scale.
  const firstKeyOfPanel = panels.map(p => p.keys.find(k => indexOf(k) >= 0))
  const sampled = n => (allowSampling && shouldSample(n)) ? 'lttb' : undefined

  const series = []
  const studyLines = []
  for (const key of drawn) {
    const panelIdx = indexOf(key)
    if (panelIdx < 0) continue          // never default to panel 0 — see panels.js
    const values = valuesByKey[key] ?? []
    const mark = markOf(key)
    const last = lastRealIndex(values)
    const isContext = contextKeys.has(key)
    // The context pane is reference, not a reading: drawn in the chart's own label ink.
    const own = lineStyles?.[key] ?? null
    const colour = own?.color ?? (isContext ? (chrome.price ?? PRICE_LINE) : (colours?.[key] ?? stickyColour(key)))
    const isFirst = firstKeyOfPanel[panelIdx] === key
    const lines = isFirst
      ? panelLines(panels[panelIdx], panelIdx, { refLines, live, ftd, dates, chrome, events })
      : []
    // Bands are the series' OWN levels, so they ride on the series, in its colour.
    const band = !isContext && bands ? bandFor(values, bands) : null
    if (band) lines.push(...bandLines(band, colour))
    // MA Breadth extremes: one quiet band (80–100 and 0–20) instead of a ladder of rules.
    const extremeAreas = isFirst && extremes && panels[panelIdx].unit === UNIT.PCT ? extremeBand(chrome) : []
    const cover = coverageMarks(coverage, key, dates, chrome)
    const shaded = isFirst ? spanAreas({ drawdowns, measure, chrome, top: panelIdx === 0 }) : []
    const areas = [...(cover.markArea?.data ?? []), ...extremeAreas, ...shaded]
    // With an average drawn, the raw line steps back so the smoothed one reads first.
    const withMa = !isContext && ma
    series.push({
      id: key,
      name: isContext && priceLabel ? priceLabel : shortOf(key),
      // ⛔ A-28 · THE MARK COMES FROM THE REGISTRY, NOT FROM A TEST HERE. This read
      // `WEEKLY_METRICS.has(key)` directly, which was a second authority over "how is
      // this drawn" — right for weekly surveys and blind to the two metrics A-28 names
      // for BARS. `markOf` is the one answer: bars for a signed net and a sparse spike
      // count, steps for anything on a weekly cadence, lines elsewhere.
      type: mark === MARK.BARS ? 'bar' : 'line',
      // ⛔ Interpolating between two weekly readings invents daily values nobody
      // published; drawing a curve through 26 distinct spike counts invents a shape.
      step: mark === MARK.STEP ? 'end' : false,
      smooth: false,
      data: values,
      xAxisIndex: panelIdx,
      yAxisIndex: panelIdx,
      // ⚰️ The provisional tip used to be drawn with `showSymbol: true` and a per-point
      // `symbol` FUNCTION — ECharts evaluated it for every session on every pan step
      // (measured: ~40% of a pan step on an 18-year stack). It is one markPoint now.
      showSymbol: false,
      lineStyle: {
        width: own?.width ?? (isContext ? 1.5 : (withMa ? 1.25 : 2)), color: colour, type: own?.dash ?? 'solid',
        opacity: (own?.opacity ?? 1) * (withMa ? (rawFade ? 0.16 : 0.45) : 1),
      },
      itemStyle: { color: colour, opacity: own?.opacity ?? 1 },
      // (owner 2026-12-08) an area under the line, in its own colour
      ...(own?.area && mark !== MARK.BARS ? { areaStyle: { color: colour, opacity: own.areaOpacity ?? AREA_OPACITY } } : {}),
      // ⭐ Bars get a small gap so adjacent marks read as separate quantities rather
      // than one filled area — the same surface-gap rule the stacked panels use.
      barMaxWidth: mark === MARK.BARS ? 6 : undefined,
      // ⛔ `connectNulls: false` — a null is an ABSENT reading, and bridging it draws a
      // line through a period nobody measured.
      connectNulls: false,
      // ⛔⛔ NATIVE ECHARTS LTTB, delegated rather than reimplemented (D-053, `lttb.js`).
      // ECharts recomputes the sampling RATE itself from the rendered pixel width and the
      // visible window on every zoom and resize, so a pan draws ~one vertex per pixel
      // whatever the history length.
      sampling: sampled(values.length),
      // Direct label at the series end. ⭐ At the END only, never a number on every
      // point: `dataviz` calls that out, and on 4,530 sessions it is unreadable anyway.
      endLabel: endLabels && last >= 0
        ? { show: true, formatter: isContext && priceLabel ? priceLabel : shortOf(key), color: chrome.label, fontSize: chrome.sm ?? 11,
            distance: 6, valueAnimation: false }
        : { show: false },
      // ⛔⛔ TWO SERIES CONVERGING NEAR THE SAME VALUE STACK THEIR END LABELS ON TOP
      // OF EACH OTHER — delegated to ECharts' own label-layout pass (`moveOverlap`).
      labelLayout: { moveOverlap: 'shiftY' },
      emphasis: { disabled: true },
      ...(live && values[live.index] != null && Number.isFinite(values[live.index]) ? {
        markPoint: {
          silent: true, animation: false, symbol: 'circle', symbolSize: 7,
          itemStyle: { color: colour, borderColor: chrome.surface ?? 'transparent', borderWidth: 1.5 },
          label: { show: false },
          data: [{ coord: [dates[live.index], values[live.index]] }],
        },
      } : {}),
      ...(areas.length ? { markArea: { silent: true, animation: false, data: areas } } : {}),
      ...(lines.length
        ? { markLine: { silent: true, symbol: ['none', 'none'], animation: false, data: lines } }
        : {}),
    })
    // The studies laid over a series: its moving average (breadth), the price pane's own.
    const mas = isContext ? (priceMa ?? []) : (ma ? [ma] : [])
    mas.forEach((n, j) => {
      studyLines.push({
        id: `${key}::ma${n}`,
        name: `${isContext && priceLabel ? priceLabel : shortOf(key)} ${n}D avg`,
        type: 'line',
        data: movingAverage(values, n),
        xAxisIndex: panelIdx,
        yAxisIndex: panelIdx,
        showSymbol: false,
        smooth: false,
        connectNulls: false,
        silent: true,
        sampling: sampled(values.length),
        lineStyle: isContext
          ? { width: 1.25, color: chrome.axis, opacity: j === 0 ? 0.9 : 0.6, type: j === 0 ? 'solid' : 'dashed' }
          : { width: 1.75, color: colour },
        itemStyle: { color: isContext ? chrome.axis : colour },
        emphasis: { disabled: true },
        tooltip: { show: false },
        __base: key,
      })
    })
  }
  series.push(...studyLines)

  // (2026-12-02 Lab) the VIX shaded under the index: its own hidden axis in the price pane, scaled so a
  // spike reaches about 40% up the pane and never covers the line.
  const ctxIdx = panels.findIndex(p => p.context)
  const vixVals = ctxIdx >= 0 && Array.isArray(priceVix) ? priceVix.filter(v => typeof v === 'number' && Number.isFinite(v)) : []
  if (vixVals.length) {
    yAxis.push({ type: 'value', gridIndex: ctxIdx, show: false, min: 0, max: Math.max(...vixVals) * 2.4, splitLine: { show: false } })
    series.push({
      id: '__vix', name: 'VIX', type: 'line', data: priceVix, xAxisIndex: ctxIdx, yAxisIndex: yAxis.length - 1,
      showSymbol: false, smooth: false, connectNulls: false, z: 1, sampling: sampled(priceVix.length),
      lineStyle: { width: 0.8, color: VIX_INK, opacity: 0.5 }, areaStyle: { color: VIX_INK, opacity: 0.14 },
      itemStyle: { color: VIX_INK }, emphasis: { disabled: true },
    })
  }

  // A hidden series hides its studies with it.
  const isHidden = s => Boolean(hidden?.has(s.__base ?? s.id))
  const legendSelected = Object.fromEntries(series.map(s => [s.name, !isHidden(s)]))
  for (const s of series) delete s.__base

  const insideZoom = {
    id: 'dz-inside', type: 'inside', xAxisIndex: 'all',
    // Measuring drags a span instead of panning (the wheel still zooms).
    moveOnMouseMove: !measureMode,
    // ⭐ (owner 2026-12-04, "move extremely smoothly") no rate limit: with animation off ECharts throttles a pan to one
    // redraw per 20 ms (fixRate), which reads as a stutter under a 60–144 Hz pointer. zrender already coalesces
    // redraws to one per frame.
    throttle: 0,
    // ⭐ (2026-12-04) the wheel is the component's own eased zoom (panInertia.wheelTarget); ECharts' stepped wheel
    // zoom would fight it. Pinch is a separate handler and still zooms on touch.
    zoomOnMouseWheel: false,
    moveOnMouseWheel: false,
    ...(zoom ? { start: zoom.start, end: zoom.end } : {}),
  }

  return {
    animation: false,
    backgroundColor: 'transparent',
    textStyle: { fontFamily: CHART_FONT_FAMILY, color: chrome.label },
    grid: grids,
    xAxis,
    yAxis,
    series,
    // ⛔ ONE CROSSHAIR ACROSS THE STACK. Without the link, hovering one panel reads only
    // that panel and the reader has to align dates by eye — which is the comparison the
    // stack exists to make safe.
    axisPointer: {
      link: [{ xAxisIndex: 'all' }],
      label: { backgroundColor: chrome.tooltipBg },
      lineStyle: { color: chrome.axis, opacity: 0.5 },
    },
    tooltip: {
      trigger: 'axis',
      // ⭐ (2026-12-01) The values read in the legend row above the plot as the crosshair
      // moves — no floating box over the lines. The formatter stays for assistive paths
      // and tests; the box itself is not shown.
      showContent: false,
      // ⛔ A vertical hairline, never 'cross'. A cross drew a y-value label on EVERY
      // panel's axis, and the one the pointer had left kept a stale reading (a "10.89"
      // on the percent axis while the pointer sat in the stocks panel).
      axisPointer: { type: 'line' },
      confine: true,
      backgroundColor: chrome.tooltipBg,
      borderColor: chrome.tooltipBorder,
      padding: [8, 10],
      textStyle: { color: chrome.label, fontSize: chrome.base ?? 12 },
      extraCssText: 'border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,0.35);',
      formatter: params => tooltipHtml(params, { panels, panelOf: id => (id === '__vix' ? ctxIdx : indexOf(id)), chrome }),
    },
    // ⛔ ONE ZOOM DRIVING EVERY PANEL.
    dataZoom: [
      insideZoom,
      ...(slider ? [{
        id: 'dz-slider', type: 'slider', xAxisIndex: 'all', bottom: 12, height: 20,
        ...(zoom ? { start: zoom.start, end: zoom.end } : {}),
        borderColor: chrome.grid,
        backgroundColor: 'transparent',
        fillerColor: withAlpha(chrome.axis, 0.12),
        dataBackground: { lineStyle: { color: chrome.axis, opacity: 0.35 }, areaStyle: { opacity: 0 } },
        selectedDataBackground: { lineStyle: { color: chrome.axis, opacity: 0.6 }, areaStyle: { opacity: 0 } },
        // The accent marks the thing you grab, not a band of chrome (02-design §4).
        handleStyle: { color: chrome.axis, borderColor: chrome.axis },
        moveHandleStyle: { color: chrome.grid, opacity: 0.6 },
        emphasis: { handleStyle: { color: chrome.label } },
        textStyle: { color: chrome.axis, fontSize: Math.max(11, chrome.xs ?? 11) },
        labelFormatter: (_v, str) => (str ? fmtDay(String(str)) : ''),
        brushSelect: false,
      }] : []),
    ],
    // Identity is carried by the end labels + the readout above the plot. The hidden
    // legend exists only so a series the reader hid in the readout STAYS hidden across
    // every rebuild (A-08) — the chart runs `notMerge`.
    legend: {
      show: false,
      data: series.map(s => s.name),
      selected: legendSelected,
    },
    __panes: paneSignature(panels),   // which layout the drag handles' sizes belong to
    __refusals: refusals,      // read by the component; see the note in the component
  }
}

/** (owner 2026-12-08: "edit every plot. the color, opacity, line style, area") the choices a line's look can take. */
export const DASHES = ['solid', 'dashed', 'dotted']
export const WIDTHS = [1, 1.5, 2, 3]
export const AREA_OPACITY = 0.18

/** One line's saved look, only its well-formed parts: {color, opacity, dash, width, area, areaOpacity}; null if none. */
export function lineStyleOf(raw) {
  if (!raw || typeof raw !== 'object') return null
  const out = {}
  if (typeof raw.color === 'string' && /^#[0-9a-f]{6}$/i.test(raw.color)) out.color = raw.color
  const frac = v => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0.05, v)) : undefined)
  if (frac(raw.opacity) !== undefined) out.opacity = frac(raw.opacity)
  if (DASHES.includes(raw.dash)) out.dash = raw.dash
  if (WIDTHS.includes(raw.width)) out.width = raw.width
  if (raw.area === true) out.area = true
  if (frac(raw.areaOpacity) !== undefined) out.areaOpacity = frac(raw.areaOpacity)
  return Object.keys(out).length ? out : null
}

/** (owner 2026-12-08) A layout's name for its saved pane sizes: the panes' units top to bottom, the price pane last
 *  ("pct|price"). Sizes dragged for one stack never reshape a different one. */
export function paneSignature(panels) {
  return panels.map(p => (p.context ? 'price' : p.unit)).join('|')
}

/** A band's two edges as quiet rules in the series' own colour, labelled at the right. */
function bandLines(band, colour) {
  const rule = (at, text) => ({
    yAxis: at,
    lineStyle: { color: colour, type: 'dashed', width: 1, opacity: 0.55 },
    label: { formatter: text, position: 'insideEndTop', color: colour, fontSize: 11, opacity: 0.85 },
  })
  const out = [rule(band.hi, band.hiLabel), rule(band.lo, band.loLabel)]
  if (band.mid !== undefined) {
    out.push({ yAxis: band.mid, lineStyle: { color: colour, type: 'dotted', width: 1, opacity: 0.4 }, label: { show: false } })
  }
  return out
}

/** Price drawdowns and the measured span, shaded through a panel (labelled on the top one). */
function spanAreas({ drawdowns, measure, chrome, top }) {
  const out = []
  for (const d of drawdowns ?? []) {
    out.push([
      {
        xAxis: d.from,
        itemStyle: { color: withAlpha(DOWN_INK, 0.08) },
        label: top
          ? { show: true, position: 'insideTop', formatter: `${Math.round(d.depth)}%`, color: chrome.axis, fontSize: 11 }
          : { show: false },
      },
      { xAxis: d.to },
    ])
  }
  if (measure?.from && measure?.to) {
    out.push([
      { xAxis: measure.from, itemStyle: { color: withAlpha(chrome.label ?? DEFAULT_CHROME.label, 0.1) }, label: { show: false } },
      { xAxis: measure.to },
    ])
  }
  return out
}

/** The MA Breadth extremes as one quiet band: faint shading over 80–100 and 0–20. */
export const EXTREME_BAND = [[80, 100], [0, 20]]
function extremeBand(chrome) {
  const color = withAlpha(chrome.label ?? DEFAULT_CHROME.label, 0.05)
  return EXTREME_BAND.map(([lo, hi]) => [{ yAxis: lo, itemStyle: { color } }, { yAxis: hi }])
}

/** The markLine items one panel carries: metric reference levels, FTDs and the live rule. */
function panelLines(panel, panelIdx, { refLines, live, ftd, dates, chrome, events }) {
  const out = []
  for (const l of refLines ?? []) {
    if (l.unit !== panel.unit || panel.context) continue
    out.push({
      yAxis: l.at,
      lineStyle: { color: chrome.axis, type: 'dashed', width: 1, opacity: 0.4 },
      label: { formatter: l.label, position: 'insideStartTop', color: chrome.axis, fontSize: 11 },
    })
  }
  // Follow-through days: a dotted rule through EVERY panel (they date the market, not
  // one metric), labelled only on the top panel and only on the first of a cluster —
  // the same thinning V1 uses. Violet, as on V1, so the mark reads the same on both.
  for (const m of ftd ?? []) {
    out.push({
      xAxis: m.date,
      lineStyle: { color: chrome.ftd ?? DEFAULT_CHROME.ftd, type: 'dotted', width: 1, opacity: 0.8 },
      label: panelIdx === 0 && m.label
        ? { show: true, formatter: 'FTD', position: 'insideEndTop', rotate: 0, align: 'left',
            color: chrome.ftd ?? DEFAULT_CHROME.ftd, fontSize: 11, fontWeight: 600 }
        : { show: false },
    })
  }
  // Signal firings below the top pane: thin, silent rules, so the panes line up in time with the clickable ones.
  if (panelIdx > 0) {
    for (const m of events ?? []) {
      out.push({ xAxis: m.date, lineStyle: { color: chrome.axis, type: 'solid', width: 1, opacity: 0.18 }, label: { show: false } })
    }
  }
  // ⭐ The live rule is unlabelled (2026-12-01): "Live 12:54 PM ET · provisional" reads
  // once, in the status chip above the plot, instead of floating inside it.
  if (live && dates[live.index] !== undefined) {
    out.push({
      xAxis: dates[live.index],
      lineStyle: { color: chrome.axis, type: 'dashed', width: 1, opacity: 0.5 },
      label: { show: false },
    })
  }
  return out
}


/**
 * V2-3 (A-10) · the shaded regions for one series.
 *
 * ⛔⛔ RETURNS AN EMPTY OBJECT WHEN THERE IS NOTHING TO SAY, and that is load-bearing
 * rather than tidy. The owner's rail is that with coverage absent, V2-3 renders EXACTLY
 * what V2-2 renders — so this must contribute NO KEYS at all, not a `markArea` holding an
 * empty array. An empty markArea is still a property on the series, still serialises, and
 * would make the two options unequal while looking harmless.
 *
 * ⛔ A SPAN BEFORE A SERIES BEGINS IS SHADED, NEVER BLANK. Blank reads as "measured and
 * flat", which is precisely the lie A-10 names: *"Series that begin 2026-01-02 simply
 * start mid-plot."*
 */
function coverageMarks(coverage, key, dates, chrome = DEFAULT_CHROME) {
  if (!coverage) return {}
  const ink = coverageInks(chrome)
  const areas = []

  const region = coverage.regions?.[key]
  if (region) {
    areas.push([
      { xAxis: dates[region.fromIndex],
        itemStyle: { color: ink.notRecordedFill, borderColor: ink.notRecordedBorder, borderWidth: 1 } },
      { xAxis: dates[region.toIndex] },
    ])
  }
  // ⚰️ (owner 2026-12-08: "get rid of that shaded box") the reconstructed-history band is no longer drawn: on the
  // UCT charts it boxed everything before 2026-01. Reconstructed sessions are real readings; the count still says
  // itself behind ⓘ (`v2-reconstructed`). Only "not recorded at all" is shaded.

  if (!areas.length) return {}
  return { markArea: { silent: true, animation: false, data: areas } }
}

/** Index of the last non-null value, or -1. */
function lastRealIndex(values) {
  for (let i = values.length - 1; i >= 0; i -= 1) {
    if (values[i] !== null && values[i] !== undefined) return i
  }
  return -1
}

/**
 * ⭐ RESEARCH LAB · the signal firings on the TOP pane (owner 2026-12-01): one helper series that carries only a
 * markLine, NOT silent, so a click on a rule (or its label) opens the inspector — the click's `data` carries
 * `eventKey` and `date`. Direction-neutral ink (a firing is a fact, not a grade), the focused firing stronger.
 * ⭐ MERGED, NOT BUILT IN: the component sets it with `chart.setOption({ series: [this] })` after every option, so
 * focusing a firing (or opening the inspector) touches one tiny series instead of re-laying an 18-year chart
 * (measured in dev: ~2 s of main thread per click as part of the option). An empty list returns the same id with
 * no rules, which clears it.
 */
export function eventsSeries(events, focusEvent, chrome = DEFAULT_CHROME, { secondRow = false } = {}) {
  return {
    id: '__events',
    name: '__events',
    type: 'line',
    data: [],
    xAxisIndex: 0,
    yAxisIndex: 0,
    silent: false,
    tooltip: { show: false },
    markLine: {
      silent: false,
      symbol: ['none', 'none'],
      animation: false,
      emphasis: { lineStyle: { width: 2, opacity: 0.9 } },
      data: (events ?? []).map(m => {
        const on = focusEvent && focusEvent.key === m.key && focusEvent.date === m.date
        return {
          xAxis: m.date,
          eventKey: m.key,
          date: m.date,
          lineStyle: { color: on ? chrome.heading ?? chrome.label : chrome.label, type: on ? 'solid' : 'dashed', width: on ? 1.75 : 1, opacity: on ? 0.95 : 0.42 },
          label: (m.label || on)
            ? { show: true, formatter: on ? `${m.short ?? m.label ?? ''} · ${focusDateText(m.date)}` : m.label, position: 'insideEndTop', rotate: 0, align: 'left',
                color: on ? chrome.heading ?? chrome.label : chrome.label, fontSize: 11, fontWeight: 600,
                backgroundColor: chrome.tooltipBg, borderRadius: 4, padding: [2, 5],
                // under the FTD labels when those are drawn (same top edge otherwise): the two never collide
                ...(secondRow ? { offset: [0, 18] } : {}) }
            : { show: false },
        }
      }),
    },
  }
}

/** "Dec 13, 2022" for the focused firing's label (dates arrive as YYYY-MM-DD). */
function focusDateText(iso) {
  const d = new Date(`${iso}T12:00:00Z`)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}
