// app/src/components/chart/engine/objectCanvas.js
//
// ─── ⭐⭐ C3B — THE CHART ADAPTER, AS A PURE FUNCTION ────────────────────────
//
// The last layer:
//
//   PINE → OBJECT PROGRAM → EVALUATOR → GENERIC RENDER STATE → **this** → chart
//
// ⭐⭐ IT IS PURE ON PURPOSE, and that is the whole reason it is a module rather
// than the body of a React component. Everything above it is already covered by
// unit tests; a painter buried in a `useEffect` would be the one layer nobody
// could test, which is exactly where a drawing quietly goes wrong. So the
// coordinate functions and the 2D context are ARGUMENTS: a test can hand it a
// recording stub and assert what was drawn, and the component becomes a shell
// with nothing in it to get wrong.
//
// ⛔ AND IT NEVER INVENTS A COORDINATE. `timeToX` returns null for a time the
// chart cannot place (off the visible axis on a chart that has not settled);
// `priceToY` returns null past the pane. An object with a null coordinate is
// SKIPPED and counted in `stats.skipped` — never clamped to an edge, which
// would pile every off-screen line onto the last visible bar and look like a
// cluster the author never drew.
//
// ⭐⭐ TABLES ARE VIEWPORT-ANCHORED AND ARE NO LONGER DRAWN HERE. Their position
// is `top_right`, not a price and a time, so `layoutTables` (still below, still
// the one authority for what the grid IS) gives a grid plus a PANE FRACTION —
// and R2 step 6 gave that grid to `objectTableDom.js`, which builds a real
// `<table>`. Read that file's header for the three reasons; the short one is
// that a raster cannot carry a trailing space and the vendor comparison needs
// the string. This file keeps the lines, labels, boxes and fills, which do live
// in price/time and do belong on a canvas.
//
// ⚰️ AND FOR ONE ROUND OF EVIDENCE THEY WERE NOT DRAWN AT ALL. `layoutTables`
// existed, was tested, and had no consumer: the live run reported `tables: 1`
// beside `pixels: 0`, and the comment that used to sit here said a DOM layer
// would place them — a layer nobody had written. 19 of the reachable 27 scripts
// are table-driven, so that was the majority of the population rendering nothing
// while every count looked right. ⛔ That layer exists NOW, and the canvas
// painter was removed in the same commit rather than kept beside it: two
// renderers over one layout would put the same dashboard on the pane twice.

/** Pine's label styles → where the label body sits relative to its anchor.
 *  ⛔ A STYLE WE DO NOT KNOW DRAWS A PLAIN BOX AT THE ANCHOR rather than
 *  guessing a direction: an arrow pointing the wrong way is a worse error than
 *  no arrow. */
export const LABEL_ANCHOR = Object.freeze({
  label_down: { dx: 0, dy: -1 },
  label_up: { dx: 0, dy: 1 },
  label_left: { dx: 1, dy: 0 },
  label_right: { dx: -1, dy: 0 },
  label_lower_left: { dx: 1, dy: -1 },
  label_lower_right: { dx: -1, dy: -1 },
  label_upper_left: { dx: 1, dy: 1 },
  label_upper_right: { dx: -1, dy: 1 },
  label_center: { dx: 0, dy: 0 },
  none: { dx: 0, dy: 0 },
  circle: { dx: 0, dy: 0 },
  square: { dx: 0, dy: 0 },
  diamond: { dx: 0, dy: 0 },
  arrowup: { dx: 0, dy: 1 },
  arrowdown: { dx: 0, dy: -1 },
  triangleup: { dx: 0, dy: 1 },
  triangledown: { dx: 0, dy: -1 },
  xcross: { dx: 0, dy: 0 },
  cross: { dx: 0, dy: 0 },
  flag: { dx: 0, dy: -1 },
  text_outline: { dx: 0, dy: 0 },
})

/** Pine's text-size words in pixels. ⭐ EXPORTED because the DOM table
  *  adapter reads the SAME vocabulary — a `size = size.small` label on the
  *  canvas and a `text_size = size.small` cell in the table must mean one
  *  number, and two private copies is how they stop meaning one number. */
import { drawingDash } from './tvDashes.js'
import { spreadLabels, leftEdgeShift, paneEdgeShift, fitSideways } from './objectLabelSpread.js'
import { AHEAD_ROOM_BARS as AHEAD_BARS_MAX } from '../labelRoom.js'
import { staggerLabels, STAGGER_CAP } from './objectLabelStagger.js'
import { placeBoxTexts } from './objectBoxText.js'
import { POINT_SIZE_ANCHORS, pointSizeWord } from './objectPointSizes.js'
import { paintTradeMarkers } from './tradeMarkerPaint.js'
import { parseHex, contrastRatio } from './oklab.js'
import { drawPineArrowhead, onPixel, paintPineBox, paintPineLabels } from './pineDrawings.js'
import { isClearColour } from './paintPrimitive.js'

/** ⭐⭐ visual step 12 — AUTO-CONTRAST LABEL TEXT. A label that names no text colour is written in white
 *  (TradingView's default), which vanishes on a light body (a yellow or white label). When the body is a
 *  solid colour (`#rrggbb`, or an alpha of at least 0.8) and white reads below WCAG's 3:1 on it, the text
 *  is written in the dark ink instead. A label that NAMES its text colour is never changed. */
export const LABEL_DARK_INK = '#131722'
export function autoLabelTextColor(body) {
  const c = parseHex(body)
  if (!c || c.a < 204) return '#FFFFFF'
  const hex = body.slice(0, 7)
  const white = contrastRatio(hex, '#ffffff')
  return white !== null && white < 3 && contrastRatio(hex, LABEL_DARK_INK) > white ? LABEL_DARK_INK : '#FFFFFF'
}

/** Where two drawn segments `{x1, y1, x2, y2}` cross strictly between their ends, or null (parallel, or meeting only
 *  beyond an end, or at one). Pixels in, a pixel point out. */
export function crossingOf(a, b) {
  const ax = a.x2 - a.x1, ay = a.y2 - a.y1, bx = b.x2 - b.x1, by = b.y2 - b.y1
  const den = ax * by - ay * bx
  if (![ax, ay, bx, by].every(Number.isFinite) || Math.abs(den) < 1e-9) return null
  const t = ((b.x1 - a.x1) * by - (b.y1 - a.y1) * bx) / den
  const u = ((b.x1 - a.x1) * ay - (b.y1 - a.y1) * ax) / den
  return t > 0 && t < 1 && u > 0 && u < 1 ? { x: a.x1 + t * ax, y: a.y1 + t * ay } : null
}

/** ⭐⭐ A BOX's TEXT and a TABLE cell, MEASURED ON TRADINGVIEW (queue row Q-LB3, 2026-11-17): probe
 *  `tools/visual_conformance/probes/vw-lb3-box-table-sizes.pine` on NYSE:RDDT 1D, TradingView's own
 *  `fillText` traced read-only: tiny 8, small 10, normal 14, large 20, huge 36 px, the same for a box and a
 *  cell, and the very numbers the Pine reference equates the words with (`POINT_SIZE_ANCHORS.boxTable`).
 *  ⚰️ They were the engine's own 8 / 10 / 12 / 16 / 22. `auto` is not measured and keeps 12.
 *  ⛔ A LABEL's font is its own (`LABEL_GEOMETRY`, Q-LB2), not this table. */
export const TEXT_SIZE_PX = Object.freeze({
  tiny: 8, small: 10, normal: 14, large: 20, huge: 36, auto: 12,
})

/** ⭐⭐ ENGINE 52 — a drawing's text size: a `size.*` word, or a v6 int in points that the
 *  reference equates with a word (`objectPointSizes.js`), drawn exactly as that word. Both lanes
 *  withhold any other int by name, so none reaches here; were one to, it is the word table's
 *  `normal` only because nothing else is witnessed (and a rail pins that both lanes withhold). */
export function textSizePx(size, kind = 'label', table = TEXT_SIZE_PX) {
  if (typeof size === 'number') {
    const w = pointSizeWord(size, kind)
    if (w) return table[w]
    // ⭐⭐ (2027-01-01, a label asked at 40 and a cell at 16 were both drawn as `normal`) between the words, and past them, a
    // number is that many pixels (a label's glyph: its own table's share of them)
    if (!(size > 0)) return table.normal
    return table === TEXT_SIZE_PX ? size : (size * table.huge) / POINT_SIZE_ANCHORS.label.huge
  }
  return table[size] || table.normal
}
export { POINT_SIZE_ANCHORS }
/** ⭐ P2 — a label's or a box's `text_formatting` → the canvas font's style/weight
 *  prefix (two independent axes, as `objectTableDom.js` reads a cell's). */
export const fontStyleOf = (fmt) => {
  const f = typeof fmt === 'string' ? fmt : ''
  return `${f.includes('italic') ? 'italic ' : ''}${f.includes('bold') ? 'bold ' : ''}`
}

/** A pasted Deepvue indicator's dashes; a Pine script's are TradingView's (`tvDashes.js`). */
const DASH = Object.freeze({
  solid: [], dashed: [6, 4], dotted: [2, 3], arrow_left: [], arrow_right: [], arrow_both: [],
})

// ─── ⭐⭐ UIE PHASE 2 (M5) — WHAT A LABEL'S STYLE IS, NOT ONLY WHERE IT SITS ───────
//
// Every label used to be the same filled rectangle, offset by its style. Pine's styles
// are two different things: the `label_*` ones are a BODY with a POINTER at the anchor,
// and the shape ones (`circle`, `triangleup`, `xcross`, …) are a GLYPH at the anchor with
// the text beside it; `none` is text alone, `text_outline` outlined text.
const SHAPE_STYLES = new Set(['circle', 'square', 'diamond', 'triangleup', 'triangledown', 'arrowup',
  'arrowdown', 'xcross', 'cross', 'flag'])
const POINTER_STYLES = new Set(['label_down', 'label_up', 'label_left', 'label_right', 'label_lower_left',
  'label_lower_right', 'label_upper_left', 'label_upper_right'])
/** A shape glyph's side in pixels, by Pine's size word: ONLY for the glyphs no capture measured
 *  (`arrowup`, `arrowdown`, `xcross`, `cross`), which keep the size and place they had. */
const SHAPE_PX = Object.freeze({ tiny: 6, small: 9, normal: 13, large: 19, huge: 27, auto: 13 })

/**
 * ⭐⭐ A LABEL'S GEOMETRY, MEASURED ON TRADINGVIEW (queue rows Q-LB1 / Q-LB2, 2026-11-17).
 *
 * Probe `tools/visual_conformance/probes/vw-lb2-label-geometry.pine` on NYSE:RDDT 1D, one capture
 * per size word, with TradingView's own canvas calls traced read-only. The numbers, and only the
 * numbers, are in `__tests__/__fixtures__/labelGeometry.tradingview.json`; the rails hold the
 * painter to them. Pixel offsets are from the label's anchor, and screen y grows downward.
 *
 * ⚰️ Until then the geometry was this engine's own (a 12 / 16 px font, a body `px + 6` tall and
 * `text + 8` wide, a 6 px pointer, a 13 px glyph with its text beside it). TradingView draws
 * `size.large` at 18 px, a one-line body twice the font tall, a 30 px circle at `size.normal`,
 * `style_none` text ABOVE its anchor, and a glyph's text ABOVE the glyph whichever way it points.
 *
 *   px          the font
 *   pitch       one line to the next
 *   bodyH       a one-line body's height (each further line adds a pitch)
 *   padW        a body's width beyond its widest line; minW, the narrowest body (a short text's)
 *   pointerV    an up / down pointer's length; pointerH, a left / right one's
 *   noneTop     `style_none`: the LAST line's top (the block ends at the anchor)
 *   centredTop  a CENTRED one-line text's top from the centre: `style_text_outline`'s from its anchor,
 *               a body's from the body's middle (a block of lines is centred there by its pitch)
 *   glyphTop    a glyph style: the LAST line's top, above the glyph (the block grows upward)
 * `auto` reads `normal`. Text is placed by its TOP (`textBaseline = 'top'`), as TradingView's is.
 */
