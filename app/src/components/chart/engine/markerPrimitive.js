// app/src/components/chart/engine/markerPrimitive.js
//
// ─── C3A: EVENT MARKERS, AS A PURE FUNCTION OF A COLUMN ─────────────────────
//
// `plotshape(cond, style = shape.triangleup, location = location.abovebar,
// text = "BUY")` draws a glyph on every bar where `cond` is true. The engine
// already carries the CONDITION — `pine.js` yields it as an ordinary 0/1 column
// and has done since before this wave, which is why a `plotshape` script can
// already be screened on. What it did not carry was the GLYPH; the translator's
// own header said so ("WHAT IS NOT CLAIMED: the GLYPH").
//
// ⭐⭐ THE WHOLE RENDER IS A LIST, AND THAT IS WHY IT LIVES HERE. Lightweight-
// charts takes markers as data (`createSeriesMarkers(series, markers)`), so the
// interesting part is deciding WHICH BARS and WHAT EACH SAYS — arithmetic over a
// column, testable without a chart, a canvas, or a DOM. `binder.js` does the
// attaching; this module answers the question.
//
// ⛔ AN EVENT COLUMN'S DOMAIN IS {0, 1, NaN} AND ALL THREE MEAN SOMETHING.
// `1` is the event. `0` is "computed, did not happen". `NaN` is the warm-up pad
// — bars before the condition is computable at all. Treating NaN as false would
// be harmless here (neither draws) but treating "any finite non-zero" as true
// would not: a `plotshape` fed a PRICE (which Pine allows, and which
// `location.absolute` is for) would then mark every bar with a non-zero price,
// which is every bar. So the test is explicit rather than truthy.

import { formatCompact, formatNumberMax } from '../../../lib/presentation/presentationPrimitives'
import { markerPercentText } from './markerValueText'
import { createWindowedMarkers } from '../windowedChart'
import { drawShape } from './objectCanvas'
import { marks } from './alertMarks.js'
import { createTextRows } from './markerTextRows.js'
import { isAhead, xReader } from './aheadOfNewest'
import { isPineMark, paintBlockArrow, paintPineMark, pineMarkSide } from './pineMarks.js'

/** ⭐⭐ VISUAL STEP 3c (2026-12-08) — THE FULL MARKER SET. Lightweight-charts 5.2 draws four marker shapes; Pine names
 *  twelve. The four go to LWC's own markers exactly as before; every other shape is drawn by a series primitive
 *  (`createGlyphPrimitive`) with the chart's object glyphs (`objectCanvas.drawShape`), so a triangle is a triangle. */
export const LWC_MARKER_SHAPES = Object.freeze(['circle', 'square', 'arrowUp', 'arrowDown'])
/** Each extended shape's glyph in `objectCanvas.drawShape`. */
export const GLYPH_OF = Object.freeze({
  diamond: 'diamond', triangleUp: 'triangleup', triangleDown: 'triangledown', cross: 'cross', xcross: 'xcross',
  flag: 'flag', labelUp: 'labelup', labelDown: 'labeldown',
})
/** A glyph's side in px at `size` 1, and the gap between a bar's high/low and an above/below glyph. */
export const GLYPH_PX = 12
export const GLYPH_GAP = 4
const NATIVE_GLYPH = Object.freeze({ circle: 'circle', square: 'square', arrowUp: 'arrowup', arrowDown: 'arrowdown' })

/** ⭐⭐ (2026-12-22, the 8-marker scoring against Deepvue's own pictures: AMD 1D, 280 bars in view) A PORTED DEEPVUE
 *  PROGRAM'S MARKER STANDS AT DEEPVUE'S OWN SIZE. Deepvue declares a marker's size in pixels (`size: 7`); the lane kept
 *  only the named size it falls in ('tiny' at 8 or less), and a circle went to LWC's own markers, whose smallest is 7 px:
 *  574's 5 px dots drew about twice Deepvue's size, 494's 7 px ones 8.1 px across against Deepvue's 5.8.
 *  Measured as INK, the same way on both pictures (each pixel's share of the mark's colour over the background, summed
 *  round the mark, as the diameter of a circle of that area; css px), Deepvue's beside ours at 0.72 x size:
 *    494 circle 7: Deepvue 5.79, ours 5.08 (x 1.14) · 574 circle 5: 4.49, 3.68 (x 1.22) · 427 triangle 6: 7.60, 6.61 (x 1.15).
 *    0.72 x the median ratio 1.15 = 0.83 x size. (A first fit by each mark's solid core alone, 0.717, read the
 *    antialiased edge as background on one picture and not the other: a ratio on one instrument cancels that.)
 *    stand:  centre to the bar's low / high: 5 -> 7.8, 6 -> 9.0, 7 -> 8.7, 8 -> 10.6.
 *            Least squares: 3.6 + 0.83 x size (RMS 0.45 px; a fixed gap or a pure multiple misses by 0.8).
 *  Only the shapes measured: circles and triangles. Every other shape, a Pine size ('tiny' ... 'huge', a multiplier) and a
 *  JavaScript one keep the chart's own sizes (`GLYPH_PX`, LWC's markers): `marker.px` is set by the Deepvue facade alone
 *  (`jsLane/prelude.js`). */
