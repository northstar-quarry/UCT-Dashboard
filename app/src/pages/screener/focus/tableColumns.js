// The columns of a Results widget's table (row style "Table").
//
// WHOSE COLUMNS: the open screen's own (`spec.columns`, saved with the screen), else the ones this widget was
// given, else the ones that fit the screen: what it ranks and sorts by and the numbers its rules read.
import { answerSayer } from '../chipLabel'
import { COLUMN_DEFS } from '../columnDefs'
import { DEFAULT_VIEW } from '../shell/specUrl'
import { plainColumnLabel } from './plainWords'
import { factColumns, rowFact } from './rowFact'
import { columnTypes } from './sortKeys'

export const MAX_COLUMNS = 30
export const [MIN_WIDTH, MAX_WIDTH] = [44, 480]
const FILLERS = ['rs_rank', 'vol_ratio', 'market_cap', 'industry']
const FULL = 7
const VIEW_FULL = 10
// a filter whose own column is a list of codes is shown by the column that says it in words (the server's
// plain-English plans use the same map: api/services/screener/nl_create.py SHOWN_AS, held by its test)
const SHOWN_AS = { base_structure: 'base_render', candle_type: 'candle_label', bar_character: 'bar_character_label', pattern_engine_id: 'pattern_engine_ids' }
const known = k => Object.prototype.hasOwnProperty.call(COLUMN_DEFS, k) && k !== 'ticker'
export const shownAs = key => { const k = SHOWN_AS[key] || key; return known(k) ? k : null }
// an order only the engine reads (the rating before it is ranked 1 to 99), shown and arrowed as the column members know
const ORDERED_AS = { rs_rating_score: 'rs_rank' }
export const sortShownAs = sort => (sort && ORDERED_AS[sort.key] ? { ...sort, key: ORDERED_AS[sort.key] } : sort)

/** A kept list as one that can be drawn: columns that exist, once each. Null when nothing is left. The server
 *  refuses a whole scan over one name it does not have, so a name from an older build must never reach it. */
export function cleanColumns(list) {
  if (!Array.isArray(list)) return null
  const out = [...new Set(list.map(k => (typeof k === 'string' ? shownAs(k) : null)).filter(Boolean))].slice(0, MAX_COLUMNS)
  return out.length ? out : null
}

function* leavesOf(node) {
  if (!node || typeof node !== 'object') return
  if (node.key) { yield node; return }
  for (const v of Object.values(node)) for (const n of Array.isArray(v) ? v : [v]) yield* leavesOf(n)
}
// A rule that leaves one answer (a yes, one sector) says the same thing on every row: no column for it.
const varies = (rule, type) => type !== 'bool' && !(type === 'enum' && (rule.values ? rule.values.length : 1) < 2)

// The number the screen is about ("Buy point" on a pattern screen, "EPS growth" on a growth one) stands right after the one it
// is sorted by, where a narrow list still shows it.
const factOf = (spec, meta) => {
  const fact = rowFact(Object.fromEntries((spec?.filters || []).filter(f => f?.key).map(f => [f.key, f])), meta?.filters)
  return fact === 'buy' ? ['base_pivot_dist_pct'] : factColumns(fact)
}

export function columnsForScreen(spec, meta) {
  // A screen that names a view of its own (UCT RS Leaders) has columns picked for it on the server.
  const view = spec?.view && spec.view !== DEFAULT_VIEW ? (meta?.views || []).find(v => v.key === spec.view)?.columns : null
  if (view) return cleanColumns(['price', 'chg_pct_1d', sortShownAs(spec.sort)?.key, ...factOf(spec, meta), ...view.filter(k => k !== 'company')]).slice(0, VIEW_FULL)
  const types = columnTypes(meta)
  const rules = [...(spec?.filters || []), ...leavesOf(spec?.logic)].filter(r => r?.key && varies(r, types.get(r.key)))
  const about = [...(spec?.rank?.criteria || []).map(c => c.key), sortShownAs(spec?.sort)?.key, ...factOf(spec, meta), ...rules.flatMap(r => [r.key, r.other])]
  const own = cleanColumns(['price', 'chg_pct_1d', ...about.filter(Boolean)])
  return [...own, ...FILLERS.filter(k => !own.includes(k)).slice(0, Math.max(0, FULL - own.length))]
}

