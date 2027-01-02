// app/src/components/chart/engine/pineMarks.js
//
// ⭐⭐⭐ ENGINE 152: A SCRIPT'S `plotshape` / `plotchar`, AT TRADINGVIEW'S OWN SIZES, PLACES AND WORDS.
//
// ⚰️ They went to the chart library's four markers and this chart's 12 px glyphs: a `size.tiny` triangle and a `size.huge` one
// were 6 and 24 px where TradingView draws 8 and 51, a letter was a dot with the letter beside it, a label's words were
// black or white whatever the script asked for, and its `textcolor` was dropped without a word (328 real scripts).
//
// Every number below was read off TradingView's own canvas (hist-check-463 to 467, 2026-12-24, css px, device ratio 1):
//   * a side per named size, whatever the zoom; `size.auto` (the default) is half a bar plus one px (3 px a bar: 3; 10: 6; 30: 16; 90: 46)
//   * a mark stands 1.5 sides (less 1 px) from the bar's high or low to its CENTRE, a label to its TIP
//   * `location.absolute` centres it on the value: a triangle by its centroid, a label by its tip
//   * `location.top` / `bottom` stand that same distance inside the PRICE SCALE'S margins, not at the pane's edge
//   * words are 12 px, one side + 2 px from the centre, inside the body of a label; blue unless the script says otherwise
// Pure over its inputs, as `markerPrimitive.paintGlyphMarkers`, which calls it for a mark that carries `pine`.

/** Each `size.*` word: its side in px, and the multiplier the document has always stored for it (`marker.size`). */
export const PINE_MARK_SIZES = Object.freeze({
  tiny: { px: 8, size: 0.5 }, small: { px: 16, size: 0.8 }, normal: { px: 26, size: 1 }, large: { px: 39, size: 1.5 }, huge: { px: 51, size: 2 },
  auto: { px: null, size: 1 },
})
export const PINE_MARK_WORDS = Object.freeze(Object.keys(PINE_MARK_SIZES))
/** The words' colour where the script names none. */
export const PINE_MARK_INK = '#2962FF'
const FONT = "-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif"
const TEXT_PX = 12
const TEXT_ROW = 12
const CAP = 0.72                                   // a capital's height, as a share of its font's size

export const isPineMark = (mk) => !!mk && typeof mk.pine === 'string' && Object.hasOwn(PINE_MARK_SIZES, mk.pine)

/** A mark's side in px, at this bar spacing. The member's own Size setting multiplies `marker.size`, and so the side. */
export function pineMarkSide(mk, barSpacing = null) {
  const s = PINE_MARK_SIZES[mk.pine]
  const px = s.px ?? Math.max(3, 0.5 * (Number.isFinite(barSpacing) ? barSpacing : 14) + 1)
  return Number.isFinite(mk.size) && mk.size > 0 ? px * (mk.size / s.size) : px
}
/** From a bar's high / low (or the scale's margin) to the mark's centre, or a label's tip. */
export const pineMarkStand = (side) => 1.5 * side - 1

const wordsOf = (mk) => (typeof mk.text === 'string' && mk.text.trim() ? mk.text.split('\n') : [])
const widthOf = (ctx, s, px) => {
  const mt = typeof ctx.measureText === 'function' ? ctx.measureText(s) : null
  return mt && Number.isFinite(mt.width) ? mt.width : s.length * px * 0.55
}

function poly(ctx, points) {
  ctx.beginPath()
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
  ctx.closePath()
  ctx.fill()
}

