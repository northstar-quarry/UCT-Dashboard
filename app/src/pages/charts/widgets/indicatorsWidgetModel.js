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
import { MAX_INDICATOR_TABLES, isDefId, tablesOf, withTable } from './indicatorTablesModel'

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

// ─── (2026-12-28) "SHOW ON MY BOARD": an indicator output sent to the board from somewhere else ─────────────────
//
// The save receipt (and any later door) hands the board ONE indicator column key. Where it goes is decided here, pure,
// from the board's widgets: into a My Indicators widget that already holds it (nothing to do), else into the first one
// with room, else into a new one. A My Indicators widget is found as a slot's own widget and as one of its tabs.

export const PIN_ALREADY = 'already'
export const PIN_ADDED = 'added'
export const PIN_NEW = 'new'
export const PIN_CONFIRM = 'confirm'
export const PIN_REFUSED = 'refused'
export const PIN_BAD = 'bad'

/** The storage id of a slot's own widget among its tabs (`widgetTabs.patchWidgetTabOpts`). */
export const BASE_TAB = '__main__'

/** Every My Indicators widget on the board, a slot's own and a slot's tab alike: `[{id, tabId, opts}]`. */
function boardHomes(widgets) {
  const homes = []
  for (const w of Array.isArray(widgets) ? widgets : []) {
    if (!w || typeof w !== 'object' || typeof w.id !== 'string') continue
    if (w.type === 'indicators') homes.push({ id: w.id, tabId: BASE_TAB, opts: w.opts })
    for (const t of Array.isArray(w.wtabs) ? w.wtabs : []) {
      if (t && t.type === 'indicators' && typeof t.id === 'string' && t.id) homes.push({ id: w.id, tabId: t.id, opts: t.opts })
    }
  }
  return homes
}

/**
 * @param {object[]} widgets  the board's widgets (`layout.widgets`)
 * @param {string} key        an indicator column key
 * @returns {{how:'bad'}|{how:'already'}|{how:'added',id:string,tabId:string,opts:object}|{how:'new',seed:{keys:string[]}}}
 */
export function planBoardPin(widgets, key) {
  // (2026-12-28) an indicator's TABLE is sent through the same door, under its own key (`tableKeyOf`)
  const tableOf = tableIdOf(key)
  if (tableOf) return planBoardTable(widgets, tableOf)
  if (!isIndicatorColumnKey(key)) return { how: PIN_BAD }
  const homes = boardHomes(widgets)
  if (homes.some((h) => keysOf(h.opts).includes(key))) return { how: PIN_ALREADY }
  const roomy = homes.find((h) => hasRoom(h.opts))
  if (roomy) return { how: PIN_ADDED, id: roomy.id, tabId: roomy.tabId, opts: withKey(roomy.opts, key) }
  return { how: PIN_NEW, seed: { keys: [key] } }
}

// ─── (2026-12-28) THE SAME DOOR FOR AN INDICATOR'S TABLE ───────────────────────────────────────────────────────
//
// A saved JavaScript indicator's table (`indicatorTablesModel.js`) goes to the board the way an output does: into a
// My Indicators widget that already shows it (nothing to do), else the first one with room for a table, else a new
// one. It rides the board's one door as a key of its own, so the board needs no second door.

export const PIN_TABLE_LABEL = 'Show its table on my board'
const TABLE_KEY = 'tbl:'

/** The key the board's door takes for the table of a saved indicator, or null for anything that is not one's id. */
export const tableKeyOf = (defId) => (isDefId(defId) ? `${TABLE_KEY}${defId}` : null)

/** The indicator a table key names, or null (an output's key, anything else). */
export function tableIdOf(key) {
  if (typeof key !== 'string' || !key.startsWith(TABLE_KEY)) return null
  const id = key.slice(TABLE_KEY.length)
  return isDefId(id) ? id : null
}

/** `planBoardPin`'s answer for a table: `{how:'already'}`, `{how:'added', id, tabId, opts}` or `{how:'new', seed:{tables}}`. */
function planBoardTable(widgets, defId) {
  const homes = boardHomes(widgets)
  if (homes.some((h) => tablesOf(h.opts).includes(defId))) return { how: PIN_ALREADY }
  const roomy = homes.find((h) => tablesOf(h.opts).length < MAX_INDICATOR_TABLES)
  if (roomy) return { how: PIN_ADDED, id: roomy.id, tabId: roomy.tabId, opts: withTable(roomy.opts, defId) }
  return { how: PIN_NEW, seed: { tables: [defId] } }
}

/** What the member is told happened, by outcome. '' for an outcome with nothing to say (not a key, no board). */
/** What the door is called wherever it is offered (the save receipt, a row of Your indicators). */
export const PIN_LABEL = 'Show on my board'

export function pinSentence(how) {
  switch (how) {
    case PIN_ADDED: return 'Added to the My Indicators widget on this board.'
    case PIN_ALREADY: return 'It is already in a My Indicators widget on this board.'
    case PIN_NEW: return 'A My Indicators widget was added to this board with it.'
    case PIN_CONFIRM: return 'The board is showing where a My Indicators widget would go. Press Place there to add it.'
    case PIN_REFUSED: return 'This board has no room for a My Indicators widget. Close or shrink a widget first.'
    default: return ''
  }
}
