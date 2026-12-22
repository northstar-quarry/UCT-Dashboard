// app/src/components/chart/engine/objectTableLook.js
//
// ⭐⭐ (2026-12-12, lane V; the A2m canary's lowest-graded look, 22 of 94 grades at 47.7) A TABLE UCT'S OWN LANES DRAW SITS ON
// A PANEL. A formula table or a JavaScript indicator's that names no background drew its text straight over the candles:
// red numbers on red bars. It now sits on the chart's own background colour, nearly solid, in any theme; its plain text
// reads on that (`objectTextContrast.js`); its names sit left and its numbers right; and a table long enough to cover the newest bars writes in a smaller size.
//
// ⛔ ONLY WHAT NOBODY CHOSE. A background, a text colour or a size the indicator names is drawn as named. ⛔ NEVER A PINE
// SCRIPT, pasted or written here: its unset table is TradingView's, clear (`pine_authoring.py` names a panel in the source of
// the scripts the assistant writes). ⭐ The member turns it off per indicator: "Table background" (`presentation.tablePanel`,
// only `false` stored).
import { isPineOriginDoc } from './otherSymbols.js'
import { backdrop, readableInk, colourOf } from './objectTextContrast.js'

const PANEL_ALPHA = 'EB'                 // 92%: the bars behind are a hint, never a second layer of ink
/** A table this long or this wide is drawn smaller when it names no size (14 px rows of it covered half the chart).
 *  ⭐⭐ (2026-12-16, dev and capability sets: "the table font is very small" on 5 results tables of 6 to 9 rows) TWO STEPS, NOT
 *  ONE. A weekday table of 6 rows by 4 columns was written at 10 px, the size meant for a table that would cover the newest
 *  bars. Such a table now writes at 12 px (the size word `auto`), and only one twice as long or wide writes at 10. */
export const LONG_TABLE_ROWS = 8
export const WIDE_TABLE_CELLS = 24
export const VERY_LONG_TABLE_ROWS = 16
export const VERY_WIDE_TABLE_CELLS = 48
const PLAIN = 'chart.fg_color'

/** Is this indicator's table one of UCT's own lanes' (a formula or a JavaScript indicator)? */
export const drawsHouseTable = (def) => !!(def && def.compute
  && (def.compute.kind === 'script' || (def.compute.kind === 'ast' && !isPineOriginDoc(def))))

/** Does this instance's table get the panel: on unless the member turned it off. */
export const tablePanelOn = (def, instance) => drawsHouseTable(def)
  && !(instance && instance.presentation && instance.presentation.tablePanel === false)

/** `auto` (the chart picks the corner, `objectTableCorner.js`) for a table whose corner nobody named
 *  (`builder/authoring/tablePlace.js`), else null: as built. ⛔ A member who moves a table moves it per table
 *  (`drawnTables.js`, applied after this), the one place a member's corner is kept. */
export const tablePositionOf = (def) => (drawsHouseTable(def) && def.meta && def.meta.tableCorner === 'free' ? 'auto' : null)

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
const said = (v) => v !== undefined && v !== null
const clear = (c) => c === 'transparent' || (said(c) && !!colourOf(c) && colourOf(c).a === 0)

/** One render-state table with the look laid under what it names. `raw` are the cells' props as the program wrote them;
 *  `written` the table's own (before the family's defaults, which name a colour and a width for every table).
 *  ⭐⭐ (2026-12-22, Deepvue's Big Price Display: two boxes framed in grey where Deepvue draws bare text) A COLOUR NAMED
 *  CLEAR IS A CHOICE, NOT AN ABSENCE. `#RRGGBB00` (and Pine's `color.new(x, 100)`) paints nothing: no panel behind the table,
 *  and no edge of ours around it. A width of 0 draws no line. The panel and its quiet edge are for a table that named none. */
export function withTableLook(table, raw, theme, position = null, written = null) {
  const own = written || table
  const bare = clear(own.bgcolor)
  const panel = bare ? own.bgcolor : named(table.bgcolor) ? table.bgcolor : `${backdrop([], theme)}${PANEL_ALPHA}`
  const rowCount = new Set(table.cells.map((c) => c.row)).size
  const small = table.cells.length >= VERY_WIDE_TABLE_CELLS || rowCount >= VERY_LONG_TABLE_ROWS ? 'small'
    : table.cells.length >= WIDE_TABLE_CELLS || rowCount >= LONG_TABLE_ROWS ? 'auto' : null
  // an edge in the axis's own quiet tone, with a little room inside, where the table drew no lines of its own: without one
  // the panel read as candles cut off
  const lined = named(table.border_color) && table.border_width > 0
  const framed = named(table.frame_color) && table.frame_width > 0
  // an edge it SAID nothing about: a table that named its edge (a clear one, or a width of 0, included) is drawn as named
  const edgeSaid = ['border_color', 'border_width', 'frame_color', 'frame_width'].some((k) => said(own[k]))
  const edge = lined || framed || bare || edgeSaid ? {}
    : { frame_color: `${colourOf(theme && theme.fg) ? theme.fg : '#787B86'}80`, frame_width: 1, padded: true }
  return { ...table, ...edge, ...(position ? { position } : {}), bgcolor: panel, cells: table.cells.map((c, i) => ({ ...c,
    ...(raw[i].text_color === undefined || raw[i].text_color === PLAIN ? { text_color: readableInk([panel, c.bgcolor], theme) } : {}),
    // names down the left edge, numbers lined up on the right, where nobody chose (centred columns read ragged)
    ...(c.text_halign === undefined || c.text_halign === null ? { text_halign: c.col === 0 ? 'left' : 'right' } : {}),
    ...(small && (c.text_size === undefined || c.text_size === null) ? { text_size: small } : {}) })) }
}
