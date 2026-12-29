// A list as a file: what the file is called, and what stands over its columns.
import { bareDef, bareName } from './bareDef'

// The list calls these by its own words; as a column of a table they have a shorter header.
const OWN = { base_render: 'Setup', base_pivot_px: 'Buy point' }

/** { key: heading } for the columns of a file, in the page's own words. `labelOf`: its name for a column (the registry's
 *  words included). A cell on the page says "+2.1%", a file's cell only 2.1, so the heading says the percent. */
export function fileHeads(keys, labelOf = bareName) {
  return Object.fromEntries((keys || []).map(key => {
    const label = OWN[key] || labelOf(key) || bareName(key)
    return [key, bareDef(key).unit === '%' && !label.includes('%') ? `${label} (%)` : label]
  }))
}

/** What the file is called: the screen, and the market day its numbers are from ("UCT 50 2026-12-28"), so that two of them
 *  can be told apart. Without the characters a computer refuses in a file's name. */
export const fileNameOf = (screen, day) => [
  String(screen || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Screen', day,
].filter(Boolean).join(' ')