export const LABEL_GEOMETRY = Object.freeze({
  tiny: Object.freeze({ px: 7.2, pitch: 8.2, bodyH: 14, padW: 10.97, pointerV: 5, pointerH: 4, minW: 18, noneTop: -7, centredTop: -3, glyphTop: -22 }),
  small: Object.freeze({ px: 9.6, pitch: 11.6, bodyH: 18, padW: 12.63, pointerV: 7, pointerH: 5, minW: 22, noneTop: -10, centredTop: -4, glyphTop: -29 }),
  normal: Object.freeze({ px: 12, pitch: 14, bodyH: 24, padW: 17.29, pointerV: 8, pointerH: 6, minW: 29, noneTop: -12, centredTop: -5, glyphTop: -37 }),
  large: Object.freeze({ px: 18, pitch: 21, bodyH: 37, padW: 24.43, pointerV: 12, pointerH: 9, minW: 42, noneTop: -18, centredTop: -7, glyphTop: -55 }),
  huge: Object.freeze({ px: 24, pitch: 28, bodyH: 50, padW: 32.57, pointerV: 16, pointerH: 12, minW: 56, noneTop: -24, centredTop: -10, glyphTop: -74 }),
})
/** ⭐⭐ (2026-12-22, read off Deepvue's own charts) A PORTED DEEPVUE LABEL'S SIZE IS PIXELS, AND ITS BODY IS DEEPVUE'S at every size
 *  (⚰️ 8, 9, 11 and 14 were drawn at 12 px, and 12 in TradingView's body, 24 px tall). Measured: "658.52" at 9 (script 23)
 *  and at 11 (768) in the ratio of the two; a body its size + 8 tall (10, 11, 12: 73, 768, 76) and its text + 12 wide; a
 *  pointer 7 long and 5 either side of its point (73, 768). INFERRED, no picture shows them: 8 and every size above 14, and
 *  at every size the pitch of a second line and the text's top, on the line through the words' own (`LABEL_GEOMETRY`). */
const AT_POINTS = Object.entries(POINT_SIZE_ANCHORS.label).map(([w, pt]) => [pt, LABEL_GEOMETRY[w]])
const portedSizes = new Map()
export function portedGeometry(size) {
  const px = typeof size === 'number' ? size : POINT_SIZE_ANCHORS.label[size] || POINT_SIZE_ANCHORS.label.normal
  if (!portedSizes.has(px)) {
    const i = Math.max(1, Math.min(AT_POINTS.length - 1, AT_POINTS.filter(([pt]) => pt < px).length))
    const [[p0, a], [p1, b]] = [AT_POINTS[i - 1], AT_POINTS[i]]
    const on = (k) => a[k] + ((b[k] - a[k]) * (px - p0)) / (p1 - p0)
    portedSizes.set(px, Object.freeze({ px, pitch: on('pitch'), bodyH: px + 8, padW: 12, minW: 0, pointerV: 7, pointerH: 7, pointerW: 5,
      noneTop: on('noneTop'), centredTop: on('centredTop'), glyphTop: on('glyphTop') }))
  }
  return portedSizes.get(px)
}
/** ⭐⭐ (2027-01-01) A LABEL SIZED BY A NUMBER THAT IS NO WORD'S: that many pixels, every other length on the line through the
 *  words' own. ⚰️ 8, 14, 16, 20 and 40 were all drawn at 12. */
const numbered = new Map()
export function labelGeometry(size) {
  if (typeof size !== 'number' || !(size > 0) || pointSizeWord(size, 'label')) return LABEL_GEOMETRY[labelSizeWord(size)]
  if (!numbered.has(size)) {
    const i = Math.max(1, Math.min(AT_POINTS.length - 1, AT_POINTS.filter(([pt]) => pt < size).length))
    const [[p0, a], [p1, b]] = [AT_POINTS[i - 1], AT_POINTS[i]]
    const on = (k) => a[k] + ((b[k] - a[k]) * (size - p0)) / (p1 - p0)
    numbered.set(size, Object.freeze({ ...Object.fromEntries(Object.keys(a).map((k) => [k, on(k)])), px: size }))
  }
  return numbered.get(size)
}
/** The geometry one label of a state is drawn with, its font included (`px`). */
const geometryOf = (state, lb) => (state.ported ? portedGeometry(lb.size) : labelGeometry(lb.size))
/** The measured glyphs' boxes, `[width, height, top]` (top from the anchor), by size word. */
export const GLYPH_BOX = Object.freeze({
  circle: Object.freeze({ tiny: [18, 18, -8.87], small: [24, 24, -11.87], normal: [30, 30, -14.87], large: [45, 45, -22.37], huge: [60, 60, -29.87] }),
  square: Object.freeze({ tiny: [16, 16, -7.5], small: [20, 20, -9.5], normal: [26, 26, -12.5], large: [38, 38, -18.5], huge: [50, 50, -24.5] }),
  diamond: Object.freeze({ tiny: [16, 16, -7.87], small: [20, 20, -9.87], normal: [26, 26, -12.87], large: [38, 38, -18.87], huge: [50, 50, -24.87] }),
  triangleup: Object.freeze({ tiny: [19, 15.5, -10], small: [25, 20.5, -14], normal: [31, 25.5, -16], large: [45, 38.5, -26], huge: [61, 50.5, -34] }),
  triangledown: Object.freeze({ tiny: [19, 14.5, -4.5], small: [25, 19.5, -6.5], normal: [31, 24.5, -7.5], large: [45, 37.5, -12.5], huge: [61, 49.5, -16.5] }),
  flag: Object.freeze({ tiny: [18, 15, -7.37], small: [24, 20, -9.87], normal: [30, 25, -12.37], large: [45, 37.5, -18.62], huge: [60, 50, -24.87] }),
})
/** A label's size word (`auto`, an unknown word and an unmapped point size read `normal`). */
export function labelSizeWord(size) {
  const w = typeof size === 'number' ? pointSizeWord(size, 'label') : size
  return Object.prototype.hasOwnProperty.call(LABEL_GEOMETRY, w) ? w : 'normal'
}
/**
 * ⭐⭐ A LABEL'S TEXT IS ONE LINE PER `\n` (2026-11-17), as Pine draws it and as a box's text is here.
 * ⚰️ It was ONE `fillText`, and a canvas ignores `\n`, so RS Rating's rating (`'\n\n       ' + rating`,
 * written to sit two lines below "RS Rating") was drawn ON the "RS Rating" line. An EMPTY line keeps
 * its height (a pitch) and paints nothing.
 */
const labelLines = (text) => String(text).split('\n')

/** ⭐ A MEASURED glyph (`GLYPH_BOX`), drawn to fill its measured box: `x` the anchor's x, `[w, h, top]`
 *  the box (top from the anchor's y). A triangle's apex is the box's far edge; a flag is a pennant on
 *  a pole down its left side. */
export function drawGlyphBox(ctx, style, x, y, [w, h, top], c) {
  const x0 = x - w / 2
  const y0 = y + top
  ctx.fillStyle = c
  ctx.strokeStyle = c
  ctx.beginPath()
  switch (style) {
    case 'circle':
      if (typeof ctx.arc === 'function') ctx.arc(x, y0 + h / 2, w / 2, 0, Math.PI * 2)
      ctx.fill()
      return
    case 'square':
      ctx.fillRect(x0, y0, w, h)
      return
    case 'diamond':
      ctx.moveTo(x, y0); ctx.lineTo(x0 + w, y0 + h / 2); ctx.lineTo(x, y0 + h); ctx.lineTo(x0, y0 + h / 2)
      ctx.closePath(); ctx.fill()
      return
    case 'triangleup':
      ctx.moveTo(x, y0); ctx.lineTo(x0 + w, y0 + h); ctx.lineTo(x0, y0 + h)
      ctx.closePath(); ctx.fill()
      return
    case 'triangledown':
      ctx.moveTo(x, y0 + h); ctx.lineTo(x0 + w, y0); ctx.lineTo(x0, y0)
      ctx.closePath(); ctx.fill()
      return
    case 'flag':
      ctx.lineWidth = 1
      ctx.moveTo(x0, y0 + h); ctx.lineTo(x0, y0)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(x0, y0); ctx.lineTo(x0 + w, y0 + h / 2); ctx.lineTo(x0, y0 + h)
      ctx.closePath(); ctx.fill()
      return
    default:
  }
}

/** One glyph centred at (cx, cy), filled (and stroked, for the line glyphs) in `c`.
 *  ⭐ Exported (visual step 3c): the marker glyph primitive (`markerPrimitive.paintGlyphMarkers`) draws the
 *  shapes lightweight-charts' own markers cannot (diamond, triangles, crosses, flag, labels) with these glyphs. */
/** ⭐⭐ (2027-01-01) A FIGURE (`bar.shape`): `w` by `h` pixels about its point, turned by `angle` degrees, filled, outlined or both. */
export function drawFigure(ctx, fig, x, y) {
  const a = fig.w / 2, b = fig.h / 2
  ctx.save()
  ctx.translate(x, y)
  if (fig.angle) ctx.rotate((fig.angle * Math.PI) / 180)
  ctx.beginPath()
  const path = (pts) => { pts.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py))); ctx.closePath() }
  if (fig.kind === 'square') path([[-a, -b], [a, -b], [a, b], [-a, b]])
  else if (fig.kind === 'diamond') path([[0, -b], [a, 0], [0, b], [-a, 0]])
  else if (fig.kind === 'triangleUp') path([[0, -b], [a, b], [-a, b]])
  else if (fig.kind === 'triangleDown') path([[0, b], [a, -b], [-a, -b]])
  else if (fig.kind === 'star') {
    path(Array.from({ length: 10 }, (_, i) => {
      const r = i % 2 ? 0.4 : 1, t = (-90 + i * 36) * (Math.PI / 180)
      return [a * r * Math.cos(t), b * r * Math.sin(t)]
    }))
  } else if (fig.kind === 'heart') {
    ctx.moveTo(0, b)
    ctx.bezierCurveTo(-a * 2.1, -b * 0.25, -a * 0.9, -b * 1.75, 0, -b * 0.45)
    ctx.bezierCurveTo(a * 0.9, -b * 1.75, a * 2.1, -b * 0.25, 0, b)
    ctx.closePath()
  } else ctx.ellipse(0, 0, a, b, 0, 0, Math.PI * 2)
  if (fig.color) { ctx.fillStyle = fig.color; ctx.fill() }
  if (fig.border) { ctx.strokeStyle = fig.border; ctx.lineWidth = fig.bw || 1; ctx.stroke() }
  ctx.restore()
}

