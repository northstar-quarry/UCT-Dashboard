// Research-to-execution (owner priority, Jan 1 beta): a STUDY's shown result as a source later ops can reference.
//
// study.run is MODEL-ISOLATED (ADR-005): the model never sees a value of its answer. So the model cannot copy a symbol or a
// date out of it — and must not. Instead study.run takes `as` (a value-free name it chooses), and the member's result is
// KEPT here, in this browser tab only, under that name (and as `lastStudy`). A later op — in the same request or a later
// one — references it with the ordinary typed reference {from: <as>, top: N} (compose.js), and UCT resolves it
// DETERMINISTICALLY from the kept rows at Apply:
//   • SYMBOLS     the result's distinct symbols, in the order the member saw them (widget.addCharts, watchlist.add);
//   • STUDY_ROWS  its rows as {symbol, date} pairs, in that order (study.openCharts: one chart per row, at its date).
// A reference can only ever yield what is IN the kept result (its `symbol` / `date` identity keys, policy.ROW_KEYS): the
// model writes no symbol and no date, so none can be invented. Nothing here is ever sent anywhere: no request reads it.
//
// DARK: the family answers nothing unless research-to-execution's OWN server gate is on (`armed`, capabilities/study.js
// studyExecArmed: the armed-admin study gate AND study.EXEC_KIND in /config data_kinds, default off) — lookup, available,
// resolve and hasStudyResult all read it, so a reference to a study result is refused as "isn't a result I can use here"
// (compose.checkRefs) while it is off, even for an admin whose read-only studies are armed.
import { SYMBOLS, registerOutputSourceFamily } from '../capabilities'

export const STUDY_ROWS = 'studyRows'
export const LAST = 'lastStudy'
export const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/
const MAX_KEPT = 8                      // named results kept (oldest dropped first); `lastStudy` is always the newest
const MAX_ROWS = 200
const TICKER = /^[A-Z][A-Z0-9.-]{0,9}$/
const DAY = /^\d{4}-\d{2}-\d{2}$/

const kept = new Map()                  // name → { rows: [{symbol, date}], failed }
let armed = () => false

const up = (s) => (typeof s === 'string' ? s.trim().toUpperCase() : '')
/** The one instrument a study plan read, when it read exactly one ("the last five times SPY fell 5%"); else null. */
export function soleInstrument(plan) {
  const syms = new Set()
  for (const n of Array.isArray(plan?.nodes) ? plan.nodes : []) {
    const a = n?.args || {}
    for (const s of [a.symbol, a.ticker, ...(Array.isArray(a.symbols) ? a.symbols : [])]) if (TICKER.test(up(s))) syms.add(up(s))
  }
  return syms.size === 1 ? [...syms][0] : null
}

/**
 * Keep the member's shown table (present.page: {columns: [{key}], rows}) under `name` and as `lastStudy`. Only the
 * identity keys are kept: `symbol` (or, for a one-instrument study, that instrument) and `date` (YYYY-MM-DD).
 * `table` null = the study failed or showed nothing: kept as EMPTY, so a reference to it says so and nothing runs.
 */
export function keepStudyResult(name, table, plan = null, meta = {}) {
  const cols = new Set((table?.columns || []).map(c => c?.key))
  const sole = cols.has('symbol') ? null : soleInstrument(plan)
  const rows = []
  for (const r of Array.isArray(table?.rows) ? table.rows.slice(0, MAX_ROWS) : []) {
    const symbol = cols.has('symbol') ? (TICKER.test(up(r?.symbol)) ? up(r.symbol) : null) : sole
    const date = cols.has('date') && typeof r?.date === 'string' && DAY.test(r.date.slice(0, 10)) ? r.date.slice(0, 10) : null
    if (symbol || date) rows.push({ symbol, date })
  }
  // AUDIT-2 L3: the result's model level (DEFAULT-DENY: anything but a stated level is `none`) and its lineage
  const entry = { rows, failed: !table, level: levelOf(meta?.level), lineage: lineageOf(meta?.lineage), refs: Array.isArray(meta?.refs) ? meta.refs.slice(0, 4) : [] }
  for (const k of [typeof name === 'string' && NAME.test(name) && name !== LAST ? name : null, LAST].filter(Boolean)) {
    kept.delete(k)
    kept.set(k, entry)
  }
  while (kept.size > MAX_KEPT + 1) kept.delete([...kept.keys()].find(k => k !== LAST))
}

