// What can be done with something that is open, in one order wherever it is shown: the table, the list and its own page.
// The second argument holds what the place it stands in can do; a choice nobody can carry out is left out.

/** A position's own page. An option strategy is on the page of the stock it is on. */
export const positionPage = row => `/journal-2-0/position/${encodeURIComponent(row.isOption ? row.underlying : row.symbol)}`

export function positionChoices(row, { show = null, open = null, research = null, acts = null } = {}) {
  const first = [
    show && { label: 'Show on the chart', icon: 'chart', run: show },
    open && { label: 'Open the position', icon: 'rows', run: open },
    research && { label: 'Chart and research', icon: 'book', run: research },
  ].filter(Boolean)
  if (!acts) return first
  const line = first.length > 0
  return [...first, ...(row.isOption ? [
    { label: 'Close strategy', icon: 'check', line, run: () => acts.closeOption(row.strategy) },
    { label: 'Delete', icon: 'trash', danger: true, run: el => acts.removeOption(row.strategy, el) },
  ] : [
    { label: 'Edit', icon: 'edit', line, run: () => acts.edit(row) },
    { label: 'Close position', icon: 'check', run: () => acts.close(row) },
    { label: 'Delete', icon: 'trash', danger: true, run: el => acts.remove(row, el) },
  ])]
}
