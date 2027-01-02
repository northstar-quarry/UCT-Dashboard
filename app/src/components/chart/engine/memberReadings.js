// app/src/components/chart/engine/memberReadings.js
//
// ⭐⭐ (2026-12-12, lane V; the 300 round: pine_edit-001, house_gallery-002, drawing_set-010, lane_specific-004) A VALUE IS SHOWN
// ONLY WHERE IT MEANS SOMETHING. A plot that declares `legend` prints a number in the legend and tags it on the axis. Every
// plot a member's indicator has was given one, so the legend read "0.00" for a buy arrow that had not fired, a price beside no
// line for a helper drawn fully transparent, and "39261764.50" for a volume.
//   · a glyph above or below its bar, or one driven by a yes/no, is an event: it has no value to read;
//   · a line nobody can see has none either;
//   · values in the millions are read in millions (`readsInMillions`), in the legend and on the axis alike;
//   · values that never reach a tenth are read with the decimals they need (`smallFormatOf`), in both too.
// The first two are decided where a definition is INSTALLED, as `jsLane/scriptReadings.js` does, so saved indicators read the
// same and no stored document changes. ⛔ Members' indicators only: UCT's own say what they mean to.
import { outputTypeOf, isTruthType } from './outputType'

const isGlyph = (p) => p.style === 'markers' && !!p.marker && typeof p.marker === 'object' && !Array.isArray(p.marker)
const isEvent = (def, p) => {
  if (!isGlyph(p)) return false
  if ((p.marker.position || 'aboveBar') !== 'inBar') return true
  try { return isTruthType(outputTypeOf(def, p.key).type) } catch { return false }
}
const CLEAR = /^(transparent|#[0-9a-f]{6}00|#[0-9a-f]{3}0|rgba\([^)]*,\s*0(\.0+)?\s*\))$/i
/** One colour for every bar, and it is no colour. (A colour by bar may show on the next one.)
 *  ⛔ (2026-12-13) AND NOT A COLOUR THE MEMBER PICKS. An input's colour (`$color`) reads a value (the rail says so), and the install
 *  resolves `$color` to the input's DEFAULT and keeps the binding in `$refs.color`: Uncharted Clouds' Fast MA defaults to white at
 *  100% transparency, so it lost its value for every member, also one who had coloured it in, and the owner's one-row rail went red. */
const isUnseen = (p) => p.colorMode === undefined && !(p.$refs && p.$refs.color) && typeof p.color === 'string'
  && CLEAR.test(p.color.trim())

const says = (def, p) => !!p && !!p.legend && p.hidden !== true && !isEvent(def, p) && !isUnseen(p)
const silent = (def, p) => !!p && !!p.legend && p.hidden !== true && !says(def, p)
const made = new WeakMap()

/** `def` with a legend only on the plots whose value reads: the same object when nothing changes, one answer per object. */
export function withMeaningfulReadings(def) {
  if (!def || !String(def.id).startsWith('u_') || !Array.isArray(def.plots) || !def.plots.some((p) => silent(def, p))) return def
  if (!made.has(def)) {
    made.set(def, { ...def, plots: def.plots.map((p) => {
      if (!silent(def, p)) return p
      const { legend: _legend, ...rest } = p
      return rest
    }) })
  }
  return made.get(def)
}

const MILLION = 1e6
const big = new WeakMap()
const reachesMillions = (column) => {
  if (!column || typeof column !== 'object') return false
  if (!big.has(column)) {
    let yes = false
    for (let i = column.length - 1; i >= 0 && !yes; i -= 1) yes = Math.abs(column[i]) >= MILLION
    big.set(column, yes)
  }
  return big.get(column)
}
/** Does this plot of a member's indicator read in K / M / B: its values reach a million, in a pane of its own (a price is
 *  always said in full), and neither its author nor the member chose a format. */
export const readsInMillions = (def, plot, column, onPrice) => !onPrice && !!def && String(def.id).startsWith('u_') && !!plot
  && plot.valueFormat === undefined && !(plot.legend && (plot.legend.compact !== undefined || plot.legend.percent !== undefined))
  && reachesMillions(column)

const SMALL = 0.1
const SMALL_DECIMALS_MAX = 8
const SMALL_FORMATS = new Map()
const smallest = new WeakMap()
/** The decimals that show three figures of this column's largest value, or 0 when it reaches a tenth (or holds nothing). */
const decimalsNeeded = (column) => {
  if (!column || typeof column !== 'object') return 0
  if (!smallest.has(column)) {
    let top = 0
    for (let i = column.length - 1; i >= 0 && top < SMALL; i -= 1) { const v = Math.abs(column[i]); if (v > top) top = v }
    smallest.set(column, top > 0 && top < SMALL ? Math.min(SMALL_DECIMALS_MAX, Math.ceil(-Math.log10(top)) + 2) : 0)
  }
  return smallest.get(column)
}
/** ⭐ (2027-01-01, volume-009: an ease of movement read "0.00" in the legend, on the axis and on its tag, whatever it did) THE AXIS
 *  FORMAT OF A PLOT WHOSE VALUES NEVER REACH A TENTH, of a member's indicator, where nobody chose a format or its decimals; else
 *  null. One frozen object per number of decimals: its `precision` is what the legend prints with (`binder`, `readout`). */
export function smallFormatOf(def, plot, column, onPrice) {
  if (onPrice || !def || !String(def.id).startsWith('u_') || !plot || plot.valueFormat !== undefined || plot.precision !== undefined) return null
  const l = plot.legend || {}
  if (l.compact !== undefined || l.percent !== undefined || (l.decimals !== undefined && l.decimals !== 2)) return null
  const d = decimalsNeeded(column)
  if (!d) return null
  if (!SMALL_FORMATS.has(d)) SMALL_FORMATS.set(d, Object.freeze({ type: 'price', precision: d, minMove: Number(`1e-${d}`) }))
  return SMALL_FORMATS.get(d)
}
/** The decimals of a format `smallFormatOf` made, else null. */
export const smallDecimalsOf = (format) => (format && SMALL_FORMATS.get(format.precision) === format ? format.precision : null)

const steady = new WeakMap()
/** ⭐ (2027-01-01, picture-006: "0" beside the momentum's value, and "0.00" on the axis, for a squeeze's row of dots) DOTS THAT ALL
 *  SIT ON ONE LEVEL are a row of lights: what they say is their colour, and the level they were put at is no reading. Of a
 *  member's own indicator, drawn as a dot per bar, with more than one dot. */
export function isRowOfDots(def, plot, column) {
  if (!def || !String(def.id).startsWith('u_') || !plot || plot.style !== 'markers' || plot.marker) return false
  if (!column || typeof column !== 'object') return false
  if (!steady.has(column)) {
    let at = null
    let n = 0
    for (let i = 0; i < column.length; i += 1) {
      const v = column[i]
      if (!Number.isFinite(v)) continue
      if (at !== null && v !== at) { n = 0; break }
      at = v; n += 1
    }
    steady.set(column, n > 1)
  }
  return steady.get(column)
}

/** The axis' own K / M / B. */
export const MILLIONS_FORMAT = Object.freeze({ type: 'volume', precision: 2, minMove: 0.01 })
