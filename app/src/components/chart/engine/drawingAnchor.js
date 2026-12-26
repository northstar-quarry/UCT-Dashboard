// app/src/components/chart/engine/drawingAnchor.js
//
// ⭐⭐ (2026-12-12, lane V; style_heavy-028) A PANE THAT HOLDS ONLY DRAWINGS HAS A PRICE SCALE OF ITS OWN.
// ⚰️ A script that draws 300 RSI segments with `bar.line` and plots nothing had an EMPTY pane: the chart gives a pane a scale
// only from a series, there was none, and its drawings were placed by the candles' scale, off the pane. Its guide levels
// (70 / 30) hang on a series too, so they were missing with it.
// So such an indicator keeps one series that draws nothing. Its scale fits the drawings in view, as a plotted line's scale
// fits the line: it follows a pan and a zoom, a member's own drag of the axis is left alone, and a live bar moves it only
// when a drawing really leaves the range. An indicator with a plotted series never gets one.
// The binder owns them (`binder.js::syncDrawingAnchors`) and makes the series: this holds what they are told and when.

/** One value is a range the chart cannot show: a little room around it. */
const roomy = ({ min, max }) => (min === max ? { min: min - (Math.abs(min) * 0.01 || 1), max: max + (Math.abs(max) * 0.01 || 1) } : { min, max })

/**
 * The lowest and highest value of the drawings in view, or null when there is none. What stands on the price chart
 * (`overlay`) and a label with no price of its own are not in this pane's range.
 * @param toX  `(time) => pixel|null`
 */
export function drawingsRange(state, toX, width) {
  if (!state) return null
  let min = Infinity
  let max = -Infinity
  const take = (xs, ys, left = false, right = false) => {
    const at = xs.map(toX).filter((x) => x !== null && Number.isFinite(x))
    if (!at.length || (Math.max(...at) < 0 && !right) || (Math.min(...at) > width && !left)) return
    for (const y of ys) if (Number.isFinite(y)) { if (y < min) min = y; if (y > max) max = y }
  }
  const reach = (o, side) => o.extend === side || o.extend === 'both'
  for (const o of state.lines || []) if (!o.overlay) take([o.x1, o.x2], [o.y1, o.y2], reach(o, 'left'), reach(o, 'right'))
  for (const o of state.boxes || []) if (!o.overlay) take([o.left, o.right], [o.top, o.bottom], reach(o, 'left'), reach(o, 'right'))
  for (const o of state.labels || []) if (!o.overlay && o.y !== null) take([o.x], [o.y])
  for (const o of state.polylines || []) if (!o.overlay) take((o.points || []).map((p) => p.x), (o.points || []).map((p) => p.y))
  return min <= max ? roomy({ min, max }) : null
}

