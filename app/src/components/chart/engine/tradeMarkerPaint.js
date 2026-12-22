// app/src/components/chart/engine/tradeMarkerPaint.js
//
// ─── ⭐⭐ MK-LOOK — HOW TRADINGVIEW DRAWS A STRATEGY'S TRADE MARKERS, PINNED TO THE CAPTURE ─────────────
//
// Every number here was read off TradingView's own strategy-orders view on 2026-12-10
// (`docs/pine/evidence/2026-12-10-mk-look-markers/EVIDENCE.md`; `tools/vendor_harness/tv_capture.js`
// `readStrategyMarkers` -> `provenance.markers` of the three captures named in `MARKER_LOOK.captures`):
// the palette the view's renderer builds (`palette.entry` / `palette.exit`), and per order the bucket, the
// side, the anchor (`tipAt`), the stacking offset (`stackPx`), the label and the signed size.
//
//   - ONE MARKER PER FILLED ORDER. A reversal is one order (one marker, the summed size); two orders on one bar
//     and side are two markers, the second pushed out by the first's height: arrow margin 11 + arrow 15 + the
//     exit's 2 px base bar + the text block 33 (7 + 12 + 2 + 12) = 61 px (`XA` / `XB`, both captures).
//   - SHAPE by side: a buy is an up arrow below the bar, a sell a down arrow above it. 10 px wide, 15 px tall
//     (tail 2 x 10). An EXIT carries a 2 px bar across its base. A separate 5 px triangle marks the fill price.
//   - COLOUR by bucket: entry buy #2962FF, entry sell #FF1744, every exit #D500F9 (whatever its side).
//     Outlined in the chart's background colour.
//   - PLACE: the tip 11 px beyond the bar's LOW (buy) or HIGH (sell), never at the fill price.
//   - TEXT: 12 px, line spacing 2, 7 px from the arrow: the label then the size below the bar; ABOVE the bar
//     the size is the top line and the label is nearest the arrow. Black on a light background.
//   - HIDDEN TEXT: both lines are hidden when the bar spacing is under 10 px AND 20 px per marker is wider
//     than the pane (`_labelAndQtyVisibility`; w9-mk1 at bar spacing 2.5 reads [false, false]).
//
// ⛔ NOT WITNESSED, AND SO NOT GUESSED:
//   - the label colour on a DARK background (TradingView swaps it by the background's brightness; the
//     capture ran on white). On a background that is not light, the text is not drawn (arrows only, as
//     TradingView itself shows a crowded chart) and the painter counts it (`textWithheld`).
//   - the stacking step of a hidden-text stack: the measured step (61) includes the text block, and the
//     stand-in that measured it ran with the text shown. A hidden-text stack keeps the measured step.
//
// Pure: no DOM, no chart. `paintTradeMarkers` draws onto a 2D context through a coordinate mapping, so the
// render rail draws through exactly this function.

export const MARKER_LOOK = Object.freeze({
  colour: Object.freeze({ entryBuy: '#2962FF', entrySell: '#FF1744', exit: '#D500F9' }),
  arrow: Object.freeze({ vMargin: 11, width: 10, height: 15, tailWidth: 2, tailHeight: 10 }),
  exitLineWidth: 2,
  priceArrow: Object.freeze({ width: 5 }),
  text: Object.freeze({
    vMargin: 7, fontSize: 12, lineSpacing: 2, lightInk: '#000000',
    font: "-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif",
  }),
  crowd: Object.freeze({ minBarSpacing: 10, pxPerMarker: 20 }),
  captures: Object.freeze([
    'w9-mk1-markers-rddt-1d-2026-12-10',
    'mk-look-markers-all-rddt-1d-2026-12-10',
    'mk-look-markers-all-pooc-rddt-1d-2026-12-10',
  ]),
})

const L = MARKER_LOOK

