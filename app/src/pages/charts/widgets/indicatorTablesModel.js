// app/src/pages/charts/widgets/indicatorTablesModel.js
//
// ⭐ (2026-12-28) A SAVED JAVASCRIPT INDICATOR'S TABLE IN THE "MY INDICATORS" WIDGET: the pure half.
//
// A JavaScript indicator can draw a table (`bar.table`, `bar.rows`): a stats panel, a dashboard of other symbols, a
// checklist. On a chart it sits in a corner of the pane. The widget shows it for the board's symbol with no chart.
//
// ⛔ ONE ENGINE. Nothing here computes a cell. The server runs the member's program on the symbol's newest CLOSED daily
// bars (`api/services/indicator_tables.py`, POST /api/user-definitions/tables) and answers the run's table records; the
// widget draws them with the chart's own table renderer (`IndicatorTablePanel.jsx`).
//
// What the widget keeps (in its own `opts`, saved with the layout): `tables`, the indicators' ids in the member's order.

/** The most tables one widget shows. */
export const MAX_INDICATOR_TABLES = 3

const DEF_ID = /^u_[0-9a-f]{12}$/

/** Is this a saved indicator's id? */
export const isDefId = (id) => typeof id === 'string' && DEF_ID.test(id)

/** The indicators whose table this widget shows, in order: well-formed ids only, each once, at most the cap. */
export function tablesOf(opts) {
  const raw = opts && Array.isArray(opts.tables) ? opts.tables : []
  const out = []
  for (const id of raw) {
    if (isDefId(id) && !out.includes(id)) out.push(id)
    if (out.length >= MAX_INDICATOR_TABLES) break
  }
  return out
}

/** `opts` with the table of `defId` added last. The SAME object when there is nothing to add (not an id, already there,
 *  no room), so a caller tells "nothing changed" by identity and never writes the layout for it. */
export function withTable(opts, defId) {
  const tables = tablesOf(opts)
  if (!isDefId(defId) || tables.includes(defId) || tables.length >= MAX_INDICATOR_TABLES) return opts
  return { ...(opts || {}), tables: [...tables, defId] }
}

/** `opts` without the table of `defId` (the same object when it was not there). */
export function withoutTable(opts, defId) {
  const tables = tablesOf(opts)
  if (!tables.includes(defId)) return opts
  return { ...(opts || {}), tables: tables.filter((id) => id !== defId) }
}

/** What the "Add a table" picker offers: the catalog's table-drawing indicators not already shown. */
export function tableOptions(catalog, shown) {
  const kept = new Set(shown || [])
  const out = []
  for (const c of Array.isArray(catalog) ? catalog : []) {
    if (!c || !isDefId(c.def_id) || kept.has(c.def_id) || out.some((o) => o.defId === c.def_id)) continue
    out.push({ defId: c.def_id, label: typeof c.name === 'string' && c.name ? c.name : 'Indicator' })
  }
  return out
}

const sentence = (s) => {
  const t = typeof s === 'string' ? s.trim() : ''
  if (!t) return ''
  const head = t.charAt(0).toUpperCase() + t.slice(1)
  return /[.!?]$/.test(head) ? head : `${head}.`
}

export const TABLE_WORDS = Object.freeze({
  pending: 'Computing…',
  noSymbol: 'Pick a symbol to see this table on it.',
  noAnswer: 'The server sent no answer for this one.',
  blank: 'It drew a table with nothing in it.',
})

/**
 * One table section as the widget draws it.
 * @param {string} defId
 * @param {object|undefined} answer  the server's answer for it (`indicator_tables.table_for`); undefined while on its way
 * @param {object[]} catalog         the catalog's `tables` (a name before the first answer arrives)
 * @param {string|null} sym          the board's symbol
 * @returns {{defId, name, state: 'ok'|'empty'|'refused'|'pending'|'none', why, on, bars, tables}}
 *   `why`: the sentence shown in the table's place ('' for a table); `on`: the daily bar the table is of ('' when none).
 */
export function tableView(defId, answer, catalog, sym) {
  const listed = (Array.isArray(catalog) ? catalog : []).find((c) => c && c.def_id === defId)
  const name = (answer && typeof answer.name === 'string' && answer.name) || (listed && listed.name) || 'Indicator'
  const base = { defId, name, why: '', on: '', bars: 0, tables: [] }
  if (!sym) return { ...base, state: 'none', why: TABLE_WORDS.noSymbol }
  if (answer === undefined) return { ...base, state: 'pending', why: TABLE_WORDS.pending }
  const on = answer && typeof answer.t === 'string' ? answer.t : ''
  if (answer && answer.state === 'ok' && Array.isArray(answer.tables) && answer.tables.length) {
    return { ...base, state: 'ok', on, bars: Number.isFinite(answer.bars) ? answer.bars : 0, tables: answer.tables }
  }
  if (answer && answer.state === 'empty') return { ...base, state: 'empty', on, why: sentence(answer.why) || TABLE_WORDS.blank }
  if (answer && answer.state === 'refused') {
    return { ...base, state: 'refused', on, why: sentence(answer.why) || sentence(answer.word) || 'Refused.' }
  }
  return { ...base, state: 'none', why: TABLE_WORDS.noAnswer }
}

/** The newest daily bar among the table sections ('' when none): joins the rows' "as of". */
export function tablesAsOf(views) {
  return (views || []).reduce((best, v) => (v.on && v.on > best ? v.on : best), '')
}
