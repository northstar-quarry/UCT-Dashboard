/* The price pane's indicator rows, folded away or shown (owner 2026-12-17: "collapse that whole
 * menu and open it back up very easily", as TradingView's legend arrow does).
 *
 * Stored per chart as `header.studiesCollapsed`, and only while collapsed: opening them again
 * REMOVES the key, so a chart that never used the arrow keeps the settings blob it had (the
 * `legendStamp.test.js` rule: a read or a round trip never writes a default).
 */

/** Are this chart's indicator rows folded away? Only a stored `true` counts. */
export function studiesCollapsedOf(cs) {
  return cs?.header?.studiesCollapsed === true
}

/** `cs` with the rows folded (`true`) or shown (`false`). The same object when nothing changes. */
export function withStudiesCollapsed(cs, collapsed) {
  if (studiesCollapsedOf(cs) === !!collapsed) return cs
  const header = { ...(cs?.header || {}) }
  delete header.studiesCollapsed
  if (collapsed) header.studiesCollapsed = true
  return { ...cs, header }
}