// ⭐⭐ (2026-12-17, dev asks K019, K020: "the price scale does not fit the drawn channel, so the upper line runs off the top
// of the pane and behind the toolbar") THE PRICE CHART FITS WHAT A SCRIPT DRAWS NEAR PRICE.
// ⚰️ On the price chart the scale was the candles' alone: a channel's upper line, a projection, a target above the last
// high left the pane while the candles sat in the middle of it. A pane of its own already fits its drawings (above).
// ⛔ NEAR PRICE ONLY. A level 30% away must not squash the candles into a strip, so a drawing counts only where it lies
// within `reach` of the candles' own range in view (half of it, above and below); a line that leaves that band on its
// way counts up to the band's edge, and one wholly outside it does not count at all.
// ⛔ ONLY THE PART IN VIEW. A trend line's far anchor is no reason to move the scale: each line, box and path is cut to
// the bars in view (by BAR POSITION: the chart spaces bars evenly, and an end past the newest bar has no time slot).
// ⭐⭐ (2026-12-17, dev ask K012 on the live build: "old open gaps far below price stretch the price scale (down to 200),
// which squashes the candles into the top half of the pane") IT MUST COME CLOSE TO PRICE TO COUNT AT ALL. Two numbers:
//   NEAR_PRICE_TOUCH  a drawing counts only if some part of it in view lies within a tenth of the candles' range of the
//                     candles (a channel's line starts at a swing; a zone 40% below price never comes close);
//   NEAR_PRICE_REACH  how far a drawing that does count may carry the scale: half the candles' range (a steep channel's
//                     projection, measured on K020: a fifth cut it off again).
export const NEAR_PRICE_REACH = 0.5
// (a tenth, measured on K012: at a fifth a zone 17 points under candles spanning 96 still counted and took a fifth of the pane)
export const NEAR_PRICE_TOUCH = 0.1
//   NEAR_PRICE_BAND_REACH  how far a script LINE that rides with price may carry the scale: the candles' whole range
//   NEAR_PRICE_BAND_STEP   ...if no bar-to-bar step of it in view is over a quarter of that range (it never jumps)
export const NEAR_PRICE_BAND_REACH = 1
export const NEAR_PRICE_BAND_STEP = 0.25
//   NEAR_PRICE_PCT  a script LINE within this fraction of price is near whatever the candles' range in view. (2026-12-20, drive
//                   HL1220 multi_timeframe-D005 / ambiguous_clarify-D007: on a 5-minute chart the candles in view spanned
//                   ~9 points, so yesterday's S1 2.5% under price was "1.8 ranges away" and drawn off the pane; TradingView
//                   and Deepvue fit it. A level 30% away, a cumulative line, are still far.)
export const NEAR_PRICE_PCT = 0.03

/**
 * ⭐⭐ (2026-12-25, member census: one level, drawn two ways, was on the scale one way and off it the other) HOW FAR FROM THE
 * CANDLES IN VIEW A SCRIPT'S LINE MAY LIE AND STILL JOIN THEIR SCALE. THE ONE AUTHORITY: every rule in this file reads its
 * ranges here, and so does any other module that must say whether a level will be on the scale.
 *   level    a flat DRAWING (a horizontal bar.line or line.new, a label at its price): within NEAR_PRICE_PCT of price it
 *            joins as a plotted line does, whatever that leaves the candles. Beyond it a drawing keeps its own limit
 *            (`drawingsRangeWithRoom`: the candles keep half of the pane; `drawingsRangeNearPrice`: a tenth of the candles).
 *   line     a plotted line: the wider of `reach` of the candles' range and NEAR_PRICE_PCT of price
 *   riding   a plotted line that never jumps: the candles' whole range (NEAR_PRICE_BAND_REACH). A flat plotted line is one.
 * @param candles  `{min, max}` of the candles in view
 * @returns {{level:{min,max}, line:{min,max}, riding:{min,max}}|null} the ranges a value must lie in, or null without candles
 */
export function nearPriceBands(candles, reach = NEAR_PRICE_REACH) {
  if (!candles || !(Number.isFinite(candles.min) && Number.isFinite(candles.max) && candles.max > candles.min)) return null
  const span = candles.max - candles.min
  const pct = Math.abs((candles.max + candles.min) / 2) * NEAR_PRICE_PCT
  const wider = (room) => ({ min: candles.min - room, max: candles.max + room })
  return { level: wider(pct), line: wider(Math.max(span * reach, pct)), riding: wider(span * Math.max(reach, NEAR_PRICE_BAND_REACH)) }
}
const within = (range, lo, hi) => lo >= range.min && hi <= range.max
/** Is this part of a picture a level: one value all along it (a path is judged whole, never by one flat stretch). */
const flat = (kind, ya, yb) => kind !== 'path' && ya === yb

/**
 * @param state    the layer's render state (`objectRenderState.toRenderState`)
 * @param from,to  the bar positions in view (the time scale's logical range; fractions are fine)
 * @param candles  `{min, max}`: the lowest low and highest high of the candles in view
 * @returns {{min:number,max:number}|null} the part of the drawings near price, or null when none is
 */