export function drawShape(ctx, style, cx, cy, s, c) {
  const h = s / 2
  ctx.fillStyle = c
  ctx.strokeStyle = c
  ctx.beginPath()
  switch (style) {
    case 'circle':
      if (typeof ctx.arc === 'function') ctx.arc(cx, cy, h, 0, Math.PI * 2)
      ctx.fill()
      return
    case 'square':
      ctx.fillRect(cx - h, cy - h, s, s)
      return
    case 'diamond':
      ctx.moveTo(cx, cy - h); ctx.lineTo(cx + h, cy); ctx.lineTo(cx, cy + h); ctx.lineTo(cx - h, cy)
      ctx.closePath(); ctx.fill()
      return
    case 'triangleup':
      ctx.moveTo(cx, cy - h); ctx.lineTo(cx + h, cy + h); ctx.lineTo(cx - h, cy + h)
      ctx.closePath(); ctx.fill()
      return
    case 'triangledown':
      ctx.moveTo(cx, cy + h); ctx.lineTo(cx + h, cy - h); ctx.lineTo(cx - h, cy - h)
      ctx.closePath(); ctx.fill()
      return
    case 'arrowup':
    case 'arrowdown': {
      const d = style === 'arrowup' ? -1 : 1        // the tip's direction on screen
      ctx.moveTo(cx, cy + d * h)                     // tip
      ctx.lineTo(cx + h * 0.8, cy)
      ctx.lineTo(cx + h * 0.3, cy)
      ctx.lineTo(cx + h * 0.3, cy - d * h)
      ctx.lineTo(cx - h * 0.3, cy - d * h)
      ctx.lineTo(cx - h * 0.3, cy)
      ctx.lineTo(cx - h * 0.8, cy)
      ctx.closePath(); ctx.fill()
      return
    }
    case 'xcross':
      ctx.lineWidth = Math.max(1, s / 6)
      ctx.moveTo(cx - h, cy - h); ctx.lineTo(cx + h, cy + h)
      ctx.moveTo(cx + h, cy - h); ctx.lineTo(cx - h, cy + h)
      ctx.stroke()
      return
    case 'cross':
      ctx.lineWidth = Math.max(1, s / 6)
      ctx.moveTo(cx - h, cy); ctx.lineTo(cx + h, cy)
      ctx.moveTo(cx, cy - h); ctx.lineTo(cx, cy + h)
      ctx.stroke()
      return
    case 'flag':
      ctx.lineWidth = 1
      ctx.moveTo(cx - h, cy + h); ctx.lineTo(cx - h, cy - h)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(cx - h, cy - h); ctx.lineTo(cx + h, cy - h * 0.5); ctx.lineTo(cx - h, cy)
      ctx.closePath(); ctx.fill()
      return
    case 'labelup':
    case 'labeldown': {
      // a body with a pointer: `labelup` points up at its bar (it sits below), `labeldown` points down
      const d = style === 'labelup' ? -1 : 1
      const bw = s * 1.2
      const bh = s * 0.75
      const top = d < 0 ? cy - h + s * 0.25 : cy - h
      ctx.fillRect(cx - bw / 2, top, bw, bh)
      ctx.beginPath()
      const base = d < 0 ? top : top + bh
      ctx.moveTo(cx - s * 0.2, base); ctx.lineTo(cx, base + d * s * 0.25); ctx.lineTo(cx + s * 0.2, base)
      ctx.closePath(); ctx.fill()
      return
    }
    default:
  }
}

/** A filled arrowhead with its tip at (x, y), pointing away from (fx, fy). */
function drawArrowhead(ctx, fx, fy, x, y, size, c) {
  const len = Math.hypot(x - fx, y - fy)
  if (!(len > 0)) return
  const ux = (x - fx) / len
  const uy = (y - fy) / len
  ctx.save()
  ctx.setLineDash([])
  ctx.fillStyle = c
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.lineTo(x - ux * size - uy * size * 0.5, y - uy * size + ux * size * 0.5)
  ctx.lineTo(x - ux * size + uy * size * 0.5, y - uy * size - ux * size * 0.5)
  ctx.closePath()
  ctx.fill()
  ctx.restore()
}

const labelFont = (lb, g) => `${fontStyleOf(lb.text_formatting)}${g.px}px -apple-system, Segoe UI, sans-serif`

/** ⚡ (2026-12-22) A label's words as they are written: its font, its lines, and how wide the widest is. Held for the label and the
 *  canvas: a pan writes the same words every frame, and splitting, naming the font and measuring is most of what placing one costs.
 *  ⛔ For a font of the system only (`labelFont`): one still loading would change its widths. */
const WORDS = new WeakMap()
function wordsOf(ctx, lb, g) {
  const held = WORDS.get(lb)
  if (held && held.ctx === ctx && held.text === lb.text && held.px === g.px && held.fmt === lb.text_formatting) return held
  const font = labelFont(lb, g)
  const lines = lb.text ? labelLines(lb.text) : []
  ctx.save()
  ctx.font = font
  const wide = lines.length ? Math.max(...lines.map((t) => (t ? ctx.measureText(t).width : 0))) : 0
  ctx.restore()
  const words = { ctx, text: lb.text, px: g.px, fmt: lb.text_formatting, font, lines, wide }
  WORDS.set(lb, words)
  return words
}

/** `ask`, its answers kept: for one paint, in which the chart does not move. */
const askedOnce = (ask) => {
  const held = new Map()
  return (v) => {
    let at = held.get(v)
    if (at === undefined) held.set(v, at = ask(v))
    return at
  }
}

/** A bodied label's box: `padW` wider than its widest line and never narrower than `minW`, `bodyH` tall plus a pitch per
 *  further line, off its anchor by its pointer. */
function labelBody(ctx, lb, x, y, lines, g, anchor, textW = lines.length ? Math.max(...lines.map((t) => (t ? ctx.measureText(t).width : 0))) : 0) {
  const n = lines.length
  const w = Math.max(textW + g.padW, g.minW)
  const h = g.bodyH + (n > 1 ? (n - 1) * g.pitch : 0)
  const pointed = POINTER_STYLES.has(lb.style)
  const pv = pointed ? g.pointerV : 0
  const ph = pointed ? g.pointerH : 0
  return { w, h, pointed, pv, ph, bx: x - (w / 2) + anchor.dx * (w / 2 + ph), by: y - (h / 2) + anchor.dy * (h / 2 + pv) }
}

/** ⭐⭐ (2026-12-22, Deepvue 76 "Previous Period Highs and Lows": six level names at the newest bar, 'label_upper_right', came
 *  out as a column that no longer read as their prices, "D 1 High" at 515 drawn near 390) THE BARS WHOSE POINTER LABELS ARE
 *  LEVELS' NAMES. `spreadLabels` walks a label off its bar's candle and past the labels placed before it, one way, as far as
 *  `MOST_PX`: right for a label that points at its bar (its price the candle's high or low), wrong for a level's name, which
 *  was walked off a candle it never pointed at and down past the other names. A level's name is the stagger's
 *  (`labelStaggers`): on its price, in price order, moved only off a label it truly lies on.
 *  ⛔ BY THE BAR, not by the label: today's high is a level too, and its price IS the newest bar's high. A bar holds levels'
 *  names, every pointer label on it, when one of them stands at a price that is none of its bar's four and either
 *  - its body would hang back over the candle (a point above the high, the body below it: no label of a bar is written so), or
 *  - another on the same side of the bar stands at another price (a column of names).
 *  A bar past the newest has no candle to point at: names too. ⛔ Every other label stays its bar's, kept off the candles: a
 *  signal written a little outside its bar ('bar.low * 0.98', the body below), at its close, or two of them at one high.
 *  A label in a pane with no candles, and one placed by `yloc.abovebar` / `belowbar` (it carries no price:
 *  `objectRenderState.js`), names no level. */
function levelBars(state) {
  const out = new Set()
  const bars = state.labelBars || []
  if (!bars.length) return out
  const sides = new Map()
  for (const lb of state.labels || []) {
    if (!Number.isInteger(lb.bx) || out.has(lb.bx) || !isPointerName(lb) || bareText(lb) || !Number.isFinite(lb.y)) continue
    if (lb.bx > bars.length - 1) { out.add(lb.bx); continue }
    const own = bars[lb.bx]
    if (!own) continue
    // by its PRICE, never by pixels: a level a cent off the newest bar's high lies on it at most zooms
    const same = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b))
    const itsOwn = ![own.o, own.h, own.l, own.c].some((v) => Number.isFinite(v) && same(lb.y, v))
    const up = LABEL_ANCHOR[lb.style].dy < 0
    if (itsOwn && (up ? lb.y < own.l : lb.y > own.h)) { out.add(lb.bx); continue }
    const key = `${lb.bx}|${up}`
    const was = sides.get(key)
    if (!was) { sides.set(key, { y: lb.y, itsOwn, column: false }); continue }
    was.itsOwn = was.itsOwn || itsOwn
    was.column = was.column || !same(lb.y, was.y)
    if (was.itsOwn && was.column) out.add(lb.bx)
  }
  return out
}
/** ⭐⭐ (2026-12-22, Deepvue 768: "658.52" hung off its high beside the 520 price) A PASTED DEEPVUE INDICATOR'S LABELS DO NOT
 *  AVOID CANDLES (`state.ported`, set by the binder off the program's own mark). Each stays at its point, on the side
 *  its author chose, and moves only off another label, by as little as it takes (and in from the plot's left edge, as every
 *  label does): every one is the stagger's
 *  (`labelStaggers`), as a level's name is, and none is the spread's (`labelLifts`), which walks a body past the candles
 *  and may put it on its bar's other side. ⭐ (2026-12-22, Deepvue 23 and 754) One with no body to be seen (`bareText`) is
 *  neither's: it is text its author placed, and Deepvue draws it exactly there, whatever it lies on (`bareShifts`).
 *  ⭐ (2026-12-22, ruling on N066) Nor is one of the chart's own script's: a label belongs to its bar (`bareFits`), but for
 *  levels' names (`nameBars`). */
const EVERY_BAR = Object.freeze({ has: () => true })
const bareText = (lb) => lb.style === 'none' || isClearColour(lb.color)
/** ⭐ (2026-12-22, read off Deepvue's own charts: 140's "S1" on its line, 591's crosses 12 px over a high and under a low) A
 *  PORTED LABEL OF STYLE `none`, one line of text, IS CENTRED ON ITS POINT, as a `text_outline` is; every other `none` label ends
 *  at it, as TradingView's does (`noneTop`). ⛔ Two lines or more: no Deepvue picture shows one, so it stands as it did. */
const endsAtPoint = (state, lb, lines) => lb.style === 'none' && !(state.ported && lines === 1)
const isPointerName = (lb) => !!(lb.text && lb.color && LABEL_ANCHOR[lb.style] && LABEL_ANCHOR[lb.style].dy !== 0 && !SHAPE_STYLES.has(lb.style))

/** ⛔ (2026-12-22, N076: "PDH 515.64" on "PWH 515.64", past the newest bar) THE RULE IS FOR TEXT THAT BELONGS TO A CANDLE. A level's
 *  name, beside the newest bar or past it, belongs to a price line, and names piled on each other are worse than one moved: two or
 *  more there are kept apart as names with a body are (`labelStaggers`). The bars that hold them. ⛔ No older bar's: texts written
 *  on every bar stay on it. ⛔ Never a ported script's (`bareShifts`). */
function nameBars(state) {
  const seen = new Map()
  const of = state.labelSpacing && !state.ported ? (state.labels || []).filter((lb) => lb.text && bareText(lb) && !SHAPE_STYLES.has(lb.style)
    && Number.isInteger(lb.bx) && (LABEL_ANCHOR[lb.style] || LABEL_ANCHOR.label_center).dy === 0) : []
  const bars = state.labelBars || []
  const from = bars.length ? bars.length - 1 : of.reduce((m, lb) => Math.max(m, lb.bx), 0)
  for (const lb of of) if (lb.bx >= from) seen.set(lb.bx, (seen.get(lb.bx) || 0) + 1)
  return new Set([...seen].filter(([, n]) => n > 1).map(([bx]) => bx))
}