export const DV_SIDE_PER_PX = 0.83
export const DV_STAND_AT = 3.6
export const DV_STAND_PER_PX = 0.83
const DV_SIZED = new Set(['circle', 'triangleUp', 'triangleDown'])
/** The side a Deepvue-sized mark is drawn at, or null for every other mark. */
export const dvSide = (m) => (m && Number.isFinite(m.px) && m.px > 0 && DV_SIZED.has(m.shape) ? DV_SIDE_PER_PX * m.px : null)
/** Its centre's distance from the bar's high (above) or low (below). */
export const dvStand = (m) => DV_STAND_AT + DV_STAND_PER_PX * m.px

/** ⭐⭐ (2027-01-01, a blind ask for big dots and small dots: both drew alike) A DECLARED SIZE UNDER NORMAL IS DRAWN UNDER NORMAL.
 *  The library never draws its four shapes smaller than at a 12 px bar (`markerPixels.test.js` mirrors its floor), so 'tiny', 'small'
 *  and 'normal' were one picture. A mark whose author declared its size (`marker.sized`) and that is now below 1 is this chart's own
 *  glyph, at that share of what the library draws at normal: the same growth with the bar spacing, then the size. ⛔ Never under
 *  a side that can be seen. Normal and larger stay the library's. */
const SIZED_SHARE = Object.freeze({ circle: 0.8, square: 0.7, arrowUp: 1, arrowDown: 1 })
const SIZED_LEAST = Object.freeze({ circle: 4, square: 4, arrowUp: 6, arrowDown: 6 })
export function sizedSide(mk, barSpacing = 12) {
  if (!mk || mk.sized !== true || !(mk.size < 1) || !SIZED_SHARE[mk.shape]) return null
  const at = Math.min(30, Math.max(12, Number.isFinite(barSpacing) ? barSpacing : 12)) - 2
  return Math.max(SIZED_LEAST[mk.shape], at * SIZED_SHARE[mk.shape] * mk.size)
}

// a mark at the pane's edge is never LWC's: its markers have no such place; nor is one at Deepvue's size (LWC's have a floor)
// …nor a script's own (`pineMarks.js`: TradingView's sizes)
// …nor one a JavaScript indicator declared SMALLER than normal (`sizedSide`)
const isNative = (m) => !m.edge && !isPineMark(m) && dvSide(m) === null && sizedSide(m) === null && LWC_MARKER_SHAPES.includes(m.shape)

/** ⭐ (2026-12-22, flag-top, measured on Deepvue's AMD 1D: #213's flags) A TOP ROW'S CENTRE: this far under the pane's top. */
export const EDGE_ROW_PX = 10
/** A top-row mark under the legend's ink stands this far below the ink's bottom (its top edge). */
export const EDGE_DROP_GAP = 4

/**
 * ⭐ (2026-12-12, lane V) WHERE A MARK AT THE PANE'S EDGE STANDS: its centre's y. Pine's `location.top` / `location.bottom` put
 * a `plotshape` in one row along the edge, whatever the bars do. ⚰️ The chart stood it on its bar, so a row of squeeze dots
 * ran up and down with the histogram under it.
 * The bottom row stands in the empty margin the price scale keeps at that edge, next to the data; with no margin, at the
 * edge itself. ⭐ (2026-12-22, flag-top) The TOP row stands EDGE_ROW_PX under the pane's top, as Deepvue's and TradingView's
 * do. ⚰️ It stood in the scale's top margin, far down a tall pane, because the very top was the legend's: a flag under the
 * legend's ink now drops below it on its own (`underInkY`), and every other flag keeps the row.
 * @param side    'top' | 'bottom'   @param s the mark's height in px
 * @param height  the pane's height  @param margins the scale's `scaleMargins`, or null
 */
export function edgeRowY(side, s, height, margins) {
  if (side === 'top') return Math.max(EDGE_ROW_PX, s / 2 + 1)
  const share = margins && Number.isFinite(margins[side]) ? margins[side] : 0
  const off = Math.max(GLYPH_GAP + s / 2, share * height - GLYPH_GAP - s / 2)
  return side === 'top' ? off : height - off
}

/**
 * A top-row mark's y where the legend's ink may cover it: it moves only when its own box (x +- half, y +- half) meets one
 * of the ink's LINES (ragged: a short last line covers only its own width), and then stands just below that line, and
 * below the next line it would meet there, until it meets none.
 * @param lines the legend's ink lines over this pane, in its coordinates (`legendInk.linesIn`), or null
 */
