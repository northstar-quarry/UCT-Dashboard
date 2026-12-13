// app/src/pages/screener/indicatorScan/scanConditions.js
//
// ⭐ (2026-12-12, plan item 4 UI) A MEMBER'S INDICATOR AS A SCAN: the builder's model, pure.
//
// The server decides every rule (`api/services/indicator_scan.py::parse_test`, `admit`): this module only turns the
// builder's rows into the server's `test` shape, says the rule in words, and refuses a row the server could not even
// read (no number, no other line). Everything else the server refuses BY NAME, and the builder shows that sentence.
//
// AND / OR is the builder's: the server answers ONE rule per run, so a combined scan is one run per condition, and
// each symbol is combined here with three-valued logic, so a refusal is never read as a "no":
//   AND: any miss -> miss; else any refusal -> refused (named); else hit.
//   OR:  any hit  -> hit;  else any refusal -> refused (named); else miss.

export const KIND_LEVEL = 'level'
export const KIND_SIGNAL = 'signal'
export const KIND_CROSS = 'cross'
export const KIND_STATE = 'state'

export const RULE_KINDS = [
  [KIND_LEVEL, 'Level'],
  [KIND_SIGNAL, 'Signal'],
  [KIND_CROSS, 'Crosses another output'],
  [KIND_STATE, 'State'],
]
export const LEVEL_CONDITIONS = [
  ['above', 'is above'],
  ['below', 'is below'],
  ['cross_above', 'crosses above'],
  ['cross_below', 'crosses below'],
]
export const SIGNAL_POLICIES = [
  ['is_true', 'is true'],
  ['becomes_true', 'becomes true'],
  ['becomes_false', 'becomes false'],
]
export const STATE_MODES = [
  ['is', 'is'],
  ['enters', 'enters'],
  ['leaves', 'leaves'],
]

export const OP_AND = 'and'
export const OP_OR = 'or'
/** Each condition is one server job (at most 45 s each), so a scan holds a few. */
export const MAX_CONDITIONS = 4
/** `scan_run.MAX_RUN_SYMBOLS`: the on-demand run's cap. */
export const MAX_RUN_SYMBOLS = 500

const words = (pairs, v) => (pairs.find(([k]) => k === v) || [null, v])[1]

let _seq = 0
/** A new condition row on `output` (an id for React keys and labels only; never sent). */
export function newCondition(output = '', kind = KIND_LEVEL) {
  _seq += 1
  return { id: `c${Date.now().toString(36)}${_seq}`, output, kind, condition: 'above', threshold: '', policy: 'is_true',
    other: '', equals: '1', mode: 'is' }
}

const num = (v) => (typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN))

/** Why this row cannot be sent, in the member's words, or null. The server judges everything else. */
export function conditionProblem(c) {
  if (!c || !c.output) return 'Choose an output.'
  if (c.kind === KIND_LEVEL) {
    if (!Number.isFinite(num(c.threshold))) return 'Enter a number to compare with.'
    return null
  }
  if (c.kind === KIND_SIGNAL) return null
  if (c.kind === KIND_CROSS) {
    if (!c.other) return 'Choose the other output.'
    if (c.other === c.output) return 'Choose a different output to compare with.'
    return null
  }
  if (c.kind === KIND_STATE) {
    const n = num(c.equals)
    if (!Number.isFinite(n) || !Number.isInteger(n)) return 'A state is a whole number (1, 0, -1 ...).'
    return null
  }
  return 'Choose a rule.'
}

/** The server's `test` for a row (`indicator_scan.parse_test`'s shapes). Call only when `conditionProblem` is null. */
export function toTest(c) {
  if (c.kind === KIND_LEVEL) return { kind: KIND_LEVEL, condition: c.condition, threshold: num(c.threshold) }
  if (c.kind === KIND_SIGNAL) return { kind: KIND_SIGNAL, policy: c.policy }
  if (c.kind === KIND_CROSS) return { kind: KIND_CROSS, condition: c.condition, other: c.other }
  return { kind: KIND_STATE, equals: num(c.equals), mode: c.mode }
}

/** A server `test` back into a row (a saved scan opened in the builder). */
export function fromTest(output, test) {
  const c = newCondition(output, test && test.kind)
  if (!test) return c
  if (test.kind === KIND_LEVEL) return { ...c, condition: test.condition, threshold: String(test.threshold) }
  if (test.kind === KIND_SIGNAL) return { ...c, policy: test.policy }
  if (test.kind === KIND_CROSS) return { ...c, condition: test.condition, other: test.other }
  if (test.kind === KIND_STATE) return { ...c, equals: String(test.equals), mode: test.mode || 'is' }
  return c
}

const fmt = (n) => (Number.isFinite(n) ? String(Math.round(n * 1e6) / 1e6) : '?')