/** The first line's top of a text with no body to be seen, from its point: over it, or centred in the body nobody sees. */
const bareTop = (state, lb, g, rows) => {
  const { dy } = LABEL_ANCHOR[lb.style] || LABEL_ANCHOR.label_center
  return (lb.offset_y || 0) + (endsAtPoint(state, lb, rows + 1) ? g.noneTop - rows * g.pitch
    : dy * ((g.bodyH + rows * g.pitch) / 2 + (POINTER_STYLES.has(lb.style) ? g.pointerV : 0)) + g.centredTop - (rows / 2) * g.pitch)
}
/** ⭐⭐ (2026-12-22, N066) The geometry each such text of the chart's own script is written with, where its neighbours leave it less
 *  room than its size needs (`fitSideways`). A Map, or null. ⛔ One with no other near it is not measured. */
function bareFits(ctx, state, { xy }) {
  const near = []
  for (const lb of state.labels || []) {
    if (!lb.text || !bareText(lb) || SHAPE_STYLES.has(lb.style)) continue
    const p = xy(lb.x, lb.y, lb.bx)
    if (!p || p.y === null) continue
    const g = geometryOf(state, lb)
    const lines = labelLines(lb.text)
    const { dx } = LABEL_ANCHOR[lb.style] || LABEL_ANCHOR.label_center
    const y0 = p.y + bareTop(state, lb, g, lines.length - 1)
    // a body at its point's side holds its text that far off: the pointer and half the body's own margin
    const off = lb.style === 'none' || dx === 0 ? 0 : g.pointerH + g.padW / 2
    const side = lb.style === 'none' ? (lb.textalign === 'left' ? 1 : lb.textalign === 'right' ? -1 : 0) : dx
    near.push({ lb, g, lines, bar: lb.x, x: p.x + (lb.offset_x || 0) + side * off, side, y0, y1: y0 + (lines.length - 1) * g.pitch + g.px,
      most: Math.max(...lines.map((t) => t.length)) * g.px })
  }
  near.sort((a, b) => a.x - b.x)
  const widest = Math.max(0, ...near.map((t) => t.most))
  const meet = near.some((p, a) => {
    for (let b = a + 1; b < near.length && near[b].x - p.x < p.most + widest; b += 1) {
      if (p.bar !== near[b].bar && p.y0 < near[b].y1 && near[b].y0 < p.y1) return true
    }
    return false
  })
  if (!meet || typeof ctx.measureText !== 'function') return null
  for (const t of near) {
    const w = wordsOf(ctx, t.lb, t.g).wide
    t.l = t.side > 0 ? 0 : t.side < 0 ? w : w / 2
    t.r = w - t.l
  }
  const out = new Map()
  fitSideways(near.map((t) => ({ ...t, px: t.g.px }))).forEach((px, i) => {
    const { lb, g } = near[i]
    const f = px / g.px
    if (f < 1) out.set(lb, { ...g, px, pitch: g.pitch * f, noneTop: g.noneTop * f, centredTop: g.centredTop * f })
  })
  return out.size ? out : null
}

/** The distance each label's body moves (`spreadLabels`), for the labels with a body above or below their bar. */
function labelLifts(ctx, state, { xy, priceToY, top, height, dx, levels }) {
  const of = []
  // (only a script that nudges a label has any to group: no other makes a key for each)
  const points = (state.labels || []).some((lb) => lb.offset_y) ? new Map() : null
  for (const lb of state.labels || []) {
    const anchor = LABEL_ANCHOR[lb.style]
    if (!lb.color || bareText(lb) || !anchor || anchor.dy === 0 || SHAPE_STYLES.has(lb.style)) continue
    const p0 = xy(lb.x, lb.y, lb.bx)
    if (!p0 || p0.y === null || (levels.has(lb.bx) && isPointerName(lb))) continue
    // ⭐ (2026-12-22, N023) where the painter draws it: its point, and the script's own nudge from there
    const nudge = lb.offset_y || 0
    const p = { x: p0.x + (lb.offset_x || 0), y: p0.y + nudge }
    const g = geometryOf(state, lb)
    const { lines, wide } = wordsOf(ctx, lb, g)
    const r = labelBody(ctx, lb, p.x, p.y, lines, g, anchor, wide)
    // the bar's far side, where the label stands at the bar's near one (a label at a price of its own has no other side)
    const own = Number.isInteger(lb.bx) ? (state.labelBars || [])[lb.bx] : null
    const [near, far] = own ? (anchor.dy < 0 ? [own.h, own.l] : [own.l, own.h]).map(priceToY) : []
    const farY = Number.isFinite(near) && Number.isFinite(far) && Math.abs(near - p0.y) <= 3 ? far - nudge : null
    const o = farY === null ? null : labelBody(ctx, lb, p.x, farY, lines, g, { ...anchor, dy: -anchor.dy }, wide)
    const b = { lb, all: [lb], farYs: [farY], nudged: nudge !== 0, at: p0.y, x: p0.x, x0: r.bx, x1: r.bx + r.w, y0: r.by, y1: r.by + r.h, dir: anchor.dy, other: o ? { y0: o.by, y1: o.by + o.h } : null }
    // ⭐⭐ (2026-12-22, N023: "+22.37%", 24 px over its swing's price by the script's own offsetY, was drawn on top of it) LABELS ONE
    // POINT HOLDS, that the script itself set apart, move as one: its gap is kept. Ones that would lie on each other do not.
    if (points === null) { of.push(b); continue }
    const key = `${lb.x}|${lb.y}|${anchor.dy}`
    const at = points.get(key)
    const own1 = at !== undefined ? of[at] : null
    if (own1 && (own1.nudged || b.nudged) && (b.y1 <= own1.y0 || b.y0 >= own1.y1) && !own1.other === !b.other) {
      of[at] = null
      of.push({ ...b, all: [...own1.all, lb], farYs: [...own1.farYs, farY], nudged: true, x0: Math.min(own1.x0, b.x0), x1: Math.max(own1.x1, b.x1),
        y0: Math.min(own1.y0, b.y0), y1: Math.max(own1.y1, b.y1),
        other: b.other && { y0: Math.min(own1.other.y0, b.other.y0), y1: Math.max(own1.other.y1, b.other.y1) } })
    } else of.push(b)
    points.set(key, of.length - 1)
  }
  const bars = state.labelBars || []
  const step = dx && dx.dx > 0 ? dx.dx : 0
  const spans = new Map()                     // (each candle's top and bottom once a paint: every label near it asks)
  const span = (i) => {
    let s = spans.get(i)
    if (s === undefined) spans.set(i, s = [priceToY(bars[i].h), priceToY(bars[i].l)])
    return s
  }
  const blocks = (b) => {
    const at = b.lb.bx
    if (!step || !Number.isInteger(at)) return []
    const reach = Math.min(40, Math.ceil((b.x1 - b.x0) / 2 / step) + 1)
    const out = []
    for (let i = Math.max(0, at - reach); i <= Math.min(bars.length - 1, at + reach); i += 1) {
      const [top, bottom] = span(i)
      const x = b.x + (i - at) * step
      if (Number.isFinite(top) && Number.isFinite(bottom)) out.push({ x0: x - step * 0.4, x1: x + step * 0.4, y0: top, y1: bottom })
    }
    return out
  }
  const kept = of.filter(Boolean)
  const moves = spreadLabels(kept, { top, height, blocks })
  return new Map(kept.flatMap((b, i) => b.all.map((lb, k) => [lb, { ...moves[i], y: b.farYs[k] }])))
}

/** ⭐⭐ (2026-12-21) How far each label AT A PRICE OF ITS OWN moves so that it lies on no other (`objectLabelStagger.js`): the
 *  ones `labelLifts` does not place, with a body beside or on their point (`label_left`, `label_right`, `label_center`)
 *  or with no body (`none`, `text_outline`), and (2026-12-22) one with a body above or below its point on a bar whose labels
 *  are levels' names (`levelBars`). A Map of the labels that move only; null when none does. */
const STAGGER_REACH_PX = 400
function labelStaggers(ctx, state, { xy, priceToY, top, height, width, levels, names }) {
  const all = state.labels || []
  const near = []
  // (the newest `STAGGER_CAP` in view: a script's thousands of labels do not hold up a paint)
  for (let i = all.length - 1; i >= 0 && near.length < STAGGER_CAP; i -= 1) {
    const lb = all[i]
    const anchor = LABEL_ANCHOR[lb.style] || LABEL_ANCHOR.label_center
    if (bareText(lb) && !names.has(lb.bx)) continue
    // (2026-12-22) a body above or below its point is `labelLifts`'s unless its bar's labels are levels' names (`levelBars`)
    if (SHAPE_STYLES.has(lb.style) || !lb.text || (anchor.dy !== 0 && !(levels.has(lb.bx) && isPointerName(lb)))) continue
    const p0 = xy(lb.x, lb.y, lb.bx)
    if (!p0 || p0.y === null || !(p0.x >= -STAGGER_REACH_PX && p0.x <= width + STAGGER_REACH_PX)) continue
    const g = geometryOf(state, lb)
    const lines = labelLines(lb.text)
    near.push({ lb, at: i, anchor, g, lines, x: p0.x + (lb.offset_x || 0), y: p0.y + (lb.offset_y || 0), tall: g.bodyH + lines.length * g.pitch })
  }
  // ⛔ a label with no other near it is not measured: the painter makes the calls it made (`objectLabelSpread.test.js`)
  near.sort((a, b) => a.y - b.y)
  const close = new Set()
  for (let a = 0; a < near.length; a += 1) {
    for (let b = a + 1; b < near.length && near[b].y - near[a].y < near[a].tall + near[b].tall; b += 1) {
      if (Math.abs(near[b].x - near[a].x) < STAGGER_REACH_PX) { close.add(near[a]); close.add(near[b]) }
    }
  }
  if (close.size < 2) return null
  const of = []
  for (const c of near) {
    if (!close.has(c)) continue
    const { lb, anchor, g, lines, x, y } = c
    const n = lines.length
    ctx.save()
    ctx.font = `${fontStyleOf(lb.text_formatting)}${geometryOf(state, lb).px}px -apple-system, Segoe UI, sans-serif`
    let box
    if (lb.style === 'none' || lb.style === 'text_outline') {
      const tw = typeof ctx.measureText === 'function' ? Math.max(...lines.map((t) => (t ? ctx.measureText(t).width : 0))) : 0
      const y0 = lb.style === 'none' ? y + g.noneTop - (n - 1) * g.pitch : y + g.centredTop - ((n - 1) / 2) * g.pitch
      const x0 = lb.textalign === 'left' ? x : lb.textalign === 'right' ? x - tw : x - tw / 2
      box = { x0, x1: x0 + tw, y0, y1: y0 + n * g.pitch }
    } else {
      const r = labelBody(ctx, lb, x, y, lines, g, anchor)
      box = { x0: r.bx, x1: r.bx + r.w, y0: r.by, y1: r.by + r.h }
    }
    ctx.restore()
    // away from the candle at its own bar, where it stands over one
    const own = Number.isInteger(lb.bx) ? (state.labelBars || [])[lb.bx] : null
    const [hi, lo] = own ? [priceToY(own.h), priceToY(own.l)] : []
    const over = !state.ported && Number.isFinite(hi) && Number.isFinite(lo) && box.y1 > hi && box.y0 < lo
    of.push({ lb, at: c.at, ...box, away: over ? ((box.y0 + box.y1) / 2 <= (hi + lo) / 2 ? -1 : 1) : 0 })
  }
  of.sort((a, b) => a.at - b.at)                              // oldest first, as drawn
  const moves = staggerLabels(of, { top, bottom: height })
  const out = new Map()
  of.forEach((b, i) => { if (moves[i]) out.set(b.lb, moves[i]) })
  return out.size ? out : null
}