export function underInkY(x, half, y, lines) {
  const at = (lines || []).filter((l) => x + half > l.left && x - half < l.right).sort((p, q) => p.top - q.top)
  for (const l of at) if (l.top < y + half && l.bottom > y - half - EDGE_DROP_GAP) y = Math.max(y, l.bottom + EDGE_DROP_GAP + half)
  return y
}

/**
 * ⭐⭐ (2026-12-13, set d picture-D004) A LABEL MARK WITH WORDS IS A LABEL: the words INSIDE a bubble sized to them, with a
 * pointer to its bar, as TradingView draws `plotshape(style=shape.labelup, text="LONG")` (why scripts set
 * `textcolor=color.white`). ⚰️ The chart drew a 12 px label glyph and the words outside it, so "LONG" sat on the candles
 * below. The words take a colour that reads on the fill (`labelInk`).
 */
export const LABEL_POINTER = 5
export const LABEL_PAD_X = 5
export const LABEL_H = 16
/** Dark or white text, whichever reads on `fill` ('#RRGGBB'; anything else gets white). */
export function labelInk(fill) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(String(fill || ''))
  if (!m) return '#FFFFFF'
  const [r, g, b] = [m[1], m[2], m[3]].map((h) => parseInt(h, 16) / 255)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.6 ? '#131722' : '#FFFFFF'
}
/** The whole label's height (bubble and pointer) at `scale`. */
export const labelHeight = (scale = 1) => LABEL_H * scale + LABEL_POINTER
/** Paint one label centred on (x, cy): its pointer up toward a bar above it (`up`), else down to a bar below it. */
export function paintTextLabel(ctx, mk, x, cy, up, scale = 1) {
  const h = LABEL_H * scale, H = h + LABEL_POINTER
  ctx.font = `${Math.round(11 * scale)}px sans-serif`
  const mt = typeof ctx.measureText === 'function' ? ctx.measureText(String(mk.text)) : null
  const tw = mt && Number.isFinite(mt.width) ? mt.width : String(mk.text).length * 6.5 * scale
  const w = Math.max(h, tw + 2 * LABEL_PAD_X * scale)
  const top = cy - H / 2
  const bTop = up ? top + LABEL_POINTER : top
  const fill = mk.color || '#2962FF'
  ctx.fillStyle = fill
  ctx.beginPath()
  if (up) { ctx.moveTo(x, top); ctx.lineTo(x - LABEL_POINTER, bTop); ctx.lineTo(x + LABEL_POINTER, bTop) }
  else { ctx.moveTo(x, top + H); ctx.lineTo(x - LABEL_POINTER, bTop + h); ctx.lineTo(x + LABEL_POINTER, bTop + h) }
  ctx.closePath()
  ctx.fill()
  ctx.fillRect(x - w / 2, bTop, w, h)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = labelInk(fill)
  ctx.fillText(String(mk.text), x, bTop + h / 2)
}

/** The side of a glyph as it is drawn: at Deepvue's own size where the mark has one, else GLYPH_PX times its size. */
export const markSide = (mk) => (isPineMark(mk) ? pineMarkSide(mk) : null) ?? dvSide(mk) ?? GLYPH_PX * (Number.isFinite(mk.size) ? mk.size : 1)

/**
 * ⭐ (2026-12-22, N041) THE MARKS OF AN EDGE ROW STAND APART. Every mark of a row has the same y, so a signal true on every
 * bar drew 12 px glyphs 4 px apart: one solid band. From the newest back, a row's mark is drawn only when it is at least
 * its own side and `gap` px from the last one drawn in that row. The newest is always drawn, and a mark that stands on its
 * bar is never touched. Only what is PAINTED is thinned: zooming in brings every mark back.
 * @param marks ascending by time   @param timeToX `(t) => x | null`   @param sideOf `(mark) => px`
 */
export function spacedEdgeMarks(marks, timeToX, sideOf, gap = 2) {
  const lastX = { top: Infinity, bottom: Infinity }
  const out = []
  for (let i = marks.length - 1; i >= 0; i -= 1) {
    const mk = marks[i]
    const x = mk.edge ? timeToX(mk.time) : null
    if (Number.isFinite(x)) {
      // 0.01: bar positions are floats, and a row spaced exactly side + gap must not lose marks to rounding
      if (lastX[mk.edge] - x < sideOf(mk) + gap - 0.01) continue
      lastX[mk.edge] = x
    }
    out.push(mk)
  }
  return out.reverse()
}

function glyphText(ctx, mk, x, cy, s, under, rows = null) {
  ctx.font = '11px sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = under ? 'top' : 'bottom'
  ctx.fillStyle = mk.color || '#2962FF'
  const base = under ? cy + s / 2 + 2 : cy - s / 2 - 2
  // (2026-12-21) a text that would lie on a neighbour's stands a row further from its bar (`markerTextRows.js`)
  const mt = rows && typeof ctx.measureText === 'function' ? ctx.measureText(String(mk.text)) : null
  const out = mt && Number.isFinite(mt.width) ? rows.offset(mt.width, x, base, under) : 0
  ctx.fillText(String(mk.text), x, base + out)
}

