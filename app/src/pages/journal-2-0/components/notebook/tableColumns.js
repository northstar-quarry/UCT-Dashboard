// Which of the member's own properties the table shows, and so can be ordered by: the ones a note on the page uses, and
// every formula and rollup (their values are worked out for every note).
export function usedColumns(propertyDefs, notes) {
  return (propertyDefs || []).filter((d) => d.source === 'user_set'
    && (d.computed || (notes || []).some((n) => n.propertiesJson?.[d.id] != null)))
}