/** ⭐ (2026-12-22, Deepvue 754: "108.9M" over the tallest volume bar ran off the top of its pane) THE ONE MOVE A LABEL WITH
 *  NO VISIBLE BODY MAKES (a ported script's, and the chart's own script's): in from the pane's top or bottom edge where that
 *  would cut its text, by the least it takes. The ones that share a point (one bar, one price) move as one, so their own spacing is the script's. A Map, or null. */
function bareShifts(state, { xy, top, bottom, right, fits, names }) {
  const at = new Map()
  for (const lb of state.labels || []) {
    if (!lb.text || !bareText(lb) || SHAPE_STYLES.has(lb.style) || names.has(lb.bx)) continue
    const p = xy(lb.x, lb.y, lb.bx)
    if (!p || p.y === null || !(p.x >= 0 && p.x <= right)) continue
    const g = (fits && fits.get(lb)) || geometryOf(state, lb)
    const rows = labelLines(lb.text).length - 1
    const y0 = p.y + bareTop(state, lb, g, rows)
    const key = `${lb.x}|${lb.y}`
    if (!at.has(key)) at.set(key, { y0: Infinity, y1: -Infinity, anchorY: p.y, of: [] })
    const all = at.get(key)
    all.y0 = Math.min(all.y0, y0)
    all.y1 = Math.max(all.y1, y0 + rows * g.pitch + g.px)   // the text itself, not its line's pitch
    all.of.push(lb)
  }
  const out = new Map()
  for (const { of, ...box } of at.values()) {
    const by = paneEdgeShift({ ...box, top, bottom })
    if (by) for (const lb of of) out.set(lb, by)
  }
  return out.size ? out : null
}

/** px between a bar's high or low and the label `yloc.abovebar` / `belowbar` stands there: an above / below marker's gap
 *  (`markerPrimitive.js::GLYPH_GAP`, which reads this file and so cannot be read from it). */
export const BAR_GAP = 4
/** px between two labels on one side of one bar. */
const STACK_GAP = 2

/**
 * Paint one render state.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {object} state         `toRenderState(...)` output
 * @param {object} m             the mapping into pixels
 * @param {(t:number)=>number|null} m.timeToX
 * @param {(p:number)=>number|null} m.priceToY
 * @param {number} m.width
 * @param {number} m.height
 * @param {(work:Function)=>*} [m.once]  a caller painted more often than the labels move holds where they stand (`portedUnderlay.js`)
 * @param {number} [m.rightInset]  the price scale's width at the right: the plot ends there
 * @returns {{drawn:object, skipped:object}}
 */
