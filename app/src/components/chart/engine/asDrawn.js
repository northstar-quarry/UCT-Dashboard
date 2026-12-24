// app/src/components/chart/engine/asDrawn.js
//
// ─── "AS DRAWN" SAYS WHAT IS DRAWN ───────────────────────────────────────────────────────────────
//
// A member asked for a smaller marker, the script set `size: 'small'`, the chart drew it small, and the settings row for it
// still read "Default": the row showed only the member's own choice, and with none stored it fell back to a word that names
// nothing. The same held for a marker's shape and place and a line's stroke, width and opacity ("As drawn").
//
// Here the no-choice option of each of those rows is given the value its author declared, so the row reads
// "As drawn: Small". ⛔ Nothing stored changes: the no-choice option keeps its value (the absent key), a member's pick
// still overrides it, and picking it again hands the output back to its author. ⛔ A value is named ONLY where the plot
// declares it; an output that declares none keeps the bare words, so the row never claims a value the chart may not draw.
// Pure: words only.

/** The size a script's signal is drawn at when it names none (equal to `jsScriptAnswer.MARKER_SIZE`, asserted in
 *  asDrawn.test.js). A script marker at exactly this size reads "Default": it is the chart's own default for a signal. */
export const SCRIPT_SIGNAL_SIZE = 1.5

/** A marker's size as its author's word (the five named sizes of the script and Pine lanes), else its multiplier. */
const SIZE_WORDS = Object.freeze({ 0.5: 'Tiny', 0.8: 'Small', 1: 'Normal', 1.5: 'Large', 2: 'Huge' })
const SHAPE_WORDS = Object.freeze({ circle: 'Circle', square: 'Square', arrowUp: 'Arrow up', arrowDown: 'Arrow down',
  triangleUp: 'Triangle up', triangleDown: 'Triangle down', diamond: 'Diamond', cross: 'Cross', xcross: 'X',
  flag: 'Flag', labelUp: 'Label up', labelDown: 'Label down' })
const POSITION_WORDS = Object.freeze({ aboveBar: 'Above bar', belowBar: 'Below bar', inBar: 'On the bar' })
const STROKES = Object.freeze(['solid', 'dashed', 'dotted'])
const LINE_SHAPED = Object.freeze(['line', 'step', 'stepline'])

/** The member's word for a marker glyph / a marker's place, or '' for one this panel has no word for. */
export const markerShapeWord = (shape) => (Object.prototype.hasOwnProperty.call(SHAPE_WORDS, shape) ? SHAPE_WORDS[shape] : '')
export const markerPositionWord = (position) => (Object.prototype.hasOwnProperty.call(POSITION_WORDS, position) ? POSITION_WORDS[position] : '')

/** The no-choice option's words: "As drawn: Small", or the bare words where the author's value is not known. */
export const asDrawnLabel = (word) => (word ? `As drawn: ${word}` : 'As drawn')

const sizeWord = (size) => (Object.prototype.hasOwnProperty.call(SIZE_WORDS, size) ? SIZE_WORDS[size] : `${Number(size.toFixed(2))}×`)

/**
 * The one size every dot output of a definition is declared at, in words, or '' when there is none to name: an output that
 * declares no size, outputs at different sizes, or a script's signal at the chart's default for one.
 * @param {object[]} dots the definition's dot outputs (`instanceControls.dotPlotsOf`)
 */
export function declaredDotSizeWord(def, dots) {
  const list = Array.isArray(dots) ? dots : []
  if (!list.length) return ''
  const sizes = list.map((p) => (p && p.marker && typeof p.marker === 'object' && Number.isFinite(p.marker.size) ? p.marker.size : null))
  if (sizes.some((s) => s === null || s !== sizes[0])) return ''
  const script = !!(def && def.compute && def.compute.kind === 'script')
  if (script && sizes[0] === SCRIPT_SIGNAL_SIZE) return ''
  return sizeWord(sizes[0])
}

/**
 * The Size control's three options, `[value, label]`. Where the declared size has a name the middle one says it, and the
 * other two say what they are: steps away from it (`presentation.DOT_GLYPH_SCALE`), never sizes of their own. ⚰️ "Small"
 * beside "As drawn: Small" would be two different sizes under one word.
 * @param {ReadonlyArray} base the stored words and their plain labels (`instanceControls.DOT_SIZE_OPTIONS`)
 */
export function dotSizeOptions(base, def, dots) {
  const word = declaredDotSizeWord(def, dots)
  if (!word) return base
  const step = { small: 'Smaller', large: 'Larger' }
  return base.map(([v, l]) => [v, v === 'medium' ? asDrawnLabel(word) : (step[v] || l)])
}

/** The glyph one marker output is declared with, in words ('' when it names none this panel has a word for). */
export function declaredShapeWord(plot) {
  return plot && plot.marker && typeof plot.marker === 'object' ? markerShapeWord(plot.marker.shape) : ''
}

/** Where one marker output is declared to stand, in words. '' for a marker at a price or at the pane's edge: neither is
 *  one of the three places this row offers, so naming the nearest would be a different place from the one drawn. */
export function declaredPositionWord(plot) {
  const m = plot && plot.marker && typeof plot.marker === 'object' ? plot.marker : null
  if (!m || m.at !== undefined || m.positionApprox === true) return ''
  return markerPositionWord(m.position)
}

const lineShaped = (plot) => !!plot && (plot.style === undefined || LINE_SHAPED.includes(plot.style))

/** The stroke one line output is declared with ("Dashed"), '' when it declares none. */
export function declaredLineStyleWord(plot) {
  if (!lineShaped(plot) || !STROKES.includes(plot.lineStyle)) return ''
  return plot.lineStyle[0].toUpperCase() + plot.lineStyle.slice(1)
}

/** The width one line output is declared at ("3px"), '' when it declares none or is not declared as a line. */
export function declaredLineWidthWord(plot) {
  if (!lineShaped(plot) || typeof plot.width !== 'number' || !Number.isFinite(plot.width) || plot.width <= 0) return ''
  return `${Number(plot.width.toFixed(2))}px`
}

/** The opacity one output is declared at ("50%"), '' when it declares none. */
export function declaredOpacityWord(plot) {
  const o = plot ? plot.opacity : undefined
  if (typeof o !== 'number' || !Number.isFinite(o) || o < 0 || o > 1) return ''
  return `${Math.round(o * 100)}%`
}