const SHAPES = {
  circle: (ctx, x, y, s) => { ctx.beginPath(); if (typeof ctx.arc === 'function') ctx.arc(x, y, s / 2, 0, Math.PI * 2); ctx.fill() },
  square: (ctx, x, y, s) => ctx.fillRect(x - s / 2, y - s / 2, s, s),
  diamond: (ctx, x, y, s) => poly(ctx, [[x, y - s / 2], [x + s / 2, y], [x, y + s / 2], [x - s / 2, y]]),
  // equal to the eye about their value: two thirds of the height on the pointed side
  triangleUp: (ctx, x, y, s) => poly(ctx, [[x, y - s * 0.66], [x + s / 2, y + s * 0.32], [x - s / 2, y + s * 0.32]]),
  triangleDown: (ctx, x, y, s) => poly(ctx, [[x, y + s * 0.66], [x + s / 2, y - s * 0.32], [x - s / 2, y - s * 0.32]]),
  cross: (ctx, x, y, s) => { ctx.fillRect(x - s / 2, y - 1, s, 2); ctx.fillRect(x - 1, y - s / 2, 2, s) },
  xcross: (ctx, x, y, s) => {
    const h = s / 2 - 0.5
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(x - h, y - h); ctx.lineTo(x + h, y + h); ctx.moveTo(x + h, y - h); ctx.lineTo(x - h, y + h)
    ctx.stroke()
  },
  // TradingView's arrow is a hairline: a 1 px stem, a 3 px head and a 3 px foot
  arrowUp: (ctx, x, y, s) => arrow(ctx, x, y, s, -1),
  arrowDown: (ctx, x, y, s) => arrow(ctx, x, y, s, 1),
  flag: (ctx, x, y, s) => {
    const l = x - s / 2, t = y - s / 2
    ctx.fillRect(l, t, Math.max(1, s * 0.11), s)
    ctx.beginPath()
    ctx.moveTo(l, t)
    if (typeof ctx.bezierCurveTo === 'function') {
      ctx.bezierCurveTo(l + s * 0.4, t - s * 0.25, l + s * 0.55, t + s * 0.28, l + s, t + s * 0.03)
      ctx.lineTo(l + s, t + s * 0.52)
      ctx.bezierCurveTo(l + s * 0.6, t + s * 0.78, l + s * 0.45, t + s * 0.2, l, t + s * 0.52)
    } else { ctx.lineTo(l + s, t + s * 0.03); ctx.lineTo(l + s, t + s * 0.52); ctx.lineTo(l, t + s * 0.52) }
    ctx.closePath()
    ctx.fill()
  },
}
function arrow(ctx, x, y, s, d) {
  ctx.fillRect(x - 0.5, y - s / 2, 1, s)
  ctx.fillRect(x - 1.5, d < 0 ? y - s / 2 + 1 : y + s / 2 - 2, 3, 1)
  ctx.fillRect(x - 1.5, d < 0 ? y + s / 2 - 1 : y - s / 2, 3, 1)
}

/** A label's box: its body's width and height, and its pointer's. Without words it is one bare tag, its point as wide as it is. */
export function pineLabelBox(textWidth, rows, s) {
  if (!rows) { const w = 0.65 * s + 2; return { w, body: 1.13 * s + 1.5 - w / 2, tip: w / 2, half: w / 2 } }
  return { w: textWidth + 2 * (0.32 * s + 2), body: 13 * rows + 2 * (0.32 * s + 1), tip: Math.max(2, s / 3), half: Math.max(2, s / 3) }
}
/** One label, its TIP at (x, y): its body under the tip (`up`, `shape.labelup`) or above it. */
function paintLabel(ctx, mk, x, y, s, up, words) {
  ctx.font = `${TEXT_PX}px ${FONT}`
  const b = pineLabelBox(words.reduce((a, t) => Math.max(a, widthOf(ctx, t, TEXT_PX)), 0), words.length, s)
  const d = up ? 1 : -1
  const near = y + d * b.tip
  const top = up ? near : near - b.body
  const r = Math.min(3, b.w / 4, b.body / 4)
  poly(ctx, [[x, y], [x + b.half, near + d * 0.5], [x - b.half, near + d * 0.5]])
  if (typeof ctx.roundRect === 'function') {
    ctx.beginPath()
    // a bare tag is square where its point begins
    ctx.roundRect(x - b.w / 2, top, b.w, b.body, words.length ? r : up ? [0, 0, r, r] : [r, r, 0, 0])
    ctx.fill()
  } else ctx.fillRect(x - b.w / 2, top, b.w, b.body)
  if (!words.length) return
  ctx.fillStyle = mk.textColor || PINE_MARK_INK
  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'
  const first = top + b.body / 2 - (TEXT_ROW * (words.length - 1)) / 2 + (CAP * TEXT_PX) / 2
  words.forEach((t, i) => ctx.fillText(t, x, first + i * TEXT_ROW))
}

/** The y a mark is placed from, and its side of it (-1 above, 1 below, 0 on it): null where there is none. */
function anchorOf(mk, m, side) {
  if (mk.edge) {
    if (!Number.isFinite(m.height)) return null
    const share = m.margins && Number.isFinite(m.margins[mk.edge]) ? m.margins[mk.edge] : 0
    const at = mk.edge === 'top' ? share * m.height : (1 - share) * m.height
    return { y: at, d: mk.edge === 'top' ? 1 : -1, side }
  }
  const held = m.barAt(mk.time)
  const valued = held && (Number.isFinite(held.high) || Number.isFinite(held.low) || Number.isFinite(held.value))
  const own = Number.isFinite(mk.price) && mk.position === 'atPriceMiddle' ? mk.price : null
  const v = valued ? held.value : mk.stand
  const pos = mk.position || 'aboveBar'
  const price = own !== null ? own
    : pos === 'aboveBar' ? (valued && Number.isFinite(held.high) ? held.high : v)
      : pos === 'belowBar' ? (valued && Number.isFinite(held.low) ? held.low : v) : v
  if (!Number.isFinite(price)) return null
  const y = m.priceToY(price)
  return y == null || !Number.isFinite(y) ? null : { y, d: own !== null || pos === 'inBar' ? 0 : pos === 'belowBar' ? 1 : -1, side }
}