export function paintObjects(ctx, state, m) {
  // ⛔ TradingView's dashes (`drawingDash`, measured) are a Pine script's: any other's are what they were
  const dashOf = state && state.pine === true ? drawingDash : (style) => DASH[style] || []
  // ⛔ the polyline counters appear only when the state HOLDS a polyline: the painter's report is pinned by
  // golden (labelSingleLine / objectNonLabel), and a state with no polyline paints and reports exactly as before.
  const hasPolylines = !!(state && Array.isArray(state.polylines) && state.polylines.length > 0)
  const drawn = { line: 0, label: 0, box: 0, linefill: 0, table: 0, ...(hasPolylines ? { polyline: 0 } : {}) }
  const skipped = { line: 0, label: 0, box: 0, linefill: 0, table: 0, ...(hasPolylines ? { polyline: 0 } : {}) }
  // ⭐⭐ WHERE IT DREW, NOT JUST THAT IT DREW. A count says the loop ran; a
  // bounding box says whether anything landed on the pane. The first live run
  // reported `drawn: 2` beside an empty raster, and the two facts together are
  // what separate "the painter never ran" from "the painter drew off-screen" —
  // which need completely different fixes.
  const bbox = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }
  const seen = (x, y) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    if (x < bbox.x0) bbox.x0 = x
    if (y < bbox.y0) bbox.y0 = y
    if (x > bbox.x1) bbox.x1 = x
    if (y > bbox.y1) bbox.y1 = y
  }
  if (!ctx || !state) return { drawn, skipped, bbox: null }
  const { width, height } = m
  // ⚡ (2026-12-22, 500 labels: 13.5 ms a pan frame in the built app, 7 now) each place is asked of the chart once a paint: every pass over the labels asks again
  const [timeToX, priceToY] = [askedOnce(m.timeToX), askedOnce(m.priceToY)]
  // ⛔⛔ `Number.isFinite`, NOT `!Number.isNaN`. A chart asked to place a time it
  // cannot resolve may answer `null`, `NaN` OR a real number far outside the
  // pane; the first two are caught here and the third is a genuine off-screen
  // object, which is why `bbox` is reported beside the counts. The earlier
  // `isNaN`-only test let `Infinity` through as a coordinate.
  const finite = (v) => typeof v === 'number' && Number.isFinite(v)
  // ⭐⭐ UIE PHASE 3 (M3B) — AN ENDPOINT THE CHART HOLDS NO SLOT FOR. A line from a pivot
  // 300 bars back on a chart that loaded 200 used to be DROPPED whole: `timeToX` has no
  // coordinate for a time before the first loaded bar (or past the last, beyond the
  // chart's own future slots). Such an endpoint is placed by BAR, from the spacing of the
  // two loaded bars at that end (the chart spaces bars uniformly, so this is its own
  // coordinate, not a guess), and the canvas clip below cuts the line at the plot's edge.
  // ⛔ Only an `xloc.bar_index` endpoint OUTSIDE the loaded bars: a loaded bar the chart
  // cannot place, or a `bar_time` instant, stays unplaced and the object is skipped.
  const fr = state.frame
  const spacingAt = new Map()
  const spacing = (ta, tb) => {
    const key = `${ta}|${tb}`
    if (!spacingAt.has(key)) {
      const xa = timeToX(ta)
      const xb = timeToX(tb)
      spacingAt.set(key, finite(xa) && finite(xb) && xb > xa ? { x: xa, dx: xb - xa } : null)
    }
    return spacingAt.get(key)
  }
  const barX = (bi) => {
    if (!fr || !Number.isInteger(bi)) return null
    if (bi < 0) { const sp = spacing(fr.first, fr.second); return sp ? sp.x + bi * sp.dx : null }
    if (bi > fr.n - 1) { const sp = spacing(fr.prev, fr.last); return sp ? sp.x + (bi - (fr.n - 2)) * sp.dx : null }
    return null
  }
  const xy = (t, p, bi) => {
    let x = timeToX(t)
    if (!finite(x)) x = barX(bi)
    const y = p === null || p === undefined ? null : priceToY(p)
    return finite(x) ? { x, y: finite(y) ? y : null } : null
  }
  // ⭐ UIE PHASE 3 (M3B) — EVERYTHING IS CLIPPED TO THE PLOT: a line placed past the
  // loaded bars, or extended, stops at the plot's left edge and at the price scale
  // (`rightInset`), never painted over the axis labels.
  const plotRight = width - (finite(m.rightInset) && m.rightInset > 0 ? m.rightInset : 0)
  // ⭐ (owner ruling 2026-11-24, "room for labels") HOW FAR A LABEL WHOSE ANCHOR IS ON THE PLOT RUNS PAST ITS RIGHT
  // EDGE (the price scale starts there), in px; 0 = every such label fits. Fred RS writes "RS Rating" and its number at
  // the newest bar; TradingView's 10-bar right margin leaves them room and ours did not. The host widens the gap by this
  // much (`labelRoom.js`). A label anchored OFF the plot (the member scrolled it away) is not counted. Read off the
  // labels with a BODY (`label_center` and the pointed styles, Fred's), whose width is already measured: a text-only
  // label adds no canvas call for it (the painter's calls are pinned by golden).
  let labelOverflowRight = 0
  // ⭐ (2026-12-30: "how it traded after its last 5 breakouts" ends each path on its date, 61 bars ahead: the paths got their room and
  // the dates fell off the edge) a label placed ahead of the newest bar is counted wherever its point stands, as a line there is
  const ahead = (bi) => !!fr && Number.isInteger(bi) && bi > fr.n - 1 && bi <= fr.n - 1 + AHEAD_BARS_MAX
  const overflowsAt = (anchorX, rightEdge, bi) => {
    if (!(anchorX >= 0 && (anchorX <= plotRight || ahead(bi))) || !Number.isFinite(rightEdge)) return
    if (rightEdge - plotRight > labelOverflowRight) labelOverflowRight = rightEdge - plotRight
  }
  // ⭐⭐ (2026-12-17, dev asks K020, K024, K027: "the projected channel is cut off by the chart's right margin", "only a few
  // of the 25 projected cloud bars are visible") ... AND ROOM FOR WHAT IS DRAWN AHEAD OF THE NEWEST BAR. A line, box or
  // path placed past the last bar by bar position (a channel carried 20 bars on, a cloud shifted ahead, a profile's
  // flat edge) ended under the price scale. It asks for the same room a label does, through the same report, with the
  // same cap (`labelRoom.js`). ⛔ Not an EXTENDED line or box (it has no end), and not one more than this far ahead.
  const reachesAhead = (x, bi) => {
    if (!ahead(bi) || !finite(x)) return
    if (x - plotRight > labelOverflowRight) labelOverflowRight = x - plotRight
  }
  const clipped = typeof ctx.rect === 'function' && typeof ctx.clip === 'function'
  if (clipped) {
    ctx.save()
    ctx.beginPath()
    // …and to the pane the drawings are in, where the host names it: never over the pane beside it
    if (m.band) ctx.rect(0, m.band.top, plotRight, m.band.height)
    else ctx.rect(0, 0, plotRight, height)
    ctx.clip()
  }
  /** ⭐ (2026-12-12) ARE THE DRAWINGS WHOSE TIME IS IN VIEW IN THE PANE AT ALL? Asked of each box, line and label where the
   *  host names the pane (`m.band`). `drawn` never said: it counted 69 labels standing 43 million pixels off the plot. */
  const inPane = { time: 0, pane: 0 }
  const place = (x0, x1, y0, y1) => {
    if (!m.band) return
    const [l, r, t, b] = [Math.min(x0, x1), Math.max(x0, x1), Math.min(y0, y1), Math.max(y0, y1)]
    const [top, end] = [m.band.top, m.band.top + m.band.height]
    if (r >= 0 && l <= plotRight) { inPane.time += 1; if (b >= top && t <= end) inPane.pane += 1 }
  }
  /** How far right an `extend`ed edge runs — the pane, never a guess. */
  const RIGHT = width
  const LEFT = 0

  const lineById = new Map()

  // ── boxes first: they are backgrounds, and a line drawn under a box is a
  // line the author cannot see. Pine paints in creation order within a family,
  // and families in this order, which is what a member is used to.
  // ⭐⭐ ENGINE 152 (`hist-check-504`, `-513`, `-515`) — …BUT A PINE SCRIPT'S FAMILIES STAND, BOTTOM TO TOP: fills between lines, lines, polylines,
  // boxes, labels. ⚰️ Its lines crossed a box TradingView draws over them.
  const pine = state.pine === true
  /** Where a box's words stand: the part of the box they may use (`from`..`to`), their anchor and their first line. */
  const boxWords = (b, x1, x2, ya, yc) => {
    const px = textSizePx(b.text_size, 'boxTable')
    const lines = String(b.text).split('\n')
    const left = Math.min(x1, x2)
    const right = Math.max(x1, x2)
    const top = Math.min(ya, yc)
    const bottom = Math.max(ya, yc)
    const font = `${fontStyleOf(b.text_formatting)}${px}px -apple-system, Segoe UI, sans-serif`
    const side = b.text_halign === 'left' ? 'left' : b.text_halign === 'right' ? 'right' : 'center'
    // ⭐⭐ (2026-12-22, a support zone from 504 bars back: its middle is off the screen, and the member saw a band with no name)
    // THE CHART'S OWN SCRIPT'S TEXT IS PLACED IN THE PART OF ITS BOX ON SCREEN, by its own alignment. It slides with the edge; its
    // height and size are the box's. Where that part is too narrow for it, it is drawn where the whole box puts it. ⛔ Not a Pine
    // script's, nor a ported one's.
    const widest = () => { ctx.font = font; return Math.max(...lines.map((t) => (t ? ctx.measureText(t).width : 0))) }
    let [from, to] = [left, right]
    if (state.boxTextInView && (left < 0 || right > plotRight) && typeof ctx.measureText === 'function') {
      const [l, r] = [Math.max(left, 0), Math.min(right, plotRight)]
      const wide = r > l ? widest() + (side !== 'center' ? 4 : 0) : Infinity
      if (wide <= r - l) { from = l; to = r }
    }
    const tx = side === 'left' ? from + 4 : side === 'right' ? to - 4 : (from + to) / 2
    const lh = px + 2
    const block = lh * lines.length
    const y0 = b.text_valign === 'top' ? top + 2 + lh / 2
      : b.text_valign === 'bottom' ? bottom - 2 - block + lh / 2
        : (top + bottom) / 2 - block / 2 + lh / 2
    return { px, lines, font, side, from, to, top, bottom, tx, y0, lh, block, widest }
  }

  /** (2027-01-01) Which of the boxes' texts move so that none lies on another (`objectBoxText.js`): a Map, or null. */
  const boxTextMoves = () => {
    if (!state.boxTextInView || typeof ctx.measureText !== 'function') return null
    const of = []
    for (const b of state.boxes || []) {
      if (!b.text) continue
      const a = xy(b.left, b.top, b.bleft)
      const c = xy(b.right, b.bottom, b.bright)
      if (!a || !c || a.y === null || c.y === null) continue
      const w = boxWords(b, b.extend === 'left' || b.extend === 'both' ? LEFT : a.x, b.extend === 'right' || b.extend === 'both' ? RIGHT : c.x, a.y, c.y)
      const most = Math.max(...w.lines.map((t) => t.length)) * w.px          // wider than any letter: only texts this near are measured
      if (w.tx + most < 0 || w.tx - most > plotRight) continue
      of.push({ b, w, most, y0: w.y0 - w.lh / 2, y1: w.y0 - w.lh / 2 + w.block })
    }
    const near = of.filter((p) => of.some((q) => q !== p && p.y0 < q.y1 && p.y1 > q.y0 && Math.abs(p.w.tx - q.w.tx) < p.most + q.most))
    if (near.length < 2) return null
    ctx.save()
    const texts = near.map(({ w, y0, y1 }) => {
      const wide = w.widest()
      const x0 = w.side === 'left' ? w.tx : w.side === 'right' ? w.tx - wide : w.tx - wide / 2
      return { x0, x1: x0 + wide, y0, y1, from: w.from + 4, to: w.to - 4, top: w.top, bottom: w.bottom }
    })
    ctx.restore()
    const out = new Map()
    placeBoxTexts(texts).forEach((m, i) => { if (m) out.set(near[i].b, m) })
    return out.size ? out : null
  }

  const paintBoxes = () => {
    const moves = boxTextMoves()
    for (const b of state.boxes || []) {
      const a = xy(b.left, b.top, b.bleft)
      const c = xy(b.right, b.bottom, b.bright)
      if (!a || !c || a.y === null || c.y === null) { skipped.box += 1; continue }
      let x1 = a.x
      let x2 = c.x
      if (b.extend !== 'right' && b.extend !== 'both') reachesAhead(c.x, b.bright)
      if (b.extend === 'right' || b.extend === 'both') x2 = RIGHT
      if (b.extend === 'left' || b.extend === 'both') x1 = LEFT
      // ⭐ (2026-12-20, N154) a JavaScript box on ONE bar is that bar's width, centred on it (a Pine box keeps zero width)
      if (b.bar_wide === true && x1 === x2) {
        const sp = fr ? spacing(fr.prev, fr.last) || spacing(fr.first, fr.second) : null
        const half = sp ? sp.dx / 2 : 3
        x1 -= half; x2 += half
      }
      place(x1, x2, a.y, c.y)
      ctx.save()
      if (pine) {
        paintPineBox(ctx, b, { x1, x2, y1: a.y, y2: c.y }, dashOf)
        ctx.restore()
        seen(x1, a.y); seen(x2, c.y)
        drawn.box += 1
        continue
      }
      if (b.bgcolor) {
        ctx.fillStyle = b.bgcolor
        ctx.fillRect(x1, a.y, x2 - x1, c.y - a.y)
      }
      if (b.border_width > 0 && b.border_color) {
        ctx.strokeStyle = b.border_color
        ctx.lineWidth = b.border_width
        ctx.setLineDash(dashOf(b.border_style, b.border_width))
        ctx.strokeRect(x1, a.y, x2 - x1, c.y - a.y)
      }
      // ⭐⭐ UIE PHASE 2 (M5) — A BOX'S TEXT, where its author put it (`text_halign` /
      // `text_valign`, centred unless said), one line per `\n`. It was carried into the
      // render state and never painted.
      if (b.text) {
        ctx.setLineDash([])
        const { lines, font, side, tx, y0, lh } = boxWords(b, x1, x2, a.y, c.y)
        ctx.font = font
        ctx.fillStyle = b.text_color || '#000000'
        ctx.textAlign = side
        ctx.textBaseline = 'middle'
        const by = (moves && moves.get(b)) || { dx: 0, dy: 0 }
        lines.forEach((t, i) => ctx.fillText(t, tx + by.dx, y0 + by.dy + i * lh))
      }
      ctx.restore()
      seen(x1, a.y); seen(x2, c.y)
      drawn.box += 1
    }
  }

  const paintLines = () => {
    const placed = []
    const strokes = () => {
      for (const { l, x1, y1, x2, y2 } of placed) {
        ctx.save()
        ctx.strokeStyle = l.color
        ctx.lineWidth = Math.max(1, l.width || 1)
        ctx.setLineDash(dashOf(l.style, Math.max(1, l.width || 1)))
        ctx.beginPath()
        ctx.moveTo(x1, y1)
        ctx.lineTo(x2, y2)
        ctx.stroke()
        ctx.restore()
        // ⭐ UIE PHASE 2 (M5) — `line.style_arrow_*` were drawn as plain solid lines: the
        // head sits on the end the style names, pointing along the line.
        if (l.style === 'arrow_right' || l.style === 'arrow_left' || l.style === 'arrow_both') {
          const w = Math.max(1, l.width || 1)
          const [head, size] = pine ? [drawPineArrowhead, w] : [drawArrowhead, 5 + 2 * w]
          if (l.style !== 'arrow_left') head(ctx, x1, y1, x2, y2, size, l.color)
          if (l.style !== 'arrow_right') head(ctx, x2, y2, x1, y1, size, l.color)
        }
      }
    }
    for (const l of state.lines || []) {
      const a = xy(l.x1, l.y1, l.bx1)
      const b = xy(l.x2, l.y2, l.bx2)
      if (!a || !b || a.y === null || b.y === null) { skipped.line += 1; continue }
      let { x: x1, y: y1 } = a
      let { x: x2, y: y2 } = b
      if (l.extend !== 'right' && l.extend !== 'both') { reachesAhead(a.x, l.bx1); reachesAhead(b.x, l.bx2) }
      // ⭐ EXTENDING A LINE KEEPS ITS SLOPE. Snapping the endpoint to the pane
      // edge without following the slope turns a trend line into a horizontal
      // one, which is a different claim about the market.
      // ⚰️ (2026-12-12, impossible_refuse-026) A VERTICAL LINE EXTENDS UP AND DOWN. Both its ends have one x, so snapping them to
      // the plot's left and right edges drew a near-flat diagonal across the chart instead of a line from top to bottom.
      // (2026-12-20, set N N076) a POINT (both ends one place: yesterday's high drawn from today's bar) extended runs flat to the
      // side, never up or down: as upright it drew a stray vertical stroke from its price to the pane's edge.
      const upright = x1 === x2 && y1 !== y2
      if (upright && l.extend && l.extend !== 'none') {
        const down = y2 >= y1
        const [far, near] = down ? [height, 0] : [0, height]
        if (l.extend === 'right' || l.extend === 'both') y2 = far
        if (l.extend === 'left' || l.extend === 'both') y1 = near
      } else if (l.extend === 'right' || l.extend === 'both') {
        if (x2 !== x1) { y2 += ((RIGHT - x2) * (y2 - y1)) / (x2 - x1) }
        x2 = RIGHT
      }
      if (!upright && (l.extend === 'left' || l.extend === 'both')) {
        if (x2 !== x1) { y1 -= ((x1 - LEFT) * (y2 - y1)) / (x2 - x1) }
        x1 = LEFT
      }
      place(x1, x2, y1, y2)
      if (pine) [x1, y1, x2, y2] = [x1, y1, x2, y2].map((v) => onPixel(v, Math.max(1, l.width || 1)))
      placed.push({ l, x1, y1, x2, y2 })
      lineById.set(l.id, { x1, y1, x2, y2 })
      seen(x1, y1); seen(x2, y2)
      drawn.line += 1
    }

    // a Pine script's fills lie under its lines (`hist-check-502`); another's over them, as they did
    if (!pine) strokes()
    // ── fills between two lines, as the quadrilateral they bound
    for (const f of state.fills || []) {
      const a = lineById.get(f.a)
      const b = lineById.get(f.b)
      if (!a || !b) { skipped.linefill += 1; continue }
      ctx.save()
      ctx.fillStyle = f.color
      ctx.beginPath()
      ctx.moveTo(a.x1, a.y1)
      // ⭐⭐ (2026-12-16, capability K021) A WEDGE ENDS AT ITS POINT. Two lines that cross between their ends bound a crossed
      // shape, and the plain quadrilateral shades both halves of it; a fill marked `wedge` is the half on the lines' starts.
      const meet = f.wedge === true ? crossingOf(a, b) : null
      if (meet) {
        ctx.lineTo(meet.x, meet.y)
      } else {
        ctx.lineTo(a.x2, a.y2)
        ctx.lineTo(b.x2, b.y2)
      }
      ctx.lineTo(b.x1, b.y1)
      ctx.closePath()
      ctx.fill()
      ctx.restore()
      drawn.linefill += 1
    }
    if (pine) strokes()
  }

  const paintPolylines = () => {
    // ⭐⭐ ENGINE 102 — polylines, in creation order: the fill (a `closed` shape's inside) under its
    // own outline. `curved = false` is straight segments point to point; `curved = true` passes
    // through every point on a Catmull-Rom curve (drawn as cubic Béziers).
    for (const pl of state.polylines || []) {
      const pts = []
      for (const q of pl.points || []) {
        const at = xy(q.x, q.y, q.bx)
        if (!at || at.y === null) { pts.length = 0; break }
        reachesAhead(at.x, q.bx)
        pts.push(at)
      }
      if (pts.length < 2) { skipped.polyline += 1; continue }
      ctx.save()
      ctx.beginPath()
      ctx.moveTo(pts[0].x, pts[0].y)
      const n = pts.length
      const ring = pl.closed
      const segs = ring ? n : n - 1
      for (let i = 0; i < segs; i += 1) {
        const p1 = pts[i]
        const p2 = pts[(i + 1) % n]
        if (!pl.curved) { ctx.lineTo(p2.x, p2.y); continue }
        const p0 = i > 0 ? pts[i - 1] : (ring ? pts[n - 1] : p1)
        const p3 = i + 2 < n ? pts[i + 2] : (ring ? pts[(i + 2) % n] : p2)
        ctx.bezierCurveTo(p1.x + (p2.x - p0.x) / 6, p1.y + (p2.y - p0.y) / 6,
          p2.x - (p3.x - p1.x) / 6, p2.y - (p3.y - p1.y) / 6, p2.x, p2.y)
      }
      if (ring) ctx.closePath()
      if (pl.fill_color && ring) {
        ctx.fillStyle = pl.fill_color
        ctx.fill()
      }
      if (pl.line_color) {
        ctx.strokeStyle = pl.line_color
        // ⭐ (hist-check-248) a width of 0, below it or missing is TradingView's thinnest line, as for a `line` above
        ctx.lineWidth = Math.max(1, pl.line_width || 1)
        ctx.setLineDash(dashOf(pl.line_style, Math.max(1, pl.line_width || 1)))
        ctx.stroke()
      }
      ctx.restore()
      for (const q of pts) seen(q.x, q.y)
      drawn.polyline += 1
    }
  }
  for (const paint of pine ? [paintLines, paintPolylines, paintBoxes] : [paintBoxes, paintLines, paintPolylines]) paint()

  // ⭐ (2026-12-12) how far each body stands off its bar so that none covers another (`objectLabelSpread.js`)
  const levels = state.labelSpacing ? (state.ported ? EVERY_BAR : levelBars(state)) : null
  const lifts = state.labelSpacing && !state.ported ? labelLifts(ctx, state, { levels, xy, priceToY, top: m.band ? m.band.top : 0, height: m.band ? m.band.top + m.band.height : height, dx: fr ? spacing(fr.prev, fr.last) : null }) : null
  // ⭐ (2026-12-21) ... and how far each label at a price of its own moves off the others it would lie on (`objectLabelStagger.js`)
  const paneTop = m.band ? m.band.top : 0
  const paneEnd = m.band ? m.band.top + m.band.height : height
  const fits = state.labelSpacing && !state.ported ? bareFits(ctx, state, { xy }) : null
  const work = () => {
    const names = nameBars(state)
    const apart = labelStaggers(ctx, state, { levels, names, xy, priceToY, top: paneTop, height: paneEnd, width })
    const bare = bareShifts(state, { xy, top: paneTop, bottom: paneEnd, right: plotRight, fits, names })
    return apart && bare ? new Map([...apart, ...bare]) : apart || bare
  }
  const staggers = !state.labelSpacing ? null : m.once ? m.once(work) : work()
  /** A label above or below its bar: the bar's own extreme and a marker's gap, where these are the candles' prices. In a
   *  pane of the indicator's own there are no candles, and it keeps the edge the pane has (below). ⭐ A second label on the
   *  same side of the same bar stands outside the first, never over it: `taken` is how far out that side is used. */
  const taken = new Map()
  const atBar = (lb) => {
    if (m.ownPane === true || !finite(lb.at)) return null
    const y = priceToY(lb.at)
    if (!finite(y)) return null
    const used = taken.get(`${lb.x}|${lb.yloc}`)
    return lb.yloc === 'abovebar' ? Math.min(y - BAR_GAP, used === undefined ? Infinity : used - STACK_GAP)
      : Math.max(y + BAR_GAP, used === undefined ? -Infinity : used + STACK_GAP)
  }
  // (2026-12-30) where each label's words stand, for a host that asks: a table nobody placed keeps off them (`objectTableCorner.js`)
  const stood = typeof m.onLabelBox === 'function'
    ? (left, right, top, bottom) => { if (right > 0 && left < plotRight) m.onLabelBox({ left, right, top, bottom }) } : null
  const textBoxOf = (lines, x, align) => {
    const w = Math.max(...lines.map((t) => (t ? ctx.measureText(t).width : 0)))
    return align === 'left' ? [x, x + w] : align === 'right' ? [x - w, x] : [x - w / 2, x + w / 2]
  }
  const takes = (lb, y0, y1) => {
    if (m.ownPane === true || !finite(lb.at)) return
    const key = `${lb.x}|${lb.yloc}`
    const used = taken.get(key)
    taken.set(key, lb.yloc === 'abovebar' ? Math.min(y0, used === undefined ? Infinity : used) : Math.max(y1, used === undefined ? -Infinity : used))
  }
  // ⭐⭐ (2026-12-19, dev ask M035: "one is cut off at the left edge") a JavaScript indicator's label whose bar is in view
  // starts inside the plot (`objectLabelSpread.js::leftEdgeShift`). ⛔ A text with no body is measured only at a bar near
  // the left edge, so every other label makes the canvas calls it made (the painter's calls are pinned by golden).
  const NEAR_LEFT_PX = 240
  const inFromLeft = (x0, anchorX) => (state.labelSpacing ? leftEdgeShift({ x0, anchorX, left: 0, right: plotRight }) : 0)
  const textInFromLeft = (lines, x, align) => {
    if (!state.labelSpacing || align === 'left' || !lines.length || !(x >= 0 && x <= NEAR_LEFT_PX) || typeof ctx.measureText !== 'function') return 0
    const tw = Math.max(...lines.map((t) => (t ? ctx.measureText(t).width : 0)))
    return inFromLeft(align === 'right' ? x - tw : x - tw / 2, x)
  }
  if (pine) {
    const sp = fr ? spacing(fr.prev, fr.last) || spacing(fr.first, fr.second) : null
    const edgeY = (lb) => (m.band ? m.band.top : 0) + (m.band ? m.band.height : height) * (lb.yloc === 'abovebar' ? 0.12 : 0.88)
    const said = paintPineLabels(ctx, state.labels || [], { barPx: sp ? sp.dx : null, takes, seen, overflows: overflowsAt,
      place: (lb) => { const p = xy(lb.x, lb.y, lb.bx); if (!p) return null; const y = p.y !== null ? p.y : atBar(lb) ?? edgeY(lb); place(p.x, p.x, y, y); return { x: p.x, y } },
      stands: (lb) => { const p = xy(lb.x, lb.y, lb.bx); return !!p && p.y === null && atBar(lb) !== null } })
    drawn.label += said.drawn; skipped.label += said.skipped
  }
  let penFont = null
  for (const lb of pine ? [] : state.labels || []) {
    const p0 = xy(lb.x, lb.y, lb.bx)
    if (!p0) { skipped.label += 1; continue }
    // ⭐ (2026-12-19, DRW-07) the program's pixel nudge moves the point the label is drawn at (absent: the same object)
    const p = (lb.offset_x || lb.offset_y)
      ? { ...p0, x: p0.x + (lb.offset_x || 0), y: p0.y === null ? null : p0.y + (lb.offset_y || 0) } : p0
    // ⭐ A BAR-ANCHORED LABEL WITH NO PRICE sits at the pane edge it names.
    const moved = (lifts && lifts.get(lb)) || null
    const stagger = (staggers && staggers.get(lb)) || 0
    const standsAtBar = p.y === null && atBar(lb) !== null
    let y = moved && moved.flip ? moved.y : p.y !== null ? p.y : atBar(lb) !== null ? atBar(lb)
      : (m.band ? m.band.top : 0) + (m.band ? m.band.height : height) * (lb.yloc === 'abovebar' ? 0.12 : 0.88)
    if (lb.figure) {
      const { w, h } = lb.figure
      place(p.x - w / 2, p.x + w / 2, y - h / 2, y + h / 2)
      drawFigure(ctx, lb.figure, p.x, y)
      seen(p.x - w / 2, y - h / 2); seen(p.x + w / 2, y + h / 2)
      takes(lb, y - h / 2, y + h / 2)
      drawn.label += 1
      continue
    }
    const word = labelSizeWord(lb.size)
    const g = (fits && fits.get(lb)) || geometryOf(state, lb)
    place(p.x, p.x, y, y)
    const words = lifts && lb.color && !bareText(lb) && !SHAPE_STYLES.has(lb.style) ? wordsOf(ctx, lb, g) : null
    const font = words ? words.font : labelFont(lb, g)
    // ⚡ (2026-12-22) set only where it changes, outside the save: reading a font's name is a canvas's dearest setting. ⛔ Not for a
    // Pine script's or a ported one's: the calls theirs make are pinned (`labelMultiline.test.js`, `labelJoin.test.js`)
    if (lifts && font !== penFont) { ctx.font = font; penFont = font }
    ctx.save()
    if (!lifts) ctx.font = font
    // ⭐ text is placed by its TOP, as TradingView places it (every measured offset is a top)
    ctx.textBaseline = 'top'
    ctx.textAlign = lb.textalign === 'left' ? 'left' : lb.textalign === 'right' ? 'right' : 'center'
    const text = lb.text || ''
    const lines = words ? words.lines : text ? labelLines(text) : []
    const n = lines.length
    const given = LABEL_ANCHOR[lb.style] || LABEL_ANCHOR.label_center
    const anchor = moved && moved.flip ? { ...given, dy: -given.dy } : given
    // ⭐⭐ UIE PHASE 2 (M5) — `dy` IS PINE'S SENSE (+1 = the body sits BELOW the anchor,
    // `label_up`'s pointer pointing up at it), and SCREEN y GROWS DOWNWARD, so the body's
    // y moves by +dy. ⚰️ It moved by −dy: every `label_down` (the "sell" callout above a
    // bar) was drawn BELOW its anchor, over the candle it names.
    if (SHAPE_STYLES.has(lb.style)) {
      // a GLYPH on the anchor; its text ABOVE it, whichever way it points (measured: every glyph
      // style's text top is the same), the last line's top at `glyphTop`, the block growing upward
      const box = GLYPH_BOX[lb.style] ? GLYPH_BOX[lb.style][word] : null
      let gx0, gy0, gx1, gy1
      if (box) {
        drawGlyphBox(ctx, lb.style, p.x, y, box, lb.color || '#2962FF')
        gx0 = p.x - box[0] / 2; gx1 = p.x + box[0] / 2; gy0 = y + box[2]; gy1 = y + box[2] + box[1]
      } else {
        // ⚠️ NOT MEASURED (arrowup / arrowdown / xcross / cross: TradingView strokes them, and the
        // trace read fills): the size and place they had
        const s = textSizePx(lb.size, 'label', SHAPE_PX)
        const cx = p.x + (anchor.dx * s) / 2
        const cy = y + (anchor.dy * s) / 2
        drawShape(ctx, lb.style, cx, cy, s, lb.color || '#2962FF')
        gx0 = cx - s / 2; gx1 = cx + s / 2; gy0 = cy - s / 2; gy1 = cy + s / 2
      }
      if (text) {
        ctx.fillStyle = lb.textcolor || lb.color || '#2962FF'
        const tx = p.x + textInFromLeft(lines, p.x, ctx.textAlign)
        lines.forEach((t, i) => { if (t) ctx.fillText(t, tx, y + g.glyphTop - (n - 1 - i) * g.pitch) })
        if (stood) stood(...textBoxOf(lines, tx, ctx.textAlign), y + g.glyphTop - (n - 1) * g.pitch, gy1)
      }
      ctx.restore()
      seen(gx0, gy0); seen(gx1, gy1)
      takes(lb, Math.min(gy0, text ? y + g.glyphTop - (n - 1) * g.pitch : gy0), gy1)
      drawn.label += 1
      continue
    }
    if (lb.style === 'none' || lb.style === 'text_outline') {
      // TEXT ALONE — no body (a `none` label's colour is its shape's, and it has none).
      // `none`: the block ENDS at the anchor (its last line's top at `noneTop`), but for a port's (`endsAtPoint`);
      // `text_outline`: the block is CENTRED on the anchor (a one-line text's top at `centredTop`)
      if (text) {
        const lineTop = endsAtPoint(state, lb, n)
          ? (i) => y + stagger + g.noneTop - (n - 1 - i) * g.pitch
          : (i) => y + stagger + g.centredTop + (i - (n - 1) / 2) * g.pitch
        const tx = p.x + textInFromLeft(lines, p.x, ctx.textAlign)
        if (lb.style === 'text_outline' && lb.color && typeof ctx.strokeText === 'function') {
          ctx.strokeStyle = lb.color
          ctx.lineWidth = 3
          lines.forEach((t, i) => { if (t) ctx.strokeText(t, tx, lineTop(i)) })
        }
        ctx.fillStyle = lb.textcolor || '#FFFFFF'
        lines.forEach((t, i) => { if (t) ctx.fillText(t, tx, lineTop(i)) })
        if (stood) stood(...textBoxOf(lines, tx, ctx.textAlign), lineTop(0), lineTop(n - 1) + g.pitch)
      }
      ctx.restore()
      seen(p.x, y)
      const top = text ? (endsAtPoint(state, lb, n) ? y + g.noneTop - (n - 1) * g.pitch : y + g.centredTop - ((n - 1) / 2) * g.pitch) : y
      takes(lb, Math.min(y, top), Math.max(y, top + (text ? n * g.pitch : 0)))
      drawn.label += 1
      continue
    }
    // a BODY: `padW` wider than its widest line and never narrower than `minW`, `bodyH` tall plus a
    // pitch per further line, the text block centred in it as `text_outline`'s is on its anchor; a
    // pointer of `pointerV` (up / down) or `pointerH` (left / right) to the anchor
    const { w, h, pointed, pv, ph, bx: bxAt, by: byAt } = labelBody(ctx, lb, p.x, y, lines, g, anchor, words ? words.wide : undefined)
    const bx = bxAt + inFromLeft(bxAt, p.x)      // (2026-12-19, M035) whole, inside the plot's left edge; its pointer stays on its bar
    // ⭐ (2026-12-12) ABOVE THE BAR IS THE WHOLE LABEL ABOVE IT, whichever way it points (TradingView, AMEX:SPY 1D: a
    // `label_up` at `yloc.abovebar` stands clear of the bar, its pointer still up). ⚰️ Its body hung from the anchor over the candle.
    const clear = !standsAtBar ? 0 : lb.yloc === 'abovebar' ? -Math.max(0, byAt + h - y) : Math.max(0, y - byAt)
    y += clear
    const by0 = byAt + clear
    const lift = moved ? moved.dy : stagger
    const by = by0 + lift
    if (lb.color) {
      ctx.fillStyle = lb.color
      if (lb.pill === true && typeof ctx.roundRect === 'function') {
        ctx.beginPath()
        ctx.roundRect(bx, by, w, h, Math.min(w, h) / 2)
        ctx.fill()
      } else ctx.fillRect(bx, by, w, h)
      // a body moved off its bar stays joined to it, across the gap the move opened: a body moved towards its price, or
      // over it, opened none (2026-12-22, Deepvue 76: the line ran on past the price, away from its label)
      if (lift !== 0 && anchor.dy !== 0) {
        if (by > y && (anchor.dy < 0 || lift > 0)) ctx.fillRect(p.x - 0.5, y, 1, by - y)
        else if (by + h < y && (anchor.dy > 0 || lift < 0)) ctx.fillRect(p.x - 0.5, by + h, 1, y - by - h)
      }
      if (pointed) {
        // the POINTER: its tip on the anchor, its base on the body's near edge
        ctx.beginPath()
        ctx.moveTo(p.x, y)
        if (anchor.dx === 0) {
          const pw = g.pointerW || pv
          ctx.lineTo(p.x - pw, y + anchor.dy * pv)
          ctx.lineTo(p.x + pw, y + anchor.dy * pv)
        } else if (anchor.dy === 0) {
          // (2026-12-21) a body set apart from another stays joined to its price: the pointer's base is on the body
          const pw = g.pointerW || ph
          const mid = lift === 0 ? y : Math.max(by + pw, Math.min(by + h - pw, y))
          ctx.lineTo(p.x + anchor.dx * ph, mid - pw)
          ctx.lineTo(p.x + anchor.dx * ph, mid + pw)
        } else {
          // ⚠️ a diagonal pointer is not measured: the two lengths, as for the straight ones
          ctx.lineTo(p.x + anchor.dx * ph * 2, y + anchor.dy * pv)
          ctx.lineTo(p.x + anchor.dx * ph, y + anchor.dy * pv * 2)
        }
        ctx.closePath()
        ctx.fill()
      }
    }
    if (text) {
      ctx.fillStyle = lb.textcolor || autoLabelTextColor(lb.color)
      const inset = g.padW / 2
      const tx = ctx.textAlign === 'left' ? bx + inset : ctx.textAlign === 'right' ? bx + w - inset : bx + w / 2
      const lineTop = (i) => by + h / 2 + g.centredTop + (i - (n - 1) / 2) * g.pitch
      lines.forEach((t, i) => { if (t) ctx.fillText(t, tx, lineTop(i)) })
    }
    ctx.restore()
    seen(bx, by); seen(bx + w, by + h)
    if (stood && text) stood(bx, bx + w, by, by + h)
    takes(lb, Math.min(y, by), Math.max(y, by + h))
    if (text) overflowsAt(p.x, bx + w, lb.bx)
    drawn.label += 1
  }

  // ⭐⭐ MK-LOOK — a strategy's trade markers (`runtime/tradeMarkers.js::joinMarkersToState`), drawn by the pinned
  // look (`tradeMarkerPaint.js`): the tip 11 px off its bar's high / low, stacked, the text hidden when crowded.
  // ⛔ Their counters appear only when the state holds a marker (the painter's report is pinned by golden).
  if (Array.isArray(state.tradeMarkers) && state.tradeMarkers.length) {
    const sp = fr ? spacing(fr.prev, fr.last) : null
    const tm = paintTradeMarkers(ctx, state.tradeMarkers, {
      place: (it) => { const at = xy(it.x, null, it.bx); return at ? at.x : null },
      priceToY: (v) => { const y = priceToY(v); return finite(y) ? y : null },
      barSpacing: sp ? sp.dx : null,
      paneWidth: plotRight,
      background: state.tradeMarkerBackground || null,
    })
    drawn.tradeMarker = tm.drawn
    skipped.tradeMarker = tm.skipped
    for (const b of tm.boxes) { seen(b.x0, b.y0); seen(b.x1, b.y1) }
  }

  // ⚰⚰ THE TABLE USED TO BE PAINTED HERE, AND IS NOT ANY MORE. R2 step 6
  // moved it to `objectTableDom.js`, which reads the same `layoutTables(state)`
  // and builds a real `<table>`: the cell text becomes readable by an
  // instrument (a raster cannot carry a TRAILING SPACE, and the vendor
  // captures this is compared against were taken by wrapping `fillText` for
  // exactly that reason), the type stays crisp at any `devicePixelRatio`
  // without a backing store to scale, and nine CSS corners re-place it on a
  // resize with nothing having run.
  //
  // ⛔ IT IS A MOVE, NOT AN ADDITION. Leaving `paintTable` here beside the DOM
  // layer would draw one table twice, from one layout, through two different
  // sets of measured column widths — the second-authority-over-one-value defect
  // this repo keeps paying for, in its most visible possible form.
  // `drawn.table` and `skipped.table` stay in the shape below and stay ZERO:
  // the counters an observer reads are the DOM layer's own, on its own node.

  if (clipped) ctx.restore()
  return {
    drawn,
    skipped,
    // ⛔ only when a label overflows: the painter's report is pinned by golden (labelSingleLine.golden.json)
    ...(labelOverflowRight > 0 ? { labelOverflowRight: Math.ceil(labelOverflowRight) } : {}),
    ...(m.band ? { inPane } : {}),
    bbox: Number.isFinite(bbox.x0)
      ? { x0: Math.round(bbox.x0), y0: Math.round(bbox.y0), x1: Math.round(bbox.x1), y1: Math.round(bbox.y1) }
      : null,
  }
}