/**
 * Paint the extended-shape markers onto `ctx` (media coordinates). Pure over its inputs, so the render rail draws
 * through exactly this function.
 * @param {object} m `{ timeToX(t), priceToY(p), barAt(t), height, margins }` (the pane's height and its scale's margins); `barAt` answers `{high, low, value}` for a bar time
 *   (a candle host has high/low, a line host only value) or null.
 */
export function paintGlyphMarkers(ctx, markers, m) {
  const rows = createTextRows(m.seat ? m.seat.before() : [])
  for (const mk of markers) {
    if (Number.isFinite(mk.arrowPx)) { paintPineArrow(ctx, mk, m); continue }
    if (isPineMark(mk)) { paintPineMark(ctx, mk, m, m.seat ? rows : null); continue }
    const dv = dvSide(mk)
    const small = mk.edge ? null : sizedSide(mk, m.barSpacing)
    const glyph = GLYPH_OF[mk.shape] || (mk.edge || mk.stranded || dv !== null || small !== null ? NATIVE_GLYPH[mk.shape] : null)
    if (!glyph) continue
    const x = m.timeToX(mk.time)
    if (mk.edge) {
      if (x == null || !Number.isFinite(m.height)) continue
      const side = markSide(mk)
      const row = edgeRowY(mk.edge, side, m.height, m.margins || null)
      const y = mk.edge === 'top' ? underInkY(x, side / 2, row, m.topInk) : row
      ctx.save()
      drawShape(ctx, glyph, x, y, side, mk.color || '#2962FF')
      // its words go inward, where there is room
      if (mk.text) glyphText(ctx, mk, x, y, side, mk.edge === 'top', rows)
      ctx.restore()
      continue
    }
    const held = m.barAt(mk.time)
    // a host point with no value (whitespace) is no point: the glyph stands on `mk.stand` there, if it has one
    const valued = held && (Number.isFinite(held.high) || Number.isFinite(held.low) || Number.isFinite(held.value))
    // (2026-12-21) a mark at its own price (`atPriceMiddle`) stands on that price, host point or not
    const own = mk.position === 'atPriceMiddle' && Number.isFinite(mk.price) ? mk.price : null
    const bar = valued ? held : own !== null ? { high: own, low: own, value: own }
      : (Number.isFinite(mk.stand) ? { high: mk.stand, low: mk.stand, value: mk.stand } : null)
    if (x == null || !bar) continue
    const s = small ?? markSide(mk)
    const hi = Number.isFinite(bar.high) ? bar.high : bar.value
    const lo = Number.isFinite(bar.low) ? bar.low : bar.value
    const pos = mk.position || 'aboveBar'
    // (2026-12-13, M3) a mark at its own price stands centred on it, as LWC's `atPriceMiddle` does
    const yRef = m.priceToY(pos === 'atPriceMiddle' && Number.isFinite(mk.price) ? mk.price
      : pos === 'aboveBar' ? hi : pos === 'belowBar' ? lo : bar.value ?? hi)
    if (yRef == null || !Number.isFinite(yRef)) continue
    if ((glyph === 'labelup' || glyph === 'labeldown') && mk.text) {
      const scale = Number.isFinite(mk.size) ? mk.size : 1, H = labelHeight(scale)
      const ly = pos === 'aboveBar' ? yRef - GLYPH_GAP - H / 2 : pos === 'belowBar' ? yRef + GLYPH_GAP + H / 2 : yRef
      ctx.save()
      paintTextLabel(ctx, mk, x, ly, glyph === 'labelup', scale)
      ctx.restore()
      continue
    }
    const off = dv !== null ? dvStand(mk) : GLYPH_GAP + s / 2
    const cy = pos === 'aboveBar' ? yRef - off : pos === 'belowBar' ? yRef + off : yRef
    ctx.save()
    drawShape(ctx, glyph, x, cy, s, mk.color || '#2962FF')
    if (mk.text) glyphText(ctx, mk, x, cy, s, pos === 'belowBar', rows)
    ctx.restore()
  }
  if (m.seat) m.seat.keep(rows.placed)
}

/** ⭐ (2026-12-09, visual step 14) Pine's plotarrow glyph: a stem `arrowPx` long with a head, pointing up from below
 *  the bar's low (`pineArrowUp`) or down from above its high (`pineArrowDown`). */
