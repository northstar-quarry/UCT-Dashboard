// What a column is called in an exported file: the page's own word for it. A cell on the page says "+2.1%", a file's
// cell only 2.1, so the heading says the percent.
import { bareDef, bareName } from './bareDef'

// The list calls these by its own words; as a column of a table they have a shorter header.
const OWN = { base_render: 'Setup', base_pivot_px: 'Buy point' }

/** { key: heading } for the columns of a file. `labelOf`: the page's name for a column (the registry's words included). */
export function fileHeads(keys, labelOf = bareName) {
  return Object.fromEntries((keys || []).map(key => {
    const label = OWN[key] || labelOf(key) || bareName(key)
    return [key, bareDef(key).unit === '%' && !label.includes('%') ? `${label} (%)` : label]
  }))
}