/** ⭐ THE MARGIN IS THE TABLE'S, AND THE DOM ADAPTER READS IT. How far a
 *  dashboard sits off the pane edge is one number, not one per renderer. */
export const TABLE_MARGIN = 8

/** Pine's nine table positions → a pane-fraction anchor.
 *  ⛔ FRACTIONS, NOT PIXELS. The consumer knows its own size; handing it pixels
 *  would make this layer depend on a viewport it cannot see. */
export const TABLE_ANCHORS = Object.freeze({
  top_left: { h: 0, v: 0 },
  top_center: { h: 0.5, v: 0 },
  top_right: { h: 1, v: 0 },
  middle_left: { h: 0, v: 0.5 },
  middle_center: { h: 0.5, v: 0.5 },
  middle_right: { h: 1, v: 0.5 },
  bottom_left: { h: 0, v: 1 },
  bottom_center: { h: 0.5, v: 1 },
  bottom_right: { h: 1, v: 1 },
})

/**
 * ⭐⭐ TABLES ARE VIEWPORT-ANCHORED AND STAY THAT WAY. A dashboard pinned to the
 * top-right does not move when the chart is panned, and does not belong to a
 * price or a time. This returns a grid a DOM layer can place; the wave's own
 * rule is "do not force table placement into price/time coordinates".
 */
