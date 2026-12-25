// app/src/lib/boardRebase.js
//
// ─── WAS THE BOARD EDITED ELSEWHERE, OR REPLACED? (review-6504 #10) ─────────────────────────────────────────────────
//
// A board save (`charts_workspace_layout`) refused because another window or device saved first is normally re-applied
// onto the server's copy with a per-widget three-way merge (`usePreferences.rebaseRefused`, `jsonMerge3.js`): the
// desktop app switched a symbol, this window changed an indicator, and both are kept.
//
// That is only right when the server's board is an EDIT of the board this window started from. When the other window
// REPLACED it — applied a template, opened another saved layout, New Layout, UCT Default — a widget-by-widget merge
// grafts this window's old widgets onto the new board ("a change outlives a delete"): a template applied in window B
// grew a stray chart from window A's old board, and every later save from A (its screen still on the old board)
// re-added more. So a replaced board is ADOPTED instead: the window shows the server's board, and its own refused
// board is kept in Version History (`POST /api/workspace/doc/supersede`), never written over the new one.
//
// REPLACED means either of:
//   · the board's origin changed — `charts_active_template` names a different layout id than the one this window
//     started from. Every board replacement writes it in the same one-write patch as the board (ChartsWorkspace
//     `commitBoard`). Widget ids alone cannot say it: built-in layouts reuse fixed ids (`w-chart`, `uctd-chart`).
//   · no widget survives — the two boards share no widget id (a board rebuilt under the same pointer).
//
// PURE: strings in, a boolean out; anything it cannot read is "not replaced", which keeps the existing merge path.

const parse = (ser) => {
  if (typeof ser !== 'string') return undefined
  try { return JSON.parse(ser) } catch { return undefined }
}

/** The layout id a serialized `charts_active_template` names, `null` for none, `undefined` when unreadable. */
function originId(ser) {
  if (ser === undefined || ser === null || ser === '' || ser === 'null') return null
  const p = parse(ser)
  if (p === undefined) return undefined
  if (p === null || typeof p !== 'object') return null
  return typeof p.id === 'string' || typeof p.id === 'number' ? String(p.id) : null
}

function widgetIds(ser) {
  const p = parse(ser)
  if (!p || typeof p !== 'object' || !Array.isArray(p.widgets)) return null
  const ids = new Set()
  for (const w of p.widgets) if (w && typeof w === 'object' && typeof w.id === 'string' && w.id) ids.add(w.id)
  return ids
}

/**
 * True when the board the server holds (`theirs*`) replaced the board this window started from (`base*`), rather
 * than editing it. All arguments are serialized preference values (`undefined` = this window/the server has none).
 */
export function boardReplacedElsewhere({ baseLayout, theirsLayout, basePointer, theirsPointer }) {
  const b = widgetIds(baseLayout)
  const t = widgetIds(theirsLayout)
  if (!b || !t) return false                       // unreadable: the merge path decides, as before
  const bo = originId(basePointer)
  const to = originId(theirsPointer)
  if (bo !== undefined && to !== undefined && bo !== to) return true
  if (b.size === 0 && t.size === 0) return false
  for (const id of b) if (t.has(id)) return false
  return true
}