export function drawingsRangeNearPrice(state, from, to, candles, reach = NEAR_PRICE_REACH) {
  const near = nearPriceBands(candles)
  if (!near) return null
  const room = (candles.max - candles.min) * reach
  const lo = candles.min - room
  const hi = candles.max + room
  let min = Infinity
  let max = -Infinity
  const touch = (candles.max - candles.min) * NEAR_PRICE_TOUCH
  const band = (ya, yb, o, kind) => {
    if (!Number.isFinite(ya) || !Number.isFinite(yb)) return
    // (2026-12-25) a level near price joins at its own value, as the same level plotted does
    if (flat(kind, ya, yb) && within(near.level, ya, ya)) { if (ya < min) min = ya; if (ya > max) max = ya; return }
    if ((ya > hi && yb > hi) || (ya < lo && yb < lo)) return
    // (its nearest point to the candles: nothing counts that stays further off than `touch`)
    if (Math.min(ya, yb) > candles.max + touch || Math.max(ya, yb) < candles.min - touch) return
    for (const y of [ya, yb]) { const c = Math.min(hi, Math.max(lo, y)); if (c < min) min = c; if (c > max) max = c }
  }
  eachPartInView(state, from, to, band)
  return min <= max ? { min, max } : null
}

/** Each straight part of a picture that is in view, as `band(value, value, drawing, kind)`: a line, box or path cut to the
 *  bars in view (by bar position), and a label's own point. What stands on another chart's price is not in it. */
function eachPartInView(state, from, to, band) {
  if (!state || !(Number.isFinite(from) && Number.isFinite(to) && to > from)) return
  const bar = (b) => (Number.isInteger(b) ? b : null)
  // one straight piece from (ba, ya) to (bb, yb), cut to the bars in view
  const piece = (o, kind, ba, ya, bb, yb, left = false, right = false) => {
    if (ba === null || bb === null) return
    if (ba > bb) { [ba, bb] = [bb, ba]; [ya, yb] = [yb, ya]; [left, right] = [right, left] }
    const at = (b) => (bb === ba ? ya : ya + ((b - ba) * (yb - ya)) / (bb - ba))
    const a = left ? from : Math.max(ba, from)
    const b = right ? to : Math.min(bb, to)
    if (a > b) return
    if (bb === ba) { band(ya, yb, o, kind); return }
    band(at(a), at(b), o, kind)
  }
  const reach2 = (o, side) => o.extend === side || o.extend === 'both'
  for (const o of state.lines || []) if (!o.overlay) piece(o, 'line', bar(o.bx1), o.y1, bar(o.bx2), o.y2, reach2(o, 'left'), reach2(o, 'right'))
  for (const o of state.boxes || []) {
    if (o.overlay) continue
    const [bl, br] = [bar(o.bleft), bar(o.bright)]
    if (bl === null || br === null) continue
    const a = reach2(o, 'left') ? from : Math.max(Math.min(bl, br), from)
    const b = reach2(o, 'right') ? to : Math.min(Math.max(bl, br), to)
    if (a <= b) band(o.top, o.bottom, o, 'box')
  }
  for (const o of state.labels || []) {
    if (o.overlay || o.y === null || bar(o.bx) === null) continue
    if (o.bx >= from && o.bx <= to) band(o.y, o.y, o, 'label')
  }
  for (const o of state.polylines || []) {
    if (o.overlay) continue
    const pts = o.points || []
    for (let i = 1; i < pts.length; i += 1) piece(o, 'path', bar(pts[i - 1].bx), pts[i - 1].y, bar(pts[i].bx), pts[i].y)
  }
}