export function layoutTables(state) {
  return (state.tables || []).map((t) => {
    const cols = Math.max(1, ...((t.cells || []).map((c) => c.col + 1)))
    const rows = Math.max(1, ...((t.cells || []).map((c) => c.row + 1)))
    const grid = Array.from({ length: rows }, () => Array.from({ length: cols }, () => null))
    for (const c of t.cells || []) {
      if (c.row < rows && c.col < cols) grid[c.row][c.col] = c
    }
    // ⭐ A MERGED CELL COVERS its rectangle: every other address in it is
    // marked `covered`, so the renderer spans the top-left cell over them
    // instead of drawing them beside it.
    for (const c of t.cells || []) {
      const cs = c.colspan > 1 ? c.colspan : 1
      const rs = c.rowspan > 1 ? c.rowspan : 1
      if (cs === 1 && rs === 1) continue
      for (let r = c.row; r < Math.min(rows, c.row + rs); r += 1) {
        for (let k = c.col; k < Math.min(cols, c.col + cs); k += 1) {
          if (r === c.row && k === c.col) continue
          grid[r][k] = { ...(grid[r][k] || { col: k, row: r, text: '' }), covered: true }
        }
      }
    }
    return {
      id: t.id,
      ...(state.ported ? { ported: true } : {}),
      ...(state.pine === true ? { pine: true } : {}),
      anchor: TABLE_ANCHORS[t.position] || TABLE_ANCHORS.top_right,
      position: t.position,
      cols,
      rows,
      grid,
      bgcolor: t.bgcolor,
      frame_color: t.frame_color,
      frame_width: t.frame_width,
      border_color: t.border_color,
      border_width: t.border_width,
      ...(t.padded ? { padded: true } : {}),
      ...(t.name ? { name: t.name } : {}),
    }
  })
}