// A heading is short ("S50/S200", "E10↑"), so its tip says the name, then what it means.
const tipOf = (key, def, filter) => {
  const name = plainColumnLabel(key) || filter?.label || def.label
  return [name === def.label ? null : name, def.desc || filter?.description].filter(Boolean).join('. ') || undefined
}

/** What is drawn: [{ key, label, title, text, say }]. `text` columns read from the left, numbers from the right;
 *  `say` (a filter's set answers only) writes the cell in that filter's words. */
export function describeColumns(keys, meta, rows = []) {
  const types = columnTypes(meta), filters = new Map((meta?.filters || []).map(f => [f.key, f]))
  const sets = new Map((meta?.filters || []).filter(f => f.type === 'enum').map(f => [f.column || f.key, f]))
  return keys.map(key => {
    const def = COLUMN_DEFS[key]
    const type = types.get(key)
    const sample = type || def.heat ? null : rows.find(r => r[key] != null)?.[key]
    return { key, label: def.label, title: tipOf(key, def, filters.get(key)), text: type === 'enum' || def.cell === 'tag' || key === 'company' || typeof sample === 'string',
      ...(sets.has(key) ? { say: answerSayer(sets.get(key), def.fmt) } : {}) }
  })
}

export const SETUP = 'setup' // not a column the server has: the list's own words
const NARROW = { rs_rank: 48, chg_pct_1d: 64, price: 72 } // what their longest value takes
const autoWidth = c => NARROW[c.key] || (c.text ? (c.key === 'company' ? 160 : 132) : Math.max(76, Math.min(124, Math.round(c.label.length * 7.2) + 26)))
export const clampWidth = w => Math.round(Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, w)))

/** { cols, min }: grid-template-columns for every row, and the width under which the table scrolls sideways.
 *  A column without a width of its own grows with the text size and shares the room that is left. `setup`: the setup's words stand after the symbol, as in a list, with twice the share. */
export function tableLayout(columns, widths = null, { logos = false, spark = false, place = false, setup = false } = {}) {
  const sym = 78 + (logos ? 26 : 0) + (place ? 26 : 0)
  const scaled = px => `calc(${px}px * var(--scr-size, 1))`
  let grows = sym, fixed = spark ? 64 : 0
  const cols = [scaled(sym)]
  const put = (key, auto, share) => {
    const own = Number(widths?.[key])
    if (own) { fixed += clampWidth(own); cols.push(`${clampWidth(own)}px`) } else { grows += auto; cols.push(`minmax(${scaled(auto)}, ${share}fr)`) }
  }
  if (setup) put(SETUP, 86, 2)
  if (spark) cols.push('64px')
  for (const c of columns) put(c.key, autoWidth(c), 1)
  return { cols: cols.join(' '), min: `calc(${grows}px * var(--scr-size, 1) + ${fixed}px)` }
}

/** The list with `key` put at place `to` of the ones left without it. */
export function moveColumn(keys, key, to) {
  const rest = keys.filter(k => k !== key)
  const at = Math.max(0, Math.min(rest.length, to))
  return keys.includes(key) ? [...rest.slice(0, at), key, ...rest.slice(at)] : keys
}

/** The columns a member can add, under the filters' own group names. Offered: what this member's filters and the
 *  ready-made sets name (the server leaves out what is not for them), never what it asks to keep off the list.
 *  Named as in the Sort menu beside it; `also` is what the filters and the table's own header call it, for the search. */
export function columnGroups(meta, chosen = []) {
  const hidden = new Set((meta?.picker_hidden || []).filter(k => !chosen.includes(k)))
  const seen = new Set()
  const take = key => { const k = shownAs(key); if (!k || seen.has(k) || hidden.has(k)) return []; seen.add(k); return [k] }
  const names = new Map((meta?.filters || []).map(f => [shownAs(f.key), f.label]))
  const named = k => ({ key: k, label: plainColumnLabel(k) || names.get(k) || COLUMN_DEFS[k].label, also: [names.get(k), COLUMN_DEFS[k].label, k].filter(Boolean).join(' ') })
  const byCat = (meta?.categories || []).map(c => ({ key: c.key, label: c.label,
    columns: (meta.filters || []).filter(f => f.category === c.key).flatMap(f => take(f.key)).map(named) }))
  const rest = ['company', ...(meta?.views || []).flatMap(v => v.columns), ...chosen].flatMap(take).map(named)
  return [...byCat, { key: 'more', label: 'More', columns: rest }].filter(g => g.columns.length)
}
