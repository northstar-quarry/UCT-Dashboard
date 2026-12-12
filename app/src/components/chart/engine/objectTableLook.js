// app/src/components/chart/engine/objectTableLook.js
//
// ⭐⭐ (2026-12-12, lane V; the A2m canary's lowest-graded look, 22 of 94 grades at 47.7) A TABLE UCT'S OWN LANES DRAW SITS ON
// A PANEL. A formula table or a JavaScript indicator's that names no background drew its text straight over the candles:
// red numbers on red bars. It now sits on the chart's own background colour, nearly solid, in any theme; its plain text
// reads on that (`objectTextContrast.js`); its names sit left and its numbers right; and a table long enough to cover the newest bars writes in the small size.
//
// ⛔ ONLY WHAT NOBODY CHOSE. A background, a text colour or a size the indicator names is drawn as named. ⛔ NEVER A PINE
// SCRIPT, pasted or written here: its unset table is TradingView's, clear (`pine_authoring.py` names a panel in the source of
// the scripts the assistant writes). ⭐ The member turns it off per indicator: "Table background" (`presentation.tablePanel`,
// only `false` stored).
import { isPineOriginDoc } from './otherSymbols.js'
import { backdrop, readableInk, colourOf } from './objectTextContrast.js'

const PANEL_ALPHA = 'EB'                 // 92%: the bars behind are a hint, never a second layer of ink
/** A table this long or this wide is drawn small when it names no size (14 px rows of it covered half the chart). */
export const LONG_TABLE_ROWS = 8
export const WIDE_TABLE_CELLS = 24
const PLAIN = 'chart.fg_color'

/** Is this indicator's table one of UCT's own lanes' (a formula or a JavaScript indicator)? */
export const drawsHouseTable = (def) => !!(def && def.compute
  && (def.compute.kind === 'script' || (def.compute.kind === 'ast' && !isPineOriginDoc(def))))

/** Does this instance's table get the panel: on unless the member turned it off. */
export const tablePanelOn = (def, instance) => drawsHouseTable(def)
  && !(instance && instance.presentation && instance.presentation.tablePanel === false)

/** The corner the member picked for this indicator's tables ("Table position"); else `auto` where nobody named one
 *  (`builder/authoring/tablePlace.js`); else null: as built. */
export const tablePositionOf = (def, instance) => {
  const p = drawsHouseTable(def) && instance && instance.presentation ? instance.presentation.tablePosition : null
  if (TABLE_PLACES.some(([k]) => k === p)) return p
  return drawsHouseTable(def) && def.meta && def.meta.tableCorner === 'free' ? 'auto' : null
}
export const TABLE_PLACES = Object.freeze([['auto', 'Automatic'], ['top_left', 'Top left'], ['top_center', 'Top centre'],
  ['top_right', 'Top right'], ['bottom_left', 'Bottom left'], ['bottom_center', 'Bottom centre'], ['bottom_right', 'Bottom right']])

/** What the member calls this indicator: the name they gave it, else its own. */
export const tableNameOf = (def, inst) => (inst && inst.display && inst.display.name) || (def.meta && (def.meta.name || def.meta.shortName)) || null

/** ⭐ The room a formula's own table needs in its indicator's pane, in px (its rows in the small size), or null: a pane too
 *  short for it sent the table to the price chart, away from the line it describes (event_memory-010). */
const ROW_PX = 19
const MOST_ROWS = 9
export function tableRoomPx(def) {
  if (!drawsHouseTable(def) || !def.objects || !Array.isArray(def.objects.ops)) return null
  const at = def.objects.ops.filter((o) => o && o.k === 'cell' && o.row && o.row.v === 'const').map((o) => o.row.value)
  return at.length && Math.max(...at) < MOST_ROWS ? (Math.max(...at) + 1) * ROW_PX + 24 : null
}

const named = (c) => { const k = colourOf(c); return !!(k && k.a > 0) }

/** One render-state table with the look laid under what it names. `raw` are the cells' props as the program wrote them. */
export function withTableLook(table, raw, theme, position = null) {
  const panel = named(table.bgcolor) ? table.bgcolor : `${backdrop([], theme)}${PANEL_ALPHA}`
  const small = table.cells.length >= WIDE_TABLE_CELLS || new Set(table.cells.map((c) => c.row)).size >= LONG_TABLE_ROWS
  // an edge in the axis's own quiet tone, with a little room inside, where the table drew no lines of its own: without one
  // the panel read as candles cut off
  const lined = named(table.border_color) && table.border_width > 0
  const framed = named(table.frame_color) && table.frame_width > 0
  const edge = lined || framed ? {} : { frame_color: `${colourOf(theme && theme.fg) ? theme.fg : '#787B86'}80`, frame_width: 1, padded: true }
  return { ...table, ...edge, ...(position ? { position } : {}), bgcolor: panel, cells: table.cells.map((c, i) => ({ ...c,
    ...(raw[i].text_color === undefined || raw[i].text_color === PLAIN ? { text_color: readableInk([panel, c.bgcolor], theme) } : {}),
    // names down the left edge, numbers lined up on the right, where nobody chose (centred columns read ragged)
    ...(c.text_halign === undefined || c.text_halign === null ? { text_halign: c.col === 0 ? 'left' : 'right' } : {}),
    ...(small && (c.text_size === undefined || c.text_size === null) ? { text_size: 'small' } : {}) })) }
}