export const PINE_ARROW_HEAD = 6
function paintPineArrow(ctx, mk, m) {
  const x = m.timeToX(mk.time)
  const bar = m.barAt(mk.time)
  if (x == null || !bar) return
  const up = mk.shape === 'pineArrowUp'
  const ref = up ? (Number.isFinite(bar.low) ? bar.low : bar.value) : (Number.isFinite(bar.high) ? bar.high : bar.value)
  const y0 = m.priceToY(ref)
  if (y0 == null || !Number.isFinite(y0)) return
  if (mk.block) { paintBlockArrow(ctx, x, y0, up ? 1 : -1, mk, m.barSpacing); return }
  const len = Math.max(PINE_ARROW_HEAD, mk.arrowPx)
  const tip = up ? y0 + GLYPH_GAP : y0 - GLYPH_GAP
  const tail = up ? tip + len : tip - len
  const head = up ? tip + PINE_ARROW_HEAD : tip - PINE_ARROW_HEAD
  ctx.save()
  ctx.strokeStyle = mk.color || '#2962FF'
  ctx.fillStyle = mk.color || '#2962FF'
  ctx.lineWidth = 2
  ctx.beginPath(); ctx.moveTo(x, head); ctx.lineTo(x, tail); ctx.stroke()
  ctx.beginPath(); ctx.moveTo(x, tip); ctx.lineTo(x - PINE_ARROW_HEAD / 2 - 1, head); ctx.lineTo(x + PINE_ARROW_HEAD / 2 + 1, head)
  ctx.closePath(); ctx.fill()
  ctx.restore()
}

/** The marks between the chart's first and last visible time, one comparison each. A mark on nearly every bar (the dots of a
 *  squeeze that is off) is thousands of marks on a long history, and each one placed costs a search. Every mark where the
 *  range is unknown or of another kind than the marks' own times. */
export function marksInView(markers, range) {
  const t = range && typeof range.from
  if ((t !== 'number' && t !== 'string') || typeof range.to !== t) return markers
  return markers.filter((m) => typeof m.time !== t || (m.time >= range.from && m.time <= range.to))
}

/** A series primitive drawing the extended-shape markers on the series it is attached to.
 *  ⭐ ENGINE 152 — `scale`: the series whose bars and prices place them, where they hang on ANOTHER of its pane to be painted in that one's turn: a
 *  Pine script's marks stand among its plots, in the order it plots them (`hist-check-504`), and behind the candles with them. ⚰️ Over everything. */
export function createGlyphPrimitive({ legendInk = null, scale = null, seat = null } = {}) {
  let markers = []
  let unlisten = null
  let series = null
  let chart = null
  let requestUpdate = null
  // ⭐⭐ (2026-12-22, set d long_conversation-D005: an indicator's 'above' marks painted 380 px under its line) THE HOST'S
  // VALUES CAN CHANGE WHILE ITS LENGTH AND ITS LAST TIME DO NOT: the deep history lands (a running total starts years
  // earlier), a setting is changed, the forming bar moves. The values were kept until the length or the last time changed,
  // so the marks kept the old heights. The series says when its data changed; until then nothing is read again (a pan costs
  // no reading). A host that cannot say is read on every paint.
  let values = null
  let listens = false
  const onData = () => { values = null }
  let spaced = false
  let kept = null
  // The marks to paint. The row is thinned over the WHOLE list, and again only when the zoom, the marks or the bars change:
  // thinned from the marks in view, or on every frame, a pan would make the row's marks jump from bar to bar.
  const toPaint = (ts, map, timeToX) => {
    if (!spaced) return markers
    let zoom = null
    try { zoom = ts.options().barSpacing } catch { zoom = null }
    if (kept && zoom != null && kept.zoom === zoom && kept.of === markers && kept.map === map) return kept.list
    kept = { zoom, of: markers, map, list: spacedEdgeMarks(markers, timeToX, markSide) }
    return kept.list
  }
  const barMap = () => {
    if (listens && values) return values
    let data = []
    try { data = series.data() || [] } catch { data = [] }
    values = new Map()
    for (const d of data) values.set(d.time, { high: d.high, low: d.low, value: Number.isFinite(d.value) ? d.value : d.close })
    return values
  }
  const paneView = {
    zOrder: () => (scale ? 'normal' : 'top'),
    renderer: () => ({
      draw: (target) => {
        if (!series || !chart || !markers.length) return
        const ts = chart.timeScale()
        const map = barMap()
        let margins = null
        try { margins = series.priceScale().options().scaleMargins || null } catch { margins = null }
        let range = null
        try { range = ts.getVisibleRange() } catch { range = null }
        // the legend's ink over this pane, asked only when a top row is drawn (`legendInk.js`: kept until the legend changes)
        let topInk = null
        if (legendInk && markers.some((mk) => mk.edge === 'top')) {
          try { topInk = legendInk.linesIn(series.getPane().getHTMLElement()) } catch { topInk = null }
        }
        const timeToX = xReader(ts)
        target.useMediaCoordinateSpace(({ context, mediaSize }) => paintGlyphMarkers(context, marksInView(toPaint(ts, map, timeToX), range), {
          height: mediaSize ? mediaSize.height : null, margins, topInk, barSpacing: spacingOf(ts),
          timeToX,
          // `seat`: this output's place among its indicator's, for the words it writes (only where its labels are kept apart)
          seat: spaced ? seat : null,
          priceToY: (p) => { try { return series.priceToCoordinate(p) } catch { return null } },
          // a mark past the newest bar stands over or under the newest one's high or low, as TradingView's does (hist-check-471)
          barAt: (t) => map.get(isAhead(t) ? t.last : t) || null,
        }))
      },
    }),
  }
  return {
    primitive: {
      paneViews: () => [paneView],
      updateAllViews: () => {},
      attached: (param) => {
        series = scale || param.series || null; chart = param.chart || null; requestUpdate = param.requestUpdate || null
        values = null
        try { if (series && typeof series.subscribeDataChanged === 'function') { series.subscribeDataChanged(onData); listens = true } } catch { listens = false }
        // a legend that changes (a row added, the legend collapsed) repaints the top row
        if (legendInk && typeof legendInk.listen === 'function') unlisten = legendInk.listen(() => { if (requestUpdate) requestUpdate() })
      },
      detached: () => {
        if (unlisten) unlisten(); unlisten = null
        if (listens) { try { series.unsubscribeDataChanged(onData) } catch { /* the series is gone */ } }
        listens = false; series = null; chart = null; requestUpdate = null
      },
    },
    /** `spaceEdges`: a JavaScript indicator's edge rows are thinned to stand apart (`spacedEdgeMarks`); every mark is kept here. */
    setMarkers(list, spaceEdges = false) {
      markers = Array.isArray(list) ? list : []
      spaced = spaceEdges === true
      kept = null
      if (requestUpdate) requestUpdate()
    },
    get markers() { return markers },
  }
}