export const LEVELS = ['none', 'shape', 'values']
const levelOf = (l) => (LEVELS.includes(l) ? l : 'none')
const lineageOf = (xs) => (Array.isArray(xs) ? xs.filter(x => typeof x === 'string' && /^[a-z0-9_]+\/[a-z0-9_]+$/.test(x)).slice(0, 12) : [])

// AUDIT-2 L1(b): a write that PERSISTS where the model reads, and carries no saved provenance (a watchlist entry: the server's
// watchlist_items row is {sym, notes} only), may take a study's values only when that study is model-level `values`
export const PERSIST_REFUSAL = "I can't add research results to a watchlist yet — they come from data I'm not allowed to pass to the assistant once saved. Nothing was changed."
export const PERSIST_REFUSAL_OTHER = "I can't save research results there yet — they come from data I'm not allowed to pass to the assistant once saved. Nothing was changed."
/** null when `action` may take this kept result's values, else the member's sentence. */
export function persistRefusal(name, action, carriesProvenance) {
  const e = kept.get(name)
  if (!e || carriesProvenance) return null
  if (e.level === 'values') return null
  return String(action || '').startsWith('watchlist.') ? PERSIST_REFUSAL : PERSIST_REFUSAL_OTHER
}
/** The kept entry's level and lineage (an audit read; never sent anywhere). */
export const studyLineageOf = (name) => { const e = kept.get(name); return e ? { level: e.level, lineage: [...e.lineage], refs: [...e.refs] } : null }

const summaryOf = (name) => (name === LAST ? 'From your last study’s results, in the order shown' : `From your study’s results (“${name}”), in the order shown`)
const EMPTY = 'That study has no results to use'

export function studySource(name) { return sourceFor(name) }
function sourceFor(name) {
  return {
    ref: name, type: [SYMBOLS, STUDY_ROWS],
    v1Only: true,                       // AUDIT-1 Q5: planner v2 never references a kept result (steps.js)
    available: () => armed() === true && kept.has(name),
    empty: () => !(kept.get(name)?.rows || []).length,
    emptyText: EMPTY,
    level: () => kept.get(name)?.level ?? 'none',
    // AUDIT-2 L1(b): may this consumer take the values? (compose.persistRefusals asks, at validate AND at Apply)
    refuseFor: (action, carriesProvenance) => persistRefusal(name, action, carriesProvenance),
    summary: () => summaryOf(name),
    resolve(_host, type) {
      const e = kept.get(name)
      if (!e || armed() !== true) throw new Error(`“${name}” isn't a result I can use any more — ask again`)
      // provenance: what this hands over is model-isolated — the writes it feeds are tagged (studyProvenance.js)
      if (type === STUDY_ROWS) return { items: e.rows.map(r => ({ ...r })), count: e.rows.length, summary: summaryOf(name), provenance: true }
      const symbols = [...new Set(e.rows.map(r => r.symbol).filter(Boolean))]
      return { symbols, count: symbols.length, summary: summaryOf(name), provenance: true }
    },
  }
}

/** Whether `name` is a kept study result right now (and the gate is on). */
export const hasStudyResult = (name) => armed() === true && kept.has(name)
/** The kept rows of `name` ({symbol, date} copies), or null. Never sent anywhere. */
export const studyRowsOf = (name) => (hasStudyResult(name) ? kept.get(name).rows.map(r => ({ ...r })) : null)

let off = null
/** Registers the source family (once); `isArmed` is read on every lookup. Returns its unregister. */
export function registerStudyResults(isArmed) {
  armed = typeof isArmed === 'function' ? isArmed : () => false
  if (!off) off = registerOutputSourceFamily((ref) => (armed() === true && kept.has(ref) ? sourceFor(ref) : null))
  return () => { off?.(); off = null; kept.clear(); armed = () => false }
}
export function _clearStudyResultsForTest() { kept.clear() }
