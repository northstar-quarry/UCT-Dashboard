// ── FULFILMENT ACCOUNTING, REPORT-ONLY (AGENT-COMMON-ARCHITECTURE.md §3.5; owner live test 2026-12-05, ROUTING-ROOT-CAUSE (h)) ──
//
// "Change SPY to weekly, add RSI 14 to NVDA and TSLA, and remove the 200-day SMA from QQQ" ran the first two parts and LISTED
// QQQ's indicators in place of the remove. The reply never said the remove did not happen. Whatever the cause (the dual
// target tables, a refusal, a stand-in read), a change the member asked for that did not happen is now SAID.
//
// MECHANICAL, never prose matching, never a phrase reader. With UCT_AGENT_ITEMS_REPORT on (server; config `items_report`),
// the model declares its plan's `items` (ledger_items.py): each with the member's own words (`quote`, checked verbatim against
// the message), the ops that carry it, and `change: true` when the member asked for a change. Each declared change is set
// against the ops that carry it and what THIS execution's records say they came to ({ kind, actions }):
//   skipped  no op carries it                                  → "Not done: “…” — I didn’t act on it."
//   read     every op that carries it only reads (query: true)  → "Not done: “…” — I only looked, I didn’t make that change."
//   refused  every action that would make the change appears in a record that did not run ('partial', 'refused…', 'failed')
//            and in no record that ran or waits                 → "Not done: “…” — it didn’t go through (see above)."
// Anything else (done, on an approval card, or run through a path that rewrote the op: a grid, a split, a follow-up) is NOT
// reported: a change is called missing only on positive evidence (AUDIT-2 A6: no false "not done" and no false "done").
// Items that fail the server's own checks (ledger/items.js checkItems, the parity vectors) say nothing. The sentences are fixed
// templates with the member's quoted words; nothing is stored and nothing leaves the browser. Pure.

import { checkItems, normalize } from './ledger/items.js'
import { requestClauses, contentWords, indicatorIdsIn, timeframeOf, scanBounded, ALNUM, ALNUM_DOT, ALNUM_DOLLAR_DOT } from './requestClauses.js'

/** Record kinds that ran (or wait on the member: a card, a question) — an action in one of these is not "not done". */
const RAN_OR_WAITS = (kind) => !DID_NOT_RUN(kind)
/** Record kinds whose actions did NOT run. ('partial': the op the pre-check dropped while the rest ran.) */
const DID_NOT_RUN = (kind) => kind === 'partial' || kind === 'failed' || /^refused/.test(String(kind || ''))

const said = (quote) => `“${String(quote).trim().replace(/[,;.!?]+$/, '')}”`
export const SKIPPED = (q) => `Not done: ${said(q)} — I didn’t act on it.`
export const READ_ONLY = (q) => `Not done: ${said(q)} — I only looked, I didn’t make that change.`
export const REFUSED = (q) => `Not done: ${said(q)} — it didn’t go through (see above).`

/**
 * The fixed "Not done: …" sentences for the declared changes of a model turn that did not happen.
 *   message   the member's words (the items' quotes are checked against them)
 *   items     the envelope's `items` (as the model declared them)
 *   ops       the envelope's `ops` (the items index them)
 *   refs      the request's context refs (the items' claimed target refs are checked against them)
 *   outcomes  this execution's records, in order: [{ kind, actions }]
 *   isQuery   action → true when the capability only reads (registry `query: true`)
 */
export function unfulfilledLines(message, { items, ops, refs = [], outcomes = [], isQuery = () => false, vocab = null, charts = [] } = {}) {
  const list = Array.isArray(ops) ? ops : []
  if (!Array.isArray(items) || !items.length || !checkItems(items, list.length, message, refs).ok) return []
  const outs = (outcomes || []).filter(o => o && o.kind)
  const ranActs = new Set(outs.filter(o => RAN_OR_WAITS(o.kind)).flatMap(o => o.actions || []))
  const notRunActs = new Set(outs.filter(o => DID_NOT_RUN(o.kind)).flatMap(o => o.actions || []))
  const lines = []
  for (const it of items) {
    if (it.change !== true) continue
    const mine = (it.ops || []).map(i => list[i]).filter(o => o && typeof o === 'object')
    if (!mine.length) {
      // AUDIT (A6): a change already in place needs no op — read the state; held → done, said nothing
      const words = vocab ? contentWords(it.quote, vocab) : []
      const objects = words.filter(w => w.type === 'object')
      if (objects.length && objects.every(w => holdsAlready(w, words, charts))) continue
      lines.push(SKIPPED(it.quote)); continue
    }
    const writes = mine.filter(o => !isQuery(o.action))
    if (!writes.length) { lines.push(READ_ONLY(it.quote)); continue }
    const acts = [...new Set(writes.map(o => o.action))]
    if (acts.every(a => notRunActs.has(a) && !ranActs.has(a))) lines.push(REFUSED(it.quote))
  }
  return lines
}