/** Does this column value mark its bar?
 *
 *  ⚠️ `> 0` RATHER THAN `!== 0`, and it is deliberate. Pine's own rule for
 *  `plotchar`/`plotshape` is that the series is drawn where it is neither `na`
 *  nor `false`; a translated boolean is exactly 0 or 1, so the two readings
 *  agree on every column this engine actually produces. Where they differ — a
 *  NEGATIVE number — `> 0` is the safer half: `plotarrow` (the one call whose
 *  sign is its meaning) would otherwise mark its down-arrows as up-events. */
// (2026-12-12) the ONE predicate, shared with the alert lane's chart rule (`alertMarks.js`), so an alert on a
// marker and the marker itself can never disagree about which bars carry it
export { marks }

/**
 * The markers one plot draws.
 *
 * @param {object} spec
 * @param {ArrayLike<number>} spec.column the event column, one value per bar
 * @param {Array<number>} spec.times one chart time per bar, already adjusted
 * @param {object} spec.marker `{shape, position, size, text}` — the validated
 *   `plots[i].marker`
 * @param {string} spec.color the marker colour, already resolved
 * @param {ArrayLike<number>|null} [spec.condColumn] a `colorMode: 'column:<key>'`
 *   condition, so a marker can take the same two-colour treatment a line does
 * @param {string|null} [spec.colorUp]
 * @param {string|null} [spec.colorDown]
 * @param {function|null} [spec.colourAt] ⭐ ENGINE 58 — `(i) => colour|null` for a
 *   palette / gradient / packed rule; null falls back to `color`
 * @param {boolean} [spec.unknownNone] ⭐ P1 — `binder.unknownColourRule(def)`: an
 *   UNKNOWN colour condition takes the marker's own `color`, never `colorDown`
 *   (a semantics-2 document). Off ⇒ Pine's `na`-takes-else (owner ruling 2).
 *   ⛔ An unknown MARKER column already draws no marker (`marks`), on every lane.
 * @returns {Array<object>} LWC marker objects, ascending by time
 */
/** ⭐⭐ (2026-11-29) a value written on a marker, compactly, in the house format (`presentationPrimitives`):
 *  1.2M, 45.6K, 2.5B from 1,000 up, the number itself to two decimals below. */
export function compactValue(v) {
  if (!Number.isFinite(v)) return ''
  // (2026-12-21) a value that rounds to zero is "0", never "-0" (the formatter keeps the sign of what it rounded away)
  return Math.abs(v) >= 1000 ? formatCompact(v, { trim: true, absent: '' }) : formatNumberMax(Math.abs(v) < 0.005 ? 0 : v, { maxDecimals: 2, absent: '' })
}

/** ⭐⭐ (2026-12-21, capability N535: a trade's result on its exit marker read "0", "0.17", "-0.54") a PERCENT written on a
 *  marker (`marker.textFormat`, from a percent output): two decimals and the % sign, so a small result is 0.17% and one
 *  that rounds to nothing is 0.00% (never -0.00%); `signed` adds the + of a gain. */
export function percentText(v, signed = false) {
  if (!Number.isFinite(v)) return ''
  const body = Math.abs(v).toFixed(2)
  return `${Number(body) === 0 ? '' : v < 0 ? '-' : signed ? '+' : ''}${body}%`
}
const MARKER_TEXT = Object.freeze({ pct: (v) => percentText(v, false), signedPct: (v) => percentText(v, true) })

