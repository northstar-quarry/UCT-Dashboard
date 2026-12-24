// app/src/components/chart/engine/pineDrawings.js: engine 152
//
// ⭐⭐ A PINE SCRIPT'S LABELS, ARROWHEADS AND BOXES, DRAWN AS TRADINGVIEW DRAWS THEM. Read off its own canvas calls on NYSE:RDDT 1D,
// 2026-12-24 (`hist-check-502`, `-508` to `-513`, `-515`): paths, fonts, places and sizes, not pictures.
// ⛔ ONLY A PINE SCRIPT'S (`state.pine`, set by the binder off the document: `isPineLook`). A pasted Deepvue indicator and a script written for this
// chart keep the look they have (`objectCanvas.js`).
import { PINE_FONT, layoutBoxText } from './boxText.js'
import { LABEL_ANCHOR, LABEL_GEOMETRY, GLYPH_BOX, drawGlyphBox, autoLabelTextColor, fontStyleOf } from './objectCanvas.js'

/** Is this document drawn as TradingView draws a script: a translated Pine script, or the bar-by-bar run of one. */
export const isPineLook = (def) => !!(def && def.compute && (def.compute.kind === 'runtime'
  || (def.compute.kind === 'ast' && !!def.meta && def.meta.recurrenceOrigin === 'pine')))

/** Does all this Pine script draws on the price chart stand behind the candles: `overlay = true`, and not `behind_chart = false`. */
export const standsBehind = (def) => isPineLook(def) && !!def.placement && def.placement.target === 'price' && def.placement.inFront !== true

/** Which side of the candles an output of this document stands on where it is drawn on the price chart: `'behind'`, `'front'`, or null (not a Pine script's to say). */
export const candleSideOf = (def, plot) => (standsBehind(def) ? 'behind'
  : isPineLook(def) && def.placement && (def.placement.target === 'price' || (plot && plot.pane === 'price')) ? 'front' : null)

/** A box's or a cell's words in px; a whole number is itself, 0 is `size.auto`. */
const WORD_PX = Object.freeze({ tiny: 8, small: 10, normal: 14, large: 20, huge: 36 })
export const pineTextPx = (size) => (typeof size === 'number' && size > 0 ? size : WORD_PX[size] || null)
export const pineFont = (px, { text_formatting: f, text_font_family: family } = {}) => `${fontStyleOf(f)}${px}px ${family === 'monospace' ? 'monospace' : PINE_FONT}`

/** A stroke stands on whole pixels: 165.5 for a line 1 px wide, 189 for one of 2. Between two it is a grey smear twice as wide. */
export const onPixel = (v, w) => Math.round(v) + (Math.round(w) % 2 ? 0.5 : 0)

/**
 * ⭐⭐ A LABEL'S SIZES, all from its font's (`hist-check-515`: 6 to 14, 16, 18, 24 and 36 px, and the five words). `size.auto` is not `normal`: it
 * is 0.24 of a bar's width, so a chart of many bars has labels too small to read, as TradingView's has.
 *   pitch     one line to the next
 *   pointer   a straight pointer's length, half its base, and the room beside the words; corner: how far a corner one goes across, and down
 *   bodyH     a one-line body's height; top: its words' top below its own
 */
export function pineLabelSize(size, barPx) {
  const word = typeof size === 'string' && Object.hasOwn(LABEL_GEOMETRY, size) ? LABEL_GEOMETRY[size] : null
  const auto = size === 'auto' || size === 0
  const px = word ? word.px : auto ? 0.24 * (barPx > 0 ? barPx : 14) : typeof size === 'number' && size > 0 ? size : 12
  const pitch = px + Math.round(px / 6)
  const pointer = Math.round((2 * px) / 3)
  const raw = (13 * px) / 6 - 2
  // whole pixels, rounded by TradingView from a middle this does not see: up at 7 and 13, down at 9.6, 10 and 16
  const m = px % 6
  const bodyH = Math.max(1, m > 0.5 && m <= 1.25 ? Math.ceil(raw) : m >= 3.5 && m < 4.5 ? Math.floor(raw) : Math.round(raw))
  return { px, pitch, pointer, corner: Math.round(px / 2), bodyH, top: pointer - (px > 12 ? 1.5 : 2.5),
    noneTop: word ? word.noneTop : -px, centredTop: word ? word.centredTop : (-5 * px) / 12, glyphTop: word ? word.glyphTop : (-37 * px) / 12,
    word: word ? size : null }
}

/** ⭐ A LINE'S ARROW IS TWO OPEN ARMS (`hist-check-508`, widths 1 to 4, flat, sloped and upright): each five line widths back along the line and five
 *  out from it, never more than 0.35 of the line, meeting in a full point. */