// ── REQUEST COVERAGE, PLAN-INDEPENDENT (owner directive 2026-12-05: "A model that silently omits a requested action is still
// failing.") ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
// The member's clauses (requestClauses.js: a structural split, the app's own vocabulary) are set against what the turn
// PRODUCED, never against what the model said it would do:
//   the plan's ops   every arg value (and the context entry of every ref an op names: its own symbol and label)
//   the records      what each step's receipt says it did (`said`)
//   verified items   ONLY items that change nothing (a question, an unsupported ask) and whose quote is in the message;
//                    a change item covers nothing by its quote, only through its ops (else "RSI and MACD" quoted over an
//                    RSI-only op would hide the MACD the member asked for)
// A clause is covered when EVERY object word it has (indicator, timeframe, value) is in that pool; its target words (symbol,
// position) need just one. A clause with targets only ("…and QQQ too") is said only when none of its symbols is in the pool
// and each is one the member's board or this plan knows (`isSymbol`); a position alone cannot be checked and is never said.
// Positive evidence only (AUDIT-2 A6): an uncovered word, never a missing one guessed.

const TICKER = /\$?([A-Z]{1,5}(?:\.[A-Z])?)(?![A-Za-z0-9])/g
const TF_TEXT = /(?:\d{1,4}\s*-?\s*(?:minutes?|mins?|hours?|hrs?|hr|days?|weeks?|wks?|months?|mo|m|h|d|w)|hourly|daily|weekly|monthly)(?![A-Za-z0-9])/gi
const TF_VALUES = new Set(['1', '2', '3', '5', '10', '15', '30', '45', '60', '120', '180', '240', 'D', 'W', 'M'])

/** What a turn produced, as canonical words: { ind, tf, sym, num } sets. */
export function coveragePool({ ops = [], outcomes = [], refDesc = {}, vocab = [] } = {}) {
  const pool = { ind: new Set(), tf: new Set(), sym: new Set(), num: new Set() }
  const text = (s) => {
    const str = String(s)
    for (const id of indicatorIdsIn(str, vocab)) pool.ind.add(id)
    for (const m of scanBounded(TF_TEXT, str, ALNUM)) { const c = timeframeOf(m[0]); if (c) pool.tf.add(c) }
    for (const m of scanBounded(TICKER, str, ALNUM_DOLLAR_DOT)) pool.sym.add(m[1])
    for (const m of scanBounded(/\d+(?:\.\d+)?(?![A-Za-z0-9])/g, str, ALNUM_DOT)) pool.num.add(String(Number(m[0])))
  }
  const value = (v, depth = 0) => {
    if (depth > 6 || v == null) return
    if (typeof v === 'number' && Number.isFinite(v)) { pool.num.add(String(v)); return }
    if (typeof v === 'string') {
      text(v)
      if (TF_VALUES.has(v)) pool.tf.add(v)
      if (/^\$?[A-Za-z]{1,5}(?:\.[A-Za-z])?$/.test(v)) pool.sym.add(v.replace(/^\$/, '').toUpperCase())
      if (Object.prototype.hasOwnProperty.call(refDesc, v)) for (const d of refDesc[v] || []) text(d)
      return
    }
    if (Array.isArray(v)) { for (const x of v) value(x, depth + 1); return }
    if (typeof v === 'object') for (const x of Object.values(v)) value(x, depth + 1)
  }
  for (const op of Array.isArray(ops) ? ops : []) {
    if (!op || typeof op !== 'object') continue
    value(op.target)
    value(op.args)
  }
  for (const o of outcomes || []) if (o && typeof o.said === 'string') text(o.said)
  return pool
}

const covered = (w, pool) => {
  if (w.kind === 'indicator') return (w.ids || [w.canon]).some(id => pool.ind.has(id) || (id.includes(':') && pool.ind.has(id.split(':')[0])))
  if (w.kind === 'timeframe') return pool.tf.has(w.canon)
  if (w.kind === 'number') return pool.num.has(w.canon)
  if (w.kind === 'symbol') return pool.sym.has(w.canon)
  return true                                                        // a position: not checkable, never evidence
}

/** Every chart the context describes: [{ symbol, timeframe, position }] (describeChart's entries; any section). */
export function contextCharts(context) {
  const out = []
  const walk = (v, depth) => {
    if (depth > 6 || v == null || typeof v !== 'object') return
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return }
    if (typeof v.ref === 'string' && typeof v.timeframe === 'string' && 'symbol' in v) {
      out.push({ symbol: typeof v.symbol === 'string' ? v.symbol.toUpperCase() : null, timeframe: v.timeframe, position: typeof v.position === 'string' ? v.position.toLowerCase() : '' })
    }
    for (const x of Object.values(v)) if (x && typeof x === 'object') walk(x, depth + 1)
  }
  walk(context, 0)
  return out
}