/** Paint one mark. `m`: `paintGlyphMarkers`' own view of the pane, with its `barSpacing`. `rows`: where a JavaScript indicator's words are
 *  kept off each other (`markerTextRows.js`); ⛔ a Pine script's stand where TradingView stands them, so it hands none in. */
/** One symbol ("☀", "⛈", "D"), not a word: two characters at most, a joiner or a variation selector not counted. */
const symbolOf = (char) => [...String(char).replace(/[\u200d\ufe0e\ufe0f]/g, '')].length <= 2

export function paintPineMark(ctx, mk, m, rows = null) {
  const x = m.timeToX(mk.time)
  const s = pineMarkSide(mk, m.barSpacing)
  const at = Number.isFinite(x) ? anchorOf(mk, m, s) : null
  if (!at) return
  const words = wordsOf(mk)
  const color = mk.color || PINE_MARK_INK
  ctx.save()
  ctx.fillStyle = color
  ctx.strokeStyle = color
  if (mk.char) {
    // `plotchar`: the character itself, its capitals' middle where a shape's centre would be
    const f = 1.96 * s
    ctx.font = `${f}px ${FONT}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'alphabetic'
    const own = at.d ? at.y + at.d * 1.07 * f : at.y - 0.085 * f
    const tall = CAP * f
    // (one on its own value says where that value is: it is never moved off it)
    // ⭐ (2027-01-01) nor is a SYMBOL on the top or bottom edge: a row of weather icons, one a day, was pushed into a ragged
    // stack wherever two kinds stood side by side. The row is the reading; a word (three letters or more) still gives way
    const strip = !!mk.edge && symbolOf(mk.char)
    const mid = own + (rows && at.d && !strip ? rows.offset(widthOf(ctx, mk.char, f), x, own - (at.d * tall) / 2, at.d > 0, tall) : 0)
    if (rows && strip) rows.stand(widthOf(ctx, mk.char, f), x, own, f)   // (a word of a later output keeps off the row)
    ctx.fillText(mk.char, x, mid + (CAP * f) / 2)
    beside(ctx, mk, x, mid, f, at.d, words)
  } else if (mk.shape === 'labelUp' || mk.shape === 'labelDown') {
    paintLabel(ctx, mk, x, at.y + at.d * pineMarkStand(s), s, mk.shape === 'labelUp', words)
  } else {
    const cy = at.y + at.d * pineMarkStand(s)
    const draw = SHAPES[mk.shape]
    if (draw) draw(ctx, x, cy, s)
    beside(ctx, mk, x, cy, s, at.d, words)
  }
  ctx.restore()
}
/** Its words, away from what it marks: over a mark above its bar or on its value, under one below. */
function beside(ctx, mk, x, cy, s, d, words) {
  if (!words.length) return
  ctx.font = `${TEXT_PX}px ${FONT}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = mk.textColor || PINE_MARK_INK
  const under = d > 0
  words.forEach((t, i) => ctx.fillText(t, x, under
    ? cy + s + 1.5 + CAP * TEXT_PX + i * TEXT_ROW
    : cy - s - 1.5 - (words.length - 1 - i) * TEXT_ROW))
}

/** `plotarrow`'s arrow (hist-check-468, at 12, 20 and 40 px a bar): one px narrower than its bar's slot, a 45 degree head, a stem half as wide,
 *  outlined at half its own brightness, its tip 3 px from the bar. `d`: 1 under the bar, pointing up at it; -1 over it, pointing down. */
export function paintBlockArrow(ctx, x, y0, d, mk, barSpacing = null) {
  const half = Math.max(1, ((Number.isFinite(barSpacing) ? barSpacing : 12) - 1) / 2)
  const len = Math.max(1, mk.arrowPx)
  const tip = y0 + d * 3
  const neck = tip + d * Math.min(len, half), tail = tip + d * len
  const stem = half / 2
  const color = mk.color || PINE_MARK_INK
  ctx.save()
  ctx.fillStyle = color
  ctx.strokeStyle = halfBright(color)
  ctx.lineWidth = 1
  poly(ctx, [[x, tip], [x + half, neck], [x + stem, neck], [x + stem, tail], [x - stem, tail], [x - stem, neck], [x - half, neck]])
  ctx.stroke()
  ctx.restore()
}
function halfBright(color) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})?$/i.exec(String(color))
  return m ? `#${[m[1], m[2], m[3]].map((h) => Math.round(parseInt(h, 16) / 2).toString(16).padStart(2, '0')).join('')}${m[4] || ''}` : color
}
