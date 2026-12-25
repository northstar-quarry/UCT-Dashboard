// app/src/components/chart/engine/objectCells.js
//
// ─── ⭐⭐ DIV-3 r1 — ONE RULE FOR WRITING A TABLE CELL, BOTH LANES ──────────────
//
// The host object lane (`objectRuntime.js`) and the runtime lane
// (`runtime/objectStore.js`) each wrote cells with their own copy of the rule, and
// the copies disagreed: the host lane merged every `table.cell` into the cell's old
// properties and carried a merge's span; the runtime lane replaced and dropped the
// span. One script, two tables. This module is the one authority, and both lanes
// call it.
//
// THE REFERENCE (`pine_v6_reference.json`, functions › `table.cell`, remarks[1]):
//   "Each table.cell() call overwrites all previously defined properties of a cell.
//   … If you want, instead, to modify any of the cell's properties, use the
//   table.cell_set_*() functions."
// So a `table.cell` is a REPLACE (an argument it does not pass takes its default
// again) and a `table.cell_set_*` is a PATCH of one property.
//
// ⭐⭐ ENGINE 145 — A REPLACE KEEPS THE MERGE, READ on TradingView (`hist-check-220`, `-221`, NYSE:RDDT 1D, each cell off
// the chart's own model): `table.cell` on the head of a merge gives the head the new text, takes its other properties
// back to their defaults (the blue background is gone) and leaves the span as it was, across columns (M01) and rows
// (M05), and when the merge came first (M02); the same cells merged again on every bar stay merged (221). The table
// was withheld by name until then (DIV-3 r1).
//
// ⭐ The span a merge writes goes through `spanned` here too, so the shape a head
// cell carries is written in one place.

/** The two ways a script writes a cell. */
export const CELL_WRITE = Object.freeze({ REPLACE: 'cell', PATCH: 'cellpatch' })

/** Is this cell the top-left of a `table.merge_cells` rectangle? */
export const isMergedHead = (cell) => !!cell && (cell.colspan !== undefined || cell.rowspan !== undefined)

/**
 * Write one cell.
 *
 * @param {object|undefined} prior  the cell at the address now (undefined: none)
 * @param {'cell'|'cellpatch'} kind `table.cell` (REPLACE) or `table.cell_set_*` (PATCH)
 * @param {(base: object) => object} write  the lane's own property writer: it puts
 *   this call's arguments onto `base` (resolving and normalising them its own way)
 *   and returns it. It is handed a FRESH object; `prior` is never mutated.
 * @returns {object} the new cell
 */
export function writeCell(prior, kind, write) {
  const p = prior || {}
  if (kind === CELL_WRITE.PATCH) return write({ ...p })
  if (kind !== CELL_WRITE.REPLACE) throw new Error(`writeCell: unknown kind ${JSON.stringify(kind)}`)
  // a REPLACE starts from nothing: every argument the call does not pass is absent,
  // and the render state applies its default, exactly as on a first write
  const cell = write({})
  return isMergedHead(p) ? spanned(cell, p.colspan, p.rowspan) : cell
}

/** The head cell of a merge: its own properties, plus the span. */
export const spanned = (prior, colspan, rowspan) => ({ ...(prior || {}), colspan, rowspan })