/** The bucket TradingView files an order under: an entry by its side, every exit in one. */
export const bucketOf = (role, side) => (role === 'entry' ? (side === 'buy' ? 'entryBuy' : 'entrySell') : 'exit')
/** A buy sits below its bar (tip at the low), a sell above it (tip at the high). */
export const posOf = (side) => (side === 'buy' ? 'lower' : 'upper')
/** The text block's height: two 12 px lines, 2 px apart, 7 px from the arrow. */
export const TEXT_BLOCK_PX = L.text.vMargin + 2 * L.text.fontSize + L.text.lineSpacing
/** One marker's height as stacked: the arrow's margin, the arrow, an exit's base bar, the text block. */
export const markerHeightPx = (role) => L.arrow.vMargin + L.arrow.height + (role === 'exit' ? L.exitLineWidth : 0)
  + TEXT_BLOCK_PX

/**
 * The stacking offset of each marker (px, screen sense: negative is up), by bar and side, in order sequence.
 * The first marker on a bar's side sits at 0; each next one is pushed away from the bar by the heights of
 * those before it (the capture's `stackPx`: `XB` at -61 above the bar).
 * @param {Array<{time:number, pos:string, role:string}>} markers  in order sequence
 * @returns {number[]}
 */
export function stackOffsets(markers) {
  const used = new Map()
  return markers.map((m) => {
    const k = `${m.time}|${m.pos}`
    const before = used.get(k) || 0
    used.set(k, before + markerHeightPx(m.role))
    return m.pos === 'upper' && before !== 0 ? -before : before
  })
}

/** TradingView's own switch: both text lines hide when the bars are close AND the markers would not fit. */
export function textHiddenAt({ barSpacing, paneWidth, count }) {
  return Number.isFinite(barSpacing) && Number.isFinite(paneWidth)
    && barSpacing < L.crowd.minBarSpacing && L.crowd.pxPerMarker * count > paneWidth
}

/** The marker's two text lines, top to bottom: below the bar the label first, above it the size first. */
export function markerLines(m) {
  return m.pos === 'upper' ? [m.qty, m.label] : [m.label, m.qty]
}