export function drawPineArrowhead(ctx, fx, fy, x, y, w, c) {
  const len = Math.hypot(x - fx, y - fy)
  if (!(len > 0)) return
  const ux = (x - fx) / len, uy = (y - fy) / len
  const at = (back, out) => [x - ux * back - uy * out, y - uy * back + ux * out]
  const arm = Math.min(5 * w, 0.35 * len), near = w / Math.sqrt(8), cap = w / Math.SQRT2, side = 0.207 * w
  ctx.save()
  ctx.setLineDash([])
  ctx.strokeStyle = c
  ctx.lineWidth = w
  ctx.beginPath()
  for (const [a, b] of [[[arm, arm], [near, near]], [[near, -near], [arm, -arm]], [[0, -side], [cap, -side]], [[0, side], [cap, side]]]) {
    ctx.moveTo(...at(...a)); ctx.lineTo(...at(...b))
  }
  ctx.stroke()
  ctx.restore()
}

/** ⭐ A BOX: its fill covers its last pixel and its border's, its border stands on whole pixels, its words fit it (`boxText.js`). */
export function paintPineBox(ctx, b, { x1, x2, y1, y2 }, dash) {
  const [l, r, t, e] = [Math.min(x1, x2), Math.max(x1, x2), Math.min(y1, y2), Math.max(y1, y2)].map(Math.round)
  const bw = b.border_width > 0 && b.border_color ? b.border_width : 0
  const out = Math.floor(bw / 2), over = Math.max(1, bw)
  if (b.bgcolor) {
    ctx.fillStyle = b.bgcolor
    ctx.fillRect(l - out, t - out, r - l + over, e - t + over)
  }
  if (bw) {
    ctx.strokeStyle = b.border_color
    ctx.lineWidth = bw
    ctx.setLineDash(dash(b.border_style, bw))
    const half = Math.round(bw) % 2 ? 0.5 : 0
    ctx.strokeRect(l + half, t + half, r - l, e - t)
  }
  if (!b.text) return
  ctx.setLineDash([])
  const at = layoutBoxText({ text: b.text, wrap: b.text_wrap, halign: b.text_halign, valign: b.text_valign, border: bw, size: pineTextPx(b.text_size),
    left: l, right: r, top: t, bottom: e, setSize: (px) => { ctx.font = pineFont(px, b) }, measure: (s) => ctx.measureText(s).width })
  if (at.clip && typeof ctx.clip === 'function' && typeof ctx.rect === 'function') { ctx.beginPath(); ctx.rect(l, t, r - l, e - t); ctx.clip() }
  ctx.fillStyle = b.text_color || '#000000'
  ctx.textAlign = at.align
  ctx.textBaseline = 'middle'
  at.lines.forEach((s, i) => { if (s) ctx.fillText(s, at.x, at.ys[i]) })
}

/** Glyphs TradingView strokes or draws another way than `drawGlyphBox` does (`hist-check-508`), `[width, height]` at 12 px; a shaft and a head keep
 *  their widths at every size. */
const OWN_GLYPHS = Object.freeze({ cross: [30, 25], xcross: [30, 25], flag: [30, 25], arrowup: [8, 25], arrowdown: [8, 25] })

function drawPineGlyph(ctx, style, x, y, g, c) {
  const k = g.px / 12
  if (!OWN_GLYPHS[style]) {
    const [w, h, top] = g.word ? GLYPH_BOX[style][g.word] : GLYPH_BOX[style].normal.map((v) => v * k)
    drawGlyphBox(ctx, style, x, y, [w, h, top], c)
    return { x0: x - w / 2, x1: x + w / 2, y0: y + top, y1: y + top + h }
  }
  const [w0, h0] = OWN_GLYPHS[style]
  const arrow = style === 'arrowup' || style === 'arrowdown'
  const w = arrow ? w0 : w0 * k, h = h0 * k, x0 = x - w / 2, y0 = y - h / 2, x1 = x0 + w, y1 = y0 + h
  ctx.fillStyle = c
  ctx.strokeStyle = c
  ctx.lineWidth = arrow || style === 'flag' ? 1 : 2
  ctx.beginPath()
  if (style === 'cross') {
    ctx.moveTo(x, y0); ctx.lineTo(x, y1); ctx.moveTo(x0, y); ctx.lineTo(x1, y)
  } else if (style === 'xcross') {
    ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.moveTo(x0, y1); ctx.lineTo(x1, y0)
  } else if (style === 'flag') {
    // a waving flag on a 3 px pole: each edge one S-curve, a third of the cloth's length high
    const cloth = (w - 3) / 3
    ctx.moveTo(x0, y0); ctx.lineTo(x0 + 3, y0)
    if (typeof ctx.bezierCurveTo === 'function') {
      ctx.bezierCurveTo(x0 + cloth, y0 - cloth, x0 + 2 * cloth, y0 + cloth, x1, y0)
      ctx.lineTo(x1, y)
      ctx.bezierCurveTo(x1 - cloth, y + cloth, x0 + 3 + cloth, y - cloth, x0 + 3, y)
    } else { ctx.lineTo(x1, y0); ctx.lineTo(x1, y); ctx.lineTo(x0 + 3, y) }
    ctx.lineTo(x0 + 3, y1); ctx.lineTo(x0, y1)
  } else {
    // a 4 px shaft and a head 8 wide and 4 long at every size
    const d = style === 'arrowup' ? 1 : -1
    const tip = d > 0 ? y0 : y1, foot = d > 0 ? y1 : y0
    ctx.moveTo(x, tip)
    for (const [dx, at] of [[4, tip + 4 * d], [2, tip + 4 * d], [2, foot], [-2, foot], [-2, tip + 4 * d], [-4, tip + 4 * d]]) ctx.lineTo(x + dx, at)
  }
  if (arrow || style === 'flag') { ctx.closePath(); ctx.fill() }
  ctx.stroke()
  return { x0, x1, y0, y1 }
}