export function markersFor({ column, times, marker, color,
  condColumn = null, colorUp = null, colorDown = null, unknownNone = false, colourAt = null, textColumn = null, textFormat = null,
  scaleColumn = null, atColumn = null, standColumn = null }) {
  const out = []
  if (!column || !times || !marker) return out
  // ⭐ (visual step 14) Pine's plotarrow: |value| / the largest |value| of the column, between min and max px
  const arrow = marker.arrow && typeof marker.arrow === 'object' ? marker.arrow : null
  let arrowMax = 0
  if (arrow) {
    const src = scaleColumn || column
    for (let j = 0; j < src.length; j += 1) if (Number.isFinite(src[j]) && Math.abs(src[j]) > arrowMax) arrowMax = Math.abs(src[j])
  }
  const n = Math.min(
    typeof column.length === 'number' ? column.length : 0,
    times.length,
  )
  // ⭐ THE TWO-COLOUR RULE IS THE SAME ONE `binder.toPoints` APPLIES TO A LINE,
  // read off the same fields. A marker whose colour rule disagreed with the line
  // drawn from the same condition would be two authorities over one signal.
  const twoTone = condColumn && colorUp && colorDown
  // ⭐ (2026-12-13, M3) a marker AT A VALUE (`marker.at`): each mark stands at its own price (LWC's `atPriceMiddle`), and a
  // marked bar with no price draws nothing (never a guess). The mark itself is the column's, as every marker's (`marks`).
  const atPrice = marker.at && atColumn ? atColumn : null
  // ⭐⭐ ENGINE 152: a script's mark AT ITS VALUE (`location.absolute`) is drawn at zero and below it too: only `na` and a
  // yes/no output's `false` draw nothing. ⚰️ Every mark on a negative oscillator was missing.
  const own = isPineMark(marker) && marker.position === 'inBar'
  const yesNo = own && !Array.prototype.some.call(column, (v) => Number.isFinite(v) && v !== 0 && v !== 1)
  const twoWay = arrow && typeof arrow.down === 'string'
  for (let i = 0; i < n; i += 1) {
    if (!(twoWay ? Number.isFinite(column[i]) && column[i] !== 0 : own && !yesNo ? Number.isFinite(column[i]) : marks(column[i]))) continue
    if (atPrice && !(i < atPrice.length && Number.isFinite(atPrice[i]))) continue
    const known = twoTone && Number.isFinite(condColumn[i])
    // ⭐ ENGINE 58 — `colourAt(i)`: a palette / gradient / run-computed colour's
    // per-bar answer (`binder.pointColour`), the plot's own colour where it has none.
    const c = !twoTone ? (typeof colourAt === 'function' ? (colourAt(i) || color) : color)
      : known ? (condColumn[i] !== 0 ? colorUp : colorDown)
        : (unknownNone ? color : colorDown)
    const m = {
      time: times[i],
      position: marker.position || 'aboveBar',
      shape: marker.shape,
      color: c,
    }
    // `location.top` / `bottom`: the one case the translator flags as not standing on its bar (`pine.js::PINE_MARKER_LOCATIONS`)
    if (atPrice) { m.position = 'atPriceMiddle'; m.price = atPrice[i] } else if (own && isAhead(times[i])) { m.position = 'atPriceMiddle'; m.price = column[i] }
    if (marker.positionApprox === true && marker.position !== 'inBar' && !atPrice) m.edge = marker.position === 'belowBar' ? 'bottom' : 'top'
    if (marker.text) m.text = marker.text
    if (isPineMark(marker)) {
      m.pine = marker.pine
      if (marker.char) m.char = marker.char
      if (marker.textColor) m.textColor = marker.textColor
    }
    // ⭐⭐ (2026-11-29) the label's value on THIS bar (`marker.textFrom`); a bar with no value keeps the fixed text only
    if (textColumn && i < textColumn.length && Number.isFinite(textColumn[i])) {
      // (2026-12-21) in its output's own unit: a percent output writes a percent (`markerValueText.js`). A script that
      // DECLARES its output a result (`format: 'signedPercent'` -> `marker.textFormat: 'signedPct'`) is signed whatever
      // its name; a marker with no format handed in keeps the script's own (`MARKER_TEXT`)
      const own = MARKER_TEXT[marker.textFormat]
      const shown = marker.textFormat === 'signedPct' ? own(textColumn[i])
        : textFormat ? markerPercentText(textColumn[i], textFormat)
        : own ? own(textColumn[i]) : compactValue(textColumn[i])
      m.text = marker.text ? `${marker.text} ${shown}` : shown
    }
    if (Number.isFinite(marker.size)) m.size = marker.size
    if (marker.sized === true) m.sized = true
    if (Number.isFinite(marker.px) && marker.px > 0) m.px = marker.px
    // (2026-12-20, N041) where the host has no point on this bar, the value the glyph stands on (`binder.glyphStandColumn`)
    if (standColumn && i < standColumn.length && Number.isFinite(standColumn[i])) m.stand = standColumn[i]
    if (arrow) {
      m.shape = marker.shape === 'arrowDown' ? 'pineArrowDown' : 'pineArrowUp'
      const r = arrowMax > 0 ? Math.min(1, Math.abs(column[i]) / arrowMax) : 0
      m.arrowPx = arrow.min + r * (arrow.max - arrow.min)
      if (twoWay) {
        m.block = true
        if (column[i] < 0) { m.shape = 'pineArrowDown'; m.position = 'aboveBar'; m.color = arrow.down }
      }
    }
    out.push(m)
  }
  return out
}