const hex = (c) => {
  const s = typeof c === 'string' ? c.trim() : ''
  let r; let g; let b
  let mm = /^#([0-9a-f]{6})/i.exec(s)
  if (mm) { r = parseInt(mm[1].slice(0, 2), 16); g = parseInt(mm[1].slice(2, 4), 16); b = parseInt(mm[1].slice(4, 6), 16) } else {
    mm = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(s)
    if (!mm) return null
    r = +mm[1]; g = +mm[2]; b = +mm[3]
  }
  return { r, g, b }
}
/** Light (the witnessed case) when the background's relative brightness is over one half. */
export function isLightBackground(bg) {
  const c = hex(bg)
  if (!c) return false
  return (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255 > 0.5
}

/**
 * Paint the markers. `items`: `{x, bx, role, side, pos, high, low, price, label, qty, stackPx}` (the render
 * state's `tradeMarkers`), or `{x, bx, blank: true}`: counted in the text switch, never drawn. `m`: `{place(item) -> x|null, priceToY, barSpacing, paneWidth, background}`.
 * @returns {{drawn:number, skipped:number, textShown:boolean, textWithheld:string|null, boxes:Array}}
 */
export function paintTradeMarkers(ctx, items, m) {
  const out = { drawn: 0, skipped: 0, textShown: false, textWithheld: null, boxes: [] }
  if (!ctx || !Array.isArray(items) || !items.length) return out
  const placed = []
  let blanks = 0
  for (const it of items) {
    const x = m.place(it)
    // a marker left out for its tie (`runtime/tradeMarkers.js`): TradingView draws it, so its text switch counts it
    if (it.blank === true) { if (Number.isFinite(x) && x >= 0 && x <= m.paneWidth) blanks += 1; continue }
    const anchor = it.pos === 'upper' ? it.high : it.low
    const ya = Number.isFinite(anchor) ? m.priceToY(anchor) : null
    if (!Number.isFinite(x) || !Number.isFinite(ya)) { out.skipped += 1; continue }
    placed.push({ it, x, ya })
  }
  const onPane = placed.filter((p) => p.x >= 0 && p.x <= m.paneWidth).length
  const hidden = textHiddenAt({ barSpacing: m.barSpacing, paneWidth: m.paneWidth, count: onPane + blanks })
  const light = isLightBackground(m.background)
  out.textShown = !hidden && light
  out.textWithheld = hidden ? null : light ? null : 'mk-look:dark-background-unwitnessed'
  const A = L.arrow
  const head = A.height - A.tailHeight
  for (const { it, x, ya } of placed) {
    const up = it.pos === 'lower'                      // a buy: below the bar, pointing up at it
    const dir = up ? 1 : -1                            // away from the bar, in screen y
    const tip = ya + dir * A.vMargin + (Number.isFinite(it.stackPx) ? it.stackPx : 0)
    const colour = L.colour[bucketOf(it.role, it.side)]
    ctx.save()
    ctx.fillStyle = colour
    if (m.background && typeof ctx.stroke === 'function') { ctx.strokeStyle = m.background; ctx.lineWidth = 1 }
    // the arrow: a head `head` px deep and `width` wide, then a tail `tailWidth` x `tailHeight`
    ctx.beginPath()
    ctx.moveTo(x, tip)
    ctx.lineTo(x + A.width / 2, tip + dir * head)
    ctx.lineTo(x + A.tailWidth / 2, tip + dir * head)
    ctx.lineTo(x + A.tailWidth / 2, tip + dir * A.height)
    ctx.lineTo(x - A.tailWidth / 2, tip + dir * A.height)
    ctx.lineTo(x - A.tailWidth / 2, tip + dir * head)
    ctx.lineTo(x - A.width / 2, tip + dir * head)
    ctx.closePath()
    if (m.background && typeof ctx.stroke === 'function') ctx.stroke()
    ctx.fill()
    let far = tip + dir * A.height
    if (it.role === 'exit') {
      // the exit's base bar, across the arrow's base
      const y0 = up ? far : far - L.exitLineWidth
      ctx.fillRect(x - A.width / 2, y0, A.width, L.exitLineWidth)
      far += dir * L.exitLineWidth
    }
    // the fill price: a small triangle beside the bar, pointing at it
    const yp = Number.isFinite(it.price) ? m.priceToY(it.price) : null
    if (Number.isFinite(yp)) {
      const w = L.priceArrow.width
      ctx.beginPath()
      ctx.moveTo(x - 1, yp)
      ctx.lineTo(x - 1 - w, yp - w / 2)
      ctx.lineTo(x - 1 - w, yp + w / 2)
      ctx.closePath()
      ctx.fill()
    }
    let top = Math.min(tip, far)
    let bottom = Math.max(tip, far)
    if (out.textShown) {
      const T = L.text
      ctx.font = `${T.fontSize}px ${T.font}`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'top'
      ctx.fillStyle = T.lightInk
      const lines = markerLines(it)
      // the block starts `vMargin` past the arrow's far end, growing away from the bar
      const blockTop = up ? far + T.vMargin : far - T.vMargin - (2 * T.fontSize + T.lineSpacing)
      lines.forEach((t, i) => {
        const y = blockTop + i * (T.fontSize + T.lineSpacing)
        if (m.background && typeof ctx.strokeText === 'function') {
          ctx.strokeStyle = m.background; ctx.lineWidth = 3; ctx.strokeText(t, x, y)
        }
        ctx.fillText(t, x, y)
      })
      top = Math.min(top, blockTop)
      bottom = Math.max(bottom, blockTop + 2 * T.fontSize + T.lineSpacing)
    }
    ctx.restore()
    out.boxes.push({ x0: x - A.width / 2, y0: top, x1: x + A.width / 2, y1: bottom })
    out.drawn += 1
  }
  return out
}
