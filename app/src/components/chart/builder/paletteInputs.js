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

/** The colours a rule draws a line in, in order: a state palette, or a two-colour rule's up and down. Else null. */
export const ruleColoursOf = (x) => (!x || !x.colorMode ? null
  : Array.isArray(x.colorPalette) ? x.colorPalette
    : typeof x.colorUp === 'string' && typeof x.colorDown === 'string' ? [x.colorUp, x.colorDown] : null)

/** Does this row store its rule's colours as inputs? */
export const hasPaletteInputs = (row) => !!(row && isObj(row.paletteInputs) && Array.isArray(row.paletteInputs.labels)
  && ruleColoursOf(row) && row.paletteInputs.labels.length === ruleColoursOf(row).length)

/** The colour inputs of a row's states, in order; [] when it stores none. */
export function paletteInputsOf(row, index) {
  if (!hasPaletteInputs(row)) return []
  return ruleColoursOf(row).map((color, n) => ({
    key: paletteInputKey(row, index, n), type: 'color', label: row.paletteInputs.labels[n], default: color,
  }))
}

/** The same colours written back into the two fields' own shape. */
const asFields = (x, colours) => (Array.isArray(x.colorPalette) ? { colorPalette: colours } : { colorUp: colours[0], colorDown: colours[1] })

/** The rule fields a row is STORED with: references to its inputs, or its colours as they are. */
export const storedRuleColours = (row, index) => asFields(row, hasPaletteInputs(row)
  ? ruleColoursOf(row).map((_c, n) => `$${paletteInputKey(row, index, n)}`) : ruleColoursOf(row).slice())

/** A stored plot with its rule's `$key` colours read off their inputs' defaults; a literal plot is returned as it is. */
export function withRuleColours(plot, inputs) {
  const colours = ruleColoursOf(plot)
  if (!colours || !colours.some(refKey)) return plot
  const byKey = new Map((Array.isArray(inputs) ? inputs : []).map((s) => [s && s.key, s]))
  return { ...plot, ...asFields(plot, colours.map((v) => {
    const spec = refKey(v) && byKey.get(refKey(v))
    return spec && typeof spec.default === 'string' ? spec.default : v
  })) }
}

/** The row fields a stored plot with palette inputs restores to; {} for literal colours (the read fallback). */
export function paletteRowFields(plot, inputs) {
  const colours = ruleColoursOf(plot)
  if (!colours || !colours.length) return {}
  const byKey = new Map((Array.isArray(inputs) ? inputs : []).map((s) => [s && s.key, s]))
  // the read fallback: a literal entry, or a name no input declares, is not this shape
  if (!colours.every((v) => byKey.has(refKey(v)))) return {}
  const full = !refKey(plot.color)
  return {
    ...asFields(plot, ruleColoursOf(withRuleColours(plot, inputs))),
    paletteInputs: { labels: colours.map((v) => String(byKey.get(refKey(v)).label || refKey(v))), full },
    ...(full && typeof plot.color === 'string' ? { color: plot.color } : {}),
  }
}

/** A hidden colour-rule column stored with no settings of its own (a literal colour and width). */
export const isSettinglessColumn = (plot) => !!(plot && plot.hidden === true && typeof plot.color === 'string'
  && !refKey(plot.color) && Number.isFinite(plot.width))