/** The rule in words: "RSI crosses above 70". `labelOf(outputKey)` names an output. */
export function describeTest(output, test, labelOf = (k) => k) {
  const out = labelOf(output)
  if (!test) return out
  if (test.kind === KIND_LEVEL) return `${out} ${words(LEVEL_CONDITIONS, test.condition)} ${fmt(num(test.threshold))}`
  if (test.kind === KIND_SIGNAL) return `${out} ${words(SIGNAL_POLICIES, test.policy)}`
  if (test.kind === KIND_CROSS) return `${out} ${words(LEVEL_CONDITIONS, test.condition)} ${labelOf(test.other)}`
  if (test.kind === KIND_STATE) return `${out} ${words(STATE_MODES, test.mode || 'is')} state ${fmt(num(test.equals))}`
  return out
}

export function describeCondition(c, labelOf) {
  return conditionProblem(c) ? labelOf(c.output || '') : describeTest(c.output, toTest(c), labelOf)
}

// ─── the refusals, named ─────────────────────────────────────────────────────

/** A symbol's refusal codes (`indicator_scan.SYMBOL_REASONS`), titled. The code is always shown beside the title. */
export const REASON_TITLES = {
  'no-bars': 'No bars on the server',
  'data-late': 'Data is late',
  'no-value': 'No value on the newest closed bar',
  'not-computable': 'Could not be computed',
  'another-symbol': 'Reads another symbol',
  'not-discrete': 'Not a whole-number state',
  'signal:numeric-output': 'The output is a number, not a yes/no',
  'not-reached': 'Not reached before the time budget ended',
}
export const reasonTitle = (code) => REASON_TITLES[code] || 'Refused'

/** A whole run's gates (`indicator_scan.RUN_GATES`, the run job's `busy` / `universe`, a save's `too-many`). */
export const GATE_TITLES = {
  'gate-off': 'Indicator scans are switched off',
  'not-found': 'Indicator not found',
  condition: 'The rule cannot be asked of this output',
  'not-computable': 'This indicator cannot run on the server',
  busy: 'A scan is already running',
  universe: 'The symbols cannot be run',
  'too-many': 'Too many saved scans',
}
export const gateTitle = (gate) => GATE_TITLES[gate] || 'Refused'

// ─── AND / OR over the per-condition runs ────────────────────────────────────

/**
 * Combine each condition's run (the server's `run` result: `{results: {SYM: {state, reason?, why?, value?, t?}}}`)
 * into one answer per symbol. Returns
 * `{symbols, hits: [{sym, t, values}], misses: [sym], refused: [{code, title, symbols: [{sym, why, cond}]}],
 *   counts: {universe, hits, misses, refused}}`. ⛔ Every symbol lands in exactly one of the three.
 */
export function combineRuns(runs, op = OP_AND) {
  const list = Array.isArray(runs) ? runs : []
  const order = []
  const seen = new Set()
  for (const r of list) {
    for (const s of Object.keys((r && r.results) || {})) if (!seen.has(s)) { seen.add(s); order.push(s) }
  }
  const hits = []
  const misses = []
  const refusedBy = new Map()
  for (const sym of order) {
    const answers = list.map((r) => ((r && r.results && r.results[sym]) || {
      state: 'refused', reason: 'not-reached', why: 'this condition did not answer for this symbol',
    }))
    const anyHit = answers.some((a) => a.state === 'hit')
    const anyMiss = answers.some((a) => a.state === 'miss')
    const refusals = answers.map((a, i) => [a, i]).filter(([a]) => a.state !== 'hit' && a.state !== 'miss')
    let verdict
    if (op === OP_OR) verdict = anyHit ? 'hit' : (refusals.length ? 'refused' : 'miss')
    else verdict = anyMiss ? 'miss' : (refusals.length ? 'refused' : 'hit')
    if (verdict === 'hit') {
      const t = (answers.find((a) => a.t) || {}).t || null
      hits.push({ sym, t, values: answers.map((a) => (a.state === 'hit' || a.state === 'miss' ? a.value : undefined)),
        states: answers.map((a) => a.state) })
    } else if (verdict === 'miss') {
      misses.push(sym)
    } else {
      // named by the FIRST refusal that decided it (the condition number travels with it)
      const [a, i] = refusals[0]
      const code = a.reason || 'not-computable'
      if (!refusedBy.has(code)) refusedBy.set(code, { code, title: reasonTitle(code), symbols: [] })
      refusedBy.get(code).symbols.push({ sym, why: a.why || code, cond: i })
    }
  }
  const refused = [...refusedBy.values()]
  const refusedN = refused.reduce((n, g) => n + g.symbols.length, 0)
  return { symbols: order, hits, misses, refused,
    counts: { universe: order.length, hits: hits.length, misses: misses.length, refused: refusedN } }
}

// ─── settings ────────────────────────────────────────────────────────────────

/** The values that differ from the definition's defaults: what is sent as `params` (none: the author's defaults). */
export function changedSettings(def, values) {
  const out = {}
  for (const i of (def && Array.isArray(def.inputs)) ? def.inputs : []) {
    if (!i || typeof i.key !== 'string' || !Object.prototype.hasOwnProperty.call(values || {}, i.key)) continue
    const v = values[i.key]
    if (!(typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) continue
    if (typeof v === 'number' && !Number.isFinite(v)) continue
    if (v !== i.default) out[i.key] = v
  }
  return out
}