const POINTED = /^label_(?!center$)/
const linesOf = (text) => (text ? String(text).split('\n') : [])
const widest = (ctx, lines) => (lines.length ? Math.max(...lines.map((t) => (t ? ctx.measureText(t).width : 0))) : 0)

/** ⭐ A LABEL'S BODY (`hist-check-511`, `-513`, `-515`), on whole pixels: its words and a pointer's length either side of them, or with no words a bare tag
 *  two pointers wide. The canvas is at the label's font. */
export function pineLabelBody(ctx, lb, x, y, lines, g) {
  const a = LABEL_ANCHOR[lb.style] || LABEL_ANCHOR.label_center
  const p = g.pointer, corner = a.dx !== 0 && a.dy !== 0
  const reach = !POINTED.test(lb.style) ? 0 : corner ? g.corner : p
  const w = lines.length ? 2 * (Math.ceil(widest(ctx, lines) / 2) + p) : 2 * p
  const h = lines.length ? g.bodyH + Math.round((lines.length - 1) * g.pitch) : Math.max(a.dx !== 0 && !corner ? 2 * p : 0, g.bodyH - Math.round(g.px))
  const X = Math.round(x) + 0.5, Y = Math.round(y) + 0.5
  return { X, Y, w, h, reach, dx: a.dx, dy: a.dy, left: X - w / 2 + a.dx * (w / 2 + reach), top: a.dy ? Y + (a.dy > 0 ? reach : -reach - h) : Math.floor(Y - h / 2) + 0.5 }
}

/** The body and its pointer as ONE path, filled and stroked a pixel wide: a see-through label has no seam. Corners are round but for those the pointer touches. */
function bodyPath(ctx, b) {
  const { X, Y, left, top, w, h, reach: p, dx, dy } = b
  const right = left + w, end = top + h, side = p > 0 && (dx === 0) !== (dy === 0), corner = p > 0 && dx !== 0 && dy !== 0
  // clockwise from the top left: each corner, and the straight pointer's edge after it
  const cs = [{ x: left, y: top, in: [0, 1], out: [1, 0], cx: 1, cy: 1 }, { x: right, y: top, in: [-1, 0], out: [0, 1], cx: -1, cy: 1 },
    { x: right, y: end, in: [0, -1], out: [-1, 0], cx: -1, cy: -1 }, { x: left, y: end, in: [1, 0], out: [0, -1], cx: 1, cy: -1 }]
  const half = Math.min(p, (dx === 0 ? w : h) / 2)
  const flush = side && half >= (dx === 0 ? w : h) / 2 - 1
  let begun = false
  const go = (qx, qy) => { if (begun) ctx.lineTo(qx, qy); else { ctx.moveTo(qx, qy); begun = true } }
  ctx.beginPath()
  cs.forEach((c, i) => {
    const touched = flush && (dx === 0 ? (dy > 0 ? i < 2 : i > 1) : (dx > 0 ? i === 0 || i === 3 : i === 1 || i === 2))
    if (corner && c.cx === dx && c.cy === dy) {
      // from the anchor to the body's near corner, and as far again along its side
      const along = [[c.x, c.y + dy * p], [X, Y], [c.x, c.y]]
      const order = i % 2 === 0 ? along : along.reverse()
      order.forEach((q) => go(q[0], q[1]))
    } else if (touched || typeof ctx.arcTo !== 'function' || Math.min(w, h) < 5) go(c.x, c.y)
    else { go(c.x + 2 * c.in[0], c.y + 2 * c.in[1]); ctx.arcTo(c.x, c.y, c.x + 2 * c.out[0], c.y + 2 * c.out[1], 2) }
    // the edge that runs on from this corner: top, right, bottom, left
    if (side && ((i === 0 && dy > 0) || (i === 1 && dx < 0) || (i === 2 && dy < 0) || (i === 3 && dx > 0))) {
      const [ex, ey] = c.out
      ctx.lineTo(ex ? X - ex * half : c.x, ey ? Y - ey * half : c.y); ctx.lineTo(X, Y); ctx.lineTo(ex ? X + ex * half : c.x, ey ? Y + ey * half : c.y)
    }
  })
  ctx.closePath()
}

