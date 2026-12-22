// app/src/components/chart/engine/jsLane/deepvueReads.js
//
// ⭐⭐ (2026-12-22) MARKET BREADTH A PORTED DEEPVUE PROGRAM NAMES AS A SYMBOL ('ADV-NYSE') IS A UCT DATA READ ('NYSE:ADV'),
// the one `bar.data('NYSE:ADV')` reads, by the same routes and gates. The table is DATA (`deepvueReads.json`), read by
// `api/services/script_server_lane.py` too. A port carries the table it was made with in its own header line (`reads: {...}`),
// so the sandbox, the chart and the alert lane never disagree about one program.
// ⛔ Ported Deepvue programs only: a document without that header line maps nothing.
// ⛔ A leaf (JSON only).
import TABLE from './deepvueReads.json'
import CROSS from '../../builder/authoring/crossContext.json'

export const DEEPVUE_READS = Object.freeze({ ...TABLE.reads })
/** What one read supplies, `close` first. */
export const DEEPVUE_READ_FIELDS = Object.freeze([...TABLE.fields])
/** The key a run is handed one field of a read under: the id itself for `close` (as `bar.data`), else `<id>|<field>`. */
export const dataFieldKey = (id, field) => (field === 'close' ? id : `${id}|${field}`)

const norm = (v) => String(v).trim().toUpperCase()

/** The UCT read `v` names in `table` (a Deepvue spelling, or a read's own id), or null. */
export function uctReadOf(table, v) {
  if (!table || typeof v !== 'string') return null
  const t = norm(v)
  if (Object.prototype.hasOwnProperty.call(table, t)) return table[t]
  return Object.values(table).includes(t) ? t : null
}

const HEADER_READS = /^var __dvH = \{[^\n]*? reads: (\{[^{}\n]*\}) \};$/m
const _tables = new WeakMap()
/** The table a ported Deepvue program was made with (its header line's `reads`), or null for any other document. */
export function portReadsOf(def) {
  const c = def && def.compute
  if (!c || c.kind !== 'script' || typeof c.source !== 'string') return null
  if (_tables.has(c)) return _tables.get(c)
  const m = c.source.includes('indicator(deepvue(') ? HEADER_READS.exec(c.source) : null
  let table = null
  try { table = m ? JSON.parse(m[1]) : null } catch { table = null }
  _tables.set(c, table)
  return table
}

/** The setting box of a ported program's symbol: a US ticker, or a name of the table (held as the read it is). */
export const DEEPVUE_SYMBOL_PATTERN = `^(?:${CROSS.tickerPattern.replace(/^\^|\$$/g, '')}|${[...new Set([
  ...Object.keys(DEEPVUE_READS), ...Object.values(DEEPVUE_READS)])].join('|')})$`
export const DEEPVUE_SYMBOL_MAX = Math.max(7, ...Object.keys(DEEPVUE_READS).map((s) => s.length), ...Object.values(DEEPVUE_READS).map((s) => s.length))
export const DEEPVUE_SYMBOL_HINT = `A US ticker such as SPY, or UCT's breadth: ${Object.values(DEEPVUE_READS).join(', ')}`

/** What the member reads of these breadth reads (`script_server_lane.breadth_note`, the twin), or null for none. */
export function breadthNote(ids) {
  const read = [...new Set((ids || []).filter((id) => Object.values(DEEPVUE_READS).includes(id)))]
  if (!read.length) return null
  const listed = [...new Set(read.map((id) => TABLE.listed[id.split(':')[0]]))]
  return TABLE.note.replace('{reads}', read.join(', ')).replace('{listed}', listed.join(' and '))
}
export const DEEPVUE_BREADTH_CODE = 'script:uct-breadth'
/** The same words as one sentence on the indicator's own strip (`nativeRegistry.externalReadNotices`), or null. */
export function breadthNotice(ids) {
  const said = breadthNote(ids)
  return said ? { code: DEEPVUE_BREADTH_CODE, reason: `${said[0].toUpperCase()}${said.slice(1)}.` } : null
}