/**
 * A tiny stateful holder so the binder can create the controller once and
 * update it, rather than re-creating markers on every bar update.
 *
 * ⛔ IT NEVER IMPORTS `lightweight-charts`. The factory is injected, exactly as
 * `binder.js` injects everything else it needs from the chart library — that is
 * what lets every engine test in this directory run without a canvas, and what
 * makes this module's own behaviour checkable with a two-line fake.
 */
// ⭐ 3c: `attachGlyphs(primitive)` is binder's capability (only binder attaches a primitive: primitiveGate.test.js);
// without it the extended shapes are not drawn, never attached from here.
/** ⭐ (2026-12-21, rig P5688g N902: every drop arrow in ONE column) the times at which `series` holds a value. LWC's
 *  markers plugin places a marker with `dataByIndex(i, NearestLeft)`, and a series' plot list holds only valued points,
 *  so a native marker on a bar where its host is blank snaps onto the host's previous valued point. null: unknown. */
export function valuedTimes(series) {
  let rows = null
  try { rows = series && typeof series.data === 'function' ? series.data() : null } catch { rows = null }
  if (!Array.isArray(rows)) return null
  const out = new Set()
  for (const d of rows) {
    if (d && (Number.isFinite(d.value) || Number.isFinite(d.close))) out.add(typeof d.time === 'object' ? JSON.stringify(d.time) : d.time)
  }
  return out
}

const spacingOf = (ts) => { try { const v = ts.options().barSpacing; return Number.isFinite(v) ? v : null } catch { return null } }

export function createMarkerLayer(createSeriesMarkers, series, attachGlyphs = null, { strandable = false, legendInk = null, inTurn = false, seat = null } = {}) {
  let controller = null
  let last = null
  let glyphs = null
  return {
    set(all, { spaceEdges = false } = {}) {
      // ⚠️ A NO-OP WRITE IS SKIPPED. Markers are re-derived on every bind, and
      // a chart that re-sets an identical list on every 250ms bar tick spends
      // its frame budget redrawing the same glyphs.
      const sig = (spaceEdges ? 'spaced:' : '') + JSON.stringify(all)
      if (sig === last) return
      last = sig
      // ⭐ 3c: LWC's four shapes stay LWC markers; every other shape goes to the glyph primitive on the same series
      // (a host that cannot hold the primitive keeps an edge mark on its bar, as before, rather than losing it)
      const native = typeof attachGlyphs === 'function' ? isNative : (m) => LWC_MARKER_SHAPES.includes(m.shape)
      // ⭐ (2026-12-21) on a sibling host (`strandable`), a native marker on a bar the host leaves blank is stranded: the
      // library would move it to the host's previous point, so the glyph primitive draws it on its own bar instead
      const held = strandable && typeof attachGlyphs === 'function' ? valuedTimes(series) : null
      const key = (t) => (typeof t === 'object' ? JSON.stringify(t) : t)
      const stranded = (m) => held !== null && native(m) && !held.has(key(m.time))
      const markers = all.filter((m) => native(m) && !stranded(m))
      const extended = all.filter((m) => !native(m)).concat(all.filter(stranded).map((m) => ({ ...m, stranded: true })))
      if (extended.length && !glyphs && typeof attachGlyphs === 'function') {
        glyphs = createGlyphPrimitive({ legendInk, scale: inTurn ? series : null, seat })
        try { attachGlyphs(glyphs.primitive) } catch { glyphs = null }
      }
      if (glyphs) glyphs.setMarkers(extended, spaceEdges)
      if (!controller) {
        if (!markers.length) return
        // window-aware: only the markers inside the chart's render window reach the plugin (chart/windowedChart.js)
        controller = createWindowedMarkers(createSeriesMarkers, series, markers)
        return
      }
      controller.setMarkers(markers)
    },
    clear() {
      if (seat) seat.leave()
      if (controller) {
        last = '[]'
        controller.setMarkers([])
      }
      if (glyphs) {
        last = '[]'
        glyphs.setMarkers([])
      }
    },
    get attached() { return controller !== null || glyphs !== null },
    /** The marks its own glyph layer holds (LWC's own are the controller's). */
    get glyphMarks() { return glyphs ? glyphs.markers : [] },
  }
}
