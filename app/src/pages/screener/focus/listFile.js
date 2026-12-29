// A list as a file: what the file is called, which columns it has, and what stands over them.
import { bareDef, bareName } from './bareDef'
import { columnsForScreen } from './tableColumns'

// What a line of a list says of its stock.
const LINE = ['ticker', 'company', 'price', 'chg_pct_1d', 'base_render', 'base_pivot_px', 'vol_ratio', 'rvol_live', 'rs_rank', 'market_cap', 'adr_pct', 'industry', 'sector', 'next_earnings_date']

/** The columns of a list drawn as lines: what the lines say, `more` of them, then what the list would show as a table. Not
 *  what the page asks for besides, to draw them (the day of a row's last bar, last month's place). */
export const fileColumns = (spec, meta, more = []) => [...new Set([...LINE, ...more, ...columnsForScreen(spec, meta)])]

// The list calls these by its own words; as a column of a table they have a shorter header.
const OWN = { base_render: 'Setup', base_pivot_px: 'Buy point' }

/** { key: heading } for the columns of a file, in the page's own words, no two alike. `labelOf`: its name for a column (the
 *  registry's words included). A cell on the page says "+2.1%", a file's cell only 2.1, so the heading says the percent. */
export function fileHeads(keys, labelOf = bareName) {
  const names = Object.fromEntries((keys || []).map(key => [key, labelOf(key) || bareName(key)])), said = Object.values(names)
  return Object.fromEntries(Object.entries(names).map(([key, name]) => {
    const label = OWN[key] && !said.includes(OWN[key]) ? OWN[key] : name // the RS screens have a "Setup" of their own
    return [key, bareDef(key).unit === '%' && !label.includes('%') ? `${label} (%)` : label]
  }))
}

/** What the file is called: the screen, and the market day its numbers are from ("UCT 50 2026-12-28"), so that two of them
 *  can be told apart. Without the characters a computer refuses in a file's name. */
export const fileNameOf = (screen, day) => [
  String(screen || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Screen', day,
].filter(Boolean).join(' ')
