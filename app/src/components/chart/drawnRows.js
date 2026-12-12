// app/src/components/chart/drawnRows.js
//
// The settings panel's rows, sorted into one entry per thing the indicator draws (`engine/drawnEntries.js` says whose each
// row is; `DrawnThings.jsx` shows them).
import { Children, Fragment, cloneElement, isValidElement } from 'react'
import { inputOwners, ownerOf } from './engine/drawnEntries'

export const flat = (nodes) => Children.toArray(nodes).flatMap((n) => (isValidElement(n) && n.type === Fragment ? flat(n.props.children) : [n])).filter(isValidElement)

/** The same row under another label. The label is its first child, as every row of this panel is built. */
function relabelled(row, label) {
  if (!label) return row
  const kids = Children.toArray(row.props.children)
  if (!isValidElement(kids[0])) return row
  return cloneElement(row, { children: [cloneElement(kids[0], { children: label }), ...kids.slice(1)] })
}

/**
 * Sort the panel's rows into `entries` (`[{id, name, sample, hidden, onShown}]`, in drawing order) and what they share.
 * Every row handed in comes back exactly once.
 */
export function sortRows(rows, def, entries) {
  const owners = inputOwners(def)
  const by = new Map(entries.map((e) => [e.id, { ...e, rows: [], more: [] }]))
  const shared = []
  const marks = entries.filter((e) => e.sample && e.sample.kind === 'marker')
  for (const row of flat(rows)) {
    // one size for every marker: its marker's own when there is one
    const own = row.props['data-field'] === '__dotSize__' && marks.length === 1 ? { entry: marks[0].id, label: 'Size' }
      : ownerOf(row.props['data-field'], def, owners)
    const entry = own && by.get(own.entry)
    if (!entry || (own.shown && !entry.onShown)) { shared.push(row); continue }
    if (own.shown) continue                                  // the entry's eye is this switch
    ;(own.more ? entry.more : entry.rows).push(relabelled(row, own.label))
  }
  return { entries: [...by.values()], shared }
}