// ⭐⭐ (2026-12-22, dev ask N757: a ladder of levels at 399 to 443 over a price axis that ended at 375, so the member saw
// nothing at all) WHAT A SCRIPT WRITTEN FOR THIS CHART DRAWS ON THE PRICE CHART JOINS ITS SCALE, near price or not, and
// THE CANDLES KEEP HALF OF THE PANE'S HEIGHT. The drawings nearest to price are taken first; one that would leave the
// candles less is left out whole. Pine and Deepvue scripts keep the near-price rule above.
export const CANDLES_KEEP = 0.5
// ⛔ NO JUMPING AT THE LIMIT. A pan or a tick moves the candles' range a little each frame, and a drawing right at the
// limit would come and go with it. So one that was left out comes back only when the candles would keep a little more.
export const CANDLES_KEEP_TO_REJOIN = 0.55
// ⭐ (2026-12-25) A LEVEL WITHIN 3% OF PRICE IS NOT UNDER THAT LIMIT: it joins as the same level plotted does
// (`nearPriceBands(candles).level`). One the scale holds stays until it is this much further off, so a tick at the edge
// does not take it out and bring it back.
const LEVEL_HOLD = 1.1
/** ...and of two drawings about as far from price, the one already shown is taken first (a part of the candles' range). */
const SHOWN_FIRST = 0.05

/** The script's own kind: written for this chart, in JavaScript. A Deepvue port and a Pine script are not. */
export const fitsFarDrawings = (def) => fitsLinesNearPrice(def) && def.compute.kind === 'script' && !fitsWholeLines(def)

/**
 * @param pictures  `[{id, state}]`: each such script on the price chart and its render state. Together they share the room.
 * @param candles   `{min, max}` of the candles in view
 * @param base      what the scale holds already (`candles`, and the script lines that joined it)
 * @param inner     the part of the pane's height the scale fits its range into (what its margins leave)
 * @param was       a Map the caller keeps: drawing -> was it in the scale last time. Updated here.
 * @returns {{min:number,max:number}|null} the range of the drawings that join, or null when none does
 */
export function drawingsRangeWithRoom(pictures, from, to, candles, base, inner, was = new Map()) {
  if (!candles || !(candles.max > candles.min) || !(inner > 0)) return null
  const span = candles.max - candles.min
  const bands = nearPriceBands(candles)
  if (!bands) return null
  const { level } = bands
  const stays = { min: candles.min - (candles.min - level.min) * LEVEL_HOLD, max: candles.max + (level.max - candles.max) * LEVEL_HOLD }
  const parts = new Map()
  for (const { id, state } of pictures) {
    eachPartInView(state, from, to, (ya, yb, o, kind) => {
      if (!Number.isFinite(ya) || !Number.isFinite(yb)) return
      const key = `${id}|${kind}|${o.id}`
      const p = parts.get(key) || { key, kind, min: Infinity, max: -Infinity }
      p.min = Math.min(p.min, ya, yb)
      p.max = Math.max(p.max, ya, yb)
      parts.set(key, p)
    })
  }
  for (const key of [...was.keys()]) if (!parts.has(key)) was.delete(key)      // off the screen, or gone: judged afresh
  const past = (p) => Math.max(0, p.min - candles.max, candles.min - p.max)    // from the candles to its nearest value
  const far = (p) => Math.max(0, p.max - candles.max, candles.min - p.min)     // ...and to its furthest
  const list = [...parts.values()]
  for (const p of list) { const head = was.get(p.key) === true ? span * SHOWN_FIRST : 0; p.near = past(p) - head; p.far = far(p) - head }
  list.sort((a, b) => a.near - b.near || a.far - b.far)
  let held = base || candles
  let out = null
  for (const p of list) {
    const next = rangesTogether(held, p)
    const grows = next.max > held.max || next.min < held.min
    const keep = was.get(p.key) === false ? CANDLES_KEEP_TO_REJOIN : CANDLES_KEEP
    const joins = !grows || (span * inner) / (next.max - next.min) >= keep
      || (flat(p.kind, p.min, p.max) && within(was.get(p.key) === true ? stays : level, p.min, p.max))
    was.set(p.key, joins)
    if (joins) { held = next; out = rangesTogether(out, { min: p.min, max: p.max }) }
  }
  return out
}

