// app/src/pages/charts/widgets/indicatorsWidgetModel.js
//
// ⭐ (2026-12-28) "MY INDICATORS", THE BOARD WIDGET: the pure half. The widget shows, for the board's symbol, the newest
// value of each indicator OUTPUT the member added to it: one of their own saved indicators (a formula, a JavaScript
// program or a pasted Pine script) or a UCT indicator.
//
// ⛔ ONE ENGINE. Nothing here computes. Every row is the server's cell for an indicator column key
// (`ind:u_<12 hex>.<output>` / `ind:h:<address>`), the cell the Screener's and the Watchlist's indicator columns show
// (`hooks/useIndicatorColumns` -> POST /api/user-definitions/columns, on the newest CLOSED daily bar). A value the
// server cannot compute arrives as a refusal BY NAME and is shown as one: its word in the value's place and its
// sentence under the row, never a blank that reads as a number.
//
// What the widget keeps (in its own `opts`, saved with the layout): `keys`, the outputs in the member's order.
import { isIndicatorColumnKey, cellView } from '../../watchlist/indicatorColumns'

/** The most outputs one widget shows: the server computes at most this many columns in one request
 *  (`api/services/indicator_columns.py` MAX_COLUMNS; `indicatorsWidgetModel.test.js` reads that file and pins the two). */
export const MAX_INDICATOR_ROWS = 8

const HOUSE = /^ind:h:/

/** The outputs this widget shows, in order: well-formed indicator column keys only, each once, at most the cap. */
export function keysOf(opts) {
  const raw = opts && Array.isArray(opts.keys) ? opts.keys : []
  const out = []
  for (const k of raw) {
    if (typeof k === 'string' && isIndicatorColumnKey(k) && !out.includes(k)) out.push(k)
    if (out.length >= MAX_INDICATOR_ROWS) break
  }
  return out
}

/** Is there room for one more? */
export const hasRoom = (opts) => keysOf(opts).length < MAX_INDICATOR_ROWS

/** `opts` with `key` added last. The SAME object when there is nothing to add (not a key, already there, no room),
 *  so a caller can tell "nothing changed" by identity and never writes the layout for it. */
export function withKey(opts, key) {
  const keys = keysOf(opts)
  if (!isIndicatorColumnKey(key) || keys.includes(key) || keys.length >= MAX_INDICATOR_ROWS) return opts
  return { ...(opts || {}), keys: [...keys, key] }
}

/** `opts` without `key` (the same object when it was not there). */
export function withoutKey(opts, key) {
  const keys = keysOf(opts)
  if (!keys.includes(key)) return opts
  return { ...(opts || {}), keys: keys.filter((k) => k !== key) }
}

/** What a key is called: the catalog's indicator name and output label when it lists the key; else the server's own
 *  column label; else the plain word (an indicator deleted since it was added still has a row, and its cell says why). */
export function nameOf(key, entry, col) {
  if (entry && entry.indicator) return { name: entry.indicator, output: entry.output || '' }
  if (entry && entry.label) return { name: entry.label, output: '' }
  if (col && typeof col.label === 'string' && col.label) return { name: col.label, output: '' }
  return { name: 'Indicator', output: '' }
}

/**
 * The rows the widget draws for `sym`.
 * @param {string[]} keys      `keysOf(opts)`
 * @param {object|null} columns the server's `{[key]: {label, refused?, cells}}`; null while the first answer is on its way
 * @param {object[]} catalog   `useIndicatorColumnCatalog` entries
 * @param {string|null} sym    the board's symbol
 * @returns {{key, name, output, state: 'value'|'signal'|'refused'|'pending'|'none', text, why, on}[]}
 *   `why` is the refusal's sentence ('' otherwise); `on` is the bar's date for a value or a signal ('' otherwise).
 */
export function rowsOf(keys, columns, catalog, sym) {
  const byKey = new Map((catalog || []).map((c) => [c.key, c]))
  return (keys || []).map((key) => {
    const col = columns ? columns[key] : null
    const { name, output } = nameOf(key, byKey.get(key), col)
    if (!sym) return { key, name, output, state: 'none', text: '-', why: '', on: '' }
    if (!columns) return { key, name, output, state: 'pending', text: '…', why: '', on: '' }
    const cell = col ? (col.refused || (col.cells && col.cells[sym])) : null
    const v = cellView(cell)
    const state = cell && (cell.state === 'value' || cell.state === 'signal' || cell.state === 'refused') ? cell.state : 'none'
    return {
      key, name, output, state, text: v.t,
      why: state === 'refused' ? v.title : state === 'none' ? 'The server sent no answer for this one.' : '',
      on: (state === 'value' || state === 'signal') && cell && typeof cell.t === 'string' ? cell.t : '',
    }
  })
}

/** The newest bar date among the rows that have one ('' when none): the footer's "as of". */
export function asOfOf(rows) {
  return (rows || []).reduce((best, r) => (r.on && r.on > best ? r.on : best), '')
}

/**
 * What the "Add" picker offers: the catalog's entries NOT already in the widget, the member's own first, then UCT's.
 * A many-output indicator's entries read "<indicator> · <output>".
 * @returns {{label: string, options: {key, label}[]}[]} groups with at least one option
 */
export function addGroups(catalog, keys) {
  const kept = new Set(keys || [])
  const mine = []
  const house = []
  for (const c of catalog || []) {
    if (!c || !isIndicatorColumnKey(c.key) || kept.has(c.key)) continue
    const label = c.indicator && c.output ? `${c.indicator} · ${c.output}` : (c.label || c.indicator || 'Indicator')
    ;(HOUSE.test(c.key) ? house : mine).push({ key: c.key, label })
  }
  return [{ label: 'Your indicators', options: mine }, { label: 'UCT indicators', options: house }].filter((g) => g.options.length)
}

/** Does the catalog hold any indicator of the member's own? (The empty state tells a member with none how to make one.) */
export const hasOwn = (catalog) => (catalog || []).some((c) => c && isIndicatorColumnKey(c.key) && !HOUSE.test(c.key))