/**
 * Every label of a Pine state.
 * @param at `{ place(lb) → {x, y}|null, stands(lb) → is it put at its bar, takes(lb, y0, y1), seen(x, y), overflows(anchorX, rightEdge), barPx }`
 * @returns `{ drawn, skipped }`
 */
export function paintPineLabels(ctx, labels, at) {
  let drawn = 0, skipped = 0
  const sizes = new Map()
  const sizeOf = (s) => { if (!sizes.has(s)) sizes.set(s, pineLabelSize(s, at.barPx)); return sizes.get(s) }
  for (const lb of labels) {
    const p = at.place(lb)
    if (!p) { skipped += 1; continue }
    const g = sizeOf(lb.size)
    const x = p.x
    let y = p.y
    ctx.save()
    ctx.font = pineFont(g.px, lb)
    ctx.textBaseline = 'top'
    ctx.textAlign = lb.textalign === 'left' ? 'left' : lb.textalign === 'right' ? 'right' : 'center'
    const lines = linesOf(lb.text), n = lines.length
    const write = (tx, topOf) => lines.forEach((t, i) => { if (t) ctx.fillText(t, tx, topOf(i)) })
    let y0 = y, y1 = y
    if (GLYPH_BOX[lb.style] || OWN_GLYPHS[lb.style]) {
      const b = drawPineGlyph(ctx, lb.style, x, y, g, lb.color || '#2962FF')
      ctx.fillStyle = lb.textcolor || lb.color || '#2962FF'
      write(x, (i) => y + g.glyphTop - (n - 1 - i) * g.pitch)
      y0 = Math.min(b.y0, n ? y + g.glyphTop - (n - 1) * g.pitch : b.y0); y1 = b.y1
      at.seen(b.x0, b.y0); at.seen(b.x1, b.y1)
    } else if (lb.style === 'none' || lb.style === 'text_outline') {
      const topOf = lb.style === 'none' ? (i) => y + g.noneTop - (n - 1 - i) * g.pitch : (i) => y + g.centredTop + (i - (n - 1) / 2) * g.pitch
      if (lb.style === 'text_outline' && lb.color && n && typeof ctx.strokeText === 'function') {
        ctx.strokeStyle = lb.color
        ctx.lineWidth = 3
        lines.forEach((t, i) => { if (t) ctx.strokeText(t, x, topOf(i)) })
      }
      ctx.fillStyle = lb.textcolor || '#FFFFFF'
      write(x, topOf)
      if (n) { y0 = Math.min(y, topOf(0)); y1 = Math.max(y, topOf(n - 1) + g.pitch) }
      at.seen(x, y)
    } else {
      let b = pineLabelBody(ctx, lb, x, y, lines, g)
      // ⭐ (2026-12-12) `yloc.abovebar` is the WHOLE label above its bar, whichever way it points (AMEX:SPY 1D), its pointer still that way
      if (at.stands(lb)) {
        const off = lb.yloc === 'abovebar' ? -Math.max(0, b.top + b.h - b.Y) : Math.max(0, b.Y - b.top)
        if (off) { y += off; b = pineLabelBody(ctx, lb, x, y, lines, g) }
      }
      if (lb.color) {
        ctx.fillStyle = lb.color
        ctx.strokeStyle = lb.color
        ctx.lineWidth = 1
        bodyPath(ctx, b)
        ctx.fill()
        ctx.stroke()
      }
      ctx.fillStyle = lb.textcolor || autoLabelTextColor(lb.color)
      write(ctx.textAlign === 'left' ? b.left + g.pointer : ctx.textAlign === 'right' ? b.left + b.w - g.pointer : b.left + b.w / 2,
        (i) => b.top + g.top + i * g.pitch)
      at.seen(b.left, b.top); at.seen(b.left + b.w, b.top + b.h)
      if (n) at.overflows(x, b.left + b.w)
      y0 = Math.min(y, b.top); y1 = Math.max(y, b.top + b.h)
    }
    ctx.restore()
    at.takes(lb, y0, y1)
    drawn += 1
  }
  return { drawn, skipped }
}