/** Is this price scale held by hand? The chart holds a member's own range through the candles' provider: asked with a
 *  range nothing could widen, it answers with another one. */
export function priceRangeHeld(candleSeries) {
  let o = null
  try { o = candleSeries && candleSeries.options() } catch { return false }
  if (!o || typeof o.autoscaleInfoProvider !== 'function') return false
  const all = { minValue: -1e15, maxValue: 1e15 }
  let r = null
  try { r = (o.autoscaleInfoProvider(() => ({ priceRange: { ...all } })) || {}).priceRange } catch { return false }
  return !!r && (r.minValue !== all.minValue || r.maxValue !== all.maxValue)
}

/**
 * ⭐⭐ (2026-12-19, plan C1: ONE price-scale policy for every created indicator) Whose plotted LINES join the near-price
 * fit: a JavaScript script (`compute.kind: 'script'`) AND a Pine script (`'runtime'`). Until now Pine was left out, so a
 * Pine band (the same ATR% cloud written in Pine) ran under the toolbar where its JavaScript twin fit. Built-ins keep
 * their own place on the scale (their overlays are guests, `placement.AUTOSCALE_MODES`).
 */
export const PRICE_FIT_LINE_KINDS = Object.freeze(['script', 'runtime'])
export function fitsLinesNearPrice(def) {
  const kind = def && def.compute && def.compute.kind
  return PRICE_FIT_LINE_KINDS.includes(kind)
}

/**
 * ⭐⭐ (2026-12-20, owner's ruling: a pasted Deepvue indicator "looks the same") A DEEPVUE INDICATOR RUN BY UCT'S DEEPVUE
 * LAYER FITS EVERY LINE IT DRAWS, AS DEEPVUE DOES. Measured: the owner's ATR% cloud on AMD 5m, Deepvue's scale ran 420 to 820
 * to hold the 7X..13X levels while the candles sat near 215; UCT's near-price rule (which never squashes the candles for a
 * far line) left the cloud off the pane. Only a Deepvue port is fitted whole; every other script keeps the near-price
 * rule. The port is known by the layer's own registration, written by `script_server_lane.port_deepvue`
 * (`tests/test_deepvue_port_fit_mark.py` holds the server's port to this mark).
 */
