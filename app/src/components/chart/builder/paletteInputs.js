// app/src/components/chart/builder/paletteInputs.js
//
// ─── ⭐⭐ (2026-12-12, dev set A, fix lane U) EACH COLOUR STATE IS A SETTING ─────────────────────────────────────
//
// ⚰️ "Orange above 7, red above 10" was stored as a literal `colorPalette`, so no colour the chart drew could be changed
// in the settings, while the settings listed a gold `Color` nothing drew and a colour for the hidden `ext_cs` column.
// Now each entry is a reference to its own colour input (`colorPalette: ['$colorState1', ...]`), named by its condition.
//
// THE ROW MODEL HOLDS LITERALS. `colorPalette` on a row is always colours; `paletteInputs: {labels, full}` beside it says
// the document stores them as inputs. `full`: the palette colours every bar (it has an "otherwise" entry), so the line's
// own colour is never drawn and is not a setting. Without one, a bar in no state wears the line's own colour: it stays.
//
// ⛔ THE READ FALLBACK. A document saved before this holds literal colours and its old inputs. It reads with no
// `paletteInputs`, so it is rebuilt byte for byte and keeps every saved setting; it takes the new shape only when a
// change sets its colour states again. (A rebuilt `inputs[]` that differed would refuse the whole document:
// `model.js` BLOCKING_TOP.) Labels are read back as stored for the same reason, never re-worded on read.

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const refKey = (v) => (typeof v === 'string' && v.startsWith('$') && v.length > 1 ? v.slice(1) : null)

/** The input key of palette entry `n` (0-based) of the row at `index`. */
export const paletteInputKey = (row, index, n) => `${index === 0 ? 'colorState' : `${row.key}ColorState`}${n + 1}`

/** Does this row store its palette as inputs? */
export const hasPaletteInputs = (row) => !!(row && Array.isArray(row.colorPalette) && isObj(row.paletteInputs)
  && Array.isArray(row.paletteInputs.labels) && row.paletteInputs.labels.length === row.colorPalette.length)

/** The colour inputs of a row's states, in order; [] when it stores none. */
export function paletteInputsOf(row, index) {
  if (!hasPaletteInputs(row)) return []
  return row.colorPalette.map((color, n) => ({
    key: paletteInputKey(row, index, n), type: 'color', label: row.paletteInputs.labels[n], default: color,
  }))
}

/** A stored plot's palette as colours: every `$key` read off its input's default. Literal entries are returned as they are. */
export function paletteColours(plot, inputs) {
  const pal = plot && plot.colorPalette
  if (!Array.isArray(pal)) return pal
  const byKey = new Map((Array.isArray(inputs) ? inputs : []).map((s) => [s && s.key, s]))
  return pal.map((v) => {
    const spec = refKey(v) && byKey.get(refKey(v))
    return spec && typeof spec.default === 'string' ? spec.default : v
  })
}

/** The row fields a stored plot with palette inputs restores to; {} for a literal palette (the read fallback). */
export function paletteRowFields(plot, inputs) {
  const pal = plot && plot.colorPalette
  if (!Array.isArray(pal) || !pal.length) return {}
  const byKey = new Map((Array.isArray(inputs) ? inputs : []).map((s) => [s && s.key, s]))
  // the read fallback: a literal entry, or a name no input declares, is not this shape
  if (!pal.every((v) => byKey.has(refKey(v)))) return {}
  const full = !refKey(plot.color)
  return {
    colorPalette: paletteColours(plot, inputs),
    paletteInputs: { labels: pal.map((v) => String(byKey.get(refKey(v)).label || refKey(v))), full },
    ...(full && typeof plot.color === 'string' ? { color: plot.color } : {}),
  }
}

/** A hidden colour-rule column stored with no settings of its own (a literal colour and width). */
export const isSettinglessColumn = (plot) => !!(plot && plot.hidden === true && typeof plot.color === 'string'
  && !refKey(plot.color) && Number.isFinite(plot.width))