/**
 * AUDIT (A6, #3979 review): a requested end state that ALREADY HOLDS before the turn is done, never "Not done" — read from the
 * state the model planned against (the context). Only set-style words are read this way (a timeframe: setting it twice is
 * setting it once); an indicator's presence cannot say whether it was to be added or removed, so it is never read as held.
 * The charts the clause means: those showing a symbol it names; else, when it names only positions, EVERY chart (a position is
 * not resolved here, so it holds only if it holds everywhere) — held only when every such chart already shows it.
 */
export function holdsAlready(w, clauseWords, charts) {
  if (w.kind !== 'timeframe' || !Array.isArray(charts) || !charts.length) return false
  const syms = clauseWords.filter(x => x.kind === 'symbol').map(x => x.canon)
  const meant = syms.length ? charts.filter(c => c.symbol && syms.includes(c.symbol)) : charts
  return meant.length > 0 && meant.every(c => c.timeframe === w.canon)
}

export const OBJECT_MISSING = (words, clause) => `Not done: ${words.join(', ')} in ${said(clause)} — I didn’t act on it.`

/**
 * The member's clauses this turn did not act on: [{ clause, missing: string[], line }].
 *   message   the member's words · vocab  [{ id, names }] (requestClauses.vocabFromCatalogRows)
 *   ops       the envelope's ops · outcomes  this execution's records [{ kind, actions, said }]
 *   items     the envelope's items (optional) · refs  the context refs (items are checked against them)
 *   refDesc   context ref → its own strings (symbol, label) · isSymbol  sym → true when the board or the plan knows it
 *   skipQuotes  quotes of declared items already said not done (unfulfilledLines) — never said twice
 */
export function uncoveredClauses(message, { vocab = [], ops = [], outcomes = [], items = null, refs = [], refDesc = {}, isSymbol = () => false, skipQuotes = [], charts = [] } = {}) {
  const clauses = requestClauses(message, vocab)
  if (!clauses.length) return []
  const pool = coveragePool({ ops, outcomes, refDesc, vocab })
  const list = Array.isArray(ops) ? ops : []
  const answered = Array.isArray(items) && items.length && checkItems(items, list.length, message, refs).ok
    ? items.filter(it => it && (it.change === false || it.kind === 'question' || it.kind === 'unsupported')).map(it => normalize(it.quote))
    : []
  const skip = (skipQuotes || []).map(q => normalize(q)).filter(Boolean)
  const out = []
  for (const c of clauses) {
    const nc = normalize(c.text)
    if (skip.some(q => q.includes(nc) || nc.includes(q))) continue
    const byAnswer = (w) => answered.some(q => q.includes(normalize(w.word)) && (q.includes(nc) || nc.includes(q)))
    const objects = c.words.filter(w => w.type === 'object')
    if (objects.length) {
      const missing = objects.filter(w => !covered(w, pool) && !byAnswer(w) && !holdsAlready(w, c.words, charts))
      if (!missing.length) continue
      const all = missing.length === objects.length
      out.push({ clause: c.text, reason: 'object-missing', missing: missing.map(w => w.word), line: all ? SKIPPED(c.text) : OBJECT_MISSING(missing.map(w => w.word), c.text) })
      continue
    }
    const syms = c.words.filter(w => w.kind === 'symbol')
    if (!syms.length || syms.some(w => covered(w, pool) || byAnswer(w)) || !syms.every(w => isSymbol(w.canon))) continue
    out.push({ clause: c.text, reason: 'target-missing', missing: syms.map(w => w.word), line: SKIPPED(c.text) })
  }
  return out
}

/** context (buildContext's sections) → { ref|id: its own top-level strings } — what an op's ref names (symbol, label). */
export function refDescOf(context) {
  const out = {}
  const walk = (v, depth) => {
    if (depth > 6 || v == null || typeof v !== 'object') return
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return }
    const own = Object.values(v).filter(x => typeof x === 'string' && x.length <= 120)
    for (const key of ['ref', 'id']) if (typeof v[key] === 'string') out[v[key]] = [...(out[v[key]] || []), ...own]
    for (const x of Object.values(v)) if (x && typeof x === 'object') walk(x, depth + 1)
  }
  walk(context, 0)
  return out
}

/** The symbols a context names anywhere (a `symbol` field) — what `isSymbol` may know. */
export function contextSymbols(context) {
  const out = new Set()
  const walk = (v, depth) => {
    if (depth > 8 || v == null || typeof v !== 'object') return
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return }
    if (typeof v.symbol === 'string' && /^[A-Za-z]{1,5}(?:\.[A-Za-z])?$/.test(v.symbol)) out.add(v.symbol.toUpperCase())
    for (const x of Object.values(v)) if (x && typeof x === 'object') walk(x, depth + 1)
  }
  walk(context, 0)
  return out
}