export const DEEPVUE_PORT_MARK = /\bindicator\(\s*deepvue\(/
export function fitsWholeLines(def) {
  const c = def && def.compute
  return !!c && c.kind === 'script' && typeof c.source === 'string' && DEEPVUE_PORT_MARK.test(c.source)
}
/** Does a box write its text in the part of it on screen (`objectCanvas.js`): the chart's own scripts', whatever their label
 *  spacing. ⛔ Never a Pine script's, nor a pasted Deepvue indicator's: theirs stands where those charts stand it. */
export const boxTextInView = (def) => !!(def && def.compute && def.compute.kind === 'script') && !fitsWholeLines(def)

/**
 * ⭐⭐ (2026-12-19, eleven grader notes: L012, L026, M029, J023, K029 and others, "the price scale does not stretch to include
 * the build's levels, so two of the four lines are off screen") THE LINES A SCRIPT PLOTS ON THE PRICE CHART, NEAR PRICE.
 * A script's plotted line takes no part in the candles' scale (`placement`: a guest never stretches it), so a previous-day
 * level or a stop a little outside the candles' range was drawn off the pane.
 * ⛔ THE WHOLE LINE IN VIEW MUST LIE NEAR PRICE (within `reach` of the candles' range, above and below). One that leaves
 * that band anywhere in view (a cumulative line, a level 30% away, a stop that plunges) counts for nothing: the candles are
 * never squashed for it.
 * @param columns  per-bar value arrays (NaN / null where blank), each as long as the bars
 * @returns {{min:number,max:number}|null}
 */
export function linesRangeNearPrice(columns, from, to, candles, reach = NEAR_PRICE_REACH, { whole = false } = {}) {
  if (!Array.isArray(columns) || !columns.length || !candles) return null
  if (!(Number.isFinite(from) && Number.isFinite(to) && to > from)) return null
  const bands = nearPriceBands(candles, reach)
  if (!bands) return null
  const span = candles.max - candles.min
  // ⭐⭐ (2026-12-19, the owner's ATR% cloud vs Deepvue: the 13X line and its label ran under the toolbar) A LINE THAT RIDES
  // WITH PRICE MAY CARRY THE SCALE FURTHER: a band or cloud drawn as multiples of a volatility (7 to 13 ATRs over an
  // average) lies 0.5 to 0.8 of the candles' range above them, and Deepvue and TradingView fit it whole. It counts out to
  // NEAR_PRICE_BAND_REACH when it never jumps (no bar-to-bar step over NEAR_PRICE_BAND_STEP of the range): a cumulative
  // line is still far, a level 30% away still beyond the band, and a stop that plunges still jumps.
  const stepMax = span * NEAR_PRICE_BAND_STEP
  let min = Infinity
  let max = -Infinity
  for (const col of columns) {
    if (!col || !col.length) continue
    const a = Math.max(0, Math.floor(from))
    const b = Math.min(col.length - 1, Math.ceil(to))
    let cmin = Infinity
    let cmax = -Infinity
    let step = 0
    let prev = null
    for (let i = a; i <= b; i += 1) {
      const v = col[i]
      if (!Number.isFinite(v)) { prev = null; continue }
      if (v < cmin) cmin = v
      if (v > cmax) cmax = v
      if (prev !== null && Math.abs(v - prev) > step) step = Math.abs(v - prev)
      prev = v
    }
    if (cmin > cmax) continue
    const near = within(bands.line, cmin, cmax)
    const rides = within(bands.riding, cmin, cmax) && step <= stepMax
    if (!whole && !near && !rides) continue      // a Deepvue port's lines all count (`fitsWholeLines`)
    if (cmin < min) min = cmin
    if (cmax > max) max = cmax
  }
  return min <= max ? { min, max } : null
}

/** Both ranges as one (either may be null). */
export const rangesTogether = (a, b) => (!a ? b || null : !b ? a : { min: Math.min(a.min, b.min), max: Math.max(a.max, b.max) })

/** The lowest low and highest high of the bars in view (`{h, l}` rows), or null. */
export function candlesInView(bars, from, to) {
  if (!Array.isArray(bars) || !bars.length || !(Number.isFinite(from) && Number.isFinite(to))) return null
  const a = Math.max(0, Math.floor(from))
  const b = Math.min(bars.length - 1, Math.ceil(to))
  let min = Infinity
  let max = -Infinity
  for (let i = a; i <= b; i += 1) {
    const r = bars[i]
    if (!r) continue
    if (Number.isFinite(r.l) && r.l < min) min = r.l
    if (Number.isFinite(r.h) && r.h > max) max = r.h
  }
  return min < max ? { min, max } : null
}

/** Does this picture stand on a pane's scale at all? (A dashboard's tables do not.) */
export const needsScale = (state) => !!state && ['lines', 'boxes', 'labels', 'polylines']
  .some((k) => (state[k] || []).some((o) => !o.overlay && (k !== 'labels' || o.y !== null)))

/** The options of a series that draws nothing and whose scale is `rangeOf`'s. */
export const anchorOptions = (rangeOf, scaleId) => ({
  color: 'rgba(0, 0, 0, 0)', lineVisible: false, pointMarkersVisible: false, crosshairMarkerVisible: false,
  lastValueVisible: false, priceLineVisible: false, priceScaleId: scaleId || 'right',
  autoscaleInfoProvider: () => {
    const r = rangeOf()
    return r ? { priceRange: { minValue: r.min, maxValue: r.max } } : null
  },
})
